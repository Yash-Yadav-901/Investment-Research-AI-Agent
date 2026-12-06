#!/usr/bin/env node
// scripts/buildDiagrams.mjs
// Renders docs/diagrams/*.mmd -> *.svg via @mermaid-js/mermaid-cli (mmdc)
// and generates a self-contained offline viewer at docs/diagrams/viewer.html.

import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const diagramsDir = path.join(repoRoot, "docs", "diagrams");
const configPath = path.join(diagramsDir, "mermaid.config.json");

function findBrowserExecutable() {
    if (process.env.PUPPETEER_EXECUTABLE_PATH && fsSync.existsSync(process.env.PUPPETEER_EXECUTABLE_PATH)) {
        return process.env.PUPPETEER_EXECUTABLE_PATH;
    }
    const candidates = [
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
        "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
        "/usr/bin/google-chrome",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
    ];
    for (const c of candidates) {
        if (fsSync.existsSync(c)) return c;
    }
    // Check puppeteer's local cache directory if system Chrome isn't in standard location
    const cacheBase = path.join(os.homedir(), ".cache", "puppeteer", "chrome-headless-shell");
    if (fsSync.existsSync(cacheBase)) {
        for (const ver of fsSync.readdirSync(cacheBase)) {
            for (const sub of fsSync.readdirSync(path.join(cacheBase, ver))) {
                const exe = path.join(cacheBase, ver, sub, process.platform === "win32" ? "chrome-headless-shell.exe" : "chrome-headless-shell");
                if (fsSync.existsSync(exe)) return exe;
            }
        }
    }
    return null;
}

function escapeHtml(s) {
    return String(s)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function buildViewerHtml(diagrams) {
    const dataJson = JSON.stringify(
        diagrams.map((d) => ({ id: d.id, title: d.title, svg: d.svg }))
    ).replace(/<\//g, "<\\/");

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Architecture Diagrams Viewer</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; display: flex; height: 100vh; overflow: hidden; background: #f8fafc; color: #0f172a; }
  aside { width: 270px; background: #ffffff; border-right: 1px solid #cbd5e1; display: flex; flex-direction: column; overflow-y: auto; shrink: 0; }
  aside h1 { font-size: 14px; padding: 14px 16px; margin: 0; border-bottom: 1px solid #e2e8f0; background: #f1f5f9; }
  aside button { text-align: left; border: 0; background: transparent; padding: 10px 16px; cursor: pointer; font-size: 13px; border-bottom: 1px solid #f1f5f9; color: #334155; }
  aside button:hover { background: #f1f5f9; }
  aside button.active { background: #dbeafe; color: #1e3a8a; font-weight: 600; }
  main { flex: 1; display: flex; flex-direction: column; overflow: hidden; }
  header { height: 46px; background: #ffffff; border-bottom: 1px solid #cbd5e1; display: flex; align-items: center; gap: 8px; padding: 0 14px; font-size: 13px; }
  header .title { font-weight: 600; margin-right: auto; }
  header button { padding: 5px 10px; border: 1px solid #cbd5e1; background: #fff; border-radius: 6px; cursor: pointer; font-size: 12px; }
  header button:hover { background: #f1f5f9; }
  #zoomLabel { min-width: 52px; text-align: center; font-variant-numeric: tabular-nums; font-weight: 600; }
  #stage { flex: 1; position: relative; overflow: hidden; cursor: grab; background: #ffffff; }
  #stage.dragging { cursor: grabbing; }
  #canvas { position: absolute; top: 0; left: 0; transform-origin: 0 0; }
</style>
</head>
<body>
<aside>
  <h1>Diagrams (${diagrams.length})</h1>
  <div id="nav"></div>
</aside>
<main>
  <header>
    <span class="title" id="title">Select a diagram</span>
    <button id="zoomOut">-</button>
    <span id="zoomLabel">100%</span>
    <button id="zoomIn">+</button>
    <button id="fit">Fit</button>
    <button id="reset">Reset</button>
  </header>
  <div id="stage"><div id="canvas"></div></div>
</main>
<script>
const DIAGRAMS = ${dataJson};
const nav = document.getElementById("nav"), stage = document.getElementById("stage");
const canvas = document.getElementById("canvas"), titleEl = document.getElementById("title");
const zoomLabel = document.getElementById("zoomLabel");
let scale = 1, tx = 20, ty = 20, dragging = false, sx = 0, sy = 0, stx = 0, sty = 0;
function apply() {
  canvas.style.transform = \`translate(\${tx}px,\${ty}px) scale(\${scale})\`;
  zoomLabel.textContent = Math.round(scale * 100) + "%";
}
function fitScreen() {
  const svg = canvas.querySelector("svg");
  if (!svg) return;
  const vb = svg.viewBox?.baseVal;
  const w = vb && vb.width ? vb.width : svg.getBoundingClientRect().width / scale || 800;
  const h = vb && vb.height ? vb.height : svg.getBoundingClientRect().height / scale || 600;
  const pad = 32;
  scale = Math.min((stage.clientWidth - pad) / w, (stage.clientHeight - pad) / h, 2);
  tx = (stage.clientWidth - w * scale) / 2;
  ty = (stage.clientHeight - h * scale) / 2;
  apply();
}
function select(idx) {
  const d = DIAGRAMS[idx];
  if (!d) return;
  titleEl.textContent = d.title;
  canvas.innerHTML = d.svg;
  [...nav.children].forEach((b, i) => b.classList.toggle("active", i === idx));
  requestAnimationFrame(fitScreen);
}
DIAGRAMS.forEach((d, i) => {
  const btn = document.createElement("button");
  btn.textContent = d.id;
  btn.onclick = () => select(i);
  nav.appendChild(btn);
});
stage.addEventListener("wheel", (e) => {
  e.preventDefault();
  const rect = stage.getBoundingClientRect();
  const cx = e.clientX - rect.left, cy = e.clientY - rect.top;
  const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
  const next = Math.min(8, Math.max(0.15, scale * factor));
  tx = cx - (cx - tx) * (next / scale);
  ty = cy - (cy - ty) * (next / scale);
  scale = next;
  apply();
}, { passive: false });
stage.addEventListener("mousedown", (e) => { dragging = true; sx = e.clientX; sy = e.clientY; stx = tx; sty = ty; stage.classList.add("dragging"); });
window.addEventListener("mousemove", (e) => { if (!dragging) return; tx = stx + (e.clientX - sx); ty = sty + (e.clientY - sy); apply(); });
window.addEventListener("mouseup", () => { dragging = false; stage.classList.remove("dragging"); });
stage.addEventListener("dblclick", () => { scale = 1; tx = 20; ty = 20; apply(); });
document.getElementById("zoomIn").onclick = () => { scale = Math.min(8, scale * 1.2); apply(); };
document.getElementById("zoomOut").onclick = () => { scale = Math.max(0.15, scale / 1.2); apply(); };
document.getElementById("reset").onclick = () => { scale = 1; tx = 20; ty = 20; apply(); };
document.getElementById("fit").onclick = fitScreen;
if (DIAGRAMS.length) select(0);
</script>
</body>
</html>
`;
}

async function main() {
    const entries = await fs.readdir(diagramsDir);
    const mmdFiles = entries.filter((f) => f.endsWith(".mmd")).sort();

    if (mmdFiles.length === 0) {
        console.error("No .mmd files found in docs/diagrams/");
        process.exit(1);
    }

    const built = [];
    const failed = [];
    const browserExe = findBrowserExecutable();
    const spawnEnv = browserExe ? { ...process.env, PUPPETEER_EXECUTABLE_PATH: browserExe } : process.env;

    for (const file of mmdFiles) {
        const inPath = path.join(diagramsDir, file);
        const svgName = file.replace(/\.mmd$/, ".svg");
        const outPath = path.join(diagramsDir, svgName);

        const res = spawnSync(
            "npx",
            [
                "-y",
                "-p",
                "@mermaid-js/mermaid-cli",
                "mmdc",
                "-i",
                inPath,
                "-o",
                outPath,
                "-c",
                configPath,
                "-b",
                "white",
            ],
            { encoding: "utf8", shell: true, cwd: repoRoot, env: spawnEnv }
        );

        if (res.status !== 0) {
            const errMsg = (res.stderr || res.stdout || `exit code ${res.status}`).trim();
            console.error(`FAIL ${file}: ${errMsg}`);
            failed.push({ file, error: errMsg });
            continue;
        }

        try {
            const stat = await fs.stat(outPath);
            const svg = await fs.readFile(outPath, "utf8");
            const hasText = /<text\b|<tspan\b/i.test(svg);
            const leaksLocalPath = /[A-Za-z]:\\\\Users\\\\|[A-Za-z]:\\Users\\|\/Users\//i.test(svg);

            if (stat.size <= 2048 || !hasText || leaksLocalPath) {
                const reasons = [];
                if (stat.size <= 2048) reasons.push(`size ${stat.size}B <= 2KB`);
                if (!hasText) reasons.push("missing text labels");
                if (leaksLocalPath) reasons.push("contains local filesystem path");
                console.error(`FAIL ${svgName}: ${reasons.join(", ")}`);
                failed.push({ file: svgName, error: reasons.join(", ") });
                continue;
            }

            console.log(`OK   ${svgName} (${stat.size} bytes)`);
            built.push({ id: file.replace(/\.mmd$/, ""), title: file.replace(/\.mmd$/, ""), svg });
        } catch (err) {
            console.error(`FAIL ${svgName}: ${err.message}`);
            failed.push({ file: svgName, error: err.message });
        }
    }

    const viewerPath = path.join(diagramsDir, "viewer.html");
    await fs.writeFile(viewerPath, buildViewerHtml(built), "utf8");
    const vStat = await fs.stat(viewerPath);
    console.log(`\nWrote viewer.html (${vStat.size} bytes) with ${built.length} embedded diagram(s).`);

    if (failed.length > 0) {
        console.error(`\n${failed.length} diagram(s) failed:`);
        for (const f of failed) {
            console.error(`  - ${f.file}: ${f.error}`);
        }
        process.exit(1);
    }
}

main().catch((err) => {
    console.error("buildDiagrams crashed:", err);
    process.exit(1);
});
