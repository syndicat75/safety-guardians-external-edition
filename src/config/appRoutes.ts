/**
 * @file appRoutes.ts
 * @description SAFETY GUARDIANS 애플리케이션의 화면 식별자(activeScreen)와
 *              브라우저 URL 경로(Pathname) 간의 양방향 매핑 및 접근 권한 규칙을 관리하는
 *              단일 진실 공급원(Single Source of Truth) 모듈입니다.
 */

import { CurrentUser } from '../types';
import { isUserAdmin } from '../utils/authHelper';

/**
 * 시스템 내에서 렌더링 가능한 모든 코어 스크린 식별자 유니온 타입
 */
export type AppScreen =
  | 'LIST'
  | 'MAP'
  | 'TEMPLATE'
  | 'DASHBOARD'
  | 'INPUT'
  | 'WORKPLACE_STATUS'
  | 'ACTION_PLAN'
  | 'USER_MANAGEMENT'
  | 'IMPROVEMENT_ACTIONS'
  | 'IMPROVEMENT_REPORT'
  | 'FIREBASE_MANAGEMENT'
  | 'COMPANY_SETTINGS'
  | 'SCHEDULER'
  | 'COMPREHENSIVE_REPORT'
  | 'RECURRING_ISSUES'
  | 'CHECKLIST_VERSION_MANAGER'
  | 'SAFETY_DAILY_LOG'
  | 'NOTICE_MANAGEMENT'
  | 'INTEGRITY_CENTER'
  | 'EXECUTIVE_DASHBOARD'
  | 'EXECUTIVE_QUARTERLY_REPORT'
  | 'MONTHLY_CHECKLIST'
  | 'STORAGE_MANAGEMENT'
  | 'SELF_INSPECTION'
  | 'SAFETY_CALENDAR';

/**
 * 스크린 식별자 -> URL 경로 매핑 테이블
 */
export const SCREEN_TO_PATH: Record<AppScreen, string> = {
  NOTICE_MANAGEMENT: '/notices',
  MAP: '/workplaces/map',
  DASHBOARD: '/dashboard',
  EXECUTIVE_DASHBOARD: '/executive-dashboard',
  EXECUTIVE_QUARTERLY_REPORT: '/reports/quarterly',
  WORKPLACE_STATUS: '/workplaces/status',
  MONTHLY_CHECKLIST: '/inspections/monthly',
  SELF_INSPECTION: '/self-inspections',
  SAFETY_DAILY_LOG: '/daily-logs',
  SCHEDULER: '/schedule',
  TEMPLATE: '/checklist-templates',
  INPUT: '/inspections/new',
  LIST: '/inspections',
  ACTION_PLAN: '/improvement-requests',
  IMPROVEMENT_ACTIONS: '/improvement-actions',
  IMPROVEMENT_REPORT: '/reports/improvements',
  RECURRING_ISSUES: '/recurring-issues',
  CHECKLIST_VERSION_MANAGER: '/checklist-versions',
  USER_MANAGEMENT: '/users',
  FIREBASE_MANAGEMENT: '/admin/firebase',
  COMPANY_SETTINGS: '/admin/company',
  INTEGRITY_CENTER: '/admin/data-integrity',
  STORAGE_MANAGEMENT: '/admin/storage',
  COMPREHENSIVE_REPORT: '/reports/comprehensive',
  SAFETY_CALENDAR: '/calendar'
};

/**
 * URL 경로 -> 스크린 식별자 역방향 매핑 테이블
 */
export const PATH_TO_SCREEN: Record<string, AppScreen> = Object.entries(SCREEN_TO_PATH).reduce(
  (acc, [screen, path]) => {
    acc[path] = screen as AppScreen;
    return acc;
  },
  {} as Record<string, AppScreen>
);

/**
 * 관리자 전용 권한이 필요한 스크린 목록
 */
export const ADMIN_ONLY_SCREENS: readonly AppScreen[] = [
  'MAP',
  'DASHBOARD',
  'TEMPLATE',
  'USER_MANAGEMENT',
  'FIREBASE_MANAGEMENT',
  'COMPANY_SETTINGS',
  'INTEGRITY_CENTER',
  'STORAGE_MANAGEMENT',
  'EXECUTIVE_QUARTERLY_REPORT',
  'COMPREHENSIVE_REPORT'
] as const;

/**
 * 해당 스크린이 관리자 전용인지 판정합니다.
 */
export function isAdminOnlyScreen(screen: AppScreen): boolean {
  return ADMIN_ONLY_SCREENS.includes(screen);
}

/**
 * 브라우저 pathname 문자열을 정리합니다. (소문자화, 연속 슬래시/트레일링 슬래시 제거)
 */
export function normalizePath(pathname: string): string {
  if (!pathname) return '/';
  let clean = pathname.trim().toLowerCase();
  // 프로토콜이나 쿼리스트링/해시 제거 방어
  if (clean.includes('?')) clean = clean.split('?')[0];
  if (clean.includes('#')) clean = clean.split('#')[0];
  // 끝부분의 슬래시 제거 (루트 '/' 제외)
  clean = clean.replace(/\/+$/, '');
  return clean === '' ? '/' : clean;
}

/**
 * URL pathname으로부터 해당하는 AppScreen을 반환합니다.
 * 매칭되는 스크린이 없거나 유효하지 않은 경우 null을 반환합니다.
 */
export function getScreenFromPath(pathname: string): AppScreen | null {
  const normalized = normalizePath(pathname);
  if (normalized === '/' || normalized === '') {
    return null; // 루트는 권한에 따라 기본 화면으로 분기
  }

  // 정확 매칭
  if (PATH_TO_SCREEN[normalized]) {
    return PATH_TO_SCREEN[normalized];
  }

  // /inspections/:id/edit 등의 하위 상세 경로가 있을 경우 안전하게 INPUT으로 유도
  if (/^\/inspections\/[^/]+\/edit$/i.test(normalized)) {
    return 'INPUT';
  }

  return null;
}

/**
 * AppScreen에 매핑된 정규 URL 경로를 반환합니다.
 */
export function getRoutePath(screen: AppScreen): string {
  return SCREEN_TO_PATH[screen] || '/inspections';
}

/**
 * 사용자 권한에 따른 기본 첫 진입 화면을 반환합니다.
 * 관리자: MAP (/workplaces/map)
 * 사업장 사용자: LIST (/inspections)
 */
export function getDefaultScreenForUser(user: CurrentUser | null): AppScreen {
  if (isUserAdmin(user)) {
    return 'MAP';
  }
  return 'LIST';
}

/**
 * 요청된 대상 스크린이 현재 사용자 권한으로 안전하게 접근 가능한지 확인하고,
 * 권한이 부족하면 허용된 기본 화면으로 정규화하여 반환합니다.
 */
export function getValidScreenForUser(targetScreen: AppScreen | null | undefined, user: CurrentUser | null): AppScreen {
  if (!targetScreen) {
    return getDefaultScreenForUser(user);
  }

  const admin = isUserAdmin(user);
  if (isAdminOnlyScreen(targetScreen) && !admin) {
    // 비관리자가 관리자 전용 화면 접근 시 기본 화면인 LIST로 강제 변경
    return 'LIST';
  }

  return targetScreen;
}

/**
 * 미로그인 상태에서 사용자가 요청했던 대기 경로(pending path)를 sessionStorage에 저장/조회합니다.
 */
const PENDING_ROUTE_STORAGE_KEY = 'safety_guardians_pending_route';

export function savePendingRoute(pathname: string): void {
  try {
    const normalized = normalizePath(pathname);
    if (normalized !== '/' && normalized !== '') {
      sessionStorage.setItem(PENDING_ROUTE_STORAGE_KEY, normalized);
    }
  } catch (err) {
    console.warn('[ROUTER] Failed to save pending route', err);
  }
}

export function getPendingRoute(): string | null {
  try {
    return sessionStorage.getItem(PENDING_ROUTE_STORAGE_KEY);
  } catch (err) {
    return null;
  }
}

export function clearPendingRoute(): void {
  try {
    sessionStorage.removeItem(PENDING_ROUTE_STORAGE_KEY);
  } catch (err) {
    // 무시
  }
}
