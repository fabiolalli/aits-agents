# AITS decision record

**Problem:** Raise the price of the SMB plan from 29 to 35 EUR per seat?

| Field | Value |
| --- | --- |
| Run | `2027-01-02_raise-the-price-of-the-smb-plan-from_5dd0a183` |
| Playbook graph | go-no-go |
| HITL mode | autonomous |
| State | completed |
| Decision | conditional_go |
| Confidence declared by the orchestrator | high |
| Confidence computed by the engine | **medium** |
| Log entries | 11 |
| Log head | `fe9bdca8a7519e9de0dd03162a09c358eef34cd94e4cc6b6a95d88c9db3a6798` |
| Log integrity | verified |
| Signed entries verified | 0 |

## Decision

Raise prices for new customers now; existing SMB customers move after 6 months with 90 days notice

- Condition: SMB churn below 3% at day 90

The increase creates value, but churn risk in SMB is high and two independent risk runs disagree on whether the main threat is churn or a competitive free tier.

### Options against the criteria fixed at the start

Reversibility: partial. Stakes: medium. Weights: Net revenue at 12 months 40%, SMB churn 40%, Ease of execution 20%.

| Option | Weighted total (0-10) |
| --- | --- |
| Raise it for new customers, others after 6 months (chosen) | 6.2 |
| Do nothing for now | 5.6 |
| Raise the price for everyone | 5.4 |

What the chosen option rests on, as cited by the orchestrator. The engine checked that each item exists, not that it supports the score.

| Criterion | Score | Evidence |
| --- | --- | --- |
| Net revenue at 12 months | 6 | optimizer:business_case |
| SMB churn | 7 | critical-validator:rk1, ethical-governance:recommended_conditions_for_proceeding |
| Ease of execution | 5 | judgment |

### Follow-up

Owner: Head of Pricing. Review on 2026-06-30.

| Signal | Threshold | Action |
| --- | --- | --- |
| SMB monthly churn | above 3% for two months in a row | Stop the migration of existing customers |
| Competitor launches a free tier | public announcement | Reopen the decision |

### Why the engine set this confidence

- weakest critical input: medium
- fewer independent runs than required (critical-validator 2 of 3, predictive-strategic 1 of 3): capped at medium

## Agent outputs

| Log # | Agent | Status | Confidence | Model family |
| --- | --- | --- | --- | --- |
| 2 | analytical | accepted | high | family-a |
| 3 | critical-validator | accepted | medium | family-a |
| 4 | critical-validator | accepted | medium | family-b |
| 5 | optimizer | accepted | medium | family-b |
| 6 | ethical-governance | accepted | medium | family-a |
| 7 | predictive-strategic | accepted | medium | family-b |

## Diversity

- Families that produced outputs: family-a, family-b
- Families available in the configuration: none configured
- Monoculture: no (as declared by the runtime, not verified)
- critical-validator: 2 independent run(s), policy asks for 3 (below policy: minority positions may be missing)
- predictive-strategic: 1 independent run(s), policy asks for 3 (below policy: minority positions may be missing)

## Gates and human decisions

- **R11#1** The human confirms criteria, weights, options, reversibility and stakes (blocking) — proceed, answered via cli: "Criteri e pesi vanno bene così"
- **R3#1** High risk requires Ethical-Governance or Predictive-Strategic (blocking) — proceed, answered via cli: "Procedi, ma con grandfathering per i clienti SMB storici"

## Rule requirements

- R3 High risk requires Ethical-Governance or Predictive-Strategic: satisfied by log entries 6, 7

## Predictions registered for calibration

| Id | Agent | Probability | Statement |
| --- | --- | --- | --- |
| critical-validator-r0-e3-churn-spike | critical-validator | 0.55 | SMB monthly churn exceeds 3% within 90 days |
| critical-validator-r1-e4-churn-spike | critical-validator | 0.4 | SMB monthly churn exceeds 3% within 90 days |
| critical-validator-r1-e4-risk-rk3 | critical-validator | 0.5 | Risk materialises: Competitor answers with a free tier |
| predictive-strategic-r0-e7-scenario-sc1 | predictive-strategic | 0.5 | Scenario occurs: Customers absorb the increase |
| predictive-strategic-r0-e7-scenario-sc2 | predictive-strategic | 0.3 | Scenario occurs: Competitor launches a free tier |
| predictive-strategic-r0-e7-scenario-sc3 | predictive-strategic | 0.2 | Scenario occurs: SMB budgets shrink |

## Evidence for oversight and record-keeping

This record supports, and does not by itself establish, compliance with obligations such as those of the EU AI Act on record-keeping (Art. 12), human oversight (Art. 14), deployer duties including log retention (Art. 26) and the right to an explanation of individual decisions (Art. 86). Applicability depends on the use case and must be assessed by counsel.

| Evidence | Where |
| --- | --- |
| Every agent output, validation result and human decision, in order | `log.jsonl` (hash-chained) |
| Integrity check of the log | `verification.json` |
| Who decided each gate and through which channel | Gates section above, `via` field |
| Inputs behind the decision | `envelopes.json` |
| Execution trace for observability systems | `trace.otlp.json` |

_Generated by AITS engine 3.3.0._
