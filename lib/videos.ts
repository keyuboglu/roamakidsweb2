/**
 * Family video submissions (roama.tech/great-signal/share, Kerem 3 Dec 2026): a grown-up shares a LINK to a video they posted
 * (no file upload) so ROAMA Kids can feature it with credit. Website only, never the Kids-category app. Nothing about children.
 *
 * POST /api/videos {url, country?, name?, email, lang, consent_adult:true, consent_no_faces:true, consent_use:true, token,
 *                   src?, utm_source?, utm_campaign?} -> 200 {ok:true}
 *   url: https only, <= 500 chars, no user/password/port, host in VIDEO_HOSTS, else 400 invalid_url.
 *   country: ISO2 from the pledge list or "none" (missing / empty = "none"). name: optional display name / handle, control
 *   characters stripped, trimmed, <= 60 chars (else 400 invalid_name), free text by design (credit), shown to admin only.
 *   email: trimmed + lower-cased (<= 254). The three consents must each be exactly true, else 400 consent_required.
 *   src: VIDEO_SOURCES or an ad-/lead- code, missing = direct, else other. utm_*: normalizeUtm. Any other key = 400.
 *   Allowed origins, Turnstile, per-network daily limit (VIDEOS_RATE_LIMIT_PER_DAY, "videos:" key space), like the lists.
 *   The same (url, email) twice is stored once and gets the same answer.
 *   No send hold for Türkiye / Canada: this is a consent and contact record, not marketing. These addresses are NEVER added
 *   to a mailing list or to any marketing export (they live only in this table and in the admin CSV below).
 * Admin (X-Admin-Key = ADMIN_KEY, else 404):
 *   GET    /api/admin/videos[?format=json]       -> {total, status:{...}, videos:[{id,url,country,name,lang,src,utm_source,
 *                                                    utm_campaign,created,status}]}  (no emails)
 *   GET    /api/admin/videos?format=csv          -> the same columns + email + consent_version
 *   PATCH  /api/admin/videos?id=<id>&status=<new|selected|rejected|withdrawn> -> {updated:n}
 *   DELETE /api/admin/videos?id=<id>  or  ?email=<addr>                        -> {deleted:n}  (withdrawal)
 * Retention: until withdrawn, at the latest 31 Dec 2027 (whole table deleted from 1 Jan 2028, cron + every request).
 * Missing table (migration 0011 not applied): every path answers 503 and nothing is stored.
 */
import {PLEDGE_COUNTRIES,PLEDGE_LANGS,dailyNetworkKey,hitRateLimit,json,normalizeUtm,PUBLIC_READ,originAllowed,verifyTurnstile,type D1Like} from './pledges';
import {adminAllowed} from './hosts';
import {csvCell,normalizeEmail,type ListsDeps,type ListsEnv} from './lists';

export const VIDEOS_PATH='/api/videos';
export const VIDEOS_ADMIN_PATH='/api/admin/videos';
export const VIDEO_URL_MAX=500;
export const VIDEO_NAME_MAX=60;
export const VIDEOS_RATE_LIMIT_PER_DAY=5;
// 2026-12-03b (Kerem 3 Dec evening): the use consent also names the roama.tech website. Only rows with this version or later are
// ever shown on the site (GET /api/videos/approved); older rows stay social media + ads only.
export const VIDEO_CONSENT_VERSION='2026-12-03b';
export const VIDEOS_APPROVED_PATH='/api/videos/approved';
const SITE_CONSENT_FROM='2026-12-03b';
export const VIDEOS_DELETE_AT=Date.parse('2028-01-01T00:00:00Z');
export const VIDEO_STATUSES=['new','selected','rejected','withdrawn'] as const;
export const VIDEO_HOSTS:ReadonlySet<string>=new Set(['instagram.com','www.instagram.com','tiktok.com','www.tiktok.com','vm.tiktok.com',
  'youtube.com','www.youtube.com','youtu.be','m.youtube.com','facebook.com','www.facebook.com','fb.watch','drive.google.com']);
/** Where on roama.tech the form was. Missing = direct, anything else = other (plus ad-/lead- codes). */
export const VIDEO_SOURCES:readonly string[]=Object.freeze(['direct','great-signal','great-signal-share','pledge-thanks','prereg-thanks','great-hug','events','home']);
const VIDEO_SOURCE_PATTERNS=[/^ad-[a-z0-9-]+$/,/^lead-[a-z0-9-]+$/];
const VIDEO_SOURCE_MAX=30;
const CONSENTS=['consent_adult','consent_no_faces','consent_use'] as const;

export interface VideoInput {url:string;country:string;name:string|null;email:string;lang:string;src:string;utmSource:string;utmCampaign:string;token:string}

export function normalizeVideoUrl(value:unknown):string|null {
  if(typeof value!=='string')return null;
  const text=value.trim();
  if(!text||text.length>VIDEO_URL_MAX)return null;
  let parsed:URL;
  try {parsed=new URL(text);} catch {return null;}
  if(parsed.protocol!=='https:'||parsed.username||parsed.password||parsed.port)return null;
  if(!VIDEO_HOSTS.has(parsed.hostname))return null;
  const href=parsed.toString();
  return href.length<=VIDEO_URL_MAX?href:null;
}

/** Optional credit name: control / format characters (incl. bidi overrides) removed, spaces collapsed, trimmed. */
export function normalizeVideoName(value:unknown):{ok:true;value:string|null}|{ok:false} {
  if(value===undefined||value===null)return {ok:true,value:null};
  if(typeof value!=='string')return {ok:false};
  const name=value.normalize('NFC').replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu,' ').replace(/\s+/g,' ').trim();
  if(!name)return {ok:true,value:null};
  return [...name].length<=VIDEO_NAME_MAX?{ok:true,value:name}:{ok:false};
}

export function normalizeVideoSource(value:unknown):string {
  if(value===undefined||value===null||value==='')return 'direct';
  if(typeof value!=='string')return 'other';
  const src=value.trim().toLowerCase();
  if(VIDEO_SOURCES.includes(src))return src;
  return src.length<=VIDEO_SOURCE_MAX&&VIDEO_SOURCE_PATTERNS.some((pattern)=>pattern.test(src))?src:'other';
}

export function parseVideoBody(body:unknown):{ok:true;value:VideoInput}|{ok:false;error:string} {
  if(!body||typeof body!=='object'||Array.isArray(body))return {ok:false,error:'invalid_body'};
  const record=body as Record<string,unknown>;
  const allowed=new Set(['url','country','name','email','lang',...CONSENTS,'token','src','utm_source','utm_campaign']);
  if(Object.keys(record).some((key)=>!allowed.has(key)))return {ok:false,error:'unexpected_field'};
  const url=normalizeVideoUrl(record.url);
  if(!url)return {ok:false,error:'invalid_url'};
  const email=normalizeEmail(record.email);
  if(!email)return {ok:false,error:'invalid_email'};
  if(CONSENTS.some((key)=>record[key]!==true))return {ok:false,error:'consent_required'};
  if(typeof record.lang!=='string'||!(PLEDGE_LANGS as readonly string[]).includes(record.lang))return {ok:false,error:'invalid_lang'};
  let country='none';
  if(record.country!==undefined&&record.country!==null&&record.country!=='') {
    if(typeof record.country!=='string')return {ok:false,error:'invalid_country'};
    country=record.country==='none'?'none':record.country.trim().toUpperCase();
    if(country!=='none'&&!PLEDGE_COUNTRIES.has(country))return {ok:false,error:'invalid_country'};
  }
  const name=normalizeVideoName(record.name);
  if(!name.ok)return {ok:false,error:'invalid_name'};
  if(typeof record.token!=='string'||!record.token||record.token.length>2048)return {ok:false,error:'missing_token'};
  return {ok:true,value:{url,country,name:name.value,email,lang:record.lang,src:normalizeVideoSource(record.src),
    utmSource:normalizeUtm(record.utm_source),utmCampaign:normalizeUtm(record.utm_campaign),token:record.token}};
}

const hex=(buffer:ArrayBuffer)=>[...new Uint8Array(buffer)].map((byte)=>byte.toString(16).padStart(2,'0')).join('');
/** Keyed hash of the address ("videos-email:" + email), its own space: never equal to a list or pre-registration hash. */
export async function videoEmailHash(secret:string,email:string):Promise<string> {
  const encoder=new TextEncoder();
  const key=await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return hex(await crypto.subtle.sign('HMAC',key,encoder.encode(`videos-email:${email}`)));
}

export async function purgeVideos(db:D1Like,now:Date):Promise<void> {
  if(now.getTime()<VIDEOS_DELETE_AT)return;
  await db.prepare('DELETE FROM videos').run();
}

interface VideoRow {id:string;url:string;country:string;name:string|null;email:string;lang:string;src:string;utm_source:string;utm_campaign:string;created:string;status:string;consent_version:string}
const PUBLIC_COLUMNS='id, url, country, name, lang, src, utm_source, utm_campaign, created, status';

export async function readVideos(db:D1Like) {
  const {results}=await db.prepare(`SELECT ${PUBLIC_COLUMNS} FROM videos ORDER BY created DESC, id`).all<Omit<VideoRow,'email'|'consent_version'>>();
  const status:Record<string,number>=Object.fromEntries(VIDEO_STATUSES.map((value)=>[value,0]));
  for(const row of results)status[row.status]=(status[row.status]||0)+1;
  return {total:results.length,status,videos:results.map((row)=>({id:row.id,url:row.url,country:row.country,name:row.name??'',lang:row.lang,src:row.src,
    utm_source:row.utm_source,utm_campaign:row.utm_campaign,created:row.created,status:row.status}))};
}

export async function videosCsv(db:D1Like):Promise<string> {
  const {results}=await db.prepare(`SELECT ${PUBLIC_COLUMNS}, email, consent_version FROM videos ORDER BY created DESC, id`).all<VideoRow>();
  const header=['id','url','country','name','email','lang','src','utm_source','utm_campaign','created','status','consent_version'];
  const lines=results.map((row)=>[row.id,row.url,row.country,row.name??'',row.email,row.lang,row.src,row.utm_source,row.utm_campaign,row.created,row.status,row.consent_version].map(csvCell).join(','));
  return `${header.join(',')}\n${lines.map((line)=>`${line}\n`).join('')}`;
}

/** Withdrawal: deletes one submission (id) or every submission of one address (email or its keyed hash). */
export async function deleteVideos(db:D1Like,by:{id:string}|{email:string;secret:string}):Promise<number> {
  const [where,values]='id' in by?['id = ?',[by.id]]:['email = ? OR email_hash = ?',[by.email,await videoEmailHash(by.secret,by.email)]];
  const before=await db.prepare(`SELECT COUNT(*) AS n FROM videos WHERE ${where}`).bind(...values).first<{n:number}>();
  await db.prepare(`DELETE FROM videos WHERE ${where}`).bind(...values).run();
  return Number(before?.n||0);
}

const ID_PATTERN=/^[A-Za-z0-9-]{1,64}$/;

/** Handles /api/videos and /api/admin/videos. Returns null for every other path. */
export async function handleVideosApi(request:Request,env:ListsEnv,deps:ListsDeps={}):Promise<Response|null> {
  const url=new URL(request.url);
  const path=url.pathname.replace(/\/+$/,'');
  if(path!==VIDEOS_PATH&&path!==VIDEOS_ADMIN_PATH&&path!==VIDEOS_APPROVED_PATH)return null;
  const now=deps.now?deps.now():new Date();
  const db=env.PLEDGES_DB;

  // Public: only videos an admin set to 'selected' (approved) whose consent names the website. Link, optional name, country only.
  if(path===VIDEOS_APPROVED_PATH) {
    const headers={...PUBLIC_READ,'Cache-Control':'public, max-age=300'};
    if(request.method==='OPTIONS')return new Response(null,{status:204,headers:{...headers,'Access-Control-Max-Age':'86400'}});
    if(request.method!=='GET')return json({error:'method_not_allowed'},405,{...headers,Allow:'GET'});
    if(!db)return json({videos:[],error:'unavailable'},503,{...headers,'Cache-Control':'no-store'});
    try {
      await purgeVideos(db,now);
      const {results}=await db.prepare("SELECT url, name, country FROM videos WHERE status = 'selected' AND consent_version >= ? ORDER BY created DESC, id LIMIT 24").bind(SITE_CONSENT_FROM).all<{url:string;name:string|null;country:string}>();
      return json({videos:results.map((row)=>({url:row.url,name:row.name??'',country:row.country}))},200,headers);
    } catch(error) {
      console.error('Approved videos unavailable:',error instanceof Error?error.message:'unknown');
      return json({videos:[],error:'unavailable'},503,{...headers,'Cache-Control':'no-store'});
    }
  }

  if(path===VIDEOS_ADMIN_PATH) {
    const headers={'Cache-Control':'no-store'};
    if(!await adminAllowed(request,env.ADMIN_KEY))return json({error:'not_found'},404,headers);
    if(!db)return json({error:'unavailable'},503,headers);
    try {
      await purgeVideos(db,now);
      if(request.method==='GET') {
        const format=url.searchParams.get('format')||'json';
        if(format==='csv')return new Response(await videosCsv(db),{status:200,headers:{...headers,'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="family-videos.csv"'}});
        if(format!=='json')return json({error:'invalid_format'},400,headers);
        return json(await readVideos(db),200,headers);
      }
      if(request.method==='PATCH') {
        const id=url.searchParams.get('id')||'';
        const status=url.searchParams.get('status')||'';
        if(!ID_PATTERN.test(id))return json({error:'invalid_id'},400,headers);
        if(!(VIDEO_STATUSES as readonly string[]).includes(status))return json({error:'invalid_status'},400,headers);
        const before=await db.prepare('SELECT COUNT(*) AS n FROM videos WHERE id = ?').bind(id).first<{n:number}>();
        if(!Number(before?.n||0))return json({error:'not_found',updated:0},404,headers);
        await db.prepare('UPDATE videos SET status = ? WHERE id = ?').bind(status,id).run();
        return json({updated:1},200,headers);
      }
      if(request.method==='DELETE') {
        const id=url.searchParams.get('id');
        if(id!==null) {
          if(!ID_PATTERN.test(id))return json({error:'invalid_id'},400,headers);
          return json({deleted:await deleteVideos(db,{id})},200,headers);
        }
        const email=normalizeEmail(url.searchParams.get('email'));
        if(!email)return json({error:'invalid_email'},400,headers);
        if(!env.PLEDGE_HASH_SECRET)return json({error:'unavailable'},503,headers);
        return json({deleted:await deleteVideos(db,{email,secret:env.PLEDGE_HASH_SECRET})},200,headers);
      }
      return json({error:'method_not_allowed'},405,{...headers,Allow:'GET, PATCH, DELETE'});
    } catch(error) {
      console.error('Videos admin unavailable:',error instanceof Error?error.message:'unknown');
      return json({error:'unavailable'},503,headers);
    }
  }

  // POST /api/videos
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
  const parsed=parseVideoBody(body);
  if(!parsed.ok)return json({error:parsed.error},400,cors);
  try {
    // Table first: a missing migration fails closed before a rate-limit row or a Turnstile call is spent.
    await db.prepare('SELECT 1 FROM videos LIMIT 1').first();
    const key=await dailyNetworkKey(env.PLEDGE_HASH_SECRET,`videos:${request.headers.get('CF-Connecting-IP')||'unknown'}`,now);
    if(!await hitRateLimit(db,key,now,VIDEOS_RATE_LIMIT_PER_DAY))return json({error:'rate_limited'},429,{...cors,'Retry-After':'3600'});
    const check=await verifyTurnstile(parsed.value.token,env.TURNSTILE_SECRET_KEY,deps.fetcher);
    const expected=(env.TURNSTILE_EXPECTED_HOSTNAMES||'').split(',').map((host)=>host.trim()).filter(Boolean);
    if(!check.success||(expected.length&&!expected.includes(check.hostname||'')))return json({error:'verification_failed'},403,cors);
    await purgeVideos(db,now);
    if(now.getTime()<VIDEOS_DELETE_AT) {
      const {url:link,country,name,email,lang,src,utmSource,utmCampaign}=parsed.value;
      const hash=await videoEmailHash(env.PLEDGE_HASH_SECRET,email);
      const id=deps.id?deps.id():crypto.randomUUID();
      // UNIQUE (url, email_hash): the same link from the same address is stored once; the answer is the same.
      await db.prepare("INSERT INTO videos (id, url, country, name, email, email_hash, lang, src, utm_source, utm_campaign, created, status, consent_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?) ON CONFLICT DO NOTHING")
        .bind(id,link,country,name,email,hash,lang,src,utmSource,utmCampaign,now.toISOString().slice(0,10),VIDEO_CONSENT_VERSION).run();
    }
    return json({ok:true},200,cors);
  } catch(error) {
    console.error('Video submission failed:',error instanceof Error?error.message:'unknown');
    return json({error:'unavailable'},503,cors);
  }
}
