import React from 'react';
import { DotaAbilityIcon, DotaHeroMini, DotaItemIcon } from '../DotaAssetIcons';
import { buildingLabel, pretty, runeLabel, sourceLabel, T, TOTALS, type EvidenceRenderCtx, type Tri } from './shared';

export function renderReferenceCard({ data, r, lang, t, N, clockLink }: EvidenceRenderCtx): React.ReactElement | null {
  // Knowledge records (referenceTools.js): what an item is, a hero's base numbers, a matchup, patch notes.
  // One row of the replay's log, and one hero over a window (replayQuery.js).
  if (data.kind === 'log') {
    // `from`/`to` name heroes on a damage row; on a gold/xp row they are the minute's seconds, and the hero is `hero`.
    const s = (x: any) => (typeof x === 'string' ? x : null);
    const actor = r.by ?? s(r.from) ?? r.hero ?? r.on ?? r.last_hit;
    const sideKey = s(r.side) ?? s(r.team);
    const sideChip = sideKey ? (T.timingSides[sideKey] ? t(T.timingSides[sideKey]) : sideKey) : null;
    const mid = r.building
      ? buildingLabel(r.building, lang)
      : r.rune
        ? runeLabel(r.rune, lang)
        : r.source === 'attack'
          ? t(T.attack)
          : r.what && T.logWhat[r.what]
            ? t(T.logWhat[r.what])
            : r.reason && T.logWhat[r.reason]
              ? t(T.logWhat[r.reason])
              : (() => {
                const raw = r.ability ?? r.item ?? r.source ?? r.effect ?? r.what ?? r.reason;
                return typeof raw === 'string' && raw !== '' ? N(raw) : null;
              })();
    const tgt = r.target ?? r.to_hero ?? s(r.to) ?? r.killer ?? r.used_by ?? (r.by ? r.on : null);
    const regionChip = s(r.region) && r.region !== '' ? N(r.region) : null;
    const chips = [
      typeof actor === 'string' && actor !== '' ? N(actor) : null,
      sideChip,
      mid,
      typeof tgt === 'string' && tgt !== '' ? N(tgt) : null,
      regionChip,
    ].filter((x): x is string => Boolean(x));
    return (
      <div className="ag-rec">
        <p className="ag-rec-head">{r.clock && <b>{clockLink ? clockLink(r.clock,r) : r.clock}</b>}{r.minute != null && <b>{r.minute}:00</b>} · {T.logKind[r.kind] ? t(T.logKind[r.kind]) : r.kind}</p>
        <p className="ag-rec-line">{chips.map((x: string, i: number) => <span key={i} className="ag-chip">{x}</span>)}{r.resurrected_by && T.resurrectionBy[r.resurrected_by] && <span className="ag-chip is-good">{t(T.resurrectionBy[r.resurrected_by])}</span>}{r.amount != null && <span className="ag-chip"><em>{r.amount}</em></span>}{r.gold != null && <span className="ag-chip"><em>{r.gold}</em></span>}{r.xp != null && <span className="ag-chip"><em>{r.xp} XP</em></span>}{r.until && <span className="ag-chip">→ {r.until}</span>}</p>
      </div>
    );
  }
  if (data.kind === 'track') {
    const secs = Array.isArray(r.seconds) ? r.seconds : [];
    const hasVerifiedExposure = secs.some((s: any) => typeof s?.exposed_to_enemy === 'boolean');
    return (
      <div className="ag-rec">
        <p className="ag-rec-head"><b>{N(r.hero)}</b> · {r.from}–{r.to}</p>
        <div className="ag-lane-scroll" tabIndex={0}>
          <table className="ag-lane">
            {hasVerifiedExposure && (
              <thead>
                <tr>
                  {T.trackCols[lang].map((c) => <th key={c} scope="col">{c}</th>)}
                  <th scope="col" title={t(T.exposedSource)}>{t(T.exposedCol)}</th>
                </tr>
              </thead>
            )}
            <tbody>
              {secs.map((s: any) => (
                <tr key={s.clock}><td>{s.clock}</td>
                  {s.known === false ? <td colSpan={hasVerifiedExposure ? 5 : 4}>–</td> : <>
                    <td>{s.alive ? (s.place ? N(s.place) : '') : t(T.doing.dead)}</td>
                    <td>{s.doing && T.doing[s.doing] ? t(T.doing[s.doing]) : ''}</td>
                    <td>{s.hp_pct != null ? `${s.hp_pct}%` : '–'}</td>
                    <td>{s.mana ?? '–'}</td>
                    {hasVerifiedExposure && (
                      <td title={typeof s.exposed_to_enemy === 'boolean' ? t(T.exposedSource) : undefined}>
                        {typeof s.exposed_to_enemy === 'boolean' ? (
                          <span className={`ag-chip ${s.exposed_to_enemy ? 'is-warn' : ''}`}>
                            {t(s.exposed_to_enemy ? T.exposedYes : T.exposedNo)}
                          </span>
                        ) : '–'}
                      </td>
                    )}
                  </>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {hasVerifiedExposure && <p className="ag-rec-note">{t(T.exposedSource)}</p>}
      </div>
    );
  }
  if (data.kind === 'item_info') {
    const typeLabel = (kind: string) => {
      const k = String(kind ?? '').toLowerCase();
      return T.itemAbilityType[k] ? t(T.itemAbilityType[k]) : kind;
    };
    const bonusLabel = (key: string) => (T.itemBonusKey[key] ? t(T.itemBonusKey[key]) : pretty(key));
    return (
      <div className="ag-rec">
        <p className="ag-rec-head"><DotaItemIcon itemKey={r.item} size="md" /> <b>{r.name ?? N(r.item)}</b>{r.cost != null && <> · {r.cost} {t(T.refGold)}</>}{r.patch && <> · {r.patch}</>}</p>
        {Array.isArray(r.components) && r.components.length > 0 && <p className="ag-rec-line">{t(T.refRecipe)} {r.components.join(' + ')}</p>}
        {(r.abilities ?? []).map((a: any, i: number) => <p key={i} className="ag-rec-line"><span className="ag-chip">{typeLabel(a.type)}</span> <b>{a.title}</b> {a.text}</p>)}
        {(r.hint ?? []).map((h: string, i: number) => <p key={`h${i}`} className="ag-rec-line">{h}</p>)}
        {Array.isArray(r.bonuses) && r.bonuses.length > 0 && <p className="ag-rec-line">{r.bonuses.slice(0, 12).map((b: any) => <span key={b.key} className="ag-chip">{bonusLabel(b.key)} <em>{b.value}</em></span>)}</p>}
      </div>
    );
  }
  if (data.kind === 'hero_info') {
    const b = r.base ?? {};
    const shown: [string, any][] = [['health', b.health], ['mana', b.mana], ['armor', b.armor], ['magic_resistance', b.magic_resistance], ['attack_range', b.attack_range], ['base_attack_time', b.base_attack_time], ['move_speed', b.move_speed]];
    const attrLabel = (k: string) => (T.heroAttr[k] ? t(T.heroAttr[k]) : k);
    const atkLabel = (k: string) => (T.heroAttackType[k] ? t(T.heroAttackType[k]) : k);
    const statLabel = (k: string) => (T.heroBaseStat[k] ? t(T.heroBaseStat[k]) : pretty(k));
    const aghsLines = (list: any[] | null | undefined, label: Tri, prefix: string) => (Array.isArray(list) ? list : []).map((u: any, i: number) => (
      <p key={`${prefix}-${u.ability}-${i}`} className="ag-rec-line">
        <span className="ag-chip">{t(label)}{u.kind === 'granted_ability' ? ` · ${t(T.grantedAbility)}` : ''}</span>
        <DotaAbilityIcon abilityKey={u.ability} size="xs" />
        <b>{u.name ?? N(u.ability)}</b>{u.description ? ` ${u.description}` : ''}
      </p>
    ));
    return (
      <div className="ag-rec">
        <p className="ag-rec-head"><DotaHeroMini heroKey={r.hero} size="md" /> <b>{r.name ?? N(r.hero)}</b>{r.primary_attribute && <> · {attrLabel(r.primary_attribute)}</>}{r.attack_type && <> · {atkLabel(r.attack_type)}</>}{r.data_patch && <> · {r.data_patch}</>}</p>
        <p className="ag-rec-line">{shown.filter(([, v]) => v != null).map(([k, v]) => <span key={k} className="ag-chip">{statLabel(k)} <em>{String(v)}</em></span>)}</p>
        {aghsLines(r.aghanims_scepter, T.scepterEffect, 'sc')}
        {aghsLines(r.aghanims_shard, T.shardEffect, 'sh')}
      </div>
    );
  }
  if (data.kind === 'matchup') {
    const srcText = sourceLabel(r.source, lang, 'matchup');
    return (
      <div className="ag-rec">
        <p className="ag-rec-head"><DotaHeroMini heroKey={r.hero} size="sm" /> <b>{N(r.hero)}</b> · {t(T.refVs)} <DotaHeroMini heroKey={r.against} size="sm" /> <b>{N(r.against)}</b></p>
        {(r.by_bracket ?? []).map((row: any, i: number) => (
          <p key={i} className="ag-rec-line"><span>{row.bracket}</span>
            {row.win ? <span className="ag-chip">{t(T.refWin)} <em>{row.win.win_rate}% / {row.win.own_win_rate}%</em> ({row.win.games})</span> : <span className="ag-chip">{t(T.refFew)}</span>}
            {row.lane_when_they_met && <span className="ag-chip">{t(T.refLane)} <em>{row.lane_when_they_met.won}% / {row.lane_when_they_met.lost}%</em> ({row.lane_when_they_met.lanes})</span>}
          </p>
        ))}
        {srcText && <p className="ag-rec-note">{srcText}</p>}
      </div>
    );
  }
  if (data.kind === 'patch_notes') {
    return (
      <div className="ag-rec">
        <p className="ag-rec-head"><b>{N(r.about)}</b> · {r.notes_of}</p>
        {(r.changes ?? []).length ? (r.changes ?? []).slice(0, 20).map((c: any, i: number) => <p key={i} className="ag-rec-line">{c.ability && <b>{c.ability} </b>}{c.text}</p>) : <p className="ag-rec-note">{t(T.refNoChange)}</p>}
      </div>
    );
  }
  if (data.kind === 'abilities') {
    const aghsLines = (list: any[] | null | undefined, label: Tri, prefix: string) => (Array.isArray(list) ? list : []).map((u: any, i: number) => (
      <p key={`${prefix}-${u.ability}-${i}`} className="ag-rec-line">
        <span className="ag-chip">{t(label)}{u.kind === 'granted_ability' ? ` · ${t(T.grantedAbility)}` : ''}</span>
        <DotaAbilityIcon abilityKey={u.ability} size="xs" />
        <b>{u.name ?? N(u.ability)}</b>{u.description ? ` ${u.description}` : ''}
      </p>
    ));
    return (
      <div className="ag-rec">
        <p className="ag-rec-sub">{[sourceLabel(r.source, lang, 'abilities'), r.patch ? t(T.patchTag).replace('{p}', r.patch) : null].filter(Boolean).join(' · ')}</p>
        <p className="ag-rec-line">{r.abilities.map((a: any) => <span key={a.ability} className="ag-chip"><DotaAbilityIcon abilityKey={a.ability} size="xs" />{a.name}{a.ultimate ? ` · ${t(T.ultimate)}` : ''}{a.granted_by === 'scepter' ? ` · ${t(T.scepterGranted)}` : a.granted_by === 'shard' ? ` · ${t(T.shardGranted)}` : ''}{typeof a.goes_through_spell_immunity === 'boolean' ? ` · ${t(a.goes_through_spell_immunity ? T.pierces : T.noPierce)}` : ''}</span>)}</p>
        {aghsLines(r.aghanims_scepter, T.scepterEffect, 'sc')}
        {aghsLines(r.aghanims_shard, T.shardEffect, 'sh')}
      </div>
    );
  }
  if (data.kind.startsWith('od_')) {
    const titleParts = [
      typeof r.clock === 'string' ? r.clock : null,
      typeof r.name === 'string' ? r.name : (typeof r.item === 'string' ? N(r.item) : null),
      typeof r.building === 'string' ? pretty(r.building) : null,
      typeof r.rune === 'string' ? pretty(r.rune) : null,
      typeof r.ward_type === 'string' ? pretty(r.ward_type) : null,
      typeof r.hero === 'string' ? N(r.hero) : null,
      typeof r.lane === 'string' ? pretty(r.lane) : null,
    ].filter(Boolean);
    const chips: [string, string][] = [];
    if (typeof r.my_team_deaths === 'number' || typeof r.enemy_deaths === 'number') {
      chips.push([t({ en: 'Deaths (us/them)', zh: '阵亡（我/敌）', ru: 'Смерти (мы/враг)', es: 'Muertes (nos./rival)' }), `${r.my_team_deaths ?? '—'} / ${r.enemy_deaths ?? '—'}`]);
    }
    if (typeof r.gold_swing === 'number') {
      chips.push([t({ en: 'Gold swing', zh: '经济波动', ru: 'Сдвиг золота', es: 'Cambio de oro' }), `${r.gold_swing >= 0 ? '+' : ''}${r.gold_swing}`]);
    }
    if (typeof r.cost === 'number') {
      chips.push([t(T.refGold), String(r.cost)]);
    }
    if (typeof r.taken_by === 'string') {
      chips.push([t({ en: 'Side', zh: '归属', ru: 'Сторона', es: 'Bando' }), r.taken_by === 'my_team' ? t({ en: 'Our team', zh: '我方', ru: 'Наша команда', es: 'Tu equipo' }) : t({ en: 'Enemy', zh: '敌方', ru: 'Враг', es: 'Enemigo' })]);
    }
    if (typeof r.aegis_carrier === 'string') {
      chips.push([t({ en: 'Aegis', zh: '不朽盾', ru: 'Аегис', es: 'Aegis' }), N(r.aegis_carrier)]);
    }
    if (r.at_10_00 && typeof r.at_10_00 === 'object') {
      const a10 = r.at_10_00 as Record<string, unknown>;
      if (typeof a10.last_hits === 'number') {
        chips.push([t({ en: '10:00 LH', zh: '10:00 补刀', ru: '10:00 добиваний', es: 'UG al 10:00' }), String(a10.last_hits)]);
      }
      if (typeof a10.gold === 'number') {
        chips.push([t({ en: '10:00 Gold', zh: '10:00 经济', ru: '10:00 золото', es: 'Oro al 10:00' }), String(a10.gold)]);
      }
    }
    if (chips.length > 0) {
      return (
        <div className="ag-rec">
          {titleParts.length > 0 && <p className="ag-rec-head"><b>{titleParts.join(' · ')}</b></p>}
          <p className="ag-rec-line">
            {chips.map(([k, v]) => <span key={k} className="ag-chip">{k} <em>{v}</em></span>)}
          </p>
        </div>
      );
    }
    return null;
  }
  return null;
}

/** A tool's totals (audit:…, deaths:…, immunity:…): the counts themselves. */
export function renderTotalsFallback({ data, r, t, N, clockLink }: EvidenceRenderCtx): React.ReactElement {
  const checks: {ref:string; clock:string; t:number; row?:number; killer?:string}[] | undefined =
    data.kind === 'audit' && typeof r.hero === 'string' && Array.isArray(r.deaths_with_it_ready_and_not_cast)
    && r.deaths_with_it_ready_and_not_cast.length === r.deaths_with_it_ready_and_not_cast_total
      ? r.deaths_with_it_ready_and_not_cast : undefined;
  const HIDDEN_DEATH_BUCKETS = new Set(['health_below_half_at_window_start', 'health_below_half_at_window_start_outside_fights']);
  const flat: [string, string][] = [];
  const late: [string, unknown][] = [];
  for (const [k, v] of Object.entries(r)) {
    if (k === 'ref' || k === 'ref_scope' || k === 'hero' || k === 'team' || k === 'ability') continue;
    const label = (key: string) => (TOTALS[key] ? t(TOTALS[key]) : null);
    // The amounts behind the shares would say the same thing twice.
    if (k === 'damage_in_death_windows' || k === 'deaths_not_known' || k === 'casts_not_known') continue;
    if (k === 'damage_share_in_death_windows' || k === 'deaths_where' || k === 'casts_where') { late.push([k, v]); continue; }
    if (typeof v === 'number') flat.push([label(k) ?? pretty(k), String(v)]);
    // A moment (learned_at) reads as its clock, not as its raw seconds.
    else if (v && typeof v === 'object' && typeof (v as any).clock === 'string') flat.push([label(k) ?? pretty(k), (v as any).clock]);
    else if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k2, v2] of Object.entries(v as Record<string, unknown>)) if (typeof v2 === 'number') flat.push([`${label(k) ?? pretty(k)} · ${label(k2) ?? N(k2)}`, String(v2)]);
  }
  // What the deaths have in common, then where the damage came from: a count of deaths, a share as a percentage.
  const tl = (key: string) => (TOTALS[key] ? t(TOTALS[key]) : pretty(key));
  // The trade counts have a line of their own: the counters below are cut at 18, and these are what a review cites for
  // its lone deaths (review of #303).
  const TRADES = ['traded_within_15s', 'not_traded_within_15s'];
  const trades: [string, string][] = [];
  for (const [k, v] of late) {
    if (!v || typeof v !== 'object') continue;
    for (const [k2, v2] of Object.entries(v as Record<string, unknown>)) {
      if (k === 'deaths_where' && HIDDEN_DEATH_BUCKETS.has(k2)) continue;
      if (k === 'deaths_where' && TRADES.includes(k2) && Array.isArray(v2)) { trades.push([tl(k2), String(v2.length)]); continue; }
      if ((k === 'deaths_where' || k === 'casts_where') && Array.isArray(v2)) { if (v2.length) flat.push([tl(k2), String(v2.length)]); }
      else if (k === 'damage_share_in_death_windows' && typeof v2 === 'number') { const cut = k2.indexOf(': '); flat.push([`${tl(k)} · ${cut > 0 ? `${N(k2.slice(0, cut))} ${tl(k2.slice(cut + 2))}` : N(k2)}`, `${Math.round(v2 * 100)}%`]); }
    }
  }
  return (
    <div className="ag-rec">
      <p className="ag-rec-head">{r.clock ?? [r.hero, r.ability].filter(Boolean).map((x: string) => N(x)).join(' · ')}{r.watching ? `${r.hero ? ' · ' : ''}${t(T.watching)} ${N(r.watching.hero)} · ${N(r.watching.ability)}` : ''}</p>
      {trades.length > 0 && <p className="ag-rec-line">{trades.map(([k, v]) => <span key={k} className="ag-chip">{k} <em>{v}</em></span>)}</p>}
      {flat.length > 0 && <p className="ag-rec-line">{flat.slice(0, 18).map(([k, v]) => <span key={k} className="ag-chip">{k} <em>{v}</em></span>)}</p>}
      {data.kind === 'audit' && r.deaths_with_it_ready_and_not_cast_total > 0 && <>
        <p className="ag-rec-line">{t({
          en:'Off cooldown 0.5s before death, no cast logged in the last 12s. Check mana and disables at the moment you wanted to act.',
          zh:'阵亡前半秒冷却已好，最后 12 秒未记录施放。当时能否出手，还要看蓝量和控制。',
          ru:'За 0,5 с до смерти не было перезарядки. За последние 12 с нет записи о применении. Проверь ману и контроль в момент попытки.',
          es:'Sin recarga 0,5 s antes de morir. No hay lanzamiento registrado en los últimos 12 s. Revisa el maná y el control en el momento de actuar.',
        })}</p>
        {!!checks?.length && <p className="ag-rec-line" data-audit-clocks="">{checks.map(d=>
          <span key={d.ref} className="ag-chip">
            {clockLink ? clockLink(d.clock,{t:d.t,row:d.row,deathRef:d.ref}) : d.clock} {N(d.killer)}
          </span>)}</p>}
      </>}
    </div>
  );
}
