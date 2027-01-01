// Only match a named hero and a distance readout. A bare number could be
// gold, damage, etc. Keep this usable with both cited records and the player.
const phrases = [
  /^(?:离你|距(?:离)?你?)\s*(\d{1,3}(?:,\d{3})+|\d+)(?!\d|[.,]\d|\s*(?:[:%％]|经济|金|块|伤害|血|蓝|经验|秒))/u,
  /^(?:在\s*)?([\d,]+)\s*(?:码|单位)?外/u,
  /^(?:was |is )?([\d,]+) (?:units? )?(?:away|from you)\b/u,
  /^(?:estaba |está )?a ([\d.]+) (?:unidades |de ti\b)/u,
  /^(?:был[аи]? )?в ([\d \u00a0]+) (?:единиц|от тебя)/u,
];

// Never borrow the chapter clock for an explicitly different reference.
export const fightOrigin = /开战|开打时|团战开始|接战|交战区|入场前|之前|此前|当初|中心|at engagement|earlier|start of|cent(?:er|re)|antes|inicio|centro|ранее|начал[еа]|центр/iu;

export function namesDistance(text, name, value) {
  if (typeof name!=='string' || !name || !Number.isSafeInteger(value) || value<=0) return false;
  const s=text.toLowerCase(), who=name.toLowerCase();
  for (let i=s.indexOf(who); i>=0; i=s.indexOf(who,i+who.length)) {
    if (!/\p{Script=Han}/u.test(who) && /[\p{L}\p{N}_]/u.test(s[i-1] ?? '')) continue;
    const tail=s.slice(i+who.length).trimStart();
    for (const phrase of phrases) {
      const digits=phrase.exec(tail)?.[1];
      if (digits && /^(?:\d+|\d{1,3}(?:[,. \u00a0]\d{3})+)$/u.test(digits)
          && Number(digits.replace(/\D/g,''))===value) return true;
    }
  }
  return false;
}
