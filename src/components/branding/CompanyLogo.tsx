/**
 * @file CompanyLogo.tsx
 * @description 관리자 [회사 정보 설정]에 등록된 회사 로고를 표시합니다. 로고가 없으면 기본 SAFETY GUARDIANS 아이콘을 표시합니다.
 */
import React from 'react';
import { useCompanyBranding } from '../../config/useCompanyBranding';

export default function CompanyLogo({ className = 'h-7 w-auto', showFallback = true }: { className?: string; showFallback?: boolean }) {
  const branding = useCompanyBranding();
  if (branding.logoUrl) {
    return (
      <img
        src={branding.logoUrl}
        alt={branding.companyName || branding.systemName}
        className={`${className} object-contain rounded-sm shrink-0`}
        referrerPolicy="no-referrer"
      />
    );
  }
  if (!showFallback) return null;
  return (
    <img
      src="/favicon-192.png?v=4"
      alt={branding.systemName}
      className={`${className} object-cover rounded-md bg-slate-900 shrink-0`}
    />
  );
}
