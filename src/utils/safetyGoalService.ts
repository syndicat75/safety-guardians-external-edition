import { Firestore, doc, getDoc, getDocFromServer, getDocs, setDoc, collection, query, where, runTransaction } from 'firebase/firestore';
import { SafetyHealthGoalPlan, SafetyHealthGoal, SafetyHealthGoalHistory } from '../types';
import { runWithTimeout, isQuotaExceededError } from './firebase';
import { removeUndefinedDeep } from './firestoreSanitizer';
import { logFunctionCall, logEvent } from './logger';
import { getWorkplaceById, isHeadOfficeWorkplace } from '../data/workplaces';
import { SAFETY_GOALS_2026_SEED } from '../data/safetyHealthGoals2026';
import { calculateGoalStats, calculateOverallRate } from './safetyGoalCalculation';

const PLANS_COLLECTION = 'safety_health_goal_plans';
const HISTORIES_COLLECTION = 'safety_health_goal_histories';

/**
 * 제로 목표(zeroTarget)는 목표 정의상 targetValue가 항상 0이어야 합니다.
 * 레거시 문서에 10 등의 값이 남아 있어도 읽기/저장 시 0으로 정규화합니다.
 */
function normalizeZeroTargetGoal(goal: SafetyHealthGoal): SafetyHealthGoal {
  if (goal.calculationMethod !== 'zeroTarget' || goal.targetValue === 0) {
    return goal;
  }
  return { ...goal, targetValue: 0 };
}

function normalizeZeroTargetPlan(plan: SafetyHealthGoalPlan): SafetyHealthGoalPlan {
  return {
    ...plan,
    goals: (plan.goals || []).map(normalizeZeroTargetGoal)
  };
}

/**
 * 특정 사업장, 특정 연도의 안전보건목표 플랜을 가져옵니다.
 */
export async function getSafetyGoalPlan(
  db: Firestore,
  siteId: string,
  year: number
): Promise<SafetyHealthGoalPlan | null> {
  logFunctionCall('safetyGoalService.getSafetyGoalPlan', { siteId, year });
  const docId = `${siteId}_${year}`;
  const docRef = doc(db, PLANS_COLLECTION, docId);
  
  try {
    const snap = await runWithTimeout(getDoc(docRef), 3000);
    if (snap.exists()) {
      return normalizeZeroTargetPlan(snap.data() as SafetyHealthGoalPlan);
    }
    return null;
  } catch (err) {
    console.error('getSafetyGoalPlan failed:', err);
    throw err;
  }
}

/**
 * 특정 연도의 모든 사업장 안전보건목표 플랜을 조회합니다. (관리자 전체 현황 조회용)
 */
export async function getSafetyGoalPlansByYear(
  db: Firestore,
  year: number
): Promise<SafetyHealthGoalPlan[]> {
  logFunctionCall('safetyGoalService.getSafetyGoalPlansByYear', { year });
  const colRef = collection(db, PLANS_COLLECTION);
  const q = query(colRef, where('year', '==', year));
  
  try {
    const snap = await runWithTimeout(getDocs(q), 5000);
    const list: SafetyHealthGoalPlan[] = [];
    snap.forEach(d => {
      list.push(normalizeZeroTargetPlan(d.data() as SafetyHealthGoalPlan));
    });
    return list;
  } catch (err) {
    console.error('getSafetyGoalPlansByYear failed:', err);
    throw err;
  }
}

/**
 * 안전보건목표 플랜을 저장하고 변경이력을 기록합니다. (낙관적 락 낙인 및 updatedAt 비교 적용)
 */
export async function saveSafetyGoalPlan(
  db: Firestore,
  plan: SafetyHealthGoalPlan,
  actorUid: string,
  actorName: string,
  action: 'create' | 'update' | 'submit' | 'approve' | 'return' | 'close' | 'reopen' | 'revise',
  reason: string = '',
  allowHeadOfficeDirectApproval: boolean = false
): Promise<SafetyHealthGoalPlan> {
  logFunctionCall('safetyGoalService.saveSafetyGoalPlan', { siteId: plan.siteId, year: plan.year, action });
  const docId = `${plan.siteId}_${plan.year}`;
  const docRef = doc(db, PLANS_COLLECTION, docId);
  
  // 1. 기존 데이터 조회 및 버저닝/낙관적 락 검사
  let oldPlan: SafetyHealthGoalPlan | null = null;
  try {
    const snap = await runWithTimeout(action === 'revise' ? getDocFromServer(docRef) : getDoc(docRef), action === 'revise' ? 10000 : 2000);
    if (snap.exists()) {
      oldPlan = snap.data() as SafetyHealthGoalPlan;
    }
  } catch (e) {
    if (action === 'approve' || action === 'revise') throw new Error('서버 결재 상태 확인에 실패했습니다. 새로고침 후 다시 시도해 주세요.');
    console.warn('Optimistic locking check read timed out/failed. Proceeding with caution.', e);
  }

  if (oldPlan) {
    if (plan.version !== undefined && oldPlan.version !== undefined && oldPlan.version > plan.version) {
      throw new Error(`[CONCURRENCY_ERROR] 다른 사용자가 이미 해당 문서를 수정했습니다. 새로고침 후 다시 시도해주세요. (서버 버전: v${oldPlan.version}, 내 버전: v${plan.version})`);
    }
    // workflowStatus 변경 가능 여부 제어
    if (oldPlan.workflowStatus === 'closed' && action !== 'reopen' && action !== 'update') {
      throw new Error('해당 연도가 마감되어 수정이 불가합니다. 마감 해제 후 시도해 주세요.');
    }
  }

  if (action === 'revise') {
    if (!oldPlan || oldPlan.workflowStatus !== 'approved') {
      throw new Error('최종승인된 목표만 수정 잠금을 해제할 수 있습니다.');
    }
    if (oldPlan.version !== plan.version || oldPlan.updatedAt !== plan.updatedAt) {
      throw new Error('서버 목표가 변경되었습니다. 새로고침 후 다시 시도해 주세요.');
    }
    if (!reason.trim()) throw new Error('수정 사유를 입력해 주세요.');
    // Use the confirmed server snapshot, not unsaved local edits, to preserve the approved version.
    plan = oldPlan;
  }

  if (action === 'approve') {
    const direct = allowHeadOfficeDirectApproval &&
      isHeadOfficeWorkplace(getWorkplaceById(plan.siteId)) &&
      (oldPlan?.workflowStatus === 'draft' || oldPlan?.workflowStatus === 'returned');
    if (!oldPlan || (oldPlan.workflowStatus !== 'submitted' && !direct)) {
      throw new Error('승인 가능한 결재 상태가 아닙니다. 새로고침 후 확인해 주세요.');
    }
    if (direct && (!plan.goals?.length || plan.goals.some(g => !g.goalText?.trim()) ||
        plan.goals.reduce((sum, g) => sum + (g.weight || 0), 0) !== 100)) {
      throw new Error('본사 목표명과 가중치 합계 100%를 확인해 주세요.');
    }
  }

  // 2. 가용 월별 데이터를 실시간 집계하여 실적 및 달성률 재계산
  const updatedGoals = plan.goals.map(g => {
    const normalizedGoal = normalizeZeroTargetGoal(g);
    const stats = calculateGoalStats(normalizedGoal);
    return {
      ...normalizedGoal,
      annualActualValue: stats.annualActualValue,
      achievementRate: stats.achievementRate,
      progressStatus: stats.progressStatus
    };
  });

  const overall = calculateOverallRate(updatedGoals);

  const newVersion = (oldPlan?.version || 0) + 1;
  const nowStr = new Date().toISOString();

  // 3. 플랜 객체 업데이트 및 완성
  const updatedPlan: SafetyHealthGoalPlan = {
    ...plan,
    goals: updatedGoals,
    overallAchievementRate: overall.overallRate,
    totalGoalCount: updatedGoals.length,
    updatedAt: nowStr,
    updatedByUid: actorUid,
    updatedByName: actorName,
    version: newVersion
  };

  // workflowStatus 타임스탬프 및 주체 기록
  if (action === 'submit') {
    updatedPlan.workflowStatus = 'submitted';
    updatedPlan.submittedAt = nowStr;
    updatedPlan.submittedByUid = actorUid;
    updatedPlan.submittedByName = actorName;
  } else if (action === 'approve') {
    updatedPlan.workflowStatus = 'approved';
    updatedPlan.approvedAt = nowStr;
    updatedPlan.approvedByUid = actorUid;
    updatedPlan.approvedByName = actorName;
  } else if (action === 'revise') {
    updatedPlan.workflowStatus = 'returned';
    updatedPlan.returnedAt = nowStr;
    updatedPlan.returnedByUid = actorUid;
    updatedPlan.returnReason = '승인 후 수정: ' + reason.trim();
    updatedPlan.approvedAt = null;
    updatedPlan.approvedByUid = null;
    updatedPlan.approvedByName = null;
  } else if (action === 'return') {
    updatedPlan.workflowStatus = 'returned';
    updatedPlan.returnedAt = nowStr;
    updatedPlan.returnedByUid = actorUid;
    updatedPlan.returnReason = reason || '반려 사유 미기재';
  } else if (action === 'close') {
    updatedPlan.workflowStatus = 'closed';
    updatedPlan.closedAt = nowStr;
    updatedPlan.closedByUid = actorUid;
    updatedPlan.closedByName = actorName;
  } else if (action === 'reopen') {
    updatedPlan.workflowStatus = 'approved'; // 마감 해제 시 approved 상태로 복원
    updatedPlan.closedAt = null;
    updatedPlan.closedByUid = null;
    updatedPlan.closedByName = null;
  }

  // Firestore 저장 실행
  try {
    const cleanedPayload = removeUndefinedDeep(updatedPlan);
    if (action !== 'approve' && action !== 'revise') await runWithTimeout(setDoc(docRef, cleanedPayload), 3000);
    
    // 4. 이력 남기기
    const historyId = `HIST_${plan.siteId}_${plan.year}_${Date.now()}`;
    const historyRef = doc(db, HISTORIES_COLLECTION, historyId);
    const history: SafetyHealthGoalHistory = {
      id: historyId,
      siteId: plan.siteId,
      siteName: plan.siteName,
      year: plan.year,
      goalPlanId: docId,
      action: action.toUpperCase(),
      before: oldPlan ? oldPlan : null,
      after: cleanedPayload,
      changedAt: nowStr,
      changedByUid: actorUid,
      changedByName: actorName,
      reason: reason || null
    };

    if (action === 'approve' || action === 'revise') {
      // Approval and revision unlocks preserve the complete preceding version atomically.
      await runTransaction(db, async tx => {
        const snap = await tx.get(docRef);
        const live = snap.data() as SafetyHealthGoalPlan | undefined;
        if (!live || !oldPlan || live.version !== oldPlan.version ||
            live.workflowStatus !== oldPlan.workflowStatus || live.updatedAt !== oldPlan.updatedAt) {
          throw new Error('결재 상태가 변경되었습니다. 새로고침 후 다시 시도해 주세요.');
        }
        tx.set(docRef, cleanedPayload);
        tx.set(historyRef, removeUndefinedDeep(history));
      });
    } else {
      await runWithTimeout(setDoc(historyRef, removeUndefinedDeep(history)), 2000);
    }
    logEvent('SAFETY_GOAL_SAVE_SUCCESS', `Successfully saved safety goal plan for ${plan.siteName} with action: ${action}`);
    
    return updatedPlan;
  } catch (err: any) {
    console.error('saveSafetyGoalPlan failed:', err);
    if (isQuotaExceededError(err)) {
      throw new Error('[QUOTA_EXCEEDED] Firestore 할당량이 만료되었거나 스토리지가 가득 찼습니다. 잠시 후 시도하세요.');
    }
    throw err;
  }
}

/**
 * 2026년 안전보건목표 초기 데이터를 Seeding 합니다.
 */
export async function runDataMigration(
  db: Firestore,
  actorUid: string,
  actorName: string,
  forceReplace: boolean = false
): Promise<{
  success: boolean;
  migratedCount: number;
  message: string;
  skippedCount: number;
  replacedCount: number;
}> {
  logFunctionCall('safetyGoalService.runDataMigration', { forceReplace });
  const keys = Object.keys(SAFETY_GOALS_2026_SEED);
  let migratedCount = 0;
  let skippedCount = 0;
  let replacedCount = 0;
  
  try {
    for (const siteId of keys) {
      const seed = SAFETY_GOALS_2026_SEED[siteId];
      const docId = `${siteId}_2026`;
      const docRef = doc(db, PLANS_COLLECTION, docId);
      
      const existsSnap = await runWithTimeout(getDoc(docRef), 2000);
      const docExists = existsSnap.exists();

      if (docExists && !forceReplace) {
        skippedCount++;
        continue;
      }

      // 목표별 1~12월 초기 월별배열 생성
      const initialMonthlyResults = Array.from({ length: 12 }, (_, i) => ({
        month: i + 1,
        planValue: null,
        actualValue: null,
        planText: '',
        actualText: '',
        progressNote: '',
        evidenceName: '',
        evidenceUrl: '',
        updatedAt: null,
        updatedByUid: null
      }));

      const newGoals: SafetyHealthGoal[] = seed.goals.map((g, idx) => {
        const goalItem: SafetyHealthGoal = {
          id: `goal_${idx + 1}`,
          order: g.order,
          goalText: g.goalText,
          detailedTasks: [],
          metricName: g.metricName,
          unit: g.unit,
          targetValue: g.targetValue,
          calculationMethod: g.calculationMethod,
          weight: g.weight,
          startMonth: 1,
          endMonth: 12,
          monthlyResults: JSON.parse(JSON.stringify(initialMonthlyResults)),
          annualActualValue: 0,
          achievementRate: 0,
          progressStatus: '미작성',
          remarks: ''
        };
        const stats = calculateGoalStats(goalItem);
        goalItem.annualActualValue = stats.annualActualValue;
        goalItem.achievementRate = stats.achievementRate;
        goalItem.progressStatus = stats.progressStatus;
        return goalItem;
      });

      const overall = calculateOverallRate(newGoals);

      const plan: SafetyHealthGoalPlan = {
        id: docId,
        siteId,
        siteName: seed.name.replace(/^\d+\s+/, ''), // "1 제1사업장" -> "제1사업장"
        year: 2026,
        workflowStatus: 'draft',
        goals: newGoals,
        overallAchievementRate: overall.overallRate,
        totalGoalCount: newGoals.length,
        approvedAt: null,
        approvedByUid: null,
        submittedAt: null,
        submittedByUid: null,
        returnedAt: null,
        returnReason: null,
        closedAt: null,
        closedByUid: null,
        createdAt: new Date().toISOString(),
        createdByUid: actorUid,
        createdByName: actorName,
        updatedAt: new Date().toISOString(),
        updatedByUid: actorUid,
        updatedByName: actorName,
        version: 1
      };

      await runWithTimeout(setDoc(docRef, removeUndefinedDeep(plan)), 2000);
      
      if (docExists) {
        replacedCount++;
      } else {
        migratedCount++;
      }
    }

    // 마이그레이션 실행 여부 기록
    const migrationDocRef = doc(db, 'system_migrations', 'safety_goal_seed_2026_v1');
    await runWithTimeout(setDoc(migrationDocRef, {
      completedAt: new Date().toISOString(),
      completedBy: actorUid,
      completedByName: actorName,
      migratedCount,
      skippedCount,
      replacedCount
    }), 2000);

    return {
      success: true,
      migratedCount: migratedCount + replacedCount,
      skippedCount,
      replacedCount,
      message: `2026년도 초기자료 동기화 완료: 신규 등록 ${migratedCount}건, 덮어쓰기 교체 ${replacedCount}건, 기 존재로 인한 건너뜀 ${skippedCount}건.`
    };
  } catch (err: any) {
    console.error('runDataMigration failed:', err);
    return {
      success: false,
      migratedCount: 0,
      skippedCount,
      replacedCount,
      message: `초기 동기화 중 오류 발생: ${err.message || String(err)}`
    };
  }
}

/**
 * 전년도 목표 복사 및 신규 연도 생성
 */
export async function copyPreviousYearGoals(
  db: Firestore,
  siteId: string,
  siteName: string,
  sourceYear: number,
  targetYear: number,
  actorUid: string,
  actorName: string,
  copyPlans: boolean = true
): Promise<SafetyHealthGoalPlan> {
  logFunctionCall('safetyGoalService.copyPreviousYearGoals', { siteId, sourceYear, targetYear, copyPlans });
  
  // 1. 타겟 연도 존재여부 검사
  const targetId = `${siteId}_${targetYear}`;
  const targetDocRef = doc(db, PLANS_COLLECTION, targetId);
  const targetSnap = await runWithTimeout(getDoc(targetDocRef), 2000);
  
  if (targetSnap.exists()) {
    throw new Error(`[DUPLICATE_ERROR] ${targetYear}년도 안전보건목표 플랜이 이미 존재합니다.`);
  }

  // 2. 소스 연도 조회
  const sourceId = `${siteId}_${sourceYear}`;
  const sourceDocRef = doc(db, PLANS_COLLECTION, sourceId);
  const sourceSnap = await runWithTimeout(getDoc(sourceDocRef), 2000);

  let sourceGoals: SafetyHealthGoal[] = [];

  if (sourceSnap.exists()) {
    const sourcePlan = sourceSnap.data() as SafetyHealthGoalPlan;
    
    // 월별 실적과 달성률 등은 리셋하고 복사
    sourceGoals = sourcePlan.goals.map(g => {
      const resetMonthlyResults = (g.monthlyResults || []).map(r => ({
        ...r,
        planValue: copyPlans ? r.planValue : null,
        actualValue: null,
        planText: copyPlans ? r.planText : '',
        actualText: '',
        progressNote: '',
        evidenceName: '',
        evidenceUrl: '',
        updatedAt: null,
        updatedByUid: null
      }));

      const freshGoal: SafetyHealthGoal = normalizeZeroTargetGoal({
        ...g,
        monthlyResults: resetMonthlyResults,
        annualActualValue: 0,
        achievementRate: 0,
        progressStatus: '계획수립'
      });

      const stats = calculateGoalStats(freshGoal);
      freshGoal.annualActualValue = stats.annualActualValue;
      freshGoal.achievementRate = stats.achievementRate;
      freshGoal.progressStatus = stats.progressStatus;

      return freshGoal;
    });
  } else {
    // 소스 연도가 없으면 2026 SEED에 매핑된 기본 목표가 있는지 검사하여 활용
    const seed = SAFETY_GOALS_2026_SEED[siteId];
    if (seed) {
      const initialMonthlyResults = Array.from({ length: 12 }, (_, i) => ({
        month: i + 1,
        planValue: null,
        actualValue: null,
        planText: '',
        actualText: '',
        progressNote: '',
        evidenceName: '',
        evidenceUrl: '',
        updatedAt: null,
        updatedByUid: null
      }));

      sourceGoals = seed.goals.map((g, idx) => {
        const goalItem: SafetyHealthGoal = {
          id: `goal_${idx + 1}`,
          order: g.order,
          goalText: g.goalText,
          detailedTasks: [],
          metricName: g.metricName,
          unit: g.unit,
          targetValue: g.targetValue,
          calculationMethod: g.calculationMethod,
          weight: g.weight,
          startMonth: 1,
          endMonth: 12,
          monthlyResults: JSON.parse(JSON.stringify(initialMonthlyResults)),
          annualActualValue: 0,
          achievementRate: 0,
          progressStatus: '미작성',
          remarks: ''
        };
        const stats = calculateGoalStats(goalItem);
        goalItem.annualActualValue = stats.annualActualValue;
        goalItem.achievementRate = stats.achievementRate;
        goalItem.progressStatus = stats.progressStatus;
        return goalItem;
      });
    } else {
      throw new Error(`${sourceYear}년도 이전 실적 자료 및 안전보건목표가 없으며, 기본 초기 목표 템플릿도 존재하지 않습니다.`);
    }
  }

  const overall = calculateOverallRate(sourceGoals);

  const plan: SafetyHealthGoalPlan = {
    id: targetId,
    siteId,
    siteName,
    year: targetYear,
    workflowStatus: 'draft',
    goals: sourceGoals,
    overallAchievementRate: overall.overallRate,
    totalGoalCount: sourceGoals.length,
    approvedAt: null,
    approvedByUid: null,
    submittedAt: null,
    submittedByUid: null,
    returnedAt: null,
    returnReason: null,
    closedAt: null,
    closedByUid: null,
    createdAt: new Date().toISOString(),
    createdByUid: actorUid,
    createdByName: actorName,
    updatedAt: new Date().toISOString(),
    updatedByUid: actorUid,
    updatedByName: actorName,
    version: 1
  };

  await runWithTimeout(setDoc(targetDocRef, removeUndefinedDeep(plan)), 3000);

  // 이력 남기기
  const historyId = `HIST_${siteId}_${targetYear}_COPY_${Date.now()}`;
  const historyRef = doc(db, HISTORIES_COLLECTION, historyId);
  const history: SafetyHealthGoalHistory = {
    id: historyId,
    siteId,
    siteName,
    year: targetYear,
    goalPlanId: targetId,
    action: 'COPY_PAST_GOALS',
    before: null,
    after: plan,
    changedAt: new Date().toISOString(),
    changedByUid: actorUid,
    changedByName: actorName,
    reason: `${sourceYear}년도 목표로부터 복사하여 ${targetYear}년도 계획 생성 (계획 복사 여부: ${copyPlans})`
  };
  await runWithTimeout(setDoc(historyRef, removeUndefinedDeep(history)), 2000);

  return plan;
}
