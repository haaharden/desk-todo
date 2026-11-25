// 前端入口：读取数据和设置，创建视图，连接后端事件，管理"编辑模式保持"（hold）与 GitHub 同步。

import "./styles.css";
import { api, events, win } from "./api";
import { icons } from "./icons";
import { TodoStore } from "./store";
import type { ModeInfo, Settings } from "./types";
import { $, applyAppearance, isTextField, toast } from "./ui";
import { EditorView } from "./views/editorView";
import { SettingsView } from "./views/settingsView";
import { TodoView } from "./views/todoView";

class HoldController {
  private editing = false;
  private openPanels = new Set<string>();
  private sent = false;

  constructor() {
    document.addEventListener("focusin", (e) => {
      this.editing = isTextField(e.target as Element);
      this.sync();
    });
    document.addEventListener("focusout", () => {
      window.setTimeout(() => {
        this.editing = isTextField(document.activeElement);
        this.sync();
      }, 0);
    });
    window.addEventListener("blur", () => this.sync());
    window.addEventListener("focus", () => this.sync());
  }

  setPanelOpen(name: string, open: boolean): void {
    if (open) this.openPanels.add(name);
    else this.openPanels.delete(name);
    this.sync();
  }

  assumeHeld(): void {
    this.sent = true;
    window.setTimeout(() => this.sync(), 500);
  }

  private sync(): void {
    const want = this.openPanels.size > 0 || (this.editing && document.hasFocus());
    if (want !== this.sent) {
      this.sent = want;
      void api.setHold(want);
    }
  }
}

async function boot(): Promise<void> {
  const [data, initialSettings, initialMode, info] = await Promise.all([
    api.loadTodos(),
    api.getSettings(),
    api.getMode(),
    api.appInfo(),
  ]);

  let settings: Settings = initialSettings;
  let mode: ModeInfo = initialMode;

  applyAppearance(settings);

  const syncBtn = $<HTMLButtonElement>("btn-sync");
  syncBtn.innerHTML = icons.sync;

  function refreshSyncButtonVisibility(): void {
    syncBtn.classList.toggle("hidden", !settings.githubSyncEnabled);
  }
  refreshSyncButtonVisibility();

  let syncTimer: number | undefined;
  let syncing = false;

  async function runGithubSync(silent: boolean): Promise<void> {
    if (!settings.githubSyncEnabled || syncing) return;
    syncing = true;
    syncBtn.classList.add("spinning");
    try {
      const res = await api.githubSyncNow();
      store.replaceFromSync(res.data);
      if (!silent) toast(`GitHub ${res.message}`, 2500);
    } catch (e) {
      if (!silent) toast(`同步失败：${e}`, 5000);
    } finally {
      syncing = false;
      syncBtn.classList.remove("spinning");
    }
  }

  function scheduleGithubSync(): void {
    if (!settings.githubSyncEnabled) return;
    window.clearTimeout(syncTimer);
    syncTimer = window.setTimeout(() => void runGithubSync(true), 3000);
  }

  // ---- 待办数据和列表 ----
  const store = new TodoStore(data, async (d) => {
    try {
      await api.saveTodos(d);
      scheduleGithubSync();
    } catch (e) {
      toast(`保存失败：${e}`);
    }
  });

  const hold = new HoldController();

  const editorView = new EditorView(store, {
    getDefaultTimeZone: () => settings.reminderTimeZone,
    onOpenChange: (open) => hold.setPanelOpen("editor", open),
  });

  const todoView = new TodoView(store, {
    getDefaultTimeZone: () => settings.reminderTimeZone,
    getShowDone: () => settings.showDone,
    setShowDone: (show) => void saveSettings({ ...settings, showDone: show }),
    openEditor: (id) => editorView.open(id),
    openNewEditor: (defaultCatId) => editorView.openNew(defaultCatId),
  });

  async function saveSettings(next: Settings): Promise<void> {
    settings = next;
    applyAppearance(settings);
    refreshSyncButtonVisibility();
    todoView.render();
    try {
      settings = await api.updateSettings(next);
      refreshSyncButtonVisibility();
    } catch (e) {
      toast(String(e), 5000);
      settings = await api.getSettings();
      applyAppearance(settings);
      refreshSyncButtonVisibility();
      todoView.render();
      settingsView.fill(settings);
    }
  }

  const settingsView = new SettingsView(info, {
    getSettings: () => settings,
    onPreview: (s) => applyAppearance(s),
    onChange: (s) => void saveSettings(s),
    onOpenChange: (open) => hold.setPanelOpen("settings", open),
    onGithubConnect: async (repo, token) => {
      if (syncing) return;
      syncing = true;
      toast("正在验证 GitHub 私有仓库并首次同步…", 4000);
      try {
        const res = await api.githubSyncConnect(repo, token);
        settings = res.settings;
        store.replaceFromSync(res.data);
        refreshSyncButtonVisibility();
        settingsView.fill(settings);
        toast(`已连接 ${settings.githubSyncRepo} · ${res.message}`, 3500);
      } catch (e) {
        toast(`连接失败：${e}`, 6000);
      } finally {
        syncing = false;
      }
    },
    onGithubSync: async () => {
      await runGithubSync(false);
    },
    onGithubDisconnect: async () => {
      try {
        settings = await api.githubSyncDisconnect();
        refreshSyncButtonVisibility();
        settingsView.fill(settings);
        toast("已断开 GitHub 同步", 3000);
      } catch (e) {
        toast(`断开失败：${e}`, 5000);
      }
    },
  });

  // ---- 窗口模式 ----
  function setMode(m: ModeInfo): void {
    mode = m;
    document.body.classList.toggle("mode-active", m.interactive);
    document.body.classList.toggle("mode-passive", !m.interactive);
    document.body.classList.toggle("pinned", m.pinned);
    if (!m.interactive) (document.activeElement as HTMLElement | null)?.blur?.();
  }
  setMode(mode);

  // ---- 标题栏按钮 ----
  $("btn-pin").innerHTML = icons.pin;
  $("btn-settings").innerHTML = icons.gear;
  $("btn-hide").innerHTML = icons.minus;
  syncBtn.addEventListener("click", () => void runGithubSync(false));
  $("btn-pin").addEventListener("click", () => void api.setPinned(!mode.pinned));
  $("btn-settings").addEventListener("click", () => settingsView.open());
  $("btn-hide").addEventListener("click", () => void api.hideWindow());
  $("resize-grip").addEventListener("mousedown", (e) => {
    e.preventDefault();
    void win.startResize();
  });

  document.addEventListener("contextmenu", (e) => {
    if (!isTextField(e.target as Element)) e.preventDefault();
  });

  // ---- 后端事件 ----
  await events.onModeChanged(setMode);
  await events.onQuickAdd(() => {
    hold.assumeHeld();
    settingsView.close();
    editorView.close();
    setMode({ ...mode, interactive: true });
    todoView.focusInput();
  });
  await events.onOpenSettings(() => {
    editorView.close();
    settingsView.open();
  });
  await events.onSettingsChanged((s) => {
    settings = s;
    applyAppearance(s);
    refreshSyncButtonVisibility();
    settingsView.fill(s);
    todoView.render();
  });
  await events.onToast((msg) => toast(msg, 5000));
  await events.onReminderFired((r) => {
    const text = store.find(r.id)?.text;
    store.advanceReminder(r.id, r.firedAt);
    todoView.ring(r.id);
    if (text) toast(`⏰ ${text}`, 8000);
  });

  await api.frontendReady();

  // 启动时静默同步一次，并每 5 分钟检查一次云端更新
  void runGithubSync(true);
  window.setInterval(() => void runGithubSync(true), 5 * 60 * 1000);

  const warnings = await api.takeWarnings();
  if (warnings.length > 0) toast(warnings.join("\n"), 8000);
}

boot().catch((e) => toast(`启动失败：${e}`, 10000));
