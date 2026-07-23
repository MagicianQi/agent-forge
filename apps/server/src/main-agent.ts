import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { getProvider } from "@agentforge/providers";
import { AgentForgeRepository, ConflictError } from "@agentforge/db";
import type { AcceptanceCriterionResult, Agent, IssueCreateInput, MainAgentToolName, MainAgentTurn } from "@agentforge/shared";
import type { ProviderModelCatalog } from "./model-catalog.js";
import type { AgentForgeWorkflow } from "./workflow.js";

export interface MainAgentModelRequest { agent: Agent; prompt: string; sessionId: string | null; workDir?: string }
export interface MainAgentModelResult { text: string; sessionId: string | null }
export type MainAgentRunner = (request: MainAgentModelRequest) => Promise<MainAgentModelResult>;

type PlannedTool = { name: MainAgentToolName; arguments: Record<string, unknown> };
type PlannedResponse = { message: string; tools: PlannedTool[] };

const TOOL_NAMES = new Set<MainAgentToolName>([
  "list_projects", "list_issues", "list_agents", "inspect_issue", "create_project", "load_project",
  "create_issue", "update_issue", "assign_issue", "message_agent", "split_issue", "accept_issue", "reject_issue",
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
    this.emit("main_agent.message.started", { workspaceId, userMessageId: user.id, messageId: assistantPending.id });
    let sessionId = this.repository.latestMainAgentSession(workspaceId, agent.id);
    let finalText = "";
    let prompt = this.initialPrompt(workspaceId, content);

    try {
      for (let round = 0; round < 4; round += 1) {
        const response = await this.runner({ agent, prompt, sessionId });
        sessionId = response.sessionId ?? sessionId;
        const planned = parsePlannedResponse(response.text);
        finalText = planned.message || finalText || response.text;
        if (!planned.tools.length) break;

        const results: Array<{ name: string; ok: boolean; result: unknown }> = [];
        for (const plannedTool of planned.tools.slice(0, 8)) {
          const call = this.repository.createMainAgentToolCall(assistantPending.id, plannedTool.name, plannedTool.arguments);
          this.emit("main_agent.tool.started", { workspaceId, messageId: assistantPending.id, toolCallId: call.id, name: plannedTool.name });
          try {
            const result = await this.executeTool(workspaceId, plannedTool.name, plannedTool.arguments);
            this.repository.completeMainAgentToolCall(call.id, result);
            results.push({ name: plannedTool.name, ok: true, result });
            this.emit("main_agent.tool.completed", { workspaceId, messageId: assistantPending.id, toolCallId: call.id, name: plannedTool.name });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.repository.completeMainAgentToolCall(call.id, { error: message }, true);
            results.push({ name: plannedTool.name, ok: false, result: { error: message } });
            this.emit("main_agent.tool.failed", { workspaceId, messageId: assistantPending.id, toolCallId: call.id, name: plannedTool.name, error: message });
          }
        }
        prompt = `以下是你刚才请求的 AgentForge 工具执行结果：\n${JSON.stringify(results)}\n\n请根据结果继续处理。若目标已完成，请给出清晰简短的最终答复并将 tools 设为空数组；若必须继续调用工具，可再给出 tools。仍然只输出约定的 JSON。`;
      }
      const assistant = this.repository.completeMainAgentMessage(assistantPending.id, finalText || "操作已处理。", sessionId);
      this.emit("main_agent.message.completed", { workspaceId, messageId: assistant.id });
      return { user, assistant };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const assistant = this.repository.completeMainAgentMessage(assistantPending.id, finalText || `执行失败：${message}`, sessionId, message);
      this.emit("main_agent.message.failed", { workspaceId, messageId: assistant.id, error: message });
      return { user, assistant };
    } finally {
      this.activeWorkspaces.delete(workspaceId);
    }
  }

  private initialPrompt(workspaceId: string, content: string): string {
    const projects = this.repository.listProjects(workspaceId).map((project) => ({ id: project.id, title: project.title, path: project.sourcePath, status: project.status }));
    const agents = this.repository.listAgents(workspaceId).map((agent) => ({ id: agent.id, name: agent.name, provider: agent.provider, model: agent.model, status: agent.status, isPrimary: agent.isPrimary }));
    const issues = this.repository.listIssues(workspaceId).slice(0, 80).map((issue) => ({ id: issue.id, title: issue.title, projectId: issue.projectId, status: issue.status, priority: issue.priority, assigneeId: issue.assigneeId, mode: issue.executionMode }));
    const history = this.repository.getMainAgentWorkspace(workspaceId, 20).messages.slice(0, -1).map((message) => ({ role: message.role, content: message.content })).slice(-12);
    return `你是 AgentForge 的主 Agent，是用户管理本地项目和其他 Agent 的唯一对话入口。你不能直接修改 AgentForge 数据库，必须使用下列受控工具。\n\n` +
      `输出必须是一个 JSON 对象，不要使用 Markdown 围栏：{"message":"给用户看的简短说明","tools":[{"name":"工具名","arguments":{}}]}。不需要工具时 tools 为空数组。先查询再操作；不要猜测 ID。一次最多 8 个工具。\n\n` +
      `工具：\n` +
      `- list_projects {}\n- list_issues {projectId?,status?,search?}\n- list_agents {}\n- inspect_issue {issueId}\n` +
      `- create_project {title,description?}\n- load_project {sourcePath,description?,initializeNonGit?}\n` +
      `- create_issue {projectId?,title,description?,priority?,executionMode?,assigneeId?,acceptanceCriteria?}\n` +
      `- update_issue {issueId,title?,description?,priority?,status?,executionMode?}\n- assign_issue {issueId,agentId}\n` +
      `- message_agent {issueId,agentId,content}：向负责该 Issue 的 Agent 发送补充指令；执行前会进入初始提示，执行中会在当前步骤结束后续接同一 session，执行后会创建续接执行。\n` +
      `- split_issue {parentIssueId,issues:[{title,description?,priority?,executionMode?,assigneeId?,acceptanceCriteria?}]}\n` +
      `- accept_issue {issueId,note?,results?:[{criterion:{text,type},passed,evidenceIds,note}]}\n- reject_issue {issueId,feedback,failedCriteria?}\n\n` +
      `当前项目：${JSON.stringify(projects)}\n当前 Agents：${JSON.stringify(agents)}\n当前 Issues：${JSON.stringify(issues)}\n最近对话：${JSON.stringify(history)}\n\n用户请求：${content}`;
  }

  async executeTool(workspaceId: string, name: MainAgentToolName, args: Record<string, unknown>): Promise<unknown> {
    if (!TOOL_NAMES.has(name)) throw new ConflictError(`不支持的主 Agent 工具：${name}`);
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
    if (name === "create_issue") return this.workflow.createIssue(this.issueInput(workspaceId, args));
    if (name === "update_issue") {
      const issueId = requiredString(args.issueId, "issueId");
      this.assertIssueWorkspace(issueId, workspaceId);
      const { issueId: _issueId, ...input } = args;
      return this.workflow.updateIssue(issueId, cleanObject(input));
    }
    if (name === "assign_issue") {
      const issueId = requiredString(args.issueId, "issueId");
      this.assertIssueWorkspace(issueId, workspaceId);
      return this.workflow.updateIssue(issueId, { assigneeId: this.resolveAgent(workspaceId, requiredString(args.agentId, "agentId")).id });
    }
    if (name === "message_agent") {
      const issueId = requiredString(args.issueId, "issueId");
      this.assertIssueWorkspace(issueId, workspaceId);
      const agent = this.resolveAgent(workspaceId, requiredString(args.agentId, "agentId"));
      return this.repository.createAgentConversationMessage(workspaceId, agent.id, issueId, requiredString(args.content, "content"));
    }
    if (name === "split_issue") {
      const parentIssueId = requiredString(args.parentIssueId, "parentIssueId");
      const parent = this.repository.getIssue(parentIssueId);
      if (parent.workspaceId !== workspaceId) throw new ConflictError("父 Issue 不属于当前工作区");
      if (!Array.isArray(args.issues) || !args.issues.length) throw new ConflictError("issues 至少需要一项");
      const created = [];
      for (const item of args.issues.slice(0, 12)) {
        const input = cleanObject(item) as Record<string, unknown>;
        created.push(await this.workflow.createIssue(this.issueInput(workspaceId, { ...input, projectId: input.projectId ?? parent.projectId, parentIssueId })));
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

export function createMainAgentRunner(modelCatalog: ProviderModelCatalog): MainAgentRunner {
  return async ({ agent, prompt, sessionId, workDir }) => {
    const provider = getProvider(agent.provider);
    const launch = modelCatalog.resolve(agent.provider, agent.model);
    const command = provider.buildCommand({
      prompt,
      sessionId,
      workDir: workDir ?? process.cwd(),
      ...launch,
      permissionMode: agent.provider === "codex" ? "yolo" : "bypassPermissions",
      readOnly: true,
      extraArgs: agent.provider === "claude" ? ["--tools", ""] : [],
    });
    const child = spawn(command.command, command.args, { cwd: command.cwd, stdio: ["ignore", "pipe", "pipe"] });
    const reader = child.stdout ? createInterface({ input: child.stdout }) : null;
    let text = "";
    let nextSessionId = sessionId;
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
}

export function parsePlannedResponse(text: string): PlannedResponse {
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

function mergeProviderText(current: string, incoming: string): string {
  if (!current) return incoming;
  if (incoming === current || current.endsWith(incoming)) return current;
  if (incoming.startsWith(current)) return incoming;
  return current + incoming;
}

function cleanObject(value: unknown): Record<string, any> { return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : {}; }
function optionalString(value: unknown): string | undefined { return typeof value === "string" && value.trim() ? value.trim() : undefined; }
function requiredString(value: unknown, field: string): string { const result = optionalString(value); if (!result) throw new ConflictError(`缺少参数 ${field}`); return result; }
