// Ambassador applications (Kerem 23 Dec 2026): lib/ambassadors.ts, migration 0016; and hosts invited_by_host_code.
import {readFileSync,readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {handleAmbassadorsApi,parseAmbassadorBody,type AmbassadorsEnv} from '@/lib/ambassadors';
import {handleHostsApi,normalizeInvitedBy} from '@/lib/hosts';
import type {D1Like,D1StatementLike} from '@/lib/pledges';

const dir=new URL('../d1/pledges/',import.meta.url);
function sqliteD1(files=readdirSync(dir).filter((file)=>file.endsWith('.sql')).sort()):{db:D1Like;raw:DatabaseSync} {
  const raw=new DatabaseSync(':memory:');
  for(const file of files)raw.exec(readFileSync(new URL(file,dir),'utf8'));
  const statement=(sql:string,values:unknown[]=[]):D1StatementLike=>({
    bind:(...next:unknown[])=>statement(sql,next),
    first:async<T>()=>(raw.prepare(sql).get(...values as never[]) as T)??null,
    all:async<T>()=>({results:raw.prepare(sql).all(...values as never[]) as T[]}),
    run:async()=>raw.prepare(sql).run(...values as never[]),
  });
  return {raw,db:{prepare:(sql)=>statement(sql),batch:async(list)=>{const out=[];for(const item of list)out.push(await item.run());return out;}}};
}
const ORIGIN='https://feature-great-hug-ocak.roama-tech-site.pages.dev';
const ADMIN='test-only-admin-key-0000000000000000000000';
let store:ReturnType<typeof sqliteD1>;
let env:AmbassadorsEnv;
let ip=0;
const turnstile=vi.fn();
const fetcher=(async(url:string|URL|Request,init?:RequestInit)=>turnstile(String(url),init)) as typeof fetch;
const now=()=>new Date('2026-12-23T10:00:00Z');
const valid={role:'ambassador',country:'TR',city:'Samsun',email:'Ada@Example.org',adult:true,conduct:true,safety:true,marketing:false,lang:'tr',token:'tok'};
const request=(path:string,body:unknown,network?:string,country='')=>new Request(`https://staging.example${path}`,{method:'POST',body:JSON.stringify(body),
  headers:{'Content-Type':'application/json',Origin:ORIGIN,'CF-Connecting-IP':network||`10.2.0.${++ip}`,...(country?{'X-Test-Country':country}:{})}});
const post=(body:unknown,network?:string,country?:string)=>handleAmbassadorsApi(request('/api/ambassadors',body,network,country),env,{now,fetcher}) as Promise<Response>;
const admin=(query='',init:RequestInit={},key=ADMIN)=>handleAmbassadorsApi(new Request(`https://staging.example/api/admin/ambassadors${query}`,{...init,headers:{'X-Admin-Key':key}}),env,{now}) as Promise<Response>;

beforeEach(()=>{
  store=sqliteD1();
  env={PLEDGES_DB:store.db,PLEDGE_HASH_SECRET:'test-only-pledge-hash-secret-000000000000',TURNSTILE_SECRET_KEY:'1x0000000000000000000000000000000AA',
    PLEDGE_ALLOWED_ORIGINS:'https://*.roama-tech-site.pages.dev',ADMIN_KEY:ADMIN,GROWNUPS_COUNTRY_TEST_HEADER:'true',AMBASSADORS_ENABLED:'true'};
  turnstile.mockReset();
  turnstile.mockImplementation(async()=>new Response(JSON.stringify({success:true})));
});

describe('ambassador applications',()=>{
  it('is off (404, nothing stored) unless AMBASSADORS_ENABLED is "true"; the production config does not set it',async()=>{
    for(const value of [undefined,'false','1']) {
      env.AMBASSADORS_ENABLED=value;
      expect((await post(valid)).status).toBe(404);
      expect((await admin()).status).toBe(404);
    }
    expect(store.raw.prepare('SELECT COUNT(*) AS n FROM ambassadors').get()).toEqual({n:0});
    const [production,staging]=readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8').split('"env": {');
    expect(production).not.toContain('AMBASSADORS_ENABLED');
    expect(staging).toContain('"AMBASSADORS_ENABLED": "true"');
  });

  it('gives EL-<country>-<number>, in review, counted per country and never reused',async()=>{
    const codes=[];
    for(const country of ['TR','TR','DE'])codes.push(await (await post({...valid,country})).json());
    expect(codes).toEqual([{ok:true,code:'EL-TR-1',status:'in_review'},{ok:true,code:'EL-TR-2',status:'in_review'},{ok:true,code:'EL-DE-1',status:'in_review'}]);
    expect(await (await admin('?email=ada@example.org',{method:'DELETE'})).json()).toEqual({deleted:3});
    expect((await (await post(valid)).json()).code).toBe('EL-TR-3');
    expect(store.raw.prepare('SELECT * FROM ambassadors').all()).toEqual([{code:'EL-TR-3',role:'ambassador',country:'TR',city:'Samsun',email:'ada@example.org',lang:'tr',marketing:0,send_hold:null,status:'in_review',created:'2026-12-23',reviewed:null}]);
  });

  it('requires 18+, conduct and safety; marketing stays separate; no other field (no child data)',()=>{
    for(const key of ['adult','conduct','safety'])for(const value of [false,undefined,'true',1])expect(parseAmbassadorBody({...valid,[key]:value})).toEqual({ok:false,error:`${key}_required`});
    expect(parseAmbassadorBody({...valid,marketing:undefined})).toMatchObject({ok:true,value:{marketing:false}});
    expect(parseAmbassadorBody({...valid,marketing:'yes'})).toEqual({ok:false,error:'invalid_marketing'});
    for(const key of ['childName','childAge','name','school'])expect(parseAmbassadorBody({...valid,[key]:'x'})).toEqual({ok:false,error:'unexpected_field'});
    for(const [key,value] of [['role','teacher'],['country','XX'],['city',' '],['email','nope'],['lang','it']])expect(parseAmbassadorBody({...valid,[key]:value})).toEqual({ok:false,error:`invalid_${key}`});
  });

  it('keeps the İYS and Canada holds, the network limit, the origin and the Turnstile check',async()=>{
    await post({...valid,marketing:true},undefined,'TR');
    await post({...valid,country:'CA'},undefined,'CA');
    expect(store.raw.prepare('SELECT marketing, send_hold FROM ambassadors ORDER BY code').all()).toEqual([{marketing:0,send_hold:'casl'},{marketing:1,send_hold:'iys'}]);
    for(let index=0;index<5;index+=1)expect((await post(valid,'10.9.9.9')).status).toBe(200);
    expect((await post(valid,'10.9.9.9')).status).toBe(429);
    turnstile.mockImplementationOnce(async()=>new Response(JSON.stringify({success:false})));
    expect((await post(valid)).status).toBe(403);
    env.PLEDGE_ALLOWED_ORIGINS='https://roama.tech';
    expect((await post(valid)).status).toBe(403);
    env.PLEDGES_DB=sqliteD1(['0001_init.sql']).db;
    env.PLEDGE_ALLOWED_ORIGINS='https://*.roama-tech-site.pages.dev';
    expect((await post(valid)).status).toBe(503);
  });

  it('admin: key required, status changes only by hand, CSV',async()=>{
    await post(valid);
    expect((await admin('',{},'wrong')).status).toBe(404);
    expect(await (await admin('',{method:'POST',body:JSON.stringify({code:'EL-TR-1',status:'approved'})})).json()).toEqual({code:'EL-TR-1',status:'approved'});
    expect((await admin('',{method:'POST',body:JSON.stringify({code:'EL-TR-1',status:'auto'})})).status).toBe(400);
    expect((await (await admin('?status=in_review')).json()).applications).toEqual([]);
    expect(await (await admin('?format=csv')).text()).toBe('code,role,country,city,email,lang,marketing,send_hold,status,created,reviewed\nEL-TR-1,ambassador,TR,Samsun,ada@example.org,tr,0,,approved,2026-12-23,2026-12-23\n');
  });
});

describe('hosts: invited_by_host_code',()=>{
  const host={name:'İstanbul Çocuk Kütüphanesi',city:'İstanbul',country:'TR',email:'info@lib.example',lang:'tr',token:'tok',event:'great-hug-2027-01'};
  const register=(extra={})=>handleHostsApi(request('/api/hosts',{...host,...extra}),env,{now,fetcher}) as Promise<Response>;
  const hosts=(query:string)=>handleHostsApi(new Request(`https://staging.example/api/admin/hosts${query}`,{headers:{'X-Admin-Key':ADMIN}}),env,{now}) as Promise<Response>;

  it('normalises: letters, digits, hyphen; "lead-" and case do not matter; the longest real code fits',()=>{
    for(const empty of [undefined,null,'','  ','lead-'])expect(normalizeInvitedBy(empty)).toBeNull();
    expect(normalizeInvitedBy(' LEAD-Rock-Club-AB2C ')).toBe('rock-club-ab2c');
    expect(normalizeInvitedBy(`${'a'.repeat(16)}-ab2c`)).toHaveLength(21);
    for(const bad of ['a b','a@b.example','x'.repeat(22),'ş',7])expect(normalizeInvitedBy(bad)).toBeUndefined();
  });

  it('empty is fine, a real code is verified, an unknown one is kept as "doğrulanmadı"; the answer does not tell',async()=>{
    const {leadCode}=await (await register()).json();
    const known=await register({invited_by_host_code:leadCode});
    const unknown=await register({invited_by_host_code:'nobody-zzzz'});
    expect([known.status,unknown.status]).toEqual([200,200]);
    expect(Object.keys(await known.json())).toEqual(Object.keys(await unknown.json()));
    expect((await register({invited_by_host_code:'a@b.example'})).status).toBe(400);
    const list=(await (await hosts('?status=pending')).json()).hosts as Array<{invitedBy:string|null;invitedByStatus:string|null}>;
    expect(list.map((row)=>[row.invitedBy,row.invitedByStatus])).toEqual(expect.arrayContaining([[null,null],[leadCode.slice(5),'verified'],['nobody-zzzz','unverified']]));
    const csv=(await (await hosts('?status=pending&format=csv')).text()).trim().split('\n');
    expect(csv[0]).toMatch(/,invited_by_host_code,invited_by_status$/);
    expect(csv).toHaveLength(4);
    expect(csv.some((line)=>line.endsWith(`,${leadCode.slice(5)},doğrulandı`))).toBe(true);
    expect(csv.some((line)=>line.endsWith(',nobody-zzzz,doğrulanmadı'))).toBe(true);
    expect((await hosts('?format=csv')).status).toBe(200);
  });
});
