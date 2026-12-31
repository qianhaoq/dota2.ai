<div align="center">

<a href="https://dota2.ai/r/9100904020?hero=beastmaster">
  <img src="docs/assets/hero-banner.svg" alt="dota2.ai — Watches your .dem replay. Proves every single word." width="100%">
</a>

<br>

[![CI](https://github.com/qianhaoq/dota2.ai/actions/workflows/ci.yml/badge.svg)](https://github.com/qianhaoq/dota2.ai/actions/workflows/ci.yml)
[![Dota 2 Patch 7.42 / 7.42a](https://img.shields.io/badge/Dota%202-7.42%20%2F%207.42a-c23c2a.svg)](https://www.dota2.com/patches/7.42)
[![DeepSeek Harness Plugin](https://img.shields.io/npm/v/%40qianhaoq%2Fdsh-dota2ai?label=DeepSeek%20Harness%20Plugin&color=4d6bfe)](https://www.npmjs.com/package/@qianhaoq/dsh-dota2ai)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-d6b46a.svg)](LICENSE)

[**What It Does**](#what-dota2ai-shows-you) · [**Real Match Demo (`#9100904020`)**](#one-real-match-from-dem-to-verdict) · [**4 Ways to Use**](#four-ways-to-use-dota2ai) · [**How It Works**](#how-it-works--engineering-invariants) · [**Self-Host & Dev**](#self-hosting--development) · [**Feedback & Contact**](#open-source-feedback--contact) · [**简体中文**](README.zh-CN.md) · [**Русский**](README.ru.md) · [**Español**](README.es.md)

</div>

---

**dota2.ai** is a Dota 2 replay coach (`v177`). Ask “Could I have roared PA in that last fight?” or just paste a match ID. The coach can use **23 lookup tools** to check both drafts, lanes, economy, items, spell timings and fights, then choose the decisions worth watching.

Paste just the match ID to open the replay. With a linked account, the coach starts on your hero. Otherwise the camera label shows whose game you’re reviewing. Pick any of the ten heroes in the lineup to follow that hero’s recorded ultimates, kills and deaths. The coach can put a decisive fight before the laning stage and point out two heroes to compare. For a single play, compare logged items and spells with sampled disables. These records cannot tell you which buttons someone tried to press.

**Have a Steam recording?** Enter the match ID in the [local DSH panel](packages/dsh/README.md#steam-game-recording). The coach picks plays from the replay. Start the guided playback to pause at each decision on your screen recording. Gaps play on the tactical map. Your video stays on this device, outside the model and shared links. Press Escape or scrub the timeline to take over.

[Why did PA jump Sky first?](https://dota2.ai/r/9100904020?hero=beastmaster&t=1832.9&film=phantom_assassin&lang=en) Switch between Beastmaster and PA on the same clock. This example has six individually annotated plays and eleven silent client recordings. The other matches show real footage when approved recordings are available. The map and 3D views use replay data. Switching cameras is free and does not establish who saw whom.

If the free coach is paused, you can still watch your replay. A featured lesson opens on its recorded decision. For other games, pick a fight to watch from first contact through the last death in that sequence. Deaths grouped by time may have happened in different lanes. You can still jump to a single spell.

In the [Beastmaster game](https://dota2.ai/r/9100904020?hero=beastmaster&lang=en&t=1832.9&film=phantom_assassin), choose any hero under **How each hero plays this game**. Select a decision to pause on its exact event in that hero’s recorded clip or on the map. Looking at another role does not start a new review. The lesson credits its editor. Other games show roles and matchups when the coach provides them.

The opening puts the game plan and your most consequential choices next to the replay. Read the key decisions in match order below the timeline. Share a moment to open the same play, even when two heroes cast on the same tenth of a second. To check a play, the coach can compare the cooldown when you went in with the one at the first death, see who was close enough to follow, and check what you took afterward.

Open a tower loss or the first death in a fight to jump to the exact event when the log identifies it. Compare who was nearby when the tower fell and when the fight began. Select a hero on the map to see how far they were from you at the recorded second. Tower records show the same distances. Check the initiator, kills, BKB uses and item targets separately. A TP command alone cannot confirm an arrival.

Fight records separate the first recorded attack, the positions used to check who joined, and the first death. Those can fall in different minutes. The gold difference shows the sample minute and which side was ahead from your perspective. When you select an ultimate aimed at an enemy, you can step through that hero’s recent casts and item uses. A cast alone does not confirm a hit.

Had charges left when you died? The coach can check whether the item was still on cooldown and compare the mana recorded after your last spell with the cost of another cast.

## Watch a match with the coach

[Watch the illustrated Beastmaster lesson in Chinese](https://dota2.ai/ink-replay.html). Eight exchanges from match 9100904020 show when to commit Roar and when to disengage. The edited lesson opens without an AI request. For your own replay, the opening pairs the coach’s feedback with cited plays. Follow available gold, experience and kill or death data, compare two heroes a second apart, or open a portrait in the hero gallery.

1. Press `/` on the [home page](https://dota2.ai/?lang=en) and enter `9100904020 I played Beastmaster, why back off after the tower?` OpenDota, Dotabuff and STRATZ links work too. When a question needs your perspective, pick a seat if you haven’t named your hero. Mentioning PA as a target won't select her.
2. Start with a question or use the coach’s opening. Select **Watch the play** to rewind. **Replay log** opens the records behind the call. On a measured, unambiguous stun, compare damage fully inside it with the first hits recorded afterwards. Damage in a second that crosses a boundary stays separate. Click a clock to check it on the map. When the coach calls out the fall of a tower, the replay can start there even if the push began earlier. Click the first death to see who went down.
3. The tactical map and 3D reconstruction share one clock. Positions are sampled once a second. Casts and effects follow the combat log. This is an observer view. It cannot tell what you saw. The site can cut a client clip on demand only when an approved, de-identified recording is aligned to this match. Select a cast in 3D to frame the caster and target. Pick a hero to follow them or try an [authorized local GLB](docs/REPLAY_DESK.md#local-models) in this tab.
4. Open **Match notes and evidence** for the draft, gold graph, fights and scoreboard. Shared links keep the match, hero, language, clock and selected log entry. Your question stays out of the link. Each visit starts a new conversation. Pinned cues and recent reviews stay on your device. When the coach points to the largest gold lead in a stretch, playback can open at that minute if the replay confirms the time and amount. The evidence link still takes you to the start of the stretch.

**Waiting for match details?** A link with a hero can open a previously parsed replay first. If you move the clock or switch to 3D, you keep your view when the review arrives. If the replay is busy, **Retry replay** keeps the shared moment and uses no AI credits. The countdown only enables the button.

**Out of free reviews?** Select an ultimate, death, kill, building or Roshan in a loaded replay to watch the five seconds on either side. Questions have a separate allowance. If it runs out, play the moment from your question or jump to a nearby event. A cast can show a separately recorded state, such as a stun or debuff immunity, at the same instant. A cast alone cannot confirm a hit. Retrying keeps the original time and hero. Retry times are local. Nothing resubmits automatically.

Open a shared action and select **Watch the play** to start up to five seconds earlier, even without a review. Switch languages and the replay pauses at the same spot if the action is still available.

If the replay has expired, you can opt into a review based on parsed OpenDota records. A final scoreboard alone cannot establish your route, casting window or when you should have left a lane.

### Start with a player

Use **Friend code** to open public match history. Ask “Do I tend to go in too early?” and the coach can select relevant standard games for this request. It can try to retrieve up to two missing replays per question and report gaps. Looking someone up does not link their account.

### PvE reviews

Paste a Midway of Madness match ID or open [PvE review](https://dota2.ai/pve?lang=en&tab=review). Choose a boss or death to ask about. When recorded, you can inspect equipment, sockets, sources of direct damage and defensive items. The two-fight comparison uses your own direct damage to each boss. A kill credit alone cannot identify the killing spell. Unconfirmed encounter data is marked “values being rechecked”.

[Patch](https://dota2.ai/patch?lang=en) covers hero and item changes. [Community](https://dota2.ai/community?lang=en) hosts discussions. The More menu links to the developer guide and site stats. The UI supports English, Chinese, Russian and Spanish in light and dark themes.

## When does Roar actually set up a kill?

The repository includes [Beastmaster in match 9100904020](https://dota2.ai/r/9100904020?hero=beastmaster&lang=en). Try pausing just before the cast.

- **25:06** Their top tier two has fallen. Sven is bottom and Skywrath just used his ult. Beastmaster could call “Take the tower and leave. I'll hold Roar to cover Undying.” Covering the retreat and staying for the trade are separate calls.
- **27:21** Sven starts his TP. At **27:27** Roar catches PA through BKB, but she jumps Sky before Sven blinks in. For a kill, that Roar was early. Sven could call “Wait for my Blink” when starting the TP, while Sky still has Atos.
- **33:27** Beastmaster roars Axe, Sky follows with Mystic Flare and Axe dies. This time the damage is there. Saving every Roar for PA would cost a chance to kill Axe.
- **41:55** Compare PA's jump and the bash. One position sample a second cannot establish the exact frame Beastmaster could have cast.

The local walkthrough uses scripted replies, real lookup tools and verification. It needs no model key.

~~~sh
npm ci
npm run build
npm run preview:coach
~~~

Open [local home](http://127.0.0.1:4180/?lang=en) and enter `9100904020 I played Beastmaster`. Watch [Night Stalker and Slark at 15:40](http://127.0.0.1:4180/r/9080127650?hero=night_stalker&lang=en&t=940). For PvE try `9142103400 I played Sniper`. See [replay playback and client clips](docs/REPLAY_DESK.md) and [evaluation](evals/coach/README.md).

---

## How It Works & Engineering Invariants

<img src="docs/assets/architecture.svg" alt="dota2.ai architecture: Valve/Perfect World .dem replay distilled into a ~250 KB trace, investigated by 23 lookup tools, gated by deterministic verifyReview code checks, and rendered as trace-recomputed evidence" width="100%">

1. **Replay Trace (`packages/review-engine/src/trace`)**: Source 2 `.dem` replays from Valve or Perfect World are extracted into a compact columnar trace (1 Hz hero positions, casts, combat log, deaths, fights, objectives, wards, item timings, plus optional Trace v5/v6 signals: neutral artifact/enchantment slots `16`/`17`, unconditional 7.40–7.42a Break/Anti-Heal/Defensive modifiers, causal smoke break telemetry, Tormentor damage & Shard attribution, TP channel interrupts, and verified `exposed_to_enemy` strictly when `extractor.visibility_verified === true`) and always read through `linkHeroNames`.
2. **23 Fact & Mechanics Lookup Tools (`lib/agent`)**: Tools return facts, patch-verified mechanics references, and explicit `gaps` — the AI model decides what mattered most (no hardcoded blame or fixed item rules). Whole-game orientation (`result`, `duration`, `lineups`, `top_fights`, `turning_fight`, `lanes_lost_indicator`, `buildings_lost`, `falling_stretch`) is pre-injected via `match_brief` on turn 1. Cross-patch filtering (`v137`) filters Mechanics KB entries per hero ability & item snapshot so older-patch matches (e.g. `7.41f`) keep valid Dota 2 counter mechanics with zero newer-patch ability hallucinations.
3. **Code-Enforced Verification (`lib/agent/review/verify.js`)**: Every timestamp, stat, item share, and `ref` is verified against that run's actual tool outputs. Unsupported sentences get 1 repair round, then are dropped. **Unknown is never `false`** (missing data stays `null` + `gaps`), **fog-of-war / vision claims are rejected**, and **all evidence cards & 2D replays are recomputed from the trace** (`lib/agent/evidence.js`), never trusted from LLM prose.
4. **Compiled Dota 2 Mechanics KB & Golden Rubric Eval**: Curated ability/item active mechanics compile into zero-CJK JSON (`node scripts/kb-compile.mjs --check`), tool fact coverage is checked offline against the rubrics whose source recordings are available (`node scripts/eval-facts.mjs --traces <dir>`), and multi-match coaching quality is evaluated against golden rubrics (`scripts/eval-run.mjs`, `scripts/eval-review.mjs`, `scripts/probe-chat.mjs`). `scripts/eval-run.mjs` supports `--compact-repair` (also toggleable via `AGENT_COMPACT_REPAIR=1`, default off) to A/B-test compact repair-round contexts against the full-history default, and `--structured-slots` (also toggleable via `AGENT_STRUCTURED_SLOTS=1`, default off) to pilot deterministic server-side slot rendering for evidence and card headlines; `scripts/eval-review.mjs` supports fail-closed semantic judge gates (`--judge-min-hit-rate <0..1>`, `--judge-min-clarity <1..5>`, `--judge-min-insight <1..5>`, `--judge-min-depth <1..5>`, `--judge-max-must-not <n>`; missing/unjudged metrics fail closed), `scripts/probe-chat.mjs` supports `--budget <amount>` and `--min-pass-rate <0..1>`, and `scripts/feedback-flywheel.mjs` consolidates reader feedback + live `wrong:fact` review flags into `status: "draft"` rubrics and triage reports (`--reviews <dir>`, `--min-votes <n>`, `--min-fact-votes <n>`, `--include-internal` — internal feedback is excluded by default — `--overwrite-drafts`, `--dry-run`, `--report-md <file>`, `--report-json <file>`, `--json`; never overwrites `status: "approved"` rubrics).

<details>
<summary><b>Browse all 23 lookup tools</b></summary>

| Domain | Tools |
| --- | --- |
| Whole game & macro | `decision_points`, `economy_and_tempo`, `siege_report`, `roshan_report`, `macro_report` |
| Fights, deaths & wards | `fight_report`, `fight_timeline`, `game_state`, `death_context`, `save_report`, `ward_report` |
| Abilities & items | `ability_audit`, `skill_build`, `immunity_windows`, `item_analysis`, `power_spikes` |
| Draft & laning | `draft_and_timing`, `lane_report` |
| Event log, pairwise distance and income by source | `replay_query` |
| Patch data, mechanics KB/wiki & baselines | `match_patch_data`, `mechanics_lookup`, `match_baselines` |
| Web (reading only, never cited) | `web_search` |

</details>

> **How long does a review take?** A single-match review takes **~2–3 minutes** on DeepSeek 4.1 Flash (~45–60s to parse the replay, ~60–90s to investigate and write). You can also run unlimited reviews on your own model inside **DeepSeek Harness (DSH)** (recommended) or via browser-local Web BYOK (**DeepSeek, OpenRouter, SiliconFlow, Zhipu GLM, Moonshot Kimi, Alibaba Qwen**). When a verified current-version review already exists in another language, switching languages takes a translation + strict re-verification fast path.

5. **Player review** (`lib/agent/playerReview`). A public standard PvP dossier covers up to 30 recent games. The coach can inspect cached traces, ask for a relevant missing replay and check the result during the same request. Position groups stay separate. Web questions start fresh.
   - `inspect_match_replay` reads the available match data. With `fetch_if_missing: true`, the coach may try to prepare at most two distinct candidate matches per turn.
   - `hero_playbook_reference` — STRATZ hero×position item timings (including 629 STRATZ `item_median_refs` cohorts) & game-length win curve, pro mid-game builds & matchup counter-item lifts, current-patch hero changes, corpus benchmarks, compiled Mechanics KB / DOTA2 Wiki ability interactions (BKB pierce, Break, Linken's, dispel, root/stun cast rules), Scepter/Shard upgrades, and counter profiles.
   - `mechanics_lookup` — direct queries over the compiled Dota 2 Mechanics KB (`source: "kb"`) and DOTA2 Wiki (`source: "wiki"`), including `match_id`-scoped 10-hero matchup interactions.
   - `submit_player_review` — structured submission for `verdict`, `root_causes`, stage-by-stage `win_playbook`, `working_strengths`, `priority_matches`, and `blind_spots`.
   - The dossier GET does not start a parse. Active coaching streams progress via SSE. When fewer than three replays are cached, the service may also look up four match details within a 2.5 s budget. Each requested parse can add up to 60 s of waiting. The answer identifies `replay`, `match_detail` or `summary_only` and remaining gaps.
6. **Live Patch Advisor (`lib/patch`, `POST /api/patch/chat`)**: Answers current-patch questions strictly from Valve's live release notes, STRATZ before/after hero meta deltas & mid-game item purchase/win-rate stats, committed Valve game-file release snapshots, and the compiled Mechanics KB / DOTA2 Wiki via **8 advisor tools** (`patch_overview`, `hero_patch`, `meta_movers`, `item_patch`, `patch_diff` for exact cross-release ability & item numeric diffs, `general_changes`, `search_notes`, and KB-first + Wiki `mechanics_lookup`, superseding `wiki_lookup`).
7. **Agentic Party Match Recap (`lib/agent/teamAudit.js`, `POST /api/agent/:matchId/team-audit/stream`, `dota2.ai/team-audit@1` v4)**: Compiles a 5-hero 3-phase dossier (`laning` / `midgame` / `late_fights`), streams live SSE drill-down steps (up to 4 optional tool lookups + stateless `X-DeepSeek-Api-Key` BYOK support), and enforces strict replay fact/ref/no-vision/tone checks:
   - **Replay mode** (parsed `.dem` trace): `inspect_fight` (`timeline:<from>-<to>`), `inspect_death` (`death:<hero>:<n>`), `inspect_state` (`state:<hero>:<t>` — 1 Hz hero positions & HP/mana, no vision/fog), `mechanics_lookup`, and `submit_team_audit`.
   - **OpenDota parsed degraded mode** (`source_mode: "opendota_parsed_only"`, when Valve `.dem` expired >14 days): `inspect_od_ref` (`od:fight:<n>`, `od:building:<n>`, `od:phase:<hero>:<n>`, `od:lane:<hero>`, `od:items:<hero>`), `mechanics_lookup`, and `submit_team_audit` (1 Hz tools strictly excluded).

---

## Four Ways to Use dota2.ai

One review engine powers four surfaces in **English (`en`), 简体中文 (`zh`), Русский (`ru`), and Español (`es`)**:

| Surface | Best for | Setup | API Key | Limits |
| --- | --- | --- | --- | --- |
| **[1. DeepSeek Harness Desktop](#2-deepseek-harness-desktop-qianhaoqdsh-dota2ai)** *(Recommended)* | Unlimited private reviews with full embedded UI & local memory | Download desktop app + paste 1 sentence | Your own (any model in DSH) | **None** — local & private |
| **[2. Web (`dota2.ai`)](https://dota2.ai)** | Instant browser review & battle-poster PNG sharing | Paste match ID, link, or friend code | None (or browser-local BYOK: DeepSeek / OpenRouter / SiliconFlow / GLM / Kimi / Qwen) | Free daily allowance on the site. Your own provider’s prices and limits apply when using your key. |
| **[3. MCP Server (`dota2.ai/mcp`)](#3-mcp-server-claude-code-claude-desktop-codex-gemini-cli-cursor-vs-code)** | Coding & AI assistants (and Grok Bot) | 1 command or 1-click install | None | Same hosted daily cap |
| **[4. CLI (`packages/cli`) & HTTP API](#4-cli-packagescli--http-api)** | Scripts, pipelines & `<5 ms` offline Dota 2 Wiki | Clone repo + `npm ci` | None | Per-caller rate limit |

### 1. Web (`https://dota2.ai`)

On the [website](https://dota2.ai/?lang=en), paste a match ID, match link or friend code. Add a question on the same line. Pick your hero to ask follow-ups, watch the play or share the full match report.

### 2. DeepSeek Harness Desktop (`@qianhaoq/dsh-dota2ai`)

Run the full embedded `dota2.ai` review UI and **12 local DSH session tools** inside **[DeepSeek Harness](https://www.deepseek.com/harness/)** using your own DeepSeek API key — **no terminal, no queue, no daily limit, and private local cache (`$DSH_HOME/dota2ai`)**:

1. **Download & open [DeepSeek Harness](https://www.deepseek.com/harness/)** (macOS / Windows) and sign in or add your **DeepSeek API Key**.
2. **Paste this one message** into any chat (auto-installs `@qianhaoq/dsh-dota2ai` from npm / npmmirror):
   ```text
   Install the dota2.ai Dota 2 replay coach plugin @qianhaoq/dsh-dota2ai into my active desktop profile, then tell me how to open dota2.ai in the left sidebar.
   ```
3. **Click `dota2.ai` in the left sidebar** to open the full match review UI — or ask in chat: *"Review my Dota 2 match 9100904020 — I played Beastmaster."* Chat tool cards render localized Mechanics KB previews (with patch/conflict badges), Player Coach verdicts & game counts (`#player-coach`), and deep links to `/patch` or `/r/:matchId`.

<details>
<summary><b>Linux / terminal setup (<code>dsh web</code>) &amp; the 12 local DSH tools</b></summary>

Requires **Node 24.9+** and DSH `0.2.x`:

```sh
npm install -g pnpm @deepseek-ai/dsh@0.2.2-rc.5
dsh plugin --profile web add @qianhaoq/dsh-dota2ai
DEEPSEEK_API_KEY=sk-... dsh web
```

Shared `$DSH_HOME/dota2ai` local cache with 12 tools ([`packages/dsh`](packages/dsh/README.md)): `dota2ai_replay_review`, `dota2ai_recent_matches`, `dota2ai_match_scoreboard`, `dota2ai_replay_ask`, `dota2ai_hero_matchup`, `dota2ai_wiki_lookup`, `dota2ai_mechanics_lookup`, `dota2ai_player_history`, `dota2ai_player_trends`, `dota2ai_player_coach` (30-match Standard PvP cross-match & losing-streak coach), `dota2ai_patch_advisor`, and `dota2ai_pve_coach` (Midway of Madness N5 0-to-1 PvE coach & live `.dem` replay reviewer). The embedded DSH UI shares live SSE streaming parity with Web across match chat, Party Match Recap (`/api/agent/:id/team-audit/stream`), Player Coach (`/api/agent/players/:id/coach` live tool steps), Patch Advisor (`/api/patch/chat` incremental deltas and multi-turn `turn_manifest`), and Midway PvE Coach (`/api/pve/chat`).

**Hero Digital-Human Coach persona option (`coach`):** Match chat (`/api/agent/:matchId/chat`), Midway PvE chat (`/api/pve/chat`), Player Coach (`/api/agent/players/:id/coach`), MCP `replay_ask`, embedded DSH RPCs, and the native DSH tools (`dota2ai_replay_ask`, `dota2ai_player_coach`, `dota2ai_pve_coach`) accept an optional `coach` parameter selecting one of 6 signature Dota 2 hero mentors (`axe`, `invoker`, `crystal_maiden`, `legion_commander`, `oracle`, `gyrocopter`) or `played_hero` (adapts dynamically to the exact hero piloted in that match across all 128 heroes). Omitted or invalid values cleanly fall back to the default neutral coach prompt with unchanged strict fact-verification (`verifyText` / `verifyMidwayReply` / `verifyPlayerDiagnosis`). Pinned Next-Game Drill Orders and coach preferences are stored strictly on-device (`dota2ai.heroCoach.v1`) and surface in the Home Lobby, Cockpit, and Player Coach check-in loop.

**Failure handling & diagnostics:** The review UI separates transient provider/network failures (which keep the **Retry** action) from non-retryable internal errors (`internal_error`, where **Retry** is hidden because retrying immediately will not fix a local bug or missing asset). In DeepSeek Harness, internal failures record redacted diagnostics (with secrets and home paths stripped) plus numeric-only per-call LLM timing metrics in the DSH host logs and guide you to check logs or update `@qianhaoq/dsh-dota2ai`. `dota2ai_player_coach` allows up to **240 s** for multi-turn cross-match replay drill-downs and slower reasoning models, while `dota2ai_replay_review` propagates cancellation immediately.

</details>

### 3. MCP Server (Claude Code, Claude Desktop, Codex, Gemini CLI, Cursor, VS Code)

Hosted Streamable HTTP endpoint at **`https://dota2.ai/mcp`** exposing **7 tools** (`replay_review`, `recent_matches`, `match_scoreboard`, `replay_ask`, `hero_matchup`, `wiki_lookup`, `mechanics_lookup`). Read-only tools and cached `replay_review` reads remain cross-origin accessible; starting hosted replay parsing, new reviews, or `replay_ask` rejects foreign browser `Origin` headers (non-browser MCP clients, same-origin, and `localhost` are allowed):

| Client | Setup |
| --- | --- |
| **Claude Code** | `claude mcp add --transport http dota2ai https://dota2.ai/mcp` |
| **Claude Desktop (Custom Connector)** | Open **Settings → Connectors → Add custom connector** and paste `https://dota2.ai/mcp` |
| **Codex** | `codex mcp add dota2ai --url https://dota2.ai/mcp` |
| **Gemini CLI** | `gemini mcp add --transport http dota2ai https://dota2.ai/mcp` |
| **Cursor** | [One-click install in Cursor](https://cursor.com/en/install-mcp?name=dota2ai&config=eyJ1cmwiOiJodHRwczovL2RvdGEyLmFpL21jcCJ9) or add `{"mcpServers":{"dota2ai":{"url":"https://dota2.ai/mcp"}}}` to `~/.cursor/mcp.json` |
| **VS Code** | `code --add-mcp '{"name":"dota2ai","type":"http","url":"https://dota2.ai/mcp"}'` |

<details>
<summary><b>Claude Desktop local stdio config (<code>packages/mcp</code>)</b></summary>

After cloning the repo and running `npm ci`, add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "dota2ai": {
      "command": "node",
      "args": ["/abs/path/to/dota2.ai/packages/mcp/bin/dota2ai-mcp.js"]
    }
  }
}
```

</details>

No MCP client? Point any web-capable agent at **[`https://dota2.ai/llms.txt`](https://dota2.ai/llms.txt)**.

Dedicated Grok Bot channel: self-hosted/production deployments can set `GROK_CHANNEL_SECRET` (header `X-Dota2ai-Channel-Secret` or `Authorization: Bearer <secret>`, never URL query params) plus `GROK_CHANNEL_REVIEW_DAILY_MAX` / `GROK_CHANNEL_CHAT_DAILY_MAX` so Grok Bot traffic over `/mcp` gets its own daily quota instead of sharing one egress IP's 2/day cap, while global ceilings still apply and `/stats` tracks it under the `grok` channel.

### 4. CLI (`packages/cli`) & HTTP API

The CLI runs directly from a checkout (not published on npm yet) and supports `--lang en|zh|ru|es` and `--json` across every command, including a **`<5 ms` offline Chinese/English Dota 2 Wiki**:

```bash
git clone https://github.com/qianhaoq/dota2.ai.git && cd dota2.ai && npm ci

node packages/cli/bin/dota2ai.js recent <friend-code-or-profile-url> --lang en
node packages/cli/bin/dota2ai.js scoreboard 9091400302 --hero tidehunter --lang en
node packages/cli/bin/dota2ai.js ask 9091400302 --hero tidehunter "Why did we lose the 25:00 fight?" [--history <json>] [--json]
node packages/cli/bin/dota2ai.js matchup tidehunter ursa --rank legend
node packages/cli/bin/dota2ai.js prepare 9091400302 --dem /path/to/9091400302.dem
node packages/cli/bin/dota2ai.js wiki interact axe,bristleback --topics bkb,break --json
node packages/cli/bin/dota2ai.js trace
```

See [`packages/cli`](packages/cli/README.md) for all flags (`recent`, `scoreboard`, `ask`, `matchup`, `prepare`, `wiki`, `trace`) and [`https://dota2.ai/llms.txt`](https://dota2.ai/llms.txt) for public HTTP JSON endpoints.

For serial release checks, `POST /api/agent/:matchId/review/guarded` uses the usual review body and quotas. Each new job needs a fresh provider balance check with room above the reserve. If the check fails, stop the run. Cached reviews require no new call.

---

## Self-Hosting & Development

Requires **Node 20.10+**.

After `npm run build && npm start`, Express serves [robots.txt](https://dota2.ai/robots.txt) and a [sitemap](https://dota2.ai/sitemap.xml) for the home, community, patch, developers and stats pages. Each language has its own canonical URL and links to the other versions. Player profiles, matches and individual threads are omitted from the sitemap.

```bash
npm ci
cp .env.example .env                     # Export variables into your shell; server.js does not load .env
npm run start:dev                        # Vite (:5173) + Express (:8080)
npm test                                 # Full Vitest suite
npm run build                            # Production bundle
```

```text
lib/agent/                        Review agent: loop, 23 lookup tools, verifyReview, evidence, Party Recap, chat
lib/data/                         Patch-matched 7.40–7.42a constants, Mechanics KB, offline Dota 2 Wiki
lib/upstream/                     Multi-source clients (OpenDota, STRATZ, Steam Web API, Steam GC, odota/parser)
packages/review-engine/src/trace  Pure columnar replay trace builder & query primitives
src/agent/, src/coach/, src/studio/, src/patch/, src/developers/, src/community/, src/stats/, src/user/  Obsidian Forge MatchStudio, 0s Copilot, TacticalStage, /patch, /developers, /community & /stats routes, battle-poster PNG, local-first multi-account store
packages/dsh/, packages/mcp/      DeepSeek Harness plugin & Streamable HTTP / stdio MCP server
packages/cli/                     Online/offline CLI, wiki lookup & trace inspector
server.js                         Express host
```

Pre-PR verification gate:

```bash
npx tsc --noEmit && npx tsc -p packages/review-engine/tsconfig.json --noEmit && node --check server.js && node scripts/kb-compile.mjs --check && npm run build && npm test
```

Deep-dive docs: [`docs/AGENT_PIPELINE.md`](docs/AGENT_PIPELINE.md), [`docs/GAME_UNDERSTANDING.md`](docs/GAME_UNDERSTANDING.md), [`CONTRIBUTING.md`](CONTRIBUTING.md), [`AGENTS.md`](AGENTS.md).

---

## Acknowledgements

Sincere thanks to the Dota 2 open-data and open-source ecosystem powering **dota2.ai**:

- **[OpenDota](https://www.opendota.com/)** (`odota/dotaconstants`, `odota/parser`) — match metadata, replay discovery, constants, and pro-match reference queries.
- **[STRATZ](https://stratz.com/)** — rank-bracket hero matchups, position item timings, and pre-/post-patch meta deltas.
- **[DOTA2 刀塔百科 (`wiki.dota2.com.cn`)](https://wiki.dota2.com.cn/)** — authoritative Chinese Dota 2 mechanics and interaction reference.
- **[Valve Corporation](https://www.dota2.com/) & [Perfect World](https://www.dota2.com.cn/)** — official patch datafeeds, `.dem` replay hosts, and Steam CDN assets.
- **[Dotabuff Open Source](https://github.com/dotabuff)** (`manta`, `d2vpkr`) & **[SteamDatabase](https://steamdb.info/)** — Source 2 `.dem` parsing and per-patch script snapshots.

---

## Open Source, Feedback & Contact

- **GitHub Repository**: [https://github.com/qianhaoq/dota2.ai](https://github.com/qianhaoq/dota2.ai)
- **Bug Reports & Feature Ideas**: [https://github.com/qianhaoq/dota2.ai/issues](https://github.com/qianhaoq/dota2.ai/issues)
- **X (Updates & DMs)**: [https://x.com/kilocean](https://x.com/kilocean)
- **Email**: [qianhao1229@gmail.com](mailto:qianhao1229@gmail.com)
- **License**: [Apache-2.0](LICENSE) — free to use, modify, self-host and build on, including commercially; keep the license and the [NOTICE](NOTICE). Valve's game content and the other third-party data named in `NOTICE` are not covered by it.

<sub>A fan project, not affiliated with or endorsed by Valve Corporation or Perfect World. Dota, Dota 2, and Steam are trademarks of Valve Corporation.</sub>
