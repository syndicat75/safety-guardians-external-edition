/**
 * @file companyBranding.ts
 * @description Safety Guardians External Edition — 회사 정보(회사명·로고·업종 등) 전역 설정 저장소.
 *
 *  - 값의 원본(Source of truth)은 Firestore `system_settings/company` 문서입니다.
 *  - 최고관리자가 [시스템 설정 > 회사 정보] 화면에서 직접 수정합니다.
 *  - 로그인 전 화면(로그인/설치 화면)에서도 회사명·로고를 보여주기 위해 마지막 값을 localStorage에 캐시합니다.
 *  - React 컴포넌트는 useCompanyBranding() 훅(src/config/useCompanyBranding.ts)으로 구독하고, 일반 함수(CSV/인쇄 등)는 getCompanyBranding()으로 읽습니다.
 */

export interface CompanyBranding {
  /** 정식 회사명 (예: ○○산업㈜) */
  companyName: string;
  /** 약칭 (화면 상단·파일명 등에 사용) */
  shortName: string;
  /** 시스템 표시명 (기본: SAFETY GUARDIANS) */
  systemName: string;
  /** 로고 이미지 (data URL 또는 https URL). 비어 있으면 기본 아이콘 사용 */
  logoUrl: string;
  /** 문서번호 접두어 (예: SG → SG-1002-01) */
  documentPrefix: string;
  /** 로그인 화면 문의처 안내 (예: 안전보건팀 02-000-0000) */
  helpContact: string;
  /** 업종 목록 (사업장 분류·점검표 업종 구분에 사용) */
  industries: string[];
  /** 권역 목록 (사업장 지도·통계 분류에 사용) */
  regions: string[];
  updatedAt?: string;
  updatedBy?: string;
}

export const DEFAULT_INDUSTRIES = ['제조업', '건설업', '물류·창고업', '서비스업', '기타'];
// 권역은 전국 지도(KoreanMap) 구획과 연동되어 고정값을 사용합니다.
export const DEFAULT_REGIONS = ['경인권역', '북부권역', '중부권역', '남부권역'];

export const DEFAULT_COMPANY_BRANDING: CompanyBranding = {
  companyName: '',
  shortName: '',
  systemName: 'SAFETY GUARDIANS',
  logoUrl: '',
  documentPrefix: 'SG',
  helpContact: '',
  industries: DEFAULT_INDUSTRIES,
  regions: DEFAULT_REGIONS,
};

const CACHE_KEY = 'sg_company_branding_cache_v1';

function sanitizeList(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return fallback;
  const list = value.map(v => String(v ?? '').trim()).filter(Boolean).slice(0, 50);
  return list.length > 0 ? Array.from(new Set(list)) : fallback;
}

export function normalizeCompanyBranding(raw: any): CompanyBranding {
  const src = raw && typeof raw === 'object' ? raw : {};
  const str = (v: unknown, max: number, fallback = '') => {
    const t = typeof v === 'string' ? v.trim() : '';
    return (t || fallback).slice(0, max);
  };
  const logo = typeof src.logoUrl === 'string' && (/^data:image\/(png|jpeg|jpg|webp|svg\+xml);base64,/i.test(src.logoUrl) || /^https:\/\//i.test(src.logoUrl))
    ? src.logoUrl
    : '';
  return {
    companyName: str(src.companyName, 80),
    shortName: str(src.shortName, 40),
    systemName: str(src.systemName, 60, DEFAULT_COMPANY_BRANDING.systemName),
    logoUrl: logo,
    documentPrefix: str(src.documentPrefix, 20, DEFAULT_COMPANY_BRANDING.documentPrefix).replace(/[^A-Za-z0-9_-]/g, '') || 'SG',
    helpContact: str(src.helpContact, 200),
    industries: sanitizeList(src.industries, DEFAULT_INDUSTRIES),
    regions: sanitizeList(src.regions, DEFAULT_REGIONS),
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : undefined,
    updatedBy: typeof src.updatedBy === 'string' ? src.updatedBy : undefined,
  };
}

function readCache(): CompanyBranding {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_COMPANY_BRANDING;
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? normalizeCompanyBranding(JSON.parse(raw)) : DEFAULT_COMPANY_BRANDING;
  } catch {
    return DEFAULT_COMPANY_BRANDING;
  }
}

let current: CompanyBranding = readCache();
const listeners = new Set<() => void>();

export function getCompanyBranding(): CompanyBranding {
  return current;
}

/** 회사명 (미설정 시 fallback, 기본 "우리 회사") */
export function getCompanyName(fallback = '우리 회사'): string {
  return current.companyName || current.shortName || fallback;
}

/** 파일명 등에 사용할 짧은 회사명 (공백/특수문자 제거) */
export function getCompanyFileLabel(fallback = 'SafetyGuardians'): string {
  const base = current.shortName || current.companyName || fallback;
  return base.replace(/[\\/:*?"<>|\s]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '') || fallback;
}

/** 문서번호 생성 (예: getDocumentNumber('1002-01(0)') → "SG-1002-01(0)") */
export function getDocumentNumber(suffix: string): string {
  return `${current.documentPrefix || 'SG'}-${suffix}`;
}

export function getIndustries(): string[] {
  return current.industries.length ? current.industries : DEFAULT_INDUSTRIES;
}

export function getRegions(): string[] {
  return current.regions.length ? current.regions : DEFAULT_REGIONS;
}

export function setCompanyBranding(next: Partial<CompanyBranding> | CompanyBranding): void {
  current = normalizeCompanyBranding({ ...current, ...next });
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(CACHE_KEY, JSON.stringify(current));
  } catch {
    /* 로고 용량 초과 등으로 캐시 실패 시 무시 (Firestore 값이 원본) */
  }
  if (typeof document !== 'undefined') {
    document.title = current.companyName ? `${current.systemName} · ${current.companyName}` : current.systemName;
  }
  listeners.forEach(fn => {
    try { fn(); } catch { /* ignore */ }
  });
}

export function subscribeCompanyBranding(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** 기본(첫 번째) 업종명 */
export function getDefaultIndustry(): string {
  return getIndustries()[0] || '기타';
}
