// Builds the local ad measurement panel (scripts/ads-report.sh) from the two admin CSVs, the pre-registration counts, the reminder
// tap counts and the family video links (link, country, name, date, status; never an email). Counts only otherwise.
/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require("node:fs");
const [srcFile, utmFile, env, preregFile, tapsFile, videosFile] = process.argv.slice(2);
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
let prereg = [];
try { prereg = preregFile ? JSON.parse(fs.readFileSync(preregFile, "utf8")).events || [] : []; } catch { prereg = []; }
const readJson = (file, fallback) => { try { return file ? JSON.parse(fs.readFileSync(file, "utf8")) : fallback; } catch { return fallback; } };
const tapRows = ((readJson(tapsFile, {}) || {}).rows || []).map((r) => ({ event: String(r.event), kind: String(r.kind), lang: String(r.lang), count: Number(r.count) || 0 }));
// Only these five fields are read from the video list, so an email could never reach the page.
const videos = ((readJson(videosFile, {}) || {}).videos || []).map((v) => ({ url: String(v.url || ""), country: String(v.country || ""), name: String(v.name || ""), created: String(v.created || ""), status: String(v.status || "") }));
const safeLink = (url) => /^https:\/\//.test(url) ? `<a href="${esc(url)}" rel="noopener noreferrer nofollow" target="_blank">${esc(url)}</a>` : esc(url);
const tapsTotal = tapRows.reduce((s, r) => s + r.count, 0);
const tapsSection = `<h1 class="sub">Hatırlatma dokunuşları</h1>
<div class="tiles"><div class="tile">Toplam dokunuş<b>${tapsTotal}</b></div>${["cal-google", "cal-ics", "wa-remind", "card-share", "card-wa"].map((k) => `<div class="tile">${esc(k)}<b>${tapRows.filter((r) => r.kind === k).reduce((s, r) => s + r.count, 0)}</b></div>`).join("")}</div>
${table("Etkinlik × tür × dil", ["etkinlik", "tür", "dil", "dokunuş"], group(tapRows, ["event", "kind", "lang"]))}
${table("Etkinliğe göre", ["etkinlik", "dokunuş"], group(tapRows, ["event"]))}`;
const videosSection = `<h1 class="sub">Aile videoları</h1>
<div class="tiles"><div class="tile">Toplam video<b>${videos.length}</b></div>${["new", "selected", "rejected", "withdrawn"].map((st) => `<div class="tile">${esc(st)}<b>${videos.filter((v) => v.status === st).length}</b></div>`).join("")}</div>
<section><h2>Gönderilen linkler (e-posta yok)</h2><p class="meta">Onaylanan (selected) videolar sitede "Aile videoları" bölümünde görünür. Onay ya da ret için satırdaki komutu terminalde çalıştır.</p>${videos.length ? `<table><thead><tr>${["link", "ülke", "ad", "tarih", "durum", "onay komutu"].map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${videos.map((v) => `<tr><td>${safeLink(v.url)}</td><td>${esc(v.country)}</td><td>${esc(v.name)}</td><td>${esc(v.created)}</td><td>${esc(v.status)}</td><td><code>sh scripts/videos-review.sh ${esc(env)} ${esc(v.id)} approve</code> · <code>reject</code></td></tr>`).join("")}</tbody></table>` : "<p class=\"empty\">Henüz kayıt yok.</p>"}</section>`;
const pairs = (obj) => Object.entries(obj || {}).map(([k, n]) => [k, Number(n)]).sort((a, b) => b[1] - a[1]);
const preregSection = (e) => `<h1 class="sub">Ön kayıt · ${esc(e.event)}</h1>
<div class="tiles"><div class="tile">Toplam ön kayıt<b>${Number(e.total) || 0}</b></div><div class="tile">Aile<b>${Number(e.role && e.role.family) || 0}</b></div><div class="tile">Kurum<b>${Number(e.role && e.role.institution) || 0}</b></div><div class="tile">Bekletilen (TR İYS / CA)<b>${Number(e.held) || 0}</b></div></div>
${table("Link kaynağına göre (src=)", ["src", "kayıt"], pairs(e.src))}
${table("Kaynağa göre (utm_source × utm_campaign)", ["utm_source", "utm_campaign", "kayıt"], (e.utm || []).map((r) => [r.utm_source, r.utm_campaign, Number(r.count)]))}
${table("Seçilen ülke", ["ülke", "kayıt"], pairs(e.country))}`;
const now = new Date().toISOString().replace("T", " ").slice(0, 16) + " UTC";
process.stdout.write(`<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Reklam paneli · ${esc(env)}</title>
<style>:root{--bg:#0B1026;--card:#141B3D;--ink:#F5EFE0;--mute:#A9B0CC;--gold:#FFB547}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,sans-serif;padding:24px 16px}main{max-width:960px;margin:auto}h1{margin:0 0 4px}h1.sub{margin:32px 0 12px;font-size:1.4rem}p.meta{color:var(--mute);margin:0 0 20px}.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin-bottom:24px}.tile{background:var(--card);border-radius:12px;padding:16px}.tile b{display:block;font-size:2rem;color:var(--gold)}section{background:var(--card);border-radius:12px;padding:16px;margin-bottom:16px;overflow-x:auto}h2{font-size:1.1rem;margin:0 0 10px}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:6px 10px;border-bottom:1px solid #2A3360}td.n{text-align:right;font-variant-numeric:tabular-nums}a{color:var(--gold);word-break:break-all}.empty{color:var(--mute)}</style></head><body><main>
<h1>Büyük İşaret · reklam paneli</h1><p class="meta">${esc(env)} · ${esc(now)} · yalnız toplam sayılar (kişi, IP yok) · gün = UTC</p>
<div class="tiles"><div class="tile">Toplam katılım<b>${total}</b></div><div class="tile">Reklam linki (src=ad-…)<b>${ads}</b></div><div class="tile">UTM'li katılım<b>${utmTotal}</b></div></div>
${table("Kaynağa göre (utm_source × utm_campaign)", ["utm_source", "utm_campaign", "katılım"], group(utm, ["utm_source", "utm_campaign"]))}
${table("Kaynak × kampanya × ülke", ["utm_source", "utm_campaign", "ülke", "katılım"], group(utm, ["utm_source", "utm_campaign", "country"]))}
${table("Link kaynağına göre (src=)", ["src", "katılım"], group(src, ["src"]))}
${table("src × ülke", ["src", "ülke", "katılım"], group(src, ["src", "country"]))}
${table("Güne göre", ["gün", "katılım"], group(src, ["day"]).sort((a, b) => b[0].localeCompare(a[0])))}
${prereg.map(preregSection).join("\n")}
${tapsSection}
${videosSection}
</main></body></html>
`);
