/**
 * `dota2ai scoreboard <matchId> [--hero h] [--lang en|zh|ru|es] [--json]`
 * The factual 10-player match scoreboard (GET /api/agent/:id/scoreboard) for a terminal or agent.
 *
 * Exit codes: 0 ok, 2 invalid input, 3 match missing / no data, 4 upstream.
 */
import { normalizeMatchId } from '@dota2ai/review-engine';
import { parseFlags } from './agent.js';
import { createCoachApi, findSeat, EXIT } from './coachApi.js';

const USAGE = 'Usage: dota2ai scoreboard <matchId> [--hero slug|name|id] [--lang en|zh|ru|es] [--json]';

export function parseScoreboardArgs(args) {
  const { pos, flags } = parseFlags(args.slice(1), { values: ['--hero', '--lang'], booleans: ['--json'] });
  if (pos.length > 1) throw usage(`Unknown option: ${pos[1]}`);
  const matchId = normalizeMatchId(pos[0]);
  if (!matchId) throw usage(USAGE);
  return {
    matchId,
    hero: flags.hero ?? null,
    lang: flags.lang ?? 'en',
    json: Boolean(flags.json),
  };
}

function usage(message) { return Object.assign(new Error(message), { code: 'INVALID_INPUT' }); }

export const findSlot = findSeat;

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`;
const tr = (lang) => (b) => (b ? b[lang] ?? b.en : '');

function header(board, lang) {
  const m = board.match;
  const zh = lang === 'zh';
  const ru = lang === 'ru';
  const es = lang === 'es';
  const winner = typeof m.radiant_win !== 'boolean' ? '' : m.radiant_win
    ? (zh ? '天辉胜利' : ru ? 'Победа Сил Света' : es ? 'Victoria de Radiant' : 'Radiant victory')
    : (zh ? '夜魇胜利' : ru ? 'Победа Сил Тьмы' : es ? 'Victoria de Dire' : 'Dire victory');
  const parsedLabel = m.parsed
    ? (zh ? '已解析' : ru ? 'разобран' : es ? 'analizada' : 'parsed')
    : (zh ? '未解析' : ru ? 'не разобран' : es ? 'sin analizar' : 'not parsed');
  const score = m.score?.length===2 && m.score.every(Number.isFinite) ? m.score.join('–') : '';
  return ['#'+m.id, [winner,score].filter(Boolean).join(' '),
    Number.isFinite(m.duration) ? clock(m.duration) : null, m.patch, parsedLabel].filter(Boolean).join(' · ');
}

export function renderScoreboard(board, slot, lang) {
  const L = tr(lang);
  const zh = lang === 'zh';
  const ru = lang === 'ru';
  const es = lang === 'es';
  const langQuery = zh ? 'lang=zh' : ru ? 'lang=ru' : es ? 'lang=es' : '';
  const lines = [header(board, lang)];
  const stat = n => Number.isFinite(n) ? String(n) : '—';
  if (slot == null) {
    lines.push('');
    for (const p of board.players) {
      lines.push(`  ${p.radiant ? 'R' : 'D'}  ${p.hero.slug.padEnd(22)} ${L(p.hero).padEnd(16)} ${p.kda.map(stat).join('/').padEnd(10)} NW ${stat(p.net_worth)}  GPM ${stat(p.gpm)}`);
    }
    lines.push('', `https://dota2.ai/r/${board.match.id}${langQuery ? `?${langQuery}` : ''}`);
    return lines.join('\n');
  }
  const p = board.players[slot];
  const won = Boolean(p.radiant) === Boolean(board.match.radiant_win);
  const roleLabel = p.role?.label ? ` · ${L(p.role.label)}` : '';
  lines.push(`${L(p.hero)}${roleLabel} · ${p.kda.map(stat).join('/')} · ${board.match.radiant_win == null ? '—' : won ? (zh ? '胜' : ru ? 'победа' : es ? 'victoria' : 'win') : (zh ? '负' : ru ? 'поражение' : es ? 'derrota' : 'loss')}`);
  lines.push(`LH/DN: ${stat(p.last_hits)}/${stat(p.denies)} · NW: ${stat(p.net_worth)} · GPM/XPM: ${stat(p.gpm)}/${stat(p.xpm)} · Hero dmg: ${stat(p.hero_damage)} · Tower dmg: ${stat(p.tower_damage)}`);
  if (p.items?.length) {
    lines.push(`${zh ? '终局装备' : ru ? 'Итоговые предметы' : es ? 'Objetos finales' : 'Final items'}: ${p.items.map((it) => L(it)).join(zh ? '、' : ', ')}`);
  }
  const spikes = board.spikes?.[slot]?.items ?? [];
  if (spikes.length) {
    lines.push(`${zh ? '关键装备成型' : ru ? 'Тайминги ключевых предметов' : es ? 'Tiempos de objetos clave' : 'Key item timings'}: ${spikes.map((x) => `${L(x.item)} (${clock(x.time)})`).join(zh ? '、' : ', ')}`);
  }
  if (board.data_gaps?.length) {
    lines.push('', zh ? '数据缺口：' : ru ? 'Пробелы в данных:' : es ? 'Vacíos de datos:' : 'Data gaps:');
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
    board = sanitizeScoreboard(await createCoachApi({ env, fetchImpl, client: 'cli' }).scoreboard(opts.matchId));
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
