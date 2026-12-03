## Evaluation results

- Date: 2026-12-03
- Mode: workflow
- Model: openai/gpt-oss-120b
- Resolver cases: 32 scored
- Pipeline runs: 12

### Company resolver (code only, no LLM)

| Metric | Result |
|---|---|
| Cases passed | 31 / 32 (96.9%) |
| Ticker accuracy (single-company cases) | 100% (21 checks) |
| Ambiguity / collision detection | 83.3% (6 cases) |
| Unneeded popups (clear name, popup shown) | 0% |
| Missed collisions (should have asked, did not) | 0 |

| Category | Passed | Total |
|---|---|---|
| india-single | 10 | 10 |
| ticker-collision | 3 | 3 |
| global-single | 7 | 7 |
| brand-name | 1 | 1 |
| ambiguous-name | 2 | 3 |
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
| Average metrics filled per public report | 7.9 / 8 |
| Latency, seconds (mean / median / p95) | 9.6 / 9.3 / 14.3 |
| Verdict stability across repeats | not measured (use --repeat 3) |
| Tokens across runs (prompt / completion) | 22929 / 11750 |
| Total reviewer revisions | 0 |

### Failures to review

- Resolver: "Mahindra" expected MULTIPLE, got NO_MATCH (failed: status, includes)
- Pipeline: "Koch Industries" run 1 failed: marketPrivate, tickerPrivate

_A failure can be a system bug or a wrong expectation in eval/dataset.js. Check each one by hand._