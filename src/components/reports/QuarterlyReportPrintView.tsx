/**
 * @file QuarterlyReportPrintView.tsx
 * @description 전체 사업장 분기 안전보건 점검결과 경영진 보고서 전용 A4 출력/PDF 인쇄 뷰 컴포넌트입니다.
 *              - 브라우저 인쇄(`window.print()`) 시 A4 규격(210mm x 297mm)에 맞추어 페이지 단위로 깔끔하게 절단
 *              - 결재란(보고, 검토, 승인), 경영진 중점관리사항, 사업장별 점수 막대그래프(SVG), 순위표, 취약분야, 지적사항 TOP10, 부록 제공
 *              - print CSS `@media print` 및 깨짐 방지 스타일을 완벽하게 적용합니다.
 */

import { getCompanyName } from '../../config/companyBranding';
import React from 'react';
import { 
  ExecutiveQuarterlyReportData, 
  QuarterlyWorkplaceResult 
} from '../../utils/quarterlyReportUtils';
import { logFunctionCall } from '../../utils/logger';

export interface QuarterlyReportPrintViewProps {
  /** 경영진 보고서 집계 데이터 */
  data: ExecutiveQuarterlyReportData;
  /** 커스텀 보고서 제목 */
  reportTitle?: string;
  /** 경영진 중점관리 및 요청사항 텍스트 */
  executiveRemarks?: string;
  /** 결재란 표시 여부 */
  showApprovalBox?: boolean;
  /** 사업장별 세부결과 부록 포함 여부 */
  includeWorkplaceDetails?: boolean;
  /** 주요 지적사항 포함 여부 */
  includeDefectFindings?: boolean;
  /** 인쇄 작성일자 (기본값: 오늘) */
  reportDate?: string;
  /** 작성자 / 보고자 명칭 */
  authorName?: string;
}

/**
 * 분기 점검결과 경영진 보고서 지면 인쇄 전용 뷰 컴포넌트
 */
export default function QuarterlyReportPrintView({
  data,
  reportTitle,
  executiveRemarks,
  showApprovalBox = true,
  includeWorkplaceDetails = true,
  includeDefectFindings = true,
  reportDate = new Date().toLocaleDateString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit' }),
  authorName = '안전보건총괄팀'
}: QuarterlyReportPrintViewProps): React.JSX.Element {
  logFunctionCall('QuarterlyReportPrintView.Render', {
    quarter: data?.quarterLabel,
    workplaces: data?.workplaceResults?.length
  });

  const { kpis, chartData, workplaceResults, categoryAggregates, defectTop10, recurringDefects, criticalWorkplaces, focusWorkplaces, uninspectedWorkplaces } = data;

  // SVG 차트 치수 계산 (인쇄용 폭 1000px, 막대 29개 수용)
  const chartHeight = 240;
  const marginLeft = 35;
  const marginRight = 15;
  const marginTop = 35;
  const marginBottom = 50;
  const totalBars = chartData.length;
  const barWidth = totalBars > 20 ? 20 : 28;
  const barGap = totalBars > 20 ? 10 : 14;
  const chartWidth = Math.max(750, marginLeft + marginRight + totalBars * (barWidth + barGap));
  const plotHeight = chartHeight - marginTop - marginBottom;

  return (
    <div 
      id="quarterly-report-printable-area"
      className="bg-white text-slate-900 font-sans print:m-0 print:p-0 select-text"
      style={{
        width: '100%',
        maxWidth: '210mm',
        margin: '0 auto',
        boxSizing: 'border-box'
      }}
    >
      {/* ============================================================ */}
      {/* [PAGE 1] 경영진 종합 현황 (표지 + 핵심 KPI + 종합평가 + 등급분포) */}
      {/* ============================================================ */}
      <section className="print-page bg-white p-8 mb-8 border border-slate-200 print:border-none print:p-0 print:m-0 print:mb-0">
        
        {/* 상단 헤더 및 결재란 */}
        <div className="flex items-start justify-between border-b-2 border-slate-900 pb-4 mb-6">
          <div className="text-left flex-1 min-w-0">
            <div className="flex items-center gap-2 mb-1">
              <span className="bg-indigo-900 text-white text-[10px] font-black px-2 py-0.5 rounded-xs tracking-wider">
                SAFETY GUARDIANS
              </span>
              <span className="text-[11px] font-extrabold text-slate-500">
                {getCompanyName()} 안전보건경영시스템
              </span>
            </div>
            <h1 className="text-2xl font-black text-slate-950 tracking-tight leading-tight">
              {reportTitle || `${data.quarterLabel} 전체 사업장 안전보건 점검결과 경영진 보고서`}
            </h1>
            <div className="flex items-center gap-4 text-xs font-semibold text-slate-600 mt-2">
              <span><strong>점검 기간:</strong> {data.quarterLabel}</span>
              <span><strong>작성 일자:</strong> {reportDate}</span>
              <span><strong>보고 부서:</strong> {authorName}</span>
            </div>
          </div>

          {/* 결재란 */}
          {showApprovalBox && (
            <div className="shrink-0 ml-4">
              <table className="border-collapse border border-slate-700 text-center text-[10px]">
                <thead>
                  <tr className="bg-slate-100 font-bold border-b border-slate-700">
                    <th className="w-14 py-1 border-r border-slate-700">작 성</th>
                    <th className="w-14 py-1 border-r border-slate-700">검 토</th>
                    <th className="w-14 py-1">승 인</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="h-12 border-b border-slate-700">
                    <td className="border-r border-slate-700"></td>
                    <td className="border-r border-slate-700"></td>
                    <td></td>
                  </tr>
                  <tr className="text-[9px] text-slate-500">
                    <td className="border-r border-slate-700 py-0.5">/</td>
                    <td className="border-r border-slate-700 py-0.5">/</td>
                    <td className="py-0.5">/</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* 1. 핵심 KPI 카드 요약 */}
        <div className="mb-6">
          <div className="flex items-center gap-2 mb-2.5">
            <span className="w-1.5 h-4 bg-indigo-700 rounded-xs"></span>
            <h2 className="text-sm font-black text-slate-900">1. 분기 점검 총괄 현황 요약 (Executive KPIs)</h2>
          </div>

          <div className="grid grid-cols-5 gap-2.5">
            {/* KPI 1 */}
            <div className="border border-slate-200 rounded-lg p-2.5 bg-slate-50 text-left">
              <span className="text-[10px] font-bold text-slate-500 block">점검 완료율</span>
              <div className="flex items-baseline gap-1 mt-1">
                <span className="text-xl font-black text-slate-900">{kpis.completionRate}%</span>
                <span className="text-[10px] font-semibold text-slate-500">({kpis.completedWorkplaces}/{kpis.targetWorkplaces})</span>
              </div>
              <span className="text-[9px] text-slate-400 block mt-0.5">총 {kpis.totalWorkplaces}개 사업장</span>
            </div>

            {/* KPI 2 */}
            <div className="border border-indigo-200 rounded-lg p-2.5 bg-indigo-50/50 text-left">
              <span className="text-[10px] font-bold text-indigo-700 block">전사 평균점수</span>
              <div className="flex items-baseline gap-1.5 mt-1">
                <span className="text-xl font-black text-indigo-900">{kpis.averageScore}점</span>
                {kpis.averageScoreVariance !== null && (
                  <span className={`text-[10px] font-black ${kpis.averageScoreVariance >= 0 ? 'text-blue-600' : 'text-rose-600'}`}>
                    {kpis.averageScoreVariance >= 0 ? `▲+${kpis.averageScoreVariance}` : `▼${kpis.averageScoreVariance}`}
                  </span>
                )}
              </div>
              <span className="text-[9px] text-indigo-600/70 block mt-0.5">전분기: {kpis.prevAverageScore !== null ? `${kpis.prevAverageScore}점` : '-'}</span>
            </div>

            {/* KPI 3 */}
            <div className="border border-slate-200 rounded-lg p-2.5 bg-slate-50 text-left">
              <span className="text-[10px] font-bold text-slate-500 block">등급별 분포</span>
              <div className="flex items-center gap-1.5 mt-1 text-xs font-black">
                <span className="text-blue-700">우수 {kpis.excellentCount}</span>
                <span className="text-slate-300">/</span>
                <span className="text-amber-600">보통 {kpis.normalCount}</span>
                <span className="text-slate-300">/</span>
                <span className="text-rose-600">미흡 {kpis.poorCount}</span>
              </div>
              <span className="text-[9px] text-slate-400 block mt-0.5">미실시 {kpis.uninspectedCount}개소</span>
            </div>

            {/* KPI 4 */}
            <div className="border border-rose-200 rounded-lg p-2.5 bg-rose-50/40 text-left">
              <span className="text-[10px] font-bold text-rose-700 block">중대위험 건수</span>
              <div className="flex items-baseline gap-1 mt-1">
                <span className="text-xl font-black text-rose-700">{kpis.criticalFindingSum}건</span>
                {kpis.unresolvedCriticalSum > 0 && (
                  <span className="text-[9px] font-bold text-rose-600">(미조치 {kpis.unresolvedCriticalSum})</span>
                )}
              </div>
              <span className="text-[9px] text-rose-500 block mt-0.5">긴급 조치 요구</span>
            </div>

            {/* KPI 5 */}
            <div className="border border-slate-200 rounded-lg p-2.5 bg-slate-50 text-left">
              <span className="text-[10px] font-bold text-slate-500 block">개선조치 완료율</span>
              <div className="flex items-baseline gap-1 mt-1">
                <span className="text-xl font-black text-emerald-700">{kpis.actionCompletionRate}%</span>
                <span className="text-[10px] font-semibold text-slate-500">({kpis.completedActions}/{kpis.totalActionRequests})</span>
              </div>
              <span className="text-[9px] text-amber-600 font-bold block mt-0.5">기한초과 {kpis.overdueActions}건</span>
            </div>
          </div>
        </div>

        {/* 2. 분기 종합평가 브리핑 */}
        <div className="mb-6 border border-slate-200 rounded-lg p-3.5 bg-slate-50/70 text-left">
          <div className="flex items-center gap-1.5 mb-1.5">
            <span className="text-xs font-black text-slate-800">📋 {data.quarterLabel} 안전보건 종합평가 의견</span>
          </div>
          <p className="text-[11px] text-slate-700 leading-relaxed font-medium">
            {data.briefingText}
          </p>
        </div>

        {/* 3. 등급 분포 요약표 & 대분류별 득점률 현황 */}
        <div className="grid grid-cols-2 gap-4 mb-6">
          {/* 좌측: 등급별 분포 */}
          <div className="text-left">
            <h3 className="text-xs font-black text-slate-900 mb-1.5 flex items-center gap-1">
              <span>■ 사업장 안전등급 분포</span>
            </h3>
            <table className="w-full border-collapse border border-slate-300 text-xs text-center">
              <thead>
                <tr className="bg-slate-100 font-bold text-[10.5px]">
                  <th className="border border-slate-300 py-1.5">구분</th>
                  <th className="border border-slate-300 py-1.5">점수 기준</th>
                  <th className="border border-slate-300 py-1.5">사업장 수</th>
                  <th className="border border-slate-300 py-1.5">비율</th>
                </tr>
              </thead>
              <tbody className="text-[11px]">
                <tr>
                  <td className="border border-slate-300 py-1 font-bold text-blue-700 bg-blue-50/40">우수</td>
                  <td className="border border-slate-300 py-1">85점 이상</td>
                  <td className="border border-slate-300 py-1 font-bold">{kpis.excellentCount}개소</td>
                  <td className="border border-slate-300 py-1">{kpis.completedWorkplaces > 0 ? Math.round((kpis.excellentCount / kpis.completedWorkplaces) * 100) : 0}%</td>
                </tr>
                <tr>
                  <td className="border border-slate-300 py-1 font-bold text-amber-700 bg-amber-50/40">보통</td>
                  <td className="border border-slate-300 py-1">70점 ~ 84점</td>
                  <td className="border border-slate-300 py-1 font-bold">{kpis.normalCount}개소</td>
                  <td className="border border-slate-300 py-1">{kpis.completedWorkplaces > 0 ? Math.round((kpis.normalCount / kpis.completedWorkplaces) * 100) : 0}%</td>
                </tr>
                <tr>
                  <td className="border border-slate-300 py-1 font-bold text-rose-700 bg-rose-50/40">미흡</td>
                  <td className="border border-slate-300 py-1">70점 미만 / 강등</td>
                  <td className="border border-slate-300 py-1 font-bold">{kpis.poorCount}개소</td>
                  <td className="border border-slate-300 py-1">{kpis.completedWorkplaces > 0 ? Math.round((kpis.poorCount / kpis.completedWorkplaces) * 100) : 0}%</td>
                </tr>
                <tr className="bg-slate-50 font-bold">
                  <td className="border border-slate-300 py-1">합계</td>
                  <td className="border border-slate-300 py-1">-</td>
                  <td className="border border-slate-300 py-1">{kpis.completedWorkplaces}개소</td>
                  <td className="border border-slate-300 py-1">100%</td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* 우측: 대분류별 평균 득점률 */}
          <div className="text-left">
            <h3 className="text-xs font-black text-slate-900 mb-1.5 flex items-center gap-1">
              <span>■ 대분류별 평균 득점률</span>
            </h3>
            <table className="w-full border-collapse border border-slate-300 text-xs text-center">
              <thead>
                <tr className="bg-slate-100 font-bold text-[10.5px]">
                  <th className="border border-slate-300 py-1.5">평가 분야</th>
                  <th className="border border-slate-300 py-1.5">평균 득점률</th>
                  <th className="border border-slate-300 py-1.5">취약 사업장</th>
                  <th className="border border-slate-300 py-1.5">상태</th>
                </tr>
              </thead>
              <tbody className="text-[11px]">
                {categoryAggregates.map(cat => (
                  <tr key={cat.key}>
                    <td className="border border-slate-300 py-1 font-semibold text-left px-2">{cat.label}</td>
                    <td className="border border-slate-300 py-1 font-bold">{cat.averageRate}%</td>
                    <td className="border border-slate-300 py-1 text-rose-600 font-bold">{cat.weakWorkplaceCount}개소</td>
                    <td className="border border-slate-300 py-1">
                      <span className={`px-1.5 py-0.5 rounded-xs text-[10px] font-bold ${
                        cat.status === '양호' ? 'bg-blue-100 text-blue-800' : cat.status === '보통' ? 'bg-amber-100 text-amber-800' : 'bg-rose-100 text-rose-800'
                      }`}>
                        {cat.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* 4. 경영진 중점관리 및 요청사항 (작성자 기입란) */}
        <div className="border-2 border-indigo-900/40 rounded-lg p-3.5 bg-indigo-50/30 text-left">
          <div className="flex items-center gap-1.5 mb-1.5">
            <span className="text-xs font-black text-indigo-950">📌 경영진 중점 지시 및 검토 요청사항</span>
          </div>
          <div className="text-[11px] text-slate-800 leading-relaxed whitespace-pre-line font-medium min-h-[50px]">
            {executiveRemarks || '1. 미흡 등급 사업장(70점 미만) 및 중대위험 미조치 사업장에 대한 특별 현장지도 및 30일 이내 개선이행 완료 점검 실시\n2. 취약분야[위험요인 파악 및 통제] 대상 전사 표준 안전작업절차(SOP) 재교육 및 관리감독자 순회점검 강화\n3. 2분기 연속 반복 지적 사업장에 대한 원인 분석 및 개선 재투자 계획 수립 보고 요망'}
          </div>
        </div>

      </section>

      {/* ============================================================ */}
      {/* [PAGE 2] 사업장별 점검점수 현황 막대그래프 & 종합 순위표 */}
      {/* ============================================================ */}
      <section className="print-page bg-white p-8 mb-8 border border-slate-200 print:border-none print:p-0 print:m-0 print:mb-0 page-break-before">
        
        <div className="border-b-2 border-slate-900 pb-2 mb-4 text-left">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-black text-slate-950">2. 사업장별 점검점수 현황 및 순위</h2>
            <span className="text-xs text-slate-500 font-semibold">{data.quarterLabel} 기준 (점수 높은 순 정렬)</span>
          </div>
        </div>

        {/* A. 사업장별 점수 막대그래프 (SVG 고화질 벡터) */}
        <div className="mb-6 border border-slate-200 rounded-lg p-3 bg-white">
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-xs font-black text-slate-800">■ 사업장별 점검점수 현황 (최고 득점 → 최저 득점)</h3>
            <div className="flex items-center gap-3 text-[10px] font-bold">
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 bg-blue-600 inline-block rounded-xs"></span> 우수(85점 이상)</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 bg-amber-500 inline-block rounded-xs"></span> 보통(70~84점)</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 bg-rose-500 inline-block rounded-xs"></span> 미흡(70점 미만)</span>
            </div>
          </div>

          <div className="w-full overflow-x-auto">
            <svg 
              viewBox={`0 0 ${chartWidth} ${chartHeight}`} 
              className="w-full h-auto"
              style={{ minWidth: '680px', maxHeight: '240px' }}
            >
              {/* Y축 그리드선 및 라벨 (0, 25, 50, 75, 100) */}
              {[0, 25, 50, 75, 100].map(val => {
                const y = marginTop + plotHeight - (val / 100) * plotHeight;
                return (
                  <g key={val}>
                    <line 
                      x1={marginLeft} 
                      y1={y} 
                      x2={chartWidth - marginRight} 
                      y2={y} 
                      stroke="#e2e8f0" 
                      strokeDasharray={val === 0 || val === 100 ? 'none' : '3 3'} 
                    />
                    <text 
                      x={marginLeft - 6} 
                      y={y + 3} 
                      textAnchor="end" 
                      fontSize="9" 
                      fill="#64748b" 
                      fontWeight="bold"
                    >
                      {val}
                    </text>
                  </g>
                );
              })}

              {/* 막대 및 사업장 라벨 */}
              {chartData.map((item, idx) => {
                const x = marginLeft + idx * (barWidth + barGap);
                const barH = Math.max(2, (item.score / 100) * plotHeight);
                const y = marginTop + plotHeight - barH;

                return (
                  <g key={item.workplaceId}>
                    {/* 막대 사각형 */}
                    <rect 
                      x={x} 
                      y={y} 
                      width={barWidth} 
                      height={barH} 
                      fill={item.colorHex} 
                      rx="2"
                    />

                    {/* 막대 위 실제 점수 */}
                    <text 
                      x={x + barWidth / 2} 
                      y={y - 4} 
                      textAnchor="middle" 
                      fontSize="8.5" 
                      fontWeight="900" 
                      fill={item.colorHex}
                    >
                      {item.score}
                    </text>

                    {/* 사업장명 (하단 회전 라벨) */}
                    <text 
                      x={x + barWidth / 2} 
                      y={marginTop + plotHeight + 10} 
                      textAnchor="end" 
                      fontSize="8" 
                      fontWeight="bold" 
                      fill="#1e293b" 
                      transform={`rotate(-45, ${x + barWidth / 2}, ${marginTop + plotHeight + 10})`}
                    >
                      {item.workplaceName.replace(/^\d+\s*/, '')}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
        </div>

        {/* B. 사업장별 점검결과 종합 순위표 */}
        <div className="text-left">
          <h3 className="text-xs font-black text-slate-800 mb-1.5">■ 사업장별 점검결과 상세 순위표</h3>
          
          <table className="w-full border-collapse border border-slate-300 text-center text-[10px]">
            <thead>
              <tr className="bg-slate-100 font-bold border-b border-slate-300 text-[10px]">
                <th className="border border-slate-300 py-1 w-10">순위</th>
                <th className="border border-slate-300 py-1 text-left px-2">사업장명</th>
                <th className="border border-slate-300 py-1 w-16">권역</th>
                <th className="border border-slate-300 py-1 w-14">점수</th>
                <th className="border border-slate-300 py-1 w-14">등급</th>
                <th className="border border-slate-300 py-1 w-14">전분기</th>
                <th className="border border-slate-300 py-1 w-14">증감</th>
                <th className="border border-slate-300 py-1 w-16">중대위험</th>
                <th className="border border-slate-300 py-1 w-16">개선(완료/요청)</th>
                <th className="border border-slate-300 py-1">주요 특이사항</th>
              </tr>
            </thead>
            <tbody>
              {workplaceResults.map((r) => {
                const isPoor = r.finalGrade === 'poor';
                const isExcellent = r.finalGrade === 'excellent';
                const isUninspected = !r.hasInspection;

                return (
                  <tr 
                    key={r.workplaceId} 
                    className={`border-b border-slate-200 ${
                      isPoor ? 'bg-rose-50/30' : isUninspected ? 'bg-slate-50/70 text-slate-400' : ''
                    }`}
                  >
                    <td className="border border-slate-300 py-0.5 font-bold">
                      {r.rank !== null ? r.rank : '-'}
                    </td>
                    <td className="border border-slate-300 py-0.5 text-left px-2 font-black text-slate-900">
                      {r.workplaceName}
                    </td>
                    <td className="border border-slate-300 py-0.5 text-slate-600">{r.region}</td>
                    <td className="border border-slate-300 py-0.5 font-black text-slate-950">
                      {r.currentScore !== null ? `${r.currentScore}점` : '-'}
                    </td>
                    <td className="border border-slate-300 py-0.5">
                      <span className={`px-1.5 py-0.2 rounded-xs font-bold text-[9.5px] ${
                        isExcellent ? 'text-blue-700 bg-blue-50 font-black' : isPoor ? 'text-rose-700 bg-rose-50 font-black' : isUninspected ? 'text-slate-500' : 'text-amber-700'
                      }`}>
                        {r.gradeLabel}
                      </span>
                    </td>
                    <td className="border border-slate-300 py-0.5 text-slate-600">
                      {r.prevScore !== null ? `${r.prevScore}점` : '-'}
                    </td>
                    <td className="border border-slate-300 py-0.5 font-bold">
                      {r.variance !== null ? (
                        <span className={r.variance > 0 ? 'text-blue-600' : r.variance < 0 ? 'text-rose-600' : 'text-slate-500'}>
                          {r.variance > 0 ? `▲+${r.variance}` : r.variance < 0 ? `▼${r.variance}` : '-'}
                        </span>
                      ) : '-'}
                    </td>
                    <td className="border border-slate-300 py-0.5 font-bold">
                      {r.criticalFindingCount > 0 ? (
                        <span className="text-rose-600">{r.criticalFindingCount}건 {r.unresolvedCriticalCount > 0 ? `(미${r.unresolvedCriticalCount})` : ''}</span>
                      ) : '0'}
                    </td>
                    <td className="border border-slate-300 py-0.5">
                      {r.actionStats.total > 0 ? `${r.actionStats.completed}/${r.actionStats.total}` : '-'}
                    </td>
                    <td className="border border-slate-300 py-0.5 text-left px-1.5 text-[9px] text-slate-600 truncate max-w-[120px]">
                      {r.finalGradeReason || r.focusReason || (isExcellent ? '전 분야 양호' : '')}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

      </section>

      {/* ============================================================ */}
      {/* [PAGE 3] 취약분야 분석 및 주요 다빈도/반복 지적사항 TOP10 */}
      {/* ============================================================ */}
      <section className="print-page bg-white p-8 mb-8 border border-slate-200 print:border-none print:p-0 print:m-0 print:mb-0 page-break-before">
        
        <div className="border-b-2 border-slate-900 pb-2 mb-4 text-left">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-black text-slate-950">3. 취약분야 및 주요 지적사항 분석</h2>
            <span className="text-xs text-slate-500 font-semibold">전사 공통 취약점 및 개선과제</span>
          </div>
        </div>

        {/* 1. 공통 다빈도 지적사항 TOP 10 */}
        <div className="mb-6 text-left">
          <h3 className="text-xs font-black text-slate-900 mb-1.5 flex items-center gap-1.5">
            <span>■ 전체 사업장 공통 다빈도 지적사항 TOP 10</span>
          </h3>
          
          <table className="w-full border-collapse border border-slate-300 text-center text-[10px]">
            <thead>
              <tr className="bg-slate-100 font-bold border-b border-slate-300">
                <th className="border border-slate-300 py-1 w-10">순위</th>
                <th className="border border-slate-300 py-1 w-20">평가분야</th>
                <th className="border border-slate-300 py-1 text-left px-2">지적 항목 및 결함 내용</th>
                <th className="border border-slate-300 py-1 w-16">위험도</th>
                <th className="border border-slate-300 py-1 w-18">지적 사업장수</th>
                <th className="border border-slate-300 py-1 w-16">총 발생건수</th>
                <th className="border border-slate-300 py-1">주요 지적 사업장</th>
              </tr>
            </thead>
            <tbody>
              {defectTop10.length > 0 ? (
                defectTop10.map((df, idx) => (
                  <tr key={df.questionId} className="border-b border-slate-200">
                    <td className="border border-slate-300 py-1 font-bold">{idx + 1}</td>
                    <td className="border border-slate-300 py-1 font-semibold text-slate-700">{df.division}</td>
                    <td className="border border-slate-300 py-1 text-left px-2 font-bold text-slate-900">{df.questionTitle}</td>
                    <td className="border border-slate-300 py-1">
                      <span className={`px-1 py-0.2 rounded-xs text-[9px] font-bold ${
                        df.severity === '중대위험' ? 'bg-rose-100 text-rose-800' : 'bg-amber-100 text-amber-800'
                      }`}>
                        {df.severity}
                      </span>
                    </td>
                    <td className="border border-slate-300 py-1 font-black text-rose-700">{df.workplaceCount}개소</td>
                    <td className="border border-slate-300 py-1 font-bold">{df.totalOccurrenceCount}건</td>
                    <td className="border border-slate-300 py-1 text-left px-1.5 text-[9px] text-slate-600 truncate max-w-[140px]">
                      {df.workplaceNames.slice(0, 4).join(', ')}{df.workplaceNames.length > 4 ? ` 외 ${df.workplaceNames.length - 4}개소` : ''}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={7} className="border border-slate-300 py-4 text-slate-400">
                    해당 분기에 등록된 다빈도 결함 지적사항이 없습니다.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* 2. 2분기 연속 반복 지적사항 분석 */}
        <div className="mb-6 text-left">
          <h3 className="text-xs font-black text-slate-900 mb-1.5 flex items-center gap-1.5">
            <span>■ 2분기 연속 반복 지적 사업장 및 항목</span>
          </h3>

          <table className="w-full border-collapse border border-slate-300 text-center text-[10px]">
            <thead>
              <tr className="bg-rose-50/60 font-bold border-b border-slate-300 text-rose-950">
                <th className="border border-slate-300 py-1 w-28">사업장명</th>
                <th className="border border-slate-300 py-1 w-24">분야</th>
                <th className="border border-slate-300 py-1 text-left px-2">반복 지적 항목</th>
                <th className="border border-slate-300 py-1 w-20">연속 분기</th>
                <th className="border border-slate-300 py-1 w-24">현재 상태</th>
              </tr>
            </thead>
            <tbody>
              {recurringDefects.length > 0 ? (
                recurringDefects.map((rec, idx) => (
                  <tr key={`${rec.workplaceId}-${idx}`} className="border-b border-slate-200">
                    <td className="border border-slate-300 py-1 font-bold text-slate-900">{rec.workplaceName}</td>
                    <td className="border border-slate-300 py-1 text-slate-600">{rec.division}</td>
                    <td className="border border-slate-300 py-1 text-left px-2 font-bold text-rose-900">{rec.questionTitle}</td>
                    <td className="border border-slate-300 py-1 font-black text-rose-700">{rec.consecutiveQuarters}개 분기 연속</td>
                    <td className="border border-slate-300 py-1 text-rose-600 font-bold">{rec.currentQuarterStatus}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={5} className="border border-slate-300 py-3 text-slate-500 font-medium">
                    2분기 연속 반복 지적된 미개선 사업장이 없습니다. (전 사업장 전분기 지적 개선 완료)
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* 3. 경영진 핵심 집중관리 사업장 */}
        <div className="text-left">
          <h3 className="text-xs font-black text-slate-900 mb-1.5 flex items-center gap-1.5">
            <span>■ 경영진 중점 집중관리 사업장 (Focus Workplaces)</span>
          </h3>

          <table className="w-full border-collapse border border-slate-300 text-center text-[10px]">
            <thead>
              <tr className="bg-slate-100 font-bold border-b border-slate-300">
                <th className="border border-slate-300 py-1 w-28">사업장명</th>
                <th className="border border-slate-300 py-1 w-16">점수/등급</th>
                <th className="border border-slate-300 py-1 w-16">전분기 증감</th>
                <th className="border border-slate-300 py-1 w-20">중대위험</th>
                <th className="border border-slate-300 py-1 w-24">개선 기한초과</th>
                <th className="border border-slate-300 py-1 text-left px-2">집중관리 사유 및 대책</th>
              </tr>
            </thead>
            <tbody>
              {focusWorkplaces.length > 0 ? (
                focusWorkplaces.map(fw => (
                  <tr key={fw.workplaceId} className="border-b border-slate-200 bg-rose-50/20">
                    <td className="border border-slate-300 py-1 font-black text-slate-950">{fw.workplaceName}</td>
                    <td className="border border-slate-300 py-1 font-bold text-rose-700">
                      {fw.currentScore !== null ? `${fw.currentScore}점` : '미실시'} ({fw.gradeLabel})
                    </td>
                    <td className="border border-slate-300 py-1 font-bold">
                      {fw.variance !== null ? `${fw.variance}점` : '-'}
                    </td>
                    <td className="border border-slate-300 py-1 font-black text-rose-700">
                      {fw.criticalFindingCount > 0 ? `${fw.criticalFindingCount}건` : '0건'}
                    </td>
                    <td className="border border-slate-300 py-1 font-bold text-amber-700">
                      {fw.actionStats.overdue > 0 ? `${fw.actionStats.overdue}건` : '0건'}
                    </td>
                    <td className="border border-slate-300 py-1 text-left px-2 text-[9.5px] font-bold text-rose-900">
                      {fw.focusReason || '평가점수 미흡 및 현장 위험요소 개선 필요'}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={6} className="border border-slate-300 py-3 text-slate-500 font-medium">
                    집중관리 대상으로 지정된 취약 사업장이 없습니다.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

      </section>

      {/* ============================================================ */}
      {/* [PAGE 4+] 사업장별 세부 결과 부록 (옵션 On 시 출력) */}
      {/* ============================================================ */}
      {includeWorkplaceDetails && (
        <section className="print-page bg-white p-8 border border-slate-200 print:border-none print:p-0 print:m-0 print:mb-0 page-break-before">
          <div className="border-b-2 border-slate-900 pb-2 mb-4 text-left">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-black text-slate-950">4. 사업장별 세부 점검결과 (부록)</h2>
              <span className="text-xs text-slate-500 font-semibold">사업장별 평가 분야 및 지적사항</span>
            </div>
          </div>

          <div className="space-y-4">
            {workplaceResults.map((wp) => (
              <div 
                key={wp.workplaceId} 
                className="border border-slate-300 rounded-lg p-3 text-left break-inside-avoid bg-white"
              >
                {/* 헤더 바 */}
                <div className="flex items-center justify-between border-b border-slate-200 pb-1.5 mb-2">
                  <div className="flex items-center gap-2">
                    <span className="font-black text-sm text-slate-950">{wp.workplaceName}</span>
                    <span className="text-[10px] text-slate-500 font-bold">({wp.region} / {wp.industry})</span>
                    <span className={`px-1.5 py-0.2 rounded-xs text-[9.5px] font-black ${
                      wp.finalGrade === 'excellent' ? 'bg-blue-100 text-blue-800' : wp.finalGrade === 'poor' ? 'bg-rose-100 text-rose-800' : wp.finalGrade === 'notInspected' ? 'bg-slate-100 text-slate-600' : 'bg-amber-100 text-amber-800'
                    }`}>
                      {wp.gradeLabel}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 text-xs font-bold">
                    <span>점수: <strong className="text-slate-900 font-black">{wp.currentScore !== null ? `${wp.currentScore}점` : '미실시'}</strong></span>
                    {wp.variance !== null && (
                      <span className={`text-[10px] ${wp.variance >= 0 ? 'text-blue-600' : 'text-rose-600'}`}>
                        (전분기 대비 {wp.variance >= 0 ? `+${wp.variance}` : wp.variance}점)
                      </span>
                    )}
                    <span className="text-[10px] text-slate-500">순위: {wp.rank ? `${wp.rank}위` : '-'}</span>
                  </div>
                </div>

                {/* 대분류별 득점 */}
                {wp.categoryScores && (
                  <div className="grid grid-cols-3 gap-2 mb-2 bg-slate-50 p-1.5 rounded-sm text-[10px]">
                    <div>
                      <span className="text-slate-500 block">체계구축:</span>
                      <strong className="text-slate-900">{wp.categoryScores.safetyManagementSystem?.rate !== undefined ? `${wp.categoryScores.safetyManagementSystem?.rate}%` : '-'}</strong>
                    </div>
                    <div>
                      <span className="text-slate-500 block">위험요인 파악·통제:</span>
                      <strong className="text-slate-900">{wp.categoryScores.hazardIdentificationAndControl?.rate !== undefined ? `${wp.categoryScores.hazardIdentificationAndControl?.rate}%` : '-'}</strong>
                    </div>
                    <div>
                      <span className="text-slate-500 block">직책자 평가:</span>
                      <strong className="text-slate-900">{wp.categoryScores.safetyPolicyEvaluation?.rate !== undefined ? `${wp.categoryScores.safetyPolicyEvaluation?.rate}%` : '-'}</strong>
                    </div>
                  </div>
                )}

                {/* 지적사항 목록 */}
                {wp.defectFindings.length > 0 ? (
                  <div className="mt-1">
                    <span className="text-[10px] font-black text-slate-700 block mb-1">
                      지적사항 ({wp.defectFindings.length}건):
                    </span>
                    <ul className="text-[9.5px] text-slate-700 space-y-0.5 list-disc list-inside">
                      {wp.defectFindings.map((df, dfIdx) => (
                        <li key={dfIdx}>
                          <span className="font-bold text-slate-900">[{df.division || '현장'}]</span> {df.questionTitle || df.question}
                          {df.severity === '중대위험' && <span className="text-rose-600 font-bold ml-1">(중대위험)</span>}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <p className="text-[9.5px] text-slate-400 italic">특이 지적사항 없음 (양호)</p>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 인쇄 스타일 태그 */}
      <style>{`
        @media print {
          @page {
            size: A4 portrait;
            margin: 12mm 10mm;
          }
          body {
            background: white !important;
            color: black !important;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans KR", sans-serif;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          .print-page {
            page-break-after: always;
            break-after: page;
            margin: 0 !important;
            padding: 0 !important;
            border: none !important;
          }
          .page-break-before {
            page-break-before: always;
            break-before: page;
          }
          .break-inside-avoid {
            page-break-inside: avoid;
            break-inside: avoid;
          }
          #quarterly-report-printable-area {
            max-width: 100% !important;
            width: 100% !important;
          }
        }
      `}</style>
    </div>
  );
}
