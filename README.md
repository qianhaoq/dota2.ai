<div align="center">

**English** · [简体中文](README.zh-CN.md) · [Русский](README.ru.md) · [Español](README.es.md)

<h1>dota2.ai · Dota 2 replay coach</h1>

**The tower is down. Do you turn to fight or cover the last teammate out?**

[**Review my match**](https://dota2.ai/?lang=en) · [**Watch the ink lesson in Chinese**](https://dota2.ai/ink-replay.html) · [Open the replay in English](https://dota2.ai/r/9100904020?hero=beastmaster&lang=en)

<a href="https://dota2.ai/ink-replay.html"><img src="public/ink/sven.webp" width="21%" alt="Sven"> <img src="public/ink/beastmaster.webp" width="21%" alt="Beastmaster"> <img src="public/ink/phantom_assassin.webp" width="21%" alt="Phantom Assassin"></a>

Paste a match ID to see why the game went your way or slipped away. Revisit a turning point, check lanes, teammates and cooldowns, and compare what worked with the other plays available to you.

</div>

| Access | What you can do |
| --- | --- |
| [**Start free**](https://dota2.ai/?lang=en) | Open the coach in your browser. No key required. Reviews and questions have separate daily allowances. |
| [**Use my model API key**](https://dota2.ai/?lang=en#byok) | Choose your provider and model. Its pricing and limits apply. |
| [**MCP**](https://dota2.ai/developers?lang=en#ways-mcp) | Connect your assistant to `https://dota2.ai/mcp` to review a match or ask about a play. Hosted limits apply. |
| [**Business · teams and products**](https://dota2.ai/developers?lang=en#business) | Build a results page with [HTTP](https://dota2.ai/developers?lang=en#ways-http) or a team bot with MCP. Both examples read the scoreboard without starting an AI review. |

[Start here](#start) · [Two Roars](#play) · [Replay evidence and privacy](#evidence) · [Setup](#ways) · [Run locally](#dev) · [Contribute](#contribute)

<a id="what-dota2ai-shows-you"></a>
<a id="start"></a>

## Watch a match with the coach

1. Press `/` on the [home page](https://dota2.ai/?lang=en) and enter `9100904020 I played Beastmaster, why back off after the tower?` OpenDota, Dotabuff and STRATZ links work too. When a question needs your perspective, pick a seat if you haven’t named your hero. Mentioning PA as a target won't select her. A match ID alone works. A linked account gives your hero priority. Otherwise check the camera label to see whose perspective is selected.
2. **Check the plan.** Read how your lineup can win, then browse good plays and changes separately. Open the original note or click a time next to the action. The coach may start at the turning fight. The notes below the timeline follow match order.
3. **Check the call.** Choose **Watch the play** to bring the replay into view. Open **Replay log** to check the events. Compare two heroes’ health and distance a second apart. Scrub through the available gold, XP, kill and death data. Open a portrait in the ink gallery or follow any of the ten heroes through their ults, kills and deaths.

A new review on DeepSeek 4.1 Flash typically takes **2–3 minutes**. Allow about 45–60 seconds for the replay and 60–90 seconds for analysis. If a verified review for the current version exists in another language, the site can translate and check it again.

**Enter your match ID and select “Play through the decisions”.** Each chapter comes from a citation in your review. Pause before the play and select a hero to check health, mana, distance and ultimate cooldown. Reveal the sequence, the coach’s alternatives and the objectives that followed. Compare two casts of the same spell or open the original frame. Minute leads include events across the map. Replay positions can include heroes hidden by fog.

With a full replay but no verdict, “Replay walkthrough” offers a chronological event index. Scoreboard-only games have no reconstructed positions or timers. Changing perspective never purchases a review.

<a id="one-real-match-from-dem-to-verdict"></a>
<a id="play"></a>

## When does Roar actually set up a kill?

[**Watch the ink lesson in Chinese**](https://dota2.ai/ink-replay.html) · The illustrated lesson covers eight moments from match **9100904020**. It’s written in Chinese and opens without a model call. Compare two Roars, where to go after a tower or when to stop chasing after a kill. Choose before seeing the outcome, or open the coach’s explanation directly.

Compare the two lineups. What does each side need to do to win? Which enemy can break your plan? Pause at each time before reading across. The records establish the sequence. The call in the last column is one way to play it.

| Pause | What changes? | What could you call? |
| --- | --- | --- |
| [**25:06**](https://dota2.ai/r/9100904020?hero=beastmaster&lang=en&t=1506) | The enemy top tier two just fell. Sven is bottom. Skywrath’s ult is on cooldown. | “Back out. I’ll hold Roar for whoever chases Undying.” Turning to help him still leaves the choice to retreat. |
| [**27:21**](https://dota2.ai/r/9100904020?hero=beastmaster&lang=en&t=1641) | Sven starts a TP. Roar catches PA through BKB at 27:27. Sky deals damage, but dies before Sven’s first recorded hit on PA. | “Sven, can you Blink in when you land?” Ask before committing. Waiting to burst PA together also puts Sky at risk. |
| [**33:26**](https://dota2.ai/r/9100904020?hero=beastmaster&lang=en&t=2006) | This time Sky has his ult. Beastmaster Roars Axe at 33:27. Mystic Flare hits Axe and Sky gets the kill. | “Roar on Axe. Sky, follow up. Who covers Sky if PA jumps?” A chance to kill the frontliner comes with a cost. |

**Your turn.** At [39:10](https://dota2.ai/r/9100904020?hero=beastmaster&lang=en&t=2350), Sky is dead and Sven’s BKB is on cooldown. Would you Roar Axe again? Name the ally who could follow up and one change that would make you pull back.

[Why did PA jump Sky first?](https://dota2.ai/r/9100904020?hero=beastmaster&t=1832.9&film=phantom_assassin&lang=en) Switch between Beastmaster and PA on the same clock. This example has six individually annotated plays and eleven silent client recordings. The other matches show real footage when approved recordings are available. The map and 3D views use replay data. Switching cameras is free and does not establish who saw whom.

**Start with all ten heroes.** One coaching cue sits above the end-of-match loadouts. Compare damage dealt and taken on a shared scale. Open any hero for ability order, economy, support purchases, item activations and ward placements. A verified note takes you to that player's action. Browsing the board and changing the camera do not start another review. In an expanded row, open **Skills** and select a spell. Each tick is a logged cast in the indicated period. Choose a time to follow the caster. A cooldown check can also take you to an individual death. Check mana and disables before judging a missed cast.

**Check the items against Ursa.** In [Tidehunter’s replay](https://dota2.ai/r/9091400302?hero=tidehunter&lang=en), choose Ghost Scepter for personal protection, Eul’s for dispelling Overpower or Heaven’s Halberd for disarming the attacker. Select a time to see the play. The page checks the match patch, actual casts and cooldowns. It cannot tell you which deaths a different purchase would have prevented. Open the price comparison and select a delivery time to see your gear. Full item prices do not tell us how much gold you had available. Watch [five Halberd casts in a different match](https://dota2.ai/study?hero=tidehunter&match=9184713200&lang=en&item=heavens_halberd&vs=ursa&at=37%3A36.0&edition=s1-f42d571d089623bbf28d) on 7.42a. Pause at 37:36 and check who took Abyssal Blade before Ursa pressed Enrage.

**Step through a death.** Under an item, open the last five seconds and choose a death. At 40:05.2 Ursa used Abyssal Blade on Tidehunter. At 45:19.2 Dawnbreaker used it on him. Select a row and step through the casts in 3D. Equal times cannot establish which action happened first. Switch items to start a fresh comparison. The previous price table and death selection close together.

If you reach the replay request limit, wait for the countdown and select Retry. Reload the missing record or high-rank example without losing your place or using another AI review.

[Hero studies](https://dota2.ai/study?hero=tidehunter&lang=en) opens from any expanded scorecard row. Filter by lane opponent, compare two games in the same role or pause a featured example just before the decision. The 7.42a edition covers 128 heroes with three deep reads per hero. Controls and charts follow your language. The original Chinese notes expand on demand. The excerpts use one-second position samples around cited times.

Open **Lane and rotations in this match** even if the library has no examples for that patch. Select a minute to see why the two groups earned different amounts. Expand personal income for five-minute totals. Tap an HP bar before a death or a spell to follow its caster. Meepo and Arc Warden get seat-level income only in this panel.

<a id="evidence"></a>

## Replay evidence and privacy

**Start with the clock.** The first hit, the positions used to group participants and the first death can be minutes apart. A TP is an order, a cast can miss, and a ready item may have been unusable under a disable. A coach’s suggestion is a judgment. Check the recorded state at the moment it depends on.

The tactical map and 3D reconstruction share one clock. The full map uses one-second samples. When the replay contains finer observations, the scene requests 30-second windows at roughly four samples per second. Pause before the play, watch the cast, then step through the outcome. Live equipment follows the clock. Older replays may show known items without slot numbers. Casts and effects follow the combat log. This is an observer view. It cannot tell what you saw. The site can cut a client clip on demand only when an approved, de-identified recording is aligned to this match. Select a cast in 3D to frame the caster and target. Pick a hero to follow them or try an [authorized local GLB](docs/REPLAY_DESK.md#local-models) in this tab.

The movement path and heatmap stop when the Ancient falls. If the replay has no recorded ending within its samples, both stop at the last sample. When you switch tabs in the same report, the map remembers the hero, view and time window you applied.

Open **Match notes and evidence** for the draft, gold graph, fights and scoreboard. Shared links keep the match, hero, language, time and selected event, even when two casts share a timestamp. They leave out your question. Each visit starts a fresh conversation.

**What stays on this device?** Account links, saved reminders and recent reviews live in your browser. The server can cache a parsed match and a hosted review by match and hero. It does not persist Steam profile histories, personal coaching memory or your API key. BYOK sends the key in an HTTPS header for the request. By default it stays in the tab until you close it. You can opt in to remember it in this browser. Reviews made with your own key are cached only in this browser.

**If a chat request fails** in a match review or the patch advisor, check which account the message names. If the site is out of credit, you can wait or use your own model. If your own account is out of credit, top it up or switch models. After a timeout or rate limit, wait a moment and retry the last question in place.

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

<details>
<summary><b>How to check spells, distances and gold</b></summary>

Choose a tower fall or a first death to see the matching event. Select a hero on the map to check distance at that second. Tower records have the same measurements. Gold leads include the sample minute and use your team’s perspective. Check whether a distance was measured from your hero or the center of a fight. When the replay confirms the minute and amount of a peak gold lead, playback can jump there. Its evidence link still opens the start of that stretch.

**Replay log** shows casts and effects separately. For a stun with a known source and duration, compare damage fully inside it with the first hit after it ended. Partial seconds are counted separately. Select an enemy-targeted ultimate to inspect that opponent’s recent items and spells. Check remaining mana against the cost of the next spell. State snapshots keep disable chips wrapped inside the activity cell with the hero column pinned while scrolling across level, HP and cooldowns.

In the [Beastmaster game](https://dota2.ai/r/9100904020?hero=beastmaster&lang=en&t=1832.9&film=phantom_assassin), choose any hero under **How each hero plays this game**. Select a decision to pause on its exact event in that hero’s recorded clip or on the map. Looking at another role does not start a new review. The lesson credits its editor. Other games show roles and matchups when the coach provides them.

[**41:55**](https://dota2.ai/r/9100904020?hero=beastmaster&lang=en&t=2515) Compare PA's jump and the bash. One position sample a second cannot establish the exact frame Beastmaster could have cast.

</details>

<details>
<summary><b>Waiting for the replay, out of quota or missing a recording?</b></summary>

**Waiting for match details?** A link with a hero can open a previously parsed replay first. If you move the clock or switch to 3D, you keep your view when the review arrives. If the replay is busy, **Retry replay** keeps the shared moment and uses no AI credits. The countdown only enables the button.

If the free coach is paused, you can still watch your replay. A featured lesson opens on its recorded decision. For other games, pick a fight to watch from first contact through the last death in that sequence. Deaths grouped by time may have happened in different lanes. You can still jump to a single spell.

**Out of free reviews?** Select an ultimate, death, kill, building or Roshan in a loaded replay to watch the five seconds on either side. Questions have a separate allowance. If it runs out, play the moment from your question or jump to a nearby event. A cast can show a separately recorded state, such as a stun or debuff immunity, at the same instant. A cast alone cannot confirm a hit. Retrying keeps the original time and hero. Retry times are local. Nothing resubmits automatically.

Open a shared action and select **Watch the play** to start up to five seconds earlier, even without a review. Switch languages and the replay pauses at the same spot if the action is still available.

If the replay has expired, you can opt into a review based on parsed OpenDota records. A final scoreboard alone cannot establish your route, casting window or when you should have left a lane.

</details>

## More ways to review

### Start with a player

Use **Friend code** to open public match history. Ask “Do I tend to go in too early?” and the coach can select relevant standard games for this request. It can try to retrieve up to two missing replays per question and report gaps. Looking someone up does not link their account.

### PvE reviews

Paste a Midway of Madness match ID or open [PvE review](https://dota2.ai/pve?lang=en&tab=review). Choose a boss or death to ask about. When recorded, you can inspect equipment, sockets, sources of direct damage and defensive items. The two-fight comparison uses your own direct damage to each boss. A kill credit alone cannot identify the killing spell. Unconfirmed encounter data is marked “values being rechecked”.

[Patch](https://dota2.ai/patch?lang=en) covers hero and item changes. [Community](https://dota2.ai/community?lang=en) hosts discussions. The More menu links to the developer guide and site stats. The UI supports English, Chinese, Russian and Spanish in light and dark themes.

<a id="ways"></a>

## Four Ways to Use dota2.ai

[Web](#web) · [DeepSeek Harness](#dsh) · [MCP](#mcp) · [CLI / HTTP](#cli) · [Business](https://dota2.ai/developers?lang=en#business)

<a id="web"></a>

### 1. Web (`https://dota2.ai`)

Start in the [browser](https://dota2.ai/?lang=en) or [connect your model](https://dota2.ai/?lang=en#byok). You can share the exact play or export a PNG poster from the full report. Supported providers include DeepSeek, OpenRouter, SiliconFlow, Zhipu GLM, Moonshot Kimi and Alibaba Qwen.

<a id="dsh"></a>

### 2. DeepSeek Harness Desktop (`@qianhaoq/dsh-dota2ai`)

Use [DeepSeek Harness](https://www.deepseek.com/harness/) for an embedded coach, Steam recordings and a local cache in `$DSH_HOME/dota2ai`. The site’s queue and daily review cap do not apply. Your provider’s terms still apply.

**Update inside DSH.** For npm installs, refresh **Plugins**, open **dota2.ai** and confirm **Update to…** when a compatible version appears. If you used a local archive or checkout, switch to the npm package below once in the same profile.

**Switching DSH sessions?** Reopen **dota2.ai** in the sidebar to return to the match, hero and replay clock. The panel checks the existing review and keeps your draft in memory until the plugin reloads or you change accounts. Opening a tool card takes you to its own destination.

1. **Download & open [DeepSeek Harness](https://www.deepseek.com/harness/)** (macOS / Windows) and sign in or add your **DeepSeek API Key**.
2. **Send this message in any chat** to install or update the plugin from npm or npmmirror.
   ```text
   Install or update the Dota 2 replay coach in my active desktop profile using exactly @qianhaoq/dsh-dota2ai@0.2.340, then tell me how to open dota2.ai in the left sidebar.
   ```
3. **Click `dota2.ai` in the left sidebar** to open the full match review UI — or ask in chat: *"Review my Dota 2 match 9100904020 — I played Beastmaster."* Chat tool cards render localized Mechanics KB previews (with patch/conflict badges), Player Coach verdicts & game counts (`#player-coach`), and deep links to `/patch` or `/r/:matchId`.

**Have a Steam recording?** Enter the match ID in the [local DSH panel](packages/dsh/README.md#steam-game-recording). The coach picks plays from the replay. Start the guided playback to pause at each decision on your screen recording. Gaps play on the tactical map. Your video stays on this device, outside the model and shared links. Press Escape or scrub the timeline to take over.

<details>
<summary><b>Install or update from the terminal (Linux and other platforms)</b></summary>

The CLI below needs **Node 24.x ≥ 24.22.3 or Node ≥ 26.13.1**. The plugin supports DSH 0.2.x from `0.2.1-rc.3`, 0.3.x from `0.3.0-rc.1` and 0.4.x from `0.4.0-rc.1`.

```sh
npm install -g pnpm @deepseek-ai/dsh@0.4.0-rc.2
dsh plugin --profile web add @qianhaoq/dsh-dota2ai@0.2.340
dsh web
```

Enter your key in the DSH dialog and select your model.

**Update only the plugin.** An exact version keeps pnpm’s release-age filter from selecting an older package. [Check the current command on dota2.ai](https://dota2.ai/developers#ways-dsh).

```sh
dsh plugin --profile web add @qianhaoq/dsh-dota2ai@0.2.340
```

</details>

<details>
<summary><b>Coach options, local tools and diagnostics</b></summary>

Shared `$DSH_HOME/dota2ai` local cache with 12 tools ([`packages/dsh`](packages/dsh/README.md)): `dota2ai_replay_review`, `dota2ai_recent_matches`, `dota2ai_match_scoreboard`, `dota2ai_replay_ask`, `dota2ai_hero_matchup`, `dota2ai_wiki_lookup`, `dota2ai_mechanics_lookup`, `dota2ai_player_history`, `dota2ai_player_trends`, `dota2ai_player_coach` (30-match Standard PvP cross-match & losing-streak coach), `dota2ai_patch_advisor`, and `dota2ai_pve_coach` (Midway of Madness N5 0-to-1 PvE coach & live `.dem` replay reviewer). The embedded DSH UI shares live SSE streaming parity with Web across match chat, Party Match Recap (`/api/agent/:id/team-audit/stream`), Player Coach (`/api/agent/players/:id/coach` live tool steps), Patch Advisor (`/api/patch/chat` incremental deltas and multi-turn `turn_manifest`), and Midway PvE Coach (`/api/pve/chat`).

**Hero Digital-Human Coach persona option (`coach`):** Match chat (`/api/agent/:matchId/chat`), Midway PvE chat (`/api/pve/chat`), Player Coach (`/api/agent/players/:id/coach`), MCP `replay_ask`, embedded DSH RPCs, and the native DSH tools (`dota2ai_replay_ask`, `dota2ai_player_coach`, `dota2ai_pve_coach`) accept an optional `coach` parameter selecting one of 6 signature Dota 2 hero mentors (`axe`, `invoker`, `crystal_maiden`, `legion_commander`, `oracle`, `gyrocopter`) or `played_hero` (adapts dynamically to the exact hero piloted in that match across all 128 heroes). Omitted or invalid values cleanly fall back to the default neutral coach prompt with unchanged strict fact-verification (`verifyText` / `verifyMidwayReply` / `verifyPlayerDiagnosis`). Coach preferences and saved moments live on this device (`dota2ai.heroCoach.v1`). Save a cited moment in the evidence view and reopen it from home at the same second.

**Failure handling & diagnostics:** The review UI separates transient provider/network failures (which keep the **Retry** action) from non-retryable internal errors (`internal_error`, where **Retry** is hidden because retrying immediately will not fix a local bug or missing asset). In DeepSeek Harness, internal failures record redacted diagnostics (with secrets and home paths stripped) plus numeric-only per-call LLM timing metrics in the DSH host logs and guide you to check logs or update `@qianhaoq/dsh-dota2ai`. `dota2ai_player_coach` allows up to **240 s** for multi-turn cross-match replay drill-downs and slower reasoning models, while `dota2ai_replay_review` propagates cancellation immediately.

</details>

<a id="mcp"></a>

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

<a id="cli"></a>

### 4. CLI (`packages/cli`) & HTTP API

The [public HTTP API](https://dota2.ai/developers?lang=en#ways-http) limits requests per caller. For deployment options, see [Business](https://dota2.ai/developers?lang=en#business) or [contact the maintainers](#contribute).

The [CLI](packages/cli/README.md) runs from a checkout. All seven commands accept `--lang en|zh|ru|es` and `--json`. Start with a scoreboard and an offline wiki query.

```bash
git clone https://github.com/qianhaoq/dota2.ai.git && cd dota2.ai && npm ci
node packages/cli/bin/dota2ai.js scoreboard 9091400302 --hero tidehunter --lang en
node packages/cli/bin/dota2ai.js wiki interact axe,bristleback --topics bkb,break --json
```

<details>
<summary><b>CLI examples and HTTP endpoints</b></summary>

~~~text
node packages/cli/bin/dota2ai.js recent <friend-code-or-profile-url> --lang en
node packages/cli/bin/dota2ai.js scoreboard 9091400302 --hero tidehunter --lang en
node packages/cli/bin/dota2ai.js ask 9091400302 --hero tidehunter "Why did we lose the 25:00 fight?" [--history <json>] [--json]
node packages/cli/bin/dota2ai.js matchup tidehunter ursa --rank legend
node packages/cli/bin/dota2ai.js prepare 9091400302 --dem /path/to/9091400302.dem
node packages/cli/bin/dota2ai.js wiki interact axe,bristleback --topics bkb,break --json
node packages/cli/bin/dota2ai.js trace
~~~

See [`packages/cli`](packages/cli/README.md) for all flags (`recent`, `scoreboard`, `ask`, `matchup`, `prepare`, `wiki`, `trace`) and [`https://dota2.ai/llms.txt`](https://dota2.ai/llms.txt) for public HTTP JSON endpoints.

For serial release checks, `POST /api/agent/:matchId/review/guarded` uses the usual review body and quotas. Each new job needs a fresh provider balance check with room above the reserve. If the check fails, stop the run. Cached reviews require no new call.

Dedicated Grok Bot channel: self-hosted/production deployments can set `GROK_CHANNEL_SECRET` (header `X-Dota2ai-Channel-Secret` or `Authorization: Bearer <secret>`, never URL query params) plus `GROK_CHANNEL_REVIEW_DAILY_MAX` / `GROK_CHANNEL_CHAT_DAILY_MAX` so Grok Bot traffic over `/mcp` gets its own daily quota instead of sharing one egress IP's 2/day cap, while global ceilings still apply and `/stats` tracks it under the `grok` channel.

</details>

<a id="how-it-works--engineering-invariants"></a>
<a id="engine"></a>

## How the coach checks a claim

The review agent (`v190`) starts with `match_brief`. It can query the match, compare it with patch data and decide which plays to explain. [Verification](lib/agent/review/verify.js) checks references, times and numbers against that run. Unsupported material can be repaired or removed. [Evidence](lib/agent/evidence.js) is recomputed from the replay. Missing data stays `null` or appears in `gaps`. To check a missed cast, jump to that death and look at mana and disables. A cooldown ending tells you only when the timer expired.

When you open an ultimate cast, you can compare up to six nearby enemy ultimates and Black King Bar uses within 12 seconds on either side. Tied timestamps give no order. When the patch, standard mode and Roshan kill are known, decisions after fights or towers can show a time before which Roshan cannot return. His actual respawn remains unknown.

Where item and death records agree, open the item build evidence to see how often each top killer killed you before an item reached a usable slot. The two numbers compare that count with the same opponent’s total for the whole game.

A comparison chosen by the coach appears under the ten-player report at the time **in your game**. Jump to that decision and expand the comparison to load the other replay. Spell checks distinguish total uses from unused opportunities at death and can show which casts came before or during enemy immunity.

When an admitted web review still lacks player cues after verification, the server can request only the missing heroes in one extra step. It has at most 30 seconds within the same deadline. Opening the scoreboard, switching clips or comparing a match makes no model call. The server reserves five seconds to save the primary review and stops waiting for missing notes if the extra step times out.

The main review can include ten short, separately checked player notes. For comparisons, `match_baselines` with `kind=situations` searches a [frozen library](docs/HERO_STUDY.md) by patch, hero, role and recorded conditions before the action. Each hero has 10–20 games, including three complete trace studies. The coach can cite an example. Expand it to compare the two clocks. Other games cannot establish what happened here. Missing or incompatible data leaves the original replay available. Opening the cited game shows lane opponents, last hits at 5 and 10 minutes, the sources of the income gap, early ability levels and item activations observed before the decision.

The [Chinese study notes](docs/HERO_STUDY.md#offline-teaching-guide) line up three games at the same minute. In 37 games both sides have notes. Compare their skill choices, lane income and the first use of a new item.

Expand a player and select “Compare the lane and first items”. Break down the income difference by minute, then follow rotations, towers and first item uses from 10 to 20 minutes. The post-match lookup `kind=lane_examples` can require a shared lane opponent with `against`. Only local times can move this replay. The map can measure between two heroes and revisit a ward placement. When wave data exists, arrows mark the leading groups and counts cover each entire lane.

When available, replay-tool summaries return `players` with local cues and timestamps. `comparisons` are marked `background_only`. Their other-match clocks never move the local replay.

<details>
<summary><b>Replay data, patch references and verification</b></summary>

<img src="docs/assets/architecture.svg" alt="dota2.ai architecture: Valve/Perfect World .dem replay distilled into a ~250 KB trace, investigated by 23 lookup tools, gated by deterministic verifyReview code checks, and rendered as trace-recomputed evidence" width="100%">

1. **Replay Trace (`packages/review-engine/src/trace`)**: Source 2 `.dem` replays from Valve or Perfect World are extracted into a compact columnar trace (1 Hz hero positions, casts, combat log, deaths, fights, objectives, wards, item timings, plus optional Trace v5/v6 signals: neutral artifact/enchantment slots `16`/`17`, unconditional 7.40–7.42a Break/Anti-Heal/Defensive modifiers, causal smoke break telemetry, Tormentor damage & Shard attribution, TP channel interrupts, and verified `exposed_to_enemy` strictly when `extractor.visibility_verified === true`) and always read through `linkHeroNames`.

2. **23 Fact & Mechanics Lookup Tools (`lib/agent`)**: Tools return facts, patch-verified mechanics references, and explicit `gaps` — the AI model decides what mattered most (no hardcoded blame or fixed item rules). Whole-game orientation (`result`, `duration`, `lineups`, `top_fights`, `turning_fight`, `lanes_lost_indicator`, `buildings_lost`, `falling_stretch`) is pre-injected via `match_brief` on turn 1. Cross-patch filtering (`v137`) filters Mechanics KB entries per hero ability & item snapshot so older-patch matches (e.g. `7.41f`) keep valid Dota 2 counter mechanics without importing unrelated newer abilities.

The opening reads action IDs for all ten heroes and up to four deaths before ten minutes. Each clip keeps its original event time. The full death report is computed when a tool or a reader asks for it.

</details>

<details>
<summary><b>Player history, patch advice and party reviews</b></summary>

1. **Player review** (`lib/agent/playerReview`). A public standard PvP dossier covers up to 30 recent games. The coach can inspect cached traces, ask for a relevant missing replay and check the result during the same request. Position groups stay separate. Web questions start fresh.
   - `inspect_match_replay` reads the available match data. With `fetch_if_missing: true`, the coach may try to prepare at most two distinct candidate matches per turn.
   - `hero_playbook_reference` — STRATZ hero×position item timings (including 629 STRATZ `item_median_refs` cohorts) & game-length win curve, pro mid-game builds & matchup counter-item lifts, current-patch hero changes, corpus benchmarks, compiled Mechanics KB / DOTA2 Wiki ability interactions (BKB pierce, Break, Linken's, dispel, root/stun cast rules), Scepter/Shard upgrades, and counter profiles.
   - `mechanics_lookup` — direct queries over the compiled Dota 2 Mechanics KB (`source: "kb"`) and DOTA2 Wiki (`source: "wiki"`), including `match_id`-scoped 10-hero matchup interactions.
   - `submit_player_review` — structured submission for `verdict`, `root_causes`, stage-by-stage `win_playbook`, `working_strengths`, `priority_matches`, and `blind_spots`.
   - The dossier GET does not start a parse. Active coaching streams progress via SSE. When fewer than three replays are cached, the service may also look up four match details within a 2.5 s budget. Each requested parse can add up to 60 s of waiting. The answer identifies `replay`, `match_detail` or `summary_only` and remaining gaps.
2. **Live Patch Advisor (`lib/patch`, `POST /api/patch/chat`)**: Answers current-patch questions strictly from Valve's live release notes, STRATZ before/after hero meta deltas & mid-game item purchase/win-rate stats, committed Valve game-file release snapshots, and the compiled Mechanics KB / DOTA2 Wiki via **8 advisor tools** (`patch_overview`, `hero_patch`, `meta_movers`, `item_patch`, `patch_diff` for exact cross-release ability & item numeric diffs, `general_changes`, `search_notes`, and KB-first + Wiki `mechanics_lookup`, superseding `wiki_lookup`).
3. **Agentic Party Match Recap (`lib/agent/teamAudit.js`, `POST /api/agent/:matchId/team-audit/stream`, `dota2.ai/team-audit@1` v4)**: Compiles a 5-hero 3-phase dossier (`laning` / `midgame` / `late_fights`), streams live SSE drill-down steps (up to 4 optional tool lookups + stateless `X-DeepSeek-Api-Key` BYOK support), and enforces strict replay fact/ref/no-vision/tone checks:
   - **Replay mode** (parsed `.dem` trace): `inspect_fight` (`timeline:<from>-<to>`), `inspect_death` (`death:<hero>:<n>`), `inspect_state` (`state:<hero>:<t>` — 1 Hz hero positions & HP/mana, no vision/fog), `mechanics_lookup`, and `submit_team_audit`.
   - **OpenDota parsed degraded mode** (`source_mode: "opendota_parsed_only"`, when Valve `.dem` expired >14 days): `inspect_od_ref` (`od:fight:<n>`, `od:building:<n>`, `od:phase:<hero>:<n>`, `od:lane:<hero>`, `od:items:<hero>`), `mechanics_lookup`, and `submit_team_audit` (1 Hz tools strictly excluded).

</details>

<a id="dev"></a>

## Self-Hosting & Development

Requires **Node 20.10+**.

### Try the sample games without an API key

The local walkthrough uses scripted replies, real lookup tools and verification. It needs no model key.

~~~sh
npm ci
npm run build
npm run preview:coach
~~~

Open [local home](http://127.0.0.1:4180/?lang=en) and enter `9100904020 I played Beastmaster`. Watch [Night Stalker and Slark at 15:40](http://127.0.0.1:4180/r/9080127650?hero=night_stalker&lang=en&t=940). For PvE try `9142103400 I played Sniper`. See [replay playback and client clips](docs/REPLAY_DESK.md) and [evaluation](evals/coach/README.md).

### Run your own server

Use `DEEPSEEK_API_KEY` for live reviews and chat. Export the settings from your own environment before starting Express. `server.js` does not read `.env` by itself. For self-hosting, keep the replay worker private. Keep personal API keys and player histories out of server logs and storage.

```bash
npm ci
cp .env.example .env                     # Export variables into your shell; server.js does not load .env
npm run start:dev                        # Vite (:5173) + Express (:8080)
```

<details>
<summary><b>Source guide and deployment</b></summary>

After `npm run build && npm start`, Express serves [robots.txt](https://dota2.ai/robots.txt) and a [sitemap](https://dota2.ai/sitemap.xml) for the home, community, patch, developers and stats pages. Each language has its own canonical URL and links to the other versions. Player profiles, matches and individual threads are omitted from the sitemap.

```text
lib/agent/                        Review agent: loop, 23 lookup tools, verifyReview, evidence, Party Recap, chat
lib/data/                         Patch-matched 7.40–7.42a constants, Mechanics KB, offline Dota 2 Wiki
lib/upstream/                     Multi-source clients (OpenDota, STRATZ, Steam Web API, Steam GC, odota/parser)
packages/review-engine/src/trace  Pure columnar replay trace builder & query primitives
src/studio/, src/inkLesson/, src/agent/, src/coach/, src/patch/, src/developers/, src/community/, src/stats/, src/user/
                                  Replay desk and evidence, ink lesson, home and player pages, patch, integrations, community, stats and local profiles
packages/dsh/, packages/mcp/      DeepSeek Harness plugin & Streamable HTTP / stdio MCP server
packages/cli/                     Online/offline CLI, wiki lookup & trace inspector
server.js                         Express host
```

Deep-dive docs: [`docs/AGENT_PIPELINE.md`](docs/AGENT_PIPELINE.md), [`docs/GAME_UNDERSTANDING.md`](docs/GAME_UNDERSTANDING.md), [`CONTRIBUTING.md`](CONTRIBUTING.md), [`AGENTS.md`](AGENTS.md).

</details>

Check the evidence before comparing two coaches. `npm run eval:coach` runs local checks. Use the [blind review guide](evals/coach/README.md) and [two practice matches in Chinese](evals/coach/decision-cases.zh-CN.md) to assess decisions. Correct records alone cannot establish player improvement.

<details>
<summary><b>Evaluation, model costs and feedback</b></summary>

Before a live batch, check provider credit and expected cost. Keep a reserve.

**Compiled Dota 2 Mechanics KB & Golden Rubric Eval**: Curated ability/item active mechanics compile into zero-CJK JSON (`node scripts/kb-compile.mjs --check`), tool fact coverage is checked offline against the rubrics whose source recordings are available (`node scripts/eval-facts.mjs --traces <dir>`), and multi-match coaching quality is evaluated against golden rubrics (`scripts/eval-run.mjs`, `scripts/eval-review.mjs`, `scripts/probe-chat.mjs`). `scripts/eval-run.mjs` supports `--compact-repair` (also toggleable via `AGENT_COMPACT_REPAIR=1`, default off) to A/B-test compact repair-round contexts against the full-history default, and `--structured-slots` (also toggleable via `AGENT_STRUCTURED_SLOTS=1`, default off) to pilot deterministic server-side slot rendering for evidence and card headlines; `scripts/eval-review.mjs` supports fail-closed semantic judge gates (`--judge-min-hit-rate <0..1>`, `--judge-min-clarity <1..5>`, `--judge-min-insight <1..5>`, `--judge-min-depth <1..5>`, `--judge-max-must-not <n>`; missing/unjudged metrics fail closed), `scripts/probe-chat.mjs` supports `--budget <amount>` and `--min-pass-rate <0..1>`, and `scripts/feedback-flywheel.mjs` consolidates reader feedback + live `wrong:fact` review flags into `status: "draft"` rubrics and triage reports (`--reviews <dir>`, `--min-votes <n>`, `--min-fact-votes <n>`, `--include-internal` — internal feedback is excluded by default — `--overwrite-drafts`, `--dry-run`, `--report-md <file>`, `--report-json <file>`, `--json`; never overwrites `status: "approved"` rubrics).

</details>

<a id="contribute"></a>

## Open Source, Feedback & Contact

Found a questionable call? In an [issue](https://github.com/qianhaoq/dota2.ai/issues), include the match ID, hero, clock, what the coach said and which observation changes your mind. Leave out credentials and personal data. For a code change, follow [CONTRIBUTING](CONTRIBUTING.md) and [AGENTS](AGENTS.md).

<details>
<summary><b>Checks before opening a pull request</b></summary>

~~~bash
npx tsc --noEmit
npx tsc -p packages/review-engine/tsconfig.json --noEmit
node --check server.js
node scripts/kb-compile.mjs --check
npm run build
npm test
~~~

</details>

- **GitHub Repository**: [https://github.com/qianhaoq/dota2.ai](https://github.com/qianhaoq/dota2.ai)
- **Bug Reports & Feature Ideas**: [https://github.com/qianhaoq/dota2.ai/issues](https://github.com/qianhaoq/dota2.ai/issues)
- **X (Updates & DMs)**: [https://x.com/kilocean](https://x.com/kilocean)
- **Email**: [qianhao1229@gmail.com](mailto:qianhao1229@gmail.com)
- **License**: [Apache-2.0](LICENSE) — free to use, modify, self-host and build on, including commercially; keep the license and the [NOTICE](NOTICE). Valve's game content and the other third-party data named in `NOTICE` are not covered by it.

## Acknowledgements

- **[OpenDota](https://www.opendota.com/)** (`odota/dotaconstants`, `odota/parser`) — match metadata, replay discovery, constants, and pro-match reference queries.
- **[STRATZ](https://stratz.com/)** — rank-bracket hero matchups, position item timings, and pre-/post-patch meta deltas.
- **[DOTA2 刀塔百科 (`wiki.dota2.com.cn`)](https://wiki.dota2.com.cn/)** — authoritative Chinese Dota 2 mechanics and interaction reference.
- **[Valve Corporation](https://www.dota2.com/) & [Perfect World](https://www.dota2.com.cn/)** — official patch datafeeds, `.dem` replay hosts, and Steam CDN assets.
- **[Dotabuff Open Source](https://github.com/dotabuff)** (`manta`, `d2vpkr`) & **[SteamDatabase](https://steamdb.info/)** — Source 2 `.dem` parsing and per-patch script snapshots.

<sub>A fan project, not affiliated with or endorsed by Valve Corporation or Perfect World. Dota, Dota 2, and Steam are trademarks of Valve Corporation.</sub>

[![CI](https://github.com/qianhaoq/dota2.ai/actions/workflows/ci.yml/badge.svg)](https://github.com/qianhaoq/dota2.ai/actions/workflows/ci.yml)
[![Dota 2 Patch 7.42 / 7.42a](https://img.shields.io/badge/Dota%202-7.42%20%2F%207.42a-c23c2a.svg)](https://www.dota2.com/patches/7.42)
[![DeepSeek Harness Plugin](https://img.shields.io/npm/v/%40qianhaoq%2Fdsh-dota2ai?label=DeepSeek%20Harness%20Plugin&color=4d6bfe)](https://www.npmjs.com/package/@qianhaoq/dsh-dota2ai)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-d6b46a.svg)](LICENSE)
