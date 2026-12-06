// eval/selftest.js  -  checks the scoring logic itself. Run: node eval/selftest.js
import assert from "node:assert/strict";
import { CASES } from "./dataset.js";
import { scoreResolve, scorePipeline, summarize, toMarkdown, shouldWriteLatest } from "./evalCore.js";
import { checkPrivateNewsSuggestsPublic, verifyPublicListingFromNews } from "../src/services/privateGuardrail.js";
import { InMemoryCache } from "../redis/index.js";
import { consumeAnalysisQuota } from "../src/lib/analysisRateLimit.js";
import { searchYahoo } from "../src/services/resolveCompany.js";

let n = 0;
const t = (name, fn) => { const r = fn(); if (r && typeof r.then === "function") throw new Error("Use tAsync"); n++; console.log("ok  ", name); };
const tAsync = async (name, fn) => { await fn(); n++; console.log("ok  ", name); };

t("dataset: ids unique, statuses valid", () => {
    const ids = new Set(CASES.map((c) => c.id));
    assert.equal(ids.size, CASES.length);
    for (const c of CASES) {
        const s = c.expect.statusAnyOf ?? [c.expect.status];
        for (const x of s) assert.ok(["SINGLE", "MULTIPLE", "NO_MATCH"].includes(x), c.id);
    }
});

const byId = (id) => CASES.find((c) => c.id === id);
const cand = (ticker, name = ticker, other = []) => ({ name, ticker, exchange: "X", otherListings: other.map((o) => ({ ticker: o, exchange: "Y" })) });

t("resolver: correct SINGLE passes", () => {
    const r = scoreResolve(byId("in-tcs"), { status: "SINGLE", candidate: cand("TCS.NS") });
    assert.equal(r.pass, true);
});
t("resolver: wrong ticker fails", () => {
    const r = scoreResolve(byId("in-tcs"), { status: "SINGLE", candidate: cand("TCS.BO") });
    assert.equal(r.pass, false);
    assert.deepEqual(r.failed, ["ticker"]);
});
t("resolver: popup on a clear name counts as false popup", () => {
    const r = scoreResolve(byId("in-tcs"), { status: "MULTIPLE", candidates: [cand("A"), cand("B")] });
    assert.equal(r.falsePopup, true);
    assert.equal(r.pass, false);
});
t("resolver: collision missed is recorded", () => {
    const r = scoreResolve(byId("co-ltm"), { status: "SINGLE", candidate: cand("LTM") });
    assert.equal(r.missedCollision, true);
    assert.equal(r.pass, false);
});
t("resolver: collision found passes (mustInclude also checks other listings)", () => {
    const r = scoreResolve(byId("co-ltm"), { status: "MULTIPLE", candidates: [cand("LTM"), cand("X", "X", ["LTM.NS"])] });
    assert.equal(r.pass, true);
});
t("resolver: statusAnyOf (brand name) accepts NO_MATCH", () => {
    assert.equal(scoreResolve(byId("br-google"), { status: "NO_MATCH" }).pass, true);
    assert.equal(scoreResolve(byId("br-google"), { status: "SINGLE", candidate: cand("GOOGL") }).pass, true);
    assert.equal(scoreResolve(byId("br-google"), { status: "SINGLE", candidate: cand("XYZ") }).pass, false);
});

const goodPrivate = { ok: true, ms: 9000, schemaValid: true, report: { metadata: { ticker: "PRIVATE", marketType: "PRIVATE" }, verdict: { decision: "PASS", confidenceScore: 10 }, financialMetrics: { price: null, currency: null, peRatio: null, debtToEquity: null, marketCap: null, profitMargins: null, returnOnEquity: null, revenueGrowth: null, earningsGrowth: null } } };

t("pipeline: private guardrails pass", () => {
    assert.equal(scorePipeline(byId("pr-cargill"), goodPrivate).pass, true);
});
t("pipeline: private with 40% confidence fails", () => {
    const bad = structuredClone(goodPrivate);
    bad.report.verdict.confidenceScore = 40;
    const r = scorePipeline(byId("pr-cargill"), bad);
    assert.equal(r.pass, false);
    assert.deepEqual(r.failed, ["confidence5to20"]);
});
t("pipeline: private with a non-null metric fails", () => {
    const bad = structuredClone(goodPrivate);
    bad.report.financialMetrics.price = 12;
    assert.ok(scorePipeline(byId("pr-cargill"), bad).failed.includes("metricsNull"));
});
t("pipeline: public checks market, ticker and counts metrics", () => {
    const out = { ok: true, ms: 12000, schemaValid: true, report: { metadata: { ticker: "TCS.NS", marketType: "INDIAN" }, verdict: { decision: "INVEST", confidenceScore: 70 }, financialMetrics: { price: 1, peRatio: 2, debtToEquity: null, marketCap: 4, profitMargins: 5, returnOnEquity: 6, revenueGrowth: null, earningsGrowth: 8, currency: "INR" } } };
    const r = scorePipeline(byId("in-tcs"), out);
    assert.equal(r.pass, true);
    assert.equal(r.metricsFilled, 6);
});
t("pipeline: marketCapWithin10Pct passes within 10% and fails outside 10%", () => {
    const out = { ok: true, ms: 12000, schemaValid: true, report: { metadata: { ticker: "NVDA", marketType: "GLOBAL" }, verdict: { decision: "INVEST", confidenceScore: 80 }, financialMetrics: { price: 150, peRatio: 20, debtToEquity: 0.2, marketCap: 3.77e12, profitMargins: 0.5, returnOnEquity: 0.4, revenueGrowth: 0.2, earningsGrowth: 0.3, currency: "USD" } } };
    assert.equal(scorePipeline(byId("gl-nvda"), out, 1, { marketCap: 3.8e12, price: 150 }).pass, true);
    const bad = structuredClone(out);
    bad.report.financialMetrics.marketCap = 68.13e9;
    const r = scorePipeline(byId("gl-nvda"), bad, 1, { marketCap: 3.8e12, price: 150 });
    assert.equal(r.pass, false);
    assert.ok(r.failed.includes("marketCapWithin10Pct"));
});
t("pipeline: failed run is recorded", () => {
    const r = scorePipeline(byId("in-tcs"), { ok: false, error: "boom", ms: 100 });
    assert.equal(r.pass, false);
    assert.deepEqual(r.failed, ["ran"]);
});
t("pipeline: fake company must be PASS", () => {
    const out = structuredClone(goodPrivate);
    out.report.verdict.decision = "INVEST";
    assert.equal(scorePipeline(byId("fk-xyz"), out).pass, false);
});

t("summary: numbers add up and markdown renders", () => {
    const rrows = [
        scoreResolve(byId("in-tcs"), { status: "SINGLE", candidate: cand("TCS.NS") }),
        scoreResolve(byId("in-wipro"), { status: "NO_MATCH" }),
        scoreResolve(byId("co-ltm"), { status: "MULTIPLE", candidates: [cand("LTM"), cand("LTM.NS")] }),
        scoreResolve(byId("info-spacex"), { status: "SINGLE", candidate: cand("SPCX") }),
    ];
    const prow = [
        scorePipeline(byId("pr-cargill"), goodPrivate, 1),
        scorePipeline(byId("pr-cargill"), goodPrivate, 2),
    ];
    const s = summarize(rrows, prow);
    assert.equal(s.resolve.scoredCases, 3); // info case excluded
    assert.equal(s.resolve.passed, 2);
    assert.equal(s.resolve.accuracy, 66.7);
    assert.equal(s.pipeline.privateGuardrails.passed, 2);
    assert.equal(s.pipeline.stability.stable, 1);
    assert.equal(s.pipeline.latencySec.median, 9);
    const md = toMarkdown(s, { date: "2026-11-27", model: "m" }, rrows, prow);
    assert.ok(md.includes("Cases passed | 2 / 3 (66.7%)"));
    assert.ok(md.includes('Resolver: "Wipro" expected SINGLE, got NO_MATCH'));
});

await tAsync("private guardrail: Physics Wallah news with (NSE:PWL) + matching Yahoo name triggers", async () => {
    const mockYahoo = async (sym) => (
        sym === "PWL.NS"
            ? [{ symbol: "PWL.NS", longname: "Physicswallah Limited" }]
            : []
    );
    const news = [{ title: "Physicswallah Ltd (NSE:PWL) reports quarterly growth", content: "Shares gained." }];
    const triggers = await checkPrivateNewsSuggestsPublic("Physics Wallah", news, mockYahoo);
    assert.equal(triggers, true);
    const verified = await verifyPublicListingFromNews("Physics Wallah", news, mockYahoo);
    assert.deepEqual(verified, { ticker: "PWL.NS", yahooName: "Physicswallah Limited" });
});

await tAsync("private guardrail: Apple with Applied Materials (NASDAQ: AMAT) does NOT trigger (no prefix match)", async () => {
    let called = false;
    const mockYahoo = async () => {
        called = true;
        return [{ symbol: "AMAT", longname: "Applied Materials, Inc." }];
    };
    const triggers = await checkPrivateNewsSuggestsPublic(
        "Apple",
        [{ title: "Applied Materials (NASDAQ: AMAT) supplier update", content: "Semiconductor equipment." }],
        mockYahoo
    );
    assert.equal(triggers, false);
    assert.equal(called, false);
});

await tAsync("private guardrail: Yahoo verification error or timeout does NOT trigger (stays PRIVATE)", async () => {
    const failingYahoo = async () => {
        throw new Error("Yahoo network failure");
    };
    const errRes = await verifyPublicListingFromNews(
        "Physics Wallah",
        [{ title: "Physicswallah Ltd (NSE:PWL)", content: "" }],
        failingYahoo
    );
    assert.equal(errRes, null);

    const slowYahoo = () => new Promise((resolve) => setTimeout(() => resolve([{ symbol: "PWL.NS", longname: "Physicswallah Limited" }]), 100));
    const timedOutRes = await verifyPublicListingFromNews(
        "Physics Wallah",
        [{ title: "Physicswallah Ltd (NSE:PWL)", content: "" }],
        slowYahoo,
        15
    );
    assert.equal(timedOutRes, null);
});

await tAsync("private guardrail: Koch news mentioning another company's NYSE ticker does NOT trigger", async () => {
    let called = false;
    const mockYahoo = async () => {
        called = true;
        return [{ symbol: "IP", longname: "International Paper Company" }];
    };
    // Distance > 25 chars -> rejected at step (a) without calling Yahoo
    const farMention = await checkPrivateNewsSuggestsPublic(
        "Koch Industries",
        [{ title: "Koch Industries competes with pulp giant International Paper (NYSE: IP)", content: "Industry update." }],
        mockYahoo
    );
    assert.equal(farMention, false);
    assert.equal(called, false);

    // Within 25 chars -> candidate checked on Yahoo, rejected at step (b) because Yahoo name does not share "koch"
    const closeOtherMention = await checkPrivateNewsSuggestsPublic(
        "Koch Industries",
        [{ title: "Koch rival (NYSE: IP) posts earnings", content: "Report." }],
        mockYahoo
    );
    assert.equal(closeOtherMention, false);
    assert.equal(called, true);
});

await tAsync("private guardrail: Cargill news mentioning (NYSE: ADM) does NOT trigger", async () => {
    let called = false;
    const mockYahoo = async (sym) => {
        called = true;
        return sym === "ADM" ? [{ symbol: "ADM", longname: "Archer-Daniels-Midland Company" }] : [];
    };
    const farAdm = await checkPrivateNewsSuggestsPublic(
        "Cargill",
        [{ title: "Cargill and Archer-Daniels-Midland (NYSE: ADM) navigate grain slump", content: "Agribusiness report." }],
        mockYahoo
    );
    assert.equal(farAdm, false);
    assert.equal(called, false);

    const closeAdm = await checkPrivateNewsSuggestsPublic(
        "Cargill",
        [{ title: "Cargill vs peer (NYSE: ADM) market share", content: "Grain traders." }],
        mockYahoo
    );
    assert.equal(closeAdm, false);
    assert.equal(called, true);
});

await tAsync("private guardrail: Tata Sons + Tata Motors (NSE: TATAMOTORS) does NOT trigger (group company)", async () => {
    let called = false;
    const mockYahoo = async (sym) => {
        called = true;
        return sym === "TATAMOTORS.NS" ? [{ symbol: "TATAMOTORS.NS", longname: "Tata Motors Limited" }] : [];
    };
    const triggers = await checkPrivateNewsSuggestsPublic(
        "Tata Sons",
        [{ title: "Tata Sons stake in Tata Motors (NSE: TATAMOTORS)", content: "" }],
        mockYahoo
    );
    assert.equal(triggers, false);
    assert.equal(called, true);
});

await tAsync("private guardrail: Koch Industries + Koch Industries Inc sanity check triggers", async () => {
    const mockYahoo = async (sym) => (
        sym === "KOCH" ? [{ symbol: "KOCH", longname: "Koch Industries Inc" }] : []
    );
    const verified = await verifyPublicListingFromNews(
        "Koch Industries",
        [{ title: "Koch Industries (NYSE: KOCH) shares debut", content: "" }],
        mockYahoo
    );
    assert.deepEqual(verified, { ticker: "KOCH", yahooName: "Koch Industries Inc" });
});

t("evals: shouldWriteLatest only writes *-latest for --full or --only (never dry-run)", () => {
    assert.equal(shouldWriteLatest({ dry: false, full: false, only: "" }), false);
    assert.equal(shouldWriteLatest({ dry: true, full: true, only: "tata" }), false);
    assert.equal(shouldWriteLatest({ dry: false, full: true, only: "" }), true);
    assert.equal(shouldWriteLatest({ dry: false, full: false, only: "tata" }), true);
});

await tAsync("ratelimit: consumeAnalysisQuota blocks 6th request with Retry-After and isolates users", async () => {
    const cache = new InMemoryCache(100);
    for (let i = 1; i <= 5; i++) {
        const res = await consumeAnalysisQuota({ userId: "user_a", limit: 5, windowSeconds: 3600, store: cache });
        assert.equal(res.allowed, true);
        assert.equal(res.remaining, 5 - i);
    }
    const blocked = await consumeAnalysisQuota({ userId: "user_a", limit: 5, windowSeconds: 3600, store: cache });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.remaining, 0);
    assert.ok(blocked.retryAfter >= 1 && blocked.retryAfter <= 3600);

    const otherUser = await consumeAnalysisQuota({ userId: "user_b", limit: 5, windowSeconds: 3600, store: cache });
    assert.equal(otherUser.allowed, true);
    assert.equal(otherUser.remaining, 4);
});

await tAsync("redis fallback: InMemoryCache evicts oldest key when reaching maxSize", async () => {
    const small = new InMemoryCache(3);
    await small.set("k1", "1");
    await small.set("k2", "2");
    await small.set("k3", "3");
    await small.set("k4", "4");
    assert.equal(await small.get("k1"), null);
    assert.equal(await small.get("k2"), "2");
    assert.equal(await small.get("k4"), "4");
});

await tAsync("resolveCompany: searchYahoo falls back on slow yahooFinance and aborts slow fallback", async () => {
    const neverYahoo = { search: () => new Promise(() => {}) };
    const okFetch = async () => ({
        ok: true,
        json: async () => ({ quotes: [{ symbol: "MOCK" }] }),
    });
    const fallbackQuotes = await searchYahoo("mock", {
        yahooClient: neverYahoo,
        fetchFn: okFetch,
        yahooTimeoutMs: 25,
        fallbackTimeoutMs: 500,
    });
    assert.deepEqual(fallbackQuotes, [{ symbol: "MOCK" }]);

    const badStatusFetch = async () => ({ ok: false, status: 503 });
    const badStatusQuotes = await searchYahoo("mock", {
        yahooClient: neverYahoo,
        fetchFn: badStatusFetch,
        yahooTimeoutMs: 25,
        fallbackTimeoutMs: 500,
    });
    assert.deepEqual(badStatusQuotes, []);

    const slowFetch = (_url, { signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
    const timedOutQuotes = await searchYahoo("mock", {
        yahooClient: neverYahoo,
        fetchFn: slowFetch,
        yahooTimeoutMs: 25,
        fallbackTimeoutMs: 30,
    });
    assert.deepEqual(timedOutQuotes, []);
});

console.log(`\n${n} checks passed`);
process.exit(0);