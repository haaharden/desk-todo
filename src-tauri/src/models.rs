//! 数据模型：待办数据和设置。
//!
//! 这些结构体会序列化成 JSON 文件（data.json / settings.json），
//! 也会原样传给前端，所以字段名统一用 camelCase，和前端 src/types.ts 保持一致。

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// 数据文件格式版本号。以后字段有不兼容变化时递增，用来做迁移。
///
/// - v1：只有待办列表
/// - v2：新增分类（categories）和提醒（reminder）
/// - v3：新增 updatedAt / deletedAt 软删除墓碑及 Phone ToDo 字段（strongAlert / pinned），兼容 v1/v2
/// - v4：新增规划周期（planScope / planTarget）、两层子任务（parentId）与每日习惯（habits），完全兼容 v1~v3
/// - v5：新增碎碎念（memos）与跨端收纳计时（memoLastTidiedAt），完全兼容 v1~v4
pub const DATA_VERSION: u32 = 5;

/// 碎碎念条目（无勾选框、支持单条收纳归档与软删除同步）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Memo {
    pub id: String,
    pub content: String,
    #[serde(default)]
    pub archived: bool,
    #[serde(default)]
    pub archived_at: Option<i64>,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
    #[serde(default)]
    pub deleted_at: Option<i64>,
}

/// 规划层级（与定时提醒解耦）。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PlanScope {
    /// 要做的事 / 待办池（未排期，不进今日、不标红遗留）
    Backlog,
    /// 日规划（planTarget = "YYYY-MM-DD"）
    Day,
    /// 周规划（planTarget = "YYYY-Www"，ISO 周）
    Week,
    /// 月规划（planTarget = "YYYY-MM"）
    Month,
}

/// 习惯频率类型。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum HabitFrequencyKind {
    /// 每天
    #[serde(rename = "daily")]
    Daily,
    /// 每周指定星期几
    #[serde(rename = "weekdays")]
    Weekdays,
    /// 弹性频次：每周完成 N 次（不限周几）
    #[serde(rename = "weeklyCount")]
    WeeklyCount,
}

fn default_habit_weekly_target() -> u32 {
    3
}

fn default_habit_color() -> String {
    "pine".into()
}

/// 每日 / 弹性习惯。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Habit {
    /// 唯一 id
    pub id: String,
    /// 习惯名称
    pub name: String,
    /// 频率类型
    pub frequency_kind: HabitFrequencyKind,
    /// frequencyKind == "weekdays" 时选中的星期几（0=周日, 1=周一 ... 6=周六）
    #[serde(default)]
    pub weekdays: Vec<u8>,
    /// frequencyKind == "weeklyCount" 时每周目标次数（1~7）
    #[serde(default = "default_habit_weekly_target")]
    pub weekly_target: u32,
    /// 可选提醒时刻 "HH:MM"
    #[serde(default)]
    pub reminder_time: Option<String>,
    /// 色彩标识
    #[serde(default = "default_habit_color")]
    pub color: String,
    /// 已打卡日期列表（升序去重，"YYYY-MM-DD"）
    #[serde(default)]
    pub completed_dates: Vec<String>,
    /// 单日打卡/取消打卡的最后修改时间（用于双端无冲突合并）
    #[serde(default)]
    pub check_updated_at: BTreeMap<String, i64>,
    /// 是否归档暂停
    #[serde(default)]
    pub archived: bool,
    /// 创建时间（Unix 毫秒）
    #[serde(default)]
    pub created_at: i64,
    /// 最后修改时间（Unix 毫秒）
    #[serde(default)]
    pub updated_at: i64,
    /// 软删除时间（Unix 毫秒）
    #[serde(default)]
    pub deleted_at: Option<i64>,
}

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
    /// 父任务 id；为空表示顶层任务，非空表示两层子任务
    #[serde(default)]
    pub parent_id: Option<String>,
    /// 规划层级（backlog / day / week / month）；为空表示旧版 v3 待办语义
    #[serde(default)]
    pub plan_scope: Option<PlanScope>,
    /// 规划目标周期标识（"YYYY-MM-DD" / "YYYY-Www" / "YYYY-MM"）
    #[serde(default)]
    pub plan_target: Option<String>,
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
    /// 所有习惯；数组顺序就是显示顺序
    #[serde(default)]
    pub habits: Vec<Habit>,
    /// 所有碎碎念（按创建时间倒序展示）
    #[serde(default)]
    pub memos: Vec<Memo>,
    /// 最近一次收纳碎碎念的时间（Unix 毫秒，用于跨端同步周期提醒计时）
    #[serde(default)]
    pub memo_last_tidied_at: Option<i64>,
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
            habits: Vec::new(),
            memos: Vec::new(),
            memo_last_tidied_at: None,
        }
    }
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

/// 命令面板大小（物理像素），用于记忆用户手动调整后的尺寸。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PanelSize {
    /// 窗口宽度
    pub width: u32,
    /// 窗口高度
    pub height: u32,
}

/// settings.json 的完整内容。
///
/// 结构体级别的 `#[serde(default)]` 表示：文件里缺少的字段用默认值补齐，
/// 旧版 settings.json 中残留的透明/穿透字段会自动忽略，实现无痛升级。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// 文件格式版本号
    pub version: u32,
    /// 字体大小（px），8 ~ 40
    pub font_size: u32,
    /// 新建提醒时默认使用的时区（IANA 名称，例如 "Asia/Shanghai"）
    pub reminder_time_zone: String,
    /// 界面主题
    pub theme: Theme,
    /// 全局快捷键：呼出 / 收起面板，例如 "Ctrl+Alt+KeyT"；空字符串表示不启用
    pub hotkey_toggle: String,
    /// 全局快捷键：快速添加待办；空字符串表示不启用
    pub hotkey_quick_add: String,
    /// 是否开机自启（开机时静默驻留托盘）
    pub autostart: bool,
    /// "已完成"区域是否展开
    pub show_done: bool,
    /// 面板尺寸；为空表示使用默认尺寸（420×540）
    pub panel_size: Option<PanelSize>,
    /// GitHub 私有仓库同步：仓库名（owner/repo）
    pub github_sync_repo: String,
    /// GitHub 私有仓库同步：Personal Access Token
    pub github_sync_token: String,
    /// 是否已启用 GitHub 私有仓库同步
    pub github_sync_enabled: bool,
    /// GitHub Releases 在线热更新监听仓库（owner/repo），默认 haaharden/desk-todo
    pub github_update_repo: String,
    /// 是否开启碎碎念收纳提醒
    pub memo_tidy_enabled: bool,
    /// 碎碎念膨胀提醒条数阈值（5~100，默认 20）
    pub memo_tidy_threshold: u32,
    /// 碎碎念最长提醒间隔天数（0 表示关闭按天提醒，1~60 天，默认 7 天）
    pub memo_tidy_max_days: u32,
    /// 最近一次已弹出或忽略碎碎念收纳提醒的本地日期 "YYYY-MM-DD"
    pub memo_last_reminded_day: String,
}

impl Default for Settings {
    /// 第一次运行时的默认设置
    fn default() -> Self {
        Self {
            version: DATA_VERSION,
            font_size: 14,
            reminder_time_zone: "Asia/Shanghai".into(),
            theme: Theme::Dark,
            hotkey_toggle: "Ctrl+Alt+KeyT".into(),
            hotkey_quick_add: "Ctrl+Alt+KeyN".into(),
            autostart: false,
            show_done: false,
            panel_size: None,
            github_sync_repo: String::new(),
            github_sync_token: String::new(),
            github_sync_enabled: false,
            github_update_repo: crate::updater::DEFAULT_UPDATE_REPO.into(),
            memo_tidy_enabled: true,
            memo_tidy_threshold: 20,
            memo_tidy_max_days: 7,
            memo_last_reminded_day: String::new(),
        }
    }
}

impl Settings {
    /// 把数值类设置限制在合理范围内，防止手改配置文件写出离谱的值。
    pub fn sanitized(mut self) -> Self {
        self.font_size = self.font_size.clamp(8, 40);
        self.reminder_time_zone = self.reminder_time_zone.trim().to_string();
        if self.reminder_time_zone.is_empty() {
            self.reminder_time_zone = "Asia/Shanghai".into();
        }
        self.hotkey_toggle = self.hotkey_toggle.trim().to_string();
        self.hotkey_quick_add = self.hotkey_quick_add.trim().to_string();
        self.github_sync_repo = self.github_sync_repo.trim().to_string();
        self.github_sync_token = self.github_sync_token.trim().to_string();
        self.github_update_repo = self.github_update_repo.trim().to_string();
        if self.github_update_repo.is_empty() {
            self.github_update_repo = crate::updater::DEFAULT_UPDATE_REPO.into();
        }
        self.memo_tidy_threshold = self.memo_tidy_threshold.clamp(5, 100);
        self.memo_tidy_max_days = self.memo_tidy_max_days.min(60);
        self.memo_last_reminded_day = self.memo_last_reminded_day.trim().to_string();
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_settings_json_migrates_without_inheriting_corner_window() {
        let legacy = r#"{
            "version": 3,
            "passiveOpacity": 0.35,
            "passiveTextOpacity": 0.9,
            "activeOpacity": 0.92,
            "activeTextOpacity": 1.0,
            "fontSize": 16,
            "reminderTimeZone": "Asia/Shanghai",
            "theme": "light",
            "wakeKey": "ctrl",
            "hotkeyToggle": "Ctrl+Alt+KeyT",
            "hotkeyQuickAdd": "Ctrl+Alt+KeyN",
            "autostart": true,
            "showDone": true,
            "window": { "x": 1600, "y": 600, "width": 300, "height": 420 },
            "githubSyncRepo": "haaharden/todo-sync",
            "githubSyncToken": "ghp_secret",
            "githubSyncEnabled": true
        }"#;
        let parsed: Settings = serde_json::from_str(legacy).unwrap();
        assert_eq!(parsed.font_size, 16);
        assert_eq!(parsed.theme, Theme::Light);
        assert!(parsed.autostart);
        assert!(parsed.show_done);
        assert_eq!(parsed.hotkey_toggle, "Ctrl+Alt+KeyT");
        assert_eq!(parsed.github_sync_repo, "haaharden/todo-sync");
        assert_eq!(parsed.github_sync_token, "ghp_secret");
        assert!(parsed.github_sync_enabled);
        assert_eq!(parsed.panel_size, None);
    }
}
