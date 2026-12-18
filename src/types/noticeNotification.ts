/**
 * @file noticeNotification.ts
 * @description 사용자별 앱 내부 공지 알림, 수신확인(receipt) 및 강제확인 팝업 관련 타입 정의입니다.
 */

import { Notice, NoticeType, NoticePriority, NoticeStatus } from './notice';

export type NoticeUserReceiptStatus =
  | 'unread'
  | 'read'
  | 'confirmed'
  | 'reconfirmationRequired';

/**
 * notice_user_receipts/{noticeId}_{noticeVersion}_{userUid}
 */
export interface NoticeUserReceipt {
  id: string; // `${noticeId}_${noticeVersion}_${userUid}`

  noticeId: string;
  noticeVersion: number;
  noticeContentHash: string;

  userUid: string;
  accountId: string;
  userName: string;
  userPosition: string;
  safetyDutyRole: string;

  siteId: string;
  siteName: string;

  status: NoticeUserReceiptStatus;

  firstShownAt: string | null;
  firstOpenedAt: string | null;
  lastOpenedAt: string | null;

  confirmedAt: string | null;
  confirmationComment?: string;

  confirmationTextVersion?: string;
  confirmedNoticeVersion?: number | null;
  confirmedContentHash?: string | null;

  reminderCount: number;
  lastReminderRequestedAt: string | null;
  lastReminderShownAt: string | null;

  createdAt: string;
  updatedAt: string;
}

/**
 * 알림 센터 및 강제확인 팝업에서 사용되는 단일 알림 항목 메타데이터
 */
export interface NotificationItemData {
  id: string; // notice.id
  notice: Notice;
  receipt: NoticeUserReceipt | null;

  noticeType: NoticeType;
  priority: NoticePriority;
  status: NoticeStatus;
  userReceiptStatus: NoticeUserReceiptStatus;

  title: string;
  department: string;
  siteNamesText: string;
  publishAt: string;
  dueAt: string | null; // confirmationDueAt or taskDueAt

  isUnread: boolean;
  isConfirmed: boolean;
  isReconfirmationRequired: boolean;
  isForcedModalTarget: boolean; // 로그인 시 강제 팝업 노출 대상 여부
  isApproachingDeadline: boolean; // 마감 임박 (3일 내 또는 초과)
  isOverdue: boolean;

  reminderCount: number;
  hasBeenReminded: boolean;
}

/**
 * 상단 헤더 알림 배지 카운트 요약
 */
export interface NoticeNotificationSummary {
  totalUnreadCount: number;
  unreadGeneralCount: number;
  unconfirmedImportantCount: number;
  unconfirmedTaskCount: number;
  reconfirmationRequiredCount: number;
  approachingDeadlineCount: number;
}

export type NotificationFilterTab = 'unread' | 'all' | 'important' | 'task';
