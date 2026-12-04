// backend/evals/audit.js
// Audits final reports from workflow-latest.json and multiagent-latest.json
// using the EXACT same reviewer prompt, schema, and model used by multiagent.
// Usage: node --env-file=backend/.env backend/evals/audit.js [--delay 10] [--only tcs]

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MODELS } from "../src/config/models.js";
import { runReviewerAudit } from "../src/services/analysisMultiAgent.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const resultsDir = path.join(here, "results");

const argv = process.argv.slice(2);
const val = (n, d) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : d;
};
const DELAY_SEC = Number(val("delay", 10));
const ONLY = String(val("only", "")).toLowerCase();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function countSeverities(issues = []) {
    let high = 0;
    let medium = 0;
    let low = 0;
    for (const i of issues) {
        if (i.severity === "high") high++;
        else if (i.severity === "medium") medium++;
        else if (i.severity === "low") low++;
    }
    return { high, medium, low };
}

async function auditModeRows(rows, modeLabel) {
    const audited = [];
    for (let idx = 0; idx < rows.length; idx++) {
        const r = rows[idx];
        if (!r.ok || !r.report || !r.compactData) {
            const reason = !r.ok ? `run failed (${r.error || "error"})` : "missing report or compactData";
            console.log(`SKIP  [${modeLabel}] ${r.input}: ${reason}`);
            audited.push({
                id: r.id,
                input: r.input,
                mode: modeLabel,
                status: "SKIPPED",
                reason,
                approved: null,
                high: null,
                medium: null,
                low: null,
                issues: [],
                promptTokens: 0,
                completionTokens: 0,
            });
            continue;
        }

        try {
            const res = await runReviewerAudit({ data: r.compactData, report: r.report });
            const counts = countSeverities(res.issues);
            console.log(
                `AUDIT [${modeLabel}] ${r.input.padEnd(26)} approved=${String(res.approved).padEnd(5)} high=${counts.high} medium=${counts.medium} low=${counts.low} tokens=${res.promptTokens}/${res.completionTokens}`
            );
            audited.push({
                id: r.id,
                input: r.input,
                mode: modeLabel,
                status: "AUDITED",
                approved: res.approved,
                ...counts,
                issues: res.issues,
                promptTokens: res.promptTokens,
                completionTokens: res.completionTokens,
            });
        } catch (err) {
            const msg = String(err?.message ?? err);
            console.error(`ERR   [${modeLabel}] ${r.input}: ${msg}`);
            audited.push({
                id: r.id,
                input: r.input,
                mode: modeLabel,
                status: "ERROR",
                reason: msg.slice(0, 200),
                approved: null,
                high: null,
                medium: null,
                low: null,
                issues: [],
                promptTokens: 0,
                completionTokens: 0,
            });
            if (/tokens per day|TPD/i.test(msg)) {
                console.log(`\nSTOPPING [${modeLabel}]: hit daily token limit after ${audited.length} of ${rows.length} reports.`);
                return { audited, stoppedEarly: true };
            }
        }

        if (idx < rows.length - 1 && DELAY_SEC > 0) {
            await sleep(DELAY_SEC * 1000);
        }
    }
    return { audited, stoppedEarly: false };
}

function summarizeAudit(items) {
    const ok = items.filter((x) => x.status === "AUDITED");
    const totalHigh = ok.reduce((s, x) => s + (x.high || 0), 0);
    const totalMedium = ok.reduce((s, x) => s + (x.medium || 0), 0);
    const totalLow = ok.reduce((s, x) => s + (x.low || 0), 0);
    const approvedCount = ok.filter((x) => x.approved).length;
    const totalPrompt = ok.reduce((s, x) => s + (x.promptTokens || 0), 0);
    const totalComp = ok.reduce((s, x) => s + (x.completionTokens || 0), 0);
    return {
        totalRows: items.length,
        auditedCount: ok.length,
        approvedCount,
        totalHigh,
        totalMedium,
        totalLow,
        avgHigh: ok.length ? (totalHigh / ok.length).toFixed(2) : "n/a",
        avgMedium: ok.length ? (totalMedium / ok.length).toFixed(2) : "n/a",
        totalPrompt,
        totalComp,
    };
}

async function main() {
    const wf = JSON.parse(await fs.readFile(path.join(resultsDir, "workflow-latest.json"), "utf8"));
    const ma = JSON.parse(await fs.readFile(path.join(resultsDir, "multiagent-latest.json"), "utf8"));

    const filterRows = (rows) =>
        (rows || []).filter((r) => !ONLY || r.id.toLowerCase().includes(ONLY) || r.input.toLowerCase().includes(ONLY));

    console.log(`\nStarting compliance audit using reviewer model: ${MODELS.reviewer}`);
    const wfRes = await auditModeRows(filterRows(wf.pipelineRows), "workflow");
    const maRes = wfRes.stoppedEarly
        ? { audited: [], stoppedEarly: true }
        : await auditModeRows(filterRows(ma.pipelineRows), "multiagent");

    const wfById = new Map(wfRes.audited.map((r) => [r.id, r]));
    const maById = new Map(maRes.audited.map((r) => [r.id, r]));
    const orderedIds = [];
    const seen = new Set();
    for (const r of [...filterRows(wf.pipelineRows), ...filterRows(ma.pipelineRows)]) {
        if (!seen.has(r.id)) {
            seen.add(r.id);
            orderedIds.push(r.id);
        }
    }

    const lines = [];
    lines.push("# Reviewer Audit Comparison (Workflow vs Multi-Agent Final Reports)");
    lines.push("");
    lines.push(`- Date: ${new Date().toISOString().slice(0, 10)}`);
    lines.push(`- Reviewer model: ${MODELS.reviewer}`);
    lines.push("");
    lines.push("| Company | WF Approved | WF High | WF Medium | MA Approved | MA High | MA Medium |");
    lines.push("|---|---|---|---|---|---|---|");

    const fmtAudit = (item, field) => {
        if (!item || item.status !== "AUDITED") return item?.status || "n/a";
        return String(item[field]);
    };

    for (const id of orderedIds) {
        const w = wfById.get(id);
        const m = maById.get(id);
        const name = w?.input || m?.input || id;
        lines.push(
            `| ${name} | ${fmtAudit(w, "approved")} | ${fmtAudit(w, "high")} | ${fmtAudit(w, "medium")} | ${fmtAudit(m, "approved")} | ${fmtAudit(m, "high")} | ${fmtAudit(m, "medium")} |`
        );
    }

    const wfSum = summarizeAudit(wfRes.audited);
    const maSum = summarizeAudit(maRes.audited);

    lines.push("");
    lines.push("## Audit Totals and Averages");
    lines.push("");
    lines.push("| Metric | Workflow | Multi-Agent |");
    lines.push("|---|---|---|");
    lines.push(`| Reports audited | ${wfSum.auditedCount} / ${wfSum.totalRows} | ${maSum.auditedCount} / ${maSum.totalRows} |`);
    lines.push(`| Approved by reviewer | ${wfSum.approvedCount} / ${wfSum.auditedCount} | ${maSum.approvedCount} / ${maSum.auditedCount} |`);
    lines.push(`| Total high-severity issues | ${wfSum.totalHigh} | ${maSum.totalHigh} |`);
    lines.push(`| Avg high issues per report | ${wfSum.avgHigh} | ${maSum.avgHigh} |`);
    lines.push(`| Total medium-severity issues | ${wfSum.totalMedium} | ${maSum.totalMedium} |`);
    lines.push(`| Avg medium issues per report | ${wfSum.avgMedium} | ${maSum.avgMedium} |`);
    lines.push(`| Audit tokens (prompt / completion) | ${wfSum.totalPrompt} / ${wfSum.totalComp} | ${maSum.totalPrompt} / ${maSum.totalComp} |`);

    lines.push("");
    lines.push("## Detailed Audit Issues");
    for (const item of [...wfRes.audited, ...maRes.audited]) {
        if (item.status !== "AUDITED" && item.status !== "ERROR" && item.status !== "SKIPPED") continue;
        if (item.status === "AUDITED" && item.issues.length === 0) continue;
        lines.push(`- **[${item.mode}] ${item.input}** (${item.status}${item.reason ? `: ${item.reason}` : ""})`);
        for (const iss of item.issues) {
            lines.push(`  - [${iss.severity}] **${iss.claim}** — ${iss.why}`);
        }
    }

    const md = lines.join("\n") + "\n";
    const outMd = path.join(resultsDir, "compare-audit.md");
    const outJson = path.join(resultsDir, "compare-audit.json");
    await fs.writeFile(outMd, md, "utf8");
    await fs.writeFile(outJson, JSON.stringify({ reviewerModel: MODELS.reviewer, workflow: wfRes.audited, multiagent: maRes.audited }, null, 2));
    console.log("\n" + md);
    console.log(`Saved: ${outMd}`);
}

main()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error("Audit crashed:", err);
        process.exit(1);
    });
