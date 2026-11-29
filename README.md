# DeskTodo：快捷键呼出式桌面待办面板

一个 exe，双击就能运行，不用安装。平时**完全隐身在系统托盘**（零视觉干扰，不挡桌面），后台照常运行定时提醒与 GitHub 双向同步；需要记事或查看今日待办时，按下快捷键即可在当前屏幕居中呼出，输入回车，按 **Esc** 或点击窗口外部自动收起。

与小米手机端 `Phone ToDo` 通过 GitHub 私有仓库实时双向同步（共用 `sync-data.json`）。

## 使用方法

| 操作 | 方式 |
|---|---|
| 呼出 / 收起面板 | 全局快捷键 **Ctrl+Alt+T**，或左键单击托盘图标 |
| 快速添加 | 全局快捷键 **Ctrl+Alt+N**（呼出并聚焦输入框），输入后回车；按 **Esc** 收起 |
| 自动收起 | 按 **Esc** 或点击窗口外部自动隐身回托盘 |
| 固定窗口 | 点标题栏的图钉按钮，固定后点击外部不自动收起（适合长时间对照整理） |
| 快捷定时 | 输入框右侧时间胶囊可一键循环切换 `+30分 / +1小时 / 今晚 20:00 / 明早 09:00 / 不提醒` |
| 编辑待办 | 双击文字原地改；点右侧铅笔图标编辑完整定时、重复规则、分类与手机端强提醒标记 |
| 分类筛选 / 管理 | 切到「全部」页签；点 `+ 分类` 新建，右键自定义分类名可原地重命名或清空删除 |
| 移动 / 调大小 | 拖动顶部空白栏移动，拖动右下角调整尺寸（自动记忆面板大小，下次呼出居中展示） |
| 检查更新 / 一键热更新 | 启动自动检测并每 4 小时静默复查；点顶栏下载图标可随时手动检查，发现新版自动显示「更新 vX.Y.Z」胶囊按钮，点击直接下载替换并重启 |
| 设置、开机静默自启、退出 | 点标题栏齿轮或右键托盘图标 |

- 再次双击 exe 不会开第二个窗口，只会把面板居中呼出。
- 开启「开机自启」后，系统登录时带 `--silent` 参数启动，**静默驻留托盘不弹窗**。

### 提醒和时区

提醒的时间按你选的时区填写（默认北京时间，可在设置里改），程序会自动换算成电脑本地时间，在对应时刻弹出 Windows 原生通知。
例如电脑在美西，设置"北京时间 10/30 09:00"，就会在美西 10/29 18:00 弹出。美国夏令时切换也会自动处理。

- 重复：按天 / 周（可选星期几）/ 月 / 年，可设间隔（如每 2 周）。每月 31 号这类日期，在没有 31 号的月份取当月最后一天
- 程序没运行时错过的提醒，下次启动时补发一次（标注"错过的提醒"），重复提醒随后跳到下一次
- 已完成的待办不提醒
- 通知没出现时：设置 → 提醒 → "发送测试通知"检查；再看 Windows 设置 → 系统 → 通知，以及是否开了勿扰

## 数据存放位置

数据保存在 exe 旁边的 `desk-todo-data` 文件夹里，复制 exe 时连同这个文件夹一起复制，就能带走全部数据：

```
DeskTodo.exe
desk-todo-data/
├─ data.json        待办数据
├─ settings.json    设置（字体、主题、快捷键、面板尺寸、GitHub 同步等）
├─ icon.png         通知上显示的图标
└─ backups/         每次启动自动备份一份 data.json，保留最近 10 份
```

如果 exe 所在目录不可写（例如 `C:\Program Files`），会改为保存到 `%APPDATA%\DeskTodo`。
设置面板底部可以看到实际路径，并能直接打开该文件夹。

程序会在注册表里写两处（都在当前用户下，不需要管理员权限）：

- `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\DeskTodo`：开机静默自启（带 `--silent`），只在开启时存在
- `HKCU\Software\Classes\AppUserModelId\Self.DeskTodo`：通知来源的名称和图标

不用的话，删掉 exe、数据文件夹和这两项注册表即可。

## 开发

### 环境

- Node.js 18+
- Rust，MSVC 工具链（`stable-x86_64-pc-windows-msvc`）
- Visual Studio 生成工具：只需"MSVC C++ 生成工具"和"Windows SDK"两个组件
- WebView2：Win11 自带；Win10 一般也已安装

### 命令

```powershell
npm install                              # 第一次：安装前端依赖
npm run app:dev                          # 开发模式（前端热更新）
pwsh -File scripts\build-release.ps1     # 编译发布版，输出 release\DeskTodo.exe
```

## 代码结构

前端（TypeScript）负责待办业务和界面；后端（Rust）只提供平台能力。

```
desk-todo/
├─ index.html                 界面结构
├─ src/                       前端
│  ├─ main.ts                 入口：启动、连接后端事件、失焦锁（BlurLockController）、Esc 分层收起
│  ├─ store.ts                业务逻辑：待办增删改、勾选、排序；分类；提醒推进
│  ├─ reminder.ts             提醒时间计算：时区换算、重复规则、显示格式
│  ├─ views/todoView.ts       待办列表界面（今日/往日遗留、全部/分类筛选、快捷定时添加）
│  ├─ views/editorView.ts     待办详情面板（内容、分类、定时、重复、强提醒/置顶）
│  ├─ views/settingsView.ts   设置面板（外观、快捷键、时区、GitHub 同步、开机自启）
│  ├─ api.ts                  调用后端命令、监听后端事件
│  ├─ types.ts                前后端共用的数据类型
│  ├─ hotkey.ts               快捷键字符串的生成和显示
│  ├─ ui.ts / icons.ts        小工具、图标
│  └─ styles.css              样式（Obsidian Dial 曜石暗色 / Fine Vellum 矿石纸白）
├─ src-tauri/                 后端
│  ├─ src/main.rs             入口：启动流程（支持 --silent）、窗口失焦自动收起、尺寸记忆
│  ├─ src/window_fx.rs        居中呼出定位、图钉固定、失焦自动隐藏与托盘防反弹
│  ├─ src/actions.rs          托盘、快捷键、命令共用的操作
│  ├─ src/github_sync.rs      GitHub 私有仓库双向同步（条目级 LWW + 30 天墓碑清理）
│  ├─ src/reminders.rs        提醒线程：到点弹 Windows 通知、注册通知身份
│  ├─ src/commands.rs         提供给前端的命令
│  ├─ src/storage.rs          数据文件读写、原子写入、备份
│  ├─ src/state.rs            全局共享状态
│  ├─ src/models.rs           数据模型（待办、设置）
│  ├─ src/tray.rs             托盘图标和菜单
│  ├─ src/updater.rs          GitHub Releases 检查、流式下载与单文件热替换重启
│  ├─ src/hotkeys.rs          全局快捷键
│  ├─ src/autostart.rs        开机自启（注册表 Run 项，附带 --silent）
│  └─ tauri.conf.json         窗口配置：无边框、实心阴影、居中呼出、不占任务栏
├─ assets/icon.svg            图标源文件（npx tauri icon assets/icon.svg 重新生成）
└─ scripts/build-release.ps1  发布脚本
```
