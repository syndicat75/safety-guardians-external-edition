/**
 * @file items.ts
 * @description 직접 등록 일정 / 전사 공통 일정 대상 사본 → 화면·알림용 회차(CalendarItem) 변환과
 *              표시 상태(예정·진행중·완료·기한초과·취소) 파생 판정 (브라우저·서버 공용).
 *
 *  기한초과는 저장하지 않고 '종료일(또는 이행기한)'과 현재 일시를 비교해 판정합니다.
 *  원본 업무의 상태값은 절대 변경하지 않습니다.
 */

import {
  CalendarDisplayStatus, CalendarEventDoc, CalendarItem, CalendarProgressDoc, CalendarTargetDoc,
} from './types.js';
import { addDays, diffDays, isDateKey, isTimeKey, kstToUtcMs } from './kst.js';
import { expandOccurrences } from './recurrence.js';

/** 회차의 시작·종료 시각 (UTC ms) */
export function occurrenceBounds(o: { allDay: boolean; startDate: string; startTime: string; endDate: string; endTime: string }): { startAtMs: number; dueAtMs: number } {
  const startAtMs = kstToUtcMs(o.startDate, o.allDay ? '00:00' : (o.startTime || '00:00'));
  let dueAtMs: number;
  if (o.allDay || !isTimeKey(o.endTime || o.startTime)) {
    dueAtMs = kstToUtcMs(addDays(o.endDate || o.startDate, 1), '00:00');
  } else {
    dueAtMs = kstToUtcMs(o.endDate || o.startDate, o.endTime || o.startTime);
    if (dueAtMs < startAtMs) dueAtMs = startAtMs;
  }
  return { startAtMs, dueAtMs };
}

/** 파생 표시 상태 */
export function deriveStatus(params: {
  stored?: string | null;
  cancelled?: boolean;
  completed?: boolean;
  startAtMs: number;
  dueAtMs: number;
  nowMs: number;
}): CalendarDisplayStatus {
  if (params.cancelled || params.stored === 'cancelled') return 'cancelled';
  if (params.completed || params.stored === 'completed') return 'completed';
  if (params.nowMs >= params.dueAtMs) return 'overdue';
  if (params.stored === 'in_progress' || params.nowMs >= params.startAtMs) return 'in_progress';
  return 'scheduled';
}

export function progressId(eventId: string, audienceKey: string, occurrenceDate: string): string {
  return `${eventId}__${audienceKey}__${occurrenceDate}`;
}

export function audienceKeyOf(item: { scope: string; audienceType?: string; siteId: string; accountId?: string }, uid?: string): string {
  if (item.scope === 'personal') return `p_${uid || 'me'}`;
  if (item.audienceType === 'account') return `a_${item.accountId}`;
  return `s_${item.siteId || 'hq'}`;
}

type EventLike = CalendarEventDoc | CalendarTargetDoc;

/**
 * 일정(또는 대상 사본) 하나를 기간 내 회차 목록으로 펼칩니다.
 * progressByKey: progressId → 이행상태
 */
export function expandEventToItems(
  ev: EventLike,
  rangeStart: string,
  rangeEnd: string,
  nowMs: number,
  options: { progressByKey?: Map<string, CalendarProgressDoc>; uid?: string; readOnly?: boolean } = {},
): CalendarItem[] {
  if (!isDateKey(ev.startDate)) return [];
  const isTarget = (ev as CalendarTargetDoc).eventId !== undefined;
  const target = isTarget ? (ev as CalendarTargetDoc) : null;
  const eventId = target ? target.eventId : ev.id;
  const durationDays = Math.max(0, diffDays(ev.startDate, ev.endDate || ev.startDate));
  const dates = expandOccurrences({ startDate: ev.startDate, endDate: ev.endDate || ev.startDate, recurrence: ev.recurrence, exdates: ev.exdates }, rangeStart, rangeEnd);
  const out: CalendarItem[] = [];
  for (const date of dates) {
    const ov = ev.overrides?.[date] || {};
    const startDate = ov.startDate && isDateKey(ov.startDate) ? ov.startDate : date;
    const endDate = ov.endDate && isDateKey(ov.endDate) ? ov.endDate : addDays(date, durationDays);
    const allDay = ov.allDay ?? ev.allDay;
    const startTime = ov.startTime ?? ev.startTime;
    const endTime = ov.endTime ?? ev.endTime;
    const { startAtMs, dueAtMs } = occurrenceBounds({ allDay, startDate, startTime, endDate, endTime });
    const audienceType = target ? target.audienceType : ev.scope === 'personal' ? 'personal' : 'site';
    const base = { scope: ev.scope, audienceType, siteId: ev.siteId, accountId: target?.accountId };
    const pKey = progressId(eventId, audienceKeyOf(base, options.uid), date);
    const progress = options.progressByKey?.get(pKey) || null;
    const status = deriveStatus({
      stored: ev.status, cancelled: target?.removed, completed: !!progress?.completed || (!ev.recurrence && ev.status === 'completed'),
      startAtMs, dueAtMs, nowMs,
    });
    out.push({
      key: `ev:${eventId}:${target ? (target.audienceType === 'account' ? 'a_' + target.accountId : target.siteId) : ev.siteId}:${date}`,
      origin: 'manual',
      eventId,
      targetId: target?.id,
      title: ov.title || ev.title,
      category: ev.category,
      subType: ev.subType,
      scope: ev.scope,
      siteId: ev.siteId,
      siteName: ev.siteName,
      audienceType,
      accountId: target?.accountId,
      occurrenceDate: date,
      allDay, startDate, startTime, endDate, endTime,
      startAtMs, dueAtMs,
      priority: ev.priority,
      mandatory: !!ev.mandatory,
      isLegal: ev.category === 'legal_inspection' || /법정/.test(ev.legalReference || '') ,
      status,
      location: ov.location ?? ev.location,
      description: ov.description ?? ev.description,
      legalReference: ev.legalReference,
      department: ev.department,
      assigneeName: ev.assigneeName,
      reminderOffsets: ev.reminderOffsets || [],
      overdueRepeatDays: ev.overdueRepeatDays || 0,
      recurring: !!ev.recurrence,
      readOnly: !!options.readOnly,
      progress,
      attachments: ev.attachments || [],
      createdByName: ev.createdByName,
      createdAt: ev.createdAt,
      updatedByName: ev.updatedByName,
      updatedAt: ev.updatedAt,
    });
  }
  return out;
}
