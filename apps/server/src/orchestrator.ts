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
      for (const workspace of this.repository.listWorkspaces()) {
        const created = this.repository.dispatchReadyOrchestrationNodes(workspace.id);
        for (const task of created) {
          this.events.emit("task.created", task);
          const node = this.repository.getOrchestrationNodeByTask(task.id);
          if (node) {
            this.events.emit("orchestration.node.updated", node);
            this.events.emit("orchestration.run.updated", this.repository.getOrchestrationRun(node.runId));
          }
        }
      }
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
        if (context.issue.executionMode === "read_only" && (this.reservedProjectRoots.has(context.project.id) || [...this.running.values()].some((running) => running.projectId === context.project.id))) continue;
        const usesExistingWorktree = Boolean(context.issue.gitWorktreePath && existsSync(context.issue.gitWorktreePath));
        let rootUnavailable: boolean;
        try { rootUnavailable = context.issue.executionMode === "read_only" ? false : await this.git.requiresConcurrentWorkspace(context.project, context.issue); }
        catch (error) {
          this.repository.updateTaskStatus(task.id, "failed", error instanceof Error ? error.message : String(error));
          this.events.emit("task.updated", this.repository.getTask(task.id));
          continue;
        }
        const concurrent = context.issue.executionMode === "change" && (usesExistingWorktree || rootUnavailable || this.reservedProjectRoots.has(context.project.id) || [...this.running.values()].some((running) => running.projectId === context.project.id && running.usesProjectRoot));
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
    try { workDir = issue.executionMode === "read_only" ? await this.git.prepareReadOnlyWorkspace(project) : await this.git.prepareTaskWorkspace(project, issue, concurrent); }
    catch (error) { this.fail(task, agent, error instanceof Error ? error.message : String(error)); return; }
    if (!existsSync(workDir) || !statSync(workDir).isDirectory()) { this.fail(task, agent, "项目工作目录不存在或不可访问"); return; }
    const comments = this.repository.listComments(task.issueId);
    const initialInstructions = this.repository.claimAgentInstructions(task.id);
    const acceptanceLabels = { functional: "功能", automated: "自动化测试", browser: "浏览器", manual: "人工检查" } as const;
    const acceptancePrompt = issue.acceptanceCriteria.length ? `验收标准：\n${issue.acceptanceCriteria.map((item, index) => `${index + 1}. [${acceptanceLabels[item.type]}] ${item.text}`).join("\n")}\n\n完成前请逐条说明验证方式、实际结果和对应的工具或测试输出；无法验证时要明确说明，不要只声明“已完成”。` : "";
    const modePrompt = issue.executionMode === "read_only" ? "执行模式：只读查询。只能检查、分析和回答问题；禁止修改文件、创建提交、切换分支或执行会改变仓库/项目状态的命令。" : "执行模式：代码变更。可以在当前 Issue 分支中修改文件并完成交付。";
    const prompt = [issue.title, issue.description, modePrompt, agent.instructions ? `Agent 工作说明：\n${agent.instructions}` : "", acceptancePrompt, comments.length ? `评论：\n${comments.map((comment) => `- ${comment.authorName}: ${comment.content}`).join("\n")}` : "", initialInstructions.length ? `用户在概览对话中给你的最新指令：\n${initialInstructions.map((message) => `- ${message.content}`).join("\n")}` : "", `Task priority: ${task.priority}`].filter(Boolean).join("\n\n");
    this.repository.saveTaskSession(task.id, previous?.sessionId ?? null, workDir);
    this.repository.insertTaskEvents(task.id, [{ type: "user_message", payload: { text: prompt } }]);
    const deliveryBefore = await captureWorkspaceSnapshot(workDir);
    const gitHeadBefore = await this.git.currentHead(workDir);
    const provider = getProvider(agent.provider);
    let launch: ReturnType<ProviderModelCatalog["resolve"]>;
    try {
      launch = this.modelCatalog.resolve(agent.provider, agent.model);
    } catch (error) {
      await this.git.releaseTaskWorkspace(project, issue, workDir).catch(() => undefined);
      this.fail(task, agent, error instanceof Error ? error.message : String(error));
      return;
    }
    const pending: { type: string; payload: unknown }[] = [];
    let sessionId = previous?.sessionId ?? null;
    let tokenUsage = 0;
    let active: RunningTask | null = null;
    const isCancelled = () => this.running.get(task.id)?.cancelled ?? false;
    const flush = () => {
      if (!pending.length) return;
      const batch = pending.splice(0);
      this.repository.insertTaskEvents(task.id, batch);
      for (const event of batch) this.events.emit("task.event", { taskId: task.id, ...event });
    };
    const flushTimer = setInterval(flush, 120);
    let stderr = "";
    const runStep = async (stepPrompt: string): Promise<{ code: number | null; error?: Error }> => {
      const command = provider.buildCommand({ prompt: stepPrompt, sessionId, workDir, ...launch, permissionMode: agentPermissionMode(agent), readOnly: issue.executionMode === "read_only" });
      let child: ChildProcess;
      try { child = spawn(command.command, command.args, { cwd: command.cwd, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] }); }
      catch (error) { return { code: null, error: error instanceof Error ? error : new Error(String(error)) }; }
      if (active) active.child = child;
      else {
        active = { child, task, agent, cancelled: false, projectId: project.id, workDir, usesProjectRoot: realPathEquals(workDir, project.sourcePath!) };
        this.running.set(task.id, active);
        this.repository.updateTaskStatus(task.id, "running");
        this.events.emit("task.updated", this.repository.getTask(task.id));
      }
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
      reader?.close();
      flush();
      return result;
    };

    let result = await runStep(prompt);
    for (let guidanceRound = 0; guidanceRound < 8 && result.code === 0 && !result.error && this.running.has(task.id) && !isCancelled(); guidanceRound += 1) {
      const instructions = this.repository.claimAgentInstructions(task.id);
      if (!instructions.length) break;
      const guidance = `用户在你执行 Issue 的过程中发来了补充指令。请在当前工作目录中继续处理，并明确回复这些要求：\n${instructions.map((message) => `- ${message.content}`).join("\n")}`;
      this.repository.insertTaskEvents(task.id, [{ type: "user_message", payload: { text: guidance, source: "live_agent_guidance" } }]);
      this.events.emit("agent.conversation.updated", { workspaceId: agent.workspaceId, agentId: agent.id, issueId: issue.id, taskId: task.id });
      result = await runStep(guidance);
    }
    clearInterval(flushTimer);
    flush();
    this.repository.saveTaskSession(task.id, sessionId, workDir);
    this.repository.incrementQuotaUsage(agent.id, tokenUsage);

    if (stderr.trim()) this.repository.insertTaskEvents(task.id, [{ type: "stderr", payload: { text: stderr.trim(), truncated: stderr.length >= 8000 } }]);
    let gitFinalizationError: string | null = null;
    try {
      const succeeded = !isCancelled() && !result.error && result.code === 0;
      let deliveryAfter = deliveryBefore;
      let readOnlyViolation = false;
      if (issue.executionMode === "read_only") {
        deliveryAfter = await captureWorkspaceSnapshot(workDir);
        const readonlyEvidence = await buildDeliveryEvidence(deliveryBefore, deliveryAfter);
        this.repository.saveTaskGitResult(task.id, gitHeadBefore, readonlyEvidence.headAfter, []);
        readOnlyViolation = Boolean(readonlyEvidence.files.length || readonlyEvidence.headBefore !== readonlyEvidence.headAfter || readonlyEvidence.branchBefore !== readonlyEvidence.branchAfter || readonlyEvidence.dirtyBefore !== readonlyEvidence.dirtyAfter);
      } else {
        await this.git.finalizeTask(project, issue, task, workDir, succeeded, gitHeadBefore);
        deliveryAfter = await captureWorkspaceSnapshot(workDir);
      }
      const evidence = await buildDeliveryEvidence(deliveryBefore, deliveryAfter);
      this.repository.insertTaskEvents(task.id, [{ type: "delivery_evidence", payload: evidence }]);
      this.events.emit("task.event", { taskId: task.id, type: "delivery_evidence", payload: evidence });
      if (readOnlyViolation) throw new ConflictError("只读查询修改了项目文件、提交或分支，执行已判定失败；改动会保留以便人工检查");
      if (issue.executionMode === "change") await this.git.releaseTaskWorkspace(project, issue, workDir);
    } catch (error) {
      gitFinalizationError = error instanceof Error ? error.message : String(error);
      this.repository.insertTaskEvents(task.id, [{ type: "delivery_evidence_error", payload: { message: error instanceof Error ? error.message : String(error) } }]);
    }

    if (isCancelled()) this.repository.updateTaskStatus(task.id, "cancelled");
    else if (result.error || result.code !== 0 || gitFinalizationError) this.repository.updateTaskStatus(task.id, "failed", gitFinalizationError || result.error?.message || stderr.trim() || `process exited with code ${result.code}`);
    else this.repository.updateTaskStatus(task.id, "completed");
    this.running.delete(task.id);
    if (this.repository.activeTaskCount(agent.id) === 0) this.repository.updateAgentStatus(agent.id, "idle");
    const finalTask = this.repository.getTask(task.id);
    const resultSummary = this.repository.getExecutionRun(task.id).resultSummary;
    const orchestrationNode = this.repository.getOrchestrationNodeByTask(task.id);
    if (orchestrationNode) {
      if (finalTask.status === "completed") {
        const updatedNode = this.repository.updateOrchestrationNode(orchestrationNode.id, { status: "review", reviewStatus: "pending", result: resultSummary });
        const run = this.repository.getOrchestrationRun(orchestrationNode.runId);
        const updatedRun = !["paused", "cancelled", "failed"].includes(run.status)
          ? this.repository.updateOrchestrationRun(run.id, { status: "running", phase: "review", summary: "Worker 已完成，等待主 Agent 审查" })
          : run;
        this.events.emit("orchestration.node.updated", updatedNode);
        this.events.emit("orchestration.run.updated", updatedRun);
      } else if (finalTask.status === "failed") {
        const updatedNode = this.repository.updateOrchestrationNode(orchestrationNode.id, { status: "failed", reviewStatus: "failed", error: finalTask.error ?? "Worker 执行失败", result: resultSummary });
        const run = this.repository.getOrchestrationRun(orchestrationNode.runId);
        const updatedRun = !["paused", "cancelled"].includes(run.status)
          ? this.repository.updateOrchestrationRun(run.id, { status: "blocked", phase: "review", error: finalTask.error ?? "Worker 执行失败", summary: "Worker 执行失败，等待主 Agent 决策" })
          : run;
        this.events.emit("orchestration.node.updated", updatedNode);
        this.events.emit("orchestration.run.updated", updatedRun);
      }
    }
    const conversationResult = resultSummary || (finalTask.status === "completed" ? "已完成这轮执行。" : `执行${finalTask.status === "cancelled" ? "已取消" : "失败"}：${finalTask.error ?? "未返回结果"}`);
    this.repository.completeAgentConversationForTask(task.id, conversationResult, sessionId, finalTask.status === "failed" ? finalTask.error : null);
    for (const message of this.repository.completeChatTaskConversation(task.id, conversationResult, finalTask.status === "failed")) this.events.emit("chat.message.created", message);
    this.repository.logActivity(agent.workspaceId, task.issueId, "agent", agent.id, `task.${finalTask.status}`, { taskId: task.id });
    this.events.emit("agent.conversation.updated", { workspaceId: agent.workspaceId, agentId: agent.id, issueId: issue.id, taskId: task.id });
    this.events.emit("task.updated", finalTask);
    this.events.emit("agent.updated", this.repository.getAgent(agent.id));
  }

  private fail(task: Task, agent: Agent, message: string): void {
    this.repository.updateTaskStatus(task.id, "failed", message);
    this.repository.updateAgentStatus(agent.id, "idle");
    this.repository.completeAgentConversationForTask(task.id, `执行失败：${message}`, task.sessionId, message);
    for (const chatMessage of this.repository.completeChatTaskConversation(task.id, `执行失败：${message}`, true)) this.events.emit("chat.message.created", chatMessage);
    this.events.emit("task.updated", this.repository.getTask(task.id));
    this.events.emit("agent.updated", this.repository.getAgent(agent.id));
  }

  private taskProject(task: Task): { issue: Issue; project: Project } {
    const issue = this.repository.getIssue(task.issueId);
    if (issue.deletedAt) throw new ConflictError("已删除 Issue 不能执行 Task");
    if (!issue.projectId) throw new ConflictError("请先将 Issue 加入 Git 项目，再执行 Task");
    const project = this.repository.getProject(issue.projectId);
    if (project.deletedAt) throw new ConflictError("已删除项目不能执行 Task");
    if (!project.gitReady || (issue.executionMode === "change" && !issue.gitBranch)) throw new ConflictError("项目或 Issue 尚未完成 Git 设置");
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
