/**
 * @file WorkplaceScoreBarChart.tsx
 * @description 경영진 및 관리자용 "사업장별 점검점수 현황" 막대그래프 및 상세 집계표 컴포넌트입니다.
 *              - X축: 사업장명, Y축: 점검점수 (0~100점)
 *              - 점수 높은 순 내림차순 정렬 (최고 점수 사업장이 가장 왼쪽에 배치)
 *              - 막대 상단에 실제 점수 레이블 표출
 *              - 등급별 색상 구분 (우수: 파랑/초록, 보통: 주황, 미흡: 빨강)
 *              - 전분기 대비 점수 증감치(▲/▼/-) 툴팁 및 집계표 동시 표시
 *              - SVG 벡터 기반으로 브라우저 확대/축소 및 A4 인쇄/PDF 저장 시 100% 선명도 보장
 *              - 인쇄 및 시인성 보조를 위한 사업장별 점수 표(Rank Table) 기본 탑재
 */

import React, { useState, useMemo } from 'react';
import { 
  Trophy, TrendingUp, TrendingDown, Minus, 
  BarChart3, Table as TableIcon, 
  Info, Filter, Sparkles, Building2
} from 'lucide-react';
import { WorkplaceScoreItem, WorkplaceScoreSummaryStats } from '../../utils/workplaceScoreUtils';
import { logFunctionCall, logEvent } from '../../utils/logger';

export interface WorkplaceScoreBarChartProps {
  /** 사업장별 점수 데이터 목록 (점수 높은 순 정렬된 배열 권장) */
  items: WorkplaceScoreItem[];
  /** 종합 요약 통계 (선택) */
  stats?: WorkplaceScoreSummaryStats;
  /** 기준 분기 또는 기간 문자열 (예: "2026년 2분기") */
  periodTitle?: string;
  /** 서브 타이틀 설명 문구 */
  subtitle?: string;
  /** 차트 제목 (기본값: "사업장별 점검점수 현황") */
  title?: string;
  /** 집계표 기본 표시 여부 (기본값: true) */
  showTable?: boolean;
  /** 인쇄 전용 모드 여부 (인쇄 모드일 경우 높이 및 폰트 지면 최적화) */
  isPrintMode?: boolean;
  /** 사업장 클릭 시 이벤트 핸들러 */
  onSelectWorkplace?: (workplaceId: string, inspectionId?: string) => void;
  /** 추가 클래스명 */
  className?: string;
}

/**
 * 사업장별 점검점수 현황 막대그래프 & 집계표 컴포넌트
 */
export default function WorkplaceScoreBarChart({
  items,
  stats,
  periodTitle,
  subtitle,
  title = '사업장별 점검점수 현황',
  showTable = true,
  isPrintMode = false,
  onSelectWorkplace,
  className = ''
}: WorkplaceScoreBarChartProps): React.JSX.Element {
  logFunctionCall('WorkplaceScoreBarChart.Render', {
    itemCount: items.length,
    periodTitle,
    isPrintMode
  });

  const [hoveredItem, setHoveredItem] = useState<WorkplaceScoreItem | null>(null);
  const [activeTab, setActiveTab] = useState<'ALL' | 'CHART_ONLY' | 'TABLE_ONLY'>('ALL');
  const [regionFilter, setRegionFilter] = useState<string>('전체');

  // 고유 권역 목록 추출
  const availableRegions = useMemo(() => {
    const set = new Set<string>();
    items.forEach(i => {
      if (i.region) set.add(i.region);
    });
    return ['전체', ...Array.from(set)];
  }, [items]);

  // 권역 필터 적용
  const filteredItems = useMemo(() => {
    if (regionFilter === '전체') return items;
    return items.filter(i => i.region === regionFilter);
  }, [items, regionFilter]);

  // SVG 차트 크기 및 치수 계산
  const chartHeight = isPrintMode ? 260 : 320;
  const marginTop = 45;
  const marginBottom = 65;
  const marginLeft = 45;
  const marginRight = 25;

  // 막대 개수에 따른 너비 산정 (최소 600px, 1개당 40px 안팎)
  const barCount = filteredItems.length;
  const barWidth = barCount > 20 ? 22 : barCount > 12 ? 28 : barCount > 6 ? 38 : 50;
  const gap = barCount > 20 ? 10 : barCount > 12 ? 14 : barCount > 6 ? 20 : 30;
  
  // 전체 viewBox 폭 계산
  const innerChartWidth = Math.max(500, barCount * (barWidth + gap));
  const viewBoxWidth = innerChartWidth + marginLeft + marginRight;
  const viewBoxHeight = chartHeight;
  const plotAreaHeight = viewBoxHeight - marginTop - marginBottom;

  // Y축 척도: 0점 ~ 100점
  const maxScoreScale = 100;
  const yTicks = [0, 20, 40, 60, 70, 80, 85, 90, 100];

  return (
    <div className={`bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden ${className} print:border-slate-300 print:shadow-none print:rounded-lg`}>
      {/* 1. 컴포넌트 헤더 */}
      <div className="p-4 sm:p-5 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-3 bg-gradient-to-r from-slate-50/80 via-white to-indigo-50/20 print:bg-white print:p-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="p-1.5 rounded-lg bg-indigo-600 text-white shadow-xs print:hidden">
              <BarChart3 className="w-4 h-4" />
            </span>
            <span className="w-2.5 h-4.5 bg-indigo-600 rounded-xs inline-block hidden print:inline-block"></span>
            <h3 className="font-black text-slate-900 text-sm sm:text-base tracking-tight flex items-center gap-2">
              {title}
              {periodTitle && (
                <span className="text-xs font-bold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded-md border border-indigo-200/60 print:text-slate-700 print:bg-slate-100 print:border-slate-300">
                  {periodTitle}
                </span>
              )}
            </h3>
          </div>
          <p className="text-xs text-slate-500 font-medium mt-1 print:text-[10px]">
            {subtitle || '사업장별 종합 점검 점수를 높은 순으로 정렬하여 비교 분석하며, 등급별 색상 및 전분기 대비 증감을 제공합니다.'}
          </p>
        </div>

        {/* 뷰 모드 및 권역 필터 (화면용) */}
        {!isPrintMode && (
          <div className="flex items-center gap-2 self-start md:self-auto flex-wrap print:hidden">
            {/* 권역 선택 드롭다운 */}
            {availableRegions.length > 2 && (
              <div className="flex items-center gap-1.5 bg-slate-100/90 rounded-xl px-2.5 py-1 border border-slate-200 text-xs">
                <Filter className="w-3.5 h-3.5 text-slate-500" />
                <select
                  value={regionFilter}
                  onChange={(e) => {
                    logEvent('FILTER', `WorkplaceScoreBarChart region filtered: ${e.target.value}`);
                    setRegionFilter(e.target.value);
                  }}
                  className="bg-transparent font-bold text-slate-700 outline-none cursor-pointer text-xs"
                >
                  {availableRegions.map(r => (
                    <option key={r} value={r}>{r === '전체' ? '전체 권역' : r}</option>
                  ))}
                </select>
              </div>
            )}

            {/* 범례 요약 배지 */}
            <div className="hidden lg:flex items-center gap-2 text-[11px] font-bold text-slate-600 bg-slate-50 px-3 py-1 rounded-xl border border-slate-200">
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-full bg-blue-600"></span> 우수 (85점↑)
              </span>
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-full bg-amber-500"></span> 보통 (70~84)
              </span>
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-full bg-rose-600"></span> 미흡 (70점↓)
              </span>
            </div>

            {/* 탭 전환 (전체/차트만/표만) */}
            <div className="flex bg-slate-100 p-0.5 rounded-xl text-xs font-bold text-slate-600">
              <button
                onClick={() => setActiveTab('ALL')}
                className={`px-2.5 py-1 rounded-lg transition-all cursor-pointer ${activeTab === 'ALL' ? 'bg-white text-indigo-700 shadow-xs' : 'hover:text-slate-900'}`}
              >
                전체
              </button>
              <button
                onClick={() => setActiveTab('CHART_ONLY')}
                className={`px-2.5 py-1 rounded-lg transition-all cursor-pointer ${activeTab === 'CHART_ONLY' ? 'bg-white text-indigo-700 shadow-xs' : 'hover:text-slate-900'}`}
              >
                그래프만
              </button>
              <button
                onClick={() => setActiveTab('TABLE_ONLY')}
                className={`px-2.5 py-1 rounded-lg transition-all cursor-pointer ${activeTab === 'TABLE_ONLY' ? 'bg-white text-indigo-700 shadow-xs' : 'hover:text-slate-900'}`}
              >
                표만
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 2. 핵심 통계 배지 스트립 (요약 통계) */}
      {stats && stats.totalCount > 0 && (
        <div className="px-4 py-2.5 bg-slate-50/90 border-b border-slate-100 grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-2 text-xs print:grid-cols-6 print:py-1.5 print:bg-white print:border-slate-200">
          <div className="flex flex-col">
            <span className="text-[10px] font-bold text-slate-400">평가 사업장</span>
            <span className="font-black text-slate-800">{stats.totalCount}개소</span>
          </div>
          <div className="flex flex-col">
            <span className="text-[10px] font-bold text-slate-400">전국 평균 점수</span>
            <span className="font-black text-indigo-700">{stats.averageScore}점</span>
          </div>
          <div className="flex flex-col">
            <span className="text-[10px] font-bold text-slate-400">최고점 (1위)</span>
            <span className="font-black text-blue-700 truncate" title={`${stats.highest.workplaceName} (${stats.highest.score}점)`}>
              {stats.highest.workplaceName} ({stats.highest.score}점)
            </span>
          </div>
          <div className="flex flex-col">
            <span className="text-[10px] font-bold text-slate-400">최저점</span>
            <span className="font-black text-rose-700 truncate" title={`${stats.lowest.workplaceName} (${stats.lowest.score}점)`}>
              {stats.lowest.workplaceName} ({stats.lowest.score}점)
            </span>
          </div>
          <div className="flex flex-col">
            <span className="text-[10px] font-bold text-slate-400">등급 분포 (우수/보통/미흡)</span>
            <span className="font-bold text-slate-700">
              <span className="text-blue-600 font-extrabold">{stats.excellentCount}</span> /{' '}
              <span className="text-amber-600 font-extrabold">{stats.moderateCount}</span> /{' '}
              <span className="text-rose-600 font-extrabold">{stats.poorCount}</span>
            </span>
          </div>
          <div className="flex flex-col">
            <span className="text-[10px] font-bold text-slate-400">전분기 대비 개선</span>
            <span className="font-bold text-emerald-700 flex items-center gap-1">
              <TrendingUp className="w-3 h-3 text-emerald-600" />
              {stats.improvedCount}개소 상승
            </span>
          </div>
        </div>
      )}

      {/* 3. SVG 막대그래프 영역 */}
      {(activeTab === 'ALL' || activeTab === 'CHART_ONLY') && (
        <div className="p-4 sm:p-5 overflow-x-auto print:p-2 print:overflow-visible">
          {filteredItems.length === 0 ? (
            <div className="py-12 text-center text-slate-400 font-medium text-xs">
              선택한 조건에 해당하는 사업장 점검 데이터가 없습니다.
            </div>
          ) : (
            <div className="relative min-w-full flex justify-center">
              {/* 인쇄 시 정확한 컬러 강제 적용 인라인 스타일 */}
              <style dangerouslySetInnerHTML={{ __html: `
                .chart-bar-blue { fill: #2563eb !important; background-color: #2563eb !important; }
                .chart-bar-emerald { fill: #10b981 !important; background-color: #10b981 !important; }
                .chart-bar-amber { fill: #f59e0b !important; background-color: #f59e0b !important; }
                .chart-bar-orange { fill: #ea580c !important; background-color: #ea580c !important; }
                .chart-bar-rose { fill: #ef4444 !important; background-color: #ef4444 !important; }
              `}} />

              <svg
                viewBox={`0 0 ${viewBoxWidth} ${viewBoxHeight}`}
                className="w-full h-auto max-w-full font-sans select-none"
                style={{ maxHeight: isPrintMode ? '250px' : '360px' }}
              >
                <defs>
                  {/* 기준선 그라디언트 및 필터 */}
                  <linearGradient id="scoreBarHoverGlow" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#ffffff" stopOpacity="0.3" />
                    <stop offset="100%" stopColor="#000000" stopOpacity="0.1" />
                  </linearGradient>
                  
                  {/* 우수/보통/미흡 그라디언트 */}
                  <linearGradient id="grad-blue" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#3b82f6" />
                    <stop offset="100%" stopColor="#1d4ed8" />
                  </linearGradient>
                  <linearGradient id="grad-emerald" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#34d399" />
                    <stop offset="100%" stopColor="#059669" />
                  </linearGradient>
                  <linearGradient id="grad-amber" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#fbbf24" />
                    <stop offset="100%" stopColor="#d97706" />
                  </linearGradient>
                  <linearGradient id="grad-orange" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#fb923c" />
                    <stop offset="100%" stopColor="#c2410c" />
                  </linearGradient>
                  <linearGradient id="grad-rose" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#f87171" />
                    <stop offset="100%" stopColor="#dc2626" />
                  </linearGradient>
                </defs>

                {/* Y축 보조 그리드 라인 (0, 20, 40, 60, 80, 100) */}
                {[0, 20, 40, 60, 80, 100].map(val => {
                  const y = marginTop + plotAreaHeight - (val / maxScoreScale) * plotAreaHeight;
                  return (
                    <g key={`grid-${val}`}>
                      <line
                        x1={marginLeft}
                        y1={y}
                        x2={viewBoxWidth - marginRight}
                        y2={y}
                        stroke={val === 0 ? '#64748b' : '#e2e8f0'}
                        strokeWidth={val === 0 ? 1.5 : 1}
                        strokeDasharray={val === 0 ? 'none' : '3 3'}
                      />
                      <text
                        x={marginLeft - 8}
                        y={y + 3.5}
                        textAnchor="end"
                        fontSize={isPrintMode ? "8.5" : "9.5"}
                        fontWeight="600"
                        fill="#64748b"
                      >
                        {val}
                      </text>
                    </g>
                  );
                })}

                {/* 우수 기준선(85점) 및 미흡 기준선(70점) 가이드라인 */}
                {(() => {
                  const y85 = marginTop + plotAreaHeight - (85 / maxScoreScale) * plotAreaHeight;
                  const y70 = marginTop + plotAreaHeight - (70 / maxScoreScale) * plotAreaHeight;
                  return (
                    <>
                      <line
                        x1={marginLeft}
                        y1={y85}
                        x2={viewBoxWidth - marginRight}
                        y2={y85}
                        stroke="#3b82f6"
                        strokeWidth="1"
                        strokeDasharray="4 2"
                        opacity="0.4"
                      />
                      <text
                        x={viewBoxWidth - marginRight + 2}
                        y={y85 + 3}
                        fontSize="7.5"
                        fontWeight="700"
                        fill="#2563eb"
                        opacity="0.7"
                      >
                        우수 (85점)
                      </text>

                      <line
                        x1={marginLeft}
                        y1={y70}
                        x2={viewBoxWidth - marginRight}
                        y2={y70}
                        stroke="#f59e0b"
                        strokeWidth="1"
                        strokeDasharray="4 2"
                        opacity="0.4"
                      />
                      <text
                        x={viewBoxWidth - marginRight + 2}
                        y={y70 + 3}
                        fontSize="7.5"
                        fontWeight="700"
                        fill="#d97706"
                        opacity="0.7"
                      >
                        보통 (70점)
                      </text>
                    </>
                  );
                })()}

                {/* 막대 렌더링 (점수 높은 순 내림차순 정렬) */}
                {filteredItems.map((item, index) => {
                  const x = marginLeft + index * (barWidth + gap) + gap / 2;
                  const barH = Math.max(2, (item.currentScore / maxScoreScale) * plotAreaHeight);
                  const y = marginTop + plotAreaHeight - barH;
                  const isHovered = hoveredItem?.workplaceId === item.workplaceId;

                  // 막대 그라디언트 / 단색 결정
                  let fillUrl = 'url(#grad-blue)';
                  if (item.currentScore >= 90) fillUrl = 'url(#grad-blue)';
                  else if (item.currentScore >= 85) fillUrl = 'url(#grad-emerald)';
                  else if (item.currentScore >= 70) fillUrl = 'url(#grad-amber)';
                  else if (item.currentScore >= 60) fillUrl = 'url(#grad-orange)';
                  else fillUrl = 'url(#grad-rose)';

                  // 순위 (1위는 금색 왕관, 2위/3위 강조)
                  const isFirst = index === 0;

                  return (
                    <g
                      key={item.workplaceId}
                      className="cursor-pointer transition-all"
                      onMouseEnter={() => setHoveredItem(item)}
                      onMouseLeave={() => setHoveredItem(null)}
                      onClick={() => {
                        logEvent('CLICK', `WorkplaceScoreBar selected: ${item.workplaceName}`, { id: item.workplaceId });
                        if (onSelectWorkplace) {
                          onSelectWorkplace(item.workplaceId, item.inspectionId);
                        }
                      }}
                    >
                      {/* 마우스 호버 시 배경 하이라이트 */}
                      {isHovered && (
                        <rect
                          x={x - gap / 4}
                          y={marginTop}
                          width={barWidth + gap / 2}
                          height={plotAreaHeight + marginBottom}
                          fill="#f8fafc"
                          rx="6"
                          opacity="0.8"
                        />
                      )}

                      {/* 1위 특별 왕관 또는 순위 뱃지 */}
                      {isFirst && (
                        <text
                          x={x + barWidth / 2}
                          y={y - 20}
                          textAnchor="middle"
                          fontSize="11"
                        >
                          👑
                        </text>
                      )}

                      {/* 막대 위에 실제 점수 표시 (요구사항: 각 막대 위에 실제 점수를 표시) */}
                      <text
                        x={x + barWidth / 2}
                        y={y - (isFirst ? 8 : 6)}
                        textAnchor="middle"
                        fontSize={isPrintMode ? "9" : "10"}
                        fontWeight="800"
                        fill={isHovered ? item.colorHex : '#1e293b'}
                        className="transition-colors"
                      >
                        {item.currentScore}
                      </text>

                      {/* 메인 막대 (둥근 모서리) */}
                      <rect
                        x={x}
                        y={y}
                        width={barWidth}
                        height={barH}
                        rx={barWidth > 30 ? 4 : 3}
                        fill={fillUrl}
                        stroke={isHovered ? '#0f172a' : item.colorHex}
                        strokeWidth={isHovered ? 1.5 : 0.5}
                        className="transition-all duration-200"
                        style={{
                          filter: isHovered ? 'drop-shadow(0 4px 6px rgba(0,0,0,0.15))' : 'none'
                        }}
                      />

                      {/* 전분기 대비 증감 표시 화살표 (막대 내부 또는 상단) */}
                      {item.variance !== null && (
                        <g opacity={isHovered ? 1 : 0.85}>
                          <rect
                            x={x + barWidth / 2 - 13}
                            y={Math.min(y + barH - 18, y + 4)}
                            width="26"
                            height="12"
                            rx="3"
                            fill="rgba(255,255,255,0.85)"
                          />
                          <text
                            x={x + barWidth / 2}
                            y={Math.min(y + barH - 18, y + 4) + 9}
                            textAnchor="middle"
                            fontSize="7.5"
                            fontWeight="800"
                            fill={item.trend === 'UP' ? '#059669' : item.trend === 'DOWN' ? '#dc2626' : '#64748b'}
                          >
                            {item.trend === 'UP' ? `▲${item.variance}` : item.trend === 'DOWN' ? `▼${Math.abs(item.variance)}` : '-'}
                          </text>
                        </g>
                      )}

                      {/* X축 레이블: 사업장명 (요구사항: X축은 사업장명) */}
                      <g transform={`translate(${x + barWidth / 2}, ${marginTop + plotAreaHeight + 14})`}>
                        <text
                          textAnchor="end"
                          transform="rotate(-40)"
                          fontSize={barCount > 18 ? "8.5" : "9.5"}
                          fontWeight={isHovered ? "800" : "600"}
                          fill={isHovered ? '#0f172a' : '#334155'}
                        >
                          {item.workplaceName}
                        </text>
                      </g>
                    </g>
                  );
                })}
              </svg>
            </div>
          )}

          {/* 마우스 호버 시 상세 플로팅 툴팁 (화면용) */}
          {!isPrintMode && hoveredItem && (
            <div className="mt-3 p-3 bg-slate-900 text-white rounded-xl shadow-xl flex items-center justify-between text-xs animate-in fade-in duration-150 print:hidden">
              <div className="flex items-center gap-3">
                <div 
                  className="w-3.5 h-3.5 rounded-full shrink-0" 
                  style={{ backgroundColor: hoveredItem.colorHex }}
                />
                <div>
                  <span className="font-black text-sm text-white mr-2">{hoveredItem.workplaceName}</span>
                  <span className="text-slate-400 text-xs">
                    {hoveredItem.region ? `[${hoveredItem.region}]` : ''} {hoveredItem.industry || ''}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-4 text-xs font-medium">
                <div>
                  <span className="text-slate-400 mr-1.5">점검 점수:</span>
                  <span className="text-white font-extrabold text-sm">{hoveredItem.currentScore}점</span>
                  <span className={`ml-1.5 px-1.5 py-0.5 rounded text-[10px] font-bold ${hoveredItem.badgeClass}`}>
                    {hoveredItem.grade} ({hoveredItem.letterGrade})
                  </span>
                </div>

                {hoveredItem.prevScore !== null ? (
                  <div>
                    <span className="text-slate-400 mr-1.5">전분기 대비:</span>
                    <span className={`font-bold ${hoveredItem.trend === 'UP' ? 'text-emerald-400' : hoveredItem.trend === 'DOWN' ? 'text-rose-400' : 'text-slate-300'}`}>
                      {hoveredItem.trend === 'UP' ? `▲ +${hoveredItem.variance}점 상승` : hoveredItem.trend === 'DOWN' ? `▼ ${hoveredItem.variance}점 하락` : '유지 (0.0점)'}
                    </span>
                    <span className="text-slate-400 text-[11px] ml-1">(전분기: {hoveredItem.prevScore}점)</span>
                  </div>
                ) : (
                  <div className="text-slate-400 text-[11px]">
                    (전분기 점검 이력 없음)
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* 4. 사업장별 점검점수 현황 집계표 (Rank Table) */}
      {/* 요구사항: 그래프 출력 품질이 낮으면 사업장별 점수 표를 함께 표시 */}
      {showTable && (activeTab === 'ALL' || activeTab === 'TABLE_ONLY') && (
        <div className="border-t border-slate-200 print:border-slate-300">
          <div className="p-3 bg-slate-50/70 flex items-center justify-between border-b border-slate-200/80 print:bg-white print:p-2">
            <div className="flex items-center gap-2">
              <TableIcon className="w-3.5 h-3.5 text-slate-500 print:hidden" />
              <span className="font-black text-xs text-slate-800">
                ■ 사업장별 점검점수 및 전분기 대비 증감 집계표
              </span>
            </div>
            <span className="text-[11px] font-bold text-slate-500 print:text-[9.5pt]">
              점수 높은 순 정렬 (총 {filteredItems.length}개소)
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left divide-y divide-slate-200 print:text-[8.5pt]">
              <thead className="bg-slate-50 text-slate-600 font-bold print:bg-slate-100">
                <tr>
                  <th className="py-2 px-3 text-center w-12">순위</th>
                  <th className="py-2 px-3">사업장명</th>
                  <th className="py-2 px-2 text-center w-20">권역/업종</th>
                  <th className="py-2 px-3 text-right">당해 점수</th>
                  <th className="py-2 px-3 text-right">전분기 점수</th>
                  <th className="py-2 px-3 text-center">전분기 대비 증감</th>
                  <th className="py-2 px-3 text-center w-24">안전 등급</th>
                  <th className="py-2 px-3 text-center w-24 print:hidden">점검일자</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-medium bg-white">
                {filteredItems.map((item, index) => {
                  const rank = index + 1;
                  const isTop3 = rank <= 3;
                  const isPoor = item.grade === '미흡';

                  return (
                    <tr 
                      key={item.workplaceId}
                      className={`hover:bg-slate-50/80 transition-colors ${isTop3 ? 'bg-indigo-50/20' : ''} ${isPoor ? 'bg-rose-50/20' : ''}`}
                      onClick={() => {
                        if (onSelectWorkplace) {
                          onSelectWorkplace(item.workplaceId, item.inspectionId);
                        }
                      }}
                    >
                      {/* 순위 */}
                      <td className="py-2 px-3 text-center font-black">
                        {rank === 1 ? (
                          <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-black border border-amber-300">
                            1
                          </span>
                        ) : rank === 2 ? (
                          <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-slate-200 text-slate-800 text-[10px] font-black">
                            2
                          </span>
                        ) : rank === 3 ? (
                          <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-amber-700/10 text-amber-900 text-[10px] font-black">
                            3
                          </span>
                        ) : (
                          <span className="text-slate-400">{rank}</span>
                        )}
                      </td>

                      {/* 사업장명 */}
                      <td className="py-2 px-3 font-bold text-slate-900">
                        <div className="flex items-center gap-1.5">
                          <Building2 className="w-3.5 h-3.5 text-slate-400 shrink-0 print:hidden" />
                          <span>{item.workplaceName}</span>
                        </div>
                      </td>

                      {/* 권역/업종 */}
                      <td className="py-2 px-2 text-center text-slate-500 text-[11px] print:text-[8pt]">
                        {item.region || '-'}{item.industry ? ` / ${item.industry}` : ''}
                      </td>

                      {/* 당해 점수 (실제 점수 강조) */}
                      <td className="py-2 px-3 text-right">
                        <span className="font-black text-sm text-slate-900 print:text-[9.5pt]">
                          {item.currentScore}
                        </span>
                        <span className="text-[10px] text-slate-400 ml-0.5 font-bold">점</span>
                      </td>

                      {/* 전분기 점수 */}
                      <td className="py-2 px-3 text-right text-slate-600 font-semibold">
                        {item.prevScore !== null ? (
                          <span>{item.prevScore}점</span>
                        ) : (
                          <span className="text-slate-300">-</span>
                        )}
                      </td>

                      {/* 전분기 대비 증감 */}
                      <td className="py-2 px-3 text-center">
                        {item.variance !== null ? (
                          <span className={`inline-flex items-center gap-0.5 font-black text-xs ${
                            item.trend === 'UP' 
                              ? 'text-emerald-700' 
                              : item.trend === 'DOWN' 
                              ? 'text-rose-700' 
                              : 'text-slate-500'
                          }`}>
                            {item.trend === 'UP' && <TrendingUp className="w-3.5 h-3.5 text-emerald-600" />}
                            {item.trend === 'DOWN' && <TrendingDown className="w-3.5 h-3.5 text-rose-600" />}
                            {item.trend === 'EQUAL' && <Minus className="w-3.5 h-3.5 text-slate-400" />}
                            {item.trend === 'UP' ? `+${item.variance}점` : item.trend === 'DOWN' ? `${item.variance}점` : '0.0점'}
                          </span>
                        ) : (
                          <span className="text-slate-300 text-[11px]">-</span>
                        )}
                      </td>

                      {/* 안전 등급 */}
                      <td className="py-2 px-3 text-center">
                        <span className={`inline-block px-2 py-0.5 rounded-md text-[10.5px] font-bold border ${item.badgeClass}`}>
                          {item.grade} ({item.letterGrade})
                        </span>
                      </td>

                      {/* 점검일자 */}
                      <td className="py-2 px-3 text-center text-slate-400 text-[11px] print:hidden">
                        {item.inspectionDate || '-'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
