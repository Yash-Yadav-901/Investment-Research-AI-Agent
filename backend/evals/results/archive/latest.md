## Evaluation results

- Date: 2026-12-02
- Model: openai/gpt-oss-120b
- Resolver cases: 2 scored
- Pipeline runs: 1

### Company resolver (code only, no LLM)

| Metric | Result |
|---|---|
| Cases passed | 2 / 2 (100%) |
| Ticker accuracy (single-company cases) | 100% (1 checks) |
| Ambiguity / collision detection | 100% (1 cases) |
| Unneeded popups (clear name, popup shown) | 0% |
| Missed collisions (should have asked, did not) | 0 |

| Category | Passed | Total |
|---|---|---|
| india-single | 1 | 1 |
| ticker-collision | 1 | 1 |

### Full analysis pipeline

| Metric | Result |
|---|---|
| Runs completed without error | 100% of 1 |
| Report schema valid | 100% |
| Runs meeting all expectations | 100% |
| Private-company guardrails (PASS, 5-20% confidence, null metrics) | 0 / 0 |
| Average metrics filled per public report | 8 / 8 |
| Latency, seconds (mean / median / p95) | 10.7 / 10.7 / 10.7 |
| Verdict stability across repeats | not measured (use --repeat 3) |
| Tokens across runs (prompt / completion) | 5570 / 2841 |
| Total reviewer revisions | 0 |

### Failures to review

None.

_A failure can be a system bug or a wrong expectation in eval/dataset.js. Check each one by hand._