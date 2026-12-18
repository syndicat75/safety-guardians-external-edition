/**
 * 헤더 알림센터 (12항) + 푸시 알림 설정 (11항)
 * 기존 앱에는 알림센터 UI가 없어 새로 추가하며, 안전보건캘린더 알림만 다룹니다(중복 알림센터 없음).
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { collection, getDocs, limit, orderBy, query, where } from 'firebase/firestore';
import { Bell, BellOff, BellRing, CheckCheck, Loader2, Settings, Smartphone, Star, X } from 'lucide-react';
import { auth, db } from '../../../utils/firebase';
import { CurrentUser } from '../../../types';
import { CALENDAR_CATEGORIES, CALENDAR_COLLECTIONS as C } from '../core/types';
import { addDays, formatDateTimeKo, kstDateKey } from '../core/kst';
import { DEFAULT_REMINDER_OFFSETS, REMINDER_PRESETS, ReminderDefaultKey, reminderLabel } from '../core/reminders';
import { resolveIdentity } from '../calendarService';
import { DeviceDoc, PushEnvironment, currentDevice, detectPushEnvironment, disablePush, enablePush, sendTestPush } from '../pushNotifications';
import { CalendarAlert, ReadState, UserPrefs, computeAlerts, isUnread, loadPrefs, loadReadState, savePrefs, saveReadState } from './alerts';
import { CALENDAR_CHANGED_EVENT, loadCalendarData } from './useCalendarData';
import { CATEGORY_THEME, FONT_STYLE } from './theme';

export const ALERT_RANGE = (today = kstDateKey()): [string, string] => [addDays(today, -14), addDays(today, 92)];

/** 알림 목록·읽음 상태 공용 훅 (헤더 종 + 캘린더 현황 카드) */
export function useCalendarAlerts(user: CurrentUser | null) {
  const fbUid = auth.currentUser?.uid || '';
  const identity = useMemo(() => resolveIdentity(user), [fbUid, user?.id, user?.siteId, user?.activeMembershipSiteId, user?.role, (user as any)?.safetyDutyRole]);
  const [alerts, setAlerts] = useState<CalendarAlert[]>([]);
  const [readState, setReadState] = useState<ReadState>({ readKeys: [], readAllAt: 0 });
  const [prefs, setPrefs] = useState<UserPrefs | null>(null);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async (force = false) => {
    if (!identity?.uid || !user) return;
    setLoading(true);
    try {
      const [start, end] = ALERT_RANGE();
      const [data, rs, pf] = await Promise.all([loadCalendarData(identity, user, start, end, force), loadReadState(identity.uid), loadPrefs(identity.uid)]);
      setPrefs(pf);
      setReadState(rs);
      setAlerts(computeAlerts(data.items, data.events, pf));
    } catch (e) { console.warn('[SAFETY_CALENDAR_ALERTS]', e); } finally { setLoading(false); }
  }, [identity?.uid, identity?.siteId, identity?.isAdmin]);

  useEffect(() => {
    void refresh();
    const t = window.setInterval(() => void refresh(), 10 * 60 * 1000);
    const onChange = () => void refresh(true);
    window.addEventListener(CALENDAR_CHANGED_EVENT, onChange);
    window.addEventListener('sg-calendar-alerts-refresh', onChange);
    return () => { window.clearInterval(t); window.removeEventListener(CALENDAR_CHANGED_EVENT, onChange); window.removeEventListener('sg-calendar-alerts-refresh', onChange); };
  }, [refresh]);

  const markRead = async (keys: string[] | 'all') => {
    if (!identity?.uid) return;
    const next: ReadState = keys === 'all' ? { readKeys: [], readAllAt: Date.now() } : { ...readState, readKeys: [...new Set([...readState.readKeys, ...keys])] };
    setReadState(next);
    await saveReadState(identity.uid, next).catch(e => console.warn('[SAFETY_CALENDAR_READ_SAVE]', e));
    window.dispatchEvent(new CustomEvent('sg-calendar-read-changed', { detail: next }));
  };

  useEffect(() => {
    const onRead = (e: Event) => setReadState((e as CustomEvent).detail);
    window.addEventListener('sg-calendar-read-changed', onRead);
    return () => window.removeEventListener('sg-calendar-read-changed', onRead);
  }, []);

  const unread = alerts.filter(a => isUnread(a, readState));
  return { identity, alerts, readState, prefs, setPrefs, unread, unreadImportant: unread.filter(a => a.important), loading, refresh, markRead };
}

interface Props {
  currentUser: CurrentUser;
  onOpenItem: (key: string, date: string) => void;
}

const KIND_LABEL: Record<CalendarAlert['kind'], string> = { reminder: '일정 알림', overdue: '기한초과', changed: '일정 변경', cancelled: '일정 취소', new: '새 일정' };

export default function NotificationCenter({ currentUser, onOpenItem }: Props) {
  const { identity, alerts, readState, prefs, setPrefs, unread, loading, refresh, markRead } = useCalendarAlerts(currentUser);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'alerts' | 'push' | 'history'>('alerts');
  const [filter, setFilter] = useState<'all' | 'unread' | 'important' | CalendarAlert['kind']>('all');

  const shown = alerts.filter(a => filter === 'all' ? true : filter === 'unread' ? isUnread(a, readState) : filter === 'important' ? a.important : a.kind === filter);

  if (!identity) return null;
  return (
    <div className="relative" style={FONT_STYLE}>
      <button type="button" onClick={() => setOpen(o => !o)} aria-label={`안전보건캘린더 알림 ${unread.length}건 미확인`} title="안전보건캘린더 알림"
        className="relative flex items-center justify-center bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-full h-8 w-8 shrink-0">
        <Bell className="w-4 h-4 text-indigo-600" />
        {unread.length > 0 && <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white text-[10px] font-black flex items-center justify-center">{unread.length > 99 ? '99+' : unread.length}</span>}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-[49]" onClick={() => setOpen(false)} aria-hidden />
          <div className="fixed md:absolute inset-x-2 top-16 md:inset-x-auto md:right-0 md:top-10 z-[50] md:w-[400px] max-h-[75vh] bg-white rounded-2xl shadow-2xl border border-slate-200 flex flex-col">
            <div className="flex items-center justify-between px-3 py-2 border-b border-slate-100">
              <div className="flex gap-1">
                {([['alerts', '알림'], ['push', '푸시 설정'], ['history', '발송 이력']] as const).map(([k, l]) => (
                  <button key={k} type="button" onClick={() => setTab(k)} className={`px-2.5 py-1 rounded-lg text-xs font-bold ${tab === k ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>{l}</button>
                ))}
              </div>
              <button type="button" onClick={() => setOpen(false)} aria-label="닫기" className="p-1 rounded hover:bg-slate-100"><X className="w-4 h-4" /></button>
            </div>
            {tab === 'alerts' && (<>
              <div className="flex flex-wrap items-center gap-1 px-3 py-2 border-b border-slate-100">
                {([['all', '전체'], ['unread', '읽지 않음'], ['important', '중요'], ['overdue', '기한초과'], ['reminder', '일정 알림'], ['changed', '변경']] as const).map(([k, l]) => (
                  <button key={k} type="button" onClick={() => setFilter(k as any)} className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${filter === k ? 'bg-slate-800 text-white border-slate-800' : 'border-slate-200 text-slate-600'}`}>{l}</button>
                ))}
                <button type="button" onClick={() => void markRead('all')} className="ml-auto text-[11px] font-bold text-indigo-700 inline-flex items-center gap-0.5"><CheckCheck className="w-3.5 h-3.5" />모두 읽음</button>
              </div>
              <div className="overflow-y-auto flex-1 divide-y divide-slate-100">
                {loading && !alerts.length && <p className="p-4 text-xs text-slate-400 flex items-center gap-1"><Loader2 className="w-3.5 h-3.5 animate-spin" />불러오는 중…</p>}
                {!loading && !shown.length && <p className="p-6 text-center text-xs text-slate-400">알림이 없습니다.</p>}
                {shown.map(a => {
                  const t = a.item ? CATEGORY_THEME[a.item.category] : null;
                  const Icon = t?.icon || Bell;
                  const un = isUnread(a, readState);
                  return (
                    <button key={a.key} type="button" onClick={() => { void markRead([a.key]); if (a.item) onOpenItem(a.item.key, a.item.occurrenceDate); setOpen(false); }}
                      className={`w-full text-left px-3 py-2 flex gap-2 hover:bg-slate-50 ${un ? 'bg-indigo-50/50' : ''}`}>
                      <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${a.kind === 'overdue' ? 'text-red-600' : 'text-slate-500'}`} aria-label={t?.label} />
                      <div className="min-w-0 flex-1">
                        <p className="text-[10px] font-bold text-slate-500 flex items-center gap-1">{KIND_LABEL[a.kind]}{t && ` · ${t.label}`}{a.important && <Star className="w-3 h-3 fill-amber-400 text-amber-500" aria-label="중요" />}{un && <span className="w-1.5 h-1.5 rounded-full bg-red-500" aria-label="읽지 않음" />}</p>
                        <p className={`text-sm truncate ${un ? 'font-black text-slate-900' : 'font-medium text-slate-700'}`}>{a.title}</p>
                        <p className="text-[11px] text-slate-500 truncate">{a.message} · {formatDateTimeKo(a.atMs)}</p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </>)}
            {tab === 'push' && <PushSettings accountId={identity.accountId} uid={identity.uid} isAdmin={identity.isAdmin} prefs={prefs} onPrefs={p => { setPrefs(p); void refresh(true); }} />}
            {tab === 'history' && <PushHistory uid={identity.uid} />}
          </div>
        </>
      )}
    </div>
  );
}

const PREF_KEYS: { key: ReminderDefaultKey; label: string }[] = [
  { key: 'legal_inspection', label: '법정 안전검사' }, { key: 'legal_training', label: '법정 안전보건교육' }, { key: 'training', label: '일반 교육' },
  { key: 'inspection', label: '정기·자체 점검' }, { key: 'improvement_due', label: '개선조치 이행기한' }, { key: 'risk_assessment', label: '위험성평가' },
  { key: 'other', label: '기타·업무지시' },
];

export function PushSettings({ accountId, uid, isAdmin, prefs, onPrefs }: { accountId: string; uid: string; isAdmin: boolean; prefs: UserPrefs | null; onPrefs: (p: UserPrefs) => void }) {
  const [env, setEnv] = useState<PushEnvironment | null>(null);
  const [device, setDevice] = useState<DeviceDoc | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [draft, setDraft] = useState<UserPrefs>(prefs || { pushEnabled: true, categories: {}, offsetsByCategory: {}, adminDigest: true });

  const reload = useCallback(async () => {
    setEnv(await detectPushEnvironment());
    setDevice(await currentDevice().catch(() => null));
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  useEffect(() => { if (prefs) setDraft(prefs); }, [prefs]);

  const act = async (key: string, fn: () => Promise<string>) => {
    setBusy(key); setMsg(null);
    try { setMsg({ ok: true, text: await fn() }); } catch (e: any) { setMsg({ ok: false, text: e?.message || String(e) }); } finally { setBusy(null); void reload(); }
  };

  const offsets = (k: ReminderDefaultKey) => draft.offsetsByCategory?.[k] || DEFAULT_REMINDER_OFFSETS[k];
  const toggleOffset = (k: ReminderDefaultKey, m: number) => {
    const cur = offsets(k);
    setDraft(d => ({ ...d, offsetsByCategory: { ...(d.offsetsByCategory || {}), [k]: cur.includes(m) ? cur.filter(x => x !== m) : [...cur, m].sort((a, b) => b - a) } }));
  };
  const dayPresets = REMINDER_PRESETS.filter(p => p.minutes === 0 || p.minutes % 1440 === 0);

  return (
    <div className="overflow-y-auto flex-1 p-3 space-y-3 text-xs">
      <div className="rounded-xl border border-slate-200 p-3 space-y-2">
        <p className="font-black text-slate-800 flex items-center gap-1"><Smartphone className="w-4 h-4" />이 기기의 푸시 알림</p>
        {!env ? <Loader2 className="w-4 h-4 animate-spin" /> : (<>
          <p className="text-slate-600">{env.platform} · {env.browser}{env.standalone ? ' · 설치된 앱' : ' · 브라우저'} · 권한: {env.permission === 'granted' ? '허용' : env.permission === 'denied' ? '차단' : env.permission === 'default' ? '미요청' : '미지원'}</p>
          {device?.enabled ? <p className="text-emerald-700 font-bold">이 기기에서 알림을 받고 있습니다. (등록 {formatDateTimeKo(device.createdAt)})</p>
            : device && !device.enabled ? <p className="text-amber-700 font-bold">이 기기의 알림이 중지되었습니다{(device as any).invalidReason ? ` (사유: ${(device as any).invalidReason === 'account_mismatch' ? '다른 계정으로 등록된 기기' : (device as any).invalidReason === 'account_not_linked' ? '사용자관리 계정과 Google 인증이 연결되지 않음' : '알림 토큰 만료'})` : ''}. 다시 활성화해 주세요.</p> : null}
          {!env.supported && <p className="text-red-700 font-bold bg-red-50 border border-red-200 rounded-lg p-2">{env.reason}<br /><span className="font-normal text-slate-700">대체 수단: 앱 상단 종 모양 알림센터와 캘린더 현황 카드에서 알림을 확인할 수 있습니다.</span></p>}
          {env.supported && env.permission === 'denied' && <p className="text-red-700 bg-red-50 border border-red-200 rounded-lg p-2">브라우저에서 알림이 차단되어 있습니다. 주소창 왼쪽 자물쇠(사이트 설정) → 알림 → 「허용」으로 변경한 뒤 다시 시도해 주세요.</p>}
          <div className="flex flex-wrap gap-2">
            {env.supported && !device?.enabled && <button type="button" disabled={!!busy} onClick={() => void act('enable', async () => { await enablePush(accountId); return '푸시 알림이 활성화되었습니다. 「테스트 알림」으로 수신을 확인해 보세요.'; })} className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white font-bold inline-flex items-center gap-1 disabled:opacity-50">{busy === 'enable' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <BellRing className="w-3.5 h-3.5" />}푸시 알림 활성화</button>}
            {device?.enabled && <button type="button" disabled={!!busy} onClick={() => void act('test', async () => { const r = await sendTestPush(); return r.message; })} className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 font-bold disabled:opacity-50">{busy === 'test' ? '발송 중…' : '테스트 알림 보내기'}</button>}
            {device && <button type="button" disabled={!!busy} onClick={() => void act('disable', async () => { await disablePush(); return '이 기기의 푸시 알림을 해제했습니다.'; })} className="px-3 py-1.5 rounded-lg text-red-700 font-bold inline-flex items-center gap-1 disabled:opacity-50"><BellOff className="w-3.5 h-3.5" />이 기기 알림 해제</button>}
          </div>
          {msg && <p role="status" className={`rounded-lg p-2 ${msg.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700'}`}>{msg.text}</p>}
          <p className="text-[11px] text-slate-500">잠금화면에는 일정 유형·사업장·남은 기간만 표시되고 세부 내용은 표시되지 않습니다. 앱을 닫아도 서버 예약 발송으로 알림이 전달됩니다(인터넷 연결 필요). 로그아웃하면 이 기기의 알림 연결이 해제됩니다.</p>
        </>)}
      </div>

      <div className="rounded-xl border border-slate-200 p-3 space-y-2">
        <p className="font-black text-slate-800 flex items-center gap-1"><Settings className="w-4 h-4" />알림 받을 항목</p>
        <label className="flex items-center gap-1.5 font-bold"><input type="checkbox" checked={draft.pushEnabled !== false} onChange={e => setDraft(d => ({ ...d, pushEnabled: e.target.checked }))} />푸시 알림 받기 (모든 기기)</label>
        <div className="flex flex-wrap gap-2">{CALENDAR_CATEGORIES.map(c => (
          <label key={c} className="flex items-center gap-1"><input type="checkbox" checked={draft.categories?.[c] !== false} onChange={e => setDraft(d => ({ ...d, categories: { ...(d.categories || {}), [c]: e.target.checked } }))} />{CATEGORY_THEME[c].label}</label>
        ))}</div>
        {isAdmin && <label className="flex items-center gap-1.5"><input type="checkbox" checked={draft.adminDigest !== false} onChange={e => setDraft(d => ({ ...d, adminDigest: e.target.checked }))} />관리자 일일 요약 알림 (기한초과·30일 이내 법정 업무)</label>}
        <p className="font-black text-slate-800 pt-1">자동 연동 일정 유형별 알림 시점</p>
        {PREF_KEYS.map(({ key, label }) => (
          <div key={key} className="flex flex-wrap items-center gap-1">
            <span className="w-28 font-bold text-slate-600">{label}</span>
            {dayPresets.map(p => (
              <button key={p.minutes} type="button" onClick={() => toggleOffset(key, p.minutes)} className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold border ${offsets(key).includes(p.minutes) ? 'bg-indigo-600 text-white border-indigo-600' : 'border-slate-300 text-slate-600'}`}>{reminderLabel(p.minutes)}</button>
            ))}
          </div>
        ))}
        <p className="text-[11px] text-slate-500">직접 등록한 일정은 일정마다 지정한 알림 시점을 따릅니다. 기본값: 법정검사 90·30·7·1일 전·당일 / 법정교육 30·7·1일 전·당일 / 정기점검 7·1일 전·당일 / 개선조치 7·3·1일 전·당일 / 일반 1일 전·당일.</p>
        <div className="flex gap-2">
          <button type="button" disabled={!!busy} onClick={() => void act('prefs', async () => { await savePrefs(uid, accountId, draft); onPrefs(draft); return '알림 설정을 저장했습니다.'; })} className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white font-bold disabled:opacity-50">{busy === 'prefs' ? '저장 중…' : '설정 저장'}</button>
          <button type="button" onClick={() => setDraft(d => ({ ...d, offsetsByCategory: {} }))} className="px-3 py-1.5 rounded-lg border border-slate-300 font-bold">기본값으로</button>
        </div>
      </div>
    </div>
  );
}

function PushHistory({ uid }: { uid: string }) {
  const [logs, setLogs] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    getDocs(query(collection(db, C.logs), where('uid', '==', uid), orderBy('createdAt', 'desc'), limit(30)))
      .then(s => setLogs(s.docs.map(d => ({ id: d.id, ...d.data() }))))
      .catch(e => { setLogs([]); setErr(e?.code === 'failed-precondition' ? 'Firestore 색인 생성이 필요합니다 (관리자 확인).' : e?.message || String(e)); });
  }, [uid]);
  return (
    <div className="overflow-y-auto flex-1 divide-y divide-slate-100 text-xs">
      {!logs && <p className="p-4"><Loader2 className="w-4 h-4 animate-spin" /></p>}
      {err && <p className="p-3 text-red-700">{err}</p>}
      {logs && !logs.length && !err && <p className="p-6 text-center text-slate-400">발송된 푸시 알림이 없습니다.</p>}
      {logs?.map(l => (
        <div key={l.id} className="px-3 py-2">
          <p className="font-bold text-slate-800 truncate">{l.title}</p>
          <p className="text-slate-500">{formatDateTimeKo(l.createdAt)} · {({ sent: '발송됨', partial: '일부 기기 발송', failed: '발송 실패', retry: '재시도 대기', sending: '발송 중' } as any)[l.status] || l.status}
            {l.displayedAt ? ` · 기기 표시 ${formatDateTimeKo(l.displayedAt)}` : ''}{l.openedAt ? ` · 열람 ${formatDateTimeKo(l.openedAt)}` : ''}</p>
        </div>
      ))}
    </div>
  );
}
