/**
 * Agent/terminal commands:
 *
 *   dota2ai recent  <friend code | profile link> [--lang en|zh|ru|es] [--json]
 *   dota2ai ask     <matchId> --hero h "question" [--lang en|zh|ru|es] [--json]
 *   dota2ai matchup <hero> <vs> [--rank hg|ca|la|di|<medal>] [--lang en|zh|ru|es] [--json]
 *
 * Exit codes: 0 ok, 2 invalid input, 3 not found / nothing to check, 4 upstream.
 */
import { createCoachApi, apiError, EXIT } from './coachApi.js';

const tr = (lang) => (b) => (b ? b[lang] ?? b.en : '');
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`;
const date = (t) => (t ? new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ') : '—');

/** Flags after the positional arguments: --name value, or boolean --json. */
export function parseFlags(args, { values = [], booleans = ['--json'] } = {}) {
  const pos = []; const flags = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (booleans.includes(a)) flags[a.slice(2)] = true;
    else if (values.includes(a)) {
      const v = args[++i];
      if (v == null || v.startsWith('--')) throw apiError('INVALID_INPUT', `Missing value: ${a}`);
      flags[a.slice(2)] = v;
    } else if (a.startsWith('--')) throw apiError('INVALID_INPUT', `Unknown option: ${a}`);
    else pos.push(a);
  }
  if (flags.lang != null && !['en', 'zh', 'ru', 'es'].includes(flags.lang)) throw apiError('INVALID_INPUT', 'Language must be en, zh, ru or es');
  return { pos, flags };
}

async function runRecent(args, io) {
  const { pos, flags } = parseFlags(args.slice(1), { values: ['--lang'] });
  if (!pos[0]) throw apiError('INVALID_INPUT', 'Usage: dota2ai recent <friend code | profile link> [--lang en|zh|ru|es] [--json]');
  const body = await io.api.recent(pos[0]);
  if (flags.json) return io.out(body);
  const L = tr(flags.lang ?? 'en');
  const zh = flags.lang === 'zh';
  const ru = flags.lang === 'ru';
  const es = flags.lang === 'es';
  if (!body.matches.length) {
    return io.say(
      zh ? '没有公开比赛：资料可能未公开（Dota 2 设置 → 公开比赛数据）。'
        : ru ? 'Нет публичных матчей: возможно, профиль скрыт (Настройки Dota 2 → Общедоступная история матчей).'
          : es ? 'No hay partidas públicas: el perfil puede tener ocultos los datos (Ajustes de Dota 2 → Exponer datos públicos de partidas).'
            : 'No public games: the profile may hide match data (Dota 2 settings → Expose Public Match Data).',
    );
  }
  for (const m of body.matches) {
    const resMark = m.won == null ? '?' : m.won ? (zh ? '胜' : ru ? 'П' : es ? 'V' : 'W') : (zh ? '负' : ru ? 'Пр' : es ? 'D' : 'L');
    io.say(`${m.match_id}  ${date(m.start_time)}  ${L(m.hero).padEnd(12)} ${(m.kda ? m.kda.join('/') : '—').padEnd(9)} ${resMark}  ${m.duration ? clock(m.duration) : ''}`);
  }
  io.say(
    '',
    zh ? '查看某场计分板：dota2ai scoreboard <比赛ID> --hero <英雄>'
      : ru ? 'Открыть таблицу матча: dota2ai scoreboard <matchId> --hero <hero> --lang ru'
        : es ? 'Ver marcador: dota2ai scoreboard <matchId> --hero <hero> --lang es'
          : 'View a scoreboard: dota2ai scoreboard <matchId> --hero <hero>',
  );
}

async function runAsk(args, io) {
  const { pos, flags } = parseFlags(args.slice(1), { values: ['--hero', '--lang', '--history'] });
  const [matchId, ...words] = pos;
  const question = words.join(' ').trim();
  if (!matchId || !flags.hero || !question) {
    throw apiError('INVALID_INPUT', 'Usage: dota2ai ask <matchId> --hero h "question" [--lang en|zh|ru|es] [--history <json>] [--json]');
  }
  let history;
  if (flags.history) {
    try {
      const parsed = JSON.parse(flags.history);
      if (!Array.isArray(parsed)) throw new Error('not array');
      history = parsed;
    } catch {
      throw apiError('INVALID_INPUT', '--history must be a JSON array of { q, a, turn_manifest? } turns');
    }
  }
  const out = await io.api.ask(matchId, flags.hero, question, { lang: flags.lang, ...(history ? { history } : {}) });
  if (flags.json) return io.out({ question, ...out });
  io.say(out.answer);
}

/** Hero vs hero: pro lane baseline, win rate, counter items both ways, Valve ability facts; public games at a rank (STRATZ). */
async function runMatchup(args, io) {
  const { pos, flags } = parseFlags(args.slice(1), { values: ['--lang', '--rank'] });
  const [hero, vs] = pos;
  if (!hero || !vs) throw apiError('INVALID_INPUT', 'Usage: dota2ai matchup <hero> <vs> [--rank hg|ca|la|di|<medal>] [--lang en|zh|ru|es] [--json]');
  const brief = await io.api.matchup(hero, vs, flags.rank);
  if (flags.json) return io.out(brief);
  return io.say(...(brief.lines?.[flags.lang ?? 'en'] ?? brief.lines?.en ?? []));
}

const COMMANDS = { recent: runRecent, ask: runAsk, matchup: runMatchup };
export const AGENT_COMMANDS = Object.keys(COMMANDS);

export async function runAgentCommand(args, { stdout, stderr, env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const io = {
    env,
    api: createCoachApi({ env, fetchImpl, client: 'cli' }),
    write: (s) => stdout.write(s),
    say: (...lines) => stdout.write(`${lines.join('\n')}\n`),
    out: (obj) => stdout.write(`${JSON.stringify(obj)}\n`),
  };
  try {
    await COMMANDS[args[0]](args, io);
    return 0;
  } catch (e) {
    stderr.write(`${e.message}\n`);
    return EXIT[e.code] ?? 4;
  }
}
