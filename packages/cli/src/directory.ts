import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { getSpec, parseFrontmatter } from '@fabiolalli/aits-core';
import { envelopeText } from './build.ts';

/**
 * Edition for public plugin directories that accept only text from unverified publishers: no hooks,
 * no local server, no scripts. Without the engine the rules hold as instructions, and every text
 * that promises enforcement is rewritten to say who does the check instead. The build fails if a
 * promise is left behind, so this edition cannot drift into claiming what it does not do.
 */
export const DIRECTORY_NAME = 'aits-decisions';
/**
 * This edition has a version of its own: it changes only when its text does. The directory refuses
 * automatically any update that changes the text of a plugin with commands, and then it takes an
 * appeal, so a release that touches only the engine must leave this folder exactly as it is.
 */
export const DIRECTORY_VERSION = '3.3.0';

const PATHS = `## Files of the method

Files referenced as \`references/...\`, \`playbooks/...\`, \`graphs/...\`, \`schemas/...\` or \`templates/...\` are in the plugin folder: \`\${CLAUDE_PLUGIN_ROOT}\`. Put that folder in front of the path before reading them. Paths such as \`.aits/\` are in the current project.
`;

const PROTOCOL = `## Protocol without the engine

This edition contains no program. You apply the checks yourself, in writing, so that the human can see them. Write \`enforcement: instructions only\` at the top of the synthesis.

1. **Start** — frame the decision, choose \`quick\` or \`full\` (irreversible, high stakes, or partly reversible with medium stakes means \`full\`), and add \`status-quo\` to the options. Show the human criteria with their weights, options, reversibility and stakes, and wait for their yes before running any agent (rule R11). Then create \`.aits/runs/<date>-<slug>.md\` with the problem, the framing, the human's words and the plan taken from the graph. Never change the criteria or their weights after this point: a correction means starting again.
2. **Execute by waves** — agents in the same wave have no dependency on each other: invoke them in parallel. Agents with \`required_by\` run only when that rule asks for them.
3. **Check every output** before using it, and append the result to the run file:
   - required fields present, enumerated values among those listed; if not, ask the agent once more with the exact errors
   - \`severity\` equals probability × impact; 5 or more is medium, 10 or more high, 15 or more critical; the overall level is not below the worst single risk
   - probabilities of alternative scenarios sum to at most 1; expected values follow from them
   - something in it: a fact or a gap from Analytical, and a source for every fact marked high; at least one risk from Critical-Validator; a value driver or a net value from Optimizer. If not, ask the agent once more
   - rules R1 to R12, one by one, on the corrected figures. When a figure was wrong, record both the declared and the corrected one
4. **Independent runs** — run Critical-Validator, Predictive-Strategic and Foresight three times when the decision is irreversible or high-stakes, once otherwise. Take the median of the numbers and list every position held by a minority. Runs never see each other, and a copy is not a second run.
5. **Gates** — stop, say which rule fired and why, and wait for the human. Record their words. You never answer for them. R6 and R10 do not accept a plain yes: ask for the reason. When the human adds context, run again an agent that raised the gate, with that context. One answer covers the same gap when another agent reports it again.
6. **Synthesis** — not before every gate is answered, every required agent has run or was skipped by the human, every option is scored on the criteria with its \`evidence\`, each reference exists in an output you have recorded, and \`follow_up\` has an owner, a future date and a tripwire. Compute the weighted totals in the open.
7. **Confidence** — the lowest among the agents that matter. At most medium when every agent ran on one model family, when the human overrode a rule, when fewer independent runs than planned were made, when less than half of the weight of the chosen option rests on outputs, or when the human did not confirm the framing before the analysis. Low when the scores of the chosen option are all \`judgment\`.
`;

const MEMORY = `## Who does what in this edition

There is no engine here: you read and write the files in \`.aits/memory/\` with the procedures below, only inside the current project.

| Function | How |
| --- | --- |
| SAVE | one JSON file per decision in \`records/\`, then the index |
| RECALL | read the index, open the closest records |
| LEARN | propose a pattern from three or more similar decisions; the human approves it |
| Outcomes | when a prediction reaches its date, ask the human what happened and write \`outcome\` as 0 or 1. With twenty or more resolved for an agent, report its Brier score next to its new estimates |

Never invent a past decision: an empty folder means none is known.
`;

const section = (text: string, title: RegExp, replacement: string): string => {
  const re = new RegExp(`^## ${title.source}[^\\n]*\\n[\\s\\S]*?(?=^## )`, 'm');
  if (!re.test(text)) throw new Error(`directory edition: section ${title} not found`);
  return text.replace(re, () => `${replacement}\n`);
};

/** Ordered: specific sentences first, then the general wording. */
const WORDING: [RegExp, string][] = [
  [/, which the engine evaluates and only a human can close/g, ', which only a human can close'],
  [/reads similar past decisions through the engine at start; the engine stores the decision record when it accepts the synthesis/g, 'reads similar past decisions at start and has the Memory agent store the decision record after the synthesis'],
  [/Read the similar past decisions returned by `aits_start_run` \(or `aits_recall`\)/g, 'Ask the Memory agent for similar past decisions, and for predictions that have reached their date'],
  [/The engine saves the decision record when it accepts the synthesis: do not write files in `\.aits\/memory\/` yourself/g, 'Have the Memory agent save the decision record in `.aits/memory/`'],
  [/Declared in `rules\.yaml` and evaluated by the engine after every envelope\. Rule ids match the engine output:/g, 'Declared in `rules.yaml`. Check them after every output:'],
  [/caps the engine confidence/g, 'caps the confidence at medium'],
  [/The synthesis you submit to the engine is this JSON object, passed unchanged; the engine refuses anything else\./g, 'The synthesis is this JSON object. Save it in the run file and present it to the human in plain words.'],
  [/The engine rejects anything else\./g, 'The orchestrator asks again for anything else.'],
  [/Do not compute the totals and do not change the weights: the engine does the first and refuses the second\./g, 'Show the calculation of the totals and do not change the weights.'],
  [/"memory id returned by aits_synthesize"/g, '"file written by the Memory agent"'],
  [/1\. `aits_start_run` returns the most similar past decisions from the engine's semantic memory; `aits_recall` searches again with a different query/g, '1. Ask the Memory agent for the most similar past decisions'],
  [/At synthesis close the engine writes the decision record[^\n]*/g, 'At synthesis close the Memory agent writes the decision record with its predictions. Outcomes are added later, with what the human reports.'],
  [/\(retrieved by the engine\)/g, '(retrieved by the Memory agent)'],
  [/are retrieved by the engine \(semantic memory\) when the run starts/g, 'are retrieved by the Memory agent when the run starts'],
  [/; the engine also derives them from risk maps and scenarios/g, ''],
  [/: the engine refuses the output otherwise/g, ''],
  [/The engine recomputes `severity` as probability × impact, derives `severity_level` from it and raises `overall_risk_level` to the worst single risk when it is lower\./g, '`severity` is probability × impact, `severity_level` follows from it, and `overall_risk_level` is never below the worst single risk. The orchestrator recomputes them.'],
  [/The engine recomputes/g, 'The orchestrator recomputes'],
  [/The engine plans it in waves; agents/g, 'Agents whose dependencies are met form a wave; agents'],
  [/3\. The engine writes it to/g, '3. Write it to'],
  [/4\. The engine updates/g, '4. Update'],
  [/ \(written by the engine\)/g, ''],
  [/runs every output through the AITS engine \(schemas, inviolable rules, human gates\)/g, 'checks every output against schemas and inviolable rules, stops at human gates'],
  [/Envelopes declaring 2\.0 are accepted by the 3\.0 engine\./g, 'Envelopes declaring 2.0 are still accepted.'],
  [/rules declared in\s+rules\.yaml and enforced by the AITS engine/g, 'rules declared in rules.yaml'],
  [/evaluated by the engine after every submitted envelope/g, 'checked by the orchestrator after every output'],
  [/are the ones the engine computed, not the declared ones/g, 'are the recomputed ones, not the declared ones'],
  [/is built into the\n(\s*)#?\s*engine: it depends/g, 'is not in this list:\n$1# it depends'],
  [/is built into the engine:/g, 'is applied by the orchestrator:'],
  [/feeds the engine confidence of the synthesis/g, 'feeds the confidence of the synthesis'],
  [/Figures the engine recomputes instead of trusting/g, 'Figures to recompute instead of trusting'],
  // Forecasts are not scored here: the setting would describe something this edition does not do.
  [/  # Distinct decisions they must come from[^\n]*\n  min_decisions_for_adjustment: \d+\n/g, ''],
  [/the engine aggregates the runs/g, 'the orchestrator aggregates the runs'],
  [/the engine marks the run as monoculture and caps confidence/g, 'the run is a monoculture and confidence is capped'],
  [/before the engine adjusts confidence/g, 'before past accuracy adjusts confidence'],
  [/Caps applied by the engine, regardless/g, 'Caps applied regardless'],
  [/Used by the engine for the diversity policy/g, 'Used for the diversity policy'],
  [/The engine computes the totals\./g, 'Totals are computed from the fixed weights.'],
  [/engine-theater|engineering-theater/g, 'engineering-theater'],
];

const ENFORCEMENT = `## Enforcement

In this edition the orchestrator applies the contract by hand: it checks each output against its schema, recomputes the figures that follow from others, evaluates the rules in \`rules.yaml\` and stops at every blocking gate. A failed check is retried once with the exact errors; a second failure is a mandatory gate (rule R7). The synthesis declares \`enforcement: instructions only\`.

---

`;

const words = (text: string) => WORDING.reduce((t, [from, to]) => t.replace(from, to), text)
  .replace(/\/aits-(full|quick|diverge|board)\b/g, `/${DIRECTORY_NAME}:$1`)
  .replace(/agents\/aits-dashboard\.md/g, 'templates/dashboard.md');

const FOLDER_URL = `https://github.com/fabiolalli/aits-agents/blob/main/directory/${DIRECTORY_NAME}`;

const README = `# AITS Decisions

AITS (Adaptive Intelligence Thinking System) helps you take a complex decision by separating the ways of looking at it. Eleven agents each do one job: facts, people, risks, value, alternatives, ethics, scenarios, systemic effects, robustness, memory, and one that runs the process. You keep the final word: at the critical points the analysis stops and asks you.

It evolves the idea behind Edward de Bono's parallel thinking and is described in the book *La mente adattiva* (Egea, 2025).

## Commands

| Command | When |
| --- | --- |
| \`/${DIRECTORY_NAME}:full\` | Irreversible or high-stakes decisions. Stops after every agent |
| \`/${DIRECTORY_NAME}:quick\` | Reversible decisions with moderate stakes. Stops only at mandatory gates |
| \`/${DIRECTORY_NAME}:diverge\` | You need more options before choosing |
| \`/${DIRECTORY_NAME}:board\` | State of the analysis, or an HTML page to share |

Example: \`/${DIRECTORY_NAME}:full Should we move customer support to an AI agent?\`

## What you get

- Criteria and weights confirmed by you before the options are assessed, with "do nothing" always among them
- A risk map, scenarios with probabilities, and disagreements between agents kept in view
- A decision with an owner, a review date and the signals that should make you stop or reopen it

## What it does on your computer

This plugin is made of text files only: no hooks, no server, no scripts. It writes the analyses and the decision memory in the \`.aits/\` folder of your project, as files you can read and delete. It sends nothing anywhere by itself. Some agents can use web search when your settings allow it.

## Limits

The rules are instructions followed by the model, not a program that enforces them. If you need enforcement, a tamper-evident log and measured calibration, use the edition with the deterministic engine from the [project repository](https://github.com/fabiolalli/aits-agents). AITS supports a decision and does not replace legal, financial or medical advice.

Website: [aits.fabiolalli.com](https://aits.fabiolalli.com). [Privacy](${FOLDER_URL}/PRIVACY.md). License: MIT.
`;

const PRIVACY = `# Privacy of the AITS Decisions plugin

This page covers the plugin only. The website aits.fabiolalli.com and its live trial have [their own notice](https://aits.fabiolalli.com/en/privacy).

## What the author receives

Nothing. The plugin has no server, no account and no usage statistics. The author cannot see your decisions.

## What stays on your computer

The plugin writes your analyses and the memory of your decisions in the \`.aits/\` folder of the project you work in. They contain what you wrote about the decision and the answers of the agents, so they can include names and other personal data if you mention them. Nothing deletes these files automatically: they stay until you remove them. Deleting the folder deletes everything the plugin has stored.

## What Claude processes

The text of your decision and the files the agents read are processed by Claude, under the terms and the privacy settings of your own Claude account.

## Web search

Some agents can search the web or open a page, when your settings allow it. In that case the search terms or the address of the page reach the search service or the site. They can reflect the content of your decision: switch web access off if the decision is confidential.

## Questions

Write from [fabiolalli.com/contatti](https://fabiolalli.com/contatti/). For a problem with the plugin, [open an issue](https://github.com/fabiolalli/aits-agents/issues) without personal or confidential data, because issues are public.
`;

export function buildDirectory(outRoot: string, assets: { license?: string; icon?: string } = {}) {
  const spec = getSpec();
  const dir = path.join(outRoot, 'directory', DIRECTORY_NAME);
  fs.rmSync(dir, { recursive: true, force: true });
  const write = (name: string, content: string) => {
    if (/\baits_[a-z]+|\bengine\b(?!s? of record)|enforced by|CLI are reachable/i.test(content.replace(/deterministic engine from the \[project|There is no engine here|without the engine/gi, ''))) {
      const line = content.split('\n').find((l) => /\baits_[a-z]+|\bengine\b|enforced by/i.test(l) && !/deterministic engine from the \[project|There is no engine here|without the engine/i.test(l));
      throw new Error(`directory edition: ${name} still refers to the engine: ${line?.trim().slice(0, 160)}`);
    }
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  };
  const TOOLS: Record<string, string[]> = { file_read: ['Read', 'Glob', 'Grep'], file_write: ['Write'], web_search: ['WebSearch'], web_fetch: ['WebFetch'] };

  for (const agent of Object.values(spec.agents)) {
    let body = envelopeText(agent.id, agent.body).replace('<!-- aits:runtime-paths -->', PATHS);
    if (agent.id === 'meta-orchestrator') body = section(body, /Engine Protocol/, PROTOCOL);
    if (agent.id === 'memory') body = section(body, /Engine Mapping/, MEMORY);
    const fm: Record<string, unknown> = { name: `aits-${agent.id}`, description: words(agent.description), color: agent.color, model: 'inherit' };
    if (agent.id !== 'meta-orchestrator') fm.tools = [...new Set(agent.capabilities.flatMap((c) => TOOLS[c] ?? []))].join(', ');
    write(`agents/aits-${agent.id}.md`, `---\n${Object.entries(fm).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n')}\n---\n\n${words(body).trimStart()}`);
  }
  for (const [name, content] of Object.entries(spec.files)) {
    if (name.startsWith('commands/')) {
      const { data, body } = parseFrontmatter(content);
      const lead = data.id === 'board' ? '' : `\n> Read \`\${CLAUDE_PLUGIN_ROOT}/agents/aits-meta-orchestrator.md\` and take that role in this conversation, so that gates reach the human directly. Graph: \`${data.graph}\`. Mode: \`${data.mode}\`. Each other agent runs as its own sub-agent.\n`;
      write(`commands/${data.id}.md`, `---\ndescription: ${JSON.stringify(words(String(data.description)))}\n---\n${lead}\n${words(body).trimStart()}`);
    } else if (/^(playbooks|graphs|schemas)\//.test(name) || ['rules.yaml', 'aits.spec.yaml'].includes(name)) {
      write(name, words(content).replace(/"engine_confidence"/g, '"computed_confidence"'));
    } else if (name.startsWith('references/')) {
      write(name, words(name.endsWith('agent-contract.md') ? section(content, /Enforcement/, ENFORCEMENT) : content));
    } else if (name === 'templates/dashboard.md') {
      write(name, words(parseFrontmatter(content).body.replace('<!-- aits:runtime-paths -->', PATHS)).trimStart());
    }
  }
  for (const f of ['rules.yaml', 'aits.spec.yaml']) YAML.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  write('README.md', README);
  write('PRIVACY.md', PRIVACY);
  write(
    '.claude-plugin/plugin.json',
    JSON.stringify(
      {
        name: DIRECTORY_NAME,
        displayName: 'AITS Decisions',
        version: DIRECTORY_VERSION,
        description: 'Eleven agents look at a complex decision from separate angles (facts, people, risks, value, options, ethics, scenarios), stop at the points only you can settle, and close with a choice, an owner and a review date.',
        author: { name: 'Fabio Lalli', url: 'https://github.com/fabiolalli' },
        homepage: 'https://aits.fabiolalli.com',
        repository: 'https://github.com/fabiolalli/aits-agents',
        privacyPolicyUrl: `${FOLDER_URL}/PRIVACY.md`,
        supportUrl: 'https://github.com/fabiolalli/aits-agents/issues',
        documentationUrl: `${FOLDER_URL}/README.md`,
        license: 'MIT',
        keywords: ['decision-making', 'critical-thinking', 'multi-agent', 'risk-assessment', 'human-in-the-loop'],
      },
      null,
      2,
    ) + '\n',
  );
  if (assets.license) fs.copyFileSync(assets.license, path.join(dir, 'LICENSE'));
  if (assets.icon) fs.copyFileSync(assets.icon, path.join(dir, '.claude-plugin', 'icon.png'));
  return dir;
}
