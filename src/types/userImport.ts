import { SafetyDutyRole } from '../constants/safetyDutyRoles';
import { UserAccount } from '../types';

export type UserImportRowStatus =
  | 'UPDATE'             // 기존 계정 수정
  | 'CREATE_CANDIDATE'   // 신규 생성 후보
  | 'NO_CHANGE'          // 변경 사항 없음
  | 'CONFLICT'           // 충돌 / 관리자 확인 필요
  | 'UNMATCHED_WORKPLACE'// 사업장 미일치
  | 'INVALID_ROLE'       // 역할 코드 오류
  | 'EXCLUDE'            // 사용자 제외됨
  | 'ERROR';             // 파싱/데이터 오류

export interface ParsedUserImportRow {
  rowIndex: number;               // 1-based index (e.g. 1 to 89)
  rawWorkplace: string;           // A열: 1 제1사업장
  rawNameWithPosition: string;    // B열: 김우열 차장
  rawUserId: string;              // C열: user01
  rawDutyRoleLabel: string;       // D열: 안전보건관리담당자
  rawEmail: string;               // E열: user01@example.com

  // 파싱 및 분리 정규화 데이터
  parsedName: string;             // 김우열
  parsedPosition: string;         // 차장
  parsedDutyRole: SafetyDutyRole; // safetyHealthManager
  parsedDutyRoleLabel: string;    // 안전보건관리담당자
  parsedEmail: string;            // user01@example.com

  // 사업장 매칭 정보
  matchedSiteId?: string;         // e.g. W01
  matchedSiteName?: string;       // e.g. 1 제1사업장
  matchedWorkplaceId?: string;
  matchedWorkplaceName?: string;

  // 매칭된 기존 사용자 정보
  matchedUser?: UserAccount;
  matchMethod?: 'USER_ID' | 'EMAIL' | 'NAME_WORKPLACE' | 'NONE';

  // 처리 상태 및 설명
  status: UserImportRowStatus;
  statusMessage: string;
  isSelectableForImport: boolean;
  isSelected: boolean;            // 반영 대상 체크 여부
}

export interface UserImportOptions {
  updateDutyRole: boolean;        // 담당 역할 반영
  updateEmail: boolean;           // Google 로그인 이메일 반영
  updateWorkplace: boolean;       // 소속 사업장 반영
  updateNamePosition: boolean;    // 성명·직급 반영
  createNewUsers: boolean;        // 일치 계정 없는 사용자 신규 생성
}

export interface UserImportStats {
  totalRows: number;
  validRows: number;
  workplaceCount: number;
  generalManagerCount: number;
  safetyHealthManagerCount: number;
  supervisorCount: number;
  riskAssessmentManagerCount: number;
  generalUserCount: number;
  duplicateUserIdCount: number;
  duplicateEmailCount: number;
  updateCount: number;
  createCandidateCount: number;
  noChangeCount: number;
  conflictCount: number;
  errorCount: number;
}

export interface UserImportBatchRecord {
  id: string;                     // batchId
  fileName: string;
  totalRows: number;
  matchedRows: number;
  updatedRows: number;
  createdRows: number;
  unchangedRows: number;
  skippedRows: number;
  errorRows: number;
  executedByUid: string;
  executedByName: string;
  executedAt: string;
  status: 'previewed' | 'completed' | 'partiallyFailed' | 'failed';
  options: UserImportOptions;
}

export interface UserImportBatchItem {
  id: string;                     // accountId
  batchId: string;
  userId: string;
  userName: string;
  workplaceName: string;
  previousDutyRole?: string;
  newDutyRole?: string;
  previousEmail?: string;
  newEmail?: string;
  matchMethod: string;
  status: string;
  errorReason?: string;
  updatedAt: string;
}

export interface UserImportExecuteResult {
  batchId: string;
  success: boolean;
  totalProcessed: number;
  updatedCount: number;
  createdCount: number;
  unchangedCount: number;
  skippedCount: number;
  failedCount: number;
  verifiedCount: number;
  failedVerificationAccounts: string[];
  items: UserImportBatchItem[];
  errors: Array<{ userId: string; rowNumber: number; message: string }>;
}
