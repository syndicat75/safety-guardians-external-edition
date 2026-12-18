import React, { useMemo } from 'react';
import WorkplaceScoreBarChart from '../../reports/WorkplaceScoreBarChart';
import { extractWorkplaceScores, calculateWorkplaceScoreStats } from '../../../utils/workplaceScoreUtils';

interface ExecutiveReportOverviewPageProps {
  quarter: string;
  metrics: any;
  inspections: any[];
}

/**
 * [페이지 2] 전국 사업장 안전성과 및 등급 분포 개요 & 사업장별 점검점수 현황 (Nationwide Overview & Workplace Scores)
 */
export const ExecutiveReportOverviewPage: React.FC<ExecutiveReportOverviewPageProps> = ({
  quarter,
  metrics,
  inspections
}) => {
  // 1. 사업장별 점검점수 및 전분기 대비 증감 데이터 추출 (점수 높은 순 내림차순 정렬)
  const workplaceScores = useMemo(() => {
    return extractWorkplaceScores(inspections, quarter);
  }, [inspections, quarter]);

  const scoreStats = useMemo(() => {
    return calculateWorkplaceScoreStats(workplaceScores);
  }, [workplaceScores]);

  // 2. 점검 등급 분포 계산 (S: 90이상, A: 80~89, B: 70~79, C: 60~69, D: 60미만)
  const completedInspections = inspections.filter(i => i.status === '완료');
  const gradeCounts = { S: 0, A: 0, B: 0, C: 0, D: 0 };
  
  completedInspections.forEach(ins => {
    const score = ins.finalScore || 0;
    if (score >= 90) gradeCounts.S++;
    else if (score >= 80) gradeCounts.A++;
    else if (score >= 70) gradeCounts.B++;
    else if (score >= 60) gradeCounts.C++;
    else gradeCounts.D++;
  });

  const totalCompleted = completedInspections.length || 1;
  const gradeData = [
    { grade: 'S등급', range: '90점 이상', count: gradeCounts.S, ratio: Math.round((gradeCounts.S / totalCompleted) * 100), color: 'bg-indigo-600', textColor: 'text-indigo-600' },
    { grade: 'A등급', range: '80 ~ 89점', count: gradeCounts.A, ratio: Math.round((gradeCounts.A / totalCompleted) * 100), color: 'bg-emerald-500', textColor: 'text-emerald-600' },
    { grade: 'B등급', range: '70 ~ 79점', count: gradeCounts.B, ratio: Math.round((gradeCounts.B / totalCompleted) * 100), color: 'bg-blue-500', textColor: 'text-blue-600' },
    { grade: 'C등급', range: '60 ~ 69점', count: gradeCounts.C, ratio: Math.round((gradeCounts.C / totalCompleted) * 100), color: 'bg-amber-500', textColor: 'text-amber-600' },
    { grade: 'D등급', range: '60점 미만', count: gradeCounts.D, ratio: Math.round((gradeCounts.D / totalCompleted) * 100), color: 'bg-rose-600', textColor: 'text-rose-600' }
  ];

  // 3. 위험지수 등급 분포 계산 (High, Medium, Low)
  const riskScores = metrics.sortedRiskScores || [];
  const riskCounts = { high: 0, medium: 0, low: 0 };

  riskScores.forEach((s: any) => {
    if (s.riskLevel === 'critical' || s.riskLevel === 'high') riskCounts.high++;
    else if (s.riskLevel === 'medium') riskCounts.medium++;
    else riskCounts.low++;
  });

  const totalRiskSites = riskScores.length || 1;
  const riskData = [
    { level: '고위험 (High Risk)', range: '위험지수 50점 이상', count: riskCounts.high, ratio: Math.round((riskCounts.high / totalRiskSites) * 100), badge: 'bg-rose-100 text-rose-800 border-rose-200' },
    { level: '중위험 (Medium Risk)', range: '위험지수 25 ~ 49점', count: riskCounts.medium, ratio: Math.round((riskCounts.medium / totalRiskSites) * 100), badge: 'bg-amber-100 text-amber-800 border-amber-200' },
    { level: '저위험 (Low Risk)', range: '위험지수 25점 미만', count: riskCounts.low, ratio: Math.round((riskCounts.low / totalRiskSites) * 100), badge: 'bg-emerald-100 text-emerald-800 border-emerald-200' }
  ];

  // 4. 고위험 / D등급 집중 경보 사업장 추출
  const criticalSites = riskScores.filter((s: any) => s.riskLevel === 'critical' || s.riskLevel === 'high' || s.inspectionScore < 60);

  return (
    <div className="flex flex-col justify-between h-full space-y-3 print:space-y-2">
      {/* A. 섹션 헤더 */}
      <div className="border-b border-slate-200 pb-2">
        <h2 className="text-base font-black text-slate-900 tracking-tight flex items-center gap-2">
          <span className="w-2 h-4 bg-indigo-600 rounded-xs inline-block"></span>
          1. 전국 사업장 안전성과 및 등급 분포 개요
        </h2>
        <p className="text-[10px] text-slate-500 font-medium mt-0.5">
          {quarter} 정기 점검 결과에 따른 사업장별 평가 등급 분포, 위험지수(Risk Index) 및 사업장별 종합점수 현황입니다.
        </p>
      </div>

      {/* B. 사업장별 점검점수 현황 막대그래프 & 집계표 */}
      <WorkplaceScoreBarChart
        items={workplaceScores}
        stats={scoreStats}
        periodTitle={quarter}
        title="사업장별 점검점수 현황"
        subtitle="사업장 막대는 점수가 높은 순(왼쪽→오른쪽)으로 정렬되며, 등급별 색상(우수/보통/미흡) 및 전분기 대비 증감이 표기됩니다."
        showTable={true}
        isPrintMode={true}
        className="border-slate-200 shadow-none"
      />

      {/* C. 등급 분포 및 위험지수 분포 2컬럼 레이아웃 */}
      <div className="grid grid-cols-2 gap-3 print:gap-2">
        {/* C-1. 점검 평가등급 분포 카드 */}
        <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-2">
          <div className="flex justify-between items-center border-b border-slate-100 pb-1.5">
            <h3 className="font-black text-xs text-slate-800">■ 사업장 점검 평가등급 분포</h3>
            <span className="text-[9px] font-bold text-slate-500 bg-slate-100 px-2 py-0.5 rounded">
              총 {completedInspections.length}개소 평가 완료
            </span>
          </div>

          {/* 스택형 백분율 바 시각화 */}
          <div className="w-full h-3 bg-slate-100 rounded-md overflow-hidden flex shadow-xs">
            {gradeData.map((g) => (
              g.ratio > 0 && (
                <div
                  key={g.grade}
                  className={`${g.color} h-full transition-all`}
                  style={{ width: `${g.ratio}%` }}
                  title={`${g.grade}: ${g.count}개소 (${g.ratio}%)`}
                ></div>
              )
            ))}
          </div>

          {/* 등급 요약 표 */}
          <table className="w-full text-[8.5pt] text-left">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-100 text-slate-500 font-bold">
                <th className="p-1">점검 등급</th>
                <th className="p-1 text-center">점수 기준</th>
                <th className="p-1 text-center">사업장 수</th>
                <th className="p-1 text-right">비율 (%)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50 font-medium">
              {gradeData.map((g) => (
                <tr key={g.grade}>
                  <td className={`p-1 font-bold ${g.textColor}`}>
                    <span className="inline-block w-2 h-2 rounded-full mr-1 align-middle opacity-80" style={{ backgroundColor: g.color.replace('bg-', '') }}></span>
                    {g.grade}
                  </td>
                  <td className="p-1 text-center text-slate-500 text-[8pt]">{g.range}</td>
                  <td className="p-1 text-center font-bold text-slate-800">{g.count}개소</td>
                  <td className="p-1 text-right font-black text-slate-900">{g.ratio}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* C-2. 위험지수 등급 분포 카드 */}
        <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-2">
          <div className="flex justify-between items-center border-b border-slate-100 pb-1.5">
            <h3 className="font-black text-xs text-slate-800">■ 경영진 위험지수(Risk Index) 분포</h3>
            <span className="text-[9px] font-bold text-slate-500 bg-slate-100 px-2 py-0.5 rounded">
              총 {riskScores.length}개소 측정 완료
            </span>
          </div>

          {/* 위험지수 구간 요약 표 */}
          <table className="w-full text-[8.5pt] text-left">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-100 text-slate-500 font-bold">
                <th className="p-1">위험 구분</th>
                <th className="p-1 text-center">위험지수 범위</th>
                <th className="p-1 text-center">사업장 수</th>
                <th className="p-1 text-right">비율 (%)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50 font-medium">
              {riskData.map((r) => (
                <tr key={r.level}>
                  <td className="p-1">
                    <span className={`px-1.5 py-0.2 rounded text-[8pt] font-bold border ${r.badge}`}>
                      {r.level}
                    </span>
                  </td>
                  <td className="p-1 text-center text-slate-500 text-[8pt]">{r.range}</td>
                  <td className="p-1 text-center font-bold text-slate-800">{r.count}개소</td>
                  <td className="p-1 text-right font-black text-slate-900">{r.ratio}%</td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="bg-slate-50 border border-slate-200/80 rounded-lg p-1.5 text-[8pt] text-slate-600 leading-tight">
            💡 <strong className="text-slate-800 font-bold">위험지수:</strong> 결함 미조치, 기한초과, 반복률, 성적 역산치를 통합 산출한 위험 시그널입니다.
          </div>
        </div>
      </div>
    </div>
  );
};
