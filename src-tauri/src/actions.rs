//! 通用操作：托盘菜单、全局快捷键、前端命令都可能触发同一个动作，统一放在这里。

use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::autostart;
use crate::state::{lock, AppState};
use crate::window_fx::{self, MAIN_LABEL};

/// 推送给前端的事件：面板已呼出（前端刷新时间显示并聚焦输入框）
pub const EVENT_PANEL_SHOWN: &str = "panel-shown";
/// 推送给前端的事件：快速添加（前端关闭子面板并聚焦输入框）
pub const EVENT_QUICK_ADD: &str = "quick-add";
/// 推送给前端的事件：打开设置面板
pub const EVENT_OPEN_SETTINGS: &str = "open-settings";
/// 推送给前端的事件：设置在后端被修改了（比如托盘里切换了开机自启），载荷是最新设置
pub const EVENT_SETTINGS_CHANGED: &str = "settings-changed";
/// 推送给前端的事件：显示一条提示，载荷是提示文字
pub const EVENT_TOAST: &str = "toast";

/// 取主窗口。
fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(MAIN_LABEL)
}

/// 居中呼出命令面板并获取焦点。
pub fn show_window(app: &AppHandle) {
    if let Some(w) = main_window(app) {
        let state = app.state::<AppState>();
        let saved_size = state.settings().panel_size;
        window_fx::position_centered(&w, saved_size);
        state.fx.mark_shown();
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        let _ = app.emit(EVENT_PANEL_SHOWN, ());
    }
}

/// 隐藏命令面板回托盘（同时解除图钉固定和失焦锁定）。
pub fn hide_window(app: &AppHandle) {
    if let Some(w) = main_window(app) {
        let state = app.state::<AppState>();
        state.fx.set_pinned(app, false);
        state.fx.set_blur_lock(false);
        let _ = w.hide();
    }
}

/// 窗口失去焦点时调用：未图钉固定且未处于子面板/弹窗状态时自动隐藏。
pub fn hide_on_blur(app: &AppHandle) {
    let Some(w) = main_window(app) else { return };
    if !w.is_visible().unwrap_or(false) {
        return;
    }
    let state = app.state::<AppState>();
    if state.fx.try_consume_blur_hide() {
        let _ = w.hide();
    }
}

/// 呼出 / 收起切换。`from_tray` 为 true 时防止"点托盘先触发失焦隐藏、随即又重新弹出"。
pub fn toggle_visible(app: &AppHandle, from_tray: bool) {
    let state = app.state::<AppState>();
    if from_tray && state.fx.was_hidden_by_blur_recently() {
        return;
    }
    let visible = main_window(app)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    if visible {
        hide_window(app);
    } else {
        show_window(app);
    }
}

/// 快速添加：呼出命令面板，通知前端关闭覆层并聚焦输入框。
pub fn quick_add(app: &AppHandle) {
    let visible = main_window(app)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    if !visible {
        show_window(app);
    } else if let Some(w) = main_window(app) {
        app.state::<AppState>().fx.mark_shown();
        let _ = w.set_focus();
    }
    let _ = app.emit(EVENT_QUICK_ADD, ());
}

/// 打开设置面板（打开期间自动保持不因切窗失焦收起，方便去浏览器复制 Token）。
pub fn open_settings(app: &AppHandle) {
    app.state::<AppState>().fx.set_blur_lock(true);
    show_window(app);
    let _ = app.emit(EVENT_OPEN_SETTINGS, ());
}

/// 开启 / 关闭开机自启（托盘菜单用），并保存设置、同步给前端。
pub fn set_autostart(app: &AppHandle, enable: bool) -> Result<(), String> {
    autostart::apply(enable)?;
    let state = app.state::<AppState>();
    let mut s = state.settings();
    s.autostart = enable;
    state.replace_settings(s.clone())?;
    sync_tray_autostart(app, enable);
    let _ = app.emit(EVENT_SETTINGS_CHANGED, s);
    Ok(())
}

/// 同步托盘菜单"开机自启"的勾选状态。
pub fn sync_tray_autostart(app: &AppHandle, enable: bool) {
    let state = app.state::<AppState>();
    let item = lock(&state.autostart_item);
    if let Some(item) = item.as_ref() {
        let _ = item.set_checked(enable);
    }
}

/// 退出程序（先把未保存的设置写盘）。
pub fn quit(app: &AppHandle) {
    app.state::<AppState>().flush_settings();
    app.exit(0);
}
