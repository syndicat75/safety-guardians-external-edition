/**
 * @file noticeDuplicateDiagnostic.ts
 * @description ⑤ 공지사항 중복 문서 진단 (NOTICE_DUPLICATE)
 */

import { IntegrityIssue } from '../types';

export interface NoticeDoc {
  id: string;
  title?: string;
  content?: string;
  authorId?: string;
  authorName?: string;
  status?: string; // 'published', 'archived', 'draft'
  createdAt?: string;
  updatedAt?: string;
  logicalNoticeId?: string;
}

export function diagnoseNoticeDuplicates(
  notices: NoticeDoc[]
): IntegrityIssue[] {
  const issues: IntegrityIssue[] = [];

  // 게시 상태인 공지사항만 필터
  const activeNotices = notices.filter((n) => n.status !== 'archived' && n.status !== 'deleted');

  // 제목 + 작성자 기준으로 그룹핑하여 중복 생성 여부 탐색
  const noticeGroups = new Map<string, NoticeDoc[]>();

  for (const notice of activeNotices) {
    if (!notice.title) continue;
    const key = `${notice.title.trim().toLowerCase()}___${(notice.authorId || notice.authorName || 'unknown').trim()}`;
    const group = noticeGroups.get(key) || [];
    group.push(notice);
    noticeGroups.set(key, group);
  }

  for (const [key, group] of noticeGroups.entries()) {
    if (group.length > 1) {
      // 작성일 기준 내림차순 정렬 (가장 최신 또는 수정된 문서를 주 문서로 선정)
      group.sort((a, b) => new Date(b.updatedAt || b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());

      const primaryNotice = group[0];
      const duplicates = group.slice(1);

      for (const dup of duplicates) {
        issues.push({
          id: `issue_notice_dup_${dup.id}`,
          issueType: 'NOTICE_DUPLICATE',
          severity: 'warning',
          repairability: 'automatic',
          sourceCollection: 'notices',
          sourceDocumentId: dup.id,
          relatedDocuments: [
            {
              collection: 'notices',
              documentId: primaryNotice.id,
              relationship: 'primary_notice_document',
            },
          ],
          title: `공지사항 수정 시 새 문서 중복 복제 (${primaryNotice.title})`,
          summary: `기존 공지사항 수정 시 기존 문서 업데이트 대신 동일 제목의 새 공지 문서(ID: ${dup.id})가 복제 생성되었습니다.`,
          detectedCause: '공지사항 수정 화면에서 기존 documentId 유지 없이 addDoc/setDoc 이 새로 호출되어 신규 복제본 생성됨.',
          currentValue: {
            duplicateNoticeId: dup.id,
            primaryNoticeId: primaryNotice.id,
            duplicateCreatedAt: dup.createdAt,
            primaryUpdatedAt: primaryNotice.updatedAt,
          },
          expectedValue: {
            primaryNoticeId: primaryNotice.id,
            duplicateAction: 'archive',
          },
          affectedFeatures: ['공지사항 목록 중복 노출', '수신 확인률 이중 집계'],
          recommendedAction: '중복 복제 생성된 부차 공지문서를 보관(status: "archived") 처리합니다.',
          repairPreview: {
            fieldsToUpdate: {
              status: 'archived',
              archivedReason: 'duplicateCreatedDuringEdit',
              archivedAt: new Date().toISOString(),
              primaryNoticeId: primaryNotice.id,
              updatedAt: new Date().toISOString(),
            },
            fieldsToPreserve: ['title', 'content', 'authorName', 'createdAt'],
          },
          detectedAt: new Date().toISOString(),
          status: 'open',
        });
      }
    }
  }

  return issues;
}
