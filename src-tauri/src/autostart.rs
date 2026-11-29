//! 开机自启：写 / 删注册表 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 里的一项。
//!
//! 只写当前用户的注册表，不需要管理员权限，也不影响"免安装"。
//! 记录的是 exe 的当前路径，所以每次启动时如果开启了自启，会重新写一遍，
//! 这样把 exe 挪到别的文件夹后自启依然有效。

use winreg::enums::HKEY_CURRENT_USER;
use winreg::RegKey;

/// 注册表 Run 键路径
const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
/// 在 Run 键下使用的值名
const VALUE_NAME: &str = "DeskTodo";

/// 开启或关闭开机自启。
pub fn apply(enable: bool) -> Result<(), String> {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let (run, _) = hkcu
        .create_subkey(RUN_KEY)
        .map_err(|e| format!("打开注册表失败：{e}"))?;

    if enable {
        let exe = std::env::current_exe().map_err(|e| format!("获取程序路径失败：{e}"))?;
        // 路径加引号，防止路径里有空格；开机自启时静默驻留托盘不弹窗
        let cmd = format!("\"{}\" --silent", exe.display());
        run.set_value(VALUE_NAME, &cmd)
            .map_err(|e| format!("写入开机自启失败：{e}"))
    } else {
        match run.delete_value(VALUE_NAME) {
            Ok(()) => Ok(()),
            // 本来就没有这一项，视为成功
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("删除开机自启失败：{e}")),
        }
    }
}
