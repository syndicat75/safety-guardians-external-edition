/**
 * @file integrityDiagnosticService.ts
 * @description 데이터 정합성 진단 종합 실행 오케스트레이터 서비스 (READ-ONLY INVARIANT)
 */

import { collection, getDocs, doc, setDoc, query, where, limit } from 'firebase/firestore';
import { db, isQuotaExceededError } from '../../../utils/firebase';
import { isQuotaCurrentlyExceeded, setQuotaExceeded } from '../../../utils/quotaManager';
import { trackFirestoreRead, trackFirestoreWrite, trackCacheHit } from '../../../utils/firestoreUsageTracker';
import { DiagnosticFilterState, IntegrityDiagnosticRun, IntegrityIssue } from '../types';
import { diagnoseInspectionPlanMismatches } from '../diagnostics/inspectionPlanDiagnostic';
import { diagnoseDashboardStatMismatches } from '../diagnostics/dashboardDiagnostic';
import { diagnoseScoreAndGradeMismatches } from '../diagnostics/gradeDiagnostic';
import { diagnoseImprovementLinkMismatches } from '../diagnostics/improvementLinkDiagnostic';
import { diagnoseNoticeDuplicates } from '../diagnostics/noticeDuplicateDiagnostic';
import { diagnoseSignatureMismatches } from '../diagnostics/signatureDiagnostic';
import { diagnoseDrivePhotoMismatches } from '../diagnostics/drivePhotoDiagnostic';
import { diagnoseExclusionStatErrors } from '../diagnostics/exclusionDiagnostic';
import { diagnoseOrphanRecords } from '../diagnostics/orphanRecordDiagnostic';
import { diagnoseDuplicateInspections } from '../diagnostics/duplicateInspectionDiagnostic';
import { InspectionRecord } from '../../../types';

/**
 * 데이터 정합성 진단을 수행하는 통합 메서드 (읽기 전용).
 * 원본 데이터를 절대 수정하거나 물리 삭제하지 않습니다.
 */
export async function runIntegrityDiagnostics(
  filters: DiagnosticFilterState,
  currentUser: { uid: string; name: string },
  preloadedData?: {
    inspections?: InspectionRecord[];
    plans?: any[];
    workplaces?: any[];
    improvementActions?: any[];
    notices?: any[];
    dashboardCaches?: any[];
    signatureHistories?: any[];
    driveMetas?: any[];
  }
): Promise<{ run: IntegrityDiagnosticRun; issues: IntegrityIssue[] }> {
  const startTime = new Date().toISOString();
  const runId = `run_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;

  // 1. 데이터 수집 (전달된 사전적재 데이터 활용 또는 파이어베이스 쿼리)
  let inspections: InspectionRecord[] = preloadedData?.inspections || [];
  let plans: any[] = preloadedData?.plans || [];
  let workplaces: any[] = preloadedData?.workplaces || [];
  let improvementActions: any[] = preloadedData?.improvementActions || [];
  let notices: any[] = preloadedData?.notices || [];
  let dashboardCaches: any[] = preloadedData?.dashboardCaches || [];
  let signatureHistories: any[] = preloadedData?.signatureHistories || [];
  let driveMetas: any[] = preloadedData?.driveMetas || [];

  // 데이터 수집이 비어있으면 원격 Firestore 수집 시도
  if (inspections.length === 0) {
    try {
      const snap = await getDocs(collection(db, 'inspections'));
      trackFirestoreRead('inspections', snap.size, 'integrityDiagnosticService.inspections');
      inspections = snap.docs.map((d) => ({ ...d.data(), id: d.id } as InspectionRecord));
    } catch (e) {
      console.warn('[INTEGRITY_DIAGNOSTIC] Could not load raw inspections from Firestore, using fallback cache.', e);
    }
  } else {
    trackCacheHit('inspections', inspections.length, 'integrityDiagnosticService.preloadedInspections');
  }

  if (plans.length === 0) {
    try {
      const snap = await getDocs(collection(db, 'inspection_plans'));
      trackFirestoreRead('inspection_plans', snap.size, 'integrityDiagnosticService.plans');
      plans = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
    } catch (e) {
      console.warn('[INTEGRITY_DIAGNOSTIC] Could not load inspection_plans.', e);
    }
  }

  if (workplaces.length === 0) {
    try {
      const snap = await getDocs(collection(db, 'workplaces'));
      trackFirestoreRead('workplaces', snap.size, 'integrityDiagnosticService.workplaces');
      workplaces = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
    } catch (e) {
      console.warn('[INTEGRITY_DIAGNOSTIC] Could not load workplaces.', e);
    }
  }

  if (improvementActions.length === 0) {
    try {
      const snap = await getDocs(collection(db, 'improvement_actions'));
      trackFirestoreRead('improvement_actions', snap.size, 'integrityDiagnosticService.improvementActions');
      improvementActions = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
    } catch (e) {
      console.warn('[INTEGRITY_DIAGNOSTIC] Could not load improvement_actions.', e);
    }
  }

  if (notices.length === 0) {
    try {
      const snap = await getDocs(collection(db, 'notices'));
      trackFirestoreRead('notices', snap.size, 'integrityDiagnosticService.notices');
      notices = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
    } catch (e) {
      console.warn('[INTEGRITY_DIAGNOSTIC] Could not load notices.', e);
    }
  }

  if (dashboardCaches.length === 0) {
    try {
      const snap = await getDocs(collection(db, 'dashboard_cache'));
      trackFirestoreRead('dashboard_cache', snap.size, 'integrityDiagnosticService.dashboardCaches');
      dashboardCaches = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
    } catch (e) {
      console.warn('[INTEGRITY_DIAGNOSTIC] Could not load dashboard_cache.', e);
    }
  }

  // 2. 필터링 조건 적용
  let filteredInspections = inspections;
  if (filters.year) {
    filteredInspections = filteredInspections.filter((i) => !i.year || Number(i.year) === filters.year);
  }
  if (filters.quarter !== 'all') {
    filteredInspections = filteredInspections.filter((i) => !i.quarter || i.quarter === filters.quarter);
  }
  if (filters.workplaceId !== 'all') {
    filteredInspections = filteredInspections.filter((i) => i.workplaceId === filters.workplaceId);
  }

  // 3. 10개 진단 모듈 연속 실행
  let allDetectedIssues: IntegrityIssue[] = [];

  // ① 점검완료 ↔ 점검계획 상태 불일치
  if (filters.issueType === 'all' || filters.issueType === 'INSPECTION_PLAN_MISMATCH') {
    allDetectedIssues.push(...diagnoseInspectionPlanMismatches(filteredInspections, plans));
  }

  // ② 대시보드 집계 불일치
  if (filters.issueType === 'all' || filters.issueType === 'DASHBOARD_STAT_MISMATCH') {
    allDetectedIssues.push(...diagnoseDashboardStatMismatches(filteredInspections, plans, workplaces, dashboardCaches));
  }

  // ③ 점수·등급 불일치
  if (filters.issueType === 'all' || filters.issueType === 'SCORE_GRADE_MISMATCH') {
    allDetectedIssues.push(...diagnoseScoreAndGradeMismatches(filteredInspections));
  }

  // ④ 개선요청서 ↔ 원본 체크리스트 연결 누락
  if (filters.issueType === 'all' || filters.issueType === 'IMPROVEMENT_LINK_MISSING') {
    allDetectedIssues.push(...diagnoseImprovementLinkMismatches(filteredInspections, improvementActions));
  }

  // ⑤ 공지사항 중복 문서
  if (filters.issueType === 'all' || filters.issueType === 'NOTICE_DUPLICATE') {
    allDetectedIssues.push(...diagnoseNoticeDuplicates(notices));
  }

  // ⑥ 완료기록 디지털 서명 누락
  if (filters.issueType === 'all' || filters.issueType === 'SIGNATURE_MISSING') {
    allDetectedIssues.push(...diagnoseSignatureMismatches(filteredInspections, signatureHistories));
  }

  // ⑦ Google Drive 사진 ↔ 메타데이터 불일치
  if (filters.issueType === 'all' || filters.issueType === 'DRIVE_PHOTO_MISMATCH') {
    allDetectedIssues.push(...diagnoseDrivePhotoMismatches(filteredInspections, driveMetas));
  }

  // ⑧ 점검 제외 사업장 집계 오류
  if (filters.issueType === 'all' || filters.issueType === 'EXCLUSION_STAT_ERROR') {
    allDetectedIssues.push(...diagnoseExclusionStatErrors(workplaces, dashboardCaches));
  }

  // ⑨ 고아 기록
  if (filters.issueType === 'all' || filters.issueType === 'ORPHAN_RECORD') {
    allDetectedIssues.push(...diagnoseOrphanRecords(filteredInspections, workplaces));
  }

  // ⑩ 중복 점검기록
  if (filters.issueType === 'all' || filters.issueType === 'DUPLICATE_INSPECTION') {
    allDetectedIssues.push(...diagnoseDuplicateInspections(filteredInspections));
  }

  // 추가 심각도/상태 필터링
  if (filters.severity !== 'all') {
    allDetectedIssues = allDetectedIssues.filter((i) => i.severity === filters.severity);
  }
  if (filters.status !== 'all') {
    allDetectedIssues = allDetectedIssues.filter((i) => i.status === filters.status);
  }

  // 4. 통계 카운터 계산
  const totalScannedDocs =
    inspections.length + plans.length + workplaces.length + improvementActions.length + notices.length;

  const summaryCounts = {
    total: allDetectedIssues.length,
    normal: totalScannedDocs - allDetectedIssues.length,
    warning: allDetectedIssues.filter((i) => i.severity === 'warning').length,
    error: allDetectedIssues.filter((i) => i.severity === 'error').length,
    critical: allDetectedIssues.filter((i) => i.severity === 'critical').length,
    automaticRepairable: allDetectedIssues.filter((i) => i.repairability === 'automatic').length,
    reviewRequired: allDetectedIssues.filter((i) => i.repairability === 'reviewRequired').length,
    manualOnly: allDetectedIssues.filter((i) => i.repairability === 'manualOnly').length,
    repaired: allDetectedIssues.filter((i) => i.status === 'repaired').length,
    ignored: allDetectedIssues.filter((i) => i.status === 'ignored').length,
  };

  const runRecord: IntegrityDiagnosticRun = {
    id: runId,
    runAt: startTime,
    runByUid: currentUser.uid,
    runByName: currentUser.name,
    year: filters.year,
    quarter: filters.quarter === 'all' ? undefined : filters.quarter,
    region: filters.region === 'all' ? undefined : filters.region,
    workplaceId: filters.workplaceId === 'all' ? undefined : filters.workplaceId,
    issueTypeFilter: filters.issueType,
    scannedCounts: {
      inspections: inspections.length,
      plans: plans.length,
      workplaces: workplaces.length,
      improvementActions: improvementActions.length,
      notices: notices.length,
      totalDocuments: totalScannedDocs,
    },
    summaryCounts,
    status: 'completed',
  };

  // 5. 진단 실행 이력 저장 (비차단 원자적 작업 - 할당량 초과 시 생략)
  if (!isQuotaCurrentlyExceeded()) {
    try {
      await setDoc(doc(db, 'integrity_diagnostic_runs', runId), runRecord);
      trackFirestoreWrite('integrity_diagnostic_runs', 1, 'integrityDiagnosticService.runRecord');

      // 진단된 이슈 리스트 Firestore 개별 이슈 컬렉션에 적재
      for (const issue of allDetectedIssues) {
        await setDoc(doc(db, 'integrity_issues', issue.id), issue);
      }
      trackFirestoreWrite('integrity_issues', allDetectedIssues.length, 'integrityDiagnosticService.issues');
    } catch (saveErr: any) {
      if (isQuotaExceededError(saveErr)) {
        setQuotaExceeded('write', saveErr);
      }
      console.warn('[INTEGRITY_DIAGNOSTIC] Failed to persist run results to Firestore (read-only mode active):', saveErr);
    }
  }

  return { run: runRecord, issues: allDetectedIssues };
}

/**
 * 이전 진단 이력 목록 조회
 */
export async function getPreviousDiagnosticRuns(limitCount = 10): Promise<IntegrityDiagnosticRun[]> {
  try {
    const snap = await getDocs(collection(db, 'integrity_diagnostic_runs'));
    const list = snap.docs.map((d) => d.data() as IntegrityDiagnosticRun);
    list.sort((a, b) => new Date(b.runAt).getTime() - new Date(a.runAt).getTime());
    return list.slice(0, limitCount);
  } catch (err) {
    console.warn('Failed to fetch diagnostic run history from Firestore', err);
    return [];
  }
}
