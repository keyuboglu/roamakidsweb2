/**
 * "ROAMA for grown-ups" waitlist (roama.tech/grown-ups, Kerem 1 Dec 2026). Collected on the WEBSITE only, never in the
 * Kids-category app. The live API is unchanged: POST /api/grownups {email, consent:true, marketing?, lang, src?, token},
 * admin GET/CSV/DELETE /api/admin/grownups. The logic lives in lib/lists.ts (shared with the "next event" list); this file
 * keeps the grown-ups names that the worker entry and the tests use.
 *
 * Türkiye (Kerem 1 Dec, second decision): sign-ups from Türkiye are now STORED with the consent but held for İYS
 * (send_hold = 'iys', migration 0007) instead of "counted only"; older Türkiye rows keep no email (counted only).
 * Retention (PROPOSAL, Kerem decides): delete the list after the one email is sent, at the latest on 31 December 2027.
 */
import type {D1Like} from './pledges';
import {LIST_CONFIGS,handleListApi,listCountry,listCsv,listEmailHash,normalizeEmail,normalizeListSource,parseListBody,purgeList,readListSummary,type ListInput,type ListsDeps,type ListsEnv} from './lists';

export {normalizeEmail};
export const GROWNUPS_LIST=LIST_CONFIGS.grownups;
export const GROWNUPS_SOURCES=GROWNUPS_LIST.sources;
export const GROWNUPS_RATE_LIMIT_PER_DAY=GROWNUPS_LIST.rateLimitPerDay;
export const GROWNUPS_EMAIL_MAX=254;
/** End of 31 December 2027 (UTC): proposed latest deletion date (Kerem's decision pending). */
export const GROWNUPS_DELETE_AT=GROWNUPS_LIST.deleteAt;

export type GrownupsInput=ListInput;
export type GrownupsEnv=ListsEnv;
export type GrownupsDeps=ListsDeps;

export const grownupsEmailHash=(secret:string,email:string)=>listEmailHash(secret,'grownups',email);
export const grownupsCountry=(request:Request,env:GrownupsEnv)=>listCountry(request,env);
export const normalizeGrownupsSource=(value:unknown)=>normalizeListSource(GROWNUPS_LIST,value);
export const parseGrownupsBody=(body:unknown)=>parseListBody(GROWNUPS_LIST,body);
export const purgeGrownups=(db:D1Like,now:Date)=>purgeList(GROWNUPS_LIST,db,now);
export const readGrownupsSummary=(db:D1Like,env:GrownupsEnv={})=>readListSummary(GROWNUPS_LIST,db,env);
export const grownupsCsv=(db:D1Like,env:GrownupsEnv,opts:{includeHeld:boolean;secret:string;workerOrigin:string})=>listCsv(GROWNUPS_LIST,db,env,opts);
export const handleGrownupsApi=(request:Request,env:GrownupsEnv,deps:GrownupsDeps={})=>handleListApi(GROWNUPS_LIST,request,env,deps);
