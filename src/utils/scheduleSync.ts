/**
 * @file scheduleSync.ts
 * @description 분기별 사업장 점검 계획 일정(InspectionSchedule)의 클라우드 동기화 및 로컬 영속화 캐싱을 관리하는 유틸리티 모듈입니다.
 *             미일정, 기한초과, 임시저장 초안 등 점검 대상 일정들에 대한 실시간 통계 및 실무 알림(Alerts) 생성 분석 기능을 지원합니다.
 */

import { doc, getDocs, setDoc, deleteDoc, collection, Firestore, updateDoc } from 'firebase/firestore';
import { runWithTimeout, isQuotaExceededError } from './firebase';
import { InspectionSchedule, InspectionRecord, InspectionPlanAuditLog } from '../types';
import { logFunctionCall, logEvent } from './logger';
import { isQuarterStringOnOrAfter, isSameQuarter, normalizeQuarter } from './quarterUtils';
import { getCachedInspectionSchedules, updateInspectionSchedulesCache, invalidateInspectionSchedulesFreshness } from '../services/inspectionRepository';

const SCHEDULES_COLLECTION = 'inspection_schedules';

/**
 * 로컬 브라우저 저장소(LocalStorage)에서 점검 일정 목록을 로드하여 반환합니다.
 * 
 * @returns {InspectionSchedule[]} 로컬에 저장되어 있는 점검 일정 배열
 */
export function getSavedSchedules(): InspectionSchedule[] {
  logFunctionCall('scheduleSync.getSavedSchedules');
  const stored = localStorage.getItem('safety_guardians_inspection_schedules');
  if (stored === null) {
    return [];
  }
  try {
    const parsed = JSON.parse(stored);
    return Array.isArray(parsed) ? (parsed as InspectionSchedule[]) : [];
  } catch (e) {
    console.error('Failed to parse inspection schedules from localStorage:', e);
    return [];
  }
}

/**
 * 로컬 브라우저 저장소(LocalStorage)에 점검 일정 목록을 안전하게 기입(영속화)합니다.
 * 주의: Firestore 원격 저장이 확인되지 않은 로컬 변경 시 last_fetched를 갱신하지 않습니다.
 * 
 * @param {InspectionSchedule[]} schedules - 저장할 점검 일정 목록 배열
 * @param {boolean} [updateFetchedTimestamp=false] - last_fetched 타임스탬프 갱신 여부
 * @returns {void}
 */
export function saveSchedules(schedules: InspectionSchedule[], updateFetchedTimestamp: boolean = false): void {
  logFunctionCall('scheduleSync.saveSchedules', { count: schedules.length, updateFetchedTimestamp });
  try {
    localStorage.setItem('safety_guardians_inspection_schedules', JSON.stringify(schedules));
    if (updateFetchedTimestamp) {
      localStorage.setItem('safety_guardians_inspection_schedules_last_fetched', String(Date.now()));
    }
  } catch (e) {
    console.error('Failed to save inspection schedules to localStorage:', e);
  }
}

/**
 * 원격 Cloud Firestore 데이터베이스로부터 점검 일정 목록을 10분 TTL 영속화 캐시를 통해 동기화합니다.
 * 
 * @param {Firestore} db - Firestore 데이터베이스 커넥션 인스턴스
 * @param {boolean} [forceRefresh=false] - 캐시를 무시하고 강제 조회할지 여부
 * @returns {Promise<InspectionSchedule[]>} 동기화 완료된 전체 점검 일정 목록
 */
export async function syncSchedulesFromRemote(db: Firestore, forceRefresh: boolean = false): Promise<InspectionSchedule[]> {
  logFunctionCall('scheduleSync.syncSchedulesFromRemote', { forceRefresh });
  try {
    const list = await getCachedInspectionSchedules(db, forceRefresh);
    return list as InspectionSchedule[];
  } catch (error) {
    if (isQuotaExceededError(error)) {
      console.warn('Firestore quota exceeded during syncSchedulesFromRemote. Using local cache.');
    } else {
      console.error('Failed to sync schedules from remote Firestore:', error);
    }
    return getSavedSchedules();
  }
}

/**
 * 단일 점검 일정 레코드를 원격 Cloud Firestore 및 로컬/메모리 캐시에 영속화 저장합니다.
 * Firestore 저장 성공 시에만 cache freshness(last_fetched)를 최신화하고, 실패 시 로컬 입력은 보존하되 freshness는 무효화합니다.
 * 
 * @param {Firestore} db - Firestore 데이터베이스 커넥션 인스턴스
 * @param {InspectionSchedule} schedule - 저장할 점검 일정 데이터 객체
 * @returns {Promise<void>}
 */
export async function saveScheduleToRemote(db: Firestore, schedule: InspectionSchedule): Promise<void> {
  logFunctionCall('scheduleSync.saveScheduleToRemote', { id: schedule.id, status: schedule.status });
  
  let remoteSuccess = false;
  let writeError: any = null;

  // 1. 원격 Firestore 기입 시도
  try {
    const docRef = doc(db, SCHEDULES_COLLECTION, schedule.id);
    await runWithTimeout(setDoc(docRef, schedule), 2000);
    logEvent('SCHEDULE_SAVE', `Successfully uploaded schedule ${schedule.id} to Cloud Firestore.`);
    remoteSuccess = true;
  } catch (error) {
    writeError = error;
    if (isQuotaExceededError(error)) {
      console.warn(`Firestore quota limit exceeded during saving schedule ${schedule.id}. Kept locally.`);
    } else {
      console.error(`Failed to save schedule ${schedule.id} to remote Firestore:`, error);
    }
  }

  // 2. 로컬 스토리지 데이터 갱신 (로컬 작업분 보존)
  const localList = getSavedSchedules();
  const idx = localList.findIndex(s => s.id === schedule.id);
  
  if (idx > -1) {
    localList[idx] = schedule;
  } else {
    localList.push(schedule);
  }

  if (remoteSuccess) {
    // Firestore write 성공:
    // localStorage schedule 갱신 + memory/repository cache 갱신 + last_fetched = 현재시간
    saveSchedules(localList, true);
    updateInspectionSchedulesCache(localList);
  } else {
    // Firestore write 실패:
    // 로컬 데이터는 보존하되 last_fetched 최신화 금지 & memory remote TTL 무효화
    saveSchedules(localList, false);
    invalidateInspectionSchedulesFreshness();
    if (writeError && !isQuotaExceededError(writeError)) {
      throw writeError;
    }
  }
}

/**
 * 단일 점검 일정 레코드를 원격 Cloud Firestore 및 로컬/메모리 캐시에서 즉각 삭제 처리합니다.
 * Firestore 삭제 성공 시에만 cache freshness(last_fetched)를 최신화하고, 실패 시 freshness는 무효화합니다.
 * 
 * @param {Firestore} db - Firestore 데이터베이스 커넥션 인스턴스
 * @param {string} scheduleId - 삭제할 점검 일정의 고유 식별자 ID
 * @returns {Promise<void>}
 */
export async function deleteScheduleFromRemote(db: Firestore, scheduleId: string): Promise<void> {
  logFunctionCall('scheduleSync.deleteScheduleFromRemote', { scheduleId });
  
  let remoteSuccess = false;
  let deleteError: any = null;

  // 1. 원격 Firestore 삭제 시도
  try {
    const docRef = doc(db, SCHEDULES_COLLECTION, scheduleId);
    await runWithTimeout(deleteDoc(docRef), 2000);
    logEvent('SCHEDULE_DELETE', `Successfully deleted schedule ${scheduleId} from Cloud Firestore.`);
    remoteSuccess = true;
  } catch (error) {
    deleteError = error;
    if (isQuotaExceededError(error)) {
      console.warn(`Firestore quota limit exceeded during deleting schedule ${scheduleId}. Deleted locally.`);
    } else {
      console.error(`Failed to delete schedule ${scheduleId} from remote Firestore:`, error);
    }
  }

  // 2. 로컬 캐시 삭제 처리
  const localList = getSavedSchedules();
  const filtered = localList.filter(s => s.id !== scheduleId);

  if (remoteSuccess) {
    // Firestore delete 성공:
    // localStorage에서 제거 + memory cache 갱신 + last_fetched 최신화
    saveSchedules(filtered, true);
    updateInspectionSchedulesCache(filtered);
  } else {
    // Firestore delete 실패:
    // 로컬 상태는 반영하되 last_fetched 최신화 금지 & memory remote TTL 무효화
    saveSchedules(filtered, false);
    invalidateInspectionSchedulesFreshness();
    if (deleteError && !isQuotaExceededError(deleteError)) {
      throw deleteError;
    }
  }
}

/**
 * 실제 필드 점검 기록(InspectionRecord) 데이터 목록을 분석하여 점검 일정 상태를 최신 현황으로 매칭 동기화합니다.
 * 점검기록 완료 시 '점검완료', 임시저장 시 '임시저장' 또는 '진행중' 상태를 스케줄 상에 실시간 역인계합니다.
 * 
 * @param {InspectionSchedule[]} schedules - 전체 점검 일정 리스트
 * @param {InspectionRecord[]} records - 전체 점검 기록 리스트
 * @returns {InspectionSchedule[]} 점검기록 연동을 완료한 최신화된 점검 일정 리스트
 */
export function reconcileSchedulesWithRecords(
  schedules: InspectionSchedule[],
  records: InspectionRecord[]
): InspectionSchedule[] {
  logFunctionCall('scheduleSync.reconcileSchedulesWithRecords', { schedulesCount: schedules.length, recordsCount: records.length });
  
  const todayStr = new Date().toISOString().split('T')[0];
  
  return schedules.map(schedule => {
    // 점검 제외 또는 취소 상태인 경우 수동 지정 상태를 최우선 보존 (자동 '진행중'/'미점검' 변경 방지)
    if (
      schedule.status === '점검 제외' ||
      schedule.status === 'excluded' ||
      schedule.status === '계획 취소' ||
      schedule.status === 'cancelled'
    ) {
      return schedule;
    }

    // 1. 해당 분기 및 사업장에 매칭되는 점검 기록 검색 (우선순위: inspectionPlanId -> workplaceId + normalized quarter)
    const matchingRecords = records.filter(r => {
      const planIdMatch = (r as any).inspectionPlanId === schedule.id || (r as any).scheduleId === schedule.id;
      if (planIdMatch) return true;

      const sameWp = (r.workplaceId && r.workplaceId === schedule.workplaceId) ||
                     (r.workplaceName && schedule.workplaceName && r.workplaceName.replace(/\s+/g, '') === schedule.workplaceName.replace(/\s+/g, ''));
      const sameQ = isSameQuarter(r.quarter, schedule.quarter);
      return sameWp && sameQ;
    });

    if (matchingRecords.length > 0) {
      // 다수의 점검 기록이 존재할 경우 정밀 정렬 (최종완료 우선 -> 최근 완료일 우선 -> 최근 수정일 우선)
      const sortedRecords = [...matchingRecords].sort((a, b) => {
        const aPlanMatch = (a as any).inspectionPlanId === schedule.id || (a as any).scheduleId === schedule.id ? 1 : 0;
        const bPlanMatch = (b as any).inspectionPlanId === schedule.id || (b as any).scheduleId === schedule.id ? 1 : 0;
        if (aPlanMatch !== bPlanMatch) return bPlanMatch - aPlanMatch;

        const aCompleted = a.status === '완료' || (a as any).status === 'completed' || !!(a as any).finalizedAt || !!(a as any).completedAt ? 1 : 0;
        const bCompleted = b.status === '완료' || (b as any).status === 'completed' || !!(b as any).finalizedAt || !!(b as any).completedAt ? 1 : 0;
        if (aCompleted !== bCompleted) return bCompleted - aCompleted;

        const aTime = new Date((a as any).completedAt || (a as any).finalizedAt || a.date || 0).getTime();
        const bTime = new Date((b as any).completedAt || (b as any).finalizedAt || b.date || 0).getTime();
        return bTime - aTime;
      });

      const matchedRecord = sortedRecords[0];

      const isRecordCompleted = matchedRecord.status === '완료' || 
                                (matchedRecord as any).status === 'completed' || 
                                !!(matchedRecord as any).finalizedAt || 
                                !!(matchedRecord as any).completedAt;

      const isRecordDraft = matchedRecord.isDraft || 
                            matchedRecord.status === '작성중' || 
                            (matchedRecord as any).status === 'draft' || 
                            (matchedRecord as any).status === 'inProgress';
      
      return {
        ...schedule,
        status: isRecordCompleted ? '점검완료' : isRecordDraft ? '임시저장' : '진행중',
        inspectionRecordId: matchedRecord.id,
        linkedInspectionId: matchedRecord.id,
        completedAt: isRecordCompleted ? ((matchedRecord as any).completedAt || (matchedRecord as any).finalizedAt || matchedRecord.date || new Date().toISOString()) : schedule.completedAt,
        updatedAt: new Date().toISOString()
      };
    }

    // 매칭된 기록이 없는 상황에서, 점검 예정일이 오늘보다 이전이라면 '미점검'
    if (schedule.status === '예정' || schedule.status === '진행중') {
      if (schedule.dueDate && schedule.dueDate < todayStr) {
        return {
          ...schedule,
          status: '미점검',
          updatedAt: new Date().toISOString()
        };
      }
    }

    return schedule;
  });
}

/**
 * 현장점검 작성/최종완료 시 연동된 점검계획(InspectionSchedule) 문서의 상태를 클라우드 및 로컬에 실시간 자동 갱신합니다.
 * 
 * @param {Firestore} db - Firestore 데이터베이스 객체
 * @param {InspectionRecord} record - 저장/최종완료된 점검 기록 객체
 * @param {string} [currentUserEmail] - 작성자 이메일
 * @returns {Promise<{ success: boolean; syncedPlanId?: string; errorMsg?: string }>}
 */
export async function syncScheduleStatusFromInspection(
  db: Firestore,
  record: InspectionRecord,
  currentUserEmail?: string
): Promise<{ success: boolean; syncedPlanId?: string; errorMsg?: string }> {
  logFunctionCall('scheduleSync.syncScheduleStatusFromInspection', { recordId: record.id, status: record.status, quarter: record.quarter });
  
  console.log(`[INSPECTION_FINALIZE_START] Syncing schedule status for record ${record.id}, workplace ${record.workplaceId}, quarter ${record.quarter}`);

  try {
    const localSchedules = getSavedSchedules();
    let remoteSchedules: InspectionSchedule[] = [];
    try {
      remoteSchedules = await syncSchedulesFromRemote(db);
    } catch (_) {
      remoteSchedules = localSchedules;
    }

    const allSchedules = remoteSchedules.length > 0 ? remoteSchedules : localSchedules;

    // 매칭 스케줄 탐색 (우선순위: inspectionPlanId -> scheduleId -> workplaceId + normalized quarter)
    const targetSchedule = allSchedules.find(s => {
      if ((record as any).inspectionPlanId && s.id === (record as any).inspectionPlanId) return true;
      if ((record as any).scheduleId && s.id === (record as any).scheduleId) return true;
      const sameWp = (s.workplaceId && s.workplaceId === record.workplaceId) ||
                     (s.workplaceName && record.workplaceName && s.workplaceName.replace(/\s+/g, '') === record.workplaceName.replace(/\s+/g, ''));
      return sameWp && isSameQuarter(s.quarter, record.quarter);
    });

    const isCompleted = record.status === '완료' || (record as any).status === 'completed' || !!(record as any).completedAt || !!(record as any).finalizedAt;
    const newStatus = isCompleted ? '점검완료' : '임시저장';
    const completedAtStr = (record as any).completedAt || (record as any).finalizedAt || record.date || new Date().toISOString();

    if (targetSchedule) {
      const updatedSchedule: InspectionSchedule = {
        ...targetSchedule,
        status: newStatus,
        inspectionRecordId: record.id,
        linkedInspectionId: record.id,
        completedAt: isCompleted ? completedAtStr : targetSchedule.completedAt,
        updatedAt: new Date().toISOString(),
        updatedBy: currentUserEmail || 'system'
      };

      await saveScheduleToRemote(db, updatedSchedule);
      console.log(`[INSPECTION_PLAN_SYNCED] Updated plan document ${targetSchedule.id} status to ${newStatus}`);
      return { success: true, syncedPlanId: targetSchedule.id };
    } else {
      // 계획 문서가 존재하지 않는 경우, 신규 점검계획 문서를 즉시 자동 생성하여 대시보드와 일정 화면에 자동 반영
      const normQ = normalizeQuarter(record.quarter);
      const qKey = normQ ? normQ.key : record.quarter;
      const qLabel = normQ ? normQ.label : record.quarter;
      const newPlanId = `SCH_${record.workplaceId}_${qKey.replace(/[^a-zA-Z0-9]/g, '')}`;

      const createdSchedule: InspectionSchedule = {
        id: newPlanId,
        workplaceId: record.workplaceId,
        workplaceName: record.workplaceName,
        quarter: qLabel,
        dueDate: record.date || new Date().toISOString().split('T')[0],
        inspectorName: record.inspectorPrimary || record.inspectorTeamLeader || '점검자',
        status: newStatus,
        inspectionRecordId: record.id,
        linkedInspectionId: record.id,
        completedAt: isCompleted ? completedAtStr : undefined,
        createdAt: new Date().toISOString(),
        createdBy: currentUserEmail || 'system',
        updatedAt: new Date().toISOString(),
        updatedBy: currentUserEmail || 'system'
      };

      await saveScheduleToRemote(db, createdSchedule);
      console.log(`[INSPECTION_PLAN_SYNCED] Auto-created new plan document ${newPlanId} and marked status as ${newStatus}`);
      return { success: true, syncedPlanId: newPlanId };
    }
  } catch (err: any) {
    console.error('[INSPECTION_PLAN_SYNC_FAILED] Failed to sync schedule status from inspection:', err);
    return { success: false, errorMsg: err.message || String(err) };
  }
}

/**
 * 기존에 이미 현장점검이 완료되었으나 점검계획 문서 상에 완료로 반영되지 않은 모든 완료 기록을
 * 전수 전면 역동기화(Sync Completion Status)합니다.
 * 
 * @param {Firestore} db - Firestore 데이터베이스 커넥션 인스턴스
 * @param {InspectionRecord[]} records - 전체 점검 기록 배열
 * @param {string} [currentUserEmail] - 작업 수행자 이메일
 * @returns {Promise<{ totalPlans: number; completedRecordsFound: number; updatedSchedulesCount: number; alreadyCompletedCount: number }>}
 */
export async function syncAllCompletedRecordsWithSchedules(
  db: Firestore,
  records: InspectionRecord[],
  currentUserEmail?: string
): Promise<{ totalPlans: number; completedRecordsFound: number; updatedSchedulesCount: number; alreadyCompletedCount: number }> {
  logFunctionCall('scheduleSync.syncAllCompletedRecordsWithSchedules', { recordsCount: records.length });

  let remoteSchedules: InspectionSchedule[] = [];
  try {
    remoteSchedules = await syncSchedulesFromRemote(db);
  } catch (_) {
    remoteSchedules = getSavedSchedules();
  }

  const completedRecords = records.filter(r => 
    r.status === '완료' || (r as any).status === 'completed' || !!(r as any).completedAt || !!(r as any).finalizedAt
  );

  let updatedCount = 0;
  let alreadyCompletedCount = 0;

  for (const record of completedRecords) {
    const res = await syncScheduleStatusFromInspection(db, record, currentUserEmail);
    if (res.success) {
      updatedCount++;
    }
  }

  // 최신 스케줄 다시 조회
  const finalSchedules = await syncSchedulesFromRemote(db);

  return {
    totalPlans: finalSchedules.length,
    completedRecordsFound: completedRecords.length,
    updatedSchedulesCount: updatedCount,
    alreadyCompletedCount
  };
}

/**
 * 실무 운영성 향상을 위해 실시간 일정 및 점검 초안 상황을 기반으로 즉각 처리해야 할 시스템 실무 알림(System Alerts)을 산출합니다.
 * 
 * @param {InspectionSchedule[]} schedules - 전체 점검 계획 일정 리스트
 * @param {InspectionRecord[]} records - 전체 점검 기록 리스트
 * @param {string[]} workplaceNames - 전체 운영 사업장명 목록
 * @param {string} targetQuarter - 타깃 대상 분기 (예: "2026년 2분기")
 * @returns {any[]} 화면에 출력할 알림 데이터 일람
 */
export function generateSystemAlerts(
  schedules: InspectionSchedule[],
  records: InspectionRecord[],
  workplaceNames: string[],
  targetQuarter: string
): { id: string; type: 'warning' | 'danger' | 'info'; title: string; message: string; badge?: string }[] {
  logFunctionCall('scheduleSync.generateSystemAlerts', { targetQuarter });
  
  const alerts: { id: string; type: 'warning' | 'danger' | 'info'; title: string; message: string; badge?: string }[] = [];

  // 운영 개시 이전 분기(2026년 3분기 미만)는 알림 산출 대상에서 제어
  if (!isQuarterStringOnOrAfter(targetQuarter)) {
    return alerts;
  }

  const todayStr = new Date().toISOString().split('T')[0];

  // 1. 미예정 사업장 알림 (해당 분기에 일정이 등록되어 있지 않은 공장 식별)
  workplaceNames.forEach(name => {
    const hasSchedule = schedules.some(s => s.workplaceName === name && s.quarter === targetQuarter);
    if (!hasSchedule) {
      alerts.push({
        id: `ALERT_UNSCHEDULED_${name}_${targetQuarter}`,
        type: 'info',
        title: '점검 계획 미수립',
        message: `${name}의 ${targetQuarter} 안전보건 점검 계획 일정이 아직 수립되지 않았습니다.`,
        badge: '계획 미수립'
      });
    }
  });

  // 2. 기한초과 미점검 알림 (점검 예정일이 경과했으나 여전히 점검완료가 아닌 일정, 단 '점검 제외' 및 '계획 취소'는 제외)
  schedules.forEach(schedule => {
    const isExcludedOrCancelled =
      schedule.status === '점검 제외' ||
      schedule.status === 'excluded' ||
      schedule.status === '계획 취소' ||
      schedule.status === 'cancelled';

    if (schedule.quarter === targetQuarter && schedule.status !== '점검완료' && !isExcludedOrCancelled) {
      if (schedule.dueDate && schedule.dueDate < todayStr) {
        alerts.push({
          id: `ALERT_OVERDUE_SCH_${schedule.id}`,
          type: 'danger',
          title: '점검 기한 초과',
          message: `${schedule.workplaceName}의 점검 예정일(${schedule.dueDate})이 경과했으나 완료되지 않았습니다.`,
          badge: '기한 경과'
        });
      }
    }
  });

  // 3. 임시저장 초안 방치 알림 (작성중 상태로 장기 보관된 현장점검 초안 추적)
  records.forEach(record => {
    if (record.quarter === targetQuarter && (record.status === '작성중' || record.isDraft)) {
      alerts.push({
        id: `ALERT_DRAFT_PENDING_${record.id}`,
        type: 'warning',
        title: '임시저장 초안 보관중',
        message: `${record.workplaceName}의 점검 기록이 '${record.status}' 상태로 임시 저장 중입니다. 최종 승인을 완료해주세요.`,
        badge: '임시저장'
      });
    }
  });

  return alerts;
}

/**
 * 점검 계획의 제외, 복원, 일괄 상태 변경 등의 감사 이력을 Firestore 및 LocalStorage에 안전하게 기록합니다.
 */
export async function saveInspectionPlanAuditLog(
  db: Firestore | null,
  auditLog: InspectionPlanAuditLog
): Promise<void> {
  logFunctionCall('scheduleSync.saveInspectionPlanAuditLog', { action: auditLog.action, planId: auditLog.inspectionPlanId });
  
  // 1. LocalStorage 감사 이력 영속화
  try {
    const existingStr = localStorage.getItem('inspection_plan_audit_logs');
    const existing = existingStr ? JSON.parse(existingStr) : [];
    existing.unshift(auditLog);
    localStorage.setItem('inspection_plan_audit_logs', JSON.stringify(existing.slice(0, 500)));
  } catch (err) {
    console.error('Failed to save audit log to localStorage:', err);
  }

  // 2. Firestore 감사 컬렉션 동기화
  if (db) {
    try {
      const docRef = doc(collection(db, 'inspection_plan_audit_logs'), auditLog.id);
      await runWithTimeout(setDoc(docRef, auditLog), 5000);
      logEvent('INSPECTION_PLAN_AUDIT_LOGGED', `Audit log recorded for ${auditLog.workplaceName}`);
    } catch (err) {
      console.warn('Failed to save inspection plan audit log to Firestore:', err);
    }
  }
}
