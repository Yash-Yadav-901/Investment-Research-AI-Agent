import dotenv from "dotenv";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { Annotation, StateGraph, START, END } from "@langchain/langgraph";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env") });

const GraphState = Annotation.Root({
    input: Annotation({ reducer: (_, next) => next, default: () => "" }),
    a: Annotation({ reducer: (_, next) => next, default: () => null }),
    ts: Annotation({ reducer: (_, next) => next, default: () => null }),
    b: Annotation({ reducer: (_, next) => next, default: () => null }),
});

let runLog = [];
let stepBTotalCalls = 0;

function resetRunLog() {
    runLog = [];
}

async function stepA(state) {
    const ts = Date.now();
    runLog.push(`stepA(input=${JSON.stringify(state.input)}, ts=${ts})`);
    return { a: "done A", ts };
}

async function stepB(state) {
    stepBTotalCalls++;
    runLog.push(`stepB(call=${stepBTotalCalls}, input=${JSON.stringify(state.input)}, a=${JSON.stringify(state.a)})`);
    if (stepBTotalCalls === 1) {
        throw new Error("Simulated failure in stepB on first call");
    }
    return { b: `done B (call #${stepBTotalCalls})` };
}

async function countRows(pool, threadId) {
    const [cp, blobs, writes] = await Promise.all([
        pool.query("SELECT COUNT(*)::int AS n FROM checkpoints WHERE thread_id = $1", [threadId]),
        pool.query("SELECT COUNT(*)::int AS n FROM checkpoint_blobs WHERE thread_id = $1", [threadId]),
        pool.query("SELECT COUNT(*)::int AS n FROM checkpoint_writes WHERE thread_id = $1", [threadId]),
    ]);
    return {
        checkpoints: cp.rows[0].n,
        checkpoint_blobs: blobs.rows[0].n,
        checkpoint_writes: writes.rows[0].n,
    };
}

async function main() {
    if (!process.env.DATABASE_URL) {
        throw new Error("DATABASE_URL is not set");
    }

    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    const checkpointer = new PostgresSaver(pool);
    await checkpointer.setup();

    const graph = new StateGraph(GraphState)
        .addNode("stepA", stepA)
        .addNode("stepB", stepB)
        .addEdge(START, "stepA")
        .addEdge("stepA", "stepB")
        .addEdge("stepB", END)
        .compile({ checkpointer });

    const threadId = crypto.randomUUID();
    const config = { configurable: { thread_id: threadId } };
    console.log("Using thread_id:", threadId);

    // -------------------------------------------------------------------------
    // Run 1: invoke graph -> expected to fail in stepB
    // -------------------------------------------------------------------------
    console.log("\n=== RUN 1: Initial invoke (expected to fail in stepB) ===");
    resetRunLog();
    try {
        await graph.invoke({ input: "initial" }, config);
        console.log("ERROR: Run 1 unexpectedly succeeded");
    } catch (err) {
        console.log("Run 1 caught expected error:", err.message);
    }
    console.log("Run 1 executed nodes:", runLog);
    const stateAfterRun1 = await graph.getState(config);
    console.log("State snapshot after Run 1:", {
        next: stateAfterRun1.next,
        values: stateAfterRun1.values,
        checkpoint_id: stateAfterRun1.config.configurable.checkpoint_id,
    });

    // -------------------------------------------------------------------------
    // Run 2: resume same thread_id -> stepA must NOT run, stepB must succeed
    // -------------------------------------------------------------------------
    console.log("\n=== RUN 2: Resume with invoke(null, config) on same thread_id ===");
    resetRunLog();
    const run2Result = await graph.invoke(null, config);
    const stepARanInRun2 = runLog.some((x) => x.startsWith("stepA"));
    const stepBRanInRun2 = runLog.some((x) => x.startsWith("stepB"));
    console.log("Run 2 executed nodes:", runLog);
    console.log("Did stepA run again?", stepARanInRun2);
    console.log("Did stepB succeed?", stepBRanInRun2 && Boolean(run2Result?.b));
    console.log("Run 2 final state:", run2Result);

    // -------------------------------------------------------------------------
    // Inspect checkpoint history for this thread
    // -------------------------------------------------------------------------
    console.log("\n=== CHECKPOINT HISTORY (newest -> oldest) ===");
    const history = [];
    for await (const snap of graph.getStateHistory(config)) {
        history.push(snap);
        console.log({
            checkpoint_id: snap.config.configurable.checkpoint_id,
            step: snap.metadata?.step,
            source: snap.metadata?.source,
            next: snap.next,
            values: snap.values,
        });
    }

    // -------------------------------------------------------------------------
    // Test: Can we rerun ONLY stepA with fresh input on the same thread?
    // -------------------------------------------------------------------------
    console.log("\n=== TEST A: Fork from pre-stepA checkpoint (next=['stepA']) via updateState ===");
    const preStepASnap = history.find((s) => Array.isArray(s.next) && s.next.includes("stepA"));
    if (preStepASnap) {
        // Note: updateState on preStepASnap (or passing asNode='__start__') updates state at that checkpoint
        const forkedConfig = await graph.updateState(
            preStepASnap.config,
            { input: "fresh-fork-input" },
            "__start__"
        );
        const forkedSnap = await graph.getState(forkedConfig);
        console.log("Forked snapshot next:", forkedSnap.next, "values:", forkedSnap.values);

        resetRunLog();
        const forkRes = await graph.invoke(null, forkedConfig);
        console.log("Fork invoke executed nodes:", runLog);
        console.log("Fork result:", forkRes);
        console.log(
            "Observation (Test A): stepA DID rerun with fresh input, AND stepB also ran right after it because the compiled graph edge stepA -> stepB continues to END."
        );
    } else {
        console.log("Could not find a checkpoint with next=['stepA']");
    }

    console.log("\n=== TEST B: Can we rerun ONLY stepA (without stepB) via updateState on latest checkpoint? ===");
    // Try updateState(config, { input: 'fresh-only-A' }, '__start__') at latest config (after END)
    try {
        const latestUpdateConfig = await graph.updateState(
            config,
            { input: "fresh-only-stepA" },
            "__start__"
        );
        const latestSnap = await graph.getState(latestUpdateConfig);
        console.log("Latest updateState(asNode='__start__') -> next:", latestSnap.next);
        resetRunLog();
        const resB = await graph.invoke(null, latestUpdateConfig);
        console.log("Invoke after updateState(asNode='__start__') executed nodes:", runLog);
        console.log("Result B:", resB);
    } catch (err) {
        console.log("Test B failed:", err.message);
    }

    console.log("\n=== TEST C: Update state at pre-stepA WITHOUT asNode ===");
    if (preStepASnap) {
        try {
            const noAsNodeCfg = await graph.updateState(preStepASnap.config, { input: "fresh-no-asNode" });
            const noAsNodeSnap = await graph.getState(noAsNodeCfg);
            console.log("updateState(preStepA) WITHOUT asNode -> next:", noAsNodeSnap.next);
            resetRunLog();
            const resNoAs = await graph.invoke(null, noAsNodeCfg);
            console.log("Invoke after updateState WITHOUT asNode executed nodes:", runLog);
            console.log("Result without asNode:", resNoAs);
        } catch (err) {
            console.log("updateState without asNode failed:", err.message);
        }
    }

    console.log("\n=== TEST D: Can interruptBefore=['stepB'] rerun ONLY stepA without stepB? ===");
    if (preStepASnap) {
        const graphWithInterrupt = new StateGraph(GraphState)
            .addNode("stepA", stepA)
            .addNode("stepB", stepB)
            .addEdge(START, "stepA")
            .addEdge("stepA", "stepB")
            .addEdge("stepB", END)
            .compile({ checkpointer, interruptBefore: ["stepB"] });

        const intCfg = await graphWithInterrupt.updateState(
            preStepASnap.config,
            { input: "fresh-only-A-interrupted" },
            "__start__"
        );
        resetRunLog();
        const resD = await graphWithInterrupt.invoke(null, intCfg);
        const snapD = await graphWithInterrupt.getState(intCfg);
        console.log("Test D executed nodes:", runLog);
        console.log("Test D state:", resD, "next pending node:", snapD.next);
    }

    // -------------------------------------------------------------------------
    // Row counts & cleanup / deletion methods
    // -------------------------------------------------------------------------
    const countsBeforePrune = await countRows(pool, threadId);
    console.log("\n=== POSTGRES ROW COUNTS (for this thread_id) ===");
    console.log("Before prune:", countsBeforePrune);

    await checkpointer.prune([threadId], { strategy: "keep_latest" });
    const countsAfterKeepLatest = await countRows(pool, threadId);
    console.log("After checkpointer.prune([threadId], { strategy: 'keep_latest' }):", countsAfterKeepLatest);

    await checkpointer.deleteThread(threadId);
    const countsAfterDelete = await countRows(pool, threadId);
    console.log("After checkpointer.deleteThread(threadId):", countsAfterDelete);

    await checkpointer.end();
}

main().catch((err) => {
    console.error("Experiment crashed:", err);
    process.exit(1);
});
