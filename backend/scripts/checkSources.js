// backend/scripts/checkSources.js
// Compares price, market cap, P/E, ROE, profit margin, and debt-to-equity
// across Yahoo (existing tools), Finnhub (US only), and IndianAPI.in (Indian only).
// Usage: node --env-file=backend/.env backend/scripts/checkSources.js

import {
    INDIAN_API_ENDPOINT,
    fetchYahoo,
    fetchFinnhubUS,
    fetchIndianApi,
} from "../src/services/sourceCheck.js";

const COMPANIES = [
    { symbol: "TCS.NS", market: "INDIAN", region: "IN", indianName: "Tata Consultancy Services" },
    { symbol: "RELIANCE.NS", market: "INDIAN", region: "IN", indianName: "Reliance Industries" },
    { symbol: "INFY.NS", market: "INDIAN", region: "IN", indianName: "Infosys" },
    { symbol: "AAPL", market: "GLOBAL", region: "US" },
    { symbol: "NVDA", market: "GLOBAL", region: "US" },
];

const counts = {
    yahooCalls: 0,
    finnhubCalls: 0,
    indianApiCalls: 0,
};

function fmtPrice(v, currency = "") {
    if (v === null || v === undefined) return "n/a";
    return `${Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 })}${currency ? ` ${currency}` : ""}`;
}

function fmtMcap(v, currency = "") {
    if (v === null || v === undefined) return "n/a";
    const abs = Math.abs(v);
    let scaled;
    if (abs >= 1e12) scaled = `${(v / 1e12).toFixed(3)}T`;
    else if (abs >= 1e9) scaled = `${(v / 1e9).toFixed(2)}B`;
    else if (abs >= 1e6) scaled = `${(v / 1e6).toFixed(2)}M`;
    else scaled = String(v);
    return `${scaled}${currency ? ` ${currency}` : ""} (${Math.round(v).toLocaleString("en-US")})`;
}

function fmtRatio(v, suffix = "x") {
    if (v === null || v === undefined) return "n/a";
    return `${Number(v).toFixed(2)}${suffix}`;
}

function fmtPct(v) {
    if (v === null || v === undefined) return "n/a";
    return `${Number(v).toFixed(2)}%`;
}

function printCompanyTable(symbol, cols) {
    const colNames = cols.map((c) => c.label);
    const headers = ["Metric (unit)", ...colNames];
    const rows = [
        ["Price", ...cols.map((c) => fmtPrice(c.data?.price, c.data?.currency))],
        ["Market Cap", ...cols.map((c) => fmtMcap(c.data?.marketCap, c.data?.currency))],
        ["P/E (ratio)", ...cols.map((c) => fmtRatio(c.data?.pe, "x"))],
        ["ROE (%)", ...cols.map((c) => fmtPct(c.data?.roePct))],
        ["Profit Margin (%)", ...cols.map((c) => fmtPct(c.data?.profitMarginPct))],
        ["Debt / Equity (ratio)", ...cols.map((c) => fmtRatio(c.data?.debtToEquityRatio, "x"))],
    ];

    const widths = headers.map((h, i) =>
        Math.max(h.length, ...rows.map((r) => String(r[i] ?? "").length))
    );
    const fmtRow = (r) => "| " + r.map((cell, i) => String(cell).padEnd(widths[i])).join(" | ") + " |";
    const sep = "| " + widths.map((w) => "-".repeat(w)).join(" | ") + " |";

    console.log(`\n=== ${symbol} ===`);
    console.log(fmtRow(headers));
    console.log(sep);
    for (const r of rows) console.log(fmtRow(r));
    for (const c of cols) {
        if (c.error) console.log(`  [${c.label} error]: ${c.error}`);
        if (c.data?.metaNote) console.log(`  [${c.label} note]: ${c.data.metaNote}`);
    }
}

async function main() {
    console.log("Checking financial data sources (Yahoo vs Finnhub vs IndianAPI.in)...");
    console.log(`IndianAPI endpoint: GET ${INDIAN_API_ENDPOINT}?name=<companyName> (header: X-Api-Key)`);

    for (const item of COMPANIES) {
        const cols = [];

        try {
            const y = await fetchYahoo(item.symbol, item.market, counts);
            cols.push({ label: "Yahoo", data: y });
        } catch (err) {
            cols.push({ label: "Yahoo", data: null, error: err?.message || String(err) });
        }

        if (item.region === "US") {
            try {
                const fh = await fetchFinnhubUS(item.symbol, counts);
                cols.push({ label: "Finnhub", data: fh });
            } catch (err) {
                cols.push({ label: "Finnhub", data: null, error: err?.message || String(err) });
            }
        } else {
            try {
                const ind = await fetchIndianApi(item.indianName, counts, 3);
                cols.push({ label: "IndianAPI.in", data: ind });
                if (item.symbol === "TCS.NS" && ind.availableKeys) {
                    console.log("\n[IndianAPI sample schema keys for TCS.NS]:", JSON.stringify(ind.availableKeys));
                }
            } catch (err) {
                cols.push({ label: "IndianAPI.in", data: null, error: err?.message || String(err) });
            }
        }

        printCompanyTable(item.symbol, cols);
    }

    console.log("\n=== API Calls Used Per Source ===");
    console.log(`- Yahoo (existing getLivePriceTool + getFundamentalsTool): ${counts.yahooCalls} calls`);
    console.log(`- Finnhub (/quote, /stock/metric, /stock/profile2): ${counts.finnhubCalls} calls`);
    console.log(`- IndianAPI.in (/stock?name=...): ${counts.indianApiCalls} calls (limit: <= 3)`);
}

main()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error("checkSources failed:", err?.message || err);
        process.exit(1);
    });
