import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "./render.js";
import { makeAgent, makeChatMessage, makeChatToolCall, makeIssue, makeProject, makeTask } from "./fixtures.js";
import { __resetStores, __seedAgents, __seedChatMessages, __seedIssues, __seedProjects, __seedTasks } from "./handlers.js";

describe("项目多 Agent 聊天室", () => {
  it("renders the persistent workspace lobby empty state", async () => {
    __resetStores();
    renderApp({ route: "/" });
    expect(await screen.findByRole("heading", { name: "让 Agents 在同一条对话里协作" })).toBeInTheDocument();
    expect(screen.getByLabelText("选择聊天室")).toHaveTextContent("工作区大厅");
  });

  it("uses one consistent room menu for the lobby and projects", async () => {
    __resetStores();
    __seedProjects([makeProject({ id: "project-room", title: "界面项目", baseBranch: "main" })]);
    const user = userEvent.setup();
    renderApp({ route: "/" });
    await user.click(await screen.findByLabelText("选择聊天室"));
    const menu = screen.getByRole("menu");
    expect(within(menu).getByText("工作区")).toBeInTheDocument();
    expect(within(menu).getByText("项目")).toBeInTheDocument();
    await user.click(within(menu).getByText("界面项目"));
    await waitFor(() => expect(screen.getByLabelText("选择聊天室")).toHaveTextContent("界面项目"));
  });

  it("offers Agent hints from @ while keeping routing automatic", async () => {
    __resetStores();
    __seedProjects([makeProject({ id: "project-room", title: "界面项目", baseBranch: "main" })]);
    __seedAgents([makeAgent({ id: "available-agent", name: "可用 Agent", taskAffinity: "界面检查", isPrimary: true })]);
    const user = userEvent.setup();
    renderApp({ route: "/?roomId=project-project-room" });
    const input = await screen.findByLabelText("发送聊天室消息");
    await user.type(input, "@");
    const option = (await screen.findAllByRole("option", { name: /可用 Agent/ })).find((element) => element.tagName === "BUTTON");
    if (!option) throw new Error("Agent 提及建议未出现");
    expect(option).toHaveTextContent("界面检查");
    await user.click(option);
    await user.type(input, "请检查页面");
    await user.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(input).toHaveValue(""));
  });

  it("inserts a visible colored action shortcut and expands it only when sending", async () => {
    __resetStores();
    __seedAgents([makeAgent({ id: "primary-agent", name: "主 Agent", isPrimary: true })]);
    const user = userEvent.setup();
    renderApp({ route: "/" });
    const input = await screen.findByLabelText("发送聊天室消息");
    await user.type(input, "/");
    await user.click(await screen.findByRole("option", { name: /查看状态/ }));
    expect(input).toHaveValue("/查看状态 ");
    expect(document.querySelector(".shortcut-token.action")).toHaveTextContent("/查看状态");
    await user.click(screen.getByRole("button", { name: "发送" }));
    expect(await screen.findByText("检查当前项目状态和需要关注的问题")).toBeInTheDocument();
  });

  it("treats a selected shortcut as one atomic editable token", async () => {
    __resetStores();
    const user = userEvent.setup();
    renderApp({ route: "/" });
    const input = await screen.findByLabelText("发送聊天室消息");
    await user.type(input, "/");
    await user.click(await screen.findByRole("option", { name: /查看状态/ }));
    await user.keyboard("{Backspace}");
    expect(input).toHaveValue("");
    expect(document.querySelector(".shortcut-token")).not.toBeInTheDocument();
  });

  it("keeps an Issue reference inline without showing a persistent context chip", async () => {
    __resetStores();
    __seedIssues([makeIssue({ id: "issue-reference", title: "修复输入框" })]);
    const user = userEvent.setup();
    renderApp({ route: "/" });
    const input = await screen.findByLabelText("发送聊天室消息");
    await user.type(input, "#");
    await user.click(await screen.findByRole("option", { name: /修复输入框/ }));
    expect(input).toHaveValue("#修复输入框 ");
    expect(document.querySelector(".shortcut-token.issue")).toHaveTextContent("#修复输入框");
    expect(screen.queryByLabelText("移除 Issue 上下文")).not.toBeInTheDocument();
  });

  it("renders public Agent conversation and tools without a dashboard side panel", async () => {
    __resetStores();
    const agent = makeAgent({ id: "builder", name: "实现 Agent" });
    __seedAgents([agent]);
    __seedChatMessages([
      makeChatMessage({ sequence: 1, authorType: "user", authorAgentId: null, authorName: "你", content: "检查项目", tools: [] }),
      makeChatMessage({ sequence: 2, authorAgentId: agent.id, authorName: agent.name, content: "项目状态正常。", tools: [makeChatToolCall({ name: "list_projects", result: [{ title: "AgentForge" }] })] }),
    ]);
    __seedTasks([makeTask({ issueTitle: "正在实现", status: "running", agentName: "builder" }), makeTask({ issueTitle: "构建失败", status: "failed", error: "test failed" })]);
    renderApp({ route: "/" });
    expect(await screen.findByText("项目状态正常。")).toBeInTheDocument();
    expect(screen.getByText("查看项目")).toBeInTheDocument();
    expect(screen.queryByText("当前运行与异常")).not.toBeInTheDocument();
    expect(screen.queryByText("正在实现")).not.toBeInTheDocument();
    expect(screen.queryByText("构建失败")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("切换会话模式")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("选择响应 Agent")).not.toBeInTheDocument();
  });

  it("explains tool requests and results before exposing raw interface data", async () => {
    __resetStores();
    __seedChatMessages([makeChatMessage({ sequence: 1, authorName: "主 Agent", content: "已读取项目。", tools: [makeChatToolCall({ name: "list_projects", arguments: { workspaceId: "workspace-1" }, result: [{ id: "project-1", title: "AgentForge" }] })] })]);
    renderApp({ route: "/" });
    expect(await screen.findByText("读取当前工作区的项目清单和 Git 状态。")).toBeInTheDocument();
    expect(screen.getByText("请求")).toBeInTheDocument();
    expect(screen.getByText("返回")).toBeInTheDocument();
    expect(screen.getByText("共 1 项")).toBeInTheDocument();
    expect(screen.getByText("查看原始接口数据")).toBeInTheDocument();
  });

  it("renders Longcat XML tool calls as collapsed tool cards", async () => {
    __resetStores();
    const agent = makeAgent({ id: "longcat", name: "longcat" });
    const rawToolCall = '<longcat_tool_call>Bash <longcat_arg_key>command</longcat_arg_key> <longcat_arg_value>git branch -a | grep -E "0070701d|c27553e3" || echo "No matching branches found"</longcat_arg_value> <longcat_arg_key>description</longcat_arg_key> <longcat_arg_value>Check if work branches for the two issues still exist</longcat_arg_value> </longcat_tool_call>';
    __seedAgents([agent]);
    __seedChatMessages([makeChatMessage({ sequence: 1, authorAgentId: agent.id, authorName: agent.name, content: rawToolCall })]);
    renderApp({ route: "/" });
    const toolCard = await screen.findByText("Bash");
    expect(toolCard.closest("details")).toHaveClass("inline-tool-call");
    expect(screen.getAllByText(/git branch -a \| grep/).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Check if work branches for the two issues still exist").some((element) => element.closest("details")?.open)).toBe(false);
    expect(screen.queryByText(/<longcat_tool_call>/)).not.toBeInTheDocument();
  });

  it("keeps short and long messages in the same semantic conversation flow", async () => {
    __resetStores();
    const agent = makeAgent({ id: "builder", name: "实现 Agent" });
    __seedAgents([agent]);
    __seedChatMessages([
      makeChatMessage({ sequence: 1, authorType: "user", authorAgentId: null, authorName: "你", content: "当前 Issue" }),
      makeChatMessage({ sequence: 2, authorAgentId: agent.id, authorName: agent.name, content: "## 当前状态\n\n项目可以继续执行。\n\n```sh\npnpm test\n```" }),
    ]);
    renderApp({ route: "/" });
    const userMessage = await screen.findByText("当前 Issue");
    expect(userMessage.closest("article")).toHaveClass("main-agent-message", "user");
    expect(screen.getByRole("heading", { name: "当前状态" })).toBeInTheDocument();
    expect(screen.getByText("pnpm test")).toBeInTheDocument();
  });

  it("shows the user message immediately and routes with an explicit mention", async () => {
    __resetStores();
    __seedAgents([makeAgent({ id: "builder", name: "实现 Agent", isPrimary: true })]);
    const user = userEvent.setup();
    renderApp({ route: "/" });
    const input = await screen.findByLabelText("发送聊天室消息");
    await user.type(input, "创建一个新项目");
    await user.click(screen.getByRole("button", { name: "发送" }));
    expect(input).toHaveValue("");
    expect(screen.getByText("创建一个新项目")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("已通过聊天室工具处理。")).toBeInTheDocument());
  });

  it("preserves the selected order for multiple Agent mentions", async () => {
    __resetStores();
    __seedAgents([makeAgent({ id: "planner", name: "规划 Agent" }), makeAgent({ id: "builder", name: "实现 Agent" })]);
    const user = userEvent.setup();
    renderApp({ route: "/" });
    const input = await screen.findByLabelText("发送聊天室消息");
    await user.type(input, "@");
    await user.click(await screen.findByRole("option", { name: /规划 Agent/ }));
    await user.type(input, "@");
    await user.click(await screen.findByRole("option", { name: /实现 Agent/ }));
    expect(input).toHaveValue("@规划 Agent @实现 Agent ");
  });

  it("does not dispatch a removed stale mention", async () => {
    __resetStores();
    __seedAgents([makeAgent({ id: "planner", name: "规划 Agent" }), makeAgent({ id: "builder", name: "实现 Agent" })]);
    const user = userEvent.setup();
    renderApp({ route: "/" });
    const input = await screen.findByLabelText("发送聊天室消息");
    await user.type(input, "@");
    await user.click(await screen.findByRole("option", { name: /规划 Agent/ }));
    await user.clear(input);
    await user.type(input, "@");
    await user.click(await screen.findByRole("option", { name: /实现 Agent/ }));
    expect(input).toHaveValue("@实现 Agent ");
  });

  it("keeps the overview focused on the Agent workbench", async () => {
    __resetStores();
    renderApp({ route: "/" });
    expect(await screen.findByRole("heading", { name: "让 Agents 在同一条对话里协作" })).toBeInTheDocument();
    expect(screen.queryByText("当前没有 Agent 在运行")).not.toBeInTheDocument();
    expect(screen.queryByText("没有需要处理的异常")).not.toBeInTheDocument();
  });
});
