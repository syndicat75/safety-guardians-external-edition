import { 
  SelfInspectionAssignment, 
  SelfInspectionRecord, 
  SelfInspectionResponse,
  SelfInspectionTemplateVersion,
  SelfInspectionCategory,
  SelfInspectionQuestion,
  SelfInspectionAction
} from "../types";

export interface SelfInspectionPhoto {
  photoId: string;
  fileName: string;
  downloadUrl: string;
  uploadedAt: string;
  uploadedByUid: string;
}

function normalizeString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

export function normalizePhoto(
  value: unknown,
  index: number
): SelfInspectionPhoto | null {
  if (typeof value === "string") {
    return {
      photoId: `legacy_${index}`,
      fileName: `legacy_${index}.jpg`,
      downloadUrl: value,
      uploadedAt: "",
      uploadedByUid: ""
    };
  }

  if (
    value &&
    typeof value === "object" &&
    typeof (value as any).downloadUrl === "string"
  ) {
    return {
      photoId: normalizeString((value as any).photoId, `photo_${index}`),
      fileName: normalizeString((value as any).fileName),
      downloadUrl: (value as any).downloadUrl,
      uploadedAt: normalizeString((value as any).uploadedAt),
      uploadedByUid: normalizeString((value as any).uploadedByUid)
    };
  }

  return null;
}

export function normalizeSelfInspectionAssignment(
  id: string,
  raw: Record<string, unknown>
): SelfInspectionAssignment {
  const targetSiteIds =
    Array.isArray(raw.targetSiteIds)
      ? normalizeStringArray(raw.targetSiteIds)
      : Array.isArray(raw.targetSites)
        ? normalizeStringArray(raw.targetSites)
        : [];

  let templateVersionId = normalizeString(raw.templateVersionId);

  if (!templateVersionId) {
    const templateId = normalizeString(raw.templateId);
    const legacyVersion =
      typeof raw.version === "number" ? raw.version : 1;

    templateVersionId = `${templateId}_v${legacyVersion}`;
  }

  const frequency =
    raw.frequency === "regular_quarter" ||
    raw.frequency === "special" ||
    raw.frequency === "ad_hoc"
      ? raw.frequency
      : "ad_hoc";

  return {
    id: normalizeString(raw.id, id),
    title: normalizeString(raw.title, "제목 미지정"),
    templateId: normalizeString(raw.templateId),
    templateVersionId,
    templateTitle: normalizeString(raw.templateTitle),
    targetType:
      raw.targetType === "all" ||
      raw.targetType === "region" ||
      raw.targetType === "sites"
        ? raw.targetType
        : "sites",
    targetSiteIds,
    startDate: normalizeString(raw.startDate),
    dueDate: normalizeString(raw.dueDate),
    frequency,
    status:
      raw.status === "scheduled" ||
      raw.status === "active" ||
      raw.status === "closed" ||
      raw.status === "cancelled"
        ? raw.status
        : "scheduled",
    instructions: normalizeString(
      raw.instructions,
      normalizeString(raw.description)
    ),
    requireManagerConfirmation:
      raw.requireManagerConfirmation === true,
    requireHeadOfficeConfirmation:
      raw.requireHeadOfficeConfirmation === true,
    createdAt: normalizeString(raw.createdAt),
    createdByUid: normalizeString(raw.createdByUid)
  };
}

export function normalizeSelfInspectionResponse(
  raw: unknown,
  index: number
): SelfInspectionResponse {
  if (!raw || typeof raw !== "object") {
    return {
      questionId: `question_${index}`,
      categoryId: "unknown",
      categoryName: "unknown",
      questionText: "문항 정보 없음",
      answerType: "choice",
      riskLevel: "medium",
      selectedAnswer: null,
      photos: []
    };
  }

  const r = raw as Record<string, any>;
  const photosList = Array.isArray(r.photos) ? r.photos : [];
  const normalizedPhotos = photosList
    .map((p, idx) => normalizePhoto(p, idx))
    .filter((p): p is SelfInspectionPhoto => p !== null);

  const risk = r.riskLevel === "low" || r.riskLevel === "medium" || r.riskLevel === "high" || r.riskLevel === "critical"
    ? r.riskLevel
    : "medium";

  return {
    questionId: normalizeString(r.questionId, `question_${index}`),
    categoryId: normalizeString(r.categoryId, "unknown"),
    categoryName: normalizeString(r.categoryName, "unknown"),
    questionText: normalizeString(r.questionText, "문항 정보 없음"),
    answerType: normalizeString(r.answerType, "choice"),
    riskLevel: risk,
    selectedAnswer: r.selectedAnswer !== undefined ? r.selectedAnswer : null,
    opinion: r.opinion !== undefined ? normalizeString(r.opinion) : undefined,
    photos: normalizedPhotos,
    deficientDescription: r.deficientDescription !== undefined ? normalizeString(r.deficientDescription) : undefined,
    immediateAction: r.immediateAction !== undefined ? normalizeString(r.immediateAction) : undefined,
    correctiveActionPlan: r.correctiveActionPlan !== undefined ? normalizeString(r.correctiveActionPlan) : undefined,
    actionOwnerName: r.actionOwnerName !== undefined ? normalizeString(r.actionOwnerName) : undefined,
    actionOwnerUid: r.actionOwnerUid !== undefined ? normalizeString(r.actionOwnerUid) : undefined,
    dueDate: r.dueDate !== undefined ? normalizeString(r.dueDate) : undefined,
    location: r.location !== undefined ? normalizeString(r.location) : undefined,
    naReason: r.naReason !== undefined ? normalizeString(r.naReason) : undefined,
    remarks: r.remarks !== undefined ? normalizeString(r.remarks) : undefined
  };
}

function normalizeDateString(value: unknown, fallback = ""): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && typeof (value as any).toDate === "function") {
    try {
      return (value as any).toDate().toISOString();
    } catch {
      return fallback;
    }
  }
  return fallback;
}

export function normalizeSelfInspectionRecord(
  id: string,
  raw: Record<string, unknown>
): SelfInspectionRecord {
  const responses = Array.isArray(raw.responses)
    ? raw.responses.map((resp, idx) => normalizeSelfInspectionResponse(resp, idx))
    : [];

  const status = raw.status === "draft" ||
    raw.status === "selfConfirmed" ||
    raw.status === "submitted" ||
    raw.status === "returned" ||
    raw.status === "confirmed" ||
    raw.status === "closed" ||
    raw.status === "rejected"
      ? raw.status
      : "draft";

  return {
    id: typeof raw.id === "string" ? raw.id : id,
    assignmentId: raw.assignmentId !== undefined ? (raw.assignmentId === null ? null : normalizeString(raw.assignmentId)) : null,
    templateId: normalizeString(raw.templateId),
    templateVersionId: normalizeString(raw.templateVersionId),
    templateTitle: normalizeString(raw.templateTitle, "제목 미지정"),
    siteId: normalizeString(raw.siteId),
    siteName: normalizeString(raw.siteName),
    inspectionType: normalizeString(raw.inspectionType, "self"),
    inspectionDate: normalizeString(raw.inspectionDate),
    inspectionLocation: raw.inspectionLocation !== undefined ? normalizeString(raw.inspectionLocation) : undefined,
    inspectorUid: normalizeString(raw.inspectorUid),
    inspectorName: normalizeString(raw.inspectorName),
    managerUid: raw.managerUid !== undefined ? (raw.managerUid === null ? null : normalizeString(raw.managerUid)) : null,
    managerName: raw.managerName !== undefined ? (raw.managerName === null ? null : normalizeString(raw.managerName)) : null,
    managerConfirmedAt: raw.managerConfirmedAt !== undefined ? (raw.managerConfirmedAt === null ? null : normalizeString(raw.managerConfirmedAt)) : null,
    managerOpinion: raw.managerOpinion !== undefined ? (raw.managerOpinion === null ? null : normalizeString(raw.managerOpinion)) : null,
    status,
    responses,
    score: typeof raw.score === "number" ? raw.score : 0,
    rejectionReason: raw.rejectionReason !== undefined ? normalizeString(raw.rejectionReason) : undefined,
    
    // 전자결재 및 서명 정규화
    inspectorApproval: raw.inspectorApproval ? (() => {
      const app = raw.inspectorApproval as any;
      const sigImg = typeof app.signatureImageUrl === "string" && app.signatureImageUrl.trim() ? app.signatureImageUrl : null;
      let confType: "account" | "legacy_image" = "account";
      if (app.confirmationType === "account") {
        confType = "account";
      } else if (app.confirmationType === "legacy_image" || sigImg) {
        confType = "legacy_image";
      }

      const signerUid = normalizeString(app.signerUid);
      const signerAuthUid = normalizeString(app.signerAuthUid, signerUid);
      const signerAccountId = normalizeString(app.signerAccountId);
      const contentHash = normalizeString(app.contentHash, normalizeString(raw.signedContentHash));

      return {
        confirmationType: confType,
        signerUid,
        signerAuthUid,
        signerAccountId,
        signerName: normalizeString(app.signerName),
        signerPosition: normalizeString(app.signerPosition),
        signerOrganizationRole: normalizeString(app.signerOrganizationRole),
        signerEmail: normalizeString(app.signerEmail),
        authProvider: normalizeString(app.authProvider),
        siteId: normalizeString(app.siteId, normalizeString(raw.siteId)),
        siteName: normalizeString(app.siteName, normalizeString(raw.siteName)),
        signatureImageUrl: sigImg,
        signedAt: normalizeDateString(app.signedAt),
        serverRecordedAt: app.serverRecordedAt || null,
        clientTimestamp: normalizeDateString(app.clientTimestamp, normalizeDateString(app.signedAt)),
        contentHash,
        contentHashAlgorithm: "SHA-256",
        approvalComment: normalizeString(app.approvalComment),
        status: "signed" as const
      };
    })() : null,

    generalManagerApproval: raw.generalManagerApproval ? (() => {
      const app = raw.generalManagerApproval as any;
      const sigImg = typeof app.signatureImageUrl === "string" && app.signatureImageUrl.trim() ? app.signatureImageUrl : null;
      let confType: "account" | "legacy_image" = "account";
      if (app.confirmationType === "account") {
        confType = "account";
      } else if (app.confirmationType === "legacy_image" || sigImg) {
        confType = "legacy_image";
      }

      const approverUid = normalizeString(app.approverUid);
      const approverAuthUid = normalizeString(app.approverAuthUid, approverUid);
      const approverAccountId = normalizeString(app.approverAccountId);
      const contentHash = normalizeString(app.contentHash, normalizeString(raw.signedContentHash));

      return {
        confirmationType: confType,
        approverUid,
        approverAuthUid,
        approverAccountId,
        approverName: normalizeString(app.approverName),
        approverPosition: normalizeString(app.approverPosition),
        approverOrganizationRole: normalizeString(app.approverOrganizationRole, "안전보건총괄책임자(공장장)"),
        approverEmail: normalizeString(app.approverEmail),
        authProvider: normalizeString(app.authProvider),
        siteId: normalizeString(app.siteId, normalizeString(raw.siteId)),
        siteName: normalizeString(app.siteName, normalizeString(raw.siteName)),
        signatureImageUrl: sigImg,
        approvedAt: normalizeDateString(app.approvedAt),
        serverRecordedAt: app.serverRecordedAt || null,
        contentHash,
        contentHashAlgorithm: "SHA-256",
        approvalComment: normalizeString(app.approvalComment),
        status: app.status === "returned" ? ("returned" as const) : ("approved" as const),
        returnReason: normalizeString(app.returnReason)
      };
    })() : null,

    signedContentHash: raw.signedContentHash !== undefined ? (raw.signedContentHash === null ? null : normalizeString(raw.signedContentHash)) : null,
    hazardCategory: raw.hazardCategory !== undefined ? normalizeString(raw.hazardCategory) : undefined,

    totalCount: typeof raw.totalCount === "number" ? raw.totalCount : responses.length,
    normalCount: typeof raw.normalCount === "number" ? raw.normalCount : 0,
    deficientCount: typeof raw.deficientCount === "number" ? raw.deficientCount : 0,
    naCount: typeof raw.naCount === "number" ? raw.naCount : 0,
    unansweredCount: typeof raw.unansweredCount === "number" ? raw.unansweredCount : 0,
    complianceRate: typeof raw.complianceRate === "number" ? raw.complianceRate : 0,
    criticalDeficiencyCount: typeof raw.criticalDeficiencyCount === "number" ? raw.criticalDeficiencyCount : 0,
    returnReason: raw.returnReason !== undefined ? (raw.returnReason === null ? null : normalizeString(raw.returnReason)) : null,
    submittedAt: raw.submittedAt !== undefined ? (raw.submittedAt === null ? null : normalizeString(raw.submittedAt)) : null,
    confirmedAt: raw.confirmedAt !== undefined ? (raw.confirmedAt === null ? null : normalizeString(raw.confirmedAt)) : null,
    createdAt: normalizeString(raw.createdAt),
    createdByUid: normalizeString(raw.createdByUid),
    updatedAt: normalizeString(raw.updatedAt),
    updatedByUid: normalizeString(raw.updatedByUid),
    version: typeof raw.version === "number" ? raw.version : 1
  };
}

export function normalizeSelfInspectionQuestion(
  raw: unknown,
  index: number
): SelfInspectionQuestion {
  if (!raw || typeof raw !== "object") {
    return {
      questionId: `question_${index}`,
      questionOrder: index + 1,
      questionText: "문항 내용 없음",
      riskLevel: "medium",
      answerType: "normal_deficient_na",
      required: false,
      photoRequiredWhenDeficient: false,
      actionRequiredWhenDeficient: false,
      naReasonRequired: false,
      weight: 1,
      useYn: true
    };
  }

  const q = raw as Record<string, any>;
  const risk = q.riskLevel === "low" || q.riskLevel === "medium" || q.riskLevel === "high" || q.riskLevel === "critical"
    ? q.riskLevel
    : "medium";

  const ansType = q.answerType === "normal_deficient_na" || q.answerType === "yes_no_na" || q.answerType === "pass_fail_na" || q.answerType === "number" || q.answerType === "text" || q.answerType === "selection" || q.answerType === "photo" || q.answerType === "completion"
    ? q.answerType
    : "normal_deficient_na";

  return {
    questionId: normalizeString(q.questionId, `question_${index}`),
    questionOrder: typeof q.questionOrder === "number" ? q.questionOrder : index + 1,
    questionText: normalizeString(q.questionText, "문항 내용 없음"),
    guidance: q.guidance !== undefined ? normalizeString(q.guidance) : undefined,
    legalBasis: q.legalBasis !== undefined ? normalizeString(q.legalBasis) : undefined,
    riskLevel: risk,
    answerType: ansType,
    required: q.required === true,
    photoRequiredWhenDeficient: q.photoRequiredWhenDeficient === true,
    actionRequiredWhenDeficient: q.actionRequiredWhenDeficient === true,
    naReasonRequired: q.naReasonRequired === true,
    weight: typeof q.weight === "number" ? q.weight : 1,
    helpText: q.helpText !== undefined ? normalizeString(q.helpText) : undefined,
    useYn: q.useYn !== false
  };
}

export function normalizeSelfInspectionCategory(
  raw: unknown,
  index: number
): SelfInspectionCategory {
  if (!raw || typeof raw !== "object") {
    return {
      categoryId: `category_${index}`,
      categoryName: "카테고리 정보 없음",
      categoryOrder: index + 1,
      questions: []
    };
  }

  const c = raw as Record<string, any>;
  return {
    categoryId: normalizeString(c.categoryId, `category_${index}`),
    categoryName: normalizeString(c.categoryName, "카테고리 정보 없음"),
    categoryOrder: typeof c.categoryOrder === "number" ? c.categoryOrder : index + 1,
    categoryDescription: c.categoryDescription !== undefined ? normalizeString(c.categoryDescription) : undefined,
    questions: Array.isArray(c.questions)
      ? c.questions.map((q, idx) => normalizeSelfInspectionQuestion(q, idx))
      : []
  };
}

export function normalizeSelfInspectionTemplateVersion(
  id: string,
  raw: Record<string, unknown>
): SelfInspectionTemplateVersion {
  const categories = Array.isArray(raw.categories)
    ? raw.categories.map((cat, idx) => normalizeSelfInspectionCategory(cat, idx))
    : [];

  return {
    id: typeof raw.id === "string" ? raw.id : id,
    templateId: normalizeString(raw.templateId),
    version: typeof raw.version === "number" ? raw.version : 1,
    title: normalizeString(raw.title, "템플릿 제목 없음"),
    categories,
    answerOptions: Array.isArray(raw.answerOptions) ? normalizeStringArray(raw.answerOptions) : ["normal", "deficient", "na"],
    totalQuestionCount: typeof raw.totalQuestionCount === "number" ? raw.totalQuestionCount : categories.reduce((acc, cat) => acc + cat.questions.length, 0),
    publishedAt: raw.publishedAt !== undefined ? (raw.publishedAt === null ? null : normalizeString(raw.publishedAt)) : null,
    publishedByUid: raw.publishedByUid !== undefined ? (raw.publishedByUid === null ? null : normalizeString(raw.publishedByUid)) : null,
    createdAt: normalizeString(raw.createdAt),
    createdByUid: normalizeString(raw.createdByUid)
  };
}

export function normalizeSelfInspectionAction(
  id: string,
  raw: Record<string, unknown>
): SelfInspectionAction {
  const beforePhotosRaw = Array.isArray(raw.beforePhotos) ? raw.beforePhotos : [];
  const afterPhotosRaw = Array.isArray(raw.afterPhotos) ? raw.afterPhotos : [];

  const beforePhotos = beforePhotosRaw
    .map((p, idx) => normalizePhoto(p, idx))
    .filter((p): p is SelfInspectionPhoto => p !== null);

  const afterPhotos = afterPhotosRaw
    .map((p, idx) => normalizePhoto(p, idx))
    .filter((p): p is SelfInspectionPhoto => p !== null);

  const risk = raw.riskLevel === "low" || raw.riskLevel === "medium" || raw.riskLevel === "high" || raw.riskLevel === "critical"
    ? raw.riskLevel
    : "medium";

  const status = raw.status === "open" || raw.status === "completionRequested" || raw.status === "completed" || raw.status === "rejected"
    ? raw.status
    : "open";

  return {
    actionId: typeof raw.actionId === "string" ? raw.actionId : id,
    inspectionId: normalizeString(raw.inspectionId),
    assignmentId: raw.assignmentId !== undefined ? (raw.assignmentId === null ? null : normalizeString(raw.assignmentId)) : null,
    siteId: normalizeString(raw.siteId),
    siteName: normalizeString(raw.siteName),
    templateId: normalizeString(raw.templateId),
    templateVersion: typeof raw.templateVersion === "number" ? raw.templateVersion : 1,
    categoryName: normalizeString(raw.categoryName),
    questionId: normalizeString(raw.questionId),
    questionText: normalizeString(raw.questionText),
    riskLevel: risk,
    deficientDescription: normalizeString(raw.deficientDescription),
    location: raw.location !== undefined ? normalizeString(raw.location) : undefined,
    beforePhotos,
    immediateAction: raw.immediateAction !== undefined ? normalizeString(raw.immediateAction) : undefined,
    correctiveActionPlan: raw.correctiveActionPlan !== undefined ? normalizeString(raw.correctiveActionPlan) : undefined,
    actionOwnerName: normalizeString(raw.actionOwnerName),
    actionOwnerUid: normalizeString(raw.actionOwnerUid),
    dueDate: normalizeString(raw.dueDate),
    completedDate: raw.completedDate !== undefined ? (raw.completedDate === null ? null : normalizeString(raw.completedDate)) : null,
    afterPhotos,
    status,
    verificationOpinion: raw.verificationOpinion !== undefined ? normalizeString(raw.verificationOpinion) : undefined,
    createdAt: normalizeString(raw.createdAt, new Date().toISOString()),
    updatedAt: normalizeString(raw.updatedAt, new Date().toISOString())
  };
}
