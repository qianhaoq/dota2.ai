import React from 'react';
import { Distances } from './Distances';
import { teamGold } from './teamGold';
import { buildingLabel, pretty, runeLabel, T, type EvidenceRenderCtx } from './shared';

export function renderMacroCard({ data, r, lang, t, N, doingOf, clockLink }: EvidenceRenderCtx): React.ReactElement | null {
  const down = r.roshan_down;
  const roshanClock = down?.killed_at && down?.cannot_respawn_before
    ? <span className="ag-chip">{t(T.roshanDeadAt)} {down.killed_at} · {t(T.roshanNotBefore).replace('{time}', down.cannot_respawn_before)}</span>
    : null;
  if (data.kind === 'building') {
    const sideChip = r.lost_by && T.buildingLostBy[r.lost_by]
      ? (
        <span className={`ag-chip ${r.lost_by === 'enemy' ? 'is-good' : 'is-warn'}`}>
          {t(T.buildingLostBy[r.lost_by])}
        </span>
      )
      : r.taken_by && T.timingSides[r.taken_by]
        ? <span className="ag-chip">{t(T.timingSides[r.taken_by])} · {t(T.tookIt)}</span>
        : null;
    return (
      <div className="ag-rec">
        <p className="ag-rec-head">{r.clock && <><b>{clockLink ? clockLink(r.clock, r) : r.clock}</b> · </>}{r.building ? buildingLabel(r.building, lang) : '—'}</p>
        {sideChip && <p className="ag-rec-line">{sideChip}</p>}
      </div>
    );
  }
  if (data.kind === 'window') {
    const money = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)}`;
    const itemChips = (list: any[]) => list.map((x: any) => <span key={x.ref} className="ag-chip">{x.clock} · {N(x.hero)} {x.name}</span>);
    // One window (window:N).
    if (r.ahead) {
      const lastKey = Object.keys(r).find((k) => /_big_items_in_the_last_\d+s$/.test(k));
      const sideOf = (k: string) => (k === 'my_team' ? t(T.mine) : t(T.theirs));
      return (
        <div className="ag-rec">
          <p className="ag-rec-head"><b>{r.clock}</b> · {t(r.ahead === 'my_team' ? T.winOurs : T.winTheirs)} · {t(T.winPeak)} {r.peak_lead.value} ({r.peak_lead.clock})</p>
          <p className="ag-rec-line"><span>{t(T.winTook)}</span><span className="ag-chip is-ally">{t(T.mine)} <em>{r.buildings_taken.my_team}</em></span><span className="ag-chip is-enemy">{t(T.theirs)} <em>{r.buildings_taken.enemy}</em></span></p>
          <p className="ag-rec-line"><span>{t(T.winFights)}</span><span className="ag-chip">{r.fights_lost_fewer_heroes.my_team} · {r.fights_lost_fewer_heroes.enemy}</span></p>
          {(['my_team', 'enemy'] as const).map((k) => r.big_items_finished[k].length > 0 && <p key={k} className="ag-rec-line"><span>{t(T.winItems)} · {sideOf(k)}</span>{itemChips(r.big_items_finished[k])}</p>)}
          {lastKey && r[lastKey].length > 0 && <p className="ag-rec-line"><span>{t(T.winLast)} · {sideOf(lastKey.startsWith('enemy') ? 'enemy' : 'my_team')}</span>{itemChips(r[lastKey])}</p>}
          <p className="ag-rec-note">{t(T.winEnded)} {r.ended.clock}{r.ended.by ? ` · ${t(T.winGameEnd)}` : ` · ${t(T.winLead)} ${money(r.ended.my_team_gold_lead)}`}</p>
        </div>
      );
    }
    // The whole game's lead and its windows (window).
    if (!r.my_team_gold_lead_at) return <div className="ag-rec"><p className="ag-rec-note">{t(T.winNone)}</p></div>;
    return (
      <div className="ag-rec">
        <p className="ag-rec-line"><span>{t(T.winLead)}</span>{Object.entries(r.my_team_gold_lead_at as Record<string, number>).map(([c, v]) => <span key={c} className={`ag-chip ${v > 0 ? 'is-ally' : v < 0 ? 'is-enemy' : ''}`}>{c} <em>{money(v)}</em></span>)}</p>
        <p className="ag-rec-line"><span className="ag-chip">{t(T.winHigh)} {r.highest_lead.clock} <em>{money(r.highest_lead.value)}</em></span><span className="ag-chip">{t(T.winLow)} {r.deepest_deficit.clock} <em>{money(r.deepest_deficit.value)}</em></span></p>
      </div>
    );
  }
  if (data.kind === 'decision' && r.kind === 'after_a_won_fight') {
    const mine = r.won_by === 'my_team';
    const losersRespawn = Array.isArray(r.losers_respawn_in) ? r.losers_respawn_in : [];
    const winnersBuildings = Array.isArray(r.buildings_winners_took) ? r.buildings_winners_took : null;
    const losersTookBack = Array.isArray(r.losers_took_back) ? r.losers_took_back : null;
    return (
      <div className="ag-rec">
        <p className="ag-rec-head"><b>{r.clock}</b> · {r.won_by && T.wonBy[r.won_by] ? t(T.wonBy[r.won_by]) : t(T.states.unknown)} · {r.deaths?.my_team ?? '–'} : {r.deaths?.enemy ?? '–'}</p>
        <p className="ag-rec-line"><span>{t(T.stillDead)} {r.losers_still_dead_10s_after ?? '–'}</span>{losersRespawn.map((x: any) => <span key={x.hero} className={`ag-chip ${mine ? 'is-enemy' : 'is-ally'}`}>{N(x.hero)}{x.seconds != null && <em>{x.seconds}{t(T.sec)}</em>}</span>)}</p>
        <p className="ag-rec-line"><span className={`ag-chip ${r.winners_did === 'took_a_building' ? (mine ? 'is-good' : 'is-warn') : r.winners_did === 'neither' && mine ? 'is-warn' : ''}`}>{r.winners_did && T.winnersDid[r.winners_did] ? t(T.winnersDid[r.winners_did]) : t(T.states.unknown)}</span>
          {winnersBuildings == null
            ? <span className="ag-none">{t(T.states.unknown)}</span>
            : winnersBuildings.map((b: any, i: number) => <span key={i} className="ag-chip">{b.clock} · {buildingLabel(b.building, lang)}</span>)}
          {roshanClock}
          {r.roshan_at && <span className="ag-chip">{r.won_by && T.roshanBy[r.won_by] ? t(T.roshanBy[r.won_by]) : t(T.roshanOwnerUnknown)} {r.roshan_at}</span>}
        </p>
        {r.losers_richest && <p className="ag-rec-line"><span>{r.won_by && T.richest[r.won_by] ? t(T.richest[r.won_by]) : ''}</span><span className={`ag-chip ${mine ? 'is-enemy' : 'is-ally'}`}>{N(r.losers_richest.hero)}{r.losers_richest.still_dead_10s_after === true ? r.losers_richest.respawn_in != null && <em>{r.losers_richest.respawn_in}{t(T.sec)}</em> : r.losers_richest.still_dead_10s_after === false && <em>{t(T.richestAlive)}</em>}</span></p>}
        {losersTookBack && losersTookBack.length > 0 && <p className="ag-rec-line"><span>{r.won_by && T.tookBack[r.won_by] ? t(T.tookBack[r.won_by]) : ''}</span>{losersTookBack.map((b: any, i: number) => <span key={i} className="ag-chip">{b.clock} · {buildingLabel(b.building, lang)}</span>)}</p>}
      </div>
    );
  }
  if (data.kind === 'decision' && r.kind === 'after_a_tower_fell') {
    const mine = r.taken_by === 'my_team';
    const chips = (list: any[], cls: string) => list.map((b: any, i: number) => <span key={i} className={`ag-chip ${cls}`}>{b.clock} · {buildingLabel(b.building, lang)}</span>);
    const nextBuildings = Array.isArray(r.buildings_takers_took_next) ? r.buildings_takers_took_next : null;
    const ownersTookBack = Array.isArray(r.owners_took_back) ? r.owners_took_back : null;
    const hitting = Array.isArray(r.hitting) ? r.hitting : null;
    return (
      <div className="ag-rec">
        <p className="ag-rec-head"><b>{r.clock}</b> · {r.taken_by && T.towerBy[r.taken_by] ? t(T.towerBy[r.taken_by]) : t(T.states.unknown)} {buildingLabel(r.building, lang)}{r.after_won_fight && <> · {t(T.afterFight)}</>}</p>
        <p className="ag-rec-line">
          <span className={`ag-chip ${r.takers_did === 'took_another_building' ? (mine ? 'is-good' : 'is-warn') : ''}`}>{r.takers_did && T.takersDid[r.takers_did] ? t(T.takersDid[r.takers_did]) : t(T.states.unknown)}</span>
          {nextBuildings == null ? <span className="ag-none">{t(T.states.unknown)}</span> : chips(nextBuildings, '')}
          {roshanClock}
          {r.roshan_at && <span className="ag-chip">{r.taken_by && T.roshanBy[r.taken_by] ? t(T.roshanBy[r.taken_by]) : t(T.roshanOwnerUnknown)} {r.roshan_at}</span>}
        </p>
        {ownersTookBack && ownersTookBack.length > 0 && <p className="ag-rec-line"><span>{r.taken_by && T.tradedBack[r.taken_by] ? t(T.tradedBack[r.taken_by]) : ''}</span>{chips(ownersTookBack, mine ? 'is-warn' : 'is-good')}</p>}
        {hitting == null
          ? <p className="ag-rec-line"><span>{t(T.hitting)}</span><span className="ag-none">{t(T.states.unknown)}</span></p>
          : hitting.length > 0 && <p className="ag-rec-line"><span>{t(T.hitting)} {hitting.length}</span>{hitting.map((h: string) => <span key={h} className={`ag-chip ${mine ? 'is-ally' : 'is-enemy'}`}>{N(h)}</span>)}</p>}
        {r.me && T.meAtTower[r.me] && <p className="ag-rec-line"><span className="ag-chip is-me">{t(T.meAtTower[r.me])}{r.my_place && <> · {N(r.my_place)}</>}{r.distance_from_its_hitters != null && <em>{r.distance_from_its_hitters} {t(T.away)}</em>}</span></p>}
      </div>
    );
  }
  if (data.kind === 'decision' && r.kind === 'fight_after_a_big_item') {
    const items = Array.isArray(r.items) ? r.items : [];
    const sideKnown = data.subject_side !== null;
    return (
      <div className="ag-rec">
        <p className="ag-rec-head"><b>{r.clock}</b> · {t(T.afterItems)}{sideKnown && <> · {r.deaths?.my_team ?? '–'} : {r.deaths?.enemy ?? '–'}</>}</p>
        <p className="ag-rec-line">{items.map((it: any, i: number) => <span key={i} className={`ag-chip ${!sideKnown ? '' : it.side === 'my_team' ? 'is-ally' : 'is-enemy'}`}>{N(it.hero)} · {N(it.item)}<em>{it.clock}</em></span>)}</p>
        {sideKnown && <p className="ag-rec-line">
          <span className={`ag-chip ${r.lost_fewer === 'my_team' ? 'is-good' : r.lost_fewer === 'enemy' ? 'is-warn' : ''}`}>{r.lost_fewer && T.lostFewer[r.lost_fewer] ? t(T.lostFewer[r.lost_fewer]) : t(T.states.unknown)}</span>
          {r.my_team_gold_lead != null && <span>{teamGold(r.my_team_gold_lead, lang, r.gold_sample)}</span>}
        </p>}
      </div>
    );
  }
  // key_moments: the falling stretch with its fights, and where the player was when the chance was lost. The chance
  // itself is a ruler for ranking, not a number the reader is shown.
  if (data.kind === 'moments' && r.read === true) {
    const split = r.falls_by_my_part ?? {};
    const parts = ['in_it', 'dead', 'elsewhere', 'not_known'].filter((k) => typeof split[k] === 'number' && split[k] > 0);
    return (
      <div className="ag-rec">
        {r.stretch && (
          <p className="ag-rec-line"><span>{t(T.momentsStretch)} · {r.stretch.from}–{r.stretch.to}</span>
            {(r.stretch.fights ?? []).map((f: any) => <span key={f.ref} className="ag-chip">{f.clock}{f.me && T.momentsPart[f.me] && <em>{t(T.momentsPart[f.me])}</em>}</span>)}
          </p>
        )}
        <p className="ag-rec-line"><span>{t(T.momentsSplit)}</span>
          {parts.length ? parts.map((k) => <span key={k} className="ag-chip">{t(T.momentsPart[k])}<em>{Math.round(split[k] * 100)}%</em></span>)
            // "No fight lost any" only when every fight was read; with unread fights it is not known.
            : <span className="ag-none">{r.fights_not_read > 0 ? t(T.momentsUnknown) : t(T.momentsNone)}</span>}
        </p>
        {r.fights_not_read > 0 && <p className="ag-rec-line"><span className="ag-none">{t(T.momentsNotRead)}</span><span className="ag-chip">{r.fights_not_read}</span></p>}
      </div>
    );
  }
  // One Tormentor kill (roshan:<hero>:t<n>): when, whose, who landed it, and optional Trace v6 Shard recipient.
  if (data.kind === 'roshan' && /:t\d+$/.test(String(r.ref ?? ''))) {
    return (
      <div className="ag-rec">
        <p className="ag-rec-head"><b>{r.clock}</b>{r.taken_by && T.tormentorBy[r.taken_by] && <> · {t(T.tormentorBy[r.taken_by])}</>}</p>
        <p className="ag-rec-line">
          {r.killed_by && <span className="ag-chip">{t(T.tormentorKilledBy)} {N(r.killed_by)}</span>}
          {r.shard_recipient && <span className="ag-chip is-good">{t(T.tormentorShard)} {N(r.shard_recipient)}</span>}
        </p>
      </div>
    );
  }
  if (data.kind === 'roshan' && (r.aegis_holder || r.killed_by || r.attempt || r.seen_by)) {
    const mine = r.taken_by === 'my_team';
    const heroes = (list: string[] | null, cls: string) => (list == null ? <span className="ag-none">–</span> : list.length ? list.map((h) => <span key={h} className={`ag-chip ${cls}`}>{N(h)}</span>) : <span className="ag-none">{t(T.nobody)}</span>);
    const takenNext = Array.isArray(r.buildings_taking_side_took_in_the_next_300s) ? r.buildings_taking_side_took_in_the_next_300s : null;
    const otherNext = Array.isArray(r.buildings_other_side_took_in_the_next_300s) ? r.buildings_other_side_took_in_the_next_300s : null;
    const fightsNext = Array.isArray(r.fights_in_the_next_300s) ? r.fights_in_the_next_300s : [];
    return (
      <div className="ag-rec">
        <p className="ag-rec-head"><b>{r.clock}</b> · {r.taken_by && T.roshanBy[r.taken_by] ? t(T.roshanBy[r.taken_by]) : t(T.roshanOwnerUnknown)}{r.place && <> · {N(r.place)}</>}</p>
        <p className="ag-rec-line">
          {roshanClock}
          {r.killed_by && <span className="ag-chip">{t(T.roshanKilledBy)} {N(r.killed_by)}</span>}
          {r.aegis_holder
            ? <span className="ag-chip">{t(T.aegisHolder)} {N(r.aegis_holder)}{r.aegis_stolen && <> · {t(T.aegisStolen)}</>} · {t(T.aegisEnd[r.aegis] ?? T.aegisEnd.unknown)}{(r.aegis_used_at ?? r.aegis_expired_at) && <em>{r.aegis_used_at ?? r.aegis_expired_at}</em>}</span>
            : <span className="ag-chip">{t(T.aegisHolder)} · {r.aegis == null ? t(T.states.unknown) : t(T.roshanNoPickup)}</span>}
          {r.me && T.roshanMe[r.me] && <span className="ag-chip is-me">{t(T.roshanMe[r.me])}</span>}
        </p>
        {r.attempt && (
          <>
            <p className="ag-rec-line"><span>{t(T.roshanAttempt)} · {t(T.roshanFrom)} {r.attempt.started} · {r.attempt.seconds}{t(T.sec)}</span>
              {r.attempt.heroes_hitting.map((x: any) => <span key={x.hero} className={`ag-chip ${mine ? 'is-ally' : 'is-enemy'}`}>{N(x.hero)}<em>{x.damage}</em></span>)}
              {r.attempt.other_side_hitting.map((x: any) => <span key={x.hero} className={`ag-chip ${mine ? 'is-enemy' : 'is-ally'}`}>{N(x.hero)}<em>{t(T.roshanOtherHit)} · {x.damage}</em></span>)}
            </p>
            {/* Where the other side stood when the attempt began: a place and a distance, never what they could see. */}
            {r.taken_by && T.roshanOthers[r.taken_by] && (
              <p className="ag-rec-line"><span>{t(T.roshanOthers[r.taken_by])}</span>
                {r.attempt.other_side_when_it_began.map((x: any) => <span key={x.hero} className={`ag-chip ${mine ? 'is-enemy' : 'is-ally'}`}>{N(x.hero)}<em>{x.dead ? t(T.dead) : x.place == null ? t(T.noPosition) : <>{N(x.place)}{x.distance != null && <> · {x.distance} {t(T.away)}</>}</>}</em></span>)}
              </p>
            )}
          </>
        )}
        {r.where_not_known
          ? <p className="ag-rec-line"><span className="ag-none">{t(T.roshanWhereNotKnown)}</span></p>
          : <p className="ag-rec-line"><span>{t(T.atRoshan)}</span>{heroes(r.taking_side_near, mine ? 'is-ally' : 'is-enemy')}{heroes(r.other_side_near, mine ? 'is-enemy' : 'is-ally')}</p>}
        <p className="ag-rec-line"><span>{t(T.next300)}</span>
          {takenNext == null || otherNext == null ? (
            <span className="ag-none">{t(T.states.unknown)}</span>
          ) : (
            <>
              {[...takenNext.map((b: any) => ({ ...b, cls: mine ? 'is-good' : 'is-warn' })), ...otherNext.map((b: any) => ({ ...b, cls: mine ? 'is-warn' : 'is-good' }))]
                .sort((a: any, b: any) => a.clock.localeCompare(b.clock, undefined, { numeric: true }))
                .map((b: any, i: number) => <span key={i} className={`ag-chip ${b.cls}`}>{b.clock} · {buildingLabel(b.building, lang)}</span>)}
              {takenNext.length + otherNext.length === 0 && <span className="ag-none">{t(T.nobody)}</span>}
            </>
          )}
        </p>
        {fightsNext.length > 0 && <p className="ag-rec-line"><span>{t(T.fightsAfter)}</span>{fightsNext.map((f: any) => <span key={f.fight} className="ag-chip">{f.clock} · {f.aegis_side_deaths ?? '–'} : {f.other_side_deaths ?? '–'}</span>)}</p>}
      </div>
    );
  }
  if (data.kind === 'sieges' && r.building) {
    const actor = data.ref?.split(':')[1];
    const foreign = data.subject_side !== undefined && data.subject_side !== 'me';
    const known = data.subject_side !== null;
    const row = (h: any) => <span key={h.hero} className="ag-chip">{N(h.hero)}{doingOf(h) && ` · ${doingOf(h)}`}{h.distance != null && <em>{h.distance} {t(T.away)}</em>}{h.respawn_in != null && <em>{t(T.respawn)} {h.respawn_in}{t(T.sec)}</em>}{h.tp_ready != null && <em>{t(T.tp[String(h.tp_ready)])}</em>}</span>;
    const list = (heroes: string[], cls: string) => (heroes.length ? heroes.map((h) => <span key={h} className={`ag-chip ${cls}`}>{N(h)}</span>) : <span className="ag-none">{t(T.nobody)}</span>);
    const mine = r.pushed_by === 'my_team';
    return (
      <div className="ag-rec">
        <p className="ag-rec-head"><b>{r.clock}–{r.until}</b> · {buildingLabel(r.building, lang)}{known && <> · {t(T.pushedBy[r.pushed_by])}</>}</p>
        <p className="ag-rec-line">
          <span className={`ag-chip ${known && r.took_it ? (mine ? 'is-good' : 'is-warn') : ''}`}>{r.took_it ? <>{t(T.tookIt)} {clockLink && r.fell_at ? clockLink(r.fell_at) : r.fell_at}</> : t(T.stood)}</span>
          {!foreign && T.meAt[r.me] && <span className="ag-chip is-me">{t(T.meAt[r.me])}</span>}
        </p>
        {/* The rows further down are from the push's start; this one is the player at the second the building fell. */}
        {r.me_when_it_fell && <p className="ag-rec-line">
          {r.me_when_it_fell.distance != null && <span>{t(T.hittersCenter)}</span>}
          <span className={foreign ? 'ag-chip' : 'ag-chip is-me'}>
            {foreign ? N(actor) + ' · ' + r.fell_at : t(T.meWhenFell)} · {r.me_when_it_fell.known === false ? t(T.placeUnknown) : doingOf(r.me_when_it_fell)}
            {r.me_when_it_fell.distance != null && <em>{r.me_when_it_fell.distance} {t(T.away)}</em>}
            {r.me_when_it_fell.respawn_in != null && <em>{t(T.respawn)} {r.me_when_it_fell.respawn_in}{t(T.sec)}</em>}
          </span>
        </p>}
        <p className="ag-rec-line"><span>{t(T.hitting)} {r.hitting.length}</span>{list(r.hitting, !known ? '' : mine ? 'is-ally' : 'is-enemy')}</p>
        {r.owners_near != null && <p className="ag-rec-line"><span>{t(T.ownersNear)} {r.owners_near.length}</span>{list(r.owners_near, !known ? '' : mine ? 'is-enemy' : 'is-ally')}</p>}
        {r.owners_observed_near?.length > 0 && <p className="ag-rec-line"><span>{t(T.observedNear)}</span>{list(r.owners_observed_near, !known ? '' : mine ? 'is-enemy' : 'is-ally')}</p>}
        {r.owners_position_unknown?.length > 0 && <p className="ag-rec-line"><span>{t(T.placeUnknown)}</span>{list(r.owners_position_unknown, '')}</p>}
        <Distances t={t} N={N} clockLink={clockLink} actor={actor}
          columns={[{ label:t(T.positionSample), sample:r.positions_from_me_at_fall }]} />
        {[...r.owners_not_near, ...r.pushing_side_not_hitting].some(h => h.distance != null) &&
          <p className="ag-rec-sub">{r.clock} · {t(T.hittersCenter)}</p>}
        {r.owners_not_near.length > 0 && <p className="ag-rec-line"><span>{t(T.ownersAway)}</span>{r.owners_not_near.map(row)}</p>}
        {r.pushing_side_not_hitting.length > 0 && <p className="ag-rec-line"><span>{t(T.pushOthers)}</span>{r.pushing_side_not_hitting.map(row)}</p>}
      </div>
    );
  }
  if (data.kind === 'tempo') {
    const w = r.fights_where; const hit = r.buildings_team_took_where;
    return (
      <div className="ag-rec">
        <p className="ag-rec-head">{N(r.hero)} · {r.duration.clock}</p>
        <div className="ag-lane-scroll" tabIndex={0}>
          <table className="ag-lane">
            <thead><tr>{T.tempoCols[lang].map((c) => <th key={c} scope="col">{c}</th>)}</tr></thead>
            <tbody>
              {Object.keys(r.buildings_team_took_by_phase as Record<string, number>).map((p) => (
                <tr key={p}>
                  <th scope="row">{p}</th>
                  {['buildings_team_took_by_phase', 'buildings_opponents_took_by_phase', 'team_hero_deaths_by_phase', 'opponents_hero_deaths_by_phase'].map((m) => <td key={m}>{r[m]?.[p] ?? '–'}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="ag-rec-line"><span>{t(T.tempoFirst)}</span>{(['by_team', 'by_opponents'] as const).map((k) => <span key={k} className="ag-chip">{t(T.tempoTeams[k.slice(3)])} <em>{r.first_building_taken[k] ?? '–'}</em></span>)}</p>
        <p className="ag-rec-line"><span>{t(T.tempoWon)}</span><span className="ag-chip">{w.team_lost_fewer_heroes.length}</span><span className="ag-chip">{t(T.tempoThen)} <em>{w.team_lost_fewer_heroes_and_took_a_building_within_120s.length}</em></span></p>
        <p className="ag-rec-line"><span>{t(T.tempoLost)}</span><span className="ag-chip">{w.opponents_lost_fewer_heroes.length}</span><span className="ag-chip">{t(T.tempoThen)} <em>{w.opponents_lost_fewer_heroes_and_took_a_building_within_120s.length}</em></span></p>
        <p className="ag-rec-line"><span>{t(T.tempoThere)}</span><span className="ag-chip">{w.hero_was_there.length} / {r.fights_total}</span></p>
        <p className="ag-rec-line"><span>{t(T.tempoHit)}</span><span className="ag-chip">{hit.hero_damaged_it.length} / {r.buildings_total.team_took}</span></p>
      </div>
    );
  }
  if (data.kind === 'phase') {
    const pc = (v: number | null) => (v == null ? '–' : `${Math.round(v * 100)}%`);
    return (
      <div className="ag-rec">
        <p className="ag-rec-head"><b>{r.clock}</b></p>
        {r.buildings.length > 0 && <p className="ag-rec-line"><span>{t(T.tempoBuildings)}</span>{r.buildings.map((b: any, i: number) => <span key={i} className={`ag-chip ${b.taken_by === 'team' ? 'is-ally' : 'is-enemy'}`}>{b.clock} · {t(T.tempoTeams[b.taken_by === 'team' ? 'opponents' : 'team'])} {buildingLabel(b.building, lang)}</span>)}</p>}
        {r.fights.length > 0 && <p className="ag-rec-line"><span>{t(T.tempoFights)}</span>{r.fights.map((f: any) => <span key={f.overview_fight} className="ag-chip">{f.clock} · {f.team_deaths} : {f.opponents_deaths}{f.hero_was_there === false ? <em>{t(T.tempoAway)}</em> : null}</span>)}</p>}
        <p className="ag-rec-sub">{t(T.tempoAlive)} · {r.hero_alive_seconds} {t(T.sec)}</p>
        <p className="ag-rec-line">{Object.entries(r.hero_share_of_alive_time as Record<string, number | null>).map(([k, v]) => <span key={k} className="ag-chip">{T.tempoShare[k] ? t(T.tempoShare[k]) : pretty(k)} <em>{pc(v)}</em></span>)}</p>
        {r.hero_most_time_in && r.hero_most_time_in.length > 0 && <p className="ag-rec-line"><span>{t(T.tempoMost)}</span>{r.hero_most_time_in.map((x: any) => <span key={x.place} className="ag-chip">{N(x.place)} <em>{pc(x.share_of_alive_time)}</em></span>)}</p>}
        <p className="ag-rec-line"><span>{t(T.tempoDamage)}</span><span className="ag-chip">{r.hero_damage_to_buildings}</span><span className="ag-chip">{t(T.tempoOfTeam)} <em>{r.team_heroes_damage_to_buildings}</em></span></p>
      </div>
    );
  }
  if (data.kind === 'macro') {
    // Individual team smoke (`macro:<hero>:smoke:<n>`).
    if (Array.isArray(r.heroes) && r.side && T.macroSmokeBy[r.side]) {
      const mine = r.side === 'my_team';
      return (
        <div className="ag-rec">
          <p className="ag-rec-head"><b>{r.clock}</b> · {t(T.macroSmokeBy[r.side])}{r.duration_s != null && <> · {r.duration_s}{t(T.sec)}</>}</p>
          {r.used_by && <p className="ag-rec-line"><span>{t(T.macroUsedBy)}</span><span className={`ag-chip ${mine ? 'is-ally' : 'is-enemy'}`}>{N(r.used_by)}</span></p>}
          <p className="ag-rec-line"><span>{t(T.macroSmokedHeroes)} {r.heroes.length}</span>{r.heroes.map((h: string) => <span key={h} className={`ag-chip ${mine ? 'is-ally' : 'is-enemy'}`}>{N(h)}</span>)}</p>
          {(r.start_place || r.end_place || r.end_cause) && (
            <p className="ag-rec-line">
              {(r.start_place || r.end_place) && <span className="ag-chip">{t(T.macroSmokeRoute)} {r.start_place ? N(r.start_place) : '–'} → {r.end_place ? N(r.end_place) : '–'}</span>}
              {r.end_cause && T.macroSmokeCause[r.end_cause] && <span className="ag-chip">{t(T.macroSmokeCause[r.end_cause])}</span>}
            </p>
          )}
          {r.ended_at && <p className="ag-rec-line"><span>{t(T.macroSmokeEnded)}</span><span className="ag-chip">{r.ended_at}</span></p>}
          {r.outcome_within_20s_of_break && (
            <p className="ag-rec-line">
              <span>{t(T.macroSmoke20s)}</span>
              <span className="ag-chip">{t(T.mine)} <em>{r.outcome_within_20s_of_break.my_team_deaths}</em></span>
              <span className="ag-chip">{t(T.theirs)} <em>{r.outcome_within_20s_of_break.enemy_deaths}</em></span>
            </p>
          )}
        </div>
      );
    }
    // Individual buyback (`macro:<hero>:bb:<n>`).
    if (typeof r.hero === 'string' && r.side && 'died_within_60s_after_buyback' in r) {
      const mine = r.side === 'my_team';
      return (
        <div className="ag-rec">
          <p className="ag-rec-head"><b>{r.clock}</b> · {t(T.macroBuyback)} · {N(r.hero)}</p>
          <p className="ag-rec-line">
            <span className={`ag-chip ${mine ? 'is-ally' : 'is-enemy'}`}>{N(r.hero)}</span>
            {r.died_within_60s_after_buyback === true && <span className="ag-chip is-warn">{t(T.macroDieback60s)}</span>}
            {r.died_within_60s_after_buyback !== true && r.died_during_480s_cooldown === true && <span className="ag-chip">{t(T.macroDiedDuringCd)}</span>}
            {r.estimated_buyback_cost != null && <span className="ag-chip">{t(T.macroBbCost)} <em>{r.estimated_buyback_cost}</em></span>}
          </p>
        </div>
      );
    }
    // Individual power-rune activation (`macro:<hero>:rune:<n>`).
    if (typeof r.hero === 'string' && typeof r.kind === 'string' && r.side) {
      const mine = r.side === 'my_team';
      return (
        <div className="ag-rec">
          <p className="ag-rec-head"><b>{r.clock}</b> · {t(T.macroRune)} · {runeLabel(r.kind, lang)}</p>
          <p className="ag-rec-line">
            <span className={`ag-chip ${mine ? 'is-ally' : 'is-enemy'}`}>{N(r.hero)}</span>
            {r.duration_s != null && <span className="ag-chip">{r.duration_s}{t(T.sec)}</span>}
          </p>
        </div>
      );
    }
    // Individual late-game death (`macro:<hero>:ld:<n>`).
    if ('on_buyback_cooldown' in r && typeof r.clock === 'string') {
      const bLost = Array.isArray(r.my_team_buildings_lost) ? r.my_team_buildings_lost : null;
      const rosh = r.enemy_roshan && typeof r.enemy_roshan === 'object' ? r.enemy_roshan : null;
      return (
        <div className="ag-rec">
          <p className="ag-rec-head"><b>{r.clock}</b> · {t(T.macroLateDeath)}</p>
          <p className="ag-rec-line">
            {typeof r.bought_back === 'string'
              ? <span className="ag-chip">{t(T.boughtBack)} <em>{r.bought_back}</em></span>
              : r.bought_back === false
                ? <span className="ag-chip">{t(T.macroNoBb)}</span>
                : null}
            {r.on_buyback_cooldown === true && <span className="ag-chip is-warn">{t(T.macroOnBbCd)}</span>}
            {r.liquid_gold != null && <span className="ag-chip">{t(T.macroLiquidGold)} <em>{r.liquid_gold}</em></span>}
            {r.estimated_buyback_cost != null && <span className="ag-chip">{t(T.macroBbCost)} <em>{r.estimated_buyback_cost}</em></span>}
            {typeof r.respawned === 'string' && (
              <span className="ag-chip">
                {t(T.macroRespawned)} <em>{r.respawned}{r.seconds_dead != null ? ` (${r.seconds_dead}${t(T.sec)})` : ''}</em>
              </span>
            )}
            {r.dead_at_game_end === true && <span className="ag-chip is-warn">{t(T.macroDeadAtEnd)}</span>}
          </p>
          {r.alive_5s_after_death && typeof r.alive_5s_after_death === 'object' && (
            <p className="ag-rec-line">
              <span>{t(T.macroAlive5s)}</span>
              <span className="ag-chip is-ally">{t(T.mine)} <em>{r.alive_5s_after_death.my_team}</em></span>
              <span className="ag-chip is-enemy">{t(T.theirs)} <em>{r.alive_5s_after_death.enemy}</em></span>
            </p>
          )}
          {bLost != null && (
            <p className="ag-rec-line">
              <span>{t(T.macroBuildingsLost)}</span>
              {bLost.length === 0 ? (
                <span className="ag-chip">{t(T.macroNoObjectivesLost)}</span>
              ) : (
                bLost.map((b: any, idx: number) => (
                  <span key={`${b.clock}-${b.building}-${idx}`} className={`ag-chip ${b.while_dead ? 'is-warn' : ''}`}>
                    <b>{b.clock}</b> · {buildingLabel(b.building, lang)}
                    {b.while_dead === true
                      ? <em> ({t(T.macroWhileDead)})</em>
                      : b.while_dead === false && b.seconds_after_respawn != null
                        ? <em> (+{b.seconds_after_respawn}{t(T.sec)} {t(T.macroAfterRespawn)})</em>
                        : null}
                  </span>
                ))
              )}
            </p>
          )}
          {rosh && (
            <p className="ag-rec-line">
              <span>{t(T.macroEnemyRoshan)}</span>
              <span className={`ag-chip ${rosh.while_dead ? 'is-warn' : ''}`}>
                {rosh.attempt_started && <>{t(T.macroRoshAttempt)} <b>{rosh.attempt_started}</b> · </>}
                {rosh.killed_at && <>{t(T.macroRoshKilled)} <b>{rosh.killed_at}</b></>}
                {!rosh.killed_at && rosh.aegis_picked_up_at && <b>{rosh.aegis_picked_up_at}</b>}
                {rosh.while_dead === true
                  ? <em> ({t(T.macroWhileDead)})</em>
                  : rosh.while_dead === false && rosh.seconds_after_respawn != null
                    ? <em> (+{rosh.seconds_after_respawn}{t(T.sec)} {t(T.macroAfterRespawn)})</em>
                    : null}
              </span>
            </p>
          )}
        </div>
      );
    }
    // Individual pre-death buyback drain (`macro:<hero>:bbdrain:<n>`).
    if (typeof r.death_clock === 'string' && Array.isArray(r.purchases_in_90s_before)) {
      return (
        <div className="ag-rec">
          <p className="ag-rec-head"><b>{r.death_clock}</b> · {t(T.macroBbDrain)}</p>
          <p className="ag-rec-line">
            {r.estimated_buyback_cost != null && <span className="ag-chip">{t(T.macroBbCost)} <em>{r.estimated_buyback_cost}</em></span>}
            {r.liquid_gold_after_death != null && <span className="ag-chip">{t(T.macroLiquidGold)} <em>{r.liquid_gold_after_death}</em></span>}
            {r.deficit != null && <span className="ag-chip is-warn">{t(T.macroDeficit)} <em>{r.deficit}</em></span>}
          </p>
          {r.purchases_in_90s_before.length > 0 && (
            <p className="ag-rec-line">
              <span>{t(T.macroSpent90s)} ({r.total_spent_in_90s})</span>
              {r.purchases_in_90s_before.map((p: any, idx: number) => (
                <span key={`${p.clock}-${p.item}-${idx}`} className="ag-chip is-warn">
                  {p.clock} · {N(p.item)} <em>{p.cost}</em>
                </span>
              ))}
            </p>
          )}
        </div>
      );
    }
    // Individual Glyph (`macro:<hero>:glyph:<n>`) or Scan (`macro:<hero>:scan:<n>`).
    if (typeof r.ref === 'string' && (r.ref.includes(':glyph:') || r.ref.includes(':scan:')) && typeof r.clock === 'string' && r.side) {
      const isScan = r.ref.includes(':scan:');
      const mine = r.side === 'my_team';
      return (
        <div className="ag-rec">
          <p className="ag-rec-head"><b>{r.clock}</b> · {t(isScan ? T.macroScan : T.macroGlyph)}</p>
          <p className="ag-rec-line">
            <span className={`ag-chip ${mine ? 'is-ally' : 'is-enemy'}`}>{t(mine ? T.mine : T.theirs)}</span>
            {isScan && r.region && <span className="ag-chip">{N(r.region)}</span>}
          </p>
        </div>
      );
    }
    // Individual Wisdom XP recipient grant (`macro:<hero>:wisdom:<n>`).
    if (typeof r.ref === 'string' && r.ref.includes(':wisdom:') && typeof r.window === 'string' && r.side) {
      const mine = r.side === 'my_team';
      return (
        <div className="ag-rec">
          <p className="ag-rec-head"><b>{r.window}</b> · {t(T.macroWisdom)}</p>
          <p className="ag-rec-line">
            <span className={`ag-chip ${mine ? 'is-ally' : 'is-enemy'}`}>{t(mine ? T.mine : T.theirs)}</span>
            {r.hero && <span className="ag-chip">{N(r.hero)}</span>}
            {r.xp != null && <span className="ag-chip">+{r.xp} XP</span>}
          </p>
        </div>
      );
    }
    // Individual interrupted TP (`macro:<hero>:tp:<n>`).
    if (typeof r.ref === 'string' && r.ref.includes(':tp:') && typeof r.clock === 'string' && r.side) {
      const mine = r.side === 'my_team';
      return (
        <div className="ag-rec">
          <p className="ag-rec-head"><b>{r.clock}</b> · {t(T.macroTpInterrupted)} · {N(r.hero)}</p>
          <p className="ag-rec-line">
            <span className={`ag-chip ${mine ? 'is-ally' : 'is-enemy'}`}>{N(r.hero)}</span>
            {r.from_place && <span className="ag-chip">{N(r.from_place)}</span>}
            {r.interrupted_by && <span className="ag-chip is-warn">{t(T.macroInterruptedBy)} {N(r.interrupted_by)}</span>}
            {r.interrupted_at && <span className="ag-chip">{r.interrupted_at}</span>}
          </p>
        </div>
      );
    }
    // Summary (`macro:<hero>`).
    return (
      <div className="ag-rec">
        <p className="ag-rec-head">{N(r.hero)}</p>
        <p className="ag-rec-line">
          {r.my_team_smokes_total != null && <span className="ag-chip">{t(T.macroSummarySmokes)} <em>{r.my_team_smokes_total} : {r.enemy_smokes_total}</em></span>}
          {r.my_team_power_runes_total != null && <span className="ag-chip">{t(T.macroSummaryRunes)} <em>{r.my_team_power_runes_total} : {r.enemy_power_runes_total}</em></span>}
          {r.my_team_buybacks_total != null && <span className="ag-chip">{t(T.macroSummaryBuybacks)} <em>{r.my_team_buybacks_total} : {r.enemy_buybacks_total}</em></span>}
        </p>
      </div>
    );
  }
  if (data.kind === 'wards') {
    // Individual placement (`wards:<hero>:<n>`).
    if (r.kind === 'observer' || r.kind === 'sentry') {
      return (
        <div className="ag-rec">
          <p className="ag-rec-head"><b>{r.clock}</b> · {t(r.kind === 'observer' ? T.wardObs : T.wardSen)}{r.place && <> · {N(r.place)}</>}</p>
          <p className="ag-rec-line">
            <span>{t(T.wardLifespan)}</span>
            {r.lifespan_s != null
              ? <span className={`ag-chip ${r.kind === 'observer' && r.lifespan_s < 90 ? 'is-warn' : ''}`}>{r.lifespan_s}{t(T.sec)}</span>
              : <span className="ag-chip">{t(T.wardStillUp)}</span>}
          </p>
          {r.near_objective && (
            <p className="ag-rec-line">
              <span>{t(T.wardNearObj)}</span>
              <span className="ag-chip">{r.near_objective.clock} · {r.near_objective.building ? buildingLabel(r.near_objective.building, lang) : t(T.roshan)}</span>
            </p>
          )}
        </div>
      );
    }
    // Summary (`wards:<hero>`).
    if (r.read === true) {
      return (
        <div className="ag-rec">
          <p className="ag-rec-head">{N(r.hero)}</p>
          <p className="ag-rec-line">
            <span className="ag-chip">{t(T.wardObs)} <em>{r.observers_placed}</em></span>
            <span className="ag-chip">{t(T.wardSen)} <em>{r.sentries_placed}</em></span>
            {r.observers_killed != null && <span className="ag-chip">{t(T.wardObsKilled)} <em>{r.observers_killed}</em></span>}
            {r.sentries_killed != null && <span className="ag-chip">{t(T.wardSenKilled)} <em>{r.sentries_killed}</em></span>}
            {r.my_observers_short_lived_under_90s != null && <span className="ag-chip">{t(T.wardShortLived)} <em>{r.my_observers_short_lived_under_90s}</em></span>}
            {r.my_observer_median_lifespan_s != null && <span className="ag-chip">{t(T.wardMedianLife)} <em>{r.my_observer_median_lifespan_s}{t(T.sec)}</em></span>}
          </p>
        </div>
      );
    }
  }
  return null;
}
