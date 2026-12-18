/**
 * @file workplaceOrganizationService.ts
 * @description 사업장 조직도 정보 및 사용자 계정(UID)을 정밀 매핑하고 정합성을 검증하는 핵심 공통 서비스입니다.
 */

import { WorkplaceStatus, UserAccount } from '../types';
import { getAllUsers } from './authHelper';
import { WORKPLACES } from '../data/workplaces';
import { projectAccountForSite } from './workplaceMemberships';

export interface SafetyPersonnelInfo {
  uid: string | null;
  accountId?: string | null;
  name: string;
  originalPosition: string;
  roleName: string;
  isMultiple?: boolean;
}

export interface WorkplaceSafetyPersonnel {
  safetyManager: SafetyPersonnelInfo | null;
  generalManager: SafetyPersonnelInfo | null;
  errors?: {
    safetyManager?: string;
    generalManager?: string;
  };
}

export interface DailyLogApprovalMember {
  uid: string;
  accountId: string;
  name: string;
  position: string;
  roleCode: string;   // 'safetyHealthManager' | 'generalManager'
  roleLabel: string;  // '안전보건관리담당자' | '안전보건총괄책임자'
  siteId: string;
  appointedAt: string | null;
}

export interface DailyLogApprovalMembers {
  writer: DailyLogApprovalMember | null;
  approver: DailyLogApprovalMember | null;
  errors: string[];
}

export interface ResolveApprovalMembersParams {
  siteId: any;
  organizationChart?: WorkplaceStatus | Record<string, any> | null;
  userAccounts?: UserAccount[];
}

/**
 * 다양한 형태의 사업장 코드/명칭을 정규화된 고유 siteId("W08") 및 siteName("8 제8사업장") 구조로 변환합니다.
 */
export function normalizeSiteId(siteInput: any): { siteId: string; siteName: string } {
  if (!siteInput) return { siteId: 'W01', siteName: '1 제1사업장' };

  let raw = '';
  if (typeof siteInput === 'string') {
    raw = siteInput.trim();
  } else if (typeof siteInput === 'object') {
    raw = (siteInput.siteId || siteInput.workplaceId || siteInput.plantId || siteInput.siteCode || siteInput.siteName || siteInput.workplaceName || '').toString().trim();
  }

  if (!raw) return { siteId: 'W01', siteName: '1 제1사업장' };

  // 1. WORKPLACES 고유 ID 직접 매칭 (예: "W08", "W01")
  let matched = WORKPLACES.find(w => w.id.toLowerCase() === raw.toLowerCase());
  if (matched) return { siteId: matched.id, siteName: matched.name };

  // 2. 숫자 매칭 (예: "8" -> "W08", "1" -> "W01")
  if (/^\d+$/.test(raw)) {
    const padded = 'W' + raw.padStart(2, '0');
    matched = WORKPLACES.find(w => w.id === padded);
    if (matched) return { siteId: matched.id, siteName: matched.name };
  }

  // 3. 공장 이름 매칭 (예: "8 제8사업장", "제8사업장")
  const cleanedRaw = raw.replace(/\s+/g, '');
  matched = WORKPLACES.find(w => {
    const cleanedName = w.name.replace(/\s+/g, '');
    return cleanedName === cleanedRaw || cleanedName.includes(cleanedRaw) || cleanedRaw.includes(cleanedName);
  });
  if (matched) return { siteId: matched.id, siteName: matched.name };

  // 4. 문자열 내부 숫자 추출 (예: "8 제8사업장" -> 8 -> W08)
  const digits = raw.match(/\d+/);
  if (digits) {
    const padded = 'W' + digits[0].padStart(2, '0');
    matched = WORKPLACES.find(w => w.id === padded);
    if (matched) return { siteId: matched.id, siteName: matched.name };
  }

  return { siteId: raw, siteName: typeof siteInput === 'object' && siteInput.siteName ? siteInput.siteName : raw };
}

/**
 * 로컬 스토리지 또는 캐시에서 특정 사업장의 조직도(WorkplaceStatus) 객체를 로드합니다.
 */
function getWorkplaceStatusFromStorage(siteId: string): WorkplaceStatus | null {
  const norm = normalizeSiteId(siteId);

  // 1. 맵 스토리지 조회
  const storedMap = localStorage.getItem('safety_guardians_workplace_status_map');
  if (storedMap) {
    try {
      const map = JSON.parse(storedMap) as Record<string, WorkplaceStatus>;
      if (map[norm.siteId]) return map[norm.siteId];
      if (map[siteId]) return map[siteId];
    } catch (e) {
      // ignore
    }
  }

  // 2. 글로벌 스토리지 조회
  const storedGlobal = localStorage.getItem('safety_guardians_global_workplace_status');
  if (storedGlobal) {
    try {
      const parsed = JSON.parse(storedGlobal) as WorkplaceStatus;
      if (parsed.siteId === norm.siteId || parsed.siteId === siteId) return parsed;
    } catch (e) {
      // ignore
    }
  }

  return null;
}

/**
 * 업무일지 작성자와 결재권자(안전보건총괄책임자)의 계정 연결 상태 및 조직도 정합성을 정밀 산출하는 공통 단일 원천 함수입니다.
 */
export function resolveDailyLogApprovalMembers(params: ResolveApprovalMembersParams): DailyLogApprovalMembers {
  const normSite = normalizeSiteId(params.siteId);
  const errors: string[] = [];

  // 1. 사업장 조직도 정보 결정
  let status: WorkplaceStatus | null = (params.organizationChart as WorkplaceStatus) || null;
  if (!status || !status.safetyManager) {
    status = getWorkplaceStatusFromStorage(normSite.siteId);
  }

  // 2. 전체 계정 풀 확보 (Firestore 전달 목록 + authHelper seed 목록 병합)
  const userMap = new Map<string, UserAccount>();
  const seedUsers = getAllUsers();
  seedUsers.forEach(u => {
    if (u.id) userMap.set(u.id, u);
  });

  // 로컬 캐시 유저 병합
  const cachedUsersStr = localStorage.getItem('safety_guardians_user_accounts_cache');
  if (cachedUsersStr) {
    try {
      const cached = JSON.parse(cachedUsersStr) as UserAccount[];
      if (Array.isArray(cached)) {
        cached.forEach(u => { if (u.id) userMap.set(u.id, u); });
      }
    } catch {
      // ignore
    }
  }

  if (params.userAccounts && Array.isArray(params.userAccounts)) {
    params.userAccounts.forEach(u => {
      if (u.id) userMap.set(u.id, u);
    });
  }

  const allUsers = Array.from(userMap.values()).map(u => projectAccountForSite(u, normSite.siteId));

  // 헬퍼: 특정 조직원(rawMember)에 대응하는 유저 계정 정밀 매칭
  const findMatchingUser = (
    rawMember: { name?: string; uid?: string | null; accountId?: string | null; email?: string | null; appointedDate?: string },
    targetDutyRole: 'safetyHealthManager' | 'generalManager'
  ): { user: UserAccount | null; isMultiple: boolean } => {
    if (!rawMember || !rawMember.name || !rawMember.name.trim()) {
      return { user: null, isMultiple: false };
    }

    const rawName = rawMember.name.trim();
    const hasMultipleIndicator = rawName.includes(',') || rawName.includes('/') || rawName.includes('&') || rawName.includes('+');

    // A. explicit ID match (UID, accountId, Email)
    if (rawMember.uid) {
      const uMatch = allUsers.find(u => (u.authUid === rawMember.uid || (u as any).uid === rawMember.uid || u.id === rawMember.uid));
      if (uMatch) return { user: uMatch, isMultiple: false };
    }
    if (rawMember.accountId) {
      const uMatch = allUsers.find(u => u.id === rawMember.accountId || u.loginId === rawMember.accountId);
      if (uMatch) return { user: uMatch, isMultiple: false };
    }
    if (rawMember.email) {
      const uMatch = allUsers.find(u => u.email === rawMember.email || u.googleEmail === rawMember.email || u.authEmail === rawMember.email);
      if (uMatch) return { user: uMatch, isMultiple: false };
    }

    // B. Same-site candidates
    const sameSiteUsers = allUsers.filter(u => {
      const uNorm = normalizeSiteId(u.siteId || u.workplaceId || u.siteName || u.workplaceName);
      return uNorm.siteId === normSite.siteId || uNorm.siteName === normSite.siteName;
    });

    // 1순위: 같은 사업장 + 이름 일치 + 담당 역할 일치
    let matches = sameSiteUsers.filter(u => {
      const isNameMatch = u.name === rawName || u.displayName === rawName;
      const isRoleMatch = u.safetyDutyRole === targetDutyRole ||
        (targetDutyRole === 'generalManager' && (u.selfInspectionApprovalRole === 'general_manager' || u.role === 'admin'));
      return isNameMatch && isRoleMatch;
    });

    // 2순위: 같은 사업장 + 이름 일치
    if (matches.length === 0) {
      matches = sameSiteUsers.filter(u => u.name === rawName || u.displayName === rawName);
    }

    // 3순위: 같은 사업장 + 담당 역할 일치
    if (matches.length === 0) {
      matches = sameSiteUsers.filter(u => {
        return u.safetyDutyRole === targetDutyRole ||
          (targetDutyRole === 'generalManager' && u.selfInspectionApprovalRole === 'general_manager');
      });
    }

    // 4순위: 전체 계정 중 이름 일치
    if (matches.length === 0) {
      matches = allUsers.filter(u => u.name === rawName || u.displayName === rawName);
    }

    const isMultiple = hasMultipleIndicator || matches.length > 1;
    return { user: matches.length >= 1 ? matches[0] : null, isMultiple };
  };

  // --- 3. 작성자 (안전보건관리담당자) 매핑 ---
  let writerResult: DailyLogApprovalMember | null = null;
  const rawSafetyManager = status?.safetyManager;

  if (!rawSafetyManager || !rawSafetyManager.name || !rawSafetyManager.name.trim()) {
    errors.push('사업장현황 조직도에 지정된 안전보건관리담당자가 없습니다.');
  } else {
    const { user: matchedWriter, isMultiple } = findMatchingUser(rawSafetyManager, 'safetyHealthManager');

    if (isMultiple) {
      errors.push('해당 역할(안전보건관리담당자)에 복수의 담당자가 등록되어 있습니다. 사업장현황 조직도에서 담당자를 한 명으로 정리해 주세요.');
    }

    if (matchedWriter) {
      const resolvedUid = matchedWriter.authUid || (matchedWriter as any).uid || matchedWriter.id;
      const resolvedAccountId = matchedWriter.id || matchedWriter.loginId || resolvedUid;

      if (matchedWriter.isActive === false) {
        errors.push(`안전보건관리담당자 계정(${matchedWriter.name})이 사용 중지 상태입니다.`);
      }

      writerResult = {
        uid: resolvedUid,
        accountId: resolvedAccountId,
        name: matchedWriter.name || rawSafetyManager.name.trim(),
        position: matchedWriter.position || '안전보건관리담당자',
        roleCode: 'safetyHealthManager',
        roleLabel: '안전보건관리담당자',
        siteId: normSite.siteId,
        appointedAt: rawSafetyManager.appointedDate || null
      };
    } else {
      errors.push(`안전보건관리담당자 '${rawSafetyManager.name.trim()}'이(가) 조직도에는 지정되어 있으나 로그인 사용자 계정이 연결되지 않았습니다. 사업장현황 조직도에서 계정을 연결해 주세요.`);
    }
  }

  // --- 4. 결재권자 (안전보건총괄책임자) 매핑 ---
  let approverResult: DailyLogApprovalMember | null = null;
  const rawGeneralManager = status?.generalManager;

  if (!rawGeneralManager || !rawGeneralManager.name || !rawGeneralManager.name.trim()) {
    errors.push('사업장현황 조직도에 지정된 안전보건총괄책임자(공장장)가 없습니다.');
  } else {
    const { user: matchedApprover, isMultiple } = findMatchingUser(rawGeneralManager, 'generalManager');

    if (isMultiple) {
      errors.push('해당 역할(안전보건총괄책임자)에 복수의 담당자가 등록되어 있습니다. 사업장현황 조직도에서 담당자를 한 명으로 정리해 주세요.');
    }

    if (matchedApprover) {
      const resolvedUid = matchedApprover.authUid || (matchedApprover as any).uid || matchedApprover.id;
      const resolvedAccountId = matchedApprover.id || matchedApprover.loginId || resolvedUid;

      if (matchedApprover.isActive === false) {
        errors.push(`안전보건총괄책임자 계정(${matchedApprover.name})이 사용 중지 상태입니다.`);
      }

      const approverNormSite = normalizeSiteId(matchedApprover.siteId || matchedApprover.workplaceId || matchedApprover.siteName);
      if (approverNormSite.siteId && approverNormSite.siteId !== normSite.siteId && matchedApprover.role !== 'admin') {
        errors.push(`안전보건총괄책임자의 사용자 계정 소속 사업장(${approverNormSite.siteName})이 업무일지 사업장(${normSite.siteName})과 다릅니다.`);
      }

      approverResult = {
        uid: resolvedUid,
        accountId: resolvedAccountId,
        name: matchedApprover.name || rawGeneralManager.name.trim(),
        position: matchedApprover.position || '안전보건총괄책임자',
        roleCode: 'generalManager',
        roleLabel: '안전보건총괄책임자',
        siteId: normSite.siteId,
        appointedAt: rawGeneralManager.appointedDate || null
      };
    } else {
      errors.push(`안전보건총괄책임자 '${rawGeneralManager.name.trim()}'이(가) 조직도에는 지정되어 있으나 로그인 사용자 계정이 연결되지 않았습니다. 사업장현황 조직도에서 계정을 연결해 주세요.`);
    }
  }

  return {
    writer: writerResult,
    approver: approverResult,
    errors
  };
}

/**
 * 기존 레거시 함수와의 상위 호환성 유지용 포장(Wrapper) 함수입니다.
 */
export function getWorkplaceSafetyPersonnel(siteId: string): WorkplaceSafetyPersonnel {
  const resolved = resolveDailyLogApprovalMembers({ siteId });

  return {
    safetyManager: resolved.writer ? {
      uid: resolved.writer.uid,
      accountId: resolved.writer.accountId,
      name: resolved.writer.name,
      originalPosition: resolved.writer.position,
      roleName: resolved.writer.roleLabel
    } : null,
    generalManager: resolved.approver ? {
      uid: resolved.approver.uid,
      accountId: resolved.approver.accountId,
      name: resolved.approver.name,
      originalPosition: resolved.approver.position,
      roleName: resolved.approver.roleLabel
    } : null,
    errors: resolved.errors.length > 0 ? {
      safetyManager: resolved.errors.find(e => e.includes('안전보건관리담당자')),
      generalManager: resolved.errors.find(e => e.includes('안전보건총괄책임자'))
    } : undefined
  };
}
