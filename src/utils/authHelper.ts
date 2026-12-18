/**
 * @file authHelper.ts
 * @description 사용자 인증, 권한 통제 및 세션 동기화를 제어하는 핵심 유틸리티입니다.
 *             사용자 계정 생성, 비활성화 체크 및 초기 기본 관리자/사업장 계정 시드 적재를 총괄합니다.
 */

import { logFunctionCall, logEvent } from './logger';
import { readActiveSession, storeActiveSession } from './sessionPersistence';
import { UserAccount, CurrentUser } from '../types';
import { WORKPLACES } from '../data/workplaces';
import { collection, getDocs, doc, getDoc } from 'firebase/firestore';
import { db, runWithTimeout } from './firebase';
import { findUserAccountInPostgres } from './postgresClient';
import { getCanonicalWorkplaceId } from './correctiveActionUtils';

export const USER_ROLES = {
  SUPER_ADMIN: "super_admin",
  ADMIN: "admin",
  SITE_MANAGER: "site_manager",
  SITE_USER: "site_user",
  INSPECTOR: "inspector",
  VIEWER: "viewer",
  EXECUTIVE_VIEWER: "executive_viewer"
} as const;

/**
 * 기존 레거시 'site' 역할명을 최신 'site_user'로 정규화 매핑합니다.
 * @function normalizeUserRole
 * @param {string | null} role - 원래의 역할명
 * @returns {string | null} 정규화된 역할명
 */
export function normalizeUserRole(
  role?: string | null
): string | null {
  if (!role) return null;
  const roleLower = String(role).toLowerCase().trim();
  if (roleLower === "site" || roleLower === "user" || roleLower === "사업장 사용자" || roleLower === "사업장" || roleLower === "담당자") {
    return "site_user";
  }
  return role ?? null;
}

/**
 * 사용자가 관리자 역할인지 판정합니다.
 * @function isAdminRole
 * @param {string | null} role - 사용자 역할
 * @returns {boolean} 관리자 역할 여부
 */
export function isAdminRole(
  role?: string | null
): boolean {
  return role === USER_ROLES.SUPER_ADMIN
    || role === USER_ROLES.ADMIN;
}

/**
 * 사업장 쓰기가 가능한 역할인지 판정합니다.
 * @function isSiteWriterRole
 * @param {string | null} role - 사용자 역할
 * @returns {boolean} 쓰기 가능 여부
 */
export function isSiteWriterRole(
  role?: string | null
): boolean {
  if (!role) return false;
  const normalized = normalizeUserRole(role);
  const roleLower = String(normalized || role).toLowerCase().trim();
  return [
    USER_ROLES.SITE_MANAGER,
    USER_ROLES.SITE_USER,
    USER_ROLES.INSPECTOR,
    'site',
    'site_user',
    'site_manager',
    'inspector',
    'user',
    '사업장 사용자',
    '사업장',
    '담당자'
  ].includes(roleLower as any);
}

/**
 * 사용자가 사업장 사용자(일반 공장 담당자/점검자)인지 판별합니다.
 * @function isWorkplaceUser
 * @param {any} user - 검증 대상 사용자 정보 객체
 * @returns {boolean} 사업장 사용자 여부
 */
export function isWorkplaceUser(user: any): boolean {
  logFunctionCall('authHelper.isWorkplaceUser', { userId: user?.id, role: user?.role });
  if (!user) return false;
  if (isUserAdmin(user) || isAdminRole(user.role)) return false;
  return isSiteWriterRole(user.role) || Boolean(getCanonicalWorkplaceId(user));
}

const ACCOUNT_SEED_KEY = 'safety_guardians_users_accounts';


/**
 * 기본 탑재될 시스템 사용자 목록을 생성하고 로컬 저장소에 기포팅(Seeding)합니다.
 * @function seedInitialUsersIfEmpty
 * @returns {UserAccount[]} 기포팅 또는 로드된 전체 사용자 계정 배열
 */
export function seedInitialUsersIfEmpty(): UserAccount[] {
  logFunctionCall('authHelper.seedInitialUsersIfEmpty');
  const stored = localStorage.getItem(ACCOUNT_SEED_KEY);
  if (stored) {
    try {
      const parsed = JSON.parse(stored) as UserAccount[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        console.log('[USER_SEED_USE_EXISTING_LOCAL_USERS]', {
          count: parsed.length,
          ids: parsed.map(u => u.id),
        });
        return parsed;
      }
    } catch (e) {
      console.warn('[USER_SEED_PARSE_FAILED_USE_DEFAULT]', e);
    }
  }

  const initialUsers = buildDefaultSeedUsers();
  localStorage.setItem(ACCOUNT_SEED_KEY, JSON.stringify(initialUsers));
  logEvent('SECURITY_SEED', `Seeded ${initialUsers.length} system accounts representing admins and new site operators.`);
  return initialUsers;
}

/**
 * 기본 제공되는 시스템 시드 계정 목록을 빌드합니다.
 * @function buildDefaultSeedUsers
 * @returns {UserAccount[]} 기본 시드 계정 목록
 */
export function buildDefaultSeedUsers(): UserAccount[] {
  // External Edition: 기본 탑재 계정/비밀번호가 없습니다.
  // 모든 계정은 최초 설치(최고관리자 설정) 이후 관리자 화면에서 등록합니다.
  return [];
}

/**
 * 주어진 문자열이 사업장명이나 시스템 공통 역할 등 대체 플레이스홀더인지 여부를 판별합니다.
 * @function isGenericOrWorkplacePlaceholder
 * @param {string | null | undefined} name - 검증할 성명 후보 문자열
 * @param {any} [user] - 대상 사용자 객체
 * @returns {boolean} 플레이스홀더 또는 사업장명 여부
 */
export function isGenericOrWorkplacePlaceholder(name: string | null | undefined, user?: any): boolean {
  if (!name || typeof name !== 'string') return true;
  const trimmed = name.trim();
  if (!trimmed) return true;

  // 1. 사용자 ID / 계정 ID와 동일한 경우
  const uId = (user?.id || '').trim().toLowerCase();
  const uAccountId = (user?.accountId || '').trim().toLowerCase();
  const uLoginId = (user?.loginId || '').trim().toLowerCase();
  const lower = trimmed.toLowerCase();
  if (lower === uId || lower === uAccountId || lower === uLoginId) return true;

  // 2. 사용자의 소속 사업장명/부서명과 동일한 경우
  const site = (user?.siteName || '').trim();
  const workplace = (user?.workplaceName || '').trim();
  const dept = (user?.dept || '').trim();
  if (trimmed === site || trimmed === workplace || trimmed === dept) return true;

  // 3. 전국 사업장 29개소 명칭과 일치하는 경우 (예: "1 본사사업장", "제1사업장", "W01" 등)
  const isMatchWorkplace = WORKPLACES.some(w => {
    if (w.id === trimmed || w.name === trimmed) return true;
    const pureName = w.name.replace(/^\d+\s*/, '').trim();
    if (pureName && pureName === trimmed) return true;
    return false;
  });
  if (isMatchWorkplace) return true;

  // 4. 시스템 기본 플레이스홀더 문자열
  const placeholders = [
    '사업장 사용자', '사업장사용자', '최고 관리자', '최고관리자', '관리자',
    'admin 사용자', '사용자', '조회 뷰어', '뷰어', '점검원',
    '미지정', '성명 미등록', '계정 미상세', '기안자', '본사', '사업장',
    'admin', 'administrator', 'user', 'site', 'viewer', 'inspector'
  ];
  if (placeholders.includes(trimmed)) return true;

  return false;
}

/**
 * 사용자 객체에서 실제 담당자 성명을 안전하게 가져옵니다. (사업장명/플레이스홀더 대체 방지)
 * 1차: 사용자 객체 직접 필드 (realName, employeeName, managerName, userName, displayName, name)
 * 2차: users 컬렉션 프로필 캐시(safety_guardians_users_profiles_cache)
 * 3차: 사업장 현황(safety_guardians_workplace_status_map) 안전보건담당자/총괄책임자
 * @function getUserDisplayName
 * @param {any} user - 사용자 객체
 * @returns {string} 판정된 정상 성명 (없을 경우 빈 문자열 '')
 */
export function getUserDisplayName(user: any): string {
  if (!user) return '';

  // 1. 직접 속성 검사 (실명 우선 순위)
  const directCandidates = [
    user.realName,
    user.employeeName,
    user.managerName,
    user.userName,
    user.displayName,
    user.name
  ];

  for (const candidate of directCandidates) {
    if (candidate && typeof candidate === 'string' && !isGenericOrWorkplacePlaceholder(candidate, user)) {
      return candidate.trim();
    }
  }

  // 2. users 컬렉션 프로필 캐시(safety_guardians_users_profiles_cache)에서 성명 조회
  try {
    const profilesRaw = localStorage.getItem('safety_guardians_users_profiles_cache');
    if (profilesRaw) {
      const profiles = JSON.parse(profilesRaw);
      if (Array.isArray(profiles)) {
        const uId = (user.id || user.accountId || '').trim().toLowerCase();
        const uAuthUid = (user.authUid || user.linkedUid || (user as any).uid || '').trim();
        const uEmail = (user.googleEmail || user.authEmail || user.email || '').trim().toLowerCase();

        const matchedProfile = profiles.find((p: any) => {
          if (!p) return false;
          if (uAuthUid && (p.uid === uAuthUid || p.authUid === uAuthUid || p.id === uAuthUid)) return true;
          if (uId && (p.id?.toLowerCase() === uId || p.accountId?.toLowerCase() === uId || p.loginId?.toLowerCase() === uId)) return true;
          if (uEmail) {
            const pEmail = (p.googleEmail || p.authEmail || p.email || '').trim().toLowerCase();
            if (pEmail && pEmail === uEmail) return true;
          }
          return false;
        });

        if (matchedProfile) {
          const profileCandidates = [
            matchedProfile.displayName,
            matchedProfile.name,
            matchedProfile.realName,
            matchedProfile.userName
          ];
          for (const c of profileCandidates) {
            if (c && typeof c === 'string' && !isGenericOrWorkplacePlaceholder(c, user)) {
              return c.trim();
            }
          }
        }
      }
    }
  } catch (_) {}

  // 3. 사업장 현황(safety_guardians_workplace_status_map) 캐시에서 사업장 담당자 성명 조회
  try {
    const wpMapRaw = localStorage.getItem('safety_guardians_workplace_status_map');
    if (wpMapRaw) {
      const wpMap = JSON.parse(wpMapRaw);
      if (wpMap && typeof wpMap === 'object') {
        const siteKey = (user.siteId || user.workplaceId || user.siteName || user.workplaceName || '').trim();
        const status = wpMap[siteKey] || Object.values(wpMap).find((s: any) => {
          if (!s) return false;
          return s.siteId === siteKey || s.workplaceId === siteKey || s.siteName === siteKey || s.name === siteKey;
        }) as any;

        if (status) {
          const uId = (user.id || user.accountId || '').trim().toLowerCase();
          const uAuthUid = (user.authUid || (user as any).uid || '').trim();

          // 안전보건관리담당자 매칭
          if (status.safetyManager) {
            const sm = status.safetyManager;
            const smAcc = (sm.accountId || '').trim().toLowerCase();
            const smUid = (sm.uid || '').trim();
            if ((uId && smAcc === uId) || (uAuthUid && smUid === uAuthUid)) {
              if (sm.name && !isGenericOrWorkplacePlaceholder(sm.name, user)) {
                return sm.name.trim();
              }
            }
          }

          // 안전보건총괄책임자 매칭
          if (status.generalManager) {
            const gm = status.generalManager;
            const gmAcc = (gm.accountId || '').trim().toLowerCase();
            const gmUid = (gm.uid || '').trim();
            if ((uId && gmAcc === uId) || (uAuthUid && gmUid === uAuthUid)) {
              if (gm.name && !isGenericOrWorkplacePlaceholder(gm.name, user)) {
                return gm.name.trim();
              }
            }
          }

          // 계정의 역할 기반 매칭
          if (user.safetyDutyRole === 'safetyHealthManager' && status.safetyManager?.name) {
            if (!isGenericOrWorkplacePlaceholder(status.safetyManager.name, user)) {
              return status.safetyManager.name.trim();
            }
          }
          if (user.safetyDutyRole === 'generalManager' && status.generalManager?.name) {
            if (!isGenericOrWorkplacePlaceholder(status.generalManager.name, user)) {
              return status.generalManager.name.trim();
            }
          }

          // 사업장 현황 기본 안전담당자명 (managerName)
          if (status.managerName && !isGenericOrWorkplacePlaceholder(status.managerName, user)) {
            return status.managerName.trim();
          }
        }
      }
    }
  } catch (_) {}

  return '';
}

/**
 * 사용자 객체에서 계정 ID/로그인 아이디를 안전하게 가져옵니다.
 * @function getUserAccountId
 * @param {any} user - 사용자 객체
 * @returns {string} 계정 ID 문자열
 */
export function getUserAccountId(user: any): string {
  if (!user) return '';
  const raw = user.accountId ?? user.username ?? user.loginId ?? user.id;
  if (raw && String(raw).trim()) {
    return String(raw).trim();
  }
  return '';
}

/**
 * 사용자 객체의 고유 식별키를 산출합니다. (중복 제거용)
 * @function getUniqueUserKey
 * @param {any} user - 사용자 객체
 * @returns {string} 고유 식별 문자열
 */
export function getUniqueUserKey(user: any): string {
  if (!user) return '';
  const raw = user.uid ?? user.userId ?? user.id ?? user.accountId ?? user.username ?? user.email;
  if (raw && String(raw).trim()) {
    return String(raw).trim();
  }
  return '';
}

/**
 * 사용자 배열에서 고유키 기준 중복을 제거합니다.
 * @function getUniqueUsers
 * @param {UserAccount[]} users - 중복 포함 가능 사용자 배열
 * @returns {UserAccount[]} 중복 제거된 사용자 배열
 */
export function getUniqueUsers(users: UserAccount[]): UserAccount[] {
  if (!Array.isArray(users)) return [];
  const map = new Map<string, UserAccount>();
  for (const u of users) {
    if (!u) continue;
    const key = getUniqueUserKey(u);
    if (!key) {
      if (process.env.NODE_ENV !== 'production') {
        console.warn('[INCIDENT_APPROVER_RESOLUTION] User account missing unique identifier key:', u);
      }
      continue;
    }
    if (!map.has(key)) {
      map.set(key, u);
    }
  }
  return Array.from(map.values());
}

/**
 * 결재선 지정 드롭다운 및 결재자 카드용 유저 표준 라벨 텍스트를 생성합니다.
 * - 담당자명 존재: 홍길동 (user014) · 1 본사사업장 · 사용자
 * - 담당자명 없음: user014 · 1 본사사업장 · 사용자
 * - 최고관리자(명칭 존재): 김안전 (admin) · 본사 · 최고관리자
 * - 최고관리자(명칭 없음): admin · 본사 · 최고관리자
 * @function formatUserOptionLabel
 * @param {UserAccount} user - 사용자 객체
 * @returns {string} 단일화된 고시 규격 라벨
 */
export function formatUserOptionLabel(user: UserAccount): string {
  if (!user) return '결재자 미지정';

  const name = getUserDisplayName(user);
  const accountId = getUserAccountId(user);
  const isAdmin = user.role === 'admin' || user.isAdmin === true;

  // 소속 사업장명 결정 (중복 출력 방지 및 admin '본사' 처리)
  let workplace = user.workplaceName || user.siteName || user.dept || '';
  if (isAdmin && (!workplace || workplace === '사업장')) {
    workplace = '본사';
  } else if (!workplace) {
    workplace = '사업장';
  }

  // 직책/권한 결정
  let position = user.position || user.duty || '';
  if (!position) {
    if (isAdmin) {
      position = '최고관리자';
    } else if (user.role === 'inspector') {
      position = '점검원';
    } else if (user.role === 'viewer') {
      position = '뷰어';
    } else {
      position = '사용자';
    }
  }

  // 담당자명이 존재하는 경우: "홍길동 (user014) · 1 본사사업장 · 사용자"
  if (name && name !== accountId) {
    return `${name} (${accountId || 'ID미상세'}) · ${workplace} · ${position}`;
  }

  // 담당자명이 없는 경우: "user014 · 1 본사사업장 · 사용자"
  return `${accountId || 'ID미상세'} · ${workplace} · ${position}`;
}

/**
 * formatUserOptionLabel의 표준 alias 함수입니다.
 */
export const getUserDisplayLabel = formatUserOptionLabel;

/**
 * 사용자 객체에서 성명과 ID를 조합한 대표 식별자 문자열을 생성합니다. (예: "홍길동 (user014)" 또는 "user014")
 * @function formatUserDisplayWithId
 * @param {any} user - 사용자 객체
 * @returns {string} 성명 및 계정 ID 결합 문자열
 */
export function formatUserDisplayWithId(user: any): string {
  if (!user) return '';
  const name = getUserDisplayName(user);
  const id = getUserAccountId(user) || user.id || '';
  if (name && id && name !== id) {
    return `${name} (${id})`;
  }
  return name || id || '';
}

/**
 * 결재선 드롭다운을 위해 사용자를 사업장 -> 성명 -> ID 순으로 안정 정렬합니다.
 * @function sortUsersForSelection
 * @param {UserAccount[]} users - 정렬할 사용자 목록
 * @returns {UserAccount[]} 정렬된 사용자 목록 복사본
 */
export function sortUsersForSelection(users: UserAccount[]): UserAccount[] {
  if (!Array.isArray(users)) return [];

  return [...users].sort((a, b) => {
    const isAAdmin = a.role === 'admin' || a.isAdmin === true;
    const isBAdmin = b.role === 'admin' || b.isAdmin === true;

    // 1. 최고관리자 우선 또는 사업장별 정렬
    const wpA = isAAdmin ? '0_본사' : (a.workplaceName || a.siteName || a.dept || 'ZZZ');
    const wpB = isBAdmin ? '0_본사' : (b.workplaceName || b.siteName || b.dept || 'ZZZ');

    const wpCompare = wpA.localeCompare(wpB, 'ko', { numeric: true });
    if (wpCompare !== 0) return wpCompare;

    // 2. 담당자 성명 순 (이름 있는 사용자 우선)
    const nameA = getUserDisplayName(a);
    const nameB = getUserDisplayName(b);
    if (nameA && !nameB) return -1;
    if (!nameA && nameB) return 1;
    if (nameA && nameB) {
      const nameCompare = nameA.localeCompare(nameB, 'ko');
      if (nameCompare !== 0) return nameCompare;
    }

    // 3. 계정 ID 순
    const idA = getUserAccountId(a) || a.id || '';
    const idB = getUserAccountId(b) || b.id || '';
    return idA.localeCompare(idB, 'ko', { numeric: true });
  });
}

/**
 * 로그인 가능한 전체 계정 목록을 조회합니다. (원격 캐시 및 로컬 시드 유연 인출)
 * @function getAllUsers
 * @returns {UserAccount[]} 전체 등록 유저 목록
 */
export function getAllUsers(): UserAccount[] {
  logFunctionCall('authHelper.getAllUsers');
  
  // 1차: UserManagement / Firestore 최신 동기화 캐시 확인
  const cacheStr = localStorage.getItem('safety_guardians_user_accounts_cache');
  if (cacheStr) {
    try {
      const parsed = JSON.parse(cacheStr) as UserAccount[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        return getUniqueUsers(parsed);
      }
    } catch (e) {
      // fallback
    }
  }

  // 1.5차: 영속 저장소 키 'safety_guardians_users_accounts' 확인
  const altCacheStr = localStorage.getItem('safety_guardians_users_accounts');
  if (altCacheStr) {
    try {
      const parsed = JSON.parse(altCacheStr) as UserAccount[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        return getUniqueUsers(parsed);
      }
    } catch (e) {
      // fallback
    }
  }

  // 2차: 로컬 시드 스토리지 확인
  const list = seedInitialUsersIfEmpty();
  return getUniqueUsers(list);
}

/**
 * 전체 계정 목록을 로컬 저장소에 세이브합니다.
 * @function saveAllUsers
 * @param {UserAccount[]} users - 저장할 사용자 계정 전체 배열
 */
export function saveAllUsers(users: UserAccount[]): void {
  logFunctionCall('authHelper.saveAllUsers', { totalUsers: users.length });
  const uniqueList = getUniqueUsers(users);
  localStorage.setItem(ACCOUNT_SEED_KEY, JSON.stringify(uniqueList));
  localStorage.setItem('safety_guardians_user_accounts_cache', JSON.stringify(uniqueList));
}

/**
 * 현재 로그인 중인 활성 세션 세부정보를 로컬 캐시에서 가집니다.
 * @function getCurrentSession
 * @returns {CurrentUser | null} 로그인된 세션 사용자 정보 또는 null
 */
export function getCurrentSession(): CurrentUser | null {
  logFunctionCall('authHelper.getCurrentSession');
  const sessionStr = readActiveSession();
  if (sessionStr) {
    try {
      const session = JSON.parse(sessionStr) as CurrentUser & { loginTimestamp?: number };
      
      // 24시간 세션 만료 정책 검증 (1일 = 86400000ms)
      if (session.loginTimestamp) {
        const SESSION_EXPIRE_DURATION = 24 * 60 * 60 * 1000;
        if (Date.now() - session.loginTimestamp > SESSION_EXPIRE_DURATION) {
          logEvent('SESSION_EXPIRED', `User session ${session.id} expired due to inactive/maximum lifetime rules.`);
          storeActiveSession(null);
          return null;
        }
      }
      
      return session;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * 사용자 정보와 비밀번호 및 직위를 검증하여 로그인을 승인하고 세션을 동기화합니다.
 * @function performLoginCheck
 * @param {string} id - 입력 아이디
 * @param {string} password - 입력 패스워드
 * @param {string} role - 선택된 직위 ('admin' | 'site')
 * @param {string | null} siteName - 선택한 공장 사업장명 (역할이 site인 경우 필수)
 * @returns {CurrentUser} 로그인 성공한 최종 세션 객체
 * @throws {Error} 사유별 오류 발생
 */
export function performLoginCheck(
  id: string,
  password: string,
  role: 'admin' | 'site',
  siteName: string | null
): CurrentUser {
  logFunctionCall('authHelper.performLoginCheck', { id, role, siteName });
  
  if (!id.trim()) {
    throw new Error('아이디를 입력해 주세요.');
  }
  if (!password.trim()) {
    throw new Error('비밀번호를 입력해 주세요.');
  }
  if (role === 'site' && !siteName) {
    throw new Error('사업장을 선택해 주세요.');
  }

  const users = getAllUsers();
  const matched = users.find(u => u.id === id);

  if (!matched) {
    throw new Error('등록되지 않은 계정입니다. 관리자에게 문의하세요.');
  }

  // 비활성화 체크
  if (!matched.isActive) {
    throw new Error('비활성화된 계정입니다. 관리자에게 문의하세요.');
  }

  // 관리자 권한이 없는 계정으로 관리자 로그인을 시도한 경우
  if (role === 'admin' && matched.role !== 'admin') {
    throw new Error('관리자 권한이 없는 계정입니다.');
  }

  // 역할(Role) 검사
  if (matched.role !== role) {
    throw new Error('선택하신 회원 유형과 일치하지 않는 아이디입니다.');
  }

  // 사업장 사용자('site')인 경우, 매칭된 소속 공장명과 선택한 공장명의 일치 판단
  if (role === 'site' && matched.siteName !== siteName) {
    throw new Error('선택한 사업장에 접근 권한이 없는 계정입니다.');
  }

  // 패스워드 단순 검증
  if (matched.password !== password) {
    throw new Error('비밀번호가 올바르지 않습니다.');
  }

  // 로그인 성공 시 통계 기입 및 타임스탬프 기록
  const updatedUsers = users.map(u => {
    if (u.id === id) {
      const dateStr = new Date().toISOString().replace('T', ' ').substring(0, 19);
      return { ...u, lastLogin: dateStr };
    }
    return u;
  });
  saveAllUsers(updatedUsers);

  // 세션 기입 처리
  const userCanonical = getCanonicalWorkplaceId(matched);
  const matchedWp = userCanonical ? WORKPLACES.find(w => getCanonicalWorkplaceId(w) === userCanonical) : null;
  const isUserAdminBool = matched.role === 'admin' || matched.isAdmin === true;
  const resolvedSiteId = !isUserAdminBool
    ? (matched.siteId || matchedWp?.id || (userCanonical ? (/^\d+$/.test(userCanonical) ? `W${userCanonical.padStart(2, '0')}` : userCanonical) : null))
    : null;
  const resolvedSiteName = !isUserAdminBool
    ? (matched.siteName || matchedWp?.name || null)
    : null;

  const session: CurrentUser & { loginTimestamp: number } = {
    id: matched.id,
    role: matched.role,
    siteName: resolvedSiteName,
    siteId: resolvedSiteId,
    workplaceId: isUserAdminBool ? undefined : (matched.workplaceId || resolvedSiteId || undefined),
    workplaceName: isUserAdminBool ? undefined : (matched.workplaceName || resolvedSiteName || undefined),
    canonicalWorkplaceId: isUserAdminBool ? undefined : (userCanonical || undefined),
    permissions: matched.permissions,

    // 사용자관리의 역할/직책 정보를 세션에 그대로 유지합니다.
    accountId: matched.accountId || matched.loginId || matched.id,
    loginId: matched.loginId || matched.id,
    displayName: matched.displayName || matched.name,
    position: matched.position,
    department: matched.department || matched.dept,
    dept: matched.dept || matched.department,
    duty: matched.duty,
    safetyDutyRole: matched.safetyDutyRole,
    selfInspectionApprovalRole: matched.selfInspectionApprovalRole,
    isPrimary: matched.isPrimary,
    incidentApprovalAssignment: matched.incidentApprovalAssignment,
    incidentApprovalAssignments: matched.incidentApprovalAssignments,

    isAdmin: isUserAdminBool,
    approved: matched.approved ?? true,
    isApproved: matched.approved ?? true,
    canSave: matched.canSave ?? true,
    permission: matched.permissions?.includes('all') ? 'approved' : 'approved',
    email: matched.email || undefined,
    name: matched.displayName || matched.name || (isUserAdminBool ? 'admin 사용자' : (resolvedSiteName || '사업장 사용자')),
    isActive: matched.isActive ?? true,
    loginTimestamp: Date.now()
  };

  storeActiveSession(session);
  logEvent('LOGIN_SUCCESS', `User ${id} (${role}) initialized active session successful.`);
  return session;
}

/**
 * 로그인 세션을 완전히 청소하고 로그아웃 처리합니다.
 * @function performLogout
 */
export function performLogout(): void {
  logFunctionCall('authHelper.performLogout');
  storeActiveSession(null);
  logEvent('LOGOUT_SUCCESS', 'Active user session purged successfully.');
}

/**
 * Refreshes managed login accounts from Firestore before validating credentials.
 * Optimizes performance by directly fetching the single user account document instead of the entire collection.
 */
export async function performLoginCheckWithRemoteSync(
  id: string,
  password: string,
  role: 'admin' | 'site',
  siteName: string | null
): Promise<CurrentUser> {
  logFunctionCall('authHelper.performLoginCheckWithRemoteSync', { id, role, siteName });

  const trimmedId = id.trim();
  let remoteExists = false;
  let remoteData: any = null;

  try {
    // 0. PostgreSQL osh.user_accounts 우선 조회
    try {
      const pgUser = await findUserAccountInPostgres({ id: trimmedId });
      if (pgUser) {
        remoteExists = true;
        remoteData = pgUser;
        const currentLocalUsers = seedInitialUsersIfEmpty();
        const updatedUsers = currentLocalUsers.map(u => u.id === trimmedId ? { ...u, ...pgUser } : u);
        if (!updatedUsers.some(u => u.id === trimmedId)) {
          updatedUsers.push(pgUser);
        }
        saveAllUsers(updatedUsers);
        logEvent('LOGIN_REMOTE_SYNC', `Loaded matched account [${trimmedId}] from PostgreSQL.`);
      }
    } catch (pgErr) {
      console.warn('[LOGIN_POSTGRES_USER_SEARCH_FAILED]', pgErr);
    }

    if (!remoteExists) {
      // 1. 단일 사용자 문서 직접 정밀 조회 (컬렉션 전체 로딩 병목 타파)
      const docRef = doc(db, 'user_accounts', trimmedId);
      const docSnap = await runWithTimeout(getDoc(docRef), 2000);
      
      if (docSnap.exists()) {
        remoteExists = true;
        const remoteUser = docSnap.data() as UserAccount;
        remoteUser.id = docSnap.id;
        remoteData = remoteUser;
        
        // 로컬 캐시 사용자 정보만 기 업데이트 병합
        const currentLocalUsers = seedInitialUsersIfEmpty();
        const updatedUsers = currentLocalUsers.map(u => u.id === trimmedId ? { ...u, ...remoteUser } : u);
        if (!updatedUsers.some(u => u.id === trimmedId)) {
          updatedUsers.push(remoteUser);
        }
        saveAllUsers(updatedUsers);
        logEvent('LOGIN_REMOTE_SYNC', `Loaded single matched account [${trimmedId}] from Firestore.`);
      } else {
        logEvent('LOGIN_REMOTE_SYNC', `Account [${trimmedId}] not found in remote Firestore user_accounts.`);
        if (role === 'admin') {
          throw new Error(`REMOTE_ADMIN_ACCOUNT_NOT_FOUND:${trimmedId}`);
        }
      }
    }
  } catch (error: any) {
    if (error?.message && error.message.startsWith('REMOTE_ADMIN_ACCOUNT_NOT_FOUND:')) {
      throw error;
    }
    console.warn('Failed to refresh managed account directly from Firestore before login. Falling back to local cache.', error);
  }

  const session = performLoginCheck(trimmedId, password, role, siteName);

  if (remoteExists && remoteData) {
    // 원격 문서 기준으로 세션 정보 교정 (ID 및 로그인ID 보장)
    session.id = remoteData.id;
    session.loginId = remoteData.loginId || remoteData.id;
    session.role = remoteData.role || session.role;
    session.scope = remoteData.scope || session.scope;
    session.permissions = remoteData.permissions || session.permissions;
    session.name = remoteData.displayName || remoteData.name || session.name;
    session.displayName = remoteData.displayName || remoteData.name || session.displayName;
    session.accountId = remoteData.accountId || remoteData.loginId || remoteData.id || session.accountId;
    session.position = remoteData.position || session.position;
    session.department = remoteData.department || remoteData.dept || session.department;
    session.dept = remoteData.dept || remoteData.department || session.dept;
    session.duty = remoteData.duty || session.duty;
    session.safetyDutyRole = remoteData.safetyDutyRole || session.safetyDutyRole;
    session.selfInspectionApprovalRole = remoteData.selfInspectionApprovalRole ?? session.selfInspectionApprovalRole;
    session.isPrimary = remoteData.isPrimary ?? session.isPrimary;
    session.incidentApprovalAssignment = remoteData.incidentApprovalAssignment || session.incidentApprovalAssignment;
    session.incidentApprovalAssignments = remoteData.incidentApprovalAssignments || session.incidentApprovalAssignments;
    session.email = remoteData.email || session.email;
    session.googleEmail = remoteData.googleEmail || session.googleEmail;
    session.authEmail = remoteData.authEmail || session.authEmail;
    session.authUid = remoteData.authUid || session.authUid;
    session.isActive = remoteData.isActive ?? true;

    // performLoginCheck가 먼저 기록한 축약 세션을 원격 최신 프로필로 다시 영속화합니다.
    storeActiveSession(session);
  } else {
    // 원격 문서가 없는데 Google 연결(authUid)이 로컬 캐시에 등록되어 있는 사업장 계정인 경우, cloudAuthStatus를 ready로 만들지 않고 reauth_required 또는 anonymous로 설정합니다.
    const localUsers = getAllUsers();
    const localMatched = localUsers.find(u => u.id === trimmedId);
    if (localMatched && (localMatched.authUid || localMatched.googleEmail || localMatched.authProvider === 'google')) {
      session.cloudAuthStatus = 'reauth_required';
    }
  }

  return session;
}

/**
 * 사용자가 "전사 관리자(Admin)"인지 여부를 엄격하게 판단합니다.
 * 사업장 정보(siteName, siteId)가 있거나 사업장 역할(site, site_user, inspector 등)을 가진 계정은 절대 관리자로 판정하지 않습니다.
 * @function isUserAdmin
 * @param {CurrentUser | any} user - 검증 대상 사용자 정보 객체
 * @returns {boolean} 관리자 여부
 */
export function isUserAdmin(user: any): boolean {
  logFunctionCall('authHelper.isUserAdmin', { userId: user?.id, role: user?.role, siteName: user?.siteName });
  if (!user) return false;

  // 사업장 소속이 명시된 계정은 관리자 전용 기능 접근 불가 (사업장 사용자 확정)
  if (user.siteName || user.siteId || user.workplaceId || user.plantId) {
    return false;
  }

  // 사업장 전용 역할(site, site_user, inspector)은 관리자가 아님
  const roleLower = String(user.role || '').toLowerCase().trim();
  if (roleLower === 'site' || roleLower === 'site_user' || roleLower === 'inspector' || roleLower === 'viewer') {
    return false;
  }

  const isAdmin =
    roleLower === 'admin' ||
    roleLower === 'super_admin' ||
    roleLower === '관리자' ||
    (user.isAdmin === true && !user.siteName);
    
  return isAdmin;
}

/**
 * 분기 점검결과 보고서 접근 권한을 확인합니다. (전사 관리자 전용)
 * @function canAccessQuarterlyReport
 * @param {CurrentUser | any} user - 검증 대상 사용자 객체
 * @returns {boolean} 접근 권한 여부
 */
export function canAccessQuarterlyReport(user: any): boolean {
  return isUserAdmin(user);
}

/**
 * 사용자가 점검기록 저장 권한이 있는지 판단합니다.
 * @function canSave
 * @param {CurrentUser | any} user - 검증 대상 사용자 정보 객체
 * @returns {boolean} 저장 가능 여부
 */
export function canSave(user: any): boolean {
  logFunctionCall('authHelper.canSave', { userId: user?.id, role: user?.role });
  if (!user) return false;
  
  // viewer 역할은 전형적인 조회 전용이므로 권한 불가
  if (user.role === 'viewer') {
    return false;
  }
  
  // site 및 inspector 역할은 점검 작성/저장 가능
  if (user.role === 'site' || user.role === 'inspector') {
    return true;
  }
  
  // (1) 이메일이나 아이디 상 관리자 여부 확인
  const isAdminInstance = isUserAdmin(user);
  if (isAdminInstance) return true;
  
  // (2) 역할(role) 명칭 매칭 검진
  const roleLower = String(user.role || '').toLowerCase();
  const hasAuthRole = 
    roleLower === 'admin' || 
    roleLower === '관리자' || 
    roleLower === 'manager' ||
    user.role === 'admin' ||
    user.role === '관리자' ||
    user.role === 'manager';

  // (3) 사용자 오브젝트 플래그 검사 (site가 아니면서 개별 플래그가 참인 경우)
  const hasFlags =
    user.isAdmin === true ||
    user.approved === true ||
    user.isApproved === true ||
    user.canSave === true;

  // (4) 권한 리스트/문자열 검사 (site가 아니면서 개별 권한이 참인 경우)
  const hasPermissionString =
    user.permission === 'approved' ||
    user.permissions?.includes('all') ||
    user.permissions?.includes('write') ||
    user.permissions?.includes('save');

  const allowed = hasAuthRole || hasFlags || hasPermissionString;
  
  logEvent('AUTH', `canSave evaluation result for user [${user.id || 'unknown'}]: ${allowed}`);
  return allowed;
}

/**
 * 사용자가 점검기록 최종 완료 및 제출 권한이 있는지 판단합니다.
 * @function canSubmit
 * @param {CurrentUser | any} user - 검증 대상 사용자 정보 객체
 * @returns {boolean} 제출 가능 여부
 */
export function canSubmit(user: any): boolean {
  logFunctionCall('authHelper.canSubmit', { userId: user?.id, role: user?.role });
  if (!user) return false;
  
  // viewer 역할은 최종완료 권한 불가
  if (user.role === 'viewer') {
    return false;
  }

  // site 및 inspector 역할은 최종제출 가능
  if (user.role === 'site' || user.role === 'inspector') {
    return true;
  }

  const isAdminInstance = isUserAdmin(user);
  if (isAdminInstance) return true;

  const allowed =
    user.approved === true ||
    user.isApproved === true ||
    user.canSave === true ||
    user.permissions?.includes('all') ||
    user.permissions?.includes('submit');
  return allowed;
}

/**
 * 사용자가 점검기록을 편집할 수 있는지 판단합니다.
 * @function canEditInspection
 * @param {CurrentUser | any} user - 검증 대상 사용자 정보 객체
 * @returns {boolean} 편집 가능 여부
 */
export function canEditInspection(user: any): boolean {
  logFunctionCall('authHelper.canEditInspection', { userId: user?.id, role: user?.role });
  if (!user) return false;
  
  // viewer 역할은 편집 불가
  if (user.role === 'viewer') {
    return false;
  }

  // site 및 inspector 역할은 편집 가능
  if (user.role === 'site' || user.role === 'inspector') {
    return true;
  }

  const isAdminInstance = isUserAdmin(user);
  if (isAdminInstance) return true;

  const allowed =
    user.approved === true ||
    user.isApproved === true ||
    user.canSave === true ||
    user.permissions?.includes('all') ||
    user.permissions?.includes('write') ||
    user.permissions?.includes('edit');
  return allowed;
}

/**
 * 사용자가 전자서명을 저장할 수 있는지 판단합니다.
 * @function canSaveSignature
 * @param {CurrentUser | any} user - 검증 대상 사용자 정보 객체
 * @returns {boolean} 서명 저장 가능 여부
 */
export function canSaveSignature(user: any): boolean {
  logFunctionCall('authHelper.canSaveSignature', { userId: user?.id, role: user?.role });
  if (!user) return false;
  
  // viewer 역할은 서명 불가
  if (user.role === 'viewer') {
    return false;
  }

  // site 및 inspector 역할은 서명 가능
  if (user.role === 'site' || user.role === 'inspector') {
    return true;
  }

  const isAdminInstance = isUserAdmin(user);
  if (isAdminInstance) return true;

  const allowed =
    user.approved === true ||
    user.isApproved === true ||
    user.canSave === true ||
    user.permissions?.includes('all') ||
    user.permissions?.includes('signature') ||
    user.id !== ''; // 로컬 무로그인/비활성 계정 호환 보정
  return allowed;
}

/**
 * 특정 사업장의 재해사고를 등록·수정 및 사진 업로드/삭제할 수 있는지 검사
 * 
 * 정책:
 * - [관리자]: 전체 사업장 조회, 신규 등록, 수정, 사진 업로드/삭제 100% 허용
 * - [사업장 사용자]: 본인 사업장(canonicalWorkplaceId 기준 일치)에 한하여 조회, 신규 등록, 사진 업로드/삭제, 수정 허용
 * - [타 사업장]: 등록/수정/사진 업로드 절대 불가
 * - [비활성 계정 및 뷰어]: 쓰기 권한 차단
 * 
 * @function canWriteAccidentRecord
 * @param {any} user - 사용자 정보 객체
 * @param {any} siteId - 검사 대상 사업장 ID 또는 객체
 * @returns {boolean} 쓰기 허용 여부
 */
export function canWriteAccidentRecord(
  user: any,
  siteId: any
): boolean {
  logFunctionCall('authHelper.canWriteAccidentRecord', { userId: user?.id, siteId });
  if (!user) return false;

  // 1. 관리자 여부 우선 판정 (전체 사업장 쓰기 허용)
  if (isAdminRole(user.role) || isUserAdmin(user)) {
    return true;
  }

  // 2. 비활성 계정 및 viewer는 쓰기 권한 차단
  if (user.isActive === false || user.role === USER_ROLES.VIEWER || user.role === 'viewer') {
    return false;
  }

  // 3. 사업장 사용자 본인 사업장 canonical ID 대조 판정 (표준 ID 기준 비교)
  const userCanonicalWpId = getCanonicalWorkplaceId(user);
  const targetCanonicalWpId = getCanonicalWorkplaceId(siteId);

  if (userCanonicalWpId && targetCanonicalWpId) {
    return userCanonicalWpId === targetCanonicalWpId;
  }

  // 4. fallback: allowedSiteIds 권한 목록 대조
  if (Array.isArray(user.allowedSiteIds)) {
    const rawTarget = typeof siteId === 'string' ? siteId : (siteId?.id || '');
    if (user.allowedSiteIds.some((s: any) => getCanonicalWorkplaceId(s) === targetCanonicalWpId || s === rawTarget)) {
      return true;
    }
  }

  // 5. legacy fallback
  if (isSiteWriterRole(user.role)) {
    const legacySiteId = user.siteId || user.workplaceId || user.plantId;
    if (legacySiteId && (legacySiteId === siteId || legacySiteId === siteId?.id)) {
      return true;
    }
  }

  return false;
}

/**
 * 특정 사업장의 재해사고를 조회할 수 있는지 검사
 * @function canReadAccidentRecord
 * @param {any} user - 사용자 정보 객체
 * @param {any} siteId - 검사 대상 사업장 ID 또는 객체
 * @returns {boolean} 조회 허용 여부
 */
export function canReadAccidentRecord(
  user: any,
  siteId: any
): boolean {
  logFunctionCall('authHelper.canReadAccidentRecord', { userId: user?.id, siteId });
  if (!user) return false;

  // 1. 관리자 또는 조회전용 임원진은 모든 사업장 조회 허용
  if (
    isAdminRole(user.role)
    || isUserAdmin(user)
    || user.role === USER_ROLES.EXECUTIVE_VIEWER
    || user.role === 'executive_viewer'
    || user.scope === 'all'
  ) {
    return true;
  }

  // 2. 비활성 계정은 조회 불가
  if (user.isActive === false) {
    return false;
  }

  // 3. 본인 사업장 canonical ID 대조 판정
  const userCanonicalWpId = getCanonicalWorkplaceId(user);
  const targetCanonicalWpId = getCanonicalWorkplaceId(siteId);

  if (userCanonicalWpId && targetCanonicalWpId && userCanonicalWpId === targetCanonicalWpId) {
    return true;
  }

  // 4. 다중 사업장 조회 권한(allowedSiteIds)을 가지고 있는 경우
  if (Array.isArray(user.allowedSiteIds)) {
    const rawTarget = typeof siteId === 'string' ? siteId : (siteId?.id || '');
    if (user.allowedSiteIds.some((s: any) => getCanonicalWorkplaceId(s) === targetCanonicalWpId || s === rawTarget)) {
      return true;
    }
  }

  // 5. legacy fallback
  if (
    isSiteWriterRole(user.role)
    || user.role === USER_ROLES.VIEWER
    || user.role === 'viewer'
  ) {
    const legacySiteId = user.siteId || user.workplaceId || user.plantId;
    if (legacySiteId && (legacySiteId === siteId || legacySiteId === siteId?.id)) {
      return true;
    }
  }

  return false;
}

/**
 * 사용자 정보 객체 또는 사업장 식별자(siteId)로부터 사업장 이름을 반환합니다.
 * @function getUserWorkplaceName
 * @param {any} user - 사용자 정보 객체
 * @param {string} [siteId] - 사업장 식별자
 * @returns {string} 사업장 명칭
 */
export function getUserWorkplaceName(
  user?: any,
  siteId?: string
): string {
  if (user?.siteName) return user.siteName;
  if (user?.workplaceName) return user.workplaceName;
  
  const targetId = siteId || user?.siteId || user?.workplaceId || user?.plantId;
  if (targetId) {
    const matched = WORKPLACES.find(w => w.id === targetId || w.name === targetId);
    if (matched) return matched.name;
    return targetId;
  }
  return '전사/본사';
}
