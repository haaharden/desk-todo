//! GitHub 私有仓库双向同步模块（与 Phone ToDo 共用 `sync-data.json`）。
//!
//! - 只需 1 个私有仓库（如 `haaharden/todo-sync`）+ Fine-grained PAT（仅授该仓库 Contents 读写权限）
//! - 每次同步生成真实 Git Commit，自带历史版本与回滚能力
//! - 条目级 Last-Write-Wins + deletedAt 软删除墓碑合并，与 Phone ToDo SyncMerger 语义一致

use std::collections::HashMap;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use chrono::Local;
use serde_json::{json, Value};

use crate::models::{Category, Todo, TodoData, DATA_VERSION};

const SYNC_FILE_PATH: &str = "sync-data.json";
const TOMBSTONE_TTL_MS: i64 = 30 * 86_400_000;

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

struct RemoteFile {
    sha: String,
    data: Option<TodoData>,
}

enum PutOutcome {
    Ok,
    ShaConflict,
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .timeout_read(Duration::from_secs(20))
        .timeout_write(Duration::from_secs(20))
        .build()
}

fn with_headers(req: ureq::Request, token: &str) -> ureq::Request {
    req.set("Authorization", &format!("Bearer {token}"))
        .set("Accept", "application/vnd.github+json")
        .set("X-GitHub-Api-Version", "2022-11-28")
        .set("User-Agent", "DeskTodo-Sync")
}

/// 标准化仓库名为 `owner/repo`（兼容粘贴完整 GitHub URL 或带 `.git` 后缀）。
pub fn normalize_repo(raw: &str) -> Result<String, String> {
    let mut s = raw.trim();
    for prefix in [
        "https://github.com/",
        "http://github.com/",
        "github.com/",
    ] {
        if let Some(rest) = s.strip_prefix(prefix) {
            s = rest;
            break;
        }
    }
    if let Some(rest) = s.strip_suffix(".git") {
        s = rest;
    }
    let s = s.trim_matches('/');
    let mut parts = s.split('/');
    let owner = parts.next().unwrap_or("");
    let repo = parts.next().unwrap_or("");
    let extra = parts.next();

    let valid_part = |p: &str| {
        !p.is_empty()
            && p.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    };

    if extra.is_none() && valid_part(owner) && valid_part(repo) {
        Ok(format!("{owner}/{repo}"))
    } else {
        Err("仓库格式应为 用户名/仓库名（例如 haaharden/todo-sync）".into())
    }
}

/// 解析 GitHub `/repos/{owner}/{repo}` 响应体中的 `private` 字段。
pub fn parse_repo_is_private(body: &str) -> Option<bool> {
    serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|v| v["private"].as_bool())
}

/// 校验仓库存在、当前 Token 有访问权限且仓库为私有仓库（防止个人待办误上传至公开库）。
pub fn verify_repo_access(repo: &str, token: &str) -> Result<(), String> {
    let url = format!("https://api.github.com/repos/{repo}");
    match with_headers(agent().get(&url), token).call() {
        Ok(resp) => {
            let body = resp
                .into_string()
                .map_err(|e| format!("读取仓库元数据失败：{e}"))?;
            if parse_repo_is_private(&body) != Some(true) {
                return Err(format!(
                    "安全拦截：仓库 {repo} 不是私有仓库，已禁止上传待办数据。请在 GitHub 将其改为 Private 后重试"
                ));
            }
            Ok(())
        }
        Err(ureq::Error::Status(401, _)) => Err("GitHub Token 无效或已过期".into()),
        Err(ureq::Error::Status(403, _)) => {
            Err("Token 权限不足，请确认已勾选该仓库 Contents 读写权限".into())
        }
        Err(ureq::Error::Status(404, _)) => {
            Err(format!("找不到仓库 {repo}，请先在 GitHub 创建该私有仓库并授权 Token"))
        }
        Err(ureq::Error::Status(code, _)) => Err(format!("校验仓库失败 ({code})")),
        Err(ureq::Error::Transport(e)) => Err(format!("网络连接 GitHub 失败：{e}")),
    }
}

fn fetch_remote_file(repo: &str, token: &str) -> Result<Option<RemoteFile>, String> {
    let url = format!("https://api.github.com/repos/{repo}/contents/{SYNC_FILE_PATH}");
    let resp = match with_headers(agent().get(&url), token).call() {
        Ok(r) => r,
        Err(ureq::Error::Status(404, _)) => {
            verify_repo_access(repo, token)?;
            return Ok(None);
        }
        Err(ureq::Error::Status(401, _)) => return Err("GitHub Token 无效或已过期".into()),
        Err(ureq::Error::Status(403, _)) => {
            return Err("Token 缺少 Contents 读取权限".into());
        }
        Err(ureq::Error::Status(code, _)) => {
            return Err(format!("读取云端同步文件失败 ({code})"));
        }
        Err(ureq::Error::Transport(e)) => {
            return Err(format!("读取云端同步文件网络失败：{e}"));
        }
    };

    let val: Value = resp
        .into_json()
        .map_err(|e| format!("解析 GitHub 响应失败：{e}"))?;

    let sha = val["sha"].as_str().unwrap_or("").to_string();
    let raw_b64 = val["content"].as_str().unwrap_or("");
    let raw_json = if !raw_b64.trim().is_empty() {
        let compact: String = raw_b64.chars().filter(|c| !c.is_whitespace()).collect();
        let bytes = STANDARD
            .decode(compact)
            .map_err(|e| format!("解码云端同步文件失败：{e}"))?;
        String::from_utf8(bytes).map_err(|e| format!("云端同步文件不是合法 UTF-8：{e}"))?
    } else if let Some(dl_url) = val["download_url"].as_str() {
        with_headers(agent().get(dl_url), token)
            .call()
            .map_err(|e| format!("下载云端大文件失败：{e}"))?
            .into_string()
            .map_err(|e| format!("读取云端大文件失败：{e}"))?
    } else {
        String::new()
    };

    let data = if raw_json.trim().is_empty() {
        None
    } else {
        let parsed: TodoData = serde_json::from_str(&raw_json)
            .map_err(|e| format!("云端同步文件格式错误：{e}"))?;
        Some(parsed)
    };

    Ok(Some(RemoteFile { sha, data }))
}

fn put_remote_file(
    repo: &str,
    token: &str,
    content: &str,
    sha: Option<&str>,
) -> Result<PutOutcome, String> {
    let url = format!("https://api.github.com/repos/{repo}/contents/{SYNC_FILE_PATH}");
    let encoded = STANDARD.encode(content.as_bytes());
    let stamp = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();

    let mut body = json!({
        "message": format!("sync(desktop): {stamp}"),
        "content": encoded,
    });
    if let Some(s) = sha {
        if !s.is_empty() {
            body["sha"] = Value::String(s.to_string());
        }
    }

    match with_headers(agent().put(&url), token).send_json(body) {
        Ok(_) => Ok(PutOutcome::Ok),
        Err(ureq::Error::Status(409 | 422, _)) => Ok(PutOutcome::ShaConflict),
        Err(ureq::Error::Status(401, _)) => Err("GitHub Token 无效或已过期".into()),
        Err(ureq::Error::Status(403, _)) => {
            Err("Token 缺少 Contents 写入权限，请在 GitHub Token 设置中开启 Read and write".into())
        }
        Err(ureq::Error::Status(404, _)) => {
            Err(format!("无法写入仓库 {repo}，请检查 Token 是否授权了该仓库"))
        }
        Err(ureq::Error::Status(code, _)) => Err(format!("上传云端同步文件失败 ({code})")),
        Err(ureq::Error::Transport(e)) => Err(format!("上传云端同步文件网络失败：{e}")),
    }
}

/// 比较两份 TodoData 的业务内容是否一致（忽略本地折叠状态）。
pub fn is_semantically_equal(a: &TodoData, b: &TodoData) -> bool {
    if a.todos != b.todos || a.categories.len() != b.categories.len() {
        return false;
    }
    a.categories.iter().zip(b.categories.iter()).all(|(ca, cb)| {
        ca.id == cb.id
            && ca.name == cb.name
            && ca.updated_at == cb.updated_at
            && ca.deleted_at == cb.deleted_at
    })
}

fn sync_once(repo: &str, token: &str, local: &TodoData) -> Result<(TodoData, String, bool), String> {
    let remote = fetch_remote_file(repo, token)?;
    let remote_data = remote.as_ref().and_then(|r| r.data.as_ref());

    let merged = if let Some(rd) = remote_data {
        merge_todo_data(local, rd)
    } else {
        local.clone()
    };

    let remote_unchanged = remote_data
        .map(|rd| is_semantically_equal(&merged, rd))
        .unwrap_or(false);

    if !remote_unchanged {
        // 每次上传前都确认目标仓库仍为私有仓库
        verify_repo_access(repo, token)?;
        let serialized = serde_json::to_string_pretty(&merged)
            .map_err(|e| format!("序列化合并结果失败：{e}"))?;
        let sha = remote.as_ref().map(|r| r.sha.as_str());
        if let PutOutcome::ShaConflict = put_remote_file(repo, token, &serialized, sha)? {
            return Ok((merged, String::new(), true));
        }
    }

    let ts = Local::now().format("%H:%M:%S");
    let msg = if remote_unchanged {
        format!("已是最新 ({ts})")
    } else {
        format!("同步成功 ({ts})")
    };
    Ok((merged, msg, false))
}

/// 执行一次完整的 GitHub 私有仓库拉取 → 合并 → 上传（冲突时自动重试一次）。
pub fn sync_now(raw_repo: &str, raw_token: &str, local: &TodoData) -> Result<(TodoData, String), String> {
    let repo = normalize_repo(raw_repo)?;
    let token = raw_token.trim();
    if token.is_empty() {
        return Err("请先填写 GitHub Token".into());
    }

    let (merged, msg, conflict) = sync_once(&repo, token, local)?;
    if !conflict {
        return Ok((merged, msg));
    }

    let (merged2, msg2, conflict2) = sync_once(&repo, token, local)?;
    if conflict2 {
        return Err("远端连续变更导致写入冲突，请稍后重试".into());
    }
    Ok((merged2, msg2))
}

/// 与 Phone ToDo 的 SyncMerger.kt 保持完全一致的合并与 30 天墓碑清理语义。
pub fn merge_todo_data(local: &TodoData, remote: &TodoData) -> TodoData {
    merge_todo_data_at(local, remote, now_epoch_ms())
}

pub fn merge_todo_data_at(local: &TodoData, remote: &TodoData, now_ms: i64) -> TodoData {
    let cutoff = now_ms - TOMBSTONE_TTL_MS;

    // 1. Categories
    let mut cat_order: Vec<String> = Vec::new();
    let mut cat_map: HashMap<String, Category> = HashMap::new();
    for c in &local.categories {
        cat_order.push(c.id.clone());
        cat_map.insert(c.id.clone(), c.clone());
    }
    for rc in &remote.categories {
        if let Some(lc) = cat_map.get(&rc.id).cloned() {
            let lt = lc.updated_at.max(lc.deleted_at.unwrap_or(0));
            let rt = rc.updated_at.max(rc.deleted_at.unwrap_or(0));
            if rt > lt {
                let mut chosen = rc.clone();
                chosen.collapsed = lc.collapsed;
                cat_map.insert(rc.id.clone(), chosen);
            }
        } else {
            cat_order.push(rc.id.clone());
            cat_map.insert(rc.id.clone(), rc.clone());
        }
    }
    let categories = cat_order
        .into_iter()
        .filter_map(|id| cat_map.remove(&id))
        .filter(|c| c.deleted_at.is_none_or(|d| d >= cutoff))
        .collect();

    // 2. Todos
    let mut todo_order: Vec<String> = Vec::new();
    let mut todo_map: HashMap<String, Todo> = HashMap::new();
    for t in &local.todos {
        todo_order.push(t.id.clone());
        todo_map.insert(t.id.clone(), t.clone());
    }
    for rt in &remote.todos {
        if let Some(lt) = todo_map.get(&rt.id) {
            let l_ts = lt
                .updated_at
                .max(lt.deleted_at.unwrap_or(0))
                .max(lt.done_at.unwrap_or(0))
                .max(lt.created_at);
            let r_ts = rt
                .updated_at
                .max(rt.deleted_at.unwrap_or(0))
                .max(rt.done_at.unwrap_or(0))
                .max(rt.created_at);
            if r_ts > l_ts {
                todo_map.insert(rt.id.clone(), rt.clone());
            }
        } else {
            todo_order.push(rt.id.clone());
            todo_map.insert(rt.id.clone(), rt.clone());
        }
    }
    let todos = todo_order
        .into_iter()
        .filter_map(|id| todo_map.remove(&id))
        .filter(|t| t.deleted_at.is_none_or(|d| d >= cutoff))
        .collect();

    TodoData {
        version: DATA_VERSION,
        categories,
        inbox_collapsed: local.inbox_collapsed,
        todos,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_repo_accepts_short_and_full_url() {
        assert_eq!(normalize_repo("haaharden/todo-sync").unwrap(), "haaharden/todo-sync");
        assert_eq!(
            normalize_repo("https://github.com/haaharden/todo-sync.git").unwrap(),
            "haaharden/todo-sync"
        );
        assert_eq!(
            normalize_repo("  github.com/haaharden/todo-sync/  ").unwrap(),
            "haaharden/todo-sync"
        );
        assert!(normalize_repo("invalid").is_err());
        assert!(normalize_repo("a/b/c").is_err());
    }

    #[test]
    fn merge_and_equality_ignore_collapsed_state() {
        let local = TodoData {
            version: DATA_VERSION,
            categories: vec![Category {
                id: "c1".into(),
                name: "工作".into(),
                collapsed: true,
                updated_at: 100,
                deleted_at: None,
            }],
            inbox_collapsed: true,
            todos: vec![Todo {
                id: "t1".into(),
                text: "旧标题".into(),
                done: false,
                created_at: 10,
                done_at: None,
                category_id: Some("c1".into()),
                reminder: None,
                updated_at: 100,
                deleted_at: None,
                strong_alert: false,
                pinned: false,
            }],
        };
        let remote = TodoData {
            version: DATA_VERSION,
            categories: vec![Category {
                id: "c1".into(),
                name: "工作".into(),
                collapsed: false,
                updated_at: 100,
                deleted_at: None,
            }],
            inbox_collapsed: false,
            todos: vec![Todo {
                id: "t1".into(),
                text: "新标题".into(),
                done: true,
                created_at: 10,
                done_at: Some(200),
                category_id: Some("c1".into()),
                reminder: None,
                updated_at: 200,
                deleted_at: None,
                strong_alert: true,
                pinned: false,
            }],
        };
        let merged = merge_todo_data_at(&local, &remote, 1_000);
        assert_eq!(merged.todos[0].text, "新标题");
        assert!(merged.todos[0].done);
        assert!(merged.todos[0].strong_alert);
        assert!(merged.categories[0].collapsed);
        assert!(is_semantically_equal(&merged, &remote));

        // 超过 30 天的墓碑会被自动清理
        let mut stale_local = local.clone();
        stale_local.todos[0].deleted_at = Some(1_000);
        stale_local.todos[0].updated_at = 1_000;
        let pruned = merge_todo_data_at(&stale_local, &stale_local, 1_000 + TOMBSTONE_TTL_MS + 10_000);
        assert!(pruned.todos.is_empty());
    }

    #[test]
    fn parse_repo_is_private_guards_public_repos() {
        assert_eq!(parse_repo_is_private(r#"{"id":1,"private":true}"#), Some(true));
        assert_eq!(parse_repo_is_private(r#"{"id":1,"private":false}"#), Some(false));
        assert_eq!(parse_repo_is_private(r#"{"id":1}"#), None);
    }
}
