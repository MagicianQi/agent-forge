# AgentForge

AgentForge 是一个本地优先的 Coding Agent 工作台，使用 TypeScript、Fastify、React 和 SQLite，提供类似 Multica 与 Jira 的项目管理体验。

## 快速开始

需要 Node.js 24 LTS 与 Corepack：

```sh
corepack enable
pnpm install
pnpm build
pnpm start
```

打开 `http://127.0.0.1:4317`。`pnpm start` 会同时启动 WebUI、API 和任务 daemon；开发时运行 `pnpm dev`，默认不执行队列中的 Agent 任务。

项目全部使用本地 Git 管理。“新建仓库”会创建 `~/.agentforge/workspaces/<项目名>` 并初始化 `main`；“加载已有项目”只需输入仓库根目录。非 Git 目录只有在明确确认后才会初始化并创建基线提交，已有仓库必须工作树干净、位于正常分支且不能重复绑定。

## 完整交付工作流

1. 在 Agents 页面创建 Codex 或 Claude Code Agent。模型在每天第一次启动时真实探测，当天后续重启直接使用 SQLite 缓存；Claude Code 选项读取 `~/.claude/models/` 配置。“打招呼测试”会验证 CLI 并写入 Agent 会话历史。
2. 新建 Git 仓库或加载已有目录，在项目详情中创建 Issue、填写逐条验收标准并分配 Agent。无项目 Issue 可以记录需求，但不能执行 Task。
3. Daemon 自动派发 Task，Issue 会随 `queued / running / completed / failed` 自动同步为待办、进行中、待验收或受阻；项目详情实时汇总整体完成度。
4. 每个 Issue 只创建 `agentforge/issue-…` 分支。Agent 默认切换到项目根目录执行；同一项目有多个 Agent 并发时，额外任务才在 `<项目根目录>/.agentforge/worktrees/<issue-id>` 创建临时 worktree。
5. Task 会持久化用户请求、Thinking、工具调用、Provider 原始事件、stderr、Token 用量和生命周期。成功执行的未提交改动由 AgentForge 自动提交，Provider 自行创建的提交也会关联到 Task。
6. Task 成功后进入待验收。驳回会在原 Issue 分支继续返工；逐条确认验收标准后，AgentForge 在项目根目录使用 `git merge --no-ff` 合并到项目基准分支，并清理临时并发 worktree。冲突或项目根目录不干净时验收会被阻止。
7. 所有非取消 Issue 验收通过后，项目自动变为“已完成”并显示 100%。项目 Git 面板保留分支、worktree、提交、合并与命令诊断。

Agent、Project、Issue 和 Task 均支持软删除、恢复和彻底删除。Project 删除会级联隐藏当前 Issues/Tasks，Issue 删除会级联隐藏当前 Tasks；恢复只恢复同一删除批次。有活跃 Task 时删除会被阻止。删除 Task 不会回滚 Git 提交；外部加载仓库永远不会被 AgentForge 删除，内部仓库也只有在永久删除时额外确认才会清理。

通过 `AGENTFORGE_DIR` 可以使用隔离的数据目录：

```sh
AGENTFORGE_DIR=/tmp/agentforge-demo pnpm start
```

## 常用命令

```sh
pnpm dev        # 启动 Vite 和 Fastify 开发服务
pnpm build      # 构建 Web、Server 和 CLI
pnpm test       # 运行 TypeScript 测试
pnpm typecheck  # 执行严格类型检查
pnpm agentforge -- issue list
```

CLI 还提供 `web`、`daemon start|status`、`db migrate|backup`、`project create|load|delete|restore`、`issue create|update|comment|delete|restore` 和 `task delete|restore`。

## 数据兼容

默认继续使用 `~/.agentforge/agentforge.db`。首次识别到旧 Go 数据库时，新版会先创建带时间戳的同目录备份，再建立 `schema_migrations` 基线并补齐缺失的 Agent quota。顺序迁移会补充 Agent 删除历史、问候会话、项目代码目录和正式 Issue 验收记录；已有 migration 不会被修改。

旧 Go 实现已从项目中移除。历史数据库仍保持兼容；迁移详情见 [迁移指南](docs/migration-guide.md)，实现范围见 [重写计划](docs/nodejs-webui-migration-plan.md)。

## 本地安全边界

服务默认只监听 `127.0.0.1`，首版没有登录或 RBAC。不要通过端口转发或反向代理暴露到公网；Agent 进程会切换到 Task 所属项目的根目录（或该项目内的并发 worktree）并继承本机 CLI 的凭据。AgentForge 不会自动 push、pull、连接 GitHub Issues 或修改全局 Git 身份。
