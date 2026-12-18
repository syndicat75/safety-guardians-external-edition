/**
 * @file ExecutiveImprovementReport.tsx
 * @description 안전보건 개선조치(Improvement Actions) 데이터를 기반으로
 *              경영진(CEO, 임원, 총괄 안전보건관리책임자) 대상의 정형화된 보고서 자동 생성,
 *              사업장별 집계 통계 분석, A4 규격 지면 인쇄 및 CSV 내보내기를 전담하는 컴포넌트입니다.
 *              모든 함수는 세부 docstring과 함수 호출 로그를 포함합니다.
 */

import { getCompanyName } from '../../config/companyBranding';
import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { 
  Printer, 
  FileSpreadsheet, 
  RefreshCw, 
  Filter, 
  Search, 
  Calendar, 
  Building, 
  AlertTriangle, 
  CheckCircle2, 
  Clock, 
  FileText, 
  ChevronRight, 
  ShieldAlert, 
  SlidersHorizontal, 
  Eye, 
  CheckSquare, 
  X,
  ChevronDown,
  Layers,
  ArrowUpDown,
  Sparkles,
  Info
} from 'lucide-react';
import { ImprovementAction, CurrentUser, Workplace, InspectionRecord } from '../../types';
import { db } from '../../utils/firebase';
import { syncActionsFromRemote, getSavedActions, resolveImprovementActionScope } from '../../utils/improvementSync';
import { WORKPLACES } from '../../data/workplaces';
import { logFunctionCall, logEvent } from '../../utils/logger';
import { formatActionStatusWithOverdue } from '../../utils/correctiveActionUtils';
import { 
  ImprovementReportFilter, 
  ImprovementKpis, 
  WorkplaceImprovementSummary, 
  DivisionImprovementSummary,
  getDateRangeForPreset, 
  formatDateToYMD, 
  filterImprovementActions, 
  calculateImprovementKpis, 
  groupActionsByWorkplace, 
  groupActionsByDivision, 
  getHighRiskAndOverdueActions, 
  exportImprovementReportToCsv,
  isActionCompleted,
  isActionOverdue
} from '../../utils/improvementReportUtils';
import { analyzeImprovementActionsDebug, getValidImprovementActions } from '../../utils/correctiveActionUtils';
import ImprovementReportPrintView from './ImprovementReportPrintView';
import WorkplaceScoreBarChart from './WorkplaceScoreBarChart';
import { extractWorkplaceScores, calculateWorkplaceScoreStats } from '../../utils/workplaceScoreUtils';
import PhotoImage from '../PhotoImage';

export interface ExecutiveImprovementReportProps {
  /** 현재 로그인 세션 사용자 */
  currentUser: CurrentUser | null;
  /** 전체 점검 기록 배열 (사업장별 점검점수 연동용) */
  inspections?: InspectionRecord[];
  /** 부모 네비게이션용 콜백 (점검표 작성 또는 상세 이동 시) */
  onNavigateToInspection?: (inspectionId: string) => void;
  /** 개선조치 관리 화면으로 이동 콜백 */
  onNavigateToActions?: () => void;
}

/**
 * 개선조치 경영진 보고서 메인 컴포넌트
 */
export default function ExecutiveImprovementReport({
  currentUser,
  inspections = [],
  onNavigateToInspection,
  onNavigateToActions
}: ExecutiveImprovementReportProps): React.JSX.Element {
  logFunctionCall('ExecutiveImprovementReport.Render', { userId: currentUser?.id, role: currentUser?.role });

  // 1. 상태 선언
  const [actions, setActions] = useState<ImprovementAction[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<'DASHBOARD' | 'PRINT_PREVIEW'>('DASHBOARD');

  // 보고서 커스텀 설정 상태
  const [reportTitle, setReportTitle] = useState<string>('안전보건 개선조치 이행현황 경영진 보고서');
  const [executiveRemarks, setExecutiveRemarks] = useState<string>('');
  const [showApprovalBox, setShowApprovalBox] = useState<boolean>(true);
  const [showPhotosInPrint, setShowPhotosInPrint] = useState<boolean>(false);
  const [selectedActionDetail, setSelectedActionDetail] = useState<ImprovementAction | null>(null);

  const actionScope = resolveImprovementActionScope(currentUser);

  // 필터 상태 (기본값: 전체 기간 - 실시간 트래커와 일치하는 기본 범위)
  const initialWorkplace = currentUser?.role === 'site' && currentUser.siteName ? currentUser.siteName : 'ALL';

  const [filters, setFilters] = useState<ImprovementReportFilter>({
    startDate: '',
    endDate: '',
    workplaceId: initialWorkplace,
    status: 'ALL',
    riskLevel: 'ALL',
    division: 'ALL',
    searchKeyword: '',
    datePreset: 'ALL'
  });

  /**
   * 개선조치 데이터를 원격 또는 로컬 캐시로부터 로드합니다.
   * 
   * @param {boolean} [forceRemote=false] - 강제 원격 새로고침 여부
   */
  const loadActionsData = useCallback(async (forceRemote: boolean = false) => {
    logFunctionCall('ExecutiveImprovementReport.loadActionsData', { forceRemote, actionScope });
    if (forceRemote) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }

    try {
      const result = await syncActionsFromRemote(db, forceRemote, actionScope);
      setActions(result || []);
      logEvent('IMPROVEMENT_REPORT_DATA_LOADED', `Loaded ${result?.length || 0} improvement actions for scope ${actionScope}.`);
    } catch (err) {
      console.warn('[REPORT_LOAD_WARN] Falling back to local actions cache:', err);
      const fallback = getSavedActions(actionScope);
      setActions(fallback || []);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [actionScope]);

  // 컴포넌트 마운트 및 사용자 스코프 변경 시 이전 상태 초기화 후 데이터 재로드
  useEffect(() => {
    setActions([]);
    loadActionsData(false);
  }, [currentUser?.id, actionScope, loadActionsData]);

  /**
   * 기간 프리셋 변경 핸들러
   * 
   * @param {'1M' | '3M' | '6M' | 'THIS_YEAR' | 'ALL' | 'CUSTOM'} preset - 기간 프리셋 키
   */
  const handlePresetChange = (preset: '1M' | '3M' | '6M' | 'THIS_YEAR' | 'ALL' | 'CUSTOM') => {
    logFunctionCall('ExecutiveImprovementReport.handlePresetChange', { preset });
    if (preset === 'CUSTOM') {
      setFilters(prev => ({ ...prev, datePreset: 'CUSTOM' }));
      return;
    }
    const range = getDateRangeForPreset(preset);
    setFilters(prev => ({
      ...prev,
      datePreset: preset,
      startDate: range.startDate,
      endDate: range.endDate
    }));
  };

  // 2. 필터링된 데이터 및 통계 집계 메모이제이션
  const filteredActions = useMemo(() => {
    return filterImprovementActions(actions, filters);
  }, [actions, filters]);

  // 실시간 트래커 vs 경영진 보고서 일치성 콘솔 검증 로그 출력 (요구사항 8번)
  useEffect(() => {
    if (actions && actions.length > 0) {
      const debugStats = analyzeImprovementActionsDebug(actions);
      console.log('[SAFETY_GUARDIANS_DEBUG] 경영진 보고서 vs 실시간 트래커 일치성 검증 결과:');
      console.table({
        trackerTotal: debugStats.trackerTotal,
        executiveReportTotal: debugStats.executiveReportTotal,
        completed: debugStats.completed,
        inProgress: debugStats.inProgress,
        overdue: debugStats.overdue,
        invalidWorkplace: debugStats.invalidWorkplace,
        invalidFinding: debugStats.invalidFinding,
        duplicateCount: debugStats.duplicateCount
      });
    }
  }, [actions]);

  const kpis: ImprovementKpis = useMemo(() => {
    return calculateImprovementKpis(filteredActions);
  }, [filteredActions]);

  const workplaceSummaries: WorkplaceImprovementSummary[] = useMemo(() => {
    return groupActionsByWorkplace(filteredActions, WORKPLACES);
  }, [filteredActions]);

  const divisionSummaries: DivisionImprovementSummary[] = useMemo(() => {
    return groupActionsByDivision(filteredActions);
  }, [filteredActions]);

  const highRiskAndOverdueList: ImprovementAction[] = useMemo(() => {
    return getHighRiskAndOverdueActions(filteredActions);
  }, [filteredActions]);

  // 사업장별 점검점수 내림차순 정렬 데이터 및 통계 추출
  const workplaceScoreItems = useMemo(() => {
    return extractWorkplaceScores(inspections);
  }, [inspections]);

  const scoreStats = useMemo(() => {
    return calculateWorkplaceScoreStats(workplaceScoreItems);
  }, [workplaceScoreItems]);

  // 보고서 표시용 메타데이터
  const periodText = useMemo(() => {
    if (filters.datePreset === 'ALL') return '전체 기간';
    return `${filters.startDate} ~ ${filters.endDate}`;
  }, [filters.datePreset, filters.startDate, filters.endDate]);

  const targetWorkplaceText = useMemo(() => {
    if (filters.workplaceId === 'ALL') return `${getCompanyName()} 전 사업장`;
    const matched = WORKPLACES.find(w => w.id === filters.workplaceId || w.name.includes(filters.workplaceId));
    return matched ? matched.name : filters.workplaceId;
  }, [filters.workplaceId]);

  const generatedAt = useMemo(() => {
    const d = new Date();
    return `${formatDateToYMD(d)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }, []);

  /**
   * 브라우저 인쇄 다이얼로그 호출
   */
  const handlePrint = () => {
    logFunctionCall('ExecutiveImprovementReport.handlePrint');
    window.print();
  };

  /**
   * CSV 내보내기 핸들러
   */
  const handleExportCsv = () => {
    logFunctionCall('ExecutiveImprovementReport.handleExportCsv');
    exportImprovementReportToCsv(filteredActions, kpis, workplaceSummaries, {
      reportTitle,
      periodText,
      generatedAt
    });
  };

  return (
    <div className="w-full max-w-7xl mx-auto space-y-6 text-slate-800 pb-16">
      
      {/* ========================================================================= */}
      {/* [1] 최상단 헤더 타이틀 및 액션 툴바 (인쇄 시 숨김) */}
      {/* ========================================================================= */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-xs print:hidden space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="bg-indigo-50 text-indigo-700 text-[11px] font-extrabold px-2.5 py-0.5 rounded-full border border-indigo-100 uppercase tracking-wide">
                Executive Management Report
              </span>
              <span className="text-slate-400 text-xs font-semibold">·</span>
              <span className="text-slate-500 text-xs font-semibold">데이터 실시간 집계</span>
            </div>
            <h1 className="text-2xl font-black text-slate-900 tracking-tight flex items-center gap-2.5">
              <FileSpreadsheet className="w-7 h-7 text-indigo-600" />
              개선조치 경영진 보고서
            </h1>
            <p className="text-xs text-slate-500 font-medium mt-1">
              현장 점검 개선조치 데이터를 경영진 보고용 A4 서식으로 자동 집계·분석 및 인쇄합니다.
            </p>
          </div>

          {/* 주요 액션 버튼군 */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => loadActionsData(true)}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 text-slate-700 transition cursor-pointer disabled:opacity-50"
              title="원격 클라우드 데이터 새로고침"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin text-indigo-600' : ''}`} />
              <span>새로고침</span>
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredActions.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 transition cursor-pointer disabled:opacity-50"
              title="CSV 엑셀 호환 데이터 다운로드"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
              <span>CSV 내보내기</span>
            </button>

            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-black bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm transition cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>A4 보고서 인쇄 / PDF</span>
            </button>
          </div>
        </div>

        {/* 탭 전환 바 (대시보드 뷰 vs 정형 A4 보고서 인쇄 미리보기) */}
        <div className="flex items-center justify-between border-t border-slate-100 pt-4">
          <div className="inline-flex p-1 bg-slate-100 rounded-xl">
            <button
              type="button"
              onClick={() => setActiveTab('DASHBOARD')}
              className={`px-4 py-1.5 rounded-lg text-xs font-black transition cursor-pointer flex items-center gap-1.5 ${
                activeTab === 'DASHBOARD'
                  ? 'bg-white text-indigo-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>인터랙티브 대시보드</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('PRINT_PREVIEW')}
              className={`px-4 py-1.5 rounded-lg text-xs font-black transition cursor-pointer flex items-center gap-1.5 ${
                activeTab === 'PRINT_PREVIEW'
                  ? 'bg-white text-indigo-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              <span>A4 정형 보고서 서식 뷰</span>
            </button>
          </div>

          <div className="text-[11px] text-slate-500 font-semibold">
            집계 데이터: <strong className="text-slate-900 font-extrabold">{filteredActions.length}</strong> / {actions.length} 건
          </div>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* [2] 다차원 필터링 패널 (인쇄 시 숨김) */}
      {/* ========================================================================= */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs print:hidden space-y-4">
        
        {/* 상단: 기간 프리셋 및 날짜 범위 */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-black text-slate-700 mr-1 flex items-center gap-1">
              <Calendar className="w-3.5 h-3.5 text-indigo-600" />
              조회기간:
            </span>
            {(['1M', '3M', '6M', 'THIS_YEAR', 'ALL', 'CUSTOM'] as const).map((preset) => {
              const labelMap: Record<string, string> = {
                '1M': '최근 1개월',
                '3M': '최근 3개월',
                '6M': '최근 6개월',
                'THIS_YEAR': '올해 전체',
                'ALL': '전체 기간',
                'CUSTOM': '직접 지정'
              };
              const isSelected = filters.datePreset === preset;
              return (
                <button
                  key={preset}
                  type="button"
                  onClick={() => handlePresetChange(preset)}
                  className={`px-2.5 py-1 text-xs font-bold rounded-lg border transition cursor-pointer ${
                    isSelected
                      ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                      : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {labelMap[preset]}
                </button>
              );
            })}
          </div>

          {/* 시작일 ~ 종료일 선택기 */}
          <div className="flex items-center gap-2 text-xs">
            <input
              type="date"
              value={filters.startDate}
              onChange={(e) => {
                setFilters(prev => ({ ...prev, startDate: e.target.value, datePreset: 'CUSTOM' }));
              }}
              className="px-2.5 py-1.5 border border-slate-200 rounded-lg text-slate-800 font-medium focus:outline-indigo-500 bg-slate-50"
            />
            <span className="text-slate-400 font-bold">~</span>
            <input
              type="date"
              value={filters.endDate}
              onChange={(e) => {
                setFilters(prev => ({ ...prev, endDate: e.target.value, datePreset: 'CUSTOM' }));
              }}
              className="px-2.5 py-1.5 border border-slate-200 rounded-lg text-slate-800 font-medium focus:outline-indigo-500 bg-slate-50"
            />
          </div>
        </div>

        {/* 하단: 사업장, 조치상태, 위험도, 대분류, 검색어 필터 그리드 */}
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-5 gap-3 pt-3 border-t border-slate-100 text-xs">
          
          {/* 1. 사업장 필터 */}
          <div>
            <label className="block text-[11px] font-bold text-slate-500 mb-1">사업장</label>
            <select
              value={filters.workplaceId}
              disabled={currentUser?.role === 'site'}
              onChange={(e) => setFilters(prev => ({ ...prev, workplaceId: e.target.value }))}
              className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg bg-slate-50 font-semibold text-slate-800 focus:outline-indigo-500 disabled:opacity-60"
            >
              {currentUser?.role !== 'site' && <option value="ALL">전체 사업장 ({WORKPLACES.length}개소)</option>}
              {WORKPLACES.map((wp) => (
                <option key={wp.id} value={wp.name}>
                  {wp.name}
                </option>
              ))}
            </select>
          </div>

          {/* 2. 조치 상태 필터 */}
          <div>
            <label className="block text-[11px] font-bold text-slate-500 mb-1">조치 상태</label>
            <select
              value={filters.status}
              onChange={(e) => setFilters(prev => ({ ...prev, status: e.target.value }))}
              className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg bg-slate-50 font-semibold text-slate-800 focus:outline-indigo-500"
            >
              <option value="ALL">전체 상태</option>
              <option value="COMPLETED">조치완료 (최종/조치)</option>
              <option value="IN_PROGRESS">진행중 (접수/조치중/검토중)</option>
              <option value="OVERDUE">기한초과</option>
              <option value="접수">접수</option>
              <option value="조치중">조치중</option>
              <option value="검토중">검토중</option>
              <option value="반려">반려</option>
              <option value="최종완료">최종완료</option>
            </select>
          </div>

          {/* 3. 위험도 필터 */}
          <div>
            <label className="block text-[11px] font-bold text-slate-500 mb-1">위험도 수준</label>
            <select
              value={filters.riskLevel}
              onChange={(e) => setFilters(prev => ({ ...prev, riskLevel: e.target.value }))}
              className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg bg-slate-50 font-semibold text-slate-800 focus:outline-indigo-500"
            >
              <option value="ALL">전체 위험도</option>
              <option value="critical">치명적 (Critical)</option>
              <option value="high">높음 (High)</option>
              <option value="medium">보통 (Medium)</option>
              <option value="low">낮음 (Low)</option>
            </select>
          </div>

          {/* 4. 대분류 필터 */}
          <div>
            <label className="block text-[11px] font-bold text-slate-500 mb-1">점검 분야(대분류)</label>
            <select
              value={filters.division}
              onChange={(e) => setFilters(prev => ({ ...prev, division: e.target.value }))}
              className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg bg-slate-50 font-semibold text-slate-800 focus:outline-indigo-500"
            >
              <option value="ALL">전체 대분류</option>
              <option value="안전보건관리체계">안전보건관리체계</option>
              <option value="위험요인 파악 및 통제">위험요인 파악 및 통제</option>
              <option value="안전보건직책자평가">안전보건직책자평가</option>
              <option value="재해발생현황">재해발생현황</option>
            </select>
          </div>

          {/* 5. 검색 키워드 */}
          <div>
            <label className="block text-[11px] font-bold text-slate-500 mb-1">지적내용 / 키워드</label>
            <div className="relative">
              <input
                type="text"
                placeholder="지적내용, 담당자 등..."
                value={filters.searchKeyword}
                onChange={(e) => setFilters(prev => ({ ...prev, searchKeyword: e.target.value }))}
                className="w-full pl-7 pr-7 py-1.5 border border-slate-200 rounded-lg bg-slate-50 font-medium text-slate-800 focus:outline-indigo-500"
              />
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2 top-2" />
              {filters.searchKeyword && (
                <button
                  type="button"
                  onClick={() => setFilters(prev => ({ ...prev, searchKeyword: '' }))}
                  className="absolute right-2 top-2 text-slate-400 hover:text-slate-600"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

        </div>

      </div>

      {/* ========================================================================= */}
      {/* [3] 인쇄 옵션 및 종합의견 설정 서브바 (인쇄 시 숨김) */}
      {/* ========================================================================= */}
      <div className="bg-indigo-50/60 border border-indigo-100 rounded-2xl p-4 print:hidden space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-4">
            <span className="font-black text-indigo-950 flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-indigo-600" />
              보고서 출력 옵션:
            </span>
            <label className="flex items-center gap-1.5 font-bold text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showApprovalBox}
                onChange={(e) => setShowApprovalBox(e.target.checked)}
                className="rounded text-indigo-600 focus:ring-indigo-500"
              />
              <span>결재란 표시 (작성/검토/승인)</span>
            </label>
            <label className="flex items-center gap-1.5 font-bold text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showPhotosInPrint}
                onChange={(e) => setShowPhotosInPrint(e.target.checked)}
                className="rounded text-indigo-600 focus:ring-indigo-500"
              />
              <span>조치 전/후 사진 인쇄 포함</span>
            </label>
          </div>

          <div className="flex items-center gap-2 flex-1 max-w-md">
            <span className="font-bold text-slate-600 shrink-0">보고서 제목:</span>
            <input
              type="text"
              value={reportTitle}
              onChange={(e) => setReportTitle(e.target.value)}
              className="w-full px-2.5 py-1 border border-indigo-200 rounded-lg bg-white font-bold text-indigo-950 focus:outline-indigo-500 text-xs"
            />
          </div>
        </div>

        {/* 경영진 제언/총평 메모 입력란 */}
        <div className="pt-2 border-t border-indigo-100/80">
          <label className="block text-[11px] font-extrabold text-indigo-900 mb-1">
            경영진 종합 총평 및 개선 제언 (보고서 제5항에 함께 인쇄됩니다):
          </label>
          <textarea
            rows={2}
            value={executiveRemarks}
            onChange={(e) => setExecutiveRemarks(e.target.value)}
            placeholder="경영진 보고에 포함할 종합 평가 의견 및 안전보건 후속 지시사항을 입력하십시오."
            className="w-full p-2.5 border border-indigo-200 rounded-xl bg-white text-xs font-medium text-slate-800 focus:outline-indigo-500 placeholder:text-slate-400"
          />
        </div>
      </div>

      {/* ========================================================================= */}
      {/* [4] 메인 콘텐츠 뷰 렌더링: 대시보드 vs 정형 A4 서식 */}
      {/* ========================================================================= */}
      {activeTab === 'PRINT_PREVIEW' ? (
        <div className="space-y-4">
          <div className="bg-slate-100 border border-slate-200 rounded-xl p-3 text-xs text-slate-600 flex items-center justify-between print:hidden">
            <div className="flex items-center gap-2">
              <Info className="w-4 h-4 text-indigo-600" />
              <span>A4 규격 정형 인쇄 양식 미리보기 모드입니다. 상단의 <strong>[A4 보고서 인쇄 / PDF]</strong> 버튼을 누르면 인쇄할 수 있습니다.</span>
            </div>
            <button
              type="button"
              onClick={handlePrint}
              className="px-3 py-1 bg-indigo-600 text-white rounded-lg font-bold text-xs hover:bg-indigo-700 transition"
            >
              지금 인쇄하기
            </button>
          </div>

          <ImprovementReportPrintView
            reportTitle={reportTitle}
            periodText={periodText}
            targetWorkplaceText={targetWorkplaceText}
            kpis={kpis}
            workplaceSummaries={workplaceSummaries}
            divisionSummaries={divisionSummaries}
            highRiskActions={highRiskAndOverdueList}
            detailedActions={filteredActions}
            scoreItems={workplaceScoreItems}
            executiveRemarks={executiveRemarks}
            generatedAt={generatedAt}
            showApprovalBox={showApprovalBox}
            showPhotos={showPhotosInPrint}
            currentUser={currentUser}
          />
        </div>
      ) : (
        /* 인터랙티브 대시보드 뷰 */
        <div className="space-y-6 print:hidden">
          
          {/* 1. 핵심 KPI 요약 카드 그리드 */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3.5">
            {/* 총 개선요청 */}
            <div className="bg-white border border-slate-200 p-4 rounded-2xl shadow-2xs">
              <div className="flex items-center justify-between text-slate-500 mb-2">
                <span className="text-xs font-bold">총 개선요청</span>
                <CheckSquare className="w-4 h-4 text-indigo-500" />
              </div>
              <div className="flex items-baseline gap-1">
                <span className="text-2xl font-black text-slate-900">{kpis.totalRequested}</span>
                <span className="text-xs text-slate-500 font-bold">건</span>
              </div>
              <span className="text-[10px] text-slate-400 font-semibold block mt-1">조회기간 등록 기준</span>
            </div>

            {/* 조치 완료 */}
            <div className="bg-white border border-emerald-100 p-4 rounded-2xl shadow-2xs">
              <div className="flex items-center justify-between text-emerald-700 mb-2">
                <span className="text-xs font-bold">조치 완료</span>
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              </div>
              <div className="flex items-baseline gap-1">
                <span className="text-2xl font-black text-emerald-700">{kpis.completedCount}</span>
                <span className="text-xs text-emerald-600 font-bold">건</span>
              </div>
              <span className="text-[10px] text-emerald-600 font-bold block mt-1">완료율 {kpis.completionRate}%</span>
            </div>

            {/* 진행중 */}
            <div className="bg-white border border-blue-100 p-4 rounded-2xl shadow-2xs">
              <div className="flex items-center justify-between text-blue-700 mb-2">
                <span className="text-xs font-bold">진행중 (미완료)</span>
                <Clock className="w-4 h-4 text-blue-600" />
              </div>
              <div className="flex items-baseline gap-1">
                <span className="text-2xl font-black text-blue-700">{kpis.inProgressCount}</span>
                <span className="text-xs text-blue-600 font-bold">건</span>
              </div>
              <span className="text-[10px] text-blue-500 font-semibold block mt-1">접수/조치/검토 단계</span>
            </div>

            {/* 기한 초과 */}
            <div className="bg-white border border-rose-100 p-4 rounded-2xl shadow-2xs">
              <div className="flex items-center justify-between text-rose-700 mb-2">
                <span className="text-xs font-bold">기한 초과</span>
                <AlertTriangle className="w-4 h-4 text-rose-600" />
              </div>
              <div className="flex items-baseline gap-1">
                <span className="text-2xl font-black text-rose-700">{kpis.overdueCount}</span>
                <span className="text-xs text-rose-600 font-bold">건</span>
              </div>
              <span className="text-[10px] text-rose-600 font-bold block mt-1">초과율 {kpis.overdueRate}%</span>
            </div>

            {/* 조치 완료율 */}
            <div className="bg-white border border-indigo-100 p-4 rounded-2xl shadow-2xs">
              <div className="flex items-center justify-between text-indigo-700 mb-2">
                <span className="text-xs font-bold">조치 완료율</span>
                <ShieldAlert className="w-4 h-4 text-indigo-600" />
              </div>
              <div className="flex items-baseline gap-1">
                <span className="text-2xl font-black text-indigo-700">{kpis.completionRate}</span>
                <span className="text-xs text-indigo-600 font-bold">%</span>
              </div>
              <div className="w-full bg-slate-100 h-1.5 rounded-full mt-2 overflow-hidden">
                <div 
                  className={`h-full ${kpis.completionRate >= 80 ? 'bg-emerald-500' : kpis.completionRate >= 50 ? 'bg-indigo-600' : 'bg-amber-500'}`}
                  style={{ width: `${kpis.completionRate}%` }}
                />
              </div>
            </div>

            {/* 평균 소요일 */}
            <div className="bg-white border border-amber-100 p-4 rounded-2xl shadow-2xs">
              <div className="flex items-center justify-between text-amber-800 mb-2">
                <span className="text-xs font-bold">평균 소요일</span>
                <Clock className="w-4 h-4 text-amber-600" />
              </div>
              <div className="flex items-baseline gap-1">
                <span className="text-2xl font-black text-amber-700">{kpis.avgDaysToComplete}</span>
                <span className="text-xs text-amber-600 font-bold">일</span>
              </div>
              <span className="text-[10px] text-amber-600 font-semibold block mt-1">요청일~완료일 기준</span>
            </div>
          </div>

          {/* 1-1. 사업장별 점검점수 현황 막대그래프 */}
          {workplaceScoreItems.length > 0 && (
            <WorkplaceScoreBarChart
              items={workplaceScoreItems}
              stats={scoreStats}
              periodTitle={periodText}
              title="사업장별 점검점수 현황"
              subtitle="사업장 막대는 점수가 가장 높은 순(왼쪽→오른쪽)으로 정렬되며, 등급별 색상(우수/보통/미흡) 및 전분기 대비 증감이 표기됩니다."
              showTable={true}
              isPrintMode={false}
              onSelectWorkplace={(workplaceId, inspectionId) => {
                if (inspectionId && onNavigateToInspection) {
                  onNavigateToInspection(inspectionId);
                }
              }}
            />
          )}

          {/* 2. 사업장별 개선조치 현황 집계표 */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-xs space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-black text-slate-900 tracking-tight flex items-center gap-2">
                  <Building className="w-5 h-5 text-indigo-600" />
                  사업장별 개선조치 이행 현황 ({workplaceSummaries.length}개소)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  사업장별 총 요청건수, 완료건수, 진행중, 기한초과 및 이행률 순위입니다.
                </p>
              </div>
              <span className="text-xs font-bold text-slate-500 bg-slate-100 px-3 py-1 rounded-full">
                정렬: 요청건수 내림차순
              </span>
            </div>

            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200 text-center">
                    <th className="py-2.5 px-3 border-r border-slate-200 w-12">순위</th>
                    <th className="py-2.5 px-4 border-r border-slate-200 text-left">사업장명</th>
                    <th className="py-2.5 px-3 border-r border-slate-200 w-20">요청건수</th>
                    <th className="py-2.5 px-3 border-r border-slate-200 w-20 text-emerald-800">완료</th>
                    <th className="py-2.5 px-3 border-r border-slate-200 w-20 text-blue-800">진행중</th>
                    <th className="py-2.5 px-3 border-r border-slate-200 w-20 text-rose-800">기한초과</th>
                    <th className="py-2.5 px-4 border-r border-slate-200 w-44">조치완료율 (%)</th>
                    <th className="py-2.5 px-3 w-24">평균소요일</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {workplaceSummaries.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-10 text-center text-slate-400 font-medium">
                        조회된 사업장 개선조치 데이터가 없습니다.
                      </td>
                    </tr>
                  ) : (
                    workplaceSummaries.map((wp, idx) => (
                      <tr 
                        key={wp.workplaceId || idx} 
                        className="hover:bg-slate-50 transition cursor-pointer"
                        onClick={() => {
                          setFilters(prev => ({ ...prev, workplaceId: wp.workplaceName }));
                        }}
                      >
                        <td className="py-2.5 px-3 border-r border-slate-100 text-center text-slate-400 font-bold">
                          {idx + 1}
                        </td>
                        <td className="py-2.5 px-4 border-r border-slate-100 font-bold text-slate-900">
                          {wp.workplaceName}
                        </td>
                        <td className="py-2.5 px-3 border-r border-slate-100 text-center font-bold text-slate-800">
                          {wp.total}건
                        </td>
                        <td className="py-2.5 px-3 border-r border-slate-100 text-center font-bold text-emerald-700">
                          {wp.completed}
                        </td>
                        <td className="py-2.5 px-3 border-r border-slate-100 text-center font-medium text-blue-700">
                          {wp.inProgress}
                        </td>
                        <td className="py-2.5 px-3 border-r border-slate-100 text-center font-bold text-rose-600">
                          {wp.overdue > 0 ? (
                            <span className="bg-rose-100 text-rose-800 px-2 py-0.5 rounded-full text-[11px]">
                              {wp.overdue}건
                            </span>
                          ) : (
                            '-'
                          )}
                        </td>
                        <td className="py-2.5 px-4 border-r border-slate-100">
                          <div className="flex items-center gap-2">
                            <span className="w-12 text-right font-extrabold text-slate-900">{wp.completionRate}%</span>
                            <div className="flex-1 bg-slate-100 h-2 rounded-full overflow-hidden">
                              <div 
                                className={`h-full ${
                                  wp.completionRate === 100 
                                    ? 'bg-emerald-600' 
                                    : wp.completionRate >= 70 
                                    ? 'bg-indigo-600' 
                                    : 'bg-amber-500'
                                }`}
                                style={{ width: `${wp.completionRate}%` }}
                              />
                            </div>
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-center text-slate-600 font-medium">
                          {wp.avgDays > 0 ? `${wp.avgDays}일` : '-'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
                {workplaceSummaries.length > 0 && (
                  <tfoot>
                    <tr className="bg-slate-100 font-black text-slate-900 border-t-2 border-slate-300 text-center">
                      <td colSpan={2} className="py-3 px-4 border-r border-slate-200 text-center">
                        전체 총계 (Total)
                      </td>
                      <td className="py-3 px-3 border-r border-slate-200">{kpis.totalRequested}건</td>
                      <td className="py-3 px-3 border-r border-slate-200 text-emerald-700">{kpis.completedCount}</td>
                      <td className="py-3 px-3 border-r border-slate-200 text-blue-700">{kpis.inProgressCount}</td>
                      <td className="py-3 px-3 border-r border-slate-200 text-rose-600">{kpis.overdueCount}</td>
                      <td className="py-3 px-4 border-r border-slate-200 text-indigo-800">{kpis.completionRate}%</td>
                      <td className="py-3 px-3 text-slate-700">{kpis.avgDaysToComplete}일</td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>

          {/* 3. 대분류별 분석 & 중점 관리 대상 2단 Bento 그리드 */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            
            {/* 좌측: 대분류별 점검 분야 현황 */}
            <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-xs space-y-4">
              <h3 className="text-sm font-black text-slate-900 tracking-tight flex items-center gap-2">
                <Layers className="w-4 h-4 text-indigo-600" />
                점검 분야별 개선조치 분포
              </h3>
              <div className="space-y-3">
                {divisionSummaries.map((d, idx) => (
                  <div key={idx} className="p-3 bg-slate-50 rounded-xl border border-slate-100 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-slate-900">{d.division}</span>
                      <span className="text-slate-500 font-semibold">
                        총 <strong className="text-slate-900">{d.total}</strong>건 (완료 {d.completed} / 기한초과 {d.overdue})
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-xs">
                      <div className="flex-1 bg-slate-200 h-2 rounded-full overflow-hidden">
                        <div 
                          className="bg-indigo-600 h-full rounded-full" 
                          style={{ width: `${d.completionRate}%` }} 
                        />
                      </div>
                      <span className="text-xs font-black text-indigo-700 w-10 text-right">{d.completionRate}%</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* 우측: 중점 관리 대상 (기한초과 및 고위험 미완료 건) */}
            <div className="bg-white border border-rose-200 rounded-2xl p-5 sm:p-6 shadow-xs space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-black text-rose-950 tracking-tight flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-600" />
                  중점 관리 대상 (기한초과 및 고위험 {highRiskAndOverdueList.length}건)
                </h3>
                <span className="text-[10px] font-extrabold text-rose-700 bg-rose-50 px-2 py-0.5 rounded-full border border-rose-200">
                  집중 모니터링
                </span>
              </div>

              {highRiskAndOverdueList.length === 0 ? (
                <div className="py-12 text-center text-slate-400 text-xs font-medium">
                  현재 기한초과 또는 고위험 미완료 항목이 없습니다.
                </div>
              ) : (
                <div className="space-y-2 max-h-[360px] overflow-y-auto pr-1">
                  {highRiskAndOverdueList.slice(0, 5).map((act, idx) => {
                    const overdue = isActionOverdue(act);
                    return (
                      <div 
                        key={act.id || idx}
                        onClick={() => setSelectedActionDetail(act)}
                        className="p-3 bg-rose-50/40 hover:bg-rose-50 border border-rose-100 rounded-xl transition cursor-pointer space-y-1.5"
                      >
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-extrabold text-slate-900">{act.workplaceName}</span>
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                            overdue ? 'bg-rose-600 text-white' : 'bg-amber-100 text-amber-900'
                          }`}>
                            {formatActionStatusWithOverdue(act.status, overdue)}
                          </span>
                        </div>
                        <p className="text-xs text-slate-700 font-medium line-clamp-2 leading-relaxed">
                          {act.requirement || act.question}
                        </p>
                        <div className="flex items-center justify-between text-[11px] text-slate-500 pt-1 border-t border-rose-100/60">
                          <span>기한: <strong className="text-rose-900">{act.dueDate || '미지정'}</strong></span>
                          <span>담당: {act.assignee || act.department || '미지정'}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

          </div>

          {/* 4. 세부 개선조치 목록 테이블 */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-xs space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-black text-slate-900 tracking-tight flex items-center gap-2">
                  <FileText className="w-5 h-5 text-indigo-600" />
                  개선조치 세부 목록 ({filteredActions.length}건)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  각 항목을 클릭하면 세부 조치 내용 및 전/후 첨부사진을 확인할 수 있습니다.
                </p>
              </div>
            </div>

            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200 text-center">
                    <th className="py-2.5 px-3 border-r border-slate-200 w-12">No</th>
                    <th className="py-2.5 px-3 border-r border-slate-200 text-left w-24">사업장</th>
                    <th className="py-2.5 px-3 border-r border-slate-200 w-20">점검일</th>
                    <th className="py-2.5 px-4 border-r border-slate-200 text-left">미흡사항 (개선필요)</th>
                    <th className="py-2.5 px-4 border-r border-slate-200 text-left">조치내용 (이행결과)</th>
                    <th className="py-2.5 px-3 border-r border-slate-200 w-20">조치기한</th>
                    <th className="py-2.5 px-3 border-r border-slate-200 w-20">상태</th>
                    <th className="py-2.5 px-3 w-20">담당자</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredActions.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-12 text-center text-slate-400 font-medium">
                        선택된 필터 조건에 부합하는 개선조치 내역이 없습니다.
                      </td>
                    </tr>
                  ) : (
                    filteredActions.map((action, idx) => {
                      const completed = isActionCompleted(action);
                      const overdue = isActionOverdue(action);
                      const inspDate = action.inspectionDate || (action.createdAt ? action.createdAt.slice(0, 10) : '');

                      return (
                        <tr 
                          key={action.id || idx}
                          onClick={() => setSelectedActionDetail(action)}
                          className="hover:bg-indigo-50/40 transition cursor-pointer"
                        >
                          <td className="py-2.5 px-3 border-r border-slate-100 text-center text-slate-400 font-medium">
                            {idx + 1}
                          </td>
                          <td className="py-2.5 px-3 border-r border-slate-100 font-bold text-slate-900">
                            {action.workplaceName}
                          </td>
                          <td className="py-2.5 px-3 border-r border-slate-100 text-center text-slate-600">
                            {inspDate}
                          </td>
                          <td className="py-2.5 px-4 border-r border-slate-100 text-slate-800">
                            <div className="font-semibold text-[11px] text-slate-500 mb-0.5">
                              [{action.division || '일반'}] {action.question}
                            </div>
                            <p className="line-clamp-2 text-rose-950 font-medium">
                              {action.requirement || '지적사항 없음'}
                            </p>
                          </td>
                          <td className="py-2.5 px-4 border-r border-slate-100 text-slate-800">
                            {action.actionContent ? (
                              <p className="line-clamp-2 text-emerald-950 font-medium">
                                {action.actionContent}
                              </p>
                            ) : (
                              <span className="text-slate-400 italic">미조치</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 border-r border-slate-100 text-center text-slate-700">
                            {action.dueDate || '-'}
                          </td>
                          <td className="py-2.5 px-3 border-r border-slate-100 text-center">
                            <span className={`inline-block px-2 py-0.5 rounded-full text-[10.5px] font-bold ${
                              completed 
                                ? 'bg-emerald-100 text-emerald-800' 
                                : overdue 
                                ? 'bg-rose-100 text-rose-800' 
                                : 'bg-blue-100 text-blue-800'
                            }`}>
                              {formatActionStatusWithOverdue(action.status, overdue)}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-center text-slate-700 font-medium truncate max-w-[80px]">
                            {action.assignee || action.department || action.actionUser || '-'}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

        </div>
      )}

      {/* ========================================================================= */}
      {/* [5] 개선조치 상세 정보 및 사진 확인 모달 */}
      {/* ========================================================================= */}
      {selectedActionDetail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-fade-in print:hidden">
          <div className="bg-white rounded-3xl max-w-2xl w-full border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
            
            {/* 모달 헤더 */}
            <div className="px-6 py-4.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <span className="w-2.5 h-2.5 bg-indigo-600 rounded-full"></span>
                <h3 className="text-sm font-black text-slate-900 tracking-tight">
                  개선조치 세부 정보 [{selectedActionDetail.workplaceName}]
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedActionDetail(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-200/50 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* 모달 본문 */}
            <div className="p-6 overflow-y-auto space-y-4 text-xs">
              
              {/* 기본 정보 그리드 */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 p-3.5 bg-slate-50 rounded-2xl border border-slate-100">
                <div>
                  <span className="text-slate-400 font-bold block mb-0.5">점검일자</span>
                  <strong className="text-slate-800">{selectedActionDetail.inspectionDate || '-'}</strong>
                </div>
                <div>
                  <span className="text-slate-400 font-bold block mb-0.5">조치기한</span>
                  <strong className="text-slate-800">{selectedActionDetail.dueDate || '-'}</strong>
                </div>
                <div>
                  <span className="text-slate-400 font-bold block mb-0.5">조치상태</span>
                  <strong className="text-indigo-600 font-extrabold">{selectedActionDetail.status}</strong>
                </div>
                <div>
                  <span className="text-slate-400 font-bold block mb-0.5">담당부서/담당자</span>
                  <strong className="text-slate-800">{selectedActionDetail.department || selectedActionDetail.assignee || '-'}</strong>
                </div>
                <div>
                  <span className="text-slate-400 font-bold block mb-0.5">점검자</span>
                  <strong className="text-slate-800">{selectedActionDetail.inspector || '-'}</strong>
                </div>
                <div>
                  <span className="text-slate-400 font-bold block mb-0.5">완료일자</span>
                  <strong className="text-emerald-700">{selectedActionDetail.finalCompletedDate || selectedActionDetail.actionCompletedDate || '-'}</strong>
                </div>
              </div>

              {/* 지적 사항 */}
              <div className="space-y-1">
                <span className="font-extrabold text-slate-700 block">미흡 및 개선필요 사항</span>
                <div className="p-3 bg-rose-50/60 border border-rose-200 rounded-xl text-rose-950 font-medium leading-relaxed whitespace-pre-line">
                  {selectedActionDetail.requirement || '지적 내용 없음'}
                </div>
              </div>

              {/* 조치 내용 */}
              <div className="space-y-1">
                <span className="font-extrabold text-slate-700 block">이행 조치 내용</span>
                <div className="p-3 bg-emerald-50/60 border border-emerald-200 rounded-xl text-emerald-950 font-medium leading-relaxed whitespace-pre-line">
                  {selectedActionDetail.actionContent || '조치내용이 아직 등록되지 않았습니다.'}
                </div>
              </div>

              {/* 사진 영역 */}
              <div className="space-y-2 pt-2 border-t border-slate-100">
                <span className="font-extrabold text-slate-700 block">조치 전/후 증빙 사진</span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* 조치 전 */}
                  <div className="space-y-1">
                    <span className="text-[10px] font-bold text-rose-700">[조치 전 사진]</span>
                    <div className="h-40 bg-slate-100 rounded-xl border border-slate-200 overflow-hidden flex items-center justify-center">
                      {selectedActionDetail.inspectionPhoto ? (
                        <PhotoImage photo={selectedActionDetail.inspectionPhoto} alt="조치 전" className="w-full h-full object-contain" />
                      ) : (
                        <span className="text-slate-400 italic">사진 없음</span>
                      )}
                    </div>
                  </div>

                  {/* 조치 후 */}
                  <div className="space-y-1">
                    <span className="text-[10px] font-bold text-emerald-700">[조치 완료 사진]</span>
                    <div className="h-40 bg-slate-100 rounded-xl border border-slate-200 overflow-hidden flex items-center justify-center">
                      {(selectedActionDetail.completionPhotos && selectedActionDetail.completionPhotos.length > 0) ? (
                        <PhotoImage photo={selectedActionDetail.completionPhotos[0]} alt="조치 후" className="w-full h-full object-contain" />
                      ) : selectedActionDetail.actionPhotos && selectedActionDetail.actionPhotos.length > 0 ? (
                        <PhotoImage photo={selectedActionDetail.actionPhotos[0]} alt="조치 후" className="w-full h-full object-contain" />
                      ) : (
                        <span className="text-slate-400 italic">사진 없음</span>
                      )}
                    </div>
                  </div>
                </div>
              </div>

            </div>

            {/* 모달 푸터 */}
            <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex justify-end">
              <button
                type="button"
                onClick={() => setSelectedActionDetail(null)}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-900 text-white rounded-xl font-bold text-xs transition"
              >
                닫기
              </button>
            </div>

          </div>
        </div>
      )}

    </div>
  );
}
