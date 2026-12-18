/**
 * @file NoticeDetail.tsx
 * @description 공지사항 세부 내용을 중앙 모달 형태로 표시하는 뷰어 컴포넌트입니다.
 *              NoticeDetailModal 컴포넌트를 사용하며, Firestore 쓰기 동작 없이 순수 모달 열람 기능을 제공합니다.
 */

import React from 'react';
import NoticeDetailModal, { NoticeDetailModalProps } from './NoticeDetailModal';

export type NoticeDetailProps = NoticeDetailModalProps;

/**
 * @component NoticeDetail
 * @description NoticeDetailModal 컴포넌트에 대한 하위 호환성 래퍼 컴포넌트입니다.
 */
export default function NoticeDetail(props: NoticeDetailModalProps): React.JSX.Element | null {
  return <NoticeDetailModal {...props} />;
}
