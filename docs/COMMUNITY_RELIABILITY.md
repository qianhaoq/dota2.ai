# 社区与统计可靠性修复计划

以本地 5e8c3af9 为基线。保留旧客户端兼容性、现有限流和匿名访问。无需迁移现有帖子，不修改复盘提示词、模型或计费逻辑。

| 顺序 | 风险 | 实施与验收 |
| --- | --- | --- |
| 1 | 损坏的索引或统计文件被覆盖 | 区分缺失、损坏、读取异常。注入截断 JSON 后验证原始字节不变，统计增量保留到恢复后写入。 |
| 2 | 正文提交后索引失败，重试重复写入 | 发帖、回复、点赞按操作去重。模拟索引故障和并发重试，核对正文、回复数、点赞数和列表。 |
| 3 | 统计故障显示零，并发请求重复读取 | 读取失败返回 503，禁止缓存失败结果。5 个并发 90 天查询共读 90 个日期，并限制并行度。 |
| 4 | 迟到的分页、点赞或回复影响当前界面 | 切换筛选时取消旧分页，切换帖子时隔离状态，点赞等待期间禁用按钮。用乱序响应和连续点击验收。 |
| 5 | 回归与发布 | 跑定向测试、全量 Vitest、两套 TypeScript、Vite 构建和服务端语法检查。发布先更新服务端，再更新浏览器资源。 |

## 接口约定

- 三个社区 POST 接口接受可选的 `requestId`，长度 16–64，允许英文字母、数字、下划线和连字符。旧客户端仍可提交。只有带相同 ID、同一操作目标、相同规范化内容的请求才能去重。每次 HTTP 请求仍受限流约束。
- 浏览器用随机数生成 ID。发帖和回复在当前标签页的会话中保留未确认的 ID，点赞使用本地存储。浏览器禁用存储时只能在当前页面内重试。去重逻辑不保存正文副本、IP 或账号标识。点赞最多保留每帖最近 2,048 个操作摘要。
- 帖子正文是回复和点赞的来源。正文写入后索引更新失败，接口返回 503。用原 ID 重试会读取已保存的内容并补写索引。未收到确认前，客户端应保留该 ID。若用户放弃重试，可通过下方的索引核对步骤恢复列表。
- `/api/stats` 以 UTC 日期和窗口合并同一服务实例内的并发读取，每个窗口每批读取最多 8 天。历史快照在默认 30 秒内可跨窗口复用，本地写入时按天失效。读取失败返回 `503` 和 `Cache-Control: no-store`。存储确认某天没有文件时，该日按无活动处理。

## 故障恢复

1. 保存原始损坏对象、版本信息和可用备份。先在隔离目录中恢复并核对，避免覆盖生产文件。统计文件需要从对应日期的有效备份恢复。写入失败的统计增量只保留在当前服务实例的有限内存缓冲区中，重启会丢失。
2. 社区索引可以从帖子正文恢复。把完整的 `topic-*.json` 文件复制到独立工作目录，可同时放入有效的索引备份。不要把损坏的 `index.json` 放进去。将 `DISCUSSION_COPY` 设置为该目录的绝对路径，在仓库根目录执行以下代码。

```sh
node --input-type=module <<'NODE'
import { createFileStore, createJsonStore } from './lib/agent/stores.js'
import { createDiscussionService } from './lib/discussions.js'
const dir = process.env.DISCUSSION_COPY
if (!dir) throw new Error('DISCUSSION_COPY is required')
const store = createJsonStore(createFileStore(dir))
const board = createDiscussionService({ store })
const processed = await board.reconcileIndex()
const { total } = await board.listTopics()
console.log({ processed, total })
NODE
```

3. 对照源文件清单检查 `processed`。列表最多保留最近更新的 500 个帖子。抽查帖子 ID、点赞数和回复数，并核对备份之后的新增写入。线上恢复时使用对象版本条件，遇到版本冲突重新核对。

## 验收

```sh
npx vitest run src/utils/communityReliability.test.ts src/utils/discussions.test.ts src/utils/usageStats.test.ts src/community/CommunityPage.test.tsx src/stats/StatsPage.test.tsx src/utils/readmeFacts.test.ts
npx tsc --noEmit
npx tsc -p packages/review-engine/tsconfig.json --noEmit
node --check server.js
npm run build
```

按 `AGENTS.md` 的共享锁约定串行执行 `npm test`。浏览器验收使用本地文件存储，模拟索引写入失败、刷新后重试回复及统计读取失败。核对最终只有一篇帖子、一条回复和一个赞，统计页隐藏旧窗口数字并能刷新恢复。
