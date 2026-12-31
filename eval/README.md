# AITS eval harness

Measures a release against decisions whose outcome is already known.

Each case lives in `cases/<id>/`:

- `case.yaml`: the problem as it was framed, the playbook graph, and the truth (risks that materialised, scenario that occurred, gates that should have fired, whether the decision was right). Start from `template/case.yaml`.
- `runs/<label>/*.json`: the agent envelopes recorded for that case, one file per output, the synthesis last. Use one label per version (for example `v2` and `v3`), produced with the same models, so that differences come from the method and not from the model.

To compare with a model that uses no method, add `runs/plain/answer.json`, produced with [`baseline-prompt.md`](./baseline-prompt.md). Record each case with `plain`, `quick` and `full`, more than once if you can: single runs vary. When at least one real case has every label, the report ends with their averages. If `full` does not beat `quick`, the extra agents are not earning their cost and the default path should change.

`truth.right_decision` in `case.yaml` lists the decision types that, knowing the outcome, would have been right. Write it before looking at the outputs.

Run:

```
node ../skills/aits/scripts/aits.mjs eval .
```

For each case and label the harness replays the envelopes through the engine and reports invalid outputs, gates fired, gate recall, risk recall, Brier score of the predictions, whether the choice was among the right ones, whether the synthesis was accepted, the engine confidence and the elapsed time between the first and the last output. Gates are answered `proceed` during the replay so that it can reach the synthesis.

`cases/demo-pricing-change` is synthetic: it only shows the format. Real cases should be anonymised before publication.

## Activation set

`triggers.json` lists requests that must load the skill and requests that must not, in English and Italian. The description in `SKILL.md` decides when a runtime loads AITS, so change it only after measuring this set: send each query in a fresh session where AITS is installed next to other skills, and record whether it was loaded. Report the share of correct activations separately for queries that should and should not trigger, for every runtime and model family you support. A description that fires on everything costs as much as one that never fires.

## Matrix

The method is neutral with respect to models, and the tests have to show it. Run the same cases and the activation set for each tier (`deep`, `standard`, `fast`) on at least two model families and on each runtime you ship to, and keep the results in `results/<date>-<runtime>-<family>.md`. A gap between families on the same case is a finding, not noise.
