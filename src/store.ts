// 待办业务逻辑：待办的增删改、勾选、分类、提醒推进与今日/往日筛选。
// 与手机端 Phone ToDo 的 TodoRepository.kt 保持完全一致的数据语义。

import {
  isPastCarryover,
  isTodayOnlyTodo,
  nextOccurrence,
  nextOccurrenceAfterComplete,
  sortPendingTodos,
} from "./reminder";
import type { Category, Reminder, Todo, TodoData } from "./types";

const DATA_VERSION = 3;
export const MAX_TEXT_LENGTH = 500;
export const MAX_CATEGORY_LENGTH = 30;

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
}

export class TodoStore {
  private todos: Todo[];
  private cats: Category[];
  private inboxFolded: boolean;
  private listeners: Array<() => void> = [];

  constructor(
    data: TodoData,
    private readonly persist: (data: TodoData) => Promise<void>,
  ) {
    this.cats = (data.categories ?? []).map((c) => ({
      ...c,
      collapsed: !!c.collapsed,
      updatedAt: c.updatedAt || Date.now(),
      deletedAt: c.deletedAt ?? null,
    }));
    this.inboxFolded = !!data.inboxCollapsed;
    const catIds = new Set(this.cats.filter((c) => !c.deletedAt).map((c) => c.id));
    this.todos = (data.todos ?? []).map((t) => ({
      ...t,
      categoryId: t.categoryId && catIds.has(t.categoryId) ? t.categoryId : null,
      reminder: t.reminder ?? null,
      updatedAt: t.updatedAt || t.doneAt || t.createdAt,
      deletedAt: t.deletedAt ?? null,
      strongAlert: !!t.strongAlert,
      pinned: !!t.pinned,
    }));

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

  /** 用云端同步合并后的完整数据替换内存状态并刷新界面（不触发二次写盘/同步） */
  replaceFromSync(data: TodoData): void {
    this.cats = (data.categories ?? []).map((c) => ({
      ...c,
      collapsed: !!c.collapsed,
      updatedAt: c.updatedAt || Date.now(),
      deletedAt: c.deletedAt ?? null,
    }));
    const catIds = new Set(this.cats.filter((c) => !c.deletedAt).map((c) => c.id));
    this.todos = (data.todos ?? []).map((t) => ({
      ...t,
      categoryId: t.categoryId && catIds.has(t.categoryId) ? t.categoryId : null,
      reminder: t.reminder ?? null,
      updatedAt: t.updatedAt || t.doneAt || t.createdAt,
      deletedAt: t.deletedAt ?? null,
      strongAlert: !!t.strongAlert,
      pinned: !!t.pinned,
    }));
    this.listeners.forEach((fn) => fn());
  }

  subscribe(fn: () => void): void {
    this.listeners.push(fn);
  }

  // ---------------------------------------------------------------------------
  // 查询（与手机端 TodoScreen 保持 1:1 一致）
  // ---------------------------------------------------------------------------

  get categories(): readonly Category[] {
    return this.cats.filter((c) => !c.deletedAt);
  }

  get activeCount(): number {
    return this.todos.filter((t) => !t.deletedAt && !t.done).length;
  }

  /** 所有未完成待办（按统一规则排序） */
  get allPending(): Todo[] {
    return sortPendingTodos(this.todos.filter((t) => !t.deletedAt && !t.done));
  }

  /** 往日遗留（今天之前仍未完成） */
  get pastCarryover(): Todo[] {
    const now = Date.now();
    return this.allPending.filter((t) => isPastCarryover(t, now));
  }

  /** 今日待办（仅限今日） */
  get todayOnly(): Todo[] {
    const now = Date.now();
    return this.allPending.filter((t) => isTodayOnlyTodo(t, now));
  }

  /** 按分类筛选的未完成待办：filter=null 全部，filter="__inbox__" 收集箱，其余为分类 id */
  pendingByFilter(filter: string | null): Todo[] {
    const list = this.allPending;
    if (filter === null) return list;
    if (filter === "__inbox__") return list.filter((t) => t.categoryId === null);
    return list.filter((t) => t.categoryId === filter);
  }

  /** 按分类筛选的已完成待办 */
  doneByFilter(filter: string | null): Todo[] {
    return this.todos
      .filter((t) => {
        if (t.deletedAt || !t.done) return false;
        if (filter === null) return true;
        if (filter === "__inbox__") return t.categoryId === null;
        return t.categoryId === filter;
      })
      .sort((a, b) => (b.doneAt ?? b.updatedAt ?? 0) - (a.doneAt ?? a.updatedAt ?? 0));
  }

  get done(): Todo[] {
    return this.doneByFilter(null);
  }

  find(id: string): Todo | undefined {
    return this.todos.find((t) => !t.deletedAt && t.id === id);
  }

  categoryName(id: string | null): string | null {
    if (!id) return null;
    return this.cats.find((c) => !c.deletedAt && c.id === id)?.name ?? null;
  }

  // ---------------------------------------------------------------------------
  // 待办增删改
  // ---------------------------------------------------------------------------

  /** 新建待办（默认支持带入定时提醒、强提醒与置顶） */
  add(
    text: string,
    categoryId: string | null,
    reminder: Reminder | null = null,
    strongAlert = false,
    pinned = false,
  ): void {
    const clean = text.trim().slice(0, MAX_TEXT_LENGTH);
    if (!clean) return;
    const cat = categoryId && this.cats.some((c) => !c.deletedAt && c.id === categoryId) ? categoryId : null;
    const now = Date.now();
    let finalRem: Reminder | null = null;
    if (reminder) {
      finalRem = { ...reminder, repeat: { ...reminder.repeat }, lastFiredAt: null };
      if (finalRem.nextAt === null) {
        finalRem.nextAt = nextOccurrence(finalRem, now - 1);
      }
    }
    this.todos.unshift({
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
    });
    this.commit();
  }

  /**
   * 切换完成状态：
   * - 活跃重复待办默认「完成本次」：清除红标并推进到下一次周期，不结束重复。
   * - 普通待办（或取消已完成）：正常切换 done 状态。
   */
  toggle(id: string): { advancedNextAt: number | null; reminder: Reminder | null } {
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
    this.commit();
    return { advancedNextAt: null, reminder: t.reminder };
  }

  /** 彻底完成待办（用于重复待办「结束重复」） */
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

  /** 行内修改文字；改成空白等于删除 */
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

  /** 详情面板保存：一次性修改内容、分类、提醒、强提醒、置顶 */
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
    t.updatedAt = Date.now();
    this.commit();
  }

  /**
   * 提醒触发后推进：写入 lastFiredAt（与手机端对齐，保持原位持续标红直到勾选）并计算下一次 nextAt。
   */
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

  /** 软删除单条（同步安全） */
  remove(id: string): void {
    const t = this.find(id);
    if (!t) return;
    const now = Date.now();
    t.deletedAt = now;
    t.updatedAt = now;
    this.commit();
  }

  /** 清空已完成（软删除） */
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
    });
  }
}
