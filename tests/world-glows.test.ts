import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {beforeEach,describe,expect,it} from 'vitest';
import {LINE_MAX,checkLine,hasBlockedWord} from '@/lib/glow-filter';
import {GLOW_MONTH_MIN,handleGlowsApi,readGlows,type GlowsEnv} from '@/lib/glows';
import {handlePledgeApi,parsePledgeBody,type D1Like,type D1StatementLike} from '@/lib/pledges';

// "The world glows a little more each month" (Kerem brief 5 Dec 2026): monthly lights, "Leave one line", /api/glows, admin.
const BASE=['0001_init.sql','0003_daily.sql','0009_pledge_utm.sql','0014_pledge_city.sql','0015_invite_joins.sql'];
function sqliteD1(files=[...BASE,'0016_world_glows.sql']):{db:D1Like;raw:DatabaseSync} {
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
const ADMIN='test-only-admin-key-0000000000000000000000';
const fetcher=(async()=>new Response(JSON.stringify({success:true,hostname:'example.com'}))) as typeof fetch;
let store:ReturnType<typeof sqliteD1>;
let env:GlowsEnv;
let ip=0;
let clock=new Date('2026-12-05T10:00:00Z');
const pledge=(body:Record<string,unknown>,address?:string)=>handlePledgeApi(new Request('https://w.example/api/pledge',{method:'POST',body:JSON.stringify({token:'t',lang:'en',...body}),
  headers:{'Content-Type':'application/json','CF-Connecting-IP':address||`10.9.0.${ip++}`,Origin:ORIGIN}}),env,{now:()=>clock,fetcher}) as Promise<Response>;
const glows=(init?:RequestInit)=>handleGlowsApi(new Request('https://w.example/api/glows',init),env) as Promise<Response>;
const admin=(query='',init:RequestInit={},key:string|null=ADMIN)=>handleGlowsApi(new Request(`https://w.example/api/admin/lines${query}`,{...init,headers:key?{'X-Admin-Key':key}:{}}),env) as Promise<Response>;

beforeEach(()=>{
  store=sqliteD1();
  env={PLEDGES_DB:store.db,PLEDGE_HASH_SECRET:SECRET,TURNSTILE_SECRET_KEY:'1x0000000000000000000000000000000AA',PLEDGE_ALLOWED_ORIGINS:ORIGIN,ADMIN_KEY:ADMIN};
  clock=new Date('2026-12-05T10:00:00Z');
});

describe('line filter',()=>{
  it('accepts ordinary lines in six languages (and no line at all)',()=>{
    for(const text of ['my grandma in Izmir','Bu dakikada denizi düşündüm.','En este minuto pensé en mi abuela','Neste minuto pensei no mar',
      'In dieser Minute dachte ich an den Schnee','Pendant cette minute, j\'ai pensé à la lune','our 3 kids and the dog','adım adım yürüdük','Grandma, call me!']) {
      expect(checkLine(text)).toEqual({ok:true,text});
    }
    expect(checkLine(undefined)).toEqual({ok:true,text:null});
    expect(checkLine('   ')).toEqual({ok:true,text:null});
    expect(checkLine('  two   spaces\n')).toEqual({ok:true,text:'two spaces'});
  });
  it('rejects names, email, @, #, links, phone numbers, profanity / hate words, too long',()=>{
    const cases:Array<[string,string]>=[
      ['x'.repeat(LINE_MAX+1),'too_long'],['write me at mum@example.com','email'],['follow @roama','at'],['#love','hash'],
      ['see https://x.example','link'],['visit www.example.org','link'],['example.com rocks','link'],['call 0532 123 45 67','phone'],
      ['+1 (555) 123-4567','phone'],['My name is Ana','name'],['Benim adım Ayşe','name'],['Adım Mehmet','name'],['me llamo Lucía','name'],
      ['meu nome é João','name'],['ich heiße Lena','name'],['je m\'appelle Chloé','name'],['this is shit','word'],['s h i t','word'],
      ['f.u.c.k.i.n.g day','word'],['siktir','word'],['mierda','word'],['caralho','word'],['Scheiße','word'],['putain','word'],
    ];
    for(const [text,reason] of cases)expect(checkLine(text),text).toEqual({ok:false,reason});
    expect(checkLine(42)).toEqual({ok:false,reason:'too_long'});
    expect(hasBlockedWord('Stamina, constant, Picasso, got it')).toBe(false);
  });
});

describe('pledge with a line',()=>{
  it('parsePledgeBody accepts an optional line and rejects a bad one before Turnstile',()=>{
    const ok=parsePledgeBody({token:'t',lang:'tr',line:' denizi '});
    expect(ok.ok&&ok.value.line).toBe('denizi');
    const none=parsePledgeBody({token:'t',lang:'tr'});
    expect(none.ok&&'line' in none.value).toBe(false);
    expect(parsePledgeBody({token:'t',lang:'tr',line:'a@b.co'})).toEqual({ok:false,error:'line_rejected',reason:'email'});
  });
  it('stores the line as pending with month, language, country and catalogue city only; no IP',async()=>{
    const response=await pledge({lang:'tr',country:'TR',city:'istanbul-tr',line:'Bu dakikada denizi düşündüm.'});
    expect(response.status).toBe(200);
    expect((await response.json()).line).toBe('pending');
    const rows=store.raw.prepare('SELECT * FROM glow_lines').all();
    expect(rows).toEqual([{id:1,month:'2026-12',text:'Bu dakikada denizi düşündüm.',lang:'tr',country:'TR',city:'istanbul-tr',status:'pending'}]);
    expect(JSON.stringify(store.raw.prepare('SELECT * FROM pledge_rate').all())).not.toContain('10.9.0');
  });
  it('a rejected line answers 400 line_rejected + reason and counts nothing',async()=>{
    const response=await pledge({line:'my name is Ana'});
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({error:'line_rejected',reason:'name'});
    expect(store.raw.prepare('SELECT COUNT(*) AS n FROM glow_lines').get()).toEqual({n:0});
    expect(store.raw.prepare("SELECT COUNT(*) AS n FROM pledge_counts WHERE dimension = 'total'").get()).toEqual({n:0});
  });
  it('limits stored lines per network per day; the pledge still counts',async()=>{
    for(let i=0;i<7;i+=1) {
      const body=await (await pledge({line:`line ${i}`},'10.9.9.9')).json();
      expect(body.ok).toBe(true);
      expect(body.line).toBe(i<5?'pending':'rate_limited');
    }
    expect(store.raw.prepare('SELECT COUNT(*) AS n FROM glow_lines').get()).toEqual({n:5});
    expect(store.raw.prepare("SELECT count FROM pledge_counts WHERE dimension = 'total'").get()).toEqual({count:7});
  });
  it('a worker before migration 0016 still counts the pledge (line not saved, month not counted)',async()=>{
    store=sqliteD1(BASE);
    env={...env,PLEDGES_DB:store.db};
    const body=await (await pledge({country:'TR',line:'denizi'})).json();
    expect(body.ok).toBe(true);
    expect(body.line).toBe('not_saved');
    expect(store.raw.prepare("SELECT count FROM pledge_counts WHERE dimension = 'total'").get()).toEqual({count:1});
  });
});

describe('monthly lights',()=>{
  it('the migration counts every earlier pledge as 2026-12 and is idempotent',()=>{
    const raw=new DatabaseSync(':memory:');
    for(const file of BASE)raw.exec(readFileSync(new URL(`../d1/pledges/${file}`,import.meta.url),'utf8'));
    raw.exec("INSERT INTO pledge_counts VALUES ('country','TR',4),('country','DE',1),('country','none',9),('total','all',14); INSERT INTO pledge_city VALUES ('istanbul-tr',3)");
    const migration=readFileSync(new URL('../d1/pledges/0016_world_glows.sql',import.meta.url),'utf8');
    raw.exec(migration);
    raw.exec("UPDATE pledge_counts_month SET count = count + 2 WHERE bucket = 'TR'");
    raw.exec(migration);
    expect(raw.prepare('SELECT * FROM pledge_counts_month ORDER BY dimension, bucket').all()).toEqual([
      {month:'2026-12',dimension:'city',bucket:'istanbul-tr',count:3},
      {month:'2026-12',dimension:'country',bucket:'DE',count:1},
      {month:'2026-12',dimension:'country',bucket:'TR',count:6},
    ]);
  });
  it('counts country and city per UTC month; GET /api/glows shows only >= 3 per month, no numbers',async()=>{
    for(let i=0;i<GLOW_MONTH_MIN;i+=1)await pledge({country:'TR',city:'istanbul-tr'});
    await pledge({country:'DE'});
    await pledge({country:'none'});
    clock=new Date('2027-01-21T15:00:00Z');
    for(let i=0;i<GLOW_MONTH_MIN;i+=1)await pledge({country:'DE'});
    const response=await glows();
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=60, s-maxage=300');
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(response.headers.get('Set-Cookie')).toBeNull();
    expect(await response.json()).toEqual({months:[
      {month:'2026-12',glow:['TR'],cities:['istanbul-tr'],lines:[]},
      {month:'2027-01',glow:['DE'],cities:[],lines:[]},
    ]});
  });
  it('serves approved lines only, newest first, with country / city and never a name or id',async()=>{
    await pledge({country:'TR',city:'istanbul-tr',line:'first'});
    await pledge({country:'BR',line:'second'});
    await pledge({line:'third'});
    store.raw.exec("UPDATE glow_lines SET status = 'approved' WHERE text IN ('first','second')");
    const {months}=await (await glows()).json();
    expect(months).toEqual([{month:'2026-12',glow:[],cities:[],lines:[{text:'second',country:'BR',city:null},{text:'first',country:'TR',city:'istanbul-tr'}]}]);
    expect(await readGlows(store.db)).toEqual(months);
  });
  it('only GET / HEAD / OPTIONS',async()=>{
    expect((await glows({method:'POST'})).status).toBe(405);
    expect((await glows({method:'OPTIONS'})).status).toBe(204);
  });
});

describe('admin',()=>{
  it('answers 404 without the right key and lists nothing',async()=>{
    await pledge({line:'pending one'});
    for(const key of [null,'wrong',`${ADMIN}x`]) {
      const response=await admin('',{},key);
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain('pending one');
    }
    env={...env,ADMIN_KEY:'short'};
    expect((await admin('',{},'short')).status).toBe(404);
  });
  it('lists pending, exports JSON, approves, rejects, deletes',async()=>{
    await pledge({lang:'de',country:'DE',line:'Schnee'});
    await pledge({lang:'fr',line:'la lune'});
    const list=await admin();
    expect(list.headers.get('Cache-Control')).toBe('no-store');
    const {lines}=await list.json();
    expect(lines.map((line:{text:string})=>line.text)).toEqual(['la lune','Schnee']);
    expect(lines[1]).toEqual({id:1,month:'2026-12',text:'Schnee',lang:'de',country:'DE',city:null,status:'pending'});
    const exported=await admin('?status=pending&download=1');
    expect(exported.headers.get('Content-Disposition')).toBe('attachment; filename="lines-pending.json"');
    expect(await (await admin('?id=1&status=approved',{method:'PATCH'})).json()).toEqual({updated:1});
    expect(await (await admin('?id=2&status=rejected',{method:'PATCH'})).json()).toEqual({updated:1});
    expect((await (await admin()).json()).lines).toEqual([]);
    expect((await (await admin('?status=approved&month=2026-12')).json()).lines.map((line:{id:number})=>line.id)).toEqual([1]);
    expect((await admin('?id=1&status=published',{method:'PATCH'})).status).toBe(400);
    expect((await admin('?status=nope')).status).toBe(400);
    expect((await admin('?month=2026-13')).status).toBe(400);
    expect(await (await admin('?id=2',{method:'DELETE'})).json()).toEqual({deleted:1});
    expect((await (await admin('?status=all')).json()).lines.length).toBe(1);
  });
  it('the /admin/lines page holds a key field only: no data, no key, strict CSP, no-store, noindex',async()=>{
    await pledge({line:'pending two'});
    const page=await handleGlowsApi(new Request('https://w.example/admin/lines'),env) as Response;
    const html=await page.text();
    expect(page.status).toBe(200);
    expect(html).toContain('type="password"');
    expect(html).not.toContain('pending two');
    expect(html).not.toContain(ADMIN);
    expect(page.headers.get('Cache-Control')).toBe('no-store');
    expect(page.headers.get('X-Robots-Tag')).toContain('noindex');
    expect(page.headers.get('Content-Security-Policy')).toContain("script-src 'self'");
    const script=await (await handleGlowsApi(new Request('https://w.example/admin/lines.js'),env) as Response).text();
    expect(script).toContain('X-Admin-Key');
    expect(script).not.toMatch(/localStorage|sessionStorage|document\.cookie|[?&]key=/);
    expect(await handleGlowsApi(new Request('https://w.example/admin'),env)).toBeNull();
  });
});
