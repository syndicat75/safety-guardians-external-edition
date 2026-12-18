/**
 * @file noticeConfig.ts
 * @description 안전보건 공지사항 및 업무요청 모듈의 상수 설정값 모음입니다.
 */

import { logFunctionCall } from '../utils/logger';
import { HEAD_OFFICE_ORGANIZATION, NOTICE_DEFAULTS } from './organizationConfig';

export { HEAD_OFFICE_ORGANIZATION, NOTICE_DEFAULTS };

export const NOTICE_CONFIG = {
  COLLECTIONS: {
    NOTICES: 'notices',
    RECEIPTS: 'notice_receipts',
    USER_READS: 'notice_user_reads',
    TASKS: 'notice_tasks',
    HISTORIES: 'notice_histories',
    SUMMARIES: 'notice_summaries'
  },
  LIMITS: {
    MAX_TITLE_LENGTH: 200,
    MAX_SUBTITLE_LENGTH: 300,
    MAX_CONTENT_LENGTH: 20000,
    MAX_DEPARTMENT_LENGTH: 100,
    MAX_AUTHOR_NAME_LENGTH: 100,
    MAX_CONTACT_LENGTH: 200,
    MAX_LINKS_COUNT: 10,
    MAX_LINK_TITLE_LENGTH: 200,
    MAX_REMARK_LENGTH: 2000,
    MAX_PINNED_COUNT: 5,
    PAGE_SIZE_DEFAULT: 20,
    READ_THROTTLE_MINUTES: 10,
    MAX_TASK_EXECUTION_CONTENT_LENGTH: 5000,
    MAX_TASK_MAJOR_RESULTS_LENGTH: 5000,
    MAX_TASK_PENDING_ITEMS_LENGTH: 3000,
    MAX_TASK_FUTURE_PLANS_LENGTH: 3000,
    MAX_TASK_SUBMISSION_COMMENT_LENGTH: 2000,
    MAX_TASK_LINKS_COUNT: 5
  },
  DEFAULT_CONFIRMATION_ROLES: ['safetyManager', 'generalManager', 'siteManager']
} as const;

/**
 * @function getNoticeConfig
 * @description 공지사항 전역 설정 객체를 반환합니다.
 */
export function getNoticeConfig() {
  logFunctionCall('getNoticeConfig');
  return NOTICE_CONFIG;
}
