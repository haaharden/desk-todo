//! 应用热更新模块（基于 GitHub Releases API，与 Phone ToDo AppUpdater 保持同源语义）。
//!
//! 流程：
//! 1. 请求 `GET /repos/{owner}/{repo}/releases/latest` 获取最新版本标签、更新说明与 `.exe` 资产
//! 2. 对比当前程序版本，发现新版后由前端在首页显示醒目更新按钮
//! 3. 用户点击更新后，流式下载新 exe 并通过 `update-progress` 事件推送进度
//! 4. 校验 PE 魔数（`MZ`）后，启动隐藏 PowerShell 替换脚本：等待当前 PID 退出 → 原子覆盖 exe → 自动重启新版

use std::fs::{self, File};
use std::io::{Read, Write};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

use crate::github_sync::normalize_repo;
use crate::state::AppState;

/// 默认更新监听仓库
pub const DEFAULT_UPDATE_REPO: &str = "haaharden/desk-todo";
/// 前端事件名：下载进度
pub const EVENT_UPDATE_PROGRESS: &str = "update-progress";
/// Windows 隐藏子进程控制台窗口标志
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
/// 最小合法 exe 体积保护（防止误把错误页当作安装包覆盖）
const MIN_EXE_BYTES: u64 = 100 * 1024;

/// 远端 Release 检查结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseUpdateInfo {
    pub current_version: String,
    pub tag_name: String,
    pub version_name: String,
    pub title: String,
    pub release_notes: String,
    pub exe_download_url: String,
    pub exe_asset_name: String,
    pub exe_size_bytes: u64,
    pub html_url: String,
    pub is_newer: bool,
}

/// 下载进度载荷。
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgress {
    pub downloaded: u64,
    pub total: u64,
    pub percent: u8,
}

fn api_agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .timeout_read(Duration::from_secs(30))
        .build()
}

fn download_agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(20))
        .timeout_read(Duration::from_secs(180))
        .build()
}

/// 清理上次热更新可能遗留的 `.new` / `.old` 临时文件。
pub fn cleanup_stale_files() {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let Some(dir) = exe.parent() else { return };
    let Some(name) = exe.file_name().and_then(|n| n.to_str()) else {
        return;
    };
    for suffix in [".new", ".old"] {
        let p = dir.join(format!("{name}{suffix}"));
        if p.exists() {
            let _ = fs::remove_file(p);
        }
    }
}

/// 比较版本号：`remote` 是否严格高于 `current`（与 Phone ToDo `isRemoteVersionNewer` 一致）。
pub fn is_remote_version_newer(current: &str, remote: &str) -> bool {
    let parse = |v: &str| -> Vec<u32> {
        v.trim()
            .trim_start_matches(['v', 'V'])
            .split(['.', '-'])
            .filter_map(|p| p.parse::<u32>().ok())
            .collect()
    };
    let c_parts = parse(current);
    let r_parts = parse(remote);
    let max_len = c_parts.len().max(r_parts.len());
    for i in 0..max_len {
        let c = c_parts.get(i).copied().unwrap_or(0);
        let r = r_parts.get(i).copied().unwrap_or(0);
        if r > c {
            return true;
        }
        if r < c {
            return false;
        }
    }
    false
}

/// 从 Release JSON 的 `assets` 数组中挑出最匹配的 Windows 单文件 exe 资产。
pub fn pick_exe_asset(assets: &[Value]) -> Option<(String, String, u64)> {
    let candidates: Vec<(String, String, u64)> = assets
        .iter()
        .filter_map(|a| {
            let name = a["name"].as_str()?.trim().to_string();
            let url = a["browser_download_url"].as_str()?.trim().to_string();
            if name.is_empty() || url.is_empty() {
                return None;
            }
            if !name.to_ascii_lowercase().ends_with(".exe") {
                return None;
            }
            let size = a["size"].as_u64().unwrap_or(0);
            Some((name, url, size))
        })
        .collect();

    // 优先匹配包含 desktodo 的单文件 exe，其次匹配任意非 setup/installer exe，最后回退第一个 exe
    candidates
        .iter()
        .find(|(n, _, _)| {
            let low = n.to_ascii_lowercase();
            low == "desktodo.exe" || (low.contains("desktodo") && !low.contains("setup"))
        })
        .or_else(|| {
            candidates
                .iter()
                .find(|(n, _, _)| !n.to_ascii_lowercase().contains("setup"))
        })
        .or_else(|| candidates.first())
        .cloned()
}

/// 检查 GitHub Releases 最新版本。
pub fn check_latest_release(raw_repo: &str, current_version: &str) -> Result<ReleaseUpdateInfo, String> {
    let repo = normalize_repo(raw_repo)?;
    let url = format!("https://api.github.com/repos/{repo}/releases/latest");
    let ua = format!("DeskTodo/{current_version}");

    let resp = match api_agent()
        .get(&url)
        .set("Accept", "application/vnd.github+json")
        .set("X-GitHub-Api-Version", "2022-11-28")
        .set("Cache-Control", "no-cache")
        .set("User-Agent", &ua)
        .call()
    {
        Ok(r) => r,
        Err(ureq::Error::Status(404, _)) => {
            return Err(format!("暂未在 {repo} 发现已发布的 Release"));
        }
        Err(ureq::Error::Status(403, _)) => {
            return Err("GitHub API 频率受限，请稍后再试".into());
        }
        Err(ureq::Error::Status(code, _)) => {
            return Err(format!("检查更新失败 (HTTP {code})"));
        }
        Err(ureq::Error::Transport(e)) => {
            return Err(format!("检查更新网络失败：{e}"));
        }
    };

    let obj: Value = resp
        .into_json()
        .map_err(|e| format!("解析 Release 响应失败：{e}"))?;

    let tag = obj["tag_name"].as_str().unwrap_or("").trim().to_string();
    let version = tag.trim_start_matches(['v', 'V']).to_string();
    let title = obj["name"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&tag)
        .to_string();
    let notes = obj["body"].as_str().unwrap_or("").to_string();
    let html_url = obj["html_url"].as_str().unwrap_or("").to_string();

    let assets = obj["assets"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    let (exe_asset_name, exe_download_url, exe_size_bytes) =
        pick_exe_asset(assets).unwrap_or_default();

    Ok(ReleaseUpdateInfo {
        current_version: current_version.to_string(),
        tag_name: tag,
        version_name: version.clone(),
        title,
        release_notes: notes,
        exe_download_url,
        exe_asset_name,
        exe_size_bytes,
        html_url,
        is_newer: is_remote_version_newer(current_version, &version),
    })
}

/// 下载新版本 exe 到当前 exe 同目录并触发热替换重启。
pub fn download_and_apply(
    app: &AppHandle,
    download_url: &str,
    expected_size: u64,
    current_version: &str,
) -> Result<(), String> {
    let url = download_url.trim();
    if url.is_empty() {
        return Err("该 Release 暂未附带 Windows exe 安装包".into());
    }

    let target_exe = std::env::current_exe().map_err(|e| format!("无法获取当前程序路径：{e}"))?;
    let exe_dir = target_exe
        .parent()
        .ok_or_else(|| "无法定位当前程序目录".to_string())?;
    let exe_name = target_exe
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "无法读取当前程序文件名".to_string())?;

    // 确认程序所在目录可写，避免下载完才发现权限不足
    let staged_exe = exe_dir.join(format!("{exe_name}.new"));
    let mut file = File::create(&staged_exe).map_err(|e| {
        format!(
            "无法在程序目录写入更新文件（请勿将 DeskTodo.exe 放在只读系统目录）：{e}"
        )
    })?;

    let ua = format!("DeskTodo/{current_version}");
    let resp = download_agent()
        .get(url)
        .set("User-Agent", &ua)
        .call()
        .map_err(|e| {
            let _ = fs::remove_file(&staged_exe);
            format!("下载更新失败：{e}")
        })?;

    let total = resp
        .header("Content-Length")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(expected_size);

    let mut reader = resp.into_reader();
    let mut buf = [0u8; 32 * 1024];
    let mut downloaded: u64 = 0;
    let mut magic = [0u8; 2];
    let mut magic_len = 0usize;
    let mut last_emit = Instant::now() - Duration::from_secs(1);

    loop {
        let n = reader.read(&mut buf).map_err(|e| {
            let _ = fs::remove_file(&staged_exe);
            format!("读取更新数据失败：{e}")
        })?;
        if n == 0 {
            break;
        }
        if magic_len < 2 {
            let take = (2 - magic_len).min(n);
            magic[magic_len..magic_len + take].copy_from_slice(&buf[..take]);
            magic_len += take;
        }
        file.write_all(&buf[..n]).map_err(|e| {
            let _ = fs::remove_file(&staged_exe);
            format!("写入更新文件失败：{e}")
        })?;
        downloaded += n as u64;

        if last_emit.elapsed() >= Duration::from_millis(80) {
            let percent = if total > 0 {
                ((downloaded.saturating_mul(100)) / total).min(99) as u8
            } else {
                0
            };
            let _ = app.emit(
                EVENT_UPDATE_PROGRESS,
                UpdateProgress {
                    downloaded,
                    total,
                    percent,
                },
            );
            last_emit = Instant::now();
        }
    }

    file.sync_all().map_err(|e| {
        let _ = fs::remove_file(&staged_exe);
        format!("落盘更新文件失败：{e}")
    })?;
    drop(file);

    // 校验下载文件完整性与 PE 魔数
    if magic != *b"MZ" || downloaded < MIN_EXE_BYTES {
        let _ = fs::remove_file(&staged_exe);
        return Err("下载的文件不是有效的 Windows 可执行程序，已中止更新".into());
    }
    if total > 0 && downloaded != total {
        let _ = fs::remove_file(&staged_exe);
        return Err(format!("下载不完整（已下载 {downloaded} / {total} 字节），请重试"));
    }

    let _ = app.emit(
        EVENT_UPDATE_PROGRESS,
        UpdateProgress {
            downloaded,
            total: total.max(downloaded),
            percent: 100,
        },
    );

    // 落盘未保存的设置，然后拉起隐藏的替换重启脚本并退出当前进程
    app.state::<AppState>().flush_settings();
    spawn_replace_and_restart(&target_exe, &staged_exe)?;

    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(180));
        handle.exit(0);
    });
    Ok(())
}

/// 生成并运行隐藏的 PowerShell 替换脚本：等待当前进程退出 → 原子替换 exe → 启动新版并清理脚本。
fn spawn_replace_and_restart(target_exe: &Path, staged_exe: &Path) -> Result<(), String> {
    let pid = std::process::id();
    let script_path: PathBuf = std::env::temp_dir().join(format!("desktodo-update-{pid}.ps1"));

    let ps_quote = |p: &Path| p.display().to_string().replace('\'', "''");
    let target_str = ps_quote(target_exe);
    let staged_str = ps_quote(staged_exe);
    let backup_str = ps_quote(&target_exe.with_file_name(format!(
        "{}.old",
        target_exe
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("DeskTodo.exe")
    )));
    let script_str = ps_quote(&script_path);

    let script = format!(
        r#"$ErrorActionPreference = 'SilentlyContinue'
$target = '{target_str}'
$staged = '{staged_str}'
$backup = '{backup_str}'
$self   = '{script_str}'

try {{
    $proc = Get-Process -Id {pid} -ErrorAction SilentlyContinue
    if ($proc) {{ $proc.WaitForExit(15000) | Out-Null }}
}} catch {{}}

$replaced = $false
for ($i = 0; $i -lt 30; $i++) {{
    try {{
        if (Test-Path -LiteralPath $backup) {{ Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue }}
        if (Test-Path -LiteralPath $target) {{ Move-Item -LiteralPath $target -Destination $backup -Force -ErrorAction Stop }}
        Move-Item -LiteralPath $staged -Destination $target -Force -ErrorAction Stop
        $replaced = $true
        break
    }} catch {{
        Start-Sleep -Milliseconds 200
    }}
}}

if ($replaced) {{
    if (Test-Path -LiteralPath $backup) {{ Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue }}
    Start-Process -FilePath $target
}} elseif ((Test-Path -LiteralPath $backup) -and (-not (Test-Path -LiteralPath $target))) {{
    Move-Item -LiteralPath $backup -Destination $target -Force -ErrorAction SilentlyContinue
    Start-Process -FilePath $target
}}

Remove-Item -LiteralPath $self -Force -ErrorAction SilentlyContinue
"#
    );

    // 写入 UTF-8 with BOM，确保 Windows PowerShell 5.1 也能无乱码解析中文路径
    let mut bytes = vec![0xEF, 0xBB, 0xBF];
    bytes.extend_from_slice(script.as_bytes());
    fs::write(&script_path, bytes).map_err(|e| format!("创建热更新脚本失败：{e}"))?;

    Command::new("powershell")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
        ])
        .arg(&script_path)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("启动热更新替换进程失败：{e}"))?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn semver_comparison_handles_v_prefix_and_lengths() {
        assert!(is_remote_version_newer("0.1.0", "0.2.0"));
        assert!(is_remote_version_newer("0.1.0", "v0.1.1"));
        assert!(is_remote_version_newer("0.1.0", "1.0"));
        assert!(!is_remote_version_newer("0.2.0", "0.2.0"));
        assert!(!is_remote_version_newer("0.2.0", "0.1.9"));
        assert!(!is_remote_version_newer("1.2.3", "v1.2.3"));
    }

    #[test]
    fn pick_exe_asset_prefers_portable_desktodo_exe() {
        let assets = vec![
            json!({"name": "checksums.txt", "browser_download_url": "https://example/c.txt", "size": 120}),
            json!({"name": "DeskTodo-Setup.exe", "browser_download_url": "https://example/setup.exe", "size": 5000}),
            json!({"name": "DeskTodo.exe", "browser_download_url": "https://example/DeskTodo.exe", "size": 4500000}),
        ];
        let picked = pick_exe_asset(&assets).unwrap();
        assert_eq!(picked.0, "DeskTodo.exe");
        assert_eq!(picked.1, "https://example/DeskTodo.exe");
        assert_eq!(picked.2, 4_500_000);
    }
}
