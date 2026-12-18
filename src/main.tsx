import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import FirebaseProvider from './components/FirebaseProvider.tsx';
import ErrorBoundary from './components/ErrorBoundary.tsx';
import SetupGate from './features/setup/SetupGate.tsx';
import './index.css';
import { applyFontScale, getFontScale } from './utils/fontScale';

// 저장된 글자 크기(노안 지원)를 첫 화면 그리기 전에 적용합니다.
try { applyFontScale(getFontScale()); } catch (_) { /* 기본 크기 유지 */ }

// Remove only our cache-busting parameter after the fresh document has loaded.
try {
  const url = new URL(window.location.href);
  if (url.searchParams.has('_sg_refresh')) {
    url.searchParams.delete('_sg_refresh');
    window.history.replaceState(window.history.state,'',url.pathname+url.search+url.hash);
  }
} catch (error) { console.warn('[HARD_REFRESH] URL cleanup skipped',error); }

// 안전보건캘린더 알림 클릭 딥링크(/calendar?item=&date=)를 보관합니다.
// 로그인 화면을 거치더라도 로그인 후 캘린더에서 해당 일정을 열 수 있도록 sessionStorage에 저장합니다.
try {
  const url = new URL(window.location.href);
  if (url.pathname.replace(/\/+$/, '').toLowerCase() === '/calendar' && url.searchParams.get('item')) {
    sessionStorage.setItem('sg_calendar_deeplink', JSON.stringify({ item: url.searchParams.get('item'), date: url.searchParams.get('date') || '', at: Date.now() }));
    window.history.replaceState(window.history.state, '', '/calendar');
  }
} catch (error) { console.warn('[SAFETY_CALENDAR] deeplink capture skipped', error); }

// 성능 측정을 위한 메인 진입점 마크
performance.mark('sg-main-start');

const rootEl = document.getElementById('root')!;
const root = createRoot(rootEl);

root.render(
  <StrictMode>
    <SetupGate>
      <FirebaseProvider>
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
      </FirebaseProvider>
    </SetupGate>
  </StrictMode>,
);

// 마운트 완료 및 부트 셸 제거 처리
requestAnimationFrame(() => {
  performance.mark('sg-react-mounted');
  performance.mark('sg-shell-visible');

  const shell = document.getElementById('app-boot-shell');
  if (shell) {
    shell.remove();
  }

  try {
    performance.measure('html-to-react', 'sg-html-visible', 'sg-react-mounted');
    const measures = performance.getEntriesByName('html-to-react');
    if (measures.length > 0) {
      console.log(`[PERFORMANCE] HTML to React Mount: ${measures[0].duration.toFixed(2)}ms`);
    }
  } catch (e) {
    console.warn('Performance measurement not supported or failed:', e);
  }
});

// PWA Service Worker 안전 등록 (백그라운드 지연 로드)
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { updateViaCache: 'none' })
      .then((registration) => {
        console.log('[PWA] Service Worker registered successfully with scope:', registration.scope);
      })
      .catch((err) => {
        console.warn('[PWA] Service Worker registration failed:', err);
      });
  });
}
