# OPENCODE://REVIEW

粘贴内网 GitLab MR 链接，通过 **yl-jis-sqs-cr-pub-front（NestJS 评审服务）** 完成 AI 代码评审的控制台页面。

本仓库现在只是**纯静态前端页面**（`public/index.html`），评审能力全部由后端服务提供：

- AI 引擎：后端复用 codeReview 模块的 Dify workflow（DeepSeek V3.1）
- 实时流水线：SSE 长连接推送（stage/log/mr/files/result/done 事件）
- 结果落库：写入后端 Prisma 数据库（`source='manual'`），可在既有评审列表中查看
- GitLab 凭证：由后端 `.env` 的 `GITLAB_TOKEN` 统一配置

## 使用

1. 启动后端服务 `yl-jis-sqs-cr-pub-front`（默认 `http://localhost:11288`，需配置 `GITLAB_TOKEN`）
2. 如后端不在本机，修改 `public/index.html` 顶部的 `API_BASE` 常量
3. 任意静态服务器打开页面即可：

```bash
npx serve public
# 或直接用浏览器打开 public/index.html（SSE 跨域已由后端 CORS 支持）
```

## 页面结构

```
├── public/index.html    # Vue3 CDN 单页（无构建）
└── server/              # 旧版 Express + opencode CLI 本机评审实现（已由后端服务替代，保留作参考）
```
