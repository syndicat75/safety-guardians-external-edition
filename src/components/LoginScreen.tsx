/**
 * @file LoginScreen.tsx
 * @description SAFETY GUARDIANS 전용 Google OAuth 단일 인증 로그인 화면 컴포넌트입니다.
 *             기존 ID/PW 방식을 완전히 제거하고 Google 계정 단일 인증 체계를 제공하며,
 *             인증 성공 후 Firestore `user_accounts`에 등록된 승인 사용자만 시스템 접근을 허용합니다.
 */

import React, { useState, useEffect } from 'react';
import FontSizeControl from './FontSizeControl';
import { logFunctionCall, logEvent } from '../utils/logger';
import { 
  Shield, 
  Lock, 
  AlertCircle, 
  UserCheck, 
  Globe, 
  HelpCircle, 
  Bell, 
  ChevronDown, 
  ExternalLink,
  CheckCircle2,
  Building2,
  KeyRound,
  RefreshCw
} from 'lucide-react';
import { CurrentUser } from '../types';
import { useFirebase } from './FirebaseProvider';
import { useCompanyBranding } from '../config/useCompanyBranding';

interface LoginScreenProps {
  /** 로그인 성공 시 호출되는 콜백 함수 */
  onLoginSuccess: (session: CurrentUser) => void;
  /** Google 로그인 및 매핑 상태 */
  googleLoginStatus?: 'idle' | 'resolving' | 'success' | 'network_error' | 'not_registered' | 'inactive' | 'duplicate';
  /** Google 로그인 에러 메시지 */
  googleLoginError?: string | null;
  /** Google 로그인 에러 초기화 콜백 */
  onClearGoogleError?: () => void;
}

/**
 * SAFETY GUARDIANS 전용 Google 단일 인증 로그인 화면 컴포넌트입니다.
 * 
 * @component LoginScreen
 * @param {LoginScreenProps} props - 로그인 상태 및 에러 처리 콜백 프로퍼티
 * @returns {JSX.Element} Google 로그인 전용 화면 UI
 */
export default function LoginScreen({ 
  onLoginSuccess,
  googleLoginStatus = 'idle',
  googleLoginError = null,
  onClearGoogleError
}: LoginScreenProps) {
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [localErrorMessage, setLocalErrorMessage] = useState<string | null>(null);
  const [isInsideIframe, setIsInsideIframe] = useState<boolean>(false);

  const { signInWithGoogle, authReady } = useFirebase();
  const branding = useCompanyBranding();

  // iFrame 환경 여부 감지
  useEffect(() => {
    logFunctionCall('LoginScreen.detectIframe');
    try {
      if (window.self !== window.top) {
        setIsInsideIframe(true);
      }
    } catch {
      setIsInsideIframe(true);
    }
  }, []);

  /**
   * Google 계정 OAuth 로그인을 시작합니다.
   * @function handleGoogleLogin
   * @returns {Promise<void>}
   */
  const handleGoogleLogin = async (): Promise<void> => {
    logFunctionCall('LoginScreen.handleGoogleLogin');
    setLocalErrorMessage(null);
    if (onClearGoogleError) {
      onClearGoogleError();
    }
    setIsSubmitting(true);

    try {
      logEvent('AUTH', 'Google Sign-In button clicked');
      await signInWithGoogle();
      logEvent('AUTH', 'Google Sign-In popup completed, awaiting account mapping');
    } catch (e: any) {
      console.error('Google Sign-In Error:', e);
      const errMsg = String(e?.message || e || '');

      if (errMsg.includes('auth/popup-closed-by-user') || errMsg.includes('popup_closed_by_user')) {
        setLocalErrorMessage('Google 로그인 창이 닫혔습니다. 다시 시도해 주세요.');
      } else if (errMsg.includes('auth/popup-blocked') || errMsg.includes('popup_blocked')) {
        setLocalErrorMessage('브라우저에서 팝업이 차단되었습니다. 팝업 차단을 해제하거나 새 탭에서 열어주세요.');
      } else if (errMsg.includes('GOOGLE_REAUTH_REQUIRES_TOP_LEVEL')) {
        setLocalErrorMessage("iFrame 환경에서는 Google 로그인이 제한될 수 있습니다. 우측 상단의 '새 탭에서 열기'를 눌러 진행해 주십시오.");
      } else {
        setLocalErrorMessage('Google 로그인 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.');
      }
      logEvent('AUTH_ERROR', `Google sign in failed: ${errMsg}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  /**
   * 새 탭에서 앱을 열도록 지원합니다.
   * @function handleOpenInNewTab
   */
  const handleOpenInNewTab = (): void => {
    logFunctionCall('LoginScreen.handleOpenInNewTab');
    try {
      window.open(window.location.href, '_blank');
    } catch (e) {
      console.warn('Failed to open in new tab:', e);
    }
  };

  // 노출할 에러 메시지 결정 (상위 GoogleLoginError 우선)
  const displayErrorMessage = googleLoginError || localErrorMessage;
  const isResolving = googleLoginStatus === 'resolving' || isSubmitting;

  return (
    <div 
      className="min-h-screen flex flex-col relative font-sans overflow-x-hidden bg-[#f1f5f9] bg-center md:bg-bottom bg-scroll md:bg-fixed"
      id="login-screen-root"
      style={{
        backgroundImage: 'radial-gradient(circle at 15% 20%, rgba(59,130,246,0.10), transparent 45%), radial-gradient(circle at 85% 80%, rgba(16,185,129,0.10), transparent 45%), linear-gradient(180deg, #f8fafc 0%, #eef2f7 100%)',
        backgroundSize: 'cover',
        backgroundRepeat: 'no-repeat'
      }}
    >
      {/* 1. 상단 유니버설 헤더 */}
      <header className="w-full bg-white/95 backdrop-blur-md border-b border-slate-200/80 shadow-sm z-30 sticky top-0 px-4 sm:px-8 py-3.5 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2.5">
            <img 
              src={branding.logoUrl || '/favicon-192.png?v=4'} 
              alt={branding.companyName || branding.systemName} 
              className={`w-8 h-8 rounded-lg shadow-sm shrink-0 ${branding.logoUrl ? 'object-contain bg-white border border-slate-200' : 'border border-slate-700/30 bg-slate-900 object-cover'}`} 
            />
            <span className="font-extrabold text-slate-900 tracking-tight text-lg">{branding.systemName}</span>
            {branding.companyName && <span className="hidden md:inline text-xs font-bold text-slate-500 truncate max-w-[180px]">{branding.companyName}</span>}
          </div>
          <div className="hidden sm:block h-4 w-[1px] bg-slate-300" />
          <span className="hidden sm:block text-xs font-semibold text-slate-500">안전보건 수호자 · Google 보안 단일 인증 체계</span>
        </div>

        <div className="flex items-center gap-3 sm:gap-5 text-xs font-bold text-slate-600">
          <FontSizeControl />
          <button 
            type="button" 
            onClick={() => {
              logFunctionCall('LoginScreen.helpClick');
              alert('SAFETY GUARDIANS는 Google 계정 단일 인증 체계로 운영됩니다.\n\n사전에 관리자로부터 등록 및 승인된 Google 이메일 계정으로만 시스템 접속이 허용됩니다.\n\n' + (branding.helpContact ? `문의: ${branding.helpContact}` : '문의사항은 사내 안전보건 담당 부서로 연락 바랍니다.'));
            }}
            className="flex items-center gap-1 hover:text-blue-600 transition-colors cursor-pointer"
          >
            <HelpCircle className="w-4 h-4 text-slate-400" />
            도움말
          </button>
          <button 
            type="button" 
            onClick={() => {
              logFunctionCall('LoginScreen.noticesClick');
              alert('[보안 공지]\n\nSAFETY GUARDIANS는 보안 강화를 위해 ID/PW 인증 방식을 종료하고 Google 계정 단일 인증(SSO)으로 전환되었습니다.\n\n등록된 사업장/관리자 Google 계정으로 로그인해 주시기 바랍니다.');
            }}
            className="flex items-center gap-1 hover:text-blue-600 transition-colors cursor-pointer"
          >
            <Bell className="w-4 h-4 text-slate-400" />
            보안 공지
          </button>
          <div className="flex items-center gap-1 text-slate-500">
            <Globe className="w-4 h-4 text-slate-400" />
            <span>한국어</span>
          </div>
        </div>
      </header>

      {/* 2. 메인 스플릿 레이아웃 */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8 md:py-16 flex flex-col md:grid md:grid-cols-12 gap-8 md:gap-12 items-center justify-center z-10">
        
        {/* 2.1 좌측 브랜드 & 인증 체계 소개 섹션 (col-span-7) */}
        <section className="md:col-span-7 space-y-6 sm:space-y-8 text-left w-full">
          {/* 소형 배지 */}
          <div className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-blue-50 border border-blue-100 rounded-full text-blue-700 text-xs font-bold shadow-sm">
            <Shield className="w-3.5 h-3.5 text-blue-600" />
            <span>Google Workspace & Cloud 보안 연동 체계</span>
          </div>

          <div className="space-y-3">
            <h1 className="text-3xl sm:text-4xl md:text-5xl font-black text-slate-950 tracking-tight leading-tight">
              안전한 현장, <br />
              <span className="text-blue-600 relative inline-block">신뢰받는 점검 시스템</span>
            </h1>
            <p className="text-sm sm:text-base text-slate-600 font-medium leading-relaxed max-w-xl">
              {branding.companyName ? `${branding.companyName}의 ` : ''}SAFETY GUARDIANS는 사업장 안전보건 점검을 체계화하고 위험 요인을 선제적으로 통제하는 통합 안전관리 플랫폼입니다.
            </p>
          </div>

          {/* 보안 인증 체계 안내 카드 3종 */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
            <div className="p-4 rounded-2xl bg-white/90 backdrop-blur-sm border border-slate-200/80 shadow-sm space-y-2">
              <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center font-bold">
                <Lock className="w-4 h-4" />
              </div>
              <h3 className="text-xs font-extrabold text-slate-900">Google 단일 인증</h3>
              <p className="text-[11px] text-slate-500 leading-relaxed font-medium">
                별도 패스워드 없이 승인된 사내 Google 계정으로 안전하게 접근
              </p>
            </div>

            <div className="p-4 rounded-2xl bg-white/90 backdrop-blur-sm border border-slate-200/80 shadow-sm space-y-2">
              <div className="w-8 h-8 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center font-bold">
                <Building2 className="w-4 h-4" />
              </div>
              <h3 className="text-xs font-extrabold text-slate-900">권한 자동 연동</h3>
              <p className="text-[11px] text-slate-500 leading-relaxed font-medium">
                로그인된 Google 이메일 기반으로 소속 사업장 및 권한을 자동 적용
              </p>
            </div>

            <div className="p-4 rounded-2xl bg-white/90 backdrop-blur-sm border border-slate-200/80 shadow-sm space-y-2">
              <div className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center font-bold">
                <UserCheck className="w-4 h-4" />
              </div>
              <h3 className="text-xs font-extrabold text-slate-900">미등록 계정 차단</h3>
              <p className="text-[11px] text-slate-500 leading-relaxed font-medium">
                사전 등록되지 않은 외부 계정은 시스템 접근이 원천 차단
              </p>
            </div>
          </div>

          {/* iFrame 안내 팁 (필요 시) */}
          {isInsideIframe && (
            <div className="p-3 bg-amber-50/90 border border-amber-200/70 rounded-xl flex items-center justify-between gap-2 text-amber-800 text-xs">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                <span className="font-semibold">미리보기 프레임 안에서는 팝업 로그인이 차단될 수 있습니다.</span>
              </div>
              <button
                type="button"
                onClick={handleOpenInNewTab}
                className="px-2.5 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-[11px] font-bold shrink-0 flex items-center gap-1 transition-colors cursor-pointer"
              >
                <span>새 탭에서 열기</span>
                <ExternalLink className="w-3 h-3" />
              </button>
            </div>
          )}
        </section>

        {/* 2.2 우측 Google 단일 로그인 카드 (col-span-5) */}
        <section className="md:col-span-5 w-full max-w-md mx-auto z-20">
          <div className="bg-white border border-slate-200/80 rounded-3xl p-6 sm:p-8 shadow-xl shadow-slate-200/50 flex flex-col space-y-6">
            
            {/* 카드 상단 타이틀 */}
            <div className="flex items-center gap-3.5 pb-4 border-b border-slate-100">
              <img 
                src="/favicon-192.png?v=4" 
                alt="SAFETY GUARDIANS" 
                className="w-12 h-12 rounded-2xl shadow-md border border-slate-700/20 bg-slate-900 object-cover shrink-0" 
              />
              <div>
                <h2 className="text-xl font-black text-slate-900 tracking-tight">
                  SAFETY GUARDIANS
                </h2>
                <p className="text-xs text-slate-500 font-semibold mt-0.5">
                  Google 계정 단일 인증 (SSO)
                </p>
              </div>
            </div>

            {/* 카드 본문 상태 분기 */}
            {isResolving ? (
              /* 상태 A: 인증 또는 권한 확인 중 */
              <div className="flex flex-col items-center justify-center py-10 space-y-4 text-center">
                <div className="relative w-14 h-14 mb-2">
                  <div className="absolute inset-0 rounded-full border-4 border-blue-500/20"></div>
                  <div className="absolute inset-0 rounded-full border-4 border-blue-600 border-t-transparent animate-spin"></div>
                </div>
                <div className="space-y-1.5">
                  <h3 className="text-sm font-black text-slate-800">
                    {googleLoginStatus === 'resolving' ? '사용자 권한 검증 중...' : 'Google 인증 연결 중...'}
                  </h3>
                  <p className="text-xs text-slate-500 font-medium leading-relaxed">
                    {googleLoginStatus === 'resolving' 
                      ? 'Firestore user_accounts에 등록된 사용자 권한을 조회하고 있습니다.' 
                      : 'Google 로그인 창을 통해 인증을 완료해 주십시오.'}
                  </p>
                </div>
              </div>
            ) : displayErrorMessage ? (
              /* 상태 B: 에러 발생 (미등록 계정 / 비활성화 계정 / 네트워크 오류 등) */
              <div className="space-y-4">
                <div className={`p-4 rounded-2xl border flex flex-col gap-3 ${
                  googleLoginStatus === 'not_registered'
                    ? 'bg-rose-50 border-rose-200/80 text-rose-900'
                    : googleLoginStatus === 'inactive'
                    ? 'bg-amber-50 border-amber-200/80 text-amber-900'
                    : 'bg-rose-50 border-rose-200/80 text-rose-900'
                }`}>
                  <div className="flex items-start gap-2.5">
                    <AlertCircle className={`w-5 h-5 shrink-0 mt-0.5 ${
                      googleLoginStatus === 'inactive' ? 'text-amber-600' : 'text-rose-600'
                    }`} />
                    <div className="space-y-1">
                      <h4 className="text-xs font-black">
                        {googleLoginStatus === 'not_registered' 
                          ? '등록되지 않은 사용자입니다' 
                          : googleLoginStatus === 'inactive'
                          ? '비활성화된 계정입니다'
                          : googleLoginStatus === 'duplicate'
                          ? '계정 충돌 안내'
                          : '로그인 실패 안내'}
                      </h4>
                      <p className="text-xs font-medium leading-relaxed opacity-90">
                        {displayErrorMessage}
                      </p>
                    </div>
                  </div>

                  {googleLoginStatus === 'not_registered' && (
                    <div className="pt-2 border-t border-rose-200/60 text-[11px] text-rose-700 leading-normal font-medium">
                      💡 SAFETY GUARDIANS에 사전 등록된 사용자만 접근할 수 있습니다. 본사 관리자에게 사용자의 Google 계정(이메일) 등록을 요청해 주십시오.
                    </div>
                  )}
                </div>

                {/* 재시도 버튼 */}
                <button
                  type="button"
                  disabled={!authReady}
                  onClick={handleGoogleLogin}
                  className="w-full py-3 bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white rounded-xl text-sm font-bold transition-all shadow-md shadow-blue-500/20 flex items-center justify-center gap-2 cursor-pointer h-12"
                >
                  <RefreshCw className="w-4 h-4" />
                  <span>다른 Google 계정으로 다시 시도</span>
                </button>
              </div>
            ) : (
              /* 상태 C: 기본 Google 로그인 대기 화면 */
              <div className="space-y-5">
                <div className="p-4 bg-slate-50 border border-slate-100 rounded-2xl space-y-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-slate-800">
                    <CheckCircle2 className="w-4 h-4 text-blue-600 shrink-0" />
                    <span>사내 승인 계정 전용 접속</span>
                  </div>
                  <p className="text-[11.5px] text-slate-500 font-medium leading-relaxed">
                    등록된 Google 계정으로 로그인하시면 소속 사업장(공장) 및 관리자 권한이 자동으로 연결됩니다.
                  </p>
                </div>

                {/* Google 로그인 메인 버튼 */}
                <button
                  type="button"
                  disabled={!authReady || isSubmitting}
                  onClick={handleGoogleLogin}
                  className="w-full py-3.5 bg-white hover:bg-slate-50 active:bg-slate-100 text-slate-800 border-2 border-slate-200 hover:border-slate-300 rounded-2xl text-sm font-bold transition-all shadow-sm hover:shadow-md flex items-center justify-center gap-3 cursor-pointer select-none h-13 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <img 
                    src="https://www.gstatic.com/firebasejs/ui/2.0.0/images/auth/google.svg" 
                    alt="Google" 
                    className="w-5 h-5" 
                  />
                  <span>{!authReady ? '인증 서비스 초기화 중...' : 'Google 계정으로 로그인'}</span>
                </button>

                {/* 보안 알림 가이드 배너 */}
                <div className="p-3 bg-blue-50/70 border border-blue-100/60 rounded-xl flex items-start gap-2">
                  <Shield className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                  <p className="text-[11px] text-blue-800 font-medium leading-relaxed">
                    본 시스템은 미등록 사용자의 접근을 원천 차단합니다. 사전에 등록되지 않은 계정으로 로그인 시 즉시 로그아웃 처리됩니다.
                  </p>
                </div>
              </div>
            )}
          </div>
        </section>
      </main>

      {/* 3. 유니버설 푸터 */}
      <footer className="w-full border-t border-slate-200/60 bg-white/60 backdrop-blur-sm py-4 text-center z-10 mt-auto px-4">
        <p className="text-[11px] text-slate-500 font-medium">
          © 2026 E-safety Management SAFETY GUARDIANS. All Rights Reserved. Built with Google Cloud & Firebase Integration.
        </p>
      </footer>
    </div>
  );
}
