// Builds the local ad measurement panel (scripts/ads-report.sh) from the two admin CSVs. Counts only.
const fs = require("node:fs");
const [srcFile, utmFile, env] = process.argv.slice(2);
const read = (file) => {
    const [head, ...lines] = fs.readFileSync(file, "utf8").trim().split("\n");
    const keys = head.split(",");
    return lines.filter(Boolean).map((line) => Object.fromEntries(line.split(",").map((v, i) => [keys[i], v])));
};
const src = read(srcFile).map((r) => ({ ...r, count: Number(r.count) }));
const utm = read(utmFile).map((r) => ({ ...r, count: Number(r.count) }));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const group = (rows, keys) => {
    const map = new Map();
    for (const r of rows) { const k = keys.map((key) => r[key]).join("\u0000"); map.set(k, (map.get(k) || 0) + r.count); }
    return [...map].map(([k, n]) => [...k.split("\u0000"), n]).sort((a, b) => b[b.length - 1] - a[a.length - 1]);
};
const table = (title, heads, rows) => `<section><h2>${esc(title)}</h2>${rows.length ? `<table><thead><tr>${heads.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td${i === r.length - 1 ? ' class="n"' : ""}>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>` : "<p class=\"empty\">Henüz kayıt yok.</p>"}</section>`;
const total = src.reduce((s, r) => s + r.count, 0);
const utmTotal = utm.filter((r) => r.utm_source !== "none").reduce((s, r) => s + r.count, 0);
const ads = src.filter((r) => r.src.startsWith("ad-")).reduce((s, r) => s + r.count, 0);
const now = new Date().toISOString().replace("T", " ").slice(0, 16) + " UTC";
process.stdout.write(`<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Reklam paneli · ${esc(env)}</title>
<style>:root{--bg:#0B1026;--card:#141B3D;--ink:#F5EFE0;--mute:#A9B0CC;--gold:#FFB547}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,sans-serif;padding:24px 16px}main{max-width:960px;margin:auto}h1{margin:0 0 4px}p.meta{color:var(--mute);margin:0 0 20px}.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin-bottom:24px}.tile{background:var(--card);border-radius:12px;padding:16px}.tile b{display:block;font-size:2rem;color:var(--gold)}section{background:var(--card);border-radius:12px;padding:16px;margin-bottom:16px;overflow-x:auto}h2{font-size:1.1rem;margin:0 0 10px}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:6px 10px;border-bottom:1px solid #2A3360}td.n{text-align:right;font-variant-numeric:tabular-nums}.empty{color:var(--mute)}</style></head><body><main>
<h1>Büyük İşaret · reklam paneli</h1><p class="meta">${esc(env)} · ${esc(now)} · yalnız toplam sayılar (kişi, IP yok) · gün = UTC</p>
<div class="tiles"><div class="tile">Toplam katılım<b>${total}</b></div><div class="tile">Reklam linki (src=ad-…)<b>${ads}</b></div><div class="tile">UTM'li katılım<b>${utmTotal}</b></div></div>
${table("Kaynağa göre (utm_source × utm_campaign)", ["utm_source", "utm_campaign", "katılım"], group(utm, ["utm_source", "utm_campaign"]))}
${table("Kaynak × kampanya × ülke", ["utm_source", "utm_campaign", "ülke", "katılım"], group(utm, ["utm_source", "utm_campaign", "country"]))}
${table("Link kaynağına göre (src=)", ["src", "katılım"], group(src, ["src"]))}
${table("src × ülke", ["src", "ülke", "katılım"], group(src, ["src", "country"]))}
${table("Güne göre", ["gün", "katılım"], group(src, ["day"]).sort((a, b) => b[0].localeCompare(a[0])))}
</main></body></html>
`);
