import { describe, it, expect } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "./render.js";
import { makeIssue, makeAgent, makeProject } from "./fixtures.js";
import { __resetStores, __seedIssues, __seedAgents, __seedProjects } from "./handlers.js";

describe("Issues List", () => {
  it("renders board view by default", async () => {
    __resetStores();
    __seedIssues([makeIssue({ status: "todo" }), makeIssue({ status: "in_progress" })]);
    renderApp({ route: "/issues" });
    expect(await screen.findByText("待办")).toBeInTheDocument();
    expect(screen.getByText("进行中")).toBeInTheDocument();
  });

  it("toggles to list view", async () => {
    __resetStores();
    __seedIssues([makeIssue({ title: "列表项", status: "todo" })]);
    const user = userEvent.setup();
    renderApp({ route: "/issues" });
    expect(await screen.findByText("列表项")).toBeInTheDocument();
    await user.click(screen.getByText("列表"));
    // In list view the title is still visible
    expect(await screen.findByText("列表项")).toBeInTheDocument();
  });

  it("switches to deleted view", async () => {
    __resetStores();
    __seedIssues([makeIssue({ title: "已删除项", deletedAt: "2026-07-21T09:00:00.000Z" })]);
    const user = userEvent.setup();
    renderApp({ route: "/issues" });
    await screen.findByText("待办");
    await user.click(screen.getByRole("button", { name: "已删除" }));
    expect(await screen.findByText("已删除项")).toBeInTheDocument();
  });

  it("hides create button in deleted view", async () => {
    __resetStores();
    __seedIssues([]);
    const user = userEvent.setup();
    renderApp({ route: "/issues" });
    await screen.findByText("待办");
    expect(screen.getByRole("button", { name: /新建 Issue/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "已删除" }));
    expect(screen.queryByRole("button", { name: /新建 Issue/ })).not.toBeInTheDocument();
  });

  it("filters by search", async () => {
    __resetStores();
    __seedIssues([makeIssue({ title: "搜索这个" }), makeIssue({ title: "不相关" })]);
    const user = userEvent.setup();
    renderApp({ route: "/issues" });
    await screen.findByText("搜索这个");
    await user.type(screen.getByPlaceholderText("搜索标题或描述…"), "搜索");
    expect(await screen.findByText("搜索这个")).toBeInTheDocument();
    expect(screen.queryByText("不相关")).not.toBeInTheDocument();
  });

  it("filters by project", async () => {
    __resetStores();
    const project = makeProject({ id: "proj-1", title: "项目A" });
    __seedProjects([project]);
    __seedIssues([makeIssue({ title: "项目A的Issue", projectId: "proj-1" }), makeIssue({ title: "无项目", projectId: null })]);
    const user = userEvent.setup();
    renderApp({ route: "/issues" });
    await screen.findByText("项目A的Issue");
    await user.click(screen.getByText("列表"));
    // The filterbar project select is the first select in the filterbar
    const filterbar = document.querySelector(".filterbar");
    const projectSelect = filterbar!.querySelector("select") as HTMLSelectElement;
    await user.selectOptions(projectSelect, "proj-1");
    expect(await screen.findByText("项目A的Issue")).toBeInTheDocument();
    expect(screen.queryByText("无项目")).not.toBeInTheDocument();
  });

  it("navigates to issue detail on card click", async () => {
    __resetStores();
    __seedIssues([makeIssue({ id: "issue-1", title: "查看详情", status: "todo" })]);
    const user = userEvent.setup();
    renderApp({ route: "/issues" });
    await screen.findByText("查看详情");
    await user.click(screen.getByLabelText("查看 Issue：查看详情"));
    expect(await screen.findByText("属性")).toBeInTheDocument();
  });

  it("shows empty state in list view", async () => {
    __resetStores();
    __seedIssues([]);
    const user = userEvent.setup();
    renderApp({ route: "/issues" });
    await screen.findByText("列表");
    await user.click(screen.getByText("列表"));
    expect(await screen.findByText("还没有 Issue，创建一个开始工作")).toBeInTheDocument();
  });

  it("opens IssueDialog via create button", async () => {
    __resetStores();
    __seedIssues([]);
    __seedAgents([makeAgent()]);
    __seedProjects([makeProject()]);
    const user = userEvent.setup();
    renderApp({ route: "/issues" });
    await screen.findByText("待办");
    await user.click(screen.getByRole("button", { name: /新建 Issue/ }));
    expect(await screen.findByText("新建 Issue", { selector: "h2" })).toBeInTheDocument();
  });
});
