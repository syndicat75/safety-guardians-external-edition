/**
 * @file safetyDailyLogNormalizer.ts
 * @description 업무일지 데이터의 구조를 무결하게 보장하고, Firestore 전송 전 undefined 필드를 정화하는 유틸리티입니다.
 */

import { 
  SafetyDailyLog, 
  SafetyCheckItemSnapshot, 
  TrainingRecord, 
  DailyLogAccidentRecord, 
  ContractWorkRecord, 
  HazardActionRecord 
} from '../types';

function toSafeNonNegativeInteger(val: any): number {
  const num = Number(val);
  if (isNaN(num) || num < 0) return 0;
  return Math.min(99999, Math.floor(num));
}

/**
  * boolean / 문자열 선택값을 안전한 boolean으로 정규화합니다.
  */
export function normalizeBooleanChoice(value: unknown, fallback = false): boolean {
  if (value === true || value === "true" || value === "yes" || value === 1) {
    return true;
  }
  if (value === false || value === "false" || value === "no" || value === 0) {
    return false;
  }
  return fallback;
}

/**
 * 임의의 데이터를 안전한 SafetyDailyLog 형태로 정규화하여 반환합니다.
 */
export function normalizeSafetyDailyLog(data: any): SafetyDailyLog {
  if (!data) data = {};
  
  const regularWorkerCount = toSafeNonNegativeInteger(
    data.regularWorkerCount ??
    data.employeeCount ??
    data.headOfficeEmployeeCount
  );

  const contractWorkerCount = toSafeNonNegativeInteger(
    data.contractWorkerCount ??
    data.contractorCount
  );

  const mtTransportOperatorCount = toSafeNonNegativeInteger(
    data.mtTransportOperatorCount
  );

  const totalWorkerCount = regularWorkerCount + contractWorkerCount + mtTransportOperatorCount;

  return {
    id: data.id || "",
    siteId: data.siteId || "",
    siteName: data.siteName || "",
    workDate: data.workDate || "",
    year: Number(data.year) || new Date().getFullYear(),
    month: Number(data.month) || (new Date().getMonth() + 1),
    dayOfWeek: data.dayOfWeek || "",
    status: data.status || "draft",

    writerUid: data.writerUid || "",
    writerName: data.writerName || "",
    writerPosition: data.writerPosition || "",
    writerOriginalPosition: data.writerOriginalPosition || "",
    writerOrganizationRole: data.writerOrganizationRole || "안전보건관리담당자",

    approverUid: data.approverUid || "",
    approverName: data.approverName || "",
    approverPosition: data.approverPosition || "",
    approverOriginalPosition: data.approverOriginalPosition || "",
    approverOrganizationRole: data.approverOrganizationRole || "안전보건총괄책임자(공장장)",

    mainWorkContents: data.mainWorkContents || "",
    safetyInstructions: data.safetyInstructions || "",

    regularWorkerCount,
    contractWorkerCount,
    mtTransportOperatorCount,
    totalWorkerCount,
    employeeCount: regularWorkerCount,
    contractorCount: contractWorkerCount,

    dailySafetyWorkHours: Number(data.dailySafetyWorkHours) || 0,
    annualCumulativeSafetyWorkHours: Number(data.annualCumulativeSafetyWorkHours) || 0,
    annualTargetSafetyWorkHours: Number(data.annualTargetSafetyWorkHours) || 702,

    safetyCheckItems: Array.isArray(data.safetyCheckItems) 
      ? data.safetyCheckItems.map(normalizeCheckItem) 
      : [],

    hasTraining: normalizeBooleanChoice(data.hasTraining, false),
    trainingRecords: Array.isArray(data.trainingRecords) 
      ? data.trainingRecords.map(normalizeTrainingRecord) 
      : [],

    hasAccident: normalizeBooleanChoice(data.hasAccident, false),
    accidentRecords: Array.isArray(data.accidentRecords) 
      ? data.accidentRecords.map(normalizeAccidentRecord) 
      : [],

    hasContractWork: normalizeBooleanChoice(data.hasContractWork, false),
    contractWorkRecords: Array.isArray(data.contractWorkRecords) 
      ? data.contractWorkRecords.map(normalizeContractWorkRecord) 
      : [],

    hasHazardAction: normalizeBooleanChoice(data.hasHazardAction, false),
    hazardActionRecords: Array.isArray(data.hazardActionRecords) 
      ? data.hazardActionRecords.map(normalizeHazardActionRecord) 
      : [],

    writerConfirmation: data.writerConfirmation ? {
      confirmed: !!data.writerConfirmation.confirmed,
      confirmerUid: data.writerConfirmation.confirmerUid || "",
      confirmerName: data.writerConfirmation.confirmerName || "",
      confirmerPosition: data.writerConfirmation.confirmerPosition || "",
      siteId: data.writerConfirmation.siteId || "",
      confirmedAt: data.writerConfirmation.confirmedAt || "",
      contentHash: data.writerConfirmation.contentHash || "",
    } : null,

    approverConfirmation: data.approverConfirmation ? {
      status: data.approverConfirmation.status || "approved",
      approverUid: data.approverConfirmation.approverUid || "",
      approverName: data.approverConfirmation.approverName || "",
      approverPosition: data.approverConfirmation.approverPosition || "",
      siteId: data.approverConfirmation.siteId || "",
      approvedAt: data.approverConfirmation.approvedAt || "",
      approvalComment: data.approverConfirmation.approvalComment || "",
      contentHash: data.approverConfirmation.contentHash || "",
    } : null,

    submittedAt: data.submittedAt || null,
    returnedAt: data.returnedAt || null,
    returnReason: data.returnReason || "",
    approvedAt: data.approvedAt || null,

    createdAt: data.createdAt || "",
    createdByUid: data.createdByUid || "",
    updatedAt: data.updatedAt || "",
    updatedByUid: data.updatedByUid || "",

    version: Number(data.version) || 1,
    checkItemsVersion: data.checkItemsVersion || "daily_safety_check_v1",
    organizationSnapshot: data.organizationSnapshot ? {
      capturedAt: data.organizationSnapshot.capturedAt || "",
      writer: {
        uid: data.organizationSnapshot.writer?.uid || null,
        name: data.organizationSnapshot.writer?.name || "",
        displayPosition: data.organizationSnapshot.writer?.displayPosition || "",
        originalPosition: data.organizationSnapshot.writer?.originalPosition || "",
        organizationRole: data.organizationSnapshot.writer?.organizationRole || "안전보건관리담당자",
      },
      approver: {
        uid: data.organizationSnapshot.approver?.uid || null,
        name: data.organizationSnapshot.approver?.name || "",
        displayPosition: data.organizationSnapshot.approver?.displayPosition || "",
        originalPosition: data.organizationSnapshot.approver?.originalPosition || "",
        organizationRole: data.organizationSnapshot.approver?.organizationRole || "안전보건총괄책임자(공장장)",
      }
    } : null,

    // 집계 필드 연산 보강
    deficientCheckCount: Number(data.deficientCheckCount) || 0,
    trainingRecordCount: Number(data.trainingRecordCount) || 0,
    accidentRecordCount: Number(data.accidentRecordCount) || 0,
    contractWorkRecordCount: Number(data.contractWorkRecordCount) || 0,
    openHazardActionCount: Number(data.openHazardActionCount) || 0,
    overdueHazardActionCount: Number(data.overdueHazardActionCount) || 0,
  };
}

function normalizeCheckItem(i: any): SafetyCheckItemSnapshot {
  return {
    itemId: i.itemId || "",
    order: Number(i.order) || 0,
    itemText: i.itemText || "",
    status: i.status || "",
    actionText: i.actionText || "",
    remark: i.remark || "",
  };
}

function normalizeTrainingRecord(r: any): TrainingRecord {
  return {
    id: r.id || "",
    trainingType: r.trainingType || "",
    participantCount: Number(r.participantCount) || 0,
    timeAndPlace: r.timeAndPlace || "",
    content: r.content || "",
  };
}

function normalizeAccidentRecord(a: any): DailyLogAccidentRecord {
  return {
    id: a.id || "",
    affiliationAndName: a.affiliationAndName || "",
    occurredAt: a.occurredAt || "",
    location: a.location || "",
    severityAndDescription: a.severityAndDescription || "",
    linkedAccidentRecordId: a.linkedAccidentRecordId || undefined,
  };
}

function normalizeContractWorkRecord(c: any): ContractWorkRecord {
  return {
    id: c.id || "",
    contractorName: c.contractorName || "",
    startDate: c.startDate || "",
    endDate: c.endDate || "",
    workDescription: c.workDescription || "",
    hazardsAndControls: c.hazardsAndControls || "",
  };
}

function normalizeHazardActionRecord(h: any): HazardActionRecord {
  return {
    id: h.id || "",
    hazardDescription: h.hazardDescription || "",
    location: h.location || "",
    correctiveAction: h.correctiveAction || "",
    dueDate: h.dueDate || "",
    status: h.status || "open",
    completedDate: h.completedDate || null,
    completedByUid: h.completedByUid || null,
    completedByName: h.completedByName || null,
    verifiedAt: h.verifiedAt || null,
    remark: h.remark || "",
    linkedActionId: h.linkedActionId || undefined,
  };
}

/**
 * Firestore 저장 시 undefined 오류가 나지 않도록 deep cleaning 처리합니다.
 */
export function cleanForFirestore(obj: any): any {
  if (obj === null || obj === undefined) return null;
  
  if (Array.isArray(obj)) {
    return obj.map(cleanForFirestore);
  }
  
  if (typeof obj === 'object') {
    const cleaned: any = {};
    for (const key of Object.keys(obj)) {
      const val = obj[key];
      if (val !== undefined) {
        cleaned[key] = cleanForFirestore(val);
      }
    }
    return cleaned;
  }
  
  return obj;
}
