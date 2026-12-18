/**
 * 앱 내부 알림센터 항목 계산 + 현황 카드 집계
 * 알림 항목은 서버 푸시와 같은 규칙(사전 알림 시점·기한초과)으로 계산하며,
 * 읽음 상태는 safety_calendar_notification_reads/{uid} 에 사용자별로 저장합니다.
 */
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { db } from '../../../utils/firebase';
import { CALENDAR_COLLECTIONS as C, CalendarEventDoc, CalendarItem } from '../core/types';
import { computeReminderInstants, DEFAULT_REMINDER_OFFSETS, defaultKeyFor, sanitizeOffsets } from '../core/reminders';
import { addDays, endOfMonth, kstDateKey, startOfMonth, startOfWeek } from '../core/kst';

export type AlertKind = 'reminder' | 'overdue' | 'changed' | 'cancelled' | 'new';
export interface CalendarAlert {
  key: string;
  kind: AlertKind;
  atMs: number;
  title: string;
  message: string;
  important: boolean;
  item?: CalendarItem;
  eventId?: string;
}

export interface UserPrefs {
  pushEnabled?: boolean;
  categories?: Record<string, boolean>;
  offsetsByCategory?: Record<string, number[]>;
  adminDigest?: boolean;
}

export function offsetsForItem(item: CalendarItem, prefs: UserPrefs | null): number[] {
  if (item.origin === 'manual') return item.reminderOffsets;
  const key = defaultKeyFor(item.category, item.isLegal);
  const custom = prefs?.offsetsByCategory?.[key];
  return Array.isArray(custom) ? sanitizeOffsets(custom) : DEFAULT_REMINDER_OFFSETS[key];
}

const ALERT_LOOKBACK_MS = 14 * 86400000;

export function computeAlerts(items: CalendarItem[], events: Map<string, CalendarEventDoc>, prefs: UserPrefs | null, nowMs = Date.now()): CalendarAlert[] {
  const out: CalendarAlert[] = [];
  const seenItem = new Set<string>();
  for (const item of items) {
    if (prefs?.categories?.[item.category] === false) continue;
    if (item.status === 'completed' || item.status === 'cancelled') continue;
    if (seenItem.has(item.key)) continue;
    seenItem.add(item.key);
    const fired = computeReminderInstants(item, offsetsForItem(item, prefs), item.overdueRepeatDays)
      .filter(r => r.atMs <= nowMs && nowMs - r.atMs < ALERT_LOOKBACK_MS)
      .sort((a, b) => b.atMs - a.atMs)[0];
    const important = item.priority !== 'normal' || item.mandatory || item.isLegal;
    if (item.status === 'overdue') {
      const overdueAt = item.dueAtMs;
      out.push({ key: `${item.key}|overdue|${fired?.offsetKey || ''}`, kind: 'overdue', atMs: Math.max(overdueAt, fired?.atMs || 0), title: `기한초과 · ${item.title}`, message: `${item.siteName} · ${item.endDate} 기한`, important: true, item });
    } else if (fired) {
      out.push({ key: `${item.key}|${fired.offsetKey}`, kind: 'reminder', atMs: fired.atMs, title: item.title, message: `${item.siteName} · ${item.startDate}${item.startTime && !item.allDay ? ' ' + item.startTime : ''}`, important, item });
    }
  }
  // 직접 등록 일정의 신규 등록·변경·취소 안내 (본인이 처리한 변경은 제외)
  for (const ev of events.values()) {
    const ch = ev.lastChange;
    if (!ch) continue;
    const at = Date.parse(ch.at);
    if (!at || nowMs - at > ALERT_LOOKBACK_MS) continue;
    out.push({
      key: `chg:${ev.id}:${ev.version}`,
      kind: ch.type === 'cancelled' ? 'cancelled' : ch.type === 'created' ? 'new' : 'changed',
      atMs: at,
      title: `${ch.type === 'cancelled' ? '일정 취소' : ch.type === 'created' ? '새 일정' : '일정 변경'} · ${ev.title}`,
      message: ch.summary || '',
      important: ev.priority !== 'normal' || ev.mandatory,
      eventId: ev.id,
      item: items.find(i => i.eventId === ev.id),
    });
  }
  return out.sort((a, b) => b.atMs - a.atMs).slice(0, 200);
}

export interface ReadState { readKeys: string[]; readAllAt: number }

export async function loadReadState(uid: string): Promise<ReadState> {
  try {
    const snap = await getDoc(doc(db, C.reads, uid));
    const d = snap.exists() ? snap.data() : {};
    return { readKeys: Array.isArray(d.readKeys) ? d.readKeys : [], readAllAt: d.readAllAt ? Date.parse(d.readAllAt) || 0 : 0 };
  } catch { return { readKeys: [], readAllAt: 0 }; }
}

export async function saveReadState(uid: string, state: ReadState): Promise<void> {
  await setDoc(doc(db, C.reads, uid), {
    uid, readKeys: state.readKeys.slice(-400), readAllAt: state.readAllAt ? new Date(state.readAllAt).toISOString() : null, updatedAt: new Date().toISOString(),
  });
}

export function isUnread(alert: CalendarAlert, state: ReadState): boolean {
  return alert.atMs > state.readAllAt && !state.readKeys.includes(alert.key);
}

export async function loadPrefs(uid: string): Promise<UserPrefs | null> {
  try {
    const snap = await getDoc(doc(db, C.preferences, uid));
    return snap.exists() ? (snap.data() as UserPrefs) : null;
  } catch { return null; }
}

export async function savePrefs(uid: string, accountId: string, prefs: UserPrefs): Promise<void> {
  await setDoc(doc(db, C.preferences, uid), { ...prefs, uid, accountId, updatedAt: new Date().toISOString() });
}

// ---------------------------------------------------------------- 현황 카드
/**
 * 화면 표시 기간: 자동 연동 일정은 기간 전체가 아니라 '기한일' 하루에만 표시합니다.
 * (예: 월별 점검표가 한 달 내내 반복 표시되는 것을 방지)
 */
export function displayStart(i: Pick<CalendarItem, 'origin' | 'startDate' | 'endDate'>): string {
  return i.origin === 'linked' ? i.endDate : i.startDate;
}
export function overlapsRange(i: Pick<CalendarItem, 'origin' | 'startDate' | 'endDate'>, a: string, b: string): boolean {
  return displayStart(i) <= b && i.endDate >= a;
}

export type SummaryKey = 'today' | 'week' | 'month' | 'due7' | 'legal30' | 'overdue' | 'completed' | 'unread';
export const SUMMARY_LABELS: Record<SummaryKey, string> = {
  today: '오늘 일정', week: '이번 주 일정', month: '이번 달 일정', due7: '7일 이내 마감',
  legal30: '30일 이내 법정 업무', overdue: '기한초과', completed: '완료', unread: '미확인 중요 알림',
};

export function summaryPredicate(key: SummaryKey, nowMs = Date.now()): (i: CalendarItem) => boolean {
  const today = kstDateKey(nowMs);
  const overlaps = overlapsRange;
  switch (key) {
    case 'today': return i => i.status !== 'cancelled' && overlaps(i, today, today);
    case 'week': { const s = startOfWeek(today); return i => i.status !== 'cancelled' && overlaps(i, s, addDays(s, 6)); }
    case 'month': return i => i.status !== 'cancelled' && overlaps(i, startOfMonth(today), endOfMonth(today));
    case 'due7': return i => (i.status === 'scheduled' || i.status === 'in_progress') && i.dueAtMs > nowMs && i.dueAtMs - nowMs <= 7 * 86400000;
    case 'legal30': return i => i.isLegal && (i.status === 'scheduled' || i.status === 'in_progress') && i.dueAtMs > nowMs && i.dueAtMs - nowMs <= 30 * 86400000;
    case 'overdue': return i => i.status === 'overdue';
    case 'completed': return i => i.status === 'completed' && overlaps(i, startOfMonth(today), endOfMonth(today));
    case 'unread': return () => true;
  }
}
