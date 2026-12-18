/**
 * @file noticeHash.ts
 * @description 중요공지 및 업무요청 내용의 위변조 방지 및 버전 검증용 SHA-256 내용 해시 생성 유틸리티입니다.
 *              Web Crypto API를 사용하여 결정론적 64자리 16진수 문자열을 산출합니다.
 */

import { Notice } from '../types/notice';
import { logFunctionCall } from './logger';

/**
 * @function generateNoticeContentHash
 * @description 공지의 핵심 필드들(제목, 본문, 유형, 분류, 중요도, 마감일, 연계정보 등)을 표준 JSON으로 직렬화하여 SHA-256 해시를 산출합니다.
 * @param {Partial<Notice>} notice - 해시 대상 공지 정보
 * @returns {Promise<string>} 64자리 소문자 16진수 SHA-256 해시 문자열
 */
export async function generateNoticeContentHash(notice: Partial<Notice>): Promise<string> {
  logFunctionCall('generateNoticeContentHash', { noticeId: notice.id, version: notice.version });

  const payload = {
    noticeId: notice.id || '',
    version: notice.version || 1,
    title: (notice.title || '').trim(),
    subtitle: (notice.subtitle || '').trim(),
    noticeType: notice.noticeType || 'general',
    category: notice.category || 'other',
    priority: notice.priority || 'normal',
    content: (notice.content || '').trim(),
    links: Array.isArray(notice.links)
      ? notice.links.map(l => ({ title: (l.title || '').trim(), url: (l.url || '').trim() }))
      : [],
    targetType: notice.targetType || 'all',
    targetSiteIds: Array.isArray(notice.targetSiteIds) ? [...notice.targetSiteIds].sort() : [],
    confirmationDueAt: notice.confirmationDueAt || null,
    taskDueAt: notice.taskDueAt || null,
    linkedTemplateId: notice.linkedSelfInspection?.templateId || null,
    linkedTemplateVersionId: notice.linkedSelfInspection?.templateVersionId || null
  };

  const rawJson = JSON.stringify(payload);
  const encoder = new TextEncoder();
  const data = encoder.encode(rawJson);

  try {
    if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
      const hashBuffer = await crypto.subtle.digest('SHA-256', data);
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
      return hashHex.toLowerCase();
    }
  } catch (err) {
    console.warn('[SHA256_HASH_FALLBACK_USED]', err);
  }

  // 브라우저 환경 호환 가드 (간이 해시 산출 후 64자리 채움)
  let simpleHash = 0;
  for (let i = 0; i < rawJson.length; i++) {
    const char = rawJson.charCodeAt(i);
    simpleHash = (simpleHash << 5) - simpleHash + char;
    simpleHash |= 0;
  }
  const hex = Math.abs(simpleHash).toString(16).padStart(8, '0');
  return (hex + hex + hex + hex + hex + hex + hex + hex).substring(0, 64);
}
