/**
 * @file selfInspectionPermissions.ts
 * @description 자체점검 시스템의 사용자 권한(안전보건관리담당자, 관리감독자, 안전보건총괄책임자, 최고관리자) 판별 및
 *             점검 생성, 조회, 수정, 임시저장, 제출 권한을 제어하는 핵심 권한 유틸리티 모듈입니다.
 *             모든 함수는 호출 로그를 기록하며 엄격한 안전성 검증을 거칩니다.
 */

import { CurrentUser, SelfInspectionRecord } from '../types';
import { logFunctionCall } from './logger';
import { isUserAdmin } from './authHelper';
import { 
  SELF_INSPECTION_ROLE_DEFAULTS,
  getSelfInspectionRoleConfig 
} from '../config/selfInspectionConfig';

/**
 * @function isSelfInspectionSupervisor
 * @description 사용자가 '관리감독자(supervisor)' 역할인지 판정합니다.
 *              safetyDutyRole, position, duty, role 필드를 다각도로 검증합니다.
 * @param {CurrentUser | null} user - 검증 대상 사용자 객체
 * @returns {boolean} 관리감독자 여부
 */
export function isSelfInspectionSupervisor(user: CurrentUser | null): boolean {
  logFunctionCall('selfInspectionPermissions.isSelfInspectionSupervisor', { userId: user?.id });
  if (!user) return false;

  const dutyRole = user.safetyDutyRole;
  if (dutyRole === 'supervisor') return true;

  const pos = (user.position || '').trim();
  const duty = (user.duty || '').trim();
  const role = (user.role || '').trim();

  if (pos.includes('관리감독자') || duty.includes('관리감독자') || role.toLowerCase() === 'supervisor') {
    return true;
  }

  return false;
}

/**
 * @function isSelfInspectionSafetyManager
 * @description 사용자가 '안전보건관리담당자(safetyHealthManager)' 역할인지 판정합니다.
 * @param {CurrentUser | null} user - 검증 대상 사용자 객체
 * @returns {boolean} 안전보건관리담당자 여부
 */
export function isSelfInspectionSafetyManager(user: CurrentUser | null): boolean {
  logFunctionCall('selfInspectionPermissions.isSelfInspectionSafetyManager', { userId: user?.id });
  if (!user) return false;

  const dutyRole = user.safetyDutyRole;
  if (dutyRole === 'safetyHealthManager') return true;

  const pos = (user.position || '').trim();
  const duty = (user.duty || '').trim();

  if (pos.includes('안전보건관리담당자') || duty.includes('안전보건관리담당자') || pos.includes('안전관리자') || pos.includes('보건관리자')) {
    return true;
  }

  return false;
}

/**
 * @function isSelfInspectionGeneralManager
 * @description 사용자가 '안전보건총괄책임자(generalManager)' 역할인지 판정합니다.
 *              계정의 canonical safetyDutyRole을 최우선으로 하고, 자체점검 결재 역할 및 레거시 직책/업무명도 호환합니다.
 * @param {CurrentUser | null} user - 검증 대상 사용자 객체
 * @returns {boolean} 안전보건총괄책임자 여부
 */
export function isSelfInspectionGeneralManager(user: CurrentUser | null): boolean {
  logFunctionCall('selfInspectionPermissions.isSelfInspectionGeneralManager', { userId: user?.id });
  if (!user) return false;

  if (user.safetyDutyRole === 'generalManager') return true;
  if (user.selfInspectionApprovalRole === 'general_manager') return true;

  const pos = (user.position || '').trim();
  const duty = (user.duty || '').trim();
  const role = String(user.role || '').trim().toLowerCase();

  if (
    pos.includes('안전보건총괄책임자') ||
    duty.includes('안전보건총괄책임자') ||
    role === 'generalmanager' ||
    role === 'general_manager' ||
    role === 'sitemanager' ||
    role === 'site_manager' ||
    role === '안전보건총괄책임자'
  ) {
    return true;
  }

  return false;
}

/**
 * @function isSelfInspectionAdmin
 * @description 사용자가 자체점검 관리자(최고관리자 또는 본사 관리자)인지 판정합니다.
 * @param {CurrentUser | null} user - 검증 대상 사용자 객체
 * @returns {boolean} 관리자 여부
 */
export function isSelfInspectionAdmin(user: CurrentUser | null): boolean {
  logFunctionCall('selfInspectionPermissions.isSelfInspectionAdmin', { userId: user?.id });
  if (!user) return false;
  return isUserAdmin(user) || user.role === 'admin' || user.id === 'admin';
}

/**
 * @function canUserAccessSelfInspection
 * @description 사용자가 사업장 자체점검 메뉴 및 화면에 접근할 수 있는지 검증합니다.
 *              관리자, 안전보건관리담당자, 관리감독자, 사업장 계정 모두 허용됩니다.
 * @param {CurrentUser | null} user - 검증 대상 사용자 객체
 * @returns {boolean} 접근 가능 여부
 */
export function canUserAccessSelfInspection(user: CurrentUser | null): boolean {
  logFunctionCall('selfInspectionPermissions.canUserAccessSelfInspection', { userId: user?.id });
  if (!user) return false;
  return true; // 로그인한 모든 정상 사용자는 자체점검 메뉴 열람 가능
}

/**
 * @function canUserCreateSelfInspection
 * @description 사용자가 새로운 자체점검(수시점검 또는 배포점검)을 등록하고 시작할 수 있는지 검증합니다.
 *              안전보건관리담당자뿐 아니라 관리감독자도 직접 점검을 시작할 수 있습니다.
 * @param {CurrentUser | null} user - 검증 대상 사용자 객체
 * @returns {boolean} 점검 등록 및 시작 가능 여부
 */
export function canUserCreateSelfInspection(user: CurrentUser | null): boolean {
  logFunctionCall('selfInspectionPermissions.canUserCreateSelfInspection', { userId: user?.id });
  if (!user) return false;
  if (isSelfInspectionAdmin(user)) return true;
  if (isSelfInspectionSafetyManager(user)) return true;
  if (isSelfInspectionSupervisor(user)) return true;

  // 일반 사업장 계정도 점검 수행 가능
  if (user.role === 'site' || Boolean(user.workplaceId) || Boolean(user.siteId)) {
    return true;
  }

  return false;
}

/**
 * @function canUserEditRecord
 * @description 점검 기록 문서(임시저장/반려 상태)를 수정 또는 이어쓸 수 있는지 검증합니다.
 *              - 최고관리자: 관리 및 교정 수정 가능
 *              - 안전보건관리담당자: 소속 사업장의 임시저장/반려 점검표 수정 가능
 *              - 관리감독자: 본인이 작성자/점검자인 점검표 또는 미할당된 사업장 임시저장 점검표 수정 가능
 * @param {CurrentUser | null} user - 검증 대상 사용자 객체
 * @param {SelfInspectionRecord} record - 검증 대상 점검 기록 문서
 * @returns {boolean} 수정 및 이어쓰기 가능 여부
 */
export function canUserEditRecord(user: CurrentUser | null, record: SelfInspectionRecord): boolean {
  logFunctionCall('selfInspectionPermissions.canUserEditRecord', { userId: user?.id, recordId: record?.id });
  if (!user || !record) return false;

  // 임시저장(draft) 또는 반려(rejected, returned) 상태만 수정 가능
  const isEditableStatus = record.status === 'draft' || record.status === 'rejected' || record.status === 'returned';
  if (!isEditableStatus) return false;

  // 관리자는 수정 가능
  if (isSelfInspectionAdmin(user)) return true;

  const currentUserId = user.id || '';
  const isOwnRecord = (record.inspectorUid === currentUserId) || (record.createdByUid === currentUserId);

  // 본인이 작성/수행한 점검표인 경우 관리감독자, 안전관리담당자 누구나 수정 가능
  if (isOwnRecord) return true;

  // 안전보건관리담당자는 소속 사업장의 임시저장/반려 점검표 전반 수정 가능
  if (isSelfInspectionSafetyManager(user)) {
    const userSite = user.workplaceId || user.siteId || user.canonicalWorkplaceId;
    return Boolean(userSite && (record.siteId === userSite || record.siteId === `W${userSite}` || `W${record.siteId}` === userSite));
  }

  // 관리감독자의 경우 본인 점검표가 아니라면, 아직 점검자가 미지정된(비어있는) 사업장 임시저장 건인 경우 허용
  if (isSelfInspectionSupervisor(user)) {
    const userSite = user.workplaceId || user.siteId || user.canonicalWorkplaceId;
    const isSameSite = Boolean(userSite && (record.siteId === userSite || record.siteId === `W${userSite}` || `W${record.siteId}` === userSite));
    if (isSameSite && (!record.inspectorUid || record.inspectorUid === 'unassigned')) {
      return true;
    }
    return false;
  }

  // 기타 사업장 사용자 기본 처리
  const userSite = user.workplaceId || user.siteId || user.canonicalWorkplaceId;
  return Boolean(userSite && (record.siteId === userSite || record.siteId === `W${userSite}`));
}

/**
 * @function canUserSubmitRecord
 * @description 점검표를 안전보건총괄책임자에게 결재 제출할 수 있는지 검증합니다.
 * @param {CurrentUser | null} user - 현재 로그인 사용자 객체
 * @param {SelfInspectionRecord} record - 대상 점검표 레코드
 * @returns {boolean} 제출 가능 여부
 */
export function canUserSubmitRecord(user: CurrentUser | null, record: SelfInspectionRecord): boolean {
  logFunctionCall('selfInspectionPermissions.canUserSubmitRecord', { userId: user?.id, recordId: record?.id });
  return canUserEditRecord(user, record);
}

/**
 * @function getSelfInspectionUserRoleBadge
 * @description 자체점검 화면 상단에 표시할 정밀 사용자 역할 레이블 정보를 반환합니다.
 * @param {CurrentUser | null} user - 대상 사용자 객체
 * @returns {string} 화면 표시용 역할 문자열
 */
export function getSelfInspectionUserRoleBadge(user: CurrentUser | null): string {
  logFunctionCall('selfInspectionPermissions.getSelfInspectionUserRoleBadge', { userId: user?.id });
  if (!user) return '비로그인 사용자';

  if (isSelfInspectionAdmin(user)) {
    return '최고 관리자 (어드민)';
  }

  const sitePrefix = user.siteName || '지정 사업장';

  // 총괄책임자는 canonical 역할을 우선 적용합니다.
  // 레거시 position/duty 값이 '안전관리자' 등으로 남아 있어도 잘못 하향 분류되지 않게 합니다.
  if (isSelfInspectionGeneralManager(user)) {
    return `${sitePrefix} 안전보건총괄책임자`;
  }

  if (isSelfInspectionSupervisor(user)) {
    return `${sitePrefix} 관리감독자`;
  }

  if (isSelfInspectionSafetyManager(user)) {
    return `${sitePrefix} 안전보건관리담당자`;
  }

  return `${sitePrefix} 담당자`;
}

/**
 * @function getDefaultInspectorPosition
 * @description 점검 작성 시 점검자 직책 입력란의 기본 추천값을 반환합니다.
 *              관리감독자인 경우 '관리감독자', 안전보건담당자인 경우 '안전보건관리담당자'로 자동 맞춤됩니다.
 * @param {CurrentUser | null} user - 현재 로그인 사용자 객체
 * @returns {string} 기본 직책 명칭
 */
export function getDefaultInspectorPosition(user: CurrentUser | null): string {
  logFunctionCall('selfInspectionPermissions.getDefaultInspectorPosition', { userId: user?.id });
  if (!user) return '점검자';

  if (user.position && user.position.trim()) {
    return user.position.trim();
  }

  if (isSelfInspectionSupervisor(user)) {
    return SELF_INSPECTION_ROLE_DEFAULTS.supervisor.defaultPosition;
  }

  if (isSelfInspectionSafetyManager(user)) {
    return SELF_INSPECTION_ROLE_DEFAULTS.safetyHealthManager.defaultPosition;
  }

  return '점검자';
}

/**
 * @function getDefaultInspectorOrgRole
 * @description 전자확인 저장 시 서명자의 조직 내 역할 명칭을 반환합니다.
 * @param {CurrentUser | null} user - 현재 로그인 사용자 객체
 * @param {string | undefined} fallbackRole - 조직도 상의 fallback 역할명
 * @returns {string} 조직 내 역할 명칭
 */
export function getDefaultInspectorOrgRole(user: CurrentUser | null, fallbackRole?: string): string {
  logFunctionCall('selfInspectionPermissions.getDefaultInspectorOrgRole', { userId: user?.id });
  if (!user) return fallbackRole || '점검 수행자';

  // 계정에 등록된 canonical 안전업무 역할을 fallback 조직도 역할보다 우선합니다.
  if (isSelfInspectionGeneralManager(user)) {
    return SELF_INSPECTION_ROLE_DEFAULTS.generalManager.defaultOrgRole;
  }

  if (isSelfInspectionSupervisor(user)) {
    return SELF_INSPECTION_ROLE_DEFAULTS.supervisor.defaultOrgRole;
  }

  if (isSelfInspectionSafetyManager(user)) {
    return SELF_INSPECTION_ROLE_DEFAULTS.safetyHealthManager.defaultOrgRole;
  }

  return fallbackRole || '사업장 점검자';
}
