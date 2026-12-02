import { ChatGroq } from "@langchain/groq";
import {
    MessagesAnnotation,
    StateGraph,
} from "@langchain/langgraph";
import { ToolNode } from "@langchain/langgraph/prebuilt";
import { tool } from "@langchain/core/tools";
import YahooFinance from "yahoo-finance2";
import { tavily } from "@tavily/core";
import { z } from "zod";
import { redisClient } from "../../redis/index.js";
import "dotenv/config";



if (!process.env.GROQ_API_KEY) {
    throw new Error(
        "Missing GROQ_API_KEY in .env file."
    );
}

if (!process.env.GROQ_MODEL) {
    throw new Error(
        "Missing GROQ_MODEL in .env file."
    );
}

if (!process.env.TAVILY_API_KEY) {
    console.warn(
        "⚠️ TAVILY_API_KEY is missing. News search will be unavailable."
    );
}



const BROWSER_HEADERS = {
    "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept":
        "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": "https://finance.yahoo.com/",
};

const yahooFinance = new YahooFinance({
    suppressNotices: ["yahooSurvey"],
    fetchOptions: {
        headers: BROWSER_HEADERS,
    },
});

const baseModel = new ChatGroq({
    apiKey: process.env.GROQ_API_KEY,
    model: process.env.GROQ_MODEL,
    temperature: 0,
    maxRetries: 1,
});


class RateLimitError extends Error {
    constructor(message) {
        super(message);
        this.name = "RateLimitError";
        this.statusCode = 429;
    }
}



function normalizeTicker(ticker) {
    return String(ticker ?? "")
        .trim()
        .toUpperCase();
}

function isNseTicker(symbol = "") {
    return symbol.toUpperCase().endsWith(".NS");
}

function isBseTicker(symbol = "") {
    return symbol.toUpperCase().endsWith(".BO");
}

function safeNumber(value) {
    if (value && typeof value === "object" && typeof value.raw === "number") {
        return Number.isFinite(value.raw) ? value.raw : null;
    }
    return typeof value === "number" &&
        Number.isFinite(value)
        ? value
        : null;
}

function safeString(value) {
    if (value && typeof value === "object" && typeof value.fmt === "string") {
        return value.fmt.trim() || null;
    }
    return typeof value === "string" &&
        value.trim()
        ? value.trim()
        : null;
}

function stringifyError(error) {
    if (error instanceof Error) {
        return error.message;
    }

    return String(error);
}

function explainModelError(error) {
    const message = stringifyError(error);

    if (
        /429|quota|rate limit|too many requests/i.test(
            message
        )
    ) {
        return [
            "Groq API rate limit or quota was reached.",
            "Wait and retry, or check your Groq account limits.",
            `Original error: ${message}`,
        ].join(" ");
    }

    if (
        /404|model.*not found|does not exist|decommissioned/i.test(
            message
        )
    ) {
        return [
            "The selected Groq model is unavailable.",
            "Check GROQ_MODEL in your .env file.",
            "Use a model currently available to your Groq account.",
            `Original error: ${message}`,
        ].join(" ");
    }

    if (
        /401|403|unauthorized|forbidden|api key/i.test(
            message
        )
    ) {
        return [
            "The Groq API key is invalid or unauthorized.",
            "Check GROQ_API_KEY in your .env file.",
            `Original error: ${message}`,
        ].join(" ");
    }

    return message;
}

function getRetryDelayMs(message) {
    const m = message.match(/try again in (?:(\d+)m)?\s*([\d.]+)s/i);
    if (!m) return 15000;
    const secs = parseInt(m[1] || "0") * 60 + parseFloat(m[2]);
    return Math.min(Math.ceil(secs * 1000) + 500, 70000);
}





let cachedCrumb = null;
let cachedCookie = null;
let crumbExpiresAt = 0;

async function getDirectCrumb() {
    const now = Date.now();
    if (cachedCrumb && cachedCookie && now < crumbExpiresAt) {
        return { cookie: cachedCookie, crumb: cachedCrumb };
    }
    const cookieRes = await fetch("https://fc.yahoo.com", {
        redirect: "manual",
        headers: BROWSER_HEADERS,
    });
    const rawCookie = cookieRes.headers.get("set-cookie") || "";
    const cookie = rawCookie.split(";")[0].trim();
    if (!cookie) throw new Error("Could not obtain session cookie from fc.yahoo.com");

    const crumbRes = await fetch("https://query1.finance.yahoo.com/v1/test/getcrumb", {
        headers: { ...BROWSER_HEADERS, cookie }
    });
    if (!crumbRes.ok) {
        throw new Error(`getcrumb returned HTTP ${crumbRes.status}`);
    }
    const crumb = await crumbRes.text();
    if (!crumb || crumb.includes("<html>") || crumb.includes("Unauthorized")) {
        throw new Error("Invalid crumb received from Yahoo: " + crumb);
    }
    cachedCookie = cookie;
    cachedCrumb = crumb;
    crumbExpiresAt = now + 60 * 60 * 1000;
    return { cookie, crumb };
}

function parseMarketCapString(str) {
    if (!str) return null;
    // Strip commas and leading currency symbols/codes (e.g., $, US$, ₹, Rs., USD, INR)
    const cleaned = String(str)
        .replace(/,/g, "")
        .replace(/^\s*(?:US\$|Rs\.?|INR|USD|EUR|GBP|[$₹€£¥])\s*/i, "")
        .trim();
    const match = cleaned.match(
        /^([0-9]+(?:\.[0-9]+)?)\s*(lakh\s*cr(?:ore)?s?|lcr|cr(?:ore)?s?|trillion|billion|million|thousand|[TBMK])?(?:\s*(?:USD|INR|EUR|GBP|[$₹€£¥])|\b|$)/i
    );
    if (!match) return null;
    const num = parseFloat(match[1]);
    if (!Number.isFinite(num)) return null;
    const unit = (match[2] || "").replace(/\s+/g, " ").trim().toUpperCase();
    if (unit === "T" || unit === "TRILLION" || unit === "LAKH CR" || unit === "LAKH CRORE" || unit === "LAKH CRORES" || unit === "LCR") {
        return Math.round(num * 1e12);
    }
    if (unit === "B" || unit === "BILLION") return Math.round(num * 1e9);
    if (unit === "CR" || unit === "CRORE" || unit === "CRORES") return Math.round(num * 1e7);
    if (unit === "M" || unit === "MILLION") return Math.round(num * 1e6);
    if (unit === "K" || unit === "THOUSAND") return Math.round(num * 1e3);
    return num;
}

const lastKnownMarketCap = new Map();

async function getLastMarketCap(ticker) {
    if (!ticker) return null;
    const keyUpper = ticker.toUpperCase();
    if (lastKnownMarketCap.has(keyUpper)) {
        return lastKnownMarketCap.get(keyUpper);
    }
    try {
        const val = await redisClient.get(`fundamentals:lastMarketCap:${keyUpper}`);
        const num = val ? Number(val) : null;
        if (Number.isFinite(num) && num > 0) {
            lastKnownMarketCap.set(keyUpper, num);
            return num;
        }
    } catch {}
    return null;
}

async function recordLastMarketCap(ticker, marketCap) {
    if (!ticker || !Number.isFinite(marketCap) || marketCap <= 0) return;
    const keyUpper = ticker.toUpperCase();
    lastKnownMarketCap.set(keyUpper, marketCap);
    try {
        await redisClient.set(`fundamentals:lastMarketCap:${keyUpper}`, String(marketCap), { EX: 30 * 24 * 60 * 60 });
    } catch {}
}

async function validateFallbackMarketCap({ ticker, market, currency, price, marketCap }) {
    if (!Number.isFinite(marketCap) || marketCap <= 0 || !Number.isFinite(price) || price <= 0) {
        return marketCap;
    }

    const isUsLargeCap =
        (market !== "INDIAN" && !/\.[A-Z]{1,4}$/i.test(String(ticker || ""))) ||
        String(currency || "").toUpperCase() === "USD";

    if (isUsLargeCap && marketCap < 1e8) {
        console.warn(`[Fundamentals Sanity] Rejected fallback marketCap ${marketCap} for ${ticker}: under 1e8 for US listing (price=${price})`);
        return null;
    }

    const earlier = await getLastMarketCap(ticker);
    if (earlier !== null && earlier > 0) {
        if (marketCap > earlier * 5 || marketCap < earlier / 5) {
            console.warn(`[Fundamentals Sanity] Rejected fallback marketCap ${marketCap} for ${ticker}: differs >5x from earlier value ${earlier}`);
            return null;
        }
    }

    await recordLastMarketCap(ticker, marketCap);
    return marketCap;
}

function parseFinancialNumber(str) {
    if (!str) return null;
    const cleaned = String(str).replace(/,/g, "").trim();
    const match = cleaned.match(/^([+-]?[0-9.]+)\s*([TCBMK%]?)/i);
    if (!match) return null;
    const num = parseFloat(match[1]);
    const unit = (match[2] || "").toUpperCase();
    if (unit === "%") return num / 100;
    if (unit === "T") return num * 1e12;
    if (unit === "B") return num * 1e9;
    if (unit === "M") return num * 1e6;
    if (unit === "K") return num * 1e3;
    return num;
}

function enforceSanityBounds(metrics) {
    if (!metrics) return null;
    const peRatio = safeNumber(metrics.peRatio);
    const forwardPE = safeNumber(metrics.forwardPE);
    const debtToEquity = safeNumber(metrics.debtToEquity);
    const marketCap = safeNumber(metrics.marketCap);
    const profitMargins = safeNumber(metrics.profitMargins);
    const returnOnEquity = safeNumber(metrics.returnOnEquity);
    const revenueGrowth = safeNumber(metrics.revenueGrowth);
    const earningsGrowth = safeNumber(metrics.earningsGrowth);

    return {
        ...metrics,
        peRatio: (peRatio !== null && peRatio >= 0 && peRatio <= 500) ? peRatio : null,
        forwardPE: (forwardPE !== null && forwardPE >= 0 && forwardPE <= 500) ? forwardPE : null,
        debtToEquity, // Yahoo unit preserved (percentage, e.g. 9.83 for 0.0983)
        marketCap: (marketCap !== null && marketCap > 0) ? marketCap : null,
        profitMargins: (profitMargins !== null && profitMargins >= -1 && profitMargins <= 5) ? profitMargins : null,
        returnOnEquity: (returnOnEquity !== null && returnOnEquity >= -1 && returnOnEquity <= 5) ? returnOnEquity : null,
        revenueGrowth: (revenueGrowth !== null && revenueGrowth >= -1 && revenueGrowth <= 5) ? revenueGrowth : null,
        earningsGrowth: (earningsGrowth !== null && earningsGrowth >= -1 && earningsGrowth <= 5) ? earningsGrowth : null,
    };
}

function extractGoogleFinanceStats(html) {
    const stats = new Map();
    const pairRegexes = [
        /<div[^>]*class="[^"]*SwQK7[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<div[^>]*class="[^"]*dO6ijd[^"]*"[^>]*>([\s\S]*?)<\/div>/gi,
        /<div[^>]*class="[^"]*mfs7Fc[^"]*"[^>]*>([\s\S]*?)<\/div>[\s\S]{0,120}?<div[^>]*class="[^"]*P6K39c[^"]*"[^>]*>([\s\S]*?)<\/div>/gi,
    ];
    for (const regex of pairRegexes) {
        for (const m of html.matchAll(regex)) {
            const label = m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
            const value = m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
            if (label && value && !stats.has(label)) {
                stats.set(label, value);
            }
        }
    }
    return stats;
}

async function fetchGoogleFinanceFundamentals(ticker, market) {
    const cleanTicker = ticker.replace(/\.(NS|BO)$/i, "").trim();
    const cacheKey = `fundamentals:fallback:v2:${ticker.toUpperCase()}`;

    // Redis cache lookup (6 hours TTL)
    try {
        const cached = await redisClient.get(cacheKey);
        if (cached) {
            const parsed = JSON.parse(cached);
            console.log(`[Fundamentals Fallback] Cache hit for ${ticker}`);
            return enforceSanityBounds(parsed);
        }
    } catch (cacheErr) {
        console.warn(`[Fundamentals Fallback] Redis read error for ${ticker}:`, cacheErr.message);
    }

    try {
        const exch = market === "INDIAN" ? (ticker.endsWith(".BO") ? "BOM" : "NSE") : "";
        const urls = [];
        if (exch) {
            urls.push(`https://www.google.com/finance/quote/${cleanTicker}:${exch}`);
        } else {
            urls.push(`https://www.google.com/finance/quote/${cleanTicker}:NYSE`);
            urls.push(`https://www.google.com/finance/quote/${cleanTicker}:NASDAQ`);
            urls.push(`https://www.google.com/finance/quote/${cleanTicker}`);
        }

        let peRatio = null;
        let marketCap = null;
        let profitMargins = null;
        let revenueGrowth = null;
        let earningsGrowth = null;
        let returnOnEquity = null;
        let debtToEquity = null;

        for (const url of urls) {
            try {
                // 5-second timeout per request
                const res = await fetch(url, {
                    headers: BROWSER_HEADERS,
                    signal: AbortSignal.timeout(5000),
                });
                if (!res.ok) continue;
                const html = await res.text();
                if (html.includes("did not match any documents") || html.length < 5000) continue;

                const statsMap = extractGoogleFinanceStats(html);
                const rawPeText = statsMap.get("p/e ratio") ?? null;
                const rawMcapText =
                    statsMap.get("mkt. cap") ??
                    statsMap.get("mkt cap") ??
                    statsMap.get("market cap") ??
                    statsMap.get("market capitalization") ??
                    null;

                if (rawPeText && peRatio === null) {
                    const parsedPE = parseFloat(rawPeText.replace(/,/g, ""));
                    if (Number.isFinite(parsedPE)) {
                        peRatio = parsedPE;
                        console.log(`[Fundamentals Fallback] ${ticker} peRatio: ${peRatio} (derived from Google Finance "${rawPeText}")`);
                    }
                }

                if (rawMcapText && marketCap === null) {
                    const parsedMcap = parseMarketCapString(rawMcapText);
                    if (Number.isFinite(parsedMcap)) {
                        marketCap = parsedMcap;
                        console.log(`[Fundamentals Fallback] ${ticker} marketCap: ${marketCap} (raw="${rawMcapText}" from Google Finance)`);
                    }
                }

                const trMatches = [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)];
                for (const m of trMatches) {
                    const row = m[1];
                    if (row.includes("Net profit margin") && profitMargins === null) {
                        const vals = [...row.matchAll(/<div class="CNzF7d">([^<]+)<\/div>/g)].map(x => x[1].trim());
                        if (vals.length > 0) {
                            const latestVal = parseFinancialNumber(vals[vals.length - 1]);
                            if (latestVal !== null) {
                                profitMargins = latestVal;
                                console.log(`[Fundamentals Fallback] ${ticker} profitMargins: ${profitMargins} (derived from Google Finance Net profit margin row)`);
                            }
                        }
                    }
                }

                if (peRatio !== null || marketCap !== null || profitMargins !== null) {
                    break;
                }
            } catch (urlErr) {
                console.warn(`[Fundamentals Fallback] Google Finance fetch timeout/error for ${url}:`, urlErr.message);
                continue;
            }
        }

        // For Indian stocks, derive ROE, Debt-to-Equity, and Annual YoY Growth from Screener
        if (market === "INDIAN") {
            try {
                // 5-second timeout per request
                const scRes = await fetch(`https://www.screener.in/company/${cleanTicker}/consolidated/`, {
                    headers: BROWSER_HEADERS,
                    signal: AbortSignal.timeout(5000),
                });
                const scHtml = scRes.ok ? await scRes.text() : "";
                if (scHtml) {
                    const roeMatch = scHtml.match(/ROE[\s\S]*?<span class="number">([^<]+)<\/span>/i);
                    if (roeMatch) {
                        const val = parseFloat(roeMatch[1].replace(/,/g, ""));
                        if (Number.isFinite(val)) {
                            returnOnEquity = Number((val / 100).toFixed(4));
                            console.log(`[Fundamentals Fallback] ${ticker} returnOnEquity: ${returnOnEquity} (derived from Screener ROE ${val}%)`);
                        }
                    }

                    const scMcap = scHtml.match(/Market Cap[\s\S]*?<span class="number">([^<]+)<\/span>\s*([A-Za-z.\s]{0,15})/i);
                    if (scMcap) {
                        const rawVal = scMcap[1].trim();
                        const unitHint = (scMcap[2] || "").replace(/<[^>]+>/g, "").trim();
                        const parsedScMcap = parseMarketCapString(`${rawVal} ${unitHint || "Cr"}`);
                        if (Number.isFinite(parsedScMcap)) {
                            marketCap = parsedScMcap;
                            console.log(`[Fundamentals Fallback] ${ticker} marketCap: ${marketCap} (raw="${rawVal} ${unitHint || "Cr"}" from Screener)`);
                        }
                    }

                    // debtToEquity is set to null in fallback (borrowings divided by reserves is not Yahoo's definition)
                    debtToEquity = null;

                    // Growth: only fill revenueGrowth/earningsGrowth if both periods are the same period type (YoY)
                    const plSection = scHtml.match(/<section id="profit-loss"[\s\S]*?<\/section>/i);
                    if (plSection) {
                        const rows = [...plSection[0].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)];
                        for (const r of rows) {
                            const text = r[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
                            const parts = text.split(" ").map(p => p.replace(/,/g, "")).filter(p => /^-?\d+(\.\d+)?$/.test(p)).map(Number);
                            if (text.startsWith("Sales") && parts.length >= 2 && revenueGrowth === null) {
                                const prev = parts[parts.length - 2];
                                const curr = parts[parts.length - 1];
                                if (prev > 0) {
                                    revenueGrowth = Number(((curr - prev) / prev).toFixed(4));
                                    console.log(`[Fundamentals Fallback] ${ticker} revenueGrowth: ${revenueGrowth} (derived from Screener Annual P&L: (${curr} - ${prev}) / ${prev} YoY)`);
                                }
                            }
                            if (text.startsWith("Net Profit") && parts.length >= 2 && earningsGrowth === null) {
                                const prev = parts[parts.length - 2];
                                const curr = parts[parts.length - 1];
                                if (Math.abs(prev) > 0) {
                                    earningsGrowth = Number(((curr - prev) / Math.abs(prev)).toFixed(4));
                                    console.log(`[Fundamentals Fallback] ${ticker} earningsGrowth: ${earningsGrowth} (derived from Screener Annual P&L: (${curr} - ${prev}) / ${prev} YoY)`);
                                }
                            }
                        }
                    }
                }
            } catch (scErr) {
                console.warn(`[Fundamentals Fallback] Screener fetch timeout/error for ${cleanTicker}:`, scErr.message);
            }
        }

        if (revenueGrowth === null) {
            console.log(`[Fundamentals Fallback] ${ticker} revenueGrowth: null (no verified matching YoY period)`);
        }
        if (earningsGrowth === null) {
            console.log(`[Fundamentals Fallback] ${ticker} earningsGrowth: null (no verified matching YoY period)`);
        }

        const rawFallback = {
            peRatio,
            marketCap,
            profitMargins,
            revenueGrowth,
            earningsGrowth,
            returnOnEquity,
            debtToEquity,
            source: "Google Finance / Screener (fallback)",
        };

        const result = enforceSanityBounds(rawFallback);

        // Cache fallback results in Redis for 6 hours per ticker
        if (result && Object.values(result).some(v => v !== null)) {
            try {
                await redisClient.set(cacheKey, JSON.stringify(result), { EX: 6 * 60 * 60 });
                console.log(`[Fundamentals Fallback] Cached results in Redis for ${ticker} (TTL 6h)`);
            } catch (cacheErr) {
                console.warn(`[Fundamentals Fallback] Redis write error for ${ticker}:`, cacheErr.message);
            }
        }

        return result;
    } catch (err) {
        console.warn(`[Google Finance Fallback] Failed for ${ticker}:`, err?.message);
    }
    return null;
}

async function resolveTicker(ticker, market) {
    const rawTicker = normalizeTicker(ticker);

    if (!rawTicker) {
        throw new Error(
            "Ticker/company name cannot be empty."
        );
    }


    if (
        market === "INDIAN" &&
        (
            isNseTicker(rawTicker) ||
            isBseTicker(rawTicker)
        )
    ) {
        return rawTicker;
    }

    const searchQueries =
        market === "INDIAN"
            ? [
                rawTicker,
                `${rawTicker}.NS`,
                `${rawTicker}.BO`,
            ]
            : [rawTicker];

    for (const query of searchQueries) {
        try {
            let quotes = [];
            try {
                const result = await yahooFinance.search(
                    query,
                    {
                        quotesCount: 10,
                        newsCount: 0,
                    }
                );
                quotes = Array.isArray(result?.quotes) ? result.quotes : [];
            } catch (searchErr) {
                try {
                    const fallbackRes = await fetch(
                        `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(query)}&quotesCount=10&newsCount=0`,
                        { headers: BROWSER_HEADERS }
                    );
                    const fallbackData = await fallbackRes.json();
                    quotes = Array.isArray(fallbackData?.quotes) ? fallbackData.quotes : [];
                } catch (e) {}
            }

            if (quotes.length === 0) {
                continue;
            }





            if (market === "INDIAN") {

                const exactNse = quotes.find((quote) => {
                    const symbol =
                        quote?.symbol?.toUpperCase();

                    return symbol === `${rawTicker}.NS`;
                });

                if (exactNse?.symbol) {
                    return exactNse.symbol;
                }

                const nseEquity = quotes.find(
                    (quote) => {
                        const symbol =
                            quote?.symbol || "";

                        return (
                            symbol.endsWith(".NS") &&
                            quote?.quoteType === "EQUITY"
                        );
                    }
                );

                if (nseEquity?.symbol) {
                    return nseEquity.symbol;
                }

       
                const anyNse = quotes.find(
                    (quote) =>
                        quote?.symbol?.endsWith(".NS")
                );

                if (anyNse?.symbol) {
                    return anyNse.symbol;
                }

   
                const bseEquity = quotes.find(
                    (quote) => {
                        const symbol =
                            quote?.symbol || "";

                        return (
                            symbol.endsWith(".BO") &&
                            quote?.quoteType === "EQUITY"
                        );
                    }
                );

                if (bseEquity?.symbol) {
                    return bseEquity.symbol;
                }

         
                const anyBse = quotes.find(
                    (quote) =>
                        quote?.symbol?.endsWith(".BO")
                );

                if (anyBse?.symbol) {
                    return anyBse.symbol;
                }
            }


        


            if (market === "GLOBAL") {
                const equityResult = quotes.find(
                    (quote) =>
                        quote?.quoteType === "EQUITY"
                );

                if (equityResult?.symbol) {
                    return equityResult.symbol;
                }

                const firstValid = quotes.find(
                    (quote) =>
                        typeof quote?.symbol === "string" &&
                        quote.symbol.trim()
                );

                if (firstValid?.symbol) {
                    return firstValid.symbol;
                }
            }
        } catch (error) {
            console.warn(
                `⚠️ Ticker search failed for "${query}":`,
                stringifyError(error)
            );
        }
    }

    if (
        market === "INDIAN" &&
        /^[A-Z0-9&-]+$/.test(rawTicker)
    ) {
        return `${rawTicker}.NS`;
    }

    return rawTicker;
}



const getLivePriceTool = tool(
    async ({ ticker, market }) => {
        try {
            const resolvedTicker =
                await resolveTicker(
                    ticker,
                    market
                );

            console.log(
                `\n📈 [Price Tool] Fetching: ${resolvedTicker}`
            );

            let data = null;
            try {
                data = await yahooFinance.quote(
                    resolvedTicker
                );
            } catch (quoteErr) {
                console.warn(`[Price Tool] yahooFinance.quote failed for ${resolvedTicker}, falling back to chart API:`, quoteErr?.message);
            }

            // Direct chart API fallback (does not require cookie/crumb, never blocked on cloud)
            if (!data || safeNumber(data?.regularMarketPrice) === null) {
                try {
                    const chartRes = await fetch(
                        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(resolvedTicker)}?interval=1d&range=1d`,
                        { headers: BROWSER_HEADERS }
                    );
                    const chartData = await chartRes.json();
                    const meta = chartData?.chart?.result?.[0]?.meta;
                    if (meta && safeNumber(meta?.regularMarketPrice) !== null) {
                        data = {
                            regularMarketPrice: meta.regularMarketPrice,
                            currency: meta.currency,
                            longName: meta.longName,
                            shortName: meta.shortName,
                            fullExchangeName: meta.fullExchangeName,
                            exchange: meta.exchangeName,
                            regularMarketPreviousClose: meta.chartPreviousClose,
                            regularMarketDayHigh: meta.regularMarketDayHigh,
                            regularMarketDayLow: meta.regularMarketDayLow,
                            regularMarketTime: meta.regularMarketTime,
                        };
                    }
                } catch (chartErr) {
                    console.error(`[Price Tool] Chart fallback also failed for ${resolvedTicker}:`, chartErr?.message);
                }
            }

            const price = safeNumber(
                data?.regularMarketPrice
            );

            if (price === null) {
                return JSON.stringify({
                    status: "DATA_UNAVAILABLE",
                    requestedTicker: ticker,
                    resolvedTicker,
                    market,
                    price: null,
                    currency: safeString(
                        data?.currency
                    ),
                    companyName:
                        safeString(data?.longName) ??
                        safeString(data?.shortName),
                    reason:
                        "Yahoo Finance returned no regular market price.",
                    source: "Yahoo Finance",
                });
            }

            return JSON.stringify({
                status: "SUCCESS",
                requestedTicker: ticker,
                resolvedTicker,
                market,

                companyName:
                    safeString(data?.longName) ??
                    safeString(data?.shortName),

                price,

                currency: safeString(
                    data?.currency
                ),

                exchange:
                    safeString(
                        data?.fullExchangeName
                    ) ??
                    safeString(data?.exchange),

                marketState: safeString(
                    data?.marketState
                ),

                previousClose: safeNumber(
                    data?.regularMarketPreviousClose
                ),

                dayHigh: safeNumber(
                    data?.regularMarketDayHigh
                ),

                dayLow: safeNumber(
                    data?.regularMarketDayLow
                ),

                marketTime:
                    data?.regularMarketTime ?? null,

                source: "Yahoo Finance",
            });
        } catch (error) {
            return JSON.stringify({
                status: "ERROR",
                requestedTicker: ticker,
                market,
                price: null,
                currency: null,
                reason: stringifyError(error),
                source: "Yahoo Finance",
            });
        }
    },
    {
        name: "get_live_market_price",

        description:
            "Fetch current market price and quote metadata for an Indian or global stock. Accepts a ticker symbol or company name.",

        schema: z.object({
            ticker: z
                .string()
                .min(1)
                .describe(
                    "Ticker symbol or company name, for example TCS, Infosys, AAPL, Apple"
                ),

            market: z
                .enum(["INDIAN", "GLOBAL"])
                .describe(
                    "Use INDIAN for NSE/BSE companies and GLOBAL for non-Indian companies"
                ),
        }),
    }
);





const getFundamentalsTool = tool(
    async ({ ticker, market }) => {
        try {
            const resolvedTicker =
                await resolveTicker(
                    ticker,
                    market
                );

            console.log(
                `\n📊 [Fundamentals Tool] Fetching: ${resolvedTicker}`
            );

            let summary = null;
            try {
                summary = await yahooFinance.quoteSummary(
                    resolvedTicker,
                    {
                        modules: [
                            "price",
                            "summaryDetail",
                            "defaultKeyStatistics",
                            "financialData",
                            "assetProfile",
                        ],
                    }
                );
            } catch (summaryErr) {
                console.warn(`[Fundamentals Tool] yahooFinance.quoteSummary failed for ${resolvedTicker}, attempting direct crumb fallback:`, summaryErr?.message);
            }

            // Direct crumb fallback if yahooFinance.quoteSummary failed
            if (!summary) {
                try {
                    const { cookie, crumb } = await getDirectCrumb();
                    const url = `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(resolvedTicker)}?crumb=${encodeURIComponent(crumb)}&modules=price,summaryDetail,defaultKeyStatistics,financialData,assetProfile`;
                    const dataRes = await fetch(url, {
                        headers: { ...BROWSER_HEADERS, cookie }
                    });
                    if (dataRes.status === 401) {
                        cachedCrumb = null;
                        cachedCookie = null;
                        crumbExpiresAt = 0;
                    }
                    const rawJson = await dataRes.json();
                    summary = rawJson?.quoteSummary?.result?.[0] ?? null;
                } catch (fallbackErr) {
                    console.error(`[Fundamentals Tool] Direct crumb fallback failed for ${resolvedTicker}:`, fallbackErr?.message);
                }
            }

            // Google Finance fallback if Yahoo returned no summary on cloud deployment
            let gfData = null;
            if (!summary) {
                try {
                    gfData = await fetchGoogleFinanceFundamentals(resolvedTicker, market);
                    if (gfData) {
                        console.log(`[Fundamentals Tool] Retrieved fundamentals from Google Finance for ${resolvedTicker}:`, gfData);
                    }
                } catch (gfErr) {
                    console.warn(`[Fundamentals Tool] Google Finance fallback failed for ${resolvedTicker}:`, gfErr?.message);
                }
            }

            const priceData =
                summary?.price ?? {};

            const summaryDetail =
                summary?.summaryDetail ?? {};

            const keyStats =
                summary?.defaultKeyStatistics ?? {};

            const financialData =
                summary?.financialData ?? {};

            const assetProfile =
                summary?.assetProfile ?? {};





            const peRatio =
                safeNumber(
                    summaryDetail?.trailingPE
                ) ??
                safeNumber(
                    keyStats?.trailingPE
                ) ??
                gfData?.peRatio ??
                null;

            const forwardPE =
                safeNumber(
                    summaryDetail?.forwardPE
                ) ??
                safeNumber(
                    keyStats?.forwardPE
                );

            const debtToEquity =
                safeNumber(
                    financialData?.debtToEquity
                ) ??
                gfData?.debtToEquity ??
                null;

            const marketCap =
                safeNumber(
                    priceData?.marketCap
                ) ??
                safeNumber(
                    summaryDetail?.marketCap
                ) ??
                gfData?.marketCap ??
                null;

            const profitMargins =
                safeNumber(
                    keyStats?.profitMargins
                ) ??
                safeNumber(
                    financialData?.profitMargins
                ) ??
                gfData?.profitMargins ??
                null;

            const returnOnEquity =
                safeNumber(
                    financialData?.returnOnEquity
                ) ??
                gfData?.returnOnEquity ??
                null;

            const revenueGrowth =
                safeNumber(
                    financialData?.revenueGrowth
                ) ??
                gfData?.revenueGrowth ??
                null;

            const earningsGrowth =
                safeNumber(
                    financialData?.earningsGrowth
                ) ??
                gfData?.earningsGrowth ??
                null;

            const currentRatio =
                safeNumber(
                    financialData?.currentRatio
                );

            const totalDebt =
                safeNumber(
                    financialData?.totalDebt
                );

            const totalCash =
                safeNumber(
                    financialData?.totalCash
                );

            const freeCashflow =
                safeNumber(
                    financialData?.freeCashflow
                );

            // Determine provenance: check if ANY metric value was populated from the fallback
            const isFallbackUsed = Boolean(
                (!summary && gfData) ||
                (gfData && (
                    (safeNumber(summaryDetail?.trailingPE) === null && safeNumber(keyStats?.trailingPE) === null && gfData?.peRatio !== null) ||
                    (safeNumber(priceData?.marketCap) === null && safeNumber(summaryDetail?.marketCap) === null && gfData?.marketCap !== null) ||
                    (safeNumber(keyStats?.profitMargins) === null && safeNumber(financialData?.profitMargins) === null && gfData?.profitMargins !== null) ||
                    (safeNumber(financialData?.returnOnEquity) === null && gfData?.returnOnEquity !== null) ||
                    (safeNumber(financialData?.revenueGrowth) === null && gfData?.revenueGrowth !== null) ||
                    (safeNumber(financialData?.earningsGrowth) === null && gfData?.earningsGrowth !== null) ||
                    (safeNumber(financialData?.debtToEquity) === null && gfData?.debtToEquity !== null)
                ))
            );

            const fundamentalsSource = isFallbackUsed
                ? "Google Finance / Screener (fallback)"
                : "Yahoo Finance";

            // Growth basis: "annual FY YoY" when growth comes from fallback, "latest quarter YoY" when from Yahoo
            const isGrowthFromFallback = Boolean(
                (!summary && (gfData?.revenueGrowth !== null || gfData?.earningsGrowth !== null)) ||
                (gfData && (
                    (safeNumber(financialData?.revenueGrowth) === null && gfData?.revenueGrowth !== null) ||
                    (safeNumber(financialData?.earningsGrowth) === null && gfData?.earningsGrowth !== null)
                ))
            );

            const growthBasis = isGrowthFromFallback
                ? "annual FY YoY"
                : "latest quarter YoY";

            // Enforce sanity bounds on final combined metrics
            const sanitizedMetrics = enforceSanityBounds({
                peRatio,
                forwardPE,
                debtToEquity,
                marketCap,
                profitMargins,
                returnOnEquity,
                revenueGrowth,
                earningsGrowth,
                currentRatio,
                totalDebt,
                totalCash,
                freeCashflow,
            });

            if (sanitizedMetrics.marketCap !== null) {
                const isMcapFromFallback = Boolean(
                    (!summary && gfData?.marketCap !== null) ||
                    (safeNumber(priceData?.marketCap) === null && safeNumber(summaryDetail?.marketCap) === null && gfData?.marketCap !== null)
                );
                if (!isMcapFromFallback) {
                    await recordLastMarketCap(resolvedTicker, sanitizedMetrics.marketCap);
                } else {
                    const earlier = await getLastMarketCap(resolvedTicker);
                    if (earlier !== null && earlier > 0 && (sanitizedMetrics.marketCap > earlier * 5 || sanitizedMetrics.marketCap < earlier / 5)) {
                        console.warn(`[Fundamentals Sanity] Rejected fallback marketCap ${sanitizedMetrics.marketCap} for ${resolvedTicker}: differs >5x from earlier value ${earlier}`);
                        sanitizedMetrics.marketCap = null;
                    }
                }
            }

            const hasAnyFundamental =
                sanitizedMetrics.peRatio !== null ||
                sanitizedMetrics.forwardPE !== null ||
                sanitizedMetrics.debtToEquity !== null ||
                sanitizedMetrics.marketCap !== null ||
                sanitizedMetrics.profitMargins !== null ||
                sanitizedMetrics.returnOnEquity !== null ||
                sanitizedMetrics.revenueGrowth !== null ||
                sanitizedMetrics.earningsGrowth !== null;

            return JSON.stringify({
                status: hasAnyFundamental
                    ? "SUCCESS"
                    : "PARTIAL_DATA",

                requestedTicker: ticker,
                resolvedTicker,
                market,

                companyName:
                    safeString(
                        priceData?.longName
                    ) ??
                    safeString(
                        priceData?.shortName
                    ) ?? null,

                currency: safeString(
                    priceData?.currency
                ) ?? (market === "INDIAN" ? "INR" : "USD"),

                metrics: sanitizedMetrics,

                companyProfile: {
                    sector: safeString(
                        assetProfile?.sector
                    ),

                    industry: safeString(
                        assetProfile?.industry
                    ),

                    country: safeString(
                        assetProfile?.country
                    ),

                    businessSummary: safeString(
                        assetProfile?.longBusinessSummary
                    )?.slice(0, 300) ?? null,
                },

                growthBasis,
                fundamentalsSource,
                source: fundamentalsSource,

                note:
                    "Null values mean the source did not provide that metric. No values were fabricated.",
            });
        } catch (error) {
            return JSON.stringify({
                status: "ERROR",
                requestedTicker: ticker,
                market,

                metrics: {
                    peRatio: null,
                    forwardPE: null,
                    debtToEquity: null,
                    marketCap: null,
                    profitMargins: null,
                    returnOnEquity: null,
                    revenueGrowth: null,
                    earningsGrowth: null,
                    currentRatio: null,
                    totalDebt: null,
                    totalCash: null,
                    freeCashflow: null,
                },

                reason: stringifyError(error),
                source: "Yahoo Finance",
            });
        }
    },
    {
        name: "get_financial_fundamentals",

        description:
            "Fetch verified company fundamentals including P/E ratio, debt-to-equity, growth, profitability, cash flow, sector, industry, and business profile. Never fabricates missing metrics.",

        schema: z.object({
            ticker: z
                .string()
                .min(1)
                .describe(
                    "Ticker symbol or company name"
                ),

            market: z.enum([
                "INDIAN",
                "GLOBAL",
            ]),
        }),
    }
);





const getWebNewsTool = tool(
    async ({ query }) => {
        if (!process.env.TAVILY_API_KEY) {
            return JSON.stringify({
                status: "ERROR",
                query,
                results: [],
                reason:
                    "TAVILY_API_KEY is not configured.",
                source: "Tavily",
            });
        }

        try {
            console.log(
                `\n📰 [News Tool] Searching: ${query}`
            );

            const tvly = tavily({
                apiKey:
                    process.env.TAVILY_API_KEY,
            });

            const news = await tvly.search(
                query,
                {
                    topic: "news",
                    maxResults: 5,
                    searchDepth: "basic",
                }
            );

            const results = Array.isArray(
                news?.results
            )
                ? news.results
                    .map((item) => ({
                        title: safeString(
                            item?.title
                        ),

                        url: safeString(
                            item?.url
                        ),

                        content: safeString(
                            item?.content
                        )?.slice(0, 300) ?? null,

                        publishedDate:
                            safeString(
                                item?.publishedDate
                            ) ??
                            safeString(
                                item?.published_date
                            ),

                        score: safeNumber(
                            item?.score
                        ),
                    }))
                    .filter(
                        (item) =>
                            item.title ||
                            item.url ||
                            item.content
                    )
                : [];

            if (results.length === 0) {
                return JSON.stringify({
                    status: "NO_RESULTS",
                    query,
                    results: [],
                    source: "Tavily",
                });
            }

            return JSON.stringify({
                status: "SUCCESS",
                query,
                resultCount: results.length,
                results,
                source: "Tavily",
            });
        } catch (error) {
            return JSON.stringify({
                status: "ERROR",
                query,
                results: [],
                reason: stringifyError(error),
                source: "Tavily",
            });
        }
    },
    {
        name: "search_market_news",

        description:
            "Search current web news for company earnings, corporate events, regulatory developments, business catalysts, and investment risks.",

        schema: z.object({
            query: z
                .string()
                .min(1)
                .describe(
                    "Detailed current market-news search query"
                ),
        }),
    }
);





const tools = [
    getLivePriceTool,
    getFundamentalsTool,
    getWebNewsTool,
];

const toolNode = new ToolNode(tools);




const InvestmentReportSchema = z.object({
    metadata: z.object({
        ticker: z.string(),

        companyName: z.string(),

        marketType: z.enum([
            "INDIAN",
            "GLOBAL",
            "PRIVATE",
        ]),

        companySummary: z.string(),
    }),

    verdict: z.object({
        decision: z.enum([
            "INVEST",
            "PASS",
        ]),

        confidenceScore: z
            .number()
            .min(0)
            .max(100),
    }),

    financialMetrics: z.object({
        price: z
            .number()
            .nullable(),

        currency: z
            .string()
            .nullable(),

        peRatio: z
            .number()
            .nullable(),

        debtToEquity: z
            .number()
            .nullable(),

        marketCap: z
            .number()
            .nullable(),

        profitMargins: z
            .number()
            .nullable(),

        returnOnEquity: z
            .number()
            .nullable(),

        revenueGrowth: z
            .number()
            .nullable(),

        earningsGrowth: z
            .number()
            .nullable(),
    }),

    keyCatalysts: z.array(
        z.string()
    ),

    investmentRisks: z.array(
        z.string()
    ),

    recentNews: z.array(
        z.object({
            headline: z.string(),

            summary: z.string(),

            url: z
                .string()
                .nullable(),
        })
    ),

    dataQuality: z.object({
        priceAvailable: z.boolean(),

        fundamentalsAvailable:
            z.boolean(),

        newsAvailable: z.boolean(),

        limitations: z.array(
            z.string()
        ),
    }),




    decisionAnalysis: z.object({
        valuationAssessment: z.string().default(""),

        financialHealthAssessment:
            z.string().default(""),

        growthAssessment: z.string().default(""),

        newsSentimentAssessment:
            z.string().default(""),

        riskAssessment: z.string().default(""),

        finalDecisionReason: z.string().default(""),

        evidenceUsed: z.array(
            z.object({
                claim: z.string(),

                evidence: z.string(),

                source: z.string(),
            })
        ).optional().default([]),
    }),

    rationale: z.string(),

    disclaimer: z.string(),
});




async function callModel(state) {
    console.log(`\n🤖 [AI Agent] Invoking LLM with ${state.messages.length} messages in context...`);

    const systemPrompt = {
        role: "system",

        content: `
You are a senior investment research analyst operating a tool-driven research workflow.

Your job is to research the company requested by the user before producing conclusions.

MANDATORY RESEARCH PROCESS:

1. Determine whether the company is INDIAN or GLOBAL.
2. Correct obvious company-name or ticker spelling mistakes.
3. CRITICAL – PRIVATE COMPANY CHECK (do this before calling any financial tools):
   - Reason about whether the requested company is PUBLICLY LISTED on a stock exchange.
   - Well-known PRIVATE companies (no public ticker) include:
     SpaceX, OpenAI, Anthropic, Stripe, Databricks, Epic Games, IKEA, Cargill, Koch Industries,
     Bosch, Rolex, Mars, and other large firms known to be privately held.
   - If the company is PRIVATE / NOT publicly traded:
     a. Do NOT call get_live_market_price or get_financial_fundamentals.
     b. DO call search_market_news to gather news about the company.
     c. All financial metrics (price, peRatio, debtToEquity, marketCap, etc.) must be null.
     d. companySummary must state: "[Company name] is a privately held company. No public financial data is available."
     e. Set confidenceScore to 5–20 (financial assessment is impossible without public data).
     f. Set decision to PASS.
     g. Skip to structuring the report after news search.
   - If the company IS publicly traded, continue to step 4.
4. TICKER VERIFICATION: When you call a financial tool and receive results, check that the
   returned company name actually matches the company the user asked for.
   - If the tool returns data for a DIFFERENT company (e.g., user asked for SpaceX but tool
     returned Virgin Galactic with ticker SPCE), that data is INVALID – discard it entirely.
   - Set the metrics from that mismatched tool call to null.
   - Record the mismatch in your reasoning so it can be flagged in the report.
5. Call get_live_market_price for current pricing (public companies with verified ticker only).
6. Call get_financial_fundamentals for company fundamentals (public companies with verified ticker only).
7. Call search_market_news for recent news, earnings, catalysts, and risks.
8. After tool results are available, inspect them carefully.
9. If a tool failed, do not invent missing data.
10. Never fabricate:
   - stock prices
   - P/E ratios
   - debt-to-equity values
   - financial metrics
   - news
   - URLs
11. Treat null values as unavailable.
12. For Indian companies always use market="INDIAN".
13. For non-Indian companies use market="GLOBAL".
14. Base the final assessment only on retrieved evidence.
15. If data quality is weak, lower confidence.
16. When evaluating evidence, distinguish:
   - valuation
   - financial health
   - growth
   - recent news
   - material risks
17. Keep conclusions traceable to retrieved tool outputs.
18. Do not create unsupported claims.

IMPORTANT:

You have not completed research until you have attempted all applicable steps:
- Private company check (always)
- live price (public + verified ticker only)
- fundamentals (public + verified ticker only)
- recent news (always)

After all necessary tool calls and results are available, stop calling tools.
`,
    };

    const llmWithTools =
        baseModel.bindTools(tools);

    const response =
        await llmWithTools.invoke([
            systemPrompt,
            ...state.messages,
        ]);

    if (response?.tool_calls?.length > 0) {
        console.log(`🔧 [AI Agent] LLM dispatched ${response.tool_calls.length} tool call(s):`, 
            response.tool_calls.map(tc => `${tc.name}(${JSON.stringify(tc.args)})`).join(", ")
        );
    } else {
        console.log(`🤖 [AI Agent] LLM completed research cycle. No more tool calls.`);
    }

    return {
        messages: [response],
    };
}



async function structureReportNode(state) {
    console.log(`\n📝 [Report Structurer] Transforming agent findings into InvestmentReportSchema...`);
    const structuredLLM =
        baseModel.withStructuredOutput(
            InvestmentReportSchema
        );

    const formattingInstruction = {
        role: "system",

        content: `
Create the final investment research report from the conversation and tool results.

STRICT DATA RULES:

1. Use only values explicitly returned by tools.

2. Never invent a missing number.

3. If price is unavailable:
   - set price to null.

4. If P/E is unavailable:
   - set peRatio to null.

5. If debt-to-equity is unavailable:
   - set debtToEquity to null.

6. Apply the same null rule to every unavailable financial metric.

7. Never invent:
   - news headlines
   - news summaries
   - URLs
   - financial metrics
   - company facts

8. If news is unavailable:
   - use an empty recentNews array.

PRIVATE COMPANY RULES:

P1. If the requested company is privately held and not publicly traded:
   - Set ALL financial metrics to null: price, peRatio, debtToEquity, marketCap,
     profitMargins, returnOnEquity, revenueGrowth, earningsGrowth.
   - Set ticker to "PRIVATE" in metadata.
   - companySummary must contain: "[Company] is a privately held company. No public financial data is available."
   - Add "Company is privately held — no public financial data available." to dataQuality.limitations.
   - Set priceAvailable to false, fundamentalsAvailable to false.
   - Set confidenceScore between 5 and 20.
   - Set decision to "PASS".

TICKER MISMATCH RULES:

M1. If the conversation shows the agent detected a ticker mismatch (tool returned a different company):
   - Discard those financial metrics — set all of them to null.
   - Add "Ticker mismatch: financial tool returned data for a different company. Metrics discarded."
     to dataQuality.limitations.
   - Set priceAvailable and fundamentalsAvailable to false.
   - Set confidenceScore no higher than 20.
   - Set decision to "PASS".

9. Include:
   - tool failures
   - unavailable metrics
   - missing evidence
   inside dataQuality.limitations.

10. confidenceScore must be between 0 and 100.

11. Lower confidence when important data is unavailable.

12. INVEST means the retrieved evidence supports a favorable investment view.

13. PASS means:
   - evidence is insufficient, OR
   - material risks dominate, OR
   - valuation appears unattractive based on retrieved data, OR
   - data quality is too weak.

14. Do not claim certainty about future returns.

15. The disclaimer must clearly state that this is informational research and not personalized financial advice.

DECISION ANALYSIS RULES:

16. Fill decisionAnalysis with concise evidence-linked explanations.

17. valuationAssessment:
   - explain what retrieved valuation metrics imply
   - use P/E or other retrieved valuation evidence
   - if valuation data is missing, explicitly state that valuation cannot be fully assessed

18. financialHealthAssessment:
   - explain retrieved leverage evidence
   - explain profitability evidence
   - explain liquidity evidence when available
   - explain cash-flow evidence when available
   - do not infer unavailable values

19. growthAssessment:
   - explain retrieved revenue growth
   - explain retrieved earnings growth
   - if either is unavailable, state that limitation

20. newsSentimentAssessment:
   - summarize the direction of retrieved recent news
   - explain whether retrieved developments appear positive, negative, mixed, or inconclusive
   - do not invent events
   - do not invent sentiment unsupported by the retrieved article content

21. riskAssessment:
   - explain the most material risks supported by:
     - retrieved metrics
     - retrieved company information
     - retrieved recent news

22. finalDecisionReason:
   - explicitly explain why the final decision is INVEST or PASS
   - connect the strongest positive evidence
   - connect the strongest negative evidence
   - explain why one side outweighs the other
   - explain how missing data affected confidence

23. evidenceUsed:
   - include only claims traceable to tool outputs
   - each item must contain:
     - claim
     - exact supporting evidence
     - source

24. For evidenceUsed.source:
   - use "Yahoo Finance" for price, fundamentals, and company profile evidence
   - use "Tavily" for retrieved news evidence

25. Never put unsupported claims inside evidenceUsed.

26. Do not reveal hidden chain-of-thought or private step-by-step reasoning.

27. Provide concise decision justification based on evidence instead.

28. If evidence is missing:
   - state the limitation
   - do not fill gaps with assumptions

IMPORTANT:

Preserve exact numerical values from tool outputs.

Do not estimate missing financial metrics.

Do not infer missing financial metrics.

The final decision explanation must be auditable from the retrieved tool evidence.

The rationale should provide a concise overall summary of:
- why the verdict was selected
- strongest positive factors
- strongest negative factors
- major data limitations
`,
    };

    const output =
        await structuredLLM.invoke([
            formattingInstruction,
            ...state.messages,
        ]);

    console.log(`✅ [Report Structurer] Report generated successfully:`, {
        ticker: output?.metadata?.ticker,
        companyName: output?.metadata?.companyName,
        decision: output?.verdict?.decision,
        confidence: output?.verdict?.confidenceScore
    });

    return {
        messages: [
            {
                role: "assistant",

                content: JSON.stringify(
                    output,
                    null,
                    2
                ),
            },
        ],
    };
}




function shouldContinue(state) {
    const lastMessage =
        state.messages[
        state.messages.length - 1
        ];

    const toolCalls =
        lastMessage?.tool_calls;

    if (
        Array.isArray(toolCalls) &&
        toolCalls.length > 0
    ) {
        console.log(`🔀 [Graph Router] Transitioning -> "tools" (${toolCalls.length} calls)`);
        return "tools";
    }

    console.log(`🔀 [Graph Router] Transitioning -> "structureReport"`);
    return "structureReport";
}





const workflow =
    new StateGraph(MessagesAnnotation)
        .addNode(
            "agent",
            callModel
        )

        .addNode(
            "tools",
            toolNode
        )

        .addNode(
            "structureReport",
            structureReportNode
        )

        .addEdge(
            "__start__",
            "agent"
        )

        .addEdge(
            "tools",
            "agent"
        )

        .addEdge(
            "structureReport",
            "__end__"
        )

        .addConditionalEdges(
            "agent",
            shouldContinue,
            {
                tools: "tools",

                structureReport:
                    "structureReport",
            }
        );





const app = workflow.compile();






async function researchAndAnalysis({ companyName }) {

    if (
        !companyName ||
        typeof companyName !== "string" ||
        companyName.trim().length === 0
    ) {
        throw new Error(
            "companyName is required."
        );
    }

    const MAX_RETRIES = 2;

    for (let attempt = 1; attempt <= MAX_RETRIES + 1; attempt++) {
        const startTime = Date.now();
        console.log(`\n🚀 [Research Workflow] Starting AI analysis for "${companyName}" (Attempt ${attempt}/${MAX_RETRIES + 1})...`);

        try {
            const finalState = await app.invoke(
                {
                    messages: [
                        {
                            role: "user",
                            content: `
Research this company as an investment candidate.

Company:
${companyName}

Determine the correct ticker.

Collect:
- Live market price
- Company fundamentals
- Recent market news

Generate a complete investment report.

Never fabricate unavailable information.
`,
                        },
                    ],
                },
                {
                    recursionLimit: 25,
                }
            );

            const lastMessage =
                finalState.messages[
                finalState.messages.length - 1
                ];

            if (!lastMessage?.content) {
                throw new Error(
                    "Agent returned an empty response."
                );
            }

            const report = JSON.parse(
                lastMessage.content
            );

            const duration = Date.now() - startTime;
            console.log(`🏁 [Research Workflow] Finished research for "${companyName}" in ${duration}ms. Report ready.`);

            return {
                success: true,
                generatedAt:
                    new Date().toISOString(),
                report,
            };
        } catch (error) {
            const message = explainModelError(error);
            console.error(`💥 [Research Workflow] Error occurred during analysis for "${companyName}":`, message);
            const isRateLimit = /rate limit|quota|too many requests/i.test(message);

            if (isRateLimit && attempt <= MAX_RETRIES) {
                const waitMs = getRetryDelayMs(message);
                console.warn(`⚠️ Rate limit hit (attempt ${attempt}/${MAX_RETRIES + 1}). Retrying in ${Math.round(waitMs / 1000)}s...`);
                await new Promise((resolve) => setTimeout(resolve, waitMs));
                continue;
            }

            if (isRateLimit) {
                throw new RateLimitError(message);
            }

            throw new Error(message);
        }
    }
}

export {
    researchAndAnalysis,
    baseModel,
    getLivePriceTool,
    getFundamentalsTool,
    getWebNewsTool,
    InvestmentReportSchema,
    resolveTicker,
    RateLimitError,
    explainModelError,
    getRetryDelayMs,
    fetchGoogleFinanceFundamentals,
    enforceSanityBounds,
    parseMarketCapString,
    validateFallbackMarketCap,
    recordLastMarketCap
};