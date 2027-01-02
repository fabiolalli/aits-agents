import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Engine, normalizeAgentId, exportRun, generateSigningKey, getSpec, loadSigner, planGraph, readLog, validateEnvelope, verifyLog, aggregateRuns, calibrationReport, matchPatterns, toOtlp } from '../src/index.ts';
import { analytical, critical, creative, ethical, optimizer, predictive, synthesis, tmpDir, envelope } from './fixtures.ts';

describe('agent names', () => {
  it('maps runtime names to spec ids and leaves unknown names alone', () => {
    const known = Object.keys(getSpec().agents);
    for (const n of ['aits:aits-analytical', 'aits-analytical', 'analytical-agent', 'Analytical', 'analytical']) expect(normalizeAgentId(n, known)).toBe('analytical');
    expect(normalizeAgentId('aits:aits-meta-orchestrator', known)).toBe('meta-orchestrator');
    expect(normalizeAgentId('finance-bot', known)).toBe('finance-bot');
  });
});

describe('runtime and orchestrator copies of one output', () => {
  it('counts one attempt once, even when the orchestrator rewrites it', async () => {
    const engine = new Engine(tmpDir());
    const { run_id } = await engine.start({ problem: 'Copies', graph: 'quick' });
    const run = engine.open(run_id);
    const bad = { ...analytical(), gaps_or_assumptions: [] };
    expect(run.submit(bad, { source: 'runtime' }).status).toBe('invalid');
    expect(run.submit(bad, { source: 'runtime' }).seq).toBe(1);
    const rewritten = run.submit({ ...bad, summary: 'shortened by the orchestrator' });
    expect(rewritten.status).toBe('invalid');
    expect(rewritten.seq).toBe(1);
    expect(rewritten.next.join(' ')).toMatch(/one of record/);
    expect(run.gates().filter((g) => g.rule === 'R7')).toHaveLength(0);
    run.submit({ ...bad, summary: 'second attempt, still wrong' }, { source: 'runtime' });
    expect(run.gates().filter((g) => g.rule === 'R7')).toHaveLength(1);
    const good = analytical();
    run.submit(good, { source: 'runtime' });
    const copy = run.submit({ ...good, provenance: { runtime: 'x', model_family: 'fam-a' } });
    expect(copy.status).toBe('accepted');
    expect(copy.next[0]).toMatch(/only adds provenance/);
    expect(run.submit({ ...good, provenance: { runtime: 'x', model_family: 'fam-a' } }).status).toBe('duplicate');
    expect(run.status().submitted.filter((x) => x.status === 'accepted')).toHaveLength(1);
  });
});

describe('schema validation', () => {
  it('accepts a valid envelope and a 2.0 envelope', () => {
    expect(validateEnvelope(analytical()).valid).toBe(true);
    expect(validateEnvelope({ ...analytical(), version: '2.0' }).valid).toBe(true);
  });
  it('reports precise errors', () => {
    const bad = critical();
    (bad.main_output as { risk_map: { severity: number }[] }).risk_map[0].severity = 40;
    const r = validateEnvelope(bad);
    expect(r.valid).toBe(false);
    expect(r.errors.join(' ')).toMatch(/severity/);
  });
});

describe('decision log', () => {
  it('detects tampering and verifies signatures', () => {
    const dir = tmpDir();
    process.env.AITS_KEY_DIR = path.join(dir, 'keys');
    const key = generateSigningKey();
    fs.writeFileSync(path.join(dir, 'aits.config.yaml'), `signing:\n  key: ${key.privatePath}\n`);
    const engine = new Engine(dir);
    return engine.start({ problem: 'Should we launch product X?', graph: 'quick' }).then(({ run_id }) => {
      const run = engine.open(run_id);
      run.submit(analytical());
      const pub = loadSigner(key.privatePath).publicKeyPem;
      const ok = verifyLog(readLog(run.log.file), { [key.keyId]: pub });
      expect(ok.ok).toBe(true);
      expect(ok.signed).toBe(2);
      const lines = fs.readFileSync(run.log.file, 'utf8').trim().split('\n');
      const tampered = JSON.parse(lines[1]);
      tampered.data.status = 'rejected';
      lines[1] = JSON.stringify(tampered);
      fs.writeFileSync(run.log.file, lines.join('\n') + '\n');
      const bad = verifyLog(readLog(run.log.file), { [key.keyId]: pub });
      expect(bad.ok).toBe(false);
      expect(bad.problems.join(' ')).toMatch(/modified/);
    });
  });
});

describe('rules and gates', () => {
  it('R3: high risk blocks the synthesis until a human answers and Ethical runs', async () => {
    const engine = new Engine(tmpDir());
    const { run_id } = await engine.start({ problem: 'Should we launch product X in Q2?', graph: 'quick' });
    const run = engine.open(run_id);
    expect(run.submit(analytical()).status).toBe('accepted');
    const r = run.submit(critical({ severity: 12 }));
    expect(r.open_gates.map((g) => g.id)).toContain('R3#1');
    expect(r.unmet_requirements.map((x) => x.rule)).toContain('R3');
    run.submit(optimizer());

    const refused = await run.synthesize(synthesis());
    expect(refused.accepted).toBe(false);
    expect(refused.reasons.join(' ')).toMatch(/gate R3#1/);

    expect(() => run.respondToGate('R3#1', 'proceed', 'agent_relayed')).toThrow(/own words/);
    run.respondToGate('R3#1', 'proceed', 'agent_relayed', { user_quote: 'Go ahead, but check the ethics' });
    const stillRefused = await run.synthesize(synthesis());
    expect(stillRefused.reasons.join(' ')).toMatch(/rule R3 unmet/);

    run.submit(ethical());
    const ok = await run.synthesize(synthesis({ level: 'high' }));
    expect(ok.accepted).toBe(true);
    expect(ok.engine_confidence).toBe('medium');
    expect(ok.caps!.join(' ')).toMatch(/diversity unknown/);
    expect(run.state()).toBe('completed');
    const rec = engine.memory.get(run_id)!;
    expect(rec.final_decision.type).toBe('conditional');
    expect(rec.predictions!.some((p) => p.statement.startsWith('Risk materialises'))).toBe(true);
    expect(engine.activeRunId()).toBeUndefined();
  });

  it('R1: an agent other than the orchestrator cannot carry a decision', async () => {
    const engine = new Engine(tmpDir());
    const { run_id } = await engine.start({ problem: 'Test', graph: 'quick' });
    const run = engine.open(run_id);
    const env = analytical();
    (env.main_output as Record<string, unknown>).decision = { statement: 'go', type: 'go' };
    const r = run.submit(env);
    expect(r.status).toBe('rejected');
    expect(r.rejected_by).toEqual(['R1']);
    expect(r.open_gates.map((g) => g.rule)).toContain('R1');
  });

  it('R7: a second schema failure opens a gate', async () => {
    const engine = new Engine(tmpDir());
    const { run_id } = await engine.start({ problem: 'Test', graph: 'quick' });
    const run = engine.open(run_id);
    const bad = { ...critical(), main_output: { overall_risk_level: 'high' } };
    expect(run.submit(bad).open_gates.length).toBe(0);
    const second = run.submit({ ...bad, timestamp: new Date().toISOString() });
    expect(second.open_gates.map((g) => g.rule)).toContain('R7');
  });

  it('R4: contradiction requires an arbitrating Ethical output', async () => {
    const engine = new Engine(tmpDir());
    const { run_id } = await engine.start({ problem: 'Test', graph: 'quick' });
    const run = engine.open(run_id);
    run.submit(analytical());
    run.submit(critical({ recommendation: 'do_not_proceed' }));
    const r = run.submit(optimizer({ recommendation: 'proceed_as_designed' }));
    expect(r.unmet_requirements.map((x) => x.rule)).toContain('R4');
    run.submit(ethical());
    expect(run.requirements().find((x) => x.rule === 'R4')!.satisfied).toBe(false);
    run.submit(ethical({ arbitrating: true }));
    expect(run.requirements().find((x) => x.rule === 'R4')!.satisfied).toBe(true);
  });

  it('R6 and override: a red line needs a human, an override caps confidence', async () => {
    const engine = new Engine(tmpDir());
    const { run_id } = await engine.start({ problem: 'Test', graph: 'diverge' });
    const run = engine.open(run_id);
    run.submit(creative(5, { provenance: { model_family: 'fam-a' } }));
    const r = run.submit(envelope('emotional-intuitive', { stakeholder_maps: [{ group: 'Staff', emotional_signature: { deep_driver: 'safety' }, intensity: { current: 4 } }] }, { provenance: { model_family: 'fam-b' } }));
    expect(r.unmet_requirements.map((x) => x.rule)).toContain('R5');
    expect(run.status().open_gates.map((g) => g.severity)).toEqual(['advisory']);
    expect(() => run.respondToGate('R5#1', 'override', 'cli')).toThrow(/justification/);
    run.respondToGate('R5#1', 'override', 'cli', { justification: 'Options are variations of one idea' });
    const ok = await run.synthesize(synthesis());
    expect(ok.accepted).toBe(true);
    expect(ok.engine_confidence).toBe('medium');
    expect(ok.caps!.join(' ')).toMatch(/override/);
    expect(ok.diversity!.monoculture).toBe(false);
  });

  it('coverage: a missing playbook agent blocks until a human skips it', async () => {
    const engine = new Engine(tmpDir());
    const { run_id } = await engine.start({ problem: 'Test', graph: 'quick' });
    const run = engine.open(run_id);
    run.submit(analytical());
    run.submit(critical());
    expect((await run.synthesize(synthesis())).reasons.join(' ')).toMatch(/optimizer/);
    run.skip('optimizer', 'No financial dimension', 'cli');
    expect((await run.synthesize(synthesis())).accepted).toBe(true);
  });

  it('abort closes the run', async () => {
    const engine = new Engine(tmpDir());
    const { run_id } = await engine.start({ problem: 'Test', graph: 'quick' });
    const run = engine.open(run_id);
    run.submit(analytical({ highGap: true }));
    run.respondToGate('R2a#1', 'abort', 'cli', { justification: 'Not enough data' });
    expect(run.state()).toBe('aborted');
    expect(() => run.submit(critical())).toThrow(/aborted/);
  });
});

describe('figures recomputed by the engine', () => {
  const start = async (graph = 'quick') => {
    const engine = new Engine(tmpDir());
    const { run_id } = await engine.start({ problem: 'Figures', graph });
    return engine.open(run_id);
  };
  const wrong = () => {
    const env = critical();
    const main = env.main_output as { risk_map: Record<string, unknown>[]; overall_risk_level: string };
    Object.assign(main.risk_map[0], { probability: 5, impact: 5, severity: 9, severity_level: 'medium' });
    main.overall_risk_level = 'medium';
    return env;
  };

  it('a severity declared too low still triggers R3', async () => {
    const run = await start();
    const env = wrong();
    const r = run.submit(env);
    expect(r.status).toBe('accepted');
    expect(r.corrections).toEqual([
      { path: 'main_output.risk_map.0.severity', declared: 9, computed: 25 },
      { path: 'main_output.risk_map.0.severity_level', declared: 'medium', computed: 'critical' },
      { path: 'main_output.overall_risk_level', declared: 'medium', computed: 'critical' },
    ]);
    expect(r.open_gates.map((g) => g.id)).toContain('R3#1');
    expect(r.unmet_requirements.map((x) => x.rule)).toContain('R3');
    // The log keeps what the agent wrote; the same output sent again is still a duplicate.
    expect(JSON.stringify(run.entries())).toContain('"severity":9');
    expect(run.submit(env).status).toBe('duplicate');
    expect(run.predictions().some((p) => p.statement.startsWith('Risk materialises'))).toBe(true);
  });

  it('refuses alternative scenarios whose probabilities exceed 1', async () => {
    const run = await start('full');
    const r = run.submit(predictive({ probs: [0.9, 0.9, 0.9] }));
    expect(r.status).toBe('invalid');
    expect(r.errors.join(' ')).toMatch(/sum to 2.7/);
    const together = predictive({ probs: [0.9, 0.9, 0.9] });
    (together.main_output as Record<string, unknown>).scenarios_mutually_exclusive = false;
    expect(run.submit(together).status).toBe('accepted');
    expect(run.submit(predictive({ probs: [0.5, 0.2, 0.1] })).status).toBe('accepted');
  });

  it('recomputes the expected value of an option from the matrix', async () => {
    const run = await start('full');
    run.submit(predictive());
    const cell = (option_id: string, scenario_id: string, value: number) => ({ option_id, scenario_id, performance_rating: 'good', outcome_quantitative: { metric: 'net_value', value, unit: 'EUR' } });
    const r = run.submit(
      envelope('foresight', {
        options_inventory: [{ option_id: 'o1', name: 'A' }],
        scenarios_inventory: [{ scenario_id: 'sc1', frame: 'baseline' }, { scenario_id: 'sc2', frame: 'pessimistic' }, { scenario_id: 'sc3', frame: 'competitive_move' }],
        options_scenarios_matrix: [cell('o1', 'sc1', 100), cell('o1', 'sc2', -50), cell('o1', 'sc3', 10)],
        robustness_ranking: [{ option_id: 'o1', robustness_level: 'sensitive', expected_value_probability_weighted: 80 }],
        strategic_recommendation: { recommended_option: 'o1' },
      }),
    );
    expect(r.status, r.errors.join('; ')).toBe('accepted');
    expect(r.corrections).toEqual([{ path: 'main_output.robustness_ranking.0.expected_value_probability_weighted', declared: 80, computed: 37 }]);
  });
});

describe('gaps', () => {
  it('a gap that would not change the choice is recorded and opens no gate', async () => {
    const engine = new Engine(tmpDir());
    const { run_id } = await engine.start({ problem: 'Gaps', graph: 'quick' });
    const run = engine.open(run_id);
    expect(run.submit(analytical({ highGap: true, gap: { would_change_decision: false } })).status).toBe('invalid');
    const r = run.submit(analytical({ highGap: true, gap: { would_change_decision: false, decision_impact: 'Even at the worst plausible churn the pilot still pays back' } }));
    expect(r.status).toBe('accepted');
    expect(r.open_gates).toHaveLength(0);
    expect(run.submit(analytical({ highGap: true, gap: { would_change_decision: true } })).open_gates.map((g) => g.rule)).toEqual(['R2a']);
  });

  it('one human answer covers the same gap in later outputs, and only that gap', async () => {
    const engine = new Engine(tmpDir());
    const { run_id } = await engine.start({ problem: 'Gaps', graph: 'quick' });
    const run = engine.open(run_id);
    run.submit(analytical({ highGap: true }));
    run.respondToGate('R2a#1', 'proceed', 'cli', { justification: 'We accept not knowing it' });
    const withGap = (description: string) => ({ ...critical(), summary: description, gaps_or_assumptions: { gaps: [{ description, impact_if_unfilled: 'high' }] } });
    const same = run.submit(withGap('Churn of the target segment is missing'));
    expect(same.open_gates).toHaveLength(0);
    expect(same.unmet_requirements).toHaveLength(0);
    const other = run.submit(withGap('Legal opinion on the new contract terms'));
    expect(other.open_gates.map((g) => g.rule)).toEqual(['R2']);
    expect(other.unmet_requirements.map((r) => r.rule)).toEqual(['R2']);
  });
});

describe('framing and follow-up', () => {
  const framing = { criteria: [{ id: 'value', name: 'Value', weight: 3 }, { id: 'risk', name: 'Risk', weight: 1 }], options: [{ id: 'launch', title: 'Launch' }], reversibility: 'reversible' as const, stakes: 'low' as const };
  const evidence = { value: ['optimizer:business_case'], risk: ['critical-validator:rk1'] };
  const scores = (launch: number, wait: number) => [{ option_id: 'launch', scores: { value: launch, risk: 5 }, evidence }, { option_id: 'status-quo', scores: { value: wait, risk: 5 }, evidence }];

  it('chooses the path from reversibility and stakes, and always compares with doing nothing', async () => {
    const engine = new Engine(tmpDir());
    const light = await engine.start({ problem: 'Small', framing });
    expect(light.plan.graph).toBe('quick');
    expect(light.framing!.options.map((o) => o.id)).toEqual(['launch', 'status-quo']);
    expect(light.framing!.criteria[0].weight).toBe(0.75);
    expect((await engine.start({ problem: 'Big', framing: { ...framing, reversibility: 'irreversible' } })).plan.graph).toBe('full');
    await expect(engine.start({ problem: 'x', framing: { ...framing, criteria: [framing.criteria[0]] } })).rejects.toThrow(/two criteria/);
  });

  it('R9: the quick path on an irreversible decision needs a human answer', async () => {
    const engine = new Engine(tmpDir());
    const s = await engine.start({ problem: 'Big', graph: 'quick', framing: { ...framing, reversibility: 'irreversible' } });
    expect(s.open_gates.map((g) => g.id)).toEqual(['R11#1', 'R9#1']);
    const run = engine.open(s.run_id);
    run.respondToGate('R11#1', 'proceed', 'cli');
    run.respondToGate('R9#1', 'proceed', 'cli');
    expect(run.gates().filter((g) => g.status === 'open')).toHaveLength(0);
  });

  it('computes the totals and asks for a reason when the choice is not the best option', async () => {
    const engine = new Engine(tmpDir());
    const { run_id } = await engine.start({ problem: 'Small', framing });
    const run = engine.open(run_id);
    run.respondToGate('R11#1', 'proceed', 'cli');
    for (const e of [analytical(), critical(), optimizer()]) run.submit(e);
    expect((await run.synthesize(synthesis())).reasons.join(' ')).toMatch(/option_comparison is missing/);
    const decision = { statement: 'Launch', type: 'go', option_id: 'launch' };
    expect((await run.synthesize(synthesis({ main: { decision, option_comparison: scores(4, 8).slice(0, 1) } }))).reasons.join(' ')).toMatch(/does not score status-quo/);
    expect((await run.synthesize(synthesis({ main: { decision, option_comparison: scores(4, 8) } }))).reasons.join(' ')).toMatch(/why_not_top/);
    const ok = await run.synthesize(synthesis({ main: { decision, option_comparison: scores(8, 4) } }));
    expect(ok.accepted, ok.reasons.join('; ')).toBe(true);
    expect(ok.option_totals).toEqual([{ option_id: 'launch', total: 7.25 }, { option_id: 'status-quo', total: 4.25 }]);
    expect(ok.caps!.join(' ')).not.toMatch(/criteria and options were not fixed/);
  });

  it('refuses a synthesis without stop signals or with a review date already past, and lists the predictions due', async () => {
    const engine = new Engine(tmpDir());
    const { run_id } = await engine.start({ problem: 'Follow-up', graph: 'quick' });
    const run = engine.open(run_id);
    for (const e of [analytical(), critical({ severity: 9 }), optimizer(), predictive()]) run.submit(e);
    const tripwires = [{ signal: 's', threshold: 't', action: 'a' }];
    expect((await run.synthesize(synthesis({ main: { follow_up: { owner: 'Ada', review_date: '2099-01-01', tripwires: [] } } }))).reasons.join(' ')).toMatch(/tripwires/);
    const past = synthesis({ main: { follow_up: { owner: 'Ada', review_date: '2026-02-01', tripwires } } });
    expect((await run.synthesize(past)).reasons.join(' ')).toMatch(/not in the future/);
    expect((await run.synthesize(past, { asOf: '2026-01-01' })).accepted).toBe(true);
    const due = engine.memory.due();
    expect(due.length).toBe(3);
    expect(due[0].resolve_by).toBe('2026-02-01');
    engine.memory.recordOutcome(due[0].decision_id, due[0].prediction_id, 1);
    expect(engine.memory.due()).toHaveLength(2);
  });
});

describe('aggregation', () => {
  it('keeps minority positions instead of dropping them', () => {
    const view = aggregateRuns('critical-validator', [
      critical({ severity: 12, recommendation: 'pause_and_reconsider', provenance: { model_family: 'fam-a', run_index: 0 } }),
      critical({ severity: 15, recommendation: 'pause_and_reconsider', provenance: { model_family: 'fam-b', run_index: 1 } }),
      critical({ severity: 6, recommendation: 'proceed', risk: 'Key engineer leaves during the migration', driver: 'capacity_gap', provenance: { model_family: 'fam-c', run_index: 2 } }),
    ]);
    expect(view.runs).toBe(3);
    expect(view.families).toHaveLength(3);
    expect(view.consensus.recommendation).toBe('pause_and_reconsider');
    expect(view.minority_report.map((m) => m.kind)).toEqual(expect.arrayContaining(['recommendation', 'risk']));
    const risks = view.consensus.risks as { severity_median: number }[];
    expect(risks[0].severity_median).toBe(13.5);
  });
});

describe('graphs', () => {
  it('plans parallel waves from handoff dependencies', () => {
    const plan = planGraph(getSpec(), 'full', ['systemic']);
    expect(plan.waves[0].map((n) => n.agent)).toEqual(['analytical']);
    expect(plan.waves[1].map((n) => n.agent).sort()).toEqual(['creative-generative', 'emotional-intuitive', 'systemic']);
    expect(plan.waves.flat().find((n) => n.agent === 'critical-validator')!.multi_run).toBe(3);
    for (const id of Object.keys(getSpec().graphs)) expect(() => planGraph(getSpec(), id)).not.toThrow();
  });
});

describe('memory, patterns and calibration', () => {
  it('recalls similar decisions across languages of wording and scores outcomes', async () => {
    const engine = new Engine(tmpDir());
    for (const problem of ['Ristrutturazione: tagliare il 20% del personale per adottare AI', 'Lancio del nuovo prodotto SaaS in Germania', 'Ristrutturazione del personale nella divisione retail']) {
      const { run_id } = await engine.start({ problem, graph: 'quick' });
      const run = engine.open(run_id);
      run.submit(analytical());
      run.submit(critical());
      run.submit(optimizer());
      run.submit(predictive());
      expect((await run.synthesize(synthesis())).accepted).toBe(true);
    }
    const hits = await engine.memory.recall('ristrutturazione del personale', 2);
    expect(hits[0].problem).toMatch(/Ristrutturazione/);
    expect(matchPatterns(getSpec(), 'Valutiamo una ristrutturazione con esuberi').map((m) => m.id)).toContain('restructuring-survivor-syndrome');

    const rec = engine.memory.list()[0];
    const pred = rec.predictions!.find((p) => p.agent === 'predictive-strategic')!;
    engine.memory.recordOutcome(rec.id, pred.id, 1, 'happened');
    const report = calibrationReport(engine.memory.list(), 20);
    expect(report.resolved).toBe(1);
    expect(report.by_agent[0].key).toBe('predictive-strategic');
  });
});

describe('portable memory', () => {
  async function decide(engine: Engine, problem: string) {
    const { run_id } = await engine.start({ problem, graph: 'quick' });
    const run = engine.open(run_id);
    run.submit(analytical());
    run.submit(critical());
    run.submit(optimizer());
    run.submit(predictive());
    expect((await run.synthesize(synthesis())).accepted).toBe(true);
  }

  it('carries decisions, outcomes and reviewed patterns to another memory and merges without overwriting', async () => {
    const a = new Engine(tmpDir());
    for (const problem of ['Ristrutturazione del personale nella divisione retail', 'Ristrutturazione del personale nella divisione logistica', 'Ristrutturazione del personale nella divisione vendite']) await decide(a, problem);
    const [first] = a.memory.list();
    const [p1, p2] = first.predictions!;
    a.memory.recordOutcome(first.id, p1.id, 1);
    const candidates = await a.memory.patternCandidates();
    expect(candidates.length).toBeGreaterThan(0);
    a.memory.setPatternStatus(candidates[0].id, 'approved');

    const bundle = a.memory.exportBundle('test');
    expect(bundle.records).toHaveLength(3);
    expect(JSON.stringify(bundle.patterns)).not.toMatch(/centroid/);

    const b = new Engine(tmpDir());
    const first_import = await b.memory.importBundle(JSON.parse(JSON.stringify(bundle)));
    expect(first_import.added).toHaveLength(3);
    expect(first_import.patterns_added).toBe(1);
    expect(b.memory.readPatterns()[0].status).toBe('approved');
    expect((await b.memory.recall('ristrutturazione del personale', 1))[0].problem).toMatch(/Ristrutturazione/);
    expect(calibrationReport(b.memory.list(), 20).resolved).toBe(1);

    // A new outcome on the source fills the gap; a different local outcome is kept and reported.
    a.memory.recordOutcome(first.id, p2.id, 0);
    b.memory.recordOutcome(first.id, p1.id, 0);
    const second = await b.memory.importBundle(a.memory.exportBundle('test'));
    expect(second.updated).toEqual([first.id]);
    expect(second.unchanged).toHaveLength(2);
    expect(second.patterns_added).toBe(0);
    expect(second.conflicts).toEqual([{ id: first.id, prediction: p1.id, local: 0, incoming: 1 }]);
    expect(b.memory.get(first.id)!.predictions!.find((p) => p.id === p1.id)!.outcome).toBe(0);
    expect(b.memory.get(first.id)!.predictions!.find((p) => p.id === p2.id)!.outcome).toBe(0);
  });

  it('refuses files that are not bundles and reports invalid records', async () => {
    const b = new Engine(tmpDir());
    await expect(b.memory.importBundle({ records: [] })).rejects.toThrow(/not an AITS memory bundle/);
    const r = await b.memory.importBundle({ format: 'aits-memory-bundle', bundle_version: 1, records: [{ id: '../escape', version: '3.0' }], patterns: [] });
    expect(r.invalid).toHaveLength(1);
    expect(b.memory.list()).toHaveLength(0);
  });
});

describe('export', () => {
  it('produces a report, a verifiable log and an OTLP trace', async () => {
    const engine = new Engine(tmpDir());
    const { run_id } = await engine.start({ problem: 'Should we launch product X?', graph: 'quick' });
    const run = engine.open(run_id);
    run.submit(analytical({ provenance: { model_family: 'fam-a' } }));
    run.submit(critical({ provenance: { model_family: 'fam-b' } }));
    run.submit(optimizer({ provenance: { model_family: 'fam-a' } }));
    await run.synthesize(synthesis({ level: 'medium' }));
    const out = exportRun(run);
    expect(out.verification.ok).toBe(true);
    expect(out.files).toEqual(expect.arrayContaining(['report.md', 'log.jsonl', 'trace.otlp.json', 'envelopes.json', 'verification.json']));
    const report = fs.readFileSync(path.join(out.dir, 'report.md'), 'utf8');
    expect(report).toMatch(/Confidence computed by the engine \| \*\*medium\*\*/);
    const otlp = toOtlp(run) as { resourceSpans: { scopeSpans: { spans: { name: string }[] }[] }[] };
    const names = otlp.resourceSpans[0].scopeSpans[0].spans.map((s) => s.name);
    expect(names[0]).toBe('invoke_workflow aits.quick');
    expect(names).toContain('invoke_agent critical-validator');
  });
});

describe('neutrality', () => {
  it('the spec names no model or vendor', () => {
    const banned = /\b(claude|anthropic|openai|gpt-?\d|gemini|google|mistral|llama|opus|sonnet|haiku|fable|mythos)\b/i;
    for (const [file, text] of Object.entries(getSpec().files)) {
      const hit = text.match(banned);
      expect(hit ? `${file}: ${hit[0]}` : null).toBeNull();
    }
  });
});
