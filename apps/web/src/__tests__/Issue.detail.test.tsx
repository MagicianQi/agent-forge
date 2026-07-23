import { describe, it, expect } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "./render.js";
import { makeIssue, makeAgent, makeProject, makeComment, makeTask, makeAcceptanceCriterion } from "./fixtures.js";
import { __resetStores, __seedIssueDetail, __seedIssues, __seedAgents, __seedProjects } from "./handlers.js";

function seedIssueWithDetail(issue: ReturnType<typeof makeIssue>, comments: ReturnType<typeof makeComment>[] = [], tasks: ReturnType<typeof makeTask>[] = []) {
  __seedIssues([issue]);
  __seedIssueDetail(issue.id, { issue, comments, tasks, activity: [], reviews: [] });
}

describe("Issue Detail", () => {
  it("shows loading state", () => {
    __resetStores();
    renderApp({ route: "/issues/issue-1" });
    expect(document.querySelector(".loading")).toBeTruthy();
  });

  it("renders issue title and status", async () => {
    __resetStores();
    const issue = makeIssue({ id: "issue-1", title: "测试 Issue", status: "in_progress" });
    seedIssueWithDetail(issue);
    renderApp({ route: "/issues/issue-1" });
    expect(await screen.findByDisplayValue("测试 Issue")).toBeInTheDocument();
  });

  it("changes status via dropdown", async () => {
    __resetStores();
    const issue = makeIssue({ id: "issue-1", title: "状态测试", status: "todo" });
    seedIssueWithDetail(issue);
    const user = userEvent.setup();
    renderApp({ route: "/issues/issue-1" });
    await screen.findByDisplayValue("状态测试");
    await user.selectOptions(screen.getByDisplayValue("待办"), "in_progress");
    expect(await screen.findByDisplayValue("进行中")).toBeInTheDocument();
  });

  it("edits title inline", async () => {
    __resetStores();
    const issue = makeIssue({ id: "issue-1", title: "原标题", status: "todo" });
    seedIssueWithDetail(issue);
    const user = userEvent.setup();
    renderApp({ route: "/issues/issue-1" });
    const titleInput = await screen.findByDisplayValue("原标题");
    await user.clear(titleInput);
    await user.type(titleInput, "新标题");
    await user.tab();
    expect(await screen.findByDisplayValue("新标题")).toBeInTheDocument();
  });

  it("changes assignee", async () => {
    __resetStores();
    const agent = makeAgent({ id: "agent-1", name: "builder" });
    __seedAgents([agent]);
    const issue = makeIssue({ id: "issue-1", title: "分配测试", status: "todo" });
    seedIssueWithDetail(issue);
    const user = userEvent.setup();
    renderApp({ route: "/issues/issue-1" });
    await screen.findByDisplayValue("分配测试");
    const assigneeSelect = screen.getByRole("combobox", { name: /负责人/ });
    await user.selectOptions(assigneeSelect, "agent-1");
    expect(await screen.findByDisplayValue("builder")).toBeInTheDocument();
  });

  it("changes priority", async () => {
    __resetStores();
    const issue = makeIssue({ id: "issue-1", title: "优先级测试", status: "todo", priority: "medium" });
    seedIssueWithDetail(issue);
    const user = userEvent.setup();
    renderApp({ route: "/issues/issue-1" });
    await screen.findByDisplayValue("优先级测试");
    const prioritySelect = screen.getByRole("combobox", { name: /优先级/ });
    await user.selectOptions(prioritySelect, "high");
    expect(await screen.findByDisplayValue("高")).toBeInTheDocument();
  });

  it("adds a comment", async () => {
    __resetStores();
    const issue = makeIssue({ id: "issue-1", title: "评论测试", status: "todo" });
    seedIssueWithDetail(issue, [makeComment({ content: "已有评论" })]);
    const user = userEvent.setup();
    renderApp({ route: "/issues/issue-1" });
    expect(await screen.findByText("已有评论")).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText("留下评论，使用 @agent-name 派发工作…"), "新评论");
    await user.click(screen.getByRole("button", { name: "发送" }));
    expect(await screen.findByText("评论已添加")).toBeInTheDocument();
  });

  it("disables send button when comment is empty", async () => {
    __resetStores();
    const issue = makeIssue({ id: "issue-1", title: "空评论测试", status: "todo" });
    seedIssueWithDetail(issue);
    renderApp({ route: "/issues/issue-1" });
    await screen.findByDisplayValue("空评论测试");
    expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();
  });

  it("shows readonly state when deleted", async () => {
    __resetStores();
    const issue = makeIssue({ id: "issue-1", title: "已删除", status: "todo", deletedAt: "2026-07-21T09:00:00.000Z" });
    seedIssueWithDetail(issue);
    renderApp({ route: "/issues/issue-1" });
    expect(await screen.findByText(/此 Issue 已删除/)).toBeInTheDocument();
  });

  it("renders acceptance criteria", async () => {
    __resetStores();
    const issue = makeIssue({ id: "issue-1", title: "验收标准测试", status: "todo", acceptanceCriteria: [makeAcceptanceCriterion({ text: "功能完整" })] });
    seedIssueWithDetail(issue);
    renderApp({ route: "/issues/issue-1" });
    expect(await screen.findByDisplayValue(/功能完整/)).toBeInTheDocument();
  });

  it("navigates back to issues list", async () => {
    __resetStores();
    const issue = makeIssue({ id: "issue-1", title: "返回测试", status: "todo" });
    seedIssueWithDetail(issue);
    const user = userEvent.setup();
    renderApp({ route: "/issues/issue-1" });
    await screen.findByDisplayValue("返回测试");
    await user.click(screen.getByText("← 返回 Issues"));
    expect(await screen.findByText("Issues", { selector: "h1" })).toBeInTheDocument();
  });
});
