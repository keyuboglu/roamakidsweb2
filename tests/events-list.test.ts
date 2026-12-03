import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {handleEventsApi} from '@/lib/events-list';
import {handleGrownupsApi} from '@/lib/grownups';
import {handleListsUnsubscribe,listEmailHash,parseListBody,LIST_CONFIGS,unsubscribeToken,type ListsEnv} from '@/lib/lists';
import type {D1Like,D1StatementLike} from '@/lib/pledges';
import {handleTapsApi} from '@/lib/taps';
import {handleVideosApi} from '@/lib/videos';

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

const ORIGIN='https://feature-events-list-1201.roama-tech-site.pages.dev';
const ADMIN='test-only-admin-key-0000000000000000000000';
const SECRET='test-only-pledge-hash-secret-000000000000';
let store:ReturnType<typeof sqliteD1>;
let env:ListsEnv;
let ids=0;
const turnstile=vi.fn();
const fetcher=(async(url:string|URL|Request,init?:RequestInit)=>turnstile(String(url),init)) as typeof fetch;
const day=(value:string)=>()=>new Date(value);
const valid={email:'Ada@Example.org',consent:true,lang:'en',src:'great-signal',token:'tok'};
const post=(body:unknown,{ip='203.0.113.5',now=day('2026-12-02T10:00:00Z'),origin=ORIGIN,country=''}={},path='/api/lists/events')=>
  (path==='/api/lists/events'?handleEventsApi:handleGrownupsApi)(new Request(`https://staging.example${path}`,{
    method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json',Origin:origin,'CF-Connecting-IP':ip,...(country?{'X-Test-Country':country}:{})},
  }),env,{now,fetcher,id:()=>`e${++ids}`}) as Promise<Response>;
const admin=(path:string,init:RequestInit={},key=ADMIN,now=day('2026-12-02T10:00:00Z'))=>handleEventsApi(new Request(`https://staging.example${path}`,{...init,headers:{'X-Admin-Key':key}}),env,{now}) as Promise<Response>;
const rows=()=>store.raw.prepare('SELECT id, email, lang, src, country, send_hold, created FROM events_list ORDER BY id').all() as Array<Record<string,unknown>>;
const unsubscribe=(init:RequestInit,query='')=>handleListsUnsubscribe(new Request(`https://staging.example/api/lists/unsubscribe${query}`,{method:'POST',...init}),env) as Promise<Response>;

beforeEach(()=>{
  store=sqliteD1();
  ids=0;
  env={PLEDGES_DB:store.db,PLEDGE_HASH_SECRET:SECRET,TURNSTILE_SECRET_KEY:'1x0000000000000000000000000000000AA',PLEDGE_ALLOWED_ORIGINS:'https://*.roama-tech-site.pages.dev',ADMIN_KEY:ADMIN};
  turnstile.mockReset();
  turnstile.mockImplementation(async()=>new Response(JSON.stringify({success:true})));
});

describe('"next event" list sign-up',()=>{
  it('stores only email (normalised), its keyed hash, lang, src, country bucket, send_hold and the UTC day',async()=>{
    const response=await post(valid);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ok:true});
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    expect(rows()).toEqual([{id:'e1',email:'ada@example.org',lang:'en',src:'great-signal',country:'other',send_hold:null,created:'2026-12-02'}]);
    const hash=(store.raw.prepare('SELECT email_hash FROM events_list').get() as {email_hash:string}).email_hash;
    expect(hash).toBe(await listEmailHash(SECRET,'events','ada@example.org'));
    expect(JSON.stringify(store.raw.prepare('SELECT * FROM events_list').all())).not.toMatch(/203\.0\.113|tok/);
  });

  it('is a separate list: an events sign-up never adds to the grown-ups waitlist and vice versa',async()=>{
    await post(valid);
    expect(store.raw.prepare('SELECT COUNT(*) AS n FROM grownups').get()).toEqual({n:0});
    await post({...valid,email:'b@example.org',src:'home'},{ip:'10.0.0.9'},'/api/grownups');
    expect(rows().map((row)=>row.email)).toEqual(['ada@example.org']);
    expect(store.raw.prepare('SELECT email FROM grownups').all()).toEqual([{email:'b@example.org'}]);
  });

  it('answers a duplicate exactly like a new entry and keeps one row (no enumeration)',async()=>{
    const first=await post(valid);
    const second=await post({...valid,email:'  ADA@example.ORG ',lang:'tr',src:'home'},{ip:'10.0.0.2'});
    expect(second.status).toBe(first.status);
    expect(await second.json()).toEqual(await first.json());
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({lang:'en',src:'great-signal'});
  });

  it('accepts only email, consent, lang, src and token (no marketing box on this list); consent must be exactly true',async()=>{
    const list=LIST_CONFIGS.events;
    expect(parseListBody(list,{...valid,consent:false})).toEqual({ok:false,error:'consent_required'});
    const noConsent:Record<string,unknown>={...valid};
    delete noConsent.consent;
    expect(parseListBody(list,noConsent)).toEqual({ok:false,error:'consent_required'});
    expect(parseListBody(list,{...valid,marketing:true})).toEqual({ok:false,error:'unexpected_field'});
    expect(parseListBody(list,{...valid,childAge:7})).toEqual({ok:false,error:'unexpected_field'});
    expect(parseListBody(list,{...valid,src:'pledge'})).toMatchObject({ok:true,value:{src:'pledge'}});
    expect(parseListBody(list,{...valid,src:'facebook'})).toMatchObject({ok:true,value:{src:'other'}});
    expect(parseListBody(list,{...valid,src:undefined})).toMatchObject({ok:true,value:{src:'direct'}});
    expect((await post({...valid,consent:false})).status).toBe(400);
    expect((await post({...valid,email:'nope'})).status).toBe(400);
    expect(rows()).toEqual([]);
  });

  it('requires an allowed origin and Turnstile',async()=>{
    expect((await post(valid,{origin:'https://evil.example'})).status).toBe(403);
    turnstile.mockImplementation(async()=>new Response(JSON.stringify({success:false})));
    expect((await post(valid,{ip:'10.0.0.3'})).status).toBe(403);
    expect(rows()).toEqual([]);
  });

  it('limits each network to 5 tries a day in its own key space (grown-ups tries do not count)',async()=>{
    for(let index=0;index<5;index+=1)expect((await post({...valid,email:`g${index}@example.org`},{},'/api/grownups')).status).toBe(200);
    for(let index=0;index<5;index+=1)expect((await post({...valid,email:`p${index}@example.org`})).status).toBe(200);
    expect((await post({...valid,email:'late@example.org'})).status).toBe(429);
    expect(rows()).toHaveLength(5);
  });

  it('Türkiye: stores the email with send_hold=iys; default CSV excludes it, include_held=1 includes it, IYS_READY releases it',async()=>{
    env.GROWNUPS_COUNTRY_TEST_HEADER='true';
    await post(valid,{country:'TR'});
    await post({...valid,email:'b@example.org',lang:'de'},{ip:'10.0.0.2'});
    expect(rows().map((row)=>[row.email,row.country,row.send_hold])).toEqual([['ada@example.org','TR','iys'],['b@example.org','other',null]]);
    const header='email,lang,src,country,held,created,unsubscribe_url,one_click_url';
    const csv=(await (await admin('/api/admin/lists/events?format=csv')).text()).split('\n');
    expect(csv[0]).toBe(header);
    expect(csv.slice(1,-1).map((line)=>line.split(',')[0])).toEqual(['b@example.org']);
    const all=(await (await admin('/api/admin/lists/events?format=csv&include_held=1')).text()).split('\n');
    expect(all.slice(1,-1).map((line)=>line.split(',').slice(0,6).join(','))).toEqual(['ada@example.org,en,great-signal,TR,1,2026-12-02','b@example.org,de,great-signal,other,0,2026-12-02']);
    expect(await (await admin('/api/admin/lists/events')).json()).toEqual({list:'events',total:2,country:{TR:1,CA:0,other:1},held:1,sendable:1,countedOnly:0,iysReady:false,chosenCountry:{none:2},
      lang:{de:1,en:1},src:{'great-signal':2},days:[{day:'2026-12-02',count:2}]});
    env.IYS_READY='true';
    expect((await (await admin('/api/admin/lists/events?format=csv')).text()).split('\n').slice(1,-1).map((line)=>line.split(',').slice(0,5).join(','))).toEqual(['ada@example.org,en,great-signal,TR,0','b@example.org,de,great-signal,other,0']);
  });

  it('optional chosen country (Kerem 3 Dec): ISO2 or none stored, bad value 400, counted in the summary and CSV untouched',async()=>{
    expect((await post({...valid,country:'XX'})).status).toBe(400);
    expect((await post({...valid,country:'br'})).status).toBe(200);
    await post({...valid,email:'n@example.org'},{ip:'10.0.0.2'});
    expect((store.raw.prepare('SELECT email, chosen_country FROM events_list ORDER BY id').all() as Array<Record<string,unknown>>).map((row)=>[row.email,row.chosen_country])).toEqual([['ada@example.org','BR'],['n@example.org','none']]);
    expect(await (await admin('/api/admin/lists/events')).json()).toMatchObject({chosenCountry:{BR:1,none:1}});
    expect(parseListBody(LIST_CONFIGS.grownups,{...valid,country:'BR'})).toEqual({ok:false,error:'unexpected_field'});
  });

  it('Canada (Kerem 3 Dec): stores the email with send_hold=casl, never exported for sending, IYS_READY does not release it',async()=>{
    env.GROWNUPS_COUNTRY_TEST_HEADER='true';
    await post(valid,{country:'CA'});
    await post({...valid,email:'t@example.org'},{country:'TR',ip:'10.0.0.2'});
    expect(rows().map((row)=>[row.email,row.country,row.send_hold])).toEqual([['ada@example.org','CA','casl'],['t@example.org','TR','iys']]);
    expect(await (await admin('/api/admin/lists/events')).json()).toMatchObject({country:{TR:1,CA:1,other:0},held:2,sendable:0});
    env.IYS_READY='true';
    expect(await (await admin('/api/admin/lists/events')).json()).toMatchObject({held:1,sendable:1});
    expect((await (await admin('/api/admin/lists/events?format=csv')).text()).split('\n').slice(1,-1).map((line)=>line.split(',')[0])).toEqual(['t@example.org']);
  });

  it('admin: 404 without the right key, counts carry no emails, DELETE removes one address, 405 otherwise',async()=>{
    expect((await admin('/api/admin/lists/events',{},'wrong-key-wrong-key-wrong-key-wrong')).status).toBe(404);
    await post(valid);
    expect(JSON.stringify(await (await admin('/api/admin/lists/events')).json())).not.toContain('@');
    expect(await (await admin('/api/admin/lists/events?email=%20ADA%40example.org',{method:'DELETE'})).json()).toEqual({deleted:1});
    expect(await (await admin('/api/admin/lists/events?email=ada%40example.org',{method:'DELETE'})).json()).toEqual({deleted:0});
    expect((await admin('/api/admin/lists/events',{method:'POST'})).status).toBe(405);
    expect(await handleEventsApi(new Request('https://staging.example/api/grownups'),env)).toBeNull();
  });

  it('deletes the whole list from the proposed retention date (after 31 Dec 2027)',async()=>{
    await post(valid);
    await admin('/api/admin/lists/events',{},ADMIN,day('2028-01-01T00:00:00Z'));
    expect(rows()).toEqual([]);
  });
});

describe('token unsubscribe (both lists)',()=>{
  it('the CSV links carry a token that unsubscribes exactly that address from exactly that list',async()=>{
    await post(valid);
    await post({...valid,email:'b@example.org'},{ip:'10.0.0.2'});
    await post(valid,{ip:'10.0.0.3'},'/api/grownups');
    const line=(await (await admin('/api/admin/lists/events?format=csv')).text()).split('\n')[1].split(',');
    const page=new URL(line[6]);
    expect(page.origin+page.pathname).toBe('https://roama.tech/unsubscribe');
    expect(Object.fromEntries(page.searchParams)).toEqual({list:'events',e:'ada@example.org',t:await unsubscribeToken(SECRET,'events','ada@example.org'),hl:'en'});
    const response=await unsubscribe({headers:{'Content-Type':'application/json',Origin:ORIGIN},body:JSON.stringify({list:'events',e:'ada@example.org',t:page.searchParams.get('t')})});
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ok:true});
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    expect(rows().map((row)=>row.email)).toEqual(['b@example.org']);
    expect(store.raw.prepare('SELECT email FROM grownups').all()).toEqual([{email:'ada@example.org'}]);
    // Same link again: same answer (nothing left to delete).
    expect(await (await unsubscribe({headers:{'Content-Type':'application/json'},body:JSON.stringify({list:'events',e:'ada@example.org',t:page.searchParams.get('t')})})).json()).toEqual({ok:true});
  });

  it('RFC 8058 one-click: POST to the one_click_url (query parameters, form body) works; GET never unsubscribes',async()=>{
    await post(valid,{},'/api/grownups');
    const env2=env;
    const csv=(await (await handleGrownupsApi(new Request('https://staging.example/api/admin/grownups?format=csv',{headers:{'X-Admin-Key':ADMIN}}),env2) as Response).text()).split('\n')[1].split(',');
    const oneClick=new URL(csv.at(-1) as string);
    expect(oneClick.pathname).toBe('/api/lists/unsubscribe');
    expect((await handleListsUnsubscribe(new Request(oneClick,{method:'GET'}),env) as Response).status).toBe(405);
    expect(store.raw.prepare('SELECT COUNT(*) AS n FROM grownups').get()).toEqual({n:1});
    const response=await unsubscribe({headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'List-Unsubscribe=One-Click'},oneClick.search);
    expect(await response.json()).toEqual({ok:true});
    expect(store.raw.prepare('SELECT COUNT(*) AS n FROM grownups').get()).toEqual({n:0});
  });

  it('refuses a wrong token, another list\'s token or a missing field with 400 and deletes nothing',async()=>{
    await post(valid);
    const json=(body:unknown)=>unsubscribe({headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    expect((await json({list:'events',e:'ada@example.org',t:'0'.repeat(32)})).status).toBe(400);
    expect((await json({list:'events',e:'ada@example.org',t:await unsubscribeToken(SECRET,'grownups','ada@example.org')})).status).toBe(400);
    expect((await json({list:'other',e:'ada@example.org',t:await unsubscribeToken(SECRET,'events','ada@example.org')})).status).toBe(400);
    expect((await json({list:'events',e:'ada@example.org'})).status).toBe(400);
    expect(rows()).toHaveLength(1);
    expect(await handleListsUnsubscribe(new Request('https://staging.example/api/lists/events'),env)).toBeNull();
  });
});

// Regression (1 Dec production rollback): /api/events is the Signal Quest anonymous analytics route (app/api/events).
// The lists must never claim it, or campaign analytics break.
describe('route ownership',()=>{
  it('leaves /api/events and /api/admin/events to Next.js',async()=>{
    const env={} as ListsEnv;
    for(const path of ['/api/events','/api/admin/events']) {
      for(const method of ['GET','POST','OPTIONS']) {
        const request=new Request(`https://signalquest.roama.tech${path}`,{method,headers:{'Content-Type':'application/json'},body:method==='POST'?'{}':undefined});
        expect(await handleEventsApi(request,env as never)).toBeNull();
        expect(await handleGrownupsApi(request,env as never)).toBeNull();
        expect(await handleListsUnsubscribe(request,env)).toBeNull();
        expect(await handleTapsApi(request,env)).toBeNull();
        expect(await handleVideosApi(request,env)).toBeNull();
      }
    }
    expect(LIST_CONFIGS.events.path).toBe('/api/lists/events');
  });
});
