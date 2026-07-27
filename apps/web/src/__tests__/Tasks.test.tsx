import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { renderApp } from "./render.js";
import { makeAgent, makeTask } from "./fixtures.js";
import { __resetStores, __seedAgents, __seedTasks } from "./handlers.js";

describe("运行中心兼容入口", () => {
  it.each(["/runs", "/tasks"])("opens %s in the dedicated run center", async (route) => {
    __resetStores();
    __seedAgents([makeAgent({ name: "builder" })]);
    __seedTasks([makeTask({ issueTitle: "运行中工作", status: "running" })]);
    renderApp({ route });
    expect(await screen.findByRole("heading", { name: "运行中心" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "正在运行" })).toBeInTheDocument();
  });
});
