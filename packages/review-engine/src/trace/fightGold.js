// Team gold is a minute sample. The fight's first exchange, its first
// death and the sampled minute can all be different. For net worth the
// replay doesn't even record which second of the minute was sampled.
export function goldSample(delta, source, at) {
  if (!Number.isFinite(delta) || !source || !Number.isFinite(at) || at < 0) return null;
  // "minute" in the fact envelope would issue an exact :00 clock as well.
  return { minute_index: Math.floor(at / 60), source, ahead: delta > 0 ? 'my_team' : delta < 0 ? 'enemy' : 'even' };
}

export function fightGold(lead, source, at, team) {
  const delta = Number.isFinite(lead) && team === 3 ? -lead : team === 2 ? lead : null;
  const gold_sample = goldSample(delta, source, at);
  return {
    ...(gold_sample ? { my_team_gold_lead: delta } : {}),
    gold_sample,
  };
}
