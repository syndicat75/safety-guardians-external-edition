/**
 * @file accidentUtils.ts
 * @description 재해사고 데이터 정제, ID 기반 중복 제거 및 가산 대상 여부 판정을 위한 공통 유틸리티 모듈입니다.
 *              Firestore 및 로컬 스토리지의 하이브리드 소스로부터 유입된 사고 기록 데이터를 단일 기준으로 병합/정제합니다.
 */

import { AccidentRecord } from '../types';
import { logFunctionCall } from './logger';

/**
 * 사고 기록이 통계 및 목록 계산에 포함될 수 있는지 여부를 판정합니다.
 * @function isCountableAccident
 * @param {AccidentRecord} acc - 검사할 사고 기록 객체
 * @returns {boolean} 집계 대상인 경우 true, 제외 대상인 경우 false
 */
export function isCountableAccident(acc: AccidentRecord): boolean {
  logFunctionCall('accidentUtils.isCountableAccident', { id: acc?.id, status: acc?.status });
  if (!acc) return false;

  // soft deleted인 경우 제외
  if (acc.isDeleted === true) return false;

  // status가 draft, temporary, cancelled인 경우 통계 집계에서 제외
  const statusStr = acc.status as string;
  if (statusStr === 'draft' || statusStr === 'temporary' || statusStr === 'cancelled') {
    return false;
  }

  // 필수 필드(siteId 또는 siteName)가 유실되었거나 유효하지 않은 경우 제외
  if (!acc.siteId && !acc.siteName) {
    return false;
  }

  return true;
}

/**
 * 유입된 사고 리스트에서 동일한 ID 또는 관련 ID(임시저장-등록 본문 간의 부모자식 관계)를 분석하여 중복을 원천 제거합니다.
 * @function deduplicateAccidentsById
 * @param {AccidentRecord[]} list - 중복이 포함되어 있을 수 있는 사고 기록 배열
 * @returns {AccidentRecord[]} 중복이 완벽하게 제거된 유니크 사고 기록 배열
 */
export function deduplicateAccidentsById(list: AccidentRecord[]): AccidentRecord[] {
  logFunctionCall('accidentUtils.deduplicateAccidentsById', { inputLength: list?.length });
  if (!list || list.length === 0) return [];

  // 1단계: 각 ID 별로 가장 신뢰할 만한 단일 본문 선별 (최신성 및 진척도 기준)
  const idGroups: Record<string, AccidentRecord[]> = {};
  list.forEach(item => {
    if (!item || !item.id) return;
    if (!idGroups[item.id]) {
      idGroups[item.id] = [];
    }
    idGroups[item.id].push(item);
  });

  const bestRecordsMap: Record<string, AccidentRecord> = {};
  const statusPrecedence: Record<string, number> = {
    closed: 4,
    under_review: 3,
    registered: 2,
    draft: 1
  };

  Object.entries(idGroups).forEach(([id, group]) => {
    if (group.length === 1) {
      bestRecordsMap[id] = group[0];
      return;
    }

    // 동일 ID가 복수 유입된 경우 정밀 우선순위 선별
    group.sort((a, b) => {
      // 1. updatedAt 최신 기준
      const timeA = new Date(a.updatedAt || a.createdAt || 0).getTime();
      const timeB = new Date(b.updatedAt || b.createdAt || 0).getTime();
      if (timeA !== timeB) {
        return timeB - timeA; // 내림차순 (최신이 먼저)
      }

      // 2. 상태 진척도 우선 기준
      const precA = statusPrecedence[a.status || ''] || 0;
      const precB = statusPrecedence[b.status || ''] || 0;
      if (precA !== precB) {
        return precB - precA; // 내림차순
      }

      // 3. createdAt 최신 기준
      const createA = new Date(a.createdAt || 0).getTime();
      const createB = new Date(b.createdAt || 0).getTime();
      return createB - createA;
    });

    bestRecordsMap[id] = group[0];
  });

  // 2단계: 임시저장-등록 완료 간의 관계(draftOfId, sourceAccidentId) 추적을 통한 중복 제거
  // 임시저장 본문과 등록 완료 본문이 다른 ID로 동시에 로드되어 있는 경우,
  // 등록 완료가 있는 경우 임시저장(draft) 문서는 제외
  const uniqueRecords = Object.values(bestRecordsMap);
  const result: AccidentRecord[] = [];

  // 등록 완료/승인진행/승인완료된 문서를 먼저 식별할 수 있는 세트 생성
  const registeredIds = new Set<string>();
  uniqueRecords.forEach(r => {
    const rStatus = r.status as string;
    const rAny = r as any;
    if (rStatus !== 'draft' && rStatus !== 'temporary') {
      registeredIds.add(r.id);
      if (rAny.draftOfId) registeredIds.add(rAny.draftOfId);
      if (rAny.sourceAccidentId) registeredIds.add(rAny.sourceAccidentId);
    }
  });

  uniqueRecords.forEach(r => {
    const rStatus = r.status as string;
    const rAny = r as any;
    // 만약 상태가 draft 또는 temporary인데, 이 문서 또는 이 문서가 기반한 부모 문서가 이미 등록 완료되어 세트에 있다면 제외
    if (rStatus === 'draft' || rStatus === 'temporary') {
      if (registeredIds.has(r.id) || (rAny.draftOfId && registeredIds.has(rAny.draftOfId)) || (rAny.sourceAccidentId && registeredIds.has(rAny.sourceAccidentId))) {
        // 이미 등록된 정식 문서가 있으므로 임시본은 제외
        return;
      }
    }
    result.push(r);
  });

  return result;
}

/**
 * 리모트(Firestore)에서 로드한 사고 기록 목록과 로컬 캐시(LocalStorage) 목록을 단일 기준으로 안전하게 정제 병합합니다.
 * @function mergeAccidentSources
 * @param {AccidentRecord[]} remoteList - Firestore로부터 동기화 수렴된 목록
 * @param {AccidentRecord[]} localList - 로컬 스토리지에 캐시 보존되어 있던 목록
 * @returns {AccidentRecord[]} 정밀 가공 및 중복제거가 완료된 통합 목록
 */
export function mergeAccidentSources(remoteList: AccidentRecord[], localList: AccidentRecord[]): AccidentRecord[] {
  logFunctionCall('accidentUtils.mergeAccidentSources', { remoteLength: remoteList?.length, localLength: localList?.length });
  const combined = [...(remoteList || []), ...(localList || [])];
  return deduplicateAccidentsById(combined);
}
