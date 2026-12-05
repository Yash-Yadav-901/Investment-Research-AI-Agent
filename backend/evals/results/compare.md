# Workflow vs Multi-Agent Comparison

Rows come from 5 different runs (2 workflow, 3 multiagent).
- Workflow latest update: 2026-12-04 | model: openai/gpt-oss-120b
- Multi-Agent latest update: 2026-12-04 | models: classifier=openai/gpt-oss-120b, fundamentalsAnalyst=openai/gpt-oss-20b, newsAnalyst=openai/gpt-oss-20b, reviewer=openai/gpt-oss-120b, supervisor=openai/gpt-oss-120b, chat=openai/gpt-oss-20b

## Per-Company Side-by-Side Comparison (WF / MA)

| Company | Category | Run Date | Workflow Decision (Conf) | Multi-Agent Decision (Conf) | Metrics Filled | Latency (s) | Prompt Tokens | Completion Tokens | Revisions | Market-Cap Diff vs Yahoo | Verdict Differs |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Tata Consultancy Services | india-single | 2026-12-03 / 2026-12-03 | INVEST (85%) | INVEST (78%) | 8/8 / 8/8 | 14.3 / 23.9 | 1898 / 5038 | 1032 / 2445 | 0 / 0 | 0% / 0% | No |
| Infosys | india-single | 2026-12-03 / 2026-12-03 | PASS (68%) | INVEST (65%) | 8/8 / 8/8 | 6.6 / 14.1 | 1842 / 5264 | 1202 / 2798 | 0 / 0 | 0% / 0% | YES (PASS vs INVEST) |
| HDFC Bank | india-single | 2026-12-03 / 2026-12-03 | INVEST (70%) | PASS (60%) | 7/8 / 7/8 | 11.7 / 11.8 | 1867 / 5308 | 1067 / 2561 | 0 / 0 | 0% / 0% | YES (INVEST vs PASS) |
| Reliance Industries | india-single | 2026-12-03 / 2026-12-03 | INVEST (78%) | INVEST (70%) | 8/8 / 8/8 | 7.3 / 36.4 | 1860 / 8354 | 1072 / 5053 | 0 / 1 | 0% / 0% | No |
| Apple | global-single | 2026-12-03 / 2026-12-03 | INVEST (70%) | INVEST (75%) | 8/8 / 8/8 | 7.6 / 31.2 | 1742 / 7559 | 952 / 4031 | 0 / 1 | 0% / 0% | No |
| Microsoft | global-single | 2026-12-03 / 2026-12-03 | INVEST (70%) | INVEST (75%) | 8/8 / 8/8 | 11.8 / 9.8 | 1796 / 4878 | 1262 / 2282 | 0 / 0 | +0.04% / +0.01% | No |
| NVIDIA | global-single | 2026-12-03 / 2026-12-03 | INVEST (70%) | PASS (65%) | 8/8 / 8/8 | 9.3 / 37.8 | 1954 / 8423 | 1037 / 4412 | 0 / 1 | +0.03% / +0.03% | YES (INVEST vs PASS) |
| Google | brand-name | 2026-12-03 / 2026-12-04 | PASS (70%) | INVEST (70%) | 8/8 / 8/8 | 11.8 / 41.0 | 2178 / 8216 | 1432 / 4242 | 0 / 1 | +0.01% / +0.12% | YES (PASS vs INVEST) |
| LTM.NS | explicit-ticker | 2026-12-03 / 2026-12-03 | PASS (65%) | PASS (65%) | 8/8 / 8/8 | 7.7 / 30.8 | 1949 / 8878 | 1066 / 4322 | 0 / 1 | 0% / 0% | No |
| Cargill | private | 2026-12-03 / 2026-12-03 | PASS (12%) | PASS (10%) | 0/8 / 0/8 | 4.7 / 6.5 | 2122 / 2700 | 500 / 1073 | 0 / 0 | n/a / n/a | No |
| Koch Industries | private | 2026-12-04 / 2026-12-04 | PASS (10%) | PASS (10%) | 0/8 / 0/8 | 7.6 / 6.2 | 1911 / 2261 | 848 / 946 | 0 / 0 | n/a / n/a | No |
| Xyzabc Holdings | fake | 2026-12-03 / 2026-12-03 | PASS (10%) | PASS (15%) | 0/8 / 0/8 | 12.6 / 13.4 | 1813 / 3686 | 375 / 931 | 0 / 0 | n/a / n/a | No |

## Totals and Averages

| Metric | Workflow | Multi-Agent |
|---|---|---|
| Completed without error | 12 / 12 | 12 / 12 |
| Expectations passed | 12 / 12 | 12 / 12 |
| Avg metrics filled (public) | 7.89 / 8 | 7.89 / 8 |
| Total latency (s) | 113.1 | 262.7 |
| Avg latency per company (s) | 9.4 | 21.9 |
| Total prompt tokens | 22932 | 70565 |
| Avg prompt tokens per run | 1911 | 5880 |
| Total completion tokens | 11845 | 35096 |
| Avg completion tokens per run | 987 | 2925 |
| Total tokens (prompt + completion) | 34777 | 105661 |
| Avg total tokens per run | 2898 | 8805 |
| Total reviewer revisions | 0 | 5 |
| Avg abs market-cap diff vs Yahoo | 0.0% | 0.0% |

## Per-Model Token Totals

| Mode | Model | Prompt Tokens | Completion Tokens | Total Tokens |
|---|---|---|---|---|
| workflow | openai/gpt-oss-120b | 22932 | 11845 | 34777 |
| multiagent | unattributed (prior run without step trace) | 60088 | 29908 | 89996 |
| multiagent | openai/gpt-oss-120b | 7054 | 3389 | 10443 |
| multiagent | openai/gpt-oss-20b | 3423 | 1799 | 5222 |

## Verdict Differences

- Companies with differing verdicts: **4** (out of 12 comparable companies)
  - Infosys: WF=PASS (68%) vs MA=INVEST (65%)
  - HDFC Bank: WF=INVEST (70%) vs MA=PASS (60%)
  - NVIDIA: WF=INVEST (70%) vs MA=PASS (65%)
  - Google: WF=PASS (70%) vs MA=INVEST (70%)

## Multi-Agent Reviewer Issues

### Tata Consultancy Services (revisions: 0)
- n/a (reviewer issues not recorded in prior run)

### Infosys (revisions: 0)
- n/a (reviewer issues not recorded in prior run)

### HDFC Bank (revisions: 0)
- n/a (reviewer issues not recorded in prior run)

### Reliance Industries (revisions: 1)
- n/a (reviewer issues not recorded in prior run)

### Apple (revisions: 1)
- n/a (reviewer issues not recorded in prior run)

### Microsoft (revisions: 0)
- n/a (reviewer issues not recorded in prior run)

### NVIDIA (revisions: 1)
- n/a (reviewer issues not recorded in prior run)

### Google (revisions: 1)
- **Round 1** (TRIGGERED REVISION -> fundamentalsAnalyst)
  - [high] **valuation sits at a modest 14.85× forward P/E, suggesting a fairly reasonable price relative to earnings growth expectations, while its forward P/E of 18.46 indicates a slight premium for future earnings.** — The statement incorrectly labels the trailing P/E (14.85) as the forward P/E; the data shows forward P/E is 18.46, so the claim about a 14.85× forward P/E is factually inaccurate.
- **Round 2** (approved)
  - No issues.

### LTM.NS (revisions: 1)
- n/a (reviewer issues not recorded in prior run)

### Cargill (revisions: 0)
- n/a (reviewer issues not recorded in prior run)

### Koch Industries (revisions: 0)
- No issues.

### Xyzabc Holdings (revisions: 0)
- n/a (reviewer issues not recorded in prior run)

