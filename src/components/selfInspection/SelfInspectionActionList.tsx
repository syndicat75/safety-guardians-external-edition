/**
 * @file SelfInspectionActionList.tsx
 * @description 사업장 자체점검 미흡사항에 대한 시정조치 계획, 이행 현황 등록 및 종결 승인 관리 컴포넌트입니다.
 *             사업장 담당자 및 관리감독자가 조치 전후 증적 사진과 함께 개선조치 결과를 등록할 수 있습니다.
 */

import React, { useState, useEffect, useRef } from "react";
import { CurrentUser, SelfInspectionAction } from "../../types";
import { 
  getActions, 
  getActionsForSite, 
  updateActionState,
  getInspectionRecordById 
} from "../../utils/selfInspectionService";
import { WORKPLACES } from "../../data/workplaces";
import { logFunctionCall } from "../../utils/logger";
import { 
  AlertTriangle, 
  CheckCircle, 
  Clock, 
  Camera, 
  User, 
  X, 
  Eye, 
  Settings, 
  RefreshCw,
  Search,
  Filter,
  ArrowRight,
  ShieldAlert,
  Loader2,
  FileImage,
  Printer,
  FileDown
} from "lucide-react";
import { SelfInspectionRecord } from "../../types";
import SelfInspectionPrintPreview from "./SelfInspectionPrintPreview";
import PhotoImage from "../PhotoImage";
import { isPdfFile, uploadPdfAttachment, EVIDENCE_ACCEPT, isPdfAttachment, pdfAttachmentName } from "../../utils/evidenceAttachments";

interface SelfInspectionActionListProps {
  currentUser: CurrentUser;
}

/**
 * @function SelfInspectionActionList
 * @description 자체점검 결함 및 지적사항에 대한 개선조치 현황을 조회하고 조치 결과를 등록/심사합니다.
 */
export default function SelfInspectionActionList({ currentUser }: SelfInspectionActionListProps) {
  logFunctionCall("SelfInspectionActionList.render", { userId: currentUser.id, role: currentUser.role });
  const isAdmin = currentUser.role === "admin" || currentUser.id === "admin";
  const userSiteId = currentUser.workplaceId || currentUser.siteId || currentUser.canonicalWorkplaceId || "";

  const [actions, setActions] = useState<SelfInspectionAction[]>([]);
  const [loading, setLoading] = useState<boolean>(true);

  // 검색/필터 상태
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [siteFilter, setSiteFilter] = useState<string>("all");

  // 조치 결과 등록 대화상자 상태 (사업장 전용)
  const [isActionModalOpen, setIsActionModalOpen] = useState<boolean>(false);
  const [selectedAction, setSelectedAction] = useState<SelfInspectionAction | null>(null);
  
  const [actionDescription, setActionDescription] = useState<string>("");
  const [actionDate, setActionDate] = useState<string>("");
  const [actionPhotos, setActionPhotos] = useState<string[]>([]);
  const [photoUploading, setPhotoUploading] = useState<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 조치 상세 뷰어 상태
  const [viewingAction, setViewingAction] = useState<SelfInspectionAction | null>(null);

  // 인쇄 미리보기 전용 연동 상태
  const [actionRecordForPrint, setActionRecordForPrint] = useState<SelfInspectionRecord | null>(null);
  const [isPrintPreviewOpen, setIsPrintPreviewOpen] = useState<boolean>(false);
  const [printAutoPrint, setPrintAutoPrint] = useState<boolean>(false);
  const [loadingPrintRecord, setLoadingPrintRecord] = useState<boolean>(false);

  const handleOpenActionPrint = async (autoPrint: boolean = false) => {
    if (!viewingAction || !viewingAction.inspectionId) return;

    setLoadingPrintRecord(true);
    try {
      const rec = await getInspectionRecordById(viewingAction.inspectionId);
      if (!rec) {
        alert("해당 점검의 원본 기록을 불러올 수 없습니다.");
        return;
      }
      if (autoPrint) {
        alert("인쇄 설정 화면에서 대상을 'PDF로 저장'으로 선택하면 PDF 파일로 저장할 수 있습니다.");
      }
      setActionRecordForPrint(rec);
      setPrintAutoPrint(autoPrint);
      setIsPrintPreviewOpen(true);
    } catch (err: any) {
      alert("출력 데이터 로딩 중 오류가 발생했습니다: " + err.message);
    } finally {
      setLoadingPrintRecord(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const loadData = async (forceRefresh: boolean = false) => {
    setLoading(true);
    try {
      const data = isAdmin ? await getActions(forceRefresh) : await getActionsForSite(userSiteId, forceRefresh);
      setActions(data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const filteredActions = actions.filter(act => {
    const matchesSearch = 
      act.siteName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      act.questionText.toLowerCase().includes(searchQuery.toLowerCase()) ||
      act.categoryName.toLowerCase().includes(searchQuery.toLowerCase());

    const matchesStatus = statusFilter === "all" || act.status === statusFilter;
    const matchesSite = siteFilter === "all" || act.siteId === siteFilter;

    return matchesSearch && matchesStatus && matchesSite;
  });

  // 사업장: 조치 완료서 작성창 열기
  const handleOpenActionModal = (act: SelfInspectionAction) => {
    setSelectedAction(act);
    setActionDescription(act.completionDescription || "");
    setActionDate(act.completedDate || new Date().toISOString().substring(0, 10));
    
    // 다형성(객체 또는 문자열) 고려 매핑
    const currentPhotos = (act.afterPhotos || []).map(p => typeof p === 'string' ? p : p.downloadUrl);
    setActionPhotos(currentPhotos);
    setIsActionModalOpen(true);
  };

  // 사진 업로드 제어 (Base64 변환)
  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      setPhotoUploading(true);
      const file = e.target.files[0];
      if (isPdfFile(file)) {
        try {
          if (!selectedAction) return;
          const url = await uploadPdfAttachment(file, {
            inspectionId: selectedAction.inspectionId || selectedAction.id, itemId: selectedAction.id,
            quarter: actionDate.slice(0, 4) + '-' + Math.ceil(Number(actionDate.slice(5, 7)) / 3) + '분기',
            workplaceName: selectedAction.siteName || selectedAction.siteId || '사업장 미지정'
          });
          setActionPhotos(prev => [...prev, url]);
        } catch (err: any) { alert(err.message || 'PDF 업로드 실패'); }
        finally { setPhotoUploading(false); e.target.value = ''; }
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        setActionPhotos(prev => [...prev, reader.result as string]);
        setPhotoUploading(false);
      };
      reader.onerror = () => {
        alert("사진을 읽는 동안 오류가 발생했습니다.");
        setPhotoUploading(false);
      };
      reader.readAsDataURL(file);
    }
  };

  // 사업장: 조치 완료 요청 제출
  const handleSubmitActionReport = async () => {
    if (!actionDescription.trim()) {
      alert("개선조치 세부 작업수행 내역을 작성해 주십시오.");
      return;
    }
    if (actionPhotos.length === 0) {
      alert("개선된 현장 증적 사진(조치 후 사진)을 최소 1장 이상 등록해 주십시오.");
      return;
    }
    if (!selectedAction) return;

    try {
      // afterPhotos 객체 배열 형식 구축
      const formattedAfterPhotos = actionPhotos.map((ph, idx) => {
        if (ph.startsWith("data:") || ph.length > 200) {
          return {
            photoId: `after_${idx}_${Date.now()}`,
            fileName: isPdfAttachment(ph) ? pdfAttachmentName(ph) : `after_${idx}.jpg`,
            downloadUrl: ph,
            uploadedAt: new Date().toISOString(),
            uploadedByUid: currentUser.id
          };
        } else {
          const existing = selectedAction.afterPhotos?.find(ex => ex.downloadUrl === ph);
          return existing || {
            photoId: `after_${idx}_${Date.now()}`,
            fileName: isPdfAttachment(ph) ? pdfAttachmentName(ph) : `after_${idx}.jpg`,
            downloadUrl: ph,
            uploadedAt: new Date().toISOString(),
            uploadedByUid: currentUser.id
          };
        }
      });

      const updated: SelfInspectionAction = {
        ...selectedAction,
        completedDate: actionDate,
        completionDescription: actionDescription,
        afterPhotos: formattedAfterPhotos,
        status: "completionRequested", // 조치완료 심사 요청
        verificationOpinion: "" // 기존 반려의견이 있으면 클리어
      };

      await updateActionState(updated, currentUser);
      alert("개선조치 결과 보고서가 본사 안전보건팀에 정상 제출되었습니다. 심사 승인 대기 단계로 전이됩니다.");
      setIsActionModalOpen(false);
      setSelectedAction(null);
      loadData();
    } catch (err: any) {
      alert("제출에 실패했습니다: " + err.message);
    }
  };

  // 어드민: 개선조치 최종 종결 승인
  const handleApproveAction = async (act: SelfInspectionAction) => {
    const confirmation = window.confirm(`[${act.siteName}] 의 개선조치 결과를 최종 확인 및 승인 종결처리 하시겠습니까?`);
    if (!confirmation) return;

    try {
      const updated: SelfInspectionAction = {
        ...act,
        status: "completed" // 최종 조치 완료 종결
      };
      await updateActionState(updated, currentUser);
      alert("해당 지적사항 개선조치가 승인되어 종결 완료 처리되었습니다.");
      loadData();
    } catch (err: any) {
      alert("실패했습니다: " + err.message);
    }
  };

  // 어드민: 개선조치 피드백 동반 반려
  const handleRejectAction = async (act: SelfInspectionAction) => {
    const reason = window.prompt("개선조치 결과서에 반려 피드백 및 보완 지시사항을 입력해 주십시오:", "조치 후 사진의 교체 설비 전원 장치가 정확히 노출되지 않았습니다. 보완 보정 바랍니다.");
    if (reason === null) return; // 취소
    if (!reason.trim()) {
      alert("반려 보완 메시지를 입력하셔야 합니다.");
      return;
    }

    try {
      const updated: SelfInspectionAction = {
        ...act,
        status: "rejected", // 반려 상태 전환
        verificationOpinion: reason
      };
      await updateActionState(updated, currentUser);
      alert("조치 보고서를 반려 처리하고 사업장 담당자에게 보완 알림을 발송했습니다.");
      loadData();
    } catch (err: any) {
      alert("처리에 실패했습니다: " + err.message);
    }
  };

  const getActionStatusLabelAndStyle = (status: string) => {
    switch (status) {
      case "open":
        return { label: "미조치 (Open)", style: "bg-rose-50 text-rose-600 border border-rose-100 font-bold" };
      case "completionRequested":
        return { label: "심사대기 (Submitted)", style: "bg-indigo-50 text-indigo-600 border border-indigo-100 font-bold animate-pulse" };
      case "completed":
        return { label: "조치완료 (Completed)", style: "bg-emerald-50 text-emerald-600 border border-emerald-100 font-bold" };
      case "rejected":
        return { label: "반려/보완 (Rejected)", style: "bg-rose-100 text-rose-800 border border-rose-200 font-bold" };
      default:
        return { label: "미지정", style: "bg-slate-100 text-slate-500" };
    }
  };

  return (
    <div className="space-y-4 text-left">
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
        {/* 상단 헤더 및 필터링 */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-100 pb-4 mb-4">
          <div className="relative flex-1 max-w-md">
            <span className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none">
              <Search className="h-4 w-4 text-slate-400" />
            </span>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="사업장명, 문항 내용, 카테고리 검색..."
              className="pl-10 w-full border border-slate-200 rounded-xl px-3.5 py-2 text-xs focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 outline-none font-bold"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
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
              <option value="all">전체 조치상태</option>
              <option value="open">미조치 (Open)</option>
              <option value="completionRequested">완료승인 요청 (Submitted)</option>
              <option value="completed">조치종결 (Completed)</option>
              <option value="rejected">반려/보완 (Rejected)</option>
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

        {/* 조치 카드 목록 */}
        {loading ? (
          <div className="py-20 flex flex-col items-center justify-center">
            <Loader2 className="w-8 h-8 text-indigo-500 animate-spin" />
            <p className="text-[11px] text-slate-400 font-bold mt-2">부적합 개선 목록을 동기화 중입니다...</p>
          </div>
        ) : filteredActions.length === 0 ? (
          <div className="py-20 text-center text-xs text-slate-400 font-bold bg-slate-50 rounded-2xl border border-dashed border-slate-200">
            현재 개선조치 대상 지적사항이 존재하지 않습니다.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {filteredActions.map(act => {
              const badge = getActionStatusLabelAndStyle(act.status);
              return (
                <div key={act.actionId} className="bg-white border border-slate-200 hover:border-slate-300 rounded-2xl p-4.5 transition flex flex-col justify-between space-y-4 shadow-3xs text-left">
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="bg-slate-100 text-slate-600 text-[8.5px] font-black px-1.5 py-0.5 rounded-md uppercase tracking-wide">
                        {act.categoryName}
                      </span>
                      <span className={`text-[8.5px] font-black px-2 py-0.5 rounded-md ${badge.style}`}>
                        {badge.label}
                      </span>
                    </div>

                    <div>
                      <h4 className="text-[11.5px] font-extrabold text-slate-800 line-clamp-2 leading-relaxed">
                        {act.questionText}
                      </h4>
                      {isAdmin && (
                        <p className="text-[9.5px] text-indigo-600 font-black mt-1">
                          📍 {act.siteName} (수검처)
                        </p>
                      )}
                    </div>

                    <div className="bg-slate-50 border border-slate-100 p-3 rounded-xl space-y-1.5 text-[10px] text-slate-500">
                      <div className="flex items-start gap-1">
                        <span className="font-black text-rose-500 shrink-0">미흡사유:</span>
                        <p className="font-bold text-slate-700 line-clamp-2">{act.deficientDescription || "미기재"}</p>
                      </div>
                      <div className="flex items-center justify-between pt-1 border-t border-slate-200/50 text-[9.5px]">
                        <span>기한: <strong className="text-slate-700">{act.dueDate || "점검 당일"}</strong></span>
                        <span className={`font-black ${act.riskLevel === "critical" ? "text-rose-600" : act.riskLevel === "high" ? "text-amber-500" : "text-slate-400"}`}>
                          위험수준: {act.riskLevel.toUpperCase()}
                        </span>
                      </div>
                    </div>

                    {/* 반려 피드백 의견이 있는 경우 경고판 노출 */}
                    {act.status === "rejected" && act.verificationOpinion && (
                      <div className="bg-rose-50 border border-rose-100 p-2.5 rounded-xl text-[10px] text-rose-800 font-bold">
                        ⚠️ 보완 지시: "{act.verificationOpinion}"
                      </div>
                    )}
                  </div>

                  {/* 컨트롤 버튼 */}
                  <div className="flex gap-1.5 pt-3 border-t border-slate-100">
                    <button
                      onClick={() => setViewingAction(act)}
                      className="flex-1 bg-slate-50 hover:bg-slate-100 border border-slate-200 hover:border-slate-300 text-slate-600 font-bold text-[10px] py-1.5 rounded-lg transition text-center cursor-pointer flex items-center justify-center gap-1"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>내역 상세</span>
                    </button>

                    {/* 사업장: 미조치 또는 반려인 경우 조치 결과 등록 가능 */}
                    {!isAdmin && (act.status === "open" || act.status === "rejected") && (
                      <button
                        onClick={() => handleOpenActionModal(act)}
                        className="flex-1 bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700 text-white font-black text-[10px] py-1.5 rounded-lg transition text-center cursor-pointer flex items-center justify-center gap-1.5"
                      >
                        <Camera className="w-3.5 h-3.5" />
                        <span>조치 결과 등록</span>
                      </button>
                    )}

                    {/* 어드민: 사업장 측의 결과 보고 승인 대기 중인 경우 의사결정 */}
                    {isAdmin && act.status === "completionRequested" && (
                      <>
                        <button
                          onClick={() => handleApproveAction(act)}
                          className="bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white font-black text-[10px] px-3.5 py-1.5 rounded-lg transition cursor-pointer flex items-center justify-center gap-1"
                        >
                          <CheckCircle className="w-3.5 h-3.5" />
                          <span>조치 승인</span>
                        </button>
                        <button
                          onClick={() => handleRejectAction(act)}
                          className="bg-rose-50 hover:bg-rose-100 text-rose-600 font-black text-[10px] px-3.5 py-1.5 rounded-lg transition cursor-pointer"
                        >
                          반려 보완
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 3. 사업장: 개선조치 피드백 보고서 등록 모달 */}
      {isActionModalOpen && selectedAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="bg-white rounded-3xl border border-slate-200 max-w-2xl w-full shadow-2xl flex flex-col max-h-[90vh] animate-scale-up text-left">
            <div className="px-6 py-5 border-b border-slate-100 flex items-center justify-between shrink-0">
              <h3 className="text-sm font-black text-slate-800 flex items-center gap-2">
                <Camera className="w-5 h-5 text-indigo-600" />
                <span>개선조치 조치 결과 보고서 작성</span>
              </h3>
              <button
                onClick={() => {
                  setIsActionModalOpen(false);
                  setSelectedAction(null);
                }}
                className="p-1 rounded-lg hover:bg-slate-100 transition cursor-pointer"
              >
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4 max-h-[calc(90vh-140px)] text-left">
              {/* 정보 배너 */}
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 text-[11px] text-slate-600 space-y-1">
                <span className="bg-rose-100 text-rose-700 text-[8.5px] font-black px-1.5 py-0.5 rounded-md uppercase tracking-wider inline-block">미흡 지적사항</span>
                <h5 className="font-extrabold text-slate-800 text-[11.5px] leading-relaxed mt-1">{selectedAction.questionText}</h5>
                <p className="pt-2 border-t border-slate-200 mt-2 font-bold text-[10px]">
                  📌 지적 사유: <strong className="text-rose-600">{selectedAction.deficientDescription}</strong> • 위치: {selectedAction.location || "현장"}
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-[11px] font-black text-slate-700 block">개선 조치 완료일 <span className="text-rose-500">*</span></label>
                  <input
                    type="date"
                    value={actionDate}
                    onChange={(e) => setActionDate(e.target.value)}
                    className="w-full border border-slate-200 rounded-xl px-3.5 py-2 text-xs focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 outline-none font-bold"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-black text-slate-700 block">조치 세부 결과 내역 <span className="text-rose-500">*</span></label>
                <textarea
                  value={actionDescription}
                  onChange={(e) => setActionDescription(e.target.value)}
                  placeholder="예: '부적합이 지적된 제3라인 배전반 내부의 미세 금속 분진을 방폭형 청소기를 사용하여 완벽히 소정 청소 완료하였습니다.'"
                  rows={4}
                  className="w-full border border-slate-200 rounded-xl px-3.5 py-2 text-xs focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 outline-none font-bold resize-none leading-relaxed"
                />
              </div>

              {/* 멀티 조치 후 증적 사진 업로드 */}
              <div className="space-y-2">
                <label className="text-[11px] font-black text-slate-700 block">개선 완료 증적 사진 (조치 후 사진) <span className="text-rose-500">*</span></label>
                
                <div className="flex flex-wrap gap-2 items-center">
                  {actionPhotos.map((ph, idx) => (
                    <div key={idx} className="relative w-20 h-20 border border-slate-300 rounded-xl overflow-hidden group">
                      <PhotoImage photo={ph} alt="조치 후 사진" className="w-full h-full object-cover" />
                      <button
                        type="button"
                        onClick={() => setActionPhotos(prev => prev.filter((_, pIdx) => pIdx !== idx))}
                        className="absolute top-1 right-1 bg-black/60 text-white rounded-full p-0.5 hover:bg-black/80 transition z-10"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}

                  {actionPhotos.length < 3 && (
                    <div
                      onClick={() => fileInputRef.current?.click()}
                      className="w-20 h-20 border-2 border-dashed border-slate-300 hover:border-indigo-400 bg-slate-50 hover:bg-indigo-50/20 rounded-xl flex flex-col items-center justify-center cursor-pointer transition text-slate-400"
                    >
                      <input
                        type="file"
                        ref={fileInputRef}
                        onChange={handlePhotoUpload}
                        accept={EVIDENCE_ACCEPT}
                        className="hidden"
                      />
                      {photoUploading ? (
                        <Loader2 className="w-5 h-5 text-indigo-500 animate-spin" />
                      ) : (
                        <>
                          <Camera className="w-5 h-5 text-slate-400" />
                          <span className="text-[8px] font-black text-slate-400 mt-1">업로드</span>
                        </>
                      )}
                    </div>
                  )}
                </div>
                <p className="text-[9.5px] text-slate-400 font-bold">* 조치 완료를 심사받기 위해 교체 부위나 작업 현장의 선명한 증적 사진이 필수입니다.</p>
              </div>
            </div>

            {/* 푸터 */}
            <div className="px-6 py-4.5 bg-slate-50 border-t border-slate-100 flex justify-between items-center shrink-0">
              <span className="text-[10px] text-slate-400 font-bold uppercase tracking-widest">Corrective Feedback Register</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsActionModalOpen(false);
                    setSelectedAction(null);
                  }}
                  className="bg-white border border-slate-200 hover:bg-slate-50 text-slate-600 font-bold text-xs px-4 py-2.5 rounded-2xl transition cursor-pointer"
                >
                  취소
                </button>
                <button
                  type="button"
                  onClick={handleSubmitActionReport}
                  className="bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700 text-white font-black text-xs px-6 py-2.5 rounded-2xl transition shadow-sm cursor-pointer"
                >
                  결과 보고서 하달
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 4. 공통: 개선조치 상세 추적서 (Before-After 비교 뷰어) 모달 */}
      {viewingAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="bg-white rounded-3xl border border-slate-200 max-w-4xl w-full shadow-2xl overflow-hidden flex flex-col max-h-[90vh] animate-scale-up text-left">
            <div className="px-6 py-5 bg-slate-50 border-b border-slate-100 flex items-center justify-between shrink-0">
              <div>
                <h3 className="text-sm font-black text-slate-800 flex items-center gap-2">
                  <ShieldAlert className="w-5 h-5 text-rose-500" />
                  <span>개선조치 이행 감사 보고서 [상세]</span>
                </h3>
                <p className="text-[10px] text-slate-400 font-bold mt-1">
                  공장명: {viewingAction.siteName} • 양식명: {viewingAction.categoryName} • 위험등급: <span className="uppercase font-black text-rose-500">{viewingAction.riskLevel}</span>
                </p>
              </div>
              <button
                onClick={() => setViewingAction(null)}
                className="p-1 rounded-lg hover:bg-slate-200 transition cursor-pointer"
              >
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>

            {/* 본체 */}
            <div className="p-6 overflow-y-auto space-y-6 max-h-[calc(90vh-140px)]">
              {/* 핵심 문항 */}
              <div className="border-b border-slate-100 pb-4">
                <span className="bg-slate-100 text-slate-600 text-[8.5px] font-black px-1.5 py-0.5 rounded-md uppercase tracking-wider block w-max">지적 항목 핵심내용</span>
                <p className="text-sm font-black text-slate-800 mt-2 leading-relaxed">
                  {viewingAction.questionText}
                </p>
              </div>

              {/* Before vs After 비교 사진 패널 */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-1">
                {/* 1) 조치 전 (Before) */}
                <div className="bg-rose-50/30 border border-rose-100 rounded-2xl p-4.5 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="bg-rose-100 text-rose-700 text-[9px] font-black px-2 py-0.5 rounded-full uppercase tracking-wider">
                      ● 조치 전 상황 (Before)
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    <span className="text-[9px] font-black text-slate-400 block">미흡 지적 설명:</span>
                    <p className="text-[11.5px] text-slate-700 font-bold leading-relaxed">
                      {viewingAction.deficientDescription}
                    </p>
                  </div>
                  
                  {viewingAction.beforePhotos && viewingAction.beforePhotos.length > 0 ? (
                    <div className="space-y-1.5">
                      <span className="text-[9px] font-black text-slate-400 block">지적 현장 원본 사진:</span>
                      <div className="flex flex-wrap gap-2">
                        {viewingAction.beforePhotos.map((ph, idx) => (
                          <PhotoImage key={idx} photo={ph} alt="조치 전" className="w-20 h-20 object-cover rounded-xl border border-slate-200 shadow-3xs" />
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="py-6 text-center text-[10.5px] text-slate-400 font-bold bg-white rounded-xl border border-dashed border-rose-200">
                      등록된 조치 전 현장 사진이 없습니다.
                    </div>
                  )}
                </div>

                {/* 2) 조치 후 (After) */}
                <div className="bg-emerald-50/20 border border-emerald-100 rounded-2xl p-4.5 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="bg-emerald-100 text-emerald-700 text-[9px] font-black px-2 py-0.5 rounded-full uppercase tracking-wider">
                      ● 조치 완료 보고 (After)
                    </span>
                    {viewingAction.completedDate && (
                      <span className="text-[9.5px] text-slate-400 font-mono font-semibold">
                        조치일: {viewingAction.completedDate}
                      </span>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    <span className="text-[9px] font-black text-slate-400 block">개선 보완 실행 내역:</span>
                    <p className="text-[11.5px] text-slate-700 font-bold leading-relaxed">
                      {viewingAction.completionDescription || "아직 사업장 조치 보고서가 접수되지 않았습니다."}
                    </p>
                  </div>

                  {viewingAction.afterPhotos && viewingAction.afterPhotos.length > 0 ? (
                    <div className="space-y-1.5">
                      <span className="text-[9px] font-black text-slate-400 block">이행 검증 증적 사진:</span>
                      <div className="flex flex-wrap gap-2">
                        {viewingAction.afterPhotos.map((ph, idx) => (
                          <PhotoImage key={idx} photo={ph} alt="조치 후" className="w-20 h-20 object-cover rounded-xl border border-slate-200 shadow-3xs" />
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="py-6 text-center text-[10.5px] text-slate-400 font-bold bg-white rounded-xl border border-dashed border-emerald-100">
                      조치 이행 후 증적 자료가 아직 보고되지 않았습니다.
                    </div>
                  )}
                </div>
              </div>

              {/* 반려 이력 및 기타 피드백 메모 */}
              {viewingAction.status === "rejected" && viewingAction.verificationOpinion && (
                <div className="bg-rose-50 border border-rose-100 rounded-2xl p-4 text-[11px] text-rose-950 font-bold leading-relaxed">
                  💡 피드백 의견: "{viewingAction.verificationOpinion}"
                </div>
              )}
            </div>

            <div className="px-6 py-4.5 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                disabled={loadingPrintRecord}
                onClick={() => handleOpenActionPrint(false)}
                className="bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-bold text-xs px-4 py-2.5 rounded-2xl transition cursor-pointer flex items-center gap-1.5 shadow-3xs disabled:opacity-50"
              >
                {loadingPrintRecord ? <Loader2 className="w-4 h-4 animate-spin text-indigo-600" /> : <Printer className="w-4 h-4 text-indigo-600" />}
                <span>인쇄 미리보기</span>
              </button>

              <button
                type="button"
                disabled={loadingPrintRecord}
                onClick={() => handleOpenActionPrint(true)}
                className="bg-slate-800 hover:bg-slate-900 text-white font-bold text-xs px-4 py-2.5 rounded-2xl transition cursor-pointer flex items-center gap-1.5 shadow-3xs disabled:opacity-50"
              >
                {loadingPrintRecord ? <Loader2 className="w-4 h-4 animate-spin text-emerald-400" /> : <FileDown className="w-4 h-4 text-emerald-400" />}
                <span>PDF 저장</span>
              </button>

              <button
                type="button"
                onClick={() => setViewingAction(null)}
                className="bg-indigo-600 hover:bg-indigo-500 text-white font-black text-xs px-5 py-2.5 rounded-2xl transition shadow-sm cursor-pointer"
              >
                확인 완료
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 인쇄 미리보기 / PDF 저장 전용 모달 */}
      {isPrintPreviewOpen && actionRecordForPrint && (
        <SelfInspectionPrintPreview
          record={actionRecordForPrint}
          onClose={() => {
            setIsPrintPreviewOpen(false);
            setActionRecordForPrint(null);
            setPrintAutoPrint(false);
          }}
          initialReportType="deficiencies"
          autoPrint={printAutoPrint}
          userSiteId={userSiteId}
          isAdmin={isAdmin}
        />
      )}
    </div>
  );
}
