import React from 'react';
import { SIDE_CLASS, sourceLabel, T, type EvidenceRenderCtx } from './shared';

export function renderDraftCard({ data, r, lang, t, N }: EvidenceRenderCtx): React.ReactElement | null {
  if (data.kind === 'draft') {
    const pc = (v: number | null | undefined) => (v == null ? '–' : `${v}%`);
    const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)}`;
    const reading = (x: any) => (x?.reading && T.spikeMatchup[x.reading] ? t(T.spikeMatchup[x.reading]) : null);
    // One bracket's numbers for a pairing: the player's bracket, or (not known) each bracket on its own line.
    const row = (b: any) => (
      <>
        {b.lane_when_they_met && <span className="ag-chip">{b.lane_when_they_met.lanes} {t(T.draftLanes)} · {t(T.draftWon)} <em>{pc(b.lane_when_they_met.won)}</em> {t(T.draftLost)} <em>{pc(b.lane_when_they_met.lost)}</em>{reading(b.lane_when_they_met) ? ` · ${reading(b.lane_when_they_met)}` : ''}</span>}
        {b.game && <span className="ag-chip">{t(T.draftWin)} <em>{pc(b.game.win_rate)}</em> · {t(T.draftOwn)} {pc(b.game.own_win_rate)}{reading(b.game) ? ` · ${reading(b.game)}` : ''}</span>}
      </>
    );
    return (
      <div className="ag-rec">
        <p className="ag-rec-note">{t(T.draftPublic)}{(() => { const b = (r.lanes ?? []).flatMap((l: any) => l.pairings ?? []).find((p: any) => p.bracket)?.bracket; return b ? ` · ${b}` : ''; })()}</p>
        {(r.lanes ?? []).map((l: any) => (
          <div key={l.lane}>
            <p className="ag-rec-head">
              <b>{T.lane[l.lane] ? t(T.lane[l.lane]) : l.lane}</b> · {(l.my_team ?? []).map((h: string) => N(h)).join(' / ') || '—'}{l.solo?.my_team === true ? ` (${t(T.draftSolo)})` : ''} : {(l.enemy ?? []).map((h: string) => N(h)).join(' / ') || '—'}{l.solo?.enemy === true ? ` (${t(T.draftSolo)})` : ''}
              {(l.shared_part_time_by ?? []).map((x: any) => <span key={x.hero} className="ag-chip">{N(x.hero)} · {t(T.draftPartTime)} {Math.round(x.share_of_lane_stage_here * 100)}%</span>)}
            </p>
            {l.at_10_00 && (l.at_10_00.my_team_gold != null || l.at_10_00.my_team_last_hits != null || l.at_10_00.my_team_deaths_before_10_00 != null) && (
              <p className="ag-rec-line">
                <span>10:00</span>
                {l.at_10_00.my_team_gold != null && l.at_10_00.enemy_gold != null && (
                  <span className="ag-chip">
                    {t(T.draftGold)} <em>{l.at_10_00.my_team_gold} : {l.at_10_00.enemy_gold}</em>
                    {l.at_10_00.gold_diff != null && ` (${signed(l.at_10_00.gold_diff)})`}
                  </span>
                )}
                {l.at_10_00.my_team_last_hits != null && l.at_10_00.enemy_last_hits != null && (
                  <span className="ag-chip">
                    {t(T.draftCs)} <em>{l.at_10_00.last_hits_are_lower_bounds ? `≥${l.at_10_00.my_team_last_hits} : ≥${l.at_10_00.enemy_last_hits}` : `${l.at_10_00.my_team_last_hits} : ${l.at_10_00.enemy_last_hits}`}</em>
                  </span>
                )}
                {l.at_10_00.my_team_deaths_before_10_00 != null && l.at_10_00.enemy_deaths_before_10_00 != null && (
                  <span className="ag-chip">{t(T.draftDeaths10)} <em>{l.at_10_00.my_team_deaths_before_10_00} : {l.at_10_00.enemy_deaths_before_10_00}</em></span>
                )}
                {l.at_10_00.source && T.draftSrc[l.at_10_00.source] && (
                  <span className="ag-chip">{t(T.draftSrc[l.at_10_00.source])}</span>
                )}
                {l.at_10_00.passive_income_omitted === true && (
                  <span className="ag-chip">{t(T.draftNoPassive)}</span>
                )}
                {l.at_10_00.last_hits_are_lower_bounds === true && (
                  <span className="ag-chip">{t(T.draftLhLowerBound)}</span>
                )}
              </p>
            )}
            {(l.pairings ?? []).map((p: any, i: number) => (
              <p key={i} className="ag-rec-line">
                <span>{N(p.hero)} : {N(p.against)}{p.part_time ? ` · ${t(T.draftPartTime)}` : ''}</span>
                {p.by_bracket ? p.by_bracket.filter((b: any) => b.lane_when_they_met || b.game).map((b: any) => <React.Fragment key={b.bracket}><span className="ag-chip">{b.bracket}</span>{row(b)}</React.Fragment>) : row(p)}
              </p>
            ))}
          </div>
        ))}
      </div>
    );
  }
  if (data.kind === 'lane') {
    const pc = (v: number) => `${Math.round(v * 100)}%`;
    const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)}`;
    const pro = r.same_cores_in_pro_games; const pub = r.same_lane_in_public_games_of_this_bracket;
    return (
      <div className="ag-rec">
        {r.lane
          ? <p className="ag-rec-head">{T.lane[r.lane] ? t(T.lane[r.lane]) : r.lane}{(() => {
            // The record's lane gold at 10:00, or (read from the replay) the gold earned before it; either may be absent.
            const g = r.lane_gold_at_10_00 ?? r.lane_gold_earned_before_10_00;
            return g ? <> · {t(r.lane_gold_at_10_00 ? T.laneAt10 : T.laneEarned)} {g.my_team} : {g.enemy}</> : null;
          })()}{r.lane_result && T.laneResult[r.lane_result] ? <> · <b>{t(T.laneResult[r.lane_result])}</b></> : null}</p>
          : r.how_the_lane_went?.roaming_before_10_00
            ? <p className="ag-rec-head">{t(T.laneRoaming)}</p>
            : <p className="ag-rec-note">{t(T.laneNoEconomy)}</p>}
        {r.lane && r.read_from === 'replay' && <p className="ag-rec-note">{t(T.laneFromReplay)}</p>}
        {r.lane && (
          <div className="ag-lane-scroll" tabIndex={0}>
            <table className="ag-lane">
              <thead><tr>{T.laneCols[lang].map((c) => <th key={c} scope="col">{c}</th>)}</tr></thead>
              <tbody>
                {Object.entries(r.heroes_in_lane as Record<string, string>).map(([h, side]) => (
                  <tr key={h} className={SIDE_CLASS[side] ?? ''}>
                    <th scope="row">{N(h)}</th>
                    {['last_hits_at_5_00', 'last_hits_at_10_00', 'denies_at_10_00', 'gold_at_10_00', 'xp_at_10_00'].map((m) => <td key={m}>{r[m]?.[h] ?? '–'}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {r.my_deaths_before_10_00?.length > 0 && <p className="ag-rec-line">
          <span>{r.hero && N(r.hero) + ' · '}{t(T.laneDeaths)}</span>
          {r.my_deaths_before_10_00.map((d: any) => <span key={d.clock} className="ag-chip">
            {d.clock}{d.last_alive_sample?.region && ` · ${N(d.last_alive_sample.region)}`}{d.killer ? ` ← ${N(d.killer)}` : ''}
          </span>)}
        </p>}
        {r.how_the_lane_went && (() => {
          const w = r.how_the_lane_went; const d = w.gold_gap_by_source?.my_team_minus_enemy;
          return (
            <>
              {w.heroes_in_lane_read_from_replay && <p className="ag-rec-note">{t(T.laneRoster)} · {Object.keys(w.heroes_in_lane_read_from_replay).map((h) => N(h)).join(' / ')}</p>}
              {w.roster_note && <p className="ag-rec-note">{t(T.laneUneven)} · {w.roster_note.heroes_in_lane.my_team} : {w.roster_note.heroes_in_lane.enemy}</p>}
              {d && <p className="ag-rec-line"><span>{t(T.laneGap)}</span>{['lane_creeps', 'hero_kills_and_assists', 'lost_on_dying', 'neutrals'].filter((k) => d[k] != null).map((k) => <span key={k} className="ag-chip">{t(T.laneSrc[k])} <em>{signed(d[k])}</em></span>)}</p>}
              {Array.isArray(w.visits) && w.visits.length > 0 && <p className="ag-rec-line"><span>{t(T.laneVisits)}</span>{w.visits.map((v: any, i: number) => <span key={i} className={`ag-chip ${SIDE_CLASS[v.side === 'my_team' ? 'ally' : 'enemy'] ?? ''}`}>{v.from}–{v.to} {N(v.hero)}{v.died.length ? ` · ${t(T.laneVisitDied)} ${v.died.map((x: any) => N(x.hero)).join(', ')}` : ''}</span>)}</p>}
              {Array.isArray(w.part_time_in_this_lane) && w.part_time_in_this_lane.length > 0 && <p className="ag-rec-line"><span>{t(T.lanePartTime)}</span>{w.part_time_in_this_lane.map((x: any) => <span key={x.hero} className="ag-chip">{N(x.hero)} <em>{pc(x.share_of_lane_stage_here)}</em></span>)}</p>}
              {Array.isArray(w.my_rotations_before_10_00?.trips) && w.my_rotations_before_10_00.trips.length > 0 && (
                <p className="ag-rec-line">
                  <span>{t(T.laneRotations)}</span>
                  {w.my_rotations_before_10_00.trips.map((tr: any, i: number) => (
                    <span key={i} className="ag-chip">
                      {tr.from}–{tr.to} ({tr.seconds}{t(T.sec)}) · {tr.destination_region ? N(tr.destination_region) : (tr.destination_lane ? t(T.lane[tr.destination_lane] ?? { en: tr.destination_lane, zh: tr.destination_lane, ru: tr.destination_lane, es: tr.destination_lane }) : '—')}
                      {Array.isArray(tr.enemy_deaths_i_damaged) && tr.enemy_deaths_i_damaged.length > 0 ? ` · ${t(T.laneVisitDied)} ${tr.enemy_deaths_i_damaged.map((x: any) => N(x.hero)).join(', ')}` : ''}
                      {Array.isArray(tr.lane_partner_deaths_while_away) && tr.lane_partner_deaths_while_away.length > 0 ? ` · ${t(T.lanePartnerDied)} ${tr.lane_partner_deaths_while_away.map((x: any) => N(x.hero)).join(', ')}` : ''}
                    </span>
                  ))}
                </p>
              )}
              {w.roaming_before_10_00 && w.my_lane_seconds_by_third && (
                <p className="ag-rec-line">
                  <span>{t(T.laneTimeByThird)}</span>
                  {(['top', 'mid', 'bot'] as const).map((k) => typeof w.my_lane_seconds_by_third[k] === 'number' && (
                    <span key={k} className="ag-chip">{t(T.lane[k])} <em>{w.my_lane_seconds_by_third[k]}{t(T.sec)}</em></span>
                  ))}
                  {w.my_lane_seconds_by_third.base > 0 && <span className="ag-chip">{t(T.laneBase)} <em>{w.my_lane_seconds_by_third.base}{t(T.sec)}</em></span>}
                  {w.my_lane_seconds_by_third.dead > 0 && <span className="ag-chip">{t(T.dead)} <em>{w.my_lane_seconds_by_third.dead}{t(T.sec)}</em></span>}
                  {w.my_lane_seconds_by_third.not_known > 0 && <span className="ag-chip is-warn">{t(T.laneNotKnown)} <em>{w.my_lane_seconds_by_third.not_known}{t(T.sec)}</em></span>}
                </p>
              )}
              {w.roaming_before_10_00 && Array.isArray(w.roaming_trips_before_10_00) && w.roaming_trips_before_10_00.length > 0 && (
                <p className="ag-rec-line">
                  <span>{t(T.laneRoamTrips)}</span>
                  {w.roaming_trips_before_10_00.map((tr: any, i: number) => (
                    <span key={i} className="ag-chip">
                      {tr.from}–{tr.to} ({tr.duration_s}{t(T.sec)}) · {T.lane[tr.lane] ? t(T.lane[tr.lane]) : tr.lane}
                      {tr.traded_damage_with_enemy_hero === true ? ` · ${t(T.laneRoamTraded)}` : ''}
                      {typeof tr.enemy_deaths_in_lane === 'number' && tr.enemy_deaths_in_lane > 0 ? ` · ${t(T.laneRoamEnemyDied)} ${tr.enemy_deaths_in_lane}` : ''}
                      {typeof tr.ally_deaths_in_lane === 'number' && tr.ally_deaths_in_lane > 0 ? ` · ${t(T.laneRoamAllyDied)} ${tr.ally_deaths_in_lane}` : ''}
                      {typeof tr.my_death === 'string' ? ` · ${t(T.fightDied)} ${tr.my_death}` : ''}
                    </span>
                  ))}
                </p>
              )}
            </>
          );
        })()}
        {pro && <p className="ag-rec-line"><span>{N(pro.my_side_core)} : {N(pro.enemy_core)} · {pro.pro_games} {t(T.lanePro)}</span><span className="ag-chip">{t(T.laneProMean)} <em>{signed(pro.core_gold_difference_at_10_00.mean)}</em></span><span className="ag-chip">{t(T.laneThis)} <em>{signed(pro.core_gold_difference_at_10_00.this_game)}</em></span><span className="ag-chip">{N(pro.my_side_core)} {t(T.laneAhead)} <em>{pc(pro.share_of_pro_games_my_side_core_was_ahead)}</em></span></p>}
        {pub && <p className="ag-rec-line"><span>{N(pub.hero)} : {N(pub.against)} · {pub.lanes} {t(T.lanePub)}</span><span className="ag-chip">{t(T.lanePubWon)} <em>{pc(pub.share_won)}</em></span><span className="ag-chip">{t(T.lanePubLost)} <em>{pc(pub.share_lost)}</em></span></p>}
      </div>
    );
  }
  if (data.kind === 'lineup_timing') {
    const pc = (v: number | null | undefined) => (v == null ? '–' : `${(v * 100).toFixed(1)}%`);
    const groups = ['under_35_min', 'from_35_to_45_min', 'over_45_min'];
    const sides = ['my_team', 'enemy', 'radiant', 'dire'].filter((k) => r[k]);
    return (
      <div className="ag-rec">
        <p className="ag-rec-head">{r.bracket_name} · {t(T.timingPublic)}{r.this_game ? <> · {t(T.timingThis)} <b>{r.this_game.length}</b></> : null}</p>
        <p className="ag-rec-sub">{[sourceLabel(r.source, lang, 'timing'), r.patch ? t(T.patchTag).replace('{p}', r.patch) : null, r.weeks?.from && r.weeks?.to ? `${r.weeks.from} – ${r.weeks.to}` : null].filter(Boolean).join(' · ')}</p>
        <div className="ag-lane-scroll" tabIndex={0}>
          <table className="ag-lane">
            <thead><tr>{T.timingCols[lang].map((c) => <th key={c} scope="col">{c}</th>)}</tr></thead>
            {sides.map((k) => (
              <tbody key={k}>
                {r[k].heroes.map((h: any) => (
                  <tr key={h.hero} className={SIDE_CLASS[k === 'my_team' ? 'ally' : k === 'enemy' ? 'enemy' : ''] ?? ''}>
                    <th scope="row">{N(h.hero)}</th>
                    {groups.map((g) => <td key={g} className={r.this_game?.group === g ? 'is-now' : ''}>{pc(h[`win_rate_${g}`])}</td>)}
                    <td>{h.wins_more_in && T.timingLean[h.wins_more_in] ? t(T.timingLean[h.wins_more_in]) : '–'}</td>
                  </tr>
                ))}
                <tr className="ag-lane-sum">
                  <th scope="row">{t(T.timingSides[k])} · {t(T.timingMean)}</th>
                  {groups.map((g) => <td key={g}>{pc(r[k].mean_win_rate_of_its_heroes[g])}</td>)}
                  <td />
                </tr>
              </tbody>
            ))}
          </table>
        </div>
        <p className="ag-rec-note">{t(T.timingAlone)}</p>
      </div>
    );
  }
  return null;
}
