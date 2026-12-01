/**
 * `dota2ai scoreboard <matchId> [--hero h] [--lang en|zh|ru] [--json]`
 * The factual 10-player match scoreboard (GET /api/agent/:id/scoreboard) for a terminal or agent.
 *
 * Exit codes: 0 ok, 2 invalid input, 3 match missing / no data, 4 upstream.
 */
import { normalizeMatchId } from '@dota2ai/review-engine';
import { createCoachApi, findSeat, EXIT } from './coachApi.js';

const USAGE = 'Usage: dota2ai scoreboard <matchId> [--hero slug|name|id] [--lang en|zh|ru] [--json]';

export function parseScoreboardArgs(args) {
  const matchId = normalizeMatchId(args[1]);
  const opts = { matchId, hero: null, lang: 'en', json: false };
  if (!opts.matchId) throw usage(USAGE);
  for (let i = 2; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--json') opts.json = true;
    else if (flag === '--hero' || flag === '--lang') {
      const v = args[++i];
      if (!v || v.startsWith('--')) throw usage(`Missing value: ${flag}`);
      opts[flag.slice(2)] = v;
    } else throw usage(`Unknown option: ${flag}`);
  }
  if (!['en', 'zh', 'ru'].includes(opts.lang)) throw usage('Language must be en, zh or ru');
  return opts;
}

function usage(message) { return Object.assign(new Error(message), { code: 'INVALID_INPUT' }); }

export const findSlot = findSeat;

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`;
const tr = (lang) => (b) => (b ? b[lang] ?? b.en : '');

function header(board, lang) {
  const m = board.match;
  const zh = lang === 'zh';
  const ru = lang === 'ru';
  const winner = m.radiant_win
    ? (zh ? '天辉胜利' : ru ? 'Победа Сил Света' : 'Radiant victory')
    : (zh ? '夜魇胜利' : ru ? 'Победа Сил Тьмы' : 'Dire victory');
  const parsedLabel = m.parsed
    ? (zh ? '已解析' : ru ? 'разобран' : 'parsed')
    : (zh ? '未解析' : ru ? 'не разобран' : 'not parsed');
  return `#${m.id} · ${winner} ${m.score[0]}–${m.score[1]} · ${clock(m.duration)}${m.patch ? ` · ${m.patch}` : ''} · ${parsedLabel}`;
}

export function renderScoreboard(board, slot, lang) {
  const L = tr(lang);
  const zh = lang === 'zh';
  const ru = lang === 'ru';
  const langQuery = zh ? 'lang=zh' : ru ? 'lang=ru' : '';
  const lines = [header(board, lang)];
  if (slot == null) {
    lines.push('');
    for (const p of board.players) {
      lines.push(`  ${p.radiant ? 'R' : 'D'}  ${p.hero.slug.padEnd(22)} ${L(p.hero).padEnd(16)} ${p.kda.join('/').padEnd(10)} NW ${p.net_worth}  GPM ${p.gpm}`);
    }
    lines.push('', `https://dota2.ai/r/${board.match.id}${langQuery ? `?${langQuery}` : ''}`);
    return lines.join('\n');
  }
  const p = board.players[slot];
  const won = Boolean(p.radiant) === Boolean(board.match.radiant_win);
  const roleLabel = p.role?.label ? ` · ${L(p.role.label)}` : '';
  lines.push(`${L(p.hero)}${roleLabel} · ${p.kda.join('/')} · ${won ? (zh ? '胜' : ru ? 'победа' : 'win') : (zh ? '负' : ru ? 'поражение' : 'loss')}`);
  lines.push(`LH/DN: ${p.last_hits}/${p.denies} · NW: ${p.net_worth} · GPM/XPM: ${p.gpm}/${p.xpm} · Hero dmg: ${p.hero_damage} · Tower dmg: ${p.tower_damage}`);
  if (p.items?.length) {
    lines.push(`${zh ? '终局装备' : ru ? 'Итоговые предметы' : 'Final items'}: ${p.items.map((it) => L(it)).join(zh ? '、' : ', ')}`);
  }
  const spikes = board.spikes?.[slot]?.items ?? [];
  if (spikes.length) {
    lines.push(`${zh ? '关键装备成型' : ru ? 'Тайминги ключевых предметов' : 'Key item timings'}: ${spikes.map((x) => `${L(x.item)} (${clock(x.time)})`).join(zh ? '、' : ', ')}`);
  }
  if (board.data_gaps?.length) {
    lines.push('', zh ? '数据缺口：' : ru ? 'Пробелы в данных:' : 'Data gaps:');
    for (const g of board.data_gaps) lines.push(`  - ${L(g)}`);
  }
  lines.push('', `https://dota2.ai/r/${board.match.id}?hero=${encodeURIComponent(p.hero.slug)}${langQuery ? `&${langQuery}` : ''}`);
  return lines.join('\n');
}

/** Strip untrusted Steam display names (`name`, `personaname`) from a scoreboard player row. */
export function stripPlayerName(player) {
  if (!player || typeof player !== 'object' || Array.isArray(player)) return player;
  const { name: _name, personaname: _personaname, ...rest } = player;
  return rest;
}

/** Strip untrusted Steam display names from every player row of a scoreboard payload (including legacy caches). */
export function sanitizeScoreboard(board) {
  if (!board || typeof board !== 'object' || Array.isArray(board)) return board;
  if (!Array.isArray(board.players)) return board;
  return {
    ...board,
    players: board.players.map(stripPlayerName),
  };
}

export function seatScoreboardJson(board, slot) {
  const player = stripPlayerName(board.players[slot]);
  return {
    schema: board.schema,
    match: board.match,
    player,
    spikes: board.spikes?.[slot] ?? null,
    timeline: board.timeline,
    data_gaps: board.data_gaps,
    url: `https://dota2.ai/r/${board.match.id}?hero=${encodeURIComponent(player.hero.slug)}`,
  };
}

export async function runScoreboard(args, { stdout, stderr, env = process.env, fetchImpl = globalThis.fetch } = {}) {
  let opts;
  try { opts = parseScoreboardArgs(args); } catch (e) { stderr.write(`${e.message}\n`); return 2; }
  let board;
  try {
    board = sanitizeScoreboard(await createCoachApi({ env, fetchImpl }).scoreboard(opts.matchId));
  } catch (e) {
    stderr.write(`${e.code === 'UPSTREAM' && e.message === 'dota2.ai request failed' ? 'Scoreboard request failed' : e.message}\n`);
    return EXIT[e.code] ?? 4;
  }
  let slot;
  try { slot = findSeat(board, opts.hero); } catch (e) { stderr.write(`${e.message}\n`); return 2; }
  if (opts.json) {
    stdout.write(`${JSON.stringify(slot == null ? board : seatScoreboardJson(board, slot))}\n`);
  } else {
    stdout.write(`${renderScoreboard(board, slot, opts.lang)}\n`);
  }
  return 0;
}
