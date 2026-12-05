import { runScoreboard } from './coach.js';
import { AGENT_COMMANDS, runAgentCommand } from './agent.js';
import { runPrepare } from './prepare.js';
import { runTrace } from './trace.js';
import { runWiki } from './wiki.js';

export const HELP = `dota2ai — the dota2.ai replay coach in your terminal (and for your agent)

  dota2ai recent     <friend code | profile link>       your recent public games
  dota2ai scoreboard <matchId> [--hero h]               factual 10-player match scoreboard
  dota2ai ask        <matchId> --hero h "question"      follow-up question answered from the parsed replay
  dota2ai matchup    <hero> <vs> [--rank di]            hero vs hero: pro games + public games at a rank
  dota2ai wiki       <search|mechanic|hero|item|table|interact|list|sync>  offline-first Dota 2 Wiki lookup
  dota2ai prepare    <matchId> --dem <path> [--out dir] parse a local .dem replay into a match trace
  dota2ai trace      [<tool> --trace file …]            query a parsed replay trace (JSON; no tool = list them)

Every command takes --lang en|zh|ru|es and --json (stable machine output).
Exit codes: 0 ok · 2 invalid input · 3 not found / no data yet · 4 upstream.
Origin: DOTA2AI_API_BASE (default https://dota2.ai). No keys needed.`;

export async function run(args, { stdout = process.stdout, stderr = process.stderr, ...dependencies } = {}) {
  if (args[0] === 'scoreboard') return runScoreboard(args, { stdout, stderr, env: dependencies.env, fetchImpl: dependencies.fetchImpl });
  if (args[0] === 'prepare') return runPrepare(args, { stdout, stderr, env: dependencies.env, ...dependencies });
  if (args[0] === 'trace') return runTrace(args, { stdout, stderr });
  if (args[0] === 'wiki') return runWiki(args, { stdout, stderr, env: dependencies.env });
  if (AGENT_COMMANDS.includes(args[0])) return runAgentCommand(args, { stdout, stderr, env: dependencies.env, fetchImpl: dependencies.fetchImpl });
  if (args[0] === 'help' || args[0] === '--help' || args[0] === '-h' || args.length === 0) { stdout.write(`${HELP}\n`); return 0; }
  stderr.write(`Unknown command: ${args[0]}\nRun "dota2ai help" to see available commands.\n`);
  return 2;
}
