/**
 * @file AccidentFormModal.tsx
 * @description 재해사고 이력의 등록 및 수정을 처리하는 대화형 입력 폼 모달 컴포넌트입니다.
 *              PC 2열 및 모바일 1열 배치를 충실히 준수하며, 상해부위 누적 리스트 추가기능,
 *              상해 분류 다중 체크박스 및 도움말 말풍선, 임시저장(Draft)과 정밀 필수값 검증 등록 기능을 탑재합니다.
 */

import { authorizedFetch } from '../../utils/authorizedFetch';
import React, { useState, useEffect, useRef } from 'react';
import { AccidentRecord, InjuryBodyPart, AccidentScenePhoto } from '../../types';
import { logFunctionCall, logEvent } from '../../utils/logger';
import { getAuth, signInAnonymously } from 'firebase/auth';
import { 
  VICTIM_TYPES, 
  INJURY_BODY_PARTS, 
  SIDE_TYPES, 
  INJURY_CLASSIFICATIONS, 
  INJURY_CLASSIFICATION_LABELS,
  ACCIDENT_TYPES, 
  STATUS_TYPES,
  SIDE_LABELS,
  MAX_ACCIDENT_PHOTO_COUNT,
  ALLOWED_IMAGE_TYPES
} from './AccidentConfig';
import { X, ShieldAlert, Save, Plus, Trash2, HelpCircle, Camera, Image as ImageIcon, Loader2, ZoomIn, KeyRound } from 'lucide-react';
import { db, loadAdminAccountDirectly, isLinkedAdminFirebaseUser, syncUserProfile, ensureAccidentCloudWriteReady } from '../../utils/firebase';
import { useFirebase } from '../FirebaseProvider';
import { collection, doc } from 'firebase/firestore';
import PhotoImage from '../PhotoImage';
import { compressImage } from '../../utils/imageCompressor';
import { isPdfFile, readPdfDataUrl, PDF_MAX_BYTES, EVIDENCE_ACCEPT } from '../../utils/evidenceAttachments';
import { createImageFingerprint, getPhotoDisplaySrc } from '../../utils/photoUtils';
import { canWriteAccidentRecord, isUserAdmin, isSiteWriterRole, isWorkplaceUser } from '../../utils/authHelper';
import { getCanonicalWorkplaceId } from '../../utils/correctiveActionUtils';
import { AccidentApprovalSection } from './AccidentApprovalSection';
import { initAccidentApproval } from '../../utils/accidentApproval';
import { AccidentApprovalData } from '../../types';
import { normalizeDateInputValue } from '../../utils/accidentService';

interface AccidentFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (record: AccidentRecord) => Promise<void>;
  editingRecord: AccidentRecord | null;
  workplaces: any[];
  currentUserId: string;
  currentUserRole: string;
  userWorkplaceId?: string;
  currentUser: any;
  onAdminReauth: () => Promise<any>;
}

/**
 * 재해사고 등록 및 편집을 담당하는 모달 및 폼 제어기
 * @function AccidentFormModal
 * @param {AccidentFormModalProps} props - 컴포넌트 props
 */
export const AccidentFormModal: React.FC<AccidentFormModalProps> = ({
  isOpen,
  onClose,
  onSave,
  editingRecord,
  workplaces,
  currentUserId,
  currentUserRole,
  userWorkplaceId,
  currentUser,
  onAdminReauth
}) => {
  logFunctionCall('AccidentFormModal.render', { isOpen, isEditing: !!editingRecord });

  const { signInWithGoogle } = useFirebase();
  const [showReauthModal, setShowReauthModal] = useState(false);
  const [reauthError, setReauthError] = useState<string | null>(null);
  const [isReauthorizing, setIsReauthorizing] = useState(false);

  // 1. 핵심 폼 상태 정의
  const [siteId, setSiteId] = useState('');
  const [victimType, setVictimType] = useState<'employee' | 'daily_worker' | 'mt_transport_operator' | 'contractor_employee'>('employee');
  const [victimName, setVictimName] = useState('');
  const [victimDepartment, setVictimDepartment] = useState('');
  const [victimPosition, setVictimPosition] = useState('');
  const [victimBirthdate, setVictimBirthdate] = useState('');
  const [victimHireDate, setVictimHireDate] = useState('');

  const [accidentDate, setAccidentDate] = useState(new Date().toISOString().split('T')[0]);
  const [accidentTime, setAccidentTime] = useState('10:00');
  const [accidentLocation, setAccidentLocation] = useState('');
  const [seriousAccidentStatus, setSeriousAccidentStatus] = useState<'yes' | 'no'>('no');
  const [absenceType, setAbsenceType] = useState<'none' | 'lost_time' | 'lost_time_30_plus' | 'fatal' | 'under_review'>('none');
  const [lostWorkDays, setLostWorkDays] = useState<number | ''>('');

  // 상해부위 동적 누적 구조
  const [injuryBodyParts, setInjuryBodyParts] = useState<InjuryBodyPart[]>([]);
  const [currentPart, setCurrentPart] = useState('손가락');
  const [currentSide, setCurrentSide] = useState<'none' | 'left' | 'right' | 'both'>('none');
  const [currentDetail, setCurrentDetail] = useState('');

  // 상해 분류 다중 선택
  const [injuryClassifications, setInjuryClassifications] = useState<string[]>([]);
  const [injuryClassificationOther, setInjuryClassificationOther] = useState('');

  // 재해 형태
  const [primaryAccidentType, setPrimaryAccidentType] = useState('caught_in_between');
  const [secondaryAccidentTypes, setSecondaryAccidentTypes] = useState<string[]>([]);
  const [accidentTypeOther, setAccidentTypeOther] = useState('');
  const [harmAgent, setHarmAgent] = useState('');
  const [rootAgent, setRootAgent] = useState('');

  const [accidentDescription, setAccidentDescription] = useState('');
  const [recurrencePreventionMeasures, setRecurrencePreventionMeasures] = useState('');
  const [status, setStatus] = useState<'draft' | 'registered' | 'under_review' | 'closed'>('registered');
  const [approval, setApproval] = useState<AccidentApprovalData | undefined>(undefined);

  // 벨리데이션 에러 메시지 보드
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);

  // 1.5 재해현장 사진 기능 관련 신규 상태 및 참조
  const [accidentId, setAccidentId] = useState('');
  const [accidentScenePhotos, setAccidentScenePhotos] = useState<AccidentScenePhoto[]>([]);
  const [isPhotoUploading, setIsPhotoUploading] = useState(false);
  const [photoUploadStatuses, setPhotoUploadStatuses] = useState<Record<string, { status: string; progress?: number; error?: string }>>({});
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});
  const [activePhotoIndex, setActivePhotoIndex] = useState<number | null>(null);
  const uploadingKeysRef = useRef<Set<string>>(new Set());
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const accidentIdRef = useRef<string | null>(null);

  // 2. 편집 레코드가 유입되거나 모달이 새로 열렸을 시 상태 초기화 바인딩
  useEffect(() => {
    if (isOpen) {
      setErrors({});
      if (editingRecord) {
        logFunctionCall('AccidentFormModal.initializeEditForm', { recordId: editingRecord.id });
        accidentIdRef.current = editingRecord.id;
        setAccidentId(editingRecord.id);
        setAccidentScenePhotos(editingRecord.accidentScenePhotos || []);
        setSiteId(editingRecord.siteId || '');
        setVictimType(editingRecord.victimType || 'employee');
        setVictimName(editingRecord.victimName || '');
        setVictimDepartment(editingRecord.victimDepartment || '');
        setVictimPosition(editingRecord.victimPosition || '');
        setVictimBirthdate(editingRecord.victimBirthdate || '');
        const normHireDate = normalizeDateInputValue(
          editingRecord.hireDate
          ?? editingRecord.victimHireDate
          ?? (editingRecord as any).employmentDate
          ?? (editingRecord as any).joinDate
          ?? (editingRecord as any).entryDate
          ?? ""
        );
        setVictimHireDate(normHireDate);
        setAccidentDate(editingRecord.accidentDate || '');
        setAccidentTime(editingRecord.accidentTime || '');
        setAccidentLocation(editingRecord.accidentLocation || '');
        setSeriousAccidentStatus(editingRecord.seriousAccidentStatus || 'no');
        setAbsenceType(editingRecord.absenceType || 'none');
        setLostWorkDays(editingRecord.lostWorkDays !== undefined ? editingRecord.lostWorkDays : '');
        setInjuryBodyParts(editingRecord.injuryBodyParts || []);
        setInjuryClassifications(editingRecord.injuryClassifications || []);
        setInjuryClassificationOther(editingRecord.injuryClassificationOther || '');
        setPrimaryAccidentType(editingRecord.primaryAccidentType || 'caught_in_between');
        setSecondaryAccidentTypes(editingRecord.secondaryAccidentTypes || []);
        setAccidentTypeOther(editingRecord.accidentTypeOther || '');
        setHarmAgent(editingRecord.harmfulObject || (editingRecord as any).harmAgent || '');
        setRootAgent(editingRecord.causalObject || (editingRecord as any).rootAgent || '');
        setAccidentDescription(editingRecord.accidentDescription || '');
        setRecurrencePreventionMeasures(editingRecord.recurrencePreventionMeasures || '');
        setStatus(editingRecord.status || 'registered');
        setApproval(editingRecord.approval);
      } else {
        logFunctionCall('AccidentFormModal.initializeNewForm');
        if (!accidentIdRef.current) {
          accidentIdRef.current = doc(collection(db, 'accident_records')).id;
        }
        setAccidentId(accidentIdRef.current);
        setAccidentScenePhotos([]);
        // 신규 작성 시, 사업장 디폴트 배정 (사용자 소속 사업장이 있다면 고정, 없으면 첫번째 사업장)
        const userCanonicalId = getCanonicalWorkplaceId(currentUser || { id: currentUserId, role: currentUserRole, workplaceId: userWorkplaceId, siteId: userWorkplaceId });
        const matchedWp = workplaces.find(w => getCanonicalWorkplaceId(w) === userCanonicalId);
        const defaultSite = matchedWp?.id || userWorkplaceId || (workplaces.length > 0 ? workplaces[0].id : '');
        setSiteId(defaultSite);
        setVictimType('employee');
        setVictimName('');
        setVictimDepartment('');
        setVictimPosition('');
        setVictimBirthdate('');
        setVictimHireDate('');
        setAccidentDate(new Date().toISOString().split('T')[0]);
        setAccidentTime('10:00');
        setAccidentLocation('');
        setSeriousAccidentStatus('no');
        setAbsenceType('none');
        setLostWorkDays('');
        setInjuryBodyParts([]);
        setCurrentPart('손가락');
        setCurrentSide('none');
        setCurrentDetail('');
        setInjuryClassifications([]);
        setInjuryClassificationOther('');
        setPrimaryAccidentType('caught_in_between');
        setSecondaryAccidentTypes([]);
        setAccidentTypeOther('');
        setHarmAgent('');
        setRootAgent('');
        setAccidentDescription('');
        setRecurrencePreventionMeasures('');
        setStatus('registered');
        const initialApproval = initAccidentApproval(defaultSite, currentUser);
        setApproval(initialApproval);
      }
    } else {
      // 모달이 닫히면 신규 ID 레퍼런스 초기화
      accidentIdRef.current = null;
    }
  }, [isOpen, editingRecord, userWorkplaceId, workplaces]);

  // 신규 작성 또는 결재 데이터가 실제로 없는 레거시 문서에서만 결재선을 초기화합니다.
  // 기존 문서를 편집할 때 draft라는 이유만으로 로그인 세션의 로컬 사용자 캐시로 결재선을 재생성하지 않습니다.
  // 이 재생성이 관리자/사업장 계정 간 결재선 불일치의 직접 원인이었습니다.
  useEffect(() => {
    if (!isOpen || !siteId) return;

    // 기존 문서에 저장 결재선이 있으면 어떤 세션에서도 절대 재생성하지 않습니다.
    if (editingRecord?.approval) return;

    const accidentRecordSnapshot = {
      seriousAccidentStatus,
      absenceType,
      severity: (seriousAccidentStatus === 'yes' || absenceType === 'fatal' || absenceType === 'lost_time_30_plus') ? 'serious' : 'minor'
    };
    const updatedApproval = initAccidentApproval(siteId, currentUser, accidentRecordSnapshot as any);
    setApproval(updatedApproval);
  }, [siteId, seriousAccidentStatus, absenceType, isOpen, editingRecord?.id]);

  /**
   * 미리보기 Object URL 메모리 누수 방지 및 업로드 트레이스 정보 전방위 청소 처리
   * @description 모달 창이 닫히거나 컴포넌트가 unmount될 때 호출되어 잔류 리소스를 반환합니다.
   */
  useEffect(() => {
    return () => {
      logFunctionCall('AccidentFormModal.cleanupObjectURLs');
      Object.values(previewUrls).forEach(val => {
        const url = val as string;
        if (url && url.startsWith('blob:')) {
          try {
            URL.revokeObjectURL(url);
          } catch (e) {
            console.error('[CLEANUP_BLOB_ERR] Failed to revoke object URL', e);
          }
        }
      });
      setPreviewUrls({});
      setPhotoUploadStatuses({});
      uploadingKeysRef.current.clear();
    };
  }, [isOpen]);

  /**
   * 재해사고 발생 현장 사진 파일이 선택되거나 촬영되었을 때, 다중 이미지 업로드 및 압축 흐름을 제어합니다.
   * @function handlePhotoUpload
   * @param {React.ChangeEvent<HTMLInputElement>} e - 파일 선택 이벤트 객체
   * @returns {Promise<void>}
   */
  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    logFunctionCall('AccidentFormModal.handlePhotoUpload', { siteId, accidentId });
    
    // 1. 권한 사전 검사
    const targetCanonicalWpId = getCanonicalWorkplaceId(siteId);
    const userCanonicalWpId = getCanonicalWorkplaceId(currentUser) || getCanonicalWorkplaceId({
      id: currentUserId,
      role: currentUserRole,
      workplaceId: userWorkplaceId,
      siteId: userWorkplaceId
    });

    const userSession = {
      ...(currentUser || {}),
      id: currentUser?.id || currentUserId,
      role: currentUser?.role || currentUserRole,
      canonicalWorkplaceId: userCanonicalWpId,
      workplaceId: currentUser?.workplaceId || (userCanonicalWpId ? (/^\d+$/.test(userCanonicalWpId) ? `W${userCanonicalWpId.padStart(2, '0')}` : userCanonicalWpId) : userWorkplaceId),
      siteId: currentUser?.siteId || (userCanonicalWpId ? (/^\d+$/.test(userCanonicalWpId) ? `W${userCanonicalWpId.padStart(2, '0')}` : userCanonicalWpId) : userWorkplaceId),
      siteName: currentUser?.siteName || currentUser?.workplaceName
    };

    const isAdmin = isUserAdmin(userSession);
    const isWorkplaceUserRole = isWorkplaceUser(userSession);
    const canCreateAccident = canWriteAccidentRecord(userSession, siteId);
    const canUploadAccidentPhoto = canCreateAccident;

    // 개발환경 디버그 출력
    if (Boolean((import.meta as any).env?.DEV)) {
      console.table({
        userId: userSession.id,
        role: userSession.role,
        userCanonicalWorkplaceId: userCanonicalWpId,
        targetCanonicalWorkplaceId: targetCanonicalWpId,
        isAdmin,
        isWorkplaceUser: isWorkplaceUserRole,
        canCreateAccident,
        canUploadAccidentPhoto
      });
    }

    if (!canUploadAccidentPhoto) {
      console.warn('[ACCIDENT_PHOTO_UPLOAD_PERMISSION_DENIED]', {
        userId: userSession.id,
        userCanonicalWorkplaceId: userCanonicalWpId,
        targetCanonicalWorkplaceId: targetCanonicalWpId,
        workplaceScopeMismatch: userCanonicalWpId !== targetCanonicalWpId,
        siteId
      });
      alert('해당 사업장의 사고 기록 및 사진 등록 권한이 없거나 차단되었습니다.');
      return;
    }

    const files = e.target.files;
    if (!files || files.length === 0) return;

    // 2. 최대 등록 수량(10장) 검증
    const currentCount = accidentScenePhotos.filter(p => !p.isDeleted).length;
    if (currentCount >= MAX_ACCIDENT_PHOTO_COUNT) {
      alert(`재해현장 사진은 최대 ${MAX_ACCIDENT_PHOTO_COUNT}장까지만 등록 가능합니다.`);
      return;
    }

    const availableSlots = MAX_ACCIDENT_PHOTO_COUNT - currentCount;
    const filesToProcess = Array.from(files).slice(0, availableSlots) as File[];

    if (files.length > availableSlots) {
      alert(`최대 등록 가능한 수량(${MAX_ACCIDENT_PHOTO_COUNT}장)을 초과하여, 앞선 ${availableSlots}개의 파일만 업로드 공정에 진입합니다.`);
    }

    setIsPhotoUploading(true);

    try {
      const auth = getAuth();
      const token = await auth.currentUser?.getIdToken();

      for (const file of filesToProcess) {
        logEvent('ACCIDENT_PHOTO_COMPRESS_START', `Processing file: ${file.name}`);

        // 3. 파일 형식 및 용량 한계 검증
        const isPdf = isPdfFile(file);
        if (!isPdf && !ALLOWED_IMAGE_TYPES.includes(file.type)) {
          alert(`허용되지 않는 파일 형식입니다. (지원 형식: JPG, PNG, WEBP, PDF) | 파일명: ${file.name}`);
          continue;
        }

        const MAX_FILE_SIZE_BYTES = isPdf ? PDF_MAX_BYTES : 15 * 1024 * 1024; // 15MB
        if (file.size > MAX_FILE_SIZE_BYTES) {
          alert(`단일 첨부파일 최대 크기(${isPdf ? '3MB' : '15MB'})를 초과하였습니다. | 파일명: ${file.name} (${(file.size / 1024 / 1024).toFixed(1)}MB)`);
          continue;
        }

        const uploadKey = `${accidentId}_${file.name}_${file.size}_${file.lastModified}`;

        // 중복 업로드 방지
        if (uploadingKeysRef.current.has(uploadKey)) {
          console.warn('[DUPLICATE_ACCIDENT_UPLOAD_BLOCKED]', uploadKey);
          continue;
        }
        uploadingKeysRef.current.add(uploadKey);

        // 업로드 진행상태 기입 (압축 중)
        setPhotoUploadStatuses(prev => ({
          ...prev,
          [uploadKey]: { status: 'compressing' }
        }));

        // 4. 고성능 압축 유틸리티 적용
        let compressedDataUrl = '';
        try {
          compressedDataUrl = isPdf ? await readPdfDataUrl(file) : await compressImage(file, 1280, 0.7, { allowOriginalFallback: false });
          const base64Part = compressedDataUrl.includes(',') ? compressedDataUrl.split(',')[1] : compressedDataUrl;
          const compressedBytes = Math.floor(base64Part.length * 0.75);

          console.log('[ACCIDENT_PHOTO_COMPRESSION_META]', {
            originalFileSize: file.size,
            compressedByteSize: compressedBytes,
            dataUrlLength: compressedDataUrl.length,
            mimeType: file.type || 'image/jpeg'
          });

          if (compressedBytes > (isPdf ? PDF_MAX_BYTES + 2 : 300 * 1024)) {
            throw new Error(`압축된 사진 용량이 300KB 제한을 초과했습니다. (${(compressedBytes / 1024).toFixed(1)}KB)`);
          }
        } catch (compressErr: any) {
          console.error('[PHOTO_COMPRESS_FAILED]', compressErr);
          setPhotoUploadStatuses(prev => ({
            ...prev,
            [uploadKey]: { status: 'failed', error: compressErr?.message || '이미지 압축에 실패했습니다.' }
          }));
          uploadingKeysRef.current.delete(uploadKey);
          continue;
        }

        // 임시 미리보기 ObjectURL 생성
        const localPreviewUrl = URL.createObjectURL(file);
        setPreviewUrls(prev => ({
          ...prev,
          [uploadKey]: localPreviewUrl
        }));

        // 업로드 진행상태 기입 (업로드 중)
        setPhotoUploadStatuses(prev => ({
          ...prev,
          [uploadKey]: { status: 'uploading', progress: 50 }
        }));

        // 구글 드라이브 폴더 체계용 파라미터 구성
        const currentYear = new Date().getFullYear();
        const currentMonth = new Date().getMonth() + 1;
        const currentQuarterStr = `${currentYear}-${Math.ceil(currentMonth / 3)}분기`;
        const workplaceNameSnapshot = workplaces.find(wp => wp.id === siteId)?.name || '기타사업장';

        logEvent('ACCIDENT_PHOTO_DRIVE_UPLOAD_START', `Uploading to Google Drive: ${file.name}`);

        // 5. Google Drive 업로드 API 전송
        try {
          const res = await authorizedFetch('/api/google-drive/upload', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': token ? `Bearer ${token}` : ''
            },
            body: JSON.stringify({
              inspectionId: accidentId,
              itemId: 'accident_scene',
              quarter: currentQuarterStr,
              workplaceName: workplaceNameSnapshot,
              fileName: file.name,
              base64Image: compressedDataUrl
            })
          });

          const resRawText = await res.text();
          let driveMeta: any = {};
          try {
            driveMeta = JSON.parse(resRawText);
          } catch {
            driveMeta = { message: resRawText.slice(0, 500) };
          }

          if (!res.ok) {
            const cause = driveMeta.message || driveMeta.error || driveMeta.detail || `HTTP ${res.status}`;
            throw new Error(`Google Drive 업로드 실패: ${cause}`);
          }

          const fileIdVal = driveMeta.driveFileId || driveMeta.fileId;
          if (!fileIdVal) {
            throw new Error('드라이브 파일 ID가 정상적으로 반환되지 않았습니다.');
          }

          logEvent('ACCIDENT_PHOTO_DRIVE_UPLOAD_SUCCESS', `Uploaded driveFileId: ${driveMeta.driveFileId}`);

          // 6. 메타데이터 객체 생성 및 상태 기입
          const newPhotoId = doc(collection(db, 'temp_id')).id;
          const newPhoto: AccidentScenePhoto = {
            id: newPhotoId,
            accidentId: accidentId,
            siteId: siteId,
            category: 'accident_scene',
            driveFileId: fileIdVal,
            ...(driveMeta.proxyUrl ? { proxyUrl: driveMeta.proxyUrl } : {}),
            fileName: driveMeta.fileName || file.name,
            mimeType: driveMeta.mimeType || file.type,
            fileSize: driveMeta.size || file.size,
            uploadedAt: new Date().toISOString(),
            uploadedByUid: auth.currentUser?.uid || currentUserId,
            uploadedByNameSnapshot: auth.currentUser?.displayName || auth.currentUser?.email || '점검자'
          };

          setAccidentScenePhotos(prev => [...prev, newPhoto]);
          setPhotoUploadStatuses(prev => ({
            ...prev,
            [uploadKey]: { status: 'uploaded' }
          }));

        } catch (uploadErr: any) {
          console.error('[PHOTO_DRIVE_UPLOAD_FAILED]', uploadErr);
          setPhotoUploadStatuses(prev => ({
            ...prev,
            [uploadKey]: { status: 'failed', error: uploadErr.message || '업로드 오류 발생' }
          }));
          uploadingKeysRef.current.delete(uploadKey);
          alert(`[업로드 실패] 파일명: ${file.name}\n사유: ${uploadErr.message || '네트워크 연결 오류'}`);
        }
      }
    } catch (gerr: any) {
      console.error('[ACCIDENT_PHOTO_PROCESS_ERR]', gerr);
    } finally {
      setIsPhotoUploading(false);
      // 파일 인풋 폼 리셋을 유도하기 위해 target value를 초기화
      if (e.target) e.target.value = '';
    }
  };

  /**
   * 업로드 완료되었거나 등록 예정인 재해현장 사진을 Google Drive 및 목록에서 안전하게 삭제합니다.
   * @function handleDeletePhoto
   * @param {string} photoId - 삭제할 사진 고유 ID (id)
   * @returns {Promise<void>}
   */
  const handleDeletePhoto = async (photoId: string): Promise<void> => {
    logFunctionCall('AccidentFormModal.handleDeletePhoto', { photoId });
    
    // 권한 사전 검사
    const userSession = {
      ...(currentUser || {}),
      id: currentUser?.id || currentUserId,
      role: currentUser?.role || currentUserRole,
      workplaceId: currentUser?.workplaceId || userWorkplaceId,
      siteId: currentUser?.siteId || userWorkplaceId,
      siteName: currentUser?.siteName || currentUser?.workplaceName
    };

    if (!canWriteAccidentRecord(userSession, siteId)) {
      alert('해당 사업장의 사고 기록 및 사진 삭제 권한이 없거나 차단되었습니다.');
      return;
    }

    const targetPhoto = accidentScenePhotos.find(p => p.id === photoId);
    if (!targetPhoto) {
      console.warn('[DELETE_PHOTO_NOT_FOUND] Photo id:', photoId);
      return;
    }

    if (!confirm('선택하신 재해현장 사진을 삭제하시겠습니까? (삭제된 사진은 즉시 복구할 수 없습니다.)')) {
      return;
    }

    try {
      const auth = getAuth();
      const token = await auth.currentUser?.getIdToken();

      // 1. Google Drive 파일 완전 삭제 API 호출
      if (targetPhoto.driveFileId) {
        logEvent('ACCIDENT_PHOTO_DRIVE_DELETE_START', `Deleting driveFileId: ${targetPhoto.driveFileId}`);
        
        try {
          const res = await authorizedFetch('/api/google-drive/delete', {
            method: 'DELETE',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': token ? `Bearer ${token}` : ''
            },
            body: JSON.stringify({ fileId: targetPhoto.driveFileId })
          });

          if (!res.ok) {
            console.warn('[DRIVE_FILE_DELETE_API_WARN] Delete response is not ok, but proceeding with local removal:', res.statusText);
          } else {
            logEvent('ACCIDENT_PHOTO_DRIVE_DELETE_SUCCESS', `Successfully deleted driveFileId: ${targetPhoto.driveFileId}`);
          }
        } catch (apiErr) {
          console.error('[DRIVE_FILE_DELETE_API_ERR] Error calling delete API, continuing metadata deletion:', apiErr);
        }
      }

      // 2. 로컬 상태 배열에서 원천 분리
      setAccidentScenePhotos(prev => prev.filter(p => p.id !== photoId));

      // 3. Object URL 정리
      const uploadKeyMatch = Object.keys(previewUrls).find(k => (k as string).startsWith(`${accidentId}_${targetPhoto.fileName}`));
      if (uploadKeyMatch) {
        const urlToRevoke = previewUrls[uploadKeyMatch] as string;
        if (urlToRevoke && urlToRevoke.startsWith('blob:')) {
          URL.revokeObjectURL(urlToRevoke);
        }
        setPreviewUrls(prev => {
          const copy = { ...prev };
          delete copy[uploadKeyMatch];
          return copy;
        });
        setPhotoUploadStatuses(prev => {
          const copy = { ...prev };
          delete copy[uploadKeyMatch];
          return copy;
        });
        uploadingKeysRef.current.delete(uploadKeyMatch);
      }

      alert('선택하신 재해사고 사진이 정상적으로 삭제되었습니다.');
    } catch (err: any) {
      console.error('[DELETE_PHOTO_ERR] Error during photo deletion process:', err);
      alert(`사진 삭제 중 에러가 발생했습니다: ${err.message}`);
    }
  };

  if (!isOpen) return null;

  // 3. 상해 부위 임시 누적 기능 핸들러
  const handleAddBodyPart = () => {
    logFunctionCall('AccidentFormModal.handleAddBodyPart', { currentPart, currentSide, currentDetail });
    if (!currentPart) return;

    // 중복 체크 및 주입
    const duplicate = injuryBodyParts.some(ib => ib.part === currentPart && ib.side === currentSide);
    if (duplicate) {
      alert('이미 동일한 상해 부위와 방향 정보가 추가되어 있습니다.');
      return;
    }

    const newPart: InjuryBodyPart = {
      part: currentPart,
      side: currentSide,
      detail: currentDetail.trim() || undefined
    };

    setInjuryBodyParts(prev => [...prev, newPart]);
    setCurrentDetail(''); // 상세내역 부분은 초기화
  };

  const handleRemoveBodyPart = (index: number) => {
    logFunctionCall('AccidentFormModal.handleRemoveBodyPart', { index });
    setInjuryBodyParts(prev => prev.filter((_, i) => i !== index));
  };

  // 4. 상해 분류 다중 선택 토글 제어
  const handleInjuryClassificationToggle = (code: string) => {
    logFunctionCall('AccidentFormModal.handleInjuryClassificationToggle', { code });
    setInjuryClassifications(prev => {
      if (prev.includes(code)) {
        return prev.filter(c => c !== code);
      } else {
        return [...prev, code];
      }
    });
  };

  // 5. 보조 재해 형태 다중 선택 토글 제어
  const handleSecondaryAccidentTypeToggle = (code: string) => {
    logFunctionCall('AccidentFormModal.handleSecondaryAccidentTypeToggle', { code });
    if (code === primaryAccidentType) {
      alert('기본 재해발생 형태와 동일한 형태는 보조 재해유형으로 선택할 수 없습니다.');
      return;
    }
    setSecondaryAccidentTypes(prev => {
      if (prev.includes(code)) {
        return prev.filter(c => c !== code);
      } else {
        return [...prev, code];
      }
    });
  };

  // 6. 폼 벨리데이션 검증
  const validateForm = (targetStatus: 'draft' | 'registered'): boolean => {
    logFunctionCall('AccidentFormModal.validateForm', { targetStatus });
    const newErrors: Record<string, string> = {};

    // 임시저장의 경우 최소한의 기본 정보만 검사 (사업장과 사고 일시)
    if (targetStatus === 'draft') {
      if (!siteId) newErrors.siteId = '사업장을 선별하여 주십시오.';
      if (!accidentDate) newErrors.accidentDate = '사고 발생 일자는 필수입니다.';
      setErrors(newErrors);
      return Object.keys(newErrors).length === 0;
    }

    // 등록완료(registered) 시 정밀 필수값 검사 수행 (요구사항 9번 완벽 준수)
    if (!siteId) newErrors.siteId = '사업장을 선택해 주십시오.';
    if (!victimType) newErrors.victimType = '피해자 구분은 필수 선택사항입니다.';
    if (!victimName.trim()) newErrors.victimName = '피해자의 성명을 기입해 주십시오.';
    if (!accidentDate) newErrors.accidentDate = '재해일자를 지정해 주십시오.';
    if (!accidentLocation.trim()) newErrors.accidentLocation = '구체적인 재해 발생 장소를 입력해 주십시오.';
    if (!seriousAccidentStatus) newErrors.seriousAccidentStatus = '중대재해 등급 여부를 선별해 주십시오.';
    if (!absenceType) newErrors.absenceType = '휴업·사망 장해 구분을 선택해 주십시오.';
    
    // 휴업일수 벨리데이션 및 반응 연동 (요구사항 상세 준수)
    if (absenceType === 'lost_time_30_plus') {
      if (lostWorkDays === '') {
        newErrors.lostWorkDays = '휴업일수를 입력해 주십시오.';
      } else {
        const days = Number(lostWorkDays);
        if (!Number.isInteger(days) || days < 30) {
          newErrors.lostWorkDays = '휴업재해(휴업 30일 이상)를 선택한 경우 휴업일수는 30일 이상이어야 합니다.';
        }
      }
    } else if (absenceType === 'lost_time') {
      if (lostWorkDays === '') {
        newErrors.lostWorkDays = '휴업일수를 입력해 주십시오.';
      } else {
        const days = Number(lostWorkDays);
        if (!Number.isInteger(days) || days < 4) {
          newErrors.lostWorkDays = '휴업일수는 4 이상의 정수만 가능합니다.';
        } else if (days >= 30) {
          newErrors.lostWorkDays = '휴업일수가 30일 이상인 경우 「휴업재해(휴업 30일 이상)」 구분을 선택해 주십시오.';
        }
      }
    }

    // 상해부위 최소 1개 이상 추가 의무 검증
    if (injuryBodyParts.length === 0) {
      newErrors.injuryBodyParts = '최소 한 개 이상의 상해 부위를 목록에 추가해 주십시오.';
    }

    // 상해분류 최소 1개 이상 선택 의무 검증
    if (injuryClassifications.length === 0) {
      newErrors.injuryClassifications = '최소 한 개 이상의 상해 분류 유형을 체크해 주십시오.';
    } else if (injuryClassifications.includes('other') && !injuryClassificationOther.trim()) {
      newErrors.injuryClassificationOther = '기타 상해 분류에 대한 상세내용을 입력하십시오.';
    }

    // 재해발생형태 검사
    if (!primaryAccidentType) {
      newErrors.primaryAccidentType = '주 재해발생 형태를 지정해 주십시오.';
    } else if (primaryAccidentType === 'other' && !accidentTypeOther.trim()) {
      newErrors.accidentTypeOther = '기타 재해형태에 대한 직접 입력을 입력해 주십시오.';
    }

    // 사고 내용 및 방지 대책
    if (!accidentDescription.trim()) {
      newErrors.accidentDescription = '사고 발생 경위 및 피해 형태를 소상히 설명해 주십시오.';
    }
    if (!recurrencePreventionMeasures.trim()) {
      newErrors.recurrencePreventionMeasures = '사고 재발 방지 대책 수립내용을 입력해 주십시오.';
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  /**
   * 사업장 선택 필드 변경 시 결재선 및 결재 정보를 새롭게 지정합니다.
   * @function handleSiteIdChange
   * @param {string} newSiteId - 변경할 신규 사업장 ID
   */
  const handleSiteIdChange = (newSiteId: string) => {
    logFunctionCall('AccidentFormModal.handleSiteIdChange', { newSiteId });
    setSiteId(newSiteId);
    if (!editingRecord || !editingRecord.approval || editingRecord.approval.workflowStatus === 'draft') {
      const initialApproval = initAccidentApproval(newSiteId, currentUser, { seriousAccidentStatus, absenceType });
      setApproval(initialApproval);
    }
  };

  const handleGoogleReauth = async () => {
    setIsReauthorizing(true);
    setReauthError(null);
    logFunctionCall('AccidentFormModal.handleGoogleReauth');
    try {
      const readySession = await onAdminReauth();
      
      // 6. 재인증 직후 오래된 currentUser 대신 readySession으로 실제 쓰기 권한 즉시 검증
      await ensureAccidentCloudWriteReady(readySession);
      
      alert('Google 관리자 인증과 재해사고 저장권한 확인이 완료되었습니다.');
      setShowReauthModal(false);
    } catch (err: any) {
      console.error('[GOOGLE_REAUTH_FAILED]', err);
      let errMsg = err instanceof Error ? err.message : String(err);
      if (err?.message === 'GOOGLE_REAUTH_REQUIRES_TOP_LEVEL') {
        errMsg = "Google 관리자 인증은 운영 주소의 최상위 창에서 진행해야 합니다. 운영주소를 새 탭으로 열어 다시 인증해주세요.";
      } else if (err?.message === 'ADMIN_FIREBASE_ACCOUNT_MISMATCH') {
        errMsg = "선택된 Google 계정이 사용자관리에 등록된 관리자 Google 계정과 일치하지 않습니다. 올바른 계정으로 인증해 주세요.";
      } else if (err?.message && err.message.includes('선택한 Google 계정이')) {
        errMsg = err.message;
      } else if (err?.message && (
        err.message.includes('EXPECTED_APP_ACCOUNT_NOT_FOUND') ||
        err.message.includes('STALE_APP_SESSION_ACCOUNT_MISSING') ||
        err.message.includes('REMOTE_ADMIN_ACCOUNT_NOT_FOUND')
      )) {
        errMsg = `현재 로그인 세션에 해당하는 사용자관리 계정을 찾을 수 없습니다.\n\n삭제 또는 변경된 계정:\n${currentUser?.id || 'unknown'}\n\n기존 세션을 종료합니다.\n새로운 사용자 ID로 다시 로그인해주세요.`;
      } else if (err?.message === 'FIREBASE_PROFILE_MISSING') {
        errMsg = "Firebase 프로필(users/{uid}) 문서가 존재하지 않아 관리자 권한을 부여할 수 없습니다.";
      } else if (err?.message === 'FIREBASE_PROFILE_INACTIVE') {
        errMsg = "해당 Google 관리자 프로필이 비활성화(isActive !== true) 상태입니다.";
      } else if (err?.message === 'FIREBASE_ADMIN_ROLE_MISSING') {
        errMsg = "해당 Google 관리자의 역할(role)이 올바르지 않습니다.";
      }
      setReauthError(errMsg);
    } finally {
      setIsReauthorizing(false);
    }
  };

  // 7. 서브밋 핸들러
  const handleSubmit = async (e: React.FormEvent, targetStatus: 'draft' | 'registered') => {
    e.preventDefault();
    logFunctionCall('AccidentFormModal.handleSubmit', { targetStatus });

    if (isSubmitting) return;

    // 1. 권한 사전 검증
    const targetCanonicalWpId = getCanonicalWorkplaceId(siteId);
    const userCanonicalWpId = getCanonicalWorkplaceId(currentUser) || getCanonicalWorkplaceId({
      id: currentUserId,
      role: currentUserRole,
      workplaceId: userWorkplaceId,
      siteId: userWorkplaceId
    });

    const userSession = {
      ...(currentUser || {}),
      id: currentUser?.id || currentUserId,
      role: currentUser?.role || currentUserRole,
      canonicalWorkplaceId: userCanonicalWpId,
      workplaceId: currentUser?.workplaceId || (userCanonicalWpId ? (/^\d+$/.test(userCanonicalWpId) ? `W${userCanonicalWpId.padStart(2, '0')}` : userCanonicalWpId) : userWorkplaceId),
      siteId: currentUser?.siteId || (userCanonicalWpId ? (/^\d+$/.test(userCanonicalWpId) ? `W${userCanonicalWpId.padStart(2, '0')}` : userCanonicalWpId) : userWorkplaceId),
      siteName: currentUser?.siteName || currentUser?.workplaceName
    };

    const isAdmin = isUserAdmin(userSession);
    const isWorkplaceUserRole = isWorkplaceUser(userSession);
    const canCreateAccident = canWriteAccidentRecord(userSession, siteId);
    const canUploadAccidentPhoto = canCreateAccident;

    // 개발환경 디버그 출력
    if (Boolean((import.meta as any).env?.DEV)) {
      console.table({
        userId: userSession.id,
        role: userSession.role,
        userCanonicalWorkplaceId: userCanonicalWpId,
        targetCanonicalWorkplaceId: targetCanonicalWpId,
        isAdmin,
        isWorkplaceUser: isWorkplaceUserRole,
        canCreateAccident,
        canUploadAccidentPhoto
      });
    }

    if (!canCreateAccident) {
      console.warn('[ACCIDENT_CREATE_PERMISSION_DENIED]', {
        userId: userSession.id,
        userCanonicalWorkplaceId: userCanonicalWpId,
        targetCanonicalWorkplaceId: targetCanonicalWpId,
        workplaceScopeMismatch: userCanonicalWpId !== targetCanonicalWpId,
        siteId
      });
      alert('해당 사업장의 사고 기록 및 사진 등록 권한이 없거나 차단되었습니다.');
      return;
    }

    // 1-2. Firebase Auth 실시간 인증 세션 선제 검증
    const authInstance = getAuth();
    if (!authInstance.currentUser) {
      if (!isUserAdmin(userSession)) {
        try {
          await signInAnonymously(authInstance);
        } catch (authErr) {
          console.warn('[ACCIDENT_FORM] Anonymous auth check on submit:', authErr);
        }
      }
      if (!authInstance.currentUser) {
        alert('[인증 세션 오류] 현재 로그인 세션이 만료되었거나 비로그인 상태입니다. 보안 저장을 진행할 수 없습니다. 페이지를 새로고침하여 로그인 후 다시 저장해 주십시오.');
        return;
      }
    }

    const isValid = validateForm(targetStatus);
    if (!isValid) {
      // 폼의 가장 처음에 에러가 있는 쪽으로 스크롤하기 위한 알림
      alert('입력 양식의 필수 기입 정보가 누락되었거나 부적합합니다. 에러메시지를 확인해 주십시오.');
      return;
    }

    setIsSubmitting(true);

    const matchedWp = workplaces.find(w => w.id === siteId);

    const record: AccidentRecord = {
      id: accidentId || (editingRecord ? editingRecord.id : (typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `acc_${Math.random().toString(36).substring(2, 15)}`)),
      siteId,
      siteName: matchedWp?.name || '미지정 공장',
      victimType,
      victimName: victimName.trim() || '',
      victimDepartment: victimDepartment.trim() || undefined,
      victimPosition: victimPosition.trim() || undefined,
      birthDate: victimBirthdate || undefined,
      victimBirthdate: victimBirthdate || undefined,
      hireDate: victimHireDate || undefined,
      victimHireDate: victimHireDate || undefined,
      
      accidentDate,
      accidentTime: accidentTime || undefined,
      accidentLocation: accidentLocation.trim() || '',
      seriousAccidentStatus,
      absenceType,
      lostWorkDays: (absenceType === 'lost_time' || absenceType === 'lost_time_30_plus') && lostWorkDays !== '' ? Number(lostWorkDays) : undefined,
      
      injuryBodyParts,
      injuryClassifications,
      injuryClassificationOther: injuryClassifications.includes('other') ? injuryClassificationOther.trim() : undefined,
      
      primaryAccidentType,
      secondaryAccidentTypes,
      accidentTypeOther: primaryAccidentType === 'other' ? accidentTypeOther.trim() : undefined,
      harmfulObject: harmAgent.trim() || undefined,
      causalObject: rootAgent.trim() || undefined,
      
      accidentDescription: accidentDescription.trim() || '',
      recurrencePreventionMeasures: recurrencePreventionMeasures.trim() || '',
      status: targetStatus, // 임시저장(draft) 또는 등록완료(registered)로 치환

      accidentScenePhotos: accidentScenePhotos, // 구글 드라이브 업로드된 재해사진 메타데이터 수렴 기입
      approval,

      createdAt: editingRecord?.createdAt || new Date().toISOString(),
      createdBy: editingRecord?.createdBy || currentUserId,
      createdByUid: editingRecord?.createdByUid || authInstance.currentUser.uid, // 백엔드 Rules 필수 보안 필드 연동
      updatedAt: new Date().toISOString(),
      updatedBy: currentUserId,
      updatedByUid: authInstance.currentUser.uid, // 백엔드 Rules 필수 보안 필드 연동

      // 하위 호환 레거시 필드 자동 보완 탑재
      accidentType: ACCIDENT_TYPES.find(at => at.code === primaryAccidentType)?.label || accidentTypeOther || '기타',
      severity: seriousAccidentStatus === 'yes' ? 'serious' : (absenceType === 'none' ? 'minor' : 'lostTime'),
      summary: accidentDescription.trim().substring(0, 80) || '임시저장 초안',
      injuryDescription: injuryClassifications.map(ic => INJURY_CLASSIFICATION_LABELS[ic] || ic).join(', ') || '미정',
      equipmentName: rootAgent || '공정 범용시설'
    };

    try {
      await onSave(record);
      logEvent('ACCIDENT_RECORD_SAVE', `Saved accident record successfully with status: ${targetStatus}`, { recordId: record.id });
      onClose();
    } catch (err: any) {
      console.error('[ACCIDENT_FORM_SUBMIT_FAILED]', {
        recordId: record.id,
        siteId: record.siteId,
        status: record.status,
        errorCode: err.code || 'UNKNOWN',
        errorMessage: err.message || String(err)
      });
      const errMsg = err instanceof Error ? err.message : String(err);
      const isUserAdmin = currentUser?.role === 'admin' || currentUser?.id === 'admin';
      
      const requiresGoogleReauth =
        errMsg.includes('ADMIN_GOOGLE_REAUTH_REQUIRED') || 
        errMsg.includes('ADMIN_FIREBASE_ACCOUNT_MISMATCH') ||
        errMsg.includes('FIREBASE_AUTH_REQUIRED') ||
        errMsg.includes('FIREBASE_PROFILE_MISSING');

      const isPermissionDenied =
        errMsg.includes('permission-denied') ||
        errMsg.includes('PERMISSION_DENIED') ||
        errMsg.includes('Permission denied') ||
        errMsg.includes('permission_denied');
      
      if (requiresGoogleReauth) {
        setShowReauthModal(true);
        setReauthError(null);
      } else if (errMsg.includes('ERR_RULE_SITE_ID_MISMATCH')) {
        alert("기존 재해사고의 사업장 식별자와 수정 요청의 식별자가 다릅니다.\n원본 사업장 식별자를 보존하여 다시 저장해주세요.");
      } else if (errMsg.includes('ERR_RULE_ID_MISMATCH')) {
        alert("재해사고 문서 ID와 내부 ID가 일치하지 않습니다.\n문서 경로 ID를 기준으로 보정해주세요.");
      } else if (errMsg.includes('ERR_RULE_UPDATED_BY_UID_MISMATCH')) {
        alert("수정자 Firebase UID가 현재 로그인 사용자와 일치하지 않습니다.");
      } else if (errMsg.includes('ERR_RULE_ALL_MATCHES_BUT_DENIED')) {
        alert(
          "수정 요청 데이터는 현재 코드의 Rules 조건과 일치하지만\n" +
          "운영 Firestore 보안규칙에서 거부되었습니다.\n\n" +
          "운영 Rules가 프로젝트의 firestore.rules와 동일하게\n" +
          "배포되어 있는지 확인해야 합니다."
        );
      } else if (isPermissionDenied) {
        if (isUserAdmin) {
          alert(
            "Google 관리자 인증은 완료되어 있으나 " +
            "Firestore에서 재해사고 수정 권한이 거부되었습니다.\n\n" +
            "운영 Firestore Rules와 users/{uid} 관리자 프로필의 " +
            "배포·적용상태를 확인해주세요."
          );
        } else {
          alert(`[데이터베이스 권한 오류] 해당 사업장(${record.siteName})에 대한 사고 기록 등록 권한이 없거나 거부되었습니다.\n\n사용자 프로필 권한과 선택한 사업장 매칭 상태를 시스템 관리자에게 문의하여 주십시오.\n\n* 입력하신 데이터는 폼 양식에 그대로 안전하게 보존되고 있습니다.`);
        }
      } else {
        alert(`[데이터베이스 오류] ${errMsg}\n\n입력하신 데이터는 양식에 안전하게 보존되고 있습니다. 잠시 후 다시 시도해 주십시오.`);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div id="accident-form-overlay" className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-3xl shadow-xl border border-slate-100 max-w-3xl w-full overflow-hidden flex flex-col max-h-[92vh]">
        
        {/* 모달 헤더 */}
        <div className="bg-gradient-to-r from-indigo-600 to-indigo-700 px-6 py-4 flex items-center justify-between text-white flex-shrink-0">
          <h3 className="font-black text-sm flex items-center gap-2">
            <ShieldAlert className="w-5 h-5 animate-bounce" />
            {editingRecord ? '재해사고 조사서 수정' : '신규 재해사고 수립서 등록'}
          </h3>
          <button 
            type="button" 
            onClick={onClose}
            className="text-white/80 hover:text-white hover:bg-white/10 p-1.5 rounded-lg transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 폼 본문 (스크롤 영역) - PC 2열, 모바일 1열 구조화 디자인 구현 */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1 text-xs">
          
          {/* 에러 전체 메시지 보드 알림 */}
          {Object.keys(errors).length > 0 && (
            <div className="bg-rose-50 border border-rose-200 text-rose-700 p-3 rounded-2xl font-bold flex items-center gap-2 animate-shake text-[11px]">
              <ShieldAlert className="w-4 h-4 text-rose-500 shrink-0" />
              <span>미입력 또는 규격에 맞지 않는 작성칸이 포착되었습니다. 아래 빨간 경고문을 참조하십시오.</span>
            </div>
          )}

          {/* 구역 A. 피해 대상자 신상 정보 */}
          <div className="bg-slate-50/70 p-4.5 rounded-2xl border border-slate-200/80 space-y-3">
            <span className="font-black text-slate-800 text-[11px] block">1. 피해자 신상 및 근역 정보</span>
            
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              
              {/* 사업장 선별 (고유 권한 대응) */}
              <div className="space-y-1">
                <label className="font-bold text-slate-600 block">사업장 정보 <span className="text-rose-500">*</span></label>
                <select
                  value={siteId}
                  onChange={(e) => handleSiteIdChange(e.target.value)}
                  disabled={!isUserAdmin(currentUser || { role: currentUserRole, id: currentUserId }) && Boolean(getCanonicalWorkplaceId(currentUser || userWorkplaceId))}
                  className="w-full text-xs font-bold p-2.5 rounded-xl border border-slate-200 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 bg-white outline-none transition disabled:bg-slate-100 disabled:text-slate-400 cursor-pointer"
                >
                  <option value="">사업장을 선택해 주십시오</option>
                  {workplaces.map(w => (
                    <option key={w.id} value={w.id}>{w.name}</option>
                  ))}
                </select>
                {errors.siteId && <p className="text-[10px] text-rose-600 font-bold mt-0.5">{errors.siteId}</p>}
              </div>

              {/* 피해자 구분 */}
              <div className="space-y-1">
                <label className="font-bold text-slate-600 block">피해자 구분 <span className="text-rose-500">*</span></label>
                <select
                  value={victimType}
                  onChange={(e) => setVictimType(e.target.value as any)}
                  className="w-full text-xs font-bold p-2.5 rounded-xl border border-slate-200 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 bg-white outline-none transition cursor-pointer"
                >
                  {VICTIM_TYPES.map(vt => (
                    <option key={vt.code} value={vt.code}>{vt.label}</option>
                  ))}
                </select>
                {errors.victimType && <p className="text-[10px] text-rose-600 font-bold mt-0.5">{errors.victimType}</p>}
              </div>

              {/* 피해 성명 */}
              <div className="space-y-1">
                <label className="font-bold text-slate-600 block">피해 성명 <span className="text-rose-500">*</span></label>
                <input
                  type="text"
                  placeholder="예: 홍길동"
                  value={victimName}
                  onChange={(e) => setVictimName(e.target.value)}
                  className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 bg-white outline-none transition"
                />
                {errors.victimName && <p className="text-[10px] text-rose-600 font-bold mt-0.5">{errors.victimName}</p>}
              </div>

              {/* 부서 / 공정 */}
              <div className="space-y-1">
                <label className="font-bold text-slate-600 block">소속 부서 / 담당 공정</label>
                <input
                  type="text"
                  placeholder="예: 기계팀, 출하반"
                  value={victimDepartment}
                  onChange={(e) => setVictimDepartment(e.target.value)}
                  className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 bg-white outline-none transition"
                />
              </div>

              {/* 직위 */}
              <div className="space-y-1">
                <label className="font-bold text-slate-600 block">직위</label>
                <input
                  type="text"
                  placeholder="예: 주임, 반장, 대리"
                  value={victimPosition}
                  onChange={(e) => setVictimPosition(e.target.value)}
                  className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 bg-white outline-none transition"
                />
              </div>

              {/* 생년월일 */}
              <div className="space-y-1">
                <label className="font-bold text-slate-600 block">생년월일</label>
                <input
                  type="date"
                  value={victimBirthdate}
                  onChange={(e) => setVictimBirthdate(e.target.value)}
                  className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 bg-white outline-none transition font-mono"
                />
              </div>

              {/* 입사(계약) 일자 */}
              <div className="space-y-1">
                <label className="font-bold text-slate-600 block">입사(계약) 일자</label>
                <input
                  type="date"
                  value={victimHireDate}
                  onChange={(e) => setVictimHireDate(e.target.value)}
                  className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 bg-white outline-none transition font-mono"
                />
              </div>

            </div>
          </div>

          {/* 구역 B. 재해 상황 기재 정보 */}
          <div className="bg-slate-50/70 p-4.5 rounded-2xl border border-slate-200/80 space-y-3">
            <span className="font-black text-slate-800 text-[11px] block">2. 재해 발생 상황 및 장해 구분</span>
            
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              
              {/* 발생일자 */}
              <div className="space-y-1">
                <label className="font-bold text-slate-600 block">재해발생일 <span className="text-rose-500">*</span></label>
                <input
                  type="date"
                  value={accidentDate}
                  onChange={(e) => setAccidentDate(e.target.value)}
                  className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 bg-white outline-none transition font-mono"
                />
                {errors.accidentDate && <p className="text-[10px] text-rose-600 font-bold mt-0.5">{errors.accidentDate}</p>}
              </div>

              {/* 발생시각 */}
              <div className="space-y-1">
                <label className="font-bold text-slate-600 block">재해발생 시각</label>
                <input
                  type="time"
                  value={accidentTime}
                  onChange={(e) => setAccidentTime(e.target.value)}
                  className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 bg-white outline-none transition font-mono"
                />
              </div>

              {/* 발생장소 */}
              <div className="space-y-1">
                <label className="font-bold text-slate-600 block">재해발생 구체적 장소 <span className="text-rose-500">*</span></label>
                <input
                  type="text"
                  placeholder="예: 3층 벨트 컨베이어 회전 기어 하단부"
                  value={accidentLocation}
                  onChange={(e) => setAccidentLocation(e.target.value)}
                  className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 bg-white outline-none transition"
                />
                {errors.accidentLocation && <p className="text-[10px] text-rose-600 font-bold mt-0.5">{errors.accidentLocation}</p>}
              </div>

              {/* 중대재해 여부 */}
              <div className="space-y-1">
                <label className="font-bold text-slate-600 block">중대재해 여부 <span className="text-rose-500">*</span></label>
                <select
                  value={seriousAccidentStatus}
                  onChange={(e) => {
                    const newStatus = e.target.value as 'yes' | 'no';
                    setSeriousAccidentStatus(newStatus);
                    if (!editingRecord || !editingRecord.approval || editingRecord.approval.workflowStatus === 'draft') {
                      const updatedApproval = initAccidentApproval(siteId, currentUser, { seriousAccidentStatus: newStatus, absenceType });
                      setApproval(updatedApproval);
                    }
                  }}
                  className="w-full text-xs font-bold p-2.5 rounded-xl border border-slate-200 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 bg-white outline-none transition cursor-pointer"
                >
                  <option value="no">일반재해 (일반 사고 요인)</option>
                  <option value="yes">중대재해 대상 (사망 혹은 심각 장해)</option>
                </select>
              </div>

              {/* 장해구분 */}
              <div className="space-y-1">
                <label className="font-bold text-slate-600 block">휴업·사망 구분 <span className="text-rose-500">*</span></label>
                <select
                  value={absenceType}
                  onChange={(e) => {
                    const val = e.target.value as any;
                    setAbsenceType(val);
                    if (val !== 'lost_time' && val !== 'lost_time_30_plus') {
                      setLostWorkDays('');
                    } else if (val === 'lost_time_30_plus') {
                      if (lostWorkDays === '' || Number(lostWorkDays) < 30) {
                        setLostWorkDays(30);
                      }
                    } else if (val === 'lost_time') {
                      if (lostWorkDays !== '' && Number(lostWorkDays) >= 30) {
                        setLostWorkDays(29);
                      }
                    }
                  }}
                  className="w-full text-xs font-bold p-2.5 rounded-xl border border-slate-200 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 bg-white outline-none transition cursor-pointer"
                >
                  <option value="none">무장해 (업무상 재해 미반영)</option>
                  <option value="lost_time">휴업재해 (휴업 4일 이상)</option>
                  <option value="lost_time_30_plus">휴업재해(휴업 30일 이상)</option>
                  <option value="fatal">사망사고</option>
                  <option value="under_review">검토중</option>
                </select>
              </div>

              {/* 휴업 일수 (휴업재해 시에만 노출) */}
              {(absenceType === 'lost_time' || absenceType === 'lost_time_30_plus') && (
                <div className="space-y-1 animate-fade-in">
                  <label className="font-bold text-slate-600 block">정확한 휴업 일수 (일) <span className="text-rose-500">*</span></label>
                  <input
                    type="number"
                    min={absenceType === 'lost_time_30_plus' ? 30 : 4}
                    placeholder={absenceType === 'lost_time_30_plus' ? "예: 45 (30 이상)" : "예: 15 (4~29)"}
                    value={lostWorkDays}
                    onChange={(e) => {
                      const valStr = e.target.value;
                      if (valStr === '') {
                        setLostWorkDays('');
                        return;
                      }
                      
                      const valNum = Math.floor(Number(valStr));
                      setLostWorkDays(valNum);
                      
                      if (valNum >= 30) {
                        setAbsenceType('lost_time_30_plus');
                      } else if (valNum >= 4) {
                        setAbsenceType('lost_time');
                      }
                    }}
                    className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 bg-white outline-none transition"
                  />
                  {errors.lostWorkDays && <p className="text-[10px] text-rose-600 font-bold mt-0.5">{errors.lostWorkDays}</p>}
                </div>
              )}

            </div>
          </div>

          {/* 구역 C. 상해 부위 정밀 누적 입력 (다중 추가 리스트 방식 완벽 구현) */}
          <div className="bg-slate-50/70 p-4.5 rounded-2xl border border-slate-200/80 space-y-3">
            <span className="font-black text-slate-800 text-[11px] block">3. 상해 부위 (1개 이상 추가 필원) <span className="text-rose-500">*</span></span>
            
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 items-end bg-white p-3.5 rounded-xl border border-slate-200 shadow-3xs">
              <div className="space-y-1">
                <label className="text-[10px] text-slate-400 font-bold block">상해부위 선택</label>
                <select
                  value={currentPart}
                  onChange={(e) => setCurrentPart(e.target.value)}
                  className="w-full p-2 text-xs font-semibold rounded-lg border border-slate-200 bg-slate-50 cursor-pointer"
                >
                  {INJURY_BODY_PARTS.map(part => (
                    <option key={part} value={part}>{part}</option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-[10px] text-slate-400 font-bold block">방향 구분</label>
                <select
                  value={currentSide}
                  onChange={(e) => setCurrentSide(e.target.value as any)}
                  className="w-full p-2 text-xs font-semibold rounded-lg border border-slate-200 bg-slate-50 cursor-pointer"
                >
                  {SIDE_TYPES.map(st => (
                    <option key={st.code} value={st.code}>{st.label}</option>
                  ))}
                </select>
              </div>

              <div className="space-y-1 sm:col-span-2 flex gap-1.5 items-end">
                <div className="flex-1 space-y-1">
                  <label className="text-[10px] text-slate-400 font-bold block">상세 기술(좌표, 깊이 등)</label>
                  <input
                    type="text"
                    placeholder="예: 검지 끝마디 뼈마디"
                    value={currentDetail}
                    onChange={(e) => setCurrentDetail(e.target.value)}
                    className="w-full p-2 text-xs font-semibold rounded-lg border border-slate-200 bg-slate-50"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleAddBodyPart}
                  className="px-3.5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-black rounded-lg shadow-sm flex items-center justify-center cursor-pointer h-[34px]"
                  title="부위 추가"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* 주입된 상해 부위 리스트보드 */}
            <div className="space-y-1.5">
              <span className="text-[10.5px] text-slate-500 font-black block">누적 추가된 상해부위 목록:</span>
              {injuryBodyParts.length === 0 ? (
                <div className="text-center py-4 bg-white/60 rounded-xl border border-dashed border-slate-200 text-slate-400 font-bold">
                  상해 부위가 아직 추가되지 않았습니다. 위 박스에서 선택 후 추가 버튼(+)을 누르십시오.
                </div>
              ) : (
                <div className="flex flex-wrap gap-1.5 bg-white p-3 rounded-xl border border-slate-200">
                  {injuryBodyParts.map((ib, idx) => (
                    <div key={idx} className="flex items-center gap-1.5 px-2 py-1 bg-indigo-50/50 hover:bg-indigo-50 border border-indigo-100 rounded-lg text-slate-800 text-[10.5px] font-bold">
                      <span>
                        {ib.side && ib.side !== 'none' ? `[${SIDE_LABELS[ib.side]}] ` : ''}{ib.part}
                        {ib.detail ? ` (${ib.detail})` : ''}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRemoveBodyPart(idx)}
                        className="p-0.5 text-slate-400 hover:text-red-600 rounded transition cursor-pointer"
                        title="제거"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {errors.injuryBodyParts && <p className="text-[10px] text-rose-600 font-bold mt-0.5">{errors.injuryBodyParts}</p>}
            </div>

          </div>

          {/* 구역 D. 상해 분류 다중 선택 */}
          <div className="bg-slate-50/70 p-4.5 rounded-2xl border border-slate-200/80 space-y-3">
            <span className="font-black text-slate-800 text-[11px] block flex items-center gap-1">
              4. 상해 분류 (복수 선택 지원) <span className="text-rose-500">*</span>
              <HelpCircle className="w-3.5 h-3.5 text-slate-400" title="마우스를 올리시면 설명을 확인하실 수 있습니다." />
            </span>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 bg-white p-3.5 rounded-xl border border-slate-200 shadow-3xs">
              {INJURY_CLASSIFICATIONS.map(ic => {
                const isChecked = injuryClassifications.includes(ic.code);
                return (
                  <label 
                    key={ic.code} 
                    className={`group relative flex items-center gap-2 p-2 select-none border rounded-xl cursor-pointer transition ${
                      isChecked ? 'bg-indigo-50/40 border-indigo-200 font-bold' : 'bg-slate-50/30 border-slate-200/60 hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => handleInjuryClassificationToggle(ic.code)}
                      className="rounded text-indigo-600 focus:ring-indigo-500 h-4 w-4 cursor-pointer"
                    />
                    <span className="text-[11px] text-slate-700">{ic.label}</span>
                    
                    {/* 툴팁 도움말 */}
                    <span className="hidden group-hover:block absolute left-2 top-8 bg-slate-900 text-white text-[9.5px] p-1.5 rounded shadow-lg z-20 max-w-[180px] font-normal leading-normal whitespace-normal">
                      {ic.tooltip}
                    </span>
                  </label>
                );
              })}

              {/* 기존 등록된 '익사' 데이터 보존용 동적 체크박스 렌더링 */}
              {injuryClassifications.includes('drowning') && (
                <label 
                  key="drowning" 
                  className="group relative flex items-center gap-2 p-2 select-none border rounded-xl cursor-pointer transition bg-amber-50/40 border-amber-200 font-bold col-span-1"
                >
                  <input
                    type="checkbox"
                    checked={true}
                    onChange={() => handleInjuryClassificationToggle('drowning')}
                    className="rounded text-amber-600 focus:ring-amber-500 h-4 w-4 cursor-pointer"
                  />
                  <span className="text-[11px] text-slate-700">익사 (기존 등록자료)</span>
                  
                  <span className="hidden group-hover:block absolute left-2 top-8 bg-slate-900 text-white text-[9.5px] p-1.5 rounded shadow-lg z-20 max-w-[180px] font-normal leading-normal whitespace-normal">
                    기존에 등록되어 보존 처리된 재해 구분입니다. 체크를 해제하시면 목록에서 영구 제거됩니다.
                  </span>
                </label>
              )}
            </div>
            {errors.injuryClassifications && <p className="text-[10px] text-rose-600 font-bold mt-0.5">{errors.injuryClassifications}</p>}

            {/* "기타" 선택시 동적 직접 입력칸 표출 */}
            {injuryClassifications.includes('other') && (
              <div className="space-y-1 animate-fade-in pl-1">
                <label className="font-bold text-slate-600 block">기타 상해 분류 직접 입력 <span className="text-rose-500">*</span></label>
                <input
                  type="text"
                  required
                  placeholder="예: 각막 마모상태, 미세 연조직염"
                  value={injuryClassificationOther}
                  onChange={(e) => setInjuryClassificationOther(e.target.value)}
                  className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 bg-white outline-none transition"
                />
                {errors.injuryClassificationOther && <p className="text-[10px] text-rose-600 font-bold mt-0.5">{errors.injuryClassificationOther}</p>}
              </div>
            )}
          </div>

          {/* 구역 E. 재해 형태 정보 기입 */}
          <div className="bg-slate-50/70 p-4.5 rounded-2xl border border-slate-200/80 space-y-3">
            <span className="font-black text-slate-800 text-[11px] block">5. 재해발생 형태 및 기인물 요인</span>
            
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              
              {/* 주 재해발생 형태 (드롭다운 단일) */}
              <div className="space-y-1">
                <label className="font-bold text-slate-600 block">주 재해발생 형태 <span className="text-rose-500">*</span></label>
                <select
                  value={primaryAccidentType}
                  onChange={(e) => {
                    const val = e.target.value;
                    setPrimaryAccidentType(val);
                    // 보조 재해에서 주 재해형태와 겹치는 요소 탈락
                    setSecondaryAccidentTypes(prev => prev.filter(c => c !== val));
                  }}
                  className="w-full text-xs font-bold p-2.5 rounded-xl border border-slate-200 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 bg-white outline-none transition cursor-pointer"
                >
                  {ACCIDENT_TYPES.map(at => (
                    <option key={at.code} value={at.code}>{at.label}</option>
                  ))}
                </select>
                {errors.primaryAccidentType && <p className="text-[10px] text-rose-600 font-bold mt-0.5">{errors.primaryAccidentType}</p>}
              </div>

              {/* 가해물 (직접 접촉 물질) */}
              <div className="space-y-1">
                <label className="font-bold text-slate-600 block">가해물 (상해를 유발한 기계, 부품 등)</label>
                <input
                  type="text"
                  placeholder="예: 믹서트럭 배출 슈트, 지게차 포크"
                  value={harmAgent}
                  onChange={(e) => setHarmAgent(e.target.value)}
                  className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 bg-white outline-none transition"
                />
              </div>

              {/* 기인물 (사고 환경 요인) */}
              <div className="space-y-1">
                <label className="font-bold text-slate-600 block">기인물 (사고 유발 원인이 된 환경 설비)</label>
                <input
                  type="text"
                  placeholder="예: 호이스트 체인, 컨베이어 가동 벨트"
                  value={rootAgent}
                  onChange={(e) => setRootAgent(e.target.value)}
                  className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 bg-white outline-none transition"
                />
              </div>

            </div>

            {/* "기타" 선택시 주형태 직접 입력란 표출 */}
            {primaryAccidentType === 'other' && (
              <div className="space-y-1 animate-fade-in">
                <label className="font-bold text-slate-600 block">기타 재해유형 직접 입력 <span className="text-rose-500">*</span></label>
                <input
                  type="text"
                  required
                  placeholder="예: 야생동물 공격, 돌발 비행재해"
                  value={accidentTypeOther}
                  onChange={(e) => setAccidentTypeOther(e.target.value)}
                  className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 bg-white outline-none transition"
                />
                {errors.accidentTypeOther && <p className="text-[10px] text-rose-600 font-bold mt-0.5">{errors.accidentTypeOther}</p>}
              </div>
            )}

            {/* 복합 재해유형 보완을 위한 보조 재해발생 형태 다중체크 */}
            <div className="space-y-2 pt-2 border-t border-slate-200">
              <span className="text-[10.5px] text-slate-500 font-black block">보조 재해유형 (복합 전개 시 추가 선택):</span>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 bg-white p-3.5 rounded-xl border border-slate-200 shadow-3xs">
                {ACCIDENT_TYPES.map(at => {
                  if (at.code === primaryAccidentType) return null; // 주유형은 생략
                  const isChecked = secondaryAccidentTypes.includes(at.code);
                  return (
                    <label 
                      key={at.code} 
                      className={`flex items-center gap-1.5 p-1.5 select-none rounded border cursor-pointer text-[10.5px] transition ${
                        isChecked ? 'bg-slate-100 border-slate-300 font-bold text-indigo-700' : 'bg-white border-transparent hover:bg-slate-50 text-slate-600'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => handleSecondaryAccidentTypeToggle(at.code)}
                        className="rounded text-slate-600 focus:ring-slate-500 h-3.5 w-3.5 cursor-pointer"
                      />
                      <span>{at.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>

          </div>

          {/* 재해현장 사진 업로드 및 관리 섹션 */}
          <div className="space-y-3 pt-3 border-t border-slate-200">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="space-y-0.5">
                <span className="font-bold text-slate-700 text-[11.5px] block">재해사고 현장 사진 등록 ({accidentScenePhotos.filter(p => !p.isDeleted).length}/{MAX_ACCIDENT_PHOTO_COUNT}장)</span>
                <p className="text-[10px] text-slate-400 font-medium">재해현장의 상황을 파악할 수 있는 실사 사진을 등록해 주십시오. (장당 최대 15MB)</p>
              </div>
              
              {/* 촬영 & 파일선택 버튼군 */}
              <div className="flex items-center gap-1.5 self-end sm:self-auto">
                {/* 숨김 처리 인풋 필드 */}
                <input 
                  type="file" 
                  ref={fileInputRef} 
                  multiple 
                  accept={EVIDENCE_ACCEPT} 
                  className="hidden" 
                  onChange={handlePhotoUpload}
                  disabled={isPhotoUploading}
                />
                <input 
                  type="file" 
                  ref={cameraInputRef} 
                  accept="image/jpeg,image/png,image/webp" 
                  capture="environment" 
                  className="hidden" 
                  onChange={handlePhotoUpload}
                  disabled={isPhotoUploading}
                />

                <button
                  type="button"
                  onClick={() => cameraInputRef.current?.click()}
                  disabled={isPhotoUploading}
                  className="flex items-center gap-1 p-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[10.5px] font-bold text-slate-600 transition cursor-pointer disabled:opacity-50"
                >
                  <Camera className="h-3.5 w-3.5 text-indigo-600" />
                  <span>사진 촬영</span>
                </button>

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isPhotoUploading}
                  className="flex items-center gap-1 p-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[10.5px] font-bold text-slate-600 transition cursor-pointer disabled:opacity-50"
                >
                  <ImageIcon className="h-3.5 w-3.5 text-emerald-600" />
                  <span>사진·PDF 선택</span>
                </button>
              </div>
            </div>

            {/* 사진 출력 & 업로드 진행율 그리드 컨테이너 */}
            <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-3 bg-slate-50 p-3 rounded-2xl border border-slate-200/60 shadow-3xs min-h-[100px] items-center justify-center">
              {accidentScenePhotos.filter(p => !p.isDeleted).length === 0 && !isPhotoUploading && (
                <div className="col-span-full py-8 text-center text-slate-400 text-xs flex flex-col items-center justify-center gap-1.5 font-medium">
                  <ImageIcon className="h-6 w-6 text-slate-300 stroke-1" />
                  <span>첨부된 재해현장 사진이 없습니다.</span>
                </div>
              )}

              {/* 등록된 사진 출력 */}
              {accidentScenePhotos.filter(p => !p.isDeleted).map((photo, idx) => (
                <div key={photo.id} className="relative group rounded-xl overflow-hidden aspect-video sm:aspect-square bg-slate-200 border border-slate-200 flex flex-col justify-between shadow-2xs transition hover:shadow-xs">
                  <div className="w-full h-full relative overflow-hidden">
                    <PhotoImage
                      photo={photo}
                      alt={photo.fileName}
                      className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                    />
                    {/* 오버레이 액션 바 */}
                    <div className="absolute inset-0 bg-slate-900/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => setActivePhotoIndex(idx)}
                        className="p-1.5 rounded-lg bg-white/90 hover:bg-white text-slate-800 transition shadow-sm cursor-pointer"
                        title="확대보기"
                      >
                        <ZoomIn className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeletePhoto(photo.id)}
                        className="p-1.5 rounded-lg bg-red-600/90 hover:bg-red-600 text-white transition shadow-sm cursor-pointer"
                        title="삭제"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  {/* 메타데이터 라벨 */}
                  <div className="bg-white/90 p-1 px-1.5 border-t border-slate-100 text-[9px] text-slate-500 truncate font-semibold flex items-center justify-between">
                    <span className="truncate max-w-[60%]">{photo.fileName}</span>
                    <span className="text-[8px] font-bold text-indigo-600">{(photo.fileSize / 1024).toFixed(0)}KB</span>
                  </div>
                </div>
              ))}

              {/* 실시간 업로드 및 압축 중인 가상 카드 표출 */}
              {Object.entries(photoUploadStatuses).map(([key, rawValue]) => {
                const value = rawValue as { status: string; progress?: number; error?: string };
                if (value.status === 'uploaded') return null;
                const nameStr = key.split('_')[1] || '이미지 파일';
                return (
                  <div key={key} className="relative rounded-xl overflow-hidden aspect-video sm:aspect-square bg-slate-100 border border-slate-200/80 flex flex-col items-center justify-center p-2 text-center shadow-3xs animate-pulse">
                    <Loader2 className="h-4 w-4 text-indigo-600 animate-spin mb-1.5" />
                    <span className="text-[9px] font-black text-slate-600 truncate max-w-full px-1">{nameStr}</span>
                    <span className="text-[8.5px] font-bold text-indigo-500 mt-0.5">
                      {value.status === 'compressing' ? '압축 조율 중...' : '클라우드 업로드 중...'}
                    </span>
                    {value.error && (
                      <span className="text-[8px] font-black text-rose-500 mt-1 max-w-full truncate" title={value.error}>
                        에러: {value.error}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* 구역 F. 사고 상세 경위 및 대책 수립 기술 */}
          <div className="space-y-4">
            
            <div className="space-y-1">
              <label className="font-bold text-slate-700 text-[11px] block">사고 발생 상세 경위 <span className="text-rose-500">*</span></label>
              <textarea
                rows={4}
                placeholder="예: 정비 작업 전 주 스위치 차단을 실시하지 않고, 믹서기 청소 작업을 하던 도중 오인 가동 스위치 작동으로 인해 회전 날개에 우측 손이 끼여 절상(베임) 및 골절 사고를 초래함."
                value={accidentDescription}
                onChange={(e) => setAccidentDescription(e.target.value)}
                className="w-full text-xs font-semibold p-3 rounded-2xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 outline-none transition resize-none leading-relaxed"
              />
              {errors.accidentDescription && <p className="text-[10px] text-rose-600 font-bold mt-0.5">{errors.accidentDescription}</p>}
            </div>

            <div className="space-y-1">
              <label className="font-bold text-emerald-800 text-[11px] block">사고 재발방지대책 수립내용 <span className="text-rose-500">*</span></label>
              <textarea
                rows={4}
                placeholder="예: 1. 전 장비 정비·수리 전 LOTO(시건 잠금 및 안전 표지판) 프로세스 완벽 강제화 교육실시. 2. 오작동 방지용 이중 마그네틱 안전 인터록 차단 도어 장치 증설. 3. 원격 비상 비상정지 장치 설치."
                value={recurrencePreventionMeasures}
                onChange={(e) => setRecurrencePreventionMeasures(e.target.value)}
                className="w-full text-xs font-semibold p-3 rounded-2xl border border-slate-200 bg-emerald-50/20 focus:bg-white focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none transition resize-none leading-relaxed"
              />
              {errors.recurrencePreventionMeasures && <p className="text-[10px] text-rose-600 font-bold mt-0.5">{errors.recurrencePreventionMeasures}</p>}
            </div>

          </div>

          {/* 구역 G. 결재선 상태 및 서명란 */}
          <AccidentApprovalSection
            approval={approval}
            onChange={setApproval}
            currentUser={currentUser || { id: currentUserId, role: currentUserRole, name: currentUser?.name || '기안자' }}
            siteId={siteId}
          />

        </div>

        {/* 하단 모달 액션 영역 (Draft 및 Submit 분기 처리 완벽 지원) */}
        <div className="bg-slate-50 border-t border-slate-100 px-6 py-4 flex items-center justify-between flex-shrink-0">
          
          {/* 상태 수동 지정을 위한 제어기 */}
          <div className="flex items-center gap-2">
            <span className="font-bold text-slate-500 text-[10.5px]">작업 상태 설정:</span>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value as any)}
              className="p-1.5 rounded-lg border border-slate-200 text-xs font-bold bg-white cursor-pointer"
            >
              {STATUS_TYPES.map(st => (
                <option key={st.code} value={st.code}>{st.label}</option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="px-4 py-2 bg-slate-200 hover:bg-slate-300 text-slate-700 font-bold rounded-xl transition cursor-pointer disabled:opacity-50"
            >
              취소
            </button>
            
            {/* 임시저장 (Lenient Validation) */}
            <button
              type="button"
              onClick={(e) => handleSubmit(e, 'draft')}
              disabled={isSubmitting}
              className="px-4 py-2 bg-slate-700 hover:bg-slate-800 text-white font-bold rounded-xl shadow-xs transition cursor-pointer disabled:opacity-50"
              title="필수 기입 여부를 임시 확인하지 않고 간이 저장합니다."
            >
              임시저장 (초안)
            </button>

            {/* 등록 완료 (Strict Validation) */}
            <button
              type="button"
              onClick={(e) => handleSubmit(e, 'registered')}
              disabled={isSubmitting}
              className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-black rounded-xl shadow-sm transition flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              조사 대장 등록
            </button>
          </div>

        </div>

      </div>

      {/* 사진 확대 모달 */}
      {activePhotoIndex !== null && (
        <div className="fixed inset-0 bg-slate-950/90 backdrop-blur-md flex items-center justify-center z-[100] p-4">
          <div className="relative max-w-4xl w-full flex flex-col items-center">
            {/* 닫기 버튼 */}
            <button
              type="button"
              onClick={() => setActivePhotoIndex(null)}
              className="absolute -top-12 right-0 p-2.5 rounded-full bg-white/10 hover:bg-white/20 text-white transition cursor-pointer"
              title="닫기"
            >
              <X className="h-5 w-5" />
            </button>

            {/* 이미지 */}
            <div className="w-full aspect-video bg-black/40 rounded-3xl overflow-hidden border border-white/10 flex items-center justify-center">
              <PhotoImage
                photo={accidentScenePhotos.filter(p => !p.isDeleted)[activePhotoIndex]}
                alt="확대된 현장 사진"
                className="max-w-full max-h-[70vh] object-contain"
              />
            </div>

            {/* 메타데이터 */}
            <div className="text-white text-xs mt-4 text-center space-y-1">
              <p className="font-bold text-sm">
                {accidentScenePhotos.filter(p => !p.isDeleted)[activePhotoIndex]?.fileName}
              </p>
              <p className="text-slate-400">
                업로드: {accidentScenePhotos.filter(p => !p.isDeleted)[activePhotoIndex]?.uploadedByNameSnapshot} ({new Date(accidentScenePhotos.filter(p => !p.isDeleted)[activePhotoIndex]?.uploadedAt).toLocaleString()})
              </p>
            </div>

            {/* 네비게이션 */}
            <div className="flex items-center gap-6 mt-6">
              <button
                type="button"
                disabled={activePhotoIndex === 0}
                onClick={() => setActivePhotoIndex(prev => prev !== null ? prev - 1 : null)}
                className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold transition disabled:opacity-30 cursor-pointer"
              >
                이전 사진
              </button>
              <button
                type="button"
                disabled={activePhotoIndex === accidentScenePhotos.filter(p => !p.isDeleted).length - 1}
                onClick={() => setActivePhotoIndex(prev => prev !== null ? prev + 1 : null)}
                className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold transition disabled:opacity-30 cursor-pointer"
              >
                다음 사진
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Google 관리자 클라우드 재인증 모달 */}
      {showReauthModal && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center z-[110] p-4">
          <div className="bg-white rounded-3xl shadow-2xl border border-slate-100 max-w-md w-full overflow-hidden p-6 space-y-4">
            <div className="flex items-center gap-3 text-amber-500">
              <ShieldAlert className="w-8 h-8 shrink-0 animate-pulse" />
              <h4 className="font-black text-slate-900 text-sm">관리자 클라우드 인증이 필요합니다</h4>
            </div>
            
            <p className="text-xs text-slate-600 leading-relaxed">
              현재 앱에는 관리자로 로그인되어 있지만, Firebase 클라우드 관리자 인증(Google Login)이 완료되지 않았거나 일치하지 않습니다.
            </p>
            <p className="text-xs text-slate-600 leading-relaxed font-bold">
              사용자관리에 연결된 Google 관리자 계정으로 인증한 후 재해사고를 저장해 주십시오.
            </p>
            
            {reauthError && (
              <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-700 text-[11px] font-bold">
                {reauthError}
              </div>
            )}
            
            <div className="flex gap-2 justify-end pt-2">
              <button
                type="button"
                onClick={() => setShowReauthModal(false)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition cursor-pointer"
              >
                취소
              </button>
              
              <button
                type="button"
                onClick={handleGoogleReauth}
                disabled={isReauthorizing}
                className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black rounded-xl shadow-md transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {isReauthorizing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <KeyRound className="w-3.5 h-3.5" />
                )}
                Google 관리자 인증
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
};
