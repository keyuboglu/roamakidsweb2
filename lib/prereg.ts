/**
 * Monthly event pre-registration (The World's Minute Day, Kerem 3 Dec 2026; first event The Great Hug, 21 January 2027,
 * code great-hug-2027-01). Website only, never the Kids-category app. Separate from the pledges, the hosts, the grown-ups
 * waitlist and the "next event" list: nothing is copied between them. Same privacy level as lib/lists.ts: no cookie, no IP
 * stored, Turnstile, allowed origins, daily-salted per-network rate limit, counts-only public GET.
 *
 * POST /api/prereg {email, consent:true, event, lang, country, role, src?, utm_source?, utm_campaign?, token}
 *   event: "<slug>-20YY-MM" (EVENT_CODE_PATTERN, <= 48 chars), so a new month needs no deploy. country: ISO2 from the pledge
 *   list or "none". role: family | institution. src: PREREG_SOURCES or a campaign code (PREREG_SOURCE_PATTERN: prefix + "-" +
 *   at most 27 of a-z 0-9 -), missing = direct, else other. utm_*: normalizeUtm. Any other key = 400 unexpected_field. One row per (event, email): a repeat gets the
 *   same {ok:true} (no enumeration). Türkiye (edge country) = send_hold 'iys' (released by IYS_READY=true), Canada = 'casl'
 *   (held, no switch yet), same as the lists.
 * GET /api/prereg/count?event=<code> -> {event, total} (real count of stored rows, held ones included; CORS *, 60 s cache).
 * Admin (X-Admin-Key = ADMIN_KEY, else 404):
 *   GET    /api/admin/prereg[?event=][&format=json]       -> {iysReady, events:[per-event counts]} (no emails)
 *   GET    /api/admin/prereg?format=csv[&event=][&include_held=1] -> CSV of sendable rows (held only with include_held=1)
 *   DELETE /api/admin/prereg?email=<addr>[&event=<code>]  -> {deleted:n} (one event, or every event when event is absent)
 * Unsubscribe: POST /api/lists/unsubscribe with list=prereg (lib/lists.ts); deletes the address from EVERY event.
 * Retention: until unsubscribe, at the latest 31 Dec 2027 (whole table deleted from 1 Jan 2028, cron + every request).
 * Missing table (migration 0010 not applied): every path answers 503 and nothing is stored.
 */
import {PLEDGE_COUNTRIES,PLEDGE_LANGS,PUBLIC_READ,dailyNetworkKey,hitRateLimit,json,normalizeUtm,originAllowed,verifyTurnstile,type D1Like} from './pledges';
import {adminAllowed,isEventCode} from './hosts';
import {PREREG_LIST,csvCell,deleteFromPrereg,iysReady,listCountry,listEmailHash,normalizeEmail,unsubscribeLinks,type ListsDeps,type ListsEnv} from './lists';

export const PREREG_PATH='/api/prereg';
export const PREREG_COUNT_PATH='/api/prereg/count';
export const PREREG_ADMIN_PATH='/api/admin/prereg';
export const PREREG_ROLES=['family','institution'] as const;
/** Closed source vocabulary (where on roama.tech the form was): missing = direct, anything else = other (plus campaign codes). */
export const PREREG_SOURCES:readonly string[]=Object.freeze(['direct','home','great-signal','events','event-page','next-band','pledge','host','cal','wa-remind']);
/** Campaign codes (Kerem 23 Dec 2026: + gh, city, tkp, b2b, kit, form). Same rule in the site: public/site.js, src/i18n/prereg0312.js. */
export const PREREG_SOURCE_PREFIXES:readonly string[]=Object.freeze(['ad','lead','gh','city','tkp','b2b','kit','form']);
export const PREREG_SOURCE_PATTERN=new RegExp(`^(?:${PREREG_SOURCE_PREFIXES.join('|')})-[a-z0-9-]{1,27}$`);
export const PREREG_RATE_LIMIT_PER_DAY=5;
export const PREREG_DELETE_AT=Date.parse('2028-01-01T00:00:00Z');

export interface PreregInput {email:string;event:string;lang:string;country:string;role:typeof PREREG_ROLES[number];src:string;utmSource:string;utmCampaign:string;token:string}

export function normalizePreregSource(value:unknown):string {
  if(value===undefined||value===null||value==='')return 'direct';
  if(typeof value!=='string')return 'other';
  const src=value.trim().toLowerCase();
  if(PREREG_SOURCES.includes(src))return src;
  return PREREG_SOURCE_PATTERN.test(src)?src:'other';
}

export function parsePreregBody(body:unknown):{ok:true;value:PreregInput}|{ok:false;error:string} {
  if(!body||typeof body!=='object'||Array.isArray(body))return {ok:false,error:'invalid_body'};
  const record=body as Record<string,unknown>;
  const allowed=new Set(['email','consent','event','lang','country','role','src','utm_source','utm_campaign','token']);
  if(Object.keys(record).some((key)=>!allowed.has(key)))return {ok:false,error:'unexpected_field'};
  const email=normalizeEmail(record.email);
  if(!email)return {ok:false,error:'invalid_email'};
  if(record.consent!==true)return {ok:false,error:'consent_required'};
  if(!isEventCode(record.event))return {ok:false,error:'invalid_event'};
  if(typeof record.lang!=='string'||!(PLEDGE_LANGS as readonly string[]).includes(record.lang))return {ok:false,error:'invalid_lang'};
  const country=typeof record.country==='string'?(record.country==='none'?'none':record.country.trim().toUpperCase()):'';
  if(country!=='none'&&!PLEDGE_COUNTRIES.has(country))return {ok:false,error:'invalid_country'};
  if(typeof record.role!=='string'||!(PREREG_ROLES as readonly string[]).includes(record.role))return {ok:false,error:'invalid_role'};
  if(typeof record.token!=='string'||!record.token||record.token.length>2048)return {ok:false,error:'missing_token'};
  return {ok:true,value:{email,event:record.event,lang:record.lang,country,role:record.role as PreregInput['role'],src:normalizePreregSource(record.src),
    utmSource:normalizeUtm(record.utm_source),utmCampaign:normalizeUtm(record.utm_campaign),token:record.token}};
}

export async function purgePrereg(db:D1Like,now:Date):Promise<void> {
  if(now.getTime()<PREREG_DELETE_AT)return;
  await db.prepare('DELETE FROM prereg').run();
}

/** Rows not sendable yet: İYS (until IYS_READY=true) and Canada (always, for now). Same rule as lib/lists.ts. */
const heldSql=(env:ListsEnv)=>iysReady(env)?"(send_hold IS NOT NULL AND send_hold <> 'iys')":'send_hold IS NOT NULL';

export interface PreregSummary {
  event:string;total:number;held:number;sendable:number;
  role:Record<string,number>;country:Record<string,number>;cfCountry:{TR:number;CA:number;other:number};
  src:Record<string,number>;utm:Array<{utm_source:string;utm_campaign:string;count:number}>;days:Array<{day:string;count:number}>;
}

export async function readPreregSummary(db:D1Like,env:ListsEnv,event?:string|null):Promise<{iysReady:boolean;events:PreregSummary[]}> {
  const {results:codes}=event?{results:[{event}]}:await db.prepare('SELECT DISTINCT event FROM prereg ORDER BY event').all<{event:string}>();
  const events:PreregSummary[]=[];
  for(const {event:code} of codes) {
    const group=async(column:'role'|'country'|'cf_country'|'src')=>{
      const {results}=await db.prepare(`SELECT ${column} AS bucket, COUNT(*) AS count FROM prereg WHERE event = ? GROUP BY ${column} ORDER BY ${column}`).bind(code).all<{bucket:string;count:number}>();
      return Object.fromEntries(results.map((row)=>[row.bucket,Number(row.count)]));
    };
    const count=async(where:string)=>Number((await db.prepare(`SELECT COUNT(*) AS n FROM prereg WHERE event = ? AND ${where}`).bind(code).first<{n:number}>())?.n||0);
    const {results:utm}=await db.prepare('SELECT utm_source, utm_campaign, COUNT(*) AS count FROM prereg WHERE event = ? GROUP BY utm_source, utm_campaign ORDER BY count DESC, utm_source, utm_campaign').bind(code).all<{utm_source:string;utm_campaign:string;count:number}>();
    const {results:days}=await db.prepare('SELECT created AS day, COUNT(*) AS count FROM prereg WHERE event = ? GROUP BY created ORDER BY created').bind(code).all<{day:string;count:number}>();
    const cf=await group('cf_country');
    events.push({event:code,total:await count('1'),held:await count(heldSql(env)),sendable:await count(`NOT (${heldSql(env)})`),
      role:await group('role'),country:await group('country'),cfCountry:{TR:cf.TR||0,CA:cf.CA||0,other:cf.other||0},src:await group('src'),
      utm:utm.map((row)=>({utm_source:row.utm_source,utm_campaign:row.utm_campaign,count:Number(row.count)})),
      days:days.map((row)=>({day:row.day,count:Number(row.count)}))});
  }
  return {iysReady:iysReady(env),events};
}

export async function preregCsv(db:D1Like,env:ListsEnv,opts:{event?:string|null;includeHeld:boolean;secret:string;workerOrigin:string}):Promise<string> {
  const conditions=[...(opts.event?['event = ?']:[]),...(opts.includeHeld?[]:[`NOT (${heldSql(env)})`])];
  const where=conditions.length?`WHERE ${conditions.join(' AND ')}`:'';
  const statement=db.prepare(`SELECT email, event, lang, country, role, src, utm_source, utm_campaign, (${heldSql(env)}) AS held, created FROM prereg ${where} ORDER BY event, created, email`);
  const {results}=await (opts.event?statement.bind(opts.event):statement).all<{email:string;event:string;lang:string;country:string;role:string;src:string;utm_source:string;utm_campaign:string;held:number;created:string}>();
  const header=['email','event','lang','country','role','src','utm_source','utm_campaign','held','created','unsubscribe_url','one_click_url'];
  const lines=[];
  for(const row of results) {
    const links=await unsubscribeLinks(PREREG_LIST,row.email,row.lang,opts.secret,env,opts.workerOrigin);
    lines.push([row.email,row.event,row.lang,row.country,row.role,row.src,row.utm_source,row.utm_campaign,row.held?'1':'0',row.created,links.page,links.oneClick].map(csvCell).join(','));
  }
  return `${header.join(',')}\n${lines.map((line)=>`${line}\n`).join('')}`;
}

/** Handles /api/prereg, /api/prereg/count and /api/admin/prereg. Returns null for every other path. */
export async function handlePreregApi(request:Request,env:ListsEnv,deps:ListsDeps={}):Promise<Response|null> {
  const url=new URL(request.url);
  const path=url.pathname.replace(/\/+$/,'');
  if(path!==PREREG_PATH&&path!==PREREG_COUNT_PATH&&path!==PREREG_ADMIN_PATH)return null;
  const now=deps.now?deps.now():new Date();
  const db=env.PLEDGES_DB;

  if(path===PREREG_ADMIN_PATH) {
    const headers={'Cache-Control':'no-store'};
    if(!await adminAllowed(request,env.ADMIN_KEY))return json({error:'not_found'},404,headers);
    if(!db)return json({error:'unavailable'},503,headers);
    const event=url.searchParams.get('event')||null;
    if(event!==null&&!isEventCode(event))return json({error:'invalid_event'},400,headers);
    try {
      await purgePrereg(db,now);
      if(request.method==='GET') {
        const format=url.searchParams.get('format')||'json';
        if(format==='csv') {
          if(!env.PLEDGE_HASH_SECRET)return json({error:'unavailable'},503,headers);
          const csv=await preregCsv(db,env,{event,includeHeld:url.searchParams.get('include_held')==='1',secret:env.PLEDGE_HASH_SECRET,workerOrigin:url.origin});
          return new Response(csv,{status:200,headers:{...headers,'Content-Type':'text/csv; charset=utf-8','Content-Disposition':`attachment; filename="prereg${event?`-${event}`:''}.csv"`}});
        }
        if(format!=='json')return json({error:'invalid_format'},400,headers);
        return json(await readPreregSummary(db,env,event),200,headers);
      }
      if(request.method==='DELETE') {
        const email=normalizeEmail(url.searchParams.get('email'));
        if(!email)return json({error:'invalid_email'},400,headers);
        if(!env.PLEDGE_HASH_SECRET)return json({error:'unavailable'},503,headers);
        return json({deleted:await deleteFromPrereg(db,env.PLEDGE_HASH_SECRET,email,event)},200,headers);
      }
      return json({error:'method_not_allowed'},405,{...headers,Allow:'GET, DELETE'});
    } catch(error) {
      console.error('Pre-registration admin unavailable:',error instanceof Error?error.message:'unknown');
      return json({error:'unavailable'},503,headers);
    }
  }

  if(path===PREREG_COUNT_PATH) {
    if(request.method==='OPTIONS')return new Response(null,{status:204,headers:{...PUBLIC_READ,'Access-Control-Max-Age':'86400'}});
    if(request.method!=='GET'&&request.method!=='HEAD')return json({error:'method_not_allowed'},405,{...PUBLIC_READ,Allow:'GET'});
    const event=url.searchParams.get('event');
    if(!isEventCode(event))return json({error:'invalid_event'},400,{...PUBLIC_READ,'Cache-Control':'no-store'});
    const unavailable=()=>json({event,total:null,error:'unavailable'},503,{...PUBLIC_READ,'Cache-Control':'no-store'});
    if(!db)return unavailable();
    try {
      await purgePrereg(db,now);
      const row=await db.prepare('SELECT COUNT(*) AS n FROM prereg WHERE event = ?').bind(event).first<{n:number}>();
      return json({event,total:Number(row?.n||0)},200,{...PUBLIC_READ,'Cache-Control':'public, max-age=60'});
    } catch(error) {
      console.error('Pre-registration count unavailable:',error instanceof Error?error.message:'unknown');
      return unavailable();
    }
  }

  // POST /api/prereg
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
  const parsed=parsePreregBody(body);
  if(!parsed.ok)return json({error:parsed.error},400,cors);
  try {
    // The table is checked first so a missing migration fails closed before a rate-limit try or a Turnstile call is spent.
    await db.prepare('SELECT 1 FROM prereg LIMIT 1').first();
    const key=await dailyNetworkKey(env.PLEDGE_HASH_SECRET,`prereg:${request.headers.get('CF-Connecting-IP')||'unknown'}`,now);
    if(!await hitRateLimit(db,key,now,PREREG_RATE_LIMIT_PER_DAY))return json({error:'rate_limited'},429,{...cors,'Retry-After':'3600'});
    const check=await verifyTurnstile(parsed.value.token,env.TURNSTILE_SECRET_KEY,deps.fetcher);
    const expected=(env.TURNSTILE_EXPECTED_HOSTNAMES||'').split(',').map((host)=>host.trim()).filter(Boolean);
    if(!check.success||(expected.length&&!expected.includes(check.hostname||'')))return json({error:'verification_failed'},403,cors);
    await purgePrereg(db,now);
    if(now.getTime()<PREREG_DELETE_AT) {
      const {email,event,lang,country,role,src,utmSource,utmCampaign}=parsed.value;
      const cfCountry=listCountry(request,env);
      const hold=cfCountry==='TR'?'iys':cfCountry==='CA'?'casl':null;
      const hash=await listEmailHash(env.PLEDGE_HASH_SECRET,PREREG_LIST,email);
      const id=deps.id?deps.id():crypto.randomUUID();
      // UNIQUE (event, email_hash): a repeat for the same event is not touched and gets the same answer.
      await db.prepare('INSERT INTO prereg (id, event, email, email_hash, lang, country, role, src, utm_source, utm_campaign, cf_country, send_hold, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING')
        .bind(id,event,email,hash,lang,country,role,src,utmSource,utmCampaign,cfCountry,hold,now.toISOString().slice(0,10)).run();
    }
    return json({ok:true},200,cors);
  } catch(error) {
    console.error('Pre-registration failed:',error instanceof Error?error.message:'unknown');
    return json({error:'unavailable'},503,cors);
  }
}
