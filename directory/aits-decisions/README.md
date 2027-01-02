# AITS Decisions

AITS (Adaptive Intelligence Thinking System) helps you take a complex decision by separating the ways of looking at it. Eleven agents each do one job: facts, people, risks, value, alternatives, ethics, scenarios, systemic effects, robustness, memory, and one that runs the process. You keep the final word: at the critical points the analysis stops and asks you.

It evolves the idea behind Edward de Bono's parallel thinking and is described in the book *La mente adattiva* (Egea, 2025).

## Commands

| Command | When |
| --- | --- |
| `/aits-decisions:full` | Irreversible or high-stakes decisions. Stops after every agent |
| `/aits-decisions:quick` | Reversible decisions with moderate stakes. Stops only at mandatory gates |
| `/aits-decisions:diverge` | You need more options before choosing |
| `/aits-decisions:board` | State of the analysis, or an HTML page to share |

Example: `/aits-decisions:full Should we move customer support to an AI agent?`

## What you get

- Criteria and weights confirmed by you before the options are assessed, with "do nothing" always among them
- A risk map, scenarios with probabilities, and disagreements between agents kept in view
- A decision with an owner, a review date and the signals that should make you stop or reopen it

## What it does on your computer

This plugin is made of text files only: no hooks, no server, no scripts. It writes the analyses and the decision memory in the `.aits/` folder of your project, as files you can read and delete. It sends nothing anywhere by itself. Some agents can use web search when your settings allow it.

## Limits

The rules are instructions followed by the model, not a program that enforces them. If you need enforcement, a tamper-evident log and measured calibration, use the edition with the deterministic engine from the [project repository](https://github.com/fabiolalli/aits-agents). AITS supports a decision and does not replace legal, financial or medical advice.

Website: [aits.fabiolalli.com](https://aits.fabiolalli.com). [Privacy](https://github.com/fabiolalli/aits-agents/blob/main/directory/aits-decisions/PRIVACY.md). License: MIT.
