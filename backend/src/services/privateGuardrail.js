// Pure two-step helper to check whether news for a privately classified company
// contains a verified public listing for that same company.

const STOP_WORDS = new Set([
    "limited", "ltd", "inc", "incorporated", "corp", "corporation", "company",
    "co", "plc", "the", "and", "of", "group", "holdings", "services", "technologies",
]);

export function getFirstSignificantWord(name) {
    return (
        String(name || "")
            .toLowerCase()
            .replace(/&/g, " and ")
            .replace(/[^a-z0-9]+/g, " ")
            .trim()
            .split(/\s+/)
            .find((w) => w.length > 1 && !STOP_WORDS.has(w)) || null
    );
}

function escapeRegex(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function findPublicListingCandidates(cleanName, newsResults) {
    const firstWord = getFirstSignificantWord(cleanName);
    if (!firstWord || !Array.isArray(newsResults) || newsResults.length === 0) return [];

    // Candidate only if company's first significant word is followed within 25 chars by (NSE|BSE|NASDAQ|NYSE):TICKER
    const candidateRegex = new RegExp(
        `\\b${escapeRegex(firstWord)}[^\\r\\n]{0,25}?\\b(NSE|BSE|NASDAQ|NYSE)\\s*:\\s*([A-Za-z0-9.&-]{1,15})`,
        "gi"
    );

    const seen = new Set();
    const candidates = [];
    for (const n of newsResults) {
        const sources = [n?.title ?? "", String(n?.content ?? "").slice(0, 400)];
        for (const text of sources) {
            if (!text) continue;
            candidateRegex.lastIndex = 0;
            let match;
            while ((match = candidateRegex.exec(text)) !== null) {
                const exchange = match[1].toUpperCase();
                const rawTicker = match[2].replace(/[.,]+$/, "").toUpperCase();
                if (!rawTicker) continue;
                const yahooSymbol =
                    exchange === "NSE" && !rawTicker.endsWith(".NS")
                        ? `${rawTicker}.NS`
                        : exchange === "BSE" && !rawTicker.endsWith(".BO")
                            ? `${rawTicker}.BO`
                            : rawTicker;
                if (!seen.has(yahooSymbol)) {
                    seen.add(yahooSymbol);
                    candidates.push({ exchange, rawTicker, yahooSymbol });
                }
            }
        }
    }
    return candidates;
}

export async function checkPrivateNewsSuggestsPublic(cleanName, newsResults, verifyTicker) {
    const firstWord = getFirstSignificantWord(cleanName);
    if (!firstWord || !Array.isArray(newsResults) || newsResults.length === 0) return false;
    if (typeof verifyTicker !== "function") return false;

    const candidates = findPublicListingCandidates(cleanName, newsResults);
    if (candidates.length === 0) return false;

    for (const cand of candidates) {
        let quotes = [];
        try {
            quotes = await verifyTicker(cand.yahooSymbol);
        } catch {
            quotes = [];
        }
        if (!Array.isArray(quotes) || quotes.length === 0) continue;

        const matchQuote =
            quotes.find((q) => String(q?.symbol || "").toUpperCase() === cand.yahooSymbol) ||
            quotes.find((q) => String(q?.symbol || "").toUpperCase() === cand.rawTicker) ||
            null;
        if (!matchQuote) continue;

        const yahooName = matchQuote.longname || matchQuote.shortname || matchQuote.name || "";
        const yahooWords = String(yahooName)
            .toLowerCase()
            .replace(/&/g, " and ")
            .replace(/[^a-z0-9]+/g, " ")
            .trim()
            .split(/\s+/)
            .filter((w) => w.length > 1 && !STOP_WORDS.has(w));

        const sharesFirst = yahooWords.some(
            (w) =>
                w === firstWord ||
                (firstWord.length >= 5 && w.startsWith(firstWord)) ||
                (w.length >= 5 && firstWord.startsWith(w))
        );
        if (sharesFirst) return true;
    }
    return false;
}
