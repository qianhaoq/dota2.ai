<div align="center">

<a href="https://dota2.ai/r/9100904020?lang=zh&hero=beastmaster">
  <img src="docs/assets/hero-banner.zh.svg" alt="dota2.ai — 逐秒拆解你的 .dem 录像，说的每一句都拿得出记录。" width="100%">
</a>

<br>

[![CI](https://github.com/qianhaoq/dota2.ai/actions/workflows/ci.yml/badge.svg)](https://github.com/qianhaoq/dota2.ai/actions/workflows/ci.yml)
[![Dota 2 7.42 版本](https://img.shields.io/badge/Dota%202-7.42-c23c2a.svg)](https://www.dota2.com/patches/7.42)
[![DeepSeek Harness 插件](https://img.shields.io/npm/v/%40qianhaoq%2Fdsh-dota2ai?label=DeepSeek%20Harness%20%E6%8F%92%E4%BB%B6&color=4d6bfe)](https://www.npmjs.com/package/@qianhaoq/dsh-dota2ai)
[![许可: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF-PolyForm%20Noncommercial-d6b46a.svg)](LICENSE)

[**真实对局 Demo（`#9100904020`）**](#一场真实对局-demo看清-dota2ai-能做什么) · [**工作原理**](#工作原理) · [**DeepSeek Harness（推荐）**](#推荐deepseek-harness-桌面端) · [**MCP 与 CLI**](#全端接入同一套引擎) · [**本地运行**](#本地运行与贡献) · [**English**](README.md)

</div>

---

大多数 Dota 2 工具只停留在终局 KDA。**dota2.ai 会真正下载并解析你的 `.dem` 对局录像**，通过 **23 个渐进式查询工具** 逐一排查你的阵亡、团战、技能释放、出装时机与地图目标，并在**展示给玩家前用纯代码核对每一个时间点、数字与记录引用**。

---

## 一场真实对局 Demo：看清 dota2.ai 能做什么

以下全部内容均直接取自仓库内的一场真实录像 —— **[Match `#9100904020`（兽王 · 7.42 版本 · 42:31）](https://dota2.ai/r/9100904020?lang=zh&hero=beastmaster)** —— 所有时间戳、伤害、距离与冷却均由该局 `.dem` 轨迹实时算出，无任何编造数字。

### 1. 传统 KDA 战绩站看不出的表象

只看面板数据，这把兽王似乎毫无问题：**16/16 波团战全勤**、25:00 一度领先 **+3,565 经济**、27:27 还打出一记教科书级隔着黑皇杖的原始咆哮（硬控幻影刺客 **3.4 秒** → **27:38** 击杀）、33:23 团战零死打出 **1 换 3**。但夜魇还是在 **42:31** 输掉了比赛——只看 KDA，没人知道问题出在哪。

### 2. 录像工具实际查到的真相

教练不靠猜，而是直接查询解析后的录像轨迹。下面是 `immunity_windows` 在本局转折团（`30:26–30:48`）返回的原始记录：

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

一条原始记录直接锁定胜负拐点：
- **`30:34`**：幻影刺客在距你仅 **914 码** 的位置开启 **7 秒黑皇杖**，在这波团战轰出 **8,524 点英雄伤害**——而我方唯一无视技能免疫的大招正处于 **66 秒冷却**，因为 **9.1 秒前（`30:25`）** 刚交给了瘟疫法师。
- **`36:05`**（`death:beastmaster:9`）：你满血 **2,915 HP** 握着就绪的原始咆哮被连控致死（整局共 3 次握着咆哮阵亡；10 次大招仅有 **4 次** 给了幻影刺客）。
- **`19:00–29:00`**（`window:beastmaster:2`）：团队手握最高 **+3,565** 的经济领先，但 6 波少死人的团战仅有 **1 波**（`22:57`）在 120 秒内转化为拆塔，且整局未补出闪烁匕首或黑皇杖。

### 3. 最终呈现到你眼前的界面

<a href="https://dota2.ai/r/9100904020?lang=zh&hero=beastmaster">
  <img src="docs/assets/review-verdict.zh.png" alt="dota2.ai 比赛 9100904020 兽王真实复盘：核心结论、下局改法、可点开录像时刻与录像驱动的教练追问栏" width="100%">
</a>

<table>
  <tr>
    <td width="46%" valign="top">
      <a href="https://dota2.ai/r/9100904020?lang=zh&hero=beastmaster">
        <img src="docs/assets/review-replay.zh.png" alt="27:27 时刻的 10 英雄 2D 小地图回放：逐秒轨迹、技能施法日志与时间轴" width="100%">
      </a>
      <p align="center"><sub><b>10 英雄 2D 时刻回放</b> —— 逐秒走位轨迹、技能施法流、播放倍速与一键跳转 Dota 2 客户端（<code>dota_spectator_go_to_time</code>）。</sub></p>
    </td>
    <td width="54%" valign="top">
      <a href="https://dota2.ai/r/9100904020?lang=zh&hero=beastmaster">
        <img src="docs/assets/review-finding.zh.png" alt="由录像轨迹直接重算的证据卡：7.42 职业兽王出装对比与下局改法" width="100%">
      </a>
      <p align="center"><sub><b>代码直算的录像证据卡</b> —— 每张证据卡直接从轨迹重算（永不轻信模型口述），附严格对齐 7.42 版本的职业参照与具体改法。</sub></p>
    </td>
  </tr>
</table>

### 4. 把单局复盘变成跨场进步闭环 —— 我的复盘工作台

把结论一键置顶为 **下局练习课题（Focus Card）**（*「对方核心带黑皇杖且露头 → 原始咆哮只留给她」*）。绑定最多 **5 个 Steam 账号**（单排大号 + 开黑小号）后，首页 `/` 直接切换为你的个人工作台：最新未复盘对局、一键 **「用最新一局检验课题」**、近期习惯快照与跨场练习成长日志。

<img src="docs/assets/cockpit.zh.png" alt="我的复盘工作台：多账号快速切换、最新对局复盘入口、置顶练习课题与下局检验联动、近期习惯快照、跨场练习成长日志与最近对局筛选" width="100%">

> [!TIP]
> **10 秒在本地跑起同一份 Demo —— 零 API Key、零外网请求：**
> ```bash
> git clone https://github.com/qianhaoq/dota2.ai.git && cd dota2.ai
> npm ci && npm run build && npm run preview:mock
> # 浏览器打开 http://localhost:4180/r/9100904020?lang=zh&hero=beastmaster
> ```
> 也可直接访问线上真实样本：**[dota2.ai/r/9100904020?lang=zh&hero=beastmaster](https://dota2.ai/r/9100904020?lang=zh&hero=beastmaster)**。

---

## 工作原理

<img src="docs/assets/architecture.zh.svg" alt="dota2.ai 架构图：Valve/完美世界 .dem 录像提取为 ~250 KB 轨迹，由 23 个渐进式录像查询工具排查，经 verifyReview 纯代码门禁校验后呈现为录像直算证据卡与跨场练习闭环" width="100%">

### 保证复盘可信的 4 条工程铁律

| 铁律 | 代码层面如何落地 |
| --- | --- |
| **工具给事实，模型做判断** | 不靠写死规则裁定「谁的锅」或「主因」。Agent 开局预注入事实简报 `match_brief`，通过 **23 个查询工具** 自主排查（并行批次，最多 28 步 / 60 次调用），每个工具默认返回紧凑决策简表（`<= 24 KB`，由 `agentToolBudget.test.ts` 在 CI 门禁），需要时再通过 `replay_query` 展开明细。 |
| **无依据的结论绝不放行** | `verifyReview`（`lib/agent/review/verify.js`）逐条校验每个时间点、数字、出装占比与 `ref` 是否出自当次工具返回。未通过校验的结论最多获得 **1 轮原位修复**，仍无依据直接 **剔除**；同时拦截 DeepSeek DSML 原始工具标记，杜绝泄露给读者。 |
| **未知绝不等于 `false`** | 缺失或无法确定的字段保持 `null` 并写入 `gaps`，绝不伪装成 `0`、`false` 或「没有」。所有技能数值、物品价格与冷却严格匹配该局实际游玩版本。 |
| **证据卡由代码从录像重算** | 页面中点开的每一张证据卡与 2D 小地图回放均由 `lib/agent/evidence.js` 直接从轨迹重建，不信任模型转述；涉及战争迷雾/视野的臆测句（`sightClaims`）一律自动驳回。 |

<details>
<summary><b>展开查看全部 23 个查询工具</b></summary>

| 分组 | 工具 |
| --- | --- |
| 全场与宏观节奏 | `match_overview`、`key_moments`、`decision_points`、`economy_and_tempo`、`siege_report`、`roshan_report`、`macro_report` |
| 团战、阵亡与视野 | `fight_report`、`fight_timeline`、`game_state`、`death_context`、`save_report`、`ward_report` |
| 技能与出装 | `ability_audit`、`skill_build`、`immunity_windows`、`item_analysis`、`power_spikes` |
| 阵容与对线 | `draft_and_timing`、`lane_report` |
| 原始记录明细展开 | `replay_query` |
| 版本资料与参照数据 | `reference_lookup` |
| 联网查询（仅阅读，不作引用） | `web_search` |

</details>

### 诚实边界（它看不到什么）

- **视野 / 战争迷雾**：能读到眼插在哪里，但读不到「当时谁能看到谁」。教练只陈述距离，绝不编造视野。
- **兵线精确位置**：能读到补刀和金钱来源，但暂缺实时小兵兵线位置（由 `#360` 跟踪）。
- **过期录像**：Valve 录像通常保留约两周，更早的对局 `.dem` 已无法下载解析。
- **策略主观优先级**：代码校验事实真假，不替代战术取舍；若某条事实正确但没抓住真正关键点，欢迎在 [#164](https://github.com/qianhaoq/dota2.ai/issues/164) 投喂比赛。

---

## 全端接入（同一套引擎）

同一套纯函数复盘引擎覆盖 4 种使用方式，界面原生支持 **中文、English、Русский** 三语：

| 使用方式 | 适用场景 | 准备步骤 | API Key | 额度限制 |
| --- | --- | --- | --- | --- |
| **[DeepSeek Harness 桌面端](#推荐deepseek-harness-桌面端)** *（推荐）* | 长期复盘 & 完整原生界面 | 下客户端 + 聊一句装插件 | 你自己的 Key | **无限制**，数据全存本机 |
| **[网页版（`dota2.ai`）](https://dota2.ai/?lang=zh)** | 浏览器快速试用 & 分享队友 | 贴比赛 ID 或好友码 | 无需 | 共享站点每日免费额度 |
| **[MCP 服务](#mcpclaude-codecodexgemini-clicursorvs-code)** | 在 AI 编程/对话助手里直调 | 1 行命令或一键安装 | 无需 | 同网页托管每日额度 |
| **[CLI 与 HTTP API](#cli-与-http-api)** | 脚本自动化 & 自建 Agent | 本地运行 / `curl` | 无需 | 按调用方限流 |

> **一次录像复盘要多久？** 常规约 **2 分钟**（录像下载解析约 45–60 秒，Agent 排查并生成复盘约 60–90 秒）。遇到录像服务器较慢（主区域 7 分钟超时自动切换跨区/国服完美源，总解析上限 14 分钟）或 60 分钟以上长局进入扩展排查预算时，可能多花几分钟。

### 推荐：DeepSeek Harness 桌面端

在 **[DeepSeek Harness](https://www.deepseek.com/harness/)** 桌面客户端（macOS / Windows）里用自己的 DeepSeek API Key 运行完整版 `dota2.ai` —— **免敲命令行、免装 Node.js、不排队不限次，所有录像轨迹与复盘记录仅保存在你自己的电脑上**。

1. **下载并打开 [DeepSeek Harness](https://www.deepseek.com/harness/)**，登录或填入你的 **DeepSeek API Key**。
2. **在聊天框粘贴下面这句话并发送**（自动从 npm / 国内 npmmirror 镜像安装 `@qianhaoq/dsh-dota2ai`）：
   ```text
   帮我安装 dota2.ai 的 Dota 2 复盘插件 @qianhaoq/dsh-dota2ai 到当前桌面端 profile，装好后告诉我怎么在左侧栏打开 dota2.ai。
   ```
3. **点击左侧栏 `dota2.ai`** 打开完整复盘页与个人工作台，或在任意聊天框直接说：*「复盘我的 Dota 2 比赛 9100904020，我玩的是兽王。」*

<details>
<summary><b>Linux / 命令行安装（<code>dsh web</code>）与 5 个本地会话工具</b></summary>

需要 Node 24.9+ 与 DSH `0.2.x`（`>= 0.2.1-rc.3`）：

```sh
npm install -g pnpm @deepseek-ai/dsh@0.2.2-rc.5
dsh plugin --profile web add @qianhaoq/dsh-dota2ai
DEEPSEEK_API_KEY=sk-... dsh web
```

共享本地 `$DSH_HOME/dota2ai` 缓存，内置 5 个会话工具（详见 [`packages/dsh`](packages/dsh/README.md)）：

| 工具 | 做什么 |
| --- | --- |
| `dota2ai_replay_review` | 用你的 DSH 模型深度看录像写复盘并经代码核验（`parsing` / `reviewing` 时自动轮询） |
| `dota2ai_recent_matches` | 通过 Steam 好友代码、SteamID64 或主页链接查最近公开比赛 |
| `dota2ai_match_scoreboard` | 10 人客观记分板、出装、经济曲线与 `data_gaps` |
| `dota2ai_replay_ask` | 基于已解析录像轨迹回答赛后追问 |
| `dota2ai_hero_matchup` | 职业局与分段位英雄克制与出装参考 |

</details>

### MCP（Claude Code、Codex、Gemini CLI、Cursor、VS Code）

| 客户端 | 一键接入命令 |
| --- | --- |
| **Claude Code** | `claude mcp add --transport http dota2ai https://dota2.ai/mcp` |
| **Codex** | `codex mcp add dota2ai --url https://dota2.ai/mcp` |
| **Gemini CLI** | `gemini mcp add --transport http dota2ai https://dota2.ai/mcp` |
| **VS Code** | `code --add-mcp '{"name":"dota2ai","type":"http","url":"https://dota2.ai/mcp"}'` |
| **Cursor** | [一键安装到 Cursor](https://cursor.com/en/install-mcp?name=dota2ai&config=eyJ1cmwiOiJodHRwczovL2RvdGEyLmFpL21jcCJ9) |
| **通用 Streamable HTTP** | `https://dota2.ai/mcp`（说明见 [`packages/mcp`](packages/mcp/README.md)） |

不支持 MCP？直接把 [`https://dota2.ai/llms.txt`](https://dota2.ai/llms.txt) 交给任意可联网的 Agent 即可调用。

### CLI 与 HTTP API

```bash
node packages/cli/bin/dota2ai.js recent <好友代码或主页链接>
node packages/cli/bin/dota2ai.js scoreboard 9091400302 --hero tidehunter
node packages/cli/bin/dota2ai.js matchup tidehunter ursa --rank legend
```

所有 CLI 命令均支持 `--lang en|zh` 与 `--json`（详见 [`packages/cli`](packages/cli/README.md)）。HTTP 接口（`GET /api/agent/<match>`、`GET /api/agent/<match>/scoreboard`、`GET /api/agent/players/<accountId>/profile`）详见 [`llms.txt`](https://dota2.ai/llms.txt)。

---

## 本地运行与贡献

需要 **Node 20.10+**。

```bash
npm ci
npm run build && npm run preview:mock    # 零密钥本地离线预览：http://localhost:4180

cp .env.example .env                     # 需在 shell 中导出环境变量；server.js 自身不加载 .env
npm run start:dev                        # Vite (:5173) + Express (:8080)
```

```text
lib/agent/                        复盘 Agent：循环、23 个工具、verifyReview、证据卡、记分板、追问
packages/review-engine/src/trace  纯函数列式录像轨迹构建与查询原语
lib/data/reference/               按版本对齐的 7.42 技能、物品、对位与职业出装快照
src/agent/、src/coach/、src/user/ 复盘页、我的复盘工作台、多账号本地存储
packages/dsh/、packages/mcp/      DeepSeek Harness 原生插件与 Streamable HTTP MCP 服务
packages/cli/                     在线/离线 CLI 与轨迹查询工具
server.js                         Express 主服务
```

提交 PR 前请跑通：`npx tsc --noEmit && node --check server.js && npm run build && npm test`。进阶文档见 [`docs/AGENT_PIPELINE.md`](docs/AGENT_PIPELINE.md)、[`docs/GAME_UNDERSTANDING.md`](docs/GAME_UNDERSTANDING.md)、[`CONTRIBUTING.md`](CONTRIBUTING.md) 与 [`AGENTS.md`](AGENTS.md)。

<details>
<summary><b>环境变量速查</b></summary>

| 环境变量 | 用途 |
| --- | --- |
| `DEEPSEEK_API_KEY` | 复盘 Agent 与赛后教练追问 |
| `STEAM_WEB_API_KEY` | Steam 玩家档案兜底（`GetPlayerSummaries`）与自定义 Vanity URL 解析 |
| `DOTA_EXTRACT_BIN`、`AGENT_TRACE_DIR`、`AGENT_REVIEW_DIR` | 本机 `.dem` 录像解析与磁盘缓存 |
| `AGENT_BUCKET`、`TRACE_WORKER_URL`、`TRACE_WORKER_FALLBACK_URL`、`TRACE_WORKER_PREFER_FALLBACK_CN` | 独立解析服务、跨区/国服完美源回退与 GCS 存储 |
| `OPENDOTA_API_KEY`、`STRATZ_API_TOKEN` | 更高接口额度与备用对局/分段数据源 |

</details>

<details>
<summary><b>分层离线评测、反馈飞轮与校准脚本</b></summary>

| 层次 / 用途 | 命令 |
| --- | --- |
| **零成本轨迹事实核对**（不调模型） | `node scripts/eval-facts.mjs --traces <目录> [--rubrics evals/reviews] [--lang zh]` |
| **低成本出装定向探测** | `node scripts/probe-chat.mjs <traces 目录> --lang zh --players <match>.<hero>,… --kinds answer_to_top_killer --repeat 10` |
| **整局复盘评测与共享基线** | `node scripts/eval-run.mjs --traces <目录> --out <目录> [--games <match>.<hero>,…] [--runs N] [--concurrency 4]` · `scripts/eval-baseline.mjs pull\|push` |
| **离线 Rubric 评分与可选语义裁判** | `node scripts/eval-review.mjs <reviews 目录> [--rubrics evals/reviews] [--baseline base.json] [--judge --budget 2 --floor 50]` |
| **读者反馈审计与 Rubric 飞轮** | `node scripts/feedback-report.mjs <feedback 目录> [--markdown]` · `node scripts/feedback-to-rubric.mjs <feedback 目录> [--out evals/reviews]` |
| **高分段/职业参照语料采集**（零模型调用） | `node scripts/corpus-collect.mjs --out <目录> [--source mixed\|pro\|public] [--max 30] [--days 14] [--min-rank 60] [--patch <版本>] [--reserve 400] [--extract <路径>] [--gcs gs://...] [--dry-run] [--json]` |
| **同英雄位置基准与 1–5 号位校准** | `node scripts/corpus-benchmarks.mjs <traces 目录> [--matches <目录>] [--out <文件>] [--out-dir <目录>] [--manifest <文件>] [--min-sample 30] [--bracket all\|under_40\|from_40_to_59\|from_60] [--patch <版本>] [--coverage] [--json]` · `node scripts/calibrate.mjs --by-bracket` · `node scripts/calibrate-role.mjs <traces> <matches>` |
| **胜率模型训练与经验等级审计** | `node scripts/wp-train.mjs --data <目录> [--schema v1\|v2 --baseline-brier <n>]` · `node scripts/wp-audit-levels.mjs <traces> <matches>` |

</details>

---

## 许可

[PolyForm Noncommercial 1.0.0](LICENSE) —— 个人复盘、学习、研究及你自己的非商业工具与 Agent 均可免费使用（转发副本时请保留许可证及其中 `Required Notice` 一行）。付费托管、订阅、广告、API 转售，或用于付费陪练、代练、博彩、商业数据分析产品，需另行取得商业授权——请通过 GitHub 联系作者。

<sub>粉丝项目，与 Valve Corporation 无关，也未获其认可。Dota、Dota 2 和 Steam 是 Valve Corporation 的商标。比赛数据来自 OpenDota、STRATZ 的公开接口和 Valve 录像；分段位统计来自 [STRATZ](https://stratz.com)。</sub>
