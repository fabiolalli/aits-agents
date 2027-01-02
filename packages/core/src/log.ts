import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';
import { canonicalJson, sha256, nowIso } from './util.ts';
import { withFileLock, writeFileAtomic } from './lock.ts';

export const GENESIS = '0'.repeat(64);

export interface LogEntry<T = unknown> {
  seq: number;
  ts: string;
  type: string;
  data: T;
  prev: string;
  hash: string;
  sig?: string;
  key_id?: string;
}

export interface Signer {
  keyId: string;
  privateKey: KeyObject;
  publicKeyPem: string;
}

function entryHash(e: Pick<LogEntry, 'seq' | 'ts' | 'type' | 'data' | 'prev'>): string {
  return sha256(canonicalJson({ seq: e.seq, ts: e.ts, type: e.type, data: e.data, prev: e.prev }));
}

/** What was last written to a log, kept next to it: a log that ends earlier has lost entries. */
export interface LogHead {
  entries: number;
  hash: string;
}

export const headFile = (logFile: string) => logFile.replace(/\.jsonl$/, '') + '.head.json';

export function readHead(logFile: string): LogHead | undefined {
  try {
    const h = JSON.parse(fs.readFileSync(headFile(logFile), 'utf8')) as LogHead;
    return typeof h.hash === 'string' && Number.isInteger(h.entries) ? h : undefined;
  } catch {
    return undefined;
  }
}

interface ParsedLog {
  entries: LogEntry[];
  /** Bytes of the last line when a crash left it half written. */
  torn?: { offset: number; text: string };
  missingNewline: boolean;
  damaged: string[];
}

/** Reads a log without failing on damage. Only an unterminated last line counts as an interrupted write. */
function parseLog(text: string): ParsedLog {
  const out: ParsedLog = { entries: [], missingNewline: false, damaged: [] };
  const lines = text.split('\n');
  const unterminated = lines.at(-1)!.trim() !== '';
  let offset = 0;
  lines.forEach((line, i) => {
    const last = i === lines.length - 1;
    if (line.trim()) {
      try {
        out.entries.push(JSON.parse(line) as LogEntry);
        if (last) out.missingNewline = true;
      } catch {
        if (last && unterminated) out.torn = { offset, text: line };
        else out.damaged.push(`line ${i + 1} is not valid JSON`);
      }
    }
    offset += Buffer.byteLength(line) + 1;
  });
  return out;
}

/**
 * Append-only, hash-chained JSONL log. Every entry commits to the previous one. Writers take turns
 * through a lock file and read the log again before adding to it, so two processes can never chain
 * to the same entry.
 */
export class DecisionLog {
  readonly file: string;
  private entries: LogEntry[];
  private signer?: Signer;
  private depth = 0;

  constructor(file: string, signer?: Signer) {
    this.file = file;
    this.signer = signer;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.entries = fs.existsSync(file) ? readLog(file) : [];
  }

  all(): LogEntry[] {
    return this.entries;
  }

  head(): string {
    return this.entries.at(-1)?.hash ?? GENESIS;
  }

  /** Runs `fn` with the log locked and up to date. What `fn` reads stays true until it has written. */
  exclusive<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    return withFileLock(this.file, () => {
      this.depth++;
      try {
        this.reload();
        return fn();
      } finally {
        this.depth--;
      }
    });
  }

  private reload() {
    if (!fs.existsSync(this.file)) return;
    const parsed = parseLog(fs.readFileSync(this.file, 'utf8'));
    if (parsed.damaged.length) throw damagedLog(this.file, parsed.damaged);
    this.entries = parsed.entries;
    if (parsed.missingNewline) fs.appendFileSync(this.file, '\n');
    if (parsed.torn) {
      // The write was interrupted, so nobody was told it succeeded. The fragment is kept aside and its removal is logged.
      fs.appendFileSync(`${this.file}.torn`, parsed.torn.text + '\n');
      fs.truncateSync(this.file, parsed.torn.offset);
      this.append('log_recovered', { reason: 'the last line was half written', fragment_bytes: Buffer.byteLength(parsed.torn.text), fragment_hash: sha256(parsed.torn.text) });
    }
  }

  append<T>(type: string, data: T): LogEntry<T> {
    return this.exclusive(() => {
      const base = { seq: this.entries.length, ts: nowIso(), type, data: JSON.parse(JSON.stringify(data)) as T, prev: this.head() };
      const hash = entryHash(base);
      const entry: LogEntry<T> = { ...base, hash };
      if (this.signer) {
        entry.sig = sign(null, Buffer.from(hash, 'hex'), this.signer.privateKey).toString('base64');
        entry.key_id = this.signer.keyId;
      }
      const fd = fs.openSync(this.file, 'a');
      try {
        fs.writeSync(fd, JSON.stringify(entry) + '\n');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      this.entries.push(entry);
      writeFileAtomic(headFile(this.file), JSON.stringify({ entries: this.entries.length, hash } satisfies LogHead));
      return entry;
    });
  }
}

const damagedLog = (file: string, damaged: string[]) => new Error(`the log ${file} is damaged: ${damaged.join('; ')}. Run aits verify on it and start a new run`);

/** Entries of a log. A half-written last line is left out; any other damage is an error. */
export function readLog(file: string): LogEntry[] {
  const parsed = parseLog(fs.readFileSync(file, 'utf8'));
  if (parsed.damaged.length) throw damagedLog(file, parsed.damaged);
  return parsed.entries;
}

export interface VerifyResult {
  ok: boolean;
  entries: number;
  head: string;
  signed: number;
  problems: string[];
  /** What the check could not rule out. A warning does not make the log invalid. */
  warnings: string[];
}

/** A point the log is known to have reached, recorded somewhere else. */
export interface LogAnchor {
  hash: string;
  source: string;
  /** How many entries the log had at that point, when known. */
  entries?: number;
  /** The log was closed at that point: nothing may follow. */
  final?: boolean;
}

export interface VerifyOptions {
  /** Accept entries without a signature even though public keys are given, for logs started before signing was set up. */
  allowUnsigned?: boolean;
  /** Check only the chain and the anchors. */
  ignoreSignatures?: boolean;
  anchors?: LogAnchor[];
}

/**
 * Recomputes every hash, checks the signatures and compares the log with the points it is known to
 * have reached. When public keys are given every entry must carry a valid signature: a log
 * rewritten without signatures has a perfect chain of its own.
 */
export function verifyLog(entries: LogEntry[], publicKeys: Record<string, string> = {}, opts: VerifyOptions = {}): VerifyResult {
  const problems: string[] = [];
  const warnings: string[] = [];
  const expectSigned = Object.keys(publicKeys).length > 0;
  let prev = GENESIS;
  let signed = 0;
  let unsigned = 0;
  entries.forEach((e, i) => {
    if (e.seq !== i) problems.push(`entry ${i}: sequence is ${e.seq}`);
    if (e.prev !== prev) problems.push(`entry ${i}: previous hash does not match`);
    const expected = entryHash(e);
    if (expected !== e.hash) problems.push(`entry ${i}: content was modified (hash mismatch)`);
    if (e.sig && !opts.ignoreSignatures) {
      const pem = e.key_id ? publicKeys[e.key_id] : undefined;
      if (pem) {
        const ok = verify(null, Buffer.from(e.hash, 'hex'), createPublicKey(pem), Buffer.from(e.sig, 'base64'));
        if (!ok) problems.push(`entry ${i}: signature is invalid`);
        else signed++;
      } else problems.push(`entry ${i}: signed with key ${e.key_id} but no public key was provided`);
    } else if (!e.sig) unsigned++;
    prev = e.hash;
  });
  if (expectSigned && unsigned && !opts.ignoreSignatures) {
    const text = `${unsigned} of ${entries.length} entries have no signature`;
    if (opts.allowUnsigned) warnings.push(text);
    else problems.push(`${text}: the log may have been rewritten. If it was started before signing was set up, verify it with --allow-unsigned`);
  }
  for (const a of opts.anchors ?? []) {
    const at = a.entries !== undefined ? (entries[a.entries - 1]?.hash === a.hash ? a.entries - 1 : -1) : entries.findIndex((e) => e.hash === a.hash);
    if (at < 0) problems.push(a.entries !== undefined && entries.length < a.entries ? `the log has ${entries.length} entries, ${a.source} recorded ${a.entries}: the last ones are missing` : `the log does not contain the entry recorded by ${a.source}: it was cut or rewritten`);
    else if (a.final && at !== entries.length - 1) problems.push(`entries were added after the log was closed, according to ${a.source}`);
  }
  return { ok: problems.length === 0, entries: entries.length, head: prev, signed, problems, warnings };
}

/** Verifies a log file, damage included, against the head recorded next to it. */
export function verifyLogFile(file: string, publicKeys: Record<string, string> = {}, opts: VerifyOptions = {}): VerifyResult {
  const parsed = parseLog(fs.readFileSync(file, 'utf8'));
  const head = readHead(file);
  const anchors: LogAnchor[] = [...(head ? [{ ...head, source: 'the head file' }] : []), ...(opts.anchors ?? [])];
  const r = verifyLog(parsed.entries, publicKeys, { ...opts, anchors });
  r.problems.push(...parsed.damaged);
  if (parsed.torn) r.warnings.push('the last line is half written: the next write sets it aside');
  if (!anchors.length) r.warnings.push('no recorded head to compare with: entries removed from the end cannot be detected. Pass --head with a value noted earlier');
  return { ...r, ok: r.problems.length === 0 };
}

export function defaultKeyDir(): string {
  return process.env.AITS_KEY_DIR ?? path.join(os.homedir(), '.aits', 'keys');
}

export function generateSigningKey(dir = defaultKeyDir()): { privatePath: string; publicPath: string; keyId: string } {
  fs.mkdirSync(dir, { recursive: true });
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const privatePath = path.join(dir, 'aits-ed25519.pem');
  const publicPath = path.join(dir, 'aits-ed25519.pub.pem');
  if (fs.existsSync(privatePath)) throw new Error(`a key already exists at ${privatePath}`);
  fs.writeFileSync(privatePath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const pub = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  fs.writeFileSync(publicPath, pub);
  return { privatePath, publicPath, keyId: keyIdOf(pub) };
}

export function keyIdOf(publicKeyPem: string): string {
  return sha256(publicKeyPem.trim()).slice(0, 16);
}

export function loadSigner(privatePath: string): Signer {
  const privateKey = createPrivateKey(fs.readFileSync(privatePath));
  const publicKeyPem = createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString();
  return { keyId: keyIdOf(publicKeyPem), privateKey, publicKeyPem };
}
