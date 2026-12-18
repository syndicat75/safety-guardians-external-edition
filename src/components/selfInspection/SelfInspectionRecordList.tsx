/**
 * @file SelfInspectionRecordList.tsx
 * @description 자체점검 수행 기록(임시저장, 제출완료, 승인완료, 반려) 목록 조회 및 수정, 승인 관리 컴포넌트입니다.
 *             안전보건관리담당자와 관리감독자 모두 자신의 점검 내역과 사업장 점검 현황을 체계적으로 확인할 수 있습니다.
 */

import React, { useState, useEffect } from "react";
import { CurrentUser, SelfInspectionRecord, SelfInspectionAssignment } from "../../types";
import { 
  getInspectionRecords, 
  getInspectionRecordsForSite, 
  getAssignments,
  saveSelfInspectionRecord,
  calculateSelfInspectionContentHash,
  ensureFirebaseAuthAndProfile
} from "../../utils/selfInspectionService";
import { WORKPLACES } from "../../data/workplaces";
import { logFunctionCall } from "../../utils/logger";
import { 
  canUserEditRecord, 
  isSelfInspectionSupervisor,
  isSelfInspectionGeneralManager
} from "../../utils/selfInspectionPermissions";
import { 
  ClipboardCheck, 
  AlertTriangle, 
  CheckCircle, 
  Clock, 
  Building, 
  Eye, 
  Edit3, 
  X, 
  MessageSquare,
  Search,
  Filter,
  RefreshCw,
  ArrowRight,
  ShieldAlert,
  Printer,
  FileDown,
  UserCheck,
  User
} from "lucide-react";
import SelfInspectionPrintPreview from "./SelfInspectionPrintPreview";
import { getWorkplaceSafetyPersonnel } from "../../utils/workplaceOrganizationService";

interface SelfInspectionRecordListProps {
  currentUser: CurrentUser;
  onEditInspection: (templateId: string, versionId: string, assignmentId: string | null, recordId: string | null) => void;
}

/**
 * @function SelfInspectionRecordList
 * @description 점검 기록 목록을 렌더링하고 필터링, 상세 보기, 수정 이어쓰기 및 관리자 승인/반려 처리를 수행합니다.
 */
export default function SelfInspectionRecordList({ currentUser, onEditInspection }: SelfInspectionRecordListProps) {
  logFunctionCall("SelfInspectionRecordList.render", { userId: currentUser.id, role: currentUser.role });
  const isAdmin = currentUser.role === "admin" || currentUser.id === "admin";
  const userSiteId = currentUser.workplaceId || currentUser.siteId || currentUser.canonicalWorkplaceId || "";
  const isSupervisor = isSelfInspectionSupervisor(currentUser);
  const isGeneralManager = isSelfInspectionGeneralManager(currentUser);

  const normalizeSiteKey = (value?: string | null) =>
    String(value || "")
      .trim()
      .toUpperCase()
      .replace(/^W0*/, "")
      .replace(/^0+/, "");

  const isSameSiteRecord = (record: SelfInspectionRecord) => {
    const currentSiteKey = normalizeSiteKey(userSiteId);
    const recordSiteKey = normalizeSiteKey(record.siteId);
    return Boolean(currentSiteKey && recordSiteKey && currentSiteKey === recordSiteKey);
  };

  const canGeneralManagerDecideRecord = (record: SelfInspectionRecord) =>
    isGeneralManager &&
    isSameSiteRecord(record) &&
    record.status === "submitted";

  const [records, setRecords] = useState<SelfInspectionRecord[]>([]);
  const [assignments, setAssignments] = useState<SelfInspectionAssignment[]>([]);
  const [loading, setLoading] = useState<boolean>(true);

  // 검색/필터 상태
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [siteFilter, setSiteFilter] = useState<string>("all");
  const [scopeFilter, setScopeFilter] = useState<"all" | "mine">("all");

  // 반려 상세 모달 상태
  const [isRejectModalOpen, setIsRejectModalOpen] = useState<boolean>(false);
  const [rejectingRecord, setRejectingRecord] = useState<SelfInspectionRecord | null>(null);
  const [rejectionReason, setRejectionReason] = useState<string>("");

  // 상세 뷰어 모달 상태
  const [viewingRecord, setViewingRecord] = useState<SelfInspectionRecord | null>(null);

  // 인쇄 미리보기 / PDF 저장 상태
  const [isPrintPreviewOpen, setIsPrintPreviewOpen] = useState<boolean>(false);
  const [printAutoPrint, setPrintAutoPrint] = useState<boolean>(false);

  const handleOpenPrintPreview = (autoPrint: boolean = false) => {
    if (autoPrint) {
      alert("인쇄 설정 화면에서 대상을 'PDF로 저장'으로 선택하면 PDF 파일로 저장할 수 있습니다.");
    }
    setPrintAutoPrint(autoPrint);
    setIsPrintPreviewOpen(true);
  };

  const getVersionLabel = (templateVersionId?: string, versionNum?: number) => {
    if (templateVersionId) {
      const match = templateVersionId.match(/_v(\d+)$/);
      if (match) return `v${match[1]}`;
    }
    return typeof versionNum === "number" ? `v${versionNum}` : "v1";
  };

  useEffect(() => {
    loadData();
  }, []);

  const loadData = async (forceRefresh: boolean = false) => {
    setLoading(true);
    try {
      const [allRecords, allAssigns] = await Promise.all([
        isAdmin ? getInspectionRecords(forceRefresh) : getInspectionRecordsForSite(userSiteId, forceRefresh),
        getAssignments(forceRefresh)
      ]);
      setRecords(allRecords);
      setAssignments(allAssigns);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  // 사업장 전용: 배포되었으나 아직 레코드가 생성되지 않은 "미수행 점검" 가상 목록 추출
  const getPendingAssignments = () => {
    if (isAdmin) return [];

    // 활성 상태 배포 중 자신 사업장이 target에 포함된 것
    const activeMyAssigns = assignments.filter(
      a => a.status === "active" && Array.isArray(a.targetSiteIds) && a.targetSiteIds.includes(userSiteId)
    );

    // 이미 생성된 레코드들의 assignmentId 모음
    const generatedAssignIds = new Set(records.map(r => r.assignmentId).filter(Boolean));

    // 미수행 배포 건
    return activeMyAssigns.filter(a => !generatedAssignIds.has(a.id));
  };

  const pendingAssignments = getPendingAssignments();

  // 필터 가공 처리
  const filteredRecords = records.filter(rec => {
    const matchesSearch = 
      rec.siteName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      rec.templateTitle.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (rec.inspectorName && rec.inspectorName.toLowerCase().includes(searchQuery.toLowerCase()));
    
    const matchesStatus = statusFilter === "all" || rec.status === statusFilter;
    const matchesSite = siteFilter === "all" || rec.siteId === siteFilter;
    const matchesScope = scopeFilter === "all" || 
      (rec.inspectorUid === currentUser.id || rec.createdByUid === currentUser.id);

    return matchesSearch && matchesStatus && matchesSite && matchesScope;
  });

  // 안전보건총괄책임자: 자기 사업장 자체점검 기록 승인 완료
  const handleApproveRecord = async (record: SelfInspectionRecord) => {
    logFunctionCall("SelfInspectionRecordList.handleApproveRecord", { recordId: record.id });

    if (!canGeneralManagerDecideRecord(record)) {
      alert("해당 사업장의 안전보건총괄책임자만 결재 대기 건을 승인할 수 있습니다.");
      return;
    }

    const confirmation = window.confirm(
      `[${record.siteName}] 의 자체점검 결과를 안전보건총괄책임자 권한으로 최종 승인하시겠습니까?`
    );
    if (!confirmation) return;

    try {
      const authData = await ensureFirebaseAuthAndProfile(currentUser);
      const nowIso = new Date().toISOString();
      const contentHash = await calculateSelfInspectionContentHash(record);
      const orgSafetyInfo = getWorkplaceSafetyPersonnel(record.siteId);

      const approverName =
        currentUser.displayName ||
        currentUser.name ||
        orgSafetyInfo.generalManager?.name ||
        "안전보건총괄책임자";

      const updated: SelfInspectionRecord = {
        ...record,
        status: "confirmed",
        rejectionReason: "",
        returnReason: "",
        generalManagerApproval: {
          confirmationType: "account",
          approverUid: currentUser.id,
          approverAuthUid: authData.authUid,
          approverAccountId: currentUser.accountId || currentUser.id,
          approverName,
          approverPosition: currentUser.position || "안전보건총괄책임자",
          approverOrganizationRole:
            orgSafetyInfo.generalManager?.roleName || "안전보건총괄책임자",
          approverEmail: authData.email,
          authProvider: authData.provider,
          siteId: record.siteId,
          siteName: record.siteName,
          signatureImageUrl: null,
          approvedAt: nowIso,
          contentHash,
          contentHashAlgorithm: "SHA-256",
          approvalComment: "자체점검 결과 확인 및 승인",
          status: "approved"
        },
        updatedAt: nowIso,
        updatedByUid: currentUser.id
      };

      await saveSelfInspectionRecord(updated, currentUser);
      alert("안전보건총괄책임자 승인 처리가 완료되었습니다.");
      loadData(true);
    } catch (err: any) {
      alert("처리에 실패했습니다: " + err.message);
    }
  };

  // 안전보건총괄책임자: 자기 사업장 반려 모달 오픈
  const handleOpenRejectModal = (record: SelfInspectionRecord) => {
    logFunctionCall("SelfInspectionRecordList.handleOpenRejectModal", { recordId: record.id });
    if (!canGeneralManagerDecideRecord(record)) {
      alert("해당 사업장의 안전보건총괄책임자만 결재 대기 건을 반려할 수 있습니다.");
      return;
    }
    setRejectingRecord(record);
    setRejectionReason("");
    setIsRejectModalOpen(true);
  };

  // 어드민: 반려 처리 확정
  const handleConfirmRejection = async () => {
    logFunctionCall("SelfInspectionRecordList.handleConfirmRejection", { recordId: rejectingRecord?.id });
    if (!rejectionReason.trim()) {
      alert("반려 사유 및 재점검 보완 지시사항을 반드시 입력해 주십시오.");
      return;
    }

    if (!rejectingRecord) return;

    try {
      if (!canGeneralManagerDecideRecord(rejectingRecord)) {
        alert("해당 사업장의 안전보건총괄책임자만 반려 처리할 수 있습니다.");
        return;
      }

      const authData = await ensureFirebaseAuthAndProfile(currentUser);
      const nowIso = new Date().toISOString();
      const contentHash = await calculateSelfInspectionContentHash(rejectingRecord);
      const orgSafetyInfo = getWorkplaceSafetyPersonnel(rejectingRecord.siteId);
      const approverName =
        currentUser.displayName ||
        currentUser.name ||
        orgSafetyInfo.generalManager?.name ||
        "안전보건총괄책임자";

      const updated: SelfInspectionRecord = {
        ...rejectingRecord,
        status: "returned",
        rejectionReason,
        returnReason: rejectionReason,
        inspectorApproval: null,
        generalManagerApproval: {
          confirmationType: "account",
          approverUid: currentUser.id,
          approverAuthUid: authData.authUid,
          approverAccountId: currentUser.accountId || currentUser.id,
          approverName,
          approverPosition: currentUser.position || "안전보건총괄책임자",
          approverOrganizationRole:
            orgSafetyInfo.generalManager?.roleName || "안전보건총괄책임자",
          approverEmail: authData.email,
          authProvider: authData.provider,
          siteId: rejectingRecord.siteId,
          siteName: rejectingRecord.siteName,
          signatureImageUrl: null,
          approvedAt: nowIso,
          contentHash,
          contentHashAlgorithm: "SHA-256",
          approvalComment: "",
          status: "returned",
          returnReason: rejectionReason
        },
        updatedAt: nowIso,
        updatedByUid: currentUser.id
      };

      await saveSelfInspectionRecord(updated, currentUser);
      alert("안전보건총괄책임자 반려 및 보완 지시 처리가 완료되었습니다.");
      setIsRejectModalOpen(false);
      setRejectingRecord(null);
      loadData(true);
    } catch (err: any) {
      alert("반려 처리에 실패했습니다: " + err.message);
    }
  };

  const getStatusLabelAndStyle = (status: string) => {
    switch (status) {
      case "draft":
        return { label: "임시저장", style: "bg-slate-100 text-slate-500 border border-slate-200" };
      case "submitted":
        return { label: "결재대기 (제출)", style: "bg-indigo-50 text-indigo-600 border border-indigo-100 font-bold" };
      case "confirmed":
        return { label: "승인완료", style: "bg-emerald-50 text-emerald-600 border border-emerald-100 font-bold" };
      case "rejected":
      case "returned":
        return { label: "반려/보완", style: "bg-rose-50 text-rose-600 border border-rose-100 font-bold animate-pulse" };
      default:
        return { label: "진행중", style: "bg-slate-100 text-slate-500" };
    }
  };

  return (
    <div className="space-y-4 text-left">
      {/* 1. 사업장 전용: 미작성 배포 지시 카드 목록 (Pending) */}
      {!isAdmin && pendingAssignments.length > 0 && (
        <div className="bg-amber-50/60 border border-amber-200 rounded-2xl p-5 space-y-4.5 animate-fade-in text-left">
          <div className="flex items-center gap-2 text-amber-800">
            <ShieldAlert className="w-5 h-5 text-amber-500 shrink-0" />
            <h4 className="text-xs font-black">대기 중인 점검 지시가 있습니다! <span className="bg-amber-100 px-2 py-0.5 rounded-full text-[9px] text-amber-800 ml-1.5">이행 조치 필수</span></h4>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {pendingAssignments.map(assign => {
              const versionLabel = getVersionLabel(assign.templateVersionId, assign.version);
              const instructions = assign.instructions || "별도 지시사항 없음";
              return (
                <div key={assign.id} className="bg-white border border-amber-200 rounded-xl p-4 flex flex-col justify-between space-y-3.5 shadow-3xs">
                  <div>
                    <div className="flex items-center justify-between">
                      <span className="bg-indigo-100/70 text-indigo-700 text-[8.5px] font-black px-1.5 py-0.5 rounded-md">
                        버전 {versionLabel}
                      </span>
                      <span className="text-[10px] text-rose-600 font-black flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5" />
                        마감: {assign.dueDate || "미지정"}
                      </span>
                    </div>
                    <h5 className="text-xs font-black text-slate-800 mt-2 line-clamp-1">{assign.title}</h5>
                    <p className="text-[10px] text-slate-400 font-semibold mt-1 line-clamp-1">{instructions}</p>
                  </div>
                  
                  <button
                    onClick={() => onEditInspection(assign.templateId, assign.templateVersionId, assign.id, null)}
                    className="w-full bg-amber-500 hover:bg-amber-600 text-white font-black text-xs py-2 rounded-lg transition text-center cursor-pointer flex items-center justify-center gap-1.5 shadow-3xs shadow-amber-500/20"
                  >
                    <span>자체점검표 작성하기</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 2. 메인 기록 목록 */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
        {/* 필터 통제 바 */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-100 pb-4 mb-4">
          <div className="relative flex-1 max-w-md">
            <span className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none">
              <Search className="h-4 w-4 text-slate-400" />
            </span>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={isAdmin ? "공장명, 양식명, 점검자 검색..." : "양식명, 점검자 검색..."}
              className="pl-10 w-full border border-slate-200 rounded-xl px-3.5 py-2 text-xs focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 outline-none font-bold"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!isAdmin && (
              <div className="flex items-center bg-slate-100 p-0.5 rounded-xl border border-slate-200">
                <button
                  onClick={() => setScopeFilter("all")}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                    scopeFilter === "all" ? "bg-white text-indigo-600 shadow-xs" : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  사업장 전체 ({records.length})
                </button>
                <button
                  onClick={() => setScopeFilter("mine")}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer flex items-center gap-1.5 ${
                    scopeFilter === "mine" ? "bg-white text-indigo-600 shadow-xs" : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  <UserCheck className="w-3.5 h-3.5" />
                  <span>내가 작성한 점검 ({records.filter(r => r.inspectorUid === currentUser.id || r.createdByUid === currentUser.id).length})</span>
                </button>
              </div>
            )}

            <div className="flex items-center gap-1 text-slate-400 text-xs shrink-0 font-bold">
              <Filter className="w-4 h-4 text-slate-400" />
              <span>필터:</span>
            </div>

            {isAdmin && (
              <select
                value={siteFilter}
                onChange={(e) => setSiteFilter(e.target.value)}
                className="border border-slate-200 text-xs px-2.5 py-1.5 rounded-xl bg-white font-bold text-slate-600 outline-none"
              >
                <option value="all">전체 사업장</option>
                {WORKPLACES.map(w => (
                  <option key={w.id} value={w.id}>{w.name}</option>
                ))}
              </select>
            )}

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="border border-slate-200 text-xs px-2.5 py-1.5 rounded-xl bg-white font-bold text-slate-600 outline-none"
            >
              <option value="all">전체 상태</option>
              <option value="draft">임시저장</option>
              <option value="submitted">결재대기 (제출)</option>
              <option value="confirmed">승인완료</option>
              <option value="rejected">반려/보완</option>
              <option value="returned">반려회송</option>
            </select>

            <button
              onClick={() => loadData(true)}
              className="bg-slate-100 hover:bg-slate-200 p-2 rounded-xl border border-slate-200 text-slate-600 transition cursor-pointer shrink-0"
              title="새로고침"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* 테이블/리스트 뷰 */}
        {loading ? (
          <div className="py-20 flex flex-col items-center justify-center">
            <RefreshCw className="w-8 h-8 text-indigo-500 animate-spin" />
            <p className="text-[11px] text-slate-400 font-bold mt-2">안전 보고 데이터를 동기화 중입니다...</p>
          </div>
        ) : filteredRecords.length === 0 ? (
          <div className="py-20 text-center text-xs text-slate-400 font-bold bg-slate-50 rounded-2xl border border-dashed border-slate-200">
            자체점검 기록이 존재하지 않습니다.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table className="w-full text-left border-collapse min-w-[700px]">
              <thead>
                <tr className="bg-slate-50/70 border-b border-slate-200 text-slate-600 text-[10.5px] font-black tracking-wide uppercase select-none">
                  <th className="p-3.5 pl-5">사업장명</th>
                  <th className="p-3.5">점검표 정보</th>
                  <th className="p-3.5 text-center">점검일</th>
                  <th className="p-3.5 text-center">점검결과 (미흡/전체)</th>
                  <th className="p-3.5 text-center">점수 / 양호율</th>
                  <th className="p-3.5 text-center">상태</th>
                  <th className="p-3.5 pr-5 text-center">동작</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs text-slate-700 font-bold">
                {filteredRecords.map(rec => {
                  try {
                    if (!rec || !rec.id) {
                      throw new Error("Invalid record data");
                    }
                    const badge = getStatusLabelAndStyle(rec.status);
                    const responses = Array.isArray(rec.responses) ? rec.responses : [];
                    const totalCount = responses.length;
                    const deficientCount = responses.filter(r => r.selectedAnswer === "deficient").length;
                    const siteName = rec.siteName || "사업장 미지정";
                    const templateTitle = rec.templateTitle || "양식 미지정";
                    const inspectionDate = rec.inspectionDate || "미점검";
                    const score = typeof rec.score === "number" ? rec.score : 0;
                    const complianceRate = typeof rec.complianceRate === "number" ? rec.complianceRate : 0;
                    const versionLabel = getVersionLabel(rec.templateVersionId, rec.version);

                    return (
                      <tr key={rec.id} className="hover:bg-slate-50/50 transition">
                        <td className="p-3.5 pl-5">
                          <div className="flex items-center gap-2">
                            <Building className="w-4 h-4 text-slate-400 shrink-0" />
                            <span className="text-slate-800 font-black">{siteName}</span>
                          </div>
                        </td>
                        <td className="p-3.5 max-w-[220px]">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-slate-800 font-extrabold text-[11.5px] truncate max-w-[150px]">{templateTitle}</span>
                            {(rec.inspectorUid === currentUser.id || rec.createdByUid === currentUser.id) && (
                              <span className="bg-indigo-50 border border-indigo-200 text-indigo-700 text-[9px] font-black px-1.5 py-0.5 rounded shrink-0">
                                내 작성
                              </span>
                            )}
                          </div>
                          <span className="text-[9.5px] text-slate-400 font-semibold block mt-0.5">
                            버전 {versionLabel} • {rec.inspectorName || "담당자"}
                            {rec.inspectorApproval?.signerPosition ? ` (${rec.inspectorApproval.signerPosition})` : ""}
                          </span>
                        </td>
                        <td className="p-3.5 text-center text-slate-500 font-mono">
                          {inspectionDate}
                        </td>
                        <td className="p-3.5 text-center">
                          <span className={`font-mono text-[11px] px-2 py-0.5 rounded-lg font-black ${
                            deficientCount > 0 ? "bg-rose-50 text-rose-600" : "bg-slate-100 text-slate-600"
                          }`}>
                            {deficientCount} / {totalCount}
                          </span>
                        </td>
                        <td className="p-3.5 text-center">
                          <div className="inline-block text-left">
                            <strong className="text-indigo-600 block text-xs font-black">{score}점</strong>
                            <span className="text-[9px] text-slate-400 font-semibold">양호율 {complianceRate}%</span>
                          </div>
                        </td>
                        <td className="p-3.5 text-center">
                          <div className="flex flex-col items-center gap-1">
                            <span className={`text-[9px] font-black px-2 py-0.5 rounded-md ${badge.style}`}>
                              {badge.label}
                            </span>
                            {(rec.status === "rejected" || rec.status === "returned") && (rec.rejectionReason || rec.returnReason) && (
                              <span className="text-[9px] text-rose-500 font-bold max-w-[100px] truncate block" title={rec.rejectionReason || rec.returnReason}>
                                {rec.rejectionReason || rec.returnReason}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="p-3.5 pr-5 text-center">
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              onClick={() => {
                                logFunctionCall("SelfInspectionRecordList.viewRecord", { recordId: rec.id });
                                setViewingRecord(rec);
                              }}
                              className="bg-slate-100 hover:bg-indigo-50 border border-slate-200 hover:border-indigo-200 text-slate-600 hover:text-indigo-600 p-1.5 rounded-lg transition cursor-pointer"
                              title="상세 보기"
                            >
                              <Eye className="w-3.5 h-3.5" />
                            </button>

                            {/* 사업장: 임시저장이나 반려인 경우 권한에 따라 수정 및 재작성 지원 */}
                            {canUserEditRecord(currentUser, rec) && (
                              <button
                                onClick={() => {
                                  logFunctionCall("SelfInspectionRecordList.editInspection", { recordId: rec.id });
                                  onEditInspection(rec.templateId, rec.templateVersionId, rec.assignmentId, rec.id);
                                }}
                                className="bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-700 p-1.5 rounded-lg transition cursor-pointer"
                                title="수정 및 이어쓰기"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                            )}

                            {/* 안전보건총괄책임자: 자기 사업장 결재 대기 건 승인/반려 */}
                            {canGeneralManagerDecideRecord(rec) && (
                              <>
                                <button
                                  onClick={() => handleApproveRecord(rec)}
                                  className="bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-700 font-black text-[10px] px-2 py-1 rounded-lg transition cursor-pointer"
                                >
                                  승인
                                </button>
                                <button
                                  onClick={() => handleOpenRejectModal(rec)}
                                  className="bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 font-black text-[10px] px-2 py-1 rounded-lg transition cursor-pointer"
                                >
                                  반려
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  } catch (err) {
                    console.error("[Record Row Render Error] ID:", rec?.id, err);
                    return (
                      <tr key={rec?.id || Math.random().toString()} className="bg-rose-50 hover:bg-rose-100/70 transition">
                        <td colSpan={7} className="p-3.5 pl-5 text-rose-600 text-left font-semibold">
                          <div className="flex items-center gap-2">
                            <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0" />
                            <span>일부 데이터를 불러올 수 없는 손상된 점검 기록 문서입니다. (ID: {rec?.id || "unknown"})</span>
                          </div>
                        </td>
                      </tr>
                    );
                  }
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 3. 안전보건총괄책임자: 반려 사유 입력 모달 */}
      {isRejectModalOpen && rejectingRecord && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="bg-white rounded-3xl border border-slate-200 max-w-md w-full shadow-2xl overflow-hidden flex flex-col max-h-[90vh] animate-scale-up text-left">
            <div className="px-6 py-5 bg-rose-50 border-b border-rose-100 flex items-center justify-between">
              <h3 className="text-sm font-black text-rose-800 flex items-center gap-2">
                <ShieldAlert className="w-5 h-5 text-rose-600" />
                <span>점검결과 반려 및 보완 지시</span>
              </h3>
              <button
                onClick={() => {
                  setIsRejectModalOpen(false);
                  setRejectingRecord(null);
                }}
                className="p-1 rounded-lg hover:bg-rose-100 text-rose-600 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-1">
                <span className="text-[10px] text-slate-400 block font-bold">대상 사업장</span>
                <strong className="text-xs text-slate-800 block">{rejectingRecord.siteName}</strong>
                <span className="text-[10px] text-slate-400 block font-bold mt-2">점검 양식</span>
                <span className="text-xs text-slate-700 font-bold block">{rejectingRecord.templateTitle}</span>
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-black text-slate-700 block">반려 사유 및 재보완 지시내용 <span className="text-rose-500">*</span></label>
                <textarea
                  value={rejectionReason}
                  onChange={(e) => setRejectionReason(e.target.value)}
                  placeholder="예: '14번 전동공구 접지 점검 사진이 누락되었습니다. 보충 조치 및 재촬영 후 다시 업로드 바랍니니다.'"
                  rows={4}
                  className="w-full border border-slate-200 rounded-xl px-3.5 py-2 text-xs focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 outline-none font-bold resize-none"
                />
              </div>
            </div>

            <div className="px-6 py-4 bg-slate-50 border-t border-slate-100 flex justify-end gap-2 shrink-0">
              <button
                onClick={() => {
                  setIsRejectModalOpen(false);
                  setRejectingRecord(null);
                }}
                className="bg-white border border-slate-200 hover:bg-slate-50 text-slate-600 font-bold text-xs px-4 py-2 rounded-xl transition cursor-pointer"
              >
                취소
              </button>
              <button
                onClick={handleConfirmRejection}
                className="bg-rose-600 hover:bg-rose-500 active:bg-rose-700 text-white font-black text-xs px-5 py-2 rounded-xl transition shadow-sm cursor-pointer"
              >
                반려 하달
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 4. 공통: 점검 세부 답변 조회(상세 뷰어) 모달 */}
      {viewingRecord && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="bg-white rounded-3xl border border-slate-200 max-w-4xl w-full shadow-2xl overflow-hidden flex flex-col max-h-[90vh] animate-scale-up text-left">
            <div className="px-6 py-5 bg-slate-50 border-b border-slate-100 flex items-center justify-between shrink-0">
              <div>
                <h3 className="text-sm font-black text-slate-800 flex items-center gap-2">
                  <ClipboardCheck className="w-5 h-5 text-indigo-600" />
                  <span>[{viewingRecord.siteName}] 자체점검 기록 결과서</span>
                </h3>
                <p className="text-[10px] text-slate-400 font-bold mt-1">양식: {viewingRecord.templateTitle} • 점검인: {viewingRecord.inspectorName || "담당자"} • 일자: {viewingRecord.inspectionDate}</p>
              </div>
              <button
                onClick={() => setViewingRecord(null)}
                className="p-1 rounded-lg hover:bg-slate-200 transition cursor-pointer"
              >
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>

            {/* 본체 */}
            <div className="p-6 overflow-y-auto space-y-5 max-h-[calc(90vh-140px)]">
              {/* 점수 요약 정보판 */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="bg-slate-50 border border-slate-200/60 p-4 rounded-2xl text-center">
                  <span className="text-[10px] text-slate-400 block font-bold">점검 결과 종합 평점</span>
                  <strong className="text-2xl font-black text-indigo-600 block mt-1">{viewingRecord.score}점</strong>
                </div>
                <div className="bg-slate-50 border border-slate-200/60 p-4 rounded-2xl text-center">
                  <span className="text-[10px] text-slate-400 block font-bold">문항 준수 양호율</span>
                  <strong className="text-2xl font-black text-emerald-600 block mt-1">{viewingRecord.complianceRate}%</strong>
                </div>
                <div className="bg-slate-50 border border-slate-200/60 p-4 rounded-2xl text-center">
                  <span className="text-[10px] text-slate-400 block font-bold">부적합 미흡 요망</span>
                  <strong className="text-2xl font-black text-rose-500 block mt-1">
                    {viewingRecord.responses.filter(r => r.selectedAnswer === "deficient").length}건
                  </strong>
                </div>
              </div>

              {/* 반려 사유 하이라이트 */}
              {viewingRecord.status === "rejected" && (
                <div className="bg-rose-50 border border-rose-100 rounded-2xl p-4 flex gap-3 text-rose-950">
                  <AlertTriangle className="w-5.5 h-5.5 text-rose-500 shrink-0 mt-0.5" />
                  <div>
                    <strong className="text-xs font-black block mb-1">본사 안전보건팀 반려/재보완 요청 사유:</strong>
                    <p className="text-[11px] leading-relaxed font-bold text-rose-800">{viewingRecord.rejectionReason}</p>
                  </div>
                </div>
              )}

              {/* 세부 점검 결과 목록 */}
              <div className="space-y-4">
                <h4 className="text-xs font-black text-slate-800 border-b border-slate-100 pb-2">세부 점검 문항별 응답 결과 ({viewingRecord.responses.length}개)</h4>
                
                <div className="space-y-3 max-h-[350px] overflow-y-auto pr-1">
                  {viewingRecord.responses.map((resp, idx) => (
                    <div key={idx} className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2.5">
                      <div className="flex items-start justify-between gap-4">
                        <div className="flex items-start gap-2">
                          <span className="text-[10.5px] font-mono font-black text-slate-400 mt-0.5">{String(idx+1).padStart(2, '0')}</span>
                          <div>
                            <span className="bg-slate-100 text-slate-600 text-[8.5px] font-bold px-1.5 py-0.5 rounded-md uppercase tracking-wider">{resp.categoryName}</span>
                            <p className="text-[11.5px] font-extrabold text-slate-800 mt-1.5 leading-relaxed">{resp.questionText}</p>
                          </div>
                        </div>

                        <span className={`text-[9px] font-black px-2 py-0.5 rounded-md shrink-0 border uppercase tracking-wider ${
                          resp.selectedAnswer === "normal"
                            ? "bg-emerald-50 text-emerald-600 border-emerald-100"
                            : resp.selectedAnswer === "deficient"
                            ? "bg-rose-50 text-rose-600 border-rose-100 animate-pulse"
                            : "bg-slate-50 text-slate-400 border-slate-200"
                        }`}>
                          {resp.selectedAnswer === "normal" ? "양호" : resp.selectedAnswer === "deficient" ? "미흡" : "해당없음"}
                        </span>
                      </div>

                      {/* 미흡(deficient)인 경우 조치 계획 상세 추가 노출 */}
                      {resp.selectedAnswer === "deficient" && (
                        <div className="bg-slate-50 border border-slate-200/50 rounded-xl p-3.5 space-y-2 text-[11px] text-slate-600 ml-5">
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <div>
                              <span className="text-[9px] font-black text-rose-500 block mb-0.5">미흡 현상 설명:</span>
                              <p className="font-bold text-slate-800">{resp.deficientDescription || "미기재"}</p>
                            </div>
                            <div>
                              <span className="text-[9px] font-black text-slate-500 block mb-0.5">발견 위치:</span>
                              <p className="font-bold text-slate-800">{resp.location || "미기재"}</p>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2.5 border-t border-slate-200/60">
                            <div>
                              <span className="text-[9px] font-black text-slate-500 block mb-0.5">즉시 조치사항:</span>
                              <p className="font-bold text-slate-700">{resp.immediateAction || "미기재"}</p>
                            </div>
                            <div>
                              <span className="text-[9px] font-black text-indigo-600 block mb-0.5">대책 및 중장기 조치 계획:</span>
                              <p className="font-bold text-indigo-950">{resp.correctiveActionPlan || "미기재"}</p>
                            </div>
                          </div>

                          {/* 첨부 사진이 있는 경우 미리보기 */}
                          {resp.photos && resp.photos.length > 0 && (
                            <div className="pt-2.5 border-t border-slate-200/60 space-y-1.5">
                              <span className="text-[9px] font-black text-slate-500 block">미흡 현장 첨부 사진 ({resp.photos.length}장):</span>
                              <div className="flex flex-wrap gap-2">
                                {resp.photos.map((ph, pIdx) => (
                                  <img
                                    key={pIdx}
                                    src={ph}
                                    alt="현장 미흡 사진"
                                    referrerPolicy="no-referrer"
                                    className="w-16 h-16 object-cover rounded-lg border border-slate-300"
                                  />
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="px-6 py-4.5 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => handleOpenPrintPreview(false)}
                className="bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-bold text-xs px-4 py-2.5 rounded-2xl transition cursor-pointer flex items-center gap-1.5 shadow-3xs"
              >
                <Printer className="w-4 h-4 text-indigo-600" />
                <span>인쇄 미리보기</span>
              </button>

              <button
                type="button"
                onClick={() => handleOpenPrintPreview(true)}
                className="bg-slate-800 hover:bg-slate-900 text-white font-bold text-xs px-4 py-2.5 rounded-2xl transition cursor-pointer flex items-center gap-1.5 shadow-3xs"
              >
                <FileDown className="w-4 h-4 text-emerald-400" />
                <span>PDF 저장</span>
              </button>

              <button
                type="button"
                onClick={() => setViewingRecord(null)}
                className="bg-indigo-600 hover:bg-indigo-500 text-white font-black text-xs px-5 py-2.5 rounded-2xl transition shadow-sm cursor-pointer"
              >
                확인 완료
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 5. 인쇄 미리보기 / PDF 저장 전용 모달 */}
      {isPrintPreviewOpen && viewingRecord && (
        <SelfInspectionPrintPreview
          record={viewingRecord}
          onClose={() => {
            setIsPrintPreviewOpen(false);
            setPrintAutoPrint(false);
          }}
          autoPrint={printAutoPrint}
          userSiteId={userSiteId}
          isAdmin={isAdmin}
        />
      )}
    </div>
  );
}
