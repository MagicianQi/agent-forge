const API_ROOT = "/api/v1";

function requiredName(value: string, field: string): string {
  const result = value?.trim();
  if (!result) throw new Error(`缺少参数 ${field}`);
  return result;
}

async function api<T>(baseURL: string, path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body !== undefined && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(`${baseURL}${API_ROOT}${path}`, { ...options, headers });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: { message?: string } } | null;
    throw new Error(body?.error?.message ?? `请求失败 (${response.status})`);
  }
  return response.json() as Promise<T>;
}

export async function seedWorkspace(baseURL: string): Promise<string> {
  const workspaces = await api<Array<{ id: string }>>(baseURL, "/workspaces");
  return workspaces[0]!.id;
}

export async function seedAgent(
  baseURL: string,
  workspaceId: string,
  overrides: { id?: string; name: string; provider?: "claude" | "codex"; model?: string; instructions?: string; taskAffinity?: string } = { name: "测试 Agent" },
): Promise<string> {
  const id = overrides.id ?? `agent-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await api<{ id: string }>(baseURL, "/agents", {
    method: "POST",
    body: JSON.stringify({
      id,
      workspaceId,
      name: requiredName(overrides.name, "name"),
      provider: overrides.provider ?? "claude",
      model: overrides.model ?? "longcat",
      instructions: overrides.instructions ?? "测试用 Agent",
      taskAffinity: overrides.taskAffinity ?? "",
    }),
  });
  const currentPrimary = await api<{ id: string } | null>(baseURL, `/workspaces/${workspaceId}/primary-agent`);
  if (!currentPrimary) {
    await api(baseURL, `/workspaces/${workspaceId}/primary-agent`, {
      method: "PUT",
      body: JSON.stringify({ agentId: created.id }),
    });
  }
  return created.id;
}

export async function seedProject(
  baseURL: string,
  workspaceId: string,
  overrides: { id?: string; title: string } = { title: "测试项目" },
): Promise<string> {
  const id = overrides.id ?? `project-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await api(baseURL, "/projects", {
    method: "POST",
    body: JSON.stringify({
      id,
      workspaceId,
      title: requiredName(overrides.title, "title"),
    }),
  });
  return id;
}

export async function seedIssue(
  baseURL: string,
  workspaceId: string,
  overrides: { id?: string; title: string; projectId?: string | null; status?: string } = { title: "测试 Issue" },
): Promise<string> {
  const id = overrides.id ?? `issue-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await api(baseURL, "/issues", {
    method: "POST",
    body: JSON.stringify({
      id,
      workspaceId,
      title: requiredName(overrides.title, "title"),
      projectId: overrides.projectId ?? null,
      status: overrides.status ?? "todo",
    }),
  });
  return id;
}
