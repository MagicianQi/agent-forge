import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "./render.js";
import { makeAgent, makeChatMessage, makeChatToolCall, makeProject, makeTask } from "./fixtures.js";
import { __resetStores, __seedAgents, __seedChatMessages, __seedProjects, __seedTasks } from "./handlers.js";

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

  it("offers every available workspace Agent from @ and joins project members on send", async () => {
    __resetStores();
    __seedProjects([makeProject({ id: "project-room", title: "界面项目", baseBranch: "main" })]);
    __seedAgents([makeAgent({ id: "available-agent", name: "可用 Agent", taskAffinity: "界面检查" })]);
    const user = userEvent.setup();
    renderApp({ route: "/?roomId=project-project-room" });
    expect(await screen.findByRole("button", { name: "成员 0" })).toBeInTheDocument();
    const input = screen.getByLabelText("发送聊天室消息");
    await user.type(input, "@");
    const option = await screen.findByRole("option", { name: /可用 Agent/ });
    expect(option).toHaveTextContent("加入项目");
    await user.click(option);
    await user.type(input, "@");
    expect(await screen.findByRole("option", { name: /可用 Agent/ })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.type(input, "请检查页面");
    await user.click(screen.getByRole("button", { name: "发送" }));
    expect(await screen.findByRole("button", { name: "成员 1" })).toBeInTheDocument();
  });

  it("renders public Agent conversation, tools, and global runtime", async () => {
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
    expect(screen.getByText("正在实现")).toBeInTheDocument();
    expect(screen.getByText("构建失败")).toBeInTheDocument();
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
    __seedAgents([makeAgent({ id: "builder", name: "实现 Agent" })]);
    const user = userEvent.setup();
    renderApp({ route: "/" });
    await user.click(await screen.findByLabelText("选择响应 Agent"));
    await user.click(screen.getByRole("menuitem", { name: /实现 Agent/ }));
    const input = screen.getByLabelText("发送聊天室消息");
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
    expect(screen.getByText("将按消息顺序接力 2 位 Agent")).toBeInTheDocument();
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
    expect(screen.getByText("由 实现 Agent 响应")).toBeInTheDocument();
    expect(screen.queryByText(/接力 2 位/)).not.toBeInTheDocument();
  });

  it("keeps the runtime empty states explicit", async () => {
    __resetStores();
    renderApp({ route: "/" });
    expect(await screen.findByText("当前没有 Agent 在运行")).toBeInTheDocument();
    expect(screen.getByText("没有需要处理的异常")).toBeInTheDocument();
  });
});
