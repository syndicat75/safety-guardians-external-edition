/**
 * @file fontScale.ts
 * @description 글자 크기 조절(노안 지원) 설정.
 *  - 이 기기(브라우저)에만 저장됩니다 (localStorage). 서버·다른 사용자에게 영향 없음.
 *  - <html> 에 --font-scale 변수와 data-font-scale 속성을 지정하고,
 *    index.css 의 @theme / styles/font-scale.css 가 글자 크기에만 배율을 적용합니다.
 */
export const FONT_SCALE_LEVELS = [1, 1.1, 1.2, 1.35, 1.5] as const;
const STORAGE_KEY = 'safety_guardians_font_scale';
const EVENT = 'sg-font-scale-change';

export function getFontScale(): number {
  try {
    const v = Number(localStorage.getItem(STORAGE_KEY));
    if ((FONT_SCALE_LEVELS as readonly number[]).includes(v)) return v;
  } catch (_) { /* 저장소 접근 불가 시 기본값 */ }
  return 1;
}

export function applyFontScale(scale: number): void {
  const root = document.documentElement;
  if (scale === 1) {
    root.style.removeProperty('--font-scale');
    root.removeAttribute('data-font-scale');
  } else {
    root.style.setProperty('--font-scale', String(scale));
    root.setAttribute('data-font-scale', String(Math.round(scale * 100)));
  }
}

export function setFontScale(scale: number): void {
  const safe = (FONT_SCALE_LEVELS as readonly number[]).includes(scale) ? scale : 1;
  try {
    if (safe === 1) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, String(safe));
  } catch (_) { /* 저장 실패해도 현재 화면에는 적용 */ }
  applyFontScale(safe);
  window.dispatchEvent(new CustomEvent(EVENT, { detail: safe }));
}

export function stepFontScale(current: number, dir: 1 | -1): number {
  const levels = FONT_SCALE_LEVELS as readonly number[];
  const idx = Math.max(0, levels.indexOf(current));
  return levels[Math.min(levels.length - 1, Math.max(0, idx + dir))];
}

export function subscribeFontScale(cb: (scale: number) => void): () => void {
  const onLocal = (e: Event) => cb((e as CustomEvent<number>).detail);
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) { const s = getFontScale(); applyFontScale(s); cb(s); }
  };
  window.addEventListener(EVENT, onLocal);
  window.addEventListener('storage', onStorage);
  return () => { window.removeEventListener(EVENT, onLocal); window.removeEventListener('storage', onStorage); };
}
