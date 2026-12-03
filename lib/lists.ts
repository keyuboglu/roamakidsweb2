/**
 * Website email lists (roama.tech, Kerem 1 Dec 2026). Collected on the WEBSITE only, never in the Kids-category app.
 * Every list is separate: a grown-up opts in to one list with one required consent tick; nobody is added to a list they did
 * not opt into and nothing is copied from pledges, hosts or another list.
 *
 * Lists (LIST_CONFIGS):
 * - grownups: "ROAMA for grown-ups" waitlist (roama.tech/grown-ups). POST /api/grownups, admin /api/admin/grownups.
 *   Extra field: marketing (separate, optional, unchecked-by-default news consent).
 * - events:   "next event" list (roama.tech/events, Kerem 1 Dec). POST /api/lists/events, admin /api/admin/lists/events (NOT /api/events: that is the Signal Quest anonymous analytics route).
 *
 * POST {email, consent:true, lang, src?, token[, marketing]}: allowed origins only (PLEDGE_ALLOWED_ORIGINS), Turnstile,
 * per-network daily limit (same daily-salted HMAC key and pledge_rate table as pledges/hosts, own key space per list, rows
 * deleted after 24 h), email validation (<= 254 chars), consent must be exactly true, no other field. The email is stored
 * trimmed + lower-cased together with email_hash = HMAC-SHA-256(PLEDGE_HASH_SECRET, "<list>-email:" + email), both UNIQUE.
 * A duplicate gets the SAME 200 answer as a new entry (no enumeration).
 * Stored per row: id, email, email_hash, lang, src (closed vocabulary per list, else 'other' / 'direct'), country ('TR' |
 * 'other' only, from request.cf.country), send_hold, created (UTC day) [+ marketing for grown-ups]. Nothing else.
 *
 * Türkiye (Kerem 1 Dec, both lists): İYS (the Turkish commercial e-message registry) registration is pending. Sign-ups from
 * Türkiye ARE stored (with the consent) but flagged send_hold = 'iys': they are never exported for sending while the env
 * flag IYS_READY is not "true". When Kerem completes İYS and sets IYS_READY=true, the default exports include them.
 * Older grown-ups rows from Türkiye (before migration 0007) have no email (counted only) and stay that way.
 * Staging only: GROWNUPS_COUNTRY_TEST_HEADER="true" lets the X-Test-Country header simulate a country (E2E, both lists).
 *
 * Admin (header X-Admin-Key = worker secret ADMIN_KEY, >= 32 chars; without it every admin path answers 404):
 *   GET    /api/admin/<list>                         -> counts only (total, country, held, lang, src, days[, marketing])
 *   GET    /api/admin/<list>?format=csv              -> CSV of sendable rows (held rows excluded)
 *   GET    /api/admin/<list>?format=csv&include_held=1 -> CSV including held rows (column "held" says which)
 *   DELETE /api/admin/<list>?email=<addr>            -> {deleted:0|1} (deletion requests; also finds a row by its email_hash)
 * Unsubscribe (no login): POST /api/lists/unsubscribe with list, e (email) and t = unsubscribeToken(list, email), either as
 * JSON body (the roama.tech/unsubscribe page) or as query parameters (RFC 8058 one-click "List-Unsubscribe-Post"). A valid
 * token deletes that address from that list only; the answer is {ok:true} whether or not it was on the list.
 * The CSV carries both links per row (unsubscribe_url for the email body, one_click_url for the List-Unsubscribe header).
 * list=prereg (monthly event pre-registration, lib/prereg.ts, Kerem 3 Dec): same token scheme over "prereg" + email; a valid
 * token deletes that address from EVERY pre-registered event (the token names no event, so one link always stops all mail).
 *
 * Retention (PROPOSAL, Kerem decides): grown-ups as before (after the one email, at the latest 31 Dec 2027); events until
 * unsubscribe, at the latest 31 Dec 2027. From the date on, the daily cron and every request delete all rows of that list.
 */
import {PLEDGE_LANGS,normalizeCountry,dailyNetworkKey,hitRateLimit,json,originAllowed,verifyTurnstile,type D1Like} from './pledges';
import {adminAllowed,type HostEnv} from './hosts';

export type ListName='grownups'|'events';
/** Names an unsubscribe token can cover: the two lists plus the monthly event pre-registration (lib/prereg.ts, Kerem 3 Dec). */
export type TokenListName=ListName|'prereg';
export const PREREG_LIST='prereg';
export interface ListConfig {
  name:ListName;
  /** D1 table (fixed strings, never user input). */
  table:'grownups'|'events_list';
  path:string;
  adminPath:string;
  /** Closed source vocabulary; empty = 'direct', anything else = 'other'. */
  sources:readonly string[];
  /** Grown-ups only: the separate, optional news consent. */
  marketing:boolean;
  /** Events list only (Kerem 3 Dec): the optional country the person picks in the form (ISO2 or 'none'). */
  chosenCountry?:boolean;
  rateLimitPerDay:number;
  deleteAt:number;
  csvFile:string;
}

export const LISTS_EMAIL_MAX=254;
/** End of 31 December 2027 (UTC): proposed latest deletion date for both lists (Kerem's decision pending). */
const END_2027=Date.parse('2028-01-01T00:00:00Z');
export const LIST_CONFIGS:Record<ListName,ListConfig>={
  grownups:{name:'grownups',table:'grownups',path:'/api/grownups',adminPath:'/api/admin/grownups',sources:['home','great-signal','direct'],marketing:true,rateLimitPerDay:5,deleteAt:END_2027,csvFile:'grownups-waitlist.csv'},
  events:{name:'events',table:'events_list',path:'/api/lists/events',adminPath:'/api/admin/lists/events',sources:['home','great-signal','pledge','direct'],marketing:false,chosenCountry:true,rateLimitPerDay:5,deleteAt:END_2027,csvFile:'events-list.csv'},
};
export const LIST_NAMES=Object.keys(LIST_CONFIGS) as ListName[];
export const UNSUBSCRIBE_PATH='/api/lists/unsubscribe';
/** The site page an email links to (env LISTS_UNSUBSCRIBE_PAGE overrides it on staging). */
export const DEFAULT_UNSUBSCRIBE_PAGE='https://roama.tech/unsubscribe';
const EMAIL=/^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[a-z]{2,}$/i;

export interface ListInput {email:string;lang:string;src:string;token:string;marketing:boolean;chosenCountry:string}
export interface ListsEnv extends HostEnv {GROWNUPS_COUNTRY_TEST_HEADER?:string;IYS_READY?:string;LISTS_UNSUBSCRIBE_PAGE?:string}
export interface ListsDeps {now?:()=>Date;fetcher?:typeof fetch;id?:()=>string}

const hex=(buffer:ArrayBuffer)=>[...new Uint8Array(buffer)].map((byte)=>byte.toString(16).padStart(2,'0')).join('');
async function hmac(secret:string,message:string):Promise<string> {
  const encoder=new TextEncoder();
  const key=await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return hex(await crypto.subtle.sign('HMAC',key,encoder.encode(message)));
}

/** Keyed hash of the normalised email, per list (de-duplication; finds counted-only rows on deletion). */
export const listEmailHash=(secret:string,list:TokenListName,email:string)=>hmac(secret,`${list}-email:${email}`);
/** Unsubscribe token: HMAC of list + normalised email (32 hex chars = 128 bits), no login needed. */
export const unsubscribeToken=async(secret:string,list:TokenListName,email:string)=>(await hmac(secret,`unsubscribe:${list}:${email}`)).slice(0,32);

/** 'TR' (Türkiye) or 'CA' (Canada, Kerem 3 Dec) from Cloudflare, else 'other' (only this is stored, never the real country). */
export function listCountry(request:Request,env:ListsEnv):'TR'|'CA'|'other' {
  const test=env.GROWNUPS_COUNTRY_TEST_HEADER==='true'?request.headers.get('X-Test-Country'):null;
  const country=test||(request as Request&{cf?:{country?:string}}).cf?.country||'';
  const upper=country.toUpperCase();
  return upper==='TR'?'TR':upper==='CA'?'CA':'other';
}

/** True once Kerem has completed İYS and set IYS_READY=true: rows held for İYS are then sendable. */
export const iysReady=(env:ListsEnv)=>env.IYS_READY==='true';

/** Trimmed, lower-cased, <= 254 chars, one simple address shape; null when invalid. */
export function normalizeEmail(value:unknown):string|null {
  if(typeof value!=='string')return null;
  const email=value.normalize('NFC').trim().toLowerCase();
  if(!email||email.length>LISTS_EMAIL_MAX||!EMAIL.test(email))return null;
  return email;
}

export function normalizeListSource(list:ListConfig,value:unknown):string {
  if(value===undefined||value===null||value==='')return 'direct';
  return typeof value==='string'&&list.sources.includes(value)?value:'other';
}

export function parseListBody(list:ListConfig,body:unknown):{ok:true;value:ListInput}|{ok:false;error:string} {
  if(!body||typeof body!=='object'||Array.isArray(body))return {ok:false,error:'invalid_body'};
  const record=body as Record<string,unknown>;
  const allowed=new Set(['email','consent','lang','src','token',...(list.marketing?['marketing']:[]),...(list.chosenCountry?['country']:[])]);
  if(Object.keys(record).some((key)=>!allowed.has(key)))return {ok:false,error:'unexpected_field'};
  const email=normalizeEmail(record.email);
  if(!email)return {ok:false,error:'invalid_email'};
  if(record.consent!==true)return {ok:false,error:'consent_required'};
  if(record.marketing!==undefined&&typeof record.marketing!=='boolean')return {ok:false,error:'invalid_marketing'};
  if(typeof record.lang!=='string'||!(PLEDGE_LANGS as readonly string[]).includes(record.lang))return {ok:false,error:'invalid_lang'};
  if(typeof record.token!=='string'||!record.token||record.token.length>2048)return {ok:false,error:'missing_token'};
  let chosenCountry='none';
  if(list.chosenCountry&&record.country!==undefined) {
    const value=normalizeCountry(record.country);
    if(value===null)return {ok:false,error:'invalid_country'};
    chosenCountry=value;
  }
  return {ok:true,value:{email,lang:record.lang,src:normalizeListSource(list,record.src),token:record.token,marketing:record.marketing===true,chosenCountry}};
}

/** Deletes the whole list once the (proposed) retention date has passed. */
export async function purgeList(list:ListConfig,db:D1Like,now:Date):Promise<void> {
  if(now.getTime()<list.deleteAt)return;
  await db.prepare(`DELETE FROM ${list.table}`).run();
}

/** SQL condition for rows that must not be sent to yet (İYS pending). */
// İYS rows are released by IYS_READY=true; Canada rows ('casl', Kerem 3 Dec: "we keep your email but send nothing for now")
// stay held until a separate decision (no env switch yet).
const heldSql=(env:ListsEnv)=>iysReady(env)?"(send_hold IS NOT NULL AND send_hold <> 'iys')":'send_hold IS NOT NULL';

export interface ListSummary {
  list:ListName;total:number;country:{TR:number;CA:number;other:number};
  /** Rows stored with an email but not sendable yet (İYS pending); 0 once IYS_READY=true. */
  held:number;
  /** Rows with an email that the default CSV exports. */
  sendable:number;
  /** Older grown-ups rows from Türkiye without an email (before migration 0007). */
  countedOnly:number;
  iysReady:boolean;lang:Record<string,number>;src:Record<string,number>;marketing?:number;chosenCountry?:Record<string,number>;days:Array<{day:string;count:number}>;
}
export async function readListSummary(list:ListConfig,db:D1Like,env:ListsEnv):Promise<ListSummary> {
  const t=list.table;
  const group=async(column:'lang'|'src'|'country')=>{
    const {results}=await db.prepare(`SELECT ${column} AS bucket, COUNT(*) AS count FROM ${t} GROUP BY ${column} ORDER BY ${column}`).all<{bucket:string;count:number}>();
    return Object.fromEntries(results.map((row)=>[row.bucket,Number(row.count)]));
  };
  const count=async(where:string)=>Number((await db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE ${where}`).first<{n:number}>())?.n||0);
  const {results:days}=await db.prepare(`SELECT created AS day, COUNT(*) AS count FROM ${t} GROUP BY created ORDER BY created`).all<{day:string;count:number}>();
  const country=await group('country');
  const summary:ListSummary={
    list:list.name,total:await count('1'),country:{TR:country.TR||0,CA:country.CA||0,other:country.other||0},
    held:await count(`email IS NOT NULL AND ${heldSql(env)}`),sendable:await count(`email IS NOT NULL AND NOT (${heldSql(env)})`),
    countedOnly:await count('email IS NULL'),iysReady:iysReady(env),lang:await group('lang'),src:await group('src'),
    days:days.map((row)=>({day:row.day,count:Number(row.count)})),
  };
  if(list.marketing)summary.marketing=await count('marketing = 1');
  if(list.chosenCountry) {
    const {results}=await db.prepare(`SELECT COALESCE(chosen_country,'none') AS bucket, COUNT(*) AS count FROM ${t} GROUP BY bucket ORDER BY bucket`).all<{bucket:string;count:number}>();
    summary.chosenCountry=Object.fromEntries(results.map((row)=>[row.bucket,Number(row.count)]));
  }
  return summary;
}

/** CSV with a guard against spreadsheet formulas (a cell starting with = + - @ gets a leading apostrophe). */
export const csvCell=(value:string)=>{
  const safe=/^[=+\-@\t\r]/.test(value)?`'${value}`:value;
  return /[",\n\r]/.test(safe)?`"${safe.replace(/"/g,'""')}"`:safe;
};

/** Both unsubscribe links for one address: the roama.tech page (email body) and the worker one-click URL (header). */
export async function unsubscribeLinks(list:TokenListName,email:string,lang:string,secret:string,env:ListsEnv,workerOrigin:string) {
  const token=await unsubscribeToken(secret,list,email);
  const query=new URLSearchParams({list,e:email,t:token});
  const page=new URL(env.LISTS_UNSUBSCRIBE_PAGE||DEFAULT_UNSUBSCRIBE_PAGE);
  // "hl", not "lang": roama.tech treats ?lang= as its language redirect.
  page.search=new URLSearchParams({list,e:email,t:token,hl:lang}).toString();
  return {page:page.toString(),oneClick:`${workerOrigin}${UNSUBSCRIBE_PATH}?${query.toString()}`};
}

export async function listCsv(list:ListConfig,db:D1Like,env:ListsEnv,opts:{includeHeld:boolean;secret:string;workerOrigin:string}):Promise<string> {
  const where=opts.includeHeld?'email IS NOT NULL':`email IS NOT NULL AND NOT (${heldSql(env)})`;
  const marketing=list.marketing?', marketing':'';
  const {results}=await db.prepare(`SELECT email, lang, src${marketing}, country, (${heldSql(env)}) AS held, created FROM ${list.table} WHERE ${where} ORDER BY created, email`)
    .all<{email:string;lang:string;src:string;marketing?:number;country:string;held:number;created:string}>();
  const header=['email','lang','src',...(list.marketing?['marketing']:[]),'country','held','created','unsubscribe_url','one_click_url'];
  const lines=[];
  for(const row of results) {
    const links=await unsubscribeLinks(list.name,row.email,row.lang,opts.secret,env,opts.workerOrigin);
    lines.push([row.email,row.lang,row.src,...(list.marketing?[row.marketing?'1':'0']:[]),row.country,row.held?'1':'0',row.created,links.page,links.oneClick].map(csvCell).join(','));
  }
  return `${header.join(',')}\n${lines.map((line)=>`${line}\n`).join('')}`;
}

export async function handleListApi(list:ListConfig,request:Request,env:ListsEnv,deps:ListsDeps={}):Promise<Response|null> {
  const url=new URL(request.url);
  const path=url.pathname.replace(/\/+$/,'');
  if(path!==list.path&&path!==list.adminPath)return null;
  const now=deps.now?deps.now():new Date();
  const db=env.PLEDGES_DB;

  if(path===list.adminPath) {
    const headers={'Cache-Control':'no-store'};
    if(!await adminAllowed(request,env.ADMIN_KEY))return json({error:'not_found'},404,headers);
    if(!db)return json({error:'unavailable'},503,headers);
    await purgeList(list,db,now);
    if(request.method==='GET') {
      if(url.searchParams.get('format')==='csv') {
        if(!env.PLEDGE_HASH_SECRET)return json({error:'unavailable'},503,headers);
        const csv=await listCsv(list,db,env,{includeHeld:url.searchParams.get('include_held')==='1',secret:env.PLEDGE_HASH_SECRET,workerOrigin:url.origin});
        return new Response(csv,{status:200,headers:{...headers,'Content-Type':'text/csv; charset=utf-8','Content-Disposition':`attachment; filename="${list.csvFile}"`}});
      }
      return json(await readListSummary(list,db,env),200,headers);
    }
    if(request.method==='DELETE') {
      const email=normalizeEmail(url.searchParams.get('email'));
      if(!email)return json({error:'invalid_email'},400,headers);
      if(!env.PLEDGE_HASH_SECRET)return json({error:'unavailable'},503,headers);
      return json({deleted:await deleteFromList(list,db,env.PLEDGE_HASH_SECRET,email)},200,headers);
    }
    return json({error:'method_not_allowed'},405,{...headers,Allow:'GET, DELETE'});
  }

  const origin=request.headers.get('Origin');
  const allowed=originAllowed(origin,env.PLEDGE_ALLOWED_ORIGINS);
  const cors:Record<string,string>=allowed&&origin?{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST','Access-Control-Allow-Headers':'Content-Type',Vary:'Origin','Cache-Control':'no-store'}:{'Cache-Control':'no-store',Vary:'Origin'};
  if(request.method==='OPTIONS')return new Response(null,{status:allowed?204:403,headers:{...cors,'Access-Control-Max-Age':'86400'}});
  if(request.method!=='POST')return json({error:'method_not_allowed'},405,{...cors,Allow:'POST'});
  if(!allowed)return json({error:'origin_not_allowed'},403,cors);
  if(!db||!env.TURNSTILE_SECRET_KEY||!env.PLEDGE_HASH_SECRET||env.PLEDGE_HASH_SECRET.length<32)return json({error:'unavailable'},503,cors);
  if(Number(request.headers.get('Content-Length')||0)>4096)return json({error:'too_large'},413,cors);
  let body:unknown;
  try {
    const text=await request.text();
    if(text.length>4096)return json({error:'too_large'},413,cors);
    body=JSON.parse(text);
  } catch {return json({error:'invalid_json'},400,cors);}
  const parsed=parseListBody(list,body);
  if(!parsed.ok)return json({error:parsed.error},400,cors);
  try {
    const key=await dailyNetworkKey(env.PLEDGE_HASH_SECRET,`${list.name}:${request.headers.get('CF-Connecting-IP')||'unknown'}`,now);
    if(!await hitRateLimit(db,key,now,list.rateLimitPerDay))return json({error:'rate_limited'},429,{...cors,'Retry-After':'3600'});
    const check=await verifyTurnstile(parsed.value.token,env.TURNSTILE_SECRET_KEY,deps.fetcher);
    const expected=(env.TURNSTILE_EXPECTED_HOSTNAMES||'').split(',').map((host)=>host.trim()).filter(Boolean);
    if(!check.success||(expected.length&&!expected.includes(check.hostname||'')))return json({error:'verification_failed'},403,cors);
    await purgeList(list,db,now);
    if(now.getTime()<list.deleteAt) {
      const {email,lang,src,marketing,chosenCountry}=parsed.value;
      const country=listCountry(request,env);
      const hash=await listEmailHash(env.PLEDGE_HASH_SECRET,list.name,email);
      // Türkiye: stored with the consent, but held for İYS (never exported for sending until IYS_READY=true).
      // Canada: stored with the consent, held ('casl'); nothing is sent for now (Kerem 3 Dec).
      const hold=country==='TR'?'iys':country==='CA'?'casl':null;
      const id=deps.id?deps.id():crypto.randomUUID();
      const day=now.toISOString().slice(0,10);
      // ON CONFLICT DO NOTHING (email or email_hash): an address already on the list is not touched and the answer is the same.
      if(list.marketing) {
        await db.prepare(`INSERT INTO ${list.table} (id, email, email_hash, lang, src, country, marketing, send_hold, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
          .bind(id,email,hash,lang,src,country,marketing?1:0,hold,day).run();
      } else {
        await db.prepare(`INSERT INTO ${list.table} (id, email, email_hash, lang, src, country, chosen_country, send_hold, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
          .bind(id,email,hash,lang,src,country,chosenCountry,hold,day).run();
      }
    }
    return json({ok:true},200,cors);
  } catch(error) {
    console.error(`List entry failed (${list.name}):`,error instanceof Error?error.message:'unknown');
    return json({error:'unavailable'},503,cors);
  }
}

/** Pre-registration (lib/prereg.ts): deletes one address from every event, or from one event; returns the rows removed. */
export async function deleteFromPrereg(db:D1Like,secret:string,email:string,event?:string|null):Promise<number> {
  const hash=await listEmailHash(secret,PREREG_LIST,email);
  const where=event?'event = ? AND (email = ? OR email_hash = ?)':'(email = ? OR email_hash = ?)';
  const values=event?[event,email,hash]:[email,hash];
  const before=await db.prepare(`SELECT COUNT(*) AS n FROM prereg WHERE ${where}`).bind(...values).first<{n:number}>();
  await db.prepare(`DELETE FROM prereg WHERE ${where}`).bind(...values).run();
  return Number(before?.n||0);
}

/** Deletes one address (by email or its keyed hash) from one list; returns how many rows went (0 or 1). */
export async function deleteFromList(list:ListConfig,db:D1Like,secret:string,email:string):Promise<number> {
  const hash=await listEmailHash(secret,list.name,email);
  const before=await db.prepare(`SELECT COUNT(*) AS n FROM ${list.table} WHERE email = ? OR email_hash = ?`).bind(email,hash).first<{n:number}>();
  await db.prepare(`DELETE FROM ${list.table} WHERE email = ? OR email_hash = ?`).bind(email,hash).run();
  return Number(before?.n||0);
}

const timingSafeEqual=(a:string,b:string)=>{
  if(a.length!==b.length)return false;
  let diff=0;
  for(let index=0;index<a.length;index+=1)diff|=a.charCodeAt(index)^b.charCodeAt(index);
  return diff===0;
};

/**
 * POST /api/lists/unsubscribe: list + e (email) + t (token) from the JSON body (roama.tech/unsubscribe button) or the query
 * string (RFC 8058 one-click POST from the mail app, body "List-Unsubscribe=One-Click"). GET is refused on purpose, so a link
 * scanner opening the URL never unsubscribes anybody. No origin check: the token is the proof; CORS only for allowed origins.
 */
export async function handleListsUnsubscribe(request:Request,env:ListsEnv):Promise<Response|null> {
  const url=new URL(request.url);
  if(url.pathname.replace(/\/+$/,'')!==UNSUBSCRIBE_PATH)return null;
  const origin=request.headers.get('Origin');
  const allowed=originAllowed(origin,env.PLEDGE_ALLOWED_ORIGINS);
  const cors:Record<string,string>=allowed&&origin?{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST','Access-Control-Allow-Headers':'Content-Type',Vary:'Origin','Cache-Control':'no-store'}:{'Cache-Control':'no-store',Vary:'Origin'};
  if(request.method==='OPTIONS')return new Response(null,{status:allowed?204:403,headers:{...cors,'Access-Control-Max-Age':'86400'}});
  if(request.method!=='POST')return json({error:'method_not_allowed'},405,{...cors,Allow:'POST'});
  const db=env.PLEDGES_DB;
  if(!db||!env.PLEDGE_HASH_SECRET||env.PLEDGE_HASH_SECRET.length<32)return json({error:'unavailable'},503,cors);
  if(Number(request.headers.get('Content-Length')||0)>4096)return json({error:'too_large'},413,cors);
  let fields:Record<string,unknown>={list:url.searchParams.get('list'),e:url.searchParams.get('e'),t:url.searchParams.get('t')};
  if((request.headers.get('Content-Type')||'').includes('application/json')) {
    try {
      const text=await request.text();
      if(text.length>4096)return json({error:'too_large'},413,cors);
      const body=JSON.parse(text);
      if(!body||typeof body!=='object'||Array.isArray(body))return json({error:'invalid_body'},400,cors);
      fields=body as Record<string,unknown>;
    } catch {return json({error:'invalid_json'},400,cors);}
  }
  const prereg=fields.list===PREREG_LIST;
  const list=typeof fields.list==='string'&&(LIST_NAMES as string[]).includes(fields.list)?LIST_CONFIGS[fields.list as ListName]:null;
  const email=normalizeEmail(fields.e);
  if((!list&&!prereg)||!email||typeof fields.t!=='string')return json({error:'invalid_link'},400,cors);
  const name:TokenListName=list?list.name:PREREG_LIST;
  if(!timingSafeEqual(fields.t.toLowerCase(),await unsubscribeToken(env.PLEDGE_HASH_SECRET,name,email)))return json({error:'invalid_link'},400,cors);
  try {
    if(list)await deleteFromList(list,db,env.PLEDGE_HASH_SECRET,email);
    else await deleteFromPrereg(db,env.PLEDGE_HASH_SECRET,email);
    return json({ok:true},200,cors);
  } catch(error) {
    console.error('Unsubscribe failed:',error instanceof Error?error.message:'unknown');
    return json({error:'unavailable'},503,cors);
  }
}
