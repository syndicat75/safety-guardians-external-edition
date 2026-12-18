/**
 * @file ChecklistItemMobile.tsx
 * @description 현장 점검자가 모바일/태블릿 기기로 사업장을 이동하면서 점검할 때 최상의 UX를 경험할 수 있도록 설계된 단일 평가문항 카드 컴포넌트입니다.
 *              큰 터치 타겟 버튼, 자동 접기/펼치기, "미흡" 선택 시 개선사항 자동 포커싱, 그리고 "위험요인 파악 및 통제" 항목 전용 고성능 압축 다중 사진 업로드(설명 기입 및 확대 모달 포함) 기능을 제공합니다.
 */

import { authorizedFetch } from '../utils/authorizedFetch';
import React, { useState, useRef, useEffect, useMemo } from 'react';
import { Camera, Image as ImageIcon, Trash2, X, AlertCircle, ChevronDown, ChevronUp, ZoomIn, Check } from 'lucide-react';
import { ChecklistItem } from '../types';
import { compressImage } from '../utils/imageCompressor';
import { isPdfFile, readPdfDataUrl, PDF_MAX_BYTES, EVIDENCE_ACCEPT } from '../utils/evidenceAttachments';
import { logFunctionCall, logEvent } from '../utils/logger';
import { db } from '../utils/firebase';
import { savePhotoToImprovementAction, deleteInspectionPhotoFromFirestore } from '../utils/firestorePhotoStorage';
import PhotoImage from './PhotoImage';
import { createImageFingerprint, dedupePhotosByContent, getPhotoDisplaySrc, dedupeChecklistPhotos, getChecklistPhotoDedupeKey, getInspectionRiskPhotos } from '../utils/photoUtils';
import VoiceInputButton from './VoiceInputButton';
import { shouldCreateImprovementRequest, normalizeChecklistEvaluation, hasActionRequiredText } from '../utils/correctiveActionUtils';

interface ChecklistItemMobileProps {
  /** React key */
  key?: any;
  /** 점검 항목 데이터 */
  item: ChecklistItem;
  /** 해당 항목이 위험요인 파악 및 통제 섹션에 속하는지 여부 */
  isHazardSection: boolean;
  /** 현재 강조 표시 중인지 여부 (미입력 문항 유도용) */
  isHighlighted: boolean;
  /** 완료 문항 접기 기능이 활성화되었는지 여부 */
  isAutoCollapseEnabled: boolean;
  /** 평가 완료 시 다음 문항 자동 이동 기능이 활성화되었는지 여부 */
  isAutoAdvanceEnabled: boolean;
  /** 평가 등급 선택 시 호출할 핸들러 */
  onAnswerChange: (itemId: string, answer: '우수' | '보통' | '미흡') => void;
  /** 지적/평가의견 변경 시 호출할 핸들러 */
  onCommentChange: (itemId: string, comment: string) => void;
  /** 개선필요사항 변경 시 호출할 핸들러 */
  onRequirementChange: (itemId: string, requirement: string) => void;
  /** 사진 데이터 갱신 시 호출할 핸들러 (item 하위 구조 연동) */
  onPhotosChange: (itemId: string, photos: {
    photoId: string;
    id?: string;
    fileName: string;
    imageData?: string;
    caption?: string;
    uploadedAt: string;
    uploadedBy?: string;
    localOnly?: boolean;
    syncStatus?: string;
    imageHash?: string;
    sizeBytes?: number;
    provider?: string;
    driveFileId?: string;
    webViewLink?: string;
    proxyUrl?: string;
    mimeType?: string;
    photoType?: string;
    itemId?: string;
    checklistItemId?: string;
    originalItemId?: string;
    linkedItemId?: string;
    inspectionId?: string;
  }[]) => void;
  /** 다음 문항으로 포커스를 옮기거나 스크롤하기 위한 콜백 */
  onAdvanceToNext: (itemId: string) => void;
  /** 보기만 가능한 읽기 전용 모드인지 여부 */
  readOnly?: boolean;
  /** 점검 기록 고유 ID */
  inspectionId?: string;
  /** 클라우드 사용량 제한 상태 여부 */
  isQuotaExceeded?: boolean;
  /** 업로드한 주체의 ID/이메일 */
  userId?: string;
  /** 점검 분기 */
  quarter?: string;
  /** 사업장명 */
  workplaceName?: string;
}

export default function ChecklistItemMobile({
  item,
  isHazardSection,
  isHighlighted,
  isAutoCollapseEnabled,
  isAutoAdvanceEnabled,
  onAnswerChange,
  onCommentChange,
  onRequirementChange,
  onPhotosChange,
  onAdvanceToNext,
  readOnly = false,
  inspectionId,
  isQuotaExceeded = false,
  userId = '',
  quarter = '',
  workplaceName = ''
}: ChecklistItemMobileProps) {
  
  // 기기 내 수동 접힘/펼침 토글 상태 (기본값: 평가 완료되었고 자동접기가 켜져있으면 접힘, 아니면 열림)
  const isCompleted = !!item.selectedAnswer;
  const [isManualCollapsed, setIsManualCollapsed] = useState<boolean>(isCompleted && isAutoCollapseEnabled);
  
  // 사진 업로드 중 프로그레스 상태 관리
  const [isUploading, setIsUploading] = useState<boolean>(false);

  // 사진 확대 모달 상태
  const [activeZoomPhoto, setActiveZoomPhoto] = useState<{ photo: any; caption?: string } | null>(null);

  // 렌더링용 중복 및 톰스톤 제거된 사진 목록
  const displayPhotos = useMemo(() => {
    const deletedKeys = new Set<string>(item.deletedPhotoKeys || []);
    return dedupeChecklistPhotos(getInspectionRiskPhotos(item)).filter(photo => {
      const key = getChecklistPhotoDedupeKey(photo);
      return !deletedKeys.has(key) && !deletedKeys.has(photo.photoId) && !deletedKeys.has(photo.id);
    });
  }, [item.riskControlPhotos, item.deletedPhotoKeys]);
  
  // 포커싱 조작을 위한 Ref
  const requirementInputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const uploadingKeysRef = useRef<Set<string>>(new Set());

  // 자동 접기 정책 동기화
  useEffect(() => {
    if (isCompleted && isAutoCollapseEnabled) {
      setIsManualCollapsed(true);
    } else {
      setIsManualCollapsed(false);
    }
  }, [isCompleted, isAutoCollapseEnabled]);

  // 미흡 평가를 내렸으나 사진을 단 한장도 기입하지 않은 평가문항 상태
  const isPoorAndNoPhoto = item.selectedAnswer === '미흡' && (displayPhotos.length === 0);

  // 현재 상태에 따른 역동적 카드 쉐입 하이라이팅
  let cardHighlightStyle = 'border-slate-200 bg-white';
  if (item.selectedAnswer === '우수') {
    cardHighlightStyle = 'border-indigo-200 bg-indigo-50/10';
  } else if (item.selectedAnswer === '보통') {
    cardHighlightStyle = 'border-amber-200 bg-amber-50/10';
  } else if (item.selectedAnswer === '미흡') {
    cardHighlightStyle = 'border-rose-300 bg-rose-50/10 ring-2 ring-rose-100/50';
  } else if (isHighlighted) {
    cardHighlightStyle = 'border-rose-400 bg-rose-50/20 ring-4 ring-rose-200/50 shadow-md animate-pulse';
  }

  /**
   * @function handleSelectAnswer
   * @description 등급(우수, 보통, 미흡) 버튼 터치 시 호출되어 평가 결과를 갱신합니다.
   *              미흡 선택 시 개선필요사항 입력창으로 즉시 포커스를 이동시키고, 
   *              우수/보통이고 자동 이동 옵션이 켜져있으면 다음 문항으로 자동 진행시킵니다.
   * @param {'우수' | '보통' | '미흡'} ans - 선택된 등급
   */
  const handleSelectAnswer = (ans: '우수' | '보통' | '미흡') => {
    logFunctionCall('ChecklistItemMobile.handleSelectAnswer', { itemId: item.id, answer: ans });
    if (readOnly) return;
    onAnswerChange(item.id, ans);

    if (ans === '미흡') {
      logEvent('UX_ASSIST', `Auto-focusing on requirement field for Poor item: ${item.id}`);
      // 약간의 지연 시간을 주어 렌더링 완료 후 부드럽게 포커스를 진입시킵니다.
      setTimeout(() => {
        if (requirementInputRef.current) {
          requirementInputRef.current.focus();
          requirementInputRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }, 100);
    } else if (isAutoAdvanceEnabled) {
      logEvent('UX_ASSIST', `Auto-advancing from item: ${item.id}`);
      setTimeout(() => {
        onAdvanceToNext(item.id);
      }, 350);
    }
  };

  /**
   * Google Drive API 응답을 안전하게 파싱하여 JSON 메타데이터 또는 에러 메시지를 추출합니다.
   */
  const parseGoogleDriveApiResponse = async (response: Response): Promise<any> => {
    const rawText = await response.text();
    if (!rawText) return {};
    try {
      return JSON.parse(rawText);
    } catch {
      return { message: rawText.slice(0, 500) };
    }
  };

  /**
   * Base64 Data URL 문자열의 실제 바이트 크기를 추정 계산합니다.
   */
  const estimateDataUrlBytes = (dataUrl: string): number => {
    const commaIndex = dataUrl.indexOf(',');
    const base64Str = commaIndex >= 0 ? dataUrl.slice(commaIndex + 1) : dataUrl;
    return Math.floor(base64Str.length * 0.75);
  };

  /**
   * @function handlePhotoUpload
   * @description 모바일 카메라 촬영 또는 파일 선택 이벤트 발생 시, 유효성을 사전 검증하고
   *              압축 후 Google Drive API에 전송 및 결과 메타데이터를 연동합니다.
   * @param {React.ChangeEvent<HTMLInputElement>} e - 파일 인풋 체인지 이벤트
   */
  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    logFunctionCall('ChecklistItemMobile.handlePhotoUpload', { itemId: item.id });
    if (readOnly) return;

    const files = e.target.files;
    if (!files || files.length === 0) return;

    const currentPhotos = item.riskControlPhotos || [];
    if (currentPhotos.length >= 10) {
      alert('각 평가문항의 사진·PDF는 최대 10개까지 첨부 가능합니다.');
      return;
    }

    const availableSlots = 10 - currentPhotos.length;
    const filesToProcess = Array.from(files).slice(0, availableSlots) as File[];

    setIsUploading(true);

    const uploadedList = [...currentPhotos];
    const validFormats = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'application/pdf'];

    try {
      for (const file of filesToProcess) {
        logEvent('IMAGE_UPLOAD_GD_START', `Validating, compressing and uploading photo to Google Drive: ${file.name}`);
        
        // 1. 파일 형식을 사전 검증 (JPG, PNG, WEBP)
        const fileExt = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
        const isPdf = isPdfFile(file);
        const isValidExt = ['.jpg', '.jpeg', '.png', '.webp', '.pdf'].includes(fileExt) && (fileExt === '.pdf') === isPdf;
        const isValidMime = file.type ? validFormats.includes(file.type.toLowerCase()) : true;

        if (!isValidExt || !isValidMime) {
          alert(`"${file.name}" 파일은 지원하지 않는 이미지 형식입니다.\n\n현재 JPG, JPEG, PNG, WEBP 및 PDF 파일을 업로드할 수 있습니다.`);
          continue;
        }

        const uploadKey = `${item.id}_${file.name}_${file.size}_${file.lastModified}`;

        if (uploadingKeysRef.current.has(uploadKey)) {
          console.warn('[DUPLICATE_UPLOAD_EVENT_BLOCKED]', uploadKey);
          continue;
        }

        uploadingKeysRef.current.add(uploadKey);

        if (!inspectionId) {
          throw new Error('점검 ID가 유효하지 않아 클라우드 업로드에 실패했습니다.');
        }

        // 2. 이미지 안전 압축 (원본 fallback 비활성화)
        const compressedDataUrl = isPdf ? await readPdfDataUrl(file) : await compressImage(file, 1280, 0.7, { allowOriginalFallback: false });
        
        if (!compressedDataUrl || !compressedDataUrl.startsWith(isPdf ? 'data:application/pdf;' : 'data:image/')) {
          throw new Error('압축된 이미지 데이터 형식이 올바르지 않습니다.');
        }

        const compressedBytes = estimateDataUrlBytes(compressedDataUrl);

        console.log('[CLIENT_PHOTO_COMPRESSION_META]', {
          originalFileSize: file.size,
          compressedByteSize: compressedBytes,
          dataUrlLength: compressedDataUrl.length,
          mimeType: compressedDataUrl.slice(5, compressedDataUrl.indexOf(';')) || file.type
        });

        if (compressedBytes <= 0) {
          throw new Error('압축 결과 이미지 데이터가 비어 있습니다.');
        }

        if (compressedBytes > (isPdf ? PDF_MAX_BYTES + 2 : 300 * 1024)) {
          const sizeErr: any = new Error(`압축 후 사진 용량이 300KB 제한을 초과했습니다. (${(compressedBytes / 1024).toFixed(1)}KB)`);
          sizeErr.code = 'IMAGE_PAYLOAD_TOO_LARGE';
          throw sizeErr;
        }

        const imageHash = isPdf ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))).map(b => b.toString(16).padStart(2, '0')).join('') : await createImageFingerprint(compressedDataUrl);
        const stablePhotoId = `${item.id}_${imageHash}`.replace(/[\/.#$[\]]/g, '_');

        // 3. 중복 사진 등록 방지 확인
        const isDuplicate = currentPhotos.some((photo: any) => {
          const photoSrc = getPhotoDisplaySrc(photo) || '';
          return (
            photo.photoId === stablePhotoId ||
            photo.photoId === imageHash ||
            photo.imageHash === imageHash ||
            (photo.sizeBytes === compressedBytes && photoSrc.slice(0, 200) === compressedDataUrl.slice(0, 200))
          );
        });

        if (isDuplicate) {
          alert('이미 등록된 사진입니다.');
          continue;
        }

        // 4. Google Drive 업로드 API 전송
        const payload = {
          inspectionId: inspectionId || 'INSPECT_TEMP',
          itemId: item.id,
          quarter: quarter || '분기 미지정',
          workplaceName: workplaceName || '사업장 미지정',
          fileName: file.name,
          base64Image: compressedDataUrl
        };

        const res = await authorizedFetch('/api/google-drive/upload', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        });

        const responseData = await parseGoogleDriveApiResponse(res);

        if (!res.ok) {
          const detailMsg = responseData.message || responseData.detail || responseData.error || `HTTP ${res.status}`;
          const uploadError: any = new Error(detailMsg);
          uploadError.code = responseData.errorCode || responseData.error || 'GOOGLE_DRIVE_UPLOAD_FAILED';
          uploadError.httpStatus = res.status;
          uploadError.requestId = responseData.requestId;
          throw uploadError;
        }

        const gdriveMeta = responseData;

        // 5. 업로드 완료 후 Google Drive 메타데이터 등록
        uploadedList.push({
          photoId: stablePhotoId,
          id: stablePhotoId,

          provider: 'google_drive',
          ownerType: 'inspection',
          photoType: 'inspection_risk_control',

          inspectionId,
          itemId: item.id,
          checklistItemId: item.id,
          originalItemId: item.id,
          linkedItemId: item.id,

          fileName: gdriveMeta.fileName || file.name,
          driveFileId: gdriveMeta.driveFileId || gdriveMeta.fileId,
          webViewLink: gdriveMeta.webViewLink || '',
          proxyUrl: gdriveMeta.proxyUrl || `/api/google-drive/photo?fileId=${encodeURIComponent(gdriveMeta.driveFileId || gdriveMeta.fileId)}`,

          caption: '',
          imageHash,
          sizeBytes: gdriveMeta.size || compressedBytes,
          mimeType: gdriveMeta.mimeType || 'image/jpeg',
          uploadedAt: gdriveMeta.uploadedAt || new Date().toISOString(),
          uploadedBy: userId || 'inspector',
          syncStatus: 'synced'
        });

        console.log('[CHECKLIST_ITEM_PHOTO_UPLOAD_SUCCESS]', {
          itemId: item.id,
          driveFileId: gdriveMeta.driveFileId || gdriveMeta.fileId,
          fileName: gdriveMeta.fileName || file.name,
        });
      }

      // 최종 검증 및 중복 방지
      const finalPhotos = dedupeChecklistPhotos(uploadedList)
        .filter((photo: any) => {
          return (
            photo.photoType === 'inspection_risk_control' ||
            photo.ownerType === 'inspection'
          );
        });

      onPhotosChange(item.id, finalPhotos);

    } catch (err: any) {
      console.error('[CHECKLIST_PHOTO_UPLOAD_FAILED]', {
        code: err?.code || 'GOOGLE_DRIVE_UPLOAD_FAILED',
        message: err?.message,
        httpStatus: err?.httpStatus || 500,
        requestId: err?.requestId,
        itemId: item.id,
        inspectionId,
      });

      const errCode = err?.code || 'GOOGLE_DRIVE_UPLOAD_FAILED';
      let causeMsg = err?.message || '네트워크 상태와 Drive 연동 설정을 확인해 주세요.';

      if (causeMsg.includes('FUNCTION_INVOCATION_FAILED') || errCode === 'FUNCTION_INVOCATION_FAILED') {
        causeMsg = 'Google Drive 업로드 서버 함수가 비정상 종료되었습니다. 관리자가 Vercel Function Logs에서 요청 ID를 확인해야 합니다.';
      }

      alert(`Google Drive 사진 업로드에 실패했습니다.\n\n오류코드: ${errCode}\n원인: ${causeMsg}\n\n사진은 저장되지 않았습니다.\n관리자에게 문의해 주세요.`);
    } finally {
      setIsUploading(false);
      uploadingKeysRef.current.clear();
      if (fileInputRef.current) fileInputRef.current.value = '';
      if (cameraInputRef.current) cameraInputRef.current.value = '';
    }
  };

  /**
   * @function handleRemovePhoto
   * @description 등록된 특정 사진 항목을 Firestore 및 어레이 상에서 안전하게 제거합니다.
   * @param {string} photoId - 삭제 대상 사진의 고유 ID
   */
  const handleRemovePhoto = async (photoId: string) => {
    logFunctionCall('ChecklistItemMobile.handleRemovePhoto', { itemId: item.id, photoId });
    if (readOnly) return;

    if (inspectionId) {
      try {
        await deleteInspectionPhotoFromFirestore(db, inspectionId, photoId);
        console.log(`[PHOTO_DELETE_FIRESTORE] Photo ${photoId} deleted successfully from Firestore`);
      } catch (err) {
        console.warn(`[PHOTO_DELETE_FIRESTORE_FAILED] Failed to delete remote photo document ${photoId}:`, err);
      }
    }

    const updated = (item.riskControlPhotos || []).filter(p => p.photoId !== photoId);
    onPhotosChange(item.id, updated);
  };

  /**
   * @function handleCaptionChange
   * @description 특정 사진의 보조 캡션 설명을 갱신합니다.
   * @param {string} photoId - 대상 사진의 고유 ID
   * @param {string} text - 기입할 설명문 텍스트
   */
  const handleCaptionChange = (photoId: string, text: string) => {
    if (readOnly) return;
    const updated = (item.riskControlPhotos || []).map(p => {
      if (p.photoId === photoId) {
        return { ...p, caption: text };
      }
      return p;
    });
    onPhotosChange(item.id, updated);
  };

  // 접힌 상태의 미니 요약 렌더링
  if (isManualCollapsed) {
    let answerColor = 'text-slate-500 bg-slate-100 border-slate-200';
    if (item.selectedAnswer === '우수') answerColor = 'text-indigo-700 bg-indigo-50 border-indigo-200';
    else if (item.selectedAnswer === '보통') answerColor = 'text-amber-700 bg-amber-50 border-amber-200';
    else if (item.selectedAnswer === '미흡') answerColor = 'text-rose-700 bg-rose-50 border-rose-200';

    return (
      <div 
        id={`input-row-${item.id}`}
        className="p-4 bg-slate-50/70 hover:bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between gap-3 transition-all duration-300 min-h-[56px]"
      >
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <span className="font-bold text-slate-500 text-[13px] md:text-[14px] font-mono shrink-0">No.{item.displayNo ?? item.no}</span>
          <span className="text-[12px] md:text-[13px] text-slate-600 font-bold px-2 py-0.5 bg-slate-200 rounded shrink-0 hidden sm:inline">{item.subDivision}</span>
          <span className="text-[14px] md:text-[15px] font-bold text-slate-800 truncate min-w-0 flex-1">
            {item.detailDivision || item.question}
          </span>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <span className={`text-[13px] md:text-[14px] font-bold px-3.5 py-1 border rounded-full ${answerColor}`}>
            {item.selectedAnswer}
          </span>
          {displayPhotos.length > 0 && (
            <span className="inline-flex items-center gap-0.5 text-[12px] md:text-[13px] text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-200 font-bold">
              📷 {displayPhotos.length}
            </span>
          )}
          <button
            type="button"
            onClick={() => setIsManualCollapsed(false)}
            className="p-2 text-slate-500 hover:text-slate-800 hover:bg-slate-200 rounded-lg transition-all"
            title="상세 펼치기"
          >
            <ChevronDown className="w-5 h-5" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      id={`input-row-${item.id}`}
      className={`p-6 rounded-2xl border transition-all duration-300 shadow-3xs space-y-5 relative ${cardHighlightStyle}`}
    >
      {/* 1. 분류 헤더 및 접기 트리거 */}
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1.5">
          <div className="flex items-center flex-wrap gap-2 text-[12px] md:text-[13px] font-bold text-slate-500 uppercase tracking-wider font-mono">
            <span>No.{item.displayNo ?? item.no}</span>
            <span className="text-slate-300">|</span>
            <span className="text-slate-600 font-bold">{item.division}</span>
            <span className="text-slate-300">&gt;</span>
            <span className="text-indigo-700 bg-indigo-50 px-2.5 py-0.5 rounded border border-indigo-150 font-bold">{item.subDivision}</span>
          </div>
          <h4 className="text-[16px] sm:text-[18px] font-bold text-slate-900 tracking-tight leading-normal pl-0.5">
            {item.detailDivision || item.question}
          </h4>
        </div>

        {isCompleted && (
          <button
            type="button"
            onClick={() => setIsManualCollapsed(true)}
            className="p-2 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition-all"
            title="간략히 접기"
          >
            <ChevronUp className="w-5 h-5" />
          </button>
        )}
      </div>

      {/* 2. 상세 평가 기준 가이드라인 */}
      <div className="bg-slate-50/80 p-4 rounded-xl border border-dashed border-slate-250 text-[14px] md:text-[15px] text-slate-600 leading-relaxed font-semibold pl-4">
        <span className="text-[12px] md:text-[13px] text-slate-400 font-extrabold block mb-1">📋 점검 평가기준</span>
        {item.criteria}
      </div>

      {/* 3. 모바일 터치 대응 고밀도 평가 단추 (우수/보통/미흡) */}
      <div className="space-y-2.5 pt-1">
        <label className="text-[14px] md:text-[15px] font-bold text-slate-700 block pl-0.5">⭐ 평가 결과 선택</label>
        <div className="grid grid-cols-3 gap-3">
          {(['우수', '보통', '미흡'] as const).map(ans => {
            const isSelected = item.selectedAnswer === ans;
            const score = item.scoreOptions[ans];
            
            let btnStyle = '';
            if (ans === '우수') {
              btnStyle = isSelected
                ? 'bg-indigo-700 text-white border-indigo-700 ring-4 ring-indigo-100 font-bold shadow-md'
                : 'bg-indigo-55/10 text-indigo-700 border-indigo-200 hover:bg-indigo-100/50';
            } else if (ans === '보통') {
              btnStyle = isSelected
                ? 'bg-amber-600 text-white border-amber-600 ring-4 ring-amber-100 font-bold shadow-md'
                : 'bg-amber-55/10 text-amber-700 border-amber-200 hover:bg-amber-100/50';
            } else {
              btnStyle = isSelected
                ? 'bg-rose-600 text-white border-rose-600 ring-4 ring-rose-100 font-bold shadow-md'
                : 'bg-rose-55/10 text-rose-700 border-rose-200 hover:bg-rose-100/50';
            }

            return (
              <button
                id={`btn-form-check-${item.id}-${ans}`}
                key={ans}
                type="button"
                onClick={() => !readOnly && handleSelectAnswer(ans)}
                className={`py-3.5 px-2 border rounded-xl transition-all flex flex-col items-center justify-center gap-1 select-none h-14 ${
                  readOnly ? 'cursor-not-allowed opacity-65' : 'cursor-pointer'
                } ${btnStyle}`}
              >
                <span className="text-[15px] md:text-[16px] tracking-wide font-bold">{ans}</span>
                <span className="text-[11px] md:text-[12px] opacity-90 font-mono font-semibold">{score}점</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 4. 주관식 의견 및 시정 요구사항 모바일 입력 최적화 */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-1.5">
        
        {/* 지적/평가의견 */}
        <div className="space-y-2">
          <div className="flex items-center justify-between pl-0.5">
            <label className="text-[14px] md:text-[15px] font-bold text-slate-700 flex items-center gap-1">
              <span>✍️ 지적/평가의견 (Audit Opinion)</span>
            </label>
            <span className="text-[12px] md:text-[13px] text-slate-500 font-bold font-mono">
              {item.comment ? `${item.comment.length}자` : '미입력'}
            </span>
          </div>
          <textarea
            placeholder="동작 상태, 노후화, 보완이 필요한 구체적 현장 의견을 적어주십시오."
            value={item.comment || ''}
            onChange={(e) => onCommentChange(item.id, e.target.value)}
            rows={3}
            disabled={readOnly}
            className={`w-full bg-slate-50 p-3.5 border border-slate-200 rounded-xl text-[15px] md:text-[16px] font-semibold text-slate-800 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-100 focus:border-indigo-500 shadow-3xs transition-all leading-relaxed ${
              readOnly ? 'opacity-75 cursor-not-allowed' : ''
            }`}
          />
          <VoiceInputButton
            value={item.comment || ''}
            onChange={(newValue) => onCommentChange(item.id, newValue)}
            sessionId={`${inspectionId || 'temp'}_${item.id}_comment`}
            inspectionId={inspectionId}
            itemId={item.id}
            disabled={readOnly}
          />
        </div>

        {/* 현장 개선요구사항 */}
        <div className="space-y-2">
          {(() => {
            const normEval = normalizeChecklistEvaluation(item.selectedAnswer);
            const reqText = (item.requirement || '').trim();
            const hasReq = hasActionRequiredText(reqText);
            const isTarget = shouldCreateImprovementRequest(item);

            return (
              <>
                <div className="flex items-center justify-between pl-0.5 flex-wrap gap-1">
                  <label className="text-[14px] md:text-[15px] font-bold text-indigo-800 flex items-center gap-1.5">
                    <span>⚠️ 현장 개선요구사항 (Action Required)</span>
                    {isTarget ? (
                      <span className="px-2 py-0.5 bg-amber-100 text-amber-900 border border-amber-300 rounded-md text-[11px] font-extrabold shadow-2xs">
                        개선요청 대상
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 bg-slate-100 text-slate-500 border border-slate-200 rounded-md text-[11px] font-medium">
                        개선요청 대상 아님
                      </span>
                    )}
                  </label>
                  <span className="text-[12px] md:text-[13px] text-slate-500 font-bold font-mono">
                    {item.requirement ? `${item.requirement.length}자` : '미입력'}
                  </span>
                </div>

                {normEval === 'normal' && (
                  <p className={`text-[12px] font-semibold px-2.5 py-1.5 rounded-lg border transition-colors ${
                    hasReq 
                      ? 'bg-amber-50 text-amber-800 border-amber-200' 
                      : 'bg-slate-50 text-slate-500 border-slate-200'
                  }`}>
                    {hasReq 
                      ? '💡 보통 판정이라도 현장개선요구사항이 입력되어 개선요청서가 자동 생성됩니다.' 
                      : 'ℹ️ 보통 판정 시 현장개선요구사항이 비어 있으면 개선요청서가 생성되지 않습니다.'}
                  </p>
                )}
              </>
            );
          })()}
          <textarea
            ref={requirementInputRef}
            placeholder="미흡 사항 또는 보통 평가 시 보완이 필요한 현장 개선 이행 가이드 지시 사항을 기입하십시오."
            value={item.requirement || ''}
            onChange={(e) => onRequirementChange(item.id, e.target.value)}
            rows={3}
            disabled={readOnly}
            className={`w-full bg-slate-50 p-3.5 border border-slate-200 rounded-xl text-[15px] md:text-[16px] font-bold text-indigo-950 placeholder:font-normal placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-100 focus:border-indigo-500 shadow-3xs transition-all leading-relaxed ${
              readOnly ? 'opacity-75 cursor-not-allowed font-semibold' : ''
            }`}
          />
          <VoiceInputButton
            value={item.requirement || ''}
            onChange={(newValue) => onRequirementChange(item.id, newValue)}
            sessionId={`${inspectionId || 'temp'}_${item.id}_requirement`}
            inspectionId={inspectionId}
            itemId={item.id}
            disabled={readOnly}
          />
        </div>
      </div>

      {/* 5. 현장사진 첨부 영역 (모든 평가문항 공통 적용) */}
      <div className="pt-4 border-t border-slate-100 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <label className="text-[14px] md:text-[15px] font-extrabold text-indigo-900 flex items-center gap-1.5">
              <ImageIcon className="w-4 h-4 text-indigo-600" />
              <span>현장 사진·PDF 첨부 ({displayPhotos.length}/10)</span>
            </label>
            <span className="text-[11px] md:text-[12px] text-slate-500 block font-bold leading-normal">
              사진을 업로드하면 해당 평가문항에 저장됩니다.
            </span>
          </div>
          
          {/* 업로드 액션 버튼 트리거 */}
          {!readOnly && (
            <div className="flex items-center gap-2">
              {isUploading ? (
                <div className="flex items-center gap-2 py-2 px-4 bg-slate-100 border border-slate-200 text-slate-500 rounded-xl animate-pulse min-h-[44px]">
                  <span className="w-4 h-4 border-2 border-slate-300 border-t-indigo-600 rounded-full animate-spin"></span>
                  <span className="text-[12px] font-bold">드라이브 전송 중...</span>
                </div>
              ) : (
                <>
                  {/* 일반 파일 선택 */}
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="py-2.5 px-4 bg-slate-100 hover:bg-slate-200 border border-slate-250 text-slate-700 text-[13px] md:text-[14px] font-bold rounded-xl flex items-center gap-1.5 transition-all shadow-3xs cursor-pointer min-h-[44px]"
                    title="갤러리에서 선택"
                  >
                    <ImageIcon className="w-4 h-4 text-slate-600" />
                    <span>사진·PDF 선택</span>
                  </button>
                  
                  {/* 모바일 직접 카메라 활성화 */}
                  <button
                    type="button"
                    onClick={() => cameraInputRef.current?.click()}
                    className="py-2.5 px-4.5 bg-indigo-600 hover:bg-indigo-700 text-white text-[13px] md:text-[14px] font-bold rounded-xl flex items-center gap-1.5 shadow-md transition-all cursor-pointer min-h-[44px]"
                    title="카메라 바로 촬영"
                  >
                    <Camera className="w-4 h-4" />
                    <span>촬영하기</span>
                  </button>
                </>
              )}

              <input
                ref={fileInputRef}
                type="file"
                accept={EVIDENCE_ACCEPT}
                multiple
                className="hidden"
                onChange={handlePhotoUpload}
                disabled={isUploading}
              />
              <input
                ref={cameraInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                capture="environment"
                className="hidden"
                onChange={handlePhotoUpload}
                disabled={isUploading}
              />
            </div>
          )}
        </div>

        {/* 사진 첨부 권장 경고문 (미흡인데 한 장도 없는 경우) */}
        {isPoorAndNoPhoto && (
          <div className="flex items-center gap-1.5 p-2.5 bg-rose-50 border border-rose-100 rounded-xl text-[11px] md:text-[12px] text-rose-700 font-bold animate-pulse">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>위험요인 확인 및 개선조치 연동을 위해 현장사진 첨부를 강력 권장합니다.</span>
          </div>
        )}

        {/* 사진 미리보기 그리드 및 설명글(Caption) 입력창 */}
        {displayPhotos.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
            {displayPhotos.map((photo, pIdx) => (
              <div key={photo.photoId || photo.id} className="bg-slate-50 p-3 rounded-xl border border-slate-200 space-y-2.5 relative shadow-3xs">
                
                {/* 미리보기 이미지 썸네일 */}
                <div className="w-full h-36 rounded-lg bg-slate-900 overflow-hidden relative group">
                  <PhotoImage
                    photo={photo}
                    alt={photo.fileName}
                    className="w-full h-full object-cover"
                  />
                  
                  {/* 확대 버튼 */}
                  <button
                    type="button"
                    onClick={() => setActiveZoomPhoto({ photo, caption: photo.caption })}
                    className="absolute bottom-2 right-2 p-1.5 bg-slate-900/70 text-white rounded-lg hover:bg-slate-950 transition-all shadow-md flex items-center justify-center cursor-pointer"
                    title="큰 이미지로 확대"
                  >
                    <ZoomIn className="w-4 h-4" />
                  </button>

                  {/* 삭제 버튼 - 우측 상단에 배치 */}
                  {!readOnly && (
                    <button
                      type="button"
                      onClick={() => handleRemovePhoto(photo.photoId)}
                      className="absolute top-2 right-2 p-1.5 bg-rose-600/90 text-white rounded-lg hover:bg-rose-700 transition-all shadow-md flex items-center justify-center cursor-pointer z-10"
                      title="사진 삭제"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}

                  {/* 사진 순번 배지 */}
                  <span className="absolute top-2 left-2 px-2 py-0.5 bg-black/60 text-white text-[10px] font-black rounded font-mono">
                    {pIdx + 1}
                  </span>
                </div>

                {/* 캡션 설명 기입란 */}
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    placeholder={readOnly ? "사진 설명이 없습니다." : "예: 시설 상태 상세 설명 기입"}
                    value={photo.caption || ''}
                    onChange={(e) => handleCaptionChange(photo.photoId, e.target.value)}
                    disabled={readOnly}
                    className={`flex-1 text-[12px] bg-white border border-slate-200 px-3 py-1.5 rounded-lg focus:outline-none focus:border-indigo-500 font-semibold ${
                      readOnly ? 'bg-slate-100/60 text-slate-500 cursor-not-allowed border-dashed' : ''
                    }`}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 이미지 확대보기 모달 */}
      {activeZoomPhoto && (
        <div className="fixed inset-0 z-[999] bg-black/90 flex flex-col items-center justify-center p-4">
          <div className="absolute top-4 right-4 flex items-center gap-2">
            <button
              onClick={() => setActiveZoomPhoto(null)}
              className="p-2 bg-slate-850 text-white hover:bg-slate-700 rounded-full transition-all shadow-md cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          
          <div className="max-w-3xl max-h-[75vh] overflow-hidden rounded-xl bg-slate-900 border border-slate-800 shadow-2xl">
            <PhotoImage
              photo={activeZoomPhoto.photo}
              alt="Zoomed"
              className="max-w-full max-h-[75vh] object-contain mx-auto"
            />
          </div>

          {activeZoomPhoto.caption && (
            <p className="mt-4 text-center text-sm font-semibold text-slate-200 bg-slate-900/80 px-4 py-2 rounded-xl max-w-xl leading-relaxed border border-slate-800">
              {activeZoomPhoto.caption}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
