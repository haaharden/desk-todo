//! 数据模型：待办数据和设置。
//!
//! 这些结构体会序列化成 JSON 文件（data.json / settings.json），
//! 也会原样传给前端，所以字段名统一用 camelCase，和前端 src/types.ts 保持一致。

use serde::{Deserialize, Serialize};

/// 数据文件格式版本号。以后字段有不兼容变化时递增，用来做迁移。
///
/// - v1：只有待办列表
/// - v2：新增分类（categories）和提醒（reminder）
/// - v3：新增 updatedAt / deletedAt 软删除墓碑及 Phone ToDo 字段（strongAlert / pinned），兼容 v1/v2
pub const DATA_VERSION: u32 = 3;

/// 提醒的重复方式。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RepeatKind {
    /// 不重复，只提醒一次
    None,
    /// 每 N 天
    Daily,
    /// 每 N 周的指定星期几
    Weekly,
    /// 每 N 个月的同一天
    Monthly,
    /// 每 N 年的同月同日
    Yearly,
}

/// 重复规则。具体怎么算下一次提醒时间由前端 src/reminder.ts 负责。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Repeat {
    /// 重复方式
    pub kind: RepeatKind,
    /// 间隔：每 interval 天 / 周 / 月 / 年，最小为 1
    #[serde(default = "default_interval")]
    pub interval: u32,
    /// 每周重复时选中的星期几，0 = 周日，1 = 周一 … 6 = 周六
    #[serde(default)]
    pub weekdays: Vec<u8>,
}

/// serde 默认值：重复间隔
fn default_interval() -> u32 {
    1
}

/// 一条待办的提醒设置。
///
/// 日期和时间按 `time_zone` 时区来理解（例如北京时间），不受电脑本地时区影响；
/// 前端把它换算成绝对时间写进 `next_at`，后端只看 `next_at` 决定什么时候弹通知。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Reminder {
    /// 第一次提醒的日期 "YYYY-MM-DD"（time_zone 时区的日期）
    pub date: String,
    /// 提醒时刻 "HH:MM"（time_zone 时区的时刻）
    pub time: String,
    /// IANA 时区名，例如 "Asia/Shanghai"
    pub time_zone: String,
    /// 重复规则
    pub repeat: Repeat,
    /// 下一次提醒的绝对时间（Unix 毫秒）；为空表示没有待触发的提醒（一次性提醒已经提醒过）
    #[serde(default)]
    pub next_at: Option<i64>,
    /// 最近一次已触发时间（Unix 毫秒，与 Phone ToDo v1.2.0 保持无损互通）
    #[serde(default)]
    pub last_fired_at: Option<i64>,
}

/// 分类。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Category {
    /// 唯一 id，由前端生成
    pub id: String,
    /// 分类名称
    pub name: String,
    /// 是否折叠
    #[serde(default)]
    pub collapsed: bool,
    /// 最后修改时间（Unix 毫秒，用于双向同步合并）
    #[serde(default)]
    pub updated_at: i64,
    /// 软删除时间（Unix 毫秒，用于防止已删除分类同步复活）
    #[serde(default)]
    pub deleted_at: Option<i64>,
}

/// 单条待办。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Todo {
    /// 唯一 id，由前端生成
    pub id: String,
    /// 待办内容
    pub text: String,
    /// 是否已完成
    pub done: bool,
    /// 创建时间（Unix 毫秒）
    pub created_at: i64,
    /// 完成时间（Unix 毫秒），未完成时为空
    #[serde(default)]
    pub done_at: Option<i64>,
    /// 所属分类 id；为空表示"未分类"
    #[serde(default)]
    pub category_id: Option<String>,
    /// 提醒；为空表示没有提醒
    #[serde(default)]
    pub reminder: Option<Reminder>,
    /// 最后修改时间（Unix 毫秒，用于双向同步合并）
    #[serde(default)]
    pub updated_at: i64,
    /// 软删除时间（Unix 毫秒）
    #[serde(default)]
    pub deleted_at: Option<i64>,
    /// 手机端闹钟级强提醒（桌面端原样保留）
    #[serde(default)]
    pub strong_alert: bool,
    /// 手机端解锁横幅置顶（桌面端原样保留）
    #[serde(default)]
    pub pinned: bool,
}

/// data.json 的完整内容。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoData {
    /// 文件格式版本号
    #[serde(default = "default_data_version")]
    pub version: u32,
    /// 所有分类；数组顺序就是界面上的显示顺序
    #[serde(default)]
    pub categories: Vec<Category>,
    /// "未分类"分组是否折叠
    #[serde(default)]
    pub inbox_collapsed: bool,
    /// 所有待办；数组顺序就是界面上的显示顺序
    #[serde(default)]
    pub todos: Vec<Todo>,
}

/// serde 默认值：数据版本号
fn default_data_version() -> u32 {
    DATA_VERSION
}

impl Default for TodoData {
    /// 空的待办数据（第一次运行时使用）
    fn default() -> Self {
        Self {
            version: DATA_VERSION,
            categories: Vec::new(),
            inbox_collapsed: false,
            todos: Vec::new(),
        }
    }
}

/// "按住哪个键悬停唤醒"窗口。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum WakeKey {
    /// 按住 Ctrl
    Ctrl,
    /// 按住 Alt
    Alt,
    /// 按住 Shift
    Shift,
    /// 关闭悬停唤醒，只能用快捷键或托盘切换
    None,
}

/// 界面主题。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    /// 深色背景、浅色文字
    Dark,
    /// 浅色背景、深色文字
    Light,
}

/// 窗口位置和大小（物理像素），用于下次启动时恢复。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WindowRect {
    /// 窗口左上角 x
    pub x: i32,
    /// 窗口左上角 y
    pub y: i32,
    /// 窗口宽度
    pub width: u32,
    /// 窗口高度
    pub height: u32,
}

/// settings.json 的完整内容。
///
/// 结构体级别的 `#[serde(default)]` 表示：文件里缺少的字段用默认值补齐，
/// 这样以后新增设置项时，旧的 settings.json 也能正常读取。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// 文件格式版本号
    pub version: u32,
    /// 穿透模式（平时）的背景不透明度，0.0 ~ 1.0
    pub passive_opacity: f64,
    /// 穿透模式（平时）的文字不透明度，0.0 ~ 1.0（0 = 平时完全看不见，只在唤醒时显示）
    pub passive_text_opacity: f64,
    /// 编辑模式的背景不透明度，0.0 ~ 1.0
    pub active_opacity: f64,
    /// 编辑模式的文字不透明度，0.1 ~ 1.0（不能为 0，否则编辑时什么都看不见）
    pub active_text_opacity: f64,
    /// 字体大小（px），8 ~ 40
    pub font_size: u32,
    /// 新建提醒时默认使用的时区（IANA 名称，例如 "Asia/Shanghai"）
    pub reminder_time_zone: String,
    /// 界面主题
    pub theme: Theme,
    /// 悬停唤醒按键
    pub wake_key: WakeKey,
    /// 全局快捷键：切换编辑模式，例如 "Ctrl+Alt+KeyT"；空字符串表示不启用
    pub hotkey_toggle: String,
    /// 全局快捷键：快速添加待办；空字符串表示不启用
    pub hotkey_quick_add: String,
    /// 是否开机自启
    pub autostart: bool,
    /// "已完成"区域是否展开
    pub show_done: bool,
    /// 上次关闭时的窗口位置和大小；为空表示使用默认位置（主屏右上角）
    pub window: Option<WindowRect>,
    /// GitHub 私有仓库同步：仓库名（owner/repo）
    pub github_sync_repo: String,
    /// GitHub 私有仓库同步：Personal Access Token
    pub github_sync_token: String,
    /// 是否已启用 GitHub 私有仓库同步
    pub github_sync_enabled: bool,
}

impl Default for Settings {
    /// 第一次运行时的默认设置
    fn default() -> Self {
        Self {
            version: DATA_VERSION,
            passive_opacity: 0.35,
            passive_text_opacity: 0.9,
            active_opacity: 0.92,
            active_text_opacity: 1.0,
            font_size: 14,
            reminder_time_zone: "Asia/Shanghai".into(),
            theme: Theme::Dark,
            wake_key: WakeKey::Ctrl,
            hotkey_toggle: "Ctrl+Alt+KeyT".into(),
            hotkey_quick_add: "Ctrl+Alt+KeyN".into(),
            autostart: false,
            show_done: false,
            window: None,
            github_sync_repo: String::new(),
            github_sync_token: String::new(),
            github_sync_enabled: false,
        }
    }
}

impl Settings {
    /// 把数值类设置限制在合理范围内，防止手改配置文件写出离谱的值。
    pub fn sanitized(mut self) -> Self {
        self.passive_opacity = self.passive_opacity.clamp(0.0, 1.0);
        self.passive_text_opacity = self.passive_text_opacity.clamp(0.0, 1.0);
        self.active_opacity = self.active_opacity.clamp(0.0, 1.0);
        self.active_text_opacity = self.active_text_opacity.clamp(0.1, 1.0);
        self.font_size = self.font_size.clamp(8, 40);
        self.reminder_time_zone = self.reminder_time_zone.trim().to_string();
        if self.reminder_time_zone.is_empty() {
            self.reminder_time_zone = "Asia/Shanghai".into();
        }
        self.hotkey_toggle = self.hotkey_toggle.trim().to_string();
        self.hotkey_quick_add = self.hotkey_quick_add.trim().to_string();
        self.github_sync_repo = self.github_sync_repo.trim().to_string();
        self.github_sync_token = self.github_sync_token.trim().to_string();
        self
    }
}
