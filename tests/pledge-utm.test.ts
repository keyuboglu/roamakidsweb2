// UTM report (Kerem 2 Dec 2026): POST /api/pledge accepts optional utm_source / utm_campaign, normalised and counted per
// UTC day x utm_source x utm_campaign x country in pledge_utm (migration 0009); admin-only GET /api/admin/pledges/utm.
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {UTM_MAX,handlePledgeApi,normalizeUtm,parsePledgeBody,readBreakdown,recordPledge,type D1Like,type D1StatementLike,type PledgeEnv} from '@/lib/pledges';
import {handleHostsApi} from '@/lib/hosts';
import {handleEventsApi} from '@/lib/events-list';
import {handleGrownupsApi} from '@/lib/grownups';
import {handleListsUnsubscribe} from '@/lib/lists';

const MIGRATIONS=['0001_init.sql','0002_hosts.sql','0003_daily.sql','0004_host_lead_code.sql','0009_pledge_utm.sql'];
function sqliteD1(files=MIGRATIONS):{db:D1Like;raw:DatabaseSync} {
  const raw=new DatabaseSync(':memory:');
  for(const file of files)raw.exec(readFileSync(new URL(`../d1/pledges/${file}`,import.meta.url),'utf8'));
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

const ORIGIN='https://roama-tech-site-staging-utm.keremeyubogluu.workers.dev';
const ADMIN='test-only-admin-key-0000000000000000000000';
let store:ReturnType<typeof sqliteD1>;
let env:PledgeEnv&{ADMIN_KEY?:string};
const turnstile=vi.fn();
const fetcher=(async(url:string|URL|Request,init?:RequestInit)=>turnstile(String(url),init)) as typeof fetch;
const at=(value:string)=>()=>new Date(value);
const pledge=(body:Record<string,unknown>,{ip='203.0.113.20',now=at('2026-12-02T10:00:00Z')}={})=>handlePledgeApi(new Request('https://staging.example/api/pledge',{
  method:'POST',body:JSON.stringify({token:'XXXX.DUMMY.TOKEN',...body}),headers:{'Content-Type':'application/json',Origin:ORIGIN,'CF-Connecting-IP':ip},
}),env,{now,fetcher}) as Promise<Response>;
const admin=(path:string,key=ADMIN)=>handleHostsApi(new Request(`https://staging.example${path}`,{headers:{'X-Admin-Key':key}}),env,{now:at('2026-12-03T10:00:00Z')}) as Promise<Response>;
const utmRows=()=>store.raw.prepare('SELECT day, utm_source, utm_campaign, country, count FROM pledge_utm ORDER BY day, utm_source, utm_campaign, country').all();

beforeEach(()=>{
  store=sqliteD1();
  env={PLEDGES_DB:store.db,PLEDGE_HASH_SECRET:'test-only-pledge-hash-secret-000000000000',TURNSTILE_SECRET_KEY:'1x0000000000000000000000000000000AA',
    PLEDGE_ALLOWED_ORIGINS:ORIGIN,ADMIN_KEY:ADMIN};
  turnstile.mockReset();
  turnstile.mockImplementation(async()=>new Response(JSON.stringify({success:true,hostname:'example.com'})));
});

describe('normalizeUtm',()=>{
  it('trims and lower-cases allowed values; missing = none; anything else = other',()=>{
    expect(normalizeUtm('meta')).toBe('meta');
    expect(normalizeUtm('  Meta ')).toBe('meta');
    expect(normalizeUtm('GS-LATAM')).toBe('gs-latam');
    expect(normalizeUtm('gs_latam.v2')).toBe('gs_latam.v2');
    expect(normalizeUtm(undefined)).toBe('none');
    expect(normalizeUtm(null)).toBe('none');
    expect(normalizeUtm('')).toBe('none');
    expect(normalizeUtm('   ')).toBe('none');
    expect(normalizeUtm('a'.repeat(UTM_MAX))).toBe('a'.repeat(40));
    expect(normalizeUtm('a'.repeat(UTM_MAX+1))).toBe('other');
    for(const bad of ['ada lovelace','ada@example.com','x/y','<b>','meta%20ads','çocuk','a+b','meta,ads',42,true,{},['meta']])
      expect(normalizeUtm(bad)).toBe('other');
  });
});

describe('parsePledgeBody with utm',()=>{
  it('accepts utm_source and utm_campaign (optional) and still rejects every other extra key',()=>{
    expect(parsePledgeBody({lang:'es',token:'t',utm_source:'Meta',utm_campaign:'gs-latam',src:'ad-x'}))
      .toEqual({ok:true,value:{lang:'es',country:'none',src:'ad-x',utmSource:'meta',utmCampaign:'gs-latam',token:'t',city:null}});
    expect(parsePledgeBody({lang:'en',token:'t',utm_source:'meta'})).toEqual({ok:true,value:{lang:'en',country:'none',src:'direct',utmSource:'meta',utmCampaign:'none',token:'t',city:null}});
    expect(parsePledgeBody({lang:'en',token:'t',utm_campaign:'free text here'})).toMatchObject({ok:true,value:{utmSource:'none',utmCampaign:'other'}});
    for(const key of ['utm_medium','utm_term','utm_content','gclid','fbclid','name','email'])
      expect(parsePledgeBody({lang:'en',token:'t',utm_source:'meta',[key]:'x'})).toEqual({ok:false,error:'unexpected_field'});
  });
});

describe('recordPledge writes pledge_utm',()=>{
  it('counts per UTC day x utm_source x utm_campaign x country, defaults to none/none',async()=>{
    await recordPledge(store.db,{country:'BR',lang:'pt',src:'ad-x',utmSource:'meta',utmCampaign:'gs-latam'},new Date('2026-12-02T23:59:00Z'));
    await recordPledge(store.db,{country:'BR',lang:'pt',src:'direct',utmSource:'meta',utmCampaign:'gs-latam'},new Date('2026-12-02T01:00:00Z'));
    await recordPledge(store.db,{country:'TR',lang:'tr',src:'chain'},new Date('2026-12-03T00:00:01Z'));
    expect(utmRows()).toEqual([
      {day:'2026-12-02',utm_source:'meta',utm_campaign:'gs-latam',country:'BR',count:2},
      {day:'2026-12-03',utm_source:'none',utm_campaign:'none',country:'TR',count:1},
    ]);
    // Same batch as the existing counters: the totals and the daily table still count every pledge.
    expect((await readBreakdown(store.db)).total).toEqual({all:3});
  });

  it('through POST /api/pledge: utm combos with src, raw text never stored, Turnstile + rate limit unchanged',async()=>{
    expect((await pledge({lang:'en',utm_source:'meta',utm_campaign:'gs-latam'},{ip:'10.0.0.1'})).status).toBe(200);
    expect((await pledge({lang:'pt',country:'BR',src:'ad-x',utm_source:'META',utm_campaign:'gs-latam'},{ip:'10.0.0.2'})).status).toBe(200);
    expect((await pledge({lang:'es',country:'MX',utm_source:'tiktok',utm_campaign:'Ada Lovelace <script>'},{ip:'10.0.0.3'})).status).toBe(200);
    expect((await pledge({lang:'tr',country:'TR',src:'chain'},{ip:'10.0.0.4'})).status).toBe(200);
    expect(utmRows()).toEqual([
      {day:'2026-12-02',utm_source:'meta',utm_campaign:'gs-latam',country:'BR',count:1},
      {day:'2026-12-02',utm_source:'meta',utm_campaign:'gs-latam',country:'none',count:1},
      {day:'2026-12-02',utm_source:'none',utm_campaign:'none',country:'TR',count:1},
      {day:'2026-12-02',utm_source:'tiktok',utm_campaign:'other',country:'MX',count:1},
    ]);
    expect((await readBreakdown(store.db)).src).toEqual({direct:2,'ad-x':1,chain:1});
    const dump=JSON.stringify(store.raw.prepare('SELECT * FROM pledge_utm').all());
    expect(dump).not.toMatch(/Ada|Lovelace|script|10\.0\.0|XXXX|T\d\d:/);
    // Unknown key: 400, nothing counted.
    const bad=await pledge({lang:'en',utm_source:'meta',utm_medium:'cpc'},{ip:'10.0.0.5'});
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({error:'unexpected_field'});
    // Turnstile failure still blocks, even with valid utm values.
    turnstile.mockImplementation(async()=>new Response(JSON.stringify({success:false})));
    expect((await pledge({lang:'en',utm_source:'meta'},{ip:'10.0.0.6'})).status).toBe(403);
    expect((await readBreakdown(store.db)).total).toEqual({all:4});
  });

  it('a pledge fails closed (503, nothing counted) when migration 0009 is missing: apply it BEFORE the worker',async()=>{
    store=sqliteD1(MIGRATIONS.filter((file)=>file!=='0009_pledge_utm.sql'));
    env.PLEDGES_DB=store.db;
    expect((await pledge({lang:'en',utm_source:'meta'})).status).toBe(503);
    expect(await readBreakdown(store.db)).toEqual({});
  });
});

describe('GET /api/admin/pledges/utm',()=>{
  beforeEach(async()=>{
    await recordPledge(store.db,{country:'BR',lang:'pt',src:'ad-x',utmSource:'meta',utmCampaign:'gs-latam'},new Date('2026-12-02T10:00:00Z'));
    await recordPledge(store.db,{country:'MX',lang:'es',src:'direct',utmSource:'meta',utmCampaign:'gs-latam'},new Date('2026-12-03T10:00:00Z'));
    await recordPledge(store.db,{country:'TR',lang:'tr',src:'direct',utmSource:'tiktok',utmCampaign:'gs-tr'},new Date('2026-12-03T11:00:00Z'));
    await recordPledge(store.db,{country:'none',lang:'en',src:'direct'},new Date('2026-12-03T12:00:00Z'));
  });

  it('requires the admin key (404 otherwise), like the daily report',async()=>{
    expect((await admin('/api/admin/pledges/utm','')).status).toBe(404);
    expect((await admin('/api/admin/pledges/utm','wrong-key-000000000000000000000000000')).status).toBe(404);
    env.ADMIN_KEY=undefined;
    expect((await admin('/api/admin/pledges/utm')).status).toBe(404);
  });

  it('returns JSON or CSV with from/to/source/campaign filters; bad filters are ignored, never injected',async()=>{
    const all=await admin('/api/admin/pledges/utm');
    expect(all.status).toBe(200);
    expect(all.headers.get('Cache-Control')).toBe('no-store');
    expect((await all.json()).rows).toEqual([
      {day:'2026-12-02',utm_source:'meta',utm_campaign:'gs-latam',country:'BR',count:1},
      {day:'2026-12-03',utm_source:'meta',utm_campaign:'gs-latam',country:'MX',count:1},
      {day:'2026-12-03',utm_source:'none',utm_campaign:'none',country:'none',count:1},
      {day:'2026-12-03',utm_source:'tiktok',utm_campaign:'gs-tr',country:'TR',count:1},
    ]);
    expect((await (await admin('/api/admin/pledges/utm?from=2026-12-03&source=meta')).json()).rows).toEqual([
      {day:'2026-12-03',utm_source:'meta',utm_campaign:'gs-latam',country:'MX',count:1},
    ]);
    expect((await (await admin('/api/admin/pledges/utm?campaign=gs-tr&to=2026-12-03')).json()).rows.map((row:{country:string})=>row.country)).toEqual(['TR']);
    expect((await (await admin("/api/admin/pledges/utm?source=x'%20OR%201=1--&from=bad")).json()).rows).toHaveLength(4);
    const csv=await admin('/api/admin/pledges/utm?format=csv&source=meta');
    expect(csv.headers.get('Content-Type')).toContain('text/csv');
    expect(await csv.text()).toBe('day,utm_source,utm_campaign,country,count\n2026-12-02,meta,gs-latam,BR,1\n2026-12-03,meta,gs-latam,MX,1\n');
  });

  it('is not part of the public pledge GETs',async()=>{
    for(const path of ['/api/pledges','/api/pledges/map']) {
      const text=await (await handlePledgeApi(new Request(`https://staging.example${path}`),env) as Response).text();
      expect(text).not.toMatch(/utm|meta|gs-latam/);
    }
    expect(await handlePledgeApi(new Request('https://staging.example/api/admin/pledges/utm'),env)).toBeNull();
  });
});

describe('route ownership unchanged',()=>{
  it('/api/events and /api/admin/events stay with Next.js; the pledge and hosts handlers do not claim them either',async()=>{
    for(const path of ['/api/events','/api/admin/events']) {
      for(const method of ['GET','POST','OPTIONS']) {
        const request=()=>new Request(`https://signalquest.roama.tech${path}`,{method,headers:{'Content-Type':'application/json'},body:method==='POST'?'{}':undefined});
        expect(await handlePledgeApi(request(),env)).toBeNull();
        expect(await handleHostsApi(request(),env)).toBeNull();
        expect(await handleEventsApi(request(),env as never)).toBeNull();
        expect(await handleGrownupsApi(request(),env as never)).toBeNull();
        expect(await handleListsUnsubscribe(request(),env as never)).toBeNull();
      }
    }
  });
});
