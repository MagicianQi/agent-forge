import { describe, it, expect } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "./render.js";
import { makeWorkspace } from "./fixtures.js";
import { __seedWorkspaces, __resetStores } from "./handlers.js";

describe("App Shell", () => {
  it("renders the shell with sidebar, nav, and topbar", async () => {
    __resetStores();
    renderApp({ route: "/" });
    expect(await screen.findByText("AgentForge")).toBeInTheDocument();
    expect(screen.getByText("概览")).toBeInTheDocument();
    expect(screen.getByText("Issue")).toBeInTheDocument();
    expect(screen.getByText("项目")).toBeInTheDocument();
    expect(screen.getByText("Agents")).toBeInTheDocument();
    expect(screen.queryByText("运行")).not.toBeInTheDocument();
    const topbar = document.querySelector(".topbar");
    const themeToggle = screen.getByLabelText("切换主题");
    const identity = screen.getByTitle("AgentForge 本地工作区");
    expect(topbar).toContainElement(themeToggle);
    expect(topbar).toContainElement(identity);
    expect(document.querySelector(".sidebar")).not.toContainElement(themeToggle);
    expect(document.querySelector(".sidebar")).not.toContainElement(identity);
  });

  it("shows loading state when no workspace is ready", async () => {
    __resetStores();
    __seedWorkspaces([]);
    renderApp({ route: "/" });
    // PageLoading renders three spans inside .loading
    await waitFor(() => expect(document.querySelector(".loading")).toBeTruthy());
  });

  it("toggles sidebar collapsed state", async () => {
    __resetStores();
    const user = userEvent.setup();
    renderApp({ route: "/" });
    await screen.findByText("AgentForge");
    const toggle = screen.getByLabelText("切换侧栏");
    await user.click(toggle);
    expect(document.querySelector(".app-shell")).toHaveClass("sidebar-collapsed");
    await user.click(toggle);
    expect(document.querySelector(".app-shell")).not.toHaveClass("sidebar-collapsed");
  });

  it("switches theme and persists to localStorage", async () => {
    __resetStores();
    const user = userEvent.setup();
    renderApp({ route: "/" });
    await screen.findByText("AgentForge");
    const toggle = screen.getByLabelText("切换主题");
    expect(document.documentElement.dataset.theme).toBe("light");
    await user.click(toggle);
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem("agentforge-theme")).toBe("dark");
  });

  it("navigates between routes via nav links", async () => {
    __resetStores();
    const user = userEvent.setup();
    renderApp({ route: "/" });
    await screen.findByLabelText("选择聊天室");

    await user.click(screen.getByRole("link", { name: "Issue" }));
    expect(await screen.findByText("Issues", { selector: "h1" })).toBeInTheDocument();

    await user.click(screen.getByText("项目"));
    expect(await screen.findByText("项目", { selector: "h1" })).toBeInTheDocument();

    await user.click(screen.getByText("Agents"));
    expect(await screen.findByText("Agents", { selector: "h1" })).toBeInTheDocument();

    await user.click(screen.getByText("概览"));
    expect(await screen.findByLabelText("选择聊天室")).toBeInTheDocument();
  });

  it("opens global search via button and keyboard shortcut", async () => {
    __resetStores();
    const user = userEvent.setup();
    renderApp({ route: "/" });
    await screen.findByText("AgentForge");

    // via button
    await user.click(screen.getByLabelText("全局搜索"));
    expect(await screen.findByPlaceholderText("搜索 Issue、项目或 Agent…")).toBeInTheDocument();
    await user.keyboard("{Escape}");

    // via keyboard shortcut
    await user.keyboard("{Control>}k{/Control}");
    expect(await screen.findByPlaceholderText("搜索 Issue、项目或 Agent…")).toBeInTheDocument();
  });

  it("changes workspace via the picker", async () => {
    __resetStores();
    __seedWorkspaces([makeWorkspace({ id: "ws-1", name: "工作区 A" }), makeWorkspace({ id: "ws-2", name: "工作区 B" })]);
    const user = userEvent.setup();
    renderApp({ route: "/" });
    await screen.findByText("工作区 A");
    await user.selectOptions(screen.getByRole("combobox"), "ws-2");
    expect(screen.getByDisplayValue("工作区 B")).toBeInTheDocument();
  });
});
