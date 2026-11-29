//! 提醒：到点弹出 Windows 通知。
//!
//! ## 分工
//! - 前端（src/reminder.ts）：根据"日期 + 时刻 + 时区 + 重复规则"算出下一次提醒的绝对时间，
//!   写进待办的 `reminder.nextAt`，随待办数据一起保存。
//! - 后端（本文件）：后台线程每 5 秒检查一次，`nextAt` 到了就弹 Windows 通知，
//!   并发 `reminder-fired` 事件给前端；前端收到后算出下一次时间（重复提醒）或清空（一次性提醒）。
//!
//! 这样后端不需要懂时区和重复规则，只认绝对时间；前端即使窗口隐藏时定时器被浏览器降频，
//! 也不影响准时提醒。
//!
//! ## 通知来源
//! Windows 通知需要一个"应用身份"（AppUserModelID）。免安装程序没有开始菜单快捷方式，
//! 所以启动时在注册表 `HKCU\Software\Classes\AppUserModelId\<ID>` 写入名称和图标，
//! 通知上就会显示"DeskTodo"和它的图标。

use std::collections::HashSet;
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use chrono::TimeZone;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_winrt_notification::{Duration as ToastDuration, Scenario, Sound, Toast};
use winreg::enums::HKEY_CURRENT_USER;
use winreg::RegKey;

use crate::state::AppState;

/// 本程序的 AppUserModelID（通知来源身份）
const APP_USER_MODEL_ID: &str = "Self.DeskTodo";
/// 推送给前端的事件：某条提醒已触发
pub const EVENT_REMINDER_FIRED: &str = "reminder-fired";
/// 检查间隔
const POLL_INTERVAL: Duration = Duration::from_secs(5);
/// 超过原定时间多久算"错过的提醒"（例如电脑关机期间到点的提醒，下次启动时补发）
const LATE_THRESHOLD_MS: i64 = 2 * 60 * 1000;
/// 通知图标（编译进 exe，启动时释放到数据文件夹）
const ICON_PNG: &[u8] = include_bytes!("../icons/128x128.png");

/// 发给前端的"提醒已触发"信息。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FiredReminder {
    /// 待办 id
    pub id: String,
    /// 本次触发对应的 nextAt（前端用它判断要不要推进到下一次）
    pub fired_at: i64,
    /// 是否是错过后补发的提醒
    pub late: bool,
}

/// 注册通知身份：写注册表（名称 + 图标），并把当前进程设为这个身份。
/// 失败不影响程序运行，只是通知可能显示不出来或来源显示不对，所以只返回警告。
pub fn register_app_id(data_dir: &Path) -> Result<(), String> {
    // 1. 图标释放到数据文件夹（通知只能引用磁盘上的图片文件）
    let icon = data_dir.join("icon.png");
    if !icon.exists() {
        std::fs::write(&icon, ICON_PNG).map_err(|e| format!("释放通知图标失败：{e}"))?;
    }

    // 2. 注册表：每次启动都写一遍，exe 和数据文件夹挪过位置也能更新图标路径
    let key_path = format!(r"Software\Classes\AppUserModelId\{APP_USER_MODEL_ID}");
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey(&key_path)
        .map_err(|e| format!("注册通知身份失败：{e}"))?;
    key.set_value("DisplayName", &"DeskTodo")
        .and_then(|_| key.set_value("IconUri", &icon.display().to_string()))
        .map_err(|e| format!("注册通知身份失败：{e}"))?;

    // 3. 当前进程使用这个身份
    let wide: Vec<u16> = APP_USER_MODEL_ID.encode_utf16().chain(Some(0)).collect();
    // SAFETY: 传入以 0 结尾的 UTF-16 字符串，函数只读取它
    unsafe {
        windows_sys::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID(wide.as_ptr());
    }
    Ok(())
}

/// 弹出一条 Windows 通知。
///
/// WinRT 通知接口要求在初始化过 COM 的线程上调用，所以交给主线程执行。
/// 使用"提醒"场景：通知会一直停在屏幕上，直到点"知道了"或关掉。
pub fn show_toast(app: &AppHandle, title: String, line1: String, line2: Option<String>) {
    let _ = app.run_on_main_thread(move || {
        let mut toast = Toast::new(APP_USER_MODEL_ID)
            .title(&title)
            .text1(&line1)
            .sound(Some(Sound::Reminder))
            .duration(ToastDuration::Long)
            .scenario(Scenario::Reminder)
            .add_button("知道了", "dismiss");
        if let Some(l2) = &line2 {
            toast = toast.text2(l2);
        }
        if let Err(e) = toast.show() {
            eprintln!("[desk-todo] 通知发送失败：{e}");
        }
    });
}

/// 启动提醒检查线程。
pub fn spawn_scheduler(app: AppHandle) {
    std::thread::spawn(move || {
        // 本次运行中已经触发过的 (待办 id, nextAt)，防止前端还没推进 nextAt 时重复弹通知
        let mut fired: HashSet<(String, i64)> = HashSet::new();

        loop {
            std::thread::sleep(POLL_INTERVAL);
            let state = app.state::<AppState>();

            // 前端准备好之前不触发，否则前端收不到事件、无法推进到下一次提醒
            if !state.is_frontend_ready() {
                continue;
            }

            let now = now_ms();
            let data = state.todos();
            for todo in data.todos.iter().filter(|t| !t.done && t.deleted_at.is_none()) {
                let Some(rem) = &todo.reminder else { continue };
                let Some(at) = rem.next_at else { continue };
                if at > now || !fired.insert((todo.id.clone(), at)) {
                    continue;
                }

                let late = now - at > LATE_THRESHOLD_MS;
                let category = todo
                    .category_id
                    .as_ref()
                    .and_then(|cid| data.categories.iter().find(|c| &c.id == cid))
                    .map(|c| c.name.clone());

                // 第二行：分类 + 原定时间
                let when = if late {
                    format!("错过的提醒，原定本机时间 {}", format_local(at))
                } else {
                    format!("{} {}", tz_label(&rem.time_zone), rem.time)
                };
                let line2 = match category {
                    Some(c) => format!("{c} · {when}"),
                    None => when,
                };

                show_toast(&app, "⏰ 待办提醒".into(), todo.text.clone(), Some(line2));
                let _ = app.emit(
                    EVENT_REMINDER_FIRED,
                    FiredReminder {
                        id: todo.id.clone(),
                        fired_at: at,
                        late,
                    },
                );
            }

            // 碎碎念收纳提醒（满足条数阈值或超过最长间隔天数时，每天最多弹一次轻提醒）
            let settings = state.settings();
            if settings.memo_tidy_enabled {
                let today_str = chrono::Local::now().format("%Y-%m-%d").to_string();
                if settings.memo_last_reminded_day != today_str {
                    let active_memos: Vec<_> = data
                        .memos
                        .iter()
                        .filter(|m| m.deleted_at.is_none() && !m.archived)
                        .collect();
                    let count = active_memos.len() as u32;
                    if count > 0 {
                        let over_count = count >= settings.memo_tidy_threshold;
                        let oldest = active_memos.iter().map(|m| m.created_at).min().unwrap_or(now);
                        let baseline = data.memo_last_tidied_at.unwrap_or(oldest);
                        let elapsed_days = ((now - baseline).max(0) / 86_400_000) as u32;
                        let over_days =
                            settings.memo_tidy_max_days > 0 && elapsed_days >= settings.memo_tidy_max_days;

                        if over_count || over_days {
                            let msg = if over_count {
                                format!(
                                    "未收纳碎碎念已达 {count} 条（上限 {} 条），抽空整理一下吧",
                                    settings.memo_tidy_threshold
                                )
                            } else {
                                format!("已有 {elapsed_days} 天未收纳碎碎念（当前 {count} 条），抽空理一理吧")
                            };
                            show_toast(&app, "碎碎念该收纳了".into(), msg, Some("打开 DeskTodo 切到「碎碎念」逐条归档".into()));
                            let mut next = settings.clone();
                            next.memo_last_reminded_day = today_str;
                            let _ = state.replace_settings(next);
                        }
                    }
                }
            }
        }
    });
}

/// 当前时间（Unix 毫秒）。
fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 把绝对时间格式化成电脑本地时间 "10/29 18:00"。
fn format_local(ms: i64) -> String {
    chrono::Local
        .timestamp_millis_opt(ms)
        .single()
        .map(|t| t.format("%m/%d %H:%M").to_string())
        .unwrap_or_default()
}

/// 常用时区的中文名，其余直接显示 IANA 名称。和前端 src/reminder.ts 的 TIME_ZONES 对应。
fn tz_label(tz: &str) -> String {
    match tz {
        "Asia/Shanghai" => "北京时间",
        "America/Los_Angeles" => "美西时间",
        "America/Denver" => "美山地时间",
        "America/Chicago" => "美中时间",
        "America/New_York" => "美东时间",
        "Europe/London" => "伦敦时间",
        "Europe/Berlin" => "柏林时间",
        "Asia/Tokyo" => "东京时间",
        "Asia/Singapore" => "新加坡时间",
        "UTC" => "UTC",
        other => other,
    }
    .to_string()
}
