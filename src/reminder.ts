// 提醒的时间计算、已提醒/往日遗留判定与统一排序规则。
// 与手机端 Phone ToDo 的 ReminderCalculator.kt 保持 100% 语义一致，确保双端同步视觉与逻辑完全对齐。

import type { Reminder, Repeat, RepeatKind, Todo } from "./types";

/** 一天的毫秒数 */
const DAY_MS = 86_400_000;
/** 一分钟的毫秒数 */
const MINUTE_MS = 60_000;

/** 时区选项（设置面板、待办详情里的下拉框）。和 Rust 端 reminders.rs 的 tz_label 对应 */
export const TIME_ZONES: ReadonlyArray<{ id: string; label: string }> = [
  { id: "Asia/Shanghai", label: "北京时间" },
  { id: "America/Los_Angeles", label: "美西时间" },
  { id: "America/Denver", label: "美山地时间" },
  { id: "America/Chicago", label: "美中时间" },
  { id: "America/New_York", label: "美东时间" },
  { id: "Europe/London", label: "伦敦时间" },
  { id: "Europe/Berlin", label: "柏林时间" },
  { id: "Asia/Tokyo", label: "东京时间" },
  { id: "Asia/Singapore", label: "新加坡时间" },
  { id: "UTC", label: "UTC" },
];

/** 星期几的中文名，下标 0 = 周日 */
const WEEKDAY_NAMES = ["日", "一", "二", "三", "四", "五", "六"];

/** 某个时区里的"墙上时间"（当地日历上的年月日时分） */
interface WallTime {
  y: number;
  m: number;
  d: number;
  hh: number;
  mm: number;
  ss: number;
}

/** 电脑当前所在的时区（IANA 名称） */
export function systemTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** 时区的中文名；不在列表里的直接显示 IANA 名称 */
export function tzLabel(tz: string): string {
  return TIME_ZONES.find((z) => z.id === tz)?.label ?? tz;
}

/** 时区下拉框的选项：常用时区 + 本机时区（如果不在常用列表里） */
export function timeZoneOptions(): Array<{ id: string; label: string }> {
  const sys = systemTimeZone();
  const list = TIME_ZONES.map((z) => ({ id: z.id, label: z.id === sys ? `${z.label}（本机）` : z.label }));
  if (!TIME_ZONES.some((z) => z.id === sys)) list.push({ id: sys, label: `${sys}（本机）` });
  return list;
}

// ---------------------------------------------------------------------------
// 时区换算
// ---------------------------------------------------------------------------

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatterCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatterCache.set(tz, f);
  }
  return f;
}

export function wallOf(utcMs: number, tz: string): WallTime {
  const parts = formatter(tz).formatToParts(new Date(utcMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { y: get("year"), m: get("month"), d: get("day"), hh: get("hour") % 24, mm: get("minute"), ss: get("second") };
}

function offsetMs(utcMs: number, tz: string): number {
  const w = wallOf(utcMs, tz);
  const asUtc = Date.UTC(w.y, w.m - 1, w.d, w.hh, w.mm, w.ss);
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

function wallToUtc(day: number, minutes: number, tz: string): number {
  const guess = day * DAY_MS + minutes * MINUTE_MS;
  const off1 = offsetMs(guess, tz);
  let utc = guess - off1;
  const off2 = offsetMs(utc, tz);
  if (off2 !== off1) utc = guess - off2;
  return utc;
}

// ---------------------------------------------------------------------------
// 日历小工具
// ---------------------------------------------------------------------------

function dayOf(y: number, m: number, d: number): number {
  return Date.UTC(y, m - 1, d) / DAY_MS;
}

function dayOfString(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return dayOf(y, m, d);
}

function ymdOf(day: number): { y: number; m: number; d: number } {
  const dt = new Date(day * DAY_MS);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}

function weekdayOf(day: number): number {
  return new Date(day * DAY_MS).getUTCDay();
}

function mondayOf(day: number): number {
  return day - ((weekdayOf(day) + 6) % 7);
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function minutesOf(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

const pad2 = (n: number) => String(n).padStart(2, "0");

// ---------------------------------------------------------------------------
// 提醒时间、往日遗留与排序（与手机端 ReminderCalculator.kt 对齐）
// ---------------------------------------------------------------------------

/** 提醒锚点的绝对时间戳（毫秒） */
export function anchorEpochMs(rem: Reminder): number {
  return wallToUtc(dayOfString(rem.date), minutesOf(rem.time), rem.timeZone);
}

/** 用于显示与排序的时间戳：已触发提醒保留 lastFiredAt，绝不掉到底部 */
export function displayEpochMs(rem: Reminder): number {
  return rem.lastFiredAt ?? rem.nextAt ?? anchorEpochMs(rem);
}

/** 是否已到点触发或逾期（未勾选前持续标红） */
export function isFiredOrOverdue(rem: Reminder, now = Date.now()): boolean {
  if (rem.lastFiredAt != null) return true;
  if (rem.nextAt === null) return true;
  return rem.nextAt <= now;
}

/** 统一的待办排序规则：置顶优先 → 提醒时间升序 → 创建时间倒序 */
export function sortPendingTodos(todos: readonly Todo[]): Todo[] {
  return [...todos].sort((a, b) => {
    const pinDiff = Number(!!b.pinned) - Number(!!a.pinned);
    if (pinDiff !== 0) return pinDiff;
    const ta = a.reminder ? displayEpochMs(a.reminder) : Number.MAX_SAFE_INTEGER;
    const tb = b.reminder ? displayEpochMs(b.reminder) : Number.MAX_SAFE_INTEGER;
    if (ta !== tb) return ta - tb;
    return b.createdAt - a.createdAt;
  });
}

function localDayStartMs(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function localDayEndMs(now: number): number {
  const d = new Date(now);
  d.setHours(23, 59, 59, 999);
  return d.getTime();
}

/** 今天零点之前仍未完成的待办（往日遗留；明确放进待办池/周/月规划且无逾期提醒的任务不标红） */
export function isPastCarryover(todo: Todo, now = Date.now()): boolean {
  if (todo.done || todo.deletedAt != null) return false;
  const startOfToday = localDayStartMs(now);
  if (todo.reminder) {
    return displayEpochMs(todo.reminder) < startOfToday;
  }
  if (todo.planScope === "backlog" || todo.planScope === "week" || todo.planScope === "month") {
    return false;
  }
  if (todo.planScope === "day") {
    if (!todo.planTarget) return false;
    const d = new Date(now);
    const todayKey = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    return todo.planTarget < todayKey;
  }
  return todo.createdAt < startOfToday;
}

/** 属于「今日」分区的待办（不含往日遗留，不含未来日期与未排期待办池） */
export function isTodayOnlyTodo(todo: Todo, now = Date.now()): boolean {
  if (todo.done || todo.deletedAt != null) return false;
  if (isPastCarryover(todo, now)) return false;

  const endOfToday = localDayEndMs(now);
  if (todo.reminder) {
    return isFiredOrOverdue(todo.reminder, now) || displayEpochMs(todo.reminder) <= endOfToday;
  }
  if (todo.planScope === "backlog") return false;
  if (todo.pinned) return true;
  if (todo.planScope === "day") {
    const d = new Date(now);
    const todayKey = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    return todo.planTarget === todayKey;
  }
  if (todo.planScope === "week" || todo.planScope === "month") return false;
  return todo.createdAt >= localDayStartMs(now);
}

/** 往日无提醒待办的红色副标（如 "昨天未完成"、"3天前"） */
export function pastUnscheduledLabel(todo: Todo, now = Date.now()): string {
  const todayStart = localDayStartMs(now);
  let refStart = localDayStartMs(todo.createdAt);
  if (todo.planScope === "day" && todo.planTarget) {
    const [y, m, d] = todo.planTarget.split("-").map(Number);
    if (y && m && d) refStart = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
  }
  const days = Math.max(1, Math.round((todayStart - refStart) / DAY_MS));
  if (days === 1) return "昨天未完成";
  if (days <= 14) return `${days}天前`;
  const dt = new Date(refStart);
  return `${dt.getMonth() + 1}/${dt.getDate()}`;
}

/** 今日标题栏日期文字（如 "11月24日 周二"） */
export function formatTodayHeader(now = Date.now()): string {
  const d = new Date(now);
  return `${d.getMonth() + 1}月${d.getDate()}日 周${WEEKDAY_NAMES[d.getDay()]}`;
}

// ---------------------------------------------------------------------------
// 重复规则：计算下一次提醒时间
// ---------------------------------------------------------------------------

export function nextOccurrence(rem: Reminder, after: number): number | null {
  const tz = rem.timeZone;
  const anchor = dayOfString(rem.date);
  const minutes = minutesOf(rem.time);
  const n = Math.max(1, Math.floor(rem.repeat.interval || 1));
  const at = (day: number) => wallToUtc(day, minutes, tz);

  const aw = wallOf(after, tz);
  const afterDay = dayOf(aw.y, aw.m, aw.d);
  const startDay = Math.max(anchor, afterDay - 1);

  switch (rem.repeat.kind) {
    case "none": {
      const t = at(anchor);
      return t > after ? t : null;
    }

    case "daily": {
      let k = Math.max(0, Math.floor((startDay - anchor) / n));
      for (let i = 0; i < 10; i++, k++) {
        const t = at(anchor + k * n);
        if (t > after) return t;
      }
      return null;
    }

    case "weekly": {
      const days = new Set(rem.repeat.weekdays.length > 0 ? rem.repeat.weekdays : [weekdayOf(anchor)]);
      const anchorWeek = mondayOf(anchor);
      for (let day = startDay; day < startDay + 7 * n + 14; day++) {
        const weekIndex = (mondayOf(day) - anchorWeek) / 7;
        if (weekIndex % n !== 0 || !days.has(weekdayOf(day))) continue;
        const t = at(day);
        if (t > after) return t;
      }
      return null;
    }

    case "monthly":
    case "yearly": {
      const a = ymdOf(anchor);
      const step = rem.repeat.kind === "monthly" ? n : n * 12;
      const anchorIdx = a.y * 12 + (a.m - 1);
      const afterIdx = aw.y * 12 + (aw.m - 1);
      let k = Math.max(0, Math.floor((afterIdx - 1 - anchorIdx) / step));
      for (let i = 0; i < 6; i++, k++) {
        const idx = anchorIdx + k * step;
        const y = Math.floor(idx / 12);
        const m = (idx % 12) + 1;
        const t = at(dayOf(y, m, Math.min(a.d, daysInMonth(y, m))));
        if (t > after) return t;
      }
      return null;
    }
  }
}

/** 完成重复待办「本次」后推进到下一次提醒时间戳（与手机端 ReminderCalculator.nextOccurrenceAfterComplete 一致） */
export function nextOccurrenceAfterComplete(rem: Reminder, now = Date.now()): number | null {
  if (rem.repeat.kind === "none") return null;
  const pivot = rem.lastFiredAt != null ? Math.max(now, rem.lastFiredAt) : Math.max(now, rem.nextAt ?? 0);
  return nextOccurrence(rem, pivot);
}

// ---------------------------------------------------------------------------
// 显示格式与默认/快捷定时构造
// ---------------------------------------------------------------------------

/** 绝对时间 → 某时区的友好时间（如 "今天 14:35"、"昨天 18:00"、"2028/6/15 周四 09:00"） */
export function formatIn(utcMs: number, tz: string): string {
  const w = wallOf(utcMs, tz);
  const nowW = wallOf(Date.now(), tz);
  const targetDay = dayOf(w.y, w.m, w.d);
  const todayDay = dayOf(nowW.y, nowW.m, nowW.d);
  const wd = WEEKDAY_NAMES[weekdayOf(targetDay)];

  let prefix: string;
  if (targetDay === todayDay) prefix = "今天";
  else if (targetDay === todayDay + 1) prefix = "明天";
  else if (targetDay === todayDay - 1) prefix = "昨天";
  else if (w.y !== nowW.y) prefix = `${w.y}/${w.m}/${w.d} 周${wd}`;
  else prefix = `${w.m}/${w.d} 周${wd}`;

  return `${prefix} ${pad2(w.hh)}:${pad2(w.mm)}`;
}

export function describeRepeat(r: Repeat, anchorDate: string): string {
  const n = Math.max(1, r.interval || 1);
  const every = (unit: string) => (n === 1 ? `每${unit}` : `每 ${n} ${unit}`);
  switch (r.kind) {
    case "none":
      return "不重复";
    case "daily":
      return n === 1 ? "每天" : `每 ${n} 天`;
    case "weekly": {
      const days = r.weekdays.length > 0 ? r.weekdays : [weekdayOf(dayOfString(anchorDate))];
      const sorted = [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
      const names = sorted.map((d) => `周${WEEKDAY_NAMES[d]}`).join("、");
      return `${n === 1 ? "每" : `每 ${n} `}周${names}`;
    }
    case "monthly":
      return every("个月");
    case "yearly":
      return every("年");
  }
}

/** 列表里每条待办下方显示的提醒摘要（与手机端完全一致，始终显示具体时间，触发后由样式标红） */
export function reminderSummary(rem: Reminder): string {
  const repeat = rem.repeat.kind === "none" ? "" : `  ${describeRepeat(rem.repeat, rem.date)}`;
  const ts = displayEpochMs(rem);
  const tzPrefix = rem.timeZone === systemTimeZone() ? "" : `${tzLabel(rem.timeZone)} `;
  return `${tzPrefix}${formatIn(ts, rem.timeZone)}${repeat}`;
}

export function localHint(utcMs: number, tz: string): string {
  const sys = systemTimeZone();
  if (tz === sys) return "";
  return `本机时间 ${formatIn(utcMs, sys)}`;
}

export function buildReminder(
  date: string,
  time: string,
  tz: string,
  repeat: Repeat = { kind: "none", interval: 1, weekdays: [] },
): Reminder {
  const base: Reminder = {
    date,
    time,
    timeZone: tz,
    repeat,
    nextAt: null,
    lastFiredAt: null,
  };
  base.nextAt = nextOccurrence(base, Date.now() - 1);
  return base;
}

function reminderFromEpoch(epochMs: number, tz: string): Reminder {
  const w = wallOf(epochMs, tz);
  const date = `${w.y}-${pad2(w.m)}-${pad2(w.d)}`;
  const time = `${pad2(w.hh)}:${pad2(w.mm)}`;
  return buildReminder(date, time, tz);
}

/** 默认新建定时：当前时间顺延 30 分钟并向上取整到 5 分钟刻度（与手机端完全一致） */
export function defaultReminder(tz: string): Reminder {
  const rawMs = Date.now() + 30 * MINUTE_MS;
  const mins = Math.floor(rawMs / MINUTE_MS);
  const rem = mins % 5;
  const roundedMs = (rem === 0 ? mins : mins + (5 - rem)) * MINUTE_MS;
  return reminderFromEpoch(roundedMs, tz);
}

/** 快捷定时：N 分钟后 */
export function quickReminderAfterMinutes(minutes: number, tz: string): Reminder {
  const targetMs = Math.floor((Date.now() + minutes * MINUTE_MS) / MINUTE_MS) * MINUTE_MS;
  return reminderFromEpoch(targetMs, tz);
}

/** 快捷定时：今天或明天的指定时刻（如 今晚20:00、明早09:00） */
export function quickReminderAt(hour: number, minute: number, tz: string, forceTomorrow = false): Reminder {
  const now = Date.now();
  const w = wallOf(now, tz);
  let targetDay = dayOf(w.y, w.m, w.d);
  let utc = wallToUtc(targetDay, hour * 60 + minute, tz);
  if (forceTomorrow || utc <= now) {
    targetDay += 1;
    utc = wallToUtc(targetDay, hour * 60 + minute, tz);
  }
  const tw = ymdOf(targetDay);
  return buildReminder(`${tw.y}-${pad2(tw.m)}-${pad2(tw.d)}`, `${pad2(hour)}:${pad2(minute)}`, tz);
}

export function intervalUnit(kind: RepeatKind): string {
  return { none: "", daily: "天", weekly: "周", monthly: "个月", yearly: "年" }[kind];
}
