import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {HOSTS_MIN_PUBLIC,cleanText,cleanWebsite,handleHostsApi,parseHostBody,type HostEnv} from '@/lib/hosts';
import type {D1Like,D1StatementLike} from '@/lib/pledges';

function sqliteD1():{db:D1Like;raw:DatabaseSync} {
  const raw=new DatabaseSync(':memory:');
  for(const file of ['0001_init.sql','0002_hosts.sql','0003_daily.sql','0004_host_lead_code.sql','0009_pledge_utm.sql','0010_prereg.sql','0016_invited_by_ambassadors.sql'])raw.exec(readFileSync(new URL(`../d1/pledges/${file}`,import.meta.url),'utf8'));
  const statement=(sql:string,values:unknown[]=[]):D1StatementLike=>({
    bind:(...next:unknown[])=>statement(sql,next),
    first:async<T>()=>(raw.prepare(sql).get(...values as never[]) as T)??null,
    all:async<T>()=>({results:raw.prepare(sql).all(...values as never[]) as T[]}),
    run:async()=>raw.prepare(sql).run(...values as never[]),
  });
  return {raw,db:{prepare:(sql)=>statement(sql),batch:async(list)=>{const out=[];for(const item of list)out.push(await item.run());return out;}}};
}

const ORIGIN='https://feature-great-signal-1800.roama-tech-site.pages.dev';
const ADMIN='test-only-admin-key-0000000000000000000000';
let store:ReturnType<typeof sqliteD1>;
let env:HostEnv;
let ids=0;
const turnstile=vi.fn();
const fetcher=(async(url:string|URL|Request,init?:RequestInit)=>turnstile(String(url),init)) as typeof fetch;
const day=(value:string)=>()=>new Date(value);
const valid={name:'Rock Club',type:'club',city:'Samsun',country:'TR',website:'https://rock.example/club',email:'hello@rock.example',lang:'tr',token:'tok'};
const post=(body:unknown,{ip='203.0.113.5',now=day('2026-12-02T10:00:00Z')}={})=>handleHostsApi(new Request('https://staging.example/api/hosts',{
  method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json',Origin:ORIGIN,'CF-Connecting-IP':ip},
}),env,{now,fetcher,id:()=>`h${++ids}`}) as Promise<Response>;
const admin=(path:string,init:RequestInit={},key=ADMIN,now=day('2026-12-02T10:00:00Z'))=>handleHostsApi(new Request(`https://staging.example${path}`,{...init,headers:{'X-Admin-Key':key,'Content-Type':'application/json'}}),env,{now}) as Promise<Response>;
const publicList=async(now=day('2026-12-02T10:00:00Z'))=>(await handleHostsApi(new Request('https://staging.example/api/hosts'),env,{now}) as Response).json();

beforeEach(()=>{
  store=sqliteD1();
  ids=0;
  env={PLEDGES_DB:store.db,PLEDGE_HASH_SECRET:'test-only-pledge-hash-secret-000000000000',TURNSTILE_SECRET_KEY:'1x0000000000000000000000000000000AA',PLEDGE_ALLOWED_ORIGINS:'https://*.roama-tech-site.pages.dev',ADMIN_KEY:ADMIN};
  turnstile.mockReset();
  turnstile.mockImplementation(async()=>new Response(JSON.stringify({success:true})));
});

describe('host registration',()=>{
  it('stores a pending entry and never lists it before approval',async()=>{
    expect((await post(valid)).status).toBe(200);
    const row=store.raw.prepare('SELECT * FROM hosts').get() as Record<string,unknown>;
    expect(row).toMatchObject({name:'Rock Club',type:'club',city:'Samsun',country:'TR',contact_email:'hello@rock.example',status:'pending',created_day:'2026-12-02'});
    expect(await publicList()).toEqual({total:null,hosts:[]});
  });

  it('shows nothing at all until 10 entries are approved, then only name, type, city and country',async()=>{
    for(let index=0;index<HOSTS_MIN_PUBLIC;index+=1)await post({...valid,name:`Library ${index}`,type:'library'},{ip:`10.0.0.${index}`});
    for(let index=1;index<HOSTS_MIN_PUBLIC;index+=1)await admin('/api/admin/hosts',{method:'POST',body:JSON.stringify({id:`h${index}`,status:'approved'})});
    expect(await publicList()).toEqual({total:null,hosts:[]});
    expect((await admin('/api/admin/hosts',{method:'POST',body:JSON.stringify({id:'h10',status:'approved'})})).status).toBe(200);
    const list=await publicList();
    expect(list.total).toBe(10);
    expect(Object.keys(list.hosts[0]).sort()).toEqual(['city','country','name','type']);
    expect(JSON.stringify(list)).not.toMatch(/@|rock\.example|https?:/);
  });

  it('validates, strips control characters and keeps markup as plain text',()=>{
    expect(cleanText('  <b>Rock</b>\u0000 Club‮ ',80)).toBe('<b>Rock</b> Club');
    expect(cleanText('x'.repeat(81),80)).toBeNull();
    expect(cleanWebsite('javascript:alert(1)')).toBeUndefined();
    expect(cleanWebsite('ftp://x.example')).toBeUndefined();
    expect(cleanWebsite('https://user:pw@x.example')).toBeUndefined();
    expect(cleanWebsite('http://x.example')).toBe('http://x.example/');
    expect(cleanWebsite('')).toBeNull();
    expect(parseHostBody({...valid,type:'church'})).toEqual({ok:false,error:'invalid_type'});
    expect(parseHostBody({...valid,country:'XX'})).toEqual({ok:false,error:'invalid_country'});
    expect(parseHostBody({...valid,email:'nope'})).toEqual({ok:false,error:'invalid_email'});
    expect(parseHostBody({...valid,childName:'Ada'})).toEqual({ok:false,error:'unexpected_field'});
    expect(parseHostBody({...valid,city:''})).toEqual({ok:false,error:'invalid_city'});
  });

  it('requires Turnstile and rate-limits per network (5 a day)',async()=>{
    turnstile.mockImplementation(async()=>new Response(JSON.stringify({success:false})));
    expect((await post(valid)).status).toBe(403);
    turnstile.mockImplementation(async()=>new Response(JSON.stringify({success:true})));
    for(let index=0;index<4;index+=1)expect((await post(valid)).status).toBe(200);
    expect((await post(valid)).status).toBe(429);
    expect(store.raw.prepare('SELECT COUNT(*) AS n FROM hosts').get()).toEqual({n:4});
  });

  it('deletes contact emails on 31 January 2027 and stores none after that date',async()=>{
    await post(valid);
    await publicList(day('2027-01-30T23:59:59Z'));
    expect(store.raw.prepare('SELECT contact_email FROM hosts').get()).toEqual({contact_email:'hello@rock.example'});
    await publicList(day('2027-01-31T00:00:00Z'));
    expect(store.raw.prepare('SELECT contact_email, contact_deleted FROM hosts').get()).toEqual({contact_email:null,contact_deleted:1});
    await post({...valid,email:'late@x.example'},{ip:'10.9.9.9',now:day('2027-02-01T10:00:00Z')});
    expect(store.raw.prepare("SELECT COUNT(*) AS n FROM hosts WHERE contact_email IS NOT NULL").get()).toEqual({n:0});
  });
});

describe('admin path',()=>{
  it('answers 404 without the right key, and lists pending entries with the email for the thank-you',async()=>{
    await post(valid);
    expect((await admin('/api/admin/hosts',{},'wrong-key-wrong-key-wrong-key-wrong')).status).toBe(404);
    env.ADMIN_KEY=undefined;
    expect((await admin('/api/admin/hosts')).status).toBe(404);
    env.ADMIN_KEY=ADMIN;
    const list=await (await admin('/api/admin/hosts?status=pending')).json();
    expect(list.hosts[0]).toMatchObject({id:'h1',email:'hello@rock.example',status:'pending'});
  });

  it('reads the full pledge breakdown (per-src, per-lead) only with the key',async()=>{
    store.raw.exec("INSERT INTO pledge_counts VALUES ('src','lead-rockclub',3),('total','all',3)");
    expect(await (await admin('/api/admin/pledges')).json()).toEqual({src:{'lead-rockclub':3},total:{all:3}});
    expect((await admin('/api/admin/pledges',{},'')).status).toBe(404);
  });

  it('daily report (30 Nov): UTC day x source x country counts, prefix filter, CSV, key only',async()=>{
    const {recordPledge}=await import('@/lib/pledges');
    await recordPledge(store.db,{country:'TR',lang:'tr',src:'ad-meta-tr'},new Date('2026-12-02T23:30:00Z'));
    await recordPledge(store.db,{country:'TR',lang:'tr',src:'ad-meta-tr'},new Date('2026-12-02T08:00:00Z'));
    await recordPledge(store.db,{country:'DE',lang:'de',src:'lead-rockclub'},new Date('2026-12-03T00:10:00Z'));
    await recordPledge(store.db,{country:'none',lang:'en',src:'direct'},new Date('2026-12-03T09:00:00Z'));
    const all=await (await admin('/api/admin/pledges/daily')).json();
    expect(all.rows).toEqual([
      {day:'2026-12-02',src:'ad-meta-tr',country:'TR',count:2},
      {day:'2026-12-03',src:'direct',country:'none',count:1},
      {day:'2026-12-03',src:'lead-rockclub',country:'DE',count:1},
    ]);
    expect((await (await admin('/api/admin/pledges/daily?prefix=ad-')).json()).rows.map((row:{src:string})=>row.src)).toEqual(['ad-meta-tr']);
    expect((await (await admin('/api/admin/pledges/daily?from=2026-12-03&prefix=lead-')).json()).rows).toEqual([{day:'2026-12-03',src:'lead-rockclub',country:'DE',count:1}]);
    const csv=await admin('/api/admin/pledges/daily?format=csv&prefix=ad-');
    expect(csv.headers.get('Content-Type')).toContain('text/csv');
    expect(await csv.text()).toBe('day,src,country,count\n2026-12-02,ad-meta-tr,TR,2\n');
    expect((await admin('/api/admin/pledges/daily',{},'')).status).toBe(404);
    expect((await admin('/api/admin/pledges/daily',{},'wrong-key-000000000000000000000000000')).status).toBe(404);
    // Bad filters fall back to safe defaults (no SQL injection surface): prefix must match [a-z0-9-]{1,30}.
    expect((await (await admin("/api/admin/pledges/daily?prefix=x'%20OR%201=1--")).json()).rows).toHaveLength(3);
    const dump=JSON.stringify(store.raw.prepare('SELECT * FROM pledge_daily').all());
    expect(dump).not.toMatch(/203\.0\.113|token|@/);
  });
});
