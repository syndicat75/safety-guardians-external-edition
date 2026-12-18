// Server only.
/**
 * @file dispatcher.ts
 * @description 안전보건캘린더 서버 예약 알림 발송기.
 *
 *  실행 흐름 (Vercel Cron 또는 관리자 수동 실행)
 *   1. 동시 실행 잠금 (safety_calendar_dispatch_state/lock, 전제조건 기반 원자적 획득, 5분 만료)
 *   2. 직전 실행 시각부터 현재까지 도래한 알림 계산 (누락 실행은 최대 36시간까지 자동 복구)
 *   3. 수신자 권한 재검증 (recipients.ts)
 *   4. 중복 방지: 로그 문서 ID = sha1(일정키|알림시점|사용자) 를 '존재하지 않을 때만 생성' 조건으로 기록 후 발송
 *   5. 기기별 FCM 발송, 무효 토큰 기기 자동 비활성화, 일시 오류는 최대 3회 재시도
 *   6. 실행 결과·누락 감지 기록 (safety_calendar_dispatch_state/cron)
 *
 *  자동 연동(기존 업무) 일정은 하루 1회(08:00 KST 이후 첫 실행) 기한 기준 일 단위 알림만 계산합니다.
 *  직접 등록 일정은 매 실행마다 분 단위 알림까지 계산합니다.
 */
import { randomBytes } from 'node:crypto';
import { batchGet, commit, getDocument, runQuery, sendFcm, sha1, FsDoc, WriteOp } from './gcp.js';
import { loadRecipients, loadWorkplaceDirectory, Recipient, WorkplaceDirectory } from './recipients.js';
import { CalendarItem, CalendarEventDoc, CalendarProgressDoc, CATEGORY_LABELS } from '../../src/features/safetyCalendar/core/types.js';
import { expandEventToItems, progressId } from '../../src/features/safetyCalendar/core/items.js';
import {
  buildPushText, DEFAULT_REMINDER_OFFSETS, defaultKeyFor, dueReminders, ReminderInstant, sanitizeOffsets, DAY_REMINDER_TIME,
} from '../../src/features/safetyCalendar/core/reminders.js';
import { addDays, kstDateKey, kstToUtcMs } from '../../src/features/safetyCalendar/core/kst.js';
import {
  mapImprovementAction, mapInspectionSchedule, mapLegalInspectionAsset, mapLegalTrainingRecord, mapMonthlyChecklistRecord,
  mapNoticeTask, mapRiskAssessmentStatus, mapSelfInspectionAction, mapSelfInspectionAssignment,
} from '../../src/features/safetyCalendar/core/linkedMapping.js';

const STATE = 'safety_calendar_dispatch_state';
const LOGS = 'safety_calendar_notification_logs';
const LOCK_TTL_MS = 5 * 60 * 1000;
const MAX_LATENESS_MS = 36 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 3;
const TIME_BUDGET_MS = 45_000;
const EXPECTED_INTERVAL_MIN = Math.max(1, Number(process.env.SAFETY_CALENDAR_CRON_INTERVAL_MIN || 1440));

export interface DispatchSummary {
  ok: boolean;
  skipped?: string;
  trigger: string;
  startedAt: string;
  finishedAt?: string;
  windowStart?: string;
  linkedScanned: boolean;
  recipients: number;
  candidates: number;
  sent: number;
  partial: number;
  failed: number;
  retried: number;
  duplicates: number;
  invalidTokensDisabled: number;
  rejectedDevices: number;
  missedRunDetected: boolean;
  budgetExhausted: boolean;
  errors: string[];
}

interface Job {
  itemKey: string;
  item: CalendarItem;
  reminder: ReminderInstant;
  recipient: Recipient;
  kind: 'reminder' | 'digest';
  digestText?: { title: string; body: string };
}

function iso(ms: number) { return new Date(ms).toISOString(); }

async function acquireLock(owner: string, nowMs: number): Promise<boolean> {
  const path = `${STATE}/lock`;
  const data = { owner, acquiredAt: iso(nowMs), expiresAt: iso(nowMs + LOCK_TTL_MS) };
  const created = await commit([{ path, data, precondition: { exists: false } }]);
  if (created.ok) return true;
  const existing = await getDocument(path);
  if (!existing) return (await commit([{ path, data, precondition: { exists: false } }])).ok;
  if (Date.parse(existing.data.expiresAt) > nowMs) return false;
  return (await commit([{ path, data, precondition: { updateTime: existing.updateTime } }])).ok;
}

async function releaseLock(owner: string) {
  const existing = await getDocument(`${STATE}/lock`);
  if (existing?.data.owner === owner) await commit([{ path: `${STATE}/lock`, delete: true, precondition: { updateTime: existing.updateTime } }]);
}

// ---------------------------------------------------------------- 직접 등록 일정
interface ManualAudience { item: CalendarItem; uids: string[] }

/** 전사 공통 일정의 사업장 대상 ('특정 직무 담당자' 대상은 선택한 사업장의 해당 직무에게만 적용) */
function companyTargetSites(ev: any): string[] {
  if (ev.targetType !== 'users') return ev.targetSiteIds || [];
  return (ev.targetDutyRoles || []).length ? (ev.targetSiteIds || []) : [];
}

async function loadManualAudiences(dir: WorkplaceDirectory, recipients: Map<string, Recipient>, nowMs: number): Promise<ManualAudience[]> {
  const today = kstDateKey(nowMs);
  const rangeStart = addDays(today, -92);
  const rangeEnd = addDays(today, 92);
  const evDocs = await runQuery('safety_calendar_events', [['lastOccurrenceDate', 'GREATER_THAN_OR_EQUAL', rangeStart]], null, { orderField: 'lastOccurrenceDate' });
  const events = evDocs.map(d => ({ ...d.data, id: d.id }) as CalendarEventDoc).filter(e => e.status !== 'cancelled' && (!e.firstOccurrenceDate || e.firstOccurrenceDate <= rangeEnd));
  if (!events.length) return [];
  const progDocs = await runQuery('safety_calendar_event_progress', [['occurrenceDate', 'GREATER_THAN_OR_EQUAL', addDays(rangeStart, -31)]],
    ['eventId', 'audienceType', 'siteId', 'accountId', 'ownerUid', 'occurrenceDate', 'completed'], { orderField: 'occurrenceDate' });
  const done = new Set(progDocs.filter(p => p.data.completed === true).map(p => p.id));
  const all = [...recipients.values()];
  const bySite = (siteId: string, dutyRoles: string[]) => all.filter(r => !r.isAdmin && r.sites.has(siteId) && (!dutyRoles.length || dutyRoles.includes(r.dutyRole))).map(r => r.uid);
  const byAccount = (ids: string[]) => all.filter(r => ids.includes(r.accountId)).map(r => r.uid);
  const admins = () => all.filter(r => r.isAdmin).map(r => r.uid);
  const out: ManualAudience[] = [];

  for (const ev of events) {
    const occ = expandEventToItems(ev, addDays(today, -92), rangeEnd, nowMs, {});
    const notify = ev.notify || { siteUsers: true, admins: false, accountIds: [], dutyRoles: [] };
    // 직무 제한: 알림 대상 설정의 직무 + 전사 공통 '특정 직무 담당자' 대상의 직무
    const duty = [...new Set([...(notify.dutyRoles || []), ...(ev.scope === 'company' && ev.targetType === 'users' ? (ev.targetDutyRoles || []) : [])])];
    for (const item of occ) {
      if (item.status === 'cancelled') continue;
      if (ev.scope === 'personal') {
        if (!done.has(progressId(ev.id, `p_${ev.createdByUid}`, item.occurrenceDate))) out.push({ item, uids: [ev.createdByUid] });
        continue;
      }
      if (ev.scope === 'site') {
        if (done.has(progressId(ev.id, `s_${ev.siteId}`, item.occurrenceDate))) continue;
        const uids = new Set<string>([...(notify.siteUsers !== false ? bySite(ev.siteId, duty) : []), ...byAccount(notify.accountIds || []), ...(notify.admins ? admins() : [])]);
        out.push({ item: { ...item, siteName: dir.nameOf(ev.siteId, ev.siteName) }, uids: [...uids] });
        continue;
      }
      // company: 대상별로 미완료 대상에게만 발송 (한 사업장의 완료가 다른 사업장에 영향 없음)
      const sites = companyTargetSites(ev);
      for (const siteId of sites) {
        if (done.has(progressId(ev.id, `s_${siteId}`, item.occurrenceDate))) continue;
        if (notify.siteUsers === false) continue;
        out.push({ item: { ...item, key: `ev:${ev.id}:${siteId}:${item.occurrenceDate}`, siteId, siteName: dir.nameOf(siteId) }, uids: bySite(siteId, duty) });
      }
      for (const accountId of ev.targetType === 'users' ? (ev.targetAccountIds || []) : []) {
        if (done.has(progressId(ev.id, `a_${accountId}`, item.occurrenceDate))) continue;
        out.push({ item: { ...item, key: `ev:${ev.id}:a_${accountId}:${item.occurrenceDate}`, siteName: '' }, uids: byAccount([accountId]) });
      }
      const extra = new Set<string>([...byAccount(notify.accountIds || []), ...(notify.admins ? admins() : [])]);
      if (extra.size) out.push({ item: { ...item, siteName: '전사 공통' }, uids: [...extra] });
    }
  }
  return out;
}

// ---------------------------------------------------------------- 자동 연동 일정 (일 1회)
async function loadLinkedItems(dir: WorkplaceDirectory, nowMs: number): Promise<{ items: CalendarItem[]; errors: string[] }> {
  const today = kstDateKey(nowMs);
  const lo = addDays(today, -92);
  const hi = addDays(today, 92);
  const name = (id: string, f?: string) => dir.nameOf(id, f);
  const errors: string[] = [];
  const items: CalendarItem[] = [];
  const guard = async (label: string, fn: () => Promise<CalendarItem[]>) => {
    try { items.push(...await fn()); } catch (e: any) { errors.push(`${label}: ${String(e?.message || e).slice(0, 160)}`); }
  };
  const range = (f: string): any[] => [[f, 'GREATER_THAN_OR_EQUAL', lo], [f, 'LESS_THAN_OR_EQUAL', hi]];
  await Promise.all([
    guard('법정 안전검사', async () => (await runQuery('legal_inspection_assets', range('nextInspectionDate'),
      ['id', 'siteId', 'equipmentName', 'equipmentCategory', 'inspectionType', 'nextInspectionDate', 'inspectionStatus', 'deletedAt', 'lastInspectionDate'], { orderField: 'nextInspectionDate' }))
      .map(d => mapLegalInspectionAsset({ ...d.data, id: d.data.id || d.id }, name, nowMs)).filter(Boolean) as CalendarItem[]),
    guard('법정 안전보건교육', async () => (await runQuery('legal_training_records', range('nextTrainingDate'),
      ['id', 'siteId', 'trainingName', 'trainingType', 'nextTrainingDate', 'trainingStatus', 'deletedAt', 'completionDate'], { orderField: 'nextTrainingDate' }))
      .map(d => mapLegalTrainingRecord({ ...d.data, id: d.data.id || d.id }, name, nowMs)).filter(Boolean) as CalendarItem[]),
    guard('개선조치', async () => (await runQuery('improvement_actions', range('dueDate'),
      ['id', 'workplaceId', 'siteId', 'workplaceName', 'dueDate', 'status', 'isDeleted', 'deletedAt', 'requirement'], { orderField: 'dueDate' }))
      .map(d => mapImprovementAction({ ...d.data, id: d.data.id || d.id }, name, nowMs)).filter(Boolean) as CalendarItem[]),
    guard('정기 안전점검', async () => (await runQuery('inspection_schedules', range('dueDate'),
      ['id', 'workplaceId', 'workplaceName', 'dueDate', 'status', 'quarter'], { orderField: 'dueDate' }))
      .map(d => mapInspectionSchedule({ ...d.data, id: d.data.id || d.id }, name, nowMs)).filter(Boolean) as CalendarItem[]),
    guard('자체점검 개선조치', async () => (await runQuery('self_inspection_actions', range('dueDate'),
      ['actionId', 'siteId', 'siteName', 'dueDate', 'status'], { orderField: 'dueDate' }))
      .map(d => mapSelfInspectionAction({ ...d.data, actionId: d.data.actionId || d.id }, name, nowMs)).filter(Boolean) as CalendarItem[]),
    guard('업무지시', async () => (await runQuery('notice_tasks', [['taskDueAt', 'GREATER_THAN_OR_EQUAL', lo], ['taskDueAt', 'LESS_THAN_OR_EQUAL', hi + 'T23:59:59.999Z']],
      ['id', 'siteId', 'siteName', 'taskDueAt', 'status', 'noticeTitle'], { orderField: 'taskDueAt' }))
      .map(d => mapNoticeTask({ ...d.data, id: d.data.id || d.id }, name, nowMs)).filter(Boolean) as CalendarItem[]),
    guard('위험성평가 인증', async () => (await runQuery('workplace_status', [], ['riskAssessment'], { maxDocs: 500 }))
      .flatMap(d => mapRiskAssessmentStatus(d.id, d.data, name, nowMs))),
    guard('사업장 자체점검', async () => {
      const assignments = await runQuery('self_inspection_assignments', range('dueDate'),
        ['id', 'title', 'templateTitle', 'targetType', 'targetSiteIds', 'startDate', 'dueDate', 'status'], { orderField: 'dueDate' });
      if (!assignments.length) return [];
      const recordsBySite = new Map<string, any[]>();
      const ids = assignments.map(a => a.data.id || a.id);
      for (let i = 0; i < ids.length; i += 30) {
        const recs = await runQuery('self_inspection_records', [['assignmentId', 'IN', ids.slice(i, i + 30)]], ['assignmentId', 'siteId', 'status']);
        for (const r of recs) { const list = recordsBySite.get(r.data.siteId) || []; list.push(r.data); recordsBySite.set(r.data.siteId, list); }
      }
      const sites = dir.ids.map(id => ({ id, name: dir.nameOf(id) }));
      return assignments.flatMap(a => mapSelfInspectionAssignment({ ...a.data, id: a.data.id || a.id }, sites, recordsBySite, name, nowMs));
    }),
    guard('월별 점검표', async () => {
      const month = Number(today.slice(5, 7));
      const year = Number(today.slice(0, 4));
      const recs = await runQuery('monthly_checklist_records', [['year', 'EQUAL', year]],
        ['id', 'workplaceId', 'workplaceName', 'year', 'templateTitle', `monthlyData.${month}.status`, `monthlyData.${month}.managementPeriodExcludedFrom`]);
      const monthStart = today.slice(0, 8) + '01';
      return recs.flatMap(r => mapMonthlyChecklistRecord({ ...r.data, id: r.data.id || r.id }, name, nowMs, monthStart, addDays(monthStart, 27)));
    }),
  ]);
  return { items: items.filter(i => i.status !== 'completed' && i.status !== 'cancelled'), errors };
}

function offsetsFor(item: CalendarItem, r: Recipient): number[] {
  if (item.origin === 'manual') return item.reminderOffsets;
  const key = defaultKeyFor(item.category, item.isLegal);
  const custom = r.prefs?.offsetsByCategory?.[key];
  return Array.isArray(custom) ? sanitizeOffsets(custom) : DEFAULT_REMINDER_OFFSETS[key];
}

function categoryAllowed(item: CalendarItem, r: Recipient): boolean {
  if (r.prefs?.pushEnabled === false) return false;
  return r.prefs?.categories?.[item.category] !== false;
}

function linkFor(item: CalendarItem): string {
  const q = new URLSearchParams({ item: item.key, date: item.occurrenceDate });
  return `/calendar?${q.toString()}`;
}

// ---------------------------------------------------------------- 발송
async function deliver(job: Job, nowMs: number, summary: DispatchSummary, invalidDevices: Map<string, string>): Promise<void> {
  const { item, reminder, recipient } = job;
  const dedupeKey = `${job.itemKey}|${reminder.offsetKey}|${recipient.uid}`;
  const logId = sha1(dedupeKey);
  const path = `${LOGS}/${logId}`;
  const ack = randomBytes(16).toString('hex');
  const text = job.digestText || buildPushText(item, reminder, nowMs);
  const base = {
    id: logId, dedupeKey, uid: recipient.uid, accountId: recipient.accountId,
    itemKey: job.itemKey, origin: item.origin, eventId: item.eventId || '', sourceType: item.sourceType || '', sourceId: item.sourceId || '',
    siteId: item.siteId || '', category: item.category, kind: job.kind === 'digest' ? 'digest' : reminder.kind,
    offsetKey: reminder.offsetKey, title: text.title, scheduledAt: iso(reminder.atMs), occurrenceDate: item.occurrenceDate,
    ackHash: sha1(ack),
  };
  let attempts = 1;
  const created = await commit([{ path, data: { ...base, status: 'sending', attempts, createdAt: iso(nowMs), updatedAt: iso(nowMs) }, precondition: { exists: false } }]);
  if (!created.ok) {
    if (!created.conflict) { summary.errors.push(`로그 기록 실패 (HTTP ${created.status})`); return; }
    const existing = await getDocument(path);
    if (!existing || existing.data.status !== 'retry' || Number(existing.data.attempts || 1) >= MAX_ATTEMPTS) { summary.duplicates++; return; }
    attempts = Number(existing.data.attempts || 1) + 1;
    const claimed = await commit([{ path, data: { status: 'sending', attempts, updatedAt: iso(nowMs), ackHash: base.ackHash }, mask: ['status', 'attempts', 'updatedAt', 'ackHash'], precondition: { updateTime: existing.updateTime } }]);
    if (!claimed.ok) { summary.duplicates++; return; }
    summary.retried++;
  }
  const data: Record<string, string> = {
    title: text.title, body: text.body, url: linkFor(item), tag: sha1(job.itemKey).slice(0, 16),
    logId, ack, kind: base.kind, important: item.priority !== 'normal' || item.mandatory ? '1' : '0',
  };
  await sendToDevices(path, data, recipient, attempts, summary, invalidDevices);
}

/** 기기별 발송 후 로그 상태를 갱신합니다. 재시도용으로 화면 표시 문구(민감정보 미포함)를 로그에 함께 남깁니다. */
async function sendToDevices(path: string, data: Record<string, string>, recipient: Recipient, attempts: number, summary: DispatchSummary, invalidDevices: Map<string, string>) {
  const results: { deviceId: string; ok: boolean; error: string }[] = [];
  let anyRetryable = false;
  for (const device of recipient.devices) {
    const r = await sendFcm(device.token, data, data.url);
    results.push({ deviceId: device.deviceId, ok: r.ok, error: r.error || '' });
    if (r.invalidToken) invalidDevices.set(device.docId, r.error || 'invalid');
    if (r.retryable) anyRetryable = true;
  }
  const okCount = results.filter(r => r.ok).length;
  const status = okCount === results.length && okCount > 0 ? 'sent' : okCount > 0 ? 'partial' : anyRetryable && attempts < MAX_ATTEMPTS ? 'retry' : 'failed';
  if (status === 'sent') summary.sent++; else if (status === 'partial') summary.partial++; else summary.failed++;
  const payload = { title: data.title, body: data.body, url: data.url, tag: data.tag, kind: data.kind, important: data.important };
  await commit([{ path, data: { status, deviceResults: results, sentCount: okCount, failedCount: results.length - okCount, sentAt: okCount ? iso(Date.now()) : null, updatedAt: iso(Date.now()), payload },
    mask: ['status', 'deviceResults', 'sentCount', 'failedCount', 'sentAt', 'updatedAt', 'payload'] }]);
}

/**
 * 일시 오류(FCM 5xx·429 등)로 'retry' 상태가 된 로그를 다음 실행에서 재발송합니다 (최대 MAX_ATTEMPTS회).
 * 발송 시점에 수신자 권한·기기를 다시 확인하고, 최대 지연 시간을 넘긴 알림은 'failed'로 종료합니다.
 */
async function retryPending(recipients: Map<string, Recipient>, nowMs: number, summary: DispatchSummary, invalidDevices: Map<string, string>, deadline: number) {
  const pending = await runQuery(LOGS, [['status', 'EQUAL', 'retry']], null, { maxDocs: 200 });
  for (const log of pending) {
    if (Date.now() > deadline) { summary.budgetExhausted = true; return; }
    const path = `${LOGS}/${log.id}`;
    const attempts = Number(log.data.attempts || 1) + 1;
    const recipient = recipients.get(log.data.uid);
    const created = Date.parse(log.data.createdAt || '') || 0;
    const expired = !log.data.payload || nowMs - created > MAX_LATENESS_MS;
    if (!recipient || expired || attempts > MAX_ATTEMPTS) {
      await commit([{ path, data: { status: 'failed', failReason: !recipient ? 'recipient_unavailable' : 'retry_expired', updatedAt: iso(nowMs) }, mask: ['status', 'failReason', 'updatedAt'], precondition: { updateTime: log.updateTime } }]);
      continue;
    }
    const ack = randomBytes(16).toString('hex');
    const claimed = await commit([{ path, data: { status: 'sending', attempts, updatedAt: iso(nowMs), ackHash: sha1(ack) }, mask: ['status', 'attempts', 'updatedAt', 'ackHash'], precondition: { updateTime: log.updateTime } }]);
    if (!claimed.ok) continue;
    summary.retried++;
    const p = log.data.payload as Record<string, string>;
    await sendToDevices(path, { title: p.title, body: p.body, url: p.url, tag: p.tag, kind: p.kind, important: p.important, logId: log.id, ack }, recipient, attempts, summary, invalidDevices);
  }
}

async function pool<T>(items: T[], limit: number, deadline: number, fn: (t: T) => Promise<void>): Promise<boolean> {
  let i = 0;
  let exhausted = false;
  const worker = async () => {
    while (i < items.length) {
      if (Date.now() > deadline) { exhausted = true; return; }
      const idx = i++;
      try { await fn(items[idx]); } catch (e) { console.error('[SAFETY_CALENDAR_DELIVER_ERROR]', e); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return exhausted;
}

export async function runDispatch(trigger: string, nowMs = Date.now()): Promise<DispatchSummary> {
  const started = Date.now();
  const summary: DispatchSummary = {
    ok: true, trigger, startedAt: iso(nowMs), linkedScanned: false, recipients: 0, candidates: 0, sent: 0, partial: 0, failed: 0, retried: 0,
    duplicates: 0, invalidTokensDisabled: 0, rejectedDevices: 0, missedRunDetected: false, budgetExhausted: false, errors: [],
  };
  const owner = `${trigger}-${randomBytes(6).toString('hex')}`;
  if (!(await acquireLock(owner, nowMs))) return { ...summary, ok: false, skipped: '다른 발송 작업이 실행 중입니다 (동시 실행 방지).' };
  try {
    const state = (await getDocument(`${STATE}/cron`))?.data || {};
    const lastRunMs = state.lastRunAt ? Date.parse(state.lastRunAt) : 0;
    const windowStartMs = Math.max(lastRunMs ? lastRunMs - 5 * 60 * 1000 : 0, nowMs - MAX_LATENESS_MS);
    summary.windowStart = iso(windowStartMs);
    if (lastRunMs && nowMs - lastRunMs > EXPECTED_INTERVAL_MIN * 60 * 1000 * 2) summary.missedRunDetected = true;

    const dir = await loadWorkplaceDirectory();
    const { recipients, rejectedDevices } = await loadRecipients(dir);
    summary.recipients = recipients.size;
    summary.rejectedDevices = rejectedDevices.length;
    const jobs: Job[] = [];
    const push = (item: CalendarItem, uids: string[], winStart: number) => {
      for (const uid of uids) {
        const r = recipients.get(uid);
        if (!r || !categoryAllowed(item, r)) continue;
        for (const reminder of dueReminders(item, offsetsFor(item, r), item.overdueRepeatDays, winStart, nowMs)) {
          jobs.push({ itemKey: item.key, item, reminder, recipient: r, kind: 'reminder' });
        }
      }
    };

    if (recipients.size) {
      for (const a of await loadManualAudiences(dir, recipients, nowMs)) push(a.item, a.uids, windowStartMs);

      const today = kstDateKey(nowMs);
      const scanDue = state.linkedScanDate !== today && nowMs >= kstToUtcMs(today, DAY_REMINDER_TIME);
      if (scanDue) {
        summary.linkedScanned = true;
        const lastScanMs = state.lastLinkedScanAt ? Date.parse(state.lastLinkedScanAt) : 0;
        const linkedWindow = Math.max(lastScanMs, nowMs - MAX_LATENESS_MS);
        const { items, errors } = await loadLinkedItems(dir, nowMs);
        summary.errors.push(...errors);
        const all = [...recipients.values()];
        for (const item of items) push(item, all.filter(r => !r.isAdmin && r.sites.has(item.siteId)).map(r => r.uid), linkedWindow);
        // 관리자 일일 요약 (사업장별 개별 알림 대신 1건)
        const overdue = items.filter(i => i.status === 'overdue');
        const legalSoon = items.filter(i => i.isLegal && i.status !== 'overdue' && i.dueAtMs - nowMs <= 30 * 86400000);
        for (const admin of all.filter(r => r.isAdmin && r.prefs?.adminDigest !== false)) {
          if (!overdue.length && !legalSoon.length) break;
          const pseudo: CalendarItem = { ...items[0], key: `digest:${today}`, origin: 'linked', category: 'company', siteId: '', siteName: '', occurrenceDate: today, priority: 'important', mandatory: true };
          jobs.push({
            itemKey: `digest:${today}`, item: pseudo, recipient: admin, kind: 'digest',
            reminder: { atMs: nowMs, offsetKey: 'digest', kind: 'before', offsetMinutes: 0, expiresAtMs: nowMs + 1 },
            digestText: { title: '[세이프티 가디언스] 전사 안전보건 일정 요약', body: `기한초과 미완료 ${overdue.length}건 · 30일 이내 법정 업무 ${legalSoon.length}건\n안전보건캘린더에서 확인해 주세요.` },
          });
        }
      }
    }
    summary.candidates = jobs.length;
    const invalidDevices = new Map<string, string>();
    if (recipients.size) await retryPending(recipients, nowMs, summary, invalidDevices, started + TIME_BUDGET_MS);
    const exhausted = await pool(jobs, 8, started + TIME_BUDGET_MS, job => deliver(job, nowMs, summary, invalidDevices));
    summary.budgetExhausted = summary.budgetExhausted || exhausted;

    // 무효·계정불일치 기기 정리 (삭제하지 않고 비활성화하여 이력 보존)
    const deviceWrites: WriteOp[] = [];
    for (const [docId, reason] of invalidDevices) deviceWrites.push({ path: `user_push_devices/${docId}`, data: { enabled: false, invalidReason: reason, invalidatedAt: iso(Date.now()) }, mask: ['enabled', 'invalidReason', 'invalidatedAt'], precondition: { exists: true } });
    for (const { device, reason } of rejectedDevices) deviceWrites.push({ path: `user_push_devices/${device.docId}`, data: { enabled: false, invalidReason: reason, invalidatedAt: iso(Date.now()) }, mask: ['enabled', 'invalidReason', 'invalidatedAt'], precondition: { exists: true } });
    for (let i = 0; i < deviceWrites.length; i += 200) await commit(deviceWrites.slice(i, i + 200));
    summary.invalidTokensDisabled = invalidDevices.size;

    summary.finishedAt = iso(Date.now());
    const runs = Array.isArray(state.recentRuns) ? state.recentRuns.slice(-19) : [];
    runs.push({ at: summary.startedAt, trigger, sent: summary.sent, failed: summary.failed, partial: summary.partial, duplicates: summary.duplicates, candidates: summary.candidates, missed: summary.missedRunDetected, budgetExhausted: summary.budgetExhausted, errors: summary.errors.slice(0, 3) });
    const missedRuns = Array.isArray(state.missedRuns) ? state.missedRuns.slice(-19) : [];
    if (summary.missedRunDetected) missedRuns.push({ detectedAt: summary.startedAt, previousRunAt: state.lastRunAt || null, recoveredFrom: summary.windowStart });
    await commit([{ path: `${STATE}/cron`, data: {
      // 시간 예산 초과 시 다음 실행이 같은 구간을 다시 처리하도록 실행 시각을 전진시키지 않습니다 (중복은 로그 키로 차단)
      lastRunAt: summary.budgetExhausted ? iso(windowStartMs + 5 * 60 * 1000) : summary.startedAt,
      lastFinishedAt: summary.finishedAt,
      lastTrigger: trigger,
      linkedScanDate: summary.linkedScanned && !summary.budgetExhausted ? kstDateKey(nowMs) : (state.linkedScanDate || ''),
      lastLinkedScanAt: summary.linkedScanned && !summary.budgetExhausted ? summary.startedAt : (state.lastLinkedScanAt || ''),
      lastSummary: { ...summary, errors: summary.errors.slice(0, 10) },
      recentRuns: runs,
      missedRuns,
      expectedIntervalMinutes: EXPECTED_INTERVAL_MIN,
    } }]);
  } catch (e: any) {
    summary.ok = false;
    summary.errors.push(String(e?.message || e).slice(0, 300));
    console.error('[SAFETY_CALENDAR_DISPATCH_FAILED]', e);
  } finally {
    await releaseLock(owner).catch(() => undefined);
  }
  return summary;
}

/** 본인 기기로 테스트 푸시 (설정 확인용) */
export async function sendTestPush(uid: string): Promise<{ devices: number; ok: number; errors: string[] }> {
  const docs = await runQuery('user_push_devices', [['uid', 'EQUAL', uid]], ['uid', 'deviceId', 'token', 'enabled']);
  const active = docs.filter(d => d.data.enabled === true && d.data.token);
  const errors: string[] = [];
  let ok = 0;
  const logId = sha1(`test|${uid}|${Date.now()}`);
  for (const d of active) {
    const r = await sendFcm(d.data.token, {
      title: '[세이프티 가디언스] 푸시 알림 테스트',
      body: '이 기기에서 안전보건캘린더 알림을 정상적으로 받을 수 있습니다.',
      url: '/calendar', tag: 'sg-test', logId, ack: '', kind: 'test', important: '0',
    }, '/calendar');
    if (r.ok) ok++; else errors.push(`${d.data.deviceId}: ${r.error}`);
    if (r.invalidToken) await commit([{ path: `user_push_devices/${d.id}`, data: { enabled: false, invalidReason: r.error || 'invalid', invalidatedAt: new Date().toISOString() }, mask: ['enabled', 'invalidReason', 'invalidatedAt'] }]);
  }
  return { devices: active.length, ok, errors };
}

/** 서비스워커의 표시·클릭 수신 확인 (발송 성공과 실제 표시·열람을 구분 기록) */
export async function acknowledge(logId: string, ack: string, type: 'displayed' | 'clicked'): Promise<boolean> {
  if (!/^[0-9a-f]{40}$/.test(logId) || !/^[0-9a-f]{32}$/.test(ack)) return false;
  const log = await getDocument(`${LOGS}/${logId}`);
  if (!log || log.data.ackHash !== sha1(ack)) return false;
  const field = type === 'clicked' ? 'openedAt' : 'displayedAt';
  if (log.data[field]) return true;
  const data: Record<string, any> = { [field]: new Date().toISOString() };
  const mask = [field];
  if (type === 'clicked' && !log.data.displayedAt) { data.displayedAt = data[field]; mask.push('displayedAt'); }
  return (await commit([{ path: `${LOGS}/${logId}`, data, mask, precondition: { updateTime: log.updateTime } }])).ok;
}

export { CATEGORY_LABELS, batchGet };
export type { FsDoc, CalendarProgressDoc };
