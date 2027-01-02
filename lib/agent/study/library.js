/** Lazy, immutable hero shards. Only identifiers from a verified manifest
 * enter a path. A missing/retired revision never resolves to the latest. */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { heroByKey,STATIC_HEROES } from '../../../packages/review-engine/src/staticHeroes.js';
import { resolveDataPath } from '../../data/jsonLoader.js';

const revision=/^s[1-9]\d{0,3}-[a-f0-9]{20}$/;
const allowed=/^(s[1-9]\d{0,3}-[a-f0-9]{20})\.([1-9]\d{0,3})\.([1-9]\d{0,14})\.([cu])(0|[1-9]\d{0,6})$/;
const hash=s=>createHash('sha256').update(s).digest('hex');
const read=file=>{
  const pointer=resolveDataPath('reference/data/study/current.json');
  return pointer ? readFileSync(join(dirname(pointer),file)) : null;
};
const json=bytes=>bytes ? JSON.parse(bytes.toString('utf8')) : null;
const enabled=()=>process.env.DOTA2AI_HERO_STUDY!=='0';

export function studyLibrary(readFile=read,active=enabled) {
  const shards=new Map(), manifests=new Map();
  function version(id) {
    if (!active()) return null;
    try {
      const snapshot=id===undefined ? json(readFile('current.json'))?.snapshot : id;
      if (typeof snapshot!=='string' || !revision.test(snapshot)) return null;
      if (manifests.has(snapshot)) return manifests.get(snapshot);
      const m=json(readFile(snapshot+'/manifest.json'));
      if (m?.snapshot!==snapshot || m.compiler!==1 || 's1-'+hash(JSON.stringify(m.index)).slice(0,20)!==snapshot) return null;
      manifests.set(snapshot,m);
      return m;
    } catch { return null; }
  }
  function open(hero,id) {
    const m=version(id);
    const key=heroByKey(hero)?.id, info=m?.index[key];
    if (!info?.ready || info.hero!==hero || info.n<10 || info.n>20 || info.reads!==3) return null;
    const name=m.snapshot+'/'+key;
    if (shards.has(name)) return shards.get(name);
    try {
      const gz=readFile(name+'.json.gz');
      if (!gz) return null;
      const bytes=gunzipSync(gz,{maxOutputLength:4*1024*1024});
      if (hash(bytes)!==info.hash) return null;
      const data=json(bytes);
      if (data.id!==key || data.hero!==hero || data.release!==m.release ||
          data.rows.length!==info.n || data.reads.length!==3 ||
          new Set(data.rows.map(r=>r.match)).size!==data.rows.length) return null;
      const bundle={...data,snapshot:m.snapshot};
      if (shards.size>=24) shards.delete(shards.keys().next().value);
      shards.set(name,bundle);
      return bundle;
    } catch { return null; }
  }
  function resolve(snapshot,id,omit) {
    if (typeof id!=='string' || id.length>80 || !Number.isSafeInteger(omit) || omit<=0) return null;
    const m=allowed.exec(id);
    if (!m || m[1]!==snapshot || Number(m[3])===omit) return null;
    const hero=version(snapshot)?.index?.[m[2]]?.hero;
    const data=STATIC_HEROES[m[2]] && hero ? open(hero,snapshot) : null;
    const row=data?.rows.find(r=>r.match===Number(m[3]));
    // The snapshot, hero and match have already been selected above. Decode
    // the action suffix once instead of re-encoding every preceding action
    // on every lookup. Retain the canonical round trip on the matching row.
    const ref=(m[4]==='c'?'log:cast:':'log:item_use:')+m[5];
    const example=row && examples(data,row).find(c=>c.ref===ref && caseId(data,row,c)===id);
    return example ? {row,example} : null;
  }
  return {version,open,resolve};
}
export const examples=(data,row)=>row.examples ?? data.reads.find(x=>x.match===row.match)?.cases ?? [];
export const caseId=(data,row,c)=>[data.snapshot,data.id,row.match,c.ref.replace(/^log:cast:/,'c').replace(/^log:item_use:/,'u')].join('.');
export const library=studyLibrary();
export const resolveCase=(snapshot,id,omit)=>library.resolve(snapshot,id,omit);
