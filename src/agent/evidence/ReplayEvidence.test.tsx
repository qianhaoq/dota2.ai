import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { resolveRef } from '../../../lib/agent/evidence.js';
import { linkHeroNames } from '../../../packages/review-engine/src/trace/index.js';
import { EvidenceGlance } from './EvidenceGlance';
import { readerRecord } from './shared';
import { EvidenceRecordView } from '../EvidenceCard';

const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL(
  '../../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url,
))).toString()));

function card(ref: string, lang: 'zh' | 'en' | 'ru' | 'es' = 'zh', src = trace, change: object = {}) {
  const data: any = resolveRef(src, ref, { hero: 'beastmaster', lang });
  expect(data).toBeTruthy();
  const body = { ...data, record: { ...data.record, ...change } };
  return renderToStaticMarkup(<EvidenceRecordView data={body} lang={lang} />);
}

describe('what the replay inspector shows the player', () => {
  it('does not drop an untargeted spell, death precision or the individual sources of the kill', () => {
    const view = card('timeline:764-801');
    expect(view).toContain('野性之斧');
    expect(view).toContain('12:58.3');
    expect(view).toContain('ag-hit-sources');
    expect(view).toMatch(/<summary>[^<]*受到伤害[^<]*<\/summary>/);
    expect(view).toContain('斯温 <em>1027</em>');
    expect(view).toContain('邪影芳灵 <em>36</em>');
    expect(view).not.toContain('→ —');
  });

  it('distinguishes a ready cooldown from an unrecorded one and labels the sample time', () => {
    const ref = 'timeline:764-801';
    expect(card(ref)).toContain('施法前 1 秒的剩余冷却 · 0 秒');
    expect(card(ref, 'zh', { ...trace, abilities: undefined })).not.toContain('ag-cast-sample');
    const cast = { kind: 'cast', hero: 'beastmaster', ability: 'beastmaster_wild_axes', clock: '12:45' };
    const view = card(ref, 'zh', trace, { events: [{ ...cast, cooldown_left_one_second_before: 0.7 }] });
    expect(view).toContain('施法前 1 秒的剩余冷却 · 0.7 秒');
  });

  it('keeps kills visible on an older trace even if no damage stream is available', () => {
    const view = card('timeline:764-801', 'zh', { ...trace, damage: undefined });
    expect(view).toContain('12:58.3');
    expect(view).not.toContain('ag-hit-sources');
    expect(view).not.toContain('ag-bars');
  });

  it('puts the last recorded location next to the early death, allowing missing locations', () => {
    expect(card('lane:beastmaster')).toContain('0:47 · 夜魇下路');
    expect(card('lane:beastmaster', 'zh', trace, { my_deaths_before_10_00: null })).not.toContain('0:47 · 夜魇下路');
  });

  it('shows the difference between losing a building during a fight and losing it afterwards', () => {
    const view = card('fights:beastmaster:15');
    expect(view).toContain('团战后两分钟内');
    expect(view).toContain('中路 3 塔');
    expect(view).toMatch(/39:16\.5 斯温.*39:21\.8 兽王.*39:23\.1 斧王/);
    expect(card('fights:beastmaster:6')).toContain('首次伤害或控制');
    const sparse = card('fights:beastmaster:15', 'zh', { ...trace, buildings: undefined });
    expect(sparse).not.toContain('团战后两分钟内');
    expect(sparse).toContain('阵亡顺序');
  });

  it('keeps the actor and the viewer separate when a fight citation follows an enemy or ally', () => {
    const ref='fights:axe:15';
    const data: any = resolveRef(trace, ref, { hero: 'beastmaster', lang:'zh' });
    expect(data.subject_side).toBe('enemy');
    const original = data.record;
    const view=card(ref);
    expect(view).toContain('斧王 · 39:02 → 斯温');
    expect(view).toContain('斧王 · 参战数据');
    expect(view).not.toContain('你的参战数据');
    expect(view).toContain('团战后两分钟内 · 我方 中路 3 塔');
    expect(original.first_structure_losses[0].lost_by).toBe('enemy');
    expect(readerRecord(data).my_team).toEqual(original.enemy);
    expect(readerRecord(data).opener.side).toBe('enemy');
    const glance = (hero: string) => renderToStaticMarkup(<EvidenceGlance lang="zh"
      data={resolveRef(trace, 'fights:' + hero + ':15', { hero:'beastmaster',lang:'zh' }) as any} />);
    expect(glance('axe')).toEqual(glance('beastmaster'));
    expect(glance('sven')).toEqual(glance('beastmaster'));
    expect(card('fights:sven:15')).toContain('斯温 · 参战数据');
    expect(card('fights:sven:15')).not.toContain('斯温 · 39:03');
    expect(readerRecord({...data,record:{...original,my_team_gold_lead:450}}).my_team_gold_lead).toBe(-450);
  });

  it.each([
    ['en', 'Death order', 'Damage taken'],
    ['ru', 'Порядок смертей', 'Полученный урон'],
    ['es', 'Orden de muertes', 'Daño recibido'],
  ] as const)('localizes evidence in %s', (lang, order, hits) => {
    expect(card('fights:beastmaster:15', lang)).toContain(order);
    expect(card('timeline:764-801', lang)).toContain(hits);
  });
});
