// Pure two-step helper to check whether news for a privately classified company
// contains a verified public listing for that same company.

const STOP_WORDS = new Set([
    "limited", "ltd", "inc", "incorporated", "corp", "corporation", "company",
    "co", "plc", "the", "and", "of", "group", "holdings", "services", "technologies",
]);

function extractSignificantWords(name) {
    return String(name || "")
        .toLowerCase()
        .replace(/&/g, " and ")
        .replace(/[^a-z0-9]+/g, " ")
        .trim()
        .split(/\s+/)
        .filter((w) => w.length > 1 && !STOP_WORDS.has(w));
}

export function getFirstSignificantWord(name) {
    return extractSignificantWords(name)[0] || null;
}

function getCompanyMatchTerms(cleanName) {
    const words = extractSignificantWords(cleanName);
    if (words.length === 0) return { words: [], joinedWords: null, joinedAll: null, terms: [] };
    const firstWord = words[0];
    const joinedWords = words.length >= 2 ? words.slice(0, 2).join("") : null;
    const joinedAll = words.length >= 3 ? words.join("") : null;
    const terms = [...new Set([firstWord, joinedWords, joinedAll].filter(Boolean))];
    return { words, joinedWords, joinedAll, terms };
}

function escapeRegex(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function findPublicListingCandidates(cleanName, newsResults) {
    const { terms } = getCompanyMatchTerms(cleanName);
    if (terms.length === 0 || !Array.isArray(newsResults) || newsResults.length === 0) return [];

    // Strict whole-word or joined-company-words boundary match followed within 25 chars by (NSE|BSE|NASDAQ|NYSE):TICKER
    const termsPattern = terms.map(escapeRegex).join("|");
    const candidateRegex = new RegExp(
        `\\b(?:${termsPattern})\\b[^\\r\\n]{0,25}?\\b(NSE|BSE|NASDAQ|NYSE)\\s*:\\s*([A-Za-z0-9.&-]{1,15})`,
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

export async function verifyPublicListingFromNews(
    cleanName,
    newsResults,
    verifyTicker,
    timeoutMs = 5000
) {
    const { words: companyWords, joinedWords, joinedAll } = getCompanyMatchTerms(cleanName);
    if (companyWords.length === 0 || !Array.isArray(newsResults) || newsResults.length === 0) return null;
    if (typeof verifyTicker !== "function") return null;

    const candidates = findPublicListingCandidates(cleanName, newsResults);
    if (candidates.length === 0) return null;

    for (const cand of candidates) {
        let quotes = [];
        let timer;
        try {
            const timeoutPromise = new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error("Yahoo verification timed out")), timeoutMs);
            });
            quotes = await Promise.race([
                Promise.resolve().then(() => verifyTicker(cand.yahooSymbol)),
                timeoutPromise,
            ]);
        } catch {
            quotes = [];
        } finally {
            clearTimeout(timer);
        }
        if (!Array.isArray(quotes) || quotes.length === 0) continue;

        const matchQuote =
            quotes.find((q) => String(q?.symbol || "").toUpperCase() === cand.yahooSymbol) ||
            quotes.find((q) => String(q?.symbol || "").toUpperCase() === cand.rawTicker) ||
            null;
        if (!matchQuote) continue;

        const yahooName = matchQuote.longname || matchQuote.shortname || matchQuote.name || "";
        const yahooWords = extractSignificantWords(yahooName);
        if (yahooWords.length === 0) continue;

        // Yahoo name must contain ALL significant words of the company name (whole words), OR the joined form
        const yahooWordSet = new Set(yahooWords);
        const hasAllWords = companyWords.every((w) => yahooWordSet.has(w));
        const yahooJoined = yahooWords.length >= 2 ? yahooWords.slice(0, 2).join("") : null;
        const hasJoinedForm =
            (joinedWords !== null && yahooWordSet.has(joinedWords)) ||
            (joinedAll !== null && yahooWordSet.has(joinedAll)) ||
            (companyWords.length === 1 && yahooJoined === companyWords[0]);
        const matches = hasAllWords || hasJoinedForm;

        if (matches) {
            return {
                ticker: String(matchQuote.symbol || cand.yahooSymbol).toUpperCase(),
                yahooName,
            };
        }
    }
    return null;
}

export async function checkPrivateNewsSuggestsPublic(
    cleanName,
    newsResults,
    verifyTicker,
    timeoutMs = 5000
) {
    const match = await verifyPublicListingFromNews(cleanName, newsResults, verifyTicker, timeoutMs);
    return Boolean(match);
}
