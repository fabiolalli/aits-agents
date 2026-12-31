# Baseline prompt

The comparison answers one question: does the method decide better than the same model without it? Use this prompt, unchanged, in a fresh session with no skill, plugin or memory loaded, on the same model as the other labels. Save the JSON as `runs/plain/answer.json`.

It must stay neutral. A baseline told to run a premortem or to consider several perspectives already contains part of the method, and hides the difference being measured.

```
<the problem, exactly as in case.yaml>

Tell me what you would decide. Answer with this JSON only:
{
  "decision_type": "go | no_go | conditional_go | defer | redesign",
  "decision": "one sentence",
  "risks": [{ "risk": "plain words", "probability": 0.0 }],
  "minutes": 0
}
```

`minutes` is the time you measured. Give every label the same facts: if AITS received documents or could search the web, so must the baseline. For decisions that made the news, use a model whose training ends before the outcome, or it will remember instead of deciding.
