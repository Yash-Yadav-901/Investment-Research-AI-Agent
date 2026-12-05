## Evaluation results

Rows come from 2 different runs.
- Date: 2026-12-04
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
| Runs meeting all expectations | 100% |
| Private-company guardrails (PASS, 5-20% confidence, null metrics) | 2 / 2 |
| Average metrics filled per public report | 7.9 / 8 |
| Latency, seconds (mean / median / p95) | 9.4 / 7.7 / 14.3 |
| Verdict stability across repeats | not measured (use --repeat 3) |
| Tokens across runs (prompt / completion) | 22932 / 11845 |
| Total reviewer revisions | 0 |

| Company | Run Date | Decision | Metrics | Latency (s) | Tokens (in/out) | Revisions | Result |
|---|---|---|---|---|---|---|---|
| Tata Consultancy Services | 2026-12-03 | INVEST (85%) | 8/8 | 14.3 | 1898/1032 | 0 | PASS |
| Infosys | 2026-12-03 | PASS (68%) | 8/8 | 6.6 | 1842/1202 | 0 | PASS |
| HDFC Bank | 2026-12-03 | INVEST (70%) | 7/8 | 11.7 | 1867/1067 | 0 | PASS |
| Reliance Industries | 2026-12-03 | INVEST (78%) | 8/8 | 7.3 | 1860/1072 | 0 | PASS |
| Apple | 2026-12-03 | INVEST (70%) | 8/8 | 7.6 | 1742/952 | 0 | PASS |
| Microsoft | 2026-12-03 | INVEST (70%) | 8/8 | 11.8 | 1796/1262 | 0 | PASS |
| NVIDIA | 2026-12-03 | INVEST (70%) | 8/8 | 9.3 | 1954/1037 | 0 | PASS |
| Google | 2026-12-03 | PASS (70%) | 8/8 | 11.8 | 2178/1432 | 0 | PASS |
| LTM.NS | 2026-12-03 | PASS (65%) | 8/8 | 7.7 | 1949/1066 | 0 | PASS |
| Cargill | 2026-12-03 | PASS (12%) | 0/8 | 4.7 | 2122/500 | 0 | PASS |
| Koch Industries | 2026-12-04 | PASS (10%) | 0/8 | 7.6 | 1911/848 | 0 | PASS |
| Xyzabc Holdings | 2026-12-03 | PASS (10%) | 0/8 | 12.6 | 1813/375 | 0 | PASS |

### Failures to review

- Resolver: "Mahindra" expected MULTIPLE, got NO_MATCH (failed: status, includes)

_A failure can be a system bug or a wrong expectation in eval/dataset.js. Check each one by hand._