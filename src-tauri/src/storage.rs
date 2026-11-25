//! 数据文件读写。
//!
//! 免安装设计：数据放在 exe 旁边的 `desk-todo-data` 文件夹里，整个文件夹拷到哪都能用。
//! 如果 exe 所在目录不可写（比如放在 Program Files），退回到 `%APPDATA%\DeskTodo`。
//!
//! 文件夹内容：
//! - `data.json`      待办数据
//! - `settings.json`  设置
//! - `backups/`       每次启动时备份一份 data.json，保留最近 10 份
//!
//! 所有写入都是"先写临时文件，再改名覆盖"，写到一半断电也不会把原文件写坏。

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::de::DeserializeOwned;
use serde::Serialize;

use crate::models::{Settings, TodoData};

/// 数据文件夹名（位于 exe 旁边）
const DATA_DIR_NAME: &str = "desk-todo-data";
/// 待办数据文件名
const DATA_FILE: &str = "data.json";
/// 设置文件名
const SETTINGS_FILE: &str = "settings.json";
/// 备份子文件夹名
const BACKUP_DIR: &str = "backups";
/// 最多保留几份备份
const MAX_BACKUPS: usize = 10;

/// 数据存储：只记录数据文件夹位置，读写时再拼出具体文件路径。
pub struct Storage {
    /// 数据文件夹的绝对路径
    pub dir: PathBuf,
}

impl Storage {
    /// 找到可写的数据文件夹：优先 exe 旁边，不可写时退回 %APPDATA%\DeskTodo。
    pub fn locate() -> Self {
        // 1. exe 旁边的 desk-todo-data
        if let Some(exe_dir) = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(Path::to_path_buf))
        {
            let dir = exe_dir.join(DATA_DIR_NAME);
            if is_writable_dir(&dir) {
                return Self { dir };
            }
        }

        // 2. 退回 %APPDATA%\DeskTodo
        let dir = std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("."))
            .join("DeskTodo");
        let _ = fs::create_dir_all(&dir);
        Self { dir }
    }

    /// 读取待办数据。
    ///
    /// 文件损坏时会把坏文件改名保留，并按从新到旧自动尝试从 `backups/` 恢复最近一份有效备份。
    pub fn load_todos(&self) -> (TodoData, Option<String>) {
        let path = self.dir.join(DATA_FILE);
        let (data, warn) = load_json::<TodoData>(&path, "待办数据");
        if warn.is_none() {
            return (data, None);
        }

        // 主文件已损坏并改名保存：尝试从最新有效滚动备份自动恢复
        let backup_dir = self.dir.join(BACKUP_DIR);
        if let Ok(entries) = fs::read_dir(&backup_dir) {
            let mut backups: Vec<PathBuf> = entries
                .filter_map(|e| e.ok().map(|e| e.path()))
                .filter(|p| {
                    p.file_name()
                        .and_then(|n| n.to_str())
                        .is_some_and(|n| n.starts_with("data-") && n.ends_with(".json"))
                })
                .collect();
            backups.sort();
            backups.reverse();
            for b in backups {
                if let Ok(text) = fs::read_to_string(&b) {
                    if let Ok(recovered) = serde_json::from_str::<TodoData>(&text) {
                        let _ = self.save_todos(&recovered);
                        let name = b.file_name().and_then(|n| n.to_str()).unwrap_or("备份");
                        return (
                            recovered,
                            Some(format!("检测到待办文件损坏，已自动从备份 {name} 恢复")),
                        );
                    }
                }
            }
        }
        (data, warn)
    }

    /// 保存待办数据（原子写入）。
    pub fn save_todos(&self, data: &TodoData) -> Result<(), String> {
        write_json_atomic(&self.dir.join(DATA_FILE), data)
    }

    /// 读取设置，返回 (设置, 警告)。规则同 [`Storage::load_todos`]。
    pub fn load_settings(&self) -> (Settings, Option<String>) {
        let (settings, warn) = load_json::<Settings>(&self.dir.join(SETTINGS_FILE), "设置");
        (settings.sanitized(), warn)
    }

    /// 保存设置（原子写入）。
    pub fn save_settings(&self, settings: &Settings) -> Result<(), String> {
        write_json_atomic(&self.dir.join(SETTINGS_FILE), settings)
    }

    /// 启动时备份一次合法的 data.json 到 backups/，并删除多余的旧备份（跳过已损坏文件防止污染备份）。
    pub fn backup_on_startup(&self) {
        let src = self.dir.join(DATA_FILE);
        let Ok(raw) = fs::read_to_string(&src) else {
            return;
        };
        if serde_json::from_str::<TodoData>(&raw).is_err() {
            return;
        }
        let backup_dir = self.dir.join(BACKUP_DIR);
        if fs::create_dir_all(&backup_dir).is_err() {
            return;
        }

        // 文件名带时间戳，按文件名排序就是按时间排序
        let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
        let _ = fs::copy(&src, backup_dir.join(format!("data-{stamp}.json")));

        // 只保留最新的 MAX_BACKUPS 份
        let Ok(entries) = fs::read_dir(&backup_dir) else {
            return;
        };
        let mut backups: Vec<PathBuf> = entries
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with("data-") && n.ends_with(".json"))
            })
            .collect();
        backups.sort();
        if backups.len() > MAX_BACKUPS {
            let excess = backups.len() - MAX_BACKUPS;
            for old in &backups[..excess] {
                let _ = fs::remove_file(old);
            }
        }
    }
}

/// 判断文件夹是否可写：不存在就尝试创建，再写一个测试文件。
fn is_writable_dir(dir: &Path) -> bool {
    if fs::create_dir_all(dir).is_err() {
        return false;
    }
    let probe = dir.join(".write-test");
    match fs::write(&probe, b"ok") {
        Ok(()) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

/// 读取 JSON 文件。
///
/// - 文件不存在：返回默认值，没有警告（第一次运行的正常情况）
/// - 读取或解析失败：把坏文件改名为 `xxx.broken-时间戳.json` 保留，返回默认值和警告
fn load_json<T: DeserializeOwned + Default>(path: &Path, what: &str) -> (T, Option<String>) {
    let text = match fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return (T::default(), None),
        Err(e) => return (T::default(), Some(format!("{what}读取失败：{e}"))),
    };

    match serde_json::from_str::<T>(&text) {
        Ok(v) => (v, None),
        Err(e) => {
            let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
            let broken = path.with_extension(format!("broken-{stamp}.json"));
            let _ = fs::rename(path, &broken);
            let name = broken.file_name().and_then(|n| n.to_str()).unwrap_or("");
            (
                T::default(),
                Some(format!("{what}文件已损坏（{e}），已另存为 {name}，并使用空白数据启动")),
            )
        }
    }
}

/// 原子写入 JSON：先写同目录的 .tmp 文件并刷到磁盘，再改名覆盖目标文件。
fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let json = serde_json::to_vec_pretty(value).map_err(|e| format!("序列化失败：{e}"))?;
    let tmp = path.with_extension("json.tmp");

    let write_tmp = || -> std::io::Result<()> {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(&json)?;
        f.sync_all()?;
        Ok(())
    };
    write_tmp().map_err(|e| format!("写入 {} 失败：{e}", tmp.display()))?;

    // Windows 上 std::fs::rename 会覆盖已存在的目标文件
    fs::rename(&tmp, path).map_err(|e| format!("保存 {} 失败：{e}", path.display()))
}
