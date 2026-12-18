/**
 * @file PastTemplateRecoveryModal.tsx
 * @description 과거 완료점검 및 Revision 기록에 보존된 50문항 평가표 스냅샷을 READ-ONLY로 정밀 진단·그룹화하고,
 *              관리자가 50문항 전체를 사전 검증(미리보기)한 뒤 신규 점검용 평가표로 무손실 안전 복원할 수 있는 전용 모달 컴포넌트입니다.
 */

import { getDefaultIndustry } from '../config/companyBranding';
import React, { useState, useEffect } from 'react';
import { 
  X, 
  Search, 
  Layers, 
  ShieldCheck, 
  AlertCircle, 
  CheckCircle, 
  RefreshCw, 
  ChevronRight, 
  ChevronDown, 
  FileCheck, 
  Clock, 
  Building, 
  Sparkles, 
  Award, 
  FileSpreadsheet, 
  Eye, 
  Check, 
  ArrowRight,
  Database,
  History,
  Info
} from 'lucide-react';
import { 
  scanPastInspectionsFor50QuestionTemplates, 
  deepScanRevisionsFor50QuestionTemplates, 
  restoreChecklistTemplateFromSnapshot,
  DiagnosisScanResult, 
  TemplateCandidateGroup,
  RestoreTemplateResult
} from '../utils/templateRecoveryService';
import { ChecklistItem, CurrentUser, InspectionRecord } from '../types';
import { APP_CONFIG, formatQuarterToDisplay, formatQuarterToInternal } from '../config';
import { logFunctionCall, logEvent } from '../utils/logger';

interface PastTemplateRecoveryModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentUser?: CurrentUser | null;
  currentQuarter?: string;
  currentIndustry?: string;
  memoryInspections?: InspectionRecord[];
  inspections?: InspectionRecord[];
  onRecoveryComplete?: (result: RestoreTemplateResult, recoveredItems: ChecklistItem[]) => void;
  showToast?: (message: string, type?: 'success' | 'error' | 'info' | 'warning') => void;
}

type ModalStep = 
  | 'INITIAL'
  | 'SCANNING_QUICK'
  | 'SCANNING_DEEP'
  | 'SCAN_RESULTS'
  | 'CONFIRM_RECOVERY'
  | 'RECOVERING'
  | 'COMPLETED'
  | 'ERROR';

/**
 * 과거 50문항 평가표 진단 및 복구 전용 모달 컴포넌트입니다.
 */
export default function PastTemplateRecoveryModal({
  isOpen,
  onClose,
  currentUser,
  currentQuarter = APP_CONFIG.DEFAULT_QUARTER,
  currentIndustry = getDefaultIndustry(),
  memoryInspections = [],
  inspections = [],
  onRecoveryComplete,
  showToast
}: PastTemplateRecoveryModalProps) {
  logFunctionCall('PastTemplateRecoveryModal_Render', { isOpen, currentQuarter, currentIndustry });

  const effectiveMemoryInspections = inspections.length > 0 ? inspections : memoryInspections;

  const [step, setStep] = useState<ModalStep>('INITIAL');
  const [scanResult, setScanResult] = useState<DiagnosisScanResult | null>(null);
  const [selectedGroup, setSelectedGroup] = useState<TemplateCandidateGroup | null>(null);
  const [previewGroup, setPreviewGroup] = useState<TemplateCandidateGroup | null>(null);
  const [expandedGroupId, setExpandedGroupId] = useState<string | null>(null);

  // 복구 대상 옵션
  const [targetQuarter, setTargetQuarter] = useState<string>(() => formatQuarterToInternal(currentQuarter));
  const [targetIndustry, setTargetIndustry] = useState<string>(currentIndustry);
  const [makeActiveVersion, setMakeActiveVersion] = useState<boolean>(true);

  // 복구 상태
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [recoveryResult, setRecoveryResult] = useState<RestoreTemplateResult | null>(null);
  const [errorMessage, setErrorMessage] = useState<string>('');

  // 모달이 열릴 때 기본 상태 초기화
  useEffect(() => {
    if (isOpen) {
      logFunctionCall('PastTemplateRecoveryModal_Open');
      setStep('INITIAL');
      setScanResult(null);
      setSelectedGroup(null);
      setPreviewGroup(null);
      setTargetQuarter(formatQuarterToInternal(currentQuarter));
      setTargetIndustry(currentIndustry);
      setErrorMessage('');
    }
  }, [isOpen, currentQuarter, currentIndustry]);

  if (!isOpen) return null;

  /**
   * @function handleStartQuickScan
   * @description 1차 빠른 점검 스캔을 시작합니다. (READ-ONLY)
   */
  const handleStartQuickScan = async () => {
    logFunctionCall('handleStartQuickScan');
    setStep('SCANNING_QUICK');
    setErrorMessage('');

    try {
      const result = await scanPastInspectionsFor50QuestionTemplates(effectiveMemoryInspections);
      setScanResult(result);
      if (result.groups.length > 0) {
        // 기본 추천 그룹 지정
        setSelectedGroup(result.recommendedGroup || result.groups[0]);
      }
      setStep('SCAN_RESULTS');
      logEvent('TEMPLATE_RECOVERY_UI', `Quick scan completed. Found ${result.groups.length} groups from ${result.totalInspectionsScanned} inspections.`);
    } catch (err: any) {
      console.error('[QUICK_SCAN_ERROR]', err);
      setErrorMessage(err.message || '점검 진단 중 오류가 발생했습니다.');
      setStep('ERROR');
    }
  };

  /**
   * @function handleStartDeepScan
   * @description 2차 Revision 및 백업 컬렉션 심층 스캔을 시작합니다. (READ-ONLY)
   */
  const handleStartDeepScan = async () => {
    logFunctionCall('handleStartDeepScan');
    setStep('SCANNING_DEEP');
    setErrorMessage('');

    try {
      const result = await deepScanRevisionsFor50QuestionTemplates(effectiveMemoryInspections);
      setScanResult(result);
      if (result.groups.length > 0) {
        setSelectedGroup(result.recommendedGroup || result.groups[0]);
      }
      setStep('SCAN_RESULTS');
      logEvent('TEMPLATE_RECOVERY_UI', `Deep scan completed. Total candidates found: ${result.total50ItemCandidatesFound}`);
    } catch (err: any) {
      console.error('[DEEP_SCAN_ERROR]', err);
      setErrorMessage(err.message || '심층 진단 중 오류가 발생했습니다.');
      setStep('ERROR');
    }
  };

  /**
   * @function handleSelectCandidateForRecovery
   * @description 특정 50문항 후보 그룹을 복구 대상으로 선택하고 2단계 최종 확인 다이얼로그로 이동합니다.
   * @param {TemplateCandidateGroup} group - 선택된 후보 그룹
   */
  const handleSelectCandidateForRecovery = (group: TemplateCandidateGroup) => {
    logFunctionCall('handleSelectCandidateForRecovery', { groupTitle: group.title, count: group.itemsCount });
    setSelectedGroup(group);
    setStep('CONFIRM_RECOVERY');
  };

  /**
   * @function handleExecuteRestore
   * @description 관리자의 최종 승인에 따라 50문항 템플릿을 canonical 스토리지에 복원합니다.
   */
  const handleExecuteRestore = async () => {
    if (!selectedGroup) return;
    logFunctionCall('handleExecuteRestore', { quarter: targetQuarter, industry: targetIndustry });

    setIsProcessing(true);
    setStep('RECOVERING');

    try {
      const res = await restoreChecklistTemplateFromSnapshot({
        quarter: targetQuarter,
        industry: targetIndustry,
        cleanItems: selectedGroup.cleanTemplateItems,
        selectedGroup,
        currentUser,
        makeActiveInQuestionVersions: makeActiveVersion
      });

      setRecoveryResult(res);

      if (res.success) {
        setStep('COMPLETED');
        logEvent('TEMPLATE_RECOVERY_UI_SUCCESS', `Template recovered for ${targetQuarter}_${targetIndustry}`);
        if (onRecoveryComplete) {
          onRecoveryComplete(res, selectedGroup.cleanTemplateItems);
        }
      } else {
        setErrorMessage(res.error || '복구 처리 중 알 수 없는 오류가 발생했습니다.');
        setStep('ERROR');
      }
    } catch (err: any) {
      console.error('[EXECUTE_RESTORE_ERROR]', err);
      setErrorMessage(err.message || '복구 저장 중 오류가 발생했습니다.');
      setStep('ERROR');
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div 
      id="past-template-recovery-modal-overlay"
      className="fixed inset-0 z-[100] flex items-center justify-center p-4 sm:p-6 bg-slate-950/70 backdrop-blur-sm overflow-y-auto animate-fade-in"
    >
      <div 
        id="past-template-recovery-modal-container"
        className="relative w-full max-w-5xl bg-white rounded-3xl shadow-2xl border border-slate-200 overflow-hidden my-8 max-h-[92vh] flex flex-col"
        role="dialog"
        aria-modal="true"
      >
        {/* 모달 상단 헤더 */}
        <div className="px-6 py-4.5 bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white flex items-center justify-between border-b border-indigo-900/50 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center text-indigo-300 shadow-inner">
              <Sparkles className="w-5 h-5 text-indigo-400" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-black tracking-tight text-white">
                  과거 완료점검 50문항 평가표 진단 및 안전 복원
                </h2>
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black bg-indigo-500/30 text-indigo-200 border border-indigo-400/30">
                  READ-ONLY DIAGNOSIS
                </span>
              </div>
              <p className="text-xs text-indigo-200/80 font-medium">
                과거 점검 스냅샷에서 순수 문항 정의(50문항)만 추출하여 신규 점검용 평가표로 복원합니다.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-xl bg-white/10 hover:bg-white/20 text-white/80 hover:text-white flex items-center justify-center transition cursor-pointer"
            aria-label="닫기"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 절대 안전 원칙 안내 배너 */}
        <div className="bg-amber-50 px-6 py-2.5 border-b border-amber-200/80 flex items-center gap-2.5 text-xs text-amber-900 font-semibold shrink-0">
          <ShieldCheck className="w-4 h-4 text-amber-600 shrink-0" />
          <span>
            <strong>절대 안전 보장:</strong> 본 진단은 100% 읽기 전용(Read-Only)으로 수행되며, 과거 완료점검의 답변, 점수, 서명, 사진 등 원본 데이터는 단 하나도 수정되지 않습니다.
          </span>
        </div>

        {/* 메인 바디 영역 (단계별 전환) */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">

          {/* 1. INITIAL 단계: 진단 시작 전 */}
          {step === 'INITIAL' && (
            <div className="space-y-6 py-4">
              <div className="text-center max-w-xl mx-auto space-y-3">
                <div className="w-16 h-16 bg-indigo-50 rounded-3xl border border-indigo-100 flex items-center justify-center text-indigo-600 mx-auto shadow-sm">
                  <Search className="w-8 h-8" />
                </div>
                <h3 className="text-lg font-black text-slate-800">
                  과거 완료점검에서 원래의 50문항 평가표 찾기
                </h3>
                <p className="text-xs text-slate-500 leading-relaxed">
                  현재 화면에 기본 8문항이 표시되고 있다면, 과거에 실제 50문항으로 완료했던 점검 레코드의 문항 스냅샷(<code className="bg-slate-100 px-1 py-0.5 rounded text-indigo-600 font-mono text-[11px]">questionSnapshot</code>, <code className="bg-slate-100 px-1 py-0.5 rounded text-indigo-600 font-mono text-[11px]">checklistSnapshot</code>)을 검색하여 원본 50문항 템플릿을 깨끗하게 복구할 수 있습니다.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 max-w-3xl mx-auto">
                <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-1.5">
                  <div className="flex items-center gap-2 text-indigo-700 font-bold text-xs">
                    <Database className="w-4 h-4" />
                    <span>1. READ-ONLY 스냅샷 탐색</span>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    과거 점검 데이터베이스를 안전하게 읽기 전용으로 스캔하여 50문항이 보존된 점검을 식별합니다.
                  </p>
                </div>

                <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-1.5">
                  <div className="flex items-center gap-2 text-indigo-700 font-bold text-xs">
                    <FileCheck className="w-4 h-4" />
                    <span>2. 순수 문항 정의 추출</span>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    점검자 답변, 점수, 사진 등은 원천 제거하고 순수 평가항목 50개 정의만 표준화합니다.
                  </p>
                </div>

                <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-1.5">
                  <div className="flex items-center gap-2 text-indigo-700 font-bold text-xs">
                    <Sparkles className="w-4 h-4" />
                    <span>3. 관리자 승인 후 복구</span>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    50문항 전체를 미리 확인한 후, 신규 점검 작성용 템플릿으로 안전하게 게시합니다.
                  </p>
                </div>
              </div>

              <div className="text-center pt-4">
                <button
                  type="button"
                  onClick={handleStartQuickScan}
                  className="px-8 py-3.5 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white font-black text-sm rounded-2xl shadow-lg shadow-indigo-500/25 transition flex items-center gap-2 mx-auto cursor-pointer"
                >
                  <Search className="w-4 h-4" />
                  <span>1차 점검 스냅샷 검색 시작</span>
                </button>
              </div>
            </div>
          )}

          {/* 2. SCANNING 단계: 검색 중 스피너 */}
          {(step === 'SCANNING_QUICK' || step === 'SCANNING_DEEP') && (
            <div className="py-16 text-center space-y-4">
              <div className="w-14 h-14 border-4 border-indigo-200 border-t-indigo-600 rounded-full animate-spin mx-auto" />
              <div className="space-y-1">
                <h4 className="text-sm font-black text-slate-800">
                  {step === 'SCANNING_QUICK' ? '과거 점검 레코드 스냅샷 진단 중...' : '과거 Revision 및 백업 컬렉션 심층 진단 중...'}
                </h4>
                <p className="text-xs text-slate-500">
                  Firestore 읽기 최적화를 준수하며 50문항 평가표 스냅샷을 안전하게 분석하고 있습니다.
                </p>
              </div>
            </div>
          )}

          {/* 3. SCAN_RESULTS 단계: 후보 목록 및 그룹화 표시 */}
          {step === 'SCAN_RESULTS' && scanResult && (
            <div className="space-y-6">
              {/* 스캔 요약 바 */}
              <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 flex flex-wrap items-center justify-between gap-4 text-xs">
                <div className="flex items-center gap-6">
                  <div>
                    <span className="text-slate-400 block text-[10px] font-bold">조사된 점검 건수</span>
                    <strong className="text-slate-800 font-extrabold text-sm">{scanResult.totalInspectionsScanned}건</strong>
                  </div>
                  <div className="border-l border-slate-200 pl-6">
                    <span className="text-slate-400 block text-[10px] font-bold">50문항 후보 발견</span>
                    <strong className="text-indigo-600 font-extrabold text-sm">{scanResult.total50ItemCandidatesFound}건</strong>
                  </div>
                  <div className="border-l border-slate-200 pl-6">
                    <span className="text-slate-400 block text-[10px] font-bold">식별된 고유 평가표</span>
                    <strong className="text-slate-800 font-extrabold text-sm">{scanResult.groups.length}종</strong>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleStartDeepScan}
                    className="px-3 py-1.5 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 font-bold text-xs rounded-xl transition flex items-center gap-1.5 cursor-pointer shadow-3xs"
                  >
                    <History className="w-3.5 h-3.5 text-indigo-600" />
                    <span>과거 Revision까지 심층 검색</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleStartQuickScan}
                    className="px-3 py-1.5 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 font-bold text-xs rounded-xl transition flex items-center gap-1.5 cursor-pointer shadow-3xs"
                    title="다시 검색"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* 경고 메시지 표출 */}
              {scanResult.warnings.length > 0 && (
                <div className="p-3 bg-amber-50 rounded-xl border border-amber-200 text-xs text-amber-800 space-y-1">
                  {scanResult.warnings.map((w, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* 후보가 전혀 없는 경우 */}
              {scanResult.groups.length === 0 ? (
                <div className="py-12 text-center space-y-3 bg-slate-50/50 rounded-2xl border border-dashed border-slate-200">
                  <AlertCircle className="w-10 h-10 text-slate-300 mx-auto" />
                  <div className="space-y-1">
                    <strong className="text-slate-700 block text-sm">50문항 평가표 스냅샷을 찾지 못했습니다</strong>
                    <p className="text-xs text-slate-400 max-w-md mx-auto">
                      과거 완료점검 및 Revision 기록에 정확히 50문항으로 보존된 평가표가 존재하지 않습니다. 상단의 [과거 Revision까지 심층 검색]을 실행하시거나, [문항 버전관리] 메뉴에서 원본 CSV를 새로 업로드해 주십시오.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-black text-slate-700 flex items-center gap-1.5">
                      <Layers className="w-4 h-4 text-indigo-600" />
                      발견된 50문항 평가표 후보 목록 ({scanResult.groups.length}종)
                    </h4>
                    <span className="text-[11px] text-slate-400">
                      동일한 50문항 정의를 공유하는 점검들을 그룹화하여 표시합니다.
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-4">
                    {scanResult.groups.map((group, idx) => {
                      const rep = group.representativeInspection;
                      const isExpanded = expandedGroupId === group.fingerprint;

                      return (
                        <div
                          key={group.fingerprint}
                          className={`p-5 rounded-2xl border transition-all ${
                            group.isMostUsed
                              ? 'bg-indigo-50/30 border-indigo-200 shadow-sm ring-1 ring-indigo-500/20'
                              : 'bg-white border-slate-200 hover:border-slate-300'
                          }`}
                        >
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                            <div className="space-y-1.5 flex-1">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-sm font-black text-slate-900">
                                  {group.title}
                                </span>
                                {group.isMostUsed && (
                                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black bg-indigo-600 text-white flex items-center gap-1">
                                    <Award className="w-3 h-3" />
                                    가장 많이 사용된 50문항 평가표
                                  </span>
                                )}
                                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
                                  동일 평가표 사용 완료점검: <strong>{group.matchingCount}건</strong>
                                </span>
                              </div>

                              <div className="flex items-center gap-4 text-xs text-slate-600 flex-wrap">
                                <span className="flex items-center gap-1">
                                  <Building className="w-3.5 h-3.5 text-slate-400" />
                                  대표 출처: <strong>{rep.workplaceName}</strong> ({rep.date})
                                </span>
                                <span className="border-l border-slate-200 pl-4">
                                  문항 수: <strong className="text-indigo-600">{group.itemsCount}개</strong>
                                </span>
                                <span className="border-l border-slate-200 pl-4">
                                  최대 배점: <strong>{group.totalMaxScore}점</strong>
                                </span>
                                <span className="border-l border-slate-200 pl-4 text-slate-400 text-[11px]">
                                  스냅샷: {rep.sourceField}
                                </span>
                              </div>

                              {/* 대분류 태그 */}
                              <div className="flex items-center gap-1.5 flex-wrap pt-1">
                                {group.divisions.map((div, dIdx) => (
                                  <span
                                    key={dIdx}
                                    className="px-2 py-0.5 bg-slate-100 text-slate-600 rounded text-[10px] font-medium"
                                  >
                                    {div}
                                  </span>
                                ))}
                              </div>

                              {/* 유효성 경고 */}
                              {group.validationWarnings.length > 0 && (
                                <div className="p-2 bg-amber-50 rounded-lg border border-amber-200 text-[11px] text-amber-800">
                                  {group.validationWarnings.join(' / ')}
                                </div>
                              )}
                            </div>

                            {/* 액션 버튼 */}
                            <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                              <button
                                type="button"
                                onClick={() => setPreviewGroup(group)}
                                className="px-3.5 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 font-bold text-xs rounded-xl transition flex items-center gap-1.5 cursor-pointer shadow-3xs"
                              >
                                <Eye className="w-3.5 h-3.5 text-indigo-600" />
                                <span>50문항 미리보기</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => handleSelectCandidateForRecovery(group)}
                                className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white font-extrabold text-xs rounded-xl shadow-xs transition flex items-center gap-1.5 cursor-pointer"
                              >
                                <Check className="w-3.5 h-3.5" />
                                <span>이 50문항을 복구 후보로 선택</span>
                              </button>
                            </div>
                          </div>

                          {/* 사용된 점검 목록 펼치기 */}
                          <div className="mt-3 pt-3 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
                            <button
                              type="button"
                              onClick={() => setExpandedGroupId(isExpanded ? null : group.fingerprint)}
                              className="flex items-center gap-1 text-slate-600 hover:text-indigo-600 font-medium transition cursor-pointer"
                            >
                              {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                              <span>동일 평가표를 사용한 완료점검 {group.matchingInspections.length}건 목록 보기</span>
                            </button>
                          </div>

                          {isExpanded && (
                            <div className="mt-3 p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs space-y-1.5 max-h-40 overflow-y-auto">
                              {group.matchingInspections.map((m, mIdx) => (
                                <div key={mIdx} className="flex items-center justify-between text-slate-600 text-[11px] py-1 border-b border-slate-100 last:border-0">
                                  <span className="font-bold text-slate-800">{m.workplaceName}</span>
                                  <span className="text-slate-400">점검일: {m.date} | {m.quarter} | 소스: {m.sourceField}</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 4. CONFIRM_RECOVERY 단계: 2단계 최종 확인 다이얼로그 */}
          {step === 'CONFIRM_RECOVERY' && selectedGroup && (
            <div className="space-y-6 max-w-2xl mx-auto py-2">
              <div className="text-center space-y-2">
                <div className="w-12 h-12 rounded-2xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600 mx-auto">
                  <ShieldCheck className="w-6 h-6" />
                </div>
                <h3 className="text-base font-black text-slate-800">
                  50문항 평가표 복구 최종 확인 (2단계)
                </h3>
                <p className="text-xs text-slate-500">
                  아래의 정보로 신규 점검용 표준 평가표를 복원합니다. 복구 후 신규 점검 화면에 50문항이 즉시 적용됩니다.
                </p>
              </div>

              {/* Before & After 비교 카드 */}
              <div className="bg-slate-50 rounded-2xl border border-slate-200 p-5 space-y-4">
                <div className="grid grid-cols-2 gap-4 text-xs">
                  <div className="p-3.5 bg-rose-50/50 rounded-xl border border-rose-100 space-y-1">
                    <span className="text-[10px] font-bold text-rose-500 block">현재 적용 중인 평가표</span>
                    <strong className="text-sm font-black text-rose-950 block">기본 8문항 (32점)</strong>
                    <span className="text-[11px] text-rose-700">임시 부트스트랩 기본본</span>
                  </div>

                  <div className="p-3.5 bg-emerald-50/60 rounded-xl border border-emerald-200 space-y-1">
                    <span className="text-[10px] font-bold text-emerald-600 block">복구 후 적용될 평가표</span>
                    <strong className="text-sm font-black text-emerald-950 block">50문항 ({selectedGroup.totalMaxScore}점)</strong>
                    <span className="text-[11px] text-emerald-700">과거 완료점검 원본 복원</span>
                  </div>
                </div>

                <div className="border-t border-slate-200 pt-3 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between text-slate-600">
                    <span className="font-bold">적용 점검 시기 (분기):</span>
                    <span className="font-extrabold text-slate-900">{formatQuarterToDisplay(targetQuarter)} ({targetQuarter})</span>
                  </div>
                  <div className="flex items-center justify-between text-slate-600">
                    <span className="font-bold">적용 산업 분류 (업종):</span>
                    <span className="font-extrabold text-slate-900">{targetIndustry}</span>
                  </div>
                  <div className="flex items-center justify-between text-slate-600">
                    <span className="font-bold">복구 원본 출처:</span>
                    <span className="text-slate-800 font-semibold">
                      {selectedGroup.representativeInspection.workplaceName} ({selectedGroup.representativeInspection.date}) 외 {selectedGroup.matchingCount}건 동일
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-slate-600">
                    <span className="font-bold">문항 버전관리(active) 동시 활성화:</span>
                    <label className="flex items-center gap-1.5 cursor-pointer font-bold text-indigo-700">
                      <input
                        type="checkbox"
                        checked={makeActiveVersion}
                        onChange={(e) => setMakeActiveVersion(e.target.checked)}
                        className="rounded text-indigo-600 focus:ring-indigo-500"
                      />
                      <span>활성(active) 버전으로 즉시 게시</span>
                    </label>
                  </div>
                </div>
              </div>

              {/* 안전 확인 문구 */}
              <div className="p-4 bg-indigo-50 rounded-2xl border border-indigo-200 text-xs text-indigo-900 space-y-1">
                <div className="flex items-center gap-2 font-bold text-indigo-950">
                  <Info className="w-4 h-4 text-indigo-600 shrink-0" />
                  <span>확인 안내 사항</span>
                </div>
                <p className="text-[11px] leading-relaxed text-indigo-900/90">
                  선택한 과거 완료점검의 50문항을 <strong>{formatQuarterToDisplay(targetQuarter)} {targetIndustry}</strong> 신규점검용 평가표로 복원합니다. 과거 완료점검의 답변 및 점수는 전혀 변경되지 않으며, 신규 점검 작성 시 이 50문항 평가표가 즉시 적용됩니다.
                </p>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setStep('SCAN_RESULTS')}
                  className="px-5 py-2.5 border border-slate-200 rounded-xl hover:bg-slate-50 text-slate-700 font-bold text-xs transition cursor-pointer"
                >
                  이전 단계 (후보 재선택)
                </button>
                <button
                  type="button"
                  onClick={handleExecuteRestore}
                  disabled={isProcessing}
                  className="px-6 py-2.5 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 disabled:bg-slate-300 text-white font-extrabold text-xs rounded-xl shadow-md shadow-indigo-500/20 transition flex items-center gap-2 cursor-pointer"
                >
                  <Check className="w-4 h-4" />
                  <span>50문항 평가표 최종 복구 확정</span>
                </button>
              </div>
            </div>
          )}

          {/* 5. RECOVERING 단계: 저장 중 */}
          {step === 'RECOVERING' && (
            <div className="py-16 text-center space-y-4">
              <div className="w-14 h-14 border-4 border-indigo-200 border-t-indigo-600 rounded-full animate-spin mx-auto" />
              <div className="space-y-1">
                <h4 className="text-sm font-black text-slate-800">
                  50문항 평가표를 신규 점검 표준 템플릿으로 복원 중...
                </h4>
                <p className="text-xs text-slate-500">
                  Firestore <code className="font-mono text-indigo-600">checklist_templates</code> 및 <code className="font-mono text-indigo-600">question_set_versions</code>에 안전하게 동기화하고 있습니다.
                </p>
              </div>
            </div>
          )}

          {/* 6. COMPLETED 단계: 복구 완료 */}
          {step === 'COMPLETED' && recoveryResult && (
            <div className="py-8 text-center space-y-6 max-w-lg mx-auto">
              <div className="w-16 h-16 bg-emerald-50 rounded-3xl border border-emerald-100 flex items-center justify-center text-emerald-600 mx-auto shadow-sm">
                <CheckCircle className="w-9 h-9" />
              </div>

              <div className="space-y-2">
                <h3 className="text-lg font-black text-slate-900">
                  50문항 평가표 복구가 성공적으로 완료되었습니다!
                </h3>
                <p className="text-xs text-slate-500">
                  신규 점검 작성 시 50문항({recoveryResult.totalScore}점 만점) 평가표가 즉시 적용됩니다.
                </p>
              </div>

              <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 text-left text-xs space-y-2">
                <div className="flex items-center justify-between text-slate-600">
                  <span>적용 분기/업종:</span>
                  <strong className="text-slate-900">{formatQuarterToDisplay(recoveryResult.quarter)} / {recoveryResult.industry}</strong>
                </div>
                <div className="flex items-center justify-between text-slate-600">
                  <span>복원된 문항 수:</span>
                  <strong className="text-indigo-600">{recoveryResult.itemsCount}문항 (총 {recoveryResult.totalScore}점)</strong>
                </div>
                <div className="flex items-center justify-between text-slate-600">
                  <span>Firestore 템플릿 ID:</span>
                  <code className="text-slate-700 font-mono text-[11px]">{recoveryResult.firestoreTemplateDocId}</code>
                </div>
                {recoveryResult.versionId && (
                  <div className="flex items-center justify-between text-slate-600">
                    <span>문항 버전 ID:</span>
                    <code className="text-indigo-700 font-mono text-[11px]">{recoveryResult.versionId} (active)</code>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={onClose}
                className="px-8 py-3 bg-slate-900 hover:bg-slate-800 text-white font-extrabold text-xs rounded-2xl shadow-lg transition cursor-pointer mx-auto"
              >
                확인 및 관리 콘솔로 돌아가기
              </button>
            </div>
          )}

          {/* 7. ERROR 단계: 오류 발생 시 */}
          {step === 'ERROR' && (
            <div className="py-8 text-center space-y-4 max-w-md mx-auto">
              <div className="w-14 h-14 bg-rose-50 rounded-3xl border border-rose-100 flex items-center justify-center text-rose-600 mx-auto">
                <AlertCircle className="w-8 h-8" />
              </div>
              <div className="space-y-1">
                <h4 className="text-sm font-black text-slate-900">작업 처리 중 오류가 발생했습니다</h4>
                <p className="text-xs text-rose-600 font-medium">{errorMessage}</p>
              </div>
              <div className="flex items-center justify-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setStep('INITIAL')}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl transition cursor-pointer"
                >
                  처음으로 돌아가기
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs rounded-xl transition cursor-pointer"
                >
                  닫기
                </button>
              </div>
            </div>
          )}

        </div>

        {/* 50문항 전체 미리보기 서브 모달 */}
        {previewGroup && (
          <div 
            id="preview-items-submodal"
            className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-fade-in"
          >
            <div className="bg-white w-full max-w-4xl rounded-3xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[85vh]">
              {/* 서브 모달 헤더 */}
              <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between border-b border-slate-800 shrink-0">
                <div className="flex items-center gap-2.5">
                  <FileSpreadsheet className="w-5 h-5 text-indigo-400" />
                  <div>
                    <h3 className="text-sm font-black text-white">
                      {previewGroup.title} - 전체 50문항 상세 정의 미리보기
                    </h3>
                    <p className="text-[11px] text-slate-400">
                      총 {previewGroup.itemsCount}문항 / 최대배점 합계: {previewGroup.totalMaxScore}점 (답변·점수 등 점검 결과는 원천 제외됨)
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewGroup(null)}
                  className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* 문항 목록 테이블 */}
              <div className="flex-1 overflow-y-auto p-4">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-black text-slate-600">
                      <th className="py-2.5 px-3 w-12 text-center">No</th>
                      <th className="py-2.5 px-3 w-32">대분류</th>
                      <th className="py-2.5 px-3 w-28">소분류</th>
                      <th className="py-2.5 px-3">평가항목 및 기준</th>
                      <th className="py-2.5 px-2 w-14 text-center text-emerald-700">우수</th>
                      <th className="py-2.5 px-2 w-14 text-center text-amber-700">보통</th>
                      <th className="py-2.5 px-2 w-14 text-center text-rose-700">미흡</th>
                      <th className="py-2.5 px-2 w-14 text-center text-indigo-700">최고</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-medium">
                    {previewGroup.cleanTemplateItems.map((itm, idx) => (
                      <tr key={itm.id} className="hover:bg-slate-50/50 transition">
                        <td className="py-2 px-3 text-center font-mono font-bold text-slate-400">
                          {itm.no || itm.displayNo || (idx + 1)}
                        </td>
                        <td className="py-2 px-3 text-slate-700 font-bold text-[11px]">
                          {itm.division}
                        </td>
                        <td className="py-2 px-3 text-slate-500 text-[11px]">
                          {itm.subDivision || '-'}
                        </td>
                        <td className="py-2 px-3 space-y-0.5">
                          <strong className="text-slate-900 block text-xs">{itm.question}</strong>
                          {itm.criteria && (
                            <p className="text-[11px] text-slate-500 leading-snug">{itm.criteria}</p>
                          )}
                        </td>
                        <td className="py-2 px-2 text-center font-bold text-emerald-700">
                          {itm.scoreOptions?.우수 ?? 4}
                        </td>
                        <td className="py-2 px-2 text-center font-bold text-amber-700">
                          {itm.scoreOptions?.보통 ?? 2}
                        </td>
                        <td className="py-2 px-2 text-center font-bold text-rose-700">
                          {itm.scoreOptions?.미흡 ?? 0}
                        </td>
                        <td className="py-2 px-2 text-center font-black text-indigo-700 bg-indigo-50/30">
                          {itm.maxScore}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* 서브 모달 푸터 */}
              <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between shrink-0">
                <span className="text-xs text-slate-500">
                  확인 후 [이 50문항으로 복구 진행]을 클릭하면 2단계 확인 단계로 이동합니다.
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPreviewGroup(null)}
                    className="px-4 py-2 border border-slate-300 rounded-xl hover:bg-white text-slate-700 font-bold text-xs transition cursor-pointer"
                  >
                    닫기
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const g = previewGroup;
                      setPreviewGroup(null);
                      handleSelectCandidateForRecovery(g);
                    }}
                    className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold text-xs rounded-xl shadow-xs transition flex items-center gap-1.5 cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>이 50문항으로 복구 진행</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

      </div>
    </div>
  );
}
