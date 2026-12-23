import {readFileSync,readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {handlePledgeApi,type D1Like,type D1StatementLike} from '@/lib/pledges';
import {closeFinishedMonths,handleResultsApi} from '@/lib/event-results';
import {monthClosesAt,monthOf,monthOpen} from '@/lib/minute-month';
import type {HostEnv} from '@/lib/hosts';

// "We're in" per monthly event and the archive of finished events (Kerem 23 Dec 2026, migration 0017).
const FILES=readdirSync(new URL('../d1/pledges/',import.meta.url)).filter((file)=>file.endsWith('.sql')).sort();
function sqliteD1(files=FILES):{db:D1Like;raw:DatabaseSync} {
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
const ADMIN='test-only-admin-key-00000000000000000000';
const HUG='great-hug-2027-01';
let store:ReturnType<typeof sqliteD1>;
let env:HostEnv;
let ip=0;
const fetcher=vi.fn(async()=>new Response(JSON.stringify({success:true,hostname:'example.com'})));
const pledge=(body:Record<string,unknown>,at='2027-01-10T10:00:00Z')=>handlePledgeApi(new Request('https://w.example/api/pledge',{method:'POST',body:JSON.stringify({token:'t',lang:'en',...body}),
  headers:{'Content-Type':'application/json','CF-Connecting-IP':`10.9.0.${ip++}`,Origin:ORIGIN}}),env,{now:()=>new Date(at),fetcher:fetcher as unknown as typeof fetch}) as Promise<Response>;
const read=async(path:string)=>{const r=await handlePledgeApi(new Request(`https://w.example${path}`),env) as Response;return {status:r.status,body:await r.json()};};
const results=async(path='/api/results',key?:string)=>{const r=await handleResultsApi(new Request(`https://w.example${path}`,{headers:key?{'X-Admin-Key':key}:{}}),env) as Response;return {status:r.status,body:await r.json()};};
const open=(e:HostEnv)=>{env=e;};
beforeEach(()=>{
  store=sqliteD1();fetcher.mockClear();
  open({PLEDGES_DB:store.db,PLEDGE_HASH_SECRET:'test-only-pledge-hash-secret-000000000000',TURNSTILE_SECRET_KEY:'t',PLEDGE_ALLOWED_ORIGINS:ORIGIN,ADMIN_KEY:ADMIN});
});

describe('calendar',()=>{
  it('one event per month, open 75 days before, closed after 6 PM at UTC-12',()=>{
    expect(monthOf(HUG)).toBe('2027-01');
    expect(new Date(monthClosesAt('2027-01')).toISOString()).toBe('2027-01-22T06:00:00.000Z');
    expect(monthOpen('2027-01',new Date('2027-01-22T05:59:59Z'))).toBe(true);
    expect(monthOpen('2027-01',new Date('2027-01-22T06:00:00Z'))).toBe(false);
    expect(monthOpen('2027-06',new Date('2026-12-23T00:00:00Z'))).toBe(false);
  });
});

describe('pledges per event',()=>{
  it('counts each month on its own and leaves December alone',async()=>{
    for(let i=0;i<3;i++)expect((await pledge({event:HUG,country:'TR',city:'istanbul-tr'})).status).toBe(200);
    const last=await (await pledge({event:'other-name-2027-01',country:'DE'})).json();
    expect(last).toMatchObject({ok:true,total:4,countries:2,month:'2027-01'});
    await pledge({event:'great-something-2027-02',country:'FR'});
    await pledge({country:'BR'});
    expect((await read(`/api/pledges/map?event=${HUG}`)).body).toEqual({total:4,countryCount:2,countries:[{code:'DE'},{code:'TR'}],cities:[{id:'istanbul-tr'}],glow:['TR'],month:'2027-01'});
    expect((await read('/api/pledges?event=great-something-2027-02')).body).toMatchObject({total:1,countries:1,month:'2027-02'});
    const december=(await read('/api/pledges/map')).body;
    expect(december).toMatchObject({total:1,countries:[{code:'BR'}]});
    expect(december).not.toHaveProperty('month');
    expect((await read('/api/pledges?event=great-signal-2026-12')).body).toMatchObject({total:1,month:'2026-12'});
  });
  it('an event without pledges reads as zero with its own month, never another event\'s numbers',async()=>{
    await pledge({country:'BR'});
    expect((await read(`/api/pledges/map?event=${HUG}`)).body).toEqual({total:0,countryCount:0,countries:[],cities:[],glow:[],month:'2027-01'});
  });
  it('refuses bad codes, closed and far-away months before Turnstile',async()=>{
    expect((await pledge({event:'x'})).status).toBe(400);
    expect((await read('/api/pledges/map?event=x')).status).toBe(400);
    expect((await pledge({event:HUG},'2027-01-22T06:00:00Z')).status).toBe(409);
    expect((await pledge({event:'great-hug-2027-12'})).status).toBe(409);
    expect((await pledge({event:'great-signal-2026-12'})).status).toBe(409);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('still counts the invite join',async()=>{
    await pledge({event:HUG,src:'inv-abcdefghij'});
    expect((await read('/api/invites?codes=inv-abcdefghij')).body).toEqual({joined:[true]});
  });
  it('without migration 0017 it fails closed and December keeps working',async()=>{
    open({...env,PLEDGES_DB:sqliteD1(FILES.filter((file)=>!file.startsWith('0017'))).db});
    expect((await pledge({event:HUG})).status).toBe(503);
    expect(fetcher).not.toHaveBeenCalled();
    expect((await pledge({})).status).toBe(200);
    await expect(closeFinishedMonths(env.PLEDGES_DB!,new Date())).rejects.toThrow();
  });
});

describe('archive',()=>{
  const seed=async()=>{
    for(let i=0;i<3;i++)await pledge({event:HUG,country:'TR',city:'istanbul-tr',src:'kit'});
    await pledge({country:'BR'});
    store.raw.prepare("INSERT INTO prereg (id,event,email,email_hash,lang,country,role,src,created) VALUES ('1',?,'a@example.com','h','en','TR','family','direct','2027-01-02')").run(HUG);
    store.raw.prepare("INSERT INTO taps (day,event,kind,lang,count) VALUES ('2027-01-02',?,'cal-ics','en',5)").run(HUG);
  };
  it('writes a finished month once, after the last 6 PM, and never changes it',async()=>{
    await seed();
    expect(await closeFinishedMonths(store.db,new Date('2027-01-22T03:00:00Z'))).toEqual([]);
    expect(await closeFinishedMonths(store.db,new Date('2027-01-23T03:00:00Z'))).toEqual(['2027-01']);
    store.raw.exec('DELETE FROM prereg');
    expect(await closeFinishedMonths(store.db,new Date('2027-01-24T03:00:00Z'))).toEqual([]);
    const {body}=await results('/api/admin/results',ADMIN);
    expect(body.results).toHaveLength(1);
    expect(body.results[0]).toMatchObject({month:'2027-01',closed:'2027-01-23',prereg:{total:1,role:{family:1}},taps:{'cal-ics':5},hosts:{},participation:null,pledges:{total:3}});
    expect(JSON.stringify(body)).not.toContain('example.com');
  });
  it('public answer: only the public pledge fields',async()=>{
    await seed();
    await closeFinishedMonths(store.db,new Date('2027-01-23T03:00:00Z'));
    expect((await results()).body).toEqual({results:[{month:'2027-01',closed:'2027-01-23',pledges:{total:3,countryCount:1,countries:[{code:'TR'}],cities:[{id:'istanbul-tr'}],glow:['TR']}}]});
  });
  it('no data = no row; December is never archived; admin needs the key',async()=>{
    await pledge({country:'BR'});
    store.raw.prepare("INSERT INTO taps (day,event,kind,lang,count) VALUES ('2026-12-02','great-signal-2026-12','cal-ics','en',5)").run();
    expect(await closeFinishedMonths(store.db,new Date('2027-03-01T00:00:00Z'))).toEqual([]);
    expect((await results()).body).toEqual({results:[]});
    expect((await results('/api/admin/results')).status).toBe(404);
    expect((await results('/api/admin/results?month=2026-12',ADMIN)).status).toBe(400);
  });
});
