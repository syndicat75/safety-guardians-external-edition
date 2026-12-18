/**
 * @file InspectionAnswerRecoveryModal.tsx
 * @description SAFETY GUARDIANS 관리자 전용 점검 답변 복구 및 정밀 진단 모달 컴포넌트입니다.
 *              Firestore, IndexedDB, Document Revisions, revision history 및 백업 JSON을 READ-ONLY로 조사하여
 *              실제 과거 평가등급(우수/보통/미흡) 원본을 찾아 안전하게 복원합니다.
 */

import React, { useState, useMemo } from 'react';
import { Firestore } from 'firebase/firestore';
import {
  RotateCcw,
  Search,
  FileCheck,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Database,
  History,
  FileText,
  Download,
  ShieldAlert,
  Loader2,
  X,
  ChevronRight,
  HelpCircle,
  ArrowRight,
  Info,
  Check,
  Upload,
  Layers,
  CheckSquare,
  Square,
  AlertCircle
} from 'lucide-react';
import { CurrentUser } from '../types';
import { logFunctionCall } from '../utils/logger';
import {
  diagnoseAllInspectionSources,
  diagnoseAllCompletedInspections,
  executeInspectionAnswerRecovery,
  executeBulkInspectionAnswerRecovery,
  InspectionRecoveryDiagnosisResult,
  InspectionRecoveryCandidate,
  BulkRecoveryDiagnosticReport
} from '../utils/inspectionRecoveryService';
import { WORKPLACES } from '../data/workplaces';

interface InspectionAnswerRecoveryModalProps {
  db: Firestore | null;
  currentUser: CurrentUser | null;
  onClose: () => void;
  onRecoverySuccess?: () => void;
}

/**
 * @function InspectionAnswerRecoveryModal
 * @description 관리자가 유실된 점검표 원본 답변을 개별 또는 전체 완료기록 단위로 READ-ONLY 진단하고
 *              사전 백업 후 안전하게 일괄 복원할 수 있는 대화상자입니다.
 */
export default function InspectionAnswerRecoveryModal({
  db,
  currentUser,
  onClose,
  onRecoverySuccess
}: InspectionAnswerRecoveryModalProps) {
  logFunctionCall('InspectionAnswerRecoveryModal.Render', { userId: currentUser?.id });

  // 탭 상태: 'single' (개별 점검 진단) vs 'bulk' (전체 완료 기록 일괄 진단)
  const [activeTab, setActiveTab] = useState<'single' | 'bulk'>('bulk');

  // [단일 점검 모드 상태]
  const [searchInspectionId, setSearchInspectionId] = useState<string>('');
  const [selectedWorkplaceId, setSelectedWorkplaceId] = useState<string>('W09');
  const [searchDate, setSearchDate] = useState<string>('2026-08-13');
  const [backupJsonRecord, setBackupJsonRecord] = useState<any>(null);
  const [backupJsonFileName, setBackupJsonFileName] = useState<string>('');

  const [isDiagnosingSingle, setIsDiagnosingSingle] = useState<boolean>(false);
  const [singleDiagnosisResult, setSingleDiagnosisResult] = useState<InspectionRecoveryDiagnosisResult | null>(null);
  const [selectedCandidate, setSelectedCandidate] = useState<InspectionRecoveryCandidate | null>(null);

  // [전체 일괄 진단 모드 상태]
  const [isDiagnosingBulk, setIsDiagnosingBulk] = useState<boolean>(false);
  const [bulkReport, setBulkReport] = useState<BulkRecoveryDiagnosticReport | null>(null);
  const [selectedInspectionIds, setSelectedInspectionIds] = useState<Set<string>>(new Set());

  // 실행 및 로그 상태
  const [isExecuting, setIsExecuting] = useState<boolean>(false);
  const [executionLog, setExecutionLog] = useState<string | null>(null);
  const [executionError, setExecutionError] = useState<string | null>(null);

  // JSON 파일 업로드 핸들러
  const handleJsonFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setBackupJsonFileName(file.name);
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const json = JSON.parse(event.target?.result as string);
        const record = Array.isArray(json) ? json[0] : (json.data?.inspections?.[0] || json);
        setBackupJsonRecord(record);
        if (record.id || record.inspectionId) {
          setSearchInspectionId(record.id || record.inspectionId);
        }
      } catch (err: any) {
        alert('유효하지 않은 백업 JSON 파일입니다: ' + err.message);
      }
    };
    reader.readAsText(file);
  };

  // 단일 점검 100% READ ONLY 진단
  const handleRunSingleDiagnosis = async () => {
    if (!db && !backupJsonRecord) {
      alert('Firestore 연결 또는 백업 JSON 파일이 필요합니다.');
      return;
    }

    let targetId = searchInspectionId.trim();

    if (!targetId && db) {
      setIsDiagnosingSingle(true);
      try {
        const { collection, query, where, getDocs } = await import('firebase/firestore');
        const q = query(
          collection(db, 'inspections'),
          where('workplaceId', '==', selectedWorkplaceId),
          where('date', '==', searchDate)
        );
        const snap = await getDocs(q);
        if (!snap.empty) {
          targetId = snap.docs[0].id;
          setSearchInspectionId(targetId);
        } else {
          const wpName = WORKPLACES.find(w => w.id === selectedWorkplaceId)?.name || '수지공장';
          const q2 = query(
            collection(db, 'inspections'),
            where('workplaceName', '==', wpName),
            where('date', '==', searchDate)
          );
          const snap2 = await getDocs(q2);
          if (!snap2.empty) {
            targetId = snap2.docs[0].id;
            setSearchInspectionId(targetId);
          }
        }
      } catch (err) {
        console.warn('Inspection search error:', err);
      }
    }

    if (!targetId) {
      alert('점검 기록 ID를 입력하거나 사업장 및 점검일을 선택해주세요.');
      setIsDiagnosingSingle(false);
      return;
    }

    setIsDiagnosingSingle(true);
    setExecutionError(null);
    setExecutionLog(null);

    try {
      const result = await diagnoseAllInspectionSources(db, targetId, backupJsonRecord);
      setSingleDiagnosisResult(result);
      setSelectedCandidate(result.recommendedCandidate);
    } catch (err: any) {
      setExecutionError(`단일 진단 도중 오류 발생: ${err.message || err}`);
    } finally {
      setIsDiagnosingSingle(false);
    }
  };

  // 전체 완료 점검기록 100% READ ONLY 진단 실행
  const handleRunBulkDiagnosis = async () => {
    if (!db) {
      alert('Firestore DB 연결이 필요합니다.');
      return;
    }

    setIsDiagnosingBulk(true);
    setExecutionError(null);
    setExecutionLog(null);

    try {
      const report = await diagnoseAllCompletedInspections(db);
      setBulkReport(report);

      // 기본 선택: 'A. 완전 복구 가능' 상태인 문서들만 기본 선택
      const autoSelected = new Set<string>();
      report.diagnostics.forEach(d => {
        if (d.diagnosisSummary === 'A. 완전 복구 가능' && d.recommendedCandidate) {
          autoSelected.add(d.inspectionId);
        }
      });
      setSelectedInspectionIds(autoSelected);
    } catch (err: any) {
      setExecutionError(`전체 진단 도중 오류 발생: ${err.message || err}`);
    } finally {
      setIsDiagnosingBulk(false);
    }
  };

  // 진단 결과 리포트 다운로드 (CSV / JSON)
  const handleDownloadBulkReport = (format: 'json' | 'csv') => {
    if (!bulkReport) return;

    if (format === 'json') {
      const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(bulkReport, null, 2));
      const downloadAnchor = document.createElement('a');
      downloadAnchor.setAttribute('href', dataStr);
      downloadAnchor.setAttribute('download', `safety-guardians-bulk-diagnostic-report-${Date.now()}.json`);
      document.body.appendChild(downloadAnchor);
      downloadAnchor.click();
      downloadAnchor.remove();
    } else {
      let csv = 'InspectionID,Workplace,Date,CurrentScore,CurrentAnswered,CandidateScore,CandidateAnswered,BestSource,Status\n';
      bulkReport.diagnostics.forEach(d => {
        const curCand = d.candidates.find(c => c.sourceName.includes('Firestore'));
        csv += `"${d.inspectionId}","${d.workplaceName}","${d.date}",${d.storedNormalizedScore ?? d.storedFinalScore},${curCand?.canonicalAnsweredCount || 0},${d.recommendedCandidate?.recalculatedNormalizedScore || 0},${d.recommendedCandidate?.canonicalAnsweredCount || 0},"${d.recommendedCandidate?.sourceName || 'N/A'}","${d.diagnosisSummary}"\n`;
      });

      const dataStr = 'data:text/csv;charset=utf-8,\uFEFF' + encodeURIComponent(csv);
      const downloadAnchor = document.createElement('a');
      downloadAnchor.setAttribute('href', dataStr);
      downloadAnchor.setAttribute('download', `safety-guardians-bulk-diagnostic-report-${Date.now()}.csv`);
      document.body.appendChild(downloadAnchor);
      downloadAnchor.click();
      downloadAnchor.remove();
    }
  };

  // 체크박스 토글
  const toggleSelectInspection = (id: string) => {
    const next = new Set(selectedInspectionIds);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    setSelectedInspectionIds(next);
  };

  // 완전 복구 가능 항목 전체 선택 토글
  const toggleSelectAllFullRecoverable = () => {
    if (!bulkReport) return;
    const fullIds = bulkReport.diagnostics
      .filter(d => d.diagnosisSummary === 'A. 완전 복구 가능')
      .map(d => d.inspectionId);

    const allSelected = fullIds.every(id => selectedInspectionIds.has(id));
    const next = new Set(selectedInspectionIds);

    if (allSelected) {
      fullIds.forEach(id => next.delete(id));
    } else {
      fullIds.forEach(id => next.add(id));
    }
    setSelectedInspectionIds(next);
  };

  // 선택된 항목 일괄 복구 실행
  const handleConfirmBulkRecovery = async () => {
    if (!db || !currentUser || !bulkReport) return;

    const targetList = bulkReport.diagnostics.filter(d => selectedInspectionIds.has(d.inspectionId));

    if (targetList.length === 0) {
      alert('복구할 점검기록을 선택해주세요.');
      return;
    }

    const confirmMsg = `[최종 점검 요약 확인]\n\n선택한 총 ${targetList.length}건의 완료 점검기록에 대해 원본 답변을 복구하시겠습니까?\n\n- 실행 내용: 각 기록의 현재 상태를 'inspection_recovery_backups'에 자동 백업 후 유효 답변(우수/보통/미흡) 동기화 및 환산 점수 재계산.\n- 사진, 서명, 결재정보, 의견 100% 보완 유지.\n\n정말로 실행하시겠습니까?`;
    if (!window.confirm(confirmMsg)) return;

    setIsExecuting(true);
    setExecutionError(null);
    setExecutionLog(null);

    try {
      const res = await executeBulkInspectionAnswerRecovery({
        db,
        recordsToRecover: targetList,
        currentUser
      });

      setExecutionLog(`총 ${res.totalRequested}건 중 ${res.successCount}건 복구 성공 (실패 ${res.failureCount}건)`);
      if (onRecoverySuccess) onRecoverySuccess();

      // 재진단 자동 갱신
      await handleRunBulkDiagnosis();
    } catch (err: any) {
      setExecutionError(`일괄 복구 중 예외 발생: ${err.message || err}`);
    } finally {
      setIsExecuting(false);
    }
  };

  // 단일 점검 복구 실행
  const handleConfirmSingleRecovery = async () => {
    if (!db || !currentUser || !singleDiagnosisResult || !selectedCandidate) return;

    const confirmMsg = `[주의] 출처 (${selectedCandidate.sourceName})의 답변 ${selectedCandidate.canonicalAnsweredCount}건으로 점검표(${singleDiagnosisResult.inspectionId})를 복구하시겠습니까?`;
    if (!window.confirm(confirmMsg)) return;

    setIsExecuting(true);
    setExecutionError(null);

    try {
      const res = await executeInspectionAnswerRecovery({
        db,
        inspectionId: singleDiagnosisResult.inspectionId,
        candidate: selectedCandidate,
        currentUser
      });

      if (res.success) {
        setExecutionLog(res.message);
        if (onRecoverySuccess) onRecoverySuccess();
      } else {
        setExecutionError(res.message);
      }
    } catch (err: any) {
      setExecutionError(`복구 중 예외 발생: ${err.message || err}`);
    } finally {
      setIsExecuting(false);
    }
  };

  // 단일 모드 diff 리스트
  const singleDiffList = useMemo(() => {
    if (!singleDiagnosisResult || !selectedCandidate) return [];
    const firestoreCand = singleDiagnosisResult.candidates.find(c => c.sourceName.includes('Firestore'));
    const currentItems = firestoreCand?.canonicalItems || [];

    return selectedCandidate.canonicalItems.map((candItem, idx) => {
      const currentMatching = currentItems.find(ci => ci.id === candItem.id) || currentItems[idx];
      const currentAns = currentMatching?.selectedAnswer || null;
      const candAns = candItem.selectedAnswer || null;
      const isChanged = currentAns !== candAns;

      return {
        no: candItem.no || idx + 1,
        id: candItem.id,
        title: candItem.question || candItem.item || '문항',
        currentAns: currentAns || '없음(0점)',
        candAns: candAns || '없음',
        isChanged
      };
    });
  }, [singleDiagnosisResult, selectedCandidate]);

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white border border-slate-200 rounded-3xl shadow-2xl w-full max-w-6xl max-h-[92vh] flex flex-col overflow-hidden">
        
        {/* 모달 헤더 */}
        <div className="p-6 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-slate-50/50 shrink-0">
          <div className="flex items-center gap-3">
            <div className="p-3 bg-emerald-50 text-emerald-600 rounded-2xl border border-emerald-100">
              <RotateCcw className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-900 font-sans flex items-center gap-2">
                완료 점검기록 답변·점수 긴급 진단 및 복구 콘솔
                <span className="text-xs font-mono font-bold px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200">
                  100% READ-ONLY DIAGNOSIS
                </span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 font-sans">
                유실된 완료기록의 우수/보통/미흡 원본 데이터를 다중 소스에서 진단 추적하고 무손실 검증 후 일괄 복원합니다.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 self-end sm:self-auto">
            {/* 탭 스위처 */}
            <div className="flex items-center p-1 bg-slate-200/80 rounded-xl">
              <button
                type="button"
                onClick={() => setActiveTab('bulk')}
                className={`py-1.5 px-3 rounded-lg text-xs font-bold transition-all ${
                  activeTab === 'bulk'
                    ? 'bg-white text-emerald-800 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                전체 기록 일괄 진단
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('single')}
                className={`py-1.5 px-3 rounded-lg text-xs font-bold transition-all ${
                  activeTab === 'single'
                    ? 'bg-white text-emerald-800 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                개별 기록 진단
              </button>
            </div>

            <button
              onClick={onClose}
              className="p-2 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* 모달 바디 */}
        <div className="p-6 overflow-y-auto space-y-6 text-slate-700 text-sm">

          {/* TAB 1: 전체 기록 일괄 진단 모드 */}
          {activeTab === 'bulk' && (
            <div className="space-y-6">
              
              {/* 상단 진단 컨트롤 바 */}
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-5 flex flex-col sm:flex-row items-center justify-between gap-4">
                <div>
                  <h3 className="font-bold text-slate-900 text-xs font-sans uppercase tracking-wider flex items-center gap-1.5">
                    <Layers className="w-4 h-4 text-emerald-600" />
                    전체 완료 점검기록 READ-ONLY 전수 조사
                  </h3>
                  <p className="text-xs text-slate-500 mt-1">
                    Firestore의 모든 완료 점검문서를 조회하여 0점 유실 여부와 5개 데이터 소스 원본을 전수 검사합니다.
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {bulkReport && (
                    <>
                      <button
                        onClick={() => handleDownloadBulkReport('json')}
                        className="py-2 px-3 bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-bold rounded-xl transition-all flex items-center gap-1 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5 text-indigo-600" />
                        <span>JSON 다운로드</span>
                      </button>
                      <button
                        onClick={() => handleDownloadBulkReport('csv')}
                        className="py-2 px-3 bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-bold rounded-xl transition-all flex items-center gap-1 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5 text-emerald-600" />
                        <span>CSV 다운로드</span>
                      </button>
                    </>
                  )}

                  <button
                    onClick={handleRunBulkDiagnosis}
                    disabled={isDiagnosingBulk}
                    className="py-2.5 px-5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-md transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
                  >
                    {isDiagnosingBulk ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                    <span>전체 완료기록 READ-ONLY 진단 실행</span>
                  </button>
                </div>
              </div>

              {/* 진단 결과 집계 메트릭 카운터 */}
              {bulkReport && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
                    <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-center">
                      <span className="text-[10px] text-slate-400 font-bold block">전체 완료 기록</span>
                      <span className="text-base font-extrabold text-slate-800 font-mono">{bulkReport.totalCompletedCount}건</span>
                    </div>

                    <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-center">
                      <span className="text-[10px] text-rose-600 font-bold block">0점/유실 의심</span>
                      <span className="text-base font-extrabold text-rose-800 font-mono">{bulkReport.suspectedZeroCount}건</span>
                    </div>

                    <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-center">
                      <span className="text-[10px] text-emerald-700 font-bold block">A. 완전 복구 가능</span>
                      <span className="text-base font-extrabold text-emerald-800 font-mono">{bulkReport.fullRecoverableCount}건</span>
                    </div>

                    <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-center">
                      <span className="text-[10px] text-amber-700 font-bold block">B. 부분 복구 가능</span>
                      <span className="text-base font-extrabold text-amber-800 font-mono">{bulkReport.partialRecoverableCount}건</span>
                    </div>

                    <div className="p-3 bg-orange-50 border border-orange-200 rounded-xl text-center">
                      <span className="text-[10px] text-orange-700 font-bold block">C. 후보 간 충돌</span>
                      <span className="text-base font-extrabold text-orange-800 font-mono">{bulkReport.conflictCount}건</span>
                    </div>

                    <div className="p-3 bg-slate-100 border border-slate-200 rounded-xl text-center">
                      <span className="text-[10px] text-slate-500 font-bold block">D. 원본 없음</span>
                      <span className="text-base font-extrabold text-slate-700 font-mono">{bulkReport.noSourceCount}건</span>
                    </div>

                    <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl text-center">
                      <span className="text-[10px] text-blue-700 font-bold block">IndexedDB 원본</span>
                      <span className="text-base font-extrabold text-blue-800 font-mono">{bulkReport.indexedDbAnsweredCount}건</span>
                    </div>
                  </div>

                  {/* 사업장별 진단 결과 목록 표 */}
                  <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm">
                    <div className="p-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={toggleSelectAllFullRecoverable}
                          className="text-emerald-700 hover:text-emerald-900 font-bold text-xs flex items-center gap-1 cursor-pointer"
                        >
                          <CheckSquare className="w-4 h-4 text-emerald-600" />
                          <span>'완전 복구 가능' ({bulkReport.fullRecoverableCount}건) 일괄 선택</span>
                        </button>
                      </div>

                      <span className="text-xs text-slate-500 font-sans">
                        선택된 기록: <strong className="text-emerald-700 font-mono">{selectedInspectionIds.size}</strong>건
                      </span>
                    </div>

                    <div className="max-h-96 overflow-y-auto">
                      <table className="w-full text-left text-xs font-sans">
                        <thead className="bg-slate-100/80 text-slate-600 uppercase text-[10px] font-mono sticky top-0 border-b border-slate-200">
                          <tr>
                            <th className="p-3 w-10 text-center">선택</th>
                            <th className="p-3">사업장</th>
                            <th className="p-3 w-24">점검일</th>
                            <th className="p-3 w-20 text-center">현재 점수</th>
                            <th className="p-3 w-20 text-center">현재 답변</th>
                            <th className="p-3 w-20 text-center">후보 점수</th>
                            <th className="p-3 w-20 text-center">후보 답변</th>
                            <th className="p-3">최적 복구 출처</th>
                            <th className="p-3 w-36">진단 상태</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {bulkReport.diagnostics.map((diag) => {
                            const isSelected = selectedInspectionIds.has(diag.inspectionId);
                            const curFirestoreCand = diag.candidates.find(c => c.sourceName.includes('Firestore'));
                            const curAnsCount = curFirestoreCand?.canonicalAnsweredCount || 0;
                            const candAnsCount = diag.recommendedCandidate?.canonicalAnsweredCount || 0;
                            const candScore = diag.recommendedCandidate?.recalculatedNormalizedScore || 0;
                            const isFullRecoverable = diag.diagnosisSummary === 'A. 완전 복구 가능';

                            return (
                              <tr key={diag.inspectionId} className={`hover:bg-slate-50 transition-colors ${isSelected ? 'bg-emerald-50/40' : ''}`}>
                                <td className="p-3 text-center">
                                  <input
                                    type="checkbox"
                                    checked={isSelected}
                                    disabled={!isFullRecoverable && diag.diagnosisSummary !== 'B. 부분 복구 가능'}
                                    onChange={() => toggleSelectInspection(diag.inspectionId)}
                                    className="w-4 h-4 text-emerald-600 rounded border-slate-300 focus:ring-emerald-500 cursor-pointer disabled:opacity-30"
                                  />
                                </td>
                                <td className="p-3 font-bold text-slate-800">{diag.workplaceName}</td>
                                <td className="p-3 font-mono text-slate-600">{diag.date}</td>
                                <td className="p-3 text-center font-bold font-mono text-rose-600">
                                  {diag.storedNormalizedScore ?? diag.storedFinalScore}점
                                </td>
                                <td className="p-3 text-center font-mono text-slate-500">
                                  {curAnsCount}건
                                </td>
                                <td className="p-3 text-center font-bold font-mono text-emerald-700">
                                  {diag.recommendedCandidate ? `${candScore}점` : '-'}
                                </td>
                                <td className="p-3 text-center font-mono text-emerald-700 font-bold">
                                  {diag.recommendedCandidate ? `${candAnsCount}건` : '-'}
                                </td>
                                <td className="p-3 text-xs text-slate-600 font-mono truncate max-w-xs">
                                  {diag.recommendedCandidate?.sourceName || '원본 없음'}
                                </td>
                                <td className="p-3">
                                  <span className={`inline-block text-[10px] font-bold px-2 py-0.5 rounded-full ${
                                    diag.diagnosisSummary.startsWith('A')
                                      ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                                      : diag.diagnosisSummary.startsWith('B')
                                      ? 'bg-amber-100 text-amber-800 border border-amber-300'
                                      : diag.diagnosisSummary.startsWith('C')
                                      ? 'bg-rose-100 text-rose-800 border border-rose-300'
                                      : 'bg-slate-100 text-slate-500'
                                  }`}>
                                    {diag.diagnosisSummary}
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: 개별 점검 진단 모드 */}
          {activeTab === 'single' && (
            <div className="space-y-6">
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-5 space-y-4">
                <div className="flex items-center justify-between border-b border-slate-200/60 pb-3">
                  <span className="font-extrabold text-slate-800 text-xs font-sans uppercase tracking-wider flex items-center gap-1.5">
                    <Search className="w-4 h-4 text-emerald-600" />
                    단일 복구 대상 점검기록 정밀 진단
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1">사업장 선택</label>
                    <select
                      value={selectedWorkplaceId}
                      onChange={(e) => setSelectedWorkplaceId(e.target.value)}
                      className="w-full text-xs p-2.5 bg-white border border-slate-200 rounded-xl font-sans focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    >
                      {WORKPLACES.map(wp => (
                        <option key={wp.id} value={wp.id}>{wp.name} ({wp.id})</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1">점검 일자</label>
                    <input
                      type="date"
                      value={searchDate}
                      onChange={(e) => setSearchDate(e.target.value)}
                      className="w-full text-xs p-2.5 bg-white border border-slate-200 rounded-xl font-sans focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1">점검 ID (Inspection ID)</label>
                    <input
                      type="text"
                      placeholder="예: insp_1723500000000"
                      value={searchInspectionId}
                      onChange={(e) => setSearchInspectionId(e.target.value)}
                      className="w-full text-xs p-2.5 bg-white border border-slate-200 rounded-xl font-mono focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="pt-2 flex flex-col sm:flex-row items-center justify-between gap-3 border-t border-slate-200/60">
                  <div className="flex items-center gap-2 text-xs text-slate-500">
                    <Upload className="w-4 h-4 text-indigo-500" />
                    <span>백업 JSON 파일 로드</span>
                    {backupJsonFileName && (
                      <span className="font-mono text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                        {backupJsonFileName}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 w-full sm:w-auto">
                    <label className="py-2 px-3 bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-bold rounded-xl cursor-pointer flex items-center gap-1">
                      <FileText className="w-3.5 h-3.5" />
                      JSON 선택
                      <input type="file" accept=".json" onChange={handleJsonFileUpload} className="hidden" />
                    </label>

                    <button
                      onClick={handleRunSingleDiagnosis}
                      disabled={isDiagnosingSingle}
                      className="py-2.5 px-5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-md transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
                    >
                      {isDiagnosingSingle ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                      <span>단일 기록 READ-ONLY 진단 실행</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* 단일 점검 결과 표시 */}
              {singleDiagnosisResult && (
                <div className="space-y-4">
                  <div className="p-4 rounded-2xl border bg-emerald-50 border-emerald-200 text-emerald-900 flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <CheckCircle2 className="w-6 h-6 text-emerald-600 shrink-0" />
                      <div>
                        <h3 className="font-extrabold text-sm font-sans">
                          진단 결과: {singleDiagnosisResult.diagnosisSummary}
                        </h3>
                        <p className="text-xs opacity-90 font-sans mt-0.5">
                          ID: <span className="font-mono">{singleDiagnosisResult.inspectionId}</span> | {singleDiagnosisResult.workplaceName} ({singleDiagnosisResult.date})
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {singleDiagnosisResult.candidates.map((cand, idx) => {
                      const isSelected = selectedCandidate?.sourceName === cand.sourceName;
                      return (
                        <div
                          key={idx}
                          onClick={() => cand.recoverable && setSelectedCandidate(cand)}
                          className={`p-4 rounded-2xl border transition-all cursor-pointer ${
                            isSelected
                              ? 'bg-emerald-50/60 border-emerald-500 ring-2 ring-emerald-500/20'
                              : cand.recoverable
                              ? 'bg-white border-slate-200 hover:border-emerald-300 hover:shadow-sm'
                              : 'bg-slate-50 border-slate-200 opacity-60 cursor-not-allowed'
                          }`}
                        >
                          <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                            <span className="font-bold text-xs text-slate-900 font-sans">
                              {cand.sourceName}
                            </span>
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                              답변: {cand.canonicalAnsweredCount}/{cand.totalItems}건 ({cand.recalculatedNormalizedScore}점)
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 에러 및 실행 로그 */}
          {executionError && (
            <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-xs text-rose-800 flex items-start gap-2">
              <XCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <strong className="block font-bold">오류 발생:</strong>
                <span>{executionError}</span>
              </div>
            </div>
          )}

          {executionLog && (
            <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-2xl text-xs text-emerald-900 space-y-1">
              <div className="flex items-center gap-2 font-bold text-emerald-800">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                <span>처리 완료!</span>
              </div>
              <p className="text-[11px] font-mono text-emerald-800 pl-6">{executionLog}</p>
            </div>
          )}
        </div>

        {/* 모달 푸터 */}
        <div className="p-6 border-t border-slate-100 bg-slate-50/50 flex items-center justify-between shrink-0">
          <button
            onClick={onClose}
            className="py-2.5 px-4 bg-white border border-slate-200 text-slate-700 text-xs font-bold rounded-xl hover:bg-slate-50 transition-colors cursor-pointer"
          >
            닫기
          </button>

          {activeTab === 'bulk' && bulkReport && (
            <button
              onClick={handleConfirmBulkRecovery}
              disabled={isExecuting || selectedInspectionIds.size === 0}
              className="py-2.5 px-6 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-lg shadow-emerald-600/20 transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {isExecuting ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
              <span>선택한 기록 ({selectedInspectionIds.size}건) 안전 일괄 복구 실행</span>
            </button>
          )}

          {activeTab === 'single' && singleDiagnosisResult && selectedCandidate && (
            <button
              onClick={handleConfirmSingleRecovery}
              disabled={isExecuting || !selectedCandidate.recoverable}
              className="py-2.5 px-6 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-lg shadow-emerald-600/20 transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {isExecuting ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
              <span>단일 점검 복구 실행</span>
            </button>
          )}
        </div>

      </div>
    </div>
  );
}

