/** The World's Minute Day calendar: one event per month, on the 21st, at 6 PM in each place's own time. */

/** Monthly event codes (Kerem 3 Dec): "<slug>-20YY-MM", at most EVENT_CODE_MAX characters. */
export const EVENT_CODE_PATTERN=/^[a-z0-9]+(?:-[a-z0-9]+)*-20\d\d-(0[1-9]|1[0-2])$/;
export const EVENT_CODE_MAX=48;
export const isEventCode=(value:unknown):value is string=>typeof value==='string'&&value.length<=EVENT_CODE_MAX&&EVENT_CODE_PATTERN.test(value);

/** December 2026 (The Great Signal) has its own tables and did not take place: it is never archived as a result. */
export const LEGACY_MONTH='2026-12';
export const monthOf=(event:string)=>event.slice(-7);

const sixUtc=(month:string)=>{const [y,m]=month.split('-').map(Number);return Date.UTC(y,m-1,21,18);};
const HOUR=3600_000;
/** 6 PM on the 21st at UTC-12: the last place on Earth. Pledges close and the result is written from here on. */
export const monthClosesAt=(month:string)=>sixUtc(month)+12*HOUR;
/** Pledges open at most this long before the day, so nobody can fill months that are not announced. */
export const PLEDGE_OPEN_DAYS=75;
export const monthOpen=(month:string,now:Date)=>now.getTime()<monthClosesAt(month)&&now.getTime()>=sixUtc(month)-PLEDGE_OPEN_DAYS*24*HOUR;
