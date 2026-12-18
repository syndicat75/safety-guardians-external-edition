/**
 * @file inspectionRecoveryService.ts
 * @description SAFETY GUARDIANS 점검 답변 복구, 다중 데이터 소스 진단, 무손실 데이터 백업 및
 *              복구 트랜잭션/감사로그 관리를 전담하는 서비스 유틸리티입니다.
 */

import {
  Firestore,
  doc,
  getDoc,
  setDoc,
  getDocs,
  collection,
  query,
  where,
  serverTimestamp
} from 'firebase/firestore';
import { CurrentUser, InspectionRecord, ChecklistItem } from '../types';
import { logFunctionCall, logEvent } from './logger';
import { resolveCanonicalInspectionItems, computeFullInspectionScoring, normalizeInspectionAnswer } from './inspectionScoring';
import { loadFullRecordFromIndexedDB, saveFullRecordToIndexedDB } from './inspectionDraftStorage';
import { APP_CONFIG } from '../config';

/**
 * 점검 답변 유효성 정규화 함수
 * '우수', '보통', '미흡' 및 영문 enum('good', 'excellent', 'normal', 'poor', 'bad', etc.)을 
 * 공통 표준 UI 한글 등급으로 통일합니다.
 */
export function normalizeValidAnswer(val: any): '우수' | '보통' | '미흡' | null {
  return normalizeInspectionAnswer(val);
}

/**
 * 복구 후보 구조 정의
 */
export interface InspectionRecoveryCandidate {
  sourceName: string;                     // 예: 'Firestore Current', 'Document Revision #1', 'inspection_revision_history', 'IndexedDB', 'JSON Backup'
  inspectionId: string;
  workplaceName: string;
  date: string;
  quarter: string;

  totalItems: number;
  itemsAnsweredCount: number;
  answersAnsweredCount: number;
  questionSnapshotAnsweredCount: number;
  canonicalAnsweredCount: number;

  rawScore: number;
  rawMaxScore: number;
  normalizedScore: number;
  recalculatedNormalizedScore: number;

  updatedAt?: string;
  completedAt?: string;
  preservedAt?: string;

  canonicalItems: any[];
  rawAnswersMap: Record<string, any>;

  recoverable: boolean;
  confidence: '높음' | '중간' | '낮음' | '복구불가';
  consistencyScore: number;               // 0 ~ 100
  warnings: string[];
  
  rawRecord: any;
}

/**
 * 복구 진단 전체 결과
 */
export interface InspectionRecoveryDiagnosisResult {
  inspectionId: string;
  workplaceName: string;
  date: string;
  quarter: string;
  status: string;

  storedItemScore: number;
  storedFinalScore: number;
  storedNormalizedScore: number | null;

  candidates: InspectionRecoveryCandidate[];
  recommendedCandidate: InspectionRecoveryCandidate | null;
  
  conflicts: {
    questionId: string;
    questionTitle: string;
    sources: { sourceName: string; answer: string }[];
  }[];

  diagnosisSummary: 'A. 완전 복구 가능' | 'B. 부분 복구 가능' | 'C. 후보 간 충돌 — 사용자 선택 필요' | 'D. 상세 답변 원본 없음 — 자동 복구 불가능';
}

/**
 * 단일 레코드를 분석하여 복구 후보 객체 생성
 */
export function analyzeInspectionRecoveryCandidate(
  sourceName: string, 
  record: any, 
  storedNormalizedScore?: number
): InspectionRecoveryCandidate {
  logFunctionCall('analyzeInspectionRecoveryCandidate', { sourceName, id: record?.id });

  const inspectionId = record?.id || record?.inspectionId || 'UNKNOWN';
  const workplaceName = record?.workplaceName || record?.siteName || '';
  const date = record?.date || record?.inspectionDate || '';
  const quarter = record?.quarter || record?.periodName || '';

  const canonicalItems = resolveCanonicalInspectionItems(record);
  const totalItems = canonicalItems.length;

  let canonicalAnsweredCount = 0;
  const rawAnswersMap: Record<string, any> = {};

  canonicalItems.forEach(item => {
    const validAns = normalizeValidAnswer(item.selectedAnswer);
    if (validAns) {
      canonicalAnsweredCount++;
      rawAnswersMap[item.id] = {
        questionId: item.id,
        selectedAnswer: validAns,
        comment: item.comment || '',
        requirement: item.requirement || ''
      };
    }
  });

  const items = Array.isArray(record?.items) ? record.items : [];
  const itemsAnsweredCount = items.filter((i: any) => normalizeValidAnswer(i?.selectedAnswer)).length;

  const answersObj = record?.answers || {};
  const answersList = Array.isArray(answersObj) ? answersObj : Object.values(answersObj);
  const answersAnsweredCount = answersList.filter((a: any) => normalizeValidAnswer(a?.selectedAnswer || a?.evaluationResult)).length;

  const qSnap = Array.isArray(record?.questionSnapshot) ? record.questionSnapshot : [];
  const questionSnapshotAnsweredCount = qSnap.filter((q: any) => normalizeValidAnswer(q?.evaluationResult || q?.selectedAnswer)).length;

  // 재계산 점수 산출
  const dummyRecordForScoring = {
    ...record,
    items: canonicalItems
  };
  const scoringResult = computeFullInspectionScoring(dummyRecordForScoring);
  const recalculatedNormalizedScore = Math.round(scoringResult.normalizedScore || 0);

  const targetStoredScore = storedNormalizedScore !== undefined 
    ? storedNormalizedScore 
    : (record?.normalizedScore !== undefined ? Math.round(Number(record.normalizedScore)) : Number(record?.finalScore ?? 0));

  const warnings: string[] = [];
  let confidence: '높음' | '중간' | '낮음' | '복구불가' = '복구불가';
  let recoverable = false;
  let consistencyScore = 0;

  if (canonicalAnsweredCount === 0) {
    confidence = '복구불가';
    warnings.push('유효한 답변(우수/보통/미흡)이 0건입니다.');
  } else {
    recoverable = true;
    const ratio = totalItems > 0 ? canonicalAnsweredCount / totalItems : 0;
    const scoreDiff = Math.abs(recalculatedNormalizedScore - targetStoredScore);

    if (ratio >= 0.8 && scoreDiff <= 2) {
      confidence = '높음';
      consistencyScore = 95;
    } else if (ratio >= 0.5 && scoreDiff <= 10) {
      confidence = '중간';
      consistencyScore = 75;
      if (scoreDiff > 2) {
        warnings.push(`기존 완료 저장 점수(${targetStoredScore}점)와 답변 재계산 점수(${recalculatedNormalizedScore}점)가 차이납니다.`);
      }
    } else {
      confidence = '낮음';
      consistencyScore = 40;
      warnings.push(`답변 충족률(${(ratio * 100).toFixed(0)}%)이 낮거나 점수 차이(${scoreDiff}점)가 큽니다.`);
    }

    if (canonicalAnsweredCount < totalItems) {
      warnings.push(`전체 ${totalItems}개 문항 중 ${canonicalAnsweredCount}개 문항에만 답변이 존재합니다.`);
    }
  }

  return {
    sourceName,
    inspectionId,
    workplaceName,
    date,
    quarter,
    totalItems,
    itemsAnsweredCount,
    answersAnsweredCount,
    questionSnapshotAnsweredCount,
    canonicalAnsweredCount,
    rawScore: scoringResult.earnedScore,
    rawMaxScore: scoringResult.applicableMaxScore,
    normalizedScore: targetStoredScore,
    recalculatedNormalizedScore,
    updatedAt: record?.updatedAt,
    completedAt: record?.completedAt || record?.finalizedAt,
    preservedAt: record?.preservedAt,
    canonicalItems,
    rawAnswersMap,
    recoverable,
    confidence,
    consistencyScore,
    warnings,
    rawRecord: record
  };
}

/**
 * READ-ONLY: 특정 inspectionId의 모든 후보 데이터 소스를 완전하게 진단조사
 */
export async function diagnoseAllInspectionSources(
  db: Firestore | null, 
  inspectionId: string,
  backupJsonRecord?: any
): Promise<InspectionRecoveryDiagnosisResult> {
  logFunctionCall('diagnoseAllInspectionSources', { inspectionId });

  const candidates: InspectionRecoveryCandidate[] = [];

  let currentFirestoreDoc: any = null;
  let storedItemScore = 0;
  let storedFinalScore = 0;
  let storedNormalizedScore: number | null = null;
  let workplaceName = '';
  let date = '';
  let quarter = '';
  let status = '알수없음';

  // Source A: Firestore inspections/{id}
  if (db) {
    try {
      const snap = await getDoc(doc(db, 'inspections', inspectionId));
      if (snap.exists()) {
        currentFirestoreDoc = snap.data();
        currentFirestoreDoc.id = snap.id;
        storedItemScore = Number(currentFirestoreDoc.itemScore ?? 0);
        storedFinalScore = Number(currentFirestoreDoc.finalScore ?? 0);
        storedNormalizedScore = currentFirestoreDoc.normalizedScore !== undefined ? Number(currentFirestoreDoc.normalizedScore) : null;
        workplaceName = currentFirestoreDoc.workplaceName || '';
        date = currentFirestoreDoc.date || '';
        quarter = currentFirestoreDoc.quarter || '';
        status = currentFirestoreDoc.status || '완료';

        const cA = analyzeInspectionRecoveryCandidate('Source A: 현재 Firestore', currentFirestoreDoc, storedNormalizedScore ?? storedFinalScore);
        candidates.push(cA);
      }
    } catch (e) {
      console.warn('[DIAGNOSE_READONLY] Firestore fetch error:', e);
    }
  }

  // Source B: IndexedDB
  try {
    const idbRecord = await loadFullRecordFromIndexedDB(inspectionId);
    if (idbRecord) {
      if (!workplaceName) workplaceName = idbRecord.workplaceName || '';
      if (!date) date = idbRecord.date || '';
      if (!quarter) quarter = idbRecord.quarter || '';

      const cB = analyzeInspectionRecoveryCandidate('Source B: 브라우저 IndexedDB', idbRecord, storedNormalizedScore ?? storedFinalScore);
      candidates.push(cB);
    }
  } catch (e) {
    console.warn('[DIAGNOSE_READONLY] IndexedDB fetch error:', e);
  }

  // Source C: Document Revisions inside record.revisions[]
  if (currentFirestoreDoc && Array.isArray(currentFirestoreDoc.revisions) && currentFirestoreDoc.revisions.length > 0) {
    currentFirestoreDoc.revisions.forEach((rev: any, idx: number) => {
      const revData = rev.originalData || rev;
      if (revData) {
        const cC = analyzeInspectionRecoveryCandidate(
          `Source C: 문서 내 revision #${rev.revisionNumber || idx + 1}`,
          revData,
          storedNormalizedScore ?? storedFinalScore
        );
        candidates.push(cC);
      }
    });
  }

  // Source D: Firestore collection inspection_revision_history
  if (db) {
    try {
      const q = query(collection(db, 'inspection_revision_history'), where('inspectionId', '==', inspectionId));
      const historySnaps = await getDocs(q);
      let revCount = 1;
      historySnaps.forEach(d => {
        const hData = d.data();
        const orig = hData.originalData || hData;
        if (orig) {
          const cD = analyzeInspectionRecoveryCandidate(
            `Source D: revision history (${d.id.includes('initial') ? '최초완료본' : `rev #${hData.revisionNumber || revCount}`})`,
            orig,
            storedNormalizedScore ?? storedFinalScore
          );
          candidates.push(cD);
          revCount++;
        }
      });
    } catch (e) {
      console.warn('[DIAGNOSE_READONLY] inspection_revision_history fetch error:', e);
    }
  }

  // Source E: External Backup JSON (if provided)
  if (backupJsonRecord && (backupJsonRecord.id === inspectionId || backupJsonRecord.inspectionId === inspectionId)) {
    const cE = analyzeInspectionRecoveryCandidate('Source F: 외부 백업 JSON', backupJsonRecord, storedNormalizedScore ?? storedFinalScore);
    candidates.push(cE);
  }

  // Candidates Filtering & Conflict Detection
  const validCandidates = candidates.filter(c => c.recoverable);

  let recommendedCandidate: InspectionRecoveryCandidate | null = null;
  if (validCandidates.length > 0) {
    // Sort by confidence ('높음' > '중간' > '낮음'), then canonicalAnsweredCount, then consistencyScore
    const sorted = [...validCandidates].sort((a, b) => {
      const confWeight = { '높음': 3, '중간': 2, '낮음': 1, '복구불가': 0 };
      if (confWeight[b.confidence] !== confWeight[a.confidence]) {
        return confWeight[b.confidence] - confWeight[a.confidence];
      }
      if (b.canonicalAnsweredCount !== a.canonicalAnsweredCount) {
        return b.canonicalAnsweredCount - a.canonicalAnsweredCount;
      }
      return b.consistencyScore - a.consistencyScore;
    });

    // Ignore candidate if it's Source A and has 0 answers
    recommendedCandidate = sorted.find(c => c.canonicalAnsweredCount > 0) || null;
  }

  // Detect conflicts between candidates
  const conflicts: { questionId: string; questionTitle: string; sources: { sourceName: string; answer: string }[] }[] = [];
  if (validCandidates.length > 1) {
    const questionMap: Record<string, { title: string; answers: Record<string, string> }> = {};
    validCandidates.forEach(c => {
      c.canonicalItems.forEach(item => {
        const validAns = normalizeValidAnswer(item.selectedAnswer);
        if (validAns) {
          if (!questionMap[item.id]) {
            questionMap[item.id] = { title: item.question || item.title || '', answers: {} };
          }
          questionMap[item.id].answers[c.sourceName] = validAns;
        }
      });
    });

    Object.entries(questionMap).forEach(([qId, data]) => {
      const uniqueAnswers = new Set(Object.values(data.answers));
      if (uniqueAnswers.size > 1) {
        conflicts.push({
          questionId: qId,
          questionTitle: data.title,
          sources: Object.entries(data.answers).map(([sName, ans]) => ({ sourceName: sName, answer: ans }))
        });
      }
    });
  }

  // Determine diagnosis summary
  let diagnosisSummary: InspectionRecoveryDiagnosisResult['diagnosisSummary'] = 'D. 상세 답변 원본 없음 — 자동 복구 불가능';

  if (conflicts.length > 0) {
    diagnosisSummary = 'C. 후보 간 충돌 — 사용자 선택 필요';
  } else if (recommendedCandidate && recommendedCandidate.confidence === '높음') {
    diagnosisSummary = 'A. 완전 복구 가능';
  } else if (recommendedCandidate && (recommendedCandidate.confidence === '중간' || recommendedCandidate.confidence === '낮음')) {
    diagnosisSummary = 'B. 부분 복구 가능';
  }

  // Print diagnostic summary log strictly formatted
  console.log("%c==================================================", "color: #059669; font-weight: bold;");
  console.log("%c[INSPECTION_ANSWER_RECOVERY_DIAGNOSTIC]", "color: #059669; font-size: 14px; font-weight: bold;");
  console.log(`- inspectionId: ${inspectionId}`);
  console.log(`- workplace: ${workplaceName}, date: ${date}`);
  console.log(`- candidates found: ${candidates.length}`);
  candidates.forEach(c => {
    console.log(`  * [${c.sourceName}] answered: ${c.canonicalAnsweredCount}/${c.totalItems}, recalculatedScore: ${c.recalculatedNormalizedScore}, confidence: ${c.confidence}`);
  });
  console.log(`- conflicts found: ${conflicts.length}`);
  console.log(`- diagnosis summary: ${diagnosisSummary}`);
  console.log("%c==================================================", "color: #059669; font-weight: bold;");

  return {
    inspectionId,
    workplaceName,
    date,
    quarter,
    status,
    storedItemScore,
    storedFinalScore,
    storedNormalizedScore,
    candidates,
    recommendedCandidate,
    conflicts,
    diagnosisSummary
  };
}

/**
 * 전체 완료 점검기록 일괄 진단 리포트 인터페이스
 */
export interface BulkRecoveryDiagnosticReport {
  totalCompletedCount: number;
  healthyCount: number;
  suspectedZeroCount: number;

  firestoreAnsweredCount: number;
  indexedDbAnsweredCount: number;
  revisionsAnsweredCount: number;
  revisionHistoryAnsweredCount: number;

  fullRecoverableCount: number;       // A. 완전 복구 가능
  partialRecoverableCount: number;    // B. 부분 복구 가능
  conflictCount: number;              // C. 후보 간 충돌
  noSourceCount: number;              // D. 원본 답변 없음

  diagnostics: InspectionRecoveryDiagnosisResult[];
}

/**
 * READ-ONLY: Firestore 전체 완료 점검기록을 조회하고 모든 저장원을 전수 조사하여 종합 리포트 생성
 */
export async function diagnoseAllCompletedInspections(
  db: Firestore | null
): Promise<BulkRecoveryDiagnosticReport> {
  logFunctionCall('diagnoseAllCompletedInspections', {});

  let totalCompletedCount = 0;
  let healthyCount = 0;
  let suspectedZeroCount = 0;

  let firestoreAnsweredCount = 0;
  let indexedDbAnsweredCount = 0;
  let revisionsAnsweredCount = 0;
  let revisionHistoryAnsweredCount = 0;

  let fullRecoverableCount = 0;
  let partialRecoverableCount = 0;
  let conflictCount = 0;
  let noSourceCount = 0;

  const diagnostics: InspectionRecoveryDiagnosisResult[] = [];

  if (!db) {
    console.warn('[BULK_DIAGNOSE] Firestore DB instance is missing.');
    return {
      totalCompletedCount: 0,
      healthyCount: 0,
      suspectedZeroCount: 0,
      firestoreAnsweredCount: 0,
      indexedDbAnsweredCount: 0,
      revisionsAnsweredCount: 0,
      revisionHistoryAnsweredCount: 0,
      fullRecoverableCount: 0,
      partialRecoverableCount: 0,
      conflictCount: 0,
      noSourceCount: 0,
      diagnostics: []
    };
  }

  try {
    // 1. Fetch all inspections from Firestore READ-ONLY
    const querySnap = await getDocs(collection(db, 'inspections'));
    const allDocs: any[] = [];
    querySnap.forEach(d => {
      const data = d.data();
      data.id = d.id;
      allDocs.push(data);
    });

    // 2. Filter completed inspection records
    const completedDocs = allDocs.filter(d => {
      const st = String(d.status || '').toLowerCase();
      return st === '완료' || st === 'completed' || st === 'finalized' || st === '결재완료';
    });

    totalCompletedCount = completedDocs.length;

    // 3. Diagnose each completed record strictly READ-ONLY
    for (const record of completedDocs) {
      const diag = await diagnoseAllInspectionSources(db, record.id);
      diagnostics.push(diag);

      // Check Firestore current answer count
      const curFirestoreCandidate = diag.candidates.find(c => c.sourceName.includes('현재 Firestore'));
      if (curFirestoreCandidate && curFirestoreCandidate.canonicalAnsweredCount > 0) {
        firestoreAnsweredCount++;
      }

      // Check IndexedDB
      const idbCandidate = diag.candidates.find(c => c.sourceName.includes('IndexedDB'));
      if (idbCandidate && idbCandidate.canonicalAnsweredCount > 0) {
        indexedDbAnsweredCount++;
      }

      // Check Revisions
      const revCandidate = diag.candidates.find(c => c.sourceName.includes('문서 내 revision'));
      if (revCandidate && revCandidate.canonicalAnsweredCount > 0) {
        revisionsAnsweredCount++;
      }

      // Check History
      const histCandidate = diag.candidates.find(c => c.sourceName.includes('revision history'));
      if (histCandidate && histCandidate.canonicalAnsweredCount > 0) {
        revisionHistoryAnsweredCount++;
      }

      // Suspected zero / anomaly check
      const isZeroOrMissing = (
        diag.storedFinalScore === 0 ||
        diag.storedNormalizedScore === 0 ||
        (curFirestoreCandidate ? curFirestoreCandidate.canonicalAnsweredCount === 0 : true)
      );

      if (isZeroOrMissing) {
        suspectedZeroCount++;
      } else if (diag.diagnosisSummary === 'A. 완전 복구 가능' && (!curFirestoreCandidate || curFirestoreCandidate.canonicalAnsweredCount > 0)) {
        healthyCount++;
      }

      // Summaries
      if (diag.diagnosisSummary === 'A. 완전 복구 가능') {
        fullRecoverableCount++;
      } else if (diag.diagnosisSummary === 'B. 부분 복구 가능') {
        partialRecoverableCount++;
      } else if (diag.diagnosisSummary === 'C. 후보 간 충돌 — 사용자 선택 필요') {
        conflictCount++;
      } else {
        noSourceCount++;
      }
    }

  } catch (err) {
    console.error('[BULK_DIAGNOSE_FAILED] Error during bulk inspection diagnosis:', err);
  }

  const report: BulkRecoveryDiagnosticReport = {
    totalCompletedCount,
    healthyCount,
    suspectedZeroCount,
    firestoreAnsweredCount,
    indexedDbAnsweredCount,
    revisionsAnsweredCount,
    revisionHistoryAnsweredCount,
    fullRecoverableCount,
    partialRecoverableCount,
    conflictCount,
    noSourceCount,
    diagnostics
  };

  console.log("%c==================================================", "color: #10B981; font-weight: bold;");
  console.log("%c[BULK_INSPECTION_RECOVERY_DIAGNOSTIC_REPORT]", "color: #10B981; font-size: 15px; font-weight: bold;");
  console.log(`- 전체 완료 기록: ${totalCompletedCount}건`);
  console.log(`- 정상 기록: ${healthyCount}건`);
  console.log(`- 0점 의심 기록: ${suspectedZeroCount}건`);
  console.log(`- Firestore 답변 보존: ${firestoreAnsweredCount}건`);
  console.log(`- IndexedDB 답변 보존: ${indexedDbAnsweredCount}건`);
  console.log(`- revisions 원본 발견: ${revisionsAnsweredCount}건`);
  console.log(`- revision_history 원본 발견: ${revisionHistoryAnsweredCount}건`);
  console.log(`- A. 완전 복구 가능: ${fullRecoverableCount}건`);
  console.log(`- B. 부분 복구 가능: ${partialRecoverableCount}건`);
  console.log(`- C. 후보 간 충돌: ${conflictCount}건`);
  console.log(`- D. 원본 답변 없음: ${noSourceCount}건`);
  console.log("%c==================================================", "color: #10B981; font-weight: bold;");

  return report;
}

/**
 * 일괄 선택 복구 트랜잭션 실행
 */
export async function executeBulkInspectionAnswerRecovery(params: {
  db: Firestore;
  recordsToRecover: InspectionRecoveryDiagnosisResult[];
  currentUser: CurrentUser;
}): Promise<{
  totalRequested: number;
  successCount: number;
  failureCount: number;
  details: { inspectionId: string; workplaceName: string; date: string; success: boolean; message: string }[];
}> {
  const { db, recordsToRecover, currentUser } = params;
  logFunctionCall('executeBulkInspectionAnswerRecovery', { count: recordsToRecover.length });

  let successCount = 0;
  let failureCount = 0;
  const details: { inspectionId: string; workplaceName: string; date: string; success: boolean; message: string }[] = [];

  for (const diagResult of recordsToRecover) {
    if (!diagResult.recommendedCandidate) {
      failureCount++;
      details.push({
        inspectionId: diagResult.inspectionId,
        workplaceName: diagResult.workplaceName,
        date: diagResult.date,
        success: false,
        message: '추천된 복구 후보 원본이 없습니다.'
      });
      continue;
    }

    const res = await executeInspectionAnswerRecovery({
      db,
      inspectionId: diagResult.inspectionId,
      candidate: diagResult.recommendedCandidate,
      currentUser
    });

    if (res.success) {
      successCount++;
      details.push({
        inspectionId: diagResult.inspectionId,
        workplaceName: diagResult.workplaceName,
        date: diagResult.date,
        success: true,
        message: res.message
      });
    } else {
      failureCount++;
      details.push({
        inspectionId: diagResult.inspectionId,
        workplaceName: diagResult.workplaceName,
        date: diagResult.date,
        success: false,
        message: res.message
      });
    }
  }

  return {
    totalRequested: recordsToRecover.length,
    successCount,
    failureCount,
    details
  };
}

/**
 * 복구 실행 직전 백업 생성
 */
export async function createPreRecoveryBackup(
  db: Firestore, 
  inspectionId: string, 
  currentUser: CurrentUser
): Promise<string> {
  logFunctionCall('createPreRecoveryBackup', { inspectionId });

  const backupDocId = `${inspectionId}_${Date.now()}`;
  const backupDocRef = doc(db, 'inspection_recovery_backups', backupDocId);

  try {
    const currentSnap = await getDoc(doc(db, 'inspections', inspectionId));
    const currentData = currentSnap.exists() ? currentSnap.data() : null;

    const backupPayload = {
      backupId: backupDocId,
      inspectionId,
      backupReason: 'before_answer_recovery',
      backedUpAt: new Date().toISOString(),
      backedUpByUid: currentUser.id,
      backedUpByName: currentUser.name || currentUser.email || '',
      originalData: currentData,
      serverTimestamp: serverTimestamp()
    };

    await setDoc(backupDocRef, backupPayload);
    console.log(`[PRE_RECOVERY_BACKUP_SUCCESS] Saved backup to collection 'inspection_recovery_backups' with ID: ${backupDocId}`);
    return backupDocId;
  } catch (err: any) {
    console.error(`[PRE_RECOVERY_BACKUP_FAILED] Backup creation failed for ${inspectionId}:`, err);
    throw new Error(`[BACKUP_FAILED] 복구 직전 백업 생성에 실패하여 데이터 복구를 중단했습니다: ${err.message || err}`);
  }
}

/**
 * 점검 답변 복구 트랜잭션 실행
 */
export async function executeInspectionAnswerRecovery(params: {
  db: Firestore;
  inspectionId: string;
  candidate: InspectionRecoveryCandidate;
  currentUser: CurrentUser;
}): Promise<{
  success: boolean;
  message: string;
  backupId?: string;
  recoveredCount?: number;
  updatedRecord?: any;
}> {
  const { db, inspectionId, candidate, currentUser } = params;
  logFunctionCall('executeInspectionAnswerRecovery', { inspectionId, source: candidate.sourceName });

  if (!candidate || candidate.canonicalAnsweredCount === 0) {
    return { success: false, message: '복구할 유효 답변이 존재하지 않는 후보입니다.' };
  }

  // 1. 현재 원본 Firestore 문서 재조회
  let currentDoc: any = null;
  try {
    const snap = await getDoc(doc(db, 'inspections', inspectionId));
    if (!snap.exists()) {
      return { success: false, message: '복구 대상 점검문서를 Firestore에서 찾을 수 없습니다.' };
    }
    currentDoc = snap.data();
    currentDoc.id = snap.id;
  } catch (e: any) {
    return { success: false, message: `원격 문서 조회 실패: ${e.message || e}` };
  }

  // 2. 백업 생성 (필수 가드: 백업 실패 시 실행 차단)
  let backupId = '';
  try {
    backupId = await createPreRecoveryBackup(db, inspectionId, currentUser);
  } catch (backupErr: any) {
    return { success: false, message: backupErr.message || '백업 생성 실패' };
  }

  const nowStr = new Date().toISOString();
  const candidateItemsMap: Record<string, any> = {};
  candidate.canonicalItems.forEach(item => {
    const validAns = normalizeValidAnswer(item.selectedAnswer);
    if (validAns) {
      candidateItemsMap[item.id] = {
        ...item,
        selectedAnswer: validAns
      };
    }
  });

  // 3. items 복구
  const currentItems = Array.isArray(currentDoc.items) && currentDoc.items.length > 0
    ? currentDoc.items
    : candidate.canonicalItems;

  let recoveredCount = 0;
  const updatedItems = currentItems.map((item: any) => {
    const candidateItem = candidateItemsMap[item.id] || candidateItemsMap[item.itemId] || candidateItemsMap[item.questionId];
    if (candidateItem && candidateItem.selectedAnswer) {
      recoveredCount++;
      return {
        ...item,
        selectedAnswer: candidateItem.selectedAnswer,
        score: item.scoreOptions?.[candidateItem.selectedAnswer] ?? candidateItem.score ?? 0,
        selectedScore: item.scoreOptions?.[candidateItem.selectedAnswer] ?? candidateItem.score ?? 0
      };
    }
    return item;
  });

  // 4. answers 복구
  const updatedAnswers: Record<string, any> = { ...(currentDoc.answers || {}) };
  Object.keys(candidateItemsMap).forEach(qId => {
    const candItem = candidateItemsMap[qId];
    const existingAns = updatedAnswers[qId] || {};
    updatedAnswers[qId] = {
      ...existingAns,
      questionId: qId,
      checklistItemId: qId,
      selectedAnswer: candItem.selectedAnswer,
      selectedGrade: candItem.selectedAnswer === '우수' ? 'good' : candItem.selectedAnswer === '보통' ? 'normal' : 'bad',
      score: candItem.scoreOptions?.[candItem.selectedAnswer] ?? candItem.score ?? 0,
      comment: existingAns.comment || candItem.comment || '',
      requirement: existingAns.requirement || candItem.requirement || '',
      improvementPhoto: existingAns.improvementPhoto || candItem.improvementPhoto || ''
    };
  });

  // 5. questionSnapshot 복구
  const currentQSnap = Array.isArray(currentDoc.questionSnapshot) ? currentDoc.questionSnapshot : [];
  const updatedQSnap = currentQSnap.map((q: any) => {
    const qId = q.id || q.questionId || q.checklistItemId;
    const candItem = candidateItemsMap[qId];
    if (candItem && candItem.selectedAnswer) {
      return {
        ...q,
        evaluationResult: candItem.selectedAnswer,
        selectedAnswer: candItem.selectedAnswer
      };
    }
    return q;
  });

  // 6. 점수 재계산
  const tempRecordForScoring = {
    ...currentDoc,
    items: updatedItems,
    answers: updatedAnswers
  };
  const scoring = computeFullInspectionScoring(tempRecordForScoring);

  // 7. Audit log & postCompletionEditHistory
  const recoveryEditEntry = {
    id: `recovery_${Date.now()}`,
    action: 'answer_data_recovered',
    editMode: 'systemRecovery',
    editedAt: nowStr,
    editedByUid: currentUser.id,
    editedByName: currentUser.name || currentUser.email || '',
    reason: `점검 답변 복구 완료 (출처: ${candidate.sourceName})`,
    signaturesPreserved: true,
    changedFields: ['items.selectedAnswer', 'answers.selectedAnswer', 'questionSnapshot.evaluationResult', 'itemScore', 'finalScore', 'normalizedScore'],
    previousRevisionNumber: currentDoc.revisionNumber || 1,
    nextRevisionNumber: currentDoc.revisionNumber || 1,
    recoveredAnswerCount: recoveredCount,
    beforeAnsweredCount: candidate.itemsAnsweredCount,
    afterAnsweredCount: recoveredCount,
    beforeNormalizedScore: Number(currentDoc.normalizedScore ?? currentDoc.finalScore ?? 0),
    afterNormalizedScore: Math.round(scoring.normalizedScore)
  };

  const updatedEditHistory = [
    ...(currentDoc.postCompletionEditHistory || []),
    recoveryEditEntry
  ];

  // 8. Update payload (보호 필드 유지 및 답변/점수만 갱신)
  const normScore = Math.round(scoring.normalizedScore || 0);
  const updatePayload = {
    items: updatedItems,
    answers: updatedAnswers,
    questionSnapshot: updatedQSnap,
    itemScore: scoring.earnedScore,
    earnedScore: scoring.earnedScore,
    finalScore: normScore,
    normalizedScore: normScore,
    applicableMaxScore: scoring.applicableMaxScore,
    maxPossibleScore: scoring.applicableMaxScore,
    completedCount: recoveredCount,
    unenteredCount: Math.max(0, updatedItems.length - recoveredCount),
    totalCount: updatedItems.length,
    updatedAt: nowStr,
    updatedBy: currentUser.name || currentUser.email || '시스템',
    postCompletionEditHistory: updatedEditHistory,
    status: currentDoc.status || '완료',
    isLocked: true
  };

  try {
    // Firestore 업데이트
    await setDoc(doc(db, 'inspections', inspectionId), updatePayload, { merge: true });

    // 감사 이력 저장
    await setDoc(doc(db, 'inspection_audit_logs', `audit_rec_${Date.now()}`), {
      inspectionId,
      action: 'answer_data_recovered',
      editMode: 'systemRecovery',
      changedFields: recoveryEditEntry.changedFields,
      reason: recoveryEditEntry.reason,
      source: candidate.sourceName,
      performedByUid: currentUser.id,
      performedByName: currentUser.name || currentUser.email || '',
      performedAt: nowStr,
      backupId,
      serverTimestamp: serverTimestamp()
    });

    const mergedUpdatedRecord = {
      ...currentDoc,
      ...updatePayload
    };

    // 9. IndexedDB 동기화
    await saveFullRecordToIndexedDB(mergedUpdatedRecord, 'synced');

    // 10. localStorage 목록 캐시 업데이트
    try {
      const localListStr = localStorage.getItem('safety_guardians_inspections');
      if (localListStr) {
        const localList = JSON.parse(localListStr);
        if (Array.isArray(localList)) {
          const idx = localList.findIndex((r: any) => r.id === inspectionId);
          if (idx !== -1) {
            localList[idx] = {
              ...localList[idx],
              normalizedScore: normScore,
              finalScore: normScore,
              completedCount: recoveredCount,
              updatedAt: nowStr
            };
            localStorage.setItem('safety_guardians_inspections', JSON.stringify(localList));
          }
        }
      }
    } catch (lsErr) {
      console.warn('[RECOVERY] Failed to update localStorage cache:', lsErr);
    }

    logEvent('INSPECTION_ANSWER_RECOVERED', `Successfully recovered ${recoveredCount} answers for inspection [${inspectionId}] from [${candidate.sourceName}]`);

    return {
      success: true,
      message: `점검 답변 ${recoveredCount}건이 출처(${candidate.sourceName})로부터 성공적으로 복구되었습니다.`,
      backupId,
      recoveredCount,
      updatedRecord: mergedUpdatedRecord
    };

  } catch (err: any) {
    console.error(`[RECOVERY_EXECUTION_FAILED] Failed to execute recovery for ${inspectionId}:`, err);
    return {
      success: false,
      message: `복구 데이터 저장 중 오류 발생: ${err.message || err}`
    };
  }
}

/**
 * @function isLocalCacheStaleOrCorrupted
 * @description 로컬 캐시(IndexedDB 또는 localStorage)의 점검 데이터가 원격 Firestore 완료 원본 대비
 *              문항 수 누락, 답변 수 불일치, 또는 하위 버전으로 오염되었는지 판정합니다.
 */
export function isLocalCacheStaleOrCorrupted(localRecord: any, remoteRecord: any): boolean {
  if (!remoteRecord) return false;
  if (!localRecord) return true;

  const remoteAnswersCount = remoteRecord.answers ? Object.keys(remoteRecord.answers).length : 0;
  const remoteSnapshotCount = Array.isArray(remoteRecord.checklistSnapshot) ? remoteRecord.checklistSnapshot.length : 
    (Array.isArray(remoteRecord.questionSnapshot) ? remoteRecord.questionSnapshot.length : 0);
  const remoteItems = Array.isArray(remoteRecord.items) ? remoteRecord.items : [];
  const remoteItemsAnswered = remoteItems.filter((i: any) => normalizeValidAnswer(i?.selectedAnswer)).length;
  const remoteTotal = Math.max(remoteAnswersCount, remoteSnapshotCount, remoteItemsAnswered, remoteItems.length);

  const localItems = Array.isArray(localRecord.items) ? localRecord.items : [];
  const localItemsAnswered = localItems.filter((i: any) => normalizeValidAnswer(i?.selectedAnswer)).length;
  const localAnswersCount = localRecord.answers ? Object.keys(localRecord.answers).length : 0;
  const localSnapshotCount = Array.isArray(localRecord.checklistSnapshot) ? localRecord.checklistSnapshot.length : 0;
  const localTotal = Math.max(localItemsAnswered, localItems.length, localAnswersCount, localSnapshotCount);

  // 원격에 유의미한 문항/답변 원본(15건 이상)이 존재하는 반면, 로컬 캐시가 결손되었거나 8문항 이하인 경우 오염/구버전 판정
  if (remoteTotal > 15 && (localTotal <= 8 || localTotal < remoteTotal * 0.7 || (localItems.length > 0 && localItems.length < remoteTotal))) {
    console.warn(`[STALE_CACHE_DETECTED] Remote has ${remoteTotal} items/answers, but local only has ${localTotal}. Local is stale/corrupted.`);
    return true;
  }

  // 개정 차수(revisionNumber) 비교
  const remoteRev = Number(remoteRecord.revisionNumber || 1);
  const localRev = Number(localRecord.revisionNumber || 1);
  if (remoteRev > localRev) {
    return true;
  }

  return false;
}

/**
 * @function hydrateOrRecoverFullInspectionRecord
 * @description 점검표 사후보완 및 전체 수정 진입 시, Firestore 경량화 문서(items: [])를 수신하더라도
 *              checklistSnapshot + answers 원본을 안전하게 결합하여 143문항 등 실제 평가 전체를 온전하게 복원합니다.
 *              임의 평가 데이터를 생성하지 않으며 실제 원본 데이터만을 소스로 사용합니다.
 */
export async function hydrateOrRecoverFullInspectionRecord(
  db: any,
  inspectionId: string,
  fallbackRecord?: any
): Promise<InspectionRecord> {
  logFunctionCall('hydrateOrRecoverFullInspectionRecord', { inspectionId, fallbackId: fallbackRecord?.id });

  let record: any = null;
  let remoteRecord: any = null;

  // 1. 원격 Firestore에서 실제 점검 원본 조회 (READ-ONLY)
  if (db && inspectionId) {
    try {
      const docRef = doc(db as Firestore, 'inspections', inspectionId);
      const snap = await getDoc(docRef);
      if (snap.exists()) {
        remoteRecord = { id: snap.id, ...snap.data() };
      }
    } catch (e) {
      console.warn('[HydrateRecover] Firestore lookup error:', e);
    }
  }

  // 2. 브라우저 IndexedDB 로컬 캐시 조회
  let fromIdb: any = null;
  try {
    fromIdb = await loadFullRecordFromIndexedDB(inspectionId);
  } catch (e) {
    console.warn('[HydrateRecover] IndexedDB lookup error:', e);
  }

  // 3. Stale cache 검증: 로컬 캐시가 8문항 등으로 오염되었고 Firestore에 143답변 원본이 있다면 Firestore 우선 채택
  if (remoteRecord && fromIdb) {
    if (isLocalCacheStaleOrCorrupted(fromIdb, remoteRecord)) {
      console.log(`[HydrateRecover] Using Firestore source of truth for ${inspectionId} (IndexedDB cache is stale/corrupted).`);
      record = remoteRecord;
    } else {
      record = fromIdb;
    }
  } else if (remoteRecord) {
    record = remoteRecord;
  } else if (fromIdb) {
    record = fromIdb;
  }

  // 4. localStorage fallback
  if (!record) {
    try {
      const stored = localStorage.getItem(APP_CONFIG.STORAGE_KEYS.INPECTIONS);
      if (stored) {
        const parsed = JSON.parse(stored) as InspectionRecord[];
        const found = parsed.find(r => r.id === inspectionId);
        if (found) {
          record = found;
        }
      }
    } catch (e) {
      console.warn('[HydrateRecover] localStorage lookup error:', e);
    }
  }

  // 5. fallbackRecord 활용
  if (!record && fallbackRecord) {
    record = { ...fallbackRecord };
  }

  if (!record) {
    throw new Error(`[HydrateRecover] 점검 기록을 찾을 수 없습니다: ${inspectionId}`);
  }

  // 6. checklistSnapshot + answers로부터 Canonical full items 정밀 복원
  let items = resolveCanonicalInspectionItems(record);

  // 만약 현재 record에서 복원된 items가 0건이고 remoteRecord가 존재한다면 remoteRecord로부터 재시도
  if (items.length === 0 && remoteRecord) {
    items = resolveCanonicalInspectionItems(remoteRecord);
  }

  // 7. 정합 점수 산출
  const scoring = computeFullInspectionScoring({ ...record, items });
  const rawFinalScore = scoring.rawFinalScore ?? (record.finalScore !== undefined ? record.finalScore : scoring.earnedScore);
  const completeRecord: InspectionRecord = {
    ...record,
    items,
    itemScore: scoring.earnedScore,
    finalScore: rawFinalScore,
    normalizedScore: scoring.normalizedScore,
    finalGrade: scoring.gradeLabel || (scoring.finalGrade === 'excellent' ? '우수' : scoring.finalGrade === 'poor' ? '미흡' : '보통'),
    isLightweight: false,
    hasFullData: true
  };

  // 8. 오염된 IndexedDB 로컬 캐시를 올바르게 복원된 143문항 원본으로 안전 갱신
  if (items.length > 0) {
    try {
      await saveFullRecordToIndexedDB(completeRecord, 'synced');
    } catch (e) {
      console.warn('[HydrateRecover] Failed to cache to IndexedDB:', e);
    }
  }

  return completeRecord;
}

// 전역 디버그 진단 주입
if (typeof window !== 'undefined') {
  (window as any).diagnoseAllInspectionSources = diagnoseAllInspectionSources;
}


