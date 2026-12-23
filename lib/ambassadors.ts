/**
 * Ambassador applications (roama.tech/events, Kerem 23 Dec 2026). Website only, adults only. Same privacy level as lib/prereg.ts:
 * no cookie, no IP stored, Turnstile, allowed origins, daily-salted per-network rate limit.
 *
 * Off by default: every path answers 404 until AMBASSADORS_ENABLED="true". It collects new personal data, so production stays
 * off until the privacy text covers it (Kerem decides). Staging has it on.
 *
 * POST /api/ambassadors {role, country, city, email, adult:true, conduct:true, safety:true, marketing?, lang, token}
 *   -> {ok:true, code:"EL-<country>-<number>", status:"in_review"}. All three boxes must be exactly true. Any other key = 400.
 *   No name and nothing about children is asked. A second application from the same address is a new row with its own code, so
 *   the answer never says whether an address is already known.
 * Admin (X-Admin-Key = ADMIN_KEY, else 404):
 *   GET    /api/admin/ambassadors[?status=][&format=csv] -> applications
 *   POST   /api/admin/ambassadors {code, status}         -> in_review | approved | rejected (never automatic)
 *   DELETE /api/admin/ambassadors?email=<addr>           -> {deleted:n}
 * Retention (PROPOSAL, Kerem decides): at the latest 31 Dec 2027, like the other lists (cron + every request).
 */
import {PLEDGE_COUNTRIES,PLEDGE_LANGS,dailyNetworkKey,hitRateLimit,json,originAllowed,verifyTurnstile,type D1Like} from './pledges';
import {adminAllowed,cleanText} from './hosts';
import {csvCell,listCountry,normalizeEmail,type ListsDeps,type ListsEnv} from './lists';

export const AMBASSADORS_PATH='/api/ambassadors';
export const AMBASSADORS_ADMIN_PATH='/api/admin/ambassadors';
export const AMBASSADOR_ROLES=['ambassador','captain'] as const;
export const AMBASSADOR_STATUSES=['in_review','approved','rejected'] as const;
export const AMBASSADOR_RATE_LIMIT_PER_DAY=5;
export const AMBASSADOR_CITY_MAX=60;
export const AMBASSADORS_DELETE_AT=Date.parse('2028-01-01T00:00:00Z');

export interface AmbassadorsEnv extends ListsEnv {AMBASSADORS_ENABLED?:string}
export interface AmbassadorInput {role:typeof AMBASSADOR_ROLES[number];country:string;city:string;email:string;marketing:boolean;lang:string;token:string}

export function parseAmbassadorBody(body:unknown):{ok:true;value:AmbassadorInput}|{ok:false;error:string} {
  if(!body||typeof body!=='object'||Array.isArray(body))return {ok:false,error:'invalid_body'};
  const record=body as Record<string,unknown>;
  const allowed=new Set(['role','country','city','email','adult','conduct','safety','marketing','lang','token']);
  if(Object.keys(record).some((key)=>!allowed.has(key)))return {ok:false,error:'unexpected_field'};
  if(record.adult!==true)return {ok:false,error:'adult_required'};
  if(record.conduct!==true)return {ok:false,error:'conduct_required'};
  if(record.safety!==true)return {ok:false,error:'safety_required'};
  if(record.marketing!==undefined&&typeof record.marketing!=='boolean')return {ok:false,error:'invalid_marketing'};
  if(typeof record.role!=='string'||!(AMBASSADOR_ROLES as readonly string[]).includes(record.role))return {ok:false,error:'invalid_role'};
  const country=typeof record.country==='string'?record.country.trim().toUpperCase():'';
  if(!PLEDGE_COUNTRIES.has(country))return {ok:false,error:'invalid_country'};
  const city=cleanText(record.city,AMBASSADOR_CITY_MAX);
  if(!city)return {ok:false,error:'invalid_city'};
  const email=normalizeEmail(record.email);
  if(!email)return {ok:false,error:'invalid_email'};
  if(typeof record.lang!=='string'||!(PLEDGE_LANGS as readonly string[]).includes(record.lang))return {ok:false,error:'invalid_lang'};
  if(typeof record.token!=='string'||!record.token||record.token.length>2048)return {ok:false,error:'missing_token'};
  return {ok:true,value:{role:record.role as AmbassadorInput['role'],country,city,email,marketing:record.marketing===true,lang:record.lang,token:record.token}};
}

export async function purgeAmbassadors(db:D1Like,now:Date):Promise<void> {
  if(now.getTime()<AMBASSADORS_DELETE_AT)return;
  await db.prepare('DELETE FROM ambassadors').run();
}

interface AmbassadorRow {code:string;role:string;country:string;city:string;email:string;lang:string;marketing:number;send_hold:string|null;status:string;created:string;reviewed:string|null}
const COLUMNS=['code','role','country','city','email','lang','marketing','send_hold','status','created','reviewed'] as const;
export const ambassadorsCsv=(rows:AmbassadorRow[])=>`${[COLUMNS.join(','),...rows.map((row)=>COLUMNS.map((column)=>csvCell(String(row[column]??''))).join(','))].join('\n')}\n`;

/** Handles /api/ambassadors and /api/admin/ambassadors. Returns null for every other path. */
export async function handleAmbassadorsApi(request:Request,env:AmbassadorsEnv,deps:ListsDeps={}):Promise<Response|null> {
  const url=new URL(request.url);
  const path=url.pathname.replace(/\/+$/,'');
  if(path!==AMBASSADORS_PATH&&path!==AMBASSADORS_ADMIN_PATH)return null;
  if(env.AMBASSADORS_ENABLED!=='true')return json({error:'not_found'},404,{'Cache-Control':'no-store'});
  const now=deps.now?deps.now():new Date();
  const db=env.PLEDGES_DB;

  if(path===AMBASSADORS_ADMIN_PATH) {
    const headers={'Cache-Control':'no-store'};
    if(!await adminAllowed(request,env.ADMIN_KEY))return json({error:'not_found'},404,headers);
    if(!db)return json({error:'unavailable'},503,headers);
    try {
      await purgeAmbassadors(db,now);
      if(request.method==='GET') {
        const status=url.searchParams.get('status');
        if(status!==null&&!(AMBASSADOR_STATUSES as readonly string[]).includes(status))return json({error:'invalid_status'},400,headers);
        const statement=db.prepare(`SELECT ${COLUMNS.join(', ')} FROM ambassadors ${status?'WHERE status = ?':''} ORDER BY created, code`);
        const {results}=await (status?statement.bind(status):statement).all<AmbassadorRow>();
        if(url.searchParams.get('format')==='csv')return new Response(ambassadorsCsv(results),{status:200,headers:{...headers,'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="ambassadors.csv"'}});
        return json({applications:results},200,headers);
      }
      if(request.method==='POST') {
        let body:{code?:unknown;status?:unknown};
        try {body=await request.json();} catch {return json({error:'invalid_json'},400,headers);}
        if(!body||typeof body.code!=='string'||!(AMBASSADOR_STATUSES as readonly string[]).includes(String(body.status)))return json({error:'invalid_body'},400,headers);
        await db.prepare('UPDATE ambassadors SET status = ?, reviewed = ? WHERE code = ?').bind(body.status,now.toISOString().slice(0,10),body.code).run();
        const row=await db.prepare('SELECT code, status FROM ambassadors WHERE code = ?').bind(body.code).first();
        return row?json(row,200,headers):json({error:'not_found'},404,headers);
      }
      if(request.method==='DELETE') {
        const email=normalizeEmail(url.searchParams.get('email'));
        if(!email)return json({error:'invalid_email'},400,headers);
        const before=await db.prepare('SELECT COUNT(*) AS n FROM ambassadors WHERE email = ?').bind(email).first<{n:number}>();
        await db.prepare('DELETE FROM ambassadors WHERE email = ?').bind(email).run();
        return json({deleted:Number(before?.n||0)},200,headers);
      }
      return json({error:'method_not_allowed'},405,{...headers,Allow:'GET, POST, DELETE'});
    } catch(error) {
      console.error('Ambassador admin unavailable:',error instanceof Error?error.message:'unknown');
      return json({error:'unavailable'},503,headers);
    }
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
  const parsed=parseAmbassadorBody(body);
  if(!parsed.ok)return json({error:parsed.error},400,cors);
  try {
    // A missing migration fails closed before a rate-limit try or a Turnstile call is spent.
    await db.prepare('SELECT 1 FROM ambassadors LIMIT 1').first();
    const key=await dailyNetworkKey(env.PLEDGE_HASH_SECRET,`ambassadors:${request.headers.get('CF-Connecting-IP')||'unknown'}`,now);
    if(!await hitRateLimit(db,key,now,AMBASSADOR_RATE_LIMIT_PER_DAY))return json({error:'rate_limited'},429,{...cors,'Retry-After':'3600'});
    const check=await verifyTurnstile(parsed.value.token,env.TURNSTILE_SECRET_KEY,deps.fetcher);
    const expected=(env.TURNSTILE_EXPECTED_HOSTNAMES||'').split(',').map((host)=>host.trim()).filter(Boolean);
    if(!check.success||(expected.length&&!expected.includes(check.hostname||'')))return json({error:'verification_failed'},403,cors);
    await purgeAmbassadors(db,now);
    if(now.getTime()>=AMBASSADORS_DELETE_AT)return json({error:'closed'},410,cors);
    const {role,country,city,email,marketing,lang}=parsed.value;
    const edge=listCountry(request,env);
    const hold=edge==='TR'?'iys':edge==='CA'?'casl':null;
    const seq=await db.prepare('INSERT INTO ambassador_seq (country, n) VALUES (?, 1) ON CONFLICT (country) DO UPDATE SET n = n + 1 RETURNING n').bind(country).first<{n:number}>();
    if(!seq)throw new Error('no application number');
    const code=`EL-${country}-${seq.n}`;
    await db.prepare("INSERT INTO ambassadors (code, role, country, city, email, lang, marketing, send_hold, status, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'in_review', ?)")
      .bind(code,role,country,city,email,lang,marketing?1:0,hold,now.toISOString().slice(0,10)).run();
    return json({ok:true,code,status:'in_review'},200,cors);
  } catch(error) {
    console.error('Ambassador application failed:',error instanceof Error?error.message:'unknown');
    return json({error:'unavailable'},503,cors);
  }
}
