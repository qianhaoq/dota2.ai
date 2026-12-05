# dota2ai

`dota2ai`, `@dota2ai/mcp` and `@dota2ai/review-engine` are **not published on npm yet**.
Use Node >=20.10 and a clone/worktree of this repository. From its root:

```sh
npm ci
node packages/cli/bin/dota2ai.js help
node packages/cli/bin/dota2ai.js scoreboard 9091400302 --hero tidehunter --lang en --json
node packages/cli/bin/dota2ai.js wiki interact axe,bristleback --topics bkb,break --lang en
```

No site `.env` or LLM keys are needed to use the CLI. Alternatively, after
`npm ci` at the root, create and run a local tarball:

```sh
cd packages/cli
npm pack
npx --yes --package ./dota2ai-*.tgz dota2ai wiki search "debuff immunity" --json
```

Use a directory containing only the desired tarball when using the wildcard.
Packing bundles the workspace review engine, the offline Dota 2 Wiki snapshot
(`data/wiki/`), and both agent skills in `skills/`. It does not publish anything.

## Commands (7 CLI commands)

```sh
node packages/cli/bin/dota2ai.js help
node packages/cli/bin/dota2ai.js recent     <friend code | profile link>           [--lang en|zh|ru|es] [--json]
node packages/cli/bin/dota2ai.js scoreboard <matchId> [--hero <hero>]              [--lang en|zh|ru|es] [--json]
node packages/cli/bin/dota2ai.js ask        <matchId> --hero <hero> "question"     [--lang en|zh|ru|es] [--history <json>] [--json]
node packages/cli/bin/dota2ai.js matchup    <hero> <vs> [--rank hg|ca|la|di|medal] [--lang en|zh|ru|es] [--json]
node packages/cli/bin/dota2ai.js prepare    <matchId> --dem <path> [--out <dir>] [--extract <bin>] [--lang en|zh|ru|es] [--json]
node packages/cli/bin/dota2ai.js wiki       <search|mechanic|hero|item|table|interact|list|sync> ... [--lang en|zh|ru|es] [--json]
node packages/cli/bin/dota2ai.js trace      [<tool> --trace <file> ...]
```

- `recent <friend code | profile link>`: recent public Dota 2 games (accepts Steam friend code, SteamID64, `[U:1:n]`, or Steam/OpenDota/Dotabuff/STRATZ profile links; Steam `/id/name` vanity URLs are rejected with a hint).
- `scoreboard <matchId> [--hero <hero>]`: factual 10-player scoreboard, roles, final items, gold timeline, item completion spikes, and `data_gaps`. Omit `--hero` for the full roster; pass `--hero` (slug, English/Chinese name, nickname, or hero id) for one player's slice.
- `ask <matchId> --hero <hero> "question"`: streams a replay-backed follow-up answer from `POST /api/agent/:matchId/chat` (works with a parsed Valve replay trace, or in degraded mode for OpenDota-parsed expired matches).
- `matchup <hero> <vs> [--rank ...]`: hero vs hero from pro games (win rate, lane gold at 10:00, counter items both ways, Valve ability facts) plus STRATZ public ranked games when `--rank` is passed (`hg`, `ca`, `la`, `di`, medal name, or `rank_tier`). Credit STRATZ (`rank_source.attribution`) when quoting rank stats.
- `prepare <matchId> --dem <path> [--out <traceDir>] [--extract <bin>]`: parses a local `.dem` / `.dem.bz2` / `.dem.zst` replay file into a compacted `.trace.json.gz` (validates magic bytes and enforces `summary.match_id === matchId`).
- `wiki <subcommand>`: offline-first progressive lookup over the bundled/cached **DOTA2 刀塔百科** (`wiki.dota2.com.cn`) snapshot (<5 ms, zero network by default).
- `trace`: offline query tools over a parsed `.trace.json.gz` replay file (always JSON).

Every command takes `--lang en|zh|ru|es` (English default) and `--json` (stable machine output).
Set `DOTA2AI_API_BASE` to override the API origin (default `https://dota2.ai`).

### Dota 2 Wiki (`dota2ai wiki`)

```sh
dota2ai wiki search   "damage order"       [--type all|mechanic|hero|item|table|formula] [--limit N] [--lang en|zh|ru|es] [--json]
dota2ai wiki mechanic "strong dispel"      [--section <heading>] [--tables] [--links] [--offset N] [--live] [--lang en|zh|ru|es] [--json]
dota2ai wiki hero     antimage             [--ability 闪烁] [--full] [--live] [--lang en|zh|ru|es] [--json]
dota2ai wiki item     bkb                  [--live] [--lang en|zh|ru|es] [--json]
dota2ai wiki table    1                    [--hero hoodwink] [--heroes axe,hoodwink] [--ability ...] [--offset N] [--limit N] [--lang en|zh|ru|es] [--json]
dota2ai wiki interact axe,bristleback      [--items bkb,lotus] [--topics bkb,break,dispel] [--lang en|zh|ru|es] [--json]
dota2ai wiki list     [categories|mechanisms|heroes|items] [--lang en|zh|ru|es] [--json]
dota2ai wiki sync                          [--out <dir>] [--force] [--lang en|zh|ru|es] [--json]
```

- Reads the newer of `~/.dota2ai/wiki-cache/` (or `DOTA2AI_WIKI_CACHE_DIR`) and the bundled snapshot offline in <5 ms.
- Use `interact` for complete cross-hero + cross-item BKB, Break, Dispel, Linken's, Lotus, Illusion, Root, and Stun matrices (compiled from structured ability tags, replacing incomplete upstream tables).
- Pass `--lang en`, `--lang ru`, or `--lang es` to strip internal `[label](wiki:...)` markup and attach selective `en_glossary` / `ru_glossary` / `es_glossary` translation entries.
- Pass `--live` on `mechanic`, `hero`, or `item` for a single-entry real-time fetch with automatic fallback to the local snapshot, or run `dota2ai wiki sync` to refresh the local cache.

### Use it from your agent

Two bundled agent skills explain when to call each command and how to read the output:

- [`skills/dota2ai-coach/SKILL.md`](skills/dota2ai-coach/SKILL.md) — match scoreboards, recent games, hero matchups, replay Q&A, and MCP/DSH deep replay reviews.
- [`skills/dota2-wiki/SKILL.md`](skills/dota2-wiki/SKILL.md) — progressive 3-layer Dota 2 Wiki mechanics, formulas, `interact` matrices, and patch/evidence guardrails.

- **Claude Code**: copy either or both folders into your skills directory —
  `cp -r packages/cli/skills/dota2ai-coach packages/cli/skills/dota2-wiki ~/.claude/skills/` (all projects) or `.claude/skills/` (one project).
- **Codex / other agents**: point `AGENTS.md` (or the agent's instructions) at the skill files, or paste their bodies; the agent needs a shell in this checkout.
- **MCP clients**: see [the MCP guide](../mcp/README.md).
- **DeepSeek Harness (DSH)**: see [the DSH plugin guide](../dsh/README.md).

## Replay questions (`trace`)

The coach commands above read match/API data. `trace` reads a parsed replay directly: where every hero stood each second, every cooldown, every cast. It is completely offline and always prints JSON.

```bash
# 1. Parse a local .dem file into a trace (or see docs/AGENT_PIPELINE.md):
dota2ai prepare <matchId> --dem /path/to/<matchId>.dem --out . --extract /path/to/dota-extract
# Or compact an existing extract directory directly:
node scripts/build-trace.mjs <extractDir> match.trace.json.gz --match <matchId>

# 2. Ask it things:
dota2ai trace                                              # the tools and their arguments
dota2ai trace match_overview   --trace match.trace.json.gz
dota2ai trace death_context    --trace match.trace.json.gz --hero beastmaster --index 9
dota2ai trace ability_audit    --trace match.trace.json.gz --hero beastmaster --ability primal_roar
dota2ai trace immunity_windows --trace match.trace.json.gz --hero phantom_assassin \
                               --watch-hero beastmaster --watch-ability primal_roar
dota2ai trace fight_timeline   --trace match.trace.json.gz --from 30:05 --to 31:00
```

- `match_overview`: line-ups, every fight and who lost fewer heroes, buildings.
- `tempo_report` (`--hero`): the game in stretches of ten minutes from that hero's side — buildings each side took, hero deaths, each fight with whether a building followed within two minutes and whether the hero was there, where the hero spent their living time, and building damage.
- `death_context`: the seconds before each death — who was near, what was ready, who dealt the damage, which disables landed. An ability off cooldown the hero had no mana for is not listed as ready.
- `ability_audit`: every cast of one ability — target, spell immunity, enemies damaged in the next 15s, deaths after — and deaths with it ready and not cast.
- `immunity_windows`: every Black King Bar, and what a watched ability was doing when it opened.
- `fight_timeline`: up to 180 seconds, event by event.

The tools report facts with their game time and combat-log row; they do not judge. What a replay does not hold (fog of war, creeps, Roshan) is listed under `gaps`, never guessed.

## Exit codes & boundaries

| Exit | Meaning |
| --- | --- |
| 0 | Success |
| 2 | Invalid input (bad match ID, unknown hero/option/type/scope, out-of-range limit/offset) |
| 3 | Not found / no data yet (missing match, replay trace, or wiki entry) |
| 4 | Upstream / network / sync failure |

Preserve `data_gaps` and wiki `gaps` (`wiki_patch` vs match patch, `upstream_empty`). Never invent numbers, timings, items, hero/ability facts, or private-match access.

## Verification

From the repo root:

```sh
npx vitest run packages/cli
node packages/cli/scripts/verify-packed.js
```

`verify-packed.js` packs `packages/cli` into a temp tarball, verifies bundled review-engine, wiki snapshot, `en-abilities.json`, and both skills (`dota2ai-coach`, `dota2-wiki`), and executes `help` + offline `wiki search` from the unpacked tarball with zero keys or network access.
