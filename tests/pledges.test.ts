import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {
  PLEDGE_RATE_LIMIT_PER_DAY,PLEDGE_SOURCES,TURNSTILE_VERIFY_URL,dailyNetworkKey,handlePledgeApi,normalizeSource,
  originAllowed,parsePledgeBody,readBreakdown,type D1Like,type D1StatementLike,type PledgeEnv,
} from '@/lib/pledges';

/** Wraps node:sqlite in the small D1 surface the worker uses, so the real schema and SQL are exercised. */
function sqliteD1():{db:D1Like;raw:DatabaseSync} {
  const raw=new DatabaseSync(':memory:');
  for(const file of ['0001_init.sql','0003_daily.sql','0009_pledge_utm.sql'])raw.exec(readFileSync(new URL(`../d1/pledges/${file}`,import.meta.url),'utf8'));
  const statement=(sql:string,values:unknown[]=[]):D1StatementLike=>({
    bind:(...next:unknown[])=>statement(sql,next),
    first:async<T>()=>(raw.prepare(sql).get(...values as never[]) as T)??null,
    all:async<T>()=>({results:raw.prepare(sql).all(...values as never[]) as T[]}),
    run:async()=>raw.prepare(sql).run(...values as never[]),
  });
  return {raw,db:{prepare:(sql)=>statement(sql),batch:async(list)=>{
    raw.exec('BEGIN');
    try {const out=[];for(const item of list)out.push(await item.run());raw.exec('COMMIT');return out;}
    catch(error) {raw.exec('ROLLBACK');throw error;}
  }}};
}

const ORIGIN='https://feature-great-signal-1800.roama-tech-site.pages.dev';
const SECRET='test-only-pledge-hash-secret-000000000000';
let store:ReturnType<typeof sqliteD1>;
let env:PledgeEnv;
const turnstile=vi.fn();
const fetcher=(async(url:string|URL|Request,init?:RequestInit)=>turnstile(String(url),init)) as typeof fetch;
const now=()=>new Date('2026-12-01T10:00:00Z');

const post=(body:unknown,{ip='203.0.113.9',origin=ORIGIN as string|null}={})=>new Request('https://staging.example/api/pledge',{
  method:'POST',body:JSON.stringify(body),
  headers:{'Content-Type':'application/json','CF-Connecting-IP':ip,...(origin?{Origin:origin}:{})},
});
const pledge=(body:Record<string,unknown>,options?:{ip?:string;origin?:string|null},clock=now)=>
  handlePledgeApi(post({token:'XXXX.DUMMY.TOKEN',...body},options),env,{now:clock,fetcher}) as Promise<Response>;

beforeEach(()=>{
  store=sqliteD1();
  env={PLEDGES_DB:store.db,PLEDGE_HASH_SECRET:SECRET,TURNSTILE_SECRET_KEY:'1x0000000000000000000000000000000AA',PLEDGE_ALLOWED_ORIGINS:'https://roama.tech,https://*.roama-tech-site.pages.dev'};
  turnstile.mockReset();
  turnstile.mockImplementation(async()=>new Response(JSON.stringify({success:true,hostname:'example.com'})));
});

describe('pledge storage is aggregate-only',()=>{
  it('stores only total, country, language and source counters, with no IP, token or free text anywhere',async()=>{
    expect((await pledge({country:'TR',lang:'tr',src:'chain'})).status).toBe(200);
    expect((await pledge({country:'BR',lang:'pt',src:'pledge-share'},{ip:'198.51.100.7'})).status).toBe(200);
    expect((await pledge({lang:'en',src:'Hello <b>free text</b>'},{ip:'192.0.2.1'})).status).toBe(200);
    expect(await readBreakdown(store.db)).toEqual({
      total:{all:3},country:{TR:1,BR:1,none:1},lang:{tr:1,pt:1,en:1},src:{chain:1,'pledge-share':1,other:1},
    });
    const dump=JSON.stringify(['pledge_counts','pledge_daily','pledge_meta','pledge_rate','pledge_utm'].map((table)=>store.raw.prepare(`SELECT * FROM ${table}`).all()));
    for(const secret of ['203.0.113.9','198.51.100.7','192.0.2.1','XXXX.DUMMY.TOKEN','free text','Hello'])expect(dump).not.toContain(secret);
    const tables=store.raw.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map((row)=>(row as {name:string}).name);
    // + pledge_daily (30 Nov daily report: UTC day x source x country counts only).
    // + pledge_utm (2 Dec UTM report: UTC day x utm_source x utm_campaign x country counts only).
    expect(tables).toEqual(['pledge_counts','pledge_daily','pledge_meta','pledge_rate','pledge_utm']);
  });

  it('accepts chain, pledge-share and ics from day one and counts each separately; unknown sources become "other"',async()=>{
    for(const [index,src] of ['chain','pledge-share','ics','ics','evil.example/?x=1',''].entries())
      expect((await pledge({lang:'en',src},{ip:`10.0.0.${index}`})).status).toBe(200);
    expect((await readBreakdown(store.db)).src).toEqual({chain:1,'pledge-share':1,ics:2,other:1,direct:1});
    expect(normalizeSource(undefined)).toBe('direct');
    expect(normalizeSource('CHAIN')).toBe('chain');
    expect(normalizeSource(42)).toBe('other');
    expect(PLEDGE_SOURCES).toEqual(expect.arrayContaining(['chain','pledge-share','ics','tiktok-pt','ig-fr','wa-tr']));
  });

  it('returns {total, countries, updated} publicly, without cookies, and never adds verified stars',async()=>{
    await pledge({country:'TR',lang:'tr'});
    await pledge({country:'TR',lang:'tr'},{ip:'10.1.1.1'});
    await pledge({country:'none',lang:'en'},{ip:'10.1.1.2'});
    const response=await handlePledgeApi(new Request('https://staging.example/api/pledges'),env) as Response;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({total:3,countries:1,updated:'2026-12-01T10:00:00.000Z'});
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=30');
    expect(response.headers.get('Set-Cookie')).toBeNull();
  });

  it('starts at zero and reports 503 (never a made-up number) without storage',async()=>{
    const empty=await handlePledgeApi(new Request('https://staging.example/api/pledges'),env) as Response;
    expect(await empty.json()).toEqual({total:0,countries:0,updated:null});
    const missing=await handlePledgeApi(new Request('https://staging.example/api/pledges'),{}) as Response;
    expect(missing.status).toBe(503);
    expect((await missing.json()).total).toBeNull();
  });
});

describe('abuse protection',()=>{
  it('keys the rate limit on a daily-salted HMAC of the address, never the address itself',async()=>{
    const day1=await dailyNetworkKey(SECRET,'203.0.113.9',new Date('2026-12-01T23:59:59Z'));
    const day2=await dailyNetworkKey(SECRET,'203.0.113.9',new Date('2026-12-02T00:00:00Z'));
    expect(day1).toMatch(/^[0-9a-f]{64}$/);
    expect(day1).not.toBe(day2);
    expect(day1).toBe(await dailyNetworkKey(SECRET,'203.0.113.9',new Date('2026-12-01T00:00:00Z')));
    await expect(dailyNetworkKey('short','1.2.3.4',new Date())).rejects.toThrow();
  });

  it('the per-network daily limit is 25 (Kerem, 30 Nov; was 10)',()=>{
    expect(PLEDGE_RATE_LIMIT_PER_DAY).toBe(25);
  });

  it(`allows ${PLEDGE_RATE_LIMIT_PER_DAY} attempts per network per day, then 429`,async()=>{
    for(let index=0;index<PLEDGE_RATE_LIMIT_PER_DAY;index+=1)expect((await pledge({lang:'en'})).status).toBe(200);
    const blocked=await pledge({lang:'en'});
    expect(blocked.status).toBe(429);
    expect((await readBreakdown(store.db)).total.all).toBe(PLEDGE_RATE_LIMIT_PER_DAY);
    expect((await pledge({lang:'en'},{ip:'203.0.113.10'})).status).toBe(200);
  });

  it('deletes rate-limit rows 24 hours after they were created',async()=>{
    await pledge({lang:'en'});
    expect(store.raw.prepare('SELECT COUNT(*) AS n FROM pledge_rate').get()).toEqual({n:1});
    await pledge({lang:'en'},{ip:'198.51.100.1'},()=>new Date('2026-12-02T10:00:00.001Z'));
    const rows=store.raw.prepare('SELECT expires_at FROM pledge_rate').all() as Array<{expires_at:number}>;
    expect(rows).toHaveLength(1);
    expect(rows[0].expires_at).toBe(Date.parse('2026-12-03T10:00:00.001Z'));
  });

  it('verifies the Turnstile token server-side without sending the address, and counts nothing when it fails',async()=>{
    await pledge({lang:'fr'});
    expect(turnstile).toHaveBeenCalledTimes(1);
    const [url,init]=turnstile.mock.calls[0] as [string,RequestInit];
    expect(url).toBe(TURNSTILE_VERIFY_URL);
    const form=init.body as FormData;
    expect(form.get('secret')).toBe(env.TURNSTILE_SECRET_KEY);
    expect(form.get('response')).toBe('XXXX.DUMMY.TOKEN');
    expect(form.get('remoteip')).toBeNull();

    turnstile.mockImplementation(async()=>new Response(JSON.stringify({success:false,'error-codes':['invalid-input-response']})));
    expect((await pledge({lang:'fr'},{ip:'10.9.9.9'})).status).toBe(403);
    turnstile.mockImplementation(async()=>{throw new Error('offline');});
    expect((await pledge({lang:'fr'},{ip:'10.9.9.8'})).status).toBe(403);
    expect((await readBreakdown(store.db)).total.all).toBe(1);
  });

  it('can require the Turnstile hostname in production',async()=>{
    env.TURNSTILE_EXPECTED_HOSTNAMES='roama.tech,www.roama.tech';
    expect((await pledge({lang:'en'})).status).toBe(403);
    turnstile.mockImplementation(async()=>new Response(JSON.stringify({success:true,hostname:'roama.tech'})));
    expect((await pledge({lang:'en'},{ip:'10.2.2.2'})).status).toBe(200);
  });

  it('fails closed when Turnstile or the hash secret is not configured',async()=>{
    env.TURNSTILE_SECRET_KEY=undefined;
    expect((await pledge({lang:'en'})).status).toBe(503);
    env.TURNSTILE_SECRET_KEY='x';env.PLEDGE_HASH_SECRET='too-short';
    expect((await pledge({lang:'en'})).status).toBe(503);
  });

  it('only accepts POSTs from the configured origins and answers CORS preflight',async()=>{
    expect((await pledge({lang:'en'},{origin:'https://evil.example'})).status).toBe(403);
    expect((await pledge({lang:'en'},{origin:null})).status).toBe(403);
    const ok=await pledge({lang:'en'});
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    expect(ok.headers.get('Set-Cookie')).toBeNull();
    const preflight=await handlePledgeApi(new Request('https://staging.example/api/pledge',{method:'OPTIONS',headers:{Origin:'https://roama.tech'}}),env) as Response;
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Headers')).toBe('Content-Type');
    expect(originAllowed('https://roama.tech',undefined)).toBe(true);
    expect(originAllowed('https://x.roama-tech-site.pages.dev',undefined)).toBe(false);
    expect(originAllowed('http://x.roama-tech-site.pages.dev','https://*.roama-tech-site.pages.dev')).toBe(false);
    expect(originAllowed('https://roama-tech-site.pages.dev.evil.example','https://*.roama-tech-site.pages.dev')).toBe(false);
  });
});

describe('input validation',()=>{
  it('rejects unknown languages, countries and extra fields (no child data, no free text)',()=>{
    expect(parsePledgeBody({lang:'xx',token:'t'})).toEqual({ok:false,error:'invalid_lang'});
    expect(parsePledgeBody({lang:'en',country:'Narnia',token:'t'})).toEqual({ok:false,error:'invalid_country'});
    expect(parsePledgeBody({lang:'en',token:'t',name:'Ada'})).toEqual({ok:false,error:'unexpected_field'});
    expect(parsePledgeBody({lang:'en'})).toEqual({ok:false,error:'missing_token'});
    expect(parsePledgeBody({lang:'pt',country:'br',token:'t'})).toEqual({ok:true,value:{lang:'pt',country:'BR',src:'direct',utmSource:'none',utmCampaign:'none',token:'t',city:null}});
  });

  it('exposes only the visitor\'s own coarse country, uncached',async()=>{
    const request=new Request('https://staging.example/api/pledge/country');
    Object.defineProperty(request,'cf',{value:{country:'BR',city:'São Paulo',latitude:'-23.5'}});
    const response=await handlePledgeApi(request,env) as Response;
    // + city (Your light, 4 Dec): the nearest catalogue id only, never the raw cf values.
    expect(await response.json()).toEqual({country:'BR',city:'sao-paulo-br'});
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.get('Set-Cookie')).toBeNull();
    const unknown=await handlePledgeApi(new Request('https://staging.example/api/pledge/country'),env) as Response;
    expect(await unknown.json()).toEqual({country:null,city:null});
  });

  it('ignores every other path',async()=>{
    expect(await handlePledgeApi(new Request('https://staging.example/api/verified-stars'),env)).toBeNull();
  });
});

describe('Signal Keepers lead codes',()=>{
  it('counts each valid lead-<code> separately, lowercased; invalid or too long codes become "other"',async()=>{
    const codes=['lead-rockclub','LEAD-RockClub','lead-library-42','lead-','lead-rock_club','lead-ünlü','xlead-a','lead-abcdefghijklmnopqrstuvwxy','lead-abcdefghijklmnopqrstuvwxyz'];
    for(const [index,src] of codes.entries())expect((await pledge({lang:'tr',src},{ip:`10.7.0.${index}`})).status).toBe(200);
    expect((await readBreakdown(store.db)).src).toEqual({'lead-rockclub':2,'lead-library-42':1,'lead-abcdefghijklmnopqrstuvwxy':1,other:5});
    expect('lead-abcdefghijklmnopqrstuvwxy').toHaveLength(30);
    expect(normalizeSource(' lead-x ')).toBe('lead-x');
  });
  it('never exposes per-source or lead counts in the public GET',async()=>{
    await pledge({lang:'en',src:'lead-rockclub'});
    const response=await handlePledgeApi(new Request('https://staging.example/api/pledges'),env) as Response;
    const text=await response.text();
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(['countries','total','updated']);
    expect(text).not.toMatch(/lead|rockclub|src/);
  });
});

describe('social src patterns (fb/tg/wa/rd)',()=>{
  it('counts fb-, tg-, wa-, rd- codes separately with the same rules as lead-',async()=>{
    const codes=['fb-en','TG-TR','wa-de','rd-kids-club','fb-','ig-xx','x-fb-en','tg-türk','rd-abcdefghijklmnopqrstuvwxyz1','rd-abcdefghijklmnopqrstuvwxyz12'];
    for(const [index,src] of codes.entries())expect((await pledge({lang:'en',src},{ip:`10.8.0.${index}`})).status).toBe(200);
    expect((await readBreakdown(store.db)).src).toEqual({'fb-en':1,'tg-tr':1,'wa-de':1,'rd-kids-club':1,'rd-abcdefghijklmnopqrstuvwxyz1':1,other:5});
    expect('rd-abcdefghijklmnopqrstuvwxyz1').toHaveLength(30);
    const text=await (await handlePledgeApi(new Request('https://staging.example/api/pledges'),env) as Response).text();
    expect(text).not.toMatch(/fb-|tg-|wa-|rd-|src/);
  });
});

describe('ad- src pattern',()=>{
  it('counts ad-<code> separately, same rules; never public',async()=>{
    const codes=['ad-meta-tr','AD-TikTok-EN','ad-','ad_meta','ad-abcdefghijklmnopqrstuvwxyz1','ad-abcdefghijklmnopqrstuvwxyz12','xad-meta'];
    for(const [index,src] of codes.entries())expect((await pledge({lang:'en',src},{ip:`10.6.0.${index}`})).status).toBe(200);
    expect((await readBreakdown(store.db)).src).toEqual({'ad-meta-tr':1,'ad-tiktok-en':1,'ad-abcdefghijklmnopqrstuvwxyz1':1,other:4});
    const text=await (await handlePledgeApi(new Request('https://staging.example/api/pledges'),env) as Response).text();
    expect(text).not.toMatch(/ad-|src/);
  });
});


describe('no load-test bypass ships',()=>{
  it('the pledge rate limit cannot be raised by an env var (load-test override must stay outside the repo)',()=>{
    const source=readFileSync(new URL('../lib/pledges.ts',import.meta.url),'utf8');
    expect(source).not.toMatch(/LOADTEST/i);
  });
});

describe('load test fixes (30 Nov)',()=>{
  it('a recorded pledge is a 200 even when reading the totals fails, so a retry never double-counts',async()=>{
    const real=store.db;
    env.PLEDGES_DB={...real,prepare:(sql:string)=>{
      if(/FROM pledge_counts WHERE dimension = 'total'/.test(sql))throw new Error('D1 overloaded');
      return real.prepare(sql);
    }} as D1Like;
    const response=await pledge({lang:'en',country:'TR',src:'ad-meta-tr'});
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ok:true,total:null,countries:null,updated:null});
    env.PLEDGES_DB=real;
    expect(store.raw.prepare("SELECT count FROM pledge_counts WHERE dimension='total'").get()).toEqual({count:1});
  });

  it('a failure before the pledge is recorded is still a 503 and counts nothing',async()=>{
    const real=store.db;
    env.PLEDGES_DB={...real,batch:async()=>{throw new Error('D1 overloaded');}} as D1Like;
    expect((await pledge({lang:'en'})).status).toBe(503);
    env.PLEDGES_DB=real;
    expect(store.raw.prepare("SELECT COUNT(*) AS n FROM pledge_counts").get()).toEqual({n:0});
  });

  it('an expired rate-limit row no longer blocks the network',async()=>{
    for(let i=0;i<PLEDGE_RATE_LIMIT_PER_DAY;i++)expect((await pledge({lang:'en'})).status).toBe(200);
    expect((await pledge({lang:'en'})).status).toBe(429);
    // 24 h + 1 min later (same daily salt bucket irrelevant: the row itself has expired) the network may pledge again.
    const rows=store.raw.prepare('SELECT key FROM pledge_rate').all() as {key:string}[];
    store.raw.prepare('UPDATE pledge_rate SET expires_at = ?').run(now().getTime()-1);
    expect(rows.length).toBe(1);
    expect((await pledge({lang:'en'})).status).toBe(200);
    expect(store.raw.prepare('SELECT count FROM pledge_rate').get()).toEqual({count:1});
  });
});

describe('public map data /api/pledges/map (site brief 30 Nov §B)',()=>{
  const map=(init?:RequestInit,e:PledgeEnv=env)=>handlePledgeApi(new Request('https://staging.example/api/pledges/map',init),e) as Promise<Response>;

  it('returns only country codes with at least one pledge, never per-country counts, and excludes "none"',async()=>{
    await pledge({country:'TR',lang:'tr'});
    await pledge({country:'TR',lang:'tr'},{ip:'10.3.0.1'});
    await pledge({country:'TR',lang:'tr'},{ip:'10.3.0.2'});
    await pledge({country:'BR',lang:'pt'},{ip:'10.3.0.3'});
    await pledge({country:'none',lang:'en'},{ip:'10.3.0.4'});
    await pledge({lang:'en'},{ip:'10.3.0.5'});
    const response=await map();
    expect(response.status).toBe(200);
    const text=await response.text();
    expect(JSON.parse(text)).toEqual({total:6,countryCount:2,countries:[{code:'BR'},{code:'TR'}],cities:[],glow:['TR']});
    // Kerem 4 Dec: glow = codes with >= 3 pledges (TR 3, BR 1), still no per-country number.
    // No per-country number anywhere: TR has 3 pledges, BR 1, "none" 2.
    for(const entry of JSON.parse(text).countries)expect(Object.keys(entry)).toEqual(['code']);
    expect(text).not.toMatch(/none|count"|"3"|:3[,}]|src|lang|updated/);
    expect(JSON.parse(text).glow.every((code:unknown)=>typeof code==='string')).toBe(true);
  });

  it('uses the same public headers as /api/pledges (CORS *, no referrer, no cookies, 30 s cache)',async()=>{
    const response=await map();
    expect(await response.json()).toEqual({total:0,countryCount:0,countries:[],cities:[],glow:[]});
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=30');
    expect(response.headers.get('Set-Cookie')).toBeNull();
    expect((await map({method:'OPTIONS'})).status).toBe(204);
    expect((await map({method:'POST'})).status).toBe(405);
  });

  it('is 503 without storage (never a made-up number) and leaves /api/pledges unchanged',async()=>{
    const missing=await map(undefined,{});
    expect(missing.status).toBe(503);
    expect((await missing.json()).total).toBeNull();
    await pledge({country:'DE',lang:'de'});
    const old=await handlePledgeApi(new Request('https://staging.example/api/pledges'),env) as Response;
    expect(await old.json()).toEqual({total:1,countries:1,updated:'2026-12-01T10:00:00.000Z'});
  });

  it('serves from the edge cache when one is available',async()=>{
    const store2=new Map<string,Response>();
    const cache={match:async(r:Request)=>store2.get(r.url)?.clone(),put:async(r:Request,res:Response)=>{store2.set(r.url,res);}};
    vi.stubGlobal('caches',{default:cache});
    try {
      expect(await (await map()).json()).toEqual({total:0,countryCount:0,countries:[],cities:[],glow:[]});
      await pledge({country:'TR',lang:'tr'});
      expect(await (await map()).json()).toEqual({total:0,countryCount:0,countries:[],cities:[],glow:[]});
    } finally {vi.unstubAllGlobals();}
  });
});
