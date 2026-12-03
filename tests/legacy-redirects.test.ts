import {describe,expect,it} from 'vitest';
import {handleLegacyRedirect} from '../lib/legacy-redirects';

const go=(path:string,method='GET')=>handleLegacyRedirect(new Request(`https://signalquest.roama.tech${path}`,{method}));

describe('legacy signalquest 404s (Search Console, 3 Dec)',()=>{
  it('301s the removed PDFs to the pages that replaced them',()=>{
    expect(go('/teacher-pack.pdf')?.status).toBe(301);
    expect(go('/teacher-pack.pdf')?.headers.get('Location')).toBe('https://roama.tech/educators');
    expect(go('/packs/2026-11.pdf')?.headers.get('Location')).toBe('https://roama.tech/explorer-kit');
  });
  it('301s the JS-string artefacts "/&" and "/$" to the home page',()=>{
    expect(go('/&')?.headers.get('Location')).toBe('https://signalquest.roama.tech/');
    expect(go('/%24')?.headers.get('Location')).toBe('https://signalquest.roama.tech/');
  });
  it('leaves every other path and method alone',()=>{
    for(const path of ['/','/challenge/shadow-signal','/api/pledge','/api/events','/packs','/packs/x.png'])expect(go(path)).toBeNull();
    expect(go('/teacher-pack.pdf','POST')).toBeNull();
  });
});
