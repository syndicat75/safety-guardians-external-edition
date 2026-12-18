import React from 'react';

interface ExecutiveReportRiskPageProps {
  quarter: string;
  metrics: any;
}

/**
 * [페이지 3] 사업장 위험지수(Risk Index) 분석 및 취약 설비 집계 (Risk Analysis)
 */
export const ExecutiveReportRiskPage: React.FC<ExecutiveReportRiskPageProps> = ({
  quarter,
  metrics
}) => {
  const topRiskSites = metrics.sortedRiskScores || [];
  const vulnerableEquipments = metrics.vulnerableEquipments || [];
  const maxEqDefect = vulnerableEquipments.length > 0
    ? Math.max(...vulnerableEquipments.map((e: any) => e.total))
    : 1;

  return (
    <div className="flex flex-col justify-between h-full space-y-3">
      {/* A. 섹션 헤더 */}
      <div className="border-b border-slate-200 pb-2">
        <h2 className="text-base font-black text-slate-900 tracking-tight flex items-center gap-2">
          <span className="w-2 h-4 bg-indigo-600 rounded-xs inline-block"></span>
          2. 사업장 위험지수(Risk Index) 분석 및 취약 분야
        </h2>
        <p className="text-[10px] text-slate-500 font-medium mt-0.5">
          {quarter} 결함 미조치, 기한초과 지연성, 반복률 등을 정밀 가중평가한 사업장별 위험 순위 및 취약 설비 분석입니다.
        </p>
      </div>

      {/* B. 위험지수 상위 사업장 랭킹 표 (Top 7) */}
      <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-2">
        <div className="flex items-center justify-between border-b border-slate-100 pb-1.5">
          <h3 className="font-black text-xs text-slate-800">■ 경영진 위험지수 상위 사업장 리스트</h3>
          <span className="text-[9pt] font-bold text-slate-500 bg-slate-100 px-2 py-0.5 rounded">
            위험 순위 오름차순
          </span>
        </div>

        <table className="w-full text-[8.5pt] text-left">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold">
              <th className="p-1.5 text-center w-10">순위</th>
              <th className="p-1.5 font-bold">사업장명</th>
              <th className="p-1.5 text-center">점검 성적</th>
              <th className="p-1.5 text-center">미조치</th>
              <th className="p-1.5 text-center">기한초과</th>
              <th className="p-1.5 text-center">반복미흡률</th>
              <th className="p-1.5 text-center">위험지수</th>
              <th className="p-1.5 text-center">위험등급</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 font-medium">
            {topRiskSites.length === 0 ? (
              <tr>
                <td colSpan={8} className="p-4 text-center text-slate-400 font-medium">
                  집계된 사업장 위험지수 데이터가 없습니다.
                </td>
              </tr>
            ) : (
              topRiskSites.slice(0, 7).map((site: any, idx: number) => {
                let badgeClass = 'bg-emerald-100 text-emerald-800 border-emerald-200';
                let label = '낮음';
                if (site.riskLevel === 'critical' || site.riskLevel === 'high') {
                  badgeClass = 'bg-rose-100 text-rose-800 border-rose-200 font-bold';
                  label = site.riskLevel === 'critical' ? '매우 높음' : '높음';
                } else if (site.riskLevel === 'medium') {
                  badgeClass = 'bg-amber-100 text-amber-800 border-amber-200';
                  label = '보통';
                }

                return (
                  <tr key={site.siteId} className={idx < 3 ? 'bg-rose-50/20' : ''}>
                    <td className="p-1.5 text-center font-bold text-slate-400">{idx + 1}</td>
                    <td className="p-1.5 font-bold text-slate-900">{site.siteName}</td>
                    <td className="p-1.5 text-center font-semibold text-slate-700">{site.inspectionScore}점</td>
                    <td className="p-1.5 text-center font-bold text-amber-700">{site.openActionsCount}건</td>
                    <td className="p-1.5 text-center font-bold text-rose-700">{site.overdueCount}건</td>
                    <td className="p-1.5 text-center text-slate-600">{site.repeatRate}%</td>
                    <td className="p-1.5 text-center font-black text-indigo-700 text-[9.5pt]">{site.totalRiskScore}점</td>
                    <td className="p-1.5 text-center">
                      <span className={`px-1.5 py-0.2 rounded text-[7.5pt] border ${badgeClass}`}>
                        {label}
                      </span>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* C. 위험지수 산출 로직 설명 박스 */}
      <div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-[8.5pt] text-slate-600 space-y-1">
        <div className="font-bold text-slate-800 text-[9pt]">※ 경영진 위험지수(Risk Index) 산출 가중치 모델</div>
        <p className="leading-normal">
          고위험 미조치(25%) + 기한초과 지연성(20%) + 반복 미흡 지적률(15%) + 점검 성적 역산 위험도(15%) + 조치 미완료율(10%) + 재해 강도(10%) + 평균 소요일 지연성(5%)을 다차원 가중 통합하여 산출합니다.
        </p>
      </div>

      {/* D. 취약 설비 및 위험 공정 결함 분석 (막대 그래프 시각화) */}
      <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-2">
        <div className="flex items-center justify-between border-b border-slate-100 pb-1.5">
          <h3 className="font-black text-xs text-slate-800">■ 취약 설비 및 위험 공정 지적 결함 분석 Top 5</h3>
          <span className="text-[8.5pt] font-bold text-slate-500">
            총 지적건수 및 진행중 건수
          </span>
        </div>

        <div className="space-y-2 text-[8.5pt]">
          {vulnerableEquipments.length === 0 ? (
            <div className="text-center py-3 text-slate-400 font-medium">
              개선조치 지적내역 기반 설비 분석 데이터가 없습니다.
            </div>
          ) : (
            vulnerableEquipments.slice(0, 5).map((eq: any, idx: number) => {
              const widthPct = Math.round((eq.total / maxEqDefect) * 100);

              return (
                <div key={eq.name} className="flex items-center gap-2">
                  <span className="font-bold text-slate-400 w-5 text-center shrink-0">{idx + 1}</span>
                  <span className="font-bold text-slate-800 w-36 shrink-0 truncate">{eq.name}</span>
                  <span className="font-bold text-slate-700 w-24 shrink-0 text-right">
                    총 {eq.total}건 <span className="text-amber-600 text-[8pt]">({eq.open}건 진행)</span>
                  </span>
                  
                  {/* 바 그래프 영역 (텍스트와 절대로 겹치지 않음) */}
                  <div className="flex-1 bg-slate-100 h-3 rounded-full overflow-hidden relative border border-slate-200/50">
                    <div
                      className="h-full bg-indigo-600 rounded-full"
                      style={{ width: `${widthPct}%` }}
                    ></div>
                  </div>
                  <span className="font-mono font-bold text-indigo-700 w-10 text-right shrink-0">{widthPct}%</span>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
