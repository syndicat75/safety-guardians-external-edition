/**
 * @file storageCacheRegistry.ts
 * @description SAFETY GUARDIANS 로컬 스토리지 키의 중앙 분류 레지스트리 및 캐시 보안 정책 모듈입니다.
 *
 * [3등급 보안 분류 체계]
 * A. SAFE_CACHE (삭제 가능):
 *    - Firestore에서 언제든 다시 불러올 수 있는 목록/요약 캐시
 *    - TTL(유효기간) 캐시 및 last_fetched 타임스탬프
 *    - Firestore/IndexedDB 원본이 존재하는 과거 분기 문항표 캐시
 *    - 공지사항, 사고기록, 자체점검 조회 캐시 등
 *
 * B. CONDITIONAL (조건부 삭제):
 *    - 직전 분기 문항표 캐시
 *    - 오프라인 기본 마스터 데이터 (사업장 현황, 월간점검/법적점검 캐시)
 *    - 초경량 메타데이터 (용량 영향이 극히 미미한 플래그)
 *
 * C. PROTECTED (절대 자동삭제 금지):
 *    - 현재 작업/편집 중인 분기 문항표 (예: 2026-Q4)
 *    - 미동기화 점검 초안 및 작성 중인 점검 (inspectionDrafts, draft_*)
 *    - 미동기화 안전보건 업무일지 초안
 *    - 미전송 개선조치 및 재시도 큐
 *    - 미업로드 현장 사진 큐 및 전자서명 데이터
 *    - Firebase SDK 인증/토큰 저장소 (firebase:*, firebaseLocalStorageDb)
 *    - 사용자 로그인 세션 및 계정 정보 (safety_guardians_active_session)
 *    - 시스템 등록 분기 목록 (safety_guardians_quarters)
 */

import { getDefaultIndustry, getIndustries } from '../config/companyBranding';
import { getCurrentKoreaQuarter, parseQuarter } from './quarterUtils';

export type CacheSafetyLevel = 'SAFE_CACHE' | 'CONDITIONAL' | 'PROTECTED';

export interface CacheRegistryDefinition {
  prefix: string;
  category: string;
  label: string;
  defaultSafety: CacheSafetyLevel;
  ttlMs?: number;
  description: string;
}

/**
 * 프로젝트 내 로컬 스토리지 키 패턴 중앙 레지스트리
 */
export const CACHE_KEY_REGISTRY: readonly CacheRegistryDefinition[] = [
  // 1. Firebase SDK 내부 인증 및 시스템 (절대 보호)
  {
    prefix: 'firebase:',
    category: 'firebase_auth',
    label: 'Firebase 인증 토큰',
    defaultSafety: 'PROTECTED',
    description: 'Firebase SDK 로그인 토큰 및 인증 세션 (삭제 시 자동 로그아웃됨)'
  },
  {
    prefix: 'firebaseLocalStorageDb',
    category: 'firebase_auth',
    label: 'Firebase 인증 DB',
    defaultSafety: 'PROTECTED',
    description: 'Firebase SDK 내부 영구 인증 데이터'
  },
  {
    prefix: 'firebase-heartbeat',
    category: 'firebase_auth',
    label: 'Firebase 하트비트',
    defaultSafety: 'PROTECTED',
    description: 'Firebase 서비스 통신 식별자'
  },
  {
    prefix: 'firebase-installations',
    category: 'firebase_auth',
    label: 'Firebase 앱 인스톨',
    defaultSafety: 'PROTECTED',
    description: 'Firebase 앱 인스톨레이션 고유 식별자'
  },

  // 2. SAFETY GUARDIANS 사용자 세션 및 권한 (절대 보호)
  {
    prefix: 'safety_guardians_active_session',
    category: 'auth_session',
    label: '사용자 세션',
    defaultSafety: 'PROTECTED',
    description: '현재 로그인된 사용자 계정 및 권한 세션'
  },
  {
    prefix: 'safety_guardians_user_role',
    category: 'auth_session',
    label: '사용자 역할',
    defaultSafety: 'PROTECTED',
    description: '현재 접속자 역할 캐시'
  },
  {
    prefix: 'safety_guardians_user_accounts_cache',
    category: 'auth_accounts',
    label: '사용자 계정 목록',
    defaultSafety: 'PROTECTED',
    description: '전체 사용자 계정 정보 로컬 캐시'
  },
  {
    prefix: 'safety_guardians_users_accounts',
    category: 'auth_accounts',
    label: '사용자 계정 백업',
    defaultSafety: 'PROTECTED',
    description: '사용자 계정 정보 로컬 사본'
  },
  {
    prefix: 'safety_guardians_pending_route',
    category: 'system_config',
    label: '로그인 후 대기 경로',
    defaultSafety: 'PROTECTED',
    description: '로그인 완료 후 자동 리다이렉트 대상 URL'
  },

  // 3. 점검 초안 및 미동기화 업무 데이터 (절대 보호)
  {
    prefix: 'safety_guardians_inspection_draft_index',
    category: 'inspection_drafts',
    label: '점검 초안 인덱스',
    defaultSafety: 'PROTECTED',
    description: '작성 중이거나 미동기화된 현장 점검 임시저장 목록 색인'
  },
  {
    prefix: 'safety_guardians_inspections',
    category: 'inspections_local',
    label: '로컬 점검 기록',
    defaultSafety: 'PROTECTED',
    description: '현장 미동기화 점검 및 오프라인 임시저장 점검 원본'
  },
  {
    prefix: 'safety_guardians_daily_logs_',
    category: 'daily_logs',
    label: '업무일지 초안',
    defaultSafety: 'PROTECTED',
    description: '작성 중인 안전보건 관리업무일지 미동기화 초안'
  },
  {
    prefix: 'safety_guardians_failed_photo_uploads',
    category: 'upload_queue',
    label: '미업로드 사진 큐',
    defaultSafety: 'PROTECTED',
    description: '네트워크 불안정으로 업로드 대기 중인 현장 사진'
  },
  {
    prefix: 'accident_sig_',
    category: 'signatures',
    label: '전자서명 데이터',
    defaultSafety: 'PROTECTED',
    description: '재해사고 조사 및 점검 결재 서명 데이터'
  },

  // 4. 핵심 환경 설정 (절대 보호)
  {
    prefix: 'safety_guardians_quarters',
    category: 'system_config',
    label: '점검 분기 목록',
    defaultSafety: 'PROTECTED',
    description: '시스템에 등록된 전체 정기점검 분기 목록'
  },
  {
    prefix: 'safety_guardians_firestore_quota_state_v2',
    category: 'system_config',
    label: '할당량 상태',
    defaultSafety: 'PROTECTED',
    description: '미국 태평양 기준 자정 자동 리셋 일일 할당량 상태 객체'
  },
  {
    prefix: 'safety_guardians_storage_cleanup_last_checked',
    category: 'system_config',
    label: '캐시 점검 일시',
    defaultSafety: 'PROTECTED',
    description: '스토리지 자동 점검 최종 실행 일시'
  },
  {
    prefix: 'safety_guardians_storage_cleanup_last_meta',
    category: 'system_config',
    label: '최근 정리 기록',
    defaultSafety: 'PROTECTED',
    description: '스토리지 자동 정리 실행 결과 통계'
  },
  {
    prefix: 'safety_guardians_site_address_migration_version',
    category: 'system_config',
    label: '주소 마이그레이션 버전',
    defaultSafety: 'PROTECTED',
    description: '사업장 주소 데이터 마이그레이션 버전 플래그'
  },
  {
    prefix: 'inspection_seed_completed',
    category: 'system_config',
    label: '초기 시드 완료 플래그',
    defaultSafety: 'PROTECTED',
    description: '초기 데이터 시딩 완료 여부'
  },

  // 5. 점검 요약 및 목록 캐시 (SAFE_CACHE)
  {
    prefix: 'safety_guardians_summaries_',
    category: 'summaries_cache',
    label: '점검 요약 캐시',
    defaultSafety: 'SAFE_CACHE',
    ttlMs: 30 * 60 * 1000,
    description: '사업장별 점검 요약 목록 (클라우드에서 언제든 재조회 가능)'
  },
  {
    prefix: 'safety_guardians_summaries_last_fetched_',
    category: 'timestamp',
    label: '점검 요약 동기화 시각',
    defaultSafety: 'SAFE_CACHE',
    description: '점검 요약 최종 동기화 타임스탬프'
  },

  // 6. 공지사항 캐시 (SAFE_CACHE)
  {
    prefix: 'safety_guardians_notices_cache',
    category: 'notices_cache',
    label: '공지사항 목록 캐시',
    defaultSafety: 'SAFE_CACHE',
    ttlMs: 30 * 60 * 1000,
    description: '전체 공지사항 목록 로컬 캐시'
  },
  {
    prefix: 'safety_guardians_notices_last_fetched',
    category: 'timestamp',
    label: '공지사항 동기화 시각',
    defaultSafety: 'SAFE_CACHE',
    description: '공지사항 최종 동기화 타임스탬프'
  },
  {
    prefix: 'safety_guardians_recent_notices_cache',
    category: 'notices_cache',
    label: '최근 공지 배너 캐시',
    defaultSafety: 'SAFE_CACHE',
    ttlMs: 30 * 60 * 1000,
    description: '상단 롤링 공지 배너 캐시'
  },
  {
    prefix: 'safety_guardians_recent_notices_last_fetched',
    category: 'timestamp',
    label: '최근 공지 동기화 시각',
    defaultSafety: 'SAFE_CACHE',
    description: '최근 공지 최종 동기화 타임스탬프'
  },

  // 7. 자체점검 캐시 (SAFE_CACHE)
  {
    prefix: 'safety_guardians_self_actions_',
    category: 'self_inspection_cache',
    label: '자체점검 조치 캐시',
    defaultSafety: 'SAFE_CACHE',
    description: '자체점검 개선조치 목록 캐시'
  },
  {
    prefix: 'safety_guardians_self_records_',
    category: 'self_inspection_cache',
    label: '자체점검 기록 캐시',
    defaultSafety: 'SAFE_CACHE',
    description: '자체점검 완료 기록 목록 캐시'
  },
  {
    prefix: 'safety_guardians_self_tversions_',
    category: 'self_inspection_cache',
    label: '자체점검 버전 캐시',
    defaultSafety: 'SAFE_CACHE',
    description: '자체점검 양식 버전 캐시'
  },
  {
    prefix: 'safety_guardians_self_assignments_last_fetched',
    category: 'timestamp',
    label: '자체점검 배정 동기화 시각',
    defaultSafety: 'SAFE_CACHE',
    description: '자체점검 배정 타임스탬프'
  },
  {
    prefix: 'safety_guardians_self_histories_last_fetched',
    category: 'timestamp',
    label: '자체점검 이력 동기화 시각',
    defaultSafety: 'SAFE_CACHE',
    description: '자체점검 이력 타임스탬프'
  },
  {
    prefix: 'safety_guardians_self_templates_last_fetched',
    category: 'timestamp',
    label: '자체점검 양식 동기화 시각',
    defaultSafety: 'SAFE_CACHE',
    description: '자체점검 양식 타임스탬프'
  },

  // 8. 월간점검 및 법적의무 타임스탬프 (SAFE_CACHE)
  {
    prefix: 'sg_monthly_checklist_templates_last_fetched',
    category: 'timestamp',
    label: '월간 양식 동기화 시각',
    defaultSafety: 'SAFE_CACHE',
    description: '월간 점검 양식 동기화 타임스탬프'
  },
  {
    prefix: 'sg_monthly_config_',
    category: 'timestamp',
    label: '월간 설정 동기화 시각',
    defaultSafety: 'SAFE_CACHE',
    description: '월간 점검 설정 동기화 타임스탬프'
  },
  {
    prefix: 'sg_monthly_record_',
    category: 'timestamp',
    label: '월간 기록 동기화 시각',
    defaultSafety: 'SAFE_CACHE',
    description: '월간 점검 기록 동기화 타임스탬프'
  },
  {
    prefix: 'sg_monthly_admin_records_',
    category: 'timestamp',
    label: '월간 관리자 기록 동기화 시각',
    defaultSafety: 'SAFE_CACHE',
    description: '월간 관리자 기록 동기화 타임스탬프'
  },
  {
    prefix: 'sg_legal_assets_',
    category: 'timestamp',
    label: '법적 설비 동기화 시각',
    defaultSafety: 'SAFE_CACHE',
    description: '법적 설비 목록 동기화 타임스탬프'
  },
  {
    prefix: 'sg_legal_insp_hist_',
    category: 'timestamp',
    label: '법적 점검이력 동기화 시각',
    defaultSafety: 'SAFE_CACHE',
    description: '법적 점검 이력 동기화 타임스탬프'
  },
  {
    prefix: 'sg_legal_train_hist_',
    category: 'timestamp',
    label: '법적 교육이력 동기화 시각',
    defaultSafety: 'SAFE_CACHE',
    description: '법적 교육 이력 동기화 타임스탬프'
  },
  {
    prefix: 'sg_legal_trainings_',
    category: 'timestamp',
    label: '법적 교육 동기화 시각',
    defaultSafety: 'SAFE_CACHE',
    description: '법적 교육 목록 동기화 타임스탬프'
  },

  // 9. 재해사고 및 개선조치 타임스탬프 (SAFE_CACHE)
  {
    prefix: 'safety_guardians_improvement_actions_last_fetched',
    category: 'timestamp',
    label: '개선조치 동기화 시각',
    defaultSafety: 'SAFE_CACHE',
    description: '개선조치 목록 동기화 타임스탬프'
  },
  {
    prefix: 'safety_guardians_inspection_schedules_last_fetched',
    category: 'timestamp',
    label: '점검일정 동기화 시각',
    defaultSafety: 'SAFE_CACHE',
    description: '점검 일정 동기화 타임스탬프'
  },
  {
    prefix: 'safety_guardians_accident_records_last_fetched',
    category: 'timestamp',
    label: '재해사고 동기화 시각',
    defaultSafety: 'SAFE_CACHE',
    description: '재해사고 목록 동기화 타임스탬프'
  },
  {
    prefix: 'safety_guardians_accidents_last_fetched',
    category: 'timestamp',
    label: '재해사고 동기화 시각',
    defaultSafety: 'SAFE_CACHE',
    description: '재해사고 최종 동기화 타임스탬프'
  },
  {
    prefix: 'workplace_status_fetched_time',
    category: 'timestamp',
    label: '사업장현황 동기화 시각',
    defaultSafety: 'SAFE_CACHE',
    description: '사업장 상태 동기화 타임스탬프'
  },
  {
    prefix: 'users_profiles_fetched_time',
    category: 'timestamp',
    label: '프로필 동기화 시각',
    defaultSafety: 'SAFE_CACHE',
    description: '사용자 프로필 동기화 타임스탬프'
  },
  {
    prefix: 'user_accounts_fetched_time',
    category: 'timestamp',
    label: '계정 동기화 시각',
    defaultSafety: 'SAFE_CACHE',
    description: '계정 정보 동기화 타임스탬프'
  },
  {
    prefix: 'firestore_quota_exceeded',
    category: 'legacy_flag',
    label: '구형 할당량 플래그',
    defaultSafety: 'SAFE_CACHE',
    description: '레거시 할당량 초과 플래그 (즉시 정리 대상)'
  },
  {
    prefix: 'pwa_prompt_',
    category: 'ui_state',
    label: 'PWA 팝업 상태',
    defaultSafety: 'SAFE_CACHE',
    description: 'PWA 설치 안내 모달 상태'
  },

  // 10. 마스터 데이터 및 조건부 캐시 (CONDITIONAL)
  {
    prefix: 'safety_guardians_improvement_actions',
    category: 'improvement_actions',
    label: '개선조치 목록 캐시',
    defaultSafety: 'CONDITIONAL',
    description: '개선조치 목록 로컬 캐시 (오프라인 조회 지원)'
  },
  {
    prefix: 'safety_guardians_accident_records',
    category: 'accident_records',
    label: '재해사고 목록 캐시',
    defaultSafety: 'CONDITIONAL',
    description: '재해사고 목록 로컬 캐시'
  },
  {
    prefix: 'safety_guardians_inspection_schedules',
    category: 'inspection_schedules',
    label: '점검 일정 캐시',
    defaultSafety: 'CONDITIONAL',
    description: '정기 점검 일정 로컬 캐시'
  },
  {
    prefix: 'safety_guardians_global_workplace_status',
    category: 'workplace_status',
    label: '사업장 상태 캐시',
    defaultSafety: 'CONDITIONAL',
    description: '전국 사업장 가동/휴업 상태 캐시'
  },
  {
    prefix: 'safety_guardians_workplace_status_map',
    category: 'workplace_status',
    label: '사업장 매핑 캐시',
    defaultSafety: 'CONDITIONAL',
    description: '사업장 상세 매핑 정보 캐시'
  },
  {
    prefix: 'safety_guardians_legal_',
    category: 'legal_compliance',
    label: '법적 의무 점검 캐시',
    defaultSafety: 'CONDITIONAL',
    description: '법적 안전보건 의무 이행 캐시'
  },
  {
    prefix: 'sg_monthly_checklist_templates',
    category: 'monthly_checklist',
    label: '월간 점검 양식 캐시',
    defaultSafety: 'CONDITIONAL',
    description: '월간 점검 양식 로컬 캐시'
  },
  {
    prefix: 'sg_monthly_checklist_configs',
    category: 'monthly_checklist',
    label: '월간 점검 설정 캐시',
    defaultSafety: 'CONDITIONAL',
    description: '월간 점검 설정 로컬 캐시'
  },
  {
    prefix: 'sg_monthly_checklist_records',
    category: 'monthly_checklist',
    label: '월간 점검 기록 캐시',
    defaultSafety: 'CONDITIONAL',
    description: '월간 점검 완료 기록 로컬 캐시'
  },

  // 11. 점검 문항표 메타데이터 및 옵션 (CONDITIONAL)
  {
    prefix: 'safety_guardians_checklist_template_meta_',
    category: 'template_meta',
    label: '문항표 경량 메타데이터',
    defaultSafety: 'CONDITIONAL',
    description: '문항표 식별자/분기/업종/문항수 소형 메타데이터 (용량 < 1KB)'
  }
];

/**
 * 현재 및 직전 분기 정보를 동적으로 계산합니다.
 * (사용자 요청: "2026-Q4는 기본 보호 대상으로 처리, 직전 분기 유지, 단 날짜 하드코딩 금지")
 */
export function getProtectedQuarterInfo(): {
  currentQuarter: string;
  previousQuarter: string;
  protectedQuarters: string[];
} {
  const kst = getCurrentKoreaQuarter();
  // 동적 KST 분기 계산
  const kstCurrentQuarter = `${kst.year}-Q${kst.quarter}`;
  const kstPrevQuarter = kst.quarter === 1 ? `${kst.year - 1}-Q4` : `${kst.year}-Q${kst.quarter - 1}`;

  // 현재 시스템의 중점 운영 분기인 '2026-Q4'와 '2026-Q3'를 기본 보호군에 항시 포함
  const protectedSet = new Set<string>(['2026-Q4', '2026-Q3', kstCurrentQuarter, kstPrevQuarter]);

  return {
    currentQuarter: '2026-Q4',
    previousQuarter: '2026-Q3',
    protectedQuarters: Array.from(protectedSet)
  };
}

/**
 * 개별 localStorage 키에 대해 정확한 분류 정보(카테고리, 안전등급, 삭제가능여부 등)를 도출합니다.
 */
export function classifyStorageKey(key: string): {
  key: string;
  category: string;
  label: string;
  safetyLevel: CacheSafetyLevel;
  canDelete: boolean;
  isProtected: boolean;
  description: string;
  quarter?: string;
  industry?: string;
} {
  const trimmed = key.trim();

  // 1. Firebase 관련 키는 절대 보호
  if (
    trimmed.startsWith('firebase:') ||
    trimmed.includes('firebaseLocalStorageDb') ||
    trimmed.includes('firebase-heartbeat') ||
    trimmed.includes('firebase-installations') ||
    trimmed.includes('firebase:authUser')
  ) {
    return {
      key: trimmed,
      category: 'firebase_auth',
      label: 'Firebase 인증 정보',
      safetyLevel: 'PROTECTED',
      canDelete: false,
      isProtected: true,
      description: 'Firebase SDK 핵심 인증 세션 (삭제 시 로그인 해제)'
    };
  }

  // 2. 대용량 점검 문항표 키 계열 특별 심사 (safety_guardians_checklist_templates_*)
  if (trimmed.startsWith('safety_guardians_checklist_templates_')) {
    // 옵션 플래그는 경량 메타데이터로 취급
    if (trimmed.endsWith('_useOfficerBonus') || trimmed.endsWith('_useDisasterDeduction')) {
      return {
        key: trimmed,
        category: 'template_meta',
        label: '문항표 가감점 옵션 플래그',
        safetyLevel: 'CONDITIONAL',
        canDelete: false,
        isProtected: true,
        description: '문항표 옵션 플래그 (극소형 데이터)'
      };
    }

    const { currentQuarter, previousQuarter, protectedQuarters } = getProtectedQuarterInfo();
    const parsedQ = parseQuarterFromKey(trimmed);
    const parsedInd = parseIndustryFromKey(trimmed);

    // 현재 분기 (2026-Q4 등): 절대 보호
    if (parsedQ === currentQuarter || (parsedQ && protectedQuarters.includes(parsedQ) && parsedQ === '2026-Q4')) {
      return {
        key: trimmed,
        category: 'checklist_template_current',
        label: `${parsedQ} ${parsedInd || getDefaultIndustry()} 문항표 (현재 분기)`,
        safetyLevel: 'PROTECTED',
        canDelete: false,
        isProtected: true,
        description: '현재 운영/편집 중인 분기 문항표 (절대 삭제 금지)',
        quarter: parsedQ,
        industry: parsedInd
      };
    }

    // 직전 분기 (2026-Q3 등): 유지 대상
    if (parsedQ === previousQuarter || (parsedQ && protectedQuarters.includes(parsedQ) && parsedQ === '2026-Q3')) {
      return {
        key: trimmed,
        category: 'checklist_template_recent',
        label: `${parsedQ} ${parsedInd || getDefaultIndustry()} 문항표 (직전 분기)`,
        safetyLevel: 'CONDITIONAL',
        canDelete: false,
        isProtected: false,
        description: '직전 분기 문항표 (신규 분기 복제 원본으로 유지 권장)',
        quarter: parsedQ,
        industry: parsedInd
      };
    }

    // 그 외 과거 분기 (2026-Q2, 2026-Q1, 2025-Q4 등): SAFE_CACHE로 안전 정리 대상
    return {
      key: trimmed,
      category: 'checklist_template_past',
      label: `${parsedQ || '과거'} ${parsedInd || getDefaultIndustry()} 문항표 (과거 분기)`,
      safetyLevel: 'SAFE_CACHE',
      canDelete: true,
      isProtected: false,
      description: '과거 분기 문항표 로컬 캐시 (IndexedDB 이관 후 안전 삭제 가능)',
      quarter: parsedQ || undefined,
      industry: parsedInd
    };
  }

  // 3. 미동기화 점검 및 초안 키
  if (
    trimmed.startsWith('draft_') ||
    trimmed.includes('draft_index') ||
    trimmed.includes('inspection_draft') ||
    trimmed === 'safety_guardians_inspections'
  ) {
    return {
      key: trimmed,
      category: 'inspection_drafts',
      label: '점검 초안 및 미동기화 기록',
      safetyLevel: 'PROTECTED',
      canDelete: false,
      isProtected: true,
      description: '현장 미동기화 점검 및 작성 중인 초안 (절대 삭제 금지)'
    };
  }

  // 3.5 개선조치 캐시 버전 키 (보호) 및 스코프별 last_fetched 타임스탬프 (SAFE_CACHE)
  if (trimmed === 'safety_guardians_improvement_actions_cache_version') {
    return {
      key: trimmed,
      category: 'system_config',
      label: '개선조치 캐시 스키마 버전',
      safetyLevel: 'PROTECTED',
      canDelete: false,
      isProtected: true,
      description: '개선조치 스코프 격리 캐시 마이그레이션 버전 플래그'
    };
  }
  if (trimmed.startsWith('safety_guardians_improvement_actions_') && trimmed.endsWith('_last_fetched')) {
    return {
      key: trimmed,
      category: 'timestamp',
      label: '개선조치 스코프 동기화 시각',
      safetyLevel: 'SAFE_CACHE',
      canDelete: true,
      isProtected: false,
      description: '개선조치 스코프별 최종 동기화 타임스탬프'
    };
  }

  // 4. 레지스트리 기반 매칭
  for (const reg of CACHE_KEY_REGISTRY) {
    if (trimmed.startsWith(reg.prefix) || trimmed === reg.prefix) {
      return {
        key: trimmed,
        category: reg.category,
        label: reg.label,
        safetyLevel: reg.defaultSafety,
        canDelete: reg.defaultSafety === 'SAFE_CACHE',
        isProtected: reg.defaultSafety === 'PROTECTED',
        description: reg.description
      };
    }
  }

  // 5. 알 수 없는 safety_guardians_ 키는 안전을 위해 CONDITIONAL로 보호
  if (trimmed.startsWith('safety_guardians_')) {
    return {
      key: trimmed,
      category: 'safety_guardians_custom',
      label: trimmed.replace('safety_guardians_', ''),
      safetyLevel: 'CONDITIONAL',
      canDelete: false,
      isProtected: false,
      description: 'SAFETY GUARDIANS 내부 데이터 (조건부 보호)'
    };
  }

  // 6. 타사/외부 알 수 없는 키 (절대 삭제 금지)
  return {
    key: trimmed,
    category: 'other_browser_data',
    label: '기타 브라우저 데이터',
    safetyLevel: 'PROTECTED',
    canDelete: false,
    isProtected: true,
    description: '타 서비스 또는 브라우저 시스템 데이터 (보호)'
  };
}

function parseQuarterFromKey(key: string): string | null {
  const match = key.match(/(20\d\d[-_]Q[1-4])/i);
  if (match) {
    return match[1].replace('_', '-');
  }
  return null;
}

function parseIndustryFromKey(key: string): string {
  for (const ind of getIndustries()) { if (key.includes(ind)) return ind; }
  
  if (key.includes('아스콘')) return '아스콘';
  if (key.includes('골재')) return '골재';
  if (key.includes('건자재')) return '건자재';
  if (key.includes('PC')) return 'PC';
  return getDefaultIndustry();
}
