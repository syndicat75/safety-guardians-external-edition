/**
 * @file firestoreSanitizer.ts
 * @description Firestore 저장 시 undefined 값을 제거하고 관리자/사업장 계정 데이터 정규화를 지원하는 세니타이저 모듈입니다.
 */

import { logFunctionCall } from './logger';
import { normalizeSafetyDutyRole } from '../constants/safetyDutyRoles';

/**
 * 객체 및 배열 내에 존재하는 모든 undefined 필드를 재귀적으로 감지하여 제거합니다.
 * null 및 다른 타입의 값들은 그대로 보존됩니다.
 * 
 * @function removeUndefinedDeep
 * @param {T} value - 정제할 대상 객체, 배열 또는 원시 값
 * @returns {T} undefined가 제거된 새로운 값
 */
export function removeUndefinedDeep<T>(value: T): T {
  logFunctionCall('firestoreSanitizer.removeUndefinedDeep', { hasValue: !!value });
  
  if (Array.isArray(value)) {
    return value.map(removeUndefinedDeep) as unknown as T;
  }

  if (value && typeof value === 'object') {
    const result: any = {};

    for (const [key, val] of Object.entries(value as any)) {
      if (val === undefined) continue;
      result[key] = removeUndefinedDeep(val);
    }

    return result as T;
  }

  return value;
}

/**
 * 객체 및 배열 내에 undefined 값이 존재하는지 재귀적으로 검사합니다.
 * 
 * @function hasUndefinedDeep
 * @param {any} value - 검사할 대상 데이터
 * @returns {boolean} undefined 값 존재 여부
 */
export function hasUndefinedDeep(value: any): boolean {
  logFunctionCall('firestoreSanitizer.hasUndefinedDeep', { hasValue: !!value });
  
  if (value === undefined) return true;

  if (Array.isArray(value)) {
    return value.some(hasUndefinedDeep);
  }

  if (value && typeof value === 'object') {
    return Object.values(value).some(hasUndefinedDeep);
  }

  return false;
}

/**
 * 사용자 계정 저장 전 데이터 구조를 정규화합니다.
 * 최고 관리자는 workplaceId, workplaceName, workplaceIds를 가지지 않으며,
 * 일반 사용자는 지정된 workplaceId 및 workplaceName를 반드시 포함합니다.
 * 
 * @function normalizeUserAccountForSave
 * @param {any} user - 사용자 계정 정보 객체
 * @returns {any} 정규화 및 undefined가 완벽하게 정제된 사용자 계정 저장용 객체
 */
export function normalizeUserAccountForSave(user: any): any {
  logFunctionCall('firestoreSanitizer.normalizeUserAccountForSave', { id: user.id, role: user.role });

  const isAdmin =
    user.role === 'admin' ||
    user.scope === 'all' ||
    user.permission === 'admin';

  const normalized: any = {
    ...user,
    role: user.role || 'viewer',
    scope: isAdmin ? 'all' : user.scope || 'workplace',
    canCloudSync: user.canCloudSync ?? true,
    updatedAt: new Date().toISOString(),
  };

  if (isAdmin) {
    delete normalized.workplaceId;
    delete normalized.workplaceName;
    delete normalized.workplaceIds;
    delete normalized.safetyDutyRole;
    delete normalized.safetyDutyRoleHistory;
  } else {
    normalized.workplaceId = user.workplaceId || '';
    normalized.workplaceName = user.workplaceName || '';
    if (normalized.role === 'site') {
      normalized.safetyDutyRole = normalizeSafetyDutyRole(user.safetyDutyRole);
    }
  }

  return removeUndefinedDeep(normalized);
}

/**
 * 런타임에 사용자 계정의 역할을 판단하고 admin 여부에 따른 필드를 조율하여 정규화합니다.
 * 
 * @function normalizeUserAccountForRuntime
 * @param {any} user - 사용자 계정 정보 객체
 * @returns {any} 런타임용 정규화가 완료된 계정 객체
 */
export function normalizeUserAccountForRuntime(user: any): any {
  logFunctionCall('firestoreSanitizer.normalizeUserAccountForRuntime', { id: user?.id, role: user?.role });

  const isAdmin =
    user?.role === 'admin' ||
    user?.scope === 'all' ||
    user?.permission === 'admin';

  const normalized = {
    ...user,
    role: user?.role || (isAdmin ? 'admin' : 'viewer'),
    scope: isAdmin ? 'all' : user?.scope || 'workplace',
    canCloudSync: user?.canCloudSync ?? true,
  };

  if (isAdmin) {
    delete normalized.workplaceId;
    delete normalized.workplaceName;
    delete normalized.workplaceIds;
  }

  return removeUndefinedDeep(normalized);
}

