/**
 * "The world glows a little more each month" storage helpers (Kerem brief 5 Dec 2026, migration 0016). Kept apart from
 * lib/pledges.ts so pledges.ts and lib/glows.ts can both use them without an import cycle.
 */
import type {D1Like} from './pledges';

const MONTH=/^\d{4}-(0[1-9]|1[0-2])$/;
export const isMonth=(value:unknown):value is string=>typeof value==='string'&&MONTH.test(value);
/** UTC month "YYYY-MM" of a date. */
export const monthOf=(now:Date)=>now.toISOString().slice(0,7);

/** Stores one already-filtered line as 'pending'. Month + language + the pledge's own optional country / city only. */
export async function insertPendingLine(db:D1Like,line:{text:string;lang:string;country:string;city:string|null},now:Date):Promise<void> {
  await db.prepare("INSERT INTO glow_lines (month, text, lang, country, city, status) VALUES (?, ?, ?, ?, ?, 'pending')")
    .bind(monthOf(now),line.text,line.lang,line.country||'none',line.city).run();
}
