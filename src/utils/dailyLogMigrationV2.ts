/**
 * @file dailyLogMigrationV2.ts
 * @description 기존 업무일지의 인원 정보 스키마(v2) 마이그레이션 기능을 제공합니다.
 */

import { db } from './firebase';
import { 
  collection, 
  getDocs, 
  doc, 
  getDoc, 
  setDoc, 
  updateDoc 
} from 'firebase/firestore';

export interface MigrationResult {
  success: boolean;
  totalCount: number;
  migratedCount: number;
  message: string;
}

/**
 * 기존 safety_manager_daily_logs 컬렉션 문서를 순회하며 레거시 인원수 필드를 v2 스키마로 마이그레이션합니다.
 */
export async function runDailyLogWorkerCountMigrationV2(): Promise<MigrationResult> {
  const migrationId = 'daily_log_worker_count_schema_v2';
  const migRef = doc(db, 'system_migrations', migrationId);

  try {
    // 전체 로그 목록 로드
    const logsColRef = collection(db, 'safety_manager_daily_logs');
    const logsSnap = await getDocs(logsColRef);
    
    let migratedCount = 0;
    const totalCount = logsSnap.size;

    for (const logDoc of logsSnap.docs) {
      const data = logDoc.data();
      
      // 만약 regularWorkerCount가 명시적으로 존재하지 않는다면 마이그레이션 대상
      if (data.regularWorkerCount === undefined) {
        const employeeCount = typeof data.employeeCount === 'number' ? data.employeeCount : 0;
        const contractorCount = typeof data.contractorCount === 'number' ? data.contractorCount : 0;
        
        const regularWorkerCount = employeeCount;
        const contractWorkerCount = contractorCount;
        const mtTransportOperatorCount = 0;
        const totalWorkerCount = regularWorkerCount + contractWorkerCount;

        await updateDoc(logDoc.ref, {
          regularWorkerCount,
          contractWorkerCount,
          mtTransportOperatorCount,
          totalWorkerCount,
          employeeCount,
          contractorCount,
          migratedAt: new Date().toISOString(),
          migrationVersion: 'v2'
        });

        migratedCount++;
      }
    }

    // 마이그레이션 상태 기록 완료
    await setDoc(migRef, {
      id: migrationId,
      status: 'completed',
      migratedCount,
      totalCount,
      completedAt: new Date().toISOString()
    }, { merge: true });

    return {
      success: true,
      totalCount,
      migratedCount,
      message: `성공적으로 ${migratedCount}개의 업무일지 문서를 v2 스키마(상시/도급/MT운송)로 마이그레이션 완료하였습니다.`
    };
  } catch (error: any) {
    console.error('Failed to run daily log v2 migration:', error);
    return {
      success: false,
      totalCount: 0,
      migratedCount: 0,
      message: `마이그레이션 수행 중 실패했습니다: ${error?.message || error}`
    };
  }
}
