// Firestore 보안 규칙 자동 검증 (Firebase Emulator 필요)
// 실행: (터미널1) npm run emulators   (터미널2) npm run test:rules
// 최초 1회: npm install  (Java 11+ 필요: Firebase Emulator 실행용)
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { readFileSync } from 'node:fs';
import { doc, getDoc, setDoc, writeBatch, collection, query, where, getDocs, updateDoc } from 'firebase/firestore';

const env = await initializeTestEnvironment({
  projectId: 'demo-sg-rules',
  firestore: { host: '127.0.0.1', port: 8080, rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') },
});
const results = [];
async function check(name, p, expect) {
  try { await (expect === 'ok' ? assertSucceeds(p) : assertFails(p)); results.push(['PASS', name]); }
  catch (e) { results.push(['FAIL', name, String(e?.message || e).slice(0, 200)]); }
}
const g = (uid, email, verified = true) => env.authenticatedContext(uid, { email, email_verified: verified, firebase: { sign_in_provider: 'google.com' } }).firestore();
const anon = env.unauthenticatedContext().firestore();

await env.clearFirestore();
await env.withSecurityRulesDisabled(async ctx => { await setDoc(doc(ctx.firestore(), 'system_bootstrap/owner'), { email: 'Owner@Example.com' }); });

function installBatch(db, uid, email, loginId = 'admin') {
  const b = writeBatch(db);
  b.set(doc(db, 'user_accounts', loginId), { id: loginId, loginId, role: 'admin', isActive: true, authUid: uid, linkedUid: uid, googleEmail: email, email, authEmail: email });
  b.set(doc(db, 'users', uid), { uid, id: loginId, accountId: loginId, role: 'admin', isAdmin: true, isActive: true, scope: 'all', email });
  b.set(doc(db, 'system_settings', 'company'), { companyName: '테스트산업㈜', industries: ['제조업'] });
  b.set(doc(db, 'system_settings', 'install'), { ownerUid: uid, installedAt: new Date().toISOString(), version: '1.0.0' });
  return b.commit();
}

// --- 설치 전 ---
await check('미인증 사용자: 설치상태 조회 허용', getDoc(doc(anon, 'system_settings/install')), 'ok');
await check('미인증 사용자: 회사정보 조회 허용', getDoc(doc(anon, 'system_settings/company')), 'ok');
await check('미인증 사용자: system_settings 목록 차단', getDocs(collection(anon, 'system_settings')), 'deny');
await check('비소유자: bootstrap/owner 조회 차단', getDoc(doc(g('u-x', 'x@example.com'), 'system_bootstrap/owner')), 'deny');
await check('소유자: bootstrap/owner 조회 허용(대소문자 무시)', getDoc(doc(g('u-owner', 'owner@example.com'), 'system_bootstrap/owner')), 'ok');
await check('누구도 bootstrap 문서 수정 불가', setDoc(doc(g('u-owner', 'owner@example.com'), 'system_bootstrap/owner'), { email: 'evil@example.com' }), 'deny');
await check('비소유자 설치 시도 차단', installBatch(g('u-x', 'x@example.com'), 'u-x', 'x@example.com'), 'deny');
await check('소유자라도 이메일 미인증이면 설치 차단', installBatch(g('u-owner', 'owner@example.com', false), 'u-owner', 'owner@example.com'), 'deny');
await check('소유자가 타인 UID로 관리자 생성 시도 차단', (() => { const db = g('u-owner', 'owner@example.com'); const b = writeBatch(db);
  b.set(doc(db, 'user_accounts', 'admin'), { id: 'admin', role: 'admin', isActive: true, authUid: 'u-other', googleEmail: 'owner@example.com' });
  b.set(doc(db, 'users', 'u-owner'), { id: 'admin', role: 'admin', isActive: true });
  b.set(doc(db, 'system_settings', 'install'), { ownerUid: 'u-owner', installedAt: 'x', version: '1' }); return b.commit(); })(), 'deny');
await check('설치 문서 없이 users 관리자 프로필 단독 생성 차단', setDoc(doc(g('u-owner', 'owner@example.com'), 'users/u-owner'), { id: 'admin', role: 'admin', isActive: true }), 'deny');
await check('소유자 최초 설치 허용', installBatch(g('u-owner', 'owner@example.com'), 'u-owner', 'owner@example.com'), 'ok');
await check('설치 후 재설치 차단', installBatch(g('u-owner', 'owner@example.com'), 'u-owner', 'owner@example.com', 'admin2'), 'deny');
await check('설치 문서 수정 차단', setDoc(doc(g('u-owner', 'owner@example.com'), 'system_settings/install'), { ownerUid: 'u-x', installedAt: 'x', version: '2' }), 'deny');

// --- 관리자 작업 ---
const admin = g('u-owner', 'owner@example.com');
await check('관리자: 회사정보 수정 허용', setDoc(doc(admin, 'system_settings/company'), { companyName: '변경산업' }, { merge: true }), 'ok');
await check('관리자: 사업장 등록 허용', setDoc(doc(admin, 'workplaces/W01'), { id: 'W01', name: '1 본사공장', region: '경인권역', industry: '제조업' }), 'ok');
await check('관리자: 사용자 계정 등록 허용', setDoc(doc(admin, 'user_accounts/site01'), { id: 'site01', loginId: 'site01', role: 'site', isActive: true, siteId: 'W01', siteName: '1 본사공장', googleEmail: 'site@example.com', safetyDutyRole: 'generalUser' }), 'ok');
await check('관리자: 사용자 계정 목록 조회 허용', getDocs(collection(admin, 'user_accounts')), 'ok');

// --- 미등록 Google 사용자 ---
const stranger = g('u-stranger', 'stranger@example.com');
await check('미등록 사용자: 사이트 역할 프로필 자가생성 차단', setDoc(doc(stranger, 'users/u-stranger'), { id: 'site01', accountId: 'site01', role: 'site_user', isActive: true, siteId: 'W01' }), 'deny');
await check('미등록 사용자: 점검기록 조회 차단', getDocs(collection(stranger, 'inspections')), 'deny');
await check('미등록 사용자: 점검기록 작성 차단', setDoc(doc(stranger, 'inspections/i1'), { a: 1 }), 'deny');
await check('미등록 사용자: 사용자계정 목록 차단', getDocs(collection(stranger, 'user_accounts')), 'deny');
await check('미등록 사용자: 사업장 목록 차단', getDocs(collection(stranger, 'workplaces')), 'deny');
await check('미등록 사용자: 사용자 프로필 목록 차단', getDocs(collection(stranger, 'users')), 'deny');
await check('미등록 사용자: 개선조치 조회 차단', getDocs(collection(stranger, 'improvement_actions')), 'deny');
await check('미등록 사용자: 회사정보 수정 차단', setDoc(doc(stranger, 'system_settings/company'), { companyName: 'hack' }, { merge: true }), 'deny');
await check('익명 사용자: 점검기록 조회 차단', getDocs(collection(env.authenticatedContext('anon-1', { firebase: { sign_in_provider: 'anonymous' } }).firestore(), 'inspections')), 'deny');

// --- 등록된 사업장 사용자 ---
const site = g('u-site', 'site@example.com');
await check('사업장 사용자: 본인 이메일 계정 조회(쿼리) 허용', getDocs(query(collection(site, 'user_accounts'), where('googleEmail', '==', 'site@example.com'))), 'ok');
await check('사업장 사용자: 연결 전 프로필 생성 차단', setDoc(doc(site, 'users/u-site'), { id: 'site01', accountId: 'site01', role: 'site_user', isActive: true, siteId: 'W01', siteName: '1 본사공장', safetyDutyRole: 'generalUser', allowedSiteIds: [], isAdmin: false }), 'deny');
await check('사업장 사용자: 본인 계정 UID 연결 허용', setDoc(doc(site, 'user_accounts/site01'), { authUid: 'u-site', linkedUid: 'u-site', authEmail: 'site@example.com' }, { merge: true }), 'ok');
await check('사업장 사용자: 관리자 역할 프로필 생성 차단', setDoc(doc(site, 'users/u-site'), { id: 'site01', accountId: 'site01', role: 'admin', isAdmin: true, isActive: true }), 'deny');
await check('사업장 사용자: 다른 사업장 프로필 생성 차단', setDoc(doc(site, 'users/u-site'), { id: 'site01', accountId: 'site01', role: 'site_user', isActive: true, siteId: 'W02', siteName: '2 타공장', safetyDutyRole: 'generalUser', allowedSiteIds: [], isAdmin: false }), 'deny');
await check('사업장 사용자: 직무 승격 프로필 차단', setDoc(doc(site, 'users/u-site'), { id: 'site01', accountId: 'site01', role: 'site_user', isActive: true, siteId: 'W01', siteName: '1 본사공장', safetyDutyRole: 'generalManager', allowedSiteIds: [], isAdmin: false }), 'deny');
await check('사업장 사용자: 추가 사업장 목록 자가부여 차단', setDoc(doc(site, 'users/u-site'), { id: 'site01', accountId: 'site01', role: 'site_user', isActive: true, siteId: 'W01', siteName: '1 본사공장', safetyDutyRole: 'generalUser', allowedSiteIds: ['W02'], isAdmin: false }), 'deny');
await check('사업장 사용자: 정상 프로필 생성 허용', setDoc(doc(site, 'users/u-site'), { id: 'site01', accountId: 'site01', role: 'site_user', isActive: true, siteId: 'W01', siteName: '1 본사공장', safetyDutyRole: 'generalUser', allowedSiteIds: [], isAdmin: false, scope: 'workplace' }), 'ok');
await check('사업장 사용자: 프로필로 관리자 승격 차단', updateDoc(doc(site, 'users/u-site'), { role: 'admin', isAdmin: true }), 'deny');
await check('사업장 사용자: 본인 계정 역할 승격 차단', updateDoc(doc(site, 'user_accounts/site01'), { role: 'admin' }), 'deny');
await check('사업장 사용자: 점검기록 조회 허용', getDocs(collection(site, 'inspections')), 'ok');
await check('사업장 사용자: 점검기록 작성 허용', setDoc(doc(site, 'inspections/i-site-1'), { workplaceId: 'W01', quarter: '2027-Q1' }), 'ok');
await check('사업장 사용자: 사업장 목록 조회 허용', getDocs(collection(site, 'workplaces')), 'ok');
await check('사업장 사용자: 사업장 정보 수정 차단', setDoc(doc(site, 'workplaces/W01'), { name: 'hack' }, { merge: true }), 'deny');
await check('사업장 사용자: 회사정보 수정 차단', setDoc(doc(site, 'system_settings/company'), { companyName: 'hack' }, { merge: true }), 'deny');
await check('사업장 사용자: 사용자 계정 생성 차단', setDoc(doc(site, 'user_accounts/evil'), { role: 'admin', isActive: true, authUid: 'u-site' }), 'deny');

// --- 사용자관리 화면 방식(사업장 ID는 workplaceId 로만 저장) 계정 ---
await check('관리자: workplaceId 방식 계정 등록 허용', setDoc(doc(admin, 'user_accounts/site02'), { id: 'site02', loginId: 'site02', role: 'site', isActive: true, workplaceId: 'WP_A', siteName: 'A공장', googleEmail: 'site2@example.com', safetyDutyRole: 'generalUser', authUid: 'u-site2', linkedUid: 'u-site2' }), 'ok');
const site2 = g('u-site2', 'site2@example.com');
await check('사업장 사용자2: 사업장명만 맞추고 다른 사업장 ID 지정 차단', setDoc(doc(site2, 'users/u-site2'), { id: 'site02', accountId: 'site02', role: 'site_user', isActive: true, siteName: 'A공장', siteId: 'W01', canonicalWorkplaceId: 'W01', safetyDutyRole: 'generalUser', allowedSiteIds: [], isAdmin: false }), 'deny');
await check('사업장 사용자2: 다른 사업장 workplaceId 지정 차단', setDoc(doc(site2, 'users/u-site2'), { id: 'site02', accountId: 'site02', role: 'site_user', isActive: true, siteName: 'A공장', siteId: 'WP_A', workplaceId: 'W01', safetyDutyRole: 'generalUser', allowedSiteIds: [], isAdmin: false }), 'deny');
await check('사업장 사용자2: 등록된 사업장 ID 프로필 허용', setDoc(doc(site2, 'users/u-site2'), { id: 'site02', accountId: 'site02', role: 'site_user', isActive: true, siteName: 'A공장', siteId: 'WP_A', workplaceId: 'WP_A', plantId: 'WP_A', canonicalWorkplaceId: 'WP_A', safetyDutyRole: 'generalUser', allowedSiteIds: [], isAdmin: false, scope: 'workplace' }), 'ok');
await check('사업장 사용자2: 타 사업장 일정 조회 차단', getDocs(query(collection(site2, 'safety_calendar_events'), where('scope', '==', 'site'), where('siteId', '==', 'W01'))), 'deny');
await check('사업장 사용자2: 본인 사업장 일정 조회 허용', getDocs(query(collection(site2, 'safety_calendar_events'), where('scope', '==', 'site'), where('siteId', '==', 'WP_A'))), 'ok');

// --- 계정 비활성화 ---
await env.withSecurityRulesDisabled(async ctx => { await updateDoc(doc(ctx.firestore(), 'user_accounts/site01'), { isActive: false }); });
await check('비활성 계정: 프로필 재동기화 차단', updateDoc(doc(site, 'users/u-site'), { lastLoginAt: 'now' }), 'deny');

await env.cleanup();
const failed = results.filter(r => r[0] === 'FAIL');
for (const r of results) console.log(r.join(' | '));
console.log(`\nTOTAL ${results.length}, PASS ${results.length - failed.length}, FAIL ${failed.length}`);
process.exit(failed.length ? 1 : 0);
