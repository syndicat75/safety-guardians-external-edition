/**
 * @file useChecklistSpeechInput.ts
 * @description 현장 점검기록 및 개선요구사항 전용 공통 단일 음성입력 커스텀 훅입니다.
 *              모바일(삼성 인터넷 / Chrome 등)에서의 문장 중복 누적 입력을 근본 차단하기 위해
 *              continuous=false, interimResults=false 단일 세션 모드로 동작하며,
 *              세션 시작 시 baseText 고정 및 단 1회의 final result만 반영합니다.
 */

import { useState, useRef, useCallback, useEffect } from 'react';

export type SpeechInputMode = 'append' | 'replace';

export interface StartSpeechOptions {
  /** 대상 아이템 또는 필드의 고유 식별자 */
  itemId: string;
  /** 음성 시작 시점의 현재 텍스트 */
  currentText: string;
  /** 입력 모드: 'append' (기존 글 뒤에 이어쓰기) | 'replace' (기존 글 지우고 대체) */
  mode: SpeechInputMode;
  /** 최종 변환 텍스트 반영 콜백 (itemId, nextText) */
  onChange: (itemId: string, nextText: string) => void;
  /** 에러 발생 시 콜백 */
  onError?: (errorMessage: string) => void;
}

export interface UseChecklistSpeechInputResult {
  /** 현재 음성인식 진행 중 여부 */
  isListening: boolean;
  /** 현재 음성인식이 작동 중인 itemId */
  activeItemId: string | null;
  /** 브라우저 음성인식 지원 여부 */
  isSupported: boolean;
  /** 음성인식 시작 함수 */
  startSpeech: (options: StartSpeechOptions) => Promise<void>;
  /** 음성인식 정상 중지 함수 */
  stopSpeech: () => void;
  /** 음성인식 취소 함수 */
  cancelSpeech: () => void;
}

/**
 * @function mergeSpeechResult
 * @description 시작 시점의 baseText와 음성 인식 결과인 speechText를 모드에 맞게 자연스럽게 결합합니다.
 */
export function mergeSpeechResult(
  baseText: string,
  speechText: string,
  mode: SpeechInputMode
): string {
  const speech = String(speechText || '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!speech) {
    return mode === 'append' ? String(baseText || '').trim() : '';
  }

  if (mode === 'replace') {
    return speech;
  }

  const base = String(baseText || '').trim();
  if (!base) {
    return speech;
  }

  return `${base} ${speech}`;
}

const SpeechRecognitionConstructor =
  typeof window !== 'undefined'
    ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
    : null;

/**
 * @hook useChecklistSpeechInput
 * @description 전체 애플리케이션에서 단 하나만 존재하는 음성입력 표준 훅입니다.
 */
export function useChecklistSpeechInput(): UseChecklistSpeechInputResult {
  const [isListening, setIsListening] = useState<boolean>(false);
  const [activeItemId, setActiveItemId] = useState<string | null>(null);

  const isSupported = !!SpeechRecognitionConstructor;

  // 세션 제어용 refs
  const recognitionRef = useRef<any>(null);
  const activeSessionIdRef = useRef<number>(0);
  const activeItemIdRef = useRef<string | null>(null);
  const baseTextRef = useRef<string>('');
  const resultAppliedRef = useRef<boolean>(false);
  const startingRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(true);

  // 콜백 최신화를 위한 ref (stale closure 방지)
  const onChangeRef = useRef<((itemId: string, nextText: string) => void) | null>(null);
  const onErrorRef = useRef<((msg: string) => void) | null>(null);

  /**
   * @function disposeRecognition
   * @description 기존 음성인식 인스턴스가 존재하면 리스너를 완전히 해제하고 강제 취소/폐기합니다.
   */
  const disposeRecognition = useCallback(() => {
    const recognition = recognitionRef.current;
    if (!recognition) return;

    try {
      recognition.onstart = null;
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      recognition.onspeechend = null;
      recognition.onnomatch = null;
      recognition.abort();
    } catch (err) {
      // 이미 종료되었거나 미초기화 상태인 경우 무시
    } finally {
      recognitionRef.current = null;
    }
  }, []);

  /**
   * @function stopSpeech
   * @description 현재 세션을 안전하게 종료합니다. (세션 ID 증가로 잔여 이벤트 무효화)
   */
  const stopSpeech = useCallback(() => {
    activeSessionIdRef.current += 1;

    const recognition = recognitionRef.current;
    recognitionRef.current = null;

    if (recognition) {
      try {
        recognition.onresult = null;
        recognition.onend = null;
        recognition.onerror = null;
        recognition.stop();
      } catch (err) {
        try {
          recognition.abort();
        } catch (e) {}
      }
    }

    activeItemIdRef.current = null;
    startingRef.current = false;
    setIsListening(false);
    setActiveItemId(null);
  }, []);

  /**
   * @function cancelSpeech
   * @description 현재 세션을 취소합니다.
   */
  const cancelSpeech = useCallback(() => {
    stopSpeech();
  }, [stopSpeech]);

  /**
   * @function startSpeech
   * @description 단일 세션 음성인식을 시작합니다.
   */
  const startSpeech = useCallback(
    async (options: StartSpeechOptions) => {
      if (!isSupported) {
        const errorMsg =
          '현재 브라우저는 음성입력을 지원하지 않습니다. Chrome 또는 삼성 인터넷 최신 버전에서 이용해 주세요.';
        options.onError?.(errorMsg);
        return;
      }

      if (startingRef.current) {
        return;
      }

      startingRef.current = true;

      // 콜백 ref 갱신
      onChangeRef.current = options.onChange;
      onErrorRef.current = options.onError || null;

      // 1. 기존 인스턴스 폐기 및 새로운 세션 ID 부여
      activeSessionIdRef.current += 1;
      const currentSessionId = activeSessionIdRef.current;

      disposeRecognition();

      // 2. 세션 메타 고정
      activeItemIdRef.current = options.itemId;
      baseTextRef.current =
        options.mode === 'append' ? String(options.currentText || '').trim() : '';
      resultAppliedRef.current = false;

      if (process.env.NODE_ENV !== 'production') {
        console.info('[SPEECH_START_REQUEST]', {
          sessionId: currentSessionId,
          itemId: options.itemId,
          mode: options.mode,
          baseTextLength: baseTextRef.current.length
        });
      }

      try {
        const recognition = new SpeechRecognitionConstructor();

        // 가장 두터운 안정성을 제공하는 모바일 단일 인식 설정
        recognition.lang = 'ko-KR';
        recognition.continuous = false;
        recognition.interimResults = false;
        recognition.maxAlternatives = 1;

        recognition.onstart = () => {
          if (
            currentSessionId !== activeSessionIdRef.current ||
            !mountedRef.current
          ) {
            return;
          }

          startingRef.current = false;
          setIsListening(true);
          setActiveItemId(options.itemId);

          if (process.env.NODE_ENV !== 'production') {
            console.info('[SPEECH_RECOGNITION_STARTED]', {
              sessionId: currentSessionId,
              itemId: options.itemId
            });
          }
        };

        recognition.onresult = (event: any) => {
          if (
            currentSessionId !== activeSessionIdRef.current ||
            !mountedRef.current
          ) {
            return;
          }

          if (activeItemIdRef.current !== options.itemId) {
            return;
          }

          if (resultAppliedRef.current) {
            if (process.env.NODE_ENV !== 'production') {
              console.warn('[SPEECH_DUPLICATE_RESULT_IGNORED]', {
                sessionId: currentSessionId,
                itemId: options.itemId
              });
            }
            return;
          }

          let finalText = '';

          for (let index = event.resultIndex; index < event.results.length; index += 1) {
            const result = event.results[index];
            if (!result || !result.isFinal) {
              continue;
            }

            const transcript = String(result[0]?.transcript || '')
              .replace(/\s+/g, ' ')
              .trim();

            if (!transcript) {
              continue;
            }

            finalText = finalText ? `${finalText} ${transcript}` : transcript;
          }

          if (!finalText) {
            return;
          }

          resultAppliedRef.current = true;

          const nextText = mergeSpeechResult(
            baseTextRef.current,
            finalText,
            options.mode
          );

          if (process.env.NODE_ENV !== 'production') {
            console.info('[SPEECH_FINAL_RESULT_RECEIVED]', {
              sessionId: currentSessionId,
              itemId: options.itemId,
              eventResultIndex: event.resultIndex,
              resultCount: event.results.length
            });

            console.info('[SPEECH_RESULT_APPLIED_ONCE]', {
              sessionId: currentSessionId,
              itemId: options.itemId,
              finalTextLength: finalText.length,
              nextTextLength: nextText.length
            });
          }

          if (onChangeRef.current) {
            onChangeRef.current(options.itemId, nextText);
          }
        };

        recognition.onerror = (event: any) => {
          if (
            currentSessionId !== activeSessionIdRef.current ||
            !mountedRef.current
          ) {
            return;
          }

          startingRef.current = false;
          setIsListening(false);
          setActiveItemId(null);

          const errType = event.error;

          if (errType === 'aborted') {
            return; // 수동 취소인 경우 에러 무시
          }

          let userFriendlyMsg = '음성인식 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.';

          switch (errType) {
            case 'not-allowed':
              userFriendlyMsg =
                '마이크 사용 권한이 거부되었습니다. 브라우저 설정에서 이 사이트의 마이크 권한을 허용해 주세요.';
              break;
            case 'service-not-allowed':
              userFriendlyMsg = '음성인식 서비스가 허용되지 않았습니다.';
              break;
            case 'audio-capture':
              userFriendlyMsg = '사용 가능한 마이크를 찾을 수 없습니다.';
              break;
            case 'no-speech':
              userFriendlyMsg =
                '음성이 감지되지 않았습니다. 마이크를 가까이 두고 다시 시도해 주세요.';
              break;
            case 'network':
              userFriendlyMsg =
                '네트워크 상태 또는 음성인식 서버 연결에 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.';
              break;
          }

          if (onErrorRef.current) {
            onErrorRef.current(userFriendlyMsg);
          }
        };

        recognition.onend = () => {
          if (
            currentSessionId !== activeSessionIdRef.current ||
            !mountedRef.current
          ) {
            return;
          }

          if (process.env.NODE_ENV !== 'production') {
            console.info('[SPEECH_RECOGNITION_ENDED]', {
              sessionId: currentSessionId,
              itemId: options.itemId,
              resultApplied: resultAppliedRef.current
            });
          }

          recognitionRef.current = null;
          activeItemIdRef.current = null;
          startingRef.current = false;
          setIsListening(false);
          setActiveItemId(null);
        };

        recognitionRef.current = recognition;
        recognition.start();
      } catch (err: any) {
        startingRef.current = false;
        setIsListening(false);
        setActiveItemId(null);
        disposeRecognition();

        const startErrMsg =
          '음성인식을 시작하지 못했습니다. 마이크 권한 상태 및 연결을 확인해 주세요.';
        if (options.onError) {
          options.onError(startErrMsg);
        }
      }
    },
    [isSupported, disposeRecognition]
  );

  // 언마운트 시 클린업
  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      activeSessionIdRef.current += 1;
      disposeRecognition();
    };
  }, [disposeRecognition]);

  return {
    isListening,
    activeItemId,
    isSupported,
    startSpeech,
    stopSpeech,
    cancelSpeech
  };
}
