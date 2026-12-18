/**
 * @file ExecutiveQuarterlyReport.tsx
 * @description SAFETY GUARDIANS "전체 사업장 분기 점검결과 경영진 보고서" 메인 인터페이스 컴포넌트입니다.
 *              - 분기별(연도, 분기 선택) 점검 결과를 자동 집계하여 경영진에게 제공
 *              - 점검 수행현황, 평균점수, 등급분포, 사업장별 점수 막대그래프, 전분기 증감, 취약분야,
 *                반복/다빈도 지적사항, 중대위험, 개선조치 현황, 사업장별 세부결과, 경영진 요청사항을 일목요연하게 표시
 *              - 화면 미리보기 및 A4 인쇄 / PDF 출력 기능 완비
 *              - 모든 함수는 상세 docstring과 logger 호출을 포함합니다.
 */

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { 
  Printer, 
  FileSpreadsheet, 
  RefreshCw, 
  Calendar, 
  Building2, 
  AlertTriangle, 
  CheckCircle2, 
  TrendingUp, 
  TrendingDown, 
  BarChart3, 
  Table as TableIcon, 
  ShieldAlert, 
  Sparkles, 
  Eye, 
  SlidersHorizontal, 
  Layers, 
  Clock, 
  Info,
  ChevronRight,
  Filter,
  CheckSquare
} from 'lucide-react';
import { CurrentUser, InspectionRecord, ImprovementAction } from '../../types';
import { db } from '../../utils/firebase';
import { syncActionsFromRemote, getSavedActions } from '../../utils/improvementSync';
import { logFunctionCall, logEvent } from '../../utils/logger';
import { isUserAdmin } from '../../utils/authHelper';
import { 
  generateQuarterlyExecutiveReportData, 
  exportQuarterlyReportToCsv,
  ExecutiveQuarterlyReportData,
  parseYearQuarter
} from '../../utils/quarterlyReportUtils';
import QuarterlyReportPrintView from './QuarterlyReportPrintView';
import WorkplaceScoreBarChart from './WorkplaceScoreBarChart';
import ChecklistItemExcelPanel from './ChecklistItemExcelPanel';

export interface ExecutiveQuarterlyReportProps {
  /** 현재 로그인한 사용자 세션 */
  currentUser: CurrentUser | null;
  /** 부모로부터 전달받은 전체 점검 기록(요약본) 배열 */
  inspections?: InspectionRecord[];
  /** 특정 점검 상세로 이동하는 콜백 (선택) */
  onNavigateToInspection?: (inspectionId: string) => void;
  /** 개선조치 관리 화면으로 이동하는 콜백 (선택) */
  onNavigateToActions?: () => void;
}

/**
 * 전체 사업장 분기 점검결과 경영진 보고서 메인 컴포넌트
 */
export default function ExecutiveQuarterlyReport({
  currentUser,
  inspections = [],
  onNavigateToInspection,
  onNavigateToActions
}: ExecutiveQuarterlyReportProps): React.JSX.Element {
  logFunctionCall('ExecutiveQuarterlyReport.Render', {
    userId: currentUser?.id,
    role: currentUser?.role,
    inspectionCount: inspections.length
  });

  // 1. 현재 일자 기준 기본 연도 및 분기 산출
  const currentYear = new Date().getFullYear();
  const currentQuarter = Math.ceil((new Date().getMonth() + 1) / 3);

  const [selectedYear, setSelectedYear] = useState<number>(currentYear);
  const [selectedQuarter, setSelectedQuarter] = useState<number>(currentQuarter);
  const [activeViewMode, setActiveViewMode] = useState<'DASHBOARD' | 'PRINT_PREVIEW'>('DASHBOARD');
  const [activeTab, setActiveTab] = useState<'SUMMARY' | 'SCORES_CHART' | 'ANALYSIS' | 'ACTIONS' | 'DETAILS'>('SUMMARY');
  
  // 개선조치 데이터 및 로딩 상태
  const [actions, setActions] = useState<ImprovementAction[]>([]);
  const [loadingActions, setLoadingActions] = useState<boolean>(false);
  const [refreshing, setRefreshing] = useState<boolean>(false);

  // 인쇄 및 보고서 커스텀 옵션 상태
  const [reportTitle, setReportTitle] = useState<string>('');
  const [executiveRemarks, setExecutiveRemarks] = useState<string>(
    '1. 미흡 등급 사업장(70점 미만) 및 중대위험 미조치 사업장에 대한 특별 현장지도 및 30일 이내 개선이행 완료 점검 실시\n2. 취약분야 [위험요인 파악 및 통제] 대상 전사 표준 안전작업절차(SOP) 재교육 및 관리감독자 순회점검 강화\n3. 2분기 연속 반복 지적 사업장에 대한 원인 분석 및 개선 대책 수립 보고 요망'
  );
  const [showApprovalBox, setShowApprovalBox] = useState<boolean>(true);
  const [includeWorkplaceDetails, setIncludeWorkplaceDetails] = useState<boolean>(true);
  const [includeDefectFindings, setIncludeDefectFindings] = useState<boolean>(true);
  const [showOptionsDrawer, setShowOptionsDrawer] = useState<boolean>(false);
  const [showChecklistExcel, setShowChecklistExcel] = useState(false);

  // 지원하는 연도 목록 (최근 3개년)
  const availableYears = useMemo(() => [currentYear, currentYear - 1, currentYear - 2], [currentYear]);

  /**
   * 개선조치 데이터를 로드합니다 (로컬 캐시 우선, 필요시 원격 동기화).
   */
  const loadActions = useCallback(async (forceRemote: boolean = false) => {
    logFunctionCall('ExecutiveQuarterlyReport.loadActions', { forceRemote });
    if (forceRemote) setRefreshing(true);
    else setLoadingActions(true);

    try {
      const result = await syncActionsFromRemote(db, forceRemote, 'admin_all');
      setActions(result || []);
    } catch (err) {
      console.warn('[QUARTERLY_REPORT] Falling back to local actions:', err);
      const fallback = getSavedActions('admin_all');
      setActions(fallback || []);
    } finally {
      setLoadingActions(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadActions(false);
  }, [loadActions]);

  // 분기 경영진 보고서 종합 데이터 연산
  const reportData: ExecutiveQuarterlyReportData = useMemo(() => {
    logFunctionCall('ExecutiveQuarterlyReport.generateReportData', {
      selectedYear,
      selectedQuarter,
      inspectionsLength: inspections.length,
      actionsLength: actions.length
    });

    return generateQuarterlyExecutiveReportData(
      inspections,
      actions,
      selectedYear,
      selectedQuarter
    );
  }, [inspections, actions, selectedYear, selectedQuarter]);

  // 보고서 제목 자동 기본값 지정
  const effectiveReportTitle = reportTitle || `${reportData.quarterLabel} 전체 사업장 안전보건 점검결과 경영진 보고서`;

  /**
   * CSV 파일 다운로드 핸들러
   */
  const handleExportCsv = () => {
    logFunctionCall('ExecutiveQuarterlyReport.handleExportCsv');
    logEvent('QUARTERLY_REPORT_EXPORT_CSV', `Exported CSV for ${reportData.quarterLabel}`);

    const csvContent = exportQuarterlyReportToCsv(reportData);
    const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `${reportData.quarterLabel}_안전보건점검결과_경영진보고서.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  /**
   * 브라우저 인쇄 실행 핸들러
   */
  const handleTriggerPrint = () => {
    logFunctionCall('ExecutiveQuarterlyReport.handleTriggerPrint');
    logEvent('QUARTERLY_REPORT_PRINT_TRIGGERED', `Printed report for ${reportData.quarterLabel}`);
    
    // 인쇄 전 미리보기 뷰로 자동 전환 후 인쇄 대화상자 호출
    setActiveViewMode('PRINT_PREVIEW');
    setTimeout(() => {
      window.print();
    }, 300);
  };

  // 사업장 사용자 등 비관리자 접근 시 안전 방어 화면 반환
  if (!isUserAdmin(currentUser)) {
    return (
      <div className="p-12 text-center bg-white rounded-xl border border-slate-200 max-w-lg mx-auto my-12 shadow-xs" id="executive-report-unauthorized">
        <ShieldAlert className="w-12 h-12 text-rose-500 mx-auto mb-3" />
        <h3 className="text-lg font-bold text-slate-800">접근 권한이 없습니다</h3>
        <p className="text-sm text-slate-500 mt-2 leading-relaxed">
          분기 점검결과 보고서는 전사 관리자(Admin) 전용 기능입니다.<br />
          내 사업장 현황 또는 점검 결과 메뉴를 이용해 주시기 바랍니다.
        </p>
      </div>
    );
  }

  return (
    <div className="w-full space-y-6 animate-fade-in text-slate-800 pb-16">
      
      {/* 1. 상단 컨트롤 바 (연도/분기 선택, 뷰 모드 전환, CSV/인쇄 버튼) */}
      <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-xs flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4 print:hidden">
        
        {/* 좌측: 타이틀 및 연도/분기 선택 */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <div className="w-10 h-10 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-700 font-bold shadow-3xs">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-black text-slate-900 tracking-tight flex items-center gap-2">
                <span>분기 점검결과 경영진 보고서</span>
                <span className="text-[10px] font-extrabold bg-indigo-100 text-indigo-800 px-2 py-0.5 rounded-full border border-indigo-200">
                  {reportData.quarterLabel}
                </span>
              </h2>
              <p className="text-xs text-slate-500 font-medium mt-0.5">
                전체 29개 사업장의 정기 안전점검 결과를 종합 분석하여 경영진 보고용 지표를 제공합니다.
              </p>
            </div>
          </div>

          <div className="h-6 w-px bg-slate-200 hidden sm:block mx-1"></div>

          {/* 연도 및 분기 셀렉터 */}
          <div className="flex items-center gap-2 bg-slate-50 p-1 rounded-xl border border-slate-200">
            <select
              value={selectedYear}
              onChange={(e) => {
                const yr = Number(e.target.value);
                logFunctionCall('ExecutiveQuarterlyReport.changeYear', { year: yr });
                setSelectedYear(yr);
              }}
              className="text-xs font-bold bg-white text-slate-800 border border-slate-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
            >
              {availableYears.map(yr => (
                <option key={yr} value={yr}>{yr}년</option>
              ))}
            </select>

            <div className="flex items-center gap-1">
              {[1, 2, 3, 4].map(q => (
                <button
                  key={q}
                  type="button"
                  onClick={() => {
                    logFunctionCall('ExecutiveQuarterlyReport.changeQuarter', { quarter: q });
                    setSelectedQuarter(q);
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-black transition cursor-pointer ${
                    selectedQuarter === q
                      ? 'bg-indigo-600 text-white shadow-3xs'
                      : 'text-slate-600 hover:bg-slate-200/60'
                  }`}
                >
                  {q}분기
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* 우측: 뷰 모드 전환 & 액션 버튼들 */}
        <div className="flex flex-wrap items-center gap-2.5 w-full lg:w-auto justify-end">
          
          {/* 뷰 모드 스위치 */}
          <div className="bg-slate-100 p-1 rounded-xl flex items-center gap-1 border border-slate-200">
            <button
              type="button"
              onClick={() => setActiveViewMode('DASHBOARD')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                activeViewMode === 'DASHBOARD'
                  ? 'bg-white text-indigo-700 shadow-3xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              <span>화면 미리보기</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveViewMode('PRINT_PREVIEW')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                activeViewMode === 'PRINT_PREVIEW'
                  ? 'bg-white text-indigo-700 shadow-3xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Printer className="w-3.5 h-3.5" />
              <span>A4 인쇄 뷰</span>
            </button>
          </div>

          {/* 설정 드로어 열기 */}
          <button
            type="button"
            onClick={() => setShowOptionsDrawer(!showOptionsDrawer)}
            className={`p-2 rounded-xl border text-xs font-bold transition cursor-pointer flex items-center gap-1.5 ${
              showOptionsDrawer 
                ? 'bg-indigo-50 border-indigo-300 text-indigo-700' 
                : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
            title="보고서 인쇄 및 결재 옵션 설정"
          >
            <SlidersHorizontal className="w-4 h-4" />
            <span className="hidden sm:inline">보고서 옵션</span>
          </button>

          {/* 새로고침 */}
          <button
            type="button"
            onClick={() => loadActions(true)}
            disabled={refreshing}
            className="p-2 rounded-xl bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-bold transition cursor-pointer disabled:opacity-50"
            title="데이터 새로고침"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin text-indigo-600' : ''}`} />
          </button>

          <button type="button" onClick={() => setShowChecklistExcel(v => !v)}
            className="flex items-center gap-1.5 px-3 py-2 bg-emerald-50 border border-emerald-300 hover:bg-emerald-100 text-emerald-800 rounded-xl text-xs font-black transition cursor-pointer">
            <FileSpreadsheet className="w-4 h-4" />
            <span>체크리스트 항목별 엑셀</span>
          </button>

          {/* CSV 내보내기 */}
          <button
            type="button"
            onClick={handleExportCsv}
            className="flex items-center gap-1.5 px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-black shadow-3xs transition cursor-pointer"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>CSV 저장</span>
          </button>

          {/* 인쇄 및 PDF 저장 */}
          <button
            type="button"
            onClick={handleTriggerPrint}
            className="flex items-center gap-1.5 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-black shadow-xs transition cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            <span>A4 출력 / PDF 저장</span>
          </button>
        </div>
      </div>

      {showChecklistExcel && (
        <ChecklistItemExcelPanel key={String(currentUser?.id)+'_'+selectedYear+'_'+selectedQuarter}
          currentUser={currentUser} inspections={inspections} year={selectedYear} quarter={selectedQuarter}
          onClose={() => setShowChecklistExcel(false)} />
      )}

      {/* 2. 보고서 인쇄 커스텀 옵션 드로어/패널 (접이식) */}
      {showOptionsDrawer && (
        <div className="bg-slate-50 border border-slate-200 rounded-2xl p-5 animate-fade-in text-left space-y-4 print:hidden">
          <div className="flex items-center justify-between border-b border-slate-200 pb-2">
            <h3 className="text-xs font-black text-slate-900 flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-indigo-600" />
              <span>보고서 지면 출력 및 결재 설정</span>
            </h3>
            <span className="text-[10px] text-slate-500">인쇄 시 적용되는 실시간 서식 옵션입니다.</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            {/* 좌측: 보고서 제목 및 체크박스 옵션 */}
            <div className="space-y-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  보고서 표제명 (지면 제목)
                </label>
                <input
                  type="text"
                  value={reportTitle}
                  placeholder={`${reportData.quarterLabel} 전체 사업장 안전보건 점검결과 경영진 보고서`}
                  onChange={(e) => setReportTitle(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="space-y-2 pt-1">
                <label className="flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showApprovalBox}
                    onChange={(e) => setShowApprovalBox(e.target.checked)}
                    className="w-4 h-4 text-indigo-600 rounded border-slate-300 focus:ring-indigo-500"
                  />
                  <span>지면 상단 결재란(작성, 검토, 승인) 표시</span>
                </label>

                <label className="flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeWorkplaceDetails}
                    onChange={(e) => setIncludeWorkplaceDetails(e.target.checked)}
                    className="w-4 h-4 text-indigo-600 rounded border-slate-300 focus:ring-indigo-500"
                  />
                  <span>사업장별 세부 결과 부록(Page 4+) 포함</span>
                </label>

                <label className="flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeDefectFindings}
                    onChange={(e) => setIncludeDefectFindings(e.target.checked)}
                    className="w-4 h-4 text-indigo-600 rounded border-slate-300 focus:ring-indigo-500"
                  />
                  <span>공통 결함 지적사항 TOP10 및 반복지적 목록 포함</span>
                </label>
              </div>
            </div>

            {/* 우측: 경영진 중점 지시 및 검토 요청사항 작성 */}
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                경영진 중점 지시 및 검토 요청사항 (보고서 1페이지 하단에 반영)
              </label>
              <textarea
                rows={4}
                value={executiveRemarks}
                onChange={(e) => setExecutiveRemarks(e.target.value)}
                placeholder="경영진 보고 시 강조할 중점 지시사항 및 차기 분기 대책을 입력하세요."
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500 leading-relaxed"
              />
            </div>
          </div>
        </div>
      )}

      {/* 3. 모드 분기: PRINT_PREVIEW 인 경우 지면 A4 뷰 표시 */}
      {activeViewMode === 'PRINT_PREVIEW' ? (
        <div className="bg-slate-100 p-4 md:p-8 rounded-2xl border border-slate-200 shadow-inner overflow-x-auto">
          <div className="max-w-[210mm] mx-auto bg-white shadow-2xl rounded-sm p-4 md:p-8">
            <QuarterlyReportPrintView
              data={reportData}
              reportTitle={effectiveReportTitle}
              executiveRemarks={executiveRemarks}
              showApprovalBox={showApprovalBox}
              includeWorkplaceDetails={includeWorkplaceDetails}
              includeDefectFindings={includeDefectFindings}
            />
          </div>
        </div>
      ) : (
        /* 4. DASHBOARD 뷰: 탭 네비게이션 및 반응형 카드 레이아웃 */
        <div className="space-y-6">
          
          {/* A. 5대 핵심 KPI 카드 영역 */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
            {/* 카드 1: 점검 완료율 */}
            <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-3xs text-left">
              <div className="flex items-center justify-between text-slate-500 mb-1">
                <span className="text-[11px] font-bold">점검 완료율</span>
                <Building2 className="w-4 h-4 text-indigo-500" />
              </div>
              <div className="flex items-baseline gap-1.5 mt-1">
                <span className="text-2xl font-black text-slate-900">{reportData.kpis.completionRate}%</span>
                <span className="text-xs font-bold text-slate-500">({reportData.kpis.completedWorkplaces}/{reportData.kpis.targetWorkplaces})</span>
              </div>
              <span className="text-[10px] text-slate-400 font-semibold mt-1 block">
                전체 {reportData.kpis.totalWorkplaces}개 사업장 중
              </span>
            </div>

            {/* 카드 2: 전사 평균점수 */}
            <div className="bg-white p-4 rounded-2xl border border-indigo-200 shadow-3xs text-left bg-gradient-to-br from-white to-indigo-50/30">
              <div className="flex items-center justify-between text-indigo-600 mb-1">
                <span className="text-[11px] font-black">전사 평균점수</span>
                <BarChart3 className="w-4 h-4 text-indigo-600" />
              </div>
              <div className="flex items-baseline gap-2 mt-1">
                <span className="text-2xl font-black text-indigo-950">{reportData.kpis.averageScore}점</span>
                {reportData.kpis.averageScoreVariance !== null && (
                  <span className={`text-xs font-black flex items-center gap-0.5 ${
                    reportData.kpis.averageScoreVariance >= 0 ? 'text-blue-600' : 'text-rose-600'
                  }`}>
                    {reportData.kpis.averageScoreVariance >= 0 ? <TrendingUp className="w-3.5 h-3.5" /> : <TrendingDown className="w-3.5 h-3.5" />}
                    {reportData.kpis.averageScoreVariance >= 0 ? `+${reportData.kpis.averageScoreVariance}` : reportData.kpis.averageScoreVariance}점
                  </span>
                )}
              </div>
              <span className="text-[10px] text-slate-500 font-semibold mt-1 block">
                전분기: {reportData.kpis.prevAverageScore !== null ? `${reportData.kpis.prevAverageScore}점` : '-'}
              </span>
            </div>

            {/* 카드 3: 안전등급 분포 */}
            <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-3xs text-left">
              <div className="flex items-center justify-between text-slate-500 mb-1">
                <span className="text-[11px] font-bold">안전등급 분포</span>
                <Sparkles className="w-4 h-4 text-amber-500" />
              </div>
              <div className="flex items-center gap-2 mt-1 text-xs font-black">
                <span className="text-blue-600">우수 {reportData.kpis.excellentCount}</span>
                <span className="text-slate-300">/</span>
                <span className="text-amber-600">보통 {reportData.kpis.normalCount}</span>
                <span className="text-slate-300">/</span>
                <span className="text-rose-600">미흡 {reportData.kpis.poorCount}</span>
              </div>
              <span className="text-[10px] text-slate-400 font-semibold mt-1 block">
                미실시 {reportData.kpis.uninspectedCount}개소
              </span>
            </div>

            {/* 카드 4: 중대위험 발생 */}
            <div className="bg-white p-4 rounded-2xl border border-rose-200 shadow-3xs text-left bg-rose-50/20">
              <div className="flex items-center justify-between text-rose-600 mb-1">
                <span className="text-[11px] font-black">중대위험 발생</span>
                <AlertTriangle className="w-4 h-4 text-rose-600" />
              </div>
              <div className="flex items-baseline gap-2 mt-1">
                <span className="text-2xl font-black text-rose-700">{reportData.kpis.criticalFindingSum}건</span>
                {reportData.kpis.unresolvedCriticalSum > 0 && (
                  <span className="text-xs font-black text-rose-600 bg-rose-100 px-1.5 py-0.5 rounded-md">
                    미조치 {reportData.kpis.unresolvedCriticalSum}건
                  </span>
                )}
              </div>
              <span className="text-[10px] text-rose-600 font-semibold mt-1 block">
                긴급 조치 요구 사업장
              </span>
            </div>

            {/* 카드 5: 개선조치 완료율 */}
            <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-3xs text-left col-span-2 lg:col-span-1">
              <div className="flex items-center justify-between text-slate-500 mb-1">
                <span className="text-[11px] font-bold">개선조치 이행률</span>
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              </div>
              <div className="flex items-baseline gap-1.5 mt-1">
                <span className="text-2xl font-black text-emerald-700">{reportData.kpis.actionCompletionRate}%</span>
                <span className="text-xs font-bold text-slate-500">({reportData.kpis.completedActions}/{reportData.kpis.totalActionRequests})</span>
              </div>
              <span className="text-[10px] text-amber-600 font-bold mt-1 block">
                기한초과 {reportData.kpis.overdueActions}건
              </span>
            </div>
          </div>

          {/* B. 대시보드 탭 스위처 */}
          <div className="border-b border-slate-200 flex items-center gap-2 overflow-x-auto pb-1">
            {[
              { id: 'SUMMARY', label: '종합 평가 및 현황', icon: ShieldAlert },
              { id: 'SCORES_CHART', label: '사업장별 점수 및 순위', icon: BarChart3 },
              { id: 'ANALYSIS', label: '취약분야 & 지적사항', icon: AlertTriangle },
              { id: 'ACTIONS', label: '개선조치 연계 현황', icon: CheckSquare },
              { id: 'DETAILS', label: '사업장별 세부결과', icon: Building2 }
            ].map(tab => {
              const IconComp = tab.icon;
              const isSelected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    logFunctionCall('ExecutiveQuarterlyReport.switchTab', { tab: tab.id });
                    setActiveTab(tab.id as any);
                  }}
                  className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-black transition whitespace-nowrap cursor-pointer ${
                    isSelected
                      ? 'bg-indigo-600 text-white shadow-3xs'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <IconComp className="w-4 h-4" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* C. 탭별 상세 본문 */}

          {/* 탭 1: 종합 평가 및 현황 */}
          {activeTab === 'SUMMARY' && (
            <div className="space-y-6">
              
              {/* 자동 브리핑 요약문 */}
              <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-3xs text-left">
                <div className="flex items-center gap-2 mb-2 text-indigo-700 font-bold text-xs">
                  <Sparkles className="w-4 h-4" />
                  <span>경영진 종합 브리핑 요약</span>
                </div>
                <p className="text-sm text-slate-800 leading-relaxed font-semibold">
                  {reportData.briefingText}
                </p>
              </div>

              {/* 등급 분포 및 대분류별 득점률 그리드 */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                
                {/* 등급 분포 카드 */}
                <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-3xs text-left">
                  <h3 className="text-sm font-black text-slate-900 mb-3 flex items-center justify-between">
                    <span>안전등급별 사업장 분포</span>
                    <span className="text-xs text-slate-400 font-normal">완료 {reportData.kpis.completedWorkplaces}개소 기준</span>
                  </h3>

                  <div className="space-y-3">
                    {/* 우수 */}
                    <div className="p-3 rounded-xl bg-blue-50/60 border border-blue-100 flex items-center justify-between">
                      <div className="flex items-center gap-2.5">
                        <span className="w-3 h-3 rounded-full bg-blue-600"></span>
                        <div>
                          <strong className="text-xs font-black text-blue-900">우수 (85점 이상)</strong>
                          <p className="text-[10px] text-blue-700">체계 구축 및 현장 관리 우수 사업장</p>
                        </div>
                      </div>
                      <span className="text-base font-black text-blue-950">{reportData.kpis.excellentCount}개소</span>
                    </div>

                    {/* 보통 */}
                    <div className="p-3 rounded-xl bg-amber-50/60 border border-amber-100 flex items-center justify-between">
                      <div className="flex items-center gap-2.5">
                        <span className="w-3 h-3 rounded-full bg-amber-500"></span>
                        <div>
                          <strong className="text-xs font-black text-amber-900">보통 (70 ~ 84점)</strong>
                          <p className="text-[10px] text-amber-700">일부 보완 및 지속 관리 필요 사업장</p>
                        </div>
                      </div>
                      <span className="text-base font-black text-amber-950">{reportData.kpis.normalCount}개소</span>
                    </div>

                    {/* 미흡 */}
                    <div className="p-3 rounded-xl bg-rose-50/60 border border-rose-100 flex items-center justify-between">
                      <div className="flex items-center gap-2.5">
                        <span className="w-3 h-3 rounded-full bg-rose-500"></span>
                        <div>
                          <strong className="text-xs font-black text-rose-900">미흡 (70점 미만 / 강등)</strong>
                          <p className="text-[10px] text-rose-700">중대위험 발생 또는 평가 미달 사업장</p>
                        </div>
                      </div>
                      <span className="text-base font-black text-rose-950">{reportData.kpis.poorCount}개소</span>
                    </div>
                  </div>
                </div>

                {/* 대분류별 득점률 카드 */}
                <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-3xs text-left">
                  <h3 className="text-sm font-black text-slate-900 mb-3 flex items-center justify-between">
                    <span>대분류별 전사 평균 득점률</span>
                    <span className="text-xs text-slate-400 font-normal">3대 평가영역 집계</span>
                  </h3>

                  <div className="space-y-3">
                    {reportData.categoryAggregates.map(cat => (
                      <div key={cat.key} className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                        <div className="flex items-center justify-between mb-1.5">
                          <strong className="text-xs font-black text-slate-800">{cat.label}</strong>
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-black text-indigo-700">{cat.averageRate}%</span>
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              cat.status === '양호' ? 'bg-blue-100 text-blue-800' : cat.status === '보통' ? 'bg-amber-100 text-amber-800' : 'bg-rose-100 text-rose-800'
                            }`}>
                              {cat.status}
                            </span>
                          </div>
                        </div>

                        {/* 프로그레스 바 */}
                        <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden mb-1">
                          <div 
                            className={`h-full rounded-full transition-all duration-500 ${
                              cat.status === '양호' ? 'bg-blue-600' : cat.status === '보통' ? 'bg-amber-500' : 'bg-rose-500'
                            }`}
                            style={{ width: `${Math.min(100, Math.max(5, cat.averageRate))}%` }}
                          />
                        </div>

                        <div className="flex items-center justify-between text-[10px] text-slate-500 font-semibold">
                          <span>취약 사업장(70% 미만): <strong className="text-rose-600 font-bold">{cat.weakWorkplaceCount}개소</strong></span>
                          <span>총 획득/만점: {cat.earnedSum}점 / {cat.maxSum}점</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* 최근 4개 분기 전사 추이 */}
              <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-3xs text-left">
                <h3 className="text-sm font-black text-slate-900 mb-3 flex items-center justify-between">
                  <span>최근 분기별 전사 평균점수 추이</span>
                  <span className="text-xs text-slate-500 font-normal">기준 분기 및 이전 분기 비교</span>
                </h3>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {reportData.trend4Quarters.map(t => (
                    <div key={t.quarterKey} className="p-4 rounded-xl border border-slate-200 bg-slate-50/60 flex items-center justify-between">
                      <div>
                        <strong className="text-xs font-black text-slate-800 block">{t.quarterLabel}</strong>
                        <span className="text-[10px] text-slate-500">완료 {t.inspectedCount}개소 (우수 {t.excellentCount}/미흡 {t.poorCount})</span>
                      </div>
                      <div className="text-right">
                        <span className="text-xl font-black text-indigo-900 block">{t.averageScore}점</span>
                        <span className="text-[10px] text-emerald-600 font-bold">완료율 {t.completionRate}%</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* 탭 2: 사업장별 점수 및 순위 (막대그래프 & 종합 순위표) */}
          {activeTab === 'SCORES_CHART' && (
            <div className="space-y-6">
              
              {/* 점수 막대그래프 컴포넌트 */}
              <WorkplaceScoreBarChart
                items={reportData.workplaceResults.map(r => ({
                  workplaceId: r.workplaceId,
                  workplaceName: r.workplaceName,
                  region: r.region,
                  industry: r.industry,
                  currentScore: r.currentScore ?? 0,
                  prevScore: r.prevScore,
                  variance: r.variance,
                  trend: r.trend,
                  grade: r.gradeLabel === '우수' ? '우수' : r.gradeLabel === '미흡' ? '미흡' : '보통',
                  letterGrade: r.finalGrade === 'excellent' ? 'S' : r.finalGrade === 'poor' ? 'D' : 'B',
                  colorHex: r.finalGrade === 'excellent' ? '#2563eb' : r.finalGrade === 'poor' ? '#ef4444' : '#f59e0b',
                  bgClass: r.finalGrade === 'excellent' ? 'bg-blue-600' : r.finalGrade === 'poor' ? 'bg-rose-600' : 'bg-amber-500',
                  textClass: r.finalGrade === 'excellent' ? 'text-blue-700' : r.finalGrade === 'poor' ? 'text-rose-700' : 'text-amber-700',
                  badgeClass: r.finalGrade === 'excellent' ? 'bg-blue-50 text-blue-700 border-blue-200' : r.finalGrade === 'poor' ? 'bg-rose-50 text-rose-700 border-rose-200' : 'bg-amber-50 text-amber-700 border-amber-200',
                  inspectionDate: r.inspectionDate,
                  quarter: reportData.quarterLabel,
                  inspectionId: r.inspectionId
                }))}
                periodTitle={reportData.quarterLabel}
                title="사업장별 점검점수 현황 (최고 득점 → 최저 득점)"
                subtitle="점수가 높은 사업장이 왼쪽에 위치하며, 막대 상단에 실제 획득 점수가 표시됩니다."
                showTable={true}
              />
            </div>
          )}

          {/* 탭 3: 취약분야 & 지적사항 */}
          {activeTab === 'ANALYSIS' && (
            <div className="space-y-6">
              
              {/* 공통 다빈도 결함 TOP 10 */}
              <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-3xs text-left">
                <h3 className="text-sm font-black text-slate-900 mb-3 flex items-center justify-between">
                  <span className="flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-500" />
                    <span>전체 사업장 공통 다빈도 지적사항 TOP 10</span>
                  </span>
                  <span className="text-xs text-slate-500 font-normal">가장 많은 사업장에서 지적된 항목</span>
                </h3>

                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 font-black text-slate-700">
                        <th className="py-2.5 px-3 w-12 text-center">순위</th>
                        <th className="py-2.5 px-3 w-28">평가분야</th>
                        <th className="py-2.5 px-3">지적 항목 및 결함 내용</th>
                        <th className="py-2.5 px-3 w-20 text-center">위험도</th>
                        <th className="py-2.5 px-3 w-28 text-center">지적 사업장수</th>
                        <th className="py-2.5 px-3 w-24 text-center">총 발생건수</th>
                        <th className="py-2.5 px-3">주요 사업장</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {reportData.defectTop10.length > 0 ? (
                        reportData.defectTop10.map((df, idx) => (
                          <tr key={df.questionId} className="hover:bg-slate-50/80">
                            <td className="py-2 px-3 text-center font-bold text-slate-600">{idx + 1}</td>
                            <td className="py-2 px-3 font-semibold text-slate-600">{df.division}</td>
                            <td className="py-2 px-3 font-bold text-slate-900">{df.questionTitle}</td>
                            <td className="py-2 px-3 text-center">
                              <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                df.severity === '중대위험' ? 'bg-rose-100 text-rose-800' : 'bg-amber-100 text-amber-800'
                              }`}>
                                {df.severity}
                              </span>
                            </td>
                            <td className="py-2 px-3 text-center font-black text-rose-700">{df.workplaceCount}개소</td>
                            <td className="py-2 px-3 text-center font-bold text-slate-700">{df.totalOccurrenceCount}건</td>
                            <td className="py-2 px-3 text-[11px] text-slate-500 truncate max-w-[200px]">
                              {df.workplaceNames.join(', ')}
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td colSpan={7} className="py-8 text-center text-slate-400">
                            등록된 다빈도 결함 지적사항이 없습니다.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* 2분기 연속 반복 지적 & 전분기 대비 개선/하락 그리드 */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                
                {/* 2분기 연속 반복 지적 */}
                <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-3xs text-left">
                  <h3 className="text-sm font-black text-slate-900 mb-3 flex items-center justify-between">
                    <span className="flex items-center gap-2">
                      <Clock className="w-4 h-4 text-rose-500" />
                      <span>2분기 연속 반복 지적 사업장</span>
                    </span>
                    <span className="text-xs text-rose-600 font-bold">{reportData.recurringDefects.length}건 발생</span>
                  </h3>

                  <div className="space-y-2.5 max-h-[300px] overflow-y-auto">
                    {reportData.recurringDefects.length > 0 ? (
                      reportData.recurringDefects.map((rd, idx) => (
                        <div key={idx} className="p-3 rounded-xl bg-rose-50/40 border border-rose-100">
                          <div className="flex items-center justify-between mb-1">
                            <strong className="text-xs font-black text-slate-900">{rd.workplaceName}</strong>
                            <span className="text-[10px] font-black px-1.5 py-0.5 rounded-full bg-rose-200 text-rose-900">
                              2분기 연속 미개선
                            </span>
                          </div>
                          <p className="text-[11px] font-semibold text-rose-900">
                            [{rd.division}] {rd.questionTitle}
                          </p>
                        </div>
                      ))
                    ) : (
                      <p className="text-xs text-slate-400 py-6 text-center">
                        2분기 연속 반복 지적된 미개선 사업장이 없습니다.
                      </p>
                    )}
                  </div>
                </div>

                {/* 점수 개선 TOP5 & 점수 하락 사업장 */}
                <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-3xs text-left space-y-4">
                  
                  {/* 개선 우수 */}
                  <div>
                    <h4 className="text-xs font-black text-blue-900 mb-2 flex items-center gap-1.5">
                      <TrendingUp className="w-4 h-4 text-blue-600" />
                      <span>전분기 대비 점수 개선 우수 사업장 TOP 5</span>
                    </h4>
                    <div className="space-y-1.5">
                      {reportData.topImproved.length > 0 ? (
                        reportData.topImproved.map(ti => (
                          <div key={ti.workplaceId} className="flex items-center justify-between p-2 rounded-lg bg-blue-50/50 text-xs">
                            <span className="font-bold text-slate-800">{ti.workplaceName}</span>
                            <div className="flex items-center gap-2">
                              <span className="text-slate-600 font-semibold">{ti.currentScore}점</span>
                              <span className="font-black text-blue-600 bg-blue-100 px-1.5 py-0.2 rounded-xs">
                                ▲+{ti.variance}점
                              </span>
                            </div>
                          </div>
                        ))
                      ) : (
                        <p className="text-[11px] text-slate-400">개선 사업장 집계 대기 중</p>
                      )}
                    </div>
                  </div>

                  {/* 점수 하락 */}
                  <div className="pt-2 border-t border-slate-100">
                    <h4 className="text-xs font-black text-rose-900 mb-2 flex items-center gap-1.5">
                      <TrendingDown className="w-4 h-4 text-rose-600" />
                      <span>전분기 대비 점수 하락 사업장</span>
                    </h4>
                    <div className="space-y-1.5">
                      {reportData.topDeclined.length > 0 ? (
                        reportData.topDeclined.map(td => (
                          <div key={td.workplaceId} className="flex items-center justify-between p-2 rounded-lg bg-rose-50/50 text-xs">
                            <span className="font-bold text-slate-800">{td.workplaceName}</span>
                            <div className="flex items-center gap-2">
                              <span className="text-slate-600 font-semibold">{td.currentScore}점</span>
                              <span className="font-black text-rose-600 bg-rose-100 px-1.5 py-0.2 rounded-xs">
                                ▼{td.variance}점
                              </span>
                            </div>
                          </div>
                        ))
                      ) : (
                        <p className="text-[11px] text-slate-400">점수 하락 사업장 없음</p>
                      )}
                    </div>
                  </div>

                </div>
              </div>
            </div>
          )}

          {/* 탭 4: 개선조치 연계 현황 */}
          {activeTab === 'ACTIONS' && (
            <div className="space-y-6">
              
              {/* 집중관리 사업장 목록 */}
              <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-3xs text-left">
                <h3 className="text-sm font-black text-slate-900 mb-3 flex items-center justify-between">
                  <span className="flex items-center gap-2">
                    <ShieldAlert className="w-4 h-4 text-rose-600" />
                    <span>경영진 핵심 집중관리 사업장 (Focus Workplaces)</span>
                  </span>
                  <span className="text-xs text-rose-600 font-bold">최대 5개소 추천</span>
                </h3>

                <div className="space-y-2.5">
                  {reportData.focusWorkplaces.length > 0 ? (
                    reportData.focusWorkplaces.map(fw => (
                      <div key={fw.workplaceId} className="p-3.5 rounded-xl border border-rose-200 bg-rose-50/30 flex flex-col md:flex-row items-start md:items-center justify-between gap-3">
                        <div>
                          <div className="flex items-center gap-2 mb-1">
                            <strong className="text-sm font-black text-slate-950">{fw.workplaceName}</strong>
                            <span className="text-xs font-bold text-rose-700 bg-rose-100 px-2 py-0.5 rounded-full">
                              {fw.gradeLabel} ({fw.currentScore !== null ? `${fw.currentScore}점` : '미실시'})
                            </span>
                            {fw.variance !== null && (
                              <span className={`text-xs font-bold ${fw.variance >= 0 ? 'text-blue-600' : 'text-rose-600'}`}>
                                전분기 대비 {fw.variance >= 0 ? `+${fw.variance}` : fw.variance}점
                              </span>
                            )}
                          </div>
                          <p className="text-xs font-semibold text-rose-900">
                            집중관리 사유: {fw.focusReason || '위험요인 미조치 및 평가점수 보완 필요'}
                          </p>
                        </div>

                        <div className="flex items-center gap-3 text-xs font-bold shrink-0">
                          <span className="text-slate-600">중대위험: <strong className="text-rose-600">{fw.criticalFindingCount}건</strong></span>
                          <span className="text-slate-600">개선 기한초과: <strong className="text-amber-600">{fw.actionStats.overdue}건</strong></span>
                        </div>
                      </div>
                    ))
                  ) : (
                    <p className="text-xs text-slate-400 py-6 text-center">
                      집중관리 대상으로 지정된 사업장이 없습니다.
                    </p>
                  )}
                </div>
              </div>

              {/* 사업장별 개선조치 이행 현황 표 */}
              <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-3xs text-left">
                <h3 className="text-sm font-black text-slate-900 mb-3 flex items-center justify-between">
                  <span>사업장별 점검 연계 개선조치 이행률</span>
                  <span className="text-xs text-slate-500 font-normal">점검결과 지적사항에 대한 시정조치 진척도</span>
                </h3>

                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 font-black text-slate-700">
                        <th className="py-2.5 px-3">사업장명</th>
                        <th className="py-2.5 px-3 text-center">점검점수</th>
                        <th className="py-2.5 px-3 text-center">요청 총건수</th>
                        <th className="py-2.5 px-3 text-center text-emerald-700">완료 건수</th>
                        <th className="py-2.5 px-3 text-center text-amber-700">진행/미완료</th>
                        <th className="py-2.5 px-3 text-center text-rose-700">기한초과</th>
                        <th className="py-2.5 px-3 text-center">이행완료율</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {reportData.workplaceResults.map(wp => (
                        <tr key={wp.workplaceId} className="hover:bg-slate-50/80">
                          <td className="py-2 px-3 font-bold text-slate-900">{wp.workplaceName}</td>
                          <td className="py-2 px-3 text-center font-bold">{wp.currentScore !== null ? `${wp.currentScore}점` : '-'}</td>
                          <td className="py-2 px-3 text-center font-bold text-slate-700">{wp.actionStats.total}건</td>
                          <td className="py-2 px-3 text-center font-bold text-emerald-700">{wp.actionStats.completed}건</td>
                          <td className="py-2 px-3 text-center font-bold text-amber-700">{wp.actionStats.pending}건</td>
                          <td className="py-2 px-3 text-center font-bold text-rose-700">
                            {wp.actionStats.overdue > 0 ? (
                              <span className="bg-rose-100 text-rose-800 px-1.5 py-0.5 rounded-full font-black">
                                {wp.actionStats.overdue}건
                              </span>
                            ) : '0건'}
                          </td>
                          <td className="py-2 px-3 text-center font-black">
                            <span className={wp.actionStats.completionRate >= 80 ? 'text-emerald-700' : 'text-rose-700'}>
                              {wp.actionStats.completionRate}%
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

            </div>
          )}

          {/* 탭 5: 사업장별 세부 결과 부록 */}
          {activeTab === 'DETAILS' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {reportData.workplaceResults.map(wp => (
                  <div key={wp.workplaceId} className="bg-white rounded-2xl p-5 border border-slate-200 shadow-3xs text-left space-y-3">
                    <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                      <div>
                        <strong className="text-sm font-black text-slate-950 block">{wp.workplaceName}</strong>
                        <span className="text-[11px] text-slate-500 font-semibold">{wp.region} · {wp.industry}</span>
                      </div>
                      <div className="text-right">
                        <span className="text-base font-black text-slate-900 block">{wp.currentScore !== null ? `${wp.currentScore}점` : '미실시'}</span>
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          wp.finalGrade === 'excellent' ? 'bg-blue-100 text-blue-800' : wp.finalGrade === 'poor' ? 'bg-rose-100 text-rose-800' : wp.finalGrade === 'notInspected' ? 'bg-slate-100 text-slate-600' : 'bg-amber-100 text-amber-800'
                        }`}>
                          {wp.gradeLabel}
                        </span>
                      </div>
                    </div>

                    {/* 대분류 득점 */}
                    {wp.categoryScores && (
                      <div className="grid grid-cols-3 gap-2 bg-slate-50 p-2 rounded-xl text-[11px]">
                        <div>
                          <span className="text-slate-400 block text-[10px]">체계구축</span>
                          <strong className="text-slate-800">{wp.categoryScores.safetyManagementSystem?.rate !== undefined ? `${wp.categoryScores.safetyManagementSystem?.rate}%` : '-'}</strong>
                        </div>
                        <div>
                          <span className="text-slate-400 block text-[10px]">위험파악·통제</span>
                          <strong className="text-slate-800">{wp.categoryScores.hazardIdentificationAndControl?.rate !== undefined ? `${wp.categoryScores.hazardIdentificationAndControl?.rate}%` : '-'}</strong>
                        </div>
                        <div>
                          <span className="text-slate-400 block text-[10px]">직책자평가</span>
                          <strong className="text-slate-800">{wp.categoryScores.safetyPolicyEvaluation?.rate !== undefined ? `${wp.categoryScores.safetyPolicyEvaluation?.rate}%` : '-'}</strong>
                        </div>
                      </div>
                    )}

                    {/* 지적사항 */}
                    {wp.defectFindings.length > 0 ? (
                      <div>
                        <span className="text-[11px] font-bold text-slate-700 block mb-1">
                          지적사항 ({wp.defectFindings.length}건):
                        </span>
                        <ul className="text-xs text-slate-600 space-y-1 list-disc list-inside">
                          {wp.defectFindings.slice(0, 3).map((df, idx) => (
                            <li key={idx} className="truncate">
                              <span className="font-bold text-slate-800">[{df.division || '현장'}]</span> {df.questionTitle || df.question}
                            </li>
                          ))}
                        </ul>
                        {wp.defectFindings.length > 3 && (
                          <span className="text-[10px] text-slate-400 mt-1 block">외 {wp.defectFindings.length - 3}건 추가 지적</span>
                        )}
                      </div>
                    ) : (
                      <p className="text-xs text-slate-400 italic">특이 지적사항 없음 (양호)</p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

        </div>
      )}

    </div>
  );
}
