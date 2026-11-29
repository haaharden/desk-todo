// 前端入口：读取数据和设置，创建四维规划视图/习惯视图/编辑器/设置，连接后端事件与同步。

import "./styles.css";
import { api, events, win } from "./api";
import { icons } from "./icons";
import { TodoStore } from "./store";
import type { ModeInfo, Settings } from "./types";
import { $, applyAppearance, isTextField, toast } from "./ui";
import { EditorView } from "./views/editorView";
import { HabitView } from "./views/habitView";
import { SettingsView, type UpdateUiState } from "./views/settingsView";
import { TodoView } from "./views/todoView";

class BlurLockController {
  private locks = new Set<string>();
  private sent = false;

  async setLock(name: string, locked: boolean): Promise<void> {
    if (locked) this.locks.add(name);
    else this.locks.delete(name);
    const want = this.locks.size > 0;
    if (want !== this.sent) {
      this.sent = want;
      await api.setBlurLock(want);
    }
  }

  async confirm(message: string): Promise<boolean> {
    await this.setLock("confirm", true);
    const ok = window.confirm(message);
    window.setTimeout(() => void this.setLock("confirm", false), 160);
    return ok;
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

  const updateCheckBtn = $<HTMLButtonElement>("btn-update-check");
  updateCheckBtn.innerHTML = icons.update;
  updateCheckBtn.title = `检查更新（当前 v${info.version}）`;

  const updateReadyBtn = $<HTMLButtonElement>("btn-update-ready");
  const updateReadyFill = updateReadyBtn.querySelector<HTMLElement>(".update-pill-fill")!;
  const updateReadyLabel = $("btn-update-label");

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

  const updateState: UpdateUiState = {
    checking: false,
    installing: false,
    progress: 0,
    release: null,
    error: null,
  };

  function renderUpdateUi(): void {
    const rel = updateState.release;
    const hasNew = !!rel && rel.isNewer;

    updateCheckBtn.classList.toggle("hidden", hasNew);
    updateCheckBtn.classList.toggle("spinning", updateState.checking);
    updateCheckBtn.disabled = updateState.checking || updateState.installing;
    updateCheckBtn.title = updateState.checking ? "正在检查更新…" : `检查更新（当前 v${info.version}）`;

    updateReadyBtn.classList.toggle("hidden", !hasNew);
    updateReadyBtn.classList.toggle("is-installing", updateState.installing);
    updateReadyBtn.disabled = updateState.installing;

    if (hasNew && rel) {
      if (updateState.installing) {
        updateReadyLabel.textContent = updateState.progress >= 100 ? "重启中…" : `更新 ${updateState.progress}%`;
        updateReadyFill.style.width = `${updateState.progress}%`;
      } else {
        updateReadyLabel.textContent = `更新 ${rel.tagName}`;
        updateReadyFill.style.width = "0%";
      }
      const sizeText = rel.exeSizeBytes > 0 ? ` (${(rel.exeSizeBytes / (1024 * 1024)).toFixed(1)} MB)` : "";
      const notes = rel.releaseNotes.trim().slice(0, 140);
      updateReadyBtn.title = notes
        ? `点击更新到 ${rel.tagName}${sizeText}\n${notes}`
        : `点击一键热更新到 ${rel.tagName}${sizeText}`;
    }

    settingsView.setUpdateState(updateState);
  }

  async function runCheckUpdate(silent: boolean, repoOverride?: string): Promise<void> {
    if (updateState.checking || updateState.installing) return;
    updateState.checking = true;
    if (!silent) updateState.error = null;
    renderUpdateUi();
    try {
      const rel = await api.checkUpdate(repoOverride ?? settings.githubUpdateRepo);
      updateState.release = rel;
      updateState.error = null;
      if (!silent) {
        if (rel.isNewer) {
          toast(
            rel.exeDownloadUrl
              ? `发现新版本 ${rel.tagName}，点击顶部「更新」按钮一键升级`
              : `发现新版本 ${rel.tagName}（安装包仍在上传中）`,
            3600,
          );
        } else {
          toast(`当前已是最新版 v${info.version}`, 2200);
        }
      }
    } catch (e) {
      const msg = String(e);
      if (!silent) {
        updateState.error = msg;
        toast(msg, 4500);
      }
    } finally {
      updateState.checking = false;
      renderUpdateUi();
    }
  }

  async function runInstallUpdate(): Promise<void> {
    if (updateState.installing) return;
    let rel = updateState.release;
    if (!rel || !rel.isNewer) {
      await runCheckUpdate(false);
      rel = updateState.release;
      if (!rel || !rel.isNewer) return;
    }
    if (!rel.exeDownloadUrl) {
      await runCheckUpdate(false);
      rel = updateState.release;
      if (!rel || !rel.exeDownloadUrl) {
        toast("该版本尚未上传 Windows 安装包，请稍后重试", 4000);
        return;
      }
    }

    updateState.installing = true;
    updateState.progress = 0;
    updateState.error = null;
    void blurLock.setLock("update", true);
    renderUpdateUi();
    toast(`开始下载 ${rel.tagName}，完成后将自动重启更新`, 3000);

    try {
      await api.installUpdate(rel.exeDownloadUrl, rel.exeSizeBytes);
      updateState.progress = 100;
      renderUpdateUi();
      toast("更新已就绪，正在重启 DeskTodo…", 4000);
    } catch (e) {
      const msg = String(e);
      updateState.installing = false;
      updateState.progress = 0;
      updateState.error = msg;
      void blurLock.setLock("update", false);
      renderUpdateUi();
      toast(`更新失败：${msg}`, 6000);
    }
  }

  const store = new TodoStore(data, async (d) => {
    try {
      await api.saveTodos(d);
      scheduleGithubSync();
    } catch (e) {
      toast(`保存失败：${e}`);
    }
  });

  const blurLock = new BlurLockController();

  const editorView = new EditorView(store, {
    getDefaultTimeZone: () => settings.reminderTimeZone,
    onOpenChange: (open) => void blurLock.setLock("editor", open),
    confirmAction: (msg) => blurLock.confirm(msg),
  });

  const habitView = new HabitView(store, {
    onOpenChange: (open) => void blurLock.setLock("habits", open),
    confirmAction: (msg) => blurLock.confirm(msg),
  });

  const todoView = new TodoView(store, {
    getSettings: () => settings,
    getDefaultTimeZone: () => settings.reminderTimeZone,
    getShowDone: () => settings.showDone,
    setShowDone: (show) => void saveSettings({ ...settings, showDone: show }),
    snoozeMemoTidyToday: (todayKey) => void saveSettings({ ...settings, memoLastRemindedDay: todayKey }),
    openEditor: (id) => editorView.open(id),
    openNewEditor: (opts) => editorView.openNew(opts),
    openHabits: (focusNew) => habitView.open(focusNew),
    openSettings: () => settingsView.open(),
    confirmAction: (msg) => blurLock.confirm(msg),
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
    onOpenChange: (open) => void blurLock.setLock("settings", open),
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
    onCheckUpdate: async (repo) => {
      await runCheckUpdate(false, repo);
    },
    onInstallUpdate: async () => {
      await runInstallUpdate();
    },
  });

  renderUpdateUi();

  function setMode(m: ModeInfo): void {
    mode = m;
    document.body.classList.toggle("pinned", m.pinned);
  }
  setMode(mode);

  $("btn-pin").innerHTML = icons.pin;
  $("btn-settings").innerHTML = icons.gear;
  $("btn-hide").innerHTML = icons.minus;
  updateCheckBtn.addEventListener("click", () => void runCheckUpdate(false));
  updateReadyBtn.addEventListener("click", () => void runInstallUpdate());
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

  // 全局快捷键：Alt+1~4 切换四维地平线，Alt+←/→ 翻周期，Esc 分层收起
  document.addEventListener("keydown", (e) => {
    if (e.altKey && !editorView.isOpen && !settingsView.isOpen && !habitView.isOpen) {
      if (e.key === "1") {
        e.preventDefault();
        todoView.switchHorizon("day");
        return;
      }
      if (e.key === "2") {
        e.preventDefault();
        todoView.switchHorizon("week");
        return;
      }
      if (e.key === "3") {
        e.preventDefault();
        todoView.switchHorizon("month");
        return;
      }
      if (e.key === "4") {
        e.preventDefault();
        todoView.switchHorizon("backlog");
        return;
      }
      if (e.key === "5") {
        e.preventDefault();
        todoView.switchHorizon("memo");
        return;
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        todoView.shiftPeriod(-1);
        return;
      }
      if (e.key === "ArrowRight") {
        e.preventDefault();
        todoView.shiftPeriod(1);
        return;
      }
    }

    if (e.key !== "Escape") return;
    if (editorView.isOpen) {
      editorView.close(false);
      return;
    }
    if (habitView.isOpen) {
      habitView.close();
      return;
    }
    if (settingsView.isOpen) {
      settingsView.close();
      return;
    }
    if (todoView.isAnyPopoverOpen) {
      todoView.closePopovers();
      return;
    }
    void api.hideWindow();
  });

  await events.onModeChanged(setMode);
  await events.onPanelShown(() => {
    todoView.render();
    if (!editorView.isOpen && !settingsView.isOpen && !habitView.isOpen) {
      todoView.focusInput();
    }
  });
  await events.onQuickAdd(() => {
    settingsView.close();
    habitView.close();
    editorView.close(false);
    todoView.focusInput();
  });
  await events.onOpenSettings(() => {
    editorView.close(false);
    habitView.close();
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
  await events.onUpdateProgress((p) => {
    updateState.progress = p.percent;
    renderUpdateUi();
  });

  await api.frontendReady();

  void runGithubSync(true);
  window.setInterval(() => void runGithubSync(true), 5 * 60 * 1000);
  window.setTimeout(() => void runCheckUpdate(true), 3000);
  window.setInterval(() => void runCheckUpdate(true), 4 * 60 * 60 * 1000);

  const warnings = await api.takeWarnings();
  if (warnings.length > 0) toast(warnings.join("\n"), 8000);
}

boot().catch((e) => toast(`启动失败：${e}`, 10000));
