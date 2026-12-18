/**
 * @file safetyHealthGoals2026.ts
 * @description 안전보건목표 초기값(시드). 외부 배포판에는 회사별 목표가 포함되지 않습니다.
 *  각 사업장의 목표는 「안전보건목표」 화면에서 직접 등록합니다.
 */
export interface SeedGoal {
  order: number;
  goalText: string;
  metricName: string;
  unit: string;
  targetValue: number;
  calculationMethod: 'cumulative' | 'threshold' | 'zeroTarget' | 'completion' | 'percentage' | 'manual';
  weight: number;
}

export const SAFETY_GOALS_2026_SEED: Record<string, { name: string; goals: SeedGoal[] }> = {};
