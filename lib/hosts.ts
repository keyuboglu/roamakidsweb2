/**
 * The Great Signal "We're hosting too" (web brief §7; P1 on staging by 3 Dec 2026).
 *
 * - POST /api/hosts {name, type?, city, country, website?, email, lang, token}: Turnstile + daily-salted rate limit (shared
 *   pledge_rate table, separate key space). Plain text only (control characters stripped, length limits, http/https
 *   website only); the site always renders with textContent. Every entry starts as `pending`. `type` is optional since the
 *   host kit page (1 Dec: name, city, country, email only); a missing type is stored as "other".
 * - Host kit (1 Dec): every registration gets its own invite code, generated here (makeLeadCode: ASCII slug of the
 *   organisation name, <= 16 chars, + "-" + 4 random base32 chars, "lead-" prefix, <= 30 chars, unique, never derived
 *   from the email). Stored in hosts.lead_code (migration 0004) and returned as `leadCode` in the POST response; the
 *   page turns it into roama.tech/great-signal?src=lead-<code> and a personal poster QR. Pledges with that src are
 *   already counted per src (SOURCE_PATTERNS).
 * - GET /api/hosts: approved entries only, and NOTHING (no count, no list) until at least HOSTS_MIN_PUBLIC are approved.
 *   Public fields: name, type, city, country. The contact email and website are never public.
 * - Admin (header `X-Admin-Key` = worker secret ADMIN_KEY, ≥ 32 chars): GET /api/admin/hosts?status=pending,
 *   POST /api/admin/hosts {id, status: "approved"|"rejected"}, GET /api/admin/pledges (full aggregate breakdown,
 *   per-src and per-lead counts). No admin key configured = every admin path answers 404.
 * - Event (Kerem 3 Dec, migration 0010): optional `event` code in the POST body (same pattern as the monthly pre-registration,
 *   e.g. great-hug-2027-01). Without it the entry is for The Great Signal (HOST_DEFAULT_EVENT, the only event before this
 *   change), so the host-kit page keeps working unchanged. Stored in hosts.event; the admin list returns it (older rows
 *   with NULL are reported as HOST_DEFAULT_EVENT).
 * - Invited by (Kerem 23 Dec, migration 0016): optional `invited_by_host_code` (another host's invite code, with or without
 *   its "lead-" prefix). An unknown code is never refused: it is stored with invited_by_status 'unverified'. The answer never
 *   says whether the code exists. Admin list + CSV (GET /api/admin/hosts?format=csv) carry both.
 * - Contact emails are deleted on 31 January 2027 (Kerem, 30 Nov 2026): the daily cron and every host request after
 *   that date set contact_email to NULL (purgeHostEmails).
 */
import {PLEDGE_COUNTRIES,PLEDGE_LANGS,PUBLIC_READ,dailyNetworkKey,hitRateLimit,json,originAllowed,readBreakdown,readDaily,dailyCsv,readUtm,utmCsv,verifyTurnstile,type D1Like,type PledgeEnv} from './pledges';
import {csvCell} from './lists';

export const HOST_TYPES=['school','library','municipality','club','other'] as const;
export const HOSTS_MIN_PUBLIC=10;
export const HOST_RATE_LIMIT_PER_DAY=5;
export const HOST_EMAIL_DELETE_AT=Date.parse('2027-01-31T00:00:00Z');
const LIMITS={name:80,city:60,website:200,email:254};
/** Monthly event codes (The World's Minute Day, Kerem 3 Dec): "<slug>-20YY-MM", at most EVENT_CODE_MAX characters. */
export const EVENT_CODE_PATTERN=/^[a-z0-9]+(?:-[a-z0-9]+)*-20\d\d-(0[1-9]|1[0-2])$/;
export const EVENT_CODE_MAX=48;
export const isEventCode=(value:unknown):value is string=>typeof value==='string'&&value.length<=EVENT_CODE_MAX&&EVENT_CODE_PATTERN.test(value);
/** The event every host registration was for before `event` existed: The Great Signal, 21 December 2026. */
export const HOST_DEFAULT_EVENT='great-signal-2026-12';

export interface HostEnv extends PledgeEnv {ADMIN_KEY?:string}

/** Invite codes for the personal host poster QR (host kit, 1 Dec 2026). Same rule as the pledge src pattern. */
export const LEAD_CODE_PATTERN=/^lead-[a-z0-9-]+$/;
export const LEAD_CODE_MAX=30;
export const LEAD_SLUG_MAX=16;
const BASE32='abcdefghijklmnopqrstuvwxyz234567';
const ASCII_FOLD:Record<string,string>={'ı':'i','ß':'ss','æ':'ae','œ':'oe','ø':'o','đ':'d','ð':'d','ł':'l','þ':'th'};

/** ASCII slug of the organisation name only (diacritics folded, everything else "-"), <= 16 chars; "host" if nothing is left. */
export function leadSlug(name:string):string {
  const folded=name.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[ıßæœøđðłþ]/g,(char)=>ASCII_FOLD[char]);
  const slug=folded.replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,LEAD_SLUG_MAX).replace(/-+$/,'');
  return slug||'host';
}

/** 4 random base32 characters (20 bits) from the platform CSPRNG. */
export function randomLeadSuffix():string {
  const bytes=crypto.getRandomValues(new Uint8Array(4));
  return Array.from(bytes,(byte)=>BASE32[byte&31]).join('');
}

/** The code is built from the organisation name and a random suffix only: there is deliberately no email parameter. */
export function makeLeadCode(name:string,suffix:string=randomLeadSuffix()):string {
  if(!/^[a-z2-7]{4}$/.test(suffix))throw new Error('invalid lead suffix');
  const code=`lead-${leadSlug(name)}-${suffix}`;
  if(code.length>LEAD_CODE_MAX||!LEAD_CODE_PATTERN.test(code))throw new Error('invalid lead code');
  return code;
}
/** "Invited by": the inviting host's code without "lead-". Codes made by makeLeadCode are at most 16 + 1 + 4 = 21 characters. */
export const INVITED_BY_MAX=LEAD_SLUG_MAX+5;
export const INVITED_BY_PATTERN=/^[a-z0-9-]+$/;
/** null = left empty, undefined = not a code (letters, digits, hyphen only). */
export function normalizeInvitedBy(value:unknown):string|null|undefined {
  if(value===undefined||value===null)return null;
  if(typeof value!=='string')return undefined;
  const code=value.trim().toLowerCase().replace(/^lead-/,'');
  if(!code)return null;
  return code.length<=INVITED_BY_MAX&&INVITED_BY_PATTERN.test(code)?code:undefined;
}
export interface HostInput {name:string;type:typeof HOST_TYPES[number];city:string;country:string;website:string|null;email:string;lang:string;token:string;event:string;invitedBy:string|null}

/** Collapses whitespace and removes control characters. Markup characters are kept as text; the site never uses innerHTML. */
export function cleanText(value:unknown,max:number):string|null {
  if(typeof value!=='string')return null;
  const text=value.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g,' ').replace(/\s+/g,' ').trim();
  if(!text||text.length>max)return null;
  return text;
}

export function cleanWebsite(value:unknown):string|null|undefined {
  if(value===undefined||value===null||value==='')return null;
  if(typeof value!=='string'||value.length>LIMITS.website)return undefined;
  try {
    const url=new URL(value.trim());
    if(url.protocol!=='https:'&&url.protocol!=='http:')return undefined;
    if(url.username||url.password)return undefined;
    return url.toString();
  } catch {return undefined;}
}

const EMAIL=/^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[a-z]{2,}$/i;
export function parseHostBody(body:unknown):{ok:true;value:HostInput}|{ok:false;error:string} {
  if(!body||typeof body!=='object'||Array.isArray(body))return {ok:false,error:'invalid_body'};
  const record=body as Record<string,unknown>;
  const allowed=new Set(['name','type','city','country','website','email','lang','token','event','invited_by_host_code']);
  if(Object.keys(record).some((key)=>!allowed.has(key)))return {ok:false,error:'unexpected_field'};
  const name=cleanText(record.name,LIMITS.name);
  if(!name)return {ok:false,error:'invalid_name'};
  const type=record.type===undefined||record.type===null||record.type===''?'other':record.type;
  if(typeof type!=='string'||!(HOST_TYPES as readonly string[]).includes(type))return {ok:false,error:'invalid_type'};
  const city=cleanText(record.city,LIMITS.city);
  if(!city)return {ok:false,error:'invalid_city'};
  const country=typeof record.country==='string'?record.country.trim().toUpperCase():'';
  if(!PLEDGE_COUNTRIES.has(country))return {ok:false,error:'invalid_country'};
  const website=cleanWebsite(record.website);
  if(website===undefined)return {ok:false,error:'invalid_website'};
  const email=typeof record.email==='string'?record.email.trim():'';
  if(email.length>LIMITS.email||!EMAIL.test(email))return {ok:false,error:'invalid_email'};
  if(typeof record.lang!=='string'||!(PLEDGE_LANGS as readonly string[]).includes(record.lang))return {ok:false,error:'invalid_lang'};
  if(typeof record.token!=='string'||!record.token||record.token.length>2048)return {ok:false,error:'missing_token'};
  const event=record.event===undefined||record.event===null||record.event===''?HOST_DEFAULT_EVENT:record.event;
  if(!isEventCode(event))return {ok:false,error:'invalid_event'};
  const invitedBy=normalizeInvitedBy(record.invited_by_host_code);
  if(invitedBy===undefined)return {ok:false,error:'invalid_invited_by'};
  return {ok:true,value:{name,type:type as HostInput['type'],city,country,website,email,lang:record.lang,token:record.token,event,invitedBy}};
}

export async function purgeHostEmails(db:D1Like,now:Date):Promise<void> {
  if(now.getTime()<HOST_EMAIL_DELETE_AT)return;
  await db.prepare('UPDATE hosts SET contact_email = NULL, contact_deleted = 1 WHERE contact_email IS NOT NULL').run();
}

export interface HostAdminRow {id:string;name:string;type:string;city:string;country:string;website:string|null;email:string|null;lang:string;status:string;created:string;reviewed:string|null;leadCode:string|null;event:string;invitedBy:string|null;invitedByStatus:string|null}
/** Words of invited_by_status in the CSV (the work order's own: an unknown code is "doğrulanmadı"). */
export const INVITED_BY_LABELS:Record<string,string>={verified:'doğrulandı',unverified:'doğrulanmadı'};
export function hostsCsv(rows:HostAdminRow[]):string {
  const header=['id','name','type','city','country','website','email','lang','status','created','reviewed','lead_code','event','invited_by_host_code','invited_by_status'];
  const lines=rows.map((row)=>[row.id,row.name,row.type,row.city,row.country,row.website,row.email,row.lang,row.status,row.created,row.reviewed,row.leadCode,row.event,row.invitedBy,row.invitedByStatus&&INVITED_BY_LABELS[row.invitedByStatus]]
    .map((value)=>csvCell(value||'')).join(','));
  return `${[header.join(','),...lines].join('\n')}\n`;
}

export interface PublicHosts {total:number|null;hosts:Array<{name:string;type:string;city:string;country:string}>}
export async function readPublicHosts(db:D1Like):Promise<PublicHosts> {
  const {results}=await db.prepare("SELECT name, type, city, country FROM hosts WHERE status = 'approved' ORDER BY country, city, name").all<{name:string;type:string;city:string;country:string}>();
  if(results.length<HOSTS_MIN_PUBLIC)return {total:null,hosts:[]};
  return {total:results.length,hosts:results.map(({name,type,city,country})=>({name,type,city,country}))};
}

export async function adminAllowed(request:Request,key?:string):Promise<boolean> {
  if(!key||key.length<32)return false;
  const given=request.headers.get('X-Admin-Key')||'';
  const encoder=new TextEncoder();
  const digest=async(value:string)=>new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(value)));
  const [a,b]=await Promise.all([digest(given),digest(key)]);
  let diff=0;
  for(let index=0;index<a.length;index+=1)diff|=a[index]^b[index];
  return diff===0;
}

export interface HostDeps {now?:()=>Date;fetcher?:typeof fetch;id?:()=>string;leadSuffix?:()=>string}
export const LEAD_CODE_ATTEMPTS=6;

export async function handleHostsApi(request:Request,env:HostEnv,deps:HostDeps={}):Promise<Response|null> {
  const url=new URL(request.url);
  const path=url.pathname.replace(/\/+$/,'');
  if(!['/api/hosts','/api/admin/hosts','/api/admin/pledges','/api/admin/pledges/daily','/api/admin/pledges/utm'].includes(path))return null;
  const now=deps.now?deps.now():new Date();
  const db=env.PLEDGES_DB;

  if(path.startsWith('/api/admin/')) {
    const headers={'Cache-Control':'no-store'};
    if(!await adminAllowed(request,env.ADMIN_KEY))return json({error:'not_found'},404,headers);
    if(!db)return json({error:'unavailable'},503,headers);
    await purgeHostEmails(db,now);
    if(path==='/api/admin/pledges'&&request.method==='GET')return json(await readBreakdown(db),200,headers);
    // Daily "pledges per source" report (UTC day x src x country, counts only). ?from=&to=YYYY-MM-DD, ?prefix=ad-|lead-, ?format=csv
    if(path==='/api/admin/pledges/daily'&&request.method==='GET') {
      const rows=await readDaily(db,{from:url.searchParams.get('from'),to:url.searchParams.get('to'),prefix:url.searchParams.get('prefix')});
      if(url.searchParams.get('format')==='csv')return new Response(dailyCsv(rows),{status:200,headers:{...headers,'Content-Type':'text/csv; charset=utf-8'}});
      return json({rows},200,headers);
    }
    // UTM report (Kerem 2 Dec): UTC day x utm_source x utm_campaign x country, counts only. ?from=&to=YYYY-MM-DD,
    // ?source=meta&campaign=gs-latam (exact normalised values), ?format=csv. Same admin key as the daily report.
    if(path==='/api/admin/pledges/utm'&&request.method==='GET') {
      const rows=await readUtm(db,{from:url.searchParams.get('from'),to:url.searchParams.get('to'),source:url.searchParams.get('source'),campaign:url.searchParams.get('campaign')});
      if(url.searchParams.get('format')==='csv')return new Response(utmCsv(rows),{status:200,headers:{...headers,'Content-Type':'text/csv; charset=utf-8'}});
      return json({rows},200,headers);
    }
    if(path==='/api/admin/hosts'&&request.method==='GET') {
      const status=url.searchParams.get('status')||'pending';
      if(!['pending','approved','rejected'].includes(status))return json({error:'invalid_status'},400,headers);
      const {results}=await db.prepare('SELECT id, name, type, city, country, website, contact_email AS email, lang, status, created_day AS created, reviewed_day AS reviewed, lead_code AS leadCode, COALESCE(event, ?) AS event, invited_by AS invitedBy, invited_by_status AS invitedByStatus FROM hosts WHERE status = ? ORDER BY created_day, name').bind(HOST_DEFAULT_EVENT,status).all<HostAdminRow>();
      if(url.searchParams.get('format')==='csv')return new Response(hostsCsv(results),{status:200,headers:{...headers,'Content-Type':'text/csv; charset=utf-8','Content-Disposition':`attachment; filename="hosts-${status}.csv"`}});
      return json({status,hosts:results},200,headers);
    }
    if(path==='/api/admin/hosts'&&request.method==='POST') {
      let body:{id?:unknown;status?:unknown};
      try {body=await request.json();} catch {return json({error:'invalid_json'},400,headers);}
      if(typeof body.id!=='string'||!['approved','rejected','pending'].includes(String(body.status)))return json({error:'invalid_body'},400,headers);
      await db.prepare('UPDATE hosts SET status = ?, reviewed_day = ? WHERE id = ?').bind(body.status,now.toISOString().slice(0,10),body.id).run();
      const row=await db.prepare('SELECT id, status FROM hosts WHERE id = ?').bind(body.id).first();
      return row?json(row,200,headers):json({error:'not_found'},404,headers);
    }
    return json({error:'method_not_allowed'},405,headers);
  }

  if(request.method==='GET'||request.method==='HEAD') {
    if(!db)return json({total:null,hosts:[],error:'unavailable'},503,{...PUBLIC_READ,'Cache-Control':'no-store'});
    await purgeHostEmails(db,now);
    return json(await readPublicHosts(db),200,{...PUBLIC_READ,'Cache-Control':'public, max-age=60'});
  }

  const origin=request.headers.get('Origin');
  const allowed=originAllowed(origin,env.PLEDGE_ALLOWED_ORIGINS);
  const cors:Record<string,string>=allowed&&origin?{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'GET, POST','Access-Control-Allow-Headers':'Content-Type',Vary:'Origin','Cache-Control':'no-store'}:{'Cache-Control':'no-store',Vary:'Origin'};
  if(request.method==='OPTIONS')return new Response(null,{status:allowed?204:403,headers:{...cors,'Access-Control-Max-Age':'86400'}});
  if(request.method!=='POST')return json({error:'method_not_allowed'},405,cors);
  if(!allowed)return json({error:'origin_not_allowed'},403,cors);
  if(!db||!env.TURNSTILE_SECRET_KEY||!env.PLEDGE_HASH_SECRET||env.PLEDGE_HASH_SECRET.length<32)return json({error:'unavailable'},503,cors);
  let body:unknown;
  try {
    const text=await request.text();
    if(text.length>4096)return json({error:'too_large'},413,cors);
    body=JSON.parse(text);
  } catch {return json({error:'invalid_json'},400,cors);}
  const parsed=parseHostBody(body);
  if(!parsed.ok)return json({error:parsed.error},400,cors);
  try {
    const key=await dailyNetworkKey(env.PLEDGE_HASH_SECRET,`hosts:${request.headers.get('CF-Connecting-IP')||'unknown'}`,now);
    if(!await hitRateLimit(db,key,now,HOST_RATE_LIMIT_PER_DAY))return json({error:'rate_limited'},429,{...cors,'Retry-After':'3600'});
    const check=await verifyTurnstile(parsed.value.token,env.TURNSTILE_SECRET_KEY,deps.fetcher);
    const expected=(env.TURNSTILE_EXPECTED_HOSTNAMES||'').split(',').map((host)=>host.trim()).filter(Boolean);
    if(!check.success||(expected.length&&!expected.includes(check.hostname||'')))return json({error:'verification_failed'},403,cors);
    await purgeHostEmails(db,now);
    const {name,type,city,country,website,email,lang,event,invitedBy}=parsed.value;
    const stored=now.getTime()>=HOST_EMAIL_DELETE_AT?null:email;
    const id=deps.id?deps.id():crypto.randomUUID();
    const inviter=invitedBy?await db.prepare('SELECT 1 AS found FROM hosts WHERE lead_code = ?').bind(`lead-${invitedBy}`).first():null;
    const invitedByStatus=invitedBy?(inviter?'verified':'unverified'):null;
    // A unique code per registration; on the (rare) UNIQUE collision a new random suffix is drawn.
    for(let attempt=1;;attempt+=1) {
      const leadCode=makeLeadCode(name,deps.leadSuffix?deps.leadSuffix():randomLeadSuffix());
      try {
        await db.prepare('INSERT INTO hosts (id, name, type, city, country, website, contact_email, contact_deleted, lang, status, created_day, lead_code, event, invited_by, invited_by_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .bind(id,name,type,city,country,website,stored,stored?0:1,lang,'pending',now.toISOString().slice(0,10),leadCode,event,invitedBy,invitedByStatus).run();
        return json({ok:true,status:'pending',leadCode},200,cors);
      } catch(error) {
        if(attempt<LEAD_CODE_ATTEMPTS&&error instanceof Error&&/UNIQUE/i.test(error.message)&&/lead_code/i.test(error.message))continue;
        throw error;
      }
    }
  } catch(error) {
    console.error('Host registration failed:',error instanceof Error?error.message:'unknown');
    return json({error:'unavailable'},503,cors);
  }
}
