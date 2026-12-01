/**
 * "ROAMA for grown-ups" waitlist (roama.tech/grown-ups, Kerem 1 Dec 2026). Collected on the WEBSITE only, never in the
 * Kids-category app. Grown-ups opt in themselves; nothing is copied from pledges or any other list.
 *
 * - POST /api/grownups {email, consent:true, lang, src?, token}: allowed origins only (PLEDGE_ALLOWED_ORIGINS), Turnstile,
 *   per-network daily limit (same daily-salted HMAC key and pledge_rate table as pledges/hosts, own key space, rows deleted
 *   after 24 h), email validation (<= 254 chars), consent must be exactly true. No other field is accepted (no name, no age,
 *   nothing about children). The email is stored trimmed + lower-cased; UNIQUE(email). A duplicate gets the SAME 200 answer
 *   as a new entry, so the endpoint cannot be used to find out whether an address is on the list.
 * - Stored: id, email, lang, src (closed vocabulary: home | great-signal | direct | other), created (UTC day). Nothing else.
 *   The email is used only to write ONCE when ROAMA for grown-ups opens; no third-party sending is wired up.
 * - Admin (header X-Admin-Key = worker secret ADMIN_KEY, >= 32 chars; without it every admin path answers 404):
 *   GET    /api/admin/grownups              -> {total, lang:{..}, src:{..}, days:[{day,count}]} (counts only, no emails)
 *   GET    /api/admin/grownups?format=csv   -> CSV email,lang,src,created (for the one email / a deletion request)
 *   DELETE /api/admin/grownups?email=<addr> -> {deleted:0|1} (deletion requests; same normalisation as the POST)
 * - Retention (PROPOSAL, Kerem decides): delete the list after the one email is sent, at the latest on 31 December 2027.
 *   From GROWNUPS_DELETE_AT on, the daily cron and every waitlist request delete all rows and nothing new is stored.
 */
import {PLEDGE_LANGS,dailyNetworkKey,hitRateLimit,json,originAllowed,verifyTurnstile,type D1Like} from './pledges';
import {adminAllowed,type HostEnv} from './hosts';

export const GROWNUPS_SOURCES=['home','great-signal','direct'] as const;
export const GROWNUPS_RATE_LIMIT_PER_DAY=5;
export const GROWNUPS_EMAIL_MAX=254;
/** End of 31 December 2027 (UTC): proposed latest deletion date (Kerem's decision pending). */
export const GROWNUPS_DELETE_AT=Date.parse('2028-01-01T00:00:00Z');
const EMAIL=/^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[a-z]{2,}$/i;

export interface GrownupsInput {email:string;lang:string;src:string;token:string}

/** Trimmed, lower-cased, <= 254 chars, one simple address shape; null when invalid. */
export function normalizeEmail(value:unknown):string|null {
  if(typeof value!=='string')return null;
  const email=value.normalize('NFC').trim().toLowerCase();
  if(!email||email.length>GROWNUPS_EMAIL_MAX||!EMAIL.test(email))return null;
  return email;
}

export function normalizeGrownupsSource(value:unknown):string {
  if(value===undefined||value===null||value==='')return 'direct';
  return typeof value==='string'&&(GROWNUPS_SOURCES as readonly string[]).includes(value)?value:'other';
}

export function parseGrownupsBody(body:unknown):{ok:true;value:GrownupsInput}|{ok:false;error:string} {
  if(!body||typeof body!=='object'||Array.isArray(body))return {ok:false,error:'invalid_body'};
  const record=body as Record<string,unknown>;
  const allowed=new Set(['email','consent','lang','src','token']);
  if(Object.keys(record).some((key)=>!allowed.has(key)))return {ok:false,error:'unexpected_field'};
  const email=normalizeEmail(record.email);
  if(!email)return {ok:false,error:'invalid_email'};
  if(record.consent!==true)return {ok:false,error:'consent_required'};
  if(typeof record.lang!=='string'||!(PLEDGE_LANGS as readonly string[]).includes(record.lang))return {ok:false,error:'invalid_lang'};
  if(typeof record.token!=='string'||!record.token||record.token.length>2048)return {ok:false,error:'missing_token'};
  return {ok:true,value:{email,lang:record.lang,src:normalizeGrownupsSource(record.src),token:record.token}};
}

/** Deletes the whole list once the (proposed) retention date has passed. */
export async function purgeGrownups(db:D1Like,now:Date):Promise<void> {
  if(now.getTime()<GROWNUPS_DELETE_AT)return;
  await db.prepare('DELETE FROM grownups').run();
}

export interface GrownupsSummary {total:number;lang:Record<string,number>;src:Record<string,number>;days:Array<{day:string;count:number}>}
export async function readGrownupsSummary(db:D1Like):Promise<GrownupsSummary> {
  const group=async(column:'lang'|'src')=>{
    const {results}=await db.prepare(`SELECT ${column} AS bucket, COUNT(*) AS count FROM grownups GROUP BY ${column} ORDER BY ${column}`).all<{bucket:string;count:number}>();
    return Object.fromEntries(results.map((row)=>[row.bucket,Number(row.count)]));
  };
  const total=await db.prepare('SELECT COUNT(*) AS n FROM grownups').first<{n:number}>();
  const {results:days}=await db.prepare('SELECT created AS day, COUNT(*) AS count FROM grownups GROUP BY created ORDER BY created').all<{day:string;count:number}>();
  return {total:Number(total?.n||0),lang:await group('lang'),src:await group('src'),days:days.map((row)=>({day:row.day,count:Number(row.count)}))};
}

/** CSV with a guard against spreadsheet formulas (a cell starting with = + - @ gets a leading apostrophe). */
const csvCell=(value:string)=>{
  const safe=/^[=+\-@\t\r]/.test(value)?`'${value}`:value;
  return /[",\n\r]/.test(safe)?`"${safe.replace(/"/g,'""')}"`:safe;
};
export async function grownupsCsv(db:D1Like):Promise<string> {
  const {results}=await db.prepare('SELECT email, lang, src, created FROM grownups ORDER BY created, email').all<{email:string;lang:string;src:string;created:string}>();
  return `email,lang,src,created\n${results.map((row)=>[row.email,row.lang,row.src,row.created].map(csvCell).join(',')).join('\n')}${results.length?'\n':''}`;
}

export interface GrownupsDeps {now?:()=>Date;fetcher?:typeof fetch;id?:()=>string}

export async function handleGrownupsApi(request:Request,env:HostEnv,deps:GrownupsDeps={}):Promise<Response|null> {
  const url=new URL(request.url);
  const path=url.pathname.replace(/\/+$/,'');
  if(path!=='/api/grownups'&&path!=='/api/admin/grownups')return null;
  const now=deps.now?deps.now():new Date();
  const db=env.PLEDGES_DB;

  if(path==='/api/admin/grownups') {
    const headers={'Cache-Control':'no-store'};
    if(!await adminAllowed(request,env.ADMIN_KEY))return json({error:'not_found'},404,headers);
    if(!db)return json({error:'unavailable'},503,headers);
    await purgeGrownups(db,now);
    if(request.method==='GET') {
      if(url.searchParams.get('format')==='csv')return new Response(await grownupsCsv(db),{status:200,headers:{...headers,'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="grownups-waitlist.csv"'}});
      return json(await readGrownupsSummary(db),200,headers);
    }
    if(request.method==='DELETE') {
      const email=normalizeEmail(url.searchParams.get('email'));
      if(!email)return json({error:'invalid_email'},400,headers);
      const before=await db.prepare('SELECT COUNT(*) AS n FROM grownups WHERE email = ?').bind(email).first<{n:number}>();
      await db.prepare('DELETE FROM grownups WHERE email = ?').bind(email).run();
      return json({deleted:Number(before?.n||0)},200,headers);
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
  const parsed=parseGrownupsBody(body);
  if(!parsed.ok)return json({error:parsed.error},400,cors);
  try {
    const key=await dailyNetworkKey(env.PLEDGE_HASH_SECRET,`grownups:${request.headers.get('CF-Connecting-IP')||'unknown'}`,now);
    if(!await hitRateLimit(db,key,now,GROWNUPS_RATE_LIMIT_PER_DAY))return json({error:'rate_limited'},429,{...cors,'Retry-After':'3600'});
    const check=await verifyTurnstile(parsed.value.token,env.TURNSTILE_SECRET_KEY,deps.fetcher);
    const expected=(env.TURNSTILE_EXPECTED_HOSTNAMES||'').split(',').map((host)=>host.trim()).filter(Boolean);
    if(!check.success||(expected.length&&!expected.includes(check.hostname||'')))return json({error:'verification_failed'},403,cors);
    await purgeGrownups(db,now);
    if(now.getTime()<GROWNUPS_DELETE_AT) {
      const {email,lang,src}=parsed.value;
      // ON CONFLICT DO NOTHING: an address already on the list is not touched and the answer is the same.
      await db.prepare('INSERT INTO grownups (id, email, lang, src, created) VALUES (?, ?, ?, ?, ?) ON CONFLICT(email) DO NOTHING')
        .bind(deps.id?deps.id():crypto.randomUUID(),email,lang,src,now.toISOString().slice(0,10)).run();
    }
    return json({ok:true},200,cors);
  } catch(error) {
    console.error('Waitlist entry failed:',error instanceof Error?error.message:'unknown');
    return json({error:'unavailable'},503,cors);
  }
}
