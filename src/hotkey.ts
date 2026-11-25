// 快捷键字符串的生成和显示。
//
// 存储格式："Ctrl+Alt+KeyT"——修饰键 + KeyboardEvent.code，用 "+" 连接。
// Rust 端的全局快捷键插件能直接解析这个格式（见 src-tauri/src/hotkeys.rs）。

/** 只按了修饰键时，event.key 是这些值 */
const MODIFIER_KEYS = new Set(["Control", "Alt", "Shift", "Meta"]);

/** 允许作为主键的按键代码 */
const ALLOWED_CODE =
  /^(Key[A-Z]|Digit[0-9]|F([1-9]|1[0-9]|2[0-4])|Space|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown|Insert|Delete|Numpad[0-9])$/;

/**
 * 从键盘事件生成快捷键字符串。
 *
 * 必须包含 Ctrl / Alt / Win 之一（只有 Shift 不行，否则会影响正常打大写字母）。
 * 不满足条件时返回 null。
 */
export function comboFromEvent(e: KeyboardEvent): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;
  if (!e.ctrlKey && !e.altKey && !e.metaKey) return null;
  if (!ALLOWED_CODE.test(e.code)) return null;

  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push("Super");
  parts.push(e.code);
  return parts.join("+");
}

/** 把存储格式转成给人看的格式："Ctrl+Alt+KeyT" → "Ctrl + Alt + T" */
export function formatHotkey(combo: string): string {
  if (!combo) return "未设置";
  return combo
    .split("+")
    .map((p) =>
      p
        .replace(/^Key/, "")
        .replace(/^Digit/, "")
        .replace(/^Numpad/, "Num")
        .replace(/^Super$/, "Win")
        .replace(/^Arrow/, ""),
    )
    .join(" + ");
}
