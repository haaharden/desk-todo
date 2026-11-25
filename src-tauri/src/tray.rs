//! 系统托盘图标和菜单。
//!
//! - 左键单击：切换编辑模式
//! - 右键：菜单（切换编辑模式 / 快速添加 / 显示隐藏 / 设置 / 开机自启 / 退出）
//!
//! 托盘是"保底入口"：快捷键冲突、窗口被拖到屏幕外时，都能从这里找回窗口。

use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

use crate::actions::{self, EVENT_TOAST};
use crate::state::{lock, AppState};

/// 创建托盘图标。`autostart` 是"开机自启"菜单项的初始勾选状态。
pub fn create(app: &AppHandle, autostart: bool) -> tauri::Result<()> {
    let toggle = MenuItem::with_id(app, "toggle", "切换编辑模式", true, None::<&str>)?;
    let quick = MenuItem::with_id(app, "quick", "快速添加", true, None::<&str>)?;
    let show = MenuItem::with_id(app, "show", "显示 / 隐藏", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "设置…", true, None::<&str>)?;
    let auto = CheckMenuItem::with_id(app, "autostart", "开机自启", true, autostart, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;

    let menu = Menu::with_items(
        app,
        &[&toggle, &quick, &show, &settings, &sep1, &auto, &sep2, &quit],
    )?;

    // 记下"开机自启"菜单项，设置面板里改了自启时要同步勾选
    *lock(&app.state::<AppState>().autostart_item) = Some(auto);

    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("DeskTodo 桌面待办")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "toggle" => actions::toggle_pinned(app),
            "quick" => actions::quick_add(app),
            "show" => actions::toggle_visible(app),
            "settings" => actions::open_settings(app),
            "autostart" => {
                // 点击后菜单项会自动翻转勾选，这里以设置为准重新计算
                let enable = !app.state::<AppState>().settings().autostart;
                if let Err(e) = actions::set_autostart(app, enable) {
                    actions::sync_tray_autostart(app, !enable);
                    let _ = app.emit(EVENT_TOAST, e);
                }
            }
            "quit" => actions::quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                actions::toggle_pinned(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}
