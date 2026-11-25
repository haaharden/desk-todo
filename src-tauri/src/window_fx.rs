//! 窗口效果：穿透模式 / 编辑模式的切换，以及"按住 Ctrl 悬停唤醒"。
//!
//! ## 两种模式
//! - **穿透模式**（平时）：窗口忽略鼠标，点击直接落到下面的软件上；界面只显示待办文字。
//! - **编辑模式**：窗口能正常点击、输入；界面显示输入框和按钮。
//!
//! ## 什么时候进入编辑模式
//! 下面三个条件任意一个成立，就是编辑模式：
//! 1. `pinned`：用快捷键 / 托盘 / 图钉按钮"锁定"了编辑模式
//! 2. `hover`：鼠标在窗口上方时按下了唤醒键（默认 Ctrl）；鼠标移出窗口 400ms 后自动失效
//! 3. `hold`：前端正在输入文字或打开了设置面板（由前端通知），防止鼠标一移开就丢失输入
//!
//! 窗口处于穿透模式时收不到任何鼠标事件，所以"悬停唤醒"只能靠后台线程
//! 定时读取全局鼠标位置和按键状态来实现。

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};
use windows_sys::Win32::Foundation::POINT;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, VK_CONTROL, VK_MENU, VK_SHIFT,
};
use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;

use crate::models::{WakeKey, WindowRect};
use crate::state::{lock, AppState};

/// 主窗口的 label（和 tauri.conf.json 里一致）
pub const MAIN_LABEL: &str = "main";
/// 推送给前端的事件名：模式变化
pub const EVENT_MODE_CHANGED: &str = "mode-changed";
/// 悬停检测的轮询间隔
const POLL_INTERVAL: Duration = Duration::from_millis(40);
/// 鼠标离开窗口多久后退出悬停编辑（留一点余量，避免拖边缘调大小时误退出）
const LEAVE_GRACE: Duration = Duration::from_millis(400);

/// 发给前端的模式信息。
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModeInfo {
    /// 当前是否为编辑模式（可点击）
    pub interactive: bool,
    /// 是否锁定在编辑模式
    pub pinned: bool,
}

/// 模式相关的内部状态。
struct ModeState {
    /// 锁定编辑模式
    pinned: bool,
    /// 悬停唤醒中
    hover: bool,
    /// 前端要求保持（正在输入 / 设置面板打开）
    hold: bool,
    /// 当前实际生效的模式：true = 编辑模式
    interactive: bool,
    /// 窗口当前是否可见（隐藏时不做悬停检测）
    visible: bool,
    /// 悬停唤醒键
    wake_key: WakeKey,
    /// 窗口位置和大小缓存（物理像素），悬停检测用，避免每次都去查询窗口
    rect: Option<WindowRect>,
}

/// 窗口模式控制器，放在 [`AppState`] 里共享。
pub struct WindowFx {
    /// 内部状态
    st: Mutex<ModeState>,
}

impl WindowFx {
    /// 创建控制器。初始为穿透模式。
    pub fn new(wake_key: WakeKey) -> Self {
        Self {
            st: Mutex::new(ModeState {
                pinned: false,
                hover: false,
                hold: false,
                interactive: false,
                visible: false,
                wake_key,
                rect: None,
            }),
        }
    }

    /// 当前模式信息。
    pub fn info(&self) -> ModeInfo {
        let st = lock(&self.st);
        ModeInfo {
            interactive: st.interactive,
            pinned: st.pinned,
        }
    }

    /// 当前是否锁定在编辑模式。
    pub fn is_pinned(&self) -> bool {
        lock(&self.st).pinned
    }

    /// 设置"锁定编辑模式"。
    pub fn set_pinned(&self, app: &AppHandle, pinned: bool) {
        let mut st = lock(&self.st);
        st.pinned = pinned;
        // pinned 本身也要显示在界面上（图钉按钮），所以即使模式没变也通知前端
        apply(app, &mut st, true);
    }

    /// 设置"前端要求保持编辑模式"。
    pub fn set_hold(&self, app: &AppHandle, hold: bool) {
        let mut st = lock(&self.st);
        st.hold = hold;
        apply(app, &mut st, false);
    }

    /// 设置悬停唤醒状态（只由悬停检测线程调用）。
    fn set_hover(&self, app: &AppHandle, hover: bool) {
        let mut st = lock(&self.st);
        st.hover = hover;
        apply(app, &mut st, false);
    }

    /// 修改悬停唤醒键。
    pub fn set_wake_key(&self, key: WakeKey) {
        lock(&self.st).wake_key = key;
    }

    /// 记录窗口是否可见。隐藏时顺便清掉悬停状态。
    pub fn set_visible(&self, app: &AppHandle, visible: bool) {
        let mut st = lock(&self.st);
        st.visible = visible;
        if !visible {
            st.hover = false;
            apply(app, &mut st, false);
        }
    }

    /// 更新窗口位置缓存。
    pub fn set_position(&self, x: i32, y: i32) {
        let mut st = lock(&self.st);
        if let Some(r) = st.rect.as_mut() {
            r.x = x;
            r.y = y;
        }
    }

    /// 更新窗口大小缓存。
    pub fn set_size(&self, width: u32, height: u32) {
        let mut st = lock(&self.st);
        if let Some(r) = st.rect.as_mut() {
            r.width = width;
            r.height = height;
        }
    }

    /// 整体设置窗口矩形缓存（启动时用）。
    fn set_rect(&self, rect: WindowRect) {
        lock(&self.st).rect = Some(rect);
    }
}

/// 根据 pinned / hover / hold 算出目标模式，有变化就切换窗口的鼠标穿透并通知前端。
///
/// 调用时持有状态锁：窗口的 set 类方法只是往主线程投递消息、不会等待，
/// 所以这里不会和主线程互相等待而卡死；持锁也保证了多个线程同时切换时状态一致。
fn apply(app: &AppHandle, st: &mut ModeState, force_emit: bool) {
    let target = st.pinned || st.hover || st.hold;
    let changed = target != st.interactive;
    if changed {
        st.interactive = target;
        if let Some(w) = app.get_webview_window(MAIN_LABEL) {
            // 编辑模式 = 不忽略鼠标；穿透模式 = 忽略鼠标
            let _ = w.set_ignore_cursor_events(!target);
        }
    }
    if changed || force_emit {
        let info = ModeInfo {
            interactive: st.interactive,
            pinned: st.pinned,
        };
        let _ = app.emit(EVENT_MODE_CHANGED, info);
    }
}

/// 启动时恢复窗口位置和大小。
///
/// 保存的位置不在任何显示器上（比如拔掉了副屏）时，改为放到主屏右上角。
pub fn restore_window(window: &WebviewWindow, saved: Option<WindowRect>) {
    if let Some(r) = saved {
        if r.width >= 100 && r.height >= 80 && is_on_some_monitor(window, &r) {
            let _ = window.set_size(PhysicalSize::new(r.width, r.height));
            let _ = window.set_position(PhysicalPosition::new(r.x, r.y));
            return;
        }
    }

    // 默认位置：主屏右上角，留一点边距
    if let Ok(Some(m)) = window.primary_monitor() {
        let scale = m.scale_factor();
        let size = window
            .outer_size()
            .unwrap_or_else(|_| PhysicalSize::new(300, 420));
        let margin = (24.0 * scale) as i32;
        let x = m.position().x + m.size().width as i32 - size.width as i32 - margin;
        let y = m.position().y + (80.0 * scale) as i32;
        let _ = window.set_position(PhysicalPosition::new(x, y));
    }
}

/// 判断窗口标题栏附近的一个点是否落在某个显示器内。
fn is_on_some_monitor(window: &WebviewWindow, r: &WindowRect) -> bool {
    let (cx, cy) = (r.x + 40, r.y + 20);
    window
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .any(|m| {
            let p = m.position();
            let s = m.size();
            cx >= p.x && cx < p.x + s.width as i32 && cy >= p.y && cy < p.y + s.height as i32
        })
}

/// 窗口显示出来之后调用：进入穿透模式，并记录初始位置。
pub fn init_after_show(app: &AppHandle, window: &WebviewWindow) {
    let state = app.state::<AppState>();
    let _ = window.set_ignore_cursor_events(true);
    if let (Ok(p), Ok(s)) = (window.outer_position(), window.outer_size()) {
        state.fx.set_rect(WindowRect {
            x: p.x,
            y: p.y,
            width: s.width,
            height: s.height,
        });
    }
    state.fx.set_visible(app, true);
}

/// 启动悬停检测线程：鼠标在窗口上方并按住唤醒键时进入编辑模式，移出后退出。
pub fn spawn_hover_watcher(app: AppHandle) {
    std::thread::spawn(move || {
        // 鼠标从什么时候开始离开窗口（用于 LEAVE_GRACE 判断）
        let mut leave_since: Option<Instant> = None;

        loop {
            std::thread::sleep(POLL_INTERVAL);
            let state = app.state::<AppState>();

            // 只复制需要的字段，尽快释放锁
            let (visible, rect, wake_key, hover) = {
                let st = lock(&state.fx.st);
                (st.visible, st.rect, st.wake_key, st.hover)
            };
            let Some(rect) = rect else { continue };
            if !visible {
                leave_since = None;
                continue;
            }
            let Some((cx, cy)) = cursor_pos() else { continue };

            let inside = cx >= rect.x
                && cx < rect.x + rect.width as i32
                && cy >= rect.y
                && cy < rect.y + rect.height as i32;

            if inside {
                leave_since = None;
                // 鼠标在窗口上 + 按住唤醒键 → 进入悬停编辑
                if !hover && is_key_down(wake_key) {
                    state.fx.set_hover(&app, true);
                }
            } else if hover {
                // 鼠标离开超过宽限时间 → 退出悬停编辑
                let since = *leave_since.get_or_insert_with(Instant::now);
                if since.elapsed() >= LEAVE_GRACE {
                    leave_since = None;
                    state.fx.set_hover(&app, false);
                }
            }
        }
    });
}

/// 读取全局鼠标位置（物理像素）。
fn cursor_pos() -> Option<(i32, i32)> {
    let mut p = POINT { x: 0, y: 0 };
    // SAFETY: GetCursorPos 只往传入的 POINT 里写数据，指针来自栈上的有效变量
    let ok = unsafe { GetCursorPos(&mut p) };
    (ok != 0).then_some((p.x, p.y))
}

/// 判断唤醒键当前是否按下。
fn is_key_down(key: WakeKey) -> bool {
    let vk = match key {
        WakeKey::Ctrl => VK_CONTROL,
        WakeKey::Alt => VK_MENU,
        WakeKey::Shift => VK_SHIFT,
        WakeKey::None => return false,
    };
    // SAFETY: GetAsyncKeyState 是只读查询，没有指针参数
    let state = unsafe { GetAsyncKeyState(vk as i32) };
    // 最高位为 1 表示按键当前处于按下状态
    (state as u16 & 0x8000) != 0
}
