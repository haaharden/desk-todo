// 设置面板视图：外观、呼出快捷键、提醒时区、GitHub 同步、应用热更新、开机静默自启、数据文件夹。

import { api } from "../api";
import { comboFromEvent, formatHotkey } from "../hotkey";
import { icons } from "../icons";
import { timeZoneOptions } from "../reminder";
import type { AppInfo, ReleaseUpdateInfo, Settings, Theme } from "../types";
import { $ } from "../ui";

export interface UpdateUiState {
  checking: boolean;
  installing: boolean;
  progress: number;
  release: ReleaseUpdateInfo | null;
  error: string | null;
}

export interface SettingsViewOptions {
  getSettings: () => Settings;
  onPreview: (s: Settings) => void;
  onChange: (s: Settings) => void;
  onOpenChange: (open: boolean) => void;
  onGithubConnect: (repo: string, token: string) => Promise<void>;
  onGithubSync: () => Promise<void>;
  onGithubDisconnect: () => Promise<void>;
  onCheckUpdate: (repo?: string) => Promise<void>;
  onInstallUpdate: () => Promise<void>;
}

type HotkeyField = "hotkeyToggle" | "hotkeyQuickAdd";

export class SettingsView {
  private readonly root = $("settings");
  private readonly memoEnabled = $<HTMLInputElement>("s-memo-enabled");
  private readonly memoRulesBox = $("s-memo-rules");
  private readonly memoThreshold = $<HTMLInputElement>("s-memo-threshold");
  private readonly memoDaysBtns: HTMLButtonElement[] = [];
  private readonly fontSize = $<HTMLInputElement>("s-font-size");
  private readonly themeBtns: HTMLButtonElement[] = [];
  private readonly autostart = $<HTMLInputElement>("s-autostart");
  private readonly tz = $<HTMLSelectElement>("s-tz");
  private readonly ghRepo = $<HTMLInputElement>("s-gh-repo");
  private readonly ghToken = $<HTMLInputElement>("s-gh-token");
  private readonly updRepo = $<HTMLInputElement>("s-upd-repo");
  private readonly updStatus = $("s-upd-status");
  private readonly updDetail = $("s-upd-detail");
  private readonly updCheckBtn = $<HTMLButtonElement>("s-upd-check");
  private readonly updBox = $("s-upd-box");
  private readonly updNotes = $("s-upd-notes");
  private readonly updProgWrap = $("s-upd-prog-wrap");
  private readonly updProgBar = $("s-upd-prog-bar");
  private readonly updProgText = $("s-upd-prog-text");
  private readonly updInstallBtn = $<HTMLButtonElement>("s-upd-install");
  private readonly updOpenBtn = $<HTMLButtonElement>("s-upd-open");

  private currentTheme: Theme = "dark";
  private currentMemoMaxDays = 7;
  private currentReleaseUrl = "";
  private saveTimer: number | undefined;

  constructor(
    private readonly info: AppInfo,
    private readonly opts: SettingsViewOptions,
  ) {
    $("settings-close").innerHTML = icons.arrowLeft;
    $("settings-close").addEventListener("click", () => this.close());
    $("s-data-dir").textContent = info.dataDir;
    $("s-data-dir").title = info.dataDir;
    $("s-version").textContent = `DeskTodo v${info.version}`;
    $("s-open-dir").addEventListener("click", () => void api.openDataDir());
    $("s-quit").addEventListener("click", () => void api.quitApp());
    $("s-test-notify").addEventListener("click", () => void api.testNotification());
    $("s-gh-connect").addEventListener(
      "click",
      () => void this.opts.onGithubConnect(this.ghRepo.value.trim(), this.ghToken.value.trim()),
    );
    $("s-gh-sync").addEventListener("click", () => void this.opts.onGithubSync());
    $("s-gh-disconnect").addEventListener("click", () => void this.opts.onGithubDisconnect());

    // 应用热更新
    this.updCheckBtn.addEventListener("click", () => {
      const repo = this.updRepo.value.trim();
      if (repo && repo !== (this.opts.getSettings().githubUpdateRepo ?? "")) {
        this.opts.onChange({ ...this.read(), githubUpdateRepo: repo });
      }
      void this.opts.onCheckUpdate(repo || undefined);
    });
    this.updRepo.addEventListener("change", () => {
      this.opts.onChange(this.read());
    });
    this.updInstallBtn.addEventListener("click", () => void this.opts.onInstallUpdate());
    this.updOpenBtn.addEventListener("click", () => {
      if (this.currentReleaseUrl) void api.openExternalUrl(this.currentReleaseUrl);
    });

    this.tz.replaceChildren(...timeZoneOptions().map((z) => new Option(z.label, z.id)));

    // 主题分段开关
    $("s-theme-seg")
      .querySelectorAll<HTMLButtonElement>("button[data-theme]")
      .forEach((btn) => {
        this.themeBtns.push(btn);
        btn.addEventListener("click", () => {
          this.currentTheme = (btn.dataset.theme as Theme) || "dark";
          this.syncThemeButtons();
          this.opts.onChange(this.read());
        });
      });

    // 碎碎念与收纳设置
    this.memoEnabled.addEventListener("change", () => {
      this.memoRulesBox.classList.toggle("is-disabled", !this.memoEnabled.checked);
      this.opts.onChange(this.read());
    });
    this.memoThreshold.addEventListener("input", () => {
      $("v-memo-threshold").textContent = `${this.memoThreshold.value} 条`;
      window.clearTimeout(this.saveTimer);
      this.saveTimer = window.setTimeout(() => this.opts.onChange(this.read()), 250);
    });
    $("s-memo-days-seg")
      .querySelectorAll<HTMLButtonElement>("button[data-mdays]")
      .forEach((btn) => {
        this.memoDaysBtns.push(btn);
        btn.addEventListener("click", () => {
          this.currentMemoMaxDays = Number(btn.dataset.mdays ?? 7);
          this.syncMemoDaysButtons();
          this.opts.onChange(this.read());
        });
      });

    // 字体大小滑块：实时预览 + 延迟保存
    this.fontSize.addEventListener("input", () => {
      const s = this.read();
      this.updateLabels(s);
      this.opts.onPreview(s);
      window.clearTimeout(this.saveTimer);
      this.saveTimer = window.setTimeout(() => this.opts.onChange(this.read()), 300);
    });

    for (const el of [this.tz, this.autostart]) {
      el.addEventListener("change", () => this.opts.onChange(this.read()));
    }

    this.bindHotkey("s-hotkey-toggle", "hotkeyToggle");
    this.bindHotkey("s-hotkey-quick", "hotkeyQuickAdd");

    this.root.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        this.close();
      }
    });
  }

  get isOpen(): boolean {
    return !this.root.classList.contains("hidden");
  }

  open(): void {
    this.fill(this.opts.getSettings());
    this.root.classList.remove("hidden");
    this.opts.onOpenChange(true);
  }

  close(): void {
    if (!this.isOpen) return;
    this.root.classList.add("hidden");
    this.opts.onOpenChange(false);
  }

  fill(s: Settings): void {
    const mEnabled = s.memoTidyEnabled ?? true;
    const mThreshold = s.memoTidyThreshold ?? 20;
    const mMaxDays = s.memoTidyMaxDays ?? 7;
    this.memoEnabled.checked = mEnabled;
    this.memoRulesBox.classList.toggle("is-disabled", !mEnabled);
    this.memoThreshold.value = String(mThreshold);
    $("v-memo-threshold").textContent = `${mThreshold} 条`;
    this.currentMemoMaxDays = mMaxDays;
    this.syncMemoDaysButtons();

    this.fontSize.value = String(s.fontSize);
    this.currentTheme = s.theme;
    this.syncThemeButtons();
    if (![...this.tz.options].some((o) => o.value === s.reminderTimeZone)) {
      this.tz.append(new Option(s.reminderTimeZone, s.reminderTimeZone));
    }
    this.tz.value = s.reminderTimeZone;
    this.autostart.checked = s.autostart;
    this.ghRepo.value = s.githubSyncRepo ?? "";
    this.ghToken.value = "";
    this.ghToken.placeholder = s.githubSyncEnabled && s.githubSyncToken
      ? "已保存（留空沿用当前 Token）"
      : "github_pat_... 或 ghp_...";
    this.updRepo.value = s.githubUpdateRepo ?? "haaharden/desk-todo";

    const statusEl = $("s-gh-status");
    statusEl.textContent = s.githubSyncEnabled ? (s.githubSyncRepo || "已连接") : "未连接";
    statusEl.classList.toggle("is-connected", !!s.githubSyncEnabled);

    $<HTMLButtonElement>("s-gh-sync").disabled = !s.githubSyncEnabled;
    $<HTMLButtonElement>("s-gh-disconnect").disabled = !s.githubSyncEnabled;
    $<HTMLInputElement>("s-hotkey-toggle").value = formatHotkey(s.hotkeyToggle);
    $<HTMLInputElement>("s-hotkey-quick").value = formatHotkey(s.hotkeyQuickAdd);
    this.updateLabels(s);
  }

  /** 刷新热更新卡片状态（与首页更新按钮共用状态源） */
  setUpdateState(st: UpdateUiState): void {
    this.updCheckBtn.disabled = st.checking || st.installing;
    this.updCheckBtn.textContent = st.checking ? "检查中…" : "检查更新";

    const rel = st.release;
    this.currentReleaseUrl = rel?.htmlUrl ?? "";

    if (st.installing) {
      this.updStatus.textContent = rel ? `正在更新 ${rel.tagName}` : "正在更新";
      this.updStatus.classList.add("is-connected");
      this.updDetail.textContent = `本地版本 v${this.info.version}，下载完成后自动替换并重启`;
    } else if (rel?.isNewer) {
      this.updStatus.textContent = `发现新版 ${rel.tagName}`;
      this.updStatus.classList.add("is-connected");
      this.updDetail.textContent = rel.exeDownloadUrl
        ? `当前 v${this.info.version}，可一键热替换升级`
        : `当前 v${this.info.version}，安装包仍在上传中`;
    } else if (st.error) {
      this.updStatus.textContent = `v${this.info.version}`;
      this.updStatus.classList.remove("is-connected");
      this.updDetail.textContent = st.error;
    } else if (rel) {
      this.updStatus.textContent = `已是最新 v${this.info.version}`;
      this.updStatus.classList.remove("is-connected");
      this.updDetail.textContent = `远端最新版本 ${rel.tagName}`;
    } else {
      this.updStatus.textContent = `v${this.info.version}`;
      this.updStatus.classList.remove("is-connected");
      this.updDetail.textContent = "启动自动检测，也可随时手动检查";
    }

    const showBox = !!rel && rel.isNewer;
    this.updBox.classList.toggle("hidden", !showBox);
    if (!showBox || !rel) return;

    const notes = rel.releaseNotes.trim();
    this.updNotes.classList.toggle("hidden", !notes);
    this.updNotes.textContent = notes.slice(0, 260);

    this.updProgWrap.classList.toggle("hidden", !st.installing);
    if (st.installing) {
      this.updProgBar.style.width = `${st.progress}%`;
      this.updProgText.textContent = st.progress >= 100 ? "校验完成，正在重启替换…" : `正在下载安装包 ${st.progress}%`;
    }

    const sizeMb = rel.exeSizeBytes > 0 ? ` (${(rel.exeSizeBytes / (1024 * 1024)).toFixed(1)} MB)` : "";
    this.updInstallBtn.disabled = st.installing || st.checking;
    this.updInstallBtn.textContent = st.installing
      ? `下载中 ${st.progress}%`
      : rel.exeDownloadUrl
        ? `立即更新到 ${rel.tagName}${sizeMb}`
        : "刷新安装包";

    this.updOpenBtn.classList.toggle("hidden", !rel.htmlUrl);
  }

  private syncThemeButtons(): void {
    for (const btn of this.themeBtns) {
      btn.classList.toggle("active", btn.dataset.theme === this.currentTheme);
    }
  }

  private syncMemoDaysButtons(): void {
    for (const btn of this.memoDaysBtns) {
      btn.classList.toggle("active", Number(btn.dataset.mdays ?? -1) === this.currentMemoMaxDays);
    }
  }

  private read(): Settings {
    return {
      ...this.opts.getSettings(),
      fontSize: Number(this.fontSize.value),
      theme: this.currentTheme,
      reminderTimeZone: this.tz.value,
      autostart: this.autostart.checked,
      githubUpdateRepo: this.updRepo.value.trim(),
      memoTidyEnabled: this.memoEnabled.checked,
      memoTidyThreshold: Number(this.memoThreshold.value),
      memoTidyMaxDays: this.currentMemoMaxDays,
    };
  }

  private updateLabels(s: Settings): void {
    $("v-font-size").textContent = `${s.fontSize}px`;
  }

  private bindHotkey(inputId: string, field: HotkeyField): void {
    const input = $<HTMLInputElement>(inputId);
    const clear = $<HTMLButtonElement>(`${inputId}-clear`);
    clear.innerHTML = icons.close;

    const show = () => (input.value = formatHotkey(this.opts.getSettings()[field]));
    const save = (combo: string) => this.opts.onChange({ ...this.read(), [field]: combo });

    input.addEventListener("focus", () => {
      input.classList.add("capturing");
      input.value = "请按下组合键…";
    });
    input.addEventListener("blur", () => {
      input.classList.remove("capturing");
      show();
    });
    input.addEventListener("keydown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        input.blur();
        return;
      }
      const combo = comboFromEvent(e);
      if (combo) {
        save(combo);
        input.blur();
      }
    });
    clear.addEventListener("click", () => {
      save("");
      show();
    });
  }
}
