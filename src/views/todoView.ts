// 四维规划主视图（今日 / 本周 / 本月 / 待办池）+ 提前规划 + 每日/弹性习惯 + 两层子任务拆解。

import { icons } from "../icons";
import {
  evaluateMemoTidy,
  formatDayHeader,
  formatMemoTime,
  formatMonthHeader,
  formatWeekHeader,
  habitDaySummary,
  habitStatusChip,
  isHabitDoneOnDay,
  monthKeyOfDay,
  planBadgeLabel,
  shiftDayKey,
  shiftMonthKey,
  shiftWeekKey,
  todayDayKey,
  weekKeyOfDay,
} from "../planner";
import {
  defaultReminder,
  displayEpochMs,
  formatIn,
  isFiredOrOverdue,
  isPastCarryover,
  localHint,
  pastUnscheduledLabel,
  quickReminderAfterMinutes,
  quickReminderAt,
  reminderSummary,
} from "../reminder";
import { MAX_CATEGORY_LENGTH, MAX_MEMO_LENGTH, MAX_TEXT_LENGTH, type TodoStore } from "../store";
import type { Memo, PlanScope, Reminder, Settings, Todo } from "../types";
import { $, toast } from "../ui";
import type { OpenNewOptions } from "./editorView";

export type HorizonTab = "day" | "week" | "month" | "backlog" | "memo";

export interface TodoViewOptions {
  getSettings: () => Settings;
  getDefaultTimeZone: () => string;
  getShowDone: () => boolean;
  setShowDone: (show: boolean) => void;
  snoozeMemoTidyToday: (todayKey: string) => void;
  openEditor: (id: string) => void;
  openNewEditor: (opts: OpenNewOptions) => void;
  openHabits: (focusNew?: boolean) => void;
  openSettings: () => void;
  confirmAction: (message: string) => Promise<boolean>;
}

type QuickPresetMode = "none" | "15m" | "30m" | "1h" | "tonight" | "tomorrow";

const RING_MS = 30_000;

export class TodoView {
  private readonly periodPrevBtn = $<HTMLButtonElement>("period-prev");
  private readonly periodNextBtn = $<HTMLButtonElement>("period-next");
  private readonly periodLabelBtn = $<HTMLButtonElement>("period-label-btn");
  private readonly periodTitleEl = $("period-title");
  private readonly periodSubtitleEl = $("period-subtitle");
  private readonly periodResetBtn = $<HTMLButtonElement>("period-reset");

  private readonly tabDayBtn = $<HTMLButtonElement>("tab-day");
  private readonly tabWeekBtn = $<HTMLButtonElement>("tab-week");
  private readonly tabMonthBtn = $<HTMLButtonElement>("tab-month");
  private readonly tabBacklogBtn = $<HTMLButtonElement>("tab-backlog");
  private readonly tabMemoBtn = $<HTMLButtonElement>("tab-memo");
  private readonly tabDayCountEl = $("tab-day-count");
  private readonly tabWeekCountEl = $("tab-week-count");
  private readonly tabMonthCountEl = $("tab-month-count");
  private readonly tabBacklogCountEl = $("tab-backlog-count");
  private readonly tabMemoCountEl = $("tab-memo-count");
  private readonly tabMemoDotEl = $("tab-memo-dot");

  private readonly form = $<HTMLFormElement>("add-form");
  private readonly input = $<HTMLInputElement>("new-todo");
  private readonly timePillBtn = $<HTMLButtonElement>("quick-time-pill");
  private readonly timePopover = $("quick-time-popover");
  private readonly planPopover = $("plan-popover");
  private readonly listRoot = $("list-root");
  private readonly doneSection = $("done-section");
  private readonly doneToggle = $<HTMLButtonElement>("done-toggle");
  private readonly clearDoneBtn = $<HTMLButtonElement>("clear-done");
  private readonly doneList = $<HTMLUListElement>("done-list");

  private currentHorizon: HorizonTab = "day";
  private viewedDay = todayDayKey();
  private viewedWeek = weekKeyOfDay(todayDayKey());
  private viewedMonth = monthKeyOfDay(todayDayKey());
  private backlogMode: "backlog" | "all" = "backlog";
  private selectedCategoryFilter: string | null = null;
  private quickPreset: QuickPresetMode = "none";

  private expandedParents = new Set<string>();
  private habitsCollapsed = false;
  private showPeriodDone = false;
  private showArchivedMemos = false;
  private planPopoverTodoId: string | null = null;
  private ringing = new Map<string, number>();

  constructor(
    private readonly store: TodoStore,
    private readonly opts: TodoViewOptions,
  ) {
    this.periodPrevBtn.innerHTML = icons.chevronLeft;
    this.periodNextBtn.innerHTML = icons.chevronRight;
    $("capture-icon").innerHTML = icons.plus;
    $("btn-new-detail").innerHTML = icons.plus;

    $("btn-new-detail").addEventListener("click", () => {
      this.closePopovers();
      this.opts.openNewEditor({
        defaultCategoryId: this.currentCategoryForNew(),
        draftText: this.input.value.trim(),
        planScope: this.currentPlanScopeForNew(),
        planTarget: this.currentPlanTargetForNew(),
        defaultReminderOn: this.currentHorizon === "day" && this.quickPreset !== "none",
      });
    });

    this.periodPrevBtn.addEventListener("click", () => this.shiftPeriod(-1));
    this.periodNextBtn.addEventListener("click", () => this.shiftPeriod(1));
    this.periodLabelBtn.addEventListener("click", () => this.resetToCurrentPeriod());
    this.periodResetBtn.addEventListener("click", () => this.resetToCurrentPeriod());

    for (const [btn, h] of [
      [this.tabDayBtn, "day"],
      [this.tabWeekBtn, "week"],
      [this.tabMonthBtn, "month"],
      [this.tabBacklogBtn, "backlog"],
      [this.tabMemoBtn, "memo"],
    ] as const) {
      btn.addEventListener("click", () => this.switchHorizon(h));
    }

    // 快捷定时弹层
    this.timePillBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.closePlanPopover();
      if (this.isTimePopoverOpen) this.closeTimePopover();
      else this.openTimePopover();
    });

    this.timePopover.querySelectorAll<HTMLButtonElement>(".tp-item[data-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.quickPreset = (btn.dataset.preset as QuickPresetMode) || "none";
        this.updateQuickTimePill();
        this.closeTimePopover();
        this.input.focus();
      });
    });

    $("tp-open-custom").addEventListener("click", () => {
      const draft = this.input.value.trim();
      this.input.value = "";
      this.closeTimePopover();
      this.opts.openNewEditor({
        defaultCategoryId: this.currentCategoryForNew(),
        draftText: draft,
        planScope: this.currentPlanScopeForNew(),
        planTarget: this.currentPlanTargetForNew(),
        defaultReminderOn: true,
      });
    });

    // 点击外部关闭所有浮层
    document.addEventListener("mousedown", (e) => {
      const target = e.target as Node;
      if (this.isTimePopoverOpen && !this.timePopover.contains(target) && !this.timePillBtn.contains(target)) {
        this.closeTimePopover();
      }
      if (this.isPlanPopoverOpen && !this.planPopover.contains(target)) {
        this.closePlanPopover();
      }
    });

    // 回车语境感知快速添加
    this.form.addEventListener("submit", (e) => {
      e.preventDefault();
      const text = this.input.value.trim();
      if (!text) return;
      if (this.currentHorizon === "memo") {
        this.store.addMemo(text);
        this.input.value = "";
        this.closePopovers();
        return;
      }
      const scope = this.currentPlanScopeForNew();
      const target = this.currentPlanTargetForNew();
      const rem = this.currentHorizon === "day" ? this.buildPresetReminder(this.quickPreset) : null;
      this.store.add(text, this.currentCategoryForNew(), rem, false, false, scope, target, null);
      this.input.value = "";
      this.closePopovers();
      this.updateQuickTimePill();
    });

    this.input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (this.isAnyPopoverOpen) {
          e.stopPropagation();
          this.closePopovers();
        } else if (this.input.value.length > 0) {
          e.stopPropagation();
          this.input.value = "";
        }
      }
    });

    this.doneToggle.addEventListener("click", () => this.opts.setShowDone(!this.opts.getShowDone()));
    this.clearDoneBtn.addEventListener("click", () => {
      const n = this.store.done.length;
      if (n === 0) return;
      void this.opts.confirmAction(`清空 ${n} 条已完成的待办？`).then((ok) => {
        if (ok) this.store.clearDone();
      });
    });

    this.store.subscribe(() => this.render());

    window.setInterval(() => {
      this.updateQuickTimePill();
      this.render();
    }, 30_000);

    this.updateQuickTimePill();
    this.render();
  }

  get isTimePopoverOpen(): boolean {
    return !this.timePopover.classList.contains("hidden");
  }

  get isPlanPopoverOpen(): boolean {
    return !this.planPopover.classList.contains("hidden");
  }

  get isAnyPopoverOpen(): boolean {
    return this.isTimePopoverOpen || this.isPlanPopoverOpen;
  }

  closePopovers(): void {
    this.closeTimePopover();
    this.closePlanPopover();
  }

  closeTimePopover(): void {
    this.timePopover.classList.add("hidden");
    this.timePillBtn.classList.remove("is-open");
  }

  closePlanPopover(): void {
    this.planPopover.classList.add("hidden");
    this.planPopoverTodoId = null;
  }

  switchHorizon(h: HorizonTab): void {
    if (this.currentHorizon === h) return;
    this.currentHorizon = h;
    this.showPeriodDone = false;
    this.closePopovers();
    this.updateQuickTimePill();
    this.render();
  }

  shiftPeriod(delta: number): void {
    if (this.currentHorizon === "day") {
      this.viewedDay = shiftDayKey(this.viewedDay, delta);
    } else if (this.currentHorizon === "week") {
      this.viewedWeek = shiftWeekKey(this.viewedWeek, delta);
    } else if (this.currentHorizon === "month") {
      this.viewedMonth = shiftMonthKey(this.viewedMonth, delta);
    }
    this.closePopovers();
    this.render();
  }

  private resetToCurrentPeriod(): void {
    const today = todayDayKey();
    if (this.currentHorizon === "day") this.viewedDay = today;
    else if (this.currentHorizon === "week") this.viewedWeek = weekKeyOfDay(today);
    else if (this.currentHorizon === "month") this.viewedMonth = monthKeyOfDay(today);
    this.render();
  }

  private currentPlanScopeForNew(): PlanScope {
    if (this.currentHorizon === "day") return "day";
    if (this.currentHorizon === "week") return "week";
    if (this.currentHorizon === "month") return "month";
    return "backlog";
  }

  private currentPlanTargetForNew(): string | null {
    if (this.currentHorizon === "day") return this.viewedDay;
    if (this.currentHorizon === "week") return this.viewedWeek;
    if (this.currentHorizon === "month") return this.viewedMonth;
    return null;
  }

  private currentCategoryForNew(): string | null {
    if (this.currentHorizon !== "backlog") return null;
    if (this.selectedCategoryFilter === null || this.selectedCategoryFilter === "__inbox__") return null;
    return this.selectedCategoryFilter;
  }

  private openTimePopover(): void {
    this.refreshPopoverPreviewTimes();
    this.timePopover.classList.remove("hidden");
    this.timePillBtn.classList.add("is-open");
  }

  private refreshPopoverPreviewTimes(): void {
    for (const key of ["15m", "30m", "1h"] as const) {
      const el = this.timePopover.querySelector<HTMLElement>(`[data-preset-time="${key}"]`);
      const rem = this.buildPresetReminder(key);
      if (el && rem) el.textContent = rem.time;
    }
  }

  private buildPresetReminder(mode: QuickPresetMode): Reminder | null {
    const tz = this.opts.getDefaultTimeZone();
    switch (mode) {
      case "15m":
        return quickReminderAfterMinutes(15, tz);
      case "30m":
        return defaultReminder(tz);
      case "1h":
        return quickReminderAfterMinutes(60, tz);
      case "tonight":
        return quickReminderAt(20, 0, tz, false);
      case "tomorrow":
        return quickReminderAt(9, 0, tz, true);
      case "none":
        return null;
    }
  }

  private updateQuickTimePill(): void {
    const showTimePill = this.currentHorizon === "day";
    this.timePillBtn.classList.toggle("hidden", !showTimePill);

    const today = todayDayKey();
    if (this.currentHorizon === "day") {
      const h = formatDayHeader(this.viewedDay, today);
      this.input.maxLength = MAX_TEXT_LENGTH;
      this.input.placeholder =
        this.viewedDay === today ? "写下今日计划，回车添加" : `提前规划「${h.title}」，回车添加`;
    } else if (this.currentHorizon === "week") {
      const h = formatWeekHeader(this.viewedWeek, today);
      this.input.maxLength = MAX_TEXT_LENGTH;
      this.input.placeholder = `添加到「${h.title}」规划，回车创建`;
    } else if (this.currentHorizon === "month") {
      const h = formatMonthHeader(this.viewedMonth, today);
      this.input.maxLength = MAX_TEXT_LENGTH;
      this.input.placeholder = `添加到「${h.title}」目标与事项，回车创建`;
    } else if (this.currentHorizon === "memo") {
      this.input.maxLength = MAX_MEMO_LENGTH;
      this.input.placeholder = "随手记一句碎碎念，回车入流（不进待办）";
    } else {
      this.input.maxLength = MAX_TEXT_LENGTH;
      this.input.placeholder = "记下要做的事（静置在待办池，不打扰今天）";
    }

    if (!showTimePill) return;
    let label: string;
    const isOff = this.quickPreset === "none";
    switch (this.quickPreset) {
      case "15m":
        label = "+15分";
        break;
      case "30m":
        label = "+30分";
        break;
      case "1h":
        label = "+1小时";
        break;
      case "tonight":
        label = "今晚 20:00";
        break;
      case "tomorrow":
        label = "明早 09:00";
        break;
      case "none":
        label = "不提醒";
        break;
    }
    this.timePillBtn.classList.toggle("is-off", isOff);
    this.timePillBtn.innerHTML = `<span class="tp-icon">${icons.clock}</span><span>${label}</span><span class="tp-caret">${icons.chevronDown}</span>`;
    this.timePopover.querySelectorAll<HTMLButtonElement>(".tp-item[data-preset]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.preset === this.quickPreset);
    });
  }

  focusInput(): void {
    this.input.focus();
  }

  ring(id: string): void {
    this.ringing.set(id, Date.now() + RING_MS);
    this.render();
    window.setTimeout(() => {
      if ((this.ringing.get(id) ?? 0) <= Date.now()) {
        this.ringing.delete(id);
        this.render();
      }
    }, RING_MS + 100);
  }

  // ---------------------------------------------------------------------------
  // 主渲染入口
  // ---------------------------------------------------------------------------

  render(): void {
    const now = Date.now();
    const today = todayDayKey(now);
    const curWeek = weekKeyOfDay(today);
    const curMonth = monthKeyOfDay(today);
    const settings = this.opts.getSettings();
    const activeMemos = this.store.activeMemos;
    const tidy = evaluateMemoTidy(
      activeMemos,
      this.store.memoLastTidiedAt,
      settings.memoTidyEnabled ?? true,
      settings.memoTidyThreshold ?? 20,
      settings.memoTidyMaxDays ?? 7,
      settings.memoLastRemindedDay ?? "",
      now,
    );

    // 1. 顶部清晰身份标头与周期导航
    const showArrows =
      this.currentHorizon === "day" || this.currentHorizon === "week" || this.currentHorizon === "month";
    this.periodPrevBtn.classList.toggle("hidden", !showArrows);
    this.periodNextBtn.classList.toggle("hidden", !showArrows);
    this.periodSubtitleEl.classList.remove("is-warn");

    if (this.currentHorizon === "day") {
      const h = formatDayHeader(this.viewedDay, today);
      this.periodTitleEl.textContent = h.title;
      this.periodSubtitleEl.textContent =
        this.viewedDay === today ? `${h.subtitle} · 习惯与今日执行` : `${h.subtitle} · 提前日规划`;
      this.periodResetBtn.textContent = "回今天";
      this.periodResetBtn.classList.toggle("hidden", this.viewedDay === today);
    } else if (this.currentHorizon === "week") {
      const h = formatWeekHeader(this.viewedWeek, today);
      this.periodTitleEl.textContent = h.title;
      this.periodSubtitleEl.textContent = `${h.subtitle} · 含本周内每日任务`;
      this.periodResetBtn.textContent = "回本周";
      this.periodResetBtn.classList.toggle("hidden", this.viewedWeek === curWeek);
    } else if (this.currentHorizon === "month") {
      const h = formatMonthHeader(this.viewedMonth, today);
      this.periodTitleEl.textContent = h.title;
      this.periodSubtitleEl.textContent = `${h.subtitle} · 含本月周/日任务`;
      this.periodResetBtn.textContent = "回本月";
      this.periodResetBtn.classList.toggle("hidden", this.viewedMonth === curMonth);
    } else if (this.currentHorizon === "memo") {
      this.periodTitleEl.textContent = "碎碎念";
      if (tidy.needsTidy) {
        this.periodSubtitleEl.textContent = `未收纳 ${tidy.activeCount} / ${tidy.threshold} 条 · 建议收纳`;
        this.periodSubtitleEl.classList.add("is-warn");
      } else {
        this.periodSubtitleEl.textContent = `未收纳 ${tidy.activeCount} / ${tidy.threshold} 条 · 随手记，定期收纳`;
      }
      this.periodResetBtn.classList.add("hidden");
    } else {
      this.periodTitleEl.textContent = this.backlogMode === "backlog" ? "待办池" : "全部待办";
      this.periodSubtitleEl.textContent =
        this.backlogMode === "backlog" ? "未排期事项，不催办不变红" : "跨周期全部任务总览";
      this.periodResetBtn.classList.add("hidden");
    }

    // 2. 五视图 Tab 计数与收纳提醒角标
    const todayData = this.store.dayViewData(today, now);
    const curWeekData = this.store.weekViewData(curWeek, curWeek);
    const curMonthData = this.store.monthViewData(curMonth, curMonth);
    const backlogCnt = this.store.backlogPendingCount;

    this.tabDayBtn.classList.toggle("active", this.currentHorizon === "day");
    this.tabWeekBtn.classList.toggle("active", this.currentHorizon === "week");
    this.tabMonthBtn.classList.toggle("active", this.currentHorizon === "month");
    this.tabBacklogBtn.classList.toggle("active", this.currentHorizon === "backlog");
    this.tabMemoBtn.classList.toggle("active", this.currentHorizon === "memo");

    this.tabDayCountEl.textContent = String(todayData.pendingCount);
    this.tabWeekCountEl.textContent = String(curWeekData.pendingCount);
    this.tabMonthCountEl.textContent = String(curMonthData.pendingCount);
    this.tabBacklogCountEl.textContent = String(backlogCnt);
    this.tabMemoCountEl.textContent = String(activeMemos.length);
    this.tabMemoDotEl.classList.toggle("hidden", !tidy.needsTidy);

    this.updateQuickTimePill();

    // 3. 分类过滤器有效性检查
    if (
      this.selectedCategoryFilter &&
      this.selectedCategoryFilter !== "__inbox__" &&
      !this.store.categories.some((c) => c.id === this.selectedCategoryFilter)
    ) {
      this.selectedCategoryFilter = null;
    }

    if (this.currentHorizon === "day") {
      this.doneSection.classList.add("hidden");
      this.renderDayView(today, now);
    } else if (this.currentHorizon === "week") {
      this.doneSection.classList.add("hidden");
      this.renderWeekView(today, curWeek, now);
    } else if (this.currentHorizon === "month") {
      this.doneSection.classList.add("hidden");
      this.renderMonthView(today, curMonth, now);
    } else if (this.currentHorizon === "memo") {
      this.doneSection.classList.add("hidden");
      this.renderMemoView(today, now);
    } else {
      this.renderBacklogView(today, now);
    }
  }

  // ---------------------------------------------------------------------------
  // 1. 日视图（今日 / 明天 / 任意日 + 每日习惯条 + 往日遗留）
  // ---------------------------------------------------------------------------

  private renderDayView(today: string, now: number): void {
    const frag = document.createDocumentFragment();
    const isToday = this.viewedDay === today;
    const data = this.store.dayViewData(this.viewedDay, now);

    // A. 每日习惯区
    frag.append(this.buildHabitStrip(this.viewedDay, today));

    // B. 往日遗留（仅在查看今天时展示）
    if (isToday && data.carryover.length > 0) {
      const zone = document.createElement("section");
      zone.className = "zone-section";

      const head = document.createElement("div");
      head.className = "zone-header carryover";
      head.innerHTML = `<span class="zone-dot danger"></span><span class="zone-title">往日遗留</span><span class="zone-count">${data.carryover.length}</span>`;

      const bulk = document.createElement("span");
      bulk.className = "zone-bulk-actions";
      const pushAll = document.createElement("button");
      pushAll.type = "button";
      pushAll.className = "mini-pill primary";
      pushAll.textContent = "全顺延今天";
      pushAll.addEventListener("click", () => {
        const n = this.store.batchSetPlan(
          data.carryover.map((t) => t.id),
          "day",
          today,
        );
        if (n > 0) toast(`已将 ${n} 项顺延到今天`, 2000);
      });
      const backAll = document.createElement("button");
      backAll.type = "button";
      backAll.className = "mini-pill";
      backAll.textContent = "退回待办";
      backAll.addEventListener("click", () => {
        const n = this.store.batchSetPlan(
          data.carryover.map((t) => t.id),
          "backlog",
          null,
        );
        if (n > 0) toast(`已将 ${n} 项退回待办池`, 2000);
      });
      bulk.append(pushAll, backAll);
      head.append(bulk);

      const sheet = document.createElement("ul");
      sheet.className = "list paper-sheet carryover-sheet";
      for (const t of data.carryover) {
        sheet.append(
          this.renderTaskNode(t, {
            today,
            now,
            childrenByParent: data.pendingRows.childrenByParent,
            parentById: data.pendingRows.parentById,
            showPlanBadge: false,
            showCategory: true,
          }),
        );
      }
      zone.append(head, sheet);
      frag.append(zone);
    }

    // C. 当日计划区
    const dayZone = document.createElement("section");
    dayZone.className = "zone-section";

    if (isToday && data.carryover.length > 0) {
      const head = document.createElement("div");
      head.className = "zone-header";
      head.innerHTML = `<span class="zone-dot pine"></span><span class="zone-title">今日计划</span><span class="zone-count">${data.pendingRows.topLevel.length}</span>`;
      dayZone.append(head);
    }

    if (data.pendingRows.topLevel.length === 0) {
      const h = formatDayHeader(this.viewedDay, today);
      dayZone.append(
        this.buildEmptyCard(
          isToday
            ? data.carryover.length > 0
              ? "今日暂无新增计划"
              : "今日计划已清空"
            : `${h.title}暂无排期`,
          isToday
            ? "在上方写下今天要做的事，或去「本周」挑选任务推到今天。"
            : "在上方直接输入即可提前安排到这一天。",
          isToday ? "去本周挑任务" : null,
          () => this.switchHorizon("week"),
        ),
      );
    } else {
      const sheet = document.createElement("ul");
      sheet.className = "list paper-sheet";
      for (const t of data.pendingRows.topLevel) {
        sheet.append(
          this.renderTaskNode(t, {
            today,
            now,
            childrenByParent: data.pendingRows.childrenByParent,
            parentById: data.pendingRows.parentById,
            showPlanBadge: false,
            showCategory: true,
          }),
        );
      }
      dayZone.append(sheet);
    }
    frag.append(dayZone);

    // D. 当日已完成折叠区
    if (data.doneRows.topLevel.length > 0) {
      frag.append(this.buildPeriodDoneSection(data.doneRows.topLevel, today, now, data.doneRows.childrenByParent, data.doneRows.parentById));
    }

    this.listRoot.replaceChildren(frag);
  }

  private buildHabitStrip(dayKey: string, today: string): HTMLElement {
    const summary = habitDaySummary(this.store.habits, dayKey);
    const card = document.createElement("section");
    card.className = "habit-strip-card";

    const head = document.createElement("div");
    head.className = "habit-strip-head";

    const leftBtn = document.createElement("button");
    leftBtn.type = "button";
    leftBtn.className = "habit-strip-toggle";
    const allMet = summary.totalCount > 0 && summary.completedCount === summary.totalCount;
    leftBtn.innerHTML = `<span class="habit-strip-title">每日习惯</span>${
      summary.totalCount > 0
        ? `<span class="habit-ratio ${allMet ? "is-all-done" : ""}">${summary.completedCount}/${summary.totalCount}${allMet ? " ✓" : ""}</span>`
        : ""
    }`;
    leftBtn.addEventListener("click", () => {
      if (summary.totalCount === 0) {
        this.opts.openHabits(true);
      } else {
        this.habitsCollapsed = !this.habitsCollapsed;
        this.render();
      }
    });

    const right = document.createElement("div");
    right.className = "habit-strip-actions";
    const mgrBtn = document.createElement("button");
    mgrBtn.type = "button";
    mgrBtn.className = "mini-pill";
    mgrBtn.textContent = summary.totalCount === 0 ? "+ 新建习惯" : "管理";
    mgrBtn.addEventListener("click", () => this.opts.openHabits(summary.totalCount === 0));
    right.append(mgrBtn);
    head.append(leftBtn, right);
    card.append(head);

    if (summary.totalCount > 0 && !this.habitsCollapsed) {
      const chips = document.createElement("div");
      chips.className = "habit-chips-wrap";
      for (const h of summary.scheduled) {
        const done = isHabitDoneOnDay(h, dayKey);
        const status = habitStatusChip(h, dayKey);
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `habit-chip color-${h.color || "pine"}`;
        if (done) btn.classList.add("is-done");
        else if (status.met) btn.classList.add("is-week-met");
        btn.title = dayKey === today ? "点击打卡" : `点击切换 ${dayKey} 打卡状态`;

        btn.innerHTML = `<span class="habit-chip-check">${icons.check}</span><span class="habit-chip-name"></span><span class="habit-chip-meta"></span>`;
        btn.querySelector(".habit-chip-name")!.textContent = h.name;
        btn.querySelector(".habit-chip-meta")!.textContent = status.text;
        btn.addEventListener("click", () => {
          this.store.toggleHabitCheck(h.id, dayKey);
        });
        chips.append(btn);
      }
      card.append(chips);
    }

    return card;
  }

  // ---------------------------------------------------------------------------
  // 2. 周视图（继续显示本周所有日任务 + 上周未完成提示条 + 进度条）
  // ---------------------------------------------------------------------------

  private renderWeekView(today: string, curWeek: string, now: number): void {
    const frag = document.createDocumentFragment();
    const data = this.store.weekViewData(this.viewedWeek, curWeek);
    const h = formatWeekHeader(this.viewedWeek, today);

    // 进度条
    if (data.totalCount > 0) {
      frag.append(this.buildHorizonProgressBar(`${h.title}推进`, data.doneCount, data.totalCount));
    }

    // 上周未完成提示条
    if (data.rollovers.length > 0) {
      frag.append(
        this.buildRolloverZone("上周未完成", data.rollovers, "全转本周", () => {
          const n = this.store.batchSetPlan(
            data.rollovers.map((t) => t.id),
            "week",
            curWeek,
          );
          if (n > 0) toast(`已将 ${n} 项转入本周`, 2000);
        }, today, now, data.pendingRows.childrenByParent, data.pendingRows.parentById),
      );
    }

    // 本周待办列表
    if (data.pendingRows.topLevel.length === 0) {
      frag.append(
        this.buildEmptyCard(
          `${h.title}暂无待办`,
          "在上方输入即可添加到本周；也可以去「本月」或「待办」把任务推入本周。",
          "去本月挑任务",
          () => this.switchHorizon("month"),
        ),
      );
    } else {
      const sheet = document.createElement("ul");
      sheet.className = "list paper-sheet";
      for (const t of data.pendingRows.topLevel) {
        sheet.append(
          this.renderTaskNode(t, {
            today,
            now,
            childrenByParent: data.pendingRows.childrenByParent,
            parentById: data.pendingRows.parentById,
            showPlanBadge: t.planScope === "day",
            showCategory: true,
          }),
        );
      }
      frag.append(sheet);
    }

    if (data.doneRows.topLevel.length > 0) {
      frag.append(this.buildPeriodDoneSection(data.doneRows.topLevel, today, now, data.doneRows.childrenByParent, data.doneRows.parentById));
    }

    this.listRoot.replaceChildren(frag);
  }

  // ---------------------------------------------------------------------------
  // 3. 月视图（继续显示本月周/日任务 + 上月未完成提示条 + 进度条）
  // ---------------------------------------------------------------------------

  private renderMonthView(today: string, curMonth: string, now: number): void {
    const frag = document.createDocumentFragment();
    const data = this.store.monthViewData(this.viewedMonth, curMonth);
    const h = formatMonthHeader(this.viewedMonth, today);

    if (data.totalCount > 0) {
      frag.append(this.buildHorizonProgressBar(`${h.title}推进`, data.doneCount, data.totalCount));
    }

    if (data.rollovers.length > 0) {
      frag.append(
        this.buildRolloverZone("上月未完成", data.rollovers, "全转本月", () => {
          const n = this.store.batchSetPlan(
            data.rollovers.map((t) => t.id),
            "month",
            curMonth,
          );
          if (n > 0) toast(`已将 ${n} 项转入本月`, 2000);
        }, today, now, data.pendingRows.childrenByParent, data.pendingRows.parentById),
      );
    }

    if (data.pendingRows.topLevel.length === 0) {
      frag.append(
        this.buildEmptyCard(
          `${h.title}暂无规划`,
          "写下这个月的重点目标，点开即可拆分子任务并分配到本周或具体某天。",
          "去待办池看看",
          () => this.switchHorizon("backlog"),
        ),
      );
    } else {
      const sheet = document.createElement("ul");
      sheet.className = "list paper-sheet";
      for (const t of data.pendingRows.topLevel) {
        sheet.append(
          this.renderTaskNode(t, {
            today,
            now,
            childrenByParent: data.pendingRows.childrenByParent,
            parentById: data.pendingRows.parentById,
            showPlanBadge: t.planScope === "day" || t.planScope === "week",
            showCategory: true,
          }),
        );
      }
      frag.append(sheet);
    }

    if (data.doneRows.topLevel.length > 0) {
      frag.append(this.buildPeriodDoneSection(data.doneRows.topLevel, today, now, data.doneRows.childrenByParent, data.doneRows.parentById));
    }

    this.listRoot.replaceChildren(frag);
  }

  // ---------------------------------------------------------------------------
  // 4. 待办池 / 全部视图（未排期 vs 全部 + 分类胶囊 + 已完成）
  // ---------------------------------------------------------------------------

  private renderBacklogView(today: string, now: number): void {
    const frag = document.createDocumentFragment();

    // 顶部筛选栏：未排期 / 全部 + 分类胶囊
    const topStrip = document.createElement("div");
    topStrip.className = "backlog-toolbar";

    const modeSeg = document.createElement("div");
    modeSeg.className = "seg-group compact";
    for (const [m, label] of [
      ["backlog", "未排期"],
      ["all", "全部"],
    ] as const) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "seg-btn";
      b.classList.toggle("active", this.backlogMode === m);
      b.textContent = label;
      b.addEventListener("click", () => {
        this.backlogMode = m;
        this.render();
      });
      modeSeg.append(b);
    }

    const catRow = document.createElement("div");
    catRow.className = "cat-strip";
    catRow.append(
      this.makeFilterPill("全部", this.selectedCategoryFilter === null, () => {
        this.selectedCategoryFilter = null;
        this.render();
      }),
      this.makeFilterPill("收集箱", this.selectedCategoryFilter === "__inbox__", () => {
        this.selectedCategoryFilter = "__inbox__";
        this.render();
      }),
    );
    for (const cat of this.store.categories) {
      const pill = this.makeFilterPill(cat.name, this.selectedCategoryFilter === cat.id, () => {
        this.selectedCategoryFilter = cat.id;
        this.render();
      });
      pill.title = "点击筛选，双击重命名，右键删除";
      pill.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        this.startRenameCategory(pill, cat.id, cat.name);
      });
      pill.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        const n = this.store.countInCategory(cat.id);
        const msg = n > 0 ? `删除分类「${cat.name}」？其中的 ${n} 条待办会移入收集箱。` : `删除分类「${cat.name}」？`;
        void this.opts.confirmAction(msg).then((ok) => {
          if (ok) this.store.deleteCategory(cat.id);
        });
      });
      catRow.append(pill);
    }

    const addCatBtn = document.createElement("button");
    addCatBtn.type = "button";
    addCatBtn.className = "cat-add-pill";
    addCatBtn.innerHTML = `${icons.plus}<span>分类</span>`;
    addCatBtn.addEventListener("click", () => this.openInlineNewCategory(addCatBtn));
    catRow.append(addCatBtn);

    topStrip.append(modeSeg, catRow);
    frag.append(topStrip);

    const data = this.store.backlogViewData(this.backlogMode, this.selectedCategoryFilter);
    if (data.pendingRows.topLevel.length === 0) {
      frag.append(
        this.buildEmptyCard(
          this.backlogMode === "backlog" ? "待办池为空" : "暂无未完成待办",
          "把以后想做的事随手记在这里，不会污染今日，随时可一键排入本月、本周或今日。",
          null,
          () => {},
        ),
      );
    } else {
      const sheet = document.createElement("ul");
      sheet.className = "list paper-sheet";
      for (const t of data.pendingRows.topLevel) {
        sheet.append(
          this.renderTaskNode(t, {
            today,
            now,
            childrenByParent: data.pendingRows.childrenByParent,
            parentById: data.pendingRows.parentById,
            showPlanBadge: this.backlogMode === "all",
            showCategory: this.selectedCategoryFilter === null,
          }),
        );
      }
      frag.append(sheet);
    }

    this.listRoot.replaceChildren(frag);

    // 底部已完成折叠区
    const done = data.doneList;
    this.doneSection.classList.toggle("hidden", done.length === 0);
    if (done.length > 0) {
      const expanded = this.opts.getShowDone();
      this.doneToggle.textContent = `${expanded ? "▾" : "▸"} 已完成 (${done.length})`;
      this.doneList.classList.toggle("hidden", !expanded);
      this.clearDoneBtn.classList.toggle("hidden", !expanded);
      if (expanded) {
        this.doneList.replaceChildren(
          ...done.slice(0, 60).map((t) =>
            this.renderTaskNode(t, {
              today,
              now,
              childrenByParent: new Map(),
              parentById: new Map(),
              showPlanBadge: false,
              showCategory: false,
            }),
          ),
        );
      }
    }
  }

    // 5. 碎碎念视图（时间流 + 膨胀/周期收纳提醒 + 单条收纳归档 + 转待办）
  private renderMemoView(today: string, now: number): void {
    const frag = document.createDocumentFragment();
    const settings = this.opts.getSettings();
    const active = this.store.activeMemos;
    const archived = this.store.archivedMemos;
    const tidy = evaluateMemoTidy(
      active,
      this.store.memoLastTidiedAt,
      settings.memoTidyEnabled ?? true,
      settings.memoTidyThreshold ?? 20,
      settings.memoTidyMaxDays ?? 7,
      settings.memoLastRemindedDay ?? "",
      now,
    );

    // 收纳提醒横幅（超阈值或超过设定天数时展示）
    if (tidy.needsTidy && !tidy.snoozedToday) {
      const banner = document.createElement("section");
      banner.className = "memo-tidy-banner";

      const info = document.createElement("div");
      info.className = "memo-tidy-info";
      const tEl = document.createElement("div");
      tEl.className = "memo-tidy-title";
      tEl.textContent = tidy.bannerTitle;
      const sEl = document.createElement("div");
      sEl.className = "memo-tidy-sub";
      sEl.textContent = tidy.bannerSubtitle;
      info.append(tEl, sEl);

      const btns = document.createElement("div");
      btns.className = "memo-tidy-actions";

      const tidyAllBtn = document.createElement("button");
      tidyAllBtn.type = "button";
      tidyAllBtn.className = "mini-pill primary";
      tidyAllBtn.textContent = "全部收纳";
      tidyAllBtn.addEventListener("click", () => {
        void this.opts.confirmAction(`将当前 ${active.length} 条碎碎念全部收纳归档？`).then((ok) => {
          if (ok) {
            const n = this.store.archiveAllActiveMemos();
            toast(`已收纳 ${n} 条碎碎念`, 2000);
          }
        });
      });

      const snoozeBtn = document.createElement("button");
      snoozeBtn.type = "button";
      snoozeBtn.className = "mini-pill";
      snoozeBtn.textContent = "今天先不理";
      snoozeBtn.addEventListener("click", () => {
        this.opts.snoozeMemoTidyToday(today);
        toast("今日已暂停收纳提醒", 1800);
      });

      const cfgBtn = document.createElement("button");
      cfgBtn.type = "button";
      cfgBtn.className = "mini-pill";
      cfgBtn.textContent = "调阈值";
      cfgBtn.addEventListener("click", () => this.opts.openSettings());

      btns.append(tidyAllBtn, snoozeBtn, cfgBtn);
      banner.append(info, btns);
      frag.append(banner);
    }

    // 活跃碎碎念流（无勾选框，纯文字+时间戳+清晰文字动作）
    if (active.length === 0) {
      frag.append(
        this.buildEmptyCard(
          "还没有未收纳的碎碎念",
          "在上方随手记下灵光一现、吐槽或摘录；满 " +
            `${tidy.threshold} 条` +
            (tidy.maxDays > 0 ? `或满 ${tidy.maxDays} 天` : "") +
            "时会自动提醒你整理收纳。",
          null,
          () => {},
        ),
      );
    } else {
      const list = document.createElement("div");
      list.className = "memo-stream";
      for (const m of active) {
        list.append(this.renderMemoCard(m, now, false));
      }
      frag.append(list);
    }

    // 已收纳（归档）折叠区
    if (archived.length > 0) {
      const archSec = document.createElement("section");
      archSec.className = "period-done-section";

      const head = document.createElement("div");
      head.className = "done-header";
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "link-btn";
      toggle.textContent = `${this.showArchivedMemos ? "▾" : "▸"} 已收纳归档 (${archived.length})`;
      toggle.addEventListener("click", () => {
        this.showArchivedMemos = !this.showArchivedMemos;
        this.render();
      });

      const clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "link-btn";
      clearBtn.textContent = "清空已收纳";
      clearBtn.classList.toggle("hidden", !this.showArchivedMemos);
      clearBtn.addEventListener("click", () => {
        void this.opts.confirmAction(`彻底清空 ${archived.length} 条已收纳的碎碎念？`).then((ok) => {
          if (ok) {
            const n = this.store.clearArchivedMemos();
            toast(`已清空 ${n} 条归档`, 1800);
          }
        });
      });

      head.append(toggle, clearBtn);
      archSec.append(head);

      if (this.showArchivedMemos) {
        const archList = document.createElement("div");
        archList.className = "memo-stream is-archived";
        for (const m of archived.slice(0, 80)) {
          archList.append(this.renderMemoCard(m, now, true));
        }
        archSec.append(archList);
      }
      frag.append(archSec);
    }

    this.listRoot.replaceChildren(frag);
  }

  private renderMemoCard(m: Memo, now: number, archived: boolean): HTMLElement {
    const card = document.createElement("article");
    card.className = "memo-card";
    if (archived) card.classList.add("is-archived");

    const content = document.createElement("div");
    content.className = "memo-content";
    content.textContent = m.content;
    if (!archived) {
      content.title = "双击修改内容";
      content.addEventListener("dblclick", () => this.startInlineMemoEdit(content, m.id, m.content));
    }

    const foot = document.createElement("div");
    foot.className = "memo-foot";

    const timeEl = document.createElement("span");
    timeEl.className = "memo-time";
    timeEl.textContent = archived && m.archivedAt
      ? `收纳于 ${formatMemoTime(m.archivedAt, now)}`
      : formatMemoTime(m.createdAt, now);

    const actions = document.createElement("div");
    actions.className = "memo-actions";

    if (!archived) {
      const tidyBtn = document.createElement("button");
      tidyBtn.type = "button";
      tidyBtn.className = "mini-pill primary";
      tidyBtn.textContent = "收纳";
      tidyBtn.title = "归档这条碎碎念";
      tidyBtn.addEventListener("click", () => {
        this.store.archiveMemo(m.id);
        toast("已收纳归档", 1400);
      });

      const toTodoBtn = document.createElement("button");
      toTodoBtn.type = "button";
      toTodoBtn.className = "mini-pill";
      toTodoBtn.textContent = "转待办";
      toTodoBtn.title = "转为待办池事项并收纳此条";
      toTodoBtn.addEventListener("click", () => {
        this.store.convertMemoToTodo(m.id, "backlog", null);
        toast("已转为待办池事项并收纳", 2000);
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "mini-pill subtle-danger";
      delBtn.textContent = "删除";
      delBtn.addEventListener("click", () => this.store.removeMemo(m.id));

      actions.append(tidyBtn, toTodoBtn, delBtn);
    } else {
      const restoreBtn = document.createElement("button");
      restoreBtn.type = "button";
      restoreBtn.className = "mini-pill";
      restoreBtn.textContent = "恢复";
      restoreBtn.addEventListener("click", () => {
        this.store.unarchiveMemo(m.id);
        toast("已恢复到碎碎念", 1500);
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "mini-pill subtle-danger";
      delBtn.textContent = "删除";
      delBtn.addEventListener("click", () => this.store.removeMemo(m.id));

      actions.append(restoreBtn, delBtn);
    }

    foot.append(timeEl, actions);
    card.append(content, foot);
    return card;
  }

  private startInlineMemoEdit(el: HTMLElement, id: string, current: string): void {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "inline-edit";
    input.value = current;
    input.maxLength = MAX_MEMO_LENGTH;
    el.replaceWith(input);
    input.focus();
    input.select();

    let finished = false;
    const finish = (save: boolean) => {
      if (finished) return;
      finished = true;
      if (save) this.store.updateMemo(id, input.value);
      else this.render();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") finish(true);
      else if (e.key === "Escape") {
        e.stopPropagation();
        finish(false);
      }
    });
    input.addEventListener("blur", () => finish(true));
  }

  // ---------------------------------------------------------------------------
  // 公共渲染部件：进度条 / 跨周期提示 / 任务行 + 两层子任务 / 快捷排期弹层
  // ---------------------------------------------------------------------------

  private buildHorizonProgressBar(label: string, done: number, total: number): HTMLElement {
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    const bar = document.createElement("div");
    bar.className = "horizon-progress";
    bar.innerHTML = `<div class="hp-top"><span class="hp-label">${label}</span><span class="hp-stat">${done} / ${total}</span></div><div class="hp-track"><div class="hp-fill" style="width:${pct}%"></div></div>`;
    return bar;
  }

  private buildRolloverZone(
    title: string,
    items: Todo[],
    promoteLabel: string,
    onPromoteAll: () => void,
    today: string,
    now: number,
    childrenByParent: Map<string, Todo[]>,
    parentById: Map<string, Todo>,
  ): HTMLElement {
    const zone = document.createElement("section");
    zone.className = "zone-section";

    const head = document.createElement("div");
    head.className = "zone-header rollover";
    head.innerHTML = `<span class="zone-dot amber"></span><span class="zone-title">${title}</span><span class="zone-count">${items.length}</span>`;

    const bulk = document.createElement("span");
    bulk.className = "zone-bulk-actions";

    const promoteBtn = document.createElement("button");
    promoteBtn.type = "button";
    promoteBtn.className = "mini-pill primary";
    promoteBtn.textContent = promoteLabel;
    promoteBtn.addEventListener("click", onPromoteAll);

    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "mini-pill";
    backBtn.textContent = "退回待办";
    backBtn.addEventListener("click", () => {
      const n = this.store.batchSetPlan(
        items.map((t) => t.id),
        "backlog",
        null,
      );
      if (n > 0) toast(`已将 ${n} 项退回待办池`, 2000);
    });

    bulk.append(promoteBtn, backBtn);
    head.append(bulk);

    const sheet = document.createElement("ul");
    sheet.className = "list paper-sheet rollover-sheet";
    for (const t of items) {
      sheet.append(
        this.renderTaskNode(t, {
          today,
          now,
          childrenByParent,
          parentById,
          showPlanBadge: true,
          showCategory: true,
        }),
      );
    }
    zone.append(head, sheet);
    return zone;
  }

  private buildPeriodDoneSection(
    doneItems: Todo[],
    today: string,
    now: number,
    childrenByParent: Map<string, Todo[]>,
    parentById: Map<string, Todo>,
  ): HTMLElement {
    const sec = document.createElement("section");
    sec.className = "period-done-section";
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "link-btn";
    toggle.textContent = `${this.showPeriodDone ? "▾" : "▸"} 本周期已完成 (${doneItems.length})`;
    toggle.addEventListener("click", () => {
      this.showPeriodDone = !this.showPeriodDone;
      this.render();
    });
    sec.append(toggle);

    if (this.showPeriodDone) {
      const ul = document.createElement("ul");
      ul.className = "list paper-sheet dim";
      for (const t of doneItems) {
        ul.append(
          this.renderTaskNode(t, {
            today,
            now,
            childrenByParent,
            parentById,
            showPlanBadge: false,
            showCategory: false,
          }),
        );
      }
      sec.append(ul);
    }
    return sec;
  }

  private buildEmptyCard(
    title: string,
    subtitle: string,
    actionLabel: string | null,
    onAction: () => void,
  ): HTMLElement {
    const box = document.createElement("div");
    box.className = "empty-card";
    const t = document.createElement("div");
    t.className = "empty-title";
    t.textContent = title;
    const s = document.createElement("div");
    s.className = "empty-sub";
    s.textContent = subtitle;
    box.append(t, s);
    if (actionLabel) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "empty-action";
      btn.textContent = actionLabel;
      btn.addEventListener("click", onAction);
      box.append(btn);
    }
    return box;
  }

  private renderTaskNode(
    t: Todo,
    ctx: {
      today: string;
      now: number;
      childrenByParent: Map<string, Todo[]>;
      parentById: Map<string, Todo>;
      showPlanBadge: boolean;
      showCategory: boolean;
    },
  ): HTMLLIElement {
    const li = document.createElement("li");
    li.className = "task-node";
    if (t.done) li.classList.add("done");

    const subs = !t.parentId ? ctx.childrenByParent.get(t.id) ?? [] : [];
    const hasSubs = subs.length > 0;
    const isExpanded = !t.parentId && this.expandedParents.has(t.id);

    const row = document.createElement("div");
    row.className = "item";
    if (t.done) row.classList.add("done");
    if ((this.ringing.get(t.id) ?? 0) > ctx.now) row.classList.add("ringing");

    const firedOrOverdue = !t.done && t.reminder !== null && isFiredOrOverdue(t.reminder, ctx.now);
    const pastNoRem = !t.done && t.reminder === null && isPastCarryover(t, ctx.now);
    const urgentRed = firedOrOverdue || pastNoRem;
    if (urgentRed) row.classList.add("urgent");

    // Checkbox
    const check = document.createElement("button");
    check.type = "button";
    check.className = "check";
    if (urgentRed) check.classList.add("urgent");
    check.innerHTML = icons.check;
    check.title = t.done ? "标为未完成" : "标为完成";
    check.addEventListener("click", (e) => {
      e.stopPropagation();
      const res = this.store.toggle(t.id);
      if (res.advancedNextAt !== null && res.reminder) {
        toast(`已完成本次 · 下次 ${formatIn(res.advancedNextAt, res.reminder.timeZone)}`, 2600);
      } else if (res.autoCompletedParent) {
        toast(`子任务已全清，自动完成「${res.autoCompletedParent}」`, 2600);
      }
    });

    // Body
    const body = document.createElement("div");
    body.className = "item-body";
    body.addEventListener("click", () => this.opts.openEditor(t.id));

    const textRow = document.createElement("div");
    textRow.className = "item-title-line";

    const text = document.createElement("span");
    text.className = "text";
    text.textContent = t.text;
    text.addEventListener("dblclick", (e) => {
      e.stopPropagation();
      this.startInlineEdit(text, t.id, t.text);
    });
    textRow.append(text);

    // 若有子任务，标题右侧放紧凑进度胶囊（点击直接展开/收起）
    if (hasSubs) {
      const doneSub = subs.filter((s) => s.done).length;
      const subPill = document.createElement("button");
      subPill.type = "button";
      subPill.className = "subtask-count-pill";
      if (isExpanded) subPill.classList.add("is-open");
      subPill.innerHTML = `<span>子项 ${doneSub}/${subs.length}</span><span class="sub-caret">${isExpanded ? icons.chevronUp : icons.chevronDown}</span>`;
      subPill.title = isExpanded ? "收起子任务" : "展开子任务";
      subPill.addEventListener("click", (e) => {
        e.stopPropagation();
        if (this.expandedParents.has(t.id)) this.expandedParents.delete(t.id);
        else this.expandedParents.add(t.id);
        this.render();
      });
      textRow.append(subPill);
    }

    body.append(textRow);

    // Meta line: parent breadcrumb / plan badge / category / reminder / pin
    const metas: HTMLElement[] = [];

    if (t.parentId) {
      const parent = ctx.parentById.get(t.parentId);
      if (parent) {
        const crumb = document.createElement("span");
        crumb.className = "meta-parent";
        crumb.textContent = `↳ ${parent.text}`;
        metas.push(crumb);
      }
    }

    if (t.pinned && !t.done) {
      const pinTag = document.createElement("span");
      pinTag.className = "meta-pin";
      pinTag.textContent = "置顶";
      metas.push(pinTag);
    }

    if (ctx.showPlanBadge && !t.done) {
      const badge = planBadgeLabel(t, ctx.today);
      if (badge) {
        const pTag = document.createElement("span");
        pTag.className = "plan-tag";
        if (badge === "今天") pTag.classList.add("is-today");
        pTag.textContent = badge;
        metas.push(pTag);
      }
    }

    if (ctx.showCategory && t.categoryId) {
      const name = this.store.categoryName(t.categoryId);
      if (name) {
        const catTag = document.createElement("span");
        catTag.className = "meta-cat";
        catTag.textContent = name;
        metas.push(catTag);
      }
    }

    if (t.reminder) {
      const tag = document.createElement("span");
      tag.className = "meta-rem";
      if (firedOrOverdue) tag.classList.add("is-urgent");
      const iconHtml = t.strongAlert ? icons.alarm : icons.bell;
      tag.innerHTML = `<span class="meta-icon">${iconHtml}</span><span></span>`;
      tag.querySelector("span:last-child")!.textContent = reminderSummary(t.reminder);
      const hint = localHint(displayEpochMs(t.reminder), t.reminder.timeZone);
      if (hint) tag.title = hint;
      metas.push(tag);
    } else if (pastNoRem) {
      const tag = document.createElement("span");
      tag.className = "meta-rem is-urgent";
      tag.textContent = pastUnscheduledLabel(t, ctx.now);
      metas.push(tag);
    }

    if (metas.length > 0) {
      const metaRow = document.createElement("div");
      metaRow.className = "item-meta";
      metaRow.append(...metas);
      body.append(metaRow);
    }

    // Hover quick actions: Plan / Subtask / Delete
    const hoverActions = document.createElement("div");
    hoverActions.className = "item-hover-actions";

    if (!t.done) {
      const planBtn = document.createElement("button");
      planBtn.type = "button";
      planBtn.className = "item-act";
      planBtn.innerHTML = icons.calendar;
      planBtn.title = "快捷排期（今天/明天/本周/本月/待办）";
      planBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.openPlanPopover(t.id, planBtn);
      });
      hoverActions.append(planBtn);
    }

    if (!t.parentId && !t.done) {
      const subBtn = document.createElement("button");
      subBtn.type = "button";
      subBtn.className = "item-act";
      subBtn.innerHTML = icons.subtask;
      subBtn.title = isExpanded ? "收起子任务" : "拆分子任务";
      subBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (this.expandedParents.has(t.id)) {
          this.expandedParents.delete(t.id);
        } else {
          this.expandedParents.add(t.id);
        }
        this.render();
        window.requestAnimationFrame(() => {
          const inp = this.listRoot.querySelector<HTMLInputElement>(`input[data-sub-input="${t.id}"]`);
          inp?.focus();
        });
      });
      hoverActions.append(subBtn);
    }

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "item-act danger";
    delBtn.innerHTML = icons.close;
    delBtn.title = "删除";
    delBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.store.remove(t.id);
    });
    hoverActions.append(delBtn);

    row.append(check, body, hoverActions);
    li.append(row);

    // 展开的二层子任务抽屉
    if (isExpanded) {
      const drawer = document.createElement("div");
      drawer.className = "subtask-drawer";

      if (subs.length > 0) {
        const subUl = document.createElement("ul");
        subUl.className = "subtask-list";
        for (const sub of subs) {
          const subLi = document.createElement("li");
          subLi.className = "subtask-row";
          if (sub.done) subLi.classList.add("done");

          const sChk = document.createElement("button");
          sChk.type = "button";
          sChk.className = "check tiny";
          sChk.innerHTML = icons.check;
          sChk.addEventListener("click", (e) => {
            e.stopPropagation();
            const res = this.store.toggle(sub.id);
            if (res.autoCompletedParent) {
              toast(`子任务已全清，自动完成「${res.autoCompletedParent}」`, 2600);
            }
          });

          const sText = document.createElement("span");
          sText.className = "subtask-text";
          sText.textContent = sub.text;
          sText.addEventListener("click", () => this.opts.openEditor(sub.id));

          const sRight = document.createElement("span");
          sRight.className = "subtask-right";

          const sBadge = planBadgeLabel(sub, ctx.today);
          if (sBadge && !sub.done && (sub.planScope !== t.planScope || sub.planTarget !== t.planTarget)) {
            const b = document.createElement("span");
            b.className = "plan-tag small";
            if (sBadge === "今天") b.classList.add("is-today");
            b.textContent = sBadge;
            sRight.append(b);
          }

          if (!sub.done) {
            const sPlan = document.createElement("button");
            sPlan.type = "button";
            sPlan.className = "item-act tiny";
            sPlan.innerHTML = icons.calendar;
            sPlan.title = "为子任务单独排期";
            sPlan.addEventListener("click", (e) => {
              e.stopPropagation();
              this.openPlanPopover(sub.id, sPlan);
            });
            sRight.append(sPlan);
          }

          const sDel = document.createElement("button");
          sDel.type = "button";
          sDel.className = "item-act tiny danger";
          sDel.innerHTML = icons.close;
          sDel.title = "删除子任务";
          sDel.addEventListener("click", (e) => {
            e.stopPropagation();
            this.store.remove(sub.id);
          });
          sRight.append(sDel);

          subLi.append(sChk, sText, sRight);
          subUl.append(subLi);
        }
        drawer.append(subUl);
      }

      if (!t.done) {
        const addForm = document.createElement("form");
        addForm.className = "subtask-quick-add";
        const sInput = document.createElement("input");
        sInput.type = "text";
        sInput.maxLength = 200;
        sInput.placeholder = "+ 添加子任务，回车创建";
        sInput.dataset.subInput = t.id;
        sInput.className = "subtask-quick-input";
        addForm.append(sInput);
        addForm.addEventListener("submit", (e) => {
          e.preventDefault();
          const val = sInput.value.trim();
          if (!val) return;
          this.store.addSubtask(t.id, val);
          sInput.value = "";
          window.requestAnimationFrame(() => {
            const nextInp = this.listRoot.querySelector<HTMLInputElement>(`input[data-sub-input="${t.id}"]`);
            nextInp?.focus();
          });
        });
        drawer.append(addForm);
      }

      li.append(drawer);
    }

    return li;
  }

  private openPlanPopover(todoId: string, anchor: HTMLElement): void {
    this.closeTimePopover();
    if (this.planPopoverTodoId === todoId && this.isPlanPopoverOpen) {
      this.closePlanPopover();
      return;
    }
    this.planPopoverTodoId = todoId;
    const t = this.store.find(todoId);
    if (!t) return;

    const today = todayDayKey();
    const tomorrow = shiftDayKey(today, 1);
    const curWeek = weekKeyOfDay(today);
    const nextWeek = shiftWeekKey(curWeek, 1);
    const curMonth = monthKeyOfDay(today);
    const nextMonth = shiftMonthKey(curMonth, 1);

    const options: Array<{ label: string; sub: string; scope: PlanScope; target: string | null }> = [
      { label: "今天", sub: today.slice(5), scope: "day", target: today },
      { label: "明天", sub: tomorrow.slice(5), scope: "day", target: tomorrow },
      { label: "本周", sub: curWeek.slice(5), scope: "week", target: curWeek },
      { label: "下周", sub: nextWeek.slice(5), scope: "week", target: nextWeek },
      { label: "本月", sub: `${Number(curMonth.slice(5))}月`, scope: "month", target: curMonth },
      { label: "下月", sub: `${Number(nextMonth.slice(5))}月`, scope: "month", target: nextMonth },
      { label: "退回待办池", sub: "未排期", scope: "backlog", target: null },
    ];

    this.planPopover.replaceChildren(
      ...options.map((opt) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "tp-item";
        const isCurrent = t.planScope === opt.scope && (opt.scope === "backlog" || t.planTarget === opt.target);
        if (isCurrent) btn.classList.add("active");
        btn.innerHTML = `<span>${opt.label}</span><span class="tp-sub">${opt.sub}</span>`;
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.store.setPlan(todoId, opt.scope, opt.target);
          this.closePlanPopover();
          toast(`已移至「${opt.label}」`, 1500);
        });
        return btn;
      }),
    );

    this.planPopover.classList.remove("hidden");
    const rect = anchor.getBoundingClientRect();
    const popW = 184;
    const popH = this.planPopover.offsetHeight || 256;
    const left = Math.min(Math.max(10, rect.right - popW), window.innerWidth - popW - 10);
    const top = rect.bottom + popH + 8 > window.innerHeight ? Math.max(10, rect.top - popH - 6) : rect.bottom + 6;
    this.planPopover.style.left = `${left}px`;
    this.planPopover.style.top = `${top}px`;
  }

  private makeFilterPill(label: string, active: boolean, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cat-pill";
    btn.classList.toggle("active", active);
    btn.textContent = label;
    btn.addEventListener("click", onClick);
    return btn;
  }

  private openInlineNewCategory(anchorBtn: HTMLButtonElement): void {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "cat-inline-input";
    input.placeholder = "分类名…";
    input.maxLength = MAX_CATEGORY_LENGTH;
    anchorBtn.replaceWith(input);
    input.focus();

    let finished = false;
    const done = (save: boolean) => {
      if (finished) return;
      finished = true;
      const val = input.value.trim();
      if (save && val) {
        const id = this.store.addCategory(val);
        if (id) this.selectedCategoryFilter = id;
      }
      this.render();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        done(true);
      } else if (e.key === "Escape") {
        e.stopPropagation();
        done(false);
      }
    });
    input.addEventListener("blur", () => done(true));
  }

  private startRenameCategory(pill: HTMLElement, id: string, current: string): void {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "cat-inline-input";
    input.value = current;
    input.maxLength = MAX_CATEGORY_LENGTH;
    pill.replaceWith(input);
    input.focus();
    input.select();

    let finished = false;
    const done = (save: boolean) => {
      if (finished) return;
      finished = true;
      if (save && input.value.trim()) this.store.renameCategory(id, input.value);
      this.render();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        done(true);
      } else if (e.key === "Escape") {
        e.stopPropagation();
        done(false);
      }
    });
    input.addEventListener("blur", () => done(true));
  }

  private startInlineEdit(el: HTMLElement, id: string, current: string): void {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "inline-edit";
    input.value = current;
    input.maxLength = MAX_TEXT_LENGTH;
    el.replaceWith(input);
    input.focus();
    input.select();

    let finished = false;
    const finish = (save: boolean) => {
      if (finished) return;
      finished = true;
      if (save) this.store.updateText(id, input.value);
      else this.render();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") finish(true);
      else if (e.key === "Escape") {
        e.stopPropagation();
        finish(false);
      }
    });
    input.addEventListener("blur", () => finish(true));
  }
}
