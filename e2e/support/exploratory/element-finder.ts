/**
 * 元素发现器
 *
 * 自动发现当前页面上所有可交互元素，分类、评估风险、排序。
 */

import { type Page, type Locator } from "@playwright/test";
import { config } from "./config.js";

export type ElementType = "button" | "link" | "input" | "select" | "menuitem" | "tab" | "toggle" | "summary" | "textarea";
export type ElementAction = "click" | "fill" | "select" | "hover";
export type RiskLevel = "safe" | "destructive" | "navigate" | "close";

export interface InteractiveElement {
  /** 在页面中的序号索引 */
  index: number;
  /** 元素类型 */
  type: ElementType;
  /** 显示文本或标签 */
  label: string;
  /** 建议操作 */
  action: ElementAction;
  /** 风险等级 */
  risk: RiskLevel;
  /** 是否可见 */
  visible: boolean;
  /** 原始 Locator */
  locator: Locator;
  /** CSS 选择器描述（用于日志） */
  selector: string;
}

/**
 * 发现页面上所有可交互元素
 */
export async function findInteractiveElements(page: Page): Promise<InteractiveElement[]> {
  // 页面关闭时返回空数组，不抛异常
  if (page.isClosed()) return [];

  const elements: InteractiveElement[] = [];
  const seen = new Set<string>();

  // 去重 key：文本 + 选择器类型
  const key = (label: string, type: string) => `${type}:${label.slice(0, 40)}`;

  // 1. Radix 下拉菜单项（菜单展开时可见）
  const menuites = page.locator("[role='menuitem']:visible");
  const menuCount = await menuites.count();
  for (let i = 0; i < menuCount; i++) {
    const el = menuites.nth(i);
    const rawText = await el.textContent();
    const text = (typeof rawText === "string" ? rawText.trim() : "").slice(0, 40);
    if (!text || isBlacklisted(text)) continue;
    const k = key(text, "menuitem");
    if (seen.has(k)) continue;
    seen.add(k);
    elements.push({
      index: elements.length,
      type: "menuitem",
      label: text,
      action: "click",
      risk: assessRisk(text),
      visible: true,
      locator: el,
      selector: `[role='menuitem']:has-text("${text.slice(0, 20)}")`,
    });
  }

  // 2. 分段控件按钮
  const segmentedButtons = page.locator(".segmented button:not([disabled]):visible");
  const segCount = await segmentedButtons.count();
  for (let i = 0; i < segCount; i++) {
    const el = segmentedButtons.nth(i);
    const rawText = await el.textContent();
    const text = (typeof rawText === "string" ? rawText.trim() : "").slice(0, 40);
    if (!text || isBlacklisted(text)) continue;
    const k = key(text, "segmented");
    if (seen.has(k)) continue;
    seen.add(k);
    elements.push({
      index: elements.length,
      type: "tab",
      label: text,
      action: "click",
      risk: assessRisk(text),
      visible: true,
      locator: el,
      selector: `.segmented button:has-text("${text.slice(0, 20)}")`,
    });
  }

  // 3. 主要按钮
  const buttons = page.locator("button:not([disabled]):visible");
  const btnCount = await buttons.count();
  for (let i = 0; i < btnCount; i++) {
    const el = buttons.nth(i);
    const rawText = await el.textContent();
    const text = (typeof rawText === "string" ? rawText.trim() : "").slice(0, 40);
    const ariaLabel = await el.getAttribute("aria-label");
    const label = ariaLabel ?? text;
    if (!label || isBlacklisted(label)) continue;
    const k = key(label, "button");
    if (seen.has(k)) continue;
    seen.add(k);

    // 判断是否是关闭按钮
    const isClose = ariaLabel?.includes("关闭") || ariaLabel?.includes("取消回复") || ariaLabel?.includes("移除");

    elements.push({
      index: elements.length,
      type: "button",
      label,
      action: "click",
      risk: isClose ? "close" : assessRisk(label),
      visible: true,
      locator: el,
      selector: ariaLabel ? `[aria-label="${ariaLabel}"]` : `button:has-text("${text.slice(0, 20)}")`,
    });
  }

  // 4. 折叠面板 summary
  const summaries = page.locator("details summary:visible");
  const sumCount = await summaries.count();
  for (let i = 0; i < sumCount; i++) {
    const el = summaries.nth(i);
    const rawText = await el.textContent();
    const text = (typeof rawText === "string" ? rawText.trim() : "").slice(0, 40);
    if (!text || isBlacklisted(text)) continue;
    const k = key(text, "summary");
    if (seen.has(k)) continue;
    seen.add(k);
    elements.push({
      index: elements.length,
      type: "summary",
      label: text,
      action: "click",
      risk: "safe",
      visible: true,
      locator: el,
      selector: `summary:has-text("${text.slice(0, 20)}")`,
    });
  }

  // 5. 链接
  const links = page.locator("a[href^='/']:visible");
  const linkCount = await links.count();
  for (let i = 0; i < linkCount; i++) {
    const el = links.nth(i);
    const rawText = await el.textContent();
    const text = (typeof rawText === "string" ? rawText.trim() : "").slice(0, 40);
    const href = await el.getAttribute("href") ?? "";
    if (!text || isBlacklisted(text)) continue;
    const k = key(text, `link:${href}`);
    if (seen.has(k)) continue;
    seen.add(k);
    elements.push({
      index: elements.length,
      type: "link",
      label: text,
      action: "click",
      risk: "navigate",
      visible: true,
      locator: el,
      selector: `a[href="${href}"]:has-text("${text.slice(0, 20)}")`,
    });
  }

  // 6. select 下拉
  const selects = page.locator("select:not([disabled]):visible");
  const selCount = await selects.count();
  for (let i = 0; i < selCount; i++) {
    const el = selects.nth(i);
    const name = await el.getAttribute("aria-label") ?? await el.getAttribute("name") ?? `select-${i}`;
    const k = key(name, "select");
    if (seen.has(k)) continue;
    seen.add(k);
    elements.push({
      index: elements.length,
      type: "select",
      label: name,
      action: "select",
      risk: assessRisk(name),
      visible: true,
      locator: el,
      selector: `select >> nth=${i}`,
    });
  }

  // 7. 侧边栏导航链接（作为入口跳转）
  const navLinks = page.locator("nav.nav-main a[href]:visible");
  const navCount = await navLinks.count();
  for (let i = 0; i < navCount; i++) {
    const el = navLinks.nth(i);
    const rawText = await el.textContent();
    const text = (typeof rawText === "string" ? rawText.trim() : "").slice(0, 40);
    const href = await el.getAttribute("href") ?? "";
    if (!text) continue;
    const k = key(text, `nav:${href}`);
    if (seen.has(k)) continue;
    seen.add(k);
    elements.push({
      index: elements.length,
      type: "link",
      label: `导航: ${text}`,
      action: "click",
      risk: "navigate",
      visible: true,
      locator: el,
      selector: `nav a[href="${href}"]`,
    });
  }

  // 过滤掉视口外的元素（侧边栏折叠时导航链接不可见）
  const visibleElements: InteractiveElement[] = [];
  for (const el of elements) {
    try {
      const box = await el.locator.boundingBox();
      if (box && box.width > 0 && box.height > 0) {
        // 粗略检查：元素在视口内
        const inViewport = box.x >= -10 && box.y >= -10;
        if (inViewport) visibleElements.push(el);
      } else {
        visibleElements.push(el);
      }
    } catch {
      visibleElements.push(el);
    }
  }

  // 按优先级排序
  return sortByPriority(visibleElements);
}

/**
 * 是否在黑名单中
 */
function isBlacklisted(text: string): boolean {
  return config.blacklist.some((pattern) => text.includes(pattern));
}

/**
 * 评估操作风险
 */
function assessRisk(text: string): RiskLevel {
  for (const pattern of config.destructivePatterns) {
    if (text.includes(pattern)) return "destructive";
  }
  if (text.includes("发送") || text.includes("提交") || text.includes("保存")) {
    // 表单提交属于安全操作（有确认机制），但也需谨慎
    return "safe";
  }
  return "safe";
}

/**
 * 按优先级排序元素
 */
function sortByPriority(elements: InteractiveElement[]): InteractiveElement[] {
  // 优先级：safe > navigate > close > destructive
  const riskOrder: Record<RiskLevel, number> = {
    safe: 0,
    navigate: 1,
    close: 2,
    destructive: 3,
  };

  return elements.sort((a, b) => {
    // 先按风险排序
    const riskDiff = riskOrder[a.risk] - riskOrder[b.risk];
    if (riskDiff !== 0) return riskDiff;
    // 同风险按原始索引
    return a.index - b.index;
  });
}
