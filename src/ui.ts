// 界面小工具：取元素、提示条、应用外观设置。

import type { Settings } from "./types";

/** 按 id 取元素，取不到直接报错（说明 index.html 和代码对不上） */
export function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`找不到元素 #${id}`);
  return el as T;
}

/** 提示条的隐藏定时器 */
let toastTimer: number | undefined;

/** 在窗口底部显示一条提示，几秒后自动消失 */
export function toast(msg: string, ms = 3500): void {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove("show"), ms);
}

/** 把外观相关设置写到 CSS 变量和主题属性上 */
export function applyAppearance(s: Settings): void {
  const root = document.documentElement;
  root.dataset.theme = s.theme;
  root.style.setProperty("--passive-alpha", String(s.passiveOpacity));
  root.style.setProperty("--passive-text-alpha", String(s.passiveTextOpacity));
  root.style.setProperty("--active-alpha", String(s.activeOpacity));
  root.style.setProperty("--active-text-alpha", String(s.activeTextOpacity));
  root.style.setProperty("--font-size", `${s.fontSize}px`);
}

/** 需要键盘输入的 input 类型 */
const TEXT_INPUT_TYPES = new Set(["text", "password", "number", "date", "time", "search"]);

/** 判断元素是不是需要键盘输入的输入框（快捷键录入框是只读的，不算） */
export function isTextField(el: Element | null): boolean {
  if (el instanceof HTMLTextAreaElement) return !el.readOnly;
  if (el instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has(el.type) && !el.readOnly;
  return false;
}
