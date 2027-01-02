import React from 'react';
import { logOrder } from '../../../packages/review-engine/src/trace/logOrder.js';
import { Distances } from './Distances';
import { DeathResources } from './DeathResources';
import { teamGold } from './teamGold';
import { DotaAbilityIcon, DotaHeroMini, DotaItemIcon } from '../DotaAssetIcons';
import { Bar, buildingLabel, MiniMap, pretty, runeLabel, SIDE_CLASS, T, type EvidenceRenderCtx } from './shared';

// The log can put two kills in the same whole second. Keep that distinction
// on the evidence card without inventing precision for integer-only records.
function deathClock(d: any) {
  const tenth = Number.isFinite(d.t) ? Math.round((d.t - Math.floor(d.t)) * 10) : 0;
  return tenth > 0 && tenth < 10 ? d.clock + '.' + tenth : d.clock;
}

type Hit = {
  hero: string; source: 'hero' | 'summon'; distance_at_cast_sample: number | null;
  inside_damage?: number; boundary_damage?: number; first_full_second_after?: string;
};

function followUp({ r, N, t, clockLink = value => value }: Pick<EvidenceRenderCtx, 'r' | 'N' | 't' | 'clockLink'>) {
  const f = r.target_follow_up;
  if (!Array.isArray(f?.hits) || !f.hits.length) return null;
  const hits: Hit[] = f.hits;
  const key = (h: Hit) => h.hero + '-' + h.source;
  const label = (h: Hit) => <>{N(h.hero)}{h.source === 'summon' && <> · {t(T.summonHits)}</>}</>;
  const detail = (field: 'distance_at_cast_sample' | 'boundary_damage', title: string) => {
    const rows = hits.filter(h => h[field] != null);
    return rows.length > 0 && <details className="ag-hit-sources">
      <summary>{title}</summary>
      <div className="ag-rec-line">{rows.map(h =>
        <span className="ag-chip" key={key(h)}>{label(h)} <em>{h[field]}</em></span>)}</div>
    </details>;
  };
  return <div className="ag-follow">
    <table>
      <caption>{t(T.stunEnd)} · {clockLink(deathClock({ t: f.sampled_end, clock: f.end_clock }))}</caption>
      <thead><tr><th scope="col">{t(T.hitSource)}</th><th scope="col">{t(T.insideDamage)}</th><th scope="col">{t(T.firstAfter)}</th></tr></thead>
      <tbody>{hits.map(h => <tr key={key(h)}>
        <th scope="row">{label(h)}</th>
        <td>{h.inside_damage != null ? '≥ ' + h.inside_damage : '—'}</td>
        <td>{h.first_full_second_after ? clockLink(h.first_full_second_after) : '—'}</td>
      </tr>)}</tbody>
    </table>
    <p className="ag-rec-note">{t(T.wholeOnly)}</p>
    {detail('boundary_damage', t(T.boundaryHits))}
    {detail('distance_at_cast_sample', t(T.castSample))}
  </div>;
}

export function renderCombatCard({ data, r, lang, t, N, doingOf, clockLink }: EvidenceRenderCtx): React.ReactElement | null {
  const eventClock = (e: any) => clockLink && typeof e.clock === 'string' && !e.clock.startsWith('-')
    ? clockLink(deathClock(e), e) : e.clock;
  const contributors = (death: any) => {
    const hits = death?.recent_damage_buckets;
    const sources = Object.entries(hits?.by_hero ?? {});
    if (sources.length < 2) return null;
    return <details className="ag-hit-sources">
      <summary>{N(death.hero)} · {t(T.recentHits)} · {hits.from}–{hits.through}</summary>
      <div className="ag-rec-line">{sources.map(([key, value]) =>
        <span key={key} className="ag-chip">{N(key)} <em>{String(value)}</em></span>)}</div>
    </details>;
  };
  const chips = (list: { hero: string; dist?: number; hp_pct?: number | null; mana?: number | null; level?: number | null }[]) => (
    list.length
      ? list.map((h) => {
        const meta = [
          h.dist != null ? String(h.dist) : null,
          h.hp_pct != null ? `${h.hp_pct}%` : null,
          h.mana != null ? `${h.mana} MP` : null,
          h.level != null ? `Lv${h.level}` : null,
        ].filter(Boolean).join(' · ');
        return <span key={h.hero} className="ag-chip"><DotaHeroMini heroKey={h.hero} size="xs" />{N(h.hero)}{meta && <em>{meta}</em>}</span>;
      })
      : <span className="ag-none">{t(T.nobody)}</span>
  );

  if (data.kind === 'death') {
    const dmgRows = Array.isArray(r.damage_taken) ? r.damage_taken : null;
    const max = dmgRows ? Math.max(...dmgRows.map((d: any) => d.value), 1) : 1;
    const ctrlLabel = (k: string) => (T.controlKind[k] ? t(T.controlKind[k]) : pretty(k));
    const fmtDt = (v: number) => (v === 0 ? `0${t(T.sec)}` : `${v < 0 ? '−' : '+'}${Math.abs(v)}${t(T.sec)}`);
    const fmtRange = (rng: any) => (
      typeof rng === 'number'
        ? `${rng}${t(T.sec)}`
        : rng != null && typeof rng === 'object' && typeof rng.min === 'number' && typeof rng.max === 'number'
          ? (rng.min === rng.max ? `${rng.min}${t(T.sec)}` : `${rng.min}–${rng.max}${t(T.sec)}`)
          : ''
    );
    const unblocked = r.unblocked_seconds_from_first_damage;
    const hasUnblocked = typeof unblocked === 'number'
      || (unblocked != null && typeof unblocked === 'object' && typeof unblocked.min === 'number' && typeof unblocked.max === 'number');
    const unblockedText = fmtRange(unblocked);
    const unblockedZeroPossible = typeof unblocked === 'number'
      ? unblocked === 0
      : hasUnblocked && unblocked.min === 0;
    const lethalDrop = r.lethal_drop && typeof r.lethal_drop === 'object' ? r.lethal_drop : null;
    const lethalUnblockedText = lethalDrop ? fmtRange(lethalDrop.unblocked_spell_seconds) : '';
    const showLethalDrop = Boolean(lethalUnblockedText) && (
      !hasUnblocked
      || typeof unblocked !== 'object'
      || Math.abs((lethalDrop.unblocked_spell_seconds?.max ?? 0) - (unblocked.max ?? 0)) >= 0.5
      || Math.abs((lethalDrop.unblocked_spell_seconds?.min ?? 0) - (unblocked.min ?? 0)) >= 0.5
    );
    const mc = r.movement_context && typeof r.movement_context === 'object' ? r.movement_context : null;
    const hasMovementChips = Boolean(mc && (
      typeof mc.my_closing_toward_attackers === 'number'
      || typeof mc.closest_attacker_dist?.at_contact === 'number'
      || typeof mc.nearest_ally_dist?.at_contact === 'number'
    ));
    const showItemBlockDiff = typeof r.continuous_item_block_to_death_seconds === 'number'
      && typeof r.continuous_spell_block_to_death_seconds === 'number'
      && r.continuous_item_block_to_death_seconds !== r.continuous_spell_block_to_death_seconds;
    return (
      <div className="ag-rec">
        <p className="ag-rec-head"><b>{eventClock(r)}</b> · {t(T.killer)} <DotaHeroMini heroKey={r.killer} size="xs" /> {N(r.killer)}</p>
        <DeathResources data={data} lang={lang}/>
        <div className="ag-lane-scroll" tabIndex={0}>
          <table className="ag-snap">
            <thead><tr><th /><th>{t(T.me)}</th><th>{t(T.enemies)}</th></tr></thead>
            <tbody>
              {r.snapshots.map((s: any) => (
                <tr key={s.dt}>
                  <th>{-s.dt}{t(T.sec)} {t(T.before)}</th>
                  <td>{s.me ? `${s.me.hp}/${s.me.max_hp}` : '—'}</td>
                  <td>{chips(s.enemies)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {Array.isArray(r.enemy_context_at_window_start) && r.enemy_context_at_window_start.length > 0 && (
          <div className="ag-rec-block">
            <p className="ag-rec-sub">{t(T.enemyCtxStart)}</p>
            {r.enemy_context_at_window_start.map((e: any) => (
              <p key={e.hero} className="ag-rec-line">
                <span className="ag-chip is-enemy">
                  {N(e.hero)}
                  <em>{[e.dist != null ? String(e.dist) : null, e.hp_pct != null ? `${e.hp_pct}%` : null, e.mana != null ? `${e.mana} MP` : null, e.level != null ? `Lv${e.level}` : null].filter(Boolean).join(' · ')}</em>
                </span>
                {Array.isArray(e.ready_abilities) && e.ready_abilities.length > 0 && (
                  <span className="ag-chip">{t(T.enemyReady)} · {e.ready_abilities.map((a: string) => N(a)).join(', ')}</span>
                )}
                {Array.isArray(e.on_cooldown_abilities) && e.on_cooldown_abilities.length > 0 && (
                  <span className="ag-chip">{t(T.enemyCd)} · {e.on_cooldown_abilities.map((a: any) => `${N(a.ability)} ${a.cooldown_left}${t(T.sec)}`).join(', ')}</span>
                )}
                {Array.isArray(e.no_mana_abilities) && e.no_mana_abilities.length > 0 && (
                  <span className="ag-chip">{t(T.enemyNoMana)} · {e.no_mana_abilities.map((a: string) => N(a)).join(', ')}</span>
                )}
                {Array.isArray(e.key_items) && e.key_items.length > 0 && (
                  <span className="ag-chip">{t(T.enemyItems)} · {e.key_items.map((it: any) => `${N(it.item)}${it.ready === false && it.cooldown_left != null ? ` (${it.cooldown_left}${t(T.sec)})` : ''}`).join(', ')}</span>
                )}
              </p>
            ))}
          </div>
        )}
        {Array.isArray(r.attackers_arrived_after_window_start) && r.attackers_arrived_after_window_start.length > 0 && (
          <p className="ag-rec-line">
            <span>{t(T.arrivedAfter)}</span>
            {r.attackers_arrived_after_window_start.map((a: any) => (
              <span key={a.hero} className="ag-chip is-enemy">
                {N(a.hero)}
                {a.alive_at_window_start === false
                  ? <em>{t(T.deadAtStart)}</em>
                  : <em>{[a.place_at_window_start ? N(a.place_at_window_start) : null, a.dist_at_window_start != null ? `${a.dist_at_window_start} ${t(T.away)}` : null].filter(Boolean).join(' · ')}</em>}
              </span>
            ))}
          </p>
        )}
        {r.enemy_active_buffs_in_window && ((Array.isArray(r.enemy_active_buffs_in_window.smokes) && r.enemy_active_buffs_in_window.smokes.length > 0) || (Array.isArray(r.enemy_active_buffs_in_window.runes) && r.enemy_active_buffs_in_window.runes.length > 0)) && (
          <p className="ag-rec-line">
            <span>{t(T.enemyBuffs)}</span>
            {(r.enemy_active_buffs_in_window.smokes ?? []).map((s: any, i: number) => (
              <span key={`sm-${i}`} className="ag-chip is-enemy">{N(s.hero)} · {t(T.smoke)}<em>{s.from}{s.until ? `–${s.until}` : ''}</em></span>
            ))}
            {(r.enemy_active_buffs_in_window.runes ?? []).map((rn: any, i: number) => (
              <span key={`rn-${i}`} className="ag-chip is-enemy">{N(rn.hero)} · {runeLabel(rn.rune, lang)}<em>{rn.from}{rn.until ? `–${rn.until}` : ''}</em></span>
            ))}
          </p>
        )}
        {Array.isArray(r.initiation_gap_closers) && r.initiation_gap_closers.length > 0 && (
          <p className="ag-rec-line">
            <span>{t(T.gapClosers)}</span>
            {r.initiation_gap_closers.map((g: any, i: number) => (
              <span key={`${g.by}-${g.via}-${i}`} className="ag-chip is-enemy">
                {N(g.by)}{g.target ? ` → ${N(g.target)}` : ''} · {g.via === 'distance_jump' ? t(T.distanceJump) : N(g.via)}
                <em>{fmtDt(g.dt)}{g.from_dist != null && g.to_dist != null ? ` · ${g.from_dist}→${g.to_dist}` : ''}</em>
              </span>
            ))}
          </p>
        )}
        {hasMovementChips && mc && (
          <p className="ag-rec-line">
            <span>{t(T.preContactMove)}</span>
            {typeof mc.my_closing_toward_attackers === 'number' && mc.my_closing_toward_attackers !== 0 && (
              <span className={`ag-chip ${mc.my_closing_toward_attackers > 0 ? 'is-warn' : ''}`}>
                {t(mc.my_closing_toward_attackers > 0 ? T.closedTowardEnemies : T.movedAwayFromEnemies)}
                <em>{mc.my_closing_toward_attackers > 0 ? `+${mc.my_closing_toward_attackers}` : `−${Math.abs(mc.my_closing_toward_attackers)}`}</em>
              </span>
            )}
            {typeof mc.closest_attacker_dist?.at_contact === 'number' && (
              <span className="ag-chip">{t(T.closestAtContact)} <em>{mc.closest_attacker_dist.at_contact}</em></span>
            )}
            {typeof mc.nearest_ally_dist?.at_contact === 'number' && (
              <span className="ag-chip">{t(T.nearestAllyAtContact)} <em>{mc.nearest_ally_dist.at_contact}</em></span>
            )}
          </p>
        )}
        {r.ready_not_cast.length > 0 && <p className="ag-rec-line"><span>{t(T.readyUnused)}</span>{r.ready_not_cast.map((a: string) => <span key={a} className="ag-chip is-warn"><DotaAbilityIcon abilityKey={a} size="xs" />{N(a)}</span>)}</p>}
        {Array.isArray(r.ready_items_not_used) && r.ready_items_not_used.length > 0 && (
          <p className="ag-rec-line">
            <span>{t(T.readyItemsUnused)}</span>
            {r.ready_items_not_used.map((it: any, i: number) => (
              <span key={`${it.item}-${i}`} className="ag-chip is-warn">
                <DotaItemIcon itemKey={it.item} size="xs" />
                {N(it.item)}{it.damage_disabled_possible ? ` (${t(T.blinkDmgDisabled)})` : ''}
              </span>
            ))}
          </p>
        )}
        {Array.isArray(r.auto_triggered) && r.auto_triggered.length > 0 && (
          <p className="ag-rec-line"><span>{t(T.autoTriggered)}</span>{r.auto_triggered.map((a: any, i: number) => <span key={i} className="ag-chip is-good"><DotaAbilityIcon abilityKey={a.ability} size="xs" />{N(a.ability)}{a.clock && <em>{a.clock}</em>}</span>)}</p>
        )}
        {r.controls_on_me.length > 0 && <p className="ag-rec-line"><span>{t(T.disables)}</span>{r.controls_on_me.map((c: any, i: number) => <span key={i} className="ag-chip">{N(c.modifier)} · {N(c.from)}{c.duration ? ` · ${c.duration}${t(T.sec)}` : ''}</span>)}</p>}
        {r.observers_within_1600 && <p className="ag-rec-line"><span>{t(T.observers)}</span><span className="ag-chip is-ally">{t(T.mine)} {r.observers_within_1600.my_team}</span><span className="ag-chip is-enemy">{t(T.theirs)} {r.observers_within_1600.enemy}</span></p>}
        {r.exposed_to_enemy && typeof r.exposed_to_enemy === 'object' && (
          typeof r.exposed_to_enemy.at_window_start === 'boolean'
          || typeof r.exposed_to_enemy.seconds_exposed_in_window === 'number'
          || typeof r.exposed_to_enemy.seconds_exposed_before_first_damage === 'number'
        ) && (
          <p className="ag-rec-line" title={t(T.exposedSource)}>
            <span>{t(T.exposedCol)}</span>
            {typeof r.exposed_to_enemy.at_window_start === 'boolean' && (
              <span className={`ag-chip ${r.exposed_to_enemy.at_window_start ? 'is-warn' : ''}`}>
                {t(T.exposedAtStart)} · {t(r.exposed_to_enemy.at_window_start ? T.exposedYes : T.exposedNo)}
              </span>
            )}
            {typeof r.exposed_to_enemy.seconds_exposed_in_window === 'number' && (
              <span className="ag-chip">
                {t(T.exposedInWindow)} <em>{r.exposed_to_enemy.seconds_exposed_in_window}{t(T.sec)}</em>
                {typeof r.exposed_to_enemy.sampled_seconds === 'number' && ` / ${r.exposed_to_enemy.sampled_seconds}${t(T.sec)}`}
              </span>
            )}
            {typeof r.exposed_to_enemy.seconds_exposed_before_first_damage === 'number' && (
              <span className="ag-chip">
                {t(T.exposedBeforeDmg)} <em>{r.exposed_to_enemy.seconds_exposed_before_first_damage}{t(T.sec)}</em>
              </span>
            )}
          </p>
        )}
        {/* Known on its own: a trace with buybacks and no wards, or a death whose position was not sampled, still shows it. */}
        {typeof r.bought_back === 'string' && <p className="ag-rec-line"><span className="ag-chip">{t(T.boughtBack)} {r.bought_back}</span></p>}
        {r.reincarnation_at_death && T.reincStates[r.reincarnation_at_death.state] && (
          <p className="ag-rec-line"><span>{t(T.reincAtDeath)}</span><span className="ag-chip is-warn">{t(T.reincStates[r.reincarnation_at_death.state])}{r.reincarnation_at_death.cooldown_left != null && ` · ${r.reincarnation_at_death.cooldown_left}${t(T.sec)}`}{r.reincarnation_at_death.mana != null && r.reincarnation_at_death.mana_cost != null && ` (${r.reincarnation_at_death.mana}/${r.reincarnation_at_death.mana_cost})`}</span></p>
        )}
        {typeof r.traded_within_15s === 'boolean' && <p className="ag-rec-line"><span className={`ag-chip ${r.traded_within_15s ? 'is-good' : 'is-warn'}`}>{t(T.traded[String(r.traded_within_15s)])}</span></p>}
        {r.non_hero_death_without_enemy_hero_damage === true && <p className="ag-rec-line"><span className="ag-chip">{t(T.nonHeroDeath)}</span></p>}
        {r.nearby_fight && typeof r.nearby_fight === 'object' && (
          <p className="ag-rec-line">
            <span>{t(T.nearbyFight)}</span>
            <span className="ag-chip">{r.nearby_fight.clock} · {T.fightRel[r.nearby_fight.relation] ? t(T.fightRel[r.nearby_fight.relation]) : r.nearby_fight.relation}{r.nearby_fight.relation === 'before_fight' && r.nearby_fight.seconds_to_engaged != null ? ` · ${r.nearby_fight.seconds_to_engaged}${t(T.sec)}` : ''}{r.nearby_fight.distance != null && <em>{r.nearby_fight.distance}</em>}</span>
          </p>
        )}
        {r.nearby_objective && typeof r.nearby_objective === 'object' && (
          <p className="ag-rec-line">
            <span>{t(T.nearbyObj)}</span>
            <span className="ag-chip">{r.nearby_objective.kind === 'roshan' ? t(T.roshan) : buildingLabel(r.nearby_objective.building, lang)}{r.nearby_objective.fell_at ? ` · ${r.nearby_objective.fell_at}` : r.nearby_objective.killed_at ? ` · ${r.nearby_objective.killed_at}` : ''}</span>
          </p>
        )}
        {Array.isArray(r.enemy_ultimates_absorbed) && r.enemy_ultimates_absorbed.length > 0 && (
          <p className="ag-rec-line"><span>{t(T.enemyUltsAbsorbed)}</span>{r.enemy_ultimates_absorbed.map((u: any, i: number) => <span key={i} className="ag-chip is-enemy"><DotaHeroMini heroKey={u.hero} size="xs" />{N(u.hero)} · <DotaAbilityIcon abilityKey={u.ability} size="xs" />{N(u.ability)}</span>)}</p>
        )}
        {typeof r.disable_seconds_in_window === 'number' && r.disable_seconds_in_window > 0 && (
          <p className="ag-rec-line"><span>{t(T.disableTotal)}</span><span className="ag-chip">{r.disable_seconds_in_window}{t(T.sec)}</span></p>
        )}
        {Array.isArray(r.control_intervals) && r.control_intervals.length > 0 && (
          <p className="ag-rec-line">
            <span>{t(T.controlChain)}</span>
            {r.control_intervals.map((iv: any, i: number) => (
              <span key={`${iv.kind}-${iv.from_dt}-${i}`} className={`ag-chip ${iv.blocks_spells ? 'is-warn' : ''}`}>
                {ctrlLabel(iv.kind)}
                {iv.blocks_spells === false && ` (${t(T.nonSpellBlockNote)})`}
                <em>{fmtDt(iv.from_dt)}→{fmtDt(iv.to_dt)} · {iv.seconds}{t(T.sec)}</em>
              </span>
            ))}
          </p>
        )}
        {((typeof r.continuous_spell_block_to_death_seconds === 'number' && r.continuous_spell_block_to_death_seconds > 0) || hasUnblocked || showLethalDrop || showItemBlockDiff) && (
          <p className="ag-rec-line">
            {typeof r.continuous_spell_block_to_death_seconds === 'number' && r.continuous_spell_block_to_death_seconds > 0 && (
              <span className="ag-chip is-warn">
                {t(T.spellBlockToDeath)} <em>{r.continuous_spell_block_to_death_seconds}{t(T.sec)}</em>
                {typeof r.hp_pct_at_final_spell_block_start === 'number' && ` · ${t(T.lockFromHp).replace('{hp}', String(r.hp_pct_at_final_spell_block_start))}`}
                {typeof r.max_unblocked_gap_after_first_spell_block === 'number' && ` · ${t(T.chainGap)} ${r.max_unblocked_gap_after_first_spell_block}${t(T.sec)}`}
              </span>
            )}
            {showItemBlockDiff && (
              <span className={`ag-chip ${r.continuous_item_block_to_death_seconds > 0 ? 'is-warn' : ''}`}>
                {t(T.itemBlockToDeath)} <em>{r.continuous_item_block_to_death_seconds}{t(T.sec)}</em>
              </span>
            )}
            {showLethalDrop && lethalDrop && (
              <span className={`ag-chip ${lethalDrop.unblocked_spell_seconds?.min === 0 ? 'is-warn' : ''}`}>
                {t(T.lethalDropUnblocked)} <em>{lethalUnblockedText}</em>
                {typeof lethalDrop.hp_pct_at_start === 'number' && ` · ${t(T.lockFromHp).replace('{hp}', String(lethalDrop.hp_pct_at_start))}`}
              </span>
            )}
            {hasUnblocked && (
              <span className={`ag-chip ${unblockedZeroPossible ? 'is-warn' : ''}`}>
                {t(T.unblockedAfterDmg)} <em>{unblockedText}</em>
                {r.spell_blocked_at_first_damage === true && ` · ${t(T.blockedAtFirstDmg)}`}
              </span>
            )}
          </p>
        )}
        <p className="ag-rec-sub">{t(T.damage)}</p>
        {dmgRows == null ? (
          <p className="ag-none">{t(T.damageUnknown)}</p>
        ) : (
          <ul className="ag-bars">
            {dmgRows.slice(0, 5).map((d: any, i: number) => (
              <Bar
                key={i}
                icon={(
                  <span className="ag-bar-icons">
                    <DotaHeroMini heroKey={d.from} size="xs" />
                    {d.by !== 'attack' && <DotaAbilityIcon abilityKey={d.by} size="xs" />}
                  </span>
                )}
                label={`${N(d.from)} · ${d.by === 'attack' ? t(T.attack) : N(d.by)}`}
                value={d.value}
                max={max}
              />
            ))}
          </ul>
        )}
      </div>
    );
  }
  if (data.kind === 'resurrection') {
    const heroes = (list: string[] | null, cls: string) => (list == null ? <span className="ag-none">–</span> : list.length ? list.map((h) => <span key={h} className={`ag-chip ${cls}`}>{N(h)}</span>) : <span className="ag-none">{t(T.nobody)}</span>);
    return (
      <div className="ag-rec">
        <p className="ag-rec-head"><b>{eventClock(r)}</b> · {r.hero && <>{N(r.hero)} · </>}{t(T.resurrectionBy[r.by] ?? T.resurrectionBy.reincarnation)}{r.killer && <> · {t(T.killer)} {N(r.killer)}</>}{r.at?.region && <> · {N(r.at.region)}</>}</p>
        <p className="ag-rec-line">
          {r.revived_at && <span className="ag-chip is-good">{t(T.revivedAt)} {r.revived_at}</span>}
          {r.died_for_real_within_20s && <span className="ag-chip is-warn">{t(T.diedAfterRevive)} {r.died_for_real_within_20s.clock}{r.died_for_real_within_20s.seconds_after_revive != null && <em>+{r.died_for_real_within_20s.seconds_after_revive}{t(T.sec)}</em>}</span>}
        </p>
        <p className="ag-rec-line"><span>{t(T.enemies)}</span>{heroes(r.enemies_within_2200, 'is-enemy')}</p>
      </div>
    );
  }
  if (data.kind === 'cast') {
    const [, caster, ability] = (data.ref ?? '').split(':');
    const spell = data.names[caster+'_'+ability] ?? N(ability);
    const actions = r.opposing_ult_or_bkb;
    const sideKnown = data.subject_side != null;
    const opposing = data.subject_side === 'enemy';
    return (
      <div className="ag-rec">
        <p className="ag-rec-head">
          <b>{eventClock(r)}</b>
          {caster && ability && <> · {N(caster)} · {spell}</>}
          {r.target != null
            ? <> · {t(T.target)} {N(r.target)}{r.target_hp && <em> {r.target_hp.hp}/{r.target_hp.max_hp}</em>}</>
            : r.trigger ? <> · {t(r.trigger === 'auto' ? T.autoTriggered : T.manualCast)}</> : <> · {t(T.target)} {N(r.target)}</>}
        </p>
        <p className="ag-rec-line">
          {sideKnown && r.target_net_worth_rank_at_minute != null && (
            <span className="ag-chip">{t(opposing ? T.ourNwRank : T.targetNwRank).replace('{n}', String(r.target_net_worth_rank_at_minute))}</span>
          )}
          {r.target_spell_immune != null && <span className={`ag-chip ${r.target_spell_immune ? 'is-warn' : ''}`}>{t(r.target_spell_immune ? T.immune : T.notImmune)}</span>}
          {r.target_stunned_seconds != null && <span className={`ag-chip ${r.target_stunned_seconds > 0 ? 'is-good' : 'is-warn'}`}>{r.target_stunned_seconds > 0 ? `${t(T.stunned)} ${r.target_stunned_seconds}${t(T.sec)}` : t(T.noStun)}</span>}
        </p>
        {Array.isArray(actions?.rows) && actions.rows.length > 0 && (
          <details>
            <summary>{t(T.opposingCastTimes)}</summary>
            {actions.rows.map((x: any, i: number) => (
              <p key={i} className="ag-rec-line">
                <b>{x.clock}</b> {N(x.hero)} · {N(x.action)}{x.target && <> → {N(x.target)}</>}
                <span className="ag-chip">{x.same_tenth ? t(T.commandTied)
                  : t(x.earlier_by_s != null ? T.commandBefore : T.commandAfter)
                    .replace('{n}', Number(x.earlier_by_s ?? x.later_by_s).toLocaleString(lang))}</span>
                {x.audited_spell_cooling && <span className="ag-chip">{spell} {t(T.states.on_cooldown)}</span>}
              </p>
            ))}
            {actions.additional_pairs > 0 && <small>{t(T.otherCommands).replace('{n}', String(actions.additional_pairs))}</small>}
          </details>
        )}
        {followUp({ r, N, t, clockLink })}
        {sideKnown && 'richer_enemies_within_1300' in r && (
          <p className="ag-rec-line">
            <span>{t(opposing ? T.richerAlliesNear : T.richerEnemiesNear)}</span>
            {r.richer_enemies_within_1300 == null ? (
              <span className="ag-none">{t(T.states.unknown)}</span>
            ) : r.richer_enemies_within_1300.length > 0 ? (
              r.richer_enemies_within_1300.map((h: string) => <span key={h} className={opposing ? 'ag-chip is-ally' : 'ag-chip is-enemy'}>{N(h)}</span>)
            ) : (
              <span className="ag-none">{t(T.nobody)}</span>
            )}
          </p>
        )}
        <p className="ag-rec-line">
          <span>{t(T.near)}</span>
          {!sideKnown || (r.allies_within_1300 == null && r.enemies_within_1300 == null)
            ? <span className="ag-none">{t(T.states.unknown)}</span>
            : (() => {
                const nearChips = [
                  ...(Array.isArray(r.allies_within_1300)
                    ? r.allies_within_1300.map((h: string) => ({ key: `a:${h}`, label: N(h), c: 'is-ally' }))
                    : [{ key: 'a:unknown', label: `${t(T.mine)} · ${t(T.states.unknown)}`, c: '' }]),
                  ...(Array.isArray(r.enemies_within_1300)
                    ? r.enemies_within_1300.map((h: string) => ({ key: `e:${h}`, label: N(h), c: 'is-enemy' }))
                    : [{ key: 'e:unknown', label: `${t(T.theirs)} · ${t(T.states.unknown)}`, c: '' }]),
                ];
                return nearChips.length
                  ? nearChips.map((h) => <span key={h.key} className={`ag-chip ${h.c}`}>{h.label}</span>)
                  : <span className="ag-none">{t(T.nobody)}</span>;
              })()}
        </p>
        {Array.isArray(r.deaths_within_12s) && <>
          <p className="ag-rec-line"><span>{t(T.after)}</span>{r.deaths_within_12s.length ? r.deaths_within_12s.map((d: any, i: number) => <span key={i} className={`ag-chip ${SIDE_CLASS[d.side] ?? ''}`}>{N(d.hero)} <em>+{d.dt}{t(T.sec)}</em></span>) : <span className="ag-none">{t(T.nobody)}</span>}</p>
          {r.deaths_within_12s.map((d: any, i: number) => <React.Fragment key={i}>{contributors(d)}</React.Fragment>)}
        </>}
      </div>
    );
  }
  if (data.kind === 'immune') {
    const w = r.watched;
    return (
      <div className="ag-rec">
        <p className="ag-rec-head"><b>{eventClock(r)}</b> · {N(r.hero)} · {t(T.window)}{r.seconds != null && ` ${r.seconds}${t(T.sec)}`}</p>
        {w && (
          <>
            <p className="ag-rec-line"><span>{t(T.ult)}</span><span className={`ag-chip ${w.state === 'ready' ? 'is-good' : 'is-warn'}`}>{t(T.states[w.state] ?? T.states.unknown)}{w.cooldown_left ? ` · ${w.cooldown_left}${t(T.sec)}` : ''}</span></p>
            {w.last_cast && <p className="ag-rec-line"><span>{t(T.lastCast)}</span><span className="ag-chip">{w.last_cast.clock} → {N(w.last_cast.target)} <em>−{w.last_cast.seconds_before}{t(T.sec)}</em></span></p>}
            <p className="ag-rec-line"><span>{t(T.castDuring)}</span><span className={`ag-chip ${w.cast_on_this_hero_during.length ? 'is-good' : ''}`}>{w.cast_on_this_hero_during.length ? `${t(T.yes)} · ${w.cast_on_this_hero_during.map((c: any) => c.clock).join(', ')}` : t(T.no)}</span></p>
          </>
        )}
      </div>
    );
  }
  if (data.kind === 'fight') {
    const range = typeof r.clock === 'string' && r.clock.split('–');
    return (
      <div className="ag-rec">
        <p className="ag-rec-head"><b>{clockLink && range && range.length === 2
          ? <>{clockLink(range[0])}–{range[1]}</> : eventClock(r)}</b> · {t(T.fight)}</p>
        <p className="ag-rec-line"><span>{t(T.lost)}</span><span className="ag-chip is-ally">{t(T.mine)} {r.my_team_deaths}</span><span className="ag-chip is-enemy">{t(T.theirs)} {r.enemy_deaths}</span></p>
        {(r.my_team_gold_lead_before != null || r.my_team_gold_lead_2min_after != null) && <p className="ag-rec-line">
          {r.my_team_gold_lead_before != null && <span>{teamGold(r.my_team_gold_lead_before, lang, r.gold_sample)}</span>}
          {r.my_team_gold_lead_2min_after != null && <span>{t(T.goldAfter)} · {teamGold(r.my_team_gold_lead_2min_after, lang, r.gold_sample_after)}</span>}
        </p>}
        <p className="ag-rec-line">{r.victims.map((v: any, i: number) => <span key={i} className={`ag-chip ${SIDE_CLASS[v.side] ?? ''}`}>{N(v.hero)}</span>)}</p>
        {r.resurrections?.length > 0 && <p className="ag-rec-line">{r.resurrections.map((x: any, i: number) => <span key={i} className={`ag-chip ${SIDE_CLASS[x.side] ?? ''}`}>{N(x.hero)} · {t(T.resurrectionBy[x.by] ?? T.resurrectionBy.reincarnation)}<em>{x.clock}</em></span>)}</p>}
      </div>
    );
  }
  if (data.kind === 'timeline') {
    const pos = r.positions_at_first_death?.heroes ?? r.positions_at_start;
    // The server already caps this list. Preserve its order and all the
    // spells it kept, including untargeted area effects.
    const rows = r.events;
    const arrival = (tp: any) => {
      if (tp?.outcome !== 'completed' && tp?.outcome !== 'interrupted') return null;
      const d = tp.distance_from_me;
      const landed = tp.outcome === 'completed';
      return <> · {clockLink ? eventClock(tp) : deathClock(tp)} {t(landed ? T.tpLanded : T.tpStopped)}
        {landed && Number.isFinite(d?.distance) &&
          <> · {d.clock !== deathClock(tp) && d.clock + ' '}{t(T.fromViewer)} {d.distance}</>}
      </>;
    };
    const cast = (e: any) => {
      const spell = <span>
        <DotaHeroMini heroKey={e.hero} size="xs" /> {N(e.hero)} · <DotaAbilityIcon abilityKey={e.ability} size="xs" /> {N(e.ability)}
        {e.target && <> → <DotaHeroMini heroKey={e.target} size="xs" /> {N(e.target)}</>}
      </span>;
      const remaining = e.cooldown_left_one_second_before;
      if (!Number.isFinite(remaining)) return spell;
      return <details className="ag-cast-sample">
        <summary>{spell}</summary>
        <span>{t(T.preCastCooldown)} · {remaining} {t(T.sec)}</span>
      </details>;
    };
    const damage = r.damage_to_heroes_by_unit;
    const max = damage?.length ? Math.max(...damage.map((d: any) => d.value), 1) : null;
    return (
      <div className="ag-rec ag-rec--split">
        <MiniMap heroes={pos} N={N as (k: string) => string} label={r.positions_at_first_death ? `${t(T.firstDeath)} · ${r.positions_at_first_death.clock}` : t(T.start)} />
        <div>
          <p className="ag-rec-sub">{t(T.events)} · {r.clock}</p>
          <ol className="ag-events" tabIndex={0} aria-label={`${t(T.events)} · ${r.clock}`}>
            {rows.map((e: any, i: number) => (
              <li key={i} className={`is-${e.kind} ${SIDE_CLASS[e.side] ?? ''}`}>
                <time>{!clockLink && e.kind === 'death' ? deathClock(e) : eventClock(e)}</time>
                {e.kind === 'death' && <span><b className="ag-x" aria-hidden="true">✕</b> <DotaHeroMini heroKey={e.hero} size="xs" /> {N(e.hero)} ← <DotaHeroMini heroKey={e.killer} size="xs" /> {N(e.killer)}</span>}
                {(e.kind === 'reincarnation' || e.kind === 'aegis') && <span><b aria-hidden="true">↺</b> <DotaHeroMini heroKey={e.hero} size="xs" /> {N(e.hero)} · {t(T.resurrectionBy[e.kind])}</span>}
                {e.kind === 'auto_trigger' && <span><DotaHeroMini heroKey={e.hero} size="xs" /> {N(e.hero)} · <DotaAbilityIcon abilityKey={e.ability} size="xs" /> {N(e.ability)} · {t(T.autoTriggered)}</span>}
                {e.kind === 'spell_immune' && <span><DotaHeroMini heroKey={e.hero} size="xs" /> {N(e.hero)} · {t(T.window)}</span>}
                {e.kind === 'item' && <span>
                  <DotaHeroMini heroKey={e.hero} size="xs" /> {N(e.hero)} · <DotaItemIcon itemKey={e.item} size="xs" /> {N(e.item)}
                  {e.target && <> → {N(e.target)}</>}
                  {arrival(e.tp_result_in_window)}
                </span>}
                {e.kind === 'cast' && cast(e)}
                {e.kind === 'building' && <span>{buildingLabel(e.building, lang)}</span>}
              </li>
            ))}
          </ol>
          {rows.filter((e: any) => e.kind === 'death').map((d: any, i: number) =>
            <React.Fragment key={i}>{contributors(d)}</React.Fragment>)}
          {max != null && <>
            <p className="ag-rec-sub">{t(T.dealt)}</p>
            <ul className="ag-bars">{damage.slice(0, 4).map((d: any) => <Bar key={d.unit} label={N(d.unit)} value={d.value} max={max} />)}</ul>
          </>}
        </div>
      </div>
    );
  }
  if (data.kind === 'fights' && r.my_team) {
    const actor = data.ref?.split(':')[1];
    const samples = r.player_samples;
    const uses = samples?.logged_bkb_uses_from_engagement ?? [];
    const { events:order, unknown } = logOrder([...(r.deaths_in_order ?? []), ...uses]);
    const orderLabel = [t(T.deathOrder), uses.length && 'BKB', unknown.size && t(T.orderUnknown)].filter(Boolean).join(' · ');
    const towers = r.logged_lane_towers_lost_before_engagement;
    const foreign = data.subject_side !== undefined;
    const sideKnown = data.subject_side !== null;
    const side = (s: any, cls: string, label: string) => (
      <div key={label}>
        <p className="ag-rec-sub">{label} · {t(T.lost)} {s.deaths}</p>
        <p className="ag-rec-line"><span>{t(T.tookPart)} {s.took_part_count}</span>{s.took_part.map((h: string) => <span key={h} className={`ag-chip ${cls}`}>{N(h)}</span>)}</p>
        {s.ultimates_ready.length > 0 && <p className="ag-rec-line"><span>{t(T.ultsReady)}</span>{s.ultimates_ready.map((u: any) => <span key={u.hero} className="ag-chip is-good"><DotaHeroMini heroKey={u.hero} size="xs" />{N(u.hero)} · <DotaAbilityIcon abilityKey={u.ability} size="xs" />{N(u.ability)}</span>)}</p>}
        {s.ultimates_not_ready.length > 0 && <p className="ag-rec-line"><span>{t(T.ultsNot)}</span>{s.ultimates_not_ready.map((u: any) => <span key={u.hero} className="ag-chip is-warn">{N(u.hero)} · {T.why[u.why] ? t(T.why[u.why]) : u.why}{u.seconds_left != null && <em>{u.seconds_left}{t(T.sec)}</em>}</span>)}</p>}
        {typeof s.observers_within_1600_of_the_fight === 'number' && <p className="ag-rec-line"><span>{t(T.observers)}</span><span className="ag-chip">{s.observers_within_1600_of_the_fight}</span></p>}
        {s.black_king_bars_ready.length > 0 && <p className="ag-rec-line"><span>{t(T.bkbReady)}</span>{s.black_king_bars_ready.map((h: string) => <span key={h} className="ag-chip">{N(h)}</span>)}</p>}
        {s.not_in_it.length > 0 && (
          <p className="ag-rec-line"><span>{t(T.notInIt)}
            {s.not_in_it.some((h: any) => h.distance != null) && <> · {r.engaged_at} {t(T.fightCenter)}</>}
          </span>{s.not_in_it.map((h: any) => (
            <span key={h.hero} className="ag-chip">{N(h.hero)}{doingOf(h) && ` · ${doingOf(h)}`}{h.distance != null && <em>{h.distance} {t(T.away)}</em>}{h.respawn_in != null && <em>{t(T.respawn)} {h.respawn_in}{t(T.sec)}</em>}{h.tp_ready != null && <em>{t(T.tp[String(h.tp_ready)])}</em>}</span>
          ))}</p>
        )}
      </div>
    );
    return (
      <div className="ag-rec">
        <p className="ag-rec-head">
          {r.engaged_at && <>{t(samples || r.opener ? T.engaged : T.fightAt)} {clockLink && !r.engaged_at.startsWith('-') ? clockLink(r.engaged_at, { sample: true }) : r.engaged_at} · </>}
          {t(T.firstCasualty)} <b>{eventClock(r)}</b>
        </p>
        {sideKnown && Number.isFinite(r.my_team_gold_lead) && <p className="ag-rec-line">
          {r.gold_sample ? teamGold(r.my_team_gold_lead, lang, r.gold_sample)
            : <><span>{t(T.winLead)}</span><span className="ag-chip">{r.my_team_gold_lead}</span></>}
        </p>}
        {sideKnown && r.opener && (
          <p className="ag-rec-line">
            <span>{t(T.fightOpener)}</span>
            <span className={`ag-chip ${r.opener.side === 'my_team' ? 'is-ally' : r.opener.side === 'enemy' ? 'is-enemy' : ''}`}>
              {r.opener.side === 'my_team' ? t(T.mine) : r.opener.side === 'enemy' ? t(T.theirs) : t(T.states.unknown)}
              {r.opener.hero && ` · ${N(r.opener.hero)}`}
              {r.opener.target && ` → ${N(r.opener.target)}`}
              {r.opener.by && ` (${r.opener.by === 'attack' ? t(T.attack) : N(r.opener.by)})`}
              {r.opener.at && <em className="ag-event-time">{clockLink ? clockLink(r.opener.at, { sample: true }) : r.opener.at}</em>}
            </span>
          </p>
        )}
        {r.my_first_logged_hit_or_control && <p className="ag-rec-line">
          <span>{t(T.firstImpact)}</span>
          <span className="ag-chip">{actor && N(actor) + ' · '}{r.my_first_logged_hit_or_control.at}
            {r.my_first_logged_hit_or_control.target && ' → ' + N(r.my_first_logged_hit_or_control.target)}
          </span>
        </p>}
        {order.length > 0 && <>
          <p className="ag-rec-sub">{orderLabel}</p>
          <ol className="ag-contact-log" aria-label={orderLabel}>
            {order.map((d: any, i: number) => d.actor
              ? <li key={i} className="is-bkb">{clockLink ? eventClock(d) : deathClock(d)} {N(d.actor)} · BKB</li>
              : <li key={i}>{clockLink ? eventClock(d) : deathClock(d)} {N(d.hero)}{d.killer && <> ← {N(d.killer)}</>}</li>)}
          </ol>
        </>}
        <Distances t={t} N={N} actor={actor} clockLink={clockLink} columns={[
          { label:t(T.contact), sample:samples?.positions_from_me_at_engagement },
          { label:t(T.firstLoss), sample:samples?.positions_from_me_at_first_death },
        ]}/>
        {sideKnown && (['my_team','enemy'] as const).map(side => towers?.[side]?.length > 0 &&
          <p key={side} className="ag-rec-line">
            <span>{t(side==='my_team' ? T.mine : T.theirs)} · {t(T.priorTowers)}</span>
            <span>{towers[side].map((key: string) => buildingLabel(key, lang)).join(' · ')}</span>
          </p>)}
        {sideKnown && r.first_structure_losses?.length > 0 && <p className="ag-rec-line">
          <span>{t(T.structureLost)}</span>
          {r.first_structure_losses.map((b: any) => <span key={b.lost_by} className="ag-chip">
            {t(b.phase === 'during' ? T.structureDuring : T.structureAfter)} · {t(b.lost_by === 'my_team' ? T.mine : T.theirs)} {buildingLabel(b.structure,lang)}
            {b.denied === true ? ' · ' + t(T.structureDeny) : ''}
          </span>)}
        </p>}
        {r.me_in_fight && (
          <p className="ag-rec-line">
            <span>{foreign ? N(actor) + ' · ' + t(T.fightContribution) : t(T.meInFight)}</span>
            {r.me_in_fight.died && <span className="ag-chip is-warn">{t(T.fightDied)}</span>}
            {r.me_in_fight.hero_damage_dealt != null && <span className={foreign ? 'ag-chip' : 'ag-chip is-me'}>{t(T.dmgDealt)} <em>{r.me_in_fight.hero_damage_dealt}</em></span>}
            {r.me_in_fight.hero_damage_taken != null && <span className="ag-chip">{t(T.dmgTaken)} <em>{r.me_in_fight.hero_damage_taken}</em></span>}
            {r.me_in_fight.enemy_deaths_i_damaged != null && <span className="ag-chip">{t(foreign ? T.opposingCasualties : T.enemyDeathsDamaged)} <em>{r.me_in_fight.enemy_deaths_i_damaged}</em></span>}
            {typeof r.me_in_fight.ult_cast === 'boolean' && <span className={`ag-chip ${r.me_in_fight.ult_cast ? 'is-good' : 'is-warn'}`}>{t(T.ultCast)} · {t(r.me_in_fight.ult_cast ? T.yes : T.no)}</span>}
            {Array.isArray(r.me_in_fight.key_items_used) && r.me_in_fight.key_items_used.length > 0 && (
              <span className="ag-chip">{t(T.keyItemsUsed)} · {r.me_in_fight.key_items_used.map((it: string) => N(it)).join(', ')}</span>
            )}
          </p>
        )}
        {sideKnown && side(r.my_team, 'is-ally', t(T.mine))}
        {sideKnown && side(r.enemy, 'is-enemy', t(T.theirs))}
      </div>
    );
  }
  if (data.kind === 'state') {
    const sideKnown = data.subject_side !== null;
    const yes = (v: boolean | null | undefined) => (v == null ? '–' : t(v ? T.yes : T.no));
    const allStateHeroes = [...(r.my_team?.heroes ?? []), ...(r.enemy?.heroes ?? [])];
    const hasVerifiedExposure = allStateHeroes.some((h: any) => typeof h?.exposed_to_enemy === 'boolean');
    return (
      <div className="ag-rec ag-state-record">
        <p className="ag-rec-head"><b>{eventClock(r)}</b>{sideKnown && r.my_team_gold_lead != null && <> · {teamGold(r.my_team_gold_lead, lang, r.gold_sample)}</>}</p>
        <div className="ag-lane-scroll" tabIndex={0}>
          <table className="ag-lane">
            <thead>
              <tr>
                {T.stateCols[lang].map((c) => <th key={c} scope="col">{c}</th>)}
                {hasVerifiedExposure && <th scope="col" title={t(T.exposedSource)}>{t(T.exposedCol)}</th>}
              </tr>
            </thead>
            <tbody>
              {[['my_team', 'is-ally'], ['enemy', 'is-enemy']].flatMap(([k, cls]) => (r[k]?.heroes ?? []).map((h: any) => (
                <tr key={h.hero} className={sideKnown ? cls : undefined}>
                  <th scope="row">{N(h.hero)}</th>
                  <td className="ag-state-activity">
                    {h.alive === false ? `${t(T.doing.dead)}${h.respawn_in != null ? ` · ${t(T.respawn)} ${h.respawn_in}${t(T.sec)}` : ''}` : doingOf(h) || '–'}
                    {h.observed_controls?.length > 0 && <span className="ag-state-controls">
                      {h.observed_controls.map((span: {kind:string;from:number;until:number}) =>
                        T.controlKind[span.kind] && <span className="ag-chip is-warn" key={span.kind + span.from}>{t(T.controlKind[span.kind])}</span>)}
                    </span>}
                  </td>
                  <td>{h.level ?? '–'}</td>
                  <td>{h.hp_pct != null ? `${h.hp_pct}%` : '–'}</td>
                  <td>{h.ultimate ? (h.ultimate.ready === true ? t(T.yes) : h.ultimate.ready === false ? `${t(T.no)}${h.ultimate.seconds_left != null ? ` · ${h.ultimate.seconds_left}${t(T.sec)}` : ''}` : '–') : '–'}</td>
                  <td>{yes(h.black_king_bar_ready)}</td>
                  <td>{yes(h.tp_ready)}</td>
                  {hasVerifiedExposure && (
                    <td title={typeof h.exposed_to_enemy === 'boolean' ? t(T.exposedSource) : undefined}>
                      {typeof h.exposed_to_enemy === 'boolean' ? (
                        <span className={`ag-chip ${h.exposed_to_enemy ? 'is-warn' : ''}`}>
                          {t(h.exposed_to_enemy ? T.exposedYes : T.exposedNo)}
                        </span>
                      ) : '–'}
                    </td>
                  )}
                </tr>
              )))}
            </tbody>
          </table>
        </div>
        {hasVerifiedExposure && <p className="ag-rec-note">{t(T.exposedSource)}</p>}
      </div>
    );
  }
  if (data.kind === 'saves') {
    // Individual use (`saves:<hero>:<n>`).
    if (typeof r.clock === 'string' && typeof r.what === 'string') {
      const targetLabel = r.to === 'self' ? t(T.me) : N(r.to);
      return (
        <div className="ag-rec">
          <p className="ag-rec-head"><b>{eventClock(r)}</b> · {N(r.what)} → {targetLabel}</p>
          <p className="ag-rec-line">
            {(r.kind === 'ability' || r.kind === 'item') && (
              <span className="ag-chip">{t(r.kind === 'item' ? T.saveKindItem : T.saveKindAbility)}</span>
            )}
            {typeof r.in_danger === 'boolean' && (
              <span className={`ag-chip ${r.in_danger ? 'is-warn' : ''}`}>
                {t(r.in_danger ? T.saveInDanger : T.saveNotInDanger)}
              </span>
            )}
            {typeof r.enemy_damage_taken_before === 'number' && (
              <span className="ag-chip">{t(T.saveDmgBefore)} <em>{r.enemy_damage_taken_before}</em></span>
            )}
            {typeof r.died_within_5s === 'boolean' && (
              <span className={`ag-chip ${r.died_within_5s ? 'is-warn' : r.in_danger ? 'is-good' : ''}`}>
                {t(r.died_within_5s ? T.saveDied5s : T.saveSurvived5s)}
              </span>
            )}
          </p>
        </div>
      );
    }
    // Summary (`saves:<hero>`).
    const byAlly = r.by_ally && typeof r.by_ally === 'object'
      ? Object.entries(r.by_ally as Record<string, number>)
        .filter(([, count]) => typeof count === 'number' && count > 0)
        .sort((a, b) => b[1] - a[1])
      : [];
    const hasCounts = r.given_to_allies != null || r.used_on_self != null;
    return (
      <div className="ag-rec">
        <p className="ag-rec-head"><b>{N(r.hero)}</b> · {t(T.savesTitle)}</p>
        {hasCounts ? (
          <>
            <p className="ag-rec-line">
              {r.given_to_allies != null && <span className="ag-chip">{t(T.savesToAllies)} <em>{r.given_to_allies}</em></span>}
              {r.given_to_allies_in_danger != null && <span className="ag-chip">{t(T.savesInDanger)} <em>{r.given_to_allies_in_danger}</em></span>}
              {r.of_those_the_ally_died_within_5s != null && (
                <span className={`ag-chip ${r.of_those_the_ally_died_within_5s > 0 ? 'is-warn' : ''}`}>
                  {t(T.savesDied5s)} <em>{r.of_those_the_ally_died_within_5s}</em>
                </span>
              )}
              {r.used_on_self != null && <span className="ag-chip">{t(T.savesOnSelf)} <em>{r.used_on_self}</em></span>}
            </p>
            {byAlly.length > 0 && (
              <p className="ag-rec-line">
                <span>{t(T.savesByAlly)}</span>
                {byAlly.map(([ally, count]) => (
                  <span key={ally} className="ag-chip is-ally">{N(ally)} <em>{count}</em></span>
                ))}
              </p>
            )}
          </>
        ) : (
          <p className="ag-rec-note">{t(T.states.unknown)}</p>
        )}
      </div>
    );
  }
  return null;
}
