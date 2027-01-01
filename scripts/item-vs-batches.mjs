// The two GROUP BYs include the purchasing hero, so splitting the hero list never splits a group.
// Measured against OpenDota (#738): 8 heroes gave 806 pairs, but 13,691 item rows in almost
// 8 seconds. Keep the expensive purchase-log join to 4 heroes at a time.
const PAIR_SIZE = 8;
const PURCHASE_SIZE = 4;

export async function* itemVsBatches({ heroIds, since, inList, minGames, answers, explorer }) {
  // The window count runs after HAVING. Reject a short response before it can enter the resume cache.
  const groups = statement => answers.rows(statement, async q => {
    const rows = await explorer(q);
    if (rows.some(r => Number(r.expected) !== rows.length)) {
      throw new Error(`incomplete item-vs answer: got ${rows.length} groups, expected ${rows[0].expected}`);
    }
    return rows;
  });
  for (let i = 0; i < heroIds.length; i += PAIR_SIZE) {
    const ids = heroIds.slice(i, i + PAIR_SIZE);
    /** @type {Record<string, number>} */
    const pairs = {};
    const eligible = new Set();
    for (const r of await groups(`select pm.hero_id h, b.hero_id v, count(distinct pm.match_id) n, count(*) over() expected
      from matches m join player_matches pm on pm.match_id = m.match_id
      join player_matches b on b.match_id = m.match_id and (pm.player_slot < 128) <> (b.player_slot < 128)
      where m.start_time >= ${since} and pm.hero_id in (${ids.join(',')}) and pm.purchase_log is not null
      group by 1, 2 having count(distinct pm.match_id) >= ${minGames}`)) {
      pairs[`${r.h}:${r.v}`] = Number(r.n);
      eligible.add(Number(r.h));
    }
    const rows = [];
    for (let j = 0; j < ids.length; j += PURCHASE_SIZE) {
      const batch = ids.slice(j, j + PURCHASE_SIZE).filter(h => eligible.has(h));
      if (!batch.length) continue;
      const purchases = await groups(`select pm.hero_id h, b.hero_id v, e->>'key' k, count(distinct pm.match_id) c, count(*) over() expected
        from matches m join player_matches pm on pm.match_id = m.match_id
        join player_matches b on b.match_id = m.match_id and (pm.player_slot < 128) <> (b.player_slot < 128),
        unnest(pm.purchase_log) e
        where m.start_time >= ${since} and pm.hero_id in (${batch.join(',')}) and e->>'key' in (${inList})
        group by 1, 2, 3 having count(distinct pm.match_id) >= 5`);
      for (const r of purchases) rows.push(r);
    }
    yield { pairs, rows, processed: i + ids.length };
  }
}
