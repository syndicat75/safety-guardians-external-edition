/**
 * @file noticeValidation.ts
 * @description 안전보건 공지사항 및 업무요청 유효성 검사 및 링크 보안 검증 유틸리티입니다.
 */

import { NOTICE_CONFIG } from '../config/noticeConfig';
import { logFunctionCall } from './logger';

export interface ValidationResult {
  isValid: boolean;
  errors: string[];
}

/**
 * @function isValidNoticeUrl
 * @description 외부 첨부 링크의 보안성 및 형식 유효성을 정밀 검증합니다.
 *              javascript:, data: URL 및 잘못된 프로토콜을 차단합니다.
 * @param {string} url - 검증할 URL
 * @returns {boolean} 유효 여부
 */
export function isValidNoticeUrl(url: string): boolean {
  logFunctionCall('isValidNoticeUrl', { url });
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  const lower = trimmed.toLowerCase();

  // 위험한 스크립트 실행 프로토콜 즉각 차단
  if (lower.startsWith('javascript:') || lower.startsWith('data:') || lower.startsWith('vbscript:')) {
    return false;
  }

  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch (_) {
    return false;
  }
}

/**
 * @function validateNoticeForm
 * @description 공지사항 입력 폼 데이터 항목별 글자 수 제한 및 유효성을 검사합니다.
 * @param {any} formData - 작성 중인 공지 데이터
 * @returns {ValidationResult} 검사 결과 및 에러 메세지 목록
 */
export function validateNoticeForm(formData: any): ValidationResult {
  logFunctionCall('validateNoticeForm', { title: formData?.title });
  const errors: string[] = [];

  if (!formData.title || !formData.title.trim()) {
    errors.push('공지 제목을 입력해 주세요.');
  } else if (formData.title.trim().length > NOTICE_CONFIG.LIMITS.MAX_TITLE_LENGTH) {
    errors.push(`공지 제목은 최대 ${NOTICE_CONFIG.LIMITS.MAX_TITLE_LENGTH}자까지 입력 가능합니다.`);
  }

  if (formData.subtitle && formData.subtitle.trim().length > NOTICE_CONFIG.LIMITS.MAX_SUBTITLE_LENGTH) {
    errors.push(`부제목은 최대 ${NOTICE_CONFIG.LIMITS.MAX_SUBTITLE_LENGTH}자까지 입력 가능합니다.`);
  }

  if (!formData.content || !formData.content.trim()) {
    errors.push('공지 본문을 입력해 주세요.');
  } else if (formData.content.trim().length > NOTICE_CONFIG.LIMITS.MAX_CONTENT_LENGTH) {
    errors.push(`공지 본문은 최대 ${NOTICE_CONFIG.LIMITS.MAX_CONTENT_LENGTH}자까지 입력 가능합니다.`);
  }

  if (formData.department && formData.department.trim().length > NOTICE_CONFIG.LIMITS.MAX_DEPARTMENT_LENGTH) {
    errors.push(`작성 부서는 최대 ${NOTICE_CONFIG.LIMITS.MAX_DEPARTMENT_LENGTH}자까지 입력 가능합니다.`);
  }

  if (formData.authorName && formData.authorName.trim().length > NOTICE_CONFIG.LIMITS.MAX_AUTHOR_NAME_LENGTH) {
    errors.push(`작성자 이름은 최대 ${NOTICE_CONFIG.LIMITS.MAX_AUTHOR_NAME_LENGTH}자까지 입력 가능합니다.`);
  }

  if (formData.contactInfo && formData.contactInfo.trim().length > NOTICE_CONFIG.LIMITS.MAX_CONTACT_LENGTH) {
    errors.push(`문의처는 최대 ${NOTICE_CONFIG.LIMITS.MAX_CONTACT_LENGTH}자까지 입력 가능합니다.`);
  }

  // 외부 링크 최대 개수 및 보안 검증
  if (Array.isArray(formData.links)) {
    if (formData.links.length > NOTICE_CONFIG.LIMITS.MAX_LINKS_COUNT) {
      errors.push(`외부 자료 링크는 최대 ${NOTICE_CONFIG.LIMITS.MAX_LINKS_COUNT}개까지 등록 가능합니다.`);
    }

    formData.links.forEach((link: any, idx: number) => {
      if (link.url && !isValidNoticeUrl(link.url)) {
        errors.push(`링크 #${idx + 1}의 URL 형식이 올바르지 않거나 보안상 허용되지 않습니다. (http/https만 가능)`);
      }
      if (link.title && link.title.length > NOTICE_CONFIG.LIMITS.MAX_LINK_TITLE_LENGTH) {
        errors.push(`링크 #${idx + 1}의 제목은 최대 ${NOTICE_CONFIG.LIMITS.MAX_LINK_TITLE_LENGTH}자까지 입력 가능합니다.`);
      }
    });
  }

  // 대상 사업장 선택 검증
  if (formData.targetType === 'sites' && (!Array.isArray(formData.targetSiteIds) || formData.targetSiteIds.length === 0)) {
    errors.push('게시 대상 사업장을 하나 이상 선택해 주세요.');
  }

  if (formData.targetType === 'region' && (!Array.isArray(formData.targetRegionIds) || formData.targetRegionIds.length === 0)) {
    errors.push('게시 대상 권역을 하나 이상 선택해 주세요.');
  }

  return {
    isValid: errors.length === 0,
    errors
  };
}

/**
 * @function validateNoticeTaskSubmission
 * @description 업무요청 수행결과 작성 데이터 항목별 글자 수 및 링크 유효성을 검사합니다.
 * @param {any} taskData - 사업장 업무 수행 제출 데이터
 * @returns {ValidationResult}
 */
export function validateNoticeTaskSubmission(taskData: any): ValidationResult {
  logFunctionCall('validateNoticeTaskSubmission');
  const errors: string[] = [];

  if (taskData.executionContent && taskData.executionContent.length > NOTICE_CONFIG.LIMITS.MAX_TASK_EXECUTION_CONTENT_LENGTH) {
    errors.push(`수행내용은 최대 ${NOTICE_CONFIG.LIMITS.MAX_TASK_EXECUTION_CONTENT_LENGTH}자까지 입력할 수 있습니다.`);
  }

  if (taskData.majorResults && taskData.majorResults.length > NOTICE_CONFIG.LIMITS.MAX_TASK_MAJOR_RESULTS_LENGTH) {
    errors.push(`주요 결과는 최대 ${NOTICE_CONFIG.LIMITS.MAX_TASK_MAJOR_RESULTS_LENGTH}자까지 입력할 수 있습니다.`);
  }

  if (taskData.pendingItems && taskData.pendingItems.length > NOTICE_CONFIG.LIMITS.MAX_TASK_PENDING_ITEMS_LENGTH) {
    errors.push(`미완료사항은 최대 ${NOTICE_CONFIG.LIMITS.MAX_TASK_PENDING_ITEMS_LENGTH}자까지 입력할 수 있습니다.`);
  }

  if (taskData.futurePlans && taskData.futurePlans.length > NOTICE_CONFIG.LIMITS.MAX_TASK_FUTURE_PLANS_LENGTH) {
    errors.push(`향후 계획은 최대 ${NOTICE_CONFIG.LIMITS.MAX_TASK_FUTURE_PLANS_LENGTH}자까지 입력할 수 있습니다.`);
  }

  if (taskData.submissionComment && taskData.submissionComment.length > NOTICE_CONFIG.LIMITS.MAX_TASK_SUBMISSION_COMMENT_LENGTH) {
    errors.push(`제출의견은 최대 ${NOTICE_CONFIG.LIMITS.MAX_TASK_SUBMISSION_COMMENT_LENGTH}자까지 입력할 수 있습니다.`);
  }

  if (Array.isArray(taskData.taskLinks)) {
    if (taskData.taskLinks.length > NOTICE_CONFIG.LIMITS.MAX_TASK_LINKS_COUNT) {
      errors.push(`관련 링크는 최대 ${NOTICE_CONFIG.LIMITS.MAX_TASK_LINKS_COUNT}개까지 등록할 수 있습니다.`);
    }

    taskData.taskLinks.forEach((link: any, idx: number) => {
      if (link.url && !isValidNoticeUrl(link.url)) {
        errors.push(`관련 링크 #${idx + 1}의 URL이 올바르지 않거나 허용되지 않습니다.`);
      }
    });
  }

  return {
    isValid: errors.length === 0,
    errors
  };
}
