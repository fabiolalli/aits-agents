// Attacks on the engine. Each one went through on 3.1.0; the todo list at the end still does.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { agentReliability, aggregateRuns, calibrationReport, DecisionLog, Engine, generateSigningKey, readHead, readLog, sameGap, verifyLog, verifyLogFile } from '../src/index.ts';
import { withFileLock } from '../src/lock.ts';
import { analytical, critical, ethical, optimizer, synthesis, tmpDir } from './fixtures.ts';

async function closedRun(dir = tmpDir()) {
  const engine = new Engine(dir);
  const { run_id } = await engine.start({ problem: 'Stress', graph: 'quick' });
  const run = engine.open(run_id);
  run.submit(analytical());
  run.submit(critical());
  run.submit(optimizer());
  expect((await run.synthesize(synthesis())).accepted).toBe(true);
  return { engine, run };
}

describe('two writers on one log', () => {
  it('the second sees what the first wrote, and the chain holds', async () => {
    const engine = new Engine(tmpDir());
    const { run_id } = await engine.start({ problem: 'Race', graph: 'quick' });
    const [a, b] = [engine.open(run_id), engine.open(run_id)];
    a.submit(critical({ severity: 12 }));
    expect(b.submit(ethical()).unmet_requirements).toHaveLength(0);
    expect(engine.open(run_id).entries().map((e) => e.seq)).toEqual([0, 1, 2]);
    expect(engine.open(run_id).verify().ok).toBe(true);
  });

  it('a gate answered by one process cannot be answered again by another', async () => {
    const engine = new Engine(tmpDir());
    const { run_id } = await engine.start({ problem: 'Race', graph: 'quick' });
    engine.open(run_id).submit(critical({ severity: 12 }));
    const [a, b] = [engine.open(run_id), engine.open(run_id)];
    a.respondToGate('R3#1', 'proceed', 'cli');
    expect(() => b.respondToGate('R3#1', 'abort', 'cli')).toThrow(/does not exist|already closed/);
  });

  it('a lock left by a dead process is removed, one held by a live process is not', () => {
    const file = path.join(tmpDir(), 'x.jsonl');
    fs.writeFileSync(`${file}.lock`, `${process.env.HOSTNAME ?? ''}\n999999\n`);
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(`${file}.lock`, old, old);
    expect(withFileLock(file, () => 'done')).toBe('done');
    expect(fs.existsSync(`${file}.lock`)).toBe(false);
    expect(() => withFileLock(file, () => { throw new Error('inside'); })).toThrow('inside');
    expect(fs.existsSync(`${file}.lock`)).toBe(false);
  });
});

describe('a log that no longer proves what happened', () => {
  it('blocks the synthesis', async () => {
    const engine = new Engine(tmpDir());
    const { run_id } = await engine.start({ problem: 'Broken', graph: 'quick' });
    const run = engine.open(run_id);
    run.submit(analytical());
    run.submit(critical());
    run.submit(optimizer());
    const lines = fs.readFileSync(run.log.file, 'utf8').trim().split('\n');
    lines[2] = lines[2].replace('"seq":2', '"seq":1');
    fs.writeFileSync(run.log.file, lines.join('\n') + '\n');
    const res = await engine.open(run_id).synthesize(synthesis());
    expect(res.accepted).toBe(false);
    expect(res.reasons.join(' ')).toMatch(/not intact/);
  });

  it('entries removed from the end are noticed', async () => {
    const { run } = await closedRun();
    expect(run.verify().ok).toBe(true);
    const lines = fs.readFileSync(run.log.file, 'utf8').trim().split('\n');
    fs.writeFileSync(run.log.file, lines.slice(0, -2).join('\n') + '\n');
    expect(run.verify().problems.join(' ')).toMatch(/last ones are missing/);
    // Even when the head file goes with them, the decision memory knows where the log ended.
    fs.rmSync(run.log.file.replace('.jsonl', '.head.json'));
    expect(run.verify().problems.join(' ')).toMatch(/decision memory/);
    // On its own the file looks fine, and the check says what it cannot see.
    const alone = verifyLogFile(run.log.file);
    expect(alone.ok).toBe(true);
    expect(alone.warnings.join(' ')).toMatch(/cannot be detected/);
  });

  it('a head noted elsewhere exposes a log rewritten from scratch', async () => {
    const { run } = await closedRun();
    const noted = run.log.head();
    const forged = path.join(tmpDir(), 'log.jsonl');
    const log = new DecisionLog(forged);
    for (const e of readLog(run.log.file)) log.append(e.type, e.data);
    expect(verifyLogFile(forged).ok).toBe(true);
    expect(verifyLogFile(forged, {}, { anchors: [{ hash: noted, source: 'my notes' }] }).ok).toBe(false);
  });

  it('a signed log rewritten without signatures is refused', async () => {
    const dir = tmpDir();
    process.env.AITS_KEY_DIR = path.join(dir, 'keys');
    const key = generateSigningKey();
    fs.writeFileSync(path.join(dir, 'aits.config.yaml'), `signing:\n  key: ${key.privatePath}\n`);
    const { run } = await closedRun(dir);
    const pub = { [key.keyId]: fs.readFileSync(key.publicPath, 'utf8') };
    expect(run.verify(pub)).toMatchObject({ ok: true, signed: 6 });
    const stripped = readLog(run.log.file).map(({ sig, key_id, ...e }) => e);
    expect(verifyLog(stripped, pub).problems.join(' ')).toMatch(/no signature/);
    expect(verifyLog(stripped, pub, { allowUnsigned: true })).toMatchObject({ ok: true, signed: 0 });
    // One missing signature is enough.
    const one = readLog(run.log.file);
    delete one[3].sig;
    expect(verifyLog(one, pub).ok).toBe(false);
  });

  it('a half-written last line is set aside and the run goes on', async () => {
    const engine = new Engine(tmpDir());
    const { run_id } = await engine.start({ problem: 'Crash', graph: 'quick' });
    const file = engine.open(run_id).log.file;
    fs.appendFileSync(file, '{"seq":1,"ts":"2027-01-01T00:00:00Z","type":"envel');
    expect(engine.open(run_id).state()).toBe('open');
    expect(engine.open(run_id).submit(analytical()).status).toBe('accepted');
    const run = engine.open(run_id);
    expect(run.entries().map((e) => e.type)).toEqual(['run_started', 'log_recovered', 'envelope']);
    expect(run.verify().ok).toBe(true);
    expect(fs.readFileSync(`${file}.torn`, 'utf8')).toMatch(/envel/);
    expect(readHead(file)).toMatchObject({ entries: 3 });
  });

  it('a complete last line without its newline is not joined to the next one', async () => {
    const engine = new Engine(tmpDir());
    const { run_id } = await engine.start({ problem: 'Newline', graph: 'quick' });
    const file = engine.open(run_id).log.file;
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').trimEnd());
    engine.open(run_id).submit(analytical());
    expect(engine.open(run_id).verify()).toMatchObject({ ok: true, entries: 2 });
  });

  it('damage in the middle is reported and never repaired', async () => {
    const { engine, run } = await closedRun();
    const lines = fs.readFileSync(run.log.file, 'utf8').trim().split('\n');
    lines[1] = '{"seq":1,';
    fs.writeFileSync(run.log.file, lines.join('\n') + '\n');
    expect(() => engine.open(run.id)).toThrow(/damaged/);
    expect(verifyLogFile(run.log.file).problems.join(' ')).toMatch(/line 2 is not valid JSON/);
  });
});

describe('reliability of an agent', () => {
  const records = (items: [number, 0 | 1][], perDecision = 4) =>
    Array.from({ length: Math.ceil(items.length / perDecision) }, (_, d) => ({
      id: `d${d}`,
      predictions: items.slice(d * perDecision, (d + 1) * perDecision).map(([probability, outcome], i) => ({ id: `p${i}`, agent: 'a', statement: 's', probability, outcome })),
    })) as never;
  const verdict = (items: [number, 0 | 1][], perDecision?: number) => agentReliability(calibrationReport(records(items, perDecision), 20), 'a');
  const repeat = (n: number, p: number, hits: number): [number, 0 | 1][] => Array.from({ length: n }, (_, i) => [p, i < hits ? 1 : 0]);

  it('being right twenty times out of twenty is not a fault', () => {
    expect(verdict(repeat(20, 0.97, 20))).toBe('reliable');
  });
  it('overconfidence still is', () => {
    expect(verdict(repeat(20, 0.9, 10))).toBe('unreliable');
    expect(verdict(repeat(20, 0.3, 20))).toBe('unreliable');
  });
  it('outcomes of too few decisions say nothing', () => {
    expect(verdict(repeat(20, 0.9, 10), 20)).toBe('unknown');
  });
  it('a sound forecaster is rarely called unreliable', () => {
    let s = 7;
    const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    for (const ps of [[0.7, 0.9], [0.1, 0.3, 0.5, 0.7, 0.9]]) {
      let wrong = 0;
      for (let k = 0; k < 400; k++) {
        const items = Array.from({ length: 20 }, (): [number, 0 | 1] => {
          const p = ps[Math.floor(rnd() * ps.length)];
          return [p, rnd() < p ? 1 : 0];
        });
        if (verdict(items) === 'unreliable') wrong++;
      }
      expect(wrong / 400).toBeLessThan(0.08);
    }
  });
});

describe('gaps and positions that differ', () => {
  it('two gaps that differ by one word are two gaps', () => {
    expect(sameGap('Annual churn rate of enterprise customers in Italy', 'Annual churn rate of SMB customers in Italy')).toBe(false);
    expect(sameGap('Tasso di abbandono dei clienti paganti', 'Tasso di abbandono dei clienti non paganti in prova')).toBe(false);
    expect(sameGap('Annual churn rate of SMB customers', 'The annual churn rate of SMB customers is still unknown')).toBe(true);
  });
  it('a tie has no winner, whatever the order, and both sides are reported', () => {
    const go = critical({ recommendation: 'proceed', severity: 4 });
    const stop = critical({ recommendation: 'do_not_proceed', severity: 12 });
    for (const pair of [[go, stop], [stop, go]]) {
      const view = aggregateRuns('critical-validator', pair);
      expect(view.consensus.recommendation).toBeNull();
      expect(view.consensus.overall_risk_level).toBe('high');
      expect(view.minority_report.filter((m) => m.kind === 'recommendation').map((m) => m.position).sort()).toEqual(['do_not_proceed', 'proceed']);
    }
  });
});

describe('known limits, still open', () => {
  it.todo('outputs with no facts, no risks and an empty business case are accepted');
  it.todo('a "do not proceed" from Critical opens no gate when Optimizer does not recommend to proceed');
  it.todo('the engine cannot tell whether a relayed answer matches the words of the human');
  it.todo('context given at a gate does not require any agent to run again');
  it.todo('fewer independent runs than required do not lower the confidence, and a copied output counts as a run');
  it.todo('a red line can be passed with a plain proceed, without a reason');
  it.todo('the decision type and the chosen option can contradict each other');
  it.todo('criteria, weights, reversibility and stakes are not confirmed by the human');
  it.todo('the highest impact with the lowest probability opens no gate');
});
