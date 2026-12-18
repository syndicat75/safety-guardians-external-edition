import React from 'react';

interface ExecutiveReportRepeatPageProps {
  quarter: string;
  metrics: any;
}

/**
 * [페이지 4] 반복 미흡 및 적용 평가영역 분석 (Repeat Deficiencies & Section Trends)
 */
export const ExecutiveReportRepeatPage: React.FC<ExecutiveReportRepeatPageProps> = ({
  quarter,
  metrics
}) => {
  const repeatList = metrics.repeatDeficienciesList || [];
  const quarterComparison = metrics.quarterComparison || [];
  const categoryAverages = metrics.categoryAverages || { hazard: null, system: null, officer: null };

  return (
    <div className="flex flex-col justify-between h-full space-y-3">
      {/* A. 섹션 헤더 */}
      <div className="border-b border-slate-200 pb-2">
        <h2 className="text-base font-black text-slate-900 tracking-tight flex items-center gap-2">
          <span className="w-2 h-4 bg-indigo-600 rounded-xs inline-block"></span>
          3. 고질적 반복 미흡 및 적용 평가영역 분석
        </h2>
        <p className="text-[10px] text-slate-500 font-medium mt-0.5">
          2회 이상 연속 지적된 결함 리스트, 분기 평가 영역별 평균 득점률 및 전분기 대비 점수 등락 현황입니다.
        </p>
      </div>

      {/* B. 고질적 반복 지적 미흡 리스트 (Top 5) */}
      <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-2">
        <div className="flex items-center justify-between border-b border-slate-100 pb-1.5">
          <h3 className="font-black text-xs text-slate-800">■ 고질적 연속 지적 미흡 결함 목록 Top 5</h3>
          <span className="text-[8.5pt] font-bold text-orange-700 bg-orange-50 px-2 py-0.5 rounded border border-orange-200">
            총 {repeatList.length}건 감지
          </span>
        </div>

        <div className="space-y-1.5 text-[8.5pt]">
          {repeatList.length === 0 ? (
            <div className="text-center py-4 text-emerald-700 font-bold bg-emerald-50/50 rounded-lg border border-emerald-200/60">
              ✅ 동일 문항 연속 2회 이상 &apos;미흡&apos;이 발생한 사업장 결함이 없습니다. (안전 관리 상태 우수)
            </div>
          ) : (
            repeatList.slice(0, 5).map((item: any, idx: number) => (
              <div key={item.id || idx} className="bg-orange-50/30 border border-orange-200/60 rounded-lg p-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-1 min-w-0">
                  <span className="font-black text-orange-800 text-[8pt] bg-orange-100 border border-orange-200 px-1.5 py-0.2 rounded shrink-0">
                    {item.continuousCount}회 연속 미흡
                  </span>
                  <span className="font-bold text-slate-900 shrink-0">{item.siteName}</span>
                  <span className="text-slate-300">|</span>
                  <span className="text-slate-600 font-medium text-[8pt] shrink-0">{item.division}</span>
                  <span className="text-slate-300">|</span>
                  <p className="text-slate-800 font-semibold truncate flex-1">{item.question}</p>
                </div>
                <span className="text-[8pt] font-bold text-slate-600 bg-white border border-slate-200 px-2 py-0.5 rounded shrink-0">
                  설비: {item.equipmentName || '공정일반'}
                </span>
              </div>
            ))
          )}
        </div>
      </div>

      {/* C. 적용 평가영역별 평균 득점률 및 전분기 점수 비교 2컬럼 레이아웃 */}
      <div className="grid grid-cols-2 gap-3">
        {/* C-1. 평가영역별 평균 득점률 카드 */}
        <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-2.5">
          <div className="flex justify-between items-center border-b border-slate-100 pb-1.5">
            <h3 className="font-black text-xs text-slate-800">■ 적용 평가영역별 평균 득점률 ({quarter})</h3>
            <span className="text-[8.5pt] font-bold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded">
              {metrics.currentScope?.applicableSectionIds?.length || 0}개 영역 적용
            </span>
          </div>

          <div className="space-y-3 text-[8.5pt]">
            {/* 1. 위험요인 파악 및 통제 */}
            <div className="space-y-1">
              <div className="flex justify-between font-bold text-slate-800">
                <span>1. 위험요인 파악 및 통제</span>
                {categoryAverages.hazard !== null ? (
                  <span className="font-mono text-emerald-600 font-black">{categoryAverages.hazard}%</span>
                ) : (
                  <span className="text-slate-400 text-[8pt]">점검 제외</span>
                )}
              </div>
              <div className="w-full bg-slate-100 h-2.5 rounded-full overflow-hidden border border-slate-200/50">
                <div
                  className="h-full bg-emerald-500 rounded-full"
                  style={{ width: `${categoryAverages.hazard || 0}%` }}
                ></div>
              </div>
            </div>

            {/* 2. 안전보건관리체계 */}
            <div className="space-y-1">
              <div className="flex justify-between font-bold text-slate-800">
                <span>2. 안전보건관리체계</span>
                {categoryAverages.system !== null ? (
                  <span className="font-mono text-indigo-600 font-black">{categoryAverages.system}%</span>
                ) : (
                  <span className="text-slate-400 text-[8pt]">점검 제외</span>
                )}
              </div>
              <div className="w-full bg-slate-100 h-2.5 rounded-full overflow-hidden border border-slate-200/50">
                <div
                  className="h-full bg-indigo-600 rounded-full"
                  style={{ width: `${categoryAverages.system || 0}%` }}
                ></div>
              </div>
            </div>

            {/* 3. 직책자별 평가항목 */}
            <div className="space-y-1">
              <div className="flex justify-between font-bold text-slate-800">
                <span>3. 직책자별 평가항목 (안전보건방침)</span>
                {categoryAverages.officer !== null ? (
                  <span className="font-mono text-amber-600 font-black">{categoryAverages.officer}%</span>
                ) : (
                  <span className="text-slate-400 text-[8pt]">점검 제외</span>
                )}
              </div>
              <div className="w-full bg-slate-100 h-2.5 rounded-full overflow-hidden border border-slate-200/50">
                <div
                  className="h-full bg-amber-500 rounded-full"
                  style={{ width: `${categoryAverages.officer || 0}%` }}
                ></div>
              </div>
            </div>
          </div>
        </div>

        {/* C-2. 분기별 점검 성적 등락 현황 표 카드 */}
        <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-2">
          <div className="flex justify-between items-center border-b border-slate-100 pb-1.5">
            <h3 className="font-black text-xs text-slate-800">■ 분기별 성적 등락 현황 (전분기 대비)</h3>
            <span className="text-[8.5pt] font-bold text-slate-500">
              전기 대조 비교
            </span>
          </div>

          <table className="w-full text-[8pt] text-left">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold">
                <th className="p-1">사업장명</th>
                <th className="p-1 text-center">직전 점수</th>
                <th className="p-1 text-center">이번 점수</th>
                <th className="p-1 text-center">증감치</th>
                <th className="p-1 text-center">추세</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-medium">
              {quarterComparison.length === 0 ? (
                <tr>
                  <td colSpan={5} className="p-3 text-center text-slate-400">
                    전기 대조 가능 점수가 없습니다.
                  </td>
                </tr>
              ) : (
                quarterComparison.slice(0, 5).map((comp: any) => {
                  let badge = 'bg-slate-100 text-slate-600';
                  let trendText = '유지';
                  if (comp.status === '개선') {
                    badge = 'bg-emerald-100 text-emerald-800 font-bold';
                    trendText = '▲ 개선';
                  } else if (comp.status === '악화') {
                    badge = 'bg-rose-100 text-rose-800 font-bold';
                    trendText = '▼ 악화';
                  }

                  return (
                    <tr key={comp.siteId}>
                      <td className="p-1 font-bold text-slate-900">{comp.siteName}</td>
                      <td className="p-1 text-center text-slate-500">{comp.prevScore ?? '-'}점</td>
                      <td className="p-1 text-center font-bold text-slate-800">{comp.currentScore}점</td>
                      <td className={`p-1 text-center font-black ${comp.variance > 0 ? 'text-emerald-600' : comp.variance < 0 ? 'text-rose-600' : 'text-slate-500'}`}>
                        {comp.variance > 0 ? `+${comp.variance}` : comp.variance}
                      </td>
                      <td className="p-1 text-center">
                        <span className={`px-1.5 py-0.2 rounded text-[7.5pt] ${badge}`}>
                          {trendText}
                        </span>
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
  );
};
