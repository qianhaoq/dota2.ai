# 质量与评测体系指南 | Quality & Evaluation Guide

本文档说明本仓库的合入门禁、Tier-0 / Tier-1 分层评测体系、全表面确定性验证与线上反馈飞轮闭环。

> 合并策略与分支保护细则以 [`docs/MERGE_GATES.md`](MERGE_GATES.md) 为准。

---

## 1. 合并门禁 | Merge Gates

| 检查 | 类型 | 合并要求 | 说明 |
|------|------|---------|------|
| **`ci / Build & Test`** | CI (Tier-0) | ✅ 必需 | Python 身份测试、双 `tsc`、语法、`kb-compile`、全量 `eval-facts`、CLI 打包校验、Vite 构建、`npm test` |
| **`ci / Secret Scan`** | CI | ✅ 必需 | Gitleaks 密钥扫描 |
| **`e2e`** | E2E | ✅ 必需 | Playwright 视觉基准 + axe 无障碍检查（`.github/workflows/e2e.yml`） |
| **`codex / Codex Review Gate`** | AI Gate | ✅ 必需 | 阻断未解决的 Codex **P0/P1**（及未标注严重度线程）；纯 P2 不阻断（可留 open 或回复 `P2: defer — <reason>` 后 Resolve） |
| **`External PR Guard`** | Auto-merge Gate | ✅ Auto-merge 必需 | 非仓库所有者或 fork PR 自动打 `no-auto-merge` 并 fail-closed |
| **Custom LLM Review** | AI | ⏭️ 可选 | 可选附加审查；不阻塞合并 |

- **GitHub Copilot 已退出合入门槛**：仓库变量 `DISABLE_COPILOT_REVIEW=true`，`require_copilot: false`，不再要求或自动邀请 Copilot review。独立审查由 Codex / Claude / 人类承担。
- **不要求人类 approve 才能自动合入**：上述必选检查全绿且无未解决 P0/P1 / 非 Codex 线程后，`.github/workflows/auto-merge.yml` 按 head SHA 自动 squash 进 `main`。

---

## 2. Tier-0 离线零成本门禁 | Tier-0 Deterministic CI ($0 LLM Cost)

每次 PR 推送都会在 `.github/workflows/ci.yml` 中自动执行完整 Tier-0 检查（零大模型 API 费用）：

```bash
python3 -m unittest discover -s tests/identity -v
npx tsc --noEmit
npx tsc -p packages/review-engine/tsconfig.json --noEmit
node --check server.js
node scripts/kb-compile.mjs --check
node scripts/eval-facts.mjs --traces packages/review-engine/test/fixtures
node packages/cli/scripts/verify-packed.js
npm run build
npm test
```

Tier-0 测试覆盖的关键不变量：

1. **三层解耦版本与双层 Pin 校验（`src/utils/agentPromptPin.test.ts`）**：
   - Layer 1 锁定 `deepReviewSystem`、`submit_review`（含 structured slots schema & addendum）、`playerHistoryPromptNote()`、`chatSystem`、`advisorSystem`、`teamAudit` prompt 与所有工具定义；改动需提升对应版本并更新 pin。
   - Layer 2 锁定外部面（MCP / DSH）工具文档；`src/utils/readmeFacts.test.ts` 校验四语 README 的工具表、工具数与 CLI `--lang`。
2. **复盘事实覆盖检查（`scripts/eval-facts.mjs`）**
   - `evals/reviews/*.json` 目前有 15 份已批准量表和 1 份草稿，覆盖 14 场不同比赛，共 201 条 `facts_exposed` 断言。同一场比赛的不同英雄分别检查。Vitest 用中、英、俄、西四种语言复算，单次统计仍按 14 场计。这里衡量工具能否提供事实，草稿不会因此变为已批准量表。
   - 输入为 `packages/review-engine/test/fixtures/trace-<match_id>.json.gz`。沿用原有的 9100904020，其余 13 份来自 2027-01-01 的公开 `GET https://dota2.ai/api/agent/<match_id>/trace`，按 gzip 原始字节入库。只含已处理的比赛轨迹与解析元数据，没有个人资料或聊天记录。CI 不需要联网取录像、云存储凭据或模型密钥。
   - 新增量表时一起提交对应轨迹。缺失、损坏、错局、英雄不在该局、空断言或工具调用异常都会让检查失败。只测指定比赛可用 `--rubrics <量表子目录>`，脚本仍会逐份检查该目录。退出码 1 表示事实不符合预期，2 表示命令参数无效，3 表示无法完成覆盖。
3. **知识库编译与冲突检查（`scripts/kb-compile.mjs --check`）**：
   - 验证声明式规则源 `lib/data/kb/rules-source.json` 与编译产物一致，并检查 KB/Wiki 规则冲突。
4. **Verifier 变异测试套件（`src/utils/phaseA1EvalAndMutation.test.ts`）**：
   - 对时间篡改、数字篡改、未引用 ref、视野/战争迷雾编造、外链 URL、机械量化配额（quota）、`finding.fix` 数值越界与双语泄露做定向变异攻击，确保 `verifyReview` / `verifyText` 100% 拦截。
5. **全表面确定性离线评测（`src/utils/phaseC4FullSurfaceEval.test.ts`）**：
   - 零外部网络、零 LLM 费用端到端覆盖全部 7 个产品面：`patch/advisor`、`teamAudit`（开黑复盘）、`translateReview`（跨语保真）、OpenDota 降级模式（`opendota_parsed_only`）、多轮 Chat HMAC 确定性回放验证、`ru` 俄语输出校验，以及 `playerTrends` + 本地 `player_history` 跨局上下文三道隔离墙。
6. **DSH 插件与打包一致性（`src/utils/dshReleaseMeta.test.ts`、`packages/dsh/test/plugin.test.js`）**：
   - 保护 `@qianhaoq/dsh-dota2ai` 的延迟加载体积、工具注册与自动发布链路（`.github/workflows/dsh-release.yml`）。

---

## 3. Tier-1 付费模型回归门禁 | Tier-1 LLM Regression Gate

`.github/workflows/eval-tier1.yml` 负责真实模型质量回归评测，严守**账户隔离与预算封顶**：

- **触发方式**：
  - 同仓 PR 打上 `run-eval` 标签（fork PR 永不接触 secrets）；
  - 手动 `workflow_dispatch`（可配置 `provider`、`games`、`runs`、`budget <= 5`、`lang`、`with_judge`、`run_probes`、`baseline_path`）；
  - 每周一 04:00 UTC 定时巡检。缺少独立评测密钥时会跳过评测，在 Actions 注解和运行摘要中显示原因。此时绿色状态只表示凭证检查正常结束，未生成评测报告。手动运行及带 `run-eval` 标签的同仓 PR 缺密钥时仍会失败。
- **凭证隔离与预算硬顶**：
  - 仅使用独立评估密钥 `EVAL_DEEPSEEK_API_KEY`（**绝不使用**线上生产 `DEEPSEEK_API_KEY`）。
  - 无 GCS 凭据时，免费预检仍覆盖全部仓库轨迹，付费回退默认只跑 9100904020 的兽王。使用 GCS 时预检直接读取本次下载的轨迹。
  - 单次总预算硬顶 `<= 5`（按提供商币种计，涵盖 review + judge + probes），且先跑免费 Tier-0 `eval-facts.mjs`，未通过直接中止、一分钱不花。
- **核心脚本与实验开关**：
  - 批量重跑复盘：`node scripts/eval-run.mjs --traces <dir> --out <dir> [--budget 5] [--floor 10] [--compact-repair] [--structured-slots] [--dry-run]`（未显式传 CLI 开关时自动遵循 `AGENT_COMPACT_REPAIR=1` 与 `AGENT_STRUCTURED_SLOTS=1`，并在每条输出的 `provenance` 中落盘记录）。
  - 离线评分与语义 Judge：`node scripts/eval-review.mjs <out-dir> [--baseline before.json] [--judge --judge-max-must-not 0 --judge-min-hit-rate ... --judge-min-clarity ...]`。
  - `eval-run` 从当次校验器的可见记录计算 `verification.claim_support`，只保留四项计数，不增调模型。`eval-review` 的 `claim_local_support_rate` 按最终展示的问题卡逐次统计 claim 里的数字和时间，仅当本卡保留的证据引用能支持该值时计入分子。时间沿用校验器的 ±3 秒容差，位置等简写不计入。总分母为 `claim_numbers + claim_clocks`，不按复盘平均。旧文件缺测时跳过并报告有效篇数 `claim_support_reviews`，无可测数字和时间时比率为空。这项读数只检查数值能否找到，不判定语义，也不阻断合并。
  - Chat / Wiki / KB 探针：`node scripts/probe-chat.mjs --budget <n> --min-pass-rate 0.9`。

---

## 4. 线上反馈飞轮与事实错误复核标记 | Feedback Flywheel & Live Flagging

读者在复盘页对单条发现点击 `right` / `wrong` / `useless` 时，链路形成完整闭环且严格遵守 **ADR-003 零服务端账号 PII 持久化**：

1. **反馈持久化与实时标旗（`POST /api/agent/:matchId/feedback` → `lib/agent/service.js`）**：
   - 每条反馈以 `dota2.ai/finding-feedback@1` 写入 `agent/feedback/`（无 IP、无账号、无浏览器 ID）。
   - 当真实读者（`internal !== true`）提交 `wrong:fact` 时，服务通过无 PII 归约器 `mergeReviewFlag` 原子更新对应已存 review 旁的 `<reviewKey>.flagged.json`（`dota2.ai/review-flag@1`）：同 reader token 幂等去重，改选非 `wrong:fact` 时自动撤销；并在 `service.status()` 就绪响应上暴露只读字段 `factual_error_flagged: true` 与 `factual_error_flags_count`，便于运维与飞轮脚本优先复核或重跑。
2. **统一飞轮脚本（`scripts/feedback-flywheel.mjs`）**：
   - 将下载的反馈目录、可选已存 review 目录以及 `*.flagged.json` 标旗聚合生成 `status: "draft"` rubric 骨架与 Markdown/JSON 分诊报告：
     ```bash
     node scripts/feedback-flywheel.mjs <feedback-dir> \
       [--reviews <reviews-dir>] [--out evals/reviews] \
       [--min-votes 2] [--min-fact-votes 1] [--include-internal] \
       [--report-md triage.md] [--report-json triage.json]
     ```
   - `scripts/feedback-to-rubric.mjs` 保留为兼容薄封装，内部直接委托 `runFeedbackFlywheel`。
   - **安全红线**：无论是否传入 `--overwrite-drafts`，绝不覆盖任何 `status: "approved"` 的已批准 rubric。

3. **线上复盘的现状（`scripts/prod-quality.mjs`，零模型、零联网）**：读者没有点评价的那些复盘，也自己带着读数——每份已存的复盘（`<match>.<hero>.<lang>.p<version>.review.json`）记了首稿有几处没过校验、是哪几类、修复轮之后还剩什么、等了多久、用了多少 token，以及有没有不带建议的发现、有没有工具回答因过长被截断。按提示词版本汇总 | What the stored reviews say about themselves, by prompt version:
     ```bash
     gcloud storage cp 'gs://<agent 桶>/agent/*.p161.review.json' <目录>/
     node scripts/prod-quality.mjs <目录> [--version 161 | --since-version 150] \
       [--by version,lang,model,source] [--kinds 8] [--json] [--out report.md]
     ```
   - 一行一个版本：走了修复轮的比例、修复后仍有事实校验没过的比例、丢掉过一段的比例、等待 p50 / p90、工具调用数、输入输出 token、修复轮占输入和输出 token 的比例、首稿平均问题数；下面是首稿和修复后各类问题出现在多少份复盘里。
   - 每个比例都带「几份里的几份」。老版本的复盘没有记某个字段时，那份不进这个比例，全都没记就显示 `–`，不是 0%。
   - 等待花在哪：从 #752 这次改动起，每份复盘记了首稿、修复轮、翻译各花了多久（`stage_ms`，毫秒）。报告在每个版本下面给「首稿 p50、修复轮 p50、修复轮占等待的比例」，只算记了这个字段的复盘。中途重启后接着写的那一段，时间不知道，记 `null`，不进统计；这样的复盘 `latency_ms` 也只是最后那个进程的等待，所以「修复轮占等待的比例」只算一次写完的复盘。更早的复盘只记了总等待时间，对它们仍然只能看修复轮占输出 token 的比例，不把它说成时间占比。
   - 改提示词、工具回答或校验器之前先跑一遍留底，上线几天后再跑一遍对比（首稿通过率是 #625 的目标）。

---

## 5. 本地开发与多会话提示 | Local Verification

提交 PR 前建议运行：

```bash
npx tsc --noEmit
npx tsc -p packages/review-engine/tsconfig.json --noEmit
node --check server.js
node scripts/kb-compile.mjs --check
npm run build
npm test
```

> 多会话共享工作站运行全量 `npm test` 时，请按 `AGENTS.md` 说明使用 `/run/user/1000/dota2ai-vitest.lock` 串行化，迭代期优先使用 `npx vitest run <file>`。

### 相关文档

- [`docs/MERGE_GATES.md`](MERGE_GATES.md) — 分支保护、Codex Review Gate 与 Auto Merge 规则
- [`docs/AGENT_PIPELINE.md`](AGENT_PIPELINE.md) — 比赛 ID 到已验证复盘的完整管线
- [`docs/GAME_UNDERSTANDING.md`](GAME_UNDERSTANDING.md) — 教练理解能力与校准语料指标
