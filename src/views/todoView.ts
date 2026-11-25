// 待办列表视图（与手机端 Phone ToDo 的 TodoScreen 1:1 对齐）。
// - 「今日」视图：往日遗留（左侧 2.5px 朱红竖轨 + 暖红纸面） + 今日（纯表面，已到点原位标红）
// - 「全部」视图：横向分类胶囊 + 统一排序列表 + 可折叠已完成
// - 顶部快捷添加自带默认定时胶囊（默认 +30分），回车直接带定时提醒入库

import { icons } from "../icons";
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
import { MAX_CATEGORY_LENGTH, MAX_TEXT_LENGTH, type TodoStore } from "../store";
import type { Reminder, Todo } from "../types";
import { $, toast } from "../ui";

export interface TodoViewOptions {
  getDefaultTimeZone: () => string;
  getShowDone: () => boolean;
  setShowDone: (show: boolean) => void;
  openEditor: (id: string) => void;
  openNewEditor: (defaultCategoryId: string | null) => void;
}

type ScopeTab = "today" | "all";
type QuickPresetMode = "30m" | "1h" | "tonight" | "tomorrow" | "none";

const PRESET_ORDER: readonly QuickPresetMode[] = ["30m", "1h", "tonight", "tomorrow", "none"];
const RING_MS = 30_000;

export class TodoView {
  private readonly tabTodayBtn = $<HTMLButtonElement>("tab-today");
  private readonly tabAllBtn = $<HTMLButtonElement>("tab-all");
  private readonly tabTodayCountEl = $("tab-today-count");
  private readonly tabAllCountEl = $("tab-all-count");
  private readonly form = $<HTMLFormElement>("add-form");
  private readonly input = $<HTMLInputElement>("new-todo");
  private readonly timePillBtn = $<HTMLButtonElement>("quick-time-pill");
  private readonly listRoot = $("list-root");
  private readonly doneSection = $("done-section");
  private readonly doneToggle = $<HTMLButtonElement>("done-toggle");
  private readonly clearDoneBtn = $<HTMLButtonElement>("clear-done");
  private readonly doneList = $<HTMLUListElement>("done-list");

  private currentTab: ScopeTab = "today";
  private selectedCategoryFilter: string | null = null; // null=全部, "__inbox__"=收集箱, else=categoryId
  private quickPreset: QuickPresetMode = "30m";
  private ringing = new Map<string, number>();

  constructor(
    private readonly store: TodoStore,
    private readonly opts: TodoViewOptions,
  ) {
    // 顶部「新建详情」按钮
    $("btn-new-detail").innerHTML = icons.plus;
    $("btn-new-detail").addEventListener("click", () => {
      const cat =
        this.selectedCategoryFilter === null || this.selectedCategoryFilter === "__inbox__"
          ? null
          : this.selectedCategoryFilter;
      this.opts.openNewEditor(cat);
    });

    // 今日 <-> 全部 切换
    this.tabTodayBtn.addEventListener("click", () => {
      this.currentTab = "today";
      this.render();
    });
    this.tabAllBtn.addEventListener("click", () => {
      this.currentTab = "all";
      this.render();
    });

    // 快捷定时胶囊：点一下循环切换默认提醒时间
    this.timePillBtn.addEventListener("click", () => {
      const idx = PRESET_ORDER.indexOf(this.quickPreset);
      this.quickPreset = PRESET_ORDER[(idx + 1) % PRESET_ORDER.length];
      this.updateQuickTimePill();
      this.input.focus();
    });

    // 回车快速添加：默认自带定时提醒，无需点开关
    this.form.addEventListener("submit", (e) => {
      e.preventDefault();
      const text = this.input.value.trim();
      if (!text) return;
      const cat =
        this.currentTab === "all" &&
        this.selectedCategoryFilter !== null &&
        this.selectedCategoryFilter !== "__inbox__"
          ? this.selectedCategoryFilter
          : null;
      const rem = this.buildQuickPresetReminder();
      this.store.add(text, cat, rem, false, false);
      this.input.value = "";
      this.updateQuickTimePill();
    });

    this.input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        this.input.value = "";
        this.input.blur();
      }
    });

    this.doneToggle.addEventListener("click", () => this.opts.setShowDone(!this.opts.getShowDone()));
    this.clearDoneBtn.addEventListener("click", () => {
      const n = this.store.done.length;
      if (n > 0 && window.confirm(`清空 ${n} 条已完成的待办？`)) this.store.clearDone();
    });

    this.store.subscribe(() => this.render());

    // 每 30 秒静默刷新一次界面：保证到点瞬间翻红、跨零点自动转入「往日遗留」
    window.setInterval(() => {
      this.updateQuickTimePill();
      this.render();
    }, 30_000);

    this.updateQuickTimePill();
    this.render();
  }

  focusInput(): void {
    this.updateQuickTimePill();
    this.input.focus();
    this.input.select();
  }

  ring(id: string): void {
    window.clearTimeout(this.ringing.get(id));
    this.ringing.set(
      id,
      window.setTimeout(() => {
        this.ringing.delete(id);
        this.render();
      }, RING_MS),
    );
    this.render();
  }

  private buildQuickPresetReminder(): Reminder | null {
    const tz = this.opts.getDefaultTimeZone();
    switch (this.quickPreset) {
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
    const rem = this.buildQuickPresetReminder();
    this.timePillBtn.classList.toggle("is-none", rem === null);
    if (rem === null) {
      this.timePillBtn.innerHTML = `<span>不提醒</span>`;
      return;
    }
    const label =
      this.quickPreset === "tonight"
        ? "今晚 20:00"
        : this.quickPreset === "tomorrow"
          ? "明早 09:00"
          : rem.time;
    this.timePillBtn.innerHTML = `${icons.bell}<span>${label}</span>`;
  }

  // ---------------------------------------------------------------------------
  // 渲染
  // ---------------------------------------------------------------------------

  render(): void {
    const now = Date.now();
    this.updateQuickTimePill();

    const cats = this.store.categories;
    if (
      this.selectedCategoryFilter !== null &&
      this.selectedCategoryFilter !== "__inbox__" &&
      !cats.some((c) => c.id === this.selectedCategoryFilter)
    ) {
      this.selectedCategoryFilter = null;
    }

    const pastCarryover = this.store.pastCarryover;
    const todayOnly = this.store.todayOnly;
    const allPending = this.store.allPending;
    const todayTotal = pastCarryover.length + todayOnly.length;

    this.tabTodayCountEl.textContent = String(todayTotal);
    this.tabAllCountEl.textContent = String(allPending.length);
    this.tabTodayBtn.classList.toggle("active", this.currentTab === "today");
    this.tabAllBtn.classList.toggle("active", this.currentTab === "all");

    if (this.currentTab === "today") {
      this.renderTodayTab(pastCarryover, todayOnly, allPending.length, now);
      this.doneSection.classList.add("hidden");
    } else {
      this.renderAllTab(now);
    }
  }

  private renderTodayTab(pastCarryover: Todo[], todayOnly: Todo[], allPendingCount: number, now: number): void {
    const frag = document.createDocumentFragment();

    // Zone 1: 往日遗留（左侧 2.5px 朱红竖轨 + 极微弱暖红纸面）
    if (pastCarryover.length > 0) {
      const zone = document.createElement("section");
      zone.className = "zone";

      const head = document.createElement("div");
      head.className = "zone-header is-carryover";
      head.innerHTML = `<span class="zone-dot"></span><span class="zone-title">往日遗留</span><span class="zone-count">${pastCarryover.length}</span>`;
      zone.append(head);

      const sheet = document.createElement("ul");
      sheet.className = "list paper-sheet carryover";
      sheet.append(...pastCarryover.map((t) => this.renderItem(t, true, now)));
      zone.append(sheet);
      frag.append(zone);
    }

    // Zone 2: 今日
    const todayZone = document.createElement("section");
    todayZone.className = "zone";
    if (pastCarryover.length > 0) {
      const head = document.createElement("div");
      head.className = "zone-header is-today";
      head.innerHTML = `<span class="zone-dot"></span><span class="zone-title">今日</span><span class="zone-count">${todayOnly.length}</span>`;
      todayZone.append(head);
    }

    if (todayOnly.length === 0) {
      const empty = document.createElement("div");
      empty.className = "paper-sheet empty-box";
      const title = document.createElement("div");
      title.className = "empty-title";
      title.textContent = pastCarryover.length > 0 ? "今日暂无新增到期事项" : "今日待办已清空";
      empty.append(title);

      if (pastCarryover.length === 0 && allPendingCount > 0) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "link-btn accent active-only";
        btn.textContent = `查看全部 ${allPendingCount} 项待办 →`;
        btn.addEventListener("click", () => {
          this.currentTab = "all";
          this.render();
        });
        empty.append(btn);
      }
      todayZone.append(empty);
    } else {
      const sheet = document.createElement("ul");
      sheet.className = "list paper-sheet";
      sheet.append(...todayOnly.map((t) => this.renderItem(t, true, now)));
      todayZone.append(sheet);
    }

    frag.append(todayZone);
    this.listRoot.replaceChildren(frag);
  }

  private renderAllTab(now: number): void {
    const frag = document.createDocumentFragment();
    const cats = this.store.categories;

    // 分类胶囊条
    const strip = document.createElement("div");
    strip.className = "cat-strip";
    strip.append(
      this.renderCategoryPill(null, "全部"),
      this.renderCategoryPill("__inbox__", "收集箱"),
      ...cats.map((c) => this.renderCategoryPill(c.id, c.name)),
    );

    const addCatBtn = document.createElement("button");
    addCatBtn.type = "button";
    addCatBtn.className = "cat-pill cat-add active-only";
    addCatBtn.innerHTML = `${icons.plus}<span>分类</span>`;
    addCatBtn.addEventListener("click", () => this.startInlineNewCategory(addCatBtn));
    strip.append(addCatBtn);
    frag.append(strip);

    // 未完成列表
    const pending = this.store.pendingByFilter(this.selectedCategoryFilter);
    if (pending.length === 0) {
      const empty = document.createElement("div");
      empty.className = "paper-sheet empty-box";
      empty.innerHTML = `<div class="empty-title">暂无未完成待办</div>`;
      frag.append(empty);
    } else {
      const sheet = document.createElement("ul");
      sheet.className = "list paper-sheet";
      const showCat = this.selectedCategoryFilter === null;
      sheet.append(...pending.map((t) => this.renderItem(t, showCat, now)));
      frag.append(sheet);
    }

    this.listRoot.replaceChildren(frag);

    // 已完成折叠区
    const done = this.store.doneByFilter(this.selectedCategoryFilter);
    const showDone = this.opts.getShowDone();
    this.doneSection.classList.toggle("hidden", done.length === 0);
    this.doneToggle.textContent = `已完成 ${done.length} ${showDone ? "▾" : "▸"}`;
    this.doneList.classList.toggle("hidden", !showDone);
    this.doneList.replaceChildren(...(showDone ? done.slice(0, 60).map((t) => this.renderItem(t, false, now)) : []));
  }

  private renderCategoryPill(filterValue: string | null, label: string): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cat-pill";
    btn.classList.toggle("active", this.selectedCategoryFilter === filterValue);
    btn.textContent = label;
    btn.addEventListener("click", () => {
      this.selectedCategoryFilter = filterValue;
      this.render();
    });
    // 右键自定义分类原地行内重命名（清空回车则删除）
    if (filterValue !== null && filterValue !== "__inbox__") {
      btn.title = "点击筛选 · 右键行内重命名（清空回车删除）";
      btn.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        this.startInlineManageCategory(btn, filterValue, label);
      });
    }
    return btn;
  }

  private renderItem(t: Todo, showCategoryName: boolean, now: number): HTMLLIElement {
    const li = document.createElement("li");
    li.className = "item";
    const isPast = !t.done && isPastCarryover(t, now);
    const isFiredRed = !t.done && (isPast || (t.reminder !== null && isFiredOrOverdue(t.reminder, now)));

    li.classList.toggle("is-done", t.done);
    li.classList.toggle("is-red", isFiredRed);
    li.classList.toggle("is-pinned", !t.done && !!t.pinned);
    li.classList.toggle("ringing", this.ringing.has(t.id));

    // 勾选圆环
    const isRecurringActive = !t.done && t.reminder !== null && t.reminder.repeat.kind !== "none";
    const check = document.createElement("button");
    check.type = "button";
    check.className = "check";
    check.title = t.done ? "标记为未完成" : isRecurringActive ? "完成本次并推进到下一次" : "标记为完成";
    check.innerHTML = icons.check;
    check.addEventListener("click", (e) => {
      e.stopPropagation();
      const res = this.store.toggle(t.id);
      if (res.advancedNextAt !== null && res.reminder) {
        toast(`已完成本次 · 下次 ${formatIn(res.advancedNextAt, res.reminder.timeZone)}`, 2600);
      }
    });

    // 主体
    const body = document.createElement("div");
    body.className = "body";

    const titleRow = document.createElement("div");
    titleRow.className = "title-row";
    if (t.pinned && !t.done) {
      const pinDot = document.createElement("span");
      pinDot.className = "pin-dot";
      pinDot.title = "置顶";
      titleRow.append(pinDot);
    }

    const text = document.createElement("span");
    text.className = "text";
    text.textContent = t.text;
    text.title = "双击改文字 · 点击右侧按钮编辑详情";
    text.addEventListener("dblclick", (e) => {
      e.stopPropagation();
      this.startInlineEdit(text, t);
    });
    titleRow.append(text);
    body.append(titleRow);

    // 元信息行（提醒时间 / 往日未完成天数 / 分类名）
    const catName = showCategoryName ? this.store.categoryName(t.categoryId) : null;
    const pastUnscheduled = isPast && t.reminder === null ? pastUnscheduledLabel(t, now) : null;

    if (t.reminder !== null || pastUnscheduled !== null || catName !== null) {
      const meta = document.createElement("div");
      meta.className = "meta";

      if (t.reminder !== null) {
        const remSpan = document.createElement("span");
        remSpan.className = "meta-time";
        remSpan.classList.toggle("is-red", isFiredRed);
        remSpan.innerHTML = t.strongAlert ? icons.alarm : icons.bell;
        remSpan.append(reminderSummary(t.reminder));
        const hint = localHint(displayEpochMs(t.reminder), t.reminder.timeZone);
        if (hint) remSpan.title = hint;
        meta.append(remSpan);
      } else if (pastUnscheduled !== null) {
        const ageSpan = document.createElement("span");
        ageSpan.className = "meta-time is-red";
        ageSpan.textContent = pastUnscheduled;
        meta.append(ageSpan);
      }

      if (catName !== null) {
        const catSpan = document.createElement("span");
        catSpan.className = "meta-cat";
        catSpan.textContent = catName;
        meta.append(catSpan);
      }
      body.append(meta);
    }

    // 悬停动作（编辑详情 / 删除）
    const detailBtn = iconButton(icons.edit, "编辑定时与详情", () => this.opts.openEditor(t.id), "item-btn");
    const delBtn = iconButton(icons.close, "删除", () => this.store.remove(t.id), "item-btn danger-hover");

    li.append(check, body, detailBtn, delBtn);
    return li;
  }

  private startInlineEdit(textEl: HTMLSpanElement, t: Todo): void {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "edit-input";
    input.value = t.text;
    input.maxLength = MAX_TEXT_LENGTH;
    textEl.replaceWith(input);
    input.focus();
    input.select();

    let finished = false;
    const done = (save: boolean) => {
      if (finished) return;
      finished = true;
      if (save) this.store.updateText(t.id, input.value);
      this.render();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") done(true);
      if (e.key === "Escape") {
        e.stopPropagation();
        done(false);
      }
    });
    input.addEventListener("blur", () => done(true));
  }

  private startInlineNewCategory(triggerBtn: HTMLButtonElement): void {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "cat-inline-input";
    input.placeholder = "新分类，回车";
    input.maxLength = MAX_CATEGORY_LENGTH;
    triggerBtn.replaceWith(input);
    input.focus();

    let finished = false;
    const finish = (save: boolean) => {
      if (finished) return;
      finished = true;
      const name = input.value.trim().slice(0, MAX_CATEGORY_LENGTH);
      if (save && name) {
        const id = this.store.addCategory(name);
        if (id) this.selectedCategoryFilter = id;
      }
      this.render();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") finish(true);
      if (e.key === "Escape") {
        e.stopPropagation();
        finish(false);
      }
    });
    input.addEventListener("blur", () => finish(true));
  }

  private startInlineManageCategory(pillBtn: HTMLButtonElement, catId: string, currentName: string): void {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "cat-inline-input";
    input.value = currentName;
    input.placeholder = "清空回车删除";
    input.maxLength = MAX_CATEGORY_LENGTH;
    pillBtn.replaceWith(input);
    input.focus();
    input.select();

    let finished = false;
    const finish = (save: boolean) => {
      if (finished) return;
      finished = true;
      if (save) {
        const trimmed = input.value.trim().slice(0, MAX_CATEGORY_LENGTH);
        if (!trimmed) {
          const n = this.store.countInCategory(catId);
          const msg = n > 0 ? `删除分类「${currentName}」？其中的 ${n} 条待办将移入收集箱。` : `删除分类「${currentName}」？`;
          if (window.confirm(msg)) {
            this.store.deleteCategory(catId);
            if (this.selectedCategoryFilter === catId) this.selectedCategoryFilter = null;
          }
        } else if (trimmed !== currentName) {
          this.store.renameCategory(catId, trimmed);
        }
      }
      this.render();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") finish(true);
      if (e.key === "Escape") {
        e.stopPropagation();
        finish(false);
      }
    });
    input.addEventListener("blur", () => finish(true));
  }
}

function iconButton(svg: string, title: string, onClick: () => void, extraClass = ""): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = `icon-btn small ${extraClass}`.trim();
  b.title = title;
  b.innerHTML = svg;
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    onClick();
  });
  return b;
}
