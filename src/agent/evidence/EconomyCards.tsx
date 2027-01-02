import React from 'react';
import { Distances } from './Distances';
import { DotaAbilityIcon, DotaHeroMini, DotaItemIcon } from '../DotaAssetIcons';
import { Bar, buildingLabel, playerGotLabel, pretty, SIDE_CLASS, T, windowLabel, type EvidenceRenderCtx, type Tri } from './shared';

type EconSegTone = 'lane' | 'neutral' | 'kills' | 'objectives' | 'other';
interface EconSeg {
  key: string;
  label: string;
  amount: number;
  pct: number;
  tone: EconSegTone;
}

const GOLD_SOURCE_ORDER: Array<[string, EconSegTone]> = [
  ['lane_creeps', 'lane'],
  ['neutrals', 'neutral'],
  ['hero_kills_and_assists', 'kills'],
  ['buildings', 'objectives'],
  ['roshan_and_tormentor', 'objectives'],
  ['bounty_runes', 'other'],
  ['other', 'other'],
];

function EconBreakdownBar({
  title,
  segments,
  lostOnDying,
  t,
  testId,
}: {
  title: string;
  segments: EconSeg[];
  lostOnDying?: number | null;
  t: (b: Tri) => string;
  testId: string;
}) {
  const visible = segments.filter((s) => s.amount > 0 && s.pct > 0);
  if (visible.length === 0) return null;
  const aria = `${title}: ${visible.map((s) => `${s.label} ${s.pct}%`).join(', ')}`;
  return (
    <div className="ag-econ-breakdown" data-testid={testId}>
      <p className="ag-rec-sub">{title}</p>
      <div className="ag-econ-bar" role="img" aria-label={aria}>
        {visible.map((s) => (
          <span
            key={s.key}
            className={`ag-econ-seg is-${s.tone}`}
            style={{ width: `${s.pct}%` }}
            title={`${s.label}: ${s.pct}% (${s.amount.toLocaleString()})`}
          />
        ))}
      </div>
      <p className="ag-rec-line ag-econ-legend">
        {visible.map((s) => (
          <span key={s.key} className="ag-chip ag-econ-chip">
            <span className={`ag-econ-dot is-${s.tone}`} aria-hidden="true" />
            {s.label} <em>{s.pct}% · {s.amount.toLocaleString()}</em>
          </span>
        ))}
        {typeof lostOnDying === 'number' && Number.isFinite(lostOnDying) && lostOnDying !== 0 && (
          <span className="ag-chip is-warn">
            {t(T.fmLostOnDying)} <em>−{Math.abs(Math.round(lostOnDying)).toLocaleString()}</em>
          </span>
        )}
      </p>
    </div>
  );
}

function buildGoldSourceSegments(src: Record<string, any> | null | undefined, t: (b: Tri) => string): EconSeg[] {
  if (!src || typeof src !== 'object') return [];
  const raw = GOLD_SOURCE_ORDER
    .map(([key, tone]) => ({
      key,
      tone,
      amount: typeof src[key] === 'number' && Number.isFinite(src[key]) && src[key] > 0 ? Math.round(src[key]) : 0,
    }))
    .filter((x) => x.amount > 0);
  const total = raw.reduce((acc, x) => acc + x.amount, 0);
  if (!(total > 0)) return [];
  return raw.map((x) => ({
    key: x.key,
    label: T.fmGoldSources[x.key] ? t(T.fmGoldSources[x.key]) : pretty(x.key),
    amount: x.amount,
    pct: Math.max(1, Math.round((x.amount / total) * 100)),
    tone: x.tone,
  }));
}

function buildFarmSplitSegments(split: Record<string, any> | null | undefined, t: (b: Tri) => string): EconSeg[] {
  if (!split || typeof split !== 'object') return [];
  const lane = typeof split.lane_creeps === 'number' && Number.isFinite(split.lane_creeps) && split.lane_creeps > 0 ? Math.round(split.lane_creeps) : 0;
  const neutrals = typeof split.neutrals === 'number' && Number.isFinite(split.neutrals) && split.neutrals > 0 ? Math.round(split.neutrals) : 0;
  const total = lane + neutrals;
  if (!(total > 0)) return [];
  const lanePct = typeof split.lane_share_pct === 'number' && Number.isFinite(split.lane_share_pct)
    ? Math.round(split.lane_share_pct)
    : Math.round((lane / total) * 100);
  const neutralPct = typeof split.neutral_share_pct === 'number' && Number.isFinite(split.neutral_share_pct)
    ? Math.round(split.neutral_share_pct)
    : 100 - lanePct;
  return [
    { key: 'lane_creeps', label: t(T.fmGoldSources.lane_creeps), amount: lane, pct: lanePct, tone: 'lane' },
    { key: 'neutrals', label: t(T.fmGoldSources.neutrals), amount: neutrals, pct: neutralPct, tone: 'neutral' },
  ];
}

export function renderEconomyCard({ data, r, lang, t, N, clockLink }: EvidenceRenderCtx): React.ReactElement | null {
  const medianSuffix = (i: any) => (Number.isInteger(i?.median_minute) ? ` · ${t(T.pubItemMedian)} ${i.median_minute}${t(T.minShort)}` : '');
  if (data.kind === 'item') {
    const isEnemyCourier = Array.isArray(r.enemy_team_courier_deaths_during_delivery);
    const courierDeaths = Array.isArray(r.my_team_courier_deaths_during_delivery)
      ? r.my_team_courier_deaths_during_delivery
      : Array.isArray(r.enemy_team_courier_deaths_during_delivery)
        ? r.enemy_team_courier_deaths_during_delivery
        : [];
    return (
      <div className="ag-rec">
        {/* An upgrade used up on pickup (Aghanim's Shard) never sat in a slot: its record is its purchase. */}
        {r.first_held
          ? <p className="ag-rec-head"><b>{r.first_held.clock}</b> · <DotaItemIcon itemKey={r.item} size="sm" /> {N(r.item)} · {t(T.firstHeld)}</p>
          : r.first_purchased
            ? <p className="ag-rec-head"><b>{r.first_purchased.clock}</b> · <DotaItemIcon itemKey={r.item} size="sm" /> {N(r.item)} · {t(T.purchased)}</p>
            : <p className="ag-rec-head"><b>{r.granted_by_tormentor?.clock}</b> · <DotaItemIcon itemKey={r.item} size="sm" /> {N(r.item)} · {t(T.logKind.tormentor_kill)}</p>}
        {r.first_held && (r.first_purchased || (typeof r.delivery_delay_seconds === 'number' && r.delivery_delay_seconds > 0)) && (
          <p className="ag-rec-line">
            {r.first_purchased && (
              <span className="ag-chip">
                {t(T.purchased)} <em>{r.first_purchased.clock}</em>
                {r.first_purchased.source && T.purchaseSource[r.first_purchased.source] && ` · ${t(T.purchaseSource[r.first_purchased.source])}`}
              </span>
            )}
            {typeof r.delivery_delay_seconds === 'number' && r.delivery_delay_seconds > 0 && (
              <span className={`ag-chip ${courierDeaths.length > 0 ? 'is-warn' : ''}`}>
                {t(T.deliveryDelay)} <em>+{r.delivery_delay_seconds}{t(T.sec)}</em>
              </span>
            )}
          </p>
        )}
        {courierDeaths.length > 0 && (
          <p className="ag-rec-line">
            <span>{t(isEnemyCourier ? T.enemyCourierDiedDuringDelivery : T.courierDiedDuringDelivery)}</span>
            {courierDeaths.map((d: any, i: number) => (
              <span key={`${d.clock}-${i}`} className="ag-chip is-warn">
                {d.clock}{d.killed_by ? ` ← ${N(d.killed_by)}` : ''}
              </span>
            ))}
          </p>
        )}
      </div>
    );
  }
  if (data.kind === 'item_impact') {
    const hasItems = Array.isArray(r.items);
    const items: any[] = hasItems ? r.items : [];
    const fmtDelta = (sec: number) => {
      const abs = Math.abs(sec);
      const clock = abs >= 60 ? `${Math.floor(abs / 60)}m${String(abs % 60).padStart(2, '0')}${t(T.sec)}` : `${abs}${t(T.sec)}`;
      return sec < 0 ? `-${clock} · ${t(T.itemImpactBefore)}` : `+${clock} · ${t(T.itemImpactAfter)}`;
    };
    const kindLabel = (k: string) => (T.itemImpactCounterKind[k] ? t(T.itemImpactCounterKind[k]) : pretty(k));
    return (
      <div className="ag-rec">
        <p className="ag-rec-head"><DotaHeroMini heroKey={r.hero} size="sm" /> <b>{N(r.hero)}</b> · {t(T.itemImpactTitle)}{r.data_patch && <> · {r.data_patch}</>}</p>
        {!hasItems && <p className="ag-rec-note">{t(T.itemImpactNoInventory)}</p>}
        {r.has_item_uses === false && <p className="ag-rec-note">{t(T.itemImpactNoUses)}</p>}
        {r.has_item_uses !== false && r.has_target_data === false && <p className="ag-rec-note">{t(T.itemImpactNoTargets)}</p>}
        {hasItems && r.has_target_data === true && r.counter_responses_within_5s_by_item === null && (
          <p className="ag-rec-note">{t(T.itemImpactNoModifiers)}</p>
        )}
        {hasItems && items.some((it: any) => it.enemy_counter_items_window === null) && (
          <p className="ag-rec-note">{t(T.itemImpactNoEnemyItems)}</p>
        )}
        {hasItems && items.length === 0 && <p className="ag-rec-note">{t(T.itemImpactNoItems)}</p>}
        {items.map((it: any) => (
          <div key={it.item} className="ag-rec-block">
            <p className="ag-rec-line">
              <span className="ag-chip is-me"><DotaItemIcon itemKey={it.item} size="xs" /><b>{it.first_held}</b> · {it.name ?? N(it.item)}</span>
              {it.uses_total != null && <span className="ag-chip"><em>{it.uses_total}</em> {t(T.itemImpactUses)}</span>}
              {'passive_triggers_total' in it && (
                it.passive_triggers_total == null ? (
                  <span className="ag-chip">{t(T.itemImpactPassiveUnknown)}</span>
                ) : (
                  <span className={`ag-chip ${it.passive_triggers_total > 0 ? 'is-good' : ''}`}>
                    <em>{it.passive_triggers_total}</em> {t(T.itemImpactPassiveTriggers)}
                  </span>
                )
              )}
              {typeof it.passive_triggers_matched_to_an_enemy_cast === 'number' && (
                <span className="ag-chip">{t(T.itemImpactPassiveMatched)} <em>{it.passive_triggers_matched_to_an_enemy_cast}</em></span>
              )}
              {typeof it.passive_triggers_matched_to_reflected_my_cast === 'number' && it.passive_triggers_matched_to_reflected_my_cast > 0 && (
                <span className="ag-chip">{t(T.itemImpactPassiveReflected)} <em>{it.passive_triggers_matched_to_reflected_my_cast}</em></span>
              )}
              {it.enemy_targeted_casts_on_me && typeof it.enemy_targeted_casts_on_me === 'object' && (
                <span className="ag-chip">
                  {t(T.itemImpactTargetedOnMe)}{' '}
                  <em>
                    {t(T.itemImpactBeforeAfter)
                      .replace('{a}', String(it.enemy_targeted_casts_on_me.before_item))
                      .replace('{b}', String(it.enemy_targeted_casts_on_me.after_item))}
                  </em>
                </span>
              )}
              {it.uses_on_enemy_heroes != null && (it.active_role !== 'self_or_ally' || it.uses_on_enemy_heroes > 0) && (
                <span className="ag-chip">{t(T.itemImpactOnEnemies)} <em>{it.uses_on_enemy_heroes}</em></span>
              )}
              {typeof it.uses_on_illusions === 'number' && it.uses_on_illusions > 0 && (
                <span className="ag-chip">{t(T.itemImpactOnIllusions)} <em>{it.uses_on_illusions}</em></span>
              )}
              {it.target_died_within_10s != null && (it.active_role !== 'self_or_ally' || it.target_died_within_10s > 0) && (
                <span className={`ag-chip ${it.target_died_within_10s > 0 ? 'is-good' : ''}`}>
                  {t(T.itemImpactKills10s)} <em>{it.target_died_within_10s}</em>
                </span>
              )}
            </p>
            {Array.isArray(it.passive_triggers) && it.passive_triggers.length > 0 && (
              <p className="ag-rec-line">
                <span>{t(T.itemImpactPassiveLog)}</span>
                {it.passive_triggers.slice(0, 12).map((tr: any, idx: number) => (
                  <span key={`${tr.clock}-${idx}`} className="ag-chip">
                    <b>{tr.clock}</b>{' '}
                    {tr.enemy_cast_on_me
                      ? `${N(tr.enemy_cast_on_me.by)} · ${tr.enemy_cast_on_me.ability ? N(tr.enemy_cast_on_me.ability) : N(tr.enemy_cast_on_me.item)}`
                      : tr.reflected_my_cast
                        ? `${N(tr.reflected_my_cast.reflected_by_modifier)} (${N(tr.reflected_my_cast.target)} ← ${tr.reflected_my_cast.ability ? N(tr.reflected_my_cast.ability) : N(tr.reflected_my_cast.item)})`
                        : t(T.itemImpactPassiveUnmatched)}
                  </span>
                ))}
              </p>
            )}
            {Array.isArray(it.target_counter_responses_within_5s) && it.target_counter_responses_within_5s.length > 0 && (
              <p className="ag-rec-line">
                <span>{t(T.itemImpactResponses5s)}</span>
                {it.target_counter_responses_within_5s.slice(0, 8).map((ev: any, idx: number) => {
                  const who = ev.by === 'target' ? N(ev.target) : `${N(ev.by)} → ${N(ev.target)}`;
                  const resp = ev.response_name ?? (ev.response_item ? N(ev.response_item) : N(ev.response_modifier));
                  const castNote = ev.cast_on == null
                    ? ` · ${t(T.itemImpactCastOnUnknown)}`
                    : T.itemImpactCastOn[ev.cast_on]
                      ? ` · ${t(T.itemImpactCastOn[ev.cast_on])}`
                      : ` · ${N(ev.cast_on)}`;
                  return (
                    <span key={`${ev.clock}-${idx}`} className="ag-chip is-warn">
                      <b>{ev.clock}</b> {who} · {resp} <em>(+{ev.dt_seconds}{t(T.sec)}{castNote})</em>
                    </span>
                  );
                })}
              </p>
            )}
            {Array.isArray(it.enemy_counter_items_window) && it.enemy_counter_items_window.length > 0 && (
              <p className="ag-rec-line">
                <span>{t(T.itemImpactCountersWin)}</span>
                {it.enemy_counter_items_window.slice(0, 8).map((c: any, idx: number) => (
                  <span key={`${c.enemy}-${c.item}-${idx}`} className="ag-chip is-enemy">
                    <DotaHeroMini heroKey={c.enemy} size="xs" />
                    {N(c.enemy)} · <DotaItemIcon itemKey={c.item} size="xs" />{c.name ?? N(c.item)} <em>{c.enemy_first_held} ({fmtDelta(c.seconds_after_my_item)})</em>
                    {Array.isArray(c.counter_kinds) && c.counter_kinds.length > 0 && ` · ${c.counter_kinds.map(kindLabel).join(' / ')}`}
                  </span>
                ))}
              </p>
            )}
          </div>
        ))}
      </div>
    );
  }
  if (data.kind === 'farm') {
    // Individual post-10:00 idle stretch (`farm:<hero>:i<n>`).
    if (typeof r.from === 'string' && typeof r.to === 'string' && typeof r.duration_s === 'number') {
      return (
        <div className="ag-rec">
          <p className="ag-rec-head"><b>{r.from}–{r.to}</b> · {t(T.fmIdleStretch)}</p>
          <p className="ag-rec-line">
            <span className="ag-chip is-warn">{r.duration_s}{t(T.sec)}</span>
            {r.dominant_region && <span className="ag-chip">{N(r.dominant_region)}</span>}
          </p>
        </div>
      );
    }
    // One building the team took.
    if (r.building) {
      const defending = data.subject_side === 'enemy';
      const near = r.enemy_heroes_near_your_team;
      return (
        <div className="ag-rec">
          <p className="ag-rec-head"><b>{clockLink && r.clock ? clockLink(r.clock, r) : r.clock}</b> · {buildingLabel(r.building, lang)}</p>
          {data.subject_side !== null && <>
            <p className="ag-rec-line">
              {r.sample_clock && <span>{t(T.positionSample)} · {r.sample_clock}</span>}
              <span className="ag-chip">{t(defending ? T.fmAllyAlive : T.fmAlive)} <em>{r.enemy_heroes_alive ?? t(T.fmUnknown)}</em></span>
            </p>
            <p className="ag-rec-line"><span>{t(defending ? T.fmNearEnemy : T.fmNear)}</span>
              {near == null ? <span className="ag-chip">{t(T.fmUnknown)}</span> : near.length
                ? near.map((h: string) => <span key={h} className={defending ? 'ag-chip is-ally' : 'ag-chip is-enemy'}>{N(h)}</span>)
                : <span className="ag-chip">{t(T.fmNobody)}</span>}
            </p>
          </>}
          <Distances t={t} N={N} clockLink={clockLink} actor={r.hero}
            columns={[{ label:t(T.positionSample), sample:r.positions_from_me_at_fall }]} />
        </div>
      );
    }
    const gained: Record<string, number | null> | undefined = r.gained ?? r.gained_over_the_game;
    const most = r.gained_most ?? r.gained_most_over_the_game;
    const goldSourceSegments = buildGoldSourceSegments(r.gold_by_source?.my_team, t);
    const splitObj = r.my_farm_gold_split_after_10_00 ?? r.my_farm_gold_split ?? null;
    const farmSplitSegments = buildFarmSplitSegments(splitObj, t);
    const splitTitle = r.my_farm_gold_split_after_10_00 ? t(T.fmSplitAfter10) : t(T.fmSplitTitle);
    const hasFarmDiagChips = r.farm_zones_after_10_00?.safe_farm_pct != null
      || typeof r.core_farm_overlap_seconds === 'number'
      || (typeof r.total_gold_lost_on_dying === 'number' && goldSourceSegments.length === 0);
    return (
      <div className="ag-rec">
        <p className="ag-rec-head">{r.clock ? <b>{r.clock}</b> : N(r.hero)}{r.ahead ? ` · ${t(r.ahead === 'my_team' ? T.winOurs : T.winTheirs)}` : ''}{r.money ? ` · ${t(r.money === 'replay_net_worth' ? T.fmNw : T.fmGold)}` : ''}</p>
        {gained && (
          <div className="ag-lane-scroll" tabIndex={0}>
            <table className="ag-lane">
              <thead><tr><th scope="col" />{gained ? <th scope="col">{t(T.fmGained)}</th> : null}{r.last_hits ? <th scope="col">{t(T.fmLh)}</th> : null}</tr></thead>
              <tbody>
                {Object.entries(gained).sort((a, b) => (b[1] ?? -1) - (a[1] ?? -1)).map(([h, v]) => (
                  <tr key={h} className={most && (most.my_team === h || most.enemy === h) ? 'is-me' : ''}>
                    <th scope="row">{N(h)}</th><td>{v ?? '–'}</td>{r.last_hits ? <td>{r.last_hits[h] ?? '–'}</td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {most && <p className="ag-rec-line"><span>{t(T.fmMost)}</span>{most.my_team && <span className="ag-chip is-ally">{N(most.my_team)}</span>}{most.enemy && <span className="ag-chip is-enemy">{N(most.enemy)}</span>}</p>}
        {goldSourceSegments.length > 0 && (
          <EconBreakdownBar
            title={t(T.fmGoldBreakdown)}
            segments={goldSourceSegments}
            lostOnDying={r.gold_by_source?.my_team?.lost_on_dying ?? null}
            t={t}
            testId="gold-source-breakdown"
          />
        )}
        {farmSplitSegments.length > 0 && (
          <EconBreakdownBar
            title={splitTitle}
            segments={farmSplitSegments}
            t={t}
            testId="farm-split-breakdown"
          />
        )}
        {hasFarmDiagChips && (
          <p className="ag-rec-line">
            {r.farm_zones_after_10_00?.safe_farm_pct != null && (
              <span className="ag-chip">
                {t(T.fmSafeFarm)} <em>{r.farm_zones_after_10_00.safe_farm_pct}%</em>
                {r.farm_zones_after_10_00.enemy_half_pct != null ? ` · ${t(T.fmEnemyHalfFarm)} ${r.farm_zones_after_10_00.enemy_half_pct}%` : ''}
              </span>
            )}
            {typeof r.core_farm_overlap_seconds === 'number' && (
              <span className={`ag-chip ${r.core_farm_overlap_seconds >= 90 ? 'is-warn' : ''}`}>
                {t(T.fmCoreOverlap)} <em>{r.core_farm_overlap_seconds}{t(T.sec)}</em>
              </span>
            )}
            {typeof r.total_gold_lost_on_dying === 'number' && goldSourceSegments.length === 0 && (
              <span className="ag-chip is-warn">
                {t(T.fmLostOnDying)} <em>−{Math.abs(Math.round(r.total_gold_lost_on_dying)).toLocaleString()}</em>
              </span>
            )}
          </p>
        )}
        {r.my_idle_stretches_after_10_00?.total_seconds != null && (
          <p className="ag-rec-line">
            <span className="ag-chip">{t(T.fmIdleTotal)} <em>{r.my_idle_stretches_after_10_00.total_seconds}{t(T.sec)}</em></span>
          </p>
        )}
        {r.buildings_your_team_took_total != null && !gained && <p className="ag-rec-line"><span className="ag-chip">{t(T.winTook)} <em>{r.buildings_your_team_took_total}</em></span></p>}
      </div>
    );
  }
  if (data.kind === 'build') {
    const pc = (v: number) => `${Math.round(v * 100)}%`;
    const why = (list: string[]) => (list.length ? list : ['not_classified']).map((p) => (T.purpose[p] ? t(T.purpose[p]) : pretty(p))).join(' · ');
    // Reuse the same opponent order as the counter-items below. A blank
    // split means there was no reliable cut at the recorded arrival.
    const arrivals = r.my_big_items_in_order.map((i: any) => {
      if (!i?.first_held || i.consumed_on_pickup || !i.killed_by_before_first_held || !Array.isArray(r.answers_to_top_killers)) return null;
      const splits = r.answers_to_top_killers.flatMap((opponent: any) => {
        const killer = opponent?.killer, total = opponent?.kills_of_me;
        const n = i.killed_by_before_first_held[killer];
        if (!killer || !Number.isSafeInteger(n) || !Number.isSafeInteger(total) || total !== r.killed_by?.[killer] ||
            n < 0 || n > total || total <= 0) return [];
        return <span key={killer} className="ag-inline-asset" role="img"
          aria-label={N(killer) + ' · ' + t(T.beforeHeld) + ' ' + n + '/' + total}>
          <DotaHeroMini heroKey={killer} size="xs" /> {n}/{total}
        </span>;
      });
      return splits.length ? <div className="ag-rec-note" title={t(T.beforeHeld)}>{splits}</div> : null;
    });
    const COUNTER_WAY_ORDER = [
      'disarms_target',
      'target_cannot_act',
      'physical_immunity',
      'makes_a_unit_invulnerable',
      'spell_immunity',
      'breaks_passives',
      'silences_target',
      'moves_a_unit',
    ] as const;
    const counterSummary = (x: any): string | null => {
      const how = Array.isArray(x?.how) ? (x.how as string[]) : [];
      const primary = COUNTER_WAY_ORDER.find((w) => how.includes(w));
      const dispelNames: string[] = [];
      for (const list of [x?.their_effects_it_removes, x?.dispellable_enemy_buffs]) {
        if (!Array.isArray(list)) continue;
        for (const item of list) {
          const nm = typeof item?.name === 'string' ? item.name.trim() : '';
          if (nm && !dispelNames.includes(nm)) dispelNames.push(nm);
        }
      }
      const parts: string[] = [];
      if (primary && T.buildCounterWay[primary]) {
        const dur = typeof x?.lasts_seconds === 'number' && Number.isFinite(x.lasts_seconds) ? `${x.lasts_seconds}${t(T.sec)} ` : '';
        parts.push(`${dur}${t(T.buildCounterWay[primary])}`);
      }
      if (dispelNames.length > 0) {
        parts.push(`${t(T.buildDispels)} ${dispelNames.slice(0, 2).join(lang === 'zh' ? '、' : ', ')}`);
      } else if (!parts.length && (how.includes('removes_their_buffs') || (x?.applies_dispel && x?.dispel_lands_on === 'an_enemy_target'))) {
        parts.push(t(T.buildCounterWay.applies_a_dispel));
      }
      return parts.length ? parts.join(' · ') : null;
    };
    const d = r.damage_in_my_deaths;
    return (
      <div className="ag-rec">
        {r.data_patch && <p className="ag-rec-sub">{t(T.dataPatch)} {r.data_patch}</p>}
        {d ? (
          <>
            <p className="ag-rec-line"><span>{t(T.buildDamage)}</span><span className="ag-chip">{t(T.buildAttacks)} <em>{pc(d.share_from_enemy_attacks)}</em></span><span className="ag-chip">{t(T.buildSpells)} <em>{pc(d.share_from_enemy_abilities_and_items)}</em></span></p>
            {Array.isArray(d.by_enemy) && d.by_enemy.length > 0 && (
              <p className="ag-rec-line">{d.by_enemy.slice(0, 5).map((e: any) => <span key={e.enemy} className="ag-chip is-enemy"><DotaHeroMini heroKey={e.enemy} size="xs" />{N(e.enemy)} · {e.kills_of_me} {t(T.buildKills)} <em>{t(T.buildAttacks)} {pc(e.share_from_their_attacks)} · {t(T.buildSpells)} {pc(e.share_from_their_abilities_and_items)}</em></span>)}</p>
            )}
          </>
        ) : (
          <p className="ag-rec-sub">{t(T.buildDamage)}: {t(T.states.unknown)}</p>
        )}
        {r.my_big_items_in_order.length > 0 && (
          <div className="ag-lane-scroll" tabIndex={0}>
            <table className="ag-lane">
              <caption className="ag-rec-sub">{t(T.buildItems)}
                {arrivals.some(Boolean) && <> · {t(T.beforeHeld)}</>}
              </caption>
              <thead><tr>{T.buildCols[lang].map((c) => <th key={c} scope="col">{c}</th>)}</tr></thead>
              <tbody>{r.my_big_items_in_order.map((i: any, index: number) => (
                <tr key={i.item}>
                  <td>
                    {i.first_held ?? i.first_purchased ?? i.granted_by_tormentor ?? '–'}
                    {!i.first_held && i.consumed_on_pickup && (
                      <div className="ag-rec-note">
                        {i.first_purchased ? t(T.purchased) : i.granted_by_tormentor ? t(T.logKind.tormentor_kill) : ''}
                      </div>
                    )}
                    {typeof i.first_held === 'string' && typeof i.first_purchased === 'string' && typeof i.delivery_delay_seconds === 'number' && i.delivery_delay_seconds > 0 && (
                      <div className="ag-rec-note">
                        {t(T.purchased)} {i.first_purchased} (+{i.delivery_delay_seconds}{t(T.sec)})
                        {Array.isArray(i.my_team_courier_deaths_during_delivery) && i.my_team_courier_deaths_during_delivery.length > 0 && (
                          <> · {t(T.courierDiedDuringDelivery)}: {i.my_team_courier_deaths_during_delivery.map((cd: any) => `${cd.clock}${cd.killed_by ? ` ← ${N(cd.killed_by)}` : ''}`).join(', ')}</>
                        )}
                      </div>
                    )}
                  </td>
                  <th scope="row"><span className="ag-inline-asset"><DotaItemIcon itemKey={i.item} size="sm" /><span>{i.name}</span></span>{arrivals[index]}</th>
                  <td>{i.cost ?? '–'}</td>
                  <td>{why(i.built_for)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        {Array.isArray(r.my_team_courier_deaths) && r.my_team_courier_deaths.length > 0 && (
          <p className="ag-rec-line">
            <span>{t(T.teamCourierDeaths)}</span>
            {r.my_team_courier_deaths.map((cd: any, idx: number) => (
              <span key={`${cd.clock}-${idx}`} className="ag-chip is-warn">
                {cd.clock}{cd.killed_by ? ` ← ${N(cd.killed_by)}` : ''}
              </span>
            ))}
          </p>
        )}
        {(r.answers_to_top_killers ?? []).filter((k: any) => k.pro_items_against_this_killer?.length).map((k: any) => (
          <p key={k.killer} className="ag-rec-line">
            <span className="ag-inline-asset">{t(T.buildVsKiller)} <DotaHeroMini heroKey={k.killer} size="xs" />{N(k.killer)}</span>
            {k.pro_items_against_this_killer.slice(0, 6).map((x: any) => {
              const mech = counterSummary(x);
              return (
                <span key={x.item} className={`ag-chip ${x.player_first_held || x.player_first_purchased || x.player_blessing_first_purchased || x.player_granted_by_tormentor ? 'is-good' : ''}`}>
                  <DotaItemIcon itemKey={x.item} size="xs" />
                  {x.name} {pc(x.share_of_pro_games_against_this_hero)} ({t(T.buildUsually)} {pc(x.share_usually)})
                  {mech ? ` · ${mech}` : ''} <em>{playerGotLabel(x, t(T.purchased), t(T.never))}</em>
                </span>
              );
            })}
          </p>
        ))}
        {r.most_built_in_this_bracket && (
          <>
            <p className="ag-rec-sub">{r.most_built_in_this_bracket.bracket_name} · {r.most_built_in_this_bracket.role_name} · {r.most_built_in_this_bracket.public_games} {t(T.pubItemGames)} (STRATZ)</p>
            <ul className="ag-bars">{r.most_built_in_this_bracket.items.map((i: any) => { const got = playerGotLabel(i, t(T.purchased), t(T.never)); return <Bar key={i.item} icon={<DotaItemIcon itemKey={i.item} size="xs" />} label={`${i.name} · ${t(T.pubItemWin)} ${Math.round(i.win_rate * 100)}%${got ? ` · ${got}` : ''}${medianSuffix(i)}`} value={Math.round(i.share_of_public_games_with_it_by_24_59 * 100)} max={100} suffix="%" />; })}</ul>
          </>
        )}
        {r.most_built_by_pros_on_this_hero && <><p className="ag-rec-sub">{t(T.buildPros)} · {r.most_built_by_pros_on_this_hero.pro_games}</p><ul className="ag-bars">{r.most_built_by_pros_on_this_hero.items.map((i: any) => { const got = playerGotLabel(i, t(T.purchased), t(T.never)); return <Bar key={i.item} icon={<DotaItemIcon itemKey={i.item} size="xs" />} label={`${i.name}${got ? ` · ${got}` : ''}`} value={Math.round(i.share_of_pro_games_with_it_by_24_59 * 100)} max={100} suffix="%" />; })}</ul></>}
        {(r.gap_closers.mine || r.gap_closers.enemies.length > 0) && <p className="ag-rec-line"><span>{t(T.buildGaps)}</span>{r.gap_closers.mine && <span className="ag-chip is-me">{t(T.buildYou)} · <DotaItemIcon itemKey={r.gap_closers.mine.item} size="xs" />{r.gap_closers.mine.name} <em>{r.gap_closers.mine.first_held}</em></span>}{r.gap_closers.enemies.map((g: any) => <span key={g.enemy} className="ag-chip is-enemy"><DotaHeroMini heroKey={g.enemy} size="xs" />{N(g.enemy)} · <DotaItemIcon itemKey={g.item} size="xs" />{g.name} <em>{g.first_held}</em></span>)}</p>}
      </div>
    );
  }
  if (data.kind === 'spikes') {
    const pc = (v: number) => `${(v * 100).toFixed(0)}%`;
    const lv = (x: any, n: number) => x.reached?.[`level_${n}`] ?? '–';
    return (
      <div className="ag-rec">
        <div className="ag-lane-scroll" tabIndex={0}>
          <table className="ag-lane">
            <thead><tr>{T.spikeCols[lang].map((c) => <th key={c} scope="col">{c}</th>)}</tr></thead>
            <tbody>
              <tr className={SIDE_CLASS.me ?? ''}><th scope="row"><span className="ag-inline-asset"><DotaHeroMini heroKey={r.hero} size="xs" /><span>{N(r.hero)}</span></span></th><td>{lv(r.me, 6)}</td><td>{lv(r.me, 12)}</td><td>{lv(r.me, 18)}</td><td /><td /></tr>
              {r.enemies.map((e: any) => { const m = e.my_hero_against_them_in_public_games; return (
                <tr key={e.enemy} className={SIDE_CLASS.enemy ?? ''}><th scope="row"><span className="ag-inline-asset"><DotaHeroMini heroKey={e.enemy} size="xs" /><span>{N(e.enemy)}</span></span></th><td>{lv(e, 6)}</td><td>{lv(e, 12)}</td><td>{lv(e, 18)}</td><td>{e.kills_of_me_total ?? '–'}</td><td>{m ? `${pc(m.win_rate)} (${pc(m.my_hero_usually)}) · ${T.spikeMatchup[m.matchup] ? t(T.spikeMatchup[m.matchup]) : m.matchup}` : '–'}</td></tr>
              ); })}
            </tbody>
          </table>
        </div>
        {r.me.ultimate?.cooldown_by_level && <p className="ag-rec-line"><span>{t(T.spikeUlt)}</span><span className="ag-chip"><DotaAbilityIcon abilityKey={r.me.ultimate.ability} size="xs" />{r.me.ultimate.name} <em>{r.me.ultimate.cooldown_by_level.join(' / ')}</em></span></p>}
        {r.me.big_items.length > 0 && <p className="ag-rec-line"><span>{t(T.buildYou)}</span>{r.me.big_items.map((i: any) => <span key={i.item} className="ag-chip is-me"><DotaItemIcon itemKey={i.item} size="xs" />{i.name} <em>{i.first_held ?? i.first_purchased ?? i.granted_by_tormentor ?? '–'}</em></span>)}</p>}
        {r.enemies.filter((e: any) => e.kills_of_me_total > 0 && e.big_items.length > 0).slice(0, 2).map((e: any) => (
          <p key={e.enemy} className="ag-rec-line"><span><DotaHeroMini heroKey={e.enemy} size="xs" /> {N(e.enemy)} · {t(T.spikeItems)}</span>{e.big_items.slice(0, 6).map((i: any) => <span key={i.item} className="ag-chip is-enemy"><DotaItemIcon itemKey={i.item} size="xs" />{i.name} <em>{i.first_held ?? i.first_purchased ?? i.granted_by_tormentor ?? '–'} · {i.kills_of_me_before} → {i.kills_of_me_from_then_on}</em></span>)}</p>
        ))}
      </div>
    );
  }
  if (data.kind === 'pro_items') {
    const pubWin = windowLabel(r.public_items_in_this_bracket?.window, lang);
    const proWin = windowLabel(r.mid_game_items?.window, lang);
    const isDegradedProItems = r.read_from === 'opendota_parsed_only'
      || (Array.isArray(r.gaps) && r.gaps.some((g: any) => g?.topic === 'player_first_held'));
    const playerTiming = (i: any): string => {
      if (i?.player_first_held) return String(i.player_first_held);
      if (i?.player_blessing_first_purchased) return `${t(T.purchased)} ${i.player_blessing_first_purchased}`;
      if (i?.player_granted_by_tormentor) return String(i.player_granted_by_tormentor);
      if (isDegradedProItems || (i && 'player_first_purchased' in i)) {
        return i?.player_first_purchased ? `${t(T.purchased)} ${i.player_first_purchased}` : t(T.states.unknown);
      }
      return i?.player_has_it_at_end === true ? t(T.states.unknown) : t(T.never);
    };
    const pubItems = Array.isArray(r.public_items_in_this_bracket?.items) ? r.public_items_in_this_bracket.items : [];
    const proItems = Array.isArray(r.mid_game_items?.items) ? r.mid_game_items.items : [];
    const enemyItems = Array.isArray(r.built_more_against_these_enemies) ? r.built_more_against_these_enemies : [];
    return (
      <div className="ag-rec">
        {r.public_items_in_this_bracket && (
          <>
            <p className="ag-rec-sub">{r.public_items_in_this_bracket.bracket_name} · {r.public_items_in_this_bracket.role_name} · {r.public_items_in_this_bracket.public_games} {t(T.pubItemGames)}{pubWin ? ` · ${pubWin}` : ''} (STRATZ)</p>
            <ul className="ag-bars">{pubItems.map((i: any) => <Bar key={i.item} icon={<DotaItemIcon itemKey={i.item} size="xs" />} label={`${i.name} · ${t(T.pubItemWin)} ${Math.round(i.win_rate * 100)}% · ${playerTiming(i)}${medianSuffix(i)}`} value={Math.round(i.share_of_public_games * 100)} max={100} suffix="%" />)}</ul>
          </>
        )}
        {r.mid_game_items && <p className="ag-rec-sub">{r.mid_game_items.pro_games} {t(T.proShare)}{proWin ? ` · ${proWin}` : ''}</p>}
        {r.mid_game_items && <ul className="ag-bars">{proItems.map((i: any) => <Bar key={i.item} icon={<DotaItemIcon itemKey={i.item} size="xs" />} label={`${i.name} · ${playerTiming(i)}`} value={Math.round(i.share_of_pro_games * 100)} max={100} suffix="%" />)}</ul>}
        {enemyItems.length > 0 && <p className="ag-rec-line">{enemyItems.map((x: any, i: number) => <span key={i} className="ag-chip"><DotaHeroMini heroKey={x.enemy} size="xs" />{N(x.enemy)}: <DotaItemIcon itemKey={x.item} size="xs" />{x.name} {Math.round(x.share_of_pro_games_against_this_enemy * 100)}% <em>({Math.round(x.share_usually * 100)}%)</em> · {playerTiming(x)}</span>)}</p>}
      </div>
    );
  }
  if (data.kind === 'skill_build') {
    const sbName = (ab: string) => (ab.includes('+') ? ab.split('+').map((k) => N(k)).join(' / ') : N(ab));
    const distRow = (label: string, snap: any) => snap && snap.abilities && (
      <p className="ag-rec-line">
        <span>{label} ({snap.clock})</span>
        {Object.entries(snap.abilities as Record<string, number>).map(([ab, lv]) => (
          <span key={ab} className="ag-chip"><DotaAbilityIcon abilityKey={ab.split('+')[0]} size="xs" />{sbName(ab)} <em>Lv{lv}</em></span>
        ))}
      </p>
    );
    return (
      <div className="ag-rec">
        <p className="ag-rec-head"><b>{N(r.hero)}</b> · {t(T.skillBuild)}{r.data_patch && <> · {r.data_patch}</>}</p>
        {r.upgrade_timeline == null ? (
          <p className="ag-rec-note">{t(T.sbNoData)}</p>
        ) : (
          <>
            {distRow(t(T.sbAtLv6), r.at_level_6)}
            {distRow(t(T.sbAtLv10), r.at_level_10)}
            {Array.isArray(r.maxed_order) && r.maxed_order.length > 0 && (
              <p className="ag-rec-line">
                <span>{t(T.sbMaxed)}</span>
                {r.maxed_order.map((m: any) => (
                  <span key={m.ability} className="ag-chip"><DotaAbilityIcon abilityKey={m.ability} size="xs" />{N(m.ability)}<em>{m.clock}{m.hero_level != null ? ` · Lv${m.hero_level}` : ''}</em></span>
                ))}
              </p>
            )}
            {Array.isArray(r.ultimate_levels) && r.ultimate_levels.length > 0 && (
              <p className="ag-rec-line">
                <span>{t(T.sbUlts)}</span>
                {r.ultimate_levels.map((u: any, i: number) => (
                  <span key={`${u.ability}-${u.level}-${i}`} className="ag-chip is-good"><DotaAbilityIcon abilityKey={u.ability} size="xs" />{N(u.ability)} Lv{u.level}<em>{u.clock}{u.hero_level != null ? ` · Lv${u.hero_level}` : ''}</em></span>
                ))}
              </p>
            )}
            {Array.isArray(r.talents) && r.talents.length > 0 && (
              <p className="ag-rec-line">
                <span>{t(T.sbTalents)}</span>
                {r.talents.map((tl: any, i: number) => (
                  <span key={i} className="ag-chip">
                    {tl.name ?? N(tl.ability)}
                    {(tl.clock || tl.hero_level != null) && <em>{[tl.clock, tl.hero_level != null ? `Lv${tl.hero_level}` : null].filter(Boolean).join(' · ')}</em>}
                  </span>
                ))}
              </p>
            )}
            {r.upgrade_timeline.length > 0 && (
              <>
                <p className="ag-rec-sub">{t(T.sbTimeline)}</p>
                <p className="ag-rec-line">
                  {r.upgrade_timeline.map((u: any, i: number) => (
                    <span key={`${u.ability}-${u.ability_level}-${i}`} className={`ag-chip ${u.ultimate ? 'is-good' : ''}`}>
                      {u.clock} · {N(u.ability)} Lv{u.ability_level}
                      {u.initial ? <em>{t(T.sbInitial)}</em> : u.granted_by === 'scepter' ? <em>{t(T.scepterGranted)}</em> : u.granted_by === 'shard' ? <em>{t(T.shardGranted)}</em> : u.hero_level != null ? <em>Lv{u.hero_level}</em> : null}
                    </span>
                  ))}
                </p>
              </>
            )}
          </>
        )}
      </div>
    );
  }
  return null;
}
