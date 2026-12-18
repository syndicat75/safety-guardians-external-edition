/**
 * @file useSpeechRecognition.ts
 * @description useChecklistSpeechInput을 하위 호환 형태로 제공하는 어댑터 훅입니다.
 *              단일 공통 음성인식 훅(useChecklistSpeechInput)을 내부적으로 사용하여
 *              동일 단어/문장 중복 입력을 근본적으로 차단합니다.
 */

import { useState, useCallback } from 'react';
import { useChecklistSpeechInput, SpeechInputMode } from './useChecklistSpeechInput';

export interface UseSpeechRecognitionProps {
  sessionId: string;
  inspectionId?: string;
  itemId?: string;
  value?: string;
  inputMode?: 'append' | 'overwrite';
  onChange?: (newValue: string) => void;
  onResult?: (finalText: string, interimText: string) => void;
  onEnd?: (finalValue: string) => void;
  onError?: (errorMessage: string) => void;
}

export function useSpeechRecognition({
  itemId = 'unknown_item',
  value = '',
  inputMode = 'append',
  onChange,
  onError
}: UseSpeechRecognitionProps) {
  const [error, setError] = useState<string | null>(null);

  const {
    isSupported,
    isListening,
    startSpeech,
    stopSpeech,
    cancelSpeech
  } = useChecklistSpeechInput();

  const startListening = useCallback(async () => {
    setError(null);
    const mode: SpeechInputMode = inputMode === 'overwrite' ? 'replace' : 'append';

    await startSpeech({
      itemId,
      currentText: value,
      mode,
      onChange: (_targetId, nextText) => {
        if (onChange) {
          onChange(nextText);
        }
      },
      onError: (errMsg) => {
        setError(errMsg);
        if (onError) {
          onError(errMsg);
        }
      }
    });
  }, [itemId, value, inputMode, onChange, onError, startSpeech]);

  return {
    isSupported,
    isListening,
    interimTranscript: '',
    finalTranscript: '',
    error,
    startListening,
    stopListening: stopSpeech,
    abortListening: cancelSpeech,
    timeLeft: 120,
    isWarning: false
  };
}
