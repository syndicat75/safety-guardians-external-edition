/**
 * @file SetupGate.tsx
 * @description 앱 진입 전 설치 상태를 확인합니다.
 *  - Firebase 환경변수 누락 → 설정 안내 화면
 *  - 미설치 → 최초 설치 마법사
 *  - 설치 완료 → 회사 정보를 불러온 뒤 기존 앱 실행
 */
import React, { useEffect, useState } from 'react';
import { missingFirebaseWebConfigKeys } from '../../config/firebaseWebConfig';
import { fetchInstallState, loadCompanySettings, type InstallState } from './setupService';
import SetupWizard from './SetupWizard';

const INSTALLED_CACHE_KEY = 'sg_install_confirmed_v1';

export default function SetupGate({ children }: { children: React.ReactNode }) {
  const cachedInstalled = (() => { try { return localStorage.getItem(INSTALLED_CACHE_KEY) === '1'; } catch { return false; } })();
  const [state, setState] = useState<InstallState | { status: 'checking' }>(
    cachedInstalled ? { status: 'installed' } : { status: 'checking' }
  );

  const check = () => {
    fetchInstallState().then(result => {
      if (result.status === 'installed') {
        try { localStorage.setItem(INSTALLED_CACHE_KEY, '1'); } catch { /* ignore */ }
        loadCompanySettings();
        setState(result);
      } else if (result.status === 'not_installed') {
        try { localStorage.removeItem(INSTALLED_CACHE_KEY); } catch { /* ignore */ }
        setState(result);
      } else if (!cachedInstalled) {
        setState(result);
      } else {
        // 설치 확인 이력이 있으면 일시적인 네트워크 오류로 앱 진입을 막지 않습니다.
        console.warn('[SETUP_GATE_CHECK_FAILED]', result);
      }
    });
  };

  useEffect(() => {
    if (missingFirebaseWebConfigKeys.length > 0) return;
    if (cachedInstalled) loadCompanySettings();
    check();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (missingFirebaseWebConfigKeys.length > 0) {
    return (
      <div className="min-h-screen bg-slate-50 px-4 py-12" id="setup-config-missing">
        <div className="mx-auto max-w-xl rounded-2xl border border-rose-200 bg-white p-6 shadow-sm">
          <h1 className="text-lg font-black text-rose-700">Firebase 환경변수가 설정되지 않았습니다</h1>
          <p className="mt-2 text-sm text-slate-600">Vercel(또는 로컬 .env.local)에 아래 환경변수를 등록한 뒤 <b>다시 배포(빌드)</b>하세요. VITE_ 변수는 빌드 시점에 반영됩니다.</p>
          <ul className="mt-3 list-disc pl-5 text-sm font-mono text-slate-800">
            {missingFirebaseWebConfigKeys.map(k => <li key={k}>{k}</li>)}
          </ul>
          <p className="mt-3 text-xs text-slate-500">자세한 방법: docs/04_환경변수_가이드.md</p>
        </div>
      </div>
    );
  }

  if (state.status === 'checking') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50" id="setup-checking">
        <p className="text-sm font-bold text-slate-500">시스템 설치 상태를 확인하는 중입니다…</p>
      </div>
    );
  }

  if (state.status === 'not_installed') return <SetupWizard />;

  if (state.status === 'error') {
    return (
      <div className="min-h-screen bg-slate-50 px-4 py-12" id="setup-error-screen">
        <div className="mx-auto max-w-xl rounded-2xl border border-amber-200 bg-white p-6 shadow-sm">
          <h1 className="text-lg font-black text-amber-700">데이터베이스 연결을 확인할 수 없습니다</h1>
          <p className="mt-2 text-sm text-slate-700">{state.message}</p>
          <p className="mt-1 text-xs text-slate-400">오류 코드: {state.code}</p>
          <button type="button" onClick={() => { setState({ status: 'checking' }); check(); }} className="mt-4 rounded-xl bg-slate-900 px-4 py-2 text-sm font-bold text-white">다시 시도</button>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
