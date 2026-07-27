import { test, expect } from "@playwright/test";
import { AgentsPage } from "../support/helpers.js";
import { seedAgent, seedWorkspace } from "../fixtures/seed.js";

test.describe("Agent 流程", () => {
  test("Agent 列表渲染", async ({ page }) => {
    const agents = new AgentsPage(page);
    await agents.goto();
  });

  test("创建对话框渲染", async ({ page, baseURL }) => {
    await seedWorkspace(baseURL!);
    const agents = new AgentsPage(page);
    await agents.goto();
    await agents.assertCreateDialogOpen();
  });

  test("API 创建 Agent 后列表显示", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    await seedAgent(baseURL!, workspaceId, { name: "API 创建的 Agent" });
    const agents = new AgentsPage(page);
    await agents.goto();
    await agents.assertAgentVisible("API 创建的 Agent");
  });

  test("Agent 列表导航到详情", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    await seedAgent(baseURL!, workspaceId, { name: "导航测试 Agent" });
    const agents = new AgentsPage(page);
    await agents.goto();
    await expect(page.getByText("导航测试 Agent")).toBeVisible();
    await page.getByRole("button", { name: "查看详情" }).first().click();
    await expect(page).toHaveURL(/\/agents\/.+/, { timeout: 15_000 });
  });
});
