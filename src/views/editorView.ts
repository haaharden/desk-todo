// 新建 / 编辑待办面板（与手机端 TodoEditorSheet 1:1 对齐）。
// - 新建待办默认就是定时提醒（无需点开关），提供轻量「不提醒」切换
// - 关闭面板自动保存非空改动；点「取消」或按 Esc 放弃修改
// - 编辑已有待办且未修改提醒字段时，完整保留原提醒（含 lastFiredAt 红标）

import { icons } from "../icons";
import {
  buildReminder,
  defaultReminder,
  displayEpochMs,
  formatIn,
  intervalUnit,
  localHint,
  nextOccurrence,
  quickReminderAfterMinutes,
  quickReminderAt,
  reminderSummary,
  timeZoneOptions,
  tzLabel,
  wallOf,
} from "../reminder";
import type { TodoStore } from "../store";
import type { Reminder, RepeatKind } from "../types";
import { $, toast } from "../ui";

export interface EditorViewOptions {
  getDefaultTimeZone: () => string;
  onOpenChange: (open: boolean) => void;
}

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const WEEKDAY_NAMES = ["日", "一", "二", "三", "四", "五", "六"];

interface InitialSnapshot {
  text: string;
  categoryId: string;
  reminderEnabled: boolean;
  date: string;
  time: string;
  tz: string;
  repeatKind: RepeatKind;
  interval: string;
  weekdaysKey: string;
  strongAlert: boolean;
  pinned: boolean;
  existingReminder: Reminder | null;
}

export class EditorView {
  private readonly root = $("editor");
  private readonly titleEl = $("editor-title");
  private readonly text = $<HTMLInputElement>("e-text");
  private readonly cat = $<HTMLSelectElement>("e-cat");
  private readonly remTitle = $("e-rem-title");
  private readonly remSummary = $("e-rem-summary");
  private readonly remToggle = $<HTMLButtonElement>("e-rem-toggle");
  private readonly remFields = $("e-rem-fields");
  private readonly tz = $<HTMLSelectElement>("e-tz");
  private readonly date = $<HTMLInputElement>("e-date");
  private readonly time = $<HTMLInputElement>("e-time");
  private readonly interval = $<HTMLInputElement>("e-interval");
  private readonly preview = $("e-preview");
  private readonly strongBtn = $<HTMLButtonElement>("e-strong-alert");
  private readonly pinnedBtn = $<HTMLButtonElement>("e-pinned");
  private readonly deleteBtn = $<HTMLButtonElement>("e-delete");
  private readonly endRepeatBtn = $<HTMLButtonElement>("e-end-repeat");
  private readonly saveBtn = $<HTMLButtonElement>("e-save");

  private readonly repeatBtns: HTMLButtonElement[] = [];
  private readonly weekdayBoxes: HTMLInputElement[] = [];

  private todoId: string | null = null;
  private reminderEnabled = true;
  private repeatKind: RepeatKind = "none";
  private strongAlert = false;
  private pinned = false;
  private initial: InitialSnapshot | null = null;

  constructor(
    private readonly store: TodoStore,
    private readonly opts: EditorViewOptions,
  ) {
    this.tz.replaceChildren(...timeZoneOptions().map((z) => option(z.id, z.label)));

    $("e-presets")
      .querySelectorAll<HTMLButtonElement>("button[data-preset]")
      .forEach((btn) => {
        btn.addEventListener("click", () => this.applyPreset(btn.dataset.preset ?? ""));
      });

    $("e-repeat-chips")
      .querySelectorAll<HTMLButtonElement>("button[data-repeat]")
      .forEach((btn) => {
        this.repeatBtns.push(btn);
        btn.addEventListener("click", () => {
          this.repeatKind = (btn.dataset.repeat as RepeatKind) || "none";
          this.refresh();
        });
      });

    const wdBox = $("e-weekdays");
    for (const wd of WEEKDAY_ORDER) {
      const label = document.createElement("label");
      label.className = "weekday";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.value = String(wd);
      cb.addEventListener("change", () => this.refresh());
      label.append(cb, `周${WEEKDAY_NAMES[wd]}`);
      wdBox.append(label);
      this.weekdayBoxes.push(cb);
    }

    this.remToggle.addEventListener("click", () => {
      this.reminderEnabled = !this.reminderEnabled;
      this.refresh();
    });

    this.strongBtn.addEventListener("click", () => {
      this.strongAlert = !this.strongAlert;
      this.refreshOptionChips();
    });
    this.pinnedBtn.addEventListener("click", () => {
      this.pinned = !this.pinned;
      this.refreshOptionChips();
    });

    for (const el of [this.tz, this.date, this.time, this.interval]) {
      el.addEventListener("input", () => this.refresh());
      el.addEventListener("change", () => this.refresh());
    }

    // 点右上角关闭时自动保存有改动的内容；点「取消」或按 Esc 则放弃改动
    $("editor-close").innerHTML = icons.close;
    $("editor-close").addEventListener("click", () => this.close(true));
    $("e-cancel").addEventListener("click", () => this.close(false));
    this.saveBtn.addEventListener("click", () => this.save(false));
    this.deleteBtn.addEventListener("click", () => {
      if (this.todoId && window.confirm("删除这条待办？")) {
        this.store.remove(this.todoId);
        this.close(false);
      }
    });
    this.endRepeatBtn.addEventListener("click", () => {
      if (this.todoId) {
        this.store.finishPermanently(this.todoId);
        this.close(false);
        toast("已结束重复并标记完成", 2200);
      }
    });

    this.root.addEventListener("keydown", (e) => {
      if (e.key === "Escape") this.close(false);
      if (e.key === "Enter" && !(e.target instanceof HTMLSelectElement) && !(e.target instanceof HTMLButtonElement)) {
        this.save(false);
      }
    });
  }

  get isOpen(): boolean {
    return !this.root.classList.contains("hidden");
  }

  openNew(defaultCategoryId: string | null = null): void {
    this.todoId = null;
    this.titleEl.textContent = "新建待办";
    this.saveBtn.textContent = "添加待办";
    this.deleteBtn.classList.add("hidden");
    this.endRepeatBtn.classList.add("hidden");

    this.text.value = "";
    this.populateCategories(defaultCategoryId);

    const r = defaultReminder(this.opts.getDefaultTimeZone());
    this.reminderEnabled = true;
    this.fillReminder(r);
    this.strongAlert = false;
    this.pinned = false;
    this.initial = this.captureSnapshot(null);

    this.refresh();
    this.refreshOptionChips();
    this.root.classList.remove("hidden");
    this.opts.onOpenChange(true);
    this.text.focus();
  }

  open(id: string): void {
    const t = this.store.find(id);
    if (!t) return;
    this.todoId = id;
    this.titleEl.textContent = "编辑待办";
    this.saveBtn.textContent = "保存";
    this.deleteBtn.classList.remove("hidden");
    const isRecurringActive = !t.done && t.reminder !== null && t.reminder.repeat.kind !== "none";
    this.endRepeatBtn.classList.toggle("hidden", !isRecurringActive);

    this.text.value = t.text;
    this.populateCategories(t.categoryId);

    const r = t.reminder ?? defaultReminder(this.opts.getDefaultTimeZone());
    this.reminderEnabled = t.reminder !== null;
    this.fillReminder(r);
    this.strongAlert = !!t.strongAlert;
    this.pinned = !!t.pinned;
    this.initial = this.captureSnapshot(t.reminder);

    this.refresh();
    this.refreshOptionChips();
    this.root.classList.remove("hidden");
    this.opts.onOpenChange(true);
    this.text.focus();
  }

  close(autoSave = false): void {
    if (!this.isOpen) return;
    if (autoSave && this.shouldAutoSave()) {
      this.save(true);
      return;
    }
    this.root.classList.add("hidden");
    this.todoId = null;
    this.initial = null;
    this.opts.onOpenChange(false);
  }

  private currentWeekdaysKey(): string {
    return this.weekdayBoxes
      .filter((cb) => cb.checked)
      .map((cb) => cb.value)
      .sort()
      .join(",");
  }

  private captureSnapshot(existingReminder: Reminder | null): InitialSnapshot {
    return {
      text: this.text.value.trim(),
      categoryId: this.cat.value,
      reminderEnabled: this.reminderEnabled,
      date: this.date.value,
      time: this.time.value,
      tz: this.tz.value,
      repeatKind: this.repeatKind,
      interval: this.interval.value,
      weekdaysKey: this.currentWeekdaysKey(),
      strongAlert: this.strongAlert,
      pinned: this.pinned,
      existingReminder,
    };
  }

  private reminderFieldsChanged(): boolean {
    const init = this.initial;
    if (!init) return true;
    if (this.reminderEnabled !== init.reminderEnabled) return true;
    if (!this.reminderEnabled) return false;
    return (
      this.date.value !== init.date ||
      this.time.value !== init.time ||
      this.tz.value !== init.tz ||
      this.repeatKind !== init.repeatKind ||
      this.interval.value !== init.interval ||
      this.currentWeekdaysKey() !== init.weekdaysKey
    );
  }

  private shouldAutoSave(): boolean {
    const cleanText = this.text.value.trim();
    if (!cleanText) return false;
    if (this.reminderEnabled && (!this.date.value || !this.time.value)) return false;
    if (this.todoId === null) return true;
    const init = this.initial;
    if (!init) return true;
    return (
      cleanText !== init.text ||
      this.cat.value !== init.categoryId ||
      this.reminderFieldsChanged() ||
      this.strongAlert !== init.strongAlert ||
      this.pinned !== init.pinned
    );
  }

  private populateCategories(selectedId: string | null): void {
    this.cat.replaceChildren(
      option("", "收集箱"),
      ...this.store.categories.map((c) => option(c.id, c.name)),
    );
    this.cat.value = selectedId ?? "";
  }

  private fillReminder(r: Reminder): void {
    this.ensureTzOption(r.timeZone);
    this.tz.value = r.timeZone;
    const w = wallOf(displayEpochMs(r), r.timeZone);
    const pad2 = (n: number) => String(n).padStart(2, "0");
    this.date.value = `${w.y}-${pad2(w.m)}-${pad2(w.d)}`;
    this.time.value = `${pad2(w.hh)}:${pad2(w.mm)}`;
    this.repeatKind = r.repeat.kind;
    this.interval.value = String(r.repeat.interval || 1);
    for (const cb of this.weekdayBoxes) {
      cb.checked = r.repeat.weekdays.includes(Number(cb.value));
    }
  }

  private applyPreset(preset: string): void {
    const tz = this.tz.value || this.opts.getDefaultTimeZone();
    let r: Reminder;
    switch (preset) {
      case "10m":
        r = quickReminderAfterMinutes(10, tz);
        break;
      case "30m":
        r = defaultReminder(tz);
        break;
      case "1h":
        r = quickReminderAfterMinutes(60, tz);
        break;
      case "tonight":
        r = quickReminderAt(20, 0, tz, false);
        break;
      case "tomorrow":
        r = quickReminderAt(9, 0, tz, true);
        break;
      default:
        return;
    }
    this.reminderEnabled = true;
    this.date.value = r.date;
    this.time.value = r.time;
    this.refresh();
  }

  private save(isAutoSave: boolean): void {
    const cleanText = this.text.value.trim();
    if (!cleanText) {
      this.text.focus();
      return;
    }
    if (this.reminderEnabled && (!this.date.value || !this.time.value)) {
      this.preview.textContent = "请填写提醒的日期和时间";
      this.preview.classList.add("warn");
      return;
    }

    const catId = this.cat.value || null;
    const preserveExisting =
      this.todoId !== null && this.initial?.existingReminder != null && !this.reminderFieldsChanged();
    const rem = this.reminderEnabled
      ? preserveExisting
        ? this.initial!.existingReminder
        : this.readReminder()
      : null;

    if (this.todoId === null) {
      this.store.add(cleanText, catId, rem, this.strongAlert, this.pinned);
    } else {
      this.store.updateTodo(
        this.todoId,
        {
          text: cleanText,
          categoryId: catId,
          reminder: rem,
          strongAlert: this.strongAlert,
          pinned: this.pinned,
        },
        preserveExisting,
      );
    }
    this.root.classList.add("hidden");
    this.todoId = null;
    this.initial = null;
    this.opts.onOpenChange(false);
    if (isAutoSave) toast("已自动保存", 1800);
  }

  private readReminder(): Reminder {
    return buildReminder(this.date.value, this.time.value, this.tz.value, {
      kind: this.repeatKind,
      interval: Math.min(99, Math.max(1, Math.floor(Number(this.interval.value) || 1))),
      weekdays:
        this.repeatKind === "weekly" ? this.weekdayBoxes.filter((cb) => cb.checked).map((cb) => Number(cb.value)) : [],
    });
  }

  private refreshOptionChips(): void {
    this.strongBtn.classList.toggle("active", this.strongAlert);
    this.pinnedBtn.classList.toggle("active", this.pinned);
  }

  private refresh(): void {
    const on = this.reminderEnabled;
    this.remFields.classList.toggle("hidden", !on);
    this.remTitle.textContent = on ? "定时提醒" : "未设定时提醒";
    this.remToggle.textContent = on ? "不提醒" : "+ 设定时";
    this.remToggle.classList.toggle("accent", !on);

    if (!on) {
      this.remSummary.textContent = "";
      return;
    }

    for (const btn of this.repeatBtns) {
      btn.classList.toggle("active", btn.dataset.repeat === this.repeatKind);
    }
    $("e-interval-row").classList.toggle("hidden", this.repeatKind === "none");
    $("e-weekdays-row").classList.toggle("hidden", this.repeatKind !== "weekly");
    $("e-interval-unit").textContent = intervalUnit(this.repeatKind);

    this.preview.classList.remove("warn");
    if (!this.date.value || !this.time.value) {
      this.remSummary.textContent = "";
      this.preview.textContent = "请填写日期和时间";
      return;
    }

    const rem = this.readReminder();
    this.remSummary.textContent = reminderSummary(rem);
    const next = nextOccurrence(rem, Date.now());
    if (next === null) {
      this.preview.textContent = "该时间已过去，保存后将以已过期红标状态留存待办。";
      this.preview.classList.add("warn");
      return;
    }
    const local = localHint(next, rem.timeZone);
    this.preview.textContent = `下次提醒：${tzLabel(rem.timeZone)} ${formatIn(next, rem.timeZone)}${local ? `（${local}）` : ""}`;
  }

  private ensureTzOption(tz: string): void {
    if (![...this.tz.options].some((o) => o.value === tz)) this.tz.append(option(tz, tz));
  }
}

function option(value: string, text: string): HTMLOptionElement {
  const o = document.createElement("option");
  o.value = value;
  o.textContent = text;
  return o;
}
