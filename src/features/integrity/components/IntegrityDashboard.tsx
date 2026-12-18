/**
 * @file IntegrityDashboard.tsx
 * @description 관리자 전용 "데이터 정합성 진단·복구 센터" 메인 대시보드 화면
 */

import React, { useState, useEffect } from 'react';
import {
  Stethoscope,
  ShieldCheck,
  Search,
  Filter,
  History,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  AlertCircle,
  Database,
  Lock,
  Layers,
  Wrench,
  Download,
  FileSpreadsheet,
} from 'lucide-react';
import { DiagnosticFilterState, IntegrityIssue, IntegrityDiagnosticRun } from '../types';
import { runIntegrityDiagnostics, getPreviousDiagnosticRuns } from '../services/integrityDiagnosticService';
import { executeBulkIssueRepair, executeSingleIssueRepair } from '../services/integrityRepairService';
import { IntegrityIssueList } from './IntegrityIssueList';
import { RepairPreviewModal } from './RepairPreviewModal';
import { IntegrityIssueDetailModal } from './IntegrityIssueDetailModal';
import { RepairHistoryModal } from './RepairHistoryModal';
import { CurrentUser, InspectionRecord } from '../../../types';
import { getSavedActions } from '../../../utils/improvementSync';

interface IntegrityDashboardProps {
  currentUser: CurrentUser | null;
  inspections: InspectionRecord[];
  showToast?: (message: string, type: 'success' | 'error' | 'info' | 'warning') => void;
}

export function IntegrityDashboard({
  currentUser,
  inspections,
  showToast,
}: IntegrityDashboardProps) {
  // 관리자 권한 검증 (RBAC)
  const isAdmin =
    currentUser?.role === 'admin' ||
    currentUser?.isAdmin === true ||
    currentUser?.permissions?.includes('all') ||
    currentUser?.permissions?.includes('integrity_diagnosis');

  // 필터 상태
  const [filters, setFilters] = useState<DiagnosticFilterState>({
    year: new Date().getFullYear(),
    quarter: Math.ceil((new Date().getMonth() + 1) / 3) as 1 | 2 | 3 | 4 | 'all',
    region: 'all',
    workplaceId: 'all',
    issueType: 'all',
    severity: 'all',
    status: 'all',
  });

  const [isDiagnosing, setIsDiagnosing] = useState(false);
  const [currentRun, setCurrentRun] = useState<IntegrityDiagnosticRun | null>(null);
  const [issues, setIssues] = useState<IntegrityIssue[]>([]);

  // 모달 상태
  const [activePreviewIssue, setActivePreviewIssue] = useState<IntegrityIssue | null>(null);
  const [activeDetailIssue, setActiveDetailIssue] = useState<IntegrityIssue | null>(null);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [isProcessingBulk, setIsProcessingBulk] = useState(false);

  const handleRunDiagnostics = async () => {
    if (isDiagnosing) return;
    setIsDiagnosing(true);
    if (showToast) showToast('데이터 정합성 진단을 시작합니다... (Read-only)', 'info');

    try {
      const userParam = {
        uid: currentUser?.id || 'admin',
        name: currentUser?.displayName || currentUser?.name || '최고 관리자',
      };

      // 로컬 스토리지에 캐시된 사업장 및 개선조치 목록 전달하여 Firestore 중복 읽기 0회 달성
      let localWorkplaces: any[] = [];
      try {
        const storedWp = localStorage.getItem('safety_guardians_dynamic_workplaces');
        if (storedWp) localWorkplaces = JSON.parse(storedWp);
      } catch (e) {
        console.warn(e);
      }

      const localActions = getSavedActions('admin_all');

      const result = await runIntegrityDiagnostics(filters, userParam, {
        inspections,
        workplaces: localWorkplaces,
        improvementActions: localActions,
      });

      setCurrentRun(result.run);
      setIssues(result.issues);

      if (showToast) {
        showToast(
          `진단 완료! 총 ${result.run.scannedCounts.totalDocuments}개 문서를 진단하여 ${result.issues.length}건의 불일치를 발견했습니다.`,
          result.issues.length > 0 ? 'warning' : 'success'
        );
      }
    } catch (err) {
      console.error('[INTEGRITY_DIAGNOSTIC_FAILED]', err);
      if (showToast) showToast('진단 중 오류가 발생했습니다.', 'error');
    } finally {
      setIsDiagnosing(false);
    }
  };

  const handleConfirmRepair = async (issue: IntegrityIssue, note: string) => {
    const userParam = {
      uid: currentUser?.id || 'admin',
      name: currentUser?.displayName || currentUser?.name || '최고 관리자',
    };

    const res = await executeSingleIssueRepair(issue, userParam, note);

    if (res.success) {
      if (showToast) showToast(`복구 성공: ${res.message}`, 'success');
      // 이슈 상태 업데이트
      setIssues((prev) =>
        prev.map((i) =>
          i.id === issue.id
            ? { ...i, status: 'repaired', repairedAt: new Date().toISOString() }
            : i
        )
      );
    } else {
      if (showToast) showToast(`복구 실패: ${res.message}`, 'error');
    }
  };

  const handleBulkRepairSelected = async (selectedIssues: IntegrityIssue[]) => {
    setIsProcessingBulk(true);
    if (showToast) showToast(`선택한 ${selectedIssues.length}건의 일괄 승인 복구를 시작합니다...`, 'info');

    try {
      const userParam = {
        uid: currentUser?.id || 'admin',
        name: currentUser?.displayName || currentUser?.name || '최고 관리자',
      };

      const result = await executeBulkIssueRepair(selectedIssues, userParam);

      if (showToast) {
        showToast(
          `일괄 복구 완료: ${result.successCount}건 성공, ${result.failureCount}건 실패.`,
          result.failureCount > 0 ? 'warning' : 'success'
        );
      }

      // 화면 내 이슈 상태 업데이트
      const successIds = new Set(
        result.results.filter((r) => r.success).map((r) => r.issueId)
      );

      setIssues((prev) =>
        prev.map((i) =>
          successIds.has(i.id)
            ? { ...i, status: 'repaired', repairedAt: new Date().toISOString() }
            : i
        )
      );
    } catch (err) {
      console.error('[BULK_REPAIR_FAILED]', err);
      if (showToast) showToast('일괄 복구 처리 중 오류가 발생했습니다.', 'error');
    } finally {
      setIsProcessingBulk(false);
    }
  };

  if (!isAdmin) {
    return (
      <div className="p-8 text-center bg-white rounded-3xl border border-slate-200 shadow-sm max-w-lg mx-auto my-12 space-y-4">
        <Lock className="w-12 h-12 text-rose-500 mx-auto" />
        <h3 className="text-base font-black text-slate-800">접근 권한 제한</h3>
        <p className="text-xs text-slate-500 leading-relaxed">
          데이터 정합성 진단·복구 센터는 최고 관리자(Super Admin) 권한 전용입니다.<br />
          권한이 필요한 경우 본사 시스템 관리자에게 문의하세요.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6 text-left">
      
      {/* 헤더 타이틀 및 종합 컨트롤 */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-slate-900 text-white p-6 rounded-3xl shadow-xl">
        <div className="flex items-center gap-3.5">
          <div className="p-3 bg-indigo-600/30 rounded-2xl border border-indigo-500/30">
            <Stethoscope className="w-7 h-7 text-indigo-400" />
          </div>
          <div>
            <h2 className="text-lg font-black tracking-tight flex items-center gap-2">
              <span>데이터 정합성 진단·복구 센터</span>
              <span className="text-[10px] bg-emerald-500/20 text-emerald-300 font-bold px-2.5 py-0.5 rounded-full border border-emerald-500/30">
                Safe Transaction & Read-only Invariant
              </span>
            </h2>
            <p className="text-xs text-slate-400 mt-1 font-medium">
              점검일정, 대시보드 통계, 등급 산정, 백업 서명, Google Drive 사진 및 중복기록 불일치를 진단하고 스냅샷 기반으로 안전하게 복구합니다.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={handleRunDiagnostics}
            disabled={isDiagnosing}
            className="flex items-center gap-2 px-5 py-2.5 bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700 text-white text-xs font-black rounded-xl shadow-lg transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${isDiagnosing ? 'animate-spin' : ''}`} />
            <span>{isDiagnosing ? '진단 실행 중...' : '전체 진단 실행'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowHistoryModal(true)}
            className="flex items-center gap-2 px-4 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold rounded-xl border border-slate-700 transition cursor-pointer"
          >
            <History className="w-4 h-4 text-indigo-400" />
            <span>복구 이력 대장</span>
          </button>
        </div>
      </div>

      {/* 필터 툴바 */}
      <div className="bg-white p-5 rounded-3xl border border-slate-200 shadow-sm space-y-3">
        <div className="flex items-center gap-2 text-xs font-black text-slate-800">
          <Filter className="w-4 h-4 text-indigo-600" />
          <span>진단 및 필터 범위 설정</span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
          {/* 연도 */}
          <div>
            <label className="block text-[10px] font-bold text-slate-400 mb-1">연도</label>
            <select
              value={filters.year}
              onChange={(e) => setFilters({ ...filters, year: Number(e.target.value) })}
              className="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-700"
            >
              {[2024, 2025, 2026, 2027].map((y) => (
                <option key={y} value={y}>{y}년</option>
              ))}
            </select>
          </div>

          {/* 분기 */}
          <div>
            <label className="block text-[10px] font-bold text-slate-400 mb-1">분기</label>
            <select
              value={filters.quarter}
              onChange={(e) => setFilters({ ...filters, quarter: e.target.value === 'all' ? 'all' : Number(e.target.value) as any })}
              className="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-700"
            >
              <option value="all">전체 분기</option>
              <option value={1}>1분기</option>
              <option value={2}>2분기</option>
              <option value={3}>3분기</option>
              <option value={4}>4분기</option>
            </select>
          </div>

          {/* 진단 유형 */}
          <div className="col-span-2">
            <label className="block text-[10px] font-bold text-slate-400 mb-1">진단 유형</label>
            <select
              value={filters.issueType}
              onChange={(e) => setFilters({ ...filters, issueType: e.target.value })}
              className="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-700"
            >
              <option value="all">전체 진단 유형 (10가지)</option>
              <option value="INSPECTION_PLAN_MISMATCH">① 점검완료 ↔ 점검일정 불일치</option>
              <option value="DASHBOARD_STAT_MISMATCH">② 대시보드 통계 집계 불일치</option>
              <option value="SCORE_GRADE_MISMATCH">③ 점수·등급 산정 불일치</option>
              <option value="IMPROVEMENT_LINK_MISSING">④ 개선요청서 원본 연결 누락</option>
              <option value="NOTICE_DUPLICATE">⑤ 공지사항 수정 중복 복제</option>
              <option value="SIGNATURE_MISSING">⑥ 디지털 서명 백지화/누락</option>
              <option value="DRIVE_PHOTO_MISMATCH">⑦ Drive 사진 메타데이터 불일치</option>
              <option value="EXCLUSION_STAT_ERROR">⑧ 점검 제외 사업장 분모 포함</option>
              <option value="ORPHAN_RECORD">⑨ 사업장 ID 연결 누락(고아)</option>
              <option value="DUPLICATE_INSPECTION">⑩ 중복 점검기록 생성</option>
            </select>
          </div>

          {/* 심각도 */}
          <div>
            <label className="block text-[10px] font-bold text-slate-400 mb-1">심각도</label>
            <select
              value={filters.severity}
              onChange={(e) => setFilters({ ...filters, severity: e.target.value })}
              className="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-700"
            >
              <option value="all">전체 심각도</option>
              <option value="critical">Critical (심각)</option>
              <option value="error">Error (오류)</option>
              <option value="warning">Warning (경고)</option>
              <option value="info">Info (안내)</option>
            </select>
          </div>

          {/* 상태 */}
          <div>
            <label className="block text-[10px] font-bold text-slate-400 mb-1">복구 상태</label>
            <select
              value={filters.status}
              onChange={(e) => setFilters({ ...filters, status: e.target.value })}
              className="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-700"
            >
              <option value="all">전체 상태</option>
              <option value="open">미복구 (Open)</option>
              <option value="repaired">복구 완료 (Repaired)</option>
            </select>
          </div>
        </div>
      </div>

      {/* KPI 카운터 요약 카드 */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="bg-white p-4 rounded-3xl border border-slate-200 shadow-3xs">
          <span className="text-[10px] font-bold text-slate-400 uppercase block">스캔한 전체 문서</span>
          <strong className="text-xl font-black text-slate-800 mt-0.5 block">
            {currentRun?.scannedCounts.totalDocuments || 0}개
          </strong>
        </div>

        <div className="bg-white p-4 rounded-3xl border border-slate-200 shadow-3xs">
          <span className="text-[10px] font-bold text-slate-400 uppercase block">발견된 불일치</span>
          <strong className="text-xl font-black text-rose-600 mt-0.5 block">
            {issues.length}건
          </strong>
        </div>

        <div className="bg-white p-4 rounded-3xl border border-slate-200 shadow-3xs">
          <span className="text-[10px] font-bold text-slate-400 uppercase block">자동 복구 가능</span>
          <strong className="text-xl font-black text-indigo-600 mt-0.5 block">
            {issues.filter((i) => i.repairability === 'automatic' && i.status !== 'repaired').length}건
          </strong>
        </div>

        <div className="bg-white p-4 rounded-3xl border border-slate-200 shadow-3xs">
          <span className="text-[10px] font-bold text-slate-400 uppercase block">수동 검토 필요</span>
          <strong className="text-xl font-black text-amber-600 mt-0.5 block">
            {issues.filter((i) => i.repairability === 'reviewRequired' || i.repairability === 'manualOnly').length}건
          </strong>
        </div>

        <div className="bg-white p-4 rounded-3xl border border-slate-200 shadow-3xs">
          <span className="text-[10px] font-bold text-slate-400 uppercase block">복구 완료</span>
          <strong className="text-xl font-black text-emerald-600 mt-0.5 block">
            {issues.filter((i) => i.status === 'repaired').length}건
          </strong>
        </div>

        <div className="bg-white p-4 rounded-3xl border border-slate-200 shadow-3xs">
          <span className="text-[10px] font-bold text-slate-400 uppercase block">정상 불일치율</span>
          <strong className="text-xl font-black text-slate-700 mt-0.5 block">
            {currentRun?.scannedCounts.totalDocuments
              ? (
                  ((currentRun.scannedCounts.totalDocuments - issues.length) /
                    currentRun.scannedCounts.totalDocuments) *
                  100
                ).toFixed(1)
              : '100'}
            %
          </strong>
        </div>
      </div>

      {/* 메인 이슈 테이블 목록 */}
      <IntegrityIssueList
        issues={issues}
        onOpenDetailModal={(i) => setActiveDetailIssue(i)}
        onOpenRepairModal={(i) => setActivePreviewIssue(i)}
        onBulkRepairSelected={handleBulkRepairSelected}
        isProcessingBulk={isProcessingBulk}
      />

      {/* 복구 승인 미리보기 모달 */}
      {activePreviewIssue && (
        <RepairPreviewModal
          issue={activePreviewIssue}
          onConfirmRepair={handleConfirmRepair}
          onClose={() => setActivePreviewIssue(null)}
        />
      )}

      {/* 진단 이슈 상세 정보 모달 */}
      {activeDetailIssue && (
        <IntegrityIssueDetailModal
          issue={activeDetailIssue}
          onOpenRepairModal={(i) => {
            setActiveDetailIssue(null);
            setActivePreviewIssue(i);
          }}
          onClose={() => setActiveDetailIssue(null)}
        />
      )}

      {/* 복구 이력 대장 모달 */}
      {showHistoryModal && (
        <RepairHistoryModal onClose={() => setShowHistoryModal(false)} />
      )}

    </div>
  );
}
