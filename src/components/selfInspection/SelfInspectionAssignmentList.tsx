import React, { useState, useEffect } from "react";
import { CurrentUser, SelfInspectionAssignment, SelfInspectionTemplate } from "../../types";
import { 
  getAssignments, 
  getTemplateList, 
  createAssignment, 
  updateAssignmentStatus 
} from "../../utils/selfInspectionService";
import { WORKPLACES } from "../../data/workplaces";
import { 
  Send, 
  Plus, 
  X, 
  Calendar, 
  Building, 
  FileText, 
  CheckCircle, 
  AlertTriangle,
  Play,
  Square,
  RefreshCw,
  Clock
} from "lucide-react";

interface SelfInspectionAssignmentListProps {
  currentUser: CurrentUser;
  onStartInspection: (templateId: string, versionId: string, assignmentId: string | null, recordId: string | null) => void;
}

export default function SelfInspectionAssignmentList({ currentUser, onStartInspection }: SelfInspectionAssignmentListProps) {
  const [assignments, setAssignments] = useState<SelfInspectionAssignment[]>([]);
  const [templates, setTemplates] = useState<SelfInspectionTemplate[]>([]);
  const [loading, setLoading] = useState<boolean>(true);

  // 배포 생성 모달
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [assignTitle, setAssignTitle] = useState<string>("");
  const [assignDesc, setAssignDesc] = useState<string>("");
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>("");
  const [assignDueDate, setAssignDueDate] = useState<string>("");
  const [selectedSites, setSelectedSites] = useState<string[]>([]);
  const [assignFreq, setAssignFreq] = useState<'regular_quarter' | 'ad_hoc' | 'special'>("ad_hoc");

  useEffect(() => {
    loadData();
  }, []);

  const loadData = async (forceRefresh: boolean = false) => {
    setLoading(true);
    try {
      const [assigns, temps] = await Promise.all([
        getAssignments(forceRefresh),
        getTemplateList(forceRefresh)
      ]);
      setAssignments(assigns);
      setTemplates(temps);
      if (temps.length > 0) {
        setSelectedTemplateId(temps[0].id);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const handleSelectAllSites = () => {
    if (selectedSites.length === WORKPLACES.length) {
      setSelectedSites([]);
    } else {
      setSelectedSites(WORKPLACES.map(w => w.id));
    }
  };

  const handleToggleSite = (siteId: string) => {
    setSelectedSites(prev => 
      prev.includes(siteId) 
        ? prev.filter(id => id !== siteId) 
        : [...prev, siteId]
    );
  };

  const handleCreateAssignment = async () => {
    if (!assignTitle.trim()) {
      alert("배포 계획 명칭을 입력해 주세요.");
      return;
    }
    if (selectedSites.length === 0) {
      alert("배포 대상 사업장을 최소 1개소 이상 지정해 주세요.");
      return;
    }
    if (!assignDueDate) {
      alert("점검 마감 기한을 설정해 주세요.");
      return;
    }

    try {
      const targetTemplate = templates.find(t => t.id === selectedTemplateId);
      if (!targetTemplate) return;

      const assignmentId = `assign_${Date.now()}`;
      const newAssignment: Omit<SelfInspectionAssignment, "createdAt" | "createdByUid"> = {
        id: assignmentId,
        templateId: selectedTemplateId,
        templateVersionId: `${selectedTemplateId}_v${targetTemplate.currentVersion}`,
        templateTitle: targetTemplate.title,
        title: assignTitle,
        instructions: assignDesc || `${assignTitle} 안전점검 지시사항`,
        targetType: "sites",
        targetSiteIds: selectedSites,
        startDate: new Date().toISOString().substring(0, 10),
        dueDate: assignDueDate,
        frequency: assignFreq,
        status: "active",
        requireManagerConfirmation: false,
        requireHeadOfficeConfirmation: false
      };

      await createAssignment(newAssignment, currentUser);
      alert(`[${assignTitle}] 배포 계획이 성공적으로 배포 및 수립되었습니다!`);
      setIsModalOpen(false);
      resetForm();
      loadData();
    } catch (err: any) {
      console.error(err);
      alert("배포하는 중 오류가 발생했습니다: " + err.message);
    }
  };

  const resetForm = () => {
    setAssignTitle("");
    setAssignDesc("");
    setAssignDueDate("");
    setSelectedSites([]);
    setAssignFreq("ad_hoc");
    if (templates.length > 0) {
      setSelectedTemplateId(templates[0].id);
    }
  };

  const handleChangeStatus = async (assignmentId: string, status: 'active' | 'closed' | 'cancelled') => {
    const confirmation = window.confirm(`해당 배포 계획의 상태를 [${status === 'active' ? '진행중' : status === 'closed' ? '마감완료' : '배포취소'}] 상태로 변경하시겠습니까?`);
    if (!confirmation) return;

    try {
      await updateAssignmentStatus(assignmentId, status, currentUser);
      loadData();
    } catch (err: any) {
      alert("상태를 업데이트하는 중 에러가 유도되었습니다: " + err.message);
    }
  };

  return (
    <div className="space-y-4 text-left">
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="text-sm font-black text-slate-800 flex items-center gap-2">
              <Send className="w-4 h-4 text-indigo-600" />
              <span>전사 자체점검 배포 목록</span>
            </h3>
            <p className="text-[10px] text-slate-400 font-bold mt-0.5">
              본사에서 하달하여 전사 공장에서 일제히 수행해야 할 수시 및 정기 안전 자체점검 배포 일정입니다.
            </p>
          </div>
          <button
            onClick={() => setIsModalOpen(true)}
            className="bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700 text-white font-black text-xs px-4 py-2.5 rounded-xl transition flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>새 배포 계획 수립</span>
          </button>
        </div>

        {loading ? (
          <div className="py-12 flex flex-col items-center justify-center">
            <RefreshCw className="w-7 h-7 text-indigo-500 animate-spin" />
            <p className="text-[11px] text-slate-400 font-bold mt-2">일정을 불러오고 있습니다...</p>
          </div>
        ) : assignments.length === 0 ? (
          <div className="py-16 text-center text-xs text-slate-400 font-bold bg-slate-50 rounded-2xl border border-dashed border-slate-200">
            현재 등록된 배포 계획이 없습니다. 새로운 지시 양식을 배포해 보세요.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {assignments.map(assign => {
              try {
                if (!assign || !assign.id) {
                  throw new Error("Invalid assignment data");
                }
                const targetSiteIds = Array.isArray(assign.targetSiteIds)
                  ? assign.targetSiteIds
                  : [];
                const totalSitesCount = targetSiteIds.length;
                const title = assign.title || "제목 미지정";
                const instructions = assign.instructions || "별도 지시사항 없음";
                const dueDate = assign.dueDate || "미지정";

                return (
                  <div key={assign.id} className="bg-white border border-slate-200 hover:border-slate-300 rounded-2xl p-4.5 transition flex flex-col justify-between space-y-4 shadow-3xs text-left">
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className={`text-[8.5px] font-black px-2 py-0.5 rounded-md uppercase tracking-wider ${
                          assign.frequency === "regular_quarter" 
                            ? "bg-indigo-50 text-indigo-600 border border-indigo-100" 
                            : assign.frequency === "special" 
                            ? "bg-rose-50 text-rose-600 border border-rose-100" 
                            : "bg-slate-100 text-slate-600 border border-slate-200"
                        }`}>
                          {assign.frequency === "regular_quarter" ? "분기 정기" : assign.frequency === "special" ? "특별 지시" : "수시 자율"}
                        </span>
                        
                        <span className={`text-[9px] font-black px-1.5 py-0.5 rounded-md ${
                          assign.status === "active" 
                            ? "bg-emerald-50 text-emerald-600 border border-emerald-100" 
                            : assign.status === "closed" 
                            ? "bg-slate-100 text-slate-500" 
                            : "bg-rose-50 text-rose-500"
                        }`}>
                          {assign.status === "active" ? "● 진행중" : assign.status === "closed" ? "마감완료" : "배포취소"}
                        </span>
                      </div>

                      <h4 className="text-xs font-black text-slate-800 line-clamp-1 leading-snug">
                        {title}
                      </h4>
                      <p className="text-[10px] text-slate-400 font-medium line-clamp-2 leading-relaxed">
                        {instructions}
                      </p>
                    </div>

                    <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-200/40 space-y-1 text-[10px] text-slate-500">
                      <div className="flex items-center gap-1.5 font-bold">
                        <Building className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span>대상: <strong className="text-slate-700">{totalSitesCount}개소</strong> 사업장 지정</span>
                      </div>
                      <div className="flex items-center gap-1.5 font-bold">
                        <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span>마감: <strong className="text-indigo-600">{dueDate}</strong> 마감</span>
                      </div>
                    </div>

                    {/* 제어 컨트롤러 */}
                    <div className="flex gap-1.5 pt-3 border-t border-slate-100">
                      {assign.status === "active" ? (
                        <>
                          <button
                            onClick={() => handleChangeStatus(assign.id, "closed")}
                            className="flex-1 bg-slate-100 hover:bg-slate-200 text-slate-600 font-bold text-[10px] py-1.5 rounded-lg transition text-center cursor-pointer flex items-center justify-center gap-1"
                          >
                            <Square className="w-3 h-3 text-slate-500" />
                            <span>강제 마감</span>
                          </button>
                          <button
                            onClick={() => handleChangeStatus(assign.id, "cancelled")}
                            className="bg-rose-50 hover:bg-rose-100 text-rose-600 font-bold text-[10px] px-2.5 py-1.5 rounded-lg transition text-center cursor-pointer flex items-center justify-center"
                            title="배포 취소"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </>
                      ) : (
                        <button
                          onClick={() => handleChangeStatus(assign.id, "active")}
                          className="flex-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-600 font-bold text-[10px] py-1.5 rounded-lg transition text-center cursor-pointer flex items-center justify-center gap-1"
                        >
                          <Play className="w-3 h-3 text-indigo-500" />
                          <span>다시 진행</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              } catch (err) {
                console.error("[Assignment Card Render Error] ID:", assign?.id, err);
                return (
                  <div key={assign?.id || Math.random().toString()} className="bg-rose-50 border border-rose-200 rounded-2xl p-4.5 flex flex-col justify-between space-y-4 shadow-3xs text-left">
                    <div className="space-y-2">
                      <div className="flex items-center gap-1.5 text-rose-600 font-black text-xs">
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                        <span>데이터 확인 필요</span>
                      </div>
                      <p className="text-[10px] text-slate-400 font-medium">
                        해당 배포 문서는 올바르지 않은 데이터 형식을 가지고 있어 세부 정보를 불러오지 못했습니다.
                      </p>
                    </div>
                  </div>
                );
              }
            })}
          </div>
        )}
      </div>

      {/* 배포 생성 모달 */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="bg-white rounded-3xl border border-slate-200 max-w-2xl w-full shadow-2xl flex flex-col max-h-[90vh] animate-scale-up">
            {/* 헤더 */}
            <div className="px-6 py-5 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-black text-slate-800 flex items-center gap-2">
                <Send className="w-5 h-5 text-indigo-600" />
                <span>새 자체점검 배포 계획 수립</span>
              </h3>
              <button
                onClick={() => {
                  setIsModalOpen(false);
                  resetForm();
                }}
                className="p-1 rounded-lg hover:bg-slate-100 transition cursor-pointer"
              >
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>

            {/* 바디 */}
            <div className="p-6 overflow-y-auto space-y-4 max-h-[calc(90vh-140px)] text-left">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-[11px] font-black text-slate-700 block">적용할 점검 양식 <span className="text-rose-500">*</span></label>
                  <select
                    value={selectedTemplateId}
                    onChange={(e) => setSelectedTemplateId(e.target.value)}
                    className="w-full border border-slate-200 rounded-xl px-3 py-2 text-xs outline-none font-bold text-slate-600 bg-white"
                  >
                    {templates.map(t => (
                      <option key={t.id} value={t.id}>{t.title} (v{t.currentVersion})</option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="text-[11px] font-black text-slate-700 block">점검 성격 (주기)</label>
                  <select
                    value={assignFreq}
                    onChange={(e: any) => setAssignFreq(e.target.value)}
                    className="w-full border border-slate-200 rounded-xl px-3 py-2 text-xs outline-none font-bold text-slate-600 bg-white"
                  >
                    <option value="ad_hoc">수시 수시점검</option>
                    <option value="regular_quarter">분기 정기점검</option>
                    <option value="special">특별 지시점검</option>
                  </select>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-black text-slate-700 block">배포 계획 제목 <span className="text-rose-500">*</span></label>
                <input
                  type="text"
                  value={assignTitle}
                  onChange={(e) => setAssignTitle(e.target.value)}
                  placeholder="예: 2026년 3분기 화재·폭발 예방 자체점검 수립"
                  className="w-full border border-slate-200 rounded-xl px-3.5 py-2 text-xs focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 outline-none font-bold"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-black text-slate-700 block">하달 지시 메시지</label>
                <textarea
                  value={assignDesc}
                  onChange={(e) => setAssignDesc(e.target.value)}
                  placeholder="공장 담당자들에게 강조할 유의 지시사항을 명기합니다."
                  rows={2}
                  className="w-full border border-slate-200 rounded-xl px-3.5 py-2 text-xs focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 outline-none font-bold resize-none"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-black text-slate-700 block">이행 마감일 지정 <span className="text-rose-500">*</span></label>
                <div className="relative">
                  <input
                    type="date"
                    value={assignDueDate}
                    onChange={(e) => setAssignDueDate(e.target.value)}
                    className="w-full border border-slate-200 rounded-xl px-3.5 py-2 text-xs focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 outline-none font-bold"
                  />
                </div>
              </div>

              {/* 대상 사업장 선택 멀티 셀렉터 */}
              <div className="space-y-2 pt-2 border-t border-slate-100">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-black text-slate-700 block">대상 사업장 지정 <span className="text-rose-500">*</span></label>
                  <button
                    type="button"
                    onClick={handleSelectAllSites}
                    className="text-[10px] font-black text-indigo-600 bg-indigo-50 hover:bg-indigo-100 px-2.5 py-1 rounded-lg transition"
                  >
                    {selectedSites.length === WORKPLACES.length ? "전체 해제" : "전체 공장 일괄 지정"}
                  </button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2 max-h-[140px] overflow-y-auto border border-slate-200 p-3 rounded-2xl bg-slate-50/50">
                  {WORKPLACES.map(w => {
                    const isSelected = selectedSites.includes(w.id);
                    return (
                      <div
                        key={w.id}
                        onClick={() => handleToggleSite(w.id)}
                        className={`p-2 rounded-xl border text-center text-[10px] font-black transition cursor-pointer select-none truncate ${
                          isSelected 
                            ? "bg-indigo-600 border-indigo-600 text-white shadow-xs" 
                            : "bg-white border-slate-200 text-slate-600 hover:border-slate-300"
                        }`}
                        title={w.name}
                      >
                        {w.name}
                      </div>
                    );
                  })}
                </div>
                <p className="text-[9.5px] text-slate-400 font-bold">
                  * 지정된 사업장 수: <strong className="text-indigo-600">{selectedSites.length}개소</strong> / 전체 {WORKPLACES.length}개소
                </p>
              </div>
            </div>

            {/* 푸터 */}
            <div className="px-6 py-4.5 bg-slate-50 border-t border-slate-100 flex justify-between items-center shrink-0">
              <span className="text-[10px] text-slate-400 font-bold uppercase tracking-widest">Safety Assignment Dispatcher</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsModalOpen(false);
                    resetForm();
                  }}
                  className="bg-white border border-slate-200 hover:bg-slate-50 text-slate-600 font-bold text-xs px-4.5 py-2.5 rounded-2xl transition cursor-pointer"
                >
                  취소
                </button>
                <button
                  type="button"
                  onClick={handleCreateAssignment}
                  className="bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700 text-white font-black text-xs px-6 py-2.5 rounded-2xl transition shadow-sm cursor-pointer"
                >
                  자체점검 배포 하달
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
