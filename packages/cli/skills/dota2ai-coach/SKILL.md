---
name: dota2ai-coach
description: Inspect public Dota 2 matches with dota2.ai — list recent games, view factual 10-player scoreboards and key item timings, ask replay-backed follow-up questions, and look up hero-vs-hero matchups (pro & rank-bracket baselines). Use when someone asks to inspect a Dota 2 match, look up recent games, or check a hero matchup.
---

# dota2ai CLI & MCP

`dota2ai` queries `https://dota2.ai/api/agent/*` (no keys needed). All CLI commands accept `--lang en|zh` and `--json`.

```sh
node packages/cli/bin/dota2ai.js help
```

## Commands

| Need | Command |
|---|---|
| The player's recent games | `dota2ai recent <friend code or profile link> --json` |
| Factual 10-player scoreboard | `dota2ai scoreboard <matchId> [--hero <hero>] --json` |
| Follow-up question on parsed replay | `dota2ai ask <matchId> --hero <hero> "question" --json` |
| Hero vs hero (pro games + STRATZ rank bracket) | `dota2ai matchup <hero> <vs> [--rank hg\|ca\|la\|di\|medal] --json` |
| Dota 2 Wiki mechanics, formulas, hero/item edge cases | `dota2ai wiki <search\|mechanic\|hero\|item\|table\|list\|sync> ... --json` |
| Build/inspect a local replay trace | `dota2ai trace <events.jsonl> ...` |

For full Valve replay reviews (timestamps, skill/item audits, fights, deaths, decision points), connect to the hosted MCP server (`https://dota2.ai/mcp`) and call `replay_review`, or use the DeepSeek Harness plugin (`@qianhaoq/dsh-dota2ai`).

## MCP tools

- `replay_review` (hosted `/mcp` & DSH): full Valve replay review with verified evidence.
- `recent_matches`: recent public games for a friend code or profile link.
- `match_scoreboard`: factual 10-player scoreboard, roles, items, key item timings, and data gaps.
- `replay_ask`: ask a replay-backed follow-up question for a match that already has a parsed trace.
- `hero_matchup`: hero-vs-hero pro and rank-bracket (STRATZ) baselines plus Valve ability facts.
- `wiki_lookup`: offline-first progressive Dota 2 Wiki lookup (mechanics, transcribed formulas, dispel/BKB/Break/illusion/item edge cases, and embedded interaction tables).

## Never

- Invent numbers, timings, items, hero or ability facts not in the output.
- Guess whose hero a player was without asking or reading the roster.
- Present statistical associations as proof of cause.

Share links: `https://dota2.ai/r/<matchId>?hero=<hero_slug>` (add `&lang=zh`).
