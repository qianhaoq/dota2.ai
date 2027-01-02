/**
 * A whole-game cast total cannot describe a subset of deaths, nor can two
 * equal totals establish their intersection. Only contradict explicit claims
 * from the current player's visible audit. A fight, a target, a question or a
 * spell with automatic triggers may legitimately have a different count.
 */
const zero = [
  /^(?:你)?(?:这局|本局|整局|全局|全场|整场|整场比赛)?(?:你)?(?:@(?:的主动(?:效果|技能)?)?(?:你)?(?:一次(?:都|也)?(?:没(?:有)?|未)(?:用|开|按|放|施放|释放)(?:过)?|从(?:来)?(?:没(?:有)?|未)(?:用|开|按|放|施放|释放)(?:过)?)|(?:一次(?:都|也)?(?:没(?:有)?|未)|从(?:来)?(?:没(?:有)?|未))(?:用|开|按|放|施放|释放)(?:过)?@)$/u,
  /^(?:you )?(?:(?:never (?:used|activated|cast)|did(?: not|n't) (?:use|activate|cast)) @|@ (?:was )?never (?:used|activated|cast))(?: (?:even once|once|all game|this game|in (?:the|this) (?:game|match)))?$/iu,
  /^(?:ты )?(?:ни разу не|никогда не) (?:использовал[аи]?|применил[аи]?|нажал[аи]?|активировал[аи]?) @(?: за (?:игру|матч|всю игру))?$/iu,
  /^(?:tú )?(?:(?:nunca|jamás) (?:usaste|lanzaste|activaste) @|no (?:usaste|lanzaste|activaste) @ ni una vez)(?: en (?:toda )?la partida)?$/iu,
];

function count(s) {
  if (/^\d+$/.test(s)) return Number(s);
  const digit = x => '零一二三四五六七八九'.indexOf(x === '两' ? '二' : x);
  if (s.length === 1 && s !== '十') return digit(s);
  if (!/^[一二三四五六七八九]?十[一二三四五六七八九]?$/.test(s)) return null;
  const [tens, ones] = s.split('十');
  return 10 * (tens ? digit(tens) : 1) + (ones ? digit(ones) : 0);
}

function claimedIntersection(clause, killer) {
  // Require a named killer and both readiness and non-use in the SAME assertion.
  if (!killer || !clause.includes(killer) || clause.includes('#')) return null;
  const line = clause.replace(killer, '#');
  const zh = /(?:^|和|以及|有|你|共|了)(\d{1,2}|[一二两三四五六七八九十]{1,3})次(?:死在#(?:的)?手[上里]|被#(?:击杀|杀死|打死))(?:时|的时候)?@都(?:亮着|可用)(?:却|也|但)?没(?:有)?(?:开|按|放|用)(?:过)?$/u.exec(line.replace(/\s/g, ''));
  if (zh) return count(zh[1]);
  const en = /^(?:you )?died to # (\d{1,2}) times with @ ready (?:but|and) unused$/i.exec(line);
  return en ? Number(en[1]) : null;
}

export function checkCastClaims(sentence, audits, names, spellNames, errors, scoped) {
  if (/[?？@]|并非|并不是|不是说|未必|下回|假设|不代表/.test(sentence)) return;
  const line = sentence.trim().replace(/\.$/, '').toLowerCase();
  for (const row of audits.values()) {
    const name = spellNames[row.ability];
    if (typeof name !== 'string' || !name || !line.includes(name.toLowerCase())) continue;
    const phrase = line.replace(name.toLowerCase(), '@');
    // Exact standalone assertions only. Never join across commas or drop
    // timing/target qualifiers to make a scoped statement look absolute.
    const normalized = /[\u3400-\u9fff]/u.test(phrase) ? phrase.replace(/\s/g, '') : phrase;
    if (!scoped && row.casts_total > 0 && !('manual_casts_total' in row) && zero.some(re => re.test(normalized))) {
      errors.add(row.ref + ' records ' + row.casts_total + ' casts this game. Distinguish the game total from missed windows.');
    }
    const byKiller = Object.entries(row.ready_unused_deaths_by_killer ?? {});
    if (!byKiller.length || !byKiller.every(([, n]) => Number.isSafeInteger(n) && n > 0) ||
        byKiller.reduce((sum, [, n]) => sum + n, 0) !== row.deaths_with_it_ready_and_not_cast_total) continue;
    const clause = phrase.split(/[，,。!?！—]/).at(-1).trim();
    for (const [key, actual] of byKiller) {
      if (typeof names[key] !== 'string') continue;
      const claimed = claimedIntersection(clause, names[key].toLowerCase());
      if (claimed != null && claimed > actual) {
        errors.add(row.ref + ' records ' + actual + ' of ' + row.deaths_with_it_ready_and_not_cast_total +
          ' ready-and-unused deaths with killer ' + key + '. Cooldown and mana do not establish castability.');
      }
    }
  }
}
