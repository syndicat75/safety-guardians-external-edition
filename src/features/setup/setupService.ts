/**
 * @file setupService.ts
 * @description Safety Guardians External Edition — 최초 설치(최고관리자·회사 정보) 및 회사 정보 설정 서비스.
 *
 * 보안 설계
 *  1) 설치 담당자는 Firebase 콘솔에서 `system_bootstrap/owner` 문서({ email: "최고관리자 Google 이메일" })를 직접 생성합니다.
 *     → Firebase 콘솔 접근 권한이 있는 사람만 최고관리자를 지정할 수 있습니다.
 *  2) 해당 Google 계정(이메일 인증 완료)으로 로그인한 경우에만, 설치 문서가 없을 때 1회에 한해
 *     users / user_accounts / system_settings(company, install) 를 하나의 배치로 생성할 수 있습니다. (firestore.rules 에서 검증)
 *  3) 설치 완료 후에는 system_settings/install 이 존재하므로 같은 절차를 다시 실행할 수 없습니다.
 */
import { doc, getDoc, getDocFromServer, writeBatch, setDoc } from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { db } from '../../utils/firebase';
import {
  normalizeCompanyBranding,
  setCompanyBranding,
  type CompanyBranding,
} from '../../config/companyBranding';

export const APP_EDITION_VERSION = '1.0.0';

export type InstallState =
  | { status: 'installed' }
  | { status: 'not_installed' }
  | { status: 'error'; code: string; message: string };

/** 설치 완료 여부 확인 (system_settings/install 공개 읽기) */
export async function fetchInstallState(): Promise<InstallState> {
  try {
    const snap = await getDocFromServer(doc(db, 'system_settings', 'install'));
    return snap.exists() ? { status: 'installed' } : { status: 'not_installed' };
  } catch (e: any) {
    const code = String(e?.code || 'unknown');
    let message = e?.message || String(e);
    if (code.includes('permission-denied')) {
      message = 'Firestore 보안 규칙이 배포되지 않았거나 이전 규칙이 적용되어 있습니다. README의 "Firestore 규칙 배포" 절차(firebase deploy --only firestore)를 먼저 실행하세요.';
    } else if (code.includes('unavailable') || code.includes('failed-precondition')) {
      message = 'Firestore 데이터베이스에 연결할 수 없습니다. Firebase 콘솔에서 Firestore 데이터베이스를 생성했는지, VITE_FIREBASE_PROJECT_ID / VITE_FIREBASE_DATABASE_ID 값이 올바른지 확인하세요.';
    }
    return { status: 'error', code, message };
  }
}

/** 회사 정보 불러오기 → 전역 브랜딩 저장소에 반영 */
export async function loadCompanySettings(): Promise<CompanyBranding | null> {
  try {
    const snap = await getDoc(doc(db, 'system_settings', 'company'));
    if (!snap.exists()) return null;
    const branding = normalizeCompanyBranding(snap.data());
    setCompanyBranding(branding);
    return branding;
  } catch (e) {
    console.warn('[COMPANY_SETTINGS_LOAD_FAILED]', e);
    return null;
  }
}

/** 관리자: 회사 정보 저장 (firestore.rules: system_settings/company update = isAdmin) */
export async function saveCompanySettings(input: Partial<CompanyBranding>, updatedBy: string): Promise<CompanyBranding> {
  const next = normalizeCompanyBranding({ ...input, updatedAt: new Date().toISOString(), updatedBy });
  if (!next.companyName) throw new Error('회사명을 입력해 주세요.');
  const payload: Record<string, unknown> = { ...next };
  Object.keys(payload).forEach(k => payload[k] === undefined && delete payload[k]);
  if (JSON.stringify(payload).length > 900_000) {
    throw new Error('로고 이미지 용량이 너무 큽니다. 300KB 이하의 PNG/JPG/SVG 파일을 사용해 주세요.');
  }
  await setDoc(doc(db, 'system_settings', 'company'), payload, { merge: true });
  setCompanyBranding(next);
  return next;
}

/** 현재 Google 계정이 Firebase 콘솔에 지정된 설치 소유자인지 확인 */
export async function checkBootstrapOwner(user: User): Promise<'owner' | 'not_owner' | 'missing'> {
  try {
    const snap = await getDocFromServer(doc(db, 'system_bootstrap', 'owner'));
    // 규칙상 본인 이메일과 일치할 때만 읽기 허용되므로 읽혔다면 소유자입니다.
    if (snap.exists() && String(snap.data()?.email || '').trim().toLowerCase() === String(user.email || '').toLowerCase()) {
      return 'owner';
    }
    return snap.exists() ? 'not_owner' : 'missing';
  } catch (e: any) {
    // 문서가 없거나(missing) 다른 이메일(not_owner)인 경우 모두 permission-denied 로 응답될 수 있습니다.
    if (String(e?.code || '').includes('permission-denied')) return 'not_owner';
    throw e;
  }
}

export interface InitialSetupInput {
  company: Partial<CompanyBranding>;
  adminName: string;
  adminLoginId: string;
  adminPosition?: string;
}

const LOGIN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,40}$/;

/** 최초 설치 실행: 최고관리자 계정 + 회사 정보 + 설치 완료 표시를 하나의 배치로 생성 */
export async function runInitialSetup(user: User, input: InitialSetupInput): Promise<void> {
  if (!user.email || !user.emailVerified) {
    throw new Error('이메일 인증이 완료된 Google 계정으로 로그인해야 합니다.');
  }
  const loginId = input.adminLoginId.trim();
  if (!LOGIN_ID_PATTERN.test(loginId)) {
    throw new Error('관리자 로그인 ID는 영문/숫자로 시작하는 3~41자(영문, 숫자, . _ -)여야 합니다.');
  }
  const adminName = input.adminName.trim();
  if (!adminName) throw new Error('최고관리자 이름을 입력해 주세요.');
  const company = normalizeCompanyBranding(input.company);
  if (!company.companyName) throw new Error('회사명을 입력해 주세요.');

  const now = new Date().toISOString();
  const email = user.email;

  const batch = writeBatch(db);

  batch.set(doc(db, 'user_accounts', loginId), {
    id: loginId,
    loginId,
    accountId: loginId,
    name: adminName,
    displayName: adminName,
    position: input.adminPosition?.trim() || '최고관리자',
    role: 'admin',
    scope: 'all',
    isAdmin: true,
    isActive: true,
    approved: true,
    isApproved: true,
    canSave: true,
    canCloudSync: true,
    permissions: ['all'],
    safetyDutyRole: 'generalUser',
    email,
    googleEmail: email,
    authEmail: email,
    authUid: user.uid,
    linkedUid: user.uid,
    authProvider: 'google',
    connectionStatus: 'linked',
    googleLinkStatus: 'linked',
    linkedAt: now,
    createdAt: now,
    createdBy: 'initial_setup',
    updatedAt: now,
  });

  batch.set(doc(db, 'users', user.uid), {
    uid: user.uid,
    authUid: user.uid,
    id: loginId,
    loginId,
    accountId: loginId,
    name: adminName,
    displayName: adminName,
    email,
    authEmail: email,
    googleEmail: email,
    authProvider: 'google',
    role: 'admin',
    scope: 'all',
    isAdmin: true,
    isActive: true,
    approved: true,
    isApproved: true,
    canSave: true,
    canCloudSync: true,
    permissions: ['all'],
    siteId: null,
    siteName: null,
    workplaceId: null,
    plantId: null,
    allowedSiteIds: [],
    updatedAt: now,
    lastLoginAt: now,
  });

  const companyPayload: Record<string, unknown> = { ...company, updatedAt: now, updatedBy: loginId };
  Object.keys(companyPayload).forEach(k => companyPayload[k] === undefined && delete companyPayload[k]);
  batch.set(doc(db, 'system_settings', 'company'), companyPayload);

  batch.set(doc(db, 'system_settings', 'install'), {
    ownerUid: user.uid,
    installedAt: now,
    version: APP_EDITION_VERSION,
  });

  try {
    await batch.commit();
  } catch (e: any) {
    if (String(e?.code || '').includes('permission-denied')) {
      throw new Error('설치 권한이 거부되었습니다. ① Firebase 콘솔의 system_bootstrap/owner 문서 email 값이 현재 Google 계정과 같은지, ② 최신 firestore.rules 가 배포되었는지, ③ 이미 설치가 완료되지 않았는지 확인하세요.');
    }
    throw e;
  }
  setCompanyBranding(company);
}
