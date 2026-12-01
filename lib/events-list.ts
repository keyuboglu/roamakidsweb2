/**
 * "Next event" email list (roama.tech/events, Kerem 1 Dec 2026): ROAMA Kids runs recurring events and grown-ups can leave an
 * email to hear about the next one. Website only, never the Kids-category app. Separate from the grown-ups waitlist and from
 * the Great Signal reminder; nothing is copied from pledges or any other list.
 * POST /api/lists/events {email, consent:true, lang, src?, token}; admin GET/CSV/DELETE /api/admin/lists/events. Logic: lib/lists.ts.
 * Türkiye: stored with the consent, send_hold = 'iys' until IYS_READY=true.
 */
import type {D1Like} from './pledges';
import {LIST_CONFIGS,handleListApi,purgeList,type ListsDeps,type ListsEnv} from './lists';

export const EVENTS_LIST=LIST_CONFIGS.events;
export const handleEventsApi=(request:Request,env:ListsEnv,deps:ListsDeps={})=>handleListApi(EVENTS_LIST,request,env,deps);
export const purgeEventsList=(db:D1Like,now:Date)=>purgeList(EVENTS_LIST,db,now);
