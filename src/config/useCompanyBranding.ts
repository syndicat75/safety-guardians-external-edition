import { useSyncExternalStore } from 'react';
import { getCompanyBranding, subscribeCompanyBranding, type CompanyBranding } from './companyBranding';

/** React 훅: 회사 정보(회사명·로고·업종)가 바뀌면 자동으로 다시 렌더링합니다. */
export function useCompanyBranding(): CompanyBranding {
  return useSyncExternalStore(subscribeCompanyBranding, getCompanyBranding, getCompanyBranding);
}
