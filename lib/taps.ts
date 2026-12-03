/**
 * Reminder tap counts (Kerem 3 Dec 2026): how often "Add to my calendar" (Google link / .ics download) and "Remind me on
 * WhatsApp" were pressed, per UTC day, event code and page language. Aggregate only: no IP, no cookie, no person, no per-tap
 * row. Website only, never the Kids-category app.
 *
 * POST /api/taps {event, kind, lang} -> 204 (no body).
 *   event: an event code ("<slug>-20YY-MM", lib/hosts.ts isEventCode, e.g. great-signal-2026-12, great-hug-2027-01).
 *   kind:  cal-google | cal-ics | wa-remind | card-share | card-wa.   lang: en | tr | es | pt | de | fr.   Any other key = 400 unexpected_field.
 *   Allowed origins only (PLEDGE_ALLOWED_ORIGINS). No Turnstile (a counter). Per-network daily limit (TAPS_RATE_LIMIT_PER_DAY,
 *   daily-salted HMAC key in pledge_rate, "taps:" key space, rows deleted after 24 h): over the limit = 429, not counted.
 *   Any Content-Type is read as JSON, so navigator.sendBeacon(url, new Blob([json], {type:'text/plain'})) works without a
 *   CORS preflight.
 * Admin (X-Admin-Key = ADMIN_KEY, else 404):
 *   GET /api/admin/taps[?event=][&format=json] -> {total, totals:{event,kind,lang}, rows:[{day,event,kind,lang,count}]}
 *   GET /api/admin/taps?format=csv[&event=]    -> day,event,kind,lang,count
 * Missing table (migration 0011 not applied): every path answers 503 and nothing is counted.
 */
import {PLEDGE_LANGS,dailyNetworkKey,hitRateLimit,json,originAllowed,type D1Like} from './pledges';
import {HOST_DEFAULT_EVENT,adminAllowed,isEventCode} from './hosts';
import {csvCell,type ListsDeps,type ListsEnv} from './lists';

export const TAPS_PATH='/api/taps';
export const TAPS_ADMIN_PATH='/api/admin/taps';
// + share card (Kerem 3 Dec evening): 'card-share' (Web Share / download of the story card), 'card-wa' (WhatsApp send).
export const TAP_KINDS=['cal-google','cal-ics','wa-remind','card-share','card-wa'] as const;
export type TapKind=typeof TAP_KINDS[number];
export const TAPS_RATE_LIMIT_PER_DAY=30;

export interface TapInput {event:string;kind:TapKind;lang:string}

/** Same event codes as the pre-registration, plus The Great Signal code spelled out (it already matches the pattern). */
export const isTapEvent=(value:unknown):value is string=>value===HOST_DEFAULT_EVENT||isEventCode(value);

export function parseTapBody(body:unknown):{ok:true;value:TapInput}|{ok:false;error:string} {
  if(!body||typeof body!=='object'||Array.isArray(body))return {ok:false,error:'invalid_body'};
  const record=body as Record<string,unknown>;
  const allowed=new Set(['event','kind','lang']);
  if(Object.keys(record).some((key)=>!allowed.has(key)))return {ok:false,error:'unexpected_field'};
  if(!isTapEvent(record.event))return {ok:false,error:'invalid_event'};
  if(typeof record.kind!=='string'||!(TAP_KINDS as readonly string[]).includes(record.kind))return {ok:false,error:'invalid_kind'};
  if(typeof record.lang!=='string'||!(PLEDGE_LANGS as readonly string[]).includes(record.lang))return {ok:false,error:'invalid_lang'};
  return {ok:true,value:{event:record.event,kind:record.kind as TapKind,lang:record.lang}};
}

export async function recordTap(db:D1Like,input:TapInput,now:Date):Promise<void> {
  await db.prepare('INSERT INTO taps (day, event, kind, lang, count) VALUES (?, ?, ?, ?, 1) ON CONFLICT(day, event, kind, lang) DO UPDATE SET count = count + 1')
    .bind(now.toISOString().slice(0,10),input.event,input.kind,input.lang).run();
}

export interface TapRow {day:string;event:string;kind:string;lang:string;count:number}

export async function readTaps(db:D1Like,event?:string|null):Promise<TapRow[]> {
  const statement=db.prepare(`SELECT day, event, kind, lang, count FROM taps${event?' WHERE event = ?':''} ORDER BY day, event, kind, lang`);
  const {results}=await (event?statement.bind(event):statement).all<TapRow>();
  return results.map((row)=>({day:row.day,event:row.event,kind:row.kind,lang:row.lang,count:Number(row.count)}));
}

export function summarizeTaps(rows:TapRow[]) {
  const totals={event:{} as Record<string,number>,kind:{} as Record<string,number>,lang:{} as Record<string,number>};
  let total=0;
  for(const row of rows) {
    total+=row.count;
    for(const key of ['event','kind','lang'] as const)totals[key][row[key]]=(totals[key][row[key]]||0)+row.count;
  }
  return {total,totals,rows};
}

/** Handles /api/taps and /api/admin/taps. Returns null for every other path. */
export async function handleTapsApi(request:Request,env:ListsEnv,deps:Pick<ListsDeps,'now'>={}):Promise<Response|null> {
  const url=new URL(request.url);
  const path=url.pathname.replace(/\/+$/,'');
  if(path!==TAPS_PATH&&path!==TAPS_ADMIN_PATH)return null;
  const now=deps.now?deps.now():new Date();
  const db=env.PLEDGES_DB;

  if(path===TAPS_ADMIN_PATH) {
    const headers={'Cache-Control':'no-store'};
    if(!await adminAllowed(request,env.ADMIN_KEY))return json({error:'not_found'},404,headers);
    if(!db)return json({error:'unavailable'},503,headers);
    if(request.method!=='GET')return json({error:'method_not_allowed'},405,{...headers,Allow:'GET'});
    const event=url.searchParams.get('event')||null;
    if(event!==null&&!isTapEvent(event))return json({error:'invalid_event'},400,headers);
    const format=url.searchParams.get('format')||'json';
    if(format!=='json'&&format!=='csv')return json({error:'invalid_format'},400,headers);
    try {
      const rows=await readTaps(db,event);
      if(format==='csv') {
        const lines=rows.map((row)=>[row.day,row.event,row.kind,row.lang,String(row.count)].map(csvCell).join(','));
        return new Response(`day,event,kind,lang,count\n${lines.map((line)=>`${line}\n`).join('')}`,{status:200,headers:{...headers,'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="taps.csv"'}});
      }
      return json(summarizeTaps(rows),200,headers);
    } catch(error) {
      console.error('Taps admin unavailable:',error instanceof Error?error.message:'unknown');
      return json({error:'unavailable'},503,headers);
    }
  }

  const origin=request.headers.get('Origin');
  const allowed=originAllowed(origin,env.PLEDGE_ALLOWED_ORIGINS);
  const cors:Record<string,string>=allowed&&origin?{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST','Access-Control-Allow-Headers':'Content-Type',Vary:'Origin','Cache-Control':'no-store'}:{'Cache-Control':'no-store',Vary:'Origin'};
  if(request.method==='OPTIONS')return new Response(null,{status:allowed?204:403,headers:{...cors,'Access-Control-Max-Age':'86400'}});
  if(request.method!=='POST')return json({error:'method_not_allowed'},405,{...cors,Allow:'POST'});
  if(!allowed)return json({error:'origin_not_allowed'},403,cors);
  if(!db||!env.PLEDGE_HASH_SECRET||env.PLEDGE_HASH_SECRET.length<32)return json({error:'unavailable'},503,cors);
  if(Number(request.headers.get('Content-Length')||0)>1024)return json({error:'too_large'},413,cors);
  let body:unknown;
  try {
    const text=await request.text();
    if(text.length>1024)return json({error:'too_large'},413,cors);
    body=JSON.parse(text);
  } catch {return json({error:'invalid_json'},400,cors);}
  const parsed=parseTapBody(body);
  if(!parsed.ok)return json({error:parsed.error},400,cors);
  try {
    // Table first: a missing migration fails closed before a rate-limit row is spent.
    await db.prepare('SELECT 1 FROM taps LIMIT 1').first();
    const key=await dailyNetworkKey(env.PLEDGE_HASH_SECRET,`taps:${request.headers.get('CF-Connecting-IP')||'unknown'}`,now);
    if(!await hitRateLimit(db,key,now,TAPS_RATE_LIMIT_PER_DAY))return json({error:'rate_limited'},429,{...cors,'Retry-After':'3600'});
    await recordTap(db,parsed.value,now);
    return new Response(null,{status:204,headers:cors});
  } catch(error) {
    console.error('Tap count failed:',error instanceof Error?error.message:'unknown');
    return json({error:'unavailable'},503,cors);
  }
}
