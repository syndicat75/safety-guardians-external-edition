/**
 * @file noticeExport.ts
 * @description 안전보건 공지사항 확인 현황 및 업무요청 이행 현황의 브라우저 전용 CSV 내보내기 유틸리티입니다.
 *              Firebase Storage 사용 없이 클라이언트에서 UTF-8 BOM이 적용된 CSV 파일 다운로드를 지원합니다.
 */

import { NoticeReceipt, NoticeTask, NOTICE_RECEIPT_STATUS_MAP, NOTICE_TASK_STATUS_MAP } from '../types/notice';
import { logFunctionCall } from './logger';

/**
 * @function escapeCsvCell
 * @description CSV 셀 내 따옴표, 쉼표, 줄바꿈 문자를 포맷팅합니다.
 */
function escapeCsvCell(cell: any): string {
  if (cell === null || cell === undefined) return '""';
  const str = String(cell).replace(/"/g, '""');
  return `"${str}"`;
}

/**
 * @function exportReceiptsToCSV
 * @description 중요공지 확인 현황 데이터를 CSV 파일로 생성하여 브라우저에서 즉시 다운로드합니다.
 * @param {NoticeReceipt[]} receipts - 확인 현황 목록
 * @param {string} noticeTitle - 공지 제목
 */
export function exportReceiptsToCSV(receipts: NoticeReceipt[], noticeTitle: string): void {
  logFunctionCall('exportReceiptsToCSV', { receiptsCount: receipts.length, noticeTitle });

  const headers = ['공지제목', '사업장명', '확인상태', '확인자성명', '직책', '확인일시', '확인기한', '기한초과여부', '공지버전', '확인의견'];

  const rows = receipts.map(r => [
    escapeCsvCell(r.noticeTitle || noticeTitle),
    escapeCsvCell(r.siteName),
    escapeCsvCell(NOTICE_RECEIPT_STATUS_MAP[r.status]?.label || r.status),
    escapeCsvCell(r.confirmerName || '-'),
    escapeCsvCell(r.confirmerPosition || '-'),
    escapeCsvCell(r.confirmedAt ? new Date(r.confirmedAt).toLocaleString('ko-KR') : '-'),
    escapeCsvCell(r.dueAt ? new Date(r.dueAt).toLocaleString('ko-KR') : '제한없음'),
    escapeCsvCell(r.isOverdue ? '초과' : '정상'),
    escapeCsvCell(`v${r.noticeVersion}`),
    escapeCsvCell(r.confirmationComment || '-')
  ]);

  const csvContent = '\uFEFF' + [headers.map(escapeCsvCell).join(','), ...rows.map(r => r.join(','))].join('\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const sanitizedTitle = (noticeTitle || '공지사항').replace(/[/\\?%*:|"<>]/g, '_');
  link.setAttribute('href', url);
  link.setAttribute('download', `공지확인현황_${sanitizedTitle}_${new Date().toISOString().slice(0, 10)}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * @function exportTasksToCSV
 * @description 업무요청 이행 현황 목록을 CSV 파일로 생성하여 브라우저에서 다운로드합니다.
 * @param {NoticeTask[]} tasks - 업무요청 목록
 * @param {string} noticeTitle - 공지 제목
 */
export function exportTasksToCSV(tasks: NoticeTask[], noticeTitle: string): void {
  logFunctionCall('exportTasksToCSV', { tasksCount: tasks.length, noticeTitle });

  const headers = [
    '업무요청명',
    '사업장명',
    '이행상태',
    '수행자',
    '수행내용',
    '주요결과',
    '미완료사항',
    '제출일시',
    '마감일시',
    '기한초과',
    '반려사유',
    '완료일시',
    '검토의견'
  ];

  const rows = tasks.map(t => [
    escapeCsvCell(t.noticeTitle || noticeTitle),
    escapeCsvCell(t.siteName),
    escapeCsvCell(NOTICE_TASK_STATUS_MAP[t.status]?.label || t.status),
    escapeCsvCell(t.executorName || t.submitterName || '-'),
    escapeCsvCell(t.executionContent || '-'),
    escapeCsvCell(t.majorResults || '-'),
    escapeCsvCell(t.pendingItems || '-'),
    escapeCsvCell(t.submittedAt ? new Date(t.submittedAt).toLocaleString('ko-KR') : '-'),
    escapeCsvCell(t.taskDueAt ? new Date(t.taskDueAt).toLocaleString('ko-KR') : '제한없음'),
    escapeCsvCell(t.isOverdue ? '초과' : '정상'),
    escapeCsvCell(t.returnReason || '-'),
    escapeCsvCell(t.completedAt ? new Date(t.completedAt).toLocaleString('ko-KR') : '-'),
    escapeCsvCell(t.completionComment || '-')
  ]);

  const csvContent = '\uFEFF' + [headers.map(escapeCsvCell).join(','), ...rows.map(r => r.join(','))].join('\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const sanitizedTitle = (noticeTitle || '업무요청').replace(/[/\\?%*:|"<>]/g, '_');
  link.setAttribute('href', url);
  link.setAttribute('download', `업무요청이행현황_${sanitizedTitle}_${new Date().toISOString().slice(0, 10)}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
