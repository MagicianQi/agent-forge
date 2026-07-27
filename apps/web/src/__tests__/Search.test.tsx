import { describe, it, expect } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "./render.js";
import { makeIssue, makeProject, makeAgent } from "./fixtures.js";
import { __resetStores, __seedIssues, __seedProjects, __seedAgents } from "./handlers.js";

describe("Global Search", () => {
  it("opens search dialog", async () => {
    __resetStores();
    const user = userEvent.setup();
    renderApp({ route: "/" });
    await screen.findByText("AgentForge");
    await user.click(screen.getByLabelText("全局搜索"));
    expect(await screen.findByPlaceholderText("搜索 Issue、项目或 Agent…")).toBeInTheDocument();
  });

  it("shows hint when query is empty", async () => {
    __resetStores();
    const user = userEvent.setup();
    renderApp({ route: "/" });
    await screen.findByText("AgentForge");
    await user.click(screen.getByLabelText("全局搜索"));
    expect(await screen.findByText(/输入关键词搜索当前工作区/)).toBeInTheDocument();
  });

  it("searches issues by title", async () => {
    __resetStores();
    __seedIssues([makeIssue({ title: "可搜索的Issue" })]);
    __seedProjects([]);
    __seedAgents([]);
    const user = userEvent.setup();
    renderApp({ route: "/" });
    await screen.findByText("AgentForge");
    await user.click(screen.getByLabelText("全局搜索"));
    await user.type(screen.getByPlaceholderText("搜索 Issue、项目或 Agent…"), "可搜索");
    expect(await screen.findByText("可搜索的Issue")).toBeInTheDocument();
  });

  it("searches projects by title", async () => {
    __resetStores();
    __seedIssues([]);
    __seedProjects([makeProject({ title: "可搜索的项目" })]);
    __seedAgents([]);
    const user = userEvent.setup();
    renderApp({ route: "/" });
    await screen.findByText("AgentForge");
    await user.click(screen.getByLabelText("全局搜索"));
    await user.type(screen.getByPlaceholderText("搜索 Issue、项目或 Agent…"), "可搜索");
    const dialog = screen.getByRole("dialog", { name: "全局搜索" });
    expect(await within(dialog).findByText("可搜索的项目")).toBeInTheDocument();
  });

  it("searches agents by name", async () => {
    __resetStores();
    __seedIssues([]);
    __seedProjects([]);
    __seedAgents([makeAgent({ name: "可搜索的Agent" })]);
    const user = userEvent.setup();
    renderApp({ route: "/" });
    await screen.findByText("AgentForge");
    await user.click(screen.getByLabelText("全局搜索"));
    await user.type(screen.getByPlaceholderText("搜索 Issue、项目或 Agent…"), "可搜索");
    expect(await screen.findByText("可搜索的Agent", { selector: "strong" })).toBeInTheDocument();
  });

  it("shows no results message", async () => {
    __resetStores();
    __seedIssues([]);
    __seedProjects([]);
    __seedAgents([]);
    const user = userEvent.setup();
    renderApp({ route: "/" });
    await screen.findByText("AgentForge");
    await user.click(screen.getByLabelText("全局搜索"));
    await user.type(screen.getByPlaceholderText("搜索 Issue、项目或 Agent…"), "不存在的关键词");
    expect(await screen.findByText(/没有找到匹配内容/)).toBeInTheDocument();
  });

  it("closes on Escape", async () => {
    __resetStores();
    const user = userEvent.setup();
    renderApp({ route: "/" });
    await screen.findByText("AgentForge");
    await user.click(screen.getByLabelText("全局搜索"));
    await screen.findByPlaceholderText("搜索 Issue、项目或 Agent…");
    await user.keyboard("{Escape}");
    expect(screen.queryByPlaceholderText("搜索 Issue、项目或 Agent…")).not.toBeInTheDocument();
  });

  it("navigates to issue on result click", async () => {
    __resetStores();
    __seedIssues([makeIssue({ id: "issue-1", title: "导航测试Issue" })]);
    __seedProjects([]);
    __seedAgents([]);
    const user = userEvent.setup();
    renderApp({ route: "/" });
    await screen.findByText("AgentForge");
    await user.click(screen.getByLabelText("全局搜索"));
    await user.type(screen.getByPlaceholderText("搜索 Issue、项目或 Agent…"), "导航");
    await user.click(await screen.findByText("导航测试Issue"));
    expect(await screen.findByText("属性")).toBeInTheDocument();
  });
});
