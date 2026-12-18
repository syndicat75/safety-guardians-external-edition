/**
 * @file RecurringIssuesAnalysis.tsx
 * @description 여러 분기에 걸쳐 반복적으로 '미흡' 또는 '보통' 부진 판정을 받는 고질적 유해·위험요인을
 *             추출 및 통합 분석하는 제어실 컴포넌트입니다. 반복 빈도에 따라 위험 등급(주의, 경고, 심각)을 매기고,
 *             각 문항별 정교한 엔지니어링 대책 가이드라인을 동적으로 제시합니다.
 */

import React, { useState, useMemo, useEffect } from 'react';
import { 
  TrendingUp, 
  AlertOctagon, 
  HelpCircle, 
  ShieldAlert, 
  Sparkles, 
  AlertCircle, 
  RefreshCw, 
  Layers, 
  MapPin, 
  ClipboardList,
  ChevronRight,
  ShieldCheck,
  Check,
  Loader2
} from 'lucide-react';
import { InspectionRecord, ChecklistItem } from '../types';
import { logFunctionCall, logEvent } from '../utils/logger';
import { loadFullRecordFromIndexedDB } from '../utils/inspectionDraftStorage';

interface RecurringIssuesAnalysisProps {
  inspections: InspectionRecord[];
}

interface AnalyzedIssue {
  questionId: string;
  questionText: string;
  division: string;
  subDivision: string;
  criteria: string;
  occurrences: {
    workplaceName: string;
    quarter: string;
    date: string;
    selectedAnswer: '보통' | '미흡';
    comment: string;
    requirement: string;
  }[];
}

/**
 * 고질적 반복 미흡 점검 문항 집중 추적 및 위험 분석 컴포넌트입니다.
 * 
 * @param {RecurringIssuesAnalysisProps} props - 컴포넌트 속성 정의
 * @returns {React.JSX.Element} 반복 미흡 요인 분석 대시보드
 */
export default function RecurringIssuesAnalysis({
  inspections
}: RecurringIssuesAnalysisProps): React.JSX.Element {
  logFunctionCall('RecurringIssuesAnalysis.Render', { totalInspections: inspections.length });

  // --- 상태값 정의 ---
  const [hydratedInspections, setHydratedInspections] = useState<InspectionRecord[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [hasExcluded, setHasExcluded] = useState<boolean>(false);
  const [selectedIssueId, setSelectedIssueId] = useState<string>('');
  const [minFrequency, setMinFrequency] = useState<number>(2); // 최소 반복 횟수 필터 (디폴트: 2회 이상)

  // --- 비동기 IndexedDB 풀 레코드 하이드레이션 유치 ---
  useEffect(() => {
    let isMounted = true;
    
    async function hydrate() {
      setIsLoading(true);
      setHasExcluded(false);
      logFunctionCall('RecurringIssuesAnalysis.hydrateStart', { inspectionsCount: inspections.length });
      
      const safeInspections = Array.isArray(inspections) ? inspections : [];
      const hydratedList: InspectionRecord[] = [];
      let excludedCount = 0;

      for (const record of safeInspections) {
        try {
          // IndexedDB 로부터 전체 레코드를 복원
          const fullRecord = await loadFullRecordFromIndexedDB(record.id);
          if (fullRecord && Array.isArray(fullRecord.items) && fullRecord.items.length > 0) {
            hydratedList.push(fullRecord);
          } else {
            excludedCount++;
          }
        } catch (error) {
          logEvent('HYDRATE_FAIL', `Failed to load full record for ${record.id}`, { error });
          excludedCount++;
        }
      }

      if (isMounted) {
        setHydratedInspections(hydratedList);
        if (excludedCount > 0) {
          setHasExcluded(true);
        }
        setIsLoading(false);
        logFunctionCall('RecurringIssuesAnalysis.hydrateComplete', { 
          originalCount: safeInspections.length, 
          hydratedCount: hydratedList.length,
          excludedCount 
        });
      }
    }

    hydrate();

    return () => {
      isMounted = false;
    };
  }, [inspections]);

  // --- 고질적 반복 미흡 문항 데이터 마이닝 분석 연산 ---
  const analyzedIssues = useMemo(() => {
    logFunctionCall('RecurringIssuesAnalysis.MiningIssues', { minFrequency, hydratedCount: hydratedInspections.length });
    
    // 완료된 점검 기록들만 여과
    const completedRecords = hydratedInspections.filter(r => r && r.status === '완료');
    
    // 문항 키별 부적합 사항 적재 맵 (질문 텍스트를 고유 키로 활용하여 버전별 불일치 극복)
    const issueMap: Record<string, AnalyzedIssue> = {};

    completedRecords.forEach(record => {
      const safeItems = Array.isArray(record.items) ? record.items : [];
      safeItems.forEach(item => {
        if (!item) return;
        const isDeficient = item.selectedAnswer === '미흡' || item.selectedAnswer === '보통';
        if (!isDeficient) return;

        // 질문 텍스트를 정합 키로 추출
        const key = (item.question || '').trim();
        if (!key) return;
        
        if (!issueMap[key]) {
          issueMap[key] = {
            questionId: item.id || '',
            questionText: item.question || '',
            division: item.division || '',
            subDivision: item.subDivision || '',
            criteria: item.criteria || '',
            occurrences: []
          };
        }

        issueMap[key].occurrences.push({
          workplaceName: record.workplaceName || '',
          quarter: record.quarter || '',
          date: record.date || '',
          selectedAnswer: item.selectedAnswer as '보통' | '미흡',
          comment: item.comment || '지적상세 사유 누락',
          requirement: item.requirement || '조치 지시사항 누락'
        });
      });
    });

    // 최소 반복 빈도수 이상 발생한 문항만 여과 후 다발 발생순 정렬
    return Object.values(issueMap)
      .filter(issue => issue.occurrences.length >= minFrequency)
      .sort((a, b) => b.occurrences.length - a.occurrences.length);
  }, [hydratedInspections, minFrequency]);

  // --- 현재 집중 분석 대상 고질 문항 바인딩 ---
  const selectedIssue = useMemo(() => {
    logFunctionCall('RecurringIssuesAnalysis.GetSelectedIssue', { selectedIssueId });
    if (analyzedIssues.length === 0) return null;
    const found = analyzedIssues.find(i => i.questionText === selectedIssueId);
    return found || analyzedIssues[0];
  }, [analyzedIssues, selectedIssueId]);

  // --- 위험 경보 등급 및 배지 스타일 매핑 ---
  /**
   * 누적 부진 발생 빈도수에 근거하여 리스크의 등급을 계산하고 스타일을 제시합니다.
   * 
   * @param {number} count - 반복 발생 빈도 횟수
   * @returns {object} 리스크 등급, 색상, 보더 스타일 세트
   */
  const getRiskLevel = (count: number) => {
    if (count >= 4) {
      return {
        level: '심각 (Critical)',
        color: 'text-purple-700 bg-purple-50 border-purple-200 animate-pulse',
        barColor: 'bg-purple-600',
        textColor: 'text-purple-950',
        desc: '3개 분기 이상 또는 다수 공장에서 동시 다발적으로 장기 방치되고 있는 최우선 시정 유해 요인입니다.'
      };
    } else if (count === 3) {
      return {
        level: '경고 (Warning)',
        color: 'text-rose-700 bg-rose-50 border-rose-200',
        barColor: 'bg-rose-500',
        textColor: 'text-rose-950',
        desc: '반복 지적 빈도가 높아 고착화 조짐을 보이고 있는 현장 유해·위험요인입니다. 즉각 시정이 권장됩니다.'
      };
    } else {
      return {
        level: '주의 (Caution)',
        color: 'text-amber-700 bg-amber-50 border-amber-200',
        barColor: 'bg-amber-500',
        textColor: 'text-amber-950',
        desc: '단발성 조치에 그치고 재발 방지 대책이 미수립되어 재지적된 리스크입니다.'
      };
    }
  };

  // --- 분기/대분류별 다발 패턴 집계 ---
  const overviewStats = useMemo(() => {
    logFunctionCall('RecurringIssuesAnalysis.CalculateOverviewStats');
    const totalIssuesCount = analyzedIssues.length;
    const totalOccurrencesCount = analyzedIssues.reduce((acc, cur) => acc + cur.occurrences.length, 0);
    
    // 가장 반복 지적이 많은 사업장(핫스팟) 색출
    const workplaceCounts: Record<string, number> = {};
    analyzedIssues.forEach(issue => {
      issue.occurrences.forEach(occ => {
        workplaceCounts[occ.workplaceName] = (workplaceCounts[occ.workplaceName] || 0) + 1;
      });
    });

    let hotspotWorkplace = '-';
    let hotspotCount = 0;
    Object.entries(workplaceCounts).forEach(([name, val]) => {
      if (val > hotspotCount) {
        hotspotCount = val;
        hotspotWorkplace = name;
      }
    });

    return {
      totalIssuesCount,
      totalOccurrencesCount,
      hotspotWorkplace,
      hotspotCount
    };
  }, [analyzedIssues]);

  // --- 위험요인 분류별 정밀 엔지니어링 시정 방안 도출 ---
  /**
   * 부진 빈도가 큰 체크리스트의 소관 분야에 알맞은 예방 및 공학적 엔지니어링 기술 대책 가이드를 도출합니다.
   * 
   * @param {string} division - 문항 대분류명
   * @param {string} subDivision - 문항 중분류명
   * @returns {string[]} 엔지니어링 시정 방안 조치 세트
   */
  const getEngineeringGuide = (division: string, subDivision: string): string[] => {
    logFunctionCall('RecurringIssuesAnalysis.getEngineeringGuide', { division, subDivision });
    
    if (division === '위험요인 파악 및 통제') {
      if (subDivision.includes('유해') || subDivision.includes('물질') || subDivision.includes('환경')) {
        return [
          '🚨 국소배기장치 풍속 테스트 및 정기 성능검사 이력 점검을 필수적으로 이행하십시오.',
          '🛠️ 물질안전보건자료(MSDS) 경고 표지를 소분용기 전면부까지 누락없이 100% 부착하십시오.',
          '🧹 작업장 내부 분진 퇴적 방지를 위한 전용 진공 청소 주기 시스템을 수립해 일간 가동하십시오.'
        ];
      }
      return [
        '🔒 기계 가동부 방호울 또는 안전 센서 인터록 연동 상태를 일간 설비 체크리스트 상에 포함하십시오.',
        '🚧 고소작업 구간 이동식 비계 아웃트리거 전개 및 추락방지용 안전대 걸이대 신설을 의무화하십시오.',
        '🛠️ 정기 정전 점검시 누전 차단기 수동 트립 동작성 및 접지 연속성을 100% 가동하십시오.'
      ];
    } else {
      // 체계 관리 및 일상 활동 부문
      return [
        '📂 관리감독자 지정서 및 책임 이행 실적 일람을 사내 인트라넷 안전 공지판에 의무 개시하십시오.',
        '📢 현장 작업 전 TBM(Tool Box Meeting) 시 최근 3개 분기 누적 지적 요소를 필독 교육에 연계하십시오.',
        '📝 자율 시정 조치 대장을 월간 가동해 시정 이행 완료까지 매주 안전보건팀장 결재 회의 안건으로 상정하십시오.'
      ];
    }
  };

  if (isLoading) {
    return (
      <div className="w-full bg-slate-50 min-h-screen p-6 flex flex-col items-center justify-center" id="recurring-issues-loading">
        <Loader2 className="w-10 h-10 text-indigo-600 animate-spin" />
        <p className="text-xs text-slate-500 mt-4 font-semibold">보안 점검 상세 데이터를 불러오는 중입니다...</p>
      </div>
    );
  }

  const safeInspections = Array.isArray(inspections) ? inspections : [];
  if (safeInspections.length === 0 || hydratedInspections.length === 0) {
    return (
      <div className="w-full bg-slate-50 min-h-screen p-6 flex flex-col items-center justify-center text-center" id="recurring-issues-empty">
        <AlertCircle className="w-12 h-12 text-slate-300 mb-3" />
        <strong className="text-sm font-bold text-slate-800">분석할 점검기록이 없습니다.</strong>
        <p className="text-xs text-slate-400 mt-1 leading-relaxed font-semibold">점검기록을 저장한 뒤 다시 확인해 주세요.</p>
      </div>
    );
  }

  return (
    <div className="w-full bg-slate-50 min-h-screen p-4 md:p-6" id="recurring-issues-root">
      
      {/* --- 헤더 타이틀 --- */}
      <div className="mb-6">
        <span className="text-xs font-black tracking-widest text-indigo-600 bg-indigo-50 border border-indigo-100 px-2.5 py-1 rounded-full uppercase">Risk Hotspots Identification</span>
        <h2 className="text-xl md:text-2xl font-black text-slate-900 mt-2 flex items-center gap-2">
          <AlertOctagon className="w-6 h-6 text-indigo-600" />
          고질적 반복 미흡 항목 추적실
        </h2>
        <p className="text-xs text-slate-500 mt-1 font-semibold">
          개별 사업장 및 회차를 관통하여 <strong>반복적으로 '미흡' 또는 '보통'</strong> 진단을 받은 안전 미진점을 규명하고 특별 대책을 강구합니다.
        </p>
      </div>

      {/* --- 제외 문항 알림 배너 --- */}
      {hasExcluded && (
        <div className="mb-6 p-4 bg-amber-50 border border-amber-200 text-amber-800 rounded-2xl text-xs font-semibold flex items-center gap-2 shadow-3xs" id="recurring-issues-excluded-banner">
          <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>전체 문항 데이터를 불러오지 못한 점검기록은 분석에서 제외되었습니다.</span>
        </div>
      )}

      {/* --- 종합 통계 대시보드 --- */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-6">
        
        {/* 다발 고질 건수 */}
        <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm flex items-center justify-between">
          <div className="space-y-1">
            <span className="text-[10px] text-slate-400 font-bold block uppercase">반복 부적합 항목 수</span>
            <div className="flex items-baseline gap-1">
              <strong className="text-3xl font-black text-slate-900">{overviewStats.totalIssuesCount}</strong>
              <span className="text-xs text-slate-400 font-bold">개소</span>
            </div>
          </div>
          <div className="w-12 h-12 rounded-xl bg-indigo-50 flex items-center justify-center text-indigo-600">
            <Layers className="w-6 h-6" />
          </div>
        </div>

        {/* 누적 발생 횟수 */}
        <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm flex items-center justify-between">
          <div className="space-y-1">
            <span className="text-[10px] text-slate-400 font-bold block uppercase">누적 지적 빈도수</span>
            <div className="flex items-baseline gap-1">
              <strong className="text-3xl font-black text-rose-600">{overviewStats.totalOccurrencesCount}</strong>
              <span className="text-xs text-slate-400 font-bold">회</span>
            </div>
          </div>
          <div className="w-12 h-12 rounded-xl bg-rose-50 flex items-center justify-center text-rose-600">
            <TrendingUp className="w-6 h-6" />
          </div>
        </div>

        {/* 최다 지적 위험 지구 (Hotspot) */}
        <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm flex items-center justify-between">
          <div className="space-y-1">
            <span className="text-[10px] text-slate-400 font-bold block uppercase">최다 위험 발생 지구 (Hotspot)</span>
            <div className="flex items-baseline gap-1">
              <strong className="text-xl font-black text-slate-800 truncate max-w-[180px] block">{overviewStats.hotspotWorkplace}</strong>
              {overviewStats.hotspotCount > 0 && (
                <span className="text-xs text-rose-500 font-black">({overviewStats.hotspotCount}건 검출)</span>
              )}
            </div>
          </div>
          <div className="w-12 h-12 rounded-xl bg-amber-50 flex items-center justify-center text-amber-600">
            <MapPin className="w-6 h-6" />
          </div>
        </div>

      </div>

      {/* --- 집중 분석 및 공학 가이드 분할 구조 --- */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        
        {/* 1. 고질적 지적 항목 일람 목록 */}
        <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden p-4 space-y-4">
          
          <div className="flex items-center justify-between pb-2 border-b border-slate-100">
            <div>
              <h3 className="text-xs font-black text-slate-800 flex items-center gap-1.5">
                <ClipboardList className="w-4 h-4 text-slate-400" />
                추적 대상 항목 리스트
              </h3>
              <p className="text-[10px] text-slate-400 font-medium">지적 다발수 정렬 기준</p>
            </div>

            {/* 최소 반복수 필터 조작 */}
            <div className="flex items-center gap-1.5 bg-slate-50 p-1 rounded-lg border border-slate-200">
              <span className="text-[9.5px] text-slate-400 font-extrabold px-1 shrink-0">최소 빈도:</span>
              <select
                value={minFrequency}
                onChange={(e) => setMinFrequency(Number(e.target.value))}
                className="bg-white border-none text-[10px] font-black text-indigo-700 outline-none cursor-pointer px-1 py-0.5 rounded"
              >
                <option value={1}>1회 이상</option>
                <option value={2}>2회 이상</option>
                <option value={3}>3회 이상</option>
                <option value={4}>4회 이상</option>
              </select>
            </div>
          </div>

          <div className="space-y-3.5 max-h-[480px] overflow-y-auto pr-1 custom-scrollbar">
            {analyzedIssues.length === 0 ? (
              <div className="text-center py-16 text-slate-400 text-xs font-semibold">
                <AlertCircle className="w-10 h-10 text-slate-300 mx-auto mb-2" />
                반복적으로 지적된 리스크가 검색되지 않았습니다.
              </div>
            ) : (
              analyzedIssues.map((issue) => {
                const isSelected = selectedIssue?.questionText === issue.questionText;
                const risk = getRiskLevel(issue.occurrences.length);

                return (
                  <button
                    key={issue.questionText}
                    onClick={() => {
                      logEvent('NAVIGATE', 'Selected recurring issue for deep analysis', { id: issue.questionId });
                      setSelectedIssueId(issue.questionText);
                    }}
                    className={`w-full text-left p-3.5 rounded-xl border transition-all flex flex-col justify-between gap-2.5 cursor-pointer ${
                      isSelected 
                        ? 'bg-indigo-50/45 border-indigo-200 shadow-3xs ring-2 ring-indigo-500/10' 
                        : 'bg-white border-slate-150 hover:bg-slate-50'
                    }`}
                  >
                    <div className="space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="text-[9px] text-slate-400 font-bold uppercase">{issue.subDivision}</span>
                        <span className={`text-[9.5px] font-black px-2 py-0.5 border rounded-full ${risk.color}`}>
                          누적 {issue.occurrences.length}회 지적
                        </span>
                      </div>
                      <h4 className="text-xs font-extrabold text-slate-800 leading-normal line-clamp-2">
                        {issue.questionText}
                      </h4>
                    </div>

                    <div className="flex items-center justify-between text-[9px] font-bold text-slate-400">
                      <span>No. {issue.questionId}</span>
                      <span className="text-indigo-600 font-extrabold flex items-center">
                        세부 정밀 분석 
                        <ChevronRight className="w-3 h-3" />
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* 2. 상세 다큐멘트 및 정밀 엔지니어링 대책 가이드 */}
        <div className="xl:col-span-2">
          {selectedIssue ? (
            <div className="bg-white rounded-2xl border border-slate-150 shadow-sm overflow-hidden p-6 space-y-6">
              
              {/* 항목 헤더 정보 */}
              <div className="border-b border-slate-100 pb-5 space-y-2">
                <div className="flex items-center flex-wrap gap-2 text-[10px] font-black text-slate-400 uppercase font-mono">
                  <span>No. {selectedIssue.questionId}</span>
                  <span className="text-slate-300">|</span>
                  <span>{selectedIssue.division}</span>
                  <span className="text-slate-300">&gt;</span>
                  <span className="text-indigo-700 bg-indigo-50 border border-indigo-150 px-2 py-0.5 rounded-md">{selectedIssue.subDivision}</span>
                </div>
                
                <h3 className="text-base font-black text-slate-900 leading-normal">
                  {selectedIssue.questionText}
                </h3>

                <div className="bg-slate-50/80 p-3 rounded-xl border border-dashed border-slate-200 text-xs text-slate-600 leading-relaxed font-semibold pl-4">
                  <span className="text-[10px] text-slate-400 font-extrabold block mb-1">📋 평가점검 상세기준</span>
                  {selectedIssue.criteria}
                </div>
              </div>

              {/* 위험 리스크 해제 경고판 */}
              {(() => {
                const risk = getRiskLevel(selectedIssue.occurrences.length);
                return (
                  <div className={`p-4 rounded-xl border flex items-start gap-3 text-xs leading-relaxed ${risk.color}`}>
                    <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5 animate-bounce" />
                    <div>
                      <strong className="text-slate-900 font-extrabold block mb-1">리스크 위협 등급 : {risk.level}</strong>
                      <p className="opacity-90 font-semibold">{risk.desc}</p>
                    </div>
                  </div>
                );
              })()}

              {/* 과거 사업장별 지적 이력 타임라인 */}
              <div className="space-y-3">
                <h4 className="text-xs font-black text-slate-800">📍 검출 및 방치 상세 타임라인 (History Log)</h4>
                
                <div className="space-y-3 overflow-y-auto max-h-[180px] pr-1 custom-scrollbar">
                  {selectedIssue.occurrences.map((occ, idx) => (
                    <div key={idx} className="bg-slate-50 p-3.5 rounded-xl border border-slate-150 text-[11px] leading-relaxed relative pl-4">
                      <div className="flex items-center justify-between border-b border-slate-100 pb-1.5 mb-2">
                        <strong className="text-slate-800 font-extrabold">{occ.workplaceName}</strong>
                        <span className="text-[10px] font-mono text-slate-500 font-bold">{occ.quarter} ({occ.date})</span>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-1.5">
                        <div>
                          <span className="text-[9px] text-slate-400 font-extrabold block">현장 적발 실태</span>
                          <p className="font-semibold text-slate-600 leading-normal mt-0.5">{occ.comment}</p>
                        </div>
                        <div>
                          <span className="text-[9px] text-indigo-500 font-extrabold block">이전 조치 요구</span>
                          <p className="font-bold text-indigo-950 leading-normal mt-0.5">{occ.requirement}</p>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* 엔지니어링 예방 정밀 조치 가이드라인 (스마트 알고리즘 제시) */}
              <div className="pt-4 border-t border-slate-100 space-y-3">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-indigo-600" />
                  <h4 className="text-xs font-black text-indigo-950">🛠️ 안전공학적 재발방지 엔지니어링 대책 (Engineering Countermeasure)</h4>
                </div>

                <div className="p-4 bg-slate-50/50 border border-slate-200 rounded-2xl space-y-3">
                  {getEngineeringGuide(selectedIssue.division, selectedIssue.subDivision).map((guide, gIdx) => (
                    <div key={gIdx} className="flex items-start gap-2.5 text-xs text-slate-700 font-extrabold leading-relaxed">
                      <ShieldCheck className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
                      <span>{guide}</span>
                    </div>
                  ))}
                </div>
                
                <span className="text-[9.5px] text-slate-400 font-medium block pl-1">
                  * 본 엔지니어링 가이드는 안전공학 가이드 및 산업안전 규칙에 근거하여 해당 고질 문항의 분류별로 추출된 표준 방책서입니다.
                </span>
              </div>

            </div>
          ) : (
            <div className="bg-white rounded-2xl p-16 text-center border border-dashed border-slate-200">
              <ShieldCheck className="w-12 h-12 text-slate-300 mx-auto mb-3" />
              <strong className="text-sm font-bold text-slate-800">집중 분석 대상 리스크가 식별되지 않았습니다.</strong>
              <p className="text-xs text-slate-400 mt-1 leading-relaxed">왼쪽 리스트의 문항을 선택하면 고질적 불량 타임라인과 정밀 대책을 조회할 수 있습니다.</p>
            </div>
          )}
        </div>

      </div>

    </div>
  );
}
