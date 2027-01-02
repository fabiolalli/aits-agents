import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { Engine, extractEnvelope, type FramingInput } from '@fabiolalli/aits-core';

/**
 * Eval harness. A case is a past decision with a known outcome. For each case, one or more labelled
 * sets of recorded envelopes (for example "v2" and "v3", produced with the same models) are replayed
 * through the engine and scored against what actually happened.
 *
 * eval/cases/<id>/case.yaml
 * eval/cases/<id>/runs/<label>/*.json    (agent envelopes, synthesis last)
 * eval/cases/<id>/runs/<label>/answer.json   (instead of envelopes: a plain model with no method, see baseline-prompt.md)
 */
export interface EvalCase {
  id: string;
  synthetic?: boolean;
  problem: string;
  graph?: string;
  decided_on?: string | Date;
  framing?: FramingInput;
  truth: {
    materialized_risks?: string[];
    scenario_occurred?: string;
    expected_gates?: string[];
    decision_was_right?: boolean;
    /** What should have been decided, known today. Scores the choice of each label. */
    right_decision?: string[];
  };
}

interface PlainAnswer {
  decision_type: string;
  risks: { risk: string; probability: number }[];
  minutes?: number;
}

const words = (s: string) => new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3));
function overlaps(a: string, b: string) {
  const wa = words(a), wb = words(b);
  let n = 0;
  for (const w of wa) if (wb.has(w)) n++;
  return wa.size && wb.size ? n / Math.min(wa.size, wb.size) >= 0.5 : false;
}

export interface EvalRow {
  case: string;
  synthetic: boolean;
  label: string;
  envelopes: number;
  invalid_envelopes: number;
  gates: string[];
  gate_recall: number | null;
  risk_recall: number | null;
  brier: number | null;
  synthesis_accepted: boolean | null;
  engine_confidence: string | null;
  decision_was_right: boolean | null;
  decision_matches: boolean | null;
  elapsed_minutes: number | null;
}

export async function scoreCase(caseDir: string) {
  const c = YAML.parse(fs.readFileSync(path.join(caseDir, 'case.yaml'), 'utf8')) as EvalCase;
  const runsDir = path.join(caseDir, 'runs');
  const labels = fs.existsSync(runsDir) ? fs.readdirSync(runsDir).filter((d) => fs.statSync(path.join(runsDir, d)).isDirectory()).sort() : [];
  const results: EvalRow[] = [];
  const right = (type: string | undefined) => (c.truth.right_decision?.length && type ? c.truth.right_decision.includes(type) : null);
  for (const label of labels) {
    const plainFile = path.join(runsDir, label, 'answer.json');
    if (fs.existsSync(plainFile)) {
      const a = JSON.parse(fs.readFileSync(plainFile, 'utf8')) as PlainAnswer;
      const happened = c.truth.materialized_risks ?? [];
      const scored = a.risks.map((r) => (r.probability - (happened.some((m) => overlaps(m, r.risk)) ? 1 : 0)) ** 2);
      results.push({
        case: c.id,
        synthetic: !!c.synthetic,
        label,
        envelopes: 0,
        invalid_envelopes: 0,
        gates: [] as string[],
        gate_recall: null,
        risk_recall: happened.length ? happened.filter((m) => a.risks.some((r) => overlaps(m, r.risk))).length / happened.length : null,
        brier: scored.length ? Number((scored.reduce((s, x) => s + x, 0) / scored.length).toFixed(4)) : null,
        synthesis_accepted: null,
        engine_confidence: null,
        decision_was_right: c.truth.decision_was_right ?? null,
        decision_matches: right(a.decision_type),
        elapsed_minutes: a.minutes ?? null,
      });
      continue;
    }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aits-eval-'));
    try {
      const engine = new Engine(tmp);
      const { run_id } = await engine.start({ problem: c.problem, graph: c.graph ?? 'full', mode: 'autonomous', framing: c.framing });
      const run = engine.open(run_id);
      if (run.gates().some((g) => g.id === 'R11#1')) run.respondToGate('R11#1', 'proceed', 'cli', { justification: 'framing of the case file' });
      const files = fs.readdirSync(path.join(runsDir, label)).filter((f) => f.endsWith('.json')).sort();
      const envs = files.map((f) => extractEnvelope(fs.readFileSync(path.join(runsDir, label, f), 'utf8'))).filter(Boolean) as Record<string, unknown>[];
      const synth = envs.filter((e) => e.agent === 'meta-orchestrator').at(-1);
      let invalid = 0;
      for (const e of envs.filter((x) => x.agent !== 'meta-orchestrator')) if (run.submit(e).status === 'invalid') invalid++;
      const gates = run.gates().map((g) => g.rule);
      // Gates are answered "proceed" so that the replay can reach the synthesis.
      for (const g of run.gates().filter((x) => x.status === 'open')) run.respondToGate(g.id, 'proceed', 'cli', { justification: 'eval replay of a past decision' });
      const synthesis = synth ? await run.synthesize(synth, { asOf: c.decided_on ? new Date(c.decided_on).toISOString().slice(0, 10) : undefined }) : undefined;

      const risks = envs.filter((e) => e.agent === 'critical-validator').flatMap((e) => ((e.main_output as { risk_map?: { risk: string }[] }).risk_map ?? []).map((r) => r.risk));
      const materialized = c.truth.materialized_risks ?? [];
      const caught = materialized.filter((m) => risks.some((r) => overlaps(m, r)));
      const preds = run.predictions();
      const scored = preds
        .map((p) => {
          let y: 0 | 1 | undefined;
          if (p.statement.startsWith('Risk materialises')) y = materialized.some((m) => overlaps(m, p.statement)) ? 1 : 0;
          const occurred = c.truth.scenario_occurred;
          if (p.statement.startsWith('Scenario occurs') && occurred) y = p.id.endsWith(`scenario-${occurred}`) || overlaps(occurred, p.statement) ? 1 : 0;
          return y === undefined ? undefined : (p.probability - y) ** 2;
        })
        .filter((x): x is number => x !== undefined);
      const expected = c.truth.expected_gates ?? [];
      const ts = envs.map((e) => Date.parse(String(e.timestamp))).filter((n) => !Number.isNaN(n));
      results.push({
        case: c.id,
        synthetic: !!c.synthetic,
        label,
        envelopes: envs.length,
        invalid_envelopes: invalid,
        gates: [...new Set(gates)],
        gate_recall: expected.length ? expected.filter((g) => gates.includes(g)).length / expected.length : null,
        risk_recall: materialized.length ? caught.length / materialized.length : null,
        brier: scored.length ? Number((scored.reduce((s, x) => s + x, 0) / scored.length).toFixed(4)) : null,
        synthesis_accepted: (synthesis?.accepted ?? false) as boolean | null,
        engine_confidence: (synthesis?.engine_confidence ?? null) as string | null,
        decision_was_right: c.truth.decision_was_right ?? null,
        decision_matches: right((synth?.main_output as { decision?: { type?: string } } | undefined)?.decision?.type),
        elapsed_minutes: ts.length > 1 ? Number(((Math.max(...ts) - Math.min(...ts)) / 60000).toFixed(1)) : null,
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  return results;
}

/**
 * Averages by label over the real cases that every label covers: comparing labels on different
 * cases would measure the cases, not the method. Synthetic cases never enter the averages.
 */
export function compareLabels(rows: EvalRow[]): string[] {
  const real = rows.filter((r) => !r.synthetic);
  const labels = [...new Set(real.map((r) => r.label))].sort();
  const shared = [...new Set(real.map((r) => r.case))].filter((c) => labels.every((l) => real.some((r) => r.case === c && r.label === l)));
  if (!labels.length || !shared.length) return ['No comparison between labels: it needs real cases (not synthetic) recorded with every label.'];
  const mean = (v: (number | null)[]) => {
    const n = v.filter((x): x is number => x !== null);
    return n.length ? (n.reduce((a, b) => a + b, 0) / n.length).toFixed(3) : '';
  };
  const of = (l: string) => real.filter((r) => r.label === l && shared.includes(r.case));
  return [
    `Comparison on ${shared.length} real case(s) recorded with every label${shared.length < 15 ? '. Fewer than 15 cases: read it as an indication, not as a result' : ''}.`,
    '',
    '| Label | Right choice | Risk recall | Brier (lower is better) | Minutes |',
    '| --- | --- | --- | --- | --- |',
    ...labels.map((l) => `| ${l} | ${mean(of(l).map((r) => (r.decision_matches === null ? null : Number(r.decision_matches))))} | ${mean(of(l).map((r) => r.risk_recall))} | ${mean(of(l).map((r) => r.brier))} | ${mean(of(l).map((r) => r.elapsed_minutes))} |`),
  ];
}

export async function runEval(dir: string) {
  const casesDir = path.join(dir, 'cases');
  const cases = fs.existsSync(casesDir) ? fs.readdirSync(casesDir).filter((d) => fs.existsSync(path.join(casesDir, d, 'case.yaml'))).sort() : [];
  const rows = (await Promise.all(cases.map((c) => scoreCase(path.join(casesDir, c))))).flat();
  const fmt = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'number' ? String(Number(v.toFixed(3))) : String(v));
  const yes = (v: boolean | null) => (v === null ? '' : v ? 'yes' : 'no');
  const md = [
    '| Case | Label | Synthetic | Invalid | Gates | Gate recall | Risk recall | Brier | Right choice | Synthesis | Engine confidence | Minutes |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map((r) => `| ${r.case} | ${r.label} | ${r.synthetic ? 'yes' : 'no'} | ${r.invalid_envelopes} | ${r.gates.join(' ')} | ${fmt(r.gate_recall)} | ${fmt(r.risk_recall)} | ${fmt(r.brier)} | ${yes(r.decision_matches)} | ${r.synthesis_accepted === null ? '' : r.synthesis_accepted ? 'accepted' : 'refused'} | ${fmt(r.engine_confidence)} | ${fmt(r.elapsed_minutes)} |`),
    '',
    ...compareLabels(rows),
  ].join('\n');
  return { rows, markdown: md };
}
