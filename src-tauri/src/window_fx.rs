//! 呼出式命令面板窗口控制：居中定位、图钉固定、失焦自动收起与防误触抖动处理。
//!
//! - 呼出时定位在当前鼠标所在显示器的居中偏上位置（类 Spotlight / Raycast 体验）
//! - 默认点击窗口外部自动隐藏到托盘；点亮图钉（`pinned`）或打开子面板/确认弹窗（`blur_lock`）时保持不收起
//! - 呼出后 250ms 内忽略瞬态失焦，避免刚显示就闪烁关闭
//! - 失焦收起后 350ms 内记录时间戳，避免点击托盘图标收起时先失焦隐藏又被托盘单击立刻重新打开

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, PhysicalPosition, PhysicalSize, WebviewWindow};
use windows_sys::Win32::Foundation::POINT;
use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;

use crate::models::PanelSize;
use crate::state::lock;

/// 主窗口的 label（和 tauri.conf.json 里一致）
pub const MAIN_LABEL: &str = "main";
/// 推送给前端的事件名：窗口状态变化（目前仅包含 pinned）
pub const EVENT_MODE_CHANGED: &str = "mode-changed";
/// 刚呼出后的失焦忽略宽限期
const SHOW_BLUR_GRACE: Duration = Duration::from_millis(250);
/// 失焦收起后托盘左键单击的防反弹时间窗
const TRAY_REOPEN_DEBOUNCE: Duration = Duration::from_millis(350);

/// 发给前端的窗口状态。
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModeInfo {
    /// 是否已固定（固定后点击窗口外部不自动收起）
    pub pinned: bool,
}

struct PanelState {
    /// 图钉固定：为 true 时失焦不自动隐藏
    pinned: bool,
    /// 前端子面板（编辑器/设置）或确认弹窗打开中：期间失焦不自动隐藏
    blur_lock: bool,
    /// 最近一次呼出窗口的时间
    last_shown_at: Option<Instant>,
    /// 最近一次因失焦自动隐藏的时间
    last_hidden_by_blur_at: Option<Instant>,
}

/// 命令面板窗口状态控制器，放在 [`crate::state::AppState`] 里共享。
pub struct WindowFx {
    st: Mutex<PanelState>,
}

impl WindowFx {
    pub fn new() -> Self {
        Self {
            st: Mutex::new(PanelState {
                pinned: false,
                blur_lock: false,
                last_shown_at: None,
                last_hidden_by_blur_at: None,
            }),
        }
    }

    /// 当前模式信息。
    pub fn info(&self) -> ModeInfo {
        let st = lock(&self.st);
        ModeInfo { pinned: st.pinned }
    }

    /// 设置"图钉固定"（点击外部不自动收起）。
    pub fn set_pinned(&self, app: &AppHandle, pinned: bool) {
        let mut st = lock(&self.st);
        st.pinned = pinned;
        let _ = app.emit(EVENT_MODE_CHANGED, ModeInfo { pinned: st.pinned });
    }

    /// 设置"失焦锁定"（打开设置、编辑面板或确认框期间防止切窗丢失进度）。
    pub fn set_blur_lock(&self, locked: bool) {
        lock(&self.st).blur_lock = locked;
    }

    /// 标记窗口刚刚被呼出。
    pub fn mark_shown(&self) {
        let mut st = lock(&self.st);
        st.last_shown_at = Some(Instant::now());
        st.last_hidden_by_blur_at = None;
    }

    /// 尝试消费一次"失焦自动隐藏"：如果允许隐藏则返回 true 并记录隐藏时间。
    pub fn try_consume_blur_hide(&self) -> bool {
        let mut st = lock(&self.st);
        if st.pinned || st.blur_lock {
            return false;
        }
        if let Some(shown_at) = st.last_shown_at {
            if shown_at.elapsed() < SHOW_BLUR_GRACE {
                return false;
            }
        }
        st.last_hidden_by_blur_at = Some(Instant::now());
        true
    }

    /// 是否刚刚因失焦收起（用于避免点击托盘图标时刚失焦隐藏又被托盘点击立刻弹回）。
    pub fn was_hidden_by_blur_recently(&self) -> bool {
        let mut st = lock(&self.st);
        if let Some(hidden_at) = st.last_hidden_by_blur_at {
            if hidden_at.elapsed() < TRAY_REOPEN_DEBOUNCE {
                st.last_hidden_by_blur_at = None;
                return true;
            }
        }
        false
    }
}

/// 将命令面板应用记忆尺寸，并定位到当前鼠标所在显示器的居中偏上位置。
pub fn position_centered(window: &WebviewWindow, saved_size: Option<PanelSize>) {
    let monitor = active_monitor(window);

    // 1. 恢复用户上次调整过的尺寸（限制在合理范围内，避免超出当前屏幕）
    if let Some(s) = saved_size {
        if s.width >= 360 && s.height >= 320 {
            let (w, h) = if let Some(ref m) = monitor {
                let max_w = (m.size().width as f64 * 0.9) as u32;
                let max_h = (m.size().height as f64 * 0.88) as u32;
                (s.width.min(max_w.max(360)), s.height.min(max_h.max(320)))
            } else {
                (s.width, s.height)
            };
            let _ = window.set_size(PhysicalSize::new(w, h));
        }
    }

    // 2. 在当前显示器居中偏上放置（约距顶部 34% 剩余高度，符合命令面板视线习惯）
    if let Some(m) = monitor {
        let m_pos = m.position();
        let m_size = m.size();
        let win_size = window
            .outer_size()
            .unwrap_or_else(|_| PhysicalSize::new(480, 580));

        let free_w = (m_size.width as i32 - win_size.width as i32).max(0);
        let free_h = (m_size.height as i32 - win_size.height as i32).max(0);
        let x = m_pos.x + free_w / 2;
        let y = m_pos.y + (free_h as f64 * 0.34) as i32;

        let _ = window.set_position(PhysicalPosition::new(x, y));
    }
}

/// 找到当前鼠标所在的显示器；取不到时回退到主显示器。
fn active_monitor(window: &WebviewWindow) -> Option<tauri::Monitor> {
    if let Some((cx, cy)) = cursor_pos() {
        if let Ok(monitors) = window.available_monitors() {
            if let Some(m) = monitors.into_iter().find(|m| {
                let p = m.position();
                let s = m.size();
                cx >= p.x && cx < p.x + s.width as i32 && cy >= p.y && cy < p.y + s.height as i32
            }) {
                return Some(m);
            }
        }
    }
    window.primary_monitor().ok().flatten()
}

/// 读取全局鼠标位置（物理像素）。
fn cursor_pos() -> Option<(i32, i32)> {
    let mut p = POINT { x: 0, y: 0 };
    // SAFETY: GetCursorPos 只往传入的 POINT 里写数据，指针来自栈上的有效变量
    let ok = unsafe { GetCursorPos(&mut p) };
    (ok != 0).then_some((p.x, p.y))
}
