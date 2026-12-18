/**
 * @file types.ts
 * @description 데이터 정합성 진단 및 복구 센터 전용 데이터 타입 구조체 정의
 */

export type IntegrityIssueSeverity = "info" | "warning" | "error" | "critical";

export type IntegrityRepairability = "automatic" | "reviewRequired" | "manualOnly" | "notRepairable";

export type IntegrityIssueType =
  | "INSPECTION_PLAN_MISMATCH"
  | "DASHBOARD_STAT_MISMATCH"
  | "SCORE_GRADE_MISMATCH"
  | "IMPROVEMENT_LINK_MISSING"
  | "NOTICE_DUPLICATE"
  | "SIGNATURE_MISSING"
  | "DRIVE_PHOTO_MISMATCH"
  | "EXCLUSION_STAT_ERROR"
  | "ORPHAN_RECORD"
  | "DUPLICATE_INSPECTION";

export interface RelatedDocument {
  collection: string;
  documentId: string;
  relationship: string;
}

export interface RepairPreview {
  fieldsToUpdate: Record<string, any>;
  fieldsToPreserve: string[];
  documentsToCreate?: any[];
  documentsToArchive?: any[];
  documentsToDelete?: never; // 물리 삭제 금지 원칙
}

export interface IntegrityIssue {
  id: string;

  issueType: IntegrityIssueType;
  severity: IntegrityIssueSeverity;
  repairability: IntegrityRepairability;

  year?: number | string;
  quarter?: number | string;
  quarterKey?: string;

  workplaceId?: string;
  workplaceName?: string;

  sourceCollection: string;
  sourceDocumentId: string;

  relatedDocuments: RelatedDocument[];

  title: string;
  summary: string;
  detectedCause: string;

  currentValue: any;
  expectedValue: any;

  affectedFeatures: string[];
  recommendedAction: string;

  repairPreview?: RepairPreview;

  detectedAt: string;
  status: "open" | "ignored" | "repairPending" | "repaired" | "repairFailed";

  repairNote?: string;
  repairedAt?: string;
  repairedByUid?: string;
  repairedByName?: string;
}

export interface IntegrityDiagnosticRun {
  id: string;
  runAt: string;
  runByUid: string;
  runByName: string;

  year?: number;
  quarter?: number;
  region?: string;
  workplaceId?: string;
  issueTypeFilter?: string;

  scannedCounts: {
    inspections: number;
    plans: number;
    workplaces: number;
    improvementActions: number;
    notices: number;
    totalDocuments: number;
  };

  summaryCounts: {
    total: number;
    normal: number;
    warning: number;
    error: number;
    critical: number;
    automaticRepairable: number;
    reviewRequired: number;
    manualOnly: number;
    repaired: number;
    ignored: number;
  };

  status: "completed" | "partial_failure" | "cancelled";
}

export interface IntegrityRepairSnapshot {
  id: string;
  repairJobId: string;
  issueId: string;

  sourceCollection: string;
  sourceDocumentId: string;

  beforeData: Record<string, any>;
  repairType: IntegrityIssueType;

  createdAt: string;
  createdByUid: string;
  createdByName: string;
}

export interface IntegrityRepairLog {
  id: string;
  repairJobId: string;
  issueId: string;
  issueType: IntegrityIssueType;

  sourceCollection: string;
  sourceDocumentId: string;

  workplaceId?: string;
  workplaceName?: string;
  quarterKey?: string;

  action: string;
  changedFields: Record<string, any>;

  beforeSummary: string;
  afterSummary: string;

  snapshotId?: string;

  performedByUid: string;
  performedByName: string;
  performedAt: string;

  result: "success" | "failed";
  errorCode?: string;
  errorMessage?: string;
}

export interface DiagnosticFilterState {
  year: number;
  quarter: number | "all";
  region: string; // 'all' or region name
  workplaceId: string; // 'all' or workplace id
  issueType: string; // 'all' or specific IntegrityIssueType
  severity: string; // 'all' or IntegrityIssueSeverity
  status: string; // 'all' or 'open' | 'ignored' | 'repaired' | 'repairFailed'
}
