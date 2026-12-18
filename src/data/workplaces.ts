/**
 * @file workplaces.ts
 * @description 사업장(주소지, 권역, 업종, 연락처) 목록과 조회 함수.
 *             목록은 Firestore `workplaces` 컬렉션에서 불러옵니다.
 */

import { Workplace } from '../types';
import { logFunctionCall } from '../utils/logger';

/**
 * 사업장 목록. 외부 배포판에는 기본 사업장이 없으며,
 * 관리자가 「사업장 현황」 화면에서 등록한 Firestore `workplaces` 컬렉션을 앱 시작 시 불러와 채웁니다
 * (utils/firebaseSync.ts > syncWorkplacesFromRemote → updateWorkplacesInPlace).
 */
export const WORKPLACES: Workplace[] = [];

// 초기 기본값 세팅 보강
WORKPLACES.forEach(w => {
  if (!w.status) w.status = 'active';
  if (!w.statusLabel) w.statusLabel = '운영중';
  if (w.isActive === undefined) w.isActive = true;
  if (w.isDeleted === undefined) w.isDeleted = false;
});

/**
 * 모든 세부 사업장 리스트를 반환합니다.
 * 
 * @returns 사업장 목록 전체
 */
export function getWorkplaces(): Workplace[] {
  logFunctionCall('getWorkplaces');
  return WORKPLACES;
}

/**
 * 사업장이 특정 연도의 운영/집계 대상인지 판정합니다.
 *
 * 운영종료 사업장은 종료연도까지는 과거자료 조회 대상으로 유지하고,
 * 그 다음 연도부터 신규 계획/점검/KPI 대상에서 제외합니다.
 */
export function isWorkplaceAvailableForYear(workplace: Workplace, year: number): boolean {
  if (!workplace || !Number.isFinite(year)) return false;

  // 완전 숨김(soft-delete)은 연도와 무관하게 일반 운영 목록에서 제외
  if (workplace.isDeleted === true) return false;

  const openedYear = workplace.openedAt?.match(/^(\d{4})/)?.[1];
  if (openedYear && year < Number(openedYear)) return false;

  const closedYearFromDate = workplace.closedAt?.match(/^(\d{4})/)?.[1];
  const operationalThroughYear =
    typeof workplace.operationalThroughYear === 'number'
      ? workplace.operationalThroughYear
      : closedYearFromDate
        ? Number(closedYearFromDate)
        : null;

  if (operationalThroughYear !== null && year > operationalThroughYear) {
    return false;
  }

  // 운영종료인데 종료연도 정보가 없는 레거시 데이터는
  // 현재 연도까지의 과거자료는 보존하고 다음 연도부터 제외합니다.
  if (workplace.status === 'closed' && operationalThroughYear === null) {
    return year <= new Date().getFullYear();
  }

  // 점검중지는 해당 중지 연도 이후 신규 운영 대상에서는 제외하되
  // 중지 이전 과거 연도 자료는 조회 가능하게 유지합니다.
  if (workplace.status === 'paused') {
    const pausedYear = workplace.pausedAt?.match(/^(\d{4})/)?.[1];
    if (!pausedYear) return workplace.isActive !== false;
    return year < Number(pausedYear);
  }

  // 그 외 비활성 상태는 현재/미래 운영 목록에서 제외
  if (workplace.isActive === false && workplace.status !== 'closed') return false;

  return true;
}

/**
 * 특정 연도 기준으로 조회/운영 대상 사업장 목록을 반환합니다.
 */
// A head office is a normal administrative workplace, not a factory regular-inspection target.
export function isHeadOfficeWorkplace(workplace?: Pick<Workplace, 'name'> | null): boolean {
  return /^본사(?:\s|[（(]|$)/.test(String(workplace?.name || '').trim());
}
export function getRegularInspectionWorkplacesForYear(year: number): Workplace[] {
  return getWorkplacesForYear(year).filter(w => !isHeadOfficeWorkplace(w));
}

export function getWorkplacesForYear(year: number): Workplace[] {
  logFunctionCall('getWorkplacesForYear', { year });
  return WORKPLACES.filter(w => isWorkplaceAvailableForYear(w, year));
}

/**
 * ID에 기반하여 사업장 세부 정보를 단 건 조회합니다.
 * 
 * @param id 사업장 고유 ID
 * @returns 해당하는 단일 사업장, 없을 시 undefined
 */
export function getWorkplaceById(id: string): Workplace | undefined {
  logFunctionCall('getWorkplaceById', { id });
  return WORKPLACES.find(w => w.id === id);
}

/**
 * 전역 WORKPLACES 배열을 메모리 누수나 참조 깨짐 없이 인플레이스로 갱신합니다.
 * 이를 통해 기존에 WORKPLACES 상수를 직접 임포트하여 사용하는 컴포넌트들도 모두 최신 데이터를 보게 됩니다.
 */
export function updateWorkplacesInPlace(newList: Workplace[]): void {
  logFunctionCall('updateWorkplacesInPlace', { count: newList.length });
  WORKPLACES.length = 0;
  WORKPLACES.push(...newList);
}
