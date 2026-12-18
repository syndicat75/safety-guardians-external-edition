/**
 * @file q3ActionDiagnostics.ts
 * @description 2026년 3분기(2026-Q3) 개선조치 원본 데이터를 100% READ-ONLY로 전수 진단하는 관리자 전용 진단 모듈입니다.
 *              Firestore 쓰기(setDoc/updateDoc/deleteDoc) 및 로컬스토리지/캐시 변경을 단 1건도 수행하지 않으며,
 *              인증된 관리자 브라우저 세션에서 직접 실DB 원본을 조회해 CASE별 분포와 샘플 표를 산출합니다.
 */

import { collection, getDocs, Firestore } from 'firebase/firestore';
import { ImprovementAction } from '../types';
import { logFunctionCall, logEvent } from './logger';
import { runWithTimeout } from './firebase';
import { trackFirestoreRead } from './firestoreUsageTracker';
import {
  getLocalTodayYMD,
  isCompletedActionStatus,
  isValidImprovementAction,
  resolveActionWorkplaceName
} from './correctiveActionUtils';
import {
  inspectLocalImprovementActionCaches,
  LocalImprovementActionCacheSnapshot
} from './improvementSync';

export type Q3DiagnosticCase =
  | 'NORMAL'
  | 'CASE_A'
  | 'CASE_B'
  | 'CASE_C'
  | 'CASE_D'
  | 'CASE_E'
  | 'GENUINE_OPEN';

export interface Q3ActionDiagnosticRow {
  docId: string;
  id: string;
  workplaceId: string;
  workplaceName: string;
  quarter: string;
  rawStatus: string;
  actionCompletedDate: string;
  finalCompletedDate: string;
  completedAt: string;
  closedAt: string;
  approvedAt: string;
  completionPhotosCount: number;
  reviewer: string;
  assignee: string;
  dueDate: string;
  inspectionId: string;
  sourceInspectionId: string;
  itemId: string;
  checklistItemId: string;
  isDeleted: boolean;
  isDuplicate: boolean;
  duplicateGroupSize: number;
  hasLinkedInspection: boolean;
  classifiedCase: Q3DiagnosticCase;
  caseReason: string;
  updatedAt: string;
  createdAt: string;
}

export interface Q3DuplicatePairSummary {
  pairKey: string;
  inspectionId: string;
  itemId: string;
  docIds: string[];
  statuses: string[];
}

export type CacheParityStatus = 'SYNCED' | 'CACHE_SCOPE_CORRUPTION' | 'STALE_OR_PARTIAL_CACHE';

export interface FirestoreVsPcCacheParity {
  parityStatus: CacheParityStatus;
  parityReasons: string[];
  firestoreTotalRaw: number;
  firestoreValidCount: number;
  pcAdminAllCount: number;
  renderedUiCount: number;
  legacyGlobalExists: boolean;
  legacyGlobalCount: number;
  workplaceCacheCountTotal: number;
  pcCacheSnapshot: LocalImprovementActionCacheSnapshot;
}

export interface Q3DiagnosticSummary {
  executedAt: string;
  todayYMD: string;
  readOnlyVerified: true;
  firestoreWriteCount: 0;
  totalActionsInDb: number;
  validActionsInDb: number;
  totalInspectionsInDb: number;
  q3ActionCount: number;
  q4ActionCount: number;
  completionEvidenceCountAll: number;
  allDuplicatePairCount: number;
  rawStatusDistAll: Record<string, number>;
  workplaceCountsAll: Record<string, number>;
  rawStatusDist: Record<string, number>;
  caseCounts: Record<Q3DiagnosticCase, number>;
  duplicatePairCount: number;
  duplicateDocCount: number;
  duplicatePairs: Q3DuplicatePairSummary[];
  missingInspectionCount: number;
  deletionLogCount: number;
  auditLogCount: number;
  revisionHistoryCount: number;
  cacheParity: FirestoreVsPcCacheParity;
  rows: Q3ActionDiagnosticRow[];
  warnings: string[];
}

/**
 * 개선조치 원본 문서가 2026년 3분기(2026-Q3) 대상인지 판별합니다.
 *
 * @param {any} raw - Firestore improvement_actions 원본 문서 데이터
 * @returns {boolean} 2026-Q3 진단 대상 여부
 */
export function isQ3TargetAction(raw: any): boolean {
  logFunctionCall('q3ActionDiagnostics.isQ3TargetAction', { id: raw?.id });
  if (!raw || typeof raw !== 'object') return false;

  const quarterStr = String(raw.quarter || '').trim();
  const normalizedQ = quarterStr.toUpperCase().replace(/\s+/g, '');

  // 명시적으로 타 분기(1, 2, 4분기)로 지정된 경우 제외
  if (
    normalizedQ &&
    (normalizedQ.includes('1분기') ||
      normalizedQ.includes('2분기') ||
      normalizedQ.includes('4분기') ||
      normalizedQ.includes('Q1') ||
      normalizedQ.includes('Q2') ||
      normalizedQ.includes('Q4'))
  ) {
    return false;
  }

  // 1순위: quarter 필드가 2026년 3분기 계열인 경우
  if (
    normalizedQ.includes('2026') &&
    (normalizedQ.includes('3분기') || normalizedQ.includes('Q3') || normalizedQ.includes('3Q'))
  ) {
    return true;
  }

  // 2순위: 점검일자가 2026년 7~9월인 경우
  const inspDate = String(raw.inspectionDate || '').trim().slice(0, 10);
  if (/^2026-0(7|8|9)-/.test(inspDate)) {
    return true;
  }

  // 3순위: quarter 및 inspectionDate가 불명확하지만 조치기한이 2026-09인 경우
  const dueDate = String(raw.dueDate || '').trim().slice(0, 10);
  if (!normalizedQ && !inspDate && /^2026-09-/.test(dueDate)) {
    return true;
  }

  return false;
}

/**
 * 원시 Q3 문서 배열과 보조 컬렉션 스냅샷을 기반으로 순수 인메모리 CASE 분류를 수행합니다.
 * 외부 I/O나 쓰기를 전혀 일으키지 않으며 단위 테스트(TEST 8)에서도 직접 호출할 수 있습니다.
 *
 * @param {Array<{ docId: string; data: any }>} rawActionDocs - improvement_actions 원시 문서 목록
 * @param {Set<string>} inspectionIdSet - inspections 컬렉션에 존재하는 문서 ID 집합
 * @param {{ todayYMD?: string; deletionLogCount?: number; auditLogCount?: number; revisionHistoryCount?: number; warnings?: string[] }} [meta] - 메타 정보
 * @returns {Q3DiagnosticSummary} READ-ONLY Q3 진단 결과 요약
 */
/**
 * 개선조치 원본 문서가 2026년 4분기(2026-Q4) 대상인지 판별합니다.
 *
 * @param {any} raw - Firestore improvement_actions 원본 문서 데이터
 * @returns {boolean} 2026-Q4 대상 여부
 */
export function isQ4TargetAction(raw: any): boolean {
  logFunctionCall('q3ActionDiagnostics.isQ4TargetAction', { id: raw?.id });
  if (!raw || typeof raw !== 'object') return false;

  const quarterStr = String(raw.quarter || '').trim();
  const normalizedQ = quarterStr.toUpperCase().replace(/\s+/g, '');

  if (
    normalizedQ.includes('2026') &&
    (normalizedQ.includes('4분기') || normalizedQ.includes('Q4') || normalizedQ.includes('4Q'))
  ) {
    return true;
  }

  const inspDate = String(raw.inspectionDate || '').trim().slice(0, 10);
  if (/^2026-(10|11|12)-/.test(inspDate)) {
    return true;
  }

  return false;
}

/**
 * Firestore 실원본 집계 수치와 현재 PC 로컬 캐시/UI 렌더링 건수를 100% READ-ONLY로 비교합니다.
 *
 * @param {number} firestoreTotalRaw - Firestore improvement_actions 전체 원시 문서 수
 * @param {number} firestoreValidCount - 유효 개선조치 문서 수
 * @param {number} renderedUiCount - 현재 UI 렌더링 actions state 건수
 * @param {LocalImprovementActionCacheSnapshot} [snapshotOverride] - 테스트용 로컬 캐시 스냅샷
 * @returns {FirestoreVsPcCacheParity} 정합성 판정 결과
 */
export function compareFirestoreVsPcCache(
  firestoreTotalRaw: number,
  firestoreValidCount: number,
  renderedUiCount: number,
  snapshotOverride?: LocalImprovementActionCacheSnapshot
): FirestoreVsPcCacheParity {
  logFunctionCall('q3ActionDiagnostics.compareFirestoreVsPcCache', {
    firestoreTotalRaw,
    firestoreValidCount,
    renderedUiCount
  });

  const pcCacheSnapshot = snapshotOverride || inspectLocalImprovementActionCaches();
  const parityReasons: string[] = [];
  let parityStatus: CacheParityStatus = 'SYNCED';

  if (pcCacheSnapshot.legacyGlobalExists) {
    parityStatus = 'CACHE_SCOPE_CORRUPTION';
    parityReasons.push(
      `레거시 글로벌 캐시 키(safety_guardians_improvement_actions: ${pcCacheSnapshot.legacyGlobalCount}건) 잔존`
    );
  }

  if (pcCacheSnapshot.otherScopeMismatchKeys.length > 0) {
    parityStatus = 'CACHE_SCOPE_CORRUPTION';
    parityReasons.push(
      `스코프 메타 불일치/구형 포맷 캐시 키 ${pcCacheSnapshot.otherScopeMismatchKeys.length}개 탐지`
    );
  }

  if (pcCacheSnapshot.adminAllMeta && pcCacheSnapshot.adminAllCount !== firestoreTotalRaw && pcCacheSnapshot.adminAllCount !== firestoreValidCount) {
    parityStatus = 'CACHE_SCOPE_CORRUPTION';
    parityReasons.push(
      `PC admin_all 캐시(${pcCacheSnapshot.adminAllCount}건) != Firestore 실원본(전체 ${firestoreTotalRaw}건 / 유효 ${firestoreValidCount}건)`
    );
  } else if (!pcCacheSnapshot.adminAllMeta && firestoreTotalRaw > 0) {
    parityStatus = parityStatus === 'CACHE_SCOPE_CORRUPTION' ? parityStatus : 'STALE_OR_PARTIAL_CACHE';
    parityReasons.push('PC admin_all 캐시가 아직 초기화되지 않음 (클라우드 즉시 동기화 필요)');
  }

  if (renderedUiCount !== firestoreTotalRaw && renderedUiCount !== firestoreValidCount) {
    if (parityStatus === 'SYNCED') {
      parityStatus = 'STALE_OR_PARTIAL_CACHE';
    }
    parityReasons.push(
      `현재 화면 UI actions state(${renderedUiCount}건) != Firestore 실원본(전체 ${firestoreTotalRaw}건 / 유효 ${firestoreValidCount}건)`
    );
  }

  const workplaceCacheCountTotal = pcCacheSnapshot.workplaceCaches.reduce((acc, w) => acc + w.count, 0);

  return {
    parityStatus,
    parityReasons,
    firestoreTotalRaw,
    firestoreValidCount,
    pcAdminAllCount: pcCacheSnapshot.adminAllCount,
    renderedUiCount,
    legacyGlobalExists: pcCacheSnapshot.legacyGlobalExists,
    legacyGlobalCount: pcCacheSnapshot.legacyGlobalCount,
    workplaceCacheCountTotal,
    pcCacheSnapshot
  };
}

/**
 * 원시 문서 배열과 보조 컬렉션 스냅샷을 기반으로 순수 인메모리 전체/Q3 진단 및 PC 캐시 비교를 수행합니다.
 * 외부 I/O나 쓰기를 전혀 일으키지 않으며 단위 테스트에서도 직접 호출할 수 있습니다.
 *
 * @param {Array<{ docId: string; data: any }>} rawActionDocs - improvement_actions 원시 문서 목록
 * @param {Set<string>} inspectionIdSet - inspections 컬렉션에 존재하는 문서 ID 집합
 * @param {object} [meta] - 메타 정보 및 UI 렌더링 건수
 * @returns {Q3DiagnosticSummary} READ-ONLY 진단 결과 요약
 */
export function buildQ3DiagnosticReportFromRaw(
  rawActionDocs: Array<{ docId: string; data: any }>,
  inspectionIdSet: Set<string>,
  meta?: {
    todayYMD?: string;
    totalInspectionsInDb?: number;
    deletionLogCount?: number;
    auditLogCount?: number;
    revisionHistoryCount?: number;
    renderedUiCount?: number;
    pcCacheSnapshot?: LocalImprovementActionCacheSnapshot;
    warnings?: string[];
  }
): Q3DiagnosticSummary {
  logFunctionCall('q3ActionDiagnostics.buildQ3DiagnosticReportFromRaw', {
    totalRawDocs: rawActionDocs?.length || 0,
    inspectionCount: inspectionIdSet?.size || 0
  });

  const todayYMD = meta?.todayYMD || getLocalTodayYMD();
  const warnings = [...(meta?.warnings || [])];
  const rawStatusDist: Record<string, number> = {};
  const rawStatusDistAll: Record<string, number> = {};
  const workplaceCountsAll: Record<string, number> = {};
  const caseCounts: Record<Q3DiagnosticCase, number> = {
    NORMAL: 0,
    CASE_A: 0,
    CASE_B: 0,
    CASE_C: 0,
    CASE_D: 0,
    CASE_E: 0,
    GENUINE_OPEN: 0
  };

  let validActionsInDb = 0;
  let q4ActionCount = 0;
  let completionEvidenceCountAll = 0;
  const allPairGroups = new Map<string, number>();

  (rawActionDocs || []).forEach(entry => {
    const d = entry?.data || {};
    if (isValidImprovementAction({ ...d, id: d.id || entry.docId } as ImprovementAction)) {
      validActionsInDb++;
    }
    const rawS = String(d.status ?? '').trim() || '(empty)';
    rawStatusDistAll[rawS] = (rawStatusDistAll[rawS] || 0) + 1;

    const wpName = resolveActionWorkplaceName({ ...d, id: d.id || entry.docId } as ImprovementAction) || '(사업장 미확인)';
    workplaceCountsAll[wpName] = (workplaceCountsAll[wpName] || 0) + 1;

    if (isQ4TargetAction(d)) {
      q4ActionCount++;
    }

    const photosCnt =
      (Array.isArray(d.completionPhotos) ? d.completionPhotos.length : 0) +
      (Array.isArray(d.actionPhotos) ? d.actionPhotos.length : 0) +
      (Array.isArray(d.afterPhotos) ? d.afterPhotos.length : 0);
    if (
      d.actionCompletedDate ||
      d.finalCompletedDate ||
      d.completedAt ||
      d.closedAt ||
      d.approvedAt ||
      photosCnt > 0
    ) {
      completionEvidenceCountAll++;
    }

    const inspId = String(d.inspectionId || d.sourceInspectionId || d.checklistRecordId || '').trim();
    const itemId = String(d.itemId || d.checklistItemId || d.sourceChecklistItemId || d.questionId || '').trim();
    if (inspId && itemId) {
      const k = `${inspId}::${itemId}`;
      allPairGroups.set(k, (allPairGroups.get(k) || 0) + 1);
    }
  });

  let allDuplicatePairCount = 0;
  allPairGroups.forEach(cnt => {
    if (cnt > 1) allDuplicatePairCount++;
  });

  // 1. Q3 대상 필터링
  const q3Docs = (rawActionDocs || []).filter(entry => isQ3TargetAction(entry?.data));

  // 2. (inspectionId, itemId) 쌍별 중복 그룹핑
  const pairGroups = new Map<string, Array<{ docId: string; data: any }>>();
  q3Docs.forEach(entry => {
    const d = entry.data || {};
    const inspId = String(d.inspectionId || d.sourceInspectionId || d.checklistRecordId || '').trim();
    const itemId = String(d.itemId || d.checklistItemId || d.sourceChecklistItemId || d.questionId || '').trim();
    if (inspId && itemId) {
      const pairKey = `${inspId}::${itemId}`;
      const list = pairGroups.get(pairKey) || [];
      list.push(entry);
      pairGroups.set(pairKey, list);
    }
  });

  const duplicatePairs: Q3DuplicatePairSummary[] = [];
  pairGroups.forEach((group, pairKey) => {
    if (group.length > 1) {
      const [inspectionId, itemId] = pairKey.split('::');
      duplicatePairs.push({
        pairKey,
        inspectionId,
        itemId,
        docIds: group.map(g => g.docId),
        statuses: group.map(g => String(g.data?.status ?? '(empty)'))
      });
    }
  });

  let missingInspectionCount = 0;
  let duplicateDocCount = 0;

  // 3. 개별 문서 정밀 분석 및 CASE 분류
  const rows: Q3ActionDiagnosticRow[] = q3Docs.map(({ docId, data }) => {
    const d = data || {};
    const rawStatus = String(d.status ?? '').trim() || '(empty)';
    rawStatusDist[rawStatus] = (rawStatusDist[rawStatus] || 0) + 1;

    const inspectionId = String(d.inspectionId || '').trim();
    const sourceInspectionId = String(d.sourceInspectionId || '').trim();
    const itemId = String(d.itemId || '').trim();
    const checklistItemId = String(d.checklistItemId || d.sourceChecklistItemId || '').trim();

    const effectiveInspId = inspectionId || sourceInspectionId || String(d.checklistRecordId || '').trim();
    const effectiveItemId = itemId || checklistItemId || String(d.questionId || '').trim();
    const pairKey = effectiveInspId && effectiveItemId ? `${effectiveInspId}::${effectiveItemId}` : '';
    const duplicateGroupSize = pairKey ? (pairGroups.get(pairKey)?.length || 1) : 1;
    const isDuplicate = duplicateGroupSize > 1;
    if (isDuplicate) duplicateDocCount++;

    const hasLinkedInspection = effectiveInspId ? inspectionIdSet.has(effectiveInspId) : false;
    if (!hasLinkedInspection) missingInspectionCount++;

    const completionPhotosCount =
      (Array.isArray(d.completionPhotos) ? d.completionPhotos.length : 0) +
      (Array.isArray(d.actionPhotos) ? d.actionPhotos.length : 0) +
      (Array.isArray(d.afterPhotos) ? d.afterPhotos.length : 0);

    const actionCompletedDate = String(d.actionCompletedDate || '').trim();
    const finalCompletedDate = String(d.finalCompletedDate || '').trim();
    const completedAt = String(d.completedAt || '').trim();
    const closedAt = String(d.closedAt || '').trim();
    const approvedAt = String(d.approvedAt || '').trim();
    const reviewer = String(d.reviewer || '').trim();
    const assignee = String(d.assignee || '').trim();
    const dueDate = String(d.dueDate || '').trim();
    const isDeleted = Boolean(d.isDeleted) || rawStatus.toLowerCase() === 'deleted';

    const hasFinalEvidence = Boolean(finalCompletedDate || completedAt || closedAt || approvedAt);
    const hasSubmissionEvidence = Boolean(
      actionCompletedDate || completionPhotosCount > 0 || String(d.actionContent || '').trim()
    );
    const isCompletedRaw = isCompletedActionStatus(rawStatus);
    const isDuePast = Boolean(dueDate && /^\d{4}-\d{2}-\d{2}$/.test(dueDate.slice(0, 10)) && dueDate.slice(0, 10) < todayYMD);

    let classifiedCase: Q3DiagnosticCase = 'GENUINE_OPEN';
    let caseReason = '';

    if (isDuplicate) {
      classifiedCase = 'CASE_B';
      caseReason = `동일 (inspectionId=${effectiveInspId}, itemId=${effectiveItemId}) 중복 문서 ${duplicateGroupSize}건 공존 (raw=${rawStatus})`;
    } else if (isDeleted || !hasLinkedInspection) {
      classifiedCase = 'CASE_D';
      caseReason = isDeleted
        ? `소프트 삭제/deleted 상태 (raw=${rawStatus}, isDeleted=${String(d.isDeleted)})`
        : `원본 inspection(${effectiveInspId || '없음'}) 미연결 고아 문서`;
    } else if ((rawStatus === '기한초과' || rawStatus.toLowerCase() === 'overdue') && (hasFinalEvidence || hasSubmissionEvidence)) {
      classifiedCase = 'CASE_A';
      caseReason = hasFinalEvidence
        ? `최종완료/종결 증적 보유 상태에서 raw status='${rawStatus}'로 오염됨`
        : `조치내용/완료사진/완료일 보유 상태에서 raw status='${rawStatus}'로 덮어써짐`;
    } else if (!isCompletedRaw && hasFinalEvidence) {
      classifiedCase = 'CASE_A';
      caseReason = `완료 타임스탬프(${finalCompletedDate || completedAt || closedAt || approvedAt}) 존재하나 raw status='${rawStatus}'`;
    } else if (rawStatus === '검토중') {
      classifiedCase = 'CASE_C';
      caseReason = isDuePast
        ? `검토중 상태이며 조치기한(${dueDate}) 경과 (파생 기한경과 대상)`
        : '검토중(승인 대기) 상태 유지';
    } else if (isCompletedRaw) {
      if (rawStatus === '최종완료') {
        classifiedCase = 'NORMAL';
        caseReason = '정상 최종완료 상태 유지';
      } else {
        classifiedCase = 'CASE_E';
        caseReason = `비표준/구형 완료 표기(raw status='${rawStatus}') — 완료 계열 정규화 대상`;
      }
    } else if (rawStatus === '기한초과' || rawStatus.toLowerCase() === 'overdue') {
      classifiedCase = 'CASE_E';
      caseReason = `완료 증적 없는 raw status='${rawStatus}' (과거 persist된 기한초과 값)`;
    } else {
      classifiedCase = 'GENUINE_OPEN';
      caseReason = `진행중/미완료 원시 상태(raw=${rawStatus})`;
    }

    caseCounts[classifiedCase]++;

    return {
      docId,
      id: String(d.id || docId),
      workplaceId: String(d.workplaceId || d.siteId || d.businessId || ''),
      workplaceName: resolveActionWorkplaceName({ ...d, id: d.id || docId } as ImprovementAction),
      quarter: String(d.quarter || ''),
      rawStatus,
      actionCompletedDate,
      finalCompletedDate,
      completedAt,
      closedAt,
      approvedAt,
      completionPhotosCount,
      reviewer,
      assignee,
      dueDate,
      inspectionId,
      sourceInspectionId,
      itemId,
      checklistItemId,
      isDeleted,
      isDuplicate,
      duplicateGroupSize,
      hasLinkedInspection,
      classifiedCase,
      caseReason,
      updatedAt: String(d.updatedAt || ''),
      createdAt: String(d.createdAt || '')
    };
  });

  // 비정상/오염 의심 CASE 우선, 그 다음 사업장명 순 정렬
  const caseRank: Record<Q3DiagnosticCase, number> = {
    CASE_A: 1,
    CASE_B: 2,
    CASE_C: 3,
    CASE_D: 4,
    CASE_E: 5,
    GENUINE_OPEN: 6,
    NORMAL: 7
  };
  rows.sort((a, b) => {
    const rankDiff = caseRank[a.classifiedCase] - caseRank[b.classifiedCase];
    if (rankDiff !== 0) return rankDiff;
    return a.workplaceName.localeCompare(b.workplaceName, 'ko');
  });

  const cacheParity = compareFirestoreVsPcCache(
    rawActionDocs.length,
    validActionsInDb,
    meta?.renderedUiCount ?? 0,
    meta?.pcCacheSnapshot
  );

  return {
    executedAt: new Date().toISOString(),
    todayYMD,
    readOnlyVerified: true,
    firestoreWriteCount: 0,
    totalActionsInDb: rawActionDocs.length,
    validActionsInDb,
    totalInspectionsInDb: meta?.totalInspectionsInDb ?? inspectionIdSet.size,
    q3ActionCount: rows.length,
    q4ActionCount,
    completionEvidenceCountAll,
    allDuplicatePairCount,
    rawStatusDistAll,
    workplaceCountsAll,
    rawStatusDist,
    caseCounts,
    duplicatePairCount: duplicatePairs.length,
    duplicateDocCount,
    duplicatePairs,
    missingInspectionCount,
    deletionLogCount: meta?.deletionLogCount ?? 0,
    auditLogCount: meta?.auditLogCount ?? 0,
    revisionHistoryCount: meta?.revisionHistoryCount ?? 0,
    cacheParity,
    rows,
    warnings
  };
}

/**
 * Firestore 실DB에서 전체 및 2026-Q3 개선조치와 PC 로컬 캐시 현황을 100% READ-ONLY로 조회/비교합니다.
 * - Firestore write/delete/cache update는 0회입니다.
 *
 * @param {Firestore} firestoreDb - Firestore 인스턴스
 * @param {{ renderedUiCount?: number }} [options] - 현재 UI에 렌더링된 actions 건수 등 옵션
 * @returns {Promise<Q3DiagnosticSummary>} 실DB vs PC 캐시 READ-ONLY 진단 결과
 */
export async function diagnoseQ3ImprovementActionsReadOnly(
  firestoreDb: Firestore,
  options?: { renderedUiCount?: number }
): Promise<Q3DiagnosticSummary> {
  logFunctionCall('q3ActionDiagnostics.diagnoseQ3ImprovementActionsReadOnly');
  if (!firestoreDb) {
    throw new Error('Firestore 인스턴스가 초기화되지 않았습니다.');
  }

  const warnings: string[] = [];

  // 1. improvement_actions & inspections 순수 getDocs (캐시 우회, 쓰기 0건)
  const [actionsSnap, inspectionsSnap] = await Promise.all([
    runWithTimeout(getDocs(collection(firestoreDb, 'improvement_actions')), 15000),
    runWithTimeout(getDocs(collection(firestoreDb, 'inspections')), 15000)
  ]);

  trackFirestoreRead('improvement_actions', actionsSnap.size || 1, 'q3ActionDiagnostics.readOnly');
  trackFirestoreRead('inspections', inspectionsSnap.size || 1, 'q3ActionDiagnostics.readOnly');

  const rawActionDocs: Array<{ docId: string; data: any }> = [];
  actionsSnap.forEach(docSnap => {
    rawActionDocs.push({ docId: docSnap.id, data: docSnap.data() });
  });

  const inspectionIdSet = new Set<string>();
  inspectionsSnap.forEach(docSnap => {
    const d = docSnap.data();
    inspectionIdSet.add(docSnap.id);
    if (d?.id) inspectionIdSet.add(String(d.id));
  });

  // 2. 보조 이력/삭제 로그 컬렉션 READ-ONLY 조회
  const safeCountCollection = async (colName: string): Promise<number> => {
    try {
      const snap = await runWithTimeout(getDocs(collection(firestoreDb, colName)), 8000);
      trackFirestoreRead(colName, snap.size || 1, 'q3ActionDiagnostics.readOnly');
      return snap.size;
    } catch (err: any) {
      warnings.push(`${colName} 조회 생략: ${err?.message || '권한 또는 네트워크 오류'}`);
      return 0;
    }
  };

  const [deletionLogCount, auditLogCount, revisionHistoryCount] = await Promise.all([
    safeCountCollection('correctiveActionDeletionLogs'),
    safeCountCollection('corrective_action_audit_logs'),
    safeCountCollection('inspection_revision_history')
  ]);

  const summary = buildQ3DiagnosticReportFromRaw(rawActionDocs, inspectionIdSet, {
    totalInspectionsInDb: inspectionsSnap.size,
    deletionLogCount,
    auditLogCount,
    revisionHistoryCount,
    renderedUiCount: options?.renderedUiCount ?? 0,
    warnings
  });

  logEvent('Q3_ACTION_DIAGNOSTIC_READONLY', 'Completed live Firestore vs PC Cache READ-ONLY diagnostic.', {
    totalActionsInDb: summary.totalActionsInDb,
    q3ActionCount: summary.q3ActionCount,
    q4ActionCount: summary.q4ActionCount,
    parityStatus: summary.cacheParity.parityStatus,
    firestoreWriteCount: summary.firestoreWriteCount
  });

  if (typeof console !== 'undefined') {
    console.log('[FIRESTORE_VS_PC_CACHE_READONLY_DIAGNOSTIC]', {
      executedAt: summary.executedAt,
      firestoreWriteCount: summary.firestoreWriteCount,
      firestoreTotalRaw: summary.totalActionsInDb,
      firestoreValidCount: summary.validActionsInDb,
      q3ActionCount: summary.q3ActionCount,
      q4ActionCount: summary.q4ActionCount,
      completionEvidenceCountAll: summary.completionEvidenceCountAll,
      allDuplicatePairCount: summary.allDuplicatePairCount,
      rawStatusDistAll: summary.rawStatusDistAll,
      pcAdminAllCount: summary.cacheParity.pcAdminAllCount,
      renderedUiCount: summary.cacheParity.renderedUiCount,
      legacyGlobalExists: summary.cacheParity.legacyGlobalExists,
      workplaceCaches: summary.cacheParity.pcCacheSnapshot.workplaceCaches,
      parityStatus: summary.cacheParity.parityStatus,
      parityReasons: summary.cacheParity.parityReasons
    });
    if (console.table && summary.rows.length > 0) {
      console.table(
        summary.rows.slice(0, 50).map(r => ({
          docId: r.docId,
          workplace: r.workplaceName,
          case: r.classifiedCase,
          rawStatus: r.rawStatus,
          dueDate: r.dueDate,
          actionCompletedDate: r.actionCompletedDate,
          finalCompletedDate: r.finalCompletedDate,
          completedAt: r.completedAt,
          closedAt: r.closedAt,
          approvedAt: r.approvedAt,
          photos: r.completionPhotosCount,
          reviewer: r.reviewer,
          inspectionId: r.inspectionId,
          itemId: r.itemId,
          duplicate: r.isDuplicate,
          linkedInsp: r.hasLinkedInspection
        }))
      );
    }
  }

  return summary;
}
