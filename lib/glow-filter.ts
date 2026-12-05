/**
 * "Leave one line" automatic filter (Kerem brief 5 Dec 2026). A first pass only: every line that passes is still stored as
 * 'pending' and read by a person before it can appear. Rejected lines are never stored or logged.
 *
 * Rejects: more than LINE_MAX characters; email; any "@" or "#"; links (scheme, www., domain-like words); digit runs that look
 * like a phone number (>= 7 digits with spaces, dots, dashes, brackets); "my name is …" patterns in the 6 languages; words from
 * the local profanity / hate lists (lib/glow-words.json, 6 languages, all lists checked whatever the page language). No
 * third-party API.
 */
import words from './glow-words.json';

export const LINE_MAX=120;
export type LineReason='too_long'|'email'|'at'|'hash'|'link'|'phone'|'name'|'word';
export type LineResult={ok:true;text:string|null}|{ok:false;reason:LineReason};

const LISTS:Record<string,string[]>=words as unknown as Record<string,string[]>;

/** Trims, joins whitespace, drops control / zero-width characters, NFC. Empty = null (no line). */
export function cleanLine(value:string):string|null {
  const text=value.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2064\ufeff]/g,' ').replace(/\s+/g,' ').trim();
  return text===''?null:text;
}

/** Lower-case, no diacritics, Turkish dotless i, common look-alike digits/symbols folded to letters. */
export function foldLine(text:string):string {
  return text.normalize('NFKD').replace(/[̀-ͯ]/g,'').replace(/ı/g,'i').replace(/İ/g,'i').replace(/ß/g,'ss').toLowerCase()
    .replace(/0/g,'o').replace(/1/g,'i').replace(/3/g,'e').replace(/4/g,'a').replace(/5/g,'s').replace(/7/g,'t').replace(/\$/g,'s').replace(/€/g,'e');
}

const EMAIL=/[^\s@]+@[^\s@]+\.[^\s@]+/;
const LINK=/(\b[a-z][a-z0-9+.-]*:\/\/|\bwww\.|\b[a-z0-9-]{2,}\s?(\.|\(dot\)|\[dot\])\s?(com|net|org|io|tr|de|fr|es|pt|br|me|co|app|tech|ly|gl|link|info|biz|xyz|ru|uk|us|tv|gg|to|be|eu|ch|at|nl|it|mx|ar|cl|online|site|shop|club|top)\b|\bt\.me\b|\bbit\.ly\b)/i;
// A run of digits with typical phone separators that holds at least 7 digits.
const PHONE_RUN=/\+?\(?\d[\d\s().\/-]{5,}\d/g;
const NAME_PATTERNS:RegExp[]=[
  /\bmy name(?:'s| is)\b/i,/\bi am called\b/i,/\bi'?m called\b/i,
  // TR: "adım" alone also means "step", so only "benim adım", "adım <Capital>" and "ismim".
  /(^|\s)benim ad[iı]m(\s|$|[.,!])/i,/(^|\s)[aA]d[iı]m:?\s+[A-ZÇĞİÖŞÜ]/,/(^|\s)ismim(\s|$|[.,!:])/i,
  /\bme llamo\b/i,/\bmi nombre es\b/i,
  /\bmeu nome (?:é|e)(?!\p{L})/iu,/\bme chamo\b/i,
  /\bich hei(?:ß|ss)e\b/i,/\bmein name ist\b/i,
  /\bje m'?appelle\b/i,/\bje m’appelle\b/i,/\bmon (?:nom|prénom|prenom) est\b/i,
];

/** Every listed word, folded; single words match whole tokens, longer entries (>= 5 letters) also match inside squeezed text. */
const TERMS:string[]=[...new Set(Object.values(LISTS).filter(Array.isArray).flat().map((word)=>foldLine(word).trim()).filter(Boolean))];

export function hasBlockedWord(text:string):boolean {
  const folded=foldLine(text);
  const parts=folded.split(/[^a-z]+/).filter(Boolean);
  const tokens=new Set(parts);
  // Spelled-out words ("s h i t", "f.u.c.k"): runs of single letters joined.
  parts.join(' ').replace(/\b[a-z](?: [a-z]\b)+/g,(run)=>{tokens.add(run.replace(/ /g,''));return run;});
  const spaced=` ${folded.replace(/[^a-z]+/g,' ').trim()} `;
  const squeezed=folded.replace(/[^a-z]+/g,'');
  return TERMS.some((term)=>{
    if(term.includes(' '))return spaced.includes(` ${term} `);
    if(tokens.has(term))return true;
    return term.length>=5&&squeezed.includes(term);
  });
}

export function checkLine(value:unknown):LineResult {
  if(value===undefined||value===null)return {ok:true,text:null};
  if(typeof value!=='string')return {ok:false,reason:'too_long'};
  if(value.length>LINE_MAX*4)return {ok:false,reason:'too_long'};
  const text=cleanLine(value);
  if(text===null)return {ok:true,text:null};
  if([...text].length>LINE_MAX)return {ok:false,reason:'too_long'};
  if(EMAIL.test(text))return {ok:false,reason:'email'};
  if(/[@＠]/.test(text))return {ok:false,reason:'at'};
  if(/[#＃]/.test(text))return {ok:false,reason:'hash'};
  if(LINK.test(text))return {ok:false,reason:'link'};
  for(const run of text.match(PHONE_RUN)||[]) {
    if(run.replace(/\D/g,'').length>=7)return {ok:false,reason:'phone'};
  }
  if(NAME_PATTERNS.some((pattern)=>pattern.test(text)))return {ok:false,reason:'name'};
  if(hasBlockedWord(text))return {ok:false,reason:'word'};
  return {ok:true,text};
}
