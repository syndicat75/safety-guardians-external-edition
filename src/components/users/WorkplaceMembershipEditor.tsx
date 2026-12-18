import React, { useEffect, useState } from 'react';
import type { UserAccount } from '../../types';
import { auth, db } from '../../utils/firebase';
import { WORKPLACES } from '../../data/workplaces';
import { getCurrentSession, isUserAdmin } from '../../utils/authHelper';
import { MEMBERSHIP_ROLES, primarySite, readMembershipForAccount, saveMembershipForAccount, type MembershipSites, type MembershipRole } from '../../utils/workplaceMemberships';

export default function WorkplaceMembershipEditor({ account, onSaved }: { account: UserAccount; onSaved?: () => void }) {
  const [sites, setSites] = useState<MembershipSites>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState('');
  const [linked, setLinked] = useState(false);
  const [email, setEmail] = useState('');
  // External Edition: 이메일 하드코딩 대신 현재 로그인 세션의 관리자 역할로 판단 (최종 권한은 Firestore 보안 규칙이 서버에서 재검증)
  const sessionUser = getCurrentSession();
  const allowedAdmin = !!auth.currentUser?.emailVerified && !!sessionUser && isUserAdmin(sessionUser);
  const primary = primarySite(account);
  useEffect(() => {
    let active = true;
    setLoading(true); setReady(false); setNotice('');
    readMembershipForAccount(db, account).then(value => {
      if (active) { setSites(value.sites); setLinked(value.linked); setEmail(value.email); setReady(true); }
    }).catch(() => {
      if (active) setNotice('겸직 설정을 불러오지 못했습니다. Firebase 겸직 보안 규칙 적용 및 연결 상태를 확인해 주세요.');
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [account.id, account.authUid, account.linkedUid]);
  const save = async () => {
    if (!ready || !allowedAdmin || saving) return;
    setSaving(true); setNotice('');
    try {
      const result = await saveMembershipForAccount(db, account, sites, auth.currentUser?.uid || '');
      setLinked(result.linked);
      setNotice(result.linked ? '겸직 권한을 저장했습니다. 해당 사용자는 다시 로그인해 주세요.' : '겸직 예정 정보를 저장했습니다. 등록된 Google 계정의 최초 로그인 및 UID 연결 후 활성화됩니다.');
      onSaved?.();
    } catch (e: any) { setNotice(e?.message || '겸직 설정 저장에 실패했습니다.'); }
    finally { setSaving(false); }
  };
  return <section className="rounded-2xl border border-indigo-200 bg-indigo-50/50 p-3 space-y-2">
    <h4 className="text-xs font-black text-indigo-900">겸직 사업장 관리 (기존 계정 유지)</h4>
    <p className="text-[11px] text-slate-600">주 사업장은 기존 계정 정보로 유지됩니다. 겸직 사업장별 담당 역할만 별도 저장합니다.</p>
    <p className="text-xs font-bold">주 사업장: {account.siteName || account.workplaceName}</p>
    {ready && <p className="text-xs font-semibold text-indigo-700">{linked ? 'Google UID 연결 완료' : 'Google UID 연결 대기 · 사전 설정 가능'}</p>}
    {ready && !email && <p className="text-xs text-amber-700">Google 이메일을 먼저 등록·저장해 주세요.</p>}
    {account.isActive === false && <p className="text-xs text-amber-700">비활성 계정은 활성화 후 변경 가능합니다.</p>}
    {loading && <p className="text-xs text-slate-500">겸직 설정 확인 중...</p>}
    {ready && <div className="space-y-2 max-h-48 overflow-y-auto">
      {WORKPLACES.filter(w => w.id !== primary).map(w => <div key={w.id} className="flex items-center gap-2">
        <label className="flex-1 text-xs font-semibold flex gap-2 items-center">
          <input type="checkbox" checked={!!sites[w.id]} disabled={!allowedAdmin || saving || account.isActive === false || !email}
            onChange={e => setSites(prev => { const next = {...prev}; if(e.target.checked) next[w.id]=(MEMBERSHIP_ROLES.some(r => r.value === account.safetyDutyRole) ? account.safetyDutyRole : 'generalUser') as MembershipRole; else delete next[w.id]; return next; })} />
          {w.name}
        </label>
        {sites[w.id] && <select aria-label={w.name + ' 겸직 역할'} value={sites[w.id]} disabled={!allowedAdmin || saving || account.isActive === false || !email}
          className="text-xs border rounded bg-white p-1" onChange={e => setSites(prev => ({...prev,[w.id]:e.target.value as MembershipRole}))}>
          {MEMBERSHIP_ROLES.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
        </select>}
      </div>)}
    </div>}
    {notice && <p role="status" className="text-xs text-indigo-800 break-words">{notice}</p>}
    {!allowedAdmin && <p className="text-xs text-slate-500">겸직 권한 변경은 등록된 최고관리자 Google 계정에서만 가능합니다.</p>}
    <button type="button" onClick={save} disabled={!ready || !allowedAdmin || saving || account.isActive === false || !email}
      className="w-full bg-indigo-600 text-white font-bold text-xs p-2 rounded-lg disabled:opacity-40">
      {saving ? '저장 중...' : '겸직 권한 별도 저장'}
    </button>
  </section>;
}
