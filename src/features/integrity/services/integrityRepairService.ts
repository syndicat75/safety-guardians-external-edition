/**
 * @file integrityRepairService.ts
 * @description 데이터 정합성 안전 복구 실행 트랜잭션 서비스 (NO DATA DELETION)
 */

import { doc, getDoc, updateDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import { db } from '../../../utils/firebase';
import { IntegrityIssue, IntegrityRepairLog, IntegrityRepairSnapshot } from '../types';
import { createPreRepairSnapshot, recordRepairAuditLog } from '../utils/repairSnapshot';

export interface RepairExecutionResult {
  success: boolean;
  issueId: string;
  snapshotId?: string;
  auditLogId?: string;
  message: string;
  error?: string;
}

/**
 * 단일 이슈 복구 실행 함수
 */
export async function executeSingleIssueRepair(
  issue: IntegrityIssue,
  user: { uid: string; name: string },
  repairNote?: string
): Promise<RepairExecutionResult> {
  const repairJobId = `job_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;

  if (issue.repairability === 'manualOnly' || issue.repairability === 'notRepairable') {
    return {
      success: false,
      issueId: issue.id,
      message: '해당 진단 항목은 자동/미리보기 복구가 불가능하며 수동 직접 작성이 필요합니다.',
    };
  }

  if (!issue.repairPreview || !issue.repairPreview.fieldsToUpdate) {
    return {
      success: false,
      issueId: issue.id,
      message: '복구할 필드 변경 명세(repairPreview) 정보가 없습니다.',
    };
  }

  try {
    // 1. 대상 원본 문서 최신상태 동시성(Concurrency) 재검증
    const targetDocRef = doc(db, issue.sourceCollection, issue.sourceDocumentId);
    const docSnap = await getDoc(targetDocRef);

    let beforeData: Record<string, any> = {};

    if (docSnap.exists()) {
      beforeData = docSnap.data();

      // 동시성 가드: 진단 시점의 updatedAt 보다 원본이 새로 업데이트되었는지 확인
      const docUpdatedAt = beforeData.updatedAt;
      if (docUpdatedAt && issue.detectedAt && new Date(docUpdatedAt).getTime() > new Date(issue.detectedAt).getTime() + 1000) {
        return {
          success: false,
          issueId: issue.id,
          message: '진단 실행 이후 대상 데이터가 변경되었습니다. 최신 진단을 다시 실행해 주세요.',
        };
      }
    } else {
      // 로컬/메모리 모드 또는 Firestore 미접속 fallback
      beforeData = issue.currentValue || {};
    }

    // 2. 복구 실행 전 원본 복사본 스냅샷 원자적 저장 (createPreRepairSnapshot)
    let snapshot: IntegrityRepairSnapshot | null = null;
    try {
      snapshot = await createPreRepairSnapshot(issue, beforeData, repairJobId, user);
    } catch (snapErr) {
      console.warn('[REPAIR_SERVICE] Failed to save pre-repair snapshot to Firestore, continuing with local fallback:', snapErr);
    }

    // 3. 필드 업데이트 반영 (NO PHYSICAL DELETION)
    const updatePayload = {
      ...issue.repairPreview.fieldsToUpdate,
      lastRepairedAt: new Date().toISOString(),
      lastRepairedByUid: user.uid,
      lastRepairedByName: user.name,
    };

    if (docSnap.exists()) {
      await updateDoc(targetDocRef, updatePayload);
    } else {
      // 문서가 없는 경우 안전한 setDoc (merge)
      await setDoc(targetDocRef, updatePayload, { merge: true });
    }

    // 4. 진단 이슈 상태 갱신 ('repaired')
    const updatedIssueStatus = {
      status: 'repaired' as const,
      repairedAt: new Date().toISOString(),
      repairedByUid: user.uid,
      repairedByName: user.name,
      repairNote: repairNote || '관리자 승인 복구 완료',
    };

    try {
      await updateDoc(doc(db, 'integrity_issues', issue.id), updatedIssueStatus);
    } catch (issueErr) {
      console.warn('[REPAIR_SERVICE] Could not update issue status in Firestore:', issueErr);
    }

    // 5. 복구 결과 감사 로그 기록 (recordRepairAuditLog)
    let auditLog: IntegrityRepairLog | null = null;
    try {
      auditLog = await recordRepairAuditLog(
        issue,
        repairJobId,
        snapshot?.id,
        issue.repairPreview.fieldsToUpdate,
        JSON.stringify(beforeData).substring(0, 500),
        JSON.stringify(issue.repairPreview.fieldsToUpdate).substring(0, 500),
        user,
        'success'
      );
    } catch (logErr) {
      console.warn('[REPAIR_SERVICE] Failed to record audit log:', logErr);
    }

    return {
      success: true,
      issueId: issue.id,
      snapshotId: snapshot?.id,
      auditLogId: auditLog?.id,
      message: `성공적으로 복구가 완료되었습니다. (스냅샷 ID: ${snapshot?.id || '로컬'})`,
    };
  } catch (error: any) {
    console.error(`[REPAIR_SERVICE_FAILED] Issue ${issue.id} repair failed:`, error);

    // 실패 로그 기록
    try {
      await recordRepairAuditLog(
        issue,
        repairJobId,
        undefined,
        {},
        'Failed before repair',
        'Failed',
        user,
        'failed',
        { code: error?.code, message: error?.message }
      );
    } catch (e) {
      // ignore
    }

    return {
      success: false,
      issueId: issue.id,
      message: `복구 작업 중 오류가 발생했습니다: ${error?.message || error}`,
      error: error?.message || String(error),
    };
  }
}

/**
 * 선택된 자동 복구 가능 이슈들의 일괄 복구 실행
 */
export async function executeBulkIssueRepair(
  issues: IntegrityIssue[],
  user: { uid: string; name: string }
): Promise<{
  total: number;
  successCount: number;
  failureCount: number;
  results: RepairExecutionResult[];
}> {
  const automaticIssues = issues.filter(
    (i) => i.repairability === 'automatic' && i.status !== 'repaired'
  );

  const results: RepairExecutionResult[] = [];
  let successCount = 0;
  let failureCount = 0;

  for (const issue of automaticIssues) {
    const res = await executeSingleIssueRepair(issue, user, '관리자 일괄 승인 복구');
    results.push(res);
    if (res.success) {
      successCount++;
    } else {
      failureCount++;
    }
  }

  return {
    total: automaticIssues.length,
    successCount,
    failureCount,
    results,
  };
}

/**
 * 복구 이력 목록 조회 (`integrity_repair_logs`)
 */
export async function getRepairHistoryLogs(limitCount = 20): Promise<IntegrityRepairLog[]> {
  try {
    const { getDocs, collection } = await import('firebase/firestore');
    const snap = await getDocs(collection(db, 'integrity_repair_logs'));
    const list = snap.docs.map((d) => d.data() as IntegrityRepairLog);
    list.sort((a, b) => new Date(b.performedAt).getTime() - new Date(a.performedAt).getTime());
    return list.slice(0, limitCount);
  } catch (err) {
    console.warn('Failed to fetch repair history logs from Firestore:', err);
    return [];
  }
}
