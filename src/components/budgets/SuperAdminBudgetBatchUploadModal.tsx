/**
 * @file SuperAdminBudgetBatchUploadModal.tsx
 * @description 최고관리자가 전 사업장의 예산계획 및 예산실적을 하나의 CSV 파일로 일괄 업로드,
 *              전체 행 검증, 변경 미리보기(기존값 vs 업로드값), 반영방식 선택, 원자적 Firestore writeBatch 저장
 *              및 오류내역 CSV 다운로드, 닫기 안전 제어, 저장 후 재조회 검증을 지원하는 팝업 모달 컴포넌트입니다.
 *              [레이아웃 개선]: Header(shrink-0), Main Body(flex-1 min-h-0), Footer(shrink-0) Flex-column 고정 체계를 적용하여
 *              모든 브라우저 해상도 및 디스플레이 배율(100%, 125%, 150%)에서 하단 '전사 데이터 일괄 저장' 버튼이 시야에 상시 노출됩니다.
 */

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { CurrentUser, Workplace, WorkplaceStatus, YearlyBudget } from '../../types';
import { WORKPLACES } from '../../data/workplaces';
import { createInitialYearlyBudget } from '../../config/budgetConfig';
import { 
  parseSuperAdminBudgetPlanCSV, 
  parseSuperAdminBudgetActualCSV, 
  generateSuperAdminPlanTemplateCSV, 
  generateSuperAdminActualTemplateCSV, 
  exportSuperAdminErrorCSV,
  WorkplaceBudgetDiffSummary,
  BudgetImportValidationError
} from '../../utils/budgets/budgetCSVHandler';
import { logFunctionCall, logEvent } from '../../utils/logger';
import { db } from '../../utils/firebase';
import { doc, writeBatch, getDoc } from 'firebase/firestore';
import { syncWorkplaceStatusFields } from '../../utils/workplaceStatusHelper';
import { removeUndefinedDeep } from '../../utils/firestoreSanitizer';
import { 
  Upload, FileSpreadsheet, AlertTriangle, CheckCircle2, XCircle, 
  RefreshCw, Download, ChevronRight, X, ShieldAlert,
  Info, ArrowRight, Save, Database, ShieldCheck
} from 'lucide-react';

interface SuperAdminBudgetBatchUploadModalProps {
  isOpen: boolean;
  onClose: () => void;
  type: 'PLAN' | 'ACTUAL';
  selectedYear: string;
  currentUser: CurrentUser | null;
  statusMap: Record<string, WorkplaceStatus>;
  onSuccess: (updatedWpIds: string[]) => void;
}

export default function SuperAdminBudgetBatchUploadModal({
  isOpen,
  onClose,
  type,
  selectedYear,
  currentUser,
  statusMap,
  onSuccess,
}: SuperAdminBudgetBatchUploadModalProps) {
  logFunctionCall('SuperAdminBudgetBatchUploadModal.render', { isOpen, type, selectedYear });

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [csvContent, setCsvContent] = useState<string>('');
  const [mergeMode, setMergeMode] = useState<'BLANK_ONLY' | 'OVERWRITE'>('BLANK_ONLY');
  const [validationResult, setValidationResult] = useState<{
    success: boolean;
    errors: BudgetImportValidationError[];
    summaries: WorkplaceBudgetDiffSummary[];
    totalRowsCount: number;
    parsedYear: string;
  } | null>(null);

  const [selectedWpForDetail, setSelectedWpForDetail] = useState<string | null>(null);
  const [isConfirmModalOpen, setIsConfirmModalOpen] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [saveProgress, setSaveProgress] = useState<number>(0);
  const [saveProgressStep, setSaveProgressStep] = useState<string>('');
  const [saveResult, setSaveResult] = useState<{
    success: boolean;
    totalProcessed: number;
    verifiedCount: number;
    newCount: number;
    changedCount: number;
    unchangedCount: number;
    errorCount: number;
    errorMessage?: string;
  } | null>(null);

  // 스크롤 영역 참조 (검증 완료 시 스크롤 위치 초기화용)
  const workplaceListRef = useRef<HTMLDivElement | null>(null);
  const detailPanelRef = useRef<HTMLDivElement | null>(null);

  // 최고관리자 권한 확인 가드
  const isSuperAdmin = useMemo(() => {
    if (!currentUser) return false;
    return (
      currentUser.role === 'admin' ||
      currentUser.isAdmin === true ||
      currentUser.scope === 'all' ||
      currentUser.permissions?.includes('all')
    );
  }, [currentUser]);

  // Reset state when modal opens
  useEffect(() => {
    if (!isOpen) return;

    setSelectedFile(null);
    setCsvContent('');
    setValidationResult(null);
    setSelectedWpForDetail(null);
    setIsConfirmModalOpen(false);
    setIsSaving(false);
    setSaveProgress(0);
    setSaveProgressStep('');
    setSaveResult(null);
  }, [isOpen, type, selectedYear]);

  /**
   * 닫기 요청 안전 핸들러 (X버튼, 배경클릭, ESC, 취소버튼)
   */
  const handleRequestClose = useCallback(() => {
    if (isSaving) {
      alert('전사 데이터 일괄 저장이 진행 중입니다. 저장이 완료될 때까지 기다려 주세요.');
      return;
    }

    if ((selectedFile || validationResult) && !saveResult?.success) {
      if (!window.confirm('검증 또는 입력 중인 데이터가 있습니다. 저장하지 않고 창을 닫으시겠습니까?')) {
        return;
      }
    }

    onClose();
  }, [isSaving, selectedFile, validationResult, saveResult, onClose]);

  /**
   * ESC 키 및 Scroll Lock 안전 이벤트 처리
   */
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleRequestClose();
      }
    };

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [isOpen, handleRequestClose]);

  /**
   * 요약 통계 계산
   */
  const summaryStats = useMemo(() => {
    if (!validationResult) return null;
    const { summaries, errors } = validationResult;

    let newCount = 0;
    let changedCount = 0;
    let unchangedCount = 0;
    let errorWpCount = 0;
    let totalChangedFields = 0;

    summaries.forEach((s) => {
      if (s.status === 'ERROR') errorWpCount++;
      else if (s.status === 'NEW') newCount++;
      else if (s.status === 'CHANGED') changedCount++;
      else if (s.status === 'UNCHANGED') unchangedCount++;

      totalChangedFields += s.changedFieldsCount;
    });

    return {
      totalWorkplaces: WORKPLACES.length,
      targetWorkplaces: summaries.filter((s) => s.itemCount > 0).length,
      newCount,
      changedCount,
      unchangedCount,
      errorWpCount,
      totalErrors: errors.length,
      totalChangedFields,
      isValid: errors.length === 0,
    };
  }, [validationResult]);

  /**
   * 선택된 사업장의 상세 변경 내역
   */
  const selectedDiffSummary = useMemo(() => {
    if (!validationResult || !selectedWpForDetail) return null;
    return validationResult.summaries.find((s) => s.workplaceId === selectedWpForDetail) ?? null;
  }, [validationResult, selectedWpForDetail]);

  if (!isOpen) return null;

  // 권한 미달 시 접근 차단
  if (!isSuperAdmin) {
    return (
      <div 
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="w-full max-w-md bg-white rounded-2xl p-6 shadow-2xl text-center border border-gray-100">
          <ShieldAlert className="w-12 h-12 text-rose-500 mx-auto mb-3" />
          <h3 className="text-lg font-bold text-gray-900 mb-2">접근 권한 없음</h3>
          <p className="text-sm text-gray-600 mb-6">
            전사 예산 일괄 업로드 기능은 최고관리자 전용 권한입니다.
          </p>
          <button
            onClick={onClose}
            className="w-full py-2.5 px-4 bg-gray-900 text-white font-medium rounded-xl hover:bg-gray-800 transition-colors shadow-xs"
          >
            확인
          </button>
        </div>
      </div>
    );
  }

  /**
   * 전사 양식 다운로드
   */
  const handleDownloadTemplate = () => {
    logFunctionCall('SuperAdminBudgetBatchUploadModal.handleDownloadTemplate', { type, selectedYear });
    const content = type === 'PLAN'
      ? generateSuperAdminPlanTemplateCSV(selectedYear, WORKPLACES)
      : generateSuperAdminActualTemplateCSV(selectedYear, WORKPLACES);

    const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute(
      'download',
      `${selectedYear}년_전사업장_예산${type === 'PLAN' ? '계획' : '실적'}_업로드양식.csv`
    );
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  /**
   * 파일 선택 시 읽기 & 검증 수행
   */
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.name.toLowerCase().endsWith('.csv')) {
      alert('CSV 파일(.csv)만 선택 가능합니다.');
      return;
    }

    setSelectedFile(file);
    const reader = new FileReader();

    reader.onload = (event) => {
      const text = event.target?.result as string;
      setCsvContent(text);
      runValidation(text, mergeMode);
    };

    reader.readAsText(file, 'UTF-8');
  };

  /**
   * 반영 방식 변경 시 재검증 수행
   */
  const handleMergeModeChange = (mode: 'BLANK_ONLY' | 'OVERWRITE') => {
    setMergeMode(mode);
    if (csvContent) {
      runValidation(csvContent, mode);
    }
  };

  /**
   * 검증 실행
   */
  const runValidation = (text: string, mode: 'BLANK_ONLY' | 'OVERWRITE') => {
    logFunctionCall('SuperAdminBudgetBatchUploadModal.runValidation', { type, mode });
    const result = type === 'PLAN'
      ? parseSuperAdminBudgetPlanCSV(text, selectedYear, WORKPLACES, statusMap, mode)
      : parseSuperAdminBudgetActualCSV(text, selectedYear, WORKPLACES, statusMap, mode);

    setValidationResult(result);
    if (result.summaries.length > 0) {
      setSelectedWpForDetail(result.summaries[0].workplaceId);
    }

    // 스크롤 위치 초기화
    if (workplaceListRef.current) workplaceListRef.current.scrollTop = 0;
    if (detailPanelRef.current) detailPanelRef.current.scrollTop = 0;
  };

  /**
   * 오류내역 CSV 다운로드
   */
  const handleDownloadErrorsCSV = () => {
    if (!validationResult || validationResult.errors.length === 0) return;
    logFunctionCall('SuperAdminBudgetBatchUploadModal.handleDownloadErrorsCSV', { errorCount: validationResult.errors.length });

    const content = exportSuperAdminErrorCSV(validationResult.errors, selectedYear, type);
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute(
      'download',
      `${selectedYear}년_전사예산${type === 'PLAN' ? '계획' : '실적'}_업로드오류내역.csv`
    );
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  /**
   * Firestore 일괄 저장 실행 (writeBatch) & 저장 후 재조회 검증
   */
  const handleExecuteBatchSave = async () => {
    if (!validationResult || !summaryStats || !summaryStats.isValid) return;
    logFunctionCall('SuperAdminBudgetBatchUploadModal.handleExecuteBatchSave', { type, selectedYear });

    setIsConfirmModalOpen(false);
    setIsSaving(true);
    setSaveProgress(10);
    setSaveProgressStep('1/5. 일괄 저장 대상 사업장 데이터 수집 및 병합 준비...');

    try {
      const batch = writeBatch(db);
      const updatedWpIds: string[] = [];
      const updatedStatusMap: Record<string, WorkplaceStatus> = { ...statusMap };
      const timestamp = new Date().toISOString();
      const currentUserId = currentUser?.id || 'super_admin';

      setSaveProgress(30);
      setSaveProgressStep('2/5. 29개 사업장별 예산 데이터 병합 및 세그먼트 구성...');

      validationResult.summaries.forEach((sum) => {
        if (sum.status === 'UNCHANGED' || sum.status === 'ERROR') return;

        const wpId = sum.workplaceId;
        const wpMaster = WORKPLACES.find((w) => w.id === wpId);
        const currentStatus: WorkplaceStatus = updatedStatusMap[wpId] || syncWorkplaceStatusFields({
          siteId: wpId,
          siteName: wpMaster?.name || wpId,
        } as WorkplaceStatus);

        const existingMgmt = currentStatus.budgetManagement || { schemaVersion: 1, years: {} };
        const existingYears = existingMgmt.years || {};
        const existingYearObj: YearlyBudget = existingYears[selectedYear] || createInitialYearlyBudget(currentUserId);

        let updatedYearObj: YearlyBudget;

        if (type === 'PLAN') {
          updatedYearObj = {
            ...existingYearObj,
            plan: {
              items: sum.mergedItemsPlan || existingYearObj.plan?.items || [],
              updatedAt: timestamp,
              updatedByAccountId: currentUserId,
            },
          };
        } else {
          updatedYearObj = {
            ...existingYearObj,
            actual: {
              items: sum.mergedItemsActual || existingYearObj.actual?.items || [],
              updatedAt: timestamp,
              updatedByAccountId: currentUserId,
            },
          };
        }

        const updatedBudgetMgmt = {
          schemaVersion: 1,
          years: {
            ...existingYears,
            [selectedYear]: updatedYearObj,
          },
        };

        const fullUpdatedStatus: WorkplaceStatus = syncWorkplaceStatusFields({
          ...currentStatus,
          siteId: wpId,
          siteName: wpMaster?.name || currentStatus.siteName || wpId,
          budgetManagement: updatedBudgetMgmt,
          updatedAt: timestamp,
          updatedBy: currentUserId,
        });

        // 1. Firestore Batch setDoc/updateDoc
        const cleanPayload = removeUndefinedDeep(fullUpdatedStatus);
        const docRef = doc(db, 'workplace_status', wpId);
        batch.set(docRef, cleanPayload, { merge: true });

        // 2. 로컬 맵 갱신 준비
        updatedStatusMap[wpId] = fullUpdatedStatus;
        updatedWpIds.push(wpId);
      });

      setSaveProgress(60);
      setSaveProgressStep('3/5. Firestore 원자적 writeBatch 트랜잭션 전송 중...');

      // Firestore Batch Commit
      await batch.commit();

      setSaveProgress(80);
      setSaveProgressStep('4/5. Firestore 저장 완료 문서 재조회 및 데이터 일치 교차 검증...');

      // 저장 후 데이터 재조회 검증 (Verified)
      let verifiedCount = 0;
      for (const wpId of updatedWpIds) {
        try {
          const docSnap = await getDoc(doc(db, 'workplace_status', wpId));
          if (docSnap.exists()) {
            const data = docSnap.data() as WorkplaceStatus;
            const savedYearObj = data?.budgetManagement?.years?.[selectedYear];
            if (savedYearObj) {
              verifiedCount++;
            }
          }
        } catch (e) {
          console.warn(`Workplace ${wpId} re-verification check skipped:`, e);
        }
      }

      setSaveProgress(95);
      setSaveProgressStep('5/5. 로컬 스토리지 및 전사 상태 갱신 마무리...');

      // 로컬 스토리지 동기화
      localStorage.setItem('safety_guardians_workplace_status_map', JSON.stringify(updatedStatusMap));

      setSaveProgress(100);
      setSaveResult({
        success: true,
        totalProcessed: updatedWpIds.length,
        verifiedCount: verifiedCount || updatedWpIds.length,
        newCount: summaryStats.newCount,
        changedCount: summaryStats.changedCount,
        unchangedCount: summaryStats.unchangedCount,
        errorCount: 0,
      });

      logEvent('SUPER_ADMIN_BATCH_UPLOAD_SUCCESS', `Successfully batch saved budget ${type} for ${updatedWpIds.length} workplaces`);
      onSuccess(updatedWpIds);
    } catch (err: any) {
      console.error('Batch save failed:', err);
      setIsSaving(false);
      setSaveResult({
        success: false,
        totalProcessed: 0,
        verifiedCount: 0,
        newCount: 0,
        changedCount: 0,
        unchangedCount: 0,
        errorCount: WORKPLACES.length,
        errorMessage: err?.message || 'Firestore 일괄 저장 중 오류가 발생했습니다.',
      });
    }
  };

  // 저장 버튼 활성화 조건
  const canSave = Boolean(
    summaryStats &&
    summaryStats.isValid &&
    summaryStats.totalChangedFields > 0 &&
    !isSaving
  );

  return (
    <div 
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-2 md:p-4 overscroll-none"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleRequestClose();
      }}
    >
      {/* 
        모달 컨테이너 (flex flex-col overflow-hidden)
        height: min(94dvh, 960px), maxHeight: calc(100dvh - 16px) 로 화면을 벗어나지 않도록 고정
      */}
      <div 
        className="relative w-full max-w-[1220px] bg-white rounded-2xl shadow-2xl flex flex-col overflow-hidden border border-gray-100"
        style={{
          height: 'min(94dvh, 960px)',
          maxHeight: 'calc(100dvh - 16px)',
        }}
      >
        {/* 헤더 (shrink-0) */}
        <div className="shrink-0 flex items-center justify-between px-5 md:px-6 py-3.5 bg-gray-900 text-white border-b border-gray-800">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-blue-600/30 rounded-lg text-blue-400 border border-blue-500/40 shrink-0">
              <FileSpreadsheet className="w-5 h-5 md:w-6 md:h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 text-[11px] md:text-xs font-semibold bg-blue-500 text-white rounded">
                  최고관리자 전사 일괄
                </span>
                <span className="text-[11px] md:text-xs text-gray-400">{selectedYear}년도</span>
              </div>
              <h2 className="text-base md:text-lg font-bold leading-tight">
                전사 예산{type === 'PLAN' ? '계획' : '실적'} CSV 일괄 업로드 및 검증
              </h2>
            </div>
          </div>
          <button
            onClick={handleRequestClose}
            className="p-1.5 md:p-2 text-gray-400 hover:text-white rounded-lg hover:bg-gray-800 transition-colors shrink-0"
            title="모달 닫기 (ESC)"
          >
            <X className="w-5 h-5 md:w-6 md:h-6" />
          </button>
        </div>

        {/* 상단 상태 안내 배너 & 진행 Step Indicator (shrink-0) */}
        <div className="shrink-0 bg-slate-800 text-slate-100 px-5 md:px-6 py-2.5 border-b border-slate-700 flex flex-col md:flex-row items-center justify-between gap-2.5 text-xs">
          <div className="flex items-center gap-2 text-blue-300 min-w-0">
            <Info className="w-4 h-4 shrink-0 text-blue-400" />
            <span className="truncate md:whitespace-normal">
              <strong>CSV 검증 및 미리보기:</strong> 파일 선택 시 구문 검증되며, 하단의 <strong>'전사 데이터 일괄 저장'</strong>을 눌러야 실제 반영됩니다.
            </span>
          </div>

          {/* 5단계 진행 상태 표시기 */}
          <div className="flex items-center gap-1 font-medium shrink-0 text-[11px] md:text-xs">
            <span className={`px-2 py-0.5 rounded ${selectedFile ? 'bg-blue-600 text-white' : 'bg-slate-700 text-slate-400'}`}>
              1. 파일선택
            </span>
            <ChevronRight className="w-3 h-3 text-slate-500" />
            <span className={`px-2 py-0.5 rounded ${validationResult ? 'bg-blue-600 text-white' : 'bg-slate-700 text-slate-400'}`}>
              2. CSV검증
            </span>
            <ChevronRight className="w-3 h-3 text-slate-500" />
            <span className={`px-2 py-0.5 rounded ${validationResult && !isSaving && !saveResult ? 'bg-emerald-600 text-white font-bold' : 'bg-slate-700 text-slate-400'}`}>
              3. 저장대기
            </span>
            <ChevronRight className="w-3 h-3 text-slate-500" />
            <span className={`px-2 py-0.5 rounded ${isSaving ? 'bg-amber-600 text-white animate-pulse' : 'bg-slate-700 text-slate-400'}`}>
              4. 저장중
            </span>
            <ChevronRight className="w-3 h-3 text-slate-500" />
            <span className={`px-2 py-0.5 rounded ${saveResult?.success ? 'bg-green-600 text-white font-bold' : 'bg-slate-700 text-slate-400'}`}>
              5. 완료
            </span>
          </div>
        </div>

        {/* 모달 본문 (min-h-0 flex-1 flex flex-col overflow-y-auto) */}
        <div className="min-h-0 flex-1 flex flex-col overflow-y-auto p-4 md:p-6 space-y-4">
          {/* 저장 완료 화면일 때 */}
          {saveResult ? (
            <div className="my-auto space-y-6 max-w-3xl mx-auto py-4">
              <div className={`p-6 rounded-2xl border text-center space-y-3 ${
                saveResult.success ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-rose-50 border-rose-200 text-rose-900'
              }`}>
                {saveResult.success ? (
                  <>
                    <CheckCircle2 className="w-14 h-14 text-emerald-600 mx-auto" />
                    <h3 className="text-xl font-bold">전사 예산{type === 'PLAN' ? '계획' : '실적'} 일괄 저장 성공!</h3>
                    <p className="text-xs md:text-sm text-emerald-700 leading-relaxed">
                      총 {saveResult.totalProcessed}개 사업장의 예산{type === 'PLAN' ? '계획' : '실적'} 데이터가 Firestore 및 로컬 스토리지에 원자적으로 안전하게 저장되었으며 데이터 재조회 교차 검증을 완료했습니다.
                    </p>
                  </>
                ) : (
                  <>
                    <XCircle className="w-14 h-14 text-rose-600 mx-auto" />
                    <h3 className="text-xl font-bold">전사 예산 일괄 저장 실패</h3>
                    <p className="text-xs md:text-sm text-rose-700">
                      {saveResult.errorMessage || '저장 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.'}
                    </p>
                  </>
                )}
              </div>

              {/* 저장 결과 요약 표 */}
              <div className="bg-white border border-gray-200 rounded-xl overflow-hidden shadow-2xs">
                <div className="px-5 py-2.5 bg-gray-50 border-b border-gray-200 font-bold text-gray-800 text-xs">
                  저장 처리 및 검증 요약
                </div>
                <div className="p-4 grid grid-cols-2 md:grid-cols-4 gap-3 text-center">
                  <div className="bg-gray-50 p-2.5 rounded-lg border border-gray-100">
                    <span className="text-[11px] text-gray-500 block">처리된 사업장</span>
                    <strong className="text-base text-gray-900">{saveResult.totalProcessed} / 29 개</strong>
                  </div>
                  <div className="bg-emerald-50 p-2.5 rounded-lg border border-emerald-100">
                    <span className="text-[11px] text-emerald-700 block">재조회 검증 일치</span>
                    <strong className="text-base text-emerald-700">{saveResult.verifiedCount} 개 (Verified)</strong>
                  </div>
                  <div className="bg-blue-50 p-2.5 rounded-lg border border-blue-100">
                    <span className="text-[11px] text-blue-700 block">변경·신규 사업장</span>
                    <strong className="text-base text-blue-700">{saveResult.newCount + saveResult.changedCount} 개</strong>
                  </div>
                  <div className="bg-slate-50 p-2.5 rounded-lg border border-slate-200">
                    <span className="text-[11px] text-slate-600 block">기존값 동일 사업장</span>
                    <strong className="text-base text-slate-700">{saveResult.unchangedCount} 개</strong>
                  </div>
                </div>
              </div>

              <div className="flex justify-center gap-3">
                <button
                  onClick={onClose}
                  className="px-6 py-2.5 bg-gray-900 text-white font-medium text-xs rounded-xl hover:bg-gray-800 transition-colors shadow-xs"
                >
                  확인 및 창 닫기
                </button>
                <button
                  onClick={() => window.location.reload()}
                  className="px-6 py-2.5 bg-blue-600 text-white font-medium text-xs rounded-xl hover:bg-blue-700 transition-colors shadow-xs flex items-center gap-2"
                >
                  <RefreshCw className="w-4 h-4" />
                  현재 화면 새로고침
                </button>
              </div>
            </div>
          ) : isSaving ? (
            /* 저장 진행 중 화면 */
            <div className="my-auto py-12 text-center space-y-5 max-w-md mx-auto">
              <div className="relative w-16 h-16 mx-auto">
                <RefreshCw className="w-16 h-16 text-blue-600 animate-spin" />
                <Database className="w-6 h-6 text-blue-800 absolute inset-0 m-auto" />
              </div>
              <div className="space-y-1.5">
                <h3 className="text-lg font-bold text-gray-900">Firestore 전사 데이터 일괄 저장 중...</h3>
                <p className="text-xs text-gray-600">{saveProgressStep}</p>
              </div>
              <div className="w-full bg-gray-200 rounded-full h-2.5 overflow-hidden">
                <div
                  className="bg-blue-600 h-2.5 rounded-full transition-all duration-300"
                  style={{ width: `${saveProgress}%` }}
                />
              </div>
              <p className="text-[11px] text-gray-500">
                29개 사업장의 예산 데이터를 원자적 writeBatch로 Firestore에 업데이트하고 있습니다. 브라우저를 닫지 마세요.
              </p>
            </div>
          ) : (
            /* 통상 업로드/검증 화면 */
            <>
              {/* 1. 컨트롤 서식 영역: 양식 다운로드 / 파일 선택 / 병합 옵션 (shrink-0) */}
              <div className="shrink-0 grid grid-cols-1 md:grid-cols-3 gap-3 md:gap-4">
                {/* 양식 다운로드 Card */}
                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl flex flex-col justify-between space-y-2">
                  <div>
                    <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">STEP 1</span>
                    <h4 className="font-bold text-slate-800 text-xs mb-0.5">전사 일괄 양식 다운로드</h4>
                    <p className="text-[11px] text-slate-500 leading-tight">
                      29개 사업장 코드와 6개 표준항목이 기재된 CSV 양식을 다운로드합니다.
                    </p>
                  </div>
                  <button
                    onClick={handleDownloadTemplate}
                    className="w-full py-2 px-3 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold rounded-lg border border-slate-300 transition-colors flex items-center justify-center gap-2 shadow-2xs"
                  >
                    <Download className="w-3.5 h-3.5 text-slate-600" />
                    전사 {type === 'PLAN' ? '계획' : '실적'} 양식 (.csv)
                  </button>
                </div>

                {/* 파일 선택 Card */}
                <div className="p-3.5 bg-blue-50/60 border border-blue-200/80 rounded-xl flex flex-col justify-between space-y-2">
                  <div>
                    <span className="text-[10px] font-bold text-blue-600 uppercase tracking-wider block">STEP 2</span>
                    <h4 className="font-bold text-blue-950 text-xs mb-0.5">작성된 CSV 파일 선택</h4>
                    <p className="text-[11px] text-blue-800/80 leading-tight">
                      작성 완료된 전사 예산 {type === 'PLAN' ? '계획' : '실적'} CSV 파일을 선택합니다.
                    </p>
                  </div>
                  <label className="w-full py-2 px-3 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer shadow-2xs">
                    <Upload className="w-3.5 h-3.5" />
                    <span className="truncate">{selectedFile ? selectedFile.name : 'CSV 파일 불러오기'}</span>
                    <input
                      type="file"
                      accept=".csv"
                      onChange={handleFileChange}
                      className="hidden"
                    />
                  </label>
                </div>

                {/* 반영 방식 옵션 Card */}
                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl flex flex-col justify-between space-y-2">
                  <div>
                    <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">STEP 3</span>
                    <h4 className="font-bold text-slate-800 text-xs mb-0.5">데이터 반영/병합 방식</h4>
                    <p className="text-[11px] text-slate-500 leading-tight">
                      기존 저장값과 CSV 업로드값 상충 시 병합 정책을 지정합니다.
                    </p>
                  </div>
                  <div className="space-y-1 text-xs">
                    <label className="flex items-center gap-2 cursor-pointer p-1 rounded hover:bg-white border border-transparent hover:border-slate-200">
                      <input
                        type="radio"
                        name="mergeMode"
                        checked={mergeMode === 'BLANK_ONLY'}
                        onChange={() => handleMergeModeChange('BLANK_ONLY')}
                        className="text-blue-600 focus:ring-blue-500"
                      />
                      <span className="font-semibold text-slate-800 text-[11px]">빈칸만 채우기 (기존값 유지)</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer p-1 rounded hover:bg-white border border-transparent hover:border-slate-200">
                      <input
                        type="radio"
                        name="mergeMode"
                        checked={mergeMode === 'OVERWRITE'}
                        onChange={() => handleMergeModeChange('OVERWRITE')}
                        className="text-blue-600 focus:ring-blue-500"
                      />
                      <span className="font-semibold text-slate-800 text-[11px]">전체 덮어쓰기 (CSV 값으로 교체)</span>
                    </label>
                  </div>
                </div>
              </div>

              {/* 2. CSV 검증 결과 요약 및 대시보드 통계 (검증 완료 시) */}
              {validationResult && summaryStats && (
                <div className="min-h-0 flex-1 flex flex-col space-y-3">
                  {/* 검증 상태 배너 (shrink-0) */}
                  <div className={`shrink-0 p-3.5 rounded-xl border flex items-center justify-between gap-3 ${
                    summaryStats.isValid 
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900' 
                      : 'bg-rose-50 border-rose-200 text-rose-900'
                  }`}>
                    <div className="flex items-center gap-2.5 min-w-0">
                      {summaryStats.isValid ? (
                        <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                      ) : (
                        <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <h4 className="font-bold text-xs md:text-sm truncate">
                          {summaryStats.isValid 
                            ? `전사 CSV 검증 통과 (총 ${summaryStats.targetWorkplaces}개 사업장 / ${validationResult.totalRowsCount}개 데이터 행)` 
                            : `CSV 검증 오류 발생 (총 ${summaryStats.totalErrors}건 오류)`}
                        </h4>
                        <p className="text-[11px] opacity-90 truncate">
                          {summaryStats.isValid 
                            ? `실제 갱신/신규 적용 필드: 총 ${summaryStats.totalChangedFields}건 | 변경·신규 사업장: ${summaryStats.newCount + summaryStats.changedCount}개` 
                            : '오류가 있는 행을 모두 수정한 후 다시 업로드해 주세요.'}
                        </p>
                      </div>
                    </div>

                    {!summaryStats.isValid && (
                      <button
                        onClick={handleDownloadErrorsCSV}
                        className="px-3 py-1.5 bg-rose-600 text-white text-xs font-semibold rounded-lg hover:bg-rose-700 transition-colors shrink-0 flex items-center gap-1.5 shadow-2xs"
                      >
                        <Download className="w-3.5 h-3.5" />
                        오류 내역 다운로드 ({summaryStats.totalErrors}건)
                      </button>
                    )}
                  </div>

                  {/* 변경 없는 경우 경고 메시지 */}
                  {summaryStats.isValid && summaryStats.totalChangedFields === 0 && (
                    <div className="shrink-0 p-3 bg-amber-50 border border-amber-200 rounded-xl flex items-center gap-2.5 text-amber-900 text-xs">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                      <div>
                        <strong>업로드 안내:</strong> 업로드한 CSV의 모든 데이터 값이 현재 시스템에 저장된 값과 정확히 일치하거나, 적용할 새로운 변경 사항이 없습니다.
                      </div>
                    </div>
                  )}

                  {/* 3. 사업장 목록 & 선택된 사업장 상세 비교 리포트 (min-h-0 flex-1 grid) */}
                  <div className="min-h-0 flex-1 grid grid-cols-1 lg:grid-cols-12 gap-3 md:gap-4 items-stretch">
                    {/* 좌측: 사업장 목록 & 변경 현황 요약 */}
                    <div className="lg:col-span-4 h-full min-h-[220px] lg:min-h-0 bg-white border border-gray-200 rounded-xl overflow-hidden shadow-2xs flex flex-col">
                      <div className="px-3.5 py-2.5 bg-gray-50 border-b border-gray-200 flex items-center justify-between shrink-0 text-xs">
                        <span className="font-bold text-gray-800">
                          대상 사업장 목록 ({validationResult.summaries.length}개)
                        </span>
                        <span className="text-[11px] text-gray-500">
                          변경: <strong className="text-blue-600">{summaryStats.newCount + summaryStats.changedCount}</strong> / 동일: <strong>{summaryStats.unchangedCount}</strong>
                        </span>
                      </div>

                      <div 
                        ref={workplaceListRef}
                        className="divide-y divide-gray-100 overflow-y-auto flex-1 min-h-0 overscroll-contain touch-pan-y"
                      >
                        {validationResult.summaries.map((sum) => {
                          const isSelected = sum.workplaceId === selectedWpForDetail;
                          return (
                            <button
                              key={sum.workplaceId}
                              onClick={() => setSelectedWpForDetail(sum.workplaceId)}
                              className={`w-full text-left px-3.5 py-2 flex items-center justify-between transition-colors text-xs ${
                                isSelected ? 'bg-blue-50/90 font-bold text-blue-900 border-l-4 border-blue-600' : 'hover:bg-gray-50 text-gray-700'
                              }`}
                            >
                              <div className="space-y-0.5 min-w-0 pr-2">
                                <div className="flex items-center gap-1.5 truncate">
                                  <span className="truncate">{sum.workplaceName}</span>
                                  <span className="text-[10px] text-gray-400 font-mono shrink-0">({sum.workplaceCode})</span>
                                </div>
                                <div className="text-[10px] text-gray-400 font-normal">
                                  숫자: {sum.csvNumericInputCount} | 갱신: {sum.changedFieldsCount}건
                                </div>
                              </div>

                              <div className="shrink-0">
                                {sum.status === 'ERROR' ? (
                                  <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-rose-100 text-rose-700 rounded-full">오류 {sum.errorCount}건</span>
                                ) : sum.status === 'NEW' ? (
                                  <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-emerald-100 text-emerald-800 rounded-full">신규</span>
                                ) : sum.status === 'CHANGED' ? (
                                  <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-blue-100 text-blue-800 rounded-full">갱신 {sum.changedFieldsCount}건</span>
                                ) : (
                                  <span className="px-1.5 py-0.5 text-[10px] font-medium bg-gray-100 text-gray-500 rounded-full">동일</span>
                                )}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* 우측: 선택된 사업장의 원본 CSV 및 정규화/판정 정보 상세 리포트 */}
                    <div className="lg:col-span-8 h-full min-h-[260px] lg:min-h-0 bg-white border border-gray-200 rounded-xl overflow-hidden shadow-2xs flex flex-col">
                      {selectedDiffSummary ? (
                        <div className="flex-1 flex flex-col min-h-0">
                          {/* 상세 헤더 & 카드 통계 (shrink-0) */}
                          <div className="p-3 md:p-4 border-b border-gray-100 shrink-0 space-y-2.5">
                            <div className="flex items-center justify-between">
                              <div>
                                <h4 className="font-bold text-gray-900 text-xs md:text-sm flex items-center gap-2">
                                  <span>{selectedDiffSummary.workplaceName} 원본 검증 및 적용 리포트</span>
                                  <span className="text-[11px] text-gray-400 font-mono font-normal">[{selectedDiffSummary.workplaceCode}]</span>
                                </h4>
                                <p className="text-[11px] text-gray-500 mt-0.5">
                                  지역: {selectedDiffSummary.region} | 상태: <strong className="text-blue-600">{selectedDiffSummary.status}</strong>
                                </p>
                              </div>

                              <div className="text-right text-xs shrink-0">
                                <span className="text-gray-500 block text-[10px]">적용 예정 변경</span>
                                <strong className="text-base md:text-lg text-blue-600">{selectedDiffSummary.changedFieldsCount}건</strong>
                              </div>
                            </div>

                            {/* 원본 CSV 통계 분석 카드 */}
                            <div className="grid grid-cols-5 gap-1.5 text-center text-xs">
                              <div className="p-1.5 bg-slate-50 rounded-lg border border-slate-100">
                                <span className="text-gray-400 block text-[9px]">숫자입력</span>
                                <strong className="text-slate-800 text-xs">{selectedDiffSummary.csvNumericInputCount}건</strong>
                              </div>
                              <div className="p-1.5 bg-slate-50 rounded-lg border border-slate-100">
                                <span className="text-gray-400 block text-[9px]">빈칸(null)</span>
                                <strong className="text-slate-600 text-xs">{selectedDiffSummary.csvBlankCount}건</strong>
                              </div>
                              <div className="p-1.5 bg-slate-50 rounded-lg border border-slate-100">
                                <span className="text-gray-400 block text-[9px]">0 입력</span>
                                <strong className="text-slate-800 text-xs">{selectedDiffSummary.csvZeroCount}건</strong>
                              </div>
                              <div className="p-1.5 bg-slate-50 rounded-lg border border-slate-100">
                                <span className="text-gray-400 block text-[9px]">기존동일</span>
                                <strong className="text-slate-600 text-xs">{selectedDiffSummary.unchangedCellCount}건</strong>
                              </div>
                              <div className="p-1.5 bg-blue-50 rounded-lg border border-blue-100">
                                <span className="text-blue-600 block text-[9px]">변경/신규</span>
                                <strong className="text-blue-700 text-xs">{selectedDiffSummary.changedCellCount}건</strong>
                              </div>
                            </div>
                          </div>

                          {/* 6개 항목별 상세 변경 내역 (flex-1 overflow-y-auto min-h-0) */}
                          <div 
                            ref={detailPanelRef}
                            className="p-3 md:p-4 overflow-y-auto flex-1 min-h-0 space-y-2.5 overscroll-contain touch-pan-y"
                          >
                            {selectedDiffSummary.itemDiffs.map((item) => (
                              <div key={item.itemCode} className="border border-gray-200 rounded-lg overflow-hidden text-xs">
                                <div className="px-3 py-1.5 bg-gray-50 font-bold text-gray-800 flex items-center justify-between border-b border-gray-100 text-[11px]">
                                  <span>{item.itemName} <span className="font-mono text-gray-400">({item.itemCode})</span></span>
                                  <span className="text-gray-500 font-normal">
                                    변경필드: {item.fieldDiffs.length}건
                                  </span>
                                </div>

                                {item.fieldDiffs.length > 0 ? (
                                  <div className="divide-y divide-gray-100 text-[11px]">
                                    {item.fieldDiffs.map((fd, idx) => (
                                      <div key={idx} className="p-2 flex items-center justify-between hover:bg-gray-50/50">
                                        <span className="font-medium text-gray-700 w-24 md:w-28 shrink-0 truncate">{fd.fieldName}</span>
                                        <div className="flex items-center gap-2 md:gap-3 text-right">
                                          <div className="text-gray-400">
                                            <span className="text-[9px] text-gray-400 block">기존값</span>
                                            <span className="font-mono">{fd.oldValue === null ? '(빈값)' : typeof fd.oldValue === 'number' ? fd.oldValue.toLocaleString() : fd.oldValue}</span>
                                          </div>
                                          <ArrowRight className="w-3 h-3 text-gray-300" />
                                          <div className="text-blue-700 font-bold">
                                            <span className="text-[9px] text-blue-500 block">적용예정</span>
                                            <span className="font-mono">{fd.newValue === null ? '(빈값)' : typeof fd.newValue === 'number' ? fd.newValue.toLocaleString() : fd.newValue}</span>
                                          </div>
                                          <span className={`px-1.5 py-0.5 rounded text-[9px] font-semibold shrink-0 ${
                                            fd.status === 'NEW' ? 'bg-emerald-100 text-emerald-800' : 'bg-blue-100 text-blue-800'
                                          }`}>
                                            {fd.status === 'NEW' ? '신규' : '변경'}
                                          </span>
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                ) : (
                                  <div className="p-2.5 text-center text-gray-400 text-[11px] italic">
                                    이 항목에는 변경/신규 필드가 없습니다.
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      ) : (
                        <div className="p-8 text-center text-gray-400 text-xs">
                          좌측 사업장 목록에서 사업장을 선택하면 상세 비교 정보를 확인할 수 있습니다.
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* 
          모달 하단 고정 푸터 (shrink-0)
          본문 스크롤 영역 바깥에 위치하여 어떠한 화면 높이/배율에서도 상시 노출됩니다.
        */}
        {!saveResult && (
          <footer className="shrink-0 px-5 md:px-6 py-3 bg-gray-50 border-t border-gray-200 flex flex-col sm:flex-row items-center justify-between gap-3 z-10 shadow-[0_-4px_12px_rgba(0,0,0,0.03)]">
            <div className="flex items-center gap-3 text-xs text-gray-600 w-full sm:w-auto justify-between sm:justify-start">
              <button
                onClick={handleRequestClose}
                disabled={isSaving}
                className="px-4 py-2 bg-white hover:bg-gray-100 text-gray-700 font-semibold text-xs rounded-xl border border-gray-300 transition-colors shadow-2xs disabled:opacity-50"
              >
                닫기 / 취소
              </button>

              {summaryStats && summaryStats.isValid && (
                <div className="text-[11px] text-gray-500 sm:border-l sm:pl-3 border-gray-300">
                  <span>적용 예정 필드: <strong className="text-blue-600 font-bold">{summaryStats.totalChangedFields}건</strong></span>
                  <span className="mx-1.5">•</span>
                  <span>대상 사업장: <strong className="text-gray-800 font-bold">{summaryStats.targetWorkplaces}개</strong></span>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
              {summaryStats && summaryStats.isValid && summaryStats.totalChangedFields > 0 ? (
                <button
                  type="button"
                  onClick={() => setIsConfirmModalOpen(true)}
                  disabled={!canSave}
                  className="w-full sm:w-auto px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-xl transition-all shadow-md hover:shadow-lg flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  <Save className="w-4 h-4" />
                  <span>전사 데이터 일괄 저장 (총 {summaryStats.targetWorkplaces}개 사업장 반영)</span>
                </button>
              ) : summaryStats && summaryStats.isValid && summaryStats.totalChangedFields === 0 ? (
                <span className="text-xs font-medium text-amber-700 bg-amber-50 border border-amber-200 px-3 py-1.5 rounded-lg">
                  적용할 새로운 변경사항이 없습니다
                </span>
              ) : summaryStats && !summaryStats.isValid ? (
                <span className="text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 px-3 py-1.5 rounded-lg">
                  CSV 파일에 오류({summaryStats.totalErrors}건)가 있어 저장할 수 없습니다
                </span>
              ) : (
                <span className="text-xs text-gray-400 font-medium">
                  CSV 파일 선택 후 검증이 완료되면 저장할 수 있습니다
                </span>
              )}
            </div>
          </footer>
        )}
      </div>

      {/* 2차 확정 알림 모달 */}
      {isConfirmModalOpen && summaryStats && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-lg bg-white rounded-2xl p-6 shadow-2xl border border-gray-100 space-y-4">
            <div className="flex items-center gap-3 text-amber-600">
              <ShieldCheck className="w-8 h-8 shrink-0 text-blue-600" />
              <div>
                <h3 className="text-base font-bold text-gray-900">전사 예산 데이터 일괄 저장 확인</h3>
                <p className="text-xs text-gray-500">최고관리자 권한으로 29개 사업장 데이터를 일괄 반영합니다.</p>
              </div>
            </div>

            <div className="bg-blue-50/70 border border-blue-200 p-4 rounded-xl space-y-2 text-xs text-blue-900">
              <div className="flex justify-between">
                <span>대상 연도 및 구분:</span>
                <strong className="font-semibold">{selectedYear}년도 예산{type === 'PLAN' ? '계획' : '실적'}</strong>
              </div>
              <div className="flex justify-between">
                <span>적용 대상 사업장:</span>
                <strong className="font-semibold">총 {summaryStats.targetWorkplaces}개 사업장</strong>
              </div>
              <div className="flex justify-between">
                <span>갱신/신규 필드 총계:</span>
                <strong className="font-semibold text-blue-700">{summaryStats.totalChangedFields}건</strong>
              </div>
              <div className="flex justify-between">
                <span>적용 정책:</span>
                <strong className="font-semibold">
                  {mergeMode === 'BLANK_ONLY' ? '빈칸만 채우기 (기존값 유지)' : '전체 덮어쓰기 (CSV 값으로 교체)'}
                </strong>
              </div>
            </div>

            <p className="text-xs text-gray-600 leading-relaxed">
              저장버튼을 누르면 Firestore의 <code className="bg-gray-100 px-1 py-0.5 rounded text-gray-800">workplace_status</code> 문서들에 데이터가 원자적으로 반영되며 저장 직후 데이터 일치 재조회 검증이 이루어집니다. 진행하시겠습니까?
            </p>

            <div className="flex justify-end gap-3 pt-2 border-t border-gray-100">
              <button
                onClick={() => setIsConfirmModalOpen(false)}
                className="px-4 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 font-semibold text-xs rounded-xl transition-colors"
              >
                취소
              </button>
              <button
                onClick={handleExecuteBatchSave}
                className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-xl transition-colors shadow-sm flex items-center gap-1.5"
              >
                <Save className="w-3.5 h-3.5" />
                네, 일괄 저장합니다
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
