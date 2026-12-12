import { readFileSync } from 'node:fs';
import { fromSnapshot, patchData } from '../../../lib/agent/patchData.js';

/**
 * A release's data as it was while its snapshot did not record cooldowns and mana costs: the committed snapshot
 * with item `cd` / `mc` and ability `mc` taken out, read the way lib/agent/patchData.js reads a snapshot.
 *
 * Every committed snapshot records them now (each was rebuilt from its release's own game files), so the "not
 * recorded" case — the value left out and a gap, never another release's number — can only be shown on a
 * snapshot blanked like this.
 */
export function patchDataWithoutCdMc(release: string): any {
  const snap = JSON.parse(readFileSync(new URL(`../../../lib/data/constants/patches/${release}.json`, import.meta.url), 'utf8'));
  const blank = {
    ...snap,
    items: Object.fromEntries(Object.entries(snap.items).map(([key, item]: [string, any]) => {
      const { cd: _cd, mc: _mc, ...rest } = item ?? {};
      return [key, rest];
    })),
    heroes: Object.fromEntries(Object.entries(snap.heroes).map(([hero, list]: [string, any]) => [hero, list.map(({ mc: _mc, ...rest }: any) => rest)])),
  };
  const data: any = fromSnapshot(blank);
  return { ...patchData(release), ...data, has: (key: string) => Boolean(data.items[key]) };
}
