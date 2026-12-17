# 告警 / Alerts

出了事要有人知道。下面是项目 `aegis-assistant-488913` 里发邮件的告警策略（Cloud Monitoring），通知渠道是「dota2.ai owner email」。前四条读日志里的一行字，定义在 `infra/alerts/`；后两条建在日志指标上（2026-11-27）。

Email alerts for the things that otherwise fail silently. The first four match one log line each and are defined in `infra/alerts/`; the last two sit on log-based metrics.

| 策略 Policy | 什么时候响 Fires when | 怎么办 What to do |
| --- | --- | --- |
| `dota2.ai: model balance low or exhausted` | 站点每 5 分钟读一次模型账户余额（`lib/agent/modelBalance.js`），低于警戒线（20）或暂停线（1）时写一行日志 | 充值。到账后下一次读数自动恢复 |
| `dota2.ai: readers refused, no model provider has credit` | 一次复盘、开黑复盘或玩家教练以 `reason=model_out_of_credit` 结束：调用链上每一家都因欠费拒绝了 | 看哪几家在歇：`gcloud logging read 'textPayload:"model provider" AND textPayload:"rests"' --freshness=1h`，先充链上最后回答的那家 |
| `dota2.ai: a deploy left the new revision not ready` | Cloud Run 报告新修订没有就绪（例如容器启动即崩）。此时旧修订继续服务，合并的改动没有上线（#630） | 看日志里的原因，修 `main`，再核对就绪修订等于最新创建的修订（见下） |
| `dota2.ai: a Cloud Build failed` | 本项目的一次 Cloud Build 有步骤失败：站点部署，或录像 worker（`cloudbuild.trace-worker.yaml`） | `gcloud builds list --limit 5`，再 `gcloud builds log <id>` |
| `dota2.ai: replay parses failing to download` | 一小时内 3 次以上解析因下载失败、超时或 worker 失败而结束（指标 `replay_parse_failed`） | 见 `docs/AGENT_PIPELINE.md` 的录像下载一节 |
| `dota2.ai: fallback trace worker failing too` | 一小时内 2 次以上解析在主 worker 失败后，备用 worker 也失败（指标 `trace_worker_fallback`） | 查两个 worker 的日志和最近一次 worker 构建 |

核对线上修订 / Check what is serving:

```bash
gcloud run services describe dota2-ai --region asia-east1 \
  --format='value(status.latestReadyRevisionName,status.latestCreatedRevisionName)'
```

## 边界 / What they do not cover

- 余额那条只在站点实例有请求、读数在跑时才会写日志；没有访问的时段不响。Gemini 没有余额接口，它欠费只会出现在「providers rests」的日志和第二条告警里。
- 对话（问教练、版本问问）因欠费失败时日志里不带原因，第二条告警不读它；同一账户的复盘会先响。
- 读者自带 Key 欠费不算：自带 Key 的复盘、开黑复盘和对话各有自己的日志行（`byok … failed … byok_insufficient_balance`）；玩家教练两种请求写同一行，自带 Key 的那行带 `byok=1`，过滤条件把它排除。
- 「合并了但没有部署、也没有任何失败」的情况不在其中：没有构建就没有日志。

## 改日志文字之前 / Before rewording a log line

这四条告警认的是日志里的字。`src/utils/alertPolicies.test.ts` 把它们依赖的那几行钉住了：改了 `model balance low`、`model balance exhausted`、`… error …: reason=…` 这些日志的写法，测试会失败，此时要同时改 `infra/alerts/` 里的过滤式并更新线上策略。

## 新建或更新 / Create or update

定义文件里不带通知渠道（渠道编号不进仓库）。

```bash
gcloud beta monitoring channels list --format='value(name,displayName)'    # 找到渠道
gcloud alpha monitoring policies create --policy-from-file=infra/alerts/<file>.json \
  --notification-channels=<channel>
# 更新已有的一条：
gcloud alpha monitoring policies list --format='value(name,displayName)'
gcloud alpha monitoring policies update <policy> --policy-from-file=infra/alerts/<file>.json \
  --set-notification-channels=<channel>
# 核对每条都还带着渠道：
gcloud alpha monitoring policies list --format='table(displayName,enabled,notificationChannels.len())'
```

更新时一定要带 `--set-notification-channels`：只给文件的话，策略会按文件整体替换，渠道被清空，这条告警从此不通知任何人，而且看上去仍是启用的。

An update from the file alone replaces the whole policy and drops its channel: it stays enabled and mails nobody. Always pass `--set-notification-channels`, then list the policies to check.
