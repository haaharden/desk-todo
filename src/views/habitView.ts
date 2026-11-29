// 每日习惯管理面板：支持「每天 / 每周指定星期 / 每周 N 次弹性频次」、7日记录与归档。

import { icons } from "../icons";
import {
  daysOfWeek,
  describeHabitFrequency,
  habitStatusChip,
  isHabitDoneOnDay,
  todayDayKey,
  weekKeyOfDay,
} from "../planner";
import type { TodoStore } from "../store";
import type { Habit, HabitFrequencyKind } from "../types";
import { $, toast } from "../ui";

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const WEEKDAY_NAMES = ["日", "一", "二", "三", "四", "五", "六"];
const HABIT_COLORS = [
  { key: "pine", label: "松绿" },
  { key: "amber", label: "琥珀" },
  { key: "coral", label: "朱砂" },
  { key: "sky", label: "天青" },
  { key: "violet", label: "紫藤" },
];

export interface HabitViewOptions {
  onOpenChange: (open: boolean) => void;
  confirmAction: (message: string) => Promise<boolean>;
}

export class HabitView {
  private readonly root = $("habits-overlay");
  private readonly headingEl = $("hf-heading");
  private readonly cancelEditBtn = $<HTMLButtonElement>("hf-cancel-edit");
  private readonly nameInput = $<HTMLInputElement>("hf-name");
  private readonly weekdaysRow = $("hf-weekdays-row");
  private readonly countRow = $("hf-count-row");
  private readonly countValEl = $("hf-count-val");
  private readonly saveBtn = $<HTMLButtonElement>("hf-save");
  private readonly listEl = $("habits-manager-list");

  private readonly freqBtns: HTMLButtonElement[] = [];
  private readonly weekdayBtns = new Map<number, HTMLButtonElement>();
  private readonly colorBtns = new Map<string, HTMLButtonElement>();

  private editingId: string | null = null;
  private freqKind: HabitFrequencyKind = "daily";
  private selectedWeekdays = new Set<number>([1, 2, 3, 4, 5]);
  private weeklyTarget = 3;
  private color = "pine";

  constructor(
    private readonly store: TodoStore,
    private readonly opts: HabitViewOptions,
  ) {
    $("habits-close").innerHTML = icons.arrowLeft;
    $("habits-close").addEventListener("click", () => this.close());

    $("hf-freq-seg")
      .querySelectorAll<HTMLButtonElement>("button[data-hfreq]")
      .forEach((btn) => {
        this.freqBtns.push(btn);
        btn.addEventListener("click", () => {
          this.freqKind = (btn.dataset.hfreq as HabitFrequencyKind) || "daily";
          this.syncFormUi();
        });
      });

    const wdBox = $("hf-weekdays");
    for (const wd of WEEKDAY_ORDER) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "wd-pill";
      btn.textContent = WEEKDAY_NAMES[wd];
      btn.addEventListener("click", () => {
        if (this.selectedWeekdays.has(wd)) {
          if (this.selectedWeekdays.size > 1) this.selectedWeekdays.delete(wd);
        } else {
          this.selectedWeekdays.add(wd);
        }
        this.syncFormUi();
      });
      wdBox.append(btn);
      this.weekdayBtns.set(wd, btn);
    }

    $("hf-count-dec").addEventListener("click", () => {
      this.weeklyTarget = Math.max(1, this.weeklyTarget - 1);
      this.syncFormUi();
    });
    $("hf-count-inc").addEventListener("click", () => {
      this.weeklyTarget = Math.min(7, this.weeklyTarget + 1);
      this.syncFormUi();
    });

    const colorsBox = $("hf-colors");
    for (const c of HABIT_COLORS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `habit-color-dot color-${c.key}`;
      btn.title = c.label;
      btn.addEventListener("click", () => {
        this.color = c.key;
        this.syncFormUi();
      });
      colorsBox.append(btn);
      this.colorBtns.set(c.key, btn);
    }

    this.cancelEditBtn.addEventListener("click", () => this.resetForm());
    this.saveBtn.addEventListener("click", () => this.submitForm());
    this.nameInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this.submitForm();
      }
    });

    this.root.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        this.close();
      }
    });

    this.store.subscribe(() => {
      if (this.isOpen) this.renderList();
    });
    this.syncFormUi();
  }

  get isOpen(): boolean {
    return !this.root.classList.contains("hidden");
  }

  open(focusNew = false): void {
    this.resetForm();
    this.renderList();
    this.root.classList.remove("hidden");
    this.opts.onOpenChange(true);
    if (focusNew) this.nameInput.focus();
  }

  close(): void {
    if (!this.isOpen) return;
    this.root.classList.add("hidden");
    this.opts.onOpenChange(false);
  }

  private resetForm(): void {
    this.editingId = null;
    this.headingEl.textContent = "新建习惯";
    this.saveBtn.textContent = "添加习惯";
    this.cancelEditBtn.classList.add("hidden");
    this.nameInput.value = "";
    this.freqKind = "daily";
    this.selectedWeekdays = new Set([1, 2, 3, 4, 5]);
    this.weeklyTarget = 3;
    this.color = "pine";
    this.syncFormUi();
  }

  private startEdit(h: Habit): void {
    this.editingId = h.id;
    this.headingEl.textContent = "编辑习惯";
    this.saveBtn.textContent = "保存修改";
    this.cancelEditBtn.classList.remove("hidden");
    this.nameInput.value = h.name;
    this.freqKind = h.frequencyKind;
    this.selectedWeekdays = new Set(h.weekdays.length > 0 ? h.weekdays : [1, 2, 3, 4, 5]);
    this.weeklyTarget = h.weeklyTarget || 3;
    this.color = h.color || "pine";
    this.syncFormUi();
    this.nameInput.focus();
  }

  private syncFormUi(): void {
    for (const btn of this.freqBtns) {
      btn.classList.toggle("active", btn.dataset.hfreq === this.freqKind);
    }
    this.weekdaysRow.classList.toggle("hidden", this.freqKind !== "weekdays");
    this.countRow.classList.toggle("hidden", this.freqKind !== "weeklyCount");
    this.countValEl.textContent = `每周 ${this.weeklyTarget} 次`;
    for (const [wd, btn] of this.weekdayBtns) {
      btn.classList.toggle("active", this.selectedWeekdays.has(wd));
    }
    for (const [k, btn] of this.colorBtns) {
      btn.classList.toggle("active", k === this.color);
    }
  }

  private submitForm(): void {
    const name = this.nameInput.value.trim();
    if (!name) {
      this.nameInput.focus();
      return;
    }
    const patch = {
      name,
      frequencyKind: this.freqKind,
      weekdays: [...this.selectedWeekdays],
      weeklyTarget: this.weeklyTarget,
      reminderTime: null,
      color: this.color,
    };
    if (this.editingId) {
      this.store.updateHabit(this.editingId, patch);
      toast("习惯已更新", 1600);
    } else {
      this.store.addHabit(patch);
      toast(`已添加习惯「${name}」`, 1800);
    }
    this.resetForm();
    this.renderList();
  }

  private renderList(): void {
    const all = this.store.allHabits;
    const today = todayDayKey();
    const weekDays = daysOfWeek(weekKeyOfDay(today));
    const dayLetters = ["一", "二", "三", "四", "五", "六", "日"];

    if (all.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-card";
      empty.innerHTML = `<div class="empty-title">还没有习惯</div><div class="empty-sub">在上方添加每天、指定星期或每周弹性 N 次的习惯，跨天自动翻新不积压红标。</div>`;
      this.listEl.replaceChildren(empty);
      return;
    }

    this.listEl.replaceChildren(
      ...all.map((h) => {
        const card = document.createElement("div");
        card.className = `habit-mgr-item color-${h.color || "pine"}`;
        if (h.archived) card.classList.add("is-archived");

        const top = document.createElement("div");
        top.className = "habit-mgr-top";

        const titleWrap = document.createElement("div");
        titleWrap.className = "habit-mgr-title-wrap";
        const dot = document.createElement("span");
        dot.className = `habit-dot color-${h.color || "pine"}`;
        const title = document.createElement("span");
        title.className = "habit-mgr-name";
        title.textContent = h.name;
        const freq = document.createElement("span");
        freq.className = "habit-mgr-freq";
        freq.textContent = h.archived ? `${describeHabitFrequency(h)} · 已暂停` : describeHabitFrequency(h);
        titleWrap.append(dot, title, freq);

        const chip = habitStatusChip(h, today);
        const status = document.createElement("span");
        status.className = "habit-mgr-stat";
        if (chip.met) status.classList.add("is-met");
        status.textContent = chip.text;

        const actions = document.createElement("div");
        actions.className = "habit-mgr-actions";

        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "icon-btn small";
        editBtn.title = "编辑";
        editBtn.innerHTML = icons.edit;
        editBtn.addEventListener("click", () => this.startEdit(h));

        const archBtn = document.createElement("button");
        archBtn.type = "button";
        archBtn.className = "icon-btn small";
        archBtn.title = h.archived ? "恢复习惯" : "暂停习惯";
        archBtn.innerHTML = icons.archive;
        archBtn.addEventListener("click", () => {
          this.store.toggleHabitArchive(h.id);
          toast(h.archived ? "已恢复习惯" : "已暂停习惯", 1600);
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "icon-btn small danger";
        delBtn.title = "删除";
        delBtn.innerHTML = icons.trash;
        delBtn.addEventListener("click", () => {
          void this.opts.confirmAction(`删除习惯「${h.name}」及其打卡记录？`).then((ok) => {
            if (ok) this.store.removeHabit(h.id);
          });
        });

        actions.append(editBtn, archBtn, delBtn);
        top.append(titleWrap, status, actions);

        // 本周一~周日 7 天可视化快速打卡/补打条
        const strip = document.createElement("div");
        strip.className = "habit-week-dots";
        weekDays.forEach((dk, idx) => {
          const dBtn = document.createElement("button");
          dBtn.type = "button";
          dBtn.className = "habit-day-pill";
          const checked = isHabitDoneOnDay(h, dk);
          if (checked) dBtn.classList.add("is-done");
          if (dk === today) dBtn.classList.add("is-today");
          dBtn.textContent = dayLetters[idx];
          dBtn.title = `${dk}（点击切换打卡）`;
          dBtn.addEventListener("click", () => {
            this.store.toggleHabitCheck(h.id, dk);
          });
          strip.append(dBtn);
        });

        card.append(top, strip);
        return card;
      }),
    );
  }
}
