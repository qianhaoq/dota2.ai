# dota2.ai for DSH

[简体中文](#简体中文) · [Русский](#русский)

A native [DSH](https://www.npmjs.com/package/@deepseek-ai/dsh) (DeepSeek Harness) plugin that brings the full
[dota2.ai](https://dota2.ai) experience into DSH:

- **Standalone `dota2.ai` page in the DSH sidebar**: home, recent games (with a cross-match habits snapshot and local Practice Log on your player page), patch advisor, and the full replay review page (10-player scoreboard, percentile checkup benchmarks, clickable replay evidence cards, inline timestamp jump to the 10-hero minimap replay, copyable battle summary, coach chat rail, and pinned practice focus check-ins).
- **Powered by your DSH host models (`ctx.llm`)**: deep replay investigations (`runDeepReview` + `verifyReview`), follow-up chat (`runChat` + `verifyText`) and the patch advisor all run locally using the models you configured in DSH — defaulting to your selected DSH model, with an in-page switcher to compare any model in your DSH profile on the same match.
- **Session tools, skill & clickable chat cards**: twelve `dota2ai_*` tools and a `dota2ai` skill sharing the same local `$DSH_HOME/dota2ai` trace/review cache, with chat cards that open the match or player page in one click.

The panel's **PVE** tab covers Midway of Madness. Filter heroes by learning difficulty, plan Strange Exchange upgrades and compare skill and item orders from verified Puppet King (N5) wins. Step through eight boss attacks, mark local clears, ask your DSH model or review a four-player run by public ID or notes. Steam, YouTube and Midway Stats provide recent information. The optional souvenir lookup sends the match ID to Midway Stats only when requested. Broader searches require the web search setting below.

**Switching DSH sessions?** Reopen **dota2.ai** in the sidebar to return to the match, hero and replay clock. The panel checks the existing review and keeps your draft in memory until the plugin reloads or you change accounts. Opening a tool card takes you to its own destination. If you leave while the coach is replying, the stream stops. The unanswered question returns as an editable draft unless you have already typed a new one.

The match report compares both teams’ equipment, skill order, damage dealt and taken, support purchases and wards. Open a player's cue to inspect recorded gear on the same clock in 3D or on the map. A coach comparison opens a separate high-rank game. The plugin ships only the audited hero index and can read earlier reports without a comparison.

## Install

### Desktop App (Recommended — no terminal needed)

1. Download and install the **DeepSeek Harness** desktop app (macOS / Windows) from **[https://www.deepseek.com/harness/](https://www.deepseek.com/harness/)**, open it, and enter your DeepSeek API Key.
2. Paste this one sentence into a chat in DeepSeek Harness and press Enter:

```text
Install or update the Dota 2 replay coach in my active desktop profile using exactly @qianhaoq/dsh-dota2ai@0.2.317, then tell me how to open dota2.ai in the left sidebar.
```

3. Reload if prompted, then click **dota2.ai** in the left sidebar.

### Update

**Update inside DSH.** For npm installs, refresh **Plugins**, open **dota2.ai** and confirm **Update to…** when a compatible version appears. If you used a local archive or checkout, switch to the npm package below once in the same profile.

Use the exact version for both installs and upgrades. To update from an older copy of this guide, get the [current command on dota2.ai](https://dota2.ai/developers#ways-dsh).

- **Desktop App**: paste into a chat in DeepSeek Harness and press Enter:

```text
Update the Dota 2 replay coach in my active desktop profile to exactly @qianhaoq/dsh-dota2ai@0.2.317 and tell me if I need to reload.
```

- **CLI (`dsh web`)**:

```sh
dsh plugin --profile web add @qianhaoq/dsh-dota2ai@0.2.317
```

### CLI / Linux (`dsh web`)

The plugin supports DSH 0.2.x from `0.2.1-rc.3`, 0.3.x from `0.3.0-rc.1` and 0.4.x from `0.4.0-rc.1`.
DSH 0.3 and 0.4 require **Node 24.x ≥ 24.22.3 or Node ≥ 26.13.1**. Existing 0.2 users can stay on Node 24.9+.
DSH installs plugins with pnpm, so pnpm must be on your PATH.

```sh
npm install -g pnpm @deepseek-ai/dsh@0.4.0-rc.2
dsh plugin --profile web add @qianhaoq/dsh-dota2ai@0.2.317
DEEPSEEK_API_KEY=sk-... dsh web      # or start plain `dsh web` and enter the key in DSH's own API-key dialog
```

Then open **dota2.ai** in the DSH sidebar and enter a match ID. A new review uses your selected DSH model and its quota. A deep review is a few hundred thousand input tokens.
To check the download, fetch `SHA256SUMS` from the same
[release](https://github.com/qianhaoq/dota2.ai/releases) and run `sha256sum -c SHA256SUMS`.

One archive serves Linux, macOS and Windows: there is no native code. Parsed replay traces (~250 KB gzipped) are fetched from `dota2.ai` (or built locally when `extractorBin` is set) and cached under `$DSH_HOME/dota2ai/traces/`. Reviews, chats, pinned practice focus cards and your practice log stay on your machine under `$DSH_HOME/dota2ai`. The public `dota2.ai/r/<match>` page does not show them.

### Steam Game Recording

1. For future matches, enable **Record in Background** in [Steam → Settings → Game Recording](https://store.steampowered.com/gamerecording). Retain the recording until you review the match.
2. Submit the match ID in the local DSH panel, or use **Start review and find local recording** on the match card in chat. Your linked player takes priority. Without one, the panel can use a hero supported by several personal events, or open a spectator review. You can change heroes.
3. Start **Watch … plays** to follow the coach. It pauses at the decision and continues to the next play. Press Esc, seek or pause to take over. The model selects plays using parsed replay evidence. The local video shows only the screen Steam captured. A different hero on the map doesn't create another camera.

Automatic matching is experimental. It checks Dota events against the replay clock in recent Steam timelines and indexed clips. It needs a parsed PvP replay, sufficient matching markers and readable video fragments on the same machine. If a play is missing or the clocks disagree, use the map. For an exported video, open the recording control under the player, choose the file and enter the game clock visible on a paused frame. Use a continuous segment without cuts or pauses.

Only the local DSH owner panel reads the recording. It requests short, silent video segments as needed. The plugin doesn't launch Steam, upload the video, send it to the model or attach it to shared links. Rescanning and switching views use no model calls. A replay file alone cannot recover an unrecorded screen.

### Web site, DSH or an agent?

| | dota2.ai web | DSH plugin | Agent over MCP |
|---|---|---|---|
| Model that writes the review | dota2.ai's | **yours** (any model in your DSH) | dota2.ai's (`replay_review`) |
| Limits | per caller, and a daily limit for the whole site | none of ours | same as web |
| Where the review is kept | dota2.ai | your machine | dota2.ai |

### Troubleshooting

- **`installation rejected … incompatible with dsh`**. Check `dsh --version`. Older plugin builds reject 0.3 and 0.4.
  Update the plugin in the active profile, then reopen **dota2.ai** and enter a match ID to check the replay panel.
  If installation never completed, use the add command above. For other host versions, use a supported DSH release.
- **`pnpm` not found / plugin command failed**: `npm install -g pnpm`, then run `dsh plugin … add` again.
- **The panel says no model / the tool answers `model_not_configured`**: DSH has no model with a key yet. Start
  `dsh web` with `DEEPSEEK_API_KEY` set, or enter the key in DSH's API-key dialog, and pick a model.
- **No dota2.ai entry in the sidebar, or no tools**: the profile's `package.json` must list the package in
  `dependencies` *and* in `dsh.profile.bundles`, and `dsh --profile web --dump-config` should list a `dota2ai`
  entry. In GUI profiles (`dsh web` and Desktop), DSH's `typert-loader` loads `./typert` and `Dota2AiRemote`
  attaches to `ctx.typert`. In headless CLI profiles without `typert`, the twelve `dota2ai_*` tools and the `dota2ai`
  skill still activate.
- **Matches or the example game cannot load (`Could not reach the match service`)**: the plugin needs outbound HTTPS access to
  `apiBase` (`https://dota2.ai`, with automatic OpenDota fallback for scoreboards). If your machine reaches the internet
  through a local HTTP/HTTPS proxy (Clash, v2ray, corporate proxy, etc.), set `HTTPS_PROXY` / `HTTP_PROXY` (for example
  `http://127.0.0.1:7890`) or configure `proxy` under `dota2ai` in `cordis.patch.yml` (honors `NO_PROXY`). Only `http://`
  and `https://` proxy URLs are supported directly (`socks5://` logs a warning and falls back to direct fetch).

## Tools

| Tool | What it does |
|---|---|
| `dota2ai_replay_review` | Deep replay review investigated locally by your DSH model and checked against the replay (`verifyReview`). Never blocks: `parsing` / `reviewing` mean call again after `poll_after_sec`; `pick_hero` means ask the user; `ready` has the verdict, highlights, checked findings, draft blueprint, chapters, and blind spots |
| `dota2ai_recent_matches` | A player's recent public games (`account`: Steam friend code or profile link) |
| `dota2ai_match_scoreboard` | Factual 10-player scoreboard, roles, final items, key item timings, and data gaps (`hero` optional) |
| `dota2ai_replay_ask` | A follow-up question answered locally by your DSH model using replay lookup tools |
| `dota2ai_hero_matchup` | Hero vs hero from pro games; `by_rank` from STRATZ (credit STRATZ when quoting it) |
| `dota2ai_wiki_lookup` | Offline-first Dota 2 Wiki mechanics, transcribed formulas, hero/item edge cases, embedded interaction tables, and cross-hero/item interaction matrices (`mode: "interact"`, `lang`: `en` / `zh` / `ru` / `es`; see also `packages/cli/skills/dota2-wiki/SKILL.md`) |
| `dota2ai_mechanics_lookup` | Offline-first compiled Dota 2 Mechanics KB (`source: "kb"` default: patch-verified rules, formulas, dispel/BKB/Break interactions, counters, macro benchmarks, neutral/summon units, with explicit Wiki/KB conflict propagation) or Dota 2 Wiki (`source: "wiki"`) |
| `dota2ai_player_history` | Local-first structured cross-match replay metrics (`$DSH_HOME/dota2ai/player-history.json`, zero LLM prose, role-segmented `core` vs `support`, `history:<matchId>:<metric>` refs) |
| `dota2ai_player_trends` | Role-segmented cross-match habits & trajectory (`by_role_group.core` vs `support`, `up` / `down` / `flat` deltas) from already-cached replays |
| `dota2ai_player_coach` | Player-level in-game root-cause diagnosis & "how to win" playbook across up to 30 recent Standard PvP matches (excludes Turbo, Bot/PVE & Custom), combining role-isolated 1 Hz replay diagnostics, STRATZ item/length benchmarks, Dota 2 Wiki/KB mechanics, and local `$DSH_HOME/dota2ai/player-history.json` |
| `dota2ai_patch_advisor` | Live patch & meta advisor powered by your DSH model grounded in Valve patch notes, STRATZ deltas, and offline Wiki/KB data |
| `dota2ai_pve_coach` | Agent-native Midway of Madness (迷乱奇境 · N5) 0-to-1 PvE coach and live `.dem` replay reviewer powered by your DSH model (starter squads, souvenirs, items/augments, Strange Exchange, boss/Encore math, and 4-player replay audits) |

## Settings

In the profile's `cordis.patch.yml`, under the `dota2ai` entry:

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Enable the UI panel and register the tools |
| `lang` | `en` | Default answer language when a tool call names none (`en`, `zh`, `ru`, or `es`) |
| `apiBase` | `https://dota2.ai` | dota2.ai origin for match data and parsed replay traces |
| `proxy` | `""` | Optional HTTP/HTTPS proxy URL (e.g. `http://127.0.0.1:7890`); when empty, honors `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY` |
| `skillEnabled` | `true` | Register the `dota2ai` skill |
| `homeDir` | `""` | Custom local storage directory (defaults to `$DSH_HOME/dota2ai` or `~/.dsh/dota2ai`) |
| `extractorBin` | `""` | Optional local `dota-extract` binary path for offline replay parsing and in-panel local `.dem` import (file picker, Steam scan, or path input via `dota2ai/importLocalDem`) |
| `replaysDir` | `""` | Optional custom Steam Dota 2 `replays/` folder searched for local `.dem` files (in addition to standard OS Steam paths) |
| `steamRecordings` | `true` | Set to `false` or set `DOTA_STEAM_RECORDINGS=0` to disable matching |
| `recordingsDir` | `""` | Optional absolute path to the Steam recording root containing `gamerecording.pb`, `timelines/` and `video/`. Overrides auto-discovery. Also accepts `DOTA_RECORDINGS_DIR` |
| `replayArchiveMaxGb` | `2` | Maximum disk budget (GB) for the local LRU `.dem` replay archive under `$DSH_HOME/dota2ai/replays/` |
| `enableWebSearch` | *(unset / off)* | Allow local reviews and follow-up chats to call DeepSeek Search (`web_search`) using `DEEPSEEK_API_KEY` (off by default; opt in with `true` or `DOTA2AI_DSH_WEB_SEARCH=1` when unset; explicit `false` or `AGENT_WEB_SEARCH=0` disables) |
| `preArchive` | `false` | Opt-in low-priority background pre-archival of recent (<10d) replays when `extractorBin` is configured |

## Develop

```sh
npx vitest run packages/dsh                          # host LLM bridge, trace pipeline, local service, UI panel & bundle
node packages/dsh/scripts/pack.mjs                   # dist/qianhaoq-dsh-dota2ai-<version>.tgz + SHA256SUMS
# --browser checks the installed panel through seat selection, seeking and inspecting PA's stun at 27:27.4.
node packages/dsh/scripts/installed-smoke.mjs packages/dsh/dist/*.tgz \
  --dsh <dir>/node_modules/@deepseek-ai/dsh/lib/bin.js [--browser]
# a real review on a real model through a real `dsh web` (spends the key's account; see the script's header)
DEEPSEEK_API_KEY=… node packages/dsh/scripts/live-review.mjs packages/dsh/dist/*.tgz \
  --dsh <dir>/node_modules/@deepseek-ai/dsh/lib/bin.js [--lang zh] [--browser <screenshot dir>]
```

---

## 简体中文

**跟教练看实机画面**　先在 [Steam → 设置 → 游戏录制](https://store.steampowered.com/gamerecording) 开启后台录制。赛后在本机 DSH 面板输入比赛号，或点对话卡上的「开始复盘并匹配本机录屏」。优先复盘绑定账号的英雄。没有绑定时，面板会尝试用击杀、阵亡等记录对上英雄，无法确认就从观战视角开始。新复盘使用 DSH 所选模型的额度。

点「跟教练看」，每到关键选择会短暂停住。按 Esc 或拖动时间轴就能接管。教练依据比赛录像数据挑选片段。自动匹配还在试验中，需要本机保留了 Steam 录屏、时间标记和可读的视频分片。时间对不上或没录到就看战术地图。有导出的连续视频，也可以点播放器下方的录屏状态，暂停画面，填入游戏内时间。

录屏只在本机播放，自动读取的是无声画面。模型和分享链接都拿不到视频。切换英雄不会凭空多出一个机位。设置 `steamRecordings: false` 可停用匹配，`recordingsDir` 可指定录屏根目录。

在侧栏面板进入 **PVE · 迷乱奇境**，可查每位英雄的木偶王（N5）攻略、在本机勾选进度、向 DSH 模型提问，或用四人局 ID 和自述复盘。动态来源包括 Steam、YouTube 和 Midway Stats。主动补查纪念品才会把对局 ID 发到 Midway Stats。扩展搜索需启用网页搜索。

原生 [DSH](https://www.npmjs.com/package/@deepseek-ai/dsh)（DeepSeek Harness）插件，在 DSH 内完整复刻 [dota2.ai](https://dota2.ai) 页面并直接使用 DSH 宿主模型：

- **左侧栏独立 `dota2.ai` 页面**：包含首页选局、玩家页（近期比赛、跨场习惯快照与本地练习成长日志）、版本顾问与完整复盘页（10 人记分板、分段分位体检、可展开录像原始证据卡、正文时间点一键跳转 10 英雄小地图回放、一键复制复盘战报、右侧流式追问栏、置顶练习课题跨场检验）。
- **由你的 DSH 宿主模型驱动（`ctx.llm`）**：录像深度调查复盘（`runDeepReview` + `verifyReview` 事实核查）、录像查证追问（`runChat` + `verifyText`）与版本顾问均在本机调用你在 DSH 配置的模型——默认跟随 DSH 当前模型，同时保留页面内模型切换器，支持同一局用不同模型对比复盘。
- **会话工具与卡片联动**：12 个 `dota2ai_*` 工具与独立页面共享本地 `$DSH_HOME/dota2ai` 缓存（覆盖深度复盘、追问、记分板、战绩、对位、百科、机制库、本地结构化历史、跨场习惯趋势、玩家维度跨场诊断、版本顾问与 PvE 复盘），聊天内的工具卡片可一键跳转到对应复盘页或玩家页。

**切换 DSH 会话后**，从侧栏重新打开 **dota2.ai**，就能回到原来的比赛、英雄和录像时间点。面板会查询已有复盘的进度。草稿只保留在内存中，重载插件或切换账号后清空。点击聊天里的工具卡片会打开卡片指定的页面。 如果切走时教练正在回答，生成会中止。尚未回答的问题会回到输入框，已有的新草稿优先保留。

**桌面客户端一键安装（推荐，免命令行）**：

1. 前往 **[https://www.deepseek.com/harness/](https://www.deepseek.com/harness/)** 下载并安装 DeepSeek Harness 桌面客户端（macOS / Windows），打开后填入你的 DeepSeek API Key。
2. 直接把下面这句话粘贴到桌面客户端的聊天框发送：

```text
请在当前桌面端配置中安装或更新 Dota 2 复盘插件，指定版本为 @qianhaoq/dsh-dota2ai@0.2.317，完成后告诉我怎么从左侧栏打开 dota2.ai。
```

3. 按提示刷新或重启后，点左侧栏 **dota2.ai** 即可使用。

**更新插件**

**在 DSH 内更新。** 如果通过 npm 安装，在 **插件** 页刷新，选择 **dota2.ai → 升级到…**，在弹窗中点 **更新**。只会列出兼容当前宿主的新版本。源码或本地压缩包用户先在同一配置中用下面的 npm 包名重新安装一次。

安装和更新都用指定版本的命令。如果你在看旧版文档，请复制[官网当前命令](https://dota2.ai/developers?lang=zh#ways-dsh)。

- **桌面客户端**：直接把下面这句话粘贴到聊天框发送：

```text
请在当前桌面端配置中把 Dota 2 复盘插件更新到 @qianhaoq/dsh-dota2ai@0.2.317，如需刷新或重启请提示我。
```

- **命令行（`dsh web`）**：

```sh
dsh plugin --profile web add @qianhaoq/dsh-dota2ai@0.2.317
```

**命令行安装（Linux / `dsh web`）**

插件支持 DSH 0.2.x（从 `0.2.1-rc.3` 起）、0.3.x（从 `0.3.0-rc.1` 起）和 0.4.x（从 `0.4.0-rc.1` 起）。
DSH 0.3 和 0.4 需要 **Node 24.x（≥ 24.22.3）或 Node ≥ 26.13.1**。继续使用 DSH 0.2 的用户可以保留 Node 24.9+。安装插件需要 pnpm。

```sh
npm install -g pnpm @deepseek-ai/dsh@0.4.0-rc.2
dsh plugin --profile web add @qianhaoq/dsh-dota2ai@0.2.317
DEEPSEEK_API_KEY=sk-... dsh web      # 或者直接 dsh web，在 DSH 弹出的 API Key 窗口里填
```

然后在 DSH 左侧栏打开 **dota2.ai**，贴比赛号即可。一次深度复盘大约需要几十万输入 token。复盘、追问、置顶练习课题和练习日志都保存在你自己电脑的 `$DSH_HOME/dota2ai` 下，公开的 `dota2.ai/r/<比赛>` 页面看不到它们。

**常见问题**

- **`installation rejected … incompatible with dsh`**。先用 `dsh --version` 查看宿主版本。旧版插件会拒绝 DSH 0.3 和 0.4。请按上文步骤更新当前 profile 的插件，重新打开 **dota2.ai** 并输入比赛号，确认能看到复盘面板。如果此前没有装成功，使用上面的 add 命令。超出支持范围时，请选用已支持的 DSH 版本。
- **找不到 `pnpm` / plugin command failed**：先 `npm install -g pnpm`，再重新执行 `dsh plugin … add`。
- **页面提示没有模型 / 工具返回 `model_not_configured`**：DSH 里还没有可用的模型。启动 `dsh web` 时带上 `DEEPSEEK_API_KEY`，或者在 DSH 的 API Key 窗口里填写，然后选一个模型。
- **左侧栏没有 dota2.ai、会话里没有工具**：profile 的 `package.json` 需要同时在 `dependencies` 和 `dsh.profile.bundles` 里列出本插件，`dsh --profile web --dump-config` 里应能看到 `dota2ai`。
- **搜索比赛或示例对局提示“暂时连不上比赛数据服务”**：插件需要通过 HTTPS 访问 `apiBase`（默认 `https://dota2.ai`，记分板不可达时会自动兜底尝试 OpenDota）。如果你在代理环境下使用（如 Clash / v2ray / 公司代理），请设置环境变量 `HTTPS_PROXY` / `HTTP_PROXY`（如 `http://127.0.0.1:7890`），或在 `cordis.patch.yml` 的 `dota2ai` 下配置 `proxy`（支持 `NO_PROXY`；仅原生支持 `http://` 和 `https://` 代理）。

同一个包适用于 Linux、macOS 和 Windows（无原生编译二进制）。配置项（`cordis.patch.yml` 下 `dota2ai`）：`enabled`、`lang`（`en`/`zh`/`ru`/`es`）、`apiBase`、`proxy`、`skillEnabled`、`homeDir`、`extractorBin`、`replaysDir`、`replayArchiveMaxGb`、`enableWebSearch`（默认未设置/关闭，设为 `true` 或在未显式设为 `false` 时通过环境变量 `DOTA2AI_DSH_WEB_SEARCH=1` 才允许本机复盘与追问通过 `DEEPSEEK_API_KEY` 调用 DeepSeek Search `web_search`，受 `AGENT_WEB_SEARCH=0` 禁用）、`preArchive`（默认 `false`，配置 `extractorBin` 后可按需开启低优先级后台预归档）。

---

## Русский

Включите фоновую запись в Steam и введите ID матча в локальной панели DSH. Тренер выберет моменты по повтору, а панель попробует сопоставить их с записью экрана. Просмотр останавливается на ключевых решениях. Чтобы остановить просмотр, нажмите Esc. Если времени или видео не хватает, эпизод откроется на карте. Можно выбрать файл и указать время на игровых часах. Запись остаётся на устройстве. Новый разбор использует квоту вашей модели в DSH.

В разделе **PVE** есть гайды на пятую сложность «Балагана безумия» по всем героям, местный список побед, ответы модели DSH и разборы по номеру матча или описанию. Новости и данные поступают из Steam, YouTube и Midway Stats. Номер матча передаётся в Midway Stats только по запросу сувениров. Для дополнительного поиска включите веб-поиск.

Нативный плагин [DSH](https://www.npmjs.com/package/@deepseek-ai/dsh) (DeepSeek Harness), который переносит полноценный интерфейс [dota2.ai](https://dota2.ai) прямо в DSH и работает на ваших собственных моделях:

- **Отдельная страница `dota2.ai` в боковой панели DSH**: главная страница, профиль игрока (недавние матчи, сводка привычек и локальный журнал тренировок), советник по патчу, командный разбор пати по 3 этапам и полная страница разбора реплея (таблица 10 игроков, раскрываемые карточки доказательств, 2D-повтор 10 героев на миникарте, потоковый чат с тренером и закреплённые карточки фокуса).
- **Работает на ваших моделях DSH (`ctx.llm`)**: глубокий разбор реплея (`runDeepReview` + `verifyReview`), вопросы по реплею (`runChat` + `verifyText`) и советник по патчу выполняются локально через ваши ключи API — без очередей и суточных лимитов.
- **12 сессионных инструментов `dota2ai_*` и навык `dota2ai`**: используют общий локальный кэш `$DSH_HOME/dota2ai` (языки ответов: `en`, `zh`, `ru`, `es`), включая диагностику игрока по 30 стандартным матчам (`dota2ai_player_coach`), тренды по ролям и советник по патчу; карточки в чате открывают нужный матч или профиль в один клик.

**Установка в десктопном приложении (рекомендуется, без терминала)**:

1. Установите десктопное приложение **[DeepSeek Harness](https://www.deepseek.com/harness/)** (macOS / Windows) и добавьте свой DeepSeek API Key.
2. Отправьте в чат одно сообщение:

```text
Установи или обнови плагин разбора матчей Dota 2 до версии @qianhaoq/dsh-dota2ai@0.2.317 в текущем профиле приложения и подскажи, как открыть dota2.ai на левой панели.
```

3. Нажмите **dota2.ai** в левой боковой панели. Параметры конфигурации (`dota2ai` в `cordis.patch.yml`): `enabled`, `lang` (`en`/`zh`/`ru`/`es`), `apiBase`, `proxy` (необязательный HTTP/HTTPS-прокси; по умолчанию используются `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY`), `skillEnabled`, `homeDir`, `extractorBin`, `replaysDir`, `replayArchiveMaxGb`, `enableWebSearch` (по умолчанию не задано/выключено; `true` или `DOTA2AI_DSH_WEB_SEARCH=1` при незаданном параметре включает вызовы DeepSeek Search `web_search` через `DEEPSEEK_API_KEY` в локальных разборах и чате, явное `false` или `AGENT_WEB_SEARCH=0` отключают), `preArchive` (по умолчанию `false`, фоновое предварительное архивирование реплеев при заданном `extractorBin`).
