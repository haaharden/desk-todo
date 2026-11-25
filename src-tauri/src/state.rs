//! 全局共享状态。
//!
//! 通过 `app.manage(AppState)` 交给 Tauri 管理，任何地方都可以用
//! `app.state::<AppState>()` 取到。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use tauri::menu::CheckMenuItem;
use tauri::{AppHandle, Manager, Wry};

use crate::models::{Settings, TodoData, WindowRect};
use crate::storage::Storage;
use crate::window_fx::WindowFx;

/// 设置文件的自动保存间隔（拖动窗口时位置变化很频繁，攒一下再写盘）
const SETTINGS_FLUSH_INTERVAL: Duration = Duration::from_millis(1500);

/// 整个应用共享的状态。
pub struct AppState {
    /// 数据文件读写
    pub storage: Storage,
    /// 当前设置（内存中的最新版本）
    settings: Mutex<Settings>,
    /// 设置是否有未写盘的修改（目前只有窗口位置/大小会走这条延迟保存）
    settings_dirty: AtomicBool,
    /// 窗口模式（穿透 / 编辑）控制
    pub fx: WindowFx,
    /// 托盘菜单里"开机自启"那一项，设置变化时要同步它的勾选状态
    pub autostart_item: Mutex<Option<CheckMenuItem<Wry>>>,
    /// 启动过程中产生的警告（数据损坏、快捷键被占用等），前端启动后取走并提示
    warnings: Mutex<Vec<String>>,
    /// 最新的待办数据副本（前端每次保存时同步过来），提醒线程从这里读取 nextAt
    todos: Mutex<TodoData>,
    /// 前端是否已经启动完成、开始监听事件（之前不触发提醒，避免事件丢失）
    frontend_ready: AtomicBool,
}

impl AppState {
    /// 创建共享状态。
    pub fn new(storage: Storage, settings: Settings) -> Self {
        let fx = WindowFx::new(settings.wake_key);
        Self {
            storage,
            settings: Mutex::new(settings),
            settings_dirty: AtomicBool::new(false),
            fx,
            autostart_item: Mutex::new(None),
            warnings: Mutex::new(Vec::new()),
            todos: Mutex::new(TodoData::default()),
            frontend_ready: AtomicBool::new(false),
        }
    }

    /// 取最新待办数据的副本。
    pub fn todos(&self) -> TodoData {
        lock(&self.todos).clone()
    }

    /// 更新待办数据副本（读取或保存数据时调用）。
    pub fn set_todos(&self, data: TodoData) {
        *lock(&self.todos) = data;
    }

    /// 标记前端已就绪。
    pub fn set_frontend_ready(&self) {
        self.frontend_ready.store(true, Ordering::SeqCst);
    }

    /// 前端是否已就绪。
    pub fn is_frontend_ready(&self) -> bool {
        self.frontend_ready.load(Ordering::SeqCst)
    }

    /// 取当前设置的副本。
    pub fn settings(&self) -> Settings {
        lock(&self.settings).clone()
    }

    /// 整体替换设置并立即写盘。
    pub fn replace_settings(&self, new: Settings) -> Result<(), String> {
        *lock(&self.settings) = new.clone();
        self.settings_dirty.store(false, Ordering::SeqCst);
        self.storage.save_settings(&new)
    }

    /// 记录窗口位置/大小。只改内存并标记为"待保存"，由后台线程定期写盘。
    pub fn set_window_rect(&self, rect: WindowRect) {
        let mut s = lock(&self.settings);
        if s.window != Some(rect) {
            s.window = Some(rect);
            self.settings_dirty.store(true, Ordering::SeqCst);
        }
    }

    /// 如果设置有未保存的修改，立即写盘。
    pub fn flush_settings(&self) {
        if self.settings_dirty.swap(false, Ordering::SeqCst) {
            let s = self.settings();
            if let Err(e) = self.storage.save_settings(&s) {
                eprintln!("[desk-todo] 保存设置失败：{e}");
            }
        }
    }

    /// 追加一条警告，等前端来取。
    pub fn push_warning(&self, msg: impl Into<String>) {
        lock(&self.warnings).push(msg.into());
    }

    /// 取走所有警告（取完清空）。
    pub fn take_warnings(&self) -> Vec<String> {
        std::mem::take(&mut *lock(&self.warnings))
    }
}

/// 启动后台线程：定期把未保存的设置写盘。
pub fn spawn_settings_flusher(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(SETTINGS_FLUSH_INTERVAL);
        app.state::<AppState>().flush_settings();
    });
}

/// 加锁；如果之前有线程在持锁时 panic，也照常拿到数据继续用。
pub fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}
