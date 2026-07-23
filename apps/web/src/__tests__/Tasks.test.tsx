import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { renderApp } from "./render.js";
import { makeAgent, makeTask } from "./fixtures.js";
import { __resetStores, __seedAgents, __seedTasks } from "./handlers.js";

describe("运行中心兼容入口", () => {
  it.each(["/runs", "/tasks"])("redirects %s to the overview command center", async (route) => {
    __resetStores();
    __seedAgents([makeAgent({ name: "builder" })]);
    __seedTasks([makeTask({ issueTitle: "运行中工作", status: "running" })]);
    renderApp({ route });
    expect(await screen.findByLabelText("选择聊天室")).toBeInTheDocument();
    expect(screen.getByText("当前运行与异常")).toBeInTheDocument();
    expect(screen.getByText("运行中工作")).toBeInTheDocument();
  });
});
