import { describe,it,expect,afterAll,beforeAll } from 'vitest';
import { cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stageStudy } from '../scripts/pack.mjs';

describe('publishing only the audited buffers',()=>{
  const root=mkdtempSync(join(tmpdir(),'dsh-byte-check-'));
  const src=join(root,'source');
  const approved=join(root,'approved');
  afterAll(()=>rmSync(root,{recursive:true,force:true}));
  beforeAll(()=>{
    cpSync(fileURLToPath(new URL('../../../lib/data/reference/data/study/',import.meta.url)),src,{recursive:true});
    writeFileSync(join(src,'other.json'),'{}');
    stageStudy(src,approved);
  },5000);
  it('requires an exact byte match to reuse the audit and rechecks regular files',()=>{
    const pointer=readFileSync(join(src,'current.json'));
    const {snapshot}=JSON.parse(pointer);
    const second=join(root,'second');
    stageStudy(src,second);
    expect(readdirSync(second).sort()).toEqual(['current.json',snapshot].sort());
    expect(readdirSync(join(second,snapshot))).toHaveLength(129);
    for(const file of readdirSync(join(src,snapshot))){
      const bytes=readFileSync(join(second,snapshot,file));
      expect(bytes.equals(readFileSync(join(src,snapshot,file)))).toBe(true);
    }
    const path=join(src,snapshot,'1.json.gz');
    const bytes=readFileSync(path);
    const broken=Buffer.from(bytes);
    broken[0]^=1;
    const out=join(root,'invalid');
    writeFileSync(path,broken);
    expect(()=>stageStudy(src,out)).toThrow(/Cannot read 1/);
    expect(existsSync(out)).toBe(false);
    rmSync(path);
    mkdirSync(path);
    expect(()=>stageStudy(src,out)).toThrow();
    expect(existsSync(out)).toBe(false);
    rmSync(path,{recursive:true});
    writeFileSync(path,bytes);
    writeFileSync(join(src,'current.json'),'{"snapshot":"missing"}');
    expect(()=>stageStudy(src,out)).toThrow(/invalid active study/);
    expect(existsSync(out)).toBe(false);
    expect(readFileSync(join(approved,snapshot,'1.json.gz')).equals(bytes)).toBe(true);
  });
});
