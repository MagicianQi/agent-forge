import { test, expect } from "@playwright/test";
import { IssuesPage } from "../support/helpers.js";
import { seedIssue, seedWorkspace } from "../fixtures/seed.js";

test.describe("Issue 流程", () => {
  test("看板视图渲染", async ({ page }) => {
    const issues = new IssuesPage(page);
    await issues.goto();
    await expect(page.getByText("待办")).toBeVisible();
  });

  test("创建 Issue", async ({ page, baseURL }) => {
    await seedWorkspace(baseURL!);
    const issues = new IssuesPage(page);
    await issues.goto();
    await issues.createIssue("新的测试 Issue");
    await issues.assertIssueVisible("新的测试 Issue");
  });

  test("列表视图切换", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    await seedIssue(baseURL!, workspaceId, { title: "列表项" });
    const issues = new IssuesPage(page);
    await issues.goto();
    await expect(page.getByText("列表项")).toBeVisible();
    await page.getByRole("button", { name: "列表", exact: true }).click();
    await expect(page.getByText("列表项")).toBeVisible();
  });

  test("Issue 列表导航到详情", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    await seedIssue(baseURL!, workspaceId, { title: "导航测试 Issue" });
    const issues = new IssuesPage(page);
    await issues.goto();
    await expect(page.getByText("导航测试 Issue")).toBeVisible();
    await page.getByText("导航测试 Issue").dblclick();
    await expect(page).toHaveURL(/\/issues\/.+/, { timeout: 15_000 });
  });

  test("搜索过滤", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    await seedIssue(baseURL!, workspaceId, { title: "搜索目标" });
    await seedIssue(baseURL!, workspaceId, { title: "其他 Issue" });
    const issues = new IssuesPage(page);
    await issues.goto();
    await expect(page.getByText("搜索目标")).toBeVisible();
    await expect(page.getByText("其他 Issue")).toBeVisible();
    await page.getByPlaceholder("搜索标题或描述…").fill("搜索目标");
    await expect(page.getByText("搜索目标")).toBeVisible();
    await expect(page.getByText("其他 Issue")).toHaveCount(0);
  });
});
