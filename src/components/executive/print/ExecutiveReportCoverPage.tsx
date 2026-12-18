import React from 'react';

interface ExecutiveReportCoverPageProps {
  quarter: string;
  selectedRegion: string;
  selectedIndustry: string;
  metrics: any;
  aiSummary?: string;
  printDateTime: string;
}

/**
 * [페이지 1] 표지 및 경영진 핵심 요약 (Executive Cover & Key Summary)
 */
export const ExecutiveReportCoverPage: React.FC<ExecutiveReportCoverPageProps> = ({
  quarter,
  selectedRegion,
  selectedIndustry,
  metrics,
  aiSummary,
  printDateTime
}) => {
  const avgScore = metrics.quarterComparison && metrics.quarterComparison.length > 0
    ? Math.round(metrics.quarterComparison.reduce((acc: number, curr: any) => acc + curr.currentScore, 0) / metrics.quarterComparison.length)
    : (metrics.accidentRelation?.avgSafeSiteScore || 0);

  const top3RiskSites = metrics.sortedRiskScores?.slice(0, 3).map((s: any) => s.siteName) || [];
  const topVulnerableEq = metrics.vulnerableEquipments?.[0]?.name || '설비/공정 일반';

  return (
    <div className="flex flex-col justify-between h-full space-y-4">
      {/* A. 보고서 상단 메인 타이틀 블록 */}
      <div className="bg-slate-900 text-white rounded-xl p-5 border border-slate-800 shadow-sm relative overflow-hidden">
        <div className="absolute top-0 right-0 w-64 h-64 bg-indigo-600/10 rounded-full blur-2xl -mr-20 -mt-20"></div>
        <div className="relative z-10 flex justify-between items-start">
          <div>
            <div className="flex items-center gap-2 mb-2">
              <span className="bg-indigo-500/20 text-indigo-300 border border-indigo-400/30 text-[10px] font-bold px-2.5 py-0.5 rounded-full uppercase tracking-wider">
                CONFIDENTIAL • C-LEVEL BRIEFING
              </span>
              <span className="text-slate-400 text-[10px]">
                SAFETY GUARDIANS 안전보건 지능형 리포트
              </span>
            </div>
            <h1 className="text-2xl font-black tracking-tight text-white leading-tight">
              {quarter} 전국 사업장 안전보건 경영진 보고서
            </h1>
            <p className="text-xs text-slate-300 font-medium mt-1">
              전국 사업장 위험지수, 결함 연속 추적, 재해 연관성 및 경영진 우선 이행 과제 종합 진단
            </p>
          </div>

          <div className="text-right text-[10.5px] bg-slate-800/80 p-3 rounded-lg border border-slate-700/80 text-slate-300 space-y-1">
            <div><span className="text-slate-400 font-semibold">보고대상:</span> 대표이사 및 최고안전책임자(CSO)</div>
            <div><span className="text-slate-400 font-semibold">작성본부:</span> 총괄안전보건경영본부</div>
            <div><span className="text-slate-400 font-semibold">대상범위:</span> {selectedRegion} / {selectedIndustry}</div>
            <div><span className="text-slate-400 font-semibold">발행일시:</span> {printDateTime}</div>
          </div>
        </div>
      </div>

      {/* B. 핵심 경영성과 KPI 그리드 (6개 카드) */}
      <div className="grid grid-cols-6 gap-2.5">
        <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-center">
          <div className="text-[10px] font-bold text-slate-500">점검 완료율</div>
          <div className="text-xl font-black text-slate-900 mt-0.5">{metrics.completionRate}%</div>
          <div className="text-[9px] font-semibold text-slate-500 mt-0.5">
            {metrics.completedSitesCount} / {metrics.totalSitesCount} 개소
          </div>
        </div>

        <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-center">
          <div className="text-[10px] font-bold text-slate-500">평균 점검 성적</div>
          <div className="text-xl font-black text-indigo-600 mt-0.5">{avgScore}점</div>
          <div className="text-[9px] font-semibold text-indigo-700 mt-0.5">
            100점 만점 환산
          </div>
        </div>

        <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-center">
          <div className="text-[10px] font-bold text-slate-500">개선조치 완료율</div>
          <div className="text-xl font-black text-emerald-600 mt-0.5">{metrics.actionCompletionRate}%</div>
          <div className="text-[9px] font-semibold text-emerald-700 mt-0.5">
            평균 소요 {metrics.averageActionDays}일
          </div>
        </div>

        <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-center">
          <div className="text-[10px] font-bold text-slate-500">미조치 지적건수</div>
          <div className="text-xl font-black text-amber-600 mt-0.5">{metrics.openActionsCount}건</div>
          <div className="text-[9px] font-semibold text-rose-600 mt-0.5">
            기한초과 {metrics.overdueCount}건
          </div>
        </div>

        <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-center">
          <div className="text-[10px] font-bold text-slate-500">고질적 반복미흡</div>
          <div className="text-xl font-black text-orange-600 mt-0.5">{metrics.totalRepeatDeficiencies}건</div>
          <div className="text-[9px] font-semibold text-orange-700 mt-0.5">
            반복률 {metrics.repeatRate}%
          </div>
        </div>

        <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-center">
          <div className="text-[10px] font-bold text-slate-500">재해사고 현황</div>
          <div className="text-xl font-black text-rose-600 mt-0.5">{metrics.accidentsTotalCount}건</div>
          <div className="text-[9px] font-semibold text-rose-700 mt-0.5">
            {metrics.accidentSitesCount}개 사업장
          </div>
        </div>
      </div>

      {/* C. 경영진 핵심 브리핑 요약 박스 (Gemini AI 연동 또는 데이터 기반 자동 요약) */}
      <div className="bg-indigo-50/60 border border-indigo-200/80 rounded-xl p-4 flex-1 flex flex-col justify-between">
        <div className="flex items-center justify-between border-b border-indigo-200/80 pb-2 mb-2">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-indigo-600 animate-ping"></span>
            <h3 className="font-black text-xs text-indigo-950 tracking-tight">
              경영진 핵심 요약 브리핑 (Executive Summary)
            </h3>
          </div>
          <span className="text-[9.5px] bg-white text-indigo-700 font-bold px-2 py-0.5 rounded border border-indigo-200">
            {aiSummary ? '지능형 AI 진단' : '데이터 기반 자동 종합'}
          </span>
        </div>

        <div className="text-[10.5pt] text-slate-800 leading-relaxed space-y-2 font-normal flex-1">
          {aiSummary ? (
            <div className="whitespace-pre-line text-slate-800 text-[10pt] leading-normal font-medium">
              {aiSummary}
            </div>
          ) : (
            <div className="space-y-2 text-[10pt]">
              <div className="flex items-start gap-2">
                <span className="font-black text-indigo-600 shrink-0">1.</span>
                <p>
                  <strong className="text-slate-900 font-bold">전국 사업장 점검 성과:</strong> 전국 {metrics.totalSitesCount}개 대상 사업장 중 {metrics.completedSitesCount}개소({metrics.completionRate}%)의 점검이 완료되었습니다. 평균 점검 성적은 <strong className="text-indigo-700 font-bold">{avgScore}점</strong>으로 집계되었습니다.
                </p>
              </div>

              <div className="flex items-start gap-2">
                <span className="font-black text-indigo-600 shrink-0">2.</span>
                <p>
                  <strong className="text-slate-900 font-bold">고위험 사업장 집중 관리:</strong> 종합 위험지수 측정 결과, 고위험 사업장 상위 그룹({top3RiskSites.length > 0 ? top3RiskSites.join(', ') : '없음'})에 대해 시급한 결함 제거 및 C-Level 지휘 현장 안전점검이 권장됩니다.
                </p>
              </div>

              <div className="flex items-start gap-2">
                <span className="font-black text-indigo-600 shrink-0">3.</span>
                <p>
                  <strong className="text-slate-900 font-bold">고질적 결함 및 취약 설비:</strong> 동일 문항 2회 연속 미흡이 발생한 고질적 결함은 총 <strong className="text-orange-700 font-bold">{metrics.totalRepeatDeficiencies}건</strong>이며, 취약 설비/공정 분야는 <strong className="text-slate-900 font-bold">&apos;{topVulnerableEq}&apos;</strong> 항목으로 기술적 정밀 개선 조치가 필요합니다.
                </p>
              </div>

              <div className="flex items-start gap-2">
                <span className="font-black text-indigo-600 shrink-0">4.</span>
                <p>
                  <strong className="text-slate-900 font-bold">지연 과제 및 재해 예방:</strong> 미조치 지적건 {metrics.openActionsCount}건 중 기한초과 지연건이 <strong className="text-rose-700 font-bold">{metrics.overdueCount}건</strong> 존재하므로, 즉각적인 담당자 지정 및 이행 예산 승인이 요구됩니다.
                </p>
              </div>
            </div>
          )}
        </div>

        <div className="bg-white rounded-lg p-2.5 border border-indigo-100 text-[9pt] text-slate-600 flex justify-between items-center mt-2 font-medium">
          <div>
            💡 <strong className="text-slate-800 font-bold">경영진 제언:</strong> 본 보고서는 A4 가로 인쇄 및 PDF 저장용 공식 문서이며, 차후 분기 안전보건 이사회 보고 자료로 활용됩니다.
          </div>
          <div className="font-bold text-indigo-700 text-[8.5pt]">
            SAFETY GUARDIANS C-LEVEL BOARD
          </div>
        </div>
      </div>
    </div>
  );
};
