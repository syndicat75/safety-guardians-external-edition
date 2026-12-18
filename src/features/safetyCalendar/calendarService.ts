/**
 * @file calendarService.ts
 * @description 안전보건캘린더 Firestore 연동 서비스 (직접 등록 일정·전사 공통 일정·이행상태).
 *
 *  - 조회: 선택한 기간(rangeStart~rangeEnd)과 겹치는 일정만 질의합니다. (lastOccurrenceDate >= rangeStart)
 *  - 권한: 화면 표시와 별개로 Firestore 보안 규칙(safety_calendar_*)이 서버에서 다시 검증합니다.
 *  - 전사 공통 일정: 마스터 1건 + 대상별 사본(targets)을 하나의 batch 로 원자적으로 기록합니다.
 *    사업장별 확인·완료는 progress 컬렉션에 별도 보관하므로 마스터 수정·취소 시에도 이력이 보존됩니다.
 */

import { getIndustries } from '../../config/companyBranding';
import {
  collection, doc, getDoc, getDocs, query, where, writeBatch, setDoc, deleteDoc,
} from 'firebase/firestore';
import { db, auth } from '../../utils/firebase';
import { WORKPLACES, isHeadOfficeWorkplace } from '../../data/workplaces';
import { isUserAdmin } from '../../utils/authHelper';
import { normalizeSafetyDutyRole } from '../../constants/safetyDutyRoles';
import { monthlyChecklistSite } from '../../services/monthlyChecklistService';
import { removeUndefinedDeep } from '../../utils/firestoreSanitizer';
import { trackFirestoreRead } from '../../utils/firestoreUsageTracker';
import type { CurrentUser } from '../../types';
import {
  CALENDAR_COLLECTIONS as C, CalendarEventDoc, CalendarHistoryEntry, CalendarItem, CalendarProgressDoc, CalendarTargetDoc,
  CompanyTargetType, OccurrenceOverride, CATEGORY_LABELS,
} from './core/types';
import { computeLastOccurrenceDate, splitSeries } from './core/recurrence';
import { expandEventToItems, progressId, audienceKeyOf } from './core/items';
import { addDays, isDateKey, kstDateKey } from './core/kst';

export const WRITER_DUTY_ROLES = ['generalManager', 'safetyHealthManager', 'supervisor', 'riskAssessmentManager'];

export interface CalendarIdentity {
  uid: string;
  accountId: string;
  name: string;
  /** 전사 관리자 (화면 표시용 판정. 실제 권한은 보안 규칙이 검증) */
  isAdmin: boolean;
  /** Google 인증 연결 여부 (관리자 기능은 Google 인증 필수) */
  googleLinked: boolean;
  /** 현재 세션의 사업장 */
  siteId: string;
  siteName: string;
  dutyRole: string;
  canWriteSite: boolean;
}

export function resolveIdentity(user: CurrentUser | null): CalendarIdentity | null {
  if (!user) return null;
  const fb = auth.currentUser;
  const admin = isUserAdmin(user);
  const siteId = admin ? '' : monthlyChecklistSite(user);
  const dutyRole = normalizeSafetyDutyRole(user.safetyDutyRole as any);
  const googleLinked = !!fb && !fb.isAnonymous && fb.emailVerified === true;
  return {
    uid: fb?.uid || '',
    accountId: String(user.accountId || user.id || ''),
    name: String(user.displayName || user.name || user.id || ''),
    isAdmin: admin,
    googleLinked,
    siteId,
    siteName: siteNameOf(siteId, user.siteName || ''),
    dutyRole,
    canWriteSite: admin || (!!siteId && WRITER_DUTY_ROLES.includes(dutyRole)),
  };
}

export function siteNameOf(siteId: string, fallback = ''): string {
  if (!siteId) return fallback || '본사·전사';
  return WORKPLACES.find(w => w.id === siteId)?.name || fallback || siteId;
}

export function activeWorkplaces() {
  return WORKPLACES.filter(w => !w.isDeleted);
}

export function headOfficeSiteIds(): string[] {
  return activeWorkplaces().filter(w => isHeadOfficeWorkplace(w)).map(w => w.id);
}

/** 전사 공통 일정 적용 대상 사업장 계산 */
export function resolveTargetSiteIds(type: CompanyTargetType, regions: string[] = [], siteIds: string[] = []): string[] {
  const all = activeWorkplaces();
  switch (type) {
    case 'all': return all.map(w => w.id);
    case 'remicon': { const ind = getIndustries()[0]; return all.filter(w => w.industry === ind).map(w => w.id); }
    case 'quarry': { const ind = getIndustries()[1]; return all.filter(w => !!ind && w.industry === ind).map(w => w.id); }
    case 'region': return all.filter(w => regions.includes(String(w.region || ''))).map(w => w.id);
    case 'site': return siteIds.slice(0, 1).filter(id => all.some(w => w.id === id));
    case 'multi': return [...new Set(siteIds)].filter(id => all.some(w => w.id === id));
    case 'hq': return headOfficeSiteIds();
    case 'users': return [];
    default: return [];
  }
}

export function newEventId(): string {
  return `CAL_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function nowIso() { return new Date().toISOString(); }

function pushHistory(prev: CalendarHistoryEntry[] | undefined, entry: CalendarHistoryEntry): CalendarHistoryEntry[] {
  return [...(prev || []), entry].slice(-50);
}

function firstOccurrence(ev: Pick<CalendarEventDoc, 'startDate'>): string { return ev.startDate; }

/** 저장 전 정규화 + 조회용 범위 필드 계산 */
export function finalizeEventFields(ev: CalendarEventDoc): CalendarEventDoc {
  const endDate = isDateKey(ev.endDate) && ev.endDate >= ev.startDate ? ev.endDate : ev.startDate;
  const out: CalendarEventDoc = {
    ...ev,
    endDate,
    startTime: ev.allDay ? '' : ev.startTime,
    endTime: ev.allDay ? '' : ev.endTime,
    exdates: ev.exdates || [],
    overrides: ev.overrides || {},
  };
  out.firstOccurrenceDate = firstOccurrence(out);
  out.lastOccurrenceDate = computeLastOccurrenceDate({ startDate: out.startDate, endDate, recurrence: out.recurrence });
  return out;
}

function targetDocsFor(ev: CalendarEventDoc): CalendarTargetDoc[] {
  if (ev.scope !== 'company') return [];
  const { history: _h, targetAccountIds: _a, ...base } = ev;
  // '특정 사용자 또는 직무 담당자' 대상: 직무가 지정되면 선택 사업장에 사본을 만들고 알림은 해당 직무에게만 발송합니다.
  const sites = ev.targetType === 'users' ? ((ev.targetDutyRoles || []).length ? (ev.targetSiteIds || []) : []) : (ev.targetSiteIds || []);
  const accounts = ev.targetType === 'users' ? (ev.targetAccountIds || []) : [];
  const out: CalendarTargetDoc[] = [];
  for (const siteId of sites) {
    out.push({ ...base, id: `${ev.id}__s_${siteId}`, eventId: ev.id, audienceType: 'site', siteId, siteName: siteNameOf(siteId), accountId: '', removed: false });
  }
  for (const accountId of accounts) {
    out.push({ ...base, id: `${ev.id}__a_${accountId}`, eventId: ev.id, audienceType: 'account', siteId: '', siteName: '', accountId, removed: false });
  }
  return out;
}

/** 일정 저장 (신규·전체 수정). 전사 공통 일정은 대상 사본을 함께 동기화합니다. */
export async function saveEvent(ev: CalendarEventDoc, identity: CalendarIdentity, previous: CalendarEventDoc | null, summary: string): Promise<CalendarEventDoc> {
  if (!identity.uid) throw new Error('Firebase 인증이 확인되지 않았습니다. 다시 로그인해 주세요.');
  const at = nowIso();
  let next = finalizeEventFields({
    ...ev,
    updatedByUid: identity.uid,
    updatedByAccountId: identity.accountId,
    updatedByName: identity.name,
    updatedAt: at,
  });
  if (!previous) {
    next = {
      ...next,
      createdByUid: identity.uid, createdByAccountId: identity.accountId, createdByName: identity.name, createdAt: at,
      version: 1,
      history: pushHistory([], { at, byUid: identity.uid, byName: identity.name, action: 'created', summary: summary || '일정 등록' }),
      lastChange: { type: 'created', at, summary: `${CATEGORY_LABELS[next.category]} 일정이 등록되었습니다.` },
    };
  } else {
    const cancelled = next.status === 'cancelled' && previous.status !== 'cancelled';
    next = {
      ...next,
      id: previous.id, scope: previous.scope, siteId: previous.siteId,
      createdByUid: previous.createdByUid, createdByAccountId: previous.createdByAccountId,
      createdByName: previous.createdByName, createdAt: previous.createdAt,
      version: (previous.version || 1) + 1,
      history: pushHistory(previous.history, { at, byUid: identity.uid, byName: identity.name, action: cancelled ? 'cancelled' : 'updated', summary: summary || '일정 수정' }),
      lastChange: { type: cancelled ? 'cancelled' : 'updated', at, summary: cancelled ? '일정이 취소되었습니다.' : (summary || '일정이 변경되었습니다.') },
    };
  }
  const clean = removeUndefinedDeep(next) as CalendarEventDoc;
  const batch = writeBatch(db);
  batch.set(doc(db, C.events, clean.id), clean);
  if (clean.scope === 'company') {
    const targets = targetDocsFor(clean);
    const keep = new Set(targets.map(t => t.id));
    for (const t of targets) batch.set(doc(db, C.targets, t.id), removeUndefinedDeep(t));
    // 대상에서 제외된 사본은 삭제하지 않고 '제외' 처리하여 확인·완료 이력을 보존합니다.
    if (previous) {
      for (const old of targetDocsFor(previous)) {
        if (!keep.has(old.id)) {
          batch.set(doc(db, C.targets, old.id), removeUndefinedDeep({
            ...old, ...pickSync(clean), removed: true, status: 'cancelled',
            lastChange: { type: 'cancelled', at, summary: '적용 대상에서 제외되었습니다.' },
          }));
        }
      }
    }
  }
  await batch.commit();
  return clean;
}

/** 대상 사본에 반영할 공통 필드 */
function pickSync(ev: CalendarEventDoc): Partial<CalendarTargetDoc> {
  const { history: _h, targetAccountIds: _a, id: _id, siteId: _s, siteName: _n, ...rest } = ev;
  return rest;
}

/** 일정 취소 (이력 보존) */
export async function cancelEvent(ev: CalendarEventDoc, identity: CalendarIdentity, reason: string) {
  return saveEvent({ ...ev, status: 'cancelled' }, identity, ev, `일정 취소${reason ? ': ' + reason : ''}`);
}

export async function restoreEvent(ev: CalendarEventDoc, identity: CalendarIdentity) {
  return saveEvent({ ...ev, status: 'scheduled' }, identity, ev, '일정 복원');
}

/** 개인 일정 삭제 */
export async function deletePersonalEvent(ev: CalendarEventDoc) {
  if (ev.scope !== 'personal') throw new Error('개인 일정만 삭제할 수 있습니다. 다른 일정은 취소 처리해 주세요.');
  await deleteDoc(doc(db, C.events, ev.id));
}

export type RecurringEditMode = 'this' | 'following' | 'all';

/**
 * 반복 일정 수정 (8항): 해당 일정만 / 이후 전체 / 전체 반복 일정
 * - this     : overrides[occurrenceDate] 에 변경 내용 기록 (또는 exdates 로 해당 회차만 취소)
 * - following: 기존 시리즈를 직전 회차까지로 종료하고, 새 시리즈를 생성
 * - all      : 마스터 전체 수정
 */
export async function saveRecurringEdit(
  mode: RecurringEditMode,
  previous: CalendarEventDoc,
  occurrenceDate: string,
  edited: CalendarEventDoc,
  identity: CalendarIdentity,
  options: { cancelOccurrence?: boolean } = {},
): Promise<CalendarEventDoc> {
  if (mode === 'all' || !previous.recurrence) return saveEvent({ ...edited, id: previous.id }, identity, previous, '전체 반복 일정 수정');
  if (mode === 'this') {
    if (options.cancelOccurrence) {
      return saveEvent({ ...previous, exdates: [...new Set([...(previous.exdates || []), occurrenceDate])] }, identity, previous, `${occurrenceDate} 회차 취소`);
    }
    const ov: OccurrenceOverride = {
      title: edited.title !== previous.title ? edited.title : undefined,
      startDate: edited.startDate !== occurrenceDate ? edited.startDate : undefined,
      endDate: edited.endDate,
      startTime: edited.startTime,
      endTime: edited.endTime,
      allDay: edited.allDay,
      location: edited.location,
      description: edited.description,
    };
    return saveEvent({ ...previous, overrides: { ...(previous.overrides || {}), [occurrenceDate]: removeUndefinedDeep(ov) } }, identity, previous, `${occurrenceDate} 회차만 수정`);
  }
  // following
  if (occurrenceDate <= previous.startDate) return saveEvent({ ...edited, id: previous.id }, identity, previous, '전체 반복 일정 수정');
  const { before, remainingCount } = splitSeries(previous, occurrenceDate);
  const head = await saveEvent({ ...previous, recurrence: before }, identity, previous, `${occurrenceDate} 이후 일정 분리`);
  const tail: CalendarEventDoc = {
    ...edited,
    id: newEventId(),
    seriesId: previous.seriesId || previous.id,
    recurrence: edited.recurrence ? { ...edited.recurrence, count: edited.recurrence.count ? remainingCount : edited.recurrence.count } : null,
    exdates: (previous.exdates || []).filter(d => d >= occurrenceDate),
    overrides: Object.fromEntries(Object.entries(previous.overrides || {}).filter(([d]) => d >= occurrenceDate)),
    history: [],
  };
  await saveEvent(tail, identity, null, `${previous.title} 반복 일정(${occurrenceDate} 이후) 분리 등록`);
  return head;
}

/** 회차 확인/완료 처리 (사업장별·회차별 독립 기록) */
export async function setProgress(item: CalendarItem, identity: CalendarIdentity, change: { confirmed?: boolean; completed?: boolean; note?: string }): Promise<CalendarProgressDoc> {
  if (!item.eventId) throw new Error('연동 일정은 원본 업무 메뉴에서 처리해 주세요.');
  if (!identity.uid) throw new Error('Firebase 인증이 확인되지 않았습니다.');
  const audienceType = item.scope === 'personal' ? 'personal' : item.audienceType === 'account' ? 'account' : 'site';
  const id = progressId(item.eventId, audienceKeyOf({ scope: item.scope, audienceType, siteId: item.siteId, accountId: item.accountId }, identity.uid), item.occurrenceDate);
  const ref = doc(db, C.progress, id);
  const snap = await getDoc(ref);
  const at = nowIso();
  const prev = snap.exists() ? (snap.data() as CalendarProgressDoc) : null;
  const next: CalendarProgressDoc = {
    id,
    eventId: item.eventId,
    scope: item.scope as any,
    audienceType,
    siteId: audienceType === 'site' ? item.siteId : '',
    accountId: audienceType === 'account' ? (item.accountId || '') : '',
    ownerUid: audienceType === 'personal' ? identity.uid : '',
    occurrenceDate: item.occurrenceDate,
    confirmed: change.confirmed ?? prev?.confirmed ?? false,
    confirmedAt: prev?.confirmedAt ?? null,
    confirmedByUid: prev?.confirmedByUid ?? null,
    confirmedByName: prev?.confirmedByName ?? null,
    completed: change.completed ?? prev?.completed ?? false,
    completedAt: prev?.completedAt ?? null,
    completedByUid: prev?.completedByUid ?? null,
    completedByName: prev?.completedByName ?? null,
    note: change.note ?? prev?.note ?? '',
    updatedAt: at,
    updatedByUid: identity.uid,
  } as CalendarProgressDoc & { updatedByUid: string };
  if (change.confirmed && !prev?.confirmed) { next.confirmedAt = at; next.confirmedByUid = identity.uid; next.confirmedByName = identity.name; }
  if (change.completed !== undefined && change.completed !== prev?.completed) {
    next.completedAt = change.completed ? at : null;
    next.completedByUid = change.completed ? identity.uid : null;
    next.completedByName = change.completed ? identity.name : null;
    if (change.completed && !next.confirmed) { next.confirmed = true; next.confirmedAt = at; next.confirmedByUid = identity.uid; next.confirmedByName = identity.name; }
  }
  await setDoc(ref, next);
  return next;
}

export interface ManualLoadResult {
  items: CalendarItem[];
  events: Map<string, CalendarEventDoc>;
  targets: Map<string, CalendarTargetDoc>;
  progress: CalendarProgressDoc[];
  errors: string[];
}

async function safeQuery<T>(label: string, run: () => Promise<T[]>, errors: string[]): Promise<T[]> {
  try { return await run(); } catch (e: any) {
    console.warn('[SAFETY_CALENDAR_QUERY_FAILED]', label, e);
    errors.push(`${label}: ${e?.code === 'permission-denied' ? '조회 권한이 없습니다' : e?.code === 'failed-precondition' ? 'Firestore 색인이 아직 생성되지 않았습니다' : (e?.message || '조회 실패')}`);
    return [];
  }
}

async function docsOf<T>(q: ReturnType<typeof query>, label: string): Promise<T[]> {
  const snap = await getDocs(q);
  trackFirestoreRead(label, snap.size, 'safetyCalendar');
  return snap.docs.map(d => ({ ...(d.data() as any), id: d.id }) as T);
}

/**
 * 기간 내 직접 등록 일정 조회
 * 관리자: 전체 일정(전사 마스터·사업장·본인 개인) / 사업장: 자기 사업장 일정·대상 사본·본인 개인 일정
 */
export async function loadManualItems(identity: CalendarIdentity, rangeStart: string, rangeEnd: string, nowMs = Date.now()): Promise<ManualLoadResult> {
  const errors: string[] = [];
  const events = new Map<string, CalendarEventDoc>();
  const targets = new Map<string, CalendarTargetDoc>();
  let progress: CalendarProgressDoc[] = [];
  const ev = collection(db, C.events);
  const tg = collection(db, C.targets);
  const pg = collection(db, C.progress);
  // 진행상태는 기간 시작 전 최대 31일(다일 일정) ~ 기간 종료까지
  const pStart = addDays(rangeStart, -31);

  if (identity.isAdmin) {
    const [all, prog] = await Promise.all([
      safeQuery('전체 일정', () => docsOf<CalendarEventDoc>(query(ev, where('lastOccurrenceDate', '>=', rangeStart)), C.events), errors),
      safeQuery('이행 현황', () => docsOf<CalendarProgressDoc>(query(pg, where('occurrenceDate', '>=', pStart), where('occurrenceDate', '<=', rangeEnd)), C.progress), errors),
    ]);
    for (const e of all) {
      if (e.scope === 'personal' && e.createdByUid !== identity.uid) continue;
      events.set(e.id, e);
    }
    progress = prog;
  } else {
    const jobs: Promise<void>[] = [];
    if (identity.siteId) {
      jobs.push(safeQuery('사업장 일정', () => docsOf<CalendarEventDoc>(query(ev, where('scope', '==', 'site'), where('siteId', '==', identity.siteId), where('lastOccurrenceDate', '>=', rangeStart)), C.events), errors)
        .then(list => list.forEach(e => events.set(e.id, e))));
      jobs.push(safeQuery('전사 공통 일정', () => docsOf<CalendarTargetDoc>(query(tg, where('audienceType', '==', 'site'), where('siteId', '==', identity.siteId), where('lastOccurrenceDate', '>=', rangeStart)), C.targets), errors)
        .then(list => list.forEach(t => targets.set(t.id, t))));
      jobs.push(safeQuery('사업장 이행 현황', () => docsOf<CalendarProgressDoc>(query(pg, where('audienceType', '==', 'site'), where('siteId', '==', identity.siteId), where('occurrenceDate', '>=', pStart), where('occurrenceDate', '<=', rangeEnd)), C.progress), errors)
        .then(list => { progress.push(...list); }));
    }
    if (identity.googleLinked && identity.accountId) {
      jobs.push(safeQuery('지정 사용자 일정', () => docsOf<CalendarTargetDoc>(query(tg, where('audienceType', '==', 'account'), where('accountId', '==', identity.accountId), where('lastOccurrenceDate', '>=', rangeStart)), C.targets), errors)
        .then(list => list.forEach(t => targets.set(t.id, t))));
      jobs.push(safeQuery('지정 사용자 이행 현황', () => docsOf<CalendarProgressDoc>(query(pg, where('audienceType', '==', 'account'), where('accountId', '==', identity.accountId), where('occurrenceDate', '>=', pStart), where('occurrenceDate', '<=', rangeEnd)), C.progress), errors)
        .then(list => { progress.push(...list); }));
    }
    await Promise.all(jobs);
  }
  if (identity.uid) {
    const [personal, pprog] = await Promise.all([
      safeQuery('개인 일정', () => docsOf<CalendarEventDoc>(query(ev, where('scope', '==', 'personal'), where('createdByUid', '==', identity.uid), where('lastOccurrenceDate', '>=', rangeStart)), C.events), errors),
      identity.isAdmin ? Promise.resolve([] as CalendarProgressDoc[]) : safeQuery('개인 이행 현황', () => docsOf<CalendarProgressDoc>(query(pg, where('audienceType', '==', 'personal'), where('ownerUid', '==', identity.uid), where('occurrenceDate', '>=', pStart), where('occurrenceDate', '<=', rangeEnd)), C.progress), errors),
    ]);
    personal.forEach(e => events.set(e.id, e));
    progress.push(...pprog);
  }

  const progressByKey = new Map(progress.map(p => [p.id, p]));
  const items: CalendarItem[] = [];
  for (const e of events.values()) {
    if (e.firstOccurrenceDate && e.firstOccurrenceDate > rangeEnd) continue;
    const list = expandEventToItems(e, rangeStart, rangeEnd, nowMs, { progressByKey, uid: identity.uid });
    if (e.scope === 'company') {
      // 관리자 화면: 마스터 1건으로 표시하고 사업장별 이행은 상세에서 확인
      const n = targetDocsFor(e).length;
      list.forEach(i => { i.siteName = `전사 공통 (${n}개 대상)`; i.status = i.status === 'completed' ? 'scheduled' : i.status; });
      const done = (date: string) => progress.filter(p => p.eventId === e.id && p.occurrenceDate === date && p.completed).length;
      list.forEach(i => { if (i.status !== 'cancelled' && n > 0 && done(i.occurrenceDate) >= n) i.status = 'completed'; });
    }
    items.push(...list);
  }
  for (const t of targets.values()) {
    if (t.firstOccurrenceDate && t.firstOccurrenceDate > rangeEnd) continue;
    if (events.has(t.eventId)) continue; // 관리자는 마스터로 표시
    items.push(...expandEventToItems(t, rangeStart, rangeEnd, nowMs, { progressByKey, uid: identity.uid, readOnly: true }));
  }
  return { items, events, targets, progress, errors };
}

/** 전사 공통 일정 대상 사본 (관리자: 이행현황 확인용) */
export async function loadTargetsForEvent(eventId: string): Promise<CalendarTargetDoc[]> {
  return docsOf<CalendarTargetDoc>(query(collection(db, C.targets), where('eventId', '==', eventId)), C.targets);
}

export async function loadProgressForEvent(eventId: string): Promise<CalendarProgressDoc[]> {
  return docsOf<CalendarProgressDoc>(query(collection(db, C.progress), where('eventId', '==', eventId)), C.progress);
}

export async function loadEvent(eventId: string): Promise<CalendarEventDoc | null> {
  const s = await getDoc(doc(db, C.events, eventId));
  return s.exists() ? ({ ...(s.data() as any), id: s.id } as CalendarEventDoc) : null;
}

let accountsCache: { at: number; list: { id: string; name: string; siteName: string; role: string; dutyRole: string }[] } | null = null;
/** 특정 사용자 지정용 계정 목록 (관리자 화면에서만 호출) */
export async function loadAccountsForTargeting(): Promise<{ id: string; name: string; siteName: string; role: string; dutyRole: string }[]> {
  if (accountsCache && Date.now() - accountsCache.at < 10 * 60 * 1000) return accountsCache.list;
  const snap = await getDocs(collection(db, 'user_accounts'));
  trackFirestoreRead('user_accounts', snap.size, 'safetyCalendar.targeting');
  const list = snap.docs.map(d => {
    const a = d.data() as any;
    return { id: d.id, name: String(a.displayName || a.name || d.id), siteName: String(a.siteName || ''), role: String(a.role || ''), dutyRole: String(a.safetyDutyRole || ''), active: a.isActive !== false };
  }).filter(a => a.active).sort((a, b) => a.id.localeCompare(b.id));
  accountsCache = { at: Date.now(), list };
  return list;
}

/** 빈 일정 초안 */
export function emptyEvent(identity: CalendarIdentity, scope: CalendarEventDoc['scope'], date = kstDateKey()): CalendarEventDoc {
  return {
    id: newEventId(),
    title: '',
    category: scope === 'company' ? 'company' : scope === 'site' ? 'site_self' : 'other',
    subType: '',
    scope,
    siteId: scope === 'company' ? '' : identity.siteId,
    siteName: scope === 'company' ? '' : identity.siteName,
    targetType: scope === 'company' ? 'all' : undefined,
    targetRegions: [], targetSiteIds: [], targetAccountIds: [], targetDutyRoles: [],
    department: '', assigneeName: '', assigneeAccountId: '',
    allDay: true, startDate: date, startTime: '09:00', endDate: date, endTime: '10:00',
    location: '', description: '', legalReference: '',
    priority: 'normal', mandatory: false,
    recurrence: null, exdates: [], overrides: {},
    reminderOffsets: [1440, 0], overdueRepeatDays: 0,
    notify: { siteUsers: true, admins: scope === 'company', accountIds: [], dutyRoles: [] },
    attachments: [], status: 'scheduled',
    firstOccurrenceDate: date, lastOccurrenceDate: date,
    createdByUid: '', createdByAccountId: '', createdByName: '', createdAt: '',
    updatedByUid: '', updatedByAccountId: '', updatedByName: '', updatedAt: '',
    version: 1, history: [],
  };
}
