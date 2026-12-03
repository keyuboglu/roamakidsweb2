/* eslint-disable @typescript-eslint/no-require-imports */
// Builds the mail-merge file for the ONE "it opened" email to the ROAMA for grown-ups waitlist (Kerem 3 Dec 2026).
// Input: the admin CSV (GET /api/admin/grownups?format=csv, WITHOUT include_held, so Türkiye/İYS and Canada rows are never in
// it). Every row is checked again: any row with held=1 or country TR/CA is refused. Each output row carries the person's own
// unsubscribe link in the body and the RFC 8058 List-Unsubscribe / List-Unsubscribe-Post headers.
// Usage: node scripts/grownups-opened-merge.cjs <admin.csv> <out.csv> "<opening text>" "<link>"
const fs = require("node:fs");
const path = require("node:path");
const [input, output, openingText, link] = process.argv.slice(2);
if (!input || !output || !openingText || !link) { console.error("usage: grownups-opened-merge.cjs <admin.csv> <out.csv> <opening text> <link>"); process.exit(2); }
const templates = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "email", "grownups-opened.json"), "utf8"));
const parse = (line) => { const out = []; let cur = ""; let q = false; for (let i = 0; i < line.length; i += 1) { const c = line[i]; if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i += 1; } else if (c === '"') q = false; else cur += c; } else if (c === '"') q = true; else if (c === ",") { out.push(cur); cur = ""; } else cur += c; } out.push(cur); return out; };
const cell = (v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const [head, ...lines] = fs.readFileSync(input, "utf8").trim().split("\n");
const keys = parse(head);
for (const need of ["email", "lang", "country", "held", "unsubscribe_url", "one_click_url"]) if (!keys.includes(need)) { console.error(`missing column ${need}`); process.exit(1); }
const rows = []; let refused = 0;
for (const line of lines.filter(Boolean)) {
    const r = Object.fromEntries(parse(line).map((v, i) => [keys[i], v]));
    if (r.held === "1" || r.country === "TR" || r.country === "CA" || !r.unsubscribe_url || !r.one_click_url) { refused += 1; continue; }
    const t = templates[r.lang] || templates.en;
    const body = t.body.replace("{{opening_text}}", openingText).replace("{{link}}", link).replace("{{unsubscribe_url}}", r.unsubscribe_url);
    if (!body.includes(r.unsubscribe_url)) { console.error("template lost the unsubscribe link"); process.exit(1); }
    rows.push([r.email, r.lang, t.subject, body, `<${r.one_click_url}>, <mailto:info@roama.tech?subject=unsubscribe>`, "List-Unsubscribe=One-Click"]);
}
fs.writeFileSync(output, [["email", "lang", "subject", "body", "list_unsubscribe", "list_unsubscribe_post"], ...rows].map((r) => r.map(cell).join(",")).join("\n") + "\n");
console.log(`rows: ${rows.length} · refused (held / TR / CA / no link): ${refused}`);
