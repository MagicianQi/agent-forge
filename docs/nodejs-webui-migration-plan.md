# AgentForge 全栈 TypeScript 重写计划

## 概要

迁移到 Node.js 是合适的，因为目标是加快 Web 产品开发，并且可以接受彻底重写、依赖 Node 运行环境和停止维护 TUI。新版本不逐行翻译约 11,000 行 Go，而是以 Web-first 架构重新实现，同时保留现有 SQLite 数据和 Agent 执行语义。

使用 Node 24 LTS、pnpm workspace、Fastify、React 和 TypeScript。Node 24 是当前适合生产使用的 LTS；不采用仍在演进中的 Node 单文件打包能力。[Node.js 发布周期](https://nodejs.org/en/about/previous-releases)

## 新架构

采用 pnpm monorepo：

- `apps/web`：React、Vite、React Router、TanStack Query、Tailwind、shadcn/Radix、dnd-kit。
- `apps/server`：Fastify REST API、SSE、静态前端托管和 daemon 生命周期。
- `apps/cli`：Commander 精简 CLI。
- `packages/core`：Issue/Agent/Task 状态机、派发规则和业务服务。
- `packages/db`：Drizzle schema、SQL migrations 和 repositories。
- `packages/providers`：Claude/Codex 命令构建与流式事件解析。
- `packages/shared`：TypeBox API schema、DTO、错误码和前后端共享类型。

Fastify 使用 TypeBox schema 同时完成输入校验、响应序列化和类型推导。[Fastify 验证机制](https://fastify.dev/docs/latest/Reference/Validation-and-Serialization/)

SQLite 使用 `better-sqlite3` + Drizzle，启用 WAL、foreign keys 和 busy timeout。它为 Node LTS 提供预编译包，适合当前不追求单可执行文件的方案。[better-sqlite3](https://github.com/WiseLibs/better-sqlite3)

## 迁移与执行内核

- 新代码先与 Go 版本并存；通过验收后再将 Go 实现移入 `legacy-go/`，不在迁移初期删除。
- 继续使用 `~/.agentforge/agentforge.db`。首次启动先生成带时间戳的数据库备份，再校验现有表和列并写入 `schema_migrations` 基线。
- 第一版不删除或重命名现有字段；Drizzle schema 映射现有数据，新增迁移必须可回滚。
- 将现有 153 个 Go 测试表达的行为转换为 TypeScript 测试，复用 Claude/Codex 的 `testdata` 样本。
- daemon 使用 `child_process.spawn` 和 `AbortController`；POSIX 下创建独立进程组，取消时先发送 SIGTERM，超时后 SIGKILL；Windows 使用对应进程树终止逻辑。
- 保留 3 秒派发轮询、并发限制、孤儿回收、额度检查、Session/WorkDir 续接和结构化事件持久化。
- Task 事件按短时间窗口批量写入事务，避免同步 SQLite 写入阻塞实时流。
- 创建 Agent 时自动创建 `unlimited` quota；分配新 Agent 时自动生成一个 queued Task，同一 Issue/Agent 已有活跃任务时不重复生成。
- 评论中的 `@agent-name` 继续触发 Task，并将评论、Task 和 Activity 放在同一事务中。

## WebUI 与公共接口

保留上一版确定的现代 Multica/Jira 混合设计：首页概览、Issue Board/List、Issue 双栏详情、Project、Agent、Task 页面；中文优先、支持系统深色模式、桌面优先兼容平板。

REST API 保持 `/api/v1`：

- Workspace overview 与 workspace 切换。
- Issue 查询、创建、编辑、分配、评论及原子看板排序。
- Agent/Project 查询、创建和编辑。
- Task 查询、事件详情、取消和重试。
- `/events` SSE 推送 Issue、Comment、Agent、Project、Task 状态及执行事件。

所有请求和响应使用共享 TypeBox DTO；错误统一为 `error.code`、`error.message` 和可选 `error.details`。服务默认仅监听 `127.0.0.1`，不实现登录和 RBAC。

## CLI、构建与切换

精简 CLI 保留：

- `agentforge web`：启动 API、WebUI 和 daemon。
- `agentforge daemon start|status`
- `agentforge db migrate|backup`
- `agentforge issue list|create|update|comment`

不重写 Bubble Tea TUI，也不保留 Agent 删除、额度编辑和 daemon 设置页。

主要命令为 `pnpm dev`、`pnpm build`、`pnpm test`、`pnpm typecheck` 和 `pnpm start`。发布方式为 Node 24 LTS + pnpm 安装，不构建 Docker 或单可执行文件。

## 测试与验收

- Core 单元测试覆盖全部状态矩阵、派发原因、额度、Session 续接和 mention 去重。
- 数据库测试从现有 Go 数据库副本升级，核对各表行数、外键、时间、JSON 和历史 Task Event。
- Provider golden tests 确保相同 Claude/Codex 输入产生兼容事件。
- API 集成测试覆盖 CRUD、非法输入、workspace 隔离、冲突、SSE 重连和 daemon 不可用。
- React 测试覆盖筛选、表单、拖拽乐观更新、实时流合并和错误回滚。
- 在旧、新实现上运行相同场景，对比最终数据库状态和事件序列。
- 只有在旧数据升级、核心任务执行、WebUI 闭环及全套测试通过后，才切换默认入口并归档 Go 代码。

## 已锁定假设

- 重写目标是提升 Web 开发效率，不追求短期代码量减少。
- 保留现有 SQLite 数据与核心行为，但不要求内部 API 或代码结构兼容。
- 首版为本机单用户，不包含远程多用户、鉴权、云部署、TUI、Skills、Squad、Inbox 或 Autopilot。
