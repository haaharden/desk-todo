//! DeskTodo 程序入口（方案 A：快捷键呼出式命令面板）。
//!
//! 启动流程：
//! 1. 找到数据文件夹，备份 data.json，读取设置
//! 2. 创建 Tauri 应用：单实例、全局快捷键插件、共享状态、前端命令
//! 3. setup 中：定位居中尺寸 → 注册快捷键 → 注册通知身份 → 创建托盘
//!    → 启动后台线程（设置自动保存、提醒检查）；
//!    开机自启（带 `--silent`）时静默驻留托盘，手动双击启动时居中呼出面板
//! 4. 退出时把未保存的设置写盘

// 发布版不弹出黑色控制台窗口
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod actions;
mod autostart;
mod commands;
mod github_sync;
mod hotkeys;
mod models;
mod reminders;
mod state;
mod storage;
mod tray;
mod updater;
mod window_fx;

use tauri::{Manager, RunEvent, WindowEvent};

use crate::models::PanelSize;
use crate::state::AppState;
use crate::storage::Storage;
use crate::window_fx::MAIN_LABEL;

fn main() {
    let start_silent = std::env::args().any(|a| a == "--silent");
    updater::cleanup_stale_files();

    // ---- 1. 数据和设置 ----
    let storage = Storage::locate();
    storage.backup_on_startup();
    let (settings, settings_warn) = storage.load_settings();
    let app_state = AppState::new(storage, settings);
    if let Some(w) = settings_warn {
        app_state.push_warning(w);
    }

    // ---- 2. 创建应用 ----
    let app = tauri::Builder::default()
        // 单实例必须第一个注册：再次双击 exe 时，居中呼出已运行的面板
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            actions::show_window(app);
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(app_state)
        .setup(move |app| {
            let handle = app.handle().clone();
            let state = handle.state::<AppState>();
            let settings = state.settings();
            let window = handle
                .get_webview_window(MAIN_LABEL)
                .expect("找不到主窗口，请检查 tauri.conf.json");

            // 预定位到当前显示器居中位置，避免首次呼出闪跳
            window_fx::position_centered(&window, settings.panel_size);

            // 全局快捷键；失败（被占用）不影响启动，提示用户去设置里改
            for e in hotkeys::register_all(&handle, &settings) {
                state.push_warning(e);
            }

            // 开机自启：每次启动刷新一下 exe 路径及 --silent 参数（exe 可能被挪过位置）
            if settings.autostart {
                if let Err(e) = autostart::apply(true) {
                    state.push_warning(e);
                }
            }

            // 通知身份（提醒弹窗显示为"DeskTodo"）
            if let Err(e) = reminders::register_app_id(&state.storage.dir) {
                state.push_warning(e);
            }

            tray::create(&handle, settings.autostart)?;
            state::spawn_settings_flusher(handle.clone());
            reminders::spawn_scheduler(handle.clone());

            // 手动双击启动时直接居中呼出；开机自启（--silent）则静默驻留托盘
            if !start_silent {
                actions::show_window(&handle);
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            let state = window.state::<AppState>();
            match event {
                // 记录用户手动调整的面板尺寸（由后台线程延迟写盘）
                WindowEvent::Resized(size) => {
                    if size.width >= 360 && size.height >= 320 {
                        state.set_panel_size(PanelSize {
                            width: size.width,
                            height: size.height,
                        });
                    }
                }
                // 点击窗口外部（失焦）：未图钉固定时自动收起回托盘
                WindowEvent::Focused(false) => {
                    actions::hide_on_blur(window.app_handle());
                }
                // Alt+F4 之类的关闭请求：只隐藏，不退出（退出走托盘菜单）
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    actions::hide_window(window.app_handle());
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::load_todos,
            commands::save_todos,
            commands::get_settings,
            commands::update_settings,
            commands::get_mode,
            commands::set_pinned,
            commands::set_blur_lock,
            commands::take_warnings,
            commands::frontend_ready,
            commands::test_notification,
            commands::app_info,
            commands::open_data_dir,
            commands::hide_window,
            commands::quit_app,
            commands::github_sync_connect,
            commands::github_sync_now,
            commands::github_sync_disconnect,
            commands::check_update,
            commands::install_update,
            commands::open_external_url,
        ])
        .build(tauri::generate_context!())
        .expect("DeskTodo 启动失败");

    // ---- 4. 运行，退出时保存设置 ----
    app.run(|app, event| {
        if let RunEvent::Exit = event {
            app.state::<AppState>().flush_settings();
        }
    });
}
