/** Compare an explicit whole-game timing claim to a split visible in
 * build:<player>. The order clock, damage duration and total kills are
 * different facts. Never infer the split from any of those numbers. */
const words = ['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve'];
function number(token) {
  if (!token) return null;
  if (/^\d{1,2}$/.test(token)) return Number(token);
  const en = words.indexOf(token);
  if (en >= 0) return en;
  const digit = s => '零一二三四五六七八九'.indexOf(s === '两' ? '二' : s);
  if (token.length === 1 && digit(token) >= 0) return digit(token);
  const zh = /^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/u.exec(token);
  return zh ? 10 * (zh[1] ? digit(zh[1]) : 1) + (zh[2] ? digit(zh[2]) : 0) : null;
}

const counts = [
  /^(?:your |you got |you received )?@ (?:arrived |was delivered |came )?(?:at \d+:\d\d )?(?:only )?after (\w+) deaths? to #$/i,
  /^before (?:you got |you received |your )?@(?: arrived| was delivered)?,? (?:you (?:had )?died to #|# (?:had )?killed you) (\w+) times?$/i,
  /^(?:你的?)?@(?:到手|送到|送达)(?:之)?前[，,]?(?:你)?(?:已经|就|已|一共|共)?(?:被#(?:击杀|杀死|打死)(?:了)?|死在#(?:的)?手[上里])(.{1,3})次$/u,
  /^(?:你)?(?:在)?@(?:到手|送到|送达)(?:之)?前[，,]?#(?:已经|就|已|一共|共)?(?:击杀|杀死|打死)(?:了)?你(.{1,3})次$/u,
  /^antes de (?:recibir|tener) @,? # te mató (\d+) veces$/iu,
  /^до получения @ # убил[а]? тебя (\d+) раз(?:а)?$/iu,
];

function reported(text, item, foe) {
  const replaced = text.replace(item, '@').replace(foe, '#');
  const line = /[\u3400-\u9fff]/u.test(replaced) ? replaced.replace(/\s/g,'') : replaced;
  for (const re of counts) {
    const match = re.exec(line);
    if (match) return number(match[1]);
  }
  return null;
}

export function checkItemDeaths(sentence, builds, names, errors) {
  if (!builds.size || /[?？@#]|并非|并不是|未必|假设|可能|\b(?:might|would|could|thought|perhaps)\b/i.test(sentence)) return;
  const text = sentence.trim().replace(/\.$/,'').toLowerCase();
  for (const row of builds.values()) {
    for (const item of row.my_big_items_in_order) {
      if (!item?.killed_by_before_first_held || typeof item.name !== 'string' || !item.name ||
          !/^\d+:\d\d$/.test(item.first_held) || item.consumed_on_pickup) continue;
      const spellings = [item.name.toLowerCase(), ...(item.item === 'ghost' ? ['绿杖'] : [])];
      const label = spellings.find(n => text.includes(n));
      if (!label) continue;
      for (const [id, before] of Object.entries(item.killed_by_before_first_held)) {
        const total = row.killed_by[id], foe = names[id]?.toLowerCase();
        if (!foe || !text.includes(foe) || !Number.isSafeInteger(total) || total <= 0 ||
            !Number.isSafeInteger(before) || before < 0 || before > total) continue;
        let claimed = reported(text, label, foe);
        // A retrospective contrast may occur inside advice. Resolve "him"
        // only with a unique opponent, a single named item and its exact
        // arrival clock. A hypothetical shopping time is not a claim.
        if (claimed == null && text.includes('anti-' + foe + ' ') && text.includes('not at ' + item.first_held + ' after ')) {
          const otherHero = Object.entries(names).some(([k,n]) => k !== id && n && text.includes(n.toLowerCase()));
          const otherItem = row.my_big_items_in_order.some(i=>i!==item && i?.name && text.includes(i.name.toLowerCase()));
          const contrast = /\bnot at (\d+:\d\d) after (\w+) deaths? to (?:him|her|them)$/i.exec(text);
          if (contrast?.[1] === item.first_held && !otherHero && !otherItem &&
              text.indexOf(label) < contrast.index) claimed = number(contrast[2]);
        }
        // "After N" can be a lower bound. Reject only an impossible excess.
        if (claimed != null && claimed > before) errors.add(row.ref + ' records ' + before + ' of ' + total +
          ' deaths to ' + id + ' before ' + item.name + ' first held at ' + item.first_held + '.');
      }
    }
  }
}
