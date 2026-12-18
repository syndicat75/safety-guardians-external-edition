/**
 * @file SelfInspectionManagement.tsx
 * @description 사업장 자체점검 메인 대시보드 컴포넌트입니다.
 *             안전보건관리담당자 및 관리감독자가 자율 및 배포 자체점검을 수행하고 개선조치를 관리할 수 있도록 지원합니다.
 */

import React, { useState, useEffect } from "react";
import { CurrentUser, SelfInspectionTemplate } from "../../types";
import { 
  seedInitialSelfInspectionTemplate,
  getTemplateList,
  migrateSelfInspectionAssignmentsToV2
} from "../../utils/selfInspectionService";
import { logFunctionCall } from "../../utils/logger";
import { 
  getSelfInspectionUserRoleBadge, 
  canUserCreateSelfInspection, 
  isSelfInspectionSupervisor 
} from "../../utils/selfInspectionPermissions";

// 세부 서브 컴포넌트들
import SelfInspectionTemplateList from "./SelfInspectionTemplateList";
import SelfInspectionAssignmentList from "./SelfInspectionAssignmentList";
import SelfInspectionRecordList from "./SelfInspectionRecordList";
import SelfInspectionActionList from "./SelfInspectionActionList";
import SelfInspectionRecordForm from "./SelfInspectionRecordForm";
import SelectTemplateModal from "./SelectTemplateModal";

// 아이콘
import { 
  ClipboardCheck, 
  Layers, 
  Send, 
  AlertTriangle, 
  FileText, 
  Settings,
  ShieldCheck,
  CheckCircle,
  HelpCircle,
  UserCheck
} from "lucide-react";

interface SelfInspectionManagementProps {
  currentUser: CurrentUser;
}

/**
 * @function SelfInspectionManagement
 * @description 자체점검 시스템의 메인 진입 컴포넌트입니다. 사용자 권한에 따라 탭 메뉴와 점검 작성 화면을 라우팅합니다.
 * @param {SelfInspectionManagementProps} props - 현재 로그인한 사용자 정보
 */
export default function SelfInspectionManagement({ currentUser }: SelfInspectionManagementProps) {
  logFunctionCall("SelfInspectionManagement.render", { userId: currentUser.id, role: currentUser.role, safetyDutyRole: currentUser.safetyDutyRole });
  const isAdmin = currentUser.role === "admin" || currentUser.id === "admin";
  const isSupervisor = isSelfInspectionSupervisor(currentUser);
  
  // 탭 제어 (어드민: TEMPLATES | ASSIGNMENTS | RECORDS | ACTIONS, 사업장: MY_RECORDS | MY_ACTIONS)
  const [activeTab, setActiveTab] = useState<string>(() => {
    return isAdmin ? "ASSIGNMENTS" : "MY_RECORDS";
  });

  // 점검 작성 폼 제어
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [selectedAssignmentId, setSelectedAssignmentId] = useState<string | null>(null);
  const [isFormOpen, setIsFormOpen] = useState<boolean>(false);

  // 템플릿 목록 및 수시 선택 모달 제어
  const [templates, setTemplates] = useState<SelfInspectionTemplate[]>([]);
  const [isSelectModalOpen, setIsSelectModalOpen] = useState<boolean>(false);

  // 시딩 상태
  const [isSeeding, setIsSeeding] = useState<boolean>(false);
  const [hasTemplates, setHasTemplates] = useState<boolean>(true);

  // 1. 초기 템플릿 검사 및 자동 시딩 / 배포 스키마 v2 마이그레이션 연동
  useEffect(() => {
    async function checkAndSeed() {
      try {
        const list = await getTemplateList();
        setTemplates(list);
        if (list.length === 0) {
          setHasTemplates(false);
          setIsSeeding(true);
          const seeded = await seedInitialSelfInspectionTemplate(currentUser);
          if (seeded) {
            setHasTemplates(true);
            const refetched = await getTemplateList();
            setTemplates(refetched);
          }
          setIsSeeding(false);
        }
      } catch (error) {
        console.error("Failed to seed initial self inspection templates", error);
        setIsSeeding(false);
      }

      // v2 schema migration (admin only)
      if (isAdmin) {
        try {
          await migrateSelfInspectionAssignmentsToV2(currentUser);
        } catch (error) {
          console.error("Failed to run schema v2 migration", error);
        }
      }
    }
    checkAndSeed();
  }, [currentUser, isAdmin]);

  // 점검작성 시작 콜백
  const handleStartInspection = (templateId: string, versionId: string, assignmentId: string | null, recordId: string | null = null) => {
    setSelectedTemplateId(templateId);
    setSelectedAssignmentId(assignmentId);
    setSelectedRecordId(recordId);
    setIsFormOpen(true);
  };

  const handleCloseForm = () => {
    setIsFormOpen(false);
    setSelectedRecordId(null);
    setSelectedTemplateId(null);
    setSelectedAssignmentId(null);
  };

  if (isSeeding) {
    return (
      <div className="flex flex-col items-center justify-center py-20 bg-white rounded-3xl border border-slate-200 shadow-xs max-w-7xl mx-auto text-center">
        <div className="relative w-16 h-16 mb-4 mx-auto">
          <div className="absolute inset-0 rounded-full border-4 border-indigo-500/20"></div>
          <div className="absolute inset-0 rounded-full border-4 border-indigo-500 border-t-transparent animate-spin"></div>
        </div>
        <h3 className="text-sm font-black text-slate-800">초기 템플릿 설치 중</h3>
        <p className="text-[11px] text-slate-500 font-bold mt-1">자체점검표와 점검현황을 불러오고 있습니다...</p>
      </div>
    );
  }

  // 실제 점검 작성/수정 화면이 켜졌을 때
  if (isFormOpen && selectedTemplateId) {
    return (
      <SelfInspectionRecordForm
        currentUser={currentUser}
        templateId={selectedTemplateId}
        assignmentId={selectedAssignmentId}
        recordId={selectedRecordId}
        onClose={handleCloseForm}
      />
    );
  }

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      {/* 고품격 상단 브리핑 카드 */}
      <div className="bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 text-white rounded-3xl p-6 md:p-8 shadow-xl relative overflow-hidden">
        <div className="absolute right-0 bottom-0 opacity-10 pointer-events-none transform translate-y-1/4 translate-x-1/10">
          <ClipboardCheck className="w-96 h-96" />
        </div>
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 relative z-10 text-left">
          <div className="space-y-2">
            <span className="inline-flex items-center gap-1.5 bg-indigo-500/25 border border-indigo-400/20 px-3 py-1 rounded-full text-[10px] font-black text-indigo-300 uppercase tracking-widest">
              <ShieldCheck className="w-3.5 h-3.5" /> SITE SELF-INSPECTION MANAGEMENT
            </span>
            <h2 className="text-2xl md:text-3xl font-black tracking-tight font-sans">
              사업장 자체점검 시스템
            </h2>
            <p className="text-xs text-slate-300 font-medium max-w-3xl leading-relaxed">
              법정·정부기관·본사 점검표를 활용해 안전보건관리담당자 및 관리감독자가 계절·기상·작업·재해유형별 자체점검을 직접 실시하고, 미흡사항의 개선조치부터 이행 확인까지 체계적으로 관리합니다. 점검표 등록·배포, 수시점검, 전자결재 및 점검 이력관리를 하나의 시스템에서 제공합니다.
            </p>
          </div>
          
          {canUserCreateSelfInspection(currentUser) && !isAdmin && (
            <button
              onClick={() => {
                logFunctionCall("SelfInspectionManagement.openSelectModal");
                setIsSelectModalOpen(true);
              }}
              className="bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700 text-white font-black text-xs px-6 py-3.5 rounded-2xl transition shadow-md shadow-indigo-900/30 shrink-0 cursor-pointer flex items-center gap-2 justify-center"
            >
              <ClipboardCheck className="w-4 h-4" />
              <span>수시 자체점검 시작</span>
            </button>
          )}
        </div>
      </div>

      {/* 탭 구조 네비게이션 */}
      <div className="flex flex-col md:flex-row md:items-center justify-between border-b border-slate-200 pb-1 gap-4">
        <div className="flex flex-wrap gap-1.5 bg-slate-100 p-1 rounded-2xl shrink-0">
          {isAdmin ? (
            <>
              <button
                onClick={() => setActiveTab("ASSIGNMENTS")}
                className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-black transition-all cursor-pointer ${
                  activeTab === "ASSIGNMENTS" 
                    ? "bg-white text-indigo-600 shadow-sm" 
                    : "text-slate-600 hover:text-slate-900 hover:bg-slate-200/50"
                }`}
              >
                <Send className="w-4 h-4" />
                <span>점검 배포 관리</span>
              </button>
              <button
                onClick={() => setActiveTab("TEMPLATES")}
                className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-black transition-all cursor-pointer ${
                  activeTab === "TEMPLATES" 
                    ? "bg-white text-indigo-600 shadow-sm" 
                    : "text-slate-600 hover:text-slate-900 hover:bg-slate-200/50"
                }`}
              >
                <Layers className="w-4 h-4" />
                <span>체크리스트 양식 관리</span>
              </button>
              <button
                onClick={() => setActiveTab("RECORDS")}
                className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-black transition-all cursor-pointer ${
                  activeTab === "RECORDS" 
                    ? "bg-white text-indigo-600 shadow-sm" 
                    : "text-slate-600 hover:text-slate-900 hover:bg-slate-200/50"
                }`}
              >
                <FileText className="w-4 h-4" />
                <span>전사 자체점검 대장</span>
              </button>
              <button
                onClick={() => setActiveTab("ACTIONS")}
                className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-black transition-all cursor-pointer ${
                  activeTab === "ACTIONS" 
                    ? "bg-white text-indigo-600 shadow-sm" 
                    : "text-slate-600 hover:text-slate-900 hover:bg-slate-200/50"
                }`}
              >
                <AlertTriangle className="w-4 h-4" />
                <span>전사 개선조치 현황</span>
              </button>
            </>
          ) : (
            <>
              <button
                onClick={() => setActiveTab("MY_RECORDS")}
                className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-black transition-all cursor-pointer ${
                  activeTab === "MY_RECORDS" 
                    ? "bg-white text-indigo-600 shadow-sm" 
                    : "text-slate-600 hover:text-slate-900 hover:bg-slate-200/50"
                }`}
              >
                <ClipboardCheck className="w-4 h-4" />
                <span>내 사업장 자체점검 대장</span>
              </button>
              <button
                onClick={() => setActiveTab("MY_ACTIONS")}
                className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-black transition-all cursor-pointer ${
                  activeTab === "MY_ACTIONS" 
                    ? "bg-white text-indigo-600 shadow-sm" 
                    : "text-slate-600 hover:text-slate-900 hover:bg-slate-200/50"
                }`}
              >
                <AlertTriangle className="w-4 h-4" />
                <span>내 개선요청 및 조치 관리</span>
              </button>
            </>
          )}
        </div>

        <div className="text-right shrink-0">
          <span className="inline-flex items-center gap-1.5 text-[10.5px] font-bold text-slate-500 bg-slate-100 border border-slate-200 px-3 py-1 rounded-lg select-none">
            <Settings className="w-3.5 h-3.5 text-slate-400" />
            권한: <strong className="text-indigo-600">{getSelfInspectionUserRoleBadge(currentUser)}</strong>
          </span>
        </div>
      </div>

      {/* 탭 내용 분기부 */}
      <div className="w-full">
        {/* 어드민 뷰 */}
        {isAdmin && activeTab === "TEMPLATES" && (
          <SelfInspectionTemplateList currentUser={currentUser} />
        )}
        {isAdmin && activeTab === "ASSIGNMENTS" && (
          <SelfInspectionAssignmentList 
            currentUser={currentUser} 
            onStartInspection={handleStartInspection}
          />
        )}
        {isAdmin && activeTab === "RECORDS" && (
          <SelfInspectionRecordList 
            currentUser={currentUser} 
            onEditInspection={(tid, vid, aid, rid) => handleStartInspection(tid, vid, aid, rid)}
          />
        )}
        {isAdmin && activeTab === "ACTIONS" && (
          <SelfInspectionActionList currentUser={currentUser} />
        )}

        {/* 사업장 뷰 */}
        {!isAdmin && activeTab === "MY_RECORDS" && (
          <SelfInspectionRecordList 
            currentUser={currentUser} 
            onEditInspection={(tid, vid, aid, rid) => handleStartInspection(tid, vid, aid, rid)}
          />
        )}
        {!isAdmin && activeTab === "MY_ACTIONS" && (
          <SelfInspectionActionList currentUser={currentUser} />
        )}
      </div>

      {/* 수시 자체점검 양식 선택 모달 */}
      <SelectTemplateModal
        isOpen={isSelectModalOpen}
        onClose={() => setIsSelectModalOpen(false)}
        templates={templates}
        onSelect={(templateId, versionId) => {
          setIsSelectModalOpen(false);
          handleStartInspection(templateId, versionId, null);
        }}
        currentUser={currentUser}
      />
    </div>
  );
}
