import React from 'react';
import type { EvidenceItem, EvidenceRecord } from '../api';
import { pickLang, pretty, T, type Lang, type Tri } from './shared';

/**
 * Compact, zero-click telemetry strip shown inside poster finding cards BEFORE the reader
 * opens full "Data" details. Every figure comes exclusively from the server-recomputed
 * `EvidenceRecord` (never from model prose); unknown/missing fields are omitted.
 */

const GLANCE_PRIORITY: readonly RegExp[] = [
  /^build:/,
  /^lane:/,
  /^fights:/,
  /^fight:/,
  /^death:/,
  /^audit:/,
  /^pro_items:/,
  /^spikes:/,
];

/** Pick the single highest-signal ref from a finding's evidence list for zero-click card context. */
export function primaryGlanceRef(evidence: readonly EvidenceItem[] | null | undefined): string | null {
  if (!Array.isArray(evidence) || evidence.length === 0) return null;
  const refs: string[] = [];
  for (const item of evidence) {
    if (!Array.isArray(item?.refs)) continue;
    for (const r of item.refs) {
      if (typeof r === 'string' && r) refs.push(r);
    }
  }
  if (refs.length === 0) return null;
  for (const re of GLANCE_PRIORITY) {
    const match = refs.find((r) => re.test(r));
    if (match) return match;
  }
  return null;
}

const G = {
  label: { en: 'Match data', zh: '本局实测数据', ru: 'Данные матча' },
  dmgSplit: { en: 'Damage in deaths', zh: '阵亡前承伤', ru: 'Урон перед смертями' },
  attacks: { en: 'Attacks', zh: '普攻', ru: 'Атаки' },
  spells: { en: 'Spells', zh: '技能', ru: 'Способности' },
  kills: { en: 'kills', zh: '杀', ru: 'убийств' },
  items: { en: 'Your items', zh: '你的大件', ru: 'Ваши предметы' },
  enemyGap: { en: 'Enemy mobility', zh: '敌方先手装', ru: 'Мобильность врага' },
  proVs: { en: 'Pros vs', zh: '职业对阵多出', ru: 'Профи против' },
  usually: { en: 'usually', zh: '平时', ru: 'обычно' },
  never: { en: 'not built', zh: '未出', ru: 'не куплен' },
  fightScore: { en: 'Fight losses', zh: '团战阵亡', ru: 'Потери в драке' },
  mine: { en: 'Us', zh: '我方', ru: 'Наши' },
  theirs: { en: 'Enemy', zh: '敌方', ru: 'Враги' },
  goldLead: { en: 'Gold lead', zh: '经济差', ru: 'Перевес золота' },
  notInFight: { en: 'Absent', zh: '未参战', ru: 'Не в драке' },
  laneDeaths: { en: 'Deaths <10m', zh: '10分前阵亡', ru: 'Смерти <10м' },
  laneCreeps: { en: 'Creeps', zh: '兵线', ru: 'Крипы' },
  laneKills: { en: 'Kills/Assists', zh: '击杀助攻', ru: 'Убийства' },
  castsTotal: { en: 'Casts', zh: '施放', ru: 'Применения' },
  diedReady: { en: 'Died holding it', zh: '就绪未交阵亡', ru: 'Смертей с готовым' },
  controlSec: { en: 'Controlled', zh: '吃控', ru: 'В контроле' },
  killer: { en: 'Killed by', zh: '击杀者', ru: 'Убийца' },
  readyUnused: { en: 'Unused', zh: '就绪未用', ru: 'Не нажато' },
} as const;

const pct = (v: unknown): number | null => (
  typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) : null
);

const signed = (v: number): string => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Math.round(v)).toLocaleString()}`;

export const EvidenceGlance: React.FC<{ data: EvidenceRecord; lang: Lang }> = ({ data, lang }) => {
  const t = (b: Tri) => pickLang(b, lang);
  const r = data.record;
  if (!r || typeof r !== 'object') return null;
  const N = (key: string | null | undefined) => (
    key ? data.names[key] ?? data.names[key.replace(/^item_/, '')] ?? pretty(key) : '—'
  );

  if (data.kind === 'build') {
    const d = r.damage_in_my_deaths;
    const atkPct = pct(d?.share_from_enemy_attacks);
    const splPct = pct(d?.share_from_enemy_abilities_and_items);
    const topEnemy = Array.isArray(d?.by_enemy) && d.by_enemy.length > 0 ? d.by_enemy[0] : null;
    const topAtkPct = pct(topEnemy?.share_from_their_attacks);
    const topSplPct = pct(topEnemy?.share_from_their_abilities_and_items);
    const myItems: any[] = Array.isArray(r.my_big_items_in_order) ? r.my_big_items_in_order.slice(0, 4) : [];
    const enemyGap = Array.isArray(r.gap_closers?.enemies)
      ? (r.gap_closers.enemies.find((g: any) => g.before_my_first_gap_closer) ?? r.gap_closers.enemies[0] ?? null)
      : null;
    const topKillerPro = Array.isArray(r.answers_to_top_killers)
      ? r.answers_to_top_killers.find((k: any) => Array.isArray(k?.pro_items_against_this_killer) && k.pro_items_against_this_killer.length > 0)
      : null;
    const topProItem = topKillerPro?.pro_items_against_this_killer?.[0] ?? null;
    const proShare = pct(topProItem?.share_of_pro_games_against_this_hero);
    const proBase = pct(topProItem?.share_usually);
    const dispelNames = Array.isArray(topProItem?.dispellable_enemy_buffs) && topProItem.dispellable_enemy_buffs.length > 0
      ? topProItem.dispellable_enemy_buffs.map((b: any) => b?.name).filter(Boolean)
      : Array.isArray(topProItem?.their_effects_it_removes) && topProItem.their_effects_it_removes.length > 0
        ? topProItem.their_effects_it_removes.map((b: any) => b?.name).filter(Boolean)
        : [];

    if (atkPct == null && myItems.length === 0 && !topEnemy && !topProItem) return null;

    return (
      <div className="pz-glance" role="region" aria-label={t(G.label)}>
        <div className="pz-glance-row">
          {atkPct != null && splPct != null && (
            <span className="pz-glance-split" title={`${t(G.dmgSplit)}: ${t(G.attacks)} ${atkPct}% · ${t(G.spells)} ${splPct}%`}>
              <span className="pz-glance-k">{t(G.dmgSplit)}</span>
              <span className="pz-glance-bar" aria-hidden="true">
                <span className="is-atk" style={{ width: `${atkPct}%` }} />
                <span className="is-spl" style={{ width: `${splPct}%` }} />
              </span>
              <em>{t(G.attacks)} {atkPct}% · {t(G.spells)} {splPct}%</em>
            </span>
          )}
          {topEnemy && (
            <span className="pz-glance-chip is-enemy">
              <b>{N(topEnemy.enemy)}</b>
              {topEnemy.kills_of_me != null && <> · {topEnemy.kills_of_me} {t(G.kills)}</>}
              {topAtkPct != null && topSplPct != null && (
                <em>
                  {topAtkPct >= topSplPct
                    ? `${t(G.attacks)} ${topAtkPct}%`
                    : `${t(G.spells)} ${topSplPct}%`}
                </em>
              )}
            </span>
          )}
          {enemyGap && (
            <span className="pz-glance-chip is-warn">
              {t(G.enemyGap)}: <b>{N(enemyGap.enemy)}</b> {enemyGap.name} <em>{enemyGap.first_held}</em>
            </span>
          )}
        </div>
        {(myItems.length > 0 || topProItem) && (
          <div className="pz-glance-row">
            {myItems.length > 0 && (
              <span className="pz-glance-items">
                <span className="pz-glance-k">{t(G.items)}</span>
                {myItems.map((it, idx) => (
                  <React.Fragment key={it.item ?? idx}>
                    {idx > 0 && <span className="pz-glance-arrow" aria-hidden="true">→</span>}
                    <span className="pz-glance-item">
                      <em>{it.first_held}</em> {it.name ?? N(it.item)}
                    </span>
                  </React.Fragment>
                ))}
              </span>
            )}
            {topProItem && proShare != null && (
              <span className="pz-glance-chip is-good">
                {t(G.proVs)} {N(topKillerPro.killer)}: <b>{topProItem.name}</b> {proShare}%
                {proBase != null && <> ({t(G.usually)} {proBase}%)</>}
                {dispelNames.length > 0 && <> · {t(T.buildDispels)} {dispelNames.join('/')}</>}
                <em>{topProItem.player_first_held ?? t(G.never)}</em>
              </span>
            )}
          </div>
        )}
      </div>
    );
  }

  if (data.kind === 'death') {
    const gap = Array.isArray(r.initiation_gap_closers) && r.initiation_gap_closers.length > 0 ? r.initiation_gap_closers[0] : null;
    const topDmg = Array.isArray(r.damage_taken) && r.damage_taken.length > 0 ? r.damage_taken[0] : null;
    const readyUnused: string[] = Array.isArray(r.ready_not_cast) ? r.ready_not_cast.slice(0, 2) : [];
    const disableSec = typeof r.disable_seconds_in_window === 'number' && r.disable_seconds_in_window > 0 ? r.disable_seconds_in_window : null;
    if (!r.killer && !gap && !topDmg && disableSec == null && readyUnused.length === 0) return null;
    return (
      <div className="pz-glance" role="region" aria-label={t(G.label)}>
        <div className="pz-glance-row">
          {r.killer && (
            <span className="pz-glance-chip is-enemy">
              {r.clock && <><b>{r.clock}</b> · </>}{t(G.killer)} {N(r.killer)}
            </span>
          )}
          {gap && (
            <span className="pz-glance-chip is-warn">
              {N(gap.by)} · {gap.via === 'distance_jump' ? t(T.distanceJump) : N(gap.via)}
              {typeof gap.dt === 'number' && <em>{gap.dt < 0 ? `−${Math.abs(gap.dt)}` : `+${gap.dt}`}{t(T.sec)}</em>}
            </span>
          )}
          {disableSec != null && (
            <span className="pz-glance-chip is-warn">{t(G.controlSec)} <em>{disableSec}{t(T.sec)}</em></span>
          )}
          {readyUnused.length > 0 && (
            <span className="pz-glance-chip is-warn">{t(G.readyUnused)}: <b>{readyUnused.map((a) => N(a)).join(' · ')}</b></span>
          )}
          {topDmg && (
            <span className="pz-glance-chip">
              {N(topDmg.from)} · {topDmg.by === 'attack' ? t(T.attack) : N(topDmg.by)} <em>{Math.round(topDmg.value)}</em>
            </span>
          )}
        </div>
      </div>
    );
  }

  if (data.kind === 'fights' || data.kind === 'fight') {
    const myDead = typeof r.my_team?.deaths === 'number' ? r.my_team.deaths : typeof r.my_team_deaths === 'number' ? r.my_team_deaths : null;
    const enDead = typeof r.enemy?.deaths === 'number' ? r.enemy.deaths : typeof r.enemy_deaths === 'number' ? r.enemy_deaths : null;
    const gold = typeof r.my_team_gold_lead === 'number'
      ? r.my_team_gold_lead
      : typeof r.my_team_gold_lead_before === 'number'
        ? r.my_team_gold_lead_before
        : null;
    const absent: any[] = Array.isArray(r.my_team?.not_in_it) ? r.my_team.not_in_it.slice(0, 2) : [];
    const opener = r.opener && r.opener.hero ? r.opener : null;
    if (myDead == null && enDead == null && gold == null && absent.length === 0) return null;
    return (
      <div className="pz-glance" role="region" aria-label={t(G.label)}>
        <div className="pz-glance-row">
          {myDead != null && enDead != null && (
            <span className={`pz-glance-chip ${myDead > enDead ? 'is-enemy' : enDead > myDead ? 'is-good' : ''}`}>
              {r.clock && <><b>{r.clock}</b> · </>}{t(G.fightScore)} <b>{t(G.mine)} {myDead} : {t(G.theirs)} {enDead}</b>
            </span>
          )}
          {gold != null && (
            <span className="pz-glance-chip">{t(G.goldLead)} <em>{signed(gold)}</em></span>
          )}
          {opener && (
            <span className={`pz-glance-chip ${opener.side === 'enemy' ? 'is-enemy' : ''}`}>
              {t(T.fightOpener)}: {N(opener.hero)}{opener.by ? ` · ${opener.by === 'attack' ? t(T.attack) : N(opener.by)}` : ''}
            </span>
          )}
          {absent.length > 0 && (
            <span className="pz-glance-chip is-warn">
              {t(G.notInFight)}: {absent.map((h) => `${N(h.hero)}${h.respawn_in != null ? ` (${t(T.doing.dead)})` : ''}`).join(' · ')}
            </span>
          )}
        </div>
      </div>
    );
  }

  if (data.kind === 'lane') {
    const gap = r.how_the_lane_went?.gold_gap_by_source?.my_team_minus_enemy ?? null;
    const deaths = Array.isArray(r.my_deaths_before_10_00) ? r.my_deaths_before_10_00.length : null;
    const laneGold = r.lane_gold_at_10_00 ?? r.lane_gold_earned_before_10_00 ?? null;
    const laneDiff = laneGold && typeof laneGold.my_team === 'number' && typeof laneGold.enemy === 'number'
      ? laneGold.my_team - laneGold.enemy
      : null;
    if (!r.lane && gap == null && deaths == null && laneDiff == null) return null;
    return (
      <div className="pz-glance" role="region" aria-label={t(G.label)}>
        <div className="pz-glance-row">
          {r.lane && (
            <span className="pz-glance-chip">
              <b>{T.lane[r.lane] ? t(T.lane[r.lane]) : r.lane}</b>
              {r.lane_result && T.laneResult[r.lane_result] && <> · {t(T.laneResult[r.lane_result])}</>}
              {laneDiff != null && <em>{signed(laneDiff)}</em>}
            </span>
          )}
          {gap?.lane_creeps != null && (
            <span className={`pz-glance-chip ${gap.lane_creeps >= 0 ? 'is-good' : 'is-warn'}`}>
              {t(G.laneCreeps)} <em>{signed(gap.lane_creeps)}</em>
            </span>
          )}
          {gap?.hero_kills_and_assists != null && (
            <span className={`pz-glance-chip ${gap.hero_kills_and_assists >= 0 ? 'is-good' : 'is-enemy'}`}>
              {t(G.laneKills)} <em>{signed(gap.hero_kills_and_assists)}</em>
            </span>
          )}
          {deaths != null && deaths > 0 && (
            <span className="pz-glance-chip is-warn">{t(G.laneDeaths)} <em>{deaths}</em></span>
          )}
        </div>
      </div>
    );
  }

  if (data.kind === 'audit') {
    const total = typeof r.casts_total === 'number' ? r.casts_total : null;
    const readyDeaths = typeof r.deaths_with_it_ready_and_not_cast_total === 'number'
      ? r.deaths_with_it_ready_and_not_cast_total
      : Array.isArray(r.deaths_with_it_ready_and_not_cast)
        ? r.deaths_with_it_ready_and_not_cast.length
        : null;
    if (total == null && readyDeaths == null) return null;
    return (
      <div className="pz-glance" role="region" aria-label={t(G.label)}>
        <div className="pz-glance-row">
          {r.ability && <span className="pz-glance-chip"><b>{N(r.ability)}</b></span>}
          {total != null && <span className="pz-glance-chip">{t(G.castsTotal)} <em>{total}</em></span>}
          {readyDeaths != null && (
            <span className={`pz-glance-chip ${readyDeaths > 0 ? 'is-warn' : 'is-good'}`}>
              {t(G.diedReady)} <em>{readyDeaths}</em>
            </span>
          )}
        </div>
      </div>
    );
  }

  if (data.kind === 'pro_items') {
    const proItems: any[] = Array.isArray(r.mid_game_items?.items) ? r.mid_game_items.items.slice(0, 3) : [];
    const pubItems: any[] = proItems.length === 0 && Array.isArray(r.public_items_in_this_bracket?.items)
      ? r.public_items_in_this_bracket.items.slice(0, 3)
      : [];
    const items = proItems.length > 0 ? proItems : pubItems;
    if (items.length === 0) return null;
    const games = proItems.length > 0 ? r.mid_game_items?.pro_games : r.public_items_in_this_bracket?.public_games;
    const isDegradedProItems = r.read_from === 'opendota_parsed_only'
      || (Array.isArray(r.gaps) && r.gaps.some((g: any) => g?.topic === 'player_first_held'));
    return (
      <div className="pz-glance" role="region" aria-label={t(G.label)}>
        <div className="pz-glance-row">
          <span className="pz-glance-k">
            {proItems.length > 0 ? t(T.proShare) : t(T.pubItemGames)}{games != null ? ` · ${games}` : ''}
          </span>
          {items.map((it: any) => {
            const share = pct(it.share_of_pro_games ?? it.share_of_public_games);
            const held = typeof it?.player_first_held === 'string' && it.player_first_held ? it.player_first_held : null;
            const degraded = isDegradedProItems || (it != null && typeof it === 'object' && 'player_first_purchased' in it);
            const purchased = degraded && typeof it?.player_first_purchased === 'string' && it.player_first_purchased
              ? it.player_first_purchased
              : null;
            const timing = held ?? (purchased ? `${t(T.purchased)} ${purchased}` : degraded ? null : t(G.never));
            const tone = held || purchased ? 'is-good' : degraded ? '' : 'is-warn';
            return (
              <span key={it.item} className={`pz-glance-chip${tone ? ` ${tone}` : ''}`}>
                <b>{it.name ?? N(it.item)}</b>{share != null && <> {share}%</>}{timing && <> <em>{timing}</em></>}
              </span>
            );
          })}
        </div>
      </div>
    );
  }

  return null;
};
