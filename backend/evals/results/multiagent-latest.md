## Evaluation results

Rows come from 3 different runs.
- Date: 2026-12-04
- Mode: multiagent
- Models:
  - classifier: openai/gpt-oss-120b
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
| Cases passed | 32 / 32 (100%) |
| Ticker accuracy (single-company cases) | 100% (21 checks) |
| Ambiguity / collision detection | 100% (6 cases) |
| Unneeded popups (clear name, popup shown) | 0% |
| Missed collisions (should have asked, did not) | 0 |

| Category | Passed | Total |
|---|---|---|
| india-single | 10 | 10 |
| ticker-collision | 3 | 3 |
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
| Runs meeting all expectations | 100% |
| Private-company guardrails (PASS, 5-20% confidence, null metrics) | 2 / 2 |
| Average metrics filled per public report | 7.9 / 8 |
| Latency, seconds (mean / median / p95) | 21.9 / 14.1 / 41 |
| Verdict stability across repeats | not measured (use --repeat 3) |
| Tokens across runs (prompt / completion) | 70565 / 35096 |
| Total reviewer revisions | 5 |

| Company | Run Date | Decision | Metrics | Latency (s) | Tokens (in/out) | Revisions | Result |
|---|---|---|---|---|---|---|---|
| Tata Consultancy Services | 2026-12-03 | INVEST (78%) | 8/8 | 23.9 | 5038/2445 | 0 | PASS |
| Infosys | 2026-12-03 | INVEST (65%) | 8/8 | 14.1 | 5264/2798 | 0 | PASS |
| HDFC Bank | 2026-12-03 | PASS (60%) | 7/8 | 11.8 | 5308/2561 | 0 | PASS |
| Reliance Industries | 2026-12-03 | INVEST (70%) | 8/8 | 36.4 | 8354/5053 | 1 | PASS |
| Apple | 2026-12-03 | INVEST (75%) | 8/8 | 31.2 | 7559/4031 | 1 | PASS |
| Microsoft | 2026-12-03 | INVEST (75%) | 8/8 | 9.8 | 4878/2282 | 0 | PASS |
| NVIDIA | 2026-12-03 | PASS (65%) | 8/8 | 37.8 | 8423/4412 | 1 | PASS |
| Google | 2026-12-04 | INVEST (70%) | 8/8 | 41.0 | 8216/4242 | 1 | PASS |
| LTM.NS | 2026-12-03 | PASS (65%) | 8/8 | 30.8 | 8878/4322 | 1 | PASS |
| Cargill | 2026-12-03 | PASS (10%) | 0/8 | 6.5 | 2700/1073 | 0 | PASS |
| Koch Industries | 2026-12-04 | PASS (10%) | 0/8 | 6.2 | 2261/946 | 0 | PASS |
| Xyzabc Holdings | 2026-12-03 | PASS (15%) | 0/8 | 13.4 | 3686/931 | 0 | PASS |

### Failures to review

None.

_A failure can be a system bug or a wrong expectation in eval/dataset.js. Check each one by hand._