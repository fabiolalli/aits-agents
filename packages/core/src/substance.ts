import type { Framing, OptionScore } from './framing.ts';

type Obj = Record<string, unknown>;
const list = (v: unknown): Obj[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as Obj[]) : []);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * What a schema cannot see: an output with the right shape and nothing in it. An agent that found
 * nothing has to say so in its own terms (a gap, a small risk), otherwise silence reads as approval.
 */
export function hollowOutput(agent: string, main: Obj): string[] {
  const errors: string[] = [];
  if (agent === 'analytical') {
    const facts = list(main.facts);
    if (!facts.length && !list(main.gaps).length) errors.push('/main_output reports neither a fact nor a gap: list what is known or what is missing');
    facts.forEach((f, i) => {
      if (f.source_confidence === 'high' && !String(f.source ?? '').trim()) errors.push(`/main_output/facts/${i} has source_confidence high and no source: name the source or lower the confidence`);
    });
  }
  if (agent === 'critical-validator' && !list(main.risk_map).length && !list(main.premortems).length) errors.push('/main_output reports no risk at all: name at least the most likely way this fails, however small');
  if (agent === 'optimizer') {
    const bc = (main.business_case ?? {}) as Obj;
    const amount = (v: unknown) => isNum((v as Obj | undefined)?.value);
    if (!list(bc.value_drivers).length && !amount(bc.net_value) && !amount(bc.npv)) errors.push('/main_output/business_case has no value driver and no net value: say where the value comes from, or that there is none');
  }
  if (agent === 'emotional-intuitive' && !list(main.stakeholder_maps).length) errors.push('/main_output/stakeholder_maps is empty: name at least the people who decide and those who bear the result');
  if (agent === 'systemic' && !list(main.feedback_loops).length && !list(main.leverage_points).length) errors.push('/main_output reports neither a feedback loop nor a leverage point');
  if (agent === 'foresight' && !list(main.options_scenarios_matrix).length) errors.push('/main_output/options_scenarios_matrix is empty: no option was tested against a scenario');
  return errors;
}

/** Marks a score that rests on the orchestrator's opinion and on no output. */
export const JUDGMENT = 'judgment';

/** What can be cited of an output: its items by id, and its sections by name when they hold something. */
export function evidenceIds(agent: string, main: unknown, out = new Set<string>()): Set<string> {
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      const id = (v as Obj).id;
      if (typeof id === 'string' && id) out.add(`${agent}:${id}`);
      Object.values(v).forEach(walk);
    }
  };
  walk(main);
  for (const [k, v] of Object.entries((main ?? {}) as Obj)) if (v && (typeof v !== 'object' || Object.keys(v).length)) out.add(`${agent}:${k}`);
  return out;
}

/**
 * Every score has to say what it rests on: an item of an output, an answer of the human, or
 * `judgment`. The engine cannot tell whether the item supports the score, but a reader can follow it.
 */
export function evidenceProblems(f: Framing, comparison: OptionScore[], known: Set<string>): string[] {
  const missing: string[] = [];
  const unknown = new Set<string>();
  for (const o of comparison) {
    for (const c of f.criteria) {
      const refs = o.evidence?.[c.id];
      if (!refs?.length) missing.push(`${o.option_id}/${c.id}`);
      else for (const r of refs) if (r !== JUDGMENT && !known.has(r)) unknown.add(r);
    }
  }
  const out: string[] = [];
  if (missing.length) out.push(`option_comparison: no evidence for ${missing.join(', ')}. Cite "<agent>:<id or section>" of an accepted output, "human:<gate id>" for an answer, or "${JUDGMENT}"`);
  if (unknown.size) out.push(`option_comparison cites evidence that is in no accepted output: ${[...unknown].join(', ')}`);
  return out;
}

/** Share of the criteria weight on which the score of an option rests on something other than judgment. */
export function supportedShare(f: Framing, option: OptionScore | undefined): number {
  return f.criteria.reduce((s, c) => s + ((option?.evidence?.[c.id] ?? []).some((r) => r !== JUDGMENT) ? c.weight : 0), 0);
}

const words = (s: string) => s.split(/[^\p{L}\p{N}]+/u).filter(Boolean).length;
/** A reason is more than a nod: three words at least. */
export const isReason = (text: string | undefined) => words(text ?? '') >= 3;

/**
 * True when words relayed as an approval read as a refusal ("No, wait", "Fermatevi"). It catches a
 * careless relay, not a dishonest one: only asking the human directly does that.
 */
export function readsAsRefusal(quote: string): boolean {
  const q = quote.trim().toLowerCase();
  if (!words(q)) return true;
  return /^(no|nope|stop|wait|don'?t|do not|ferm\w*|aspett\w*|non)(?![\p{L}])/u.test(q) && !/(proced|proceed|go ahead|go on|\bvai\b|andate|avanti|\bok\b|va bene|d'accordo|conferm|\bs[iì]\b|\byes\b|agree|problem|accett|accept)/u.test(q.replace(/non proced\w*|(don'?t|do not) proceed/g, ''));
}
