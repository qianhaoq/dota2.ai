/**
 * Lossless fetcher, normalizer and incremental snapshot builder for DOTA2 刀塔百科
 * (https://wiki.dota2.com.cn/).
 *
 * Shared by:
 *   - scripts/coach-wiki.mjs (daily CI data-refresh.yml & local snapshot build)
 *   - lib/data/wiki/live.js  (CLI `dota2ai wiki sync` & `--live` single-entry fetch)
 *
 * Zero external dependencies (Node 20+ built-ins only). Uses IPv4 keep-alive with short
 * timeouts and exponential backoff to stay resilient against dual-node CDN stalls.
 */
import { createHash } from 'node:crypto';
import https from 'node:https';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const WIKI_ORIGIN = 'https://wiki.dota2.com.cn';
export const DATAFEED_ORIGIN = 'https://www.dota2.com.cn';
export const DEFAULT_WIKI_OUT = fileURLToPath(new URL('./data/', import.meta.url));
const USER_AGENT = 'Mozilla/5.0 (compatible; dota2ai-wiki-sync/1.0)';

const keepAliveAgent = new https.Agent({ keepAlive: true, maxSockets: 4 });

/** Upstream tag IDs referenced in skill_mechanism that are omitted from /apg/mechanism/list. */
const FALLBACK_TAG_NAMES = Object.freeze({
  253: '技能窃取保留原前摇',
  254: '缠绕/束缚特殊施法',
  255: '近战即时攻击超距落空',
});

/** Valve localization tokens occasionally left inside wiki item attr_bonus names. */
const ITEM_ATTR_TOKEN_LABELS = Object.freeze({
  $restoration_amp: '生命回复增强',
  $spell_amp: '技能增强',
  $status_resistance: '状态抗性',
  $slow_resistance: '减速抗性',
  $magic_resist: '魔法抗性',
  $evasion: '闪避',
  $lifesteal: '攻击吸血',
  $spell_lifesteal: '技能吸血',
  $cooldown_reduction: '冷却时间减少',
  $manacost_reduction: '魔法消耗降低',
  $cast_range: '施法距离',
  $attack_range: '攻击距离',
  $move_speed: '移动速度',
  $health: '生命值',
  $mana: '魔法值',
  $armor: '护甲',
  $damage: '攻击力',
  $attack: '攻击速度',
  $str: '力量',
  $agi: '敏捷',
  $int: '智力',
  $all: '全属性',
  $hp_regen: '生命恢复',
  $mana_regen: '魔法恢复',
  $selected_attrib: '主属性',
});

/** Bilingual alias map so English & Chinese queries resolve to canonical mechanism names. */
export const EN_MECHANIC_ALIASES = Object.freeze({
  attribute: '属性',
  attributes: '属性',
  strength: '力量',
  str: '力量',
  agility: '敏捷',
  agi: '敏捷',
  intelligence: '智力',
  int: '智力',
  universal: '全才',
  level: '等级',
  health: '生命值',
  hp: '生命值',
  'health regeneration': '生命恢复',
  'hp regen': '生命恢复',
  'health restoration': '生命回复',
  'restoration amp': '生命回复',
  heal: '治疗',
  healing: '治疗',
  lifesteal: '攻击吸血',
  'spell lifesteal': '技能吸血',
  'health cost': '生命消耗',
  'health manipulation': '生命设定',
  mana: '魔法值',
  'mana regeneration': '魔法恢复',
  'mana regen': '魔法恢复',
  'mana restore': '魔法获取',
  'mana burn': '魔法损耗',
  'mana loss': '魔法损耗',
  'mana manipulation': '魔法设定',
  'attack damage': '攻击力',
  'attack speed': '攻击速度',
  bat: '攻击速度',
  'base attack time': '攻击速度',
  'attack type': '攻击类型',
  'attack animation': '攻击动作',
  'attack point': '攻击动作',
  'attack range': '攻击距离',
  'cast animation': '施法动作',
  'cast point': '施法动作',
  'cast range': '施法距离',
  projectile: '弹道',
  'movement speed': '移动速度',
  ms: '移动速度',
  'turn rate': '转身速率',
  vision: '视野',
  'true sight': '真实视域',
  armor: '护甲',
  'magic resistance': '魔法抗性',
  'magic resist': '魔法抗性',
  mr: '魔法抗性',
  'spell amplification': '技能增强',
  'spell amp': '技能增强',
  'status resistance': '状态抗性',
  'slow resistance': '减速抗性',
  accuracy: '命中',
  evasion: '闪避',
  'true strike': '克敌机先',
  'cannot miss': '必中',
  blind: '致盲',
  miss: '落空',
  'collision size': '单位体积',
  'bound radius': '边界体积',
  'selection size': '选择体积',
  'model size': '模型体积',
  'unit size': '单位体积',
  'unit type': '单位类型',
  'unit ownership': '单位从属关系',
  'creep hero': '单位类型',
  damage: '伤害',
  'damage type': '伤害类型',
  'damage types': '伤害类型',
  'damage class': '伤害性质',
  'damage flags': '伤害标记',
  'damage flag': '伤害标记',
  'hp removal': '伤害标记',
  'no reflection': '伤害标记',
  'blade mail': '伤害标记',
  'damage source': '伤害来源',
  'damage event': '伤害事件',
  'damage negation': '伤害无效化',
  'damage manipulation': '伤害调整',
  'damage reduction': '伤害调整',
  'damage block': '伤害格挡',
  'damage barrier': '伤害护盾',
  barrier: '伤害护盾',
  shield: '伤害护盾',
  'mana shield': '伤害结算流程',
  'damage transfer': '伤害传递',
  'damage order': '伤害结算流程',
  'damage calculation': '伤害结算流程',
  'spell damage': '技能伤害相关',
  status: '状态',
  'status effect': '状态',
  'continuous ability': '持续性技能',
  dispel: '驱散',
  'basic dispel': '弱驱散',
  'weak dispel': '弱驱散',
  'strong dispel': '强驱散',
  'death dispel': '死亡驱散',
  'debuff immunity dispel': '减益免疫驱散',
  aura: '光环',
  root: '缠绕',
  disarm: '缴械',
  silence: '沉默',
  mute: '锁闭',
  stun: '眩晕',
  hex: '妖术',
  sleep: '睡眠',
  break: '破坏',
  leash: '束缚',
  fear: '恐惧',
  taunt: '嘲讽',
  hypnosis: '蛊惑',
  'full disable': '完全控制',
  disable: '无法行动',
  tether: '捆缚',
  bind: '捆缚',
  cyclone: '龙卷风',
  invulnerable: '无敌',
  invulnerability: '无敌',
  hidden: '隐藏',
  'invulnerable hidden': '无敌隐藏',
  invisibility: '隐身',
  invis: '隐身',
  'debuff immunity': '减益免疫',
  bkb: '减益免疫',
  'spell immunity': '技能免疫',
  'attack immunity': '攻击免疫',
  ethereal: '虚无',
  phased: '相位状态',
  'tree walking': '树木穿行',
  'unobstructed movement': '无视地形状态',
  flying: '飞行',
  untargetable: '不取对象',
  'forced movement': '强制位移',
  'forced move': '强制移动',
  teleport: '传送',
  tp: '传送',
  blink: '闪烁',
  pull: '牵引',
  ability: '技能',
  abilities: '技能',
  'spell block': '技能抵挡',
  linken: '技能抵挡',
  'special spell block': '特殊技能抵挡相关',
  'spell reflection': '技能反弹',
  lotus: '技能反弹',
  'special spell reflection': '特殊技能反弹相关',
  'spell sharing': '技能共享',
  soulbind: '技能共享',
  'special spell sharing': '特殊技能共享相关',
  'spell steal': '技能窃取',
  rubick: '技能窃取',
  'disable help': '禁用帮助',
  'item potency': '物品威力',
  'item amp': '物品威力',
  'item amplification': '物品威力',
  'item abilities': '物品技能',
  'neutral item abilities': '中立物品技能',
  map: '地图',
  'day night': '日夜',
  'time of day': '日夜',
  gold: '金钱',
  experience: '经验',
  xp: '经验',
  aggro: '仇恨',
  deny: '反补',
  disjoint: '躲避',
  tick: '时点',
  'server tick': '时点',
  aoe: '作用范围',
  radius: '作用范围',
  'instant attack': '即时攻击',
  'instant attack modifiers': '即时攻击与主动攻击特效相关',
  'orb walking': '攻击特效',
  cleave: '攻击分裂',
  splash: '攻击溅射',
  bounce: '攻击弹射',
  'attack modifier': '攻击特效',
  orb: '攻击特效',
  'pseudo random': '概率分布',
  prd: '概率分布',
  channeling: '持续施法',
  channel: '持续施法',
  river: '河道',
  rune: '神符',
  runes: '神符',
  cooldown: '冷却时间',
  cdr: '冷却时间',
  'shared cooldown': '共享冷却',
  charge: '充能技能',
  charges: '充能技能',
  transformation: '变身技能',
  facet: '命石',
  facets: '命石',
  courier: '信使',
  creep: '小兵',
  creeps: '小兵',
  building: '建筑物',
  buildings: '建筑物',
  tower: '建筑物',
  'backdoor protection': '建筑物',
  neutral: '中立生物',
  'neutral creeps': '中立生物',
  roshan: '肉山',
  rosh: '肉山',
  aegis: '肉山',
  tormentor: '痛苦魔方',
  attachment: '附着物',
  illusion: '幻象',
  illusions: '幻象',
  clone: '克隆体',
  'hit count': '攻击次数型单位',
  encore: '安可相关',
  nightmare: '噩梦相关',
  'console commands': '常用测试指令',
});

/** Expanded CN -> EN glossary for high-frequency wiki tags so English reviews stay 100% CJK-free. */
export const CN_EN_GLOSSARY = Object.freeze({
  减益免疫: 'debuff immunity',
  有视减益免疫: 'blocked by debuff immunity',
  无视减益免疫: 'pierces debuff immunity',
  技能免疫: 'spell immunity',
  弱驱散: 'basic dispel',
  强驱散: 'strong dispel',
  死亡驱散: 'death dispel',
  减益免疫驱散: 'debuff-immunity dispel',
  无法驱散: 'undispellable',
  不可驱散: 'undispellable',
  破坏: 'Break',
  会被破坏: 'disabled by Break',
  不被破坏: 'not disabled by Break',
  部分破坏: 'partially disabled by Break',
  缠绕: 'root',
  束缚: 'leash',
  缴械: 'disarm',
  沉默: 'silence',
  锁闭: 'mute',
  眩晕: 'stun',
  妖术: 'hex',
  睡眠: 'sleep',
  恐惧: 'fear',
  嘲讽: 'taunt',
  虚无: 'ethereal',
  无敌: 'invulnerable',
  隐藏: 'hidden',
  隐身: 'invisibility',
  真实视域: 'True Sight',
  强制位移: 'forced movement',
  瞬移: 'blink',
  闪烁: 'blink',
  幻象继承: 'inherited by illusions',
  幻象不继承: 'not inherited by illusions',
  即时攻击: 'instant attack',
  攻击特效: 'attack modifier',
  攻击分裂: 'cleave',
  攻击溅射: 'splash',
  伤害格挡: 'damage block',
  无视伤害格挡: 'ignores damage block',
  伤害护盾: 'damage barrier',
  伤害无效化: 'damage negation',
  伤害标记: 'damage flags',
  生命移除: 'HP removal',
  不反弹: 'no-reflection',
  不受技能增强影响: 'unaffected by spell amplification',
  不吸血: 'no spell lifesteal',
  不触发伤害事件: 'does not trigger damage events',
  物理伤害: 'physical damage',
  魔法伤害: 'magical damage',
  纯粹伤害: 'pure damage',
  技能增强: 'spell amplification',
  状态抗性: 'status resistance',
  减速抗性: 'slow resistance',
  技能抵挡: 'spell block',
  会抵挡: 'blocked by Linken\'s Sphere',
  不抵挡: 'not blocked by Linken\'s Sphere',
  技能反弹: 'spell reflection',
  会反弹: 'reflected by Lotus Orb',
  不反弹技能: 'not reflected by Lotus Orb',
  技能共享: 'spell sharing',
  会共享: 'shared by Grimstroke Soulbind',
  技能窃取: 'spell steal',
  可以被窃取: 'stealable by Rubick',
  无法被窃取: 'not stealable by Rubick',
  物品威力: 'item potency/amplification',
  持续施法: 'channeling',
  会打断持续施法: 'interrupts channeling',
  不打断持续施法: 'does not interrupt channeling',
  躲避: 'disjoint',
  可以躲避: 'disjointable',
  无法躲避: 'undisjointable',
  反补: 'deny',
  肉山: 'Roshan',
  痛苦魔方: 'Tormentor',
  命石: 'Facet',
  先天技能: 'Innate ability',
  神杖升级: 'Aghanim\'s Scepter upgrade',
  魔晶升级: 'Aghanim\'s Shard upgrade',
  克敌机先: 'True Strike',
  必中: 'cannot miss',
});

const SHAREABILITY_LABEL = {
  ITEM_NOT_SHAREABLE: '不可共享',
  ITEM_PARTIALLY_SHAREABLE: '部分共享',
  ITEM_FULLY_SHAREABLE: '完全共享',
  ITEM_FULLY_SHAREABLE_STACKING: '完全共享（可叠加）',
};

const DISASSEMBLE_LABEL = {
  DOTA_ITEM_DISASSEMBLE_ALWAYS: '可随时拆分',
  DOTA_ITEM_DISASSEMBLE_NEVER: '不可拆分',
};

const ATTR_MAP = { 0: 'strength', 1: 'agility', 2: 'intelligence', 3: 'universal' };

const SHOP_CATE2_NORM = {
  基础物品: '基础分类',
  升级物品: '合成分类',
};

export function destroyWikiAgent() {
  keepAliveAgent.destroy();
}

export function fetchUrl(url, { timeoutMs = 10000, retries = 4, binary = false } = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    let attempt = 0;
    const tryOnce = () => {
      attempt += 1;
      const u = new URL(url);
      const req = https.request(
        {
          hostname: u.hostname,
          port: u.port || 443,
          path: u.pathname + u.search,
          method: 'GET',
          family: 4,
          agent: keepAliveAgent,
          headers: {
            'User-Agent': USER_AGENT,
            Referer: `${WIKI_ORIGIN}/`,
            Accept: binary ? '*/*' : 'application/json, text/plain, */*',
          },
        },
        (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            const nextUrl = new URL(res.headers.location, url).toString();
            return fetchUrl(nextUrl, { timeoutMs, retries: Math.max(1, retries - attempt + 1), binary })
              .then(resolvePromise, rejectPromise);
          }
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const buf = Buffer.concat(chunks);
            if (res.statusCode >= 200 && res.statusCode < 300) {
              resolvePromise(binary ? buf : buf.toString('utf8'));
            } else if (attempt < retries) {
              setTimeout(tryOnce, 800 * attempt);
            } else {
              rejectPromise(new Error(`HTTP ${res.statusCode} for ${url}`));
            }
          });
        },
      );
      req.setTimeout(timeoutMs, () => {
        req.destroy(new Error(`timeout after ${timeoutMs}ms`));
      });
      req.on('error', (err) => {
        if (attempt < retries) {
          setTimeout(tryOnce, 800 * attempt);
        } else {
          rejectPromise(new Error(`${err.message} (${url})`));
        }
      });
      req.end();
    };
    tryOnce();
  });
}

export async function fetchJson(url, opts = {}) {
  const raw = await fetchUrl(url, opts);
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON from ${url}: ${err.message}`);
  }
}

async function mapPool(items, concurrency, fn) {
  const out = new Array(items.length);
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const i = idx;
      idx += 1;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

export function decodeHtmlEntities(s) {
  return String(s ?? '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

/** Strip double-encoded resurrected HTML tags (e.g. `<h1>`, `<br>`, `<font color=...>`, `<b>`) after entity decode. */
function stripResurrectedHtml(s) {
  return String(s ?? '')
    .replace(/<\/h[1-6]>/gi, '：')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(?:h[1-6]|font|b|i|u|strong|em|span|p|div|ul|ol|li|sup|sub)\b[^>]*>/gi, '')
    .replace(/&nbsp;/g, ' ');
}

export function resolveTagName(id, tagMap) {
  const n = Number(id);
  return tagMap.get(n)?.name ?? FALLBACK_TAG_NAMES[n] ?? null;
}

/** Decode wiki {%tagId%} tokens (e.g. {%1051%} -> [15级右天赋升级]). */
export function decodeTagTokens(text, tagMap) {
  return String(text ?? '').replace(/\{%(\d+)%\}/g, (_, id) => {
    const name = resolveTagName(id, tagMap);
    return name ? `[${name}]` : `[#${id}]`;
  });
}

/** Decode inline `<span class="tag-icon"><img src="..."></span>` HTML inside table value strings. */
function decodeInlineTagIcons(text, iconToTag) {
  return String(text ?? '')
    .replace(/<span\b[^>]*class=["'][^"']*tag-icon[^"']*["'][^>]*>\s*<img\b[^>]*src=["']([^"']+)["'][^>]*>\s*<\/span>/gi, (_, url) => {
      const name = iconToTag.get(url.trim());
      return name ? `[${name}]` : '';
    })
    .replace(/<img\b[^>]*src=["']([^"']+)["'][^>]*>/gi, (_, url) => {
      const name = iconToTag.get(url.trim());
      return name ? `[${name}]` : '';
    })
    .replace(/\{s:([^}]+)\}/g, '[$1]')
    .replace(/<[^>]+>/g, '');
}

function htmlTableToMarkdown(tableHtml) {
  const rows = [...tableHtml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];
  if (!rows.length) return '';
  const parsed = rows
    .map((r) =>
      [...r[1].matchAll(/<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi)].map((c) =>
        stripResurrectedHtml(
          decodeHtmlEntities(
            c[1]
              .replace(/<br\s*\/?>/gi, ' / ')
              .replace(/<[^>]+>/g, '')
              .replace(/\s+/g, ' ')
              .trim(),
          ),
        )
          .replace(/\s+/g, ' ')
          .trim()
          .replace(/\|/g, '\\|'),
      ),
    )
    .filter((r) => r.length > 0);
  if (!parsed.length) return '';
  const cols = Math.max(...parsed.map((r) => r.length));
  const norm = parsed.map((r) => [...r, ...Array(Math.max(0, cols - r.length)).fill('')]);
  const lines = [
    `| ${norm[0].join(' | ')} |`,
    `| ${norm[0].map(() => '---').join(' | ')} |`,
    ...norm.slice(1).map((r) => `| ${r.join(' | ')} |`),
  ];
  return `\n${lines.join('\n')}\n`;
}

/**
 * Losslessly convert wiki HTML content into clean Markdown:
 * - Preserves headings, nested lists, tables, internal jump links
 * - Replaces {t<id>t} with readable table anchors (annotating 0-row upstream tables explicitly)
 * - Replaces <img> with transcribed formula text from formulasOverlay, else `[图示]` for non-icon images
 * - Cleans resurrected double-encoded HTML tags and empty headings
 */
export function htmlToLosslessMarkdown(html, { tagMap = new Map(), tableMeta = new Map(), formulasOverlay = {}, iconToTag = new Map() } = {}) {
  let s = String(html ?? '');
  const links = new Set();
  const images = [];
  const tableIds = [];

  s = s.replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, rawHref, inner) => {
    const label = decodeHtmlEntities(inner.replace(/<[^>]+>/g, '').trim());
    let href = rawHref.trim();
    try { href = decodeURIComponent(href); } catch { /* keep raw */ }
    const mechMatch = href.match(/\/(?:机制|mechanism)\/([^/?#]+)/i);
    if (mechMatch) {
      const target = mechMatch[1].replace(/\.html$/i, '').trim();
      if (target) links.add(target);
      return `[${label || target}](wiki:mechanic:${target})`;
    }
    const heroMatch = href.match(/\/(?:英雄|hero)\/([^/?#]+)/i);
    if (heroMatch) {
      const target = heroMatch[1].replace(/\.html$/i, '').trim();
      return `[${label || target}](wiki:hero:${target})`;
    }
    const itemMatch = href.match(/\/(?:道具|item)\/([^/?#]+)/i);
    if (itemMatch) {
      const target = itemMatch[1].replace(/\.html$/i, '').trim();
      return `[${label || target}](wiki:item:${target})`;
    }
    return label || href;
  });

  const formulaBlocks = [];
  s = s.replace(/<img\b[^>]*src=["']([^"']+)["'][^>]*>/gi, (_, src) => {
    const cleanSrc = src.trim();
    const tagIcon = iconToTag.get(cleanSrc);
    if (tagIcon) return `[${tagIcon}]`;
    const formula = formulasOverlay[cleanSrc] ?? null;
    images.push({ url: cleanSrc, has_formula: Boolean(formula) });
    if (formula?.text) {
      const title = formula.title ? `（${formula.title}）` : '';
      const token = `\uE000WIKI_FORMULA_${formulaBlocks.length}\uE001`;
      formulaBlocks.push(`\n> **[公式/图示${title}]**：${formula.text}\n`);
      return token;
    }
    return '';
  });

  s = s.replace(/<table\b[^>]*>[\s\S]*?<\/table>/gi, (tbl) => htmlTableToMarkdown(tbl));

  s = s.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, lvl, inner) => {
    const text = stripResurrectedHtml(decodeHtmlEntities(inner.replace(/<[^>]+>/g, ''))).trim();
    return text ? `\n${'#'.repeat(Math.min(4, Number(lvl) + 1))} ${text}\n` : '';
  });

  s = s.replace(/<li\b([^>]*)>([\s\S]*?)<\/li>/gi, (_, attrs, inner) => {
    const indentMatch = attrs.match(/ql-indent-(\d+)/);
    const indent = indentMatch ? '  '.repeat(Number(indentMatch[1])) : '';
    const text = stripResurrectedHtml(decodeHtmlEntities(inner.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''))).trim();
    return text ? `\n${indent}- ${text}` : '';
  });

  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(?:p|div|ul|ol|blockquote|section|article)>/gi, '\n');
  s = s.replace(/<[^>]+>/g, '');
  s = stripResurrectedHtml(decodeHtmlEntities(s));
  s = decodeTagTokens(s, tagMap);

  if (formulaBlocks.length) {
    s = s.replace(/\uE000WIKI_FORMULA_(\d+)\uE001/g, (_, idx) => formulaBlocks[Number(idx)] ?? '');
  }

  s = s.replace(/\{t([^}]+)t\}/g, (_, rawId) => {
    const id = rawId.trim();
    if (!tableIds.includes(id)) tableIds.push(id);
    const meta = tableMeta.get(id);
    if (!meta) return `\n[内嵌交互表 #${id}]\n`;
    if (meta.rows === 0) return `\n[内嵌交互表 #${id}: ${meta.name}（上游百科暂未录入条目，未知非无）]\n`;
    return `\n[内嵌交互表 #${id}: ${meta.name}（共${meta.rows}条，可用 table="${id}" 展开）]\n`;
  });

  const body = s
    .replace(/\r/g, '')
    .replace(/^[#]{1,6}[ \t]*$/gm, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { body, links: [...links], tableIds, images };
}

/** Parse HTML list or paragraph skill_notes into clean bullet strings, preserving wiki links. */
export function parseHtmlBullets(html, tagMap, iconToTag = new Map()) {
  const raw = String(html ?? '').trim();
  if (!raw) return [];
  const normalizeInline = (fragment) => {
    let t = fragment.replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, rawHref, inner) => {
      const label = decodeHtmlEntities(inner.replace(/<[^>]+>/g, '').trim());
      let href = rawHref.trim();
      try { href = decodeURIComponent(href); } catch { /* keep */ }
      const mechMatch = href.match(/\/(?:机制|mechanism)\/([^/?#]+)/i);
      if (mechMatch) {
        const target = mechMatch[1].replace(/\.html$/i, '').trim();
        return label && label !== target ? `${label}（见机制：${target}）` : `（见机制：${target}）`;
      }
      return label || '';
    });
    t = decodeInlineTagIcons(t, iconToTag);
    t = t.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '');
    t = stripResurrectedHtml(decodeHtmlEntities(t));
    t = decodeTagTokens(t, tagMap);
    return t.replace(/\s+/g, ' ').trim();
  };

  const liMatches = [...raw.matchAll(/<li\b([^>]*)>([\s\S]*?)<\/li>/gi)];
  if (liMatches.length) {
    return liMatches
      .map((m) => {
        const indentMatch = m[1].match(/ql-indent-(\d+)/);
        const prefix = indentMatch ? '  '.repeat(Number(indentMatch[1])) : '';
        const text = normalizeInline(m[2]);
        return text ? `${prefix}${text}` : '';
      })
      .filter(Boolean);
  }
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .split('\n')
    .map((line) => normalizeInline(line))
    .filter(Boolean);
}

/** Normalize one /apg/real/form/info table, decoding tag-icons and pruning empty/garbage values. */
export function normalizeFormTable(formObj, tagMap, iconToTag = new Map()) {
  let parsed = null;
  try {
    parsed = formObj.client_link_json ? JSON.parse(formObj.client_link_json) : null;
  } catch {
    parsed = null;
  }
  const form = parsed?.form ?? {};
  const data = Array.isArray(parsed?.data) ? parsed.data : [];
  const type = Number(form.form_type ?? formObj.form_type ?? 0);
  const tagName = (ut) => {
    const id = ut?.id ?? ut;
    if (!id) return null;
    return resolveTagName(id, tagMap);
  };
  if (type === 3) {
    const rows = data.map((s) => {
      const values = (s.ability_map_list ?? [])
        .map((o) => {
          const k = decodeTagTokens(decodeHtmlEntities(decodeInlineTagIcons(o.customName ?? o.fieldBack ?? '', iconToTag)), tagMap).replace(/\s+/g, ' ').trim();
          const v = decodeTagTokens(decodeHtmlEntities(decodeInlineTagIcons(o.frontShow ?? '', iconToTag)), tagMap).replace(/\s+/g, ' ').trim();
          if (!v || /^\/+$/.test(v)) return '';
          return k ? `${k}: ${v}` : v;
        })
        .filter(Boolean);
      const tag = tagName(s.updateTag);
      return {
        hero: s.heroName || null,
        hero_zh: s.heroName_cn || null,
        ability: s.abilityName || null,
        ability_zh: s.abilityName_cn || null,
        ...(tag ? { tag } : {}),
        ...(values.length ? { values } : {}),
      };
    });
    return {
      id: String(formObj.id),
      name: formObj.form_name || `表#${formObj.id}`,
      type,
      ...(rows.length === 0 ? { upstream_empty: true } : {}),
      rows,
    };
  }
  const headers = [form.table_header1 || formObj.table_header1 || '', form.table_header2 || formObj.table_header2 || ''].filter(Boolean);
  const rows = data.map((b) => {
    const entries = (Array.isArray(b.row1) ? b.row1 : []).map((u) => {
      const tag = tagName(u.updateTag);
      return {
        ...(u.name ? { hero: u.name } : {}),
        ...(u.heroName_cn ? { hero_zh: u.heroName_cn } : {}),
        ...(u.abilityName ? { ability: u.abilityName } : {}),
        ...(u.abilityName_cn ? { ability_zh: u.abilityName_cn } : {}),
        ...(tag ? { tag } : {}),
      };
    });
    const desc = decodeTagTokens(
      stripResurrectedHtml(decodeHtmlEntities(decodeInlineTagIcons(String(b.row2 ?? '').replace(/<br\s*\/?>/gi, ' / '), iconToTag))),
      tagMap,
    ).replace(/\s+/g, ' ').trim();
    return { entries, ...(desc ? { desc } : {}) };
  });
  return {
    id: String(formObj.id),
    name: formObj.form_name || `表#${formObj.id}`,
    type,
    ...(headers.length ? { headers } : {}),
    ...(rows.length === 0 ? { upstream_empty: true } : {}),
    rows,
  };
}

/** Normalize one /apg/hero/abilities or /apg/item/abilities entry cleanly. */
export function normalizeWikiAbility(ab, tagMap, iconToTag = new Map(), enNameByKey = new Map()) {
  const safeJson = (v, fb) => {
    if (!v) return fb;
    if (typeof v !== 'string') return v;
    try { return JSON.parse(v); } catch { return fb; }
  };
  const detailIds = safeJson(ab.skill_detail, []);
  const detailTags = [...new Set((Array.isArray(detailIds) ? detailIds : []).map((id) => resolveTagName(id, tagMap)).filter(Boolean))];

  const rawEffects = safeJson(ab.skill_effect, []);
  const effects = (Array.isArray(rawEffects) ? rawEffects : [])
    .map((e) => ({
      name: String(e?.effect_input ?? '').trim(),
      tags: [...new Set((Array.isArray(e?.effect_tag) ? e.effect_tag : []).map((id) => resolveTagName(id, tagMap)).filter(Boolean))],
    }))
    .filter((e) => e.name || e.tags.length);

  const rawMechs = safeJson(ab.skill_mechanism, []);
  const mechanisms = (Array.isArray(rawMechs) ? rawMechs : [])
    .map((m) => ({
      tag: m?.mechanism_tag ? resolveTagName(m.mechanism_tag, tagMap) ?? `#${m.mechanism_tag}` : null,
      text: decodeTagTokens(stripResurrectedHtml(decodeHtmlEntities(String(m?.mechanism_input ?? '').replace(/<[^>]+>/g, ''))), tagMap).replace(/\s+/g, ' ').trim(),
    }))
    .filter((m) => m.text);

  const notes = parseHtmlBullets(ab.skill_notes, tagMap, iconToTag);
  const cleanText = (v) =>
    decodeTagTokens(
      stripResurrectedHtml(decodeHtmlEntities(String(v ?? '').replace(/<\/h[1-6]>/gi, '：').replace(/\\n/g, '\n').replace(/<[^>]+>/g, ''))),
      tagMap,
    ).replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

  const desc = cleanText(ab.description);
  const scepter = cleanText(ab.scepter_description);
  const shard = cleanText(ab.shard_description);
  const en = ab.name_en ? enNameByKey.get(ab.name_en) ?? null : null;

  return {
    id: ab.id,
    key: ab.name_en || null,
    zh: ab.name_zh || null,
    ...(en ? { en } : {}),
    ...(desc ? { desc } : {}),
    ...(scepter ? { scepter } : {}),
    ...(shard ? { shard } : {}),
    ...(detailTags.length ? { detail_tags: detailTags } : {}),
    ...(effects.length ? { effects } : {}),
    ...(mechanisms.length ? { mechanisms } : {}),
    ...(notes.length ? { notes } : {}),
  };
}

/** Extract clean stat bonuses from wiki item `attr_bonus` / `properties` JSON. */
function extractItemStats(rawAttr, rawProps) {
  const safeObj = (v) => {
    if (!v) return {};
    if (typeof v === 'object') return v;
    try { return JSON.parse(v); } catch { return {}; }
  };
  const props = { ...safeObj(rawProps), ...safeObj(rawAttr) };
  const stats = [];
  const propValues = new Map();
  for (const [k, entry] of Object.entries(props)) {
    const val = String(entry?.value ?? '').trim();
    if (val) propValues.set(k.toLowerCase(), val);
    let label = stripResurrectedHtml(decodeHtmlEntities(String(entry?.name ?? '').trim())).trim();
    for (const [tok, zh] of Object.entries(ITEM_ATTR_TOKEN_LABELS)) {
      if (label.includes(tok)) label = label.replace(tok, zh);
    }
    if (!val || val === '0' || k === 'abilitycastrange' || k === 'abilitycooldown' || k === 'abilitymanacost') continue;
    if (label) {
      stats.push(`${label.replace(/^\+\s*/, '+')} ${val}`.trim());
    } else if (/^primary_stat_universal$/i.test(k)) {
      stats.push(`+全才主属性 ${val}`);
    }
  }
  return { stats, propValues };
}

/**
 * Load official English ability display names from repo constants when running in-repo,
 * falling back to packaged `en-abilities.json` and bundled/existing wiki snapshots so
 * packaged CLI syncs never lose English ability names (e.g. Morphling's `Morph`).
 *
 * @param {{
 *   existingHeroNotes?: Record<string, any> | null,
 *   extraDirs?: string[],
 *   includeRepoSources?: boolean,
 * }} [params]
 * @returns {Map<string, string>}
 */
export function loadEnglishAbilityNames({ existingHeroNotes = null, extraDirs = [], includeRepoSources = true } = {}) {
  const map = new Map();
  const tryLoadPath = (p) => {
    try {
      if (!p || !existsSync(p)) return null;
      return JSON.parse(readFileSync(p, 'utf8'));
    } catch {
      return null;
    }
  };
  const tryLoadRel = (rel) => {
    try {
      return tryLoadPath(fileURLToPath(new URL(rel, import.meta.url)));
    } catch {
      return null;
    }
  };
  const addFlatMap = (obj) => {
    if (!obj || typeof obj !== 'object') return;
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === 'string' && v.trim() && !map.has(k)) map.set(k, v.trim());
    }
  };
  const addHeroNotes = (notes) => {
    if (!notes || typeof notes !== 'object') return;
    for (const h of Object.values(notes)) {
      for (const a of Array.isArray(h?.abilities) ? h.abilities : []) {
        if (a?.key && a?.en && !map.has(a.key)) map.set(a.key, String(a.en).trim());
      }
    }
  };
  const addIndex = (idx) => {
    if (!idx || !Array.isArray(idx.heroes)) return;
    for (const h of idx.heroes) {
      for (const a of Array.isArray(h?.abilities) ? h.abilities : []) {
        if (a?.key && a?.en && !map.has(a.key)) map.set(a.key, String(a.en).trim());
      }
    }
  };

  if (includeRepoSources) {
    const constAbs = tryLoadRel('../constants/abilities.json');
    if (constAbs && typeof constAbs === 'object') {
      for (const [k, v] of Object.entries(constAbs)) {
        if (v?.dname) map.set(k, String(v.dname).trim());
      }
    }
    const refAbs = tryLoadRel('../reference/data/abilities.json');
    if (refAbs?.heroes) {
      for (const list of Object.values(refAbs.heroes)) {
        for (const a of Array.isArray(list) ? list : []) {
          if (a?.id && a?.en) map.set(a.id, String(a.en).trim());
        }
      }
    }
  }

  const candidateDirs = [...extraDirs];
  if (includeRepoSources) {
    for (const rel of ['./data/', '../data/wiki/', '../../data/wiki/', '../../../data/wiki/']) {
      try {
        candidateDirs.push(fileURLToPath(new URL(rel, import.meta.url)));
      } catch {
        // ignore invalid relative URL
      }
    }
  }
  const seenDirs = new Set();
  for (const dir of candidateDirs) {
    if (!dir || seenDirs.has(dir)) continue;
    seenDirs.add(dir);
    addFlatMap(tryLoadPath(join(dir, 'en-abilities.json')));
    addHeroNotes(tryLoadPath(join(dir, 'hero-notes.json')));
    addIndex(tryLoadPath(join(dir, 'index.json')));
  }
  addHeroNotes(existingHeroNotes);

  return map;
}

/** Normalize one /apg/item/list or /apg/item/info entry into the canonical wiki item shape. */
export function normalizeWikiItem(it, { tagMap, iconToTag = new Map(), abilities = [], activeItemKeys = null, recipeCost = null } = {}) {
  const key = String(it.name_en ?? '').trim();
  const safeJson = (v, fb) => {
    if (!v) return fb;
    if (typeof v !== 'string') return v;
    try { return JSON.parse(v); } catch { return fb; }
  };
  const recipe = safeJson(it.recipe, {});
  const components = Array.isArray(recipe?.components) ? recipe.components : [];
  const rawBuildsInto = Array.isArray(recipe?.builds_into) ? recipe.builds_into : [];
  const buildsInto = activeItemKeys ? rawBuildsInto.filter((k) => activeItemKeys.has(k)) : rawBuildsInto;
  const { stats, propValues } = extractItemStats(it.attr_bonus, it.properties);
  const subVars = (txt) =>
    txt.replace(/%([a-zA-Z0-9_]+)%/g, (full, varName) => propValues.get(varName.toLowerCase()) ?? full);

  const rawNotes = safeJson(it.note, []);
  const notes = (Array.isArray(rawNotes) ? rawNotes : [])
    .map((n) => subVars(decodeTagTokens(stripResurrectedHtml(decodeHtmlEntities(String(n ?? '').replace(/\\n/g, '\n').replace(/<[^>]+>/g, ''))), tagMap)).replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const desc = subVars(
    decodeTagTokens(
      stripResurrectedHtml(
        decodeHtmlEntities(
          String(it.description ?? '')
            .replace(/<\/h[1-6]>/gi, '：')
            .replace(/\\n/g, '\n')
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/<[^>]+>/g, ''),
        ),
      ),
      tagMap,
    ),
  ).replace(/\n{3,}/g, '\n\n').trim();
  const extra = subVars(
    decodeTagTokens(
      stripResurrectedHtml(decodeHtmlEntities(String(it.extra_info ?? '').replace(/\\n/g, '\n').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''))),
      tagMap,
    ),
  ).trim();
  const normCate2 = SHOP_CATE2_NORM[it.cate2] ?? it.cate2;
  const cate = [it.cate1, normCate2, it.cate3].filter(Boolean);
  const costNum = Number(it.item_cost);

  return {
    id: it.id,
    key,
    zh: it.name_zh || key,
    en: it.name_en_full || key,
    url: `${WIKI_ORIGIN}/item/${key}`,
    ...(Number.isFinite(costNum) && it.item_cost !== '' && it.item_cost != null ? { cost: costNum } : {}),
    ...(recipeCost ? { recipe_cost: recipeCost } : {}),
    ...(cate.length ? { cate } : {}),
    ...(it.source ? { source: it.source } : {}),
    ...(stats.length ? { stats } : {}),
    ...(desc ? { desc } : {}),
    ...(components.length ? { components } : {}),
    ...(buildsInto.length ? { builds_into: buildsInto } : {}),
    ...(it.cooldown ? { cooldown: String(it.cooldown) } : {}),
    ...(it.mana_cost ? { mana_cost: String(it.mana_cost) } : {}),
    ...(SHAREABILITY_LABEL[it.shareability] ? { shareability: SHAREABILITY_LABEL[it.shareability] } : {}),
    ...(DISASSEMBLE_LABEL[it.disassemble_rule] ? { disassemble: DISASSEMBLE_LABEL[it.disassemble_rule] } : {}),
    ...(it.tempest_clonable === 0 || it.tempest_clonable === 1 ? { tempest_clonable: Boolean(it.tempest_clonable) } : {}),
    ...(notes.length ? { notes } : {}),
    ...(extra ? { extra } : {}),
    ...(abilities.length ? { abilities } : {}),
  };
}

export async function fetchAllTags({ fetchJsonImpl = fetchJson } = {}) {
  const all = [];
  let page = 1;
  let total = Infinity;
  while (all.length < total && page <= 10) {
    const resp = await fetchJsonImpl(`${WIKI_ORIGIN}/apg/mechanism/list?page=${page}&page_size=1000`);
    const list = resp?.data?.list ?? [];
    total = Number(resp?.data?.total ?? list.length);
    all.push(...list);
    if (!list.length) break;
    page += 1;
  }
  const tagMap = new Map();
  const iconToTag = new Map();
  for (const t of all) {
    tagMap.set(Number(t.id), t);
    if (t.icon && t.name) iconToTag.set(String(t.icon).trim(), String(t.name).trim());
  }
  return { tagMap, iconToTag };
}

function parseHomepageNav(indexConfigList) {
  const walk = (nodes) =>
    (Array.isArray(nodes) ? nodes : []).map((n) => {
      let target = null;
      if (n.url) {
        let u = n.url;
        try { u = decodeURIComponent(u); } catch { /* keep */ }
        const m = u.match(/\/(?:机制|mechanism)\/([^/?#]+)/i);
        if (m) {
          target = m[1].replace(/\.html$/i, '').trim();
          if (target === '英雄级单位') target = '单位类型';
        }
      }
      const children = n.children?.length ? walk(n.children) : undefined;
      return {
        title: String(n.title ?? '').trim(),
        ...(target ? { target } : {}),
        ...(children?.length ? { children } : {}),
      };
    });
  return (indexConfigList ?? [])
    .filter((s) => s.type === 2 && s.content)
    .map((s) => {
      let tree = [];
      try { tree = walk(JSON.parse(s.content)); } catch { tree = []; }
      return { title: s.title, desc: s.description || '', items: tree };
    });
}

function collectActiveItemAbIds(items) {
  const ids = new Set();
  for (const x of items ?? []) {
    const key = String(x.name_en ?? '').trim();
    if (!key || key.startsWith('recipe_') || key === 'miniboss_minion_summoner') continue;
    if (x.is_obsolete || x.cate1 === '已移除物品' || x.cate1 === '未发布物品') continue;
    for (const idStr of String(x.ability_map ?? '').split(',')) {
      const id = Number(idStr.trim());
      if (Number.isInteger(id) && id > 0) ids.add(id);
    }
  }
  return [...ids].sort((a, b) => a - b);
}

async function fetchAbilitiesBatched(endpoint, ids, fetchJsonImpl) {
  const batches = [];
  for (let i = 0; i < ids.length; i += 50) batches.push(ids.slice(i, i + 50));
  const groups = await mapPool(batches, 3, async (batch) => {
    const r = await fetchJsonImpl(`${WIKI_ORIGIN}${endpoint}?ability_ids=${batch.join(',')}`);
    return Array.isArray(r?.data) ? r.data : [];
  });
  const byId = new Map();
  let maxUpdate = 0;
  for (const grp of groups) {
    for (const ab of grp) {
      maxUpdate = Math.max(maxUpdate, Number(ab.update_time ?? 0));
      byId.set(Number(ab.id), ab);
    }
  }
  return { byId, maxUpdate };
}

export async function probeWikiFreshness({ heroAbIds = [], itemAbIds = null, fetchJsonImpl = fetchJson } = {}) {
  const [cfgResp, mechResp, itemResp] = await Promise.all([
    fetchJsonImpl(`${WIKI_ORIGIN}/apg/config/list`),
    fetchJsonImpl(`${WIKI_ORIGIN}/apg/real/mechanism/list?page=1&page_size=500`),
    fetchJsonImpl(`${WIKI_ORIGIN}/apg/item/list?page=1&page_size=1000`),
  ]);
  const patchEntry = (cfgResp?.data ?? []).find((x) => x.key === 'DOTA2最新版本' || x.id === 1);
  const wikiPatch = String(patchEntry?.val ?? '').trim() || null;
  const mechs = mechResp?.data?.list ?? [];
  const items = itemResp?.data?.list ?? [];
  let maxUpdate = 0;
  for (const m of mechs) maxUpdate = Math.max(maxUpdate, Number(m.update_time ?? 0));
  for (const it of items) maxUpdate = Math.max(maxUpdate, Number(it.update_time ?? 0));

  const resolvedItemAbIds = itemAbIds == null ? collectActiveItemAbIds(items) : itemAbIds;
  const sortedHeroAbIds = [...new Set((heroAbIds ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);

  // Probe hero & item ability update timestamps as well so ability-only wiki edits are never missed.
  const [heroAbProbe, itemAbProbe] = await Promise.all([
    sortedHeroAbIds.length ? fetchAbilitiesBatched('/apg/hero/abilities', sortedHeroAbIds, fetchJsonImpl) : Promise.resolve({ byId: new Map(), maxUpdate: 0 }),
    resolvedItemAbIds.length ? fetchAbilitiesBatched('/apg/item/abilities', resolvedItemAbIds, fetchJsonImpl) : Promise.resolve({ byId: new Map(), maxUpdate: 0 }),
  ]);
  maxUpdate = Math.max(maxUpdate, heroAbProbe.maxUpdate, itemAbProbe.maxUpdate);
  const abilityFreshnessEstablished = sortedHeroAbIds.length > 0 && resolvedItemAbIds.length > 0;

  return {
    wikiPatch,
    maxUpdate,
    mechs,
    items,
    abilityFreshnessEstablished,
    probedHeroAbs: heroAbProbe.byId,
    probedItemAbs: itemAbProbe.byId,
  };
}

/**
 * Full build of lossless wiki snapshot into `outDir`.
 * Preserves existing `formulas.json` overlay in `outDir` (or `formulasPath`).
 *
 * @param {{
 *   outDir?: string,
 *   formulasPath?: string | null,
 *   dumpImagesDir?: string | null,
 *   force?: boolean,
 *   log?: (msg: string) => void,
 *   fetchJsonImpl?: (url: string, opts?: object) => Promise<any>,
 *   extraAbilityDirs?: string[],
 *   includeRepoAbilitySources?: boolean,
 * }} [params]
 */
export async function buildWikiSnapshot({
  outDir = DEFAULT_WIKI_OUT,
  formulasPath = null,
  dumpImagesDir = null,
  force = false,
  log = console.log,
  fetchJsonImpl = fetchJson,
  extraAbilityDirs = [],
  includeRepoAbilitySources = true,
} = {}) {
  mkdirSync(outDir, { recursive: true });
  const existingMetaPath = join(outDir, 'meta.json');
  const existingMeta = existsSync(existingMetaPath) ? JSON.parse(readFileSync(existingMetaPath, 'utf8')) : null;
  const existingHeroNotesPath = join(outDir, 'hero-notes.json');
  const existingHeroNotes = existsSync(existingHeroNotesPath) ? JSON.parse(readFileSync(existingHeroNotesPath, 'utf8')) : null;
  const existingHeroAbIds = [];
  if (existingHeroNotes && typeof existingHeroNotes === 'object') {
    for (const h of Object.values(existingHeroNotes)) {
      for (const ab of h?.abilities ?? []) {
        if (Number.isInteger(Number(ab?.id)) && Number(ab.id) > 0) existingHeroAbIds.push(Number(ab.id));
      }
    }
  }
  const resolvedFormulasPath = formulasPath ?? join(outDir, 'formulas.json');
  const bundledFormulasPath = join(DEFAULT_WIKI_OUT, 'formulas.json');
  const formulaSource = existsSync(resolvedFormulasPath)
    ? resolvedFormulasPath
    : existsSync(bundledFormulasPath) ? bundledFormulasPath : null;
  const existingFormulas = formulaSource
    ? JSON.parse(readFileSync(formulaSource, 'utf8'))
    : { version: 1, images: {} };
  const formulasOverlay = existingFormulas.images ?? {};

  log('[wiki] probing version, mechanisms, items and ability freshness...');
  const {
    wikiPatch,
    maxUpdate,
    mechs,
    items,
    abilityFreshnessEstablished,
    probedHeroAbs,
    probedItemAbs,
  } = await probeWikiFreshness({
    heroAbIds: !force && existingMeta && !dumpImagesDir ? existingHeroAbIds : [],
    itemAbIds: !force && existingMeta && !dumpImagesDir ? null : [],
    fetchJsonImpl,
  });
  if (
    !force
    && existingMeta
    && abilityFreshnessEstablished
    && existingMeta.wiki_patch === wikiPatch
    && Number(existingMeta.max_update_time) >= maxUpdate
    && !dumpImagesDir
  ) {
    log(`[wiki] up to date (patch=${wikiPatch}, max_update_time=${maxUpdate})`);
    return { changed: false, meta: existingMeta };
  }

  log(`[wiki] patch=${wikiPatch}, mechanisms=${mechs.length}, raw_items=${items.length}; fetching tags & nav...`);
  const [{ tagMap, iconToTag }, indexCfgResp, heroListResp] = await Promise.all([
    fetchAllTags({ fetchJsonImpl }),
    fetchJsonImpl(`${WIKI_ORIGIN}/apg/index-config/list`),
    fetchJsonImpl(`${DATAFEED_ORIGIN}/datafeed/heroList?task=hero`),
  ]);
  const categories = parseHomepageNav(indexCfgResp?.data?.list ?? []);
  const enNameByKey = loadEnglishAbilityNames({
    existingHeroNotes,
    extraDirs: [outDir, ...extraAbilityDirs],
    includeRepoSources: includeRepoAbilitySources,
  });

  const allTableIds = new Set();
  for (const m of mechs) {
    for (const hit of String(m.content ?? '').matchAll(/\{t([^}]+)t\}/g)) {
      allTableIds.add(hit[1].trim());
    }
  }
  const sortedTableIds = [...allTableIds].sort((a, b) => Number(a) - Number(b));
  log(`[wiki] fetching ${sortedTableIds.length} embedded {t...t} tables in batches...`);
  const tableBatches = [];
  for (let i = 0; i < sortedTableIds.length; i += 30) tableBatches.push(sortedTableIds.slice(i, i + 30));
  const rawTableGroups = await mapPool(tableBatches, 3, async (batch) => {
    const r = await fetchJsonImpl(`${WIKI_ORIGIN}/apg/real/form/info?ids=${encodeURIComponent(batch.join(','))}`);
    return Array.isArray(r?.data) ? r.data : [];
  });
  const tablesOut = {};
  const tableMeta = new Map();
  for (const grp of rawTableGroups) {
    for (const f of grp) {
      const norm = normalizeFormTable(f, tagMap, iconToTag);
      tablesOut[norm.id] = norm;
      tableMeta.set(norm.id, { name: norm.name, rows: norm.rows.length });
    }
  }

  const sectionOfMech = new Map();
  const walkSec = (nodes, secTitle) => {
    for (const n of nodes ?? []) {
      if (n.target && !sectionOfMech.has(n.target)) sectionOfMech.set(n.target, secTitle);
      if (n.children) walkSec(n.children, secTitle);
    }
  };
  for (const c of categories) walkSec(c.items, c.title);

  // Deduplicate mechanisms by name (keeping the most recently updated non-empty entry)
  const sortedMechs = [...mechs].sort((a, b) => Number(a.update_time ?? 0) - Number(b.update_time ?? 0));
  const mechanismsOut = {};
  const allImages = [];
  for (const m of sortedMechs) {
    const name = String(m.name ?? '').trim();
    if (!name || name === '测试') continue;
    const { body, links, tableIds, images } = htmlToLosslessMarkdown(m.content, { tagMap, tableMeta, formulasOverlay, iconToTag });
    const updated = m.update_time ? new Date(Number(m.update_time) * 1000).toISOString().slice(0, 10) : null;
    for (const img of images) allImages.push({ mechanism: name, section: sectionOfMech.get(name) || '', ...img });
    mechanismsOut[name] = {
      id: m.id,
      name,
      url: `${WIKI_ORIGIN}/%E6%9C%BA%E5%88%B6/${encodeURIComponent(name)}`,
      section: sectionOfMech.get(name) || '其他机制',
      ...(m.description ? { desc: String(m.description).trim() } : {}),
      ...(updated ? { updated } : {}),
      body,
      links,
      tables: tableIds.map((id) => ({
        id,
        name: tableMeta.get(id)?.name ?? `表#${id}`,
        rows: tableMeta.get(id)?.rows ?? 0,
        ...(tableMeta.get(id)?.rows === 0 ? { upstream_empty: true } : {}),
      })),
      ...(images.length ? { image_count: images.length, formula_count: images.filter((i) => i.has_formula).length } : {}),
    };
  }

  const currentImgSet = new Set(allImages.map((i) => i.url));
  const formulaDrift = Object.keys(formulasOverlay).filter((u) => !currentImgSet.has(u));

  if (dumpImagesDir) {
    mkdirSync(dumpImagesDir, { recursive: true });
    const uniqueImgs = [];
    const seen = new Set();
    for (const img of allImages) {
      if (seen.has(img.url)) continue;
      seen.add(img.url);
      uniqueImgs.push(img);
    }
    log(`[wiki] downloading ${uniqueImgs.length} mechanism images to ${dumpImagesDir}...`);
    const manifest = await mapPool(uniqueImgs, 4, async (img, idx) => {
      const extMatch = img.url.match(/\.(png|jpg|jpeg|webp|gif)(?:\?|$)/i);
      const ext = extMatch ? extMatch[1].toLowerCase() : 'png';
      const file = `img_${String(idx + 1).padStart(3, '0')}.${ext}`;
      const abs = join(dumpImagesDir, file);
      try {
        if (!existsSync(abs)) {
          const buf = await fetchUrl(img.url, { binary: true, timeoutMs: 12000, retries: 3 });
          writeFileSync(abs, buf);
        }
        return { file, path: abs, ...img, ok: true };
      } catch (err) {
        return { file, path: abs, ...img, ok: false, error: err.message };
      }
    });
    writeFileSync(join(dumpImagesDir, 'images_manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  }

  // Heroes + bound abilities
  const heroesList = heroListResp?.result?.heroes ?? [];
  log(`[wiki] fetching datafeed for ${heroesList.length} heroes...`);
  const heroDetails = await mapPool(heroesList, 4, async (h) => {
    const resp = await fetchJsonImpl(`${DATAFEED_ORIGIN}/datafeed/hero?hero_id=${h.id}`, { timeoutMs: 12000 });
    return { summary: h, detail: resp?.result?.heroes ?? null };
  });

  const allHeroAbilityIds = new Set();
  for (const { detail } of heroDetails) {
    if (!detail) continue;
    for (const ab of detail.abilities ?? []) if (ab?.id) allHeroAbilityIds.add(Number(ab.id));
    for (const fa of detail.facet_abilities ?? []) {
      for (const ab of fa?.abilities ?? []) if (ab?.id) allHeroAbilityIds.add(Number(ab.id));
    }
  }
  const sortedHeroAbIds = [...allHeroAbilityIds].sort((a, b) => a - b);
  const missingHeroAbIds = sortedHeroAbIds.filter((id) => !probedHeroAbs.has(id));
  log(`[wiki] fetching wiki ability notes for ${missingHeroAbIds.length}/${sortedHeroAbIds.length} hero abilities...`);
  const fetchedHeroAbs = missingHeroAbIds.length
    ? await fetchAbilitiesBatched('/apg/hero/abilities', missingHeroAbIds, fetchJsonImpl)
    : { byId: new Map(), maxUpdate: 0 };
  const heroAbMap = new Map();
  let heroAbMaxUpdate = fetchedHeroAbs.maxUpdate;
  for (const id of sortedHeroAbIds) {
    const rawAb = fetchedHeroAbs.byId.get(id) ?? probedHeroAbs.get(id);
    if (!rawAb) continue;
    heroAbMaxUpdate = Math.max(heroAbMaxUpdate, Number(rawAb.update_time ?? 0));
    heroAbMap.set(Number(rawAb.id), normalizeWikiAbility(rawAb, tagMap, iconToTag, enNameByKey));
  }

  const heroNotesOut = {};
  for (const { summary, detail } of heroDetails) {
    const rawName = String(detail?.name ?? summary?.name ?? '');
    const slug = rawName.replace(/^npc_dota_hero_/, '');
    if (!slug) continue;
    // Filter out empty-desc stale facet stubs (facets were removed in 7.41)
    const facets = (detail?.facets ?? [])
      .filter((f) => f && !f.deprecated)
      .map((f) => ({
        name: String(f.title_loc ?? f.name ?? '').trim(),
        desc: decodeHtmlEntities(String(f.description_loc ?? '').replace(/<[^>]+>/g, '').trim()),
      }))
      .filter((f) => f.name && f.desc);

    const seenAb = new Set();
    const abilities = [];
    const pushAb = (ab) => {
      if (!ab?.id || seenAb.has(Number(ab.id))) return;
      seenAb.add(Number(ab.id));
      const wikiAb = heroAbMap.get(Number(ab.id));
      if (wikiAb) {
        abilities.push({
          ...wikiAb,
          ...(ab.ability_is_innate ? { innate: true } : {}),
          ...(ab.ability_is_granted_by_scepter ? { granted_by: 'scepter' } : {}),
          ...(ab.ability_is_granted_by_shard ? { granted_by: 'shard' } : {}),
        });
      } else {
        const desc = decodeHtmlEntities(String(ab.desc_loc ?? '').replace(/<[^>]+>/g, '').trim());
        const en = ab.name ? enNameByKey.get(ab.name) ?? null : null;
        abilities.push({
          id: Number(ab.id),
          key: ab.name || null,
          zh: ab.name_loc || null,
          ...(en ? { en } : {}),
          ...(desc ? { desc } : {}),
          ...(ab.ability_is_innate ? { innate: true } : {}),
        });
      }
    };
    for (const ab of detail?.abilities ?? []) pushAb(ab);
    for (const fa of detail?.facet_abilities ?? []) {
      for (const ab of fa?.abilities ?? []) pushAb(ab);
    }

    heroNotesOut[slug] = {
      id: Number(summary.id),
      slug,
      zh: summary.name_loc || detail?.name_loc || slug,
      en: summary.name_english_loc || detail?.name_english_loc || slug,
      attr: ATTR_MAP[summary.primary_attr] ?? null,
      url: `${WIKI_ORIGIN}/hero/${slug}`,
      ...(facets.length ? { facets } : {}),
      abilities,
    };
  }

  // Filter active items: drop obsolete, removed, unreleased, recipe_* stubs, and internal stubs
  const recipeCosts = new Map();
  for (const x of items) {
    if (typeof x.name_en === 'string' && x.name_en.startsWith('recipe_')) {
      const c = Number(x.item_cost);
      if (Number.isFinite(c) && c > 0) recipeCosts.set(x.name_en.slice('recipe_'.length), c);
    }
  }
  const activeItems = items.filter((x) => {
    const key = String(x.name_en ?? '').trim();
    if (!key || key.startsWith('recipe_') || key === 'miniboss_minion_summoner') return false;
    if (x.is_obsolete) return false;
    if (x.cate1 === '已移除物品' || x.cate1 === '未发布物品') return false;
    return true;
  });
  const activeItemKeys = new Set(activeItems.map((x) => String(x.name_en).trim()));

  const allItemAbIds = new Set();
  for (const it of activeItems) {
    for (const idStr of String(it.ability_map ?? '').split(',')) {
      const id = Number(idStr.trim());
      if (Number.isInteger(id) && id > 0) allItemAbIds.add(id);
    }
  }
  const sortedItemAbIds = [...allItemAbIds].sort((a, b) => a - b);
  const missingItemAbIds = sortedItemAbIds.filter((id) => !probedItemAbs.has(id));
  log(`[wiki] fetching wiki ability notes for ${missingItemAbIds.length}/${sortedItemAbIds.length} active item abilities (${activeItems.length} clean active items)...`);
  const fetchedItemAbs = missingItemAbIds.length
    ? await fetchAbilitiesBatched('/apg/item/abilities', missingItemAbIds, fetchJsonImpl)
    : { byId: new Map(), maxUpdate: 0 };
  const itemAbMap = new Map();
  let itemAbMaxUpdate = fetchedItemAbs.maxUpdate;
  for (const id of sortedItemAbIds) {
    const rawAb = fetchedItemAbs.byId.get(id) ?? probedItemAbs.get(id);
    if (!rawAb) continue;
    itemAbMaxUpdate = Math.max(itemAbMaxUpdate, Number(rawAb.update_time ?? 0));
    itemAbMap.set(Number(rawAb.id), normalizeWikiAbility(rawAb, tagMap, iconToTag, enNameByKey));
  }

  const itemNotesOut = {};
  for (const it of activeItems) {
    const key = String(it.name_en).trim();
    const abIds = String(it.ability_map ?? '').split(',').map((x) => Number(x.trim())).filter((n) => Number.isInteger(n) && n > 0);
    const abilities = abIds.map((id) => itemAbMap.get(id)).filter(Boolean);
    const recipeCost = recipeCosts.get(key) ?? null;
    itemNotesOut[key] = normalizeWikiItem(it, { tagMap, iconToTag, abilities, activeItemKeys, recipeCost });
  }

  // Build compact L1 search index
  const reverseAliases = new Map();
  for (const [en, zh] of Object.entries(EN_MECHANIC_ALIASES)) {
    if (!reverseAliases.has(zh)) reverseAliases.set(zh, []);
    reverseAliases.get(zh).push(en);
  }
  const indexOut = {
    wiki_patch: wikiPatch,
    categories,
    en_aliases: EN_MECHANIC_ALIASES,
    en_glossary: CN_EN_GLOSSARY,
    mechanisms: Object.values(mechanismsOut).map((m) => ({
      id: m.id,
      name: m.name,
      section: m.section,
      ...(m.desc ? { desc: m.desc.slice(0, 120) } : {}),
      ...(reverseAliases.get(m.name)?.length ? { aliases: reverseAliases.get(m.name) } : {}),
      links: m.links,
      tables: m.tables.length,
      ...(m.formula_count ? { formulas: m.formula_count } : {}),
    })),
    heroes: Object.values(heroNotesOut).map((h) => ({
      id: h.id,
      slug: h.slug,
      zh: h.zh,
      en: h.en,
      attr: h.attr,
      abilities: h.abilities.map((a) => ({
        key: a.key,
        zh: a.zh,
        ...(a.en ? { en: a.en } : {}),
        notes: (a.notes?.length ?? 0) + (a.mechanisms?.length ?? 0),
      })),
    })),
    items: Object.values(itemNotesOut).map((it) => ({
      key: it.key,
      zh: it.zh,
      en: it.en,
      ...(it.cost != null ? { cost: it.cost } : {}),
      ...(it.cate ? { cate: it.cate } : {}),
      notes: (it.notes?.length ?? 0) + (it.abilities ?? []).reduce((s, a) => s + (a.notes?.length ?? 0) + (a.mechanisms?.length ?? 0), 0),
    })),
  };

  const indexStr = `${JSON.stringify(indexOut)}\n`;
  const mechsStr = `${JSON.stringify(mechanismsOut)}\n`;
  const tablesStr = `${JSON.stringify(tablesOut)}\n`;
  const heroesStr = `${JSON.stringify(heroNotesOut)}\n`;
  const itemsStr = `${JSON.stringify(itemNotesOut)}\n`;
  const contentHash = createHash('sha256')
    .update(indexStr)
    .update(mechsStr)
    .update(tablesStr)
    .update(heroesStr)
    .update(itemsStr)
    .digest('hex');

  const finalMaxUpdate = Math.max(maxUpdate, heroAbMaxUpdate, itemAbMaxUpdate);
  if (
    !force
    && existingMeta
    && existingMeta.content_hash === contentHash
    && existingMeta.wiki_patch === wikiPatch
    && Number(existingMeta.max_update_time) >= finalMaxUpdate
  ) {
    log(`[wiki] content unchanged (hash=${contentHash.slice(0, 12)})`);
    return { changed: false, meta: existingMeta };
  }

  const metaOut = {
    source: WIKI_ORIGIN,
    wiki_patch: wikiPatch,
    fetched: new Date().toISOString().slice(0, 10),
    max_update_time: finalMaxUpdate,
    content_hash: contentHash,
    counts: {
      mechanisms: Object.keys(mechanismsOut).length,
      tables: Object.keys(tablesOut).length,
      heroes: Object.keys(heroNotesOut).length,
      hero_abilities: heroAbMap.size,
      items: Object.keys(itemNotesOut).length,
      item_abilities: itemAbMap.size,
      tags: tagMap.size,
      formulas: Object.keys(formulasOverlay).length,
    },
    ...(formulaDrift.length ? { formula_image_drift: formulaDrift } : {}),
  };

  writeFileSync(join(outDir, 'meta.json'), `${JSON.stringify(metaOut, null, 2)}\n`);
  writeFileSync(join(outDir, 'index.json'), indexStr);
  writeFileSync(join(outDir, 'mechanisms.json'), mechsStr);
  writeFileSync(join(outDir, 'tables.json'), tablesStr);
  writeFileSync(join(outDir, 'hero-notes.json'), heroesStr);
  writeFileSync(join(outDir, 'item-notes.json'), itemsStr);
  if (!existsSync(join(outDir, 'formulas.json'))) {
    writeFileSync(join(outDir, 'formulas.json'), `${JSON.stringify(existingFormulas, null, 2)}\n`);
  }

  log(`[wiki] snapshot written to ${outDir}: ${JSON.stringify(metaOut.counts)}`);
  return { changed: true, meta: metaOut };
}
