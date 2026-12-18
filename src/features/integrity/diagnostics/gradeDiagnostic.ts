/**
 * @file gradeDiagnostic.ts
 * @description ③ 점수·등급 불일치 진단 (SCORE_GRADE_MISMATCH)
 */

import { InspectionRecord } from '../../../types';
import { computeFullInspectionScoring } from '../../../utils/inspectionScoring';
import { IntegrityIssue } from '../types';

export function diagnoseScoreAndGradeMismatches(
  inspections: InspectionRecord[]
): IntegrityIssue[] {
  const issues: IntegrityIssue[] = [];

  for (const record of inspections) {
    if (!record || !record.id) continue;

    // 공통 계산 엔진 수행
    const calculated = computeFullInspectionScoring(record);

    const storedNormalizedScore = typeof record.normalizedScore === 'number' ? record.normalizedScore : record.earnedScore;
    const storedScoreGrade = record.scoreBasedGrade || record.grade;
    const storedFinalGrade = record.finalGrade || record.grade;

    // 괴리 검사
    const calcNormalized = calculated.normalizedScore ?? 0;
    const scoreDiff = Math.abs((storedNormalizedScore ?? 0) - calcNormalized);
    const isScoreMismatched = scoreDiff > 0.01;
    const isGradeMismatched =
      storedScoreGrade !== calculated.scoreBasedGrade || storedFinalGrade !== calculated.finalGrade;

    if (isScoreMismatched || isGradeMismatched) {
      const severity =
        storedFinalGrade === 'poor' && calculated.finalGrade === 'excellent'
          ? 'critical' // 94점 우수 사업장이 미흡으로 잘못 표시되는 등 심각 등급 왜곡
          : 'error';

      const yearNum = typeof record.year === 'number' ? record.year : Number(record.year) || new Date().getFullYear();

      issues.push({
        id: `issue_grade_mismatch_${record.id}`,
        issueType: 'SCORE_GRADE_MISMATCH',
        severity,
        repairability: 'automatic',
        year: yearNum,
        quarter: record.quarter,
        quarterKey: record.quarterKey || (record.year && record.quarter ? `${record.year}-Q${record.quarter}` : undefined),
        workplaceId: record.workplaceId,
        workplaceName: record.workplaceName,
        sourceCollection: 'inspections',
        sourceDocumentId: record.id,
        relatedDocuments: [],
        title: `점수·등급 산정 불일치 (${record.workplaceName || record.workplaceId})`,
        summary: `저장된 등급(${storedFinalGrade || '미지정'})과 중앙 산정엔진 등급(${calculated.finalGrade})이 불일치합니다. (저장점수: ${storedNormalizedScore ?? 'N/A'}, 산정점수: ${calcNormalized.toFixed(1)}점)`,
        detectedCause:
          '과거 원점수(100점 만점 기준) 산정방식으로 저장되었거나, 점검제외/치명불량 반영 규칙 적용 전의 구형 스냅샷 데이터입니다.',
        currentValue: {
          earnedScore: record.earnedScore,
          applicableMaxScore: record.applicableMaxScore || record.templateMaxScore,
          storedNormalizedScore,
          storedScoreBasedGrade: storedScoreGrade,
          storedFinalGrade,
          unresolvedCriticalFindingCount: record.unresolvedCriticalFindingCount || 0,
        },
        expectedValue: {
          earnedScore: calculated.earnedScore,
          applicableMaxScore: calculated.applicableMaxScore,
          normalizedScore: calculated.normalizedScore,
          achievementRate: calculated.achievementRate,
          scoreBasedGrade: calculated.scoreBasedGrade,
          finalGrade: calculated.finalGrade,
          gradeLabel: calculated.gradeLabel,
          unresolvedCriticalFindingCount: calculated.unresolvedCriticalFindingCount,
        },
        affectedFeatures: ['경영진 대시보드 사업장 등급 분포', '사업장 종합 성적표 PDF', '분기별 종합평가 보고서'],
        recommendedAction: '중앙 산정엔진 규칙에 맞춰 원점수, 적용가능 만점, 환산점수 및 최종 등급 스냅샷을 재산출하여 보정합니다.',
        repairPreview: {
          fieldsToUpdate: {
            templateMaxScore: calculated.templateMaxScore,
            earnedScore: calculated.earnedScore,
            excludedMaxScore: calculated.excludedMaxScore,
            applicableMaxScore: calculated.applicableMaxScore,
            normalizedScore: calculated.normalizedScore,
            achievementRate: calculated.achievementRate,
            scoreBasedGrade: calculated.scoreBasedGrade,
            finalGrade: calculated.finalGrade,
            gradeLabel: calculated.gradeLabel,
            unresolvedCriticalFindingCount: calculated.unresolvedCriticalFindingCount,
            gradePolicySnapshot: {
              engineVersion: '2026.1.0',
              calculatedAt: new Date().toISOString(),
              gradeThresholds: { excellent: 90, normal: 80, poor: 0 },
              criticalOverrideApplied: calculated.criticalOverrideApplied,
            },
            updatedAt: new Date().toISOString(),
          },
          fieldsToPreserve: ['items', 'workplaceId', 'workplaceName', 'date', 'signatures'],
        },
        detectedAt: new Date().toISOString(),
        status: 'open',
      });
    }
  }

  return issues;
}
