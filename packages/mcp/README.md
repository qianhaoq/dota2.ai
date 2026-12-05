# @dota2ai/mcp

This package and its workspace dependencies are not published on npm yet.
From a repository checkout with Node >=20.10:

```sh
npm ci
node packages/mcp/bin/dota2ai-mcp.js
```

For a local MCP client, set `command` to `node` and `args` to the checkout's
`packages/mcp/bin/dota2ai-mcp.js` path (resolved by the client).

Stdio defaults to `https://dota2.ai`. Set `DOTA2AI_API_BASE` to override its origin.
Stdout is reserved for MCP protocol messages.

### Add it to your agent

- **Hosted HTTP MCP (recommended)**: `claude mcp add --transport http dota2ai https://dota2.ai/mcp`
- **Local stdio**: `claude mcp add dota2ai -- node /absolute/path/to/packages/mcp/bin/dota2ai-mcp.js`
- Pair it with the skills `packages/cli/skills/dota2ai-coach/SKILL.md` and `packages/cli/skills/dota2-wiki/SKILL.md`.

### Tools (7 on hosted `/mcp`, 6 on local stdio)

- `replay_review({match_id, hero?, lang?, retry?, refresh?})` *(hosted `/mcp` only; `lang`: `en` | `zh` | `ru` | `es`)*:
  Full Valve replay review verified against the parsed trace. Never blocks:
  `parsing` / `reviewing` (call again after `poll_after_sec`), `pick_hero`, `ready`, `failed`, or `replay_unavailable`.
- `recent_matches({account})`: a player's recent public games (`account`: Steam friend code or profile link).
- `match_scoreboard({match_id, hero?})`: factual 10-player scoreboard, roles, items, key item timings, and data gaps.
- `replay_ask({match_id, hero, question, lang?})`: replay-backed follow-up Q&A for a match with a parsed trace (`lang`: `en` | `zh` | `ru` | `es`).
- `hero_matchup({hero, vs, rank?})`: hero vs hero from pro games + STRATZ public ranked games (`hg`, `ca`, `la`, `di`) + Valve ability facts. Credit STRATZ (`rank_source.attribution`) when quoting rank stats.
- `wiki_lookup({mode?, query?, hero?, heroes?, ability?, item?, items?, topics?, table?, type?, scope?, detail?, tables?, limit?, offset?, lang?})`: offline-first progressive Dota 2 Wiki lookup (mechanics, transcribed formulas, hero/item edge cases, embedded interaction tables, and cross-hero/item interaction matrices via `mode: "interact"`, `lang`: `en` | `zh` | `ru` | `es`). Local stdio runs offline in <5 ms from the bundled/cached snapshot before falling back to `/api/agent/wiki`.
- `mechanics_lookup({source?, mode?, query?, hero?, heroes?, ability?, item?, items?, topics?, role?, bracket?, section?, table?, type?, scope?, detail?, tables?, include_items?, limit?, offset?, lang?})`: offline-first compiled Dota 2 Mechanics KB (`source: "kb"` default: patch-verified rules, formulas, dispel/BKB/Break interactions, counters, macro benchmarks, neutral/summon units, with explicit Wiki/KB conflict propagation) or Dota 2 Wiki (`source: "wiki"`). Local stdio runs offline from the bundled KB/Wiki snapshot before falling back to `/api/agent/mechanics`.

`createMcpServer(options)` creates the SDK server. `attachMcp(expressApp, options)`
mounts stateless Streamable HTTP at `/mcp` (override with `path`). Mount `express.json()` first.
Per-caller tools are wired via `coachForRequest(req, res)` and `replayForRequest(req, res)`
(both served from `agentRouter.forRequest`), sharing rate limits (IPv6 grouped by /64) and `Retry-After`.
