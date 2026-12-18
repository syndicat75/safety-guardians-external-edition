/**
 * @file ImprovementReportPrintView.tsx
 * @description 안전보건 개선조치 이행현황에 대한 A4 규격 최적화 정형화 경영진 보고서 인쇄 및 뷰어 컴포넌트입니다.
 *              결재란(작성/검토/승인), 핵심 KPI 요약, 사업장별 집계표, 중점 관리 대상, 세부 개선내역 및 조치 전/후 사진 인쇄를 완벽 지원합니다.
 */

import CompanyLogo from '../branding/CompanyLogo';
import React from 'react';
import { ImprovementAction, CurrentUser } from '../../types';
import { 
  ImprovementKpis, 
  WorkplaceImprovementSummary, 
  DivisionImprovementSummary, 
  isActionCompleted, 
  isActionOverdue 
} from '../../utils/improvementReportUtils';
import { logFunctionCall } from '../../utils/logger';
import PhotoImage from '../PhotoImage';
import WorkplaceScoreBarChart from './WorkplaceScoreBarChart';
import { WorkplaceScoreItem } from '../../utils/workplaceScoreUtils';

export interface ImprovementReportPrintViewProps {
  /** 보고서 제목 */
  reportTitle: string;
  /** 조회 기간 문자열 */
  periodText: string;
  /** 대상 사업장명 */
  targetWorkplaceText: string;
  /** 핵심 KPI 통계 */
  kpis: ImprovementKpis;
  /** 사업장별 요약 집계 */
  workplaceSummaries: WorkplaceImprovementSummary[];
  /** 대분류별 요약 집계 */
  divisionSummaries: DivisionImprovementSummary[];
  /** 중점 관리 대상 목록 */
  highRiskActions: ImprovementAction[];
  /** 전체 세부 개선조치 목록 */
  detailedActions: ImprovementAction[];
  /** 사업장별 점검점수 목록 (선택) */
  scoreItems?: WorkplaceScoreItem[];
  /** 경영진 종합 총평/의견 */
  executiveRemarks: string;
  /** 보고서 출력 생성일시 문자열 */
  generatedAt: string;
  /** 결재란 표시 여부 */
  showApprovalBox: boolean;
  /** 세부 목록 내 사진 첨부 인쇄 여부 */
  showPhotos: boolean;
  /** 현재 사용자 정보 */
  currentUser?: CurrentUser | null;
}

/**
 * A4 정형 보고서 인쇄 뷰 컴포넌트
 */
export default function ImprovementReportPrintView({
  reportTitle,
  periodText,
  targetWorkplaceText,
  kpis,
  workplaceSummaries,
  divisionSummaries,
  highRiskActions,
  detailedActions,
  scoreItems,
  executiveRemarks,
  generatedAt,
  showApprovalBox,
  showPhotos,
  currentUser
}: ImprovementReportPrintViewProps): React.JSX.Element {
  logFunctionCall('ImprovementReportPrintView.Render', {
    detailedCount: detailedActions.length,
    scoreCount: scoreItems?.length || 0,
    showApprovalBox,
    showPhotos
  });

  return (
    <div 
      id="improvement-management-report-print-root" 
      className="bg-white text-slate-900 font-sans p-6 sm:p-10 max-w-[210mm] mx-auto print:max-w-none print:p-0 print:m-0 print:text-black shadow-lg print:shadow-none border border-slate-200 print:border-none rounded-2xl print:rounded-none"
    >
      {/* 인쇄 전용 글로벌 CSS 스타일 주입 */}
      <style dangerouslySetInnerHTML={{ __html: `
        @media print {
          @page {
            size: A4 portrait;
            margin: 12mm 10mm 12mm 10mm;
          }
          body {
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
            background-color: white !important;
          }
          .page-break {
            page-break-before: always;
            break-before: page;
          }
          .avoid-break {
            page-break-inside: avoid !important;
            break-inside: avoid !important;
          }
          tr {
            page-break-inside: avoid !important;
            break-inside: avoid !important;
          }
        }
      `}} />

      {/* ========================================================================= */}
      {/* [1] 보고서 최상단 헤더 및 결재란 */}
      {/* ========================================================================= */}
      <header className="border-b-2 border-slate-900 pb-5 mb-6 avoid-break">
        <div className="flex flex-col sm:flex-row items-start justify-between gap-4">
          
          {/* 좌측: 로고 및 타이틀 메타데이터 */}
          <div className="space-y-2 text-left flex-1 min-w-0">
            <div className="flex items-center gap-3">
              <CompanyLogo className="h-8 w-auto" />
              <span className="text-[11px] font-extrabold text-slate-500 uppercase tracking-widest print:text-slate-700">
                SAFETY GUARDIANS MANAGEMENT REPORT
              </span>
            </div>
            <h1 className="text-2xl sm:text-[26px] font-black text-slate-900 tracking-tight leading-tight">
              {reportTitle}
            </h1>
            <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-600 font-medium pt-1">
              <div><span className="text-slate-400 font-bold">보고기간:</span> <strong className="text-slate-800 font-bold">{periodText}</strong></div>
              <div><span className="text-slate-400 font-bold">대상사업장:</span> <strong className="text-slate-800 font-bold">{targetWorkplaceText}</strong></div>
              <div><span className="text-slate-400 font-bold">출력일시:</span> <span className="text-slate-700">{generatedAt}</span></div>
            </div>
          </div>

          {/* 우측: 정형 기업 결재란 (토글 가능) */}
          {showApprovalBox && (
            <div className="shrink-0 border border-slate-800 text-[11px] text-center bg-white">
              <div className="flex divide-x divide-slate-800">
                <div className="w-6 py-4 flex items-center justify-center font-bold bg-slate-100 text-slate-800 border-r border-slate-800 [writing-mode:vertical-rl] tracking-widest text-[10px]">
                  결재
                </div>
                <div className="w-18">
                  <div className="bg-slate-100 font-bold py-1 border-b border-slate-800 text-slate-700 text-[10.5px]">작성</div>
                  <div className="h-14 flex items-center justify-center text-slate-500 font-medium text-[11px]">
                    {currentUser?.name || '담당자'}
                  </div>
                </div>
                <div className="w-18">
                  <div className="bg-slate-100 font-bold py-1 border-b border-slate-800 text-slate-700 text-[10.5px]">검토</div>
                  <div className="h-14 flex items-center justify-center text-slate-400 font-medium text-[11px]">
                    (서명)
                  </div>
                </div>
                <div className="w-20">
                  <div className="bg-slate-100 font-bold py-1 border-b border-slate-800 text-slate-700 text-[10.5px]">승인</div>
                  <div className="h-14 flex items-center justify-center text-slate-400 font-medium text-[11px]">
                    (서명)
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </header>

      {/* ========================================================================= */}
      {/* [2] 섹션 1: 경영진 요약 및 핵심 KPI 카드 / 지표표 */}
      {/* ========================================================================= */}
      <section className="mb-6 avoid-break">
        <div className="flex items-center gap-2 mb-2.5">
          <span className="w-2 h-4 bg-indigo-600 inline-block rounded-xs"></span>
          <h2 className="text-sm font-black text-slate-900 tracking-tight uppercase">
            1. 개선조치 총괄 핵심 지표 (Executive KPIs)
          </h2>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          {/* 1. 총 요청건수 */}
          <div className="border border-slate-200 bg-slate-50/80 p-3 rounded-lg text-center">
            <span className="text-[10.5px] font-bold text-slate-500 block mb-1">총 개선요청</span>
            <span className="text-xl font-black text-slate-900">{kpis.totalRequested}</span>
            <span className="text-[10px] text-slate-500 font-semibold ml-0.5">건</span>
          </div>

          {/* 2. 조치완료 */}
          <div className="border border-emerald-200 bg-emerald-50/70 p-3 rounded-lg text-center">
            <span className="text-[10.5px] font-bold text-emerald-800 block mb-1">조치 완료</span>
            <span className="text-xl font-black text-emerald-700">{kpis.completedCount}</span>
            <span className="text-[10px] text-emerald-700 font-semibold ml-0.5">건</span>
          </div>

          {/* 3. 미완료 (진행중) */}
          <div className="border border-blue-200 bg-blue-50/70 p-3 rounded-lg text-center">
            <span className="text-[10.5px] font-bold text-blue-800 block mb-1">진행중 (미완료)</span>
            <span className="text-xl font-black text-blue-700">{kpis.inProgressCount}</span>
            <span className="text-[10px] text-blue-700 font-semibold ml-0.5">건</span>
          </div>

          {/* 4. 기한초과 */}
          <div className="border border-rose-200 bg-rose-50/70 p-3 rounded-lg text-center">
            <span className="text-[10.5px] font-bold text-rose-800 block mb-1">기한 초과</span>
            <span className="text-xl font-black text-rose-700">{kpis.overdueCount}</span>
            <span className="text-[10px] text-rose-700 font-semibold ml-0.5">건</span>
          </div>

          {/* 5. 조치 완료율 */}
          <div className="border border-indigo-200 bg-indigo-50/70 p-3 rounded-lg text-center">
            <span className="text-[10.5px] font-bold text-indigo-800 block mb-1">조치 완료율</span>
            <span className="text-xl font-black text-indigo-700">{kpis.completionRate}</span>
            <span className="text-[10px] text-indigo-700 font-semibold ml-0.5">%</span>
          </div>

          {/* 6. 평균 소요일 */}
          <div className="border border-amber-200 bg-amber-50/70 p-3 rounded-lg text-center">
            <span className="text-[10.5px] font-bold text-amber-800 block mb-1">평균 소요일</span>
            <span className="text-xl font-black text-amber-700">{kpis.avgDaysToComplete}</span>
            <span className="text-[10px] text-amber-700 font-semibold ml-0.5">일</span>
          </div>
        </div>
      </section>

      {/* ========================================================================= */}
      {/* [3] 섹션 2: 사업장별 개선조치 현황 집계표 */}
      {/* ========================================================================= */}
      <section className="mb-6 avoid-break">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-2">
            <span className="w-2 h-4 bg-indigo-600 inline-block rounded-xs"></span>
            <h2 className="text-sm font-black text-slate-900 tracking-tight uppercase">
              2. 사업장별 개선조치 이행 현황 집계표
            </h2>
          </div>
          <span className="text-[10.5px] text-slate-500 font-medium">
            (총 {workplaceSummaries.length}개 사업장)
          </span>
        </div>

        <div className="border border-slate-300 rounded-md overflow-hidden">
          <table className="w-full text-[11px] text-left border-collapse">
            <thead>
              <tr className="bg-slate-100 text-slate-700 font-bold border-b border-slate-300 text-center">
                <th className="py-2 px-2 border-r border-slate-300 w-10">No</th>
                <th className="py-2 px-3 border-r border-slate-300 text-left">사업장명</th>
                <th className="py-2 px-2 border-r border-slate-300 w-16">요청건수</th>
                <th className="py-2 px-2 border-r border-slate-300 w-16 text-emerald-800">완료</th>
                <th className="py-2 px-2 border-r border-slate-300 w-16 text-blue-800">진행중</th>
                <th className="py-2 px-2 border-r border-slate-300 w-16 text-rose-800">기한초과</th>
                <th className="py-2 px-2 border-r border-slate-300 w-24">조치완료율</th>
                <th className="py-2 px-2 w-20">평균소요</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {workplaceSummaries.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-6 text-center text-slate-400 font-medium">
                    조회 기간 내 등록된 개선조치 데이터가 없습니다.
                  </td>
                </tr>
              ) : (
                workplaceSummaries.map((wp, idx) => (
                  <tr key={wp.workplaceId || idx} className="hover:bg-slate-50/80">
                    <td className="py-1.5 px-2 border-r border-slate-200 text-center text-slate-500">{idx + 1}</td>
                    <td className="py-1.5 px-3 border-r border-slate-200 font-bold text-slate-800">{wp.workplaceName}</td>
                    <td className="py-1.5 px-2 border-r border-slate-200 text-center font-semibold text-slate-900">{wp.total}</td>
                    <td className="py-1.5 px-2 border-r border-slate-200 text-center font-bold text-emerald-700">{wp.completed}</td>
                    <td className="py-1.5 px-2 border-r border-slate-200 text-center font-medium text-blue-700">{wp.inProgress}</td>
                    <td className="py-1.5 px-2 border-r border-slate-200 text-center font-bold text-rose-600">
                      {wp.overdue > 0 ? `${wp.overdue}건` : '-'}
                    </td>
                    <td className="py-1.5 px-2 border-r border-slate-200 text-center">
                      <div className="flex items-center justify-center gap-1.5">
                        <span className="font-extrabold text-slate-800">{wp.completionRate}%</span>
                        <div className="w-10 h-2 bg-slate-200 rounded-full overflow-hidden shrink-0 print:hidden">
                          <div 
                            className={`h-full ${wp.completionRate === 100 ? 'bg-emerald-600' : wp.completionRate >= 70 ? 'bg-indigo-600' : 'bg-amber-500'}`} 
                            style={{ width: `${wp.completionRate}%` }}
                          />
                        </div>
                      </div>
                    </td>
                    <td className="py-1.5 px-2 text-center text-slate-600">{wp.avgDays > 0 ? `${wp.avgDays}일` : '-'}</td>
                  </tr>
                ))
              )}
            </tbody>
            {workplaceSummaries.length > 0 && (
              <tfoot>
                <tr className="bg-slate-100/90 font-bold text-slate-900 border-t-2 border-slate-400 text-center">
                  <td colSpan={2} className="py-2 px-3 border-r border-slate-300 text-center">
                    합계 (Total)
                  </td>
                  <td className="py-2 px-2 border-r border-slate-300">{kpis.totalRequested}</td>
                  <td className="py-2 px-2 border-r border-slate-300 text-emerald-700">{kpis.completedCount}</td>
                  <td className="py-2 px-2 border-r border-slate-300 text-blue-700">{kpis.inProgressCount}</td>
                  <td className="py-2 px-2 border-r border-slate-300 text-rose-600">{kpis.overdueCount}</td>
                  <td className="py-2 px-2 border-r border-slate-300 text-indigo-800">{kpis.completionRate}%</td>
                  <td className="py-2 px-2 text-slate-700">{kpis.avgDaysToComplete}일</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </section>

      {/* ========================================================================= */}
      {/* [2-1] 섹션 2-1: 사업장별 안전점검 점수 현황 막대그래프 (선택 제공 시) */}
      {/* ========================================================================= */}
      {scoreItems && scoreItems.length > 0 && (
        <section className="mb-6 avoid-break">
          <WorkplaceScoreBarChart
            items={scoreItems}
            periodTitle={periodText}
            title="사업장별 점검점수 현황"
            subtitle="점검 점수 높은 순(왼쪽→오른쪽) 정렬, 등급별 색상(우수/보통/미흡) 및 전분기 대비 증감"
            showTable={true}
            isPrintMode={true}
            className="border-slate-300"
          />
        </section>
      )}

      {/* ========================================================================= */}
      {/* [4] 섹션 3: 대분류별 분포 및 중점 관리 대상 (고위험/기한초과) 요약 */}
      {/* ========================================================================= */}
      <section className="mb-6 avoid-break">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          
          {/* 좌측: 대분류별 개선조치 분포 */}
          <div className="border border-slate-300 rounded-md p-3.5 bg-white">
            <div className="flex items-center gap-2 mb-2">
              <span className="w-1.5 h-3.5 bg-indigo-600 inline-block rounded-xs"></span>
              <h3 className="text-xs font-black text-slate-900 tracking-tight uppercase">
                3-1. 점검 분야별 조치 현황
              </h3>
            </div>
            <table className="w-full text-[10.5px] text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 font-bold">
                  <th className="py-1">분야명</th>
                  <th className="py-1 text-center">요청</th>
                  <th className="py-1 text-center text-emerald-700">완료</th>
                  <th className="py-1 text-center text-rose-600">초과</th>
                  <th className="py-1 text-right">완료율</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {divisionSummaries.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-3 text-center text-slate-400">데이터 없음</td>
                  </tr>
                ) : (
                  divisionSummaries.slice(0, 6).map((d, idx) => (
                    <tr key={idx} className="hover:bg-slate-50/50">
                      <td className="py-1 font-semibold text-slate-800 truncate max-w-[130px]">{d.division}</td>
                      <td className="py-1 text-center text-slate-700">{d.total}</td>
                      <td className="py-1 text-center font-bold text-emerald-700">{d.completed}</td>
                      <td className="py-1 text-center font-bold text-rose-600">{d.overdue > 0 ? d.overdue : '-'}</td>
                      <td className="py-1 text-right font-extrabold text-slate-900">{d.completionRate}%</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* 우측: 중점 관리 대상 (기한초과 및 고위험 미조치 건) */}
          <div className="border border-slate-300 rounded-md p-3.5 bg-white">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <span className="w-1.5 h-3.5 bg-rose-600 inline-block rounded-xs"></span>
                <h3 className="text-xs font-black text-rose-900 tracking-tight uppercase">
                  3-2. 중점 관리 대상 (기한초과 / 고위험)
                </h3>
              </div>
              <span className="text-[10px] font-bold text-rose-700 bg-rose-50 px-1.5 py-0.5 rounded border border-rose-200">
                {highRiskActions.length}건 선별
              </span>
            </div>

            {highRiskActions.length === 0 ? (
              <div className="py-6 text-center text-slate-400 text-[10.5px]">
                현재 기한 초과 또는 고위험 미조치 항목이 없습니다.
              </div>
            ) : (
              <div className="space-y-1.5 max-h-[145px] overflow-y-auto print:max-h-none">
                {highRiskActions.slice(0, 3).map((act, idx) => {
                  const overdue = isActionOverdue(act);
                  return (
                    <div key={act.id || idx} className="p-1.5 bg-rose-50/50 border border-rose-200 rounded text-[10px] space-y-0.5">
                      <div className="flex items-center justify-between font-bold text-rose-950">
                        <span className="truncate max-w-[170px]">{act.workplaceName} · {act.division || '일반'}</span>
                        <span className={`px-1 py-0.2 rounded text-[9px] ${overdue ? 'bg-rose-600 text-white' : 'bg-amber-100 text-amber-900'}`}>
                          {overdue ? '기한초과' : act.status}
                        </span>
                      </div>
                      <p className="text-slate-700 truncate font-medium">{act.requirement || act.question}</p>
                      <div className="flex justify-between text-[9px] text-slate-500">
                        <span>기한: {act.dueDate || '미지정'}</span>
                        <span>담당: {act.assignee || act.department || '미지정'}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

        </div>
      </section>

      {/* ========================================================================= */}
      {/* [5] 섹션 4: 세부 개선조치 목록 (Itemized Action List) */}
      {/* ========================================================================= */}
      <section className="mb-6 page-break">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-2">
            <span className="w-2 h-4 bg-indigo-600 inline-block rounded-xs"></span>
            <h2 className="text-sm font-black text-slate-900 tracking-tight uppercase">
              4. 세부 개선조치 이행 내역 ({detailedActions.length}건)
            </h2>
          </div>
          {showPhotos && (
            <span className="text-[10.5px] font-bold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-100">
              조치 전/후 사진 포함 인쇄 모드
            </span>
          )}
        </div>

        <div className="border border-slate-300 rounded-md overflow-hidden">
          <table className="w-full text-[10.5px] text-left border-collapse">
            <thead>
              <tr className="bg-slate-100 text-slate-700 font-bold border-b border-slate-300 text-center">
                <th className="py-2 px-1.5 border-r border-slate-300 w-8">No</th>
                <th className="py-2 px-2 border-r border-slate-300 w-20 text-left">사업장</th>
                <th className="py-2 px-2 border-r border-slate-300 w-16">점검일자</th>
                <th className="py-2 px-3 border-r border-slate-300 text-left">미흡사항 (개선필요내용)</th>
                <th className="py-2 px-3 border-r border-slate-300 text-left">조치내용 (이행결과)</th>
                <th className="py-2 px-2 border-r border-slate-300 w-16">조치기한</th>
                <th className="py-2 px-2 border-r border-slate-300 w-14">상태</th>
                <th className="py-2 px-2 w-14">담당자</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {detailedActions.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-slate-400 font-medium">
                    선택된 조건에 부합하는 개선조치 내역이 없습니다.
                  </td>
                </tr>
              ) : (
                detailedActions.map((action, idx) => {
                  const completed = isActionCompleted(action);
                  const overdue = isActionOverdue(action);
                  const inspDate = action.inspectionDate || (action.createdAt ? action.createdAt.slice(0, 10) : '');

                  return (
                    <React.Fragment key={action.id || idx}>
                      <tr className="hover:bg-slate-50/80 align-top">
                        <td className="py-2 px-1.5 border-r border-slate-200 text-center text-slate-500 font-medium">
                          {idx + 1}
                        </td>
                        <td className="py-2 px-2 border-r border-slate-200 font-bold text-slate-900 text-left">
                          {action.workplaceName}
                        </td>
                        <td className="py-2 px-2 border-r border-slate-200 text-center text-slate-600">
                          {inspDate}
                        </td>
                        <td className="py-2 px-3 border-r border-slate-200 text-slate-800 leading-relaxed">
                          <div className="font-semibold text-slate-900 text-[10px] text-slate-500 mb-0.5">
                            [{action.division || '일반'}] {action.question}
                          </div>
                          <p className="whitespace-pre-line text-rose-950 font-medium bg-rose-50/40 p-1 rounded">
                            {action.requirement || '지적사항 내용 없음'}
                          </p>
                        </td>
                        <td className="py-2 px-3 border-r border-slate-200 text-slate-800 leading-relaxed">
                          {action.actionContent ? (
                            <p className="whitespace-pre-line text-emerald-950 font-medium bg-emerald-50/40 p-1 rounded">
                              {action.actionContent}
                            </p>
                          ) : (
                            <span className="text-slate-400 italic">조치내용 미입력</span>
                          )}
                          {action.reviewComment && (
                            <div className="mt-1 text-[9.5px] text-indigo-900 bg-indigo-50/60 p-1 rounded border border-indigo-100">
                              <strong className="font-bold">검토의견:</strong> {action.reviewComment}
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-2 border-r border-slate-200 text-center text-slate-700">
                          {action.dueDate || '-'}
                        </td>
                        <td className="py-2 px-2 border-r border-slate-200 text-center">
                          <span className={`inline-block px-1.5 py-0.5 rounded text-[9.5px] font-bold ${
                            completed 
                              ? 'bg-emerald-100 text-emerald-800' 
                              : overdue 
                              ? 'bg-rose-100 text-rose-800' 
                              : 'bg-blue-100 text-blue-800'
                          }`}>
                            {overdue ? '기한초과' : action.status}
                          </span>
                        </td>
                        <td className="py-2 px-2 text-center text-slate-700 font-medium truncate max-w-[65px]">
                          {action.assignee || action.department || action.actionUser || '-'}
                        </td>
                      </tr>

                      {/* 사진 첨부 인쇄 모드 활성화 시 사진 렌더링 행 */}
                      {showPhotos && (action.inspectionPhoto || (action.completionPhotos && action.completionPhotos.length > 0) || (action.actionPhotos && action.actionPhotos.length > 0)) && (
                        <tr className="bg-slate-50/40 border-b border-slate-200">
                          <td colSpan={8} className="py-2 px-4">
                            <div className="flex flex-wrap gap-4 items-center">
                              {/* 조치 전 사진 */}
                              {action.inspectionPhoto && (
                                <div className="space-y-1">
                                  <span className="text-[9px] font-bold text-rose-700 bg-rose-100 px-1 py-0.5 rounded">
                                    [조치 전 점검 사진]
                                  </span>
                                  <div className="w-28 h-20 bg-slate-200 rounded border border-slate-300 overflow-hidden">
                                    <PhotoImage 
                                      photo={action.inspectionPhoto} 
                                      alt="조치 전" 
                                      className="w-full h-full object-cover" 
                                      context="report_before"
                                    />
                                  </div>
                                </div>
                              )}

                              {/* 조치 후 사진 */}
                              {((action.completionPhotos && action.completionPhotos.length > 0) || (action.actionPhotos && action.actionPhotos.length > 0)) && (
                                <div className="space-y-1">
                                  <span className="text-[9px] font-bold text-emerald-700 bg-emerald-100 px-1 py-0.5 rounded">
                                    [조치 완료 이행 사진]
                                  </span>
                                  <div className="flex gap-2">
                                    {(action.completionPhotos || action.actionPhotos || []).slice(0, 3).map((p, pIdx) => (
                                      <div key={pIdx} className="w-28 h-20 bg-slate-200 rounded border border-slate-300 overflow-hidden">
                                        <PhotoImage 
                                          photo={p} 
                                          alt="조치 완료" 
                                          className="w-full h-full object-cover" 
                                          context="report_after"
                                        />
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* ========================================================================= */}
      {/* [6] 섹션 5: 경영진 종합 의견 및 총평 (Executive Remarks) */}
      {/* ========================================================================= */}
      <section className="mb-6 avoid-break">
        <div className="flex items-center gap-2 mb-2">
          <span className="w-2 h-4 bg-indigo-600 inline-block rounded-xs"></span>
          <h2 className="text-sm font-black text-slate-900 tracking-tight uppercase">
            5. 종합 평가 및 경영진 제언 (Executive Assessment)
          </h2>
        </div>

        <div className="border border-slate-300 rounded-md p-4 bg-slate-50/50 text-[11.5px] leading-relaxed text-slate-800 min-h-[90px] whitespace-pre-line">
          {executiveRemarks.trim() ? (
            executiveRemarks
          ) : (
            <span className="text-slate-400 italic">
              (별도 입력된 종합 의견이 없습니다. 전체 조치완료율 {kpis.completionRate}% 달성 및 기한초과 {kpis.overdueCount}건에 대한 후속 독려 조치가 필요합니다.)
            </span>
          )}
        </div>
      </section>

      {/* ========================================================================= */}
      {/* [7] 보고서 최하단 푸터 정보 */}
      {/* ========================================================================= */}
      <footer className="border-t border-slate-300 pt-3 text-[10px] text-slate-500 flex justify-between items-center avoid-break">
        <div>
          <strong>SAFETY GUARDIANS</strong> · 산업안전보건법 및 중대재해처벌법 대비 통합 관리 시스템
        </div>
        <div>
          발행일시: {generatedAt}
        </div>
      </footer>
    </div>
  );
}
