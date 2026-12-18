/**
 * @file executiveStats.ts
 * @description 경영진용 대시보드의 15개 이상 세부 요구사항을 충족하기 위한 통계 연산 및 위험도 산정 공통 비즈니스 모듈입니다.
 *             모든 연산 및 가공 단계에서 상세 로그를 남기며, 비정상 데이터 및 유실 필드에 대해 강력한 예외 복구(Fallback) 메커니즘을 제공합니다.
 */

import { InspectionRecord, ImprovementAction, AccidentRecord, ExecutiveRiskWeights, ExecutiveRiskScore } from '../types';
import { logFunctionCall, logEvent } from './logger';
import { getSavedAccidents } from './accidentService';
import { deduplicateAccidentsById, isCountableAccident } from './accidentUtils';
import { isActionCompleted, isActionOverdue, getLocalTodayYMD } from './correctiveActionUtils';

/**
 * 평가 문항 본문, 세부 항목, 또는 코멘트 등으로부터 업종별 주요 중장비/핵심설비 키워드를 추출합니다.
 * 
 * @param {string} text - 분석 대상 텍스트 본문
 * @returns {string | null} 추출된 설비 명칭, 매칭 실패 시 null
 */
export function extractEquipmentFromText(text: string): string | null {
  if (!text) return null;
  const lowerText = text.toLowerCase();
  
  // 레미콘·석산·골재 등 제조 사업장의 전형적인 주요 취약 설비군 매핑
  const equipmentKeywords = [
    { name: '믹서 (Mixer)', keywords: ['믹서', 'mixer', '배합기'] },
    { name: '벨트 컨베이어 (Conveyor)', keywords: ['컨베이어', 'conveyor', '벨트'] },
    { name: '시멘트 사일로 (Silo)', keywords: ['사일로', 'silo', '저장조'] },
    { name: '백필터/집진기 (Bag Filter)', keywords: ['집진기', '백필터', 'filter', '먼지'] },
    { name: '골재 호퍼/수조 (Hopper)', keywords: ['호퍼', 'hopper', '수조'] },
    { name: '쇄석기/크러셔 (Crusher)', keywords: ['쇄석기', '크러셔', 'crusher', '파쇄기'] },
    { name: '진동 스크린/선별기 (Screen)', keywords: ['스크린', 'screen', '선별기'] },
    { name: '지게차/로더 (Forklift/Loader)', keywords: ['지게차', '로더', 'loader', '페이로다'] },
    { name: '골재 계량기 (Scale)', keywords: ['계량기', '스케일', 'scale'] },
    { name: '스팀 드라이어/보일러 (Steam)', keywords: ['보일러', '스팀', '드라이어'] },
    { name: '버너/연소 장치 (Burner)', keywords: ['버너', 'burner', '연소'] }
  ];

  for (const eq of equipmentKeywords) {
    if (eq.keywords.some(kw => lowerText.includes(kw))) {
      return eq.name;
    }
  }
  return null;
}

/**
 * 1. 전체 점검 완료율(Inspection Completion Rate)을 산출합니다.
 * 
 * @param {InspectionRecord[]} inspections - 원본 점검 목록
 * @param {number} totalTargetSitesCount - 전체 등록 사업장 수 (기본값: 29)
 * @param {number} excludedSiteCount - 해당 분기 점검 제외 사업장 수 (기본값: 0)
 * @returns {number} 백분율 수치 (0 ~ 100)
 */
export function calculateInspectionCompletionRate(
  inspections: InspectionRecord[], 
  totalTargetSitesCount: number = 29,
  excludedSiteCount: number = 0
): number {
  logFunctionCall('executiveStats.calculateInspectionCompletionRate', { totalSites: totalTargetSitesCount, excludedSites: excludedSiteCount });
  
  const activeDenominator = Math.max(0, totalTargetSitesCount - excludedSiteCount);
  if (activeDenominator <= 0) return 0;
  
  // 완료 상태인 고유 사업장 수 카운트
  const completedSites = new Set(
    inspections
      .filter(ins => ins.status === '완료')
      .map(ins => ins.workplaceId || ins.workplaceName)
  );

  const rate = (completedSites.size / activeDenominator) * 100;
  return Math.min(100, Math.max(0, parseFloat(rate.toFixed(1))));
}

/**
 * 2. 미조치(Open) 개선 건수를 계산합니다.
 * 미조치 상태: '접수', '조치중', '검토중', '반려', '재조치 요청', '기한초과'
 * 
 * @param {ImprovementAction[]} actions - 개선조치 목록
 * @returns {number} 미조치 건수
 */
export function calculateOpenActionCount(actions: ImprovementAction[]): number {
  logFunctionCall('executiveStats.calculateOpenActionCount');

  return actions.filter(a => {
    if (!a || a.isDeleted) return false;
    const rawStatus = String(a.status || '').trim();
    if (rawStatus === 'deleted' || rawStatus === '취소' || rawStatus === '취소 승인') return false;
    return !isActionCompleted(a);
  }).length;
}

/**
 * 3. 기한초과(Overdue) 및 지연 구간별 건수를 상세 계산합니다.
 *    SSOT isActionOverdue를 사용하여 완료 상태('최종완료', '조치완료', 레거시 완료)는 절대 기한초과로 집계하지 않습니다.
 *
 * @param {ImprovementAction[]} actions - 개선조치 목록
 * @returns {{ totalOverdue: number, delayWithin7Days: number, delay8To30Days: number, delay31PlusDays: number }} 지연 구간별 건수
 */
export function calculateOverdueActionCount(actions: ImprovementAction[]): {
  totalOverdue: number;
  delayWithin7Days: number;
  delay8To30Days: number;
  delay31PlusDays: number;
} {
  logFunctionCall('executiveStats.calculateOverdueActionCount');

  const todayStr = getLocalTodayYMD();
  let totalOverdue = 0;
  let delayWithin7Days = 0;
  let delay8To30Days = 0;
  let delay31PlusDays = 0;

  actions.forEach(a => {
    if (!a || a.isDeleted) return;
    if (!isActionOverdue(a, todayStr)) return;

    totalOverdue++;

    if (a.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(String(a.dueDate).trim().slice(0, 10))) {
      const trimmedDue = String(a.dueDate).trim().slice(0, 10);
      const diffTime = Math.abs(
        new Date(`${todayStr}T00:00:00`).getTime() - new Date(`${trimmedDue}T00:00:00`).getTime()
      );
      const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

      if (diffDays <= 7) {
        delayWithin7Days++;
      } else if (diffDays <= 30) {
        delay8To30Days++;
      } else {
        delay31PlusDays++;
      }
    } else {
      delayWithin7Days++;
    }
  });

  return { totalOverdue, delayWithin7Days, delay8To30Days, delay31PlusDays };
}

/**
 * 4. 고위험 지적사항(High-Risk Deficiencies) 및 미조치 고위험 건수를 집계합니다.
 * 
 * @param {InspectionRecord[]} inspections - 점검 기록 목록
 * @param {ImprovementAction[]} actions - 개선조치 목록
 * @returns {{ totalHighRisk: number, openHighRisk: number }} 고위험 지적사항 정보
 */
export function calculateHighRiskDeficiencyCount(
  inspections: InspectionRecord[],
  actions: ImprovementAction[]
): { totalHighRisk: number; openHighRisk: number } {
  logFunctionCall('executiveStats.calculateHighRiskDeficiencyCount');
  
  let totalHighRisk = 0;
  let openHighRisk = 0;

  // 고위험 판단 헬퍼
  const isHighRisk = (itemId: string, category: string, question: string): boolean => {
    // 1. 대분류가 중요 위험군이거나
    if (category === '위험요인 파악 및 통제') return true;
    
    // 2. 중요 중대유형 키워드 포괄 여부 체크
    const coreRiskKeywords = ['추락', '끼임', '감전', '질식', '붕괴', '화재', '폭발', '사망', '중대'];
    const matchedKeyword = coreRiskKeywords.some(kw => question.includes(kw));
    if (matchedKeyword) return true;

    return false;
  };

  // 1. 점검 기록의 미흡 항목 중 고위험 항목 누계
  inspections.forEach(ins => {
    if (!ins.items) return;
    ins.items.forEach(item => {
      if (item.selectedAnswer === '미흡') {
        if (isHighRisk(item.id, item.division, item.question)) {
          totalHighRisk++;
        }
      }
    });
  });

  // 2. 현재 조치진행 중인 액션아이템 중 고위험 및 미조치(Open) 체크
  actions.forEach(a => {
    if (!a || a.isDeleted || (a.status as any) === 'deleted') return;
    if (isHighRisk(a.itemId, a.division, a.question)) {
      if (!isActionCompleted(a)) {
        openHighRisk++;
      }
    }
  });

  return { totalHighRisk, openHighRisk };
}

/**
 * 5. 개선조치 완료율(Action Completion Rate)을 산출합니다.
 * 계산 공식: 완료건수 / (전체 조치의무 건수 - 취소건수) * 100
 * 
 * @param {ImprovementAction[]} actions - 개선조치 목록
 * @returns {number} 백분율 수치 (0 ~ 100)
 */
export function calculateActionCompletionRate(actions: ImprovementAction[]): number {
  logFunctionCall('executiveStats.calculateActionCompletionRate');
  
  const validActions = actions.filter(a => !a.isDeleted && a.status !== 'deleted' as any);
  if (validActions.length === 0) return 100; // 할당 의무가 전혀 없으면 안전하게 100%

  // 취소 승인은 분모 제외
  const targetActions = validActions.filter(a => (a.status as any) !== '취소' && a.status !== '취소 승인' as any);
  if (targetActions.length === 0) return 100;

  const completed = targetActions.filter(a => isActionCompleted(a)).length;
  const rate = (completed / targetActions.length) * 100;
  return parseFloat(rate.toFixed(1));
}

/**
 * 6. 평균 조치 소요일수(Average Action Duration in Days)를 산정합니다.
 * 계산식: (최종완료일 - 점검요청일)의 일수 차이 평균
 * 
 * @param {ImprovementAction[]} actions - 개선조치 목록
 * @returns {number} 평균 소요일수
 */
export function calculateAverageActionDays(actions: ImprovementAction[]): number {
  logFunctionCall('executiveStats.calculateAverageActionDays');
  
  const completedActions = actions.filter(a => 
    !a.isDeleted && 
    isActionCompleted(a) &&
    a.inspectionDate && 
    (a.finalCompletedDate || a.actionCompletedDate)
  );

  if (completedActions.length === 0) return 0;

  let totalDays = 0;
  completedActions.forEach(a => {
    const start = new Date(a.inspectionDate);
    const end = new Date(a.finalCompletedDate || a.actionCompletedDate || '');
    const diffTime = end.getTime() - start.getTime();
    const diffDays = Math.max(0, Math.ceil(diffTime / (1000 * 60 * 60 * 24)));
    totalDays += diffDays;
  });

  const avg = totalDays / completedActions.length;
  return parseFloat(avg.toFixed(1));
}

/**
 * 7. 반복 미흡 지적률(Repeat Deficiency Rate)을 정교하게 추적 분석합니다.
 * 판정 공식: 동일 사업장 && 동일 문항 코드 && 이전 회차 점검 '미흡' && 이번 회차 점검 '미흡'
 * 
 * @param {InspectionRecord[]} inspections - 점검 이력 목록
 * @returns {{ repeatRate: number, totalRepeatDeficiencies: number, repeatDeficienciesList: any[] }} 반복 지적 분석 요약
 */
export function calculateRepeatDeficiencyRate(inspections: InspectionRecord[]): {
  repeatRate: number;
  totalRepeatDeficiencies: number;
  repeatDeficienciesList: any[];
} {
  logFunctionCall('executiveStats.calculateRepeatDeficiencyRate');
  
  // 1. 사업장별 점검기록 그룹화 및 시간순 정렬
  const siteInspectionsMap = new Map<string, InspectionRecord[]>();
  inspections.forEach(ins => {
    if (ins.status !== '완료') return;
    const list = siteInspectionsMap.get(ins.workplaceId) || [];
    list.push(ins);
    siteInspectionsMap.set(ins.workplaceId, list);
  });

  let totalDeficienciesCount = 0;
  let repeatDeficienciesCount = 0;
  const repeatList: any[] = [];

  siteInspectionsMap.forEach((list, siteId) => {
    // 날짜 오름차순(과거 -> 최신) 정렬
    const sorted = [...list].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    
    for (let i = 0; i < sorted.length; i++) {
      const currentIns = sorted[i];
      if (!currentIns.items) continue;

      // 이번 회차의 미흡 문항들
      const currentPoorItems = currentIns.items.filter(item => item.selectedAnswer === '미흡');
      totalDeficienciesCount += currentPoorItems.length;

      if (i > 0) {
        const prevIns = sorted[i - 1];
        if (!prevIns.items) continue;

        currentPoorItems.forEach(curItem => {
          const prevItem = prevIns.items.find(pi => pi.id === curItem.id);
          
          if (prevItem && prevItem.selectedAnswer === '미흡') {
            repeatDeficienciesCount++;
            
            // 반복 횟수 계산 (이전에도 연속 미흡이었는지 누적 추적)
            let continuousCount = 2;
            let lookback = i - 2;
            while (lookback >= 0) {
              const historicalIns = sorted[lookback];
              const histItem = historicalIns.items?.find(hi => hi.id === curItem.id);
              if (histItem && histItem.selectedAnswer === '미흡') {
                continuousCount++;
                lookback--;
              } else {
                break;
              }
            }

            repeatList.push({
              id: `${currentIns.id}_${curItem.id}_repeat`,
              siteId: currentIns.workplaceId,
              siteName: currentIns.workplaceName,
              itemId: curItem.id,
              question: curItem.question,
              division: curItem.division,
              subDivision: curItem.subDivision,
              currentDate: currentIns.date,
              currentQuarter: currentIns.quarter,
              prevDate: prevIns.date,
              prevQuarter: prevIns.quarter,
              continuousCount,
              equipmentName: extractEquipmentFromText(curItem.question) || extractEquipmentFromText(curItem.comment) || '일반 공정시설'
            });
          }
        });
      }
    }
  });

  const rate = totalDeficienciesCount > 0 ? (repeatDeficienciesCount / totalDeficienciesCount) * 100 : 0;
  return {
    repeatRate: parseFloat(rate.toFixed(1)),
    totalRepeatDeficiencies: repeatDeficienciesCount,
    repeatDeficienciesList: repeatList
  };
}

/**
 * 8. 전 분기 대비 종합 점검점수 증감치(Quarterly score variance)를 산출합니다.
 * 
 * @param {InspectionRecord[]} inspections - 점검 목록
 * @param {string} currentQuarter - 기준 분기 (예: "2026년 2분기")
 * @returns {any[]} 사업장별 전분기 대비 점수 증감 데이터 목록
 */
export function calculateQuarterScoreChange(inspections: InspectionRecord[], currentQuarter: string): any[] {
  logFunctionCall('executiveStats.calculateQuarterScoreChange', { currentQuarter });

  // 분기 한글 포맷에서 연도/분기 성분 파싱 (예: "2026년 2분기")
  const parseQuarter = (qStr: string): { year: number; q: number } | null => {
    const m = qStr.match(/^(\d{4})년\s*(\d)분기$/);
    if (m) {
      return { year: parseInt(m[1]), q: parseInt(m[2]) };
    }
    return null;
  };

  const getPreviousQuarterString = (qStr: string): string => {
    const pq = parseQuarter(qStr);
    if (!pq) return '';
    let py = pq.year;
    let pqtr = pq.q - 1;
    if (pqtr < 1) {
      pqtr = 4;
      py -= 1;
    }
    return `${py}년 ${pqtr}분기`;
  };

  const prevQuarter = getPreviousQuarterString(currentQuarter);
  
  // 사업장별 당기 점수 및 전기 점수 추출
  const siteCurrentScores = new Map<string, { score: number; name: string }>();
  const sitePrevScores = new Map<string, number>();

  inspections.forEach(ins => {
    if (ins.status !== '완료') return;
    if (ins.quarter === currentQuarter) {
      siteCurrentScores.set(ins.workplaceId, { score: ins.finalScore, name: ins.workplaceName });
    } else if (ins.quarter === prevQuarter) {
      sitePrevScores.set(ins.workplaceId, ins.finalScore);
    }
  });

  const comparisonList: any[] = [];

  siteCurrentScores.forEach((curr, siteId) => {
    const prevScore = sitePrevScores.get(siteId);
    if (prevScore !== undefined) {
      const variance = curr.score - prevScore;
      let status: '개선' | '유지' | '악화' = '유지';
      if (variance >= 5) {
        status = '개선';
      } else if (variance <= -5) {
        status = '악화';
      }

      comparisonList.push({
        siteId,
        siteName: curr.name,
        currentScore: curr.score,
        prevScore,
        variance,
        status
      });
    } else {
      comparisonList.push({
        siteId,
        siteName: curr.name,
        currentScore: curr.score,
        prevScore: null,
        variance: 0,
        status: '유지' // 전기 데이터가 유실되어 비교 불능인 경우 안전 유지
      });
    }
  });

  return comparisonList;
}

/**
 * 9. 재해사고와 안전 점검 결과 간의 의미적 다차원 상관관계 연동 통계를 제공합니다.
 * 계산 기준: 사고 발생 사업장의 '점검 평균 점수' vs 사고 미발생 사업장의 '점검 평균 점수' 대조 및
 *          사고 유형과 점검 미흡 중분류/대분류 간의 빈도 교차 분석을 포함합니다.
 * 
 * @param {InspectionRecord[]} inspections - 점검 목록
 * @param {ImprovementAction[]} actions - 개선조치 목록
 * @returns {any} 상관관계 연동 가공 정보 객체
 */
export function calculateAccidentInspectionRelation(inspections: InspectionRecord[], actions: ImprovementAction[]): any {
  logFunctionCall('executiveStats.calculateAccidentInspectionRelation');

  const rawAccidents = getSavedAccidents();
  const accidents = deduplicateAccidentsById(rawAccidents).filter(isCountableAccident);
  const accidentSiteIds = new Set(accidents.map(a => a.siteId));

  let accidentSitesTotalScore = 0;
  let accidentSitesCount = 0;

  let safeSitesTotalScore = 0;
  let safeSitesCount = 0;

  const completedIns = inspections.filter(ins => ins.status === '완료');
  const checkedSites = new Set<string>();

  completedIns.forEach(ins => {
    if (checkedSites.has(ins.workplaceId)) return;
    checkedSites.add(ins.workplaceId);

    if (accidentSiteIds.has(ins.workplaceId)) {
      accidentSitesTotalScore += ins.finalScore;
      accidentSitesCount++;
    } else {
      safeSitesTotalScore += ins.finalScore;
      safeSitesCount++;
    }
  });

  const avgAccidentSiteScore = accidentSitesCount > 0 ? parseFloat((accidentSitesTotalScore / accidentSitesCount).toFixed(1)) : null;
  const avgSafeSiteScore = safeSitesCount > 0 ? parseFloat((safeSitesTotalScore / safeSitesCount).toFixed(1)) : null;

  // 사고 발생 빈도와 미흡 항목이 많이 발생한 위험요인 파악 대조 분석
  const hazardTypeFrequencies: Record<string, number> = {};
  accidents.forEach(a => {
    const hType = a.accidentType || '기타 유형';
    hazardTypeFrequencies[hType] = (hazardTypeFrequencies[hType] || 0) + 1;
  });

  const deficiencyFrequencies: Record<string, number> = {};
  actions.forEach(a => {
    if (a.isDeleted) return;
    const div = a.division || '일반 안전';
    deficiencyFrequencies[div] = (deficiencyFrequencies[div] || 0) + 1;
  });

  return {
    avgAccidentSiteScore,
    avgSafeSiteScore,
    accidentSiteCount: accidentSitesCount,
    safeSiteCount: safeSitesCount,
    hazardTypeFrequencies,
    deficiencyFrequencies,
    correlationSummary: avgAccidentSiteScore && avgSafeSiteScore
      ? `사고 발생 공장의 평균 점검점수는 ${avgAccidentSiteScore}점으로 무사고 공장의 평균 점수(${avgSafeSiteScore}점) 대비 ${Math.max(0, parseFloat((avgSafeSiteScore - avgAccidentSiteScore).toFixed(1)))}점 ${avgAccidentSiteScore < avgSafeSiteScore ? '낮게' : '높게'} 관측됩니다.`
      : '사고 및 점검 비교 데이터가 불충분합니다.'
  };
}

/**
 * 10. 사업장별 종합 100점 만점 위험지수(Executive Risk Score)를 산정합니다.
 * 계산 공식 및 가중치:
 *  - 고위험 미조치 건수 (25%) : openHighRisk가 0건(0점) ~ 5건이상(100점) 선형 배정
 *  - 기한초과 건수 (20%) : totalOverdue가 0건(0점) ~ 5건이상(100점) 선형 배정
 *  - 반복미흡 지적률 (15%) : repeatRate 그대로 (0 ~ 100%)
 *  - 점검 점수 위험도 (15%) : (100 - (finalScore / maxScore * 100))
 *  - 조치 완료율 위험도 (10%) : (100 - actionCompletionRate)
 *  - 사고 발생 강도 위험도 (10%) : 무사고(0점), 경미/휴업(40점), 중대(100점)
 *  - 평균 조치 기간 위험도 (5%) : 평균 0일(0점) ~ 15일이상(100점) 선형 배정
 * 
 * @param {InspectionRecord} inspection - 특정 사업장 단일 점검 스냅샷
 * @param {ImprovementAction[]} actions - 특정 사업장의 개선조치 목록
 * @param {AccidentRecord[]} accidents - 특정 사업장의 사고 이력 목록
 * @param {ExecutiveRiskWeights} weights - 가중치 정보 (총합 1.0)
 * @returns {ExecutiveRiskScore} 산출 완료된 종합 위험지수 정보
 */
export function calculateExecutiveRiskScore(
  inspection: InspectionRecord,
  actions: ImprovementAction[],
  accidents: AccidentRecord[],
  weights: ExecutiveRiskWeights = {
    highRiskOpenWeight: 0.25,
    overdueWeight: 0.20,
    repeatDeficiencyWeight: 0.15,
    inspectionScoreWeight: 0.15,
    completionRateWeight: 0.10,
    accidentWeight: 0.10,
    actionDurationWeight: 0.05
  }
): ExecutiveRiskScore {
  // 1. 고위험 미조치 점수 산정 (0 ~ 100)
  const highRiskInfo = calculateHighRiskDeficiencyCount([inspection], actions);
  const highRiskOpenScore = Math.min(100, (highRiskInfo.openHighRisk / 5) * 100);

  // 2. 기한초과 건수 점수 산정 (0 ~ 100)
  const overdueInfo = calculateOverdueActionCount(actions);
  const overdueScore = Math.min(100, (overdueInfo.totalOverdue / 5) * 100);

  // 3. 반복미흡률 점수 산정 (0 ~ 100)
  const repeatInfo = calculateRepeatDeficiencyRate([inspection]);
  const repeatDeficiencyScore = repeatInfo.repeatRate;

  // 4. 점검 점수 역산 위험도 산정 (0 ~ 100)
  const insAny = inspection as any;
  const maxPossibleScore = insAny.applicableMaxScore || insAny.maxPossibleScore || 400;
  const earned = insAny.earnedScore !== undefined && insAny.earnedScore !== null ? insAny.earnedScore : inspection.finalScore;
  const scorePercent = insAny.normalizedScore !== undefined && insAny.normalizedScore !== null
    ? insAny.normalizedScore
    : (maxPossibleScore > 0 ? (earned / maxPossibleScore) * 100 : 0);
  const inspectionScoreRisk = Math.max(0, 100 - Math.min(100, scorePercent));

  // 5. 조치 완료율 역산 위험도 산정 (0 ~ 100)
  const completionRate = calculateActionCompletionRate(actions);
  const completionRateRisk = Math.max(0, 100 - completionRate);

  // 6. 사고 발생 강도 점수 산정 (0 ~ 100)
  let accidentScore = 0;
  const currentQuarterAccidents = accidents.filter(a => a.relatedInspectionId === inspection.id);
  
  if (currentQuarterAccidents.length > 0) {
    const hasSeriousOrFatal = currentQuarterAccidents.some(a => a.severity === 'fatal' || a.severity === 'serious');
    const hasLostTime = currentQuarterAccidents.some(a => a.severity === 'lostTime');
    
    if (hasSeriousOrFatal) {
      accidentScore = 100;
    } else if (hasLostTime) {
      accidentScore = 50;
    } else {
      accidentScore = 20; // 단순 경미 사고
    }
  }

  // 7. 평균 조치 소요일수 위험도 산정 (0 ~ 100, 15일 이상 지연시 만점)
  const avgDurationDays = calculateAverageActionDays(actions);
  const actionDurationScore = Math.min(100, (avgDurationDays / 15) * 100);

  // 종합 가중 합산산출
  const totalRiskScore = 
    highRiskOpenScore * weights.highRiskOpenWeight +
    overdueScore * weights.overdueWeight +
    repeatDeficiencyScore * weights.repeatDeficiencyWeight +
    inspectionScoreRisk * weights.inspectionScoreWeight +
    completionRateRisk * weights.completionRateWeight +
    accidentScore * weights.accidentWeight +
    actionDurationScore * weights.actionDurationWeight;

  const roundedTotal = parseFloat(totalRiskScore.toFixed(1));

  // 종합 위험 등급 판정
  let riskLevel: "low" | "medium" | "high" | "critical" = "low";
  if (roundedTotal >= 70) {
    riskLevel = "critical";
  } else if (roundedTotal >= 50) {
    riskLevel = "high";
  } else if (roundedTotal >= 30) {
    riskLevel = "medium";
  }

  return {
    siteId: inspection.workplaceId,
    siteName: inspection.workplaceName,
    highRiskOpenScore: parseFloat(highRiskOpenScore.toFixed(1)),
    overdueScore: parseFloat(overdueScore.toFixed(1)),
    repeatDeficiencyScore: parseFloat(repeatDeficiencyScore.toFixed(1)),
    inspectionScoreRisk: parseFloat(inspectionScoreRisk.toFixed(1)),
    completionRateRisk: parseFloat(completionRateRisk.toFixed(1)),
    accidentScore,
    actionDurationScore: parseFloat(actionDurationScore.toFixed(1)),
    totalRiskScore: roundedTotal,
    riskLevel
  };
}
