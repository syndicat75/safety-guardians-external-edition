/**
 * @file workplaceScoreUtils.ts
 * @description 사업장별 종합 안전점검 점수 집계, 정렬, 전분기 대비 증감 분석 및 등급별 색상 매핑 유틸리티입니다.
 *              모든 함수에 JSDoc docstring을 작성하고 상세 실행 로그를 남깁니다.
 */

import { InspectionRecord } from '../types';
import { WORKPLACES } from '../data/workplaces';
import { logFunctionCall } from './logger';

export type WorkplaceScoreGrade = '우수' | '보통' | '미흡';

export interface WorkplaceScoreItem {
  /** 사업장 고유 ID */
  workplaceId: string;
  /** 사업장 명칭 */
  workplaceName: string;
  /** 권역 (예: 경인권역, 충청권역 등) */
  region?: string;
  /** 업종 (예: 레미콘, 아스콘, 골재 등) */
  industry?: string;
  /** 현재/해당 분기 점검 점수 (0 ~ 100) */
  currentScore: number;
  /** 전분기 점검 점수 (존재하지 않으면 null) */
  prevScore: number | null;
  /** 전분기 대비 점수 증감치 (currentScore - prevScore) */
  variance: number | null;
  /** 증감 방향 ('UP' | 'DOWN' | 'EQUAL' | 'NONE') */
  trend: 'UP' | 'DOWN' | 'EQUAL' | 'NONE';
  /** 안전 등급 ('우수' | '보통' | '미흡') */
  grade: WorkplaceScoreGrade;
  /** 세부 알파벳 등급 ('S' | 'A' | 'B' | 'C' | 'D') */
  letterGrade: 'S' | 'A' | 'B' | 'C' | 'D';
  /** 등급별 메인 테마 색상 Hex 코드 */
  colorHex: string;
  /** 등급별 배경색 Tailwind 클래스 */
  bgClass: string;
  /** 등급별 텍스트 Tailwind 클래스 */
  textClass: string;
  /** 등급별 배지 Tailwind 클래스 */
  badgeClass: string;
  /** 점검 일자 (YYYY-MM-DD) */
  inspectionDate?: string;
  /** 점검 분기 (예: "2026년 2분기") */
  quarter?: string;
  /** 점검 진행 상태 */
  status?: string;
  /** 점검 원본 레코드 ID */
  inspectionId?: string;
}

export interface WorkplaceScoreSummaryStats {
  /** 평가 완료 사업장 총수 */
  totalCount: number;
  /** 전체 평균 점수 */
  averageScore: number;
  /** 최고 점수 및 사업장 */
  highest: { score: number; workplaceName: string };
  /** 최저 점수 및 사업장 */
  lowest: { score: number; workplaceName: string };
  /** 우수 등급 사업장 수 */
  excellentCount: number;
  /** 보통 등급 사업장 수 */
  moderateCount: number;
  /** 미흡 등급 사업장 수 */
  poorCount: number;
  /** 전분기 대비 점수 상승 사업장 수 */
  improvedCount: number;
  /** 전분기 대비 점수 하락 사업장 수 */
  declinedCount: number;
  /** 전분기 대비 점수 유지 사업장 수 */
  maintainedCount: number;
}

/**
 * 점수(0~100)를 기준으로 등급 정보 및 테마 색상을 반환합니다.
 * 
 * - 우수 (85점 이상): 파랑/초록 계열 (#2563EB / #10B981)
 * - 보통 (70점 이상 85점 미만): 주황 계열 (#F59E0B)
 * - 미흡 (70점 미만): 빨강 계열 (#EF4444)
 * 
 * @param {number} score - 점검 종합 점수
 * @returns {object} 등급 및 색상 메타데이터
 */
export function resolveScoreGradeMeta(score: number): {
  grade: WorkplaceScoreGrade;
  letterGrade: 'S' | 'A' | 'B' | 'C' | 'D';
  colorHex: string;
  bgClass: string;
  textClass: string;
  badgeClass: string;
} {
  logFunctionCall('workplaceScoreUtils.resolveScoreGradeMeta', { score });

  if (score >= 90) {
    return {
      grade: '우수',
      letterGrade: 'S',
      colorHex: '#2563eb', // Indigo/Blue
      bgClass: 'bg-blue-600',
      textClass: 'text-blue-700',
      badgeClass: 'bg-blue-50 text-blue-700 border-blue-200'
    };
  } else if (score >= 85) {
    return {
      grade: '우수',
      letterGrade: 'A',
      colorHex: '#10b981', // Emerald/Green
      bgClass: 'bg-emerald-500',
      textClass: 'text-emerald-700',
      badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200'
    };
  } else if (score >= 70) {
    return {
      grade: '보통',
      letterGrade: 'B',
      colorHex: '#f59e0b', // Amber/Orange
      bgClass: 'bg-amber-500',
      textClass: 'text-amber-700',
      badgeClass: 'bg-amber-50 text-amber-700 border-amber-200'
    };
  } else if (score >= 60) {
    return {
      grade: '미흡',
      letterGrade: 'C',
      colorHex: '#ea580c', // Orange-Red
      bgClass: 'bg-orange-600',
      textClass: 'text-orange-700',
      badgeClass: 'bg-orange-50 text-orange-700 border-orange-200'
    };
  } else {
    return {
      grade: '미흡',
      letterGrade: 'D',
      colorHex: '#ef4444', // Red
      bgClass: 'bg-rose-600',
      textClass: 'text-rose-700',
      badgeClass: 'bg-rose-50 text-rose-700 border-rose-200'
    };
  }
}

/**
 * 분기 문자열에서 이전 분기 문자열을 산출합니다. (예: "2026년 2분기" -> "2026년 1분기", "2026년 1분기" -> "2025년 4분기")
 * 
 * @param {string} quarterStr - 기준 분기 문자열
 * @returns {string} 이전 분기 문자열
 */
export function getPreviousQuarterString(quarterStr: string): string {
  logFunctionCall('workplaceScoreUtils.getPreviousQuarterString', { quarterStr });
  if (!quarterStr) return '';
  const match = quarterStr.match(/^(\d{4})년\s*(\d)분기$/);
  if (!match) return '';
  let year = parseInt(match[1], 10);
  let q = parseInt(match[2], 10) - 1;
  if (q < 1) {
    q = 4;
    year -= 1;
  }
  return `${year}년 ${q}분기`;
}

/**
 * 점검 목록으로부터 지정된 분기(또는 최신 점검) 기준의 사업장별 점수를 집계하고, 점수가 높은 순으로 내림차순 정렬합니다.
 * 전분기 데이터가 있을 경우 전분기 점수 및 증감치(variance)도 함께 계산합니다.
 * 
 * @param {InspectionRecord[]} inspections - 전체 점검 기록 배열
 * @param {string} targetQuarter - 대상 분기 (선택사항, 미지정 시 전체 중 각 사업장의 최신 완료 점검 기준)
 * @returns {WorkplaceScoreItem[]} 점수 높은 순(내림차순, 최고 점수가 인덱스 0)으로 정렬된 사업장 점수 목록
 */
export function extractWorkplaceScores(
  inspections: InspectionRecord[],
  targetQuarter?: string
): WorkplaceScoreItem[] {
  logFunctionCall('workplaceScoreUtils.extractWorkplaceScores', {
    totalInspections: inspections.length,
    targetQuarter
  });

  if (!inspections || inspections.length === 0) {
    return [];
  }

  const prevQuarter = targetQuarter ? getPreviousQuarterString(targetQuarter) : '';

  // 1. 사업장별 점검 맵 구성
  // 사업장 ID -> 당해 점검 레코드
  const currentMap = new Map<string, InspectionRecord>();
  // 사업장 ID -> 전분기 점검 레코드
  const prevMap = new Map<string, InspectionRecord>();

  // 완료 상태의 점검만 추출
  const completed = inspections.filter(ins => ins.status === '완료');

  if (targetQuarter) {
    completed.forEach(ins => {
      if (ins.quarter === targetQuarter) {
        // 동일 사업장 여러 개일 경우 최신 날짜 우선
        const existing = currentMap.get(ins.workplaceId);
        if (!existing || new Date(ins.date).getTime() > new Date(existing.date).getTime()) {
          currentMap.set(ins.workplaceId, ins);
        }
      } else if (prevQuarter && ins.quarter === prevQuarter) {
        const existingPrev = prevMap.get(ins.workplaceId);
        if (!existingPrev || new Date(ins.date).getTime() > new Date(existingPrev.date).getTime()) {
          prevMap.set(ins.workplaceId, ins);
        }
      }
    });
  } else {
    // 분기가 미지정된 경우: 각 사업장별로 가장 최신 완료 점검을 현재로, 그 직전 점검을 전분기로 간주
    const siteGroup = new Map<string, InspectionRecord[]>();
    completed.forEach(ins => {
      const list = siteGroup.get(ins.workplaceId) || [];
      list.push(ins);
      siteGroup.set(ins.workplaceId, list);
    });

    siteGroup.forEach((list, siteId) => {
      const sorted = [...list].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
      if (sorted.length > 0) {
        currentMap.set(siteId, sorted[0]);
      }
      if (sorted.length > 1) {
        prevMap.set(siteId, sorted[1]);
      }
    });
  }

  // 2. 사업장별 WorkplaceScoreItem 객체 구성
  const result: WorkplaceScoreItem[] = [];

  currentMap.forEach((ins, workplaceId) => {
    const rawScore = typeof ins.finalScore === 'number' ? ins.finalScore : 0;
    const currentScore = parseFloat(rawScore.toFixed(1));
    const prevIns = prevMap.get(workplaceId);
    const prevRawScore = prevIns && typeof prevIns.finalScore === 'number' ? prevIns.finalScore : null;
    const prevScore = prevRawScore !== null ? parseFloat(prevRawScore.toFixed(1)) : null;

    let variance: number | null = null;
    let trend: 'UP' | 'DOWN' | 'EQUAL' | 'NONE' = 'NONE';

    if (prevScore !== null) {
      variance = parseFloat((currentScore - prevScore).toFixed(1));
      if (variance > 0.05) trend = 'UP';
      else if (variance < -0.05) trend = 'DOWN';
      else trend = 'EQUAL';
    }

    const meta = resolveScoreGradeMeta(currentScore);
    const matchedWp = WORKPLACES.find(w => w.id === workplaceId || w.name === ins.workplaceName);

    result.push({
      workplaceId,
      workplaceName: ins.workplaceName || matchedWp?.name || '미지정 사업장',
      region: matchedWp?.region,
      industry: matchedWp?.industry,
      currentScore,
      prevScore,
      variance,
      trend,
      grade: meta.grade,
      letterGrade: meta.letterGrade,
      colorHex: meta.colorHex,
      bgClass: meta.bgClass,
      textClass: meta.textClass,
      badgeClass: meta.badgeClass,
      inspectionDate: ins.date,
      quarter: ins.quarter,
      status: ins.status,
      inspectionId: ins.id
    });
  });

  // 3. 점수 높은 순(내림차순) 정렬: 가장 점수가 높은 사업장이 가장 왼쪽(인덱스 0)에 위치
  result.sort((a, b) => {
    if (b.currentScore !== a.currentScore) {
      return b.currentScore - a.currentScore;
    }
    return a.workplaceName.localeCompare(b.workplaceName, 'ko');
  });

  return result;
}

/**
 * 사업장 점수 목록으로부터 핵심 종합 통계를 연산합니다.
 * 
 * @param {WorkplaceScoreItem[]} items - 사업장 점수 목록
 * @returns {WorkplaceScoreSummaryStats} 종합 통계치
 */
export function calculateWorkplaceScoreStats(items: WorkplaceScoreItem[]): WorkplaceScoreSummaryStats {
  logFunctionCall('workplaceScoreUtils.calculateWorkplaceScoreStats', { count: items.length });

  if (items.length === 0) {
    return {
      totalCount: 0,
      averageScore: 0,
      highest: { score: 0, workplaceName: '-' },
      lowest: { score: 0, workplaceName: '-' },
      excellentCount: 0,
      moderateCount: 0,
      poorCount: 0,
      improvedCount: 0,
      declinedCount: 0,
      maintainedCount: 0
    };
  }

  let totalScore = 0;
  let excellentCount = 0;
  let moderateCount = 0;
  let poorCount = 0;
  let improvedCount = 0;
  let declinedCount = 0;
  let maintainedCount = 0;

  items.forEach(item => {
    totalScore += item.currentScore;
    if (item.grade === '우수') excellentCount++;
    else if (item.grade === '보통') moderateCount++;
    else poorCount++;

    if (item.trend === 'UP') improvedCount++;
    else if (item.trend === 'DOWN') declinedCount++;
    else if (item.trend === 'EQUAL') maintainedCount++;
  });

  const avg = parseFloat((totalScore / items.length).toFixed(1));
  const highest = { score: items[0].currentScore, workplaceName: items[0].workplaceName };
  const lowest = { score: items[items.length - 1].currentScore, workplaceName: items[items.length - 1].workplaceName };

  return {
    totalCount: items.length,
    averageScore: avg,
    highest,
    lowest,
    excellentCount,
    moderateCount,
    poorCount,
    improvedCount,
    declinedCount,
    maintainedCount
  };
}
