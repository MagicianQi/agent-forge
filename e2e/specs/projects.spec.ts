import { test, expect } from "@playwright/test";
import { ProjectsPage } from "../support/helpers.js";
import { seedProject, seedWorkspace } from "../fixtures/seed.js";

test.describe("Project 流程", () => {
  test("项目列表渲染", async ({ page }) => {
    const projects = new ProjectsPage(page);
    await projects.goto();
  });

  test("创建项目", async ({ page, baseURL }) => {
    await seedWorkspace(baseURL!);
    const projects = new ProjectsPage(page);
    await projects.goto();
    await projects.createProject("新的测试项目");
    await projects.assertProjectVisible("新的测试项目");
  });

  test("项目列表导航到详情", async ({ page, baseURL }) => {
    const workspaceId = await seedWorkspace(baseURL!);
    await seedProject(baseURL!, workspaceId, { title: "导航测试项目" });
    const projects = new ProjectsPage(page);
    await projects.goto();
    await expect(page.getByText("导航测试项目")).toBeVisible();
    await page.getByText("导航测试项目").click();
    // 验证导航到了详情页 URL
    await expect(page).toHaveURL(/\/projects\/.+/, { timeout: 15_000 });
  });
});
