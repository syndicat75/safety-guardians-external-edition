/**
 * @file reminders.ts
 * @description 사전 알림·기한초과 재알림 시점 계산과 잠금화면 노출 제한 문구 생성 (브라우저·서버 공용).
 *
 * 알림 시점 규칙
 *  - 일 단위 알림(90/60/30/14/7/3/1일 전, 당일, 사용자 지정 n일 전): 해당일 08:00 KST 발송 대상
 *  - 분 단위 알림(1시간/30분/10분 전, 사용자 지정 분·시간): 시각이 지정된 일정의 시작 시각 기준
 *    (종일 일정에는 적용하지 않음)
 *  - 기한초과 재알림: 법정 업무·필수 이행 일정이 완료되지 않은 경우, 기한 다음날부터 설정 주기(일)마다 08:00 KST
 */

import { CalendarCategory, CalendarItem, CATEGORY_LABELS, SENSITIVE_SUBTYPES } from './types.js';
import { addDays, kstToUtcMs, kstDateKey, diffDays, formatDateKo } from './kst.js';

export const DAY_MINUTES = 1440;
export const DAY_REMINDER_TIME = '08:00';
/** 일 단위 알림이 늦게 실행된 경우에도 발송을 허용하는 최대 지연 */
export const DAY_REMINDER_MAX_LATENESS_MS = 36 * 60 * 60 * 1000;
/** 분 단위 알림 최대 지연 (시작 시각이 지나면 발송하지 않음) */
export const MINUTE_REMINDER_MAX_LATENESS_MS = 2 * 60 * 60 * 1000;
/** 기한초과 재알림 최대 기간 (일) */
export const OVERDUE_REPEAT_MAX_DAYS = 90;

export const REMINDER_PRESETS: { minutes: number; label: string }[] = [
  { minutes: 90 * DAY_MINUTES, label: '90일 전' },
  { minutes: 60 * DAY_MINUTES, label: '60일 전' },
  { minutes: 30 * DAY_MINUTES, label: '30일 전' },
  { minutes: 14 * DAY_MINUTES, label: '14일 전' },
  { minutes: 7 * DAY_MINUTES, label: '7일 전' },
  { minutes: 3 * DAY_MINUTES, label: '3일 전' },
  { minutes: 1 * DAY_MINUTES, label: '1일 전' },
  { minutes: 0, label: '당일' },
  { minutes: 60, label: '1시간 전' },
  { minutes: 30, label: '30분 전' },
  { minutes: 10, label: '10분 전' },
];

export function reminderLabel(minutes: number): string {
  const preset = REMINDER_PRESETS.find(p => p.minutes === minutes);
  if (preset) return preset.label;
  if (minutes % DAY_MINUTES === 0) return `${minutes / DAY_MINUTES}일 전`;
  if (minutes % 60 === 0) return `${minutes / 60}시간 전`;
  return `${minutes}분 전`;
}

export function isDayLevelOffset(minutes: number): boolean {
  return minutes === 0 || minutes % DAY_MINUTES === 0;
}

/** 일정 유형별 기본 알림 권장값 (9항) */
export type ReminderDefaultKey = CalendarCategory | 'legal_training';
export const DEFAULT_REMINDER_OFFSETS: Record<ReminderDefaultKey, number[]> = {
  legal_inspection: [90, 30, 7, 1, 0].map(d => d * DAY_MINUTES),
  legal_training: [30, 7, 1, 0].map(d => d * DAY_MINUTES),
  training: [1, 0].map(d => d * DAY_MINUTES),
  inspection: [7, 1, 0].map(d => d * DAY_MINUTES),
  improvement_due: [7, 3, 1, 0].map(d => d * DAY_MINUTES),
  risk_assessment: [1, 0].map(d => d * DAY_MINUTES),
  company: [1, 0].map(d => d * DAY_MINUTES),
  site_self: [1, 0].map(d => d * DAY_MINUTES),
  other: [1, 0].map(d => d * DAY_MINUTES),
};
export const DEFAULT_OVERDUE_REPEAT_DAYS = 3;

export function defaultKeyFor(category: CalendarCategory, isLegal: boolean): ReminderDefaultKey {
  if (category === 'training' && isLegal) return 'legal_training';
  return category;
}

export function sanitizeOffsets(offsets: unknown): number[] {
  if (!Array.isArray(offsets)) return [];
  const set = new Set<number>();
  for (const v of offsets) {
    const n = Math.floor(Number(v));
    if (Number.isFinite(n) && n >= 0 && n <= 366 * DAY_MINUTES) set.add(n);
  }
  return [...set].sort((a, b) => b - a).slice(0, 20);
}

export interface ReminderInstant {
  atMs: number;
  /** 중복 방지 키 구성요소 */
  offsetKey: string;
  kind: 'before' | 'overdue';
  offsetMinutes: number;
  /** 이 시점 이후로는 발송하지 않음 */
  expiresAtMs: number;
}

export type ReminderItem = Pick<CalendarItem,
  'allDay' | 'startDate' | 'startTime' | 'endDate' | 'occurrenceDate' | 'dueAtMs' | 'startAtMs' | 'mandatory' | 'isLegal' | 'status' | 'origin'>;

/**
 * 기준일: 직접 등록 일정은 시작일(시작 시각), 연동 일정(기한형)은 기한일.
 */
function anchorDate(item: ReminderItem): string {
  return item.origin === 'linked' ? item.endDate || item.startDate : item.startDate;
}

/** 해당 회차의 모든 알림 시점 (발송 가능 여부 판단 전) */
export function computeReminderInstants(item: ReminderItem, offsets: number[], overdueRepeatDays: number): ReminderInstant[] {
  if (item.status === 'completed' || item.status === 'cancelled') return [];
  const out: ReminderInstant[] = [];
  const anchor = anchorDate(item);
  const hasTime = !item.allDay && !!item.startTime;
  for (const m of sanitizeOffsets(offsets)) {
    if (isDayLevelOffset(m)) {
      const day = addDays(anchor, -(m / DAY_MINUTES));
      let at = kstToUtcMs(day, DAY_REMINDER_TIME);
      // 당일 알림인데 시작 시각이 08:00 이전이면 시작 시각 1시간 전으로 당김
      if (m === 0 && hasTime && item.origin === 'manual' && item.startAtMs - 60 * 60000 < at) at = item.startAtMs - 60 * 60000;
      out.push({ atMs: at, offsetKey: `d${m / DAY_MINUTES}`, kind: 'before', offsetMinutes: m, expiresAtMs: Math.min(at + DAY_REMINDER_MAX_LATENESS_MS, item.dueAtMs) });
    } else if (hasTime) {
      const at = item.startAtMs - m * 60000;
      out.push({ atMs: at, offsetKey: `m${m}`, kind: 'before', offsetMinutes: m, expiresAtMs: Math.min(at + MINUTE_REMINDER_MAX_LATENESS_MS, item.startAtMs) });
    }
  }
  const repeat = Math.floor(overdueRepeatDays || 0);
  if (repeat > 0 && (item.mandatory || item.isLegal)) {
    const dueDay = kstDateKey(item.dueAtMs - 1);
    for (let k = 1; k <= OVERDUE_REPEAT_MAX_DAYS; k += repeat) {
      const day = addDays(dueDay, k);
      const at = kstToUtcMs(day, DAY_REMINDER_TIME);
      out.push({ atMs: at, offsetKey: `o${day}`, kind: 'overdue', offsetMinutes: -k * DAY_MINUTES, expiresAtMs: at + DAY_REMINDER_MAX_LATENESS_MS });
    }
  }
  return out;
}

/** (windowStart, now] 사이에 도래하고 아직 유효한 알림만 */
export function dueReminders(item: ReminderItem, offsets: number[], overdueRepeatDays: number, windowStartMs: number, nowMs: number): ReminderInstant[] {
  return computeReminderInstants(item, offsets, overdueRepeatDays).filter(r =>
    r.atMs > windowStartMs && r.atMs <= nowMs && nowMs <= r.expiresAtMs);
}

/** 범주별 기한 용어 */
function dueNoun(category: CalendarCategory, origin: 'manual' | 'linked'): string {
  if (origin === 'manual') return '일정 시작';
  switch (category) {
    case 'legal_inspection': return '검사 예정일';
    case 'training': return '교육 이수기한';
    case 'improvement_due': return '개선조치 이행기한';
    case 'inspection': return '점검 예정일';
    default: return '이행기한';
  }
}

export interface PushText { title: string; body: string }

/**
 * 잠금화면 노출 제한 문구: 일정 유형·사업장·남은 기간만 표시하고,
 * 상세 내용·대상자 성명·건강진단·사고 정보는 포함하지 않습니다.
 */
export function buildPushText(
  item: Pick<CalendarItem, 'category' | 'subType' | 'siteName' | 'origin' | 'startDate' | 'endDate' | 'startTime' | 'allDay' | 'dueAtMs'>,
  reminder: Pick<ReminderInstant, 'kind' | 'offsetMinutes'>,
  nowMs: number,
): PushText {
  const typeLabel = item.subType && !SENSITIVE_SUBTYPES.includes(item.subType) && item.origin === 'manual'
    ? item.subType
    : CATEGORY_LABELS[item.category];
  const noun = dueNoun(item.category, item.origin);
  const target = item.siteName ? `대상: ${item.siteName}\n` : '';
  if (reminder.kind === 'overdue') {
    const days = Math.max(1, diffDays(kstDateKey(item.dueAtMs - 1), kstDateKey(nowMs)));
    return {
      title: `[세이프티 가디언스] ${typeLabel} 기한초과 안내`,
      body: `${target}${noun}이 ${days}일 지났으나 완료되지 않았습니다.\n안전보건캘린더에서 확인해 주세요.`,
    };
  }
  const m = reminder.offsetMinutes;
  let when: string;
  if (m === 0) when = `오늘이 ${noun}입니다.`;
  else if (isDayLevelOffset(m)) when = `${noun}까지 ${m / DAY_MINUTES}일 남았습니다.`;
  else when = `${reminderLabel(m).replace(' 전', '')} 후 일정이 시작됩니다.`;
  const anchor = item.origin === 'linked' ? item.endDate : item.startDate;
  return {
    title: `[세이프티 가디언스] ${typeLabel} ${item.origin === 'linked' ? '예정' : '일정'} 안내`,
    body: `${target}${when} (${formatDateKo(anchor)}${!item.allDay && item.startTime && item.origin === 'manual' ? ' ' + item.startTime : ''})\n안전보건캘린더에서 확인해 주세요.`,
  };
}
