/**
 * @file PostCompletionEditModal.tsx
 * @description 점검 완료기록 무결성 보장을 위한 목적별 사후보완 전용 대화상자 컴포넌트입니다.
 *              사진 사후첨부, 첨부파일 추가, 오탈자 정정, 핵심내용 변경 및 재결재, 변경이력 조회를 안전하게 분리 제공합니다.
 */

import { getCompanyName } from '../config/companyBranding';
import React, { useState, useMemo, useEffect } from 'react';
import { InspectionRecord, PostEditMode, PostCompletionEditEntry, RevisionHistoryEntry } from '../types';
import {
  savePostCompletionPhotoOnly,
  savePostCompletionMinorCorrection,
  savePostCompletionMajorRevision,
  getInspectionRevisionNumber,
  classifyCompletedRecordChanges
} from '../utils/postCompletionUtils';
import { getPhotoDisplaySrc, dedupeChecklistPhotos } from '../utils/photoUtils';
import PhotoImage from './PhotoImage';
import { isPdfFile, uploadPdfAttachment, EVIDENCE_ACCEPT } from '../utils/evidenceAttachments';
import { logFunctionCall, logEvent } from '../utils/logger';
import { normalizeInspectionAnswer } from '../utils/inspectionScoring';
import {
  Camera,
  Paperclip,
  Edit3,
  RefreshCw,
  History,
  X,
  AlertTriangle,
  CheckCircle2,
  Lock,
  FileText,
  ShieldCheck,
  Plus,
  Trash2,
  Info,
  Clock,
  UserCheck,
  Building,
  Calendar,
  User,
  Unlock,
  Loader2
} from 'lucide-react';
import { WORKPLACES } from '../data/workplaces';
import { getSavedQuarters, formatQuarterToDisplay, APP_CONFIG } from '../config';
import { hydrateOrRecoverFullInspectionRecord } from '../utils/inspectionRecoveryService';
import { db } from '../utils/firebase';
import { saveFullRecordToIndexedDB } from '../utils/inspectionDraftStorage';

interface PostCompletionEditModalProps {
  isOpen: boolean;
  onClose: () => void;
  record: InspectionRecord;
  initialMode?: PostEditMode | 'history';
  currentUser: { uid: string; name: string; role?: string };
  onRecordUpdated: (updatedRecord: InspectionRecord) => void;
  onOpenFullEditor?: (record: InspectionRecord) => void;
}

export default function PostCompletionEditModal({
  isOpen,
  onClose,
  record,
  initialMode = 'photoOnly',
  currentUser,
  onRecordUpdated,
  onOpenFullEditor
}: PostCompletionEditModalProps) {
  logFunctionCall('PostCompletionEditModal.render', { recordId: record.id, initialMode });

  const [activeTab, setActiveTab] = useState<PostEditMode | 'history'>(initialMode);
  const [reason, setReason] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // 완전한 세부 문항(items)과 평가 기록이 복원된 레코드 상태
  const [hydratedRecord, setHydratedRecord] = useState<InspectionRecord>(record);
  const [isHydrating, setIsHydrating] = useState<boolean>(true);

  // Helper to extract photos array safely from any item
  const extractItemPhotos = (item: any): any[] => {
    if (!item) return [];
    const rawList = [
      ...(Array.isArray((item as any).photos) ? (item as any).photos : []),
      ...(Array.isArray(item.riskControlPhotos) ? item.riskControlPhotos : []),
      ...(Array.isArray(item.evidencePhotos) ? item.evidencePhotos : []),
      ...(Array.isArray(item.inspectionPhotos) ? item.inspectionPhotos : []),
      ...(Array.isArray(item.beforePhotos) ? item.beforePhotos : []),
      ...(Array.isArray(item.afterPhotos) ? item.afterPhotos : []),
      ...(Array.isArray(item.completionPhotos) ? item.completionPhotos : []),
      ...(item.improvementPhoto ? [item.improvementPhoto] : []),
    ];

    const validPhotos = rawList.filter(p => {
      if (!p) return false;
      const src = typeof p === 'string' ? p : getPhotoDisplaySrc(p);
      return typeof src === 'string' && src.trim().length > 0;
    });

    return dedupeChecklistPhotos(validPhotos);
  };

  // 1. 사진 사후첨부용 로컬 상태 (문항별 photos 관리)
  const [itemsWithPhotos, setItemsWithPhotos] = useState<any[]>(() => {
    return (record.items || []).map(item => ({
      ...item,
      photos: extractItemPhotos(item)
    }));
  });

  // 2. 사업장 및 기본 정보 / 오탈자 정정용 로컬 상태
  const [selectedWorkplaceId, setSelectedWorkplaceId] = useState<string>(record.workplaceId || '');
  const [selectedWorkplaceName, setSelectedWorkplaceName] = useState<string>(record.workplaceName || '');
  const [selectedDate, setSelectedDate] = useState<string>(record.date || '');
  const [selectedQuarter, setSelectedQuarter] = useState<string>(record.quarter || '');
  const [selectedInspector, setSelectedInspector] = useState<string>(record.inspectorPrimary || '');

  const [minorItems, setMinorItems] = useState<any[]>(() => {
    return (record.items || []).map(item => ({ ...item }));
  });
  const [minorGeneralOpinion, setMinorGeneralOpinion] = useState<string>(record.generalRequirement || '');

  // 3. 핵심내용 변경용 로컬 상태
  const [majorItems, setMajorItems] = useState<any[]>(() => {
    return (record.items || []).map(item => ({ ...item }));
  });

  // 4. 이전 버전 열람용 선택 revision
  const [selectedSnapshot, setSelectedSnapshot] = useState<RevisionHistoryEntry | null>(null);

  // 모달이 열리거나 대상 record가 변경될 때 완전한 세부 문항(items)과 평가 기록을 하이드레이션 및 복원
  useEffect(() => {
    let active = true;
    if (isOpen && record) {
      setIsHydrating(true);
      setErrorMessage(null);
      setSuccessMessage(null);
      setReason('');

      hydrateOrRecoverFullInspectionRecord(db, record.id, record)
        .then(full => {
          if (!active) return;
          setHydratedRecord(full);
          const items = Array.isArray(full.items) ? full.items : [];
          setItemsWithPhotos(items.map(item => ({
            ...item,
            photos: extractItemPhotos(item)
          })));
          setMinorItems(items.map(item => ({ ...item })));
          setMajorItems(items.map(item => ({ ...item })));
          setMinorGeneralOpinion(full.generalRequirement || '');
          setSelectedWorkplaceId(full.workplaceId || '');
          setSelectedWorkplaceName(full.workplaceName || '');
          setSelectedDate(full.date || '');
          setSelectedQuarter(full.quarter || '');
          setSelectedInspector(full.inspectorPrimary || '');
          setIsHydrating(false);
        })
        .catch(err => {
          console.error('[PostEditModal] Hydration error:', err);
          if (active) setIsHydrating(false);
        });
    }
    return () => {
      active = false;
    };
  }, [isOpen, record?.id]);

  if (!isOpen) return null;

  const currentRevisionNumber = getInspectionRevisionNumber(record);

  // 사진 추가 핸들러 (Base64)
  const handleAddPhotoToItem = async (itemIndex: number, e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const file = files[0];
    if (isPdfFile(file)) {
      try {
        const item = itemsWithPhotos[itemIndex];
        const url = await uploadPdfAttachment(file, {
          inspectionId: record.id, itemId: String(item?.itemId || item?.id || itemIndex),
          quarter: record.quarter || '분기 미지정', workplaceName: record.workplaceName || record.workplaceId || '사업장 미지정'
        });
        setItemsWithPhotos(prev => prev.map((target, idx) => idx === itemIndex ? { ...target, photos: [...(target.photos || []), url] } : target));
      } catch (err: any) { alert(err.message || 'PDF 업로드 실패'); }
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onloadend = () => {
      const base64Str = reader.result as string;
      setItemsWithPhotos(prev => {
        const next = [...prev];
        const target = { ...next[itemIndex] };
        target.photos = [...(target.photos || []), base64Str];
        next[itemIndex] = target;
        return next;
      });
    };
    reader.readAsDataURL(file);
  };

  // 사진 제거 핸들러
  const handleRemovePhotoFromItem = (itemIndex: number, photoIndex: number) => {
    setItemsWithPhotos(prev => {
      const next = [...prev];
      const target = { ...next[itemIndex] };
      const nextPhotos = [...target.photos];
      nextPhotos.splice(photoIndex, 1);
      target.photos = nextPhotos;
      next[itemIndex] = target;
      return next;
    });
  };

  // 1) 사진 사후첨부 저장
  const handleSavePhotoOnly = async () => {
    setErrorMessage(null);
    if (!reason.trim()) {
      setErrorMessage('사진 사후첨부 사유를 입력해 주세요. (예: 점검 당일 촬영했으나 사진 누락으로 사후 첨부)');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await savePostCompletionPhotoOnly({
        originalRecord: hydratedRecord,
        updatedItems: itemsWithPhotos,
        reason: reason.trim(),
        user: { uid: currentUser.uid || 'user', name: currentUser.name || '안전관리자' }
      });

      if (res.success && res.record) {
        setSuccessMessage(res.message);
        onRecordUpdated(res.record);
        setTimeout(() => {
          onClose();
        }, 1500);
      } else {
        setErrorMessage(res.message);
      }
    } catch (err: any) {
      setErrorMessage(err?.message || '사진 저장 중 오류가 발생했습니다.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // 2) 사업장 및 오탈자 정정 저장
  const handleSaveMinorCorrection = async () => {
    setErrorMessage(null);
    if (!reason.trim()) {
      setErrorMessage('정정 사유를 입력해 주세요. (예: 사업장 오선택 정정, 문맥상 오탈자 정정)');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await savePostCompletionMinorCorrection({
        originalRecord: hydratedRecord,
        updatedRecord: {
          items: minorItems.length > 0 ? minorItems : hydratedRecord.items,
          generalRequirement: minorGeneralOpinion,
          workplaceId: selectedWorkplaceId,
          workplaceName: selectedWorkplaceName,
          date: selectedDate,
          quarter: selectedQuarter,
          inspectorPrimary: selectedInspector
        },
        reason: reason.trim(),
        user: { uid: currentUser.uid || 'user', name: currentUser.name || '안전관리자' }
      });

      if (res.success && res.record) {
        setSuccessMessage(res.message);
        onRecordUpdated(res.record);
        setTimeout(() => {
          onClose();
        }, 1500);
      } else {
        setErrorMessage(res.message);
      }
    } catch (err: any) {
      setErrorMessage(err?.message || '사업장 및 오탈자 정정 중 오류가 발생했습니다.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // 3) 핵심개정 저장
  const handleSaveMajorRevision = async () => {
    setErrorMessage(null);
    if (!reason.trim()) {
      setErrorMessage('핵심내용 변경 및 재결재 사유를 입력해 주세요. (예: 사업장 변경 및 평가결과 재조정)');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await savePostCompletionMajorRevision({
        originalRecord: hydratedRecord,
        revisedRecord: {
          items: majorItems.length > 0 ? majorItems : hydratedRecord.items,
          generalRequirement: minorGeneralOpinion || hydratedRecord.generalRequirement,
          workplaceId: selectedWorkplaceId,
          workplaceName: selectedWorkplaceName,
          date: selectedDate,
          quarter: selectedQuarter,
          inspectorPrimary: selectedInspector
        },
        reason: reason.trim(),
        user: { uid: currentUser.uid || 'user', name: currentUser.name || '안전관리자' }
      });

      if (res.success && res.record) {
        setSuccessMessage(res.message);
        onRecordUpdated(res.record);
        setTimeout(() => {
          onClose();
        }, 1800);
      } else {
        setErrorMessage(res.message);
      }
    } catch (err: any) {
      setErrorMessage(err?.message || '개정본 발족 중 오류가 발생했습니다.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // 4) 전체 점검표 수정 화면(잠금해제) 열기
  const handleUnlockAndOpenFullEditor = async () => {
    const totalCount = majorItems.length > 0 ? majorItems.length : (hydratedRecord.items?.length || 0);
    if (confirm(`점검 완료 잠금을 해제하고 전체 점검표 수정 화면으로 이동하시겠습니까?\n\n- 대상 사업장: ${selectedWorkplaceName || hydratedRecord.workplaceName}\n- 점검 일자: ${selectedDate || hydratedRecord.date}\n- 복원된 평가문항: ${totalCount}개 항목\n\n모든 평가문항, 사진, 감점내역을 전체 화면에서 자유롭게 수정하실 수 있습니다.`)) {
      const itemsToPass = majorItems.length > 0 ? majorItems : (hydratedRecord.items || []);
      const unlockedRecord: InspectionRecord = {
        ...hydratedRecord,
        items: itemsToPass,
        workplaceId: selectedWorkplaceId || hydratedRecord.workplaceId,
        workplaceName: selectedWorkplaceName || hydratedRecord.workplaceName,
        date: selectedDate || hydratedRecord.date,
        quarter: selectedQuarter || hydratedRecord.quarter,
        inspectorPrimary: selectedInspector || hydratedRecord.inspectorPrimary,
        generalRequirement: minorGeneralOpinion || hydratedRecord.generalRequirement,
        isLocked: false,
        status: '작성중'
      };

      try {
        await saveFullRecordToIndexedDB(unlockedRecord, 'synced');
      } catch (e) {
        console.warn('Failed to cache unlocked record to IndexedDB:', e);
      }

      try {
        const stored = localStorage.getItem(APP_CONFIG.STORAGE_KEYS.INPECTIONS);
        if (stored) {
          const parsed = JSON.parse(stored) as InspectionRecord[];
          const idx = parsed.findIndex(r => r.id === unlockedRecord.id);
          if (idx !== -1) {
            parsed[idx] = { ...parsed[idx], ...unlockedRecord };
          } else {
            parsed.unshift(unlockedRecord);
          }
          localStorage.setItem(APP_CONFIG.STORAGE_KEYS.INPECTIONS, JSON.stringify(parsed));
        }
      } catch (e) {
        console.warn('Failed to cache unlocked record to localStorage:', e);
      }

      if (onRecordUpdated) {
        onRecordUpdated(unlockedRecord);
      }
      if (onOpenFullEditor) {
        onOpenFullEditor(unlockedRecord);
      }
      onClose();
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl max-w-4xl w-full max-h-[90vh] flex flex-col shadow-2xl overflow-hidden border border-slate-200 animate-scale-in">
        
        {/* 모달 상단 헤더 */}
        <div className="p-6 bg-slate-900 text-white flex justify-between items-center shrink-0">
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-indigo-500 text-white flex items-center gap-1">
                <Lock className="w-3 h-3" />
                완료기록 사후보완
              </span>
              <span className="text-xs text-slate-300 font-mono">
                개정 {currentRevisionNumber} (서명 유지 상태)
              </span>
            </div>
            <h3 className="text-xl font-bold mt-1.5 flex items-center gap-2">
              <span>{selectedWorkplaceName || record.workplaceName}</span>
              <span className="text-slate-400 text-sm font-normal">({selectedDate || record.date} 점검)</span>
            </h3>
          </div>
          <div className="flex items-center gap-2">
            {onOpenFullEditor && (
              <button
                type="button"
                onClick={handleUnlockAndOpenFullEditor}
                className="px-3 py-1.5 bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-400/40 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer"
                title="점검표 잠금을 해제하고 전체 점검표 수정 화면을 엽니다."
              >
                <Unlock className="w-3.5 h-3.5" />
                <span>전체 점검표 열기 (잠금해제)</span>
              </button>
            )}
            <button
              onClick={onClose}
              className="text-slate-400 hover:text-white transition p-1.5 rounded-lg hover:bg-slate-800"
            >
              <X className="w-6 h-6" />
            </button>
          </div>
        </div>

        {/* 메시지 배너 */}
        {errorMessage && (
          <div className="bg-rose-50 border-b border-rose-200 text-rose-800 p-4 text-xs font-bold flex items-center justify-between">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>{errorMessage}</span>
            </div>
            <button onClick={() => setErrorMessage(null)} className="text-rose-600 hover:text-rose-900">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {successMessage && (
          <div className="bg-emerald-50 border-b border-emerald-200 text-emerald-800 p-4 text-xs font-bold flex items-center justify-between">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{successMessage}</span>
            </div>
          </div>
        )}

        {/* 탭 메뉴 바 */}
        <div className="flex border-b border-slate-200 bg-slate-50 px-6 pt-3 gap-2 shrink-0 overflow-x-auto">
          <button
            onClick={() => { setActiveTab('photoOnly'); setErrorMessage(null); }}
            className={`flex items-center gap-2 px-4 py-2.5 text-xs font-bold rounded-t-xl border-t border-x transition-all ${
              activeTab === 'photoOnly'
                ? 'bg-white border-slate-200 text-indigo-700 shadow-xs border-b-2 border-b-indigo-600'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Camera className="w-4 h-4 text-indigo-600" />
            <span>사진 사후첨부</span>
          </button>

          <button
            onClick={() => { setActiveTab('minorCorrection'); setErrorMessage(null); }}
            className={`flex items-center gap-2 px-4 py-2.5 text-xs font-bold rounded-t-xl border-t border-x transition-all ${
              activeTab === 'minorCorrection'
                ? 'bg-white border-slate-200 text-indigo-700 shadow-xs border-b-2 border-b-indigo-600'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Edit3 className="w-4 h-4 text-amber-600" />
            <span>사업장 및 오탈자 정정</span>
          </button>

          <button
            onClick={() => { setActiveTab('majorRevision'); setErrorMessage(null); }}
            className={`flex items-center gap-2 px-4 py-2.5 text-xs font-bold rounded-t-xl border-t border-x transition-all ${
              activeTab === 'majorRevision'
                ? 'bg-white border-slate-200 text-rose-700 shadow-xs border-b-2 border-b-rose-600'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <RefreshCw className="w-4 h-4 text-rose-600" />
            <span>핵심내용 변경 및 재결재</span>
          </button>

          <button
            onClick={() => { setActiveTab('history'); setErrorMessage(null); }}
            className={`flex items-center gap-2 px-4 py-2.5 text-xs font-bold rounded-t-xl border-t border-x transition-all ${
              activeTab === 'history'
                ? 'bg-white border-slate-200 text-slate-800 shadow-xs border-b-2 border-b-slate-700'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <History className="w-4 h-4 text-slate-600" />
            <span>변경이력 ({record.postCompletionEditHistory?.length || 0})</span>
          </button>
        </div>

        {/* 탭별 본문 내용 */}
        <div className="p-6 overflow-y-auto space-y-6 flex-1">
          {isHydrating ? (
            <div className="py-24 flex flex-col items-center justify-center space-y-3 text-center">
              <Loader2 className="w-10 h-10 text-indigo-600 animate-spin" />
              <p className="text-sm font-bold text-slate-800">
                [{selectedWorkplaceName || hydratedRecord.workplaceName}] 기존 평가 기록 및 점검 상세 내역 복원 중...
              </p>
              <p className="text-xs text-slate-500 max-w-md">
                점검 문항, 기존 판정, 특이사항 및 사진 데이터를 손실 없이 완전하게 불러오고 있습니다.
              </p>
            </div>
          ) : (
            <>
              {/* 1. 사진 사후첨부 탭 */}
              {activeTab === 'photoOnly' && (
                <div className="space-y-6">
                  <div className="bg-indigo-50/70 border border-indigo-100 p-4 rounded-2xl text-xs text-indigo-900 space-y-1">
                    <p className="font-bold flex items-center gap-1.5 text-indigo-800">
                      <ShieldCheck className="w-4 h-4 text-indigo-600" />
                      사진 사후첨부 안내 (기존 무결성 완전 보존)
                    </p>
                    <p>• 사진 추가 시 기존 점검 답변, 평가점수, 디지털 서명 및 완료 상태가 100% 보존됩니다.</p>
                    <p>• 사후첨부 사유와 작성자 정보가 시스템 감사로그에 자동 영구 기록됩니다.</p>
                  </div>

                  {/* 사후첨부 사유 입력 */}
                  <div>
                    <label className="text-xs font-bold text-slate-700 block mb-1.5">
                      사진 사후첨부 사유 <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      value={reason}
                      onChange={e => setReason(e.target.value)}
                      placeholder="예: 점검 당일 촬영된 사진을 시스템에 사후 등록함"
                      className="w-full text-xs p-3 rounded-xl border border-slate-300 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                    />
                  </div>

                  {/* 문항별 사진 관리 리스트 */}
                  <div className="space-y-4">
                    <h4 className="text-sm font-bold text-slate-800">문항별 현장 사진 첨부 ({itemsWithPhotos.length}문항)</h4>
                    <div className="divide-y divide-slate-100 border border-slate-200 rounded-2xl overflow-hidden">
                      {itemsWithPhotos.map((item, idx) => (
                        <div key={idx} className="p-4 bg-white space-y-2">
                          <div className="flex justify-between items-start">
                            <div className="space-y-0.5">
                              <span className="text-[11px] font-bold text-indigo-600 font-mono">
                                [{item.category || item.division || '기본'}] 문항 {idx + 1}
                              </span>
                              <p className="text-xs font-semibold text-slate-800">{item.questionText || item.title || item.question}</p>
                              <p className="text-[11px] text-slate-500">
                                판정: <strong className="text-slate-800">{normalizeInspectionAnswer(item.selectedAnswer || item.rating) || '우수'}</strong>
                              </p>
                            </div>

                            {/* 사진 업로드 버튼 */}
                            <label className="cursor-pointer px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-xl text-xs font-bold flex items-center gap-1 shrink-0">
                              <Plus className="w-3.5 h-3.5" />
                              <span>사진·PDF 추가</span>
                              <input
                                type="file"
                            accept={EVIDENCE_ACCEPT}
                            className="hidden"
                            onChange={e => handleAddPhotoToItem(idx, e)}
                          />
                        </label>
                      </div>

                      {/* 등록된 사진 섬네일 */}
                      {item.photos && item.photos.length > 0 ? (
                        <div className="flex flex-wrap gap-2 pt-2">
                          {item.photos.map((photo: any, pIdx: number) => {
                            return (
                              <div key={pIdx} className="relative w-20 h-20 rounded-xl overflow-hidden border border-slate-200 group">
                                <PhotoImage photo={photo} alt="현장사진" className="w-full h-full object-cover" />
                                <button
                                  type="button"
                                  onClick={() => handleRemovePhotoFromItem(idx, pIdx)}
                                  className="absolute top-1 right-1 bg-rose-600 text-white p-1 rounded-full opacity-80 hover:opacity-100 transition z-10"
                                  title="사진 삭제"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <p className="text-[11px] text-slate-400 italic pt-1">등록된 사진 없음</p>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* 저장 버튼 */}
              <div className="pt-4 flex justify-end">
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={handleSavePhotoOnly}
                  className="px-6 py-3 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl shadow-md transition flex items-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  <Camera className="w-4 h-4" />
                  <span>사진 추가 및 완료기록 유지 저장</span>
                </button>
              </div>
            </div>
          )}

          {/* 2. 사업장 및 오탈자 정정 탭 */}
          {activeTab === 'minorCorrection' && (
            <div className="space-y-6">
              <div className="bg-amber-50 border border-amber-200 p-4 rounded-2xl text-xs text-amber-900 space-y-1">
                <p className="font-bold flex items-center gap-1.5 text-amber-800">
                  <Info className="w-4 h-4 text-amber-600" />
                  사업장 및 오탈자 사후 정정 안내
                </p>
                <p>• <strong>대상 사업장(공장명)</strong>, 점검일자, 점검분기, 점검자 성명 및 종합의견·오탈자를 안전하게 수정할 수 있습니다.</p>
                <p>• 정정 후에도 기존 평가판정, 전자서명 및 완료 상태가 안전하게 유지되며 감사로그에 기록됩니다.</p>
              </div>

              {/* 기본 정보 정정 (사업장, 점검일자, 분기, 점검자) */}
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4.5 space-y-4">
                <h4 className="text-xs font-bold text-slate-800 flex items-center gap-1.5 uppercase tracking-wide">
                  <Building className="w-4 h-4 text-indigo-600" />
                  <span>1. 점검 대상 사업장 및 기본 정보 정정</span>
                </h4>
                
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="text-[11px] font-bold text-slate-700 block mb-1">
                      대상 사업장 변경 (현재: <strong className="text-indigo-600">{record.workplaceName}</strong>)
                    </label>
                    <select
                      value={selectedWorkplaceId}
                      onChange={(e) => {
                        const newId = e.target.value;
                        setSelectedWorkplaceId(newId);
                        const found = WORKPLACES.find(w => w.id === newId);
                        if (found) {
                          setSelectedWorkplaceName(found.name);
                        }
                      }}
                      className="w-full text-xs p-2.5 rounded-xl border border-slate-300 bg-white font-semibold text-slate-800 focus:ring-2 focus:ring-amber-500 focus:outline-none"
                    >
                      {WORKPLACES.map(w => (
                        <option key={w.id} value={w.id}>{w.name} ({w.region} - {w.industry})</option>
                      ))}
                    </select>
                    {selectedWorkplaceName !== record.workplaceName && (
                      <p className="text-[11px] text-amber-700 font-bold mt-1.5 flex items-center gap-1">
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                        사업장이 [{record.workplaceName}]에서 [{selectedWorkplaceName}](으)로 변경됩니다.
                      </p>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-[11px] font-bold text-slate-700 block mb-1">점검 일자</label>
                      <input
                        type="date"
                        value={selectedDate}
                        onChange={e => setSelectedDate(e.target.value)}
                        className="w-full text-xs p-2.5 rounded-xl border border-slate-300 bg-white font-semibold text-slate-800 focus:ring-2 focus:ring-amber-500 focus:outline-none font-mono"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-bold text-slate-700 block mb-1">평가 분기</label>
                      <select
                        value={selectedQuarter}
                        onChange={e => setSelectedQuarter(e.target.value)}
                        className="w-full text-xs p-2.5 rounded-xl border border-slate-300 bg-white font-semibold text-slate-800 focus:ring-2 focus:ring-amber-500 focus:outline-none"
                      >
                        {getSavedQuarters().map(q => (
                          <option key={q} value={q}>{formatQuarterToDisplay(q)}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>

                <div>
                  <label className="text-[11px] font-bold text-slate-700 block mb-1">점검 실시자 (정 점검자)</label>
                  <input
                    type="text"
                    value={selectedInspector}
                    onChange={e => setSelectedInspector(e.target.value)}
                    placeholder="점검자 성명"
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-300 bg-white text-slate-800 focus:ring-2 focus:ring-amber-500 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1.5">
                  정정 사유 <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  value={reason}
                  onChange={e => setReason(e.target.value)}
                  placeholder="예: 사업장 오선택 정정, 문맥상 오탈자 및 전화번호 오기 정정"
                  className="w-full text-xs p-3 rounded-xl border border-slate-300 focus:ring-2 focus:ring-amber-500 focus:outline-none"
                />
              </div>

              <div className="space-y-4">
                <h4 className="text-sm font-bold text-slate-800">종합의견 및 요구사항 정정</h4>
                <textarea
                  rows={3}
                  value={minorGeneralOpinion}
                  onChange={e => setMinorGeneralOpinion(e.target.value)}
                  className="w-full text-xs p-3 rounded-xl border border-slate-300 focus:ring-2 focus:ring-amber-500 focus:outline-none"
                  placeholder="종합 요구사항 정정"
                />
              </div>

              {/* 문항별 개선요구/메모(comment) 정정 */}
              <div className="space-y-3">
                <h4 className="text-sm font-bold text-slate-800">문항별 지적내용 및 개선사항 정정</h4>
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-2xl overflow-hidden max-h-60 overflow-y-auto">
                  {minorItems.map((item, idx) => (
                    <div key={idx} className="p-3 bg-white space-y-1.5">
                      <div className="flex justify-between items-center text-xs">
                        <span className="font-bold text-slate-700">문항 {idx + 1}. {item.questionText || item.title || item.question}</span>
                        <span className="px-2 py-0.5 rounded text-[10.5px] font-bold bg-slate-100 text-slate-600">
                          판정: {normalizeInspectionAnswer(item.selectedAnswer || item.rating) || '우수'}
                        </span>
                      </div>
                      <input
                        type="text"
                        value={item.comment || ''}
                        onChange={e => {
                          const val = e.target.value;
                          setMinorItems(prev => {
                            const next = [...prev];
                            next[idx] = { ...next[idx], comment: val };
                            return next;
                          });
                        }}
                        placeholder="지적내용 / 개선사항 메모"
                        className="w-full text-xs p-2 rounded-lg border border-slate-200 focus:ring-2 focus:ring-amber-500 focus:outline-none"
                      />
                    </div>
                  ))}
                </div>
              </div>

              <div className="pt-4 flex justify-between items-center">
                {onOpenFullEditor && (
                  <button
                    type="button"
                    onClick={handleUnlockAndOpenFullEditor}
                    className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition flex items-center gap-1.5 cursor-pointer"
                  >
                    <Unlock className="w-3.5 h-3.5 text-slate-500" />
                    <span>전체 점검표 열어서 수정하기</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={handleSaveMinorCorrection}
                  className="px-6 py-3 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold rounded-xl shadow-md transition flex items-center gap-2 cursor-pointer disabled:opacity-50 ml-auto"
                >
                  <Edit3 className="w-4 h-4" />
                  <span>사업장 정보 및 오탈자 정정 저장</span>
                </button>
              </div>
            </div>
          )}

          {/* 3. 핵심내용 변경 및 재결재 탭 */}
          {activeTab === 'majorRevision' && (
            <div className="space-y-6">
              <div className="bg-rose-50 border border-rose-200 p-4 rounded-2xl text-xs text-rose-900 space-y-1">
                <p className="font-bold flex items-center gap-1.5 text-rose-800">
                  <AlertTriangle className="w-4 h-4 text-rose-600" />
                  핵심개정 및 재결재 절차 안내
                </p>
                <p>• 사업장, 점검 판정, 점수, 평가결과 변경 시 <strong>개정 {currentRevisionNumber + 1}</strong> 버전이 발족됩니다.</p>
                <p>• 이전 버전(개정 {currentRevisionNumber})의 점검 내용과 전자서명은 이력 보관함에 영구 보존됩니다.</p>
                <p>• 개정본 저장을 완료하면 새로운 전자서명 및 재결재 요청이 진행됩니다.</p>
              </div>

              {/* 기본 정보 (사업장 선택 포함) */}
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3">
                <h4 className="text-xs font-bold text-slate-800 flex items-center gap-1.5 uppercase">
                  <Building className="w-4 h-4 text-rose-600" />
                  <span>대상 사업장 및 기본 정보</span>
                </h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] font-bold text-slate-700 block mb-1">대상 사업장</label>
                    <select
                      value={selectedWorkplaceId}
                      onChange={(e) => {
                        const newId = e.target.value;
                        setSelectedWorkplaceId(newId);
                        const found = WORKPLACES.find(w => w.id === newId);
                        if (found) setSelectedWorkplaceName(found.name);
                      }}
                      className="w-full text-xs p-2.5 rounded-xl border border-slate-300 bg-white font-semibold text-slate-800 focus:ring-2 focus:ring-rose-500 focus:outline-none"
                    >
                      {WORKPLACES.map(w => (
                        <option key={w.id} value={w.id}>{w.name} ({w.region} - {w.industry})</option>
                      ))}
                    </select>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-[11px] font-bold text-slate-700 block mb-1">점검 일자</label>
                      <input
                        type="date"
                        value={selectedDate}
                        onChange={e => setSelectedDate(e.target.value)}
                        className="w-full text-xs p-2.5 rounded-xl border border-slate-300 bg-white font-semibold text-slate-800 font-mono"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-bold text-slate-700 block mb-1">평가 분기</label>
                      <select
                        value={selectedQuarter}
                        onChange={e => setSelectedQuarter(e.target.value)}
                        className="w-full text-xs p-2.5 rounded-xl border border-slate-300 bg-white font-semibold text-slate-800"
                      >
                        {getSavedQuarters().map(q => (
                          <option key={q} value={q}>{formatQuarterToDisplay(q)}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              </div>

              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1.5">
                  핵심개정 사유 <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  value={reason}
                  onChange={e => setReason(e.target.value)}
                  placeholder="예: 사업장 변경 및 특정 항목 평가결과 재조정"
                  className="w-full text-xs p-3 rounded-xl border border-slate-300 focus:ring-2 focus:ring-rose-500 focus:outline-none"
                />
              </div>

              <div className="space-y-3">
                <h4 className="text-sm font-bold text-slate-800 flex items-center justify-between">
                  <span>체크리스트 판정 및 지적사항 변경 ({majorItems.length}문항)</span>
                  <span className="text-xs font-normal text-slate-500">평가등급 클릭 시 즉시 변경</span>
                </h4>
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-2xl overflow-hidden max-h-72 overflow-y-auto">
                  {majorItems.map((item, idx) => {
                    const currentAns = normalizeInspectionAnswer(item.selectedAnswer || item.rating) || '우수';
                    return (
                      <div key={idx} className="p-3.5 bg-white space-y-2">
                        <div className="flex justify-between items-start gap-2">
                          <div className="space-y-0.5">
                            <span className="text-[11px] font-bold text-rose-600 font-mono">문항 {idx + 1}.</span>
                            <span className="text-xs font-semibold text-slate-800 ml-1.5">{item.questionText || item.title || item.question}</span>
                          </div>

                          <div className="flex gap-1 shrink-0">
                            {(['우수', '보통', '미흡'] as const).map(ans => {
                              const isSelected = currentAns === ans;
                              return (
                                <button
                                  key={ans}
                                  type="button"
                                  onClick={() => {
                                    setMajorItems(prev => {
                                      const next = [...prev];
                                      next[idx] = { ...next[idx], selectedAnswer: ans, rating: ans };
                                      return next;
                                    });
                                  }}
                                  className={`px-3 py-1 rounded-lg text-xs font-bold border transition-all cursor-pointer ${
                                    isSelected
                                      ? ans === '우수'
                                        ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                                        : ans === '보통'
                                          ? 'bg-amber-500 text-white border-amber-500 shadow-xs'
                                          : 'bg-rose-600 text-white border-rose-600 shadow-xs'
                                      : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                                  }`}
                                >
                                  {ans}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* 문항별 지적내용 및 개선요구사항 입력 필드 */}
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-1">
                          <input
                            type="text"
                            value={item.comment || ''}
                            onChange={e => {
                              const val = e.target.value;
                              setMajorItems(prev => {
                                const next = [...prev];
                                next[idx] = { ...next[idx], comment: val };
                                return next;
                              });
                            }}
                            placeholder="지적내용 / 특이사항"
                            className="text-xs p-2 rounded-lg border border-slate-200 focus:ring-2 focus:ring-rose-500 focus:outline-none"
                          />
                          <input
                            type="text"
                            value={item.requirement || ''}
                            onChange={e => {
                              const val = e.target.value;
                              setMajorItems(prev => {
                                const next = [...prev];
                                next[idx] = { ...next[idx], requirement: val };
                                return next;
                              });
                            }}
                            placeholder="개선요구사항 / 시정지시"
                            className="text-xs p-2 rounded-lg border border-slate-200 focus:ring-2 focus:ring-rose-500 focus:outline-none"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="pt-4 flex justify-between items-center">
                {onOpenFullEditor && (
                  <button
                    type="button"
                    onClick={handleUnlockAndOpenFullEditor}
                    className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition flex items-center gap-1.5 cursor-pointer"
                  >
                    <Unlock className="w-3.5 h-3.5 text-slate-500" />
                    <span>전체 점검표 열어서 수정하기</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={handleSaveMajorRevision}
                  className="px-6 py-3 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-xl shadow-md transition flex items-center gap-2 cursor-pointer disabled:opacity-50 ml-auto"
                >
                  <RefreshCw className="w-4 h-4" />
                  <span>개정본 생성 및 재결재 요청</span>
                </button>
              </div>
            </div>
          )}

          {/* 4. 변경이력 탭 */}
          {activeTab === 'history' && (
            <div className="space-y-6">
              <h4 className="text-sm font-bold text-slate-800 flex items-center gap-2">
                <History className="w-4 h-4 text-indigo-600" />
                <span>점검 완료기록 변경 및 사후보완 감사로그</span>
              </h4>

              {/* 감사로그 목록 */}
              {record.postCompletionEditHistory && record.postCompletionEditHistory.length > 0 ? (
                <div className="border border-slate-200 rounded-2xl divide-y divide-slate-100 overflow-hidden">
                  {record.postCompletionEditHistory.map((hist, idx) => (
                    <div key={hist.id || idx} className="p-4 bg-white text-xs space-y-1">
                      <div className="flex justify-between items-center">
                        <span className="font-bold text-indigo-700 bg-indigo-50 px-2.5 py-0.5 rounded-full border border-indigo-100">
                          {hist.action === 'postCompletionPhotoAdded' ? '사진 사후첨부' :
                           hist.action === 'minorCorrectionApplied' ? '오탈자 정정' :
                           hist.action === 'majorRevisionStarted' ? '핵심개정 발족' : hist.action}
                        </span>
                        <span className="text-slate-400 font-mono">{hist.editedAt}</span>
                      </div>
                      <p className="text-slate-800 font-semibold mt-1">사유: {hist.reason}</p>
                      <p className="text-slate-500 text-[11px] flex items-center gap-2 pt-1">
                        <span>작성자: <strong>{hist.editedByName}</strong></span>
                        <span>• 서명 보존: <strong className="text-emerald-600">{hist.signaturesPreserved ? '유지됨' : '재결재요청'}</strong></span>
                      </p>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="p-8 text-center border border-dashed border-slate-200 rounded-2xl text-xs text-slate-400 italic">
                  기록 완료 후 사후보완 이력이 없습니다.
                </div>
              )}

              {/* 이전 개정 스냅샷 목록 */}
              {record.revisions && record.revisions.length > 0 && (
                <div className="space-y-3 pt-4 border-t border-slate-200">
                  <h4 className="text-sm font-bold text-slate-800">보존된 이전 개정 스냅샷</h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {record.revisions.map((rev, idx) => (
                      <div
                        key={rev.revisionId || idx}
                        onClick={() => setSelectedSnapshot(rev)}
                        className="p-4 rounded-2xl border border-slate-200 bg-slate-50 hover:bg-indigo-50/50 hover:border-indigo-300 transition cursor-pointer space-y-2"
                      >
                        <div className="flex justify-between items-center">
                          <span className="font-bold text-slate-900 text-xs">개정 {rev.revisionNumber} 버전</span>
                          <span className="text-[10px] bg-slate-200 px-2 py-0.5 rounded-md text-slate-700">
                            {rev.preservedAt.split('T')[0]}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-600 line-clamp-1">사유: {rev.reason}</p>
                        <div className="text-[11px] text-indigo-600 font-bold flex items-center gap-1">
                          <FileText className="w-3.5 h-3.5" />
                          <span>당시 점검표 및 서명 열람</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}

    </div>

        {/* 하단 모달 풋터 */}
        <div className="p-4 bg-slate-100 border-t border-slate-200 flex justify-between items-center text-xs text-slate-500 shrink-0">
          <span className="font-mono">{getCompanyName('SAFETY GUARDIANS')} 안전보건 점검기록 무결성 엔진</span>
          <button
            onClick={onClose}
            className="px-4 py-2 bg-slate-200 hover:bg-slate-300 text-slate-700 font-bold rounded-xl transition"
          >
            닫기
          </button>
        </div>

      </div>

      {/* 이전 버전 스냅샷 보기 팝업 */}
      {selectedSnapshot && (
        <div className="fixed inset-0 z-60 bg-slate-950/70 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-2xl w-full max-h-[80vh] p-6 overflow-y-auto space-y-4 relative border border-slate-200 shadow-2xl">
            <div className="absolute top-4 right-4">
              <button onClick={() => setSelectedSnapshot(null)} className="p-1 hover:bg-slate-100 rounded-lg">
                <X className="w-5 h-5 text-slate-500" />
              </button>
            </div>

            {/* 이전 버전 워터마크 표시 */}
            <div className="bg-amber-100 text-amber-900 px-3 py-1.5 rounded-xl font-bold text-xs inline-flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 text-amber-700" />
              <span>이전 보존 버전 (개정 {selectedSnapshot.revisionNumber}) - 읽기 전용</span>
            </div>

            <h3 className="text-lg font-bold text-slate-900">
              {selectedSnapshot.originalData.workplaceName} ({selectedSnapshot.originalData.date})
            </h3>

            <div className="text-xs space-y-2 border-t pt-3">
              <p><strong>보존 일시:</strong> {selectedSnapshot.preservedAt}</p>
              <p><strong>보존 처리자:</strong> {selectedSnapshot.preservedByName}</p>
              <p><strong>개정 사유:</strong> {selectedSnapshot.reason}</p>
              <p><strong>당시 최종점수:</strong> {selectedSnapshot.originalData.finalScore}점 ({selectedSnapshot.originalData.finalGrade})</p>
            </div>

            <div className="border-t pt-3 space-y-2">
              <h4 className="text-xs font-bold text-slate-800">당시 보존된 서명 상태</h4>
              <div className="grid grid-cols-2 gap-2 text-[11px] text-slate-600">
                <div>• 점검자(정): {selectedSnapshot.originalSignatures?.inspectorPrimary?.signerName || '미서명'}</div>
                <div>• 점검자(부): {selectedSnapshot.originalSignatures?.inspectorSecondary?.signerName || '미서명'}</div>
                <div>• 안전보건팀장: {selectedSnapshot.originalSignatures?.inspectorTeamLeader?.signerName || '미서명'}</div>
                <div>• 안전보건총괄책임자: {selectedSnapshot.originalSignatures?.auditedGeneralManager?.signerName || '미서명'}</div>
              </div>
            </div>

            <div className="pt-2 flex justify-end">
              <button
                onClick={() => setSelectedSnapshot(null)}
                className="px-4 py-2 bg-slate-800 text-white font-bold text-xs rounded-xl"
              >
                확인 완료
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
