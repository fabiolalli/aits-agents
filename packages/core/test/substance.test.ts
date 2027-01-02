// A decision with the right shape and nothing behind it. Everything here went through before 3.3.
import { describe, expect, it } from 'vitest';
import { Engine, isReason, readsAsRefusal } from '../src/index.ts';
import { analytical, creative, critical, envelope, ethical, optimizer, synthesis, tmpDir } from './fixtures.ts';

const framing = { criteria: [{ id: 'value', name: 'Value', weight: 3 }, { id: 'risk', name: 'Risk', weight: 1 }], options: [{ id: 'launch', title: 'Launch' }], reversibility: 'reversible' as const, stakes: 'low' as const };
const supported = { value: ['optimizer:business_case'], risk: ['critical-validator:rk1'] };
const compare = (launch: Record<string, string[]> | undefined, quo: Record<string, string[]> = supported) => [
  { option_id: 'launch', scores: { value: 8, risk: 5 }, ...(launch ? { evidence: launch } : {}) },
  { option_id: 'status-quo', scores: { value: 4, risk: 5 }, evidence: quo },
];
const close = (option_comparison: unknown, decision: Record<string, unknown> = { statement: 'Launch', type: 'go', option_id: 'launch' }) => synthesis({ main: { decision, option_comparison } });

async function quick(opts: { framed?: boolean } = {}) {
  const engine = new Engine(tmpDir());
  const { run_id } = await engine.start({ problem: 'Substance', graph: 'quick', ...(opts.framed ? { framing } : {}) });
  return engine.open(run_id);
}
const families = ['fam-a', 'fam-b'];
const on = (i: number) => ({ provenance: { model_family: families[i % 2] } });

describe('hollow outputs', () => {
  const main = (e: ReturnType<typeof envelope>, over: Record<string, unknown>) => ({ ...e, main_output: { ...e.main_output, ...over } });
  it.each([
    ['no fact and no gap', main(analytical(), { facts: [], gaps: [] }), /neither a fact nor a gap/],
    ['a certain fact without a source', main(analytical(), { facts: [{ id: 'f1', statement: 'Churn is 2%', source_confidence: 'high' }] }), /no source/],
    ['no risk', main(critical(), { risk_map: [], overall_risk_level: 'low' }), /no risk at all/],
    ['a business case with no value', main(optimizer(), { business_case: { option_id: 'o1' } }), /no value driver/],
    ['nobody involved', envelope('emotional-intuitive', { stakeholder_maps: [] }), /stakeholder_maps is empty/],
    ['an empty system', envelope('systemic', { system_boundary: { inside: ['sales'] }, feedback_loops: [], leverage_points: [] }), /feedback loop/],
  ])('%s is sent back', async (_name, env, error) => {
    const res = (await quick()).submit(env);
    expect(res.status, res.errors.join()).toBe('invalid');
    expect(res.errors.join(' ')).toMatch(error);
  });
  it('a gap alone is an honest answer', async () => {
    expect((await quick()).submit(main(analytical(), { facts: [] })).status).toBe('accepted');
  });
});

describe('R10 and R12', () => {
  it('"do not proceed" stops the decision even when nobody says go', async () => {
    const run = await quick();
    run.submit(analytical());
    run.submit(critical({ recommendation: 'do_not_proceed' }));
    run.submit(optimizer({ recommendation: 'defer' }));
    expect((await run.synthesize(synthesis())).reasons.join(' ')).toMatch(/R10#1/);
    expect(() => run.respondToGate('R10#1', 'proceed', 'cli')).toThrow(/takes a reason/);
    // The reason has to be the human's, not what the orchestrator writes next to it.
    expect(() => run.respondToGate('R10#1', 'proceed', 'agent_relayed', { user_quote: 'ok', justification: 'The human accepts the risk after a long discussion' })).toThrow(/takes a reason/);
    run.respondToGate('R10#1', 'proceed', 'agent_relayed', { user_quote: 'Procedi, il contratto ci tutela' });
    const res = await run.synthesize(synthesis());
    expect(res.accepted, res.reasons.join('; ')).toBe(true);
  });
  it('a rare catastrophe opens a gate, a rare nuisance does not', async () => {
    const risk = (impact: number) => {
      const e = critical();
      const m = e.main_output as { risk_map: Record<string, unknown>[] };
      Object.assign(m.risk_map[0], { probability: 1, impact, severity: impact, severity_level: impact >= 5 ? 'medium' : 'low' });
      return { ...e, main_output: { ...m, overall_risk_level: impact >= 5 ? 'medium' : 'low' } };
    };
    const a = await quick();
    expect(a.submit(risk(5)).open_gates.map((g) => g.id)).toEqual(['R12#1']);
    const b = await quick();
    expect(b.submit(risk(4)).open_gates).toHaveLength(0);
  });
  it('a red line is not passed with a plain yes', async () => {
    const run = await quick();
    run.submit(ethical({ redLine: true }));
    expect(() => run.respondToGate('R6#1', 'proceed', 'cli', { justification: 'ok' })).toThrow(/takes a reason/);
    expect(run.respondToGate('R6#1', 'abort', 'cli').run_state).toBe('aborted');
  });
});

describe('R11: the human confirms what the decision is judged on', () => {
  it('shows criteria and weights, blocks the synthesis and never changes the framing', async () => {
    const run = await quick({ framed: true });
    expect(run.gates()[0]).toMatchObject({ id: 'R11#1', status: 'open' });
    expect(run.gates()[0].reason).toMatch(/Value 75%, Risk 25%.*Launch; Do nothing for now.*reversible.*low/);
    for (const e of [analytical(), critical(), optimizer()]) run.submit(e);
    expect((await run.synthesize(close(compare(supported)))).reasons.join(' ')).toMatch(/R11#1/);
    expect(() => run.respondToGate('R11#1', 'provide_context', 'cli', { justification: 'Risk weighs more' })).toThrow(/start a new one/);
    run.respondToGate('R11#1', 'proceed', 'cli');
    // Confirmed once the outputs were there: too late to count as fixed before.
    expect((await run.synthesize(close(compare(supported)))).caps!.join(' ')).toMatch(/after the analysis had begun/);
  });
  it('a run started before 3.3 is not asked halfway', async () => {
    const run = await quick({ framed: true });
    delete (run.log.all()[0].data as Record<string, unknown>).confirm_framing;
    expect(run.gates()).toHaveLength(0);
  });
});

describe('context given at a gate', () => {
  it('has to reach an agent that raised it', async () => {
    const run = await quick();
    run.submit(analytical({ highGap: true }));
    run.submit(critical());
    run.submit(optimizer());
    expect(() => run.respondToGate('R2a#1', 'provide_context', 'cli')).toThrow(/needs the context/);
    run.respondToGate('R2a#1', 'provide_context', 'cli', { justification: 'Churn 2.1%' });
    expect((await run.synthesize(synthesis())).reasons.join(' ')).toMatch(/R2a unmet: needs analytical/);
    expect(run.submit(analytical()).unmet_requirements).toHaveLength(0);
    expect((await run.synthesize(synthesis())).accepted).toBe(true);
  });
});

describe('what the chosen option rests on', () => {
  const ready = async () => {
    const run = await quick({ framed: true });
    run.respondToGate('R11#1', 'proceed', 'cli');
    [analytical(on(0)), critical(on(1)), optimizer(on(0))].forEach((e) => run.submit(e));
    return run;
  };
  it('scores without evidence, or with evidence nobody reported, are refused', async () => {
    const run = await ready();
    expect((await run.synthesize(close(compare(undefined)))).reasons.join(' ')).toMatch(/no evidence for launch\/value, launch\/risk/);
    expect((await run.synthesize(close(compare({ ...supported, value: ['optimizer:vd99'] })))).reasons.join(' ')).toMatch(/no accepted output: optimizer:vd99/);
  });
  it('confidence follows the share that rests on outputs', async () => {
    const level = async (e: Record<string, string[]>) => (await (await ready()).synthesize(close(compare(e)))).engine_confidence;
    expect(await level(supported)).toBe('high');
    expect(await level({ value: ['human:R11#1'], risk: ['judgment'] })).toBe('high');
    expect(await level({ value: ['judgment'], risk: ['critical-validator:rk1'] })).toBe('medium');
    expect(await level({ value: ['judgment'], risk: ['judgment'] })).toBe('low');
  });
  it('"go" and "do nothing" cannot be the same decision', async () => {
    const decision = { statement: 'Wait', option_id: 'status-quo', why_not_top: 'Not the time' };
    expect((await (await ready()).synthesize(close(compare(supported), { ...decision, type: 'go' }))).reasons.join(' ')).toMatch(/contradicts/);
    expect((await (await ready()).synthesize(close(compare(supported), { ...decision, type: 'defer' }))).accepted).toBe(true);
  });
});

describe('independent runs', () => {
  const full = async (criticals: ReturnType<typeof critical>[]) => {
    const engine = new Engine(tmpDir());
    const { run_id } = await engine.start({ problem: 'Runs', graph: 'full' });
    const run = engine.open(run_id);
    criticals.forEach((e) => run.submit(e));
    return run;
  };
  const other = (i: number) => critical({ risk: `Risk number ${i}`, ...on(i) });
  it('a copy is not a second opinion, and too few runs cap the confidence', async () => {
    const copies = await full([critical(on(0)), critical(on(1)), critical(on(0))]);
    expect(copies.diversity().multi_run['critical-validator']).toEqual({ runs: 1, required: 3 });
    expect(copies.engineConfidence('high')).toMatchObject({ level: 'medium' });
    expect(copies.engineConfidence('high').caps.join(' ')).toMatch(/1 of 3/);
    const real = await full([other(0), other(1), other(2)]);
    expect(real.engineConfidence('high').caps.join(' ')).not.toMatch(/independent runs/);
  });
  it('the quick path asks for one', async () => {
    const run = await quick();
    run.submit(critical());
    expect(run.diversity().multi_run['critical-validator']).toEqual({ runs: 1, required: 1 });
    expect(run.start().plan.waves.flat().every((n) => n.multi_run === 1)).toBe(true);
  });
});

describe('relayed answers', () => {
  it.each(['No, aspetta', 'no', 'Fermati qui', 'Stop', "Don't proceed", 'Non procedere', 'Wait, I need to check', '...'])('"%s" is not a yes', (q) => {
    expect(readsAsRefusal(q)).toBe(true);
  });
  it.each(['Procedi pure', 'Vai avanti con entrambi', 'No problem, go ahead', 'Non ci sono problemi', 'Ok', 'Sì', 'Nothing against it', 'Fermo restando il budget, va bene', 'Notevole, accetto'])('"%s" is', (q) => {
    expect(readsAsRefusal(q)).toBe(false);
  });
  it('a refusal passed as a proceed is sent back', async () => {
    const run = await quick();
    run.submit(critical({ severity: 12 }));
    expect(() => run.respondToGate('R3#1', 'proceed', 'agent_relayed', { user_quote: 'No, aspetta' })).toThrow(/do not read as a yes/);
    expect(run.respondToGate('R3#1', 'abort', 'agent_relayed', { user_quote: 'No, fermiamoci' }).run_state).toBe('aborted');
  });
  it('a reason is more than a nod', () => {
    expect([isReason('ok'), isReason('sì procedi'), isReason(undefined), isReason('Il contratto ci tutela')]).toEqual([false, false, false, true]);
  });
});

it('creative outputs are still judged by their own schema', async () => {
  expect((await quick()).submit(creative(0)).status).toBe('invalid');
});
