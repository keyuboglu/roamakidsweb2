import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {GROWNUPS_RATE_LIMIT_PER_DAY,grownupsEmailHash,handleGrownupsApi,normalizeEmail,parseGrownupsBody,type GrownupsEnv} from '@/lib/grownups';
import type {D1Like,D1StatementLike} from '@/lib/pledges';

function sqliteD1():{db:D1Like;raw:DatabaseSync} {
  const raw=new DatabaseSync(':memory:');
  for(const file of ['0001_init.sql','0002_hosts.sql','0003_daily.sql','0004_host_lead_code.sql','0005_grownups.sql','0006_grownups_tr_marketing.sql','0007_lists_send_hold.sql','0008_events_list.sql','0012_events_chosen_country.sql'])raw.exec(readFileSync(new URL(`../d1/pledges/${file}`,import.meta.url),'utf8'));
  const statement=(sql:string,values:unknown[]=[]):D1StatementLike=>({
    bind:(...next:unknown[])=>statement(sql,next),
    first:async<T>()=>(raw.prepare(sql).get(...values as never[]) as T)??null,
    all:async<T>()=>({results:raw.prepare(sql).all(...values as never[]) as T[]}),
    run:async()=>raw.prepare(sql).run(...values as never[]),
  });
  return {raw,db:{prepare:(sql)=>statement(sql),batch:async(list)=>{const out=[];for(const item of list)out.push(await item.run());return out;}}};
}

const ORIGIN='https://feature-grownups-1201.roama-tech-site.pages.dev';
const ADMIN='test-only-admin-key-0000000000000000000000';
let store:ReturnType<typeof sqliteD1>;
let env:GrownupsEnv;
let ids=0;
const turnstile=vi.fn();
const fetcher=(async(url:string|URL|Request,init?:RequestInit)=>turnstile(String(url),init)) as typeof fetch;
const day=(value:string)=>()=>new Date(value);
const valid={email:'Ada@Example.org',consent:true,lang:'tr',src:'home',token:'tok'};
const post=(body:unknown,{ip='203.0.113.5',now=day('2026-12-02T10:00:00Z'),origin=ORIGIN,country=''}={})=>handleGrownupsApi(new Request('https://staging.example/api/grownups',{
  method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json',Origin:origin,'CF-Connecting-IP':ip,...(country?{'X-Test-Country':country}:{})},
}),env,{now,fetcher,id:()=>`g${++ids}`}) as Promise<Response>;
const admin=(path:string,init:RequestInit={},key=ADMIN,now=day('2026-12-02T10:00:00Z'))=>handleGrownupsApi(new Request(`https://staging.example${path}`,{...init,headers:{'X-Admin-Key':key}}),env,{now}) as Promise<Response>;
const rows=()=>store.raw.prepare('SELECT id, email, lang, src, country, marketing, created FROM grownups ORDER BY id').all() as Array<Record<string,unknown>>;
const SECRET='test-only-pledge-hash-secret-000000000000';

beforeEach(()=>{
  store=sqliteD1();
  ids=0;
  env={PLEDGES_DB:store.db,PLEDGE_HASH_SECRET:SECRET,TURNSTILE_SECRET_KEY:'1x0000000000000000000000000000000AA',PLEDGE_ALLOWED_ORIGINS:'https://*.roama-tech-site.pages.dev',ADMIN_KEY:ADMIN};
  turnstile.mockReset();
  turnstile.mockImplementation(async()=>new Response(JSON.stringify({success:true})));
});

describe('grown-ups waitlist sign-up',()=>{
  it('stores only email (normalised), its keyed hash, lang, src, country bucket, marketing and the UTC day',async()=>{
    const response=await post(valid);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ok:true});
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    expect(rows()).toEqual([{id:'g1',email:'ada@example.org',lang:'tr',src:'home',country:'other',marketing:0,created:'2026-12-02'}]);
    const hash=(store.raw.prepare('SELECT email_hash FROM grownups').get() as {email_hash:string}).email_hash;
    expect(hash).toBe(await grownupsEmailHash(SECRET,'ada@example.org'));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rows())).not.toMatch(/203\.0\.113|tok/);
  });

  it('answers a duplicate exactly like a new entry and keeps one row (no enumeration)',async()=>{
    const first=await post(valid);
    const second=await post({...valid,email:'  ADA@example.ORG ',lang:'en',src:'great-signal'},{ip:'10.0.0.2'});
    expect(second.status).toBe(first.status);
    expect(await second.json()).toEqual({ok:true});
    expect(rows()).toEqual([{id:'g1',email:'ada@example.org',lang:'tr',src:'home',country:'other',marketing:0,created:'2026-12-02'}]);
  });

  it('stores the separate marketing consent as a boolean (unchecked = 0) and validates its type',async()=>{
    await post({...valid,marketing:true});
    await post({...valid,email:'b@example.org',marketing:false},{ip:'10.0.0.2'});
    expect(rows().map((row)=>row.marketing)).toEqual([1,0]);
    expect(parseGrownupsBody({...valid,marketing:'yes'})).toEqual({ok:false,error:'invalid_marketing'});
    expect(parseGrownupsBody(valid)).toMatchObject({ok:true,value:{marketing:false}});
    expect((await post({...valid,email:'c@example.org',marketing:1},{ip:'10.0.0.3'})).status).toBe(400);
  });

  // Retargeted (Kerem 1 Dec, second decision): Türkiye was "counted only, email not stored"; now the email IS stored with the
  // consent but held for İYS (send_hold = 'iys') and never exported for sending until IYS_READY=true.
  it('Türkiye: stores the email with send_hold=iys, same answer, de-duplicated, excluded from the default CSV',async()=>{
    env.GROWNUPS_COUNTRY_TEST_HEADER='true';
    const response=await post({...valid,marketing:true},{country:'TR'});
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ok:true});
    expect(rows()).toEqual([{id:'g1',email:'ada@example.org',lang:'tr',src:'home',country:'TR',marketing:1,created:'2026-12-02'}]);
    expect(store.raw.prepare('SELECT send_hold FROM grownups').get()).toEqual({send_hold:'iys'});
    const again=await post({...valid,email:' ADA@example.org'},{ip:'10.0.0.2'});
    expect(await again.json()).toEqual({ok:true});
    expect(rows()).toHaveLength(1);
    expect(await (await admin('/api/admin/grownups?format=csv')).text()).toBe('email,lang,src,marketing,country,held,created,unsubscribe_url,one_click_url\n');
    const held=await (await admin('/api/admin/grownups?format=csv&include_held=1')).text();
    expect(held.split('\n')[1]).toMatch(/^ada@example\.org,tr,home,1,TR,1,2026-12-02,https:\/\/roama\.tech\/unsubscribe\?list=grownups&e=ada%40example\.org&t=[0-9a-f]{32}&hl=tr,https:\/\/staging\.example\/api\/lists\/unsubscribe\?list=grownups/);
    expect(await (await admin('/api/admin/grownups')).json()).toMatchObject({total:1,country:{TR:1,other:0},held:1,sendable:0,countedOnly:0,iysReady:false});
    // Kerem flips IYS_READY=true once İYS is done: the default export then includes the row (held = 0).
    env.IYS_READY='true';
    expect((await (await admin('/api/admin/grownups?format=csv')).text()).split('\n')[1]).toMatch(/^ada@example\.org,tr,home,1,TR,0,2026-12-02,/);
    expect(await (await admin('/api/admin/grownups')).json()).toMatchObject({held:0,sendable:1,iysReady:true});
    expect(await (await admin('/api/admin/grownups?email=ada%40example.org',{method:'DELETE'})).json()).toEqual({deleted:1});
    expect(rows()).toEqual([]);
  });

  it('keeps older Türkiye rows (no email, before 0007) as counted only: never exported, still found by DELETE',async()=>{
    const hash=await grownupsEmailHash(SECRET,'old@example.org');
    store.raw.prepare("INSERT INTO grownups (id, email, email_hash, lang, src, country, marketing, created) VALUES ('old', NULL, ?, 'tr', 'home', 'TR', 0, '2026-12-01')").run(hash);
    expect(await (await admin('/api/admin/grownups')).json()).toMatchObject({total:1,held:0,sendable:0,countedOnly:1});
    expect(await (await admin('/api/admin/grownups?format=csv&include_held=1')).text()).toBe('email,lang,src,marketing,country,held,created,unsubscribe_url,one_click_url\n');
    expect(await (await admin('/api/admin/grownups?email=old%40example.org',{method:'DELETE'})).json()).toEqual({deleted:1});
  });

  it('ignores the test country header unless the staging flag is set, and reads request.cf.country',async()=>{
    await post(valid,{country:'TR'});
    expect(rows()[0]).toMatchObject({country:'other',email:'ada@example.org'});
    const request=new Request('https://staging.example/api/grownups',{method:'POST',body:JSON.stringify({...valid,email:'z@example.org'}),headers:{'Content-Type':'application/json',Origin:ORIGIN,'CF-Connecting-IP':'10.7.7.7'}});
    Object.defineProperty(request,'cf',{value:{country:'TR'}});
    expect((await handleGrownupsApi(request,env,{now:day('2026-12-02T10:00:00Z'),fetcher,id:()=>'gcf'}) as Response).status).toBe(200);
    expect(rows().find((row)=>row.id==='gcf')).toMatchObject({country:'TR',email:'z@example.org'});
  });

  it('accepts only email, consent, lang, src and token; consent must be exactly true',()=>{
    expect(parseGrownupsBody({...valid,consent:false})).toEqual({ok:false,error:'consent_required'});
    expect(parseGrownupsBody({...valid,consent:'yes'})).toEqual({ok:false,error:'consent_required'});
    const noConsent:Record<string,unknown>={...valid};
    delete noConsent.consent;
    expect(parseGrownupsBody(noConsent)).toEqual({ok:false,error:'consent_required'});
    expect(parseGrownupsBody({...valid,name:'Ada'})).toEqual({ok:false,error:'unexpected_field'});
    expect(parseGrownupsBody({...valid,childAge:7})).toEqual({ok:false,error:'unexpected_field'});
    expect(parseGrownupsBody({...valid,lang:'xx'})).toEqual({ok:false,error:'invalid_lang'});
    expect(parseGrownupsBody({...valid,token:''})).toEqual({ok:false,error:'missing_token'});
    expect(parseGrownupsBody({...valid,src:'facebook'})).toMatchObject({ok:true,value:{src:'other'}});
    expect(parseGrownupsBody({...valid,src:undefined})).toMatchObject({ok:true,value:{src:'direct'}});
  });

  it('validates the email and its maximum length',()=>{
    expect(normalizeEmail('nope')).toBeNull();
    expect(normalizeEmail('a@b')).toBeNull();
    expect(normalizeEmail('a b@example.org')).toBeNull();
    expect(normalizeEmail('<a>@example.org')).toBeNull();
    expect(normalizeEmail(`${'a'.repeat(242)}@example.org`)).toBe(`${'a'.repeat(242)}@example.org`);
    expect(normalizeEmail(`${'a'.repeat(243)}@example.org`)).toBeNull();
    expect(normalizeEmail(42)).toBeNull();
  });

  it('rejects bad bodies with 400 and stores nothing',async()=>{
    expect((await post({...valid,email:'nope'})).status).toBe(400);
    expect((await post({...valid,consent:false})).status).toBe(400);
    expect(rows()).toEqual([]);
  });

  it('requires an allowed origin and Turnstile',async()=>{
    expect((await post(valid,{origin:'https://evil.example'})).status).toBe(403);
    turnstile.mockImplementation(async()=>new Response(JSON.stringify({success:false})));
    expect((await post(valid,{ip:'10.0.0.3'})).status).toBe(403);
    expect(rows()).toEqual([]);
    env.TURNSTILE_EXPECTED_HOSTNAMES='roama.tech';
    turnstile.mockImplementation(async()=>new Response(JSON.stringify({success:true,hostname:'example.com'})));
    expect((await post(valid,{ip:'10.0.0.4'})).status).toBe(403);
  });

  it(`limits each network to ${GROWNUPS_RATE_LIMIT_PER_DAY} tries a day (shared rate table, own key space)`,async()=>{
    for(let index=0;index<GROWNUPS_RATE_LIMIT_PER_DAY;index+=1)expect((await post({...valid,email:`p${index}@example.org`})).status).toBe(200);
    expect((await post({...valid,email:'late@example.org'})).status).toBe(429);
    expect((await post({...valid,email:'other@example.org'},{ip:'10.1.1.1'})).status).toBe(200);
    expect((await post({...valid,email:'nextday@example.org'},{now:day('2026-12-03T10:00:00Z')})).status).toBe(200);
    expect(rows()).toHaveLength(GROWNUPS_RATE_LIMIT_PER_DAY+2);
  });

  it('deletes the whole list from the proposed retention date (after 31 Dec 2027) and stores nothing after it',async()=>{
    await post(valid);
    await admin('/api/admin/grownups',{},ADMIN,day('2027-12-31T23:59:59Z'));
    expect(rows()).toHaveLength(1);
    await admin('/api/admin/grownups',{},ADMIN,day('2028-01-01T00:00:00Z'));
    expect(rows()).toEqual([]);
    expect((await post({...valid,email:'late@example.org'},{ip:'10.9.9.9',now:day('2028-01-02T10:00:00Z')})).status).toBe(200);
    expect(rows()).toEqual([]);
  });
});

describe('grown-ups waitlist admin',()=>{
  it('answers 404 without the right key',async()=>{
    expect((await admin('/api/admin/grownups',{},'wrong-key-wrong-key-wrong-key-wrong')).status).toBe(404);
    expect((await admin('/api/admin/grownups',{},'')).status).toBe(404);
    env.ADMIN_KEY=undefined;
    expect((await admin('/api/admin/grownups')).status).toBe(404);
  });

  it('counts per country, language, source, marketing and day without emails',async()=>{
    env.GROWNUPS_COUNTRY_TEST_HEADER='true';
    await post({...valid,marketing:true});
    await post({...valid,email:'b@example.org',lang:'en',src:'great-signal'},{ip:'10.0.0.2'});
    await post({...valid,email:'c@example.org',lang:'en',src:undefined},{ip:'10.0.0.3',now:day('2026-12-03T09:00:00Z'),country:'TR'});
    const summary=await (await admin('/api/admin/grownups')).json();
    expect(summary).toEqual({list:'grownups',total:3,country:{TR:1,CA:0,other:2},held:1,sendable:2,countedOnly:0,iysReady:false,lang:{en:2,tr:1},src:{direct:1,'great-signal':1,home:1},marketing:1,days:[{day:'2026-12-02',count:2},{day:'2026-12-03',count:1}]});
    expect(JSON.stringify(summary)).not.toContain('@');
  });

  it('exports CSV (formula-safe) and deletes one address on request',async()=>{
    await post(valid);
    await post({...valid,email:'=cmd@example.org'},{ip:'10.0.0.2'});
    const csv=await admin('/api/admin/grownups?format=csv');
    expect(csv.headers.get('Content-Type')).toContain('text/csv');
    expect(csv.headers.get('Cache-Control')).toBe('no-store');
    const lines=(await csv.text()).split('\n');
    expect(lines[0]).toBe('email,lang,src,marketing,country,held,created,unsubscribe_url,one_click_url');
    expect(lines.slice(1).map((line)=>line.split(',').slice(0,7).join(','))).toEqual(["'=cmd@example.org,tr,home,0,other,0,2026-12-02",'ada@example.org,tr,home,0,other,0,2026-12-02','']);
    const deleted=await admin('/api/admin/grownups?email=%20ADA%40example.org',{method:'DELETE'});
    expect(await deleted.json()).toEqual({deleted:1});
    expect(await (await admin('/api/admin/grownups?email=ada%40example.org',{method:'DELETE'})).json()).toEqual({deleted:0});
    expect((await admin('/api/admin/grownups?email=nope',{method:'DELETE'})).status).toBe(400);
    expect(rows().map((row)=>row.email)).toEqual(['=cmd@example.org']);
    expect((await admin('/api/admin/grownups',{method:'POST'})).status).toBe(405);
  });

  it('leaves other paths to the next handler',async()=>{
    expect(await handleGrownupsApi(new Request('https://staging.example/api/hosts'),env)).toBeNull();
  });
});
