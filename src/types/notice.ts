/**
 * @file notice.ts
 * @description 안전보건 공지사항 및 업무요청 관리 모듈의 데이터 타입 및 인터페이스 정의 파일입니다.
 */

import { NoticeEmailNotification } from './noticeEmail';

export type NoticeType = 'general' | 'important' | 'task';

export type NoticeCategory =
  | 'safetyPolicy'
  | 'lawRegulation'
  | 'accidentCase'
  | 'seasonalSafety'
  | 'selfInspection'
  | 'education'
  | 'systemGuide'
  | 'dataSubmission'
  | 'emergency'
  | 'other';

export type NoticePriority = 'normal' | 'important' | 'urgent';

export type NoticeStatus =
  | 'draft'
  | 'scheduled'
  | 'published'
  | 'closed'
  | 'archived'
  | 'cancelled';

export type NoticeTargetType = 'all' | 'region' | 'sites' | 'roles' | 'admins';

export type NoticeReceiptStatus =
  | 'pending'
  | 'confirmed'
  | 'reconfirmationRequired'
  | 'expired';

export type NoticeTaskStatus =
  | 'unread'
  | 'confirmed'
  | 'inProgress'
  | 'submitted'
  | 'returned'
  | 'completed'
  | 'overdue'
  | 'cancelled';

export type NoticeLinkedModule = 'none' | 'selfInspection' | 'dailyLog' | 'safetyGoal' | 'schedule';

export interface NoticeLink {
  id: string;
  title: string;
  url: string;
  remark?: string;
}

export interface LinkedSelfInspection {
  enabled: boolean;
  templateId: string;
  templateCode?: string;
  templateVersionId?: string;
  templateVersion?: string;
  templateTitle?: string;
  category?: string;
  questionCount?: number;
  instructionText?: string;
  assignmentId?: string | null;
  requiredForCompletion: boolean;
}

export interface Notice {
  id: string;
  noticeType: NoticeType;
  category: NoticeCategory;
  priority: NoticePriority;
  status: NoticeStatus;

  title: string;
  subtitle?: string;
  content: string;

  department: string;
  authorUid: string;
  authorAccountId: string;
  authorName: string;
  contactInfo?: string;

  targetType: NoticeTargetType;
  targetRegionIds: string[];
  targetSiteIds: string[];
  targetRoleIds: string[];
  targetCount: number;
  includeFutureSites: boolean;

  publishAt: string;
  expireAt: string | null;

  isPinned: boolean;
  pinnedOrder: number;
  pinnedUntil: string | null;

  confirmationRequired: boolean;
  confirmationDueAt: string | null;

  taskDueAt: string | null;

  links: NoticeLink[];

  linkedModule: NoticeLinkedModule;
  linkedSelfInspection: LinkedSelfInspection | null;

  emailNotification?: NoticeEmailNotification;

  version: number;
  contentHash: string;
  requiresReconfirmation: boolean;

  confirmedCount: number;
  pendingCount: number;
  submittedCount: number;
  completedCount: number;
  overdueCount: number;

  createdAt: string;
  createdByUid: string;
  updatedAt: string;
  updatedByUid: string;
  publishedAt: string | null;
  publishedByUid: string | null;
  closedAt: string | null;
  closedByUid: string | null;
}

export interface NoticeReceipt {
  id: string; // noticeId_siteId
  noticeId: string;
  noticeVersion: number;
  noticeTitle: string;
  siteId: string;
  siteName: string;
  status: NoticeReceiptStatus;
  confirmerUid: string | null;
  confirmerAccountId: string | null;
  confirmerName: string | null;
  confirmerPosition: string | null;
  confirmedAt: string | null;
  contentHash: string;
  confirmationComment: string;
  dueAt: string | null;
  isOverdue: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface NoticeTaskLink {
  title: string;
  url: string;
  remark?: string;
}

export interface NoticeTask {
  id: string; // noticeId_siteId
  noticeId: string;
  noticeVersion: number;
  noticeTitle: string;
  siteId: string;
  siteName: string;
  status: NoticeTaskStatus;

  assigneeUid?: string | null;
  assigneeName?: string | null;

  executedAt?: string | null;
  executorName?: string | null;
  executionContent?: string;
  majorResults?: string;
  pendingItems?: string;
  futurePlans?: string;
  submissionComment?: string;
  taskLinks?: NoticeTaskLink[];

  linkedInspectionRecordId?: string | null;
  linkedInspectionCompleted?: boolean;

  submittedAt?: string | null;
  submitterUid?: string | null;
  submitterName?: string | null;

  returnedAt?: string | null;
  returnReason?: string;
  returnedByUid?: string | null;
  returnedByName?: string | null;

  completedAt?: string | null;
  completionComment?: string;
  completedByUid?: string | null;
  completedByName?: string | null;

  taskDueAt: string | null;
  isOverdue: boolean;
  contentHash: string;

  createdAt: string;
  updatedAt: string;
}

export interface NoticeUserRead {
  id: string; // noticeId_uid
  noticeId: string;
  noticeVersion: number;
  userUid: string;
  userAccountId: string;
  userName: string;
  siteId: string;
  siteName: string;
  firstReadAt: string;
  lastReadAt: string;
  readCount: number;
  contentHash: string;
}

export interface NoticeHistory {
  id: string;
  entityType: 'notice' | 'receipt' | 'task';
  entityId: string;
  noticeId: string;
  siteId: string | null;
  action: string;
  previousStatus: string;
  nextStatus: string;
  actorUid: string;
  actorAccountId: string;
  actorName: string;
  actorRole: string;
  comment: string;
  contentHash: string;
  changedAt: string;
}

export interface NoticeSummary {
  id: string; // siteId
  siteId: string;
  siteName: string;
  unconfirmedImportantCount: number;
  pendingTaskCount: number;
  overdueTaskCount: number;
  recentPublishedCount: number;
  updatedAt: string;
}

export const NOTICE_CATEGORY_MAP: Record<NoticeCategory, string> = {
  safetyPolicy: '안전보건 정책',
  lawRegulation: '법령·제도',
  accidentCase: '재해사고 사례',
  seasonalSafety: '계절별 안전',
  selfInspection: '자체점검',
  education: '교육',
  systemGuide: '시스템 안내',
  dataSubmission: '자료 제출',
  emergency: '긴급 안전지시',
  other: '기타'
};

export const NOTICE_PRIORITY_MAP: Record<NoticePriority, { label: string; badgeColor: string }> = {
  normal: { label: '일반', badgeColor: 'bg-slate-100 text-slate-700 border-slate-200' },
  important: { label: '중요', badgeColor: 'bg-amber-100 text-amber-800 border-amber-300' },
  urgent: { label: '긴급', badgeColor: 'bg-rose-100 text-rose-800 border-rose-300 font-black' }
};

export const NOTICE_TYPE_LABELS = {
  general: '일반공지',
  important: '중요공지',
  task: '업무요청'
} as const;

export const NOTICE_TASK_STATUS_LABELS = {
  unread: '미확인',
  confirmed: '요청 확인',
  inProgress: '수행 중',
  submitted: '결과 제출',
  returned: '보완 요청',
  completed: '완료',
  overdue: '기한 초과',
  cancelled: '요청 취소'
} as const;

export const NOTICE_TYPE_MAP: Record<NoticeType, string> = {
  general: '일반공지',
  important: '중요공지',
  task: '업무요청'
};

export const NOTICE_STATUS_MAP: Record<NoticeStatus, { label: string; badgeColor: string }> = {
  draft: { label: '작성 중', badgeColor: 'bg-slate-100 text-slate-600' },
  scheduled: { label: '게시 예정', badgeColor: 'bg-blue-100 text-blue-700' },
  published: { label: '게시 중', badgeColor: 'bg-emerald-100 text-emerald-800' },
  closed: { label: '게시 종료', badgeColor: 'bg-slate-200 text-slate-700' },
  archived: { label: '보관', badgeColor: 'bg-indigo-100 text-indigo-700' },
  cancelled: { label: '게시 취소', badgeColor: 'bg-rose-100 text-rose-700' }
};

export const NOTICE_RECEIPT_STATUS_MAP: Record<NoticeReceiptStatus, { label: string; badgeColor: string }> = {
  pending: { label: '미확인', badgeColor: 'bg-amber-100 text-amber-800 border-amber-200' },
  confirmed: { label: '확인완료', badgeColor: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  reconfirmationRequired: { label: '재확인 필요', badgeColor: 'bg-purple-100 text-purple-800 border-purple-200' },
  expired: { label: '기한 초과', badgeColor: 'bg-rose-100 text-rose-800 border-rose-200' }
};

export const NOTICE_TASK_STATUS_MAP: Record<NoticeTaskStatus, { label: string; badgeColor: string }> = {
  unread: { label: '미확인', badgeColor: 'bg-slate-100 text-slate-700 border-slate-200' },
  confirmed: { label: '요청 확인', badgeColor: 'bg-blue-100 text-blue-700 border-blue-200' },
  inProgress: { label: '수행 중', badgeColor: 'bg-indigo-100 text-indigo-700 border-indigo-200' },
  submitted: { label: '결과 제출', badgeColor: 'bg-amber-100 text-amber-800 border-amber-200' },
  returned: { label: '보완 요청', badgeColor: 'bg-rose-100 text-rose-800 border-rose-200' },
  completed: { label: '완료', badgeColor: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  overdue: { label: '기한 초과', badgeColor: 'bg-rose-100 text-rose-800 border-rose-200' },
  cancelled: { label: '요청 취소', badgeColor: 'bg-slate-200 text-slate-600 border-slate-300' }
};
