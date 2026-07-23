import { describe, it, expect } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "./render.js";
import { http, HttpResponse } from "msw";
import { makeIssue, makeAgent } from "./fixtures.js";
import { __resetStores, __seedIssueDetail, __seedIssues, __seedAgents, server } from "./handlers.js";

describe("Error Handling", () => {
  it("shows error toast on mutation 409 conflict", async () => {
    __resetStores();
    const issue = makeIssue({ id: "issue-1", title: "冲突测试", status: "todo" });
    __seedIssues([issue]);
    __seedIssueDetail(issue.id, { issue, comments: [], tasks: [], activity: [], reviews: [] });
    server.use(
      http.patch("/api/v1/issues/issue-1", () => {
        return HttpResponse.json({ error: { code: "CONFLICT", message: "状态冲突，无法修改" } }, { status: 409 });
      }),
    );
    const user = userEvent.setup();
    renderApp({ route: "/issues/issue-1" });
    await screen.findByDisplayValue("冲突测试");
    await user.selectOptions(screen.getByDisplayValue("待办"), "in_progress");
    await waitFor(() => expect(screen.getByText(/状态冲突/)).toBeInTheDocument());
  });

  it("shows error toast on mutation 400 validation", async () => {
    __resetStores();
    __seedIssues([]);
    __seedAgents([makeAgent()]);
    server.use(
      http.post("/api/v1/issues", () => {
        return HttpResponse.json({ error: { code: "VALIDATION_ERROR", message: "标题不能为空" } }, { status: 400 });
      }),
    );
    const user = userEvent.setup();
    renderApp({ route: "/issues" });
    await screen.findByText("待办");
    await user.click(screen.getByRole("button", { name: /新建 Issue/ }));
    await screen.findByText("新建 Issue", { selector: "h2" });
    await user.type(screen.getByLabelText("标题"), "测试");
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.getByText(/标题不能为空/)).toBeInTheDocument());
  });

  it("shows error toast on mutation 500", async () => {
    __resetStores();
    const issue = makeIssue({ id: "issue-1", title: "错误测试", status: "todo" });
    __seedIssues([issue]);
    __seedIssueDetail(issue.id, { issue, comments: [], tasks: [], activity: [], reviews: [] });
    server.use(
      http.post("/api/v1/issues/issue-1/comments", () => {
        return HttpResponse.json({ error: { code: "INTERNAL_ERROR", message: "服务器处理请求时发生错误" } }, { status: 500 });
      }),
    );
    const user = userEvent.setup();
    renderApp({ route: "/issues/issue-1" });
    await screen.findByDisplayValue("错误测试");
    await user.type(screen.getByPlaceholderText("留下评论，使用 @agent-name 派发工作…"), "评论");
    await user.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(screen.getByText(/服务器处理请求时发生错误/)).toBeInTheDocument());
  });

  it("shows error toast on agent test failure", async () => {
    __resetStores();
    __seedAgents([makeAgent({ id: "agent-1", name: "测试Agent" })]);
    server.use(
      http.post("/api/v1/agents/agent-1/test", () => {
        return HttpResponse.json({ error: { code: "CONFLICT", message: "Agent 测试失败" } }, { status: 409 });
      }),
    );
    const user = userEvent.setup();
    renderApp({ route: "/agents" });
    await screen.findByText("测试Agent");
    await user.click(screen.getByText(/打招呼测试/));
    await waitFor(() => expect(screen.getByText(/Agent 测试失败/)).toBeInTheDocument());
  });
});
