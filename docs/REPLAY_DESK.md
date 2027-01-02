# Replay desk

The player can arrive with a question or with just a game. Keep the investigation on the same clock as the replay. A reader should be able to challenge an interpretation, move to another fight and come back.

## Try it locally

```sh
npm ci
npm run build
npm run preview:coach
```

Open [the entry page](http://127.0.0.1:4180/?lang=zh&internal=1). The study server uses four recorded PvP traces and PvE fixtures, scripted commentary in four languages and the actual tools, verifier and web routes. No paid model, provider key or client application is needed. Only the sample commentary is scripted. It is outside the production bundle. The normal test server remains `npm run preview:mock`. For live inference configure the provider and storage as described in [the pipeline](AGENT_PIPELINE.md).

- Open [Tidehunter’s report](http://127.0.0.1:4180/r/9091400302?hero=tidehunter&lang=zh&internal=1). Compare incoming damage, then open his purchases. Two sentry orders at 30:04.4 and 30:04.6 must remain distinct. Expand Pudge, click 22:25.0 and open the five-second damage breakdown. The main review stays on Tidehunter.
- Open [Beastmaster’s two Roars](http://127.0.0.1:4180/r/9184670298?hero=beastmaster&lang=zh&internal=1). Pause three seconds before the first command, then run to 20:15.7. Widen to the nearest measured teammate, switch to the tactical map and open the [separate reference game](HERO_STUDY.md). Scrub that example and check the local clock. At 26:44.8, check the selected hero’s boots and then rewind.

- Paste `9100904020 我玩兽王`. Open the evidence at 25:06. The tower has fallen and the damage dealers are split. Look at the casts near 25:19, then compare who can follow at 33:27.
- Open [27:27.4](http://127.0.0.1:4180/r/9100904020?lang=zh&hero=beastmaster&t=1647.4). The attack target and the player's perspective are independent. Check PA at 27:27.3, then step forward a tenth. Sven's Blink comes later. In 3D, drag to orbit, pinch to zoom or use the keyboard and zoom buttons.
- Switch to [Sven at 27:38.2](http://127.0.0.1:4180/r/9100904020?lang=zh&hero=sven&t=1658.2). PA just died. Check whether Scythe landed before Storm Hammer, how many heroes the stun caught and where Sven went after the cast.
- Pause [at 30:29](http://127.0.0.1:4180/r/9100904020?lang=zh&hero=beastmaster&t=1829). Axe has already caught Sven in Call. PA jumps Sky before Axe dies. Rewind to [30:25](http://127.0.0.1:4180/r/9100904020?lang=zh&hero=beastmaster&t=1825). What can the team still change when Beastmaster spends Roar? Compare attacking under silence with changing targets while taunted.
- Compare [33:27.4](http://127.0.0.1:4180/r/9100904020?lang=zh&hero=beastmaster&t=2007.4) with [39:10](http://127.0.0.1:4180/r/9100904020?lang=zh&hero=beastmaster&t=2350). Same target, different reinforcements. Inspect Sven and Sky before playing each clip. Neither this example nor any ordering of topics is required of the agent.
- Paste `9100904020 我玩兽王，最后一波来得及吼幻刺吗？`. A verified clock can take the player to the relevant moment. Drag away before an answer finishes to keep control of the camera. A late answer must not move it.
- Watch [Night Stalker at 4:30](http://127.0.0.1:4180/r/9080127650?lang=zh&hero=night_stalker&t=270). Was his lane partner absent? Check when Witch Doctor died and whether the curse was still ticking. Compare [8:10](http://127.0.0.1:4180/r/9080127650?lang=zh&hero=night_stalker&t=490) with [15:40](http://127.0.0.1:4180/r/9080127650?lang=zh&hero=night_stalker&t=940). Switch to [Slark](http://127.0.0.1:4180/r/9080127650?lang=zh&hero=slark&t=940) and check Shadow Dance at 15:42. A completed cooldown says nothing about silence. [At 7:04](http://127.0.0.1:4180/r/9080127650?lang=zh&hero=witch_doctor&t=424) Witch Doctor's ward uses alone cannot establish vision.
- Open [the Sniper run](http://127.0.0.1:4180/pve?lang=zh&tab=review&match=9142103400&hero=sniper). Inspect the previous boss and the final boss. A percentage refers to the same player's direct damage to that boss. The scoreboard-only example `9139904700` cannot settle a specific survival window.

## Routes and state

`/r/:matchId?hero=beastmaster&lang=zh&t=1647.4` selects an absolute game second. Default language is English. A shared link, reload, language change or player switch does not initiate a paid review. A fresh submitted question takes precedence over a general review. When a verified pause or event matches the shared time, the desk restores its commentary at that exact frame. When actions coincide, a shared moment can carry the chosen public log row, such as [the second cast at 21:58.7](http://127.0.0.1:4180/r/9100904020?hero=beastmaster&lang=zh&t=1318.7&event=log%3Acast%3A835). That row must exist at the shared time. Without it, a matching chapter restores its own verified action. An explicit self-identification can select a hero. If the user submits only the match number on the web, the selection prefers the linked player, then a showcase perspective or the first seat in the parsed roster. The latter is a spectator angle and associates no account with the visitor. A question without a known perspective can still ask for a hero. A fresh bare game submission can start one site review once the replay is available. A saved BYOK key still requires a separate click. When switching languages in the same visit, the desk pauses on the current frame with the selected unit, speed and 3D camera intact. It rechecks the chapter against the new language’s evidence. A reload starts at the shared frame. The submission ticket is single-use. The question stays out of links, browser history state and persistent storage.

- In `GET /api/agent/:matchId/scoreboard`, a missing outcome, elapsed time or numeric statistic is `null`. Score and K/D/A remain ordered tuples with nullable entries. A zero that was present in the source stays zero. Do not use sums of player kills for an absent team score or publish a net worth subtotal as the total of the team.
- `GET /api/agent/:matchId/playback?hero=...&lang=...` projects a stored, name-linked trace from the selected side. It contains the roster, sparse position and stat samples, available status intervals, landmarks and whitelisted log events. The endpoint drops identities and raw trace data. Missing positions or a scoreboard alone cannot open this viewer. A separate report remains available via `view=report`.
- Play runs at game speed. Watching a play zooms the ruler to its evidence window. Replay a finished window from its start or choose **Full game** to expand the ruler at the current position. Use left/right arrows on the slider for tenths of a second, Shift with arrows for five seconds, or select the clock and enter `2727.4` or `27:27.4`. Enter submits. Escape cancels. Nearby stops share a menu on a narrow timeline. Below the clock, the notes stay expanded in chronological order.
- A failed status read retries the existing review with a GET. An interrupted review can be started again explicitly. Internal errors, absent models and unavailable services keep the clock, map and unit inspector accessible even when no new review can start.
- Only a verified reference can establish a stop. Fractional times require the exact corresponding event in the same second. Traces record positions once per second. Short continuous paths are interpolated for display. Gaps, deaths, blinks, TPs and large steps break trails. An event can precede the sampled status indicator. Ground markings, tower bearings, hero pieces and the targeting line are schematic. They cannot establish actual vision, camera direction, map elevation, paths, cast range or reaction time.
- `POST /api/agent/:matchId/chat` accepts an optional `playhead: { time, focus }`. A follow-up reads that selection at send time. The question can be about an opponent without changing the player's seat. Selecting the time beside a question restores both the selected unit and the game clock to tenths of a second. The inspector occupies the reading pane, keeping the map clear. A response clock is checked against tool results from the turn. Previously verified clocks can be revisited without asking again.
- The player page reads public candidates. Only an active coach turn can request a missing trace via `inspect_match_replay` with `fetch_if_missing: true`. Up to two distinct candidates per turn use the existing parse path and its limits. Concurrent requests for a game share the attempt. A wait is capped at 60 seconds. A cancelled reader stops waiting and starts no more work. A shared worker may still finish. Results are scoped to that dossier and seat. No cross-match account memory or provider key is stored on the server.
- For PvE, run snapshots, the final scoreboard and a parsed combat trace answer different questions. An incomplete roster cannot establish a team share or rank. Bot games can show available records. Unsupported custom modes must not inherit a ranked PvP diagnosis.

## Checking a play

### When the free coach is paused

The web player without a local key opts in on the ordinary status GET with `X-Dota2ai-Free-Preview: 1`. Only an empty result can be replaced with a known site credit pause from the in-memory monitor. The read makes no provider request. Existing jobs, cached answers, personal keys and other clients keep their normal paths. Expiry never authorizes a paid retry.

On an untouched board, a verified teaching caption can name a recorded opener with `open_for`, a list of camera hero keys. A seat must have exactly one such lesson. The player pauses on its checked log row. An explicit clock, question, another camera or user interaction takes priority. If a review arrives later, it can direct an untouched board.

The free fight index lists unranked `matchFights` groups in game order when the selected hero has recorded participation and an engagement time. Each group must resolve all the original real-death references on that board. Playback runs from the recorded engagement through three seconds past the last death, within the game clock. The deaths are grouped by time and may span multiple lanes. Missing data leaves individual log categories available. The index never assigns credit or blame.

### One match from different seats

Pick a portrait to read that hero's plan. The clock stays where you left it. Select a line to revisit the decision. In a generated review, the panel uses the coach's surviving role descriptions and only the specific pairings in its verified `watch` list. No role, pairing or judgment is inferred from proximity, a kill or a missing action.

An approved teaching edition can provide separate `<match>.roles.json` notes. Each note is keyed to an exact event in the linked replay. The web playback projection verifies both teams, row reference, time, action, source, target and, for a tower, its lane and team. Missing targets on old traces suppress the affected entries. These labeled editorial notes replace the role panel for that teaching game only. They never enter a prompt or model answer. The panel opens the tactical map unless the selected hero actually has a recording for that instant.

An [example from Sven's perspective](https://dota2.ai/r/9100904020?hero=beastmaster&lang=en&t=1320.1&event=log%3Aitem_use%3A518&read_as=sven) keeps Beastmaster as the reviewed player. An exact published decision can be copied with `read_as`, `event` and `t`. Opening a link or pasting it without a question does not request another review. An unmatched reading falls back to the ordinary replay clock.

### How the coach picks a replay

The agent can return `watch` with up to four decisions in the order it wants to teach. Each entry uses the first reference of a surviving story, finding or highlight, one hero from each side, and nothing else. The reader finds that note's pause in the linked trace. It ignores missing or mismatched directions, retains the full set of notes, and uses the previous opening for older reviews. The camera choice carries no claim about vision, intent or who started the fight.

Select a hero in the lineup to browse their own recorded ultimates, kills and deaths. Changing the unit, comparing the two sides of a play, and opening a published recording are local replay operations. They leave the review on the original hero. A question includes the focused unit and clock at submission. A new analysis of another hero is a separate action.

**This play** compares a single hero’s logged item uses and spells within seven seconds on either side of the cursor. Controlled states have a separate sample clock. For example, open the [22:01.1 exchange](http://127.0.0.1:4180/r/9100904020?hero=beastmaster&t=1321.1&lang=en), then inspect Sven. Mask of Madness, sampled silence and God's Strength are three distinct records. The log cannot tell us when the player first pressed the button. The agent's `hero_track` brings back the corresponding battle log alongside the second-by-second movement, with separate coverage gaps.

The source of a team lead travels with a review when known. Both `match_data_gold_lead` and `replay_gold_log_lead` measure income. `replay_net_worth_lead` measures holdings. Compare the two cores separately before using team income to judge whether one can fight the other. First recorded contact can include an owned unit. Whole-second damage, a TP command and the player's first successful hit cannot establish the same arrival time.

A story beat can cite a timeline interval. When its own clock falls in the first cited interval and a replay event occurred in that second, the player pauses there. It starts at the whole second so the viewer can see both deaths when two heroes fall a fraction of a second apart. An ungrounded cue cannot move the playhead.

In the expanded evidence, the fight shows the opener, the selected hero’s first recorded damage or control (including owned units), deaths in order, and the first structure lost by each team during the fight or in the next two minutes. A tower going down soon afterwards does not establish who caused it. Following an enemy's fight ref preserves that hero's contribution while keeping the team losses on the reader's side.

Open a spell in the event list to inspect its remaining cooldown one second before the cast. Expand the damage sources under a death to see direct hero damage when several heroes contributed. The last ten one-second buckets can include the death second. They exclude the previous life and do not describe a complete assist record. Missing data stays unreported.

## Reading the ten players

`TenBoard` starts with a single local cue, the two rosters and final equipment. The six slots preserve empty spaces and duplicates. Neutral items, enchantments, backpack, Shard and Scepter have separate fields where recorded. A gap in the underlying source must never be silently filled from a future observation. The team comparison uses one scale for outgoing hero damage and incoming damage. Net worth, cumulative income and unspent gold are different quantities. Personnel changes, opening panels, comparing cases and moving the replay do not start a model job.

- The scoreboard can arrive without a replay. If only a trace is available, the projection labels direct damage and incomplete data. A missing accounting source is unknown. Whole-game incoming damage sums mutually exclusive source rows once. Unassigned units stay in the remainder. The by-skill breakdown is a separate view of the same damage.
- Expand a hero to check ordered skills, a time-aligned net-worth plot, support purchases and ward placements. Estimated support cost uses exact-version prices. Timed orders, holdings, uses, ward placements and dewards have separate sources. Transferred items need not be used by their buyer. Two purchases with the same timestamp and distinct log indices remain separate.
- A verified player cue travels with a matching local event from the report. Its link keeps `hero` for the primary review and uses `read_as` for the subject. A regular player note requires the exact same game, language, slot, actor or target, event reference and time. The earlier decision view hides the outcome. A changed event cannot borrow the previous cue. Previously published camera lessons keep their own edit identity.

### From a skill point to a cast

Expand a player in the ten-player report and open skills. Vertical marks show logged casts inside the displayed playback interval. A learning event, a cooldown start or a passive activation by itself never supplies a mark. Only single-body heroes with a confirmed ability and cast log can show it. The row expands to exact cast clocks and any observed hero targets. Selecting one follows that hero and preserves the reviewed seat. When a paused hero sample is older than the selected event it has a separate sample label.

A full board can fetch the spell summary on demand when all its casts carry the same verified hero and spell prefix. This reads the same `audit` evidence as a cited summary. The whole-match count may include actions before the horn. The chart shows the marked interval. A clock in the death count requires the observed target, death citation, log row when known and fractional time all to agree with one board event. It follows that player to the death. A missing or ambiguous record has no jump. A cooldown check half a second before death and no logged cast in the prior twelve seconds do not establish castability or a missed save.

A long review can open with the title of the selected verified play beside its own clock. Expand the reading under the teams to see the complete opening sentence. If a personal note shares an event with a published lesson, both appear at the same frame.

### Read this game's opening

Open a row and select **Lane and rotations in this match**. This on-demand read uses `GET /api/agent/:id/cases?hero=…&lang=…&view=opening` on web and DSH. No knowledge snapshot or language-model call is needed. It stays outside the model's decision-time evidence. The client checks the match, seat and period before displaying the result.

- Select a minute to break down the difference in gold earned by the two lane groups across the map. Select the total to return to 10:00. The first bar contains rewards before the horn. Each comparison excludes passive income, sales and money lost on death. When there is no stable grouping, only the individual record is shown.
- The personal table uses completed five-minute periods up to 20:00. It separates the seven sources of income from death costs. If there are no death-cost entries anywhere in the log, the costs remain unknown. For Meepo and Arc Warden, only the player income table is available here.
- Try [Tidehunter](https://dota2.ai/r/9091400302?hero=tidehunter&lang=en). The lane group had earned 724 less by 10:00 despite earning 148 more from lane creeps. Check the kill and assist column, then his own last hit at 04:17.9 and the casts before he died at 04:21.4. A last hit may be credited to a summon. Open the 12-second sequence to see the sampled HP and jump to Hoodwink’s 04:19.4 cast. That button follows the caster and keeps Tidehunter as the primary review.
- HP comes from whole seconds with an observed living body. A missing sample leaves a gap. The action list includes the player’s own casts and item uses, actions targeting them, casts by recorded damage sources and allied actions targeting those sources. Sources use the preceding 12 completed damage bins, excluding the incomplete death second. An action is listed at its logged time and keeps its own target, if known. This list cannot establish intent, sight or whether a spell connected.
- The 10–15 and 15–20 minute sections use completed periods. They place sampled regions next to objectives, item acquisition and activation. Nearby movements alone do not establish participation.

### Compare two lanes

On [Beastmaster's page](http://127.0.0.1:4180/r/9184670298?hero=beastmaster&lang=zh&internal=1), expand his row and open the lane comparison. The [study rules](HERO_STUDY.md#comparing-a-lane-and-the-next-two-rotations) separate a retrospective question from a decision made during a fight.

- Choose minute 6. Compare the income from that one minute with the running difference. The 05:35.7 death was credited to Puck. The 155 direct damage by Beastmaster in the indicated window is a separate fact. Only this game's timestamp links to its replay.
- Expand the 10–20 minute comparison. In the current game the enemy mid tier one fell at 11:00.5. Beastmaster's recorded position just before that was in the lower river. His next item in the list appears at 11:26.7 and the first activation at 12:18.7. The next tower, at 13:09.8, fell in the top lane. Locations at structure events and minute-midpoint observations have different sampling times. Neither implies participation.
- Switch the reference game. Check that the opponents, item order and timestamps change together. When the same opposing heroes are unavailable, teach the distinction between roles and matchups. The other game's results are background only.

### When a read reaches the limit

A 429 on the build, a pinned death, a citation, a comparison or a study recording keeps the selected clock. The retry button uses the server's Retry-After seconds, then the JSON delay if that header is missing. For multiple citations the longest known delay applies. Without a usable delay the button is immediately available. A countdown never polls and never starts a review. Successful evidence reads stay in the session cache. An unavailable example and a temporarily limited read have distinct states.

### Checking counter items

The website reads `build:<hero>` with `snapshot=live` when a full match report opens, even if no coach text is available yet. The normal evidence cache deduplicates this across the overview and selected deaths. This one read includes the live record's patch gaps. Archived citations still use their stored baseline. DSH and local footage do not request this web feature.

For attack damage, the UI shows only supported choices among Ghost Scepter, Eul's Scepter and Heaven's Halberd in the record's `stop_it` list. It matches the exact enemy and perspective to every logged death. A patch fallback or disagreement about the kill count hides the comparison. The first observed usable slot has to agree with the build clock. The crosses are in event order, with equal spacing. The selected death shows its own window only. An activation does not establish what it blocked.

Expand **Last 5s before death** to select a death. The log covers the five seconds strictly before it, including both participants' casts and item uses and other enemies' actions that explicitly targeted the victim. The timestamps can tie. An ability name or target on its own does not establish a hit or the effect of an alternative purchase. Missing streams, partial windows, multiple bodies or another life boundary can prevent a comparison.

The chart uses the last five whole-second samples strictly before the selected death. Health bars use each hero’s recorded maximum at that instant. Distance requires two live positions sampled at the same second. Missing points remain blank. Clicking a second opens that sample and carries no event reference.

Each row opens the recorded action in the viewer. Step through the sequence without pushing a new back entry each time. The exact event reference distinguishes two actions at the same clock. Starting playback or choosing a different frame leaves the sequence. The log uses the current playback and makes no new model or evidence request.

In a complete match overview, expand prices to compare the full patch costs of each option and your recorded major items. Each row links to the first observed delivery and counts prior kills by that enemy. Tied clocks, ambiguous repeated items and consumed upgrades have no row. An equal total price gives no information about spare gold, existing components, courier availability or whether a different choice would have worked. On older recordings the inventory can list verified held items without assigning slots.

For Eul's, Valve and the knowledge base must agree about a basic dispel on that enemy. The paired clock shows the last recorded cast in the preceding 15 seconds when the count of windows matches the build record. The effect may have ended or been consumed by the time the player died. The check does not decide when to buy or assume the hero could act. The panel shows base durations. Status resistance can change actual durations.

An opened option can link to a [separate practice recording](HERO_STUDY.md#practice-with-counter-items). The menu reads `/api/agent/study/:hero/counters/:foe?omit=<current game>&lang=zh` once for that opponent. It excludes the current match, prefers the same hero, then leaderboard, Immortal and professional play, then higher game IDs. It does not rank by outcome. The label identifies the example hero, tier and patch, including when the recording belongs to another patch. A new tab loads only the selected group via the same endpoint for the example hero with `match`, `item`, `snapshot` and `lang`. The player validates the selected time and edition before displaying it. No hero or game data from this menu enters the current report. Missing groups leave the local comparison intact.

## Playback data

The web and DSH handlers share `/api/agent/:matchId/playback`. Without a wire option the expanded object remains readable for old clients. The web client can request `wire=columns1` and reconstruct that shape before rendering. The overview contains the normal clock, optional inventory intervals and event indices. `segment=40` fetches the measured states for 20:00–20:30 when available, with a boundary sample for interpolation. The segment parameter is a zero-based 30-second index. The client cancels obsolete requests, validates the game, hero and time range and retains up to eight segments per board.

Trace build 6 retains the extractor's additional samples for display. It does not promote derived positions into evidence. Real slots in a sample are separate from a name observed in a held interval. With old data the panel shows only established information. A gap inside a measured segment blocks interpolation. Crossing a teleport, a blink or death also breaks the path. Damage buckets are shown over completed seconds. The event cursor can still point to a tenth. A command does not prove a hit or a disable.

### Lane fronts, measurements and wards

Where the recording has observed creeps, a pair of arrows represents the two leading groups in each lane. The point is the center of the leading cluster. The accompanying two numbers are the counts for the **whole lane**, in the current side's order. An observed empty lane can show a zero. Missing observations have no marker. The recent last-hit log credits a hero and a time. It cannot supply a creep coordinate, infer the position of a wave or prove the player was standing nearby.

Use the tactical map to measure two selected heroes at a common observed time. A missing position prevents a measurement. A live ward can be selected and the replay can be moved back to its placement. A purchase, a placement and a credited removal are separate records. The map makes no claim about what either team could see. Switching between this map and the 3D scene keeps the local playback clock.

## Camera

Open [Sven's cast at 12:41.4](http://127.0.0.1:4180/r/9100904020?lang=zh&hero=beastmaster&t=761.4) and choose 3D. Sven and Axe are far from the selected player. The camera fits their recorded positions to the viewport and turns to put them side by side. The inset locates the shot on the map. At [21:58.7](http://127.0.0.1:4180/r/9100904020?lang=zh&hero=beastmaster&t=1318.7), select each of the simultaneous casts in the event list. The pair, arrow and caption should all switch together.

With structured replay data, the live scene opens in 3D for a recorded action when no dedicated client clip takes priority. An arrow marks a command directed at a unit. A separate control label needs its own record. The wider support view uses a common measurement for both endpoints. A ruler to the target may have a different distance from a table measured from the caster. Distance does not establish reach, visibility or the time a teammate could arrive. Tap the inset to inspect the map and placed wards. A lost WebGL context keeps the selected player, event and time on the map.

For a guided play the camera stays on the chosen location throughout the clip. Selecting a hero hands control back to the player. A death can anchor the camera on the last recorded location while the piece disappears. A faint piece marks a screen overlap. It says nothing about invisibility or team vision. A low plinth marks a recorded tower loss.

## Local models

Choose 3D, pick a hero, then use **Local GLB** below that hero's items. **Restore piece** removes the model. This optional preview is scoped to the open replay. It survives switching between map and 3D. A reload, a new seat or a new replay discards it. The browser reads the file directly. There is no upload, URL fetch, persistent storage or sharing of model bytes. The same sampled position drives either representation. A model's orientation is decorative.

For a model you have permission to use, bake one pose and export a static GLB 2.0 with Y up. Use triangles, separate tightly packed attributes, float positions and optional float normals and UV0. Bake colours to a base colour or embedded PNG. Disable skins, morphs, animation, extensions and compression. Keep the file under 6 MiB with at most 60,000 vertices, 60,000 indexed triangles, 32 primitives and 96 nodes. A piece can use up to eight embedded base-colour PNGs with 2,097,152 pixels combined and no side over 2048. A rejected file leaves the last usable piece in place.

[Valve's workshop](https://www.dota2.com/workshop/requirements?l=english) lists per-hero reference material, for example [Beastmaster](https://www.dota2.com/workshop/requirements/beastmaster). Check permissions for the intended use, including the [Steam Subscriber Agreement](https://store.steampowered.com/subscriber_agreement/?l=english). A workshop download alone does not establish permission to redistribute models through a website. No game model pack is bundled here.

For comparison, [harjeb's viewer](https://github.com/harjeb/dota2-3d-replay) separates replay extraction from model and map calibration. [Dota 3D](https://github.com/aivv73/dota3d-replay-viewer) pairs client-side replay parsing with versioned terrain data. The desk uses the existing server-side projection. A different patch's terrain cannot establish the location of an obstacle in this game.

## Optional client footage

### Released camera pairs

Try the [two perspectives at 30:32.9](http://127.0.0.1:4180/r/9100904020?hero=beastmaster&t=1832.9&film=phantom_assassin&lang=zh). This free teaching example contains six plays and eleven silent camera cuts. The recordings came from the Dota client playing the original match. Only the mid fight has recordings from both teams. The other camera pairs show teammates. The edited notes are identified separately from generated analysis and attached only at a matching log event with the same caster, target, action and ordered cameras. They never enter a prompt. The overview and key plays come from the verified review. To examine a different choice, select the other camera during playback or when paused. A link with `film=<hero>` must also have a clock inside the released scene.

The web image contains only published, de-identified teaching edits under `lessons/`. The game's audiovisual content belongs to its respective owners and is excluded from the code license. See [Valve's video policy](https://store.steampowered.com/video_policy). No game models, textures, voices, music, source recordings, raw demos or player identifiers belong in this directory. Keep the videos available free of charge.

On a media workstation, keep the operator manifest and input files together **outside the checkout**. Check the real game clock throughout each window, split at every interruption, and remove player names (including hover popups), chat and personal details before approval. The script checks each input hash against this approval. It cannot make a privacy or permission decision. These are example values for the format.

```json
{
  "schema": "dota-cameras/v1",
  "match_id": "9100904020",
  "approved_for_public_review": true,
  "identities_redacted": true,
  "sources": [
    {
      "hero": "beastmaster", "file": "observer-a.mp4",
      "sha256": "<hash of the approved file>",
      "windows": [{"from": 1819, "to": 1850, "offset": 0}]
    },
    {
      "hero": "phantom_assassin", "file": "observer-b.mp4",
      "sha256": "<hash of the second approved file>",
      "windows": [{"from": 1819, "to": 1850, "offset": 15}]
    }
  ]
}
```

Save the successful review response and playback response for the same match, hero and language. Run this in the checkout with FFmpeg (libx264) and the development dependencies installed.

```sh
node scripts/prepare-replay-films.mjs /private/cameras.json /staging/edits /private/review.json /private/playback.json
```

The command resolves the same decisions as the web reader. It intersects the available recordings around each decision, preserving the cited actions. If one source has a gap, only continuous sources can be used. A manually checked teaching edit can instead supply `"moments":[{"at":1832.9,"pair":["beastmaster","phantom_assassin"]}]` in the operator file and omit both response arguments. No source can be selected by a URL or model-supplied path. The output has a final `<matchId>.json` and only silent, bounded H.264 edits named by SHA-256. Check both ends, all name overlays and the focus of each edit before release. Mount the released directory read-only via `DOTA2AI_REPLAY_FILMS_DIR` to replace the packaged catalog.

The playback response exposes the available game windows, camera hero keys, digests and optional localized notes. `GET /api/agent/:matchId/film/:hash.mp4` verifies the listed digest and supports byte ranges. An unmatched clock, bad camera or unavailable video leaves the tactical replay usable. It never queues a render or spends a model call. A new game without cleared camera recordings has the map and 3D reconstruction only.

### On-demand cuts from a single recording

The site cuts a short clip from an approved existing spectator recording. A `.dem` or a trace alone has no video stream. This version does not start Steam, run Dota, automate a spectator camera or turn arbitrary match IDs into new recordings. The DSH/local map also works without the clip service.

To enable cuts, provide an operator-owned, read-only directory **outside the repository and static roots**. Use only recordings cleared for public review with all identities and chat redacted. No private accounts, credentials or game-client process belong in the web service. The manifest is a trusted operator attestation. The encoder cannot verify consent, redaction, match content or the clock visually.

1. Install FFmpeg with the VP9 encoder, or build the optional image using `docker build --build-arg WITH_REPLAY_CLIPS=1 -t dota2ai:clips .`. The default build omits FFmpeg.
2. Mount the directory read-only, accessible to the runtime user. Set `DOTA2AI_REPLAY_CLIPS_DIR` to its absolute path. `DOTA2AI_FFMPEG` optionally selects the executable. Leave the directory unset to disable the endpoint.
3. Supply regular files `<matchId>.mp4` and `<matchId>.json`. Use a continuous 1× mapping for each window. Start a separate interval after every pause, speed change, camera cut that skips time, or seek. Split or omit material that cannot be aligned. Publish the manifest last.

This example uses a hypothetical cleared recording. All times are in seconds.

```json
{
  "schema": "dota-client/v1",
  "match_id": "9100904020",
  "approved_for_public_review": true,
  "identities_redacted": true,
  "windows": [
    {"from": 1635, "to": 1661, "offset": 52.5},
    {"from": 2500, "to": 2520, "offset": 125}
  ]
}
```

The first game second in a window corresponds to `offset` in the source video. For this example 1647.4 maps to 64.9. Check alignment near both ends against combat log events before approval. Match numbers are canonical strings. The JSON is at most 32 KiB and contains at most 256 ordered, non-overlapping game windows.

The playback response exposes only window boundaries. Same-origin `POST /api/agent/:matchId/clip` takes `{"from":1641,"to":1654}`. Only intervals of 1–24 seconds fully inside one window are accepted. Output is a silent, metadata-stripped VP9 WebM with a maximum frame size of 1280×720. No client-supplied source path or URL is accepted. The server allows two encoders per process, enforces request limits, kills an encoder after 45 seconds or on disconnect and removes its temporary directory. Clients reject time mismatches over 150 ms and return to the map on error. Monitor failures separately from unavailable traces.

## Verification

The [independent study deck](../evals/coach/README.md) distinguishes evidence coverage, blind evaluation and transfer to a new decision. Offline examples are useful for checking interactions and reference integrity. They cannot measure model improvements.

```sh
node scripts/eval-coach.mjs
node scripts/eval-pve.mjs
npx tsc -p evals/coach/tsconfig.json --noEmit
npx vitest run src/studio/playback.test.ts src/utils/coachStudy.test.ts src/utils/replayClips.test.ts src/utils/coachBlind.test.ts src/utils/coachMaterial.test.ts
node scripts/eval-coach-blind.mjs read ../first-read
npm run test:e2e
```
