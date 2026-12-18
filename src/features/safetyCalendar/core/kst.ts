/**
 * @file kst.ts
 * @description 안전보건캘린더 공통 시간 유틸리티 (브라우저·서버 공용, 외부 의존성 없음).
 *  - 모든 화면 표시는 Asia/Seoul(KST, UTC+9, 일광절약시간 없음) 기준입니다.
 *  - 저장·예약 계산은 UTC epoch(ms) / ISO 문자열로 처리합니다.
 *  - 날짜 키는 'YYYY-MM-DD'(KST 달력일) 문자열을 사용합니다.
 */

export const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;

const pad = (n: number) => String(n).padStart(2, '0');

/** 'YYYY-MM-DD' 형식 검증 */
export function isDateKey(value: unknown): boolean {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + 'T00:00:00Z'));
}

/** 'HH:mm' 형식 검증 */
export function isTimeKey(value: unknown): boolean {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

/** UTC epoch(ms) → KST 달력일 키 */
export function kstDateKey(utcMs: number = Date.now()): string {
  const d = new Date(utcMs + KST_OFFSET_MS);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** UTC epoch(ms) → KST 'HH:mm' */
export function kstTimeKey(utcMs: number): string {
  const d = new Date(utcMs + KST_OFFSET_MS);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** KST 날짜 + 시각 → UTC epoch(ms). 시각 미지정 시 00:00 */
export function kstToUtcMs(dateKey: string, time: string = '00:00'): number {
  const [y, m, d] = dateKey.split('-').map(Number);
  const [hh, mm] = (isTimeKey(time) ? time : '00:00').split(':').map(Number);
  return Date.UTC(y, m - 1, d, hh, mm) - KST_OFFSET_MS;
}

/** 날짜 키 산술 (일 단위) */
export function addDays(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** 월 말일 */
export function daysInMonth(year: number, month1: number): number {
  return new Date(Date.UTC(year, month1, 0)).getUTCDate();
}

/** 날짜 키 산술 (월 단위, 말일 보정) */
export function addMonths(dateKey: string, months: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const total = (y * 12 + (m - 1)) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const nd = Math.min(d, daysInMonth(ny, nm));
  return `${ny}-${pad(nm)}-${pad(nd)}`;
}

/** 두 날짜 키 사이의 일수 (b - a) */
export function diffDays(a: string, b: string): number {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY_MS);
}

/** 요일 (0=일 ~ 6=토) */
export function weekday(dateKey: string): number {
  return new Date(dateKey + 'T00:00:00Z').getUTCDay();
}

/** 해당 주(월요일 시작)의 월요일 */
export function startOfWeek(dateKey: string): string {
  const w = weekday(dateKey);
  return addDays(dateKey, -((w + 6) % 7));
}

export function startOfMonth(dateKey: string): string {
  return dateKey.slice(0, 8) + '01';
}

export function endOfMonth(dateKey: string): string {
  const [y, m] = dateKey.split('-').map(Number);
  return `${y}-${pad(m)}-${pad(daysInMonth(y, m))}`;
}

/** 해당 월 n번째 요일 (n: 1~5, -1 = 마지막). 없으면 null */
export function nthWeekdayOfMonth(year: number, month1: number, wd: number, n: number): string | null {
  const first = `${year}-${pad(month1)}-01`;
  const dim = daysInMonth(year, month1);
  if (n === -1) {
    const last = `${year}-${pad(month1)}-${pad(dim)}`;
    const back = (weekday(last) - wd + 7) % 7;
    return addDays(last, -back);
  }
  const offset = (wd - weekday(first) + 7) % 7;
  const day = 1 + offset + (n - 1) * 7;
  return day > dim ? null : `${year}-${pad(month1)}-${pad(day)}`;
}

/** 해당 날짜가 그 달의 몇 번째 해당 요일인지 (1~5) */
export function weekdayOrdinal(dateKey: string): number {
  return Math.floor((Number(dateKey.slice(8, 10)) - 1) / 7) + 1;
}

const WEEKDAY_KO = ['일', '월', '화', '수', '목', '금', '토'];
export function weekdayLabel(wd: number): string {
  return WEEKDAY_KO[wd] ?? '';
}

/** 화면 표시용 'YYYY.MM.DD(요일)' */
export function formatDateKo(dateKey: string): string {
  if (!isDateKey(dateKey)) return dateKey || '';
  return `${dateKey.replace(/-/g, '.')}(${weekdayLabel(weekday(dateKey))})`;
}

/** ISO / epoch → KST 'YYYY.MM.DD HH:mm' */
export function formatDateTimeKo(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return '';
  const ms = typeof value === 'number' ? value : Date.parse(value);
  if (Number.isNaN(ms)) return String(value);
  return `${kstDateKey(ms).replace(/-/g, '.')} ${kstTimeKey(ms)}`;
}
