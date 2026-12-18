/**
 * @file accidentApproval.ts
 * @description 재해사고 결재 프로세스의 비즈니스 로직 및 상태 전이를 담당하는 공통 유틸리티 모듈입니다.
 *              사용자 관리에서 지정된 실재 사용자를 기반으로 결재선을 생성하며,
 *              일반재해(3단계) 및 중대재해(5단계) 결재 순차 제어, 검토자 검증, 서명 및 반려 회귀 로직을 처리합니다.
 */

import { 
  AccidentApprovalData, 
  AccidentApprovalStep, 
  WorkplaceStatus, 
  UserAccount, 
  IncidentApprovalRoleCode, 
  AccidentRecord 
} from '../types';
import { logFunctionCall } from './logger';
import { 
  getAllUsers, 
  getUniqueUsers, 
  getUserDisplayName, 
  getUserAccountId, 
  getUniqueUserKey,
  formatUserDisplayWithId,
  isGenericOrWorkplacePlaceholder 
} from './authHelper';
import { WORKPLACES } from '../data/workplaces';
import { projectAccountForSite } from './workplaceMemberships';

/**
 * 로컬 브라우저 영속성 스토리지에 전자서명 원형 데이터를 기입 보관합니다.
 */
export function saveLocalSignature(signatureId: string, base64Data: string): void {
  try {
    localStorage.setItem(`accident_sig_${signatureId}`, base64Data);
  } catch (e) {
    console.error('[LOCAL_SIG_SAVE_FAILED]', e);
  }
}

/**
 * 로컬 브라우저 영속성 스토리지로부터 특정 전자서명 원형 데이터를 인출 복원합니다.
 */
export function getLocalSignature(signatureId: string): string | null {
  try {
    return localStorage.getItem(`accident_sig_${signatureId}`);
  } catch (e) {
    return null;
  }
}

/**
 * 재해사고가 중대재해인지 여부를 확인합니다.
 * @description seriousAccidentStatus가 'yes'이거나, 사망(fatal), 30일이상 휴업, 또는 중대재해 등급일 경우 true
 */
export function isSeriousAccident(accidentRecord?: Partial<AccidentRecord>): boolean {
  if (!accidentRecord) return false;
  if (accidentRecord.seriousAccidentStatus === 'yes') return true;
  if (accidentRecord.absenceType === 'fatal') return true;
  if (accidentRecord.absenceType === 'lost_time_30_plus') return true;
  if (accidentRecord.severity === 'serious' || accidentRecord.severity === 'fatal') return true;
  return false;
}

/**
 * 사용자 소속 사업장과 대상 사업장 ID/명칭의 동등성을 판별합니다.
 */
export function isMatchWorkplace(userWorkplaceVal?: string, targetSiteId?: string): boolean {
  if (!userWorkplaceVal || !targetSiteId) return false;
  const normUser = String(userWorkplaceVal).trim();
  const normTarget = String(targetSiteId).trim();
  if (!normUser || !normTarget) return false;

  if (normUser === normTarget) return true;

  // 사업장 마스터 WORKPLACES 내 조회
  const targetWp = WORKPLACES.find(w => w.id === normTarget || w.name === normTarget || w.name.replace(/\s+/g, '') === normTarget.replace(/\s+/g, ''));
  const userWp = WORKPLACES.find(w => w.id === normUser || w.name === normUser || w.name.replace(/\s+/g, '') === normUser.replace(/\s+/g, ''));

  if (targetWp && userWp) {
    return targetWp.id === userWp.id;
  }
  if (targetWp && (targetWp.id === normUser || targetWp.name === normUser || targetWp.name.replace(/\s+/g, '') === normUser.replace(/\s+/g, ''))) {
    return true;
  }
  if (userWp && (userWp.id === normTarget || userWp.name === normTarget || userWp.name.replace(/\s+/g, '') === normTarget.replace(/\s+/g, ''))) {
    return true;
  }

  // 문자열 부분/정규화 일치
  const userClean = normUser.replace(/\[.*?\]/g, '').replace(/\s+/g, '');
  const targetClean = normTarget.replace(/\[.*?\]/g, '').replace(/\s+/g, '');
  return userClean.includes(targetClean) || targetClean.includes(userClean);
}

/**
 * 사용자 정보에서 명시적 또는 레거시 소속 사업장명 추출
 */
export function getUserWorkplaceName(user: UserAccount, fallbackSiteId?: string): string {
  if (!user) return fallbackSiteId || '본사';
  if (user.workplaceName) return user.workplaceName;
  if (user.siteName) return user.siteName;
  if (user.dept) return user.dept;
  
  const foundWp = WORKPLACES.find(w => w.id === user.workplaceId || w.id === user.siteId);
  if (foundWp) return foundWp.name;
  return fallbackSiteId || '본사';
}

/**
 * 단계별 결재 후보 사용자 목록을 추출합니다.
 */
export function getStepCandidates(
  stepOrder: 1 | 2 | 3 | 4 | 5,
  siteId: string,
  usersList?: UserAccount[]
): UserAccount[] {
  const rawUsers = usersList && usersList.length > 0 ? usersList : getAllUsers();
  const activeUsers = getUniqueUsers(rawUsers).filter(u => u.isActive !== false).map(u => stepOrder <= 2 ? projectAccountForSite(u, siteId) : u);

  return activeUsers.filter(user => {
    const assignment = user.incidentApprovalAssignment || (user.incidentApprovalAssignments && user.incidentApprovalAssignments[0]);
    
    if (stepOrder === 1) {
      // 1단계: 안전보건관리담당자
      if (assignment && assignment.isActive !== false && assignment.roles && assignment.roles.includes('SITE_INCIDENT_REVIEWER')) {
        const wpMatch = isMatchWorkplace(user.workplaceId, siteId) ||
                        isMatchWorkplace(user.siteId, siteId) ||
                        isMatchWorkplace(user.workplaceName, siteId) ||
                        isMatchWorkplace(user.siteName, siteId) ||
                        isMatchWorkplace(assignment.workplaceId, siteId) ||
                        isMatchWorkplace(assignment.workplaceName, siteId) ||
                        assignment.scope === 'all';
        if (wpMatch) return true;
      }
      // 2순위 기존 시스템 역할 fallback
      const userWp = user.workplaceId || user.siteId || user.workplaceName || user.siteName;
      if (isMatchWorkplace(userWp, siteId)) {
        if ((user.safetyDutyRole as string) === 'safetyHealthManager' || (user.role as string) === '안전보건관리담당자' || user.duty === '안전보건관리담당자') {
          return true;
        }
      }
      return false;
    }

    if (stepOrder === 2) {
      // 2단계: 안전보건총괄책임자
      if (assignment && assignment.isActive !== false && assignment.roles && assignment.roles.includes('SITE_INCIDENT_APPROVER')) {
        const wpMatch = isMatchWorkplace(user.workplaceId, siteId) ||
                        isMatchWorkplace(user.siteId, siteId) ||
                        isMatchWorkplace(user.workplaceName, siteId) ||
                        isMatchWorkplace(user.siteName, siteId) ||
                        isMatchWorkplace(assignment.workplaceId, siteId) ||
                        isMatchWorkplace(assignment.workplaceName, siteId) ||
                        assignment.scope === 'all';
        if (wpMatch) return true;
      }
      // 2순위 기존 시스템 역할 fallback
      const userWp = user.workplaceId || user.siteId || user.workplaceName || user.siteName;
      if (isMatchWorkplace(userWp, siteId)) {
        if ((user.safetyDutyRole as string) === 'generalManager' || (user.role as string) === '안전보건총괄책임자' || user.duty === '안전보건총괄책임자') {
          return true;
        }
      }
      return false;
    }

    if (stepOrder === 3) {
      // 3단계: 본사 접수담당자
      if (assignment && assignment.isActive !== false && assignment.roles && assignment.roles.includes('HQ_INCIDENT_RECEIVER')) {
        return true;
      }
      if ((user.safetyDutyRole as string) === 'safetyImprovementStaff' || user.duty === '안전보건팀 담당자' || (user.role as string) === '안전보건팀 담당자') {
        return true;
      }
      return false;
    }

    if (stepOrder === 4) {
      // 4단계: 본사 안전관리팀장
      if (assignment && assignment.isActive !== false && assignment.roles && assignment.roles.includes('HQ_SAFETY_MANAGER')) {
        return true;
      }
      if ((user.safetyDutyRole as string) === 'safetyImprovementTeamLeader' || user.duty === '안전보건팀장' || (user.role as string) === '안전보건팀장') {
        return true;
      }
      return false;
    }

    if (stepOrder === 5) {
      // 5단계: 담당임원
      if (assignment && assignment.isActive !== false && assignment.roles && assignment.roles.includes('HQ_EXECUTIVE_APPROVER')) {
        return true;
      }
      if ((user.safetyDutyRole as string) === 'responsibleExecutive' || (user.role as string) === 'officer' || user.duty === '담당임원' || (user.role as string) === '담당임원') {
        return true;
      }
      return false;
    }

    return false;
  });
}

/**
 * 후보 목록에서 단일 결재자를 자동 판별 선택합니다.
 */
export function resolveCandidateFromList(candidates: UserAccount[]): {
  selectedUser: UserAccount | null;
  reason: string;
  isPrimary: boolean;
} {
  if (!candidates || candidates.length === 0) {
    return { selectedUser: null, reason: 'unassigned', isPrimary: false };
  }

  if (candidates.length === 1) {
    return { selectedUser: candidates[0], reason: 'single_candidate', isPrimary: true };
  }

  // 복수 후보: 주 결재자(isPrimary) 플래그 유저 탐색
  const primaries = candidates.filter(u => {
    const assignment = u.incidentApprovalAssignment || (u.incidentApprovalAssignments && u.incidentApprovalAssignments[0]);
    return u.isPrimary === true || (assignment && assignment.isPrimary === true);
  });

  if (primaries.length === 1) {
    return { selectedUser: primaries[0], reason: 'primary_selected', isPrimary: true };
  }

  if (primaries.length > 1) {
    return { selectedUser: null, reason: 'multiple_primaries', isPrimary: false };
  }

  return { selectedUser: null, reason: 'multiple_candidates_no_primary', isPrimary: false };
}

export interface ApprovalResolvedUserInfo {
  id: string;
  name: string;
  position: string;
  dept: string;
  accountId: string;
  isPrimary?: boolean;
}

/**
 * 사업장 ID 및 활성 사용자 목록에서 5개 단계별 결재 담당자 실재 사용자를 자동 조율 인출합니다.
 */
export function getWorkplaceApprovalLine(
  siteId: string,
  usersList?: UserAccount[]
): {
  siteSafetyManager: ApprovalResolvedUserInfo | null;
  siteGeneralSafetyManager: ApprovalResolvedUserInfo | null;
  safetyImprovementStaff: ApprovalResolvedUserInfo | null;
  safetyImprovementTeamLeader: ApprovalResolvedUserInfo | null;
  responsibleExecutive: ApprovalResolvedUserInfo | null;
  unresolvedReasons: string[];
} {
  logFunctionCall('accidentApproval.getWorkplaceApprovalLine', { siteId });

  const rawUsers = usersList && usersList.length > 0 ? usersList : getAllUsers();
  const activeUsers = getUniqueUsers(rawUsers).filter(u => u.isActive !== false);

  const step1Candidates = getStepCandidates(1, siteId, activeUsers);
  const step2Candidates = getStepCandidates(2, siteId, activeUsers);
  const step3Candidates = getStepCandidates(3, siteId, activeUsers);
  const step4Candidates = getStepCandidates(4, siteId, activeUsers);
  const step5Candidates = getStepCandidates(5, siteId, activeUsers);

  const res1 = resolveCandidateFromList(step1Candidates);
  const res2 = resolveCandidateFromList(step2Candidates);
  const res3 = resolveCandidateFromList(step3Candidates);
  const res4 = resolveCandidateFromList(step4Candidates);
  const res5 = resolveCandidateFromList(step5Candidates);

  const unresolvedReasons: string[] = [];

  const targetWp = WORKPLACES.find(w => w.id === siteId || w.name === siteId);
  const wpLabel = targetWp ? targetWp.name : siteId;

  if (!res1.selectedUser) {
    if (res1.reason === 'unassigned') {
      unresolvedReasons.push(`${wpLabel}의 안전보건관리담당자 결재자가 지정되지 않았습니다.`);
    } else {
      unresolvedReasons.push(`${wpLabel}의 안전보건관리담당자가 여러 명이며 주 결재자가 지정되지 않았습니다.`);
    }
  }

  if (!res2.selectedUser) {
    if (res2.reason === 'unassigned') {
      unresolvedReasons.push(`${wpLabel}의 안전보건총괄책임자 결재자가 지정되지 않았습니다.`);
    } else {
      unresolvedReasons.push(`${wpLabel}의 안전보건총괄책임자가 여러 명이며 주 결재자가 지정되지 않았습니다.`);
    }
  }

  if (!res3.selectedUser) {
    unresolvedReasons.push(`본사 재해관리 접수담당 결재자가 지정되지 않았습니다.`);
  }
  if (!res4.selectedUser) {
    unresolvedReasons.push(`본사 안전관리팀장 결재자가 지정되지 않았습니다.`);
  }
  if (!res5.selectedUser) {
    unresolvedReasons.push(`본사 담당임원 결재자가 지정되지 않았습니다.`);
  }

  // 레거시 route fallback (오직 저장되어 있는 유저 UID가 실존하는 경우에만 유저 객체 복원 사용)
  let legacyRoute: any = null;
  try {
    const storedMapStr = localStorage.getItem('safety_guardians_workplace_status_map');
    if (storedMapStr) {
      const map = JSON.parse(storedMapStr) as Record<string, WorkplaceStatus>;
      const status = map[siteId];
      if (status?.accidentApprovalRoute) {
        legacyRoute = status.accidentApprovalRoute;
      }
    }
  } catch (e) {
    // ignore
  }

  const mapToResolvedInfo = (
    user: UserAccount | null,
    fallbackUid?: string,
    fallbackName?: string,
    defaultDept?: string
  ): ApprovalResolvedUserInfo | null => {
    if (user) {
      const nameStr = formatUserDisplayWithId(user);
      const accId = getUserAccountId(user);
      return {
        id: accId || user.id,
        name: nameStr ? nameStr : (accId || user.id),
        position: user.position || user.duty || (user.role === 'admin' ? '관리자' : '담당자'),
        dept: getUserWorkplaceName(user, defaultDept || siteId),
        accountId: accId || user.id
      };
    }
    // 레거시 fallback: 사업장명이 아닌 실제 사용자 UID/성명만 사용
    if (fallbackUid && fallbackName && !isGenericOrWorkplacePlaceholder(fallbackName)) {
      const matchedUser = activeUsers.find(u => u.id === fallbackUid || u.accountId === fallbackUid);
      if (matchedUser) {
        return {
          id: matchedUser.id,
          name: formatUserDisplayWithId(matchedUser) || fallbackName,
          position: matchedUser.position || '담당자',
          dept: getUserWorkplaceName(matchedUser, defaultDept || siteId),
          accountId: getUserAccountId(matchedUser) || fallbackUid
        };
      }
    }
    // 절대 사업장 객체/사업장명을 결재자 성명으로 넣지 않음
    return null;
  };

  const resolved1 = mapToResolvedInfo(res1.selectedUser, legacyRoute?.siteSafetyManagerUid, legacyRoute?.siteSafetyManagerName, siteId);
  const resolved2 = mapToResolvedInfo(res2.selectedUser, legacyRoute?.siteGeneralSafetyManagerUid, legacyRoute?.siteGeneralSafetyManagerName, siteId);
  const resolved3 = mapToResolvedInfo(res3.selectedUser, legacyRoute?.safetyImprovementStaffUid, legacyRoute?.safetyImprovementStaffName, '본사');
  const resolved4 = mapToResolvedInfo(res4.selectedUser, legacyRoute?.safetyImprovementTeamLeaderUid, legacyRoute?.safetyImprovementTeamLeaderName, '본사');
  const resolved5 = mapToResolvedInfo(res5.selectedUser, legacyRoute?.responsibleExecutiveUid, legacyRoute?.responsibleExecutiveName, '본사');

  // 개발 진단 로그 기록
  if (process.env.NODE_ENV !== 'production') {
    console.log('[INCIDENT_APPROVER_RESOLUTION]', {
      workplaceId: siteId,
      userCount: rawUsers.length,
      uniqueUserCount: activeUsers.length,
      reviewerCandidateCount: step1Candidates.length,
      approverCandidateCount: step2Candidates.length,
      reviewerPrimaryCount: step1Candidates.filter(u => u.isPrimary).length,
      approverPrimaryCount: step2Candidates.filter(u => u.isPrimary).length,
      resolvedReviewerAccountId: resolved1?.accountId || null,
      resolvedApproverAccountId: resolved2?.accountId || null,
      unresolvedReasons
    });
  }

  return {
    siteSafetyManager: resolved1,
    siteGeneralSafetyManager: resolved2,
    safetyImprovementStaff: resolved3,
    safetyImprovementTeamLeader: resolved4,
    responsibleExecutive: resolved5,
    unresolvedReasons
  };
}

/**
 * 재해사고 결재 정보를 최초 생성(초기화)합니다.
 * @param siteId 사업장 ID
 * @param currentUser 현재 세션 사용자
 * @param accidentRecord 대상 사고 레코드 (일반/중대 사고 판별용)
 * @param usersList 활성 사용자 목록
 */
export function initAccidentApproval(
  siteId: string, 
  currentUser: any,
  accidentRecord?: Partial<AccidentRecord>,
  usersList?: UserAccount[]
): AccidentApprovalData {
  logFunctionCall('accidentApproval.initAccidentApproval', { siteId, userId: currentUser?.id });
  
  const serious = isSeriousAccident(accidentRecord);
  const line = getWorkplaceApprovalLine(siteId, usersList);
  
  // 일반 사고: 3단계 (발신1, 발신2, 수신3-최종승인)
  // 중대 사고: 5단계 (발신1, 발신2, 수신3, 수신4, 수신5-최종승인)
  const steps: AccidentApprovalStep[] = [
    {
      id: 'step_site_safety_manager',
      department: 'sending_department',
      stepOrder: 1,
      role: 'site_safety_manager',
      roleLabel: '안전보건관리담당자',
      assignedUserUid: line.siteSafetyManager?.id || '',
      assignedUserNameSnapshot: line.siteSafetyManager?.name || '',
      assignedUserPositionSnapshot: line.siteSafetyManager?.position || '',
      assignedUserDepartmentSnapshot: line.siteSafetyManager?.dept || siteId,
      status: 'pending',
      signatureId: null,
      signatureFileId: null,
      signatureImageUrl: null,
      approvedAt: null,
      approvedByUid: null,
      approvalComment: null,
      stepType: 'drafter',
      roleName: '안전보건관리담당자',
      assignedUserId: line.siteSafetyManager?.id || '',
      assignedUserName: line.siteSafetyManager?.name || ''
    },
    {
      id: 'step_site_general_safety_manager',
      department: 'sending_department',
      stepOrder: 2,
      role: 'site_general_safety_manager',
      roleLabel: '안전보건총괄책임자',
      assignedUserUid: line.siteGeneralSafetyManager?.id || '',
      assignedUserNameSnapshot: line.siteGeneralSafetyManager?.name || '',
      assignedUserPositionSnapshot: line.siteGeneralSafetyManager?.position || '',
      assignedUserDepartmentSnapshot: line.siteGeneralSafetyManager?.dept || siteId,
      status: 'pending',
      signatureId: null,
      signatureFileId: null,
      signatureImageUrl: null,
      approvedAt: null,
      approvedByUid: null,
      approvalComment: null,
      stepType: 'reviewer',
      roleName: '안전보건총괄책임자',
      assignedUserId: line.siteGeneralSafetyManager?.id || '',
      assignedUserName: line.siteGeneralSafetyManager?.name || ''
    },
    {
      id: 'step_safety_improvement_staff',
      department: 'receiving_department',
      stepOrder: 3,
      role: 'safety_improvement_staff',
      roleLabel: serious ? '안전보건팀 담당자' : '본사 안전담당자 (최종승인)',
      assignedUserUid: line.safetyImprovementStaff?.id || '',
      assignedUserNameSnapshot: line.safetyImprovementStaff?.name || '',
      assignedUserPositionSnapshot: line.safetyImprovementStaff?.position || '',
      assignedUserDepartmentSnapshot: line.safetyImprovementStaff?.dept || '본사',
      status: 'pending',
      signatureId: null,
      signatureFileId: null,
      signatureImageUrl: null,
      approvedAt: null,
      approvedByUid: null,
      approvalComment: null,
      stepType: serious ? 'reviewer' : 'approver',
      roleName: serious ? '안전보건팀 담당자' : '본사 안전담당자',
      assignedUserId: line.safetyImprovementStaff?.id || '',
      assignedUserName: line.safetyImprovementStaff?.name || ''
    }
  ];

  if (serious) {
    steps.push(
      {
        id: 'step_safety_improvement_team_leader',
        department: 'receiving_department',
        stepOrder: 4,
        role: 'safety_improvement_team_leader',
        roleLabel: '안전보건팀장',
        assignedUserUid: line.safetyImprovementTeamLeader?.id || '',
        assignedUserNameSnapshot: line.safetyImprovementTeamLeader?.name || '',
        assignedUserPositionSnapshot: line.safetyImprovementTeamLeader?.position || '',
        assignedUserDepartmentSnapshot: line.safetyImprovementTeamLeader?.dept || '본사',
        status: 'pending',
        signatureId: null,
        signatureFileId: null,
        signatureImageUrl: null,
        approvedAt: null,
        approvedByUid: null,
        approvalComment: null,
        stepType: 'reviewer',
        roleName: '안전보건팀장',
        assignedUserId: line.safetyImprovementTeamLeader?.id || '',
        assignedUserName: line.safetyImprovementTeamLeader?.name || ''
      },
      {
        id: 'step_responsible_executive',
        department: 'receiving_department',
        stepOrder: 5,
        role: 'responsible_executive',
        roleLabel: '담당임원',
        assignedUserUid: line.responsibleExecutive?.id || '',
        assignedUserNameSnapshot: line.responsibleExecutive?.name || '',
        assignedUserPositionSnapshot: line.responsibleExecutive?.position || '',
        assignedUserDepartmentSnapshot: line.responsibleExecutive?.dept || '본사',
        status: 'pending',
        signatureId: null,
        signatureFileId: null,
        signatureImageUrl: null,
        approvedAt: null,
        approvedByUid: null,
        approvalComment: null,
        stepType: 'approver',
        roleName: '담당임원',
        assignedUserId: line.responsibleExecutive?.id || '',
        assignedUserName: line.responsibleExecutive?.name || ''
      }
    );
  }
  
  return {
    workflowStatus: 'draft',
    currentStepOrder: 1,
    steps,
    submittedAt: null,
    submittedByUid: null,
    finalApprovedAt: null,
    finalApprovedByUid: null,
    approvalVersion: 1
  };
}

/**
 * 발신부서(1·2단계) 결재 무결성을 점검하고, 지정 결재자가 아닌 계정이 승인한 레거시/오류 상태를 복구합니다.
 *
 * - 1단계 승인자가 지정 관리담당자와 다르면 1단계부터 전 단계 승인정보 초기화
 * - 2단계 승인자가 지정 총괄책임자와 다르면 2단계 이후 승인정보 초기화
 * - 잘못된 승인 상태는 history에 보존하여 감사 추적 가능
 * - 지정 결재자는 현재 사용자관리/결재역할 설정을 기준으로 다시 동기화
 */
export function reconcileSenderDepartmentApprovals(
  approval: AccidentApprovalData,
  siteId: string,
  usersList?: UserAccount[]
): { approval: AccidentApprovalData; changed: boolean; resetFromStep: 1 | 2 | null; reason?: string } {
  if (!approval?.steps?.length) {
    return { approval, changed: false, resetFromStep: null };
  }

  const line = getWorkplaceApprovalLine(siteId, usersList);
  const desiredByStep: Record<1 | 2, ApprovalResolvedUserInfo | null> = {
    1: line.siteSafetyManager,
    2: line.siteGeneralSafetyManager
  };

  const normalizeIdentity = (value?: string | null) => String(value || '').trim().toLowerCase();

  const isApprovedByAssignedUser = (
    step: AccidentApprovalStep,
    desired: ApprovalResolvedUserInfo | null
  ): boolean => {
    if (step.status !== 'approved') return true;

    // 사용자 계정 ID와 인증 UID는 저장 시점/세션 형태에 따라 서로 다른 필드에 남을 수 있습니다.
    // 따라서 단일 ID만 비교하지 않고, 현재 지정 결재자의 계정 ID + 문서에 저장된 배정 ID를 모두 유효 별칭으로 봅니다.
    const assignedIds = [
      desired?.id,
      desired?.accountId,
      step.assignedUserUid,
      step.assignedUserId
    ].map(normalizeIdentity).filter(Boolean);

    if (!assignedIds.length) return false;

    const approverIds = [
      step.approverAccountId,
      step.approvedByUid,
      step.approverAuthUid
    ].map(normalizeIdentity).filter(Boolean);

    if (approverIds.some(id => assignedIds.includes(id))) return true;

    // 레거시 승인에는 Firebase Auth UID만 남고 accountId가 없는 경우가 있습니다.
    // 이때 실제 지정 결재자명이 정확히 일치하면 정상 승인으로 보존합니다.
    // desired가 있으면 과거 배정자명이 아니라 '현재 지정 결재자명'만 비교하여
    // 최고관리자 등 잘못된 과거 승인까지 살려내지 않도록 합니다.
    const desiredName = normalizeIdentity(
      desired?.name || step.assignedUserNameSnapshot || step.assignedUserName
    );
    const approverNames = [
      step.approverName,
      step.approvedByNameSnapshot
    ].map(normalizeIdentity).filter(Boolean);

    if (desiredName && approverNames.includes(desiredName)) {
      return true;
    }

    return false;
  };

  // 과거 자동 복구 로직이 정상 승인을 잘못 초기화한 경우 approval.history에
  // 초기화 직전 스냅샷이 남아 있으므로, 현재 지정 결재자와 일치하는 승인만 선별 복원합니다.
  const historySnapshots = [...(approval.history || [])].reverse();
  const recoverableSnapshot = historySnapshots.find(snapshot => {
    if (!snapshot?.steps?.length) return false;

    let hasRecoverableApproval = false;

    for (const stepOrder of [1, 2] as const) {
      const currentStep = approval.steps.find(s => s.stepOrder === stepOrder);
      const historicalStep = snapshot.steps.find(s => s.stepOrder === stepOrder);
      const desired = desiredByStep[stepOrder];

      if (historicalStep?.status === 'approved') {
        // 과거 승인 자체가 현재 지정 결재자 승인인지 반드시 검증합니다.
        if (!isApprovedByAssignedUser(historicalStep, desired)) return false;

        // 현재는 승인 해제 상태인데 과거에는 정상 승인되어 있었다면 복구 후보입니다.
        if (currentStep?.status !== 'approved') {
          hasRecoverableApproval = true;
        }
      }
    }

    return hasRecoverableApproval;
  });

  if (recoverableSnapshot) {
    const restoredSteps = approval.steps.map(currentStep => {
      const historicalStep = recoverableSnapshot.steps.find(
        s => s.stepOrder === currentStep.stepOrder
      );

      // 현재 승인 상태는 절대 덮어쓰지 않습니다.
      if (!historicalStep || currentStep.status === 'approved') {
        return currentStep;
      }

      // history에서 승인된 단계만 복원합니다. 대기/반려 상태는 현재 상태를 유지합니다.
      if (historicalStep.status !== 'approved') {
        return currentStep;
      }

      // 발신부서 1·2단계는 현재 지정 결재자와 다시 한번 일치할 때만 복원합니다.
      if (
        (currentStep.stepOrder === 1 || currentStep.stepOrder === 2) &&
        !isApprovedByAssignedUser(
          historicalStep,
          desiredByStep[currentStep.stepOrder as 1 | 2]
        )
      ) {
        return currentStep;
      }

      let restored: AccidentApprovalStep = { ...historicalStep };

      // 결재자 배정정보는 과거 값이 아니라 현재 사용자관리 기준으로 동기화합니다.
      if (
        (currentStep.stepOrder === 1 || currentStep.stepOrder === 2) &&
        desiredByStep[currentStep.stepOrder as 1 | 2]
      ) {
        const desired = desiredByStep[currentStep.stepOrder as 1 | 2]!;
        restored = {
          ...restored,
          assignedUserUid: desired.id,
          assignedUserId: desired.id,
          assignedUserNameSnapshot: desired.name,
          assignedUserName: desired.name,
          assignedUserPositionSnapshot: desired.position,
          assignedUserPosition: desired.position,
          assignedUserDepartmentSnapshot: desired.dept
        };
      }

      return restored;
    });

    return {
      approval: {
        ...approval,
        steps: restoredSteps,
        workflowStatus: recoverableSnapshot.workflowStatus,
        currentStepOrder: recoverableSnapshot.currentStepOrder,
        submittedAt: recoverableSnapshot.submittedAt,
        submittedByUid: recoverableSnapshot.submittedByUid,
        finalApprovedAt: recoverableSnapshot.finalApprovedAt,
        finalApprovedByUid: recoverableSnapshot.finalApprovedByUid,
        history: approval.history,
        approvalVersion: (approval.approvalVersion || 1) + 1
      },
      changed: true,
      resetFromStep: null,
      reason: 'approval.history에서 현재 지정 결재자와 일치하는 정상 승인 기록을 자동 복구했습니다.'
    };
  }

  let resetFromStep: 1 | 2 | null = null;
  let assignmentChanged = false;

  for (const stepOrder of [1, 2] as const) {
    const step = approval.steps.find(s => s.stepOrder === stepOrder);
    if (!step) continue;

    const desired = desiredByStep[stepOrder];
    if (desired) {
      const currentAssigned = normalizeIdentity(step.assignedUserUid || step.assignedUserId);
      if (currentAssigned !== normalizeIdentity(desired.id)) {
        assignmentChanged = true;
      }
    }

    if (!isApprovedByAssignedUser(step, desired)) {
      resetFromStep = stepOrder;
      break;
    }
  }

  if (!assignmentChanged && resetFromStep === null) {
    return { approval, changed: false, resetFromStep: null };
  }

  const clearApprovalFields = (step: AccidentApprovalStep): AccidentApprovalStep => ({
    ...step,
    status: 'pending',
    signatureId: null,
    signatureFileId: null,
    signatureImageUrl: null,
    approvedAt: null,
    approvedByUid: null,
    approvalComment: null,
    approvalMethod: undefined,
    approverAccountId: null,
    approverAuthUid: null,
    approverName: null,
    approverPosition: null,
    approverDuty: null,
    approverDepartment: null,
    approverWorkplaceId: null,
    approverWorkplaceName: null,
    signedRecordHash: null,
    verificationCode: null,
    confirmationTextVersion: null,
    approvedByNameSnapshot: null,
    comment: null,
    rejectedAt: null,
    rejectedByUid: null,
    rejectionReason: null
  });

  const updatedSteps = approval.steps.map(step => {
    let next: AccidentApprovalStep = { ...step };

    if (step.stepOrder === 1 && desiredByStep[1]) {
      const desired = desiredByStep[1]!;
      next = {
        ...next,
        assignedUserUid: desired.id,
        assignedUserId: desired.id,
        assignedUserNameSnapshot: desired.name,
        assignedUserName: desired.name,
        assignedUserPositionSnapshot: desired.position,
        assignedUserPosition: desired.position,
        assignedUserDepartmentSnapshot: desired.dept
      };
    }

    if (step.stepOrder === 2 && desiredByStep[2]) {
      const desired = desiredByStep[2]!;
      next = {
        ...next,
        assignedUserUid: desired.id,
        assignedUserId: desired.id,
        assignedUserNameSnapshot: desired.name,
        assignedUserName: desired.name,
        assignedUserPositionSnapshot: desired.position,
        assignedUserPosition: desired.position,
        assignedUserDepartmentSnapshot: desired.dept
      };
    }

    if (resetFromStep !== null && step.stepOrder >= resetFromStep) {
      next = clearApprovalFields(next);
    }

    return next;
  });

  const archivedState: AccidentApprovalData = {
    ...approval,
    history: undefined
  };
  const newHistory = resetFromStep !== null
    ? [...(approval.history || []), archivedState]
    : approval.history;

  const nextWorkflowStatus =
    resetFromStep === 1
      ? 'pending_site_safety_manager'
      : resetFromStep === 2
        ? 'pending_site_general_safety_manager'
        : approval.workflowStatus;

  const nextCurrentStep =
    resetFromStep === 1
      ? 1
      : resetFromStep === 2
        ? 2
        : approval.currentStepOrder;

  return {
    approval: {
      ...approval,
      steps: updatedSteps,
      workflowStatus: nextWorkflowStatus,
      currentStepOrder: nextCurrentStep,
      submittedAt: resetFromStep === 1 ? null : approval.submittedAt,
      submittedByUid: resetFromStep === 1 ? null : approval.submittedByUid,
      finalApprovedAt: resetFromStep !== null ? null : approval.finalApprovedAt,
      finalApprovedByUid: resetFromStep !== null ? null : approval.finalApprovedByUid,
      history: newHistory,
      approvalVersion: resetFromStep !== null ? (approval.approvalVersion || 1) + 1 : approval.approvalVersion
    },
    changed: true,
    resetFromStep,
    reason: resetFromStep
      ? `${resetFromStep}단계 발신부서 승인자가 현재 지정 결재자와 일치하지 않아 해당 단계부터 결재를 초기화했습니다.`
      : '현재 사용자관리의 발신부서 결재자 지정정보로 결재선을 동기화했습니다.'
  };
}

/**
 * 개별 결재 단계를 계정 기반 전자확인·전자승인 처리합니다.
 */
export function approveStep(
  approval: AccidentApprovalData,
  stepOrder: number,
  signerName: string,
  signatureImage?: string | null,
  comment?: string | null,
  currentUser?: any,
  signedRecordHash?: string | null,
  verificationCode?: string | null
): AccidentApprovalData {
  logFunctionCall('accidentApproval.approveStep', { stepOrder, userId: currentUser?.id });
  
  const now = new Date().toISOString().replace('T', ' ').substring(0, 19);
  const userAccountId = getUserAccountId(currentUser) || currentUser?.email || currentUser?.id || 'anonymous';
  const displayName = signerName || getUserDisplayName(currentUser) || '승인자';
  const position = currentUser?.position || currentUser?.duty || '담당자';
  const workplaceName = getUserWorkplaceName(currentUser, '') || '';

  let signatureId: string | undefined = undefined;
  if (signatureImage && signatureImage.startsWith('data:image/')) {
    signatureId = `sig_acc_${currentUser?.id || 'anon'}_step${stepOrder}_${Date.now()}`;
    saveLocalSignature(signatureId, signatureImage);
  }
  
  const updatedSteps = approval.steps.map(step => {
    if (step.stepOrder === stepOrder) {
      return {
        ...step,
        status: 'approved' as const,
        approvalMethod: 'AUTHENTICATED_ACCOUNT' as const,
        approverAccountId: userAccountId,
        approverAuthUid: currentUser?.id || 'anonymous',
        approverName: displayName,
        approverPosition: position,
        approverDuty: currentUser?.duty || position,
        approverDepartment: currentUser?.department || currentUser?.dept || '',
        approverWorkplaceId: currentUser?.workplaceId || '',
        approverWorkplaceName: workplaceName,
        signedRecordHash: signedRecordHash || step.signedRecordHash || null,
        verificationCode: verificationCode || step.verificationCode || null,
        confirmationTextVersion: 'INCIDENT_APPROVAL_CONFIRMATION_V1',
        signatureId: signatureId || step.signatureId || null,
        signatureFileId: signatureId || step.signatureFileId || null,
        signatureImageUrl: signatureImage || step.signatureImageUrl || null,
        approvedAt: now,
        approvedByUid: currentUser?.id || 'anonymous',
        assignedUserNameSnapshot: displayName,
        assignedUserPositionSnapshot: position,
        approvalComment: comment || null,
        approvedByNameSnapshot: displayName,
        comment: comment || null
      };
    }
    return step;
  });

  const maxSteps = approval.steps.length;
  let nextWorkflowStatus = approval.workflowStatus;
  let nextStepOrder: any = approval.currentStepOrder;
  let submittedAt = approval.submittedAt;
  let submittedByUid = approval.submittedByUid;
  let finalApprovedAt = approval.finalApprovedAt;
  let finalApprovedByUid = approval.finalApprovedByUid;

  if (stepOrder === 1) {
    nextWorkflowStatus = 'pending_site_general_safety_manager';
    nextStepOrder = 2;
    submittedAt = now;
    submittedByUid = currentUser?.id || 'anonymous';
  } else if (stepOrder === 2) {
    nextWorkflowStatus = 'pending_safety_improvement_staff';
    nextStepOrder = 3;
  } else if (stepOrder === 3) {
    if (maxSteps === 3) {
      // 3단계 일반 사고의 경우 3단계 승인이 최종 완료
      nextWorkflowStatus = 'approved';
      nextStepOrder = null;
      finalApprovedAt = now;
      finalApprovedByUid = currentUser?.id || 'anonymous';
    } else {
      nextWorkflowStatus = 'pending_safety_improvement_team_leader';
      nextStepOrder = 4;
    }
  } else if (stepOrder === 4) {
    nextWorkflowStatus = 'pending_responsible_executive';
    nextStepOrder = 5;
  } else if (stepOrder === 5) {
    nextWorkflowStatus = 'approved';
    nextStepOrder = null;
    finalApprovedAt = now;
    finalApprovedByUid = currentUser?.id || 'anonymous';
  }

  return {
    ...approval,
    workflowStatus: nextWorkflowStatus,
    currentStepOrder: nextStepOrder,
    steps: updatedSteps,
    submittedAt,
    submittedByUid,
    finalApprovedAt,
    finalApprovedByUid
  };
}

/**
 * 작성자가 결재 요청(상신)을 올릴 시 1단계 자동 전자확인/승인 연동 처리합니다.
 */
export function submitAccidentApproval(
  approval: AccidentApprovalData,
  signerName: string,
  signatureImage?: string | null,
  currentUser?: any,
  signedRecordHash?: string | null,
  verificationCode?: string | null
): AccidentApprovalData {
  logFunctionCall('accidentApproval.submitAccidentApproval', { userId: currentUser?.id });
  return approveStep(approval, 1, signerName, signatureImage, null, currentUser, signedRecordHash, verificationCode);
}

/**
 * 검토 권한자 혹은 팀장이 결재를 반려(Rollback) 처리합니다.
 */
export function rejectStep(
  approval: AccidentApprovalData,
  stepOrder: number,
  reason: string,
  currentUser: any
): AccidentApprovalData {
  logFunctionCall('accidentApproval.rejectStep', { stepOrder, userId: currentUser?.id });
  
  const now = new Date().toISOString().replace('T', ' ').substring(0, 19);
  
  const currentHistory = approval.history || [];
  const archivedState: AccidentApprovalData = {
    ...approval,
    history: undefined
  };
  const newHistory = [...currentHistory, archivedState];

  const updatedSteps = approval.steps.map(step => {
    if (step.stepOrder === stepOrder) {
      return {
        ...step,
        status: 'rejected' as const,
        rejectedAt: now,
        rejectedByUid: currentUser?.id || 'anonymous',
        rejectionReason: reason
      };
    }
    return {
      ...step,
      status: 'pending' as const,
      signatureId: null,
      signatureFileId: null,
      signatureImageUrl: null,
      approvedAt: null,
      approvedByUid: null,
      approvalComment: null
    };
  });

  return {
    ...approval,
    workflowStatus: 'rejected',
    currentStepOrder: 1,
    steps: updatedSteps,
    history: newHistory,
    approvalVersion: approval.approvalVersion + 1
  };
}

/**
 * 결재선 정보에 미지정 결재자가 존재하는지 및 중복 할당 여부를 검증합니다.
 */
export function validateApprovalLine(approval?: AccidentApprovalData): {
  isValid: boolean;
  missingSteps: AccidentApprovalStep[];
  duplicateUsers: { uid: string; name: string; steps: number[] }[];
  errorMessage?: string;
} {
  if (!approval || !approval.steps || approval.steps.length === 0) {
    return {
      isValid: false,
      missingSteps: [],
      duplicateUsers: [],
      errorMessage: '결재선 정보가 초기화되지 않았습니다.'
    };
  }

  const missingSteps = approval.steps.filter(
    s => !s.assignedUserUid || s.assignedUserUid.trim() === '' || !s.assignedUserNameSnapshot || s.assignedUserNameSnapshot.trim() === ''
  );

  const uidMap: Record<string, { name: string; steps: number[] }> = {};
  approval.steps.forEach(s => {
    if (s.assignedUserUid && s.assignedUserUid.trim() !== '') {
      if (!uidMap[s.assignedUserUid]) {
        uidMap[s.assignedUserUid] = { name: s.assignedUserNameSnapshot || s.assignedUserUid, steps: [] };
      }
      uidMap[s.assignedUserUid].steps.push(s.stepOrder);
    }
  });

  const duplicateUsers = Object.entries(uidMap)
    .filter(([_, data]) => data.steps.length > 1)
    .map(([uid, data]) => ({ uid, name: data.name, steps: data.steps }));

  let errorMessage: string | undefined = undefined;

  if (missingSteps.length > 0) {
    const missingNames = missingSteps.map(s => `${s.roleLabel}(${s.stepOrder}단계)`).join(', ');
    errorMessage = `[상신/결재 불가] 다음 결재 단계의 담당자가 지정되지 않았습니다: ${missingNames}. 사용자 관리에서 결재 담당자를 지정해 주십시오.`;
  }

  return {
    isValid: missingSteps.length === 0,
    missingSteps,
    duplicateUsers,
    errorMessage
  };
}

/**
 * 수동 결재선 오버라이드
 */
export function overrideApprovalLine(
  approval: AccidentApprovalData,
  roleType: "site_safety_manager" | "site_general_safety_manager" | "safety_improvement_staff" | "safety_improvement_team_leader" | "responsible_executive",
  targetUid: string,
  targetName: string
): AccidentApprovalData {
  logFunctionCall('accidentApproval.overrideApprovalLine', { roleType, targetUid, targetName });
  
  const updatedSteps = approval.steps.map(step => {
    if (step.role === roleType) {
      return {
        ...step,
        assignedUserUid: targetUid,
        assignedUserNameSnapshot: targetName,
        assignedUserId: targetUid,
        assignedUserName: targetName
      };
    }
    return step;
  });
  
  return {
    ...approval,
    steps: updatedSteps
  };
}
