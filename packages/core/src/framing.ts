import { slugify } from './util.ts';

export type Reversibility = 'reversible' | 'partial' | 'irreversible';
export type Stakes = 'low' | 'medium' | 'high';

export interface FramingInput {
  criteria?: { id?: string; name: string; weight: number; why?: string }[];
  options?: { id?: string; title: string }[];
  reversibility?: Reversibility;
  stakes?: Stakes;
}

export interface Framing {
  criteria: { id: string; name: string; weight: number; why?: string }[];
  options: { id: string; title: string }[];
  reversibility: Reversibility;
  stakes: Stakes;
}

export const STATUS_QUO = 'status-quo';

/**
 * Fixes what the decision is judged on before any agent has assessed an option. Weights are
 * normalised to 1 and doing nothing is always one of the options, so "not yet" can win.
 */
export function buildFraming(input: FramingInput): Framing {
  const criteria = input.criteria ?? [];
  if (criteria.length < 2) throw new Error('framing needs at least two criteria');
  if (!input.reversibility || !['reversible', 'partial', 'irreversible'].includes(input.reversibility)) throw new Error('framing.reversibility must be reversible, partial or irreversible');
  if (!input.stakes || !['low', 'medium', 'high'].includes(input.stakes)) throw new Error('framing.stakes must be low, medium or high');
  const total = criteria.reduce((s, c) => s + c.weight, 0);
  if (criteria.some((c) => !c.name?.trim() || !(c.weight > 0)) || !Number.isFinite(total)) throw new Error('every criterion needs a name and a weight greater than 0');
  const options = (input.options ?? []).map((o) => ({ id: o.id ?? slugify(o.title, 32), title: o.title }));
  if (!options.some((o) => o.id === STATUS_QUO)) options.push({ id: STATUS_QUO, title: 'Do nothing for now' });
  const framing = {
    criteria: criteria.map((c) => ({ id: c.id ?? slugify(c.name, 32), name: c.name, weight: Number((c.weight / total).toFixed(4)), ...(c.why ? { why: c.why } : {}) })),
    options,
    reversibility: input.reversibility,
    stakes: input.stakes,
  };
  for (const [what, ids] of [['criterion', framing.criteria.map((c) => c.id)], ['option', options.map((o) => o.id)]] as const) {
    if (new Set(ids).size !== ids.length) throw new Error(`two entries share the same ${what} id`);
  }
  return framing;
}

/** Decisions that are hard to undo or that cost a lot when wrong deserve the full path. */
export const needsDepth = (f: Framing) => f.reversibility === 'irreversible' || f.stakes === 'high';

export function recommendedGraph(f: Framing): 'quick' | 'full' {
  return needsDepth(f) || (f.reversibility === 'partial' && f.stakes === 'medium') ? 'full' : 'quick';
}

/** The framing in one line, for the human who has to confirm it. */
export function describeFraming(f: Framing): string {
  const criteria = f.criteria.map((c) => `${c.name} ${Math.round(c.weight * 100)}%`).join(', ');
  return `Criteria: ${criteria}. Options: ${f.options.map((o) => o.title).join('; ')}. Reversibility: ${f.reversibility}. Stakes: ${f.stakes}.`;
}

export interface OptionScore {
  option_id: string;
  scores: Record<string, number>;
  /** For each criterion, what the score rests on: `<agent>:<id or section>`, `human:<gate id>` or `judgment`. */
  evidence?: Record<string, string[]>;
  total?: number;
}

/** Weighted totals of the comparison, computed by the engine from the weights fixed at the start. */
export function weightedTotals(f: Framing, comparison: OptionScore[]): { totals: { option_id: string; total: number }[]; errors: string[] } {
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const o of comparison) {
    if (seen.has(o.option_id)) errors.push(`option_comparison lists ${o.option_id} twice`);
    seen.add(o.option_id);
    for (const c of f.criteria) if (typeof o.scores?.[c.id] !== 'number') errors.push(`option_comparison: ${o.option_id} has no score for criterion ${c.id}`);
    for (const k of Object.keys(o.scores ?? {})) if (!f.criteria.some((c) => c.id === k)) errors.push(`option_comparison: ${k} is not one of the criteria fixed at the start`);
  }
  for (const o of f.options) if (!seen.has(o.id)) errors.push(`option_comparison does not score ${o.id}`);
  const totals = comparison
    .map((o) => ({ option_id: o.option_id, total: Number(f.criteria.reduce((s, c) => s + c.weight * (o.scores?.[c.id] ?? 0), 0).toFixed(3)) }))
    .sort((a, b) => b.total - a.total);
  return { totals, errors };
}
