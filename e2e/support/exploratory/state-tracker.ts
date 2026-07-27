/**
 * 状态追踪器
 *
 * 为每个页面状态计算轻量指纹，追踪已访问状态以避免重复探索。
 * 维护 DFS 回溯栈。
 */

import { type Page } from "@playwright/test";

export interface PageState {
  url: string;
  hash: string;
}

/**
 * 计算页面状态指纹
 *
 * 策略：取 URL + 主要区域结构签名（heading 文本 + 列表项数量 + 关键 class）。
 * 忽略时间戳等动态内容。
 */
export async function computeState(page: Page): Promise<PageState | null> {
  // 页面关闭时优雅退出，不抛异常
  if (page.isClosed()) return null;

  const url = page.url();

  // 提取页面结构指纹（在浏览器中执行）
  const structure = await page.evaluate(() => {
    const parts: string[] = [];

    // 1. 检测是否有弹窗/下拉打开（Radix Portal 渲染在 body > div 层）
    const portals = document.body.querySelectorAll('[data-radix-popper-content-wrapper], [role="dialog"], [role="menu"], [role="listbox"], .dialog-overlay');
    const openPortals: string[] = [];
    portals.forEach((p) => {
      const role = p.getAttribute("role");
      const label = p.getAttribute("aria-label") ?? "";
      const text = p.textContent?.trim().slice(0, 50) ?? "";
      if (text) openPortals.push(`${role ?? "portal"}:${text}`);
    });
    if (openPortals.length > 0) {
      parts.push(`portal:${openPortals.join("|")}`);
    }

    // 2. 主要内容区域
    const main = document.querySelector("main, .page, .command-center-page");
    if (!main) return parts.join("||") || document.body.className;

    // 3. 所有 heading 文本
    const headings = main.querySelectorAll("h1, h2, h3");
    headings.forEach((h) => {
      const text = h.textContent?.trim().slice(0, 30);
      if (text) parts.push(`h:${text}`);
    });

    // 4. 列表项数量 — 捕获"新增了一个卡片/行"的变化
    const itemCount = main.querySelectorAll(
      ".agent-card, .project-card, .issue-card, .table-row"
    ).length;
    parts.push(`n:${itemCount}`);

    // 5. 主要区域的关键 class 签名
    const keyElements = main.querySelectorAll("[class]");
    const classSet = new Set<string>();
    keyElements.forEach((el) => {
      const classes = el.className;
      if (typeof classes === "string") {
        classes.split(/\s+/).forEach((c) => {
          if (c && !c.startsWith("agent-state") && !c.includes("status") && c !== "active") {
            classSet.add(c);
          }
        });
      }
    });
    const classArr = [...classSet].slice(0, 30).sort();
    parts.push(`c:${classArr.join(",")}`);

    // 6. 数据属性
    const dataElements = main.querySelectorAll("[data-testid], [data-state]");
    dataElements.forEach((el) => {
      const testId = el.getAttribute("data-testid");
      if (testId) parts.push(`d:${testId}`);
    });

    return parts.join("||");
  }).catch(() => "");

  const hash = simpleHash(`${url}::${structure}`);
  return { url, hash };
}

/**
 * 简单的字符串 hash（FNV-1a）
 */
function simpleHash(str: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

/**
 * 状态追踪器
 */
export class StateTracker {
  private visited = new Set<string>();
  private stack: PageState[] = [];
  private stateCounter = 0;

  isVisited(state: PageState): boolean {
    return this.visited.has(state.hash);
  }

  markVisited(state: PageState): void {
    this.visited.add(state.hash);
    this.stateCounter++;
  }

  push(state: PageState): void {
    this.stack.push(state);
  }

  pop(): PageState | undefined {
    return this.stack.pop();
  }

  peek(): PageState | undefined {
    return this.stack.at(-1);
  }

  get visitedCount(): number {
    return this.visited.size;
  }

  get steps(): number {
    return this.stateCounter;
  }

  get depth(): number {
    return this.stack.length;
  }

  reset(): void {
    this.visited.clear();
    this.stack = [];
    this.stateCounter = 0;
  }
}
