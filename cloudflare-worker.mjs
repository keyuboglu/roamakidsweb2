import worker from './.open-next/worker.js';
import pg from 'pg';
import {handlePledgeApi} from './lib/pledges.ts';
import {closeFinishedMonths,handleResultsApi} from './lib/event-results.ts';
import {handleHostsApi,purgeHostEmails} from './lib/hosts.ts';
import {handleGrownupsApi,purgeGrownups} from './lib/grownups.ts';
import {handleEventsApi,purgeEventsList} from './lib/events-list.ts';
import {handleListsUnsubscribe} from './lib/lists.ts';
import {handlePreregApi,purgePrereg} from './lib/prereg.ts';
import {handleAmbassadorsApi,purgeAmbassadors} from './lib/ambassadors.ts';
import {handleTapsApi} from './lib/taps.ts';
import {handleVideosApi,purgeVideos} from './lib/videos.ts';
import {handleLegacyRedirect} from './lib/legacy-redirects.ts';
import {ANONYMIZE_LEGACY_ANALYTICS_SQL,EXPIRE_ANONYMOUS_TOTALS_SQL,CLEAR_TOKEN_ATTRIBUTION_SQL} from './lib/analytics-maintenance.ts';

async function maintainPrivacy(connectionString) {
  if(!connectionString)throw new Error('DATABASE_URL is required for privacy maintenance.');
  const client=new pg.Client({connectionString,connectionTimeoutMillis:5000});
  try {
    await client.connect();
    await client.query(`UPDATE "Completion" SET "abuseKey" = NULL WHERE "registeredAt" < NOW() - INTERVAL '30 days' AND "abuseKey" IS NOT NULL`);
    await client.query(`DELETE FROM "RateLimitBucket" WHERE "windowStart" < NOW() - INTERVAL '24 hours' OR "key" LIKE 'analytics:%'`);
    await client.query(`DELETE FROM "EmailVerificationToken" WHERE "expiresAt" < NOW() - INTERVAL '24 hours'`);
    await client.query(`DELETE FROM "AndroidWaitlist" WHERE "expiresAt" < NOW()`);
    await client.query('BEGIN');
    try {
      await client.query(ANONYMIZE_LEGACY_ANALYTICS_SQL);
      await client.query(EXPIRE_ANONYMOUS_TOTALS_SQL);
      await client.query(CLEAR_TOKEN_ATTRIBUTION_SQL);
      await client.query('COMMIT');
    } catch(error) {
      await client.query('ROLLBACK');
      throw error;
    }
    console.log('Scheduled privacy maintenance completed.');
  } finally {
    await client.end();
  }
}

const cloudflareWorker={
  ...worker,
  // The Great Signal pledges (/api/pledge, /api/pledges, /api/pledges/map, /api/pledges/where, /api/pledge/country, /api/invites) run before Next.js: no middleware,
  // no cookies, aggregate D1 counters only (lib/pledges.ts).
  async fetch(request,env,ctx) {
    // Old URLs Google still lists as 404 (Search Console, Kerem 3 Dec): 301 to their replacements.
    const legacyResponse=handleLegacyRedirect(request);
    if(legacyResponse)return legacyResponse;
    const pledgeResponse=await handlePledgeApi(request,env);
    if(pledgeResponse)return pledgeResponse;
    // Archived results of finished monthly events (Kerem 23 Dec): GET /api/results, admin /api/admin/results.
    const resultsResponse=await handleResultsApi(request,env);
    if(resultsResponse)return resultsResponse;
    const hostsResponse=await handleHostsApi(request,env);
    if(hostsResponse)return hostsResponse;
    // "ROAMA for grown-ups" waitlist (roama.tech/grown-ups, Kerem 1 Dec): POST /api/grownups + admin /api/admin/grownups.
    const grownupsResponse=await handleGrownupsApi(request,env);
    if(grownupsResponse)return grownupsResponse;
    // "Next event" list (roama.tech/events, Kerem 1 Dec): POST /api/lists/events + admin /api/admin/lists/events (/api/events stays the analytics route); token unsubscribe for both lists.
    const eventsResponse=await handleEventsApi(request,env);
    if(eventsResponse)return eventsResponse;
    const unsubscribeResponse=await handleListsUnsubscribe(request,env);
    if(unsubscribeResponse)return unsubscribeResponse;
    // Monthly event pre-registration (The World's Minute Day, Kerem 3 Dec): POST /api/prereg, GET /api/prereg/count, admin /api/admin/prereg.
    const preregResponse=await handlePreregApi(request,env);
    if(preregResponse)return preregResponse;
    // Ambassador applications (/events, Kerem 23 Dec): 404 until AMBASSADORS_ENABLED="true" (production: after the privacy text).
    const ambassadorsResponse=await handleAmbassadorsApi(request,env);
    if(ambassadorsResponse)return ambassadorsResponse;
    // Reminder tap counts (Kerem 3 Dec): POST /api/taps (aggregate +1, 204), admin /api/admin/taps.
    const tapsResponse=await handleTapsApi(request,env);
    if(tapsResponse)return tapsResponse;
    // Family video links (Kerem 3 Dec): POST /api/videos, admin /api/admin/videos (GET, PATCH status, DELETE withdrawal).
    const videosResponse=await handleVideosApi(request,env);
    if(videosResponse)return videosResponse;
    return worker.fetch(request,env,ctx);
  },
  async scheduled(_controller,env,ctx) {
    if(env.PLEDGES_DB) {
      ctx.waitUntil(env.PLEDGES_DB.prepare('DELETE FROM pledge_rate WHERE expires_at <= ?').bind(Date.now()).run());
      // The first run after the last 6 PM on Earth (the 23rd): write the finished event's result once. Until migration 0017 is applied this only logs.
      ctx.waitUntil(closeFinishedMonths(env.PLEDGES_DB,new Date()).catch((error)=>console.error('Event results not written:',error instanceof Error?error.message:'unknown')));
      // Host contact emails are deleted on 31 January 2027 (Kerem, 30 Nov 2026).
      ctx.waitUntil(purgeHostEmails(env.PLEDGES_DB,new Date()));
      // Grown-ups waitlist: whole list deleted from the retention date on (proposal: after 31 Dec 2027).
      ctx.waitUntil(purgeGrownups(env.PLEDGES_DB,new Date()));
      // "Next event" list: same proposed latest date (after 31 Dec 2027).
      ctx.waitUntil(purgeEventsList(env.PLEDGES_DB,new Date()));
      // Monthly event pre-registration: until unsubscribe, at the latest 31 Dec 2027.
      ctx.waitUntil(purgePrereg(env.PLEDGES_DB,new Date()));
      // Ambassador applications: at the latest 31 Dec 2027 (proposal).
      ctx.waitUntil(purgeAmbassadors(env.PLEDGES_DB,new Date()));
      // Family video submissions: until withdrawn, at the latest 31 Dec 2027.
      ctx.waitUntil(purgeVideos(env.PLEDGES_DB,new Date()));
    }
    if(env.SKIP_DATABASE_MAINTENANCE==='true')return;
    ctx.waitUntil(maintainPrivacy(env.DATABASE_URL));
  },
};

export default cloudflareWorker;
