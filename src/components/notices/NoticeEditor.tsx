/**
 * @file NoticeEditor.tsx
 * @description 안전보건 공지사항 및 업무요청의 작성, 수정, 예약게시, 앱 내부 알림 설정 및 자체점검 연계 설정 모달 폼 컴포넌트입니다.
 */

import React, { useState, useEffect } from 'react';
import {
  Notice,
  NoticeCategory,
  NoticePriority,
  NoticeStatus,
  NoticeType,
  NOTICE_CATEGORY_MAP,
  NOTICE_PRIORITY_MAP
} from '../../types/notice';
import NoticeTargetSelector from './NoticeTargetSelector';
import NoticeInspectionSelector, { LinkedInspectionConfigState } from './NoticeInspectionSelector';
import { fetchAvailableInspectionTemplates, resolveLinkedTemplateForNotice } from '../../utils/noticeLinkedInspectionService';
import { validateNoticeForm } from '../../utils/noticeValidation';
import { collection, getDocs } from 'firebase/firestore';
import { db } from '../../utils/firebase';
import {
  X,
  Plus,
  Trash2,
  AlertTriangle,
  FileText,
  Calendar,
  Link as LinkIcon,
  CheckCircle,
  HelpCircle,
  Megaphone,
  ClipboardCheck,
  Send,
  Bell,
  CheckCircle2
} from 'lucide-react';
import { logFunctionCall, logEvent } from '../../utils/logger';
import { CurrentUser } from '../../types';
import { NOTICE_DEFAULTS, normalizeDepartmentName } from '../../config/organizationConfig';

interface NoticeEditorProps {
  initialNotice?: Notice | null;
  allSites: Array<{ id: string; name: string; region?: string }>;
  currentUser: CurrentUser;
  onSave: (noticeData: Partial<Notice>, isCoreContentChanged: boolean) => Promise<Notice>;
  onClose: () => void;
  showToast: (msg: string, type: 'success' | 'error' | 'info') => void;
}

export default function NoticeEditor({
  initialNotice,
  allSites,
  currentUser,
  onSave,
  onClose,
  showToast
}: NoticeEditorProps): React.JSX.Element {
  logFunctionCall('NoticeEditor.Render', { isEdit: !!initialNotice?.id });

  const isEdit = !!initialNotice?.id;
  const editingNoticeId = initialNotice?.id || null;
  const isSubmittingRef = React.useRef(false);

  const [noticeType, setNoticeType] = useState<NoticeType>(initialNotice?.noticeType || 'general');
  const [category, setCategory] = useState<NoticeCategory>(initialNotice?.category || 'safetyPolicy');
  const [priority, setPriority] = useState<NoticePriority>(initialNotice?.priority || 'normal');
  const [status, setStatus] = useState<NoticeStatus>(initialNotice?.status || 'published');

  const [title, setTitle] = useState(initialNotice?.title || '');
  const [subtitle, setSubtitle] = useState(initialNotice?.subtitle || '');
  const [content, setContent] = useState(initialNotice?.content || '');

  const [department, setDepartment] = useState(() => {
    if (isEdit && initialNotice?.department) {
      return normalizeDepartmentName(initialNotice.department) || NOTICE_DEFAULTS.department;
    }
    return NOTICE_DEFAULTS.department;
  });
  const [authorName, setAuthorName] = useState(initialNotice?.authorName || currentUser.name || '관리자');
  const [contactInfo, setContactInfo] = useState(() => {
    if (isEdit) {
      const savedContact = initialNotice?.contactInfo?.trim();
      const isDummy = savedContact === '내선 1234 / 02-123-4567' || savedContact === '02-123-4567' || savedContact === '내선 1234';
      if (savedContact && !isDummy) {
        return savedContact;
      }
    }
    return NOTICE_DEFAULTS.contactInfo;
  });

  const [targetType, setTargetType] = useState(initialNotice?.targetType || 'all');
  const [targetRegionIds, setTargetRegionIds] = useState<string[]>(initialNotice?.targetRegionIds || []);
  const [targetSiteIds, setTargetSiteIds] = useState<string[]>(initialNotice?.targetSiteIds || []);
  const [targetRoleIds, setTargetRoleIds] = useState<string[]>(initialNotice?.targetRoleIds || []);
  const [includeFutureSites, setIncludeFutureSites] = useState<boolean>(initialNotice?.includeFutureSites || false);

  const [publishAt, setPublishAt] = useState<string>(
    initialNotice?.publishAt ? new Date(initialNotice.publishAt).toISOString().slice(0, 16) : new Date().toISOString().slice(0, 16)
  );
  const [expireAt, setExpireAt] = useState<string>(
    initialNotice?.expireAt ? new Date(initialNotice.expireAt).toISOString().slice(0, 16) : ''
  );

  const [isPinned, setIsPinned] = useState<boolean>(initialNotice?.isPinned || false);
  const [confirmationRequired, setConfirmationRequired] = useState<boolean>(
    initialNotice?.confirmationRequired ?? (initialNotice?.noticeType === 'important' || initialNotice?.noticeType === 'task')
  );
  const [confirmationDueAt, setConfirmationDueAt] = useState<string>(
    initialNotice?.confirmationDueAt ? new Date(initialNotice.confirmationDueAt).toISOString().slice(0, 16) : ''
  );

  const [taskDueAt, setTaskDueAt] = useState<string>(
    initialNotice?.taskDueAt ? new Date(initialNotice.taskDueAt).toISOString().slice(0, 16) : ''
  );

  const [links, setLinks] = useState<Array<{ id: string; title: string; url: string; remark: string }>>(
    initialNotice?.links || []
  );

  const [linkedSelfInspectionEnabled, setLinkedSelfInspectionEnabled] = useState<boolean>(
    !!initialNotice?.linkedSelfInspection?.enabled
  );
  const [linkedInspectionConfig, setLinkedInspectionConfig] = useState<LinkedInspectionConfigState>({
    enabled: !!initialNotice?.linkedSelfInspection?.enabled,
    templateId: initialNotice?.linkedSelfInspection?.templateId || '',
    templateCode: initialNotice?.linkedSelfInspection?.templateCode || initialNotice?.linkedSelfInspection?.templateId || '',
    templateVersionId: initialNotice?.linkedSelfInspection?.templateVersionId || '',
    templateVersion: initialNotice?.linkedSelfInspection?.templateVersion || 'v1',
    templateTitle: initialNotice?.linkedSelfInspection?.templateTitle || '',
    category: initialNotice?.linkedSelfInspection?.category || '',
    questionCount: initialNotice?.linkedSelfInspection?.questionCount || 0,
    instructionText: initialNotice?.linkedSelfInspection?.instructionText || ''
  });

  // 공지 유형 변경 시 권장 기본값 자동 설정
  const handleNoticeTypeChange = (type: NoticeType) => {
    setNoticeType(type);
    if (type === 'important') {
      setPriority('high');
      setConfirmationRequired(true);
    } else if (type === 'task') {
      setPriority('high');
      setConfirmationRequired(true);
    } else {
      setPriority('normal');
      setConfirmationRequired(false);
    }
  };

  useEffect(() => {
    if (initialNotice?.linkedSelfInspection?.enabled) {
      fetchAvailableInspectionTemplates().then(templates => {
        const resolved = resolveLinkedTemplateForNotice(initialNotice.linkedSelfInspection, templates);
        if (resolved) {
          setLinkedInspectionConfig({
            enabled: true,
            templateId: resolved.id,
            templateCode: resolved.templateCode,
            templateVersionId: resolved.versionId,
            templateVersion: resolved.versionString,
            templateTitle: resolved.title,
            category: resolved.hazardCategoryName,
            questionCount: resolved.questionCount,
            instructionText: initialNotice.linkedSelfInspection?.instructionText || `${resolved.title}에 따라 정기/수시 자체점검을 수행하여 주시기 바랍니다.`
          });
        }
      });
    }
  }, [initialNotice]);

  const [showVersionPrompt, setShowVersionPrompt] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleAddLink = () => {
    setLinks(prev => [
      ...prev,
      { id: Date.now().toString(), title: '', url: '', remark: '' }
    ]);
  };

  const handleRemoveLink = (idx: number) => {
    setLinks(prev => prev.filter((_, i) => i !== idx));
  };

  const handleLinkChange = (idx: number, field: 'title' | 'url' | 'remark', value: string) => {
    setLinks(prev => {
      const copy = [...prev];
      copy[idx] = { ...copy[idx], [field]: value };
      return copy;
    });
  };

  const handleSubmitAttempt = () => {
    if (isSubmitting || isSubmittingRef.current) return;

    if (isEdit && !editingNoticeId) {
      showToast('수정할 공지사항 ID를 찾지 못했습니다. 공지목록으로 돌아간 뒤 다시 수정해 주세요.', 'error');
      return;
    }

    const validLinks = links.filter(l => l.url.trim().length > 0);
    const noticeData: Partial<Notice> = {
      ...(editingNoticeId ? { id: editingNoticeId } : {}),
      noticeType,
      category,
      priority,
      status,
      title,
      subtitle,
      content,
      department,
      authorName,
      authorUid: currentUser.id,
      contactInfo,
      targetType,
      targetRegionIds,
      targetSiteIds,
      targetRoleIds,
      includeFutureSites,
      publishAt: new Date(publishAt).toISOString(),
      expireAt: expireAt ? new Date(expireAt).toISOString() : null,
      isPinned,
      confirmationRequired: noticeType === 'important' || noticeType === 'task' || confirmationRequired,
      confirmationDueAt: confirmationDueAt ? new Date(confirmationDueAt).toISOString() : null,
      taskDueAt: taskDueAt ? new Date(taskDueAt).toISOString() : null,
      links: validLinks,
      linkedSelfInspection: linkedSelfInspectionEnabled
        ? {
            enabled: true,
            templateId: linkedInspectionConfig.templateId,
            templateCode: linkedInspectionConfig.templateCode,
            templateVersionId: linkedInspectionConfig.templateVersionId,
            templateVersion: linkedInspectionConfig.templateVersion,
            templateTitle: linkedInspectionConfig.templateTitle,
            category: linkedInspectionConfig.category,
            questionCount: linkedInspectionConfig.questionCount,
            instructionText: linkedInspectionConfig.instructionText,
            requiredForCompletion: true
          }
        : { enabled: false, templateId: '', requiredForCompletion: false }
    };

    const validation = validateNoticeForm(noticeData);
    if (!validation.isValid) {
      showToast(validation.errors?.[0] || '입력 데이터를 확인해 주세요.', 'error');
      return;
    }

    if (isEdit && initialNotice) {
      const isTitleChanged = initialNotice.title !== title;
      const isContentChanged = initialNotice.content !== content;
      const isDueChanged =
        (initialNotice.confirmationDueAt || '') !== (confirmationDueAt ? new Date(confirmationDueAt).toISOString() : '') ||
        (initialNotice.taskDueAt || '') !== (taskDueAt ? new Date(taskDueAt).toISOString() : '');
      const isLinksChanged = JSON.stringify(initialNotice.links || []) !== JSON.stringify(validLinks);

      if (isTitleChanged || isContentChanged || isDueChanged || isLinksChanged) {
        setShowVersionPrompt(true);
        return;
      }
    }

    executeSave(false);
  };

  const executeSave = async (isCoreContentChanged: boolean) => {
    if (isSubmitting || isSubmittingRef.current) return;
    if (isEdit && !editingNoticeId) {
      showToast('수정할 공지사항 ID를 찾지 못했습니다. 공지목록으로 돌아간 뒤 다시 수정해 주세요.', 'error');
      return;
    }

    setIsSubmitting(true);
    isSubmittingRef.current = true;
    const validLinks = links.filter(l => l.url.trim().length > 0);

    const noticeData: Partial<Notice> = {
      ...(editingNoticeId ? {
        id: editingNoticeId,
        createdAt: initialNotice?.createdAt,
        createdByUid: initialNotice?.createdByUid,
        publishedAt: initialNotice?.publishedAt || initialNotice?.publishAt,
        version: initialNotice?.version
      } : {}),
      noticeType,
      category,
      priority,
      status,
      title,
      subtitle,
      content,
      department,
      authorName,
      authorUid: currentUser.id,
      contactInfo,
      targetType,
      targetRegionIds,
      targetSiteIds,
      targetRoleIds,
      includeFutureSites,
      publishAt: new Date(publishAt).toISOString(),
      expireAt: expireAt ? new Date(expireAt).toISOString() : null,
      isPinned,
      confirmationRequired: noticeType === 'important' || noticeType === 'task' || confirmationRequired,
      confirmationDueAt: confirmationDueAt ? new Date(confirmationDueAt).toISOString() : null,
      taskDueAt: taskDueAt ? new Date(taskDueAt).toISOString() : null,
      links: validLinks,
      linkedSelfInspection: linkedSelfInspectionEnabled
        ? {
            enabled: true,
            templateId: linkedInspectionConfig.templateId,
            templateCode: linkedInspectionConfig.templateCode,
            templateVersionId: linkedInspectionConfig.templateVersionId,
            templateVersion: linkedInspectionConfig.templateVersion,
            templateTitle: linkedInspectionConfig.templateTitle,
            category: linkedInspectionConfig.category,
            questionCount: linkedInspectionConfig.questionCount,
            instructionText: linkedInspectionConfig.instructionText,
            requiredForCompletion: true
          }
        : { enabled: false, templateId: '', requiredForCompletion: false }
    };

    try {
      await onSave(noticeData, isCoreContentChanged);
      showToast(isEdit ? '공지사항이 수정되었습니다.' : '신규 공지사항이 등록되었습니다.', 'success');
      onClose();
    } catch (err: any) {
      showToast('공지사항 저장 실패: ' + (err.message || err), 'error');
    } finally {
      setIsSubmitting(false);
      isSubmittingRef.current = false;
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 overflow-hidden">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden animate-fade-in">
        {/* 헤더 */}
        <div className="p-4 sm:p-5 bg-gradient-to-r from-slate-900 via-slate-800 to-indigo-950 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-indigo-500/20 rounded-xl border border-indigo-400/30">
              <Megaphone className="w-5 h-5 text-indigo-300" />
            </div>
            <div>
              <h3 className="text-base font-black tracking-tight">
                {isEdit ? `공지사항 수정 (v${initialNotice?.version || 1})` : '신규 공지사항 및 업무요청 등록'}
              </h3>
              <p className="text-[11px] text-slate-300 font-medium">
                안전보건 방침, 중요 지침 및 현장 업무요청을 게시하고 앱 내부 알림으로 전달합니다.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-300 hover:text-white hover:bg-white/10 rounded-xl transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 폼 본문 */}
        <form className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">
          {/* 1. 공지 기본 분류 */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="text-xs font-black text-slate-800 block mb-1">공지 구분</label>
              <select
                value={noticeType}
                onChange={e => handleNoticeTypeChange(e.target.value as NoticeType)}
                className="w-full p-2.5 text-xs font-bold bg-slate-50 border border-slate-300 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500"
              >
                <option value="general">일반공지 (General Notice)</option>
                <option value="important">중요공지 (Important Notice - 강제확인)</option>
                <option value="task">업무요청 (Task Request - 이행확인)</option>
              </select>
            </div>

            <div>
              <label className="text-xs font-black text-slate-800 block mb-1">카테고리</label>
              <select
                value={category}
                onChange={e => setCategory(e.target.value as NoticeCategory)}
                className="w-full p-2.5 text-xs font-bold bg-slate-50 border border-slate-300 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500"
              >
                {Object.entries(NOTICE_CATEGORY_MAP).map(([key, val]) => (
                  <option key={key} value={key}>{val}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-xs font-black text-slate-800 block mb-1">우선순위</label>
              <select
                value={priority}
                onChange={e => setPriority(e.target.value as NoticePriority)}
                className="w-full p-2.5 text-xs font-bold bg-slate-50 border border-slate-300 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500"
              >
                {Object.entries(NOTICE_PRIORITY_MAP).map(([key, val]) => (
                  <option key={key} value={key}>{val.label}</option>
                ))}
              </select>
            </div>
          </div>

          {/* 2. 제목 및 본문 */}
          <div className="space-y-3">
            <div>
              <label className="text-xs font-black text-slate-800 block mb-1">
                공지사항 제목 <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                value={title}
                onChange={e => setTitle(e.target.value)}
                placeholder="공지사항 제목을 명확하게 입력하세요 (예: 2026년 하반기 근로자 정기안전보건교육 이수 지침)"
                className="w-full p-2.5 text-xs font-bold bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:border-indigo-500"
              />
            </div>

            <div>
              <label className="text-xs font-black text-slate-800 block mb-1">부제목 / 소제목 (선택)</label>
              <input
                type="text"
                value={subtitle}
                onChange={e => setSubtitle(e.target.value)}
                placeholder="핵심 요약 문구를 입력하세요."
                className="w-full p-2.5 text-xs bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:border-indigo-500"
              />
            </div>

            <div>
              <label className="text-xs font-black text-slate-800 block mb-1">
                공지 상세 내용 <span className="text-rose-500">*</span>
              </label>
              <textarea
                value={content}
                onChange={e => setContent(e.target.value)}
                rows={8}
                placeholder="안전보건 지침, 조치사항, 전달내용을 구체적으로 작성하세요."
                className="w-full p-3 text-xs bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:border-indigo-500 font-sans leading-relaxed"
              />
            </div>
          </div>

          {/* 3. 게시 대상 선택 */}
          <NoticeTargetSelector
            targetType={targetType}
            onChangeTargetType={setTargetType}
            targetRegionIds={targetRegionIds}
            onChangeTargetRegionIds={setTargetRegionIds}
            targetSiteIds={targetSiteIds}
            onChangeTargetSiteIds={setTargetSiteIds}
            targetRoleIds={targetRoleIds}
            onChangeTargetRoleIds={setTargetRoleIds}
            includeFutureSites={includeFutureSites}
            onChangeIncludeFutureSites={setIncludeFutureSites}
            allSites={allSites}
          />

          {/* 4. 앱 내부 알림 및 확인 설정 */}
          <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-3">
            <div className="flex items-center gap-2 text-indigo-950 font-black text-xs">
              <Bell className="w-4 h-4 text-indigo-600" />
              <span>앱 내부 알림 및 확인 방식 설정</span>
            </div>

            <div className="bg-white p-3.5 rounded-xl border border-slate-200 space-y-3">
              <label className="flex items-center gap-2.5 cursor-pointer text-xs font-bold text-slate-800">
                <input
                  type="checkbox"
                  checked={true}
                  readOnly
                  className="w-4 h-4 text-indigo-600 rounded border-slate-300 focus:ring-indigo-500"
                />
                <span>대상 사용자의 앱 내부 알림센터에 수신 항목 표시 (기본 필수)</span>
              </label>

              <div className="pt-2 border-t border-slate-100 space-y-2 text-xs">
                {noticeType === 'general' && (
                  <label className="flex items-center gap-2.5 cursor-pointer text-slate-700">
                    <input
                      type="checkbox"
                      checked={confirmationRequired}
                      onChange={e => setConfirmationRequired(e.target.checked)}
                      className="w-4 h-4 text-indigo-600 rounded border-slate-300 focus:ring-indigo-500"
                    />
                    <span className="font-medium">로그인 시 중요 확인 팝업 표시 및 수신확인 필요</span>
                  </label>
                )}

                {noticeType === 'important' && (
                  <div className="p-2.5 bg-amber-50/80 border border-amber-200 rounded-lg text-amber-900 text-xs font-medium space-y-1">
                    <p className="font-bold flex items-center gap-1">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                      <span>중요공지 필수 설정 적용됨</span>
                    </p>
                    <p className="text-[11px] text-amber-800">
                      • 로그인 시 사용자 화면에 강제 확인 팝업 자동 표시<br />
                      • 전자 서명 및 승인 확인 등록 후 메인 화면 진입 가능
                    </p>
                  </div>
                )}

                {noticeType === 'task' && (
                  <div className="p-2.5 bg-indigo-50/80 border border-indigo-200 rounded-lg text-indigo-900 text-xs font-medium space-y-1">
                    <p className="font-bold flex items-center gap-1">
                      <ClipboardCheck className="w-3.5 h-3.5 text-indigo-600" />
                      <span>안전보건 업무요청 필수 설정 적용됨</span>
                    </p>
                    <p className="text-[11px] text-indigo-800">
                      • 로그인 시 담당 사용자 수신확인 팝업 자동 표시<br />
                      • 마감기한 임박 시 알림센터 우선순위 상승 및 기한 초과 자동 추적
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* 5. 마감일 및 확인/업무 설정 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-slate-50 p-4 rounded-2xl border border-slate-200">
            {(noticeType === 'important' || confirmationRequired) && (
              <div className="bg-white p-3.5 rounded-xl border border-amber-200 space-y-2">
                <div className="flex items-center gap-1.5 text-amber-900 font-black text-xs">
                  <CheckCircle className="w-4 h-4 text-amber-600" />
                  <span>중요공지 사업장/사용자 확인 기한</span>
                </div>
                <div>
                  <label className="text-[11px] font-bold text-slate-600 block mb-1">확인 마감 일시</label>
                  <input
                    type="datetime-local"
                    value={confirmationDueAt}
                    onChange={e => setConfirmationDueAt(e.target.value)}
                    className="w-full p-2 text-xs border border-slate-300 rounded-lg focus:ring-2 focus:ring-amber-500"
                  />
                </div>
              </div>
            )}

            {noticeType === 'task' && (
              <div className="bg-white p-3.5 rounded-xl border border-indigo-200 space-y-2">
                <div className="flex items-center gap-1.5 text-indigo-900 font-black text-xs">
                  <ClipboardCheck className="w-4 h-4 text-indigo-600" />
                  <span>업무요청 수행 제출 마감 기한</span>
                </div>
                <div>
                  <label className="text-[11px] font-bold text-slate-600 block mb-1">업무요청 마감일시</label>
                  <input
                    type="datetime-local"
                    value={taskDueAt}
                    onChange={e => setTaskDueAt(e.target.value)}
                    className="w-full p-2 text-xs border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>
            )}

            <div className="sm:col-span-2">
              <NoticeInspectionSelector
                enabled={linkedSelfInspectionEnabled}
                onToggleEnabled={setLinkedSelfInspectionEnabled}
                config={linkedInspectionConfig}
                onChangeConfig={setLinkedInspectionConfig}
                showToast={showToast}
              />
            </div>
          </div>

          {/* 6. 외부 링크 관리 */}
          <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-3">
            <div className="flex items-center justify-between">
              <label className="text-xs font-black text-slate-800 flex items-center gap-1.5">
                <LinkIcon className="w-4 h-4 text-indigo-600" />
                <span>외부 자료 링크</span>
              </label>
              <button
                type="button"
                onClick={handleAddLink}
                className="flex items-center gap-1 text-[11px] font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 px-2.5 py-1 rounded-lg transition cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>링크 추가</span>
              </button>
            </div>

            {links.length === 0 ? (
              <p className="text-[11px] text-slate-400 font-medium py-1">
                등록된 링크가 없습니다. 필요 시 구글 드라이브, HWP, PDF 등의 외부 공유 URL을 등록해 주세요.
              </p>
            ) : (
              <div className="space-y-2">
                {links.map((link, idx) => (
                  <div key={link.id || idx} className="flex items-center gap-2 bg-white p-2 rounded-xl border border-slate-200">
                    <input
                      type="text"
                      value={link.title}
                      onChange={e => handleLinkChange(idx, 'title', e.target.value)}
                      placeholder="링크 명칭 (예: [PDF] 안전 수칙 가이드)"
                      className="w-1/3 p-1.5 text-xs border border-slate-200 rounded-lg"
                    />
                    <input
                      type="url"
                      value={link.url}
                      onChange={e => handleLinkChange(idx, 'url', e.target.value)}
                      placeholder="https://drive.google.com/..."
                      className="flex-1 p-1.5 text-xs border border-slate-200 rounded-lg font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => handleRemoveLink(idx)}
                      className="p-1.5 text-rose-500 hover:bg-rose-50 rounded-lg transition cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 7. 공지 상태 및 담당 정보 */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-slate-50 p-4 rounded-2xl border border-slate-200">
            <div>
              <label className="text-xs font-black text-slate-700 block mb-1">게시 상태</label>
              <select
                value={status}
                onChange={e => setStatus(e.target.value as NoticeStatus)}
                className="w-full p-2 text-xs font-bold bg-white border border-slate-300 rounded-xl"
              >
                <option value="published">즉시 게시 (Published)</option>
                <option value="draft">임시 저장 (Draft)</option>
                <option value="scheduled">예약 게시 (Scheduled)</option>
                <option value="archived">보관 (Archived)</option>
              </select>
            </div>

            <div>
              <label className="text-xs font-black text-slate-700 block mb-1">작성 부서</label>
              <input
                type="text"
                value={department}
                onChange={e => setDepartment(e.target.value)}
                className="w-full p-2 text-xs bg-white border border-slate-300 rounded-xl"
              />
            </div>

            <div>
              <label className="text-xs font-black text-slate-700 block mb-1">문의처 / 연락처</label>
              <input
                type="text"
                value={contactInfo}
                onChange={e => setContactInfo(e.target.value)}
                placeholder="문의 연락처를 입력하세요."
                className="w-full p-2 text-xs bg-white border border-slate-300 rounded-xl"
              />
            </div>
          </div>
        </form>

        {/* 푸터 버튼 바 */}
        <div className="p-4 bg-slate-100 border-t border-slate-200 flex items-center justify-between shrink-0">
          <label className="flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={isPinned}
              onChange={e => setIsPinned(e.target.checked)}
              className="w-4 h-4 text-indigo-600 rounded-sm border-slate-300 focus:ring-indigo-500"
            />
            <span>목록 상단 고정공지로 지정하기</span>
          </label>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-bold text-slate-600 bg-white hover:bg-slate-200 rounded-xl border border-slate-300 transition cursor-pointer"
            >
              취소
            </button>
            <button
              type="button"
              onClick={handleSubmitAttempt}
              disabled={isSubmitting}
              className="flex items-center gap-1.5 px-5 py-2 text-xs font-black text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl shadow-md transition cursor-pointer disabled:opacity-50"
            >
              <Send className="w-4 h-4" />
              <span>{isEdit ? '공지사항 저장' : '공지사항 게시'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* 핵심 내용 변경 시 버전업 재확인 모달 */}
      {showVersionPrompt && (
        <div className="fixed inset-0 z-60 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl animate-fade-in border border-slate-200">
            <div className="flex items-center gap-3 text-amber-600">
              <div className="p-2.5 bg-amber-100 rounded-xl">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <h4 className="text-base font-black text-slate-900">핵심 내용 변경 감지</h4>
            </div>
            <p className="text-xs text-slate-600 font-medium leading-relaxed">
              공지의 제목, 본문, 링크 또는 마감기한이 변경되었습니다.<br />
              버전을 <strong>v{(initialNotice?.version || 1) + 1}</strong>로 상향하고 이미 확인을 마친 사업장에 <strong>'재확인 필요'</strong> 상태를 부여하시겠습니까?
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setShowVersionPrompt(false);
                  executeSave(false);
                }}
                className="px-3.5 py-2 text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl cursor-pointer"
              >
                버전 유지 (단순 수정)
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowVersionPrompt(false);
                  executeSave(true);
                }}
                className="px-4 py-2 text-xs font-black text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl shadow-md cursor-pointer"
              >
                버전 상향 및 재확인 요청
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
