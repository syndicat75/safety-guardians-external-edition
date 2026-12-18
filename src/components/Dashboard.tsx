/**
 * @file Dashboard.tsx
 * @description 사업장 점검 데이터를 심층 다차원 집계하여 대분류별 평균, 등급 분포, 
 *             미흡 항목 TOP 5, 하위 순위 사업장 등을 일괄 표출하고 CSV 추출을 중점 서비스하는 통계 모듈입니다.
 */

import React, { useMemo, useState } from 'react';
import { InspectionRecord, CurrentUser } from '../types';
import { logFunctionCall, logEvent } from '../utils/logger';
import { APP_CONFIG, getGradeInfo, formatQuarterToDisplay } from '../config';
import {
  normalizeInspectionScore,
  resolveWorkplaceInspectionGrade,
  isUnresolvedCriticalFinding,
  getWorkplaceGradeLabel,
  getWorkplaceGradeReason
} from '../utils/inspectionGrade';
import { calculateDynamicMaxScore, calculateDynamicDivisionScores } from '../utils/scoreHelper';
import { resolveInspectionScore, resolveCanonicalInspectionItems, computeFullInspectionScoring, isLightweightRecord, DEFAULT_GRADE_POLICY } from '../utils/inspectionScoring';
import { resolveInspectionScope, calculateSectionScoresByScope } from '../utils/inspectionScope';
import { FileSpreadsheet, Medal, AlertOctagon, TrendingUp, BarChart2, Star, Download, Wrench, Clock, CheckCircle2, AlertTriangle, CheckSquare } from 'lucide-react';
import { getSavedActions, syncActionsFromRemote, resolveImprovementActionScope } from '../utils/improvementSync';
import { getCurrentSession } from '../utils/authHelper';
import {
  isValidImprovementAction,
  getValidImprovementActions,
  analyzeImprovementActionsDebug,
  isActionCompleted,
  isActionOverdue,
  formatActionStatusWithOverdue
} from '../utils/correctiveActionUtils';
import { db } from '../utils/firebase';
import { ImprovementAction } from '../types';

interface DashboardProps {
  inspections: InspectionRecord[];
  currentUser?: CurrentUser | null;
}

export default function Dashboard({ inspections, currentUser }: DashboardProps) {
  const effectiveUser = currentUser ?? getCurrentSession();
  const actionScope = resolveImprovementActionScope(effectiveUser);
  const [selectedQuarter, setSelectedQuarter] = useState<string>('전체');
  const [actions, setActions] = useState<ImprovementAction[]>(() => getSavedActions(actionScope));

  // 개선조치 원격 Firestore 동기화 (사용자 스코프 변경 시 완전 초기화 및 재조회)
  React.useEffect(() => {
    let isMounted = true;
    setActions(getSavedActions(actionScope));
    const loadRemoteActions = async () => {
      try {
        const synced = await syncActionsFromRemote(db, false, actionScope);
        if (isMounted && Array.isArray(synced)) {
          setActions(synced);
        }
      } catch (err) {
        console.warn('Dashboard failed to sync actions from remote:', err);
      }
    };
    loadRemoteActions();
    return () => {
      isMounted = false;
    };
  }, [effectiveUser?.id, actionScope]);

  // 컴포넌트 마운트 및 주요 필터 변경에 대응하는 로깅 진행
  React.useEffect(() => {
    logEvent('DASHBOARD', 'Dashboard rendering with quarter filter:', { selectedQuarter });
  }, [selectedQuarter]);

  // 분기별 필터링 거침
  const filteredInspections = useMemo(() => {
    logFunctionCall('filterInspectionsForDashboard');
    const safeInspections = Array.isArray(inspections) ? inspections : [];
    if (selectedQuarter === '전체') return safeInspections;
    return safeInspections.filter(i => i && i.quarter === selectedQuarter);
  }, [inspections, selectedQuarter]);

  // 사용 가능한 분기 리스트 수집
  const availableQuarters = useMemo(() => {
    const safeInspections = Array.isArray(inspections) ? inspections : [];
    return ['전체', ...Array.from(new Set(safeInspections.map(i => i && i.quarter).filter(Boolean)))];
  }, [inspections]);

  /**
   * 1. 종합 통계 데이터 계산
   */
  const metrics = useMemo(() => {
    logFunctionCall('calculateDashboardMetrics');
    const safeFiltered = Array.isArray(filteredInspections) ? filteredInspections : [];
    const totalCount = safeFiltered.length;
    const completedCount = safeFiltered.filter(i => i && i.status === '완료').length;
    
    // 점수가 입력 완료된 건들 중 신뢰 가능한 점수가 산출되는 건들만 대상으로 평균/최고/최저점 도출
    const completedRecords = safeFiltered.filter(i => i && i.status === '완료');
    const validScoredRecords = completedRecords.map(i => {
      const scoring = computeFullInspectionScoring(i);
      return {
        record: i,
        scoring,
        isUnreliable: !scoring.isReliable
      };
    }).filter(item => !item.isUnreliable);

    const scoredLength = validScoredRecords.length;
    
    // 개별 레코드의 동적 만점을 기준으로 백분율들을 합산하여 가중평균구함
    const rawPctSum = validScoredRecords.reduce((sum, item) => {
      const pct = item.scoring.normalizedScore !== null ? item.scoring.normalizedScore : 0;
      return sum + pct;
    }, 0);
    
    const avgPercentage = scoredLength > 0 ? (rawPctSum / scoredLength) : 0;
    
    // 최고점 및 최저점 도정
    let maxPct = 0;
    let minPct = scoredLength > 0 ? 100 : 0;
    
    validScoredRecords.forEach(item => {
      const pct = item.scoring.normalizedScore !== null ? item.scoring.normalizedScore : 0;
      if (pct > maxPct) maxPct = pct;
      if (pct < minPct) minPct = pct;
    });

    if (scoredLength === 0) {
      minPct = 0;
    }

    // 미흡 사업장 수 (백분율 환산 80점 미만 또는 등급 poor 건수)
    const poorCount = validScoredRecords.filter(item => {
      const pct = item.scoring.normalizedScore !== null ? item.scoring.normalizedScore : 0;
      return pct < 80 || item.scoring.finalGrade === 'poor';
    }).length;

    // 미흡 점유율
    const poorRatio = scoredLength > 0 ? Math.round((poorCount / scoredLength) * 1000) / 10 : 0;

    return {
      totalCount,
      completedCount,
      completedRatio: totalCount > 0 ? Math.round((completedCount / totalCount) * 1000) / 10 : 0,
      avgPercentage: Math.round(avgPercentage * 10) / 10,
      maxPct: Math.round(maxPct * 10) / 10,
      minPct: Math.round(minPct * 10) / 10,
      poorCount,
      poorRatio
    };
  }, [filteredInspections]);

  /**
   * 2. 등급별 사업장 수 (5단계 척도: 우수 / 양호 / 보통 / 미흡 / 매우미흡)
   *    대시보드 상 직관적 이탈 및 통계 막대그래프로 렌더링
   */
  const gradeDistribution = useMemo(() => {
    logFunctionCall('gradeDistributionCalculation');
    const safeFiltered = Array.isArray(filteredInspections) ? filteredInspections : [];
    const completedRecords = safeFiltered.filter(i => i && i.status === '완료');
    
    const count = {
      우수: 0,     // 90점 이상
      보통: 0,     // 80점 이상 ~ 90점 미만
      미흡: 0      // 80점 미만 또는 중대위험 미조치
    };

    completedRecords.forEach(i => {
      const scoring = computeFullInspectionScoring(i);
      const isUnreliable = !scoring.isReliable;
      if (isUnreliable) return; // 아직 점수 계산이 불가능한 경량 캐시는 통계 왜곡 방지

      const grade = scoring.finalGrade;

      if (grade === 'excellent') count.우수++;
      else if (grade === 'normal') count.보통++;
      else if (grade === 'poor') count.미흡++;
    });

    return count;
  }, [filteredInspections]);

  /**
   * 3. 대분류별 평균 점수 득점률 (Scope 적용)
   */
  const divisionAverages = useMemo(() => {
    logFunctionCall('divisionAveragesCalculation');
    const safeFiltered = Array.isArray(filteredInspections) ? filteredInspections : [];
    const completedRecords = safeFiltered.filter(i => i && i.status === '완료');
    
    const scope = resolveInspectionScope(selectedQuarter, inspections);

    let systemSum = 0;
    let systemMaxSum = 0;
    let hazardSum = 0;
    let hazardMaxSum = 0;
    let otherSum = 0;
    let otherMaxSum = 0;

    completedRecords.forEach(rec => {
      if (!rec) return;
      const secScores = calculateSectionScoresByScope(rec, scope);

      if (secScores.safetyManagementSystem.score !== null) {
        systemSum += secScores.safetyManagementSystem.score;
        systemMaxSum += secScores.safetyManagementSystem.maxScore;
      }
      if (secScores.hazardIdentificationAndControl.score !== null) {
        hazardSum += secScores.hazardIdentificationAndControl.score;
        hazardMaxSum += secScores.hazardIdentificationAndControl.maxScore;
      }
      if (secScores.safetyPolicyEvaluation.score !== null) {
        otherSum += secScores.safetyPolicyEvaluation.score;
        otherMaxSum += secScores.safetyPolicyEvaluation.maxScore;
      }
    });

    const isSystemExcluded = !scope.applicableSectionIds.includes('safetyManagementSystem');
    const isHazardExcluded = !scope.applicableSectionIds.includes('hazardIdentificationAndControl');
    const isOfficerExcluded = !scope.applicableSectionIds.includes('safetyPolicyEvaluation');

    return {
      scope,
      systemPct: isSystemExcluded || systemMaxSum === 0 ? null : Math.round((systemSum / systemMaxSum) * 100 * 10) / 10,
      hazardPct: isHazardExcluded || hazardMaxSum === 0 ? null : Math.round((hazardSum / hazardMaxSum) * 100 * 10) / 10,
      otherPct: isOfficerExcluded || otherMaxSum === 0 ? null : Math.round((otherSum / otherMaxSum) * 100 * 10) / 10
    };
  }, [filteredInspections, selectedQuarter, inspections]);

  /**
   * 4. 데이터상 미흡/보통 발생 TOP 5 중점 지적 항목 도출 (Summary Defect Aggregate 기반 경량 집계)
   *    - full inspection items 조회 배제 (Firestore 0 Reads 보장)
   *    - inspection_summaries의 defectFindings / urgentFindings 활용
   */
  const topDefectiveItems = useMemo(() => {
    logFunctionCall('topDefectiveItemsCalculation');
    const safeFiltered = Array.isArray(filteredInspections) ? filteredInspections : [];
    const completedRecords = safeFiltered.filter(i => i && i.status === '완료');
    const defectMap: Record<string, { id: string; question: string; division: string; count: number }> = {};

    function itemIDShortener(id: string) {
      if (!id) return '';
      if (id.startsWith('SYS-PLAN-')) return `안전계획-${id.split('-').pop()}`;
      if (id.startsWith('SYS-EDU-')) return `안전교육-${id.split('-').pop()}`;
      if (id.startsWith('SYS-RISK-')) return `위험평가-${id.split('-').pop()}`;
      if (id.startsWith('SYS-EMER-')) return `비상대응-${id.split('-').pop()}`;
      if (id.startsWith('SYS-ENV-')) return `설비관리-${id.split('-').pop()}`;
      if (id.startsWith('SYS-OUT-')) return `도급협력-${id.split('-').pop()}`;
      if (id.startsWith('SYS-CONST-')) return `외주공사-${id.split('-').pop()}`;
      if (id.startsWith('HAZ-BP1-')) return `계량층-${id.split('-').pop()}`;
      if (id.startsWith('HAZ-BP2-')) return `저장층-${id.split('-').pop()}`;
      if (id.startsWith('HAZ-BP3-')) return `믹서층-${id.split('-').pop()}`;
      return id;
    }

    completedRecords.forEach(rec => {
      if (!rec) return;
      const defectFindings = (rec as any).defectFindings;
      const urgentFindings = (rec as any).urgentFindings;

      if (Array.isArray(defectFindings) && defectFindings.length > 0) {
        defectFindings.forEach((f: any) => {
          const qId = f.questionId || f.id || '';
          const qTitle = f.questionTitle || f.question || '';
          const div = f.division || '';
          const shortId = itemIDShortener(qId);
          const mapKey = shortId || qTitle;
          if (!mapKey) return;
          if (!defectMap[mapKey]) {
            defectMap[mapKey] = {
              id: shortId,
              question: qTitle,
              division: div,
              count: 0
            };
          }
          defectMap[mapKey].count += (f.count || 1);
        });
      } else if (Array.isArray(urgentFindings) && urgentFindings.length > 0) {
        urgentFindings.forEach((f: any) => {
          const qId = f.id || '';
          const qTitle = f.question || '';
          const div = f.division || '';
          const shortId = itemIDShortener(qId);
          const mapKey = shortId || qTitle;
          if (!mapKey) return;
          if (!defectMap[mapKey]) {
            defectMap[mapKey] = {
              id: shortId,
              question: qTitle,
              division: div,
              count: 0
            };
          }
          defectMap[mapKey].count += (f.count || 1);
        });
      } else if (Array.isArray(rec.items) && rec.items.length > 0) {
        // 풀 레코드 호환 fallback
        rec.items.forEach(itm => {
          if (!itm) return;
          if (itm.selectedAnswer === '보통' || itm.selectedAnswer === '미흡') {
            const shortId = itemIDShortener(itm.id);
            const mapKey = shortId || itm.question || '';
            if (!mapKey) return;
            if (!defectMap[mapKey]) {
              defectMap[mapKey] = {
                id: shortId,
                question: itm.question || '',
                division: itm.subDivision || itm.division || '',
                count: 0
              };
            }
            defectMap[mapKey].count++;
          }
        });
      }
    });

    return Object.values(defectMap)
      .sort((a, b) => b.count - a.count)
      .slice(0, 5); // 상위 5개
  }, [filteredInspections]);

  /**
   * 5. 점수 하위 사업장 실 하향 순위 5개소 추출 (Bottom Workplaces)
   *    - scoreReliable === true && Number.isFinite(score) 인 레코드만 순위에 포함
   *    - Summary의 확정 점수(normalizedScore) 및 등급(finalGrade) 직접 활용
   *    - 0점 환산점수 유효값 정상 보존 및 중대위험 미흡 강등 등급 보존
   *    - scoreReliable = false인 레코드는 하위 5개 순위 대상에서 제외
   */
  const bottomWorkplaces = useMemo(() => {
    logFunctionCall('bottomWorkplacesCalculation');
    const safeFiltered = Array.isArray(filteredInspections) ? filteredInspections : [];
    const completedRecords = safeFiltered.filter(i => i && i.status === '완료');
    
    return completedRecords
      .map(rec => {
        if (!rec) return null;
        const scoring = computeFullInspectionScoring(rec);
        const normScore = (rec.normalizedScore !== null && rec.normalizedScore !== undefined)
          ? Number(rec.normalizedScore)
          : (scoring.normalizedScore ?? null);
        
        const scoreReliable = (rec as any).scoreReliable !== undefined
          ? Boolean((rec as any).scoreReliable)
          : (scoring.isReliable || (rec.normalizedScore !== null && rec.normalizedScore !== undefined));

        // scoreReliable이 false이거나 점수가 유효한 유한수가 아닌 경우 하위 5개 순위에서 제외
        if (!scoreReliable || normScore === null || !Number.isFinite(normScore)) {
          return null;
        }

        const finalGrade = rec.finalGrade || scoring.finalGrade || 'normal';
        const gradeLabel = rec.gradeLabel || scoring.gradeLabel || getWorkplaceGradeLabel(finalGrade as any);

        return {
          id: rec.id,
          name: rec.workplaceName || '',
          score: normScore,
          scoreReliable: true,
          grade: gradeLabel,
          date: rec.date || ''
        };
      })
      .filter((v): v is NonNullable<typeof v> => v !== null)
      .sort((a, b) => a.score - b.score) // 점수 오름차순 (낮은 순, 0점은 정상 포함)
      .slice(0, 5);
  }, [filteredInspections]);

  /**
   * 6. 점검내역 일체를 CSV 규격 데이터셋으로 변환하여 즉시 다운로드 처리
   *    - Summary의 확정 필드(normalizedScore, finalGrade, finalGradeReason 등) 직접 사용
   *    - 추가 getDocs(inspections) 네트워크 호출 원천 차단 (0 Reads)
   *    - scoreReliable=false 시 점수/등급 "확인 필요" 처리
   *    - Summary aggregate 부재 시 0으로 위조하지 않고 "확인 필요" 처리
   *    - Full Inspection (items 존재)일 때만 items 기반 카운트 계산 fallback
   */
  const handleExportCSV = () => {
    logFunctionCall('handleExportCSV');
    const safeFiltered = Array.isArray(filteredInspections) ? filteredInspections : [];
    const completedRecords = safeFiltered.filter(i => i && i.status === '완료');

    if (completedRecords.length === 0) {
      alert('익스포트할 완료 처리가 된 이력 건수가 존재하지 않습니다.');
      return;
    }

    // CSV 헤더 열 정의
    let csvContent = '\uFEFF'; // 한글 깨짐 방지 BOM 삽입
    csvContent += '순번,사업장명,점검일자,평가분기,종합점수,점수기준등급,최종등급,미조치개선건수,고위험미조치건수,강등사유\n';

    completedRecords.forEach((rec, idx) => {
      const scoring = computeFullInspectionScoring(rec);
      const isSummary = Boolean((rec as any).__isSummary || !Array.isArray(rec.items) || rec.items.length === 0);

      // 점수 신뢰성 및 값 처리
      const scoreReliable = (rec as any).scoreReliable !== undefined
        ? Boolean((rec as any).scoreReliable)
        : (scoring.isReliable || (rec.normalizedScore !== null && rec.normalizedScore !== undefined));

      const rawNormScore = (rec.normalizedScore !== null && rec.normalizedScore !== undefined)
        ? Number(rec.normalizedScore)
        : (scoring.normalizedScore ?? null);

      let scoreDisplay: string | number = '확인 필요';
      if (scoreReliable && rawNormScore !== null && Number.isFinite(rawNormScore)) {
        scoreDisplay = rawNormScore; // 0점도 0으로 정상 출력
      }

      const finalGrade = rec.finalGrade || scoring.finalGrade || 'normal';
      const finalGradeLabel = scoreReliable
        ? (rec.gradeLabel || scoring.gradeLabel || getWorkplaceGradeLabel(finalGrade as any))
        : '확인 필요';

      const scoreBasedGradeLabel = scoreReliable
        ? (rec.scoreGrade || (scoring.scoreBasedGrade ? getWorkplaceGradeLabel(scoring.scoreBasedGrade as any) : finalGradeLabel))
        : '확인 필요';
      
      // 결함 항목 건수 (미흡 + 보통) - aggregate 부재 시 0으로 위조 금지
      let normalDeficienciesDisplay: string | number = '확인 필요';
      if (rec.poorItemCount !== undefined && rec.normalItemCount !== undefined) {
        normalDeficienciesDisplay = (Number(rec.poorItemCount) || 0) + (Number(rec.normalItemCount) || 0);
      } else if (Array.isArray((rec as any).defectFindings)) {
        normalDeficienciesDisplay = (rec as any).defectFindings.length;
      } else if (Array.isArray(rec.urgentFindings)) {
        normalDeficienciesDisplay = rec.urgentFindings.length;
      } else if (!isSummary && Array.isArray(rec.items) && rec.items.length > 0) {
        normalDeficienciesDisplay = rec.items.filter(itm => itm && (itm.selectedAnswer === '미흡' || itm.selectedAnswer === '보통' || itm.rating === '미흡' || itm.rating === '보통')).length;
      } else {
        normalDeficienciesDisplay = '확인 필요';
      }

      // 고위험 미조치 건수 - aggregate 부재 시 0으로 위조 금지
      let unresolvedCriticalDisplay: string | number = '확인 필요';
      if (rec.unresolvedCriticalCount !== undefined) {
        unresolvedCriticalDisplay = Number(rec.unresolvedCriticalCount) || 0;
      } else if (rec.criticalFindingCount !== undefined) {
        unresolvedCriticalDisplay = Number(rec.criticalFindingCount) || 0;
      } else if (!isSummary && Array.isArray(rec.items) && rec.items.length > 0) {
        unresolvedCriticalDisplay = rec.items.filter(isUnresolvedCriticalFinding).length;
      } else {
        unresolvedCriticalDisplay = '확인 필요';
      }

      const reason = rec.finalGradeReason || scoring.criticalOverrideReason || 'N/A';

      const row = [
        idx + 1,
        rec.workplaceName || '',
        rec.date || '',
        rec.quarter || '',
        scoreDisplay,
        scoreBasedGradeLabel,
        finalGradeLabel,
        normalDeficienciesDisplay,
        unresolvedCriticalDisplay,
        reason
      ].map(val => {
        const text = String(val).replace(/"/g, '""');
        return text.includes(',') ? `"${text}"` : text;
      }).join(',');
      csvContent += row + '\n';
    });

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.id = 'download-csv-link';
    link.setAttribute('href', url);
    link.setAttribute('download', `Safety_Guardians_Report_${selectedQuarter}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div id="dashboard-view" className="space-y-6 animate-fade-in">
      
      {/* 1. 대시보드 상단 랙 조작 바 */}
      <div className="bg-white p-6 rounded-3xl border border-slate-200/80 shadow-sm flex flex-col md:flex-row justify-between items-center gap-5">
        <div>
          <h3 className="text-xl md:text-2xl font-bold text-slate-900 flex items-center gap-2">
            <BarChart2 className="w-[20px] h-[20px] text-indigo-600 animate-pulse shrink-0" />
            종합 통계 스마트 대시보드
          </h3>
          <p className="text-[13px] md:text-[14px] text-slate-500 mt-1.5 leading-relaxed">사업장 29개 지점의 점수 수렴 동향, 점검 완료율 및 긴급 보완이 필요한 미흡 등급 항목을 분석합니다.</p>
        </div>

        {/* 조작 필터 및 엑셀 다운로드 */}
        <div className="flex flex-wrap items-center gap-3 w-full md:w-auto justify-end">
          <select
            id="dashboard-quarter-select"
            value={selectedQuarter}
            onChange={(e) => setSelectedQuarter(e.target.value)}
            className="h-11 md:h-12 py-2 px-3.5 border border-slate-200 rounded-xl text-[14px] font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-150 bg-slate-50 text-slate-700 min-w-[140px]"
          >
            {availableQuarters.map(q => (
              <option key={q} value={q}>{q === '전체' ? '전체 분기 점검' : `${formatQuarterToDisplay(q)} 점검`}</option>
            ))}
          </select>

          <button
            id="btn-dashboard-export"
            onClick={handleExportCSV}
            className="h-11 md:h-12 py-2 px-4.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-[14px] font-semibold transition-all shadow-sm flex items-center justify-center gap-2 cursor-pointer hover:scale-[1.02]"
          >
            <Download className="w-[16px] h-[16px]" />
            엑셀 내보내기 (CSV)
          </button>
        </div>
      </div>

      {/* 2. 핵심 4단 KPI 카드 - Bento Grid Style */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        
        {/* 평균 점수 */}
        <div className="bg-white p-6 rounded-3xl border border-slate-200/80 shadow-sm hover:shadow-md transition-all duration-300 flex items-center justify-between">
          <div>
            <span className="text-[13.5px] md:text-[14.5px] text-slate-500 font-bold block mb-1.5">전체 평가 평균점</span>
            <strong className="text-[26px] md:text-[32px] font-bold text-slate-900 font-mono tracking-tight leading-none block tabular-nums">
              {metrics.avgPercentage}<span className="text-[15px] font-bold text-slate-400"> 점</span>
            </strong>
            <span className="text-[12px] md:text-[13px] font-semibold text-slate-400 block mt-2.5 tabular-nums">최저 {metrics.minPct}점 / 최고 {metrics.maxPct}점</span>
          </div>
          <div className="w-12 h-12 bg-indigo-50 border border-indigo-100 rounded-2xl flex items-center justify-center shrink-0">
            <TrendingUp className="w-[20px] h-[20px] text-indigo-600" />
          </div>
        </div>

        {/* 점검 수렴율 */}
        <div className="bg-white p-6 rounded-3xl border border-slate-200/80 shadow-sm hover:shadow-md transition-all duration-300 flex items-center justify-between">
          <div>
            <span className="text-[13.5px] md:text-[14.5px] text-slate-500 font-bold block mb-1.5">체크리스트 수렴율</span>
            <strong className="text-[26px] md:text-[32px] font-bold text-slate-900 font-mono tracking-tight leading-none block tabular-nums">
              {metrics.completedRatio}<span className="text-[15px] font-bold text-slate-400"> %</span>
            </strong>
            <span className="text-[12px] md:text-[13px] font-semibold text-slate-400 block mt-2.5 tabular-nums">수행완료: {metrics.completedCount}건 / {metrics.totalCount}건</span>
          </div>
          <div className="w-12 h-12 bg-emerald-50 border border-emerald-100 rounded-2xl flex items-center justify-center shrink-0">
            <FileSpreadsheet className="w-[20px] h-[20px] text-emerald-600" />
          </div>
        </div>

        {/* 미흡 사업장 */}
        <div className="bg-white p-6 rounded-3xl border border-slate-200/80 shadow-sm hover:shadow-md transition-all duration-300 flex items-center justify-between">
          <div>
            <span className="text-[13.5px] md:text-[14.5px] text-slate-500 font-bold block mb-1.5">안전 경고 관리 개소</span>
            <strong className="text-[26px] md:text-[32px] font-bold text-rose-600 font-mono tracking-tight leading-none block tabular-nums">
              {metrics.poorCount}<span className="text-[15px] font-bold text-rose-400"> 개소</span>
            </strong>
            <span className="text-[12px] md:text-[13px] font-semibold text-rose-400 block mt-2.5 tabular-nums">안전미흡 점유율: {metrics.poorRatio}%</span>
          </div>
          <div className="w-12 h-12 bg-rose-50 border border-rose-100 rounded-2xl flex items-center justify-center shrink-0">
            <AlertOctagon className="w-[20px] h-[20px] text-rose-600 animate-pulse" />
          </div>
        </div>

        {/* 최적 우수 비율 */}
        <div className="bg-white p-6 rounded-3xl border border-slate-200/80 shadow-sm hover:shadow-md transition-all duration-300 flex items-center justify-between">
          <div>
            <span className="text-[13.5px] md:text-[14.5px] text-slate-500 font-bold block mb-1.5">전사 방재 "우수" 달성</span>
            <strong className="text-[26px] md:text-[32px] font-bold text-slate-900 font-mono tracking-tight leading-none block tabular-nums">
              {gradeDistribution.우수}<span className="text-[15px] font-bold text-slate-400"> 개소</span>
            </strong>
            <span className="text-[12px] md:text-[13px] font-semibold text-slate-400 block mt-2.5 tabular-nums">양호 등급 {gradeDistribution.양호}개소 식별</span>
          </div>
          <div className="w-12 h-12 bg-amber-50 border border-amber-100 rounded-2xl flex items-center justify-center shrink-0">
            <Medal className="w-[20px] h-[20px] text-amber-500" />
          </div>
        </div>

      </div>

      {/* 3. 시각 분석 그리드 (등급 분포 차트 / 대분류 성과) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        
        {/* 등급 세그먼트 분포 바차트 */}
        <div className="lg:col-span-7 bg-white p-6 rounded-3xl border border-slate-200/80 shadow-sm flex flex-col justify-between min-h-[350px]">
          <div>
            <h4 className="text-[13px] md:text-[14px] font-bold text-indigo-700 uppercase tracking-wide block">점검 등급별 대역 분포도</h4>
            <span className="text-[13px] md:text-[14px] text-slate-500 mt-1.5 block leading-relaxed">현재 필터 기준에 의해 수성된 사업장들의 실 등급 점유 상태</span>
          </div>

          {/* 리얼 가로형 바 그래프 수작업 구현 */}
          <div className="space-y-4 my-6">
            {(() => {
              const totalGradeCount: number = (Object.values(gradeDistribution) as number[]).reduce((sum, qty) => sum + (Number(qty) || 0), 0);
              return Object.entries(gradeDistribution).map(([grd, qty]) => {
                const count: number = Number(qty) || 0;
                const percentage: number = totalGradeCount > 0 ? (count / totalGradeCount) * 100 : 0;
                const percentDisplay: number = Math.round(percentage);
                const barWidth: number = percentage;
                
                let bColor = 'bg-slate-500';
                if (grd === '우수') bColor = 'bg-emerald-500';
                else if (grd === '양호') bColor = 'bg-teal-500';
                else if (grd === '보통') bColor = 'bg-amber-500';
                else if (grd === '미흡') bColor = 'bg-rose-500';
                else bColor = 'bg-slate-500';

                return (
                  <div key={grd} className="text-[13px] md:text-[14px] flex items-center gap-3">
                    <span className="w-20 font-bold text-slate-700 block text-right shrink-0">{grd}</span>
                    <div className="flex-1 bg-slate-50 h-8 rounded-xl border border-slate-100 overflow-hidden relative">
                      <div
                        className={`h-full ${bColor} rounded-r-lg shadow-inner transition-all duration-700`}
                        style={{ width: `${barWidth}%` }}
                      />
                      <span className="text-[12px] md:text-[13px] text-slate-800 font-extrabold font-mono absolute left-3 top-1/2 -translate-y-1/2 z-10 bg-white/75 px-2 py-0.5 rounded-md tabular-nums">
                        {count} 개소 ({percentDisplay}%)
                      </span>
                    </div>
                  </div>
                );
              });
            })()}
          </div>

          <div className="text-[12px] md:text-[13px] font-semibold text-slate-400 border-t border-slate-150 pt-3 flex justify-between">
            <span>등급 기준: 우수({DEFAULT_GRADE_POLICY.excellentMinimumRate}점 이상) | 보통({DEFAULT_GRADE_POLICY.normalMinimumRate}점 이상 ~ {DEFAULT_GRADE_POLICY.excellentMinimumRate}점 미만) | 미흡({DEFAULT_GRADE_POLICY.normalMinimumRate}점 미만)</span>
          </div>
        </div>

        {/* 대분류별 평균 득점률 바 */}
        <div className="lg:col-span-5 bg-white p-6 rounded-3xl border border-slate-200/80 shadow-sm flex flex-col justify-between min-h-[350px]">
          <div>
            <h4 className="text-[13px] md:text-[14px] font-bold text-indigo-700 uppercase tracking-wide block">대분류별 중요 평가 분야 득점률</h4>
            <span className="text-[13px] md:text-[14px] text-slate-500 mt-1.5 block leading-relaxed">카테고리 총합 가용한 최고점 대비 득점 백분율 추세</span>
          </div>

          {/* 원형 혹은 세로형 프로그레스 배치 */}
          <div className="space-y-6 my-auto">
            
            {/* 체계 */}
            <div className="space-y-2">
              <div className="flex justify-between items-center text-[13px] md:text-[14px]">
                <span className="font-extrabold text-slate-700">안전보건관리체계</span>
                {divisionAverages.systemPct !== null ? (
                  <span className="font-mono font-bold text-indigo-600 bg-indigo-50 px-2.5 py-0.5 rounded-md tabular-nums">{divisionAverages.systemPct}%</span>
                ) : (
                  <span className="font-bold text-slate-400 bg-slate-100 px-2.5 py-0.5 rounded-md">점검 제외</span>
                )}
              </div>
              <div className="w-full bg-slate-50 h-3 rounded-full border border-slate-150 overflow-hidden">
                <div className="h-full bg-indigo-600 rounded-full transition-all duration-500" style={{ width: `${divisionAverages.systemPct || 0}%` }} />
              </div>
            </div>

            {/* 물리 통제 */}
            <div className="space-y-2">
              <div className="flex justify-between items-center text-[13px] md:text-[14px]">
                <span className="font-extrabold text-slate-700">위험요인 파악 및 통제</span>
                {divisionAverages.hazardPct !== null ? (
                  <span className="font-mono font-bold text-emerald-600 bg-emerald-50 px-2.5 py-0.5 rounded-md tabular-nums">{divisionAverages.hazardPct}%</span>
                ) : (
                  <span className="font-bold text-slate-400 bg-slate-100 px-2.5 py-0.5 rounded-md">점검 제외</span>
                )}
              </div>
              <div className="w-full bg-slate-50 h-3 rounded-full border border-slate-150 overflow-hidden">
                <div className="h-full bg-emerald-600 rounded-full transition-all duration-500" style={{ width: `${divisionAverages.hazardPct || 0}%` }} />
              </div>
            </div>

            {/* 안전보건직책자평가 */}
            <div className="space-y-2">
              <div className="flex justify-between items-center text-[13px] md:text-[14px]">
                <span className="font-extrabold text-slate-700">안전보건직책자평가</span>
                {divisionAverages.otherPct !== null ? (
                  <span className="font-mono font-bold text-amber-600 bg-amber-50 px-2.5 py-0.5 rounded-md tabular-nums">{divisionAverages.otherPct}%</span>
                ) : (
                  <span className="font-bold text-slate-400 bg-slate-100 px-2.5 py-0.5 rounded-md">점검 제외</span>
                )}
              </div>
              <div className="w-full bg-slate-50 h-3 rounded-full border border-slate-150 overflow-hidden">
                <div className="h-full bg-amber-500 rounded-full transition-all duration-500" style={{ width: `${divisionAverages.otherPct || 0}%` }} />
              </div>
            </div>

          </div>

          <div className="text-[12px] md:text-[13px] font-semibold text-slate-500 border-t border-slate-150 pt-3">
            안전보건체계의 자율개선 흐름이 늦어질 시 위험요율 제어에 악영향을 초래합니다.
          </div>
        </div>

      </div>

      {/* 4. 미흡 지적 최다 TOP 5 문항 및 점수 하위 사업장 실정 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        
        {/* 미흡 최다 발생 탑 5 */}
        <div className="lg:col-span-6 bg-white p-6 rounded-3xl border border-slate-200/80 shadow-sm space-y-5">
          <div>
            <h4 className="text-xs font-black text-rose-500 uppercase tracking-widest block">긴급 개선요망 통제항목 TOP 5</h4>
            <span className="text-xs text-slate-500 mt-1 block">현장 점검 이력에서 가장 많은 보통/미흡 등급을 징수당한 핵심 결함 문항</span>
          </div>

          {topDefectiveItems.length === 0 ? (
            <p className="text-xs text-slate-400 py-12 text-center italic">등록 지적 사항이 도출되지 못했습니다.</p>
          ) : (
            <div className="divide-y divide-slate-100 flex flex-col gap-2">
              {topDefectiveItems.map((itm, idx) => (
                <div key={itm.id} className="py-3 first:pt-0 flex items-center justify-between text-xs gap-4">
                  <div className="flex-1 min-w-0">
                    <span className="text-[9px] text-indigo-700 font-extrabold bg-indigo-50 px-2 py-0.5 rounded-md uppercase tracking-wider">
                      {itm.division}
                    </span>
                    <h5 className="font-bold text-slate-800 leading-normal mt-1.5" title={itm.question}>
                      {idx + 1}. {itm.question}
                    </h5>
                  </div>
                  <div className="shrink-0 text-right bg-slate-50 p-2 rounded-xl border border-slate-100">
                    <span className="text-[8.5px] text-slate-400 uppercase tracking-widest block font-bold">지적 횟수</span>
                    <span className="text-xs font-black text-rose-600 font-mono">{itm.count}회 감지</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 점수 하위 공장 순위 */}
        <div className="lg:col-span-6 bg-white p-6 rounded-3xl border border-slate-200/80 shadow-sm space-y-5">
          <div>
            <h4 className="text-xs font-black text-orange-500 uppercase tracking-widest block">집중 관제 지휘 대상 하위 5개소</h4>
            <span className="text-xs text-slate-500 mt-1 block">종합 등급에 미달하여 정밀 기술 지원 및 안전 지도가 필요한 우선순위 사업장</span>
          </div>

          {bottomWorkplaces.length === 0 ? (
            <p className="text-xs text-slate-400 py-12 text-center italic">완료 내역이 없습니다.</p>
          ) : (
            <div className="divide-y divide-slate-100 flex flex-col gap-1.5">
              {bottomWorkplaces.map((wp, idx) => (
                <div key={wp.id} className="py-2.5 first:pt-0 flex items-center justify-between text-xs">
                  <div className="flex items-center gap-3">
                    <span className="w-6 h-6 bg-rose-50 text-rose-600 rounded-lg font-bold font-mono flex items-center justify-center shrink-0 border border-rose-100">
                      {idx + 1}
                    </span>
                    <div>
                      <strong className="text-slate-800 text-sm font-bold block">{wp.name}</strong>
                      <span className="text-[10px] text-slate-400 block mt-0.5">최저 평가일: <strong className="font-mono">{wp.date}</strong></span>
                    </div>
                  </div>
                  <div className="text-right">
                    <span className="text-sm font-black text-rose-600 font-mono block">{wp.score} 점</span>
                    <span className={`text-[9.5px] px-1.5 py-0.5 rounded-md font-bold mt-1 inline-block border ${
                      wp.grade === '우수' ? 'text-emerald-700 bg-emerald-50 border-emerald-300' :
                      wp.grade === '양호' ? 'text-teal-700 bg-teal-50 border-teal-300' :
                      wp.grade === '보통' ? 'text-amber-700 bg-amber-50 border-amber-300' :
                      wp.grade === '미흡' ? 'text-rose-700 bg-rose-50 border-rose-300' :
                      'text-slate-700 bg-slate-50 border-slate-300'
                    }`}>{wp.grade}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

      </div>

      {/* 5. 개선조치 실시간 모니터링 현황 (신규 추가 지표) */}
      {(() => {
        // 즉석 자가 세분화 분석 연산 (IIFE 패턴 및 docstring 보강)
        /**
         * 대시보드 출력 전용 개선조치 지표를 연산합니다.
         * 공통 Source of Truth인 getValidImprovementActions를 사용하여
         * 중복 제거, 유효성 검증, 상태 정규화('접수', '조치중', '검토중', '반려', '최종완료', '기한초과')를 일관 적용합니다.
         */
        const getImprovementStats = () => {
          logFunctionCall('Dashboard.getImprovementStats', { selectedQuarter });
          const allActions = getValidImprovementActions(actions);
          const filtered = selectedQuarter === '전체' 
            ? allActions 
            : allActions.filter(a => a.quarter === selectedQuarter);
          
          const total = filtered.length;
          const received = filtered.filter(a => a.status === '접수').length;
          const ongoing = filtered.filter(a => a.status === '조치중').length;
          const reviewing = filtered.filter(a => a.status === '검토중').length;
          const rejected = filtered.filter(a => a.status === '반려').length;
          const finalized = filtered.filter(a => isActionCompleted(a)).length;
          const overdue = filtered.filter(a => isActionOverdue(a)).length;

          // 완료 건수 집계
          const completedSum = finalized;
          const completionRate = total > 0 ? Math.round((completedSum / total) * 100 * 10) / 10 : 0;

          // 디버그 검증 로그 출력 (콘솔)
          if (process.env.NODE_ENV !== 'test') {
            const debugStats = analyzeImprovementActionsDebug(actions);
            console.log('[SAFETY_GUARDIANS_DEBUG] 실시간 트래커 vs 경영진 보고서 일치성 검증:');
            console.table([
              { '항목': '트래커 총 조치요구', '값': total },
              { '항목': '접수(미배정)', '값': received },
              { '항목': '조치중', '값': ongoing },
              { '항목': '검토중', '값': reviewing },
              { '항목': '반려/보완', '값': rejected },
              { '항목': '최종완료', '값': finalized },
              { '항목': '기한초과', '값': overdue },
              { '항목': '이행률(%)', '값': `${completionRate}%` },
              { '항목': '제외: 사업장 미매핑', '값': debugStats.invalidWorkplace },
              { '항목': '제외: 지적사항 없음/특이사항 없음', '값': debugStats.invalidFinding },
              { '항목': '제외: 중복 레코드', '값': debugStats.duplicateCount }
            ]);
          }

          // 최근 등록된 5개 건 추출
          const latestActions = [...filtered]
            .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
            .slice(0, 5);

          return {
            total,
            received,
            ongoing,
            reviewing,
            rejected,
            finalized,
            overdue,
            completionRate,
            latestActions
          };
        };

        const stats = getImprovementStats();

        return (
          <div className="bg-white p-6 rounded-3xl border border-slate-200/80 shadow-sm space-y-6">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <h4 className="text-sm font-black text-slate-900 flex items-center gap-2">
                  <Wrench className="w-5 h-5 text-indigo-600 animate-spin" style={{ animationDuration: '4s' }} />
                  현장 결함 개선조치 실시간 트래커
                </h4>
                <p className="text-xs text-slate-500 mt-1">
                  현장점검 대장에서 발견된 '미흡' 항목의 접수, 이행 및 검토 처리 현황 지표입니다. (실시간 자동 연동)
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-slate-500">개선 이행율:</span>
                <span className="text-base font-black text-indigo-600 font-mono">{stats.completionRate}%</span>
                <div className="w-24 bg-slate-100 h-2.5 rounded-full overflow-hidden border border-slate-200">
                  <div className="h-full bg-indigo-600 rounded-full" style={{ width: `${stats.completionRate}%` }} />
                </div>
              </div>
            </div>

            {/* 개선조치 전용 마이크로 KPI 블록 */}
            <div className="grid grid-cols-2 md:grid-cols-7 gap-3">
              <div className="bg-slate-50 p-3.5 rounded-2xl border border-slate-100 text-center">
                <span className="text-[10px] text-slate-400 font-bold block">총 조치요구</span>
                <strong className="text-lg font-black text-slate-800 font-mono block mt-1">{stats.total}건</strong>
              </div>
              <div className="bg-slate-50 p-3.5 rounded-2xl border border-slate-100 text-center">
                <span className="text-[10px] text-slate-400 font-bold block">접수 (미배정)</span>
                <strong className="text-lg font-black text-slate-500 font-mono block mt-1">{stats.received}건</strong>
              </div>
              <div className="bg-slate-50 p-3.5 rounded-2xl border border-slate-100 text-center">
                <span className="text-[10px] text-blue-500 font-extrabold block">조치중</span>
                <strong className="text-lg font-black text-blue-600 font-mono block mt-1">{stats.ongoing}건</strong>
              </div>
              <div className="bg-slate-50 p-3.5 rounded-2xl border border-slate-100 text-center">
                <span className="text-[10px] text-amber-500 font-extrabold block">검토중</span>
                <strong className="text-lg font-black text-amber-600 font-mono block mt-1">{stats.reviewing}건</strong>
              </div>
              <div className="bg-slate-50 p-3.5 rounded-2xl border border-slate-100 text-center">
                <span className="text-[10px] text-rose-500 font-extrabold block">반려 / 보완</span>
                <strong className="text-lg font-black text-rose-600 font-mono block mt-1">{stats.rejected}건</strong>
              </div>
              <div className="bg-slate-50 p-3.5 rounded-2xl border border-slate-100 text-center">
                <span className="text-[10px] text-emerald-600 font-extrabold block">최종완료</span>
                <strong className="text-lg font-black text-emerald-600 font-mono block mt-1">{stats.finalized}건</strong>
              </div>
              <div className="bg-slate-50 p-3.5 rounded-2xl border-rose-100 text-center bg-rose-50/50">
                <span className="text-[10px] text-rose-700 font-black block flex items-center justify-center gap-0.5">
                  <AlertTriangle className="w-3 h-3 text-rose-600 animate-pulse" />
                  기한초과
                </span>
                <strong className="text-lg font-black text-rose-800 font-mono block mt-1">{stats.overdue}건</strong>
              </div>
            </div>

            {/* 최근 개선조치 추진 리스트 */}
            <div className="space-y-3">
              <h5 className="text-xs font-black text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                <Clock className="w-4.5 h-4.5 text-slate-400" />
                최근 발생한 현장 지적 및 조치이행 동향
              </h5>

              {stats.latestActions.length === 0 ? (
                <p className="text-xs text-slate-400 py-6 text-center italic">개선조치 대상 결함 내역이 존재하지 않습니다.</p>
              ) : (
                <div className="bg-slate-50 rounded-2xl border border-slate-100 divide-y divide-slate-200/60 overflow-hidden">
                  {stats.latestActions.map((act) => {
                    const completed = isActionCompleted(act);
                    const overdue = isActionOverdue(act);
                    const statusLabel = formatActionStatusWithOverdue(act.status, overdue);

                    let badgeColor = 'bg-slate-100 text-slate-600';
                    if (completed) badgeColor = 'bg-emerald-100 text-emerald-700 font-bold';
                    else if (act.status === '검토중' && overdue) badgeColor = 'bg-amber-100 text-rose-700 border border-rose-300 font-extrabold';
                    else if (overdue || act.status === '기한초과') badgeColor = 'bg-rose-100 text-rose-700 font-extrabold';
                    else if (act.status === '조치중') badgeColor = 'bg-blue-100 text-blue-700';
                    else if (act.status === '검토중') badgeColor = 'bg-amber-100 text-amber-700';
                    else if (act.status === '반려') badgeColor = 'bg-rose-100 text-rose-700 font-bold';

                    return (
                      <div key={act.id} className="p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className={`px-2 py-0.5 rounded-md text-[9px] font-black uppercase ${badgeColor}`}>
                              {statusLabel}
                            </span>
                            <span className="font-extrabold text-slate-800 text-xs">{act.workplaceName}</span>
                            <span className="text-[10px] text-slate-400">({act.quarter})</span>
                          </div>
                          <p className="text-slate-600 font-medium truncate mt-1.5" title={act.question}>
                            <strong className="text-indigo-600">지적사항:</strong> {act.requirement}
                          </p>
                        </div>
                        <div className="shrink-0 text-left md:text-right text-[11px]">
                          <span className="text-slate-400 block">조치기한</span>
                          <span className="font-extrabold font-mono text-slate-700">{act.dueDate || '기한 미설정'}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        );
      })()}

    </div>
  );
}
