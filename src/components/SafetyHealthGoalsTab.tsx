import React, { useState, useEffect, useMemo } from 'react';
import { SafetyHealthGoalPlan, Workplace, CurrentUser } from '../types';
import { WORKPLACES, getWorkplacesForYear, isHeadOfficeWorkplace } from '../data/workplaces';
import { db } from '../utils/firebase';
import { 
  getSafetyGoalPlan, 
  saveSafetyGoalPlan, 
  getSafetyGoalPlansByYear, 
  runDataMigration, 
  copyPreviousYearGoals 
} from '../utils/safetyGoalService';
import { getCurrentYear, getSelectableYears } from '../utils/yearUtils';
import SafetyGoalDashboard from './safetyGoals/SafetyGoalDashboard';
import SafetyGoalForm from './safetyGoals/SafetyGoalForm';
import SafetyGoalPrintView from './safetyGoals/SafetyGoalPrintView';
import { exportSafetyGoalsToExcel } from '../utils/safetyGoalExcelExport';
import { 
  Database, RefreshCw, FileText, Check, AlertCircle, 
  ArrowLeft, Calendar, ShieldCheck, ClipboardList, Send, Lock, Unlock, Copy,
  FileSpreadsheet
} from 'lucide-react';

interface SafetyHealthGoalsTabProps {
  selectedWpId: string;
  currentWorkplace: Workplace;
  currentUser: CurrentUser | null;
}

export default function SafetyHealthGoalsTab({ selectedWpId, currentWorkplace, currentUser }: SafetyHealthGoalsTabProps) {
  const [currentYear, setCurrentYear] = useState<number>(getCurrentYear());
  // 운영종료 사업장은 종료연도까지 과거자료에 포함하고 다음 연도부터 목록에서 제외
  const workplacesForCurrentYear = getWorkplacesForYear(currentYear);
  const [loading, setLoading] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  
  // 데이터 상태
  const [activePlan, setActivePlan] = useState<SafetyHealthGoalPlan | null>(null);
  const [allPlans, setAllPlans] = useState<SafetyHealthGoalPlan[]>([]);

  // 동적 연도 생성 목록
  const selectableYears = useMemo(() => {
    const existing = allPlans.map(p => p.year);
    return getSelectableYears(existing);
  }, [allPlans]);
  
  // UI 상태
  const [viewMode, setViewMode] = useState<'dashboard' | 'form'>('form');
  const [selectedSiteId, setSelectedSiteId] = useState<string>(selectedWpId);
  const [isPrintViewOpen, setIsPrintViewOpen] = useState<boolean>(false);
  
  // 마이그레이션 모달
  const [isMigrationOpen, setIsMigrationOpen] = useState<boolean>(false);
  const [forceReplaceSeed, setForceReplaceSeed] = useState<boolean>(false);
  const [migrationResult, setMigrationResult] = useState<string | null>(null);
  const [isExportingExcel, setIsExportingExcel] = useState<boolean>(false);

  // 권한 분기
  const isAdmin = useMemo(() => {
    return currentUser?.isActive !== false && (currentUser?.role === 'admin' || currentUser?.role === 'super_admin' || currentUser?.isAdmin === true) && !['viewer', 'inspector', 'executive_viewer'].includes(currentUser?.role || '');
  }, [currentUser]);

  const isViewer = useMemo(() => {
    return currentUser?.role === 'viewer' || currentUser?.role === 'inspector';
  }, [currentUser]);

  // 소속 사업장 정보 자동 조회
  const matchedUserWp = useMemo(() => {
    if (currentUser?.role === 'site' && currentUser?.siteName) {
      return WORKPLACES.find(w => w.name === currentUser.siteName);
    }
    return null;
  }, [currentUser]);

  // 1. 초기 뷰모드 결정 및 사업장 싱크
  useEffect(() => {
    if (isAdmin) {
      setViewMode('dashboard');
    } else {
      setViewMode('form');
    }
  }, [isAdmin]);

  useEffect(() => {
    if (matchedUserWp) {
      setSelectedSiteId(matchedUserWp.id);
    } else {
      setSelectedSiteId(selectedWpId);
    }
  }, [matchedUserWp, selectedWpId]);

  // 2. 단일 사업장 플랜 데이터 로드
  const loadSinglePlan = async (siteId: string, year: number) => {
    setLoading(true);
    setError(null);
    try {
      const plan = await getSafetyGoalPlan(db, siteId, year);
      setActivePlan(plan);
    } catch (err: any) {
      setError(err.message || '데이터 로드에 실패했습니다.');
    } finally {
      setLoading(false);
    }
  };

  // 3. 어드민 전체 목록 데이터 로드
  const loadAllPlans = async (year: number) => {
    setLoading(true);
    setError(null);
    try {
      const plans = await getSafetyGoalPlansByYear(db, year);
      setAllPlans(plans);
    } catch (err: any) {
      setError(err.message || '전체 현황 로드에 실패했습니다.');
    } finally {
      setLoading(false);
    }
  };

  // 4. 통합 리로드 핸들러
  const handleReload = async () => {
    if (isAdmin && viewMode === 'dashboard') {
      await loadAllPlans(currentYear);
    } else {
      await loadSinglePlan(selectedSiteId, currentYear);
    }
  };

  // 연도 또는 사이트 변경 시 감지 데이터 로드
  useEffect(() => {
    if (isAdmin && viewMode === 'dashboard') {
      loadAllPlans(currentYear);
    } else {
      loadSinglePlan(selectedSiteId, currentYear);
    }
  }, [selectedSiteId, currentYear, viewMode, isAdmin]);

  // 상세 목표 대장에서 전체 사업장 목록으로 복귀
  // 기존 allPlans 메모리 데이터를 재사용하여 불필요한 Firestore 재조회는 발생시키지 않습니다.
  const handleBackToGoalList = () => {
    setViewMode('dashboard');
    setActivePlan(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // 5. 정식 플랜 신규 등록
  const handleCreateEmptyPlan = async () => {
    if (!currentUser) return;
    const targetWp = workplacesForCurrentYear.find(w => w.id === selectedSiteId);
    if (!targetWp) return;

    setSaving(true);
    try {
      const initialPlan: SafetyHealthGoalPlan = {
        id: `${selectedSiteId}_${currentYear}`,
        siteId: selectedSiteId,
        siteName: targetWp.name,
        year: currentYear,
        workflowStatus: 'draft',
        goals: [],
        overallAchievementRate: 0,
        totalGoalCount: 0,
        approvedAt: null,
        approvedByUid: null,
        submittedAt: null,
        submittedByUid: null,
        returnedAt: null,
        returnReason: null,
        closedAt: null,
        closedByUid: null,
        createdAt: new Date().toISOString(),
        createdByUid: currentUser.id,
        createdByName: currentUser.name || currentUser.displayName || '소속 관리자',
        updatedAt: new Date().toISOString(),
        updatedByUid: currentUser.id,
        updatedByName: currentUser.name || currentUser.displayName || '소속 관리자',
        version: 1
      };

      const saved = await saveSafetyGoalPlan(db, initialPlan, currentUser.id, currentUser.name || currentUser.displayName || '소속 관리자', 'create');
      setActivePlan(saved);
      alert(`${currentYear}년도 안전보건목표 신규 작성이 활성화되었습니다.`);
    } catch (err: any) {
      alert(`초기화 생성 실패: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  // 6. 저장 핸들러 (임시저장 및 상시실적 업데이트)
  const handleSaveDraft = async (updatedPlan: SafetyHealthGoalPlan, action: 'create' | 'update' | 'submit' | 'approve' | 'return' | 'close' | 'reopen' | 'revise' = 'update', reason: string = '') => {
    if (!currentUser) return;
    setSaving(true);
    try {
      const saved = await saveSafetyGoalPlan(
        db, 
        updatedPlan, 
        currentUser.id, 
        currentUser.name || currentUser.displayName || '관리자', 
        action,
        reason,
        action === 'approve' && isAdmin && isHeadOfficeWorkplace(workplacesForCurrentYear.find(w => w.id === updatedPlan.siteId))
      );
      setActivePlan(saved);
      
      if (action === 'update' || action === 'create') {
        alert('안전보건목표 및 진행실적이 성공적으로 임시저장되었습니다.');
      }
      
      // 대시보드 데이터 갱신
      if (isAdmin) {
        loadAllPlans(currentYear);
      }
      return true;
    } catch (err: any) {
      alert(`저장 중 오류 발생: ${err.message}`);
      return false;
    } finally {
      setSaving(false);
    }
  };

  // 7. 결재 제출 (Site -> Admin)
  const handleSubmitApproval = async () => {
    if (!activePlan) return;
    const hasGoals = activePlan.goals && activePlan.goals.length > 0;
    if (!hasGoals) {
      alert('최소 1개 이상의 안전보건목표를 등록해야 제출할 수 있습니다.');
      return;
    }

    const weightSum = activePlan.goals.reduce((sum, g) => sum + (g.weight || 0), 0);
    if (weightSum !== 100) {
      alert(`전체 목표의 가중치 합이 100%여야 제출 가능합니다. (현재 가중치 합: ${weightSum}%)`);
      return;
    }

    const hasEmptyText = activePlan.goals.some(g => !g.goalText?.trim());
    if (hasEmptyText) {
      alert('안전보건목표명에 공란이 존재합니다. 확인 후 제출해 주세요.');
      return;
    }

    if (!confirm(`${currentYear}년도 안전보건목표를 본사 안전환경팀에 결재 제출하시겠습니까?\n제출 후에는 본사 반려 또는 마감 시까지 목표 수정이 잠금 처리됩니다.`)) return;

    if (await handleSaveDraft(activePlan, 'submit')) alert('목표 결재가 정상적으로 제출되었습니다. 본사의 검토 승인을 기다려 주십시오.');
  };

  // Direct approval is reserved for the head office's own plan.
  const canDirectApprove = Boolean(isAdmin && activePlan &&
    (activePlan.workflowStatus === 'draft' || activePlan.workflowStatus === 'returned') &&
    isHeadOfficeWorkplace(workplacesForCurrentYear.find(w => w.id === activePlan.siteId)) &&
    activePlan.siteId === selectedSiteId);

  // 8. 본사 승인 (Admin -> Site)
  const handleApproveGoals = async () => {
    if (!isAdmin || !activePlan || saving || activePlan.siteId !== selectedSiteId || activePlan.year !== currentYear) return;
    if (activePlan.workflowStatus !== 'submitted' && !canDirectApprove) return;
    if (canDirectApprove) {
      if (!activePlan.goals?.length || activePlan.goals.some(g => !g.goalText?.trim())) {
        alert('목표를 1개 이상 등록하고 목표명을 모두 입력해 주세요.');
        return;
      }
      const sum = activePlan.goals.reduce((n, g) => n + (g.weight || 0), 0);
      if (sum !== 100) { alert(`목표 가중치 합이 100%여야 합니다. (현재: ${sum}%)`); return; }
    }
    if (!confirm(`[${activePlan.siteName}]의 ${currentYear}년도 수립 목표를 최종 '승인' 처리하시겠습니까?`)) return;

    const ok = await handleSaveDraft(activePlan, 'approve', canDirectApprove ? '본사 자체 목표 최고관리자 직접 승인' : '');
    if (ok) alert('해당 사업장의 안전보건목표 승인이 완료되었습니다.');
  };

  // 9. 본사 반려 (Admin -> Site)
  const handleReturnGoals = async () => {
    if (!activePlan) return;
    const reason = prompt('반려 사유를 기재해 주세요 (사업장 담당자에게 전송됩니다):');
    if (reason === null) return; // 취소
    if (!reason.trim()) {
      alert('반려 사유는 필수 입력 사항입니다.');
      return;
    }

    if (await handleSaveDraft(activePlan, 'return', reason.trim())) alert('반려 처리가 정상 완료되었습니다. 사업장 보완 프로세스가 요청되었습니다.');
  };

  // Approved goals may be reopened explicitly, preserving the prior approval in audit history.
  const handleReviseApprovedGoals = async () => {
    if (!isAdmin || !activePlan || saving || loading ||
        activePlan.workflowStatus !== 'approved' ||
        activePlan.siteId !== selectedSiteId || activePlan.year !== currentYear) return;
    const reason = prompt('최종승인된 목표의 수정 사유를 입력해 주세요.\n기존 승인 이력은 보존되며 수정 후 재결재가 필요합니다.');
    if (reason === null) return;
    if (!reason.trim()) { alert('수정 사유는 필수입니다.'); return; }
    if (!confirm('승인된 목표의 수정 잠금을 해제하시겠습니까?\n저장되지 않은 실적 변경사항은 반영되지 않습니다. 먼저 실적을 저장한 후 진행해 주세요.')) return;
    if (await handleSaveDraft(activePlan, 'revise', reason.trim())) {
      alert('목표 수정이 활성화되었습니다. 수정 후 저장 및 재결재해 주세요.');
    }
  };

  // 10. 연도 최종 마감 (Admin)
  const handleCloseYear = async () => {
    if (!activePlan) return;
    if (!confirm(`[${activePlan.siteName}]의 ${currentYear}년도 실적 현황을 최종 '마감(CLOSED)' 처리하시겠습니까?\n마감 처리 이후에는 실적값 입력을 포함한 전 필드가 읽기 전용으로 완전 봉인됩니다.`)) return;

    if (await handleSaveDraft(activePlan, 'close')) alert('해당 사업장의 안전보건 실적 마감이 완료되었습니다.');
  };

  // 11. 연도 마감 해제 (Admin)
  const handleReopenYear = async () => {
    if (!activePlan) return;
    if (!confirm(`[${activePlan.siteName}]의 ${currentYear}년도 최종 마감을 해제(REOPEN)하시겠습니까?\n해제 시 사업장 실적 기재 및 본사 관리가 다시 가능해집니다.`)) return;

    if (await handleSaveDraft(activePlan, 'reopen')) alert('연도 마감이 안전하게 해제되었습니다.');
  };

  // 12. 2026 CSV Seeding 씨드 마이그레이션 실행
  const handleRunMigration = async () => {
    if (!currentUser) return;
    setSaving(true);
    setMigrationResult('씨딩 초기 동기화 진행 중...');
    try {
      const res = await runDataMigration(db, currentUser.id, currentUser.name || '본사 안전보건담당자', forceReplaceSeed);
      setMigrationResult(res.message);
      if (res.success) {
        await loadAllPlans(currentYear);
      }
    } catch (err: any) {
      setMigrationResult(`동기화 실패: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  // 13. 전년도 복사하여 신규 연도 생성
  const handleCopyPastYear = async () => {
    if (!currentUser) return;
    const sourceYear = currentYear - 1;
    const targetWp = workplacesForCurrentYear.find(w => w.id === selectedSiteId);
    if (!targetWp) return;

    if (!confirm(`${sourceYear}년도 안전보건목표 설정을 복사하여 새로운 ${currentYear}년도 계획(DRAFT)을 개설하시겠습니까?`)) return;

    setSaving(true);
    try {
      const copied = await copyPreviousYearGoals(
        db,
        selectedSiteId,
        targetWp.name,
        sourceYear,
        currentYear,
        currentUser.id,
        currentUser.name || '소속 관리자',
        true
      );
      setActivePlan(copied);
      alert(`${sourceYear}년도 목표로부터 ${currentYear}년도 안전보건목표 복사 생성이 완료되었습니다.`);
    } catch (err: any) {
      alert(`전년도 복사 생성 실패: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  // 14. 전체 사업장 안전보건목표 Excel 다운로드 (어드민 전용)
  const handleExportAllGoalsExcel = async () => {
    if (!isAdmin) {
      alert('전체 사업장 Excel 다운로드는 관리자 전용 기능입니다.');
      return;
    }

    if (isExportingExcel) return;

    setIsExportingExcel(true);
    try {
      // 1. 이미 메모리에 로드된 allPlans가 현재 연도와 일치하면 0-Read로 재사용
      let plansToExport = allPlans;
      if (!plansToExport || plansToExport.length === 0 || plansToExport[0]?.year !== currentYear) {
        plansToExport = await getSafetyGoalPlansByYear(db, currentYear);
        setAllPlans(plansToExport);
      }

      // 2. Excel 워크북 생성 및 브라우저 다운로드
      const result = exportSafetyGoalsToExcel({
        year: currentYear,
        plans: plansToExport,
        workplaces: workplacesForCurrentYear
      });

      alert(`${currentYear}년도 전체 사업장 안전보건목표 Excel 파일을 다운로드했습니다. (총 ${result.totalGoalsCount}개 목표 수록)`);
    } catch (err: any) {
      console.error('[handleExportAllGoalsExcel Error]', err);
      alert(`Excel 파일 생성에 실패했습니다: ${err.message || '알 수 없는 오류'}`);
    } finally {
      setIsExportingExcel(false);
    }
  };

  return (
    <div className="space-y-6">
      
      {/* 상단 컨트롤 툴바 */}
      <div className="bg-slate-50 border border-slate-200/80 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Calendar className="w-5 h-5 text-indigo-500" />
          <span className="text-xs font-black text-slate-800">회계 연도 선택:</span>
          <select
            value={currentYear}
            onChange={(e) => setCurrentYear(parseInt(e.target.value))}
            className="bg-white border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-bold focus:outline-hidden text-slate-800"
          >
            {selectableYears.map(y => (
              <option key={y} value={y}>{y}년도</option>
            ))}
          </select>
          <button
            onClick={handleReload}
            disabled={loading}
            className="p-1.5 hover:bg-slate-200 rounded-lg text-slate-400 hover:text-slate-700 transition cursor-pointer"
            title="새로고침"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* 어드민 특별 권한: 전체 사업장 안전보건목표 Excel 다운로드 */}
          {isAdmin && (
            <button
              type="button"
              onClick={handleExportAllGoalsExcel}
              disabled={isExportingExcel || loading}
              title={`${currentYear}년도 전 사업장 안전보건목표를 사업장별 Sheet로 다운로드합니다.`}
              className="px-3.5 py-1.5 bg-emerald-50 hover:bg-emerald-100 active:bg-emerald-200 text-emerald-700 text-xs font-black rounded-xl border border-emerald-200/80 transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shadow-3xs"
            >
              {isExportingExcel ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin text-emerald-600" />
                  <span>Excel 생성 중...</span>
                </>
              ) : (
                <>
                  <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                  <span>Excel 전체 다운로드</span>
                </>
              )}
            </button>
          )}

          {/* 어드민 특별 권한: 2026 CSV 씨딩 마이그레이션 버튼 */}
          {isAdmin && (
            <button
              onClick={() => {
                setMigrationResult(null);
                setIsMigrationOpen(true);
              }}
              className="px-3.5 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-black rounded-xl border border-indigo-100 transition flex items-center gap-1.5 cursor-pointer"
            >
              <Database className="w-4 h-4" />
              2026 CSV 초기자료 동기화
            </button>
          )}

          {/* 인쇄 버튼 */}
          {(viewMode === 'form' && activePlan) && (
            <button
              onClick={() => setIsPrintViewOpen(true)}
              className="px-3.5 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-black rounded-xl border border-emerald-100 transition flex items-center gap-1.5 cursor-pointer"
            >
              <FileText className="w-4 h-4" />
              보고서 인쇄 / PDF 출력
            </button>
          )}

          {/* 대시보드 - 상세 폼 간 전환 버튼 (어드민 전용) */}
          {isAdmin && viewMode === 'form' && (
            <button
              onClick={handleBackToGoalList}
              className="px-3.5 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-700 text-xs font-black rounded-xl transition flex items-center gap-1.5 cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              목록보기
            </button>
          )}
        </div>
      </div>

      {/* 에러 상태 안내 */}
      {error && (
        <div className="p-4 rounded-2xl bg-rose-50 border border-rose-100 text-rose-800 text-xs flex items-center gap-2 font-bold animate-pulse">
          <AlertCircle className="w-5 h-5 text-rose-600" />
          <span>오류 발생: {error}</span>
        </div>
      )}

      {/* 로딩 인디케이터 */}
      {loading ? (
        <div className="py-24 flex flex-col items-center justify-center space-y-3">
          <RefreshCw className="w-10 h-10 text-indigo-500 animate-spin" />
          <p className="text-xs text-slate-400 font-bold">원격 데이터베이스로부터 안전보건목표 관리 정보를 실시간 동기화하고 있습니다...</p>
        </div>
      ) : (
        <>
          {/* 어드민 뷰 (대시보드 리스트) */}
          {isAdmin && viewMode === 'dashboard' && (
            <SafetyGoalDashboard
              plans={allPlans}
              workplaces={workplacesForCurrentYear}
              year={currentYear}
              onSelectSite={(siteId) => {
                setSelectedSiteId(siteId);
                setViewMode('form');
              }}
            />
          )}

          {/* 일반 폼 편집 뷰 */}
          {viewMode === 'form' && (
            <div className="space-y-6">
              {/* 사업장 상태 및 결재 버튼들 */}
              {activePlan ? (
                <div className="bg-white border border-slate-200/80 rounded-3xl p-6 shadow-3xs flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="px-2.5 py-0.5 rounded-lg text-xs font-black bg-indigo-600 text-white font-mono">
                        {activePlan.siteId}
                      </span>
                      <h3 className="text-sm font-black text-slate-900">
                        {activePlan.siteName} - {activePlan.year}년도 안전보건목표 대장
                      </h3>
                    </div>
                    <p className="text-xs text-slate-400 font-semibold">
                      작성 단계: 
                      <strong className="text-indigo-600 ml-1">
                        {activePlan.workflowStatus === 'draft' ? '임시저장 (Draft)' :
                         activePlan.workflowStatus === 'submitted' ? '결재대기 (Submitted)' :
                         activePlan.workflowStatus === 'returned' ? `반려됨 (Returned) - 사유: ${activePlan.returnReason || ''}` :
                         activePlan.workflowStatus === 'approved' ? '최종승인 (Approved)' :
                         activePlan.workflowStatus === 'closed' ? '연도마감 (Closed)' : activePlan.workflowStatus}
                      </strong>
                    </p>
                  </div>

                  {/* 결재 단계 액션 버튼 그룹 */}
                  <div className="flex flex-wrap items-center gap-2">
                    {/* 관리자 상세조회: 사업장 목록으로 즉시 복귀 */}
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={handleBackToGoalList}
                        className="px-4 py-2 bg-white hover:bg-slate-50 text-slate-700 text-xs font-black rounded-xl border border-slate-200 transition flex items-center gap-1.5 cursor-pointer shadow-sm"
                        title="전체 사업장 안전보건목표 목록으로 돌아가기"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                        목록보기
                      </button>
                    )}

                    {/* 1) 사업장 전용 액션 */}
                    {!isAdmin && !isViewer && (
                      <>
                        {(activePlan.workflowStatus === 'draft' || activePlan.workflowStatus === 'returned') && (
                          <>
                            <button
                              onClick={() => handleSaveDraft(activePlan, 'update')}
                              disabled={saving}
                              className="px-4 py-2 bg-slate-800 hover:bg-slate-900 text-white text-xs font-black rounded-xl transition flex items-center gap-1.5 shadow-sm cursor-pointer"
                            >
                              임시저장
                            </button>
                            <button
                              onClick={handleSubmitApproval}
                              disabled={saving}
                              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black rounded-xl transition flex items-center gap-1.5 shadow-sm cursor-pointer"
                            >
                              <Send className="w-3.5 h-3.5" />
                              본사 결재 제출
                            </button>
                          </>
                        )}
                        {activePlan.workflowStatus === 'submitted' && (
                          <span className="text-xs font-bold text-amber-600 flex items-center gap-1 bg-amber-50 border border-amber-100 px-3 py-1.5 rounded-xl">
                            <RefreshCw className="w-3.5 h-3.5 animate-spin text-amber-500" />
                            본사 결재 승인 대기 중입니다. (목표 수정 잠금)
                          </span>
                        )}
                        {activePlan.workflowStatus === 'approved' && (
                          <>
                            <button
                              onClick={() => handleSaveDraft(activePlan, 'update')}
                              disabled={saving}
                              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black rounded-xl transition flex items-center gap-1.5 shadow-sm cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" />
                              실적 변경사항 저장
                            </button>
                            <span className="text-xs font-bold text-emerald-600 flex items-center gap-1 bg-emerald-50 border border-emerald-100 px-3 py-1.5 rounded-xl">
                              최종 목표 승인 완료 상태입니다. 월간 진행 실적을 누적 기재해 주십시오.
                            </span>
                          </>
                        )}
                        {activePlan.workflowStatus === 'closed' && (
                          <span className="text-xs font-bold text-rose-600 flex items-center gap-1 bg-rose-50 border border-rose-100 px-3 py-1.5 rounded-xl">
                            <Lock className="w-3.5 h-3.5" />
                            연도 회계 마감 상태입니다. (전체 읽기 전용)
                          </span>
                        )}
                      </>
                    )}

                    {/* 2) 어드민 전용 결재 제어 액션 */}
                    {isAdmin && (
                      <>
                        <button
                          onClick={() => handleSaveDraft(activePlan, 'update')}
                          disabled={saving}
                          className="px-4 py-2 bg-slate-800 hover:bg-slate-900 text-white text-xs font-black rounded-xl transition cursor-pointer"
                        >
                          강제 저장 (임시)
                        </button>

                        {(activePlan.workflowStatus === 'draft' || activePlan.workflowStatus === 'returned') && !canDirectApprove && (
                          <button type="button" onClick={handleSubmitApproval} disabled={saving || loading}
                            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black rounded-xl transition flex items-center gap-1 cursor-pointer">
                            <Send className="w-3.5 h-3.5" /> 결재 제출 (재결재)
                          </button>
                        )}

                        {canDirectApprove && (
                          <button type="button" onClick={handleApproveGoals} disabled={saving}
                            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black rounded-xl transition flex items-center gap-1 cursor-pointer">
                            <ShieldCheck className="w-3.5 h-3.5" /> 본사 목표 승인
                          </button>
                        )}

                        {activePlan.workflowStatus === 'submitted' && (
                          <>
                            <button
                              onClick={handleReturnGoals}
                              disabled={saving}
                              className="px-4 py-2 bg-rose-500 hover:bg-rose-600 text-white text-xs font-black rounded-xl transition cursor-pointer"
                            >
                              보완 반려
                            </button>
                            <button
                              onClick={handleApproveGoals}
                              disabled={saving}
                              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black rounded-xl transition flex items-center gap-1 cursor-pointer"
                            >
                              <ShieldCheck className="w-3.5 h-3.5" />
                              결재 승인 완료
                            </button>
                          </>
                        )}

                        {activePlan.workflowStatus === 'approved' && (
                          <>
                            <button
                              type="button"
                              onClick={handleReviseApprovedGoals}
                              disabled={saving || loading || activePlan.siteId !== selectedSiteId || activePlan.year !== currentYear}
                              className="px-4 py-2 bg-amber-500 hover:bg-amber-600 text-white text-xs font-black rounded-xl transition flex items-center gap-1 cursor-pointer disabled:opacity-50"
                            >
                              <Unlock className="w-3.5 h-3.5" />
                              승인 후 목표 수정
                            </button>
                            <button
                              onClick={handleCloseYear}
                              disabled={saving}
                              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black rounded-xl transition flex items-center gap-1 cursor-pointer"
                            >
                              <Lock className="w-3.5 h-3.5" />
                              최종 실적 마감
                            </button>
                          </>
                        )}

                        {activePlan.workflowStatus === 'closed' && (
                          <button
                            onClick={handleReopenYear}
                            disabled={saving}
                            className="px-4 py-2 bg-amber-500 hover:bg-amber-600 text-white text-xs font-black rounded-xl transition flex items-center gap-1 cursor-pointer"
                          >
                            <Unlock className="w-3.5 h-3.5" />
                            최종 마감 해제 (Reopen)
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              ) : (
                <div className="bg-white border border-slate-200 rounded-3xl p-10 text-center space-y-4">
                  <ClipboardList className="w-12 h-12 text-slate-300 mx-auto" />
                  <div className="space-y-1">
                    <h4 className="text-xs font-black text-slate-800">
                      [{WORKPLACES.find(w => w.id === selectedSiteId)?.name || '선택 사업장'}] {currentYear}년도 계획 미수립
                    </h4>
                    <p className="text-[11px] text-slate-400 font-bold">
                      선택한 연도의 정식 안전보건목표 관리 플랜이 아직 개설되지 않았습니다.
                    </p>
                  </div>
                  
                  {!isViewer && (
                    <div className="flex items-center justify-center gap-3">
                      <button
                        onClick={handleCopyPastYear}
                        disabled={saving}
                        className="px-4 py-2 bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-700 text-xs font-black rounded-xl transition flex items-center gap-1.5 cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        전년도 목표 복사 생성
                      </button>
                      <button
                        onClick={handleCreateEmptyPlan}
                        disabled={saving}
                        className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black rounded-xl shadow-xs transition cursor-pointer"
                      >
                        신규 빈 양식 작성하기
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* 실제 편집 폼 렌더링 */}
              {activePlan && (
                <SafetyGoalForm
                  plan={activePlan}
                  onChange={(p) => setActivePlan(p)}
                  currentUser={currentUser}
                  readOnly={isViewer}
                />
              )}
            </div>
          )}
        </>
      )}

      {/* A4 Landscape 인쇄 미리보기 레이어 */}
      {isPrintViewOpen && activePlan && (
        <SafetyGoalPrintView
          plan={activePlan}
          onClose={() => setIsPrintViewOpen(false)}
        />
      )}

      {/* 2026 CSV Seeding 씨드 마이그레이션 모달 */}
      {isMigrationOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-3xl border border-slate-100 shadow-2xl max-w-md w-full overflow-hidden">
            <div className="bg-indigo-700 px-6 py-4 text-white flex items-center justify-between">
              <h3 className="text-sm font-black flex items-center gap-2">
                <Database className="w-5 h-5" />
                2026 안전보건목표 씨드 배치 동기화
              </h3>
              <button
                onClick={() => setIsMigrationOpen(false)}
                className="text-white/80 hover:text-white hover:bg-white/10 p-1.5 rounded-lg transition"
              >
                닫기
              </button>
            </div>
            
            <div className="p-6 space-y-4">
              <p className="text-xs text-slate-500 font-bold leading-relaxed">
                ※ CSV 파일로부터 기-파싱된 전 사업장(W01~W29)의 2026년도 전사 공인 안전보건목표 기본 씨드 데이터를 데이터베이스에 주입(Seeding)합니다.
              </p>

              <label className="flex items-center gap-2 p-3 bg-slate-50 rounded-xl border border-slate-200/60 cursor-pointer">
                <input
                  type="checkbox"
                  checked={forceReplaceSeed}
                  onChange={(e) => setForceReplaceSeed(e.target.checked)}
                  className="rounded-sm border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                />
                <div className="text-[11px]">
                  <strong className="text-rose-600 font-black block">기존 수립 목표 강제 덮어쓰기 허용</strong>
                  <span className="text-slate-400 font-semibold block">체크 해제 시 기 등록된 사업장 데이터는 보호 건너뜁니다.</span>
                </div>
              </label>

              {migrationResult && (
                <div className="p-3.5 rounded-xl bg-slate-900 text-emerald-400 text-[11px] font-mono whitespace-pre-wrap max-h-[150px] overflow-y-auto">
                  {migrationResult}
                </div>
              )}

              <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
                <button
                  onClick={() => setIsMigrationOpen(false)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition cursor-pointer"
                >
                  취소
                </button>
                <button
                  onClick={handleRunMigration}
                  disabled={saving}
                  className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black rounded-xl transition flex items-center gap-1.5 cursor-pointer shadow-xs"
                >
                  {saving ? '동기화 중...' : '동기화 시작'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
