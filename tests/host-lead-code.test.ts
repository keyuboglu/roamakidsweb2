// Great Signal host kit (1 Dec 2026): personal invite code per host registration (lib/hosts.ts makeLeadCode,
// migration 0004) and the generic poster QR source `host` (lib/pledges.ts PLEDGE_SOURCES).
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {LEAD_CODE_MAX,LEAD_CODE_PATTERN,handleHostsApi,leadSlug,makeLeadCode,parseHostBody,randomLeadSuffix,type HostEnv} from '@/lib/hosts';
import {SOURCE_PATTERN_MAX,handlePledgeApi,normalizeSource,readBreakdown,type D1Like,type D1StatementLike} from '@/lib/pledges';

const MIGRATIONS=['0001_init.sql','0002_hosts.sql','0003_daily.sql','0004_host_lead_code.sql','0009_pledge_utm.sql','0010_prereg.sql','0016_invited_by_ambassadors.sql'];
const migration=(file:string)=>readFileSync(new URL(`../d1/pledges/${file}`,import.meta.url),'utf8');
function sqliteD1(files=MIGRATIONS):{db:D1Like;raw:DatabaseSync} {
  const raw=new DatabaseSync(':memory:');
  for(const file of files)raw.exec(migration(file));
  const statement=(sql:string,values:unknown[]=[]):D1StatementLike=>({
    bind:(...next:unknown[])=>statement(sql,next),
    first:async<T>()=>(raw.prepare(sql).get(...values as never[]) as T)??null,
    all:async<T>()=>({results:raw.prepare(sql).all(...values as never[]) as T[]}),
    run:async()=>raw.prepare(sql).run(...values as never[]),
  });
  return {raw,db:{prepare:(sql)=>statement(sql),batch:async(list)=>{const out=[];for(const item of list)out.push(await item.run());return out;}}};
}

const ORIGIN='https://roama-tech-site-staging-host.keremeyubogluu.workers.dev';
const ADMIN='test-only-admin-key-0000000000000000000000';
let store:ReturnType<typeof sqliteD1>;
let env:HostEnv;
let ids=0;
const turnstile=vi.fn();
const fetcher=(async(url:string|URL|Request,init?:RequestInit)=>turnstile(String(url),init)) as typeof fetch;
const now=()=>new Date('2026-12-02T10:00:00Z');
// Host kit page form: name, city, country, email only (no type, no website).
const kitForm={name:'Rock Club',city:'Samsun',country:'TR',email:'secret.person@mailbox.example',lang:'tr',token:'tok'};
let ip=0;
const register=(body:unknown,leadSuffix?:()=>string)=>handleHostsApi(new Request('https://staging.example/api/hosts',{
  method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json',Origin:ORIGIN,'CF-Connecting-IP':`10.1.${Math.floor(++ip/250)}.${ip%250}`},
}),env,{now,fetcher,id:()=>`h${++ids}`,...(leadSuffix?{leadSuffix}:{})}) as Promise<Response>;

beforeEach(()=>{
  store=sqliteD1();
  ids=0;
  env={PLEDGES_DB:store.db,PLEDGE_HASH_SECRET:'test-only-pledge-hash-secret-000000000000',TURNSTILE_SECRET_KEY:'1x0000000000000000000000000000000AA',
    PLEDGE_ALLOWED_ORIGINS:'https://roama-tech-site-staging-host.keremeyubogluu.workers.dev',ADMIN_KEY:ADMIN};
  turnstile.mockReset();
  turnstile.mockImplementation(async()=>new Response(JSON.stringify({success:true})));
});

describe('lead code format',()=>{
  it('is lead-<ascii slug ≤ 16>-<4 base32>, matches the pledge src rule and is ≤ 30 characters',()=>{
    const names=['Rock Club','İstanbul Çocuk Kütüphanesi','Bibliothèque municipale de Saint-Étienne-du-Rouvray','Ørsted Skole',
      'Straße der Kinder e.V.','Escola Municipal São João','東京こども図書館','🌟🌟🌟','  --  ','<b>x</b>','A'.repeat(80),'ılık ışık'];
    for(const name of names) {
      const code=makeLeadCode(name);
      expect(code).toMatch(LEAD_CODE_PATTERN);
      expect(code).toMatch(/^lead-[a-z0-9]+(?:-[a-z0-9]+)*-[a-z2-7]{4}$/);
      expect(code.length).toBeLessThanOrEqual(LEAD_CODE_MAX);
      expect(code.length).toBeLessThanOrEqual(SOURCE_PATTERN_MAX);
      // The pledge endpoint keeps it as its own src bucket (not "other").
      expect(normalizeSource(code)).toBe(code);
    }
    expect(leadSlug('İstanbul Çocuk Kütüphanesi')).toBe('istanbul-cocuk-k');
    expect(leadSlug('ılık ışık')).toBe('ilik-isik');
    expect(leadSlug('Straße der Kinder')).toBe('strasse-der-kind');
    expect(leadSlug('東京こども図書館')).toBe('host');
    expect(leadSlug('A'.repeat(80))).toHaveLength(16);
    expect(makeLeadCode('Rock Club','ab2c')).toBe('lead-rock-club-ab2c');
    expect(()=>makeLeadCode('Rock Club','AB01')).toThrow();
    for(let index=0;index<200;index+=1)expect(randomLeadSuffix()).toMatch(/^[a-z2-7]{4}$/);
  });

  it('is never derived from the email (makeLeadCode has no email input; same name, different emails → same slug)',async()=>{
    expect(makeLeadCode.length).toBe(1);
    const first=await (await register(kitForm)).json();
    const second=await (await register({...kitForm,email:'another.one@elsewhere.example'})).json();
    for(const code of [first.leadCode,second.leadCode]) {
      expect(code).toMatch(/^lead-rock-club-[a-z2-7]{4}$/);
      for(const part of ['secret','person','mailbox','another','elsewhere','@'])expect(code).not.toContain(part);
    }
    // An organisation named like an email address still yields only name characters, no "@".
    expect(makeLeadCode('info@school.example')).toMatch(/^lead-info-school-exam-[a-z2-7]{4}$/);
  });
});

describe('host registration returns and stores the code',()=>{
  it('accepts the 4-field host kit form (type stored as "other"), returns leadCode and stores it with the row',async()=>{
    const response=await register(kitForm);
    expect(response.status).toBe(200);
    const body=await response.json();
    expect(Object.keys(body).sort()).toEqual(['leadCode','ok','status']);
    expect(body).toMatchObject({ok:true,status:'pending'});
    const row=store.raw.prepare('SELECT type, website, lead_code, status FROM hosts').get();
    expect(row).toEqual({type:'other',website:null,lead_code:body.leadCode,status:'pending'});
    const admin=await (await handleHostsApi(new Request('https://staging.example/api/admin/hosts?status=pending',{headers:{'X-Admin-Key':ADMIN}}),env,{now}) as Response).json();
    expect(admin.hosts[0].leadCode).toBe(body.leadCode);
    // Public list: still nothing before 10 approvals, and never the code.
    const list=await (await handleHostsApi(new Request('https://staging.example/api/hosts'),env,{now}) as Response).json();
    expect(list).toEqual({total:null,hosts:[]});
  });

  it('still validates an explicit type and keeps the full /great-signal form working',async()=>{
    expect(parseHostBody({...kitForm,type:'church'})).toEqual({ok:false,error:'invalid_type'});
    expect(parseHostBody({...kitForm,type:''})).toMatchObject({ok:true,value:{type:'other'}});
    const full=await register({...kitForm,type:'library',website:'https://lib.example/'});
    expect(full.status).toBe(200);
    expect((await full.json()).leadCode).toMatch(LEAD_CODE_PATTERN);
  });

  it('is unique: 300 registrations with one name give 300 codes, and a collision draws a new suffix',async()=>{
    const codes=new Set<string>();
    for(let index=0;index<300;index+=1)codes.add((await (await register(kitForm)).json()).leadCode);
    expect(codes.size).toBe(300);
    const forced=['zzzz','zzzz','zzz2'];
    const a=await (await register({...kitForm,name:'Twin Library'},()=>forced.shift() as string)).json();
    const b=await (await register({...kitForm,name:'Twin Library'},()=>forced.shift() as string)).json();
    expect(a.leadCode).toBe('lead-twin-library-zzzz');
    expect(b.leadCode).toBe('lead-twin-library-zzz2');
    expect(store.raw.prepare("SELECT COUNT(*) AS n FROM hosts WHERE name = 'Twin Library'").get()).toEqual({n:2});
  });

  it('gives up with 503 (nothing stored) if every attempt collides',async()=>{
    await register({...kitForm,name:'Same'},()=>'aaaa');
    const response=await register({...kitForm,name:'Same'},()=>'aaaa');
    expect(response.status).toBe(503);
    expect(store.raw.prepare("SELECT COUNT(*) AS n FROM hosts WHERE name = 'Same'").get()).toEqual({n:1});
  });
});

describe('pledge sources for the host kit',()=>{
  it('counts src=host (generic poster QR) and src=lead-<code> (personal poster QR) as their own buckets',async()=>{
    const code=(await (await register(kitForm)).json()).leadCode as string;
    turnstile.mockImplementation(async()=>new Response(JSON.stringify({success:true,hostname:'example.com'})));
    const pledge=(src:string,addr:string)=>handlePledgeApi(new Request('https://staging.example/api/pledge',{
      method:'POST',body:JSON.stringify({token:'t',lang:'tr',country:'TR',src}),headers:{'Content-Type':'application/json',Origin:ORIGIN,'CF-Connecting-IP':addr},
    }),env,{now,fetcher}) as Promise<Response>;
    expect((await pledge('host','198.51.100.1')).status).toBe(200);
    expect((await pledge('HOST','198.51.100.2')).status).toBe(200);
    expect((await pledge(code,'198.51.100.3')).status).toBe(200);
    const breakdown=await readBreakdown(store.db);
    expect(breakdown.src).toEqual({host:2,[code]:1});
    expect(breakdown.total).toEqual({all:3});
  });
});

describe('migration 0004',()=>{
  it('adds lead_code to an existing hosts table (old rows keep NULL) with a unique index',()=>{
    const old=sqliteD1(MIGRATIONS.slice(0,3));
    old.raw.exec("INSERT INTO hosts (id, name, type, city, country, lang, created_day) VALUES ('old1','A','club','X','TR','tr','2026-12-01'),('old2','B','club','Y','TR','tr','2026-12-01')");
    old.raw.exec(migration('0004_host_lead_code.sql'));
    expect(old.raw.prepare('SELECT id, lead_code FROM hosts ORDER BY id').all()).toEqual([{id:'old1',lead_code:null},{id:'old2',lead_code:null}]);
    const index=old.raw.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='hosts_lead_code'").get() as {sql:string};
    expect(index.sql).toMatch(/UNIQUE INDEX/);
    old.raw.exec("UPDATE hosts SET lead_code = 'lead-a-aaaa' WHERE id = 'old1'");
    expect(()=>old.raw.exec("UPDATE hosts SET lead_code = 'lead-a-aaaa' WHERE id = 'old2'")).toThrow(/UNIQUE/);
    const columns=old.raw.prepare('PRAGMA table_info(hosts)').all().map((row)=>(row as {name:string}).name);
    expect(columns).toContain('lead_code');
    expect(columns).not.toContain('email');
  });
});
