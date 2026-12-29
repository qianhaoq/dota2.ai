// A spell can threaten a lane from range. Check only the basic attack
// class of two named heroes in an affirmative statement, never their reach.
const pair = /^(?:\+|＋|、|和|加|跟|与|&|and|y|и)$/iu;
const lane = /^(?:对面是|对线|面对|打的是)$/u;
const terms = [
  /^(?:(?:都是?|(?:是|这)?两[个名位]?)(远程|近战)(?:英雄)?|(?:是|这)?双(远程?|近战?)(?:组合|阵容)?)$/u,
  /^(?:are|were)\s+(?:(?:both|two)\s+)?(ranged|melee)(?: heroes)?\.?$/iu,
  /^son (?:dos |ambos )?(?:héroes )?(a distancia|cuerpo a cuerpo)\.?$/iu,
  /^(?:—|-)?\s*(?:два героя|оба героя|герои) (дальнего|ближнего) боя\.?$/iu,
];
const trade = /^(?:下次|所以|你)?(?:别|不要|不该|不能)(?:去|再|直接)?(?:跟|和|对着)两[个名位]?(远程|近战)(?:英雄)?(?:硬)?(?:换血|对点|对拼|对A)(?:了)?$/iu;
const forms = new Set(['troll_warlord','lone_druid','dragon_knight','terrorblade','morphling','rubick']);

export function checkPair(sentence, pattern, ids, sides, types, opponents, errors) {
  const [left, right, ...rest] = sentence.matchAll(pattern);
  if (!right || !pair.test(sentence.slice(left.index+left[0].length,right.index).trim())) return;
  const before = sentence.slice(0,left.index).trim().replace(/^\d+:\d\d(?:\.\d+)?\s*/u,'');
  if (before && !lane.test(before)) return;
  const id = m => ids[m[0].toLowerCase()];
  const a = id(left), b = id(right);
  if (a===b || [a,b].some(k => forms.has(k) || !['me','ally','enemy'].includes(sides?.[k]) ||
      !['melee','ranged'].includes(types[k])) || (sides[a]==='enemy') !== (sides[b]==='enemy')) return;

  const tail = sentence.slice(right.index+right[0].length);
  if (/[?？]|说法|误判|变身|姿态|形态|切换|有误|错的|不对|incorrect|untrue|falso|неверн/iu.test(tail)) return;
  const [description,...more] = tail.split(/[,，]/u).map(s=>s.trim());
  let claim;
  for (const term of terms) {
    const hit = term.exec(description);
    if (hit) { claim = hit[1] || hit[2]; break; }
  }
  // In “against A+B ... don't trade with two ranged heroes” the warning
  // can refer to a different pair. Require the player's actual lane from
  // the visible overview and no mention of another opponent or rotation.
  if (!description && lane.test(before) && sides[a]==='enemy' && Array.isArray(opponents) &&
      opponents.length===2 && opponents.includes(a) && opponents.includes(b) &&
      rest.every(m=>['ally','me'].includes(sides[id(m)])) &&
      !/(?:转线|换线|游走|另一路|其他路|中单|到场|参战|赶到|后来|改打|换路|团战时|支援|假如|如果|若)/u.test(tail)) {
    for (const clause of more) {
      claim = trade.exec(clause)?.[1];
      if (claim) break;
    }
  }
  if (!claim) return;
  const kind = /^(?:远程?|ranged|a distancia|дальнего)$/iu.test(claim) ? 'ranged' : 'melee';
  if (types[a]!==kind || types[b]!==kind) {
    errors.add('Base attacks: '+a+' '+types[a]+', '+b+' '+types[b]+'. Check "'+sentence.slice(0,110)+'".');
  }
}
