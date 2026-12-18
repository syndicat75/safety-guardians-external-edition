/**
 * @file SetupWizard.tsx
 * @description Safety Guardians External Edition — 최초 설치 마법사.
 *  1단계: Firebase 콘솔에서 지정한 설치 소유자 Google 계정으로 로그인
 *  2단계: 회사 정보 + 최고관리자 정보 입력 → 하나의 배치로 저장 (보안 규칙이 1회만 허용)
 */
import React, { useEffect, useState } from 'react';
import { GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { auth } from '../../utils/firebase';
import { checkBootstrapOwner, runInitialSetup } from './setupService';
import { DEFAULT_INDUSTRIES } from '../../config/companyBranding';
import { readLogoAsDataUrl } from './logoImage';

type OwnerState = 'unknown' | 'checking' | 'owner' | 'not_owner' | 'missing';

const box = 'rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 shadow-sm';
const input = 'w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-medium focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200';
const label = 'block text-xs font-bold text-slate-600 mb-1';

export default function SetupWizard() {
  const [user, setUser] = useState<User | null>(auth.currentUser);
  const [ownerState, setOwnerState] = useState<OwnerState>('unknown');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const [companyName, setCompanyName] = useState('');
  const [shortName, setShortName] = useState('');
  const [helpContact, setHelpContact] = useState('');
  const [documentPrefix, setDocumentPrefix] = useState('SG');
  const [industries, setIndustries] = useState(DEFAULT_INDUSTRIES.join(', '));
  const [logoUrl, setLogoUrl] = useState('');
  const [adminName, setAdminName] = useState('');
  const [adminLoginId, setAdminLoginId] = useState('admin');

  useEffect(() => onAuthStateChanged(auth, u => setUser(u)), []);

  useEffect(() => {
    let active = true;
    if (!user || user.isAnonymous) { setOwnerState('unknown'); return; }
    setOwnerState('checking');
    checkBootstrapOwner(user)
      .then(state => { if (active) setOwnerState(state); })
      .catch(e => { if (active) { setOwnerState('unknown'); setError(e?.message || String(e)); } });
    if (!adminName && user.displayName) setAdminName(user.displayName);
    return () => { active = false; };
  }, [user]);

  const login = async () => {
    setError('');
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      await signInWithPopup(auth, provider);
    } catch (e: any) {
      setError(e?.code === 'auth/unauthorized-domain'
        ? '현재 도메인이 Firebase Authentication 승인 도메인에 없습니다. Firebase 콘솔 > Authentication > 설정 > 승인된 도메인에 이 주소를 추가하세요.'
        : e?.code === 'auth/operation-not-allowed'
          ? 'Firebase Authentication 에서 Google 로그인 제공업체가 사용 설정되지 않았습니다.'
          : (e?.message || String(e)));
    }
  };

  const onLogo = async (file?: File | null) => {
    if (!file) return;
    setError('');
    try { setLogoUrl(await readLogoAsDataUrl(file)); } catch (e: any) { setError(e?.message || String(e)); }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setBusy(true); setError('');
    try {
      await runInitialSetup(user, {
        company: {
          companyName, shortName, helpContact, documentPrefix, logoUrl,
          industries: industries.split(/[,\n]/).map(s => s.trim()).filter(Boolean),
        },
        adminName,
        adminLoginId,
      });
      setDone(true);
      setTimeout(() => window.location.reload(), 1500);
    } catch (err: any) {
      setError(err?.message || String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-slate-100 px-4 py-8 sm:py-12" id="setup-wizard-root">
      <div className="mx-auto max-w-2xl space-y-5">
        <header className="flex items-center gap-3">
          <img src="/favicon-192.png?v=4" alt="SAFETY GUARDIANS" className="h-10 w-10 rounded-lg bg-slate-900" />
          <div>
            <h1 className="text-xl font-black text-slate-900">SAFETY GUARDIANS 최초 설치</h1>
            <p className="text-xs font-semibold text-slate-500">External Edition · 회사 정보와 최고관리자 계정을 설정합니다.</p>
          </div>
        </header>

        {done ? (
          <div className={box} id="setup-done">
            <h2 className="text-lg font-black text-emerald-700">설치가 완료되었습니다.</h2>
            <p className="mt-2 text-sm text-slate-600">잠시 후 로그인 화면으로 이동합니다. 같은 Google 계정으로 로그인하면 최고관리자로 접속됩니다.</p>
          </div>
        ) : (
          <>
            <section className={box}>
              <h2 className="text-sm font-black text-slate-900">1단계 · 설치 소유자 확인</h2>
              <ol className="mt-2 list-decimal space-y-1 pl-5 text-xs text-slate-600">
                <li>Firebase 콘솔 → Firestore Database → 데이터 탭에서 컬렉션 <b>system_bootstrap</b>, 문서 ID <b>owner</b> 를 만듭니다.</li>
                <li>필드 <b>email</b>(문자열)에 최고관리자가 사용할 Google 이메일을 입력합니다.</li>
                <li>아래 버튼으로 그 Google 계정에 로그인합니다.</li>
              </ol>
              <div className="mt-4 flex flex-wrap items-center gap-3">
                {user && !user.isAnonymous ? (
                  <>
                    <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-bold text-slate-700" id="setup-current-email">{user.email}</span>
                    <button type="button" onClick={() => signOut(auth)} className="text-xs font-bold text-slate-500 underline">다른 계정으로 로그인</button>
                  </>
                ) : (
                  <button type="button" id="setup-google-login" onClick={login} className="rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-black text-white hover:bg-blue-700">Google 계정으로 로그인</button>
                )}
              </div>
              {ownerState === 'checking' && <p className="mt-3 text-xs font-bold text-slate-500">설치 권한을 확인하는 중입니다…</p>}
              {(ownerState === 'not_owner' || ownerState === 'missing') && (
                <p className="mt-3 rounded-xl bg-amber-50 p-3 text-xs font-bold text-amber-800" id="setup-not-owner">
                  이 Google 계정은 설치 소유자로 지정되어 있지 않습니다. system_bootstrap/owner 문서의 email 값이 <b>{user?.email}</b> 과 정확히 같은지 확인하세요. (문서를 방금 만들었다면 새로고침)
                </p>
              )}
              {ownerState === 'owner' && <p className="mt-3 text-xs font-bold text-emerald-700" id="setup-owner-ok">설치 소유자로 확인되었습니다.</p>}
            </section>

            {ownerState === 'owner' && (
              <form onSubmit={submit} className={`${box} space-y-4`} id="setup-form">
                <h2 className="text-sm font-black text-slate-900">2단계 · 회사 정보 및 최고관리자</h2>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <label className={label} htmlFor="setup-company-name">회사명 *</label>
                    <input id="setup-company-name" className={input} value={companyName} onChange={e => setCompanyName(e.target.value)} placeholder="예: ○○산업㈜" required maxLength={80} />
                  </div>
                  <div>
                    <label className={label} htmlFor="setup-short-name">약칭 (화면·파일명 표시)</label>
                    <input id="setup-short-name" className={input} value={shortName} onChange={e => setShortName(e.target.value)} placeholder="예: ○○산업" maxLength={40} />
                  </div>
                  <div>
                    <label className={label} htmlFor="setup-doc-prefix">문서번호 접두어</label>
                    <input id="setup-doc-prefix" className={input} value={documentPrefix} onChange={e => setDocumentPrefix(e.target.value)} placeholder="SG" maxLength={20} />
                  </div>
                  <div className="sm:col-span-2">
                    <label className={label} htmlFor="setup-help">로그인 화면 문의처</label>
                    <input id="setup-help" className={input} value={helpContact} onChange={e => setHelpContact(e.target.value)} placeholder="예: 안전보건팀 02-000-0000" maxLength={200} />
                  </div>
                  <div className="sm:col-span-2">
                    <label className={label} htmlFor="setup-industries">업종 목록 (쉼표로 구분, 첫 번째가 기본 업종)</label>
                    <input id="setup-industries" className={input} value={industries} onChange={e => setIndustries(e.target.value)} />
                  </div>
                  <div className="sm:col-span-2">
                    <label className={label} htmlFor="setup-logo">회사 로고 (선택, PNG/JPG/SVG)</label>
                    <div className="flex items-center gap-3">
                      {logoUrl && <img src={logoUrl} alt="로고 미리보기" className="h-10 w-auto rounded border border-slate-200 bg-white object-contain" />}
                      <input id="setup-logo" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" onChange={e => onLogo(e.target.files?.[0])} className="text-xs" />
                      {logoUrl && <button type="button" onClick={() => setLogoUrl('')} className="text-xs font-bold text-rose-600">삭제</button>}
                    </div>
                  </div>
                </div>
                <hr className="border-slate-100" />
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className={label} htmlFor="setup-admin-name">최고관리자 이름 *</label>
                    <input id="setup-admin-name" className={input} value={adminName} onChange={e => setAdminName(e.target.value)} required maxLength={40} />
                  </div>
                  <div>
                    <label className={label} htmlFor="setup-admin-id">최고관리자 계정 ID *</label>
                    <input id="setup-admin-id" className={input} value={adminLoginId} onChange={e => setAdminLoginId(e.target.value)} required maxLength={41} />
                    <p className="mt-1 text-[11px] text-slate-500">사용자관리 화면에 표시되는 ID입니다. 로그인은 Google 계정({user?.email})으로만 합니다.</p>
                  </div>
                </div>
                <button type="submit" id="setup-submit" disabled={busy} className="w-full rounded-xl bg-emerald-600 px-4 py-3 text-sm font-black text-white hover:bg-emerald-700 disabled:opacity-60">
                  {busy ? '설치 중…' : '설치 완료'}
                </button>
              </form>
            )}
          </>
        )}

        {error && <p className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-bold text-rose-700" id="setup-error">{error}</p>}
      </div>
    </div>
  );
}
