/**
 * @file noticePermissions.ts
 * @description 공지사항 및 업무요청 관리 권한 판정 유틸리티 함수입니다.
 */

import { CurrentUser } from '../types';
import { Notice } from '../types/notice';

/**
 * 사용자가 공지사항/업무요청 관리(작성, 수정, 삭제, 이메일 재발송 등) 권한을 가졌는지 검사합니다.
 * @param user CurrentUser 객체
 * @returns boolean 관리 권한 유무
 */
export function canManageNotices(user?: CurrentUser | null): boolean {
  if (!user) return false;

  // 1. role direct check
  const role = (user.role || '').toLowerCase();
  if (role === 'admin' || role === 'hq_admin' || role === 'superadmin') {
    return true;
  }

  // 2. systemRole / userType / permission check
  const systemRole = ((user as any).systemRole || (user as any).userType || '').toLowerCase();
  if (systemRole === 'admin' || systemRole === 'superadmin' || systemRole === 'hq_admin') {
    return true;
  }

  // 3. boolean flags
  if (user.isAdmin || (user as any).isSuperAdmin) {
    return true;
  }

  // 4. specific permissions array
  if (Array.isArray(user.permissions)) {
    if (
      user.permissions.includes('notice.manage') ||
      user.permissions.includes('manageNotices') ||
      user.permissions.includes('admin') ||
      user.permissions.includes('all')
    ) {
      return true;
    }
  }

  return false;
}

/**
 * 특정 공지사항을 수정할 수 있는지 권한을 체크합니다.
 * (전체 관리자이거나 본인이 작성한 게시물인 경우)
 */
export function canEditNotice(notice: Notice, user?: CurrentUser | null): boolean {
  if (!user) return false;

  // 관리자 권한이 있으면 항상 가능
  if (canManageNotices(user)) {
    return true;
  }

  // 본인이 작성한 공지사항인 경우 (authorUid 또는 authorId 필드 호환)
  const noticeAuthor = notice.authorUid || (notice as any).authorId;
  const userUid = user.id || user.authUid || (user as any).uid;

  if (noticeAuthor && userUid && noticeAuthor === userUid) {
    return true;
  }

  return false;
}
