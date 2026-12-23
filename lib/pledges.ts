/**
 * The Great Signal "We're in" pledges (roama.tech/great-signal, brief 29 Nov 2026).
 *
 * Privacy model (no child data, no cookies, no raw IP):
 * - Only aggregate counters are stored: total, per country, per page language and per source code.
 *   "Your light" (4 Dec): plus an optional count per catalogue city (lib/pledge-cities.ts, migration 0014): only a catalogue id
 *   is accepted; the network-based suggestion is computed per request and never stored.
 *   No pledge row, no timestamp per pledge, no free text. The country is optional ("none" = prefer not to say).
 * - Pledges are a separate number from the verified-star count (/api/verified-stars). They are never added together.
 * - Abuse protection: Cloudflare Turnstile (invisible) plus a rate limit on a daily-salted HMAC of the network address.
 *   The salt is derived from PLEDGE_HASH_SECRET and the UTC day; the raw address is never stored or logged, and every
 *   rate-limit row is deleted 24 hours after it was created.
 * - The browser keeps a localStorage flag so the same device does not press twice. The worker sets no cookie.
 *
 * Every month (Kerem 23 Dec, migration 0017): an optional `event` code ("great-hug-2027-01") in the POST body and in
 * GET /api/pledges?event= and /api/pledges/map?event= counts and reads that event's own month; the answer repeats `month`,
 * so a page never shows another event's numbers. Without `event` (or with the December code) the December 2026 tables are
 * used, unchanged. A month takes pledges from 75 days before its 21st until the last 6 PM on Earth, then 409 event_closed.
 *
 * Storage is a dedicated D1 database (binding PLEDGES_DB), schema in d1/pledges/0001_init.sql.
 */

import {LEGACY_MONTH,isEventCode,monthOf,monthOpen} from './minute-month';
import {CITY_MIN_PLEDGES,suggestCity,validCityId,type CfLike} from './pledge-cities';

export const PLEDGE_LANGS=['en','tr','es','pt','de','fr'] as const;
export type PledgeLang=typeof PLEDGE_LANGS[number];

const SOCIAL_LANGS=['en','tr','es','pt','de','fr'];
/** Closed source vocabulary. Missing src = "direct"; anything else that is not listed = "other". Free text is never stored. */
export const PLEDGE_SOURCES:readonly string[]=Object.freeze([
  'direct','other','chain','pledge-share','ics','press','gs-live','home-band',
  // Host kit (1 Dec): the generic QR on the printed host poster and guide (roama.tech/great-signal?src=host).
  'host',
  // Reminders (3 Dec): links inside the calendar event and the WhatsApp reminder text.
  'cal','wa-remind',
  // Share card WhatsApp link (Kerem 3 Dec evening).
  'card-wa',
  ...SOCIAL_LANGS.map((lang)=>`tiktok-${lang}`),
  ...SOCIAL_LANGS.map((lang)=>`ig-${lang}`),
  ...SOCIAL_LANGS.map((lang)=>`wa-${lang}`),
]);

/** ISO 3166-1 alpha-2, same 249 codes as roama.tech's country list. "none" = prefer not to say. */
export const PLEDGE_COUNTRIES:ReadonlySet<string>=new Set(`AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV
BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES
ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE
IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY
MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU
NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM
SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC
VE VG VI VN VU WF WS YE YT ZA ZM ZW`.split(/\s+/));

/**
 * Accepted src rules, all in one place: the fixed list (PLEDGE_SOURCES) plus these patterns. Every pattern value is
 * lowercased first and limited to SOURCE_PATTERN_MAX characters; each matching value is its own per-src bucket.
 * - lead-<code>: Signal Keepers (community leaders' invite links, Kerem 30 Nov)
 * - fb-/tg-/wa-/rd-<code>: Facebook, Telegram, WhatsApp, Reddit posts (Kerem 30 Nov), e.g. fb-en, tg-tr
 * - ad-<code>: paid ads (Kerem 30 Nov), e.g. ad-meta-tr, ad-tiktok-en
 * Anything else becomes "other". Per-src counts are never in the public GET.
 */
export const SOURCE_PATTERNS:readonly RegExp[]=Object.freeze([/^lead-[a-z0-9-]+$/,/^(fb|tg|wa|rd)-[a-z0-9-]+$/,/^ad-[a-z0-9-]+$/]);
export const SOURCE_PATTERN_MAX=30;

/**
 * "Invite 3 families" (Kerem brief 5 Dec): a personal invite code made in the inviter's browser (crypto.getRandomValues),
 * "inv-" + 10 lowercase base32 characters. A pledge with such a src counts in ONE per-src bucket, "invite" (the codes are
 * never per-src buckets), plus +1 for that code in invite_joins (migration 0015). Nothing else about the join is stored.
 */
export const INVITE_CODE=/^inv-[a-z2-7]{10}$/;
export const INVITE_SOURCE='invite';
export const INVITES_MAX_CODES=3;
/** The code itself (lower-cased) when value is a valid invite code, else null. */
export function inviteCode(value:unknown):string|null {
  if(typeof value!=='string')return null;
  const code=value.trim().toLowerCase();
  return INVITE_CODE.test(code)?code:null;
}
// 10 → 25 (Kerem, 30 Nov): schools, libraries and mobile carriers share one network address.
export const PLEDGE_RATE_LIMIT_PER_DAY=25;
export const PLEDGE_RATE_TTL_MS=24*60*60*1000;
export const TURNSTILE_VERIFY_URL='https://challenges.cloudflare.com/turnstile/v0/siteverify';
const DEFAULT_ALLOWED_ORIGINS=['https://roama.tech','https://www.roama.tech'];

/** Minimal D1 surface used here (lets tests run the real SQL on node:sqlite). */
export interface D1Like {
  prepare(sql:string):D1StatementLike;
  batch(statements:D1StatementLike[]):Promise<unknown[]>;
}
export interface D1StatementLike {
  bind(...values:unknown[]):D1StatementLike;
  first<T=Record<string,unknown>>():Promise<T|null>;
  all<T=Record<string,unknown>>():Promise<{results:T[]}>;
  run():Promise<unknown>;
}

export interface PledgeEnv {
  PLEDGES_DB?:D1Like;
  PLEDGE_HASH_SECRET?:string;
  TURNSTILE_SECRET_KEY?:string;
  /** Comma-separated exact origins; an entry may start with "https://*." to allow subdomains of one host. */
  PLEDGE_ALLOWED_ORIGINS?:string;
  /** Optional comma-separated hostnames Turnstile must report (unset on staging, where test keys report example.com). */
  TURNSTILE_EXPECTED_HOSTNAMES?:string;
  /** "Your light" (4 Dec): "1" adds the per-city count `n` to /api/pledges/map. Default off: ids only. */
  PLEDGE_CITY_COUNTS?:string;
}

/** city: a catalogue id (lib/light-cities.json) or null. Unknown ids are dropped silently; the pledge still counts. */
export interface PledgeInput {country:string;lang:PledgeLang;src:string;utmSource:string;utmCampaign:string;token:string;city:string|null;invite?:string|null;month?:string}

/**
 * utm_source / utm_campaign (Kerem 2 Dec): optional, for the admin-only UTM report (pledge_utm, migration 0009).
 * Trimmed and lower-cased; at most UTM_MAX characters of [a-z0-9._-]. Missing or empty = "none"; anything else
 * (too long, other characters, not a string) = "other". The raw text is never stored.
 */
export const UTM_MAX=40;
export const UTM_PATTERN=/^[a-z0-9._-]+$/;
export function normalizeUtm(value:unknown):string {
  if(value===undefined||value===null)return 'none';
  if(typeof value!=='string')return 'other';
  const text=value.trim().toLowerCase();
  if(text==='')return 'none';
  return text.length<=UTM_MAX&&UTM_PATTERN.test(text)?text:'other';
}

export function normalizeSource(value:unknown):string {
  if(value===undefined||value===null||value==='')return 'direct';
  if(typeof value!=='string')return 'other';
  const src=value.trim().toLowerCase();
  if(PLEDGE_SOURCES.includes(src))return src;
  if(INVITE_CODE.test(src))return INVITE_SOURCE;
  return src.length<=SOURCE_PATTERN_MAX&&SOURCE_PATTERNS.some((pattern)=>pattern.test(src))?src:'other';
}

export function normalizeCountry(value:unknown):string|null {
  if(value===undefined||value===null||value===''||value==='none')return 'none';
  if(typeof value!=='string')return null;
  const code=value.trim().toUpperCase();
  return PLEDGE_COUNTRIES.has(code)?code:null;
}

/** Validates the JSON body. Returns an error code instead of throwing. */
export function parsePledgeBody(body:unknown):{ok:true;value:PledgeInput}|{ok:false;error:string} {
  if(!body||typeof body!=='object'||Array.isArray(body))return {ok:false,error:'invalid_body'};
  const record=body as Record<string,unknown>;
  const allowed=new Set(['country','lang','src','token','utm_source','utm_campaign','city','event']);
  if(Object.keys(record).some((key)=>!allowed.has(key)))return {ok:false,error:'unexpected_field'};
  if(record.event!==undefined&&!isEventCode(record.event))return {ok:false,error:'invalid_event'};
  if(typeof record.lang!=='string'||!(PLEDGE_LANGS as readonly string[]).includes(record.lang))return {ok:false,error:'invalid_lang'};
  const country=normalizeCountry(record.country);
  if(country===null)return {ok:false,error:'invalid_country'};
  if(typeof record.token!=='string'||record.token.length<1||record.token.length>2048)return {ok:false,error:'missing_token'};
  const invite=inviteCode(record.src);
  return {ok:true,value:{country,lang:record.lang as PledgeLang,src:normalizeSource(record.src),
    utmSource:normalizeUtm(record.utm_source),utmCampaign:normalizeUtm(record.utm_campaign),token:record.token,city:validCityId(record.city),
    // Only present when sent, so every other parsed body keeps its shape.
    ...(invite?{invite}:{}),
    ...(record.event!==undefined?{month:monthOf(record.event)}:{})}};
}

const encoder=new TextEncoder();
const hex=(buffer:ArrayBuffer)=>[...new Uint8Array(buffer)].map((byte)=>byte.toString(16).padStart(2,'0')).join('');
async function hmac(key:string|ArrayBuffer,message:string):Promise<ArrayBuffer> {
  const raw=typeof key==='string'?encoder.encode(key):new Uint8Array(key);
  const cryptoKey=await crypto.subtle.importKey('raw',raw,{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return crypto.subtle.sign('HMAC',cryptoKey,encoder.encode(message));
}

/** Daily salt = HMAC(secret, "pledge-salt:" + UTC day); key = HMAC(salt, address). The salt itself is never stored. */
export async function dailyNetworkKey(secret:string,address:string,now:Date):Promise<string> {
  if(!secret||secret.length<32)throw new Error('PLEDGE_HASH_SECRET must contain at least 32 characters.');
  const day=now.toISOString().slice(0,10);
  const salt=await hmac(secret,`pledge-salt:${day}`);
  return hex(await hmac(salt,address));
}

export interface TurnstileResult {success:boolean;hostname?:string;errorCodes:string[]}
export async function verifyTurnstile(token:string,secret:string,fetcher:typeof fetch=fetch):Promise<TurnstileResult> {
  const form=new FormData();
  form.append('secret',secret);
  form.append('response',token);
  // The visitor's address is deliberately not sent (remoteip is optional).
  try {
    const response=await fetcher(TURNSTILE_VERIFY_URL,{method:'POST',body:form});
    if(!response.ok)return {success:false,errorCodes:[`http_${response.status}`]};
    const data=await response.json() as {success?:boolean;hostname?:string;'error-codes'?:string[]};
    return {success:data.success===true,hostname:data.hostname,errorCodes:Array.isArray(data['error-codes'])?data['error-codes']:[]};
  } catch {
    return {success:false,errorCodes:['network_error']};
  }
}

/** Counts one attempt for this key inside its 24 h row; deletes every row older than 24 h first. */
export async function hitRateLimit(db:D1Like,key:string,now:Date,limit=PLEDGE_RATE_LIMIT_PER_DAY):Promise<boolean> {
  const nowMs=now.getTime();
  await db.prepare('DELETE FROM pledge_rate WHERE expires_at <= ?').bind(nowMs).run();
  const row=await db.prepare('INSERT INTO pledge_rate (key, count, expires_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = count + 1 RETURNING count')
    .bind(key,nowMs+PLEDGE_RATE_TTL_MS).first<{count:number}>();
  return Number(row?.count||0)<=limit;
}

/**
 * "Invite 3 families" (5 Dec, migration 0015): +1 for the invite code only (no IP, no time, no link to this pledge), outside
 * the main batch like pledge_city. Nothing about the code is logged.
 */
async function recordInviteJoin(db:D1Like,value:unknown):Promise<void> {
  const invite=inviteCode(value);
  if(!invite)return;
  try {
    await db.prepare('INSERT INTO invite_joins (code, count) VALUES (?, 1) ON CONFLICT(code) DO UPDATE SET count = count + 1').bind(invite).run();
  } catch {
    console.error('Invite join not counted.');
  }
}

export async function recordPledge(db:D1Like,input:Pick<PledgeInput,'country'|'lang'|'src'>&Partial<Pick<PledgeInput,'utmSource'|'utmCampaign'|'city'|'invite'>>,now:Date):Promise<void> {
  const day=now.toISOString().slice(0,10);
  const upsert='INSERT INTO pledge_counts (dimension, bucket, count) VALUES (?, ?, 1) ON CONFLICT(dimension, bucket) DO UPDATE SET count = count + 1';
  await db.batch([
    db.prepare(upsert).bind('total','all'),
    db.prepare(upsert).bind('country',input.country),
    db.prepare(upsert).bind('lang',input.lang),
    db.prepare(upsert).bind('src',input.src),
    // Daily report (admin only): UTC day x source x country, counts only.
    db.prepare('INSERT INTO pledge_daily (day, src, country, count) VALUES (?, ?, ?, 1) ON CONFLICT(day, src, country) DO UPDATE SET count = count + 1')
      .bind(day,input.src,input.country),
    // UTM report (admin only, 2 Dec): UTC day x utm_source x utm_campaign x country, counts only (migration 0009).
    db.prepare('INSERT INTO pledge_utm (day, utm_source, utm_campaign, country, count) VALUES (?, ?, ?, ?, 1) ON CONFLICT(day, utm_source, utm_campaign, country) DO UPDATE SET count = count + 1')
      .bind(day,normalizeUtm(input.utmSource),normalizeUtm(input.utmCampaign),input.country),
    db.prepare('INSERT INTO pledge_meta (id, updated) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET updated = excluded.updated').bind(now.toISOString()),
  ]);
  // "Your light" (4 Dec, migration 0014): one aggregate count per catalogue city, written after the main batch so a missing
  // table (worker deployed before the migration) never loses the pledge itself. Nothing about the city is logged.
  const city=validCityId(input.city);
  if(city) {
    try {
      await db.prepare('INSERT INTO pledge_city (city_id, count) VALUES (?, 1) ON CONFLICT(city_id) DO UPDATE SET count = count + 1').bind(city).run();
    } catch {
      console.error('Pledge city not counted.');
    }
  }
  await recordInviteJoin(db,input.invite);
}

/** One pledge for a monthly event (migration 0017), all counters in one batch. The invite join is the same as December's. */
export async function recordMonthPledge(db:D1Like,month:string,input:Parameters<typeof recordPledge>[1],now:Date):Promise<void> {
  const upsert='INSERT INTO event_pledge_counts (month, dimension, bucket, count) VALUES (?, ?, ?, 1) ON CONFLICT(month, dimension, bucket) DO UPDATE SET count = count + 1';
  const city=validCityId(input.city);
  await db.batch([
    db.prepare(upsert).bind(month,'total','all'),
    db.prepare(upsert).bind(month,'country',input.country),
    db.prepare(upsert).bind(month,'lang',input.lang),
    db.prepare(upsert).bind(month,'src',input.src),
    ...(city?[db.prepare(upsert).bind(month,'city',city)]:[]),
    db.prepare('INSERT INTO event_pledge_utm (month, day, utm_source, utm_campaign, country, count) VALUES (?, ?, ?, ?, ?, 1) ON CONFLICT(month, day, utm_source, utm_campaign, country) DO UPDATE SET count = count + 1')
      .bind(month,now.toISOString().slice(0,10),normalizeUtm(input.utmSource),normalizeUtm(input.utmCampaign),input.country),
    db.prepare('INSERT INTO event_pledge_updated (month, updated) VALUES (?, ?) ON CONFLICT(month) DO UPDATE SET updated = excluded.updated').bind(month,now.toISOString()),
  ]);
  await recordInviteJoin(db,input.invite);
}

/** Parses ?codes=a,b,c: 1..INVITES_MAX_CODES valid invite codes, else null. Duplicates keep their position. */
export function parseInviteCodes(value:string|null):string[]|null {
  if(value===null||value.length>200)return null;
  const parts=value.split(',');
  if(parts.length<1||parts.length>INVITES_MAX_CODES)return null;
  const codes=parts.map((part)=>inviteCode(part));
  return codes.every((code):code is string=>code!==null)?codes:null;
}

/** joined[i] = true when at least one pledge came in through codes[i]. Booleans only, never the count. */
export async function readInviteJoins(db:D1Like,codes:string[]):Promise<boolean[]> {
  const unique=[...new Set(codes)];
  const {results}=await db.prepare(`SELECT code FROM invite_joins WHERE count > 0 AND code IN (${unique.map(()=>'?').join(', ')})`)
    .bind(...unique).all<{code:string}>();
  const joined=new Set(results.map((row)=>String(row.code)));
  return codes.map((code)=>joined.has(code));
}

export interface PledgeTotals {total:number;countries:number;updated:string|null}
export async function readTotals(db:D1Like):Promise<PledgeTotals> {
  const [total,countries,meta]=await Promise.all([
    db.prepare("SELECT count FROM pledge_counts WHERE dimension = 'total' AND bucket = 'all'").first<{count:number}>(),
    db.prepare("SELECT COUNT(*) AS n FROM pledge_counts WHERE dimension = 'country' AND bucket <> 'none' AND count > 0").first<{n:number}>(),
    db.prepare('SELECT updated FROM pledge_meta WHERE id = 1').first<{updated:string|null}>(),
  ]);
  return {total:Number(total?.count||0),countries:Number(countries?.n||0),updated:meta?.updated||null};
}

export async function readMonthTotals(db:D1Like,month:string):Promise<PledgeTotals> {
  const [total,countries,meta]=await Promise.all([
    db.prepare("SELECT count FROM event_pledge_counts WHERE month = ? AND dimension = 'total'").bind(month).first<{count:number}>(),
    db.prepare("SELECT COUNT(*) AS n FROM event_pledge_counts WHERE month = ? AND dimension = 'country' AND bucket <> 'none' AND count > 0").bind(month).first<{n:number}>(),
    db.prepare('SELECT updated FROM event_pledge_updated WHERE month = ?').bind(month).first<{updated:string}>(),
  ]);
  return {total:Number(total?.count||0),countries:Number(countries?.n||0),updated:meta?.updated||null};
}

export interface PledgeMap {total:number;countryCount:number;countries:Array<{code:string}>;cities:Array<{id:string;n?:number}>;glow:string[]}
/** Kerem 4 Dec: one participation light per country, only where at least this many real pledges exist (no number shown). */
export const PLEDGE_GLOW_MIN=3;
/**
 * Public map data (/api/pledges/map, site brief 30 Nov §B): only the codes of countries with at least one pledge,
 * sorted, never a per-country number (so a small country does not point at one family). "none" is not a country.
 */
export async function readMap(db:D1Like,opts:{cityCounts?:boolean}={}):Promise<PledgeMap> {
  const [total,{results},cityRows]=await Promise.all([
    db.prepare("SELECT count FROM pledge_counts WHERE dimension = 'total' AND bucket = 'all'").first<{count:number}>(),
    db.prepare("SELECT bucket, count FROM pledge_counts WHERE dimension = 'country' AND bucket <> 'none' AND count > 0 ORDER BY bucket").all<{bucket:string;count:number}>(),
    // "Your light" (4 Dec): only cities with at least CITY_MIN_PLEDGES pledges; before migration 0014 simply none.
    db.prepare('SELECT city_id, count FROM pledge_city WHERE count >= ? ORDER BY city_id').bind(CITY_MIN_PLEDGES).all<{city_id:string;count:number}>()
      .catch(()=>({results:[] as Array<{city_id:string;count:number}>})),
  ]);
  return publicMap(Number(total?.count||0),results,cityRows.results,opts);
}

/** The same for one event month (migration 0017). */
export async function readMonthMap(db:D1Like,month:string,opts:{cityCounts?:boolean}={}):Promise<PledgeMap> {
  const {results}=await db.prepare("SELECT dimension, bucket, count FROM event_pledge_counts WHERE month = ? AND dimension IN ('total', 'country', 'city') AND count > 0 ORDER BY bucket")
    .bind(month).all<{dimension:string;bucket:string;count:number}>();
  const of=(dimension:string)=>results.filter((row)=>row.dimension===dimension);
  return publicMap(Number(of('total')[0]?.count||0),of('country'),of('city').map((row)=>({city_id:row.bucket,count:row.count})),opts);
}

/** The public rules in one place: country codes without numbers, glow from PLEDGE_GLOW_MIN, cities from CITY_MIN_PLEDGES. */
function publicMap(total:number,results:Array<{bucket:string;count:number}>,cityRows:Array<{city_id:string;count:number}>,opts:{cityCounts?:boolean}):PledgeMap {
  const known=results.filter((row)=>PLEDGE_COUNTRIES.has(String(row.bucket)));
  const countries=known.map((row)=>({code:String(row.bucket)}));
  // glow: codes only (never the per-country number), for countries with >= PLEDGE_GLOW_MIN pledges.
  const glow=known.filter((row)=>Number(row.count)>=PLEDGE_GLOW_MIN).map((row)=>String(row.bucket));
  const cities=cityRows.filter((row)=>validCityId(row.city_id)===row.city_id&&Number(row.count)>=CITY_MIN_PLEDGES)
    .map((row)=>(opts.cityCounts?{id:row.city_id,n:Number(row.count)}:{id:row.city_id}));
  return {total,countryCount:countries.length,countries,cities,glow};
}

/**
 * Full aggregate breakdown incl. per-src and per-lead counts. NOT public: GET /api/pledges returns only
 * {total, countries, updated}. Read it internally with (staging shown; production uses its own database name):
 *   npx wrangler d1 execute roama-signal-quest-staging-pledges --env staging --remote \
 *     --command "SELECT bucket, count FROM pledge_counts WHERE dimension = 'src' AND bucket LIKE 'lead-%' ORDER BY count DESC"
 */
export interface DailyRow {day:string;src:string;country:string;count:number}
const DAY=/^\d{4}-\d{2}-\d{2}$/;
/** Admin-only daily report rows (UTC day x source x country). `prefix` narrows to e.g. "ad-" or "lead-". */
export async function readDaily(db:D1Like,opts:{from?:string|null;to?:string|null;prefix?:string|null}={}):Promise<DailyRow[]> {
  const from=opts.from&&DAY.test(opts.from)?opts.from:'0000-00-00';
  const to=opts.to&&DAY.test(opts.to)?opts.to:'9999-99-99';
  const prefix=opts.prefix&&/^[a-z0-9-]{1,30}$/.test(opts.prefix)?opts.prefix:'';
  const {results}=await db.prepare('SELECT day, src, country, count FROM pledge_daily WHERE day >= ? AND day <= ? AND src LIKE ? ORDER BY day, src, country')
    .bind(from,to,`${prefix}%`).all<DailyRow>();
  return results.map((row)=>({day:row.day,src:row.src,country:row.country,count:Number(row.count)}));
}
export function dailyCsv(rows:DailyRow[]):string {
  return ['day,src,country,count',...rows.map((row)=>`${row.day},${row.src},${row.country},${row.count}`)].join('\n')+'\n';
}

export interface UtmRow {day:string;utm_source:string;utm_campaign:string;country:string;count:number}
/** Admin-only UTM report rows. `source` / `campaign` are exact (normalised) values; an invalid filter is ignored. */
export async function readUtm(db:D1Like,opts:{from?:string|null;to?:string|null;source?:string|null;campaign?:string|null}={}):Promise<UtmRow[]> {
  const from=opts.from&&DAY.test(opts.from)?opts.from:'0000-00-00';
  const to=opts.to&&DAY.test(opts.to)?opts.to:'9999-99-99';
  const exact=(value?:string|null)=>(value&&value.length<=UTM_MAX&&UTM_PATTERN.test(value)?value:null);
  const source=exact(opts.source);
  const campaign=exact(opts.campaign);
  const {results}=await db.prepare('SELECT day, utm_source, utm_campaign, country, count FROM pledge_utm WHERE day >= ? AND day <= ? AND (? IS NULL OR utm_source = ?) AND (? IS NULL OR utm_campaign = ?) ORDER BY day, utm_source, utm_campaign, country')
    .bind(from,to,source,source,campaign,campaign).all<UtmRow>();
  return results.map((row)=>({day:row.day,utm_source:row.utm_source,utm_campaign:row.utm_campaign,country:row.country,count:Number(row.count)}));
}
export function utmCsv(rows:UtmRow[]):string {
  return ['day,utm_source,utm_campaign,country,count',...rows.map((row)=>`${row.day},${row.utm_source},${row.utm_campaign},${row.country},${row.count}`)].join('\n')+'\n';
}

export async function readBreakdown(db:D1Like):Promise<Record<string,Record<string,number>>> {
  const {results}=await db.prepare('SELECT dimension, bucket, count FROM pledge_counts ORDER BY dimension, bucket').all<{dimension:string;bucket:string;count:number}>();
  const out:Record<string,Record<string,number>>={};
  for(const row of results)(out[row.dimension]||={})[row.bucket]=Number(row.count);
  return out;
}

export function originAllowed(origin:string|null,configured?:string):boolean {
  if(!origin)return false;
  const entries=(configured?configured.split(','):DEFAULT_ALLOWED_ORIGINS).map((entry)=>entry.trim()).filter(Boolean);
  let parsed:URL;
  try {parsed=new URL(origin);} catch {return false;}
  return entries.some((entry)=>{
    if(entry.startsWith('https://*.')) {
      const host=entry.slice('https://*.'.length);
      return parsed.protocol==='https:'&&parsed.hostname.endsWith(`.${host}`)&&!parsed.port;
    }
    return entry===parsed.origin;
  });
}

export const json=(body:unknown,status:number,headers:Record<string,string>)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json; charset=utf-8',...headers}});
export const PUBLIC_READ={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET','Referrer-Policy':'no-referrer'};

export interface PledgeDeps {now?:()=>Date;fetcher?:typeof fetch}

/** Handles /api/pledge, /api/pledges, /api/pledges/map, /api/pledges/where, /api/pledge/country and /api/invites. Returns null for every other path. */
export async function handlePledgeApi(request:Request,env:PledgeEnv,deps:PledgeDeps={}):Promise<Response|null> {
  const url=new URL(request.url);
  const path=url.pathname.replace(/\/+$/,'');
  if(!['/api/pledge','/api/pledges','/api/pledges/map','/api/pledges/where','/api/pledge/country','/api/invites'].includes(path))return null;
  const now=deps.now?deps.now():new Date();
  // ?event= on the two public reads: null = December 2026 (its own tables), else that event's month.
  const eventParam=path==='/api/pledges'||path==='/api/pledges/map'?url.searchParams.get('event'):null;
  if(eventParam!==null&&!isEventCode(eventParam))return json({error:'invalid_event'},400,{...PUBLIC_READ,'Cache-Control':'no-store'});
  const readMonth=eventParam===null?null:monthOf(eventParam);
  const monthField=readMonth===null?{}:{month:readMonth};
  const own=readMonth!==null&&readMonth!==LEGACY_MONTH?readMonth:null;

  if(path==='/api/pledges') {
    if(request.method==='OPTIONS')return new Response(null,{status:204,headers:{...PUBLIC_READ,'Access-Control-Max-Age':'86400'}});
    if(request.method!=='GET'&&request.method!=='HEAD')return json({error:'method_not_allowed'},405,{...PUBLIC_READ,Allow:'GET'});
    if(!env.PLEDGES_DB)return json({total:null,countries:null,updated:null,error:'unavailable'},503,{...PUBLIC_READ,'Cache-Control':'no-store'});
    try {
      // Load test 30 Nov: serve GETs from the Cloudflare edge cache for 30 s to keep D1 reads low at 18:00 peaks.
      const cache=request.method==='GET'?(globalThis as {caches?:{default?:Cache}}).caches?.default:undefined;
      if(cache){const hit=await cache.match(request);if(hit)return hit;}
      const response=json({...(own?await readMonthTotals(env.PLEDGES_DB,own):await readTotals(env.PLEDGES_DB)),...monthField},200,{...PUBLIC_READ,'Cache-Control':'public, max-age=30'});
      if(cache)await cache.put(request,response.clone());
      return response;
    } catch(error) {
      console.error('Pledge totals unavailable:',error instanceof Error?error.message:'unknown');
      return json({total:null,countries:null,updated:null,error:'unavailable'},503,{...PUBLIC_READ,'Cache-Control':'no-store'});
    }
  }

  if(path==='/api/pledges/map') {
    // Same public rules as /api/pledges (no cookies, no referrer, CORS *, 30 s edge cache); /api/pledges keeps its shape.
    if(request.method==='OPTIONS')return new Response(null,{status:204,headers:{...PUBLIC_READ,'Access-Control-Max-Age':'86400'}});
    if(request.method!=='GET'&&request.method!=='HEAD')return json({error:'method_not_allowed'},405,{...PUBLIC_READ,Allow:'GET'});
    const unavailable=()=>json({total:null,countryCount:null,countries:[],cities:[],error:'unavailable'},503,{...PUBLIC_READ,'Cache-Control':'no-store'});
    if(!env.PLEDGES_DB)return unavailable();
    try {
      const cache=request.method==='GET'?(globalThis as {caches?:{default?:Cache}}).caches?.default:undefined;
      if(cache){const hit=await cache.match(request);if(hit)return hit;}
      const response=json({...(own?await readMonthMap(env.PLEDGES_DB,own,{cityCounts:env.PLEDGE_CITY_COUNTS==='1'}):await readMap(env.PLEDGES_DB,{cityCounts:env.PLEDGE_CITY_COUNTS==='1'})),...monthField},200,{...PUBLIC_READ,'Cache-Control':'public, max-age=30'});
      if(cache)await cache.put(request,response.clone());
      return response;
    } catch(error) {
      console.error('Pledge map unavailable:',error instanceof Error?error.message:'unknown');
      return unavailable();
    }
  }

  if(path==='/api/pledges/where') {
    // "Your light" (4 Dec): the NEAREST catalogue city to Cloudflare's network estimate, to pre-fill the optional city field.
    // Computed per request from request.cf; nothing is stored or logged, and the browser may change it.
    if(request.method==='OPTIONS')return new Response(null,{status:204,headers:{...PUBLIC_READ,'Access-Control-Max-Age':'86400'}});
    if(request.method!=='GET')return json({error:'method_not_allowed'},405,{...PUBLIC_READ,Allow:'GET'});
    const cf=(request as Request&{cf?:CfLike}).cf;
    return json({city:suggestCity(cf)},200,{...PUBLIC_READ,'Cache-Control':'private, no-store',Vary:'*'});
  }

  if(path==='/api/invites') {
    // "Invite 3 families" (5 Dec): has anyone joined through my invite codes? Booleans only, never a count; no edge cache,
    // no logging of the codes (only the inviter's browser knows them).
    const headers={...PUBLIC_READ,'Cache-Control':'private, no-store'};
    if(request.method==='OPTIONS')return new Response(null,{status:204,headers:{...PUBLIC_READ,'Access-Control-Max-Age':'86400'}});
    if(request.method!=='GET')return json({error:'method_not_allowed'},405,{...headers,Allow:'GET'});
    const codes=parseInviteCodes(url.searchParams.get('codes'));
    if(!codes)return json({error:'invalid_codes'},400,headers);
    if(!env.PLEDGES_DB)return json({joined:codes.map(()=>false),error:'unavailable'},503,headers);
    try {
      return json({joined:await readInviteJoins(env.PLEDGES_DB,codes)},200,headers);
    } catch {
      // Before migration 0015 (or any read error): nobody joined yet as far as the page can tell. Codes are not logged.
      return json({joined:codes.map(()=>false)},200,headers);
    }
  }

  if(path==='/api/pledge/country') {
    // Only the visitor's own coarse country (Cloudflare edge), to pre-fill the optional field. Nothing is stored.
    if(request.method==='OPTIONS')return new Response(null,{status:204,headers:{...PUBLIC_READ,'Access-Control-Max-Age':'86400'}});
    if(request.method!=='GET')return json({error:'method_not_allowed'},405,{...PUBLIC_READ,Allow:'GET'});
    const cf=(request as Request&{cf?:CfLike}).cf;
    const country=typeof cf?.country==='string'&&PLEDGE_COUNTRIES.has(cf.country.toUpperCase())?cf.country.toUpperCase():null;
    // "Your light" (4 Dec): the same nearest-catalogue-city suggestion as /api/pledges/where, so the page needs no extra GET.
    return json({country,city:suggestCity(cf)},200,{...PUBLIC_READ,'Cache-Control':'private, no-store',Vary:'*'});
  }

  // POST /api/pledge
  const origin=request.headers.get('Origin');
  const allowed=originAllowed(origin,env.PLEDGE_ALLOWED_ORIGINS);
  const cors:Record<string,string>=allowed&&origin?{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST','Access-Control-Allow-Headers':'Content-Type',Vary:'Origin','Cache-Control':'no-store'}:{'Cache-Control':'no-store',Vary:'Origin'};
  if(request.method==='OPTIONS')return new Response(null,{status:allowed?204:403,headers:{...cors,'Access-Control-Max-Age':'86400'}});
  if(request.method!=='POST')return json({error:'method_not_allowed'},405,{...cors,Allow:'POST'});
  if(!allowed)return json({error:'origin_not_allowed'},403,cors);
  if(!env.PLEDGES_DB||!env.TURNSTILE_SECRET_KEY||!env.PLEDGE_HASH_SECRET||env.PLEDGE_HASH_SECRET.length<32)return json({error:'unavailable'},503,cors);
  const length=Number(request.headers.get('Content-Length')||0);
  if(length>4096)return json({error:'too_large'},413,cors);
  let body:unknown;
  try {
    const text=await request.text();
    if(text.length>4096)return json({error:'too_large'},413,cors);
    body=JSON.parse(text);
  } catch {return json({error:'invalid_json'},400,cors);}
  const parsed=parsePledgeBody(body);
  if(!parsed.ok)return json({error:parsed.error},400,cors);
  const month=parsed.value.month;
  if(month!==undefined&&!monthOpen(month,now))return json({error:'event_closed'},409,cors);
  const ownMonth=month!==undefined&&month!==LEGACY_MONTH?month:null;

  const address=request.headers.get('CF-Connecting-IP')||'unknown';
  try {
    // Table first: a missing migration 0017 fails closed before a rate-limit try or a Turnstile call is spent.
    if(ownMonth)await env.PLEDGES_DB.prepare('SELECT 1 FROM event_pledge_counts LIMIT 1').first();
    const key=await dailyNetworkKey(env.PLEDGE_HASH_SECRET,address,now);
    if(!await hitRateLimit(env.PLEDGES_DB,key,now))return json({error:'rate_limited'},429,{...cors,'Retry-After':'3600'});
    const check=await verifyTurnstile(parsed.value.token,env.TURNSTILE_SECRET_KEY,deps.fetcher);
    const expected=(env.TURNSTILE_EXPECTED_HOSTNAMES||'').split(',').map((host)=>host.trim()).filter(Boolean);
    if(!check.success||(expected.length&&!expected.includes(check.hostname||'')))return json({error:'verification_failed'},403,cors);
    if(ownMonth)await recordMonthPledge(env.PLEDGES_DB,ownMonth,parsed.value,now);
    else await recordPledge(env.PLEDGES_DB,parsed.value,now);
  } catch(error) {
    console.error('Pledge failed:',error instanceof Error?error.message:'unknown');
    return json({error:'unavailable'},503,cors);
  }
  // Load test 30 Nov: once the pledge is recorded it is a success, even if reading the totals fails under load
  // (a 503 here made the site show "failed", the family retried and was counted twice).
  let totals:PledgeTotals|{total:null;countries:null;updated:null}={total:null,countries:null,updated:null};
  try {totals=ownMonth?await readMonthTotals(env.PLEDGES_DB,ownMonth):await readTotals(env.PLEDGES_DB);} catch(error) {
    console.error('Pledge totals unavailable after a recorded pledge:',error instanceof Error?error.message:'unknown');
  }
  return json({ok:true,...totals,...(month!==undefined?{month}:{})},200,cors);
}
