import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env") });

const { MODELS, fetchGroqModelIds } = await import("../src/config/models.js");

async function testModelJson(modelId) {
    const apiKey = process.env.GROQ_API_KEY;
    const isGptOss = modelId.includes("gpt-oss");
    const body = {
        model: modelId,
        messages: [
            { role: "system", content: 'Reply ONLY with raw JSON {"ok":true}. No explanation.' },
            { role: "user", content: 'Return {"ok":true}' },
        ],
        temperature: 0,
        max_tokens: 50,
        response_format: { type: "json_object" },
        ...(isGptOss ? { reasoning_effort: "low" } : {}),
    };

    const t0 = Date.now();
    try {
        const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
            method: "POST",
            headers: {
                Authorization: `Bearer ${apiKey}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(15000),
        });
        const latencyMs = Date.now() - t0;

        if (!res.ok) {
            return { jsonOk: false, latencyMs, usage: null, error: `HTTP ${res.status}` };
        }

        const data = await res.json();
        const content = data?.choices?.[0]?.message?.content?.trim() ?? "";
        let jsonOk = false;
        try {
            const parsed = JSON.parse(content);
            jsonOk = parsed?.ok === true;
        } catch {
            jsonOk = false;
        }
        return {
            jsonOk,
            latencyMs,
            usage: data?.usage ?? null,
            raw: content,
        };
    } catch (err) {
        return { jsonOk: false, latencyMs: Date.now() - t0, usage: null, error: err?.message || String(err) };
    }
}

async function main() {
    if (!process.env.GROQ_API_KEY) {
        console.error("Error: GROQ_API_KEY is not set in environment.");
        process.exit(1);
    }

    let availableIds;
    try {
        availableIds = await fetchGroqModelIds();
    } catch (err) {
        console.error("Failed to fetch Groq models:", err?.message || err);
        process.exit(1);
    }

    console.log(`Available Groq models (${availableIds.length}):`);
    for (const id of availableIds) {
        console.log(`  - ${id}`);
    }

    const availableSet = new Set(availableIds);
    const uniqueModelIds = [...new Set(Object.values(MODELS))];

    console.log("\nConfigured model status:");
    let anyMissing = false;
    for (const modelId of uniqueModelIds) {
        const listed = availableSet.has(modelId);
        if (!listed) anyMissing = true;
        console.log(`  ${modelId.padEnd(28)} ${listed ? "OK" : "MISSING"}`);
    }

    console.log("\nRunning tiny JSON smoke test (max_tokens=50) per configured model:");
    const probeResults = new Map();
    for (const modelId of uniqueModelIds) {
        if (!availableSet.has(modelId)) {
            probeResults.set(modelId, { jsonOk: false, latencyMs: null, usage: null });
            continue;
        }
        const probe = await testModelJson(modelId);
        probeResults.set(modelId, probe);
        const usageStr = probe.usage
            ? `prompt=${probe.usage.prompt_tokens}, completion=${probe.usage.completion_tokens}, total=${probe.usage.total_tokens}`
            : "n/a";
        console.log(
            `  ${modelId.padEnd(28)} jsonOk=${probe.jsonOk}  latency=${probe.latencyMs}ms  tokens=(${usageStr})${probe.error ? `  err=${probe.error}` : ""}`
        );
    }

    console.log("\nFinal summary:");
    const rows = Object.entries(MODELS).map(([role, model]) => {
        const listed = availableSet.has(model) ? "OK" : "MISSING";
        const probe = probeResults.get(model);
        return {
            role,
            model,
            listed,
            "JSON ok": probe?.jsonOk ? "YES" : "NO",
            latency: probe?.latencyMs != null ? `${probe.latencyMs}ms` : "n/a",
        };
    });
    console.table(rows);

    if (anyMissing) {
        process.exit(1);
    }
}

main();
