/**
 * @file App.tsx
 * @description 안전보건 수호자(Safety Guardians) 안전보건 점검 자동화 시스템의 메인 엔트리 포인트입니다.
 *              전체 상태 저장관리(localStorage Seeding), 라우팅 연동, 결재 리포트 모달과 네비게이션 헤더를 제공합니다.
 */

import CompanySettingsPanel from './features/setup/CompanySettingsPanel';
import React, { useState, useEffect, useMemo, useCallback, Suspense, lazy } from 'react';
import { InspectionRecord, CurrentUser } from './types';
import { APP_CONFIG } from './config';
import {
  AppScreen,
  SCREEN_TO_PATH,
  PATH_TO_SCREEN,
  ADMIN_ONLY_SCREENS,
  isAdminOnlyScreen,
  normalizePath,
  getScreenFromPath,
  getRoutePath,
  getDefaultScreenForUser,
  getValidScreenForUser,
  savePendingRoute,
  getPendingRoute,
  clearPendingRoute
} from './config/appRoutes';
import { seedInitialMockDataIfEmpty } from './data/mockInspections';
import { logFunctionCall, logEvent } from './utils/logger';

// 세부 하방 뷰어 비주얼 레이어 임포트
import BosnianMap from './components/KoreanMap'; // Note: mapping component names
import KoreanMap from './components/KoreanMap';
import InspectionList from './components/InspectionList';
import ChecklistInput from './components/ChecklistInput';
import ChecklistManager from './components/ChecklistManager';
import Dashboard from './components/Dashboard';
import ReportModal from './components/ReportModal';
import WorkplaceStatusManagement from './components/WorkplaceStatusManagement';
import ActionPlanReport from './components/ActionPlanReport';
import LoginScreen from './components/LoginScreen';
import UserManagement from './components/UserManagement';
import ImprovementActionManager from './components/ImprovementActionManager';
import FirebaseDataManagement from './components/FirebaseDataManagement';

// 고도화 4대 추가/보완 업무 모듈 임포트
import InspectionScheduler from './components/InspectionScheduler';
import RecurringIssuesAnalysis from './components/RecurringIssuesAnalysis';
import ChecklistVersionManager from './components/ChecklistVersionManager';
import Sidebar from './components/Sidebar';
import ExecutiveDashboard from './components/ExecutiveDashboard';
import SelfInspectionManagement from './components/selfInspection/SelfInspectionManagement';
import SafetyDailyLogManagement from './components/SafetyDailyLogManagement';
import { MonthlyChecklistMainView } from './components/monthlyChecklists/MonthlyChecklistMainView';
import MonthlyFollowupPanel from './components/monthlyChecklists/MonthlyFollowupPanel';
import { parseMonthlySourceRef } from './utils/monthlyChecklists/monthlyFollowup';
import { normalizeSafetyDutyRole as normalizeMonthlyAlertRole } from './constants/safetyDutyRoles';
import NoticeManagement from './components/NoticeManagement';
import RecentNoticeBanner from './components/notices/RecentNoticeBanner';
import { fetchNotices } from './utils/noticeService';
import { IntegrityDashboard } from './features/integrity/components/IntegrityDashboard';
import { StorageManagerView } from './components/StorageManagerView';
import { runAutoStorageCleanupIfNeeded } from './utils/storageManagerService';
import { storeActiveSession, cacheRemoteAccounts, isSessionStorageError } from './utils/sessionPersistence';
import { verifiedMembershipOptions, applyMembershipSession, setMembershipSwitch, consumeMembershipSwitch, clearMembershipSwitch, MEMBERSHIP_ROLES, type MembershipOption } from './utils/workplaceMemberships';
import ExecutiveImprovementReport from './components/reports/ExecutiveImprovementReport';
import ExecutiveQuarterlyReport from './components/reports/ExecutiveQuarterlyReport';
import { usePwaInstall } from './hooks/usePwaInstall';
import AppInstallPrompt from './components/AppInstallPrompt';

// 로그인 및 권한 관리 통제 유틸 임포트
import { seedInitialUsersIfEmpty, getCurrentSession, performLogout, isUserAdmin, canSave, canSubmit, canEditInspection, canSaveSignature, getAllUsers } from './utils/authHelper';
import { findUserAccountInPostgres, fetchAllUserAccountsFromPostgres, linkGoogleUserInPostgres } from './utils/postgresClient';
import { WORKPLACES } from './data/workplaces';
import { getCanonicalWorkplaceId, getValidImprovementActions, isActionCompleted } from './utils/correctiveActionUtils';

// Firebase 및 동기화 인프라 임포트
import { useFirebase, sanitizeInspectionForFirestore } from './components/FirebaseProvider';
import { db, handleFirestoreError, OperationType, syncUserProfile, runWithTimeout, isQuotaExceededError, runFirestoreWithRetry, ensureFirebaseAuth, auth, reauthenticateLinkedCurrentAccount } from './utils/firebase';
import { collection, doc, setDoc, deleteDoc, query, where, getDoc, getDocs, updateDoc } from 'firebase/firestore';
import { signOut } from 'firebase/auth';
import { syncUserAccountsFromRemote, syncWorkplaceStatusesFromRemote, syncWorkplacesFromRemote } from './utils/firebaseSync';
import { generateActionsFromInspection, syncImprovementActionsFromInspection, resolveImprovementActionScope, syncActionsFromRemote, getLastActionsSyncError } from './utils/improvementSync';
import { fetchMonthlyPendingApprovals, canManageMonthlyApproval, monthlyChecklistSite, isMonthlyHeadOffice, isMonthlyNamedAdmin } from './services/monthlyChecklistService';
import { syncScheduleStatusFromInspection } from './utils/scheduleSync';
import { saveFullRecordToIndexedDB, sanitizeInspectionListForLocalStorage, loadFullRecordFromIndexedDB } from './utils/inspectionDraftStorage';
import { hydrateInspectionForReport } from './utils/photoUtils';
import { validateInspectionForPrint, isLightweightRecord } from './utils/inspectionScoring';
import { bootstrapCloudDataAfterLogin, saveInspectionAutoSync } from './utils/autoSyncService';
import { removeUndefinedDeep, normalizeUserAccountForRuntime } from './utils/firestoreSanitizer';
import { isQuotaCurrentlyExceeded, setQuotaExceeded, clearQuotaExceeded, getQuotaState } from './utils/quotaManager';
import { getInspectionSummaries, invalidateInspectionSummariesCache, resyncStaleInspectionSummaryFromSource } from './services/inspectionRepository';
import { syncInspectionSummaryToFirestore } from './utils/inspectionSummaryHelper';

// 유인 아이콘 모음
import { unregisterPushOnLogout, refreshPushRegistration } from './features/safetyCalendar/pushNotifications';
import type { CalendarItem as SafetyCalendarItem } from './features/safetyCalendar/core/types';
import FontSizeControl from './components/FontSizeControl';
const SafetyCalendarScreen = lazy(() => import('./features/safetyCalendar/ui/SafetyCalendarScreen'));
const SafetyCalendarBell = lazy(() => import('./features/safetyCalendar/ui/NotificationCenter'));
import { ShieldAlert, ListFilter, MapPin, Notebook, Layers, BarChart3, Clock, AlertTriangle, Copy, Check, ExternalLink, Lock, X, Building, FileSpreadsheet, CheckCircle, AlertCircle, ChevronLeft, ChevronRight, Menu, CheckSquare, Database, Cloud, LogOut, Calendar, FileText, TrendingUp, Sparkles, RefreshCw, Megaphone, Bell, Stethoscope, Download, HardDrive, CalendarDays, Building2 } from 'lucide-react';

/**
 * @file App.tsx - Helper Function
 * @description 현재 사용자가 특정 사업장의 점검 기록을 추가 또는 편집(동기화)할 권한이 있는지 판단하는 보안 가드 함수입니다.
 * @function canUserSyncInspection
 * @param {CurrentUser} user - 현재 로그인한 사용자 세션
 * @param {InspectionRecord} record - 저장 또는 업데이트할 점검 기록
 * @returns {boolean} 권한 유무
 */
export function canUserSyncInspection(user: CurrentUser, record: InspectionRecord): boolean {
  logFunctionCall('canUserSyncInspection', { userId: user.id, role: user.role, recordSite: record.siteName || record.workplaceName });
  
  // 최고 관리자는 언제나 모든 사업장의 기록을 동기화 및 편집 가능
  if (isUserAdmin(user)) {
    return true;
  }
  
  // viewer는 기본적으로 어떠한 수정이나 저장도 불가
  if (user.role === 'viewer') {
    return false;
  }

  // site 및 inspector 역할은 점검 기록의 사업장명(또는 ID)이 본인의 siteName과 정확히 매칭되어야 함
  const userSite = user.siteName || '';
  const recordSite = record.siteName || record.workplaceName || '';
  
  if (!userSite || !recordSite) {
    return false;
  }
  
  // 앞뒤 공백 제거 후 완전 일치 여부 대조
  const matched = userSite.trim() === recordSite.trim();
  
  logEvent('AUTH_GUARD', `canUserSyncInspection match result for user site [${userSite}] and record site [${recordSite}]: ${matched}`);
  return matched;
}

/**
 * @function normalizeEmail
 * @description 이메일 주소의 공백을 제거하고 소문자로 정규화합니다.
 * @param {string} email - 대상 이메일 주소
 * @returns {string} 정규화된 이메일 주소
 */
export function normalizeEmail(email?: string): string {
  logFunctionCall('App.normalizeEmail', { email });
  return (email || '').trim().toLowerCase();
}

/**
 * @function loadUserAccountsFromFirestoreOrLocal
 * @description PostgreSQL osh.user_accounts 또는 Firestore 원격 데이터베이스에서 'user_accounts' 목록을 가져오고, 실패 시 로컬 캐시를 반환합니다.
 * @returns {Promise<any[]>} 사용자 계정 배열 목록
 */
export async function loadUserAccountsFromFirestoreOrLocal(): Promise<any[]> {
  logFunctionCall('App.loadUserAccountsFromFirestoreOrLocal');

  // 1. PostgreSQL 원격 서버에서 user_accounts 조회 우선 시도
  try {
    const pgAccounts = await fetchAllUserAccountsFromPostgres();
    if (pgAccounts && pgAccounts.length > 0) {
      cacheRemoteAccounts(pgAccounts);
      logEvent('USER_ACCOUNTS_LOAD', `Successfully loaded ${pgAccounts.length} accounts from PostgreSQL.`);
      return pgAccounts;
    }
  } catch (pgError) {
    console.warn('[LOAD_USER_ACCOUNTS_PG_FAILED_TRYING_FIRESTORE]', pgError);
  }

  try {
    const snap = await runWithTimeout(getDocs(collection(db, 'user_accounts')), 2500);
    const accounts = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    cacheRemoteAccounts(accounts);
    logEvent('USER_ACCOUNTS_LOAD', `Successfully loaded ${accounts.length} accounts from Firestore.`);
    return accounts;
  } catch (error) {
    console.warn('[LOAD_USER_ACCOUNTS_REMOTE_FAILED_USE_LOCAL_CACHE]', error);
    logEvent('USER_ACCOUNTS_LOAD_FALLBACK', 'Firestore load failed, retrieving accounts from localStorage cache.');

    let cached: string | null = null;
    try { cached = localStorage.getItem('safety_guardians_user_accounts_cache'); } catch { /* unavailable */ }
    if (cached) {
      try {
        return JSON.parse(cached);
      } catch (parseErr) {
        console.error('Failed to parse cached user accounts:', parseErr);
      }
    }
    
    // 만약 로컬스토리지에도 캐시가 전혀 없으면 authHelper의 로컬 사용자 데이터 반환
    try {
      return getAllUsers();
    } catch (_) {
      return [];
    }
  }
}

/**
 * @function createGoogleAppSession
 * @description 매치된 사용자관리 계정과 Firebase 인증 사용자 정보를 결합하여 어플리케이션 전역 세션 객체를 생성합니다.
 * @param {any} account - 사용자관리 계정 정보
 * @param {any} firebaseUser - Firebase Auth 사용자 정보
 * @returns {CurrentUser} 매칭 및 정규화 완료된 세션 객체
 */
export function createGoogleAppSession(account: any, firebaseUser: any): CurrentUser {
  logFunctionCall('App.createGoogleAppSession', { accountId: account?.id, firebaseEmail: firebaseUser?.email });
  
  const isSiteAccount = 
    Boolean(account.siteName) || 
    Boolean(account.siteId) || 
    Boolean(account.workplaceId) ||
    account.role === 'site' ||
    account.role === 'site_user' ||
    account.role === 'inspector';

  const isAdmin = !isSiteAccount && (
    account.id === "admin" ||
    account.loginId === "admin" ||
    account.role === "admin" ||
    account.role === "super_admin" ||
    account.role === "관리자"
  );

  const userCanonicalWpId = !isAdmin ? getCanonicalWorkplaceId(account) : null;
  const matchedWorkplace = userCanonicalWpId ? WORKPLACES.find(w => getCanonicalWorkplaceId(w) === userCanonicalWpId) : null;
  const resolvedSiteId = !isAdmin
    ? (account.siteId || matchedWorkplace?.id || (userCanonicalWpId ? (/^\d+$/.test(userCanonicalWpId) ? `W${userCanonicalWpId.padStart(2, '0')}` : userCanonicalWpId) : null))
    : null;
  const resolvedSiteName = !isAdmin
    ? (account.siteName || matchedWorkplace?.name || null)
    : null;

  return removeUndefinedDeep({
    id: account.loginId || account.id || (isAdmin ? "admin" : "site_user"),
    loginId: account.loginId || account.id || (isAdmin ? "admin" : "site_user"),
    name: account.displayName || account.name || firebaseUser.displayName || (isAdmin ? "최고 관리자" : (resolvedSiteName || "사업장 사용자")),
    email: firebaseUser.email || account.email,
    googleEmail: account.googleEmail || firebaseUser.email,
    authEmail: firebaseUser.email,
    authUid: firebaseUser.uid,
    authProvider: "google",
    role: isAdmin ? "admin" : "site",
    scope: isAdmin ? "all" : "workplace",
    isAdmin,
    permissions: account.permissions || (isAdmin ? ["all"] : ["view_own_result", "edit_own_site_status"]),

    // 사용자관리(user_accounts)의 업무 역할/직책 메타데이터를 로그인 세션에 보존합니다.
    // 이 필드가 누락되면 자체점검 화면에서 총괄책임자 계정이 일반 점검자/안전보건관리담당자로 오인됩니다.
    accountId: account.accountId || account.loginId || account.id || undefined,
    displayName: account.displayName || account.name || undefined,
    position: account.position || undefined,
    department: account.department || account.dept || undefined,
    dept: account.dept || account.department || undefined,
    duty: account.duty || undefined,
    safetyDutyRole: account.safetyDutyRole || undefined,
    selfInspectionApprovalRole: account.selfInspectionApprovalRole || undefined,
    isPrimary: account.isPrimary,
    incidentApprovalAssignment: account.incidentApprovalAssignment,
    incidentApprovalAssignments: account.incidentApprovalAssignments,

    canonicalWorkplaceId: userCanonicalWpId || undefined,
    siteId: resolvedSiteId,
    siteName: resolvedSiteName,
    workplaceId: isAdmin ? undefined : (account.workplaceId || resolvedSiteId || undefined),
    workplaceName: isAdmin ? undefined : (account.workplaceName || resolvedSiteName || undefined),
    canSave: account.canSave !== false,
    canCloudSync: account.canCloudSync !== false,
    isActive: account.isActive !== false,
    approved: account.approved !== false,
    isApproved: account.isApproved !== false,
    lastLoginAt: new Date().toISOString()
  });
}

/**
 * @function createLegacyAdminFallbackSession
 * @description Firestore 조회 실패 또는 긴급 상황 시, 정확한 정보가 대조된 Google 이메일/UID에 대해 하드코딩된 로컬 백업 계정 세션을 구성하여 복구합니다.
 * @param {any} firebaseUser - Firebase Auth 사용자 객체
 * @returns {CurrentUser | null} 복구된 어드민 세션 또는 null
 */
export function createLegacyAdminFallbackSession(_firebaseUser: any): CurrentUser | null {
  // External Edition: 하드코딩된 관리자 이메일/UID 우회 로그인을 제공하지 않습니다.
  // 최고관리자는 최초 설치 마법사(서버 규칙 검증)로만 생성됩니다.
  return null;
}

/**
 * @function isAccountMatchedToFirebaseUser
 * @description 사용자 계정이 주어진 Firebase Auth 사용자 객체와 매치되는지 확인하는 안전 매칭 도구입니다.
 *              authUid, googleEmail, authEmail, email, loginId, 문서 ID(id)까지 다각도로 정밀 검사합니다.
 * @param {any} account - 사용자관리 계정 객체
 * @param {any} firebaseUser - Firebase Auth 사용자 객체
 * @returns {boolean} 매칭 여부
 */
export function isAccountMatchedToFirebaseUser(account: any, firebaseUser: any): boolean {
  logFunctionCall('App.isAccountMatchedToFirebaseUser', { accountId: account?.id, firebaseEmail: firebaseUser?.email });
  if (!firebaseUser) return false;

  const email = normalizeEmail(firebaseUser.email);
  const uid = firebaseUser.uid;

  // 1. UID 검증 (최우선 순위 및 연동 완료 상태)
  if (uid && account?.authUid && account.authUid === uid) {
    return true;
  }

  // 2. 이메일 기반 매칭 검증
  if (email) {
    return (
      normalizeEmail(account?.googleEmail) === email ||
      normalizeEmail(account?.authEmail) === email ||
      normalizeEmail(account?.email) === email ||
      normalizeEmail(account?.loginId) === email ||
      normalizeEmail(account?.id) === email
    );
  }

  return false;
}

/**
 * @function resolveGoogleLinkedAccount
 * @description Google 로그인된 Firebase Auth 사용자에 대응되는 사용자관리(user_accounts) 계정을 식별하여 반환합니다.
 * @param {any} firebaseUser - Google 로그인된 Firebase Auth 사용자 객체
 * @returns {Promise<any | null>} 매치된 사용자 프로필 객체 또는 null
 */
export async function resolveGoogleLinkedAccount(firebaseUser: any): Promise<any | null> {
  logFunctionCall('App.resolveGoogleLinkedAccount', { email: firebaseUser?.email, uid: firebaseUser?.uid });
  if (!firebaseUser) return null;

  const email = normalizeEmail(firebaseUser.email);
  if (!email) {
    throw new Error("Google 계정 이메일을 확인할 수 없습니다.");
  }

  const accountCollection = collection(db, "user_accounts");

  // 1순위: authUid가 정확히 일치하는 계정
  try {
    const uidQuery = query(accountCollection, where("authUid", "==", firebaseUser.uid));
    const uidSnapshot = await getDocs(uidQuery);
    if (!uidSnapshot.empty) {
      const docSnap = uidSnapshot.docs[0];
      logEvent('AUTH_MAPPING_PRIORITY_1', `Priority 1 match: Found account ${docSnap.id} with exact authUid ${firebaseUser.uid}`);
      return { id: docSnap.id, ...docSnap.data() };
    }
  } catch (err) {
    console.warn('Failed to query by authUid', err);
  }

  // 2순위: googleEmail, authEmail, 또는 email이 firebaseUser.email과 일치하는 계정
  const matchedDocsMap = new Map<string, any>();

  const emailFields = ["googleEmail", "authEmail", "email"];
  for (const field of emailFields) {
    try {
      const q = query(accountCollection, where(field, "==", email));
      const snap = await getDocs(q);
      snap.forEach(docSnap => {
        matchedDocsMap.set(docSnap.id, { id: docSnap.id, ...docSnap.data() });
      });
    } catch (err) {
      console.warn(`Failed to query by ${field}`, err);
    }
  }

  // 문서 ID가 이메일인 문서 직접 조회도 매칭 후보군에 수집
  try {
    const emailDocRef = doc(db, "user_accounts", email);
    const emailDocSnap = await getDoc(emailDocRef);
    if (emailDocSnap.exists()) {
      matchedDocsMap.set(emailDocSnap.id, { id: emailDocSnap.id, ...emailDocSnap.data() });
    }
  } catch (err) {
    console.warn('Direct doc fetch with email ID failed', err);
  }

  const emailMatches = Array.from(matchedDocsMap.values());

  if (emailMatches.length === 1) {
    const matched = emailMatches[0];
    logEvent('AUTH_MAPPING_PRIORITY_2', `Priority 2 match: Found exactly 1 email-matched account: ${matched.id}`);
    
    const patch = removeUndefinedDeep({
      authUid: firebaseUser.uid,
      linkedUid: firebaseUser.uid,
      authEmail: email,
      googleEmail: email,
      authProvider: 'google',
      connectionStatus: 'linked',
      googleLinkStatus: 'linked',
      linkedAt: matched.linkedAt || new Date().toISOString(),
      lastLoginAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });
    
    try {
      await setDoc(doc(db, 'user_accounts', matched.id), patch, { merge: true });
      logEvent('AUTH_MAPPING_AUTO_LINK', `Auto-linked account ${matched.id} to Google UID ${firebaseUser.uid}`);
    } catch (linkErr) {
      console.warn(`Failed to auto-link account ${matched.id}`, linkErr);
    }

    return { ...matched, ...patch };
  }

  if (emailMatches.length > 1) {
    const ids = emailMatches.map(m => m.id).join(', ');
    const errorMsg = `여러 계정이 동일한 Google 이메일(${email})을 공유하고 있습니다. (충돌 사용자ID: ${ids}) 최고관리자에게 'Google 계정 연결 이전·복구'를 요청하십시오.`;
    logEvent('AUTH_MAPPING_CONFLICT', errorMsg);
    throw new Error(errorMsg);
  }

  // 4. 최종 호환 수단으로 전체 목록 로드 및 비교 (Generous timeout 8000ms)
  try {
    logEvent('AUTH_MAPPING', 'Queries returned no match. Loading all accounts from cache/remote as last resort...');
    const snap = await runWithTimeout(getDocs(collection(db, 'user_accounts')), 8000);
    const allAccounts = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    cacheRemoteAccounts(allAccounts);
    
    // 1순위: authUid 일치
    const uidMatchesList = allAccounts.filter((account: any) => account.authUid === firebaseUser.uid);
    if (uidMatchesList.length > 0) {
      logEvent('AUTH_MAPPING_PRIORITY_1_LAST_RESORT', `Found authUid match in last resort: ${uidMatchesList[0].id}`);
      return uidMatchesList[0];
    }

    // 2순위: email 일치
    const emailMatchesList = allAccounts.filter((account: any) => {
      const gEmail = normalizeEmail(account.googleEmail);
      const aEmail = normalizeEmail(account.authEmail);
      const emailVal = normalizeEmail(account.email);
      return gEmail === email || aEmail === email || emailVal === email;
    });

    if (emailMatchesList.length === 1) {
      const matched = emailMatchesList[0];
      const patch = {
        authUid: firebaseUser.uid,
        authEmail: email,
        googleLinkStatus: 'linked',
        updatedAt: new Date().toISOString()
      };
      try {
        await setDoc(doc(db, 'user_accounts', matched.id), patch, { merge: true });
        logEvent('AUTH_MAPPING_AUTO_LINK_LAST_RESORT', `Auto-linked account ${matched.id} to Google UID ${firebaseUser.uid} (last resort)`);
      } catch (linkErr) {
        console.warn(`Failed to auto-link account ${matched.id}`, linkErr);
      }
      return { ...matched, ...patch };
    } else if (emailMatchesList.length > 1) {
      const ids = emailMatchesList.map(m => m.id).join(', ');
      const errorMsg = `여러 계정이 동일한 Google 이메일(${email})을 공유하고 있습니다. (충돌 사용자ID: ${ids}) 최고관리자에게 'Google 계정 연결 이전·복구'를 요청하십시오.`;
      logEvent('AUTH_MAPPING_CONFLICT_LAST_RESORT', errorMsg);
      throw new Error(errorMsg);
    }
  } catch (lastResortErr) {
    console.warn('Last resort matching failed', lastResortErr);
  }

  return null;
}

/**
 * @function findAppUserByGoogleEmail
 * @description 구글 로그인 이메일을 기준으로 사용자관리(user_accounts)에 매치되는 계정을 검색합니다.
 * @param {any} firebaseUser - 구글 로그인 계정 정보 객체
 * @returns {Promise<any | null>} 일치하는 앱 사용자 정보 또는 null
 */
export async function findAppUserByGoogleEmail(firebaseUser: any): Promise<any | null> {
  logFunctionCall('App.findAppUserByGoogleEmail', { email: firebaseUser?.email });
  return resolveGoogleLinkedAccount(firebaseUser);
}

/**
 * @function getGoogleLoginErrorMessage
 * @description 에러 종류를 분석하여 최종 사용자용 한글 안내 메시지를 반환합니다.
 * @param {any} error - 에러 객체
 * @returns {string} 오류 메시지
 */
export function getGoogleLoginErrorMessage(error: any): string {
  const errMsg = String(error?.message || error || '').toLowerCase();
  if (isSessionStorageError(error)) return '기기 내부 저장공간이 부족합니다. 기존 업무 데이터는 삭제되지 않았습니다. 앱을 다시 열어 로그인해 주세요.';
  
  if (
    errMsg.includes('deadline-exceeded') || 
    errMsg.includes('unavailable') || 
    errMsg.includes('network-request-failed') || 
    errMsg.includes('offline') ||
    errMsg.includes('timeout')
  ) {
    return 'Google 인증은 완료되었으나 사용자 권한정보 조회가 지연되고 있습니다. 잠시 후 다시 시도해주세요.';
  }
  
  if (errMsg.includes('동일한 google 계정') || errMsg.includes('duplicate') || errMsg.includes('여러 사용자')) {
    return '동일한 Google 이메일이 여러 사용자 계정에 연결되어 있습니다. 관리자에게 문의해 주세요.';
  }
  
  if (errMsg.includes('not_registered') || errMsg.includes('not found') || errMsg.includes('등록되어 있지 않습니다') || errMsg.includes('null') || errMsg.includes('찾을 수 없습니다')) {
    return '등록되지 않은 사용자입니다. SAFETY GUARDIANS 관리자에게 Google 계정 등록을 요청해 주세요.';
  }

  if (errMsg.includes('비활성') || errMsg.includes('inactive') || errMsg.includes('활성')) {
    return '비활성화된 사용자 계정입니다. 관리자에게 문의해 주세요.';
  }

  return errMsg || '사용자 계정 조회 중 알 수 없는 오류가 발생했습니다.';
}

/**
 * @function trySaveGoogleAuthLinkBestEffort
 * @description Google 로그인 연동 정보(authUid, authEmail)를 Firestore에 Best-Effort 기반으로 기록하며, 권한 오류가 나더라도 사용자에게 전파하지 않습니다.
 * @param {any} appUser - 현재 매칭된 어플리케이션 사용자 프로필
 * @param {any} firebaseUser - 구글 인증 사용자 객체
 * @returns {Promise<void>}
 */
export async function trySaveGoogleAuthLinkBestEffort(appUser: any, firebaseUser: any): Promise<void> {
  logFunctionCall('App.trySaveGoogleAuthLinkBestEffort', { appUserId: appUser?.id, firebaseUid: firebaseUser?.uid });
  try {
    if (!appUser?.id || !firebaseUser?.uid) return;

    const nowIso = new Date().toISOString();
    const existingLastLogin = appUser.lastLoginAt ? new Date(appUser.lastLoginAt).getTime() : 0;
    const isAlreadyLinked = appUser.authUid === firebaseUser.uid && (appUser.connectionStatus === 'linked' || appUser.googleLinkStatus === 'linked');
    const isWithin10Min = existingLastLogin > 0 && (Date.now() - existingLastLogin < 10 * 60 * 1000);

    const patchPayload: Record<string, any> = {
      authUid: firebaseUser.uid,
      linkedUid: firebaseUser.uid,
      authEmail: firebaseUser.email || appUser.authEmail || '',
      googleEmail: firebaseUser.email || appUser.googleEmail || '',
      authProvider: 'google',
      connectionStatus: 'linked',
      googleLinkStatus: 'linked',
      canCloudSync: true,
      updatedAt: nowIso
    };

    if (!appUser.linkedAt) {
      patchPayload.linkedAt = nowIso;
    }

    if (!isAlreadyLinked || !isWithin10Min) {
      patchPayload.lastLoginAt = nowIso;
    }

    const patch = removeUndefinedDeep(patchPayload);

    await runWithTimeout(
      setDoc(doc(db, 'user_accounts', appUser.id), patch, { merge: true }),
      3000
    );

    // 로컬 스토리지 캐시를 업데이트하여 이후 매칭 시 즉각 UID 인식이 가능하도록 보정합니다.
    const cached = localStorage.getItem('safety_guardians_user_accounts_cache');
    if (cached) {
      try {
        const accounts = JSON.parse(cached);
        const idx = accounts.findIndex((a: any) => a.id === appUser.id);
        if (idx !== -1) {
          accounts[idx] = { ...accounts[idx], ...patch };
          localStorage.setItem('safety_guardians_user_accounts_cache', JSON.stringify(accounts));
        }
      } catch (e) {
        console.warn('Failed to update user accounts cache in localStorage', e);
      }
    }

    console.log('[GOOGLE_AUTH_LINK_SAVED]', {
      userId: appUser.id,
      authUid: firebaseUser.uid,
      authEmail: firebaseUser.email,
    });
    logEvent('AUTH_SYNC_LINK_SAVED', `Successfully updated google login link for user account: ${appUser.id}`);
  } catch (error: any) {
    console.warn('[GOOGLE_AUTH_LINK_SAVE_SKIPPED] Missing or insufficient permissions. Bypassing update.', {
      userId: appUser?.id,
      errorCode: error?.code,
      errorMessage: error?.message,
    });
    logEvent('AUTH_SYNC_LINK_SKIPPED', `Google login update skipped due to Firestore rules constraints: ${error?.message}`);
  }
}


export default function App() {
  const [hardRefreshing,setHardRefreshing]=useState(false);
  const hardRefreshInFlight=React.useRef(false);
  const handleHardRefresh=async()=>{
    if(hardRefreshInFlight.current)return;
    if(navigator.onLine===false){alert('인터넷 연결이 끊겨 있습니다. 연결 후 강력 새로고침을 실행해 주세요.');return;}
    if(!window.confirm('최신 앱 화면을 다시 불러옵니다. 저장된 업무자료와 로그인 정보는 유지되지만, 아직 저장하지 않은 입력 내용은 사라질 수 있습니다. 먼저 저장한 후 진행해 주세요. 계속하시겠습니까?'))return;
    hardRefreshInFlight.current=true;
    setHardRefreshing(true);
    try {
      // The worker is network pass-through; check for its latest script, without clearing site data.
      if('serviceWorker' in navigator){
        let timer: ReturnType<typeof setTimeout>|undefined;
        try{
          await Promise.race([
            (async()=>{const registration=await navigator.serviceWorker.getRegistration();if(registration)await registration.update();})(),
            new Promise<void>(resolve=>{timer=setTimeout(resolve,2500);})
          ]);
        }catch(e){console.warn('[HARD_REFRESH] Service worker update check failed',e);}
        finally{if(timer!==undefined)clearTimeout(timer);}
      }
      const url=new URL(window.location.href);
      url.searchParams.set('_sg_refresh',Date.now().toString());
      // A fresh document URL loads the current Vite hashed assets; keep the current route.
      window.location.replace(url.toString());
    }catch(e){
      hardRefreshInFlight.current=false;setHardRefreshing(false);
      console.error('[HARD_REFRESH]',e);
      alert('강력 새로고침을 실행하지 못했습니다. 인터넷 연결을 확인해 주세요.');
    }
  };
  // PWA 설치 제어 훅 (최초 접속 2초 지연 안내 및 수동 설치 관리)
  const pwaInstallState = usePwaInstall();

  // 1. 코어 전파 상태 관리 영역 (사용자 계정 및 세션 권한 자동 바인딩)
  const [currentUser, setCurrentUser] = useState<CurrentUser | null>(() => {
    const cached = getCurrentSession();
    // Revalidate multi-site privileges online before rendering any previous selected context.
    return cached?.membershipOptions?.length ? null : cached;
  });
  const [membershipPicker, setMembershipPicker] = useState<{ name: string; options: MembershipOption[] } | null>(null);
  const membershipChoiceRef = React.useRef<((id: string | null) => void) | null>(null);
  const [isNavCollapsed, setIsNavCollapsedState] = useState<boolean>(() => typeof window !== 'undefined' && window.innerWidth < 1024);
  const sidebarIdentity = currentUser ? [currentUser.id, currentUser.activeMembershipSiteId || currentUser.siteId || currentUser.siteName || 'all', currentUser.role].join(':') : '';
  const sidebarCollapseKey = 'sg_sidebar_collapsed_v1:' + encodeURIComponent(sidebarIdentity);
  useEffect(() => {
    if (!sidebarIdentity) return;
    if (window.innerWidth < 1024) { setIsNavCollapsedState(true); return; }
    try { setIsNavCollapsedState(localStorage.getItem(sidebarCollapseKey) === '1'); } catch { setIsNavCollapsedState(false); }
  }, [sidebarIdentity, sidebarCollapseKey]);
  const setIsNavCollapsed = (value: boolean) => {
    setIsNavCollapsedState(value);
    if (sidebarIdentity && window.innerWidth >= 1024) {
      try { localStorage.setItem(sidebarCollapseKey, value ? '1' : '0'); } catch { /* storage unavailable */ }
    }
  };

  const [activeScreen, setActiveScreen] = useState<AppScreen>(() => {
    const session = getCurrentSession();
    const currentPath = typeof window !== 'undefined' ? window.location.pathname : '';
    const matchedScreen = getScreenFromPath(currentPath);

    if (!session) {
      if (currentPath && currentPath !== '/' && typeof window !== 'undefined') {
        savePendingRoute(currentPath);
      }
      return 'LIST';
    }

    return getValidScreenForUser(matchedScreen, session);
  });

  /**
   * @function navigateToScreen
   * @description 권한 확인, activeScreen 변경, 브라우저 History 및 URL을 원자적으로 동기화하는 공통 내비게이션 컨트롤러입니다.
   * @param {AppScreen} targetScreen - 이동하고자 하는 대상 화면 식별자
   * @param {object} [options] - 옵션 (replace: history.replaceState 사용, skipHistory: popstate 발생 시 등 히스토리 푸시 생략)
   */
  const navigateToScreen = useCallback((
    targetScreen: AppScreen,
    options?: { replace?: boolean; skipHistory?: boolean }
  ) => {
    const validScreen = getValidScreenForUser(targetScreen, currentUser);
    const targetPath = getRoutePath(validScreen);

    logFunctionCall('navigateToScreen', {
      targetScreen,
      validScreen,
      targetPath,
      replace: options?.replace,
      skipHistory: options?.skipHistory
    });

    setActiveScreen(validScreen);

    // 브라우저 History API 동기화
    if (!options?.skipHistory && typeof window !== 'undefined') {
      const currentPath = normalizePath(window.location.pathname);
      if (options?.replace || currentPath !== targetPath) {
        if (options?.replace) {
          window.history.replaceState({ screen: validScreen }, '', targetPath);
        } else {
          window.history.pushState({ screen: validScreen }, '', targetPath);
        }
      }
    }
  }, [currentUser]);

  /**
   * @function persistCurrentUserSession
   * @description 사용자 세션 정보를 React 상태(currentUser)와 LocalStorage에 원자적으로 통합 저장하는 단일 책임 함수입니다.
   * @param {CurrentUser | null} session - 영속 저장할 사용자 세션 개체 (null인 경우 로그아웃 처리)
   */
  const persistCurrentUserSession = (session: CurrentUser | null) => {
    logFunctionCall('persistCurrentUserSession', { sessionId: session?.id, cloudAuthStatus: session?.cloudAuthStatus });
    if (!session) clearMembershipSwitch();
    const location = storeActiveSession(session);
    setCurrentUser(session);
    if (session && location !== 'local') {
      console.warn('[APP_SESSION_STORAGE_FALLBACK]', location);
    }
  };

  /**
   * @function onAdminReauth
   * @description 사이드바와 재해사고 등록/수정 모달 등에서 구글 관리자 재인증을 요청할 때 사용하는 콜백 함수입니다.
   *              중앙 reauthenticateLinkedGoogleAdmin을 수행한 후, 반환받은 readySession을
   *              단일 persistCurrentUserSession 함수를 통해 React 상태와 LocalStorage에 영속 적용합니다.
   * @returns {Promise<CurrentUser>} 재인증이 완료된 신규 관리자 세션 정보
   */
  const onAdminReauth = async (): Promise<CurrentUser> => {
    logFunctionCall('onAdminReauth');
    try {
      const { readySession } = await reauthenticateLinkedCurrentAccount(signInWithGoogle, currentUser);
      persistCurrentUserSession(readySession);
      return readySession;
    } catch (err: any) {
      if (err?.message && (
        err.message.startsWith('STALE_APP_SESSION_ACCOUNT_MISSING') ||
        err.message === 'EXPECTED_APP_ACCOUNT_NOT_FOUND' ||
        err.message.startsWith('REMOTE_ADMIN_ACCOUNT_NOT_FOUND')
      )) {
        await clearStaleAppSession(currentUser?.id || 'unknown');
      }
      throw err;
    }
  };
  const [inspections, setInspections] = useState<InspectionRecord[]>([]);
  const [editRecordId, setEditRecordId] = useState<string | null>(null);
  
  // 리포트 팝업 인스펙션 레코드 슬롯
  const [selectedReport, setSelectedReport] = useState<InspectionRecord | null>(null);
  const [isPrintLoading, setIsPrintLoading] = useState<boolean>(false);

  /**
   * @function handleSelectReportForPrint
   * @description 인쇄용 대상을 안전하게 IndexedDB와 원격 Firestore 등에서 하이드레이션하여 ReportModal을 열 수 있게 준비합니다.
   * @param {InspectionRecord} record - 로컬 목록에 있던 요약 레코드 또는 점검 기록 객체
   */
  const handleSelectReportForPrint = async (record: InspectionRecord) => {
    logFunctionCall('handleSelectReportForPrint', { recordId: record?.id });
    if (!record || !record.id) {
      showGlobalToast('잘못된 점검기록 정보입니다.', 'error');
      return;
    }
    if (isPrintLoading) return;
    setIsPrintLoading(true);
    showGlobalToast('점검표 인쇄 데이터를 불러오는 중입니다...', 'info');

    try {
      // 1. 공통 하이드레이션 유틸리티 실행 (IndexedDB/Firestore/Fallback 다중 가용성 조율 + 사진 병합 + Canonical 문항 복원)
      const hydratedRecord = await hydrateInspectionForReport(db, record.id, record);

      if (hydratedRecord) {
        const validation = validateInspectionForPrint(hydratedRecord);
        if (validation.valid && hydratedRecord.items && hydratedRecord.items.length > 0) {
          logEvent('PRINT_LOAD_OK', `Successfully hydrated record for print: ${record.id}`);
          setSelectedReport({
            ...hydratedRecord,
            isLightweight: false,
            hasFullData: true
          });
          return;
        }
      }

      // 2. 가용 세부 문항 복원 불가 시 에러 안내
      logEvent('PRINT_LOAD_FAIL', `Could not restore printable items for ID: ${record.id}`);
      showGlobalToast(
        '점검 상세 문항 데이터를 찾을 수 없습니다. 기존 기록은 변경되지 않았습니다. 관리자 데이터 진단을 통해 원본 데이터를 확인해 주세요.',
        'error'
      );
    } catch (error: any) {
      console.error('[PRINT_LOAD_FULL_RECORD_FAILED]', error);
      const isNetworkOrPermissionErr = error?.code === 'permission-denied' || error?.code === 'unavailable' || String(error?.message || '').includes('network');
      if (isNetworkOrPermissionErr) {
        showGlobalToast('원본 점검 데이터 조회 실패 (네트워크 연결 또는 권한 확인이 필요합니다).', 'error');
      } else {
        showGlobalToast('점검 상세 문항 데이터를 찾을 수 없습니다.', 'error');
      }
    } finally {
      setIsPrintLoading(false);
    }
  };

  // 시스템 시간 트래킹 (Aesthetic UI)
  const [currentTime, setCurrentTime] = useState<string>('');

  // 1.1. 전역 토스트 알림 상태 및 이펙트 설정
  const [globalNotification, setGlobalNotification] = useState<{
    message: string;
    type: 'success' | 'error' | 'info' | 'warning';
  } | null>(null);

  /**
   * @function showGlobalToast
   * @description 화면 우상단에 수시 알림 및 오류 정보를 일원화 팝업으로 아름답게 게시합니다.
   * @param {string} message - 노출시킬 메세지 본문
   * @param {'success' | 'error' | 'info' | 'warning'} type - 알림 종류
   */
  const showGlobalToast = (message: string, type: 'success' | 'error' | 'info' | 'warning' = 'info') => {
    logFunctionCall('showGlobalToast', { message, type });
    setGlobalNotification({ message, type });
  };

  useEffect(() => {
    if (globalNotification) {
      const timer = setTimeout(() => {
        setGlobalNotification(null);
      }, 5000);
      return () => clearTimeout(timer);
    }
  }, [globalNotification]);

  // 1-2. 파이어베이스 컨텍스트 연동
  const { user, authReady, signInWithGoogle, ensureCloudAuth, signOutUser, syncLocalToFirestore, isQuotaExceeded, setIsQuotaExceeded, authError, clearAuthError } = useFirebase();
  const [copied, setCopied] = useState(false);
  const [mapDataError, setMapDataError] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(() => {
    // 로컬 세션이 이미 존재하면 시스템 앱 셸을 즉각 노출(비차단)하기 위해 false로 초기 배치합니다.
    return !getCurrentSession();
  });

  // 불가피한 초기 Auth 대기 최대 제한시간 지정 (최대 2초 내에 강제 차단 해제)
  useEffect(() => {
    const AUTH_BOOT_MAX_MS = 2000;
    const timer = setTimeout(() => {
      setAuthLoading(false);
    }, AUTH_BOOT_MAX_MS);
    return () => clearTimeout(timer);
  }, []);

  // Google 로그인 계정 매핑 통제용 리액티브 상태 및 세션 가드 레프
  const [googleLoginStatus, setGoogleLoginStatus] = useState<'idle' | 'resolving' | 'success' | 'network_error' | 'not_registered' | 'inactive' | 'duplicate'>('idle');
  const [googleLoginError, setGoogleLoginError] = useState<string | null>(null);

  const processingGoogleUidRef = React.useRef<string | null>(null);
  const completedGoogleUidRef = React.useRef<string | null>(null);

  /**
   * @function clearStaleAppSession
   * @description 현재 브라우저에 남은 삭제된 사용자의 오래된 세션을 Firebase 로그아웃 및 로컬스토리지 청소로 완전 제거합니다.
   * @param {string} accountId - 정리 대상 사용자 계정 ID
   * @returns {Promise<void>}
   */
  async function clearStaleAppSession(accountId: string): Promise<void> {
    logFunctionCall('clearStaleAppSession', { accountId });
    try {
      await signOutUser();
    } catch (error) {
      console.warn("[STALE_SESSION_FIREBASE_SIGNOUT_FAILED]", error);
    }

    storeActiveSession(null);

    processingGoogleUidRef.current = null;
    completedGoogleUidRef.current = null;

    persistCurrentUserSession(null);
    clearPendingRoute();
    if (typeof window !== 'undefined') {
      window.history.replaceState({ screen: 'LOGIN' }, '', '/');
    }

    setGoogleLoginStatus("idle");
    setGoogleLoginError(null);

    console.warn("[STALE_APP_SESSION_REMOVED]", { deletedAccountId: accountId });

    alert(`현재 브라우저에 삭제된 사용자 계정의 로그인 정보가 남아 있습니다.\n\n삭제 또는 변경된 계정:\n${accountId}\n\n보안을 위해 기존 세션을 종료했습니다.\n새로운 사용자 ID로 다시 로그인해주세요.`);
  }

  // 로그인 세션별 단일 실행을 위한 Ref 레지스트리
  const bootstrapSessionKeyRef = React.useRef<string | null>(null);
  const bootstrapPromiseRef = React.useRef<Promise<void> | null>(null);
  const userProfileSyncKeyRef = React.useRef<string | null>(null);
  const userProfileSyncPromiseRef = React.useRef<Promise<void> | null>(null);
  const isManualPullInProgressRef = React.useRef<boolean>(false);
  const lastManualPullTimeRef = React.useRef<number>(0);

  /**
   * @function ensureCloudBootstrapOnce
   * @description 동일 사용자 UID 세션 내에서 클라우드 부트스트랩을 단 1회만 실행하며,
   *              이미 진행 중인 경우 동일 Promise를 재사용하고, 완료 후에는 재실행을 원천 차단합니다.
   * @param {CurrentUser | null} appSession - 대상 사용자 세션
   * @returns {Promise<void>}
   */
  const ensureCloudBootstrapOnce = React.useCallback(async (appSession: CurrentUser | null): Promise<void> => {
    logFunctionCall('ensureCloudBootstrapOnce', { uid: appSession?.id });
    if (!appSession?.id) return;
    const sessionKey = appSession.id;

    if (bootstrapSessionKeyRef.current === sessionKey && bootstrapPromiseRef.current) {
      if (process.env.NODE_ENV !== 'production') {
        console.log('[APP_FIRESTORE_FLOW]', {
          uid: sessionKey,
          event: 'bootstrap-reused'
        });
      }
      return bootstrapPromiseRef.current;
    }

    bootstrapSessionKeyRef.current = sessionKey;
    if (process.env.NODE_ENV !== 'production') {
      console.log('[APP_FIRESTORE_FLOW]', {
        uid: sessionKey,
        role: appSession.role,
        event: 'bootstrap-start'
      });
    }

    const promise = bootstrapCloudDataAfterLogin(db, appSession).catch((err) => {
      console.warn('[BOOTSTRAP_EXECUTION_WARN]', err);
    });

    bootstrapPromiseRef.current = promise;
    return promise;
  }, []);

  /**
   * @function ensureUserProfileSyncedOnce
   * @description 동일 사용자 UID 세션 내에서 프로필 동기화 write를 최대 1회만 안전 실행합니다.
   * @param {CurrentUser | null} appSession - 대상 사용자 세션
   * @returns {Promise<void>}
   */
  const ensureUserProfileSyncedOnce = React.useCallback(async (appSession: CurrentUser | null): Promise<void> => {
    logFunctionCall('ensureUserProfileSyncedOnce', { uid: appSession?.id });
    if (!appSession?.id) return;
    const syncKey = appSession.id;

    if (userProfileSyncKeyRef.current === syncKey && userProfileSyncPromiseRef.current) {
      return userProfileSyncPromiseRef.current;
    }

    userProfileSyncKeyRef.current = syncKey;
    const promise = syncUserProfile(appSession).catch((err) => {
      console.warn('[BACKGROUND_PROFILE_SYNC_SKIPPED]', err);
    });

    userProfileSyncPromiseRef.current = promise;
    return promise;
  }, []);

  /**
   * @function handleLogout
   * @description 원자적으로 Firebase 로그아웃과 로컬 앱 세션 청소를 수행합니다.
   * @returns {Promise<void>}
   */
  async function handleLogout(): Promise<void> {
    logFunctionCall('handleLogout');
    try {
      // 안전보건캘린더: 이 기기의 푸시 알림 연결을 먼저 해제 (다른 사용자에게 알림이 전달되지 않도록)
      await Promise.race([unregisterPushOnLogout(), new Promise(resolve => setTimeout(resolve, 3000))]).catch(() => undefined);
      await signOutUser();
    } catch (error) {
      console.warn("[FIREBASE_SIGNOUT_FAILED]", error);
    } finally {
      performLogout();
      persistCurrentUserSession(null);
      setInspections([]); // 로그아웃 시 현재 점검 목록 상태 즉시 초기화 (타 계정 노출 방지)
      clearPendingRoute();
      if (typeof window !== 'undefined') {
        window.history.replaceState({ screen: 'LOGIN' }, '', '/');
      }

      processingGoogleUidRef.current = null;
      completedGoogleUidRef.current = null;
      bootstrapSessionKeyRef.current = null;
      bootstrapPromiseRef.current = null;
      userProfileSyncKeyRef.current = null;
      userProfileSyncPromiseRef.current = null;
      cloudInitKeysRef.current.clear();

      setGoogleLoginStatus("idle");
      setGoogleLoginError(null);
    }
  }

  // 3. 앱 시작 시 활성 세션 원격 검증
  useEffect(() => {
    if (!authReady || !currentUser?.id) {
      return;
    }

    let cancelled = false;

    const validateRestoredSession = async () => {
      try {
        const snapshot = await getDoc(doc(db, "user_accounts", currentUser.id));

        if (cancelled) {
          return;
        }

        if (!snapshot.exists()) {
          await clearStaleAppSession(currentUser.id);
          return;
        }

        const remoteAccount = snapshot.data();
        if (remoteAccount && remoteAccount.isActive === false) {
          await clearStaleAppSession(currentUser.id);
        }
      } catch (error: any) {
        // 네트워크·timeout·permission-denied 등 일시적 에러는 계정 삭제로 간주하지 않는다.
        console.warn("[RESTORED_SESSION_VALIDATION_DEFERRED]", error);
      }
    };

    void validateRestoredSession();

    return () => {
      cancelled = true;
    };
  }, [authReady, currentUser?.id]);

  // 구글 연동 로그인 전환 추천 여부 판단 (전체 사용자 캐시에서 본 ID에 googleEmail이 기재되었는지 감시)
  const googleLinkRecommendationInfo = useMemo(() => {
    logFunctionCall('googleLinkRecommendationInfo_memo', { currentUserId: currentUser?.id, hasGoogleUser: !!user });
    if (!currentUser || user) return null; // 이미 구글 로그인 상태이거나 비로그인이면 미표출
    
    try {
      const allAccounts = getAllUsers();
      const currentAccount = allAccounts.find(u => u.id === currentUser.id);
      if (currentAccount && currentAccount.googleEmail) {
        return currentAccount.googleEmail;
      }
    } catch (e) {
      console.warn('Failed to resolve google email linking recommendation:', e);
    }
    return null;
  }, [currentUser, user]);

  /**
   * Firebase Auth 및 어플리케이션 초기화 완료 시점 트래킹 이펙트
   */
  useEffect(() => {
    logFunctionCall('App.AuthReadyEffect', { authReady });
    if (authReady) {
      setAuthLoading(false);
    }
  }, [authReady]);

  // 이미 로드된 세션 초기화 키를 보관할 상태 또는 Ref
  const cloudInitKeysRef = React.useRef<Set<string>>(new Set());

  /**
   * @function initializeCloudSessionOnce
   * @description 중복 호출을 배제하고 단 한 번만 클라우드 초기화 세션 동조를 오케스트레이션합니다.
   * @param {any} firebaseUser - 파이어베이스 인증 유저
   * @param {CurrentUser | null} appSession - 현재 애플리케이션 유저 세션
   */
  const initializeCloudSessionOnce = React.useCallback(async (firebaseUser: any, appSession: CurrentUser | null) => {
    if (!appSession) return;
    const firebaseUid = firebaseUser?.uid || 'no_fb_uid';
    const appUserId = appSession?.id || 'no_app_uid';
    const cloudInitKey = `${firebaseUid}:${appUserId}`;

    if (cloudInitKeysRef.current.has(cloudInitKey)) {
      logEvent('SYNC', `Session [${cloudInitKey}] is already initialized. Skipping redundant sync.`);
      return;
    }

    cloudInitKeysRef.current.add(cloudInitKey);
    logEvent('SYNC', `Orchestrating cloud session initialization for key: ${cloudInitKey}`);

    // 백그라운드 병렬 처리 (화면 렌더링을 일절 막지 않음) (Requirement 9, 10)
    Promise.allSettled([
      syncUserAccountsFromRemote(db),
      syncWorkplacesFromRemote(db),
      syncWorkplaceStatusesFromRemote(db),
      ensureCloudBootstrapOnce(appSession),
      ensureUserProfileSyncedOnce(appSession)
    ]).then((results) => {
      const successCount = results.filter(r => r.status === 'fulfilled').length;
      logEvent('SYNC', `Cloud orchestrator finished. Success: ${successCount}/${results.length}`);
    }).catch((err) => {
      console.error('Cloud orchestrator encountered an unexpected error:', err);
    });
  }, [db, ensureCloudBootstrapOnce, ensureUserProfileSyncedOnce]);

  /**
   * [Unified Cloud Session Orchestration Effect]
   * Firebase Auth 및 어플리케이션 상태가 수립된 후 오케스트레이터를 가동합니다.
   */
  useEffect(() => {
    logFunctionCall('UnifiedCloudOrchestratorEffect', { authReady, hasUser: !!user, hasCurrentUser: !!currentUser });
    // authReady가 true가 되었고, 유효한 currentUser (로컬 세션 포함)가 있으며, 
    // 로컬모드 판정(authReady)이 완료된 후에만 백그라운드로 1회 실행합니다.
    if (authReady && currentUser) {
      initializeCloudSessionOnce(user, currentUser);
    }
  }, [authReady, user, currentUser, initializeCloudSessionOnce]);

  /**
   * [Checklist List Screen Entry Monitor]
   * 화면 전환 시 불필요한 원격 getDocs 호출을 방지하고, 단일 실시간 공유 onSnapshot 리스너가
   * Source of Truth로 유지됨을 로깅 및 보증합니다.
   */
  useEffect(() => {
    if (activeScreen === 'LIST' && process.env.NODE_ENV !== 'production') {
      console.log('[APP_FIRESTORE_FLOW]', {
        event: 'list-auto-pull-skipped',
        reason: 'shared-listener-active',
        activeScreen,
        userId: currentUser?.id
      });
    }
  }, [activeScreen, currentUser?.id]);

  /**
   * 컴포넌트 마운트 시 시드 초기화 작업 수행 및 동적 상태 리레이팅
   */
  useEffect(() => {
    logEvent('BOOT', 'App component initialized');
    
    // 1. 사용자 계정 및 권한 데이터 기포팅 (Seeding)
    seedInitialUsersIfEmpty();

    // 1-1. 로컬 저장공간 안전 캐시 1일 1회 백그라운드 자동 점검
    runAutoStorageCleanupIfNeeded().catch(() => {});

    // 1-2. 타겟 점검(INSP-1792020480718)에 대한 비정상 8문항 구버전 로컬 캐시 선택적 무효화
    try {
      const stored = localStorage.getItem(APP_CONFIG.STORAGE_KEYS.INPECTIONS);
      if (stored) {
        const list = JSON.parse(stored);
        if (Array.isArray(list)) {
          let modified = false;
          const cleaned = list.map(item => {
            if (item.id === 'INSP-1792020480718' && Array.isArray(item.items) && item.items.length === 8 && item.finalScore === 22) {
              modified = true;
              return { ...item, items: undefined, isLightweight: true, hasFullData: false };
            }
            return item;
          });
          if (modified) {
            localStorage.setItem(APP_CONFIG.STORAGE_KEYS.INPECTIONS, JSON.stringify(cleaned));
            console.log('[CACHE_CLEANUP] Cleaned corrupted 8-item cached fallback for INSP-1792020480718 in localStorage');
          }
        }
      }
    } catch (_) {}

    // 2. 시계 가동
    const timer = setInterval(() => {
      const now = new Date();
      const YYYY = now.getFullYear();
      const MM = String(now.getMonth() + 1).padStart(2, '0');
      const DD = String(now.getDate()).padStart(2, '0');
      const hh = String(now.getHours()).padStart(2, '0');
      const mm = String(now.getMinutes()).padStart(2, '0');
      const ss = String(now.getSeconds()).padStart(2, '0');
      setCurrentTime(`${YYYY}.${MM}.${DD} / ${hh}:${mm}:${ss}`);
    }, 1000);

    return () => clearInterval(timer);
  }, []);

  /**
   * 1-2.5. Google Firebase Auth 로그인 계정 연동 및 자동 세션 매핑 엔진
   * 사용자관리 계정의 googleEmail과 Firebase Auth email을 매칭하여 권한 및 사업장 범위를 자동 적용합니다.
   */
  useEffect(() => {
    logFunctionCall('GoogleAuthMappingEffect', { email: user?.email, currentUserId: currentUser?.id });
    
    // 디버그 함수 글로벌 바인딩 (Requirement 11)
    (window as any).debugGoogleLoginLinkState = () => {
      console.log('[DEBUG_GOOGLE_LOGIN_LINK_STATE]', {
        firebaseAuthUser: auth.currentUser
          ? {
              uid: auth.currentUser.uid,
              email: auth.currentUser.email,
              providerData: auth.currentUser.providerData,
            }
          : null,
        appCurrentUser: currentUser,
        appUserId: currentUser?.id,
        role: currentUser?.role,
        scope: currentUser?.scope,
        googleEmail: currentUser?.googleEmail,
        authEmail: currentUser?.authEmail,
        authUid: currentUser?.authUid,
        workplaceId: currentUser?.workplaceId,
        workplaceName: currentUser?.workplaceName,
      });
    };

    // 하위 호환성을 위한 구버전 디버그 바인딩 유지
    (window as any).debugGoogleLinkedLogin = () => {
      console.log('--- [DEBUG GOOGLE LINKED LOGIN] ---');
      console.log('Firebase Auth User Info:', auth.currentUser ? {
        uid: auth.currentUser.uid,
        email: auth.currentUser.email,
        emailVerified: auth.currentUser.emailVerified,
        providerId: auth.currentUser.providerId,
        providerData: auth.currentUser.providerData
      } : 'No active Firebase Auth User');
      console.log('App Current Session:', currentUser);
      console.log('----------------------------------');
      return {
        firebaseUser: auth.currentUser,
        appUser: currentUser
      };
    };

    if (user && !user.isAnonymous && user.email) {
      const email = user.email || '';
      
      // 로컬 계정(@safety.local) 로그인은 매핑을 수행하지 않고 기존 세션을 보전합니다.
      if (email.endsWith('@safety.local')) {
        logEvent('AUTH_SYNC', `Detected local Email/Password account (${email}). Bypassing Google email mapping to retain session.`);
        return;
      }

      // 중복 실행 및 레이스 컨디션 완화 가드 (Requirement 15)
      if (processingGoogleUidRef.current === user.uid) {
        logEvent('AUTH_MAPPING', `Already processing mapping for Google UID: ${user.uid}. Bypassing redunant invocation.`);
        return;
      }
      if (completedGoogleUidRef.current === user.uid && currentUser?.authUid === user.uid) {
        logEvent('AUTH_MAPPING', `Already completed mapping for Google UID: ${user.uid}. Bypassing duplicate call.`);
        return;
      }

      const handleGoogleLoginMappingFlow = async (firebaseUser: any) => {
        logEvent('AUTH_MAPPING_START', `Initiating Google account mapping flow for user: ${firebaseUser.email} (UID: ${firebaseUser.uid})`);
        
        // 락 체결
        processingGoogleUidRef.current = firebaseUser.uid;
        setGoogleLoginStatus('resolving');
        setGoogleLoginError(null);

        try {
          // 1단계. 사용자관리 (user_accounts) 계정 매칭 조회
          let matchedAccount = null;
          try {
            matchedAccount = await resolveGoogleLinkedAccount(firebaseUser);
          } catch (queryErr) {
            console.error('[MAPPING_QUERY_FAILED]', queryErr);
            const isOfflineOrNetwork = getGoogleLoginErrorMessage(queryErr).includes('지연');
            if (isOfflineOrNetwork) {
              setGoogleLoginStatus('network_error');
              setGoogleLoginError(getGoogleLoginErrorMessage(queryErr));
              processingGoogleUidRef.current = null; // 허용하여 리트라이할 수 있도록 함
              return; // 로그아웃하지 않고 대기 (Requirement 13)
            }
            throw queryErr;
          }

          let appSession = null;

          if (matchedAccount) {
            // 2단계. 비활성화 계정 조기 필터링 (Requirement 12)
            if (matchedAccount.isActive === false) {
              logEvent('AUTH_SECURITY_DENIED', `User account ${matchedAccount.id} is inactive.`);
              throw new Error('inactive');
            }

            // 3단계. 정규화 및 세션 구성
            appSession = createGoogleAppSession(matchedAccount, firebaseUser);
          } else {
            // 4단계. 미등록 시 최고 관리자 호환 대체 경로 (Requirement 16)
            logEvent('AUTH_MAPPING', `No Firestore profile found. Attempting legacy admin fallback check for: ${firebaseUser.email}`);
            appSession = createLegacyAdminFallbackSession(firebaseUser);
            
            if (!appSession) {
              logEvent('AUTH_MAPPING_NOT_REGISTERED', `Google user ${firebaseUser.email} is not registered anywhere.`);
              throw new Error('not_registered');
            }
          }

          // Verify independent admin grants before entering a secondary workplace.
          if (matchedAccount && appSession.role === 'site') {
            // Verify administrator-issued plans against the actual Google identity.
            const verified = await verifiedMembershipOptions(db, matchedAccount, firebaseUser.uid, firebaseUser.emailVerified ? firebaseUser.email || undefined : undefined);
            const options = verified?.options || [];
            if (verified && options.length > 1) {
              appSession = createGoogleAppSession(verified.account, firebaseUser);
              const hinted = consumeMembershipSwitch(firebaseUser.uid);
              let chosen = options.some(o => o.siteId === hinted) ? hinted : '';
              if (!chosen) {
                chosen = (await new Promise<string | null>(resolve => {
                  membershipChoiceRef.current = resolve;
                  setMembershipPicker({ name: appSession!.name || appSession!.id, options });
                })) || '';
                membershipChoiceRef.current = null;
                setMembershipPicker(null);
                if (!chosen) { processingGoogleUidRef.current = null; return; }
              }
              if (!options.find(o => o.siteId === chosen)?.primary) {
                // Establish the original profile once; never replace it with the secondary site.
                await syncUserProfile(appSession, { throwOnFailure: true });
              }
              if (auth.currentUser?.uid !== firebaseUser.uid) throw new Error('Google 인증 계정이 변경되었습니다.');
              appSession = applyMembershipSession(appSession, options, chosen);
            } else {
              consumeMembershipSwitch(firebaseUser.uid);
            }
          } else {
            // Refresh candidate assignments for headquarters approvers as well.
            await verifiedMembershipOptions(db, matchedAccount || appSession, firebaseUser.uid);
          }
          // 5단계. 앱 세션 로그인 주입 선제 실행 (Requirement 14)
          logEvent('AUTH_MAPPING_SUCCESS', `Applying application session for User ID: ${appSession.id}, Role: ${appSession.role}`);
          
          persistCurrentUserSession(appSession);
          
          const pending = getPendingRoute();
          clearPendingRoute();
          const targetScreen = pending ? getScreenFromPath(pending) : null;
          const finalScreen = getValidScreenForUser(targetScreen, appSession);

          navigateToScreen(finalScreen, { replace: true });

          setGoogleLoginStatus('success');
          completedGoogleUidRef.current = firebaseUser.uid;

          // 6단계. 백그라운드 위임 태스크 안전 실행 (syncUserProfile, trySaveGoogleAuthLinkBestEffort, bootstrapCloudDataAfterLogin)
          // 개별 오류가 전체 로그인을 방해하지 않도록 독립적인 try-catch로 격리 실행합니다.
          const sessionRef = appSession;
          
          // 프로필 동기화 (세션당 1회 보장)
          ensureUserProfileSyncedOnce(sessionRef)
            .then(() => logEvent('AUTH_MAPPING_SYNC', `Successfully synchronized profile for user: ${sessionRef.id}`))
            .catch(err => console.warn('[BACKGROUND_PROFILE_SYNC_SKIPPED]', err));

          // 구글 로그인 연동 메타데이터 원격 저장
          trySaveGoogleAuthLinkBestEffort(sessionRef, firebaseUser)
            .then(() => logEvent('AUTH_MAPPING_LINK', `Google auth link verified/saved for user: ${sessionRef.id}`))
            .catch(err => console.warn('[BACKGROUND_LINK_SAVE_SKIPPED]', err));

          // 원격 클라우드 데이터 세션 준비 (세션당 1회 보장)
          ensureCloudBootstrapOnce(sessionRef)
            .then(() => logEvent('AUTH_MAPPING_BOOTSTRAP', `Background cloud bootstrap completed for user: ${sessionRef.id}`))
            .catch(err => console.warn('[BACKGROUND_BOOTSTRAP_SKIPPED]', err));

        } catch (flowErr: any) {
          console.error('[GOOGLE_ACCOUNT_MAPPING_FLOW_FAILED]', flowErr);
          const errCode = flowErr?.message || String(flowErr);
          
          // 비활성, 미등록, 중복연결, 또는 기타 일반 오류 처리
          let statusType: 'network_error' | 'not_registered' | 'inactive' | 'duplicate' = 'network_error';
          
          if (errCode === 'inactive') {
            statusType = 'inactive';
          } else if (errCode === 'not_registered') {
            statusType = 'not_registered';
          } else if (errCode.includes('동일한 Google') || errCode.includes('duplicate') || errCode.includes('여러 사용자')) {
            statusType = 'duplicate';
          } else {
            const friendlyMsg = getGoogleLoginErrorMessage(flowErr);
            if (friendlyMsg.includes('지연')) {
              statusType = 'network_error';
            } else {
              statusType = 'network_error'; // Unexpected runtime/storage errors are not proof of an unregistered account.
            }
          }

          const friendlyMsg = getGoogleLoginErrorMessage(flowErr);
          setGoogleLoginStatus(statusType);
          setGoogleLoginError(friendlyMsg);

          // 일시적 네트워크 오류가 아닌 구조적 오류인 경우에만 Firebase Auth 및 로컬 로그인을 정리합니다. (Requirement 13)
          if (statusType !== 'network_error') {
            try {
              await signOut(auth);
            } catch (soErr) {
              console.warn('Signout failed during flow error handling:', soErr);
            }
            persistCurrentUserSession(null);
          }

          // 락 해제
          processingGoogleUidRef.current = null;
        }
      };

      handleGoogleLoginMappingFlow(user);
    }
  }, [user, currentUser?.authUid, ensureUserProfileSyncedOnce, ensureCloudBootstrapOnce]);

  /**
   * 점검 요약본(inspection_summaries) 컬렉션 비동기 로드 함수
   * 대용량 inspections 실시간 구독을 완전히 배제하고, 15분 TTL 캐시 기반의 경량 요약본을 조회합니다.
   * @param {boolean} [forceRefresh=false] 강제 새로고침 여부
   */
  const loadInspectionSummaries = async (forceRefresh: boolean = false) => {
    logFunctionCall('loadInspectionSummaries', { forceRefresh, userId: currentUser?.id });
    if (!currentUser) return;
    try {
      setMapDataError(null);
      const list = await getInspectionSummaries(db, currentUser, { forceRefresh });
      const validList = Array.isArray(list) ? list : [];
      setInspections(validList);

      // 점검 상세 원본과 요약본 간의 불일치(Stale Summary) 자동 감지 및 백그라운드 재동기화
      if (validList.length > 0 && db && currentUser) {
        const staleCandidates = validList.filter(item => {
          if (item.status !== '완료') return false;
          const isSejongQ4 = (item.workplaceId === 'W16' || item.siteId === 'W16' || (item.workplaceName && item.workplaceName.includes('세종'))) && item.quarter === '2026-Q4';
          const hasScoreMismatch = item.finalScore !== undefined && item.applicableMaxScore && 
            item.normalizedScore !== null && 
            Math.abs(Number(item.normalizedScore) - Math.round((Number(item.finalScore) / Number(item.applicableMaxScore)) * 100 * 100) / 100) > 0.1;
          return isSejongQ4 || hasScoreMismatch;
        });

        if (staleCandidates.length > 0) {
          (async () => {
            for (const candidate of staleCandidates) {
              try {
                console.log(`[STALE_SUMMARY_AUTO_HEAL] Resyncing summary from authoritative inspections document for ID: ${candidate.id}`);
                const fresh = await resyncStaleInspectionSummaryFromSource(db, candidate.id, currentUser);
                if (fresh) {
                  setInspections(prev => prev.map(p => p.id === candidate.id ? ({ ...p, ...fresh } as unknown as InspectionRecord) : p));
                }
              } catch (e) {
                console.warn(`[STALE_SUMMARY_HEAL_ERR] ${candidate.id}:`, e);
              }
            }
          })();
        }
      }
    } catch (err: any) {
      console.error('[LOAD_SUMMARIES_ERR]', err);
      setInspections([]);
      if (err?.code === 'permission-denied') {
        setMapDataError('권한 오류로 점검 요약본을 불러오지 못했습니다.');
      }
    }
  };

  /**
   * 파이어베이스 로그인 상태 시, 점검 요약본(inspection_summaries) 캐시 로드
   * 대용량 inspections 실시간 onSnapshot 구독을 제거하여 Listen 비용 및 Read Units를 근본적으로 절감합니다.
   */
  useEffect(() => {
    logFunctionCall('InspectionSummariesEffect', { userUid: user?.uid, authReady, role: currentUser?.role, siteName: currentUser?.siteName });
    
    // 1. 유효한 앱 세션(currentUser)이 없으면 조회 보류
    if (!currentUser) return;

    // 2. Firebase Auth가 아직 준비되지 않았거나 인증된 Firebase user가 없으면 조회 보류
    if (!authReady || !user?.uid) return;

    const queryKey = `${currentUser.id}_${currentUser.role}_${currentUser.plantId || 'all'}_${currentUser.siteName || 'all'}`;

    if (process.env.NODE_ENV !== 'production') {
      console.log('[APP_FIRESTORE_FLOW]', {
        event: 'inspection-summaries-load-triggered',
        queryKey,
        role: currentUser.role,
        siteName: currentUser.siteName,
        plantId: currentUser.plantId,
        userUid: user.uid
      });
    }

    logEvent('SUMMARIES_FETCH', `Loading inspection summaries for queryKey: ${queryKey}`);
    loadInspectionSummaries(false);
  }, [authReady, user?.uid, currentUser?.id, currentUser?.role, currentUser?.plantId, currentUser?.siteName]);

  /**
   * 로컬 스토리지 데이터 적재 루틴 (초기 렌더링용 임시 lightweight cache 적재 및 full state 보존 병합)
   */
  const loadInspectionsFromStorage = () => {
    logFunctionCall('loadInspectionsFromStorage');
    const stored = localStorage.getItem(APP_CONFIG.STORAGE_KEYS.INPECTIONS);
    if (stored) {
      try {
        const list = JSON.parse(stored) as (InspectionRecord & { __isLightweight?: boolean; __source?: string })[];
        const taggedList = list.map(r => ({
          ...r,
          __isLightweight: true,
          __source: 'list-cache'
        }));
        // 점검일자 최신 순 우선 정렬 제공
        taggedList.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
        
        setInspections(prev => {
          // 이미 메모리에 full record가 있는 경우, lightweight cache로 full record를 덮어쓰지 않고 병합
          if (prev && prev.length > 0) {
            const prevMap = new Map(prev.map(p => [p.id, p]));
            return taggedList.map(item => {
              const existing = prevMap.get(item.id);
              if (existing && !isLightweightRecord(existing)) {
                return existing;
              }
              return item;
            });
          }
          return taggedList;
        });
      } catch (e) {
        console.error('Failed to parse persistent inspections storage', e);
      }
    }
  };

  /**
   * 신규 또는 수정된 점검 이력 레코드 스토리지 동기화 저장 (온오프라인 일원화 지원)
   * 개선요청서 화면(ACTION_PLAN)에서 호출 시 화면 이동을 방지하고 상태를 보존합니다.
   * 실시간 자동 저장(isAutoSave) 시에도 화면 이동을 차단합니다.
   * @param {InspectionRecord} record - 저장 및 동기화할 안전보건 점검 기록 데이터 객체
   * @param {boolean} [isAutoSave=false] - 실시간 실지 자동 저장 여부
   */
  /**
   * 신규 또는 수정된 점검 이력 레코드 스토리지 동기화 저장 (온오프라인 일원화 지원)
   * 개선요청서 화면(ACTION_PLAN)에서 호출 시 화면 이동을 방지하고 상태를 보존합니다.
   * 실시간 자동 저장(isAutoSave) 시에도 화면 이동을 차단합니다.
   * @param {InspectionRecord} record - 저장 및 동기화할 안전보건 점검 기록 데이터 객체
   * @param {boolean} [isAutoSave=false] - 실시간 실지 자동 저장 여부
   */
  const handleSaveInspection = async (
    record: InspectionRecord,
    saveMode: 'manual-save' | 'draft-save-and-exit' | 'final-submit' | boolean = false,
    forceAlert = false,
    preserveScreen = false
  ) => {
    // 호환성 바인딩 및 타입 노멀라이즈
    const isAutoSave = saveMode === true; // 레거시 지원용
    const modeStr = typeof saveMode === 'string' ? saveMode : (isAutoSave ? 'auto-save' : 'manual-save');
    const isFinalSubmit = modeStr === 'final-submit';
    const isStay = modeStr === 'manual-save' || preserveScreen;

    logFunctionCall('handleSaveInspection', {
      recordId: record.id,
      status: record.status,
      currentScreen: activeScreen,
      saveMode,
      forceAlert,
      preserveScreen,
      isFinalSubmit,
      isStay
    });
    
    // 14. 데이터 저장 메타 데이터 패킹
    const timestampStr = new Date().toISOString();
    const enrichedRecord: InspectionRecord = {
      ...record,
      createdAt: record.createdAt || timestampStr,
      updatedAt: timestampStr,
      createdBy: record.createdBy || currentUser?.id || 'anonymous',
      updatedBy: currentUser?.id || 'anonymous',
      siteId: record.workplaceId || '',
      siteName: record.workplaceName || '',
    };

    // 1. 공통 권한 가드 체크
    if (currentUser) {
      // (1) 보안 권한 예방 차단 가드 (현장 운영자는 본인 공장 점검 기록만 추가/편집 가능)
      if (!canUserSyncInspection(currentUser, enrichedRecord)) {
        alert("본인 소속 이외 사업장의 점검 기록을 추가 또는 편집할 권한이 없습니다.");
        return {
          firestoreSuccess: false,
          firestorePermissionDenied: true,
          firestoreErrorMsg: "이 사업장 점검기록을 클라우드에 업로드할 권한이 없습니다."
        };
      }
      
      // (2) 저장 권한 검사 (canSave 공통 유틸 활용)
      if (!isAutoSave && !canSave(currentUser)) {
        alert("저장 권한이 없습니다. 관리자에게 문의해 주세요.");
        return {
          firestoreSuccess: false,
          firestorePermissionDenied: true,
          firestoreErrorMsg: "저장 권한이 없습니다. 관리자에게 문의해 주세요."
        };
      }
    }

    let finalSyncedValue = false;
    let firestoreSuccess = false;
    let firestorePermissionDenied = false;
    let firestoreErrorMsg = "";
    let isPayloadTooLarge = false;
    let summarySyncFailed = false;

    // (1) 클라우드 파이어스토어 원격 DB 직접 저장 시도 (오류 발생 시 로컬 세이브로 우회 전향)
    if (user || currentUser) {
      try {
        // Auto Sync Service를 사용한 클라우드 업로드 시도 (900KB 검진 포함)
        const syncResult = await saveInspectionAutoSync(db, enrichedRecord, currentUser!);
        firestoreSuccess = syncResult.firestoreSuccess;
        firestorePermissionDenied = syncResult.firestorePermissionDenied;
        firestoreErrorMsg = syncResult.firestoreErrorMsg;
        isPayloadTooLarge = syncResult.isPayloadTooLarge || false;
        summarySyncFailed = (syncResult as any).summarySyncFailed || false;

        if (firestoreSuccess) {
          finalSyncedValue = true;
          logEvent('FIREBASE', `Pushed enriched synced inspection doc to cloud: ${enrichedRecord.id}`);
        } else if (isPayloadTooLarge) {
          logEvent('FIREBASE_BYPASS', `Bypassed cloud syncing due to excessive document size: ${enrichedRecord.id}`);
        }
      } catch (error: any) {
        // 원본 에러 개발자 모니터링 출력 보존 (실패 시에도 프로세스 정지 방지)
        console.error('Firestore Inspection Save Raw Error (Local cache will be updated):', error);
        logEvent('FIREBASE_ERROR', `Fallen back to local cache storage because of Firestore write error: ${error.message}`);
        firestoreErrorMsg = error.message || String(error);
        if (error.code === 'permission-denied' || error.message?.includes('permission') || error.message?.includes('insufficient')) {
          firestorePermissionDenied = true;
        }
        if (isQuotaExceededError(error)) {
          setQuotaExceeded('write', error);
          setIsQuotaExceeded(true);
        }
      }
    }

    try {
      // (2) 로컬 캐시 하이드레이션 (원격 실패하더라도 로컬은 절대 정상 저장되도록 보장)
      const recordToSave = {
        ...enrichedRecord,
        isSynced: finalSyncedValue,
        isLightweight: false,
        hasFullData: true
      };
      const syncStatusVal = recordToSave.status === '완료' ? 'pending_submit_sync' : 'waiting';
      
      // IndexedDB에 전체 데이터 저장
      await saveFullRecordToIndexedDB(recordToSave, syncStatusVal);
      console.log(`[App.tsx IndexedDB 저장 성공] ID: ${recordToSave.id}`);

      // 1) safety_guardians_inspection_draft_index 갱신
      const indexKey = 'safety_guardians_inspection_draft_index';
      const storedIndex = localStorage.getItem(indexKey) || '[]';
      let indexList: any[] = [];
      try {
        indexList = JSON.parse(storedIndex);
        if (!Array.isArray(indexList)) indexList = [];
      } catch (_) {
        indexList = [];
      }

      const metaItem = {
        draftId: recordToSave.id,
        inspectionId: recordToSave.id,
        workplaceId: recordToSave.workplaceId,
        workplaceName: recordToSave.workplaceName,
        periodId: recordToSave.quarter,
        periodName: recordToSave.quarter,
        inspectionDate: recordToSave.date,
        userEmail: currentUser?.email || 'anonymous',
        status: recordToSave.status,
        saveSource: 'indexeddb',
        syncStatus: syncStatusVal,
        updatedAt: new Date().toISOString(),
        completedCount: recordToSave.completedCount,
        unenteredCount: recordToSave.unenteredCount,
        totalCount: recordToSave.totalCount,
        finalScore: recordToSave.finalScore,
        finalGrade: recordToSave.finalGrade,
        inspectorPrimary: recordToSave.inspectorPrimary,
        inspectorSecondary: recordToSave.inspectorSecondary,
        inspectorTeamLeader: recordToSave.inspectorTeamLeader
      };

      const idxMeta = indexList.findIndex(r => r.draftId === recordToSave.id);
      if (idxMeta !== -1) {
        indexList[idxMeta] = metaItem;
      } else {
        indexList.push(metaItem);
      }
      localStorage.setItem(indexKey, JSON.stringify(indexList));

      // 2) APP_CONFIG.STORAGE_KEYS.INPECTIONS (safety_guardians_inspections)를 라이트웨이트 레코드로 저장
      const stored = localStorage.getItem(APP_CONFIG.STORAGE_KEYS.INPECTIONS) || '[]';
      let list = JSON.parse(stored) as any[];
      
      const lightweightRecord = {
        ...recordToSave,
        isLightweight: true,
        hasFullData: false,
        items: undefined,
        checklistSnapshot: undefined,
        answers: undefined,
        photos: recordToSave.photos ? recordToSave.photos.map((p: any) => p.photoId || p) : [],
        signatures: undefined
      };

      const idx = list.findIndex(r => r.id === lightweightRecord.id);
      if (idx !== -1) {
        list[idx] = lightweightRecord;
        logEvent('UPDATE', `Updated lightweight inspection ID: ${lightweightRecord.id}`);
      } else {
        list.push(lightweightRecord);
        logEvent('CREATE', `Created lightweight inspection ID: ${lightweightRecord.id}`);
      }

      // 기존 리스트 전체를 완벽히 가볍게 정제하여 대용량 잔여물이 없도록 조치
      const sanitizedList = sanitizeInspectionListForLocalStorage(list);

      try {
        localStorage.setItem(APP_CONFIG.STORAGE_KEYS.INPECTIONS, JSON.stringify(sanitizedList));
      } catch (quotaErr) {
        console.error('[LOCALSTORAGE_QUOTA_EXCEEDED] handleSaveInspection cached list write failed due to quota limit:', quotaErr);
      }
      
      // 개선조치 자동 동기화 기능 트리거 (기존 'final-submit' 제한을 해제하여 임시저장/수정저장 등 모든 저장 시점에 즉각 개선조치 항목과 완벽 싱크 수행)
      try {
        await syncImprovementActionsFromInspection(db, enrichedRecord, currentUser?.id || 'anonymous');
        logEvent('IMPROVEMENT_SYNC_TRIGGERED', `Automatically synchronized improvement actions for inspection: ${enrichedRecord.id}`);
      } catch (genErr) {
        console.error('Failed to trigger improvement action synchronization:', genErr);
      }

      // 점검계획 수립 문서(inspection_schedules) 상태 실시간 자동 연동 갱신 (요구사항 4, 12, 13)
      try {
        console.log(`[INSPECTION_FINALIZE_SAVED] Field inspection record saved: ${enrichedRecord.id}, status: ${enrichedRecord.status}`);
        const planSyncResult = await syncScheduleStatusFromInspection(db, enrichedRecord, currentUser?.email);
        if (planSyncResult.success) {
          console.log(`[INSPECTION_PLAN_SYNCED] Connected inspection plan updated successfully: ${planSyncResult.syncedPlanId}`);
        } else {
          console.warn(`[INSPECTION_PLAN_SYNC_FAILED] Failed to sync connected plan: ${planSyncResult.errorMsg}`);
        }
        console.log(`[DASHBOARD_RECALCULATED] Dashboard and scheduler states updated for workplace: ${enrichedRecord.workplaceName}, quarter: ${enrichedRecord.quarter}`);
      } catch (planErr) {
        console.error('[INSPECTION_PLAN_SYNC_FAILED] Error syncing connected schedule document:', planErr);
      }
      
      // 세부 메모리 적재 및 목록 리턴 (저장한 full record를 상태에 보존하여 다른 사업장의 full record도 유지)
      setInspections(prev => {
        const exists = prev.some(x => x.id === enrichedRecord.id);
        if (exists) {
          return prev.map(x => (x.id === enrichedRecord.id ? enrichedRecord : x));
        }
        return [enrichedRecord, ...prev];
      });

      // (3) 저장 완료 문구 표시 (비전형적 alert 노출 및 전역 토스트 출력)
      if (!isAutoSave && !isStay && forceAlert) {
        const isCompleted = enrichedRecord.status === '완료';
        let toastMsg = isCompleted 
          ? "안전보건 점검표가 최종완료되었으며 목록에 정식 반영되었습니다!"
          : "안전보건 점검 내용이 성공적으로 저장되었습니다.";
        
        if (isPayloadTooLarge) {
          toastMsg = "로컬 저장은 완료되었습니다. 클라우드 저장은 데이터 용량이 커서 보류되었습니다.";
        } else if (summarySyncFailed) {
          toastMsg = "점검 원본은 정상 저장되었습니다. 점검 목록 요약 동기화에 실패했습니다. (목록 새로고침 필요)";
        } else if (firestoreSuccess) {
          toastMsg = "저장 완료 / 다른 PC에서도 확인 가능";
        } else {
          toastMsg = "로컬 저장 완료 / 클라우드 반영 대기";
        }

        showGlobalToast(toastMsg, summarySyncFailed ? 'warning' : 'success');
        
        if (isCompleted) {
          try {
            if (isPayloadTooLarge) {
              alert("로컬 저장은 완료되었습니다.\n클라우드 저장은 데이터 용량이 커서 보류되었습니다.\n사진 저장소 구조 개선 후 다른 PC 동기화가 가능합니다.");
            } else if (summarySyncFailed) {
              alert("점검 원본은 클라우드에 정상 저장되었습니다.\n다만 점검 목록 요약 동기화에 실패했습니다.\n클라우드 새로고침 또는 재동기화를 시도해 주세요.");
            } else if (firestoreSuccess) {
              alert("최종 완료 처리되어 클라우드에 성공적으로 등록되었습니다. (다른 PC에서도 확인 가능)");
            } else {
              alert("로컬 저장은 완료되었으나 클라우드 반영 대기 상태입니다.");
            }
          } catch (_) {}
        }
      }
      
      // 저장 완료 후, 화면 이탈 처리 분기 조정 (이탈 모드 'draft-save-and-exit' 또는 'final-submit'인 경우에만 화면 이동 단행 - 요구사항 5 만족)
      if (!isStay && activeScreen !== 'ACTION_PLAN') {
        navigateToScreen('LIST');
        setEditRecordId(null);
      }

      return {
        firestoreSuccess,
        firestorePermissionDenied,
        firestoreErrorMsg
      };
    } catch (e: any) {
      console.error('Failed to insert/update safety audit record to storage', e);
      return {
        firestoreSuccess: false,
        firestorePermissionDenied: e?.code === 'permission-denied' || e?.message?.includes('permission') || e?.message?.includes('insufficient'),
        firestoreErrorMsg: e?.message || String(e)
      };
    }
  };

  /**
   * 점검 이력 소거 (온오프라인 일원화 지원)
   *             삭제 시 관련 초안(draft), checklist answers, signatures, attachments, score/result 등의 데이터가 
   *             해당 점검 레코드 내에 통합 보관되어 영구 소거되며, 별도의 로컬스토리지 초안 데이터 역시 소거 처리합니다.
   *             삭제 후 목록이 비어 있더라도 기본 샘플이 자동 재생성되지 않도록 안전 플래그를 설정하고, 
   *             레이스 컨디션 방지를 위해 로컬 상태를 우선적으로 소거 및 커밋합니다.
   * 
   * @param {string} id - 삭제할 점검 결과 고유 일련번호
   */
  const handleDeleteInspection = async (id: string) => {
    logFunctionCall('handleDeleteInspection', { id });
    
    // (1) 보안 차단 가드 (점검기록 삭제는 최고 관리자 전용 권한)
    if (currentUser?.role !== 'admin') {
      alert("점검 결과 기록 제거는 최고 관리자(admin) 권한으로만 조작 가능합니다.");
      return;
    }

    const confirmResult = window.confirm("정말로 해당 점검 결과를 삭제하시겠습니까? 관련 모든 서명 및 첨부파일 데이터가 영구히 소거됩니다.");
    if (!confirmResult) {
      logEvent('DELETE_CANCEL', `User cancelled deletion of inspection ID: ${id}`);
      return;
    }

    try {
      const stored = localStorage.getItem(APP_CONFIG.STORAGE_KEYS.INPECTIONS) || '[]';
      const list = JSON.parse(stored) as InspectionRecord[];
      const recordToDelete = list.find(r => r.id === id);
      
      // (2) 로컬 스토리지에 즉시 반영 (선제 반영을 통해 Firestore snapshot 레이스 컨디션 차단)
      const filtered = list.filter(r => r.id !== id);
      try {
        localStorage.setItem(APP_CONFIG.STORAGE_KEYS.INPECTIONS, JSON.stringify(filtered));
      } catch (quotaErr) {
        console.error('[LOCALSTORAGE_QUOTA_EXCEEDED] Deletion write failed:', quotaErr);
      }
      setInspections(prev => prev.filter(r => r.id !== id));
      
      // 혹시라도 이전에 시드 생성 완료 플래그가 없었다면 설정하여, 목록이 0개가 되었을 때 재생성을 원천 차단
      localStorage.setItem('inspection_seed_completed', 'true');

      // (3) 연결된 임시 저장 초안(draft) 삭제
      if (recordToDelete) {
        const { workplaceId, date } = recordToDelete;
        const keysToRemove: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (key && key.startsWith('inspection_draft_') && (key.includes(`_${workplaceId}_${date}_`) || key.includes(`_${workplaceId}_${date}`))) {
            keysToRemove.push(key);
          }
        }
        keysToRemove.forEach(key => {
          localStorage.removeItem(key);
          logEvent('DRAFT_CLEAR', `Cleared draft key upon record deletion: ${key}`);
        });
      }

      // (4) 클라우드 파이어스토어 노드 삭제 수행
      if (user || currentUser) {
        try {
          await runWithTimeout(deleteDoc(doc(db, 'inspections', id)), 10000);
          try {
            await deleteDoc(doc(db, 'inspection_summaries', id));
          } catch (_) {}
          invalidateInspectionSummariesCache();
          logEvent('FIREBASE', `Removed synced inspection doc & summary from cloud: ${id}`);
        } catch (error: any) {
          console.error('Firestore Deletion Raw Error (Local cache was still updated):', error);
          const isQuotaError = isQuotaExceededError(error);

          if (isQuotaError) {
            logEvent('INSPECTION_DELETE_QUOTA_BYPASS', 'Firestore quota exceeded during inspection deletion, fallback to local cache removal.');
            setIsQuotaExceeded(true);
          } else {
            if (error.message?.includes('permission') || error.message?.includes('Permission')) {
              alert("원격 삭제 권한이 없습니다. 로컬 상태만 소거되었습니다.");
            } else {
              alert("원격 데이터베이스 삭제에 실패했습니다. 다음 진입 시 로컬과 원격이 재동화될 수 있습니다.");
            }
          }
        }
      }

      logEvent('DELETE', `Successfully erased inspection ID: ${id}`);
      alert("삭제되었습니다.");
    } catch (e) {
      console.error('Failed to delete inspection from persistence', e);
    }
  };

  /**
   * 수정 전용 화면 전이
   */
  const handleEditInspectionField = (id: string) => {
    logFunctionCall('handleEditInspectionField', { id });
    if (currentUser?.role === 'site') {
      const record = inspections.find(r => r.id === id);
      if (record && record.workplaceName !== currentUser.siteName) {
        alert("본인 소속 이외 사업장의 점검 기록은 조회할 수 없습니다.");
        return;
      }
    }
    setEditRecordId(id);
    navigateToScreen('INPUT');
  };

  /**
   * 신규 폼 발족 클로저
   */
  const handleTriggerNewInspection = () => {
    logFunctionCall('handleTriggerNewInspection');
    if (currentUser?.role === 'site') {
      alert("사업장 사용자는 신규 점검을 생성할 권한이 없습니다.");
      return;
    }
    setEditRecordId(null);
    navigateToScreen('INPUT');
  };

  // 기포팅된 점검 목록 중 로그인 유저의 직역 범위에 맞게 분할 여과
  const visibleInspections = useMemo(() => {
    logFunctionCall('App.useMemo[visibleInspections]', { currentUser: currentUser?.id });
    const safeInspections = Array.isArray(inspections) ? inspections : [];
    if (currentUser?.role === 'site' && currentUser?.siteName) {
      return safeInspections.filter(item => item && item.workplaceName === currentUser.siteName);
    }
    return safeInspections;
  }, [inspections, currentUser]);

  // [Browser History 동기화] 브라우저 뒤로가기 / 앞으로가기 (popstate) 안전 핸들러
  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      const pathname = window.location.pathname;
      logFunctionCall('App.handlePopState', { pathname, state: event.state });

      // 미로그인 상태에서 뒤로가기 발생 시 기본 루트로 정규화
      if (!currentUser) {
        window.history.replaceState(null, '', '/');
        return;
      }

      // pathname으로부터 screen 역추출 및 권한 유효성 검사
      const pathScreen = getScreenFromPath(pathname);
      const validScreen = getValidScreenForUser(pathScreen, currentUser);
      const validPath = getRoutePath(validScreen);

      // 만약 비인가 경로(비관리자가 관리자 URL로 뒤로가기 등)이거나 비정상 URL인 경우 즉시 교정
      if (normalizePath(pathname) !== validPath) {
        window.history.replaceState({ screen: validScreen }, '', validPath);
      }

      // popstate 이벤트 처리 중에는 history.pushState를 중복 호출하지 않음
      navigateToScreen(validScreen, { skipHistory: true });

      // 열려있던 모달 등이 있다면 닫아 화면 상태를 클린하게 복원
      setSelectedReport(null);
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, [currentUser, navigateToScreen]);

  // [URL 정규화 가드] 현재 activeScreen과 브라우저 URL 경로 일치 보장
  useEffect(() => {
    if (!currentUser) return;

    const currentPath = normalizePath(window.location.pathname);
    const targetPath = getRoutePath(activeScreen);

    if (currentPath !== targetPath) {
      window.history.replaceState({ screen: activeScreen }, '', targetPath);
    }
  }, [currentUser, activeScreen]);

  // 스크린 차단 안전 가드 (비관리자 계정의 관리자 전용 화면 접근 차단)
  useEffect(() => {
    if (currentUser && !isUserAdmin(currentUser)) {
      if (isAdminOnlyScreen(activeScreen)) {
        logEvent('SECURITY_UNAUTHORIZED', `Blocked unauthorized access attempt to screen [${activeScreen}] from user [${currentUser.id}]`);
        navigateToScreen('LIST', { replace: true });
      }
    }
  }, [activeScreen, currentUser, navigateToScreen]);

  // ----------------------------------------------------
  // 상단 네비게이션 가로형 메뉴 스키마 정의 (가로형 개편용)
  // ----------------------------------------------------
  // Counts are read-only, scoped to the authenticated user, and never used to grant permissions.
  const [monthlyDestination,setMonthlyDestination] = useState<{workplaceId:string;year:number;templateId:string;month:number}|null>(null);
  const alertSiteId = currentUser && user && user.uid === currentUser.authUid && authReady && !isQuotaExceeded ? (currentUser.role==='site' && (canManageMonthlyApproval(currentUser,monthlyChecklistSite(currentUser)) || normalizeMonthlyAlertRole(currentUser.safetyDutyRole)==='safetyHealthManager') ? monthlyChecklistSite(currentUser) : (isMonthlyNamedAdmin(currentUser,'admin') || isMonthlyNamedAdmin(currentUser,'admin01')) ? (WORKPLACES.find(w=>isMonthlyHeadOffice(w.id))?.id || '') : '') : '';
  const [sidebarCounts, setSidebarCounts] = useState<{identity:string; monthly?:number; improvement?:number}>({identity:''});
  const sidebarCountRefresh = React.useRef<{key:string; time:number}>({key:'',time:0});
  const previousCountScreen = React.useRef<string>('');
  useEffect(() => {
    if (!currentUser || !user || user.uid !== currentUser.authUid || !authReady || isQuotaExceeded || !sidebarIdentity) {
      setSidebarCounts({identity:''});
      return;
    }
    let active = true;
    const identity = sidebarIdentity;
    const countKey = identity + ':' + user.uid;
    const previous = previousCountScreen.current;
    previousCountScreen.current = activeScreen;
    const refresh = async (force = false) => {
      if (!active || auth.currentUser?.uid !== user.uid) return;
      const now = Date.now();
      if (!force && sidebarCountRefresh.current.key === countKey && now - sidebarCountRefresh.current.time < 60000) return;
      sidebarCountRefresh.current = {key:countKey,time:now};
      // No broad annual query for ordinary site users or admins with no approval assignment.
      const ids = currentUser.role === 'site'
        ? [monthlyChecklistSite(currentUser)].filter(id => id && canManageMonthlyApproval(currentUser,id))
        : WORKPLACES.filter(w => canManageMonthlyApproval(currentUser,w.id)).map(w => w.id);
      const year = new Date().getFullYear();
      const monthly = ids.length ? Promise.all(ids.map(id => fetchMonthlyPendingApprovals(year,id)))
        .then(results => results.flat().filter(r => canManageMonthlyApproval(currentUser,r.workplaceId)).length) : Promise.resolve(undefined);
      const scope = resolveImprovementActionScope(currentUser);
      const improvement = scope === 'workplace_unassigned' ? Promise.resolve(undefined) :
        syncActionsFromRemote(db,false,scope).then(actions => {
          if (getLastActionsSyncError(scope)) return undefined;
          return getValidImprovementActions(actions).filter(a => !isActionCompleted(a)).length;
        });
      const [m,i] = await Promise.allSettled([monthly,improvement]);
      if (!active || auth.currentUser?.uid !== user.uid) return;
      setSidebarCounts({identity, monthly:m.status==='fulfilled'?m.value:undefined, improvement:i.status==='fulfilled'?i.value:undefined});
    };
    // Invalidate the count after visiting a work screen; use a short throttle otherwise.
    const workScreens = ['MONTHLY_CHECKLIST','IMPROVEMENT_ACTIONS','ACTION_PLAN','INPUT'];
    if (sidebarCountRefresh.current.key !== countKey) setSidebarCounts({identity});
    const force = previous !== activeScreen && workScreens.includes(previous);
    const timer = window.setTimeout(() => void refresh(force), 800);
    const onFocus = () => { void refresh(false); };
    window.addEventListener('focus',onFocus);
    return () => {active=false; window.clearTimeout(timer); window.removeEventListener('focus',onFocus);};
  }, [sidebarIdentity, user?.uid, authReady, isQuotaExceeded, activeScreen, currentUser]);

  // ─── 안전보건캘린더 연동 ───────────────────────────────────────────
  /** 알림센터·푸시 알림에서 특정 일정 열기 (로그인 후에도 유지되도록 sessionStorage 경유) */
  const openCalendarItem = useCallback((key: string, date: string) => {
    try { sessionStorage.setItem('sg_calendar_deeplink', JSON.stringify({ item: key, date, at: Date.now() })); } catch { /* ignore */ }
    navigateToScreen('SAFETY_CALENDAR');
    window.dispatchEvent(new CustomEvent('sg-calendar-open'));
  }, [navigateToScreen]);

  /** 자동 연동 일정의 「원본 업무 바로가기」 */
  const openCalendarSource = useCallback((item: SafetyCalendarItem) => {
    logFunctionCall('openCalendarSource', { sourceType: item.sourceType, sourceId: item.sourceId });
    if (item.sourceType === 'monthly_checklist' && item.sourceId) {
      const year = Number(item.startDate.slice(0, 4));
      const month = Number(item.startDate.slice(5, 7));
      setMonthlyDestination(item.siteId ? { workplaceId: item.siteId, year, templateId: '', month } : null);
    }
    navigateToScreen((item.sourceScreen || 'SAFETY_CALENDAR') as AppScreen);
  }, [navigateToScreen]);

  // 로그인 후 이 기기의 푸시 등록 갱신 (계정 변경 시 이전 사용자 토큰 폐기 포함)
  useEffect(() => {
    if (!currentUser?.id || !user?.uid || !authReady) return;
    refreshPushRegistration(String((currentUser as any).accountId || currentUser.id)).catch(e => console.warn('[SAFETY_CALENDAR_PUSH_REFRESH]', e));
  }, [currentUser?.id, user?.uid, authReady]);

  // 앱이 열려 있을 때 푸시 알림 클릭 → 서비스워커 메시지로 해당 일정 열기
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type !== 'SG_CALENDAR_OPEN' || typeof event.data.url !== 'string') return;
      try {
        const url = new URL(event.data.url, window.location.origin);
        if (url.origin !== window.location.origin) return;
        openCalendarItem(url.searchParams.get('item') || '', url.searchParams.get('date') || '');
      } catch { /* ignore */ }
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [openCalendarItem]);

  const navigationMenus = useMemo(() => {
    logFunctionCall('App.useMemo[navigationMenus]', { role: currentUser?.role, isAdmin: isUserAdmin(currentUser) });
    const allMenus = [
      {
        id: 'NOTICE_MANAGEMENT',
        label: '공지사항',
        icon: Megaphone,
        adminOnly: false,
        ariaLabel: '공지사항',
        onClick: () => { logFunctionCall('navToNoticeManagement'); navigateToScreen('NOTICE_MANAGEMENT'); }
      },
      {
        id: 'SAFETY_CALENDAR',
        label: '안전보건캘린더',
        icon: CalendarDays,
        adminOnly: false,
        ariaLabel: '안전보건캘린더',
        onClick: () => { logFunctionCall('navToSafetyCalendar'); navigateToScreen('SAFETY_CALENDAR'); }
      },
      {
        id: 'MAP',
        label: '전국 사업장 상황판',
        icon: MapPin,
        adminOnly: true,
        onClick: () => { logFunctionCall('navToMap'); navigateToScreen('MAP'); }
      },
      {
        id: 'DASHBOARD',
        label: '집계 대시보드',
        icon: BarChart3,
        adminOnly: true,
        onClick: () => { logFunctionCall('navToDash'); navigateToScreen('DASHBOARD'); }
      },
      {
        id: 'EXECUTIVE_DASHBOARD',
        label: '경영진 대시보드',
        icon: ShieldAlert,
        adminOnly: false,
        onClick: () => { logFunctionCall('navToExecutiveDashboard'); navigateToScreen('EXECUTIVE_DASHBOARD'); }
      },
      {
        id: 'EXECUTIVE_QUARTERLY_REPORT',
        label: '분기 점검결과 보고서',
        icon: FileText,
        adminOnly: true,
        onClick: () => { 
          if (!isUserAdmin(currentUser)) {
            navigateToScreen('LIST');
            return;
          }
          logFunctionCall('navToExecutiveQuarterlyReport'); 
          navigateToScreen('EXECUTIVE_QUARTERLY_REPORT'); 
        }
      },
      {
        id: 'WORKPLACE_STATUS',
        label: currentUser?.role === 'site' ? '내 사업장 현황' : '사업장 현황',
        icon: Building,
        adminOnly: false,
        onClick: () => { logFunctionCall('navToWorkplaceStatus'); navigateToScreen('WORKPLACE_STATUS'); }
      },
      {
        id: 'MONTHLY_CHECKLIST',
        label: '월별 점검표',
        badge: sidebarCounts.identity === sidebarIdentity ? sidebarCounts.monthly : undefined,
        icon: Calendar,
        adminOnly: false,
        onClick: () => { logFunctionCall('navToMonthlyChecklist'); setMonthlyDestination(null); navigateToScreen('MONTHLY_CHECKLIST'); }
      },
      {
        id: 'SELF_INSPECTION',
        label: '사업장 자체점검',
        icon: CheckSquare,
        adminOnly: false,
        onClick: () => { logFunctionCall('navToSelfInspection'); navigateToScreen('SELF_INSPECTION'); }
      },
      {
        id: 'SAFETY_DAILY_LOG',
        label: '업무일지 관리',
        icon: FileText,
        adminOnly: false,
        onClick: () => { logFunctionCall('navToSafetyDailyLog'); navigateToScreen('SAFETY_DAILY_LOG'); }
      },
      {
        id: 'SCHEDULER',
        label: '일정수립 및 마감',
        icon: Calendar,
        adminOnly: false,
        onClick: () => { logFunctionCall('navToScheduler'); navigateToScreen('SCHEDULER'); }
      },
      {
        id: 'TEMPLATE',
        label: '문항 관리',
        icon: Layers,
        adminOnly: true,
        onClick: () => { logFunctionCall('navToTemp'); navigateToScreen('TEMPLATE'); }
      },
      {
        id: 'INPUT',
        label: '현장 점검기록',
        icon: Notebook,
        adminOnly: false,
        onClick: () => { logFunctionCall('navToInput'); handleTriggerNewInspection(); }
      },
      {
        id: 'LIST',
        label: currentUser?.role === 'site' ? '내 사업장 점검결과' : '체크리스트 대장',
        icon: ListFilter,
        adminOnly: false,
        onClick: () => { logFunctionCall('navToList'); navigateToScreen('LIST'); }
      },
      {
        id: 'ACTION_PLAN',
        label: '개선요청서',
        icon: FileSpreadsheet,
        adminOnly: false,
        onClick: () => { logFunctionCall('navToActionPlan'); navigateToScreen('ACTION_PLAN'); }
      },
      {
        id: 'IMPROVEMENT_ACTIONS',
        label: '개선조치 관리',
        badge: sidebarCounts.identity === sidebarIdentity ? sidebarCounts.improvement : undefined,
        icon: CheckSquare,
        adminOnly: false,
        onClick: () => { logFunctionCall('navToImprovementActions'); navigateToScreen('IMPROVEMENT_ACTIONS'); }
      },
      {
        id: 'IMPROVEMENT_REPORT',
        label: '개선조치 경영진 보고서',
        icon: FileSpreadsheet,
        adminOnly: false,
        onClick: () => { logFunctionCall('navToImprovementReport'); navigateToScreen('IMPROVEMENT_REPORT'); }
      },
      {
        id: 'RECURRING_ISSUES',
        label: '고질적 반복미흡 분석',
        icon: TrendingUp,
        adminOnly: false,
        onClick: () => { logFunctionCall('navToRecurringIssues'); navigateToScreen('RECURRING_ISSUES'); }
      },
      {
        id: 'CHECKLIST_VERSION_MANAGER',
        label: '문항 버전관리',
        icon: Sparkles,
        adminOnly: false,
        onClick: () => { logFunctionCall('navToChecklistVersionManager'); navigateToScreen('CHECKLIST_VERSION_MANAGER'); }
      },
      {
        id: 'USER_MANAGEMENT',
        label: '사용자 관리',
        icon: Lock,
        adminOnly: true,
        onClick: () => { logFunctionCall('navToUsers'); navigateToScreen('USER_MANAGEMENT'); }
      },
      {
        id: 'COMPANY_SETTINGS',
        label: '회사 정보 설정',
        icon: Building2,
        adminOnly: true,
        onClick: () => { logFunctionCall('navToCompanySettings'); navigateToScreen('COMPANY_SETTINGS'); }
      },
      {
        id: 'FIREBASE_MANAGEMENT',
        label: 'Firebase 데이터 관리',
        icon: Database,
        adminOnly: true,
        onClick: () => { logFunctionCall('navToFirebaseMgmt'); navigateToScreen('FIREBASE_MANAGEMENT'); }
      },
      {
        id: 'INTEGRITY_CENTER',
        label: '데이터 정합성 진단·복구',
        icon: Stethoscope,
        adminOnly: true,
        onClick: () => { logFunctionCall('navToIntegrityCenter'); navigateToScreen('INTEGRITY_CENTER'); }
      },
      {
        id: 'STORAGE_MANAGEMENT',
        label: '캐시 및 저장공간 관리',
        icon: HardDrive,
        adminOnly: true,
        onClick: () => { logFunctionCall('navToStorageMgmt'); navigateToScreen('STORAGE_MANAGEMENT'); }
      }
    ];

    return allMenus.filter(m => !m.adminOnly || isUserAdmin(currentUser));
  }, [currentUser, handleTriggerNewInspection, navigateToScreen, sidebarCounts, sidebarIdentity]);

  if (membershipPicker) {
    return <main className="min-h-screen bg-slate-100 flex items-center justify-center p-4">
      <section className="w-full max-w-md rounded-3xl bg-white p-6 shadow-lg space-y-4">
        <h1 className="text-lg font-black text-slate-900">SAFETY GUARDIANS</h1>
        <p className="text-sm font-bold text-emerald-700">Google 인증 완료 · {membershipPicker.name}</p>
        <p className="text-sm text-slate-600">접속할 사업장을 선택해 주세요.</p>
        {membershipPicker.options.map(o => <button key={o.siteId} type="button"
          onClick={() => membershipChoiceRef.current?.(o.siteId)}
          className="w-full text-left border border-indigo-200 rounded-xl p-4 hover:bg-indigo-50">
          <span className="block font-black text-indigo-900">{o.siteName} {o.primary ? '· 주 사업장' : '· 겸직'}</span>
          <span className="text-xs text-slate-600">{MEMBERSHIP_ROLES.find(r => r.value === o.role)?.label}</span>
        </button>)}
        <button type="button" className="text-xs text-slate-500 underline" onClick={() => { membershipChoiceRef.current?.(null); void handleLogout(); }}>다른 계정으로 로그인</button>
      </section>
    </main>;
  }

  // 인증 정보를 트래킹/검색하는 로딩 상태 렌더링 (인체공학적 디스플레이)
  if (authLoading) {
    return (
      <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-slate-900 text-white p-6" id="auth-loading-screen">
        <div className="relative w-20 h-20 mb-6">
          <div className="absolute inset-0 rounded-full border-4 border-indigo-500/20"></div>
          <div className="absolute inset-0 rounded-full border-4 border-indigo-500 border-t-transparent animate-spin"></div>
        </div>
        <h2 className="text-lg font-black tracking-tight mb-2 text-indigo-200">SAFETY GUARDIANS</h2>
        <p className="text-xs text-slate-400 font-semibold animate-pulse">시스템 접속 정보를 확인하는 중입니다...</p>
      </div>
    );
  }

  // 로그인 상태가 아닐 경우 로그인 스크린 렌더링 강제 (보안 우회 철폐)
  if (!currentUser) {
    return (
      <LoginScreen 
        googleLoginStatus={googleLoginStatus}
        googleLoginError={googleLoginError}
        onClearGoogleError={() => {
          setGoogleLoginStatus('idle');
          setGoogleLoginError(null);
        }}
        onLoginSuccess={(session) => {
          logEvent('AUTH', `Logged in successfully: ${session.id} (${session.role})`);
          
          // React 상태 및 로컬 스토리지 업데이트 수행 (새로고침 없이 SPA 전이 지원)
          persistCurrentUserSession(session);
          
          const pending = getPendingRoute();
          clearPendingRoute();
          const targetScreen = pending ? getScreenFromPath(pending) : null;
          const finalScreen = getValidScreenForUser(targetScreen, session);

          navigateToScreen(finalScreen, { replace: true });

          // 비동기 클라우드 익명 권한 개척은 백그라운드 위임하여 화면 전환 레이턴시 극단 억제
          ensureFirebaseAuth()
            .then(() => {
              // 로그인 성공 시 백그라운드로 원격 세션 부트스트랩 및 프로필 동기화 단 1회 실행
              ensureCloudBootstrapOnce(session);
              ensureUserProfileSyncedOnce(session);
            })
            .catch((e) => {
              console.error('Cloud auth setup failed on login success:', e);
            });
        }} 
      />
    );
  }

  /**
   * @function handleManualForceSync
   * @description 사용자가 명시적으로 상단 클라우드 새로고침 버튼을 누를 때만 동작하며,
   *              병렬 중복 클릭 방지 및 3초 쿨다운을 적용합니다.
   */
  const handleManualForceSync = async () => {
    logFunctionCall('handleManualForceSync');
    if (!currentUser) return;

    if (isQuotaCurrentlyExceeded()) {
      showGlobalToast('일일 할당량이 초과된 상태입니다. 로컬 캐시 모드로 안전하게 작동 중입니다.', 'warning');
      return;
    }

    const now = Date.now();
    if (isManualPullInProgressRef.current) {
      showGlobalToast('이미 새로고침 작업이 진행 중입니다.', 'info');
      return;
    }

    if (now - lastManualPullTimeRef.current < 3000) {
      const waitSeconds = Math.ceil((3000 - (now - lastManualPullTimeRef.current)) / 1000);
      showGlobalToast(`잠시 후 다시 시도해 주세요. (${waitSeconds}초 남음)`, 'info');
      return;
    }

    isManualPullInProgressRef.current = true;
    lastManualPullTimeRef.current = now;

    if (process.env.NODE_ENV !== 'production') {
      console.log('[APP_FIRESTORE_FLOW]', {
        event: 'manual-refresh-triggered',
        userId: currentUser.id,
        role: currentUser.role
      });
    }

    showGlobalToast('클라우드 점검 목록을 새로고침하는 중입니다...', 'info');
    try {
      await loadInspectionSummaries(true);
      setMapDataError(null);
      showGlobalToast('클라우드 점검 목록 새로고침 완료!', 'success');
    } catch (err: any) {
      if (isQuotaExceededError(err)) {
        setQuotaExceeded('read', err);
        setIsQuotaExceeded(true);
        showGlobalToast('일일 할당량이 초과되었습니다. 로컬 캐시 모드로 전환됩니다.', 'warning');
      } else {
        setMapDataError('사업장 현황을 불러오지 못했습니다. 네트워크 연결을 확인한 후 다시 시도해 주세요.');
        showGlobalToast('클라우드 새로고침에 실패했습니다. 네트워크 상태를 확인한 후 다시 시도해 주세요.', 'error');
      }
    } finally {
      isManualPullInProgressRef.current = false;
    }
  };

  return (
    <div className="min-h-screen bg-[#f8fafc] text-slate-900 flex flex-col font-sans antialiased transition-all duration-300">
      
      {/* 전역 토스트 성공/실패/경고 알림 배너 */}
      {globalNotification && (
        <div 
          id="global-toast-notification-banner"
          className={`fixed top-6 right-6 z-[999] w-full max-w-xs sm:max-w-md p-4 bg-white/95 backdrop-blur-md rounded-2xl shadow-2xl border flex items-start gap-3 transition-all duration-300 transform translate-y-0 scale-100 ${
            globalNotification.type === 'success' 
              ? 'border-emerald-200 shadow-emerald-500/10'
              : globalNotification.type === 'error'
              ? 'border-rose-200 shadow-rose-500/10'
              : globalNotification.type === 'warning'
              ? 'border-amber-200 shadow-amber-500/10'
              : 'border-indigo-200 shadow-indigo-500/10'
          }`}
        >
          {globalNotification.type === 'success' ? (
            <CheckCircle className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className={`w-5 h-5 shrink-0 mt-0.5 ${
              globalNotification.type === 'error' 
                ? 'text-rose-600' 
                : globalNotification.type === 'warning' 
                ? 'text-amber-500' 
                : 'text-indigo-500'
            }`} />
          )}
          <div className="flex-1 min-w-0 text-left">
            <strong className="text-[12px] font-black block mb-0.5 text-slate-800">
              {globalNotification.type === 'success' 
                ? '정상 처리 완료' 
                : globalNotification.type === 'error' 
                ? '작업 처리 오류' 
                : globalNotification.type === 'warning'
                ? '입력 확인 경고'
                : '가이드 알림'}
            </strong>
            <p className="text-[11px] font-bold text-slate-600 leading-relaxed">{globalNotification.message}</p>
          </div>
          <button 
            type="button"
            onClick={() => setGlobalNotification(null)}
            className="text-slate-400 hover:text-slate-600 p-0.5 rounded-lg hover:bg-slate-200/50 transition cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Firestore Quota Exceeded Graceful Fallback Banner */}
      {isQuotaExceeded && (
        <div 
          id="firestore-quota-exceeded-warning-banner"
          className="mx-5 mt-4 bg-amber-50 border border-amber-200 rounded-2xl p-4 flex flex-col md:flex-row items-center justify-between gap-3 shadow-xs animate-fade-in text-left max-w-7xl lg:mx-auto lg:w-[calc(100%-2.5rem)]"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <h4 className="text-xs font-black text-amber-900">클라우드 데이터베이스 사용량 한도 도달 상태 (Firestore Quota Exceeded)</h4>
              <p className="text-[11px] text-amber-700 font-medium leading-relaxed mt-1">
                오늘의 원격 데이터베이스 사용량이 일일 무료 한도에 도달했습니다. <strong>안전보건 수호자 시스템은 현재 고장보안(Fail-safe) 로컬 데이터 동기화 모드로 안전하게 가동 중입니다.</strong> 
                새로 작성하거나 수정한 모든 점검기록과 계정 정보는 사용하시는 브라우저에 안전하게 보관(IndexedDB / LocalStorage)되고 있으며, 데이터 유실 걱정 없이 오프라인 상태처럼 완벽하게 계속 점검 업무를 수행하실 수 있습니다!
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              logFunctionCall('reset_quota_warning_and_retry');
              clearQuotaExceeded();
              setIsQuotaExceeded(false);
              window.location.reload();
            }}
            className="shrink-0 text-[11px] font-black bg-amber-600 hover:bg-amber-700 active:bg-amber-800 text-white px-4 py-2 rounded-xl border border-amber-700/10 shadow-xs cursor-pointer transition-colors"
          >
            클라우드 연결 다시 시도
          </button>
        </div>
      )}

      {/* 1. 최상단 프리미엄 헤더 바는 제거하고, Sidebar 및 Shell Layout 적용 */}
      <div className="app-shell flex min-h-screen bg-slate-50 overflow-x-hidden w-full">
        <Sidebar
          key={sidebarIdentity}
          menus={navigationMenus}
          activeScreen={activeScreen}
          isNavCollapsed={isNavCollapsed}
          setIsNavCollapsed={setIsNavCollapsed}
          currentUser={currentUser}
          onAdminReauth={onAdminReauth}
          onLogout={handleLogout}
          user={user}
          signInWithGoogle={signInWithGoogle}
          onOpenInstallPrompt={() => pwaInstallState.openInstallPrompt(true)}
          isStandalone={pwaInstallState.isStandalone}
        />

        <div className={`flex-1 flex flex-col min-w-0 transition-all duration-300 ${
          isNavCollapsed ? 'lg:pl-[76px]' : 'lg:pl-[260px]'
        }`}>
          {/* 업무용 콤팩트 헤더 */}
          <header className="sticky top-0 z-40 w-full bg-white border-b border-slate-200 shadow-sm h-16 flex items-center justify-between px-4 md:px-6 shrink-0">
            {/* 왼쪽: 모바일 메뉴 토글 및 스크린 타이틀 */}
            <div className="flex items-center gap-3 min-w-0 flex-1">
              <button
                type="button"
                onClick={() => {
                  logFunctionCall('nav_collapse_toggle');
                  setIsNavCollapsed(!isNavCollapsed);
                }}
                className="lg:hidden p-2 hover:bg-slate-100 rounded-lg transition text-slate-500 cursor-pointer focus:outline-none"
              >
                <Menu className="w-5 h-5 text-indigo-600" />
              </button>

              {/* 데스크톱 접혀있을 때 여는 햄버거 단추 */}
              {isNavCollapsed && (
                <button
                  type="button"
                  onClick={() => {
                    logFunctionCall('nav_collapse_toggle');
                    setIsNavCollapsed(false);
                  }}
                  className="hidden lg:flex p-1.5 hover:bg-slate-100 rounded-lg transition text-slate-500 cursor-pointer focus:outline-none"
                  title="메뉴 펼치기"
                >
                  <Menu className="w-4.5 h-4.5 text-indigo-600" />
                </button>
              )}

              <div className="flex items-center gap-2 min-w-0">
                <span className="h-4 w-1 bg-indigo-600 rounded-full shrink-0"></span>
                <h1 className="text-sm md:text-base font-black text-slate-800 tracking-tight truncate">
                  {navigationMenus.find(m => m.id === activeScreen)?.label || '안전관리 시스템'}
                </h1>
              </div>
            </div>

            {/* 오른쪽: 앱 설치(미설치 시), 구글 동기화 상태 및 현재 시간 */}
            <div className="flex items-center gap-2 sm:gap-3 shrink-0 ml-2">
              {(currentUser.membershipOptions?.length || 0) > 1 && <select aria-label="현재 접속 사업장"
                value={currentUser.activeMembershipSiteId || currentUser.siteId || ''}
                className="max-w-[150px] text-xs font-bold bg-indigo-50 border border-indigo-200 rounded-lg p-1.5"
                onChange={e => {
                  const next = e.target.value;
                  if (next === currentUser.activeMembershipSiteId || !currentUser.membershipOptions?.some(o => o.siteId === next)) return;
                  if (!window.confirm('사업장을 전환합니다. 저장하지 않은 입력 내용이 있다면 취소하고 먼저 저장해 주세요. 계속하시겠습니까?')) return;
                  if (!user?.uid || !setMembershipSwitch(user.uid, next)) { alert('사업장 선택 정보를 저장할 수 없습니다. 저장공간을 확인해 주세요.'); return; }
                  window.location.replace('/');
                }}>
                {currentUser.membershipOptions!.map(o => <option key={o.siteId} value={o.siteId}>{o.siteName}</option>)}
              </select>}
              {!pwaInstallState.isStandalone && (
                <button
                  type="button"
                  id="header-pwa-install-btn"
                  onClick={() => pwaInstallState.openInstallPrompt(true)}
                  className="flex items-center gap-1.5 bg-indigo-50 hover:bg-indigo-100 active:bg-indigo-200 text-indigo-700 py-1 px-2.5 rounded-full border border-indigo-200/80 h-8 shrink-0 shadow-3xs text-[10px] font-bold cursor-pointer transition-colors"
                  title="SAFETY GUARDIANS 앱 설치"
                >
                  <Download className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                  <span className="hidden sm:inline leading-none">앱 설치</span>
                </button>
              )}

              <FontSizeControl />

              <Suspense fallback={null}>
                <SafetyCalendarBell currentUser={currentUser} onOpenItem={openCalendarItem} />
              </Suspense>

              <button type="button" onClick={handleHardRefresh} disabled={hardRefreshing}
                aria-label="강력 새로고침" title="강력 새로고침 · 최신 앱 다시 불러오기 (Ctrl+F5와 유사)"
                className="flex items-center gap-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-full h-8 px-2 sm:px-3 shrink-0 text-[10px] font-bold transition-colors disabled:opacity-50 disabled:cursor-wait">
                <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${hardRefreshing?'animate-spin':''}`}/>
                <span className="hidden sm:inline leading-none">{hardRefreshing?'새로고침 중…':'강력 새로고침'}</span>
              </button>
              <div className="flex items-center bg-slate-50 py-1 px-2 sm:px-3 rounded-full border border-slate-200 h-8 shrink-0 shadow-3xs">
                {user ? (
                  <button
                    type="button"
                    onClick={handleManualForceSync}
                    className="flex items-center gap-1.5 text-[10px] font-bold text-emerald-600 hover:text-emerald-800 cursor-pointer focus:outline-none"
                    title="클라우드 수동 재동기화" aria-label="클라우드 새로고침"
                  >
                    <RefreshCw className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                    <span className="hidden sm:inline select-none leading-none">클라우드 새로고침</span>
                  </button>
                ) : (
                  <button 
                    type="button"
                    onClick={async () => {
                      logFunctionCall('handleTriggerGoogleAuthSync');
                      try {
                        if (currentUser?.role === 'admin' || currentUser?.cloudAuthStatus === 'reauth_required') {
                          await onAdminReauth();
                        } else {
                          await signInWithGoogle();
                        }
                      } catch (e: any) {
                        if (e?.message === 'GOOGLE_REAUTH_REQUIRES_TOP_LEVEL') {
                          alert("Google 관리자 인증은 운영 주소의 최상위 창에서 진행해야 합니다.\n운영주소를 새 탭으로 열어 다시 인증해주세요.");
                        } else if (e?.message === 'ADMIN_FIREBASE_ACCOUNT_MISMATCH') {
                          alert("선택된 Google 계정이 사용자관리에 등록된 관리자 Google 계정과 일치하지 않습니다.\n올바른 계정으로 인증해 주세요.");
                        } else if (e?.message && e.message.includes('선택한 Google 계정이')) {
                          alert(e.message);
                        } else if (e?.message && (
                          e.message.includes('EXPECTED_APP_ACCOUNT_NOT_FOUND') ||
                          e.message.includes('STALE_APP_SESSION_ACCOUNT_MISSING') ||
                          e.message.includes('REMOTE_ADMIN_ACCOUNT_NOT_FOUND')
                        )) {
                          alert(`현재 로그인 세션에 해당하는 사용자관리 계정을 찾을 수 없습니다.\n\n삭제 또는 변경된 계정:\n${currentUser?.id || 'unknown'}\n\n기존 세션을 종료합니다.\n새로운 사용자 ID로 다시 로그인해주세요.`);
                        } else {
                          alert("Google 로그인 실패: " + (e?.message || e));
                        }
                      }
                    }}
                    className="flex items-center gap-1.5 text-[9.5px] font-bold text-amber-600 hover:text-amber-800 cursor-pointer select-none leading-none focus:outline-none"
                    title="구글 로그인 진행" aria-label="클라우드 동기화 끊김 · 구글 로그인 진행"
                  >
                    <Cloud className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                    <span className="hidden sm:inline">클라우드 동기화 끊김</span>
                  </button>
                )}
              </div>

              <div className="hidden sm:flex items-center gap-1.5 bg-slate-50 py-1 px-3 rounded-full border border-slate-200 text-[10px] font-bold text-slate-600 whitespace-nowrap h-8 shrink-0 shadow-3xs">
                <span className="font-mono tracking-tight leading-none">{currentTime || '동기화 중...'}</span>
              </div>
            </div>
          </header>

          {/* 클라우드 인증 확인 안내 배너 */}
          {!authReady && (
            <div 
              id="cloud-auth-pending-banner"
              className="bg-indigo-50 border-b border-indigo-100 px-6 py-2 flex items-center gap-2 text-xs text-indigo-800 animate-pulse font-sans font-semibold shrink-0"
            >
              <Cloud className="w-4 h-4 text-indigo-500 animate-bounce" />
              <span>클라우드 인증을 확인 중입니다. 일부 클라우드 기능은 잠시 후 사용할 수 있습니다.</span>
            </div>
          )}

          {/* 주 콘텐츠 반응형 컨테이너 */}
          <main className="flex-1 w-full p-4 md:p-6 overflow-y-auto">
            {alertSiteId && activeScreen!=='MONTHLY_CHECKLIST' && <MonthlyFollowupPanel key={sidebarIdentity+'_'+alertSiteId} siteId={alertSiteId} year={new Date().getFullYear()} identity={sidebarIdentity+':'+user?.uid} compact onOpen={row=>{
              setMonthlyDestination(row?{workplaceId:alertSiteId,year:new Date().getFullYear(),templateId:row.templateId,month:row.month}:null);
              navigateToScreen('MONTHLY_CHECKLIST');
            }}/>}
            {/* 상단 최근 7일 공지사항 배너 */}
            <RecentNoticeBanner
              currentUser={currentUser}
              onViewAllNotices={() => {
                logFunctionCall('navToNoticeManagementFromBanner');
                navigateToScreen('NOTICE_MANAGEMENT');
              }}
              showToast={showGlobalToast}
            />

            {/* Google 계정 연동 로그인 강력 권장 배너 */}
            {googleLinkRecommendationInfo && (
              <div 
                id="google-link-recommendation-banner"
                className="mb-6 bg-gradient-to-r from-amber-50 to-orange-50 border border-amber-200 rounded-2xl p-4.5 flex flex-col md:flex-row items-center justify-between gap-4 shadow-md text-left"
              >
                <div className="flex items-start gap-3">
                  <div className="bg-amber-100 text-amber-700 p-2 rounded-xl mt-0.5 shrink-0">
                    <Cloud className="w-5 h-5 animate-pulse text-amber-600" />
                  </div>
                  <div>
                    <h4 className="text-xs font-black text-amber-900 flex items-center gap-1.5">
                      <span>☁️ 클라우드 자동 동기화 활성화를 위한 Google 로그인 권장</span>
                      <span className="bg-amber-200/60 text-amber-800 text-[9px] font-black px-1.5 py-0.5 rounded-full">실시간 클라우드</span>
                    </h4>
                    <p className="text-[11px] text-amber-700 font-bold leading-relaxed mt-1">
                      현재 ID/PW 계정으로 접속하셨으나, 본사 사용자관리에 연동 Google 계정 이메일(<strong>{googleLinkRecommendationInfo}</strong>)이 등록되어 있습니다.<br />
                      Google 계정으로 한 번만 교체 로그인하시면 <strong>수동 클라우드 동기화 버튼을 누르지 않아도, 다른 PC에서 즉시 동일한 점검기록과 사진을 확인 및 편집하실 수 있습니다!</strong>
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    logFunctionCall('handleTriggerGoogleAuthLinkFromBanner');
                    try {
                      showGlobalToast('Google 로그인 연결을 시작합니다...', 'info');
                      if (currentUser?.role === 'admin' || currentUser?.cloudAuthStatus === 'reauth_required') {
                        await onAdminReauth();
                      } else {
                        await signInWithGoogle();
                      }
                    } catch (e: any) {
                      if (e?.message === 'GOOGLE_REAUTH_REQUIRES_TOP_LEVEL') {
                        alert("Google 관리자 인증은 운영 주소의 최상위 창에서 진행해야 합니다.\n운영주소를 새 탭으로 열어 다시 인증해주세요.");
                      } else if (e?.message && (
                        e.message.includes('EXPECTED_APP_ACCOUNT_NOT_FOUND') ||
                        e.message.includes('STALE_APP_SESSION_ACCOUNT_MISSING') ||
                        e.message.includes('REMOTE_ADMIN_ACCOUNT_NOT_FOUND')
                      )) {
                        alert(`현재 로그인 세션에 해당하는 사용자관리 계정을 찾을 수 없습니다.\n\n삭제 또는 변경된 계정:\n${currentUser?.id || 'unknown'}\n\n기존 세션을 종료합니다.\n새로운 사용자 ID로 다시 로그인해주세요.`);
                      } else {
                        alert("Google 로그인 연결에 실패했습니다: " + (e?.message || e));
                      }
                    }
                  }}
                  className="shrink-0 flex items-center gap-2 text-xs font-black bg-white hover:bg-amber-100 active:bg-amber-200 text-amber-800 border border-amber-300 px-4.5 py-2.5 rounded-xl shadow-xs transition cursor-pointer select-none"
                >
                  <img src="https://www.gstatic.com/firebasejs/ui/2.0.0/images/auth/google.svg" alt="Google" className="w-4 h-4" />
                  <span>Google 계정으로 바로 연결하기</span>
                </button>
              </div>
            )}

            {/* 조건부 컴포넌트 렌더 레이어 */}
            <div id="content-screen-boundary" className="animate-fade-in w-full">
              {/* A. 지도상 전국 사업장 현황 상황판 */}
              {activeScreen === 'MAP' && (
                <>
                  {mapDataError && (
                    <div 
                      role="alert"
                      className="mb-6 bg-rose-50 rounded-2xl p-4.5 border border-rose-200 flex items-center justify-between gap-3 text-xs text-rose-800 shadow-3xs animate-fade-in"
                    >
                      <div className="flex items-center gap-3">
                        <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
                        <p className="leading-relaxed font-semibold">
                          {mapDataError}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={handleManualForceSync}
                        className="shrink-0 flex items-center gap-1.5 px-4 py-2 bg-rose-600 hover:bg-rose-700 active:bg-rose-800 text-white font-bold text-xs rounded-xl shadow-xs transition cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>다시 시도</span>
                      </button>
                    </div>
                  )}
                  <KoreanMap
                    inspections={visibleInspections}
                    onSelectInspection={handleSelectReportForPrint}
                  />
                </>
              )}

              {/* B. 대장 리스트업 */}
              {activeScreen === 'LIST' && (
                <InspectionList
                  inspections={visibleInspections}
                  onSelectInspection={handleSelectReportForPrint}
                  onNewInspection={handleTriggerNewInspection}
                  onEditInspection={handleEditInspectionField}
                  onDeleteInspection={handleDeleteInspection}
                  currentUser={currentUser}
                  onRecordUpdated={handleSaveInspection}
                />
              )}

              {/* C. 현장 실 점검 시트 */}
              {activeScreen === 'INPUT' && (
                <ChecklistInput
                  editRecordId={editRecordId}
                  onSave={handleSaveInspection}
                  currentUser={currentUser}
                  showToast={showGlobalToast}
                  onCancel={() => {
                    logFunctionCall('cancelForm');
                    navigateToScreen('LIST');
                    setEditRecordId(null);
                  }}
                />
              )}

              {/* D. 표준 템플릿 관리 기구 */}
              {activeScreen === 'TEMPLATE' && (
                <ChecklistManager 
                  inspections={inspections}
                  onBackToDashboard={() => {
                    logFunctionCall('ChecklistManager_onBackToDashboard');
                    navigateToScreen('DASHBOARD');
                  }} 
                />
              )}

              {/* E. 통계치 대시보드 */}
              {activeScreen === 'DASHBOARD' && (
                <Dashboard inspections={visibleInspections} currentUser={currentUser} />
              )}

              {/* E-2. 경영진 핵심 대시보드 */}
              {activeScreen === 'EXECUTIVE_DASHBOARD' && (
                <ExecutiveDashboard currentUser={currentUser} inspections={inspections} />
              )}

              {/* F. 사업장 현황 관리 */}
              {activeScreen === 'WORKPLACE_STATUS' && (
                <WorkplaceStatusManagement
                  currentUser={currentUser}
                  onAdminReauth={onAdminReauth}
                />
              )}

              {/* F-1. 월별 점검표 (난방설비, 휴게시설, 소화기) 통합 모듈 */}
              {activeScreen === 'MONTHLY_CHECKLIST' && (
                <MonthlyChecklistMainView
                  key={sidebarIdentity+':'+JSON.stringify(monthlyDestination)}
                  currentUser={currentUser}
                  selectedWorkplaceId={monthlyDestination?.workplaceId}
                  initialYear={monthlyDestination?.year}
                  initialTemplateId={monthlyDestination?.templateId}
                  initialMonth={monthlyDestination?.month}
                  onOpenImprovement={()=>navigateToScreen('IMPROVEMENT_ACTIONS')}
                />
              )}

              {/* F-2. 사업장 자체점검 독립 모듈 */}
              {activeScreen === 'SELF_INSPECTION' && (
                <SelfInspectionManagement
                  currentUser={currentUser}
                />
              )}

              {/* F-2-1. 안전보건캘린더 */}
              {activeScreen === 'SAFETY_CALENDAR' && (
                <Suspense fallback={<div className="py-20 text-center text-sm text-slate-500">안전보건캘린더를 불러오는 중…</div>}>
                  <SafetyCalendarScreen currentUser={currentUser} onOpenSource={openCalendarSource} />
                </Suspense>
              )}

              {/* F-3. 안전보건관리담당자 업무일지 독립 모듈 */}
              {activeScreen === 'SAFETY_DAILY_LOG' && (
                <SafetyDailyLogManagement
                  currentUser={currentUser}
                />
              )}

              {/* F-4. 안전보건 공지사항 및 업무요청 관리 독립 모듈 */}
              {activeScreen === 'NOTICE_MANAGEMENT' && (
                <NoticeManagement
                  currentUser={currentUser}
                  allSites={getAllUsers().map(u => ({ id: u.siteId || u.id, name: u.siteName || u.displayName || u.id }))}
                  onOpenSelfInspection={(templateId) => {
                    logFunctionCall('onOpenSelfInspectionFromNotice', { templateId });
                    navigateToScreen('SELF_INSPECTION');
                  }}
                  showToast={showGlobalToast}
                />
              )}

              {/* G. 개선요청서 수립부 */}
              {activeScreen === 'ACTION_PLAN' && (
                <ActionPlanReport
                  inspections={inspections} // 원본 raw 데이터 전송 후 컴포넌트 수평 결합
                  currentUser={currentUser}
                  onSave={handleSaveInspection}
                />
              )}

              {/* I. 개선조치 이행관리 통제실 (모두 지원) */}
              {activeScreen === 'IMPROVEMENT_ACTIONS' && (
                <ImprovementActionManager 
                  currentUser={currentUser} 
                  onNavigateToInspection={(inspectionId) => {
                    logFunctionCall('onNavigateToInspectionFromAction', { inspectionId });
                    if(inspectionId.startsWith('monthly:')) {
                      const target=parseMonthlySourceRef(inspectionId);
                      if(!target || (!isUserAdmin(currentUser) && monthlyChecklistSite(currentUser)!==target.workplaceId)){alert('해당 월별점검표의 조회 권한을 확인해 주세요.');return;}
                      setMonthlyDestination(target);navigateToScreen('MONTHLY_CHECKLIST');return;
                    }
                    setEditRecordId(inspectionId);
                    navigateToScreen('INPUT');
                  }}
                  onNavigateToReport={() => {
                    logFunctionCall('onNavigateToReportFromActionManager');
                    navigateToScreen('IMPROVEMENT_REPORT');
                  }}
                />
              )}

              {/* I-2. 개선조치 경영진 보고서 (조회 + 집계 + 정형 A4 보고서 출력) */}
              {activeScreen === 'IMPROVEMENT_REPORT' && (
                <ExecutiveImprovementReport
                  currentUser={currentUser}
                  inspections={inspections}
                  onNavigateToInspection={(inspectionId) => {
                    logFunctionCall('onNavigateToInspectionFromReport', { inspectionId });
                    if(inspectionId.startsWith('monthly:')) {
                      const target=parseMonthlySourceRef(inspectionId);
                      if(!target || (!isUserAdmin(currentUser) && monthlyChecklistSite(currentUser)!==target.workplaceId)){alert('해당 월별점검표의 조회 권한을 확인해 주세요.');return;}
                      setMonthlyDestination(target);navigateToScreen('MONTHLY_CHECKLIST');return;
                    }
                    setEditRecordId(inspectionId);
                    navigateToScreen('INPUT');
                  }}
                  onNavigateToActions={() => {
                    logFunctionCall('onNavigateToActionsFromReport');
                    navigateToScreen('IMPROVEMENT_ACTIONS');
                  }}
                />
              )}

              {/* I-3. 전체 사업장 분기 점검결과 경영진 보고서 (자동 집계 + 정형 A4 인쇄 / PDF) - 관리자 전용 */}
              {activeScreen === 'EXECUTIVE_QUARTERLY_REPORT' && isUserAdmin(currentUser) && (
                <ExecutiveQuarterlyReport
                  currentUser={currentUser}
                  inspections={inspections}
                  onNavigateToInspection={(inspectionId) => {
                    logFunctionCall('onNavigateToInspectionFromQuarterlyReport', { inspectionId });
                    setEditRecordId(inspectionId);
                    navigateToScreen('INPUT');
                  }}
                  onNavigateToActions={() => {
                    logFunctionCall('onNavigateToActionsFromQuarterlyReport');
                    navigateToScreen('IMPROVEMENT_ACTIONS');
                  }}
                />
              )}

              {/* H. 사용자 권한 관리 (관리자 전용) */}
              {activeScreen === 'USER_MANAGEMENT' && currentUser?.role === 'admin' && (
                <UserManagement currentUserId={currentUser.id} />
              )}

              {/* 회사 정보 설정 (관리자 전용, External Edition) */}
              {activeScreen === 'COMPANY_SETTINGS' && isUserAdmin(currentUser) && (
                <CompanySettingsPanel currentUserId={currentUser.id} />
              )}

              {/* I. Firebase 데이터 관리 (관리자 전용) */}
              {activeScreen === 'FIREBASE_MANAGEMENT' && currentUser?.role === 'admin' && (
                <FirebaseDataManagement 
                  currentUser={currentUser} 
                  onClose={() => { logFunctionCall('onCloseFirebaseMgmt'); navigateToScreen('MAP'); }} 
                />
              )}

              {/* J. 분기별 정기 계획 및 마감 일정관리 */}
              {activeScreen === 'SCHEDULER' && (
                <InspectionScheduler currentUser={currentUser} inspections={inspections} />
              )}

              {/* L. 고질적 반복 미흡 및 요인 분석 */}
              {activeScreen === 'RECURRING_ISSUES' && (
                <RecurringIssuesAnalysis inspections={inspections} />
              )}

              {/* M. 문항 템플릿 버전 관리 및 감사 내역 */}
              {activeScreen === 'CHECKLIST_VERSION_MANAGER' && (
                <ChecklistVersionManager currentUser={currentUser} />
              )}

              {/* N. 데이터 정합성 진단·복구 센터 (관리자 전용) */}
              {activeScreen === 'INTEGRITY_CENTER' && (
                <IntegrityDashboard
                  currentUser={currentUser}
                  inspections={inspections}
                  showToast={showGlobalToast}
                />
              )}

              {/* O. 로컬 저장공간 및 안전 캐시 관리 (관리자 전용) */}
              {activeScreen === 'STORAGE_MANAGEMENT' && (
                <StorageManagerView
                  currentUser={currentUser}
                  showToast={showGlobalToast}
                />
              )}
            </div>
          </main>

          {/* 3. 최하단 푸터 정보 */}
          <footer className="bg-slate-900 text-slate-500 text-[10.5px] border-t border-slate-800 py-6 text-center shrink-0 w-full">
            <p className="font-semibold text-slate-400">© 2026 Safety Guardians. All Rights Reserved.</p>
            <p className="mt-1">산업안전보건법 및 중대재해처벌법 대비 안전보건 점검 표준 매뉴얼 적용 자동화 플랫폼</p>
          </footer>
        </div>
      </div>

      {/* 4. 지면 보고서 영구 출력을 자율 보장하는 결재 모달 트리거 */}
      {selectedReport && (
        <ReportModal
          record={selectedReport}
          onClose={() => {
            logFunctionCall('closeReportModal');
            setSelectedReport(null);
          }}
          currentUser={currentUser}
          onRecordUpdated={(updated) => {
            handleSaveInspection(updated);
            setSelectedReport(updated);
          }}
        />
      )}

      {/* 5. Firebase 인증 오류 및 아이프레임(Iframe) 제한 대응 복구 모달 */}
      {authError && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-3xl max-w-xl w-full border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[90vh] animate-scale-up">
            
            {/* 헤더 */}
            <div className="px-6 py-5 bg-indigo-50 border-b border-indigo-100 flex items-center justify-between">
              <div className="flex items-center gap-2.5 text-indigo-700">
                <Lock className="w-5 h-5 text-indigo-600" />
                <h3 className="text-sm font-black uppercase tracking-tight">구글 로그인 및 아이프레임 제약 안내</h3>
              </div>
              <button
                onClick={() => { logFunctionCall('closeAuthErrorModal'); clearAuthError(); }}
                className="p-1 rounded-lg hover:bg-indigo-100 text-indigo-600 transition outline-none cursor-pointer select-none"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* 본문 */}
            <div className="p-6 overflow-y-auto space-y-5 text-xs text-slate-600 leading-relaxed">
              
              {/* 오류 설명 경고판 */}
              <div className="bg-amber-50/70 border border-amber-200 rounded-2xl p-4.5 flex gap-3 text-amber-900">
                <AlertTriangle className="w-5.5 h-5.5 text-amber-500 shrink-0 mt-0.5" />
                <div>
                  <p className="font-extrabold text-[12.5px] mb-1">아이프레임 샌드박스 또는 비인가 도메인 감지</p>
                  <p className="text-[11px] leading-relaxed text-amber-800">
                    현재 구동 중인 환경은 **아이프레임(Iframe) 웹뷰**이며, 이로 인해 브라우저가 Google 로그인 팝업의 보안 저장소 및 제3자 쿠키(3rd Party Cookies) 접근을 차단하고 있습니다. (<code className="bg-amber-100 px-1 font-mono rounded text-amber-950 font-bold">auth/error-code:-40</code>)
                  </p>
                </div>
              </div>

              {/* 해결 방안 Bento 그리드 */}
              <div className="space-y-4">
                
                {/* 방안 1 */}
                <div className="bg-slate-50 border border-slate-200 p-4 rounded-2xl">
                  <span className="inline-flex items-center justify-center w-5 h-5 bg-indigo-600 text-white rounded-full text-[10px] font-black mr-2 leading-none">1</span>
                  <strong className="text-slate-800 text-[11.5px]">가장 간단한 해결: "새 탭에서 열기"</strong>
                  <p className="mt-1.5 pl-6 text-slate-500">
                    우측 상단에 배치된 **[Open in New Tab (새 탭에서 열기)]** 링크를 눌러 아이프레임 샌드박스를 벗어나 전체화면 모델로 구동하시면, 구글 로그인 팝업과 파이어베이스 동기화가 정상 작동합니다.
                  </p>
                </div>

                {/* 방안 2 */}
                <div className="bg-slate-50 border border-slate-200 p-4 rounded-2xl">
                  <div className="flex justify-between items-start">
                    <div>
                      <span className="inline-flex items-center justify-center w-5 h-5 bg-indigo-600 text-white rounded-full text-[10px] font-black mr-2 leading-none">2</span>
                      <strong className="text-slate-800 text-[11.5px]">Firebase 인증 승인 도메인 등록</strong>
                    </div>
                    <button
                      onClick={() => {
                        logFunctionCall('copyDomainsToClipboard');
                        const currentDomain = window.location.hostname;
                        const textToCopy = currentDomain || 'localhost';
                        navigator.clipboard.writeText(textToCopy);
                        setCopied(true);
                        setTimeout(() => setCopied(false), 2000);
                      }}
                      className="flex items-center gap-1 text-[10px] font-bold text-indigo-600 bg-white border border-indigo-100 hover:border-indigo-200 px-2.5 py-1 rounded-xl transition cursor-pointer select-none"
                    >
                      {copied ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                      <span>{copied ? '복사 완료!' : '도메인 복사'}</span>
                    </button>
                  </div>
                  <p className="mt-1.5 pl-6 text-slate-500">
                    본인의 Firebase 콘솔 설정(<strong className="text-slate-700">Authentication &gt; Settings &gt; Authorized Domains</strong>)에 아래의 현재 구동 도메인을 추가하시면 아이프레임 통신 차단 및 로그인 비인가 문제를 해결할 수 있습니다.
                  </p>
                  <div className="mt-2 pl-6 space-y-1">
                    {window.location.hostname && window.location.hostname !== 'localhost' && (
                      <div className="flex items-center gap-2 mb-1.5">
                        <span className="text-[8.5px] font-extrabold text-indigo-600 uppercase bg-indigo-50 px-1.5 py-0.5 rounded border border-indigo-100 shrink-0">현재 접속 도메인</span>
                        <code className="flex-1 bg-indigo-50 border border-indigo-100 p-1.5 rounded-lg text-[10.5px] font-mono text-indigo-950 truncate font-black">
                          {window.location.hostname}
                        </code>
                      </div>
                    )}

                  </div>
                </div>

                {/* 지속 가능성 선언 */}
                <div className="bg-indigo-50/50 border border-indigo-100 p-4 rounded-2xl text-[11px] text-indigo-950">
                  <p className="font-extrabold flex items-center gap-1.5 mb-1 text-indigo-900">
                    <ShieldAlert className="w-4 h-4 text-indigo-600" />
                    안내: 앱의 오프라인-퍼스트 설계 보장
                  </p>
                  <p className="text-slate-600 pl-5.5 leading-relaxed">
                    안전보건 수호자는 로그인 없이도 모든 점검표 작성, 수정, 삭제, 성적표 PDF 발송 및 대시보드 통계 분석이 **브라우저 로컬 저장소(LocalStorage) 기반으로 100% 무중단 구현**되어 있어, 테스트를 바로 계속 수행할 수 있습니다.
                  </p>
                </div>

              </div>

            </div>

            {/* 하프 푸터 컨트롤러 */}
            <div className="px-6 py-4.5 bg-slate-50 border-t border-slate-100 flex items-center justify-between">
              <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Safety Guardians Auth Manager</span>
              <div className="flex gap-2">
                <button
                  onClick={() => { logFunctionCall('bypassAuthLocalMode'); clearAuthError(); }}
                  className="bg-indigo-600 hover:bg-indigo-700 text-white font-black text-[11px] px-5 py-2.5 rounded-2xl transition shadow-sm select-none cursor-pointer"
                >
                  로컬 저장소 모드로 안전하게 계속하기
                </button>
              </div>
            </div>

          </div>
        </div>
      )}

      {/* PWA 최초 접속 앱 설치 안내 및 수동 설치 팝업 */}
      <AppInstallPrompt installState={pwaInstallState} />

    </div>
  );
}
