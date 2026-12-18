// Server only.
/**
 * @file recipients.ts
 * @description 알림 대상자 권한 재검증 (발송 시점 기준).
 *  - 기기 문서의 uid → users/{uid} 프로필 → user_accounts/{accountId} 에서
 *    활성 여부·Google UID 연결(authUid/linkedUid)·역할·사업장을 다시 확인합니다.
 *  - 사업장 범위: 계정의 소속 사업장 + workplace_memberships/{uid} 의 겸직 사업장
 *  - 계정 연결이 해제되었거나 기기 등록 계정과 현재 계정이 다르면 발송하지 않습니다.
 */
import { batchGet, runQuery, FsDoc } from './gcp.js';

// External Edition: 하드코딩된 관리자 이메일 없음. 관리자 여부는 user_accounts 역할 + Google UID 연결로만 판단합니다.
export const SUPER_ADMIN_EMAILS: string[] = [];
const ADMIN_ROLES = ['admin', 'super_admin', '관리자'];

/** 사업장 명칭은 Firestore workplaces 컬렉션에서 읽습니다 (External Edition: 기본 목록 없음) */
const MASTER_NAMES: Record<string, string> = {};

export interface WorkplaceDirectory {
  nameOf: (siteId: string, fallback?: string) => string;
  normalize: (value: unknown) => string;
  ids: string[];
}

export async function loadWorkplaceDirectory(): Promise<WorkplaceDirectory> {
  const names: Record<string, string> = { ...MASTER_NAMES };
  const deleted = new Set<string>();
  try {
    const docs = await runQuery('workplaces', [], ['name', 'isDeleted'], { maxDocs: 500 });
    for (const d of docs) {
      if (d.data.name) names[d.id] = String(d.data.name);
      if (d.data.isDeleted === true) deleted.add(d.id);
    }
  } catch (e) { console.warn('[SAFETY_CALENDAR_WORKPLACES_FALLBACK]', e); }
  const byName = new Map(Object.entries(names).map(([id, n]) => [n, id]));
  const normalize = (value: unknown): string => {
    const raw = String(value ?? '').trim();
    if (!raw) return '';
    if (names[raw]) return raw;
    const num = raw.match(/^W?0*(\d+)$/i);
    if (num) { const id = 'W' + num[1].padStart(2, '0'); if (names[id]) return id; }
    return byName.get(raw) || '';
  };
  return {
    nameOf: (id, fallback) => names[id] || fallback || id,
    normalize,
    ids: Object.keys(names).filter(id => !deleted.has(id)),
  };
}

export interface DeviceRecord {
  docId: string;
  uid: string;
  deviceId: string;
  token: string;
  accountId: string;
  label: string;
}

export interface Recipient {
  uid: string;
  accountId: string;
  name: string;
  isAdmin: boolean;
  sites: Set<string>;
  dutyRole: string;
  prefs: any;
  devices: DeviceRecord[];
}

export interface RecipientLoad {
  recipients: Map<string, Recipient>;
  /** 계정 변경·연결 해제로 발송 대상에서 제외된 기기 */
  rejectedDevices: { device: DeviceRecord; reason: string }[];
}

function linked(account: any, uid: string): boolean {
  if (!account || account.isActive !== true) return false;
  return account.authUid === uid || (!account.authUid && account.linkedUid === uid);
}

export async function loadRecipients(dir: WorkplaceDirectory): Promise<RecipientLoad> {
  const deviceDocs: FsDoc[] = await runQuery('user_push_devices', [['enabled', 'EQUAL', true]], ['uid', 'deviceId', 'token', 'accountId', 'label']);
  const devices: DeviceRecord[] = deviceDocs
    .filter(d => typeof d.data.token === 'string' && d.data.token && typeof d.data.uid === 'string')
    .map(d => ({ docId: d.id, uid: d.data.uid, deviceId: d.data.deviceId, token: d.data.token, accountId: String(d.data.accountId || ''), label: String(d.data.label || '') }));
  const uids = [...new Set(devices.map(d => d.uid))];
  const recipients = new Map<string, Recipient>();
  const rejected: RecipientLoad['rejectedDevices'] = [];
  if (!uids.length) return { recipients, rejectedDevices: rejected };

  const first = await batchGet(uids.flatMap(uid => [`users/${uid}`, `workplace_memberships/${uid}`, `user_notification_preferences/${uid}`]));
  const accountIdOf = (uid: string) => {
    const p = first.get(`users/${uid}`)?.data;
    return String(p?.accountId || p?.id || '');
  };
  const accounts = await batchGet(uids.map(accountIdOf).filter(Boolean).map(id => `user_accounts/${id}`));

  for (const uid of uids) {
    const accountId = accountIdOf(uid);
    const account = accountId ? accounts.get(`user_accounts/${accountId}`)?.data : null;
    const mine = devices.filter(d => d.uid === uid);
    if (!account || !linked(account, uid)) {
      mine.forEach(device => rejected.push({ device, reason: 'account_not_linked' }));
      continue;
    }
    const usable = mine.filter(d => {
      if (d.accountId && d.accountId !== accountId) { rejected.push({ device: d, reason: 'account_mismatch' }); return false; }
      return true;
    });
    if (!usable.length) continue;
    const email = String(account.googleEmail || account.authEmail || account.email || '').toLowerCase();
    const isAdmin = ADMIN_ROLES.includes(String(account.role || '')) || SUPER_ADMIN_EMAILS.includes(email);
    const sites = new Set<string>();
    if (!isAdmin) {
      const primary = dir.normalize(account.siteId) || dir.normalize(account.siteName) || dir.normalize(account.workplaceId);
      if (primary) sites.add(primary);
      const grant = first.get(`workplace_memberships/${uid}`)?.data;
      if (grant && grant.authUid === uid && grant.accountId === accountId && grant.sites && typeof grant.sites === 'object') {
        for (const key of Object.keys(grant.sites)) { const id = dir.normalize(key); if (id) sites.add(id); }
      }
    }
    recipients.set(uid, {
      uid, accountId,
      name: String(account.displayName || account.name || accountId),
      isAdmin, sites,
      dutyRole: String(account.safetyDutyRole || 'generalUser'),
      prefs: first.get(`user_notification_preferences/${uid}`)?.data || {},
      devices: usable,
    });
  }
  return { recipients, rejectedDevices: rejected };
}

/** API 호출자 검증 (Firebase ID 토큰 → 연결된 계정) */
export async function resolveCaller(identity: { uid: string; email?: string; email_verified?: boolean; firebase?: any }): Promise<{ uid: string; accountId: string; isAdmin: boolean; account: any } | null> {
  const uid = identity.uid;
  const profile = (await batchGet([`users/${uid}`])).get(`users/${uid}`)?.data;
  const accountId = String(profile?.accountId || profile?.id || '');
  const account = accountId ? (await batchGet([`user_accounts/${accountId}`])).get(`user_accounts/${accountId}`)?.data : null;
  const googleOk = identity.firebase?.sign_in_provider === 'google.com' && identity.email_verified === true;
  const superAdmin = googleOk && SUPER_ADMIN_EMAILS.includes(String(identity.email || '').toLowerCase());
  if (!account || !linked(account, uid)) {
    return superAdmin ? { uid, accountId, isAdmin: true, account: account || {} } : null;
  }
  const emails = [account.googleEmail, account.authEmail, account.email].map((e: any) => String(e || '').toLowerCase());
  const isAdmin = superAdmin || (googleOk && ADMIN_ROLES.includes(String(account.role || '')) && emails.includes(String(identity.email || '').toLowerCase()));
  return { uid, accountId, isAdmin, account };
}
