import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WAIT_MS = 15_000;
/** A lock is held for milliseconds. One this old was left behind by a process that is gone. */
const STALE_MS = 30_000;

const sleep = (ms: number) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function isStale(lock: string): boolean {
  let age: number;
  let text: string;
  try {
    age = Date.now() - fs.statSync(lock).mtimeMs;
    text = fs.readFileSync(lock, 'utf8');
  } catch {
    return false; // released in the meantime
  }
  if (age > STALE_MS) return true;
  const [host, pid] = text.split('\n');
  if (host !== os.hostname() || !/^\d+$/.test(pid ?? '')) return false;
  try {
    process.kill(Number(pid), 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

function tryCreate(lock: string): boolean {
  try {
    fs.writeFileSync(lock, `${os.hostname()}\n${process.pid}\n`, { flag: 'wx' });
    return true;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    // Windows answers EPERM while another process is deleting the file.
    if (code === 'EEXIST' || (process.platform === 'win32' && code === 'EPERM')) return false;
    throw e;
  }
}

/** Removes an abandoned lock. Only one process at a time may do it, and it looks again before deleting. */
function breakStale(lock: string) {
  const guard = `${lock}.break`;
  if (!tryCreate(guard)) {
    if (isStale(guard)) fs.rmSync(guard, { force: true });
    return;
  }
  try {
    if (isStale(lock)) fs.rmSync(lock, { force: true });
  } finally {
    fs.rmSync(guard, { force: true });
  }
}

/**
 * Runs `fn` while holding a lock file, so that processes writing the same file take turns.
 * Runtime hooks start one process per agent output, and agents of one wave finish together.
 */
export function withFileLock<T>(file: string, fn: () => T): T {
  const lock = `${file}.lock`;
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const deadline = Date.now() + WAIT_MS;
  while (!tryCreate(lock)) {
    if (isStale(lock)) breakStale(lock);
    else if (Date.now() > deadline) throw new Error(`another process has been writing ${file} for more than ${WAIT_MS / 1000} seconds. If none is running, delete ${lock}`);
    else sleep(5 + Math.random() * 15);
  }
  try {
    return fn();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

/** Replaces a file in one step: a reader sees the old content or the new one, never half of it. */
export function writeFileAtomic(file: string, content: string) {
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, file);
}
