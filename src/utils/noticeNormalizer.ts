/**
 * @file noticeNormalizer.ts
 * @description Firestore 및 로컬 스토리지에서 로드한 공지사항 관련 객체의 널 가드 및 구조 정규화 유틸리티입니다.
 *              Direct Type Assertion (as Notice)을 금지하고 완벽한 기본값을 보장합니다.
 */

import {
  Notice,
  NoticeReceipt,
  NoticeTask,
  NoticeUserRead,
  NoticeHistory,
  NoticeSummary
} from '../types/notice';
import { logFunctionCall } from './logger';
import { NOTICE_DEFAULTS, normalizeDepartmentName } from '../config/organizationConfig';

/**
 * @function safeString
 * @description 문자열을 안전하게 정규화합니다.
 */
export function safeString(val: any, fallback = ''): string {
  if (val === null || val === undefined) return fallback;
  return String(val);
}

/**
 * @function safeArray
 * @description 배열을 안전하게 정규화합니다.
 */
export function safeArray<T = any>(val: any): T[] {
  if (Array.isArray(val)) return val;
  return [];
}

/**
 * @function safeNumber
 * @description 수치를 안전하게 정규화하며 NaN/Infinity 발생을 방지합니다.
 */
export function safeNumber(val: any, fallback = 0): number {
  if (val === null || val === undefined) return fallback;
  const num = Number(val);
  if (isNaN(num) || !isFinite(num)) return fallback;
  return num;
}

/**
 * @function safeBoolean
 * @description 불리언 값을 안전하게 정규화합니다.
 */
export function safeBoolean(val: any, fallback = false): boolean {
  if (val === true || val === 'true' || val === 1) return true;
  if (val === false || val === 'false' || val === 0) return false;
  return fallback;
}

/**
 * @function normalizeNotice
 * @description raw 데이터를 정규화된 Notice 객체로 자동 변환합니다.
 */
export function normalizeNotice(raw: any, idFallback?: string): Notice {
  logFunctionCall('normalizeNotice', { rawId: raw?.id || idFallback });
  const links = safeArray(raw?.links).map((l: any, idx: number) => ({
    id: safeString(l?.id, `link_${idx}`),
    title: safeString(l?.title, '관련 링크'),
    url: safeString(l?.url, ''),
    remark: safeString(l?.remark, '')
  }));

  const linkedSelfInspection = raw?.linkedSelfInspection
    ? {
        enabled: safeBoolean(raw.linkedSelfInspection.enabled, false),
        templateId: safeString(raw.linkedSelfInspection.templateId, ''),
        templateCode: safeString(raw.linkedSelfInspection.templateCode, ''),
        templateVersionId: safeString(raw.linkedSelfInspection.templateVersionId, ''),
        templateVersion: safeString(raw.linkedSelfInspection.templateVersion, ''),
        templateTitle: safeString(raw.linkedSelfInspection.templateTitle, ''),
        category: safeString(raw.linkedSelfInspection.category, ''),
        questionCount: safeNumber(raw.linkedSelfInspection.questionCount, 0),
        instructionText: safeString(raw.linkedSelfInspection.instructionText, ''),
        assignmentId: raw.linkedSelfInspection.assignmentId || null,
        requiredForCompletion: safeBoolean(raw.linkedSelfInspection.requiredForCompletion, false)
      }
    : null;

  return {
    id: safeString(raw?.id, idFallback || `notice_${Date.now()}`),
    noticeType: raw?.noticeType === 'important' || raw?.noticeType === 'task' ? raw.noticeType : 'general',
    category: safeString(raw?.category, 'other') as any,
    priority: raw?.priority === 'urgent' || raw?.priority === 'important' ? raw.priority : 'normal',
    status: safeString(raw?.status, 'published') as any,

    title: safeString(raw?.title, '공지사항'),
    subtitle: safeString(raw?.subtitle, ''),
    content: safeString(raw?.content, ''),

    department: normalizeDepartmentName(raw?.department) || NOTICE_DEFAULTS.department,
    authorUid: safeString(raw?.authorUid, ''),
    authorAccountId: safeString(raw?.authorAccountId, 'admin'),
    authorName: safeString(raw?.authorName, '관리자'),
    contactInfo: (() => {
      const rawContact = safeString(raw?.contactInfo, '').trim();
      const isDummyContact = rawContact === '내선 1234 / 02-123-4567' || rawContact === '02-123-4567' || rawContact === '내선 1234';
      return (isDummyContact || !rawContact) ? NOTICE_DEFAULTS.contactInfo : rawContact;
    })(),

    targetType: safeString(raw?.targetType, 'all') as any,
    targetRegionIds: safeArray<string>(raw?.targetRegionIds),
    targetSiteIds: safeArray<string>(raw?.targetSiteIds),
    targetRoleIds: safeArray<string>(raw?.targetRoleIds),
    targetCount: safeNumber(raw?.targetCount, 0),
    includeFutureSites: safeBoolean(raw?.includeFutureSites, false),

    publishAt: safeString(raw?.publishAt, new Date().toISOString()),
    expireAt: raw?.expireAt || null,

    isPinned: safeBoolean(raw?.isPinned, false),
    pinnedOrder: safeNumber(raw?.pinnedOrder, 0),
    pinnedUntil: raw?.pinnedUntil || null,

    confirmationRequired: safeBoolean(raw?.confirmationRequired, false),
    confirmationDueAt: raw?.confirmationDueAt || null,

    taskDueAt: raw?.taskDueAt || null,

    links,

    linkedModule: safeString(raw?.linkedModule, 'none') as any,
    linkedSelfInspection,

    version: safeNumber(raw?.version, 1),
    contentHash: safeString(raw?.contentHash, ''),
    requiresReconfirmation: safeBoolean(raw?.requiresReconfirmation, false),

    confirmedCount: safeNumber(raw?.confirmedCount, 0),
    pendingCount: safeNumber(raw?.pendingCount, 0),
    submittedCount: safeNumber(raw?.submittedCount, 0),
    completedCount: safeNumber(raw?.completedCount, 0),
    overdueCount: safeNumber(raw?.overdueCount, 0),

    createdAt: safeString(raw?.createdAt, new Date().toISOString()),
    createdByUid: safeString(raw?.createdByUid, ''),
    updatedAt: safeString(raw?.updatedAt, new Date().toISOString()),
    updatedByUid: safeString(raw?.updatedByUid, ''),
    publishedAt: raw?.publishedAt || null,
    publishedByUid: raw?.publishedByUid || null,
    closedAt: raw?.closedAt || null,
    closedByUid: raw?.closedByUid || null
  };
}

/**
 * @function normalizeNoticeReceipt
 * @description raw 데이터를 정규화된 NoticeReceipt 객체로 변환합니다.
 */
export function normalizeNoticeReceipt(raw: any, idFallback?: string): NoticeReceipt {
  logFunctionCall('normalizeNoticeReceipt', { rawId: raw?.id || idFallback });
  return {
    id: safeString(raw?.id, idFallback || ''),
    noticeId: safeString(raw?.noticeId, ''),
    noticeVersion: safeNumber(raw?.noticeVersion, 1),
    noticeTitle: safeString(raw?.noticeTitle, ''),
    siteId: safeString(raw?.siteId, ''),
    siteName: safeString(raw?.siteName, ''),
    status: (raw?.status as any) || 'pending',
    confirmerUid: raw?.confirmerUid || null,
    confirmerAccountId: raw?.confirmerAccountId || null,
    confirmerName: raw?.confirmerName || null,
    confirmerPosition: raw?.confirmerPosition || null,
    confirmedAt: raw?.confirmedAt || null,
    contentHash: safeString(raw?.contentHash, ''),
    confirmationComment: safeString(raw?.confirmationComment, ''),
    dueAt: raw?.dueAt || null,
    isOverdue: safeBoolean(raw?.isOverdue, false),
    createdAt: safeString(raw?.createdAt, new Date().toISOString()),
    updatedAt: safeString(raw?.updatedAt, new Date().toISOString())
  };
}

/**
 * @function normalizeNoticeTask
 * @description raw 데이터를 정규화된 NoticeTask 객체로 변환합니다.
 */
export function normalizeNoticeTask(raw: any, idFallback?: string): NoticeTask {
  logFunctionCall('normalizeNoticeTask', { rawId: raw?.id || idFallback });
  const taskLinks = safeArray(raw?.taskLinks).map((l: any) => ({
    title: safeString(l?.title, '관련 링크'),
    url: safeString(l?.url, ''),
    remark: safeString(l?.remark, '')
  }));

  return {
    id: safeString(raw?.id, idFallback || ''),
    noticeId: safeString(raw?.noticeId, ''),
    noticeVersion: safeNumber(raw?.noticeVersion, 1),
    noticeTitle: safeString(raw?.noticeTitle, ''),
    siteId: safeString(raw?.siteId, ''),
    siteName: safeString(raw?.siteName, ''),
    status: (raw?.status as any) || 'unread',

    assigneeUid: raw?.assigneeUid || null,
    assigneeName: raw?.assigneeName || null,

    executedAt: raw?.executedAt || null,
    executorName: raw?.executorName || null,
    executionContent: safeString(raw?.executionContent, ''),
    majorResults: safeString(raw?.majorResults, ''),
    pendingItems: safeString(raw?.pendingItems, ''),
    futurePlans: safeString(raw?.futurePlans, ''),
    submissionComment: safeString(raw?.submissionComment, ''),
    taskLinks,

    linkedInspectionRecordId: raw?.linkedInspectionRecordId || null,
    linkedInspectionCompleted: safeBoolean(raw?.linkedInspectionCompleted, false),

    submittedAt: raw?.submittedAt || null,
    submitterUid: raw?.submitterUid || null,
    submitterName: raw?.submitterName || null,

    returnedAt: raw?.returnedAt || null,
    returnReason: safeString(raw?.returnReason, ''),
    returnedByUid: raw?.returnedByUid || null,
    returnedByName: raw?.returnedByName || null,

    completedAt: raw?.completedAt || null,
    completionComment: safeString(raw?.completionComment, ''),
    completedByUid: raw?.completedByUid || null,
    completedByName: raw?.completedByName || null,

    taskDueAt: raw?.taskDueAt || null,
    isOverdue: safeBoolean(raw?.isOverdue, false),
    contentHash: safeString(raw?.contentHash, ''),

    createdAt: safeString(raw?.createdAt, new Date().toISOString()),
    updatedAt: safeString(raw?.updatedAt, new Date().toISOString())
  };
}

/**
 * @function normalizeNoticeUserRead
 * @description raw 데이터를 정규화된 NoticeUserRead 객체로 변환합니다.
 */
export function normalizeNoticeUserRead(raw: any, idFallback?: string): NoticeUserRead {
  logFunctionCall('normalizeNoticeUserRead', { rawId: raw?.id || idFallback });
  return {
    id: safeString(raw?.id, idFallback || ''),
    noticeId: safeString(raw?.noticeId, ''),
    noticeVersion: safeNumber(raw?.noticeVersion, 1),
    userUid: safeString(raw?.userUid, ''),
    userAccountId: safeString(raw?.userAccountId, ''),
    userName: safeString(raw?.userName, ''),
    siteId: safeString(raw?.siteId, ''),
    siteName: safeString(raw?.siteName, ''),
    firstReadAt: safeString(raw?.firstReadAt, new Date().toISOString()),
    lastReadAt: safeString(raw?.lastReadAt, new Date().toISOString()),
    readCount: safeNumber(raw?.readCount, 1),
    contentHash: safeString(raw?.contentHash, '')
  };
}

/**
 * @function normalizeNoticeHistory
 * @description raw 데이터를 정규화된 NoticeHistory 객체로 변환합니다.
 */
export function normalizeNoticeHistory(raw: any, idFallback?: string): NoticeHistory {
  logFunctionCall('normalizeNoticeHistory', { rawId: raw?.id || idFallback });
  return {
    id: safeString(raw?.id, idFallback || `hist_${Date.now()}`),
    entityType: (raw?.entityType as any) || 'notice',
    entityId: safeString(raw?.entityId, ''),
    noticeId: safeString(raw?.noticeId, ''),
    siteId: raw?.siteId || null,
    action: safeString(raw?.action, 'UPDATE'),
    previousStatus: safeString(raw?.previousStatus, ''),
    nextStatus: safeString(raw?.nextStatus, ''),
    actorUid: safeString(raw?.actorUid, ''),
    actorAccountId: safeString(raw?.actorAccountId, ''),
    actorName: safeString(raw?.actorName, ''),
    actorRole: safeString(raw?.actorRole, ''),
    comment: safeString(raw?.comment, ''),
    contentHash: safeString(raw?.contentHash, ''),
    changedAt: safeString(raw?.changedAt, new Date().toISOString())
  };
}

/**
 * @function normalizeNoticeSummary
 * @description raw 데이터를 정규화된 NoticeSummary 객체로 변환합니다.
 */
export function normalizeNoticeSummary(raw: any, idFallback?: string): NoticeSummary {
  logFunctionCall('normalizeNoticeSummary', { rawId: raw?.id || idFallback });
  return {
    id: safeString(raw?.id, idFallback || ''),
    siteId: safeString(raw?.siteId, ''),
    siteName: safeString(raw?.siteName, ''),
    unconfirmedImportantCount: safeNumber(raw?.unconfirmedImportantCount, 0),
    pendingTaskCount: safeNumber(raw?.pendingTaskCount, 0),
    overdueTaskCount: safeNumber(raw?.overdueTaskCount, 0),
    recentPublishedCount: safeNumber(raw?.recentPublishedCount, 0),
    updatedAt: safeString(raw?.updatedAt, new Date().toISOString())
  };
}
