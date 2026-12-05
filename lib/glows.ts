/**
 * "The world glows a little more each month" (Kerem brief 5 Dec 2026, migration 0016). Website only, never the app.
 *
 * Public (no cookies, no referrer, CORS *, edge-cached):
 *   GET /api/glows -> {months:[{month:"YYYY-MM", glow:[ISO2…], cities:[], lines:[{text,country,city}]}]}
 *     glow: per UTC month the ISO2 codes with >= GLOW_MONTH_MIN real pledges that month, from the existing pledge_daily counters
 *     (no new write path for lights), never a number. cities: always [] (there are no per-day city counters; kept for the shape).
 *     lines: approved lines only (newest first, at most LINES_PER_MONTH per month), city / country, never a name.
 *     Cache-Control public, max-age=60, s-maxage=300 + the Cloudflare edge cache, so a 21 Dec peak reads D1 rarely.
 *   The line itself is written with the pledge (POST /api/pledge {…, line}, lib/pledges.ts): links / emails / phones / > 120 refused
 *   (lib/glow-filter.ts), NO automatic approval: every stored line waits for a person in /admin/lines;
 *   rate-limited per daily network hash (LINE_RATE_LIMIT_PER_DAY, "line:" key space of pledge_rate, rows deleted after 24 h)
 *   and stored as 'pending'. No IP is ever stored.
 * Admin (X-Admin-Key = ADMIN_KEY, >= 32 chars, else 404; nothing is cached):
 *   GET    /api/admin/lines[?status=pending|approved|rejected|all][&month=YYYY-MM] -> {lines:[{id,month,text,lang,country,city,status}]}
 *   GET    /api/admin/lines?status=pending&download=1 -> the same JSON as an attachment (export of pending lines)
 *   PATCH  /api/admin/lines?id=<id>&status=approved|rejected|pending -> {updated:n}
 *   DELETE /api/admin/lines?id=<id> -> {deleted:n}
 *   GET    /admin/lines (+ /admin/lines.js): a page with a key field only; the key stays in the page's memory (no cookie, no
 *          storage, never in a URL) and goes in the X-Admin-Key header. Nothing is listed before the key is accepted.
 */
import {adminAllowed} from './hosts';
import {isMonth} from './glow-store';
import {PLEDGE_COUNTRIES,PUBLIC_READ,json,type D1Like,type PledgeEnv} from './pledges';
import {validCityId} from './pledge-cities';

export const GLOWS_PATH='/api/glows';
export const LINES_ADMIN_PATH='/api/admin/lines';
export const LINES_ADMIN_PAGE='/admin/lines';
export const LINES_ADMIN_SCRIPT='/admin/lines.js';
export const GLOW_MONTH_MIN=3;
export const FIRST_MONTH='2026-12';
export const LINES_PER_MONTH=30;
export const LINE_RATE_LIMIT_PER_DAY=5;
export const LINE_STATUSES=['pending','approved','rejected'] as const;

export interface GlowsEnv extends PledgeEnv {ADMIN_KEY?:string}
export interface GlowMonth {month:string;glow:string[];cities:string[];lines:Array<{text:string;country:string;city:string|null}>}

export async function readGlows(db:D1Like):Promise<GlowMonth[]> {
  const [lights,lines]=await Promise.all([
    // Real pledges per UTC month from the existing daily counters (pledge_daily, migration 0003): no new write path for lights.
    // Pledges before 1 Dec 2026 (the first days of the pledge) count as December 2026 (Kerem 5 Dec).
    db.prepare(`SELECT CASE WHEN day < '${FIRST_MONTH}-01' THEN '${FIRST_MONTH}' ELSE substr(day, 1, 7) END AS month, country AS bucket, SUM(count) AS n
      FROM pledge_daily WHERE country <> 'none' GROUP BY 1, 2 HAVING SUM(count) >= ? ORDER BY 1, 2`).bind(GLOW_MONTH_MIN)
      .all<{month:string;bucket:string}>(),
    db.prepare("SELECT month, text, country, city FROM glow_lines WHERE status = 'approved' ORDER BY month, id DESC")
      .all<{month:string;text:string;country:string;city:string|null}>(),
  ]);
  const months=new Map<string,GlowMonth>();
  const of=(month:string)=>{
    if(!months.has(month))months.set(month,{month,glow:[],cities:[],lines:[]});
    return months.get(month) as GlowMonth;
  };
  for(const row of lights.results) {
    if(!isMonth(row.month))continue;
    if(PLEDGE_COUNTRIES.has(row.bucket))of(row.month).glow.push(row.bucket);
  }
  for(const row of lines.results) {
    if(!isMonth(row.month))continue;
    const entry=of(row.month);
    if(entry.lines.length>=LINES_PER_MONTH)continue;
    entry.lines.push({text:String(row.text),country:PLEDGE_COUNTRIES.has(row.country)?row.country:'none',city:validCityId(row.city)});
  }
  return [...months.values()].sort((a,b)=>a.month.localeCompare(b.month));
}

const ADMIN_HTML=`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<title>Lines · admin</title>
<style>
:root{color-scheme:light dark;--bg:#fbf7ef;--fg:#1d1b2e;--muted:#5a5670;--line:#d9d2c3;--ok:#1f6b3a;--no:#9b1c1c}
@media (prefers-color-scheme:dark){:root{--bg:#141322;--fg:#f4efe4;--muted:#b9b3c9;--line:#3a3752;--ok:#7fd69c;--no:#f19b9b}}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif}
main{max-width:860px;margin:0 auto;padding:24px 16px}
h1{font-size:22px;margin:0 0 12px}
form,.bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 16px}
input,select,button{font:inherit;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:transparent;color:inherit}
button{cursor:pointer}
ul{list-style:none;padding:0;margin:0}
li{border-top:1px solid var(--line);padding:12px 0;display:grid;gap:6px}
.meta{color:var(--muted);font-size:14px}
.actions{display:flex;flex-wrap:wrap;gap:8px}
.text{font-size:18px;overflow-wrap:anywhere}
.approved .meta b{color:var(--ok)}.rejected .meta b{color:var(--no)}
[hidden]{display:none!important}
</style></head>
<body><main>
<h1>Lines</h1>
<form id="login" autocomplete="off"><label for="key">Admin key</label><input id="key" type="password" autocomplete="off" required><button type="submit">Open</button></form>
<p id="status" role="status"></p>
<section id="panel" hidden>
<div class="bar"><label for="filter">Show</label><select id="filter"><option value="pending">Pending</option><option value="approved">Approved</option><option value="rejected">Rejected</option><option value="all">All</option></select>
<button id="reload" type="button">Reload</button><button id="export" type="button">Export pending (JSON)</button><button id="lock" type="button">Lock</button></div>
<ul id="list"></ul>
</section>
</main><script src="${LINES_ADMIN_SCRIPT}"></script></body></html>`;

const ADMIN_JS=`(() => {
  let key = "";
  const $ = (id) => document.getElementById(id);
  const say = (text) => { $("status").textContent = text; };
  const call = (query, init = {}) => fetch("${LINES_ADMIN_PATH}" + query, { ...init, cache: "no-store", credentials: "omit", headers: { "X-Admin-Key": key } });
  const lock = () => { key = ""; $("key").value = ""; $("list").replaceChildren(); $("panel").hidden = true; $("login").hidden = false; };
  const row = (line) => {
    const li = document.createElement("li");
    li.className = line.status;
    const text = document.createElement("div"); text.className = "text"; text.textContent = line.text;
    const meta = document.createElement("div"); meta.className = "meta";
    const state = document.createElement("b"); state.textContent = line.status;
    meta.append(state, " · " + line.month + " · " + line.lang + " · " + line.country + (line.city ? " · " + line.city : "") + " · #" + line.id);
    const actions = document.createElement("div"); actions.className = "actions";
    [["approved", "Approve"], ["rejected", "Reject"], ["pending", "Back to pending"]].forEach(([status, label]) => {
      if (status === line.status) return;
      const button = document.createElement("button"); button.type = "button"; button.textContent = label;
      button.addEventListener("click", async () => {
        const response = await call("?id=" + line.id + "&status=" + status, { method: "PATCH" });
        say(response.ok ? "Saved." : "Not saved (" + response.status + ").");
        if (response.ok) load();
      });
      actions.append(button);
    });
    li.append(text, meta, actions);
    return li;
  };
  const load = async () => {
    const response = await call("?status=" + $("filter").value);
    if (response.status === 404) { lock(); say("Key not accepted."); return false; }
    if (!response.ok) { say("Unavailable (" + response.status + ")."); return false; }
    const data = await response.json();
    $("list").replaceChildren(...data.lines.map(row));
    say(data.lines.length ? data.lines.length + " line(s)." : "No lines.");
    return true;
  };
  $("login").addEventListener("submit", async (event) => {
    event.preventDefault();
    key = $("key").value; $("key").value = "";
    if (await load()) { $("login").hidden = true; $("panel").hidden = false; }
  });
  $("filter").addEventListener("change", load);
  $("reload").addEventListener("click", load);
  $("lock").addEventListener("click", () => { lock(); say("Locked."); });
  $("export").addEventListener("click", async () => {
    const response = await call("?status=pending");
    if (!response.ok) { say("Export failed (" + response.status + ")."); return; }
    const blob = new Blob([JSON.stringify(await response.json(), null, 2)], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob); link.download = "lines-pending.json"; link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });
})();
`;

const PAGE_HEADERS={'Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
  'X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"};

/** Handles /api/glows, /api/admin/lines, /admin/lines and /admin/lines.js. Returns null for every other path. */
export async function handleGlowsApi(request:Request,env:GlowsEnv):Promise<Response|null> {
  const url=new URL(request.url);
  const path=url.pathname.replace(/\/+$/,'');
  if(![GLOWS_PATH,LINES_ADMIN_PATH,LINES_ADMIN_PAGE,LINES_ADMIN_SCRIPT].includes(path))return null;
  const db=env.PLEDGES_DB;

  if(path===LINES_ADMIN_PAGE||path===LINES_ADMIN_SCRIPT) {
    if(request.method!=='GET'&&request.method!=='HEAD')return new Response('Method not allowed',{status:405,headers:{...PAGE_HEADERS,Allow:'GET'}});
    const script=path===LINES_ADMIN_SCRIPT;
    return new Response(script?ADMIN_JS:ADMIN_HTML,{status:200,headers:{...PAGE_HEADERS,'Content-Type':script?'text/javascript; charset=utf-8':'text/html; charset=utf-8'}});
  }

  if(path===GLOWS_PATH) {
    const headers={...PUBLIC_READ,'Cache-Control':'public, max-age=60, s-maxage=300'};
    if(request.method==='OPTIONS')return new Response(null,{status:204,headers:{...PUBLIC_READ,'Access-Control-Max-Age':'86400'}});
    if(request.method!=='GET'&&request.method!=='HEAD')return json({error:'method_not_allowed'},405,{...PUBLIC_READ,Allow:'GET'});
    const unavailable=()=>json({months:[],error:'unavailable'},503,{...PUBLIC_READ,'Cache-Control':'no-store'});
    if(!db)return unavailable();
    try {
      const cache=request.method==='GET'?(globalThis as {caches?:{default?:Cache}}).caches?.default:undefined;
      // One cache entry whatever the query string.
      const cacheKey=new Request(`${url.origin}${GLOWS_PATH}`,{method:'GET'});
      if(cache){const hit=await cache.match(cacheKey);if(hit)return hit;}
      const response=json({months:await readGlows(db)},200,headers);
      if(cache)await cache.put(cacheKey,response.clone());
      return response;
    } catch(error) {
      console.error('Glows unavailable:',error instanceof Error?error.message:'unknown');
      return unavailable();
    }
  }

  // Admin API
  const headers={'Cache-Control':'no-store','X-Robots-Tag':'noindex'};
  if(!await adminAllowed(request,env.ADMIN_KEY))return json({error:'not_found'},404,headers);
  if(!db)return json({error:'unavailable'},503,headers);
  try {
    if(request.method==='GET') {
      const status=url.searchParams.get('status')||'pending';
      const month=url.searchParams.get('month');
      if(status!=='all'&&!(LINE_STATUSES as readonly string[]).includes(status))return json({error:'invalid_status'},400,headers);
      if(month!==null&&!isMonth(month))return json({error:'invalid_month'},400,headers);
      const {results}=await db.prepare('SELECT id, month, text, lang, country, city, status FROM glow_lines WHERE (? = \'all\' OR status = ?) AND (? IS NULL OR month = ?) ORDER BY id DESC LIMIT 2000')
        .bind(status,status,month,month).all<{id:number;month:string;text:string;lang:string;country:string;city:string|null;status:string}>();
      const extra:Record<string,string>=url.searchParams.get('download')==='1'?{'Content-Disposition':`attachment; filename="lines-${status}.json"`}:{};
      return json({lines:results.map((row)=>({...row,id:Number(row.id)}))},200,{...headers,...extra});
    }
    const id=Number(url.searchParams.get('id'));
    if(!Number.isInteger(id)||id<1)return json({error:'invalid_id'},400,headers);
    if(request.method==='PATCH') {
      const status=url.searchParams.get('status')||'';
      if(!(LINE_STATUSES as readonly string[]).includes(status))return json({error:'invalid_status'},400,headers);
      const result=await db.prepare('UPDATE glow_lines SET status = ? WHERE id = ?').bind(status,id).run() as {meta?:{changes?:number};changes?:number};
      return json({updated:Number(result?.meta?.changes??result?.changes??0)},200,headers);
    }
    if(request.method==='DELETE') {
      const result=await db.prepare('DELETE FROM glow_lines WHERE id = ?').bind(id).run() as {meta?:{changes?:number};changes?:number};
      return json({deleted:Number(result?.meta?.changes??result?.changes??0)},200,headers);
    }
    return json({error:'method_not_allowed'},405,{...headers,Allow:'GET, PATCH, DELETE'});
  } catch(error) {
    console.error('Lines admin unavailable:',error instanceof Error?error.message:'unknown');
    return json({error:'unavailable'},503,headers);
  }
}
