import { describe, it, expect } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "./render.js";
import { makeProject, makeIssue, makeAgent } from "./fixtures.js";
import { __resetStores, __seedProjects, __seedProjectDetail, __seedIssues, __seedAgents } from "./handlers.js";

describe("Projects", () => {
  it("renders project list", async () => {
    __resetStores();
    __seedProjects([makeProject({ title: "项目A" }), makeProject({ title: "项目B" })]);
    renderApp({ route: "/projects" });
    expect(await screen.findByText("项目A")).toBeInTheDocument();
    expect(screen.getByText("项目B")).toBeInTheDocument();
  });

  it("navigates to project detail", async () => {
    __resetStores();
    const project = makeProject({ id: "proj-1", title: "详情项目" });
    __seedProjects([project]);
    __seedProjectDetail(project.id, { project, issues: [], statusCounts: { backlog: 0, todo: 0, in_progress: 0, in_review: 0, done: 0, blocked: 0, cancelled: 0 }, progressPercent: 0, activeTaskCount: 0 });
    const user = userEvent.setup();
    renderApp({ route: "/projects" });
    await screen.findByText("详情项目");
    await user.click(screen.getByText("详情项目"));
    expect(await screen.findByText("整体完成度")).toBeInTheDocument();
  });

  it("switches to deleted view", async () => {
    __resetStores();
    __seedProjects([makeProject({ title: "已删除项目", deletedAt: "2026-07-21T09:00:00.000Z" })]);
    const user = userEvent.setup();
    renderApp({ route: "/projects" });
    await screen.findByText(/已删除/);
    await user.click(screen.getByText(/已删除/));
    expect(await screen.findByText("已删除项目")).toBeInTheDocument();
  });

  it("opens create project dialog", async () => {
    __resetStores();
    __seedProjects([]);
    const user = userEvent.setup();
    renderApp({ route: "/projects" });
    await screen.findByText(/创建新仓库/);
    await user.click(screen.getByText(/新建仓库/));
    expect(await screen.findByText(/新建 Git 项目/)).toBeInTheDocument();
  });

  it("opens load project dialog", async () => {
    __resetStores();
    __seedProjects([]);
    const user = userEvent.setup();
    renderApp({ route: "/projects" });
    await screen.findByText(/创建新仓库/);
    await user.click(screen.getByText(/加载目录/));
    expect(await screen.findByText(/加载已有项目/)).toBeInTheDocument();
  });

  it("shows project detail with issues", async () => {
    __resetStores();
    const project = makeProject({ id: "proj-1", title: "含Issue项目" });
    const issue = makeIssue({ title: "项目Issue", projectId: "proj-1" });
    __seedProjects([project]);
    __seedIssues([issue]);
    __seedProjectDetail(project.id, { project, issues: [issue], statusCounts: { backlog: 0, todo: 1, in_progress: 0, in_review: 0, done: 0, blocked: 0, cancelled: 0 }, progressPercent: 0, activeTaskCount: 0 });
    const user = userEvent.setup();
    renderApp({ route: "/projects" });
    await screen.findByText("含Issue项目");
    await user.click(screen.getByText("含Issue项目"));
    expect(await screen.findByText("项目Issue")).toBeInTheDocument();
  });

  it("creates issue from project detail", async () => {
    __resetStores();
    const project = makeProject({ id: "proj-1", title: "新建Issue项目" });
    __seedProjects([project]);
    __seedProjectDetail(project.id, { project, issues: [], statusCounts: { backlog: 0, todo: 0, in_progress: 0, in_review: 0, done: 0, blocked: 0, cancelled: 0 }, progressPercent: 0, activeTaskCount: 0 });
    __seedAgents([makeAgent()]);
    const user = userEvent.setup();
    renderApp({ route: "/projects" });
    await screen.findByText("新建Issue项目");
    await user.click(screen.getByText("新建Issue项目"));
    await screen.findByText("整体完成度");
    await user.click(screen.getByRole("button", { name: /新建 Issue/ }));
    expect(await screen.findByText("新建 Issue", { selector: "h2" })).toBeInTheDocument();
  });
});
