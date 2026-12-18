/**
 * @file safetyDutyRoles.ts
 * @description 사용자 계정의 담당 역할(SafetyDutyRole) 관련 공통 타입, 상수 및 레이블 정의 모듈입니다.
 */

export type SafetyDutyRole =
  | 'generalManager'
  | 'safetyHealthManager'
  | 'supervisor'
  | 'riskAssessmentManager'
  | 'generalUser';

export interface SafetyDutyRoleOption {
  value: SafetyDutyRole;
  label: string;
  description?: string;
}

export const SAFETY_DUTY_ROLES: readonly SafetyDutyRoleOption[] = [
  {
    value: 'generalManager',
    label: '안전보건총괄책임자',
    description: '사업장 안전보건 총괄 관리 책임자'
  },
  {
    value: 'safetyHealthManager',
    label: '안전보건관리담당자',
    description: '안전 및 보건 실무 관리 담당자'
  },
  {
    value: 'supervisor',
    label: '관리감독자',
    description: '현장 작업 및 지휘 감독자'
  },
  {
    value: 'riskAssessmentManager',
    label: '위험성평가관리담당자',
    description: '위험성평가 계획 및 실행 담당자'
  },
  {
    value: 'generalUser',
    label: '일반사용자',
    description: '일반 사업장 사용자'
  }
] as const;

export const SAFETY_DUTY_ROLE_LABELS: Record<SafetyDutyRole, string> = {
  generalManager: '안전보건총괄책임자',
  safetyHealthManager: '안전보건관리담당자',
  supervisor: '관리감독자',
  riskAssessmentManager: '위험성평가관리담당자',
  generalUser: '일반사용자'
};

export const DEFAULT_SAFETY_DUTY_ROLE: SafetyDutyRole = 'generalUser';

/**
 * @function getSafetyDutyRoleLabel
 * @description 전달받은 역할 코드가 유효하면 한국어 레이블을 반환하고, 없거나 미정의된 경우 기본값 '일반사용자' 레이블을 반환합니다.
 */
export function getSafetyDutyRoleLabel(role?: string | null): string {
  if (!role) return SAFETY_DUTY_ROLE_LABELS.generalUser;
  return SAFETY_DUTY_ROLE_LABELS[role as SafetyDutyRole] || SAFETY_DUTY_ROLE_LABELS.generalUser;
}

/**
 * @function normalizeSafetyDutyRole
 * @description 전달받은 역할 코드가 허용된 5개 값 중 하나인지 검증 후, 정규화된 SafetyDutyRole을 반환합니다.
 */
export const SAFETY_DUTY_ROLE_ALIASES: Record<string, SafetyDutyRole> = {
  // 영문 코드
  generalmanager: 'generalManager',
  safetyhealthmanager: 'safetyHealthManager',
  supervisor: 'supervisor',
  riskassessmentmanager: 'riskAssessmentManager',
  generaluser: 'generalUser',

  // 공식 및 호환 한글명
  안전보건총괄책임자: 'generalManager',
  안전보건관리담당자: 'safetyHealthManager',
  관리감독자: 'supervisor',
  위험성평가관리담당자: 'riskAssessmentManager',
  위험성평가담당자: 'riskAssessmentManager',
  일반사용자: 'generalUser'
};

/**
 * @function parseSafetyDutyRole
 * @description 전달받은 값(한글 역할명, 내부 영문 코드, 호환 별칭 등)을 엄격히 분석하여 유효한 SafetyDutyRole 또는 null을 반환합니다.
 * 빈 값이나 허용되지 않는 값인 경우 generalUser로 자동 반환하지 않고 null을 반환합니다.
 */
export function parseSafetyDutyRole(value: unknown): SafetyDutyRole | null {
  if (value === null || value === undefined) return null;
  const str = String(value)
    .replace(/^\uFEFF/, '') // UTF-8 BOM 제거
    .replace(/^["']|["']$/g, '') // 따옴표 제거
    .trim();

  if (!str) return null;

  // 1. Exact match in standard keys
  if (
    str === 'generalManager' ||
    str === 'safetyHealthManager' ||
    str === 'supervisor' ||
    str === 'riskAssessmentManager' ||
    str === 'generalUser'
  ) {
    return str as SafetyDutyRole;
  }

  // 2. Exact match in Korean labels
  if (str === '안전보건총괄책임자') return 'generalManager';
  if (str === '안전보건관리담당자') return 'safetyHealthManager';
  if (str === '관리감독자') return 'supervisor';
  if (str === '위험성평가관리담당자' || str === '위험성평가담당자') return 'riskAssessmentManager';
  if (str === '일반사용자') return 'generalUser';

  // 3. Normalized alias matching (공백 제거, 영문 소문자화)
  const normalizedKey = str.toLowerCase().replace(/\s+/g, '');
  if (SAFETY_DUTY_ROLE_ALIASES[normalizedKey]) {
    return SAFETY_DUTY_ROLE_ALIASES[normalizedKey];
  }

  const noSpaceKey = str.replace(/\s+/g, '');
  if (SAFETY_DUTY_ROLE_ALIASES[noSpaceKey]) {
    return SAFETY_DUTY_ROLE_ALIASES[noSpaceKey];
  }

  return null;
}

/**
 * @function normalizeSafetyDutyRole
 * @description 전달받은 역할 코드가 허용된 값 중 하나인지 검증 후, 정규화된 SafetyDutyRole을 반환합니다.
 * 미정의되거나 유효하지 않은 값일 경우 기본값 'generalUser'를 반환합니다. (기존 레거시 데이터 및 UI 호환용)
 */
export function normalizeSafetyDutyRole(role?: string | null): SafetyDutyRole {
  const parsed = parseSafetyDutyRole(role);
  return parsed || DEFAULT_SAFETY_DUTY_ROLE;
}
