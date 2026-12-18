/**
 * @file noticeMigration.ts
 * @description Firestore 'notices', 'notice_tasks', 'notice_histories' 문서의 레거시 부서명("본사 안전보건팀")을
 *              신규 공식 부서명("본사 안전보건팀")으로 정밀 업데이트하는 1회성 마이그레이션 유틸리티입니다.
 */

import { db } from './firebase';
import {
  collection,
  getDocs,
  doc,
  getDoc,
  setDoc,
  writeBatch
} from 'firebase/firestore';
import { logFunctionCall, logEvent } from './logger';
import { HEAD_OFFICE_ORGANIZATION } from '../config/organizationConfig';

export interface NoticeDepartmentMigrationResult {
  migrationId: string;
  success: boolean;
  totalChecked: number;
  updatedCount: number;
  skippedCount: number;
  errorCount: number;
  executor: string;
  executedAt: string;
  message: string;
}

/**
 * @function runNoticeDepartmentMigration
 * @description Firestore 내 구조화된 부서명 필드("본사 안전보건팀")를 "본사 안전보건팀"으로 일괄 변환합니다.
 * @param {string} executorName - 마이그레이션을 실행하는 관리자 성명
 * @param {boolean} [forceRun=false] - 이미 완료된 경우에도 재실행 여부
 */
export async function runNoticeDepartmentMigration(
  executorName: string = '관리자',
  forceRun: boolean = false
): Promise<NoticeDepartmentMigrationResult> {
  logFunctionCall('runNoticeDepartmentMigration', { executorName, forceRun });

  const migrationId = 'rename_head_office_safety_department_to_improvement_team_v1';
  const migrationRef = doc(db, 'system_migrations', migrationId);

  const nowStr = new Date().toISOString();

  try {
    if (!forceRun) {
      const snap = await getDoc(migrationRef);
      if (snap.exists() && snap.data()?.status === 'completed') {
        const data = snap.data();
        logEvent('MIGRATION_SKIPPED', `Migration ${migrationId} already completed.`);
        return {
          migrationId,
          success: true,
          totalChecked: data.totalChecked || 0,
          updatedCount: data.updatedCount || 0,
          skippedCount: data.skippedCount || 0,
          errorCount: 0,
          executor: data.executor || executorName,
          executedAt: data.executedAt || nowStr,
          message: '이미 마이그레이션이 성공적으로 완료되었습니다.'
        };
      }
    }

    let totalChecked = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    let errorCount = 0;

    const targetCollections = ['notices', 'notice_tasks', 'notice_histories'];
    const targetOldNames = ['본사안전보건팀', '본사 안전 보건팀', '안전보건팀'];
    const newDeptName = HEAD_OFFICE_ORGANIZATION.safetyDepartmentName; // '본사 안전보건팀'

    let batch = writeBatch(db);
    let operationCount = 0;

    for (const colName of targetCollections) {
      try {
        const colRef = collection(db, colName);
        const colSnap = await getDocs(colRef);

        for (const docSnap of colSnap.docs) {
          totalChecked++;
          const data = docSnap.data();
          const currentDept = typeof data.department === 'string' ? data.department.trim() : '';

          if (targetOldNames.includes(currentDept)) {
            batch.update(docSnap.ref, {
              department: newDeptName,
              departmentMigratedAt: nowStr,
              departmentMigrationId: migrationId
            });
            operationCount++;
            updatedCount++;

            if (operationCount >= 400) {
              await batch.commit();
              batch = writeBatch(db);
              operationCount = 0;
            }
          } else {
            skippedCount++;
          }
        }
      } catch (colErr) {
        console.error(`Error querying collection ${colName} during migration:`, colErr);
        errorCount++;
      }
    }

    if (operationCount > 0) {
      await batch.commit();
    }

    const resultDoc = {
      id: migrationId,
      status: 'completed',
      totalChecked,
      updatedCount,
      skippedCount,
      errorCount,
      executor: executorName,
      executedAt: nowStr,
      targetOldNames,
      newDeptName
    };

    await setDoc(migrationRef, resultDoc, { merge: true });
    logEvent('MIGRATION_COMPLETED', `Migration ${migrationId} completed. Updated: ${updatedCount}`);

    return {
      migrationId,
      success: true,
      totalChecked,
      updatedCount,
      skippedCount,
      errorCount,
      executor: executorName,
      executedAt: nowStr,
      message: `마이그레이션 완료: 총 ${totalChecked}개 중 ${updatedCount}개 문서의 부서명이 '${newDeptName}'(으)로 업데이트 되었습니다.`
    };
  } catch (err: any) {
    console.error('Notice department migration failed:', err);
    return {
      migrationId,
      success: false,
      totalChecked: 0,
      updatedCount: 0,
      skippedCount: 0,
      errorCount: 1,
      executor: executorName,
      executedAt: nowStr,
      message: `마이그레이션 도중 오류 발생: ${err.message || err}`
    };
  }
}
