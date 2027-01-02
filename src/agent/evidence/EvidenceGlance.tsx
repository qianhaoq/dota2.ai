import React from 'react';
import { teamGold } from './teamGold';
import type { EvidenceItem, EvidenceRecord } from '../api';
import { DotaAbilityIcon, DotaHeroMini, DotaItemIcon } from '../DotaAssetIcons';
import { pickLang, playerGotLabel, pretty, readerRecord, T, type Lang, type Tri } from './shared';

/**
 * Compact, zero-click inline typographic telemetry strip shown inside poster finding cards BEFORE
 * the reader opens full "Data" details. Every figure comes exclusively from the server-recomputed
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
  label: { en: 'Match data', zh: '本局实测数据', ru: 'Данные матча', es: 'Datos de la partida' },
  dmgSplit: { en: 'Damage in deaths', zh: '阵亡前承伤', ru: 'Урон перед смертями', es: 'Daño en muertes' },
  attacks: { en: 'Attacks', zh: '普攻', ru: 'Атаки', es: 'Ataques' },
  spells: { en: 'Spells', zh: '技能', ru: 'Способности', es: 'Habilidades' },
  kills: { en: 'kills', zh: '杀', ru: 'убийств', es: 'asesinatos' },
  items: { en: 'Your items', zh: '你的大件', ru: 'Ваши предметы', es: 'Tus objetos' },
  enemyGap: { en: 'Enemy mobility', zh: '敌方先手装', ru: 'Мобильность врага', es: 'Movilidad enemiga' },
  proVs: { en: 'Pros vs', zh: '职业对阵多出', ru: 'Профи против', es: 'Pros contra' },
  usually: { en: 'usually', zh: '平时', ru: 'обычно', es: 'normalmente' },
  never: { en: 'not built', zh: '未出', ru: 'не куплен', es: 'sin comprar' },
  fightScore: { en: 'Fight losses', zh: '团战阵亡', ru: 'Потери в драке', es: 'Bajas en pelea' },
  mine: { en: 'Us', zh: '我方', ru: 'Наши', es: 'Nosotros' },
  theirs: { en: 'Enemy', zh: '敌方', ru: 'Враги', es: 'Enemigo' },
  goldLead: { en: 'Gold lead', zh: '经济差', ru: 'Перевес золота', es: 'Ventaja de oro' },
  notInFight: { en: 'Absent', zh: '未参战', ru: 'Не в драке', es: 'Ausente' },
  laneDeaths: { en: 'Deaths <10m', zh: '10分前阵亡', ru: 'Смерти <10м', es: 'Muertes <10m' },
  laneCreeps: { en: 'Creeps', zh: '兵线', ru: 'Крипы', es: 'Creeps' },
  laneKills: { en: 'Kills/Assists', zh: '击杀助攻', ru: 'Убийства', es: 'Asesinatos/Asist.' },
  castsTotal: { en: 'Casts', zh: '施放', ru: 'Применения', es: 'Lanzamientos' },
  diedReady: { en: 'Deaths off cooldown, no cast logged', zh: '阵亡前冷却已好，未记录施放', ru: 'Без перезарядки и записи о применении', es: 'Muertes sin recarga ni lanzamiento registrado' },
  controlSec: { en: 'Controlled', zh: '吃控', ru: 'В контроле', es: 'Incapacitado' },
  killer: { en: 'Killed by', zh: '击杀者', ru: 'Убийца', es: 'Eliminado por' },
  readyUnused: { en: 'No cast logged', zh: '未记录施放', ru: 'Нет применения в логе', es: 'Sin lanzamiento registrado' },
} as const;

const pct = (v: unknown): number | null => (
  typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) : null
);

const signed = (v: number): string => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Math.round(v)).toLocaleString()}`;

const GlanceLine: React.FC<{ parts: React.ReactNode[] }> = ({ parts }) => {
  const valid = parts.filter(Boolean);
  if (valid.length === 0) return null;
  return (
    <p className="pz-glance-line">
      {valid.map((node, idx) => (
        <React.Fragment key={idx}>
          {idx > 0 && <span className="pz-glance-sep" aria-hidden="true">·</span>}
          {node}
        </React.Fragment>
      ))}
    </p>
  );
};

export const EvidenceGlance: React.FC<{ data: EvidenceRecord; lang: Lang }> = ({ data, lang }) => {
  const t = (b: Tri) => pickLang(b, lang);
  const r = readerRecord(data);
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

    const topParts: React.ReactNode[] = [];
    if (atkPct != null && splPct != null) {
      topParts.push(
        <span
          key="split"
          className="pz-glance-seg pz-glance-split"
          title={`${t(G.dmgSplit)}: ${t(G.attacks)} ${atkPct}% · ${t(G.spells)} ${splPct}%`}
        >
          <span className="pz-glance-k">{t(G.dmgSplit)}</span>
          <span className="pz-glance-bar" aria-hidden="true">
            <span className="is-atk" style={{ width: `${atkPct}%` }} />
            <span className="is-spl" style={{ width: `${splPct}%` }} />
          </span>
          <strong>{t(G.attacks)} {atkPct}%</strong>
          <span>{t(G.spells)} {splPct}%</span>
        </span>,
      );
    }
    if (topEnemy) {
      topParts.push(
        <span key="enemy" className="pz-glance-seg is-enemy">
          <DotaHeroMini heroKey={topEnemy.enemy} size="xs" />
          <strong>{N(topEnemy.enemy)}</strong>
          {topEnemy.kills_of_me != null && <> {topEnemy.kills_of_me} {t(G.kills)}</>}
          {topAtkPct != null && topSplPct != null && (
            <em>
              {' '}({topAtkPct >= topSplPct
                ? `${t(G.attacks)} ${topAtkPct}%`
                : `${t(G.spells)} ${topSplPct}%`})
            </em>
          )}
        </span>,
      );
    }
    if (enemyGap) {
      topParts.push(
        <span key="gap" className="pz-glance-seg is-warn">
          <span className="pz-glance-k">{t(G.enemyGap)}</span>{' '}
          <DotaHeroMini heroKey={enemyGap.enemy} size="xs" />
          <strong>{N(enemyGap.enemy)}</strong>{' '}
          <DotaItemIcon itemKey={enemyGap.item} size="xs" />
          {enemyGap.name} <em>{enemyGap.first_held}</em>
        </span>,
      );
    }

    const bottomParts: React.ReactNode[] = [];
    if (myItems.length > 0) {
      bottomParts.push(
        <span key="items" className="pz-glance-seg pz-glance-items">
          <span className="pz-glance-k">{t(G.items)}</span>{' '}
          {myItems.map((it, idx) => (
            <React.Fragment key={it.item ?? idx}>
              {idx > 0 && <span className="pz-glance-arrow" aria-hidden="true"> → </span>}
              <span className="pz-glance-item">
                <DotaItemIcon itemKey={it.item} size="xs" />
                <em>{it.first_held}</em> {it.name ?? N(it.item)}
              </span>
            </React.Fragment>
          ))}
        </span>,
      );
    }
    if (topProItem && proShare != null) {
      bottomParts.push(
        <span key="pro" className="pz-glance-seg is-good">
          {t(G.proVs)}{' '}
          <DotaHeroMini heroKey={topKillerPro.killer} size="xs" />
          {N(topKillerPro.killer)}:{' '}
          <DotaItemIcon itemKey={topProItem.item} size="xs" />
          <strong>{topProItem.name} {proShare}%</strong>
          {proBase != null && <> ({t(G.usually)} {proBase}%)</>}
          {dispelNames.length > 0 && <> · {t(T.buildDispels)} {dispelNames.join('/')}</>}
          {' '}<em>{playerGotLabel(topProItem, t(T.purchased), t(G.never))}</em>
        </span>,
      );
    }

    return (
      <div className="pz-glance" role="region" aria-label={t(G.label)}>
        <GlanceLine parts={topParts} />
        <GlanceLine parts={bottomParts} />
      </div>
    );
  }

  if (data.kind === 'death') {
    const gap = Array.isArray(r.initiation_gap_closers) && r.initiation_gap_closers.length > 0 ? r.initiation_gap_closers[0] : null;
    const topDmg = Array.isArray(r.damage_taken) && r.damage_taken.length > 0 ? r.damage_taken[0] : null;
    const readyUnused: string[] = Array.isArray(r.ready_not_cast) ? r.ready_not_cast.slice(0, 2) : [];
    const disableSec = typeof r.disable_seconds_in_window === 'number' && r.disable_seconds_in_window > 0 ? r.disable_seconds_in_window : null;
    if (!r.killer && !gap && !topDmg && disableSec == null && readyUnused.length === 0) return null;

    const parts: React.ReactNode[] = [];
    if (r.killer) {
      parts.push(
        <span key="killer" className="pz-glance-seg is-enemy">
          {r.clock && <><strong>{r.clock}</strong>{' '}</>}{t(G.killer)}{' '}
          <DotaHeroMini heroKey={r.killer} size="xs" />
          <strong>{N(r.killer)}</strong>
        </span>,
      );
    }
    if (gap) {
      parts.push(
        <span key="gap" className="pz-glance-seg is-warn">
          <DotaHeroMini heroKey={gap.by} size="xs" />
          {N(gap.by)}{' '}
          {gap.via !== 'distance_jump' && <DotaAbilityIcon abilityKey={gap.via} size="xs" />}
          {gap.via === 'distance_jump' ? t(T.distanceJump) : N(gap.via)}
          {typeof gap.dt === 'number' && <> <em>{gap.dt < 0 ? `−${Math.abs(gap.dt)}` : `+${gap.dt}`}{t(T.sec)}</em></>}
        </span>,
      );
    }
    if (disableSec != null) {
      parts.push(
        <span key="cc" className="pz-glance-seg is-warn">
          {t(G.controlSec)} <em>{disableSec}{t(T.sec)}</em>
        </span>,
      );
    }
    if (readyUnused.length > 0) {
      const colon = lang === 'zh' ? '：' : ': ';
      const listSep = lang === 'zh' ? '、' : ', ';
      parts.push(
        <span key="unused" className="pz-glance-seg is-warn">
          {t(G.readyUnused)}{colon}
          <strong>
            {readyUnused.map((a, idx) => (
              <React.Fragment key={a}>
                {idx > 0 && listSep}
                <span className="pz-glance-inline-token">
                  <DotaAbilityIcon abilityKey={a} size="xs" />
                  {N(a)}
                </span>
              </React.Fragment>
            ))}
          </strong>
        </span>,
      );
    }
    if (topDmg) {
      parts.push(
        <span key="dmg" className="pz-glance-seg">
          <DotaHeroMini heroKey={topDmg.from} size="xs" />
          {N(topDmg.from)}{' '}
          {topDmg.by !== 'attack' && <DotaAbilityIcon abilityKey={topDmg.by} size="xs" />}
          {topDmg.by === 'attack' ? t(T.attack) : N(topDmg.by)} <em>{Math.round(topDmg.value)}</em>
        </span>,
      );
    }
    return (
      <div className="pz-glance" role="region" aria-label={t(G.label)}>
        <GlanceLine parts={parts} />
      </div>
    );
  }

  if (data.kind === 'fights' || data.kind === 'fight') {
    if (data.subject_side === null) return null;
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

    const parts: React.ReactNode[] = [];
    if (myDead != null && enDead != null) {
      parts.push(
        <span key="score" className={`pz-glance-seg ${myDead > enDead ? 'is-enemy' : enDead > myDead ? 'is-good' : ''}`}>
          {r.clock && <><strong>{r.clock}</strong>{' '}</>}{t(G.fightScore)} <strong>{t(G.mine)} {myDead} : {t(G.theirs)} {enDead}</strong>
        </span>,
      );
    }
    if (gold != null) {
      parts.push(
        <span key="gold" className="pz-glance-seg">
          {r.gold_sample ? teamGold(gold, lang, r.gold_sample) : <>{t(G.goldLead)} <em>{signed(gold)}</em></>}
        </span>,
      );
    }
    if (opener) {
      parts.push(
        <span key="opener" className={`pz-glance-seg ${opener.side === 'enemy' ? 'is-enemy' : ''}`}>
          {t(T.fightOpener)}:{' '}
          <DotaHeroMini heroKey={opener.hero} size="xs" />
          {N(opener.hero)}
          {opener.by ? (
            <>
              {' ('}
              {opener.by !== 'attack' && <DotaAbilityIcon abilityKey={opener.by} size="xs" />}
              {opener.by === 'attack' ? t(T.attack) : N(opener.by)}
              {')'}
            </>
          ) : ''}
        </span>,
      );
    }
    if (absent.length > 0) {
      parts.push(
        <span key="absent" className="pz-glance-seg is-warn">
          {t(G.notInFight)}:{' '}
          {absent.map((h, idx) => (
            <React.Fragment key={h.hero ?? idx}>
              {idx > 0 && ', '}
              <span className="pz-glance-inline-token">
                <DotaHeroMini heroKey={h.hero} size="xs" />
                {N(h.hero)}{h.respawn_in != null ? ` (${t(T.doing.dead)})` : ''}
              </span>
            </React.Fragment>
          ))}
        </span>,
      );
    }
    return (
      <div className="pz-glance" role="region" aria-label={t(G.label)}>
        <GlanceLine parts={parts} />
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

    const parts: React.ReactNode[] = [];
    if (r.lane) {
      parts.push(
        <span key="lane" className="pz-glance-seg">
          {r.hero && <>{N(r.hero)} · </>}<strong>{T.lane[r.lane] ? t(T.lane[r.lane]) : r.lane}</strong>
          {r.lane_result && T.laneResult[r.lane_result] && <> {t(T.laneResult[r.lane_result])}</>}
          {laneDiff != null && <> <em>{signed(laneDiff)}</em></>}
        </span>,
      );
    }
    if (gap?.lane_creeps != null) {
      parts.push(
        <span key="creeps" className={`pz-glance-seg ${gap.lane_creeps >= 0 ? 'is-good' : 'is-warn'}`}>
          {t(G.laneCreeps)} <em>{signed(gap.lane_creeps)}</em>
        </span>,
      );
    }
    if (gap?.hero_kills_and_assists != null) {
      parts.push(
        <span key="kills" className={`pz-glance-seg ${gap.hero_kills_and_assists >= 0 ? 'is-good' : 'is-enemy'}`}>
          {t(G.laneKills)} <em>{signed(gap.hero_kills_and_assists)}</em>
        </span>,
      );
    }
    if (deaths != null && deaths > 0) {
      parts.push(
        <span key="deaths" className="pz-glance-seg is-warn">
          {t(G.laneDeaths)} <em>{deaths}</em>
        </span>,
      );
    }
    return (
      <div className="pz-glance" role="region" aria-label={t(G.label)}>
        <GlanceLine parts={parts} />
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

    const parts: React.ReactNode[] = [];
    if (r.ability) {
      parts.push(
        <span key="ab" className="pz-glance-seg">
          <DotaAbilityIcon abilityKey={r.ability} size="xs" />
          <strong>{N(r.ability)}</strong>
        </span>,
      );
    }
    if (total != null) parts.push(<span key="total" className="pz-glance-seg">{t(G.castsTotal)} <em>{total}</em></span>);
    if (readyDeaths != null) {
      parts.push(
        <span key="ready" className="pz-glance-seg">
          {t(G.diedReady)} <em>{readyDeaths}</em>
        </span>,
      );
    }
    return (
      <div className="pz-glance" role="region" aria-label={t(G.label)}>
        <GlanceLine parts={parts} />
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

    const parts: React.ReactNode[] = [
      <span key="head" className="pz-glance-k">
        {proItems.length > 0 ? t(T.proShare) : t(T.pubItemGames)}{games != null ? ` (${games})` : ''}
      </span>,
      ...items.map((it: any) => {
        const share = pct(it.share_of_pro_games ?? it.share_of_public_games);
        const held = typeof it?.player_first_held === 'string' && it.player_first_held ? it.player_first_held : null;
        const degraded = isDegradedProItems || (it != null && typeof it === 'object' && 'player_first_purchased' in it);
        const purchased = degraded && typeof it?.player_first_purchased === 'string' && it.player_first_purchased
          ? it.player_first_purchased
          : null;
        const timing = held ?? (purchased ? `${t(T.purchased)} ${purchased}` : degraded ? null : t(G.never));
        const tone = held || purchased ? 'is-good' : degraded ? '' : 'is-warn';
        return (
          <span key={it.item} className={`pz-glance-seg${tone ? ` ${tone}` : ''}`}>
            <DotaItemIcon itemKey={it.item} size="xs" />
            <strong>{it.name ?? N(it.item)}</strong>{share != null && <> {share}%</>}{timing && <> <em>{timing}</em></>}
          </span>
        );
      }),
    ];

    return (
      <div className="pz-glance" role="region" aria-label={t(G.label)}>
        <GlanceLine parts={parts} />
      </div>
    );
  }

  return null;
};
