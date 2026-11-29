// 新建 / 编辑待办面板：集成规划周期选择、两层子任务拆解与精密月历/时钟提醒拨盘。

import { DateTimePicker } from "../components/dateTimePicker";
import { icons } from "../icons";
import {
  formatDayHeader,
  formatMonthHeader,
  formatWeekHeader,
  monthKeyOfDay,
  planBadgeLabel,
  shiftDayKey,
  shiftMonthKey,
  shiftWeekKey,
  todayDayKey,
  weekKeyOfDay,
} from "../planner";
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
import type { PlanScope, Reminder, RepeatKind } from "../types";
import { $, toast } from "../ui";

export interface EditorViewOptions {
  getDefaultTimeZone: () => string;
  onOpenChange: (open: boolean) => void;
  confirmAction: (message: string) => Promise<boolean>;
}

export interface OpenNewOptions {
  defaultCategoryId?: string | null;
  draftText?: string;
  planScope?: PlanScope;
  planTarget?: string | null;
  defaultReminderOn?: boolean;
}

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const WEEKDAY_NAMES = ["日", "一", "二", "三", "四", "五", "六"];

interface InitialSnapshot {
  text: string;
  categoryId: string;
  planScope: PlanScope;
  planTarget: string | null;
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
  private readonly catPillsEl = $("e-cat-pills");
  private readonly planTargetRow = $("e-plan-target-row");
  private readonly planTargetLabel = $("e-plan-target-label");
  private readonly planQuickA = $<HTMLButtonElement>("e-plan-quick-a");
  private readonly planQuickB = $<HTMLButtonElement>("e-plan-quick-b");
  private readonly subtasksCard = $("e-subtasks-card");
  private readonly subtasksProgress = $("e-subtasks-progress");
  private readonly subtasksList = $("e-subtasks-list");
  private readonly subtaskInput = $<HTMLInputElement>("e-subtask-input");
  private readonly remSummary = $("e-rem-summary");
  private readonly remSwitch = $<HTMLInputElement>("e-rem-switch");
  private readonly remFields = $("e-rem-fields");
  private readonly tz = $<HTMLSelectElement>("e-tz");
  private readonly interval = $<HTMLInputElement>("e-interval");
  private readonly preview = $("e-preview");
  private readonly strongBtn = $<HTMLButtonElement>("e-strong-alert");
  private readonly pinnedBtn = $<HTMLButtonElement>("e-pinned");
  private readonly deleteBtn = $<HTMLButtonElement>("e-delete");
  private readonly endRepeatBtn = $<HTMLButtonElement>("e-end-repeat");
  private readonly saveBtn = $<HTMLButtonElement>("e-save");

  private readonly picker: DateTimePicker;
  private readonly planBtns: HTMLButtonElement[] = [];
  private readonly repeatBtns: HTMLButtonElement[] = [];
  private readonly weekdayBtns = new Map<number, HTMLButtonElement>();

  private todoId: string | null = null;
  private selectedCategoryId = "";
  private planScope: PlanScope = "day";
  private planTarget: string | null = null;
  private reminderEnabled = false;
  private repeatKind: RepeatKind = "none";
  private selectedWeekdays = new Set<number>();
  private strongAlert = false;
  private pinned = false;
  private initial: InitialSnapshot | null = null;

  constructor(
    private readonly store: TodoStore,
    private readonly opts: EditorViewOptions,
  ) {
    this.tz.replaceChildren(...timeZoneOptions().map((z) => option(z.id, z.label)));

    this.picker = new DateTimePicker($("e-dt-picker"), {
      getTimeZone: () => this.tz.value || this.opts.getDefaultTimeZone(),
      onChange: () => this.refresh(),
    });

    // 规划周期切换
    $("e-plan-scope")
      .querySelectorAll<HTMLButtonElement>("button[data-plan]")
      .forEach((btn) => {
        this.planBtns.push(btn);
        btn.addEventListener("click", () => {
          const next = (btn.dataset.plan as PlanScope) || "backlog";
          this.setPlanScope(next);
        });
      });

    $("e-plan-prev").innerHTML = icons.chevronLeft;
    $("e-plan-next").innerHTML = icons.chevronRight;
    $("e-plan-prev").addEventListener("click", () => this.shiftPlanTarget(-1));
    $("e-plan-next").addEventListener("click", () => this.shiftPlanTarget(1));
    this.planQuickA.addEventListener("click", () => this.applyPlanQuick(0));
    this.planQuickB.addEventListener("click", () => this.applyPlanQuick(1));

    // 子任务快速添加
    $("e-subtask-add-btn").addEventListener("click", () => this.addInlineSubtask());
    this.subtaskInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        this.addInlineSubtask();
      }
    });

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
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "wd-pill";
      btn.textContent = WEEKDAY_NAMES[wd];
      btn.title = `周${WEEKDAY_NAMES[wd]}`;
      btn.addEventListener("click", () => {
        if (this.selectedWeekdays.has(wd)) this.selectedWeekdays.delete(wd);
        else this.selectedWeekdays.add(wd);
        this.refresh();
      });
      wdBox.append(btn);
      this.weekdayBtns.set(wd, btn);
    }

    this.remSwitch.addEventListener("change", () => {
      this.reminderEnabled = this.remSwitch.checked;
      if (this.reminderEnabled && this.planScope === "backlog") {
        this.planScope = "day";
        this.planTarget = this.picker.date || todayDayKey();
      }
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

    this.tz.addEventListener("change", () => {
      this.picker.refreshToday();
      this.refresh();
    });
    this.interval.addEventListener("input", () => this.refresh());
    this.interval.addEventListener("change", () => this.refresh());

    $("editor-close").innerHTML = icons.arrowLeft;
    $("editor-close").addEventListener("click", () => this.close(true));
    $("e-cancel").addEventListener("click", () => this.close(false));
    this.saveBtn.addEventListener("click", () => this.save(false));
    this.deleteBtn.addEventListener("click", () => {
      const id = this.todoId;
      if (!id) return;
      void this.opts.confirmAction("删除这条待办？").then((ok) => {
        if (ok) {
          this.store.remove(id);
          this.close(false);
        }
      });
    });
    this.endRepeatBtn.addEventListener("click", () => {
      if (this.todoId) {
        this.store.finishPermanently(this.todoId);
        this.close(false);
        toast("已结束重复并标记完成", 2200);
      }
    });

    this.root.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        this.close(false);
      }
      if (
        e.key === "Enter" &&
        e.target !== this.subtaskInput &&
        !(e.target instanceof HTMLSelectElement) &&
        !(e.target instanceof HTMLButtonElement)
      ) {
        this.save(false);
      }
    });

    this.store.subscribe(() => {
      if (this.isOpen && this.todoId) this.renderSubtasks();
    });
  }

  get isOpen(): boolean {
    return !this.root.classList.contains("hidden");
  }

  openNew(opts: OpenNewOptions = {}): void {
    const today = todayDayKey();
    this.todoId = null;
    this.titleEl.textContent = "新建待办";
    this.saveBtn.textContent = "添加待办";
    this.deleteBtn.classList.add("hidden");
    this.endRepeatBtn.classList.add("hidden");
    this.subtasksCard.classList.add("hidden");

    this.text.value = opts.draftText ?? "";
    this.selectedCategoryId = opts.defaultCategoryId ?? "";
    this.renderCategoryPills();

    this.planScope = opts.planScope ?? "day";
    this.planTarget =
      opts.planTarget !== undefined
        ? opts.planTarget
        : this.planScope === "backlog"
          ? null
          : this.planScope === "day"
            ? today
            : this.planScope === "week"
              ? weekKeyOfDay(today)
              : monthKeyOfDay(today);

    const r = defaultReminder(this.opts.getDefaultTimeZone());
    this.reminderEnabled = !!opts.defaultReminderOn;
    this.remSwitch.checked = this.reminderEnabled;
    this.fillReminder(r);
    this.strongAlert = false;
    this.pinned = false;
    this.initial = this.captureSnapshot(null);

    this.refresh();
    this.refreshOptionChips();
    this.root.classList.remove("hidden");
    this.opts.onOpenChange(true);
    this.text.focus();
    if (opts.draftText) this.text.setSelectionRange(opts.draftText.length, opts.draftText.length);
  }

  open(id: string): void {
    const t = this.store.find(id);
    if (!t) return;
    const today = todayDayKey();
    this.todoId = id;
    this.titleEl.textContent = t.parentId ? "编辑子任务" : "编辑待办";
    this.saveBtn.textContent = "保存";
    this.deleteBtn.classList.remove("hidden");
    const isRecurringActive = !t.done && t.reminder !== null && t.reminder.repeat.kind !== "none";
    this.endRepeatBtn.classList.toggle("hidden", !isRecurringActive);

    this.text.value = t.text;
    this.selectedCategoryId = t.categoryId ?? "";
    this.renderCategoryPills();

    this.planScope = t.planScope ?? (t.reminder ? "day" : "day");
    this.planTarget =
      t.planTarget ??
      (this.planScope === "backlog"
        ? null
        : this.planScope === "day"
          ? today
          : this.planScope === "week"
            ? weekKeyOfDay(today)
            : monthKeyOfDay(today));

    const r = t.reminder ?? defaultReminder(this.opts.getDefaultTimeZone());
    this.reminderEnabled = t.reminder !== null;
    this.remSwitch.checked = this.reminderEnabled;
    this.fillReminder(r);
    this.strongAlert = !!t.strongAlert;
    this.pinned = !!t.pinned;
    this.initial = this.captureSnapshot(t.reminder);

    this.subtasksCard.classList.toggle("hidden", !!t.parentId);
    this.subtaskInput.value = "";
    this.renderSubtasks();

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

  private setPlanScope(scope: PlanScope): void {
    const today = todayDayKey();
    this.planScope = scope;
    if (scope === "backlog") {
      this.planTarget = null;
    } else if (scope === "day") {
      this.planTarget = today;
    } else if (scope === "week") {
      this.planTarget = weekKeyOfDay(today);
    } else {
      this.planTarget = monthKeyOfDay(today);
    }
    this.refresh();
  }

  private shiftPlanTarget(delta: number): void {
    const today = todayDayKey();
    if (this.planScope === "day") {
      this.planTarget = shiftDayKey(this.planTarget || today, delta);
    } else if (this.planScope === "week") {
      this.planTarget = shiftWeekKey(this.planTarget || weekKeyOfDay(today), delta);
    } else if (this.planScope === "month") {
      this.planTarget = shiftMonthKey(this.planTarget || monthKeyOfDay(today), delta);
    }
    this.refresh();
  }

  private applyPlanQuick(offset: number): void {
    const today = todayDayKey();
    if (this.planScope === "day") {
      this.planTarget = shiftDayKey(today, offset);
    } else if (this.planScope === "week") {
      this.planTarget = shiftWeekKey(weekKeyOfDay(today), offset);
    } else if (this.planScope === "month") {
      this.planTarget = shiftMonthKey(monthKeyOfDay(today), offset);
    }
    this.refresh();
  }

  private addInlineSubtask(): void {
    if (!this.todoId) return;
    const text = this.subtaskInput.value.trim();
    if (!text) return;
    this.store.addSubtask(this.todoId, text);
    this.subtaskInput.value = "";
    this.renderSubtasks();
    this.subtaskInput.focus();
  }

  private renderSubtasks(): void {
    if (!this.todoId) return;
    const today = todayDayKey();
    const subs = this.store.subtasksOf(this.todoId);
    const doneCnt = subs.filter((s) => s.done).length;
    this.subtasksProgress.textContent = subs.length > 0 ? `${doneCnt}/${subs.length}` : "未拆解";

    this.subtasksList.replaceChildren(
      ...subs.map((sub) => {
        const li = document.createElement("li");
        li.className = "subtask-ed-item";
        if (sub.done) li.classList.add("is-done");

        const chk = document.createElement("button");
        chk.type = "button";
        chk.className = "check tiny";
        chk.innerHTML = icons.check;
        chk.addEventListener("click", () => {
          this.store.toggle(sub.id);
          this.renderSubtasks();
        });

        const label = document.createElement("span");
        label.className = "subtask-ed-text";
        label.textContent = sub.text;

        const badge = planBadgeLabel(sub, today);
        const right = document.createElement("span");
        right.className = "subtask-ed-right";

        if (badge) {
          const b = document.createElement("span");
          b.className = "plan-tag small";
          b.textContent = badge;
          right.append(b);
        }

        const toToday = document.createElement("button");
        toToday.type = "button";
        toToday.className = "mini-pill";
        const isToday = sub.planScope === "day" && sub.planTarget === today;
        toToday.textContent = isToday ? "本周" : "→今日";
        toToday.title = isToday ? "移到本周" : "推到今日执行";
        toToday.addEventListener("click", () => {
          if (isToday) {
            this.store.setPlan(sub.id, "week", weekKeyOfDay(today));
          } else {
            this.store.setPlan(sub.id, "day", today);
          }
          this.renderSubtasks();
        });

        const del = document.createElement("button");
        del.type = "button";
        del.className = "icon-btn tiny";
        del.innerHTML = icons.close;
        del.title = "删除子任务";
        del.addEventListener("click", () => {
          this.store.remove(sub.id);
          this.renderSubtasks();
        });

        right.append(toToday, del);
        li.append(chk, label, right);
        return li;
      }),
    );
  }

  private renderCategoryPills(): void {
    const items: Array<{ id: string; name: string }> = [
      { id: "", name: "收集箱" },
      ...this.store.categories.map((c) => ({ id: c.id, name: c.name })),
    ];
    this.catPillsEl.replaceChildren(
      ...items.map((item) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "cat-choice";
        btn.classList.toggle("active", this.selectedCategoryId === item.id);
        btn.textContent = item.name;
        btn.addEventListener("click", () => {
          this.selectedCategoryId = item.id;
          this.renderCategoryPills();
        });
        return btn;
      }),
    );
  }

  private currentWeekdaysKey(): string {
    return [...this.selectedWeekdays].sort((a, b) => a - b).join(",");
  }

  private captureSnapshot(existingReminder: Reminder | null): InitialSnapshot {
    return {
      text: this.text.value.trim(),
      categoryId: this.selectedCategoryId,
      planScope: this.planScope,
      planTarget: this.planTarget,
      reminderEnabled: this.reminderEnabled,
      date: this.picker.date,
      time: this.picker.time,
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
      this.picker.date !== init.date ||
      this.picker.time !== init.time ||
      this.tz.value !== init.tz ||
      this.repeatKind !== init.repeatKind ||
      this.interval.value !== init.interval ||
      this.currentWeekdaysKey() !== init.weekdaysKey
    );
  }

  private shouldAutoSave(): boolean {
    const cleanText = this.text.value.trim();
    if (!cleanText) return false;
    if (this.todoId === null) return true;
    const init = this.initial;
    if (!init) return true;
    return (
      cleanText !== init.text ||
      this.selectedCategoryId !== init.categoryId ||
      this.planScope !== init.planScope ||
      this.planTarget !== init.planTarget ||
      this.reminderFieldsChanged() ||
      this.strongAlert !== init.strongAlert ||
      this.pinned !== init.pinned
    );
  }

  private fillReminder(r: Reminder): void {
    this.ensureTzOption(r.timeZone);
    this.tz.value = r.timeZone;
    const w = wallOf(displayEpochMs(r), r.timeZone);
    const pad2 = (n: number) => String(n).padStart(2, "0");
    this.picker.setValue(`${w.y}-${pad2(w.m)}-${pad2(w.d)}`, `${pad2(w.hh)}:${pad2(w.mm)}`);
    this.repeatKind = r.repeat.kind;
    this.interval.value = String(r.repeat.interval || 1);
    this.selectedWeekdays = new Set(r.repeat.weekdays);
  }

  private applyPreset(preset: string): void {
    const tz = this.tz.value || this.opts.getDefaultTimeZone();
    let r: Reminder;
    switch (preset) {
      case "15m":
        r = quickReminderAfterMinutes(15, tz);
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
    this.remSwitch.checked = true;
    this.picker.setValue(r.date, r.time);
    if (this.planScope === "backlog") {
      this.planScope = "day";
      this.planTarget = r.date;
    }
    this.refresh();
  }

  private save(isAutoSave: boolean): void {
    const cleanText = this.text.value.trim();
    if (!cleanText) {
      this.text.focus();
      return;
    }

    const catId = this.selectedCategoryId || null;
    const preserveExisting =
      this.todoId !== null && this.initial?.existingReminder != null && !this.reminderFieldsChanged();
    const rem = this.reminderEnabled
      ? preserveExisting
        ? this.initial!.existingReminder
        : this.readReminder()
      : null;

    if (this.todoId === null) {
      this.store.add(
        cleanText,
        catId,
        rem,
        this.strongAlert,
        this.pinned,
        this.planScope,
        this.planTarget,
        null,
      );
    } else {
      this.store.updateTodo(
        this.todoId,
        {
          text: cleanText,
          categoryId: catId,
          reminder: rem,
          strongAlert: this.strongAlert,
          pinned: this.pinned,
          planScope: this.planScope,
          planTarget: this.planTarget,
        },
        preserveExisting,
      );
    }
    this.root.classList.add("hidden");
    this.todoId = null;
    this.initial = null;
    this.opts.onOpenChange(false);
    if (isAutoSave) toast("已保存", 1600);
  }

  private readReminder(): Reminder {
    return buildReminder(this.picker.date, this.picker.time, this.tz.value, {
      kind: this.repeatKind,
      interval: Math.min(99, Math.max(1, Math.floor(Number(this.interval.value) || 1))),
      weekdays: this.repeatKind === "weekly" ? [...this.selectedWeekdays] : [],
    });
  }

  private refreshOptionChips(): void {
    this.strongBtn.classList.toggle("active", this.strongAlert);
    this.pinnedBtn.classList.toggle("active", this.pinned);
  }

  private refresh(): void {
    const today = todayDayKey();
    for (const btn of this.planBtns) {
      btn.classList.toggle("active", btn.dataset.plan === this.planScope);
    }
    this.planTargetRow.classList.toggle("hidden", this.planScope === "backlog");
    if (this.planScope === "day") {
      const target = this.planTarget || today;
      const h = formatDayHeader(target, today);
      this.planTargetLabel.textContent = `${h.title} · ${h.subtitle}`;
      this.planQuickA.textContent = "今天";
      this.planQuickB.textContent = "明天";
    } else if (this.planScope === "week") {
      const target = this.planTarget || weekKeyOfDay(today);
      const h = formatWeekHeader(target, today);
      this.planTargetLabel.textContent = `${h.title} · ${h.subtitle}`;
      this.planQuickA.textContent = "本周";
      this.planQuickB.textContent = "下周";
    } else if (this.planScope === "month") {
      const target = this.planTarget || monthKeyOfDay(today);
      const h = formatMonthHeader(target, today);
      this.planTargetLabel.textContent = `${h.title} · ${h.subtitle}`;
      this.planQuickA.textContent = "本月";
      this.planQuickB.textContent = "下月";
    }

    const on = this.reminderEnabled;
    this.remFields.classList.toggle("hidden", !on);

    if (!on) {
      this.remSummary.textContent = "已关闭";
      this.remSummary.classList.add("is-off");
      return;
    }
    this.remSummary.classList.remove("is-off");

    for (const btn of this.repeatBtns) {
      btn.classList.toggle("active", btn.dataset.repeat === this.repeatKind);
    }
    for (const [wd, btn] of this.weekdayBtns) {
      btn.classList.toggle("active", this.selectedWeekdays.has(wd));
    }
    $("e-interval-row").classList.toggle("hidden", this.repeatKind === "none");
    $("e-weekdays-row").classList.toggle("hidden", this.repeatKind !== "weekly");
    $("e-interval-unit").textContent = intervalUnit(this.repeatKind);

    const rem = this.readReminder();
    this.remSummary.textContent = reminderSummary(rem);

    this.preview.classList.remove("warn");
    const next = nextOccurrence(rem, Date.now());
    if (next === null) {
      this.preview.textContent = "所选时间已过去，保存后将以过期红标留存";
      this.preview.classList.add("warn");
      return;
    }
    const rel = formatRelativeDelta(next - Date.now());
    const local = localHint(next, rem.timeZone);
    const base = `${tzLabel(rem.timeZone)} ${formatIn(next, rem.timeZone)}`;
    this.preview.textContent = local ? `${base}（${local}）` : rel ? `${base}（${rel}）` : base;
  }

  private ensureTzOption(tz: string): void {
    if (![...this.tz.options].some((o) => o.value === tz)) this.tz.append(option(tz, tz));
  }
}

function formatRelativeDelta(ms: number): string {
  const mins = Math.round(ms / 60_000);
  if (mins <= 1) return "1 分钟内";
  if (mins < 60) return `${mins} 分钟后`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return remMins > 0 ? `${hours} 小时 ${remMins} 分钟后` : `${hours} 小时后`;
  const days = Math.round(hours / 24);
  return `${days} 天后`;
}

function option(value: string, text: string): HTMLOptionElement {
  const o = document.createElement("option");
  o.value = value;
  o.textContent = text;
  return o;
}
