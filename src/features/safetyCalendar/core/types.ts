/**
 * @file types.ts
 * @description 안전보건캘린더 데이터 모델 (브라우저·서버 공용).
 *
 * Firestore 컬렉션 (기존 컬렉션과 이름 충돌 없음을 확인함)
 *  - safety_calendar_events            : 직접 등록 일정 마스터 (전사 공통 / 사업장 / 개인)
 *  - safety_calendar_event_targets     : 전사 공통 일정의 적용 대상(사업장·사용자)별 사본. 조회 권한 분리용
 *  - safety_calendar_event_progress    : 대상별·회차별 확인/완료 이행상태 (마스터와 분리 보관)
 *  - safety_calendar_notification_logs : 푸시 발송 이력 (문서 ID = 중복 방지 키, 서버 전용 기록)
 *  - safety_calendar_notification_reads: 사용자별 웹앱 알림센터 읽음 상태
 *  - safety_calendar_dispatch_state    : 예약 발송 실행 상태·잠금 (서버 전용)
 *  - safety_calendar_settings          : 전사 알림 기본값 (관리자)
 *  - user_push_devices                 : 사용자별 푸시 수신 기기 (복수 기기)
 *  - user_notification_preferences     : 사용자별 알림 수신 설정
 */

import { getIndustries } from '../../../config/companyBranding.js';

export const CALENDAR_COLLECTIONS = {
  events: 'safety_calendar_events',
  targets: 'safety_calendar_event_targets',
  progress: 'safety_calendar_event_progress',
  logs: 'safety_calendar_notification_logs',
  reads: 'safety_calendar_notification_reads',
  dispatchState: 'safety_calendar_dispatch_state',
  settings: 'safety_calendar_settings',
  devices: 'user_push_devices',
  preferences: 'user_notification_preferences',
} as const;

/** 일정 유형 (색상·아이콘·명칭으로 동시에 구분) */
export type CalendarCategory =
  | 'inspection'        // 정기 및 자체 안전점검 (파랑)
  | 'training'          // 안전보건교육 (녹색)
  | 'legal_inspection'  // 법정 안전검사 (주황)
  | 'risk_assessment'   // 위험성평가 (청록)
  | 'company'           // 전사 공통 일정 (보라)
  | 'improvement_due'   // 개선조치 이행기한 (적색)
  | 'site_self'         // 사업장 자체 일정 (회색)
  | 'other';            // 기타 안전보건 일정 (남색)

export const CALENDAR_CATEGORIES: CalendarCategory[] = [
  'inspection', 'training', 'legal_inspection', 'risk_assessment', 'company', 'improvement_due', 'site_self', 'other',
];

export const CATEGORY_LABELS: Record<CalendarCategory, string> = {
  inspection: '정기·자체 안전점검',
  training: '안전보건교육',
  legal_inspection: '법정 안전검사',
  risk_assessment: '위험성평가',
  company: '전사 공통 일정',
  improvement_due: '개선조치 이행기한',
  site_self: '사업장 자체 일정',
  other: '기타 안전보건 일정',
};

/** 사업장 자체 일정 세부 업무 (6항) */
export const SITE_SUBTYPES = [
  '자체 안전점검', '자체 안전보건교육', '안전회의', 'TBM 및 안전캠페인', '위험성평가', '설비검사',
  '협력업체 안전점검', '비상대응훈련', '작업환경측정', '건강진단', '기타 안전보건 관련 업무',
] as const;

/** 세부 업무 → 기본 일정 유형 */
export const SUBTYPE_DEFAULT_CATEGORY: Record<string, CalendarCategory> = {
  '자체 안전점검': 'inspection',
  '협력업체 안전점검': 'inspection',
  '설비검사': 'inspection',
  '자체 안전보건교육': 'training',
  '위험성평가': 'risk_assessment',
  '안전회의': 'site_self',
  'TBM 및 안전캠페인': 'site_self',
  '비상대응훈련': 'site_self',
  '작업환경측정': 'other',
  '건강진단': 'other',
  '기타 안전보건 관련 업무': 'other',
};

/** 잠금화면에 제목을 노출하지 않아야 하는 민감 세부 업무 */
export const SENSITIVE_SUBTYPES = ['건강진단', '작업환경측정'];

export type CalendarScope = 'company' | 'site' | 'personal';

/** 전사 공통 일정 적용 대상 (5항 ①~⑧) */
export type CompanyTargetType = 'all' | 'remicon' | 'quarry' | 'region' | 'site' | 'multi' | 'hq' | 'users';

/** remicon/quarry 값은 하위 호환용 키이며, 실제 의미는 회사 설정 업종 목록의 1번째/2번째 업종입니다. */
export const COMPANY_TARGET_LABELS: Record<CompanyTargetType, string> = {
  all: '전체 사업장',
  get remicon() { return `${getIndustries()[0] || '업종1'} 사업장`; },
  get quarry() { return `${getIndustries()[1] || '업종2'} 사업장`; },
  region: '특정 권역',
  site: '개별 사업장',
  multi: '복수 사업장',
  hq: '본사',
  users: '특정 사용자 또는 직무 담당자',
};

export type CalendarPriority = 'normal' | 'important' | 'critical';
export const PRIORITY_LABELS: Record<CalendarPriority, string> = { normal: '보통', important: '중요', critical: '매우 중요' };

/** 저장 상태(수동). '기한초과'는 저장하지 않고 화면·서버에서 파생 판정합니다. */
export type CalendarStoredStatus = 'scheduled' | 'in_progress' | 'completed' | 'cancelled';
/** 표시 상태 */
export type CalendarDisplayStatus = 'scheduled' | 'in_progress' | 'completed' | 'overdue' | 'cancelled';
export const STATUS_LABELS: Record<CalendarDisplayStatus, string> = {
  scheduled: '예정', in_progress: '진행중', completed: '완료', overdue: '기한초과', cancelled: '취소',
};

export type RecurrenceFreq = 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'semiannual' | 'yearly' | 'custom';
export interface RecurrenceRule {
  freq: RecurrenceFreq;
  /** 반복 간격 (custom 은 customUnit 기준) */
  interval: number;
  customUnit?: 'day' | 'week' | 'month' | 'year';
  /** 지정 요일 (0=일~6=토). weekly / custom(week) 에서 사용 */
  byWeekday?: number[];
  /** monthly 계열: 'dayOfMonth'(시작일과 같은 날) | 'nthWeekday'(n번째 요일) */
  monthlyMode?: 'dayOfMonth' | 'nthWeekday';
  /** 1~4 (첫째~넷째), -1 = 마지막 */
  nthWeek?: number;
  /** nthWeekday 모드의 요일 */
  nthWeekday?: number;
  until?: string | null;  // 반복 종료일 (포함)
  count?: number | null;  // 반복 횟수
}

export interface CalendarAttachment {
  name: string;
  url: string;
  size?: number;
  contentType?: string;
  storagePath?: string;
  uploadedAt?: string;
}

export interface NotifyTargets {
  /** 대상 사업장의 사용자 */
  siteUsers: boolean;
  /** 최고관리자·전사 관리자 */
  admins: boolean;
  /** 특정 계정 (user_accounts 문서 ID) */
  accountIds: string[];
  /** 특정 직무 (safetyDutyRole) — 비어 있으면 직무 제한 없음 */
  dutyRoles: string[];
}

export interface CalendarHistoryEntry {
  at: string;
  byUid: string;
  byName: string;
  action: 'created' | 'updated' | 'cancelled' | 'restored' | 'status' | 'occurrence_updated' | 'occurrence_cancelled' | 'series_split';
  summary: string;
}

/** 일정 단건 수정(해당 일정만 수정) 오버라이드 */
export interface OccurrenceOverride {
  title?: string;
  startDate?: string;
  startTime?: string;
  endDate?: string;
  endTime?: string;
  allDay?: boolean;
  location?: string;
  description?: string;
}

/** safety_calendar_events 문서 */
export interface CalendarEventDoc {
  id: string;
  title: string;
  category: CalendarCategory;
  subType?: string;
  scope: CalendarScope;
  /** site/personal: 소속 사업장 ID ('' = 본사/전사 관리자 개인), company: '' */
  siteId: string;
  siteName: string;

  /** 전사 공통 일정 적용 대상 */
  targetType?: CompanyTargetType;
  targetRegions?: string[];
  targetSiteIds?: string[];
  targetAccountIds?: string[];
  targetDutyRoles?: string[];

  department?: string;
  assigneeName?: string;
  assigneeAccountId?: string;

  allDay: boolean;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;

  location?: string;
  description?: string;
  legalReference?: string;
  priority: CalendarPriority;
  mandatory: boolean;

  recurrence: RecurrenceRule | null;
  exdates: string[];
  overrides: Record<string, OccurrenceOverride>;
  /** 이후 전체 수정으로 분할된 경우 원 시리즈 ID */
  seriesId?: string;

  /** 사전 알림 시점 (분 단위, 0 = 당일/시작 시각) */
  reminderOffsets: number[];
  /** 법정·필수 일정 기한초과 재알림 주기 (일). 0 = 재알림 없음 */
  overdueRepeatDays: number;
  notify: NotifyTargets;

  attachments: CalendarAttachment[];
  status: CalendarStoredStatus;

  /** 조회 범위 질의용 */
  firstOccurrenceDate: string;
  lastOccurrenceDate: string;

  createdByUid: string;
  createdByAccountId: string;
  createdByName: string;
  createdAt: string;
  updatedByUid: string;
  updatedByAccountId: string;
  updatedByName: string;
  updatedAt: string;
  version: number;
  history: CalendarHistoryEntry[];
  /** 알림센터 변경 안내용 */
  lastChange?: { type: 'created' | 'updated' | 'cancelled'; at: string; summary: string };
}

/** safety_calendar_event_targets 문서 (전사 공통 일정 대상별 사본) */
export interface CalendarTargetDoc extends Omit<CalendarEventDoc, 'history' | 'targetAccountIds'> {
  /** `${eventId}__${audienceKey}` */
  id: string;
  eventId: string;
  audienceType: 'site' | 'account';
  /** audienceType 'account' 인 경우 대상 계정 */
  accountId: string;
  /** 대상에서 제외된 경우 (마스터 수정으로 대상 축소) */
  removed: boolean;
}

/** safety_calendar_event_progress 문서 */
export interface CalendarProgressDoc {
  /** `${eventId}__${audienceKey}__${occurrenceDate}` */
  id: string;
  eventId: string;
  scope: CalendarScope;
  audienceType: 'site' | 'account' | 'personal';
  siteId: string;
  accountId: string;
  ownerUid: string;
  occurrenceDate: string;
  confirmed: boolean;
  confirmedAt: string | null;
  confirmedByUid: string | null;
  confirmedByName: string | null;
  completed: boolean;
  completedAt: string | null;
  completedByUid: string | null;
  completedByName: string | null;
  note: string;
  updatedAt: string;
  updatedByUid: string;
}

/** 자동 연동 출처 */
export type LinkedSourceType =
  | 'inspection_schedule'      // 정기 안전점검 일정 (inspection_schedules)
  | 'monthly_checklist'        // 월별 안전점검 (monthly_checklist_records)
  | 'self_inspection'          // 사업장 자체점검 배정 (self_inspection_assignments + records)
  | 'legal_inspection'         // 법정 안전검사 (legal_inspection_assets)
  | 'legal_training'           // 법정 안전보건교육 (legal_training_records)
  | 'improvement_action'       // 개선조치 이행기한 (improvement_actions)
  | 'self_inspection_action'   // 자체점검 개선조치 이행기한 (self_inspection_actions)
  | 'notice_task'              // 공지·업무지시 이행기한 (notice_tasks)
  | 'risk_assessment';         // 위험성평가 인증 만료·사후심사 (workplace_status.riskAssessment)

export const LINKED_SOURCE_LABELS: Record<LinkedSourceType, string> = {
  inspection_schedule: '정기 안전점검 일정',
  monthly_checklist: '월별 점검표',
  self_inspection: '사업장 자체점검',
  legal_inspection: '법정 안전검사',
  legal_training: '법정 안전보건교육',
  improvement_action: '개선조치 관리',
  self_inspection_action: '자체점검 개선조치',
  notice_task: '공지사항 업무지시',
  risk_assessment: '위험성평가 인증 현황',
};

/** 캘린더에 표시되는 한 회차 (직접 등록·자동 연동 공통) */
export interface CalendarItem {
  /** 화면·알림 고유 키: 직접등록 `ev:{eventId}:{date}` / 연동 `src:{sourceType}:{sourceId}` */
  key: string;
  origin: 'manual' | 'linked';
  eventId?: string;
  targetId?: string;
  sourceType?: LinkedSourceType;
  sourceId?: string;
  /** 원본 업무 메뉴 (AppScreen) */
  sourceScreen?: string;

  title: string;
  category: CalendarCategory;
  subType?: string;
  scope: CalendarScope | 'linked';
  siteId: string;
  siteName: string;
  audienceType?: 'site' | 'account' | 'personal';
  accountId?: string;

  occurrenceDate: string;
  allDay: boolean;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  /** 기한 판정 기준 시각 (UTC ms) — 종료일(종일이면 다음날 00:00 KST) */
  dueAtMs: number;
  startAtMs: number;

  priority: CalendarPriority;
  mandatory: boolean;
  isLegal: boolean;
  status: CalendarDisplayStatus;
  /** 원본 업무의 상태 문구 (연동 일정) */
  sourceStatusLabel?: string;

  location?: string;
  description?: string;
  legalReference?: string;
  department?: string;
  assigneeName?: string;
  reminderOffsets: number[];
  overdueRepeatDays: number;
  recurring: boolean;
  readOnly: boolean;
  progress?: CalendarProgressDoc | null;
  attachments?: CalendarAttachment[];
  createdByName?: string;
  createdAt?: string;
  updatedByName?: string;
  updatedAt?: string;
}
