import React from 'react';

interface ExecutiveReportAccidentPageProps {
  quarter: string;
  metrics: any;
  accidents: any[];
}

/**
 * [페이지 5] 재해사고 현황 분석 및 경영진 의사결정 우선순위 (Accident Analysis & Priorities)
 */
export const ExecutiveReportAccidentPage: React.FC<ExecutiveReportAccidentPageProps> = ({
  quarter,
  metrics,
  accidents
}) => {
  const accidentRelation = metrics.accidentRelation || {};

  // 상해 부위별 집계 (injuryBodyParts)
  const partCounts: Record<string, number> = {};
  const classCounts: Record<string, number> = {};

  if (Array.isArray(accidents)) {
    accidents.forEach(acc => {
      if (acc.injuryBodyParts && Array.isArray(acc.injuryBodyParts)) {
        acc.injuryBodyParts.forEach((ib: any) => {
          if (ib.part) partCounts[ib.part] = (partCounts[ib.part] || 0) + 1;
        });
      }
      if (acc.injuryClassifications && Array.isArray(acc.injuryClassifications)) {
        acc.injuryClassifications.forEach((ic: any) => {
          const label = ic;
          classCounts[label] = (classCounts[label] || 0) + 1;
        });
      }
      // 백업: accidentType 또는 summary 활용
      if (!acc.injuryBodyParts?.length && acc.accidentType) {
        partCounts['전신/기타'] = (partCounts['전신/기타'] || 0) + 1;
      }
      if (!acc.injuryClassifications?.length && acc.accidentType) {
        classCounts[acc.accidentType] = (classCounts[acc.accidentType] || 0) + 1;
      }
    });
  }

  const sortedBodyParts = Object.entries(partCounts)
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);

  const sortedInjuryTypes = Object.entries(classCounts)
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);

  const maxBodyPart = sortedBodyParts.length > 0 ? Math.max(...sortedBodyParts.map(p => p.count)) : 1;
  const maxInjuryType = sortedInjuryTypes.length > 0 ? Math.max(...sortedInjuryTypes.map(t => t.count)) : 1;

  return (
    <div className="flex flex-col justify-between h-full space-y-3">
      {/* A. 섹션 헤더 */}
      <div className="border-b border-slate-200 pb-2">
        <h2 className="text-base font-black text-slate-900 tracking-tight flex items-center gap-2">
          <span className="w-2 h-4 bg-indigo-600 rounded-xs inline-block"></span>
          4. 재해사고 현황 분석 및 경영진 이행 제언
        </h2>
        <p className="text-[10px] text-slate-500 font-medium mt-0.5">
          {quarter} 재해사고와 점검 점수 간의 상관관계, 상해 부위/종류별 피해 누적 통계 및 향후 30일 이내 경영진 의사결정 과제입니다.
        </p>
      </div>

      {/* B. 사고-점검 상관 분석 요약 박스 */}
      <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 flex items-center justify-between gap-3 text-[8.5pt]">
        <div className="space-y-0.5 flex-1">
          <div className="font-bold text-slate-900 text-[9pt] flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-rose-600"></span>
            재해사고 발생 사업장 대 무사고 사업장 점검 성적 대조 분석
          </div>
          <p className="text-slate-600 leading-normal">
            {accidentRelation.correlationSummary || '사고 발생 공장의 평균 점검 성적은 무사고 공장 대비 낮은 경향을 보입니다.'}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="bg-rose-100/80 border border-rose-200 rounded-lg p-2 text-center w-28">
            <div className="text-[8pt] font-bold text-rose-800">재해사고 공장</div>
            <div className="text-sm font-black text-rose-900 mt-0.5">
              {accidentRelation.avgAccidentSiteScore ? `${accidentRelation.avgAccidentSiteScore}점` : '자료 없음'}
            </div>
            <div className="text-[7.5pt] text-rose-700">점검 평균</div>
          </div>

          <div className="bg-emerald-100/80 border border-emerald-200 rounded-lg p-2 text-center w-28">
            <div className="text-[8pt] font-bold text-emerald-800">무사고 공장</div>
            <div className="text-sm font-black text-emerald-900 mt-0.5">
              {accidentRelation.avgSafeSiteScore ? `${accidentRelation.avgSafeSiteScore}점` : '자료 없음'}
            </div>
            <div className="text-[7.5pt] text-emerald-700">점검 평균</div>
          </div>
        </div>
      </div>

      {/* C. 상해 부위 Top 6 & 상해 종류 Top 6 (2컬럼 막대 그래프) */}
      <div className="grid grid-cols-2 gap-3">
        {/* C-1. 상해 부위별 피해 누적 Top 6 */}
        <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-2">
          <div className="flex items-center justify-between border-b border-slate-100 pb-1.5">
            <h3 className="font-black text-xs text-slate-800">■ 상해 부위별 피해 누적 Top 6</h3>
            <span className="text-[8.5pt] font-bold text-slate-500">
              신체 피해 발생 부위
            </span>
          </div>

          <div className="space-y-1.5 text-[8pt]">
            {sortedBodyParts.length === 0 ? (
              <div className="text-center py-4 text-slate-400 font-medium">
                선택한 기간에 집계된 상해 부위 데이터가 없습니다.
              </div>
            ) : (
              sortedBodyParts.map((p, idx) => {
                const widthPct = Math.round((p.count / maxBodyPart) * 100);
                return (
                  <div key={p.name} className="flex items-center gap-1.5">
                    <span className="font-bold text-slate-400 w-4 text-center shrink-0">{idx + 1}</span>
                    <span className="font-bold text-slate-800 w-20 shrink-0 truncate">{p.name}</span>
                    <span className="font-bold text-slate-700 w-10 text-right shrink-0">{p.count}건</span>
                    <div className="flex-1 bg-slate-100 h-2.5 rounded-full overflow-hidden relative border border-slate-200/50">
                      <div className="h-full bg-rose-500 rounded-full" style={{ width: `${widthPct}%` }}></div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* C-2. 상해 종류별 피해 발생 빈도 Top 6 */}
        <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-2">
          <div className="flex items-center justify-between border-b border-slate-100 pb-1.5">
            <h3 className="font-black text-xs text-slate-800">■ 상해 종류별 피해 발생 빈도 Top 6</h3>
            <span className="text-[8.5pt] font-bold text-slate-500">
              손상 병원 진단 형태
            </span>
          </div>

          <div className="space-y-1.5 text-[8pt]">
            {sortedInjuryTypes.length === 0 ? (
              <div className="text-center py-4 text-slate-400 font-medium">
                선택한 기간에 집계된 상해 종류 데이터가 없습니다.
              </div>
            ) : (
              sortedInjuryTypes.map((t, idx) => {
                const widthPct = Math.round((t.count / maxInjuryType) * 100);
                return (
                  <div key={t.name} className="flex items-center gap-1.5">
                    <span className="font-bold text-slate-400 w-4 text-center shrink-0">{idx + 1}</span>
                    <span className="font-bold text-slate-800 w-20 shrink-0 truncate">{t.name}</span>
                    <span className="font-bold text-slate-700 w-10 text-right shrink-0">{t.count}건</span>
                    <div className="flex-1 bg-slate-100 h-2.5 rounded-full overflow-hidden relative border border-slate-200/50">
                      <div className="h-full bg-indigo-600 rounded-full" style={{ width: `${widthPct}%` }}></div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* D. 경영진 30일 이내 우선 추진 과제 제언 박스 */}
      <div className="bg-indigo-900 text-white rounded-xl p-3 space-y-1.5 shadow-xs">
        <div className="flex items-center justify-between border-b border-indigo-800 pb-1">
          <h3 className="font-black text-xs text-indigo-200 flex items-center gap-1.5">
            📌 향후 30일 이내 경영진 핵심 의사결정 및 이행 우선순위
          </h3>
          <span className="text-[8pt] bg-indigo-800 text-indigo-300 font-bold px-2 py-0.5 rounded">
            C-Level Action Plan
          </span>
        </div>

        <div className="grid grid-cols-3 gap-2 text-[8pt] text-slate-200">
          <div className="bg-indigo-950/80 p-2 rounded-lg border border-indigo-800/80 space-y-0.5">
            <div className="font-black text-amber-400">1. 장기 기한초과 결함 조치</div>
            <p className="text-slate-300 leading-normal">
              31일 이상 지연된 {metrics.delay31Plus || 0}건의 기한초과 과제에 대해 담당 사업장 예산 조속 집행 및 결점 즉시 조치.
            </p>
          </div>

          <div className="bg-indigo-950/80 p-2 rounded-lg border border-indigo-800/80 space-y-0.5">
            <div className="font-black text-indigo-300">2. 취약 설비 방호장치 보강</div>
            <p className="text-slate-300 leading-normal">
              지적 빈도가 가장 높은 취약 공정/설비에 대해 정밀 엔지니어링 진단 및 비상정지 장치 보강.
            </p>
          </div>

          <div className="bg-indigo-950/80 p-2 rounded-lg border border-indigo-800/80 space-y-0.5">
            <div className="font-black text-emerald-400">3. 반복 결함 사업장 특별 지도</div>
            <p className="text-slate-300 leading-normal">
              2회 이상 연속 미흡 판정을 받은 {metrics.totalRepeatDeficiencies || 0}건의 고질 사업장에 대해 C-Level 현장 지도실시.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
