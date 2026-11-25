# 编译发布版 DeskTodo.exe，输出到 release\ 文件夹（单文件，可直接拷走运行）。
#
# 用法（在项目根目录）：  pwsh -File scripts\build-release.ps1
#
# 需要：Rust（MSVC 工具链）+ Visual Studio 生成工具（C++ 编译器和 Windows SDK）+ Node.js。
# MSVC 工具链会把 WebView2 加载器静态编译进 exe，所以不需要附带任何 DLL。

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

# 1. 确保能找到 cargo（刚装完 Rust 时当前终端的 PATH 可能还没刷新）
$cargoBin = Join-Path $env:USERPROFILE ".cargo\bin"
if (-not (Test-Path (Join-Path $cargoBin "cargo.exe"))) { throw "找不到 cargo，请先安装 Rust（rustup）" }
$env:PATH = "$cargoBin;$env:PATH"

Push-Location $root
try {
    # 2. 安装前端依赖（第一次）
    if (-not (Test-Path "node_modules")) { npm install }

    # 3. 编译：前端打包 + Rust 发布版，不生成安装包
    npm run app:release
    if ($LASTEXITCODE -ne 0) { throw "编译失败" }

    # 4. 复制到 release\
    $out = Join-Path $root "release"
    New-Item -ItemType Directory -Force $out | Out-Null
    $exe = Join-Path $root "src-tauri\target\release\desk-todo.exe"
    Copy-Item $exe (Join-Path $out "DeskTodo.exe") -Force
    $size = [math]::Round((Get-Item $exe).Length / 1MB, 1)
    Write-Host "完成：release\DeskTodo.exe（$size MB）" -ForegroundColor Green
}
finally {
    Pop-Location
}
