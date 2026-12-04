export const MODELS = {
    classifier: process.env.GROQ_MODEL_CLASSIFIER || "openai/gpt-oss-120b",
    fundamentalsAnalyst: process.env.GROQ_MODEL_FUNDAMENTALS || "openai/gpt-oss-20b",
    newsAnalyst: process.env.GROQ_MODEL_NEWS || "openai/gpt-oss-20b",
    reviewer: process.env.GROQ_MODEL_REVIEWER || "openai/gpt-oss-120b",
    supervisor: process.env.GROQ_MODEL_SUPERVISOR || "openai/gpt-oss-120b",
    chat: process.env.GROQ_MODEL_CHAT || "openai/gpt-oss-20b",
};

export const REASONING_EFFORT = {
    classifier: "low",
    fundamentalsAnalyst: "low",
    newsAnalyst: "low",
    reviewer: "medium",
    supervisor: "medium",
    chat: "low",
};

export async function fetchGroqModelIds(apiKey = process.env.GROQ_API_KEY) {
    if (!apiKey) {
        throw new Error("GROQ_API_KEY is not set");
    }
    const res = await fetch("https://api.groq.com/openai/v1/models", {
        method: "GET",
        headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
        throw new Error(`Groq models endpoint returned HTTP ${res.status}`);
    }
    const json = await res.json();
    const list = Array.isArray(json?.data) ? json.data : [];
    return list.map((m) => m.id).filter(Boolean).sort();
}

export async function checkConfiguredModelsAtStartup() {
    try {
        if (!process.env.GROQ_API_KEY) {
            console.warn("⚠️ [Models] GROQ_API_KEY not set; skipping startup Groq model check.");
            return;
        }
        const availableIds = new Set(await fetchGroqModelIds());
        const missing = Object.entries(MODELS).filter(([, id]) => !availableIds.has(id));
        if (missing.length > 0) {
            console.warn(
                `⚠️ [Models] Missing/deprecated Groq model(s) in config: ${missing
                    .map(([role, id]) => `${role}=${id}`)
                    .join(", ")}`
            );
        } else {
            console.log(`✅ [Models] All ${Object.keys(MODELS).length} configured Groq role models are listed.`);
        }
    } catch (err) {
        console.warn(`⚠️ [Models] Startup model check failed (continuing): ${err?.message || err}`);
    }
}

export default MODELS;
