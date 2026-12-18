/**
 * @file InspectionScheduler.tsx
 * @description 분기별 사업장 정기 안전보건 점검 일정을 총괄 수립, 배정 및 추적하는 통제 및 관리실 컴포넌트입니다.
 *             점검 제외(Exclusion) 지정, 복원, 일괄 제외, 감사 이력 연동, CSV/PDF 파일 내보내기를 완벽 제공합니다.
 */

import { getCompanyName, getCompanyFileLabel } from '../config/companyBranding';
import React, { useState, useEffect, useMemo } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  Calendar, 
  Clock, 
  User, 
  CheckCircle2, 
  AlertTriangle, 
  AlertCircle, 
  Plus, 
  Trash2, 
  Check, 
  RefreshCw, 
  BarChart2,
  ListFilter,
  ChevronLeft,
  ChevronRight,
  Info,
  CalendarCheck,
  Download,
  Printer,
  RotateCcw,
  FileText,
  CheckSquare,
  Square,
  ShieldAlert,
  X,
  FileX
} from 'lucide-react';
import { db } from '../utils/firebase';
import { InspectionSchedule, InspectionRecord, CurrentUser, InspectionPlanAuditLog } from '../types';
import { WORKPLACES, getRegularInspectionWorkplacesForYear } from '../data/workplaces';
import { 
  getSelectableQuarters, 
  getDefaultOperationQuarterStr, 
  isQuarterStringOnOrAfter, 
  INSPECTION_OPERATION_START_YEAR, 
  INSPECTION_OPERATION_START_QUARTER,
  isSameQuarter 
} from '../utils/quarterUtils';
import { 
  getSavedSchedules, 
  saveScheduleToRemote, 
  deleteScheduleFromRemote, 
  syncSchedulesFromRemote,
  reconcileSchedulesWithRecords,
  generateSystemAlerts,
  syncAllCompletedRecordsWithSchedules,
  saveInspectionPlanAuditLog 
} from '../utils/scheduleSync';
import { logFunctionCall, logEvent } from '../utils/logger';

/**
 * 점검 제외 사유 코드 명칭 매핑
 */
export const EXCLUSION_REASON_CODE_LABELS: Record<string, string> = {
  noApplicableQuestions: '해당 분기 적용 점검문항 없음',
  noRelevantProcess: '해당 공정 미보유',
  noRelevantEquipment: '해당 설비 미보유',
  noRelevantWork: '해당 작업 미실시',
  shutdown: '휴업 또는 가동중단',
  inactive: '비가동',
  other: '기타 (상세 사유 필수 입력)'
};

/**
 * 점검 제외 사유 유효성 검증 함수 (최소 10자 이상, 무의미 단어 배제)
 */
export function validateExclusionReason(reason: string): { isValid: boolean; message?: string } {
  const trimmed = (reason || '').trim();
  if (!trimmed) {
    return { isValid: false, message: '점검 제외 사유를 필수 항목으로 입력해 주세요.' };
  }
  if (trimmed.length < 10) {
    return { 
      isValid: false, 
      message: `점검 제외 사유를 10자 이상 구체적으로 입력해 주세요. (현재 ${trimmed.length}자)` 
    };
  }
  const trivialPatterns = ['해당없음', '해당 없음', '제외', '제외함', '점검제외', '없음', '기타', '3분기제외', '3분기 제외'];
  if (trivialPatterns.some(p => trimmed === p || trimmed.replace(/\s+/g, '') === p)) {
    return { 
      isValid: false, 
      message: '단순/무의미한 텍스트("해당 없음", "제외" 등)는 사유로 사용할 수 없습니다. 상세 사유를 10자 이상 구체적으로 적어주세요.' 
    };
  }
  return { isValid: true };
}

export type CalendarYearMonth = {
  year: number;
  monthIndex: number;
};

export function getCurrentYearMonthKst(): CalendarYearMonth {
  logFunctionCall('getCurrentYearMonthKst');
  const now = new Date();
  const utc = now.getTime() + (now.getTimezoneOffset() * 60000);
  const kst = new Date(utc + (3600000 * 9));

  return {
    year: kst.getFullYear(),
    monthIndex: kst.getMonth(),
  };
}

interface InspectionSchedulerProps {
  currentUser: CurrentUser | null;
  inspections: InspectionRecord[];
  onNavigateToInspection?: (inspectionId: string | null) => void;
}

export default function InspectionScheduler({
  currentUser,
  inspections,
  onNavigateToInspection
}: InspectionSchedulerProps): React.JSX.Element {
  logFunctionCall('InspectionScheduler.Render', { role: currentUser?.role, inspectionsCount: inspections.length });

  // --- 기본 데이터 상태 ---
  const [schedules, setSchedules] = useState<InspectionSchedule[]>([]);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  
  // 조회 및 필터 상태
  const [selectedQuarter, setSelectedQuarter] = useState<string>(() => getDefaultOperationQuarterStr());
  const selectedYear = Number(selectedQuarter.match(/\d{4}/)?.[0] || new Date().getFullYear());
  const yearWorkplaces = getRegularInspectionWorkplacesForYear(selectedYear);
  const [includePastData, setIncludePastData] = useState<boolean>(false);
  const [filterWorkplace, setFilterWorkplace] = useState<string>('');
  const [filterStatus, setFilterStatus] = useState<string>('');
  
  // 단일 일정 등록/수정 모달 폼 상태
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [editingSchedule, setEditingSchedule] = useState<InspectionSchedule | null>(null);
  const [formWorkplaceId, setFormWorkplaceId] = useState<string>('');
  const [formDueDate, setFormDueDate] = useState<string>('');
  const [formInspectorName, setFormInspectorName] = useState<string>('');
  const [formTargetStatus, setFormTargetStatus] = useState<'target' | 'excluded'>('target');
  const [formExclusionReasonCode, setFormExclusionReasonCode] = useState<string>('noApplicableQuestions');
  const [formExclusionReason, setFormExclusionReason] = useState<string>('');
  const [formExclusionBasis, setFormExclusionBasis] = useState<string>('2026년 3분기 적용 점검영역 검토');
  const [formReviewNextQuarter, setFormReviewNextQuarter] = useState<boolean>(true);
  const [formMemo, setFormMemo] = useState<string>('');

  // 다중 일괄 선택 및 일괄 제외 모달 상태
  const [selectedScheduleIds, setSelectedScheduleIds] = useState<string[]>([]);
  const [isBatchModalOpen, setIsBatchModalOpen] = useState<boolean>(false);
  const [batchReasonCode, setBatchReasonCode] = useState<string>('noApplicableQuestions');
  const [batchReason, setBatchReason] = useState<string>('');
  const [batchBasis, setBatchBasis] = useState<string>('2026년 3분기 적용 점검영역 검토');
  const [batchReviewNextQuarter, setBatchReviewNextQuarter] = useState<boolean>(true);

  // 제외 사유 상세조회 모달 상태
  const [viewExclusionModalData, setViewExclusionModalData] = useState<{
    isOpen: boolean;
    schedule: InspectionSchedule;
  } | null>(null);

  // 관리자 작업 최종 확인 팝업 모달 상태
  const [confirmDialogData, setConfirmDialogData] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    workplaceName: string;
    quarter: string;
    reason?: string;
    actionType: 'exclude' | 'restore' | 'batchExclude';
    onConfirm: () => void;
  } | null>(null);

  // 캘린더 월간 조회 조율 상태
  const [currentYear, setCurrentYear] = useState<number>(() => getCurrentYearMonthKst().year);
  const [currentMonth, setCurrentMonth] = useState<number>(() => getCurrentYearMonthKst().monthIndex);

  // --- 1. 컴포넌트 마운트 시 1회 원격 스케줄 로드 효과 (반복 Firestore Read 차단) ---
  useEffect(() => {
    logFunctionCall('InspectionScheduler.MountLoadEffect');
    let active = true;

    const loadData = async () => {
      // (1) 즉시 로컬 캐시 스케줄을 로드하여 화면 깜빡임 없이 표시
      const localSchedules = getSavedSchedules();
      if (localSchedules.length > 0 && active) {
        setSchedules(reconcileSchedulesWithRecords(localSchedules, inspections));
      }

      // (2) 백그라운드에서 원격 스케줄 1회 동기화 (TTL 캐시 지원)
      setIsSyncing(true);
      try {
        const synced = await syncSchedulesFromRemote(db);
        if (active) {
          setSchedules(reconcileSchedulesWithRecords(synced, inspections));
        }
      } catch (err) {
        console.error('Failed to sync schedules inside scheduler mount effect:', err);
      } finally {
        if (active) setIsSyncing(false);
      }
    };

    loadData();

    return () => {
      active = false;
    };
  }, []);

  // --- 2. 점검 기록(inspections) 변경 시 메모리 내 스케줄 상태만 실시간 재정합 (Firestore Read 0회) ---
  useEffect(() => {
    logFunctionCall('InspectionScheduler.MemoryReconcileEffect', { inspectionsCount: inspections.length });
    setSchedules(prev => reconcileSchedulesWithRecords(prev, inspections));
  }, [inspections]);

  const isAdmin = currentUser?.role === 'admin' || (currentUser as any)?.canManageNotices === true;

  // 가용 분기 일람
  const quarterOptions = useMemo(() => {
    const existingFromSchedules = schedules.map(s => s.quarter);
    return getSelectableQuarters(existingFromSchedules, includePastData);
  }, [schedules, includePastData]);

  // 필터링 적용된 스케줄 리스트
  const filteredSchedules = useMemo(() => {
    logFunctionCall('InspectionScheduler.Filter', { selectedQuarter, filterWorkplace, filterStatus, includePastData });
    let list = [...schedules];

    if (!includePastData) {
      list = list.filter(s => isQuarterStringOnOrAfter(s.quarter));
    }

    if (selectedQuarter) {
      list = list.filter(s => isSameQuarter(s.quarter, selectedQuarter));
    }
    
    if (currentUser?.role === 'site' && currentUser?.siteName) {
      list = list.filter(s => s.workplaceName === currentUser.siteName);
    } else if (filterWorkplace) {
      list = list.filter(s => s.workplaceId === filterWorkplace);
    }

    if (filterStatus) {
      if (filterStatus === '점검 제외') {
        list = list.filter(s => s.status === '점검 제외' || s.status === 'excluded');
      } else if (filterStatus === '작성/진행중') {
        list = list.filter(s => s.status === '임시저장' || s.status === '진행중');
      } else if (filterStatus === '점검예정') {
        list = list.filter(s => s.status === '예정' || s.status === 'planned');
      } else if (filterStatus === '점검완료') {
        list = list.filter(s => s.status === '점검완료' || s.status === 'completed');
      } else if (filterStatus === '계획 미수립') {
        list = list.filter(s => s.status === '미예정' || s.status === 'pending');
      } else {
        list = list.filter(s => s.status === filterStatus);
      }
    }

    return list.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  }, [schedules, selectedQuarter, filterWorkplace, filterStatus, currentUser, includePastData]);

  // 실무 긴급 알림 목록 계산
  const systemAlerts = useMemo(() => {
    logFunctionCall('InspectionScheduler.CalculateAlerts', { selectedQuarter });
    const wpNames = yearWorkplaces.map(w => w.name);
    return generateSystemAlerts(schedules, inspections, wpNames, selectedQuarter);
  }, [schedules, inspections, selectedQuarter]);

  // --- 분기별 점검 진척률 및 상태 통계 연산 (핵심 요구사항) ---
  const progressStats = useMemo(() => {
    logFunctionCall('InspectionScheduler.CalculateProgress', { selectedQuarter });
    
    const regularIds = new Set(yearWorkplaces.map(w => w.id));
    const quarterSchedules = schedules.filter(s => isSameQuarter(s.quarter, selectedQuarter) && regularIds.has(s.workplaceId));
    
    // 1. 전체 등록 사업장 수 (29개소)
    const totalRegistered = yearWorkplaces.length;

    // 2. 해당 분기 '점검 제외' 사업장 수
    const excludedSchedules = quarterSchedules.filter(s => s.status === '점검 제외' || s.status === 'excluded');
    const excludedCount = excludedSchedules.length;

    // 3. 실 점검 의무 대상 사업장 수 (완료율 분모) = 전체 등록 - 점검 제외
    const activeTargetTotal = Math.max(0, totalRegistered - excludedCount);

    // 4. 상태별 카운트
    const completed = quarterSchedules.filter(s => s.status === '점검완료' || s.status === 'completed').length;
    const inProgress = quarterSchedules.filter(s => s.status === '임시저장' || s.status === '진행중').length;
    const scheduled = quarterSchedules.filter(s => s.status === '예정' || s.status === 'planned').length;
    
    // 계획 미수립 사업장 수 (등록된 일정 중 미예정이거나 아예 일정 문서가 없는 사업장)
    const scheduledOrExcludedWpIds = new Set(quarterSchedules.map(s => s.workplaceId));
    const unscheduledCount = yearWorkplaces.filter(w => !scheduledOrExcludedWpIds.has(w.id)).length;

    // 5. 점검 완료율 산정 (분모: activeTargetTotal)
    const rate = activeTargetTotal > 0 ? Math.round((completed / activeTargetTotal) * 100) : 0;

    return {
      totalRegistered,
      excludedCount,
      activeTargetTotal,
      scheduled,
      inProgress,
      completed,
      unscheduledCount,
      rate
    };
  }, [schedules, selectedQuarter]);

  // --- 모달 열기 ---
  const handleOpenModal = (schedule: InspectionSchedule | null = null) => {
    logFunctionCall('InspectionScheduler.handleOpenModal', { isEdit: !!schedule });
    if (schedule) {
      setEditingSchedule(schedule);
      setFormWorkplaceId(schedule.workplaceId);
      setFormDueDate(schedule.dueDate || new Date().toISOString().split('T')[0]);
      setFormInspectorName(schedule.inspectorName || currentUser?.name || '');
      const isEx = schedule.status === '점검 제외' || schedule.status === 'excluded';
      setFormTargetStatus(isEx ? 'excluded' : 'target');
      setFormExclusionReasonCode(schedule.exclusionReasonCode || 'noApplicableQuestions');
      setFormExclusionReason(schedule.exclusionReason || '');
      setFormExclusionBasis(schedule.exclusionBasis || '2026년 3분기 적용 점검영역 검토');
      setFormReviewNextQuarter(schedule.reviewNextQuarter !== false);
      setFormMemo(schedule.memo || '');
    } else {
      setEditingSchedule(null);
      const remainingWp = yearWorkplaces.find(wp => 
        !schedules.some(s => s.workplaceId === wp.id && isSameQuarter(s.quarter, selectedQuarter))
      );
      const defaultActiveWp = yearWorkplaces[0];
      setFormWorkplaceId(remainingWp ? remainingWp.id : (defaultActiveWp ? defaultActiveWp.id : ''));
      setFormDueDate(new Date().toISOString().split('T')[0]);
      setFormInspectorName(currentUser?.name || currentUser?.id || '관리자');
      setFormTargetStatus('target');
      setFormExclusionReasonCode('noApplicableQuestions');
      setFormExclusionReason('2026년 3분기 점검표상 적용 가능한 공정·설비·작업항목이 없어 점검대상에서 제외함.');
      setFormExclusionBasis('2026년 3분기 적용 점검영역 검토');
      setFormReviewNextQuarter(true);
      setFormMemo('');
    }
    setIsModalOpen(true);
  };

  // --- 일정 확정 저장 실행 (점검 제외 포함) ---
  const executeSaveSchedule = async () => {
    logFunctionCall('InspectionScheduler.executeSaveSchedule');

    if (!isQuarterStringOnOrAfter(selectedQuarter, INSPECTION_OPERATION_START_YEAR, INSPECTION_OPERATION_START_QUARTER)) {
      alert(`점검계획은 ${INSPECTION_OPERATION_START_YEAR}년 ${INSPECTION_OPERATION_START_QUARTER}분기부터 수립할 수 있습니다.`);
      return;
    }

    if (!formWorkplaceId || !formDueDate || !formInspectorName.trim()) {
      alert('공장선택, 점검예정일 및 배정 점검자명을 빠짐없이 기입해 주십시오.');
      return;
    }

    const matchedWp = yearWorkplaces.find(w => w.id === formWorkplaceId);
    if (!matchedWp) {
      alert(`${selectedYear}년도에는 해당 사업장이 운영대상이 아닙니다. 종료 사업장은 종료연도 다음 해부터 신규 점검계획을 수립할 수 없습니다.`);
      return;
    }

    if (!editingSchedule) {
      const alreadyExists = schedules.some(s => s.workplaceId === formWorkplaceId && s.quarter === selectedQuarter);
      if (alreadyExists) {
        alert('해당 사업장의 이번 분기 점검 계획이 이미 수립되어 있습니다. 수정을 이용하십시오.');
        return;
      }
    }

    // 제외 지정 시 검증
    if (formTargetStatus === 'excluded') {
      const val = validateExclusionReason(formExclusionReason);
      if (!val.isValid) {
        alert(val.message);
        return;
      }
    }

    const scheduleId = editingSchedule?.id || `SCH_${formWorkplaceId}_${Date.now()}`;
    const nextStatus = formTargetStatus === 'excluded' ? '점검 제외' : (editingSchedule?.status === '점검 제외' ? '예정' : (editingSchedule?.status || '예정'));

    const newSchedule: InspectionSchedule = {
      id: scheduleId,
      quarter: selectedQuarter,
      workplaceId: formWorkplaceId,
      workplaceName: matchedWp.name,
      dueDate: formDueDate,
      inspectorName: formInspectorName,
      status: nextStatus,
      inspectionRecordId: editingSchedule?.inspectionRecordId || '',
      createdAt: editingSchedule?.createdAt || new Date().toISOString(),
      createdBy: editingSchedule?.createdBy || currentUser?.id || 'admin',
      updatedAt: new Date().toISOString(),
      updatedBy: currentUser?.id || 'admin'
    };

    if (formTargetStatus === 'excluded') {
      newSchedule.exclusionReasonCode = formExclusionReasonCode as any;
      newSchedule.exclusionReason = formExclusionReason.trim();
      newSchedule.exclusionBasis = formExclusionBasis.trim();
      newSchedule.excludedAt = editingSchedule?.excludedAt || new Date().toISOString();
      newSchedule.excludedByUid = currentUser?.id || 'admin';
      newSchedule.excludedByAccountId = currentUser?.email || currentUser?.id || 'admin';
      newSchedule.excludedByName = currentUser?.name || '관리자';
      newSchedule.reviewNextQuarter = formReviewNextQuarter;
      newSchedule.memo = formMemo;
    }

    try {
      await saveScheduleToRemote(db, newSchedule);
      
      // 감사 로그 작성
      const auditLog: InspectionPlanAuditLog = {
        id: `LOG_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
        action: formTargetStatus === 'excluded' ? 'inspectionExcluded' : 'inspectionStatusChanged',
        inspectionPlanId: scheduleId,
        workplaceId: formWorkplaceId,
        workplaceName: matchedWp.name,
        quarterKey: selectedQuarter,
        previousStatus: editingSchedule?.status || '미예정',
        nextStatus: nextStatus,
        reason: formTargetStatus === 'excluded' ? formExclusionReason : '점검 계획 저장',
        exclusionReasonCode: formTargetStatus === 'excluded' ? formExclusionReasonCode : undefined,
        exclusionBasis: formTargetStatus === 'excluded' ? formExclusionBasis : undefined,
        performedByUid: currentUser?.id || 'admin',
        performedByName: currentUser?.name || '관리자',
        performedAt: new Date().toISOString()
      };

      await saveInspectionPlanAuditLog(db, auditLog);

      setSchedules(prev => {
        const copy = [...prev];
        const idx = copy.findIndex(s => s.id === scheduleId);
        if (idx > -1) {
          copy[idx] = newSchedule;
        } else {
          copy.push(newSchedule);
        }
        return copy;
      });

      setIsModalOpen(false);
      logEvent('SCHEDULE_SAVE_SUCCESS', `Successfully saved schedule for ${newSchedule.workplaceName}`);

      if (formTargetStatus === 'excluded') {
        alert(`${matchedWp.name}이(가) ${selectedQuarter} 점검대상에서 제외되었습니다.\n\n제외사유:\n${formExclusionReason}\n\n대시보드 완료율 분모와 미실시·기한초과 집계에서 제외됩니다.`);
      } else {
        alert('점검 계획 일정이 성공적으로 등록/수정되었습니다.');
      }
    } catch (err) {
      console.error('Failed to save schedule:', err);
      alert('일정 저장 도중 오류가 발생했습니다.');
    }
  };

  // --- 저장 클릭 및 대화상자 확인 분기 ---
  const handleSaveSchedule = () => {
    if (formTargetStatus === 'excluded') {
      const matchedWp = WORKPLACES.find(w => w.id === formWorkplaceId);
      const val = validateExclusionReason(formExclusionReason);
      if (!val.isValid) {
        alert(val.message);
        return;
      }
      setConfirmDialogData({
        isOpen: true,
        title: '사업장 점검 제외 지정 확인',
        message: `해당 사업장을 ${selectedQuarter} 점검대상에서 제외하시겠습니까?`,
        workplaceName: matchedWp?.name || '',
        quarter: selectedQuarter,
        reason: formExclusionReason,
        actionType: 'exclude',
        onConfirm: () => {
          setConfirmDialogData(null);
          executeSaveSchedule();
        }
      });
    } else {
      executeSaveSchedule();
    }
  };

  // --- 점검 제외 상태 해제 / 점검대상으로 복원 ---
  const handleRestoreSchedule = async (schedule: InspectionSchedule) => {
    logFunctionCall('InspectionScheduler.handleRestoreSchedule', { scheduleId: schedule.id });
    
    if (!isAdmin) {
      alert('점검 제외 해제는 관리자 전용 권한입니다.');
      return;
    }

    setConfirmDialogData({
      isOpen: true,
      title: '점검대상으로 복원 확인',
      message: `정말로 [${schedule.workplaceName}]의 점검 제외 상태를 해제하고 ${schedule.quarter} 점검대상으로 복원하시겠습니까?`,
      workplaceName: schedule.workplaceName,
      quarter: schedule.quarter,
      actionType: 'restore',
      onConfirm: async () => {
        setConfirmDialogData(null);
        try {
          const restoredSchedule: InspectionSchedule = {
            ...schedule,
            status: '예정',
            exclusionReleasedAt: new Date().toISOString(),
            exclusionReleasedByUid: currentUser?.id || 'admin',
            exclusionReleasedByName: currentUser?.name || '관리자',
            updatedAt: new Date().toISOString(),
            updatedBy: currentUser?.id || 'admin'
          };

          await saveScheduleToRemote(db, restoredSchedule);

          const auditLog: InspectionPlanAuditLog = {
            id: `LOG_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
            action: 'inspectionExclusionReleased',
            inspectionPlanId: schedule.id,
            workplaceId: schedule.workplaceId,
            workplaceName: schedule.workplaceName,
            quarterKey: schedule.quarter,
            previousStatus: 'excluded',
            nextStatus: 'planned',
            reason: '관리자에 의한 점검대상 복원',
            performedByUid: currentUser?.id || 'admin',
            performedByName: currentUser?.name || '관리자',
            performedAt: new Date().toISOString()
          };

          await saveInspectionPlanAuditLog(db, auditLog);

          setSchedules(prev => prev.map(s => s.id === schedule.id ? restoredSchedule : s));
          alert(`${schedule.workplaceName}이(가) ${schedule.quarter} 점검대상으로 복원되었습니다.`);
        } catch (err) {
          console.error('Failed to restore schedule:', err);
          alert('점검대상 복원 도중 오류가 발생했습니다.');
        }
      }
    });
  };

  // --- 일괄 점검 제외 실행 ---
  const handleExecuteBatchExclude = async () => {
    logFunctionCall('InspectionScheduler.handleExecuteBatchExclude', { count: selectedScheduleIds.length });

    const val = validateExclusionReason(batchReason);
    if (!val.isValid) {
      alert(val.message);
      return;
    }

    const selectedSchedules = filteredSchedules.filter(s => selectedScheduleIds.includes(s.id));
    if (selectedSchedules.length === 0) return;

    setIsBatchModalOpen(false);

    try {
      const nowIso = new Date().toISOString();
      const updatedList: InspectionSchedule[] = [];

      for (const sch of selectedSchedules) {
        const updatedSch: InspectionSchedule = {
          ...sch,
          status: '점검 제외',
          exclusionReasonCode: batchReasonCode as any,
          exclusionReason: batchReason.trim(),
          exclusionBasis: batchBasis.trim(),
          excludedAt: nowIso,
          excludedByUid: currentUser?.id || 'admin',
          excludedByAccountId: currentUser?.email || currentUser?.id || 'admin',
          excludedByName: currentUser?.name || '관리자',
          reviewNextQuarter: batchReviewNextQuarter,
          updatedAt: nowIso,
          updatedBy: currentUser?.id || 'admin'
        };

        await saveScheduleToRemote(db, updatedSch);

        const auditLog: InspectionPlanAuditLog = {
          id: `LOG_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
          action: 'batchInspectionExcluded',
          inspectionPlanId: sch.id,
          workplaceId: sch.workplaceId,
          workplaceName: sch.workplaceName,
          quarterKey: sch.quarter,
          previousStatus: sch.status,
          nextStatus: 'excluded',
          reason: batchReason.trim(),
          exclusionReasonCode: batchReasonCode,
          exclusionBasis: batchBasis.trim(),
          performedByUid: currentUser?.id || 'admin',
          performedByName: currentUser?.name || '관리자',
          performedAt: nowIso
        };

        await saveInspectionPlanAuditLog(db, auditLog);
        updatedList.push(updatedSch);
      }

      setSchedules(prev => prev.map(s => {
        const matched = updatedList.find(u => u.id === s.id);
        return matched || s;
      }));

      setSelectedScheduleIds([]);
      alert(`선택하신 ${updatedList.length}개 사업장이 ${selectedQuarter} 점검대상에서 성공적으로 일괄 제외 처리되었습니다.`);
    } catch (err) {
      console.error('Failed to batch exclude schedules:', err);
      alert('일괄 제외 처리 도중 오류가 발생했습니다.');
    }
  };

  // --- 일정 삭제 제어기 ---
  const handleDeleteSchedule = async (scheduleId: string) => {
    logFunctionCall('InspectionScheduler.handleDeleteSchedule', { scheduleId });
    const target = schedules.find(s => s.id === scheduleId);
    if (!target) return;

    if (target.status === '점검완료' || target.status === 'completed') {
      alert('이미 점검이 수행 완료된 일정은 강제 소멸시킬 수 없습니다.');
      return;
    }

    if (!window.confirm(`정말로 [${target.workplaceName}]의 ${target.quarter} 점검 일정을 삭제하시겠습니까?`)) {
      return;
    }

    try {
      await deleteScheduleFromRemote(db, scheduleId);
      setSchedules(prev => prev.filter(s => s.id !== scheduleId));
      logEvent('SCHEDULE_DELETE_SUCCESS', `Deleted schedule: ${scheduleId}`);
    } catch (err) {
      console.error('Failed to delete schedule:', err);
    }
  };

  // --- 스케줄 상태별 색상 및 라벨 매퍼 ---
  const getScheduleStatusBadge = (status: string) => {
    switch (status) {
      case '점검완료':
      case 'completed':
        return { bg: 'bg-emerald-50 border-emerald-200 text-emerald-700 font-bold', label: '점검완료' };
      case '임시저장':
      case '작성중':
      case '진행중':
      case 'inProgress':
      case 'draft':
        return { bg: 'bg-amber-50 border-amber-200 text-amber-700 font-bold', label: '작성/진행중' };
      case '예정':
      case 'planned':
        return { bg: 'bg-indigo-50 border-indigo-200 text-indigo-700 font-bold', label: '점검예정' };
      case '점검 제외':
      case 'excluded':
        return { bg: 'bg-slate-100 border-slate-300 text-slate-700 font-bold', label: '점검 제외' };
      case '계획 취소':
      case 'cancelled':
        return { bg: 'bg-slate-100 border-slate-200 text-slate-500 font-bold', label: '계획 취소' };
      case '미점검':
        return { bg: 'bg-rose-50 border-rose-200 text-rose-700 font-bold', label: '미점검 (기한경과)' };
      default:
        return { bg: 'bg-rose-50 border-rose-200 text-rose-700 font-bold', label: '계획 미수립' };
    }
  };

  // --- CSV 파일 다운로드 ---
  const handleExportCsv = () => {
    logFunctionCall('InspectionScheduler.handleExportCsv');
    try {
      let csv = '\uFEFF';
      csv += `${getCompanyName()} 정기 안전보건 점검계획 리포트 (${selectedQuarter})\n`;
      csv += `출력일시: ${new Date().toLocaleString('ko-KR')}\n`;
      csv += `전체 사업장: ${progressStats.totalRegistered}개소, 점검대상: ${progressStats.activeTargetTotal}개소, 점검 제외: ${progressStats.excludedCount}개소, 점검완료: ${progressStats.completed}개소, 완료율: ${progressStats.rate}%\n\n`;
      
      csv += '사업장 ID,사업장명,분기,점검예정일,배정점검자,점검대상 상태,제외사유 코드,제외사유 코드명,제외사유 상세,적용 제외 근거,제외처리자,제외처리일,다음분기 재검토\n';

      filteredSchedules.forEach(s => {
        const isEx = s.status === '점검 제외' || s.status === 'excluded';
        const codeName = s.exclusionReasonCode ? (EXCLUSION_REASON_CODE_LABELS[s.exclusionReasonCode] || s.exclusionReasonCode) : '';
        const statusLabel = isEx ? '점검 제외' : s.status;
        const reasonDetail = (s.exclusionReason || '').replace(/"/g, '""').replace(/\n/g, ' ');
        const basis = (s.exclusionBasis || '').replace(/"/g, '""');

        csv += `"${s.workplaceId}","${s.workplaceName}","${s.quarter}","${s.dueDate}","${s.inspectorName}","${statusLabel}","${s.exclusionReasonCode || ''}","${codeName}","${reasonDetail}","${basis}","${s.excludedByName || ''}","${s.excludedAt ? s.excludedAt.split('T')[0] : ''}","${s.reviewNextQuarter !== false ? 'Y' : 'N'}"\n`;
      });

      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${getCompanyFileLabel()}_점검계획_${selectedQuarter}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (e) {
      console.error('Failed to export inspection schedules CSV:', e);
      alert('CSV 내보내기 도중 오류가 발생했습니다.');
    }
  };

  // --- PDF / 인쇄 출력 ---
  const handlePrintPdf = () => {
    logFunctionCall('InspectionScheduler.handlePrintPdf');
    window.print();
  };

  // KST 오늘 날짜
  const todayKst = useMemo(() => {
    logFunctionCall('InspectionScheduler.CalculateTodayKst');
    const now = new Date();
    const utc = now.getTime() + (now.getTimezoneOffset() * 60000);
    const kst = new Date(utc + (3600000 * 9));

    return {
      year: kst.getFullYear(),
      monthIndex: kst.getMonth(),
      day: kst.getDate(),
    };
  }, []);

  const daysInMonth = useMemo(() => {
    const totalDays = new Date(currentYear, currentMonth + 1, 0).getDate();
    const startDay = new Date(currentYear, currentMonth, 1).getDay();
    return { totalDays, startDay };
  }, [currentYear, currentMonth]);

  const monthLabel = useMemo(() => {
    return `${currentYear}년 ${currentMonth + 1}월`;
  }, [currentYear, currentMonth]);

  const getSchedulesForDay = (day: number): InspectionSchedule[] => {
    const formattedDay = String(day).padStart(2, '0');
    const formattedMonth = String(currentMonth + 1).padStart(2, '0');
    const dateStr = `${currentYear}-${formattedMonth}-${formattedDay}`;
    return schedules.filter(s => s.dueDate === dateStr);
  };

  const handleNavigateMonth = (direction: 'prev' | 'next') => {
    if (direction === 'prev') {
      if (currentMonth === 0) {
        setCurrentMonth(11);
        setCurrentYear(prev => prev - 1);
      } else {
        setCurrentMonth(prev => prev - 1);
      }
    } else {
      if (currentMonth === 11) {
        setCurrentMonth(0);
        setCurrentYear(prev => prev + 1);
      } else {
        setCurrentMonth(prev => prev + 1);
      }
    }
  };

  // 다중 체크박스 토글
  const handleToggleSelectAll = () => {
    if (selectedScheduleIds.length === filteredSchedules.length) {
      setSelectedScheduleIds([]);
    } else {
      setSelectedScheduleIds(filteredSchedules.map(s => s.id));
    }
  };

  const handleToggleSelectRow = (id: string) => {
    setSelectedScheduleIds(prev => 
      prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]
    );
  };

  return (
    <div className="w-full bg-slate-50 min-h-screen p-4 md:p-6 print:p-0 print:bg-white" id="inspection-scheduler-root">
      
      {/* 인쇄 전용 헤더 */}
      <div className="hidden print:block mb-6 pb-4 border-b">
        <h1 className="text-xl font-black text-slate-900">{getCompanyName()} 정기 안전보건 점검계획 리포트 ({selectedQuarter})</h1>
        <p className="text-xs text-slate-600 mt-1">
          전체 사업장: {progressStats.totalRegistered}개 | 점검대상: {progressStats.activeTargetTotal}개 | 점검 제외: {progressStats.excludedCount}개 | 점검완료: {progressStats.completed}개 | 완료율: {progressStats.rate}%
        </p>
      </div>

      {/* --- 상단 타이틀 및 신속 동기화 조작계 --- */}
      <div className="mb-6 flex flex-col md:flex-row md:items-center md:justify-between gap-4 print:hidden">
        <div>
          <span className="text-xs font-black tracking-widest text-indigo-600 bg-indigo-50 border border-indigo-100 px-2.5 py-1 rounded-full uppercase">Safety Inspections Plan</span>
          <h2 className="text-xl md:text-2xl font-black text-slate-900 mt-2 flex items-center gap-2">
            <CalendarCheck className="w-6 h-6 text-indigo-600" />
            정기 안전보건 점검계획 수립관리
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            분기별 점검 일정 기획, 배정 및 특정 사업장 “점검 제외” 관리를 통합 제공합니다.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start md:self-auto">
          {/* CSV 다운로드 버튼 */}
          <button
            onClick={handleExportCsv}
            className="py-2 px-3 bg-white text-slate-700 hover:text-indigo-600 border border-slate-200 hover:border-indigo-300 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all shadow-2xs cursor-pointer"
            title="점검계획 CSV 다운로드"
          >
            <Download className="w-3.5 h-3.5 text-indigo-600" />
            CSV 내보내기
          </button>

          {/* PDF 인쇄 버튼 */}
          <button
            onClick={handlePrintPdf}
            className="py-2 px-3 bg-white text-slate-700 hover:text-indigo-600 border border-slate-200 hover:border-indigo-300 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all shadow-2xs cursor-pointer"
            title="보고서 인쇄 / PDF 저장"
          >
            <Printer className="w-3.5 h-3.5 text-indigo-600" />
            인쇄 / PDF
          </button>

          {/* 동기화 버튼 (수동 클릭 시 10분 TTL 캐시를 무시하고 Firestore 최신 데이터 강제 조회) */}
          <button
            onClick={async () => {
              if (isSyncing) return;
              logFunctionCall('InspectionScheduler.ManualSync');
              setIsSyncing(true);
              try {
                const res = await syncAllCompletedRecordsWithSchedules(db, inspections, currentUser?.email);
                const synced = await syncSchedulesFromRemote(db, true);
                setSchedules(reconcileSchedulesWithRecords(synced, inspections));
                alert(`클라우드 점검 일정이 정상 동기화되었습니다.\n\n- 완료 기록 감지: ${res.completedRecordsFound}건\n- 점검계획 상태 갱신: ${res.updatedSchedulesCount}건\n\n대시보드 및 점검일정 화면에 즉시 반영되었습니다.`);
              } catch (e) {
                console.error('Manual sync failed:', e);
                alert('동기화 도중 오류가 발생했습니다.');
              } finally {
                setIsSyncing(false);
              }
            }}
            disabled={isSyncing}
            className={`py-2 px-3.5 rounded-xl text-xs font-extrabold flex items-center gap-1.5 transition-all shadow-2xs border ${
              isSyncing 
                ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed'
                : 'bg-white text-indigo-700 hover:text-white border-indigo-200 hover:bg-indigo-600 hover:border-indigo-600 cursor-pointer'
            }`}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
            {isSyncing ? '동기화 중...' : '동기화'}
          </button>

          {/* 신규 일정 추가 버튼 */}
          {isAdmin && (
            <button
              onClick={() => handleOpenModal(null)}
              className="py-2 px-4 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black rounded-xl shadow-xs flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              신규 점검계획 등록
            </button>
          )}
        </div>
      </div>

      {/* --- 분기 선택 및 진척 분석 대시보드 (Bento Grid) --- */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-6 print:mb-4">
        
        {/* 분기 선택 & 계기 진척률 카드 */}
        <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-xs flex flex-col justify-between">
          <div>
            <div className="flex flex-col gap-1.5 mb-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-400 block uppercase">평가 시기 설정</span>
                <select
                  value={selectedQuarter}
                  onChange={(e) => setSelectedQuarter(e.target.value)}
                  className="bg-slate-50 border border-slate-200 text-slate-700 py-1 px-2.5 rounded-xl text-xs font-bold outline-none cursor-pointer focus:ring-2 focus:ring-indigo-500/20"
                >
                  {quarterOptions.map(q => (
                    <option key={q} value={q}>{q}</option>
                  ))}
                </select>
              </div>
              <p className="text-[10px] text-slate-400 font-medium">
                본 시스템의 정기점검 일정은 2026년 3분기부터 관리합니다.
              </p>
              {isAdmin && (
                <label className="flex items-center gap-1.5 text-[10.5px] text-slate-500 font-semibold cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={includePastData}
                    onChange={(e) => setIncludePastData(e.target.checked)}
                    className="rounded text-indigo-600 focus:ring-indigo-500 w-3.5 h-3.5 cursor-pointer"
                  />
                  <span>운영 시작 이전 자료 포함</span>
                </label>
              )}
            </div>
            
            <div className="flex items-end justify-between">
              <div>
                <span className="text-[10px] font-bold text-slate-400 uppercase">점검 이행 완료율</span>
                <div className="text-3xl font-black text-slate-900 tracking-tight mt-1">
                  {progressStats.rate}%
                </div>
              </div>
              <div className="text-right">
                <span className="text-xs text-indigo-600 font-black bg-indigo-50 border border-indigo-100 px-2.5 py-1 rounded-lg block">
                  {progressStats.completed} / {progressStats.activeTargetTotal} 공장 완수
                </span>
                <span className="text-[10px] text-slate-400 font-semibold block mt-1">
                  (전체 {progressStats.totalRegistered}개소, 점검 제외 {progressStats.excludedCount}개소)
                </span>
              </div>
            </div>
          </div>

          {/* 프로그레스 바 */}
          <div className="mt-4">
            <div className="w-full bg-slate-100 h-2.5 rounded-full overflow-hidden">
              <div 
                className="bg-indigo-600 h-full rounded-full transition-all duration-500" 
                style={{ width: `${progressStats.rate}%` }} 
              />
            </div>
            <div className="flex items-center justify-between mt-2 text-[10px] text-slate-400 font-bold">
              <span>의무 대상: {progressStats.activeTargetTotal}개소</span>
              <span>점검 제외: {progressStats.excludedCount}개소</span>
            </div>
          </div>
        </div>

        {/* 진행 상황 요약 bento 카드 (5개 상태 카드로 확장) */}
        <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-xs grid grid-cols-2 sm:grid-cols-3 gap-3">
          <div className="bg-slate-50 p-3 rounded-xl border border-slate-100">
            <span className="text-[10px] text-slate-400 font-bold block uppercase">점검예정</span>
            <div className="flex items-baseline gap-1 mt-1">
              <span className="text-2xl font-black text-indigo-600">{progressStats.scheduled}</span>
              <span className="text-[10px] text-slate-400 font-bold">개소</span>
            </div>
          </div>

          <div className="bg-slate-50 p-3 rounded-xl border border-slate-100">
            <span className="text-[10px] text-slate-400 font-bold block uppercase">작성/진행중</span>
            <div className="flex items-baseline gap-1 mt-1">
              <span className="text-2xl font-black text-amber-500">{progressStats.inProgress}</span>
              <span className="text-[10px] text-slate-400 font-bold">개소</span>
            </div>
          </div>

          <div className="bg-slate-50 p-3 rounded-xl border border-slate-100">
            <span className="text-[10px] text-slate-400 font-bold block uppercase">점검완료</span>
            <div className="flex items-baseline gap-1 mt-1">
              <span className="text-2xl font-black text-emerald-600">{progressStats.completed}</span>
              <span className="text-[10px] text-slate-400 font-bold">개소</span>
            </div>
          </div>

          <div className="bg-slate-50 p-3 rounded-xl border border-slate-100">
            <span className="text-[10px] text-slate-400 font-bold block uppercase">계획 미수립</span>
            <div className="flex items-baseline gap-1 mt-1">
              <span className="text-2xl font-black text-rose-500">{progressStats.unscheduledCount}</span>
              <span className="text-[10px] text-slate-400 font-bold">개소</span>
            </div>
          </div>

          <div className="bg-slate-100 p-3 rounded-xl border border-slate-200 col-span-2 sm:col-span-1">
            <span className="text-[10px] text-slate-600 font-black block uppercase flex items-center gap-1">
              <FileX className="w-3 h-3 text-slate-500" />
              점검 제외
            </span>
            <div className="flex items-baseline gap-1 mt-1">
              <span className="text-2xl font-black text-slate-700">{progressStats.excludedCount}</span>
              <span className="text-[10px] text-slate-500 font-bold">개소</span>
            </div>
          </div>
        </div>

        {/* 실시간 긴급 실무 알림(System Alerts) 판 */}
        <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-xs flex flex-col justify-between print:hidden">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-bold text-slate-400 uppercase">점검 실무 경보 및 특이사항</span>
            <span className="text-[10px] font-black bg-rose-50 border border-rose-100 text-rose-600 px-1.5 py-0.5 rounded-md">
              {systemAlerts.length}건 감지
            </span>
          </div>

          <div className="overflow-y-auto max-h-[110px] space-y-2 pr-1 custom-scrollbar">
            {systemAlerts.length === 0 ? (
              <div className="text-center py-6 text-slate-400 text-xs font-medium">
                <CheckCircle2 className="w-5 h-5 text-emerald-500 mx-auto mb-1.5" />
                지연 건 없이 정상 운영 중입니다.
              </div>
            ) : (
              systemAlerts.map((alertItem) => (
                <div 
                  key={alertItem.id}
                  className={`p-2 rounded-lg border text-[10.5px] leading-relaxed flex items-start gap-1.5 font-semibold ${
                    alertItem.type === 'danger' 
                      ? 'bg-rose-50/50 border-rose-100 text-rose-900'
                      : alertItem.type === 'warning'
                      ? 'bg-amber-50/50 border-amber-100 text-amber-900'
                      : 'bg-indigo-50/50 border-indigo-100 text-indigo-900'
                  }`}
                >
                  <AlertTriangle className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${
                    alertItem.type === 'danger' ? 'text-rose-600' : alertItem.type === 'warning' ? 'text-amber-500' : 'text-indigo-500'
                  }`} />
                  <div className="flex-1 min-w-0">
                    <div className="font-extrabold flex items-center justify-between">
                      <span>{alertItem.title}</span>
                      <span className="text-[9px] opacity-80">{alertItem.badge}</span>
                    </div>
                    <p className="mt-0.5 text-slate-600 font-medium truncate" title={alertItem.message}>{alertItem.message}</p>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* --- 메인 일정 조회 및 조작 보드 (캘린더 + 목록 테이블) --- */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        
        {/* 1. 세부 계획 목록 및 필터링 테이블 */}
        <div className="bg-white rounded-2xl border border-slate-100 shadow-xs overflow-hidden xl:col-span-2">
          
          {/* 테이블 컨트롤 필터 바 */}
          <div className="p-4 bg-slate-50/50 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3 print:hidden">
            <div className="flex items-center gap-3">
              <span className="text-xs font-black text-slate-800 flex items-center gap-1.5">
                <ListFilter className="w-4 h-4 text-slate-400" />
                계획 목록 ({filteredSchedules.length}건)
              </span>

              {/* 일괄 제외 처리 버튼 (어드민 전용 & 항목 선택 시 도출) */}
              {isAdmin && selectedScheduleIds.length > 0 && (
                <button
                  onClick={() => setIsBatchModalOpen(true)}
                  className="py-1 px-3 bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-black rounded-lg shadow-2xs transition-all flex items-center gap-1 cursor-pointer animate-pulse"
                >
                  <FileX className="w-3.5 h-3.5" />
                  일괄 점검 제외 ({selectedScheduleIds.length}개)
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              {/* 사업장 필터 */}
              <select
                value={filterWorkplace}
                onChange={(e) => setFilterWorkplace(e.target.value)}
                disabled={currentUser?.role === 'site'}
                className="bg-white border border-slate-200 text-slate-700 py-1.5 px-2.5 rounded-xl text-xs font-bold outline-none cursor-pointer focus:ring-2 focus:ring-indigo-500/10"
              >
                <option value="">전체 사업장</option>
                {yearWorkplaces.map(w => (
                  <option key={w.id} value={w.id}>{w.name}</option>
                ))}
              </select>

              {/* 상태 필터 */}
              <select
                value={filterStatus}
                onChange={(e) => setFilterStatus(e.target.value)}
                className="bg-white border border-slate-200 text-slate-700 py-1.5 px-2.5 rounded-xl text-xs font-bold outline-none cursor-pointer focus:ring-2 focus:ring-indigo-500/10"
              >
                <option value="">전체 상태</option>
                <option value="점검예정">점검예정</option>
                <option value="작성/진행중">작성/진행중</option>
                <option value="점검완료">점검완료</option>
                <option value="점검 제외">점검 제외</option>
                <option value="미점검">미점검 (기한경과)</option>
              </select>
            </div>
          </div>

          {/* 일정 목록 테이블 */}
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-100 text-[10px] font-extrabold uppercase text-slate-400 tracking-wider">
                  {isAdmin && (
                    <th className="py-3.5 px-3 w-[40px] text-center print:hidden">
                      <input
                        type="checkbox"
                        checked={selectedScheduleIds.length > 0 && selectedScheduleIds.length === filteredSchedules.length}
                        onChange={handleToggleSelectAll}
                        className="rounded text-indigo-600 focus:ring-indigo-500 w-3.5 h-3.5 cursor-pointer"
                      />
                    </th>
                  )}
                  <th className="py-3.5 px-4 w-[110px]">상태</th>
                  <th className="py-3.5 px-4">대상 사업장</th>
                  <th className="py-3.5 px-4">점검 예정일</th>
                  <th className="py-3.5 px-4">배정 점검자</th>
                  <th className="py-3.5 px-4">비고 / 제외 사유 요약</th>
                  <th className="py-3.5 px-4 w-[140px] text-center print:hidden">조작</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredSchedules.length === 0 ? (
                  <tr>
                    <td colSpan={isAdmin ? 7 : 6} className="py-16 text-center text-slate-400 text-xs font-semibold">
                      <AlertCircle className="w-10 h-10 text-slate-300 mx-auto mb-2" />
                      조건에 부합하는 정기 점검 일정이 없습니다.
                    </td>
                  </tr>
                ) : (
                  filteredSchedules.map((schedule) => {
                    const badge = getScheduleStatusBadge(schedule.status);
                    const isCompleted = schedule.status === '점검완료' || schedule.status === 'completed';
                    const isExcluded = schedule.status === '점검 제외' || schedule.status === 'excluded';
                    const hasDraft = schedule.status === '임시저장' || schedule.status === '작성중';
                    const isSelected = selectedScheduleIds.includes(schedule.id);

                    return (
                      <tr key={schedule.id} className={`hover:bg-slate-50/60 transition-all ${isExcluded ? 'bg-slate-50/40' : ''}`}>
                        {/* 다중 선택 체크박스 */}
                        {isAdmin && (
                          <td className="py-3 px-3 text-center print:hidden">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => handleToggleSelectRow(schedule.id)}
                              className="rounded text-indigo-600 focus:ring-indigo-500 w-3.5 h-3.5 cursor-pointer"
                            />
                          </td>
                        )}

                        {/* 배지 표시 */}
                        <td className="py-3 px-4">
                          <span className={`inline-flex items-center gap-1 py-1 px-2.5 rounded-lg text-[10px] font-black border tracking-wide ${badge.bg}`}>
                            {badge.label}
                          </span>
                        </td>

                        {/* 사업장 */}
                        <td className="py-3 px-4">
                          <strong className="text-slate-800 text-xs block">{schedule.workplaceName}</strong>
                          <span className="text-[10px] text-slate-400 block mt-0.5">{schedule.quarter}</span>
                        </td>

                        {/* 예정일 */}
                        <td className="py-3 px-4 font-mono text-xs font-bold text-slate-700">
                          {schedule.dueDate}
                        </td>

                        {/* 점검자 */}
                        <td className="py-3 px-4 font-bold text-xs text-slate-700">
                          <div className="flex items-center gap-1">
                            <User className="w-3.5 h-3.5 text-slate-400" />
                            {schedule.inspectorName}
                          </div>
                        </td>

                        {/* 비고 / 제외 사유 요약 */}
                        <td className="py-3 px-4 text-xs">
                          {isExcluded ? (
                            <div className="space-y-0.5">
                              <span className="text-[10px] font-extrabold text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.2 rounded inline-block">
                                {schedule.exclusionReasonCode ? (EXCLUSION_REASON_CODE_LABELS[schedule.exclusionReasonCode] || schedule.exclusionReasonCode) : '점검 제외'}
                              </span>
                              <p 
                                className="text-slate-600 font-medium truncate max-w-[200px] cursor-pointer hover:text-indigo-600 hover:underline"
                                title={schedule.exclusionReason}
                                onClick={() => setViewExclusionModalData({ isOpen: true, schedule })}
                              >
                                {schedule.exclusionReason}
                              </p>
                              {schedule.excludedByName && (
                                <span className="text-[9.5px] text-slate-400 block">
                                  처리: {schedule.excludedByName} ({schedule.excludedAt ? schedule.excludedAt.split('T')[0] : ''})
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-400 text-[11px] font-medium">{schedule.memo || '-'}</span>
                          )}
                        </td>

                        {/* 동작 피드백 및 조작 */}
                        <td className="py-3 px-4 text-center print:hidden">
                          <div className="flex items-center justify-center gap-1.5">
                            {isAdmin ? (
                              <>
                                {isExcluded ? (
                                  <button
                                    onClick={() => handleRestoreSchedule(schedule)}
                                    className="py-1 px-2.5 bg-indigo-50 hover:bg-indigo-600 border border-indigo-200 hover:border-indigo-600 text-indigo-700 hover:text-white text-[10.5px] font-extrabold rounded-lg transition-all cursor-pointer flex items-center gap-1"
                                    title="점검대상으로 복원"
                                  >
                                    <RotateCcw className="w-3 h-3" />
                                    복원
                                  </button>
                                ) : (
                                  <button
                                    onClick={() => handleOpenModal(schedule)}
                                    className="py-1 px-2 bg-slate-100 hover:bg-indigo-50 border border-slate-200 hover:border-indigo-200 text-slate-700 hover:text-indigo-700 text-[10.5px] font-bold rounded-lg transition-all cursor-pointer"
                                    title="일정 변경"
                                  >
                                    변경
                                  </button>
                                )}

                                <button
                                  onClick={() => handleDeleteSchedule(schedule.id)}
                                  disabled={isCompleted}
                                  className={`py-1 px-2 border text-[10.5px] font-bold rounded-lg transition-all ${
                                    isCompleted 
                                      ? 'bg-slate-50 border-slate-100 text-slate-300 cursor-not-allowed'
                                      : 'bg-white hover:bg-rose-50 border-slate-200 hover:border-rose-200 text-slate-600 hover:text-rose-600 cursor-pointer'
                                  }`}
                                  title="일정 소멸"
                                >
                                  삭제
                                </button>
                              </>
                            ) : (
                              !isCompleted && !isExcluded && (
                                <button
                                  onClick={() => {
                                    logEvent('NAVIGATE', 'Direct navigation from schedule to active inspection inputs', { scheduleId: schedule.id });
                                    if (onNavigateToInspection) {
                                      onNavigateToInspection(schedule.inspectionRecordId || null);
                                    }
                                  }}
                                  className="py-1 px-2.5 bg-indigo-600 hover:bg-indigo-700 text-white text-[10.5px] font-black rounded-lg shadow-3xs transition-colors flex items-center gap-1 cursor-pointer"
                                >
                                  {hasDraft ? '점검 이어쓰기' : '현장점검 수행'}
                                </button>
                              )
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* 2. 직관적인 미니 월간 점검 예정 달력(Calendar) */}
        <div className="bg-white rounded-2xl border border-slate-100 shadow-xs overflow-hidden flex flex-col justify-between print:hidden">
          <div className="p-4 bg-slate-50/50 border-b border-slate-100 flex items-center justify-between">
            <span className="text-xs font-black text-slate-800 flex items-center gap-1.5">
              <Calendar className="w-4 h-4 text-indigo-600" />
              월간 점검 캘린더
            </span>

            <div className="flex items-center bg-white p-0.5 rounded-lg border border-slate-200">
              <button 
                onClick={() => handleNavigateMonth('prev')}
                className="p-1 hover:bg-slate-100 text-slate-500 rounded-md transition-colors"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="px-2.5 text-[11px] font-black text-slate-800 shrink-0 font-mono">
                {monthLabel}
              </span>
              <button 
                onClick={() => handleNavigateMonth('next')}
                className="p-1 hover:bg-slate-100 text-slate-500 rounded-md transition-colors"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="p-4 pb-0 grid grid-cols-7 gap-1.5 text-center text-[10px] font-bold text-slate-400">
            {['일', '월', '화', '수', '목', '금', '토'].map(d => (
              <div key={d} className="py-1">{d}</div>
            ))}
          </div>

          <div className="p-4 grid grid-cols-7 gap-1.5 flex-1 select-none">
            {Array.from({ length: daysInMonth.startDay }).map((_, idx) => (
              <div key={`empty-${idx}`} className="aspect-square bg-slate-50/30 rounded-lg" />
            ))}

            {Array.from({ length: daysInMonth.totalDays }).map((_, idx) => {
              const day = idx + 1;
              const daySchedules = getSchedulesForDay(day);
              const hasSchedules = daySchedules.length > 0;
              const isToday = todayKst.day === day && todayKst.monthIndex === currentMonth && todayKst.year === currentYear;

              return (
                <div 
                  key={`day-${day}`}
                  className={`aspect-square rounded-lg border p-1 flex flex-col justify-between transition-all relative ${
                    isToday 
                      ? 'border-indigo-500 bg-indigo-50/10' 
                      : hasSchedules 
                      ? 'border-indigo-100 bg-indigo-50/20' 
                      : 'border-slate-100 bg-white hover:bg-slate-50'
                  }`}
                >
                  <span className={`text-[10px] font-extrabold font-mono ${
                    isToday ? 'text-indigo-600' : 'text-slate-500'
                  }`}>
                    {day}
                  </span>
                  
                  {hasSchedules && (
                    <div className="flex flex-col gap-0.5 overflow-hidden">
                      {daySchedules.slice(0, 2).map((sch) => {
                        const isEx = sch.status === '점검 제외' || sch.status === 'excluded';
                        const statusColor = isEx ? 'bg-slate-400' : sch.status === '점검완료' ? 'bg-emerald-500' : 'bg-indigo-600';
                        return (
                          <span 
                            key={sch.id}
                            className={`h-1 rounded-full ${statusColor} block`}
                            title={`${sch.workplaceName} (${isEx ? '점검 제외' : sch.status})`}
                          />
                        );
                      })}
                      {daySchedules.length > 2 && (
                        <span className="text-[7px] text-indigo-600 font-extrabold leading-none text-right scale-90 block">
                          +{daySchedules.length - 2}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="p-3 bg-slate-50 border-t border-slate-100 text-[9.5px] font-semibold text-slate-500 leading-normal pl-4 flex items-center justify-between gap-2">
            <span className="flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-600 inline-block" />
              점검 예정
            </span>
            <span className="flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block" />
              점검 완료
            </span>
            <span className="flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-slate-400 inline-block" />
              점검 제외
            </span>
          </div>

        </div>

      </div>

      {/* --- 단일 일정 변경/제외 등록 모달 --- */}
      <AnimatePresence>
        {isModalOpen && (
          <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4 print:hidden">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              transition={{ duration: 0.15 }}
              className="bg-white rounded-2xl w-full max-w-lg shadow-2xl border border-slate-100 overflow-hidden"
            >
              <div className="p-5 border-b border-slate-100 bg-slate-50/50 flex items-center justify-between">
                <h3 className="text-sm font-black text-slate-800 flex items-center gap-1.5">
                  <CalendarCheck className="w-4.5 h-4.5 text-indigo-600" />
                  {editingSchedule ? '정기 점검 계획 및 대상 관리' : `${selectedQuarter} 점검계획 신규 수립`}
                </h3>
                <button
                  onClick={() => setIsModalOpen(false)}
                  className="p-1 hover:bg-slate-200 rounded-lg text-slate-400 hover:text-slate-700 transition-all cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-4 max-h-[80vh] overflow-y-auto custom-scrollbar">
                
                {/* 점검 대상 구분 토글 (점검 대상 vs 점검 제외) */}
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-600 block">점검 대상 구별</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setFormTargetStatus('target')}
                      className={`py-2 px-3 rounded-xl text-xs font-black border transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                        formTargetStatus === 'target'
                          ? 'bg-indigo-600 text-white border-indigo-600 shadow-2xs'
                          : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      점검 실시 대상
                    </button>
                    <button
                      type="button"
                      onClick={() => setFormTargetStatus('excluded')}
                      className={`py-2 px-3 rounded-xl text-xs font-black border transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                        formTargetStatus === 'excluded'
                          ? 'bg-amber-600 text-white border-amber-600 shadow-2xs'
                          : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      <FileX className="w-3.5 h-3.5" />
                      점검 제외 지정
                    </button>
                  </div>
                </div>

                {/* 1. 대상 공장 선택 */}
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-600 block">대상 사업장</label>
                  <select
                    value={formWorkplaceId}
                    onChange={(e) => setFormWorkplaceId(e.target.value)}
                    disabled={!!editingSchedule}
                    className="w-full bg-slate-50 border border-slate-200 text-slate-800 py-2 px-3 rounded-xl text-xs font-bold outline-none cursor-pointer focus:ring-2 focus:ring-indigo-500/10 focus:bg-white transition-all"
                  >
                    {yearWorkplaces.map(w => (
                      <option key={w.id} value={w.id}>{w.name}</option>
                    ))}
                  </select>
                </div>

                {/* 2. 점검 예정일자 & 배정 점검자 */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-slate-600 block">점검 예정일자</label>
                    <input
                      type="date"
                      value={formDueDate}
                      onChange={(e) => setFormDueDate(e.target.value)}
                      className="w-full bg-slate-50 border border-slate-200 text-slate-800 py-2 px-3 rounded-xl text-xs font-bold outline-none focus:ring-2 focus:ring-indigo-500/10 focus:bg-white transition-all font-mono"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-slate-600 block">배정 점검책임자</label>
                    <input
                      type="text"
                      placeholder="예: 홍길동 과장"
                      value={formInspectorName}
                      onChange={(e) => setFormInspectorName(e.target.value)}
                      className="w-full bg-slate-50 border border-slate-200 text-slate-800 py-2 px-3 rounded-xl text-xs font-bold outline-none focus:ring-2 focus:ring-indigo-500/10 focus:bg-white transition-all"
                    />
                  </div>
                </div>

                {/* 점검 제외 선택 시 필수 상세 양식 입력 */}
                {formTargetStatus === 'excluded' && (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    className="p-4 bg-amber-50/60 border border-amber-200 rounded-xl space-y-3"
                  >
                    <div className="flex items-center gap-1.5 text-amber-800 font-extrabold text-xs">
                      <ShieldAlert className="w-4 h-4 text-amber-600" />
                      점검 제외 필수 입력 사항
                    </div>

                    <div className="space-y-1">
                      <label className="text-[11px] font-bold text-slate-700 block">제외사유 코드 (필수)</label>
                      <select
                        value={formExclusionReasonCode}
                        onChange={(e) => setFormExclusionReasonCode(e.target.value)}
                        className="w-full bg-white border border-amber-300 text-slate-800 py-2 px-3 rounded-xl text-xs font-bold outline-none focus:ring-2 focus:ring-amber-500/20"
                      >
                        {Object.entries(EXCLUSION_REASON_CODE_LABELS).map(([code, label]) => (
                          <option key={code} value={code}>{label}</option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between">
                        <label className="text-[11px] font-bold text-slate-700 block">제외사유 상세 (필수, 10자 이상)</label>
                        <span className="text-[10px] text-amber-700 font-bold">
                          {formExclusionReason.trim().length}자 / 최소 10자
                        </span>
                      </div>
                      <textarea
                        rows={3}
                        placeholder="예: 2026년 3분기 점검표상 적용 가능한 공정·설비·작업항목이 없어 점검대상에서 제외함."
                        value={formExclusionReason}
                        onChange={(e) => setFormExclusionReason(e.target.value)}
                        className="w-full bg-white border border-amber-300 text-slate-800 p-2.5 rounded-xl text-xs font-semibold outline-none focus:ring-2 focus:ring-amber-500/20 resize-none"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="text-[11px] font-bold text-slate-700 block">적용 제외 근거 (필수)</label>
                      <input
                        type="text"
                        placeholder="예: 2026년 3분기 적용 점검영역 검토"
                        value={formExclusionBasis}
                        onChange={(e) => setFormExclusionBasis(e.target.value)}
                        className="w-full bg-white border border-amber-300 text-slate-800 py-1.5 px-3 rounded-xl text-xs font-semibold outline-none"
                      />
                    </div>

                    <div className="pt-1 flex items-center justify-between text-xs">
                      <label className="flex items-center gap-1.5 font-bold text-slate-700 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={formReviewNextQuarter}
                          onChange={(e) => setFormReviewNextQuarter(e.target.checked)}
                          className="rounded text-amber-600 focus:ring-amber-500 w-3.5 h-3.5 cursor-pointer"
                        />
                        <span>다음 분기 점검대상 재검토 지정</span>
                      </label>
                    </div>
                  </motion.div>
                )}

                {/* 메모 */}
                <div className="space-y-1">
                  <label className="text-xs font-bold text-slate-600 block">비고 / 참고 메모</label>
                  <input
                    type="text"
                    placeholder="기타 전달사항 및 메모"
                    value={formMemo}
                    onChange={(e) => setFormMemo(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 text-slate-800 py-2 px-3 rounded-xl text-xs outline-none focus:ring-2 focus:ring-indigo-500/10 focus:bg-white"
                  />
                </div>

              </div>

              {/* 하단 단추 조작 */}
              <div className="p-4 bg-slate-50/50 border-t border-slate-100 flex items-center justify-end gap-2.5">
                <button
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-bold rounded-xl transition-all cursor-pointer"
                >
                  취소
                </button>
                <button
                  onClick={handleSaveSchedule}
                  className={`px-4 py-2 text-white text-xs font-black rounded-xl shadow-xs transition-colors cursor-pointer ${
                    formTargetStatus === 'excluded' ? 'bg-amber-600 hover:bg-amber-700' : 'bg-indigo-600 hover:bg-indigo-700'
                  }`}
                >
                  {formTargetStatus === 'excluded' ? '점검 제외 확정 저장' : '확정 저장'}
                </button>
              </div>

            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* --- 일괄 점검 제외 모달 --- */}
      <AnimatePresence>
        {isBatchModalOpen && (
          <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4 print:hidden">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-2xl w-full max-w-lg shadow-2xl border border-slate-100 overflow-hidden"
            >
              <div className="p-5 border-b border-slate-100 bg-amber-50/60 flex items-center justify-between">
                <h3 className="text-sm font-black text-amber-900 flex items-center gap-1.5">
                  <FileX className="w-5 h-5 text-amber-600" />
                  선택 사업장 일괄 점검 제외 지정 ({selectedScheduleIds.length}개소)
                </h3>
                <button
                  onClick={() => setIsBatchModalOpen(false)}
                  className="p-1 hover:bg-amber-100 rounded-lg text-amber-700 transition-all cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-4 max-h-[80vh] overflow-y-auto custom-scrollbar">
                <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs text-slate-700">
                  <span className="font-extrabold text-slate-800 block mb-1">제외 처리 대상 사업장 ({selectedScheduleIds.length}개):</span>
                  <p className="font-medium text-slate-600 leading-relaxed">
                    {filteredSchedules.filter(s => selectedScheduleIds.includes(s.id)).map(s => s.workplaceName).join(', ')}
                  </p>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-bold text-slate-700 block">제외사유 코드 (공통)</label>
                  <select
                    value={batchReasonCode}
                    onChange={(e) => setBatchReasonCode(e.target.value)}
                    className="w-full bg-white border border-slate-200 text-slate-800 py-2 px-3 rounded-xl text-xs font-bold outline-none"
                  >
                    {Object.entries(EXCLUSION_REASON_CODE_LABELS).map(([code, label]) => (
                      <option key={code} value={code}>{label}</option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-slate-700 block">제외사유 상세 (공통, 10자 이상 필수)</label>
                    <span className="text-[10px] text-amber-700 font-bold">
                      {batchReason.trim().length}자 / 최소 10자
                    </span>
                  </div>
                  <textarea
                    rows={3}
                    placeholder="예: 2026년 3분기 점검표상 적용 가능한 공정·설비·작업항목이 없어 점검대상에서 제외함."
                    value={batchReason}
                    onChange={(e) => setBatchReason(e.target.value)}
                    className="w-full bg-white border border-slate-200 text-slate-800 p-2.5 rounded-xl text-xs font-medium outline-none resize-none"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-bold text-slate-700 block">적용 제외 근거 (공통)</label>
                  <input
                    type="text"
                    placeholder="예: 2026년 3분기 적용 점검영역 검토"
                    value={batchBasis}
                    onChange={(e) => setBatchBasis(e.target.value)}
                    className="w-full bg-white border border-slate-200 text-slate-800 py-2 px-3 rounded-xl text-xs font-medium outline-none"
                  />
                </div>

                <div className="pt-1 flex items-center justify-between text-xs">
                  <label className="flex items-center gap-1.5 font-bold text-slate-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={batchReviewNextQuarter}
                      onChange={(e) => setBatchReviewNextQuarter(e.target.checked)}
                      className="rounded text-amber-600 focus:ring-amber-500 w-3.5 h-3.5 cursor-pointer"
                    />
                    <span>다음 분기 점검대상 재검토 지정</span>
                  </label>
                </div>
              </div>

              <div className="p-4 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2.5">
                <button
                  onClick={() => setIsBatchModalOpen(false)}
                  className="px-4 py-2 bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-bold rounded-xl transition-all cursor-pointer"
                >
                  취소
                </button>
                <button
                  onClick={handleExecuteBatchExclude}
                  className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white text-xs font-black rounded-xl shadow-xs transition-colors cursor-pointer"
                >
                  일괄 제외 저장
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* --- 제외 사유 상세보기 모달 --- */}
      <AnimatePresence>
        {viewExclusionModalData?.isOpen && (
          <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4 print:hidden">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-2xl w-full max-w-md shadow-2xl border border-slate-100 overflow-hidden"
            >
              <div className="p-5 border-b border-slate-100 bg-slate-50/50 flex items-center justify-between">
                <h3 className="text-sm font-black text-slate-800 flex items-center gap-1.5">
                  <FileText className="w-4.5 h-4.5 text-amber-600" />
                  점검 제외 상세 정보
                </h3>
                <button
                  onClick={() => setViewExclusionModalData(null)}
                  className="p-1 hover:bg-slate-200 rounded-lg text-slate-400 hover:text-slate-700 transition-all cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-3 text-xs">
                <div className="flex justify-between items-center py-1 border-b border-slate-100">
                  <span className="text-slate-400 font-bold">사업장명:</span>
                  <span className="font-extrabold text-slate-800">{viewExclusionModalData.schedule.workplaceName}</span>
                </div>

                <div className="flex justify-between items-center py-1 border-b border-slate-100">
                  <span className="text-slate-400 font-bold">평가 분기:</span>
                  <span className="font-extrabold text-slate-800">{viewExclusionModalData.schedule.quarter}</span>
                </div>

                <div className="flex justify-between items-center py-1 border-b border-slate-100">
                  <span className="text-slate-400 font-bold">제외사유 코드:</span>
                  <span className="font-bold text-amber-700 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                    {viewExclusionModalData.schedule.exclusionReasonCode ? (EXCLUSION_REASON_CODE_LABELS[viewExclusionModalData.schedule.exclusionReasonCode] || viewExclusionModalData.schedule.exclusionReasonCode) : '미지정'}
                  </span>
                </div>

                <div className="py-1 border-b border-slate-100 space-y-1">
                  <span className="text-slate-400 font-bold block">제외사유 상세:</span>
                  <p className="bg-slate-50 p-2.5 rounded-xl border border-slate-200 text-slate-800 font-medium leading-relaxed">
                    {viewExclusionModalData.schedule.exclusionReason || '등록된 상세 사유가 없습니다.'}
                  </p>
                </div>

                <div className="flex justify-between items-center py-1 border-b border-slate-100">
                  <span className="text-slate-400 font-bold">적용 제외 근거:</span>
                  <span className="font-semibold text-slate-700">{viewExclusionModalData.schedule.exclusionBasis || '-'}</span>
                </div>

                <div className="flex justify-between items-center py-1 border-b border-slate-100">
                  <span className="text-slate-400 font-bold">제외 처리자:</span>
                  <span className="font-semibold text-slate-700">
                    {viewExclusionModalData.schedule.excludedByName || '-'} ({viewExclusionModalData.schedule.excludedAt ? viewExclusionModalData.schedule.excludedAt.split('T')[0] : '-'})
                  </span>
                </div>

                <div className="flex justify-between items-center py-1">
                  <span className="text-slate-400 font-bold">다음 분기 재검토 여부:</span>
                  <span className="font-extrabold text-indigo-600">
                    {viewExclusionModalData.schedule.reviewNextQuarter !== false ? '재검토 예정 (Y)' : '재검토 미대상 (N)'}
                  </span>
                </div>
              </div>

              <div className="p-4 bg-slate-50 border-t border-slate-100 flex items-center justify-end">
                <button
                  onClick={() => setViewExclusionModalData(null)}
                  className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black rounded-xl transition-all cursor-pointer"
                >
                  닫기
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* --- 작업 승인 확인 팝업 (Confirm Dialog) --- */}
      <AnimatePresence>
        {confirmDialogData?.isOpen && (
          <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4 print:hidden">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-2xl w-full max-w-md shadow-2xl border border-slate-100 overflow-hidden"
            >
              <div className="p-5 border-b border-slate-100 bg-amber-50/80 flex items-center gap-2">
                <ShieldAlert className="w-5 h-5 text-amber-600 shrink-0" />
                <h3 className="text-sm font-black text-amber-950">{confirmDialogData.title}</h3>
              </div>

              <div className="p-5 space-y-3 text-xs leading-relaxed text-slate-700">
                <p className="font-extrabold text-slate-900 text-sm">
                  {confirmDialogData.message}
                </p>

                <div className="p-3 bg-amber-50/50 border border-amber-200 rounded-xl space-y-1">
                  <div className="flex justify-between font-bold">
                    <span className="text-amber-800">사업장:</span>
                    <span className="text-slate-900">{confirmDialogData.workplaceName}</span>
                  </div>
                  <div className="flex justify-between font-bold">
                    <span className="text-amber-800">평가 분기:</span>
                    <span className="text-slate-900">{confirmDialogData.quarter}</span>
                  </div>
                  {confirmDialogData.reason && (
                    <div className="pt-1 mt-1 border-t border-amber-200/60">
                      <span className="text-amber-800 font-bold block mb-0.5">제외사유:</span>
                      <p className="text-slate-800 font-medium bg-white p-2 rounded border border-amber-200">
                        {confirmDialogData.reason}
                      </p>
                    </div>
                  )}
                </div>

                <p className="text-[11px] text-amber-800 font-semibold bg-amber-100/50 p-2 rounded-lg">
                  💡 점검 제외 지정 시, 본 사업장은 완료율 분모, 미실시 및 기한초과 집계 대상에서 자동으로 제외됩니다.
                </p>
              </div>

              <div className="p-4 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2.5">
                <button
                  onClick={() => setConfirmDialogData(null)}
                  className="px-4 py-2 bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-bold rounded-xl transition-all cursor-pointer"
                >
                  취소
                </button>
                <button
                  onClick={confirmDialogData.onConfirm}
                  className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white text-xs font-black rounded-xl shadow-xs transition-colors cursor-pointer"
                >
                  확인 처리
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

    </div>
  );
}
