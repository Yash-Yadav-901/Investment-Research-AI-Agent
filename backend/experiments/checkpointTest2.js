import dotenv from "dotenv";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { Annotation, StateGraph, START, END } from "@langchain/langgraph";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env") });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const GraphState = Annotation.Root({
    ticker: Annotation({ reducer: (_, n) => n, default: () => "" }),
    instruction: Annotation({ reducer: (_, n) => n, default: () => "" }),
    price: Annotation({ reducer: (_, n) => n, default: () => null }),
    fundamentals: Annotation({ reducer: (_, n) => n, default: () => null }),
    news: Annotation({ reducer: (_, n) => n, default: () => null }),
    analysis: Annotation({ reducer: (_, n) => n, default: () => null }),
    review: Annotation({ reducer: (_, n) => n, default: () => null }),
    verdict: Annotation({ reducer: (_, n) => n, default: () => null }),
});

let runLog = [];
let newsCallCount = 0;
let llmCallCount = 0;

function resetRunLog() {
    runLog = [];
}

async function fetchPrice(state) {
    runLog.push("fetchPrice");
    return { price: { currentPrice: 156.67, currency: "USD", ticker: state.ticker } };
}

async function fetchFundamentals() {
    runLog.push("fetchFundamentals");
    return {
        fundamentals: {
            peRatio: 16.83,
            forwardPE: 15.2,
            debtToEquity: 0.41,
            marketCap: 3770000000000,
            profitMargins: 0.5636,
            returnOnEquity: 0.91,
            revenueGrowth: 0.78,
            earningsGrowth: 0.85,
        },
    };
}

async function fetchNews(state) {
    newsCallCount++;
    runLog.push(`fetchNews(call=${newsCallCount})`);
    if (newsCallCount === 1) {
        throw new Error("Simulated Tavily network timeout in fetchNews on call #1");
    }
    const news = Array.from({ length: 5 }, (_, i) => ({
        title: `${state.ticker} quarterly update #${i + 1}`,
        url: `https://example.com/news/${state.ticker.toLowerCase()}/${i + 1}`,
        content: (`Article ${i + 1} for ${state.ticker}: strong data-center GPU demand and margin expansion. `).repeat(7).slice(0, 500),
    }));
    return { news };
}

async function fakeLlm({ instruction, ticker, fundamentals, news }) {
    llmCallCount++;
    if (llmCallCount === 1) {
        const err = new Error("Fake Groq 429 rate limit exceeded");
        err.retryAfterMs = 250;
        throw err;
    }
    return `Analyst report (call=${llmCallCount}) for ${ticker} | instruction="${instruction}" | pe=${fundamentals?.peRatio} | newsCount=${news?.length}`;
}

async function analyst(state) {
    runLog.push(`analyst(instruction=${JSON.stringify(state.instruction)})`);
    const summary = await fakeLlm({
        instruction: state.instruction,
        ticker: state.ticker,
        fundamentals: state.fundamentals,
        news: state.news,
    });
    return { analysis: summary };
}

async function reviewer(state) {
    runLog.push("reviewer");
    return { review: `Reviewed OK: ${state.analysis}` };
}

async function supervisor(state) {
    runLog.push("supervisor");
    return { verdict: { decision: "INVEST", confidenceScore: 85, note: state.review } };
}

async function main() {
    if (!process.env.DATABASE_URL) {
        throw new Error("DATABASE_URL is not set");
    }

    const schema = "langgraph";
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    const checkpointer = new PostgresSaver(pool, undefined, { schema });
    await checkpointer.setup();

    const tablesRes = await pool.query(
        "SELECT table_schema, table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY table_name",
        [schema]
    );
    console.log("PostgresSaver schema used:", schema);
    console.log("Tables in schema:", tablesRes.rows.map((r) => `${r.table_schema}.${r.table_name}`));

    const graph = new StateGraph(GraphState)
        .addNode("fetchPrice", fetchPrice)
        .addNode("fetchFundamentals", fetchFundamentals)
        .addNode("fetchNews", fetchNews)
        .addNode("analyst", analyst)
        .addNode("reviewer", reviewer)
        .addNode("supervisor", supervisor)
        .addEdge(START, "fetchPrice")
        .addEdge(START, "fetchFundamentals")
        .addEdge(START, "fetchNews")
        .addEdge("fetchPrice", "analyst")
        .addEdge("fetchFundamentals", "analyst")
        .addEdge("fetchNews", "analyst")
        .addEdge("analyst", "reviewer")
        .addEdge("reviewer", "supervisor")
        .addEdge("supervisor", END)
        .compile({ checkpointer });

    const threadId = crypto.randomUUID();
    const config = { configurable: { thread_id: threadId } };
    console.log("Thread ID:", threadId);

    // 1) Run 1: parallel fetches -> fetchNews fails on 1st call
    console.log("\n=== RUN 1: Initial invoke (fetchNews fails on call #1) ===");
    resetRunLog();
    try {
        await graph.invoke({ ticker: "NVDA", instruction: "Standard analysis" }, config);
    } catch (err) {
        console.log("Run 1 caught error:", err.message);
    }
    console.log("Run 1 nodes executed:", runLog);

    // 2) Run 2: resume -> fetchPrice & fetchFundamentals must NOT run again; fetchNews succeeds; analyst hits rate limit
    console.log("\n=== RUN 2: Resume invoke(null, config) -> fetchNews succeeds, analyst throws rate-limit ===");
    resetRunLog();
    let rateLimitErr = null;
    try {
        await graph.invoke(null, config);
    } catch (err) {
        rateLimitErr = err;
        console.log(`Run 2 caught error: "${err.message}" (retryAfterMs=${err.retryAfterMs})`);
    }
    console.log("Run 2 nodes executed:", runLog);
    console.log("Did fetchPrice re-run in Run 2?", runLog.some((n) => n.startsWith("fetchPrice")));
    console.log("Did fetchFundamentals re-run in Run 2?", runLog.some((n) => n.startsWith("fetchFundamentals")));

    // 3) Run 3: wait retryAfterMs and resume -> analyst, reviewer, supervisor complete
    console.log("\n=== RUN 3: Wait retryAfterMs and resume invoke(null, config) ===");
    if (rateLimitErr?.retryAfterMs) {
        console.log(`Waiting ${rateLimitErr.retryAfterMs}ms before resume...`);
        await sleep(rateLimitErr.retryAfterMs);
    }
    resetRunLog();
    const finalState = await graph.invoke(null, config);
    console.log("Run 3 nodes executed:", runLog);
    console.log("Did any fetch node re-run in Run 3?", runLog.some((n) => n.startsWith("fetch")));
    console.log("Graph finished? verdict:", finalState.verdict);

    // 4) Fork test: find checkpoint right before analyst (next=['analyst']), updateState with new instruction, invoke
    console.log("\n=== FORK TEST: Update state before analyst with new instruction ===");
    const history = [];
    for await (const snap of graph.getStateHistory(config)) {
        history.push(snap);
    }
    const preAnalystSnap = history.find((s) => Array.isArray(s.next) && s.next.includes("analyst"));
    console.log("Found pre-analyst checkpoint:", {
        checkpoint_id: preAnalystSnap?.config?.configurable?.checkpoint_id,
        next: preAnalystSnap?.next,
        hasPrice: Boolean(preAnalystSnap?.values?.price),
        hasFundamentals: Boolean(preAnalystSnap?.values?.fundamentals),
        newsCount: preAnalystSnap?.values?.news?.length ?? 0,
    });

    const forkedConfig = await graph.updateState(preAnalystSnap.config, {
        instruction: "Focus specifically on valuation multiples and margin durability.",
    });
    const forkedSnap = await graph.getState(forkedConfig);
    console.log("After updateState -> forked snapshot next:", forkedSnap.next, "| instruction:", forkedSnap.values.instruction);

    resetRunLog();
    const forkResult = await graph.invoke(null, forkedConfig);
    console.log("Fork invoke nodes executed:", runLog);
    console.log("Did any fetch node run on fork?", runLog.some((n) => n.startsWith("fetch")));
    console.log("Fork verdict:", forkResult.verdict);

    // 5) Measure saved state size in bytes & explain Test D
    console.log("\n=== SAVED STATE SIZE (realistic payload: 5x500-char news + 8 metrics) ===");
    const payloadJsonBytes = Buffer.byteLength(JSON.stringify(finalState), "utf8");
    const newsContentLengths = finalState.news.map((n) => n.content.length);
    const metricCount = Object.keys(finalState.fundamentals).length;

    const latestCpRes = await pool.query(
        `SELECT checkpoint_id,
                pg_column_size(checkpoint) AS checkpoint_json_bytes,
                pg_column_size(metadata) AS metadata_bytes
         FROM ${schema}.checkpoints
         WHERE thread_id = $1
         ORDER BY checkpoint_id DESC
         LIMIT 1`,
        [threadId]
    );
    const threadTotalsRes = await pool.query(
        `SELECT
            (SELECT COUNT(*)::int FROM ${schema}.checkpoints WHERE thread_id = $1) AS cp_rows,
            (SELECT COALESCE(SUM(pg_column_size(checkpoint) + pg_column_size(metadata)), 0)::int FROM ${schema}.checkpoints WHERE thread_id = $1) AS cp_total_bytes,
            (SELECT COUNT(*)::int FROM ${schema}.checkpoint_blobs WHERE thread_id = $1) AS blob_rows,
            (SELECT COALESCE(SUM(octet_length(blob)), 0)::int FROM ${schema}.checkpoint_blobs WHERE thread_id = $1) AS blob_bytes,
            (SELECT COUNT(*)::int FROM ${schema}.checkpoint_writes WHERE thread_id = $1) AS write_rows,
            (SELECT COALESCE(SUM(octet_length(blob)), 0)::int FROM ${schema}.checkpoint_writes WHERE thread_id = $1) AS write_bytes`,
        [threadId]
    );

    // Also measure size of a single snapshot's channel blobs (latest version per channel)
    const latestCp = latestCpRes.rows[0];
    const latestTuple = await checkpointer.getTuple(config);
    const channelVersions = latestTuple?.checkpoint?.channel_versions || {};
    let latestStateBlobsBytes = 0;
    for (const [ch, ver] of Object.entries(channelVersions)) {
        const bRes = await pool.query(
            `SELECT COALESCE(octet_length(blob), 0)::int AS bytes
             FROM ${schema}.checkpoint_blobs
             WHERE thread_id = $1 AND channel = $2 AND version = $3`,
            [threadId, ch, String(ver)]
        );
        latestStateBlobsBytes += bRes.rows[0]?.bytes || 0;
    }

    console.log("Realistic state check:", { metricCount, newsContentLengths });
    console.log("JSON.stringify(finalState) UTF-8 bytes:", payloadJsonBytes);
    console.log("Latest checkpoint row sizes:", latestCp);
    console.log("Latest checkpoint channel blobs bytes (sum of latest versions):", latestStateBlobsBytes);
    console.log("Total Postgres bytes stored for thread across history:", threadTotalsRes.rows[0]);

    console.log("\n=== EXPLANATION OF TEST D's ODD 'next: [stepA]' OUTPUT ===");
    console.log(
        "In Test D of checkpointTest.js, `intCfg` returned by `updateState(preStepASnap.config, ...)` contains a pinned `checkpoint_id` pointing to the snapshot BEFORE `stepA` ran. " +
        "Calling `getState(intCfg)` fetched that historical pinned `checkpoint_id` (where `next` was `['stepA']`), instead of calling `getState({ configurable: { thread_id } })` without `checkpoint_id` (which fetches the latest paused checkpoint after `stepA`, where `next` is `['stepB']`)."
    );

    // Cleanup test thread
    await checkpointer.deleteThread(threadId);
    console.log("\nCleaned up test thread from schema", schema);
    await checkpointer.end();
}

main().catch((err) => {
    console.error("Experiment 2 crashed:", err);
    process.exit(1);
});
