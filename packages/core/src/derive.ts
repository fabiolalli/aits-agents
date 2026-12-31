import type { Policies } from './spec.ts';

type Obj = Record<string, unknown>;

/** A number or level the agent declared and the engine replaced with the one it computed. */
export interface Correction {
  path: string;
  declared: unknown;
  computed: unknown;
}

const LEVELS = ['low', 'medium', 'high', 'critical'] as const;
type RiskLevel = (typeof LEVELS)[number];
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const round = (v: number, d = 4) => Number(v.toFixed(d));
const list = (v: unknown): Obj[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as Obj[]) : []);

export function severityLevel(severity: number, policies: Policies): RiskLevel {
  const t = policies.derivation.severity_levels;
  if (severity >= t.critical) return 'critical';
  if (severity >= t.high) return 'high';
  if (severity >= t.medium) return 'medium';
  return 'low';
}

/**
 * Recomputes every figure that follows from others in the same output. A model can get arithmetic
 * wrong, and a severity written one point too low is enough to miss rule R3: the rules therefore
 * read the computed values. Figures that cannot be repaired without guessing are returned as errors.
 */
export function deriveFigures(agent: string, envelope: Obj, policies: Policies, scenarioProbabilities: Record<string, number> = {}): { corrections: Correction[]; errors: string[] } {
  const corrections: Correction[] = [];
  const errors: string[] = [];
  const main = (envelope.main_output ?? {}) as Obj;
  const fix = (path: string, declared: unknown, computed: unknown) => {
    const same = isNum(declared) && isNum(computed) ? Math.abs(declared - computed) <= Math.max(0.005, Math.abs(computed) * 0.005) : declared === computed;
    if (!same) corrections.push({ path, declared: declared ?? null, computed });
  };

  if (agent === 'critical-validator') {
    let worst = 0;
    for (const key of ['risk_map', 'premortems']) {
      list(main[key]).forEach((r, i) => {
        if (!isNum(r.probability) || !isNum(r.impact)) {
          if (isNum(r.severity)) worst = Math.max(worst, r.severity);
          return;
        }
        const severity = r.probability * r.impact;
        worst = Math.max(worst, severity);
        fix(`main_output.${key}.${i}.severity`, r.severity, severity);
        if (key === 'risk_map') fix(`main_output.${key}.${i}.severity_level`, r.severity_level, severityLevel(severity, policies));
      });
    }
    // The overall level is a judgment and may be higher than the worst single risk, never lower.
    const floor = severityLevel(worst, policies);
    const declared = main.overall_risk_level as RiskLevel;
    if (worst > 0 && LEVELS.indexOf(declared) < LEVELS.indexOf(floor)) fix('main_output.overall_risk_level', declared, floor);
  }

  const checkScenarios = (items: Obj[], where: string, exclusive: unknown, value: (s: Obj) => unknown) => {
    const probs = items.map(value).filter(isNum);
    const sum = probs.reduce((a, b) => a + b, 0);
    if (exclusive !== false && sum > 1 + policies.derivation.probability_tolerance) {
      errors.push(`${where} the probabilities of alternative scenarios sum to ${round(sum, 3)}: they must not exceed 1. Rescale them, or set scenarios_mutually_exclusive to false if several can occur together`);
    }
  };

  if (agent === 'predictive-strategic') {
    checkScenarios(list(main.scenarios), '/main_output/scenarios', main.scenarios_mutually_exclusive, (s) => (s.probability as Obj | undefined)?.point);
    list(main.scenarios).forEach((s, i) => {
      const p = s.probability as { point?: number; interval?: number[] } | undefined;
      if (isNum(p?.point) && p?.interval && (p.point < p.interval[0] || p.point > p.interval[1])) errors.push(`/main_output/scenarios/${i}/probability the point ${p.point} is outside its own interval [${p.interval.join(', ')}]`);
    });
    // Expected value of an option: probability of each scenario times the option's net value in it.
    const byOption = new Map<string, { sum: number; n: number }>();
    const scenarios = list(main.scenarios);
    for (const s of scenarios) {
      const p = (s.probability as Obj | undefined)?.point;
      for (const o of list((s.decision_outcome_under_scenario as Obj | undefined)?.per_option)) {
        if (!isNum(p) || !isNum(o.net_value_under_scenario)) continue;
        const cur = byOption.get(String(o.option_id)) ?? { sum: 0, n: 0 };
        byOption.set(String(o.option_id), { sum: cur.sum + p * o.net_value_under_scenario, n: cur.n + 1 });
      }
    }
    if (main.scenarios_mutually_exclusive !== false) {
      list(main.robustness_ranking).forEach((r, i) => {
        const ev = byOption.get(String(r.option_id));
        if (ev && ev.n === scenarios.length && isNum(r.expected_value_weighted_by_probability)) fix(`main_output.robustness_ranking.${i}.expected_value_weighted_by_probability`, r.expected_value_weighted_by_probability, round(ev.sum));
      });
    }
  }

  if (agent === 'foresight') {
    const inventory = list(main.scenarios_inventory);
    checkScenarios(inventory, '/main_output/scenarios_inventory', main.scenarios_mutually_exclusive, (s) => s.probability);
    const probs: Record<string, number> = { ...scenarioProbabilities };
    for (const s of inventory) if (isNum(s.probability)) probs[String(s.scenario_id)] = s.probability;
    const cells = list(main.options_scenarios_matrix);
    const used = new Set(cells.map((c) => String(c.scenario_id)));
    if (main.scenarios_mutually_exclusive !== false && [...used].every((s) => isNum(probs[s]))) {
      list(main.robustness_ranking).forEach((r, i) => {
        const own = cells.filter((c) => c.option_id === r.option_id);
        const values = own.map((c) => (c.outcome_quantitative as Obj | undefined)?.value);
        if (own.length !== used.size || !values.every(isNum) || !isNum(r.expected_value_probability_weighted)) return;
        const ev = own.reduce((s, c, k) => s + probs[String(c.scenario_id)] * (values[k] as number), 0);
        fix(`main_output.robustness_ranking.${i}.expected_value_probability_weighted`, r.expected_value_probability_weighted, round(ev));
      });
    }
  }
  return { corrections, errors };
}

/** The envelope the rules read: the recorded one, with the engine's figures in place of the declared ones. */
export function applyCorrections(envelope: Obj, corrections: Correction[] | undefined): Obj {
  if (!corrections?.length) return envelope;
  const out = structuredClone(envelope);
  for (const c of corrections) {
    const parts = c.path.split('.');
    let cur: unknown = out;
    for (const p of parts.slice(0, -1)) cur = (cur as Obj)[p];
    (cur as Obj)[parts.at(-1)!] = c.computed;
  }
  return out;
}
