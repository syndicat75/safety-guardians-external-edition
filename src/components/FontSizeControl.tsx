/**
 * @file FontSizeControl.tsx
 * @description 글자 크기 조절 버튼 (가− · 배율 · 가+). 배율을 누르면 기본(100%)으로 돌아갑니다.
 *  설정은 이 기기에만 저장되며 다음 접속 때도 유지됩니다.
 */
import React, { useEffect, useState } from 'react';
import { FONT_SCALE_LEVELS, getFontScale, setFontScale, stepFontScale, subscribeFontScale } from '../utils/fontScale';

export default function FontSizeControl({ className = '' }: { className?: string }) {
  const [scale, setScale] = useState<number>(() => getFontScale());
  useEffect(() => subscribeFontScale(setScale), []);

  const min = FONT_SCALE_LEVELS[0];
  const max = FONT_SCALE_LEVELS[FONT_SCALE_LEVELS.length - 1];
  const pct = Math.round(scale * 100);
  const change = (dir: 1 | -1) => setFontScale(stepFontScale(scale, dir));

  // 버튼 자체 글자는 배율과 무관하게 고정 크기(style)로 두어 헤더 높이를 유지합니다.
  const btn = 'h-8 w-8 flex items-center justify-center font-black text-indigo-700 hover:bg-indigo-100 active:bg-indigo-200 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition-colors leading-none';
  return (
    <div role="group" aria-label="글자 크기 조절" id="font-size-control"
      className={`flex items-center bg-indigo-50 border border-indigo-200 rounded-full h-8 shrink-0 overflow-hidden ${className}`}>
      <button type="button" id="btn-font-smaller" onClick={() => change(-1)} disabled={scale <= min}
        aria-label="글자 작게" title="글자 작게" className={`${btn} rounded-l-full`} style={{ fontSize: 12 }}>
        가<span aria-hidden="true" style={{ fontSize: 10 }}>−</span>
      </button>
      <button type="button" id="btn-font-reset" onClick={() => setFontScale(1)}
        aria-label={`현재 글자 크기 ${pct}%, 누르면 기본 크기로`} title="기본 크기로 되돌리기"
        className="hidden sm:flex h-8 px-1 min-w-[40px] items-center justify-center font-bold text-indigo-700 hover:bg-indigo-100 cursor-pointer tabular-nums leading-none"
        style={{ fontSize: 11 }}>
        {pct}%
      </button>
      <button type="button" id="btn-font-larger" onClick={() => change(1)} disabled={scale >= max}
        aria-label="글자 크게" title="글자 크게" className={`${btn} rounded-r-full`} style={{ fontSize: 16 }}>
        가<span aria-hidden="true" style={{ fontSize: 12 }}>+</span>
      </button>
    </div>
  );
}
