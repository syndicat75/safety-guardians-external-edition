/**
 * @file SelfInspectionRecordForm.tsx
 * @description 사업장 자체점검 수행, 임시저장, 전자확인 및 제출, 안전보건총괄책임자 결재 승인 화면 컴포넌트입니다.
 *             안전보건관리담당자뿐 아니라 관리감독자(supervisor)도 점검 문항 답변 입력, 증적 사진 첨부, 
 *             임시저장 및 점검자 전자확인을 통한 제출을 원활하게 수행할 수 있습니다.
 */

import React, { useState, useEffect, useRef } from "react";
import { 
  CurrentUser, 
  SelfInspectionTemplateVersion, 
  SelfInspectionRecord, 
  SelfInspectionResponse, 
  SelfInspectionQuestion 
} from "../../types";
import { 
  getTemplateVersions, 
  saveSelfInspectionRecord,
  getInspectionRecords,
  calculateSelfInspectionContentHash,
  ensureFirebaseAuthAndProfile,
  withTimeout
} from "../../utils/selfInspectionService";
import { getWorkplaceSafetyPersonnel } from "../../utils/workplaceOrganizationService";
import { logFunctionCall } from "../../utils/logger";
import PhotoImage from "../PhotoImage";
import { isPdfFile, uploadPdfAttachment, EVIDENCE_ACCEPT, isPdfAttachment, pdfAttachmentName } from "../../utils/evidenceAttachments";
import { 
  isSelfInspectionSupervisor, 
  isSelfInspectionSafetyManager,
  isSelfInspectionGeneralManager,
  getDefaultInspectorPosition, 
  getDefaultInspectorOrgRole 
} from "../../utils/selfInspectionPermissions";
import { 
  ClipboardCheck, 
  X, 
  Save, 
  CheckCircle, 
  AlertTriangle, 
  Camera, 
  Loader2, 
  Info,
  Check,
  Lock,
  RotateCcw,
  ShieldCheck,
  UserCheck,
  Key,
  BadgeCheck,
  Building
} from "lucide-react";

interface SelfInspectionRecordFormProps {
  currentUser: CurrentUser;
  templateId: string;
  assignmentId: string | null;
  recordId: string | null; // null이면 신규 작성, string이면 임시저장 건 수정
  onClose: () => void;
}

type SaveStage = "idle" | "verifying_auth" | "calculating_hash" | "saving_core" | "complete";

/**
 * @function SelfInspectionRecordForm
 * @description 자체점검 문항 응답 입력, 결함 사항 설명 및 사진 첨부, 점검자 전자확인 및 결재를 제어합니다.
 */
export default function SelfInspectionRecordForm({ 
  currentUser, 
  templateId, 
  assignmentId, 
  recordId, 
  onClose 
}: SelfInspectionRecordFormProps) {
  logFunctionCall("SelfInspectionRecordForm.render", { userId: currentUser.id, templateId, recordId });
  const [versionData, setVersionData] = useState<SelfInspectionTemplateVersion | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [saveStage, setSaveStage] = useState<SaveStage>("idle");

  // 점검 양식 답변 저장 상태
  const [inspectorName, setInspectorName] = useState<string>(
    currentUser.name ? currentUser.name.replace(/^(\S*(?:공장|사업장))\s*/, "").trim() : ""
  );
  const [inspectionDate, setInspectionDate] = useState<string>(new Date().toISOString().substring(0, 10));
  const [responses, setResponses] = useState<Record<string, Omit<SelfInspectionResponse, "questionId" | "questionText" | "categoryName" | "riskLevel">>>({});

  // 레코드 및 전자확인 상태 제어
  const [recordData, setRecordData] = useState<SelfInspectionRecord | null>(null);
  const [hashMatches, setHashMatches] = useState<boolean>(true);
  const [calculatedHash, setCalculatedHash] = useState<string>("");

  const [inspectorPosition, setInspectorPosition] = useState<string>(getDefaultInspectorPosition(currentUser));
  const [inspectorAgreed, setInspectorAgreed] = useState<boolean>(false);

  const [generalManagerName, setGeneralManagerName] = useState<string>(
    currentUser.name ? currentUser.name.replace(/^(\S*(?:공장|사업장))\s*/, "").trim() : ""
  );
  const [generalManagerPosition, setGeneralManagerPosition] = useState<string>(currentUser.position || "안전보건총괄책임자");
  const [generalManagerAgreed, setGeneralManagerAgreed] = useState<boolean>(false);
  const [approvalComment, setApprovalComment] = useState<string>("");
  const [returnReason, setReturnReason] = useState<string>("");
  const [gmMode, setGmMode] = useState<"approve" | "return">("approve");

  // 사업장 조직도 연계 안전 인력 정보
  const siteId = currentUser.workplaceId || recordData?.siteId || "";
  const orgSafetyInfo = getWorkplaceSafetyPersonnel(siteId);

  const currentUserIsGeneralManager = isSelfInspectionGeneralManager(currentUser);
  const currentUserNameTrimmed = String(currentUser.displayName || currentUser.name || '').trim();
  const currentUserSiteNameTrimmed = String(currentUser.siteName || currentUser.workplaceName || '').trim();
  const generalManagerOrgName = String(orgSafetyInfo.generalManager?.name || '').trim();
  const sessionNameIsWorkplacePlaceholder =
    !currentUserNameTrimmed ||
    currentUserNameTrimmed === currentUserSiteNameTrimmed ||
    currentUserNameTrimmed === String(currentUser.workplaceName || '').trim();

  // 사용자관리 계정의 성명이 비어 사업장명이 세션 name으로 들어온 레거시 계정은,
  // 총괄책임자 계정에 한해 사업장 조직도의 총괄책임자 실명을 안전하게 보완합니다.
  useEffect(() => {
    if (!currentUserIsGeneralManager || !generalManagerOrgName) return;

    if (!recordId && sessionNameIsWorkplacePlaceholder) {
      setInspectorName(generalManagerOrgName);
    }

    if (sessionNameIsWorkplacePlaceholder) {
      setGeneralManagerName(generalManagerOrgName);
    }
  }, [
    currentUserIsGeneralManager,
    generalManagerOrgName,
    sessionNameIsWorkplacePlaceholder,
    recordId
  ]);

  // 사진 업로드 임시 로딩
  const [uploadingPhotoQuestionId, setUploadingPhotoQuestionId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeQuestionIdRef = useRef<string>("");

  useEffect(() => {
    loadTemplateAndRecord();
  }, [templateId, recordId]);

  const loadTemplateAndRecord = async () => {
    setLoading(true);
    try {
      // 1. 해당 템플릿의 버전 조회
      const versions = await getTemplateVersions(templateId);
      if (versions.length === 0) {
        alert("해당 템플릿의 활성화된 버전이 없습니다.");
        onClose();
        return;
      }
      const latestVersion = versions.reduce((prev, curr) => (prev.version > curr.version) ? prev : curr);
      setVersionData(latestVersion);

      // 2. 답변 기본 세팅
      const initialResponses: typeof responses = {};
      latestVersion.categories.forEach(cat => {
        cat.questions.forEach(q => {
          initialResponses[q.questionId] = {
            selectedAnswer: "normal",
            deficientDescription: "",
            location: "",
            immediateAction: "",
            correctiveActionPlan: "",
            photos: []
          };
        });
      });

      // 3. 기존 레코드 ID가 있다면 불러오기 (임시저장/수정)
      if (recordId) {
        const allRecords = await getInspectionRecords();
        const existing = allRecords.find(r => r.id === recordId);
        if (existing) {
          setRecordData(existing);
          const cleanInspName = existing.inspectorName 
            ? existing.inspectorName.replace(/^(\S*(?:공장|사업장))\s*/, "").trim()
            : (currentUser.name || "").replace(/^(\S*(?:공장|사업장))\s*/, "").trim();
          setInspectorName(cleanInspName);
          setInspectionDate(existing.inspectionDate);
          
          existing.responses.forEach(resp => {
            initialResponses[resp.questionId] = {
              selectedAnswer: resp.selectedAnswer,
              deficientDescription: resp.deficientDescription || "",
              location: resp.location || "",
              immediateAction: resp.immediateAction || "",
              correctiveActionPlan: resp.correctiveActionPlan || "",
              photos: (resp.photos || []).map((p: any) => typeof p === 'string' ? p : p?.downloadUrl || p?.proxyUrl || '').filter(Boolean)
            };
          });

          if (existing.inspectorApproval) {
            setInspectorPosition(existing.inspectorApproval.signerPosition || getDefaultInspectorPosition(currentUser));
            // SHA-256 내용 해시 비교 검증
            const recalHash = await calculateSelfInspectionContentHash(existing);
            setCalculatedHash(recalHash);
            const savedHash = existing.inspectorApproval.contentHash || existing.signedContentHash;
            setHashMatches(!savedHash || savedHash === recalHash);
          }

          if (existing.generalManagerApproval) {
            setGeneralManagerPosition(existing.generalManagerApproval.approverPosition || currentUser.position || "안전보건총괄책임자");
            setApprovalComment(existing.generalManagerApproval.approvalComment || "");
            if (existing.generalManagerApproval.status === "returned") {
              setReturnReason(existing.generalManagerApproval.returnReason || "");
            }
          }
        }
      }

      setResponses(initialResponses);
    } catch (err) {
      console.error(err);
      alert("데이터를 로드하는 동안 오류가 발생했습니다.");
    } finally {
      setLoading(false);
    }
  };

  // 결재 잠금 여부 (임시저장 및 반려일 때만 편집 가능)
  const isReadOnly = Boolean(recordData && recordData.status !== "draft" && recordData.status !== "returned");

  // 총괄책임자 결재 승인 자격 여부
  const isEligibleGeneralManager = Boolean(
    currentUser.role === "admin" ||
    currentUser.id === "admin" ||
    isSelfInspectionGeneralManager(currentUser) ||
    currentUser.selfInspectionApprovalRole === "general_manager" ||
    (orgSafetyInfo.generalManager?.uid && (
      orgSafetyInfo.generalManager.uid === currentUser.id ||
      orgSafetyInfo.generalManager.uid === currentUser.authUid
    )) ||
    (orgSafetyInfo.generalManager?.accountId && (
      orgSafetyInfo.generalManager.accountId === currentUser.id ||
      orgSafetyInfo.generalManager.accountId === currentUser.accountId
    ))
  );

  // 단일 문항 답변 변경
  const handleAnswerChange = (questionId: string, answer: 'normal' | 'deficient' | 'na') => {
    if (isReadOnly) return;
    setResponses(prev => ({
      ...prev,
      [questionId]: {
        ...prev[questionId],
        selectedAnswer: answer
      }
    }));
  };

  // 상세 텍스트 변경
  const handleTextChange = (questionId: string, field: string, value: string) => {
    if (isReadOnly) return;
    setResponses(prev => ({
      ...prev,
      [questionId]: {
        ...prev[questionId],
        [field]: value
      }
    }));
  };

  // 사진 업로드 처리 (Base64)
  const triggerPhotoUpload = (questionId: string) => {
    if (isReadOnly) return;
    activeQuestionIdRef.current = questionId;
    fileInputRef.current?.click();
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (isReadOnly) return;
    const qId = activeQuestionIdRef.current;
    if (!qId || !e.target.files || e.target.files.length === 0) return;

    setUploadingPhotoQuestionId(qId);
    const file = e.target.files[0];
    if (isPdfFile(file)) {
      try {
        const url = await uploadPdfAttachment(file, {
          inspectionId: recordId || assignmentId || ('self_' + templateId + '_' + inspectionDate),
          itemId: qId, quarter: inspectionDate.slice(0, 4) + '-' + Math.ceil(Number(inspectionDate.slice(5, 7)) / 3) + '분기',
          workplaceName: currentUser.siteName || currentUser.workplaceName || siteId || '사업장 미지정'
        });
        setResponses(prev => ({ ...prev, [qId]: { ...prev[qId], photos: [...(prev[qId]?.photos || []), url] } }));
      } catch (err: any) { alert(err.message || 'PDF 업로드 실패'); }
      finally { setUploadingPhotoQuestionId(null); e.target.value = ''; }
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setResponses(prev => {
        const currentPhotos = prev[qId]?.photos || [];
        return {
          ...prev,
          [qId]: {
            ...prev[qId],
            photos: [...currentPhotos, reader.result as string]
          }
        };
      });
      setUploadingPhotoQuestionId(null);
    };
    reader.onerror = () => {
      alert("사진 파일을 읽는 과정에서 에러가 발생했습니다.");
      setUploadingPhotoQuestionId(null);
    };
    reader.readAsDataURL(file);
  };

  const handleRemovePhoto = (questionId: string, photoIdx: number) => {
    if (isReadOnly) return;
    setResponses(prev => {
      const currentPhotos = prev[questionId]?.photos || [];
      return {
        ...prev,
        [questionId]: {
          ...prev[questionId],
          photos: currentPhotos.filter((_, idx) => idx !== photoIdx)
        }
      };
    });
  };

  // 점검자 저장/전자확인 및 제출 처리
  const handleSave = async (submitStatus: 'draft' | 'submitted') => {
    if (!versionData) return;

    const cleanName = inspectorName.replace(/^(\S*(?:공장|사업장))\s*/, "").trim();

    // 제출 시 밸리데이션 검사
    if (submitStatus === "submitted") {
      if (!cleanName) {
        alert("점검 수행자 성명을 올바르게 기입해 주십시오. (사업장명 제외 성명만 기입)");
        return;
      }

      if (!inspectorAgreed) {
        alert("전자확인 필수 확인사항 동의 체크박스에 체크해 주십시오.");
        return;
      }

      // 미흡인 문항 사유 및 사진 필수 검사
      let isValid = true;
      let errorMsg = "";

      for (const cat of versionData.categories) {
        for (const q of cat.questions) {
          const resp = responses[q.questionId];
          if (resp && resp.selectedAnswer === "deficient") {
            if (!resp.deficientDescription?.trim()) {
              isValid = false;
              errorMsg = `[${cat.categoryName}] 분야의 미흡 항목에 대해 구체적인 미흡현상 설명을 작성해 주십시오.`;
              break;
            }
            if (!resp.photos || resp.photos.length === 0) {
              isValid = false;
              errorMsg = `[${cat.categoryName}] 분야의 미흡 항목에 대해 현장 증적 사진을 최소 1장 이상 첨부해 주십시오.`;
              break;
            }
          }
        }
        if (!isValid) break;
      }

      if (!isValid) {
        alert(errorMsg);
        return;
      }
    }

    setSaving(true);
    setSaveStage("verifying_auth");

    try {
      // 1. Firebase Auth 및 User Profile 검증
      const authData = await ensureFirebaseAuthAndProfile(currentUser);

      // 2. 답변 리스트 및 집계
      let normalCount = 0;
      let deficientCount = 0;
      let naCount = 0;
      const responseList: SelfInspectionResponse[] = [];

      versionData.categories.forEach(cat => {
        cat.questions.forEach(q => {
          const resp = responses[q.questionId];
          const answer = resp?.selectedAnswer || "normal";

          if (answer === "normal") normalCount++;
          else if (answer === "deficient") deficientCount++;
          else if (answer === "na") naCount++;

          const formattedPhotos = (resp?.photos || []).map((ph, idx) => ({
            photoId: `ph_${q.questionId}_${idx}_${Date.now()}`,
            fileName: isPdfAttachment(ph) ? pdfAttachmentName(ph) : `photo_${idx}.jpg`,
            downloadUrl: ph,
            uploadedAt: new Date().toISOString(),
            uploadedByUid: currentUser.id
          }));

          responseList.push({
            questionId: q.questionId,
            categoryId: cat.categoryId,
            categoryName: cat.categoryName,
            questionText: q.questionText,
            answerType: q.answerType || "choice",
            riskLevel: q.riskLevel,
            selectedAnswer: answer,
            deficientDescription: resp?.deficientDescription || "",
            location: resp?.location || "",
            immediateAction: resp?.immediateAction || "",
            correctiveActionPlan: resp?.correctiveActionPlan || "",
            photos: formattedPhotos
          });
        });
      });

      const totalActiveQuestions = responseList.length - naCount;
      const calculatedScore = totalActiveQuestions > 0 
        ? Math.round((normalCount / totalActiveQuestions) * 100) 
        : 100;

      const finalRecordId = recordId || `record_${templateId}_${currentUser.workplaceId || "unassigned"}_${Date.now()}`;
      const criticalDefCount = responseList.filter(r => r.selectedAnswer === "deficient" && r.riskLevel === "critical").length;

      // 3. SHA-256 해시 계산
      setSaveStage("calculating_hash");
      const tempPartialRecord: Partial<SelfInspectionRecord> = {
        id: finalRecordId,
        templateId,
        templateVersionId: `${templateId}_v${versionData.version}`,
        assignmentId,
        siteId: currentUser.workplaceId || "W_UNASSIGNED",
        siteName: currentUser.siteName || "자율 수검처",
        inspectionDate,
        inspectionLocation: "",
        inspectorUid: currentUser.id,
        responses: responseList,
        normalCount,
        deficientCount,
        naCount,
        complianceRate: calculatedScore,
        criticalDeficiencyCount: criticalDefCount
      };

      const contentHash = await calculateSelfInspectionContentHash(tempPartialRecord);

      // 4. 전자확인 객체 구성
      let inspectorApprovalVal = recordData?.inspectorApproval || null;

      if (submitStatus === "submitted") {
        const nowIso = new Date().toISOString();
        const effectivePosition = inspectorPosition || getDefaultInspectorPosition(currentUser);
        const organizationFallbackRole = isSelfInspectionGeneralManager(currentUser)
          ? orgSafetyInfo.generalManager?.roleName
          : orgSafetyInfo.safetyManager?.roleName;
        const effectiveOrgRole = getDefaultInspectorOrgRole(currentUser, organizationFallbackRole);

        inspectorApprovalVal = {
          confirmationType: "account",
          signerUid: currentUser.id,
          signerAuthUid: authData.authUid,
          signerAccountId: currentUser.id,
          signerName: cleanName,
          signerPosition: effectivePosition,
          signerOrganizationRole: effectiveOrgRole,
          signerEmail: authData.email,
          authProvider: authData.provider,
          siteId: currentUser.workplaceId || "W_UNASSIGNED",
          siteName: currentUser.siteName || "자율 수검처",
          signatureImageUrl: null,
          signedAt: nowIso,
          clientTimestamp: nowIso,
          contentHash,
          contentHashAlgorithm: "SHA-256",
          status: "signed"
        };
      }

      const newRecord: SelfInspectionRecord = {
        id: finalRecordId,
        templateId,
        templateVersionId: `${templateId}_v${versionData.version}`,
        templateTitle: versionData.title,
        version: versionData.version,
        assignmentId,
        siteId: currentUser.workplaceId || "W_UNASSIGNED",
        siteName: currentUser.siteName || "자율 수검처",
        inspectionType: "self",
        inspectionDate,
        inspectorName: cleanName,
        inspectorUid: currentUser.id,
        responses: responseList,
        score: calculatedScore,
        complianceRate: calculatedScore,
        status: submitStatus === "submitted" ? "submitted" : "draft",
        
        totalCount: responseList.length,
        normalCount,
        deficientCount,
        naCount,
        unansweredCount: responseList.length - (normalCount + deficientCount + naCount),
        criticalDeficiencyCount: criticalDefCount,

        inspectorApproval: inspectorApprovalVal,
        generalManagerApproval: recordData?.generalManagerApproval || null,
        signedContentHash: contentHash,

        createdAt: recordData?.createdAt || new Date().toISOString(),
        createdByUid: recordData?.createdByUid || currentUser.id,
        updatedAt: new Date().toISOString(),
        updatedByUid: currentUser.id
      };

      // 5. Firestore 레코드 및 부가 데이터 저장
      setSaveStage("saving_core");
      const saveRes = await saveSelfInspectionRecord(newRecord, currentUser);

      setSaveStage("complete");

      if (submitStatus === "submitted") {
        // 저장 직후 로컬 상태도 submitted 레코드로 승격시켜 2단계 결재 조건을 즉시 충족시킵니다.
        // 기존에는 Firestore 저장 후 곧바로 onClose()하여 같은 화면에서 2단계가 영원히 대기처럼 보였습니다.
        setRecordData(newRecord);
        setCalculatedHash(contentHash);

        if (isEligibleGeneralManager) {
          // 총괄책임자 계정이 직접 1단계 전자확인을 수행한 경우,
          // 폼을 닫지 않고 즉시 2단계 전자결재 UI를 활성화합니다.
          setGeneralManagerName(
            (currentUserIsGeneralManager && sessionNameIsWorkplacePlaceholder && generalManagerOrgName)
              ? generalManagerOrgName
              : (currentUser.displayName || currentUser.name || cleanName)
          );
          setGeneralManagerPosition(currentUser.position || "안전보건총괄책임자");
          setGeneralManagerAgreed(false);

          alert(
            "1단계 점검자 전자확인이 완료되었습니다!\n" +
            "현재 계정은 안전보건총괄책임자로 확인되어 2단계 전자결재가 바로 활성화됩니다." +
            (saveRes.syncWarning ? `\n\n[참고] ${saveRes.syncWarning}` : "")
          );
          return;
        }

        alert(
          "자체점검표의 계정 기반 전자확인이 완료되었습니다!\n" +
          "안전보건총괄책임자 결재 요청 상태로 전송되었습니다." +
          (saveRes.syncWarning ? `\n\n[참고] ${saveRes.syncWarning}` : "")
        );
        onClose();
        return;
      }

      alert("현재 점검 내용이 임시저장 되었습니다.");
      onClose();
    } catch (err: any) {
      console.error(err);
      alert("저장 및 전자확인 처리 중 오류가 발생했습니다: " + err.message);
    } finally {
      setSaving(false);
      setSaveStage("idle");
    }
  };

  // 안전보건총괄책임자 결재 승인 및 반려 제어
  const handleGeneralManagerAction = async (action: "approve" | "return") => {
    if (!recordData) return;

    const cleanGmName = generalManagerName.replace(/^(\S*(?:공장|사업장))\s*/, "").trim();

    if (action === "approve") {
      if (!cleanGmName) {
        alert("결재자 성명을 입력해 주십시오. (사업장명 제외 성명만 기입)");
        return;
      }
      if (!generalManagerAgreed) {
        alert("전자결재 승인 동의 체크박스에 체크해 주십시오.");
        return;
      }
    } else {
      if (!returnReason.trim()) {
        alert("반려 처리를 진행하려면 반려 사유를 상세하게 기입해 주십시오.");
        return;
      }
    }

    setSaving(true);
    setSaveStage("verifying_auth");

    try {
      const authData = await ensureFirebaseAuthAndProfile(currentUser);
      const nowIso = new Date().toISOString();

      setSaveStage("calculating_hash");
      const currentHashHex = await calculateSelfInspectionContentHash(recordData);

      let updatedGeneralManagerApproval = null;
      let updatedInspectorApproval = recordData.inspectorApproval;

      if (action === "approve") {
        updatedGeneralManagerApproval = {
          confirmationType: "account" as const,
          approverUid: currentUser.id,
          approverAuthUid: authData.authUid,
          approverAccountId: currentUser.id,
          approverName: cleanGmName,
          approverPosition: generalManagerPosition || currentUser.position || "안전보건총괄책임자",
          approverOrganizationRole: orgSafetyInfo.generalManager?.roleName || "안전보건총괄책임자(공장장)",
          approverEmail: authData.email,
          authProvider: authData.provider,
          siteId: recordData.siteId,
          siteName: recordData.siteName,
          signatureImageUrl: null,
          approvedAt: nowIso,
          contentHash: currentHashHex,
          contentHashAlgorithm: "SHA-256",
          approvalComment: approvalComment || "특이사항 없음 및 승인 완료 처리함",
          status: "approved" as const
        };
      } else {
        // 반려 시 점검자 전자확인을 무효 처리
        updatedInspectorApproval = null;
        updatedGeneralManagerApproval = {
          confirmationType: "account" as const,
          approverUid: currentUser.id,
          approverAuthUid: authData.authUid,
          approverAccountId: currentUser.id,
          approverName: cleanGmName,
          approverPosition: generalManagerPosition || currentUser.position || "안전보건총괄책임자",
          approverOrganizationRole: orgSafetyInfo.generalManager?.roleName || "안전보건총괄책임자(공장장)",
          approverEmail: authData.email,
          authProvider: authData.provider,
          siteId: recordData.siteId,
          siteName: recordData.siteName,
          signatureImageUrl: null,
          approvedAt: nowIso,
          contentHash: currentHashHex,
          contentHashAlgorithm: "SHA-256",
          approvalComment: "",
          status: "returned" as const,
          returnReason
        };
      }

      const updatedRecord: SelfInspectionRecord = {
        ...recordData,
        status: action === "approve" ? "confirmed" : "returned",
        returnReason: action === "return" ? returnReason : "",
        inspectorApproval: updatedInspectorApproval,
        generalManagerApproval: updatedGeneralManagerApproval,
        updatedAt: nowIso,
        updatedByUid: currentUser.id
      };

      setSaveStage("saving_core");
      const saveRes = await saveSelfInspectionRecord(updatedRecord, currentUser);

      setSaveStage("complete");

      if (action === "approve") {
        alert(
          "안전보건총괄책임자의 계정 기반 전자결재 승인이 확정 등록되었습니다!" +
          (saveRes.syncWarning ? `\n\n[참고] ${saveRes.syncWarning}` : "")
        );
      } else {
        alert(`자체점검이 반려되어 현장 담당자에게 회송 조치되었습니다.\n반려 사유: ${returnReason}`);
      }

      onClose();
    } catch (err: any) {
      console.error(err);
      alert("결재 처리 과정에서 에러가 발생했습니다: " + err.message);
    } finally {
      setSaving(false);
      setSaveStage("idle");
    }
  };

  if (loading) {
    return (
      <div className="py-24 bg-white border border-slate-200 rounded-3xl text-center flex flex-col items-center justify-center max-w-7xl mx-auto shadow-xs">
        <Loader2 className="w-9 h-9 text-indigo-500 animate-spin" />
        <p className="text-xs text-slate-500 font-bold mt-3">수검 양식을 가동 및 전개 중입니다...</p>
      </div>
    );
  }

  if (!versionData) return null;

  return (
    <div className="space-y-6 max-w-7xl mx-auto text-left">
      {/* 최상단 서식 정보 및 통제 바 */}
      <div className="bg-white rounded-3xl border border-slate-200 p-5 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="bg-indigo-50 text-indigo-600 p-3 rounded-2xl shrink-0 mt-0.5">
            <ClipboardCheck className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-base font-black text-slate-800 leading-tight">
              {versionData.title}
            </h3>
            <p className="text-[10.5px] text-slate-400 font-bold mt-1.5">
              양식 고유코드: <code className="bg-slate-100 px-1 font-mono rounded text-slate-600">{versionData.id}</code> • 문항 {versionData.totalQuestionCount}개 적재됨
            </p>
          </div>
        </div>

        {/* 상단 폼 정보 (점검자, 직책, 일자) */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <span className="text-[10.5px] font-black text-slate-500 shrink-0">점검수행인:</span>
            <input
              type="text"
              value={inspectorName}
              onChange={(e) => setInspectorName(e.target.value)}
              disabled={isReadOnly}
              placeholder="성명"
              className="border border-slate-200 rounded-xl px-3 py-1.5 text-xs focus:ring-2 focus:ring-indigo-500/20 outline-none font-bold text-slate-700 w-28 text-center disabled:bg-slate-50 disabled:text-slate-400"
            />
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[10.5px] font-black text-slate-500 shrink-0">직책:</span>
            <input
              type="text"
              value={inspectorPosition}
              onChange={(e) => setInspectorPosition(e.target.value)}
              disabled={isReadOnly}
              placeholder="직책 (예: 관리감독자)"
              className="border border-slate-200 rounded-xl px-3 py-1.5 text-xs focus:ring-2 focus:ring-indigo-500/20 outline-none font-bold text-slate-700 w-32 text-center disabled:bg-slate-50 disabled:text-slate-400"
            />
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[10.5px] font-black text-slate-500 shrink-0">점검수행일:</span>
            <input
              type="date"
              value={inspectionDate}
              onChange={(e) => setInspectionDate(e.target.value)}
              disabled={isReadOnly}
              className="border border-slate-200 rounded-xl px-3 py-1.5 text-xs focus:ring-2 focus:ring-indigo-500/20 outline-none font-bold text-slate-700 text-center disabled:bg-slate-50 disabled:text-slate-400"
            />
          </div>
        </div>
      </div>

      {/* 안내 주의 배너 */}
      <div className="bg-indigo-50/50 border border-indigo-100 rounded-2xl p-4 flex gap-3 text-indigo-950">
        <Info className="w-5 h-5 text-indigo-500 shrink-0 mt-0.5" />
        <div>
          <p className="text-[11px] leading-relaxed text-indigo-800 font-bold">
            각 문항에 대해 꼼꼼하게 검토하고 등급을 클릭해 주십시오. 
            <strong>'미흡' 등급으로 판독되는 사안에 대해서는 반드시 '구체적 결함 설명'과 '현장 증적 사진'을 작성/첨부하셔야 계정 기반 전자확인이 승인됩니다.</strong> 
            전자확인 완료 후 안전보건총괄책임자 결재 단계로 자동 송부됩니다.
          </p>
        </div>
      </div>

      {/* 결재 반려 사유 안내 배너 */}
      {recordData?.status === "returned" && recordData?.returnReason && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex gap-3 text-amber-950">
          <AlertTriangle className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
          <div>
            <p className="text-xs font-black text-amber-900">결재 반려 사유 안내 (회송됨)</p>
            <p className="text-[11px] leading-relaxed text-amber-700 mt-1 font-bold">
              총괄책임자 반려의견: <span className="underline decoration-amber-400 decoration-2 font-black text-amber-900">{recordData.returnReason}</span>
            </p>
            <p className="text-[10px] text-amber-600 font-bold mt-1.5">
              * 문항 답변 및 사유를 보강/수정한 후 점검자 전자확인을 다시 완료하여 최종 제출해 주시기 바랍니다.
            </p>
          </div>
        </div>
      )}

      {/* SHA-256 데이터 위변조 정합성 검증 배너 */}
      {recordData?.inspectorApproval && (
        <div className={`p-4 rounded-2xl border flex items-center gap-3 ${
          hashMatches 
            ? "bg-emerald-50 border-emerald-100 text-emerald-800" 
            : "bg-rose-50 border-rose-100 text-rose-800"
        }`}>
          {hashMatches ? (
            <>
              <ShieldCheck className="w-5 h-5 text-emerald-600 shrink-0" />
              <div className="text-xs">
                <p className="font-black text-emerald-900">✓ SHA-256 전자확인 데이터 무결성 검증 완료</p>
                <p className="text-[10px] text-emerald-600 mt-0.5 font-semibold">
                  전자확인 당시 기록 상태와 현재 수검 데이터가 100% 동일함이 검증되었습니다. (SHA-256 해시: <code className="bg-emerald-100/60 px-1 font-mono rounded text-emerald-800">{recordData.signedContentHash || recordData.inspectorApproval.contentHash}</code>)
                </p>
              </div>
            </>
          ) : (
            <>
              <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0" />
              <div className="text-xs">
                <p className="font-black text-rose-900">⚠️ 경고: 전자확인 이후 점검내용 변경 감지됨!</p>
                <p className="text-[10px] text-rose-600 mt-0.5 font-bold">
                  주의: 전자확인 시점의 해시값({recordData.signedContentHash || recordData.inspectorApproval.contentHash})과 현재 데이터 재산출 해시값({calculatedHash})이 다릅니다. 점검내용이 변경되었으므로 재확인이 필요합니다.
                </p>
              </div>
            </>
          )}
        </div>
      )}

      {/* 문항 목록 분야별 전개 */}
      <div className="space-y-6">
        {versionData.categories.map((cat, cIdx) => (
          <div key={cat.categoryId} className="bg-white rounded-3xl border border-slate-200 p-5 shadow-xs space-y-4">
            <div className="border-b border-slate-100 pb-3">
              <span className="bg-indigo-100/70 text-indigo-700 text-[9px] font-black px-2 py-0.5 rounded-md uppercase tracking-wider">
                Category {cIdx + 1}
              </span>
              <h4 className="text-sm font-black text-slate-800 mt-1 leading-tight">{cat.categoryName}</h4>
              {cat.categoryDescription && (
                <p className="text-[10.5px] text-slate-400 font-bold mt-1">{cat.categoryDescription}</p>
              )}
            </div>

            <div className="divide-y divide-slate-100">
              {cat.questions.map((q, qIdx) => {
                const resp = responses[q.questionId] || { selectedAnswer: "normal", photos: [] };
                const isDeficient = resp.selectedAnswer === "deficient";

                return (
                  <div key={q.questionId} className="py-5 first:pt-0 last:pb-0 space-y-4">
                    <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                      <div className="flex items-start gap-3">
                        <span className="text-slate-400 font-mono font-black text-xs mt-0.5">
                          {String(qIdx + 1).padStart(2, "0")}
                        </span>
                        <div className="space-y-1.5">
                          <p className="text-xs font-black text-slate-800 leading-relaxed max-w-3xl">
                            {q.questionText}
                          </p>
                          {q.guidance && (
                            <p className="text-[10px] text-slate-400 font-bold leading-relaxed">
                              💡 {q.guidance}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl self-start lg:self-auto shrink-0 select-none">
                        <button
                          type="button"
                          disabled={isReadOnly}
                          onClick={() => handleAnswerChange(q.questionId, "normal")}
                          className={`px-3 py-1.5 rounded-lg text-[10.5px] font-black transition cursor-pointer flex items-center gap-1 ${
                            resp.selectedAnswer === "normal"
                              ? "bg-emerald-600 text-white shadow-3xs"
                              : "text-slate-500 hover:text-slate-800"
                          } disabled:opacity-60 disabled:cursor-not-allowed`}
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>양호</span>
                        </button>
                        <button
                          type="button"
                          disabled={isReadOnly}
                          onClick={() => handleAnswerChange(q.questionId, "deficient")}
                          className={`px-3 py-1.5 rounded-lg text-[10.5px] font-black transition cursor-pointer flex items-center gap-1 ${
                            resp.selectedAnswer === "deficient"
                              ? "bg-rose-600 text-white shadow-3xs"
                              : "text-slate-500 hover:text-slate-800"
                          } disabled:opacity-60 disabled:cursor-not-allowed`}
                        >
                          <AlertTriangle className="w-3.5 h-3.5" />
                          <span>미흡</span>
                        </button>
                        <button
                          type="button"
                          disabled={isReadOnly}
                          onClick={() => handleAnswerChange(q.questionId, "na")}
                          className={`px-3 py-1.5 rounded-lg text-[10.5px] font-black transition cursor-pointer ${
                            resp.selectedAnswer === "na"
                              ? "bg-slate-500 text-white shadow-3xs"
                              : "text-slate-500 hover:text-slate-800"
                          } disabled:opacity-60 disabled:cursor-not-allowed`}
                        >
                          <span>해당없음</span>
                        </button>
                      </div>
                    </div>

                    {isDeficient && (
                      <div className="bg-slate-50 border border-slate-200/60 rounded-2xl p-4.5 space-y-4 ml-6 animate-fade-in text-xs text-slate-600">
                        <div className="flex items-center gap-1.5 text-rose-600 font-black mb-1 border-b border-slate-200/60 pb-1.5">
                          <AlertTriangle className="w-4 h-4" />
                          <span>부적합 지적사항 상세 보고 기재 (필수)</span>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          <div className="space-y-1.5">
                            <label className="text-[10.5px] font-black text-slate-700 block">미흡 현상 설명 <span className="text-rose-500">*</span></label>
                            <input
                              type="text"
                              value={resp.deficientDescription}
                              onChange={(e) => handleTextChange(q.questionId, "deficientDescription", e.target.value)}
                              disabled={isReadOnly}
                              placeholder="예: 집진기 하부 밸브 크랙으로 내부 분말 분진 누출 미세 확인됨"
                              className="w-full border border-slate-200 rounded-xl px-3 py-2 text-xs focus:ring-2 focus:ring-indigo-500/20 outline-none font-bold bg-white disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                            />
                          </div>

                          <div className="space-y-1.5">
                            <label className="text-[10.5px] font-black text-slate-700 block">발견 세부 위치</label>
                            <input
                              type="text"
                              value={resp.location}
                              onChange={(e) => handleTextChange(q.questionId, "location", e.target.value)}
                              disabled={isReadOnly}
                              placeholder="예: 공장 2층 믹싱 사일로 하부 배관실"
                              className="w-full border border-slate-200 rounded-xl px-3 py-2 text-xs focus:ring-2 focus:ring-indigo-500/20 outline-none font-bold bg-white disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          <div className="space-y-1.5">
                            <label className="text-[10.5px] font-black text-slate-700 block">즉시 임시 조치내용</label>
                            <input
                              type="text"
                              value={resp.immediateAction}
                              onChange={(e) => handleTextChange(q.questionId, "immediateAction", e.target.value)}
                              disabled={isReadOnly}
                              placeholder="예: 누출 부위 방폭형 테이프로 임시 보수 및 주변 청소 완료"
                              className="w-full border border-slate-200 rounded-xl px-3 py-2 text-xs focus:ring-2 focus:ring-indigo-500/20 outline-none font-bold bg-white disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                            />
                          </div>

                          <div className="space-y-1.5">
                            <label className="text-[10.5px] font-black text-slate-700 block">근본 대책 및 중장기 개선 계획</label>
                            <input
                              type="text"
                              value={resp.correctiveActionPlan}
                              onChange={(e) => handleTextChange(q.questionId, "correctiveActionPlan", e.target.value)}
                              disabled={isReadOnly}
                              placeholder="예: 교체 밸브 자재 청구 발주 및 다음 주 정비 시 신규 교체 장착 예정"
                              className="w-full border border-slate-200 rounded-xl px-3 py-2 text-xs focus:ring-2 focus:ring-indigo-500/20 outline-none font-bold bg-white disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                            />
                          </div>
                        </div>

                        <div className="space-y-2 pt-1 border-t border-slate-200/60">
                          <label className="text-[10.5px] font-black text-slate-700 block">현장 미흡 실태 증적 사진 <span className="text-rose-500">*</span></label>
                          
                          <div className="flex flex-wrap gap-2 items-center">
                            {resp.photos.map((ph, idx) => (
                              <div key={idx} className="relative w-16 h-16 border border-slate-300 rounded-lg overflow-hidden group">
                                <PhotoImage photo={ph} alt="증적" className="w-full h-full object-cover" />
                                {!isReadOnly && (
                                  <button
                                    type="button"
                                    onClick={() => handleRemovePhoto(q.questionId, idx)}
                                    className="absolute top-0.5 right-0.5 bg-black/60 text-white rounded-full p-0.5 hover:bg-black/80 transition"
                                  >
                                    <X className="w-3 h-3" />
                                  </button>
                                )}
                              </div>
                            ))}

                            {!isReadOnly && resp.photos.length < 3 && (
                              <div
                                onClick={() => triggerPhotoUpload(q.questionId)}
                                className="w-16 h-16 border-2 border-dashed border-slate-300 hover:border-indigo-400 bg-white hover:bg-indigo-50/25 rounded-lg flex flex-col items-center justify-center cursor-pointer transition text-slate-400"
                              >
                                {uploadingPhotoQuestionId === q.questionId ? (
                                  <Loader2 className="w-4 h-4 text-indigo-500 animate-spin" />
                                ) : (
                                  <>
                                    <Camera className="w-4 h-4 text-slate-400" />
                                    <span className="text-[8px] font-black text-slate-400 mt-1">사진·PDF</span>
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {/* ==================== 2단계 로그인 계정 기반 전자확인 / 전자결재 (Account Electronic Confirmation) ==================== */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        
        {/* 1단계: 현장 점검수행자 전자확인 */}
        <div className="bg-white rounded-3xl border border-slate-200 p-5 shadow-xs flex flex-col space-y-4">
          <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
            <UserCheck className="w-5 h-5 text-indigo-500" />
            <h4 className="text-sm font-black text-slate-800">1단계: 현장 점검수행자 전자확인</h4>
          </div>

          {recordData?.inspectorApproval ? (
            // 점검자 전자확인 완료 상태
            <div className="space-y-3 flex-1 flex flex-col justify-between">
              <div className="bg-indigo-50/60 border border-indigo-100 p-4 rounded-2xl space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="bg-indigo-600 text-white font-black px-2 py-0.5 rounded text-[10px]">전자확인 완료</span>
                  {recordData.inspectorApproval.confirmationType === "legacy_image" && (
                    <span className="bg-slate-200 text-slate-600 font-bold px-1.5 py-0.5 rounded text-[9.5px]">기존 이미지 서명</span>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2 pt-1 text-slate-700">
                  <p>성명: <span className="font-black text-slate-900">{recordData.inspectorApproval.signerName}</span></p>
                  <p>직책: <span className="font-bold text-slate-800">{recordData.inspectorApproval.signerPosition || "담당자"}</span></p>
                  <p>역할: <span className="font-bold text-slate-800">{recordData.inspectorApproval.signerOrganizationRole || "안전보건관리담당자"}</span></p>
                  <p>계정 ID: <code className="bg-white/80 px-1 font-mono text-[10px] rounded text-indigo-900">{recordData.inspectorApproval.signerAccountId || recordData.inspectorApproval.signerUid}</code></p>
                  <p className="col-span-2">이메일: <span className="font-mono text-slate-700">{recordData.inspectorApproval.signerEmail || "계정 미인증"}</span></p>
                  <p className="col-span-2">확인일시: <span className="font-mono font-bold text-slate-700">{new Date(recordData.inspectorApproval.signedAt).toLocaleString()}</span></p>
                </div>
                {recordData.inspectorApproval.contentHash && (
                  <p className="text-[10px] text-indigo-700 font-mono bg-white/70 p-1.5 rounded border border-indigo-100 break-all mt-1">
                    SHA-256 해시: {recordData.inspectorApproval.contentHash}
                  </p>
                )}
              </div>

              {/* 기존 레거시 서명 이미지가 있는 경우 보존 표시 */}
              {recordData.inspectorApproval.signatureImageUrl && (
                <div className="border border-slate-100 rounded-2xl p-2 bg-slate-50 flex items-center justify-center h-28">
                  <img 
                    src={recordData.inspectorApproval.signatureImageUrl} 
                    alt="레거시 서명" 
                    className="max-h-full max-w-full object-contain"
                    referrerPolicy="no-referrer"
                  />
                </div>
              )}

              <div className="bg-indigo-50 border border-indigo-100 rounded-xl p-2.5 flex items-center gap-2 text-indigo-800 text-[11px] font-bold">
                <Lock className="w-4 h-4 text-indigo-500 shrink-0" />
                <span>점검자 전자확인 완료 • 내용 변경 시 재확인이 필요합니다</span>
              </div>
            </div>
          ) : (
            // 점검자 전자확인 대기/작성 폼
            <div className="space-y-4 flex-1 flex flex-col justify-between text-xs">
              <div className="bg-slate-50 border border-slate-200/80 p-4 rounded-2xl space-y-3">
                <div className="flex items-center gap-2 text-slate-700 font-bold border-b border-slate-200/60 pb-2">
                  <BadgeCheck className="w-4 h-4 text-indigo-500" />
                  <span>로그인 계정 승인 정보</span>
                </div>
                <div className="grid grid-cols-2 gap-2 text-[11px] text-slate-600">
                  <p>성명: <span className="font-black text-slate-900">{
                    inspectorName ||
                    (currentUserIsGeneralManager && sessionNameIsWorkplacePlaceholder ? generalManagerOrgName : '') ||
                    currentUser.displayName ||
                    currentUser.name ||
                    "점검자"
                  }</span></p>
                  <p>직책: <span className="font-bold text-slate-800">{inspectorPosition}</span></p>
                  <p>조직 역할: <span className="font-bold text-slate-800">{getDefaultInspectorOrgRole(
                    currentUser,
                    isSelfInspectionGeneralManager(currentUser)
                      ? orgSafetyInfo.generalManager?.roleName
                      : orgSafetyInfo.safetyManager?.roleName
                  )}</span></p>
                  <p>계정 ID: <code className="bg-slate-200 px-1 font-mono text-[10px] rounded text-slate-800">{currentUser.id}</code></p>
                  <p className="col-span-2">이메일: <span className="font-mono text-slate-700">{currentUser.email || currentUser.authEmail || "계정 미인증"}</span></p>
                  <p className="col-span-2">소속 사업장: <span className="font-bold text-slate-800">{currentUser.siteName || recordData?.siteName || "사업장"}</span></p>
                </div>
              </div>

              <div className="space-y-2">
                <div className="bg-indigo-50/50 border border-indigo-100 p-3 rounded-xl text-[11px] text-indigo-900 leading-relaxed font-bold">
                  “본인은 위 자체점검 내용을 직접 확인하였으며, 작성한 점검결과와 미흡사항 및 개선계획이 사실과 다름없음을 확인합니다.”
                </div>

                <label className="flex items-center gap-2 cursor-pointer p-2 rounded-xl hover:bg-slate-50 transition select-none">
                  <input 
                    type="checkbox"
                    checked={inspectorAgreed}
                    onChange={(e) => setInspectorAgreed(e.target.checked)}
                    className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                  />
                  <span className="text-xs font-black text-slate-800">위 내용을 확인하였습니다. (필수 동의)</span>
                </label>
              </div>

              <button
                type="button"
                onClick={() => handleSave("submitted")}
                disabled={saving || !inspectorAgreed}
                className="w-full bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700 disabled:bg-slate-200 disabled:text-slate-400 text-white font-black text-xs py-3 rounded-xl transition shadow-sm flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
              >
                {saving ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>
                      {saveStage === "verifying_auth" && "클라우드 계정 검증 중..."}
                      {saveStage === "calculating_hash" && "SHA-256 해시 생성 중..."}
                      {saveStage === "saving_core" && "전자확인 및 대장 저장 중..."}
                      {saveStage === "idle" && "처리 중..."}
                    </span>
                  </>
                ) : (
                  <>
                    <UserCheck className="w-4 h-4" />
                    <span>점검자 전자확인 및 결재 요청</span>
                  </>
                )}
              </button>
            </div>
          )}
        </div>

        {/* 2단계: 안전보건총괄책임자 전자결재 */}
        <div className="bg-white rounded-3xl border border-slate-200 p-5 shadow-xs flex flex-col space-y-4">
          <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
            <ShieldCheck className="w-5 h-5 text-emerald-500" />
            <h4 className="text-sm font-black text-slate-800">2단계: 안전보건총괄책임자 전자결재</h4>
          </div>

          {!recordData || recordData.status === "draft" ? (
            // 1단계 제출 전 대기 상태
            <div className="flex-1 flex flex-col items-center justify-center text-center p-8 bg-slate-50 rounded-2xl border border-dashed border-slate-200">
              <Lock className="w-8 h-8 text-slate-300 animate-pulse mb-2" />
              <p className="text-xs font-bold text-slate-400 leading-normal">
                현장 점검수행자가 점검표 전자확인을 완료하고 <br />
                제출하면 안전보건총괄책임자 결재 심사가 활성화됩니다.
              </p>
            </div>
          ) : recordData.status === "submitted" ? (
            // 전자결재 승인 / 반려 폼
            <div className="space-y-4 flex-1 flex flex-col justify-between text-xs text-slate-600">
              {!isEligibleGeneralManager ? (
                // 책임자 계정이 아니거나 권한이 없는 경우
                <div className="flex-1 flex flex-col items-center justify-center text-center p-6 bg-amber-50 border border-amber-200 rounded-2xl text-amber-900 space-y-2">
                  <AlertTriangle className="w-8 h-8 text-amber-500" />
                  <p className="font-black text-xs">안전보건총괄책임자 권한 검증</p>
                  <p className="text-[11px] text-amber-800 font-bold leading-normal max-w-xs">
                    해당 사업장의 안전보건총괄책임자 계정이 등록되어 있지 않거나 접근 권한이 없습니다. <br />
                    사업장현황 조직도와 사용자 계정 연결상태를 확인해 주세요.
                  </p>
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-4 bg-slate-50 p-2.5 rounded-xl border border-slate-200/50">
                    <span className="font-bold text-slate-500 shrink-0">결재 처리 유형 선택:</span>
                    <div className="flex gap-2 shrink-0 select-none">
                      <button 
                        type="button"
                        onClick={() => setGmMode("approve")}
                        className={`px-3 py-1.5 rounded-lg text-xs font-black transition cursor-pointer ${
                          gmMode === "approve" 
                            ? "bg-emerald-600 text-white shadow-3xs" 
                            : "bg-slate-200/70 text-slate-600 hover:bg-slate-200"
                        }`}
                      >
                        전자결재 승인
                      </button>
                      <button 
                        type="button"
                        onClick={() => setGmMode("return")}
                        className={`px-3 py-1.5 rounded-lg text-xs font-black transition cursor-pointer ${
                          gmMode === "return" 
                            ? "bg-rose-600 text-white shadow-3xs" 
                            : "bg-slate-200/70 text-slate-600 hover:bg-slate-200"
                        }`}
                      >
                        결재 반려 회송
                      </button>
                    </div>
                  </div>

                  {gmMode === "approve" ? (
                    // 승인 모드
                    <div className="space-y-3 flex-1 flex flex-col justify-between">
                      <div className="bg-slate-50 border border-slate-200/80 p-3.5 rounded-2xl space-y-2">
                        <div className="flex items-center gap-2 text-slate-700 font-bold border-b border-slate-200/60 pb-1.5">
                          <BadgeCheck className="w-4 h-4 text-emerald-600" />
                          <span>결재자 계정 승인 정보</span>
                        </div>
                        <div className="grid grid-cols-2 gap-2 text-[11px] text-slate-600">
                          <p>성명: <span className="font-black text-slate-900">{generalManagerName || currentUser.name}</span></p>
                          <p>직책: <span className="font-bold text-slate-800">{generalManagerPosition}</span></p>
                          <p>조직 역할: <span className="font-bold text-slate-800">{orgSafetyInfo.generalManager?.roleName || "안전보건총괄책임자(공장장)"}</span></p>
                          <p>계정 ID: <code className="bg-slate-200 px-1 font-mono text-[10px] rounded text-slate-800">{currentUser.id}</code></p>
                          <p className="col-span-2">이메일: <span className="font-mono text-slate-700">{currentUser.email || currentUser.authEmail || "계정 미인증"}</span></p>
                        </div>
                      </div>

                      <div className="space-y-1">
                        <label className="text-[10.5px] font-black text-slate-500 block">승인 코멘트 / 보완 검토의견</label>
                        <input 
                          type="text" 
                          value={approvalComment} 
                          onChange={(e) => setApprovalComment(e.target.value)}
                          placeholder="특이사항 없음 및 승인 완료 처리함"
                          className="w-full border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-bold text-slate-700 outline-none focus:ring-2 focus:ring-emerald-500/20 bg-white"
                        />
                      </div>

                      <div className="space-y-2">
                        <div className="bg-emerald-50/60 border border-emerald-100 p-3 rounded-xl text-[11px] text-emerald-950 leading-relaxed font-bold">
                          “본인은 위 자체점검 결과와 미흡사항 및 개선조치 계획을 확인하였으며, 안전보건총괄책임자로서 이를 승인합니다.”
                        </div>

                        <label className="flex items-center gap-2 cursor-pointer p-2 rounded-xl hover:bg-slate-50 transition select-none">
                          <input 
                            type="checkbox"
                            checked={generalManagerAgreed}
                            onChange={(e) => setGeneralManagerAgreed(e.target.checked)}
                            className="w-4 h-4 rounded text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                          />
                          <span className="text-xs font-black text-slate-800">위 점검결과를 확인하고 승인합니다. (필수 동의)</span>
                        </label>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleGeneralManagerAction("approve")}
                        disabled={saving || !generalManagerAgreed}
                        className="w-full bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 disabled:bg-slate-200 disabled:text-slate-400 text-white font-black text-xs py-3 rounded-xl transition shadow-sm flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
                      >
                        {saving ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>승인 처리 중...</span>
                          </>
                        ) : (
                          <>
                            <ShieldCheck className="w-4 h-4" />
                            <span>전자결재 승인 확정</span>
                          </>
                        )}
                      </button>
                    </div>
                  ) : (
                    // 반려 모드
                    <div className="space-y-4 flex-1 flex flex-col justify-between">
                      <div className="bg-rose-50/70 border border-rose-100 rounded-xl p-3 text-[11px] text-rose-800 leading-normal font-bold">
                        * 결재 반려 회송 시 기존의 점검자 전자확인이 무효화 처리되며, 점검 답변 수정 권한이 수행자에게 이관됩니다. 반려 사유를 꼭 입력해 주십시오.
                      </div>

                      <div className="space-y-1 flex-1">
                        <label className="text-[10.5px] font-black text-slate-500 block">상세 반려 사유 및 보완요청 내용 <span className="text-rose-500">*</span></label>
                        <textarea 
                          rows={4}
                          value={returnReason} 
                          onChange={(e) => setReturnReason(e.target.value)}
                          placeholder="여기에 구체적인 보완 지시사항이나 반려 의견을 작성하십시오..."
                          className="w-full border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold text-slate-700 outline-none focus:ring-2 focus:ring-rose-500/20 bg-white"
                        />
                      </div>

                      <button
                        type="button"
                        onClick={() => handleGeneralManagerAction("return")}
                        disabled={saving}
                        className="w-full bg-rose-600 hover:bg-rose-500 active:bg-rose-700 disabled:bg-slate-200 text-white font-black text-xs py-3 rounded-xl transition shadow-sm flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
                        <span>점검서 반려 및 현장 회송 처리</span>
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          ) : (
            // 승인 완료 혹은 반려 완료 기록 상태 표시
            <div className="space-y-3 flex-1 flex flex-col justify-between">
              <div className={`p-4 rounded-2xl space-y-2 text-xs ${
                recordData.status === "confirmed" ? "bg-emerald-50/70 border border-emerald-100 text-emerald-950" : "bg-rose-50/70 border border-rose-100 text-rose-950"
              }`}>
                <div className="flex items-center justify-between border-b border-emerald-200/50 pb-2">
                  <span className="font-bold">
                    처리상태: <span className="font-black underline">{recordData.status === "confirmed" ? "결재 승인 완료" : "결재 반려 회송"}</span>
                  </span>
                  <span className="text-[10px] bg-white/80 px-2 py-0.5 rounded font-bold">계정 기반 전자결재</span>
                </div>

                <div className="grid grid-cols-2 gap-2 text-[11px] pt-1">
                  <p>결재인: <span className="font-black">{recordData.generalManagerApproval?.approverName}</span></p>
                  <p>직책: <span className="font-bold">{recordData.generalManagerApproval?.approverPosition}</span></p>
                  <p className="col-span-2">이메일: <span className="font-mono">{recordData.generalManagerApproval?.approverEmail || "계정 미인증"}</span></p>
                  {recordData.generalManagerApproval?.approvedAt && (
                    <p className="col-span-2 font-mono text-[10.5px]">
                      처리일시: {new Date(recordData.generalManagerApproval.approvedAt).toLocaleString()}
                    </p>
                  )}
                </div>

                {recordData.generalManagerApproval?.approvalComment && (
                  <p className="bg-white/80 p-2.5 rounded-xl mt-1 border border-emerald-100 text-[11px]">
                    검토의견: <span className="font-bold text-emerald-900">{recordData.generalManagerApproval.approvalComment}</span>
                  </p>
                )}
                {recordData.returnReason && (
                  <p className="bg-white/80 p-2.5 rounded-xl mt-1 border border-rose-100 text-[11px]">
                    반려의견: <span className="font-bold text-rose-900">{recordData.returnReason}</span>
                  </p>
                )}
              </div>

              <div className={`rounded-xl p-2.5 flex items-center gap-2 text-[11px] font-bold ${
                recordData.status === "confirmed" ? "bg-emerald-100/50 border border-emerald-200 text-emerald-800" : "bg-amber-100/50 border border-amber-200 text-amber-800"
              }`}>
                <Lock className="w-4 h-4 shrink-0" />
                <span>{recordData.status === "confirmed" ? "최종 승인 종결됨" : "반려 회송 처리됨"}</span>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 숨겨진 전역 사진 인풋 브릿지 */}
      <input
        type="file"
        ref={fileInputRef}
        onChange={handlePhotoUpload}
        accept={EVIDENCE_ACCEPT}
        className="hidden"
      />

      {/* 하단 취소 / 저장 / 제출 최종 제어반 */}
      <div className="bg-white rounded-3xl border border-slate-200 p-5 shadow-xs flex items-center justify-between">
        <span className="text-[10px] text-slate-400 font-bold uppercase tracking-widest">Safety Inspection Form Console</span>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onClose}
            className="bg-white border border-slate-200 hover:bg-slate-50 text-slate-600 font-bold text-xs px-5 py-3 rounded-2xl transition cursor-pointer"
          >
            닫기
          </button>
          
          {!isReadOnly && (
            <>
              <button
                type="button"
                onClick={() => handleSave("draft")}
                disabled={saving}
                className="bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-600 font-bold text-xs px-5 py-3 rounded-2xl transition cursor-pointer flex items-center gap-1.5"
              >
                <Save className="w-4 h-4" />
                <span>임시 저장</span>
              </button>

              <button
                type="button"
                onClick={() => handleSave("submitted")}
                disabled={saving || !inspectorAgreed}
                className="bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700 disabled:bg-slate-200 disabled:text-slate-400 text-white font-black text-xs px-7 py-3 rounded-2xl transition shadow-md shadow-indigo-900/10 cursor-pointer flex items-center gap-1.5 disabled:cursor-not-allowed"
              >
                {saving ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <CheckCircle className="w-4 h-4" />
                )}
                <span>작성 완료 및 최종 제출</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
