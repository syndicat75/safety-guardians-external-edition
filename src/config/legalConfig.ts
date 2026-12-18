/**
 * @file legalConfig.ts
 * @description 법정검사 및 교육 만료관리에 필요한 기본 주기 설정값 및 만료 D-Day 알림 구간 등의 메타데이터를 집중 관리하는 환경 구성 파일입니다.
 */

import { logFunctionCall } from '../utils/logger';

/**
 * 법정 검사/교육 관련 통합 설정 상수
 */
export const LEGAL_CONFIG = {
  // 알림 발생 구간 설정 (만료일 기준 몇 일 전에 경보를 울릴 것인가)
  ALERT_THRESHOLDS: [90, 60, 30, 7, 0],

  // 기본 대한민국 시간대 설정
  TIMEZONE: 'Asia/Seoul',

  // 안전검사 기본 주기 설정 (년 단위)
  DEFAULT_INSPECTION_CYCLE: {
    value: 2,
    unit: 'year' as const,
  },

  // 법정교육 기본 주기 설정 (년 단위)
  DEFAULT_TRAINING_CYCLE: {
    value: 1,
    unit: 'year' as const,
  },

  // 첨부파일 지원 규격 정의
  ALLOWED_FILE_TYPES: ['application/pdf', 'image/jpeg', 'image/png'],
  MAX_FILE_SIZE_MB: 20,

  // UI 상태 텍스트 매핑 사전
  STATUS_LABELS: {
    safe: { text: '정상', color: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
    warning: { text: '만료예정', color: 'bg-amber-50 text-amber-700 border-amber-200' },
    expired: { text: '기한초과', color: 'bg-rose-50 text-rose-700 border-rose-200' },
  } as Record<string, { text: string; color: string }>
};

/**
 * 법정 안전검사 및 교육 선임 상태 그룹 타입 정의
 */
export type LegalStatusGroup =
  | "safe"
  | "warning"
  | "expired"
  | "unregistered"
  | "not_applicable";

/**
 * 개별 상태 메타데이터 스키마 인터페이스
 */
export interface LegalStatusMeta {
  text: string;
  color: string;
  group: LegalStatusGroup;
}

/**
 * 법정 세부 원본 상태 코드를 정형화된 한국어 라벨, 테일윈드 스타일 클래스 및 추상 그룹으로 매핑하는 사전 객체입니다.
 */
export const LEGAL_STATUS_META: Record<string, LegalStatusMeta> = {
  not_registered: {
    text: "미등록",
    color: "bg-slate-50 text-slate-600 border-slate-200",
    group: "unregistered"
  },

  valid: {
    text: "정상",
    color: "bg-emerald-50 text-emerald-700 border-emerald-200",
    group: "safe"
  },

  due_90: {
    text: "D-90 이내",
    color: "bg-amber-50 text-amber-700 border-amber-200",
    group: "warning"
  },

  due_60: {
    text: "D-60 이내",
    color: "bg-amber-50 text-amber-700 border-amber-200",
    group: "warning"
  },

  due_30: {
    text: "D-30 이내",
    color: "bg-orange-50 text-orange-700 border-orange-200",
    group: "warning"
  },

  due_7: {
    text: "D-7 이내",
    color: "bg-orange-50 text-orange-800 border-orange-300",
    group: "warning"
  },

  due_today: {
    text: "오늘 만료",
    color: "bg-rose-50 text-rose-700 border-rose-300",
    group: "warning"
  },

  expired: {
    text: "기한초과",
    color: "bg-rose-50 text-rose-700 border-rose-200",
    group: "expired"
  },

  not_performed: {
    text: "미실시",
    color: "bg-slate-100 text-slate-700 border-slate-300",
    group: "unregistered"
  },

  not_completed: {
    text: "미이수",
    color: "bg-slate-100 text-slate-700 border-slate-300",
    group: "unregistered"
  },

  not_applicable: {
    text: "대상외",
    color: "bg-slate-50 text-slate-500 border-slate-200",
    group: "not_applicable"
  },

  // 레거시 데이터 호환
  safe: {
    text: "정상",
    color: "bg-emerald-50 text-emerald-700 border-emerald-200",
    group: "safe"
  },

  warning: {
    text: "만료예정",
    color: "bg-amber-50 text-amber-700 border-amber-200",
    group: "warning"
  }
};

/**
 * 안전검사 및 교육상태 문자열에 대해 런타임 Null-Safe한 메타데이터 객체를 반환합니다.
 * @function getLegalStatusMeta
 * @param {string | null | undefined} rawStatus 로우 상태값
 * @returns {LegalStatusMeta} 매핑된 상태 메타데이터
 */
export function getLegalStatusMeta(rawStatus?: string | null): LegalStatusMeta {
  logFunctionCall('legalConfig.getLegalStatusMeta', { rawStatus });
  const status = String(rawStatus ?? "").trim();
  const meta = LEGAL_STATUS_META[status];
  if (meta) {
    return meta;
  }
  console.warn("[UNKNOWN_LEGAL_STATUS]", { rawStatus });
  return LEGAL_STATUS_META.not_registered;
}

/**
 * 상태 문자열에 매칭되는 만료 심각도 대그룹(safe | warning | expired 등)을 획득합니다.
 * @function getLegalStatusGroup
 * @param {string | null | undefined} rawStatus 로우 상태값
 * @returns {LegalStatusGroup} 추상 만료 등급 그룹
 */
export function getLegalStatusGroup(rawStatus?: string | null): LegalStatusGroup {
  logFunctionCall('legalConfig.getLegalStatusGroup', { rawStatus });
  return getLegalStatusMeta(rawStatus).group;
}

/**
 * 패치 빌드 버전 정합성 증명용 고유 식별자
 */
export const LEGAL_STATUS_PATCH_VERSION = "legal-status-v3-direct-fix";

// 기존 STATUS_LABELS 호환 덮어쓰기
(LEGAL_CONFIG as any).STATUS_LABELS = LEGAL_STATUS_META;

/**
 * 현재 법정검사 설정 메타데이터 상태를 로깅하고 반환하는 유틸리티성 헬퍼 함수입니다.
 * @function getLegalConfigSummary
 * @returns {typeof LEGAL_CONFIG} 법정관리 기본 설정 객체
 */
export function getLegalConfigSummary(): typeof LEGAL_CONFIG {
  logFunctionCall('legalConfig.getLegalConfigSummary');
  return LEGAL_CONFIG;
}
