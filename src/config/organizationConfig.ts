/**
 * @file organizationConfig.ts
 * @description 본사 조직명, 주요 담당부서명 및 기본 연락처 공통 설정 파일입니다.
 */

import { getCompanyBranding } from './companyBranding';

// External Edition: 연락처는 관리자 [회사 정보 설정 > 문의처] 값을 사용합니다.
export const HEAD_OFFICE_ORGANIZATION = {
  safetyDepartmentName: '본사 안전보건팀',
  get safetyDepartmentContact(): string { return getCompanyBranding().helpContact || ''; }
};

export const NOTICE_DEFAULTS = {
  department: '본사 안전보건팀',
  get contactInfo(): string { return getCompanyBranding().helpContact || ''; }
};

/**
 * @function normalizeDepartmentName
 * @description 부서명 표기 변형("본사안전보건팀" 등)을 "본사 안전보건팀"으로 정규화합니다.
 *              단, 법정 지정 용어나 다른 조직명은 변경하지 않습니다.
 * @param {unknown} value - 원본 부서명 문자열
 * @returns {string} 정규화된 부서명
 */
export function normalizeDepartmentName(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();

  if (
    trimmed === '본사안전보건팀' ||
    trimmed === '본사 안전 보건팀' ||
    trimmed === '안전보건팀'
  ) {
    return HEAD_OFFICE_ORGANIZATION.safetyDepartmentName;
  }

  return trimmed;
}
