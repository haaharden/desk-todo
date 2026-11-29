// 规划周期、两层子任务归属与每日/弹性习惯核心计算引擎。
// 与手机端 Phone ToDo 的 PlannerEngine.kt 保持 100% 语义一致。

import { displayEpochMs, isFiredOrOverdue, isPastCarryover, sortPendingTodos } from "./reminder";
import type { Habit, Memo, PlanScope, Todo } from "./types";

const WEEKDAY_NAMES = ["日", "一", "二", "三", "四", "五", "六"];
const pad2 = (n: number) => String(n).padStart(2, "0");

// ---------------------------------------------------------------------------
// 日 / 周(ISO) / 月 周期标识与导航
// ---------------------------------------------------------------------------

export function formatDayKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function todayDayKey(now = Date.now()): string {
  return formatDayKey(new Date(now));
}

export function localDayKeyOfMs(epochMs: number): string {
  return formatDayKey(new Date(epochMs));
}

export function parseDayKey(dayKey: string): Date {
  const [y, m, d] = dayKey.split("-").map(Number);
  return new Date(y || 2026, (m || 1) - 1, d || 1, 12, 0, 0, 0);
}

export function shiftDayKey(dayKey: string, deltaDays: number): string {
  const dt = parseDayKey(dayKey);
  dt.setDate(dt.getDate() + deltaDays);
  return formatDayKey(dt);
}

export function weekdayOfDayKey(dayKey: string): number {
  return parseDayKey(dayKey).getDay(); // 0=Sun .. 6=Sat
}

/** ISO-8601 周标识（周一为一周第一天），例如 "2026-W48" */
export function weekKeyOfDay(dayKey: string): string {
  const dt = parseDayKey(dayKey);
  const utc = new Date(Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate()));
  const dayNum = utc.getUTCDay() || 7; // Mon=1 .. Sun=7
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum); // move to Thursday of ISO week
  const isoYear = utc.getUTCFullYear();
  const yearStart = new Date(Date.UTC(isoYear, 0, 1));
  const weekNo = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${isoYear}-W${pad2(weekNo)}`;
}

/** 计算某个 ISO 周的周一、周四与周日 dayKey */
export function weekDateRange(weekKey: string): { startDay: string; endDay: string; thursdayDay: string } {
  const match = /^(\d{4})-W(\d{2})$/.exec(weekKey);
  if (!match) return weekDateRange(weekKeyOfDay(todayDayKey()));
  const isoYear = Number(match[1]);
  const weekNo = Number(match[2]);
  const jan4 = new Date(Date.UTC(isoYear, 0, 4));
  const jan4Dow = jan4.getUTCDay() || 7;
  const week1Mon = new Date(jan4.getTime() - (jan4Dow - 1) * 86_400_000);
  const mon = new Date(week1Mon.getTime() + (weekNo - 1) * 7 * 86_400_000);
  const thu = new Date(mon.getTime() + 3 * 86_400_000);
  const sun = new Date(mon.getTime() + 6 * 86_400_000);
  const fmtUtc = (u: Date) => `${u.getUTCFullYear()}-${pad2(u.getUTCMonth() + 1)}-${pad2(u.getUTCDate())}`;
  return { startDay: fmtUtc(mon), endDay: fmtUtc(sun), thursdayDay: fmtUtc(thu) };
}

export function shiftWeekKey(weekKey: string, deltaWeeks: number): string {
  const { startDay } = weekDateRange(weekKey);
  return weekKeyOfDay(shiftDayKey(startDay, deltaWeeks * 7));
}

export function monthKeyOfDay(dayKey: string): string {
  return dayKey.slice(0, 7);
}

/** ISO 周归属月份（以该周周四所在月份为准，唯一归属无重复） */
export function monthKeyOfWeek(weekKey: string): string {
  return monthKeyOfDay(weekDateRange(weekKey).thursdayDay);
}

export function shiftMonthKey(monthKey: string, deltaMonths: number): string {
  const [y, m] = monthKey.split("-").map(Number);
  const dt = new Date(y || 2026, (m || 1) - 1 + deltaMonths, 1, 12, 0, 0, 0);
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}`;
}

export function daysOfWeek(weekKey: string): string[] {
  const { startDay } = weekDateRange(weekKey);
  return Array.from({ length: 7 }, (_, i) => shiftDayKey(startDay, i));
}

// ---------------------------------------------------------------------------
// 友好文案
// ---------------------------------------------------------------------------

export function formatDayHeader(dayKey: string, todayKey: string): { title: string; subtitle: string } {
  const dt = parseDayKey(dayKey);
  const wd = WEEKDAY_NAMES[dt.getDay()];
  const full = `${dt.getMonth() + 1}月${dt.getDate()}日 周${wd}`;
  const diff = Math.round((parseDayKey(dayKey).getTime() - parseDayKey(todayKey).getTime()) / 86_400_000);
  if (diff === 0) return { title: "今天", subtitle: full };
  if (diff === 1) return { title: "明天", subtitle: full };
  if (diff === 2) return { title: "后天", subtitle: full };
  if (diff === -1) return { title: "昨天", subtitle: full };
  const yr = dt.getFullYear() !== parseDayKey(todayKey).getFullYear() ? `${dt.getFullYear()}年` : "";
  return { title: `${yr}${dt.getMonth() + 1}月${dt.getDate()}日`, subtitle: `周${wd}` };
}

export function formatWeekHeader(weekKey: string, todayKey: string): { title: string; subtitle: string } {
  const curWeek = weekKeyOfDay(todayKey);
  const nextWeek = shiftWeekKey(curWeek, 1);
  const prevWeek = shiftWeekKey(curWeek, -1);
  const { startDay, endDay } = weekDateRange(weekKey);
  const s = parseDayKey(startDay);
  const e = parseDayKey(endDay);
  const range = `${s.getMonth() + 1}/${s.getDate()} – ${e.getMonth() + 1}/${e.getDate()}`;
  const weekNum = Number(weekKey.split("-W")[1] || 1);
  if (weekKey === curWeek) return { title: "本周", subtitle: range };
  if (weekKey === nextWeek) return { title: "下周", subtitle: range };
  if (weekKey === prevWeek) return { title: "上周", subtitle: range };
  return { title: `第 ${weekNum} 周`, subtitle: range };
}

export function formatMonthHeader(monthKey: string, todayKey: string): { title: string; subtitle: string } {
  const curMonth = monthKeyOfDay(todayKey);
  const nextMonth = shiftMonthKey(curMonth, 1);
  const prevMonth = shiftMonthKey(curMonth, -1);
  const [y, m] = monthKey.split("-").map(Number);
  const label = `${y}年${m}月`;
  if (monthKey === curMonth) return { title: "本月", subtitle: label };
  if (monthKey === nextMonth) return { title: "下月", subtitle: label };
  if (monthKey === prevMonth) return { title: "上月", subtitle: label };
  return { title: `${m}月`, subtitle: `${y}年` };
}

/** 单条任务的紧凑排期标签（如 "今天"、"明天"、"周四"、"本周"、"12月"、"待办"） */
export function planBadgeLabel(todo: Todo, todayKey: string): string | null {
  const scope = todo.planScope;
  const target = todo.planTarget;
  if (!scope || scope === "backlog") return null;

  if (scope === "day" && target) {
    const diff = Math.round((parseDayKey(target).getTime() - parseDayKey(todayKey).getTime()) / 86_400_000);
    if (diff === 0) return "今天";
    if (diff === 1) return "明天";
    if (diff === -1) return "昨天";
    if (weekKeyOfDay(target) === weekKeyOfDay(todayKey)) {
      return `周${WEEKDAY_NAMES[weekdayOfDayKey(target)]}`;
    }
    const dt = parseDayKey(target);
    return `${dt.getMonth() + 1}/${dt.getDate()}`;
  }
  if (scope === "week" && target) {
    const curW = weekKeyOfDay(todayKey);
    if (target === curW) return "本周";
    if (target === shiftWeekKey(curW, 1)) return "下周";
    if (target === shiftWeekKey(curW, -1)) return "上周";
    return `第${Number(target.split("-W")[1] || 1)}周`;
  }
  if (scope === "month" && target) {
    const curM = monthKeyOfDay(todayKey);
    if (target === curM) return "本月";
    if (target === shiftMonthKey(curM, 1)) return "下月";
    if (target === shiftMonthKey(curM, -1)) return "上月";
    const [, m] = target.split("-").map(Number);
    return `${m}月`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// 任务与视图归属（支持“继续显示”向上聚合 + 跨周期未完检测）
// ---------------------------------------------------------------------------

/** 该待办在日历上对应的具体某一天（用于日/周/月聚合） */
export function effectiveDayKey(todo: Todo): string | null {
  if (todo.planScope === "day" && todo.planTarget) return todo.planTarget;
  if (todo.reminder) return localDayKeyOfMs(displayEpochMs(todo.reminder));
  if (!todo.planScope) return localDayKeyOfMs(todo.createdAt);
  return null;
}

/** 属于某一天视图的待办（不含今天视角下的往日遗留） */
export function matchesDayView(todo: Todo, targetDay: string, now = Date.now()): boolean {
  if (todo.deletedAt != null) return false;
  const today = todayDayKey(now);
  if (targetDay === today && !todo.done && isPastCarryover(todo, now)) return false;

  if (todo.reminder) {
    const remDay = localDayKeyOfMs(displayEpochMs(todo.reminder));
    if (remDay === targetDay) return true;
    if (targetDay === today && !todo.done && isFiredOrOverdue(todo.reminder, now)) return true;
    if (todo.done && todo.doneAt != null && localDayKeyOfMs(todo.doneAt) === targetDay) return true;
    return false;
  }
  if (todo.planScope === "day" && todo.planTarget === targetDay) return true;
  if (targetDay === today && !todo.done && todo.pinned && !todo.planScope) return true;
  if (!todo.planScope) {
    if (localDayKeyOfMs(todo.createdAt) === targetDay) return true;
  }
  return false;
}

/** 属于某一周视图的待办（含本周任务 + 落在该周内任意一天的任务，即“继续显示”） */
export function matchesWeekView(todo: Todo, targetWeek: string): boolean {
  if (todo.deletedAt != null) return false;
  if (todo.planScope === "week" && todo.planTarget === targetWeek) return true;
  if (todo.reminder) {
    return weekKeyOfDay(localDayKeyOfMs(displayEpochMs(todo.reminder))) === targetWeek;
  }
  if (todo.planScope === "day" && todo.planTarget && weekKeyOfDay(todo.planTarget) === targetWeek) return true;
  if (!todo.planScope && weekKeyOfDay(localDayKeyOfMs(todo.createdAt)) === targetWeek) return true;
  return false;
}

/** 属于某一月视图的待办（含本月任务 + 落在该月内的周任务 + 日任务，即“继续显示”） */
export function matchesMonthView(todo: Todo, targetMonth: string): boolean {
  if (todo.deletedAt != null) return false;
  if (todo.planScope === "month" && todo.planTarget === targetMonth) return true;
  if (todo.planScope === "week" && todo.planTarget && monthKeyOfWeek(todo.planTarget) === targetMonth) return true;
  if (todo.reminder) {
    return monthKeyOfDay(localDayKeyOfMs(displayEpochMs(todo.reminder))) === targetMonth;
  }
  if (todo.planScope === "day" && todo.planTarget && monthKeyOfDay(todo.planTarget) === targetMonth) return true;
  if (!todo.planScope && monthKeyOfDay(localDayKeyOfMs(todo.createdAt)) === targetMonth) return true;
  return false;
}

/** 上周及更早未完成的周规划待办 */
export function pastWeekRollovers(todos: readonly Todo[], currentWeek: string): Todo[] {
  return sortPendingTodos(
    todos.filter(
      (t) => !t.deletedAt && !t.done && t.planScope === "week" && !!t.planTarget && t.planTarget < currentWeek,
    ),
  );
}

/** 上月及更早未完成的月规划待办 */
export function pastMonthRollovers(todos: readonly Todo[], currentMonth: string): Todo[] {
  return sortPendingTodos(
    todos.filter(
      (t) => !t.deletedAt && !t.done && t.planScope === "month" && !!t.planTarget && t.planTarget < currentMonth,
    ),
  );
}

/**
 * 视图去重排序：
 * - 如果子任务 S 和父任务 P 都在本视图中，则 S 仅折叠/展开在 P 之下，不在顶层重复出现；
 * - 如果子任务 S 匹配本视图但父任务 P 不在本视图（例如父任务在「本月」、子任务排进「今日」），则 S 作为顶层行展示并带 `↳ 父任务` 标签。
 */
export function buildViewRows(
  allActiveTodos: readonly Todo[],
  matchedTodos: readonly Todo[],
): { topLevel: Todo[]; childrenByParent: Map<string, Todo[]>; parentById: Map<string, Todo> } {
  const parentById = new Map<string, Todo>();
  const childrenByParent = new Map<string, Todo[]>();

  for (const t of allActiveTodos) {
    if (!t.parentId) {
      parentById.set(t.id, t);
    } else {
      const list = childrenByParent.get(t.parentId) ?? [];
      list.push(t);
      childrenByParent.set(t.parentId, list);
    }
  }

  // 子任务内部排序：未完成优先，再按创建时间升序（保持拆解步骤顺序）
  for (const [pid, list] of childrenByParent) {
    list.sort((a, b) => {
      if (a.done !== b.done) return Number(a.done) - Number(b.done);
      return a.createdAt - b.createdAt;
    });
    childrenByParent.set(pid, list);
  }

  const matchedTopIds = new Set<string>();
  for (const t of matchedTodos) {
    if (!t.parentId) matchedTopIds.add(t.id);
  }

  const topLevel: Todo[] = [];
  for (const t of matchedTodos) {
    if (!t.parentId) {
      topLevel.push(t);
    } else if (!matchedTopIds.has(t.parentId)) {
      topLevel.push(t);
    }
  }

  const pendingTop = sortPendingTodos(topLevel.filter((t) => !t.done));
  const doneTop = topLevel
    .filter((t) => t.done)
    .sort((a, b) => (b.doneAt ?? b.updatedAt ?? 0) - (a.doneAt ?? a.updatedAt ?? 0));

  return { topLevel: [...pendingTop, ...doneTop], childrenByParent, parentById };
}

// ---------------------------------------------------------------------------
// 每日 / 指定星期 / 每周弹性频次 习惯计算
// ---------------------------------------------------------------------------

export function isHabitScheduledOnDay(habit: Habit, dayKey: string): boolean {
  if (habit.deletedAt != null || habit.archived) return false;
  switch (habit.frequencyKind) {
    case "daily":
      return true;
    case "weekdays": {
      const wd = weekdayOfDayKey(dayKey);
      return habit.weekdays.length === 0 ? true : habit.weekdays.includes(wd);
    }
    case "weeklyCount":
      return true; // 弹性频次一周任意天都可打卡
  }
}

export function isHabitDoneOnDay(habit: Habit, dayKey: string): boolean {
  return habit.completedDates.includes(dayKey);
}

export function habitWeeklyCompletedCount(habit: Habit, weekKey: string): number {
  const days = new Set(daysOfWeek(weekKey));
  let count = 0;
  for (const d of habit.completedDates) {
    if (days.has(d)) count++;
  }
  return count;
}

/** 计算固定日程习惯的连续打卡天数（若今天尚未打，从昨天往前算，避免清晨归零） */
export function habitStreak(habit: Habit, referenceDayKey: string): number {
  if (habit.frequencyKind === "weeklyCount") {
    return habitWeeklyStreak(habit, weekKeyOfDay(referenceDayKey));
  }
  const doneSet = new Set(habit.completedDates);
  let cursor = referenceDayKey;
  let streak = 0;
  if (doneSet.has(cursor)) {
    streak = 1;
    cursor = shiftDayKey(cursor, -1);
  } else {
    cursor = shiftDayKey(cursor, -1);
  }
  for (let i = 0; i < 365; i++) {
    if (!isHabitScheduledOnDay(habit, cursor)) {
      cursor = shiftDayKey(cursor, -1);
      continue;
    }
    if (doneSet.has(cursor)) {
      streak++;
      cursor = shiftDayKey(cursor, -1);
    } else {
      break;
    }
  }
  return streak;
}

/** 弹性频次习惯的连续达标周数 */
export function habitWeeklyStreak(habit: Habit, referenceWeekKey: string): number {
  const target = Math.max(1, habit.weeklyTarget || 1);
  let cursor = referenceWeekKey;
  let streak = 0;
  if (habitWeeklyCompletedCount(habit, cursor) >= target) {
    streak = 1;
    cursor = shiftWeekKey(cursor, -1);
  } else {
    cursor = shiftWeekKey(cursor, -1);
  }
  for (let i = 0; i < 52; i++) {
    if (habitWeeklyCompletedCount(habit, cursor) >= target) {
      streak++;
      cursor = shiftWeekKey(cursor, -1);
    } else {
      break;
    }
  }
  return streak;
}

export function describeHabitFrequency(habit: Habit): string {
  switch (habit.frequencyKind) {
    case "daily":
      return "每天";
    case "weekdays": {
      const sorted = [...new Set(habit.weekdays)].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
      if (sorted.length === 0 || sorted.length === 7) return "每天";
      if (sorted.join(",") === "1,2,3,4,5") return "工作日";
      if (sorted.join(",") === "6,0") return "周末";
      return `周${sorted.map((d) => WEEKDAY_NAMES[d]).join("、")}`;
    }
    case "weeklyCount":
      return `每周 ${Math.max(1, habit.weeklyTarget || 1)} 次`;
  }
}

export function habitStatusChip(habit: Habit, dayKey: string): { text: string; met: boolean } {
  const doneToday = isHabitDoneOnDay(habit, dayKey);
  if (habit.frequencyKind === "weeklyCount") {
    const wk = weekKeyOfDay(dayKey);
    const done = habitWeeklyCompletedCount(habit, wk);
    const target = Math.max(1, habit.weeklyTarget || 1);
    return { text: `本周 ${done}/${target}`, met: done >= target };
  }
  const streak = habitStreak(habit, dayKey);
  if (streak > 0) return { text: `连打 ${streak}天`, met: doneToday };
  return { text: describeHabitFrequency(habit), met: doneToday };
}

/** 某个日期下习惯完成汇总（用于折叠态显示，如 2/4） */
export function habitDaySummary(
  habits: readonly Habit[],
  dayKey: string,
): { scheduled: Habit[]; completedCount: number; totalCount: number } {
  const wk = weekKeyOfDay(dayKey);
  const scheduled = habits.filter((h) => isHabitScheduledOnDay(h, dayKey));
  let completedCount = 0;
  for (const h of scheduled) {
    if (h.frequencyKind === "weeklyCount") {
      if (isHabitDoneOnDay(h, dayKey) || habitWeeklyCompletedCount(h, wk) >= Math.max(1, h.weeklyTarget || 1)) {
        completedCount++;
      }
    } else if (isHabitDoneOnDay(h, dayKey)) {
      completedCount++;
    }
  }
  return { scheduled, completedCount, totalCount: scheduled.length };
}

/** 默认的规划目标：用于快捷排期 */
export function planTargetForScope(scope: PlanScope, todayKey: string): string | null {
  switch (scope) {
    case "backlog":
      return null;
    case "day":
      return todayKey;
    case "week":
      return weekKeyOfDay(todayKey);
    case "month":
      return monthKeyOfDay(todayKey);
  }
}


// ---------------------------------------------------------------------------
// 碎碎念收纳提醒评估与友好时间显示
// ---------------------------------------------------------------------------

export interface MemoTidyStatus {
  activeCount: number;
  threshold: number;
  maxDays: number;
  elapsedDays: number;
  overThreshold: boolean;
  overDays: boolean;
  needsTidy: boolean;
  snoozedToday: boolean;
  bannerTitle: string;
  bannerSubtitle: string;
}

export function evaluateMemoTidy(
  activeMemos: readonly Memo[],
  memoLastTidiedAt: number | null,
  enabled: boolean,
  threshold: number,
  maxDays: number,
  lastRemindedDay: string,
  now = Date.now(),
): MemoTidyStatus {
  const safeThreshold = Math.min(100, Math.max(5, Math.floor(threshold || 20)));
  const safeMaxDays = Math.min(60, Math.max(0, Math.floor(maxDays ?? 7)));
  const count = activeMemos.length;
  const today = todayDayKey(now);
  const snoozedToday = lastRemindedDay === today;

  if (!enabled || count === 0) {
    return {
      activeCount: count,
      threshold: safeThreshold,
      maxDays: safeMaxDays,
      elapsedDays: 0,
      overThreshold: false,
      overDays: false,
      needsTidy: false,
      snoozedToday,
      bannerTitle: "",
      bannerSubtitle: "",
    };
  }

  let oldest = now;
  for (const m of activeMemos) {
    if (m.createdAt < oldest) oldest = m.createdAt;
  }
  const baseline = memoLastTidiedAt ?? oldest;
  const elapsedDays = Math.max(0, Math.floor((now - baseline) / 86_400_000));
  const overThreshold = count >= safeThreshold;
  const overDays = safeMaxDays > 0 && elapsedDays >= safeMaxDays;
  const needsTidy = overThreshold || overDays;

  let bannerTitle = "";
  let bannerSubtitle = "";
  if (overThreshold) {
    bannerTitle = `未收纳碎碎念已达 ${count} 条`;
    bannerSubtitle = `已超过你设置的 ${safeThreshold} 条上限，逐条收纳归档或转成待办吧`;
  } else if (overDays) {
    bannerTitle = `已有 ${elapsedDays} 天未收纳碎碎念`;
    bannerSubtitle = `当前有 ${count} 条未收纳记录（最长每 ${safeMaxDays} 天提醒一次）`;
  }

  return {
    activeCount: count,
    threshold: safeThreshold,
    maxDays: safeMaxDays,
    elapsedDays,
    overThreshold,
    overDays,
    needsTidy,
    snoozedToday,
    bannerTitle,
    bannerSubtitle,
  };
}

export function formatMemoTime(epochMs: number, now = Date.now()): string {
  const diffMs = Math.max(0, now - epochMs);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "刚刚";
  if (mins < 60) return `${mins}分钟前`;
  const dt = new Date(epochMs);
  const today = todayDayKey(now);
  const target = formatDayKey(dt);
  const hm = `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
  if (target === today) return `今天 ${hm}`;
  if (target === shiftDayKey(today, -1)) return `昨天 ${hm}`;
  if (dt.getFullYear() === new Date(now).getFullYear()) {
    return `${dt.getMonth() + 1}月${dt.getDate()}日 ${hm}`;
  }
  return `${dt.getFullYear()}/${dt.getMonth() + 1}/${dt.getDate()} ${hm}`;
}
