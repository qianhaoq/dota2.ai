<div align="center">

<a href="https://dota2.ai/r/9100904020?lang=zh&hero=beastmaster">
  <img src="docs/assets/hero-banner.zh.svg" alt="dota2.ai — 逐秒拆解你的 .dem 录像，说的每一句都拿得出记录。" width="100%">
</a>

<br>

[![CI](https://github.com/qianhaoq/dota2.ai/actions/workflows/ci.yml/badge.svg)](https://github.com/qianhaoq/dota2.ai/actions/workflows/ci.yml)
[![Dota 2 7.42 / 7.42a 版本](https://img.shields.io/badge/Dota%202-7.42%20%2F%207.42a-c23c2a.svg)](https://www.dota2.com/patches/7.42)
[![DeepSeek Harness 插件](https://img.shields.io/npm/v/%40qianhaoq%2Fdsh-dota2ai?label=DeepSeek%20Harness%20%E6%8F%92%E4%BB%B6&color=4d6bfe)](https://www.npmjs.com/package/@qianhaoq/dsh-dota2ai)
[![许可: Apache-2.0](https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF-Apache--2.0-d6b46a.svg)](LICENSE)

[**核心体验**](#玩家打开复盘能看到什么) · [**真实对局 Demo（`#9100904020`）**](#一场真实对局从-dem-到复盘判词) · [**4 种使用方式**](#4-种使用方式) · [**工作原理与工程铁律**](#工作原理与工程铁律) · [**自托管与开发**](#自托管与本地开发) · [**开源与反馈**](#开源反馈与联系) · [**English**](README.md) · [**Русский**](README.ru.md) · [**Español**](README.es.md)

</div>

---

**dota2.ai** 是一个 AI 原生的 Dota 2 录像复盘教练（`v168`）。它不止看终局 KDA，而是真正下载并解析你的 Valve / 完美世界 **`.dem` 对局录像**，调用 **23 个查询工具** 结合按版本对齐的 Dota 2 技能与物品机制，并在展示前用纯代码核对每一个时间点、数字与记录引用——直接告诉你**这一局具体犯了哪些错、按 Dota 2 机制怎么打、怎么出装才能赢**，全面支持 **简体中文、English、Русский、Español**。

---

## 玩家打开复盘能看到什么

[**迷乱奇境 · 木偶王（N5）专区**](https://dota2.ai/pve?lang=zh) 位于首页顶部，在搜索框或个人面板上方，并附有社区静态图鉴与构筑广场搭档 [**迷乱奇境图鉴 (`miluantujian.com`)**](https://miluantujian.com/#home) 推荐入口（静态图鉴查数据、构筑器与广场去图鉴，动态 AI 教练与 `.dem` 录像复盘来本站）。按上手难度筛选 31 位活动英雄，通关进度保存在本机。

- **Agent 核心「10 秒看懂」N5 作战一图流（25,790+ 场纯 N5 实测，服务端秒开缓存 + 按本局重写）**　彻底告别静态数据墙与长篇文字堆砌：选定任意 31 位英雄（按真实 N5 胜率排榜，默认直开军团指挥官，顶栏快切 `#1 神谕者 70% / #2 军团 67% / #3 朗戈 64% / #4 米拉娜 63.9% / #5 玛西 63.8%`），主舞台直接呈现由 **PvE Guide Agent** 调用实测工具推理并核验生成的**图标化 N5 作战一图流**（`/api/pve/guide`、`submit_pve_guide`）：一句话定调、带官方图标的开局纪念品胜率卡与避坑条、**终局 6 格装备与可视化孔位/词条蓝图**（真实装备图标 + 2–8 孔实测孔点 + 传说强化增幅/装备属性/传说额外充能彩色词条签 + 强化工具花钱优先级）、前 6 级图标化加点与核心强化、局外点数筹码与 3–4 条木偶王/安可保命铁律。默认英雄攻略按 `(英雄, 语言, 版本)` 服务端自动缓存秒开；勾选局内 3 选 1 纪念品（内置**实时确定性负协同红框警报**如蛇发女妖宝石+虚无之矛）或调整点数/模式/卡点后一键重写，底部支持轻量追问。原始 25,790 场 N5 统计、古董配方、Valve 原版说明与 13 场通关录像收在下方可展开的**「原始 N5 实测数据与速查」抽屉**。复盘页（`/pve?tab=review`）升级为极简 AI 原生 Intelligence UI：单行紧凑顶栏与折叠式局外调参条释放首屏空间，左侧以横向 4 人小队条、单面整合数据/6 格装备条、6 步 `.dem` 解析进度条（含构建阶段及过期/上传倒计时提示）和默认展开的阵亡保命装时间轴呈现证据，右侧由英雄数字人教练随对局与 `.dem` 状态实时切换情绪与开场诊断，上方直出快捷诊断筹码并支持回车直发追问（说明改写或强化数值调整时，页面先显示英文原文或标**数值待核对**，绝不沿用旧数）。
- **三栏干净「局内速查」工作台**　在 [局内速查](https://dota2.ai/pve?lang=zh&tab=points) 一键切换三张专注面板：**首领与木偶王安可**（第一/二幕 6 大首领含实时血量/减伤一击承伤计算、木偶王终场/安可 8 招交互式走位图、26+6 活跃房间与 4 件保命装）、**局内 NPC 与强化工具**（Valve 实测 4 种强化工具定价、4 种装备级强化分档与 0%/仅传说 +1 陷阱、7 位任务 NPC 与 8 位后台访客、5 条致命负协同，一键直发 AI）、**奇异交易所与商店**（0–146 点精确升级规划与 `20/40/60/80/100/146` 快捷档位、商店刷新预算计算器与核心机制规则）。
- **AI 实战副驾驶与实时 `.dem` 录像复盘**　桌面端右侧常驻 **AI 实战副驾驶**（移动端/DSH 自动切为专注分页），与当前英雄、40/80 局外点数、单排/组排、卡点阶段及勾选的 3 选 1 掉落实时联动（命中负协同立即红框置顶提醒），背后由 15 个严格事实核验的工具驱动（真实 N5 大盘与单英雄实测、纪念品对比与负协同、局内强化工具与 15 位 NPC、0→1 卡关突破路线、个人历史战绩、N5 承伤算术、四人阵容协同、局外加点及 `.dem` 录像首领/死亡/四人全队审计）。复盘页采用左录像审计 + 右复盘教练双栏布局（例如 [狙击手 N5 复盘示例](https://dota2.ai/pve?lang=zh&tab=review&hero=sniper&match=9142103400)），支持公开 ID、自述或实时 `.dem` 解析/上传。[攻略动态](https://dota2.ai/pve?lang=zh&tab=updates) 按需刷新 Valve 公告、视频与社区样本。[资料来源与更新方式](docs/MIDWAY.md)。
- **从自己的对局开始**　在[复盘页](https://dota2.ai/pve?lang=zh&tab=review)输入 Steam 好友码，列出公开记录里你打过的每一把迷乱奇境（英雄、胜负、时长、阵亡）。打过还没赢过的英雄排在最前，英雄列表上有「几胜 / 几把」的角标，点一下就带着最近输的那把进复盘。公开记录里没有难度，所以列表里的胜局不会自动算作 N5 通关；好友码只保存在本机。
- **看 N5 里什么开局在赢**　在英雄的两件推荐开局下面点开 [N5 样本](https://dota2.ai/pve?lang=zh&hero=axe)：以每件纪念品开局的 N5 对局有多少把、赢了多少把。每一行都带自己的场次，只有和该英雄整体胜率的差距超出样本波动时才标颜色。教练拿到的是同一张表，引用时带上场次；它是参考，不是规则。
- **看哪些英雄大家都难过**　在「我的对局」里，打过还没赢过的英雄旁边会显示它的「N5 整体」胜率：所有玩家用这个英雄打 N5，所在队伍赢下的比例。教练拿到的是同一张表（按阵容或全部 31 个英雄），旁边列着攻略的上手难度分档——分档说的是操作要求，和胜率并不一致。
- **谁杀了你，用游戏里的名字说**　对局复盘里的击杀者、致命技能和你身上的装备，用的是游戏里的名字（重装步兵，而不是 `frog melee creep`），并将游戏文件里无 tooltip 的木偶王/自动人偶首领招式对应到页面练习卡与首领词条的四语标题（如「成排飞轮」「弹球连晕」「直线剑气」）：有译名的用你的语言，没有的用英文名；仅完全未知的键才回退显示键名。
- **问教练「这个英雄我为什么一直打不过」**　在「我的对局」里输入 Steam 好友码后，教练读得到你自己的记录：每个英雄打了几把、赢了几把，哪些英雄还没赢过，某个英雄最近几把怎么样。录像已经解析过的那几把，它还知道难度、打到了哪些首领、哪个没打掉、你在首领战内外各阵亡几次。「打过还没赢过」的英雄旁边有「问教练为什么」，一键带着问题去问。公开记录里没有难度，所以那里的胜局不算 N5 通关；教练拿到的是英雄、胜负和次数，没有你的账号和对局号。
- **问教练「还没通关的先打哪个」**　在页面顶部的全英雄 N5 清单里勾过英雄后，教练就知道哪些已标记、哪些还剩下；每个剩下的英雄旁边有它的「N5 整体」胜率，填过好友码的还有你自己用它的战绩——公开记录分不出 N5 通关和低难度通关，你现在打到哪一步只有这张清单说得清。「还没通关的先打哪个」一键发问。勾选是你自己的标记，只存在这台设备上；教练也只把它当作你的标记，没勾的英雄就只是没勾。

按玩家真实复盘动线设计的极简 **Daylight Paper 浅色画布**（默认，参考 Muse / Grok Bot 的低噪对话交互，右上角支持**一键切换深色 Obsidian Forge 模式**），搭配 **128 位英雄动态 OKLCH 气场** 与全站真实 Valve 英雄/装备/技能图标：

- **2.5D Dota 2 英雄数字人教练与地图联动互动剧场**：支持自由切换 **6 位招牌英雄导师**（斧王、祈求者、水晶室女、军团指挥官、神谕者、矮人直升机）或一键切为 **「本局英雄亲授」（`played_hero`，覆盖全部 128 位英雄）**；每场复盘顶部直接呈现可分幕播讲的 **3–5 幕互动剧场**（动态 OKLCH 情绪光效、呼吸微动、可选浏览器语音播报、一键跳转小地图关键秒、随点随问追问筹码、`/r/:matchId` 与 `/pve` 实时工具播报，以及纯本地「锁定下局军令」）。
- **聚焦首页、站内讨论区与全渠道监控看板**：轻量首屏 `/` 内置零网络交互式 2D 战术演示与一键复制 **MCP / CLI / DeepSeek Harness** 快捷接入卡片，拆出版本顾问（`/patch`）、开发者接入指南（`/developers`）、玩家讨论区（`/community`，免登录发帖/回复/点赞，支持关联比赛 ID 与英雄）以及公开全渠道监控看板（`/stats`，零 PII 展示网页版、BYOK、DSH 桌面插件、远程/本地 MCP、CLI 与 HTTP API 的访问量、使用次数、独立用户与 DAU 趋势）；对局页提供 **0 秒即开追问 Copilot 侧栏**（无需等待完整复盘写完即可直接查录像追问，移动端升级为底部半屏 `问教练` 抽屉）以及 **10 英雄一键切换视角**。
- **自适应英雄判词、渐进展开改法清单与低噪战情室**：长判词自动阶梯缩放（时间戳可直接点击跳图），搭配 3D 英雄透明立绘与 6 格终局装备成型分钟；`v166` 弹性复盘将结构化 **实战改法清单** 升级为跨整卡满宽双列动作卡（首屏突出 `触发时机 → 落地动作 + 装备图标`，详细机制依据收入按需展开的 `为什么这么打` 折叠区），亮点卡与横排 3 列 `三阶段节奏对照` 默认折叠次级录像证据，`本局因果演进` 以带时间节点预览的满宽折叠抽屉按需展开（无节奏对照时默认展开），并保留原地展开的 **双栏 10 英雄 2D 战术舞台**（点击即追问）。
- **统一转折指挥台、3 栏战术工作台与 Trace v6 证据**：每分钟 **经济曲线** + 可点击 **团战转折条** + **5v5 阵容蓝图 / 10 人装备与基准 / 1 Hz 全局轨迹图**，底层接入 Trace v5/v6 实证信号（独立中立神器 16 槽与附魔 17 槽、7.40–7.42a 无条件破坏/抗疗/保命修饰器、因果破雾归因、痛苦魔方伤害与魔晶归属、TP 打断 `macro:<hero>:tp:<n>`，以及仅在 `extractor.visibility_verified === true` 时开放的实证 `exposed_to_enemy` 字段）。
- **零 PII 跨场教练、Agentic 流式开黑复盘局与暗黑战报 PNG**：拉取近 30 场标准 PvP 对局（排除快速/人机/PVE），按 **核心（1–3 号位）与辅助（4–5 号位）严格隔离** 生成分阶段 **「怎么打才能赢」实战剧本**（`dota2.ai/player-review@2`），点击优先对局以零 PII 方式携带诊断焦点跳入 `/r/:matchId`；支持 **SSE 流式 Agentic 开黑复盘局**（`v4`，完整 `.dem` 与 OpenDota 降级双模式）、本地最多 5 个 Steam 账号趋势追踪、实时版本顾问，以及前端直出 **`1200×900` 暗黑战报海报 PNG**。
- 在 `/community` 中，发帖、回复或点赞请求失败后，重试相同内容会沿用原操作 ID。若 `/stats` 无法读取所选时段的数据，页面会显示错误，可点击**刷新**重试。其中的复盘漏斗每一步显示独立浏览器数（与日活同一套零隐私草图估算），旁边是事件次数，并多了两步：被限流或每日额度拒绝、改天回来。开始记录之前的日子只有次数：那天有多少浏览器不知道，不显示为 0。新增的两步和活动页（`/pve`）同理：记满第一个完整的统计日之前不显示，而不是显示为 0。

---

## 一场真实对局：从 `.dem` 到复盘判词

以下数据均直接取自仓库内真实录像 **[Match `#9100904020`（兽王 · 7.42 版本 · 42:31）](https://dota2.ai/r/9100904020?lang=zh&hero=beastmaster)**：

- **面板 KDA 看不出的真相**：**16/16 波团战全勤**、25:00 手握 **+3,565 经济领先**、27:27 隔着黑皇杖一记教科书级原始咆哮硬控幻影刺客 **3.4 秒**（`27:38` 击杀）、33:23 零死打出 **1 换 3**，但夜魇仍在 **42:31** 落败。
- **录像工具查到的决定性证据**（`immunity_windows` 在 `30:26–30:48` 转折团的返回记录）：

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

- **`30:34`**：幻影刺客在距你仅 **914 码** 处开启 **7 秒黑皇杖**并轰出 **8,524 英雄伤害**——而我方唯一穿魔免控制正处于 **66 秒冷却**（9.1 秒前在 `30:25` 交给了瘟疫法师）。
- **`36:05`**（`death:beastmaster:9`）：满血 **2,915 HP** 握着就绪的原始咆哮被连控阵亡（整局 3 次握大阵亡；10 次大招仅 **4 次** 给了幻影刺客）。
- **`19:00–29:00`**（`window:beastmaster:2`）：6 波赢团仅有 **1 波**（`22:57`）在 120 秒内转化为拆塔，且整局未出闪烁匕首或黑皇杖。

> [!TIP]
> **10 秒本地运行同一份离线 Demo —— 零 API Key、零外网请求：**
> ```bash
> git clone https://github.com/qianhaoq/dota2.ai.git && cd dota2.ai
> npm ci && npm run build && npm run preview:mock
> # 打开 http://localhost:4180/r/9100904020?lang=zh&hero=beastmaster
> ```
> 或直接体验线上实况：**[dota2.ai/r/9100904020?lang=zh&hero=beastmaster](https://dota2.ai/r/9100904020?lang=zh&hero=beastmaster)** 与 **[Match `#9091400302` 潮汐猎人](https://dota2.ai/r/9091400302?lang=zh&hero=tidehunter)**。

---

## 工作原理与工程铁律

<img src="docs/assets/architecture.zh.svg" alt="dota2.ai 架构图：Valve/完美世界 .dem 录像提取为 ~250 KB 轨迹，由 23 个查询工具排查，经 verifyReview 纯代码门禁校验后呈现为录像直算证据卡" width="100%">

1. **列式录像轨迹（`packages/review-engine/src/trace`）**：从 Valve 或完美世界拉取 `.dem` 并提取为紧凑轨迹（1 Hz 英雄坐标、技能施放、战斗日志、阵亡、团战、建筑、眼位、出装时间，以及可选 Trace v5/v6 信号：16/17 号中立神器与附魔分槽、7.40–7.42a 无条件破坏/抗疗/保命修饰器、因果破雾归因、痛苦魔方伤害与魔晶归属、TP 打断遥测，以及仅在 `extractor.visibility_verified === true` 时开放的实证 `exposed_to_enemy` 标记），始终经 `linkHeroNames` 关联读取。
2. **23 个事实与机制查询工具（`lib/agent`）**：工具只提供事实、机制参考与 `gaps`，由模型自主判断主因与解法（绝不写死固定出装或分锅公式）。整局概况（胜负、时长、阵容、关键团战、转折点、对线失利指标、防御塔损失与溃败区间）在首轮经 `match_brief` 预注入。`v137` 引入按英雄技能与物品快照逐项过滤的跨补丁机制恢复，让旧版本对局（如 `7.41f`）保留有效 Dota 2 克制机制且零新版本技能幻觉。
3. **纯代码事实验证门禁（`lib/agent/review/verify.js`）**：逐条核对每个时间戳、数字、出装占比与 `ref`；无依据内容最多修复 1 轮后直接剔除。严守 **未知绝不等于 `false`**（缺失保持 `null` + `gaps`）、**自动驳回战争迷雾/视野臆测**、**所有证据卡与 2D 回放均从录像轨迹重算**（`lib/agent/evidence.js`）。
4. **编译版 Dota 2 机制知识库与 Golden Rubric 评测**：技能与装备攻防主动机制经 `node scripts/kb-compile.mjs --check` 编译校验，全部 15 份 approved rubric 的工具事实暴露可离线零成本验证（`node scripts/eval-facts.mjs --traces <dir>`），复盘与对话质量由 `scripts/eval-run.mjs`、`scripts/eval-review.mjs` 与 `scripts/probe-chat.mjs` 持续回归验证。其中 `scripts/eval-run.mjs` 支持 `--compact-repair`（亦可通过环境变量 `AGENT_COMPACT_REPAIR=1` 开启，默认关闭）用于与完整上下文修复轮做 A/B 对照实验，以及 `--structured-slots`（亦可通过环境变量 `AGENT_STRUCTURED_SLOTS=1` 开启，默认关闭）用于灰度测试证据与卡片主指标的确定性槽位渲染，`scripts/eval-review.mjs` 支持 fail-closed 语义评测门禁参数（`--judge-min-hit-rate <0..1>`、`--judge-min-clarity <1..5>`、`--judge-min-insight <1..5>`、`--judge-min-depth <1..5>`、`--judge-max-must-not <n>`，缺失或未评出指标一律按失败处理），`scripts/probe-chat.mjs` 支持 `--budget <amount>` 预算封顶与 `--min-pass-rate <0..1>` 通过率门禁；`scripts/feedback-flywheel.mjs` 统一聚合读者反馈与实时 `wrong:fact` 标旗并生成 `status: "draft"` rubric 与分诊报告（支持 `--reviews <dir>`、`--min-votes <n>`、`--min-fact-votes <n>`、`--include-internal`——默认排除内部反馈、`--overwrite-drafts`、`--dry-run`、`--report-md <file>`、`--report-json <file>`、`--json`，绝不覆盖 `status: "approved"` rubric）。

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

> **一次复盘需要多久？** 单局录像复盘在线上默认 DeepSeek 4.1 Flash 下约需 **2–3 分钟**（录像拉取解析约 45–60 秒，Agent 深度排查与撰写约 60–90 秒）。推荐在 **DeepSeek Harness（DSH）** 桌面端用自己的宿主模型畅享不限次复盘与本地跨场记忆，或在网页右上角接入自有模型 Key（支持 **DeepSeek、OpenRouter、硅基流动、智谱 GLM、月之暗面 Kimi、通义千问**）。同局同英雄若已有其他语言的已核验当前版本复盘，切换语言会优先走跨语翻译与严格重验快速通道。

5. **玩家维度跨场复盘 Agent（`lib/agent/playerReview`，`dota2.ai/player-dossier@2` & `dota2.ai/player-review@2`）**：基于近 30 场标准 PvP 对局（仅天梯与普通匹配，自动剔除快速模式 / 人机 / PVE）构建确定性玩家档案，并从最多 10 场已缓存 1 Hz 录像中提取 **分位置严格隔离**（核心 1–3 号位 vs 辅助 4–5 号位）的对线、发育节奏、出装时间差、阵亡解剖、赢团转化与买活纪律诊断；若已缓存录像不足 3 场则自动补抓最多 4 场 OpenDota `match_detail` 作为降级深度，无录像/详情时诚实标注 `summary_only` 与 `gaps`。教练 Agent 采用多轮工具排查循环（整盘诊断最多 6 轮 / 10 次调用；追问最多 4 轮 / 6 次调用），在提交前通过 **4 个玩家复盘工具** 查证事实与机制，并由代码逐项核验引用 `match_id`、数字、时间点与机制来源：
   - `inspect_match_replay` — 按需下钻档案中任意对局的已缓存 1 Hz 录像（或比赛详情），按 `economy`、`fights`、`deaths`、`decisions`、`macro`、`items`、`lane` 及可选 `ward`、`roshan`、`save`、`item_impact` 分模块返回精简事实总览。
   - `hero_playbook_reference` — 汇总 STRATZ 同分段英雄×位置关键装备中位时间（含 629 组 `item_median_refs`）与时长胜率曲线、职业局中期出装与对位克制装备抬升、当前版本英雄改动、语料库基准分位、编译版机制知识库 KB / DOTA2 刀塔百科技能交互（无视减益免疫、破坏禁用、林肯/莲花、驱散等级、缠绕/眩晕施法约束）、A 杖/魔晶升级与克制出装画像。
   - `mechanics_lookup` — 直查编译版 Dota 2 机制知识库（`source: "kb"`）与 DOTA2 刀塔百科（`source: "wiki"`），支持按指定 `match_id` 限定该局 10 英雄机制交互。
   - `submit_player_review` — 提交结构化复盘（`verdict`、`root_causes`、分阶段 `win_playbook`、`working_strengths`、`priority_matches`、`blind_spots`）。
   - **数据深度与耗时预期**：`GET /api/agent/players/:id/dossier?scope=standard` 通常 **~1–3 秒** 返回（已缓存录像不足 3 场时 OpenDota 详情补抓限流在 ~2.5 秒内）；`POST /api/agent/players/:id/coach` 通过 SSE 实时流式展示工具排查步骤，多轮排查与核验常规约 **~15–45 秒** 完成，并明确返回 `data_depth`（`"replay"` | `"match_detail"` | `"summary_only"`）与 `gaps`。
6. **实时版本顾问（`lib/patch`，`POST /api/patch/chat`）**：严格基于 Valve 官方最新改动日志、STRATZ 版本前后英雄胜率/出场率变化与 10–25 分钟装备出场/胜率、已提交 Valve 游戏文件版本快照以及编译版机制知识库 KB / DOTA2 刀塔百科回答版本问题，提供 **8 个版本顾问工具**（`patch_overview`、`hero_patch`、`meta_movers`、`item_patch`、`patch_diff` 跨版本技能与装备数值精确对比、`general_changes`、`search_notes` 以及统一 KB 优先 + 百科的 `mechanics_lookup`，取代原 `wiki_lookup`）。
7. **Agentic 开黑复盘局（`lib/agent/teamAudit.js`，`POST /api/agent/:matchId/team-audit/stream`，`dota2.ai/team-audit@1` v4）**：聚合单方 5 人三阶段档案（`laning` / `midgame` / `late_fights`），通过 SSE 实时流式推送最多 4 次按需下钻排查步骤（支持无状态 `X-DeepSeek-Api-Key` BYOK），并严格执行事实、引用、零视野猜测与轻松解说语气核验：
   - **完整录像模式**（已解析 `.dem` 轨迹）：`inspect_fight`（`timeline:<from>-<to>`）、`inspect_death`（`death:<hero>:<n>`）、`inspect_state`（`state:<hero>:<t>`，仅 1 Hz 站位与血蓝，不含迷雾视野）、`mechanics_lookup` 与 `submit_team_audit`。
   - **OpenDota 降级模式**（`source_mode: "opendota_parsed_only"`，当 Valve `.dem` 过期 >14 天时）：仅开放 `inspect_od_ref`（`od:fight:<n>`、`od:building:<n>`、`od:phase:<hero>:<n>`、`od:lane:<hero>`、`od:items:<hero>`）、`mechanics_lookup` 与 `submit_team_audit`（严格禁用所有 1 Hz 录像工具）。

---

## 4 种使用方式

同一套纯函数复盘引擎覆盖 4 种端侧，全面支持 **简体中文（`zh`）、English（`en`）、Русский（`ru`）、Español（`es`）**：

| 使用方式 | 适用场景 | 接入方式 | API Key | 限制 |
| --- | --- | --- | --- | --- |
| **[1. DeepSeek Harness 桌面端](#2-deepseek-harness-桌面端qianhaoqdsh-dota2ai)** *（强烈推荐）* | 无排队畅用、本地跨场记忆与完整内嵌 UI | 下桌面端 + 发 1 句话安装 | 你自己在 DSH 配置的任意模型 | **无限制**，全存本机 |
| **[2. 网页版（`dota2.ai`）](https://dota2.ai/?lang=zh)** | 浏览器即开即用、分享战报海报 | 粘贴比赛 ID、链接或好友码 | 无需（可选浏览器本地 BYOK：DeepSeek / OpenRouter / 硅基流动 / 智谱 / Kimi / 通义千问） | 站点免费 DeepSeek 每日 2 次；自有 Key **不限次** |
| **[3. MCP 服务（`dota2.ai/mcp`）](#3-mcp-服务claude-codeclaude-desktopcodexgemini-clicursorvs-code)** | 在 AI 助手、IDE 与 Grok Bot 中直接调用 | 1 行命令或一键安装 | 无需 | 同站点每日额度 |
| **[4. CLI（`packages/cli`）与 HTTP API](#4-clipackagescli与-http-api)** | 脚本自动化与 `<5ms` 离线刀塔百科 | Clone 仓库 + `npm ci` | 无需 | 按调用方限流 |

### 1. 网页版（`https://dota2.ai`）

打开 **[https://dota2.ai/?lang=zh](https://dota2.ai/?lang=zh)**，粘贴比赛 ID、OpenDota / Dotabuff / STRATZ 链接或 Steam 好友码，选择英雄即可生成录像复盘、浏览 3 栏战术工作台、追问教练并保存 `1200×900` 暗黑战报 PNG。

### 2. DeepSeek Harness 桌面端（`@qianhaoq/dsh-dota2ai`）

在 **[DeepSeek Harness](https://www.deepseek.com/harness/)** 桌面客户端里使用自己的 DeepSeek Key 运行完整内嵌 `dota2.ai` 界面与 **11 个本地会话工具**——**免敲命令行、不排队不限次，所有录像与复盘保存在本机 `$DSH_HOME/dota2ai`**：

1. **下载并打开 [DeepSeek Harness](https://www.deepseek.com/harness/)**（macOS / Windows），登录或填入你的 **DeepSeek API Key**。
2. **在聊天框发送下面这句话**（自动从 npm / 国内 npmmirror 安装 `@qianhaoq/dsh-dota2ai`）：
   ```text
   帮我安装 dota2.ai 的 Dota 2 复盘插件 @qianhaoq/dsh-dota2ai 到当前桌面端 profile，装好后告诉我怎么在左侧栏打开 dota2.ai。
   ```
3. **点击左侧栏 `dota2.ai`** 打开完整复盘界面，或在聊天中直接说：*「复盘我的 Dota 2 比赛 9100904020，我玩的是兽王。」*聊天工具卡支持四语机制知识库预览（含版本与冲突校正徽章）、玩家跨场复盘判词与场次（直达 `#player-coach`），以及 `/patch` 与 `/r/:matchId` 站内跳转。

<details>
<summary><b>Linux / 命令行安装（<code>dsh web</code>）与 11 个本地 DSH 工具</b></summary>

需要 **Node 24.9+** 与 DSH `0.2.x`：

```sh
npm install -g pnpm @deepseek-ai/dsh@0.2.2-rc.5
dsh plugin --profile web add @qianhaoq/dsh-dota2ai
DEEPSEEK_API_KEY=sk-... dsh web
```

共享本机 `$DSH_HOME/dota2ai` 缓存，内置 12 个工具（详见 [`packages/dsh`](packages/dsh/README.md)）：`dota2ai_replay_review`、`dota2ai_recent_matches`、`dota2ai_match_scoreboard`、`dota2ai_replay_ask`、`dota2ai_hero_matchup`、`dota2ai_wiki_lookup`、`dota2ai_mechanics_lookup`、`dota2ai_player_history`、`dota2ai_player_trends`、`dota2ai_player_coach`（近 30 场标准 PvP 玩家维度跨场复盘与连败诊断）、`dota2ai_patch_advisor`、`dota2ai_pve_coach`（迷乱奇境 N5 0→1 PvE 教练与实时 `.dem` 录像复盘）。内嵌 DSH 界面与网页端对齐实时 SSE 流式体验，覆盖录像追问、开黑复盘局（`/api/agent/:id/team-audit/stream`）、玩家维度教练（`/api/agent/players/:id/coach` 实时工具排查步骤）、版本顾问（`/api/patch/chat` 增量流与多轮 `turn_manifest`）以及迷乱奇境 PvE 教练（`/api/pve/chat`）。

**Dota 2 英雄数字人教练选项（`coach`）**：单局追问（`/api/agent/:matchId/chat`）、迷乱奇境 PvE 对话（`/api/pve/chat`）、玩家跨场教练（`/api/agent/players/:id/coach`）、MCP `replay_ask`、内嵌 DSH RPC 以及原生 DSH 工具（`dota2ai_replay_ask`、`dota2ai_player_coach`、`dota2ai_pve_coach`）均支持可选 `coach` 参数，可选 6 位招牌英雄导师（`axe`、`invoker`、`crystal_maiden`、`legion_commander`、`oracle`、`gyrocopter`）或 `played_hero`（自动切换为本局所玩英雄亲自复盘，覆盖全部 128 位英雄）。留空或传入无效值时会安全回退为默认中性教练提示词，且始终保留严格事实核验门禁（`verifyText` / `verifyMidwayReply` / `verifyPlayerDiagnosis`）。导师偏好与锁定的「下局军令」严格保存在本机（`dota2ai.heroCoach.v1`），并在首页导师大厅、个人工作台与跨场教练面板自动联动提醒。

**失败分流与诊断日志**：复盘界面将可重试的模型/网络瞬时故障（保留 **重试** 按钮）与不可通过重试解决的内部错误（`internal_error`，隐藏 **重试** 按钮，避免反复重试）区分呈现；在 DeepSeek Harness 中，内部错误会把脱敏后的本地诊断（自动剥离密钥与用户家目录）以及仅含数字的每次模型调用耗时写入 DSH 宿主日志，并引导查看日志或更新 `@qianhaoq/dsh-dota2ai` 插件。`dota2ai_player_coach` 工具超时上限为 **240 秒** 以兼容多轮跨场录像下钻与慢思考模型，`dota2ai_replay_review` 支持立即响应取消信号。

</details>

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

Grok Bot 专用渠道：部署时配置 `GROK_CHANNEL_SECRET`（通过请求头 `X-Dota2ai-Channel-Secret` 或 `Authorization: Bearer <secret>` 鉴权，不走 URL 参数以免落盘日志）及 `GROK_CHANNEL_REVIEW_DAILY_MAX` / `GROK_CHANNEL_CHAT_DAILY_MAX` 后，经 `/mcp` 进入的 Grok Bot 请求改用专用渠道每日配额，不再受单出口 IP 每日 2 次限制（全站每小时/每日与模型并发上限仍生效），并在 `/stats` 独立归入 `grok` 渠道统计。

### 4. CLI（`packages/cli`）与 HTTP API

CLI 目前直接从仓库运行（尚未发布 npm），所有命令均支持 `--lang en|zh|ru|es` 与 `--json`，并内置 **`<5 ms` 离线中英文刀塔百科**：

```bash
git clone https://github.com/qianhaoq/dota2.ai.git && cd dota2.ai && npm ci

node packages/cli/bin/dota2ai.js recent <好友码或主页链接> --lang zh
node packages/cli/bin/dota2ai.js scoreboard 9091400302 --hero tidehunter --lang zh
node packages/cli/bin/dota2ai.js ask 9091400302 --hero tidehunter "25:00 那波团为什么输了？" --lang zh [--history <json>] [--json]
node packages/cli/bin/dota2ai.js matchup tidehunter ursa --rank legend --lang zh
node packages/cli/bin/dota2ai.js prepare 9091400302 --dem /path/to/9091400302.dem
node packages/cli/bin/dota2ai.js wiki interact axe,bristleback --topics bkb,break --lang zh --json
node packages/cli/bin/dota2ai.js trace
```

更多子命令（`recent`、`scoreboard`、`ask`、`matchup`、`prepare`、`wiki`、`trace`）见 [`packages/cli`](packages/cli/README.md)，公开 HTTP JSON 接口见 [`https://dota2.ai/llms.txt`](https://dota2.ai/llms.txt)。

串行验收时可用 `POST /api/agent/:matchId/review/guarded`，参数与配额沿用普通复盘。每次新开任务前先向模型服务商查询余额，确认高于保留额度且有余量。无法确认就停止本次评测。读取已有复盘不调用模型。

---

## 自托管与本地开发

需要 **Node 20.10+**。

```bash
npm ci
cp .env.example .env                     # 需在 shell 中导出环境变量；server.js 本身不读取 .env
npm run start:dev                        # Vite (:5173) + Express (:8080)
npm test                                 # 运行全量 Vitest 测试
npm run build                            # 构建生产产物
```

```text
lib/agent/                        复盘 Agent：循环、23 个查询工具、verifyReview、证据卡、开黑复盘局、追问
lib/data/                         按版本对齐的 7.40–7.42a 常量、机制知识库 KB、离线刀塔百科
lib/upstream/                     多上游客户端（OpenDota、STRATZ、Steam Web API、Steam GC、odota/parser）
packages/review-engine/src/trace  纯函数列式录像轨迹构建与查询原语
src/agent/、src/coach/、src/studio/、src/patch/、src/developers/、src/community/、src/stats/、src/user/  黑曜石锻炉 MatchStudio、0 秒 Copilot、TacticalStage、/patch /developers /community /stats 独立路由、暗黑战报 PNG、本地优先多账号存储
packages/dsh/、packages/mcp/      DeepSeek Harness 原生插件与 Streamable HTTP / stdio MCP 服务
packages/cli/                     在线/离线 CLI、离线百科查询与轨迹工具
server.js                         Express 主服务
```

提交 PR 前验证门禁：

```bash
npx tsc --noEmit && npx tsc -p packages/review-engine/tsconfig.json --noEmit && node --check server.js && node scripts/kb-compile.mjs --check && npm run build && npm test
```

进阶架构文档：[`docs/AGENT_PIPELINE.md`](docs/AGENT_PIPELINE.md)、[`docs/GAME_UNDERSTANDING.md`](docs/GAME_UNDERSTANDING.md)、[`CONTRIBUTING.md`](CONTRIBUTING.md)、[`AGENTS.md`](AGENTS.md)。

---

## 致谢

衷心感谢支撑 **dota2.ai** 的 Dota 2 开放数据与开源生态：

- **[OpenDota](https://www.opendota.com/)**（`odota/dotaconstants`、`odota/parser`）— 公开比赛元数据、录像地址发现、游戏常量与职业出装统计。
- **[STRATZ](https://stratz.com/)** — 分段位英雄对位、分位置成装时间与版本前后胜率变动。
- **[DOTA2 刀塔百科（`wiki.dota2.com.cn`）](https://wiki.dota2.com.cn/)** — 权威中文 Dota 2 技能、物品与交互机制资料来源。
- **[Valve Corporation](https://www.dota2.com/) & [完美世界](https://www.dota2.com.cn/)** — 官方多语更新日志、`.dem` 录像服务器与 Steam CDN 资源。
- **[Dotabuff 开源项目](https://github.com/dotabuff)**（`manta`、`d2vpkr`）与 **[SteamDatabase](https://steamdb.info/)** — Source 2 `.dem` 解析与逐版本脚本快照。

---

## 开源、反馈与联系

- **GitHub 开源仓库**：[https://github.com/qianhaoq/dota2.ai](https://github.com/qianhaoq/dota2.ai)
- **问题反馈与功能建议**：[https://github.com/qianhaoq/dota2.ai/issues](https://github.com/qianhaoq/dota2.ai/issues)
- **X（更新动态与私信）**：[https://x.com/kilocean](https://x.com/kilocean)
- **联系邮箱**：[qianhao1229@gmail.com](mailto:qianhao1229@gmail.com)
- **开源许可**：[Apache-2.0](LICENSE) — 可自由使用、修改、自部署和二次开发（含商用），保留许可文本与 [NOTICE](NOTICE) 即可。Valve 的游戏素材以及 `NOTICE` 列出的其他第三方数据不在许可范围内。

<sub>粉丝项目，与 Valve Corporation 及完美世界无关，也未获其认可。Dota、Dota 2 和 Steam 是 Valve Corporation 的商标。</sub>
