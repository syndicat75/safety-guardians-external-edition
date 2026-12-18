/**
 * @file types.ts
 * @description 애플리케이션 내에서 전역적으로 공유되는 모든 TypeScript 데이터 구조 및 인터페이스 규격입니다.
 */

import { SafetyDutyRole } from './constants/safetyDutyRoles';
export type { SafetyDutyRole };

/**
 * 사업장(공장, 석산 등) 정보 구조정의
 */
export interface Workplace {
  id: string;              // 고유 ID (예: "W1")
  name: string;            // 사업장명 (예: "제1사업장")
  region: string;          // 권역 (예: "경인권역")
  industry: string;        // 업종 (예: "레미콘")
  zip: string;             // 우편번호
  address: string;         // 주소지
  phone: string;           // 전화번호
  lat: number;             // 지도 표시용 위도
  lng: number;             // 지도 표시용 경도

  // 신규 속성 확장 (사업장 등록, 운영종료 및 비활성화 대응)
  workplaceId?: string;
  workplaceCode?: string;
  siteName?: string;
  businessType?: string;
  representative?: string;
  managerName?: string;
  managerPhone?: string;

  status?: 'active' | 'paused' | 'closed';
  statusLabel?: '운영중' | '점검중지' | '운영종료';

  openedAt?: string;
  /** 월별점검표 관리 시작 연월 (YYYY-MM). 기존 사업장은 미설정 시 연간 전체. */
  monthlyChecklistStartMonth?: string;
  closedAt?: string;
  /**
   * 해당 사업장이 운영대상으로 포함되는 마지막 회계연도.
   * 예: 2026이면 2026년 과거자료에는 포함하되 2027년부터 신규 운영대상/집계에서 제외.
   * closedAt이 있으면 일반적으로 그 연도를 자동 사용하지만, 연도 단위 운영정책을 명시해야 할 때 사용합니다.
   */
  operationalThroughYear?: number;
  closeReason?: string;
  pauseReason?: string;
  resumedAt?: string;
  pausedAt?: string;

  createdAt?: string;
  updatedAt?: string;
  createdBy?: string;
  updatedBy?: string;

  isActive?: boolean;
  isDeleted?: boolean;
  memo?: string;

  // 자체점검용 결재선 연계 정보
  selfInspectionGeneralManagerUid?: string; // 자체점검 안전보건총괄책임자 UID
}

/**
 * 체크리스트 단일 문항 상세 구조정의
 */
export interface ChecklistItem {
  id: string;               // 문항 고유 ID (예: "C1")
  itemId?: string;
  itemText?: string;
  title?: string;
  itemNumber?: number;
  division: string;         // 대분류 (예: "안전보건관리체계")
  subDivision: string;      // 중분류 (예: "안전보건계획")
  detailDivision?: string;  // 소분류 (예: "안전보건 목표 달성률 관리")
  question: string;         // 평가 항목 세부 내용
  criteria: string;         // 평가기준 (작은 글씨로 표현될 가이드)
  maxScore: number;         // 배점 한도 (예: 4점)
  scoreOptions: {           // 등급별 점수 배정 기준
    우수: number;
    보통: number;
    미흡: number;
  };
  selectedAnswer: '우수' | '보통' | '미흡' | null; // 사용자 선택 등급
  comment: string;          // 평가의견
  requirement: string;      // 개선요청사항
  improvementPhoto?: string; // 현장 개선요청 사진 (Base64)
  riskControlPhotos?: {
    photoId: string;
    id?: string;
    fileName: string;
    imageData?: string;      // 압축된 Base64 이미지 데이터 (구글 드라이브 업로드 시 불필요)
    caption?: string;       // 현장 부가 설명
    uploadedAt: string;     // 등록 일시 (ISO string)
    uploadedBy?: string;    // 업로드 주체 명칭/이메일
    localOnly?: boolean;
    syncStatus?: string;
    imageHash?: string;
    sizeBytes?: number;
    provider?: string;      // 업로드 제공자 ('google_drive')
    driveFileId?: string;   // 구글 드라이브 파일 ID
    webViewLink?: string;   // 구글 드라이브 웹 뷰 주소
    proxyUrl?: string;
    mimeType?: string;
    photoType?: string;
    itemId?: string;
    checklistItemId?: string;
    originalItemId?: string;
    linkedItemId?: string;
    inspectionId?: string;
    ownerType?: string;
    actionId?: string;
    improvementActionId?: string;
  }[];
  no?: number;              // CSV/표시용 가상 순번 일련부
  required?: boolean;       // 수검 필수 필수지정 유무
  useYn?: boolean;          // 현재 문항 활성화 여부
  displayNo?: number;
  questionNo?: number;
  sortOrder?: number;
  order?: number;
  targetIndustries?: string[]; // 해당 평가문항 대상 업종 목록 (레미콘, 아스콘 등)
  deletedPhotoKeys?: string[]; // 해당 항목에서 삭제 처리된 사진들 고유 키 목록
}

/**
 * 재해 강점 감점 설정정보
 */
export interface AccidentDeduction {
  days4PaidLeaveCount: number;    // 휴업재해 4일 이상 건수 (점수 직접 입력 호환)
  days30PaidLeaveCount: number;   // 휴업재해 30일 이상 건수 (점수 직접 입력 호환)
  majorAccidentExist: boolean;    // 중대재해 발생 여부 (발생시: -30점)
  majorAccidentDeductionScore?: number; // 중대재해 감점 직접 입력 점수 (음수 가능)
}

/**
 * 안전보건직책자 가점 설정 및 취득 자격증 정보 구조 정의
 */
export interface OfficerBonus {
  generalManagerBonus: number;     // 안전보건총괄책임자 가점 (0 또는 5)
  generalManagerCert: string;      // 안전보건총괄책임자 자격증명 직접 입력
  safetyManagerBonus: number;      // 안전보건관리담당자 가점 (0 또는 5)
  safetyManagerCert: string;       // 안전보건관리담당자 자격증명 직접 입력
  supervisorBonus: number;         // 관리감독자 가점 (0 또는 5)
  supervisorCert: string;          // 관리감독자 자격증명 직접 입력
}

/**
 * 설비현황 단일 항목 구조 정의
 */
export interface EquipmentItem {
  name: string;                   // 설비명 (예: "사이로", "경사 B/C")
  category: '일반 기계기구' | '안전검사 대상 기계·기구';
  specUnit: 'ton' | 'm' | '㎥' | '㎥/hr'; // 규격 단위
  specValue: string;              // 사양 수치
  quantity: string;               // 수량
  validUntil: string;             // 검사유효기간 (YYYY-MM-DD)
}

/**
 * 안전보건 담당자 정보 구조 정의
 */
export interface SafetyOfficer {
  role: string;                   // 담당 역할 (예: "소방안전관리자")
  name: string;                   // 성명
  appointedDate: string;          // 선임일 (YYYY-MM-DD)
  trainedDate: string;            // 교육수료일 (YYYY-MM-DD)
}

/**
 * 근무 인원 현황 구조 정의
 */
export interface WorkerStatus {
  category: '상시근로자' | 'MT운송사업자' | 'W/L' | '굴삭기' | '덤프' | '천공기' | '경비/미화' | '급식소' | '물차' | '기타' | string;
  companyName: string;            // 소속업체명
  count: string;                  // 인원수
}

/**
 * 위험성평가 인증 현황 구조 정의
 */
export interface RiskAssessment {
  acquiredDate: string;           // 취득일 (YYYY-MM-DD)
  expiryDate: string;             // 만료일 (YYYY-MM-DD)
  afterReviewDate: string;        // 사후심사일 (YYYY-MM-DD)
  score: string;                  // 점수 (예: "95" 또는 "95점")
}

/**
 * 간소화 예산관리 항목 코드 및 타입 정의
 */
export type BudgetItemCode = 
  | 'facilityRepair'                // 설비보수
  | 'safetySupplies'                // 안전용품
  | 'fees'                          // 수수료
  | 'education'                     // 교육
  | 'workEnvironmentMeasurement'   // 작업환경측정
  | 'specialHealthExamination';     // 특수건강검진

/**
 * 예산 계획 수립 단일 항목 정보
 */
export interface BudgetPlanItem {
  itemCode: BudgetItemCode | string;
  itemName: string;
  previousYearJanToSepActual: number;
  previousYearQ4Estimate: Record<string, number | null>; // "10", "11", "12"
  monthlyPlan: Record<string, number | null>;           // "01" ~ "12"
  budgetBasis: string;
}

/**
 * 예산 실적 관리 단일 항목 정보
 */
export interface BudgetActualItem {
  itemCode: BudgetItemCode | string;
  monthlyActual: Record<string, number | null>;         // "01" ~ "12"
}

/**
 * 특정 연도의 예산 정보 (계획 + 실적)
 */
export interface YearlyBudget {
  unit: 'KRW_THOUSAND' | 'KRW';
  plan: {
    items: BudgetPlanItem[];
    updatedAt: string | null;
    updatedByAccountId: string;
  };
  actual: {
    items: BudgetActualItem[];
    updatedAt: string | null;
    updatedByAccountId: string;
  };
}

/**
 * 간소화 예산관리 최상위 구조 정의
 */
export interface BudgetManagement {
  schemaVersion: number;
  years: Record<string, YearlyBudget>; // Key: "2026", "2025" 등 연도
}

/**
 * 사업장현황 전체 정보 구조 정의
 */
export interface WorkplaceStatus {
  budgetManagement?: BudgetManagement; // 간소화 예산관리 데이터
  equipments: EquipmentItem[];
  generalManager: {               // 안전보건총괄책임자
    name: string;
    appointedDate: string;
    trainedDate: string;
  };
  safetyManager: {                // 안전보건관리담당자
    name: string;
    appointedDate: string;
    trainedDate: string;
  };
  riskAssessor: {                 // 위험성평가담당자 (최대 2명분 입력)
    name1: string;
    trainedDate1: string;
    name2: string;
    trainedDate2: string;
  };
  supervisor: {                   // 관리감독자
    name: string;
    appointedDate: string;
    trainedDate: string;
  };
  otherOfficers: SafetyOfficer[]; // 기타 전용안전관리인력
  workers: WorkerStatus[];        // 근무인원현황
  riskAssessment?: RiskAssessment; // 4. 위험성평가 인증 현황

  // 상주 인원 세부 표준 필드 (신규 추가 및 하위 호환)
  excavatorCompanyName?: string;
  excavatorWorkerCount?: number;
  dumpTruckCompanyName?: string;
  dumpTruckWorkerCount?: number;
  drillingMachineCompanyName?: string;
  drillingMachineWorkerCount?: number;
  regularWorkerCompanyName?: string;
  regularWorkerCount?: number;
  mtTransportCompanyName?: string;
  mtTransportWorkerCount?: number;
  wheelLoaderCompanyName?: string;
  wheelLoaderWorkerCount?: number;
  securityCleaningCompanyName?: string;
  securityCleaningWorkerCount?: number;
  maintenanceCleaningCompanyName?: string; // 레거시 호환 필드
  maintenanceCleaningWorkerCount?: number; // 레거시 호환 필드
  cafeteriaCompanyName?: string;
  cafeteriaWorkerCount?: number;
  waterTruckCompanyName?: string;
  waterTruckWorkerCount?: number;
  otherCompanyName?: string;
  otherWorkerCount?: number;
  totalResidentWorkerCount?: number;

  // 재해사고 전용 지정 결재자 정보
  reviewerUserId?: string | null;
  reviewerUserName?: string | null;
  reviewerUserPosition?: string | null;
  approverUserId?: string | null;
  approverUserName?: string | null;
  approverUserPosition?: string | null;

  // 재해사고 5단계 순차결재선 전용 지정 정보
  accidentApprovalRoute?: {
    siteSafetyManagerUid: string;
    siteSafetyManagerName: string;
    siteGeneralSafetyManagerUid: string;
    siteGeneralSafetyManagerName: string;
    safetyImprovementStaffUid: string;
    safetyImprovementStaffName: string;
    safetyImprovementTeamLeaderUid: string;
    safetyImprovementTeamLeaderName: string;
    responsibleExecutiveUid?: string;
    responsibleExecutiveName?: string;
  } | null;

  // 파이어베이스 동기화 메타 데이터
  siteId?: string;                // 사업장 ID
  siteName?: string;              // 사업장 명칭
  createdAt?: string;             // 작성 시간
  updatedAt?: string;             // 수정 시간
  createdBy?: string;             // 등록 담당인 아이디
  updatedBy?: string;             // 최종 수정자 로그인 아이디

  // 달성률 기반 표준 점수 및 등급 스냅샷 필드
  year?: number;
  quarterKey?: string;
  grade?: string;
  inspectionPlanId?: string;
  finalized?: boolean;
  isCompleted?: boolean;
  templateMaxScore?: number;
  excludedMaxScore?: number;
  applicableMaxScore?: number;
  earnedScore?: number;
  normalizedScore?: number;
  achievementRate?: number;
  scoreBasedGrade?: string;
  finalGrade?: string;
  criticalFindingCount?: number;
  unresolvedCriticalFindingCount?: number;
  criticalOverrideApplied?: boolean;
  criticalOverrideReason?: string | null;
  gradePolicyVersion?: string;
  gradePolicySnapshot?: any;
  templateId?: string;
  templateVersion?: string;
}

/**
 * 점검 완료 후 사후 수정 모드
 */
export type PostEditMode = 'photoOnly' | 'attachmentOnly' | 'minorCorrection' | 'majorRevision';

export type CompletedRecordChangeType =
  | 'none'
  | 'photoOnly'
  | 'attachmentOnly'
  | 'minorCorrection'
  | 'majorRevision';

/**
 * 개정 이력 스냅샷 인터페이스
 */
export interface RevisionHistoryEntry {
  revisionId: string;
  revisionNumber: number;
  signedRevisionNumber?: number;
  snapshotType: 'beforeMajorRevision' | 'finalizedVersion' | 'initialVersion';
  originalData: Partial<InspectionRecord>;
  originalSignatures?: InspectionSignatures;
  originalApprovalStatus?: string;
  originalCompletedAt?: string;
  reason: string;
  preservedAt: string;
  preservedByUid: string;
  preservedByName: string;
}

/**
 * 점검 완료 후 사후 수정 감사 이력 (Audit Log)
 */
export interface PostCompletionEditEntry {
  id: string;
  action:
    | 'photo_added'
    | 'attachment_added'
    | 'minor_correction'
    | 'core_content_edited'
    | 'postCompletionPhotoAdded'
    | 'postCompletionAttachmentAdded'
    | 'minorCorrectionApplied'
    | 'majorRevisionStarted'
    | 'reapprovalRequested'
    | 'reapprovalCompleted';
  editMode?: PostEditMode;
  editedAt: string;
  editedByUid: string;
  editedByName: string;
  photoCount?: number;
  reason: string;
  signaturesPreserved: boolean;
  changedFields?: string[];
  previousRevisionNumber?: number;
  nextRevisionNumber?: number;
}

/**
 * 전자서명 상세 데이터 구조 정의
 */
export interface SignatureData {
  signerName: string;             // 서명자 이름
  signatureImage: string;         // 서명 이미지 (Base64 PNG 데이터 URI)
  signedAt: string;               // 서명 일시 (YYYY-MM-DD HH:mm:ss)
  signatureData?: string;
  signatureDataUrl?: string;
  signatureUrl?: string;
  signerPosition?: string;
  signerUid?: string;
  status?: string;
  roleCode?: string;
  roleLabel?: string;
}

/**
 * 전체 6개 결재 직책을 아우르는 서명 데이터 세트
 */
export interface InspectionSignatures {
  inspectorSecondary?: SignatureData;  // 점검자(부)
  inspectorPrimary?: SignatureData;    // 점검자(정)
  inspectorTeamLeader?: SignatureData;  // 안전보건팀장
  auditedSupervisor?: SignatureData;    // 관리감독자
  auditedSafetyOfficer?: SignatureData; // 안전보건관리담당자
  auditedGeneralManager?: SignatureData; // 안전보건총괄책임자
  [key: string]: SignatureData | undefined; // 하위 호환 별칭 키 지원
}

/**
 * 점검 기록(스냅샷 포함) 전체 구조정의
 */
export interface InspectionRecord {
  id: string;                     // 점검 고유 ID (UUID 또는 임의문자)
  workplaceId: string;            // 사업장 ID
  workplaceName: string;          // 사업장명 (중복 저장)
  date: string;                   // 점검일자 (YYYY-MM-DD)
  quarter: string;                // 평가분기 (예: "2026년 2분기")
  status: '작성중' | '완료' | '반려'; // 진행상태
  
  // 점검자 구성
  inspectorTeamLeader: string;    // 안전보건팀장명
  inspectorPrimary: string;       // 점검자(정)
  inspectorSecondary: string;     // 점검자(부)
  
  // 수검자 구성
  auditedGeneralManager: string;  // 안전보건총괄책임자
  auditedSafetyOfficer: string;   // 안전보건관리담당자
  auditedSupervisor: string;      // 관리감독자
  
  // 평가 항목
  items: ChecklistItem[];         // 개별 문항 점검 내역 목록
  
  // 감점 항목
  deduction: AccidentDeduction;  // 재해 감점
  
  // 가점 항목
  officerBonus?: OfficerBonus;   // 안전보건직책자 가점
  officerBonusScore?: number;    // 안전보건직책자 가점 총액 (최대 15점)
  
  // 사진 첨부 (Base64 데이터 URL 또는 이미지 링크 배열)
  photos: string[];               // 점검 사진
  
  // 점수 통계
  itemScore: number;             // 체크리스트 점수 합계 (최대 400점)
  deductionScore: number;        // 재해 감점 총액 (최대 60점 이상 감점 가능)
  finalScore: number;            // 최종 산출 점수 (체크리스트 - 감점)
  finalGrade: string;            // 최종 산출 등급 (우수/보통/미흡)
  
  // 기타 요약 사항
  generalRequirement: string;    // 전체 주요 개선 요구사항 요약
  
  // 사업장현황 데이터 추가
  workplaceStatus?: WorkplaceStatus;  // 사업장현황 탭 자료 구조
  
  // 전자서명
  signatures?: InspectionSignatures;   // 6종 서명 데이터 세트

  // 가점/감점 통합 포함 여부 설정 (문항관리 템플릿 설정 연동)
  useOfficerBonus?: boolean;
  useDisasterDeduction?: boolean;

  // 문항 버전관리 및 스냅샷 필드
  inspectionYear?: number;
  inspectionQuarter?: number;
  questionSetVersionId?: string;
  questionSetVersion?: number;
  questionSetVersionName?: string;
  questionSnapshot?: InspectionQuestionSnapshot[];

  // 정밀 계산 스냅샷 보존 필드
  calculatedScore?: number;
  maximumScore?: number;
  additionalScore?: number;
  scoreCalculatedAt?: string;

  // 정정본(Correction) 및 완료 후 사후 편집 이력(Audit Log) 관련 메타 정보
  isCorrected?: boolean;
  correctionReason?: string;
  correctedAt?: string;
  correctedBy?: string;
  originalInspectionId?: string;
  postCompletionEditHistory?: PostCompletionEditEntry[];

  // 개정 버전 및 완료 잠금 관련 구조 필드
  revisionNumber?: number;
  signedRevisionNumber?: number;
  revisionStatus?: 'draft' | 'pending' | 'reapprovalRequired' | 'finalized';
  isLocked?: boolean;
  completedAt?: string;
  finalizedAt?: string;
  submittedAt?: string;
  approvalStatus?: string;
  revisions?: RevisionHistoryEntry[];

  // 마이그레이션 메타 데이터
  migrationStatus?: {
    questionSnapshotMigrated: boolean;
    migratedAt?: string;
    migratedFrom?: string;
  };

  // 진척 계산 수집 정보 및 메타
  completedCount?: number;
  unenteredCount?: number;
  totalCount?: number;
  maxPossibleScore?: number;
  isDraft?: boolean;
  isSynced?: boolean;

  // 백업 및 무결성 보장을 위한 템플릿 별도 스냅샷 세트와 answers 맵 어드민 규선
  checklistSnapshot?: SnapshotItem[];

  // 진단 및 달성률 기반 정밀 점수/등급 필드
  year?: number;
  quarterKey?: string;
  grade?: string;
  inspectionPlanId?: string;
  finalized?: boolean;
  isCompleted?: boolean;
  templateMaxScore?: number;
  excludedMaxScore?: number;
  applicableMaxScore?: number;
  earnedScore?: number;
  normalizedScore?: number;
  achievementRate?: number;
  scoreBasedGrade?: string;
  criticalFindingCount?: number;
  unresolvedCriticalFindingCount?: number;
  criticalOverrideApplied?: boolean;
  criticalOverrideReason?: string | null;
  gradePolicyVersion?: string;
  gradePolicySnapshot?: any;
  answers?: Record<string, AnswerItemDetail>;
  isLightweight?: boolean;
  hasFullData?: boolean;
  __isLightweight?: boolean;
  __source?: string;

  // 메타 정보공유 (Firestore 양방향 동조화용)
  createdAt?: string;             // 생성 일시 (ISO String)
  updatedAt?: string;             // 수정 일시 (ISO String)
  createdBy?: string;             // 최초 작성자 ID
  updatedBy?: string;             // 최근 수정자 ID
  siteId?: string;                // 대상 사업장 아이디
  siteName?: string;              // 대상 사업장명

  deletedPhotoKeys?: string[];
  deletedPhotoItemLinks?: {
    itemId: string;
    photoKey: string;
    deletedAt: string;
  }[];
  unlinkedPhotos?: any[];
  __isSummary?: boolean;
}

/**
 * @interface InspectionSummary
 * @description 점검 목록 및 대시보드 표시를 위한 경량화된 점검 요약본 모델입니다.
 *              Firestore 'inspection_summaries/{inspectionId}' 컬렉션에 저장되며
 *              items, answers, questionSnapshot, photos, signatures 등 대용량 데이터를 일체 제외합니다.
 */
export interface InspectionSummary {
  id: string;                      // 점검 ID (inspections/{id}와 동일)
  inspectionId: string;            // 점검 ID 별칭
  workplaceId: string;             // 사업장 고유 ID
  workplaceName: string;           // 사업장 명칭
  date: string;                    // 점검일자 (YYYY-MM-DD)
  inspectionDate?: string;         // 점검일자 하위 호환 필드
  quarter: string;                 // 평가분기 (예: "2026년 2분기")
  status: '작성중' | '완료' | '반려'; // 진행상태
  
  // 점검자 및 수검자 대표 성명
  inspectorPrimary?: string;
  inspectorSecondary?: string;
  inspectorTeamLeader?: string;
  auditedGeneralManager?: string;
  auditedSafetyOfficer?: string;
  auditedSupervisor?: string;
  
  // 점수 및 등급 정보 (권위 있는 확정 점수)
  scoreReliable?: boolean;         // 점수 신뢰성 플래그 (true: 확정된 점수, false: 레거시/불완전으로 재확인 필요)
  itemScore?: number;
  deductionScore?: number;
  officerBonusScore?: number;
  finalScore?: number;
  finalGrade?: string;             // 'excellent' | 'normal' | 'poor' | 'notInspected' | 'excluded'
  gradeLabel?: string;             // '우수' | '보통' | '미흡' | '미점검' | '점검 제외'
  scoreGrade?: string;             // 점수 기준 등급 (강등 전 원등급)
  normalizedScore?: number | null; // 100점 환산점수 (0점도 유효)
  achievementRate?: number | null;
  applicableMaxScore?: number;
  earnedScore?: number;
  templateMaxScore?: number;
  excludedMaxScore?: number;
  
  // 문항 및 지적 통계
  totalCount?: number;
  completedCount?: number;
  unenteredCount?: number;
  normalDeficienciesCount?: number; // 미흡/보통 발생 건수
  criticalFindingCount?: number;    // 고위험/중대위험 총 건수
  unresolvedCriticalCount?: number; // 미조치 고위험 건수
  poorItemCount?: number;           // 미흡 문항 수
  normalItemCount?: number;         // 보통 문항 수
  finalGradeReason?: string | null;// 강등 사유 또는 등급 사유

  // 대시보드 통계용 경량 집계 (전체 items 복제 금지, 1KB 미만)
  categoryScores?: {
    safetyManagementSystem?: { earned: number; max: number; rate: number | null };
    hazardIdentificationAndControl?: { earned: number; max: number; rate: number | null };
    safetyPolicyEvaluation?: { earned: number; max: number; rate: number | null };
    [key: string]: { earned: number; max: number; rate: number | null } | undefined;
  };
  
  // 긴급 개선요망 TOP 5 중점 지적 항목 및 결함 집계 (최소 필수 메타데이터만, photos/answers/comment 복제 금지)
  urgentFindings?: Array<{
    id: string;
    question: string;
    division: string;
    count?: number;
  }>;
  defectFindings?: Array<{
    questionId: string;
    questionTitle?: string;
    question?: string;
    division?: string;
    severity?: string;
    count?: number;
  }>;

  // 메타데이터
  createdAt?: string;
  updatedAt?: string;
  completedAt?: string | null;
  finalizedAt?: string | null;
  createdBy?: string;
  updatedBy?: string;
  siteId?: string;
  siteName?: string;
  isSynced?: boolean;
  __isSummary?: boolean;
  __isLightweight?: boolean;
}

/**
 * 점검기록 보존을 위한 체크리스트 문항 스냅샷 모델
 */
export interface SnapshotItem {
  questionId: string;
  majorCategory: string;
  middleCategory: string;
  smallCategory?: string;
  order: number;
  title: string;
  description: string;
  scoreGood: number;
  scoreNormal: number;
  scoreBad: number;
  majorCategoryId?: string;
  middleCategoryId?: string;
  smallCategoryId?: string;
  majorOrder?: number;
  middleOrder?: number;
  smallOrder?: number;
  displayNo?: number;
  questionNo?: number;
  sortOrder?: number;
}

/**
 * 점검기록 내 질문 고유 ID별 세부 답변 모델
 */
export interface AnswerItemDetail {
  selectedGrade: 'good' | 'normal' | 'bad' | null;
  score: number;
  auditOpinion: string;
  actionRequired: string;
  attachments?: string[];
  updatedAt?: string;
}

/**
 * 사용자 역할 유형 정의
 */
export type UserRole = 'admin' | 'site' | 'viewer' | 'inspector';

/**
 * 재해사고 결재전용 역할 코드
 */
export type IncidentApprovalRoleCode =
  | 'SITE_INCIDENT_REVIEWER'   // 발신부서 1단계: 사업장 사고 검토자 (안전보건관리담당자)
  | 'SITE_INCIDENT_APPROVER'   // 발신부서 2단계: 사업장 사고 승인자 (안전보건총괄책임자)
  | 'HQ_INCIDENT_RECEIVER'     // 수신부서 3단계: 본사 사고 수신/담당자 (안전보건팀 담당자)
  | 'HQ_SAFETY_MANAGER'        // 수신부서 4단계: 본사 안전 팀장 (안전보건팀장)
  | 'HQ_EXECUTIVE_APPROVER';   // 수신부서 5단계: 본사 임원 (담당임원)

/**
 * 재해사고 결재권자 할당 구조 정의
 */
export interface IncidentApprovalAssignment {
  roles: IncidentApprovalRoleCode[];
  scope: 'workplace' | 'headquarter' | 'all';
  workplaceId?: string | null;
  workplaceName?: string | null;
  isPrimary?: boolean;
  startDate?: string | null;
  endDate?: string | null;
  isActive?: boolean;
}

/**
 * 사용자 계정 정보 구조 정의
 */
export interface UserAccount {
  id: string;                     // 사용자 로그인 ID
  accountId?: string;             // 사용자 로그인 계정 ID (예: user013)
  loginId?: string;               // 로그인 ID 필드 추가 (admin1 등 세션 교정 대응)
  password?: string;              // 비밀번호 (마스킹 및 평문/해시 호환 구조, 선택형으로 수정)
  role: UserRole;                 // 역할 구분 ('admin' | 'site' | 'viewer' | 'inspector')
  siteName: string | null;        // 소속 사업장명 (admin은 null)
  siteId?: string | null;         // 소속 사업장 코드 ID
  permissions: string[];          // 권한 목록 (all 또는 특정 권한 목록)
  permission?: string;            // 사용자 개별 허가 상태 문자열 (legacy 대응)
  isActive: boolean;              // 계정 활성화 상태
  lastLogin?: string;             // 최근 로그인 성공 타임스탬프 (YYYY-MM-DD HH:mm:ss)
  isAdmin?: boolean;
  approved?: boolean;
  canSave?: boolean;
  email?: string;
  name?: string;
  displayName?: string;
  workplaceId?: string;           // 사업장 식별코드 ID
  workplaceName?: string;         // 사업장 이름
  canonicalWorkplaceId?: string | null; // 사업장 표준 정규화 번호 ID (예: '24', '1')
  scope?: 'all' | 'workplace';    // 권한 권장 범위 (all | workplace)
  position?: string;              // 사용자 직책/직급 필드 추가
  department?: string;            // 사용자 부서명
  dept?: string;                  // 사용자 부서명 별칭
  duty?: string;                  // 사용자 담당 업무/직무
  isPrimary?: boolean;            // 주 결재 담당자 여부

  // Google Auth 연결 필드
  googleEmail?: string;
  authEmail?: string;
  authUid?: string;
  linkedUid?: string;
  authProvider?: string;
  connectionStatus?: 'linked' | 'pending' | 'unlinked' | 'error' | string;
  googleLinkStatus?: 'linked' | 'pending' | 'unlinked' | 'error' | string;
  linkedAt?: string;
  lastLoginAt?: string;
  canCloudSync?: boolean;

  // 사업장 계정 업무상 담당 역할 ('generalManager' | 'safetyHealthManager' | 'supervisor' | 'riskAssessmentManager' | 'generalUser')
  safetyDutyRole?: SafetyDutyRole;
  safetyDutyRoleHistory?: Array<{
    previousRole: SafetyDutyRole;
    newRole: SafetyDutyRole;
    updatedByUid: string;
    updatedByName: string;
    updatedAt: string;
    source?: string;
    importFileName?: string;
  }>;

  // 자체점검 결재 권한 역할 구분 (inspector: 점검자, general_manager: 안전보건총괄책임자)
  selfInspectionApprovalRole?: 'inspector' | 'general_manager' | null;

  // 재해사고 전용 지정 결재 권한 할당 정보
  incidentApprovalAssignment?: IncidentApprovalAssignment;
  incidentApprovalAssignments?: IncidentApprovalAssignment[];
}

export type ImprovementStatus = '접수' | '조치중' | '조치완료' | '검토중' | '반려' | '최종완료' | '기한초과';

export interface ChecklistVersion {
  id: string;
  name: string;
  quarter: string;
  version: string;
  isActive: boolean;
  description: string;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
}

export interface ChecklistItemHistory {
  id: string;
  itemId: string;
  action: string;
  beforeSnapshot?: any;
  afterSnapshot?: any;
  timestamp?: string;
  actorId?: string;
}

export interface CurrentUser extends UserAccount {
  membershipOptions?: { siteId: string; siteName: string; role: 'generalManager' | 'safetyHealthManager' | 'supervisor' | 'riskAssessmentManager' | 'generalUser'; primary: boolean }[];
  activeMembershipSiteId?: string;
  primaryMembershipSiteId?: string;
  plantId?: string | null;
  region?: string | null;
  isApproved?: boolean;
  cloudAuthStatus?: 'ready' | 'anonymous' | 'reauth_required' | 'profile_missing';
}

export interface ImprovementAction {
  id: string;                       // 개선조치 고유 ID (예: "IMP_UUID")
  inspectionId: string;             // 점검기록 고유 ID (부모 점검기록 연결)
  itemId: string;                   // 평가항목 고유 ID
  workplaceName: string;            // 사업장명
  inspectionDate: string;           // 점검일자 (YYYY-MM-DD)
  quarter: string;                  // 평가점검분기 (예: "2026년 2분기")
  division: string;                 // 대분류
  subDivision: string;              // 소분류/중분류
  question: string;                 // 평가항목명
  selectedAnswer: '우수' | '보통' | '미흡' | null; // 평가결과
  requirement: string;              // 개선필요사항 (지적사항)
  inspector: string;                // 점검자 (정/부 성명 등)
  inspectionPhoto?: string;         // 점검 당초 첨부사진 (Base64 데이터 URL 또는 URL)
  inspectionPhotos?: string[];      // 점검 당시 다중 첨부사진 대응
  
  status: ImprovementStatus;        // 조치 상태 ('접수' | '조치중' | '조치완료' | '검토중' | '반려' | '최종완료' | '기한초과')
  
  department?: string;              // 담당부서
  assignee?: string;                // 조치담당자
  dueDate?: string;                 // 조치기한 (YYYY-MM-DD)
  remarks?: string;                 // 담당자 지정 비고
  
  actionContent?: string;           // 조치내용
  actionPhotos?: string[];          // 조치완료사진 (여러 장 첨부 가능, Base64 배열)
  completionPhotos?: any[];         // 조치완료사진 (Google Drive 메타데이터 객체 배열)
  afterPhotos?: any[];              // 레거시 조치완료사진 대응용
  actionCompletionPhotos?: any[];   // 레거시 대응용 완료사진 필드 1
  resultPhotos?: any[];             // 레거시 대응용 완료사진 필드 2
  completedPhotos?: any[];          // 레거시 대응용 완료사진 필드 3
  evidenceAfterPhotos?: any[];      // 레거시 대응용 완료사진 필드 4
  actionCompletedDate?: string;     // 조치완료일 (YYYY-MM-DD)
  actionUser?: string;              // 조치자 성명/ID
  
  reviewer?: string;                // 검토자 (최종 승인/반려 처리 관리자)
  reviewComment?: string;           // 검토의견 또는 반려사유
  finalCompletedDate?: string;      // 최종완료일 (YYYY-MM-DD)
  
  createdAt: string;                // 생성일시 (ISO String)
  updatedAt: string;                // 수정일시 (ISO String)
  createdBy: string;                // 최초 생성자 ID
  updatedBy: string;                // 최종 수정자 ID

  // 생성 사유 및 원천 추적 메타데이터
  creationReason?: 'poorEvaluation' | 'normalWithImprovementRequirement'; // 생성 사유 ('불량 판정' 또는 '보통 판정·개선요구사항 등록')
  evaluationLabel?: string;          // 평가 등급 표기문자 ('미흡', '보통', '양호' 등)
  sourceKey?: string;                // 원천 식별 키 (예: `${inspectionId}_${itemId}`)
  sourceType?: string;               // 원천 기록 종류 ('fieldChecklist' 등)
  sourceInspectionId?: string;       // 원천 점검기록 ID
  sourceChecklistItemId?: string;    // 원천 점검문항 ID
  checklistQuestion?: string;        // 원천 평가문항 질문 텍스트
  inspectionRequirementRemoved?: boolean; // 점검표 수정 시 개선요구 해제 여부 (조치 진행중 보존용)

  // 삭제 및 복원 관련 속성들
  isDeleted?: boolean;              // 소프트 삭제 플래그
  deletedAt?: string;               // 삭제 일시
  deletedBy?: string;               // 삭제자 아이디
  deleteReason?: string;            // 삭제 사유
  deleteType?: 'soft' | 'hard';     // 삭제 구분
  previousStatus?: ImprovementStatus; // 삭제 전 이전 상태 백업용
  restoredAt?: string;              // 복원 일시
  restoredBy?: string;              // 복원자 아이디
  restoreReason?: string;           // 복원 사유

  // 기한초과, 위험등급, 연장신청 고도화 추가 필드
  riskLevel?: 'low' | 'medium' | 'high' | 'critical'; // 위험성 평가 등급
  deadlineStatus?: 'within_due' | 'due_soon_7' | 'due_soon_3' | 'due_today' | 'overdue' | 'overdue_7' | 'completed'; // 기한 상태
  overdueDays?: number;             // 기한 경과 일수
  delayReason?: string;             // 조치 지연 사유
  delayReasonUpdatedAt?: string;    // 지연 사유 등록 일시
  delayReasonUpdatedBy?: string;    // 지연 사유 등록자
  originalDueDate?: string;         // 최초 조치 기한 (수정 전)
  latestApprovedDueDate?: string;   // 최종 승인된 연장 기한
  completedAt?: string;             // 조치 완료 처리 일시
  closedAt?: string;                // 최종 종결 일시
  approvedAt?: string;              // 최종 승인 일시
  approvedBy?: string;              // 최종 승인자
  // 파생 UI/통계용 상태 분리 필드 (영속 저장 시 제외)
  workflowStatus?: ImprovementStatus; // 영속 워크플로 상태 (기한 경과 여부와 분리)
  derivedOverdue?: boolean;         // 화면/통계용 파생 기한경과 여부 (dueDate 기준 실시간 산출)
  // 사업장 연결 고유 식별자 필드
  workplaceId?: string;             // 사업장 식별 코드 (예: "W24")
  canonicalWorkplaceId?: string;    // 표준 사업장 식별 코드 (예: "24", 권한 및 필터링 전용)
  canonicalWorkplaceName?: string;  // 표준 사업장 원본명 (예: "24 제24사업장")
  displayWorkplaceName?: string;    // 화면 표시용 정제명 (예: "제24사업장")
  businessId?: string;              // 사업장 비즈니스 식별자 (예: "W24")
  siteId?: string;                  // 사업장 사이트 식별자 (예: "W24")
  sourceInspectionType?: string;    // 원천 점검 유형
  isTestData?: boolean;             // 테스트 데이터 구분용 필드
  dataSource?: string;              // 테스트 데이터 소스 구분용 필드
}

/**
 * 인앱 수신함 및 알림 시스템 정보 모델
 */
export interface Notification {
  id: string;
  userId: string;                   // 수신 대상자 (이메일 혹은 'admin')
  type: 'info' | 'warning' | 'alert' | 'escalation'; // 알림 성격
  title: string;                    // 알림 제목
  message: string;                  // 알림 본문
  actionId?: string;                // 관련 개선조치 아이디
  isRead: boolean;                  // 읽음 여부
  createdAt: string;                // 알림 생성일시
  readAt?: string;                  // 알림 읽은일시
}

/**
 * 조치지연 고위험 자동 에스컬레이션 환경 설정 모델
 */
export interface EscalationSettings {
  id: string;                       // 'default' 고정 사용
  overdueDaysThreshold: number;     // 자동 에스컬레이션 기준 일수 (기본 7일)
  notifyEmails: string[];           // 통보할 본사 상위 관리자 이메일 목록
  isAutoEscalationEnabled: boolean; // 활성화 여부
  updatedAt: string;
  updatedBy: string;
}

/**
 * 개선조치 기한 변경 및 기한 연장 신청 프로세스 모델
 */
export interface DeadlineChangeRequest {
  id: string;
  actionId: string;                 // 개선조치 아이디
  workplaceName: string;            // 사업장 명칭
  question: string;                 // 지적 내용 요약
  originalDueDate: string;          // 기존 조치 기한
  requestedDueDate: string;         // 변경 요청한 조치 기한
  reason: string;                   // 기한 변경 신청 지연 사유
  status: 'pending' | 'approved' | 'rejected'; // 승인 처리 상태
  requestedBy: string;              // 신청자 ID (이메일)
  requestedAt: string;              // 신청 일시
  reviewedBy?: string;              // 승인/반려 처리한 관리자 ID
  reviewedAt?: string;              // 승인/반려 처리 일시
  reviewComment?: string;           // 승인/반려 검토 의견
}

/**
 * 개선조치 기한 알림, 지연변경 등 기행 감사 활동 트레일 로그 모델 (Audit Logs)
 */
export interface CorrectiveActionAuditLog {
  id: string;
  actionId: string;                 // 개선조치 아이디
  actorId: string;                  // 행위자 이메일/ID
  actorName: string;                // 행위자 이름/설명
  actionType: 'create' | 'update' | 'status_change' | 'due_date_change' | 'delay_reason' | 'escalate' | 'delete' | 'restore' | 'notification_sent'; // 작업 구분
  beforeState: any;                 // 변경 전 속성 값 스냅샷
  afterState: any;                  // 변경 후 속성 값 스냅샷
  createdAt: string;                // 로그 기록 일시
  changeSummary: string;            // 한 줄 요약 메세지
}

/**
 * 분기별 사업장 점검 계획 일정 구조 정의
 */
export interface InspectionSchedule {
  id: string;                     // 일정 고유 ID (예: "SCH_W1_2026Q3")
  quarter: string;                // 평가 분기 (예: "2026년 3분기")
  workplaceId: string;            // 대상 사업장 ID
  workplaceName: string;          // 대상 사업장명
  dueDate: string;                // 점검 예정일 (YYYY-MM-DD)
  inspectorName: string;          // 배정 점검자명
  status: '미예정' | '예정' | '진행중' | '임시저장' | '점검완료' | '미점검' | '점검 제외' | 'excluded' | '계획 취소' | 'cancelled'; // 점검 상태
  
  // 점검 제외 관련 상세 규격 필드
  exclusionReasonCode?: 'noApplicableQuestions' | 'noRelevantProcess' | 'noRelevantEquipment' | 'noRelevantWork' | 'shutdown' | 'inactive' | 'other';
  exclusionReason?: string;
  exclusionBasis?: string;
  excludedAt?: string;
  excludedByUid?: string;
  excludedByAccountId?: string;
  excludedByName?: string;
  reviewNextQuarter?: boolean;
  memo?: string;

  // 복원 및 해제 감사 필드
  exclusionReleasedAt?: string;
  exclusionReleasedByUid?: string;
  exclusionReleasedByName?: string;

  inspectionRecordId?: string;    // 최종 연결된 점검기록 ID
  linkedInspectionId?: string;    // 역방향 연동 점검기록 ID
  completedAt?: string;           // 점검 완료 일시
  createdAt: string;              // 생성 일시
  createdBy: string;              // 생성자 ID
  updatedAt: string;              // 수정 일시
  updatedBy: string;              // 수정자 ID
}

/**
 * 점검 계획 변경/제외 감사로그 구조 정의 (InspectionPlanAuditLog)
 */
export interface InspectionPlanAuditLog {
  id: string;
  action: 'inspectionExcluded' | 'inspectionExclusionReleased' | 'batchInspectionExcluded' | 'inspectionStatusChanged';
  inspectionPlanId: string;
  workplaceId: string;
  workplaceName: string;
  quarterKey: string;
  previousStatus: string;
  nextStatus: string;
  reason?: string;
  exclusionReasonCode?: string;
  exclusionBasis?: string;
  performedByUid: string;
  performedByName: string;
  performedAt: string;
}

/**
 * 평가문항 세트 버전 관리 구조 정의 (QuestionSetVersion)
 */
export interface QuestionSetVersion {
  id: string;
  version: number;
  versionName: string;
  status: 'draft' | 'active' | 'archived';
  effectiveFrom: string;
  effectiveTo?: string | null;
  createdAt: string;
  createdBy: string;
  changeReason: string;
  sourceFileName?: string;
  questions: QuestionDefinition[];
  quarter?: string;
  industry?: string;
  templateScope?: 'global' | 'quarter_industry';
}

/**
 * 단일 평가문항 상세 정의 (QuestionDefinition)
 */
export interface QuestionDefinition {
  itemId: string;
  categoryId: string;
  categoryName: string;
  subCategoryId?: string;
  subCategoryName?: string;
  questionText: string;
  evaluationCriteria?: string;
  excellentScore: number;
  normalScore: number;
  poorScore: number;
  displayOrder: number;
  isActive: boolean;
}

/**
 * 점검에 복사 고정되는 스냅샷 문항 구조 정의 (InspectionQuestionSnapshot)
 */
export interface InspectionQuestionSnapshot {
  itemId: string;
  categoryId: string;
  categoryName: string;
  subCategoryId?: string;
  subCategoryName?: string;
  questionText: string;
  evaluationCriteria?: string;

  excellentScore: number;
  normalScore: number;
  poorScore: number;
  displayOrder: number;

  evaluationResult?: 'excellent' | 'normal' | 'poor' | null;
  acquiredScore?: number;
  opinion?: string;
}

/**
 * 문항 변경 이력 감사 로그 구조 정의 (QuestionChangeLog)
 */
export interface QuestionChangeLog {
  id: string;
  questionSetVersionId: string;
  itemId?: string;
  action:
    | 'created'
    | 'updated'
    | 'deactivated'
    | 'reordered'
    | 'imported'
    | 'activated';

  before?: Record<string, unknown>;
  after?: Record<string, unknown>;

  changedAt: string;
  changedBy: string;
  changeReason: string;
}

export interface AccidentScenePhoto {
  proxyUrl?: string;
  id: string;
  accidentId: string;
  siteId: string;
  category: "accident_scene";
  driveFileId: string;
  driveFolderId?: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  width?: number;
  height?: number;
  description?: string;
  uploadedAt: string;
  uploadedByUid: string;
  uploadedByNameSnapshot?: string;
  isDeleted?: boolean;
  deletedAt?: string | null;
  deletedByUid?: string | null;
}

/**
 * 재해사고 결재 프로세스 단계 상태
 */
export type ApprovalStepStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "cancelled";

/**
 * 재해사고 결재 프로세스 개별 단계 구조 정의 (5단계 순차 결재 대응)
 */
export interface AccidentApprovalStep {
  id: string;
  department: "sending_department" | "receiving_department" | "originating_department";
  stepOrder: 1 | 2 | 3 | 4 | 5;
  role:
    | "site_safety_manager"
    | "site_general_safety_manager"
    | "safety_improvement_staff"
    | "safety_improvement_team_leader"
    | "responsible_executive";
  roleLabel: string;
  assignedUserUid: string;
  assignedUserNameSnapshot: string;
  assignedUserPositionSnapshot?: string;
  assignedUserDepartmentSnapshot?: string;
  status: "pending" | "approved" | "rejected" | "cancelled";
  signatureId?: string | null;
  signatureFileId?: string | null;
  signatureImageUrl?: string | null; // 서명 이미지 로컬 렌더링용 캐시 필드
  approvedAt?: string | null;
  approvedByUid?: string | null;
  approvalComment?: string | null;
  rejectedAt?: string | null;
  rejectedByUid?: string | null;
  rejectionReason?: string | null;

  // 로그인 계정 기반 전자확인·전자승인 및 SHA-256 무결성 필드
  approvalMethod?: "AUTHENTICATED_ACCOUNT" | "IMAGE_SIGNATURE";
  approverAccountId?: string | null;
  approverAuthUid?: string | null;
  approverName?: string | null;
  approverPosition?: string | null;
  approverDuty?: string | null;
  approverDepartment?: string | null;
  approverWorkplaceId?: string | null;
  approverWorkplaceName?: string | null;
  signedRecordHash?: string | null;
  verificationCode?: string | null;
  confirmationTextVersion?: string | null;

  // 하위 호환용 레거시 호환 필드들
  stepType?: "drafter" | "reviewer" | "approver";
  roleName?: string;
  assignedUserId?: string | null;
  assignedUserName?: string | null;
  assignedUserPosition?: string | null;
  approvedByNameSnapshot?: string | null;
  comment?: string | null;
}

/**
 * 재해사고 결재 통합 워크플로우 데이터 구조 정의 (5단계 순차 결재 대응)
 */
export interface AccidentApprovalData {
  workflowStatus:
    | "draft"
    | "pending_site_safety_manager"
    | "pending_site_general_safety_manager"
    | "pending_safety_improvement_staff"
    | "pending_safety_improvement_team_leader"
    | "pending_responsible_executive"
    | "approved"
    | "rejected"
    | "cancelled";
  currentStepOrder?: 1 | 2 | 3 | 4 | 5 | null;
  steps: AccidentApprovalStep[];
  submittedAt?: string | null;
  submittedByUid?: string | null;
  finalApprovedAt?: string | null;
  finalApprovedByUid?: string | null;
  approvalVersion: number;
  history?: AccidentApprovalData[];
}

/**
 * 재해사고 이력 기록 데이터 구조 정의
 */
export interface InjuryBodyPart {
  part: string;
  side?: "none" | "left" | "right" | "both";
  detail?: string;
}

export interface AccidentRecord {
  id: string;
  siteId: string;
  siteName?: string;

  victimType?:
    | "employee"
    | "daily_worker"
    | "mt_transport_operator"
    | "contractor_employee";

  victimDepartment?: string;
  victimPosition?: string;
  victimName?: string;

  hireDate?: string | null;
  victimHireDate?: string | null;
  birthDate?: string | null;

  accidentDate: string;
  accidentTime?: string | null;
  accidentLocation?: string;

  seriousAccidentStatus?:
    | "no"
    | "yes"
    | "under_review";

  absenceType?:
    | "none"
    | "lost_time"
    | "lost_time_30_plus"
    | "fatal"
    | "under_review";

  lostWorkDays?: number | null;

  injuryBodyParts?: InjuryBodyPart[];

  injuryClassifications?: string[];
  injuryClassificationOther?: string;

  primaryAccidentType?: string;
  secondaryAccidentTypes?: string[];
  accidentTypeOther?: string;

  harmfulObject?: string;
  causalObject?: string;

  accidentDescription?: string;
  recurrencePreventionMeasures?: string;

  status?:
    | "draft"
    | "registered"
    | "under_review"
    | "closed";

  createdAt?: string;
  createdBy?: string;
  createdByUid?: string;
  updatedAt?: string;
  updatedBy?: string;
  updatedByUid?: string;

  // 레거시 감점 및 필드 대응용 선택적 선언
  accidentType?: string; // 끼임, 추락, 감전 등
  severity?: "minor" | "lostTime" | "serious" | "fatal"; // 경미, 휴업, 중대, 사망
  equipmentId?: string;
  equipmentName?: string;
  hazardType?: string;
  summary?: string;
  injuryDescription?: string;
  relatedInspectionId?: string;
  relatedItemIds?: string[];
  victimBirthdate?: string;
  injuryTypes?: string[];
  isDeleted?: boolean;
  accidentScenePhotos?: AccidentScenePhoto[];
  migrationStatus?: {
    injuryFieldsMigrated: boolean;
    victimTypeMigrated: boolean;
    accidentTypeMigrated: boolean;
    migratedAt?: string;
  };
  approval?: AccidentApprovalData;
  correction?: {
    originalAccidentId: string;
    correctionVersion: number;
    correctionReason: string;
    correctedAt: string;
    correctedByUid: string;
  };
  isTestData?: boolean;             // 테스트 데이터 구분용 필드
  dataSource?: string;              // 테스트 데이터 소스 구분용 필드
}

/**
 * 경영진 위험지수 산출 가중치 정보 구조 정의
 */
export interface ExecutiveRiskWeights {
  highRiskOpenWeight: number; // 고위험 미조치 건수 (기본 25%)
  overdueWeight: number;      // 기한초과 건수 (기본 20%)
  repeatDeficiencyWeight: number; // 반복미흡률 (기본 15%)
  inspectionScoreWeight: number;  // 점검점수 (기본 15%)
  completionRateWeight: number;   // 조치 완료율 (기본 10%)
  accidentWeight: number;         // 사고 발생 (기본 10%)
  actionDurationWeight: number;   // 평균 조치 소요일 (기본 5%)
}

/**
 * 사업장별 경영진 위험지수 및 등급 구조 정의
 */
export interface ExecutiveRiskScore {
  siteId: string;
  siteName: string;
  highRiskOpenScore: number;
  overdueScore: number;
  repeatDeficiencyScore: number;
  inspectionScoreRisk: number;
  completionRateRisk: number;
  accidentScore: number;
  actionDurationScore: number;
  totalRiskScore: number;
  riskLevel: "low" | "medium" | "high" | "critical";
}

/**
 * 법정검사 및 교육 첨부파일 메타데이터 규격
 */
export interface LegalDocumentAttachment {
  id: string;
  fileName: string;
  fileUrl: string;
  storagePath?: string;
  mimeType?: string;
  fileSize?: number;
  fileType?: string;
  documentType:
    | "inspection_certificate"
    | "inspection_report"
    | "training_certificate"
    | "training_material"
    | "other";
  issueDate?: string;
  expiryDate?: string;
  uploadedAt: string;
  uploadedBy: string;
}

/**
 * 안전검사 및 법정검사 대상설비 관리 모델
 */
export interface LegalInspectionAsset {
  id: string;
  siteId: string;
  equipmentId?: string;
  equipmentCategory: string;
  equipmentName: string;
  equipmentNumber?: string;
  installationLocation?: string;
  inspectionType: string;
  lastInspectionDate?: string | null;
  nextInspectionDate?: string | null;
  inspectionCycleValue?: number | null;
  inspectionCycleUnit?: "day" | "month" | "year";
  inspectionStatus:
    | "not_registered"
    | "valid"
    | "due_90"
    | "due_60"
    | "due_30"
    | "due_7"
    | "due_today"
    | "expired"
    | "not_performed"
    | "not_applicable";
  inspectionResult?: "pass" | "conditional" | "fail" | "pending";
  inspectionAgency?: string;
  certificateNumber?: string;
  remarks?: string;
  responsibleUserId?: string;
  responsibleUserName?: string;
  attachments?: LegalDocumentAttachment[];
  createdAt: string;
  createdBy: string;
  createdByUid?: string;
  updatedAt: string;
  updatedBy: string;
  updatedByUid?: string;
  deletedAt?: string | null;
  deletedBy?: string | null;
}

/**
 * 법정교육 및 자격교육 대상자 현황 모델
 */
export interface LegalTrainingRecord {
  id: string;
  siteId: string;
  trainingType: string;
  trainingName: string;
  targetUserId?: string;
  targetName: string;
  department?: string;
  position?: string;
  completionDate?: string | null;
  nextTrainingDate?: string | null;
  trainingCycleValue?: number | null;
  trainingCycleUnit?: "day" | "month" | "year";
  trainingHours?: number | null;
  trainingInstitution?: string;
  certificateNumber?: string;
  trainingStatus:
    | "not_registered"
    | "valid"
    | "due_90"
    | "due_60"
    | "due_30"
    | "due_7"
    | "due_today"
    | "expired"
    | "not_completed"
    | "not_applicable";
  attachments?: LegalDocumentAttachment[];
  remarks?: string;
  createdAt: string;
  createdBy: string;
  createdByUid?: string;
  updatedAt: string;
  updatedBy: string;
  updatedByUid?: string;
  deletedAt?: string | null;
  deletedBy?: string | null;
}

/**
 * 설비 안전검사 실시 내역 과거 이력 보존 모델
 */
export interface InspectionHistory {
  id: string;
  assetId: string;
  siteId: string;
  inspectionDate: string;
  nextInspectionDate?: string;
  inspectionAgency?: string;
  inspectionResult?: string;
  certificateNumber?: string;
  attachments?: LegalDocumentAttachment[];
  createdAt: string;
  createdBy: string;
  createdByUid?: string;
  updatedByUid?: string;
}

/**
 * 법정교육 이수 내역 과거 이력 보존 모델
 */
export interface TrainingHistory {
  id: string;
  trainingRecordId: string;
  siteId: string;
  completionDate: string;
  nextTrainingDate?: string;
  trainingInstitution?: string;
  trainingHours?: number;
  certificateNumber?: string;
  attachments?: LegalDocumentAttachment[];
  createdAt: string;
  createdBy: string;
  createdByUid?: string;
  updatedByUid?: string;
}

export interface MonthlyResult {
  month: number;
  planValue: number | null;
  actualValue: number | null;
  planText?: string;
  actualText?: string;
  progressNote?: string;
  evidenceName?: string;
  evidenceUrl?: string;
  updatedAt?: string | null;
  updatedByUid?: string | null;
}

export interface DetailedTask {
  id: string;
  taskText: string;
}

export interface SafetyHealthGoal {
  id: string;
  order: number;
  goalText: string;
  detailedTasks: DetailedTask[];
  metricName: string;
  unit: string;
  targetValue: number;
  calculationMethod: 'cumulative' | 'threshold' | 'zeroTarget' | 'completion' | 'percentage' | 'manual';
  weight: number;
  managerName?: string;
  startMonth: number;
  endMonth: number;
  monthlyResults: MonthlyResult[];
  annualActualValue: number;
  achievementRate: number;
  progressStatus: string;
  manualRateReason?: string;
  remarks?: string;
}

export interface SafetyHealthGoalPlan {
  id: string; // "{siteId}_{year}"
  siteId: string;
  siteName: string;
  year: number;
  workflowStatus: 'draft' | 'submitted' | 'returned' | 'approved' | 'closed';
  goals: SafetyHealthGoal[];
  overallAchievementRate: number;
  totalGoalCount: number;
  approvedAt: string | null;
  approvedByUid: string | null;
  approvedByName?: string | null;
  submittedAt: string | null;
  submittedByUid: string | null;
  submittedByName?: string | null;
  returnedAt: string | null;
  returnedByUid?: string | null;
  returnReason: string | null;
  closedAt: string | null;
  closedByUid: string | null;
  closedByName?: string | null;
  createdAt: string;
  createdByUid: string;
  createdByName?: string;
  updatedAt: string;
  updatedByUid: string;
  updatedByName?: string;
  version: number;
}

export interface SafetyHealthGoalHistory {
  id: string;
  siteId: string;
  siteName: string;
  year: number;
  goalPlanId: string;
  action: string;
  before: any;
  after: any;
  changedAt: string;
  changedByUid: string;
  changedByName?: string;
  reason?: string | null;
}

export interface SelfInspectionTemplate {
  id: string; // e.g. "template_fire_explosion"
  title: string;
  description: string;
  sourceType: 'labor' | 'safety' | 'headOffice' | 'external' | 'self' | 'other';
  sourceOrganization: string;
  inspectionType: 'regular' | 'adHoc' | 'special' | 'legal' | 'headOfficeRequest' | 'other';
  currentVersion: number;
  status: 'draft' | 'review' | 'published' | 'archived';
  allowAdHocInspection: boolean;
  hazardCategory?: string;
  originalFileName?: string;
  originalFileUrl?: string;
  createdAt: string;
  createdByUid: string;
  updatedAt: string;
  updatedByUid: string;
  isDeleted?: boolean;
  deletedAt?: string;
  deletedByUid?: string;
}

export interface SelfInspectionQuestion {
  questionId: string;
  questionOrder: number;
  questionText: string;
  guidance?: string;
  legalBasis?: string;
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  answerType: 'normal_deficient_na' | 'yes_no_na' | 'pass_fail_na' | 'number' | 'text' | 'selection' | 'photo' | 'completion';
  required: boolean;
  photoRequiredWhenDeficient: boolean;
  actionRequiredWhenDeficient: boolean;
  naReasonRequired: boolean;
  weight: number;
  helpText?: string;
  useYn: boolean;
}

export interface SelfInspectionCategory {
  categoryId: string;
  categoryName: string;
  categoryOrder: number;
  categoryDescription?: string;
  questions: SelfInspectionQuestion[];
}

export interface SelfInspectionTemplateVersion {
  id: string; // "templateId_vVersion"
  templateId: string;
  version: number;
  title: string;
  categories: SelfInspectionCategory[];
  answerOptions: string[]; // e.g. ["normal", "deficient", "na"]
  totalQuestionCount: number;
  publishedAt?: string | null;
  publishedByUid?: string | null;
  createdAt: string;
  createdByUid: string;
}

export interface SelfInspectionAssignment {
  id: string;
  title: string;
  templateId: string;
  templateVersionId: string;
  templateTitle?: string; // 추가: 양식명 표시 지원
  targetType: 'all' | 'region' | 'sites';
  targetSiteIds: string[];
  startDate: string; // YYYY-MM-DD
  dueDate: string; // YYYY-MM-DD
  frequency: 'regular_quarter' | 'ad_hoc' | 'special';
  status: 'scheduled' | 'active' | 'closed' | 'cancelled';
  instructions?: string;
  requireManagerConfirmation: boolean;
  requireHeadOfficeConfirmation: boolean;
  createdAt: string;
  createdByUid: string;
}

export interface SelfInspectionResponse {
  questionId: string;
  categoryId: string;
  categoryName: string;
  questionText: string;
  answerType: string;
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  
  // 응답 데이터
  selectedAnswer: string | null; // "normal", "deficient", "na", etc.
  opinion?: string;
  photos?: {
    photoId: string;
    fileName: string;
    downloadUrl: string;
    uploadedAt: string;
    uploadedByUid: string;
  }[];
  deficientDescription?: string;
  immediateAction?: string;
  correctiveActionPlan?: string;
  actionOwnerName?: string;
  actionOwnerUid?: string;
  dueDate?: string;
  location?: string;
  naReason?: string;
  remarks?: string;
}

export interface SelfInspectionRecord {
  id: string;
  assignmentId: string | null; // null 이면 수시자체점검
  templateId: string;
  templateVersionId: string;
  templateTitle: string;
  siteId: string;
  siteName: string;
  inspectionType: string;
  inspectionDate: string;
  inspectionLocation?: string;
  inspectorUid: string;
  inspectorName: string;
  managerUid?: string | null;
  managerName?: string | null;
  managerConfirmedAt?: string | null;
  managerOpinion?: string | null;
  status: 'draft' | 'selfConfirmed' | 'submitted' | 'returned' | 'confirmed' | 'closed' | 'rejected'; // 'rejected' 상태 추가
  responses: SelfInspectionResponse[];
  score?: number; // 추가: 점수 필드
  rejectionReason?: string; // 추가: 반려/보완 사유
  
  // 전자결재 및 서명 확장 규격
  inspectorApproval?: {
    confirmationType?: 'account' | 'legacy_image';
    signerUid: string;
    signerAuthUid?: string;
    signerAccountId?: string;
    signerName: string;
    signerPosition: string;
    signerOrganizationRole?: string;
    signerEmail?: string;
    authProvider?: string;
    siteId: string;
    siteName?: string;
    signatureImageUrl?: string | null;
    signedAt: string;
    serverRecordedAt?: any;
    clientTimestamp?: string;
    contentHash?: string;
    contentHashAlgorithm?: 'SHA-256' | string;
    approvalComment?: string;
    status: 'signed';
  } | null;

  generalManagerApproval?: {
    confirmationType?: 'account' | 'legacy_image';
    approverUid: string;
    approverAuthUid?: string;
    approverAccountId?: string;
    approverName: string;
    approverPosition: string;
    approverOrganizationRole?: string;
    approverEmail?: string;
    authProvider?: string;
    siteId: string;
    siteName?: string;
    signatureImageUrl?: string | null;
    approvedAt: string;
    serverRecordedAt?: any;
    contentHash?: string;
    contentHashAlgorithm?: 'SHA-256' | string;
    approvalComment?: string;
    status: 'approved' | 'returned';
    returnReason?: string;
  } | null;

  signedContentHash?: string | null;
  hazardCategory?: string;
  
  // 집계 데이터
  totalCount: number;
  normalCount: number;
  deficientCount: number;
  naCount: number;
  unansweredCount: number;
  complianceRate: number;
  criticalDeficiencyCount: number;
  
  returnReason?: string | null;
  submittedAt?: string | null;
  confirmedAt?: string | null;
  createdAt: string;
  createdByUid: string;
  updatedAt: string;
  updatedByUid: string;
  version: number;
}

export interface SelfInspectionAction {
  actionId: string;
  inspectionId: string;
  assignmentId: string | null;
  siteId: string;
  siteName: string;
  templateId: string;
  templateVersion: number;
  categoryName: string;
  questionId: string;
  questionText: string;
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  
  deficientDescription: string;
  location?: string;
  beforePhotos: {
    photoId: string;
    fileName: string;
    downloadUrl: string;
    uploadedAt: string;
    uploadedByUid: string;
  }[];
  immediateAction?: string;
  correctiveActionPlan?: string;
  actionOwnerName: string;
  actionOwnerUid: string;
  dueDate: string; // YYYY-MM-DD
  
  // 조치 결과
  completedDate?: string | null;
  afterPhotos?: {
    photoId: string;
    fileName: string;
    downloadUrl: string;
    uploadedAt: string;
    uploadedByUid: string;
  }[];
  completionDescription?: string;
  verificationOpinion?: string;
  verifiedBy?: string | null;
  verifiedAt?: string | null;
  
  status: 'open' | 'inProgress' | 'completionRequested' | 'completed' | 'rejected' | 'overdue';
  createdAt: string;
  updatedAt: string;
}

export interface SelfInspectionHistory {
  id: string;
  entityType: 'template' | 'assignment' | 'inspection' | 'action';
  entityId: string;
  siteId?: string;
  action: string;
  actorUid?: string;
  actorAccountId?: string;
  actorName?: string;
  actorPosition?: string;
  actorRole?: string;
  contentHash?: string;
  previousStatus?: string;
  nextStatus?: string;
  before?: any;
  after?: any;
  reason?: string;
  changedAt: string;
  changedByUid?: string;
  changedByName?: string;
}

/**
 * 안전보건관리담당자 업무일지 관련 타입 정의
 */

export interface SafetyCheckItemSnapshot {
  itemId: string;
  order: number;
  itemText: string;
  status: 'normal' | 'deficient' | 'na' | '';
  actionText: string;
  remark: string;
}

export interface TrainingRecord {
  id: string;
  trainingType: string;
  participantCount: number;
  timeAndPlace: string;
  content: string;
}

export interface DailyLogAccidentRecord {
  id: string;
  affiliationAndName: string;
  occurredAt: string;
  location: string;
  severityAndDescription: string;
  linkedAccidentRecordId?: string;
}

export interface ContractWorkRecord {
  id: string;
  contractorName: string;
  startDate: string;
  endDate: string;
  workDescription: string;
  hazardsAndControls: string;
}

export interface HazardActionRecord {
  id: string;
  hazardDescription: string;
  location: string;
  correctiveAction: string;
  dueDate: string;
  status: 'open' | 'inProgress' | 'completed' | 'overdue';
  completedDate: string | null;
  completedByUid: string | null;
  completedByName: string | null;
  verifiedAt: string | null;
  remark: string;
  linkedActionId?: string; // 원본 action ID (중복 개선조치 생성 방지용)
}

export interface WriterConfirmation {
  confirmed: boolean;
  confirmerUid: string;
  confirmerName: string;
  confirmerPosition: string;
  siteId: string;
  confirmedAt: string;
  contentHash: string;
}

export interface ApproverConfirmation {
  status: 'approved' | 'returned';
  approverUid: string;
  approverName: string;
  approverPosition: string;
  siteId: string;
  approvedAt: string;
  approvalComment: string;
  contentHash: string;
}

export interface SafetyDailyLog {
  id: string; // `${siteId}_${workDate}`
  siteId: string;
  siteName: string;
  workDate: string;
  year: number;
  month: number;
  dayOfWeek: string;

  status: 'draft' | 'submitted' | 'returned' | 'approved' | 'reopened' | 'cancelled';

  writerUid: string;
  writerAccountId?: string;
  writerName: string;
  writerPosition: string;
  writerOriginalPosition?: string;
  writerOrganizationRole?: string;

  approverUid: string;
  approverAccountId?: string;
  approverName: string;
  approverPosition: string;
  approverOriginalPosition?: string;
  approverOrganizationRole?: string;

  approvalLine?: {
    writer: {
      uid: string;
      accountId: string;
      name: string;
      position: string;
      roleCode: string;
      roleLabel: string;
      siteId: string;
      appointedAt: string | null;
    };
    approver: {
      uid: string;
      accountId: string;
      name: string;
      position: string;
      roleCode: string;
      roleLabel: string;
      siteId: string;
      appointedAt: string | null;
    };
    resolvedAt: string;
    source: string;
  } | null;

  mainWorkContents: string;
  safetyInstructions: string;

  regularWorkerCount: number;
  contractWorkerCount: number;
  mtTransportOperatorCount: number;
  totalWorkerCount: number;
  employeeCount?: number;
  contractorCount?: number;

  dailySafetyWorkHours: number;
  annualCumulativeSafetyWorkHours: number;
  annualTargetSafetyWorkHours: number;

  safetyCheckItems: SafetyCheckItemSnapshot[];
  hasTraining: boolean;
  trainingRecords: TrainingRecord[];

  hasAccident: boolean;
  accidentRecords: DailyLogAccidentRecord[];

  hasContractWork: boolean;
  contractWorkRecords: ContractWorkRecord[];

  hasHazardAction: boolean;
  hazardActionRecords: HazardActionRecord[];

  writerConfirmation: WriterConfirmation | null;
  approverConfirmation: ApproverConfirmation | null;

  submittedAt: string | null;
  returnedAt: string | null;
  returnReason: string;
  approvedAt: string | null;

  createdAt: string;
  createdByUid: string;
  updatedAt: string;
  updatedByUid: string;

  version: number;
  checkItemsVersion?: "daily_safety_check_v1" | "daily_safety_check_v2";
  organizationSnapshot?: {
    capturedAt: string;
    writer: {
      uid: string | null;
      name: string;
      displayPosition: string;
      originalPosition: string;
      organizationRole: string;
    };
    approver: {
      uid: string | null;
      name: string;
      displayPosition: string;
      originalPosition: string;
      organizationRole: string;
    };
  } | null;

  // 집계 필드
  deficientCheckCount?: number;
  trainingRecordCount?: number;
  accidentRecordCount?: number;
  contractWorkRecordCount?: number;
  openHazardActionCount?: number;
  overdueHazardActionCount?: number;
}

export interface SafetyDailyLogHistory {
  id: string;
  logId: string;
  siteId: string;
  workDate: string;
  action: 'submit' | 'return' | 'resubmit' | 'approve' | 'reopen' | 'cancel' | 'draft';
  previousStatus: string;
  nextStatus: string;
  actorUid: string;
  actorName: string;
  actorRole: string;
  comment: string;
  contentHash: string;
  changedAt: string;
}

export interface SafetyDailyLogSettings {
  id: string; // "global" 또는 사업장별 ID
  annualTargetSafetyWorkHours: number; // 기본값 702
  pastWritingAllowedDays: number; // 기본값 7 (0-31)
  allowSameWriterAndApprover: boolean; // 기본값 false
  defaultCheckItems: { itemId: string; order: number; itemText: string }[];
  
  // 사업장별/연도별 타겟 설정
  siteTargetHours?: { [siteId: string]: number };
  yearTargetHours?: { [year: string]: number };

  // 휴무일/작성제외일 목록 (YYYY-MM-DD[])
  excludedDates?: string[];
}

export interface SafetyDailyLogMonthlySummary {
  id: string; // `${siteId}_${year}_${month}`
  siteId: string;
  siteName: string;
  year: number;
  month: number;

  approvedLogCount: number;
  submittedLogCount: number;
  returnedLogCount: number;
  totalSafetyWorkHours: number;
  deficientCheckCount: number;
  trainingCount: number;
  trainingParticipants: number;
  accidentCount: number;
  contractWorkCount: number;
  openHazardActionCount: number;
  overdueHazardActionCount: number;

  updatedAt: string;
}






