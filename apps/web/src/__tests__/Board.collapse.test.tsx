import { describe, it, expect } from "vitest";
import { screen } from "@testing-library/react";
import { renderApp } from "./render.js";
import { makeIssue } from "./fixtures.js";
import { __resetStores, __seedIssues } from "./handlers.js";

function makeIssues(count: number, status: "todo" | "in_progress" = "todo") {
  return Array.from({ length: count }, (_, i) => makeIssue({ id: `${status}-issue-${i}`, title: `${status} Issue ${i + 1}`, status }));
}

describe("Board Column Scrolling", () => {
  it("shows empty columns without expansion controls", async () => {
    __resetStores();
    __seedIssues([]);
    renderApp({ route: "/issues" });
    expect(await screen.findAllByText("拖动 Issue 到这里")).toHaveLength(5);
    expect(screen.queryByRole("button", { name: /查看其余|收起至/ })).not.toBeInTheDocument();
  });

  it("shows a single card", async () => {
    __resetStores();
    __seedIssues(makeIssues(1, "todo"));
    renderApp({ route: "/issues" });
    expect(await screen.findByText("todo Issue 1")).toBeInTheDocument();
  });

  it("shows five cards without expansion controls", async () => {
    __resetStores();
    __seedIssues(makeIssues(5, "todo"));
    renderApp({ route: "/issues" });
    expect(await screen.findByText("todo Issue 1")).toBeInTheDocument();
    expect(screen.getByText("todo Issue 5")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /查看其余|收起至/ })).not.toBeInTheDocument();
  });

  it("shows description, execution mode, project and schedule metadata", async () => {
    __resetStores();
    __seedIssues([makeIssue({ title: "丰富信息卡片", description: "这是卡片上的任务摘要", projectTitle: "AgentForge", executionMode: "read_only", dueDate: "2026-08-01" })]);
    renderApp({ route: "/issues" });
    expect(await screen.findByText("丰富信息卡片")).toBeInTheDocument();
    expect(screen.getByText("这是卡片上的任务摘要")).toBeInTheDocument();
    expect(screen.getByText("只读")).toBeInTheDocument();
    expect(screen.getByTitle("AgentForge")).toBeInTheDocument();
    expect(screen.getByText(/截止 8\/1/)).toBeInTheDocument();
  });

  it("keeps cards beyond the fifth rendered for native column scrolling", async () => {
    __resetStores();
    __seedIssues(makeIssues(8, "todo"));
    renderApp({ route: "/issues" });
    expect(await screen.findByText("todo Issue 1")).toBeInTheDocument();
    expect(screen.getByText("todo Issue 8")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /查看其余|收起至/ })).not.toBeInTheDocument();
  });

  it("renders every column independently", async () => {
    __resetStores();
    __seedIssues([...makeIssues(6, "todo"), ...makeIssues(2, "in_progress")]);
    renderApp({ route: "/issues" });
    expect(await screen.findByText("todo Issue 6")).toBeInTheDocument();
    expect(screen.getByText("in_progress Issue 2")).toBeInTheDocument();
  });
});
