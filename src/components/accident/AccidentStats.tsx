/**
 * @file AccidentStats.tsx
 * @description 재해사고 현황의 상단에 렌더링되는 시각화 대시보드 컴포넌트입니다.
 *              피해자 구분별, 상해 분류별, 재해발생 형태별 집계치를
 *              세련된 미니 차트 및 수치 카드 형식으로 제공하며 안내 문구를 포함합니다.
 */

import React, { useMemo } from 'react';
import { AccidentRecord } from '../../types';
import { logFunctionCall } from '../../utils/logger';
import { deduplicateAccidentsById } from '../../utils/accidentUtils';
import { 
  VICTIM_TYPES, 
  INJURY_CLASSIFICATIONS, 
  ACCIDENT_TYPES 
} from './AccidentConfig';
import { ShieldAlert, Users, HeartPulse, Zap } from 'lucide-react';

interface AccidentStatsProps {
  accidents: AccidentRecord[];
}

/**
 * 재해사고 데이터 통계 집계 컴포넌트
 * @function AccidentStats
 * @param {AccidentStatsProps} props - 컴포넌트 props
 */
export const AccidentStats: React.FC<AccidentStatsProps> = ({ accidents }) => {
  logFunctionCall('AccidentStats.render', { count: accidents.length });

  // 1. 통계 데이터 집계 계산
  const stats = useMemo(() => {
    logFunctionCall('AccidentStats.calculateStats', { count: accidents.length });
    
    // 이 화면의 상단 통계는 하단 리스트에 실제 표시되는 재해기록과 동일한 데이터셋을 사용해야 합니다.
    // 임시저장(draft)도 리스트에 표시되는 실제 재해기록이므로 포함하고, 삭제된 기록만 제외합니다.
    // (경영진 공식 지표처럼 draft 제외가 필요한 곳은 기존 isCountableAccident 규칙을 계속 사용합니다.)
    const countableAccidents = deduplicateAccidentsById(accidents).filter(acc => acc.isDeleted !== true);

    // 피해자 구분별 (employee, daily_worker, mt_transport_operator, contractor_employee)
    const victimCounts = {
      employee: 0,
      daily_worker: 0,
      mt_transport_operator: 0,
      contractor_employee: 0
    };

    // 상해 분류별
    const injuryClassificationCounts: Record<string, number> = {};
    INJURY_CLASSIFICATIONS.forEach(item => {
      injuryClassificationCounts[item.code] = 0;
    });
    injuryClassificationCounts['drowning'] = 0;

    // 재해발생 형태별
    const accidentTypeCounts: Record<string, number> = {};
    ACCIDENT_TYPES.forEach(item => {
      accidentTypeCounts[item.code] = 0;
    });

    let seriousCount = 0;
    let fatalCount = 0;

    countableAccidents.forEach(acc => {
      // 피해자 구분 집계
      if (acc.victimType && acc.victimType in victimCounts) {
        victimCounts[acc.victimType as keyof typeof victimCounts]++;
      } else {
        // 하위 호환용 맵
        const vtAny = acc.victimType as any;
        if (vtAny === '정규직') {
          victimCounts.employee++;
        } else if (vtAny === '일용직') {
          victimCounts.daily_worker++;
        } else if (vtAny === '협력업체') {
          victimCounts.contractor_employee++;
        } else {
          victimCounts.employee++;
        }
      }

      // 상해 분류 다중 선택 집계
      if (acc.injuryClassifications && Array.isArray(acc.injuryClassifications)) {
        acc.injuryClassifications.forEach(code => {
          if (code in injuryClassificationCounts) {
            injuryClassificationCounts[code]++;
          } else {
            injuryClassificationCounts['other']++;
          }
        });
      } else if ((acc as any).injuryTypes) {
        // 레거시 대응
        const legacyInjuries = (acc as any).injuryTypes || [];
        legacyInjuries.forEach((leg: string) => {
          if (leg.includes('골절')) injuryClassificationCounts['fracture']++;
          else if (leg.includes('동상')) injuryClassificationCounts['frostbite']++;
          else if (leg.includes('타박상') || leg.includes('좌상')) injuryClassificationCounts['contusion']++;
          else if (leg.includes('절상') || leg.includes('베임')) injuryClassificationCounts['cut']++;
          else if (leg.includes('화상')) injuryClassificationCounts['burn']++;
          else injuryClassificationCounts['other']++;
        });
      }

      // 재해발생 형태 집계 (primaryAccidentType 중심)
      const mainType = acc.primaryAccidentType;
      if (mainType && mainType in accidentTypeCounts) {
        accidentTypeCounts[mainType]++;
      } else {
        // 레거시 대응
        const legacyType = acc.accidentType || '';
        if (legacyType.includes('끼임') || legacyType.includes('협착')) {
          accidentTypeCounts['caught_in_between']++;
        } else if (legacyType.includes('추락') || legacyType.includes('떨어짐')) {
          accidentTypeCounts['fall_from_height']++;
        } else if (legacyType.includes('넘어짐') || legacyType.includes('전도')) {
          accidentTypeCounts['fall_same_level']++;
        } else if (legacyType.includes('부딪힘') || legacyType.includes('충돌')) {
          accidentTypeCounts['collision']++;
        } else if (legacyType.includes('맞음') || legacyType.includes('낙하')) {
          accidentTypeCounts['struck_by_falling_object']++;
        } else if (legacyType.includes('무너짐') || legacyType.includes('붕괴')) {
          accidentTypeCounts['collapse']++;
        } else {
          accidentTypeCounts['other']++;
        }
      }

      // 중대재해 여부
      if (acc.seriousAccidentStatus === 'yes') {
        seriousCount++;
      }
      if (acc.absenceType === 'fatal') {
        fatalCount++;
      }
    });

    return {
      victimCounts,
      injuryClassificationCounts,
      accidentTypeCounts,
      seriousCount,
      fatalCount,
      totalCount: countableAccidents.length
    };
  }, [accidents]);

  // 차트에 그릴 최대값을 구하여 비율 계산 시 활용
  const maxClassificationCount = Math.max(...(Object.values(stats.injuryClassificationCounts) as number[]), 1);
  const maxTypeCount = Math.max(...(Object.values(stats.accidentTypeCounts) as number[]), 1);

  return (
    <div id="accident-stats-panel" className="space-y-4">
      {/* 1. 상단 하이라이트 요약 대시 카드 */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
        <div className="bg-white border border-slate-200/80 rounded-2xl p-4 flex items-center gap-3.5 shadow-3xs">
          <div className="p-3 bg-red-50 text-red-600 rounded-xl">
            <ShieldAlert className="w-5 h-5" />
          </div>
          <div>
            <span className="text-[10.5px] font-bold text-slate-400 block uppercase tracking-wider">누적 재해 건수</span>
            <span className="text-xl font-black text-slate-800">{stats.totalCount} <span className="text-xs font-semibold text-slate-500">건</span></span>
          </div>
        </div>

        <div className="bg-white border border-slate-200/80 rounded-2xl p-4 flex items-center gap-3.5 shadow-3xs">
          <div className="p-3 bg-rose-50 text-rose-600 rounded-xl">
            <ShieldAlert className="w-5 h-5 animate-pulse" />
          </div>
          <div>
            <span className="text-[10.5px] font-bold text-slate-400 block uppercase tracking-wider">중대재해 발생</span>
            <span className={`text-xl font-black ${stats.seriousCount > 0 ? 'text-rose-600' : 'text-slate-800'}`}>
              {stats.seriousCount} <span className="text-xs font-semibold text-slate-500">건</span>
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200/80 rounded-2xl p-4 flex items-center gap-3.5 shadow-3xs">
          <div className="p-3 bg-slate-100 text-slate-800 rounded-xl">
            <Users className="w-5 h-5" />
          </div>
          <div>
            <span className="text-[10.5px] font-bold text-slate-400 block uppercase tracking-wider">MT운송사업자 재해</span>
            <span className="text-xl font-black text-slate-800">
              {stats.victimCounts.mt_transport_operator} <span className="text-xs font-semibold text-slate-500">건</span>
              {stats.totalCount > 0 && (
                <span className="text-[10px] text-slate-400 font-bold ml-1.5">
                  ({Math.round((stats.victimCounts.mt_transport_operator / stats.totalCount) * 100)}%)
                </span>
              )}
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200/80 rounded-2xl p-4 flex items-center gap-3.5 shadow-3xs">
          <div className="p-3 bg-red-600 text-white rounded-xl">
            <ShieldAlert className="w-5 h-5" />
          </div>
          <div>
            <span className="text-[10.5px] font-bold text-red-300 block uppercase tracking-wider">사망 사고</span>
            <span className={`text-xl font-black ${stats.fatalCount > 0 ? 'text-red-600' : 'text-slate-800'}`}>
              {stats.fatalCount} <span className="text-xs font-semibold text-slate-500">건</span>
            </span>
          </div>
        </div>
      </div>

      {/* 2. 통계 차트 그리드 레이아웃 */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        
        {/* A. 피해자 구분별 통계 */}
        <div className="bg-white border border-slate-200/80 rounded-2xl p-4.5 shadow-3xs space-y-4">
          <div className="flex items-center gap-1.5 border-b border-slate-100 pb-2">
            <Users className="w-4 h-4 text-indigo-500" />
            <h4 className="font-black text-xs text-slate-800">피해자 구분별 통계</h4>
          </div>
          
          <div className="space-y-3.5 pt-1.5">
            {VICTIM_TYPES.map(vt => {
              const count = stats.victimCounts[vt.code as keyof typeof stats.victimCounts] || 0;
              const pct = stats.totalCount > 0 ? Math.round((count / stats.totalCount) * 100) : 0;
              return (
                <div key={vt.code} className="space-y-1">
                  <div className="flex justify-between items-center text-xs font-bold text-slate-700">
                    <span>{vt.label}</span>
                    <span className="font-mono text-slate-900">{count}건 <span className="text-[10px] text-slate-400">({pct}%)</span></span>
                  </div>
                  <div className="h-2 w-full bg-slate-50 rounded-full overflow-hidden border border-slate-100">
                    <div 
                      className={`h-full rounded-full transition-all duration-500 ${
                        vt.code === 'mt_transport_operator' ? 'bg-amber-500' : vt.code === 'contractor_employee' ? 'bg-indigo-500' : vt.code === 'daily_worker' ? 'bg-teal-500' : 'bg-emerald-500'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* B. 상해 분류별 통계 (복수 가능) */}
        <div className="bg-white border border-slate-200/80 rounded-2xl p-4.5 shadow-3xs space-y-3 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-1.5 border-b border-slate-100 pb-2 mb-2">
              <HeartPulse className="w-4 h-4 text-rose-500" />
              <h4 className="font-black text-xs text-slate-800">상해 분류별 현황</h4>
            </div>

            <div className="space-y-2.5 overflow-y-auto max-h-[170px] pr-1 scrollbar-thin">
              {[
                ...INJURY_CLASSIFICATIONS,
                { code: 'drowning', label: '익사 (기존 등록자료)', tooltip: '액체(물 등) 흡입으로 인하여 기도가 폐쇄되어 질식된 상태' }
              ].map(item => {
                const count = stats.injuryClassificationCounts[item.code] || 0;
                const percentOfMax = (count / maxClassificationCount) * 100;
                if (count === 0) return null; // 발생 건수가 없으면 렌더링 생략하여 밀도 확보
                return (
                  <div key={item.code} className="group relative">
                    <div className="flex justify-between items-center text-xs font-bold text-slate-700 mb-0.5">
                      <span className="flex items-center gap-1">
                        {item.label}
                        <span className="hidden group-hover:inline-block absolute left-20 bg-slate-800 text-white text-[9px] p-1.5 rounded shadow-lg z-10 max-w-[180px] font-normal leading-normal">
                          {item.tooltip}
                        </span>
                      </span>
                      <span className="font-mono text-slate-900">{count}건</span>
                    </div>
                    <div className="h-1.5 w-full bg-slate-50 rounded-full overflow-hidden">
                      <div 
                        className="h-full rounded-full bg-rose-500 transition-all duration-500"
                        style={{ width: `${percentOfMax}%` }}
                      />
                    </div>
                  </div>
                );
              })}
              {Object.values(stats.injuryClassificationCounts).every(v => v === 0) && (
                <div className="text-center text-slate-400 py-8 font-bold text-[11px]">발생 기록 없음</div>
              )}
            </div>
          </div>

          <div className="text-[10px] text-slate-400 font-bold bg-slate-50 p-2 rounded-xl border border-slate-100 leading-normal mt-2">
            ※ 한 사고에 여러 상해 분류가 등록될 수 있어, 상해 분류별 합계는 전체 사고 건수와 다를 수 있습니다.
          </div>
        </div>

        {/* C. 재해발생 형태별 통계 */}
        <div className="bg-white border border-slate-200/80 rounded-2xl p-4.5 shadow-3xs space-y-3">
          <div className="flex items-center gap-1.5 border-b border-slate-100 pb-2">
            <Zap className="w-4 h-4 text-amber-500" />
            <h4 className="font-black text-xs text-slate-800">재해발생 형태별(기본) 현황</h4>
          </div>

          <div className="space-y-2.5 overflow-y-auto max-h-[205px] pr-1 scrollbar-thin">
            {ACCIDENT_TYPES.map(item => {
              const count = stats.accidentTypeCounts[item.code] || 0;
              const percentOfMax = (count / maxTypeCount) * 100;
              if (count === 0) return null; // 빈도가 0인 것은 숨김
              return (
                <div key={item.code} className="group relative">
                  <div className="flex justify-between items-center text-xs font-bold text-slate-700 mb-0.5">
                    <span className="flex items-center gap-1">
                      {item.label}
                      <span className="hidden group-hover:inline-block absolute left-20 bg-slate-800 text-white text-[9px] p-1.5 rounded shadow-lg z-10 max-w-[180px] font-normal leading-normal">
                        {item.tooltip}
                      </span>
                    </span>
                    <span className="font-mono text-slate-900">{count}건</span>
                  </div>
                  <div className="h-1.5 w-full bg-slate-50 rounded-full overflow-hidden">
                    <div 
                      className="h-full rounded-full bg-amber-500 transition-all duration-500"
                      style={{ width: `${percentOfMax}%` }}
                    />
                  </div>
                </div>
              );
            })}
            {Object.values(stats.accidentTypeCounts).every(v => v === 0) && (
              <div className="text-center text-slate-400 py-12 font-bold text-[11px]">발생 기록 없음</div>
            )}
          </div>
        </div>

      </div>
    </div>
  );
};
