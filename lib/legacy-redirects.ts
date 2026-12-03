/**
 * Old signalquest.roama.tech URLs that Google still has (Search Console 404 list, Kerem 3 Dec 2026). They were removed in
 * 466e348 ("replace missing packs with official family and teacher resources"); 301 them to the pages that replaced them.
 * "/&" and "/$" are not real links: Google read them out of minified JS strings. 301 them to the home page.
 */
const TARGETS:Record<string,string>={
  '/teacher-pack.pdf':'https://roama.tech/educators',
  '/&':'/',
  '/$':'/',
};

export function handleLegacyRedirect(request:Request):Response|null {
  if(request.method!=='GET'&&request.method!=='HEAD')return null;
  const url=new URL(request.url);
  let path=url.pathname;
  try { path=decodeURIComponent(path); } catch { /* keep raw */ }
  const target=TARGETS[path]??(/^\/packs\/[^/]+\.pdf$/.test(path)?'https://roama.tech/explorer-kit':null);
  if(!target)return null;
  return new Response(null,{status:301,headers:{Location:new URL(target,url.origin).toString(),'Cache-Control':'public, max-age=86400'}});
}
