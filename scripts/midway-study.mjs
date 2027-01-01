// Offline walkthrough only. Check the regular inspection tool's answer so a
// stale attachment or a missing row cannot play a prewritten match verdict.
export function midwayStudy(brief, question, transcript) {
  if (brief.mode !== 'review' || brief.hero_key !== 'sniper') return null;
  const run = transcript.find(t => t.ref === 'midway:run:sniper');
  if (!run?.match || run.has_live_replay_trace) return null;
  const pick = (zh, en, ru, es) => ({ zh, en, ru, es })[brief.lang];
  const requested = question.match(/\b\d{1,2}:\d\d\b/g) ?? [];
  for (const log of run.match.my_record?.boss_combat_log ?? []) {
    const clocks = log.boss_kill_clocks;
    const clock = requested.length ? clocks?.find(t => requested.includes(t)) : clocks?.[0];
    if (!clock || !log.boss) continue;
    const boss = log.boss;
    return pick(
      `${clock} 收掉你的是${boss}。战报没记最后一招，也没有你当时的站位。光凭这条击杀记录，判断不了手雷能不能救你。`,
      `${clock} — ${boss} got the last hit. The log gives neither the killing spell nor your position. We can't tell whether a grenade would have saved you.`,
      `${clock} — последний удар нанёс ${boss}. В журнале нет ни названия способности, ни твоей позиции. Неясно, спасла бы тебя граната.`,
      `${clock} — ${boss} dio el último golpe. El registro no indica qué habilidad te alcanzó ni dónde estabas. No se sabe si la granada te habría salvado.`,
    );
  }
  const skill = brief.lang === 'zh' ? '暗杀' : 'Assassinate';
  const rows = (run.match.verified_replay_battles ?? []).flatMap(f => {
    const hit = f.direct_damage?.find(h => h.source === skill);
    if (!hit || hit.share_of_direct_pct == null || !f.first_contact_clock) return [];
    return [{ boss: f.boss, t: f.first_contact_clock, d: hit.amount, pct: hit.share_of_direct_pct }];
  });
  const selected = requested.length ? rows.filter(row => requested.includes(row.t)) : rows.slice(-2);
  if (selected.length === 1) {
    const [{ boss, t, d, pct }] = selected;
    return pick(
      `${t} 打${boss}，${skill}打了 ${d}，占你对首领直伤的 ${pct}%。这只算你自己的伤害。`,
      `${t} vs ${boss} — ${skill} dealt ${d}, or ${pct}% of your own direct boss damage.`,
      `${t}, ${boss} — ${skill} нанесла ${d} урона. Это ${pct}% твоего прямого урона боссу.`,
      `${t} contra ${boss} — ${skill} infligió ${d}, el ${pct}% de tu daño directo al jefe.`,
    );
  }
  if (selected.length !== 2) return null;
  const [a, b] = selected;
  return pick(
    `${a.t} 打${a.boss}，${skill}占你对首领直伤的 ${a.pct}%。${b.t} 打${b.boss}，这个比例是 ${b.pct}%。两波打的首领不同，单看占比算不出装备给你多打了多少伤害。`,
    `${skill} made up ${a.pct}% of your direct damage to ${a.boss} at ${a.t} and ${b.pct}% against ${b.boss} at ${b.t}. You fought different bosses. Those shares can't isolate the effect of your gear.`,
    `${a.t}, ${a.boss} — на ${skill} пришлось ${a.pct}% твоего прямого урона боссу. В ${b.t} против ${b.boss} — ${b.pct}%. Боссы разные, по этим долям нельзя оценить вклад предметов.`,
    `${skill} supuso el ${a.pct}% de tu daño directo contra ${a.boss} en ${a.t} y el ${b.pct}% contra ${b.boss} en ${b.t}. Cambió el jefe. Esos porcentajes no bastan para medir el efecto del equipo.`,
  );
}
