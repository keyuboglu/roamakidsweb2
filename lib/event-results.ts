/**
 * The real result of every finished World's Minute Day (Kerem 23 Dec 2026, migration 0017).
 *
 * The daily cron writes one row per month after the last 6 PM on Earth (closeFinishedMonths) and never changes it again, so
 * the archive stays the same when mailing lists are emptied later. Counts only: no email, name, address or link.
 * The numbers are of different kinds and are never added together:
 *   pledges        people who pressed "We're in" on the site before the end of the day (an intention, not attendance)
 *   prereg         reminder sign-ups
 *   hosts          organisations that registered to host, by review status
 *   taps           calendar, WhatsApp and card taps
 *   participation  always null: the site has no way to count who really took part. Reports from hosts are kept elsewhere.
 * A month nobody touched has no row: that means "no data", not zero. December 2026 did not take place and is never archived.
 *
 * GET /api/results -> {results:[{month, closed, pledges:{total, countryCount, countries, cities, glow}}]}, newest first; the
 *   same public rules as /api/pledges/map (CORS *, 5 min cache).
 * GET /api/admin/results[?month=YYYY-MM] (X-Admin-Key, else 404) -> the full archive, or one month as it stands now.
 */
import {PUBLIC_READ,json,readMonthMap,type D1Like,type PledgeMap} from './pledges';
import {adminAllowed,type HostEnv} from './hosts';
import {LEGACY_MONTH,monthClosesAt} from './minute-month';

export const RESULTS_PATH='/api/results';
export const RESULTS_ADMIN_PATH='/api/admin/results';
const MONTH=/^20\d\d-(0[1-9]|1[0-2])$/;

export interface EventResult {
  pledges:PledgeMap;pledgeLangs:Record<string,number>;pledgeSources:Record<string,number>;pledgeCountries:Record<string,number>;
  prereg:{total:number;role:Record<string,number>;country:Record<string,number>};
  hosts:Record<string,number>;taps:Record<string,number>;participation:null;
}

type Bucket={bucket:string;count:number};
const record=(rows:Bucket[])=>Object.fromEntries(rows.map((row)=>[row.bucket,Number(row.count)]));

export async function readEventResult(db:D1Like,month:string):Promise<EventResult> {
  const code=`%-${month}`;
  const rows=async(sql:string,value:string)=>record((await db.prepare(sql).bind(value).all<Bucket>()).results);
  const pledged=(dimension:string)=>rows(`SELECT bucket, count FROM event_pledge_counts WHERE month = ? AND dimension = '${dimension}' ORDER BY bucket`,month);
  const signed=(column:'role'|'country')=>rows(`SELECT ${column} AS bucket, COUNT(*) AS count FROM prereg WHERE event LIKE ? GROUP BY ${column} ORDER BY ${column}`,code);
  const role=await signed('role');
  return {
    pledges:await readMonthMap(db,month),pledgeLangs:await pledged('lang'),pledgeSources:await pledged('src'),pledgeCountries:await pledged('country'),
    prereg:{total:Object.values(role).reduce((sum,n)=>sum+n,0),role,country:await signed('country')},
    hosts:await rows('SELECT status AS bucket, COUNT(*) AS count FROM hosts WHERE event LIKE ? GROUP BY status ORDER BY status',code),
    taps:await rows('SELECT kind AS bucket, SUM(count) AS count FROM taps WHERE event LIKE ? GROUP BY kind ORDER BY kind',code),
    participation:null,
  };
}

/** Writes the result of every finished month that has any data and no row yet. Returns the months written. */
export async function closeFinishedMonths(db:D1Like,now:Date):Promise<string[]> {
  const {results}=await db.prepare(`SELECT DISTINCT month FROM (
      SELECT month FROM event_pledge_counts
      UNION SELECT substr(event, -7) FROM prereg
      UNION SELECT substr(event, -7) FROM hosts WHERE event IS NOT NULL
      UNION SELECT substr(event, -7) FROM taps
    ) WHERE month NOT IN (SELECT month FROM event_results) ORDER BY month`).all<{month:string}>();
  const written:string[]=[];
  for(const {month} of results) {
    if(!MONTH.test(month)||month===LEGACY_MONTH||now.getTime()<monthClosesAt(month))continue;
    await db.prepare('INSERT INTO event_results (month, closed, data) VALUES (?, ?, ?) ON CONFLICT(month) DO NOTHING')
      .bind(month,now.toISOString().slice(0,10),JSON.stringify(await readEventResult(db,month))).run();
    written.push(month);
  }
  return written;
}

/** Handles /api/results and /api/admin/results. Returns null for every other path. */
export async function handleResultsApi(request:Request,env:HostEnv):Promise<Response|null> {
  const url=new URL(request.url);
  const path=url.pathname.replace(/\/+$/,'');
  if(path!==RESULTS_PATH&&path!==RESULTS_ADMIN_PATH)return null;
  const admin=path===RESULTS_ADMIN_PATH;
  const headers:Record<string,string>=admin?{'Cache-Control':'no-store'}:{...PUBLIC_READ,'Cache-Control':'no-store'};
  if(admin&&!await adminAllowed(request,env.ADMIN_KEY))return json({error:'not_found'},404,headers);
  if(!admin&&request.method==='OPTIONS')return new Response(null,{status:204,headers:{...PUBLIC_READ,'Access-Control-Max-Age':'86400'}});
  if(request.method!=='GET'&&request.method!=='HEAD')return json({error:'method_not_allowed'},405,{...headers,Allow:'GET'});
  const db=env.PLEDGES_DB;
  if(!db)return json({error:'unavailable'},503,headers);
  try {
    const month=admin?url.searchParams.get('month'):null;
    if(month!==null) {
      if(!MONTH.test(month)||month===LEGACY_MONTH)return json({error:'invalid_month'},400,headers);
      return json({month,closed:null,...await readEventResult(db,month)},200,headers);
    }
    const {results}=await db.prepare('SELECT month, closed, data FROM event_results ORDER BY month DESC').all<{month:string;closed:string;data:string}>();
    const all=results.map((row)=>({month:row.month,closed:row.closed,...JSON.parse(row.data) as EventResult}));
    if(admin)return json({results:all},200,headers);
    return json({results:all.map(({month:key,closed,pledges})=>({month:key,closed,pledges}))},200,{...PUBLIC_READ,'Cache-Control':'public, max-age=300'});
  } catch(error) {
    console.error('Event results unavailable:',error instanceof Error?error.message:'unknown');
    return json({error:'unavailable'},503,headers);
  }
}
