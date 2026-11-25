// 和 Rust 后端通信的封装。
// 命令名和参数名必须和 src-tauri/src/commands.rs 一致；事件名和 actions.rs / window_fx.rs / reminders.rs 一致。

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type {
  AppInfo,
  FiredReminder,
  GithubConnectResult,
  GithubSyncResult,
  ModeInfo,
  Settings,
  TodoData,
} from "./types";

/** 后端命令 */
export const api = {
  /** 读取待办数据 */
  loadTodos: () => invoke<TodoData>("load_todos"),
  /** 保存待办数据 */
  saveTodos: (data: TodoData) => invoke<void>("save_todos", { data }),
  /** 读取设置 */
  getSettings: () => invoke<Settings>("get_settings"),
  /** 更新设置（失败时 Promise 会 reject，错误信息是字符串） */
  updateSettings: (settings: Settings) => invoke<Settings>("update_settings", { settings }),
  /** 读取当前窗口模式 */
  getMode: () => invoke<ModeInfo>("get_mode"),
  /** 锁定 / 解除锁定编辑模式 */
  setPinned: (pinned: boolean) => invoke<void>("set_pinned", { pinned }),
  /** 通知后端"正在输入 / 设置面板打开"，期间保持编辑模式 */
  setHold: (hold: boolean) => invoke<void>("set_hold", { hold }),
  /** 取走启动警告 */
  takeWarnings: () => invoke<string[]>("take_warnings"),
  /** 通知后端：前端已启动完成、开始监听事件（提醒从此刻开始触发） */
  frontendReady: () => invoke<void>("frontend_ready"),
  /** 发一条测试通知 */
  testNotification: () => invoke<void>("test_notification"),
  /** 应用信息 */
  appInfo: () => invoke<AppInfo>("app_info"),
  /** 打开数据文件夹 */
  openDataDir: () => invoke<void>("open_data_dir"),
  /** 隐藏窗口 */
  hideWindow: () => invoke<void>("hide_window"),
  /** 退出程序 */
  quitApp: () => invoke<void>("quit_app"),
  /** 验证并启用 GitHub 私有仓库同步 */
  githubSyncConnect: (repo: string, token: string) =>
    invoke<GithubConnectResult>("github_sync_connect", { repo, token }),
  /** 立即与 GitHub 私有仓库双向同步 */
  githubSyncNow: () => invoke<GithubSyncResult>("github_sync_now"),
  /** 断开 GitHub 私有仓库同步 */
  githubSyncDisconnect: () => invoke<Settings>("github_sync_disconnect"),
};

/** 后端推送的事件 */
export const events = {
  /** 窗口模式变化 */
  onModeChanged: (cb: (mode: ModeInfo) => void): Promise<UnlistenFn> =>
    listen<ModeInfo>("mode-changed", (e) => cb(e.payload)),
  /** 快速添加（快捷键 / 托盘触发） */
  onQuickAdd: (cb: () => void): Promise<UnlistenFn> => listen("quick-add", () => cb()),
  /** 打开设置面板（托盘触发） */
  onOpenSettings: (cb: () => void): Promise<UnlistenFn> => listen("open-settings", () => cb()),
  /** 后端修改了设置（例如托盘切换开机自启） */
  onSettingsChanged: (cb: (s: Settings) => void): Promise<UnlistenFn> =>
    listen<Settings>("settings-changed", (e) => cb(e.payload)),
  /** 后端要求显示提示 */
  onToast: (cb: (msg: string) => void): Promise<UnlistenFn> =>
    listen<string>("toast", (e) => cb(e.payload)),
  /** 某条提醒已触发（后端已弹出 Windows 通知） */
  onReminderFired: (cb: (r: FiredReminder) => void): Promise<UnlistenFn> =>
    listen<FiredReminder>("reminder-fired", (e) => cb(e.payload)),
};

/** 窗口操作 */
export const win = {
  /** 从右下角拖动调整窗口大小 */
  startResize: () => getCurrentWindow().startResizeDragging("SouthEast"),
};
