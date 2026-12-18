/**
 * @file inspectionSummaryHelper.ts
 * @description 점검 레코드(InspectionRecord)로부터 경량 요약본(InspectionSummary)을 정밀 추출하고 
 *              Firestore inspection_summaries 컬렉션 동기화 및 관리자용 일괄 재구축(Batch Rebuild) 유틸리티를 제공합니다.
 *              - items, answers, snapshots, photos, signatures 등 대용량 데이터 원천 배제
 *              - Firestore 읽기 대역폭(Billable Read Units) 및 리스너 비용 최소화
 *              - 관리자 수동 재구축 시 원본 inspections 데이터 100% 읽기 전용 보존
 *              - 0점 보존, 미흡 강등 등급 보존, 대시보드 사전 집계(categoryScores, urgentFindings) 포함
 */

import { 
  Firestore, 
  doc, 
  setDoc, 
  getDoc, 
  getDocs, 
  collection, 
  writeBatch, 
  limit, 
  query, 
  orderBy, 
  startAfter, 
  QueryDocumentSnapshot,
  DocumentData
} from 'firebase/firestore';
import { InspectionRecord, InspectionSummary } from '../types';
import { logFunctionCall, logEvent } from './logger';
import { 
  computeFullInspectionScoring, 
  countValidAnsweredItems, 
  resolveCanonicalInspectionItems,
  getWorkplaceGradeLabel,
  resolveScoreBasedGrade,
  calculateNormalizedScore
} from './inspectionScoring';
import { runWithTimeout, ensureFirebaseAuth, isQuotaExceededError } from './firebase';
import { trackFirestoreWrite, trackFirestoreRead } from './firestoreUsageTracker';
import { setQuotaExceeded } from './quotaManager';
import { normalizeSectionId } from './inspectionScope';

/**
 * 질문 ID 단축 유틸리티 (대시보드 경량 분석용)
 */
function shortenQuestionId(id: string): string {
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

/**
 * @function buildInspectionSummary
 * @description InspectionRecord 객체로부터 대용량 필드(items, answers, snapshots, photos, signatures)를
 *              완전히 배제한 경량화 요약 객체(InspectionSummary)를 생성합니다.
 *              - 0점 환산점수 유효값 정상 보존
 *              - 중대위험 미조치에 따른 미흡 강등 등급 완벽 유지
 *              - 대시보드 경량 집계(categoryScores, urgentFindings) 사전 산출
 * @param {Partial<InspectionRecord>} record - 원본 점검 레코드 또는 부분 객체
 * @returns {InspectionSummary} 경량화된 점검 요약 객체
 */
export function buildInspectionSummary(record: Partial<InspectionRecord>): InspectionSummary {
  logFunctionCall('inspectionSummaryHelper.buildInspectionSummary', { recordId: record?.id });
  
  const scoring = computeFullInspectionScoring(record);
  const canonicalItems = resolveCanonicalInspectionItems(record);
  
  const totalCount = canonicalItems.length > 0 
    ? canonicalItems.length 
    : (Array.isArray(record.items) && record.items.length > 0 ? record.items.length : (record.totalCount || 0));
    
  const completedCount = canonicalItems.length > 0
    ? countValidAnsweredItems(canonicalItems)
    : (Array.isArray(record.items) && record.items.length > 0 ? countValidAnsweredItems(record.items) : (record.completedCount || 0));
    
  const unenteredCount = Math.max(0, totalCount - completedCount);

  const applicableMaxVal = scoring.applicableMaxScore || record.applicableMaxScore || 400;
  
  // 최종 산출점수(finalScore): 명시된 record.finalScore가 있으면 최우선, 없으면 scoring.rawFinalScore 사용
  const finalScoreVal = record.finalScore !== undefined && record.finalScore !== null
    ? Number(record.finalScore)
    : (record.itemScore !== undefined
        ? Math.max(0, Number(record.itemScore) - Number(record.deductionScore || 0) + Number(record.officerBonusScore || 0))
        : scoring.rawFinalScore);

  // 100점 환산점수: finalScore와 applicableMaxScore를 기반으로 우선 정확히 정규화
  let calculatedNorm: number | null = null;
  if (finalScoreVal !== undefined && applicableMaxVal > 0) {
    calculatedNorm = calculateNormalizedScore({ earnedScore: finalScoreVal, applicableMaxScore: applicableMaxVal });
  }

  // 100점 환산점수 (0점도 유효한 점수로 인정)
  const rawNorm = calculatedNorm !== null
    ? calculatedNorm
    : (scoring.normalizedScore !== null && scoring.normalizedScore !== undefined
        ? Math.round(scoring.normalizedScore * 100) / 100
        : (record.normalizedScore !== undefined && record.normalizedScore !== null ? Number(record.normalizedScore) : null));

  const isCompleted = record.status === '완료';
  const finalGradeVal = record.finalGrade || scoring.finalGrade || (isCompleted ? 'normal' : 'notInspected');
  const gradeLabelVal = (record as any).gradeLabel || scoring.gradeLabel || getWorkplaceGradeLabel(finalGradeVal as any);

  // 점수 신뢰도 판별
  const scoreReliable = (record as any).scoreReliable !== undefined
    ? Boolean((record as any).scoreReliable)
    : (isCompleted ? (scoring.isReliable || rawNorm !== null) : false);

  // 미흡/보통 문항 및 결함 분석 (전사 TOP5 정확 집계를 위해 5개 제한 없이 모든 미흡/보통 문항을 경량 aggregate로 수집)
  let poorItemCount = 0;
  let normalItemCount = 0;
  const urgentFindingsList: NonNullable<InspectionSummary['urgentFindings']> = [];
  const defectFindingsList: NonNullable<InspectionSummary['defectFindings']> = [];

  if (canonicalItems.length > 0) {
    canonicalItems.forEach(itm => {
      if (!itm) return;
      const ans = itm.selectedAnswer || (itm as any).rating;
      const qId = itm.id || '';
      const qTitle = (itm.question || (itm as any).title || '').slice(0, 100);
      const div = itm.subDivision || itm.division || '';

      if (ans === '미흡') {
        poorItemCount++;
        urgentFindingsList.push({
          id: shortenQuestionId(qId),
          question: qTitle,
          division: div,
          count: 1
        });
        defectFindingsList.push({
          questionId: qId,
          questionTitle: qTitle,
          question: qTitle,
          division: div,
          severity: 'poor',
          count: 1
        });
      } else if (ans === '보통') {
        normalItemCount++;
        urgentFindingsList.push({
          id: shortenQuestionId(qId),
          question: qTitle,
          division: div,
          count: 1
        });
        defectFindingsList.push({
          questionId: qId,
          questionTitle: qTitle,
          question: qTitle,
          division: div,
          severity: 'normal',
          count: 1
        });
      }
    });
  } else {
    poorItemCount = (record as any).poorItemCount ?? 0;
    normalItemCount = (record as any).normalItemCount ?? 0;
    if (Array.isArray((record as any).defectFindings)) {
      defectFindingsList.push(...(record as any).defectFindings);
    }
    if (Array.isArray((record as any).urgentFindings)) {
      urgentFindingsList.push(...(record as any).urgentFindings);
    }
  }

  // 대분류별 사전 집계 (categoryScores)
  let categoryScores: InspectionSummary['categoryScores'] = undefined;
  if (canonicalItems.length > 0 && isCompleted) {
    const totals: Record<string, { earned: number; max: number }> = {
      safetyManagementSystem: { earned: 0, max: 0 },
      hazardIdentificationAndControl: { earned: 0, max: 0 },
      safetyPolicyEvaluation: { earned: 0, max: 0 }
    };

    canonicalItems.forEach(item => {
      const secId = normalizeSectionId(item.division);
      if (totals[secId]) {
        const opts = item.scoreOptions || {};
        const maxVal = Math.max(
          opts['우수'] !== undefined ? Number(opts['우수']) : 0,
          opts['보통'] !== undefined ? Number(opts['보통']) : 0,
          opts['미흡'] !== undefined ? Number(opts['미흡']) : 0
        );
        const itemMax = isNaN(maxVal) ? 0 : maxVal;
        const itemEarned = item.selectedAnswer ? (opts[item.selectedAnswer] || 0) : 0;
        totals[secId].earned += itemEarned;
        totals[secId].max += itemMax;
      }
    });

    categoryScores = {
      safetyManagementSystem: {
        earned: totals.safetyManagementSystem.earned,
        max: totals.safetyManagementSystem.max,
        rate: totals.safetyManagementSystem.max > 0 ? Math.round((totals.safetyManagementSystem.earned / totals.safetyManagementSystem.max) * 100 * 10) / 10 : null
      },
      hazardIdentificationAndControl: {
        earned: totals.hazardIdentificationAndControl.earned,
        max: totals.hazardIdentificationAndControl.max,
        rate: totals.hazardIdentificationAndControl.max > 0 ? Math.round((totals.hazardIdentificationAndControl.earned / totals.hazardIdentificationAndControl.max) * 100 * 10) / 10 : null
      },
      safetyPolicyEvaluation: {
        earned: totals.safetyPolicyEvaluation.earned,
        max: totals.safetyPolicyEvaluation.max,
        rate: totals.safetyPolicyEvaluation.max > 0 ? Math.round((totals.safetyPolicyEvaluation.earned / totals.safetyPolicyEvaluation.max) * 100 * 10) / 10 : null
      }
    };
  } else if ((record as any).categoryScores) {
    categoryScores = (record as any).categoryScores;
  }

  const summary: InspectionSummary = {
    id: record.id || '',
    inspectionId: record.id || '',
    workplaceId: record.workplaceId || record.siteId || '',
    workplaceName: record.workplaceName || record.siteName || '',
    date: record.date || new Date().toISOString().slice(0, 10),
    inspectionDate: record.date || new Date().toISOString().slice(0, 10),
    quarter: record.quarter || '',
    status: record.status || '작성중',
    
    inspectorPrimary: record.inspectorPrimary || '',
    inspectorSecondary: record.inspectorSecondary || '',
    inspectorTeamLeader: record.inspectorTeamLeader || '',
    auditedGeneralManager: record.auditedGeneralManager || '',
    auditedSafetyOfficer: record.auditedSafetyOfficer || '',
    auditedSupervisor: record.auditedSupervisor || '',

    scoreReliable,
    itemScore: record.itemScore !== undefined ? record.itemScore : scoring.earnedScore,
    deductionScore: record.deductionScore !== undefined ? record.deductionScore : 0,
    officerBonusScore: record.officerBonusScore !== undefined ? record.officerBonusScore : 0,
    finalScore: finalScoreVal,
    finalGrade: finalGradeVal,
    gradeLabel: gradeLabelVal,
    scoreGrade: scoring.scoreBasedGrade ? getWorkplaceGradeLabel(scoring.scoreBasedGrade as any) : undefined,
    normalizedScore: rawNorm,
    achievementRate: rawNorm,
    applicableMaxScore: applicableMaxVal,
    earnedScore: scoring.earnedScore || record.earnedScore || 0,
    templateMaxScore: scoring.templateMaxScore || (record as any).templateMaxScore || 400,
    excludedMaxScore: scoring.excludedMaxScore || 0,

    totalCount,
    completedCount,
    unenteredCount,
    normalDeficienciesCount: poorItemCount + normalItemCount,
    criticalFindingCount: scoring.criticalFindingCount,
    unresolvedCriticalCount: scoring.unresolvedCriticalFindingCount,
    poorItemCount,
    normalItemCount,
    finalGradeReason: scoring.criticalOverrideReason || ((record as any).finalGradeReason ?? null),

    categoryScores,
    urgentFindings: urgentFindingsList.length > 0 ? urgentFindingsList : ((record as any).urgentFindings ?? undefined),
    defectFindings: defectFindingsList.length > 0 ? defectFindingsList : ((record as any).defectFindings ?? undefined),

    createdAt: record.createdAt || new Date().toISOString(),
    updatedAt: record.updatedAt || new Date().toISOString(),
    completedAt: record.completedAt || null,
    finalizedAt: record.finalizedAt || null,
    createdBy: record.createdBy || '',
    updatedBy: record.updatedBy || '',
    siteId: record.workplaceId || record.siteId || '',
    siteName: record.workplaceName || record.siteName || '',
    isSynced: true,
    __isSummary: true,
    __isLightweight: true
  };

  return summary;
}

/**
 * @function syncInspectionSummaryToFirestore
 * @description 단일 점검 레코드의 요약본을 Firestore 'inspection_summaries' 컬렉션에 동기화합니다.
 * @param {Firestore} db - Firestore 인스턴스
 * @param {Partial<InspectionRecord>} record - 동기화할 점검 레코드
 * @returns {Promise<{ success: boolean; error?: string }>} 동기화 결과 객체
 */
export async function syncInspectionSummaryToFirestore(
  db: Firestore,
  record: Partial<InspectionRecord>
): Promise<{ success: boolean; error?: string }> {
  logFunctionCall('inspectionSummaryHelper.syncInspectionSummaryToFirestore', { recordId: record?.id });
  if (!record || !record.id) {
    return { success: false, error: '점검 ID가 누락되었습니다.' };
  }

  try {
    await ensureFirebaseAuth();
    const summary = buildInspectionSummary(record);
    const summaryDocRef = doc(db, 'inspection_summaries', record.id);

    // merge: true로 안전하게 저장 (문서 크기 약 400~700 Byte)
    await setDoc(summaryDocRef, summary, { merge: true });
    trackFirestoreWrite('inspection_summaries', 1, 'inspectionSummaryHelper.syncInspectionSummaryToFirestore');
    logEvent('SUMMARY_SYNC_SUCCESS', `Synced inspection summary for ID: ${record.id}`);
    return { success: true };
  } catch (err: any) {
    if (isQuotaExceededError(err)) {
      setQuotaExceeded('write', err);
    }
    console.warn(`[SUMMARY_SYNC_WARN] Failed to write inspection_summaries/${record.id}:`, err);
    return { success: false, error: err?.message || String(err) };
  }
}

/**
 * @interface RebuildProgress
 * @description 점검 요약본 일괄 재구축 진행 상황 정보
 */
export interface RebuildProgress {
  processed: number;
  total: number;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  currentWorkplace?: string;
  isComplete: boolean;
}

/**
 * @function rebuildInspectionSummariesBatch
 * @description 관리자가 수동으로 실행하는 1회성 Summary 재구축 도구입니다.
 *              - 기존 원본 'inspections' 컬렉션을 페이지네이션(배치)으로 읽어 'inspection_summaries'를 생성합니다.
 *              - 원본 inspections 문서는 100% 읽기 전용으로 절대 수정하거나 삭제하지 않습니다.
 *              - 기존 요약본과 동일한 경우 무의미한 쓰기를 방지하고 건너뜁니다 (skipped 카운트).
 *              - 진행률 콜백을 통해 UI에 실시간 진행상황을 전달합니다.
 * @param {Firestore} db - Firestore 인스턴스
 * @param {(progress: RebuildProgress) => void} [onProgress] - 진행 상태 알림 콜백
 * @returns {Promise<{ success: boolean; total: number; created: number; updated: number; skipped: number; failed: number; error?: string }>}
 */
export async function rebuildInspectionSummariesBatch(
  db: Firestore,
  onProgress?: (progress: RebuildProgress) => void
): Promise<{ success: boolean; total: number; created: number; updated: number; skipped: number; failed: number; error?: string }> {
  logFunctionCall('inspectionSummaryHelper.rebuildInspectionSummariesBatch');

  try {
    await ensureFirebaseAuth();
    logEvent('SUMMARY_REBUILD_START', 'Admin triggered inspection summaries rebuild');

    // 1. 기존 inspections 전체 문서 조회 (읽기 전용)
    const inspectionsSnap = await runWithTimeout(getDocs(collection(db, 'inspections')), 20000);
    const total = inspectionsSnap.size;
    trackFirestoreRead('inspections', total, 'inspectionSummaryHelper.rebuildInspectionSummariesBatch');

    if (total === 0) {
      if (onProgress) {
        onProgress({ processed: 0, total: 0, created: 0, updated: 0, skipped: 0, failed: 0, isComplete: true });
      }
      return { success: true, total: 0, created: 0, updated: 0, skipped: 0, failed: 0 };
    }

    // 기존 summaries 맵 수집 (차등 비교를 통해 불필요한 write 방지)
    const existingSummariesMap = new Map<string, any>();
    try {
      const summariesSnap = await runWithTimeout(getDocs(collection(db, 'inspection_summaries')), 15000);
      trackFirestoreRead('inspection_summaries', summariesSnap.size, 'inspectionSummaryHelper.checkExistingSummaries');
      summariesSnap.forEach(d => {
        existingSummariesMap.set(d.id, d.data());
      });
    } catch (sErr) {
      console.warn('[SUMMARY_REBUILD_CHECK_WARN] Could not fetch existing summaries map for diff check:', sErr);
    }

    let processed = 0;
    let created = 0;
    let updated = 0;
    let skipped = 0;
    let failed = 0;

    // 2. 50건 단위 배치 처리
    const docs = inspectionsSnap.docs;
    const BATCH_SIZE = 50;

    for (let i = 0; i < docs.length; i += BATCH_SIZE) {
      const batchDocs = docs.slice(i, i + BATCH_SIZE);
      const batch = writeBatch(db);
      let batchWriteCount = 0;

      for (const docSnap of batchDocs) {
        try {
          const rawData = docSnap.data() as InspectionRecord;
          const fullRecord: InspectionRecord = {
            ...rawData,
            id: rawData.id || docSnap.id
          };

          const summary = buildInspectionSummary(fullRecord);
          const targetDocRef = doc(db, 'inspection_summaries', fullRecord.id);

          const existing = existingSummariesMap.get(fullRecord.id);
          if (existing) {
            // 변경사항이 없으면 write 생략
            const isIdentical = 
              existing.status === summary.status &&
              existing.finalGrade === summary.finalGrade &&
              existing.normalizedScore === summary.normalizedScore &&
              existing.completedCount === summary.completedCount &&
              existing.updatedAt === summary.updatedAt;

            if (isIdentical) {
              skipped++;
              continue;
            } else {
              batch.set(targetDocRef, summary, { merge: true });
              batchWriteCount++;
              updated++;
            }
          } else {
            batch.set(targetDocRef, summary, { merge: true });
            batchWriteCount++;
            created++;
          }
        } catch (itemErr) {
          console.error(`[SUMMARY_BUILD_ITEM_ERR] Error processing doc ${docSnap.id}:`, itemErr);
          failed++;
        }
      }

      if (batchWriteCount > 0) {
        await batch.commit();
        trackFirestoreWrite('inspection_summaries', batchWriteCount, 'inspectionSummaryHelper.rebuildBatchCommit');
      }

      processed += batchDocs.length;

      if (onProgress) {
        const lastDocData = batchDocs[batchDocs.length - 1].data() as any;
        onProgress({
          processed,
          total,
          created,
          updated,
          skipped,
          failed,
          currentWorkplace: lastDocData?.workplaceName || '',
          isComplete: processed >= total
        });
      }
    }

    logEvent('SUMMARY_REBUILD_COMPLETE', `Rebuilt summaries: ${processed}/${total} processed (${created} created, ${updated} updated, ${skipped} skipped, ${failed} failed)`);
    return {
      success: true,
      total,
      created,
      updated,
      skipped,
      failed
    };
  } catch (err: any) {
    console.error('[SUMMARY_REBUILD_FAILED]', err);
    logEvent('SUMMARY_REBUILD_ERROR', `Rebuild failed: ${err.message}`);
    return {
      success: false,
      total: 0,
      created: 0,
      updated: 0,
      skipped: 0,
      failed: 0,
      error: err.message || String(err)
    };
  }
}
