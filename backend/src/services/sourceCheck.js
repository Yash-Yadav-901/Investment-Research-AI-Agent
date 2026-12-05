// Shared helpers for checking Yahoo, Finnhub (US), and IndianAPI.in (Indian) data sources.
// Keys are read strictly from process.env and passed in headers only; never printed or logged.

import {
    getLivePriceTool,
    getFundamentalsTool,
} from "./analysysAndResearch.js";

export const INDIAN_API_ENDPOINT = "https://stock.indianapi.in/stock";

function parseJsonSafe(raw) {
    try {
        return JSON.parse(typeof raw === "string" ? raw : raw?.content);
    } catch {
        return null;
    }
}

export function toNum(v) {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string") {
        const cleaned = v.replace(/[,%₹$\s]/g, "").replace(/Cr$/i, "");
        if (!cleaned) return null;
        const n = Number(cleaned);
        return Number.isFinite(n) ? n : null;
    }
    return null;
}

function deepFindMetric(obj, keyCandidates) {
    if (!obj || typeof obj !== "object") return null;
    for (const k of keyCandidates) {
        if (obj[k] !== undefined && obj[k] !== null && obj[k] !== "") {
            const n = toNum(obj[k]);
            if (n !== null) return n;
        }
    }
    return null;
}

function findMetricInTree(node, regex) {
    if (!node || typeof node !== "object") return null;
    if (Array.isArray(node)) {
        for (const item of node) {
            const found = findMetricInTree(item, regex);
            if (found !== null) return found;
        }
        return null;
    }
    if ("value" in node && (node.displayName || node.key || node.name)) {
        const label = `${node.displayName || ""} ${node.key || ""} ${node.name || ""}`.toLowerCase();
        if (regex.test(label)) {
            const n = toNum(node.value);
            if (n !== null) return n;
        }
    }
    for (const [k, v] of Object.entries(node)) {
        if (regex.test(k.toLowerCase())) {
            const n = toNum(v);
            if (n !== null) return n;
        }
        if (v && typeof v === "object") {
            const found = findMetricInTree(v, regex);
            if (found !== null) return found;
        }
    }
    return null;
}

function findIndianFinancialValue(data, pattern) {
    const fin = data?.financials;
    if (!Array.isArray(fin)) return null;
    for (const periodBlock of fin) {
        const map = periodBlock?.stockFinancialMap;
        if (!map || typeof map !== "object") continue;
        for (const items of Object.values(map)) {
            if (!Array.isArray(items)) continue;
            for (const row of items) {
                const label = `${row?.displayName || ""} ${row?.key || ""}`.toLowerCase();
                if (pattern.test(label)) {
                    const n = toNum(row?.value);
                    if (n !== null) return n;
                }
            }
        }
    }
    return null;
}

export async function fetchYahoo(symbol, market, counts = null) {
    if (counts) counts.yahooCalls += 2;
    const [priceRaw, fundRaw] = await Promise.all([
        getLivePriceTool.invoke({ ticker: symbol, market }),
        getFundamentalsTool.invoke({ ticker: symbol, market }),
    ]);
    const p = parseJsonSafe(priceRaw);
    const f = parseJsonSafe(fundRaw);
    const m = f?.metrics ?? {};
    const currency = p?.currency ?? f?.currency ?? (market === "INDIAN" ? "INR" : "USD");

    const roePct = typeof m.returnOnEquity === "number" ? m.returnOnEquity * 100 : null;
    const profitMarginPct = typeof m.profitMargins === "number" ? m.profitMargins * 100 : null;
    const debtToEquityRatio = typeof m.debtToEquity === "number" ? m.debtToEquity / 100 : null;
    const price = typeof p?.price === "number" ? p.price : null;
    const marketCap = typeof m.marketCap === "number" ? m.marketCap : null;

    if (price === null && marketCap === null && roePct === null) {
        throw new Error(f?.reason || p?.reason || "Yahoo returned no price or fundamentals");
    }

    return {
        source: `Yahoo (${f?.fundamentalsSource ?? "Yahoo Finance"})`,
        currency,
        price,
        marketCap,
        pe: typeof m.peRatio === "number" ? m.peRatio : null,
        roePct,
        profitMarginPct,
        debtToEquityRatio,
    };
}

async function fetchFinnhubJson(pathAndQuery, counts = null) {
    const key = process.env.FINNHUB_API_KEY;
    if (!key) throw new Error("FINNHUB_API_KEY not set");
    if (counts) counts.finnhubCalls += 1;
    const res = await fetch(`https://finnhub.io/api/v1${pathAndQuery}`, {
        headers: {
            "X-Finnhub-Token": key,
            Accept: "application/json",
        },
        signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
        throw new Error(`Finnhub HTTP ${res.status} for ${pathAndQuery}`);
    }
    return await res.json();
}

export async function fetchFinnhubUS(symbol, counts = null) {
    const [quote, metricRes, profile] = await Promise.all([
        fetchFinnhubJson(`/quote?symbol=${encodeURIComponent(symbol)}`, counts),
        fetchFinnhubJson(`/stock/metric?symbol=${encodeURIComponent(symbol)}&metric=all`, counts),
        fetchFinnhubJson(`/stock/profile2?symbol=${encodeURIComponent(symbol)}`, counts),
    ]);

    const m = metricRes?.metric ?? {};
    const currency = profile?.currency || "USD";
    const mcapMillions = toNum(profile?.marketCapitalization ?? m.marketCapitalization);
    const marketCap = mcapMillions !== null ? mcapMillions * 1e6 : null;
    const rawDe = toNum(
        m["totalDebt/totalEquityQuarterly"] ??
        m["totalDebt/totalEquityAnnual"] ??
        m.totalDebtToEquity
    );

    return {
        source: "Finnhub",
        currency,
        price: toNum(quote?.c),
        marketCap,
        pe: toNum(m.peTTM ?? m.peBasicExclExtraTTM ?? m.peNormalizedAnnual),
        roePct: toNum(m.roeTTM ?? m.roeRfy),
        profitMarginPct: toNum(m.netProfitMarginTTM ?? m.netProfitMarginAnnual),
        debtToEquityRatio: rawDe,
        rawDe,
    };
}

export async function fetchIndianApi(indianName, counts = null, maxCalls = 3) {
    const key = process.env.INDIAN_API_KEY;
    if (!key) throw new Error("INDIAN_API_KEY not set");
    if (counts) {
        if (counts.indianApiCalls >= maxCalls) {
            throw new Error(`Guard triggered: max ${maxCalls} IndianAPI calls allowed.`);
        }
        counts.indianApiCalls += 1;
    }

    const url = new URL(INDIAN_API_ENDPOINT);
    url.searchParams.set("name", indianName);
    const res = await fetch(url, {
        headers: {
            "X-Api-Key": key,
            Accept: "application/json",
        },
        signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
        throw new Error(`IndianAPI HTTP ${res.status}`);
    }
    const data = await res.json();

    const km = data?.keyMetrics ?? {};
    const sd = data?.stockDetailsReusableData ?? {};
    const cp = data?.currentPrice ?? {};
    const peers = Array.isArray(sd?.peerCompanyList)
        ? sd.peerCompanyList
        : Array.isArray(data?.peerCompanyList)
            ? data.peerCompanyList
            : [];
    const firstPeer =
        peers.find((p) => String(p?.companyName || "").toLowerCase().includes(indianName.split(" ")[0].toLowerCase())) ||
        peers[0] ||
        null;

    const price = toNum(cp?.NSE ?? cp?.BSE ?? sd?.price);
    const rawMcap =
        deepFindMetric(sd, ["marketCap", "MarketCap"]) ??
        deepFindMetric(firstPeer, ["marketCap"]) ??
        findMetricInTree(km?.valuation, /^market\s*cap/i);
    const marketCap = rawMcap !== null ? (rawMcap < 1e9 ? rawMcap * 1e7 : rawMcap) : null;

    const pe =
        deepFindMetric(sd, ["pPerEBasicExcludingExtraordinaryItemsTTM", "pE", "pe", "peRatio"]) ??
        findMetricInTree(km?.valuation, /\bp\/?e\b|price to earnings|pPerE/i) ??
        deepFindMetric(firstPeer, ["priceToEarningsValueRatio"]);

    const roePct =
        findMetricInTree(km?.mgmtEffectiveness, /return on (average )?equity.*ttm|roe.*ttm|\broe\b|returnOnAverageEquity/i) ??
        findMetricInTree(km, /\broe\b|return on (average )?equity|returnOnAverageEquity/i) ??
        deepFindMetric(sd, ["returnOnAverageEquityTTM", "returnOnAverageEquity5YearAverage"]) ??
        deepFindMetric(firstPeer, ["returnOnAverageEquityTrailing12Month", "returnOnAverageEquity5YearAverage"]);

    const profitMarginPct =
        findMetricInTree(km?.margins, /net profit margin.*ttm|netProfitMargin/i) ??
        findMetricInTree(km, /net profit margin|netProfitMargin/i) ??
        deepFindMetric(sd, ["netProfitMarginPercentTTM", "netProfitMargin5YearAverage"]) ??
        deepFindMetric(firstPeer, ["netProfitMarginPercentTTM", "netProfitMargin5YearAveragePercent"]);

    let debtToEquityRatio =
        deepFindMetric(sd, ["totalDebtPerTotalEquityMostRecentQuarter", "ltDebtPerEquityMostRecentFiscalYear"]) ??
        findMetricInTree(km?.financialstrength, /debt.*equity|totalDebtPerTotalEquity/i) ??
        deepFindMetric(firstPeer, ["ltDebtPerEquityMostRecentFiscalYear"]);

    if (debtToEquityRatio === null) {
        const totalDebt = findIndianFinancialValue(data, /total debt/i);
        const totalEquity = findIndianFinancialValue(data, /total equity|shareholders equity/i);
        if (totalDebt !== null && totalEquity && totalEquity !== 0) {
            debtToEquityRatio = totalDebt / totalEquity;
        }
    }

    return {
        source: "IndianAPI.in",
        currency: "INR",
        price,
        marketCap,
        pe,
        roePct,
        profitMarginPct,
        debtToEquityRatio,
        metaNote: rawMcap !== null && rawMcap < 1e9 ? `rawMcap=${rawMcap} Cr` : null,
        availableKeys: {
            top: Object.keys(data || {}),
            sdKeys: Object.keys(sd || {}).slice(0, 20),
            kmKeys: Object.keys(km || {}).slice(0, 20),
        },
    };
}

let startupCheckStarted = false;

function formatSourceLog(source, ticker, res, err = null) {
    if (err) {
        return `[SourceCheck] ${source} ${ticker} fail price=null mcap=null roe=null (${err?.message || String(err)})`;
    }
    const priceStr = res?.price !== null && res?.price !== undefined ? String(res.price) : "null";
    const mcapStr = res?.marketCap !== null && res?.marketCap !== undefined ? String(Math.round(res.marketCap)) : "null";
    const roeStr = res?.roePct !== null && res?.roePct !== undefined ? `${Number(res.roePct).toFixed(2)}%` : "null";
    return `[SourceCheck] ${source} ${ticker} ok price=${priceStr} mcap=${mcapStr} roe=${roeStr}`;
}

export async function runStartupSourceCheck() {
    if (startupCheckStarted || process.env.CHECK_SOURCES_ON_START !== "true") return;
    startupCheckStarted = true;

    try {
        const indianCounts = { indianApiCalls: 0 };
        const tasks = [
            {
                source: "Yahoo",
                ticker: "TCS.NS",
                run: () => fetchYahoo("TCS.NS", "INDIAN"),
            },
            {
                source: "Yahoo",
                ticker: "NVDA",
                run: () => fetchYahoo("NVDA", "GLOBAL"),
            },
            {
                source: "Finnhub",
                ticker: "NVDA",
                run: () => fetchFinnhubUS("NVDA"),
            },
            {
                source: "IndianAPI.in",
                ticker: "TCS.NS",
                run: () => fetchIndianApi("Tata Consultancy Services", indianCounts, 1),
            },
        ];

        await Promise.all(
            tasks.map(async (t) => {
                try {
                    const res = await t.run();
                    console.log(formatSourceLog(t.source, t.ticker, res));
                } catch (err) {
                    console.warn(formatSourceLog(t.source, t.ticker, null, err));
                }
            })
        );
    } catch (err) {
        console.warn(`[SourceCheck] unexpected startup error: ${err?.message || String(err)}`);
    }
}
