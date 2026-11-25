// 设置面板视图：外观、唤醒方式、快捷键、提醒时区、开机自启、数据文件夹。
//
// 修改即生效：滑块拖动时实时预览，停下 300ms 后保存；其他控件改完立即保存。

import { api } from "../api";
import { comboFromEvent, formatHotkey } from "../hotkey";
import { icons } from "../icons";
import { timeZoneOptions } from "../reminder";
import type { AppInfo, Settings, Theme, WakeKey } from "../types";
import { $ } from "../ui";

/** 设置面板需要的外部回调 */
export interface SettingsViewOptions {
  /** 取当前完整设置（面板只改自己负责的字段，其余字段原样保留） */
  getSettings: () => Settings;
  /** 实时预览外观（拖动滑块时，不保存） */
  onPreview: (s: Settings) => void;
  /** 保存设置 */
  onChange: (s: Settings) => void;
  /** 面板打开 / 关闭 */
  onOpenChange: (open: boolean) => void;
  /** 点击连接并同步 GitHub 私有仓库 */
  onGithubConnect: (repo: string, token: string) => Promise<void>;
  /** 点击立即同步 */
  onGithubSync: () => Promise<void>;
  /** 点击断开 GitHub 同步 */
  onGithubDisconnect: () => Promise<void>;
}

/** 快捷键字段名 */
type HotkeyField = "hotkeyToggle" | "hotkeyQuickAdd";

/** 设置面板 */
export class SettingsView {
  /** 面板根元素 */
  private readonly root = $("settings");
  /** 平时背景不透明度 */
  private readonly passiveOpacity = $<HTMLInputElement>("s-passive-opacity");
  /** 平时文字不透明度 */
  private readonly passiveTextOpacity = $<HTMLInputElement>("s-passive-text-opacity");
  /** 编辑时背景不透明度 */
  private readonly activeOpacity = $<HTMLInputElement>("s-active-opacity");
  /** 编辑时文字不透明度 */
  private readonly activeTextOpacity = $<HTMLInputElement>("s-active-text-opacity");
  /** 字体大小 */
  private readonly fontSize = $<HTMLInputElement>("s-font-size");
  /** 主题 */
  private readonly theme = $<HTMLSelectElement>("s-theme");
  /** 唤醒键 */
  private readonly wakeKey = $<HTMLSelectElement>("s-wake-key");
  /** 开机自启 */
  private readonly autostart = $<HTMLInputElement>("s-autostart");
  /** 提醒默认时区 */
  private readonly tz = $<HTMLSelectElement>("s-tz");
  /** GitHub 私有仓库 */
  private readonly ghRepo = $<HTMLInputElement>("s-gh-repo");
  /** GitHub Token */
  private readonly ghToken = $<HTMLInputElement>("s-gh-token");
  /** 滑块停止后延迟保存的定时器 */
  private saveTimer: number | undefined;

  constructor(
    info: AppInfo,
    private readonly opts: SettingsViewOptions,
  ) {
    $("settings-close").innerHTML = icons.close;
    $("settings-close").addEventListener("click", () => this.close());
    $("s-data-dir").textContent = info.dataDir;
    $("s-data-dir").title = info.dataDir;
    $("s-version").textContent = `DeskTodo v${info.version}`;
    $("s-open-dir").addEventListener("click", () => void api.openDataDir());
    $("s-quit").addEventListener("click", () => void api.quitApp());
    $("s-test-notify").addEventListener("click", () => void api.testNotification());
    $("s-gh-connect").addEventListener(
      "click",
      () => void this.opts.onGithubConnect(this.ghRepo.value.trim(), this.ghToken.value.trim()),
    );
    $("s-gh-sync").addEventListener("click", () => void this.opts.onGithubSync());
    $("s-gh-disconnect").addEventListener("click", () => void this.opts.onGithubDisconnect());
    this.tz.replaceChildren(...timeZoneOptions().map((z) => new Option(z.label, z.id)));

    // 滑块：实时预览 + 延迟保存
    for (const range of [this.passiveOpacity, this.passiveTextOpacity, this.activeOpacity, this.activeTextOpacity, this.fontSize]) {
      range.addEventListener("input", () => {
        const s = this.read();
        this.updateLabels(s);
        this.opts.onPreview(s);
        window.clearTimeout(this.saveTimer);
        this.saveTimer = window.setTimeout(() => this.opts.onChange(this.read()), 300);
      });
    }

    // 下拉框和勾选框：立即保存
    for (const el of [this.theme, this.wakeKey, this.tz, this.autostart]) {
      el.addEventListener("change", () => this.opts.onChange(this.read()));
    }

    this.bindHotkey("s-hotkey-toggle", "hotkeyToggle");
    this.bindHotkey("s-hotkey-quick", "hotkeyQuickAdd");

    // Esc 关闭面板
    this.root.addEventListener("keydown", (e) => {
      if (e.key === "Escape") this.close();
    });
  }

  /** 面板是否打开 */
  get isOpen(): boolean {
    return !this.root.classList.contains("hidden");
  }

  /** 打开面板 */
  open(): void {
    this.fill(this.opts.getSettings());
    this.root.classList.remove("hidden");
    this.opts.onOpenChange(true);
  }

  /** 关闭面板 */
  close(): void {
    if (!this.isOpen) return;
    this.root.classList.add("hidden");
    this.opts.onOpenChange(false);
  }

  /** 用设置值填充所有控件 */
  fill(s: Settings): void {
    this.passiveOpacity.value = String(Math.round(s.passiveOpacity * 100));
    this.passiveTextOpacity.value = String(Math.round(s.passiveTextOpacity * 100));
    this.activeOpacity.value = String(Math.round(s.activeOpacity * 100));
    this.activeTextOpacity.value = String(Math.round(s.activeTextOpacity * 100));
    this.fontSize.value = String(s.fontSize);
    this.theme.value = s.theme;
    this.wakeKey.value = s.wakeKey;
    // 时区不在列表里时（手改过配置文件），临时加进去
    if (![...this.tz.options].some((o) => o.value === s.reminderTimeZone)) {
      this.tz.append(new Option(s.reminderTimeZone, s.reminderTimeZone));
    }
    this.tz.value = s.reminderTimeZone;
    this.autostart.checked = s.autostart;
    this.ghRepo.value = s.githubSyncRepo ?? "";
    this.ghToken.value = "";
    this.ghToken.placeholder = s.githubSyncEnabled && s.githubSyncToken
      ? "已保存（留空沿用当前 Token）"
      : "github_pat_... 或 ghp_...";
    $("s-gh-status").textContent = s.githubSyncEnabled
      ? `已连接：${s.githubSyncRepo || "GitHub"}`
      : "未连接";
    $<HTMLButtonElement>("s-gh-sync").disabled = !s.githubSyncEnabled;
    $<HTMLButtonElement>("s-gh-disconnect").disabled = !s.githubSyncEnabled;
    $<HTMLInputElement>("s-hotkey-toggle").value = formatHotkey(s.hotkeyToggle);
    $<HTMLInputElement>("s-hotkey-quick").value = formatHotkey(s.hotkeyQuickAdd);
    this.updateLabels(s);
  }

  /** 从控件读出设置（未在面板上的字段沿用当前设置） */
  private read(): Settings {
    return {
      ...this.opts.getSettings(),
      passiveOpacity: Number(this.passiveOpacity.value) / 100,
      passiveTextOpacity: Number(this.passiveTextOpacity.value) / 100,
      activeOpacity: Number(this.activeOpacity.value) / 100,
      activeTextOpacity: Number(this.activeTextOpacity.value) / 100,
      fontSize: Number(this.fontSize.value),
      theme: this.theme.value as Theme,
      wakeKey: this.wakeKey.value as WakeKey,
      reminderTimeZone: this.tz.value,
      autostart: this.autostart.checked,
    };
  }

  /** 更新滑块旁边的数值 */
  private updateLabels(s: Settings): void {
    $("v-passive-opacity").textContent = `${Math.round(s.passiveOpacity * 100)}%`;
    $("v-passive-text-opacity").textContent = `${Math.round(s.passiveTextOpacity * 100)}%`;
    $("v-active-opacity").textContent = `${Math.round(s.activeOpacity * 100)}%`;
    $("v-active-text-opacity").textContent = `${Math.round(s.activeTextOpacity * 100)}%`;
    $("v-font-size").textContent = `${s.fontSize}px`;
  }

  /**
   * 快捷键录入框：点击后进入录入状态，按下组合键即保存；Esc 取消。
   * 旁边的清除按钮把快捷键设为空（不启用）。
   */
  private bindHotkey(inputId: string, field: HotkeyField): void {
    const input = $<HTMLInputElement>(inputId);
    const clear = $<HTMLButtonElement>(`${inputId}-clear`);
    clear.innerHTML = icons.close;

    const show = () => (input.value = formatHotkey(this.opts.getSettings()[field]));
    const save = (combo: string) => this.opts.onChange({ ...this.read(), [field]: combo });

    input.addEventListener("focus", () => {
      input.classList.add("capturing");
      input.value = "请按下组合键…";
    });
    input.addEventListener("blur", () => {
      input.classList.remove("capturing");
      show();
    });
    input.addEventListener("keydown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        input.blur();
        return;
      }
      const combo = comboFromEvent(e);
      if (combo) {
        save(combo);
        input.blur();
      }
    });
    clear.addEventListener("click", () => {
      save("");
      show();
    });
  }
}
