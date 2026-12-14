# Checked Puppet King runs

[Back to the hub](MIDWAY.md) · [Playbook](https://dota2.ai/pve?lang=en&tab=points) · [Example data](../lib/data/midway/clears.json)

The December 14, 2026 check covers **13 distinct N5 wins**. Of 52 hero slots, 49 had an attributable opening souvenir within the first minute. Those examples cover all 31 heroes. The other three slots still count for team identity. We selected wins to cover the roster, so this set cannot estimate win rates, rank builds or show that a particular choice caused a win.

## How to check a run

1. Use the table to open the public scoreboard. Verify the ID, event mode and lobby, four distinct event heroes, their player slots, start time, duration and win. See [the projection](../lib/agent/midway/match.js). Numeric difficulty in this dataset comes from the replay. The site requires the same win, start, duration and all four slot and hero pairs to attach that difficulty to a review.
2. While Valve retains the demo, get the match replay only from a Valve or Perfect World replay host. Use [replayUrlIsFor](../lib/matchReview/replayIngest/discovery.js) with the requested ID. Reject redirects. Compare the SHA-256 of the compressed bytes with the table. A public scoreboard can outlast its demo.
3. Decode the stream according to its signature. We used [Manta v1.5.2](https://github.com/dotabuff/manta/tree/v1.5.2) offline. Check the match ID, game mode 19 and winning team 2 in `CDemoFileInfo`. Check `CDOTAGamerulesProxy.m_pGameRules.m_nCustomGameDifficulty = 5`. For these runs, nine Cogliacci ability entities had `m_iLevel = 5`. Check the final `boss_cogliacci` death against the reported duration in whole seconds.
4. Use `DOTA_COMBATLOG_GAME_STATE` value 5 as time zero. Times in the guide are game-clock seconds, rounded for display. Take the first three non-recipe, non-event-currency item purchases per hero from `PURCHASE` (exclude `item_recipe_*` and `item_dark_carnival_*`). For the longer list include event store items, antiques and any purchased items present at the end. An assembled item can be missing from the purchase log.
5. The boss section starts with the first `DAMAGE` event between Cogliacci and any hero on the team, in either direction. Use at most the first four identifiable hero ability casts for each hero from that point. A cast may target a teammate or a summon. A missing cast log says nothing about whether a skill was used. The times under the diagrams refer to specific logged events. No player coordinates are inferred.
6. Use [OpenDota](https://www.opendota.com/) for the skill sequence and six end slots. Join [Midway Stats](https://midwaystats.com/) souvenir timelines on the same ID, start, duration, all four heroes and slots and any known results. Verify souvenir keys against the hero pool and relic classes in the demo. The community timeline attributes the relic to a player. Class presence alone cannot do this. Retain an example only when its first recorded souvenir is earlier than 60 seconds. Later entries are displayed separately.
7. Store only the match facts and hero keys in the versioned data. Omit account identifiers, player names, chat and raw replay files. Run `npx vitest run src/utils/midwayPractice.test.ts` to check coverage, reference keys, timestamps and missing-field behavior. Check the original demo again for changes to a cited observation.

## Replay fingerprints

The links open public scoreboards. The SHA-256 values identify the original compressed files. A hero marked with * lacks a verified opening.

| Match | Duration | Heroes in slot order | SHA-256 |
| --- | --- | --- | --- |
| [9141280800](https://www.opendota.com/matches/9141280800) | 40:19 | Marci, Kez, Dazzle, Techies | `31d3b43f118f7b7443903ebf42ad204cfe5d4b6e45d2144e29959b833b81c144` |
| [9141865500](https://www.opendota.com/matches/9141865500) | 48:35 | Timbersaw, Invoker, Bex & Bogg, Spirit Breaker | `82e69fbf264e829765c7ab05df12e45a498340fb0c27516cc6c3922ecfe61102` |
| [9141929300](https://www.opendota.com/matches/9141929300) | 43:42 | Hoodwink, Venomancer, Ursa, Mars | `d07027304d7868d64f3ae75beb0ebb845845b89647dd8994ca7e551028039f44` |
| [9141939100](https://www.opendota.com/matches/9141939100) | 43:47 | Spirit Breaker, Dawnbreaker, Dark Seer, Muerta | `2228be744f8c13117c3b05ea8b1eb4185a77d684af177db8515d9cf24f298415` |
| [9141969000](https://www.opendota.com/matches/9141969000) | 45:32 | Bex & Bogg, Ursa, Lina, Kunkka\* | `e8a320146861dce74a4ee0931910106cf6279fa4706dcb88dfa8a61dcbb00584` |
| [9141974100](https://www.opendota.com/matches/9141974100) | 41:11 | Dawnbreaker, Kunkka, Troll Warlord, Mirana | `ebe8fdc0587d9ffb21c7fa9ec89338a26f60f012fa2e54ec77e8e38fe44fdece` |
| [9142007800](https://www.opendota.com/matches/9142007800) | 41:31 | Gyrocopter, Sniper, Snapfire, Timbersaw | `c1bd19a6a32847b67797b919714aaaf7dbefe395203859373959bf6b57c26ffb` |
| [9142017200](https://www.opendota.com/matches/9142017200) | 41:36 | Muerta, Largo, Lina, Crystal Maiden | `bfce83094565150dc6223ec5fbba99b8313d4bce158fd99b03a92f8e4e70493b` |
| [9142018400](https://www.opendota.com/matches/9142018400) | 37:43 | Arc Warden, Venomancer, Legion Commander\*, Lina | `c104b5facf33262d20b29f3ae5465714480b39f071c70ef121010a965f656ef9` |
| [9142018800](https://www.opendota.com/matches/9142018800) | 48:18 | Troll Warlord\*, Sniper, Timbersaw, Invoker | `d3239ba326443b9984fd8959cf46f08f7c1c1d264ec590e2549ff8a35d928257` |
| [9142035000](https://www.opendota.com/matches/9142035000) | 41:57 | Keeper of the Light, Axe, Troll Warlord, Timbersaw | `e73f7c035ec79a7eb0351bd988af18fb100bc0ab32f71aa889a5f0ecbdcca212` |
| [9142082100](https://www.opendota.com/matches/9142082100) | 49:32 | Windranger, Void Spirit, Invoker, Oracle | `6618cbd86b7da82ffeb2bc93bf27c9212b743f7eb5d0a514de8d4a2aa6ca94bd` |
| [9142103400](https://www.opendota.com/matches/9142103400) | 45:15 | Sniper, Gyrocopter, Snapfire, Legion Commander | `d64d993ce76a7d2a19b4e9281ba91ea583b38ce8a6560b31a6c67c498e632237` |
