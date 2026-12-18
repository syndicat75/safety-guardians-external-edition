/**
 * @file quotaManager.ts
 * @description Firebase/Firestore 일일 할당량(Quota) 초과 상태를 안전하고 정밀하게 관리하는 모듈입니다.
 *              기존의 무기한 영구 락(stale boolean flag) 버그를 방지하고,
 *              Firebase의 일일 무료 할당량 초기화 기준인 미국 태평양 시간(PT, America/Los_Angeles) 자정을
 *              기준으로 날짜 변경 시 자동 해제 및 재시도할 수 있도록 지원합니다.
 */

import { logFunctionCall, logEvent } from './logger';

export interface QuotaState {
  exceeded: boolean;
  detectedAt: string; // ISO 타임스탬프
  pacificDate: string; // YYYY-MM-DD (America/Los_Angeles)
  operationType: 'read' | 'write' | 'list' | 'unknown';
  errorMessage?: string;
  autoCleared?: boolean;
}

const STORAGE_KEY_QUOTA_STATE = 'safety_guardians_firestore_quota_state_v2';
const LEGACY_STORAGE_KEY = 'firestore_quota_exceeded';

/**
 * 현재 시점의 미국 태평양 시간(PT, America/Los_Angeles) 기준 YYYY-MM-DD 날짜 문자열을 반환합니다.
 * @returns {string} 미국 태평양 기준 YYYY-MM-DD
 */
export function getCurrentPacificDate(): string {
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });
    const parts = formatter.formatToParts(new Date());
    const year = parts.find(p => p.type === 'year')?.value || '2026';
    const month = parts.find(p => p.type === 'month')?.value || '01';
    const day = parts.find(p => p.type === 'day')?.value || '01';
    return `${year}-${month}-${day}`;
  } catch (e) {
    // Fallback: UTC - 8 hours
    const d = new Date(Date.now() - 8 * 3600 * 1000);
    return d.toISOString().slice(0, 10);
  }
}

/**
 * 현재 할당량 초과 상태를 조회합니다.
 * 만약 저장된 할당량 초과 날짜와 현재 미국 태평양 날짜가 다르면(즉, PT 자정이 지나 할당량이 리셋되었으면)
 * 자동으로 할당량 초과 상태를 해제(Auto-Clear)합니다.
 * @returns {QuotaState} 정규화된 할당량 상태 객체
 */
export function getQuotaState(): QuotaState {
  logFunctionCall('quotaManager.getQuotaState');
  const currentPTDate = getCurrentPacificDate();

  try {
    // 1. 레거시 구형 플래그('firestore_quota_exceeded') 발견 시 날짜 정보가 없는 stale 플래그이므로 즉시 제거만 수행 (신규 quota로 승계 금지)
    const legacyVal = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (legacyVal !== null) {
      localStorage.removeItem(LEGACY_STORAGE_KEY);
      if (typeof process !== 'undefined' && process.env?.NODE_ENV !== 'production') {
        console.info('[QuotaManager] Removed legacy quota flag because its detection date is unknown.');
      }
    }

    const raw = localStorage.getItem(STORAGE_KEY_QUOTA_STATE);
    if (!raw) {
      return {
        exceeded: false,
        detectedAt: '',
        pacificDate: currentPTDate,
        operationType: 'unknown'
      };
    }

    const state: QuotaState = JSON.parse(raw);

    // 날짜가 변경되었는지 검사 (Firebase는 PT 자정에 일일 사용량을 0으로 리셋함)
    if (state.exceeded && state.pacificDate && state.pacificDate !== currentPTDate) {
      console.log(`[QUOTA_AUTO_RESET] Pacific date changed from ${state.pacificDate} to ${currentPTDate}. Auto-clearing quota lock.`);
      logEvent('QUOTA_AUTO_RESET', `Quota auto-reset triggered (Date changed from ${state.pacificDate} to ${currentPTDate})`);
      
      const resetState: QuotaState = {
        exceeded: false,
        detectedAt: new Date().toISOString(),
        pacificDate: currentPTDate,
        operationType: 'unknown',
        autoCleared: true
      };
      localStorage.setItem(STORAGE_KEY_QUOTA_STATE, JSON.stringify(resetState));
      localStorage.removeItem(LEGACY_STORAGE_KEY);
      return resetState;
    }

    return state;
  } catch (e) {
    console.error('Failed to parse quota state:', e);
    return {
      exceeded: false,
      detectedAt: '',
      pacificDate: currentPTDate,
      operationType: 'unknown'
    };
  }
}

/**
 * 현재 할당량 초과 상태 여부를 불리언으로 반환합니다.
 * @returns {boolean} 초과 여부
 */
export function isQuotaCurrentlyExceeded(): boolean {
  const state = getQuotaState();
  return state.exceeded;
}

/**
 * Firestore 에러 발생 시 할당량 초과 상태를 기록합니다.
 * @param {'read' | 'write' | 'list' | 'unknown'} operationType - 실패한 작업 유형
 * @param {any} [error] - 원본 에러 객체
 */
export function setQuotaExceeded(
  operationType: 'read' | 'write' | 'list' | 'unknown' = 'unknown',
  error?: any
): void {
  logFunctionCall('quotaManager.setQuotaExceeded', { operationType, error: error?.message || String(error) });
  const currentPTDate = getCurrentPacificDate();
  const errorMessage = error instanceof Error ? error.message : (error ? String(error) : '');

  // 기존에 더 구체적인 operationType(read, write, list)이 저장되어 있다면 unknown으로 downgrade 방지
  let resolvedOperationType = operationType;
  try {
    const raw = localStorage.getItem(STORAGE_KEY_QUOTA_STATE);
    if (raw) {
      const existing: QuotaState = JSON.parse(raw);
      if (existing.exceeded && existing.pacificDate === currentPTDate) {
        if (operationType === 'unknown' && existing.operationType && existing.operationType !== 'unknown') {
          resolvedOperationType = existing.operationType;
        }
      }
    }
  } catch (e) {
    // ignore json parse errors
  }

  const state: QuotaState = {
    exceeded: true,
    detectedAt: new Date().toISOString(),
    pacificDate: currentPTDate,
    operationType: resolvedOperationType,
    errorMessage: errorMessage || undefined
  };

  try {
    localStorage.setItem(STORAGE_KEY_QUOTA_STATE, JSON.stringify(state));
    localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch (e) {
    console.warn('Failed to save quota state to localStorage:', e);
  }

  logEvent('QUOTA_EXCEEDED_SET', `Quota lock activated for operation [${resolvedOperationType}] on PT date [${currentPTDate}]`);
}

/**
 * 사용자가 수동으로 '다시 시도' 버튼을 누르거나 복구 시 할당량 상태를 강제 해제합니다.
 */
export function clearQuotaExceeded(): void {
  logFunctionCall('quotaManager.clearQuotaExceeded');
  const currentPTDate = getCurrentPacificDate();
  const state: QuotaState = {
    exceeded: false,
    detectedAt: new Date().toISOString(),
    pacificDate: currentPTDate,
    operationType: 'unknown'
  };

  try {
    localStorage.setItem(STORAGE_KEY_QUOTA_STATE, JSON.stringify(state));
    localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch (e) {
    console.warn('Failed to clear quota state from localStorage:', e);
  }

  logEvent('QUOTA_CLEARED_MANUAL', 'Quota lock manually cleared by user or recovery action.');
}

/**
 * 할당량 초과 안내용 정교한 한글 메시지를 생성합니다.
 * @param {QuotaState} [state] - 현재 할당량 상태 (생략 시 자동 조회)
 * @returns {{ title: string; description: string; resetGuide: string }} 포맷된 메시지 객체
 */
export function getQuotaExceededMessage(state?: QuotaState): {
  title: string;
  description: string;
  resetGuide: string;
} {
  const current = state || getQuotaState();
  const isWrite = current.operationType === 'write';
  const isRead = current.operationType === 'read' || current.operationType === 'list';

  let title = 'Firebase Firestore 일일 사용량 한도 도달 안내';
  let description = '클라우드 데이터베이스 일일 무료 한도가 일시적으로 초과되었습니다. 현재 저장된 로컬 캐시를 기반으로 안전하게 오프라인 조회가 유지됩니다.';

  if (isWrite) {
    title = 'Firestore 일일 쓰기(Write) 한도 초과';
    description = '클라우드 저장/수정 일일 무료 한도(20,000건)에 도달했습니다. 작성하신 점검표 및 사진은 안전하게 브라우저 로컬 저장소(IndexedDB)에 보존되며, 한도 리셋 후 자동으로 클라우드 동기화가 재개됩니다.';
  } else if (isRead) {
    title = 'Firestore 일일 읽기(Read) 한도 초과';
    description = '클라우드 조회 일일 무료 한도(50,000건)에 도달했습니다. 이전에 캐시된 최신 로컬 데이터로 화면이 정상 표시되며 데이터 손실은 발생하지 않습니다.';
  }

  const resetGuide = 'Firebase 일일 무료 할당량은 미국 태평양 시간(PT) 자정(한국 시간 오후 4시/5시) 기준으로 자동 초기화됩니다.';

  return { title, description, resetGuide };
}

/**
 * UI 상태 훅용 헬퍼 함수
 */
export function getQuotaExceededState() {
  const state = getQuotaState();
  return {
    isExceeded: state.exceeded,
    ...state
  };
}

/**
 * Quota 잠금 해제 별칭 함수
 */
export function resetQuotaState(): void {
  clearQuotaExceeded();
}

/**
 * 공통 표준 API 별칭 (Aliases for single source of truth)
 */
export const isFirestoreQuotaExceeded = isQuotaCurrentlyExceeded;
export const markFirestoreQuotaExceeded = setQuotaExceeded;
export const clearFirestoreQuotaExceeded = clearQuotaExceeded;
export const getFirestoreQuotaState = getQuotaState;

