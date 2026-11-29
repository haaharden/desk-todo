// 待办、规划、子任务与习惯的核心业务逻辑。
// 与手机端 Phone ToDo 的 TodoRepository.kt 保持 100% 语义一致。

import {
  buildViewRows,
  matchesDayView,
  matchesMonthView,
  matchesWeekView,
  pastMonthRollovers,
  pastWeekRollovers,
  todayDayKey,
} from "./planner";
import {
  isPastCarryover,
  isTodayOnlyTodo,
  nextOccurrence,
  nextOccurrenceAfterComplete,
  sortPendingTodos,
} from "./reminder";
import type { Category, Habit, HabitFrequencyKind, Memo, PlanScope, Reminder, Todo, TodoData } from "./types";

const DATA_VERSION = 5;
export const MAX_TEXT_LENGTH = 500;
export const MAX_CATEGORY_LENGTH = 30;
export const MAX_HABIT_LENGTH = 60;
export const MAX_MEMO_LENGTH = 2000;

function newId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/** 详情/新建面板一次性提交的字段 */
export interface TodoPatch {
  text: string;
  categoryId: string | null;
  reminder: Reminder | null;
  strongAlert: boolean;
  pinned: boolean;
  planScope: PlanScope | null;
  planTarget: string | null;
}

export interface HabitPatch {
  name: string;
  frequencyKind: HabitFrequencyKind;
  weekdays: number[];
  weeklyTarget: number;
  reminderTime: string | null;
  color: string;
  archived?: boolean;
}

export class TodoStore {
  private todos: Todo[];
  private cats: Category[];
  private habitList: Habit[];
  private memoList: Memo[];
  private lastTidiedAt: number | null;
  private inboxFolded: boolean;
  private listeners: Array<() => void> = [];

  constructor(
    data: TodoData,
    private readonly persist: (data: TodoData) => Promise<void>,
  ) {
    this.cats = this.normalizeCategories(data.categories ?? []);
    this.inboxFolded = !!data.inboxCollapsed;
    const catIds = new Set(this.cats.filter((c) => !c.deletedAt).map((c) => c.id));
    this.todos = this.normalizeTodos(data.todos ?? [], catIds);
    this.habitList = this.normalizeHabits(data.habits ?? []);
    this.memoList = this.normalizeMemos(data.memos ?? []);
    this.lastTidiedAt = data.memoLastTidiedAt ?? null;

    let fixed = false;
    for (const t of this.todos) {
      if (t.deletedAt) continue;
      const r = t.reminder;
      if (r && r.nextAt === null && r.repeat.kind !== "none") {
        r.nextAt = nextOccurrence(r, Date.now());
        fixed = true;
      }
    }
    if (fixed || data.version !== DATA_VERSION) this.commit(false);
  }

  private normalizeCategories(list: Category[]): Category[] {
    return list.map((c) => ({
      ...c,
      collapsed: !!c.collapsed,
      updatedAt: c.updatedAt || Date.now(),
      deletedAt: c.deletedAt ?? null,
    }));
  }

  private normalizeTodos(list: Todo[], validCatIds: Set<string>): Todo[] {
    return list.map((t) => ({
      ...t,
      categoryId: t.categoryId && validCatIds.has(t.categoryId) ? t.categoryId : null,
      reminder: t.reminder ?? null,
      updatedAt: t.updatedAt || t.doneAt || t.createdAt,
      deletedAt: t.deletedAt ?? null,
      strongAlert: !!t.strongAlert,
      pinned: !!t.pinned,
      parentId: t.parentId ?? null,
      planScope: t.planScope ?? null,
      planTarget: t.planTarget ?? null,
    }));
  }

  private normalizeHabits(list: Habit[]): Habit[] {
    return list.map((h) => ({
      ...h,
      frequencyKind: h.frequencyKind || "daily",
      weekdays: Array.isArray(h.weekdays) ? [...new Set(h.weekdays)] : [],
      weeklyTarget: Math.min(7, Math.max(1, Math.floor(h.weeklyTarget || 3))),
      reminderTime: h.reminderTime ?? null,
      color: h.color || "pine",
      completedDates: [...new Set(h.completedDates ?? [])].sort(),
      checkUpdatedAt: { ...(h.checkUpdatedAt ?? {}) },
      archived: !!h.archived,
      createdAt: h.createdAt || Date.now(),
      updatedAt: h.updatedAt || h.createdAt || Date.now(),
      deletedAt: h.deletedAt ?? null,
    }));
  }

  private normalizeMemos(list: Memo[]): Memo[] {
    return list.map((m) => ({
      ...m,
      content: m.content ?? "",
      archived: !!m.archived,
      archivedAt: m.archivedAt ?? null,
      createdAt: m.createdAt || Date.now(),
      updatedAt: m.updatedAt || m.createdAt || Date.now(),
      deletedAt: m.deletedAt ?? null,
    }));
  }

  /** 用云端同步合并后的完整数据替换内存状态并刷新界面（不触发二次写盘/同步） */
  replaceFromSync(data: TodoData): void {
    this.cats = this.normalizeCategories(data.categories ?? []);
    const catIds = new Set(this.cats.filter((c) => !c.deletedAt).map((c) => c.id));
    this.todos = this.normalizeTodos(data.todos ?? [], catIds);
    this.habitList = this.normalizeHabits(data.habits ?? []);
    this.memoList = this.normalizeMemos(data.memos ?? []);
    this.lastTidiedAt = data.memoLastTidiedAt ?? null;
    this.listeners.forEach((fn) => fn());
  }

  subscribe(fn: () => void): void {
    this.listeners.push(fn);
  }

  // ---------------------------------------------------------------------------
  // 查询
  // ---------------------------------------------------------------------------

  get categories(): readonly Category[] {
    return this.cats.filter((c) => !c.deletedAt);
  }

  get activeTodos(): Todo[] {
    return this.todos.filter((t) => !t.deletedAt);
  }

  get activeCount(): number {
    return this.todos.filter((t) => !t.deletedAt && !t.done).length;
  }

  get allPending(): Todo[] {
    return sortPendingTodos(this.todos.filter((t) => !t.deletedAt && !t.done));
  }

  get pastCarryover(): Todo[] {
    const now = Date.now();
    return this.allPending.filter((t) => isPastCarryover(t, now));
  }

  get todayOnly(): Todo[] {
    const now = Date.now();
    return this.allPending.filter((t) => isTodayOnlyTodo(t, now));
  }

  /** 日视图：某一天（含今天或提前规划的未来某天） */
  dayViewData(targetDay: string, now = Date.now()) {
    const active = this.activeTodos;
    const today = todayDayKey(now);
    const carryover = targetDay === today ? this.pastCarryover : [];
    const matched = active.filter((t) => matchesDayView(t, targetDay, now));
    const pendingMatched = matched.filter((t) => !t.done);
    const doneMatched = matched.filter((t) => t.done);
    const pendingRows = buildViewRows(active, pendingMatched);
    const doneRows = buildViewRows(active, doneMatched);
    return {
      carryover,
      pendingRows,
      doneRows,
      pendingCount: carryover.length + pendingRows.topLevel.length,
    };
  }

  /** 周视图：某一周（继续显示该周内每一天的任务 + 跨周遗留提醒） */
  weekViewData(targetWeek: string, currentWeek: string) {
    const active = this.activeTodos;
    const rollovers = targetWeek === currentWeek ? pastWeekRollovers(active, currentWeek) : [];
    const matched = active.filter((t) => matchesWeekView(t, targetWeek));
    const pendingMatched = matched.filter((t) => !t.done);
    const doneMatched = matched.filter((t) => t.done);
    const pendingRows = buildViewRows(active, pendingMatched);
    const doneRows = buildViewRows(active, doneMatched);
    return {
      rollovers,
      pendingRows,
      doneRows,
      pendingCount: pendingRows.topLevel.length,
      totalCount: pendingRows.topLevel.length + doneRows.topLevel.length,
      doneCount: doneRows.topLevel.length,
    };
  }

  /** 月视图：某一月（继续显示该月内的周任务/日任务 + 跨月遗留提醒） */
  monthViewData(targetMonth: string, currentMonth: string) {
    const active = this.activeTodos;
    const rollovers = targetMonth === currentMonth ? pastMonthRollovers(active, currentMonth) : [];
    const matched = active.filter((t) => matchesMonthView(t, targetMonth));
    const pendingMatched = matched.filter((t) => !t.done);
    const doneMatched = matched.filter((t) => t.done);
    const pendingRows = buildViewRows(active, pendingMatched);
    const doneRows = buildViewRows(active, doneMatched);
    return {
      rollovers,
      pendingRows,
      doneRows,
      pendingCount: pendingRows.topLevel.length,
      totalCount: pendingRows.topLevel.length + doneRows.topLevel.length,
      doneCount: doneRows.topLevel.length,
    };
  }

  /** 待办池 / 全部视图 */
  backlogViewData(mode: "backlog" | "all", categoryFilter: string | null) {
    const active = this.activeTodos;
    const filtered = active.filter((t) => {
      if (mode === "backlog" && t.planScope !== "backlog") return false;
      if (categoryFilter === "__inbox__" && t.categoryId !== null) return false;
      if (categoryFilter !== null && categoryFilter !== "__inbox__" && t.categoryId !== categoryFilter) return false;
      return true;
    });
    const pendingRows = buildViewRows(active, filtered.filter((t) => !t.done));
    const doneList = filtered
      .filter((t) => t.done && !t.parentId)
      .sort((a, b) => (b.doneAt ?? b.updatedAt ?? 0) - (a.doneAt ?? a.updatedAt ?? 0));
    return { pendingRows, doneList };
  }

  get backlogPendingCount(): number {
    return this.todos.filter((t) => !t.deletedAt && !t.done && !t.parentId && t.planScope === "backlog").length;
  }

  subtasksOf(parentId: string): Todo[] {
    return this.todos
      .filter((t) => !t.deletedAt && t.parentId === parentId)
      .sort((a, b) => {
        if (a.done !== b.done) return Number(a.done) - Number(b.done);
        return a.createdAt - b.createdAt;
      });
  }

  get done(): Todo[] {
    return this.todos
      .filter((t) => !t.deletedAt && t.done)
      .sort((a, b) => (b.doneAt ?? b.updatedAt ?? 0) - (a.doneAt ?? a.updatedAt ?? 0));
  }

  find(id: string): Todo | undefined {
    return this.todos.find((t) => !t.deletedAt && t.id === id);
  }

  categoryName(id: string | null): string | null {
    if (!id) return null;
    return this.cats.find((c) => !c.deletedAt && c.id === id)?.name ?? null;
  }

  // ---------------------------------------------------------------------------
  // 习惯查询
  // ---------------------------------------------------------------------------

  get habits(): Habit[] {
    return this.habitList.filter((h) => !h.deletedAt && !h.archived);
  }

  get allHabits(): Habit[] {
    return this.habitList.filter((h) => !h.deletedAt);
  }

  findHabit(id: string): Habit | undefined {
    return this.habitList.find((h) => !h.deletedAt && h.id === id);
  }

  // ---------------------------------------------------------------------------
  // 碎碎念查询与收纳操作
  // ---------------------------------------------------------------------------

  get activeMemos(): Memo[] {
    return this.memoList
      .filter((m) => !m.deletedAt && !m.archived)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  get archivedMemos(): Memo[] {
    return this.memoList
      .filter((m) => !m.deletedAt && m.archived)
      .sort((a, b) => (b.archivedAt ?? b.updatedAt) - (a.archivedAt ?? a.updatedAt));
  }

  get memoLastTidiedAt(): number | null {
    return this.lastTidiedAt;
  }

  addMemo(content: string): Memo | null {
    const clean = content.trim().slice(0, MAX_MEMO_LENGTH);
    if (!clean) return null;
    const now = Date.now();
    const memo: Memo = {
      id: "mm_" + newId(),
      content: clean,
      archived: false,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    this.memoList.unshift(memo);
    this.commit();
    return memo;
  }

  updateMemo(id: string, content: string): void {
    const clean = content.trim().slice(0, MAX_MEMO_LENGTH);
    if (!clean) {
      this.removeMemo(id);
      return;
    }
    const m = this.memoList.find((x) => !x.deletedAt && x.id === id);
    if (!m || m.content === clean) return;
    m.content = clean;
    m.updatedAt = Date.now();
    this.commit();
  }

  /** 单条收纳（归档），同时更新最近收纳时间 */
  archiveMemo(id: string): void {
    const m = this.memoList.find((x) => !x.deletedAt && x.id === id);
    if (!m || m.archived) return;
    const now = Date.now();
    m.archived = true;
    m.archivedAt = now;
    m.updatedAt = now;
    this.lastTidiedAt = now;
    this.commit();
  }

  /** 恢复已收纳的碎碎念 */
  unarchiveMemo(id: string): void {
    const m = this.memoList.find((x) => !x.deletedAt && x.id === id);
    if (!m || !m.archived) return;
    const now = Date.now();
    m.archived = false;
    m.archivedAt = null;
    m.updatedAt = now;
    this.commit();
  }

  /** 一键收纳全部活跃碎碎念 */
  archiveAllActiveMemos(): number {
    const now = Date.now();
    let count = 0;
    for (const m of this.memoList) {
      if (!m.deletedAt && !m.archived) {
        m.archived = true;
        m.archivedAt = now;
        m.updatedAt = now;
        count++;
      }
    }
    if (count > 0) {
      this.lastTidiedAt = now;
      this.commit();
    }
    return count;
  }

  /** 把碎碎念转为待办，并自动收纳原条目 */
  convertMemoToTodo(id: string, scope: PlanScope = "backlog", target: string | null = null): Todo | null {
    const m = this.memoList.find((x) => !x.deletedAt && x.id === id);
    if (!m) return null;
    const created = this.add(m.content, null, null, false, false, scope, target, null);
    if (created && !m.archived) {
      const now = Date.now();
      m.archived = true;
      m.archivedAt = now;
      m.updatedAt = now;
      this.lastTidiedAt = now;
      this.commit();
    }
    return created;
  }

  removeMemo(id: string): void {
    const m = this.memoList.find((x) => !x.deletedAt && x.id === id);
    if (!m) return;
    const now = Date.now();
    m.deletedAt = now;
    m.updatedAt = now;
    this.commit();
  }

  clearArchivedMemos(): number {
    const now = Date.now();
    let count = 0;
    for (const m of this.memoList) {
      if (!m.deletedAt && m.archived) {
        m.deletedAt = now;
        m.updatedAt = now;
        count++;
      }
    }
    if (count > 0) this.commit();
    return count;
  }

  // ---------------------------------------------------------------------------
  // 待办 / 规划 / 子任务 增删改
  // ---------------------------------------------------------------------------

  add(
    text: string,
    categoryId: string | null,
    reminder: Reminder | null = null,
    strongAlert = false,
    pinned = false,
    planScope: PlanScope | null = null,
    planTarget: string | null = null,
    parentId: string | null = null,
  ): Todo | null {
    const clean = text.trim().slice(0, MAX_TEXT_LENGTH);
    if (!clean) return null;
    const cat = categoryId && this.cats.some((c) => !c.deletedAt && c.id === categoryId) ? categoryId : null;
    const now = Date.now();
    let finalRem: Reminder | null = null;
    if (reminder) {
      finalRem = { ...reminder, repeat: { ...reminder.repeat }, lastFiredAt: null };
      if (finalRem.nextAt === null) {
        finalRem.nextAt = nextOccurrence(finalRem, now - 1);
      }
    }

    // 严格两层约束：若目标父任务本身是子任务，则挂在其根父任务下
    let resolvedParentId: string | null = null;
    if (parentId) {
      const p = this.find(parentId);
      if (p) resolvedParentId = p.parentId ?? p.id;
    }

    const created: Todo = {
      id: newId(),
      text: clean,
      done: false,
      createdAt: now,
      doneAt: null,
      categoryId: cat,
      reminder: finalRem,
      updatedAt: now,
      deletedAt: null,
      strongAlert,
      pinned,
      parentId: resolvedParentId,
      planScope,
      planTarget: planScope === "backlog" ? null : planTarget,
    };

    // 新增未完成子任务时，若父任务已完成则重新打开
    if (resolvedParentId) {
      const parent = this.find(resolvedParentId);
      if (parent && parent.done) {
        parent.done = false;
        parent.doneAt = null;
        parent.updatedAt = now;
      }
    }

    this.todos.unshift(created);
    this.commit();
    return created;
  }

  addSubtask(
    parentId: string,
    text: string,
    planScope?: PlanScope | null,
    planTarget?: string | null,
  ): Todo | null {
    const parent = this.find(parentId);
    if (!parent) return null;
    const rootParent = parent.parentId ? this.find(parent.parentId) ?? parent : parent;
    const scope = planScope !== undefined ? planScope : rootParent.planScope ?? null;
    const target = planScope !== undefined ? (planTarget ?? null) : rootParent.planTarget ?? null;
    return this.add(text, rootParent.categoryId, null, false, false, scope, target, rootParent.id);
  }

  /** 快速修改单条任务的规划周期 */
  setPlan(id: string, scope: PlanScope, target: string | null): void {
    const t = this.find(id);
    if (!t) return;
    const nextTarget = scope === "backlog" ? null : target;
    if (t.planScope === scope && t.planTarget === nextTarget) return;
    t.planScope = scope;
    t.planTarget = nextTarget;
    t.updatedAt = Date.now();
    this.commit();
  }

  /** 批量顺延/退回（用于往日遗留、上周/上月未完成一键处理） */
  batchSetPlan(ids: readonly string[], scope: PlanScope, target: string | null): number {
    const idSet = new Set(ids);
    const now = Date.now();
    const nextTarget = scope === "backlog" ? null : target;
    let count = 0;
    for (const t of this.todos) {
      if (!t.deletedAt && idSet.has(t.id)) {
        t.planScope = scope;
        t.planTarget = nextTarget;
        // 顺延/退回时如果原本有已过期的一次性提醒，清除其红标避免继续卡在往日遗留
        if (t.reminder && t.reminder.repeat.kind === "none" && t.reminder.lastFiredAt != null) {
          t.reminder = null;
        }
        t.updatedAt = now;
        count++;
      }
    }
    if (count > 0) this.commit();
    return count;
  }

  /**
   * 切换完成状态（含两层子任务自动联动）：
   * - 活跃重复待办默认「完成本次」并推进到下一周期；
   * - 子任务全勾完 → 自动完成父任务；取消子任务 → 自动重新打开父任务；
   * - 勾选父任务 → 同步完成未完成的子任务。
   */
  toggle(id: string): {
    advancedNextAt: number | null;
    reminder: Reminder | null;
    autoCompletedParent?: string | null;
  } {
    const t = this.find(id);
    if (!t) return { advancedNextAt: null, reminder: null };
    const now = Date.now();
    if (!t.done && t.reminder && t.reminder.repeat.kind !== "none") {
      const nextAt = nextOccurrenceAfterComplete(t.reminder, now);
      if (nextAt !== null) {
        t.reminder.nextAt = nextAt;
        t.reminder.lastFiredAt = null;
        t.updatedAt = now;
        this.commit();
        return { advancedNextAt: nextAt, reminder: t.reminder };
      }
    }

    t.done = !t.done;
    t.doneAt = t.done ? now : null;
    if (t.done && t.reminder) {
      t.reminder.lastFiredAt = null;
    } else if (!t.done && t.reminder && t.reminder.nextAt === null && t.reminder.repeat.kind !== "none") {
      t.reminder.nextAt = nextOccurrence(t.reminder, now);
    }
    t.updatedAt = now;

    let autoCompletedParent: string | null = null;
    if (!t.parentId && t.done) {
      // 完成父任务时，同步勾选未完成的子任务
      for (const child of this.todos) {
        if (!child.deletedAt && child.parentId === t.id && !child.done) {
          child.done = true;
          child.doneAt = now;
          if (child.reminder) child.reminder.lastFiredAt = null;
          child.updatedAt = now;
        }
      }
    } else if (t.parentId) {
      const parent = this.find(t.parentId);
      if (parent) {
        const siblings = this.todos.filter((x) => !x.deletedAt && x.parentId === parent.id);
        if (t.done && siblings.length > 0 && siblings.every((x) => x.done) && !parent.done) {
          parent.done = true;
          parent.doneAt = now;
          if (parent.reminder) parent.reminder.lastFiredAt = null;
          parent.updatedAt = now;
          autoCompletedParent = parent.text;
        } else if (!t.done && parent.done) {
          parent.done = false;
          parent.doneAt = null;
          parent.updatedAt = now;
        }
      }
    }

    this.commit();
    return { advancedNextAt: null, reminder: t.reminder, autoCompletedParent };
  }

  finishPermanently(id: string): void {
    const t = this.find(id);
    if (!t) return;
    const now = Date.now();
    t.done = true;
    t.doneAt = now;
    if (t.reminder) t.reminder.lastFiredAt = null;
    t.updatedAt = now;
    this.commit();
  }

  updateText(id: string, text: string): void {
    const clean = text.trim().slice(0, MAX_TEXT_LENGTH);
    if (!clean) {
      this.remove(id);
      return;
    }
    const t = this.find(id);
    if (!t || t.text === clean) return;
    t.text = clean;
    t.updatedAt = Date.now();
    this.commit();
  }

  updateTodo(id: string, patch: TodoPatch, preserveExistingReminder = false): void {
    const t = this.find(id);
    if (!t) return;
    const clean = patch.text.trim().slice(0, MAX_TEXT_LENGTH);
    if (clean) t.text = clean;
    t.categoryId =
      patch.categoryId && this.cats.some((c) => !c.deletedAt && c.id === patch.categoryId) ? patch.categoryId : null;
    if (patch.reminder) {
      if (preserveExistingReminder) {
        t.reminder = { ...patch.reminder, repeat: { ...patch.reminder.repeat } };
      } else {
        const r: Reminder = { ...patch.reminder, repeat: { ...patch.reminder.repeat }, lastFiredAt: null };
        r.nextAt = nextOccurrence(r, Date.now() - 1);
        t.reminder = r;
      }
    } else {
      t.reminder = null;
    }
    t.strongAlert = patch.strongAlert;
    t.pinned = patch.pinned;
    t.planScope = patch.planScope;
    t.planTarget = patch.planScope === "backlog" ? null : patch.planTarget;
    t.updatedAt = Date.now();
    this.commit();
  }

  advanceReminder(id: string, firedAt: number): void {
    const t = this.find(id);
    const r = t?.reminder;
    if (!t || !r || r.nextAt !== firedAt) return;
    const now = Date.now();
    r.lastFiredAt = firedAt;
    r.nextAt = nextOccurrence(r, Math.max(now, firedAt));
    t.updatedAt = now;
    this.commit();
  }

  /** 软删除单条（若为父任务，连同子任务一起软删除） */
  remove(id: string): void {
    const t = this.find(id);
    if (!t) return;
    const now = Date.now();
    t.deletedAt = now;
    t.updatedAt = now;
    for (const child of this.todos) {
      if (!child.deletedAt && child.parentId === id) {
        child.deletedAt = now;
        child.updatedAt = now;
      }
    }
    this.commit();
  }

  clearDone(): void {
    const now = Date.now();
    let changed = false;
    for (const t of this.todos) {
      if (!t.deletedAt && t.done) {
        t.deletedAt = now;
        t.updatedAt = now;
        changed = true;
      }
    }
    if (changed) this.commit();
  }

  // ---------------------------------------------------------------------------
  // 习惯管理与打卡
  // ---------------------------------------------------------------------------

  addHabit(patch: HabitPatch): Habit | null {
    const name = patch.name.trim().slice(0, MAX_HABIT_LENGTH);
    if (!name) return null;
    const now = Date.now();
    const habit: Habit = {
      id: "hb_" + newId(),
      name,
      frequencyKind: patch.frequencyKind,
      weekdays: patch.frequencyKind === "weekdays" ? [...new Set(patch.weekdays)] : [],
      weeklyTarget: Math.min(7, Math.max(1, Math.floor(patch.weeklyTarget || 3))),
      reminderTime: patch.reminderTime || null,
      color: patch.color || "pine",
      completedDates: [],
      checkUpdatedAt: {},
      archived: false,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    this.habitList.push(habit);
    this.commit();
    return habit;
  }

  updateHabit(id: string, patch: HabitPatch): void {
    const h = this.findHabit(id);
    if (!h) return;
    const name = patch.name.trim().slice(0, MAX_HABIT_LENGTH);
    if (name) h.name = name;
    h.frequencyKind = patch.frequencyKind;
    h.weekdays = patch.frequencyKind === "weekdays" ? [...new Set(patch.weekdays)] : [];
    h.weeklyTarget = Math.min(7, Math.max(1, Math.floor(patch.weeklyTarget || 3)));
    h.reminderTime = patch.reminderTime || null;
    h.color = patch.color || "pine";
    if (patch.archived !== undefined) h.archived = patch.archived;
    h.updatedAt = Date.now();
    this.commit();
  }

  toggleHabitCheck(id: string, dayKey: string): boolean {
    const h = this.findHabit(id);
    if (!h) return false;
    const now = Date.now();
    const idx = h.completedDates.indexOf(dayKey);
    let nowDone: boolean;
    if (idx >= 0) {
      h.completedDates.splice(idx, 1);
      nowDone = false;
    } else {
      h.completedDates.push(dayKey);
      h.completedDates.sort();
      nowDone = true;
    }
    if (!h.checkUpdatedAt) h.checkUpdatedAt = {};
    h.checkUpdatedAt[dayKey] = now;
    h.updatedAt = now;
    this.commit();
    return nowDone;
  }

  toggleHabitArchive(id: string): void {
    const h = this.findHabit(id);
    if (!h) return;
    h.archived = !h.archived;
    h.updatedAt = Date.now();
    this.commit();
  }

  removeHabit(id: string): void {
    const h = this.findHabit(id);
    if (!h) return;
    const now = Date.now();
    h.deletedAt = now;
    h.updatedAt = now;
    this.commit();
  }

  // ---------------------------------------------------------------------------
  // 分类管理
  // ---------------------------------------------------------------------------

  addCategory(name: string): string | null {
    const clean = name.trim().slice(0, MAX_CATEGORY_LENGTH);
    if (!clean) return null;
    const id = newId();
    this.cats.push({ id, name: clean, collapsed: false, updatedAt: Date.now(), deletedAt: null });
    this.commit();
    return id;
  }

  renameCategory(id: string, name: string): void {
    const clean = name.trim().slice(0, MAX_CATEGORY_LENGTH);
    const c = this.cats.find((x) => !x.deletedAt && x.id === id);
    if (!c || !clean || c.name === clean) return;
    c.name = clean;
    c.updatedAt = Date.now();
    this.commit();
  }

  deleteCategory(id: string): void {
    const c = this.cats.find((x) => !x.deletedAt && x.id === id);
    if (!c) return;
    const now = Date.now();
    c.deletedAt = now;
    c.updatedAt = now;
    for (const t of this.todos) {
      if (!t.deletedAt && t.categoryId === id) {
        t.categoryId = null;
        t.updatedAt = now;
      }
    }
    this.commit();
  }

  countInCategory(id: string): number {
    return this.todos.filter((t) => !t.deletedAt && t.categoryId === id).length;
  }

  private commit(_triggerSync = true): void {
    this.listeners.forEach((fn) => fn());
    void this.persist({
      version: DATA_VERSION,
      categories: this.cats,
      inboxCollapsed: this.inboxFolded,
      todos: this.todos,
      habits: this.habitList,
      memos: this.memoList,
      memoLastTidiedAt: this.lastTidiedAt,
    });
  }
}
