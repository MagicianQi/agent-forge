import { describe, it, expect } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "./render.js";
import { makeIssue, makeAcceptanceCriterion, makeAcceptanceEvidence } from "./fixtures.js";
import { __resetStores, __seedIssueDetail, __seedIssues, __seedAcceptanceDetail } from "./handlers.js";

describe("Issue Review", () => {
  it("shows review panel when status is in_review", async () => {
    __resetStores();
    const issue = makeIssue({ id: "issue-1", title: "验收中", status: "in_review" });
    __seedIssues([issue]);
    __seedIssueDetail(issue.id, { issue, comments: [], tasks: [], activity: [], reviews: [] });
    __seedAcceptanceDetail(issue.id, {
      issueId: issue.id,
      criteria: [makeAcceptanceCriterion({ text: "功能完整" })],
      evidence: [makeAcceptanceEvidence({ id: "ev-1", title: "测试通过" })],
      recommendations: { "功能完整": ["ev-1"] },
      blockers: [],
      task: null,
    });
    renderApp({ route: "/issues/issue-1" });
    expect(await screen.findByText(/Agent 已完成，等待你的验收/)).toBeInTheDocument();
  });

  it("does not show review panel when status is todo", async () => {
    __resetStores();
    const issue = makeIssue({ id: "issue-1", title: "待办任务", status: "todo" });
    __seedIssues([issue]);
    __seedIssueDetail(issue.id, { issue, comments: [], tasks: [], activity: [], reviews: [] });
    renderApp({ route: "/issues/issue-1" });
    await screen.findByDisplayValue("待办任务");
    expect(screen.queryByText(/Agent 已完成，等待你的验收/)).not.toBeInTheDocument();
  });

  it("opens detailed accept modal", async () => {
    __resetStores();
    const issue = makeIssue({ id: "issue-1", title: "验收中", status: "in_review" });
    __seedIssues([issue]);
    __seedIssueDetail(issue.id, { issue, comments: [], tasks: [], activity: [], reviews: [] });
    __seedAcceptanceDetail(issue.id, {
      issueId: issue.id,
      criteria: [makeAcceptanceCriterion({ text: "功能完整" })],
      evidence: [makeAcceptanceEvidence({ id: "ev-1", title: "测试通过" })],
      recommendations: { "功能完整": ["ev-1"] },
      blockers: [],
      task: null,
    });
    const user = userEvent.setup();
    renderApp({ route: "/issues/issue-1" });
    await screen.findByText(/Agent 已完成，等待你的验收/);
    await user.click(screen.getByRole("button", { name: /详细验收/ }));
    expect(await screen.findByText(/关键证据与交付/)).toBeInTheDocument();
  });

  it("reject opens modal with criteria checkboxes", async () => {
    __resetStores();
    const issue = makeIssue({ id: "issue-1", title: "验收中", status: "in_review", acceptanceCriteria: [makeAcceptanceCriterion({ text: "功能完整" })] });
    __seedIssues([issue]);
    __seedIssueDetail(issue.id, { issue, comments: [], tasks: [], activity: [], reviews: [] });
    __seedAcceptanceDetail(issue.id, {
      issueId: issue.id,
      criteria: [makeAcceptanceCriterion({ text: "功能完整" })],
      evidence: [],
      recommendations: {},
      blockers: [],
      task: null,
    });
    const user = userEvent.setup();
    renderApp({ route: "/issues/issue-1" });
    await screen.findByText(/Agent 已完成，等待你的验收/);
    await user.click(screen.getByRole("button", { name: /驳回修改/ }));
    expect(await screen.findByText(/驳回并重新执行/)).toBeInTheDocument();
  });

  it("shows delivered state when done", async () => {
    __resetStores();
    const issue = makeIssue({ id: "issue-1", title: "已完成", status: "done" });
    __seedIssues([issue]);
    __seedIssueDetail(issue.id, { issue, comments: [], tasks: [], activity: [], reviews: [] });
    renderApp({ route: "/issues/issue-1" });
    expect(await screen.findByText(/此 Issue 已验收交付/)).toBeInTheDocument();
  });
});
