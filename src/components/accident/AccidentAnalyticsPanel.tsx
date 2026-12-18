/**
 * @file AccidentAnalyticsPanel.tsx
 * @description 경영진 전용 재해사고 심층 다차원 통계 분석 패널 컴포넌트입니다.
 *              피해자 유형(MT운송사업자 포함), 상해 부위 및 분류 분리 계측, 재해 발생 형태별 빈도 및
 *              누적 휴업일수(lostWorkDays), 중대재해 통계, 그리고 점검 성적과의 상관 참고 데이터를
 *              미려한 Bento Grid 및 Recharts 차트 형식으로 렌더링합니다.
 */

import React, { useMemo } from 'react';
import { AccidentRecord, InspectionRecord } from '../../types';
import { logFunctionCall } from '../../utils/logger';
import { migrateAccidentRecords } from '../../utils/accidentMigration';
import { deduplicateAccidentsById, isCountableAccident } from '../../utils/accidentUtils';
import { 
  VICTIM_TYPE_LABELS, 
  INJURY_CLASSIFICATION_LABELS, 
  ACCIDENT_TYPE_LABELS 
} from './AccidentConfig';
import { 
  ResponsiveContainer, 
  BarChart, 
  Bar, 
  XAxis, 
  YAxis, 
  Tooltip, 
  PieChart, 
  Pie, 
  Cell,
  Legend
} from 'recharts';
import { ShieldAlert, Users, Heart, Award, ArrowUpRight, CheckSquare, Compass } from 'lucide-react';

interface AccidentAnalyticsPanelProps {
  accidents: AccidentRecord[];
  inspections: InspectionRecord[];
}

/**
 * 경영진 전용 재해사고 분석 패널 컴포넌트
 * @function AccidentAnalyticsPanel
 * @param {AccidentAnalyticsPanelProps} props - 사고 이력 및 점검 이력 배열
 */
export const AccidentAnalyticsPanel: React.FC<AccidentAnalyticsPanelProps> = ({
  accidents,
  inspections
}) => {
  logFunctionCall('AccidentAnalyticsPanel.render', { 
    rawAccidentsCount: accidents?.length,
    inspectionsCount: inspections?.length 
  });

  // 1. 실시간 안심 데이터 정합성 마이그레이션 파이프라인 작동
  const processedAccidents = useMemo(() => {
    logFunctionCall('AccidentAnalyticsPanel.processedAccidentsMigration');
    if (!accidents) return [];
    const migrated = migrateAccidentRecords(accidents);
    return deduplicateAccidentsById(migrated).filter(isCountableAccident);
  }, [accidents]);

  const totalAccidentsCount = processedAccidents.length;

  // 2. [통계 A] 피해자 구분별 사고 건수 및 비율 계산
  const victimTypeStats = useMemo(() => {
    logFunctionCall('AccidentAnalyticsPanel.calculateVictimTypeStats');
    const counts: Record<string, number> = {
      employee: 0,
      daily_worker: 0,
      mt_transport_operator: 0,
      contractor_employee: 0
    };

    processedAccidents.forEach(acc => {
      const vt = acc.victimType || 'employee';
      if (counts[vt] !== undefined) {
        counts[vt]++;
      } else {
        counts[vt] = (counts[vt] || 0) + 1;
      }
    });

    return Object.entries(counts).map(([key, val]) => {
      const ratio = totalAccidentsCount > 0 ? Math.round((val / totalAccidentsCount) * 100) : 0;
      return {
        key,
        label: VICTIM_TYPE_LABELS[key] || key,
        value: val,
        ratio
      };
    });
  }, [processedAccidents, totalAccidentsCount]);

  // MT운송사업자 통계 다이렉트 추출 (경영진 관점 중요 지표)
  const mtOperatorStats = useMemo(() => {
    const mtStat = victimTypeStats.find(s => s.key === 'mt_transport_operator');
    return {
      count: mtStat ? mtStat.value : 0,
      ratio: mtStat ? mtStat.ratio : 0
    };
  }, [victimTypeStats]);

  // 3. [통계 B] 상해 부위별 사고 발생 빈도 (다중 선택 플래닝)
  const injuryBodyPartStats = useMemo(() => {
    logFunctionCall('AccidentAnalyticsPanel.calculateInjuryBodyPartStats');
    const partCounts: Record<string, number> = {};

    processedAccidents.forEach(acc => {
      if (acc.injuryBodyParts && Array.isArray(acc.injuryBodyParts)) {
        acc.injuryBodyParts.forEach(ib => {
          if (ib.part) {
            partCounts[ib.part] = (partCounts[ib.part] || 0) + 1;
          }
        });
      }
    });

    return Object.entries(partCounts)
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 6); // 상위 6개 노출
  }, [processedAccidents]);

  // 4. [통계 C] 상해 분류별 사고 발생 빈도 (다중 선택 플래닝)
  const injuryClassificationStats = useMemo(() => {
    logFunctionCall('AccidentAnalyticsPanel.calculateInjuryClassificationStats');
    const classCounts: Record<string, number> = {};

    processedAccidents.forEach(acc => {
      if (acc.injuryClassifications && Array.isArray(acc.injuryClassifications)) {
        acc.injuryClassifications.forEach(ic => {
          const label = INJURY_CLASSIFICATION_LABELS[ic] || ic;
          classCounts[label] = (classCounts[label] || 0) + 1;
        });
      }
    });

    return Object.entries(classCounts)
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 6); // 상위 6개 노출
  }, [processedAccidents]);

  // 5. [통계 D] 재해 발생 형태별 빈도 및 누적 휴업일수 (lostWorkDays)
  const accidentTypeAndDaysStats = useMemo(() => {
    logFunctionCall('AccidentAnalyticsPanel.calculateAccidentTypeAndDaysStats');
    const stats: Record<string, { count: number; lostDays: number }> = {};

    processedAccidents.forEach(acc => {
      const typeCode = acc.primaryAccidentType || 'other';
      const typeLabel = ACCIDENT_TYPE_LABELS[typeCode] || acc.accidentTypeOther || '기타';
      const days = acc.lostWorkDays || 0;

      if (!stats[typeLabel]) {
        stats[typeLabel] = { count: 0, lostDays: 0 };
      }
      stats[typeLabel].count++;
      stats[typeLabel].lostDays += days;
    });

    return Object.entries(stats).map(([type, data]) => ({
      type,
      count: data.count,
      lostDays: data.lostDays
    })).sort((a, b) => b.count - a.count);
  }, [processedAccidents]);

  // 6. [통계 E] 중대재해 및 사망사고 고수위 지표
  const criticalSafetyMetrics = useMemo(() => {
    let seriousCount = 0;
    let fatalCount = 0;

    processedAccidents.forEach(acc => {
      if (acc.seriousAccidentStatus === 'yes') {
        seriousCount++;
      }
      if (acc.absenceType === 'fatal') {
        fatalCount++;
      }
    });

    return { seriousCount, fatalCount };
  }, [processedAccidents]);

  // 7. [통계 F] 사업장별 최빈 재해발생 형태 추출
  const siteMajorAccidentTypes = useMemo(() => {
    logFunctionCall('AccidentAnalyticsPanel.calculateSiteMajorAccidentTypes');
    const siteGroups: Record<string, Record<string, number>> = {};

    processedAccidents.forEach(acc => {
      if (!acc.siteName) return;
      const typeCode = acc.primaryAccidentType || 'other';
      const typeLabel = ACCIDENT_TYPE_LABELS[typeCode] || acc.accidentTypeOther || '기타';

      if (!siteGroups[acc.siteName]) {
        siteGroups[acc.siteName] = {};
      }
      siteGroups[acc.siteName][typeLabel] = (siteGroups[acc.siteName][typeLabel] || 0) + 1;
    });

    return Object.entries(siteGroups).map(([site, typeMap]) => {
      const sortedTypes = Object.entries(typeMap).sort((a, b) => b[1] - a[1]);
      const majorType = sortedTypes[0] ? `${sortedTypes[0][0]} (${sortedTypes[0][1]}건)` : '없음';
      const totalSiteAccidents = Object.values(typeMap).reduce((sum, v) => sum + v, 0);

      return {
        site,
        majorType,
        totalCount: totalSiteAccidents
      };
    });
  }, [processedAccidents]);

  // 8. [통계 G] 점검 결과와 재해 발생의 유기적 상관 대조 참고자료 모델링
  const correlationNotes = useMemo(() => {
    logFunctionCall('AccidentAnalyticsPanel.calculateCorrelationNotes');
    // 실제 각 사업장의 컨베이어나 믹서 지적 건수와 실제 발생된 사고 기인물 대조분석
    if (totalAccidentsCount === 0) return [];

    const notes: { siteName: string; text: string; riskLevel: 'high' | 'medium' | 'info' }[] = [];

    // 사업장별 설비 지적수 카운팅
    const siteDeficiencyCounts: Record<string, { conveyor: number; mixer: number; total: number }> = {};
    inspections.forEach(ins => {
      if (!ins.siteName) return;
      if (!siteDeficiencyCounts[ins.siteName]) {
        siteDeficiencyCounts[ins.siteName] = { conveyor: 0, mixer: 0, total: 0 };
      }
      // 문항 텍스트나 설비에서 필터링
      const isConveyor = ins.equipmentName?.includes('컨베이어') || ins.question?.includes('컨베이어');
      const isMixer = ins.equipmentName?.includes('믹서') || ins.question?.includes('믹서');
      
      if (ins.grade === 'C' || ins.grade === 'D' || ins.status === 'open') {
        siteDeficiencyCounts[ins.siteName].total++;
        if (isConveyor) siteDeficiencyCounts[ins.siteName].conveyor++;
        if (isMixer) siteDeficiencyCounts[ins.siteName].mixer++;
      }
    });

    // 사고 데이터 기인물 매칭
    processedAccidents.forEach(acc => {
      if (!acc.siteName) return;
      const defData = siteDeficiencyCounts[acc.siteName] || { conveyor: 0, mixer: 0, total: 0 };
      const isConveyorAcc = acc.rootAgent?.includes('컨베이어') || acc.accidentDescription?.includes('컨베이어');
      const isMixerAcc = acc.rootAgent?.includes('믹서') || acc.accidentDescription?.includes('믹서');

      if (isConveyorAcc && defData.conveyor > 0) {
        notes.push({
          siteName: acc.siteName,
          text: `점검 당시 컨베이어 분야 미흡 지적(${defData.conveyor}건)이 있었으며, 해당 설비에서 정밀 사고가 발생하였습니다. 차기 법정안전검사 시 방호 안전 조치를 대폭 강화해야 합니다.`,
          riskLevel: 'high'
        });
      } else if (isMixerAcc && defData.mixer > 0) {
        notes.push({
          siteName: acc.siteName,
          text: `믹서기 세부 지적 위반 사항(${defData.mixer}건)과 가동 수리 중 오인 기계충돌 사고가 긴밀히 교차합니다. 정비 전 주전원 완전차단 및 인터록 보수를 긴급 권장합니다.`,
          riskLevel: 'high'
        });
      } else if (defData.total > 15) {
        notes.push({
          siteName: acc.siteName,
          text: `미완료 지적사항 누적(${defData.total}건)으로 인한 안전 불감증 리스크가 전반적 사고 발생과 연관되어 있을 확률이 농후합니다. 종합 조치 이행률 제고를 당부합니다.`,
          riskLevel: 'medium'
        });
      }
    });

    // 고유 중복 제거
    const uniqueNotes: typeof notes = [];
    const seen = new Set<string>();
    notes.forEach(item => {
      const key = `${item.siteName}_${item.text}`;
      if (!seen.has(key)) {
        seen.add(key);
        uniqueNotes.push(item);
      }
    });

    return uniqueNotes;
  }, [processedAccidents, inspections, totalAccidentsCount]);

  // 차트 컬러 스키마 선언
  const COLORS = ['#6366f1', '#f59e0b', '#10b981', '#ec4899', '#8b5cf6', '#3b82f6'];

  return (
    <div id="accident-analytics-bento-panel" className="space-y-6">
      
      {/* 1. 상단 타이틀 카드 */}
      <div className="flex items-center gap-2 border-b border-slate-200 pb-3">
        <Award className="w-5 h-5 text-indigo-600 shrink-0" />
        <h2 className="text-sm font-black text-slate-800 tracking-tight">재해사고 통계 및 안전보건 연관성 교차 대조 분석 보드</h2>
      </div>

      {totalAccidentsCount === 0 ? (
        <div className="text-center py-10 bg-slate-50 border border-slate-200 rounded-2xl text-slate-400 font-bold">
          수집된 재해사고 정보 데이터가 존재하지 않아 통계 그래픽 분석이 비활성화되었습니다.
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          
          {/* Bento-card 1. 중대 안전보건 경고 지표 & MT운송사업자 지표 (4-cols) */}
          <div className="lg:col-span-4 flex flex-col gap-4">
            
            {/* 중대사상 경고 보드 */}
            <div className="bg-gradient-to-br from-rose-900 to-red-950 text-white rounded-2xl p-4.5 border border-rose-800 flex flex-col justify-between h-[150px] shadow-sm relative overflow-hidden">
              <div className="absolute right-[-10px] bottom-[-20px] opacity-10">
                <ShieldAlert className="w-40 h-40" />
              </div>
              <div className="flex justify-between items-start z-10">
                <span className="text-[10px] font-black tracking-wider text-rose-300 uppercase">중대 위해 안전 경고 지표</span>
                <span className="px-2 py-0.5 rounded-full bg-red-800 text-[9.5px] font-bold text-red-100 border border-red-700 animate-pulse">실시간 모니터링</span>
              </div>
              <div className="grid grid-cols-2 gap-2 mt-2 z-10">
                <div className="border-r border-rose-800/80 pr-2">
                  <p className="text-[10px] text-rose-300 font-semibold">중대재해 대상 사업장</p>
                  <p className="text-2xl font-black text-white mt-1">{criticalSafetyMetrics.seriousCount} <span className="text-xs font-bold text-rose-300">개소</span></p>
                </div>
                <div className="pl-2">
                  <p className="text-[10px] text-rose-300 font-semibold">사망 사고 총계</p>
                  <p className="text-2xl font-black text-rose-400 mt-1">{criticalSafetyMetrics.fatalCount} <span className="text-xs font-bold text-rose-300">건</span></p>
                </div>
              </div>
            </div>

            {/* MT운송사업자 집중 모니터링 보드 */}
            <div className="bg-white rounded-2xl p-4.5 border border-slate-200/80 flex flex-col justify-between h-[175px] shadow-3xs relative">
              <div className="flex justify-between items-start">
                <div className="space-y-1">
                  <span className="text-[10.5px] font-bold text-slate-400 uppercase tracking-tight block">MT운송사업자 발생 집중 지수</span>
                  <p className="text-[10px] text-slate-500 font-medium">제3자 물류 및 특고 근로자 보호 분석</p>
                </div>
                <div className="p-2 bg-amber-50 rounded-lg text-amber-600">
                  <Users className="w-4 h-4" />
                </div>
              </div>
              <div className="mt-2.5">
                <div className="flex justify-between items-baseline">
                  <span className="text-3xl font-black text-slate-800">{mtOperatorStats.count} <span className="text-xs font-bold text-slate-400">건</span></span>
                  <span className="text-xs font-black text-amber-600 bg-amber-50 border border-amber-100 px-2 py-0.5 rounded-full">
                    전체 대비 {mtOperatorStats.ratio}%
                  </span>
                </div>
                <div className="w-full bg-slate-100 h-1.5 rounded-full overflow-hidden mt-3">
                  <div className="bg-amber-500 h-full rounded-full" style={{ width: `${mtOperatorStats.ratio}%` }}></div>
                </div>
              </div>
              <span className="text-[9.5px] text-slate-400 font-bold block pt-2 border-t border-slate-50">
                ※ 레미콘 믹서 트럭 운송업자 등 취약계층 재해사고 예방 조치 필수
              </span>
            </div>

          </div>

          {/* Bento-card 2. 피해자 구분별 분포 비율 원형 차트 (4-cols) */}
          <div className="lg:col-span-4 bg-white rounded-2xl p-5 border border-slate-200/80 shadow-3xs flex flex-col h-[341px]">
            <span className="text-[11px] font-black text-slate-800 block mb-1">피해자 분류 비율 현황 (한글화 검정)</span>
            <span className="text-[9.5px] text-slate-400 font-bold block mb-4">근로자 vs 협력사 vs MT운송업자</span>
            
            <div className="flex-1 min-h-[180px] relative">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={victimTypeStats}
                    cx="50%"
                    cy="50%"
                    innerRadius={55}
                    outerRadius={75}
                    paddingAngle={3}
                    dataKey="value"
                  >
                    {victimTypeStats.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip 
                    contentStyle={{ fontSize: '10.5px', borderRadius: '8px', border: '1px solid #e2e8f0' }}
                    formatter={(value: any, name: any, props: any) => [`${value}건 (${props.payload.ratio}%)`, props.payload.label]}
                  />
                </PieChart>
              </ResponsiveContainer>
              
              <div className="absolute top-[45%] left-1/2 -translate-x-1/2 -translate-y-1/2 text-center pointer-events-none">
                <span className="text-[10px] text-slate-400 font-bold uppercase block">총계</span>
                <span className="text-xl font-black text-slate-800">{totalAccidentsCount}건</span>
              </div>
            </div>

            {/* 범례 리스트 */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 pt-2 border-t border-slate-100 text-[10px] text-slate-500 font-bold">
              {victimTypeStats.map((item, idx) => (
                <div key={item.key} className="text-center truncate">
                  <span className="inline-block w-2 h-2 rounded-full mr-1.5" style={{ backgroundColor: COLORS[idx % COLORS.length] }}></span>
                  <span className="text-slate-700">{item.label}</span>
                  <p className="text-[9px] text-slate-400 mt-0.5">{item.value}건 ({item.ratio}%)</p>
                </div>
              ))}
            </div>

          </div>

          {/* Bento-card 3. 재해발생 형태별 빈도 및 누적 휴업일수 바 차트 (4-cols) */}
          <div className="lg:col-span-4 bg-white rounded-2xl p-5 border border-slate-200/80 shadow-3xs flex flex-col h-[341px]">
            <span className="text-[11px] font-black text-slate-800 block mb-1">재해 발생형태 빈도 및 휴업 피해 누적</span>
            <span className="text-[9.5px] text-slate-400 font-bold block mb-4">형태별 총 사고 건수와 lostWorkDays 합계</span>

            <div className="flex-1 min-h-[220px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={accidentTypeAndDaysStats} margin={{ top: 5, right: 5, left: -25, bottom: 5 }}>
                  <XAxis dataKey="type" tick={{ fontSize: 9, fontWeight: 700, fill: '#64748b' }} />
                  <YAxis tick={{ fontSize: 9, fontWeight: 700, fill: '#64748b' }} />
                  <Tooltip contentStyle={{ fontSize: '10px', borderRadius: '8px' }} />
                  <Bar dataKey="count" name="발생건수" fill="#6366f1" radius={[4, 4, 0, 0]} barSize={14} />
                  <Bar dataKey="lostDays" name="누적 휴업일수" fill="#ec4899" radius={[4, 4, 0, 0]} barSize={14} />
                  <Legend wrapperStyle={{ fontSize: '9px', fontWeight: 700, paddingTop: '10px' }} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Bento-card 4. 상해 부위별 사고 분석 (6-cols, 다중 선택 분리) */}
          <div className="lg:col-span-6 bg-white rounded-2xl p-5 border border-slate-200/80 shadow-3xs flex flex-col h-[270px]">
            <div className="flex justify-between items-center border-b border-slate-100 pb-2 mb-3">
              <span className="text-[11px] font-black text-slate-800 flex items-center gap-1.5">
                <Heart className="w-4 h-4 text-indigo-500 shrink-0" />
                상해 부위별 피해 누적 Top 6
              </span>
              <span className="text-[9px] bg-indigo-50 text-indigo-700 px-2 py-0.5 rounded font-black">상해부위 독립 계계</span>
            </div>
            
            <div className="flex-1 space-y-2.5 overflow-y-auto pr-1">
              {injuryBodyPartStats.length === 0 ? (
                <div className="text-center py-10 text-slate-400">등록된 상해 부위 정보가 없습니다.</div>
              ) : (
                injuryBodyPartStats.map((item, idx) => {
                  const maxCount = Math.max(...injuryBodyPartStats.map(i => i.count));
                  const percent = maxCount > 0 ? (item.count / maxCount) * 100 : 0;
                  return (
                    <div key={item.name} className="space-y-1">
                      <div className="flex justify-between text-[10.5px] font-bold text-slate-600">
                        <span>{idx + 1}. {item.name}</span>
                        <span className="text-slate-800">{item.count} 회 포착</span>
                      </div>
                      <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
                        <div className="h-full bg-indigo-500 rounded-full" style={{ width: `${percent}%` }}></div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Bento-card 5. 상해 분류별 사고 분석 (6-cols, 다중 선택 분리) */}
          <div className="lg:col-span-6 bg-white rounded-2xl p-5 border border-slate-200/80 shadow-3xs flex flex-col h-[270px]">
            <div className="flex justify-between items-center border-b border-slate-100 pb-2 mb-3">
              <span className="text-[11px] font-black text-slate-800 flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-rose-500 shrink-0" />
                상해 분류별 피해 발생 빈도 Top 6
              </span>
              <span className="text-[9px] bg-rose-50 text-rose-700 px-2 py-0.5 rounded font-black">상해분류 독립 계계</span>
            </div>

            <div className="flex-1 space-y-2.5 overflow-y-auto pr-1">
              {injuryClassificationStats.length === 0 ? (
                <div className="text-center py-10 text-slate-400">등록된 상해 분류 정보가 없습니다.</div>
              ) : (
                injuryClassificationStats.map((item, idx) => {
                  const maxCount = Math.max(...injuryClassificationStats.map(i => i.count));
                  const percent = maxCount > 0 ? (item.count / maxCount) * 100 : 0;
                  return (
                    <div key={item.name} className="space-y-1">
                      <div className="flex justify-between text-[10.5px] font-bold text-slate-600">
                        <span>{idx + 1}. {item.name}</span>
                        <span className="text-slate-800">{item.count} 회 포착</span>
                      </div>
                      <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
                        <div className="h-full bg-rose-500 rounded-full" style={{ width: `${percent}%` }}></div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Bento-card 6. 사업장별 주요 발생형태 & 점검 연관 대조 분석 피드백 (12-cols 전체 넓이) */}
          <div className="lg:col-span-12 grid grid-cols-1 md:grid-cols-2 gap-6 bg-slate-55 bg-indigo-50/15 p-5 border border-indigo-100 rounded-3xl">
            
            {/* 왼쪽 하위 영역: 사업장별 지표 목록 */}
            <div className="space-y-3.5">
              <span className="text-[11px] font-black text-indigo-900 block flex items-center gap-1.5">
                <Compass className="w-4 h-4 text-indigo-600 shrink-0" />
                공장(사업장)별 주요 최빈 재해발생 형태
              </span>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[10.5px] border-collapse bg-white border border-slate-200 rounded-2xl overflow-hidden">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold">
                      <th className="p-2 px-3">사업장명</th>
                      <th className="p-2 text-center">총 누적 사고</th>
                      <th className="p-2 px-3">가장 빈출된 재해 형태</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-slate-700">
                    {siteMajorAccidentTypes.length === 0 ? (
                      <tr>
                        <td colSpan={3} className="p-4 text-center text-slate-400 font-bold">집계 내역 없음</td>
                      </tr>
                    ) : (
                      siteMajorAccidentTypes.map(item => (
                        <tr key={item.site} className="hover:bg-indigo-50/20">
                          <td className="p-2 px-3 font-bold text-slate-800">{item.site}</td>
                          <td className="p-2 text-center font-bold text-slate-600">{item.totalCount}건</td>
                          <td className="p-2 px-3 font-black text-indigo-700">{item.majorType}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* 오른쪽 하위 영역: 점검결과 연관 분석 피드백 메시지 보드 */}
            <div className="space-y-3.5 flex flex-col justify-between">
              <div>
                <span className="text-[11px] font-black text-indigo-900 block flex items-center gap-1.5 mb-2">
                  <CheckSquare className="w-4 h-4 text-indigo-600 shrink-0" />
                  점검결과 - 재해형태 유기적 연관분석 보고서 (AI/Data Cross-Ref)
                </span>
                <p className="text-[10px] text-slate-400 font-bold mb-3">
                  공장의 취약 설비 지적 상태와 실제 기인물 기반 재해 발생 이력을 대조한 위험 시그널입니다.
                </p>
              </div>

              <div className="flex-1 overflow-y-auto max-h-[140px] space-y-2 pr-1">
                {correlationNotes.length === 0 ? (
                  <div className="text-center py-8 bg-white/50 border border-dashed border-slate-200 rounded-2xl text-slate-400 font-bold">
                    현재 유의미한 점검결과 대조 위험 상관관계 경보가 없습니다. 안전 상태를 유지하고 있습니다.
                  </div>
                ) : (
                  correlationNotes.map((note, idx) => {
                    let levelBadge = 'bg-slate-100 text-slate-700 border-slate-200';
                    if (note.riskLevel === 'high') {
                      levelBadge = 'bg-rose-50 text-rose-700 border-rose-200 font-black animate-pulse';
                    } else if (note.riskLevel === 'medium') {
                      levelBadge = 'bg-amber-50 text-amber-700 border-amber-200 font-bold';
                    }

                    return (
                      <div key={idx} className="bg-white p-3 rounded-xl border border-slate-200 flex flex-col gap-1 hover:border-indigo-300 transition">
                        <div className="flex items-center justify-between">
                          <span className="font-black text-slate-800 text-[10.5px]">{note.siteName}</span>
                          <span className={`px-1.5 py-0.2 rounded border text-[9px] uppercase tracking-wider ${levelBadge}`}>
                            {note.riskLevel === 'high' ? '연관성 매우높음' : '의심 분석'}
                          </span>
                        </div>
                        <p className="text-[10px] leading-relaxed text-slate-600 mt-0.5">
                          {note.text}
                        </p>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

          </div>

        </div>
      )}

    </div>
  );
};
