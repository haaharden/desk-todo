# DeskTodo：常驻桌面的半透明待办清单

一个 exe，双击就能运行，不用安装。平时半透明地浮在屏幕上，鼠标点击会直接穿透到下面的软件；
需要操作时，把鼠标移到窗口上并**按住 Ctrl**，就可以点击、勾选、输入。

## 使用方法

| 操作 | 方式 |
|---|---|
| 临时操作待办 | 鼠标移到窗口上，按住 **Ctrl**（可在设置里换成 Alt / Shift）。移开后自动恢复穿透 |
| 锁定 / 解锁编辑模式 | 快捷键 **Ctrl+Alt+T**，或左键单击托盘图标，或点标题栏的图钉 |
| 快速添加 | 快捷键 **Ctrl+Alt+N**，输入后回车；Esc 退出 |
| 编辑 | 双击待办文字；回车保存，Esc 取消，清空内容等于删除 |
| 排序 / 换分类 | 编辑模式下拖动待办；拖到分类标题上 = 移进该分类 |
| 分类 | 标题栏的文件夹按钮新建；点分类标题折叠 / 展开；标题上的按钮可添加、重命名、删除；拖动标题调整顺序 |
| 提醒 | 点待办右侧的铃铛，设置时区、日期、时间和重复方式；到点弹出 Windows 通知 |
| 移动窗口 / 调大小 | 编辑模式下拖动标题栏 / 右下角 |
| 隐藏、设置、开机自启、退出 | 右键托盘图标 |

再次双击 exe 不会开第二个窗口，只会把已运行的窗口显示出来。

### 提醒和时区

提醒的时间按你选的时区填写（默认北京时间，可在设置里改），程序会自动换算成电脑本地时间，在对应时刻弹出通知。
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
├─ settings.json    设置（透明度、快捷键、窗口位置等）
├─ icon.png         通知上显示的图标
└─ backups/         每次启动自动备份一份 data.json，保留最近 10 份
```

如果 exe 所在目录不可写（例如 `C:\Program Files`），会改为保存到 `%APPDATA%\DeskTodo`。
设置面板底部可以看到实际路径，并能直接打开该文件夹。

程序会在注册表里写两处（都在当前用户下，不需要管理员权限）：

- `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\DeskTodo`：开机自启，只在开启时存在
- `HKCU\Software\Classes\AppUserModelId\Self.DeskTodo`：通知来源的名称和图标

不用了的话，删掉 exe、数据文件夹和这两项注册表即可。

## 开发

### 环境

- Node.js 18+
- Rust，MSVC 工具链（`stable-x86_64-pc-windows-msvc`）
- Visual Studio 生成工具：只需"MSVC C++ 生成工具"和"Windows SDK"两个组件
- WebView2：Win11 自带；Win10 一般也已安装

必须使用 MSVC 工具链：它会把 WebView2 加载器静态编译进 exe，最终只有一个文件。
GNU 工具链做不到这一点，编出来的 exe 旁边必须再放一个 `WebView2Loader.dll`。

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
│  ├─ main.ts                 入口：启动、连接后端事件、编辑模式保持（hold）
│  ├─ store.ts                业务逻辑：待办增删改、勾选、排序；分类；提醒推进
│  ├─ reminder.ts             提醒时间计算：时区换算、重复规则、显示格式
│  ├─ views/todoView.ts       待办列表界面（按分类分组、折叠、拖拽）
│  ├─ views/editorView.ts     待办详情面板（内容、分类、提醒）
│  ├─ views/settingsView.ts   设置面板
│  ├─ api.ts                  调用后端命令、监听后端事件
│  ├─ types.ts                前后端共用的数据类型
│  ├─ hotkey.ts               快捷键字符串的生成和显示
│  ├─ ui.ts / icons.ts        小工具、图标
│  └─ styles.css              样式（透明度通过 CSS 变量控制）
├─ src-tauri/                 后端
│  ├─ src/main.rs             入口：启动流程、窗口事件
│  ├─ src/window_fx.rs        穿透 / 编辑模式切换、按住 Ctrl 悬停唤醒
│  ├─ src/actions.rs          托盘、快捷键、命令共用的操作
│  ├─ src/reminders.rs        提醒线程：到点弹 Windows 通知、注册通知身份
│  ├─ src/commands.rs         提供给前端的命令
│  ├─ src/storage.rs          数据文件读写、原子写入、备份
│  ├─ src/state.rs            全局共享状态
│  ├─ src/models.rs           数据模型（待办、设置）
│  ├─ src/tray.rs             托盘图标和菜单
│  ├─ src/hotkeys.rs          全局快捷键
│  ├─ src/autostart.rs        开机自启（注册表 Run 项）
│  └─ tauri.conf.json         窗口配置：无边框、透明、置顶、不显示在任务栏
├─ assets/icon.svg            图标源文件（npx tauri icon assets/icon.svg 重新生成）
└─ scripts/build-release.ps1  发布脚本
```

### 编辑模式的判定

窗口在以下任一条件成立时可点击，否则鼠标穿透（见 `window_fx.rs`）：

1. **pinned**：快捷键、托盘或图钉按钮锁定了编辑模式
2. **hover**：鼠标在窗口上时按下了唤醒键；鼠标移出 400ms 后失效
3. **hold**：前端正在输入文字或打开了设置面板（由前端通知）

穿透状态下窗口收不到鼠标事件，所以"悬停唤醒"由后台线程每 40ms 读取一次全局鼠标位置和按键状态来实现。

### 提醒的分工

- 前端（`reminder.ts`）：根据日期、时刻、时区和重复规则算出下一次提醒的绝对时间，存进待办的 `reminder.nextAt`
- 后端（`reminders.rs`）：每 5 秒检查一次，`nextAt` 到了就弹通知并通知前端；前端再算出下一次（重复）或清空（一次性）

后端只认绝对时间，不需要懂时区和重复规则；窗口隐藏时前端定时器被降频也不影响准时提醒。
