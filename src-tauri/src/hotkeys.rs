//! 全局快捷键注册。
//!
//! 快捷键字符串格式："Ctrl+Alt+KeyT"，修饰键 + 按键代码（和浏览器 KeyboardEvent.code 一致）。
//! 前端设置面板录入快捷键时就按这个格式生成。

use tauri::AppHandle;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use crate::actions;
use crate::models::Settings;

/// 按设置重新注册所有全局快捷键（先全部注销再注册）。
///
/// 返回注册失败的说明列表（比如快捷键被别的软件占用）；全部成功时返回空列表。
pub fn register_all(app: &AppHandle, settings: &Settings) -> Vec<String> {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();

    let mut errors = Vec::new();

    // 呼出 / 收起命令面板
    if !settings.hotkey_toggle.is_empty() {
        let r = gs.on_shortcut(settings.hotkey_toggle.as_str(), |app, _shortcut, event| {
            if event.state == ShortcutState::Pressed {
                actions::toggle_visible(app, false);
            }
        });
        if let Err(e) = r {
            errors.push(format!(
                "快捷键 {} 注册失败（可能被其他软件占用）：{e}",
                settings.hotkey_toggle
            ));
        }
    }

    // 快速添加
    if !settings.hotkey_quick_add.is_empty() {
        let r = gs.on_shortcut(settings.hotkey_quick_add.as_str(), |app, _shortcut, event| {
            if event.state == ShortcutState::Pressed {
                actions::quick_add(app);
            }
        });
        if let Err(e) = r {
            errors.push(format!(
                "快捷键 {} 注册失败（可能被其他软件占用）：{e}",
                settings.hotkey_quick_add
            ));
        }
    }

    errors
}
