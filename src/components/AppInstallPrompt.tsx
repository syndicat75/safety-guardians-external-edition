/**
 * @file AppInstallPrompt.tsx
 * @description SAFETY GUARDIANS PWA 최초 접속 안내 및 설치 유도 팝업 컴포넌트입니다.
 *              PC(Chrome/Edge), Android, iOS Safari 맞춤형 UX를 제공합니다.
 */

import React, { useState } from 'react';
import { 
  X, 
  Download, 
  Check, 
  Share, 
  PlusSquare, 
  Smartphone, 
  Monitor, 
  ExternalLink,
  Sparkles,
  CheckCircle2
} from 'lucide-react';
import { UsePwaInstallReturn } from '../hooks/usePwaInstall';

interface AppInstallPromptProps {
  installState: UsePwaInstallReturn;
}

export default function AppInstallPrompt({ installState }: AppInstallPromptProps): React.JSX.Element | null {
  const {
    isStandalone,
    isIOS,
    isAndroid,
    canNativePrompt,
    showPrompt,
    isManualTrigger,
    promptInstall,
    closeInstallPrompt,
  } = installState;

  const [isInstalling, setIsInstalling] = useState<boolean>(false);
  const [showIosGuide, setShowIosGuide] = useState<boolean>(isIOS);

  // 1. 이미 standalone 모드로 실행 중인데 사용자가 수동 메뉴를 누른 경우
  if (isStandalone && isManualTrigger && showPrompt) {
    return (
      <div 
        id="pwa-install-modal-backdrop"
        className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs animate-fade-in"
        onClick={() => closeInstallPrompt('close')}
      >
        <div 
          id="pwa-installed-already-card"
          className="bg-white border border-slate-200 rounded-2xl p-6 max-w-sm w-full shadow-2xl text-center space-y-4"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="w-12 h-12 rounded-2xl bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto shadow-xs">
            <CheckCircle2 className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-base font-black text-slate-900">앱이 이미 설치되어 있습니다</h3>
            <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">
              현재 SAFETY GUARDIANS 독립 실행(Standalone) 앱 환경에서 정상적으로 사용 중입니다.
            </p>
          </div>
          <button
            type="button"
            id="pwa-installed-already-confirm-btn"
            onClick={() => closeInstallPrompt('close')}
            className="w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white text-xs font-bold rounded-xl shadow-xs transition-colors cursor-pointer"
          >
            확인
          </button>
        </div>
      </div>
    );
  }

  // 2. 팝업이 비활성화 상태이거나 이미 standalone 실행 중이면 미렌더링
  if (!showPrompt || isStandalone) {
    return null;
  }

  /**
   * [앱 설치] 버튼 핸들러
   */
  const handleInstallClick = async () => {
    if (isIOS) {
      setShowIosGuide(true);
      return;
    }

    if (canNativePrompt) {
      setIsInstalling(true);
      try {
        await promptInstall();
      } finally {
        setIsInstalling(false);
      }
    } else {
      // native prompt를 직접 호출할 수 없는 브라우저 환경 (수동 안내 표시)
      alert(
        isAndroid
          ? "브라우저 우측 상단 메뉴(⋮)에서 [앱 설치] 또는 [홈 화면에 추가]를 선택해 주세요."
          : "브라우저 주소창 오른쪽의 [설치 아이콘] 또는 브라우저 메뉴(⋮)에서 [SAFETY GUARDIANS 설치]를 선택해 주세요."
      );
      closeInstallPrompt('installed');
    }
  };

  return (
    <div 
      id="pwa-install-modal-backdrop"
      className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-950/60 backdrop-blur-xs transition-opacity duration-300"
      onClick={() => closeInstallPrompt('close')}
      role="dialog"
      aria-modal="true"
      aria-labelledby="pwa-install-title"
    >
      <div 
        id="pwa-install-modal-card"
        className="bg-white border-t sm:border border-slate-200 rounded-t-3xl sm:rounded-2xl max-w-md w-full shadow-2xl overflow-hidden transition-all transform animate-fade-in text-slate-800 max-h-[90vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 상단 헤더 바 */}
        <div className="flex items-center justify-between px-5 pt-5 pb-3 border-b border-slate-100 shrink-0">
          <div className="flex items-center gap-2">
            <span className="px-2 py-0.5 text-[10px] font-black uppercase tracking-wider bg-indigo-50 text-indigo-700 border border-indigo-200/60 rounded-md flex items-center gap-1">
              <Sparkles className="w-3 h-3 text-indigo-600" />
              PWA APP
            </span>
            <span className="text-[11px] font-bold text-slate-400">
              {isIOS ? 'iOS Safari' : isAndroid ? 'Android' : '데스크톱 / 모바일'}
            </span>
          </div>
          <button
            type="button"
            id="pwa-install-close-btn"
            onClick={() => closeInstallPrompt('close')}
            className="p-1.5 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
            aria-label="닫기"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 본문 콘텐츠 스크롤 영역 */}
        <div className="p-5 overflow-y-auto space-y-4">
          {/* 앱 브랜드 및 로고 */}
          <div className="flex items-center gap-3.5">
            <img 
              src="/favicon-192.png?v=4" 
              alt="SAFETY GUARDIANS 아이콘" 
              className="w-14 h-14 rounded-2xl shadow-md border border-slate-200/60 p-0.5 bg-slate-900 object-cover shrink-0"
              referrerPolicy="no-referrer"
            />
            <div className="min-w-0 flex-1">
              <h2 id="pwa-install-title" className="text-base font-black text-slate-900 tracking-tight leading-snug">
                SAFETY GUARDIANS
              </h2>
              <p className="text-xs text-slate-500 font-medium mt-0.5 leading-snug">
                앱으로 설치하면 더 편리하게 사용할 수 있습니다.
              </p>
            </div>
          </div>

          {/* iOS Safari 전용 설치 안내 스텝 */}
          {isIOS || showIosGuide ? (
            <div className="bg-indigo-50/70 border border-indigo-150 rounded-2xl p-4 space-y-3">
              <div className="flex items-center gap-2">
                <Smartphone className="w-4 h-4 text-indigo-600 shrink-0" />
                <h3 className="text-xs font-black text-indigo-900">
                  Safari 홈 화면에 추가 방법
                </h3>
              </div>
              
              <ol className="space-y-2.5 text-xs text-slate-700">
                <li className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-indigo-600 text-white font-black text-[11px] flex items-center justify-center shrink-0 mt-0.5">
                    1
                  </span>
                  <div className="flex-1 leading-snug">
                    Safari 브라우저 하단 또는 상단의 <strong className="text-indigo-950 font-bold inline-flex items-center gap-1 bg-white px-1.5 py-0.5 rounded border border-indigo-200"><Share className="w-3 h-3 text-indigo-600 inline" /> [공유]</strong> 버튼을 누릅니다.
                  </div>
                </li>

                <li className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-indigo-600 text-white font-black text-[11px] flex items-center justify-center shrink-0 mt-0.5">
                    2
                  </span>
                  <div className="flex-1 leading-snug">
                    공유 메뉴를 아래로 스크롤하여 <strong className="text-indigo-950 font-bold inline-flex items-center gap-1 bg-white px-1.5 py-0.5 rounded border border-indigo-200"><PlusSquare className="w-3 h-3 text-indigo-600 inline" /> [홈 화면에 추가]</strong>를 선택합니다.
                  </div>
                </li>

                <li className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-indigo-600 text-white font-black text-[11px] flex items-center justify-center shrink-0 mt-0.5">
                    3
                  </span>
                  <div className="flex-1 leading-snug">
                    화면 우측 상단의 <strong className="text-indigo-950 font-bold bg-white px-1.5 py-0.5 rounded border border-indigo-200">[추가]</strong>를 터치합니다.
                  </div>
                </li>

                <li className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-indigo-600 text-white font-black text-[11px] flex items-center justify-center shrink-0 mt-0.5">
                    4
                  </span>
                  <div className="flex-1 leading-snug">
                    홈 화면에 생성된 <strong className="text-slate-900 font-bold">SAFETY GUARDIANS</strong> 아이콘으로 바로 실행합니다.
                  </div>
                </li>
              </ol>
            </div>
          ) : (
            /* 일반 PWA 특장점 체크리스트 (PC / Android) */
            <div className="bg-slate-50 border border-slate-150 rounded-2xl p-3.5 space-y-2">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-700">
                <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0 stroke-[3]" />
                <span>바탕화면 / 홈 화면에서 터치 한 번으로 바로 실행</span>
              </div>
              <div className="flex items-center gap-2 text-xs font-bold text-slate-700">
                <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0 stroke-[3]" />
                <span>주소창 없이 네이티브 전체 화면 앱처럼 넓고 쾌적한 사용</span>
              </div>
              <div className="flex items-center gap-2 text-xs font-bold text-slate-700">
                <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0 stroke-[3]" />
                <span>안전점검 현장에서도 빠르고 즉각적인 응답성</span>
              </div>
              <div className="flex items-center gap-2 text-xs font-bold text-slate-700">
                <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0 stroke-[3]" />
                <span>PC(Windows / macOS)와 모바일(Android) 모두 완벽 지원</span>
              </div>
            </div>
          )}

          {/* PC 또는 Android 브라우저에서 beforeinstallprompt가 아직 대기 중이 아닐 때의 친절한 보조 설명 */}
          {!isIOS && !canNativePrompt && (
            <div className="p-3 bg-amber-50 border border-amber-200/80 rounded-xl text-[11px] text-amber-900 flex items-start gap-2 leading-relaxed">
              <Monitor className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                브라우저 주소창 우측의 <strong>설치 아이콘(⊕)</strong> 또는 상단 메뉴<strong>(⋮) &gt; [앱 설치]</strong>를 통해서도 언제든지 설치하실 수 있습니다.
              </div>
            </div>
          )}
        </div>

        {/* 하단 액션 버튼 그룹 */}
        <div className="p-4 bg-slate-50/80 border-t border-slate-150 flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            id="pwa-install-dismiss-btn"
            onClick={() => closeInstallPrompt('later')}
            className="flex-1 py-2.5 px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 active:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer text-center"
          >
            나중에
          </button>

          {isIOS ? (
            <button
              type="button"
              id="pwa-install-ios-confirm-btn"
              onClick={() => closeInstallPrompt('ios_confirm')}
              className="flex-1 py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white text-xs font-black shadow-xs transition-colors cursor-pointer flex items-center justify-center gap-1.5"
            >
              <Check className="w-4 h-4 stroke-[2.5]" />
              확인했습니다
            </button>
          ) : (
            <button
              type="button"
              id="pwa-install-confirm-btn"
              onClick={handleInstallClick}
              disabled={isInstalling}
              className="flex-1 py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 disabled:bg-indigo-400 text-white text-xs font-black shadow-xs transition-colors cursor-pointer flex items-center justify-center gap-1.5"
            >
              <Download className="w-4 h-4" />
              {isInstalling ? '설치 진행 중...' : '앱 설치'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
