/**
 * @file recurrence.ts
 * @description 반복 일정 계산 (조회 기간에 한하여 회차를 계산하며, 회차 문서를 미리 생성하지 않습니다).
 */

import { RecurrenceRule } from './types.js';
import {
  addDays, addMonths, diffDays, isDateKey, nthWeekdayOfMonth, startOfWeek, weekday, weekdayOrdinal, weekdayLabel,
} from './kst.js';

export const INFINITE_DATE = '9999-12-31';
const MAX_ITERATIONS = 20000;

export interface RecurrenceBase {
  startDate: string;
  endDate: string;
  recurrence: RecurrenceRule | null;
  exdates?: string[];
}

function monthStep(rule: RecurrenceRule): number {
  const interval = Math.max(1, Math.floor(rule.interval || 1));
  switch (rule.freq) {
    case 'monthly': return interval;
    case 'quarterly': return 3 * interval;
    case 'semiannual': return 6 * interval;
    case 'yearly': return 12 * interval;
    case 'custom':
      if (rule.customUnit === 'month') return interval;
      if (rule.customUnit === 'year') return 12 * interval;
      return 0;
    default: return 0;
  }
}

/**
 * 시작일부터 순서대로 회차 시작일을 생성합니다. (until/count 적용, exdates 미적용)
 * visit 가 false 를 반환하면 중단합니다.
 */
function iterate(base: RecurrenceBase, visit: (date: string, index: number) => boolean): void {
  const rule = base.recurrence;
  const start = base.startDate;
  if (!isDateKey(start)) return;
  if (!rule) { visit(start, 0); return; }

  const until = rule.until && isDateKey(rule.until) ? rule.until : INFINITE_DATE;
  const count = rule.count && rule.count > 0 ? Math.floor(rule.count) : Infinity;
  const interval = Math.max(1, Math.floor(rule.interval || 1));
  let index = 0;
  let guard = 0;
  const emit = (date: string): boolean => {
    if (date > until || index >= count) return false;
    const keep = visit(date, index);
    index += 1;
    return keep;
  };

  const freq = rule.freq;
  const unit = freq === 'custom' ? (rule.customUnit || 'day') : null;

  if (freq === 'daily' || unit === 'day') {
    for (let d = start; guard++ < MAX_ITERATIONS; d = addDays(d, interval)) {
      if (!emit(d)) return;
    }
    return;
  }

  if (freq === 'weekly' || unit === 'week') {
    const days = (rule.byWeekday && rule.byWeekday.length ? [...new Set(rule.byWeekday)] : [weekday(start)])
      .filter(w => w >= 0 && w <= 6)
      .sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)); // 월~일 순
    for (let week = startOfWeek(start); guard++ < MAX_ITERATIONS; week = addDays(week, 7 * interval)) {
      for (const w of days) {
        const d = addDays(week, (w + 6) % 7);
        if (d < start) continue;
        if (!emit(d)) return;
      }
    }
    return;
  }

  const step = monthStep(rule);
  if (step > 0) {
    const [sy, sm] = start.split('-').map(Number);
    const nth = rule.monthlyMode === 'nthWeekday';
    const nthWeek = rule.nthWeek ?? weekdayOrdinal(start);
    const nthWd = rule.nthWeekday ?? weekday(start);
    for (let k = 0; guard++ < MAX_ITERATIONS; k++) {
      let d: string | null;
      if (nth) {
        const total = sy * 12 + (sm - 1) + k * step;
        d = nthWeekdayOfMonth(Math.floor(total / 12), (total % 12) + 1, nthWd, nthWeek);
        if (d && d < start) continue;
      } else {
        d = addMonths(start, k * step);
      }
      if (!d) continue;
      if (d > until) return;
      if (!emit(d)) return;
    }
  }
}

/** 기간 [rangeStart, rangeEnd] 와 겹치는 회차 시작일 목록 (exdates 제외) */
export function expandOccurrences(base: RecurrenceBase, rangeStart: string, rangeEnd: string): string[] {
  const durationDays = Math.max(0, isDateKey(base.endDate) ? diffDays(base.startDate, base.endDate) : 0);
  const ex = new Set(base.exdates || []);
  const out: string[] = [];
  iterate(base, date => {
    if (date > rangeEnd) return false;
    if (addDays(date, durationDays) >= rangeStart && !ex.has(date)) out.push(date);
    return true;
  });
  return out;
}

/** 마지막 회차의 종료일 (무기한 반복은 INFINITE_DATE) */
export function computeLastOccurrenceDate(base: RecurrenceBase): string {
  const durationDays = Math.max(0, isDateKey(base.endDate) ? diffDays(base.startDate, base.endDate) : 0);
  const rule = base.recurrence;
  if (!rule) return addDays(base.startDate, durationDays);
  const bounded = (rule.until && isDateKey(rule.until)) || (rule.count && rule.count > 0);
  if (!bounded) return INFINITE_DATE;
  let last = base.startDate;
  iterate(base, date => { last = date; return true; });
  return addDays(last, durationDays);
}

/** 해당 날짜가 시리즈의 회차인지 (exdates 무시) */
export function isOccurrenceOf(base: RecurrenceBase, date: string): boolean {
  let found = false;
  iterate(base, d => {
    if (d === date) { found = true; return false; }
    return d < date;
  });
  return found;
}

/** 반복 규칙 요약 문구 */
export function describeRecurrence(rule: RecurrenceRule | null, startDate?: string): string {
  if (!rule) return '반복 안 함';
  const n = Math.max(1, rule.interval || 1);
  const every = (unit: string) => (n === 1 ? `매${unit}` : `${n}${unit === '일' ? '일' : unit}마다`);
  let text: string;
  const nthText = () => {
    const wk = rule.nthWeek ?? (startDate ? weekdayOrdinal(startDate) : 1);
    const wd = rule.nthWeekday ?? (startDate ? weekday(startDate) : 1);
    const ord = wk === -1 ? '마지막' : ['첫째', '둘째', '셋째', '넷째', '다섯째'][wk - 1];
    return ` ${ord} ${weekdayLabel(wd)}요일`;
  };
  switch (rule.freq) {
    case 'daily': text = n === 1 ? '매일' : `${n}일마다`; break;
    case 'weekly': {
      const days = (rule.byWeekday || []).map(weekdayLabel).join('·');
      text = (n === 1 ? '매주' : `${n}주마다`) + (days ? ` ${days}요일` : '');
      break;
    }
    case 'monthly': text = (n === 1 ? '매월' : `${n}개월마다`) + (rule.monthlyMode === 'nthWeekday' ? nthText() : ''); break;
    case 'quarterly': text = (n === 1 ? '매분기' : `${n}분기마다`) + (rule.monthlyMode === 'nthWeekday' ? nthText() : ''); break;
    case 'semiannual': text = (n === 1 ? '매반기' : `${n}반기마다`) + (rule.monthlyMode === 'nthWeekday' ? nthText() : ''); break;
    case 'yearly': text = n === 1 ? '매년' : `${n}년마다`; break;
    case 'custom': {
      const u = { day: '일', week: '주', month: '개월', year: '년' }[rule.customUnit || 'day'];
      text = `${n}${u}마다`;
      if (rule.customUnit === 'week' && rule.byWeekday?.length) text += ` ${rule.byWeekday.map(weekdayLabel).join('·')}요일`;
      break;
    }
    default: text = every('일');
  }
  if (rule.until) text += ` · ${rule.until}까지`;
  if (rule.count) text += ` · ${rule.count}회`;
  return text;
}

/**
 * '이후 전체 일정 수정' — 기존 시리즈를 splitDate 이전까지로 종료하고, 새 시리즈 시작일을 반환합니다.
 * count 가 지정된 경우 남은 횟수를 새 시리즈로 넘깁니다.
 */
export function splitSeries(base: RecurrenceBase, splitDate: string): { before: RecurrenceRule | null; remainingCount: number | null } {
  const rule = base.recurrence;
  if (!rule) return { before: null, remainingCount: null };
  let usedBefore = 0;
  iterate(base, d => { if (d < splitDate) { usedBefore++; return true; } return false; });
  const before: RecurrenceRule = { ...rule, until: addDays(splitDate, -1), count: null };
  const remainingCount = rule.count ? Math.max(1, rule.count - usedBefore) : null;
  return { before, remainingCount };
}
