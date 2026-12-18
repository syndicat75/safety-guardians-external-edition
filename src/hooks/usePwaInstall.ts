/**
 * @file usePwaInstall.ts
 * @description SAFETY GUARDIANS PWA 설치 상태 감지, beforeinstallprompt 캡처,
 *              iOS 홈 화면 추가 안내 및 사용자 경험 최적화 훅입니다.
 */

import { useState, useEffect, useCallback, useRef } from 'react';

export const PWA_PROMPT_SEEN_KEY = 'safety_guardians_install_prompt_seen_v1';

export interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{
    outcome: 'accepted' | 'dismissed';
    platform: string;
  }>;
}

export type ClosePromptReason = 'later' | 'close' | 'installed' | 'ios_confirm';

export interface UsePwaInstallReturn {
  isStandalone: boolean;
  isIOS: boolean;
  isAndroid: boolean;
  canNativePrompt: boolean;
  showPrompt: boolean;
  isManualTrigger: boolean;
  promptInstall: () => Promise<'accepted' | 'dismissed' | 'unsupported'>;
  openInstallPrompt: (manual?: boolean) => void;
  closeInstallPrompt: (reason: ClosePromptReason) => void;
}

/**
 * PWA 독립실행(Standalone) 모드 여부 감지
 */
export function checkIsStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  
  const displayModeStandalone = window.matchMedia('(display-mode: standalone)').matches;
  const navigatorStandalone = (window.navigator as unknown as { standalone?: boolean })?.standalone === true;
  const isTwa = typeof document !== 'undefined' && document.referrer?.startsWith('android-app://');

  return displayModeStandalone || navigatorStandalone || isTwa;
}

/**
 * iOS 기기(iPhone, iPad, iPod 및 iPadOS Safari) 여부 감지
 */
export function checkIsIOS(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent.toLowerCase();
  const isIosDevice = /iphone|ipad|ipod/.test(ua);
  const isIpadOS = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  return isIosDevice || isIpadOS;
}

/**
 * Android 기기 여부 감지
 */
export function checkIsAndroid(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return /android/.test(navigator.userAgent.toLowerCase());
}

/**
 * PWA 설치 제어 훅
 */
export function usePwaInstall(): UsePwaInstallReturn {
  const [isStandalone, setIsStandalone] = useState<boolean>(() => checkIsStandalone());
  const [isIOS] = useState<boolean>(() => checkIsIOS());
  const [isAndroid] = useState<boolean>(() => checkIsAndroid());
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [showPrompt, setShowPrompt] = useState<boolean>(false);
  const [isManualTrigger, setIsManualTrigger] = useState<boolean>(false);

  const deferredPromptRef = useRef<BeforeInstallPromptEvent | null>(null);

  // 1. Standalone 모드 리스너 및 브라우저 이벤트 감지
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const updateStandalone = () => {
      const standalone = checkIsStandalone();
      setIsStandalone(standalone);
      if (standalone) {
        setShowPrompt(false);
      }
    };

    const mediaQuery = window.matchMedia('(display-mode: standalone)');
    try {
      mediaQuery.addEventListener('change', updateStandalone);
    } catch (_) {
      mediaQuery.addListener?.(updateStandalone);
    }

    // beforeinstallprompt 캡처
    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      const promptEvent = e as BeforeInstallPromptEvent;
      deferredPromptRef.current = promptEvent;
      setDeferredPrompt(promptEvent);
      console.log('[PWA] beforeinstallprompt event captured');
    };

    // appinstalled 감지
    const handleAppInstalled = () => {
      console.log('[PWA] Application installed successfully (appinstalled event fired)');
      setIsStandalone(true);
      deferredPromptRef.current = null;
      setDeferredPrompt(null);
      setShowPrompt(false);
      try {
        localStorage.setItem(PWA_PROMPT_SEEN_KEY, 'true');
      } catch (err) {
        console.warn('[PWA] Failed to write localStorage:', err);
      }
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      try {
        mediaQuery.removeEventListener('change', updateStandalone);
      } catch (_) {
        mediaQuery.removeListener?.(updateStandalone);
      }
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  // 2. 최초 접속 사용자 기준 팝업 노출 타이밍 (1.5 ~ 2.5초 후 안정적으로 노출)
  useEffect(() => {
    if (typeof window === 'undefined') return;

    // 이미 standalone 실행 중이면 절대 자동 표시하지 않음
    if (checkIsStandalone()) {
      return;
    }

    let hasSeenPrompt = false;
    try {
      hasSeenPrompt = localStorage.getItem(PWA_PROMPT_SEEN_KEY) === 'true';
    } catch (_) {
      hasSeenPrompt = false;
    }

    if (hasSeenPrompt) {
      return;
    }

    // 2.0초(2000ms) 지연 후 표시하여 초기 부팅/로그인 안정성 확보
    const timer = window.setTimeout(() => {
      if (!checkIsStandalone()) {
        setShowPrompt(true);
        setIsManualTrigger(false);
      }
    }, 2000);

    return () => {
      window.clearTimeout(timer);
    };
  }, []);

  /**
   * 사용자가 나중에, 닫기, 설치시도 완료, iOS 안내 확인을 선택했을 때 호출
   */
  const closeInstallPrompt = useCallback((reason: ClosePromptReason) => {
    setShowPrompt(false);
    setIsManualTrigger(false);

    // 사용자가 명시적인 행동을 취했을 때에만 영구 seen으로 저장
    try {
      localStorage.setItem(PWA_PROMPT_SEEN_KEY, 'true');
      console.log(`[PWA] Install prompt closed with reason: ${reason}, saved to localStorage`);
    } catch (e) {
      console.warn('[PWA] Failed to save seen state to localStorage:', e);
    }
  }, []);

  /**
   * 사용자 메뉴나 사이드바에서 수동으로 설치 팝업을 열 때 호출
   */
  const openInstallPrompt = useCallback((manual: boolean = true) => {
    if (checkIsStandalone()) {
      setIsStandalone(true);
      return;
    }
    setIsManualTrigger(manual);
    setShowPrompt(true);
  }, []);

  /**
   * PWA 네이티브 설치창 실행
   */
  const promptInstall = useCallback(async (): Promise<'accepted' | 'dismissed' | 'unsupported'> => {
    const promptEvent = deferredPromptRef.current || deferredPrompt;
    if (!promptEvent) {
      console.log('[PWA] promptInstall called but no deferredPrompt available');
      return 'unsupported';
    }

    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      console.log('[PWA] User choice outcome:', choice.outcome);

      // 설치 창 호출 후에는 이벤트 일회성 소멸
      deferredPromptRef.current = null;
      setDeferredPrompt(null);

      // 사용자가 어떤 선택을 했든 현재 안내 처리는 완료로 마킹
      closeInstallPrompt(choice.outcome === 'accepted' ? 'installed' : 'later');

      if (choice.outcome === 'accepted') {
        setIsStandalone(true);
      }

      return choice.outcome;
    } catch (error) {
      console.error('[PWA] Error during prompt():', error);
      return 'unsupported';
    }
  }, [deferredPrompt, closeInstallPrompt]);

  return {
    isStandalone,
    isIOS,
    isAndroid,
    canNativePrompt: !!deferredPrompt,
    showPrompt,
    isManualTrigger,
    promptInstall,
    openInstallPrompt,
    closeInstallPrompt,
  };
}
