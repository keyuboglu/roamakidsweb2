/**
 * "Leave one line" server-side checks (Kerem brief 5 Dec 2026, scope narrowed 5 Dec evening: NO automatic moderation).
 * Only basic refusals so no contact data is ever stored: more than LINE_MAX characters, links / URLs, emails, phone numbers.
 * Everything else is stored as 'pending' and appears only after a person approves it in /admin/lines. Refused lines are never
 * stored or logged. No word lists, no name heuristics, no third-party API.
 */
export const LINE_MAX=120;
export type LineReason='too_long'|'email'|'link'|'phone';
export type LineResult={ok:true;text:string|null}|{ok:false;reason:LineReason};

/** Trims, joins whitespace, drops control / zero-width characters, NFC. Empty = null (no line). */
export function cleanLine(value:string):string|null {
  const text=value.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2064\ufeff]/g,' ').replace(/\s+/g,' ').trim();
  return text===''?null:text;
}

const EMAIL=/[^\s@＠]+[@＠][^\s@＠]+\.[^\s@＠]+/;
const LINK=/(\b[a-z][a-z0-9+.-]*:\/\/|\bwww\.|\b[a-z0-9-]{2,}\s?(\.|\(dot\)|\[dot\])\s?(com|net|org|io|tr|de|fr|es|pt|br|me|co|app|tech|ly|gl|link|info|biz|xyz|ru|uk|us|tv|gg|to|be|eu|ch|at|nl|it|mx|ar|cl|online|site|shop|club|top)\b|\bt\.me\b|\bbit\.ly\b)/i;
// A run of digits with typical phone separators that holds at least 7 digits.
const PHONE_RUN=/\+?\(?\d[\d\s().\/-]{5,}\d/g;

export function checkLine(value:unknown):LineResult {
  if(value===undefined||value===null)return {ok:true,text:null};
  if(typeof value!=='string')return {ok:false,reason:'too_long'};
  if(value.length>LINE_MAX*4)return {ok:false,reason:'too_long'};
  const text=cleanLine(value);
  if(text===null)return {ok:true,text:null};
  if([...text].length>LINE_MAX)return {ok:false,reason:'too_long'};
  if(EMAIL.test(text))return {ok:false,reason:'email'};
  if(LINK.test(text))return {ok:false,reason:'link'};
  for(const run of text.match(PHONE_RUN)||[]) {
    if(run.replace(/\D/g,'').length>=7)return {ok:false,reason:'phone'};
  }
  return {ok:true,text};
}
