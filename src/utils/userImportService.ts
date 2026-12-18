import { doc, getDoc, writeBatch } from 'firebase/firestore';
import { db, auth } from './firebase';
import { normalizeUserAccountForSave, removeUndefinedDeep } from './firestoreSanitizer';
import { normalizeSafetyDutyRole } from '../constants/safetyDutyRoles';
import {
  ParsedUserImportRow,
  UserImportOptions,
  UserImportExecuteResult,
  UserImportBatchRecord,
  UserImportBatchItem
} from '../types/userImport';
import { logFunctionCall, logEvent } from './logger';

/**
 * 엑셀 일괄반영 데이터를 Firestore writeBatch 및 verification을 통해 실제 데이터베이스에 반영합니다.
 */
export async function executeUserExcelImport(
  rows: ParsedUserImportRow[],
  options: UserImportOptions,
  adminUser: { uid: string; name: string }
): Promise<UserImportExecuteResult> {
  logFunctionCall('userImportService.executeUserExcelImport', {
    totalRows: rows.length,
    options
  });

  const batchId = `import_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const selectedRows = rows.filter(r => r.isSelected);

  let updatedCount = 0;
  let createdCount = 0;
  let unchangedCount = 0;
  let skippedCount = rows.length - selectedRows.length;
  let failedCount = 0;

  const batchItems: UserImportBatchItem[] = [];
  const errors: Array<{ userId: string; rowNumber: number; message: string }> = [];
  const targetAccountIds: Array<{ accountId: string; expectedDutyRole: string }> = [];

  // 1. 배치 나누어 처리 준비 (배치당 최대 300건)
  const BATCH_SIZE = 300;
  const currentBatch = writeBatch(db);
  let opCount = 0;

  for (const row of selectedRows) {
    try {
      const accountId = row.matchedUser?.id || row.rawUserId;
      if (!accountId) {
        skippedCount++;
        continue;
      }

      const accountRef = doc(db, 'user_accounts', accountId);

      if (row.status === 'UPDATE' && row.matchedUser) {
        const u = row.matchedUser;
        const previousDutyRole = normalizeSafetyDutyRole(u.safetyDutyRole);
        const nextDutyRole = options.updateDutyRole
          ? normalizeSafetyDutyRole(row.parsedDutyRole)
          : previousDutyRole;

        const historyEntry = previousDutyRole !== nextDutyRole
          ? [
              ...(u.safetyDutyRoleHistory || []),
              {
                previousRole: previousDutyRole,
                newRole: nextDutyRole,
                updatedByUid: adminUser.uid,
                updatedByName: adminUser.name,
                updatedAt: new Date().toISOString()
              }
            ]
          : u.safetyDutyRoleHistory || [];

        const updatePayload: Record<string, any> = {
          updatedAt: new Date().toISOString(),
          updatedByUid: adminUser.uid,
          updatedByName: adminUser.name
        };

        if (options.updateDutyRole) {
          updatePayload.safetyDutyRole = nextDutyRole;
          updatePayload.safetyDutyRoleHistory = historyEntry;
        }

        if (options.updateEmail && row.parsedEmail) {
          updatePayload.email = row.parsedEmail;
          updatePayload.googleEmail = row.parsedEmail;
          updatePayload.authEmail = row.parsedEmail;
        }

        if (options.updateWorkplace && row.matchedSiteId) {
          updatePayload.siteId = row.matchedSiteId;
          updatePayload.siteName = row.matchedSiteName;
          updatePayload.workplaceId = row.matchedWorkplaceId;
          updatePayload.workplaceName = row.matchedWorkplaceName;
        }

        if (options.updateNamePosition) {
          updatePayload.name = row.parsedName;
          updatePayload.displayName = row.parsedName;
          updatePayload.position = row.parsedPosition;
        }

        const cleanPayload = removeUndefinedDeep(updatePayload);
        currentBatch.set(accountRef, cleanPayload, { merge: true });
        opCount++;

        // authUid 연결 계정 프로필 동기화
        if (u.authUid && u.role === 'site') {
          const userProfileRef = doc(db, 'users', u.authUid);
          const profilePayload: Record<string, any> = {
            updatedAt: new Date().toISOString()
          };
          if (options.updateDutyRole) profilePayload.safetyDutyRole = nextDutyRole;
          if (options.updateNamePosition) {
            profilePayload.name = row.parsedName;
            profilePayload.displayName = row.parsedName;
            profilePayload.position = row.parsedPosition;
          }
          if (options.updateWorkplace && row.matchedSiteId) {
            profilePayload.siteId = row.matchedSiteId;
            profilePayload.siteName = row.matchedSiteName;
          }

          currentBatch.set(userProfileRef, removeUndefinedDeep(profilePayload), { merge: true });
          opCount++;
        }

        updatedCount++;
        targetAccountIds.push({ accountId, expectedDutyRole: nextDutyRole });

        batchItems.push({
          id: accountId,
          batchId,
          userId: row.rawUserId,
          userName: row.parsedName,
          workplaceName: row.matchedSiteName || row.rawWorkplace,
          previousDutyRole,
          newDutyRole: nextDutyRole,
          previousEmail: u.email || u.googleEmail || '',
          newEmail: row.parsedEmail,
          matchMethod: row.matchMethod || 'USER_ID',
          status: 'UPDATED',
          updatedAt: new Date().toISOString()
        });

      } else if (row.status === 'CREATE_CANDIDATE' && options.createNewUsers) {
        const nextDutyRole = normalizeSafetyDutyRole(row.parsedDutyRole);
        const newUserPayload = removeUndefinedDeep({
          id: accountId,
          loginId: accountId,
          role: 'site',
          scope: 'workplace',
          safetyDutyRole: nextDutyRole,
          name: row.parsedName,
          displayName: row.parsedName,
          position: row.parsedPosition,
          email: row.parsedEmail,
          googleEmail: row.parsedEmail,
          authEmail: row.parsedEmail,
          siteId: row.matchedSiteId || '',
          siteName: row.matchedSiteName || '',
          workplaceId: row.matchedWorkplaceId || '',
          workplaceName: row.matchedWorkplaceName || '',
          isActive: true,
          authUid: null,
          authProvider: 'google',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          updatedByUid: adminUser.uid,
          updatedByName: adminUser.name
        });

        const normalizedNewUser = normalizeUserAccountForSave(newUserPayload);
        currentBatch.set(accountRef, normalizedNewUser, { merge: true });
        opCount++;

        createdCount++;
        targetAccountIds.push({ accountId, expectedDutyRole: nextDutyRole });

        batchItems.push({
          id: accountId,
          batchId,
          userId: row.rawUserId,
          userName: row.parsedName,
          workplaceName: row.matchedSiteName || row.rawWorkplace,
          previousDutyRole: '-',
          newDutyRole: nextDutyRole,
          previousEmail: '-',
          newEmail: row.parsedEmail,
          matchMethod: 'NONE',
          status: 'CREATED',
          updatedAt: new Date().toISOString()
        });

      } else if (row.status === 'NO_CHANGE') {
        unchangedCount++;
        batchItems.push({
          id: accountId,
          batchId,
          userId: row.rawUserId,
          userName: row.parsedName,
          workplaceName: row.matchedSiteName || row.rawWorkplace,
          previousDutyRole: row.parsedDutyRole,
          newDutyRole: row.parsedDutyRole,
          matchMethod: row.matchMethod || 'USER_ID',
          status: 'NO_CHANGE',
          updatedAt: new Date().toISOString()
        });
      } else {
        skippedCount++;
      }
    } catch (rowErr: any) {
      failedCount++;
      errors.push({
        userId: row.rawUserId,
        rowNumber: row.rowIndex,
        message: rowErr.message || '저장 처리 중 오류 발생'
      });
    }
  }

  // 2. 배치 저장 실행
  if (opCount > 0) {
    try {
      await currentBatch.commit();
      logEvent('USER_IMPORT', `Committed batch with ${opCount} Firestore operations.`);
    } catch (batchErr: any) {
      console.error('[USER_IMPORT_BATCH_COMMIT_FAILED]', batchErr);
      throw new Error(`Firestore 일괄 저장 중 오류가 발생했습니다: ${batchErr.message}`);
    }
  }

  // 3. Firestore 저장 결과 검증 (Verification)
  const failedVerificationAccounts: string[] = [];
  let verifiedCount = 0;

  for (const { accountId, expectedDutyRole } of targetAccountIds) {
    try {
      const snap = await getDoc(doc(db, 'user_accounts', accountId));
      if (snap.exists()) {
        const persistedRole = normalizeSafetyDutyRole(snap.data()?.safetyDutyRole);
        if (persistedRole === expectedDutyRole) {
          verifiedCount++;
        } else {
          failedVerificationAccounts.push(accountId);
          console.error('[USER_IMPORT_VERIFICATION_FAILED]', { accountId, expectedDutyRole, persistedRole });
        }
      } else {
        failedVerificationAccounts.push(accountId);
      }
    } catch (vErr) {
      failedVerificationAccounts.push(accountId);
    }
  }

  // 4. 일괄반영 이력(user_import_batches) 보존 기록 저장
  try {
    const batchRecord: UserImportBatchRecord = {
      id: batchId,
      fileName: '사업장 사용자계정.xlsx',
      totalRows: rows.length,
      matchedRows: selectedRows.length,
      updatedRows: updatedCount,
      createdRows: createdCount,
      unchangedRows: unchangedCount,
      skippedRows: skippedCount,
      errorRows: failedCount + failedVerificationAccounts.length,
      executedByUid: adminUser.uid,
      executedByName: adminUser.name,
      executedAt: new Date().toISOString(),
      status: failedVerificationAccounts.length === 0 ? 'completed' : 'partiallyFailed',
      options
    };

    const batchLogBatch = writeBatch(db);
    batchLogBatch.set(doc(db, 'user_import_batches', batchId), removeUndefinedDeep(batchRecord));

    batchItems.forEach(item => {
      const itemRef = doc(db, 'user_import_batches', batchId, 'items', item.id);
      batchLogBatch.set(itemRef, removeUndefinedDeep(item));
    });

    await batchLogBatch.commit();
    logEvent('USER_IMPORT', `Saved batch log ${batchId} with ${batchItems.length} items.`);
  } catch (logErr) {
    console.warn('[USER_IMPORT_LOG_SAVE_FAILED]', logErr);
  }

  return {
    batchId,
    success: failedVerificationAccounts.length === 0 && failedCount === 0,
    totalProcessed: selectedRows.length,
    updatedCount,
    createdCount,
    unchangedCount,
    skippedCount,
    failedCount,
    verifiedCount,
    failedVerificationAccounts,
    items: batchItems,
    errors
  };
}
