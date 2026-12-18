/**
 * @file config.ts
 * @description 애플리케이션 전반에서 사용되는 전역 설정값, 상수 및 스토리지 키 관리 파일입니다.
 */

import { logFunctionCall } from './utils/logger';
import { getIndustries } from './config/companyBranding';

/**
 * External Edition: 설치 시점의 한국시간 기준 현재 분기 코드 (예: "2027-Q1")
 */
export function currentKstQuarterCode(date: Date = new Date()): string {
  const kst = new Date(date.getTime() + 9 * 60 * 60 * 1000);
  return `${kst.getUTCFullYear()}-Q${Math.floor(kst.getUTCMonth() / 3) + 1}`;
}

function formatCurrentKstQuarterDisplay(): string {
  const [y, q] = currentKstQuarterCode().split('-Q');
  return `${y}년 ${q}분기`;
}

export const APP_CONFIG = {
  // 기본 기본 정보 설정
  DEFAULT_YEAR: 2026,
  DEFAULT_QUARTER: formatCurrentKstQuarterDisplay(),
  // 음성 인식 관련 상수 정의
  SPEECH: {
    MAX_RECOGNITION_TIME: 120000, // 최대 인식 시간: 2분 (120,000ms)
    WARNING_TIME: 110000,        // 종료 안내 경고 시간: 1분 50초 (110,000ms)
    NO_SPEECH_TIMEOUT: 20000,     // 묵음 자동 종료 시간: 20초 (20,000ms)
  },
  // 카카오 지도 API 키 (선택, VITE_KAKAO_MAP_API_KEY)
  KAKAO_MAP_API_KEY:
    (import.meta as any).env?.VITE_KAKAO_MAP_API_KEY ||
    (globalThis as any).KAKAO_MAP_API_KEY ||
    '',
  
  // 평가 가능한 업종 분류 목록 (관리자 [회사 정보 설정]에서 변경, Firestore system_settings/company)
  get INDUSTRIES(): string[] { return getIndustries(); },
  
  // 전체 배점 상수 정의
  MAX_TOTAL_SCORE: 400,
  
  // 대분류 배점 한도 정의
  DIVISION_LIMITS: {
    SYSTEM: 180,  // 안전보건관리체계 (우수 정렬)
    HAZARD: 200,  // 위험요인 파악 및 통제
    OTHER: 20     // 기타 (안전보건 직책자 평가)
  },
  
  // 등급 구분 기준 점수
  GRADE_LEVELS: {
    EXCELLENT: { label: '우수', minScore: 90, color: 'text-emerald-500 bg-emerald-50 border-emerald-200' }, // 90점 이상
    AVERAGE: { label: '보통', minScore: 80, color: 'text-amber-500 bg-amber-50 border-amber-200' },       // 80점 ~ 89.9점
    POOR: { label: '미흡', minScore: 0, color: 'text-rose-500 bg-rose-50 border-rose-200' }               // 80점 미만
  },
  
  // 로컬 스토리지 키 값 설정
  STORAGE_KEYS: {
    INPECTIONS: 'safety_guardians_inspections',
    CHECKLIST_TEMPLATES: 'safety_guardians_checklist_templates',
    ACTIVE_SESSION: 'safety_guardians_active_session',
    QUARTERS: 'safety_guardians_quarters',
    WORKPLACE_STATUS: 'safety_guardians_global_workplace_status',
    IMPROVEMENT_ACTIONS: 'safety_guardians_improvement_actions',
    IMPROVEMENT_ACTIONS_LAST_FETCHED: 'safety_guardians_improvement_actions_last_fetched',
    IMPROVEMENT_ACTIONS_CACHE_VERSION_KEY: 'safety_guardians_improvement_actions_cache_version',
    IMPROVEMENT_ACTIONS_CACHE_VERSION: 'v3_legacy_preserved',
    IMPROVEMENT_ACTIONS_ADMIN_SCOPE: 'admin_all',
    QUESTION_SET_VERSIONS: 'safety_guardians_question_set_versions',
    QUESTION_CHANGE_LOGS: 'safety_guardians_question_change_logs',
    ACCIDENTS: 'safety_guardians_accident_records'
  },
  // Firestore 컬렉션 이름 정의
  FIRESTORE_COLLECTIONS: {
    QUESTION_SET_VERSIONS: 'question_set_versions',
    QUESTION_CHANGE_LOGS: 'question_change_logs',
    INSPECTIONS: 'inspections',
    ACCIDENTS: 'accident_records'
  }
};

/**
 * 표준 재해사고 컬렉션 이름 상수 정의
 */
export const ACCIDENT_COLLECTION = 'accident_records';

/**
 * 분기 코드 내부값과 사용자 화면용 한글 표기명의 매핑 테이블입니다.
 */
export const QUARTER_MAP: Record<string, string> = {
  '2026-Q3': '2026년 3분기',
  '2026-Q4': '2026년 4분기',
  '2027-Q1': '2027년 1분기',
  '2027-Q2': '2027년 2분기',
  '2027-Q3': '2027년 3분기',
  '2027-Q4': '2027년 4분기',
  '2026-Q2': '2026년 2분기',
  '2026-Q1': '2026년 1분기',
  '2025-Q4': '2025년 4분기',
  '2025-Q3': '2025년 3분기',
};

/**
 * 사용자 화면용 한글 표기명과 분기 코드 내부값의 역매핑 테이블입니다.
 */
export const REVERSE_QUARTER_MAP: Record<string, string> = {
  '2026년 3분기': '2026-Q3',
  '2026년 4분기': '2026-Q4',
  '2027년 1분기': '2027-Q1',
  '2027년 2분기': '2027-Q2',
  '2027년 3분기': '2027-Q3',
  '2027년 4분기': '2027-Q4',
  '2026년 2분기': '2026-Q2',
  '2026년 1분기': '2026-Q1',
  '2025년 4분기': '2025-Q4',
  '2025년 3분기': '2025-Q3',
};

/**
 * 점검 분기 데이터를 화면에 적합한 한글 명칭으로 포맷팅합니다.
 * 
 * @param {string} q - 포맷팅할 대상 분기 문자열 (예: "2026-Q3" 또는 "2026년 3분기")
 * @returns {string} 변환 완료된 표시용 명칭
 */
export function formatQuarterToDisplay(q: string): string {
  // Silenced repetitive log to prevent rendering lag
  if (!q) return '';
  if (QUARTER_MAP[q]) return QUARTER_MAP[q];
  const match = q.match(/^(\d{4})-Q(\d)$/i);
  if (match) {
    return `${match[1]}년 ${match[2]}분기`;
  }
  return q;
}

/**
 * 점검 분기 데이터를 데이터베이스 저장을 위한 내부 코드 규격으로 포맷팅합니다.
 * 
 * @param {string} q - 포맷팅할 대상 분기 문자열 (예: "2026년 3분기" 또는 "2026-Q3")
 * @returns {string} 변환 완료된 데이터베이스용 코드
 */
export function formatQuarterToInternal(q: string): string {
  // Silenced repetitive log to prevent rendering lag
  if (!q) return '';
  if (REVERSE_QUARTER_MAP[q]) return REVERSE_QUARTER_MAP[q];
  const match = q.match(/^(\d{4})년\s*(\d)분기$/);
  if (match) {
    return `${match[1]}-Q${match[2]}`;
  }
  return q;
}

/**
 * 로컬 저장소(LocalStorage) 및 기본 정의 값으로부터 가용한 모든 점검 대상 시기(분기) 리스트를 로드합니다.
 * 내부 코드(예: "2026-Q2") 형태로 정규화하여 반환합니다.
 * 
 * @returns {string[]} 저장되어 동기화된 모든 점검 시기 코드 문자열 배열
 */
export function getSavedQuarters(): string[] {
  logFunctionCall('getSavedQuarters');
  const stored = localStorage.getItem(APP_CONFIG.STORAGE_KEYS.QUARTERS);
  if (stored) {
    try {
      const parsed = JSON.parse(stored);
      if (Array.isArray(parsed) && parsed.length > 0) {
        // 하위 호환성을 위해 한글 포맷은 내부 규격 코드로 일괄 자동 전환
        const standardized = parsed.map(q => formatQuarterToInternal(q));
        // 중복 제거
        return Array.from(new Set(standardized)) as string[];
      }
    } catch (e) {
      console.error('Failed to parse quarters from local storage', e);
    }
  }
  // 기본 설정 대상 분기 리스트 반환 (내부 코드 기준 정규화)
  const defaultQuarters = [currentKstQuarterCode()];
  localStorage.setItem(APP_CONFIG.STORAGE_KEYS.QUARTERS, JSON.stringify(defaultQuarters));
  return defaultQuarters;
}

/**
 * 변경된 점검 대상 시기(분기) 리스트를 로컬 저장소(LocalStorage)에 영속화 저장합니다.
 * 내부 코드 형태로 일괄 포맷팅하여 저장합니다.
 * 
 * @param {string[]} quarters - 영속화하여 동장 보장할 전체 점검 시기 코드/명칭 목록
 */
export function saveQuarters(quarters: string[]): void {
  logFunctionCall('saveQuarters', { quartersCount: quarters.length });
  const standardized = quarters.map(q => formatQuarterToInternal(q));
  localStorage.setItem(APP_CONFIG.STORAGE_KEYS.QUARTERS, JSON.stringify(standardized));
}

/**
 * 주어진 점수와 최대 획득 가능 총점을 계측삼아 해당하는 등급(우수, 보통, 미흡) 정보를 유동적으로 판정합니다.
 * 
 * @param score 총점 (실제 득점 수치)
 * @param maxScore 최대 상한선 점수 (동적 만점, 기본값 APP_CONFIG.MAX_TOTAL_SCORE)
 * @returns 등급 명칭 및 스타일 관련 정보 객체
 */
export function getGradeInfo(score: number, maxScore?: number) {
  logFunctionCall('getGradeInfo', { score, maxScore });

  let normalized = score;
  if (typeof score !== 'number' || !Number.isFinite(score)) {
    normalized = 0;
  } else if (score > 100 && maxScore && maxScore > 100) {
    normalized = (score / maxScore) * 100;
  }
  
  if (normalized >= 90) {
    return {
      grade: '우수',
      color: 'emerald',
      bgColor: 'bg-emerald-50',
      textColor: 'text-emerald-700',
      borderColor: 'border-emerald-300',
      markerColor: '#10b981'
    };
  } else if (normalized >= 80) {
    return {
      grade: '보통',
      color: 'amber',
      bgColor: 'bg-amber-50',
      textColor: 'text-amber-700',
      borderColor: 'border-amber-300',
      markerColor: '#f59e0b'
    };
  } else {
    return {
      grade: '미흡',
      color: 'rose',
      bgColor: 'bg-rose-50',
      textColor: 'text-rose-700',
      borderColor: 'border-rose-300',
      markerColor: '#f43f5e'
    };
  }
}
