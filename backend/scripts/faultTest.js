import dotenv from "dotenv";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env") });

const { researchAndAnalysisMultiAgent } = await import("../src/services/analysisMultiAgent.js");
const { InvestmentReportSchema } = await import("../src/services/analysysAndResearch.js");

async function main() {
    const executedNodes = [];
    let faultCount = 0;

    // Inject a single fault in newsAnalyst with retryAfterMs so researchAndAnalysisMultiAgent
    // resumes from the Postgres checkpoint without re-running finished fetch nodes.
    const origLog = console.warn;
    let sawFaultResume = false;
    console.warn = (...args) => {
        if (String(args[0]).includes("429 rate limit on run")) sawFaultResume = true;
        origLog(...args);
    };

    const result = await researchAndAnalysisMultiAgent({
        companyName: "Tata Consultancy Services Limited",
        ticker: "TCS.NS",
        _testHooks: {
            faultOnceNode: "newsAnalyst",
            faultRetryAfterMs: 250,
            onNodeRun: (nodeName) => {
                if (nodeName === "newsAnalyst" && faultCount === 0) {
                    faultCount++;
                }
                executedNodes.push(nodeName);
            },
        },
    });
    console.warn = origLog;

    // Split executedNodes into before-fault (up to first newsAnalyst) and after-fault (resume)
    const firstFaultIdx = executedNodes.indexOf("newsAnalyst");
    const beforeFault = executedNodes.slice(0, firstFaultIdx + 1);
    const afterFault = executedNodes.slice(firstFaultIdx + 1);

    console.log("\n=== FAULT TEST RESULTS ===");
    console.log("Nodes executed before fault:", beforeFault);
    console.log("Nodes executed after resume:", afterFault);

    assert.ok(sawFaultResume, "Expected resume after injected fault");
    assert.ok(beforeFault.includes("fetchPrice"), "fetchPrice should run before fault");
    assert.ok(beforeFault.includes("fetchFundamentals"), "fetchFundamentals should run before fault");
    assert.ok(beforeFault.includes("fetchNews"), "fetchNews should run before fault");
    assert.ok(beforeFault.includes("fundamentalsAnalyst"), "fundamentalsAnalyst should run before fault");

    // Confirm finished fetch/pre-fault nodes NEVER re-ran on resume
    for (const node of ["classify", "fetchPrice", "fetchFundamentals", "fetchNews", "validate"]) {
        assert.equal(afterFault.includes(node), false, `Finished node "${node}" must NOT rerun after fault!`);
    }

    // Confirm resume started at newsAnalyst and went straight to reviewer (no re-run of fundamentalsAnalyst before reviewer)
    assert.equal(afterFault[0], "newsAnalyst", "Resume must start at failed node newsAnalyst");
    const firstReviewerIdx = afterFault.indexOf("reviewer");
    assert.ok(firstReviewerIdx >= 1, "reviewer must run after newsAnalyst");
    assert.deepEqual(
        afterFault.slice(0, firstReviewerIdx),
        ["newsAnalyst"],
        "Only newsAnalyst should run on resume before reviewer"
    );
    if (result.trace.revisions === 0) {
        assert.equal(afterFault.includes("fundamentalsAnalyst"), false, "fundamentalsAnalyst must not rerun when revisions=0");
    }
    assert.ok(afterFault.includes("supervisor"), "supervisor must run after reviewer");
    assert.ok(afterFault.includes("assemble"), "assemble must run after supervisor");

    const parsed = InvestmentReportSchema.safeParse(result.report);
    assert.equal(parsed.success, true, "Final report must pass InvestmentReportSchema");

    console.log("PASS: Finished fetch nodes never reran; only newsAnalyst and downstream nodes ran on resume.");
    console.log("Report ticker:", result.report.metadata.ticker, "| Verdict:", result.report.verdict);
    process.exit(0);
}

main().catch((err) => {
    console.error("faultTest failed:", err);
    process.exit(1);
});
