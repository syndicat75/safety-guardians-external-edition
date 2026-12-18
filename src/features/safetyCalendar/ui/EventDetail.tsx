/**
 * 일정 상세 패널
 * - 자동 연동 일정: 읽기 전용 + 「원본 업무 바로가기」
 * - 직접 등록 일정: 확인/완료(사업장·회차별), 수정, 취소(이력 보존), 개인 일정 삭제
 * - 관리자 전사 공통 일정: 사업장별 확인·완료 현황 및 미이행 사업장
 */
import React, { useEffect, useState } from 'react';
import { CheckCircle2, ExternalLink, History, Loader2, Lock, Paperclip, Pencil, RotateCcw, Trash2, X, XCircle } from 'lucide-react';
import { CalendarEventDoc, CalendarItem, CalendarProgressDoc, CalendarTargetDoc, LINKED_SOURCE_LABELS, PRIORITY_LABELS } from '../core/types';
import { describeRecurrence } from '../core/recurrence';
import { reminderLabel } from '../core/reminders';
import { formatDateKo, formatDateTimeKo } from '../core/kst';
import { progressId } from '../core/items';
import {
  CalendarIdentity, cancelEvent, deletePersonalEvent, loadProgressForEvent, loadTargetsForEvent, restoreEvent, saveRecurringEdit, setProgress,
} from '../calendarService';
import { CategoryBadge, StatusBadge } from './CalendarViews';
import { FONT_STYLE } from './theme';

interface Props {
  item: CalendarItem;
  event: CalendarEventDoc | null;
  identity: CalendarIdentity;
  onClose: () => void;
  onEdit: (ev: CalendarEventDoc, occurrenceDate: string) => void;
  onOpenSource: (item: CalendarItem) => void;
  onChanged: (message: string) => void;
}

export function canEditEvent(ev: CalendarEventDoc | null, identity: CalendarIdentity): boolean {
  if (!ev) return false;
  if (ev.scope === 'personal') return ev.createdByUid === identity.uid;
  if (ev.scope === 'company') return identity.isAdmin;
  return identity.isAdmin || (identity.canWriteSite && ev.siteId === identity.siteId);
}

function canComplete(item: CalendarItem, identity: CalendarIdentity): boolean {
  if (item.scope === 'personal') return true;
  if (item.audienceType === 'account') return item.accountId === identity.accountId;
  return identity.isAdmin || (identity.canWriteSite && item.siteId === identity.siteId);
}

export default function EventDetail({ item, event, identity, onClose, onEdit, onOpenSource, onChanged }: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgressState] = useState<CalendarProgressDoc | null>(item.progress || null);
  const [targets, setTargets] = useState<CalendarTargetDoc[] | null>(null);
  const [allProgress, setAllProgress] = useState<CalendarProgressDoc[]>([]);
  const [note, setNote] = useState(item.progress?.note || '');
  const isCompanyMaster = item.origin === 'manual' && item.scope === 'company' && !item.targetId && identity.isAdmin;
  const editable = item.origin === 'manual' && !item.targetId && canEditEvent(event, identity);

  useEffect(() => {
    setProgressState(item.progress || null);
    setNote(item.progress?.note || '');
    if (!isCompanyMaster || !item.eventId) return;
    let alive = true;
    Promise.all([loadTargetsForEvent(item.eventId), loadProgressForEvent(item.eventId)])
      .then(([t, p]) => { if (alive) { setTargets(t.filter(x => !x.removed)); setAllProgress(p.filter(x => x.occurrenceDate === item.occurrenceDate)); } })
      .catch(e => alive && setError(`대상별 현황 조회 실패: ${e?.message || e}`));
    return () => { alive = false; };
  }, [item.key, isCompanyMaster]);

  const run = async (key: string, fn: () => Promise<string>) => {
    setBusy(key); setError(null);
    try { onChanged(await fn()); } catch (e: any) {
      setError(e?.code === 'permission-denied' ? '처리 권한이 없습니다. 소속 사업장과 직무 권한을 확인해 주세요.' : `처리하지 못했습니다: ${e?.message || e}`);
    } finally { setBusy(null); }
  };

  const updateProgress = (change: { confirmed?: boolean; completed?: boolean; note?: string }, message: string) => run('progress', async () => {
    const next = await setProgress(item, identity, change);
    setProgressState(next);
    return message;
  });

  const cancel = (scope: 'this' | 'all') => {
    if (!event) return;
    const reason = window.prompt(scope === 'this' ? `${item.occurrenceDate} 회차를 취소합니다. 취소 사유를 입력해 주세요.` : '일정을 취소합니다. 취소 사유를 입력해 주세요. (이력은 보존되며 복원할 수 있습니다)');
    if (reason === null) return;
    void run('cancel', async () => {
      if (scope === 'this') await saveRecurringEdit('this', event, item.occurrenceDate, event, identity, { cancelOccurrence: true });
      else await cancelEvent(event, identity, reason || '사유 미입력');
      return '일정이 취소되었습니다. 대상 사용자에게 변경 내용이 안내됩니다.';
    });
  };

  const row = (label: string, value?: React.ReactNode) => value ? (
    <div className="flex gap-3 py-1.5 border-b border-slate-100 text-sm"><span className="w-24 shrink-0 text-xs font-bold text-slate-500 pt-0.5">{label}</span><span className="flex-1 text-slate-800 whitespace-pre-wrap break-words">{value}</span></div>
  ) : null;

  const targetRows = (targets || []).map(t => {
    const key = t.audienceType === 'site' ? `s_${t.siteId}` : `a_${t.accountId}`;
    const p = allProgress.find(x => x.id === progressId(t.eventId, key, item.occurrenceDate));
    return { t, p };
  });
  const completedCount = targetRows.filter(r => r.p?.completed).length;
  const confirmedCount = targetRows.filter(r => r.p?.confirmed).length;

  return (
    <aside className="fixed inset-0 md:inset-y-0 md:left-auto md:right-0 md:w-[440px] z-[55] bg-white shadow-2xl border-l border-slate-200 flex flex-col" role="dialog" aria-label="일정 상세" style={FONT_STYLE}>
      <div className="flex items-start justify-between gap-2 px-4 py-3 border-b border-slate-200">
        <div className="min-w-0">
          <div className="flex flex-wrap gap-1 mb-1"><CategoryBadge item={item} /><StatusBadge status={item.status} />
            {item.origin === 'linked' && <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-slate-600 bg-slate-100 border border-slate-200 rounded px-1.5"><Lock className="w-3 h-3" />자동 연동</span>}
          </div>
          <h2 className={`text-base font-black text-slate-800 break-words ${item.status === 'cancelled' ? 'line-through' : ''}`}>{item.title}</h2>
        </div>
        <button type="button" onClick={onClose} aria-label="닫기" className="p-1.5 rounded-lg hover:bg-slate-100 shrink-0"><X className="w-5 h-5" /></button>
      </div>
      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
        <div>
          {row('일시', `${formatDateKo(item.startDate)}${!item.allDay && item.startTime ? ' ' + item.startTime : ''}${item.endDate !== item.startDate || (!item.allDay && item.endTime) ? ` ~ ${item.endDate !== item.startDate ? formatDateKo(item.endDate) : ''}${!item.allDay && item.endTime ? ' ' + item.endTime : ''}` : ''}${item.allDay ? ' (종일)' : ''}`)}
          {row('사업장', item.siteName)}
          {row('중요도', `${PRIORITY_LABELS[item.priority]}${item.mandatory ? ' · 필수' : ''}${item.isLegal ? ' · 법정 업무' : ''}`)}
          {row('세부 업무', item.subType)}
          {row('담당', [item.department, item.assigneeName].filter(Boolean).join(' · '))}
          {row('장소', item.location)}
          {row('세부 내용', item.description)}
          {row('관련 법령', item.legalReference)}
          {item.origin === 'linked' && row('원본 업무', `${LINKED_SOURCE_LABELS[item.sourceType!]}${item.sourceStatusLabel ? ` · 원본 상태: ${item.sourceStatusLabel}` : ''}`)}
          {event?.recurrence && row('반복', describeRecurrence(event.recurrence, event.startDate))}
          {row('알림', item.reminderOffsets.length ? item.reminderOffsets.map(reminderLabel).join(', ') : '사용자 설정의 유형별 기본값')}
          {event && row('등록', `${event.createdByName || '-'} · ${formatDateTimeKo(event.createdAt)}`)}
          {event && event.updatedAt !== event.createdAt && row('수정', `${event.updatedByName || '-'} · ${formatDateTimeKo(event.updatedAt)}`)}
        </div>

        {!!item.attachments?.length && (
          <div className="space-y-1">
            <p className="text-xs font-black text-slate-600">첨부파일</p>
            {item.attachments.map(a => <a key={a.url} href={a.url} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-sm text-indigo-700 underline"><Paperclip className="w-3.5 h-3.5" />{a.name}</a>)}
          </div>
        )}

        {item.origin === 'linked' && (
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-2">
            <p className="text-xs text-slate-600">기존 업무에서 자동으로 연동된 일정입니다. 캘린더에서는 수정할 수 없으며, 원본 업무에서 처리하면 캘린더에 자동 반영됩니다.</p>
            <button type="button" onClick={() => onOpenSource(item)} className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-indigo-600 text-white text-sm font-bold hover:bg-indigo-700">
              <ExternalLink className="w-4 h-4" />원본 업무 바로가기
            </button>
          </div>
        )}

        {/* 확인·완료 */}
        {item.origin === 'manual' && !isCompanyMaster && item.status !== 'cancelled' && (
          <div className="rounded-xl border border-slate-200 p-3 space-y-2">
            <p className="text-xs font-black text-slate-700">이행 현황 ({item.occurrenceDate} 회차{item.scope !== 'personal' ? ` · ${item.siteName || '지정 사용자'}` : ''})</p>
            <p className="text-xs text-slate-600">
              확인: {progress?.confirmed ? `${progress.confirmedByName || ''} · ${formatDateTimeKo(progress.confirmedAt)}` : '미확인'}<br />
              완료: {progress?.completed ? `${progress.completedByName || ''} · ${formatDateTimeKo(progress.completedAt)}` : '미완료'}
            </p>
            <textarea className="w-full border border-slate-300 rounded-lg px-2 py-1 text-sm" rows={2} placeholder="이행 메모 (선택)" value={note} onChange={e => setNote(e.target.value)} />
            <div className="flex flex-wrap gap-2">
              {!progress?.confirmed && <button type="button" disabled={!!busy} onClick={() => updateProgress({ confirmed: true, note }, '일정을 확인했습니다.')} className="px-3 py-1.5 rounded-lg bg-sky-600 text-white text-xs font-bold disabled:opacity-50">확인</button>}
              {canComplete(item, identity) && !progress?.completed && <button type="button" disabled={!!busy} onClick={() => updateProgress({ completed: true, note }, '완료 처리되었습니다. 이 회차의 알림이 중지됩니다.')} className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold disabled:opacity-50 inline-flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" />완료 처리</button>}
              {canComplete(item, identity) && progress?.completed && <button type="button" disabled={!!busy} onClick={() => updateProgress({ completed: false, note }, '완료를 취소했습니다.')} className="px-3 py-1.5 rounded-lg bg-slate-200 text-xs font-bold disabled:opacity-50">완료 취소</button>}
              {busy === 'progress' && <Loader2 className="w-4 h-4 animate-spin text-slate-400" />}
            </div>
            {!canComplete(item, identity) && <p className="text-[11px] text-slate-500">완료 처리는 사업장 안전보건 담당 직무(총괄책임자·관리담당자·관리감독자·위험성평가담당자)만 할 수 있습니다.</p>}
          </div>
        )}

        {isCompanyMaster && (
          <div className="rounded-xl border border-purple-200 p-3 space-y-2">
            <p className="text-xs font-black text-purple-800">대상별 이행 현황 ({item.occurrenceDate} 회차)</p>
            {!targets ? <Loader2 className="w-4 h-4 animate-spin text-slate-400" /> : (<>
              <p className="text-xs text-slate-600">대상 {targetRows.length} · 확인 {confirmedCount} ({targetRows.length ? Math.round(confirmedCount / targetRows.length * 100) : 0}%) · 완료 {completedCount} ({targetRows.length ? Math.round(completedCount / targetRows.length * 100) : 0}%)</p>
              <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 border border-slate-100 rounded-lg">
                {targetRows.sort((a, b) => Number(!!a.p?.completed) - Number(!!b.p?.completed)).map(({ t, p }) => (
                  <div key={t.id} className={`flex items-center justify-between px-2 py-1 text-xs ${!p?.completed ? 'bg-red-50/40' : ''}`}>
                    <span className="font-bold text-slate-700">{t.audienceType === 'site' ? t.siteName : `사용자 ${t.accountId}`}</span>
                    <span className={p?.completed ? 'text-emerald-700 font-bold' : p?.confirmed ? 'text-sky-700' : 'text-red-600 font-bold'}>
                      {p?.completed ? `완료 ${formatDateTimeKo(p.completedAt)}` : p?.confirmed ? '확인 · 미완료' : '미확인'}
                    </span>
                  </div>
                ))}
              </div>
            </>)}
          </div>
        )}

        {event && !!event.history?.length && (
          <details className="rounded-xl border border-slate-200 p-3">
            <summary className="text-xs font-black text-slate-700 cursor-pointer inline-flex items-center gap-1"><History className="w-3.5 h-3.5" />변경 이력 ({event.history.length})</summary>
            <ul className="mt-2 space-y-1">
              {[...event.history].reverse().map((h, i) => <li key={i} className="text-[11px] text-slate-600">{formatDateTimeKo(h.at)} · {h.byName} · {h.summary}</li>)}
            </ul>
          </details>
        )}
        {error && <p role="alert" className="text-sm font-bold text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}
      </div>

      {editable && event && (
        <div className="flex flex-wrap gap-2 px-4 py-3 border-t border-slate-200">
          {event.status !== 'cancelled' && <button type="button" onClick={() => onEdit(event, item.occurrenceDate)} className="px-3 py-2 rounded-lg bg-indigo-600 text-white text-xs font-bold inline-flex items-center gap-1"><Pencil className="w-3.5 h-3.5" />수정</button>}
          {event.status !== 'cancelled' && event.recurrence && <button type="button" disabled={!!busy} onClick={() => cancel('this')} className="px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs font-bold">이 회차만 취소</button>}
          {event.status !== 'cancelled' && <button type="button" disabled={!!busy} onClick={() => cancel('all')} className="px-3 py-2 rounded-lg bg-white border border-red-300 text-red-700 text-xs font-bold inline-flex items-center gap-1"><XCircle className="w-3.5 h-3.5" />{event.recurrence ? '전체 취소' : '일정 취소'}</button>}
          {event.status === 'cancelled' && <button type="button" disabled={!!busy} onClick={() => void run('restore', async () => { await restoreEvent(event, identity); return '일정을 복원했습니다.'; })} className="px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs font-bold inline-flex items-center gap-1"><RotateCcw className="w-3.5 h-3.5" />복원</button>}
          {event.scope === 'personal' && <button type="button" disabled={!!busy} onClick={() => { if (window.confirm('개인 일정을 삭제합니다. 삭제 후 복구할 수 없습니다.')) void run('delete', async () => { await deletePersonalEvent(event); return '개인 일정을 삭제했습니다.'; }); }} className="ml-auto px-3 py-2 rounded-lg text-xs font-bold text-red-700 inline-flex items-center gap-1"><Trash2 className="w-3.5 h-3.5" />삭제</button>}
          {busy && busy !== 'progress' && <Loader2 className="w-4 h-4 animate-spin text-slate-400 self-center" />}
        </div>
      )}
    </aside>
  );
}
