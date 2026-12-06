// backend/scripts/checkEmbeddings.js
// Checks available embedding models on Groq and Gemini API, and tests 768-d embeddings on Gemini.
// Usage: node --env-file=backend/.env backend/scripts/checkEmbeddings.js

const TEST_SENTENCE = "Infosys reported steady revenue growth in Q3 with strong operating margins.";

async function checkGroqEmbeddings() {
    const apiKey = process.env.GROQ_API_KEY;
    if (!apiKey) {
        throw new Error("GROQ_API_KEY is not set.");
    }

    const res = await fetch("https://api.groq.com/openai/v1/models", {
        method: "GET",
        headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(15000),
    });

    if (!res.ok) {
        throw new Error(`Groq models endpoint returned HTTP ${res.status}`);
    }

    const json = await res.json();
    const allModels = (Array.isArray(json?.data) ? json.data : [])
        .map((m) => m.id)
        .filter(Boolean)
        .sort();
    const embedModels = allModels.filter((id) => id.toLowerCase().includes("embed"));

    console.log("=== 1) Groq Models Containing 'embed' ===");
    console.log(`Total Groq models listed: ${allModels.length}`);
    if (embedModels.length === 0) {
        console.log("None — Groq returned 0 models containing 'embed' in GET /openai/v1/models.");
    } else {
        for (const id of embedModels) {
            console.log(`- ${id}`);
        }
    }
    return embedModels;
}

async function listGeminiModels(apiKey) {
    const models = [];
    let pageToken = null;

    do {
        const url = new URL("https://generativelanguage.googleapis.com/v1beta/models");
        url.searchParams.set("pageSize", "100");
        if (pageToken) url.searchParams.set("pageToken", pageToken);

        const res = await fetch(url, {
            method: "GET",
            headers: {
                "x-goog-api-key": apiKey,
                Accept: "application/json",
            },
            signal: AbortSignal.timeout(15000),
        });

        if (!res.ok) {
            const errText = await res.text().catch(() => "");
            throw new Error(`Gemini list-models returned HTTP ${res.status}: ${errText.slice(0, 200)}`);
        }

        const json = await res.json();
        if (Array.isArray(json?.models)) {
            models.push(...json.models);
        }
        pageToken = json?.nextPageToken || null;
    } while (pageToken);

    return models;
}

async function countGeminiTokens(apiKey, modelName, text) {
    const cleanName = modelName.startsWith("models/") ? modelName : `models/${modelName}`;
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/${cleanName}:countTokens`, {
        method: "POST",
        headers: {
            "x-goog-api-key": apiKey,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            contents: [{ parts: [{ text }] }],
        }),
        signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return null;
    const json = await res.json();
    return json?.totalTokens ?? null;
}

async function embedWithGemini(apiKey, modelName, text, outputDimensionality = 768) {
    const cleanName = modelName.startsWith("models/") ? modelName : `models/${modelName}`;
    const t0 = Date.now();
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/${cleanName}:embedContent`, {
        method: "POST",
        headers: {
            "x-goog-api-key": apiKey,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            model: cleanName,
            content: {
                parts: [{ text }],
            },
            outputDimensionality,
        }),
        signal: AbortSignal.timeout(20000),
    });
    const ms = Date.now() - t0;

    if (!res.ok) {
        const errText = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }

    const json = await res.json();
    const values = json?.embedding?.values;
    const vectorLength = Array.isArray(values) ? values.length : null;
    let promptTokens = json?.usageMetadata?.promptTokenCount ?? null;
    let tokenSource = promptTokens !== null ? "embedContent.usageMetadata" : null;

    if (promptTokens === null) {
        const counted = await countGeminiTokens(apiKey, cleanName, text).catch(() => null);
        if (counted !== null) {
            promptTokens = counted;
            tokenSource = "countTokens";
        }
    }

    return {
        model: cleanName,
        vectorLength,
        promptTokens,
        tokenSource: tokenSource ?? "not returned by API",
        ms,
    };
}

async function main() {
    await checkGroqEmbeddings();

    const keyName = process.env.GEMINI_API_KEY
        ? "GEMINI_API_KEY"
        : process.env.GOOGLE_API_KEY
            ? "GOOGLE_API_KEY"
            : null;
    const geminiKey = keyName ? process.env[keyName] : null;

    console.log("\n=== 2) Gemini Models Supporting embedContent ===");
    if (!geminiKey) {
        throw new Error("Neither GEMINI_API_KEY nor GOOGLE_API_KEY is set.");
    }
    if (keyName !== "GEMINI_API_KEY") {
        console.log(`Note: GEMINI_API_KEY is not set in backend/.env; using ${keyName} env var.`);
    }

    const geminiModels = await listGeminiModels(geminiKey);
    const embedCapable = geminiModels.filter(
        (m) => Array.isArray(m?.supportedGenerationMethods) && m.supportedGenerationMethods.includes("embedContent")
    );

    if (embedCapable.length === 0) {
        console.log("No Gemini models supporting embedContent were found.");
        return;
    }

    for (const m of embedCapable) {
        const dimFields = Object.entries(m)
            .filter(([k]) => /dim|token/i.test(k))
            .map(([k, v]) => `${k}=${JSON.stringify(v)}`);
        const dimSummary = dimFields.length > 0 ? dimFields.join(", ") : "supported dimensions not specified in list-models response";
        console.log(`- ${m.name} (${m.displayName || "no displayName"}) | ${dimSummary}`);
    }

    console.log("\n=== 3) Embedding Test (768 output dimensions) ===");
    console.log(`Input sentence: "${TEST_SENTENCE}"`);

    // Test gemini-embedding-001 and any gemini-embedding-2* model found in embedCapable
    const targets = embedCapable.filter((m) => {
        const short = String(m.name || "").replace(/^models\//, "").toLowerCase();
        return short === "gemini-embedding-001" || short.startsWith("gemini-embedding-2");
    });

    if (targets.length === 0) {
        console.log("Neither gemini-embedding-001 nor gemini-embedding-2* was listed among embedContent models.");
        return;
    }

    for (const m of targets) {
        try {
            const result = await embedWithGemini(geminiKey, m.name, TEST_SENTENCE, 768);
            console.log(
                `- ${result.model}: vectorLength=${result.vectorLength}, tokensUsed=${result.promptTokens} (${result.tokenSource}), latency=${result.ms}ms`
            );
        } catch (err) {
            console.log(`- ${m.name}: FAILED (${err?.message || err})`);
        }
    }
}

main()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error("checkEmbeddings failed:", err?.message || err);
        process.exit(1);
    });
