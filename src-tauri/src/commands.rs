//! 提供给前端调用的命令（前端用 `invoke("命令名", 参数)` 调用）。
//!
//! 对应前端 src/api.ts，两边的命令名和参数名要保持一致。

use serde::Serialize;
use tauri::{AppHandle, State};

use crate::actions;
use crate::autostart;
use crate::github_sync;
use crate::hotkeys;
use crate::models::{Settings, TodoData};
use crate::reminders;
use crate::state::AppState;
use crate::updater::{self, ReleaseUpdateInfo};
use crate::window_fx::ModeInfo;

/// 应用信息（设置面板底部显示）。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    /// 版本号
    pub version: String,
    /// 数据文件夹路径
    pub data_dir: String,
}

/// 读取待办数据。文件损坏时返回空数据，并把警告放进警告列表。
#[tauri::command]
pub fn load_todos(state: State<'_, AppState>) -> TodoData {
    let (data, warn) = state.storage.load_todos();
    if let Some(w) = warn {
        state.push_warning(w);
    }
    state.set_todos(data.clone());
    data
}

/// 保存待办数据，并同步给提醒线程。
#[tauri::command]
pub fn save_todos(state: State<'_, AppState>, data: TodoData) -> Result<(), String> {
    state.storage.save_todos(&data)?;
    state.set_todos(data);
    Ok(())
}

/// 前端启动完成、已开始监听事件，提醒线程从此刻开始工作。
#[tauri::command]
pub fn frontend_ready(state: State<'_, AppState>) {
    state.set_frontend_ready();
}

/// 发一条测试通知（设置面板里的按钮），用来确认 Windows 通知是否正常。
#[tauri::command]
pub fn test_notification(app: AppHandle) {
    reminders::show_toast(
        &app,
        "⏰ 测试通知".into(),
        "如果你看到这条通知，说明提醒功能正常。".into(),
        Some("没看到的话，请检查 Windows 设置 → 系统 → 通知，以及是否开启了勿扰模式。".into()),
    );
}

/// 读取当前设置。
#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Settings {
    state.settings()
}

/// 更新设置：保存，并让快捷键、开机自启立即生效。
///
/// 某一项生效失败时（比如快捷键被占用），该项退回旧值，其余照常保存，
/// 并返回错误说明；前端收到错误后会重新读取设置刷新界面。
#[tauri::command]
pub fn update_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: Settings,
) -> Result<Settings, String> {
    let old = state.settings();
    let mut new = settings.sanitized();
    // 面板尺寸由后端负责维护，不用前端传来的值
    new.panel_size = old.panel_size;

    let mut errors: Vec<String> = Vec::new();

    // 快捷键变了才重新注册；失败则恢复旧快捷键
    if new.hotkey_toggle != old.hotkey_toggle || new.hotkey_quick_add != old.hotkey_quick_add {
        let errs = hotkeys::register_all(&app, &new);
        if !errs.is_empty() {
            errors.extend(errs);
            new.hotkey_toggle = old.hotkey_toggle.clone();
            new.hotkey_quick_add = old.hotkey_quick_add.clone();
            hotkeys::register_all(&app, &new);
        }
    }

    // 开机自启变了才写注册表
    if new.autostart != old.autostart {
        match autostart::apply(new.autostart) {
            Ok(()) => actions::sync_tray_autostart(&app, new.autostart),
            Err(e) => {
                errors.push(e);
                new.autostart = old.autostart;
            }
        }
    }

    state.replace_settings(new.clone())?;

    if errors.is_empty() {
        Ok(new)
    } else {
        Err(errors.join("\n"))
    }
}

/// 读取当前窗口状态（是否图钉固定）。
#[tauri::command]
pub fn get_mode(state: State<'_, AppState>) -> ModeInfo {
    state.fx.info()
}

/// 切换"图钉固定"（固定后点击窗口外部不自动收起）。
#[tauri::command]
pub fn set_pinned(app: AppHandle, state: State<'_, AppState>, pinned: bool) {
    state.fx.set_pinned(&app, pinned);
}

/// 前端通知"打开了编辑器/设置/确认框"，期间失焦不自动收起。
#[tauri::command]
pub fn set_blur_lock(state: State<'_, AppState>, locked: bool) {
    state.fx.set_blur_lock(locked);
}

/// 取走启动过程中积累的警告。
#[tauri::command]
pub fn take_warnings(state: State<'_, AppState>) -> Vec<String> {
    state.take_warnings()
}

/// 应用信息。
#[tauri::command]
pub fn app_info(app: AppHandle, state: State<'_, AppState>) -> AppInfo {
    AppInfo {
        version: app.package_info().version.to_string(),
        data_dir: state.storage.dir.display().to_string(),
    }
}

/// 用资源管理器打开数据文件夹。
#[tauri::command]
pub fn open_data_dir(state: State<'_, AppState>) -> Result<(), String> {
    std::process::Command::new("explorer")
        .arg(&state.storage.dir)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("打开文件夹失败：{e}"))
}

/// 隐藏窗口（可从托盘重新显示）。
#[tauri::command]
pub fn hide_window(app: AppHandle) {
    actions::hide_window(&app);
}

/// 退出程序。
#[tauri::command]
pub fn quit_app(app: AppHandle) {
    actions::quit(&app);
}

/// GitHub 同步结果（返回合并后的待办数据与状态提示）。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GithubSyncResult {
    pub data: TodoData,
    pub message: String,
}

/// 连接 GitHub 私有仓库结果（返回更新后的设置、合并后的数据与状态提示）。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GithubConnectResult {
    pub settings: Settings,
    pub data: TodoData,
    pub message: String,
}

/// 合并云端结果与「此刻」的最新本地数据；若上传期间本地又有新修改，则补推一轮避免覆盖或漏同步。
async fn sync_preserving_local_edits(
    state: &State<'_, AppState>,
    repo: String,
    token: String,
    verify_before_fetch: bool,
) -> Result<(TodoData, String), String> {
    let mut last_msg = String::new();
    for round in 0..3 {
        let local_snapshot = state.todos();
        let repo_c = repo.clone();
        let token_c = token.clone();
        let verify_now = verify_before_fetch && round == 0;

        let (merged, message) = tauri::async_runtime::spawn_blocking(move || {
            if verify_now {
                github_sync::verify_repo_access(&repo_c, &token_c)?;
            }
            github_sync::sync_now(&repo_c, &token_c, &local_snapshot)
        })
        .await
        .map_err(|e| format!("同步任务异常：{e}"))??;

        last_msg = message;
        // 与网络请求返回后的「最新本地状态」再合并一次，绝不冲掉上传期间的新增/修改
        let latest_local = state.todos();
        let final_merged = github_sync::merge_todo_data(&latest_local, &merged);
        state.storage.save_todos(&final_merged)?;
        state.set_todos(final_merged.clone());

        if github_sync::is_semantically_equal(&final_merged, &merged) {
            return Ok((final_merged, last_msg));
        }
    }
    Ok((state.todos(), last_msg))
}

/// 验证 GitHub 私有仓库与 Token，启用同步并立即执行一次双向同步。
#[tauri::command]
pub async fn github_sync_connect(
    state: State<'_, AppState>,
    repo: String,
    token: String,
) -> Result<GithubConnectResult, String> {
    let normalized_repo = github_sync::normalize_repo(&repo)?;
    let existing = state.settings();
    let final_token = if token.trim().is_empty() {
        existing.github_sync_token.clone()
    } else {
        token.trim().to_string()
    };
    if final_token.is_empty() {
        return Err("请填写 GitHub Personal Access Token".into());
    }

    let (merged, message) =
        sync_preserving_local_edits(&state, normalized_repo.clone(), final_token.clone(), true).await?;

    let mut next = state.settings();
    next.github_sync_repo = normalized_repo;
    next.github_sync_token = final_token;
    next.github_sync_enabled = true;
    state.replace_settings(next.clone())?;

    Ok(GithubConnectResult {
        settings: next,
        data: merged,
        message,
    })
}

/// 立即与 GitHub 私有仓库执行双向同步。
#[tauri::command]
pub async fn github_sync_now(state: State<'_, AppState>) -> Result<GithubSyncResult, String> {
    let settings = state.settings();
    if !settings.github_sync_enabled {
        return Err("尚未开启 GitHub 同步".into());
    }
    let repo = settings.github_sync_repo.clone();
    let token = settings.github_sync_token.clone();

    let (merged, message) = sync_preserving_local_edits(&state, repo, token, false).await?;

    Ok(GithubSyncResult {
        data: merged,
        message,
    })
}

/// 断开 GitHub 私有仓库同步并清除本地 Token。
#[tauri::command]
pub fn github_sync_disconnect(state: State<'_, AppState>) -> Result<Settings, String> {
    let mut next = state.settings();
    next.github_sync_enabled = false;
    next.github_sync_token.clear();
    state.replace_settings(next.clone())?;
    Ok(next)
}

/// 检查 GitHub Releases 最新版本（可选传入自定义仓库，否则读取设置中的 `github_update_repo`）。
#[tauri::command]
pub async fn check_update(
    app: AppHandle,
    state: State<'_, AppState>,
    repo: Option<String>,
) -> Result<ReleaseUpdateInfo, String> {
    let target_repo = repo
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| state.settings().github_update_repo);
    let current = app.package_info().version.to_string();

    tauri::async_runtime::spawn_blocking(move || updater::check_latest_release(&target_repo, &current))
        .await
        .map_err(|e| format!("检查更新任务异常：{e}"))?
}

/// 下载指定 Release 的 exe 资产并执行无感替换重启。
#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    download_url: String,
    expected_size: u64,
) -> Result<(), String> {
    let current = app.package_info().version.to_string();
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        updater::download_and_apply(&app_clone, &download_url, expected_size, &current)
    })
    .await
    .map_err(|e| format!("安装更新任务异常：{e}"))?
}

/// 在系统默认浏览器中打开外部链接（如 GitHub Release 发布页）。
#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let clean = url.trim();
    if !clean.starts_with("https://") && !clean.starts_with("http://") {
        return Err("仅支持打开 http/https 链接".into());
    }
    std::process::Command::new("cmd")
        .args(["/C", "start", "", clean])
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("打开浏览器失败：{e}"))
}
