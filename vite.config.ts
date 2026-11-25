// Vite 配置：开发时给 Tauri 提供前端页面，发布时打包到 dist/。
import { defineConfig } from "vite";

export default defineConfig({
  // 不清屏，方便看 Rust 编译输出
  clearScreen: false,
  server: {
    // 端口要和 tauri.conf.json 的 devUrl 一致
    port: 1420,
    strictPort: true,
    // 不监听 Rust 目录，避免改 Rust 代码时前端也刷新
    watch: { ignored: ["**/src-tauri/**"] },
  },
  build: {
    // WebView2 基于新版 Chromium，可以直接用新语法
    target: "chrome110",
    outDir: "dist",
  },
});
