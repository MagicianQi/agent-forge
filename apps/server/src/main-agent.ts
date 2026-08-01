import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { resolve, relative, sep } from "node:path";
import { createInterface } from "node:readline";
import { getProvider, type ExecuteContext } from "@agentforge/providers";
import { AgentForgeRepository, ConflictError } from "@agentforge/db";
import type { AcceptanceCriterionResult, Agent, IssueCreateInput, MainAgentToolName, MainAgentTurn } from "@agentforge/shared";
import type { ProviderModelCatalog } from "./model-catalog.js";
import type { AgentForgeWorkflow } from "./workflow.js";

export interface MainAgentModelRequest { agent: Agent; prompt: string; sessionId: string | null; workDir?: string }
export interface MainAgentModelResult { text: string; sessionId: string | null }
export type MainAgentRunner = (request: MainAgentModelRequest) => Promise<MainAgentModelResult>;

type PlannedTool = { name: MainAgentToolName; arguments: Record<string, unknown> };
type PlannedResponse = { message: string; tools: PlannedTool[] };

const TOOL_NAMES = new Set<MainAgentToolName | "switch_mode" | "compress_project_history">([
  "list_skills", "read_skill", "inspect_task", "inspect_project",
  "list_projects", "list_issues", "list_agents", "inspect_issue", "create_project", "load_project",
  "create_issue", "update_issue", "assign_issue", "message_agent", "split_issue", "accept_issue", "reject_issue",
  "switch_mode", "compress_project_history", "create_orchestration_node", "inspect_orchestration", "review_orchestration_node", "control_orchestration",
]);

export class MainAgentService {
  private readonly activeWorkspaces = new Set<string>();
  constructor(
    private readonly repository: AgentForgeRepository,
    private readonly workflow: AgentForgeWorkflow,
    private readonly runner: MainAgentRunner,
    private readonly emit: (type: string, data: unknown) => void = () => undefined,
  ) {}

  async send(workspaceId: string, content: string): Promise<MainAgentTurn> {
    if (this.activeWorkspaces.has(workspaceId)) throw new ConflictError("主 Agent 正在处理上一条消息，请等待完成");
    const agent = this.repository.getPrimaryAgent(workspaceId);
    if (!agent) throw new ConflictError("请先在 Agents 页面设置一个主 Agent");
    this.activeWorkspaces.add(workspaceId);
    const user = this.repository.createMainAgentMessage(workspaceId, agent.id, "user", content.trim(), "completed");
    const assistantPending = this.repository.createMainAgentMessage(workspaceId, agent.id, "assistant", "", "pending");
    const run = this.repository.createOrchestrationRun(workspaceId, user.id);
    this.emit("main_agent.message.started", { workspaceId, userMessageId: user.id, messageId: assistantPending.id });
    let sessionId = this.repository.latestMainAgentSession(workspaceId, agent.id);
    let finalText = "";
    let prompt = this.initialPrompt(workspaceId, content, run.id);
    let planningNudgeUsed = false;
    const autoProceed = this.repository.getPrimaryAgentConfig(workspaceId)?.discussion.autoProceed !== false;

    try {
      const bootstrap = await this.bootstrapRequest(workspaceId, content, assistantPending.id, run.id);
      if (bootstrap.length) prompt += `\n\n主 Agent 预处理结果（不要重复执行已完成的操作）：\n${JSON.stringify(bootstrap)}`;
      for (let round = 0; round < 6; round += 1) {
        const response = await this.runner({ agent, prompt, sessionId });
        sessionId = response.sessionId ?? sessionId;
        const planned = parsePlannedResponse(response.text);
        finalText = planned.message || finalText || response.text;
        if (!planned.tools.length) {
          const hasNodes = this.repository.listOrchestrationNodes(run.id).length > 0;
          if (!hasNodes && autoProceed && !planningNudgeUsed && isActionableRequest(content)) {
            planningNudgeUsed = true;
            prompt = "你刚才只给出了说明，还没有形成可执行计划。请继续完成主 Agent 编排：先补充必要的澄清或查询；如果需求已经明确，必须调用 create_orchestration_node 创建至少一个可执行节点。每个执行节点必须同时提供 issueId 和 agentId（先创建 Issue、查询 Agents，再创建节点），并根据依赖填写 dependencies。不要只回复‘稍后处理’，继续输出约定的 JSON。";
            continue;
          }
          break;
        }

        const results = await this.executeToolBatch(workspaceId, assistantPending.id, run.id, planned.tools.slice(0, 8));
        prompt = `以下是你刚才请求的 AgentForge 工具执行结果：\n${JSON.stringify(results)}\n\n请根据结果继续处理。若目标已完成，请给出清晰简短的最终答复并将 tools 设为空数组；若必须继续调用工具，可再给出 tools。仍然只输出约定的 JSON。`;
      }
      const assistant = this.repository.completeMainAgentMessage(assistantPending.id, finalText || "操作已处理。", sessionId);
      const nodes = this.repository.listOrchestrationNodes(run.id);
      const currentRun = this.repository.getOrchestrationRun(run.id);
      if (!["paused", "cancelled"].includes(currentRun.status)) {
        const actionableWithoutPlan = !nodes.length && isActionableRequest(content);
        this.repository.updateOrchestrationRun(run.id, {
          status: nodes.length ? "running" : actionableWithoutPlan ? "blocked" : "completed",
          phase: nodes.length ? "execution" : actionableWithoutPlan ? "planning" : "completed",
          error: actionableWithoutPlan ? "主 Agent 未形成可执行计划" : null,
          summary: finalText || (actionableWithoutPlan ? "需求已理解，但尚未形成可执行计划。" : "操作已处理。"),
        });
      }
      this.emit("main_agent.message.completed", { workspaceId, messageId: assistant.id });
      return { user, assistant };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const assistant = this.repository.completeMainAgentMessage(assistantPending.id, finalText || `执行失败：${message}`, sessionId, message);
      const currentRun = this.repository.getOrchestrationRun(run.id);
      if (!["paused", "cancelled"].includes(currentRun.status)) this.repository.updateOrchestrationRun(run.id, { status: "failed", phase: "completed", error: message, summary: finalText || null });
      this.emit("main_agent.message.failed", { workspaceId, messageId: assistant.id, error: message });
      return { user, assistant };
    } finally {
      this.activeWorkspaces.delete(workspaceId);
    }
  }

  private async executeToolBatch(workspaceId: string, messageId: string, runId: string, plannedTools: PlannedTool[]): Promise<Array<{ name: string; ok: boolean; result: unknown }>> {
    const results: Array<{ name: string; ok: boolean; result: unknown }> = [];
    for (const plannedTool of plannedTools) {
      const call = this.repository.createMainAgentToolCall(messageId, plannedTool.name, plannedTool.arguments);
      this.emit("main_agent.tool.started", { workspaceId, messageId, toolCallId: call.id, name: plannedTool.name });
      try {
        const result = await this.executeTool(workspaceId, plannedTool.name, { ...plannedTool.arguments, runId });
        this.repository.completeMainAgentToolCall(call.id, result);
        results.push({ name: plannedTool.name, ok: true, result });
        this.emit("main_agent.tool.completed", { workspaceId, messageId, toolCallId: call.id, name: plannedTool.name });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.repository.completeMainAgentToolCall(call.id, { error: message }, true);
        results.push({ name: plannedTool.name, ok: false, result: { error: message } });
        this.emit("main_agent.tool.failed", { workspaceId, messageId, toolCallId: call.id, name: plannedTool.name, error: message });
      }
    }
    return results;
  }

  private async bootstrapRequest(workspaceId: string, content: string, messageId: string, runId: string): Promise<Array<{ name: string; ok: boolean; result: unknown }>> {
    const sourcePath = explicitProjectPath(content);
    if (!sourcePath || !/(加载|导入|绑定|探索|方案|实现|开发|执行)/u.test(content)) return [];
    const existing = this.repository.listProjects(workspaceId).find((project) => project.sourcePath === sourcePath);
    const first = await this.executeToolBatch(workspaceId, messageId, runId, [{ name: existing ? "inspect_project" : "load_project", arguments: existing ? { projectId: existing.id } : { sourcePath } }]);
    const loaded = first.find((item) => item.ok && (item.name === "load_project" || item.name === "inspect_project"));
    const project = loaded?.result && typeof loaded.result === "object" ? loaded.result as { project?: { id: string }; id?: string } : null;
    const projectId = project?.project?.id ?? project?.id;
    if (!projectId || !/(探索|方案|实现|开发|执行)/u.test(content)) return first;
    const agents = await this.executeToolBatch(workspaceId, messageId, runId, [{ name: "list_agents", arguments: {} }]);
    const agentList = agents[0]?.ok && Array.isArray(agents[0].result) ? agents[0].result as Array<{ id: string; isPrimary?: boolean; status?: string }> : [];
    const worker = agentList.find((agent) => !agent.isPrimary && agent.status !== "offline");
    if (!worker) return [...first, ...agents];
    const exploration = await this.executeToolBatch(workspaceId, messageId, runId, [{ name: "create_issue", arguments: {
      projectId,
      title: "探索项目结构与实现方案",
      description: `只读检查项目结构、技术栈、现有能力和实现风险，并给出可执行方案。原始请求：${content}`,
      executionMode: "read_only",
      assigneeId: worker.id,
      priority: "high",
      acceptanceCriteria: ["输出项目现状与技术栈", "输出推荐实现方案及风险"],
    } }]);
    return [...first, ...agents, ...exploration];
  }

  private initialPrompt(workspaceId: string, content: string, runId: string): string {
    const projects = this.repository.listProjects(workspaceId).map((project) => ({ id: project.id, title: project.title, path: project.sourcePath, status: project.status }));
    const agents = this.repository.listAgents(workspaceId).map((agent) => ({ id: agent.id, name: agent.name, provider: agent.provider, model: agent.model, status: agent.status, isPrimary: agent.isPrimary }));
    const issues = this.repository.listIssues(workspaceId).slice(0, 80).map((issue) => ({ id: issue.id, title: issue.title, projectId: issue.projectId, status: issue.status, priority: issue.priority, assigneeId: issue.assigneeId, mode: issue.executionMode }));
    const history = this.repository.getMainAgentWorkspace(workspaceId, 20).messages.slice(0, -1).map((message) => ({ role: message.role, content: message.content })).slice(-12);
    const config = this.repository.getPrimaryAgentConfig(workspaceId);
    return `你是 AgentForge 的主 Agent，是用户管理本地项目和其他 Agent 的唯一对话入口。你不能直接修改 AgentForge 数据库，必须使用下列受控工具。\n\n` +
      `输出必须是一个 JSON 对象，不要使用 Markdown 围栏：{"message":"给用户看的简短说明","tools":[{"name":"工具名","arguments":{}}]}。不需要工具时 tools 为空数组。先查询再操作；不要猜测 ID。一次最多 8 个工具。\n\n` +
      `本次编排运行 ID：${runId}\n系统上下文：${config?.systemContext || "按用户目标负责澄清、规划、派发、监控、审查和验收。"}\nSkills：${JSON.stringify(config?.skills ?? [])}\n工具权限：${JSON.stringify(config?.tools ?? {})}\n讨论规则：${JSON.stringify(config?.discussion ?? {})}\n计划规则：${JSON.stringify(config?.planning ?? {})}\n审查规则：${JSON.stringify(config?.review ?? {})}\n监控规则：${JSON.stringify(config?.monitoring ?? {})}\n\n` +
      `工具：\n` +
      `- list_skills {}\n- read_skill {name}\n- inspect_task {taskId}\n- list_projects {}\n- list_issues {projectId?,status?,search?}\n- list_agents {}\n- inspect_issue {issueId}\n` +
      `- list_skills {}\n- read_skill {name}\n- inspect_task {taskId}\n- inspect_project {projectId}\n- list_projects {}\n- list_issues {projectId?,status?,search?}\n- list_agents {}\n- inspect_issue {issueId}\n` +
      `- create_project {title,description?}\n- load_project {sourcePath,description?,initializeNonGit?}\n` +
      `- create_issue {projectId?,title,description?,priority?,executionMode?,assigneeId?,acceptanceCriteria?}\n` +
      `- update_issue {issueId,title?,description?,priority?,status?,executionMode?}\n- assign_issue {issueId,agentId}\n` +
      `- message_agent {issueId,agentId,content}：向负责该 Issue 的 Agent 发送补充指令；执行前会进入初始提示，执行中会在当前步骤结束后续接同一 session，执行后会创建续接执行。\n` +
      `- split_issue {parentIssueId,issues:[{title,description?,priority?,executionMode?,assigneeId?,acceptanceCriteria?}]}\n` +
      `- accept_issue {issueId,note?,results?:[{criterion:{text,type},passed,evidenceIds,note}]}\n- reject_issue {issueId,feedback,failedCriteria?}\n` +
      `- create_orchestration_node {runId,title,description?,type?,priority?,agentId,dependencies?,parallel?,issueId}\n- inspect_orchestration {runId}\n- review_orchestration_node {nodeId,decision:pass|fail|retry|block,note?}\n- control_orchestration {runId,action:pause|resume|cancel}\n\n` +
      `编排纪律：你是唯一调度中枢。讨论和规划不能停留在文字说明；需求明确后必须继续调用工具创建计划节点。可执行节点必须有 issueId 与 agentId，节点依赖满足后系统才会派发 Worker Task。@Agent 只是优先考虑的建议，不是直接调用；不要让 Worker 互相接力。暂停、恢复、取消和重试由你根据配置与运行状态内部决定，用户界面只展示当前模式。\n\n` +
      `当前项目：${JSON.stringify(projects)}\n当前 Agents：${JSON.stringify(agents)}\n当前 Issues：${JSON.stringify(issues)}\n最近对话：${JSON.stringify(history)}\n\n用户请求：${content}`;
  }

  async executeTool(workspaceId: string, name: MainAgentToolName | "switch_mode" | "compress_project_history", args: Record<string, unknown>): Promise<unknown> {
    if (name === "switch_mode") {
      const roomId = requiredString(args.roomId, "roomId");
      const mode = requiredString(args.mode, "mode");
      return this.switchMode(roomId, mode, args.state as Record<string, unknown> | undefined);
    }
    if (name === "compress_project_history") {
      const projectId = requiredString(args.projectId, "projectId");
      return this.compressProjectHistory(projectId);
    }
    const permission = this.repository.getPrimaryAgentConfig(workspaceId)?.tools[name];
    if (permission === "deny") throw new ConflictError(`主 Agent 配置禁止使用工具：${name}`);
    if (name === "inspect_orchestration") {
      const runId = requiredString(args.runId, "runId");
      const run = this.repository.getOrchestrationRun(runId);
      if (run.workspaceId !== workspaceId) throw new ConflictError("编排运行不属于当前工作区");
      return { run, nodes: this.repository.listOrchestrationNodes(runId) };
    }
    if (name === "review_orchestration_node") {
      const nodeId = requiredString(args.nodeId, "nodeId");
      const node = this.repository.getOrchestrationNode(nodeId);
      const run = this.repository.getOrchestrationRun(node.runId);
      if (run.workspaceId !== workspaceId) throw new ConflictError("编排节点不属于当前工作区");
      const decision = requiredString(args.decision, "decision");
      const note = optionalString(args.note);
      if (decision === "retry") return this.repository.retryOrchestrationNode(nodeId, note);
      if (decision === "pass") return this.repository.updateOrchestrationNode(nodeId, { status: "completed", reviewStatus: "passed", result: note ?? node.result });
      if (decision === "fail") return this.repository.updateOrchestrationNode(nodeId, { status: "failed", reviewStatus: "failed", error: note ?? "主 Agent 审查未通过" });
      if (decision === "block") return this.repository.updateOrchestrationNode(nodeId, { status: "blocked", reviewStatus: "failed", error: note ?? "主 Agent 判定节点阻塞" });
      throw new ConflictError("节点审查决定必须是 pass、fail、retry 或 block");
    }
    if (name === "control_orchestration") {
      const runId = requiredString(args.runId, "runId");
      const run = this.repository.getOrchestrationRun(runId);
      if (run.workspaceId !== workspaceId) throw new ConflictError("编排运行不属于当前工作区");
      return this.repository.controlOrchestrationRun(runId, requiredString(args.action, "action") as "pause" | "resume" | "cancel");
    }
    if (name === "create_orchestration_node") {
      const runId = requiredString(args.runId, "runId");
      const run = this.repository.getOrchestrationRun(runId);
      if (run.workspaceId !== workspaceId) throw new ConflictError("编排运行不属于当前工作区");
      return this.repository.createOrchestrationNode({ runId, title: requiredString(args.title, "title"), description: optionalString(args.description), type: optionalString(args.type) as never, priority: typeof args.priority === "number" ? args.priority : 0, agentId: optionalString(args.agentId), dependencies: Array.isArray(args.dependencies) ? args.dependencies.filter((value): value is string => typeof value === "string") : [], parallel: Boolean(args.parallel), issueId: optionalString(args.issueId) });
    }
    if (!TOOL_NAMES.has(name)) throw new ConflictError(`不支持的主 Agent 工具：${name}`);
    if (name === "list_skills") return listProjectSkills();
    if (name === "read_skill") return readProjectSkill(requiredString(args.name, "name"));
    if (name === "inspect_task") {
      const taskId = requiredString(args.taskId, "taskId");
      const task = this.repository.getTask(taskId, true);
      const issue = this.repository.getIssue(task.issueId);
      if (issue.workspaceId !== workspaceId) throw new ConflictError("Task 不属于当前工作区");
      return { task, execution: this.repository.getExecutionRun(taskId) };
    }
    if (name === "inspect_project") {
      const projectId = requiredString(args.projectId, "projectId");
      const project = this.repository.getProject(projectId);
      if (project.workspaceId !== workspaceId) throw new ConflictError("项目不属于当前工作区");
      if (!project.sourcePath) return { project, preflight: null, files: [] };
      const preflight = await this.workflow.git.preflight(project.sourcePath);
      const files = await listProjectFiles(project.sourcePath);
      return { project, preflight, files };
    }
    if (name === "list_projects") return this.repository.listProjects(workspaceId);
    if (name === "list_agents") return this.repository.listAgents(workspaceId).map(({ runtimeConfig: _runtimeConfig, ...agent }) => agent);
    if (name === "list_issues") return this.repository.listIssues(workspaceId, { projectId: optionalString(args.projectId), status: optionalString(args.status), search: optionalString(args.search) }).slice(0, 100);
    if (name === "inspect_issue") {
      const issueId = requiredString(args.issueId, "issueId");
      const detail = this.repository.getIssueDetail(issueId);
      if (detail.issue.workspaceId !== workspaceId) throw new ConflictError("Issue 不属于当前工作区");
      return { detail, acceptance: this.repository.getIssueAcceptance(issueId) };
    }
    if (name === "create_project") return this.workflow.createProject({ workspaceId, mode: "create", title: requiredString(args.title, "title"), description: optionalString(args.description) });
    if (name === "load_project") return this.workflow.createProject({ workspaceId, mode: "load", sourcePath: requiredString(args.sourcePath, "sourcePath"), description: optionalString(args.description), initializeNonGit: Boolean(args.initializeNonGit) });
    if (name === "create_issue") {
      const assigneeId = optionalString(args.assigneeId);
      const issue = await this.workflow.createIssue(this.issueInput(workspaceId, { ...args, assigneeId: undefined }));
      if (assigneeId) {
        const runId = requiredString(args.runId, "runId");
        const agent = this.resolveAgent(workspaceId, assigneeId);
        const assigned = this.repository.updateIssue(issue.id, { assigneeId: agent.id });
        this.repository.createOrchestrationNode({ runId, issueId: assigned.id, title: `执行 Issue：${assigned.title}`, description: assigned.description ?? undefined, agentId: agent.id, type: "task", priority: 0 });
        return assigned;
      }
      return issue;
    }
    if (name === "update_issue") {
      const issueId = requiredString(args.issueId, "issueId");
      this.assertIssueWorkspace(issueId, workspaceId);
      const { issueId: _issueId, ...input } = args;
      return this.workflow.updateIssue(issueId, cleanObject(input));
    }
    if (name === "assign_issue") {
      const issueId = requiredString(args.issueId, "issueId");
      this.assertIssueWorkspace(issueId, workspaceId);
      const runId = requiredString(args.runId, "runId");
      const agent = this.resolveAgent(workspaceId, requiredString(args.agentId, "agentId"));
      return this.repository.createOrchestrationNode({ runId, issueId, title: `执行 Issue：${this.repository.getIssue(issueId).title}`, agentId: agent.id, type: "task", priority: 0 });
    }
    if (name === "message_agent") {
      const issueId = requiredString(args.issueId, "issueId");
      this.assertIssueWorkspace(issueId, workspaceId);
      const agent = this.resolveAgent(workspaceId, requiredString(args.agentId, "agentId"));
      const runId = requiredString(args.runId, "runId");
      return this.repository.createOrchestrationNode({ runId, issueId, title: `向 ${agent.name} 发送任务`, description: requiredString(args.content, "content"), agentId: agent.id, type: "task", priority: 0 });
    }
    if (name === "split_issue") {
      const parentIssueId = requiredString(args.parentIssueId, "parentIssueId");
      const parent = this.repository.getIssue(parentIssueId);
      if (parent.workspaceId !== workspaceId) throw new ConflictError("父 Issue 不属于当前工作区");
      if (!Array.isArray(args.issues) || !args.issues.length) throw new ConflictError("issues 至少需要一项");
      const created = [];
      for (const item of args.issues.slice(0, 12)) {
        const input = cleanObject(item) as Record<string, unknown>;
        const assigneeId = optionalString(input.assigneeId);
        const issue = await this.workflow.createIssue(this.issueInput(workspaceId, { ...input, assigneeId: undefined, projectId: input.projectId ?? parent.projectId, parentIssueId }));
        created.push(issue);
        if (assigneeId) {
          const runId = requiredString(args.runId, "runId");
          this.repository.createOrchestrationNode({ runId, issueId: issue.id, title: `执行 Issue：${issue.title}`, description: issue.description ?? undefined, agentId: this.resolveAgent(workspaceId, assigneeId).id, type: "task", priority: 0 });
        }
      }
      return created;
    }
    if (name === "accept_issue") {
      const issueId = requiredString(args.issueId, "issueId");
      this.assertIssueWorkspace(issueId, workspaceId);
      const results = Array.isArray(args.results) ? args.results as AcceptanceCriterionResult[] : undefined;
      return this.workflow.acceptIssue(issueId, optionalString(args.note), [], results);
    }
    const issueId = requiredString(args.issueId, "issueId");
    this.assertIssueWorkspace(issueId, workspaceId);
    return this.repository.rejectIssue(issueId, requiredString(args.feedback, "feedback"), Array.isArray(args.failedCriteria) ? args.failedCriteria as never[] : []);
  }

  /**
   * 切换聊天房间模式
   */
  async switchMode(roomId: string, mode: string, state?: Record<string, unknown>): Promise<unknown> {
    const room = this.repository.updateChatRoomMode(roomId, mode, state);
    return { ok: true, roomId: room.id, mode: room.mode, modeState: room.modeState };
  }

  /**
   * 压缩项目对话历史为摘要
   */
  async compressProjectHistory(projectId: string): Promise<unknown> {
    const room = this.repository.listChatRooms("").find((r) => r.projectId === projectId);
    if (!room) return { ok: false, error: "项目聊天室不存在" };
    const messages = this.repository.listChatMessages(room.id, 100);
    const summary = messages
      .filter((m) => m.authorType !== "system")
      .slice(-20)
      .map((m) => `${m.authorName}: ${m.content.slice(0, 200)}`)
      .join("\n");
    this.repository.saveProjectContext(projectId, summary, messages.length);
    return { ok: true, projectId, messageCount: messages.length, summaryLength: summary.length };
  }

  private issueInput(workspaceId: string, args: Record<string, unknown>): IssueCreateInput {
    const projectId = optionalString(args.projectId);
    const assigneeId = optionalString(args.assigneeId);
    return {
      workspaceId,
      title: requiredString(args.title, "title"),
      description: optionalString(args.description),
      projectId: projectId ? this.resolveProject(workspaceId, projectId).id : null,
      assigneeId: assigneeId ? this.resolveAgent(workspaceId, assigneeId).id : null,
      priority: args.priority as IssueCreateInput["priority"],
      status: args.status as IssueCreateInput["status"],
      executionMode: args.executionMode as IssueCreateInput["executionMode"],
      acceptanceCriteria: Array.isArray(args.acceptanceCriteria) ? args.acceptanceCriteria as IssueCreateInput["acceptanceCriteria"] : undefined,
      parentIssueId: optionalString(args.parentIssueId),
    };
  }

  private resolveProject(workspaceId: string, idOrTitle: string) {
    const project = this.repository.listProjects(workspaceId).find((item) => item.id === idOrTitle || item.title.toLowerCase() === idOrTitle.toLowerCase());
    if (!project) throw new ConflictError(`找不到项目：${idOrTitle}`);
    return project;
  }

  private resolveAgent(workspaceId: string, idOrName: string) {
    const agent = this.repository.listAgents(workspaceId).find((item) => item.id === idOrName || item.name.toLowerCase() === idOrName.toLowerCase());
    if (!agent) throw new ConflictError(`找不到 Agent：${idOrName}`);
    return agent;
  }

  private assertIssueWorkspace(issueId: string, workspaceId: string): void {
    if (this.repository.getIssue(issueId).workspaceId !== workspaceId) throw new ConflictError("Issue 不属于当前工作区");
  }
}

function isActionableRequest(content: string): boolean {
  return /(创建|实现|修复|开发|执行|规划|拆分|指派|检查|优化|测试|任务|需求|方案|安排|修改|重构|部署)/u.test(content);
}

function explicitProjectPath(content: string): string | null {
  const match = content.match(/\/(?:[^\s"'，。！？、；：()（）\u4e00-\u9fff]+\/)*[^\s"'，。！？、；：()（）\u4e00-\u9fff]+/u);
  if (!match) return null;
  const candidate = match[0].replace(/[.,，。！？、；：]+$/u, "");
  return existsSync(candidate) ? resolve(candidate) : candidate;
}

async function listProjectFiles(sourcePath: string): Promise<string[]> {
  const entries = await readdir(sourcePath, { withFileTypes: true });
  return entries.filter((entry) => ![".git", "node_modules", "dist", "build", ".venv"].includes(entry.name)).slice(0, 80).map((entry) => entry.name + (entry.isDirectory() ? "/" : ""));
}

export function createMainAgentRunner(modelCatalog: ProviderModelCatalog): MainAgentRunner {
  return async ({ agent, prompt, sessionId, workDir }) => {
    const provider = getProvider(agent.provider);
    const launch = modelCatalog.resolve(agent.provider, agent.model);
    const baseArgs: ExecuteContext = {
      prompt,
      workDir: workDir ?? process.cwd(),
      ...launch,
      permissionMode: agent.provider === "codex" ? "yolo" : "bypassPermissions",
      readOnly: true,
      extraArgs: agent.provider === "claude" ? ["--tools", ""] : [],
    };
    const run = async (sid: string | null): Promise<MainAgentModelResult> => {
      const command = provider.buildCommand({ ...baseArgs, sessionId: sid });
      const child = spawn(command.command, command.args, { cwd: command.cwd, stdio: ["ignore", "pipe", "pipe"] });
      const reader = child.stdout ? createInterface({ input: child.stdout }) : null;
      let text = "";
      let nextSessionId = sid;
      let stderr = "";
      reader?.on("line", (line) => {
        if (!line.trim()) return;
        try {
          for (const event of provider.parseLine(line)) {
            if (event.type === "message_chunk" && typeof event.payload.text === "string") text = mergeProviderText(text, event.payload.text);
            if (typeof event.payload.session_id === "string") nextSessionId = event.payload.session_id;
          }
        } catch { /* raw provider diagnostics are surfaced through stderr/exit status */ }
      });
      child.stderr?.on("data", (chunk) => { stderr = (stderr + String(chunk)).slice(-8000); });
      const code = await new Promise<number | null>((resolve, reject) => { child.once("error", reject); child.once("close", resolve); });
      reader?.close();
      if (code !== 0) throw new Error(stderr.trim() || `主 Agent 进程退出，状态码 ${code}`);
      if (!text.trim()) throw new Error("主 Agent 没有返回内容");
      return { text: text.trim(), sessionId: nextSessionId };
    };
    if (!sessionId) return run(null);
    try {
      return await run(sessionId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/session|conversation|resume|not found|找不到|不存在/i.test(message)) throw error;
      return run(null);
    }
  };
}

export function parsePlannedResponse(text: string): PlannedResponse {
  const longcat = parseLongcatToolCalls(text);
  if (longcat) return longcat;
  const candidates = [text.trim(), text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]?.trim(), text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)].filter(Boolean) as string[];
  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate) as Record<string, unknown>;
      const tools = Array.isArray(value.tools) ? value.tools.flatMap((item) => {
        const record = cleanObject(item);
        const name = String(record.name ?? "") as MainAgentToolName;
        return TOOL_NAMES.has(name) ? [{ name, arguments: cleanObject(record.arguments) }] : [];
      }) : [];
      return { message: typeof value.message === "string" ? value.message : "", tools };
    } catch { /* try the next candidate */ }
  }
  return { message: text.trim(), tools: [] };
}

function parseLongcatToolCalls(text: string): PlannedResponse | null {
  const pattern = /<longcat_tool_call>\s*([\s\S]*?)\s*<\/longcat_tool_call>/gi;
  const tools: PlannedTool[] = [];
  let found = false;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    found = true;
    const inner = match[1] ?? "";
    const name = String(inner.match(/^([^\s<]+)/)?.[1] ?? "").toLowerCase().replace(/[^a-z0-9_]+/g, "_");
    const args: Record<string, unknown> = {};
    const argPattern = /<longcat_arg_key>\s*([\s\S]*?)\s*<\/longcat_arg_key>\s*<longcat_arg_value>\s*([\s\S]*?)\s*<\/longcat_arg_value>/gi;
    let argMatch: RegExpExecArray | null;
    while ((argMatch = argPattern.exec(inner)) !== null) args[(argMatch[1] ?? "").trim()] = (argMatch[2] ?? "").trim();
    if (TOOL_NAMES.has(name as MainAgentToolName)) tools.push({ name: name as MainAgentToolName, arguments: args });
  }
  if (!found) return null;
  const message = text.replace(pattern, "").replace(/\s+/g, " ").trim();
  return { message: message || (tools.length ? "主 Agent 正在执行受控工具。" : "主 Agent 请求了不受支持的工具，已阻止执行。"), tools };
}

function mergeProviderText(current: string, incoming: string): string {
  if (!current) return incoming;
  if (incoming === current || current.endsWith(incoming)) return current;
  if (incoming.startsWith(current)) return incoming;
  return current + incoming;
}

function cleanObject(value: unknown): Record<string, any> { return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : {}; }
function optionalString(value: unknown): string | undefined { return typeof value === "string" && value.trim() ? value.trim() : undefined; }
function requiredString(value: unknown, field: string): string { const result = optionalString(value); if (!result) throw new ConflictError(`缺少参数 ${field}`); return result; }

type ProjectSkill = { name: string; source: string; description: string };

async function listProjectSkills(): Promise<ProjectSkill[]> {
  const roots = [resolve(process.cwd(), ".agents/skills"), resolve(process.cwd(), ".claude/skills")];
  const result: ProjectSkill[] = [];
  for (const root of roots) {
    let entries;
    try { entries = await readdir(root, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillPath = resolve(root, entry.name, "SKILL.md");
      try {
        const text = await readFile(skillPath, "utf8");
        const description = text.match(/^description:\s*(.+)$/m)?.[1]?.trim() ?? "项目 Skill";
        result.push({ name: entry.name, source: relative(process.cwd(), skillPath), description });
      } catch { /* ignore incomplete skill folders */ }
    }
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}

async function readProjectSkill(name: string): Promise<{ name: string; source: string; content: string }> {
  if (!/^[a-zA-Z0-9._-]+$/.test(name)) throw new ConflictError("Skill 名称无效");
  const roots = [resolve(process.cwd(), ".agents/skills"), resolve(process.cwd(), ".claude/skills")];
  for (const root of roots) {
    const skillPath = resolve(root, name, "SKILL.md");
    if (!relative(root, skillPath).startsWith(`..${sep}`)) {
      try { return { name, source: relative(process.cwd(), skillPath), content: await readFile(skillPath, "utf8") }; } catch { /* try next root */ }
    }
  }
  throw new ConflictError(`找不到 Skill：${name}`);
}
