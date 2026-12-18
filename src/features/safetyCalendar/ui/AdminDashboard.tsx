/**
 * 관리자 일정 현황 대시보드 (15항)
 * 사업장별 예정·완료·기한초과, 법정검사 만료, 교육, 개선조치, 전사 일정 확인·완료율, 알림 발송 현황, 월별 현황
 */
import React, { useEffect, useMemo, useState } from 'react';
import { collection, doc, getDoc, getDocs, limit, orderBy, query } from 'firebase/firestore';
import { AlertTriangle, Loader2, PlayCircle, RefreshCw } from 'lucide-react';
import { auth, db } from '../../../utils/firebase';
import { CALENDAR_COLLECTIONS as C, CalendarItem } from '../core/types';
import { formatDateTimeKo } from '../core/kst';
import { activeWorkplaces } from '../calendarService';
import { CalendarData } from './useCalendarData';

interface Props {
  data: CalendarData;
  onDrillDown: (siteId: string, status?: string) => void;
}

interface SiteRow { siteId: string; name: string; region: string; industry: string; total: number; scheduled: number; completed: number; overdue: number; legalSoon: number; training: number; improvement: number }

export default function AdminDashboard({ data, onDrillDown }: Props) {
  const [logs, setLogs] = useState<any[] | null>(null);
  const [state, setState] = useState<any>(null);
  const [logError, setLogError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [runResult, setRunResult] = useState<string | null>(null);
  const now = Date.now();

  const loadLogs = async () => {
    setLogError(null);
    try {
      const [snap, st] = await Promise.all([
        getDocs(query(collection(db, C.logs), orderBy('createdAt', 'desc'), limit(100))),
        getDoc(doc(db, C.dispatchState, 'cron')),
      ]);
      setLogs(snap.docs.map(d => ({ id: d.id, ...d.data() })));
      setState(st.exists() ? st.data() : null);
    } catch (e: any) {
      setLogs([]);
      setLogError(e?.code === 'permission-denied' ? '발송 이력 조회 권한이 없습니다 (Google 인증된 관리자만 조회 가능).' : `발송 이력 조회 실패: ${e?.message || e}`);
    }
  };
  useEffect(() => { void loadLogs(); }, []);

  const runNow = async () => {
    if (!window.confirm('지금 알림 발송 작업을 실행합니다. 이미 발송된 알림은 중복 발송되지 않습니다. 계속할까요?')) return;
    setRunning(true); setRunResult(null);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error('Google 인증이 필요합니다.');
      const res = await fetch('/api/safety-calendar?action=cron', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || body?.error || `HTTP ${res.status}`);
      setRunResult(body.skipped ? `건너뜀: ${body.skipped}` : `완료 · 발송 ${body.sent} · 부분 ${body.partial} · 실패 ${body.failed} · 중복 차단 ${body.duplicates} · 재시도 ${body.retried}${body.errors?.length ? ` · 오류: ${body.errors.join(' / ')}` : ''}`);
      await loadLogs();
    } catch (e: any) {
      setRunResult(`실행 실패: ${e?.message || e}`);
    } finally { setRunning(false); }
  };

  const siteRows = useMemo(() => {
    const map = new Map<string, SiteRow>();
    for (const w of activeWorkplaces()) map.set(w.id, { siteId: w.id, name: w.name, region: String(w.region || ''), industry: String(w.industry || ''), total: 0, scheduled: 0, completed: 0, overdue: 0, legalSoon: 0, training: 0, improvement: 0 });
    const add = (siteId: string, i: CalendarItem) => {
      const r = map.get(siteId);
      if (!r || i.status === 'cancelled') return;
      r.total++;
      if (i.status === 'completed') r.completed++;
      else if (i.status === 'overdue') r.overdue++;
      else r.scheduled++;
      if (i.isLegal && i.status !== 'completed' && i.dueAtMs - now <= 90 * 86400000) r.legalSoon++;
      if (i.category === 'training' && i.status !== 'completed') r.training++;
      if (i.category === 'improvement_due' && i.status !== 'completed') r.improvement++;
    };
    for (const i of data.items) {
      if (i.scope === 'company' && !i.targetId) continue; // 전사 공통은 아래 대상별 집계
      if (i.siteId) add(i.siteId, i);
    }
    // 전사 공통 일정: 대상 사업장별 완료 여부 반영
    const done = new Set(data.progress.filter(p => p.completed).map(p => `${p.eventId}|${p.siteId}|${p.occurrenceDate}`));
    for (const i of data.items) {
      if (i.scope !== 'company' || i.targetId || !i.eventId) continue;
      const ev = data.events.get(i.eventId);
      for (const siteId of ev?.targetSiteIds || []) {
        const completed = done.has(`${i.eventId}|${siteId}|${i.occurrenceDate}`);
        add(siteId, { ...i, status: completed ? 'completed' : i.dueAtMs <= now && i.status !== 'cancelled' ? 'overdue' : i.status === 'completed' ? 'scheduled' : i.status });
      }
    }
    return [...map.values()].sort((a, b) => b.overdue - a.overdue || b.legalSoon - a.legalSoon || a.name.localeCompare(b.name));
  }, [data, now]);

  const companyRates = useMemo(() => {
    const out: { key: string; title: string; date: string; targets: number; confirmed: number; completed: number; incomplete: string[] }[] = [];
    for (const i of data.items) {
      if (i.scope !== 'company' || i.targetId || !i.eventId || i.status === 'cancelled') continue;
      const ev = data.events.get(i.eventId);
      if (!ev) continue;
      const sites = ev.targetType === 'users' && !(ev.targetDutyRoles || []).length ? [] : (ev.targetSiteIds || []);
      const accounts = ev.targetType === 'users' ? (ev.targetAccountIds || []) : [];
      const prog = data.progress.filter(p => p.eventId === ev.id && p.occurrenceDate === i.occurrenceDate);
      const isDone = (p: typeof prog[number] | undefined) => !!p?.completed;
      const siteProg = sites.map(s => ({ s, p: prog.find(p => p.audienceType === 'site' && p.siteId === s) }));
      const accProg = accounts.map(a => ({ a, p: prog.find(p => p.audienceType === 'account' && p.accountId === a) }));
      const targets = sites.length + accounts.length;
      out.push({
        key: i.key, title: i.title, date: i.occurrenceDate, targets,
        confirmed: [...siteProg, ...accProg].filter(x => x.p?.confirmed).length,
        completed: [...siteProg, ...accProg].filter(x => isDone(x.p)).length,
        incomplete: siteProg.filter(x => !isDone(x.p)).map(x => x.s),
      });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
  }, [data]);

  const monthly = useMemo(() => {
    const m = new Map<string, { total: number; completed: number; overdue: number }>();
    for (const i of data.items) {
      if (i.status === 'cancelled') continue;
      const k = (i.origin === 'linked' ? i.endDate : i.startDate).slice(0, 7);
      const r = m.get(k) || { total: 0, completed: 0, overdue: 0 };
      r.total++; if (i.status === 'completed') r.completed++; if (i.status === 'overdue') r.overdue++;
      m.set(k, r);
    }
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [data]);

  const logStats = useMemo(() => {
    const l = logs || [];
    return {
      sent: l.filter(x => x.status === 'sent').length, partial: l.filter(x => x.status === 'partial').length,
      failed: l.filter(x => x.status === 'failed').length, retry: l.filter(x => x.status === 'retry').length,
      displayed: l.filter(x => x.displayedAt).length, opened: l.filter(x => x.openedAt).length,
    };
  }, [logs]);
  const nameOf = (id: string) => activeWorkplaces().find(w => w.id === id)?.name || id;
  const th = 'px-2 py-1.5 text-left text-[11px] font-black text-slate-600 bg-slate-50 whitespace-nowrap';
  const td = 'px-2 py-1.5 text-xs whitespace-nowrap';

  return (
    <div className="space-y-4">
      <p className="text-[11px] text-slate-500">조회 기간: {data.rangeStart} ~ {data.rangeEnd} (기간 밖의 미완료 기한초과 건 포함) · 조회 시각 {formatDateTimeKo(data.loadedAt)}</p>
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <h3 className="px-3 py-2 text-sm font-black text-slate-800 border-b border-slate-100">사업장별 일정 현황 <span className="text-[11px] font-normal text-slate-500">(사업장명을 누르면 해당 사업장의 미이행 일정으로 이동)</span></h3>
        <div className="overflow-x-auto max-h-[420px]">
          <table className="w-full">
            <thead className="sticky top-0"><tr><th className={th}>사업장</th><th className={th}>권역·업종</th><th className={th}>전체</th><th className={th}>예정·진행</th><th className={th}>완료</th><th className={th}>기한초과</th><th className={th}>법정 90일 내</th><th className={th}>교육 미이수</th><th className={th}>개선 미완료</th><th className={th}>완료율</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {siteRows.map(r => (
                <tr key={r.siteId} className={r.overdue ? 'bg-red-50/50' : ''}>
                  <td className={td}><button type="button" className="font-bold text-indigo-700 hover:underline" onClick={() => onDrillDown(r.siteId, r.overdue ? 'overdue' : undefined)}>{r.name}</button></td>
                  <td className={td + ' text-slate-500'}>{r.region} · {r.industry}</td>
                  <td className={td}>{r.total}</td><td className={td}>{r.scheduled}</td><td className={td + ' text-emerald-700'}>{r.completed}</td>
                  <td className={td + (r.overdue ? ' font-black text-red-700' : '')}>{r.overdue}</td>
                  <td className={td + (r.legalSoon ? ' text-orange-700 font-bold' : '')}>{r.legalSoon}</td><td className={td}>{r.training}</td><td className={td}>{r.improvement}</td>
                  <td className={td}>{r.total ? Math.round(r.completed / r.total * 100) : 0}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-xl border border-purple-200 bg-white overflow-hidden">
        <h3 className="px-3 py-2 text-sm font-black text-purple-900 border-b border-purple-100">전사 공통 일정 확인·완료율</h3>
        {!companyRates.length ? <p className="p-4 text-xs text-slate-400">조회 기간에 전사 공통 일정이 없습니다.</p> : (
          <div className="overflow-x-auto"><table className="w-full">
            <thead><tr><th className={th}>일자</th><th className={th}>일정명</th><th className={th}>대상</th><th className={th}>확인율</th><th className={th}>완료율</th><th className={th}>미완료 사업장</th></tr></thead>
            <tbody className="divide-y divide-slate-100">{companyRates.map(r => (
              <tr key={r.key}>
                <td className={td}>{r.date}</td><td className={td + ' font-bold'}>{r.title}</td><td className={td}>{r.targets}</td>
                <td className={td}>{r.targets ? Math.round(r.confirmed / r.targets * 100) : 0}%</td>
                <td className={td}>{r.targets ? Math.round(r.completed / r.targets * 100) : 0}%</td>
                <td className="px-2 py-1.5 text-xs">{r.incomplete.slice(0, 12).map(s => <button key={s} type="button" onClick={() => onDrillDown(s)} className="mr-1 mb-1 px-1.5 py-0.5 rounded bg-red-50 text-red-700 border border-red-200 font-bold">{nameOf(s)}</button>)}{r.incomplete.length > 12 && `외 ${r.incomplete.length - 12}곳`}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-3">
        <h3 className="text-sm font-black text-slate-800 mb-2">월별 일정 현황</h3>
        <div className="flex flex-wrap gap-2">{monthly.map(([m, r]) => (
          <div key={m} className="rounded-lg border border-slate-200 px-3 py-2 text-xs min-w-[120px]">
            <p className="font-black text-slate-700">{m.replace('-', '년 ')}월</p>
            <p>전체 {r.total} · 완료 {r.completed}</p>
            <p className={r.overdue ? 'text-red-700 font-bold' : 'text-slate-500'}>기한초과 {r.overdue}</p>
            <div className="h-1.5 bg-slate-100 rounded mt-1"><div className="h-1.5 bg-emerald-500 rounded" style={{ width: `${r.total ? r.completed / r.total * 100 : 0}%` }} /></div>
          </div>
        ))}</div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-black text-slate-800">푸시 알림 발송 현황</h3>
          <div className="flex gap-2">
            <button type="button" onClick={() => void loadLogs()} className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-bold inline-flex items-center gap-1"><RefreshCw className="w-3.5 h-3.5" />새로고침</button>
            <button type="button" disabled={running} onClick={() => void runNow()} className="px-2.5 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-bold inline-flex items-center gap-1 disabled:opacity-50">{running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PlayCircle className="w-3.5 h-3.5" />}지금 발송 실행</button>
          </div>
        </div>
        {runResult && <p className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5">{runResult}</p>}
        {state ? (
          <div className="text-xs text-slate-600 space-y-0.5">
            <p>최근 자동 실행: {formatDateTimeKo(state.lastRunAt)} ({state.lastTrigger || '-'}) · 설정 주기 {state.expectedIntervalMinutes ? `${state.expectedIntervalMinutes}분` : '-'}</p>
            <p>연동 일정 점검일: {state.linkedScanDate || '-'} · 최근 결과: 발송 {state.lastSummary?.sent ?? 0} / 부분 {state.lastSummary?.partial ?? 0} / 실패 {state.lastSummary?.failed ?? 0} / 무효 토큰 정리 {state.lastSummary?.invalidTokensDisabled ?? 0}</p>
            {!!state.missedRuns?.length && <p className="text-amber-700 font-bold inline-flex items-center gap-1"><AlertTriangle className="w-3.5 h-3.5" />누락 실행 감지 {state.missedRuns.length}회 (최근 {formatDateTimeKo(state.missedRuns[state.missedRuns.length - 1].detectedAt)} · 누락 구간 자동 복구)</p>}
            {!!state.lastSummary?.errors?.length && <p className="text-red-700">최근 오류: {state.lastSummary.errors.join(' / ')}</p>}
          </div>
        ) : <p className="text-xs text-slate-500">아직 서버 발송 기록이 없습니다. 환경변수(서비스 계정·VAPID·CRON_SECRET) 설정 후 자동 실행됩니다.</p>}
        {logError && <p className="text-xs text-red-700">{logError}</p>}
        {logs && !!logs.length && (<>
          <p className="text-xs text-slate-600">최근 100건: 발송 성공 {logStats.sent} · 일부 기기 성공 {logStats.partial} · 재시도 대기 {logStats.retry} · 실패 {logStats.failed} · <b>기기 표시 확인 {logStats.displayed}</b> · <b>사용자 클릭 {logStats.opened}</b></p>
          <div className="overflow-x-auto max-h-64"><table className="w-full">
            <thead className="sticky top-0"><tr><th className={th}>발송 시각</th><th className={th}>대상</th><th className={th}>사업장</th><th className={th}>내용</th><th className={th}>상태</th><th className={th}>기기 수신</th><th className={th}>열람</th></tr></thead>
            <tbody className="divide-y divide-slate-100">{logs.map(l => (
              <tr key={l.id}>
                <td className={td}>{formatDateTimeKo(l.createdAt)}</td><td className={td}>{l.accountId || l.uid?.slice(0, 6)}</td><td className={td}>{nameOf(l.siteId || '') || '-'}</td>
                <td className={td + ' max-w-[260px] truncate'}>{l.title}</td>
                <td className={td + (l.status === 'failed' ? ' text-red-700 font-bold' : l.status === 'sent' ? ' text-emerald-700' : '')}>{({ sent: '발송', partial: '일부 발송', failed: '실패', retry: '재시도 대기', sending: '발송 중' } as any)[l.status] || l.status}</td>
                <td className={td}>{l.displayedAt ? formatDateTimeKo(l.displayedAt) : '-'}</td><td className={td}>{l.openedAt ? formatDateTimeKo(l.openedAt) : '-'}</td>
              </tr>
            ))}</tbody>
          </table></div>
        </>)}
        <p className="text-[11px] text-slate-500">「발송」은 푸시 서버(FCM)가 접수한 상태이며, 「기기 수신」은 사용자 기기에 알림이 표시된 것이 확인된 경우, 「열람」은 사용자가 알림을 누른 경우입니다.</p>
      </section>
    </div>
  );
}
