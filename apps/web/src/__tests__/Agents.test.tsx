import { describe, it, expect } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "./render.js";
import { makeAgent, makeAgentSessionSummary } from "./fixtures.js";
import { __resetStores, __seedAgents, __seedAgentSessions } from "./handlers.js";

describe("Agents", () => {
  it("renders agent list", async () => {
    __resetStores();
    __seedAgents([makeAgent({ name: "builder" }), makeAgent({ name: "reviewer" })]);
    renderApp({ route: "/agents" });
    expect(await screen.findByText("builder")).toBeInTheDocument();
    expect(screen.getByText("reviewer")).toBeInTheDocument();
  });

  it("navigates to agent detail", async () => {
    __resetStores();
    const agent = makeAgent({ id: "agent-1", name: "详情Agent" });
    __seedAgents([agent]);
    __seedAgentSessions(agent.id, { items: [], total: 0, limit: 20, offset: 0, hasMore: false, stats: { totalSessions: 0, totalTasks: 0, successfulTasks: 0, greetingCount: 0, successfulGreetings: 0, successRate: 0, toolCallCount: 0 } });
    const user = userEvent.setup();
    renderApp({ route: "/agents" });
    await screen.findByText("详情Agent");
    await user.click(screen.getByText("查看详情"));
    expect(await screen.findByText("会话")).toBeInTheDocument();
  });

  it("tests agent", async () => {
    __resetStores();
    const agent = makeAgent({ id: "agent-1", name: "测试Agent" });
    __seedAgents([agent]);
    const user = userEvent.setup();
    renderApp({ route: "/agents" });
    await screen.findByText("测试Agent");
    await user.click(screen.getByText(/打招呼测试/));
    expect(await screen.findByText(/测试成功/)).toBeInTheDocument();
  });

  it("switches to deleted view", async () => {
    __resetStores();
    __seedAgents([makeAgent({ name: "已删除的Agent", deletedAt: "2026-07-21T09:00:00.000Z" })]);
    const user = userEvent.setup();
    renderApp({ route: "/agents" });
    // Initially shows empty (no active agents)
    await screen.findByText(/创建第一个 Agent/);
    await user.click(screen.getByText("已删除"));
    // After switching to deleted view, the deleted agent appears
    expect(await screen.findByText(/已删除的Agent/)).toBeInTheDocument();
  });

  it("opens create agent dialog", async () => {
    __resetStores();
    __seedAgents([]);
    const user = userEvent.setup();
    renderApp({ route: "/agents" });
    const newAgentBtn = screen.getAllByRole("button").find((b) => b.textContent?.includes("新建 Agent"))!;
    await user.click(newAgentBtn);
    expect(await screen.findByText(/新建 Agent/)).toBeInTheDocument();
  });

  it("shows agent detail with sessions", async () => {
    __resetStores();
    const agent = makeAgent({ id: "agent-1", name: "会话Agent" });
    __seedAgents([agent]);
    __seedAgentSessions(agent.id, { items: [makeAgentSessionSummary({ sessionKey: "sess-1", issueTitle: "任务1", status: "completed" })], total: 1, limit: 20, offset: 0, hasMore: false, stats: { totalSessions: 1, totalTasks: 1, successfulTasks: 1, greetingCount: 0, successfulGreetings: 0, successRate: 100, toolCallCount: 5 } });
    const user = userEvent.setup();
    renderApp({ route: "/agents" });
    await screen.findByText("会话Agent");
    await user.click(screen.getByText("查看详情"));
    expect(await screen.findByText("任务1")).toBeInTheDocument();
  });

  it("shows deleted agent readonly actions", async () => {
    __resetStores();
    const agent = makeAgent({ id: "agent-1", name: "已删除Agent", deletedAt: "2026-07-21T09:00:00.000Z" });
    __seedAgents([agent]);
    __seedAgentSessions(agent.id, { items: [], total: 0, limit: 20, offset: 0, hasMore: false, stats: { totalSessions: 0, totalTasks: 0, successfulTasks: 0, greetingCount: 0, successfulGreetings: 0, successRate: 0, toolCallCount: 0 } });
    renderApp({ route: "/agents/agent-1" });
    expect(await screen.findByText(/恢复/)).toBeInTheDocument();
    expect(screen.getByText(/彻底删除/)).toBeInTheDocument();
  });
});
