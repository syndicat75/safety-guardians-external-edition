/**
 * @file pushNotifications.ts
 * @description PC·모바일 푸시 알림 기기 등록 (Firebase Cloud Messaging Web Push + 기존 PWA 서비스워커 /sw.js).
 *
 *  - 알림 권한은 사용자가 「푸시 알림 활성화」 버튼을 눌렀을 때만 요청합니다. (설치만으로 권한이 생기지 않음)
 *  - 기기는 사용자별로 여러 대 등록됩니다: user_push_devices/{uid}_{deviceId}
 *  - 로그아웃 시 기기 등록을 삭제하고 FCM 토큰을 폐기합니다.
 *  - 같은 브라우저에서 다른 사용자가 로그인하면 이전 사용자의 토큰을 폐기하여 알림이 섞이지 않도록 합니다.
 *  - 필요한 빌드 환경변수: VITE_FIREBASE_VAPID_KEY (Firebase 콘솔 > 클라우드 메시징 > 웹 푸시 인증서의 공개 키)
 */

import { getMessaging, getToken, deleteToken, isSupported } from 'firebase/messaging';
import { getApp } from 'firebase/app';
import { doc, getDoc, setDoc, deleteDoc, updateDoc } from 'firebase/firestore';
import { db, auth } from '../../utils/firebase';
import { CALENDAR_COLLECTIONS as C } from './core/types';

const DEVICE_ID_KEY = 'sg_push_device_id';
const OWNER_KEY = 'sg_push_owner_uid';
const VAPID_KEY = (import.meta as any).env?.VITE_FIREBASE_VAPID_KEY as string | undefined;

export interface PushEnvironment {
  supported: boolean;
  /** 지원되지 않을 때 사용자에게 보여줄 사유 */
  reason: string;
  platform: string;
  browser: string;
  standalone: boolean;
  permission: NotificationPermission | 'unsupported';
  vapidConfigured: boolean;
}

function detectPlatform(): { os: string; browser: string; iosVersion: number | null } {
  const ua = navigator.userAgent;
  const iOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const iosMatch = ua.match(/OS (\d+)_(\d+)/);
  const os = iOS ? 'iOS/iPadOS' : /Android/i.test(ua) ? 'Android' : /Windows/i.test(ua) ? 'Windows' : /Mac OS X/i.test(ua) ? 'macOS' : /Linux/i.test(ua) ? 'Linux' : '기타';
  const browser = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/i.test(ua) ? 'Samsung Internet' : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '기타';
  return { os, browser, iosVersion: iOS && iosMatch ? Number(iosMatch[1]) + Number(iosMatch[2]) / 10 : null };
}

export function isStandaloneDisplay(): boolean {
  return window.matchMedia?.('(display-mode: standalone)').matches || (navigator as any).standalone === true;
}

/** 운영체제·브라우저·Firebase 메시징 지원 여부 실제 확인 */
export async function detectPushEnvironment(): Promise<PushEnvironment> {
  const { os, browser, iosVersion } = detectPlatform();
  const standalone = isStandaloneDisplay();
  const base = { platform: os, browser, standalone, vapidConfigured: !!VAPID_KEY,
    permission: (typeof Notification !== 'undefined' ? Notification.permission : 'unsupported') as PushEnvironment['permission'] };
  if (!window.isSecureContext) return { ...base, supported: false, reason: 'HTTPS 보안 연결에서만 푸시 알림을 사용할 수 있습니다.' };
  if (os === 'iOS/iPadOS') {
    if (iosVersion !== null && iosVersion < 16.4) return { ...base, supported: false, reason: `iOS·iPadOS ${iosVersion} 은 웹 푸시를 지원하지 않습니다. 16.4 이상으로 업데이트해 주세요.` };
    if (!standalone) return { ...base, supported: false, reason: 'iPhone·iPad 는 Safari 공유 버튼 → 「홈 화면에 추가」로 설치한 앱에서만 푸시 알림을 받을 수 있습니다. 홈 화면 아이콘으로 실행한 뒤 다시 시도해 주세요.' };
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || typeof Notification === 'undefined') {
    return { ...base, supported: false, reason: `${os} ${browser} 브라우저는 웹 푸시(Service Worker·Push API)를 지원하지 않습니다. Chrome 또는 Edge 를 사용해 주세요.` };
  }
  let fcm = false;
  try { fcm = await isSupported(); } catch { fcm = false; }
  if (!fcm) return { ...base, supported: false, reason: `${os} ${browser} 환경에서는 Firebase 클라우드 메시징을 사용할 수 없습니다. (브라우저 미지원 또는 개인정보 보호 모드)` };
  if (!VAPID_KEY) return { ...base, supported: false, reason: '서버 설정이 완료되지 않았습니다. 관리자에게 「웹 푸시 인증서(VAPID) 키 등록」을 요청해 주세요.' };
  if (Notification.permission === 'denied') return { ...base, supported: false, reason: '브라우저(또는 OS)에서 이 사이트의 알림이 차단되어 있습니다. 주소창 자물쇠 아이콘 → 사이트 설정 → 알림 → 허용 으로 변경한 후 다시 시도해 주세요.' };
  return { ...base, supported: true, reason: '' };
}

function deviceId(): string {
  let id = '';
  try { id = localStorage.getItem(DEVICE_ID_KEY) || ''; } catch { /* storage blocked */ }
  if (!/^[a-z0-9]{12,40}$/.test(id)) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(12))).map(b => b.toString(16).padStart(2, '0')).join('');
    try { localStorage.setItem(DEVICE_ID_KEY, id); } catch { /* ignore */ }
  }
  return id;
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration('/');
  const reg = existing || await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
  await navigator.serviceWorker.ready;
  return reg;
}

async function fcmToken(): Promise<string> {
  const messaging = getMessaging(getApp());
  return getToken(messaging, { vapidKey: VAPID_KEY, serviceWorkerRegistration: await registration() });
}

export interface DeviceDoc {
  uid: string;
  accountId: string;
  deviceId: string;
  token: string;
  platform: string;
  browser: string;
  standalone: boolean;
  label: string;
  permission: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  lastActiveAt: string;
  invalidReason?: string;
}

export function deviceDocId(uid: string): string {
  return `${uid}_${deviceId()}`;
}

/** 「푸시 알림 활성화」 버튼 — 반드시 사용자 클릭 이벤트 안에서 호출 */
export async function enablePush(accountId: string): Promise<DeviceDoc> {
  const user = auth.currentUser;
  if (!user) throw new Error('로그인 인증이 확인되지 않았습니다. 다시 로그인해 주세요.');
  const env = await detectPushEnvironment();
  if (!env.supported) throw new Error(env.reason);
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error(permission === 'denied'
    ? '알림 권한이 거부되었습니다. 브라우저 사이트 설정에서 알림을 허용해 주세요.'
    : '알림 권한 요청이 완료되지 않았습니다. 다시 시도해 주세요.');
  await releaseForeignOwner(user.uid);
  const token = await fcmToken();
  if (!token) throw new Error('푸시 등록 토큰을 발급받지 못했습니다. 잠시 후 다시 시도해 주세요.');
  const id = deviceDocId(user.uid);
  const ref = doc(db, C.devices, id);
  const prev = await getDoc(ref).catch(() => null);
  const now = new Date().toISOString();
  const data: DeviceDoc = {
    uid: user.uid,
    accountId,
    deviceId: deviceId(),
    token,
    platform: env.platform,
    browser: env.browser,
    standalone: env.standalone,
    label: `${env.platform} · ${env.browser}${env.standalone ? ' (설치된 앱)' : ''}`,
    permission,
    enabled: true,
    createdAt: (prev?.exists() && (prev.data() as any).createdAt) || now,
    updatedAt: now,
    lastActiveAt: now,
  };
  await setDoc(ref, data);
  try { localStorage.setItem(OWNER_KEY, user.uid); } catch { /* ignore */ }
  return data;
}

/** 이 기기 알림 해제 */
export async function disablePush(): Promise<void> {
  const user = auth.currentUser;
  try { await deleteToken(getMessaging(getApp())); } catch (e) { console.warn('[PUSH_DELETE_TOKEN_FAILED]', e); }
  if (user) await deleteDoc(doc(db, C.devices, deviceDocId(user.uid))).catch(e => console.warn('[PUSH_DEVICE_DELETE_FAILED]', e));
  try { localStorage.removeItem(OWNER_KEY); } catch { /* ignore */ }
}

/** 로그아웃 직전 호출: 이 기기의 알림 연결 해제 */
export async function unregisterPushOnLogout(): Promise<void> {
  let owner = '';
  try { owner = localStorage.getItem(OWNER_KEY) || ''; } catch { /* ignore */ }
  if (!owner) return;
  await disablePush();
}

/** 다른 사용자의 토큰이 이 브라우저에 남아 있으면 폐기 (계정 변경 시 알림 혼선 방지) */
async function releaseForeignOwner(uid: string): Promise<void> {
  let owner = '';
  try { owner = localStorage.getItem(OWNER_KEY) || ''; } catch { /* ignore */ }
  if (owner && owner !== uid) {
    try { await deleteToken(getMessaging(getApp())); } catch (e) { console.warn('[PUSH_FOREIGN_TOKEN_DELETE_FAILED]', e); }
    try { localStorage.removeItem(OWNER_KEY); } catch { /* ignore */ }
  }
}

/** 이 기기의 현재 등록 상태 */
export async function currentDevice(): Promise<DeviceDoc | null> {
  const user = auth.currentUser;
  if (!user) return null;
  const snap = await getDoc(doc(db, C.devices, deviceDocId(user.uid))).catch(() => null);
  return snap?.exists() ? (snap.data() as DeviceDoc) : null;
}

/**
 * 로그인 후 호출: 계정이 바뀌었으면 이전 토큰을 폐기하고,
 * 이 사용자가 이 기기에서 알림을 켜 둔 상태라면 토큰을 갱신(만료·교체 대응)하고 마지막 활성일을 기록합니다.
 */
export async function refreshPushRegistration(accountId: string): Promise<void> {
  const user = auth.currentUser;
  if (!user || typeof Notification === 'undefined') return;
  await releaseForeignOwner(user.uid);
  const ref = doc(db, C.devices, deviceDocId(user.uid));
  const snap = await getDoc(ref).catch(() => null);
  if (!snap?.exists()) return;
  const current = snap.data() as DeviceDoc;
  const now = new Date().toISOString();
  if (Notification.permission !== 'granted') {
    if (current.enabled) await updateDoc(ref, { enabled: false, permission: Notification.permission, updatedAt: now });
    return;
  }
  // 서버가 무효(만료) 처리한 토큰은 새 토큰으로 재등록하고, 계정 연결 문제로 차단된 기기는 그대로 둡니다.
  const blocked = !current.invalidReason || ['account_mismatch', 'account_not_linked'].includes(current.invalidReason);
  if (!current.enabled && blocked) return;
  const env = await detectPushEnvironment();
  if (!env.supported) return;
  const token = await fcmToken().catch(() => '');
  if (!token) return;
  await setDoc(ref, { ...current, uid: user.uid, accountId, token, enabled: true, permission: 'granted', updatedAt: now, lastActiveAt: now, invalidReason: '' });
  try { localStorage.setItem(OWNER_KEY, user.uid); } catch { /* ignore */ }
}

/** 서버 경유 테스트 푸시 */
export async function sendTestPush(): Promise<{ ok: boolean; devices: number; message: string }> {
  const user = auth.currentUser;
  if (!user) throw new Error('로그인 인증이 확인되지 않았습니다.');
  const token = await user.getIdToken();
  const res = await fetch('/api/safety-calendar?action=push-test', { method: 'POST', headers: { Authorization: 'Bearer ' + token } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok && body?.code === 'SERVICE_ACCOUNT_MISSING') return { ok: false, devices: 0, message: body.message };
  if (!res.ok) return { ok: false, devices: 0, message: body?.message || `서버 오류 (HTTP ${res.status})` };
  return {
    ok: !!body.ok, devices: body.devices || 0,
    message: body.devices ? `${body.ok}/${body.devices}개 기기로 발송 요청이 접수되었습니다.${body.errors?.length ? ' 실패: ' + body.errors.join(', ') : ''}` : '이 계정에 등록된 알림 기기가 없습니다.',
  };
}
