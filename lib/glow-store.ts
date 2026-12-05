/**
 * "The world glows a little more each month" storage helpers (Kerem brief 5 Dec 2026, migration 0016). Kept apart from
 * lib/pledges.ts so pledges.ts and lib/glows.ts can both use them without an import cycle.
 */
import type {D1Like} from './pledges';

const MONTH=/^\d{4}-(0[1-9]|1[0-2])$/;
export const isMonth=(value:unknown):value is string=>typeof value==='string'&&MONTH.test(value);
/** UTC month "YYYY-MM" of a date. */
export const monthOf=(now:Date)=>now.toISOString().slice(0,7);

/** +1 per UTC month for the pledge's country (not "none") and catalogue city. Outside the main pledge batch: never throws. */
export async function recordPledgeMonth(db:D1Like,input:{country:string;city:string|null},now:Date):Promise<void> {
  const month=monthOf(now);
  const upsert='INSERT INTO pledge_counts_month (month, dimension, bucket, count) VALUES (?, ?, ?, 1) ON CONFLICT(month, dimension, bucket) DO UPDATE SET count = count + 1';
  const statements=[];
  if(input.country&&input.country!=='none')statements.push(db.prepare(upsert).bind(month,'country',input.country));
  if(input.city)statements.push(db.prepare(upsert).bind(month,'city',input.city));
  if(!statements.length)return;
  try {
    await db.batch(statements);
  } catch {
    // Before migration 0016: the pledge itself is already counted. Nothing about the pledge is logged.
    console.error('Pledge month not counted.');
  }
}

/** Stores one already-filtered line as 'pending'. Month + language + the pledge's own optional country / city only. */
export async function insertPendingLine(db:D1Like,line:{text:string;lang:string;country:string;city:string|null},now:Date):Promise<void> {
  await db.prepare("INSERT INTO glow_lines (month, text, lang, country, city, status) VALUES (?, ?, ?, ?, ?, 'pending')")
    .bind(monthOf(now),line.text,line.lang,line.country||'none',line.city).run();
}
