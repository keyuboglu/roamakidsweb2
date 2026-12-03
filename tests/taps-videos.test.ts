// Reminder tap counts + family video submissions (Kerem 3 Dec 2026): lib/taps.ts, lib/videos.ts, migration 0011, route ownership.
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {handleListsUnsubscribe,type ListsEnv} from '@/lib/lists';
import {handlePledgeApi,type D1Like,type D1StatementLike} from '@/lib/pledges';
import {handleHostsApi} from '@/lib/hosts';
import {handleEventsApi} from '@/lib/events-list';
import {handleGrownupsApi} from '@/lib/grownups';
import {handlePreregApi} from '@/lib/prereg';
import {TAPS_RATE_LIMIT_PER_DAY,handleTapsApi,parseTapBody} from '@/lib/taps';
import {VIDEO_HOSTS,handleVideosApi,normalizeVideoName,normalizeVideoUrl,parseVideoBody,purgeVideos,videoEmailHash} from '@/lib/videos';

const BASE=['0001_init.sql','0002_hosts.sql','0003_daily.sql','0004_host_lead_code.sql','0005_grownups.sql','0006_grownups_tr_marketing.sql','0007_lists_send_hold.sql','0008_events_list.sql','0009_pledge_utm.sql','0010_prereg.sql','0012_events_chosen_country.sql'];
const ALL=[...BASE,'0011_taps_videos.sql','0013_taps_card_kinds.sql'];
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

const ORIGIN='https://feature-taps-0312.roama-tech-site.pages.dev';
const ADMIN='test-only-admin-key-0000000000000000000000';
const SECRET='test-only-pledge-hash-secret-000000000000';
let store:ReturnType<typeof sqliteD1>;
let env:ListsEnv;
let ids=0;
const turnstile=vi.fn();
const fetcher=(async(url:string|URL|Request,init?:RequestInit)=>turnstile(String(url),init)) as typeof fetch;
const day=(value:string)=>()=>new Date(value);
const NOW=day('2026-12-03T10:00:00Z');

beforeEach(()=>{
  store=sqliteD1();
  ids=0;
  env={PLEDGES_DB:store.db,PLEDGE_HASH_SECRET:SECRET,TURNSTILE_SECRET_KEY:'1x0000000000000000000000000000000AA',PLEDGE_ALLOWED_ORIGINS:'https://*.roama-tech-site.pages.dev',ADMIN_KEY:ADMIN};
  turnstile.mockReset();
  turnstile.mockImplementation(async()=>new Response(JSON.stringify({success:true})));
});

// ---------- taps ----------
const tap=(body:unknown,{ip='203.0.113.5',now=NOW,origin=ORIGIN,type='application/json'}={})=>handleTapsApi(new Request('https://staging.example/api/taps',{
  method:'POST',body:typeof body==='string'?body:JSON.stringify(body),headers:{'Content-Type':type,Origin:origin,'CF-Connecting-IP':ip},
}),env,{now}) as Promise<Response>;
const tapAdmin=(query='',key=ADMIN,init:RequestInit={})=>handleTapsApi(new Request(`https://staging.example/api/admin/taps${query}`,{...init,headers:{'X-Admin-Key':key}}),env) as Promise<Response>;
const tapRows=()=>store.raw.prepare('SELECT day, event, kind, lang, count FROM taps ORDER BY day, event, kind, lang').all() as Array<Record<string,unknown>>;

describe('parseTapBody',()=>{
  it('accepts event codes (great-signal-2026-12 included), the three kinds and the six languages',()=>{
    expect(parseTapBody({event:'great-signal-2026-12',kind:'cal-google',lang:'tr'})).toEqual({ok:true,value:{event:'great-signal-2026-12',kind:'cal-google',lang:'tr'}});
    for(const kind of ['cal-google','cal-ics','wa-remind'])for(const lang of ['en','tr','es','pt','de','fr'])
      expect(parseTapBody({event:'great-hug-2027-01',kind,lang})).toMatchObject({ok:true});
  });
  it('rejects anything else',()=>{
    expect(parseTapBody({event:'great-hug-2027-01',kind:'cal-ics',lang:'en',ip:'1.2.3.4'})).toEqual({ok:false,error:'unexpected_field'});
    expect(parseTapBody({event:'great-hug-2027-13',kind:'cal-ics',lang:'en'})).toEqual({ok:false,error:'invalid_event'});
    expect(parseTapBody({event:'Great-Signal-2026-12',kind:'cal-ics',lang:'en'})).toEqual({ok:false,error:'invalid_event'});
    expect(parseTapBody({event:'great-signal-2026-12',kind:'card-share',lang:'tr'})).toMatchObject({ok:true});
    expect(parseTapBody({event:'great-signal-2026-12',kind:'card-wa',lang:'en'})).toMatchObject({ok:true});
    expect(parseTapBody({event:'great-hug-2027-01',kind:'sms',lang:'en'})).toEqual({ok:false,error:'invalid_kind'});
    expect(parseTapBody({event:'great-hug-2027-01',kind:'cal-ics',lang:'it'})).toEqual({ok:false,error:'invalid_lang'});
    expect(parseTapBody([])).toEqual({ok:false,error:'invalid_body'});
  });
});

describe('POST /api/taps',()=>{
  it('upserts one aggregate row per (day, event, kind, lang) and answers 204 without a body',async()=>{
    const first=await tap({event:'great-signal-2026-12',kind:'wa-remind',lang:'tr'});
    expect(first.status).toBe(204);
    expect(await first.text()).toBe('');
    expect(first.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    await tap({event:'great-signal-2026-12',kind:'wa-remind',lang:'tr'},{ip:'198.51.100.9'});
    // sendBeacon with a text/plain blob is accepted too (no preflight).
    expect((await tap(JSON.stringify({event:'great-signal-2026-12',kind:'cal-ics',lang:'en'}),{type:'text/plain;charset=UTF-8'})).status).toBe(204);
    await tap({event:'great-signal-2026-12',kind:'wa-remind',lang:'tr'},{now:day('2026-12-04T01:00:00Z')});
    expect(tapRows()).toEqual([
      {day:'2026-12-03',event:'great-signal-2026-12',kind:'cal-ics',lang:'en',count:1},
      {day:'2026-12-03',event:'great-signal-2026-12',kind:'wa-remind',lang:'tr',count:2},
      {day:'2026-12-04',event:'great-signal-2026-12',kind:'wa-remind',lang:'tr',count:1},
    ]);
    // Nothing per person: only the hashed, expiring rate-limit key exists elsewhere.
    const rate=store.raw.prepare('SELECT key FROM pledge_rate').all() as Array<{key:string}>;
    expect(rate.every((row)=>/^[0-9a-f]{64}$/.test(row.key))).toBe(true);
    expect(JSON.stringify(rate)).not.toContain('203.0.113.5');
  });

  it('rate limit: 30 taps per network per day, then 429 and nothing counted; another network still counts',async()=>{
    for(let index=0;index<TAPS_RATE_LIMIT_PER_DAY;index+=1)expect((await tap({event:'great-hug-2027-01',kind:'cal-google',lang:'en'})).status).toBe(204);
    expect((await tap({event:'great-hug-2027-01',kind:'cal-google',lang:'en'})).status).toBe(429);
    expect((await tap({event:'great-hug-2027-01',kind:'cal-google',lang:'en'},{ip:'198.51.100.1'})).status).toBe(204);
    expect(tapRows()).toEqual([{day:'2026-12-03',event:'great-hug-2027-01',kind:'cal-google',lang:'en',count:TAPS_RATE_LIMIT_PER_DAY+1}]);
    // Next day the rate-limit rows of yesterday have expired.
    expect((await tap({event:'great-hug-2027-01',kind:'cal-google',lang:'en'},{now:day('2026-12-04T11:00:00Z')})).status).toBe(204);
  });

  it('refuses other origins, bad bodies, other methods; preflight from an allowed origin is 204',async()=>{
    expect((await tap({event:'great-hug-2027-01',kind:'cal-ics',lang:'en'},{origin:'https://evil.example'})).status).toBe(403);
    expect((await tap('{nope')).status).toBe(400);
    expect((await tap({event:'great-hug-2027-01',kind:'x',lang:'en'})).status).toBe(400);
    expect((await handleTapsApi(new Request('https://staging.example/api/taps'),env))!.status).toBe(405);
    expect((await handleTapsApi(new Request('https://staging.example/api/taps',{method:'OPTIONS',headers:{Origin:ORIGIN}}),env))!.status).toBe(204);
    expect(tapRows()).toEqual([]);
  });

  it('missing table (0011 not applied) = 503, no rate-limit row spent',async()=>{
    store=sqliteD1(BASE);
    env={...env,PLEDGES_DB:store.db};
    expect((await tap({event:'great-hug-2027-01',kind:'cal-ics',lang:'en'})).status).toBe(503);
    expect(store.raw.prepare('SELECT COUNT(*) AS n FROM pledge_rate').get()).toEqual({n:0});
    expect((await tapAdmin()).status).toBe(503);
  });
});

describe('share card kinds stored (migration 0013)',()=>{
  it('card-share and card-wa are counted',async()=>{
    expect((await tap({event:'great-signal-2026-12',kind:'card-share',lang:'tr'})).status).toBe(204);
    expect((await tap({event:'great-signal-2026-12',kind:'card-wa',lang:'en'})).status).toBe(204);
    expect(tapRows().map((row)=>row.kind).sort()).toEqual(['card-share','card-wa']);
  });
});

describe('admin /api/admin/taps',()=>{
  it('404 without the right key; JSON totals and CSV',async()=>{
    expect((await tapAdmin('',`${ADMIN}x`)).status).toBe(404);
    expect((await handleTapsApi(new Request('https://staging.example/api/admin/taps'),env))!.status).toBe(404);
    await tap({event:'great-signal-2026-12',kind:'cal-ics',lang:'en'});
    await tap({event:'great-signal-2026-12',kind:'wa-remind',lang:'tr'});
    await tap({event:'great-hug-2027-01',kind:'wa-remind',lang:'tr'});
    const body=await (await tapAdmin()).json();
    expect(body.total).toBe(3);
    expect(body.totals).toEqual({event:{'great-signal-2026-12':2,'great-hug-2027-01':1},kind:{'cal-ics':1,'wa-remind':2},lang:{en:1,tr:2}});
    expect((await (await tapAdmin('?event=great-hug-2027-01')).json()).total).toBe(1);
    const csv=await (await tapAdmin('?format=csv')).text();
    expect(csv.split('\n')[0]).toBe('day,event,kind,lang,count');
    expect(csv).toContain('2026-12-03,great-signal-2026-12,wa-remind,tr,1');
    expect((await tapAdmin('?format=xml')).status).toBe(400);
    expect((await tapAdmin('',ADMIN,{method:'DELETE'})).status).toBe(405);
  });
});

// ---------- videos ----------
const validVideo={url:'https://www.instagram.com/reel/abc123/',country:'TR',name:'  @aile\u0007_hesabi \u202E ',email:' Ada@Example.org ',lang:'tr',
  consent_adult:true,consent_no_faces:true,consent_use:true,token:'tok',src:'pledge-thanks',utm_source:'Meta',utm_campaign:'gs-tr'};
const postVideo=(body:unknown,{ip='203.0.113.5',now=NOW,origin=ORIGIN}={})=>handleVideosApi(new Request('https://staging.example/api/videos',{
  method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json',Origin:origin,'CF-Connecting-IP':ip},
}),env,{now,fetcher,id:()=>`v${++ids}`}) as Promise<Response>;
const videoAdmin=(query='',init:RequestInit={},key=ADMIN,now=NOW)=>handleVideosApi(new Request(`https://staging.example/api/admin/videos${query}`,{...init,headers:{'X-Admin-Key':key}}),env,{now}) as Promise<Response>;
const videoRows=()=>store.raw.prepare('SELECT id, url, country, name, email, lang, src, utm_source, utm_campaign, created, status, consent_version FROM videos ORDER BY id').all() as Array<Record<string,unknown>>;

describe('video URL, name and body rules',()=>{
  it('allows https links on the 13 listed hosts only',()=>{
    expect(VIDEO_HOSTS.size).toBe(13);
    for(const host of VIDEO_HOSTS)expect(normalizeVideoUrl(`https://${host}/x`)).toBe(`https://${host}/x`);
    for(const bad of ['http://www.instagram.com/reel/a','https://instagram.com.evil.example/a','https://evil.example/instagram.com','https://music.youtube.com/watch?v=a',
      'https://docs.google.com/a','https://user:pw@www.youtube.com/a','https://www.youtube.com:8443/a','javascript:alert(1)','ftp://youtu.be/a','instagram.com/reel/a',
      `https://youtu.be/${'a'.repeat(500)}`,'',7,null])expect(normalizeVideoUrl(bad)).toBeNull();
    expect(normalizeVideoUrl(' https://YOUTU.BE/abc ')).toBe('https://youtu.be/abc');
  });
  it('name: optional, control and bidi characters stripped, trimmed, <= 60',()=>{
    expect(normalizeVideoName(undefined)).toEqual({ok:true,value:null});
    expect(normalizeVideoName('   ')).toEqual({ok:true,value:null});
    expect(normalizeVideoName('  @aile\u0007_hesabi \u202E ')).toEqual({ok:true,value:'@aile _hesabi'});
    expect(normalizeVideoName('ğ'.repeat(60))).toMatchObject({ok:true});
    expect(normalizeVideoName('a'.repeat(61))).toEqual({ok:false});
    expect(normalizeVideoName(5)).toEqual({ok:false});
  });
  it('parses the contract; every consent must be exactly true',()=>{
    expect(parseVideoBody(validVideo)).toEqual({ok:true,value:{url:'https://www.instagram.com/reel/abc123/',country:'TR',name:'@aile _hesabi',email:'ada@example.org',lang:'tr',
      src:'pledge-thanks',utmSource:'meta',utmCampaign:'gs-tr',token:'tok'}});
    expect(parseVideoBody({...validVideo,country:undefined,name:undefined,src:undefined,utm_source:undefined,utm_campaign:undefined})).toMatchObject({ok:true,value:{country:'none',name:null,src:'direct',utmSource:'none',utmCampaign:'none'}});
    for(const key of ['consent_adult','consent_no_faces','consent_use']) {
      expect(parseVideoBody({...validVideo,[key]:'true'})).toEqual({ok:false,error:'consent_required'});
      expect(parseVideoBody({...validVideo,[key]:undefined})).toEqual({ok:false,error:'consent_required'});
    }
    expect(parseVideoBody({...validVideo,url:'https://vimeo.com/1'})).toEqual({ok:false,error:'invalid_url'});
    expect(parseVideoBody({...validVideo,email:'nope'})).toEqual({ok:false,error:'invalid_email'});
    expect(parseVideoBody({...validVideo,country:'XX'})).toEqual({ok:false,error:'invalid_country'});
    expect(parseVideoBody({...validVideo,lang:'it'})).toEqual({ok:false,error:'invalid_lang'});
    expect(parseVideoBody({...validVideo,name:'x'.repeat(61)})).toEqual({ok:false,error:'invalid_name'});
    expect(parseVideoBody({...validVideo,childName:'x'})).toEqual({ok:false,error:'unexpected_field'});
    expect(parseVideoBody({...validVideo,token:''})).toEqual({ok:false,error:'missing_token'});
    expect(parseVideoBody({...validVideo,src:'tiktok-en'})).toMatchObject({ok:true,value:{src:'other'}});
  });
});

describe('POST /api/videos',()=>{
  it('stores one row with status new and consent version; Türkiye has no send hold; a repeat is stored once',async()=>{
    const response=await postVideo(validVideo);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ok:true});
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    expect((await postVideo(validVideo,{ip:'198.51.100.2'})).status).toBe(200);
    expect(videoRows()).toEqual([{id:'v1',url:'https://www.instagram.com/reel/abc123/',country:'TR',name:'@aile _hesabi',email:'ada@example.org',lang:'tr',src:'pledge-thanks',
      utm_source:'meta',utm_campaign:'gs-tr',created:'2026-12-03',status:'new',consent_version:'2026-12-03b'}]);
    expect(store.raw.prepare('SELECT email_hash FROM videos').get()).toEqual({email_hash:await videoEmailHash(SECRET,'ada@example.org')});
    // Not on any mailing list.
    for(const table of ['grownups','events_list','prereg'])expect(store.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({n:0});
  });

  it('400 consent_required / invalid_url before Turnstile; Turnstile failure 403; bad origin 403',async()=>{
    expect(await (await postVideo({...validVideo,consent_use:false})).json()).toEqual({error:'consent_required'});
    expect(await (await postVideo({...validVideo,url:'https://evil.example/v'})).json()).toEqual({error:'invalid_url'});
    expect(turnstile).not.toHaveBeenCalled();
    turnstile.mockImplementationOnce(async()=>new Response(JSON.stringify({success:false})));
    expect((await postVideo(validVideo)).status).toBe(403);
    expect((await postVideo(validVideo,{origin:'https://evil.example'})).status).toBe(403);
    expect(videoRows()).toEqual([]);
  });

  it('rate limit: 5 per network per day',async()=>{
    for(let index=0;index<5;index+=1)expect((await postVideo({...validVideo,url:`https://youtu.be/v${index}`})).status).toBe(200);
    expect((await postVideo({...validVideo,url:'https://youtu.be/v9'})).status).toBe(429);
    expect(videoRows()).toHaveLength(5);
  });

  it('missing table = 503, nothing spent',async()=>{
    store=sqliteD1(BASE);
    env={...env,PLEDGES_DB:store.db};
    expect((await postVideo(validVideo)).status).toBe(503);
    expect(turnstile).not.toHaveBeenCalled();
    expect(store.raw.prepare('SELECT COUNT(*) AS n FROM pledge_rate').get()).toEqual({n:0});
    expect((await videoAdmin()).status).toBe(503);
  });
});

describe('admin /api/admin/videos',()=>{
  beforeEach(async()=>{
    await postVideo(validVideo);
    await postVideo({...validVideo,url:'https://www.tiktok.com/@x/video/1',email:'other@example.org',country:'CA',name:undefined,lang:'en'});
    await postVideo({...validVideo,url:'https://youtu.be/second'});
  });

  it('public /api/videos/approved lists only selected rows with the website consent: link, name, country; no emails',async()=>{
    const approved=async()=>(await (await handleVideosApi(new Request('https://staging.example/api/videos/approved'),env))!.json()).videos;
    expect(await approved()).toEqual([]);
    expect((await videoAdmin('?id=v1&status=selected',{method:'PATCH'})).status).toBe(200);
    expect((await videoAdmin('?id=v2&status=rejected',{method:'PATCH'})).status).toBe(200);
    const list=await approved();
    expect(list).toHaveLength(1);
    expect(Object.keys(list[0]).sort()).toEqual(['country','name','url']);
    expect(JSON.stringify(list)).not.toContain('@example.org');
    store.raw.prepare("UPDATE videos SET consent_version = '2026-12-03' WHERE id = 'v1'").run();
    expect(await approved()).toEqual([]);
    expect((await handleVideosApi(new Request('https://staging.example/api/videos/approved',{method:'POST'}),env))!.status).toBe(405);
  });

  it('404 without the key; JSON has no emails; CSV has them',async()=>{
    expect((await videoAdmin('',{},'wrong-key-0000000000000000000000000000000')).status).toBe(404);
    expect((await handleVideosApi(new Request('https://staging.example/api/admin/videos'),env))!.status).toBe(404);
    const body=await (await videoAdmin()).json();
    expect(body.total).toBe(3);
    expect(body.status).toEqual({new:3,selected:0,rejected:0,withdrawn:0});
    expect(JSON.stringify(body)).not.toContain('@example.org');
    expect(body.videos.map((video:{id:string})=>video.id).sort()).toEqual(['v1','v2','v3']);
    expect(Object.keys(body.videos[0]).sort()).toEqual(['country','created','id','lang','name','src','status','url','utm_campaign','utm_source']);
    const csv=await (await videoAdmin('?format=csv')).text();
    expect(csv.split('\n')[0]).toBe('id,url,country,name,email,lang,src,utm_source,utm_campaign,created,status,consent_version');
    expect(csv).toContain('other@example.org');
    expect(csv).toContain('2026-12-03');
  });

  it('PATCH sets the status (closed vocabulary); unknown id 404',async()=>{
    expect(await (await videoAdmin('?id=v2&status=selected',{method:'PATCH'})).json()).toEqual({updated:1});
    expect((await videoAdmin('?id=v2&status=published',{method:'PATCH'})).status).toBe(400);
    expect((await videoAdmin('?id=nope&status=rejected',{method:'PATCH'})).status).toBe(404);
    expect((await videoAdmin("?id=v1'--&status=rejected",{method:'PATCH'})).status).toBe(400);
    expect(videoRows().find((row)=>row.id==='v2')?.status).toBe('selected');
  });

  it('DELETE by id or by email (withdrawal)',async()=>{
    expect(await (await videoAdmin('?id=v2',{method:'DELETE'})).json()).toEqual({deleted:1});
    expect(await (await videoAdmin(`?email=${encodeURIComponent(' ADA@example.org')}`,{method:'DELETE'})).json()).toEqual({deleted:2});
    expect(videoRows()).toEqual([]);
    expect((await videoAdmin('?email=nope',{method:'DELETE'})).status).toBe(400);
    expect((await videoAdmin('',{method:'POST'})).status).toBe(405);
  });

  it('purge: everything deleted from 1 Jan 2028 (request and cron)',async()=>{
    await purgeVideos(store.db,new Date('2027-12-31T23:59:59Z'));
    expect(videoRows()).toHaveLength(3);
    expect((await (await videoAdmin('',{},ADMIN,day('2028-01-01T00:00:00Z'))).json()).total).toBe(0);
    expect((await postVideo(validVideo,{now:day('2028-01-02T00:00:00Z')})).status).toBe(200);
    expect(videoRows()).toEqual([]);
  });
});

// /api/events stays the Signal Quest analytics route (Next.js); taps and videos claim only their four paths.
describe('route ownership',()=>{
  it('taps/videos never claim other routes, and no other handler claims theirs',async()=>{
    for(const path of ['/api/events','/api/admin/events','/api/lists/events','/api/prereg','/api/taps/x','/api/videos/x','/api/admin/taps/x','/api/admin/videos/x']) {
      for(const method of ['GET','POST','OPTIONS']) {
        const request=()=>new Request(`https://signalquest.roama.tech${path}`,{method,headers:{'Content-Type':'application/json'},body:method==='POST'?'{}':undefined});
        expect(await handleTapsApi(request(),env)).toBeNull();
        expect(await handleVideosApi(request(),env)).toBeNull();
      }
    }
    for(const path of ['/api/taps','/api/admin/taps','/api/videos','/api/admin/videos']) {
      const request=()=>new Request(`https://signalquest.roama.tech${path}`);
      expect(await handlePledgeApi(request(),env)).toBeNull();
      expect(await handleHostsApi(request(),env)).toBeNull();
      expect(await handleEventsApi(request(),env)).toBeNull();
      expect(await handleGrownupsApi(request(),env)).toBeNull();
      expect(await handleListsUnsubscribe(request(),env)).toBeNull();
      expect(await handlePreregApi(request(),env)).toBeNull();
    }
    const worker=readFileSync(new URL('../cloudflare-worker.mjs',import.meta.url),'utf8');
    const order=['handlePreregApi(request','handleTapsApi(request','handleVideosApi(request','worker.fetch(request'].map((needle)=>worker.indexOf(needle));
    expect(order.every((index)=>index>0)).toBe(true);
    expect([...order].sort((a,b)=>a-b)).toEqual(order);
    expect(worker).toContain('purgeVideos(env.PLEDGES_DB');
  });
});
