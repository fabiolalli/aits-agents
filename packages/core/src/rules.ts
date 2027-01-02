import type { RuleSpec, Selector, Spec } from './spec.ts';
import { getPathValues } from './util.ts';

/** An envelope as recorded in the log, valid or rejected. */
export interface RecordedEnvelope {
  seq: number;
  agent: string;
  envelope: Record<string, unknown>;
  hash: string;
  status: 'accepted' | 'rejected' | 'invalid';
  /** Who submitted it: the runtime hook that saw the agent's raw output, or the orchestrator. */
  source?: 'runtime' | 'orchestrator';
}

export interface GateAck {
  seq: number;
  gate_id: string;
  rule: string;
  decision: 'proceed' | 'provide_context' | 'override' | 'abort';
}

export interface GateState {
  id: string;
  rule: string;
  title: string;
  severity: 'blocking' | 'advisory';
  status: 'open' | 'closed';
  trigger_seqs: number[];
  agents: string[];
  reason: string;
}

export interface RequirementState {
  rule: string;
  title: string;
  agents: string[];
  mode: 'any' | 'all';
  trigger_seq: number;
  satisfied: boolean;
  satisfied_by?: number[];
  overridden: boolean;
}

function agentMatches(sel: Selector, agent: string): boolean {
  if (sel.agent) {
    const list = Array.isArray(sel.agent) ? sel.agent : [sel.agent];
    if (!list.includes(agent)) return false;
  }
  if (sel.agent_not && sel.agent_not.includes(agent)) return false;
  return true;
}

/** Items of the array at `path` with every field of `value` and not every field of `unless`. */
export function matchingItems(sel: Selector, envelope: unknown): Record<string, unknown>[] {
  const has = (item: Record<string, unknown>, want: Record<string, unknown>) => Object.entries(want).every(([k, v]) => item[k] === v);
  return getPathValues(envelope, sel.path)
    .flatMap((v) => (Array.isArray(v) ? v : []))
    .filter((i): i is Record<string, unknown> => !!i && typeof i === 'object')
    .filter((i) => has(i, (sel.value ?? {}) as Record<string, unknown>) && !(sel.unless && has(i, sel.unless)));
}

/** Words that say a gap exists, not what it is about. */
const GAP_FILLER = new Set('the and for are was has have its our that this with from missing unknown unavailable available lacking lack data information figure figures yet still been about del della dello dei delle degli dal dalla nel nella per con che sono manca mancano mancante mancanti dato dati informazione informazioni sconosciuto sconosciuta ignoto ignota disponibile disponibili ancora sul sulla sui sulle una uno gli'.split(' '));
const gapTokens = (s: string) => new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((t) => (t.length > 2 || /\d/.test(t)) && !GAP_FILLER.has(t)));
const NEGATION = new Set(['not', 'without', 'non', 'senza', 'nor', 'never', 'mai', 'nessun', 'nessuna']);
/**
 * True when `b` describes the gap the human already accepted as `a`. Strict on purpose: when in doubt
 * the gate is asked again. A word of `a` that is not in `b` may be the very thing that tells two gaps
 * apart ("enterprise customers", "SMB customers"), so none may be lost.
 */
export function sameGap(a: string, b: string): boolean {
  if (a.trim().toLowerCase() === b.trim().toLowerCase()) return true;
  const ta = gapTokens(a), tb = gapTokens(b);
  if (Math.min(ta.size, tb.size) < 3) return false;
  for (const t of ta) if (!tb.has(t)) return false;
  for (const t of tb) if (!ta.has(t) && NEGATION.has(t)) return false;
  // A figure that appears on one side only may well be a different gap.
  const numbers = (s: Set<string>) => [...s].filter((t) => /\d/.test(t)).sort().join();
  return numbers(ta) === numbers(tb) && ta.size / tb.size >= 0.6;
}

const gapsOf = (rule: RuleSpec, e: RecordedEnvelope): string[] =>
  (rule.when.any ?? []).filter((s) => s.op === 'any_item' && agentMatches(s, e.agent)).flatMap((s) => matchingItems(s, e.envelope)).map((i) => String(i.description ?? ''));

/** Drops the outputs whose gaps the human has all accepted already, on this rule or on a related one. */
function withoutAcceptedGaps(spec: Spec, rule: RuleSpec, seqs: number[], envelopes: RecordedEnvelope[], acks: GateAck[]): number[] {
  if (!rule.covers_same_gap_as) return seqs;
  const related = spec.rules.filter((r) => r.id === rule.id || rule.covers_same_gap_as!.includes(r.id));
  const answers = acks.filter((a) => a.decision !== 'abort' && related.some((r) => r.id === a.rule));
  if (!answers.length) return seqs;
  return seqs.filter((seq) => {
    const e = envelopes.find((x) => x.seq === seq)!;
    const accepted = answers
      .filter((a) => a.seq < seq)
      .flatMap((a) => {
        const r = related.find((x) => x.id === a.rule)!;
        return ruleTriggers(r, envelopes.filter((x) => x.seq < a.seq)).seqs.flatMap((s) => gapsOf(r, envelopes.find((x) => x.seq === s)!));
      });
    return !gapsOf(rule, e).every((g) => accepted.some((k) => sameGap(k, g)));
  });
}

export function selectorMatches(sel: Selector, agent: string, envelope: unknown): boolean {
  if (!agentMatches(sel, agent)) return false;
  const values = getPathValues(envelope, sel.path);
  switch (sel.op) {
    case 'exists':
      return values.length > 0 && values.some((v) => v !== undefined && v !== null);
    case 'truthy':
      return values.some((v) => !!v);
    case 'eq':
      return values.some((v) => v === sel.value);
    case 'in':
      return values.some((v) => (sel.value as unknown[]).includes(v));
    case 'gte':
      return values.some((v) => typeof v === 'number' && v >= (sel.value as number));
    case 'lte':
      return values.some((v) => typeof v === 'number' && v <= (sel.value as number));
    case 'count_gte':
      return values.some((v) => Array.isArray(v) && v.length >= (sel.value as number));
    case 'any_item':
      return matchingItems(sel, envelope).length > 0;
    default:
      return false;
  }
}

/**
 * Returns the sequence numbers of the envelopes that trigger a rule.
 * For `all`, the rule triggers only when every selector matches some envelope; the trigger is then
 * the latest of the matching envelopes, because that is when the condition became true.
 */
export function ruleTriggers(rule: RuleSpec, envelopes: RecordedEnvelope[]): { seqs: number[]; agents: string[] } {
  const pool = envelopes.filter((e) => e.status === 'accepted' || (rule.reject && e.status === 'rejected'));
  if (rule.when.any) {
    const hits = pool.filter((e) => rule.when.any!.some((s) => selectorMatches(s, e.agent, e.envelope)));
    return { seqs: hits.map((h) => h.seq), agents: [...new Set(hits.map((h) => h.agent))] };
  }
  if (rule.when.all) {
    const perSelector = rule.when.all.map((s) => pool.filter((e) => selectorMatches(s, e.agent, e.envelope)));
    if (perSelector.some((list) => list.length === 0)) return { seqs: [], agents: [] };
    const latest = Math.max(...perSelector.map((list) => Math.max(...list.map((e) => e.seq))));
    return { seqs: [latest], agents: [...new Set(perSelector.flat().map((e) => e.agent))] };
  }
  return { seqs: [], agents: [] };
}

/** Rules that reject an envelope outright (R1). Evaluated before the envelope is accepted. */
export function rejectingRules(spec: Spec, agent: string, envelope: unknown): RuleSpec[] {
  return spec.rules.filter((r) => r.reject && (r.when.any ?? []).some((s) => selectorMatches(s, agent, envelope)));
}

export interface StartConditions {
  /** A decision framed as irreversible or high-stakes was started on the quick path (R9). */
  shallow?: boolean;
  /** The framing the human has to confirm, in words (R11). */
  framing?: string;
}

export function computeGates(spec: Spec, envelopes: RecordedEnvelope[], acks: GateAck[], { shallow, framing }: StartConditions = {}): GateState[] {
  const gates: GateState[] = [];
  if (framing) gates.push(...episodes('R11', 'The human confirms criteria, weights, options, reversibility and stakes', 'blocking', [0], ['meta-orchestrator'], acks).map((g) => ({ ...g, reason: framing })));
  if (shallow) gates.push(...episodes('R9', 'Quick path chosen for an irreversible or high-stakes decision', 'blocking', [0], ['meta-orchestrator'], acks));
  const rulesWithGates = spec.rules.filter((r) => r.gate);
  for (const rule of rulesWithGates) {
    const { seqs, agents } = ruleTriggers(rule, envelopes);
    gates.push(...episodes(rule.id, rule.title, rule.gate!, withoutAcceptedGaps(spec, rule, seqs, envelopes, acks), agents, acks));
  }
  // R7: schema validation failures, built into the engine.
  const max = spec.policies.validation.max_failures_per_agent;
  const byAgent = new Map<string, RecordedEnvelope[]>();
  for (const e of envelopes) byAgent.set(e.agent, [...(byAgent.get(e.agent) ?? []), e]);
  const r7Seqs: number[] = [];
  const r7Agents: string[] = [];
  for (const [agent, list] of byAgent) {
    let streak = 0;
    for (const e of list) {
      if (e.status === 'invalid') {
        streak++;
        if (streak === max) {
          r7Seqs.push(e.seq);
          r7Agents.push(agent);
        }
      } else if (e.status === 'accepted') streak = 0;
    }
  }
  gates.push(...episodes('R7', 'Schema validation failed after a retry', 'blocking', r7Seqs.sort((a, b) => a - b), r7Agents, acks));
  return gates;
}

/**
 * A rule's gate reopens when it is triggered again after the last human answer.
 * Each episode gets a stable id `<rule>#<n>`.
 */
function episodes(rule: string, title: string, severity: 'blocking' | 'advisory', seqs: number[], agents: string[], acks: GateAck[]): GateState[] {
  if (seqs.length === 0) return [];
  const ruleAcks = acks.filter((a) => a.rule === rule).sort((a, b) => a.seq - b.seq);
  const out: GateState[] = [];
  let from = -1;
  ruleAcks.forEach((ack, i) => {
    const inEpisode = seqs.filter((s) => s > from && s < ack.seq);
    if (inEpisode.length) out.push({ id: `${rule}#${i + 1}`, rule, title, severity, status: 'closed', trigger_seqs: inEpisode, agents, reason: title });
    from = ack.seq;
  });
  const pending = seqs.filter((s) => s > from);
  if (pending.length) {
    out.push({ id: `${rule}#${ruleAcks.length + 1}`, rule, title, severity, status: 'open', trigger_seqs: pending, agents, reason: title });
  }
  return out;
}

export function computeRequirements(spec: Spec, envelopes: RecordedEnvelope[], acks: GateAck[], start: StartConditions = {}): RequirementState[] {
  const out: RequirementState[] = [];
  // Context given at a gate has to reach an agent that raised it, or it changes nothing.
  const gates = acks.some((a) => a.decision === 'provide_context') ? computeGates(spec, envelopes, acks, start) : [];
  for (const ack of acks.filter((a) => a.decision === 'provide_context')) {
    const agents = (gates.find((g) => g.id === ack.gate_id)?.agents ?? []).filter((a) => a !== 'meta-orchestrator' && spec.agents[a]);
    if (!agents.length) continue;
    const after = envelopes.filter((e) => e.status === 'accepted' && agents.includes(e.agent) && e.seq > ack.seq);
    out.push({
      rule: ack.rule,
      title: `The context given at gate ${ack.gate_id} has to be taken in by an agent that raised it`,
      agents,
      mode: 'any',
      trigger_seq: ack.seq,
      satisfied: after.length > 0,
      satisfied_by: after.length ? after.map((e) => e.seq) : undefined,
      overridden: acks.some((a) => a.rule === ack.rule && a.decision === 'override' && a.seq > ack.seq),
    });
  }
  for (const rule of spec.rules.filter((r) => r.require)) {
    const seqs = withoutAcceptedGaps(spec, rule, ruleTriggers(rule, envelopes).seqs, envelopes, acks);
    if (seqs.length === 0) continue;
    const trigger = Math.max(...seqs);
    const req = rule.require!;
    const mode = req.mode ?? 'any';
    const satisfiers = req.agents.map((agent) =>
      envelopes.filter((e) => e.status === 'accepted' && e.agent === agent && e.seq > trigger && (!req.where || selectorMatches(req.where, e.agent, e.envelope))),
    );
    const satisfied = mode === 'any' ? satisfiers.some((l) => l.length > 0) : satisfiers.every((l) => l.length > 0);
    const overridden = acks.some((a) => a.rule === rule.id && a.decision === 'override' && a.seq > trigger);
    out.push({
      rule: rule.id,
      title: rule.title,
      agents: req.agents,
      mode,
      trigger_seq: trigger,
      satisfied,
      satisfied_by: satisfied ? satisfiers.flat().map((e) => e.seq) : undefined,
      overridden,
    });
  }
  return out;
}
