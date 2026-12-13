# Midway of Madness · Puppet King (N5)

[迷乱奇境专区](https://dota2.ai/pve?lang=zh) 收录本次活动的 31 位英雄。点英雄查开局、没刷到时的替代方案、配装和终场分工。可以按手里的配件查古董，选这局刷到的纪念品对照打法，也能把选择带到问答里。

[导入公开对局](https://dota2.ai/pve?lang=zh&tab=review) 后点自己的英雄。没有比赛 ID 时，选择卡关阶段或描述当时的情况即可。难度由玩家补充，胜局不会自动计入 N5。通关进度由玩家手动勾选，保存在本机。[攻略动态](https://dota2.ai/pve?lang=zh&tab=updates) 会更新公告、实战视频、选取样本和近期胜局。固定攻略保留核对日期，社区样本混合不同难度。

## Where to start

The home page links to [the event](https://dota2.ai/pve) above both the guest search box and the personal cockpit. The same route works in the DSH panel. The default language is English. Links can use `lang=en|zh|ru|es`.

| Link | What opens |
| --- | --- |
| [Sniper](https://dota2.ai/pve?hero=sniper) | Two opening plans, shop route, recipe finder, final boss role and six stage guides |
| [Compare two drops](https://dota2.ai/pve?hero=sniper&roll=training_scope,drum_magazine) | The hero's own pool, with the named souvenirs selected |
| [Ask the coach](https://dota2.ai/pve?hero=axe&tab=ask) | Local quick answers and an explicit model question |
| [Review a public example](https://dota2.ai/pve?tab=review&match=9139904700) | A four-hero picker and the public match record. Difficulty is unknown |
| [Read recent sources](https://dota2.ai/pve?hero=sniper&tab=updates) | Dated sources, examples and optional guide discovery |

The guide's Copy link button includes only the hero, language and validated souvenir keys. It omits match ID, notes, chat, checklist and internal flags. Use **Mark N5 clear** after beating it. Select **Uncleared only** for the remaining roster. This is a personal checklist, independent of the in-game achievement and reward.

## What the guide is based on

- [Valve's announcement](https://store.steampowered.com/news/app/570/view/689775938650508005) and the [official Chinese announcement](https://www.dota2.com.cn/article/details/20261210/220546.html) describe the Puppet King unlock and the all-hero reward.
- The [event pools](https://github.com/SteamTracking/GameTracking-Dota2/blob/0e84057648b457117a73390f7bc6299cc03e7eb2/game/dota/pak01_dir/scripts/dark_carnival_game_mode_item_pool.vdata), [difficulty text](https://github.com/SteamTracking/GameTracking-Dota2/blob/0e84057648b457117a73390f7bc6299cc03e7eb2/game/dota/pak01_dir/resource/localization/dark_carnival_game_mode_english.txt#L737-L752), [recipes](https://github.com/SteamTracking/GameTracking-Dota2/blob/0e84057648b457117a73390f7bc6299cc03e7eb2/game/dota_addons/dark_carnival/scripts/npc/npc_items_custom.txt) and [event ability descriptions](https://github.com/SteamTracking/GameTracking-Dota2/blob/0e84057648b457117a73390f7bc6299cc03e7eb2/game/dota_addons/dark_carnival/resource/addon_english.txt) are pinned to a game-data snapshot. Names are cross-checked with the repo reference tables and [Midway Wiki](https://midwaywiki.com/zh/souvenirs). A missing translation falls back to the English name.
- The 31 hero plans, 184 souvenir tips and stage tactics are editorial recommendations. Players can check [boss mechanics](https://dotacounterpick.com/midway-of-madness), [high-difficulty strategy](https://www.dotaflix.com.br/en/guias/circo-da-loucura-dificuldades-altas), [an N5 run](https://www.youtube.com/watch?v=IPYsch6cb00) and [community submissions](https://midwaymadness.org/leaderboard?difficulty=5). A recommended route carries no claim of a verified N5 clear for that hero.

## What refreshes

The Updates view reads on open, on a hero or language change, when refreshed and every 30 minutes while visible. Refreshes share an in-process cache. Concurrent requests for the same key share a single upstream read. No scheduled job or database is required.

| Source | Recheck after | Scope and limits |
| --- | --- | --- |
| Steam announcements for Dota 2 | 30 minutes per language | Event posts from Valve's app and clan. A newer announcement than the guide's review date is flagged |
| [DotaCinema](https://www.youtube.com/feeds/videos.xml?channel_id=UCNRQ-DWUXf4UVN9L31Y9f3Q) | 1 hour | Recent event videos. Titles mentioning Puppet King or N5 after the unlock are grouped separately |
| [Midway Stats](https://midwaystats.com/hero/sniper) | 1 hour per hero | Starting souvenirs and final items have separate sample sizes. Counts mix difficulties. Neither the counts nor recent clears measure N5 win rate |
| Optional DeepSeek Search | 6 hours per hero and language, on explicit search | A fixed event query uses the hero name. Dated results on known publication paths only. The server separates basic guides from Puppet King results and caps searches at 40 per running process per hour |

An upstream failure keeps the last good result with its original check time and marks it stale. A failed read can retry after ten minutes. A community snapshot older than 24 hours is marked stale even after a successful fetch. The coach only receives fresh, normalized pick counts. It never receives search snippets, remote article text or the recent-clear list. Direct source links and local guide content remain available during outages.

## HTTP and evidence

- `GET /api/pve/updates/:hero?lang=zh` reads public sources and any previously discovered links. `POST` on the same path requires the site's origin checks and initiates optional search. No visitor-supplied query runs on the search API.
- `GET /api/pve/matches/:id?lang=zh` uses the normal match source chain. The match ID, event start, mode, lobby, four distinct event heroes and event activator slot are checked. Opening a recent clear also checks the hero and win. A confirmed event opened at `/r/:id` goes to the event review. The ordinary ten-player review stays blocked.
- With `&souvenirs=1` the server additionally sends the public match ID to Midway Stats. This is an explicit action. The join checks ID, start, duration, all four slot/hero pairs and any known outcomes. A subsequent review with those souvenirs rechecks the record. A failed join contributes no evidence.
- `POST /api/pve/chat` streams evidence and checked text over SSE for `mode=ask` or `mode=review`. It takes `hero`, `lang`, `question`, up to four previous turns and either `roll` or `run`. A review needs a match ID, a stage or notes. The model ranks up to three localized actions from the current guide and [tactical priorities](../lib/data/midway/priorities.json), then chooses supporting facts. Only the server renders the selected text. Match data, reported notes and community records can appear only as labeled references. The server rejects additional fields, unknown actions, and reviews without a reference from this run. After one unsuccessful retry it withholds the answer. This stateless advisor has its own prompt pin, separate from the stored PvP review.
- The scoreboard supplies the overall death count. The parsed log can attribute damage and individual death events to specific bosses. These records may be incomplete for a single hero even when the match is marked parsed. Missing observations stay unknown. No claim about positioning, vision, fatal ability, difficulty or why a team lost can be established from these logs alone. On the web a player may explicitly request parsing via the existing rate-limited parse endpoint.

The event chat shares the web advisor's capacity limits, BYOK protection and cancellation handling. It has no conversation log, stored review or cloud queue. Event records bypass durable match writes. The model sees a projection without account identifiers, chat or raw player profiles. Notes and questions go to the model when submitted, so omit personal details. The local checklist is part of `dota2ai.user.v1` and participates in local export, import and reset.

## Updating and checking the data

1. Compare the next game-data revision with the pin in [midway-data.mjs](../scripts/midway-data.mjs). Update the pin after checking the event fields, mechanics, unlocks and recipe levels. Run `node scripts/midway-data.mjs` to regenerate the index. `--check` compares the index to upstream and needs network access.
2. Review [the event data](../lib/data/midway). Keep the four languages in `plans.json`, `plays.json`, `tactics.json`, `priorities.json` and `labels.json` aligned with the new snapshot. Update `CHECKED_ON` in [guide.js](../lib/agent/midway/guide.js) when the review is complete. A new hero also needs the repo's hero data and portrait.
3. Run the focused checks below and the repository checks in [AGENTS.md](../AGENTS.md). The production site and DSH panel use the same data. The web route is lazy-loaded and the DSH host reads the packaged JSON on first use.

```sh
node scripts/midway-data.mjs --check
npx vitest run src/utils/midway.test.ts src/utils/midwayAdvisor.test.ts src/pve/MidwayPage.test.tsx src/utils/agentPromptPin.test.ts packages/dsh/test/streamingParity.test.js
npm run test:e2e -- e2e/midway.spec.ts
```

`MIDWAY_LIVE_DISABLED=1` disables optional external feeds, search and souvenir lookup. Normal match lookup remains available. `AGENT_WEB_SEARCH=0` disables the wider search across the site. DSH requires its existing web search opt-in. The local guides, comparison, recipe search, checklist and quick answers work without an API key.
