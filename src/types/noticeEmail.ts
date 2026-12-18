/**
 * @file noticeEmail.ts
 * @description 공지사항 및 업무지시 이메일 자동 발송 관련 데이터 타입 및 인터페이스 정의 파일입니다.
 */

import { SafetyDutyRole } from '../constants/safetyDutyRoles';

/**
 * 공지사항 이메일 수신 대상자 유형 정의
 */
export type NoticeEmailAudienceType =
  | 'allActiveUsers'             // 공지 대상 사업장의 모든 활성 사용자
  | 'generalManagers'            // 안전보건총괄책임자
  | 'safetyHealthManagers'       // 안전보건관리담당자
  | 'supervisors'                // 관리감독자
  | 'riskAssessmentManagers'     // 위험성평가관리담당자
  | 'generalUsers'               // 일반사용자
  | 'safetyAndGeneralManagers'   // 안전보건총괄책임자 및 안전보건관리담당자
  | 'safetyManagers'             // 레거시 호환용 (안전보건관리담당자)
  | 'dutyRoles'                  // 커스텀 선택 담당 역할 그룹
  | 'selectedUsers';             // 관리자 지정 사용자

/**
 * 공지사항 이메일 발송 상태 정의
 */
export type NoticeEmailDispatchStatus =
  | 'notRequested'       // 이메일 발송 미요청
  | 'pending'            // 발송 대기 중
  | 'processing'         // 발송 진행 중
  | 'completed'          // 발송 완료
  | 'partiallyFailed'     // 일부 실패
  | 'failed';            // 발송 실패

/**
 * 공지사항 문서 내 이메일 발송 메타데이터 인터페이스
 */
export interface NoticeEmailNotification {
  enabled: boolean;
  audienceType?: NoticeEmailAudienceType;
  recipientDutyRoles: SafetyDutyRole[];
  selectedUserUids?: string[];
  excludedUserUids: string[];
  dispatchStatus: NoticeEmailDispatchStatus;
  totalMatchedCount: number;
  totalRecipientCount: number;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  requestedAt: string | null;
  requestedByUid: string | null;
  lastDispatchedAt: string | null;
  lastProvider?: 'nodemailer_smtp' | 'dry_run' | 'smtp_not_configured' | 'emulated_log';
}

/**
 * 이메일 발송 사전 검토용 후보자 정보 인터페이스
 */
export interface NoticeEmailRecipientCandidate {
  userId: string;
  authUid?: string;
  loginId?: string;
  name: string;
  position?: string;
  role: string;
  safetyDutyRole?: SafetyDutyRole;
  safetyDutyRoleLabel?: string;
  siteId?: string | null;
  siteName?: string | null;
  email: string | null;
  maskedEmail: string;
  isActive: boolean;
  isEligible: boolean;
  skipReason?: string;
  selected?: boolean;
}

/**
 * notice_email_dispatches Firestore 개별 이메일 발송 트레일 이력 개체 인터페이스
 */
export interface NoticeEmailDispatchRecord {
  id: string;                    // noticeId_noticeVersion_recipientUid
  jobId?: string;                // 발송 배치 작업 고유 ID
  noticeId: string;              // 공지사항 고유 식별자
  noticeVersion: number;         // 공지사항 버전 번호
  noticeTitle: string;           // 공지사항 제목
  recipientUid: string;          // 수신 사용자 식별자 ID
  recipientAccountId: string;    // 수신 사용자 로그인 ID (예: admin1)
  recipientName: string;         // 수신 사용자 성명
  recipientPosition: string;     // 수신 사용자 직책
  recipientRole: string;         // 수신 사용자 시스템 권한 (admin, site, inspector 등)
  recipientSafetyDutyRole?: SafetyDutyRole; // 수신 사용자 업무상 담당 역할
  recipientSafetyDutyRoleLabel?: string;   // 수신 사용자 업무상 담당 역할 한글명
  recipientSiteId: string;       // 수신자 소속 사업장 코드
  recipientSiteName: string;     // 수신자 소속 사업장명
  recipientEmail: string;        // 수신자 이메일 주소
  status: 'pending' | 'processing' | 'sent' | 'failed' | 'skipped';
  skipReason?: string;
  attemptCount: number;
  provider: 'nodemailer_smtp' | 'dry_run' | 'smtp_not_configured' | 'emulated_log';
  providerMessageId?: string;
  requestedAt: string;
  processingStartedAt?: string | null;
  sentAt?: string | null;
  failedAt?: string | null;
  errorCode?: string;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * 이메일 발송 통합 통계 집계 인터페이스
 */
export interface NoticeEmailSummaryStats {
  totalCount: number;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  pendingCount: number;
  successRate: number;
}
