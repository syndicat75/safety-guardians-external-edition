/**
 * @file selfInspectionConfig.ts
 * @description 사업장 자체점검(Self-Inspection) 시스템의 권한 체계, 역할 설정, 기본값 및 유효성 검증 규칙을 집중 관리하는 설정 모듈입니다.
 *             안전보건관리담당자뿐 아니라 관리감독자(supervisor)도 점검 수행, 임시저장, 결과 제출 권한을 갖도록 설정합니다.
 */

import { logFunctionCall } from '../utils/logger';
import { SafetyDutyRole } from '../constants/safetyDutyRoles';

/**
 * 자체점검 권한 역할 설정 객체
 */
export const SELF_INSPECTION_ROLES = {
  ADMIN: 'admin',
  SAFETY_HEALTH_MANAGER: 'safetyHealthManager',
  SUPERVISOR: 'supervisor',
  GENERAL_MANAGER: 'generalManager',
  SITE_USER: 'site_user'
} as const;

/**
 * 자체점검 수행 및 등록이 허용된 업무 역할 목록
 */
export const SELF_INSPECTION_PERMITTED_ROLES: readonly SafetyDutyRole[] = [
  'safetyHealthManager',
  'supervisor'
] as const;

/**
 * 역할별 한국어 명칭 및 점검자 기본 직책 매핑
 */
export const SELF_INSPECTION_ROLE_DEFAULTS = {
  supervisor: {
    label: '관리감독자',
    defaultPosition: '관리감독자',
    defaultOrgRole: '현장 관리감독자',
    canCreate: true,
    canEditOwn: true,
    canEditSite: false,
    canSubmit: true,
    canReview: false,
    description: '작업 현장 지휘 감독 및 자체점검 직접 수행자'
  },
  safetyHealthManager: {
    label: '안전보건관리담당자',
    defaultPosition: '안전보건관리담당자',
    defaultOrgRole: '사업장 안전보건관리담당자',
    canCreate: true,
    canEditOwn: true,
    canEditSite: true,
    canSubmit: true,
    canReview: true,
    description: '사업장 안전보건 총괄 실무 및 점검 현황 관리자'
  },
  generalManager: {
    label: '안전보건총괄책임자',
    defaultPosition: '공장장 (안전보건총괄책임자)',
    defaultOrgRole: '안전보건총괄책임자',
    canCreate: true,
    canEditOwn: true,
    canEditSite: true,
    canSubmit: true,
    canReview: true,
    description: '사업장 최고 책임자 및 최종 전자결재 승인권자'
  },
  admin: {
    label: '본사 안전보건팀 (어드민)',
    defaultPosition: '본사 안전관리자',
    defaultOrgRole: '본사 안전보건팀',
    canCreate: true,
    canEditOwn: true,
    canEditSite: true,
    canSubmit: true,
    canReview: true,
    description: '전사 자체점검 양식 배포, 승인 및 통계 관리자'
  }
} as const;

/**
 * 점검표 유효성 검사 기본 설정
 */
export const SELF_INSPECTION_VALIDATION = {
  MIN_PHOTO_COUNT_ON_DEFICIENCY: 1,
  REQUIRE_DEFICIENCY_DESCRIPTION: true,
  ALLOW_DRAFT_WITHOUT_PHOTOS: true,
  HASH_ALGORITHM: 'SHA-256',
  PHOTO_MAX_SIZE_BYTES: 5 * 1024 * 1024 // 5MB
} as const;

/**
 * @function getSelfInspectionRoleConfig
 * @description 주어진 역할 코드에 대응하는 자체점검 설정 객체를 반환합니다.
 * @param {string} role - 안전업무 역할 코드
 * @returns {object} 해당 역할의 설정 메타데이터
 */
export function getSelfInspectionRoleConfig(role?: string | null) {
  logFunctionCall('selfInspectionConfig.getSelfInspectionRoleConfig', { role });
  if (role === 'supervisor') return SELF_INSPECTION_ROLE_DEFAULTS.supervisor;
  if (role === 'safetyHealthManager') return SELF_INSPECTION_ROLE_DEFAULTS.safetyHealthManager;
  if (role === 'generalManager') return SELF_INSPECTION_ROLE_DEFAULTS.generalManager;
  if (role === 'admin' || role === 'super_admin') return SELF_INSPECTION_ROLE_DEFAULTS.admin;
  return null;
}
