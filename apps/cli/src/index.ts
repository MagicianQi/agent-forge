#!/usr/bin/env node
import { Command } from "commander";
import { AgentForgeRepository, backupDatabase, databasePath } from "@agentforge/db";
import { AgentForgeWorkflow, GitManager, startServer } from "@agentforge/server";

const program = new Command()
  .name("agentforge")
  .description("AgentForge 本地 Agent 工作台")
  .version("0.2.0")
  .option("--database <path>", "SQLite 数据库路径")
  .option("--workspace <id>", "工作区 ID");

function repository(): AgentForgeRepository {
  return new AgentForgeRepository({ path: program.opts().database });
}

function workspaceId(repo: AgentForgeRepository): string {
  return program.opts().workspace ?? repo.ensureDefaultWorkspace().id;
}

function workflow(repo: AgentForgeRepository): AgentForgeWorkflow { return new AgentForgeWorkflow(repo, new GitManager(repo)); }

program.command("web")
  .description("启动 API、WebUI 和 daemon")
  .option("--host <host>", "监听地址", "127.0.0.1")
  .option("--port <port>", "监听端口", "4317")
  .option("--no-daemon", "不启动任务执行 daemon")
  .action(async (options) => {
    const app = await startServer({ host: options.host, port: Number(options.port), databasePath: program.opts().database, daemon: options.daemon });
    console.log(`AgentForge 已启动：http://${options.host}:${options.port}`);
    const shutdown = async () => { await app.close(); process.exit(0); };
    process.once("SIGINT", shutdown); process.once("SIGTERM", shutdown);
  });

const daemon = program.command("daemon").description("管理任务 daemon");
daemon.command("start").description("前台启动 daemon 和 API").option("--port <port>", "API 端口", "4317").action(async (options) => {
  const app = await startServer({ port: Number(options.port), databasePath: program.opts().database, daemon: true, staticDir: false });
  console.log(`Daemon 运行中（API 端口 ${options.port}）`);
  process.once("SIGINT", async () => { await app.close(); process.exit(0); });
});
daemon.command("status").description("查询本机 daemon 状态").option("--port <port>", "API 端口", "4317").action(async (options) => {
  try {
    const response = await fetch(`http://127.0.0.1:${options.port}/api/v1/daemon/status`);
    if (!response.ok) throw new Error(String(response.status));
    console.log(JSON.stringify(await response.json(), null, 2));
  } catch { console.error("Daemon 未运行"); process.exitCode = 1; }
});

const db = program.command("db").description("管理 SQLite 数据");
db.command("migrate").description("运行数据库迁移").action(() => {
  const repo = repository(); console.log(`数据库已迁移：${repo.path}`); if (repo.backupPath) console.log(`旧数据备份：${repo.backupPath}`); repo.close();
});
db.command("backup").description("备份当前数据库").action(() => {
  const target = backupDatabase(program.opts().database ?? databasePath());
  if (!target) throw new Error("数据库不存在或为空");
  console.log(`备份完成：${target}`);
});

const issue = program.command("issue").description("管理 Issue");
issue.command("list").description("列出 Issue")
  .option("--status <status>").option("--project <id>").option("--assignee <id>").option("--search <text>")
  .action((options) => {
    const repo = repository();
    const rows = repo.listIssues(workspaceId(repo), { status: options.status, projectId: options.project, assigneeId: options.assignee, search: options.search });
    console.table(rows.map((row) => ({ id: row.id, title: row.title, status: row.status, priority: row.priority, assignee: row.assigneeName ?? "—" })));
    repo.close();
  });
issue.command("create").description("创建 Issue").requiredOption("--title <title>")
  .option("--description <text>", "描述", "").option("--priority <priority>", "优先级", "medium").option("--mode <mode>", "执行模式：change 或 read-only", "change").option("--project <id>").option("--assignee <id>")
  .action(async (options) => {
    const repo = repository();
    if (!["change", "read-only"].includes(options.mode)) throw new Error("--mode 只能是 change 或 read-only");
    const created = await workflow(repo).createIssue({ workspaceId: workspaceId(repo), title: options.title, description: options.description, priority: options.priority, executionMode: options.mode === "read-only" ? "read_only" : "change", projectId: options.project, assigneeId: options.assignee });
    console.log(`已创建 Issue：${created.title} (${created.id})`); repo.close();
  });
issue.command("update").description("更新 Issue").argument("<id>")
  .option("--title <title>").option("--description <text>").option("--status <status>").option("--priority <priority>").option("--mode <mode>", "执行模式：change 或 read-only").option("--project <id>").option("--assignee <id>")
  .action(async (id, options) => {
    const repo = repository();
    if (options.mode && !["change", "read-only"].includes(options.mode)) throw new Error("--mode 只能是 change 或 read-only");
    const updated = await workflow(repo).updateIssue(id, { title: options.title, description: options.description, status: options.status, priority: options.priority, executionMode: options.mode ? options.mode === "read-only" ? "read_only" : "change" : undefined, projectId: options.project, assigneeId: options.assignee });
    console.log(`已更新 Issue：${updated.title} [${updated.status}]`); repo.close();
  });
issue.command("comment").description("添加评论，@mention 会触发 Agent").argument("<id>").argument("<content>").action((id, content) => {
  const repo = repository(); const result = repo.createComment(id, content); console.log(`评论已添加，触发 ${result.triggeredTasks.length} 个 Task`); repo.close();
});
issue.command("delete").argument("<id>").action((id) => { const repo = repository(); console.log(repo.deleteIssue(id)); repo.close(); });
issue.command("restore").argument("<id>").action(async (id) => { const repo = repository(); console.log(await workflow(repo).restoreIssue(id)); repo.close(); });

const project = program.command("project").description("管理 Git 项目");
project.command("create").requiredOption("--title <title>").option("--description <text>", "描述", "").action(async (options) => {
  const repo = repository(); const created = await workflow(repo).createProject({ workspaceId: workspaceId(repo), mode: "create", title: options.title, description: options.description }); console.log(`已创建项目：${created.title}\n${created.sourcePath}`); repo.close();
});
project.command("load").argument("<path>").option("--init", "确认初始化非 Git 目录").option("--description <text>", "描述", "").action(async (path, options) => {
  const repo = repository(); const created = await workflow(repo).createProject({ workspaceId: workspaceId(repo), mode: "load", sourcePath: path, description: options.description, initializeNonGit: Boolean(options.init) }); console.log(`已加载项目：${created.title}\n${created.sourcePath}`); repo.close();
});
project.command("delete").argument("<id>").action((id) => { const repo = repository(); console.log(repo.deleteProject(id)); repo.close(); });
project.command("restore").argument("<id>").action(async (id) => { const repo = repository(); console.log(await workflow(repo).restoreProject(id)); repo.close(); });

const task = program.command("task").description("管理 Task 记录");
task.command("delete").argument("<id>").action((id) => { const repo = repository(); console.log(repo.deleteTask(id)); repo.close(); });
task.command("restore").argument("<id>").action((id) => { const repo = repository(); console.log(repo.restoreTask(id)); repo.close(); });

program.parseAsync().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
