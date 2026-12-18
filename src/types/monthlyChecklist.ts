/**
 * @file monthlyChecklist.ts
 * @description 월별 점검표(난방설비, 휴게시설, 소화기 등) 시스템의 데이터 모델 및 규격을 정의하는 전용 TypeScript 인터페이스 파일입니다.
 */

import { logFunctionCall } from '../utils/logger';

/**
 * 점검표 결과 평가 등급
 * ○: 양호, △: 정비 필요, X: 불량, N/A: 해당 없음
 */
export type InspectionResultGrade = '○' | '△' | 'X' | 'N/A' | '';

/**
 * 템플릿 기본 유형 코드
 */
export type MonthlyChecklistTypeCode = 'HEATING_EQUIPMENT' | 'REST_FACILITY' | 'FIRE_EXTINGUISHER' | string;

/**
 * 점검 진행 상태
 */
export type MonthlyChecklistMonthStatus = 'unwritten' | 'in_progress' | 'completed' | 'not_applicable';

/**
 * 연간 결재 워크플로우 상태
 */
export type AnnualApprovalWorkflowStatus = 'draft' | 'pending_approval' | 'approved' | 'returned';

/**
 * 점검표 템플릿 단일 공통 점검 항목 (Criteria)
 */
export interface ChecklistCriterion {
  /** 문항 고유 식별자 */
  id: string;
  /** 문항 순번 */
  order: number;
  /** 점검 항목 / 평가 기준 문구 */
  criterionText: string;
  /** 세부 지침 또는 가이드 */
  guidance?: string;
  /** 필수 작성 여부 */
  required: boolean;
}

/**
 * 사업장 개별 설비/자산 항목 (Asset/Equipment)
 */
export interface WorkplaceAssetItem {
  /** 자산/설비 고유 ID */
  id: string;
  /** 정렬 순서 */
  order: number;
  /** 자산명 / 구분 / 비치구역 / 설비명 */
  assetName: string;
  /** 설치구역 / 비치위치 */
  location: string;
  /** 소화기 수량 (소화기 점검표 전용, 정수 1 이상) */
  quantity?: number;
  /** 설비 종류 / 소화기 용량 / 규격 */
  categoryOrType?: string;
  /** 사용연료 / 수량문자열 / 사양 */
  fuelOrQuantity?: string;
  /** 유효기간 / 제조일자 / 정밀 사양 */
  validityOrMfgDate?: string;
  /** 관리번호 / 고유코드 */
  managementNo?: string;
  /** 사용 여부 (사용, 미사용, 점검중) */
  usageStatus?: string;
  /** 비고 / 메모 */
  remarks?: string;
  /** 활성화 여부 (소프트 삭제 대응) */
  isActive: boolean;
  /** 사용중지(보관) 일시 */
  archivedAt?: string;
  /** 사용중지 처리한 사용자 계정/UID */
  archivedByAccountId?: string;
  /** 사용중지 사유 */
  archivedReason?: string;
}

/**
 * 점검표 템플릿 및 사업장 맞춤 점검 항목 (Criteria)
 */
export interface ChecklistCriterion {
  /** 문항 고유 식별자 */
  id: string;
  /** 문항 순번 */
  order: number;
  /** 점검 항목 / 평가 기준 문구 */
  criterionText: string;
  /** 세부 지침 또는 가이드 */
  guidance?: string;
  /** 필수 작성 여부 */
  required: boolean;
  /** 활성화 여부 (소프트 삭제 대응) */
  isActive?: boolean;
  /** 사용중지 일시 */
  archivedAt?: string;
  /** 사용중지 처리자 ID */
  archivedByAccountId?: string;
  /** 사용중지 사유 */
  archivedReason?: string;
}

/**
 * 작성 당시 설비/자산 정보 스냅샷
 */
export interface AssetSnapshot {
  assetId: string;
  assetName: string;
  location: string;
  quantity?: number;
  categoryOrType?: string;
  order?: number;
}

/**
 * 작성 당시 점검 항목 스냅샷
 */
export interface CriterionSnapshot {
  criterionId: string;
  criterionText: string;
  required?: boolean;
  order?: number;
}

/**
 * 월별 단일 점검 셀 결과
 */
export interface MonthlyCellResult {
  /** 자산 ID + "__" + 점검항목 ID 연결 키 (예: asset01__crit01) 또는 단일 ID */
  assetOrCriterionId: string;
  /** 평가 결과 (○, △, X, N/A) */
  result: InspectionResultGrade;
  /** 특기사항 / 불량/정비필요 사유 */
  remarks?: string;
  /** 연결된 개선조치 ID (ImprovementAction) */
  linkedImprovementActionId?: string;
}

/**
 * 월별 점검자 전자확인 승인 구조 (로그인 계정 기반)
 */
export interface InspectorAccountApproval {
  approvalType: 'authenticatedAccount';
  status: 'approved' | 'invalidated';
  signerAccountId: string;
  signerAuthUid: string | null;
  signerName: string;
  signerPosition: string;
  signerRole: string;
  workplaceId: string;
  approvedAt: string;
  recordVersion: number;
  signedRecordHash: string;
  verificationCode: string;
  confirmationTextVersion: 'MONTHLY_CHECKLIST_CONFIRMATION_V1';
  invalidatedAt?: string | null;
  invalidatedReason?: string | null;
}

/**
 * 안전보건총괄책임자 전자승인 구조 (로그인 계정 기반)
 */
export interface GeneralManagerAccountApproval {
  approvalType: 'authenticatedAccount';
  status: 'approved' | 'invalidated';
  approverAccountId: string;
  approverAuthUid: string | null;
  approverName: string;
  approverPosition: string;
  approverRole: 'safetyHealthGeneralManager' | string;
  approvedAt: string;
  annualRevisionNumber: number;
  annualRecordHash: string;
  verificationCode: string;
  confirmationTextVersion: 'ANNUAL_CHECKLIST_APPROVAL_V1';
  approvalComment?: string;
  invalidatedAt?: string | null;
  invalidatedReason?: string | null;
}

/**
 * 월별 점검 내역 (1월 ~ 12월 개별 레코드)
 */
export interface MonthlyInspectionData {
  /** 월 (1 ~ 12) */
  month: number;
  /** 진행 상태 */
  status: MonthlyChecklistMonthStatus;
  /** 관리 시작 전 제외 표시 (실제 점검 또는 전자서명이 아님). */
  managementPeriodExcludedFrom?: string;
  /** 개별 셀 점검 결과 맵 (Key: `${assetId}_${critId}`) */
  results: Record<string, MonthlyCellResult>;
  /** 작성 당시 자산 스냅샷 배열 */
  assetSnapshots?: AssetSnapshot[];
  /** 작성 당시 점검항목 스냅샷 배열 */
  criteriaSnapshots?: CriterionSnapshot[];
  /** 작성 당시 사업장 설정 버전 */
  configVersion?: number;
  /** 월 종합 특기사항 / 지적사항 요약 */
  monthlySummaryRemarks?: string;
  /** 실제 점검 완료 일자 (e.g. "2026-08-01") */
  inspectionDate?: string;
  
  /** 로그인 계정 기반 점검자 전자확인 정보 */
  inspectorApproval?: InspectorAccountApproval | null;

  /** 하위 호환용 기존 점검자 서명 정보 (과거 이미지 서명 보존) */
  inspectorSignature?: {
    signerUid: string;
    signerName: string;
    signerPosition: string;
    signatureDataUrl: string;
    signedAt: string;
  } | null;

  /** 개정 및 수정 시 승인 이력 보존 배열 */
  approvalHistory?: Array<{
    recordVersion: number;
    status: 'invalidatedByRevision' | 'approved';
    signedRecordHash: string;
    verificationCode: string;
    signerName: string;
    signerPosition?: string;
    signerAccountId?: string;
    approvedAt: string;
    invalidatedAt?: string;
    invalidatedReason?: string;
  }>;

  /** 작성 완료 일시 */
  completedAt?: string | null;
  /** 작성자 UID */
  completedByUid?: string | null;
  /** 개별 월 레코드 버전 */
  recordVersion?: number;
  /** 개별 월 잠금 여부 */
  isLocked?: boolean;
}

/**
 * 사업장별 맞춤 설비/항목 설정 (workplace_monthly_checklist_configs)
 */
export interface WorkplaceChecklistConfig {
  /** 설정 문서 ID (`{workplaceId}_{templateId}`) */
  id: string;
  /** 사업장 ID */
  workplaceId: string;
  /** 사업장명 */
  workplaceName: string;
  /** 템플릿 ID */
  templateId: string;
  /** 사업장 맞춤 설비/자산 목록 */
  assets: WorkplaceAssetItem[];
  /** 사업장 맞춤 추가/개정 점검 기준 (없으면 공통 템플릿 사용) */
  customCriteria?: ChecklistCriterion[];
  /** 사업장 설정 버전 (1, 2, 3...) */
  configVersion?: number;
  /** 최종 수정 일시 */
  updatedAt: string;
  /** 최종 수정자 UID */
  updatedByUid: string;
}

/**
 * 마스터 점검표 템플릿 (monthly_checklist_templates)
 */
export interface MonthlyChecklistTemplate {
  /** 템플릿 고유 식별자 (예: "HEATING_EQUIPMENT_V1") */
  id: string;
  /** 템플릿 유형 코드 */
  typeCode: MonthlyChecklistTypeCode;
  /** 점검표 명칭 (예: "난방설비 및 기구 점검표") */
  title: string;
  /** 설명 및 가이드 */
  description: string;
  /** 공통 점검 기준 목록 */
  commonCriteria: ChecklistCriterion[];
  /** 기본 자산/설비 필드 헤더 구성 정의 */
  assetFieldHeaders: {
    key: string;
    label: string;
    required: boolean;
  }[];
  /** 인쇄 페이지 방향 ('portrait' | 'landscape') */
  printOrientation: 'portrait' | 'landscape';
  /** 상태 ('draft' | 'active' | 'inactive' | 'archived') */
  status: 'draft' | 'active' | 'inactive' | 'archived';
  /** 버전 번호 */
  version: number;
  /** 생성 일시 */
  createdAt: string;
  /** 생성자 UID */
  createdByUid: string;
  /** 수정 일시 */
  updatedAt: string;
  /** 수정자 UID */
  updatedByUid: string;
}

/**
 * 연간 개정 이력 스냅샷
 */
export interface MonthlyChecklistRevisionEntry {
  revisionNumber: number;
  reason: string;
  snapshotAt: string;
  snapshotByUid: string;
  snapshotByName: string;
  dataSnapshot: any;
}

/**
 * 사업장 연간 점검 대장 문서 (monthly_checklist_records)
 * Document ID: `{workplaceId}_{templateId}_{year}`
 */
export interface MonthlyChecklistAnnualRecord {
  /** 문서 고유 ID (`{workplaceId}_{templateId}_{year}`) */
  id: string;
  /** 사업장 ID */
  workplaceId: string;
  /** 사업장명 */
  workplaceName: string;
  /** 템플릿 ID */
  templateId: string;
  /** 템플릿 제목 스냅샷 */
  templateTitle: string;
  /** 템플릿 유형 코드 */
  templateTypeCode: MonthlyChecklistTypeCode;
  /** 점검 연도 (예: 2026) */
  year: number;
  
  /** 1월~12월 점검 데이터 맵 (Key: "1" ~ "12") */
  monthlyData: Record<string, MonthlyInspectionData>;
  
  /** 연간 결재 워크플로우 상태 */
  approvalStatus: AnnualApprovalWorkflowStatus;
  
  /** 상신 일시 */
  submittedAt?: string | null;
  /** 상신자 UID */
  submittedByUid?: string | null;
  /** 본사 상신자의 실제 Firebase 인증 UID */
  submittedByAuthUid?: string | null;
  /** 상신자 성명 */
  submittedByName?: string | null;

  /** 최종 결재자(안전보건총괄책임자) 로그인 계정 기반 전자승인 정보 */
  generalManagerAccountApproval?: GeneralManagerAccountApproval | null;

  /** 하위 호환용 기존 결재자 서명 및 승인 정보 (과거 이미지 서명 보존) */
  generalManagerApproval?: {
    approverUid: string;
    approverName: string;
    approverPosition: string;
    signatureDataUrl: string;
    approvedAt: string;
    approvalComment?: string;
  } | null;

  /** 반려 일시 */
  returnedAt?: string | null;
  /** 반려자 UID */
  returnedByUid?: string | null;
  /** 반려 사유 */
  returnReason?: string | null;

  /** 개정 번호 */
  revisionNumber: number;
  /** 잠금 상태 (결재 완료 시 true) */
  isLocked: boolean;
  /** 개정 이력 배열 */
  revisionHistory?: MonthlyChecklistRevisionEntry[];

  /** 생성 일시 */
  createdAt: string;
  /** 생성자 UID */
  createdByUid: string;
  /** 최종 수정 일시 */
  updatedAt: string;
  /** 최종 수정자 UID */
  updatedByUid: string;
}

/**
 * @function createEmptyMonthlyInspectionData
 * @description 단일 월 빈 점검 데이터 객체를 생성합니다.
 * @param {number} month - 대상 월 (1~12)
 * @returns {MonthlyInspectionData} 빈 점검 데이터
 */
export function createEmptyMonthlyInspectionData(month: number): MonthlyInspectionData {
  logFunctionCall('monthlyChecklist.createEmptyMonthlyInspectionData', { month });
  return {
    month,
    status: 'unwritten',
    results: {},
    monthlySummaryRemarks: '',
    inspectorSignature: null,
    completedAt: null,
    completedByUid: null,
  };
}
