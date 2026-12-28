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

**dota2.ai** is an AI-native Dota 2 replay coach (`v168`). Instead of guessing from end-of-game KDA, it downloads and parses your real Valve / Perfect World **`.dem` replay**, queries **23 lookup tools** paired with patch-accurate Dota 2 ability and item mechanics, and **fact-checks every timestamp, number, and reference in code** before showing you **what went wrong in THIS game and exactly how to play and build to win** — across **English, 简体中文, Русский, and Español**.

---

## What dota2.ai Shows You

[**Midway of Madness · Puppet King (N5)**](https://dota2.ai/pve?lang=en) appears above the home search box or your player dashboard, paired with a companion link to the community encyclopedia [Miluan Tujian (`miluantujian.com`)](https://miluantujian.com/en/) for static hero/item/stage catalogs and player build browsing. Filter all 31 heroes by learning difficulty and mark clears locally.

- **Agent-Core Visual N5 Battle Sheet (`25,790+` pure N5 runs, server-cached & live-tailored).** Legacy static guides and dense prose walls are replaced by an **icon-rich, 10-second visual N5 battle sheet** authored and fact-verified by the PvE Guide Agent (`/api/pve/guide`, `submit_pve_guide`). Every one of the 31 heroes (sorted by real N5 win rate, defaulting to `#2 67.1%` Legion Commander with top-5 quick picks: Oracle `70%`, Legion Commander `67%`, Largo `64%`, Mirana `63.9%`, Marci `63.8%`) opens directly to a scannable sheet: a one-line win-condition verdict, visual opening souvenir icon cards + trap alerts, a **6-slot endgame build & per-item socket/augment blueprint** (real item icons, visual socket pips for 2–8 replay-measured sockets, color-coded augment pills for Augment Amplification / Item Stats / Legendary Extra Charge, and 3-item socket-tool gold priorities), visual Lv 1–6 skill icons & core augments, plus Strange Exchange chips and 3–4 Cogliacci survival rules. Default hero sheets are cached per `(hero, lang, version)` for instant zero-quota loading; ticking 3 in-game drops (with **instant deterministic anti-synergy red alerts** such as Gorgon’s Gem + Nothl Spear) or changing `40/80` points / queue / stuck stage rewrites the entire sheet for your exact run, with lightweight inline follow-ups right below. The full raw 25,790-run N5 telemetry lives in a collapsible **Raw N5 Telemetry & Reference Drawer** underneath. Replay review (`/pve?tab=review`) is an AI-native Intelligence Studio pairing a sleek single-row masthead, compact 4-hero squad strip, unified KPI/6-slot ribbon, 1-click `.dem` demos, a 6-stage live `.dem` parse stepper with reason-specific failure/retry guidance, open visual death/unused-save timelines, and a live Hero Digital-Human Coach whose mood and opening diagnosis react to your match and `.dem` state above action-first prompt chips and an Enter-to-send composer. Numbers follow Valve’s files daily (reworded tooltips or restructured augments show Valve’s English text or **values being rechecked** instead of an old number).
- **Clean 3-Desk In-Run Hub.** Switch cleanly between **Bosses & Cogliacci** (Act I/II bosses with inline HP/reduction single-hit math, 8 interactive Cogliacci Finale & Encore drills, 26+6 active rooms, and 4 defensive saves), **NPCs, Socket Tools & Traps** (4 Valve-priced Socket Tools, 4 Item-Level Augments & rarity traps, 7 Quest NPCs & 8 Backstage Visitors, and 5 fatal anti-synergies), and **Strange Exchange & Shop** (0–146 point planner with `20/40/60/80/100/146` presets, shop reroll budget calculator, and core event rules).
- **AI-Native PvE Co-Pilot & Live `.dem` Replay Audit.** A sticky right-hand **AI PvE Co-Pilot** (or full-screen tab on mobile/DSH) stays synced live with your hero, `40/80` points, solo/party mode, stuck focus, and ticked drops (with live anti-synergy alerts), powered by 15 fact-checked tools grounded in real 25,445-run N5 telemetry, Valve files, in-run decisions, 0-to-1 breakthrough planning, personal run history, and live `.dem` boss/death/4-hero team audits. Review any four-player match by public ID, notes, or live `.dem` parse/upload in a side-by-side audit + coach view (e.g. [Sniper N5 review](https://dota2.ai/pve?lang=en&tab=review&hero=sniper&match=9142103400)). [Updates](https://dota2.ai/pve?lang=en&tab=updates) refreshes Valve notices, videos, recent clears, and samples on demand. [Sources and refresh policy](docs/MIDWAY.md).
- **Start from your own runs.** Enter your Steam friend code on the [review tab](https://dota2.ai/pve?lang=en&tab=review) and the page lists every Midway run on your public record (hero, result, length, deaths). Heroes you have tried and not won with yet come first, wear a tally on the roster, and open their latest loss in the review with one click. The public record has no difficulty, so a listed win never marks an N5 clear; the code stays on your device.
- **See what wins at N5.** Under a hero’s two recommended openings, open the [N5 sample](https://dota2.ai/pve?lang=en&hero=axe): of the N5 runs that started with each opening souvenir, how many were won. Every row carries its own run count, and a rate is marked only where it differs from the hero’s own by more than chance. The coach is given the same table and quotes it with its sample size; it is a reference, not a rule.
- **See which heroes are hard for everyone.** In “My runs”, each hero you have tried and not won with shows its N5 overall rate beside your own tally: the share of N5 runs won by teams that had that hero. The coach is given the same table for a squad or for all 31 heroes, next to the guide’s execution tier, which measures how demanding a hero is to play and does not follow the win rate.
- **Who killed you, by the name on its health bar.** A run review names the enemy that killed you, what it used and what you were holding the way the game does (Hoplite, not `frog melee creep`), and maps unnamed Cogliacci / Automaton boss mechanics to the page’s localized drill and encounter titles (e.g. Wheel rows, Bouncing balls): in your language where translated, in English where not; only truly unknown keys fall back to the raw key.
- **Ask why you keep losing with a hero.** With a Steam friend code entered under “My runs”, the coach can read your own record: how many runs you have played and won with each hero, which heroes you have never won with, and how your latest runs with a hero went. For a run whose replay is already parsed it also knows the difficulty, which bosses you reached and which fell, and how often you died in and outside the boss fights. “Ask the coach why” beside a hero you have not won with asks it in one click. The public record has no difficulty, so a win there is not counted as an N5 clear; the coach is given heroes, results and counts, never your account or a match ID.
- **Ask which hero to take on next.** Once you tick heroes off the all-hero N5 checklist at the top of the page, the coach is told which are ticked and which are left, with each remaining hero’s N5 overall rate and, with a friend code entered, your own tally with it — the public record cannot tell an N5 clear from an easier one, so the checklist is what says where you stand. “Which hero next?” asks in one click. The ticks are your own marks and stay on your device; the coach treats them as that, and a hero you have not ticked as not ticked, nothing more.

Built for how Dota 2 players actually review a loss or close win — clean, Muse/Grok-inspired **Daylight Paper** default UI with a **1-click Light / Dark (Obsidian Forge) toggle** in the top bar, **128 hero OKLCH backlights**, and real Valve hero, item, and ability icons everywhere:

- **2.5D Dota 2 Hero Digital-Human Coach & Interactive Briefing Theater**: Choose from **6 signature Dota 2 hero mentors** (`Axe`, `Invoker`, `Crystal Maiden`, `Legion Commander`, `Oracle`, `Gyrocopter`) or switch in 1 click to **`played_hero`** (the exact hero you piloted across all 128 heroes). Every match review opens with a playable **3–5 scene Hero Briefing Theater** featuring OKLCH mood lighting, subtle idle animation, optional browser-native voice readout, 1-click minimap clock jumps, live-interrupt follow-up chips, in-character tool narration across `/r/:matchId` and `/pve`, and local Next-Game Drill Order pinning (stored strictly on your device).
- **Focused Homepage, Community Discussions & Live Usage Monitor**: Lightweight landing page (`/`) with an interactive 0-network 2D tactical demo and 1-click **MCP / CLI / DeepSeek Harness** quick-connect cards, dedicated `/patch`, `/developers`, `/community` (anonymous login-free forum with match ID / hero links, replies & upvotes), and `/stats` (public zero-PII monitoring dashboard tracking visits, uses, unique users, and DAU across Web, BYOK, DSH, Remote/Local MCP, CLI, and HTTP API) routes, a **0-second live Copilot rail** (ask about any death, fight, or item before Deep Review even finishes; **Mobile Bottom Half-Sheet Copilot** on phones), and a **10-hero 1-click roster switcher** across every match.
- **Hero Verdict, Progressive-Disclosure Playbook & Scannable War Room**: Adaptive-scale match verdict with clickable clock jumps, 3D hero cutout, K/D/A, LH/DN, Net Worth, GPM/XPM, Hero Damage, and your 6 final item icons with completion timings; flexible **v166** review flow with a full-width 2-column **Actionable Playbook** (`when` cue / `do` step + Valve item icons up front, collapsible `Why this works` rationale on demand), compact highlights & 3-column horizontal `tempo_check` scorecards with collapsible secondary replay evidence, a full-width collapsible causal `story` timeline drawer (expanded automatically when `tempo_check` is omitted), and an in-place **2-column 10-hero 2D Tactical Stage** with click-to-interrogate.
- **Unified Turning Point, 3-Tab Tactical Workbench & Trace v6 Evidence**: Minute-by-minute **Gold Lead Curve** + interactive **Fight Strip** + **5v5 Blueprint / 10 Players & Benchmarks / 1 Hz Tactical Map** tabs, backed by Trace v5/v6 signals (separate neutral artifact & enchantment slots, unconditional 7.40–7.42a Break/Anti-Heal/Defensive modifiers, causal smoke break telemetry, Tormentor damage/Shard attribution, TP interrupts, and source-labeled `exposed_to_enemy` strictly when `extractor.visibility_verified === true`).
- **Zero-PII Cross-Match Player Coach, Agentic SSE Party Recap & Battle-Poster PNG**: Diagnose your last 30 Standard PvP matches (Ranked & Normal All Pick; Turbo / Bot / PVE excluded) via **role-isolated** (Core Pos 1–3 vs Support Pos 4–5) replay diagnostics and a stage-by-stage **How to Win Playbook** (`dota2.ai/player-review@2`) with zero-PII focus handoff to `/r/:matchId`; run **Agentic SSE Party Match Recaps** (`v4`, full `.dem` & OpenDota degraded modes) for 5-stacks, track up to 5 bound Steam accounts locally, ask the **Live Patch Advisor**, and export dark **`1200×900` Battle-Poster PNG** share cards.
- On `/community`, retrying the same post, reply or upvote after a failed request reuses its operation ID. If `/stats` cannot read the selected period, it shows an error and offers **Refresh**. Its review funnel counts distinct browsers at each step (an estimate from the same zero-PII sketches as daily users) with the number of events beside it, and includes two more steps: turned away by a rate limit or the daily allowance, and came back on a later day. A day recorded before these counts were kept shows events only: the number of browsers that day is not known, and is not shown as zero. The two newer steps and the event page (`/pve`) are likewise left out, not shown as zero, until a day has been recorded whole.

---

## One Real Match, From `.dem` to Verdict

Everything below comes straight from a real match bundled in this repo — **[Match `#9100904020` (Beastmaster · Patch 7.42 · 42:31)](https://dota2.ai/r/9100904020?hero=beastmaster)** — computed directly from its parsed `.dem` trace:

- **What KDA hides**: **16/16 teamfights attended**, a **+3,565 gold lead at 25:00**, a clutch BKB-piercing Primal Roar on Phantom Assassin at **27:27** (`3.4 s` stun → kill at **27:38**), and a clean **1-for-3 fight at 33:23**. Yet Dire lost at **42:31**.
- **What the replay tools proved** (`immunity_windows` on the `30:26–30:48` turning fight):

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

- **At `30:34`**, PA popped a **7-second Black King Bar** `914` units away and dealt **8,524 hero damage** while Dire's only BKB-piercing stun had **66 s** left on cooldown (spent on Necrophos `9.1 s` earlier at `30:25`).
- **At `36:05`** (`death:beastmaster:9`), Beastmaster died from **2,915 HP** with Primal Roar ready and unused (3 deaths total with Roar available; only **4 of 10** Roars hit PA).
- **From `19:00–29:00`** (`window:beastmaster:2`), Dire converted only **1 of 6** won fights (`22:57`) into a building within 120 seconds and finished without Blink Dagger or Black King Bar.

> [!TIP]
> **Try this exact Demo locally in 10 seconds — zero API keys, zero network:**
> ```bash
> git clone https://github.com/qianhaoq/dota2.ai.git && cd dota2.ai
> npm ci && npm run build && npm run preview:mock
> # Open http://localhost:4180/r/9100904020?hero=beastmaster
> ```
> Or open it live at **[dota2.ai/r/9100904020?hero=beastmaster](https://dota2.ai/r/9100904020?hero=beastmaster)** (and compare **[Match `#9091400302` Tidehunter](https://dota2.ai/r/9091400302?hero=tidehunter)**).

---

## How It Works & Engineering Invariants

<img src="docs/assets/architecture.svg" alt="dota2.ai architecture: Valve/Perfect World .dem replay distilled into a ~250 KB trace, investigated by 23 lookup tools, gated by deterministic verifyReview code checks, and rendered as trace-recomputed evidence" width="100%">

1. **Replay Trace (`packages/review-engine/src/trace`)**: Source 2 `.dem` replays from Valve or Perfect World are extracted into a compact columnar trace (1 Hz hero positions, casts, combat log, deaths, fights, objectives, wards, item timings, plus optional Trace v5/v6 signals: neutral artifact/enchantment slots `16`/`17`, unconditional 7.40–7.42a Break/Anti-Heal/Defensive modifiers, causal smoke break telemetry, Tormentor damage & Shard attribution, TP channel interrupts, and verified `exposed_to_enemy` strictly when `extractor.visibility_verified === true`) and always read through `linkHeroNames`.
2. **23 Fact & Mechanics Lookup Tools (`lib/agent`)**: Tools return facts, patch-verified mechanics references, and explicit `gaps` — the AI model decides what mattered most (no hardcoded blame or fixed item rules). Whole-game orientation (`result`, `duration`, `lineups`, `top_fights`, `turning_fight`, `lanes_lost_indicator`, `buildings_lost`, `falling_stretch`) is pre-injected via `match_brief` on turn 1. Cross-patch filtering (`v137`) filters Mechanics KB entries per hero ability & item snapshot so older-patch matches (e.g. `7.41f`) keep valid Dota 2 counter mechanics with zero newer-patch ability hallucinations.
3. **Code-Enforced Verification (`lib/agent/review/verify.js`)**: Every timestamp, stat, item share, and `ref` is verified against that run's actual tool outputs. Unsupported sentences get 1 repair round, then are dropped. **Unknown is never `false`** (missing data stays `null` + `gaps`), **fog-of-war / vision claims are rejected**, and **all evidence cards & 2D replays are recomputed from the trace** (`lib/agent/evidence.js`), never trusted from LLM prose.
4. **Compiled Dota 2 Mechanics KB & Golden Rubric Eval**: Curated ability/item active mechanics compile into zero-CJK JSON (`node scripts/kb-compile.mjs --check`), tool fact coverage is checked offline across all 15 approved rubrics (`node scripts/eval-facts.mjs --traces <dir>`), and multi-match coaching quality is evaluated against golden rubrics (`scripts/eval-run.mjs`, `scripts/eval-review.mjs`, `scripts/probe-chat.mjs`). `scripts/eval-run.mjs` supports `--compact-repair` (also toggleable via `AGENT_COMPACT_REPAIR=1`, default off) to A/B-test compact repair-round contexts against the full-history default, and `--structured-slots` (also toggleable via `AGENT_STRUCTURED_SLOTS=1`, default off) to pilot deterministic server-side slot rendering for evidence and card headlines; `scripts/eval-review.mjs` supports fail-closed semantic judge gates (`--judge-min-hit-rate <0..1>`, `--judge-min-clarity <1..5>`, `--judge-min-insight <1..5>`, `--judge-min-depth <1..5>`, `--judge-max-must-not <n>`; missing/unjudged metrics fail closed), `scripts/probe-chat.mjs` supports `--budget <amount>` and `--min-pass-rate <0..1>`, and `scripts/feedback-flywheel.mjs` consolidates reader feedback + live `wrong:fact` review flags into `status: "draft"` rubrics and triage reports (`--reviews <dir>`, `--min-votes <n>`, `--min-fact-votes <n>`, `--include-internal` — internal feedback is excluded by default — `--overwrite-drafts`, `--dry-run`, `--report-md <file>`, `--report-json <file>`, `--json`; never overwrites `status: "approved"` rubrics).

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

5. **Cross-Match Player Coach (`lib/agent/playerReview`, `dota2.ai/player-dossier@2` & `dota2.ai/player-review@2`)**: Builds a deterministic 30-match Standard PvP dossier (Ranked & Normal All Pick; Turbo / Bot / PVE excluded) with **role-isolated** (Core Pos 1–3 vs Support Pos 4–5) in-game causal replay diagnostics across up to 10 cached 1 Hz replays — falling back to up to 4 OpenDota `match_detail` rows when `< 3` cached traces exist, or `summary_only` with explicit `gaps` when none are cached. The coaching agent runs a multi-turn investigation (up to 6 turns / 10 tool calls for diagnosis; up to 4 turns / 6 tool calls for follow-up Q&A) using **4 player-coach tools** before `verifyPlayerDiagnosis` checks every cited `match_id`, number, clock, and KB/Wiki reference:
   - `inspect_match_replay` — on-demand progressive drill-down into any dossier match's cached 1 Hz replay (or match detail) across `economy`, `fights`, `deaths`, `decisions`, `macro`, `items`, `lane`, plus optional `ward`, `roshan`, `save`, and `item_impact` sections.
   - `hero_playbook_reference` — STRATZ hero×position item timings (including 629 STRATZ `item_median_refs` cohorts) & game-length win curve, pro mid-game builds & matchup counter-item lifts, current-patch hero changes, corpus benchmarks, compiled Mechanics KB / DOTA2 Wiki ability interactions (BKB pierce, Break, Linken's, dispel, root/stun cast rules), Scepter/Shard upgrades, and counter profiles.
   - `mechanics_lookup` — direct queries over the compiled Dota 2 Mechanics KB (`source: "kb"`) and DOTA2 Wiki (`source: "wiki"`), including `match_id`-scoped 10-hero matchup interactions.
   - `submit_player_review` — structured submission for `verdict`, `root_causes`, stage-by-stage `win_playbook`, `working_strengths`, `priority_matches`, and `blind_spots`.
   - **Data depth & latency**: `GET /api/agent/players/:id/dossier?scope=standard` responds in **~1–3 s** (with a bounded ~2.5 s OpenDota detail fallback when `< 3` cached replays exist); `POST /api/agent/players/:id/coach` streams live SSE investigation steps and typically finishes in **~15–45 s**, reporting explicit `data_depth` (`"replay"` | `"match_detail"` | `"summary_only"`) and `gaps`.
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
| **[2. Web (`dota2.ai`)](https://dota2.ai)** | Instant browser review & battle-poster PNG sharing | Paste match ID, link, or friend code | None (or browser-local BYOK: DeepSeek / OpenRouter / SiliconFlow / GLM / Kimi / Qwen) | 2 free/day hosted DeepSeek cap; **unlimited** on own BYOK key |
| **[3. MCP Server (`dota2.ai/mcp`)](#3-mcp-server-claude-code-claude-desktop-codex-gemini-cli-cursor-vs-code)** | Coding & AI assistants (and Grok Bot) | 1 command or 1-click install | None | Same hosted daily cap |
| **[4. CLI (`packages/cli`) & HTTP API](#4-cli-packagescli--http-api)** | Scripts, pipelines & `<5 ms` offline Dota 2 Wiki | Clone repo + `npm ci` | None | Per-caller rate limit |

### 1. Web (`https://dota2.ai`)

Open **[https://dota2.ai](https://dota2.ai)** and paste any Dota 2 match ID, OpenDota / Dotabuff / STRATZ link, or Steam friend code. Pick your hero, run the replay review, explore the 3-tab tactical workbench, chat with the coach, or save a `1200×900` dark battle-poster PNG.

### 2. DeepSeek Harness Desktop (`@qianhaoq/dsh-dota2ai`)

Run the full embedded `dota2.ai` review UI and **11 local DSH session tools** inside **[DeepSeek Harness](https://www.deepseek.com/harness/)** using your own DeepSeek API key — **no terminal, no queue, no daily limit, and private local cache (`$DSH_HOME/dota2ai`)**:

1. **Download & open [DeepSeek Harness](https://www.deepseek.com/harness/)** (macOS / Windows) and sign in or add your **DeepSeek API Key**.
2. **Paste this one message** into any chat (auto-installs `@qianhaoq/dsh-dota2ai` from npm / npmmirror):
   ```text
   Install the dota2.ai Dota 2 replay coach plugin @qianhaoq/dsh-dota2ai into my active desktop profile, then tell me how to open dota2.ai in the left sidebar.
   ```
3. **Click `dota2.ai` in the left sidebar** to open the full match review UI — or ask in chat: *"Review my Dota 2 match 9100904020 — I played Beastmaster."* Chat tool cards render localized Mechanics KB previews (with patch/conflict badges), Player Coach verdicts & game counts (`#player-coach`), and deep links to `/patch` or `/r/:matchId`.

<details>
<summary><b>Linux / terminal setup (<code>dsh web</code>) &amp; the 11 local DSH tools</b></summary>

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
