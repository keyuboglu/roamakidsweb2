/**
 * "Your light" city catalogue for the pledges (Kerem brief 4 Dec 2026). lib/light-cities.json is a copy of roama.tech's
 * src/config/light-cities.json (capitals + largest cities, ids "<slug>-<iso2>").
 *
 * - validCityId: the only city value ever stored is an id from this list (anything else is dropped, the pledge still counts).
 * - suggestCity: maps Cloudflare's network estimate (request.cf city / latitude / longitude / country) to the NEAREST catalogue
 *   city, preferring the same country. Only the catalogue id leaves this function; the raw values are never stored or logged.
 * - CITY_MIN_PLEDGES: a city is public on the map only from 3 pledges (privacy floor).
 */
import catalogue from './light-cities.json';

type Row=[id:string,cc:string,lat:number,lon:number,name:string,local:string,capital:number];
export const LIGHT_CITIES:readonly Row[]=(catalogue as unknown as {cities:Row[]}).cities;
const IDS:ReadonlySet<string>=new Set(LIGHT_CITIES.map((row)=>row[0]));
export const CITY_MIN_PLEDGES=3;
export const CITY_ID_MAX=60;

export function validCityId(value:unknown):string|null {
  if(typeof value!=='string'||value.length>CITY_ID_MAX)return null;
  const id=value.trim().toLowerCase();
  return IDS.has(id)?id:null;
}

const RAD=Math.PI/180;
/** Great-circle distance in km. */
export function distanceKm(lat1:number,lon1:number,lat2:number,lon2:number):number {
  const a=Math.sin((lat2-lat1)*RAD/2)**2+Math.cos(lat1*RAD)*Math.cos(lat2*RAD)*Math.sin((lon2-lon1)*RAD/2)**2;
  return 2*6371*Math.asin(Math.min(1,Math.sqrt(a)));
}
const fold=(text:string)=>text.normalize('NFKD').replace(/[̀-ͯ]/g,'').replace(/ı/g,'i').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
/** Beyond this, a coordinate is not "near" any catalogue city of another country. */
export const SUGGEST_MAX_KM=800;

export interface CfLike {city?:unknown;latitude?:unknown;longitude?:unknown;country?:unknown}
/**
 * Nearest catalogue city for Cloudflare's estimate:
 * 1. same country and the same (accent-folded) city name → that city;
 * 2. coordinates → the nearest city of the same country (any distance), else the nearest city anywhere within SUGGEST_MAX_KM;
 * 3. only a country → its capital;
 * 4. nothing usable → null.
 */
export function suggestCity(cf:CfLike|undefined|null):string|null {
  if(!cf)return null;
  const country=typeof cf.country==='string'?cf.country.toUpperCase():'';
  const own=LIGHT_CITIES.filter((row)=>row[1]===country);
  if(typeof cf.city==='string'&&cf.city.trim()&&own.length) {
    const name=fold(cf.city);
    const match=own.find((row)=>fold(row[4])===name||(row[5]&&fold(row[5])===name));
    if(match)return match[0];
  }
  const lat=Number(cf.latitude),lon=Number(cf.longitude);
  if(cf.latitude!==undefined&&cf.longitude!==undefined&&Number.isFinite(lat)&&Number.isFinite(lon)&&Math.abs(lat)<=90&&Math.abs(lon)<=180) {
    const nearest=(rows:readonly Row[])=>rows.reduce<{row:Row|null;km:number}>((best,row)=>{
      const km=distanceKm(lat,lon,row[2],row[3]);
      return km<best.km?{row,km}:best;
    },{row:null,km:Infinity});
    if(own.length)return nearest(own).row![0];
    const any=nearest(LIGHT_CITIES);
    return any.row&&any.km<=SUGGEST_MAX_KM?any.row[0]:null;
  }
  const capital=own.find((row)=>row[6]===1);
  return capital?capital[0]:null;
}
