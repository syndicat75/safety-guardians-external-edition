/**
 * @file linkedMapping.ts
 * @description 기존 안전보건 업무 데이터 → 캘린더 회차 변환 규칙 (브라우저·서버 공용, 순수 함수).
 *
 *  - 연동 일정은 캘린더 컬렉션에 복제 저장하지 않고, 조회 시점에 원본 문서에서 직접 계산합니다.
 *    따라서 원본 일정 변경·완료·취소·삭제가 즉시 반영되며 중복 등록이 원천적으로 발생하지 않습니다.
 *  - 각 회차의 고유 키는 `src:{출처}:{원본 문서 ID}[:{세부키}]` 이며, 원본 ID·출처를 그대로 보관합니다.
 *  - 원본 상태값은 읽기만 하며 변경하지 않습니다.
 *  - 필드명은 src/types.ts, src/types/notice.ts, src/types/monthlyChecklist.ts 의 실제 정의를 따릅니다.
 *
 *  새 업무 유형 연동 시: LinkedSourceType 추가 → 본 파일에 변환 함수 추가 → linkedSources.ts(클라이언트)와
 *  server/safetyCalendar/linkedLoader.ts(서버)에 로더 등록.
 */

import { CalendarCategory, CalendarDisplayStatus, CalendarItem, LinkedSourceType } from './types.js';
import { addDays, daysInMonth, isDateKey, kstDateKey } from './kst.js';
import { deriveStatus, occurrenceBounds } from './items.js';
import { DEFAULT_OVERDUE_REPEAT_DAYS, DEFAULT_REMINDER_OFFSETS } from './reminders.js';

export interface SiteInfo { id: string; name: string }
export type SiteNameResolver = (siteId: string, fallback?: string) => string;

const SOURCE_SCREEN: Record<LinkedSourceType, string> = {
  inspection_schedule: 'SCHEDULER',
  monthly_checklist: 'MONTHLY_CHECKLIST',
  self_inspection: 'SELF_INSPECTION',
  legal_inspection: 'WORKPLACE_STATUS',
  legal_training: 'WORKPLACE_STATUS',
  improvement_action: 'IMPROVEMENT_ACTIONS',
  self_inspection_action: 'SELF_INSPECTION',
  notice_task: 'NOTICE_MANAGEMENT',
  risk_assessment: 'WORKPLACE_STATUS',
};

function dateOnly(v: unknown): string {
  if (typeof v !== 'string' || !v) return '';
  const s: string = v;
  if (isDateKey(s)) return s;
  const ms = Date.parse(s);
  if (Number.isNaN(ms)) return isDateKey(s.slice(0, 10)) ? s.slice(0, 10) : '';
  return kstDateKey(ms);
}

function truncate(s: unknown, n = 40): string {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

interface LinkedInput {
  sourceType: LinkedSourceType;
  sourceId: string;
  subKey?: string;
  title: string;
  category: CalendarCategory;
  siteId: string;
  siteName: string;
  startDate: string;
  endDate: string;
  /** 완료/취소/진행 판단 */
  sourceState: 'open' | 'in_progress' | 'completed' | 'cancelled';
  sourceStatusLabel: string;
  isLegal: boolean;
  mandatory: boolean;
  description?: string;
  assigneeName?: string;
  legalReference?: string;
  reminderKey?: keyof typeof DEFAULT_REMINDER_OFFSETS;
}

function toItem(input: LinkedInput, nowMs: number): CalendarItem {
  const { startAtMs, dueAtMs } = occurrenceBounds({ allDay: true, startDate: input.startDate, startTime: '', endDate: input.endDate, endTime: '' });
  const status: CalendarDisplayStatus = deriveStatus({
    stored: input.sourceState === 'in_progress' ? 'in_progress' : null,
    cancelled: input.sourceState === 'cancelled',
    completed: input.sourceState === 'completed',
    startAtMs: input.startDate === input.endDate ? dueAtMs - 1 : startAtMs, // 기한형: 기한 당일까지 '예정'
    dueAtMs, nowMs,
  });
  return {
    key: `src:${input.sourceType}:${input.sourceId}${input.subKey ? ':' + input.subKey : ''}`,
    origin: 'linked',
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    sourceScreen: SOURCE_SCREEN[input.sourceType],
    title: input.title,
    category: input.category,
    scope: 'linked',
    siteId: input.siteId,
    siteName: input.siteName,
    audienceType: 'site',
    occurrenceDate: input.endDate,
    allDay: true,
    startDate: input.startDate,
    startTime: '',
    endDate: input.endDate,
    endTime: '',
    startAtMs, dueAtMs,
    priority: input.isLegal || input.mandatory ? 'important' : 'normal',
    mandatory: input.mandatory,
    isLegal: input.isLegal,
    status,
    sourceStatusLabel: input.sourceStatusLabel,
    description: input.description,
    assigneeName: input.assigneeName,
    legalReference: input.legalReference,
    reminderOffsets: DEFAULT_REMINDER_OFFSETS[input.reminderKey || input.category],
    overdueRepeatDays: input.isLegal || input.mandatory ? DEFAULT_OVERDUE_REPEAT_DAYS : 0,
    recurring: false,
    readOnly: true,
  };
}

/** 정기 안전점검 일정 (inspection_schedules / InspectionSchedule) */
export function mapInspectionSchedule(s: any, resolveName: SiteNameResolver, nowMs: number): CalendarItem | null {
  const due = dateOnly(s?.dueDate);
  if (!s?.id || !due || !s.workplaceId) return null;
  const st = String(s.status || '');
  let state: LinkedInput['sourceState'] = 'open';
  if (st === '점검완료') state = 'completed';
  else if (['점검 제외', 'excluded', '계획 취소', 'cancelled'].includes(st)) state = 'cancelled';
  else if (['진행중', '임시저장'].includes(st)) state = 'in_progress';
  if (st === '미예정') return null;
  return toItem({
    sourceType: 'inspection_schedule', sourceId: s.id,
    title: `${s.quarter || ''} 정기 안전점검`.trim(),
    category: 'inspection',
    siteId: s.workplaceId, siteName: resolveName(s.workplaceId, s.workplaceName),
    startDate: due, endDate: due,
    sourceState: state, sourceStatusLabel: st || '예정',
    isLegal: false, mandatory: true,
    assigneeName: s.inspectorName,
    description: s.memo,
  }, nowMs);
}

/**
 * 월별 점검표 (monthly_checklist_records / MonthlyChecklistAnnualRecord)
 * 각 월의 점검 기간을 해당 월 1일~말일로 표시합니다. (월 단위 점검표의 작성 대상 기간)
 */
export function mapMonthlyChecklistRecord(r: any, resolveName: SiteNameResolver, nowMs: number, rangeStart: string, rangeEnd: string): CalendarItem[] {
  if (!r?.id || !r.workplaceId || !Number.isInteger(r.year)) return [];
  const out: CalendarItem[] = [];
  for (let m = 1; m <= 12; m++) {
    const start = `${r.year}-${String(m).padStart(2, '0')}-01`;
    const end = `${r.year}-${String(m).padStart(2, '0')}-${String(daysInMonth(r.year, m)).padStart(2, '0')}`;
    if (end < rangeStart || start > rangeEnd) continue;
    const md = r.monthlyData?.[String(m)];
    if (md?.managementPeriodExcludedFrom) continue;
    const st = md?.status || 'unwritten';
    if (st === 'not_applicable') continue;
    const state: LinkedInput['sourceState'] = st === 'completed' ? 'completed' : st === 'in_progress' ? 'in_progress' : 'open';
    const label = { unwritten: '미작성', in_progress: '작성중', completed: '작성완료' }[st as string] || st;
    out.push(toItem({
      sourceType: 'monthly_checklist', sourceId: r.id, subKey: String(m),
      title: `${r.templateTitle || '월별 점검표'} ${m}월 점검`,
      category: 'inspection',
      siteId: r.workplaceId, siteName: resolveName(r.workplaceId, r.workplaceName),
      startDate: start, endDate: end,
      sourceState: state, sourceStatusLabel: label,
      isLegal: false, mandatory: true,
    }, nowMs));
  }
  return out;
}

/** 사업장 자체점검 배정 (self_inspection_assignments + self_inspection_records) */
export function mapSelfInspectionAssignment(
  a: any, sites: SiteInfo[], recordsBySite: Map<string, any[]>, resolveName: SiteNameResolver, nowMs: number,
): CalendarItem[] {
  const due = dateOnly(a?.dueDate);
  if (!a?.id || !due) return [];
  const start = dateOnly(a.startDate) || due;
  const targetIds: string[] = Array.isArray(a.targetSiteIds) && a.targetSiteIds.length
    ? a.targetSiteIds
    : a.targetType === 'all' ? sites.map(s => s.id) : [];
  const out: CalendarItem[] = [];
  for (const siteId of targetIds) {
    const recs = (recordsBySite.get(siteId) || []).filter(r => r.assignmentId === a.id);
    let state: LinkedInput['sourceState'] = 'open';
    let label = '미실시';
    if (a.status === 'cancelled') { state = 'cancelled'; label = '배정 취소'; }
    else if (recs.some(r => ['submitted', 'confirmed', 'closed'].includes(r.status))) { state = 'completed'; label = '점검 제출'; }
    else if (recs.length) { state = 'in_progress'; label = '작성중'; }
    out.push(toItem({
      sourceType: 'self_inspection', sourceId: a.id, subKey: siteId,
      title: a.title || a.templateTitle || '사업장 자체점검',
      category: 'inspection',
      siteId, siteName: resolveName(siteId),
      startDate: start <= due ? start : due, endDate: due,
      sourceState: state, sourceStatusLabel: label,
      isLegal: false, mandatory: true,
      description: a.instructions,
    }, nowMs));
  }
  return out;
}

/** 법정 안전검사 대상설비 (legal_inspection_assets / LegalInspectionAsset) — 차기 검사 예정일(유효기간 만료일) */
export function mapLegalInspectionAsset(a: any, resolveName: SiteNameResolver, nowMs: number): CalendarItem | null {
  const due = dateOnly(a?.nextInspectionDate);
  if (!a?.id || !due || a.deletedAt || a.inspectionStatus === 'not_applicable' || !a.siteId) return null;
  const cycle = a.inspectionCycleValue ? `${a.inspectionCycleValue}${{ day: '일', month: '개월', year: '년' }[a.inspectionCycleUnit as string] || ''} 주기` : '';
  return toItem({
    sourceType: 'legal_inspection', sourceId: a.id,
    title: `${a.equipmentName || a.equipmentCategory || '설비'} ${a.inspectionType || '안전검사'}`.trim(),
    category: 'legal_inspection',
    siteId: a.siteId, siteName: resolveName(a.siteId),
    startDate: due, endDate: due,
    sourceState: 'open', sourceStatusLabel: a.lastInspectionDate ? `최근 검사 ${a.lastInspectionDate}` : '검사 이력 없음',
    isLegal: true, mandatory: true,
    assigneeName: a.responsibleUserName,
    description: [a.installationLocation && `설치위치: ${a.installationLocation}`, cycle && `검사주기: ${cycle}`, a.inspectionAgency && `검사기관: ${a.inspectionAgency}`].filter(Boolean).join('\n'),
    legalReference: '산업안전보건법 제93조(안전검사)',
  }, nowMs);
}

/** 법정 안전보건교육 (legal_training_records / LegalTrainingRecord) — 차기 이수기한 */
export function mapLegalTrainingRecord(t: any, resolveName: SiteNameResolver, nowMs: number): CalendarItem | null {
  const due = dateOnly(t?.nextTrainingDate);
  if (!t?.id || !due || t.deletedAt || t.trainingStatus === 'not_applicable' || !t.siteId) return null;
  return toItem({
    sourceType: 'legal_training', sourceId: t.id,
    title: `${t.trainingName || t.trainingType || '법정교육'}${t.targetName ? ` (${t.targetName})` : ''}`,
    category: 'training',
    siteId: t.siteId, siteName: resolveName(t.siteId),
    startDate: due, endDate: due,
    sourceState: 'open', sourceStatusLabel: t.completionDate ? `최근 이수 ${t.completionDate}` : '이수 이력 없음',
    isLegal: true, mandatory: true,
    reminderKey: 'legal_training',
    description: [t.trainingType && `교육구분: ${t.trainingType}`, t.trainingInstitution && `교육기관: ${t.trainingInstitution}`].filter(Boolean).join('\n'),
    legalReference: '산업안전보건법 제29조·제32조(안전보건교육)',
  }, nowMs);
}

const IMPROVEMENT_DONE = ['최종완료', '조치완료', '완료', 'completed', 'done', 'closed'];

/** 개선조치 이행기한 (improvement_actions / ImprovementAction) */
export function mapImprovementAction(a: any, resolveName: SiteNameResolver, nowMs: number): CalendarItem | null {
  const due = dateOnly(a?.dueDate);
  const siteId = a?.workplaceId || a?.siteId;
  if (!a?.id || !due || a.isDeleted === true || a.deletedAt || !siteId) return null;
  const st = String(a.status || '').trim();
  const done = IMPROVEMENT_DONE.includes(st.toLowerCase()) || IMPROVEMENT_DONE.includes(st);
  return toItem({
    sourceType: 'improvement_action', sourceId: a.id,
    title: `개선조치: ${truncate(a.requirement || a.question || a.checklistQuestion || '개선 필요사항')}`,
    category: 'improvement_due',
    siteId, siteName: resolveName(siteId, a.workplaceName),
    startDate: due, endDate: due,
    sourceState: done ? 'completed' : st === '조치중' || st === '검토중' ? 'in_progress' : 'open',
    sourceStatusLabel: st || '접수',
    isLegal: false, mandatory: true,
    assigneeName: a.assignee,
    description: [a.division && `분류: ${a.division}${a.subDivision ? ' > ' + a.subDivision : ''}`, a.department && `담당부서: ${a.department}`].filter(Boolean).join('\n'),
  }, nowMs);
}

/** 자체점검 개선조치 이행기한 (self_inspection_actions / SelfInspectionAction) */
export function mapSelfInspectionAction(a: any, resolveName: SiteNameResolver, nowMs: number): CalendarItem | null {
  const due = dateOnly(a?.dueDate);
  const id = a?.actionId || a?.id;
  if (!id || !due || !a.siteId || a.isDeleted === true) return null;
  const st = String(a.status || 'open');
  const label = { open: '조치 전', inProgress: '조치중', completionRequested: '완료 요청', completed: '완료', rejected: '반려', overdue: '기한초과' }[st] || st;
  return toItem({
    sourceType: 'self_inspection_action', sourceId: id,
    title: `자체점검 조치: ${truncate(a.deficientDescription || a.questionText || '개선 필요사항')}`,
    category: 'improvement_due',
    siteId: a.siteId, siteName: resolveName(a.siteId, a.siteName),
    startDate: due, endDate: due,
    sourceState: st === 'completed' ? 'completed' : ['inProgress', 'completionRequested'].includes(st) ? 'in_progress' : 'open',
    sourceStatusLabel: label,
    isLegal: false, mandatory: true,
    assigneeName: a.actionOwnerName,
  }, nowMs);
}

/** 공지사항 업무지시 이행기한 (notice_tasks / NoticeTask) */
export function mapNoticeTask(t: any, resolveName: SiteNameResolver, nowMs: number): CalendarItem | null {
  const due = dateOnly(t?.taskDueAt);
  if (!t?.id || !due || !t.siteId) return null;
  const st = String(t.status || 'unread');
  const label = { unread: '미확인', confirmed: '확인', inProgress: '진행중', submitted: '제출', returned: '반려', completed: '완료', overdue: '기한초과', cancelled: '취소' }[st] || st;
  return toItem({
    sourceType: 'notice_task', sourceId: t.id,
    title: `업무지시: ${truncate(t.noticeTitle || '공지 업무')}`,
    category: 'company',
    siteId: t.siteId, siteName: resolveName(t.siteId, t.siteName),
    startDate: due, endDate: due,
    sourceState: st === 'completed' ? 'completed' : st === 'cancelled' ? 'cancelled' : ['inProgress', 'submitted', 'confirmed'].includes(st) ? 'in_progress' : 'open',
    sourceStatusLabel: label,
    isLegal: false, mandatory: true,
  }, nowMs);
}

/** 위험성평가 인증 만료일·사후심사일 (workplace_status/{siteId}.riskAssessment) */
export function mapRiskAssessmentStatus(siteId: string, status: any, resolveName: SiteNameResolver, nowMs: number): CalendarItem[] {
  const ra = status?.riskAssessment;
  if (!ra || !siteId) return [];
  const out: CalendarItem[] = [];
  const expiry = dateOnly(ra.expiryDate);
  const review = dateOnly(ra.afterReviewDate);
  if (expiry) out.push(toItem({
    sourceType: 'risk_assessment', sourceId: siteId, subKey: 'expiry',
    title: '위험성평가 인증 만료', category: 'risk_assessment',
    siteId, siteName: resolveName(siteId),
    startDate: expiry, endDate: expiry,
    sourceState: 'open', sourceStatusLabel: ra.acquiredDate ? `인증 취득 ${ra.acquiredDate}` : '인증 현황',
    isLegal: false, mandatory: true,
  }, nowMs));
  if (review) out.push(toItem({
    sourceType: 'risk_assessment', sourceId: siteId, subKey: 'review',
    title: '위험성평가 사후심사', category: 'risk_assessment',
    siteId, siteName: resolveName(siteId),
    startDate: review, endDate: review,
    sourceState: 'open', sourceStatusLabel: '사후심사 예정',
    isLegal: false, mandatory: true,
  }, nowMs));
  return out;
}

/** 기간 필터 */
export function inRange(item: CalendarItem, rangeStart: string, rangeEnd: string): boolean {
  return item.endDate >= rangeStart && item.startDate <= rangeEnd;
}

/** 기한초과 미완료 연동 일정은 과거 기간과 무관하게 '기한초과' 목록에 포함하기 위해 사용 */
export function isOpenOverdue(item: CalendarItem): boolean {
  return item.status === 'overdue';
}

export { addDays };
