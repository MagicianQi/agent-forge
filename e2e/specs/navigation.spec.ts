import { test, expect } from "@playwright/test";
import { seedAgent, seedIssue, seedProject, seedWorkspace } from "../fixtures/seed.js";

test.describe("导航流程", () => {
  test("侧边栏导航切换页面", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByLabel("选择聊天室")).toBeVisible({ timeout: 15_000 });

    await page.getByRole("link", { name: "Issue" }).click();
    await expect(page.locator("h1", { hasText: "Issues" })).toBeVisible();

    await page.getByRole("link", { name: "项目" }).click();
    await expect(page.locator("h1", { hasText: "项目" })).toBeVisible();

    await page.getByRole("link", { name: "Agents" }).click();
    await expect(page.locator("h1", { hasText: "Agents" })).toBeVisible();
  });

  test("主题切换", async ({ page }) => {
    await page.goto("/");
    const initialTheme = await page.evaluate(() => localStorage.getItem("agentforge-theme"));
    await page.getByLabel("切换主题").click();
    const newTheme = await page.evaluate(() => localStorage.getItem("agentforge-theme"));
    expect(newTheme).not.toBe(initialTheme);
  });

  test("侧栏折叠切换", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByLabel("选择聊天室")).toBeVisible({ timeout: 15_000 });
    const sidebar = page.locator(".sidebar");
    await expect(sidebar).toBeVisible();
    await page.getByLabel("切换侧栏").click();
    // 折叠后侧边栏应该隐藏或有 collapsed class
    await expect(page.locator(".app-shell")).toHaveClass(/sidebar-collapsed/);
  });

  test("全局搜索", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    await seedIssue(baseURL!, workspaceId, { title: "搜索唯一词 Issue" });

    await page.goto("/");
    await page.getByLabel("全局搜索").click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByPlaceholder("搜索 Issue、项目或 Agent…").fill("搜索唯一词");
    await expect(page.getByText("搜索唯一词 Issue")).toBeVisible({ timeout: 15_000 });
  });

  test("搜索并导航到结果", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    await seedIssue(baseURL!, workspaceId, { title: "导航目标 Issue" });

    await page.goto("/");
    await page.getByLabel("全局搜索").click();
    await page.getByPlaceholder("搜索 Issue、项目或 Agent…").fill("导航目标");
    await page.getByText("导航目标 Issue").click();
    await expect(page.locator(".inline-title")).toHaveValue("导航目标 Issue", { timeout: 15_000 });
  });
});
