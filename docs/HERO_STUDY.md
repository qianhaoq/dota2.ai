# Replay studies and coach comparisons

The [replay desk](REPLAY_DESK.md) uses evidence from the current match to explain a play. If the same version has a study for this hero and role, the coach can open other games as examples. The two clocks are independent. A reference can make a choice easier to understand. A win in a different game cannot prove that the choice was correct here.

[Per-hero coverage and retrieval checks](research/hero-study-7.42a.json) · [Chinese viewing questions](research/hero-notes-7.42a.json) · [Acceptance notes](research/review-acceptance.zh.md)

## Study coverage

| Measure | Verified count |
| --- | ---: |
| Heroes | 128 |
| Distinct games | 303 |
| Ranked / professional games | 297 / 6 |
| Hero and match pairs | 1,421 |
| Ranked with a contemporaneous leaderboard observation / individual Immortal / pro | 740 / 621 / 60 |
| Full trace reads | 384 |
| Five-minute segments including the last partial interval | 2,887 |
| Recomputed action references / eligible for retrieval | 28,786 / 25,055 |
| Active ultimate records in the deep reads | 7,672 |
| Links to contrasting decisions | 1,137 |

Snapshot `s1-f42d571d089623bbf28d` uses patch 7.42a and the repository hotfix boundary `2026-12-09T23:40:16.000Z`. Each hero has 10–16 different matches, including three deep reads. The same replay may contribute seats for several heroes. A second window, a different role label or a reparse adds no games. See [the immutable index](../lib/data/reference/data/study/s1-f42d571d089623bbf28d/manifest.json).

The ranked sample covers a short period on 1 January 2027 UTC. Most recent matches were recruited to permit prompt leaderboard checks before that observation became stale. The six professional games came from one server cluster. This is a small, deliberately selected sample. Avoid population win rates, a universal item timing or causal conclusions. The same player might contribute multiple games. There is no account history with which to measure that overlap.

## Admission and full-game study

1. Discover public ranked matches and eligible leagues through [OpenDota](https://docs.opendota.com/). A match average can find a candidate. It cannot qualify a player. Check the actual seat, hero, lobby, mode and team. An individual `rank_tier` of 80 qualifies for the Immortal group.
2. For the leaderboard group check the same public participant, a positive `leaderboard_rank` and individual rank 80 from the end of the game through one hour afterwards. Save the evidence type and observation time. The game server cluster does not establish a leaderboard region. The label describes this observation only. Do not impute historical ranks from today's profile.
3. Keep league games separate and check the game’s league ID plus a `professional` or `premium` tier. Fetch the matching Valve or Perfect World replay without redirects. The private worker streams the extraction. Retain anonymized facts outside the worktree. No account ID, player handle, history, chat, download URL, replay salt or credential belongs in the study.
4. Split **by game** before selecting examples. Match ID modulo 31 equal to 0 goes to the blind set, 1 to development and all other residues to the reference pool. Do not supply hand-picked demonstration fixtures as corpus input. Only eligible seats in the reference split enter counts, examples and role statistics. The development Beastmaster replay is deliberately outside the library.
5. [Compile](../scripts/hero-study-compile.mjs) each hero with leaderboard games first, then Immortal supplements. Require at least ten ranked games and at most twenty total. Use at most two league games. Order and filter based on evidence and role coverage. Choose three distinct games, preferring a comparable pair with different builds and a contrasting outcome when available.
6. [Read the full trace](../scripts/hero-study-read.mjs) through the ancient. Cover the entire game with contiguous time windows. Include the available pregame ledger, leveling, items, farm, objectives, ward attribution, positions, damage and deaths. A forward scan selects recorded actions throughout the game. Deep reads additionally enumerate eligible manual ultimates. Keep the prior conditions, action, later events and recorded costs separate. Compare alternate decisions from different games. Keep unknowns explicit.
7. The [auditor](../scripts/hero-study-audit.mjs) checks evidence types, public fields, counts, disjoint splits, versions, entire time coverage, ultimate records and resolvable event anchors. With private inputs it replays the transformations and verifies the indices against the logs. [Viewing notes](research/hero-notes-7.42a.json) give each hero a three-game comparison and a decision to replay in each game. Each lesson traces the lane, mid-game route, purchase sequence and an alternative to test. The [cue checks](../scripts/hero-study-cues.mjs) resolve all 5,137 time labels counted once per page. These checks validate the points in time. They cannot establish a player's intention or independently grade a suggestion. They do not supply match evidence to the agent.

A full read here means processing a recorded game's entire structured replay. This release has no claim of 384 human VOD reviews. Missing camera footage, fog, paths taken between position samples and team communication remain unknown.

## Practice with counter items

At [37:36 in Tidehunter's 7.42a game](https://dota2.ai/study?hero=tidehunter&match=9184713200&lang=en&item=heavens_halberd&vs=ursa&at=37%3A36.0&edition=s1-f42d571d089623bbf28d), stop before the disarm. Check who took Abyssal Blade. Step to the use and then the end for Ursa's next input. The action buttons take you back to the events. Nine uses against Ursa have a question and an answer in four languages. Every note is bound to the observed actors, targets, action references and clocks.

The [extractor](../scripts/hero-study-defenses.mjs) checked the admitted seats against their original, private reels and the structured reports. In this edition 581 activations by 75 heroes have 695 links to 117 distinct enemy heroes in 446 groups. A group is one user, match, item and opposing hero. The item has to be in the user's inventory. Eul's and Heaven's Halberd need an explicit enemy target. Ghost Scepter is a self-use. Its links identify sources of incoming damage in the previous two complete one-second buckets, excluding the one containing the activation. More than one source can precede it. These links cannot establish intent, net damage prevented, a successful dispel or a better purchase. Equal clocks have no internal order.

The web build checks each group against the edition and keeps the observed seconds from four seconds before the action second through eight seconds after it, clipped to the game. An item study has its own clock and source match. It never enters coach retrieval or changes the three full reads. To verify the public archive with the same private inputs, run

```sh
node scripts/hero-study-defenses.mjs --reels "$root/reels" --check docs/research/hero-defenses-7.42a.json.gz
node scripts/hero-study-web.mjs
npx vitest run src/utils/heroStudyDefenses.test.ts src/study/cues.test.ts
```

## Coach tools and validation

The tool call for the [example](http://127.0.0.1:4180/r/9184670298?hero=beastmaster&lang=zh&internal=1) is `match_baselines` with this input.

```json
{"kind":"situations","hero":"beastmaster","at":"20:15.7"}
```

- [Context](../lib/agent/study/context.js) is rebuilt from the linked trace. The normal clock can round a sample back by half a second. The latest usable position is strictly earlier than the cut even with that error. Wealth carries its own observation time. Only completed minute records, earlier actions, active controls and items known by then may affect the query. `after:true` can include tied actions. Both sides of a comparison use the same measurement policy.
- The role estimate uses the first ten minutes. No role comparison is made at or before 600.5 seconds. Missing data can remove a dimension or an entire comparison. Ambiguous multiple bodies have an economy-only path for Meepo and Arc Warden. A held item belongs to the seat. It cannot identify which body cast a spell. Positions never establish vision.
- [Ranking](../lib/agent/study/lookup.js) requires exact release, hotfix, hero, role and phase, then excludes the current match entirely. It weighs elapsed time, level, health, distances to both sides, relative spacing, economy, map region, observed control, possessions and recent team-relative actions. It uses a single best result per game, prefers leaderboard records among similar states and offers at most three distinct examples. A professional example can fill a remaining place. The optional numeric cosine comparison is an offline experiment. There is no remote vector database.
- The future action, damage, next item and eventual result are hidden from ranking. Action labels and effects belong in the retrieved record. [Role summaries](../lib/agent/study/profile.js) are recomputed from the other qualifying ladder games and expose their denominators. Never estimate a sample frequency with the three deep reads.
- The response has `background_only: true`. It cannot supply local references or `kb_verified_facts`. The model may select an ID using `comparisons` in `submit_review`. Binding requires a verified local fact, one disclosed time, a complete tool result still visible to the model, the right match, hero, version and an exact reconstruction of that returned case. Names, labels and evidence are resolved on the server. An invalid comparison drops independently of the primary review. The standard verifier stays enabled.
- The reader calls `GET /api/agent/:matchId/cases?hero=beastmaster&lang=zh&at=1215.7`. To open a cited example, also supply `snapshot`, `case_id` and `after`. The same lookup must still return the ID. The ID alone cannot select another game. An unbound lookup lets a player explore the local decision and is labelled separately from a coach citation. A missing or retired shard yields an unavailable state. The reader never silently substitutes a newer citation. The reader-only map of the other game has its own time control and gives no new input to ranking.
- A repair that omits the optional comparison field can keep a selection made in the first submission. Its original visible results must contain both the case and the timed event. The final verified local evidence must still reference that event at its observed clock. An explicit replacement list, including an empty list, takes precedence. Only citations aligned to a navigable local stop appear in the report index. The other game is fetched on expansion.
- The optional player step receives display labels and up to two nearby observations, one before and one after the action within four seconds. Both must involve the same seat. Ties, missing targets and area effects do not establish who was hit. The ten-player packet never becomes primary review evidence.
- `players` belongs to the same admitted review. Each cue is anchored to an action by or on its hero. A repaired draft can replace a cue only after verification. A verified cue omitted by the repair survives. If seats are still missing, the hosted service can make one bounded completion for those seats, with only those local rows and their format. No player history or generated prose goes into this request. Set `DOTA2AI_FILL_PLAYER_NOTES=0` to disable the additional step. It shares the review's model, step cap and deadline (30 seconds maximum, reserving five seconds to save the primary). Missing evidence, an invalid cue, a full budget or an error cannot be turned into a claim. `usage.stages.players` counts the optional step, usage and accepted cues. The shared key contains the match, language, model, prompt, build, snapshot and dossier digest. Concurrent local callers can join the pass. A later status read can fill missing notes for another server with the same digest, without re-reading the trace or starting inference. Personalized and BYOK inputs bypass the shared batch. Selecting, expanding or sharing an event has no billing path. The external replay tools project optional `players` and `comparisons` without raw internal event handles.

## Comparing a lane and the next two rotations

Use `match_baselines` with `{"kind":"lane_examples","hero":"beastmaster"}` for a **post-match** comparison. Optional `against` requires that enemy to be among the detected laners in both games. The [lookup](../lib/agent/study/lanes.js) requires the same patch, hotfix, hero and inferred role. It excludes the match itself, prefers shared opposing laners, then a similar lane size and a leaderboard seat. At most one pro example can fill a remaining place. It never searches by who won, who died or what they bought. If the opposing heroes differ, the interface says so. No position match or reliable lane means no comparison.

The tool returns external background. A coach checking the local claim still needs local replay tools. The browser and DSH can request `GET /api/agent/:matchId/cases?hero=beastmaster&view=lane&lang=zh`. This path recomputes the current lane from the trace for a side-by-side view. It accepts neither a decision time nor a stored citation. Use `kind=situations` for an actual decision and a citable action. The latter only receives [prior development](../lib/agent/study/development.js) **after** ranking. At a cutoff no earlier than ten complete minutes, it can recover the skill and item path, two five-minute trade windows and the first recorded exchange involving this hero between 5 and 10 minutes. A position sampled between two last hits cannot establish how many creeps the player could have taken.

| Question | What to read |
| --- | --- |
| Who played the lane? | Keep the identified members fixed. Show the two lineups, their last hits at 5 and 10, denies, observed levels and trade opponent. Mark uneven numbers and ambiguous positions. |
| When did income split? | [Reconcile eleven periods](../lib/agent/study/minutes.js) with cumulative minute differences and both teams’ 5 and 10 minute totals. Entry 0 covers pre-horn rewards. Later entries use half-open minutes. Income follows the laners across the map and excludes the opening purse, passive income, sales, purchases and death deductions. |
| What happened in that exchange? | Separate the killer from direct damage, spell targets and later assists. Death, cast and item clocks may be finer than a damage bucket. Preserve real gaps in the first seven observed levels. A linked ability, an innate or a missing sample cannot add a point. |
| Where did the next item go? | Show first possession and first recorded activation. In completed five-minute blocks from 10 to 20, line up farming sources, sampled regions, building losses and Roshan with the item's timing. The position by an objective is the last available sample just before it. A teammate may have taken that objective elsewhere. |

Each of the 1,421 admitted seats was re-queried against the other games. The [audit](../scripts/hero-study-audit-lanes.mjs) found 1,266 side-by-side results and 155 explicit gaps. Among first hits, 254 shared a lane opponent, 34 had the same set of enemy laners. Of the 1,266 local openings, 1,183 had the specified exchange, 533 had a victim’s lane last hits on both sides of the death within the permitted window. This measures availability. A reader still has to judge transfer to the game at hand.

## Web reader

[Open Tidehunter in match 9184640052](https://dota2.ai/study?hero=tidehunter&match=9184640052&lang=zh&play=9%3A25). The web reader is also linked from the navigation menu and each expanded player row in a match. Each row links out to the studied patch, even if the original game has no eligible comparison. The in-match coach still requires an exact patch, hotfix, role and compatible decision context. Closed intervals in the reader describe games in retrospect. The retrieval tools never read the web extracts or the editorial copy.

- `GET /api/agent/study/:hero?lang=zh` returns the selected book, its audited examples, a search index of names and compact facts. The original Chinese text is collapsible for readers using English, Russian or Spanish. Missing lane groups stay unknown. A comparison requires a known lane for both games and the same position. Opponents shared by the two lanes are preferred.
- `GET /api/agent/study/:hero/plays/:reading?snapshot=…&lang=zh` is requested when opening an annotated clock. The server checks the active edition, article, file digest and focus seat. A disabled library, stale revision or other game cannot open the diagram. Both endpoints use the normal read limiter and make no model requests or replay downloads.
- The diagram uses the 3D renderer with a tactical map fallback. Playback begins up to one second before the cited action and pauses on it. The next press plays the outcome. Players can inspect any seat, change views or rewind up to four seconds. At 09:25.6, for example, the event log records Ravage. The position and health sample is from 09:25. Possession intervals carry no slot or cooldown information. These short windows cannot establish vision.
- `npm run build` and `npm run start:dev` run the [web exporter](../scripts/hero-study-web.mjs). It checks the notes, public fields, hero order and timestamps against the committed excerpts. It writes 384 compressed articles with 5,137 distinct clock labels counted within each article. Files live in `study.local` outside the static root. The production container receives the split excerpts and notes, with no raw match archive. Restart the server after replacing the edition. A missing index leaves the scorecards and charts readable.

The question above the three featured games is shown only when each article’s game and main clock agree with the set of exercises. Selecting a different time hides that question. The separate position exercise can describe another situation in the same match. The 3D view uses local hero standees on observed positions. It keeps missing coordinates unknown.

The [current game's opening](REPLAY_DESK.md#read-this-games-opening) is independent of the example index. Its lane groups, earned-income bars and five-minute intervals use the same source definitions. The current game's clocks can open a local recording even when study retrieval is off or the versions differ.

## Offline teaching guide

The [compact reading index](../scripts/hero-study-catalog.mjs) aligns three annotated games at a chosen lane minute. Open `catalog.html#sand_king/lane/m7` and select a bar or use the arrow keys. The three charts share a scale. The bar shows a cumulative difference, the line below it decomposes the **single minute**. Pick the bar again to return to the 10-minute summary. Of the 384 readings, 368 have an identified lane and a complete minute ledger.

For two readings of **one** match, try `catalog.html#sand_king/lane/m7/9184626878/queen_of_pain`. Check the HP trades against both heroes' skill orders, denies and last hits. In the next tab, compare who left lane, what they bought and when they first activated an item. Both players must have an annotated page, identify each other as laners and agree on all seven income categories in every period with opposite signs. There are 61 such pairs from 37 games covering 78 heroes. The person on the other side may play a different role. This view is separate from the same-role comparison **between** matches below.

The guide is a separate Chinese research document. It offers 384 individual lessons, 128 three-game exercises and a lineup with equipment for each included match. Start at `#warlock/9184615849/lane/5:14/practice` to pause before the hook. Use `#warlock/9184615849/lane/m9` to inspect a different minute or `#warlock/9184615849/lane/ten/5` for Axe’s loadout. The other nine players provide context. Only separately admitted hero and game pairs count as examples.

To find a matchup in the other eligible games, open `#sand_king/vs/queen_of_pain/2`. This selects two position-two openings against Queen of Pain. The picker uses the opposing laners from the ten-minute ledger. A hero who rotated in can appear in the events without entering the opponent list. It offers an exact position filter, keeps games from other roles separate and shows the sample denominator. Follow a point or item to the hero's seat in that match, then go back to restore the same query. Across 1,363 classified openings, 10,568 generated skill and item links were checked for the correct game and seat and a clock within the match. The full archive supports every jump. The excerpt edition identifies times it cannot draw.

In the full edition, `#sand_king/vs/queen_of_pain/2/07:50` aligns the two clocks. Move forward ten seconds. The hero levels and HP bars use that whole-second observation. A listed teammate is the closest other sampled ally to that opponent. Neither proximity nor an HP bar establishes visibility. Items reflect the recorded possession intervals. The preceding ten seconds of actions use a half-open interval. The two games share no observations. This format is available for 84 heroes in 137 combinations of hero, role and lane opponent. The 163 possible pairings can reuse a match and are not independent trials.

The [ten-second chart](../src/studio/studyMinute.ts) is under each selected lane minute. In a transition period it follows all ten players across the map. Read `#warlock/9184615849/lane/m6/s1-1` for Chaos Knight at 05:10–05:20 or `#sand_king/9184626878/mid/p17/s1-3` for Sand King at 17:30–17:40. The chart preserves separate credits at the same tenth, including hero and illusion rows. A summon kill may contribute to the running total without a row. A skill and a last hit sharing a timestamp do not identify a causal connection. Hero damage uses whole seconds, separately from the cast timeline. The excerpt edition omits these controls because it has only partial action and damage coverage.

The checked-in [diagram excerpts](research/hero-frames-7.42a.json.gz) cover the cited times with up to four seconds on either side. These are one-second observations from 191 distinct games. The guide can also read a **private** full-duration archive covering all 303 games. Keep the archive outside the repository. The exporter verifies the match, hero order, study, end time, hashes, full and excerpted positions, actions, damage and the ten-player summaries. Local icons are optional. If used, point `--icons` to a local directory containing `items/*.png` and `abilities/*.png`. Omit that argument to use labels without a local icon collection. No live network connection is needed to read either version.

## Reproduction and release

With installed dependencies, verify the checked-in snapshot and build the offline guide without an API key. The notes are specific to the named snapshot.

```sh
node scripts/hero-study-audit.mjs --report /tmp/hero-coverage.json
node scripts/hero-study-atlas.mjs --notes docs/research/hero-notes-7.42a.json --out /tmp/hero-study.html
```

To also generate the compact index, use a **new directory**. This command creates the directory, reads the versioned Chinese notes, checks the snapshot, and writes the linked guide, index, local portraits and audit data. The index opens from disk. Keep the folder together. Add `--reels /private/reels --icons /private/icons` to include full recordings and local icon files. Without the full recordings, skill and item links select the matching section. Cited times still open the excerpts.

```sh
node scripts/hero-study-catalog.mjs --out /tmp/replay-reading-7.42a
```

Use a private directory outside the repository for collection. The paths below are placeholders. These commands describe incremental batches. A single batch need not fill the library. `--limit` bounds attempted games. Without a positive limit the collector previews candidates. `--reserve` preserves a request allowance and must be at least 400. Leave enough quota for the application. Never direct a public client to the worker.

```sh
umask 077
root=/private/replay-study
extract=/private/bin/dota-extract
node scripts/hero-study-collect.mjs --out "$root/ranked" --extract "$extract" --pilot --target 10 --rank-target 3 --limit 5
node scripts/hero-study-collect.mjs --out "$root/ranked" --extract "$extract" --target 10 --rank-target 3 --limit 10
node scripts/hero-study-collect.mjs --out "$root/league" --extract "$extract" --pro --target 1 --limit 2
node scripts/hero-study-compile.mjs --input "$root/ranked" --input "$root/league" --report "$root/build.json" --out "$root/stage"
node scripts/hero-study-audit.mjs --input "$root/ranked" --input "$root/league" --root "$root/stage" --report "$root/audit.json"
```

Use `--pilot` on both compiler and auditor for the five-hero trial. If any hero is incomplete, the compiler reports pending IDs and returns 2 before writing a pointer. Supply the current build report via `--audit` when resuming collection against accepted counts. For mixed versions, specify `--release` and `--hotfix`. Keep the compiler version tied to the serialized schema. Never modify an existing immutable shard. The published directory contains `current.json`, a manifest and one gzip shard per hero. The loader verifies hashes before use and retains at most 24 hero shards. DSH packaging runs the audit and includes only the active snapshot’s manifest, pointer and declared shards.

To repeat the lane and diagram checks against the **same private inputs** as the current release, run the following in the worktree. The final command writes a local document with full-duration diagrams. For a different snapshot, prepare new notes, pass its staged root to each script and write new excerpts with `--out`. Never reuse a lesson against another match.

```sh
notes=docs/research/hero-notes-7.42a.json
node scripts/hero-study-audit-lanes.mjs --input "$root/ranked" --input "$root/league" --report "$root/lanes.json"
node scripts/hero-study-frames.mjs --input "$root/ranked" --input "$root/league" --notes "$notes" --check
node scripts/hero-study-archive.mjs --input "$root/ranked" --input "$root/league" --out "$root/reels"
node scripts/hero-study-atlas.mjs --notes "$notes" --reels "$root/reels" --out "$root/study.html"
```

## Testing retrieval without model calls

Use `--split development` on the original inputs while iterating. After freezing a snapshot, use a separate blind directory. This example creates a private key and an offline ballot in separate files. The ballot excludes rankings, method names and match IDs. A reviewer can export the JSON after scoring the deduplicated choices.

```sh
node scripts/hero-study-collect.mjs --out "$root/blind" --extract "$extract" --holdout --exclude "$root/ranked" --exclude "$root/league" --limit 20
node scripts/hero-study-eval.mjs --root "$root/stage" --input "$root/blind" --split blind --report "$root/run.json" --cards "$root/cards.json" --ballot "$root/blind.html" --key "$root/key.json"
node scripts/hero-study-eval.mjs --root "$root/stage" --input "$root/blind" --split blind --ratings "$root/ratings.json" --report "$root/graded.json"
```

Use the exported filename in place of `ratings.json`. Keep the input, seed and snapshot fixed. Judge whether the clip gives a usable comparison for a player under similar pressure, health, control and equipment. Missing critical evidence or a misleading comparison scores 0. Scores are averaged by game. A zero for the no-retrieval arm only describes the absence of external clips. It says nothing about the quality of an unaided review.

The first masked round was exploratory. Confirmation used `s1-92e9a5ab831c9672c491`. Replaying it with `s1-f42d571d089623bbf28d` preserved the assignments and all masked examples after normalizing the snapshot identifier. These are the original ratings, with no additional independent votes. After changing index coverage and spacing on development games, the frozen confirmation run used 18 additional games, 142 seats and 409 decision queries. The default returned 361 comparable-by-filter lists and all 361 first hits reopened. There were 48 empty results with no eligible candidates under these filters, 142 refusals at an early clock, 142 future-mutation checks and zero detected cross-game leaks. A human may still find a technically eligible result unhelpful.

For the 36 sampled decisions both ranking variants offered a useful top hit in 19 and a useful top three in 21. These are the implementer's masked judgments. There was no independent human rater or live-model comparison. Keep the simpler search until a new, disjoint evaluation demonstrates an improvement. The [acceptance report](research/review-acceptance.zh.md) records examples of failure, costs and rollback.
