// Monthly event pre-registration (The World's Minute Day, Kerem 3 Dec 2026): lib/prereg.ts, migration 0010, hosts `event`,
// list=prereg unsubscribe and route ownership.
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {HOST_DEFAULT_EVENT,handleHostsApi,parseHostBody} from '@/lib/hosts';
import {handleListsUnsubscribe,listEmailHash,unsubscribeToken,type ListsEnv} from '@/lib/lists';
import {handlePreregApi,normalizePreregSource,parsePreregBody} from '@/lib/prereg';
import {handlePledgeApi,type D1Like,type D1StatementLike} from '@/lib/pledges';
import {handleEventsApi} from '@/lib/events-list';
import {handleGrownupsApi} from '@/lib/grownups';

const ALL=['0001_init.sql','0002_hosts.sql','0003_daily.sql','0004_host_lead_code.sql','0005_grownups.sql','0006_grownups_tr_marketing.sql','0007_lists_send_hold.sql','0008_events_list.sql','0009_pledge_utm.sql','0010_prereg.sql','0012_events_chosen_country.sql','0016_invited_by_ambassadors.sql'];
function sqliteD1(files=ALL):{db:D1Like;raw:DatabaseSync} {
  const raw=new DatabaseSync(':memory:');
  for(const file of files)raw.exec(readFileSync(new URL(`../d1/pledges/${file}`,import.meta.url),'utf8'));
  const statement=(sql:string,values:unknown[]=[]):D1StatementLike=>({
    bind:(...next:unknown[])=>statement(sql,next),
    first:async<T>()=>(raw.prepare(sql).get(...values as never[]) as T)??null,
    all:async<T>()=>({results:raw.prepare(sql).all(...values as never[]) as T[]}),
    run:async()=>raw.prepare(sql).run(...values as never[]),
  });
  return {raw,db:{prepare:(sql)=>statement(sql),batch:async(list)=>{const out=[];for(const item of list)out.push(await item.run());return out;}}};
}

const ORIGIN='https://feature-prereg-0312.roama-tech-site.pages.dev';
const ADMIN='test-only-admin-key-0000000000000000000000';
const SECRET='test-only-pledge-hash-secret-000000000000';
const EVENT='great-hug-2027-01';
let store:ReturnType<typeof sqliteD1>;
let env:ListsEnv;
let ids=0;
const turnstile=vi.fn();
const fetcher=(async(url:string|URL|Request,init?:RequestInit)=>turnstile(String(url),init)) as typeof fetch;
const day=(value:string)=>()=>new Date(value);
const valid={email:'Ada@Example.org',consent:true,event:EVENT,lang:'en',country:'GB',role:'family',src:'event-page',token:'tok'};
const post=(body:unknown,{ip='203.0.113.5',now=day('2026-12-03T10:00:00Z'),origin=ORIGIN,country=''}={})=>handlePreregApi(new Request('https://staging.example/api/prereg',{
  method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json',Origin:origin,'CF-Connecting-IP':ip,...(country?{'X-Test-Country':country}:{})},
}),env,{now,fetcher,id:()=>`p${++ids}`}) as Promise<Response>;
const admin=(query='',init:RequestInit={},key=ADMIN,now=day('2026-12-03T10:00:00Z'))=>handlePreregApi(new Request(`https://staging.example/api/admin/prereg${query}`,{...init,headers:{'X-Admin-Key':key}}),env,{now}) as Promise<Response>;
const count=(event:string|null=EVENT)=>handlePreregApi(new Request(`https://staging.example/api/prereg/count${event===null?'':`?event=${encodeURIComponent(event)}`}`),env) as Promise<Response>;
const rows=()=>store.raw.prepare('SELECT id, event, email, lang, country, role, src, utm_source, utm_campaign, cf_country, send_hold, created FROM prereg ORDER BY id').all() as Array<Record<string,unknown>>;

beforeEach(()=>{
  store=sqliteD1();
  ids=0;
  env={PLEDGES_DB:store.db,PLEDGE_HASH_SECRET:SECRET,TURNSTILE_SECRET_KEY:'1x0000000000000000000000000000000AA',PLEDGE_ALLOWED_ORIGINS:'https://*.roama-tech-site.pages.dev',ADMIN_KEY:ADMIN,GROWNUPS_COUNTRY_TEST_HEADER:'true'};
  turnstile.mockReset();
  turnstile.mockImplementation(async()=>new Response(JSON.stringify({success:true})));
});

describe('parsePreregBody',()=>{
  it('accepts the contract and normalises email, country, src and utm',()=>{
    expect(parsePreregBody({...valid,country:'gb',utm_source:' Meta ',utm_campaign:'gh-latam'})).toEqual({ok:true,value:{email:'ada@example.org',event:EVENT,lang:'en',country:'GB',role:'family',src:'event-page',utmSource:'meta',utmCampaign:'gh-latam',token:'tok'}});
    expect(parsePreregBody({...valid,country:'none',role:'institution',src:undefined})).toMatchObject({ok:true,value:{country:'none',role:'institution',src:'direct',utmSource:'none',utmCampaign:'none'}});
    expect(parsePreregBody({...valid,event:'some-future-event-2028-12'})).toMatchObject({ok:true});
  });

  it('rejects unknown keys, missing consent, bad event, lang, country, role and token',()=>{
    expect(parsePreregBody({...valid,childAge:7})).toEqual({ok:false,error:'unexpected_field'});
    expect(parsePreregBody({...valid,marketing:true})).toEqual({ok:false,error:'unexpected_field'});
    expect(parsePreregBody({...valid,consent:'yes'})).toEqual({ok:false,error:'consent_required'});
    expect(parsePreregBody({...valid,email:'nope'})).toEqual({ok:false,error:'invalid_email'});
    for(const event of ['great-hug-2027-13','great-hug-2027-1','Great-Hug-2027-01','great--hug-2027-01','great-hug-1999-01','-2027-01','2027-01',`${'a'.repeat(41)}-2027-01`,undefined,7])
      expect(parsePreregBody({...valid,event})).toEqual({ok:false,error:'invalid_event'});
    expect(parsePreregBody({...valid,lang:'it'})).toEqual({ok:false,error:'invalid_lang'});
    expect(parsePreregBody({...valid,country:'XX'})).toEqual({ok:false,error:'invalid_country'});
    expect(parsePreregBody({...valid,country:undefined})).toEqual({ok:false,error:'invalid_country'});
    expect(parsePreregBody({...valid,role:'school'})).toEqual({ok:false,error:'invalid_role'});
    expect(parsePreregBody({...valid,token:''})).toEqual({ok:false,error:'missing_token'});
    expect(parsePreregBody([])).toEqual({ok:false,error:'invalid_body'});
  });

  it('src: closed list plus ad-/lead- codes; anything else is other',()=>{
    for(const src of ['home','great-signal','events','event-page','next-band','pledge','host','direct'])expect(normalizePreregSource(src)).toBe(src);
    expect(normalizePreregSource('ad-meta-tr')).toBe('ad-meta-tr');
    expect(normalizePreregSource('LEAD-rock-club-abcd')).toBe('lead-rock-club-abcd');
    // Kerem 23 Dec: gh-, city-, tkp-, b2b-, kit-, form- too; prefix + "-" + at most 27 of a-z 0-9 -.
    for(const src of ['kit-en','gh-us-01','city-izmir','tkp-3','b2b-x','form-paris'])expect(normalizePreregSource(src)).toBe(src);
    for(const prefix of ['ad','lead','gh','city','tkp','b2b','kit','form']) {
      expect(normalizePreregSource(`${prefix}-${'x'.repeat(27)}`)).toBe(`${prefix}-${'x'.repeat(27)}`);
      for(const bad of [`${prefix}-${'x'.repeat(28)}`,`${prefix}-`,prefix,`${prefix}-a_b`,`x${prefix}-a`])expect(normalizePreregSource(bad)).toBe('other');
    }
    expect(normalizePreregSource('tiktok-en')).toBe('other');
    expect(normalizePreregSource(`ad-${'x'.repeat(30)}`)).toBe('other');
    expect(normalizePreregSource('')).toBe('direct');
    expect(normalizePreregSource(5)).toBe('other');
  });
});

describe('POST /api/prereg',()=>{
  it('a ?src=kit-en sign-up is stored and reported as kit-en',async()=>{
    expect((await post({...valid,src:'kit-en'})).status).toBe(200);
    expect(rows()[0]).toMatchObject({src:'kit-en'});
    expect((await (await admin()).json()).events[0].src).toEqual({'kit-en':1});
  });

  it('stores one row with the normalised fields, edge country bucket and UTC day; no IP or token',async()=>{
    const response=await post({...valid,utm_source:'meta',utm_campaign:'gh-tr'});
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ok:true});
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    expect(rows()).toEqual([{id:'p1',event:EVENT,email:'ada@example.org',lang:'en',country:'GB',role:'family',src:'event-page',utm_source:'meta',utm_campaign:'gh-tr',cf_country:'other',send_hold:null,created:'2026-12-03'}]);
    const hash=(store.raw.prepare('SELECT email_hash FROM prereg').get() as {email_hash:string}).email_hash;
    expect(hash).toBe(await listEmailHash(SECRET,'prereg','ada@example.org'));
    expect(JSON.stringify(store.raw.prepare('SELECT * FROM prereg').all())).not.toMatch(/203\.0\.113|tok/);
    // Separate list: nothing goes to the events list or the grown-ups waitlist.
    expect(store.raw.prepare('SELECT (SELECT COUNT(*) FROM events_list) + (SELECT COUNT(*) FROM grownups) AS n').get()).toEqual({n:0});
  });

  it('holds: edge TR = iys, CA = casl, else NULL (the chosen country does not matter)',async()=>{
    await post({...valid,country:'GB'},{country:'TR'});
    await post({...valid,email:'b@example.org',country:'TR'},{country:'CA',ip:'10.0.0.2'});
    await post({...valid,email:'c@example.org',country:'TR'},{country:'DE',ip:'10.0.0.3'});
    expect(rows().map((row)=>[row.email,row.cf_country,row.send_hold])).toEqual([['ada@example.org','TR','iys'],['b@example.org','CA','casl'],['c@example.org','other',null]]);
  });

  it('duplicates: one row per (event, email), same answer; another event is a new row',async()=>{
    const first=await post(valid);
    const second=await post({...valid,email:' ADA@example.ORG ',role:'institution'},{ip:'10.0.0.2'});
    expect(second.status).toBe(first.status);
    expect(await second.json()).toEqual(await first.json());
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({role:'family'});
    await post({...valid,event:'great-hug-2027-02'},{ip:'10.0.0.3'});
    expect(rows().map((row)=>row.event)).toEqual([EVENT,'great-hug-2027-02']);
  });

  it('origin, Turnstile and a 5-a-day network limit in its own key space',async()=>{
    expect((await post(valid,{origin:'https://evil.example'})).status).toBe(403);
    turnstile.mockImplementationOnce(async()=>new Response(JSON.stringify({success:false})));
    expect((await post(valid)).status).toBe(403);
    for(let index=0;index<4;index+=1)expect((await post({...valid,email:`p${index}@example.org`})).status).toBe(200);
    expect((await post({...valid,email:'late@example.org'})).status).toBe(429);
    expect(rows()).toHaveLength(4);
    expect((await post({...valid,lang:'xx'},{ip:'10.0.0.9'})).status).toBe(400);
  });

  it('stores nothing from the retention date on (after 31 Dec 2027)',async()=>{
    expect((await post(valid,{now:day('2028-01-02T00:00:00Z')})).status).toBe(200);
    expect(rows()).toEqual([]);
  });
});

describe('GET /api/prereg/count',()=>{
  it('real count per event (held rows included), public 60 s cache, 0 when empty',async()=>{
    let response=await count();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({event:EVENT,total:0});
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=60');
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
    await post(valid,{country:'TR'});
    await post({...valid,email:'b@example.org'},{ip:'10.0.0.2'});
    await post({...valid,email:'c@example.org',event:'great-hug-2027-02'},{ip:'10.0.0.3'});
    response=await count();
    expect(await response.json()).toEqual({event:EVENT,total:2});
    expect(JSON.stringify(await (await count()).json())).not.toContain('@');
  });

  it('400 for a missing or malformed event, 405 for POST',async()=>{
    expect((await count(null)).status).toBe(400);
    expect((await count('nope')).status).toBe(400);
    expect((await handlePreregApi(new Request(`https://staging.example/api/prereg/count?event=${EVENT}`,{method:'POST'}),env) as Response).status).toBe(405);
  });
});

describe('admin /api/admin/prereg',()=>{
  it('404 without the right key (or with no key configured)',async()=>{
    expect((await admin('',{},'wrong-key-wrong-key-wrong-key-wrong')).status).toBe(404);
    expect((await admin('?format=csv',{},'')).status).toBe(404);
    env.ADMIN_KEY=undefined;
    expect((await admin()).status).toBe(404);
  });

  it('summary per event: total, role, chosen country, edge hold bucket, src, utm source x campaign, day; no emails',async()=>{
    await post({...valid,utm_source:'meta',utm_campaign:'gh-tr'},{country:'TR'});
    await post({...valid,email:'b@example.org',role:'institution',country:'none',src:'ad-meta-tr'},{country:'CA',ip:'10.0.0.2'});
    await post({...valid,email:'c@example.org',event:'great-hug-2027-02'},{ip:'10.0.0.3',now:day('2026-12-04T10:00:00Z')});
    const body=await (await admin('?format=json')).json();
    expect(JSON.stringify(body)).not.toContain('@');
    expect(body.iysReady).toBe(false);
    expect(body.events.map((entry:{event:string})=>entry.event)).toEqual([EVENT,'great-hug-2027-02']);
    expect(body.events[0]).toEqual({event:EVENT,total:2,held:2,sendable:0,role:{family:1,institution:1},country:{GB:1,none:1},cfCountry:{TR:1,CA:1,other:0},
      src:{'ad-meta-tr':1,'event-page':1},utm:[{utm_source:'meta',utm_campaign:'gh-tr',count:1},{utm_source:'none',utm_campaign:'none',count:1}],days:[{day:'2026-12-03',count:2}]});
    expect((await (await admin(`?event=great-hug-2027-02`)).json()).events).toEqual([expect.objectContaining({event:'great-hug-2027-02',total:1,sendable:1,days:[{day:'2026-12-04',count:1}]})]);
    env.IYS_READY='true';
    expect((await (await admin(`?event=${EVENT}`)).json()).events[0]).toMatchObject({held:1,sendable:1});
    expect((await admin('?event=bad')).status).toBe(400);
    expect((await admin('?format=xml')).status).toBe(400);
    expect((await admin('',{method:'POST'})).status).toBe(405);
  });

  it('CSV: sendable rows by default, include_held=1 adds held ones, formula guard, both unsubscribe links',async()=>{
    await post({...valid,utm_source:'meta',utm_campaign:'gh-tr'},{country:'TR'});
    await post({...valid,email:'b@example.org',role:'institution'},{ip:'10.0.0.2'});
    await post({...valid,email:'c@example.org',event:'great-hug-2027-02'},{ip:'10.0.0.3'});
    const response=await admin(`?format=csv&event=${EVENT}`);
    expect(response.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');
    const lines=(await response.text()).split('\n');
    expect(lines[0]).toBe('email,event,lang,country,role,src,utm_source,utm_campaign,held,created,unsubscribe_url,one_click_url');
    expect(lines.slice(1,-1).map((line)=>line.split(',').slice(0,10).join(','))).toEqual([`b@example.org,${EVENT},en,GB,institution,event-page,none,none,0,2026-12-03`]);
    const all=(await (await admin(`?format=csv&event=${EVENT}&include_held=1`)).text()).split('\n').slice(1,-1);
    expect(all.map((line)=>line.split(',').slice(0,9).join(','))).toEqual([`ada@example.org,${EVENT},en,GB,family,event-page,meta,gh-tr,1`,`b@example.org,${EVENT},en,GB,institution,event-page,none,none,0`]);
    const cells=all[0].split(',');
    const page=new URL(cells[10]);
    expect(Object.fromEntries(page.searchParams)).toEqual({list:'prereg',e:'ada@example.org',t:await unsubscribeToken(SECRET,'prereg','ada@example.org'),hl:'en'});
    expect(new URL(cells[11]).pathname).toBe('/api/lists/unsubscribe');
    const every=(await (await admin('?format=csv&include_held=1')).text()).split('\n').slice(1,-1);
    expect(every).toHaveLength(3);
  });

  it('DELETE removes one address from one event, or from every event without event',async()=>{
    await post(valid);
    await post({...valid,event:'great-hug-2027-02'},{ip:'10.0.0.2'});
    await post({...valid,event:'great-hug-2027-03'},{ip:'10.0.0.3'});
    await post({...valid,email:'b@example.org'},{ip:'10.0.0.4'});
    expect(await (await admin(`?event=${EVENT}&email=ADA%40example.org`,{method:'DELETE'})).json()).toEqual({deleted:1});
    expect(rows().map((row)=>`${row.email} ${row.event}`)).toEqual(['ada@example.org great-hug-2027-02','ada@example.org great-hug-2027-03',`b@example.org ${EVENT}`]);
    expect(await (await admin('?email=ada%40example.org',{method:'DELETE'})).json()).toEqual({deleted:2});
    expect(rows().map((row)=>row.email)).toEqual(['b@example.org']);
    expect((await admin('?email=nope',{method:'DELETE'})).status).toBe(400);
  });

  it('deletes the whole table from the retention date on',async()=>{
    await post(valid);
    await admin('',{},ADMIN,day('2028-01-01T00:00:00Z'));
    expect(rows()).toEqual([]);
  });
});

describe('unsubscribe (list=prereg)',()=>{
  const unsubscribe=(body:unknown)=>handleListsUnsubscribe(new Request('https://staging.example/api/lists/unsubscribe',{method:'POST',headers:{'Content-Type':'application/json',Origin:ORIGIN},body:JSON.stringify(body)}),env) as Promise<Response>;
  it('a valid token removes the address from every event and from nothing else',async()=>{
    await post(valid);
    await post({...valid,event:'great-hug-2027-02'},{ip:'10.0.0.2'});
    await post({...valid,email:'b@example.org'},{ip:'10.0.0.3'});
    await handleEventsApi(new Request('https://staging.example/api/lists/events',{method:'POST',body:JSON.stringify({email:'ada@example.org',consent:true,lang:'en',token:'tok'}),headers:{'Content-Type':'application/json',Origin:ORIGIN,'CF-Connecting-IP':'10.0.0.4'}}),env,{fetcher,id:()=>'e1'});
    const response=await unsubscribe({list:'prereg',e:'ada@example.org',t:await unsubscribeToken(SECRET,'prereg','ada@example.org')});
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ok:true});
    expect(rows().map((row)=>row.email)).toEqual(['b@example.org']);
    expect(store.raw.prepare('SELECT email FROM events_list').all()).toEqual([{email:'ada@example.org'}]);
  });

  it('refuses another list\'s token or a wrong token and deletes nothing',async()=>{
    await post(valid);
    expect((await unsubscribe({list:'prereg',e:'ada@example.org',t:await unsubscribeToken(SECRET,'events','ada@example.org')})).status).toBe(400);
    expect((await unsubscribe({list:'events',e:'ada@example.org',t:await unsubscribeToken(SECRET,'prereg','ada@example.org')})).status).toBe(400);
    expect((await unsubscribe({list:'prereg',e:'ada@example.org',t:'0'.repeat(32)})).status).toBe(400);
    expect(rows()).toHaveLength(1);
  });
});

describe('hosts with and without event',()=>{
  const host={name:'Rock Club',city:'Samsun',country:'TR',email:'hello@rock.example',lang:'tr',token:'tok'};
  const register=(body:unknown,ip:string)=>handleHostsApi(new Request('https://staging.example/api/hosts',{method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json',Origin:ORIGIN,'CF-Connecting-IP':ip}}),env,{fetcher,now:day('2026-12-03T10:00:00Z')}) as Promise<Response>;
  it('without event: the host-kit flow is unchanged and the row is The Great Signal',async()=>{
    const response=await register(host,'10.0.1.1');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ok:true,status:'pending',leadCode:expect.stringMatching(/^lead-rock-club-[a-z2-7]{4}$/)});
    expect(store.raw.prepare('SELECT event FROM hosts').get()).toEqual({event:HOST_DEFAULT_EVENT});
    expect(HOST_DEFAULT_EVENT).toBe('great-signal-2026-12');
  });

  it('with event: stored; the admin list returns it (older NULL rows as the Great Signal); bad event = 400',async()=>{
    expect((await register({...host,event:EVENT},'10.0.1.2')).status).toBe(200);
    store.raw.exec("INSERT INTO hosts (id, name, type, city, country, contact_email, lang, status, created_day) VALUES ('old', 'Old Library', 'library', 'Izmir', 'TR', NULL, 'tr', 'pending', '2026-11-30')");
    expect((await register({...host,event:'Great Hug'},'10.0.1.3')).status).toBe(400);
    expect(parseHostBody({...host,event:''})).toMatchObject({ok:true,value:{event:HOST_DEFAULT_EVENT}});
    const list=await (await handleHostsApi(new Request('https://staging.example/api/admin/hosts?status=pending',{headers:{'X-Admin-Key':ADMIN}}),env) as Response).json();
    expect(list.hosts.map((row:{name:string;event:string})=>[row.name,row.event])).toEqual([['Old Library',HOST_DEFAULT_EVENT],['Rock Club',EVENT]]);
  });
});

describe('route ownership',()=>{
  it('/api/events and /api/admin/events stay with Next.js; prereg claims only its three paths',async()=>{
    for(const path of ['/api/events','/api/admin/events','/api/lists/events','/api/prereg/other','/api/admin/prereg/x']) {
      for(const method of ['GET','POST','OPTIONS']) {
        const request=new Request(`https://signalquest.roama.tech${path}`,{method,headers:{'Content-Type':'application/json'},body:method==='POST'?'{}':undefined});
        expect(await handlePreregApi(request,env)).toBeNull();
      }
    }
    for(const path of ['/api/prereg','/api/prereg/count','/api/admin/prereg']) {
      const request=()=>new Request(`https://signalquest.roama.tech${path}`);
      expect(await handlePledgeApi(request(),env)).toBeNull();
      expect(await handleHostsApi(request(),env)).toBeNull();
      expect(await handleEventsApi(request(),env)).toBeNull();
      expect(await handleGrownupsApi(request(),env)).toBeNull();
      expect(await handleListsUnsubscribe(request(),env)).toBeNull();
      expect(await handlePreregApi(request(),env)).not.toBeNull();
    }
    const worker=readFileSync(new URL('../cloudflare-worker.mjs',import.meta.url),'utf8');
    const order=['handleListsUnsubscribe(request','handlePreregApi(request','worker.fetch(request'].map((needle)=>worker.indexOf(needle));
    expect(order.every((index)=>index>0)).toBe(true);
    expect([...order].sort((a,b)=>a-b)).toEqual(order);
    expect(worker).toContain('purgePrereg(env.PLEDGES_DB');
  });
});

describe('fails closed without migration 0010',()=>{
  it('POST, count and admin answer 503 and nothing is stored; POST /api/hosts too',async()=>{
    store=sqliteD1(ALL.filter((file)=>file!=='0010_prereg.sql'));
    env.PLEDGES_DB=store.db;
    expect((await post(valid)).status).toBe(503);
    expect(turnstile).not.toHaveBeenCalled();
    expect((await count()).status).toBe(503);
    expect((await admin()).status).toBe(503);
    expect((await admin('?format=csv')).status).toBe(503);
    const hosts=await handleHostsApi(new Request('https://staging.example/api/hosts',{method:'POST',body:JSON.stringify({name:'Rock Club',city:'Samsun',country:'TR',email:'hello@rock.example',lang:'tr',token:'tok'}),headers:{'Content-Type':'application/json',Origin:ORIGIN,'CF-Connecting-IP':'10.0.2.1'}}),env,{fetcher}) as Response;
    expect(hosts.status).toBe(503);
    expect(store.raw.prepare('SELECT COUNT(*) AS n FROM hosts').get()).toEqual({n:0});
  });
});
