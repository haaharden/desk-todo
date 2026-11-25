//! 通用操作：托盘菜单、全局快捷键、前端命令都可能触发同一个动作，统一放在这里。

use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::autostart;
use crate::state::{lock, AppState};
use crate::window_fx::MAIN_LABEL;

/// 推送给前端的事件：快速添加（前端聚焦到输入框）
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

/// 显示窗口。
pub fn show_window(app: &AppHandle) {
    if let Some(w) = main_window(app) {
        let _ = w.show();
        app.state::<AppState>().fx.set_visible(app, true);
    }
}

/// 隐藏窗口（同时解除锁定的编辑模式，下次显示时回到穿透模式）。
pub fn hide_window(app: &AppHandle) {
    if let Some(w) = main_window(app) {
        let state = app.state::<AppState>();
        state.fx.set_pinned(app, false);
        let _ = w.hide();
        state.fx.set_visible(app, false);
    }
}

/// 显示 / 隐藏 切换。
pub fn toggle_visible(app: &AppHandle) {
    let visible = main_window(app)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    if visible {
        hide_window(app);
    } else {
        show_window(app);
    }
}

/// 切换"锁定编辑模式"。进入时顺便显示窗口并获取焦点，方便直接打字。
pub fn toggle_pinned(app: &AppHandle) {
    let state = app.state::<AppState>();
    let pin = !state.fx.is_pinned();
    if pin {
        show_window(app);
        state.fx.set_pinned(app, true);
        if let Some(w) = main_window(app) {
            let _ = w.set_focus();
        }
    } else {
        state.fx.set_pinned(app, false);
    }
}

/// 快速添加：显示窗口、进入编辑模式、通知前端聚焦输入框。
///
/// 这里先替前端打开 hold，保证窗口立即可输入；
/// 前端输入框失去焦点时会自己把 hold 关掉，窗口回到穿透模式。
pub fn quick_add(app: &AppHandle) {
    show_window(app);
    app.state::<AppState>().fx.set_hold(app, true);
    if let Some(w) = main_window(app) {
        let _ = w.set_focus();
    }
    let _ = app.emit(EVENT_QUICK_ADD, ());
}

/// 打开设置面板。
pub fn open_settings(app: &AppHandle) {
    show_window(app);
    if let Some(w) = main_window(app) {
        let _ = w.set_focus();
    }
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
