import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {handlePledgeApi,parsePledgeBody,readMap,recordPledge,type D1Like,type D1StatementLike,type PledgeEnv} from '@/lib/pledges';
import {CITY_MIN_PLEDGES,LIGHT_CITIES,distanceKm,suggestCity,validCityId} from '@/lib/pledge-cities';

// "Your light" (Kerem brief 4 Dec 2026): catalogue validation, nearest-city suggestion, the >= 3 public floor, the count flag.
function sqliteD1(files=['0001_init.sql','0003_daily.sql','0009_pledge_utm.sql','0014_pledge_city.sql']):{db:D1Like;raw:DatabaseSync} {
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
const ORIGIN='https://roama.tech';
const SECRET='test-only-pledge-hash-secret-000000000000';
const now=()=>new Date('2026-12-04T10:00:00Z');
const fetcher=(async()=>new Response(JSON.stringify({success:true,hostname:'example.com'}))) as typeof fetch;
let store:ReturnType<typeof sqliteD1>;
let env:PledgeEnv;
let ip=0;
const pledge=(body:Record<string,unknown>)=>handlePledgeApi(new Request('https://w.example/api/pledge',{method:'POST',body:JSON.stringify({token:'t',lang:'en',...body}),
  headers:{'Content-Type':'application/json','CF-Connecting-IP':`10.9.0.${ip++}`,Origin:ORIGIN}}),env,{now,fetcher}) as Promise<Response>;
const map=(e=env)=>handlePledgeApi(new Request('https://w.example/api/pledges/map'),e) as Promise<Response>;
const withCf=(path:string,cf:Record<string,unknown>|undefined)=>{
  const request=new Request(`https://w.example${path}`);
  if(cf)Object.defineProperty(request,'cf',{value:cf});
  return handlePledgeApi(request,env) as Promise<Response>;
};

beforeEach(()=>{
  store=sqliteD1();
  env={PLEDGES_DB:store.db,PLEDGE_HASH_SECRET:SECRET,TURNSTILE_SECRET_KEY:'1x0000000000000000000000000000000AA',PLEDGE_ALLOWED_ORIGINS:ORIGIN};
});

describe('catalogue',()=>{
  it('has 250-400 unique, well-formed ids with sane coordinates',()=>{
    expect(LIGHT_CITIES.length).toBeGreaterThanOrEqual(250);
    expect(LIGHT_CITIES.length).toBeLessThanOrEqual(400);
    expect(new Set(LIGHT_CITIES.map((row)=>row[0])).size).toBe(LIGHT_CITIES.length);
    for(const [id,cc,lat,lon] of LIGHT_CITIES) {
      expect(id).toMatch(new RegExp(`^[a-z0-9]+(?:-[a-z0-9]+)*-${cc.toLowerCase()}$`));
      expect(Math.abs(lat)).toBeLessThanOrEqual(84);
      expect(Math.abs(lon)).toBeLessThanOrEqual(180);
    }
  });
  it('validates ids: catalogue ids only, case-folded, anything else null',()=>{
    expect(validCityId('istanbul-tr')).toBe('istanbul-tr');
    expect(validCityId(' Istanbul-TR ')).toBe('istanbul-tr');
    for(const bad of ['istanbul','Istanbul','atlantis-xx','',null,undefined,42,{id:'istanbul-tr'},'x'.repeat(100),'<script>'])expect(validCityId(bad)).toBeNull();
  });
});

describe('nearest catalogue city from Cloudflare data',()=>{
  it('matches the same city name in the same country (accents folded)',()=>{
    expect(suggestCity({country:'BR',city:'Sao Paulo',latitude:'-23.5',longitude:'-46.6'})).toBe('sao-paulo-br');
    expect(suggestCity({country:'TR',city:'İzmir'})).toBe('izmir-tr');
    expect(suggestCity({country:'DE',city:'München'})).toBe('munich-de');
  });
  it('otherwise picks the nearest city of the same country by coordinates',()=>{
    // Kadıköy (Istanbul, Asian side) → Istanbul; Gebze → Istanbul; Potsdam → Berlin; Oakland → San Francisco.
    expect(suggestCity({country:'TR',city:'Kadikoy',latitude:'40.99',longitude:'29.03'})).toBe('istanbul-tr');
    expect(suggestCity({country:'DE',city:'Potsdam',latitude:'52.39',longitude:'13.06'})).toBe('berlin-de');
    expect(suggestCity({country:'US',city:'Oakland',latitude:'37.80',longitude:'-122.27'})).toBe('san-francisco-us');
    // Border case: Strasbourg-side coordinates but country DE → a German city, never a French one.
    expect(LIGHT_CITIES.find((row)=>row[0]===suggestCity({country:'DE',latitude:'48.58',longitude:'7.80'}))?.[1]).toBe('DE');
  });
  it('falls back to the capital with a country only, and to the nearest city anywhere within 800 km without a catalogue country',()=>{
    expect(suggestCity({country:'TR'})).toBe('ankara-tr');
    expect(suggestCity({country:'FR'})).toBe('paris-fr');
    // Gibraltar (GI, not in the catalogue) → nearest is a Spanish/Moroccan city within 800 km.
    const gi=suggestCity({country:'GI',latitude:'36.14',longitude:'-5.35'});
    expect(gi).not.toBeNull();
    // Middle of the Pacific, unknown country → null (no city within 800 km).
    expect(suggestCity({country:'XX',latitude:'-40',longitude:'-130'})).toBeNull();
  });
  it('returns null without usable data',()=>{
    for(const cf of [undefined,null,{},{country:'ZZ'},{latitude:'abc',longitude:'1'},{latitude:'95',longitude:'0'}])expect(suggestCity(cf)).toBeNull();
  });
  it('computes great-circle distances',()=>{
    expect(Math.round(distanceKm(41.01,28.98,39.93,32.86))).toBeGreaterThan(340);
    expect(Math.round(distanceKm(41.01,28.98,39.93,32.86))).toBeLessThan(360);
  });
  it('GET /api/pledges/where: only {city}, private, no-store, no cookie, nothing written or logged',async()=>{
    const log=vi.spyOn(console,'log');const info=vi.spyOn(console,'info');const error=vi.spyOn(console,'error');
    const response=await withCf('/api/pledges/where',{country:'TR',city:'Istanbul',latitude:'41.0',longitude:'28.9',postalCode:'34000',asn:1});
    expect(await response.json()).toEqual({city:'istanbul-tr'});
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.get('Set-Cookie')).toBeNull();
    expect(await (await withCf('/api/pledges/where',undefined)).json()).toEqual({city:null});
    expect(log).not.toHaveBeenCalled();expect(info).not.toHaveBeenCalled();expect(error).not.toHaveBeenCalled();
    expect(store.raw.prepare('SELECT COUNT(*) AS n FROM pledge_city').get()).toEqual({n:0});
    expect((await handlePledgeApi(new Request('https://w.example/api/pledges/where',{method:'POST'}),env) as Response).status).toBe(405);
    vi.restoreAllMocks();
  });
});

describe('POST /api/pledge with a city',()=>{
  it('accepts a catalogue id and counts it per city only',async()=>{
    expect(parsePledgeBody({lang:'en',token:'t',city:'paris-fr'})).toMatchObject({ok:true,value:{city:'paris-fr'}});
    expect((await pledge({city:'paris-fr',country:'FR'})).status).toBe(200);
    expect(store.raw.prepare('SELECT city_id, count FROM pledge_city').all()).toEqual([{city_id:'paris-fr',count:1}]);
  });
  it('drops unknown ids silently and still counts the pledge',async()=>{
    for(const city of ['atlantis-xx','My street 5',123,{lat:1}]) {
      const response=await pledge({city});
      expect(response.status).toBe(200);
    }
    expect(store.raw.prepare('SELECT COUNT(*) AS n FROM pledge_city').get()).toEqual({n:0});
    expect(store.raw.prepare("SELECT count FROM pledge_counts WHERE dimension = 'total'").get()).toEqual({count:4});
    const dump=JSON.stringify(store.raw.prepare('SELECT * FROM pledge_counts').all());
    expect(dump).not.toMatch(/atlantis|street/i);
  });
  it('still counts the pledge when migration 0014 is missing',async()=>{
    store=sqliteD1(['0001_init.sql','0003_daily.sql','0009_pledge_utm.sql']);
    env={...env,PLEDGES_DB:store.db};
    const error=vi.spyOn(console,'error').mockImplementation(()=>{});
    expect((await pledge({city:'paris-fr'})).status).toBe(200);
    expect(store.raw.prepare("SELECT count FROM pledge_counts WHERE dimension = 'total'").get()).toEqual({count:1});
    expect(error.mock.calls.flat().join(' ')).not.toContain('paris');
    expect(await (await map()).json()).toMatchObject({total:1,cities:[]});
    vi.restoreAllMocks();
  });
});

describe('map endpoint cities (privacy floor >= 3, count flag off by default)',()=>{
  it('lists a city only from 3 pledges, ids only by default',async()=>{
    expect(CITY_MIN_PLEDGES).toBe(3);
    for(let i=0;i<2;i+=1)await pledge({city:'lima-pe'});
    expect((await (await map()).json()).cities).toEqual([]);
    await pledge({city:'lima-pe'});
    for(let i=0;i<5;i+=1)await pledge({city:'accra-gh'});
    await pledge({city:'oslo-no'});
    const text=await (await map()).text();
    expect(JSON.parse(text).cities).toEqual([{id:'accra-gh'},{id:'lima-pe'}]);
    expect(text).not.toContain('oslo');
    expect(text).not.toMatch(/"n":/);
  });
  it('adds n only with PLEDGE_CITY_COUNTS=1',async()=>{
    for(let i=0;i<4;i+=1)await pledge({city:'lima-pe'});
    expect((await (await map({...env,PLEDGE_CITY_COUNTS:'1'})).json()).cities).toEqual([{id:'lima-pe',n:4}]);
    expect((await (await map({...env,PLEDGE_CITY_COUNTS:'true'})).json()).cities).toEqual([{id:'lima-pe'}]);
  });
  it('never lists a stored id that is not in the catalogue',async()=>{
    await recordPledge(store.db,{country:'none',lang:'en',src:'direct'},now());
    store.raw.exec("INSERT INTO pledge_city (city_id, count) VALUES ('ghost-xx', 99)");
    expect((await readMap(store.db)).cities).toEqual([]);
  });
});
