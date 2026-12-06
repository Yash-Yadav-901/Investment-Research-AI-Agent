// eval/run.js
// Run from the backend folder:
//   node eval/run.js                       resolver evaluation only (no LLM, no Groq tokens)
//   node eval/run.js --full                also run the full analysis on the pipeline cases
//   node eval/run.js --full --repeat 3     repeat each pipeline case 3 times (measures verdict stability)
//   node eval/run.js --full --delay 60     seconds to wait between analysis runs (default 45, Groq limit)
//   node eval/run.js --only tata           run only cases whose id or input contains "tata"
//   node eval/run.js --dry-run [--full]    fake data, only proves the script and the report format work

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CASES } from "./dataset.js";
import { scoreResolve, scorePipeline, summarize, toMarkdown, shouldWriteLatest } from "./evalCore.js";
import { decide } from "../src/services/resolveLogic.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const val = (n, d) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : d;
};

const DRY = flag("dry-run");
const FULL = flag("full");
const REPEAT = Math.max(1, Number(val("repeat", 1)));
const DELAY_SEC = DRY ? 0 : Number(val("delay", 45));
const ONLY = String(val("only", "")).toLowerCase();
const MODE = String(val("mode", "workflow")).toLowerCase();
process.env.ANALYSIS_MODE = MODE;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const line = (c = "-") => console.log(c.repeat(78));

/* ------------------------------- live drivers ------------------------------- */

async function liveDrivers() {
    const { default: YahooFinance } = await import("yahoo-finance2");
    const yahoo = new YahooFinance({ suppressNotices: ["yahooSurvey"] });

    // same search logic as src/services/resolveCompany.js, but without Redis (so results are fresh)
    async function searchQuotes(q) {
        const first = await searchOnce(q);
        if (!first.failed && first.quotes.length > 0) return first;
        // Yahoo sometimes fails or returns nothing under load; wait and retry once before believing "no match"
        await sleep(2500);
        const second = await searchOnce(q);
        return second.failed && !first.failed ? first : second;
    }

    async function searchOnce(q) {
        const queries = [q];
        const words = q.split(/\s+/).filter(Boolean);
        if (words.length >= 2) queries.push(words.join("")); // same as production: "Physics Wallah" -> "PhysicsWallah"
        if (!q.includes(".") && !/\s/.test(q) && q.length <= 15) queries.push(`${q}.NS`);
        let failures = 0;
        const lists = await Promise.all(
            queries.map(async (x) => {
                try {
                    const r = await yahoo.search(x, { quotesCount: 10, newsCount: 0 });
                    return Array.isArray(r?.quotes) ? r.quotes : [];
                } catch {
                    failures++;
                    return [];
                }
            })
        );
        const bySymbol = new Map();
        for (const quote of lists.flat()) if (quote?.symbol && !bySymbol.has(quote.symbol)) bySymbol.set(quote.symbol, quote);
        return { quotes: [...bySymbol.values()], failed: failures === queries.length };
    }

    await yahoo.search("AAPL", { quotesCount: 1, newsCount: 0 }).catch(() => {}); // warm-up: sets Yahoo cookie

    let pipelineModules = null;
    async function runPipeline(args) {
        if (!pipelineModules) {
            const v2 = await import("../src/services/analysisV2.js");
            const ma = await import("../src/services/analysisMultiAgent.js");
            const v1 = await import("../src/services/analysysAndResearch.js");
            const analyzeFn = MODE === "multiagent" ? ma.researchAndAnalysisMultiAgent : v2.researchAndAnalysisV2;
            pipelineModules = { analyze: analyzeFn, schema: v1.InvestmentReportSchema };
        }
        const t0 = Date.now();
        try {
            const res = await pipelineModules.analyze(args);
            const parsed = pipelineModules.schema.safeParse(res.report);
            return { ok: true, report: res.report, trace: res.trace ?? null, schemaValid: parsed.success, ms: Date.now() - t0 };
        } catch (e) {
            return { ok: false, error: String(e?.message ?? e).slice(0, 260), ms: Date.now() - t0 };
        }
    }

    async function fetchYahooQuote(ticker) {
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                const q = await yahoo.quote(ticker);
                const marketCap = typeof q?.marketCap === "number" ? q.marketCap : null;
                const price = typeof q?.regularMarketPrice === "number" ? q.regularMarketPrice : null;
                if (marketCap !== null || price !== null) {
                    return { marketCap, price };
                }
            } catch {}
            if (attempt === 0) await sleep(1000);
        }
        return { marketCap: null, price: null };
    }

    return { searchQuotes, runPipeline, fetchYahooQuote };
}

/* ------------------------------- dry-run drivers ------------------------------ */
// Fake data built from the expectations, with a few deliberate mistakes so you can see failures reported.

function dryDrivers() {
    let seed = 7;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const words = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"];
    const fakeQuote = (symbol, name) => ({
        symbol, quoteType: "EQUITY", longname: name,
        exchDisp: /\.NS$/i.test(symbol) ? "NSE" : "NYSE",
    });

    async function searchQuotes(q) {
        const c = CASES.find((x) => x.input === q);
        if (!c || c.expect.status === "NO_MATCH") return { quotes: [], failed: false };
        if (c.id === "in-wipro") return { quotes: [], failed: false }; // deliberate mistake
        const e = c.expect;
        if (e.statusAnyOf) return { quotes: [], failed: false };
        if (e.status === "SINGLE") {
            const t = e.ticker ?? e.tickerAnyOf?.[0] ?? "ZZZ";
            return { quotes: [fakeQuote(t, `${q} Limited`)], failed: false };
        }
        return { quotes: (e.mustInclude ?? []).map((t, i) => fakeQuote(t, `${q} ${words[i]}`)), failed: false };
    }

    async function runPipeline(args) {
        const c = CASES.find((x) => x.pipeline && (x.input === args.companyName || (args.ticker && x.pipeline.ticker === args.ticker)));
        const p = c?.pipeline ?? {};
        const isPrivate = !!p.private;
        const ticker = isPrivate ? "PRIVATE" : args.ticker ?? p.ticker ?? p.tickerAnyOf?.[0] ?? "ZZZ";
        const filled = isPrivate ? 0 : 5 + Math.floor(rand() * 4);
        const keys = ["price", "peRatio", "debtToEquity", "marketCap", "profitMargins", "returnOnEquity", "revenueGrowth", "earningsGrowth"];
        const metrics = Object.fromEntries(keys.map((k, i) => [k, i < filled ? Math.round(rand() * 1000) / 10 : null]));
        metrics.currency = isPrivate ? null : "INR";
        const decision = isPrivate || p.expectPass ? "PASS" : rand() > 0.35 ? "INVEST" : "PASS";
        const confidence = isPrivate ? (c.id === "pr-koch" ? 40 : 12) : Math.round(55 + rand() * 30); // pr-koch: deliberate mistake
        await sleep(5);
        return {
            ok: !(c?.id === "gl-msft" && rand() > 0.5),
            error: "fake connection error",
            report: {
                metadata: { ticker, marketType: isPrivate ? "PRIVATE" : p.marketType ?? "GLOBAL", companyName: args.companyName },
                verdict: { decision, confidenceScore: confidence },
                financialMetrics: metrics,
            },
            schemaValid: true,
            ms: 8000 + Math.round(rand() * 9000),
        };
    }
    return { searchQuotes, runPipeline };
}

/* ----------------------------------- main ----------------------------------- */

async function main() {
    const runAt = new Date();
    const runTimestamp = runAt.toISOString();
    const runDate = runTimestamp.slice(0, 10);
    const drivers = DRY ? dryDrivers() : await liveDrivers();
    const cases = CASES.filter(
        (c) => !ONLY || c.id.toLowerCase().includes(ONLY) || c.input.toLowerCase().includes(ONLY)
    );

    console.log(`\nEvaluation ${DRY ? "(DRY RUN, fake data) " : ""}: ${cases.length} cases${FULL ? ", full pipeline ON" : ""}`);
    line("=");
    console.log("STAGE 1: company resolver (no LLM, no tokens)");
    line("=");

    const resolveRows = [];
    const resolveResults = new Map();
    for (const c of cases) {
        const { quotes, failed } = await drivers.searchQuotes(c.input);
        const result = failed ? { status: "ERROR" } : decide(c.input, quotes);
        resolveResults.set(c.id, result);
        const row = scoreResolve(c, result);
        resolveRows.push(row);

        const detail =
            row.got === "SINGLE" ? row.tickerGot
            : row.got === "MULTIPLE" ? `[${row.candidatesGot.join(", ")}]`
            : "";
        const mark = row.got === "ERROR" ? "ERR " : !row.scored ? "INFO" : row.pass ? "PASS" : "FAIL";
        console.log(`${mark}  ${c.input.padEnd(20)} expected ${row.expected.padEnd(9)} got ${row.got.padEnd(8)} ${detail}`);
        if (!DRY) await sleep(1000); // be gentle with Yahoo (it returns empty or partial results when hit too fast)
    }

    let pipelineRows = [];
    if (FULL) {
        console.log();
        line("=");
        console.log(`STAGE 2: full analysis (uses Groq tokens; waiting ${DELAY_SEC}s between runs)`);
        line("=");

        const jobs = [];
        for (const c of cases.filter((x) => x.pipeline)) {
            const r = resolveResults.get(c.id);
            let args;
            if (r?.status === "SINGLE") args = { companyName: r.candidate.name, ticker: r.candidate.ticker };
            else if (r?.status === "NO_MATCH") args = { companyName: c.input };
            else { console.log(`SKIP  ${c.input} (resolver gave ${r?.status}, the app would show a popup)`); continue; }
            for (let k = 1; k <= REPEAT; k++) jobs.push({ c, args, k });
        }

        for (let i = 0; i < jobs.length; i++) {
            const { c, args, k } = jobs[i];
            const outcome = await drivers.runPipeline(args);
            const isPublic = !c.pipeline.private && !c.pipeline.expectPass;
            let yahooRef = null;
            if (isPublic && outcome.ok && drivers.fetchYahooQuote) {
                const refTicker =
                    outcome.report?.metadata?.ticker && outcome.report.metadata.ticker !== "UNKNOWN"
                        ? outcome.report.metadata.ticker
                        : args.ticker;
                if (refTicker) yahooRef = await drivers.fetchYahooQuote(refTicker);
            }
            const row = scorePipeline(c, outcome, k, yahooRef, { runDate, runTimestamp });
            pipelineRows.push(row);
            const mark = row.pass ? "PASS" : "FAIL";
            const mcapInfo = yahooRef
                ? `  mcap=${row.reportMarketCap ?? "null"} vs yahoo=${row.yahooMarketCap ?? "null"} (${row.marketCapDiffPct ?? "n/a"}%, yahooPrice=${row.yahooPrice ?? "null"})`
                : "";
            const traceInfo = row.promptTokens !== null
                ? `  tokens=${row.promptTokens}/${row.completionTokens} rev=${row.revisions}`
                : "";
            console.log(
                `${mark}  ${c.input.padEnd(20)} run ${k}  ${row.ok ? `${row.decision} ${row.confidence}%  metrics ${row.metricsFilled}/8  ${(row.ms / 1000).toFixed(1)}s${mcapInfo}${traceInfo}` : `ERROR: ${row.error}`}${row.pass ? "" : `  failed: ${row.failed.join(", ")}`}`
            );
            if (!row.ok && /tokens per day|TPD|daily.*limit/i.test(row.error || "")) {
                console.log(`\nSTOPPING: hit daily token limit after ${pipelineRows.length} of ${jobs.length} pipeline runs.`);
                break;
            }
            if (i < jobs.length - 1 && DELAY_SEC > 0) await sleep(DELAY_SEC * 1000);
        }
    }

    let modelsMeta = null;
    if (MODE === "multiagent") {
        const { MODELS } = await import("../src/config/models.js");
        modelsMeta = { ...MODELS };
    }

    const summary = summarize(resolveRows, pipelineRows);
    const meta = {
        date: runDate,
        mode: MODE,
        ...(modelsMeta ? { models: modelsMeta } : { model: process.env.GROQ_MODEL }),
        dryRun: DRY,
    };
    const md = toMarkdown(summary, meta, resolveRows, pipelineRows);

    console.log();
    line("=");
    console.log(md);
    line("=");

    const outDir = path.join(here, "results");
    await fs.mkdir(outDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const writeLatest = shouldWriteLatest({ dry: DRY, full: FULL, only: ONLY });
    const runBase = `${MODE}-${DRY ? "dry-run" : "run"}-${stamp}`;

    if (writeLatest) {
        const base = `${MODE}-latest`;
        const latestJsonPath = path.join(outDir, `${base}.json`);
        const latestMdPath = path.join(outDir, `${base}.md`);

        let finalLatest = { meta, summary, resolveRows, pipelineRows };
        let finalMd = md;

        // When running --only against an existing *-latest.json, merge matching rows by id
        // instead of wiping out the rest of the dataset.
        if (ONLY) {
            try {
                const existingRaw = await fs.readFile(latestJsonPath, "utf8");
                const existing = JSON.parse(existingRaw);
                const mergeById = (prev = [], next = []) => {
                    const nextMap = new Map(next.map((r) => [`${r.id}::${r.run ?? 1}`, r]));
                    const updated = prev.map((r) => nextMap.get(`${r.id}::${r.run ?? 1}`) ?? r);
                    const existingKeys = new Set(prev.map((r) => `${r.id}::${r.run ?? 1}`));
                    for (const r of next) {
                        if (!existingKeys.has(`${r.id}::${r.run ?? 1}`)) updated.push(r);
                    }
                    return updated;
                };
                const mergedResolve = mergeById(existing.resolveRows, resolveRows);
                const mergedPipeline = mergeById(existing.pipelineRows, pipelineRows);
                const mergedMeta = { ...(existing.meta || {}), ...meta };
                const mergedSummary = summarize(mergedResolve, mergedPipeline);
                finalLatest = { meta: mergedMeta, summary: mergedSummary, resolveRows: mergedResolve, pipelineRows: mergedPipeline };
                finalMd = toMarkdown(mergedSummary, mergedMeta, mergedResolve, mergedPipeline);
                console.log(`\nMerged --only "${ONLY}" results into existing ${base}.json`);
            } catch {
                // No prior latest file; write the filtered results directly
            }
        }

        await fs.writeFile(latestMdPath, finalMd);
        await fs.writeFile(latestJsonPath, JSON.stringify(finalLatest, null, 2));
        await fs.writeFile(path.join(outDir, `${runBase}.md`), md);
        await fs.writeFile(path.join(outDir, `${runBase}.json`), JSON.stringify({ meta, summary, resolveRows, pipelineRows }, null, 2));
        console.log(`\nSaved: evals/results/${base}.md, ${base}.json, and ${runBase}.{md,json}`);
    } else {
        await fs.writeFile(path.join(outDir, `${runBase}.md`), md);
        await fs.writeFile(path.join(outDir, `${runBase}.json`), JSON.stringify({ meta, summary, resolveRows, pipelineRows }, null, 2));
        console.log(`\nSaved: evals/results/${runBase}.md and ${runBase}.json`);
        console.log(`Note: ${MODE}-latest.md and ${MODE}-latest.json were not touched (pass --full or --only to update latest).`);
    }
}

main()
    .then(() => process.exit(0))
    .catch((e) => {
        console.error("Evaluation crashed:", e);
        process.exit(1);
    });