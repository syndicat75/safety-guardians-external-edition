import React, { useState, useEffect, useRef } from "react";
import { CurrentUser, SelfInspectionTemplate, SelfInspectionTemplateVersion, SelfInspectionCategory, SelfInspectionQuestion } from "../../types";
import { 
  getTemplateList, 
  getTemplateVersions, 
  saveNewTemplateAndVersion,
  parseTemplateFileWithAI,
  checkTemplateUsage,
  deleteTemplateMaster,
  archiveTemplateMaster,
  TemplateUsageInfo
} from "../../utils/selfInspectionService";
import {
  parseSelfInspectionCSV,
  exportCategoriesToCSV,
  generateEmptyCSVTemplate
} from "../../utils/selfInspectionCSVParser";
import { fireExplosionSelfInspectionCategories } from "../../data/fireExplosionSelfInspectionTemplate";
import { 
  Layers, 
  Plus, 
  Upload, 
  Check, 
  X, 
  Eye, 
  FileText, 
  Sparkles, 
  Building, 
  Info,
  Calendar,
  ChevronDown,
  ChevronUp,
  Loader2,
  Download,
  FileSpreadsheet,
  AlertTriangle,
  Trash2,
  RefreshCw,
  ShieldAlert
} from "lucide-react";

interface SelfInspectionTemplateListProps {
  currentUser: CurrentUser;
}

export default function SelfInspectionTemplateList({ currentUser }: SelfInspectionTemplateListProps) {
  const [templates, setTemplates] = useState<SelfInspectionTemplate[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // 선택된 템플릿의 상세 버전 조회
  const [selectedTemplate, setSelectedTemplate] = useState<SelfInspectionTemplate | null>(null);
  const [selectedVersions, setSelectedVersions] = useState<SelfInspectionTemplateVersion[]>([]);
  const [versionLoading, setVersionLoading] = useState<boolean>(false);
  const [viewingVersion, setViewingVersion] = useState<SelfInspectionTemplateVersion | null>(null);

  // 새 템플릿 생성 / AI 가져오기 모달 상태
  const [isCreateModalOpen, setIsCreateModalOpen] = useState<boolean>(false);
  const [newTemplateTitle, setNewTemplateTitle] = useState<string>("");
  const [newTemplateDesc, setNewTemplateDesc] = useState<string>("");
  const [newTemplateSource, setNewTemplateSource] = useState<'labor' | 'safety' | 'headOffice' | 'external' | 'self' | 'other'>("headOffice");
  const [newTemplateOrg, setNewTemplateOrg] = useState<string>("본사 안전보건팀");
  const [newTemplateInspType, setNewTemplateInspType] = useState<'regular' | 'adHoc' | 'special' | 'legal' | 'headOfficeRequest' | 'other'>("regular");
  const [isSaving, setIsSaving] = useState<boolean>(false);
  
  // AI 분석 파일 업로드 관련 상태
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [isDragOver, setIsDragOver] = useState<boolean>(false);
  const [aiParsing, setAiParsing] = useState<boolean>(false);
  const [parsedCategories, setParsedCategories] = useState<SelfInspectionCategory[]>([]);
  
  // CSV 파싱 통계 요약 상태
  const [csvSummary, setCsvSummary] = useState<{
    totalRows: number;
    validCount: number;
    errorCount: number;
    categoryCount: number;
    duplicateCount: number;
    skippedCount: number;
    errors: { row: number; error: string; severity: "error" | "warning" }[];
  } | null>(null);

  const isAdmin = currentUser.role === "admin" || currentUser.id === "admin";

  // 템플릿 삭제 및 사용중지 모달 상태
  const [deleteTargetTemplate, setDeleteTargetTemplate] = useState<SelfInspectionTemplate | null>(null);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState<boolean>(false);
  const [isCheckingUsage, setIsCheckingUsage] = useState<boolean>(false);
  const [usageInfo, setUsageInfo] = useState<TemplateUsageInfo | null>(null);
  const [targetQuestionCount, setTargetQuestionCount] = useState<number>(0);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);
  const [isArchiving, setIsArchiving] = useState<boolean>(false);

  // CSV 다운로드 트리거 헬퍼
  const triggerCSVDownload = (csvText: string, fileName: string) => {
    const bom = "\uFEFF";
    const blob = new Blob([bom + csvText], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.setAttribute("download", fileName);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleDownloadEmptyTemplate = () => {
    try {
      const csv = generateEmptyCSVTemplate();
      triggerCSVDownload(csv, "사업장_자체점검표_CSV_업로드_양식.csv");
    } catch (err) {
      console.error(err);
      alert("빈 양식 다운로드 중 오류가 발생했습니다.");
    }
  };

  const handleDownloadExampleTemplate = () => {
    try {
      const csv = exportCategoriesToCSV(fireExplosionSelfInspectionCategories);
      triggerCSVDownload(csv, "사업장_자체점검표_CSV_작성예시_화재폭발.csv");
    } catch (err) {
      console.error(err);
      alert("작성 예시 다운로드 중 오류가 발생했습니다.");
    }
  };

  // 대분류명 편집
  const handleCategoryNameChange = (catIdx: number, value: string) => {
    setParsedCategories(prev => prev.map((cat, idx) => {
      if (idx === catIdx) {
        return { ...cat, categoryName: value };
      }
      return cat;
    }));
  };

  // 대분류설명 편집
  const handleCategoryDescChange = (catIdx: number, value: string) => {
    setParsedCategories(prev => prev.map((cat, idx) => {
      if (idx === catIdx) {
        return { ...cat, categoryDescription: value };
      }
      return cat;
    }));
  };

  // 대분류 삭제
  const handleDeleteCategory = (catIdx: number) => {
    setParsedCategories(prev => prev.filter((_, idx) => idx !== catIdx));
  };

  // 대분류 추가
  const handleAddCategory = () => {
    const nextOrder = parsedCategories.length > 0 ? Math.max(...parsedCategories.map(c => c.categoryOrder)) + 1 : 1;
    const newCategory: SelfInspectionCategory = {
      categoryId: `cat_added_${Date.now()}`,
      categoryName: "새로운 대분류명",
      categoryOrder: nextOrder,
      categoryDescription: "대분류에 대한 설명을 입력하세요.",
      questions: []
    };
    setParsedCategories(prev => [...prev, newCategory]);
  };

  // 문항 편집
  const handleQuestionChange = (catIdx: number, qIdx: number, field: keyof SelfInspectionQuestion, value: any) => {
    setParsedCategories(prev => prev.map((cat, cIdx) => {
      if (cIdx === catIdx) {
        const updatedQuestions = cat.questions.map((q, idx) => {
          if (idx === qIdx) {
            return { ...q, [field]: value };
          }
          return q;
        });
        return { ...cat, questions: updatedQuestions };
      }
      return cat;
    }));
  };

  // 문항 삭제
  const handleDeleteQuestion = (catIdx: number, qIdx: number) => {
    setParsedCategories(prev => prev.map((cat, cIdx) => {
      if (cIdx === catIdx) {
        return {
          ...cat,
          questions: cat.questions.filter((_, idx) => idx !== qIdx)
        };
      }
      return cat;
    }));
  };

  // 문항 추가
  const handleAddQuestion = (catIdx: number) => {
    setParsedCategories(prev => prev.map((cat, cIdx) => {
      if (cIdx === catIdx) {
        const nextOrder = cat.questions.length > 0 ? Math.max(...cat.questions.map(q => q.questionOrder)) + 1 : 1;
        const newQuestion: SelfInspectionQuestion = {
          questionId: `q_added_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
          questionOrder: nextOrder,
          questionText: "새로운 평가문항 내용을 입력하세요.",
          guidance: "",
          legalBasis: "",
          riskLevel: "medium",
          answerType: "normal_deficient_na",
          required: true,
          photoRequiredWhenDeficient: true,
          actionRequiredWhenDeficient: true,
          naReasonRequired: true,
          weight: 1,
          useYn: true
        };
        return {
          ...cat,
          questions: [...cat.questions, newQuestion]
        };
      }
      return cat;
    }));
  };
  
  // 카테고리 접힘 상태
  const [collapsedCategories, setCollapsedCategories] = useState<Record<string, boolean>>({});

  useEffect(() => {
    loadTemplates();
  }, []);

  const loadTemplates = async (forceRefresh: boolean = false) => {
    setLoading(true);
    setError(null);
    try {
      const data = await getTemplateList(forceRefresh);
      setTemplates(data);
    } catch (err: any) {
      console.error(err);
      setError("템플릿 목록을 불러오는 동안 오류가 발생했습니다.");
    } finally {
      setLoading(false);
    }
  };

  const handleSelectTemplate = async (template: SelfInspectionTemplate) => {
    setSelectedTemplate(template);
    setViewingVersion(null);
    setVersionLoading(true);
    try {
      const data = await getTemplateVersions(template.id);
      setSelectedVersions(data);
      if (data.length > 0) {
        // 기본적으로 최신 버전을 미리보기로 마운트
        const latest = data.reduce((prev, current) => (prev.version > current.version) ? prev : current);
        setViewingVersion(latest);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setVersionLoading(false);
    }
  };

  const handleOpenDeleteModal = async (temp: SelfInspectionTemplate) => {
    setDeleteTargetTemplate(temp);
    setIsDeleteModalOpen(true);
    setIsCheckingUsage(true);
    setUsageInfo(null);
    setTargetQuestionCount(0);

    try {
      const [usage, versions] = await Promise.all([
        checkTemplateUsage(temp.id),
        getTemplateVersions(temp.id)
      ]);
      setUsageInfo(usage);
      const qCount = versions.reduce((sum, v) => sum + (v.totalQuestionCount || 0), 0);
      setTargetQuestionCount(qCount);
    } catch (err: any) {
      console.error("[handleOpenDeleteModal Error]", err);
      alert("템플릿 사용 현황을 확인하는 중 오류가 발생했습니다: " + (err.message || "알 수 없는 오류"));
      setIsDeleteModalOpen(false);
    } finally {
      setIsCheckingUsage(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTargetTemplate) return;
    setIsDeleting(true);
    try {
      const res = await deleteTemplateMaster(deleteTargetTemplate.id, currentUser);
      
      // 만약 오른쪽 상세 화면에 선택되어 있던 템플릿이라면 초기화
      if (selectedTemplate?.id === deleteTargetTemplate.id) {
        setSelectedTemplate(null);
        setSelectedVersions([]);
        setViewingVersion(null);
      }

      await loadTemplates(true);
      setIsDeleteModalOpen(false);
      setDeleteTargetTemplate(null);
      alert(res.message);
    } catch (err: any) {
      console.error("[handleConfirmDelete Error]", err);
      alert(err.message || "템플릿 삭제 중 오류가 발생했습니다.");
    } finally {
      setIsDeleting(false);
    }
  };

  const handleConfirmArchive = async () => {
    if (!deleteTargetTemplate) return;
    if (!confirm(`[${deleteTargetTemplate.title}] 템플릿을 '사용중지(보관)' 상태로 변경하시겠습니까? 신규 점검 배포에서 제외됩니다.`)) {
      return;
    }

    setIsArchiving(true);
    try {
      const res = await archiveTemplateMaster(deleteTargetTemplate.id, currentUser);
      await loadTemplates(true);
      setIsDeleteModalOpen(false);
      setDeleteTargetTemplate(null);
      alert(res.message);
    } catch (err: any) {
      console.error("[handleConfirmArchive Error]", err);
      alert(err.message || "템플릿 사용중지 처리 중 오류가 발생했습니다.");
    } finally {
      setIsArchiving(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      handleParseFile(e.target.files[0]);
    }
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(true);
  };

  const handleDragLeave = () => {
    setIsDragOver(false);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleParseFile(e.dataTransfer.files[0]);
    }
  };

  const handleParseFile = async (file: File) => {
    setUploadedFile(file);
    setAiParsing(true);
    setParsedCategories([]);
    setCsvSummary(null);
    setError(null);

    // 파일명 기반 점검 양식 제목 자동 보정 (사용자 입력 편의성)
    if (!newTemplateTitle.trim() && file.name) {
      const autoTitle = file.name
        .replace(/\.[^/.]+$/, "")
        .replace(/[-_]/g, " ")
        .trim();
      if (autoTitle) {
        setNewTemplateTitle(autoTitle);
      }
    }

    const isCSV = file.name.toLowerCase().endsWith(".csv") || file.type === "text/csv";

    if (isCSV) {
      try {
        const reader = new FileReader();
        reader.onload = async () => {
          try {
            const csvText = reader.result as string;
            const result = parseSelfInspectionCSV(csvText);
            
            setParsedCategories(result.categories);
            setCsvSummary({
              totalRows: result.totalRows,
              validCount: result.validCount,
              errorCount: result.errorCount,
              categoryCount: result.categoryCount,
              duplicateCount: result.duplicateCount,
              skippedCount: result.skippedCount,
              errors: result.errors
            });

            if (result.validCount === 0) {
              setError("CSV 파일에서 유효한 평가 문항을 찾지 못했습니다. 필수 열('대분류명', '평가문항')이 포함되어 있는지 확인해 주세요.");
            } else if (result.errorCount > 0) {
              setError(`업로드된 CSV 파일에 ${result.errorCount}개의 오류 행이 감지되었습니다. 아래의 오류 요약을 참고하여 편집기에서 수정할 수 있습니다.`);
            }
          } catch (parseErr: any) {
            console.error("[CSV Parse Error]", parseErr);
            setError("CSV 분석 중 심각한 오류가 발생했습니다: " + (parseErr.message || "형식을 확인해 주세요."));
            setUploadedFile(null);
          } finally {
            setAiParsing(false);
          }
        };
        reader.readAsText(file, "UTF-8");
      } catch (err) {
        console.error(err);
        setError("CSV 파일을 읽는 과정에서 시스템 오류가 발생했습니다.");
        setUploadedFile(null);
        setAiParsing(false);
      }
    } else {
      try {
        const reader = new FileReader();
        reader.onload = async () => {
          const base64Data = reader.result as string;
          try {
            // Gemini API 서버 브릿지 호출
            const categories = await parseTemplateFileWithAI(base64Data, file.type, file.name);
            setParsedCategories(categories);
          } catch (apiErr: any) {
            setError(apiErr.message || "AI 분석에 실패했습니다. 올바른 파일 규격인지 확인해주세요.");
            setUploadedFile(null);
          } finally {
            setAiParsing(false);
          }
        };
        reader.readAsDataURL(file);
      } catch (err) {
        console.error(err);
        setError("파일을 읽는 과정에서 오류가 발생했습니다.");
        setAiParsing(false);
      }
    }
  };

  const toggleCategory = (catId: string) => {
    setCollapsedCategories(prev => ({
      ...prev,
      [catId]: !prev[catId]
    }));
  };

  const handleSaveTemplate = async () => {
    const trimmedTitle = newTemplateTitle.trim();
    if (!trimmedTitle) {
      alert("점검 양식 제목을 입력해 주세요.");
      return;
    }
    const totalCount = parsedCategories.reduce((acc, c) => acc + (c.questions?.length || 0), 0);
    if (totalCount === 0) {
      alert("등록할 점검 문항이 없습니다. CSV 또는 점검표 문서를 먼저 업로드해 주세요.");
      return;
    }

    setIsSaving(true);
    try {
      // 중복 템플릿 검사 (동일 제목 템플릿 존재 시 버전 업데이트 관리)
      const existingSameTitle = templates.find(t => t.title.trim().toLowerCase() === trimmedTitle.toLowerCase());
      const templateId = existingSameTitle ? existingSameTitle.id : "template_" + Date.now();
      const currentVersion = existingSameTitle ? (existingSameTitle.currentVersion + 1) : 1;

      const templateData: Omit<SelfInspectionTemplate, "createdAt" | "updatedAt"> = {
        id: templateId,
        title: trimmedTitle,
        description: newTemplateDesc.trim() || `${trimmedTitle} 자체점검표 양식입니다.`,
        sourceType: newTemplateSource,
        sourceOrganization: newTemplateOrg.trim() || "본사 안전보건팀",
        inspectionType: newTemplateInspType,
        currentVersion,
        status: "published",
        allowAdHocInspection: true,
        originalFileName: uploadedFile?.name,
        createdByUid: currentUser.id,
        updatedByUid: currentUser.id
      };

      // 1. Firestore 원자적 Batch 저장 (self_inspection_templates & self_inspection_template_versions)
      const saveResult = await saveNewTemplateAndVersion(templateData, parsedCategories, currentUser);

      // 2. 캐시 무효화 및 최신 목록 강제 재조회 (forceRefresh = true)
      const freshTemplates = await getTemplateList(true);
      setTemplates(freshTemplates);

      // 3. 디버그 콘솔 출력 (개발환경 검증 요건)
      if (process.env.NODE_ENV !== "production") {
        console.table({
          parsedRows: csvSummary?.totalRows || totalCount,
          validRows: csvSummary?.validCount || totalCount,
          templateName: templateData.title,
          itemCount: totalCount,
          firestoreSaved: true,
          documentId: saveResult.templateId,
          cacheInvalidated: true,
          refreshSource: "forceRefresh",
          refreshedTemplateCount: freshTemplates.length
        });
        console.table({
          firestoreTemplateId: saveResult.templateId,
          displayedTemplateId: saveResult.templateId,
          displayedItemCount: totalCount
        });
      }

      // 4. 새로 생성된 템플릿 즉시 선택 및 버전 문항 렌더링
      const targetTemplate = freshTemplates.find(t => t.id === saveResult.templateId) || freshTemplates[0];
      if (targetTemplate) {
        await handleSelectTemplate(targetTemplate);
      }

      // 5. 모달 닫기 및 폼 초기화
      setIsCreateModalOpen(false);
      resetCreateForm();

      // 6. 실제 Firestore 저장 및 목록 갱신 성공 이후에만 최종 알림 표시
      alert(`자체점검 템플릿 '${templateData.title}' (${saveResult.totalQuestionCount}개 문항)이(가) Firestore에 성공적으로 등록되었습니다!\n문서 ID: ${saveResult.templateId}`);
    } catch (err: any) {
      console.error("[handleSaveTemplate Error]", err);
      alert("양식을 저장하는 과정에서 오류가 발생했습니다: " + (err.message || "서버 통신 실패"));
    } finally {
      setIsSaving(false);
    }
  };

  const resetCreateForm = () => {
    setNewTemplateTitle("");
    setNewTemplateDesc("");
    setNewTemplateSource("headOffice");
    setNewTemplateOrg("본사 안전보건팀");
    setNewTemplateInspType("regular");
    setUploadedFile(null);
    setParsedCategories([]);
    setCollapsedCategories({});
    setCsvSummary(null);
    setError(null);
    setIsSaving(false);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 text-left">
      {/* 1. 왼쪽: 템플릿 목록 */}
      <div className="lg:col-span-5 space-y-4">
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-black text-slate-800 flex items-center gap-2">
              <Layers className="w-4 h-4 text-indigo-600" />
              <span>자체점검 템플릿 마스터</span>
            </h3>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => loadTemplates(true)}
                disabled={loading}
                title="템플릿 목록 새로고침"
                className="p-2 border border-slate-200 text-slate-500 hover:text-indigo-600 hover:bg-slate-50 rounded-xl transition cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin text-indigo-600" : ""}`} />
              </button>
              <button
                onClick={() => setIsCreateModalOpen(true)}
                className="bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700 text-white font-black text-xs px-3 py-2 rounded-xl transition flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>AI 문항 가져오기</span>
              </button>
            </div>
          </div>

          {loading ? (
            <div className="py-12 flex flex-col items-center justify-center">
              <Loader2 className="w-8 h-8 text-indigo-500 animate-spin" />
              <p className="text-[11px] text-slate-400 font-bold mt-2">양식을 수집하고 있습니다...</p>
            </div>
          ) : templates.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400 font-bold bg-slate-50 rounded-xl border border-dashed border-slate-200">
              저장된 양식이 없습니다. 우상단 'AI 문항 가져오기'를 통해 등록해 보세요.
            </div>
          ) : (
            <div className="space-y-3.5">
              {templates.map(temp => (
                <div
                  key={temp.id}
                  onClick={() => handleSelectTemplate(temp)}
                  className={`p-4 rounded-xl border transition-all cursor-pointer text-left ${
                    selectedTemplate?.id === temp.id
                      ? "bg-indigo-50/50 border-indigo-200 shadow-xs"
                      : "bg-white border-slate-200 hover:border-slate-300"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <h4 className="text-xs font-black text-slate-800 leading-tight">
                          {temp.title}
                        </h4>
                        {temp.status === "archived" && (
                          <span className="bg-slate-200 text-slate-600 text-[8.5px] font-black px-1.5 py-0.5 rounded-full">
                            보관(사용중지)
                          </span>
                        )}
                      </div>
                      <p className="text-[10px] text-slate-500 font-medium leading-relaxed mt-1 line-clamp-2">
                        {temp.description}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <span className="bg-indigo-100/70 text-indigo-700 text-[9px] font-black px-1.5 py-0.5 rounded-full whitespace-nowrap">
                        v{temp.currentVersion}
                      </span>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenDeleteModal(temp);
                          }}
                          className="p-1 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition cursor-pointer"
                          title="템플릿 삭제"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-1.5 mt-3 pt-3 border-t border-slate-100">
                    <span className="text-[9px] font-bold px-2 py-0.5 rounded-lg bg-slate-100 text-slate-600">
                      {temp.sourceType === "labor" ? "고용노동부" : temp.sourceType === "safety" ? "안전공단" : temp.sourceType === "headOffice" ? "본사 지침" : "사업장"}
                    </span>
                    <span className="text-[9px] font-bold px-2 py-0.5 rounded-lg bg-slate-100 text-slate-600">
                      {temp.inspectionType === "regular" ? "정기점검" : temp.inspectionType === "adHoc" ? "수시점검" : "특별점검"}
                    </span>
                    <span className="text-[9.5px] text-slate-400 font-mono font-medium ml-auto">
                      {temp.createdAt.substring(0, 10)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 2. 오른쪽: 템플릿 상세 및 문항 버전 미리보기 */}
      <div className="lg:col-span-7">
        {selectedTemplate ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-5">
            <div className="border-b border-slate-100 pb-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <span className="bg-slate-100 text-slate-600 text-[9.5px] font-black px-2 py-0.5 rounded-md uppercase tracking-wider">
                    {selectedTemplate.sourceOrganization}
                  </span>
                  <h3 className="text-base font-black text-slate-800 mt-1.5 leading-snug">
                    {selectedTemplate.title}
                  </h3>
                  <p className="text-xs text-slate-500 font-medium mt-1 leading-relaxed">
                    {selectedTemplate.description}
                  </p>
                </div>
              </div>
            </div>

            {/* 문항 버전 및 상세 전개 미리보기 */}
            <div>
              <div className="flex items-center justify-between mb-3">
                <h4 className="text-xs font-black text-slate-800 flex items-center gap-1.5">
                  <Eye className="w-4 h-4 text-indigo-500" />
                  <span>체크리스트 문항 미리보기 (v{viewingVersion?.version || selectedTemplate.currentVersion})</span>
                </h4>
                
                {selectedVersions.length > 1 && (
                  <select
                    value={viewingVersion?.id || ""}
                    onChange={(e) => {
                      const found = selectedVersions.find(v => v.id === e.target.value);
                      if (found) setViewingVersion(found);
                    }}
                    className="border border-slate-200 text-xs px-2 py-1 rounded-lg bg-white font-bold text-slate-600 outline-none"
                  >
                    {selectedVersions.map(v => (
                      <option key={v.id} value={v.id}>버전 {v.version} ({v.createdAt.substring(0,10)})</option>
                    ))}
                  </select>
                )}
              </div>

              {versionLoading ? (
                <div className="py-12 flex items-center justify-center">
                  <Loader2 className="w-6 h-6 text-indigo-500 animate-spin" />
                </div>
              ) : viewingVersion ? (
                <div className="space-y-4 max-h-[500px] overflow-y-auto pr-1">
                  {viewingVersion.categories.map(cat => (
                    <div key={cat.categoryId} className="border border-slate-100 rounded-xl overflow-hidden">
                      <div
                        onClick={() => toggleCategory(cat.categoryId)}
                        className="bg-slate-50/70 p-3 flex items-center justify-between cursor-pointer border-b border-slate-100 hover:bg-slate-50"
                      >
                        <div>
                          <strong className="text-xs font-black text-indigo-950">
                            {cat.categoryName}
                          </strong>
                          {cat.categoryDescription && (
                            <p className="text-[10px] text-slate-400 font-semibold mt-0.5 leading-tight">{cat.categoryDescription}</p>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-slate-200/50 text-slate-600">
                            문항 {cat.questions?.length || 0}개
                          </span>
                          {collapsedCategories[cat.categoryId] ? (
                            <ChevronDown className="w-4 h-4 text-slate-400" />
                          ) : (
                            <ChevronUp className="w-4 h-4 text-slate-400" />
                          )}
                        </div>
                      </div>

                      {!collapsedCategories[cat.categoryId] && (
                        <div className="divide-y divide-slate-100 bg-white">
                          {cat.questions.map((q, idx) => (
                            <div key={q.questionId} className="p-3.5 text-left space-y-1.5">
                              <div className="flex items-start gap-2.5">
                                <span className="text-[11px] font-black text-slate-400 font-mono mt-0.5">
                                  {String(idx + 1).padStart(2, '0')}
                                </span>
                                <p className="text-[11.5px] font-extrabold text-slate-800 leading-relaxed">
                                  {q.questionText}
                                </p>
                                <span className={`text-[8.5px] font-black px-1.5 py-0.5 rounded-md ml-auto shrink-0 uppercase tracking-wider ${
                                  q.riskLevel === "critical"
                                    ? "bg-rose-50 text-rose-600 border border-rose-100"
                                    : q.riskLevel === "high"
                                    ? "bg-amber-50 text-amber-600 border border-amber-100"
                                    : "bg-slate-50 text-slate-500 border border-slate-100"
                                }`}>
                                  {q.riskLevel}
                                </span>
                              </div>
                              {q.guidance && (
                                <div className="ml-6 bg-slate-50 p-2.5 rounded-lg border border-slate-200/40">
                                  <span className="text-[9px] font-black text-indigo-600 block mb-0.5">검토 및 평가 지침:</span>
                                  <p className="text-[10.5px] text-slate-500 font-medium leading-relaxed">
                                    {q.guidance}
                                  </p>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="py-12 text-center text-xs text-slate-400 font-bold bg-slate-50 rounded-xl border border-dashed border-slate-200">
                  버전 문항 데이터가 없습니다.
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="bg-white rounded-2xl border border-slate-200 p-8 shadow-xs flex flex-col items-center justify-center py-24">
            <div className="bg-indigo-50 p-4 rounded-full mb-3 text-indigo-600">
              <Info className="w-8 h-8" />
            </div>
            <h4 className="text-sm font-black text-slate-800">양식 세부문항 확인</h4>
            <p className="text-[11px] text-slate-500 font-bold mt-1 text-center max-w-xs leading-relaxed">
              조회하고자 하는 안전 자체점검표 양식을 왼쪽 리스트에서 선택하시면 세부 평가 문항과 검토 지침 규격을 즉시 확인할 수 있습니다.
            </p>
          </div>
        )}
      </div>

      {/* 3. 새 템플릿 작성 및 AI 파일 분석 모달 */}
      {isCreateModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/65 p-4 overflow-y-auto">
          <div className="bg-white rounded-3xl border border-slate-200 max-w-4xl w-full shadow-2xl flex flex-col my-8 max-h-[90vh] animate-scale-up">
            {/* 헤더 */}
            <div className="px-6 py-5 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-black text-slate-800 flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-indigo-600" />
                <span>AI 안전보건 자체점검표 문항 자동 추출 및 템플릿 생성</span>
              </h3>
              <button
                onClick={() => {
                  setIsCreateModalOpen(false);
                  resetCreateForm();
                }}
                className="p-1 rounded-lg hover:bg-slate-100 transition cursor-pointer"
              >
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>

            {/* 바디 */}
            <div className="p-6 overflow-y-auto grid grid-cols-1 md:grid-cols-12 gap-6 max-h-[calc(90vh-140px)]">
              {/* 바디-왼쪽: 기본 설정 */}
              <div className="md:col-span-5 space-y-4 text-left">
                <div className="space-y-1.5">
                  <label className="text-[11px] font-black text-slate-700 block">점검 양식 제목 <span className="text-rose-500">*</span></label>
                  <input
                    type="text"
                    value={newTemplateTitle}
                    onChange={(e) => setNewTemplateTitle(e.target.value)}
                    placeholder="예: 2026년 화재·폭발 예방 자체점검표"
                    className="w-full border border-slate-200 rounded-xl px-3.5 py-2 text-xs focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 outline-none font-bold"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-[11px] font-black text-slate-700 block">설명 및 지침 목적</label>
                  <textarea
                    value={newTemplateDesc}
                    onChange={(e) => setNewTemplateDesc(e.target.value)}
                    placeholder="해당 자체점검표의 실시 주기나 중점 감사 사항을 명기합니다."
                    rows={3}
                    className="w-full border border-slate-200 rounded-xl px-3.5 py-2 text-xs focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 outline-none font-bold resize-none"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label className="text-[11px] font-black text-slate-700 block">출처 구분</label>
                    <select
                      value={newTemplateSource}
                      onChange={(e: any) => setNewTemplateSource(e.target.value)}
                      className="w-full border border-slate-200 rounded-xl px-3 py-2 text-xs outline-none font-bold text-slate-600 bg-white"
                    >
                      <option value="headOffice">본사 안전지침</option>
                      <option value="labor">고용노동부</option>
                      <option value="safety">안전보건공단</option>
                      <option value="external">외부기관</option>
                      <option value="self">사업장 자체</option>
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[11px] font-black text-slate-700 block">점검 성격</label>
                    <select
                      value={newTemplateInspType}
                      onChange={(e: any) => setNewTemplateInspType(e.target.value)}
                      className="w-full border border-slate-200 rounded-xl px-3 py-2 text-xs outline-none font-bold text-slate-600 bg-white"
                    >
                      <option value="regular">정기 점검</option>
                      <option value="adHoc">수시 점검</option>
                      <option value="special">특별 점검</option>
                      <option value="legal">법정/정부</option>
                      <option value="headOfficeRequest">본사 요청</option>
                    </select>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-[11px] font-black text-slate-700 block">출처/배포처 명칭</label>
                  <input
                    type="text"
                    value={newTemplateOrg}
                    onChange={(e) => setNewTemplateOrg(e.target.value)}
                    placeholder="예: 본사 안전보건팀"
                    className="w-full border border-slate-200 rounded-xl px-3.5 py-2 text-xs focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 outline-none font-bold"
                  />
                </div>

                <div className="pt-3 border-t border-slate-100">
                  <div className="bg-indigo-50/50 rounded-2xl border border-indigo-100 p-4 space-y-2 text-indigo-950">
                    <h5 className="text-[11.5px] font-black flex items-center gap-1.5 text-indigo-900">
                      <Sparkles className="w-4 h-4 text-indigo-600 animate-pulse" />
                      <span>Gemini-2.5-Flash OCR 브릿지</span>
                    </h5>
                    <p className="text-[10px] leading-relaxed text-indigo-800 font-bold">
                      PDF, Excel, CSV 포맷의 점검 문서 원본을 업로드해 보세요. 
                      Gemini 가 고해상 OCR 문맥 인식을 가동해, 대분류 카테고리와 구체적인 안전 수검 문항, 
                      위험 배점 및 수검 기준(Guidance)을 지능적으로 완벽하게 분할 추출합니다.
                    </p>
                  </div>
                </div>
              </div>

              {/* 바디-오른쪽: 드롭존 및 미리보기 */}
              <div className="md:col-span-7 flex flex-col space-y-4 text-left">
                {isAdmin && (
                  <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-2.5">
                    <h5 className="text-[11.5px] font-black text-slate-800 flex items-center gap-1.5">
                      <Download className="w-4 h-4 text-indigo-600" />
                      <span>점검표 표준 업로드 양식 및 작성 예시 다운로드</span>
                    </h5>
                    <p className="text-[10px] text-slate-500 font-bold leading-relaxed">
                      자체점검 가이드를 미리 작성할 때 사용 가능한 표준 CSV 템플릿과 화재·폭발 예방 점검표를 기반으로 작성된 예시 파일을 내려받아 보세요.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={handleDownloadEmptyTemplate}
                        className="bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 font-bold text-[10.5px] px-3.5 py-2 rounded-xl flex items-center gap-1.5 transition cursor-pointer shadow-3xs"
                      >
                        <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-500" />
                        <span>CSV 양식 다운로드</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleDownloadExampleTemplate}
                        className="bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 font-bold text-[10.5px] px-3.5 py-2 rounded-xl flex items-center gap-1.5 transition cursor-pointer shadow-3xs"
                      >
                        <FileText className="w-3.5 h-3.5 text-indigo-500" />
                        <span>작성 예시 다운로드</span>
                      </button>
                    </div>
                  </div>
                )}

                <label className="text-[11px] font-black text-slate-700 block">점검표 문서 분석 업로드 (PDF / EXCEL / CSV) <span className="text-rose-500">*</span></label>
                
                {/* 드롭존 */}
                <div
                  onDragOver={handleDragOver}
                  onDragLeave={handleDragLeave}
                  onDrop={handleDrop}
                  onClick={() => fileInputRef.current?.click()}
                  className={`border-2 border-dashed rounded-3xl p-6 flex flex-col items-center justify-center text-center cursor-pointer transition duration-250 min-h-[130px] ${
                    isDragOver 
                      ? "border-indigo-500 bg-indigo-50/35" 
                      : uploadedFile 
                      ? "border-emerald-400 bg-emerald-50/10" 
                      : "border-slate-300 bg-slate-50/50 hover:bg-slate-50"
                  }`}
                >
                  <input
                    type="file"
                    ref={fileInputRef}
                    onChange={handleFileChange}
                    accept=".pdf,.xlsx,.xls,.csv"
                    className="hidden"
                  />
                  {aiParsing ? (
                    <div className="space-y-2">
                      <Loader2 className="w-8 h-8 text-indigo-500 animate-spin mx-auto" />
                      <h5 className="text-xs font-black text-slate-800">문서를 스마트 인공지능으로 읽는 중...</h5>
                      <p className="text-[10px] text-slate-400 font-bold">약 10초~15초 소요됩니다. 잠시만 기다려주세요.</p>
                    </div>
                  ) : uploadedFile ? (
                    <div className="space-y-1.5 text-center">
                      <div className="bg-emerald-100 text-emerald-700 p-2.5 rounded-full inline-block">
                        <Check className="w-5 h-5" />
                      </div>
                      <h5 className="text-xs font-black text-slate-800">{uploadedFile.name}</h5>
                      <p className="text-[10px] text-emerald-700 font-bold">
                        문서 분석 및 문항 추출 완료: 총 {parsedCategories.reduce((acc, c) => acc + (c.questions?.length || 0), 0)}개 문항
                      </p>
                      <p className="text-[9.5px] text-indigo-700 font-black bg-indigo-50 border border-indigo-150 px-2.5 py-1 rounded-lg inline-block mt-0.5">
                        ※ 아직 서버에 저장되지 않았습니다. 하단 [점검표 Firestore 저장 및 등록] 버튼을 눌러야 영구 등록됩니다.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-1.5 text-slate-400">
                      <Upload className="w-8 h-8 mx-auto text-slate-400" />
                      <h5 className="text-xs font-black text-slate-700">마우스로 체크리스트 원본 파일을 끌어다 놓으세요</h5>
                      <p className="text-[10px] text-slate-400 font-bold">또는 클릭하여 내 PC의 문서(PDF, Excel, CSV)를 탐색합니다.</p>
                    </div>
                  )}
                </div>

                {error && (
                  <div className="bg-rose-50 border border-rose-100 p-3 rounded-xl flex items-start gap-2 text-[10.5px] text-rose-700 font-bold">
                    <X className="w-4 h-4 mt-0.5 shrink-0" />
                    <span>{error}</span>
                  </div>
                )}

                {/* CSV 데이터 정밀 검증 요약 정보 */}
                {csvSummary && (
                  <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3 text-xs">
                    <h5 className="text-[11px] font-black text-slate-800 flex items-center gap-1.5">
                      <Info className="w-4 h-4 text-indigo-500" />
                      <span>CSV 데이터 검증 요약</span>
                    </h5>
                    <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 text-center font-bold">
                      <div className="bg-white p-2.5 rounded-xl border border-slate-200">
                        <span className="text-[9px] text-slate-400 block mb-0.5">전체 행 수</span>
                        <strong className="text-xs text-slate-800 font-mono font-black">{csvSummary.totalRows}</strong>
                      </div>
                      <div className="bg-white p-2.5 rounded-xl border border-slate-200">
                        <span className="text-[9px] text-slate-400 block mb-0.5">정상 문항</span>
                        <strong className="text-xs text-emerald-600 font-mono font-black">{csvSummary.validCount}</strong>
                      </div>
                      <div className="bg-white p-2.5 rounded-xl border border-slate-200">
                        <span className="text-[9px] text-slate-400 block mb-0.5 text-rose-500">오류 행</span>
                        <strong className={`text-xs font-mono font-black ${csvSummary.errorCount > 0 ? "text-rose-600" : "text-slate-500"}`}>
                          {csvSummary.errorCount}
                        </strong>
                      </div>
                      <div className="bg-white p-2.5 rounded-xl border border-slate-200">
                        <span className="text-[9px] text-slate-400 block mb-0.5 font-bold">대분류 수</span>
                        <strong className="text-xs text-indigo-600 font-mono font-black">{csvSummary.categoryCount}</strong>
                      </div>
                      <div className="bg-white p-2.5 rounded-xl border border-slate-200">
                        <span className="text-[9px] text-slate-400 block mb-0.5 text-amber-500">중복 경고</span>
                        <strong className={`text-xs font-mono font-black ${csvSummary.duplicateCount > 0 ? "text-amber-600" : "text-slate-500"}`}>
                          {csvSummary.duplicateCount}
                        </strong>
                      </div>
                      <div className="bg-white p-2.5 rounded-xl border border-slate-200">
                        <span className="text-[9px] text-slate-400 block mb-0.5">빈 행 제외</span>
                        <strong className="text-xs text-slate-500 font-mono font-black">{csvSummary.skippedCount}</strong>
                      </div>
                    </div>

                    {/* 오류/경고 디테일 로그 */}
                    {csvSummary.errors.length > 0 && (
                      <div className="bg-rose-50 border border-rose-100 p-3 rounded-xl space-y-1.5 max-h-[140px] overflow-y-auto">
                        <p className="text-[10px] font-black text-rose-800">⚠️ CSV 구조적 유효성 가이드:</p>
                        {csvSummary.errors.map((err, errIdx) => (
                          <div key={errIdx} className="text-[9.5px] font-semibold leading-relaxed flex items-start gap-1">
                            <span className={`px-1.5 py-0.2 rounded-sm text-[8px] font-black shrink-0 ${err.severity === "error" ? "bg-rose-100 text-rose-700" : "bg-amber-100 text-amber-700"}`}>
                              {err.severity === "error" ? "오류" : "경고"} {err.row}행
                            </span>
                            <span className="text-slate-600 font-bold">{err.error}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* 파싱 미리보기 및 대량 문항 편집기 */}
                {parsedCategories.length > 0 && (
                  <div className="space-y-3 flex-1 flex flex-col">
                    <h4 className="text-[11.5px] font-black text-slate-800 flex items-center justify-between">
                      <span className="flex items-center gap-1.5">
                        <Eye className="w-4 h-4 text-indigo-600" />
                        <span>가져오기 문항 검토 및 실시간 편집기 ({parsedCategories.length}개 분야, {parsedCategories.reduce((acc, c) => acc + c.questions.length, 0)}개 문항)</span>
                      </span>
                    </h4>

                    <div className="space-y-4 max-h-[350px] overflow-y-auto border border-slate-200 rounded-2xl p-4 bg-slate-50/50">
                      {parsedCategories.map((cat, cIdx) => (
                        <div key={cIdx} className="bg-white rounded-xl border border-slate-200 p-4 space-y-3.5 shadow-3xs">
                          {/* 대분류 편집 */}
                          <div className="space-y-2">
                            <div className="flex items-center gap-2">
                              <span className="text-[10px] font-black text-slate-400 shrink-0">대분류명</span>
                              <input
                                type="text"
                                value={cat.categoryName}
                                onChange={(e) => handleCategoryNameChange(cIdx, e.target.value)}
                                className="flex-1 bg-white border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-black text-slate-800 outline-none focus:border-indigo-500"
                              />
                              <button
                                type="button"
                                onClick={() => handleDeleteCategory(cIdx)}
                                className="text-slate-400 hover:text-rose-500 p-1.5 rounded-lg transition"
                                title="대분류 삭제"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="text-[10px] font-black text-slate-400 shrink-0">분류설명</span>
                              <input
                                type="text"
                                value={cat.categoryDescription || ""}
                                onChange={(e) => handleCategoryDescChange(cIdx, e.target.value)}
                                className="flex-1 bg-white border border-slate-200 rounded-xl px-3 py-1 text-[11px] font-bold text-slate-500 outline-none focus:border-indigo-500"
                                placeholder="대분류 상세 설명"
                              />
                            </div>
                          </div>

                          {/* 문항 목록 편집 */}
                          <div className="space-y-3 pt-3.5 border-t border-slate-100 text-left">
                            {cat.questions.map((q, qIdx) => (
                              <div key={q.questionId} className="bg-slate-50/50 rounded-2xl border border-slate-200/80 p-3.5 space-y-2.5 relative">
                                <div className="flex items-start gap-2">
                                  {/* 순서 */}
                                  <input
                                    type="number"
                                    value={q.questionOrder}
                                    onChange={(e) => handleQuestionChange(cIdx, qIdx, "questionOrder", parseInt(e.target.value, 10) || 1)}
                                    className="w-11 bg-white border border-slate-200 rounded-lg px-1 py-1 text-center text-xs font-mono font-black text-slate-800"
                                    title="순서"
                                  />
                                  {/* 평가문항 */}
                                  <textarea
                                    value={q.questionText}
                                    onChange={(e) => handleQuestionChange(cIdx, qIdx, "questionText", e.target.value)}
                                    className="flex-1 bg-white border border-slate-200 rounded-lg p-2 text-xs font-extrabold text-slate-800 leading-relaxed resize-none focus:border-indigo-500 outline-none"
                                    rows={2}
                                    placeholder="평가문항 내용을 기입해 주세요."
                                  />
                                  {/* 문항 삭제 */}
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteQuestion(cIdx, qIdx)}
                                    className="text-slate-400 hover:text-rose-500 p-1 rounded-lg transition"
                                    title="문항 삭제"
                                  >
                                    <X className="w-4 h-4" />
                                  </button>
                                </div>

                                {/* 검토 지침 가이드 및 근거 */}
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[10px]">
                                  <div className="space-y-0.5">
                                    <span className="font-black text-slate-400 block">💡 평가 가이드/수검 지침</span>
                                    <textarea
                                      value={q.guidance || ""}
                                      onChange={(e) => handleQuestionChange(cIdx, qIdx, "guidance", e.target.value)}
                                      className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1 text-[10.5px] font-semibold text-slate-600 resize-none outline-none focus:border-indigo-500"
                                      rows={1}
                                      placeholder="점검 세부 기준"
                                    />
                                  </div>
                                  <div className="space-y-0.5">
                                    <span className="font-black text-slate-400 block">⚖️ 법적 근거</span>
                                    <input
                                      type="text"
                                      value={q.legalBasis || ""}
                                      onChange={(e) => handleQuestionChange(cIdx, qIdx, "legalBasis", e.target.value)}
                                      className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1 text-[10.5px] font-semibold text-slate-600 outline-none focus:border-indigo-500"
                                      placeholder="예: 산업안전보건법 제38조"
                                    />
                                  </div>
                                </div>

                                {/* 추가 세부 설정 */}
                                <div className="flex flex-wrap gap-2.5 items-center text-[10px] bg-white p-2 rounded-xl border border-slate-100 font-bold text-slate-500">
                                  <div className="flex items-center gap-1">
                                    <span>위험도:</span>
                                    <select
                                      value={q.riskLevel}
                                      onChange={(e) => handleQuestionChange(cIdx, qIdx, "riskLevel", e.target.value)}
                                      className="bg-slate-50 border border-slate-200 rounded-md px-1.5 py-0.5 text-[9.5px] font-bold text-slate-700 outline-none"
                                    >
                                      <option value="low">low</option>
                                      <option value="medium">medium</option>
                                      <option value="high">high</option>
                                      <option value="critical">critical</option>
                                    </select>
                                  </div>
                                  <div className="flex items-center gap-1">
                                    <span>가중치:</span>
                                    <input
                                      type="number"
                                      step="0.1"
                                      value={q.weight}
                                      onChange={(e) => handleQuestionChange(cIdx, qIdx, "weight", parseFloat(e.target.value) || 1)}
                                      className="w-10 bg-slate-50 border border-slate-200 rounded-md px-1 py-0.5 text-center text-[9.5px] font-mono font-bold text-slate-700 outline-none"
                                    />
                                  </div>
                                  <label className="flex items-center gap-1 cursor-pointer select-none">
                                    <input
                                      type="checkbox"
                                      checked={q.required}
                                      onChange={(e) => handleQuestionChange(cIdx, qIdx, "required", e.target.checked)}
                                      className="rounded text-indigo-600 focus:ring-indigo-500 w-3 h-3"
                                    />
                                    <span>필수</span>
                                  </label>
                                  <label className="flex items-center gap-1 cursor-pointer select-none">
                                    <input
                                      type="checkbox"
                                      checked={q.photoRequiredWhenDeficient}
                                      onChange={(e) => handleQuestionChange(cIdx, qIdx, "photoRequiredWhenDeficient", e.target.checked)}
                                      className="rounded text-indigo-600 focus:ring-indigo-500 w-3 h-3"
                                    />
                                    <span>미흡 시 사진 필수</span>
                                  </label>
                                  <label className="flex items-center gap-1 cursor-pointer select-none">
                                    <input
                                      type="checkbox"
                                      checked={q.actionRequiredWhenDeficient}
                                      onChange={(e) => handleQuestionChange(cIdx, qIdx, "actionRequiredWhenDeficient", e.target.checked)}
                                      className="rounded text-indigo-600 focus:ring-indigo-500 w-3 h-3"
                                    />
                                    <span>미흡 개선의무</span>
                                  </label>
                                </div>
                              </div>
                            ))}

                            <button
                              type="button"
                              onClick={() => handleAddQuestion(cIdx)}
                              className="w-full border border-dashed border-indigo-200 hover:border-indigo-400 text-indigo-600 hover:text-indigo-700 bg-indigo-50/20 py-2 rounded-xl text-[10.5px] font-black flex items-center justify-center gap-1 transition cursor-pointer"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              <span>문항 추가</span>
                            </button>
                          </div>
                        </div>
                      ))}

                      {/* 대분류 추가 버튼 */}
                      <button
                        type="button"
                        onClick={handleAddCategory}
                        className="w-full border-2 border-dashed border-slate-200 hover:border-slate-300 text-slate-600 hover:text-slate-800 bg-white py-3 rounded-2xl text-xs font-black flex items-center justify-center gap-1.5 transition cursor-pointer shadow-3xs"
                      >
                        <Plus className="w-4 h-4" />
                        <span>새 대분류 추가</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* 푸터 */}
            <div className="px-6 py-4.5 bg-slate-50 border-t border-slate-100 flex justify-between items-center shrink-0">
              <span className="text-[10px] text-slate-400 font-bold uppercase tracking-widest">Safety AI Smart Import Engine</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsCreateModalOpen(false);
                    resetCreateForm();
                  }}
                  className="bg-white border border-slate-200 hover:bg-slate-50 text-slate-600 font-bold text-xs px-4.5 py-2.5 rounded-2xl transition cursor-pointer"
                >
                  취소
                </button>
                <button
                  type="button"
                  onClick={handleSaveTemplate}
                  disabled={parsedCategories.length === 0 || isSaving}
                  className="bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700 disabled:bg-slate-300 text-white font-black text-xs px-6 py-2.5 rounded-2xl transition shadow-sm cursor-pointer flex items-center gap-1.5"
                >
                  {isSaving ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Firestore 저장 중...</span>
                    </>
                  ) : (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>점검표 Firestore 저장 및 등록 ({parsedCategories.reduce((acc, c) => acc + (c.questions?.length || 0), 0)}개 문항)</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 3. 템플릿 삭제 및 사용중지 확인 모달 */}
      {isDeleteModalOpen && deleteTargetTemplate && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-3xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden text-left animate-in fade-in zoom-in-95 duration-150">
            {/* 상단 헤더 */}
            <div className={`p-6 border-b ${usageInfo?.isUsed ? "bg-amber-50/60 border-amber-100" : "bg-rose-50/50 border-rose-100"}`}>
              <div className="flex items-start gap-3.5">
                <div className={`p-3 rounded-2xl shrink-0 ${usageInfo?.isUsed ? "bg-amber-100 text-amber-700" : "bg-rose-100 text-rose-700"}`}>
                  {isCheckingUsage ? (
                    <Loader2 className="w-6 h-6 animate-spin text-indigo-600" />
                  ) : usageInfo?.isUsed ? (
                    <ShieldAlert className="w-6 h-6" />
                  ) : (
                    <AlertTriangle className="w-6 h-6" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <span className="text-[10px] font-black tracking-wider uppercase text-slate-400">
                    {usageInfo?.isUsed ? "Deletion Blocked / Protection" : "Template Deletion Warning"}
                  </span>
                  <h3 className="text-base font-black text-slate-900 mt-0.5 leading-snug">
                    {isCheckingUsage
                      ? "사용 이력 검사 중..."
                      : usageInfo?.isUsed
                        ? "템플릿 삭제 불가 (사용 중)"
                        : "템플릿을 영구 삭제하시겠습니까?"}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (!isDeleting && !isArchiving) {
                      setIsDeleteModalOpen(false);
                      setDeleteTargetTemplate(null);
                    }
                  }}
                  className="p-1.5 text-slate-400 hover:text-slate-600 rounded-xl hover:bg-white/80 transition cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* 본문 */}
            <div className="p-6 space-y-4 text-xs">
              {isCheckingUsage ? (
                <div className="py-8 flex flex-col items-center justify-center text-center space-y-3">
                  <Loader2 className="w-8 h-8 text-indigo-600 animate-spin" />
                  <p className="text-xs text-slate-600 font-bold">
                    배포 계획, 사업장 점검기록, 시정조치 연결 이력을 확인하고 있습니다...
                  </p>
                  <p className="text-[11px] text-slate-400">전체 스캔 없는 최적화 인덱스 쿼리를 수행 중입니다.</p>
                </div>
              ) : usageInfo?.isUsed ? (
                <div className="space-y-4">
                  <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200/80 text-amber-900 space-y-2">
                    <p className="font-bold text-xs leading-relaxed">
                      이 템플릿은 이미 점검 배포 또는 점검 기록에 연결되어 있어 <span className="underline decoration-amber-500 font-black">과거 점검 기록 및 법적 보존 데이터를 위해 삭제할 수 없습니다.</span>
                    </p>
                    <div className="grid grid-cols-3 gap-2 pt-2 border-t border-amber-200/60 text-center">
                      <div className="bg-white/80 p-2 rounded-xl">
                        <span className="text-[10px] text-slate-500 font-medium block">배포 이력</span>
                        <span className="text-sm font-black text-slate-800">{usageInfo.assignmentCount}건</span>
                      </div>
                      <div className="bg-white/80 p-2 rounded-xl">
                        <span className="text-[10px] text-slate-500 font-medium block">점검 기록</span>
                        <span className="text-sm font-black text-slate-800">{usageInfo.recordCount}건</span>
                      </div>
                      <div className="bg-white/80 p-2 rounded-xl">
                        <span className="text-[10px] text-slate-500 font-medium block">개선조치</span>
                        <span className="text-sm font-black text-slate-800">{usageInfo.actionCount}건</span>
                      </div>
                    </div>
                  </div>

                  {/* 템플릿 정보 카드 */}
                  <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200 space-y-2">
                    <div className="flex justify-between items-center text-slate-500">
                      <span className="font-medium">대상 템플릿</span>
                      <span className="font-mono text-[10px] text-slate-400">{deleteTargetTemplate.id}</span>
                    </div>
                    <div className="font-black text-sm text-slate-800">
                      {deleteTargetTemplate.title}
                    </div>
                    <div className="flex gap-2 text-[10px] text-slate-500 pt-1">
                      <span>버전: v{deleteTargetTemplate.currentVersion}</span>
                      <span>•</span>
                      <span>등록일: {deleteTargetTemplate.createdAt.substring(0, 10)}</span>
                    </div>
                  </div>

                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    더 이상 신규 점검에 사용하지 않으려면 <strong>'사용중지(보관)'</strong> 처리를 진행하세요. 기존 완료 점검과 대장 기록은 온전히 보존되며, 신규 배포 대상에서만 제외됩니다.
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* 미사용 템플릿 삭제 확인 카드 */}
                  <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800">
                        미사용 상태 확인 완료
                      </span>
                      <span className="text-[10px] font-mono text-slate-400">v{deleteTargetTemplate.currentVersion}</span>
                    </div>
                    <div>
                      <h4 className="font-black text-sm text-slate-800 leading-snug">
                        {deleteTargetTemplate.title}
                      </h4>
                      <p className="text-[11px] text-slate-500 mt-1 line-clamp-2">
                        {deleteTargetTemplate.description}
                      </p>
                    </div>

                    <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-200/80 text-[11px]">
                      <div>
                        <span className="text-slate-400 block text-[10px]">포함 문항 수</span>
                        <span className="font-bold text-slate-700">{targetQuestionCount > 0 ? `${targetQuestionCount}개 문항` : "문항 확인 완료"}</span>
                      </div>
                      <div>
                        <span className="text-slate-400 block text-[10px]">등록 일시</span>
                        <span className="font-bold text-slate-700">{deleteTargetTemplate.createdAt.substring(0, 10)}</span>
                      </div>
                    </div>
                  </div>

                  <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-900 text-xs space-y-1.5">
                    <p className="font-black flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
                      <span>주의: 이 작업은 되돌릴 수 없습니다.</span>
                    </p>
                    <p className="text-[11px] text-rose-700 leading-relaxed">
                      배포, 점검기록, 개선조치가 전혀 없는 미사용 템플릿입니다. 삭제 시 Firestore 데이터베이스에서 영구 삭제됩니다.
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* 푸터 버튼 */}
            <div className="px-6 py-4 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setIsDeleteModalOpen(false);
                  setDeleteTargetTemplate(null);
                }}
                disabled={isDeleting || isArchiving}
                className="bg-white border border-slate-200 hover:bg-slate-100 text-slate-600 font-bold text-xs px-4 py-2.5 rounded-xl transition cursor-pointer disabled:opacity-50"
              >
                {usageInfo?.isUsed ? "닫기" : "취소"}
              </button>

              {usageInfo?.isUsed ? (
                deleteTargetTemplate.status !== "archived" && (
                  <button
                    type="button"
                    onClick={handleConfirmArchive}
                    disabled={isArchiving}
                    className="bg-amber-600 hover:bg-amber-500 active:bg-amber-700 text-white font-black text-xs px-4 py-2.5 rounded-xl transition cursor-pointer flex items-center gap-1.5 disabled:opacity-50 shadow-xs"
                  >
                    {isArchiving ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>처리 중...</span>
                      </>
                    ) : (
                      <span>사용중지(보관) 처리</span>
                    )}
                  </button>
                )
              ) : (
                <button
                  type="button"
                  onClick={handleConfirmDelete}
                  disabled={isCheckingUsage || isDeleting}
                  className="bg-rose-600 hover:bg-rose-500 active:bg-rose-700 text-white font-black text-xs px-4.5 py-2.5 rounded-xl transition cursor-pointer flex items-center gap-1.5 disabled:opacity-50 shadow-xs"
                >
                  {isDeleting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>영구 삭제 중...</span>
                    </>
                  ) : (
                    <>
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>영구 삭제</span>
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
