/**
 * @file repairSnapshot.ts
 * @description 복구 작업 전 원본 데이터 스냅샷 저장 및 복구 감사 로그 생성 유틸리티
 */

import { doc, setDoc, serverTimestamp } from 'firebase/firestore';
import { db } from '../../../utils/firebase';
import { IntegrityIssue, IntegrityRepairLog, IntegrityRepairSnapshot } from '../types';

/**
 * 복구 실행 전 원본 문서 복사본 스냅샷을 생성하여 `integrity_repair_snapshots` 에 원자적 저장합니다.
 */
export async function createPreRepairSnapshot(
  issue: IntegrityIssue,
  beforeData: Record<string, any>,
  repairJobId: string,
  user: { uid: string; name: string }
): Promise<IntegrityRepairSnapshot> {
  const snapshotId = `snap_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
  const snapshotRef = doc(db, 'integrity_repair_snapshots', snapshotId);

  const snapshot: IntegrityRepairSnapshot = {
    id: snapshotId,
    repairJobId,
    issueId: issue.id,
    sourceCollection: issue.sourceCollection,
    sourceDocumentId: issue.sourceDocumentId,
    beforeData,
    repairType: issue.issueType,
    createdAt: new Date().toISOString(),
    createdByUid: user.uid,
    createdByName: user.name,
  };

  await setDoc(snapshotRef, {
    ...snapshot,
    serverCreatedAt: serverTimestamp(),
  });

  return snapshot;
}

/**
 * 복구 결과 감사 로그를 `integrity_repair_logs` 에 기록합니다.
 */
export async function recordRepairAuditLog(
  issue: IntegrityIssue,
  repairJobId: string,
  snapshotId: string | undefined,
  changedFields: Record<string, any>,
  beforeSummary: string,
  afterSummary: string,
  user: { uid: string; name: string },
  result: "success" | "failed",
  error?: { code?: string; message?: string }
): Promise<IntegrityRepairLog> {
  const logId = `log_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
  const logRef = doc(db, 'integrity_repair_logs', logId);

  const repairLog: IntegrityRepairLog = {
    id: logId,
    repairJobId,
    issueId: issue.id,
    issueType: issue.issueType,
    sourceCollection: issue.sourceCollection,
    sourceDocumentId: issue.sourceDocumentId,
    workplaceId: issue.workplaceId,
    workplaceName: issue.workplaceName,
    quarterKey: issue.quarterKey,
    action: `REPAIR_APPLIED_${issue.issueType}`,
    changedFields,
    beforeSummary,
    afterSummary,
    snapshotId,
    performedByUid: user.uid,
    performedByName: user.name,
    performedAt: new Date().toISOString(),
    result,
    errorCode: error?.code,
    errorMessage: error?.message,
  };

  await setDoc(logRef, {
    ...repairLog,
    serverPerformedAt: serverTimestamp(),
  });

  return repairLog;
}
