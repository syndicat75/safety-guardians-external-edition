/**
 * @file linkedSources.ts
 * @description 기존 안전보건 업무 → 캘린더 자동 연동 로더 (클라이언트).
 *
 *  기존 메뉴가 사용하는 조회 함수와 캐시(TTL·in-flight 중복제거)를 그대로 재사용하여
 *  추가 Firestore 읽기를 최소화합니다. 원본 데이터는 읽기만 하며 수정하지 않습니다.
 *
 *  출처별 로더는 LINKED_LOADERS 레지스트리에 등록되어 있어, 향후 업무 유형을 추가할 때
 *  core/linkedMapping.ts 의 변환 함수와 함께 한 항목만 추가하면 됩니다.
 */

import { collection, doc, getDoc, getDocs, query, where } from 'firebase/firestore';
import { db } from '../../utils/firebase';
import { getCachedInspectionSchedules } from '../../services/inspectionRepository';
import { loadLegalAssetsBySite, loadLegalTrainingsBySite } from '../../utils/legalSync';
import { syncActionsFromRemote, resolveImprovementActionScope } from '../../utils/improvementSync';
import { getAssignments, getInspectionRecordsForSite, getActionsForSite } from '../../utils/selfInspectionService';
import { fetchNoticeTasks } from '../../utils/noticeService';
import { fetchAllAnnualRecordsForAdmin } from '../../services/monthlyChecklistService';
import { trackFirestoreRead } from '../../utils/firestoreUsageTracker';
import type { CurrentUser } from '../../types';
import { CalendarItem, LinkedSourceType, LINKED_SOURCE_LABELS } from './core/types';
import {
  inRange, mapImprovementAction, mapInspectionSchedule, mapLegalInspectionAsset, mapLegalTrainingRecord,
  mapMonthlyChecklistRecord, mapNoticeTask, mapRiskAssessmentStatus, mapSelfInspectionAction, mapSelfInspectionAssignment,
} from './core/linkedMapping';
import { activeWorkplaces, siteNameOf, CalendarIdentity } from './calendarService';

export interface LinkedLoadContext {
  identity: CalendarIdentity;
  user: CurrentUser;
  siteIds: string[];
  rangeStart: string;
  rangeEnd: string;
  nowMs: number;
  /** 기간 밖이더라도 미완료 기한초과 건 포함 (현황 카드·알림센터용) */
  includeOpenOverdue: boolean;
}

type Loader = (ctx: LinkedLoadContext) => Promise<CalendarItem[]>;

const resolveName = (id: string, fallback?: string) => siteNameOf(id, fallback);

const keep = (ctx: LinkedLoadContext) => (i: CalendarItem | null): i is CalendarItem =>
  !!i && ctx.siteIds.includes(i.siteId) && (inRange(i, ctx.rangeStart, ctx.rangeEnd) || (ctx.includeOpenOverdue && i.status === 'overdue'));

async function perSite<T>(siteIds: string[], fn: (siteId: string) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  // 동시 요청 수를 제한하여 Firestore 부하를 분산합니다.
  for (let i = 0; i < siteIds.length; i += 6) {
    const chunk = await Promise.all(siteIds.slice(i, i + 6).map(fn));
    chunk.forEach(list => out.push(...list));
  }
  return out;
}

const riskCache = new Map<string, { at: number; data: any }>();
const monthlyCache = new Map<string, { at: number; data: any[] }>();
const TTL = 10 * 60 * 1000;

export const LINKED_LOADERS: Record<LinkedSourceType, Loader> = {
  inspection_schedule: async ctx => {
    const list = await getCachedInspectionSchedules(db, false);
    return list.map(s => mapInspectionSchedule(s, resolveName, ctx.nowMs)).filter(keep(ctx));
  },
  legal_inspection: async ctx => {
    const list = await perSite(ctx.siteIds, siteId => loadLegalAssetsBySite(db, siteId, false));
    return list.map(a => mapLegalInspectionAsset(a, resolveName, ctx.nowMs)).filter(keep(ctx));
  },
  legal_training: async ctx => {
    const list = await perSite(ctx.siteIds, siteId => loadLegalTrainingsBySite(db, siteId, false));
    return list.map(t => mapLegalTrainingRecord(t, resolveName, ctx.nowMs)).filter(keep(ctx));
  },
  improvement_action: async ctx => {
    const scope = resolveImprovementActionScope(ctx.user);
    if (scope === 'workplace_unassigned') return [];
    const list = await syncActionsFromRemote(db, false, scope);
    return list.map(a => mapImprovementAction(a, resolveName, ctx.nowMs)).filter(keep(ctx));
  },
  self_inspection: async ctx => {
    const assignments = await getAssignments(false);
    const relevant = assignments.filter(a => a.dueDate && (a.dueDate >= ctx.rangeStart || ctx.includeOpenOverdue) && (a.startDate || a.dueDate) <= ctx.rangeEnd);
    if (!relevant.length) return [];
    const recordsBySite = new Map<string, any[]>();
    await perSite(ctx.siteIds, async siteId => { recordsBySite.set(siteId, await getInspectionRecordsForSite(siteId, false)); return []; });
    const sites = activeWorkplaces().map(w => ({ id: w.id, name: w.name }));
    return relevant.flatMap(a => mapSelfInspectionAssignment(a, sites, recordsBySite, resolveName, ctx.nowMs)).filter(keep(ctx));
  },
  self_inspection_action: async ctx => {
    const list = await perSite(ctx.siteIds, siteId => getActionsForSite(siteId, false));
    return list.map(a => mapSelfInspectionAction(a, resolveName, ctx.nowMs)).filter(keep(ctx));
  },
  notice_task: async ctx => {
    const list = await perSite(ctx.siteIds, siteId => fetchNoticeTasks(undefined, siteId));
    return list.map(t => mapNoticeTask(t, resolveName, ctx.nowMs)).filter(keep(ctx));
  },
  monthly_checklist: async ctx => {
    const years = new Set([Number(ctx.rangeStart.slice(0, 4)), Number(ctx.rangeEnd.slice(0, 4))]);
    const records: any[] = [];
    for (const year of years) {
      if (ctx.identity.isAdmin) {
        records.push(...await fetchAllAnnualRecordsForAdmin(year, false));
      } else {
        for (const siteId of ctx.siteIds) {
          const key = `${siteId}_${year}`;
          const hit = monthlyCache.get(key);
          if (hit && Date.now() - hit.at < TTL) { records.push(...hit.data); continue; }
          const snap = await getDocs(query(collection(db, 'monthly_checklist_records'), where('workplaceId', '==', siteId), where('year', '==', year)));
          trackFirestoreRead('monthly_checklist_records', snap.size, 'safetyCalendar.linked');
          const data = snap.docs.map(d => ({ ...d.data(), id: d.id }));
          monthlyCache.set(key, { at: Date.now(), data });
          records.push(...data);
        }
      }
    }
    return records.flatMap(r => mapMonthlyChecklistRecord(r, resolveName, ctx.nowMs, ctx.rangeStart, ctx.rangeEnd)).filter(keep(ctx));
  },
  risk_assessment: async ctx => {
    const list = await perSite(ctx.siteIds, async siteId => {
      const hit = riskCache.get(siteId);
      let data = hit && Date.now() - hit.at < TTL ? hit.data : null;
      if (!data) {
        const snap = await getDoc(doc(db, 'workplace_status', siteId));
        trackFirestoreRead('workplace_status', 1, 'safetyCalendar.linked');
        data = snap.exists() ? snap.data() : {};
        riskCache.set(siteId, { at: Date.now(), data });
      }
      return mapRiskAssessmentStatus(siteId, data, resolveName, ctx.nowMs);
    });
    return list.filter(keep(ctx));
  },
};

export interface LinkedLoadResult {
  items: CalendarItem[];
  errors: { source: LinkedSourceType; label: string; message: string }[];
}

/** 모든 연동 출처를 병렬 조회. 한 출처가 실패해도 나머지는 표시하고 사유를 반환합니다. */
export async function loadLinkedItems(ctx: LinkedLoadContext, sources: LinkedSourceType[] = Object.keys(LINKED_LOADERS) as LinkedSourceType[]): Promise<LinkedLoadResult> {
  const errors: LinkedLoadResult['errors'] = [];
  const results = await Promise.all(sources.map(async source => {
    try {
      return await LINKED_LOADERS[source](ctx);
    } catch (e: any) {
      console.warn('[SAFETY_CALENDAR_LINKED_FAILED]', source, e);
      const message = e?.code === 'permission-denied' || /permission/i.test(String(e?.message))
        ? '조회 권한이 없습니다 (Google 계정 연결 또는 사업장 권한 확인 필요)'
        : String(e?.message || '조회 실패');
      errors.push({ source, label: LINKED_SOURCE_LABELS[source], message });
      return [] as CalendarItem[];
    }
  }));
  // 동일 키 중복 제거 (원본 ID 기준)
  const seen = new Map<string, CalendarItem>();
  for (const item of results.flat()) if (!seen.has(item.key)) seen.set(item.key, item);
  return { items: [...seen.values()], errors };
}
