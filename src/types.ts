// 前后端共用的数据类型。
// 必须和 Rust 端 src-tauri/src/models.rs、window_fx.rs、commands.rs、reminders.rs 保持一致（字段名为 camelCase）。

/** 提醒的重复方式 */
export type RepeatKind = "none" | "daily" | "weekly" | "monthly" | "yearly";

/** 重复规则 */
export interface Repeat {
  /** 重复方式 */
  kind: RepeatKind;
  /** 间隔：每 interval 天 / 周 / 月 / 年，最小 1 */
  interval: number;
  /** 每周重复时选中的星期几：0 = 周日，1 = 周一 … 6 = 周六 */
  weekdays: number[];
}

/** 一条待办的提醒设置 */
export interface Reminder {
  /** 第一次提醒的日期 "YYYY-MM-DD"（按 timeZone 时区理解） */
  date: string;
  /** 提醒时刻 "HH:MM"（按 timeZone 时区理解） */
  time: string;
  /** IANA 时区名，例如 "Asia/Shanghai" */
  timeZone: string;
  /** 重复规则 */
  repeat: Repeat;
  /** 下一次提醒的绝对时间（Unix 毫秒）；null 表示没有待触发的提醒 */
  nextAt: number | null;
  /** 最近一次已触发时间（Unix 毫秒，与 Phone ToDo v1.2.0 保持无损互通） */
  lastFiredAt?: number | null;
}

/** 分类 */
export interface Category {
  /** 唯一 id */
  id: string;
  /** 名称 */
  name: string;
  /** 是否折叠 */
  collapsed: boolean;
  /** 最后修改时间（Unix 毫秒，用于与 Phone ToDo 双向同步） */
  updatedAt?: number;
  /** 软删除时间戳（Unix 毫秒） */
  deletedAt?: number | null;
}

/** 单条待办 */
export interface Todo {
  /** 唯一 id */
  id: string;
  /** 待办内容 */
  text: string;
  /** 是否已完成 */
  done: boolean;
  /** 创建时间（Unix 毫秒） */
  createdAt: number;
  /** 完成时间（Unix 毫秒），未完成时为 null */
  doneAt: number | null;
  /** 所属分类 id；null 表示"未分类" */
  categoryId: string | null;
  /** 提醒；null 表示没有 */
  reminder: Reminder | null;
  /** 最后修改时间（Unix 毫秒） */
  updatedAt?: number;
  /** 软删除时间戳（Unix 毫秒） */
  deletedAt?: number | null;
  /** 手机端闹钟级强提醒（桌面端原样保留） */
  strongAlert?: boolean;
  /** 手机端解锁横幅置顶（桌面端原样保留） */
  pinned?: boolean;
}

/** data.json 的完整内容 */
export interface TodoData {
  /** 文件格式版本号 */
  version: number;
  /** 所有分类；数组顺序就是显示顺序 */
  categories: Category[];
  /** "未分类"分组是否折叠 */
  inboxCollapsed: boolean;
  /** 所有待办；数组顺序就是显示顺序 */
  todos: Todo[];
}

/** 悬停唤醒键 */
export type WakeKey = "ctrl" | "alt" | "shift" | "none";

/** 界面主题 */
export type Theme = "dark" | "light";

/** 窗口位置和大小（由后端维护，前端只读） */
export interface WindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** settings.json 的完整内容 */
export interface Settings {
  /** 文件格式版本号 */
  version: number;
  /** 穿透模式（平时）背景不透明度 0~1 */
  passiveOpacity: number;
  /** 穿透模式（平时）文字不透明度 0~1 */
  passiveTextOpacity: number;
  /** 编辑模式背景不透明度 0~1 */
  activeOpacity: number;
  /** 编辑模式文字不透明度 0.1~1 */
  activeTextOpacity: number;
  /** 字体大小 px，8~40 */
  fontSize: number;
  /** 新建提醒时默认的时区（IANA 名称） */
  reminderTimeZone: string;
  /** 主题 */
  theme: Theme;
  /** 悬停唤醒键 */
  wakeKey: WakeKey;
  /** 快捷键：切换编辑模式，如 "Ctrl+Alt+KeyT"；空字符串表示不启用 */
  hotkeyToggle: string;
  /** 快捷键：快速添加；空字符串表示不启用 */
  hotkeyQuickAdd: string;
  /** 开机自启 */
  autostart: boolean;
  /** "已完成"区域是否展开 */
  showDone: boolean;
  /** 窗口位置大小 */
  window: WindowRect | null;
  /** GitHub 私有仓库同步：仓库名（owner/repo） */
  githubSyncRepo?: string;
  /** GitHub 私有仓库同步：Personal Access Token */
  githubSyncToken?: string;
  /** 是否已启用 GitHub 私有仓库同步 */
  githubSyncEnabled?: boolean;
}

/** GitHub 同步返回结果 */
export interface GithubSyncResult {
  data: TodoData;
  message: string;
}

/** GitHub 首次连接并同步返回结果 */
export interface GithubConnectResult {
  settings: Settings;
  data: TodoData;
  message: string;
}

/** 窗口模式 */
export interface ModeInfo {
  /** 是否为编辑模式（可点击） */
  interactive: boolean;
  /** 是否锁定在编辑模式 */
  pinned: boolean;
}

/** 应用信息 */
export interface AppInfo {
  /** 版本号 */
  version: string;
  /** 数据文件夹路径 */
  dataDir: string;
}

/** 后端通知"某条提醒已触发" */
export interface FiredReminder {
  /** 待办 id */
  id: string;
  /** 本次触发对应的 nextAt */
  firedAt: number;
  /** 是否是错过后补发的 */
  late: boolean;
}
