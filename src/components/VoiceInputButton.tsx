/**
 * @file VoiceInputButton.tsx
 * @description 점검 및 평가의견, 개선요구사항 등 자유 기입 텍스트 영역에 음성-텍스트 변환(STT) 기능을 제공하는 공통 UI 컴포넌트입니다.
 *              단일 공통 음성인식 훅(useChecklistSpeechInput)을 사용하여 중복 입력을 근본적으로 차단하며,
 *              모바일 최적화 버튼 및 이어쓰기/새로입력 모드 전환을 제공합니다.
 */

import React, { useState } from 'react';
import { useChecklistSpeechInput } from '../hooks/useChecklistSpeechInput';
import { Sparkles, Mic, Trash2, Info } from 'lucide-react';
import { logFunctionCall, logEvent } from '../utils/logger';

interface VoiceInputButtonProps {
  /** 기존 입력 상자 내부의 문자열 값 */
  value: string;
  /** 최종 텍스트 결과물을 부모 상태로 돌려줄 콜백 함수 */
  onChange: (newValue: string) => void;
  /** 세션 식별 키 */
  sessionId: string;
  /** 점검 기록 고유 ID */
  inspectionId?: string;
  /** 평가문항 고유 ID */
  itemId?: string;
  /** 수정 불가능한 리드온리 상태 여부 */
  disabled?: boolean;
}

export default function VoiceInputButton({
  value,
  onChange,
  sessionId,
  itemId = 'unknown_item',
  disabled = false
}: VoiceInputButtonProps) {
  // 입력 모드: 'append' (기존 내용에 이어쓰기), 'overwrite' (기존 내용을 지우고 새로 입력)
  const [inputMode, setInputMode] = useState<'append' | 'overwrite'>('append');

  // 에러 얼럿 상태
  const [uiError, setUiError] = useState<string | null>(null);

  // 공통 음성인식 훅 연결
  const {
    isSupported,
    isListening,
    activeItemId,
    startSpeech,
    stopSpeech
  } = useChecklistSpeechInput();

  const isCurrentItemActive = isListening && activeItemId === itemId;

  /**
   * @function handleToggleListening
   * @description 음성입력 시작 또는 중지 버튼 클릭 시 음성엔진 상태를 전환합니다.
   */
  const handleToggleListening = () => {
    logFunctionCall('VoiceInputButton.handleToggleListening', { sessionId, isListening: isCurrentItemActive });
    if (disabled) return;

    if (isCurrentItemActive) {
      stopSpeech();
    } else {
      setUiError(null);
      startSpeech({
        itemId,
        currentText: value || '',
        mode: inputMode === 'overwrite' ? 'replace' : 'append',
        onChange: (_targetItemId, nextText) => {
          onChange(nextText);
          logEvent('VOICE_TEXT_COMMITTED', `Committed STT result for itemId: ${_targetItemId}, length: ${nextText.length}`);
        },
        onError: (errMsg) => {
          setUiError(errMsg);
        }
      });
    }
  };

  /**
   * @function handleClearText
   * @description 입력창 내용을 일괄 삭제합니다.
   */
  const handleClearText = () => {
    logFunctionCall('VoiceInputButton.handleClearText', { sessionId });
    if (disabled) return;
    if (window.confirm('입력창의 내용을 모두 지우시겠습니까?')) {
      onChange('');
      logEvent('VOICE_INPUT_CLEAR', `Cleared text content for session: ${sessionId}`);
    }
  };

  // 1. 브라우저 미지원 대체 인터페이스 렌더링
  if (!isSupported) {
    return (
      <div className="mt-1.5 p-3.5 bg-slate-100/80 border border-slate-200 rounded-xl text-[13px] md:text-[14px] text-slate-600 leading-relaxed font-semibold">
        <div className="flex items-start gap-2">
          <Info className="w-5 h-5 text-slate-400 shrink-0 mt-0.5" />
          <span>
            현재 브라우저는 음성입력을 지원하지 않습니다. Chrome 또는 삼성 인터넷 최신 버전에서 이용해 주세요.
          </span>
        </div>
      </div>
    );
  }

  if (disabled) {
    return null; // 읽기전용일 때는 음성입력 도구를 노출하지 않음
  }

  return (
    <div className="space-y-3 mt-1.5 select-none" id={`voice-container-${sessionId}`}>

      {/* 이어쓰기 vs 덮어쓰기 모드 스위치 및 조작 버튼부 */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-200/60 p-2.5 rounded-xl">

        {/* 입력 모드 라디오 토글 */}
        <div className="flex items-center gap-2">
          <span className="text-xs text-slate-500 font-extrabold shrink-0 mr-1">모드:</span>

          <button
            type="button"
            disabled={isListening}
            onClick={() => setInputMode('append')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-all ${
              inputMode === 'append'
                ? 'bg-indigo-600 text-white border-indigo-700 shadow-2xs'
                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
            } ${isListening ? 'opacity-60 cursor-not-allowed' : ''}`}
          >
            기존 글에 이어쓰기
          </button>

          <button
            type="button"
            disabled={isListening}
            onClick={() => setInputMode('overwrite')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-all ${
              inputMode === 'overwrite'
                ? 'bg-rose-600 text-white border-rose-700 shadow-2xs'
                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
            } ${isListening ? 'opacity-60 cursor-not-allowed' : ''}`}
          >
            기존 글 비우고 새로 입력
          </button>
        </div>

        {/* 조작 액션 리스트 */}
        <div className="flex items-center gap-2.5">
          {/* 입력내용 지우기 */}
          {value && !isListening && (
            <button
              type="button"
              onClick={handleClearText}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-rose-600 hover:text-rose-700 hover:bg-rose-50 border border-transparent rounded-lg transition-all min-h-[44px]"
              title="텍스트 전체 지우기"
            >
              <Trash2 className="w-4 h-4" />
              <span>전체 삭제</span>
            </button>
          )}

          {/* 메인 녹음 트리거 버튼 (모바일 최소 가동 기준 44px 터치 패널 엄격 보증) */}
          <button
            type="button"
            onClick={handleToggleListening}
            disabled={isListening && !isCurrentItemActive}
            className={`inline-flex items-center justify-center gap-2 px-4.5 py-2.5 rounded-xl text-[14px] font-extrabold border transition-all shadow-2xs select-none min-h-[44px] ${
              isCurrentItemActive
                ? 'bg-rose-600 text-white border-rose-700 hover:bg-rose-700 ring-4 ring-rose-100 animate-pulse'
                : 'bg-white hover:bg-indigo-50/35 text-indigo-700 border-indigo-200 hover:border-indigo-400'
            } ${isListening && !isCurrentItemActive ? 'opacity-50 cursor-not-allowed' : ''}`}
          >
            {isCurrentItemActive ? (
              <>
                <span className="relative flex h-2 w-2 shrink-0">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-white opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-white"></span>
                </span>
                <span>🔴 음성입력 중지</span>
              </>
            ) : (
              <>
                <Mic className="w-4 h-4 text-indigo-600" />
                <span>🎤 음성입력 시작</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* 에러 발생 메시지 배너 */}
      {uiError && (
        <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-700 text-xs md:text-sm font-semibold flex items-start gap-1.5">
          <Info className="w-4 h-4 shrink-0 mt-0.5 text-rose-500" />
          <span>{uiError}</span>
        </div>
      )}

      {/* 음성인식 진행 중 시각적 실시간 피드백 컴포넌트 렌더링 */}
      {isCurrentItemActive && (
        <div className="p-4 bg-indigo-50/40 border border-indigo-100 rounded-xl space-y-2 animate-fade-in">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="flex h-2 w-2 shrink-0">
                <span className="animate-ping absolute inline-flex h-2 w-2 rounded-full bg-rose-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2 w-2 bg-rose-500"></span>
              </span>
              <span className="text-xs text-indigo-700 font-extrabold">현장 마이크 음성 변환 중...</span>
            </div>
          </div>

          <div className="bg-white/80 border border-indigo-100 p-3 rounded-lg min-h-[50px] text-[14px] md:text-[15px] leading-relaxed break-all font-semibold select-text flex items-center justify-between">
            <span className="text-slate-500 text-xs font-normal">
              말씀을 마치시면 자동으로 문장이 정리 입력됩니다.
            </span>
          </div>
        </div>
      )}

      {/* 개인정보 및 원본 음성 무저장 안내 문구 */}
      <div className="flex items-center gap-1.5 pl-1 text-[11px] text-slate-400 font-semibold">
        <Sparkles className="w-3.5 h-3.5 text-slate-300" />
        <span>음성은 점검의견 입력을 위한 문자 변환에만 사용되며, 음성파일은 별도로 저장하지 않습니다.</span>
      </div>

    </div>
  );
}
