import type { CurrentUser, UserAccount } from '../types';
import { WORKPLACES } from '../data/workplaces';
import { collection, doc, getDocFromServer, getDocsFromServer, setDoc, serverTimestamp, type Firestore } from 'firebase/firestore';

export const MEMBERSHIP_COLLECTION = 'workplace_memberships';
export const MEMBERSHIP_ROLES = [
  { value: 'generalManager', label: '안전보건총괄책임자' },
  { value: 'safetyHealthManager', label: '안전보건관리담당자' },
  { value: 'supervisor', label: '관리감독자' },
  { value: 'riskAssessmentManager', label: '위험성평가 담당자' },
  { value: 'generalUser', label: '일반 담당자' }
] as const;
export type MembershipRole = typeof MEMBERSHIP_ROLES[number]['value'];
export type MembershipSites = Record<string, MembershipRole>;
export type MembershipOption = { siteId: string; siteName: string; role: MembershipRole; primary: boolean };
type Grant = { accountId: string; authUid: string; sites: MembershipSites };
const grants = new Map<string, Grant>();
type Plan = { accountId: string; email: string; sites: MembershipSites };
const plans = new Map<string, Plan>();
const planId = (id: string) => 'pending:' + id;
const accountEmail = (account: Partial<UserAccount>) => String(account.googleEmail || account.authEmail || '').trim().toLowerCase();
function parsePlan(id: string, data: any): Plan | null {
  if (!data || !data.accountId || id !== planId(data.accountId) || typeof data.email !== 'string' || !data.email) return null;
  return { accountId: data.accountId, email: data.email, sites: cleanSites(data.sites) };
}
const SWITCH_KEY = 'sg_verified_workplace_switch';

export function normalizeMembershipSite(value: unknown): string {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const num = raw.match(/^W?0*(\d+)$/i);
  return WORKPLACES.find(w => w.id === raw || w.name === raw ||
    (num && w.id === 'W' + num[1].padStart(2, '0')))?.id || '';
}
export function primarySite(account: Partial<UserAccount>): string {
  return normalizeMembershipSite(account.siteId) || normalizeMembershipSite(account.workplaceId) ||
    normalizeMembershipSite(account.siteName) || normalizeMembershipSite(account.workplaceName);
}
function normalizeRole(value: unknown): MembershipRole {
  return MEMBERSHIP_ROLES.some(r => r.value === value) ? value as MembershipRole : 'generalUser';
}
function cleanSites(sites: unknown): MembershipSites {
  const result: MembershipSites = {};
  if (!sites || typeof sites !== 'object' || Array.isArray(sites)) return result;
  for (const [id, role] of Object.entries(sites)) {
    if (normalizeMembershipSite(id) === id && MEMBERSHIP_ROLES.some(r => r.value === role)) result[id] = role as MembershipRole;
  }
  return result;
}
function parseGrant(uid: string, data: any): Grant | null {
  if (!data || data.authUid !== uid || typeof data.accountId !== 'string' || !data.accountId) return null;
  return { authUid: uid, accountId: data.accountId, sites: cleanSites(data.sites) };
}
function withDeadline<T>(promise: Promise<T>, ms = 3500): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('사업장 겸직 권한 조회 시간 초과')), ms);
    promise.then(value => { clearTimeout(timer); resolve(value); }, err => { clearTimeout(timer); reject(err); });
  });
}
export async function refreshWorkplaceMemberships(db: Firestore): Promise<boolean> {
  try {
    const snap = await withDeadline(getDocsFromServer(collection(db, MEMBERSHIP_COLLECTION)));
    grants.clear(); plans.clear();
    snap.forEach(d => {
      const p = parsePlan(d.id, d.data());
      if (p) { plans.set(p.accountId, p); return; }
      const g = parseGrant(d.id, d.data()); if (g) grants.set(g.accountId, g);
    });
    return true;
  } catch {
    grants.clear(); plans.clear();
    return false;
  }
}
async function liveMembershipAccount(db: Firestore, id: string): Promise<UserAccount> {
  const snap = await withDeadline(getDocFromServer(doc(db, 'user_accounts', id)));
  if (!snap.exists()) throw new Error('서버 사용자 계정을 찾을 수 없습니다.');
  return { ...snap.data(), id: snap.id } as UserAccount;
}
export async function readMembershipForAccount(db: Firestore, account: UserAccount): Promise<{ sites: MembershipSites; linked: boolean; email: string }> {
  const live = await liveMembershipAccount(db, account.id);
  const uid = live.authUid || live.linkedUid;
  const pending = await withDeadline(getDocFromServer(doc(db, MEMBERSHIP_COLLECTION, planId(account.id))));
  if (pending.exists()) {
    const plan = parsePlan(pending.id, pending.data());
    if (!plan) throw new Error('겸직 예정 정보가 올바르지 않습니다.');
    return { sites: plan.sites, linked: Boolean(uid) && plan.email === accountEmail(live), email: accountEmail(live) };
  }
  if (!uid) return { sites: {}, linked: false, email: accountEmail(live) };
  const snap = await withDeadline(getDocFromServer(doc(db, MEMBERSHIP_COLLECTION, uid)));
  if (!snap.exists()) return { sites: {}, linked: true, email: accountEmail(live) };
  const grant = parseGrant(uid, snap.data());
  if (!grant || grant.accountId !== account.id) throw new Error('겸직 권한 문서의 계정 연결이 일치하지 않습니다.');
  return { sites: grant.sites, linked: true, email: accountEmail(live) };
}
export async function saveMembershipForAccount(db: Firestore, account: UserAccount, sites: MembershipSites, actorUid: string): Promise<{ linked: boolean }> {
  const live = await liveMembershipAccount(db, account.id);
  const uid = live.authUid || live.linkedUid;
  const email = accountEmail(live);
  if (!actorUid || live.isActive !== true || live.role !== 'site') throw new Error('활성 사업장 사용자만 설정할 수 있습니다.');
  const pending = await withDeadline(getDocFromServer(doc(db, MEMBERSHIP_COLLECTION, planId(account.id))));
  const clean = cleanSites(sites);
  delete clean[primarySite(live)];
  if (pending.exists() || !uid) {
    if (!email) throw new Error('먼저 Google 이메일을 사용자 계정에 등록해 주세요.');
    await setDoc(doc(db, MEMBERSHIP_COLLECTION, planId(account.id)), {
      accountId: account.id, email, sites: clean, updatedByUid: actorUid, updatedAt: serverTimestamp()
    });
  } else {
    await setDoc(doc(db, MEMBERSHIP_COLLECTION, uid), {
      accountId: account.id, authUid: uid, sites: clean, updatedByUid: actorUid, updatedAt: serverTimestamp()
    });
  }
  if (!await refreshWorkplaceMemberships(db)) throw new Error('저장은 수행했으나 서버 목록 재조회에 실패했습니다. 다시 열어 확인해 주세요.');
  return { linked: Boolean(uid) };
}
export function membershipSummary(account: UserAccount): { sites: MembershipSites; pending: boolean } {
  const plan = plans.get(account.id);
  const uid = account.authUid || account.linkedUid;
  if (plan) return { sites: plan.sites, pending: !uid || plan.email !== accountEmail(account) };
  const grant = grants.get(account.id);
  return { sites: grant?.sites || {}, pending: !uid || grant?.authUid !== uid };
}
export function membershipOptions(account: UserAccount): MembershipOption[] {
  const siteId = primarySite(account);
  const workplace = WORKPLACES.find(w => w.id === siteId);
  if (!workplace || account.isActive === false || account.role !== 'site') return [];
  const primary = { siteId, siteName: workplace.name, role: normalizeRole(account.safetyDutyRole), primary: true };
  const grant = grants.get(account.accountId || account.id) || grants.get(account.id);
  const uid = account.authUid || account.linkedUid;
  const plan = plans.get(account.id);
  const sites = plan ? (uid && plan.email === accountEmail(account) ? plan.sites : {}) : (uid && grant?.authUid === uid ? grant.sites : {});
  return [primary, ...Object.entries(sites).filter(([id]) => id !== siteId).flatMap(([id, role]) => {
    const wp = WORKPLACES.find(w => w.id === id);
    return wp ? [{ siteId: id, siteName: wp.name, role, primary: false }] : [];
  })];
}
/** Only a fresh server account and a fresh grant list can enable extra sites. */
export async function verifiedMembershipOptions(db: Firestore, account: UserAccount, uid: string, verifiedEmail?: string): Promise<{ account: UserAccount; options: MembershipOption[] } | null> {
  if (!await refreshWorkplaceMemberships(db)) return null;
  if (!grants.has(account.id) && !plans.has(account.id)) return null;
  try {
    let live = await liveMembershipAccount(db, account.id);
    if (live.isActive !== true || live.role !== 'site') return null;
    const plan = plans.get(account.id);
    if (plan && (!verifiedEmail || verifiedEmail.toLowerCase() !== plan.email || accountEmail(live) !== plan.email)) return null;
    // A verified pending plan may bind only its own pre-registered email, never replace another UID.
    if (plan && !live.authUid && (!live.linkedUid || live.linkedUid === uid)) {
      await withDeadline(setDoc(doc(db, 'user_accounts', account.id), {
        authUid: uid, linkedUid: uid, authEmail: plan.email, googleEmail: plan.email,
        authProvider: 'google', connectionStatus: 'linked', googleLinkStatus: 'linked',
        updatedAt: new Date().toISOString()
      }, { merge: true }));
      live = await liveMembershipAccount(db, account.id);
    }
    if ((live.authUid || live.linkedUid) !== uid || (plan && accountEmail(live) !== plan.email)) return null;
    const verified = { ...live, authUid: uid } as UserAccount;
    return { account: verified, options: membershipOptions(verified) };
  } catch { return null; }
}
function projectedRoleFields(option: MembershipOption) {
  const incidentRole = option.role === 'generalManager' ? 'SITE_INCIDENT_APPROVER' :
    option.role === 'safetyHealthManager' ? 'SITE_INCIDENT_REVIEWER' : null;
  const assignment = incidentRole ? {
    roles: [incidentRole], scope: 'workplace', workplaceId: option.siteId,
    workplaceName: option.siteName, isPrimary: true, isActive: true
  } : undefined;
  return {
    siteId: option.siteId, workplaceId: option.siteId, siteName: option.siteName, workplaceName: option.siteName,
    plantId: option.siteId, canonicalWorkplaceId: String(Number(option.siteId.slice(1))),
    safetyDutyRole: option.role,
    position: MEMBERSHIP_ROLES.find(r => r.value === option.role)?.label || '',
    duty: MEMBERSHIP_ROLES.find(r => r.value === option.role)?.label || '',
    selfInspectionApprovalRole: option.role === 'generalManager' ? 'general_manager' : option.role === 'safetyHealthManager' ? 'inspector' : null,
    incidentApprovalAssignment: assignment, incidentApprovalAssignments: assignment ? [assignment] : [],
    isPrimary: Boolean(assignment)
  };
}
export function projectAccountForSite(account: UserAccount, siteId: string): UserAccount {
  const option = membershipOptions(account).find(o => !o.primary && o.siteId === normalizeMembershipSite(siteId));
  return option ? { ...account, ...projectedRoleFields(option) } as UserAccount : account;
}
export function applyMembershipSession(base: CurrentUser, options: MembershipOption[], siteId: string): CurrentUser {
  const chosen = options.find(o => o.siteId === siteId);
  if (!chosen || options.length < 2) return base;
  const primary = options.find(o => o.primary);
  if (!primary) return base;
  // Keep identity, authentication and system role unchanged. Only the active workplace role is projected.
  return { ...base, ...(chosen.primary ? {} : projectedRoleFields(chosen)),
    membershipOptions: options, activeMembershipSiteId: chosen.siteId, primaryMembershipSiteId: primary.siteId
  } as CurrentUser;
}
export function isSecondaryMembership(session: any): boolean {
  return !!session?.activeMembershipSiteId && session.activeMembershipSiteId !== session.primaryMembershipSiteId;
}
export async function verifySecondaryMembership(db: Firestore, session: CurrentUser, uid: string): Promise<void> {
  if (session.authUid !== uid || session.role !== 'site') throw new Error('현재 Google 인증과 겸직 세션이 일치하지 않습니다.');
  const accountId = session.accountId || session.id;
  const [grantSnap, userSnap, planSnap] = await Promise.all([
    withDeadline(getDocFromServer(doc(db, MEMBERSHIP_COLLECTION, uid))),
    withDeadline(getDocFromServer(doc(db, 'user_accounts', accountId))),
    withDeadline(getDocFromServer(doc(db, MEMBERSHIP_COLLECTION, planId(accountId))))
  ]);
  const grant = parseGrant(uid, grantSnap.data());
  const live = userSnap.data();
  const plan = planSnap.exists() ? parsePlan(planSnap.id, planSnap.data()) : null;
  const sites = planSnap.exists()
    ? (plan && plan.email === accountEmail(live || {}) && plan.email === String(session.authEmail || session.googleEmail || '').toLowerCase() ? plan.sites : {})
    : (grant?.accountId === accountId ? grant.sites : {});
  if (!live || live.isActive !== true || live.role !== 'site' ||
      (live.authUid !== uid && live.linkedUid !== uid) ||
      sites[session.activeMembershipSiteId || ''] !== session.safetyDutyRole) throw new Error('겸직 사업장 권한이 변경되었습니다. 다시 로그인해 주세요.');
}
export function setMembershipSwitch(uid: string, siteId: string): boolean {
  try { sessionStorage.setItem(SWITCH_KEY, JSON.stringify({ uid, siteId })); return true; } catch { return false; }
}
export function consumeMembershipSwitch(uid: string): string {
  try {
    const value = JSON.parse(sessionStorage.getItem(SWITCH_KEY) || 'null');
    sessionStorage.removeItem(SWITCH_KEY);
    return value?.uid === uid ? normalizeMembershipSite(value.siteId) : '';
  } catch { return ''; }
}
export function clearMembershipSwitch(): void { try { sessionStorage.removeItem(SWITCH_KEY); } catch {} }
