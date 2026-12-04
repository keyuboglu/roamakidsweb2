import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {INVITE_SOURCE,handlePledgeApi,inviteCode,normalizeSource,parseInviteCodes,parsePledgeBody,readBreakdown,readInviteJoins,recordPledge,type D1Like,type D1StatementLike,type PledgeEnv} from '@/lib/pledges';

// "Invite 3 families" nomination chain (Kerem brief 5 Dec 2026): inv- codes, invite_joins (0015), GET /api/invites.
function sqliteD1(files=['0001_init.sql','0003_daily.sql','0009_pledge_utm.sql','0014_pledge_city.sql','0015_invite_joins.sql']):{db:D1Like;raw:DatabaseSync} {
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
const now=()=>new Date('2026-12-05T10:00:00Z');
const fetcher=(async()=>new Response(JSON.stringify({success:true,hostname:'example.com'}))) as typeof fetch;
const A='inv-abcdefghij',B='inv-klmnopqrst',C='inv-uvwxyz2345';
let store:ReturnType<typeof sqliteD1>;
let env:PledgeEnv;
let ip=0;
const pledge=(body:Record<string,unknown>)=>handlePledgeApi(new Request('https://w.example/api/pledge',{method:'POST',body:JSON.stringify({token:'t',lang:'en',...body}),
  headers:{'Content-Type':'application/json','CF-Connecting-IP':`10.7.0.${ip++}`,Origin:ORIGIN}}),env,{now,fetcher}) as Promise<Response>;
const invites=(query:string,init?:RequestInit,e=env)=>handlePledgeApi(new Request(`https://w.example/api/invites${query}`,init),e) as Promise<Response>;

beforeEach(()=>{
  store=sqliteD1();
  env={PLEDGES_DB:store.db,PLEDGE_HASH_SECRET:SECRET,TURNSTILE_SECRET_KEY:'1x0000000000000000000000000000000AA',PLEDGE_ALLOWED_ORIGINS:ORIGIN};
});

describe('invite code validation',()=>{
  it('accepts inv- + 10 base32 characters (lower-cased) only',()=>{
    expect(inviteCode(A)).toBe(A);
    expect(inviteCode(' INV-ABCDEFGHIJ ')).toBe(A);
    for(const bad of ['inv-abcdefghi','inv-abcdefghijk','inv-abcdefgh18','inv-abcdefgh0a','inv_abcdefghij','abcdefghij','inv-',
      'inv-abcdefghi!','',null,undefined,42,{code:A},['inv-abcdefghij']])expect(inviteCode(bad)).toBeNull();
  });
  it('counts every invite code in ONE src bucket "invite"; other sources are unchanged',()=>{
    expect(INVITE_SOURCE).toBe('invite');
    expect(normalizeSource(A)).toBe('invite');
    expect(normalizeSource('INV-KLMNOPQRST')).toBe('invite');
    expect(normalizeSource('inv-abc')).toBe('other');
    expect(normalizeSource('chain')).toBe('chain');
    expect(normalizeSource('lead-istanbul')).toBe('lead-istanbul');
    expect(normalizeSource(undefined)).toBe('direct');
  });
  it('parsePledgeBody keeps the code apart from src',()=>{
    const parsed=parsePledgeBody({token:'t',lang:'tr',src:A});
    expect(parsed.ok&&parsed.value.src).toBe('invite');
    expect(parsed.ok&&parsed.value.invite).toBe(A);
    const plain=parsePledgeBody({token:'t',lang:'tr',src:'chain'});
    expect(plain.ok&&plain.value.invite).toBeUndefined();
  });
  it('parseInviteCodes: 1-3 valid codes, anything else null',()=>{
    expect(parseInviteCodes(A)).toEqual([A]);
    expect(parseInviteCodes(`${A},${B},${C}`)).toEqual([A,B,C]);
    for(const bad of [null,'',`${A},${B},${C},inv-aaaaaaaaaa`,`${A},nope`,`${A},`,'x'.repeat(201)])expect(parseInviteCodes(bad)).toBeNull();
  });
});

describe('recording a join',()=>{
  it('upserts +1 per code outside the main batch, src bucket "invite", no code in pledge_counts',async ()=>{
    expect((await pledge({src:A})).status).toBe(200);
    expect((await pledge({src:A.toUpperCase()})).status).toBe(200);
    expect((await pledge({src:B})).status).toBe(200);
    expect(store.raw.prepare('SELECT code, count FROM invite_joins ORDER BY code').all()).toEqual([{code:A,count:2},{code:B,count:1}]);
    const breakdown=await readBreakdown(store.db);
    expect(breakdown.src).toEqual({invite:3});
    expect(breakdown.total.all).toBe(3);
    const everything=JSON.stringify(store.raw.prepare("SELECT * FROM pledge_counts").all())+JSON.stringify(store.raw.prepare('SELECT * FROM pledge_daily').all());
    expect(everything).not.toMatch(/inv-/);
  });
  it('stores only the code and a count (no IP, no time, no pledge link)',()=>{
    const columns=(store.raw.prepare('PRAGMA table_info(invite_joins)').all() as Array<{name:string}>).map((row)=>row.name);
    expect(columns).toEqual(['code','count']);
  });
  it('a pledge without an invite code writes nothing to invite_joins',async ()=>{
    await pledge({src:'chain'});
    await pledge({});
    expect(store.raw.prepare('SELECT COUNT(*) AS n FROM invite_joins').get()).toEqual({n:0});
  });
  it('before migration 0015 the pledge still counts (join silently skipped)',async ()=>{
    store=sqliteD1(['0001_init.sql','0003_daily.sql','0009_pledge_utm.sql','0014_pledge_city.sql']);
    env={...env,PLEDGES_DB:store.db};
    const error=vi.spyOn(console,'error').mockImplementation(()=>{});
    expect((await pledge({src:A})).status).toBe(200);
    expect(JSON.stringify(error.mock.calls)).not.toMatch(/inv-/);
    error.mockRestore();
    expect((await readBreakdown(store.db)).src).toEqual({invite:1});
  });
  it('recordPledge ignores an invalid invite value',async ()=>{
    await recordPledge(store.db,{country:'none',lang:'en',src:'invite',invite:'inv-bad'},now());
    expect(store.raw.prepare('SELECT COUNT(*) AS n FROM invite_joins').get()).toEqual({n:0});
  });
});

describe('GET /api/invites',()=>{
  it('returns booleans only, in order; unknown codes are false; never a count',async ()=>{
    await pledge({src:A});await pledge({src:A});await pledge({src:C});
    const response=await invites(`?codes=${A},${B},${C}`);
    expect(response.status).toBe(200);
    const body=await response.json();
    expect(body).toEqual({joined:[true,false,true]});
    expect(Object.keys(body)).toEqual(['joined']);
    expect(body.joined.every((value:unknown)=>typeof value==='boolean')).toBe(true);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(response.headers.get('Set-Cookie')).toBeNull();
    expect(await (await invites(`?codes=${B}`)).json()).toEqual({joined:[false]});
    expect(await (await invites(`?codes=${C},${C}`)).json()).toEqual({joined:[true,true]});
  });
  it('accepts at most 3 codes, each validated',async ()=>{
    for(const query of [`?codes=${A},${B},${C},inv-aaaaaaaaaa`,'?codes=','',`?codes=${A},lead-x`,'?codes=inv-abcdefgh18']) {
      const response=await invites(query);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({error:'invalid_codes'});
    }
  });
  it('does not log the codes; OPTIONS 204; POST 405; missing table = all false',async ()=>{
    const log=vi.spyOn(console,'log').mockImplementation(()=>{});
    const error=vi.spyOn(console,'error').mockImplementation(()=>{});
    expect((await invites(`?codes=${A}`,{method:'OPTIONS'})).status).toBe(204);
    expect((await invites(`?codes=${A}`,{method:'POST'})).status).toBe(405);
    const old=sqliteD1(['0001_init.sql']);
    const response=await invites(`?codes=${A},${B}`,undefined,{...env,PLEDGES_DB:old.db});
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({joined:[false,false]});
    expect(log).not.toHaveBeenCalled();
    expect(JSON.stringify(error.mock.calls)).not.toMatch(/inv-/);
    log.mockRestore();error.mockRestore();
  });
  it('readInviteJoins works directly',async ()=>{
    store.raw.exec(`INSERT INTO invite_joins (code, count) VALUES ('${B}', 1), ('${C}', 0)`);
    expect(await readInviteJoins(store.db,[A,B,C])).toEqual([false,true,false]);
  });
});
