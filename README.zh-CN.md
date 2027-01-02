<div align="center">

[English](README.md) · **简体中文** · [Русский](README.ru.md) · [Español](README.es.md)

<h1>dota2.ai · Dota 2 录像教练</h1>

**塔已经拆了。你回头是为了接队友，还是想再杀一个？**

[**复盘我的比赛**](https://dota2.ai/?lang=zh) · [**看兽王水墨精讲**](https://dota2.ai/ink-replay.html) · [打开中文录像复盘](https://dota2.ai/r/9100904020?hero=beastmaster&lang=zh)

<a href="https://dota2.ai/ink-replay.html"><img src="public/ink/sven.webp" width="21%" alt="斯温"> <img src="public/ink/beastmaster.webp" width="21%" alt="兽王"> <img src="public/ink/phantom_assassin.webp" width="21%" alt="幻影刺客"></a>

贴一个比赛号，先看这局为什么赢、为什么输。点开转折点，对照当时的兵线、队友位置和技能，看看你做对了什么，哪一步还有别的打法。

</div>

| 入口 | 适合你做什么 |
| --- | --- |
| [**玩家免费开始**](https://dota2.ai/?lang=zh) | 网页无需密钥。免费复盘和追问各有每日额度。 |
| [**用自己的模型 API Key**](https://dota2.ai/?lang=zh#byok) | 选择服务商和模型，按服务商的价格和额度使用。 |
| [**MCP**](https://dota2.ai/developers?lang=zh#ways-mcp) | 将 `https://dota2.ai/mcp` 接到 AI 助手里，查战报、做复盘或追问。受托管服务额度限制。 |
| [**Business · 团队与产品**](https://dota2.ai/developers?lang=zh#business) | 用 [HTTP API](https://dota2.ai/developers?lang=zh#ways-http) 做赛后战报，或把 MCP 接入战队机器人。两个示例都只读记分板，不会启动 AI 复盘。 |

[开始复盘](#start) · [两次交吼](#play) · [录像证据与隐私](#evidence) · [使用方式](#ways) · [本地开发](#dev) · [开源与反馈](#contribute)

<a id="玩家打开复盘能看到什么"></a>
<a id="start"></a>

## 带着问题看一局

1. 在[首页](https://dota2.ai/?lang=zh)按 `/`，输入 `9100904020 我玩兽王，塔拆了为什么要撤？`。也能贴 OpenDota、Dotabuff 或 STRATZ 比赛链接。提问时没有写明玩的英雄，可以从阵容里选。只提到幻刺不会自动选中她。只填比赛号也可以。绑定过账号时优先选你的英雄，其他情况看镜头旁的视角标记。
2. **先看这盘怎么赢。** 分开翻看亮点和改法，展开教练原文，点动作旁的时间核对录像。教练可以从决定胜负的一波讲起，时间轴下的笔记按局内顺序展开。
3. **验证这句建议。** 点「看这一波」，页面会滚到回放画面。打开「录像记录」，逐秒对照两名英雄的距离和血量。拖动走势图查看已有的经济、经验、击杀和阵亡数据。在水墨图鉴打开英雄画像，或从双方阵容里点任意英雄，回看他的大招、击杀和阵亡。

用 DeepSeek 4.1 Flash 新做一份复盘通常要 **2–3 分钟**。获取和解析录像约 45–60 秒，分析和撰写约 60–90 秒。同一英雄已有当前版本的其他语言复盘时，可先翻译再重新校验。

**输入自己的比赛号，点「逐波精讲」。** 复盘会按这局的录像引用自动分段。选一次出手，先停在几秒前，点队友或对手查看血蓝、距离和大招冷却。揭开实战，看谁接了技能、哪座塔倒了、全队收入和经验差怎么变。点动作回到原帧，或把同一技能的两次施法放在一起看。整分钟的变化包含全图事件，地图也包含当时可能看不到的人。

已有完整录像但暂无教练结论时，「逐波回看」按录像记录导览。只有战报时不生成站位和冷却。切换视角不会自动购买复盘。

<a id="一场真实对局从-dem-到复盘判词"></a>
<a id="play"></a>

## 同一个吼，为什么两波判断不同

[**看兽王水墨精讲**](https://dota2.ai/ink-replay.html) · 这份中文精讲拆解了 **9100904020** 的八个回合。对照两次交吼、拆塔后的去向和击杀后的进退。点「看当时怎么选」，先选打法再看后果，也能直接看教练判断。讲解由编辑提前编写，打开不消耗复盘次数。

先看两边阵容各靠什么赢，再找对面谁能打断你的计划。先点时间，暂停想一想，再看右边。录像能核对事情的先后，最后一列给出一种打法。

| 暂停 | 局面变在哪 | 可以怎么喊 |
| --- | --- | --- |
| [**25:06**](https://dota2.ai/r/9100904020?hero=beastmaster&lang=zh&t=1506) | 对面上二塔已掉。斯温在下，天怒的大还在转。 | 「拿塔就走，我留吼接尸王。」回头断追兵，吼完仍然可以选择撤。 |
| [**27:21**](https://dota2.ai/r/9100904020?hero=beastmaster&lang=zh&t=1641) | 斯温读 TP。27:27 兽王隔着 BKB 吼住幻刺。天怒接了伤害，却在斯温第一刀砍到幻刺前阵亡。 | 「斯温，落地能跳到吗？」想一起秒人就提前问。要是为了保天怒，多等也有代价。 |
| [**33:26**](https://dota2.ai/r/9100904020?hero=beastmaster&lang=zh&t=2006) | 守家时天怒有大。33:27 兽王吼斧王，天怒接上大招，击杀斧王。 | 「我吼斧王，天怒接大。幻刺跳进来谁保天怒？」有机会处理前排，也得留一手应对切入。 |

**换你来判。** 到 [39:10](https://dota2.ai/r/9100904020?hero=beastmaster&lang=zh&t=2350)，天怒还没活，斯温的 BKB 还在冷却。还要吼斧王吗？说出一个能接伤害的队友，再说一个会让你改口撤退的信号。

[幻刺为什么先跳天怒？](https://dota2.ai/r/9100904020?hero=beastmaster&t=1832.9&film=phantom_assassin&lang=zh) 在同一秒切换兽王和幻刺的镜头。示例含六波单独编写的讲解、十一个无声实机片段。其他比赛有获准使用的录屏时可以看实机，其余时段用战术地图和 3D 重建。切镜头不消耗模型额度，观战画面也不能证明选手当时看见了谁。

**先看十人战报。** 一句教练提示下面是两队的终局装备。输出和承伤用同一把尺子。展开任意英雄，能看加点顺序、经济走势、辅助道具购买与使用、插眼位置。有个人点评时，点时间就能回到他的操作。切换英雄和镜头不会另开复盘。 点「加点」看施放记录，一条竖线代表一次施放。选技能，点时间就能跟着施法者看。「全场目标和阵亡前冷却」里能逐次回看阵亡，判断能不能按出来要结合当时的蓝量和控制。

**熊战士切进来，哪件装备能帮上忙？** 打开[这局潮汐](https://dota2.ai/r/9091400302?hero=tidehunter&lang=zh)，点绿杖看自保时机，点吹风对照「超强力量」的施放和阵亡时间，点天堂之戟看缴械的限制。装备按本局版本核对。点时间能回看施法和阵亡，提前买能不能活下来还要看当时的站位和控制。展开出装对照，点到手时间看当时装备。成装总价只供比较，无法推断当时有多少现金。 另看 [7.42a 潮汐对熊战士的五次天堂](https://dota2.ai/study?hero=tidehunter&match=9184713200&lang=zh&item=heavens_halberd&vs=ursa&at=37%3A36.0&edition=s1-f42d571d089623bbf28d)。停在 37:36，先看深渊之刃给了谁，再看缴械后多久熊战士开了激怒。

**这两次深渊之刃，谁按的？** 展开任一件克制装备，点「阵亡前 5 秒」切换两次阵亡。40:05.2 是熊战士对潮汐用的，45:19.2 换成了破晓辰星。点一条记录，在 3D 里逐步看双方出手。时间相同的两条记录无法判断先后。切换克制装备后，上一件的价格表和阵亡片段一起收起。

读取录像遇到限流时，等倒计时结束，点「重试」就能继续看缺少的记录或高端局实例。回放停在你选的时刻，不消耗 AI 复盘次数。

从十人战报展开任一英雄，就能进入[英雄复盘库](https://dota2.ai/study?hero=tidehunter&lang=zh)。7.42a 收录 128 位英雄，每位深读三局。按对线对手筛选，比较同位置两局的收入和出装。点手记时间，先看决定前的站位，再看操作和后果。比如[潮汐对小鱼的 9:25](https://dota2.ai/study?hero=tidehunter&match=9184640052&lang=zh&play=9%3A25)，前后各有最多四秒的逐秒站位。

**本局对线与转线**可以单独打开，旧版本录像也能看。点每分钟的柱子查同路英雄的收入差，展开个人收入看每五分钟的钱从哪来。阵亡前的血条可以逐秒回看，点技能切到施法者。米波和天穹守望者只列能按玩家确认的收入。

<a id="evidence"></a>

## 录像证据与隐私

**先对时钟。** 首次交手、参团站位采样和首个阵亡可能跨分钟。TP 记录不能证明到场，施法不能证明命中，有层数的魔棒也可能还在冷却。建议是教练的判断，先核对做决定那一秒的状态。

战术地图和 3D 重建共用比赛时钟。全图每秒采样。有更密的轨迹时，按需加载 30 秒片段，每秒约四次采样。先停在出手前，再看动作和后续。实时装备跟着时钟走，旧录像可能只能确认持有，无法确认格子。出手和效果按战斗日志标时。重建展示全图，无法还原你的镜头和视野。只有同局实机录屏已校时、去标识并获准公开时，网页才会按需截取片段。3D 中点一次施法，镜头会对准施法者和目标。选中英雄可跟随，也能在当前页面试用[已获授权的本地 GLB](docs/REPLAY_DESK.md#local-models)。

全局轨迹和活动热区只统计到遗迹倒下的时刻。如果录像的采样范围内没有终局记录，两者都以最后一次采样为准。在同一份复盘里切换标签页，返回轨迹图时会保留你选的英雄、显示模式和已应用的时间段。

打开「查看整局分析与证据」看阵容、经济曲线、团战和战报。分享链接保留比赛、英雄、语言、时间和选中的事件。两人同时放技能，链接也能定位到其中一个动作。链接不含提问内容，每次访问重新开始对话。

**哪些内容留在本机？** 绑定信息、保存的提醒和最近复盘保存在浏览器。服务器可缓存比赛轨迹和按英雄生成的站点复盘，不持久保存个人 Steam 战绩、跨场记忆或自带密钥。使用自己的模型时，密钥随本次请求通过 HTTPS 请求头发送，默认在关闭标签页时清除，也可以选择记在本浏览器。用自己密钥生成的复盘只缓存在当前浏览器。

**提问失败怎么办？** 在「问教练」或「版本问问」里，先看提示指的是哪个账户。站点额度用完时，可以等待恢复或使用自己的模型。自己的账户余额不足时，可以充值或切换模型。遇到超时或限流时，稍等片刻，直接在最后一条问题下重试。

<details>
<summary><b>展开查看全部 23 个查询工具</b></summary>

| 分组 | 工具 |
| --- | --- |
| 全场与宏观节奏 | `decision_points`、`economy_and_tempo`、`siege_report`、`roshan_report`、`macro_report` |
| 团战、阵亡与视野 | `fight_report`、`fight_timeline`、`game_state`、`death_context`、`save_report`、`ward_report` |
| 技能与出装 | `ability_audit`、`skill_build`、`immunity_windows`、`item_analysis`、`power_spikes` |
| 阵容与对线 | `draft_and_timing`、`lane_report` |
| 查事件、两名英雄的距离和分项收入差 | `replay_query` |
| 版本数据、机制库/百科与基准参照 | `match_patch_data`、`mechanics_lookup`、`match_baselines` |
| 联网查询（仅阅读，不作引用） | `web_search` |

</details>

<details>
<summary><b>怎么查技能、距离和经济</b></summary>

点倒塔时间或首个阵亡，回到对应事件。在地图上选英雄就能看他在采样那一秒离你多远，倒塔记录也能查距离。经济差标明采样分钟，始终按我方视角展示。看距离时，先分清「离你」和「离交战中心」。一段领先的峰值金额和分钟都能核实时，回放可定位到峰值那一刻，证据链接仍指向这段领先的起点。

「录像记录」分开展示施法和效果。能确认眩晕来源和起止时，可以对照晕中伤害和醒后首击，跨过边界的整秒单列。点对敌人施放的单体大招，回看对手刚用过哪些物品和技能。还可把施法后的蓝量与下一招消耗对照。状态快照把控制标签折行留在行为格内，横向查看等级、血量与冷却时首列英雄名保持固定。

在[兽王这局](https://dota2.ai/r/9100904020?hero=beastmaster&lang=zh&t=1832.9&film=phantom_assassin)的「这局换你来打」里，点一个英雄看他的打法，点一句讲解回到那一秒。有这个英雄的实机镜头就看实机，其他时刻看战术图。换位置不会另开复盘。教学局标明编辑讲解，其他比赛按教练给出的分工和对位展示。

[**41:55**](https://dota2.ai/r/9100904020?hero=beastmaster&lang=zh&t=2515) 对照跳脸和重击记录。每秒一次的位置样本算不出兽王从哪一帧起能出手。

</details>

<details>
<summary><b>战报没到、免费额度用完或录像过期怎么办？</b></summary>

**战报还没到？** 如果录像已经解析过，带英雄的链接可以先看回放。拖过进度条或切到 3D，复盘到达时也会保留你的视角。 录像请求较多时，点「重试回放」就能回到分享的那一刻，不消耗复盘次数。倒计时结束后由你决定是否重试。

免费教练暂停时，仍能看自己的录像。有实机讲解的英雄会停在选好的那一秒。其他比赛可选一段交战，从首次交手看到这段最后一次阵亡，也能单独查某次施法。阵亡按时间分组，同一段可能发生在不同路。

**免费复盘用完了？** 点大招、阵亡、击杀、推塔或肉山，回看前后各 5 秒。提问单独计次。提问也到上限时，仍能从原问题回放或点进附近的记录。如果同一时刻还记下了减益免疫、眩晕等状态，会一起显示。只有施法记录时，无法判断是否命中。重试会保留原来的英雄和时间。页面按当地时间提示何时可再试，到点不会自动提交。

从分享链接打开单个动作，点「看这一波」就能往前看 5 秒，不用先生成复盘。切换语言后，若仍能找到这条记录，片段会停在刚才看到的位置。

过期录像有 OpenDota 分时记录时，可以选择用战报分析。只有终局战绩时，无法还原走位、技能时机或弃线时间。

</details>

## 更多复盘场景

### 从玩家找比赛

选「好友码」打开公开战绩。问「我总是开早了吗」，教练就能从这次查询的常规对局中挑选相关比赛。需要时可尝试补取至多两局录像，失败时会标明资料范围。查看公开战绩不会绑定账号。

### PvE 复盘

输入迷乱奇境的比赛号，或打开 [PvE 复盘](https://dota2.ai/pve?lang=zh&tab=review)。点首领或一次阵亡，再问当时能做什么。有开战记录时能核对出装、镶嵌、直伤来源和保命道具。两波的比例都指本人对首领的直伤。仅有击杀日志时，不能认定是哪招打死了你。尚未读到的关卡参数标为「数值待核对」。

[版本](https://dota2.ai/patch?lang=zh)可查英雄和装备变化。[社区](https://dota2.ai/community?lang=zh)可讨论打法。桌面端从「更多」打开接入说明和运行看板。网页支持中、英、俄、西四种语言与明暗主题。

<a id="ways"></a>

## 4 种使用方式

[Web](#web) · [DeepSeek Harness](#dsh) · [MCP](#mcp) · [CLI / HTTP](#cli) · [Business](https://dota2.ai/developers?lang=zh#business)

<a id="web"></a>

### 1. 网页版（`https://dota2.ai`）

从[网页](https://dota2.ai/?lang=zh)免费开始，也能[接入自己的模型](https://dota2.ai/?lang=zh#byok)。可以分享单个动作，或从整局报告导出战报海报 PNG。可选服务商有DeepSeek、OpenRouter、硅基流动、智谱 GLM、月之暗面 Kimi 和通义千问。

<a id="dsh"></a>

### 2. DeepSeek Harness 桌面端（`@qianhaoq/dsh-dota2ai`）

用 [DeepSeek Harness](https://www.deepseek.com/harness/) 在桌面端复盘、匹配 Steam 录屏并将缓存保存在 `$DSH_HOME/dota2ai`。不占站点队列或每日复盘额度，模型用量按你的服务商规则计算。

**在 DSH 内更新。** 如果通过 npm 安装，在 **插件** 页刷新，选择 **dota2.ai → 升级到…**，在弹窗中点 **更新**。只会列出兼容当前宿主的新版本。源码或本地压缩包用户先在同一配置中用下面的 npm 包名重新安装一次。

**切换 DSH 会话后**，从侧栏重新打开 **dota2.ai**，就能回到原来的比赛、英雄和录像时间点。面板会查询已有复盘的进度。草稿只保留在内存中，重载插件或切换账号后清空。点击聊天里的工具卡片会打开卡片指定的页面。

1. **下载并打开 [DeepSeek Harness](https://www.deepseek.com/harness/)**（macOS / Windows），登录或填入你的 **DeepSeek API Key**。
2. **在聊天框发送下面这句话**，从 npm 或国内的 npmmirror 安装或更新插件。
   ```text
   请在当前桌面端配置中安装或更新 Dota 2 复盘插件，指定版本为 @qianhaoq/dsh-dota2ai@0.2.340，完成后告诉我怎么从左侧栏打开 dota2.ai。
   ```
3. **点击左侧栏 `dota2.ai`** 打开完整复盘界面，或在聊天中直接说：*「复盘我的 Dota 2 比赛 9100904020，我玩的是兽王。」*聊天工具卡支持四语机制知识库预览（含版本与冲突校正徽章）、玩家跨场复盘判词与场次（直达 `#player-coach`），以及 `/patch` 与 `/r/:matchId` 站内跳转。

**用自己的实机画面复盘。** 在 [DSH 本机面板](packages/dsh/README.md#steam-game-recording) 输入比赛号。教练从比赛录像里挑出关键几波，面板自动匹配 Steam 录屏。点「跟教练看」，画面会在你要做决定的那一刻停住。没录到的部分用战术地图。视频留在本机，模型和分享链接都拿不到。按 Esc 或拖动时间轴，随时接手。

<details>
<summary><b>Linux 或终端安装与更新</b></summary>

以下命令需要 **Node 24.x（≥ 24.22.3）或 Node ≥ 26.13.1**。插件支持 DSH 0.2.x（从 `0.2.1-rc.3` 起）、0.3.x（从 `0.3.0-rc.1` 起）和 0.4.x（从 `0.4.0-rc.1` 起）。

```sh
npm install -g pnpm @deepseek-ai/dsh@0.4.0-rc.2
dsh plugin --profile web add @qianhaoq/dsh-dota2ai@0.2.340
dsh web
```

在 DSH 的密钥窗口输入自己的密钥并选择模型。

**只更新插件。** 指定版本号能避免 pnpm 的新包等待期让你装到旧版。[查看官网当前命令](https://dota2.ai/developers?lang=zh#ways-dsh)。

```sh
dsh plugin --profile web add @qianhaoq/dsh-dota2ai@0.2.340
```

</details>

<details>
<summary><b>教练选项、本地工具和故障诊断</b></summary>

共享本机 `$DSH_HOME/dota2ai` 缓存，内置 12 个工具（详见 [`packages/dsh`](packages/dsh/README.md)）：`dota2ai_replay_review`、`dota2ai_recent_matches`、`dota2ai_match_scoreboard`、`dota2ai_replay_ask`、`dota2ai_hero_matchup`、`dota2ai_wiki_lookup`、`dota2ai_mechanics_lookup`、`dota2ai_player_history`、`dota2ai_player_trends`、`dota2ai_player_coach`（近 30 场标准 PvP 玩家维度跨场复盘与连败诊断）、`dota2ai_patch_advisor`、`dota2ai_pve_coach`（迷乱奇境 N5 0→1 PvE 教练与实时 `.dem` 录像复盘）。内嵌 DSH 界面与网页端对齐实时 SSE 流式体验，覆盖录像追问、开黑复盘局（`/api/agent/:id/team-audit/stream`）、玩家维度教练（`/api/agent/players/:id/coach` 实时工具排查步骤）、版本顾问（`/api/patch/chat` 增量流与多轮 `turn_manifest`）以及迷乱奇境 PvE 教练（`/api/pve/chat`）。

**Dota 2 英雄数字人教练选项（`coach`）**：单局追问（`/api/agent/:matchId/chat`）、迷乱奇境 PvE 对话（`/api/pve/chat`）、玩家跨场教练（`/api/agent/players/:id/coach`）、MCP `replay_ask`、内嵌 DSH RPC 以及原生 DSH 工具（`dota2ai_replay_ask`、`dota2ai_player_coach`、`dota2ai_pve_coach`）均支持可选 `coach` 参数，可选 6 位招牌英雄导师（`axe`、`invoker`、`crystal_maiden`、`legion_commander`、`oracle`、`gyrocopter`）或 `played_hero`（自动切换为本局所玩英雄亲自复盘，覆盖全部 128 位英雄）。留空或传入无效值时会安全回退为默认中性教练提示词，且始终保留严格事实核验门禁（`verifyText` / `verifyMidwayReply` / `verifyPlayerDiagnosis`）。教练偏好和收藏的片段只保存在本机（`dota2ai.heroCoach.v1`）。在证据页选中引用的时间，收藏到首页，再点比赛号就能回到那一秒。

**失败分流与诊断日志**：复盘界面将可重试的模型/网络瞬时故障（保留 **重试** 按钮）与不可通过重试解决的内部错误（`internal_error`，隐藏 **重试** 按钮，避免反复重试）区分呈现；在 DeepSeek Harness 中，内部错误会把脱敏后的本地诊断（自动剥离密钥与用户家目录）以及仅含数字的每次模型调用耗时写入 DSH 宿主日志，并引导查看日志或更新 `@qianhaoq/dsh-dota2ai` 插件。`dota2ai_player_coach` 工具超时上限为 **240 秒** 以兼容多轮跨场录像下钻与慢思考模型，`dota2ai_replay_review` 支持立即响应取消信号。

</details>

<a id="mcp"></a>

### 3. MCP 服务（Claude Code、Claude Desktop、Codex、Gemini CLI、Cursor、VS Code）

托管 Streamable HTTP 地址 **`https://dota2.ai/mcp`**，提供 **7 个工具**（`replay_review`、`recent_matches`、`match_scoreboard`、`replay_ask`、`hero_matchup`、`wiki_lookup`、`mechanics_lookup`）。只读工具与读取已有复盘保持跨站可访问；发起托管录像解析、新建复盘或 `replay_ask` 会拒绝外站浏览器 `Origin` 请求头（非浏览器 MCP 客户端、同源与 `localhost` 照常放行）：

| 客户端 | 接入方式 |
| --- | --- |
| **Claude Code** | `claude mcp add --transport http dota2ai https://dota2.ai/mcp` |
| **Claude Desktop（自定义连接器）** | 打开 **设置 → Connectors → 添加自定义连接器**，填入 `https://dota2.ai/mcp` |
| **Codex** | `codex mcp add dota2ai --url https://dota2.ai/mcp` |
| **Gemini CLI** | `gemini mcp add --transport http dota2ai https://dota2.ai/mcp` |
| **Cursor** | [一键安装到 Cursor](https://cursor.com/en/install-mcp?name=dota2ai&config=eyJ1cmwiOiJodHRwczovL2RvdGEyLmFpL21jcCJ9) 或在 `~/.cursor/mcp.json` 中添加 `{"mcpServers":{"dota2ai":{"url":"https://dota2.ai/mcp"}}}` |
| **VS Code** | `code --add-mcp '{"name":"dota2ai","type":"http","url":"https://dota2.ai/mcp"}'` |

<details>
<summary><b>Claude Desktop 本地 stdio 配置（<code>packages/mcp</code>）</b></summary>

Clone 仓库并执行 `npm ci` 后，写入 `claude_desktop_config.json`：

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

没有 MCP 客户端？直接把 **[`https://dota2.ai/llms.txt`](https://dota2.ai/llms.txt)** 交给任意可联网的 Agent 即可调用。

<a id="cli"></a>

### 4. CLI（`packages/cli`）与 HTTP API

[公共 HTTP 接口](https://dota2.ai/developers?lang=zh#ways-http)按调用方限流。接入团队产品或有批量需求时，查看 [Business](https://dota2.ai/developers?lang=zh#business) 或[联系维护者](#contribute)。

[CLI](packages/cli/README.md) 从仓库运行，七个命令都支持 `--lang en|zh|ru|es` 和 `--json`。可以先读一份战报，再离线查百科。

```bash
git clone https://github.com/qianhaoq/dota2.ai.git && cd dota2.ai && npm ci
node packages/cli/bin/dota2ai.js scoreboard 9091400302 --hero tidehunter --lang zh
node packages/cli/bin/dota2ai.js wiki interact axe,bristleback --topics bkb,break --lang zh --json
```

<details>
<summary><b>CLI 示例与 HTTP 接口</b></summary>

~~~text
node packages/cli/bin/dota2ai.js recent <好友码或主页链接> --lang zh
node packages/cli/bin/dota2ai.js scoreboard 9091400302 --hero tidehunter --lang zh
node packages/cli/bin/dota2ai.js ask 9091400302 --hero tidehunter "25:00 那波团为什么输了？" --lang zh [--history <json>] [--json]
node packages/cli/bin/dota2ai.js matchup tidehunter ursa --rank legend --lang zh
node packages/cli/bin/dota2ai.js prepare 9091400302 --dem /path/to/9091400302.dem
node packages/cli/bin/dota2ai.js wiki interact axe,bristleback --topics bkb,break --lang zh --json
node packages/cli/bin/dota2ai.js trace
~~~

更多子命令（`recent`、`scoreboard`、`ask`、`matchup`、`prepare`、`wiki`、`trace`）见 [`packages/cli`](packages/cli/README.md)，公开 HTTP JSON 接口见 [`https://dota2.ai/llms.txt`](https://dota2.ai/llms.txt)。

串行验收时可用 `POST /api/agent/:matchId/review/guarded`，参数与配额沿用普通复盘。每次新开任务前先向模型服务商查询余额，确认高于保留额度且有余量。无法确认就停止本次评测。读取已有复盘不调用模型。

Grok Bot 专用渠道：部署时配置 `GROK_CHANNEL_SECRET`（通过请求头 `X-Dota2ai-Channel-Secret` 或 `Authorization: Bearer <secret>` 鉴权，不走 URL 参数以免落盘日志）及 `GROK_CHANNEL_REVIEW_DAILY_MAX` / `GROK_CHANNEL_CHAT_DAILY_MAX` 后，经 `/mcp` 进入的 Grok Bot 请求改用专用渠道每日配额，不再受单出口 IP 每日 2 次限制（全站每小时/每日与模型并发上限仍生效），并在 `/stats` 独立归入 `grok` 渠道统计。

</details>

<a id="工作原理与工程铁律"></a>
<a id="engine"></a>

## 教练怎样核对一句话

复盘模型（`v190`）先读 `match_brief`，再查录像和对应版本的资料，自行判断讲哪几波。[校验程序](lib/agent/review/verify.js)用本轮工具结果核对引用、时间和数字，没有依据的内容可修复或剔除。[证据卡](lib/agent/evidence.js)从录像重新计算。未知值保留为 `null` 或记入 `gaps`。想知道那一刻能不能交技能，点回那次阵亡，查蓝量和控制。冷却转好只说明计时结束。

展开大招证据，可对照前后 12 秒内对手的大招和黑皇杖，最多列最近六次。同一时刻的操作不判先后。版本、常规模式和肉山阵亡时间都能核实时，团战或拆塔后还会标出肉山在哪个时间之前无法重生，实际刷新时刻仍未知。

点开出装证据，可以按对手核对每件大装备到手前的阵亡次数。例如熊战士旁边的 7/8，表示他全局击杀你八次，其中七次在这件装备到手前。购买和到手分别计时。

教练选了可对照的高分局时，十人战报下方会出现**本局时间**。点时间跳到那次出手，展开对照再看高手的处理。技能核对会区分全场用了几次、阵亡前有几次没开，以及技能交在对方免疫之前还是期间。

如果网页复盘核验后还缺几人的点评，服务端可在本次复盘的时限内补问一次，只发缺项英雄的本局记录，最多等 30 秒。展开战报、切换镜头或对照其他比赛都不会调用模型。服务端为保存主复盘预留五秒。补写超时时，已核验的主复盘照常返回。

主复盘可以同时带回十人的简评，每条分别核验。教练通过 `match_baselines` 的 `kind=situations` 按版本、英雄、位置和出手前的条件检索[冻结的录像库](docs/HERO_STUDY.md)。每位英雄收录 10–20 场，其中 3 场从开局读到终场。展开引用可以对照两局各自的时间线。外局只能提供参考，本局结论仍要有本局证据。未命中或版本不符时仍可看本局。展开高端局能看对线双方、5 分钟和 10 分钟的正补、兵线与野怪等收入差、前期加点，以及出手前已有的装备和首用对象。

[中文英雄笔记](docs/HERO_STUDY.md#offline-teaching-guide)可将三局停在同一分钟。另有 37 场可看双方笔记，对照加点、兵线收入和装备第一次用在谁身上。

把任一英雄的战报展开，点「对照高端局的对线与出装」。按分钟看同路英雄的钱差在哪，接着看 10–20 分钟往哪走、哪座塔掉了、装备什么时候第一次用。`kind=lane_examples` 是赛后对照，指定 `against` 要求两局都和这个英雄对线。只有本局时间可以跳回本局。地图可选两人测距、回到插眼时刻。若有兵线记录，箭头标记前排兵群中心，数字统计整条线。

复盘工具的摘要可以带回 `players`，包含本局各人的提示和时间。`comparisons` 标有 `background_only`，查看对照局不会拖动本局进度。

<details>
<summary><b>录像轨迹、版本参考和核验流程</b></summary>

<img src="docs/assets/architecture.zh.svg" alt="dota2.ai 架构图：Valve/完美世界 .dem 录像提取为 ~250 KB 轨迹，由 23 个查询工具排查，经 verifyReview 纯代码门禁校验后呈现为录像直算证据卡" width="100%">

1. **列式录像轨迹（`packages/review-engine/src/trace`）**：从 Valve 或完美世界拉取 `.dem` 并提取为紧凑轨迹（1 Hz 英雄坐标、技能施放、战斗日志、阵亡、团战、建筑、眼位、出装时间，以及可选 Trace v5/v6 信号：16/17 号中立神器与附魔分槽、7.40–7.42a 无条件破坏/抗疗/保命修饰器、因果破雾归因、痛苦魔方伤害与魔晶归属、TP 打断遥测，以及仅在 `extractor.visibility_verified === true` 时开放的实证 `exposed_to_enemy` 标记），始终经 `linkHeroNames` 关联读取。

2. **23 个事实与机制查询工具（`lib/agent`）**：工具只提供事实、机制参考与 `gaps`，由模型自主判断主因与解法（绝不写死固定出装或分锅公式）。整局概况（胜负、时长、阵容、关键团战、转折点、对线失利指标、防御塔损失与溃败区间）在首轮经 `match_brief` 预注入。`v137` 引入按英雄技能与物品快照逐项过滤的跨补丁机制恢复，让旧版本对局（如 `7.41f`）保留有效 Dota 2 克制机制，减少误引其他版本技能的风险。

复盘开始时先读取十人的动作编号和主视角前十分钟内最早四次阵亡的片段，保留原始时间。教练查询或玩家点开证据时，再计算完整的阵亡报告。

</details>

<details>
<summary><b>玩家跨场复盘、版本顾问和组队复盘</b></summary>

1. **玩家复盘**（`lib/agent/playerReview`）。从最近最多 30 场公开标准 PvP 对局中挑与问题相关的比赛，核心和辅助分开看。一次网页复盘结束后，下一次从新问题出发。
   - `inspect_match_replay` 先读已有资料。教练可用 `fetch_if_missing: true` 在一轮内尝试补取最多两场候选录像，取到后在同一轮查证。
   - `hero_playbook_reference` — 汇总 STRATZ 同分段英雄×位置关键装备中位时间（含 629 组 `item_median_refs`）与时长胜率曲线、职业局中期出装与对位克制装备抬升、当前版本英雄改动、语料库基准分位、编译版机制知识库 KB / DOTA2 刀塔百科技能交互（无视减益免疫、破坏禁用、林肯/莲花、驱散等级、缠绕/眩晕施法约束）、A 杖/魔晶升级与克制出装画像。
   - `mechanics_lookup` — 直查编译版 Dota 2 机制知识库（`source: "kb"`）与 DOTA2 刀塔百科（`source: "wiki"`），支持按指定 `match_id` 限定该局 10 英雄机制交互。
   - `submit_player_review` — 提交结构化复盘（`verdict`、`root_causes`、分阶段 `win_playbook`、`working_strengths`、`priority_matches`、`blind_spots`）。
   - 打开玩家页不会触发解析。主动复盘时，缓存不足三场可在 2.5 秒预算内补查最多四份战报。每次新解析最多额外等 60 秒，进度通过 SSE 传回。回答区分录像、战报详情和终局摘要，标出缺失资料。
2. **实时版本顾问（`lib/patch`，`POST /api/patch/chat`）**：严格基于 Valve 官方最新改动日志、STRATZ 版本前后英雄胜率/出场率变化与 10–25 分钟装备出场/胜率、已提交 Valve 游戏文件版本快照以及编译版机制知识库 KB / DOTA2 刀塔百科回答版本问题，提供 **8 个版本顾问工具**（`patch_overview`、`hero_patch`、`meta_movers`、`item_patch`、`patch_diff` 跨版本技能与装备数值精确对比、`general_changes`、`search_notes` 以及统一 KB 优先 + 百科的 `mechanics_lookup`，取代原 `wiki_lookup`）。
3. **Agentic 开黑复盘局（`lib/agent/teamAudit.js`，`POST /api/agent/:matchId/team-audit/stream`，`dota2.ai/team-audit@1` v4）**：聚合单方 5 人三阶段档案（`laning` / `midgame` / `late_fights`），通过 SSE 实时流式推送最多 4 次按需下钻排查步骤（支持无状态 `X-DeepSeek-Api-Key` BYOK），并严格执行事实、引用、零视野猜测与轻松解说语气核验：
   - **完整录像模式**（已解析 `.dem` 轨迹）：`inspect_fight`（`timeline:<from>-<to>`）、`inspect_death`（`death:<hero>:<n>`）、`inspect_state`（`state:<hero>:<t>`，仅 1 Hz 站位与血蓝，不含迷雾视野）、`mechanics_lookup` 与 `submit_team_audit`。
   - **OpenDota 降级模式**（`source_mode: "opendota_parsed_only"`，当 Valve `.dem` 过期 >14 天时）：仅开放 `inspect_od_ref`（`od:fight:<n>`、`od:building:<n>`、`od:phase:<hero>:<n>`、`od:lane:<hero>`、`od:items:<hero>`）、`mechanics_lookup` 与 `submit_team_audit`（严格禁用所有 1 Hz 录像工具）。

</details>

<a id="dev"></a>

## 自托管与本地开发

需要 **Node 20.10+**。

### 不用密钥跑通示例

本地示例用脚本回答，走真实工具和校验流程，无需模型密钥。

~~~sh
npm ci
npm run build
npm run preview:coach
~~~

打开[本地首页](http://127.0.0.1:4180/?lang=zh)，输入 `9100904020 我玩兽王`。看[夜魔和小鱼的 15:40](http://127.0.0.1:4180/r/9080127650?hero=night_stalker&lang=zh&t=940)。可另试 `9142103400 我玩火枪`。查看[复盘台与实机片段](docs/REPLAY_DESK.md)和[评测方法](evals/coach/README.md)。

### 启动自己的服务

实时复盘和追问需要 `DEEPSEEK_API_KEY`。启动前请将配置导出到当前终端，`server.js` 不会自动读取 `.env`。 自部署时只允许内网访问录像解析服务。个人密钥和玩家历史不要写入服务端存储或日志。

```bash
npm ci
cp .env.example .env                     # 需在 shell 中导出环境变量；server.js 本身不读取 .env
npm run start:dev                        # Vite (:5173) + Express (:8080)
```

<details>
<summary><b>源码目录与部署</b></summary>

运行 `npm run build && npm start` 后，Express 会提供 [robots.txt](https://dota2.ai/robots.txt) 和[站点地图](https://dota2.ai/sitemap.xml)。首页、玩家讨论区、版本、接入说明和使用统计页的四种语言版本各有规范网址，并互相链接。站点地图不列出玩家档案、比赛或单个帖子。

```text
lib/agent/                        复盘 Agent：循环、23 个查询工具、verifyReview、证据卡、开黑复盘局、追问
lib/data/                         按版本对齐的 7.40–7.42a 常量、机制知识库 KB、离线刀塔百科
lib/upstream/                     多上游客户端（OpenDota、STRATZ、Steam Web API、Steam GC、odota/parser）
packages/review-engine/src/trace  纯函数列式录像轨迹构建与查询原语
src/studio/, src/inkLesson/, src/agent/, src/coach/, src/patch/, src/developers/, src/community/, src/stats/, src/user/
                                  复盘与证据、水墨精讲、首页与玩家页、版本、接入、社区、统计和本地档案
packages/dsh/、packages/mcp/      DeepSeek Harness 原生插件与 Streamable HTTP / stdio MCP 服务
packages/cli/                     在线/离线 CLI、离线百科查询与轨迹工具
server.js                         Express 主服务
```

进阶架构文档：[`docs/AGENT_PIPELINE.md`](docs/AGENT_PIPELINE.md)、[`docs/GAME_UNDERSTANDING.md`](docs/GAME_UNDERSTANDING.md)、[`CONTRIBUTING.md`](CONTRIBUTING.md)、[`AGENTS.md`](AGENTS.md)。

</details>

先用 `npm run eval:coach` 离线核对证据，再参考[盲评说明](evals/coach/README.md)和[两局暂停题](evals/coach/decision-cases.zh-CN.md)比较教练建议。证据测试通过不能证明玩家已经学会判断。

<details>
<summary><b>评测、模型成本与反馈</b></summary>

批量调用前先查服务商余额、估算花费并预留余量。

**编译版 Dota 2 机制知识库与 Golden Rubric 评测**：技能与装备攻防主动机制经 `node scripts/kb-compile.mjs --check` 编译校验，有对应录像的量表可以离线核对工具事实（`node scripts/eval-facts.mjs --traces <dir>`），复盘与对话质量由 `scripts/eval-run.mjs`、`scripts/eval-review.mjs` 与 `scripts/probe-chat.mjs` 持续回归验证。其中 `scripts/eval-run.mjs` 支持 `--compact-repair`（亦可通过环境变量 `AGENT_COMPACT_REPAIR=1` 开启，默认关闭）用于与完整上下文修复轮做 A/B 对照实验，以及 `--structured-slots`（亦可通过环境变量 `AGENT_STRUCTURED_SLOTS=1` 开启，默认关闭）用于灰度测试证据与卡片主指标的确定性槽位渲染，`scripts/eval-review.mjs` 支持 fail-closed 语义评测门禁参数（`--judge-min-hit-rate <0..1>`、`--judge-min-clarity <1..5>`、`--judge-min-insight <1..5>`、`--judge-min-depth <1..5>`、`--judge-max-must-not <n>`，缺失或未评出指标一律按失败处理），`scripts/probe-chat.mjs` 支持 `--budget <amount>` 预算封顶与 `--min-pass-rate <0..1>` 通过率门禁；`scripts/feedback-flywheel.mjs` 统一聚合读者反馈与实时 `wrong:fact` 标旗并生成 `status: "draft"` rubric 与分诊报告（支持 `--reviews <dir>`、`--min-votes <n>`、`--min-fact-votes <n>`、`--include-internal`——默认排除内部反馈、`--overwrite-drafts`、`--dry-run`、`--report-md <file>`、`--report-json <file>`、`--json`，绝不覆盖 `status: "approved"` rubric）。

</details>

<a id="contribute"></a>

## 开源、反馈与联系

发现教练讲错了？在 [Issue](https://github.com/qianhaoq/dota2.ai/issues) 里写下比赛号、英雄、局内时间、教练原话，以及哪条记录让你有不同判断。请删去密钥和个人信息。提交代码前先看[贡献说明](CONTRIBUTING.md)和[仓库约定](AGENTS.md)。

<details>
<summary><b>提交 PR 前的检查</b></summary>

~~~bash
npx tsc --noEmit
npx tsc -p packages/review-engine/tsconfig.json --noEmit
node --check server.js
node scripts/kb-compile.mjs --check
npm run build
npm test
~~~

</details>

- **GitHub 开源仓库**：[https://github.com/qianhaoq/dota2.ai](https://github.com/qianhaoq/dota2.ai)
- **问题反馈与功能建议**：[https://github.com/qianhaoq/dota2.ai/issues](https://github.com/qianhaoq/dota2.ai/issues)
- **X（更新动态与私信）**：[https://x.com/kilocean](https://x.com/kilocean)
- **联系邮箱**：[qianhao1229@gmail.com](mailto:qianhao1229@gmail.com)
- **开源许可**：[Apache-2.0](LICENSE) — 可自由使用、修改、自部署和二次开发（含商用），保留许可文本与 [NOTICE](NOTICE) 即可。Valve 的游戏素材以及 `NOTICE` 列出的其他第三方数据不在许可范围内。

## 致谢

- **[OpenDota](https://www.opendota.com/)**（`odota/dotaconstants`、`odota/parser`）— 公开比赛元数据、录像地址发现、游戏常量与职业出装统计。
- **[STRATZ](https://stratz.com/)** — 分段位英雄对位、分位置成装时间与版本前后胜率变动。
- **[DOTA2 刀塔百科（`wiki.dota2.com.cn`）](https://wiki.dota2.com.cn/)** — 权威中文 Dota 2 技能、物品与交互机制资料来源。
- **[Valve Corporation](https://www.dota2.com/) & [完美世界](https://www.dota2.com.cn/)** — 官方多语更新日志、`.dem` 录像服务器与 Steam CDN 资源。
- **[Dotabuff 开源项目](https://github.com/dotabuff)**（`manta`、`d2vpkr`）与 **[SteamDatabase](https://steamdb.info/)** — Source 2 `.dem` 解析与逐版本脚本快照。

<sub>粉丝项目，与 Valve Corporation 及完美世界无关，也未获其认可。Dota、Dota 2 和 Steam 是 Valve Corporation 的商标。</sub>

[![CI](https://github.com/qianhaoq/dota2.ai/actions/workflows/ci.yml/badge.svg)](https://github.com/qianhaoq/dota2.ai/actions/workflows/ci.yml)
[![Dota 2 7.42 / 7.42a 版本](https://img.shields.io/badge/Dota%202-7.42%20%2F%207.42a-c23c2a.svg)](https://www.dota2.com/patches/7.42)
[![DeepSeek Harness 插件](https://img.shields.io/npm/v/%40qianhaoq%2Fdsh-dota2ai?label=DeepSeek%20Harness%20%E6%8F%92%E4%BB%B6&color=4d6bfe)](https://www.npmjs.com/package/@qianhaoq/dsh-dota2ai)
[![许可: Apache-2.0](https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF-Apache--2.0-d6b46a.svg)](LICENSE)
