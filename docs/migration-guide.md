# Node.js 迁移指南

## 数据升级

新版默认读取 `~/.agentforge/agentforge.db`。第一次运行 `agentforge web` 或 `agentforge db migrate` 时：

1. 如果数据库尚无 `schema_migrations`，先复制为 `agentforge.db.backup-<timestamp>`。
2. 幂等校验旧表并写入版本基线。
3. 创建 Node 版所需索引。
4. 为没有额度记录的 Agent 补充 `unlimited` quota。

迁移不删除、重命名旧列，也不会移动 workspace 目录。需要回退时，停止 Node 服务并用备份文件替换数据库即可。

## 行为变化

- 新建 Agent 会同步创建无限 quota。
- 创建或更新 Issue 时选择 Agent，会自动生成 queued Task；已有活跃 Task 时不会重复。
- 评论中的唯一 `@agent-name` mention 会在同一事务中创建 Task 和 Activity。
- Issue 创建时会正确持久化选择的 priority。
- 启动 daemon 时，旧的 `dispatched` 或 `running` 孤儿任务会标记为 failed，避免重复执行。

## 切换建议

从旧版本切换前，先停止 Go daemon。执行 `pnpm test && pnpm build`，再用 `AGENTFORGE_DIR` 指向数据库副本验证 Web 闭环。确认 provider CLI、历史事件和 session 续接正常后，再把 Node 入口设为日常启动方式。Go 实现已从本项目中移除，回退数据时请使用迁移前生成的数据库备份。
