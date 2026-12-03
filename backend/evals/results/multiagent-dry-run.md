## Evaluation results (DRY RUN: fake data, not real results)

- Date: 2026-12-03
- Mode: multiagent
- Models:
  - classifier: openai/gpt-oss-20b
  - fundamentalsAnalyst: openai/gpt-oss-20b
  - newsAnalyst: openai/gpt-oss-20b
  - reviewer: openai/gpt-oss-120b
  - supervisor: openai/gpt-oss-120b
  - chat: openai/gpt-oss-20b
- Resolver cases: 32 scored
- Pipeline runs: 12

### Company resolver (code only, no LLM)

| Metric | Result |
|---|---|
| Cases passed | 30 / 32 (93.8%) |
| Ticker accuracy (single-company cases) | 100% (20 checks) |
| Ambiguity / collision detection | 83.3% (6 cases) |
| Unneeded popups (clear name, popup shown) | 0% |
| Missed collisions (should have asked, did not) | 1 |

| Category | Passed | Total |
|---|---|---|
| india-single | 9 | 10 |
| ticker-collision | 2 | 3 |
| global-single | 7 | 7 |
| brand-name | 1 | 1 |
| ambiguous-name | 3 | 3 |
| explicit-ticker | 4 | 4 |
| private | 3 | 3 |
| fake | 1 | 1 |

### Full analysis pipeline

| Metric | Result |
|---|---|
| Runs completed without error | 100% of 12 |
| Report schema valid | 100% |
| Runs meeting all expectations | 91.7% |
| Private-company guardrails (PASS, 5-20% confidence, null metrics) | 1 / 2 |
| Average metrics filled per public report | 6.4 / 8 |
| Latency, seconds (mean / median / p95) | 12.7 / 12.2 / 16.3 |
| Verdict stability across repeats | not measured (use --repeat 3) |

### Failures to review

- Resolver: "TCS" expected MULTIPLE, got SINGLE (TCS.NS) (failed: status, includes)
- Resolver: "Wipro" expected SINGLE, got NO_MATCH (failed: status)
- Pipeline: "Koch Industries" run 1 failed: confidence5to20 (fake connection error)

_A failure can be a system bug or a wrong expectation in eval/dataset.js. Check each one by hand._