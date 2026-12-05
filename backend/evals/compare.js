// backend/evals/compare.js
// Compares backend/evals/results/workflow-latest.json and multiagent-latest.json
// Usage: node backend/evals/compare.js

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const resultsDir = path.join(here, "results");

function fmtDecision(row) {
    if (!row) return "n/a";
    if (!row.ok) return `ERR`;
    return `${row.decision ?? "?"} (${row.confidence ?? "?"}%)`;
}

function fmtNum(v, decimals = 0, suffix = "") {
    if (v === null || v === undefined || Number.isNaN(v)) return "n/a";
    return `${decimals > 0 ? Number(v).toFixed(decimals) : v}${suffix}`;
}

function fmtPair(wfVal, maVal) {
    return `${wfVal} / ${maVal}`;
}

function fmtLat(row) {
    if (!row || row.ms === null || row.ms === undefined) return "n/a";
    return (row.ms / 1000).toFixed(1);
}

function fmtPct(v) {
    if (v === null || v === undefined || Number.isNaN(v)) return "n/a";
    const sign = v > 0 ? "+" : "";
    return `${sign}${v}%`;
}

function computeModeStats(data) {
    const rows = data.pipelineRows || [];
    const okRows = rows.filter((r) => r.ok);
    const passedRows = rows.filter((r) => r.pass);
    const publicMetrics = okRows.filter((r) => r.group === "public" && typeof r.metricsFilled === "number");
    const latRows = okRows.filter((r) => typeof r.ms === "number");
    const promptRows = rows.filter((r) => typeof r.promptTokens === "number");
    const compRows = rows.filter((r) => typeof r.completionTokens === "number");
    const revRows = rows.filter((r) => typeof r.revisions === "number");
    const mcapRows = okRows.filter((r) => typeof r.marketCapDiffPct === "number");

    const totalPrompt = promptRows.reduce((s, r) => s + r.promptTokens, 0);
    const totalComp = compRows.reduce((s, r) => s + r.completionTokens, 0);
    const totalLatencySec = latRows.reduce((s, r) => s + r.ms / 1000, 0);
    const totalRevisions = revRows.reduce((s, r) => s + r.revisions, 0);

    return {
        totalRuns: rows.length,
        okRuns: okRows.length,
        passedRuns: passedRows.length,
        avgMetrics: publicMetrics.length
            ? (publicMetrics.reduce((s, r) => s + r.metricsFilled, 0) / publicMetrics.length).toFixed(2)
            : "n/a",
        totalLatencySec: latRows.length ? totalLatencySec.toFixed(1) : "n/a",
        avgLatencySec: latRows.length ? (totalLatencySec / latRows.length).toFixed(1) : "n/a",
        totalPrompt,
        avgPrompt: promptRows.length ? Math.round(totalPrompt / promptRows.length) : "n/a",
        totalComp,
        avgComp: compRows.length ? Math.round(totalComp / compRows.length) : "n/a",
        totalTokens: totalPrompt + totalComp,
        avgTokens: promptRows.length ? Math.round((totalPrompt + totalComp) / promptRows.length) : "n/a",
        totalRevisions: revRows.length ? totalRevisions : "n/a",
        avgAbsMcapDiff: mcapRows.length
            ? `${(mcapRows.reduce((s, r) => s + Math.abs(r.marketCapDiffPct), 0) / mcapRows.length).toFixed(1)}%`
            : "n/a",
    };
}

async function readJson(filePath) {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw);
}

async function main() {
    const wfPath = path.join(resultsDir, "workflow-latest.json");
    const maPath = path.join(resultsDir, "multiagent-latest.json");

    const wf = await readJson(wfPath);
    const ma = await readJson(maPath);

    const wfById = new Map();
    for (const r of wf.pipelineRows || []) {
        if (!wfById.has(r.id)) wfById.set(r.id, r);
    }
    const maById = new Map();
    for (const r of ma.pipelineRows || []) {
        if (!maById.has(r.id)) maById.set(r.id, r);
    }

    const orderedIds = [];
    const seen = new Set();
    for (const r of [...(wf.pipelineRows || []), ...(ma.pipelineRows || [])]) {
        if (!seen.has(r.id)) {
            seen.add(r.id);
            orderedIds.push(r.id);
        }
    }

    const countRuns = (rows = []) => {
        const keys = new Set(rows.map((r) => r.runTimestamp || r.runDate).filter(Boolean));
        return keys.size || (rows.length > 0 ? 1 : 0);
    };
    const wfRuns = countRuns(wf.pipelineRows);
    const maRuns = countRuns(ma.pipelineRows);

    const lines = [];
    lines.push("# Workflow vs Multi-Agent Comparison");
    lines.push("");
    lines.push(`Rows come from ${wfRuns + maRuns} different runs (${wfRuns} workflow, ${maRuns} multiagent).`);
    lines.push(`- Workflow latest update: ${wf.meta?.date ?? "n/a"} | model: ${wf.meta?.model ?? "n/a"}`);
    if (ma.meta?.models && typeof ma.meta.models === "object") {
        lines.push(`- Multi-Agent latest update: ${ma.meta?.date ?? "n/a"} | models: ${Object.entries(ma.meta.models).map(([k, v]) => `${k}=${v}`).join(", ")}`);
    } else {
        lines.push(`- Multi-Agent latest update: ${ma.meta?.date ?? "n/a"}`);
    }
    lines.push("");
    lines.push("## Per-Company Side-by-Side Comparison (WF / MA)");
    lines.push("");
    lines.push("| Company | Category | Run Date | Workflow Decision (Conf) | Multi-Agent Decision (Conf) | Metrics Filled | Latency (s) | Prompt Tokens | Completion Tokens | Revisions | Market-Cap Diff vs Yahoo | Verdict Differs |");
    lines.push("|---|---|---|---|---|---|---|---|---|---|---|---|");

    let comparableCount = 0;
    const differingCompanies = [];

    for (const id of orderedIds) {
        const w = wfById.get(id) ?? null;
        const m = maById.get(id) ?? null;
        const name = w?.input || m?.input || id;
        const category = w?.category || m?.category || "n/a";
        const dateCol = fmtPair(w?.runDate ?? wf.meta?.date ?? "n/a", m?.runDate ?? ma.meta?.date ?? "n/a");

        const wDec = fmtDecision(w);
        const mDec = fmtDecision(m);
        const metricsCol = fmtPair(
            w?.ok && w.metricsFilled !== null ? `${w.metricsFilled}/8` : "n/a",
            m?.ok && m.metricsFilled !== null ? `${m.metricsFilled}/8` : "n/a"
        );
        const latCol = fmtPair(fmtLat(w), fmtLat(m));
        const promptCol = fmtPair(fmtNum(w?.promptTokens), fmtNum(m?.promptTokens));
        const compCol = fmtPair(fmtNum(w?.completionTokens), fmtNum(m?.completionTokens));
        const revCol = fmtPair(fmtNum(w?.revisions), fmtNum(m?.revisions));
        const mcapCol = fmtPair(fmtPct(w?.marketCapDiffPct), fmtPct(m?.marketCapDiffPct));

        let diffCol = "n/a";
        if (w?.ok && m?.ok && w.decision && m.decision) {
            comparableCount++;
            if (w.decision !== m.decision) {
                diffCol = `YES (${w.decision} vs ${m.decision})`;
                differingCompanies.push(`${name}: WF=${w.decision} (${w.confidence}%) vs MA=${m.decision} (${m.confidence}%)`);
            } else {
                diffCol = "No";
            }
        }

        lines.push(`| ${name} | ${category} | ${dateCol} | ${wDec} | ${mDec} | ${metricsCol} | ${latCol} | ${promptCol} | ${compCol} | ${revCol} | ${mcapCol} | ${diffCol} |`);
    }

    const wfStats = computeModeStats(wf);
    const maStats = computeModeStats(ma);

    lines.push("");
    lines.push("## Totals and Averages");
    lines.push("");
    lines.push("| Metric | Workflow | Multi-Agent |");
    lines.push("|---|---|---|");
    lines.push(`| Completed without error | ${wfStats.okRuns} / ${wfStats.totalRuns} | ${maStats.okRuns} / ${maStats.totalRuns} |`);
    lines.push(`| Expectations passed | ${wfStats.passedRuns} / ${wfStats.totalRuns} | ${maStats.passedRuns} / ${maStats.totalRuns} |`);
    lines.push(`| Avg metrics filled (public) | ${wfStats.avgMetrics} / 8 | ${maStats.avgMetrics} / 8 |`);
    lines.push(`| Total latency (s) | ${wfStats.totalLatencySec} | ${maStats.totalLatencySec} |`);
    lines.push(`| Avg latency per company (s) | ${wfStats.avgLatencySec} | ${maStats.avgLatencySec} |`);
    lines.push(`| Total prompt tokens | ${wfStats.totalPrompt} | ${maStats.totalPrompt} |`);
    lines.push(`| Avg prompt tokens per run | ${wfStats.avgPrompt} | ${maStats.avgPrompt} |`);
    lines.push(`| Total completion tokens | ${wfStats.totalComp} | ${maStats.totalComp} |`);
    lines.push(`| Avg completion tokens per run | ${wfStats.avgComp} | ${maStats.avgComp} |`);
    lines.push(`| Total tokens (prompt + completion) | ${wfStats.totalTokens} | ${maStats.totalTokens} |`);
    lines.push(`| Avg total tokens per run | ${wfStats.avgTokens} | ${maStats.avgTokens} |`);
    lines.push(`| Total reviewer revisions | ${wfStats.totalRevisions} | ${maStats.totalRevisions} |`);
    lines.push(`| Avg abs market-cap diff vs Yahoo | ${wfStats.avgAbsMcapDiff} | ${maStats.avgAbsMcapDiff} |`);

    lines.push("");
    lines.push("## Per-Model Token Totals");
    lines.push("");
    lines.push("| Mode | Model | Prompt Tokens | Completion Tokens | Total Tokens |");
    lines.push("|---|---|---|---|---|");

    const NODE_TO_ROLE = {
        classify: "classifier",
        fundamentalsAnalyst: "fundamentalsAnalyst",
        newsAnalyst: "newsAnalyst",
        reviewer: "reviewer",
        supervisor: "supervisor",
    };

    const collectModelTokens = (data, modeLabel) => {
        const byModel = new Map();
        const add = (modelName, p, c) => {
            const key = modelName || "unknown";
            const cur = byModel.get(key) || { prompt: 0, completion: 0 };
            cur.prompt += p || 0;
            cur.completion += c || 0;
            byModel.set(key, cur);
        };
        for (const r of data.pipelineRows || []) {
            if (Array.isArray(r.steps) && r.steps.length > 0) {
                let attributedPrompt = 0;
                let attributedComp = 0;
                for (const s of r.steps) {
                    const p = s.promptTokens || 0;
                    const c = s.completionTokens || 0;
                    if (p === 0 && c === 0) continue;
                    const role = NODE_TO_ROLE[s.node];
                    const model =
                        s.model ||
                        (role ? (r.models?.[role] || data.meta?.models?.[role]) : null) ||
                        data.meta?.model ||
                        "unknown";
                    add(model, p, c);
                    attributedPrompt += p;
                    attributedComp += c;
                }
                const remP = (r.promptTokens || 0) - attributedPrompt;
                const remC = (r.completionTokens || 0) - attributedComp;
                if (remP > 0 || remC > 0) add(data.meta?.model || "unattributed", remP, remC);
            } else if ((r.promptTokens || 0) > 0 || (r.completionTokens || 0) > 0) {
                const fallback = modeLabel === "workflow"
                    ? (data.meta?.model || "unknown")
                    : "unattributed (prior run without step trace)";
                add(fallback, r.promptTokens || 0, r.completionTokens || 0);
            }
        }
        return [...byModel.entries()].sort((a, b) => (b[1].prompt + b[1].completion) - (a[1].prompt + a[1].completion));
    };

    for (const [model, t] of collectModelTokens(wf, "workflow")) {
        lines.push(`| workflow | ${model} | ${t.prompt} | ${t.completion} | ${t.prompt + t.completion} |`);
    }
    for (const [model, t] of collectModelTokens(ma, "multiagent")) {
        lines.push(`| multiagent | ${model} | ${t.prompt} | ${t.completion} | ${t.prompt + t.completion} |`);
    }

    lines.push("");
    lines.push("## Verdict Differences");
    lines.push("");
    lines.push(`- Companies with differing verdicts: **${differingCompanies.length}** (out of ${comparableCount} comparable companies)`);
    if (differingCompanies.length > 0) {
        for (const item of differingCompanies) {
            lines.push(`  - ${item}`);
        }
    }

    lines.push("");
    lines.push("## Multi-Agent Reviewer Issues");
    lines.push("");
    for (const m of ma.pipelineRows || []) {
        lines.push(`### ${m.input} (revisions: ${m.revisions ?? "n/a"})`);
        if (Array.isArray(m.reviews) && m.reviews.length > 0) {
            for (const rev of m.reviews) {
                const tag = rev.triggeredRevision
                    ? `TRIGGERED REVISION -> ${rev.revisionTarget}`
                    : rev.approved
                        ? "approved"
                        : "not approved";
                lines.push(`- **Round ${rev.round}** (${tag})`);
                if (Array.isArray(rev.issues) && rev.issues.length > 0) {
                    for (const iss of rev.issues) {
                        lines.push(`  - [${iss.severity}] **${iss.claim}** — ${iss.why}`);
                    }
                } else {
                    lines.push("  - No issues.");
                }
            }
        } else if (Array.isArray(m.reviewIssues)) {
            if (m.reviewIssues.length > 0) {
                for (const iss of m.reviewIssues) {
                    lines.push(`- [${iss.severity}] **${iss.claim}** — ${iss.why}`);
                }
            } else {
                lines.push("- No issues.");
            }
        } else {
            lines.push("- n/a (reviewer issues not recorded in prior run)");
        }
        lines.push("");
    }

    const md = lines.join("\n") + "\n";
    const outPath = path.join(resultsDir, "compare.md");
    await fs.writeFile(outPath, md, "utf8");
    console.log(md);
    console.log(`Saved: ${outPath}`);
}

main().catch((err) => {
    console.error("Compare failed:", err);
    process.exit(1);
});
