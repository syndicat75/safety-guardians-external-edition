/**
 * 안전보건캘린더 데이터 훅
 * - 직접 등록 일정(safety_calendar_*) + 기존 업무 자동 연동 일정을 화면에 필요한 기간만 조회합니다.
 * - 같은 사용자·기간 조회는 짧은 시간 캐시하여 헤더 알림센터와 캘린더 화면이 중복 조회하지 않도록 합니다.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { CurrentUser } from '../../../types';
import { CalendarEventDoc, CalendarItem, CalendarProgressDoc, CalendarTargetDoc } from '../core/types';
import { addDays, endOfMonth, kstDateKey, startOfMonth, startOfWeek } from '../core/kst';
import { CalendarIdentity, activeWorkplaces, loadManualItems } from '../calendarService';
import { loadLinkedItems } from '../linkedSources';

export interface CalendarData {
  items: CalendarItem[];
  events: Map<string, CalendarEventDoc>;
  targets: Map<string, CalendarTargetDoc>;
  progress: CalendarProgressDoc[];
  errors: string[];
  loadedAt: number;
  rangeStart: string;
  rangeEnd: string;
}

const CACHE_TTL = 2 * 60 * 1000;
const cache = new Map<string, { at: number; promise: Promise<CalendarData> }>();

export const CALENDAR_CHANGED_EVENT = 'sg-safety-calendar-changed';
/** 저장·취소·완료 처리 후 호출: 캐시를 비우고 헤더 알림센터 등 다른 화면도 다시 조회하게 합니다. */
export function notifyCalendarChanged() {
  cache.clear();
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(CALENDAR_CHANGED_EVENT));
}

/** 현황 카드(오늘·이번주·이번달·7일·30일 법정)를 위해 항상 포함하는 기간 */
export function summaryRange(today = kstDateKey()): [string, string] {
  const start = [startOfMonth(today), startOfWeek(today)].sort()[0];
  const end = [endOfMonth(today), addDays(today, 30), addDays(startOfWeek(today), 6)].sort().slice(-1)[0];
  return [start, end];
}

export function allowedSiteIds(identity: CalendarIdentity): string[] {
  if (identity.isAdmin) return activeWorkplaces().map(w => w.id);
  return identity.siteId ? [identity.siteId] : [];
}

async function fetchData(identity: CalendarIdentity, user: CurrentUser, rangeStart: string, rangeEnd: string): Promise<CalendarData> {
  const nowMs = Date.now();
  const [manual, linked] = await Promise.all([
    loadManualItems(identity, rangeStart, rangeEnd, nowMs),
    loadLinkedItems({ identity, user, siteIds: allowedSiteIds(identity), rangeStart, rangeEnd, nowMs, includeOpenOverdue: true }),
  ]);
  return {
    items: [...manual.items, ...linked.items],
    events: manual.events,
    targets: manual.targets,
    progress: manual.progress,
    errors: [...manual.errors, ...linked.errors.map(e => `${e.label}: ${e.message}`)],
    loadedAt: nowMs,
    rangeStart,
    rangeEnd,
  };
}

export function loadCalendarData(identity: CalendarIdentity, user: CurrentUser, rangeStart: string, rangeEnd: string, force = false): Promise<CalendarData> {
  const key = [identity.uid, identity.accountId, identity.siteId, identity.isAdmin, rangeStart, rangeEnd].join('|');
  const hit = cache.get(key);
  if (!force && hit && Date.now() - hit.at < CACHE_TTL) return hit.promise;
  const promise = fetchData(identity, user, rangeStart, rangeEnd);
  cache.set(key, { at: Date.now(), promise });
  promise.catch(() => cache.delete(key));
  return promise;
}

export function useCalendarData(identity: CalendarIdentity | null, user: CurrentUser | null, rangeStart: string, rangeEnd: string) {
  const [data, setData] = useState<CalendarData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const identityKey = identity ? `${identity.uid}|${identity.accountId}|${identity.siteId}|${identity.isAdmin}` : '';

  const reload = useCallback(async (force = false) => {
    if (!identity || !user) return;
    const my = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const next = await loadCalendarData(identity, user, rangeStart, rangeEnd, force);
      if (my === seq.current) setData(next);
    } catch (e: any) {
      if (my === seq.current) setError(e?.message || '일정을 불러오지 못했습니다.');
    } finally {
      if (my === seq.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identityKey, rangeStart, rangeEnd]);

  useEffect(() => { void reload(false); }, [reload]);
  useEffect(() => {
    const onChange = () => { void reload(true); };
    window.addEventListener(CALENDAR_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(CALENDAR_CHANGED_EVENT, onChange);
  }, [reload]);

  return { data, loading, error, reload };
}
