/**
 * @file CompanySettingsPanel.tsx
 * @description 관리자 [시스템 관리 > 회사 정보 설정] 화면. 회사명·약칭·로고·문서번호 접두어·문의처·업종 목록을 수정합니다.
 *  저장 권한은 Firestore 보안 규칙(system_settings/company: isAdmin)이 서버에서 검증합니다.
 */
import React, { useState } from 'react';
import { useCompanyBranding } from '../../config/useCompanyBranding';
import { saveCompanySettings } from './setupService';
import { readLogoAsDataUrl } from './logoImage';

const input = 'w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-medium focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200';
const label = 'block text-xs font-bold text-slate-600 mb-1';

export default function CompanySettingsPanel({ currentUserId }: { currentUserId: string }) {
  const branding = useCompanyBranding();
  const [companyName, setCompanyName] = useState(branding.companyName);
  const [shortName, setShortName] = useState(branding.shortName);
  const [systemName, setSystemName] = useState(branding.systemName);
  const [documentPrefix, setDocumentPrefix] = useState(branding.documentPrefix);
  const [helpContact, setHelpContact] = useState(branding.helpContact);
  const [industries, setIndustries] = useState(branding.industries.join(', '));
  const [logoUrl, setLogoUrl] = useState(branding.logoUrl);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  const onLogo = async (file?: File | null) => {
    if (!file) return;
    setMessage(null);
    try { setLogoUrl(await readLogoAsDataUrl(file)); } catch (e: any) { setMessage({ type: 'error', text: e?.message || String(e) }); }
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setMessage(null);
    try {
      await saveCompanySettings({
        companyName, shortName, systemName, documentPrefix, helpContact, logoUrl,
        industries: industries.split(/[,\n]/).map(s => s.trim()).filter(Boolean),
      }, currentUserId);
      setMessage({ type: 'ok', text: '회사 정보가 저장되었습니다. 모든 화면과 인쇄물에 즉시 반영됩니다.' });
    } catch (err: any) {
      const text = String(err?.code || '').includes('permission-denied')
        ? '저장 권한이 없습니다. 최고관리자 Google 계정으로 로그인했는지 확인하세요.'
        : (err?.message || String(err));
      setMessage({ type: 'error', text });
    } finally { setBusy(false); }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-4" id="company-settings-panel">
      <div>
        <h1 className="text-xl font-black text-slate-900">회사 정보 설정</h1>
        <p className="text-xs font-semibold text-slate-500">로그인 화면, 상단 메뉴, 보고서·인쇄물, CSV 파일명에 표시되는 회사 정보를 관리합니다.</p>
      </div>
      <form onSubmit={save} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className={label} htmlFor="cs-company-name">회사명 *</label>
            <input id="cs-company-name" className={input} value={companyName} onChange={e => setCompanyName(e.target.value)} required maxLength={80} />
          </div>
          <div>
            <label className={label} htmlFor="cs-short-name">약칭</label>
            <input id="cs-short-name" className={input} value={shortName} onChange={e => setShortName(e.target.value)} maxLength={40} />
          </div>
          <div>
            <label className={label} htmlFor="cs-system-name">시스템 표시명</label>
            <input id="cs-system-name" className={input} value={systemName} onChange={e => setSystemName(e.target.value)} maxLength={60} />
          </div>
          <div>
            <label className={label} htmlFor="cs-doc-prefix">문서번호 접두어</label>
            <input id="cs-doc-prefix" className={input} value={documentPrefix} onChange={e => setDocumentPrefix(e.target.value)} maxLength={20} />
          </div>
          <div>
            <label className={label} htmlFor="cs-help">문의처</label>
            <input id="cs-help" className={input} value={helpContact} onChange={e => setHelpContact(e.target.value)} maxLength={200} />
          </div>
          <div className="sm:col-span-2">
            <label className={label} htmlFor="cs-industries">업종 목록 (쉼표로 구분, 첫 번째가 기본 업종)</label>
            <input id="cs-industries" className={input} value={industries} onChange={e => setIndustries(e.target.value)} />
            <p className="mt-1 text-[11px] text-slate-500">업종명을 바꾸면 기존 점검표/사업장의 업종 값은 자동으로 바뀌지 않습니다. 사용 중인 업종명은 유지하는 것을 권장합니다.</p>
          </div>
          <div className="sm:col-span-2">
            <label className={label} htmlFor="cs-logo">회사 로고</label>
            <div className="flex flex-wrap items-center gap-3">
              {logoUrl ? <img src={logoUrl} alt="로고" className="h-12 w-auto rounded border border-slate-200 bg-white object-contain" /> : <span className="text-xs text-slate-400">등록된 로고 없음 (기본 아이콘 사용)</span>}
              <input id="cs-logo" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" onChange={e => onLogo(e.target.files?.[0])} className="text-xs" />
              {logoUrl && <button type="button" onClick={() => setLogoUrl('')} className="text-xs font-bold text-rose-600">로고 삭제</button>}
            </div>
          </div>
        </div>
        <button type="submit" id="cs-save" disabled={busy} className="rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-black text-white hover:bg-blue-700 disabled:opacity-60">{busy ? '저장 중…' : '저장'}</button>
        {message && <p id="cs-message" className={`rounded-xl p-3 text-xs font-bold ${message.type === 'ok' ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>{message.text}</p>}
      </form>
    </div>
  );
}
