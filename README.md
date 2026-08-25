# OPENCODE://REVIEW

粘贴 GitLab MR 链接，自动拉取 Diff 并调用本机 **opencode CLI** 完成 AI 代码评审。
左侧输入目标，右侧实时动态展示评审流水线（SSE 流式推送，非模拟动画）。

## 快速开始

```bash
npm install
npm start          # http://localhost:3456
```

未配置 Token 时自动进入**演示模式**（页面展示模拟数据，可完整体验交互流程）。

## 配置

复制 `.env.example` 为 `.env`：

| 变量 | 说明 |
|------|------|
| `PORT` | 服务端口，默认 3456 |
| `GITLAB_TOKEN` | GitLab 个人访问令牌（scope: `read_api`）。不配置则为演示模式 |
| `OPENCODE_MODEL` | 可选，指定模型（`provider/model` 格式），留空用 opencode 默认 |
| `REVIEW_TIMEOUT_MS` | AI 评审超时，默认 300000（5 分钟） |

> Token 创建：GitLab → Preferences → Access Tokens。需对目标项目有 `read_api` 权限；内网 GitLab 需保证服务运行在可达网络。

## 工作原理

```
浏览器                     Node 服务                          本机 opencode CLI
  │  GET /api/review/stream   │                                    │
  │ ─────────────────────────► │  1. 解析 MR 链接                    │
  │   (SSE 长连接)              │  2. GET /api/v4/.../merge_requests │
  │ ◄── stage/log/mr/files ─── │     /changes 拉取 diff             │
  │                            │  3. 写入临时 mr.diff ──────────────►│ opencode run --file
  │ ◄── analyze_tick(2s) ───── │  4. stdout 行级转发为实时日志 ◄──────│
  │ ◄── result(review) ─────── │  5. 清洗输出为 Markdown 报告         │
```

- 五个流水线阶段：PARSE → FETCH.MR → FETCH.DIFF → ANALYZE → REPORT，每阶段独立计时
- AI 分析期间 opencode 的 stdout 行级回传到页面 LIVE LOG
- 浏览器断开会自动 kill 子进程；Diff 超 160KB 截断保护

## 项目结构

```
├── public/index.html    # 前端控制台（Vue3 CDN 单页）
├── server/
│   ├── index.js         # Express + SSE 推送
│   ├── gitlab.js        # MR 链接解析 / GitLab API / diff 统计
│   ├── opencode.js      # opencode run 子进程封装（stdin=ignore、超时、abort）
│   └── mock.js          # 演示模式数据
└── .env.example
```

## 注意事项

- 仅页面展示评审结果，不回写 GitLab 评论（后续可扩展）
- 大 MR 会按单文件 30KB / 总量 160KB 截断，报告中会标注
- opencode 需已安装并在 PATH 中（`which opencode` 验证）
