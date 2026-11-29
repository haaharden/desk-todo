// 精密日期与时间选择器（完全替代原生丑陋的 <input type="date"> / <input type="time">）。
//
// 左侧：周一至周日紧凑月历（支持翻月、一键回今天、清晰区分今天与选中日）
// 右侧：大号等宽数字时钟拨盘（支持鼠标滚轮调节、直接点击键盘输入、上下微调按钮 + 6 个常用时刻一键直达）

import { icons } from "../icons";
import { wallOf } from "../reminder";

export interface DateTimePickerOptions {
  getTimeZone: () => string;
  onChange: (date: string, time: string) => void;
}

const WEEKDAY_HEADERS = ["一", "二", "三", "四", "五", "六", "日"];
const QUICK_TIMES = ["09:00", "12:00", "14:00", "18:00", "20:00", "22:00"];

const pad2 = (n: number) => String(n).padStart(2, "0");

function parseDate(dateStr: string): { y: number; m: number; d: number } | null {
  const parts = dateStr.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  const [y, m, d] = parts;
  if (y < 1970 || y > 2199 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  return { y, m, d };
}

function parseTime(timeStr: string): { hh: number; mm: number } {
  const [h, m] = timeStr.split(":").map(Number);
  return {
    hh: Number.isFinite(h) ? Math.min(23, Math.max(0, h)) : 9,
    mm: Number.isFinite(m) ? Math.min(59, Math.max(0, m)) : 0,
  };
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** 周一 = 0 ... 周日 = 6 */
function mondayIndex(y: number, m: number, d: number): number {
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return (wd + 6) % 7;
}

export class DateTimePicker {
  private selectedY = 2026;
  private selectedM = 1;
  private selectedD = 1;
  private viewY = 2026;
  private viewM = 1;
  private hour = 9;
  private minute = 0;

  private readonly monthLabel: HTMLElement;
  private readonly todayBtn: HTMLButtonElement;
  private readonly calGrid: HTMLElement;
  private readonly hourInput: HTMLInputElement;
  private readonly minuteInput: HTMLInputElement;
  private readonly slotButtons: HTMLButtonElement[] = [];

  constructor(
    private readonly container: HTMLElement,
    private readonly opts: DateTimePickerOptions,
  ) {
    this.container.className = "dt-picker";
    this.container.innerHTML = `
      <div class="dt-cal">
        <div class="dt-cal-head">
          <button type="button" class="dt-nav" data-nav="-1" title="上个月">${icons.chevronLeft}</button>
          <span class="dt-month-label"></span>
          <button type="button" class="dt-today-btn" title="回到今天">今</button>
          <button type="button" class="dt-nav" data-nav="1" title="下个月">${icons.chevronRight}</button>
        </div>
        <div class="dt-weekdays">
          ${WEEKDAY_HEADERS.map((w) => `<span>${w}</span>`).join("")}
        </div>
        <div class="dt-days"></div>
      </div>
      <div class="dt-clock">
        <div class="dt-clock-caption">滚轮或直接键入时间</div>
        <div class="dt-dial">
          <div class="dt-unit" data-unit="hour">
            <button type="button" class="dt-step" data-step="hour" data-delta="1" tabindex="-1" title="小时 +1">${icons.chevronUp}</button>
            <input type="text" class="dt-num dt-hour" inputmode="numeric" maxlength="2" aria-label="小时" />
            <button type="button" class="dt-step" data-step="hour" data-delta="-1" tabindex="-1" title="小时 -1">${icons.chevronDown}</button>
          </div>
          <span class="dt-colon" aria-hidden="true">:</span>
          <div class="dt-unit" data-unit="minute">
            <button type="button" class="dt-step" data-step="minute" data-delta="5" tabindex="-1" title="分钟 +5">${icons.chevronUp}</button>
            <input type="text" class="dt-num dt-minute" inputmode="numeric" maxlength="2" aria-label="分钟" />
            <button type="button" class="dt-step" data-step="minute" data-delta="-5" tabindex="-1" title="分钟 -5">${icons.chevronDown}</button>
          </div>
        </div>
        <div class="dt-slots">
          ${QUICK_TIMES.map((t) => `<button type="button" class="dt-slot" data-time="${t}">${t}</button>`).join("")}
        </div>
      </div>
    `;

    this.monthLabel = this.container.querySelector(".dt-month-label")!;
    this.todayBtn = this.container.querySelector(".dt-today-btn")!;
    this.calGrid = this.container.querySelector(".dt-days")!;
    this.hourInput = this.container.querySelector(".dt-hour")!;
    this.minuteInput = this.container.querySelector(".dt-minute")!;
    this.container.querySelectorAll<HTMLButtonElement>(".dt-slot").forEach((btn) => {
      this.slotButtons.push(btn);
      btn.addEventListener("click", () => {
        const t = btn.dataset.time;
        if (!t) return;
        const parsed = parseTime(t);
        this.hour = parsed.hh;
        this.minute = parsed.mm;
        this.renderClock();
        this.emit();
      });
    });

    // 翻月按钮
    this.container.querySelectorAll<HTMLButtonElement>(".dt-nav").forEach((btn) => {
      btn.addEventListener("click", () => {
        const delta = Number(btn.dataset.nav || 0);
        this.shiftMonth(delta);
      });
    });

    // 回到今天
    this.todayBtn.addEventListener("click", () => {
      const w = wallOf(Date.now(), this.opts.getTimeZone());
      this.selectedY = w.y;
      this.selectedM = w.m;
      this.selectedD = w.d;
      this.viewY = w.y;
      this.viewM = w.m;
      this.renderCalendar();
      this.emit();
    });

    // 上下微调按钮
    this.container.querySelectorAll<HTMLButtonElement>(".dt-step").forEach((btn) => {
      btn.addEventListener("click", () => {
        const unit = btn.dataset.step;
        const delta = Number(btn.dataset.delta || 0);
        if (unit === "hour") this.adjustHour(delta);
        else if (unit === "minute") this.adjustMinute(delta);
      });
    });

    // 滚轮调节小时/分钟
    const hourUnit = this.container.querySelector<HTMLElement>('.dt-unit[data-unit="hour"]')!;
    const minUnit = this.container.querySelector<HTMLElement>('.dt-unit[data-unit="minute"]')!;
    hourUnit.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        this.adjustHour(e.deltaY < 0 ? 1 : -1);
      },
      { passive: false },
    );
    minUnit.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const step = e.shiftKey ? 1 : 5;
        this.adjustMinute(e.deltaY < 0 ? step : -step);
      },
      { passive: false },
    );

    this.bindDigitInput(this.hourInput, 23, (val) => {
      this.hour = val;
      this.emit();
    }, () => {
      this.minuteInput.focus();
      this.minuteInput.select();
    }, (delta) => this.adjustHour(delta));

    this.bindDigitInput(this.minuteInput, 59, (val) => {
      this.minute = val;
      this.emit();
    }, undefined, (delta) => this.adjustMinute(delta));
  }

  get date(): string {
    return `${this.selectedY}-${pad2(this.selectedM)}-${pad2(this.selectedD)}`;
  }

  get time(): string {
    return `${pad2(this.hour)}:${pad2(this.minute)}`;
  }

  setValue(dateStr: string, timeStr: string): void {
    const d = parseDate(dateStr);
    if (d) {
      this.selectedY = d.y;
      this.selectedM = d.m;
      this.selectedD = d.d;
      this.viewY = d.y;
      this.viewM = d.m;
    } else {
      const w = wallOf(Date.now(), this.opts.getTimeZone());
      this.selectedY = w.y;
      this.selectedM = w.m;
      this.selectedD = w.d;
      this.viewY = w.y;
      this.viewM = w.m;
    }
    const t = parseTime(timeStr);
    this.hour = t.hh;
    this.minute = t.mm;
    this.renderCalendar();
    this.renderClock();
  }

  /** 时区变化后刷新"今天"高亮 */
  refreshToday(): void {
    this.renderCalendar();
  }

  private emit(): void {
    this.opts.onChange(this.date, this.time);
  }

  private shiftMonth(delta: number): void {
    let m = this.viewM + delta;
    let y = this.viewY;
    while (m < 1) {
      m += 12;
      y -= 1;
    }
    while (m > 12) {
      m -= 12;
      y += 1;
    }
    this.viewY = y;
    this.viewM = m;
    this.renderCalendar();
  }

  private adjustHour(delta: number): void {
    this.hour = (this.hour + delta + 24) % 24;
    this.renderClock();
    this.emit();
  }

  private adjustMinute(delta: number): void {
    if (Math.abs(delta) === 5 && this.minute % 5 !== 0) {
      // 滚轮 5 分钟步进时，先对齐到最近的 5 分钟刻度
      this.minute = delta > 0 ? Math.ceil(this.minute / 5) * 5 : Math.floor(this.minute / 5) * 5;
      if (this.minute >= 60) {
        this.minute = 0;
        this.hour = (this.hour + 1) % 24;
      }
    } else {
      const total = this.hour * 60 + this.minute + delta;
      const wrapped = ((total % 1440) + 1440) % 1440;
      this.hour = Math.floor(wrapped / 60);
      this.minute = wrapped % 60;
    }
    this.renderClock();
    this.emit();
  }

  private bindDigitInput(
    input: HTMLInputElement,
    max: number,
    onCommit: (val: number) => void,
    onAutoNext: (() => void) | undefined,
    onArrow: (delta: number) => void,
  ): void {
    input.addEventListener("focus", () => input.select());
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowUp") {
        e.preventDefault();
        onArrow(1);
        input.select();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        onArrow(-1);
        input.select();
      }
    });
    input.addEventListener("input", () => {
      const digits = input.value.replace(/\D/g, "").slice(0, 2);
      input.value = digits;
      if (!digits) return;
      const num = Math.min(max, Number(digits));
      onCommit(num);
      this.syncActiveSlots();
      if (digits.length === 2 && onAutoNext) {
        input.value = pad2(num);
        onAutoNext();
      }
    });
    input.addEventListener("blur", () => {
      const digits = input.value.replace(/\D/g, "");
      const num = digits ? Math.min(max, Number(digits)) : 0;
      onCommit(num);
      this.renderClock();
    });
  }

  private renderCalendar(): void {
    const nowW = wallOf(Date.now(), this.opts.getTimeZone());
    const todayKey = nowW.y * 10000 + nowW.m * 100 + nowW.d;

    this.monthLabel.textContent = `${this.viewY}年 ${this.viewM}月`;
    const isViewingTodayMonth = this.viewY === nowW.y && this.viewM === nowW.m;
    const isTodaySelected =
      this.selectedY === nowW.y && this.selectedM === nowW.m && this.selectedD === nowW.d;
    this.todayBtn.classList.toggle("hidden", isViewingTodayMonth && isTodaySelected);

    const firstIdx = mondayIndex(this.viewY, this.viewM, 1);
    const totalDays = daysInMonth(this.viewY, this.viewM);

    const frag = document.createDocumentFragment();
    for (let i = 0; i < firstIdx; i++) {
      const pad = document.createElement("span");
      pad.className = "dt-day-empty";
      frag.append(pad);
    }

    for (let day = 1; day <= totalDays; day++) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "dt-day";
      btn.textContent = String(day);

      const cellKey = this.viewY * 10000 + this.viewM * 100 + day;
      if (cellKey === todayKey) btn.classList.add("is-today");
      if (cellKey < todayKey) btn.classList.add("is-past");
      if (
        this.viewY === this.selectedY &&
        this.viewM === this.selectedM &&
        day === this.selectedD
      ) {
        btn.classList.add("is-selected");
      }

      btn.addEventListener("click", () => {
        this.selectedY = this.viewY;
        this.selectedM = this.viewM;
        this.selectedD = day;
        this.renderCalendar();
        this.emit();
      });
      frag.append(btn);
    }

    this.calGrid.replaceChildren(frag);
  }

  private renderClock(): void {
    if (document.activeElement !== this.hourInput) {
      this.hourInput.value = pad2(this.hour);
    }
    if (document.activeElement !== this.minuteInput) {
      this.minuteInput.value = pad2(this.minute);
    }
    this.syncActiveSlots();
  }

  private syncActiveSlots(): void {
    const cur = this.time;
    for (const btn of this.slotButtons) {
      btn.classList.toggle("active", btn.dataset.time === cur);
    }
  }
}
