/**
 * @file UserManagement.tsx
 * @description 최고 관리자 권한 전용의 고보안 사용자 관리 패널입니다.
 *             사용자 계정 생성, 비활성화 처리, 암호 교체, 공장 할당 매핑 상태 최신화를 실시간 제어합니다.
 */

import React, { useState, useMemo, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { UserAccount, UserRole, IncidentApprovalRoleCode, IncidentApprovalAssignment } from '../types';
import { 
  SAFETY_DUTY_ROLES, 
  SAFETY_DUTY_ROLE_LABELS, 
  SafetyDutyRole, 
  DEFAULT_SAFETY_DUTY_ROLE, 
  getSafetyDutyRoleLabel, 
  normalizeSafetyDutyRole 
} from '../constants/safetyDutyRoles';
import { getAllUsers, saveAllUsers, getUserDisplayName } from '../utils/authHelper';
import { removeUndefinedDeep } from '../utils/firestoreSanitizer';
import { WORKPLACES } from '../data/workplaces';
import { logFunctionCall, logEvent } from '../utils/logger';
import { db, isQuotaExceededError, auth, syncUserProfile } from '../utils/firebase';
import { collection, doc, setDoc, deleteDoc, getDocs, getDoc, writeBatch, query, where } from 'firebase/firestore';
import { saveUserAccountToRemote, deleteUserAccountFromRemote, syncUserAccountsFromRemote, updateUserAccountsCache, syncUsersProfilesFromRemote, invalidateUserAccountsCache, invalidateUsersProfilesCache } from '../utils/firebaseSync';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, createUserWithEmailAndPassword, signOut, signInAnonymously } from 'firebase/auth';
import { firebaseWebConfig } from '../config/firebaseWebConfig';
const { firestoreDatabaseId: _ignoredDbId, ...firebaseConfig } = firebaseWebConfig;
import { UserExcelImportModal } from './users/UserExcelImportModal';
import { UserCsvImportModal } from './users/UserCsvImportModal';
import WorkplaceMembershipEditor from './users/WorkplaceMembershipEditor';
import { refreshWorkplaceMemberships, membershipSummary } from '../utils/workplaceMemberships';
import { 
  Users, UserPlus, Shield, Building, ToggleLeft, ToggleRight, 
  Trash2, Edit, Key, Lock, Search, RefreshCw, Check, X, AlertCircle,
  Download, Upload, Filter, FileSpreadsheet
} from 'lucide-react';

export function formatKoreanDateTime(dateVal?: string | number | Date | null): string {
  if (!dateVal) return '로그인 이력 없음';
  try {
    const d = new Date(dateVal);
    if (isNaN(d.getTime())) return '로그인 이력 없음';
    return d.toLocaleString('ko-KR', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true
    });
  } catch (e) {
    return '로그인 이력 없음';
  }
}

export function getUserLinkStatusInfo(
  account: UserAccount,
  usersProfiles: any[] = [],
  allAccounts: UserAccount[] = []
) {
  const normEmail = (account.googleEmail || account.authEmail || account.email || '').trim().toLowerCase();

  // 1. 중복 이메일 검사 (연결 오류)
  if (normEmail && allAccounts.length > 0) {
    const dupEmailAccounts = allAccounts.filter(a => 
      (a.googleEmail || a.authEmail || a.email || '').trim().toLowerCase() === normEmail
    );
    if (dupEmailAccounts.length > 1) {
      return {
        status: 'error' as const,
        label: '연결 오류',
        detail: `동일 이메일(${normEmail})이 ${dupEmailAccounts.length}개 계정에 중복 등록됨`,
        lastLoginAt: account.lastLoginAt || (account as any).lastLogin || null
      };
    }
  }

  // 2. 중복 UID 검사 (연결 오류)
  if (account.authUid && allAccounts.length > 0) {
    const dupUidAccounts = allAccounts.filter(a => a.authUid === account.authUid || a.linkedUid === account.authUid);
    if (dupUidAccounts.length > 1) {
      return {
        status: 'error' as const,
        label: '연결 오류',
        detail: `Firebase UID(${account.authUid})가 ${dupUidAccounts.length}개 계정에 중복 연결됨`,
        lastLoginAt: account.lastLoginAt || (account as any).lastLogin || null
      };
    }
  }

  const directUid = account.authUid || account.linkedUid;

  // users 컬렉션 프로필 매칭
  const matchedProfile = usersProfiles.find(p => {
    if (directUid && (p.uid === directUid || p.authUid === directUid || p.id === directUid)) return true;
    if (p.accountId === account.id || p.id === account.id || p.loginId === account.id) return true;
    const pEmail = (p.googleEmail || p.authEmail || p.email || '').trim().toLowerCase();
    if (normEmail && pEmail === normEmail) return true;
    return false;
  });

  const effectiveLastLogin = account.lastLoginAt || (account as any).lastLogin || matchedProfile?.lastLoginAt || matchedProfile?.lastLogin || null;

  // 3. 연결 완료 판정
  if (directUid || matchedProfile) {
    if (matchedProfile && matchedProfile.accountId && matchedProfile.accountId !== account.id) {
      return {
        status: 'error' as const,
        label: '연결 오류',
        detail: `users 프로필 ID(${matchedProfile.accountId})와 계정 ID(${account.id}) 불일치`,
        matchingUid: directUid || matchedProfile.uid,
        lastLoginAt: effectiveLastLogin
      };
    }

    return {
      status: 'linked' as const,
      label: '연결 완료',
      detail: directUid ? `Google UID: ${directUid}` : 'users 프로필 매칭 완료',
      matchingUid: directUid || matchedProfile?.uid,
      lastLoginAt: effectiveLastLogin
    };
  }

  // 4. 미연결 vs 로그인 대기
  if (!normEmail) {
    return {
      status: 'unlinked' as const,
      label: '미연결',
      detail: '등록된 Google 이메일 없음',
      lastLoginAt: effectiveLastLogin
    };
  }

  return {
    status: 'pending' as const,
    label: '로그인 대기',
    detail: 'Google 로그인 이력 없음 (최초 로그인 대기 중)',
    lastLoginAt: effectiveLastLogin
  };
}

interface UserManagementProps {
  currentUserId: string;
}

export default function UserManagement({ currentUserId }: UserManagementProps) {
  // 1. 상태 선언
  const [users, setUsers] = useState<UserAccount[]>(() => {
    logEvent('USER_MGNT', 'Loading initial accounts from local storage');
    return getAllUsers();
  });
  const [usersProfiles, setUsersProfiles] = useState<any[]>([]);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [searchTerm, setSearchTerm] = useState<string>('');
  
  // 고급 검색/필터 상태
  const [dutyRoleFilter, setDutyRoleFilter] = useState<string>('ALL');
  const [siteFilter, setSiteFilter] = useState<string>('ALL');
  const [activeFilter, setActiveFilter] = useState<string>('ALL');
  const [membershipFilter, setMembershipFilter] = useState('ALL');
  const [membershipRevision, setMembershipRevision] = useState(0);
  const [membershipLoaded, setMembershipLoaded] = useState(false);
  useEffect(() => { let active = true; refreshWorkplaceMemberships(db).then(ok => { if(active) { setMembershipLoaded(ok); setMembershipRevision(v => v + 1); } }); return () => { active = false; }; }, [users]);

  // CSV 가져오기 모달 전용 상태
  const [isCsvImportModalOpen, setIsCsvImportModalOpen] = useState<boolean>(false);
  // CSV 업로드용 Ref
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // 편집/등록 모달 토글 & 선택 중인 버킷 슬롯
  const [isEditModalOpen, setIsEditModalOpen] = useState<boolean>(false);
  const [isPasswordModalOpen, setIsPasswordModalOpen] = useState<boolean>(false);
  const [selectedUser, setSelectedUser] = useState<UserAccount | null>(null);

  // 입력 인풋 폼 세트
  const [formId, setFormId] = useState<string>('');
  const [formPassword, setFormPassword] = useState<string>('');
  const [formRole, setFormRole] = useState<UserRole>('site');
  const [formSafetyDutyRole, setFormSafetyDutyRole] = useState<SafetyDutyRole>(DEFAULT_SAFETY_DUTY_ROLE);
  const [formSiteName, setFormSiteName] = useState<string>('');
  const [formGoogleEmail, setFormGoogleEmail] = useState<string>('');
  const [formIsActive, setFormIsActive] = useState<boolean>(true);
  const [formError, setFormError] = useState<string>('');
  const [shouldCreateFirebasePasswordAccount, setShouldCreateFirebasePasswordAccount] = useState<boolean>(false);

  // 재해사고 결재 지정 전용 폼 상태
  const [formIncidentApprovalRoles, setFormIncidentApprovalRoles] = useState<IncidentApprovalRoleCode[]>([]);
  const [formIncidentApprovalScope, setFormIncidentApprovalScope] = useState<'workplace' | 'headquarter' | 'all'>('workplace');
  const [formIncidentApprovalWorkplaceId, setFormIncidentApprovalWorkplaceId] = useState<string>('');
  const [formIncidentApprovalIsPrimary, setFormIncidentApprovalIsPrimary] = useState<boolean>(true);

  // 비밀번호 교체 단독 인풋 세트
  const [newPasswordValue, setNewPasswordValue] = useState<string>('');
  const [passwordError, setPasswordError] = useState<string>('');

  // Google 계정 연결 이전·복구 전용 상태
  const [isMigrationModalOpen, setIsMigrationModalOpen] = useState<boolean>(false);
  const [migrationGoogleEmail, setMigrationGoogleEmail] = useState<string>('');
  const [migrationTargetNewId, setMigrationTargetNewId] = useState<string>('');
  const [migrationSourceOldId, setMigrationSourceOldId] = useState<string>('');
  const [migrationStatus, setMigrationStatus] = useState<'idle' | 'running' | 'success' | 'failed'>('idle');
  const [migrationError, setMigrationError] = useState<string>('');

  // Google 연결정보 검사 전용 상태
  const [isDiagnosticsModalOpen, setIsDiagnosticsModalOpen] = useState<boolean>(false);
  const [isDiagnosing, setIsDiagnosing] = useState<boolean>(false);
  const [diagnosticIssues, setDiagnosticIssues] = useState<any[]>([]);
  const [diagnosticsRun, setDiagnosticsRun] = useState<boolean>(false);

  // 삭제 방식 안전 결정용 상태
  const [deleteTargetAccount, setDeleteTargetAccount] = useState<UserAccount | null>(null);

  // 엑셀 일괄반영 모달 전용 상태
  const [isExcelImportModalOpen, setIsExcelImportModalOpen] = useState<boolean>(false);

  // 모달 오픈 상태 종합 (스크롤 락 및 ESC 감지용)
  const isAnyModalActive = (
    isEditModalOpen || 
    isPasswordModalOpen || 
    isMigrationModalOpen || 
    isDiagnosticsModalOpen || 
    !!deleteTargetAccount || 
    isExcelImportModalOpen || 
    isCsvImportModalOpen
  );

  // 모달 오픈 시 배경 페이지 스크롤 락 및 원복 (기존 스크롤 위치 유지)
  useEffect(() => {
    if (!isAnyModalActive) return;
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = originalOverflow;
    };
  }, [isAnyModalActive]);

  // ESC 키 입력 시 활성 모달 닫기
  useEffect(() => {
    if (!isAnyModalActive) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isEditModalOpen) setIsEditModalOpen(false);
        if (isPasswordModalOpen) {
          setIsPasswordModalOpen(false);
          setSelectedUser(null);
        }
        if (isMigrationModalOpen && migrationStatus !== 'running') {
          setIsMigrationModalOpen(false);
          setMigrationError('');
          setMigrationStatus('idle');
        }
        if (isDiagnosticsModalOpen && !isDiagnosing) {
          setIsDiagnosticsModalOpen(false);
          setDiagnosticsRun(false);
          setDiagnosticIssues([]);
        }
        if (deleteTargetAccount) setDeleteTargetAccount(null);
        if (isExcelImportModalOpen) setIsExcelImportModalOpen(false);
        if (isCsvImportModalOpen) setIsCsvImportModalOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    isAnyModalActive, 
    isEditModalOpen, 
    isPasswordModalOpen, 
    isMigrationModalOpen, 
    migrationStatus,
    isDiagnosticsModalOpen, 
    isDiagnosing,
    deleteTargetAccount, 
    isExcelImportModalOpen, 
    isCsvImportModalOpen
  ]);

  /**
   * 2. 컴포넌트 라이프사이클 마운트 시 파이어베이스 원격 사용자 목록과 캐시 동기화 실행
   *    (스트림 유휴 타임아웃 오류 방지 및 읽기 비용 절감을 위해 onSnapshot 대신 캐시 지원 sync 함수 및 1회성 getDocs 사용)
   */
  useEffect(() => {
    logFunctionCall('UserManagement.mountSyncEffect');
    let active = true;
    
    const loadRemoteAccounts = async () => {
      setIsSyncing(true);
      try {
        const remoteList = await syncUserAccountsFromRemote(db);
        if (active) {
          setUsers(remoteList);
          logEvent('USER_MGNT', `Successfully loaded ${remoteList.length} user accounts from remote db.`);
        }

        // users 컬렉션 프로필 목록 1회성 안전 조회 (15분 TTL 캐시 및 In-flight 디둡 적용)
        try {
          const profiles = await syncUsersProfilesFromRemote(db);
          if (active && profiles && profiles.length > 0) {
            setUsersProfiles(profiles);
            logEvent('USER_MGNT', `Loaded ${profiles.length} user profiles from users collection.`);
          }
        } catch (usersErr) {
          console.warn('Users collection profile load skipped or failed:', usersErr);
        }
      } catch (err) {
        if (isQuotaExceededError(err)) {
          console.warn('Failed to load user accounts due to Firestore quota/resource limits. Using local cache.');
        } else {
          console.error('Failed to load user accounts from remote db in component mount:', err);
        }
      } finally {
        if (active) setIsSyncing(false);
      }
    };
    
    loadRemoteAccounts();

    return () => {
      active = false;
    };
  }, []);

  /**
   * 담당 역할별 사용자 수 통계 집계
   */
  const roleStats = useMemo(() => {
    const stats = {
      generalManager: 0,
      safetyHealthManager: 0,
      supervisor: 0,
      riskAssessmentManager: 0,
      generalUser: 0,
      siteTotal: 0,
      adminTotal: 0,
      total: users.length,
    };

    users.forEach((u) => {
      if (u.role === 'site') {
        stats.siteTotal++;
        const role = normalizeSafetyDutyRole(u.safetyDutyRole);
        if (stats[role] !== undefined) {
          stats[role]++;
        }
      } else {
        stats.adminTotal++;
      }
    });

    return stats;
  }, [users]);

  /**
   * 사용자 필터링 연산 (검색어, 담당 역할, 사업장, 활성 상태)
   */
  const filteredUsers = useMemo(() => {
    logFunctionCall('UserManagement.filteredUsers', { searchTerm, dutyRoleFilter, siteFilter, activeFilter });
    const term = searchTerm.toLowerCase().trim();

    return users.filter(u => {
      // 1. 검색어 조건 (아이디, 사업장명, 이메일, 이름, 담당 역할 레이블)
      const membership = membershipSummary(u);
      const extraSites = WORKPLACES.filter(w => !!membership.sites[w.id]);
      const dutyRoleLabel = getSafetyDutyRoleLabel(u.safetyDutyRole);
      const matchesTerm = !term || (
        u.id.toLowerCase().includes(term) || 
        (u.siteName && u.siteName.toLowerCase().includes(term)) ||
        (u.name && u.name.toLowerCase().includes(term)) ||
        u.role.toLowerCase().includes(term) ||
        (u.googleEmail && u.googleEmail.toLowerCase().includes(term)) ||
        (u.email && u.email.toLowerCase().includes(term)) ||
        dutyRoleLabel.toLowerCase().includes(term) || extraSites.some(w => w.name.toLowerCase().includes(term))
      );

      // 2. 담당 역할 조건
      const normalizedDutyRole = normalizeSafetyDutyRole(u.safetyDutyRole);
      const matchesDutyRole = dutyRoleFilter === 'ALL' || normalizedDutyRole === dutyRoleFilter;

      // 3. 소속 사업장 조건
      const matchesSite = siteFilter === 'ALL' || u.siteName === siteFilter || extraSites.some(w => w.name === siteFilter);

      // 4. 활성 계정 조건
      const matchesActive = activeFilter === 'ALL' || 
        (activeFilter === 'ACTIVE' && u.isActive !== false) ||
        (activeFilter === 'INACTIVE' && u.isActive === false);

      return matchesTerm && matchesDutyRole && matchesSite && matchesActive && (membershipFilter === 'ALL' || (membershipLoaded && extraSites.length > 0));
    });
  }, [users, searchTerm, dutyRoleFilter, siteFilter, activeFilter, membershipFilter, membershipRevision, membershipLoaded]);

  /**
   * 사용자관리 저장 전에 Firebase Auth 관리자 세션을 동기식으로 준비/보장합니다.
   * @function ensureAdminCloudWriteReady
   * @param {any} currentUserObj - 현재 로그인된 사용자 세션 객체
   */
  const ensureAdminCloudWriteReady = async (currentUserObj: any) => {
    logFunctionCall('UserManagement.ensureAdminCloudWriteReady', { id: currentUserObj?.id });
    const isAppAdmin =
      currentUserObj?.role === 'admin' ||
      currentUserObj?.scope === 'all' ||
      currentUserObj?.isAdmin === true ||
      currentUserObj?.permissions?.includes?.('all');

    if (!isAppAdmin) {
      return {
        ok: false,
        reason: 'NOT_APP_ADMIN',
        message: '최고 관리자 권한이 필요합니다.'
      };
    }

    if (!auth.currentUser || auth.currentUser.isAnonymous) {
      return {
        ok: false,
        reason: 'NO_AUTHENTICATED_GOOGLE_USER',
        message: '클라우드 사용자 관리를 위해서는 구글 관리자 계정 로그인이 필요합니다. (로컬/익명 세션에서는 클라우드 동기화가 불가능합니다.)'
      };
    }

    try {
      await syncUserProfile(currentUserObj);

      return {
        ok: true,
        uid: auth.currentUser?.uid,
        email: auth.currentUser?.email || '',
      };
    } catch (error) {
      console.warn('[USER_MGMT_ADMIN_CLOUD_WRITE_READY_FAILED]', error);

      return {
        ok: false,
        reason: 'FIREBASE_AUTH_OR_PROFILE_SYNC_FAILED',
        message: 'Firebase 관리자 프로필 동기화에 실패했습니다.',
        error,
      };
    }
  };

  /**
   * 신규 또는 수정된 유저를 식별하고 전체 리스트를 로컬 저장소 캐시와 연동 동기화 보전합니다.
   * @function syncUserListToStorage
   * @param {UserAccount[]} updatedList - 동기화 세이브할 마운트 유저 리스트
   * @param {string} [deletedId] - 명시적으로 삭제 처리가 수행된 유저 ID
   */
  const syncUserListToStorage = async (updatedList: UserAccount[], deletedId?: string): Promise<boolean> => {
    logFunctionCall('UserManagement.syncUserListToStorage', { totalUsers: updatedList.length, deletedId });
    
    try {
      setIsSyncing(true);

      const currentUserObj = updatedList.find(u => u.id === currentUserId) || users.find(u => u.id === currentUserId) || {
        id: currentUserId,
        role: 'admin',
        scope: 'all',
        isAdmin: true,
        permissions: ['all']
      };

      const ready = await ensureAdminCloudWriteReady(currentUserObj);

      if (!ready.ok) {
        console.warn('[USER_MGMT_REMOTE_SYNC_SKIPPED_AUTH_NOT_READY]', ready);
        throw new Error(`클라우드 쓰기 준비 미비: ${ready.message}`);
      }

      // 구 리스트 자동 삭제는 진행하지 않으며, 사용자가 명시적으로 삭제한 건만 deleteDoc 처리합니다.
      if (deletedId) {
        const userDocToDelete = users.find(u => u.id === deletedId);
        const normalizedDeleteEmail = (
          userDocToDelete?.googleEmail ||
          userDocToDelete?.authEmail ||
          userDocToDelete?.email ||
          ''
        ).trim().toLowerCase();

        // users 컬렉션의 연결 프로필을 UID뿐 아니라 accountId/loginId/email 기준으로도 모두 정리합니다.
        // 과거 계정에서 authUid가 유실된 경우에도 잔존 프로필이 재등록을 방해하지 않도록 하기 위함입니다.
        try {
          const profileRefs = new Map<string, ReturnType<typeof doc>>();

          if (userDocToDelete?.authUid) {
            profileRefs.set(
              userDocToDelete.authUid,
              doc(db, 'users', userDocToDelete.authUid)
            );
          }

          const usersCollection = collection(db, 'users');
          const lookupPairs: Array<[string, string]> = [
            ['accountId', deletedId],
            ['loginId', deletedId],
            ['id', deletedId],
          ];

          if (normalizedDeleteEmail) {
            lookupPairs.push(
              ['googleEmail', normalizedDeleteEmail],
              ['authEmail', normalizedDeleteEmail],
              ['email', normalizedDeleteEmail]
            );
          }

          for (const [fieldName, fieldValue] of lookupPairs) {
            try {
              const snap = await getDocs(query(usersCollection, where(fieldName, '==', fieldValue)));
              snap.forEach(profileSnap => {
                profileRefs.set(profileSnap.id, doc(db, 'users', profileSnap.id));
              });
            } catch (lookupErr) {
              console.warn('[USER_PROFILE_DELETE_LOOKUP_SKIPPED]', { fieldName, fieldValue, lookupErr });
            }
          }

          for (const [profileId, profileRef] of profileRefs.entries()) {
            try {
              await deleteDoc(profileRef);
              logEvent('USER_PROFILE_DELETE', `Deleted users/${profileId} profile for ID: ${deletedId}`);
            } catch (profileDelErr: any) {
              console.warn(`Failed to delete users profile ${profileId}, continuing user_account delete`, profileDelErr);
            }
          }

          invalidateUsersProfilesCache();
        } catch (profileCleanupErr) {
          console.warn('[USER_PROFILE_DELETE_CLEANUP_FAILED_CONTINUE]', profileCleanupErr);
        }

        await deleteUserAccountFromRemote(db, deletedId);
        invalidateUserAccountsCache();
      }

      // 생성/수정된 계정 정보만 선택적으로 Firestore에 merge 저장합니다.
      const changedRecords = updatedList.filter(item => {
        const oldRec = users.find(oldU => oldU.id === item.id);
        return !oldRec || JSON.stringify(oldRec) !== JSON.stringify(item);
      });

      for (const item of changedRecords) {
        try {
          await saveUserAccountToRemote(db, item);
        } catch (err: any) {
          console.error('[USER_ACCOUNT_REMOTE_SAVE_FAILED]', item.id, err);
          throw new Error(`사용자 [${item.id}]의 클라우드 반영 실패: ${err.message || err}`);
        }
      }
      
      // 클라우드 반영 성공 시에만 로컬 캐시 스토리지 기록 최신화 연동
      saveAllUsers(updatedList);
      updateUserAccountsCache(updatedList);
      setUsers(updatedList);

      // 로컬 계정 캐시 정리
      if (deletedId) {
        const cacheKeys = [
          "safety_guardians_users_accounts",
          "safety_guardians_user_accounts_cache"
        ];
        cacheKeys.forEach(key => {
          const raw = localStorage.getItem(key);
          if (!raw) return;
          try {
            const accounts = JSON.parse(raw);
            if (Array.isArray(accounts)) {
              const filtered = accounts.filter(account => account && account.id !== deletedId);
              localStorage.setItem(key, JSON.stringify(filtered));
            }
          } catch (error) {
            console.warn("[ACCOUNT_CACHE_CLEAN_FAILED]", { key, deletedId, error });
          }
        });
      }

      console.log('[USER_MGMT_REMOTE_SYNC_DONE]', {
        changedCount: changedRecords.length,
      });
      return true;
    } catch (err: any) {
      console.error('[USER_MGMT_REMOTE_SYNC_FAILED]', err);
      alert(`클라우드 동기화 중 오류가 발생했습니다.\n상세 오류: ${err.message || err}`);
      throw err;
    } finally {
      setIsSyncing(false);
    }
  };

  /**
   * 저장 폼 서브밋 처리 (수정 혹은 생성 판정)
   * @function handleFormSubmit
   * @param {React.FormEvent} e - 폼 제출 이벤트
   */
  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    logFunctionCall('UserManagement.handleFormSubmit', { formId, formRole });
    setFormError('');

    const userIdTrimmed = formId.trim();
    const googleEmail = formGoogleEmail.trim().toLowerCase();
    let workingUsers = users;

    if (!userIdTrimmed) {
      setFormError('사용자 아이디를 올바르게 작성해 주십시오.');
      return;
    }

    if (formRole !== 'admin') {
      const workplaceIdMatch = WORKPLACES.find(wp => wp.name === formSiteName)?.id || '';
      if (!workplaceIdMatch && !formSiteName) {
        setFormError('사업장 계정은 사업장 정보가 필요합니다.');
        return;
      }
    }

    // googleEmail 중복 검사: 실제 Firestore 계정이 존재하는 경우에만 중복으로 차단합니다.
    // 삭제 직후 PostgreSQL/로컬 캐시에만 남은 계정은 stale 데이터로 제거하여 Google 이메일을 재사용할 수 있게 합니다.
    if (googleEmail) {
      const duplicatedAppUser = workingUsers.find(u => 
        u.id.toLowerCase() !== userIdTrimmed.toLowerCase() && 
        (u.googleEmail?.trim().toLowerCase() === googleEmail || 
         u.authEmail?.trim().toLowerCase() === googleEmail || 
         u.email?.trim().toLowerCase() === googleEmail)
      );

      if (duplicatedAppUser) {
        try {
          const duplicatedRemoteSnapshot = await getDoc(doc(db, 'user_accounts', duplicatedAppUser.id));
          if (duplicatedRemoteSnapshot.exists()) {
            setFormError('해당 이메일은 이미 등록된 Google 계정입니다.');
            return;
          }

          workingUsers = workingUsers.filter(u => u.id !== duplicatedAppUser.id);
          saveAllUsers(workingUsers);
          updateUserAccountsCache(workingUsers);
          setUsers(workingUsers);

          console.warn('[USER_RECREATE_STALE_EMAIL_DUPLICATE_PURGED]', {
            googleEmail,
            staleSourceId: duplicatedAppUser.id,
          });
        } catch (emailDuplicateCheckErr) {
          console.error('[USER_RECREATE_EMAIL_DUPLICATE_CHECK_FAILED]', emailDuplicateCheckErr);
          setFormError('Google 계정의 기존 등록 여부를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.');
          return;
        }
      }
    }

    // 신규 작성인 경우 아이디 중복 체크 및 비밀번호 유효성 검사
    if (!selectedUser) {
      const localDuplicate = workingUsers.find(u => u.id.toLowerCase() === userIdTrimmed.toLowerCase());

      if (localDuplicate) {
        // 삭제 직후 PostgreSQL/로컬 캐시가 잠시 오래된 계정을 들고 있을 수 있으므로
        // Firestore user_accounts 원본을 직접 확인한 뒤 실제 계정이 없으면 stale 캐시로 판단하여 정리합니다.
        try {
          const remoteSnapshot = await getDoc(doc(db, 'user_accounts', localDuplicate.id));

          if (remoteSnapshot.exists()) {
            setFormError('이미 시스템에 등록 및 사용중인 아이디입니다.');
            return;
          }

          workingUsers = workingUsers.filter(
            u => u.id.toLowerCase() !== userIdTrimmed.toLowerCase()
          );
          saveAllUsers(workingUsers);
          updateUserAccountsCache(workingUsers);
          setUsers(workingUsers);

          console.warn('[USER_RECREATE_STALE_DUPLICATE_PURGED]', {
            accountId: userIdTrimmed,
            staleSourceId: localDuplicate.id,
          });
        } catch (duplicateCheckErr) {
          console.error('[USER_RECREATE_REMOTE_DUPLICATE_CHECK_FAILED]', duplicateCheckErr);
          setFormError('기존 계정 존재 여부를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.');
          return;
        }
      }
      
      const pwdVal = formPassword.trim();
      if (!pwdVal) {
        setFormError('초기 계정 비밀번호는 필수 입력 사안입니다.');
        return;
      }

      if (shouldCreateFirebasePasswordAccount) {
        if (pwdVal.length < 6) {
          setFormError('Firebase Auth 계정을 생성하려면 비밀번호는 최소 6자 이상이어야 합니다.');
          return;
        }
      } else {
        if (pwdVal.length < 4) {
          setFormError('비밀번호는 최소 4자 이상으로 지정해야 합니다.');
          return;
        }
      }
    }

    let authAlreadyExists = false;
    let authProviderDisabled = false;

    // 신규 등록 시 Firebase Auth 연동 및 Admin Firestore 동기화 (체크박스가 켜진 경우에만 실행)
    if (!selectedUser && shouldCreateFirebasePasswordAccount) {
      setIsSyncing(true);
      try {
        const email = userIdTrimmed.includes('@') ? userIdTrimmed : `${userIdTrimmed}@safety.local`;
        const pwdVal = formPassword.trim();

        const tempAppName = `tempApp_${Date.now()}`;
        const tempApp = initializeApp(firebaseConfig, tempAppName);
        const tempAuth = getAuth(tempApp);

        // 1. Firebase Auth 내 신원 생성
        const userCredential = await createUserWithEmailAndPassword(tempAuth, email, pwdVal);
        const newUid = userCredential.user.uid;
        await signOut(tempAuth);
        await deleteApp(tempApp);

        logEvent('FIREBASE_AUTH', `Successfully created Auth credential for ID: ${userIdTrimmed} (UID: ${newUid})`);

        // 2. Requirement 5: "관리자 계정 생성 시에만 Firebase Auth 사용자 생성과 Firestore users 문서 생성을 함께 처리할 것."
        if (formRole === 'admin') {
          const userDocRef = doc(db, 'users', newUid);
          await setDoc(userDocRef, {
            uid: newUid,
            id: userIdTrimmed,
            role: 'admin',
            email: email,
            plantId: null,
            plantName: null,
            region: null,
            updatedAt: new Date().toISOString()
          });
          logEvent('FIREBASE_FIRESTORE', `Successfully created Firestore 'users' document for admin UID: ${newUid}`);
        }
      } catch (authCreateErr: any) {
        console.error('Firebase account registration failed:', authCreateErr);
        const errCode = authCreateErr.code || '';
        const errMsg = authCreateErr.message || '';

        if (errCode === 'auth/email-already-in-use') {
          const checkEmail = userIdTrimmed.includes('@') ? userIdTrimmed : `${userIdTrimmed}@safety.local`;

          // Firebase Auth의 인증 신원은 앱 사용자관리 계정을 삭제해도 남아 있을 수 있습니다.
          // 이는 정상이며, 앱 권한 계정을 다시 등록한 뒤 다음 Google 로그인에서 기존 UID와 재연결하면 됩니다.
          console.warn('[FIREBASE_AUTH_IDENTITY_ALREADY_EXISTS_REUSE_ALLOWED]', {
            checkEmail,
            googleEmail,
          });
          authAlreadyExists = true;
        } else if (errCode === 'auth/operation-not-allowed' || errMsg.includes('operation-not-allowed')) {
          console.warn('[FIREBASE_EMAIL_PASSWORD_PROVIDER_DISABLED_LINK_ONLY]', {
            googleEmail,
          });
          authProviderDisabled = true;
        } else {
          setIsSyncing(false);
          setFormError(`인증 서버 계정 생성 실패: ${errMsg || authCreateErr}`);
          return;
        }
      }
    }

    let updatedList: UserAccount[];

    const workplaceIdMatch = WORKPLACES.find(wp => wp.name === formSiteName)?.id || '';
    const isAdminRole = formRole === 'admin' || formRole === '최고 관리자' || formRole === '관리자';
    const finalName = formRole === 'admin' ? '최고 관리자' : (formSiteName || '사업장 사용자');

    console.log("[USER_DUTY_ROLE_SAVE_REQUEST]", {
      accountId: selectedUser?.id || userIdTrimmed,
      previousRole: selectedUser?.safetyDutyRole,
      formRole: formSafetyDutyRole,
      normalizedRole: normalizeSafetyDutyRole(formSafetyDutyRole)
    });

    if (selectedUser) {
      // 1. 기존 정보 편집 수정
      const previousDutyRole = normalizeSafetyDutyRole(selectedUser.safetyDutyRole);
      const nextDutyRole = normalizeSafetyDutyRole(formSafetyDutyRole);
      const nextHistory = previousDutyRole !== nextDutyRole
        ? [
            ...(selectedUser.safetyDutyRoleHistory || []),
            {
              previousRole: previousDutyRole,
              newRole: nextDutyRole,
              updatedByUid: auth.currentUser?.uid || currentUserId,
              updatedByName: currentUserId,
              updatedAt: new Date().toISOString()
            }
          ]
        : selectedUser.safetyDutyRoleHistory || [];

      const incidentApprovalAssignmentData: IncidentApprovalAssignment | undefined = formIncidentApprovalRoles.length > 0 ? {
        roles: formIncidentApprovalRoles,
        scope: formIncidentApprovalScope,
        workplaceId: formIncidentApprovalScope === 'workplace' ? (formIncidentApprovalWorkplaceId || workplaceIdMatch || undefined) : null,
        workplaceName: formIncidentApprovalScope === 'workplace' ? (formSiteName || '사업장') : '본사/전사',
        isPrimary: formIncidentApprovalIsPrimary,
        isActive: formIsActive
      } : undefined;

      updatedList = users.map(u => {
        if (u.id === selectedUser.id) {
          return removeUndefinedDeep({
            ...u,
            name: finalName,
            displayName: finalName,
            role: isAdminRole ? 'admin' : formRole,
            safetyDutyRole: !isAdminRole && formRole === 'site' ? nextDutyRole : undefined,
            safetyDutyRoleHistory: !isAdminRole && formRole === 'site' ? nextHistory : u.safetyDutyRoleHistory,
            scope: isAdminRole ? 'all' : 'workplace',
            isAdmin: isAdminRole,
            permissions: isAdminRole 
              ? ['all'] 
              : formRole === 'viewer' 
              ? ['view_own_result'] 
              : ['view_own_result', 'edit_own_site_status'],
            siteName: isAdminRole ? null : formSiteName,
            workplaceName: isAdminRole ? null : formSiteName,
            workplaceId: isAdminRole ? undefined : workplaceIdMatch,
            isActive: formIsActive,
            email: googleEmail || u.email,
            googleEmail: googleEmail || u.googleEmail,
            authEmail: googleEmail || u.authEmail,
            authProvider: googleEmail ? 'google' : u.authProvider || 'internal',
            canCloudSync: !!googleEmail || u.canCloudSync,
            incidentApprovalAssignment: incidentApprovalAssignmentData,
            updatedAt: new Date().toISOString()
          });
        }
        return u;
      });
      logEvent('USER_UPDATE', `Updated user account ID: ${selectedUser.id}`);
    } else {
      // 2. 신규 가입 개척
      const nextDutyRole = !isAdminRole && formRole === 'site' ? normalizeSafetyDutyRole(formSafetyDutyRole) : undefined;
      const incidentApprovalAssignmentData: IncidentApprovalAssignment | undefined = formIncidentApprovalRoles.length > 0 ? {
        roles: formIncidentApprovalRoles,
        scope: formIncidentApprovalScope,
        workplaceId: formIncidentApprovalScope === 'workplace' ? (formIncidentApprovalWorkplaceId || workplaceIdMatch || undefined) : null,
        workplaceName: formIncidentApprovalScope === 'workplace' ? (formSiteName || '사업장') : '본사/전사',
        isPrimary: formIncidentApprovalIsPrimary,
        isActive: formIsActive
      } : undefined;

      const newUser: UserAccount = removeUndefinedDeep({
        id: userIdTrimmed,
        loginId: userIdTrimmed,
        name: finalName,
        displayName: finalName,

        // 내부 ID/PW 로그인용
        password: formPassword.trim(),

        // Google 로그인 매칭용
        email: googleEmail,
        googleEmail: googleEmail,
        authEmail: googleEmail,
        authProvider: googleEmail ? 'google' : 'internal',

        // 권한
        role: isAdminRole ? 'admin' : formRole,
        safetyDutyRole: nextDutyRole,
        scope: isAdminRole ? 'all' : 'workplace',
        isAdmin: isAdminRole,
        permissions: isAdminRole 
          ? ['all'] 
          : formRole === 'viewer' 
          ? ['view_own_result'] 
          : ['view_own_result', 'edit_own_site_status'],

        // 상태
        canCloudSync: !!googleEmail,
        canSave: true,
        approved: true,
        isActive: formIsActive,

        // 사업장 정보
        workplaceId: isAdminRole ? undefined : workplaceIdMatch,
        workplaceName: isAdminRole ? undefined : formSiteName,
        siteName: isAdminRole ? undefined : formSiteName,

        // Auth 참고 상태
        authAlreadyExists: authAlreadyExists || false,
        authProviderDisabled: authProviderDisabled || false,

        incidentApprovalAssignment: incidentApprovalAssignmentData,

        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
      updatedList = [...workingUsers, newUser];
      logEvent('USER_CREATE', `Created safety operator account ID: ${userIdTrimmed}`);
    }

    await syncUserListToStorage(updatedList);

    // 사업장 계정인 경우 Firestore 저장값 검증
    const targetAccountId = selectedUser ? selectedUser.id : userIdTrimmed;
    const isTargetSiteAccount = !isAdminRole && formRole === 'site';
    const expectedDutyRole = normalizeSafetyDutyRole(formSafetyDutyRole);

    if (isTargetSiteAccount) {
      try {
        const savedSnapshot = await getDoc(doc(db, 'user_accounts', targetAccountId));
        const persistedRole = savedSnapshot.exists()
          ? normalizeSafetyDutyRole(savedSnapshot.data()?.safetyDutyRole)
          : null;

        console.log('[USER_DUTY_ROLE_SAVE_VERIFIED]', {
          accountId: targetAccountId,
          expectedRole: expectedDutyRole,
          persistedRole
        });

        if (persistedRole !== expectedDutyRole) {
          console.error('[USER_DUTY_ROLE_SAVE_FAILED]', {
            accountId: targetAccountId,
            expectedRole: expectedDutyRole,
            persistedRole
          });
          throw new Error('담당 역할이 Firestore에 정상적으로 저장되지 않았습니다.');
        }
      } catch (verifyErr: any) {
        console.error('[USER_DUTY_ROLE_SAVE_FAILED]', {
          accountId: targetAccountId,
          expectedRole: expectedDutyRole,
          error: verifyErr
        });
        alert('담당 역할 저장을 완료하지 못했습니다. 네트워크 연결과 Firestore 권한을 확인한 후 다시 시도해 주세요.');
        return;
      }
    }

    setIsEditModalOpen(false);

    // 저장 성공 메시지 노출
    const roleLabel = getSafetyDutyRoleLabel(expectedDutyRole);
    if (!selectedUser) {
      if (shouldCreateFirebasePasswordAccount) {
        if (authAlreadyExists) {
          alert(`이미 인증 서버에 등록된 사용자ID 계정입니다. 동일한 사용자ID로 정보 저장을 완료했으며, 담당 역할은 '${roleLabel}'(으)로 지정되었습니다.`);
        } else if (authProviderDisabled) {
          alert(`Firebase Email/Password 인증 계정은 생성하지 않았습니다.\nGoogle 계정 연결 방식으로 사용자 계정 및 담당 역할('${roleLabel}')이 정상 저장되었습니다.`);
        } else {
          alert(`사용자 계정이 저장되었으며, 담당 역할이 '${roleLabel}'(으)로 지정되었습니다.\n등록된 Google 계정으로 로그인하면 해당 권한이 적용됩니다.`);
        }
      } else {
        alert(`사용자 계정이 저장되었으며, 담당 역할이 '${roleLabel}'(으)로 지정되었습니다.\n등록된 Google 계정으로 로그인하면 해당 권한이 적용됩니다.`);
      }
    } else {
      if (isTargetSiteAccount) {
        alert(`사용자 계정의 담당 역할이 '${roleLabel}'(으)로 변경되었습니다.`);
      } else {
        alert('사용자 계정이 정상적으로 수정되었습니다.');
      }
    }

    resetFormStates();
  };

  /**
   * 유저 계정 상태값을 온/오프 상태로 즉시 변경합니다.
   * @function toggleUserActiveState
   * @param {string} id - 활성화/비활성화 토글 대상 아이디
   */
  const toggleUserActiveState = (id: string) => {
    logFunctionCall('UserManagement.toggleUserActiveState', { id });
    if (id === currentUserId) {
      alert('접속해 있는 자기 자신은 비활성화 처리할 수 없습니다.');
      return;
    }

    const updatedList = users.map(u => {
      if (u.id === id) {
        const nextState = !u.isActive;
        logEvent('USER_STATE_TOGGLE', `Account ${id} active state flipped to ${nextState}`);
        return { ...u, isActive: nextState, updatedAt: new Date().toISOString() };
      }
      return u;
    });
    syncUserListToStorage(updatedList);
  };

  /**
   * 사용자 계정을 전체 시스템 영구 리스트 데이터에서 격출(삭제)합니다.
   * @function deleteUserAccount
   * @param {string} id - 삭제 수순 아이디
   */
  const deleteUserAccount = async (id: string) => {
    logFunctionCall('UserManagement.deleteUserAccount', { id });
    if (id === currentUserId) {
      alert('접속중인 본인 최상단 관리자 계정은 삭제 처리할 수 없습니다.');
      return;
    }

    setIsSyncing(true);
    try {
      const updatedList = users.filter(u => u.id !== id);
      const success = await syncUserListToStorage(updatedList, id);
      if (success) {
        // TTL/메모리 캐시를 우회하여 Firestore 원본을 다시 읽고 삭제 완료를 검증합니다.
        invalidateUserAccountsCache();
        invalidateUsersProfilesCache();

        const verifiedRemoteList = await syncUserAccountsFromRemote(db, true);
        const stillExists = verifiedRemoteList.some(
          u => u.id.toLowerCase() === id.toLowerCase()
        );

        if (stillExists) {
          throw new Error(`삭제 검증 실패: user_accounts/${id} 문서가 원격에 아직 남아 있습니다.`);
        }

        setUsers(verifiedRemoteList);

        try {
          const refreshedProfiles = await syncUsersProfilesFromRemote(db, true);
          setUsersProfiles(refreshedProfiles || []);
        } catch (profileRefreshErr) {
          console.warn('[USER_DELETE_PROFILE_REFRESH_FAILED]', profileRefreshErr);
        }

        logEvent('USER_DELETE', `Deleted account ID: ${id} and verified remote removal`);
        alert(`사용자 계정 (ID: ${id})이 정상적으로 완전히 삭제되었습니다. 동일 ID/Google 계정으로 다시 등록할 수 있습니다.`);
        setDeleteTargetAccount(null);
      }
    } catch (err: any) {
      console.error('Failed to delete user account:', err);
    } finally {
      setIsSyncing(false);
    }
  };

  /**
   * Google 계정 연결 이전 및 복구 실행 함수
   */
  const handleGoogleAccountMigration = async (e: React.FormEvent) => {
    e.preventDefault();
    logFunctionCall('UserManagement.handleGoogleAccountMigration', { 
      email: migrationGoogleEmail, 
      target: migrationTargetNewId, 
      source: migrationSourceOldId 
    });
    
    setMigrationError('');
    setMigrationStatus('running');

    const normEmail = migrationGoogleEmail.trim().toLowerCase();
    const newId = migrationTargetNewId.trim();
    const oldId = migrationSourceOldId.trim();

    if (!normEmail || !newId) {
      setMigrationError('Google 이메일과 대상 신규 사용자ID는 필수 입력값입니다.');
      setMigrationStatus('failed');
      return;
    }

    try {
      const accountsColl = collection(db, 'user_accounts');
      const queries = [
        query(accountsColl, where('googleEmail', '==', normEmail)),
        query(accountsColl, where('authEmail', '==', normEmail)),
        query(accountsColl, where('email', '==', normEmail))
      ];

      const foundDocsMap = new Map<string, any>();
      for (const q of queries) {
        const snap = await getDocs(q);
        snap.forEach(d => {
          foundDocsMap.set(d.id, { id: d.id, ...(d.data() as any) });
        });
      }

      if (oldId && !foundDocsMap.has(oldId)) {
        const oldSnap = await getDoc(doc(db, 'user_accounts', oldId));
        if (oldSnap.exists()) {
          foundDocsMap.set(oldSnap.id, { id: oldSnap.id, ...(oldSnap.data() as any) });
        }
      }

      const matchedAccounts = Array.from(foundDocsMap.values());
      logEvent('MIGRATION_DIAGNOSTICS', `Found ${matchedAccounts.length} matching accounts for email: ${normEmail}`);

      const targetDocSnap = await getDoc(doc(db, 'user_accounts', newId));
      if (!targetDocSnap.exists()) {
        throw new Error(`대상 신규 사용자ID [${newId}] 계정이 존재하지 않습니다. 먼저 신규 사용자ID로 계정을 생성해 주십시오.`);
      }
      const targetAccountData = { id: targetDocSnap.id, ...(targetDocSnap.data() as any) };

      let sourceAccount = null;
      if (oldId) {
        sourceAccount = matchedAccounts.find(a => a.id === oldId);
        if (!sourceAccount) {
          const directOldSnap = await getDoc(doc(db, 'user_accounts', oldId));
          if (directOldSnap.exists()) {
            sourceAccount = { id: directOldSnap.id, ...(directOldSnap.data() as any) };
          }
        }
      } else {
        sourceAccount = matchedAccounts.find(a => a.id !== newId);
      }

      const uids = matchedAccounts.map(a => a.authUid).filter(Boolean) as string[];
      const uniqueUids = Array.from(new Set(uids));

      if (uniqueUids.length > 1) {
        const conflictDetails = matchedAccounts
          .filter(a => a.authUid)
          .map(a => `${a.id}(UID: ${a.authUid})`)
          .join(', ');
        throw new Error(`이메일 [${normEmail}]과 연결된 서로 다른 Firebase UID가 여러 개 발견되어 자동으로 이전을 처리할 수 없습니다. (충돌 계정: ${conflictDetails})`);
      }

      const activeUid = uniqueUids.length === 1 ? uniqueUids[0] : (sourceAccount?.authUid || null);

      if (sourceAccount && sourceAccount.id === newId) {
        throw new Error(`기존 사용자ID와 신규 사용자ID가 동일합니다. (${newId})`);
      }

      const batch = writeBatch(db);

      const resolvedProvider = 'google';
      const resolvedLinkStatus = activeUid ? 'linked' : 'pending';

      const targetRef = doc(db, 'user_accounts', newId);
      const updatedTargetData = {
        ...targetAccountData,
        id: newId,
        loginId: newId,
        googleEmail: normEmail,
        authEmail: normEmail,
        authUid: activeUid || null,
        authProvider: resolvedProvider,
        googleLinkStatus: resolvedLinkStatus,
        updatedAt: new Date().toISOString()
      };
      
      batch.set(targetRef, removeUndefinedDeep(updatedTargetData), { merge: true });

      if (sourceAccount && sourceAccount.id !== newId) {
        const sourceRef = doc(db, 'user_accounts', sourceAccount.id);
        batch.delete(sourceRef);
        logEvent('MIGRATION_BATCH', `Queue delete for old user_accounts/${sourceAccount.id}`);
      }

      if (activeUid) {
        const usersRef = doc(db, 'users', activeUid);
        const usersProfileData = {
          uid: activeUid,
          authUid: activeUid,
          id: newId,
          loginId: newId,
          email: normEmail,
          googleEmail: normEmail,
          authEmail: normEmail,
          authProvider: 'google',
          role: targetAccountData.role || 'site',
          scope: targetAccountData.scope || 'workplace',
          isAdmin: targetAccountData.isAdmin || false,
          isActive: targetAccountData.isActive !== false,
          approved: targetAccountData.approved !== false,
          isApproved: targetAccountData.isApproved !== false,
          canSave: targetAccountData.canSave !== false,
          canCloudSync: targetAccountData.canCloudSync !== false,
          permissions: targetAccountData.permissions || ['view_own_result', 'edit_own_site_status'],
          siteId: targetAccountData.siteId || null,
          siteName: targetAccountData.siteName || null,
          updatedAt: new Date().toISOString(),
          lastLoginAt: targetAccountData.lastLoginAt || new Date().toISOString()
        };
        batch.set(usersRef, removeUndefinedDeep(usersProfileData), { merge: true });
        logEvent('MIGRATION_BATCH', `Queue update for users/${activeUid} profile mapping to ID: ${newId}`);
      }

      await batch.commit();

      logEvent('MIGRATION_SUCCESS', `Successfully migrated Google Account ${normEmail} from ${sourceAccount?.id || 'none'} to ${newId}`);
      
      localStorage.removeItem('safety_guardians_users_accounts');
      localStorage.removeItem('safety_guardians_user_accounts_cache');

      const remoteList = await syncUserAccountsFromRemote(db);
      setUsers(remoteList);

      setMigrationStatus('success');
      alert(`Google 계정 연결 이전 및 복구가 완료되었습니다!\n이메일: ${normEmail}\n${sourceAccount ? `기존 ID: ${sourceAccount.id} ➜ ` : ''}신규 ID: ${newId}\n상태: ${resolvedLinkStatus === 'linked' ? '연결 완료 (즉시 로그인 가능)' : '대기 상태 (최초 로그인 시 연동 완료)'}`);
      
      setMigrationGoogleEmail('');
      setMigrationTargetNewId('');
      setMigrationSourceOldId('');
      setIsMigrationModalOpen(false);
      setMigrationStatus('idle');

    } catch (err: any) {
      console.error('[MIGRATION_FAILED]', err);
      setMigrationError(err.message || String(err));
      setMigrationStatus('failed');
    }
  };

  /**
   * Google 연결 정보 자가 진단/검사 실행 함수
   */
  const runGoogleLinkDiagnostics = async () => {
    setIsDiagnosing(true);
    setDiagnosticsRun(true);
    setDiagnosticIssues([]);

    try {
      const accountsSnap = await getDocs(collection(db, 'user_accounts'));
      const usersSnap = await getDocs(collection(db, 'users'));

      const accountsList = accountsSnap.docs.map(d => ({ id: d.id, ...d.data() as any }));
      const usersList = usersSnap.docs.map(d => ({ id: d.id, ...d.data() as any }));

      const issues: any[] = [];

      // 1. Google 이메일 중복 등록 검사
      const emailGroups = new Map<string, any[]>();
      accountsList.forEach(acc => {
        const email = (acc.googleEmail || acc.authEmail || acc.email || '').trim().toLowerCase();
        if (email) {
          if (!emailGroups.has(email)) emailGroups.set(email, []);
          emailGroups.get(email)!.push(acc);
        }
      });

      emailGroups.forEach((accs, email) => {
        if (accs.length > 1) {
          issues.push({
            id: `dup_email_${email}`,
            type: 'duplicate_email',
            title: 'Google 이메일 중복 등록',
            description: `이메일 [${email}]이 여러 사용자 ID(${accs.map(a => a.id).join(', ')})에 중복 매핑되어 있습니다.`,
            severity: 'high',
            details: { email, accounts: accs }
          });
        }
      });

      // 2. Firebase Auth UID 중복 연결 검사
      const uidGroups = new Map<string, any[]>();
      accountsList.forEach(acc => {
        if (acc.authUid) {
          if (!uidGroups.has(acc.authUid)) uidGroups.set(acc.authUid, []);
          uidGroups.get(acc.authUid)!.push(acc);
        }
      });

      uidGroups.forEach((accs, uid) => {
        if (accs.length > 1) {
          issues.push({
            id: `dup_uid_${uid}`,
            type: 'duplicate_uid',
            title: 'Firebase UID 중복 연결',
            description: `Firebase Auth UID [${uid}]가 복수의 사용자 ID(${accs.map(a => a.id).join(', ')})에 중복 연결되어 로그인이 충돌할 수 있습니다.`,
            severity: 'high',
            details: { uid, accounts: accs }
          });
        }
      });

      // 3. UID 계정 ID 불일치 검사
      accountsList.forEach(acc => {
        if (acc.authUid) {
          const userDoc = usersList.find(u => u.id === acc.authUid);
          if (userDoc && (userDoc.id !== acc.id && userDoc.loginId !== acc.id)) {
            issues.push({
              id: `mismatch_${acc.id}`,
              type: 'mismatched_id',
              title: 'UID 계정 ID 불일치',
              description: `사용자관리의 ID는 [${acc.id}]이나, 연결된 users 프로필의 ID는 [${userDoc.id || userDoc.loginId}]로 일치하지 않습니다.`,
              severity: 'high',
              details: { account: acc, userDoc }
            });
          }
        }
      });

      // 4. Stale pending 대기 상태 검사
      accountsList.forEach(acc => {
        if (acc.googleLinkStatus === 'pending') {
          const createdTime = acc.createdAt ? new Date(acc.createdAt).getTime() : 0;
          const now = Date.now();
          const diffDays = createdTime ? (now - createdTime) / (1000 * 60 * 60 * 24) : 999;
          if (diffDays > 3) {
            issues.push({
              id: `stale_pending_${acc.id}`,
              type: 'stale_pending',
              title: '미완료 연결 대기 상태 (Stale Pending)',
              description: `계정 [${acc.id}]이 Google 계정 연동 대기(pending) 상태로 지정된 지 오래 경과(${createdTime ? Math.floor(diffDays) + '일' : '알 수 없음'})되었습니다.`,
              severity: 'low',
              details: { account: acc, diffDays }
            });
          }
        }
      });

      // 5. users 프로필 문서 누락 검사
      accountsList.forEach(acc => {
        if (acc.authUid) {
          const userDocExists = usersList.some(u => u.id === acc.authUid);
          if (!userDocExists) {
            issues.push({
              id: `missing_users_${acc.id}`,
              type: 'missing_users_doc',
              title: 'users 프로필 문서 누락',
              description: `사용자관리 계정 [${acc.id}]에 Google UID가 연결되어 있으나, 보안 검증용 users/{authUid} 문서가 누락되었습니다.`,
              severity: 'medium',
              details: { account: acc }
            });
          }
        }
      });

      // 6. 유령 users 프로필 검사
      usersList.forEach(usr => {
        const matchesAccount = accountsList.some(a => a.id === usr.id || a.loginId === usr.id || a.authUid === usr.id);
        if (!matchesAccount) {
          issues.push({
            id: `orphaned_users_${usr.id}`,
            type: 'orphaned_users_doc',
            title: '유령/고립된 users 프로필 문서',
            description: `users 컬렉션에 UID [${usr.id}] 프로필이 존재하지만, 대응되는 사용자관리 계정이 없습니다.`,
            severity: 'medium',
            details: { userDoc: usr }
          });
        }
      });

      setDiagnosticIssues(issues);
    } catch (err: any) {
      console.error('[DIAGNOSTICS_FAILED]', err);
      alert(`무결성 검사 중 오류 발생: ${err.message || err}`);
    } finally {
      setIsDiagnosing(false);
    }
  };

  /**
   * Google 자가 복구 실행 함수
   */
  const executeDiagnosticRecovery = async (issue: any) => {
    logFunctionCall('UserManagement.executeDiagnosticRecovery', { issueId: issue.id, type: issue.type });

    if (!confirm(`[복구 확인] ${issue.title} 문제를 자동으로 교정 및 복구하시겠습니까?\n이 작업은 Firestore 데이터를 변경합니다.`)) {
      return;
    }

    setIsSyncing(true);
    try {
      const batch = writeBatch(db);

      if (issue.type === 'duplicate_email') {
        const { email, accounts } = issue.details;
        const choices = accounts.map((a: any) => a.id).join(', ');
        const keepId = prompt(`중복된 이메일 [${email}]을 유지할 하나의 계정 ID를 입력해 주십시오.\n입력하지 않은 나머지 계정에서는 이메일 설정이 해제됩니다.\n(후보: ${choices})`);
        
        if (!keepId) {
          setIsSyncing(false);
          return;
        }

        const cleanKeepId = keepId.trim();
        const keepAccount = accounts.find((a: any) => a.id === cleanKeepId);
        if (!keepAccount) {
          alert('올바른 계정 ID를 선택하지 않았습니다.');
          setIsSyncing(false);
          return;
        }

        accounts.forEach((a: any) => {
          const ref = doc(db, 'user_accounts', a.id);
          if (a.id === cleanKeepId) {
            batch.set(ref, { 
              googleEmail: email, 
              authEmail: email, 
              updatedAt: new Date().toISOString() 
            }, { merge: true });
          } else {
            batch.set(ref, { 
              googleEmail: null, 
              authEmail: null, 
              googleLinkStatus: null,
              authUid: null,
              updatedAt: new Date().toISOString() 
            }, { merge: true });
          }
        });

      } else if (issue.type === 'duplicate_uid') {
        const { uid, accounts } = issue.details;
        const choices = accounts.map((a: any) => a.id).join(', ');
        const keepId = prompt(`중복된 UID [${uid}]를 유지할 사용자 ID를 입력하십시오.\n나머지 계정의 UID 연결은 해제됩니다.\n(후보: ${choices})`);

        if (!keepId) {
          setIsSyncing(false);
          return;
        }

        const cleanKeepId = keepId.trim();
        const keepAccount = accounts.find((a: any) => a.id === cleanKeepId);
        if (!keepAccount) {
          alert('올바른 계정 ID를 선택하지 않았습니다.');
          setIsSyncing(false);
          return;
        }

        accounts.forEach((a: any) => {
          const ref = doc(db, 'user_accounts', a.id);
          if (a.id === cleanKeepId) {
            batch.set(ref, { 
              authUid: uid, 
              googleLinkStatus: 'linked',
              updatedAt: new Date().toISOString() 
            }, { merge: true });
          } else {
            batch.set(ref, { 
              authUid: null, 
              googleLinkStatus: null,
              updatedAt: new Date().toISOString() 
            }, { merge: true });
          }
        });

      } else if (issue.type === 'mismatched_id') {
        const { account, userDoc } = issue.details;
        const userRef = doc(db, 'users', account.authUid);
        batch.set(userRef, {
          id: account.id,
          loginId: account.id,
          role: account.role || 'site',
          scope: account.scope || 'workplace',
          isAdmin: account.isAdmin || false,
          isActive: account.isActive !== false,
          updatedAt: new Date().toISOString()
        }, { merge: true });

      } else if (issue.type === 'stale_pending') {
        const { account } = issue.details;
        const ref = doc(db, 'user_accounts', account.id);
        batch.set(ref, {
          googleLinkStatus: null,
          updatedAt: new Date().toISOString()
        }, { merge: true });

      } else if (issue.type === 'missing_users_doc') {
        const { account } = issue.details;
        const userRef = doc(db, 'users', account.authUid);
        const usersProfileData = {
          uid: account.authUid,
          authUid: account.authUid,
          id: account.id,
          loginId: account.id,
          email: account.googleEmail || account.authEmail || account.email || '',
          googleEmail: account.googleEmail || '',
          authEmail: account.authEmail || '',
          authProvider: 'google',
          role: account.role || 'site',
          scope: account.scope || 'workplace',
          isAdmin: account.isAdmin || false,
          isActive: account.isActive !== false,
          approved: account.approved !== false,
          isApproved: account.isApproved !== false,
          canSave: account.canSave !== false,
          canCloudSync: account.canCloudSync !== false,
          permissions: account.permissions || ['view_own_result', 'edit_own_site_status'],
          siteId: account.siteId || null,
          siteName: account.siteName || null,
          updatedAt: new Date().toISOString()
        };
        batch.set(userRef, removeUndefinedDeep(usersProfileData));

      } else if (issue.type === 'orphaned_users_doc') {
        const { userDoc } = issue.details;
        const userRef = doc(db, 'users', userDoc.id);
        batch.delete(userRef);
      }

      await batch.commit();
      
      localStorage.removeItem('safety_guardians_users_accounts');
      localStorage.removeItem('safety_guardians_user_accounts_cache');

      alert('성공적으로 자가 교정 및 무결성 복구 처리가 완료되었습니다!');
      await runGoogleLinkDiagnostics();
      
      const remoteList = await syncUserAccountsFromRemote(db);
      setUsers(remoteList);

    } catch (err: any) {
      console.error('[RECOVERY_FAILED]', err);
      alert(`무결성 교정 복구 중 오류 발생: ${err.message || err}`);
    } finally {
      setIsSyncing(false);
    }
  };

  /**
   * 독자 비밀번호 변경 폼 제출 수행
   * @function handlePasswordChangeSubmit
   */
  const handlePasswordChangeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    logFunctionCall('UserManagement.handlePasswordChangeSubmit', { userId: selectedUser?.id });
    setPasswordError('');

    const newPwTrimmed = newPasswordValue.trim();
    if (!selectedUser) return;
    if (!newPwTrimmed) {
      setPasswordError('교체 적용할 신규 보안 번호를 입력하십시오.');
      return;
    }

    const updatedList = users.map(u => {
      if (u.id === selectedUser.id) {
        logEvent('USER_PASSWORD_CHANGE', `Changed user ${selectedUser.id} password securely`);
        return { ...u, password: newPwTrimmed, updatedAt: new Date().toISOString() };
      }
      return u;
    });

    syncUserListToStorage(updatedList);
    setIsPasswordModalOpen(false);
    setSelectedUser(null);
    setNewPasswordValue('');
  };

  /**
   * 입력 폼 변수 초기화 수순
   * @function resetFormStates
   */
  const resetFormStates = () => {
    logFunctionCall('UserManagement.resetFormStates');
    setSelectedUser(null);
    setFormId('');
    setFormPassword('');
    setFormRole('site');
    setFormSafetyDutyRole(DEFAULT_SAFETY_DUTY_ROLE);
    setFormSiteName('');
    setFormGoogleEmail('');
    setFormIsActive(true);
    setFormError('');
    setShouldCreateFirebasePasswordAccount(false);

    setFormIncidentApprovalRoles([]);
    setFormIncidentApprovalScope('workplace');
    setFormIncidentApprovalWorkplaceId('');
    setFormIncidentApprovalIsPrimary(true);
  };

  /**
   * 신규 생성 폼 팝업 트리거
   * @function openCreateMode
   */
  const openCreateMode = () => {
    logFunctionCall('UserManagement.openCreateMode');
    resetFormStates();
    setIsEditModalOpen(true);
  };

  /**
   * 기존 유저 세부 데이터 수정 모달 오픈
   * @function openEditMode
   * @param {UserAccount} userAccount 수정 대상 유저 레코드
   */
  const openEditMode = (userAccount: UserAccount) => {
    logFunctionCall('UserManagement.openEditMode', { userId: userAccount.id });
    setSelectedUser(userAccount);
    setFormId(userAccount.id);
    setFormPassword(''); // 비밀번호 노출 차단을 위해 빈칸 로딩하며 단독 팝업서 수정 지원
    setFormRole(userAccount.role);
    setFormSafetyDutyRole(normalizeSafetyDutyRole(userAccount.safetyDutyRole));
    setFormSiteName(userAccount.siteName || '');
    setFormGoogleEmail(userAccount.googleEmail || '');
    setFormIsActive(userAccount.isActive);
    setFormError('');

    const assignment = userAccount.incidentApprovalAssignment || (userAccount.incidentApprovalAssignments && userAccount.incidentApprovalAssignments[0]);
    setFormIncidentApprovalRoles(assignment?.roles || []);
    setFormIncidentApprovalScope(assignment?.scope || (userAccount.siteName ? 'workplace' : 'headquarter'));
    setFormIncidentApprovalWorkplaceId(assignment?.workplaceId || userAccount.workplaceId || '');
    setFormIncidentApprovalIsPrimary(assignment?.isPrimary !== false);

    setIsEditModalOpen(true);
  };

  /**
   * CSV 내보내기 처리
   */
  const exportUsersToCSV = () => {
    const headers = ['계정ID', 'Google이메일', '사업장명', '시스템권한', '담당역할', '활성상태', '등록일시'];
    const rows = users.map(u => [
      u.id,
      u.googleEmail || u.email || '',
      u.siteName || '',
      u.role === 'admin' ? '최고관리자' : u.role === 'site' ? '사업장사용자' : u.role === 'inspector' ? '점검원' : '뷰어',
      getSafetyDutyRoleLabel(u.safetyDutyRole),
      u.isActive !== false ? '활성' : '비활성',
      u.createdAt || ''
    ]);

    const csvContent = '\uFEFF' + [headers, ...rows].map(row => row.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `safety_guardians_users_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  /**
   * CSV 일괄 가져오기 처리
   */
  const handleCSVImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const text = event.target?.result as string;
        const lines = text.split(/\r?\n/).filter(line => line.trim().length > 0);
        if (lines.length < 2) {
          alert('CSV 파일 데이터가 비어 있거나 형식이 올바르지 않습니다.');
          return;
        }

        const headers = lines[0].split(',').map(h => h.replace(/^["']|["']$/g, '').trim());
        const idIdx = headers.findIndex(h => h.includes('계정') || h.includes('ID') || h.toLowerCase().includes('id'));
        const emailIdx = headers.findIndex(h => h.includes('이메일') || h.includes('email'));
        const siteIdx = headers.findIndex(h => h.includes('사업장') || h.includes('site'));
        const dutyRoleIdx = headers.findIndex(h => h.includes('담당역할') || h.includes('역할') || h.includes('duty'));

        if (idIdx === -1) {
          alert('CSV 파일에서 계정ID 헤더를 찾을 수 없습니다.');
          return;
        }

        let importedCount = 0;
        const updatedList = [...users];

        for (let i = 1; i < lines.length; i++) {
          const cols = lines[i].split(',').map(c => c.replace(/^["']|["']$/g, '').trim());
          const idVal = cols[idIdx];
          if (!idVal) continue;

          const emailVal = emailIdx !== -1 ? cols[emailIdx] : '';
          const siteVal = siteIdx !== -1 ? cols[siteIdx] : '';
          const dutyRoleRaw = dutyRoleIdx !== -1 ? cols[dutyRoleIdx] : '';
          const normalizedDutyRole = normalizeSafetyDutyRole(dutyRoleRaw);

          const existingIdx = updatedList.findIndex(u => u.id.toLowerCase() === idVal.toLowerCase());
          if (existingIdx !== -1) {
            updatedList[existingIdx] = {
              ...updatedList[existingIdx],
              googleEmail: emailVal || updatedList[existingIdx].googleEmail,
              email: emailVal || updatedList[existingIdx].email,
              siteName: siteVal || updatedList[existingIdx].siteName,
              safetyDutyRole: normalizedDutyRole,
              updatedAt: new Date().toISOString()
            };
          } else {
            updatedList.push({
              id: idVal,
              loginId: idVal,
              name: siteVal || idVal,
              role: 'site',
              safetyDutyRole: normalizedDutyRole,
              siteName: siteVal,
              googleEmail: emailVal,
              email: emailVal,
              isActive: true,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString()
            });
          }
          importedCount++;
        }

        await syncUserListToStorage(updatedList);
        alert(`${importedCount}건의 사용자 정보 및 담당 역할이 성공적으로 반영되었습니다.`);
      } catch (err: any) {
        alert(`CSV 가져오기 중 오류 발생: ${err.message || err}`);
      } finally {
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    };
    reader.readAsText(file, 'UTF-8');
  };

  /**
   * 전용 비밀번호 변경 단독 모달 호출
   * @function openPasswordMode
   * @param {UserAccount} userAccount 대상 유저 레코드
   */
  const openPasswordMode = (userAccount: UserAccount) => {
    logFunctionCall('UserManagement.openPasswordMode', { userId: userAccount.id });
    setSelectedUser(userAccount);
    setNewPasswordValue('');
    setPasswordError('');
    setIsPasswordModalOpen(true);
  };

  /**
   * Google 로그인 연결 정보 일괄 동기화 및 자가 복구
   */
  const syncGoogleConnectionsAndRecover = async () => {
    logFunctionCall('UserManagement.syncGoogleConnectionsAndRecover');
    setIsSyncing(true);
    try {
      const accountsSnap = await getDocs(collection(db, 'user_accounts'));
      const usersSnap = await getDocs(collection(db, 'users'));

      const accountsList = accountsSnap.docs.map(d => ({ id: d.id, ...d.data() as UserAccount }));
      const usersList = usersSnap.docs.map(d => ({ id: d.id, ...d.data() as any }));

      let recoveredCount = 0;
      let alreadyLinkedCount = 0;
      let skippedCount = 0;

      const batch = writeBatch(db);

      for (const acc of accountsList) {
        const normEmail = (acc.googleEmail || acc.authEmail || acc.email || '').trim().toLowerCase();

        if (acc.authUid && (acc.connectionStatus === 'linked' || acc.googleLinkStatus === 'linked')) {
          alreadyLinkedCount++;
          continue;
        }

        const matchedUsers = usersList.filter(u => {
          if (acc.authUid && (u.uid === acc.authUid || u.id === acc.authUid)) return true;
          if (u.accountId === acc.id || u.id === acc.id || u.loginId === acc.id) return true;
          const uEmail = (u.googleEmail || u.authEmail || u.email || '').trim().toLowerCase();
          if (normEmail && uEmail === normEmail) return true;
          return false;
        });

        if (matchedUsers.length === 1) {
          const matchedUser = matchedUsers[0];
          const targetUid = matchedUser.uid || matchedUser.authUid || matchedUser.id;

          if (!targetUid) {
            skippedCount++;
            continue;
          }

          const accRef = doc(db, 'user_accounts', acc.id);
          const nowIso = new Date().toISOString();
          const patchAccount = removeUndefinedDeep({
            authUid: targetUid,
            linkedUid: targetUid,
            googleEmail: normEmail || acc.googleEmail || matchedUser.email || '',
            authEmail: normEmail || acc.authEmail || matchedUser.email || '',
            authProvider: 'google',
            connectionStatus: 'linked',
            googleLinkStatus: 'linked',
            linkedAt: acc.linkedAt || matchedUser.updatedAt || nowIso,
            lastLoginAt: acc.lastLoginAt || (acc as any).lastLogin || matchedUser.lastLoginAt || (matchedUser as any).lastLogin || nowIso,
            updatedAt: nowIso
          });
          batch.set(accRef, patchAccount, { merge: true });

          const userRef = doc(db, 'users', targetUid);
          const patchUser = removeUndefinedDeep({
            uid: targetUid,
            authUid: targetUid,
            accountId: acc.id,
            id: acc.id,
            loginId: acc.id,
            email: normEmail || matchedUser.email || acc.googleEmail || '',
            googleEmail: normEmail || matchedUser.googleEmail || acc.googleEmail || '',
            authEmail: normEmail || matchedUser.authEmail || acc.authEmail || '',
            authProvider: 'google',
            role: acc.role || 'site',
            safetyDutyRole: normalizeSafetyDutyRole(acc.safetyDutyRole),
            siteId: acc.siteId || null,
            siteName: acc.siteName || null,
            isActive: acc.isActive !== false,
            lastLoginAt: acc.lastLoginAt || (acc as any).lastLogin || matchedUser.lastLoginAt || nowIso,
            updatedAt: nowIso
          });
          batch.set(userRef, patchUser, { merge: true });

          recoveredCount++;
        } else {
          skippedCount++;
        }
      }

      if (recoveredCount > 0) {
        await batch.commit();
        alert(`Google 연결 동기화 완료:\n- 복구 및 연결 완료: ${recoveredCount}개\n- 기존 연결 유지: ${alreadyLinkedCount}개\n- 매칭 미대상: ${skippedCount}개`);
      } else {
        alert(`Google 연결 동기화 완료:\n- 이미 연결 완료 상태이거나 추가 복구 대상 계정이 없습니다. (기존 연결: ${alreadyLinkedCount}개)`);
      }

      const remoteList = await syncUserAccountsFromRemote(db);
      setUsers(remoteList);

    } catch (err: any) {
      console.error('[SYNC_RECOVER_FAILED]', err);
      alert(`Google 연결 동기화 중 오류가 발생했습니다: ${err.message || err}`);
    } finally {
      setIsSyncing(false);
    }
  };

  /**
   * 단일 계정 Google 연결 상태 재검사
   */
  const recheckSingleUserGoogleConnection = async (account: UserAccount) => {
    logFunctionCall('UserManagement.recheckSingleUserGoogleConnection', { accountId: account.id });
    setIsSyncing(true);
    try {
      const normEmail = (account.googleEmail || account.authEmail || account.email || '').trim().toLowerCase();

      const allAccountsSnap = await getDocs(collection(db, 'user_accounts'));
      const allAccs = allAccountsSnap.docs.map(d => ({ id: d.id, ...d.data() as UserAccount }));

      if (normEmail) {
        const dupAccs = allAccs.filter(a => (a.googleEmail || a.authEmail || a.email || '').trim().toLowerCase() === normEmail);
        if (dupAccs.length > 1) {
          alert(`[연결 오류] 동일한 Google 이메일(${normEmail})이 ${dupAccs.length}개 계정에 중복 등록되어 있습니다. 이메일을 고유하게 수정한 후 다시 시도해 주십시오.`);
          setIsSyncing(false);
          return;
        }
      }

      const usersSnap = await getDocs(collection(db, 'users'));
      const usersList = usersSnap.docs.map(d => ({ id: d.id, ...d.data() as any }));

      const directUid = account.authUid || account.linkedUid;
      const matchedUsers = usersList.filter(u => {
        if (directUid && (u.uid === directUid || u.id === directUid)) return true;
        if (u.accountId === account.id || u.id === account.id || u.loginId === account.id) return true;
        const uEmail = (u.googleEmail || u.authEmail || u.email || '').trim().toLowerCase();
        if (normEmail && uEmail === normEmail) return true;
        return false;
      });

      if (matchedUsers.length === 0) {
        alert(`[로그인 대기] 계정 ID [${account.id}] (${normEmail || '이메일 미지정'})에 매치되는 Google 로그인 프로필이 users 컬렉션에 아직 생성되지 않았습니다.\n해당 사용자가 Google 로그인을 시도하면 자동 연결됩니다.`);
        setIsSyncing(false);
        return;
      }

      if (matchedUsers.length > 1) {
        alert(`[연결 오류] 복수의 Google 사용자 프로필이 이 계정에 매칭되어 자동 연결을 취소했습니다. 최고관리자의 확인이 필요합니다.`);
        setIsSyncing(false);
        return;
      }

      const matchedUser = matchedUsers[0];
      const targetUid = matchedUser.uid || matchedUser.authUid || matchedUser.id;

      if (!targetUid) {
        alert(`[연결 오류] 매치된 Google 프로필에 유효한 Auth UID가 없습니다.`);
        setIsSyncing(false);
        return;
      }

      const nowIso = new Date().toISOString();
      const batch = writeBatch(db);

      const accRef = doc(db, 'user_accounts', account.id);
      batch.set(accRef, removeUndefinedDeep({
        authUid: targetUid,
        linkedUid: targetUid,
        googleEmail: normEmail || account.googleEmail || matchedUser.email || '',
        authEmail: normEmail || account.authEmail || matchedUser.email || '',
        authProvider: 'google',
        connectionStatus: 'linked',
        googleLinkStatus: 'linked',
        linkedAt: account.linkedAt || matchedUser.updatedAt || nowIso,
        lastLoginAt: account.lastLoginAt || (account as any).lastLogin || matchedUser.lastLoginAt || (matchedUser as any).lastLogin || nowIso,
        updatedAt: nowIso
      }), { merge: true });

      const userRef = doc(db, 'users', targetUid);
      batch.set(userRef, removeUndefinedDeep({
        uid: targetUid,
        authUid: targetUid,
        accountId: account.id,
        id: account.id,
        loginId: account.id,
        email: normEmail || matchedUser.email || account.googleEmail || '',
        googleEmail: normEmail || matchedUser.googleEmail || account.googleEmail || '',
        authEmail: normEmail || matchedUser.authEmail || account.authEmail || '',
        authProvider: 'google',
        role: account.role || 'site',
        safetyDutyRole: normalizeSafetyDutyRole(account.safetyDutyRole),
        siteId: account.siteId || null,
        siteName: account.siteName || null,
        isActive: account.isActive !== false,
        lastLoginAt: account.lastLoginAt || (account as any).lastLogin || matchedUser.lastLoginAt || nowIso,
        updatedAt: nowIso
      }), { merge: true });

      await batch.commit();

      alert(`[연결 완료] 계정 [${account.id}]가 Google UID (${targetUid})와 성공적으로 연동 및 최신화되었습니다.`);

      const remoteList = await syncUserAccountsFromRemote(db);
      setUsers(remoteList);

    } catch (err: any) {
      console.error('[RECHECK_FAILED]', err);
      alert(`재검사 중 오류가 발생했습니다: ${err.message || err}`);
    } finally {
      setIsSyncing(false);
    }
  };

  /**
   * 사용자의 Google 계정 연결 상태를 계산하여 적절한 색상 테마 배지를 반환합니다.
   * @function renderGoogleLinkStatus
   * @param {UserAccount} user - 사용자 계정 객체
   * @returns {React.ReactNode} 연결 상태 배지 UI 컴포넌트
   */
  const renderGoogleLinkStatus = (user: UserAccount) => {
    logFunctionCall('UserManagement.renderGoogleLinkStatus', { id: user.id });
    const info = getUserLinkStatusInfo(user, usersProfiles, users);

    if (info.status === 'error') {
      return (
        <span 
          className="inline-flex items-center gap-1.5 py-1 px-2.5 rounded-lg bg-rose-50 text-rose-700 text-[10px] font-extrabold border border-rose-200 cursor-help"
          title={info.detail}
        >
          <AlertCircle className="w-3.5 h-3.5 text-rose-600" />
          연결 오류
        </span>
      );
    }

    if (info.status === 'linked') {
      return (
        <span 
          className="inline-flex items-center gap-1.5 py-1 px-2.5 rounded-lg bg-emerald-50 text-emerald-700 text-[10px] font-extrabold border border-emerald-200/80"
          title={info.detail}
        >
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
          연결 완료
        </span>
      );
    }

    if (info.status === 'pending') {
      return (
        <span 
          className="inline-flex items-center gap-1.5 py-1 px-2.5 rounded-lg bg-amber-50 text-amber-700 text-[10px] font-extrabold border border-amber-200/80 animate-pulse"
          title={info.detail}
        >
          <AlertCircle className="w-3.5 h-3.5 text-amber-500" />
          로그인 대기
        </span>
      );
    }

    return (
      <span 
        className="inline-flex items-center gap-1.5 py-1 px-2.5 rounded-lg bg-slate-100 text-slate-500 text-[10px] font-bold border border-slate-200"
        title={info.detail}
      >
        미연결
      </span>
    );
  };

  return (
    <div className="bg-slate-50 min-h-screen py-6 px-4 sm:px-6 lg:px-8 space-y-6">
      
      {/* 1. 최상단 타이틀 카드 구획 */}
      <div className="bg-white rounded-3xl p-6 border border-slate-200/80 shadow-sm flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-3 bg-indigo-50 rounded-2xl border border-indigo-100 text-indigo-600">
            <Users className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-lg font-black text-slate-800 tracking-tight leading-none">시스템 사용자 관리</h1>
            <p className="text-[11px] text-slate-400 mt-1 font-medium">관리자 계정 및 29개 점검 대상 공장별 사용자의 원활한 접근, 담당 역할, 이메일 통행 제어를 처리합니다.</p>
          </div>
        </div>
        
        <div className="w-full lg:w-auto flex flex-wrap items-center gap-2">
          <button
            onClick={exportUsersToCSV}
            className="inline-flex items-center justify-center gap-1.5 py-2.5 px-3 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 rounded-2xl text-xs font-black transition-all cursor-pointer shadow-xs"
            title="현재 사용자 목록 CSV 내보내기"
          >
            <Download className="w-3.5 h-3.5 text-slate-500" />
            CSV 내보내기
          </button>
          <button
            onClick={() => setIsCsvImportModalOpen(true)}
            className="inline-flex items-center justify-center gap-1.5 py-2.5 px-3 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 rounded-2xl text-xs font-black transition-all cursor-pointer shadow-xs"
            title="CSV 파일 일괄 가져오기"
          >
            <Upload className="w-3.5 h-3.5 text-slate-500" />
            CSV 가져오기
          </button>

          <button
            onClick={() => setIsExcelImportModalOpen(true)}
            className="inline-flex items-center justify-center gap-2 py-2.5 px-3.5 bg-indigo-50 hover:bg-indigo-100/80 text-indigo-700 border border-indigo-200/60 rounded-2xl text-xs font-black transition-all cursor-pointer shadow-xs"
            title="사업장 사용자계정 엑셀파일 일괄반영"
          >
            <FileSpreadsheet className="w-4 h-4 text-indigo-600" />
            엑셀 일괄반영
          </button>
          <button
            onClick={() => {
              setDiagnosticsRun(false);
              setDiagnosticIssues([]);
              setIsDiagnosticsModalOpen(true);
            }}
            className="inline-flex items-center justify-center gap-2 py-2.5 px-3.5 bg-emerald-50 hover:bg-emerald-100/80 text-emerald-700 border border-emerald-200/60 rounded-2xl text-xs font-black transition-all cursor-pointer"
          >
            <Shield className="w-4 h-4 text-emerald-600" />
            무결성 검사
          </button>
          <button
            onClick={() => {
              setMigrationError('');
              setMigrationStatus('idle');
              setIsMigrationModalOpen(true);
            }}
            className="inline-flex items-center justify-center gap-2 py-2.5 px-3.5 bg-amber-50 hover:bg-amber-100/80 text-amber-700 border border-amber-200/60 rounded-2xl text-xs font-black transition-all cursor-pointer"
          >
            <RefreshCw className="w-4 h-4 text-amber-600" />
            Google 계정 이전
          </button>
          <button
            onClick={syncGoogleConnectionsAndRecover}
            className="inline-flex items-center justify-center gap-2 py-2.5 px-3.5 bg-blue-50 hover:bg-blue-100/80 text-blue-700 border border-blue-200/60 rounded-2xl text-xs font-black transition-all cursor-pointer shadow-xs"
            title="users 컬렉션의 Google 로그인 프로필과 user_accounts 연결정보 일괄 동기화"
          >
            <RefreshCw className="w-4 h-4 text-blue-600" />
            Google 연결 동기화
          </button>
          <button
            onClick={openCreateMode}
            className="inline-flex items-center justify-center gap-2 py-2.5 px-4 bg-indigo-600 hover:bg-indigo-500 text-white rounded-2xl text-xs font-black transition-all shadow-md shadow-indigo-600/10 cursor-pointer"
          >
            <UserPlus className="w-4 h-4" />
            신규 사용자 가입
          </button>
        </div>
      </div>

      {/* 담당 역할별 현황 통계 카드 (요구사항 19) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="bg-white p-3.5 rounded-2xl border border-slate-200/80 shadow-xs flex flex-col justify-between">
          <span className="text-[10px] font-bold text-slate-400">안전보건총괄책임자</span>
          <div className="flex items-baseline justify-between mt-2">
            <span className="text-lg font-black text-indigo-700">{roleStats.generalManager}</span>
            <span className="text-[10px] font-semibold text-indigo-500">명</span>
          </div>
        </div>
        <div className="bg-white p-3.5 rounded-2xl border border-slate-200/80 shadow-xs flex flex-col justify-between">
          <span className="text-[10px] font-bold text-slate-400">안전보건관리담당자</span>
          <div className="flex items-baseline justify-between mt-2">
            <span className="text-lg font-black text-teal-700">{roleStats.safetyHealthManager}</span>
            <span className="text-[10px] font-semibold text-teal-500">명</span>
          </div>
        </div>
        <div className="bg-white p-3.5 rounded-2xl border border-slate-200/80 shadow-xs flex flex-col justify-between">
          <span className="text-[10px] font-bold text-slate-400">관리감독자</span>
          <div className="flex items-baseline justify-between mt-2">
            <span className="text-lg font-black text-amber-700">{roleStats.supervisor}</span>
            <span className="text-[10px] font-semibold text-amber-500">명</span>
          </div>
        </div>
        <div className="bg-white p-3.5 rounded-2xl border border-slate-200/80 shadow-xs flex flex-col justify-between">
          <span className="text-[10px] font-bold text-slate-400">위험성평가관리담당자</span>
          <div className="flex items-baseline justify-between mt-2">
            <span className="text-lg font-black text-blue-700">{roleStats.riskAssessmentManager}</span>
            <span className="text-[10px] font-semibold text-blue-500">명</span>
          </div>
        </div>
        <div className="bg-white p-3.5 rounded-2xl border border-slate-200/80 shadow-xs flex flex-col justify-between">
          <span className="text-[10px] font-bold text-slate-400">일반사용자</span>
          <div className="flex items-baseline justify-between mt-2">
            <span className="text-lg font-black text-slate-700">{roleStats.generalUser}</span>
            <span className="text-[10px] font-semibold text-slate-500">명</span>
          </div>
        </div>
        <div className="bg-indigo-900 text-white p-3.5 rounded-2xl border border-indigo-950 shadow-xs flex flex-col justify-between">
          <span className="text-[10px] font-bold text-indigo-300">전체 사업장 계정</span>
          <div className="flex items-baseline justify-between mt-2">
            <span className="text-lg font-black text-white">{roleStats.siteTotal}</span>
            <span className="text-[10px] font-semibold text-indigo-200">/ 총 {roleStats.total}명</span>
          </div>
        </div>
      </div>

      {/* Google 계정 연결 방법 안내 카드 */}
      <div className="bg-slate-900 text-white rounded-3xl p-5 border border-slate-800 shadow-md">
        <h2 className="text-xs font-black text-indigo-400 mb-2 uppercase tracking-wider flex items-center gap-1.5">
          <RefreshCw className="w-4 h-4 text-indigo-400 animate-spin-slow" />
          Google 계정 간편 연동 가이드 (Firebase Auth 기반)
        </h2>
        <ol className="list-decimal list-inside text-[11px] text-slate-300 space-y-1 font-medium">
          <li><strong>Firebase 설정</strong>: <code className="bg-slate-800 px-1 py-0.5 rounded text-indigo-300 font-semibold font-mono text-[10px]">Authentication &gt; Sign-in method</code>에서 Google 로그인을 활성화합니다.</li>
          <li><strong>이메일 및 담당 역할 등록</strong>: 아래 목록에서 사업장 담당자의 Google 이메일과 <strong>담당 역할</strong>(안전보건총괄책임자, 관리감독자 등)을 지정합니다.</li>
          <li><strong>자동 연결 및 수신</strong>: 담당자가 Google 로그인 시 연동이 완료되며, 공지사항 발송 시 선택한 담당 역할 수신자에게 메시지가 전송됩니다.</li>
        </ol>
      </div>

      {/* 2. 대시보드 리스트 바디 상부 조작선 */}
      <div className="bg-white rounded-3xl border border-slate-200/80 shadow-sm overflow-hidden">
        
        {/* 검색 및 필터 바 */}
        <div className="p-4 bg-slate-50/50 border-b border-slate-100 flex flex-col xl:flex-row items-stretch xl:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 flex-1">
            {/* 검색 인풋 */}
            <div className="relative flex-1 min-w-[200px] max-w-xs">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-2.5" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="ID, 구글이메일, 사업장명, 담당역할 검색..."
                className="w-full pl-9 pr-4 py-1.5 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 placeholder-slate-400 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
              />
            </div>

            {/* 담당 역할 필터 */}
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-bold text-slate-400 shrink-0">담당 역할:</span>
              <select
                value={dutyRoleFilter}
                onChange={(e) => setDutyRoleFilter(e.target.value)}
                className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 focus:outline-none focus:border-indigo-500 cursor-pointer"
              >
                <option value="ALL">전체 담당 역할 (전체 보기)</option>
                {SAFETY_DUTY_ROLES.map(role => (
                  <option key={role.value} value={role.value}>
                    {role.label}
                  </option>
                ))}
              </select>
            </div>

            {/* 소속 사업장 필터 */}
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-bold text-slate-400 shrink-0">사업장:</span>
              <select
                value={siteFilter}
                onChange={(e) => setSiteFilter(e.target.value)}
                className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 focus:outline-none focus:border-indigo-500 cursor-pointer max-w-[160px]"
              >
                <option value="ALL">전체 사업장</option>
                {WORKPLACES.map(wp => (
                  <option key={wp.id} value={wp.name}>{wp.name}</option>
                ))}
              </select>
            </div>

            <select aria-label="겸직 여부" value={membershipFilter} onChange={e => setMembershipFilter(e.target.value)} disabled={!membershipLoaded} className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-700"><option value="ALL">{membershipLoaded ? '전체 겸직 여부' : '겸직 조회 대기'}</option><option value="MULTI">겸직자만</option></select>
            {/* 계정 활성 상태 필터 */}
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-bold text-slate-400 shrink-0">상태:</span>
              <select
                value={activeFilter}
                onChange={(e) => setActiveFilter(e.target.value)}
                className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 focus:outline-none focus:border-indigo-500 cursor-pointer"
              >
                <option value="ALL">전체 상태</option>
                <option value="ACTIVE">사용 가능 (Active)</option>
                <option value="INACTIVE">차단됨 (Inactive)</option>
              </select>
            </div>
          </div>

          <p className="text-[10px] text-slate-400 font-medium whitespace-nowrap self-end xl:self-center">
            조회된 계정: <span className="text-indigo-600 font-extrabold">{filteredUsers.length}</span> / 전체 {users.length}명
          </p>
        </div>

        {/* 메인 데이터 그리드 */}
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-100 text-slate-500 text-[10px] font-black uppercase tracking-wider">
                <th className="py-3.5 px-4">사용자 유형</th>
                <th className="py-3.5 px-4">소속 사업장명</th>
                <th className="py-3.5 px-4">로그인 아이디 (ID)</th>
                <th className="py-3.5 px-4">담당 역할 (업무 역할)</th>
                <th className="py-3.5 px-4">Google 계정 이메일</th>
                <th className="py-3.5 px-4">연결 상태</th>
                <th className="py-3.5 px-4">계정 상태</th>
                <th className="py-3.5 px-4">최근 로그인 시기</th>
                <th className="py-3.5 px-5 text-right">관제 조작</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700 text-xs font-medium">
              {filteredUsers.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-12 text-center text-slate-400 font-medium text-xs">
                    선택한 조건 및 검색어에 부합하는 사용자가 존재하지 않습니다.
                  </td>
                </tr>
              ) : (
                filteredUsers.map((userAccount) => (
                  <tr key={userAccount.id} className="hover:bg-slate-50/40 transition-colors">
                    
                    {/* 사용자 유형 배지 */}
                    <td className="py-4 px-4">
                      {userAccount.role === 'admin' ? (
                        <span className="inline-flex items-center gap-1.5 py-1 px-2.5 rounded-lg bg-indigo-50 text-indigo-700 border border-indigo-100 text-[10px] font-bold">
                          <Shield className="w-3 h-3 text-indigo-500" />
                          최고 관리자 (Admin)
                        </span>
                      ) : userAccount.role === 'site' ? (
                        <span className="inline-flex items-center gap-1.5 py-1 px-2.5 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-100 text-[10px] font-bold">
                          <Building className="w-3 h-3 text-emerald-500" />
                          사업장 사용자 (Site)
                        </span>
                      ) : userAccount.role === 'inspector' ? (
                        <span className="inline-flex items-center gap-1.5 py-1 px-2.5 rounded-lg bg-cyan-50 text-cyan-700 border border-cyan-100 text-[10px] font-bold">
                          <Building className="w-3 h-3 text-cyan-500" />
                          점검원 (Inspector)
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 py-1 px-2.5 rounded-lg bg-slate-50 text-slate-700 border border-slate-200 text-[10px] font-bold">
                          <Building className="w-3 h-3 text-slate-500" />
                          뷰어 (Viewer)
                        </span>
                      )}
                    </td>

                    {/* 소속 사업장명 */}
                    <td className="py-4 px-4 font-semibold text-slate-800">
                      {userAccount.siteName ? (
                        <span className="text-slate-700">{userAccount.siteName}</span>
                      ) : (
                        <span className="text-slate-300 font-normal">-- 전체 본부 소속 --</span>
                      )}
                      {membershipLoaded && WORKPLACES.filter(w => !!membershipSummary(userAccount).sites[w.id]).map(w => <div key={w.id} className="mt-1 text-[10px] text-indigo-700 font-semibold">{membershipSummary(userAccount).pending ? '겸직 예정' : '겸직'}: {w.name}</div>)}
                    </td>

                    {/* 아이디 및 담당자명 */}
                    <td className="py-4 px-4 font-mono text-[11px] font-extrabold text-indigo-900 bg-slate-50/10 rounded-md">
                      <div>{userAccount.id}</div>
                      {getUserDisplayName(userAccount) && (
                        <div className="text-[10px] text-slate-500 font-sans font-medium mt-0.5">
                          {getUserDisplayName(userAccount)}
                        </div>
                      )}
                    </td>

                    {/* 담당 역할 셀 */}
                    <td className="py-4 px-4">
                      <div className="space-y-1">
                        {userAccount.role === 'admin' && (!userAccount.incidentApprovalAssignment || userAccount.incidentApprovalAssignment.roles.length === 0) ? (
                          <span className="text-slate-400 text-[11px] font-normal italic">-- 총괄 관리 --</span>
                        ) : (
                          <span className="inline-flex items-center gap-1 py-1 px-2.5 rounded-lg bg-indigo-50/90 text-indigo-900 border border-indigo-200/80 text-[11px] font-extrabold">
                            {getSafetyDutyRoleLabel(userAccount.safetyDutyRole)}
                          </span>
                        )}

                        {userAccount.incidentApprovalAssignment?.roles && userAccount.incidentApprovalAssignment.roles.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {userAccount.incidentApprovalAssignment.roles.map(r => (
                              <span key={r} className="text-[9px] font-extrabold px-1.5 py-0.5 bg-purple-50 text-purple-700 border border-purple-200/80 rounded-md">
                                {r === 'SITE_INCIDENT_REVIEWER' ? '발신1(검토자)' :
                                 r === 'SITE_INCIDENT_APPROVER' ? '발신2(사업장승인)' :
                                 r === 'HQ_INCIDENT_RECEIVER' ? '수신3(본사담당)' :
                                 r === 'HQ_SAFETY_MANAGER' ? '수신4(안전팀장)' : '수신5(담당임원)'}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </td>

                    {/* Google 계정 이메일 */}
                    <td className="py-4 px-4 font-mono text-[11px] text-slate-600">
                      {userAccount.googleEmail ? (
                        <span className="bg-indigo-50/30 px-1.5 py-0.5 rounded text-indigo-950 font-bold">{userAccount.googleEmail}</span>
                      ) : (
                        <span className="text-slate-300 font-normal italic">이메일 미지정</span>
                      )}
                    </td>

                    {/* Google 연결 상태 배지 */}
                    <td className="py-4 px-4">
                      {renderGoogleLinkStatus(userAccount)}
                    </td>

                    {/* 계정 활성 상태 단추 */}
                    <td className="py-4 px-4">
                      {userAccount.isActive ? (
                        <span className="inline-flex items-center gap-1 text-emerald-600 text-[10px] font-bold">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-ping"></span>
                          사용 가능 (Active)
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-slate-400 text-[10px] font-bold">
                          <span className="w-1.5 h-1.5 rounded-full bg-slate-300"></span>
                          사용 차단 (Uncertified)
                        </span>
                      )}
                    </td>

                    {/* 최근 로그인 타임스탬프 */}
                    <td className="py-4 px-4 font-mono text-[10px]">
                      {(() => {
                        const info = getUserLinkStatusInfo(userAccount, usersProfiles, users);
                        const formatted = formatKoreanDateTime(info.lastLoginAt);
                        if (formatted === '로그인 이력 없음') {
                          return <span className="text-slate-300 font-normal">로그인 이력 없음</span>;
                        }
                        return <span className="text-slate-600 font-semibold">{formatted}</span>;
                      })()}
                    </td>

                    {/* 관제 조작 */}
                    <td className="py-4 px-5 text-right space-x-1 whitespace-nowrap">
                      {/* Google 연결상태 재검사 */}
                      <button
                        onClick={() => recheckSingleUserGoogleConnection(userAccount)}
                        className="p-1.5 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-700 rounded-lg text-xs transition-colors cursor-pointer inline-flex items-center justify-center"
                        title="Google 연결상태 재검사 및 동기화"
                      >
                        <RefreshCw className="w-3.5 h-3.5 text-indigo-600" />
                      </button>

                      {/* 활성전환 스위치 */}
                      <button
                        onClick={() => toggleUserActiveState(userAccount.id)}
                        disabled={userAccount.id === currentUserId}
                        className={`p-1.5 rounded-lg border text-xs transition-colors cursor-pointer inline-flex items-center justify-center ${
                          userAccount.id === currentUserId
                            ? 'bg-slate-100 text-slate-300 border-slate-100 cursor-not-allowed'
                            : userAccount.isActive
                            ? 'bg-emerald-50 text-emerald-600 hover:bg-emerald-100 border-emerald-100'
                            : 'bg-slate-50 text-slate-400 hover:bg-slate-100 border-slate-200'
                        }`}
                        title={userAccount.isActive ? "계정 비활성화 처리" : "계정 복구 활성화 처리"}
                      >
                        {userAccount.isActive ? <ToggleRight className="w-4.5 h-4.5" /> : <ToggleLeft className="w-4.5 h-4.5" />}
                      </button>

                      {/* 비밀번호 교체 단추 */}
                      <button
                        onClick={() => openPasswordMode(userAccount)}
                        className="p-1.5 bg-slate-50 border border-slate-200 text-slate-600 hover:text-indigo-600 hover:bg-indigo-50 hover:border-indigo-100 rounded-lg text-xs transition-colors cursor-pointer inline-flex items-center justify-center"
                        title="비밀번호 변경"
                      >
                        <Key className="w-4 h-4" />
                      </button>

                      {/* 정보 수정 */}
                      <button
                        onClick={() => openEditMode(userAccount)}
                        className="p-1.5 bg-slate-50 border border-slate-200 text-slate-600 hover:text-indigo-600 hover:bg-indigo-50 hover:border-indigo-100 rounded-lg text-xs transition-colors cursor-pointer inline-flex items-center justify-center"
                        title="상세 수정"
                      >
                        <Edit className="w-4 h-4" />
                      </button>

                      {/* 삭제 제거 */}
                      <button
                        onClick={() => setDeleteTargetAccount(userAccount)}
                        disabled={userAccount.id === currentUserId}
                        className={`p-1.5 rounded-lg border text-xs transition-colors cursor-pointer inline-flex items-center justify-center ${
                          userAccount.id === currentUserId
                            ? 'bg-slate-50 text-slate-300 border-slate-100 cursor-not-allowed'
                            : 'bg-slate-50 border-slate-200 text-rose-600 hover:bg-rose-50 hover:border-rose-100'
                        }`}
                        title="영구 삭제"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* ==================================================== */}
      {/* [1. 폼 기반 신규 등록 및 편집 모달 레이어] */}
      {/* ==================================================== */}
      {isEditModalOpen && createPortal(
        <div 
          className="fixed inset-0 z-[9999] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 sm:p-6 animate-fade-in"
          onClick={() => setIsEditModalOpen(false)}
        >
          <div 
            className="bg-white rounded-3xl w-full max-w-lg max-h-[calc(100vh-32px)] sm:max-h-[calc(100vh-48px)] border border-slate-200 shadow-2xl overflow-hidden flex flex-col animate-scale-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bg-slate-900 px-6 py-4 flex items-center justify-between text-white shrink-0">
              <h3 className="text-sm font-black flex items-center gap-2">
                {selectedUser ? <Edit className="w-4.5 h-4.5" /> : <UserPlus className="w-4.5 h-4.5" />}
                {selectedUser ? '사용자 상세 권한 정보 편집' : '신규 보안 운영 계정 등록'}
              </h3>
              <button onClick={() => setIsEditModalOpen(false)} className="text-slate-400 hover:text-white transition-colors cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleFormSubmit} className="flex flex-col flex-1 overflow-hidden">
              <div className="p-6 space-y-4 overflow-y-auto flex-1">
                {/* 계정 아이디 */}
                <div>
                  <label className="block text-xs font-black text-slate-500 mb-1.5">사용자 로그인 아이디 (ID)</label>
                  <input
                    type="text"
                    value={formId}
                    onChange={(e) => setFormId(e.target.value)}
                    disabled={!!selectedUser}
                    placeholder="예: incheon_oper (편집시 양방향 ID 고정)"
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 disabled:bg-slate-150 disabled:text-slate-400 focus:outline-none focus:border-indigo-500"
                  />
                </div>

                {/* 신입 가입 시에만 비밀번호 입력 활성화 */}
                {!selectedUser && (
                  <div>
                    <label className="block text-xs font-black text-slate-500 mb-1.5">초기비밀번호 - 앱 내부 ID/PW 로그인용</label>
                    <input
                      type="password"
                      value={formPassword}
                      onChange={(e) => setFormPassword(e.target.value)}
                      placeholder="최소 4자 이상의 비밀번호"
                      className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                )}

                {/* Firebase Email/Password Auth 계정 생성 체크박스 */}
                {!selectedUser && (
                  <div className="flex items-center gap-2 py-1">
                    <input
                      id="create-firebase-auth-checkbox"
                      type="checkbox"
                      checked={shouldCreateFirebasePasswordAccount}
                      onChange={(e) => setShouldCreateFirebasePasswordAccount(e.target.checked)}
                      className="w-4 h-4 text-indigo-600 border-slate-300 rounded focus:ring-indigo-500 cursor-pointer"
                    />
                    <label htmlFor="create-firebase-auth-checkbox" className="text-xs font-black text-slate-600 cursor-pointer select-none">
                      Firebase Email/Password 인증 계정도 함께 생성
                    </label>
                  </div>
                )}

                {/* Google 계정 이메일 입력 (추가 필드) */}
                <div>
                  <label className="block text-xs font-black text-slate-500 mb-1.5">Google 계정 이메일</label>
                  <input
                    type="email"
                    value={formGoogleEmail}
                    onChange={(e) => setFormGoogleEmail(e.target.value)}
                    placeholder="예: hong.gildong@company.com"
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 focus:outline-none focus:border-indigo-500"
                  />
                  <p className="text-[10px] text-slate-400 mt-1">
                    담당자가 Google로 로그인하면 이 이메일과 매칭되어 해당 권한이 적용됩니다.
                    <br />
                    Firebase Auth 사용자는 Google 로그인 시 자동 생성되거나 기존 계정을 사용합니다.
                  </p>
                </div>

                {/* 사용자 역할/유형 선택 */}
                <div>
                  <label className="block text-xs font-black text-slate-500 mb-1.5">인증 유형 및 권한</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setFormRole('site')}
                      className={`py-2 px-2.5 rounded-xl text-[11px] font-bold transition-colors border ${
                        formRole === 'site'
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-300 font-black'
                          : 'bg-slate-50 text-slate-400 border-slate-200'
                      }`}
                    >
                      사업장 사용자 (Site)
                    </button>

                    <button
                      type="button"
                      onClick={() => setFormRole('admin')}
                      className={`py-2 px-2.5 rounded-xl text-[11px] font-bold transition-colors border ${
                        formRole === 'admin'
                          ? 'bg-indigo-50 text-indigo-700 border-indigo-300 font-black'
                          : 'bg-slate-50 text-slate-400 border-slate-200'
                      }`}
                    >
                      최고 관리자 (Admin)
                    </button>

                    <button
                      type="button"
                      onClick={() => setFormRole('inspector')}
                      className={`py-2 px-2.5 rounded-xl text-[11px] font-bold transition-colors border ${
                        formRole === 'inspector'
                          ? 'bg-cyan-50 text-cyan-700 border-cyan-300 font-black'
                          : 'bg-slate-50 text-slate-400 border-slate-200'
                      }`}
                    >
                      점검원 (Inspector)
                    </button>

                    <button
                      type="button"
                      onClick={() => setFormRole('viewer')}
                      className={`py-2 px-2.5 rounded-xl text-[11px] font-bold transition-colors border ${
                        formRole === 'viewer'
                          ? 'bg-slate-100 text-slate-700 border-slate-300 font-black'
                          : 'bg-slate-50 text-slate-400 border-slate-200'
                      }`}
                    >
                      조회 뷰어 (Viewer)
                    </button>
                  </div>
                  {formRole === 'admin' && (
                    <p className="text-[10px] text-slate-500 mt-1.5 font-bold">
                      최고 관리자는 전체 사업장 데이터 조회/수정 권한을 갖습니다. 사업장 정보 입력은 필요하지 않습니다.
                    </p>
                  )}
                </div>

                {/* 소속 사업장 가상 매핑 드롭다운 */}
                {formRole !== 'admin' && (
                  <div className="animate-fade-in space-y-3">
                    <div>
                      <label className="block text-xs font-black text-slate-500 mb-1.5">전사 점검 매핑 사업장 관할지</label>
                      <select
                        value={formSiteName}
                        onChange={(e) => setFormSiteName(e.target.value)}
                        className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 focus:outline-none focus:border-indigo-500 cursor-pointer"
                      >
                        <option value="">-- 매핑할 공장을 픽해주십시오 --</option>
                        {WORKPLACES.map(wp => (
                          <option key={wp.id} value={wp.name}>
                            {wp.name} ({wp.region})
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* 담당 역할 단일 선택 드롭다운 (요구사항 1~6) */}
                    <div className="bg-indigo-50/50 p-3 rounded-2xl border border-indigo-100/80 space-y-1.5">
                      <label className="block text-xs font-black text-indigo-900 flex items-center justify-between">
                        <span>담당 역할 <span className="text-rose-500">*</span></span>
                        <span className="text-[10px] text-indigo-500 font-semibold">(업무상 역할)</span>
                      </label>
                      <select
                        value={formSafetyDutyRole}
                        onChange={(e) => setFormSafetyDutyRole(e.target.value as SafetyDutyRole)}
                        className="w-full px-3 py-2 bg-white border border-indigo-200 rounded-xl text-xs font-black text-slate-800 focus:outline-none focus:border-indigo-600 focus:ring-1 focus:ring-indigo-600 cursor-pointer"
                      >
                        {SAFETY_DUTY_ROLES.map(role => (
                          <option key={role.value} value={role.value}>
                            {role.label}
                          </option>
                        ))}
                      </select>
                      <p className="text-[10px] text-indigo-600/80 font-medium leading-tight pt-0.5">
                        공지사항 이메일 발송 대상 및 사업장별 업무 담당자 구분에 사용됩니다.
                      </p>
                    </div>
                  </div>
                )}

                {selectedUser && selectedUser.role === 'site' && <WorkplaceMembershipEditor key={selectedUser.id} account={selectedUser} onSaved={() => { setMembershipLoaded(true); setMembershipRevision(v => v + 1); }} />}

                {/* 재해사고 결재 역할 지정 섹션 */}
                <div className="bg-purple-50/60 p-3.5 rounded-2xl border border-purple-100 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <label className="block text-xs font-black text-purple-900 flex items-center gap-1.5">
                      <Shield className="w-3.5 h-3.5 text-purple-600" />
                      <span>재해사고 결재 역할 지정</span>
                    </label>
                    <span className="text-[10px] text-purple-600 font-bold">결재선 자동 지정</span>
                  </div>

                  <p className="text-[10px] text-purple-700/80 leading-tight">
                    재해사고 발생 시 결재선(3단계/5단계)에 실재 결재자로 자동 지정될 역할을 선택해 주세요.
                  </p>

                  {/* 역할 체크박스 목록 */}
                  <div className="space-y-1.5 pt-1">
                    {[
                      { code: 'SITE_INCIDENT_REVIEWER', label: '[발신 1단계] 사업장 사고 검토자 (안전보건관리담당자)' },
                      { code: 'SITE_INCIDENT_APPROVER', label: '[발신 2단계] 사업장 사고 승인자 (안전보건총괄책임자)' },
                      { code: 'HQ_INCIDENT_RECEIVER', label: '[수신 3단계] 본사 사고 수신/담당자 (안전보건팀 담당자)' },
                      { code: 'HQ_SAFETY_MANAGER', label: '[수신 4단계] 본사 안전 팀장 (안전보건팀장)' },
                      { code: 'HQ_EXECUTIVE_APPROVER', label: '[수신 5단계] 본사 담당임원 (임원)' },
                    ].map(r => (
                      <label key={r.code} className="flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer select-none bg-white/80 p-1.5 rounded-xl border border-purple-100/80 hover:bg-white transition-colors">
                        <input
                          type="checkbox"
                          checked={formIncidentApprovalRoles.includes(r.code as IncidentApprovalRoleCode)}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setFormIncidentApprovalRoles([...formIncidentApprovalRoles, r.code as IncidentApprovalRoleCode]);
                            } else {
                              setFormIncidentApprovalRoles(formIncidentApprovalRoles.filter(code => code !== r.code));
                            }
                          }}
                          className="w-3.5 h-3.5 text-purple-600 border-slate-300 rounded focus:ring-purple-500 cursor-pointer"
                        />
                        <span className="text-[11px]">{r.label}</span>
                      </label>
                    ))}
                  </div>

                  {/* 결재 관할 범위 (Scope) 및 주 담당자 선택 */}
                  {formIncidentApprovalRoles.length > 0 && (
                    <div className="pt-2 border-t border-purple-100 space-y-2">
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-[10px] font-bold text-purple-800 mb-1">결재 관할 범위</label>
                          <select
                            value={formIncidentApprovalScope}
                            onChange={(e) => setFormIncidentApprovalScope(e.target.value as any)}
                            className="w-full px-2 py-1.5 bg-white border border-purple-200 rounded-lg text-[11px] font-bold text-slate-800 focus:outline-none focus:border-purple-600 cursor-pointer"
                          >
                            <option value="workplace">소속 사업장 관할</option>
                            <option value="headquarter">본사/전사 관할</option>
                            <option value="all">전사 공통 관할</option>
                          </select>
                        </div>

                        <div>
                          <label className="block text-[10px] font-bold text-purple-800 mb-1">담당 구분</label>
                          <button
                            type="button"
                            onClick={() => setFormIncidentApprovalIsPrimary(!formIncidentApprovalIsPrimary)}
                            className={`w-full py-1.5 px-2 rounded-lg text-[11px] font-bold border transition-colors ${
                              formIncidentApprovalIsPrimary
                                ? 'bg-purple-600 text-white border-purple-600'
                                : 'bg-white text-slate-500 border-purple-200'
                            }`}
                          >
                            {formIncidentApprovalIsPrimary ? '주 결재자 (Primary)' : '부 결재자 (Secondary)'}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* 계정 사용여부 사용 활성화 */}
                <div>
                  <label className="block text-xs font-black text-slate-500 mb-1.5">계정 인증 활성화 여부</label>
                  <div className="flex items-center gap-3 mt-1">
                    <button
                      type="button"
                      onClick={() => setFormIsActive(true)}
                      className={`py-1.5 px-4 rounded-xl text-[10px] font-bold border transition-colors ${
                        formIsActive 
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200' 
                          : 'bg-slate-50 text-slate-400 border-slate-100'
                      }`}
                    >
                      승인 활성화 (Active)
                    </button>
                    <button
                      type="button"
                      disabled={selectedUser?.id === currentUserId}
                      onClick={() => setFormIsActive(false)}
                      className={`py-1.5 px-4 rounded-xl text-[10px] font-bold border transition-colors ${
                        !formIsActive 
                          ? 'bg-rose-50 text-rose-700 border-rose-200' 
                          : 'bg-slate-50 text-slate-400 border-slate-100 disabled:opacity-50'
                      }`}
                    >
                      차단 비활성 (Inactive)
                    </button>
                  </div>
                </div>

                {/* 에러 경고 디스플레이 */}
                {formError && (
                  <div className="p-3 bg-rose-50 border border-rose-100 rounded-xl flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 text-rose-500 shrink-0" />
                    <p className="text-[10px] font-bold text-rose-600">{formError}</p>
                  </div>
                )}
              </div>

              {/* 모달 하단 단추세트 */}
              <div className="flex gap-2 p-4 bg-slate-50 border-t border-slate-100 shrink-0">
                <button
                  type="button"
                  onClick={() => setIsEditModalOpen(false)}
                  className="w-1/2 py-2.5 px-4 bg-slate-100 hover:bg-slate-200 text-slate-500 hover:text-slate-800 rounded-2xl text-xs font-semibold transition-colors cursor-pointer"
                >
                  조작 취소
                </button>
                <button
                  type="submit"
                  className="w-1/2 py-2.5 px-4 bg-indigo-600 hover:bg-indigo-500 text-white rounded-2xl text-xs font-black transition-colors cursor-pointer"
                >
                  기입 저장완료
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {/* ==================================================== */}
      {/* [2. 비밀번호 전용 변경 탑업 레이어] */}
      {/* ==================================================== */}
      {isPasswordModalOpen && selectedUser && createPortal(
        <div 
          className="fixed inset-0 z-[9999] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 sm:p-6 animate-fade-in"
          onClick={() => {
            setIsPasswordModalOpen(false);
            setSelectedUser(null);
          }}
        >
          <div 
            className="bg-white rounded-3xl w-full max-w-md max-h-[calc(100vh-32px)] sm:max-h-[calc(100vh-48px)] border border-slate-200 shadow-2xl overflow-hidden flex flex-col animate-scale-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bg-slate-900 px-6 py-4 flex items-center justify-between text-white shrink-0">
              <h3 className="text-sm font-black flex items-center gap-2">
                <Lock className="w-4.5 h-4.5 text-indigo-400" />
                보안 비밀번호 재생성 교체
              </h3>
              <button 
                onClick={() => {
                  setIsPasswordModalOpen(false);
                  setSelectedUser(null);
                }} 
                className="text-slate-400 hover:text-white transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handlePasswordChangeSubmit} className="flex flex-col flex-1 overflow-hidden">
              <div className="p-6 space-y-4 overflow-y-auto flex-1">
                <div>
                  <p className="text-[10px] text-slate-500 leading-normal">
                    선택하신 아이디 <strong className="text-slate-800 font-extrabold">[{selectedUser.id}]</strong>의 비밀번호 정보를 교체 강제 초기화합니다.
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-black text-slate-500 mb-1.5">새로운 비밀번호 입력</label>
                  <input
                    type="password"
                    value={newPasswordValue}
                    onChange={(e) => setNewPasswordValue(e.target.value)}
                    placeholder="새로운 비밀번호를 기입해 주십시오"
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 focus:outline-none focus:border-indigo-500"
                    autoFocus
                  />
                </div>

                {passwordError && (
                  <div className="p-2.5 bg-rose-50 border border-rose-100 rounded-xl flex items-center gap-2">
                    <AlertCircle className="w-4.5 h-4.5 text-rose-500 shrink-0" />
                    <p className="text-[10px] font-bold text-rose-600">{passwordError}</p>
                  </div>
                )}
              </div>

              <div className="flex gap-2 p-4 bg-slate-50 border-t border-slate-100 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setIsPasswordModalOpen(false);
                    setSelectedUser(null);
                  }}
                  className="w-1/2 py-2 px-3 bg-slate-100 hover:bg-slate-200 text-slate-500 rounded-2xl text-xs font-semibold transition-colors cursor-pointer"
                >
                  교체 철회
                </button>
                <button
                  type="submit"
                  className="w-1/2 py-2 px-3 bg-indigo-600 hover:bg-indigo-500 text-white rounded-2xl text-xs font-bold transition-colors cursor-pointer"
                >
                  신비밀번호 적용
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {/* ==================================================== */}
      {/* [3. Google 계정 연결 이전 및 복구 모달] */}
      {/* ==================================================== */}
      {isMigrationModalOpen && createPortal(
        <div 
          className="fixed inset-0 z-[9999] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 sm:p-6 animate-fade-in"
          onClick={() => {
            if (migrationStatus !== 'running') {
              setIsMigrationModalOpen(false);
              setMigrationError('');
              setMigrationStatus('idle');
            }
          }}
        >
          <div 
            className="bg-white rounded-3xl w-full max-w-md max-h-[calc(100vh-32px)] sm:max-h-[calc(100vh-48px)] border border-slate-200 shadow-2xl overflow-hidden flex flex-col animate-scale-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bg-amber-600 px-6 py-4 flex items-center justify-between text-white shrink-0">
              <h3 className="text-sm font-black flex items-center gap-2">
                <RefreshCw className="w-4.5 h-4.5 text-amber-200 animate-spin-slow" />
                Google 계정 연결 이전 및 강제 복구
              </h3>
              <button 
                onClick={() => {
                  setIsMigrationModalOpen(false);
                  setMigrationError('');
                  setMigrationStatus('idle');
                }} 
                className="text-amber-200 hover:text-white transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleGoogleAccountMigration} className="flex flex-col flex-1 overflow-hidden">
              <div className="p-6 space-y-4 overflow-y-auto flex-1">
                <div className="p-3 bg-amber-50 border border-amber-100 rounded-2xl">
                  <p className="text-[10px] text-amber-800 leading-relaxed font-semibold">
                    * 이 기능은 과거 삭제되었거나 비활성화된 기존 ID에 묶여 있던 Google 계정 이메일을, 새로 생성한 신규 사용자 ID로 연결을 강제 이전·복원합니다.
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-black text-slate-500 mb-1.5">이전할 Google 계정 이메일</label>
                  <input
                    type="email"
                    value={migrationGoogleEmail}
                    onChange={(e) => setMigrationGoogleEmail(e.target.value)}
                    placeholder="예: safety.manager@example.com"
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 focus:outline-none focus:border-amber-500"
                    required
                  />
                </div>

                <div>
                  <label className="block text-xs font-black text-slate-500 mb-1.5">연결할 대상 신규 사용자 ID</label>
                  <input
                    type="text"
                    value={migrationTargetNewId}
                    onChange={(e) => setMigrationTargetNewId(e.target.value)}
                    placeholder="예: admin2"
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 focus:outline-none focus:border-amber-500"
                    required
                  />
                </div>

                <div>
                  <label className="block text-xs font-black text-slate-500 mb-1.5">기존 구 사용자 ID (선택 사항)</label>
                  <input
                    type="text"
                    value={migrationSourceOldId}
                    onChange={(e) => setMigrationSourceOldId(e.target.value)}
                    placeholder="미입력 시 Google 이메일로 연결된 ID를 자동 탐색"
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 focus:outline-none focus:border-amber-500"
                  />
                </div>

                {migrationError && (
                  <div className="p-3 bg-rose-50 border border-rose-100 rounded-xl flex items-start gap-2">
                    <AlertCircle className="w-4.5 h-4.5 text-rose-500 shrink-0 mt-0.5" />
                    <p className="text-[10px] font-bold text-rose-600 leading-normal">{migrationError}</p>
                  </div>
                )}
              </div>

              <div className="flex gap-2 p-4 bg-slate-50 border-t border-slate-100 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setIsMigrationModalOpen(false);
                    setMigrationError('');
                    setMigrationStatus('idle');
                  }}
                  className="w-1/3 py-2 px-3 bg-slate-100 hover:bg-slate-200 text-slate-500 rounded-2xl text-xs font-semibold transition-colors cursor-pointer"
                  disabled={migrationStatus === 'running'}
                >
                  취소
                </button>
                <button
                  type="submit"
                  className="w-2/3 py-2 px-3 bg-amber-600 hover:bg-amber-500 text-white rounded-2xl text-xs font-black transition-colors cursor-pointer flex items-center justify-center gap-1.5 shadow-md shadow-amber-600/10"
                  disabled={migrationStatus === 'running'}
                >
                  {migrationStatus === 'running' ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      이전 처리 중...
                    </>
                  ) : (
                    'Google 연결 이전 및 강제 복구 실행'
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {/* ==================================================== */}
      {/* [4. Google 연결정보 검사 및 무결성 자가진단 모달] */}
      {/* ==================================================== */}
      {isDiagnosticsModalOpen && createPortal(
        <div 
          className="fixed inset-0 z-[9999] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 sm:p-6 animate-fade-in"
          onClick={() => {
            if (!isDiagnosing) {
              setIsDiagnosticsModalOpen(false);
              setDiagnosticsRun(false);
              setDiagnosticIssues([]);
            }
          }}
        >
          <div 
            className="bg-white rounded-3xl w-full max-w-2xl max-h-[calc(100vh-32px)] sm:max-h-[calc(100vh-48px)] border border-slate-200 shadow-2xl overflow-hidden animate-scale-in flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bg-slate-900 px-6 py-4 flex items-center justify-between text-white shrink-0">
              <h3 className="text-sm font-black flex items-center gap-2">
                <Shield className="w-4.5 h-4.5 text-emerald-400" />
                Google 연결 정보 자가 진단 및 무결성 검사
              </h3>
              <button 
                onClick={() => {
                  setIsDiagnosticsModalOpen(false);
                  setDiagnosticsRun(false);
                  setDiagnosticIssues([]);
                }} 
                className="text-slate-400 hover:text-white transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4 flex-1">
              <div className="p-4 bg-slate-50 border border-slate-150 rounded-2xl flex items-center justify-between">
                <div>
                  <h4 className="text-xs font-black text-slate-800">계정 매핑 및 Firestore 데이터베이스 진단</h4>
                  <p className="text-[10px] text-slate-500 mt-0.5">Firebase Auth와 사용자관리(user_accounts), 세션 가상 프로필(users) 간의 모순을 정밀 검사합니다.</p>
                </div>
                <button
                  onClick={runGoogleLinkDiagnostics}
                  disabled={isDiagnosing}
                  className="py-2 px-4 bg-indigo-600 hover:bg-indigo-500 disabled:bg-indigo-300 text-white rounded-xl text-xs font-black transition-colors cursor-pointer shrink-0 inline-flex items-center gap-1.5"
                >
                  {isDiagnosing ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      진단 진행 중...
                    </>
                  ) : (
                    '검사 시작'
                  )}
                </button>
              </div>

              {isDiagnosing && (
                <div className="py-12 flex flex-col items-center justify-center gap-3">
                  <RefreshCw className="w-8 h-8 text-indigo-500 animate-spin" />
                  <p className="text-xs font-black text-slate-600">Firestore 및 Auth 매핑 테이블을 무결성 분석하는 중...</p>
                </div>
              )}

              {!isDiagnosing && diagnosticsRun && (
                <div className="space-y-3">
                  <h5 className="text-xs font-black text-slate-700">진단 분석 결과: {diagnosticIssues.length === 0 ? '정상' : `${diagnosticIssues.length}건의 불일치 감지`}</h5>
                  
                  {diagnosticIssues.length === 0 ? (
                    <div className="p-6 bg-emerald-50 border border-emerald-100 rounded-2xl text-center">
                      <Check className="w-10 h-10 text-emerald-500 mx-auto mb-2" />
                      <p className="text-xs font-black text-emerald-800">모든 Google 계정 연결 및 프로필 데이터의 무결성이 완벽합니다.</p>
                      <p className="text-[10px] text-emerald-600 mt-1">이메일 중복이나 Firebase Auth UID 충돌 현상이 발견되지 않았습니다.</p>
                    </div>
                  ) : (
                    <div className="space-y-2 max-h-[300px] overflow-y-auto pr-1">
                      {diagnosticIssues.map((issue) => (
                        <div key={issue.id} className="p-4 bg-slate-50 border border-slate-200/80 rounded-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                          <div className="space-y-1">
                            <span className={`inline-flex items-center px-2 py-0.5 rounded text-[9px] font-bold ${
                              issue.severity === 'high' ? 'bg-rose-100 text-rose-700' :
                              issue.severity === 'medium' ? 'bg-amber-100 text-amber-700' : 'bg-slate-200 text-slate-700'
                            }`}>
                              {issue.severity === 'high' ? '치명적 충돌' : issue.severity === 'medium' ? '경고' : '안내'}
                            </span>
                            <h6 className="text-xs font-black text-slate-800">{issue.title}</h6>
                            <p className="text-[10px] text-slate-500 leading-relaxed">{issue.description}</p>
                          </div>
                          <button
                            onClick={() => executeDiagnosticRecovery(issue)}
                            className="py-1.5 px-3 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-[10px] font-black rounded-xl transition-colors shrink-0 cursor-pointer"
                          >
                            자동 복구 실행
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="px-6 py-4 bg-slate-50 border-t border-slate-100 flex justify-end shrink-0">
              <button
                onClick={() => {
                  setIsDiagnosticsModalOpen(false);
                  setDiagnosticsRun(false);
                  setDiagnosticIssues([]);
                }}
                className="py-2 px-4 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-xl text-xs font-bold transition-colors cursor-pointer"
              >
                닫기
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* ==================================================== */}
      {/* [5. 사용자 계정 삭제 안전 확인용 모달] */}
      {/* ==================================================== */}
      {deleteTargetAccount && createPortal(
        <div 
          className="fixed inset-0 z-[9999] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 sm:p-6 animate-fade-in"
          onClick={() => setDeleteTargetAccount(null)}
        >
          <div 
            className="bg-white rounded-3xl w-full max-w-md max-h-[calc(100vh-32px)] sm:max-h-[calc(100vh-48px)] border border-slate-200 shadow-2xl overflow-hidden flex flex-col animate-scale-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bg-rose-600 px-6 py-4 flex items-center justify-between text-white shrink-0">
              <h3 className="text-sm font-black flex items-center gap-2">
                <Trash2 className="w-4.5 h-4.5 text-rose-200" />
                사용자 계정 삭제 안전 옵션 선택
              </h3>
              <button 
                onClick={() => setDeleteTargetAccount(null)} 
                className="text-rose-200 hover:text-white transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4 overflow-y-auto flex-1">
              <div className="p-3 bg-rose-50 border border-rose-100 rounded-2xl text-center">
                <p className="text-xs font-black text-rose-800">
                  대상 사용자 ID: <span className="font-mono text-rose-950">[{deleteTargetAccount.id}]</span>
                </p>
                <p className="text-[10px] text-rose-600 font-medium mt-1">
                  이 계정을 제거할 때 Google 연결 정보의 처리 방식을 선택해 주십시오.
                </p>
              </div>

              <div className="space-y-2">
                <button
                  onClick={() => deleteUserAccount(deleteTargetAccount.id)}
                  className="w-full text-left p-4 bg-slate-50 hover:bg-rose-50 border border-slate-200 hover:border-rose-300 rounded-2xl transition-all group cursor-pointer"
                >
                  <h4 className="text-xs font-black text-slate-800 group-hover:text-rose-800 flex items-center gap-1">
                    <span>1. 사용자 데이터 완전 영구 삭제</span>
                  </h4>
                  <p className="text-[10px] text-slate-500 group-hover:text-rose-600 mt-1 leading-relaxed">
                    Firestore의 사용자 데이터 및 세션 가상 프로필(<code className="font-mono text-[9px]">users/{deleteTargetAccount.authUid}</code>)까지 즉시 영구 파기합니다. (권장)
                  </p>
                </button>

                <button
                  onClick={async () => {
                    if (!confirm(`사용자 ${deleteTargetAccount.id}의 정보만 백업 삭제하고 Google 계정(${deleteTargetAccount.googleEmail}) 연결은 pending 상태로 보관하겠습니까?`)) {
                      return;
                    }
                    setIsSyncing(true);
                    try {
                      const updated = users.map(u => {
                        if (u.id === deleteTargetAccount.id) {
                          return {
                            ...u,
                            authUid: null,
                            googleLinkStatus: 'pending',
                            updatedAt: new Date().toISOString()
                          };
                        }
                        return u;
                      });
                      const success = await syncUserListToStorage(updated);
                      if (success) {
                        alert('Google 계정 연결이 정상적으로 해제/pending 처리되어 다른 사용자 ID로 재연결할 준비가 완료되었습니다.');
                        setDeleteTargetAccount(null);
                      }
                    } catch (err) {
                      console.error('Failed to unlink account:', err);
                    } finally {
                      setIsSyncing(false);
                    }
                  }}
                  className="w-full text-left p-4 bg-slate-50 hover:bg-amber-50 border border-slate-200 hover:border-amber-300 rounded-2xl transition-all group cursor-pointer"
                >
                  <h4 className="text-xs font-black text-slate-800 group-hover:text-amber-800 flex items-center gap-1">
                    <span>2. Google 계정 연결 강제 분리 (Unlink)</span>
                  </h4>
                  <p className="text-[10px] text-slate-500 group-hover:text-amber-600 mt-1 leading-relaxed">
                    계정 데이터는 보관한 상태에서 Google 계정 연동 정보만 강제로 분리하여 다른 새로운 아이디로 연결을 넘길 수 있도록 초기화합니다.
                  </p>
                </button>
              </div>
            </div>

            <div className="flex gap-2 p-4 bg-slate-50 border-t border-slate-100 shrink-0">
              <button
                type="button"
                onClick={() => setDeleteTargetAccount(null)}
                className="w-full py-2.5 px-4 bg-slate-100 hover:bg-slate-200 text-slate-500 rounded-2xl text-xs font-semibold transition-colors cursor-pointer"
              >
                조작 취소
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* 엑셀 사용자계정 일괄반영 모달 */}
      <UserExcelImportModal
        isOpen={isExcelImportModalOpen}
        onClose={() => setIsExcelImportModalOpen(false)}
        existingUsers={users}
        workplaces={WORKPLACES}
        currentUser={{
          uid: auth.currentUser?.uid || currentUserId,
          name: currentUserId
        }}
        onImportComplete={async () => {
          localStorage.removeItem('safety_guardians_users_accounts');
          localStorage.removeItem('safety_guardians_user_accounts_cache');
          const remoteList = await syncUserAccountsFromRemote(db);
          setUsers(remoteList);
        }}
      />

      {/* CSV 사용자 정보 및 담당 역할 일괄 가져오기 전용 모달 */}
      <UserCsvImportModal
        isOpen={isCsvImportModalOpen}
        onClose={() => setIsCsvImportModalOpen(false)}
        users={users}
        currentUserId={currentUserId}
        onSuccess={(updatedList) => {
          setUsers(updatedList);
        }}
      />
    </div>
  );
}
