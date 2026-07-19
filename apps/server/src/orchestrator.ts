import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { createInterface } from "node:readline";
import { dispatch, isQuotaExhausted } from "@agentforge/core";
import { AgentForgeRepository, ConflictError } from "@agentforge/db";
import { getProvider } from "@agentforge/providers";
import type { Agent, Issue, Project, Task } from "@agentforge/shared";
import { EventHub } from "./events.js";
import { LocalModelCatalog, type ProviderModelCatalog } from "./model-catalog.js";
import { buildDeliveryEvidence, captureWorkspaceSnapshot } from "./delivery-evidence.js";
import { GitManager } from "./git-manager.js";

interface RunningTask { child: ChildProcess; task: Task; agent: Agent; cancelled: boolean; projectId: string; workDir: string; usesProjectRoot: boolean }

export class Orchestrator {
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private running = new Map<string, RunningTask>();
  private reservedProjectRoots = new Set<string>();
  constructor(
    readonly repository: AgentForgeRepository,
    readonly events: EventHub,
    readonly options: { intervalMs?: number; maxConcurrent?: number } = {},
    readonly modelCatalog: ProviderModelCatalog = new LocalModelCatalog(),
    readonly git: GitManager = new GitManager(repository),
  ) {}

  get status(): { running: boolean; activeTasks: number; intervalMs: number } {
    return { running: this.timer !== null, activeTasks: this.running.size, intervalMs: this.options.intervalMs ?? 3000 };
  }

  start(): void {
    if (this.timer) return;
    const recovered = this.repository.recoverOrphans();
    if (recovered) this.events.emit("daemon.recovered", { count: recovered });
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.options.intervalMs ?? 3000);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await Promise.all([...this.running.keys()].map((id) => this.cancel(id).catch(() => undefined)));
    const deadline = Date.now() + 3500;
    while (this.running.size && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  }

  async cancel(taskId: string): Promise<Task> {
    const active = this.running.get(taskId);
    if (!active) return this.repository.cancelTaskRecord(taskId);
    active.cancelled = true;
    await terminateTree(active.child);
    return this.repository.getTask(taskId);
  }

  private async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      for (const task of this.repository.queuedTasks()) {
        if (this.running.size >= (this.options.maxConcurrent ?? 10)) break;
        const agent = this.repository.getAgent(task.agentId);
        let context: { issue: Issue; project: Project };
        try { context = this.taskProject(task); }
        catch (error) {
          this.repository.updateTaskStatus(task.id, "failed", error instanceof Error ? error.message : String(error));
          this.events.emit("task.updated", this.repository.getTask(task.id));
          continue;
        }
        if ([...this.running.values()].some((running) => running.task.issueId === task.issueId)) continue;
        const usesExistingWorktree = Boolean(context.issue.gitWorktreePath && existsSync(context.issue.gitWorktreePath));
        let rootUnavailable: boolean;
        try { rootUnavailable = await this.git.requiresConcurrentWorkspace(context.project, context.issue); }
        catch (error) {
          this.repository.updateTaskStatus(task.id, "failed", error instanceof Error ? error.message : String(error));
          this.events.emit("task.updated", this.repository.getTask(task.id));
          continue;
        }
        const concurrent = usesExistingWorktree || rootUnavailable || this.reservedProjectRoots.has(context.project.id) || [...this.running.values()].some((running) => running.projectId === context.project.id && running.usesProjectRoot);
        const quota = this.repository.quotaForAgent(agent.id);
        const reason = dispatch({ agentStatus: agent.status, activeTasks: this.repository.activeTaskCount(agent.id), maxConcurrent: 1, quotaExhausted: isQuotaExhausted(quota.planType, quota.used, quota.limit) });
        if (reason === "deferred") continue;
        if (reason !== "queued") {
          this.repository.updateTaskStatus(task.id, "failed", `dispatch rejected: ${reason}`);
          this.events.emit("task.updated", this.repository.getTask(task.id));
          continue;
        }
        this.repository.updateTaskStatus(task.id, "dispatched");
        this.repository.updateAgentStatus(agent.id, "working");
        this.events.emit("task.updated", this.repository.getTask(task.id));
        if (!concurrent) this.reservedProjectRoots.add(context.project.id);
        void this.execute(this.repository.getTask(task.id), this.repository.getAgent(agent.id), context.project, context.issue, concurrent)
          .catch((error) => this.fail(task, agent, error instanceof Error ? error.message : String(error)))
          .finally(() => { if (!concurrent) this.reservedProjectRoots.delete(context.project.id); });
      }
    } finally { this.ticking = false; }
  }

  private async execute(task: Task, agent: Agent, project: Project, issue: Issue, concurrent: boolean): Promise<void> {
    const previous = this.repository.latestCompletedTask(agent.id, task.issueId);
    let workDir: string;
    try { workDir = await this.git.prepareTaskWorkspace(project, issue, concurrent); }
    catch (error) { this.fail(task, agent, error instanceof Error ? error.message : String(error)); return; }
    if (!existsSync(workDir) || !statSync(workDir).isDirectory()) { this.fail(task, agent, "项目工作目录不存在或不可访问"); return; }
    const comments = this.repository.listComments(task.issueId);
    const acceptanceLabels = { functional: "功能", automated: "自动化测试", browser: "浏览器", manual: "人工检查" } as const;
    const acceptancePrompt = issue.acceptanceCriteria.length ? `验收标准：\n${issue.acceptanceCriteria.map((item, index) => `${index + 1}. [${acceptanceLabels[item.type]}] ${item.text}`).join("\n")}\n\n完成前请逐条说明验证方式、实际结果和对应的工具或测试输出；无法验证时要明确说明，不要只声明“已完成”。` : "";
    const prompt = [issue.title, issue.description, agent.instructions ? `Agent 工作说明：\n${agent.instructions}` : "", acceptancePrompt, comments.length ? `评论：\n${comments.map((comment) => `- ${comment.authorName}: ${comment.content}`).join("\n")}` : "", `Task priority: ${task.priority}`].filter(Boolean).join("\n\n");
    this.repository.saveTaskSession(task.id, previous?.sessionId ?? null, workDir);
    this.repository.insertTaskEvents(task.id, [{ type: "user_message", payload: { text: prompt } }]);
    const deliveryBefore = await captureWorkspaceSnapshot(workDir);
    const gitHeadBefore = await this.git.currentHead(workDir);
    const provider = getProvider(agent.provider);
    let command: ReturnType<typeof provider.buildCommand>;
    try {
      const launch = this.modelCatalog.resolve(agent.provider, agent.model);
      command = provider.buildCommand({ prompt, sessionId: previous?.sessionId, workDir, ...launch, permissionMode: agentPermissionMode(agent) });
    } catch (error) {
      await this.git.releaseTaskWorkspace(project, issue, workDir).catch(() => undefined);
      this.fail(task, agent, error instanceof Error ? error.message : String(error));
      return;
    }
    let child: ChildProcess;
    try {
      child = spawn(command.command, command.args, { cwd: command.cwd, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      await this.git.releaseTaskWorkspace(project, issue, workDir).catch(() => undefined);
      this.fail(task, agent, error instanceof Error ? error.message : String(error));
      return;
    }
    const active: RunningTask = { child, task, agent, cancelled: false, projectId: project.id, workDir, usesProjectRoot: realPathEquals(workDir, project.sourcePath!) };
    this.running.set(task.id, active);
    this.repository.updateTaskStatus(task.id, "running");
    this.events.emit("task.updated", this.repository.getTask(task.id));

    const pending: { type: string; payload: unknown }[] = [];
    let sessionId = previous?.sessionId ?? null;
    let tokenUsage = 0;
    const flush = () => {
      if (!pending.length) return;
      const batch = pending.splice(0);
      this.repository.insertTaskEvents(task.id, batch);
      for (const event of batch) this.events.emit("task.event", { taskId: task.id, ...event });
    };
    const flushTimer = setInterval(flush, 120);
    let stderr = "";
    child.stderr?.on("data", (chunk) => { stderr = (stderr + String(chunk)).slice(-8000); });
    const reader = child.stdout ? createInterface({ input: child.stdout }) : null;
    reader?.on("line", (line) => {
      if (!line.trim()) return;
      let raw: unknown = line;
      try { raw = JSON.parse(line); } catch {}
      pending.push({ type: "raw_provider_event", payload: { provider: agent.provider, raw } });
      try {
        for (const event of provider.parseLine(line)) {
          pending.push(event);
          if (typeof event.payload.session_id === "string") sessionId = event.payload.session_id;
          if (event.type === "usage_update") tokenUsage += Number(event.payload.total_tokens ?? 0);
          if (pending.length >= 20) flush();
        }
      } catch (error) {
        pending.push({ type: "error", payload: { message: `event parse failed: ${error instanceof Error ? error.message : String(error)}` } });
      }
    });

    const result = await new Promise<{ code: number | null; error?: Error }>((resolve) => {
      child.once("error", (error) => resolve({ code: null, error }));
      child.once("close", (code) => resolve({ code }));
    });
    clearInterval(flushTimer);
    reader?.close();
    flush();
    this.repository.saveTaskSession(task.id, sessionId, workDir);
    this.repository.incrementQuotaUsage(agent.id, tokenUsage);

    if (stderr.trim()) this.repository.insertTaskEvents(task.id, [{ type: "stderr", payload: { text: stderr.trim(), truncated: stderr.length >= 8000 } }]);
    let gitFinalizationError: string | null = null;
    try {
      const succeeded = !active.cancelled && !result.error && result.code === 0;
      await this.git.finalizeTask(project, issue, task, workDir, succeeded, gitHeadBefore);
      const deliveryAfter = await captureWorkspaceSnapshot(workDir);
      const evidence = await buildDeliveryEvidence(deliveryBefore, deliveryAfter);
      this.repository.insertTaskEvents(task.id, [{ type: "delivery_evidence", payload: evidence }]);
      this.events.emit("task.event", { taskId: task.id, type: "delivery_evidence", payload: evidence });
      await this.git.releaseTaskWorkspace(project, issue, workDir);
    } catch (error) {
      gitFinalizationError = error instanceof Error ? error.message : String(error);
      this.repository.insertTaskEvents(task.id, [{ type: "delivery_evidence_error", payload: { message: error instanceof Error ? error.message : String(error) } }]);
    }

    if (active.cancelled) this.repository.updateTaskStatus(task.id, "cancelled");
    else if (result.error || result.code !== 0 || gitFinalizationError) this.repository.updateTaskStatus(task.id, "failed", gitFinalizationError || result.error?.message || stderr.trim() || `process exited with code ${result.code}`);
    else this.repository.updateTaskStatus(task.id, "completed");
    this.running.delete(task.id);
    if (this.repository.activeTaskCount(agent.id) === 0) this.repository.updateAgentStatus(agent.id, "idle");
    const finalTask = this.repository.getTask(task.id);
    this.repository.logActivity(agent.workspaceId, task.issueId, "agent", agent.id, `task.${finalTask.status}`, { taskId: task.id });
    this.events.emit("task.updated", finalTask);
    this.events.emit("agent.updated", this.repository.getAgent(agent.id));
  }

  private fail(task: Task, agent: Agent, message: string): void {
    this.repository.updateTaskStatus(task.id, "failed", message);
    this.repository.updateAgentStatus(agent.id, "idle");
    this.events.emit("task.updated", this.repository.getTask(task.id));
    this.events.emit("agent.updated", this.repository.getAgent(agent.id));
  }

  private taskProject(task: Task): { issue: Issue; project: Project } {
    const issue = this.repository.getIssue(task.issueId);
    if (issue.deletedAt) throw new ConflictError("已删除 Issue 不能执行 Task");
    if (!issue.projectId) throw new ConflictError("请先将 Issue 加入 Git 项目，再执行 Task");
    const project = this.repository.getProject(issue.projectId);
    if (project.deletedAt) throw new ConflictError("已删除项目不能执行 Task");
    if (!project.gitReady || !issue.gitBranch) throw new ConflictError("项目或 Issue 尚未完成 Git 设置");
    return { issue, project };
  }
}

function agentPermissionMode(agent: Agent): "yolo" | "bypassPermissions" {
  const configured = agent.runtimeConfig.permissionMode;
  if (agent.provider === "codex" && configured === "yolo") return configured;
  if (agent.provider === "claude" && configured === "bypassPermissions") return configured;
  return agent.provider === "codex" ? "yolo" : "bypassPermissions";
}

function realPathEquals(left: string, right: string): boolean {
  try { return realpathSync(left) === realpathSync(right); } catch { return left === right; }
}

async function terminateTree(child: ChildProcess): Promise<void> {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === "win32") {
    await new Promise<void>((resolve) => {
      const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      killer.once("close", () => resolve()); killer.once("error", () => resolve());
    });
    return;
  }
  try { process.kill(-child.pid, "SIGTERM"); } catch { try { child.kill("SIGTERM"); } catch {} }
  await new Promise((resolve) => setTimeout(resolve, 1500));
  if (child.exitCode === null) { try { process.kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch {} } }
}
