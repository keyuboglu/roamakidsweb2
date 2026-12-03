import {describe,expect,it} from 'vitest';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import templates from '../email/grownups-opened.json';

describe('grown-ups "it opened" email (Kerem 3 Dec)',()=>{
  it('every language carries the unsubscribe link placeholder and info@roama.tech',()=>{
    for(const lang of ['en','tr','es','de','fr','pt'])expect((templates as unknown as Record<string,{body:string}>)[lang].body).toMatch(/\{\{unsubscribe_url\}\}[\s\S]*info@roama\.tech/);
  });
  it('merge puts each person\'s own link in the body and headers, and refuses held / TR / CA rows',()=>{
    const dir=mkdtempSync(join(tmpdir(),'gu-'));
    const csv=['email,lang,src,marketing,country,held,created,unsubscribe_url,one_click_url',
      'a@example.org,tr,home,0,other,0,2026-12-03,https://roama.tech/unsubscribe?list=grownups&e=a&t=1,https://signalquest.roama.tech/api/lists/unsubscribe?list=grownups&e=a&t=1',
      'b@example.org,en,home,0,TR,1,2026-12-03,https://x/u,https://x/o',
      'c@example.org,en,home,0,CA,0,2026-12-03,https://x/u2,https://x/o2'].join('\n');
    writeFileSync(join(dir,'in.csv'),csv);
    const log=execFileSync('node',['scripts/grownups-opened-merge.cjs',join(dir,'in.csv'),join(dir,'out.csv'),'Opening text','https://roama.tech/grown-ups']).toString();
    expect(log).toContain('rows: 1 · refused (held / TR / CA / no link): 2');
    const out=readFileSync(join(dir,'out.csv'),'utf8');
    expect(out).toContain('a@example.org');
    expect(out).not.toContain('b@example.org');
    expect(out).not.toContain('c@example.org');
    expect(out).toContain('Abonelikten çık ve adresini sil: https://roama.tech/unsubscribe?list=grownups&e=a&t=1');
    expect(out).toContain('List-Unsubscribe=One-Click');
  });
});
