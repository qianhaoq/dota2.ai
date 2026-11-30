<div align="center">

<a href="https://dota2.ai/r/9100904020?hero=beastmaster">
  <img src="docs/assets/hero-banner.svg" alt="dota2.ai — Watches your .dem replay. Proves every single word." width="100%">
</a>

<br>

[![CI](https://github.com/qianhaoq/dota2.ai/actions/workflows/ci.yml/badge.svg)](https://github.com/qianhaoq/dota2.ai/actions/workflows/ci.yml)
[![Dota 2 Patch 7.42](https://img.shields.io/badge/Dota%202-7.42-c23c2a.svg)](https://www.dota2.com/patches/7.42)
[![DeepSeek Harness Plugin](https://img.shields.io/npm/v/%40qianhaoq%2Fdsh-dota2ai?label=DeepSeek%20Harness%20Plugin&color=4d6bfe)](https://www.npmjs.com/package/@qianhaoq/dsh-dota2ai)
[![License: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/License-PolyForm%20Noncommercial-d6b46a.svg)](LICENSE)

[**Live Demo (`#9100904020`)**](#one-real-match-end-to-end) · [**How It Works**](#how-it-works) · [**DeepSeek Harness (Recommended)**](#recommended-deepseek-harness-desktop) · [**MCP & CLI**](#use-dota2ai-everywhere) · [**Run Locally**](#run-locally--contribute) · [**简体中文**](README.zh-CN.md)

</div>

---

Most Dota 2 tools stop at end-of-game KDA. **dota2.ai downloads and parses your actual `.dem` replay**, investigates your deaths, fights, spell casts, item timings, and objectives through **23 progressive lookup tools**, and **fact-checks every single clock time, number, and reference in code** before showing a word to you.

---

## One Real Match, End to End

Everything below comes straight from a single real match in this repository — **[Match `#9100904020` (Beastmaster · Patch 7.42 · 42:31)](https://dota2.ai/r/9100904020?hero=beastmaster)** — with every timestamp and figure computed directly from its parsed `.dem` trace.

### 1. What a KDA scoreboard hides

On paper, Beastmaster did his job: **16/16 teamfights attended**, a **+3,565 gold lead at 25:00**, a clutch BKB-piercing Primal Roar on Phantom Assassin at **27:27** (stunned **3.4s** → kill at **27:38**), and a clean **1-for-3 fight at 33:23** without dying. Yet Dire lost at **42:31**.

### 2. What the replay tools actually saw

Instead of guessing from box-score stats, the coach queries the parsed trace. Here is the exact record returned by `immunity_windows` for the game's turning fight (`30:26–30:48`):

```json
{
  "ref": "immune:phantom_assassin:3:beastmaster-primal_roar",
  "hero": "phantom_assassin",
  "modifier": "black_king_bar_immune",
  "clock": "30:34",
  "seconds": 7,
  "watched": {
    "state": "on_cooldown",
    "cooldown_left": 66,
    "last_cast": { "clock": "30:25", "target": "necrolyte", "seconds_before": 9.1 },
    "distance": 914
  }
}
```

One record explains the swing:
- **At `30:34`**, Phantom Assassin popped a **7-second Black King Bar** just **914 units** away and dealt **8,524 hero damage** — while Dire's only BKB-piercing stun had **66 seconds left on cooldown**, because it had gone onto **Necrophos 9.1 seconds earlier (`30:25`)**.
- **At `36:05`** (`death:beastmaster:9`), Beastmaster died from **2,915 HP** with Primal Roar ready and unused (3 deaths total with Roar available; only **4 of 10** Roars hit PA).
- **From `19:00–29:00`** (`window:beastmaster:2`), Dire led by up to **+3,565 gold** but converted only **1 of 6** won fights (`22:57`) into a building within 120 seconds, and Beastmaster finished the game without Blink Dagger or Black King Bar.

### 3. What reaches your screen

<a href="https://dota2.ai/r/9100904020?hero=beastmaster">
  <img src="docs/assets/review-verdict.png" alt="Real dota2.ai review for Match 9100904020 Beastmaster: lead verdict, next-game focus rule, clickable replay moments, and replay-backed coach chat" width="100%">
</a>

<table>
  <tr>
    <td width="46%" valign="top">
      <a href="https://dota2.ai/r/9100904020?hero=beastmaster">
        <img src="docs/assets/review-replay.png" alt="10-hero 2D minimap moment replay at 27:27 with movement trails, cast log, and clock scrubber" width="100%">
      </a>
      <p align="center"><sub><b>10-Hero 2D Moment Replay</b> — second-by-second positions, cast log, playback speed &amp; 1-click Dota 2 client jump (<code>dota_spectator_go_to_time</code>).</sub></p>
    </td>
    <td width="54%" valign="top">
      <a href="https://dota2.ai/r/9100904020?hero=beastmaster">
        <img src="docs/assets/review-finding.png" alt="Trace-recomputed replay evidence card comparing Beastmaster items against patch 7.42 pro builds with next-game action rule" width="100%">
      </a>
      <p align="center"><sub><b>Trace-Recomputed Evidence Cards</b> — every card is rebuilt directly from the trace (never trusted from LLM prose), with patch-matched 7.42 pro item context and a concrete next-game rule.</sub></p>
    </td>
  </tr>
</table>

### 4. Close the loop across matches — My Dota Cockpit

Pin the lesson as your **Next-Game Focus Card** (*"When PA shows or opens BKB → Hold Primal Roar for her BKB window"*). Bind up to **5 Steam accounts** (main + party alts) to turn `/` into your personal coaching cockpit: latest unreviewed game, one-click **Focus Check** on your next replay, cross-match habits snapshot, and Practice Log.

<img src="docs/assets/cockpit.png" alt="My Dota Cockpit: multi-account switcher, latest game review CTA, pinned Focus Card with next-game check, recent habits snapshot, Practice Log, and filterable recent matches" width="100%">

> [!TIP]
> **Try this exact Demo locally in 10 seconds — zero API keys, zero network:**
> ```bash
> git clone https://github.com/qianhaoq/dota2.ai.git && cd dota2.ai
> npm ci && npm run build && npm run preview:mock
> # Open http://localhost:4180/r/9100904020?hero=beastmaster
> ```
> Or inspect it live right now at **[dota2.ai/r/9100904020?hero=beastmaster](https://dota2.ai/r/9100904020?hero=beastmaster)**.

---

## How It Works

<img src="docs/assets/architecture.svg" alt="dota2.ai architecture: Valve/Perfect World .dem replay distilled into a ~250 KB trace, investigated by 23 progressive lookup tools, gated by deterministic verifyReview code checks, and rendered as trace-recomputed evidence and a cross-match Focus Loop" width="100%">

### Four engineering invariants that keep the coach honest

| Invariant | How it is enforced in code |
| --- | --- |
| **Tools give facts; the model judges** | No hard-coded rule picks "the main reason" or "whose fault". The agent receives a factual `match_brief` and calls **23 lookup tools** (parallel batches, up to 28 steps / 60 calls) with compact decision briefs (`<= 24 KB` per tool, CI-gated in `agentToolBudget.test.ts`) and full record drill-down via `replay_query`. |
| **Zero unverified claims** | `verifyReview` (`lib/agent/review/verify.js`) checks every timestamp, number, item share, and `ref` against tool outputs from *that exact run*. Unsupported claims get **1 in-place repair round**, then get **dropped**. DeepSeek DSML tool-call markup is intercepted and never leaks into prose. |
| **Unknown is never `false`** | Missing fields stay `null` with an explicit `gaps` entry — never coerced to `0`, `false`, or `"none"`. Every spell effect, item cost, and cooldown matches the exact patch the game was played on. |
| **Evidence is recomputed from the trace** | Expandable evidence cards and 2D minimap replays are computed directly from the trace (`lib/agent/evidence.js`), never copied from model output. Vision/fog-of-war claims (`sightClaims`) are rejected automatically. |

<details>
<summary><b>Browse all 23 lookup tools</b></summary>

| Domain | Tools |
| --- | --- |
| Whole game & macro | `match_overview`, `key_moments`, `decision_points`, `economy_and_tempo`, `siege_report`, `roshan_report`, `macro_report` |
| Fights, deaths & wards | `fight_report`, `fight_timeline`, `game_state`, `death_context`, `save_report`, `ward_report` |
| Abilities & items | `ability_audit`, `skill_build`, `immunity_windows`, `item_analysis`, `power_spikes` |
| Draft & laning | `draft_and_timing`, `lane_report` |
| Full record drill-down | `replay_query` |
| Patch & reference data | `reference_lookup` |
| Web (reading only, never cited) | `web_search` |

</details>

### Honest boundaries (what it cannot see)

- **Vision / Fog of War** — Ward placements are known; who could see whom is not. The coach states distances, never sight.
- **Creep-Wave Equilibrium** — Last hits and gold sources are known; exact creep-wave position is not yet extracted (`#360`).
- **Expired Replays** — Valve retains replays for roughly two weeks; older `.dem` files cannot be downloaded.
- **Coaching Priority** — Code verifies facts, not judgment. If a factually accurate finding missed what really decided your game, share it in [#164](https://github.com/qianhaoq/dota2.ai/issues/164).

---

## Use dota2.ai Everywhere

One pure review engine powers four surfaces — with **English, Chinese, and Russian** UI support:

| Surface | Best for | Setup | API Key | Limits |
| --- | --- | --- | --- | --- |
| **[DeepSeek Harness Desktop](#recommended-deepseek-harness-desktop)** *(Recommended)* | Regular reviews & full native UI | Download app + paste 1 sentence | Your own (in DSH) | **None** — local & unlimited |
| **[Web (`dota2.ai`)](https://dota2.ai)** | Instant browser try & sharing | Paste match ID or friend code | None | Shared daily site cap |
| **[MCP Server](#mcp-claude-code-codex-gemini-cli-cursor-vs-code)** | Coding & AI assistants | 1 command or 1-click link | None | Same hosted daily cap |
| **[CLI & HTTP API](#cli--http-api)** | Scripts, pipelines & custom agents | Local checkout / `curl` | None | Per-caller rate limit |

> **How long does a review take?** Typically **~2 minutes** (~45–60s to parse the replay, ~60–90s to investigate and write the review). Slow replay mirrors (primary region capped at 7 minutes with automatic regional fallback inside a 14-minute parse budget) or complex 60-minute matches using the expanded investigation budget can take a few minutes longer.

### Recommended: DeepSeek Harness Desktop

Run the complete `dota2.ai` review workspace natively inside the **[DeepSeek Harness](https://www.deepseek.com/harness/)** desktop app (macOS / Windows) using your own DeepSeek API key — **no terminal, no Node.js setup, no queue, and all traces/reviews stay private on your machine**.

1. **Install [DeepSeek Harness](https://www.deepseek.com/harness/)** and sign in or add your **DeepSeek API Key**.
2. **Paste this one message** into any chat (auto-installs `@qianhaoq/dsh-dota2ai` from npm / npmmirror):
   ```text
   Install the dota2.ai Dota 2 replay coach plugin @qianhaoq/dsh-dota2ai into my active desktop profile, then tell me how to open dota2.ai in the left sidebar.
   ```
3. **Click `dota2.ai` in the left sidebar** to open the full match review & cockpit page — or ask directly in chat: *"Review my Dota 2 match 9100904020 — I played Beastmaster."*

<details>
<summary><b>Linux / terminal setup (<code>dsh web</code>) &amp; the 5 local DSH session tools</b></summary>

Requires Node 24.9+ and DSH `0.2.x` (`>= 0.2.1-rc.3`):

```sh
npm install -g pnpm @deepseek-ai/dsh@0.2.2-rc.5
dsh plugin --profile web add @qianhaoq/dsh-dota2ai
DEEPSEEK_API_KEY=sk-... dsh web
```

Shared local `$DSH_HOME/dota2ai` cache with 5 session tools ([`packages/dsh`](packages/dsh/README.md)):

| Tool | What it does |
| --- | --- |
| `dota2ai_replay_review` | Full fact-checked replay review on your DSH model (auto-polls `parsing` / `reviewing`) |
| `dota2ai_recent_matches` | Recent public matches by Steam friend code, SteamID64, or profile link |
| `dota2ai_match_scoreboard` | Factual 10-player scoreboard, items, gold curve, and `data_gaps` |
| `dota2ai_replay_ask` | Follow-up Q&A backed by the parsed replay trace |
| `dota2ai_hero_matchup` | Hero-vs-hero matchup stats from pro games and rank brackets |

</details>

### MCP (Claude Code, Codex, Gemini CLI, Cursor, VS Code)

| Client | Run once |
| --- | --- |
| **Claude Code** | `claude mcp add --transport http dota2ai https://dota2.ai/mcp` |
| **Codex** | `codex mcp add dota2ai --url https://dota2.ai/mcp` |
| **Gemini CLI** | `gemini mcp add --transport http dota2ai https://dota2.ai/mcp` |
| **VS Code** | `code --add-mcp '{"name":"dota2ai","type":"http","url":"https://dota2.ai/mcp"}'` |
| **Cursor** | [One-click install in Cursor](https://cursor.com/en/install-mcp?name=dota2ai&config=eyJ1cmwiOiJodHRwczovL2RvdGEyLmFpL21jcCJ9) |
| **Streamable HTTP** | `https://dota2.ai/mcp` (docs: [`packages/mcp`](packages/mcp/README.md)) |

No MCP client? Point any web-capable agent at [`https://dota2.ai/llms.txt`](https://dota2.ai/llms.txt).

### CLI & HTTP API

```bash
node packages/cli/bin/dota2ai.js recent <friend-code-or-profile-url>
node packages/cli/bin/dota2ai.js scoreboard 9091400302 --hero tidehunter
node packages/cli/bin/dota2ai.js matchup tidehunter ursa --rank legend
```

Every CLI command supports `--lang en|zh` and `--json` ([`packages/cli`](packages/cli/README.md)). Public HTTP API (`GET /api/agent/<match>`, `GET /api/agent/<match>/scoreboard`, `GET /api/agent/players/<accountId>/profile`): see [`llms.txt`](https://dota2.ai/llms.txt).

---

## Run Locally & Contribute

Requires **Node 20.10+**.

```bash
npm ci
npm run build && npm run preview:mock    # Offline demo on http://localhost:4180 (zero API keys)

cp .env.example .env                     # Export into your shell; server.js does not load .env itself
npm run start:dev                        # Vite on :5173 + Express on :8080
```

```text
lib/agent/                        Review agent: loop, 23 tools, verifyReview, evidence, scoreboard, chat
packages/review-engine/src/trace  Pure columnar replay trace builder & query primitives
lib/data/reference/               Patch-matched 7.42 spells, items, matchups & pro snapshots
src/agent/, src/coach/, src/user/ Match review page, My Dota Cockpit, multi-account local store
packages/dsh/, packages/mcp/      DeepSeek Harness native plugin & Streamable HTTP MCP server
packages/cli/                     Offline/online CLI & trace query tool
server.js                         Express host
```

Pre-PR gate: `npx tsc --noEmit && node --check server.js && npm run build && npm test`. Deep-dive docs: [`docs/AGENT_PIPELINE.md`](docs/AGENT_PIPELINE.md), [`docs/GAME_UNDERSTANDING.md`](docs/GAME_UNDERSTANDING.md), [`CONTRIBUTING.md`](CONTRIBUTING.md), [`AGENTS.md`](AGENTS.md).

<details>
<summary><b>Environment variables</b></summary>

| Variable | Enables |
| --- | --- |
| `DEEPSEEK_API_KEY` | Review agent and follow-up coach chat |
| `STEAM_WEB_API_KEY` | Steam profile fallback (`GetPlayerSummaries`) and Vanity URL resolution |
| `DOTA_EXTRACT_BIN`, `AGENT_TRACE_DIR`, `AGENT_REVIEW_DIR` | Local `.dem` replay parsing and disk cache |
| `AGENT_BUCKET`, `TRACE_WORKER_URL`, `TRACE_WORKER_FALLBACK_URL`, `TRACE_WORKER_PREFER_FALLBACK_CN` | Remote parse worker with regional/CN fallback and GCS storage |
| `OPENDOTA_API_KEY`, `STRATZ_API_TOKEN` | Higher API rate limits and secondary match/bracket source |

</details>

<details>
<summary><b>Tiered offline evaluation, feedback flywheel &amp; calibration scripts</b></summary>

| Tier / Purpose | Command |
| --- | --- |
| **Free trace fact check** (no LLM) | `node scripts/eval-facts.mjs --traces <dir> [--rubrics evals/reviews] [--lang zh]` |
| **Cheap targeted item probe** | `node scripts/probe-chat.mjs <traces dir> --lang zh --players <match>.<hero>,… --kinds answer_to_top_killer --repeat 10` |
| **Full review eval &amp; shared baseline** | `node scripts/eval-run.mjs --traces <dir> --out <dir> [--games <match>.<hero>,…] [--runs N] [--concurrency 4]` · `scripts/eval-baseline.mjs pull\|push` |
| **Offline rubric scoring &amp; optional judge** | `node scripts/eval-review.mjs <reviews dir> [--rubrics evals/reviews] [--baseline base.json] [--judge --budget 2 --floor 50]` |
| **Feedback audit &amp; rubric flywheel** | `node scripts/feedback-report.mjs <feedback dir> [--markdown]` · `node scripts/feedback-to-rubric.mjs <feedback dir> [--out evals/reviews]` |
| **Corpus replay collection** (zero LLM) | `node scripts/corpus-collect.mjs --out <dir> [--source mixed\|pro\|public] [--max 30] [--days 14] [--min-rank 60] [--patch <name>] [--reserve 400] [--extract <bin>] [--gcs gs://...] [--dry-run] [--json]` |
| **Corpus benchmarks &amp; role calibration** | `node scripts/corpus-benchmarks.mjs <traces dir> [--matches <dir>] [--out <file>] [--out-dir <dir>] [--manifest <file>] [--min-sample 30] [--bracket all\|under_40\|from_40_to_59\|from_60] [--patch <name>] [--coverage] [--json]` · `node scripts/calibrate.mjs --by-bracket` · `node scripts/calibrate-role.mjs <traces> <matches>` |
| **Win-probability model &amp; XP audit** | `node scripts/wp-train.mjs --data <dir> [--schema v1\|v2 --baseline-brier <n>]` · `node scripts/wp-audit-levels.mjs <traces> <matches>` |

</details>

---

## License

[PolyForm Noncommercial 1.0.0](LICENSE) — free for personal review, study, research, and your own non-commercial tools and agents (preserve the license and its `Required Notice` line with any copy). Commercial hosting, subscriptions, ads, API resale, or use in paid coaching, boosting, betting, or analytics products requires a commercial license — please contact the owner via GitHub.

<sub>A fan project, not affiliated with or endorsed by Valve Corporation. Dota, Dota 2, and Steam are trademarks of Valve Corporation. Match data from public OpenDota and STRATZ endpoints and Valve replays; rank-bracket statistics from [STRATZ](https://stratz.com).</sub>
