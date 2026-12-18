/**
 * @file ChecklistInput.tsx
 * @description 새로운 안전보건 정기점검 사항을 입력하거나 기존 점검 사항을 상세 편집 수정하는 폼 컴포넌트입니다.
 *             대분류별 아코디언 배치와 GPS 기반 사업장 연계, 실시간 점수 환계 및 임시저장 기능을 총망라합니다.
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { db, runWithTimeout } from '../utils/firebase';
import { InspectionRecord, ChecklistItem, Workplace, WorkplaceStatus, InspectionSignatures, CurrentUser, OfficerBonus } from '../types';
import { WORKPLACES, isHeadOfficeWorkplace } from '../data/workplaces';
import { getInitialChecklist } from '../data/initialChecklist';
import { APP_CONFIG, getGradeInfo, getSavedQuarters, saveQuarters, formatQuarterToDisplay, formatQuarterToInternal } from '../config';
import { calculateDynamicMaxScore } from '../utils/scoreHelper';
import { logFunctionCall, logEvent } from '../utils/logger';
import { mergeItemsWithTemplate, convertItemsToSnapshotAndAnswers, convertSnapshotAndAnswersToItems, migrateLegacyRecord, normalizeChecklistOrder } from '../utils/checklistSyncHelper';
import { getActiveQuestionSetVersion, mapQuestionDefinitionToChecklistItem, createSnapshotFromChecklistItems, mapSnapshotToChecklistItem } from '../utils/questionVersionService';
import { canSave, isUserAdmin } from '../utils/authHelper';
import ChecklistTemplateToolbar from './checklist/ChecklistTemplateToolbar';
import { loadFullRecordFromIndexedDB, saveFullRecordToIndexedDB, sanitizeInspectionListForLocalStorage } from '../utils/inspectionDraftStorage';
import { compressImageFile } from '../utils/imageCompression';
import { useFirebase } from './FirebaseProvider';
import { loadInspectionPhotosFromFirestore, mergeRemotePhotosIntoInspection } from '../utils/firestorePhotoStorage';
import { autoPullSingleChecklist } from '../utils/autoSyncService';
import { resolveChecklistTemplate, ChecklistTemplateSource } from '../utils/checklistTemplateResolver';
import { syncWorkplaceStatusFields } from '../utils/workplaceStatusHelper';
import { normalizeInspectionSignatures, mergeSignaturesWithoutDeletion, classifyCompletedInspectionChanges, createPostCompletionEditEntry } from '../utils/signatureUtils';
import { isInspectionLocked } from '../utils/postCompletionUtils';
import { buildScorePolicySnapshot, computeFullInspectionScoring, getWorkplaceGradeLabel, resolveCanonicalInspectionItems, normalizeInspectionAnswer } from '../utils/inspectionScoring';
import { resolveCanonicalQuestionDivision, getDivisionKoreanName } from '../utils/divisionResolver';
import PostCompletionEditModal from './PostCompletionEditModal';

/**
 * 한글, 특수문자, 공백이 포함된 체크리스트 타이틀을 Firestore 문서 ID로 사용할 수 있도록 안전하게 가공합니다.
 * - 공백은 언더스코어(_)로 통합
 * - 경로 탐색 위험 문자(/) 등 안전하지 않은 문자 제거
 * - 연속된 언더스코어 통합 및 앞뒤 공백 트리밍
 * 
 * 예시: "2026년 2분기_레미콘" => "2026년_2분기_레미콘"
 */
function encodeToSafeId(str: string): string {
  logFunctionCall('encodeToSafeId', { raw: str });
  return str
    .trim()
    .replace(/[\/\\\.?#\s]+/g, '_') // 슬래시, 역슬래시, 마침표, 물음표, 해시 및 공백을 언더스코어로 변환
    .replace(/_+/g, '_')            // 연속된 언더스코어를 단일 언더스코어로 통일
    .replace(/^_+|_+$/g, '');       // 앞뒤의 언더스코어 제거
}

/**
 * @function buildInspectionDraftKey
 * @description 임시 저장 드래프트 키를 유니크하게 생성합니다. 분기(quarter) 정보를 포함하여 교차 간섭을 완벽히 방지합니다.
 */
function buildInspectionDraftKey({
  siteId,
  quarter,
  date,
  userEmail
}: {
  siteId: string;
  quarter: string;
  date: string;
  userEmail: string;
}) {
  return [
    "inspection_draft",
    siteId,
    quarter,
    date,
    userEmail
  ].join("_");
}

/**
 * @function findAndResolveDraft
 * @description 새로운 분기형 키와 레거시 키를 모두 검색하여 올바른 분기의 임시저장 데이터(draft)를 해결 및 로드합니다.
 */
function findAndResolveDraft({
  siteId,
  quarter,
  date,
  userEmail
}: {
  siteId: string;
  quarter: string;
  date: string;
  userEmail: string;
}): { draftStr: string | null; key: string; isLegacy: boolean; legacyBypassed?: boolean } {
  const newKey = buildInspectionDraftKey({ siteId, quarter, date, userEmail });
  const newStored = localStorage.getItem(newKey);
  
  if (newStored) {
    return { draftStr: newStored, key: newKey, isLegacy: false };
  }
  
  // 만약 새로운 키에 데이터가 없다면 레거시 키 검색
  const legacyKey = `inspection_draft_${siteId}_${date}_${userEmail}`;
  const legacyStored = localStorage.getItem(legacyKey);
  
  if (legacyStored) {
    try {
      const draftObj = JSON.parse(legacyStored) as InspectionRecord;
      // 레거시 초안의 quarter와 workplaceId가 현재 요청값과 정확히 일치하는지 확인
      if (draftObj && draftObj.quarter === quarter && draftObj.workplaceId === siteId) {
        logEvent('DRAFT_COMPATIBILITY', `Migrating legacy draft key [${legacyKey}] to new format [${newKey}]`);
        // 마이그레이션 처리: 로컬스토리지에 새 키로 저장
        localStorage.setItem(newKey, legacyStored);
        return { draftStr: legacyStored, key: newKey, isLegacy: true };
      } else {
        logEvent('DRAFT_COMPATIBILITY_REJECTED', `Legacy draft found but quarter mismatch. Current selected quarter: ${quarter}, draft quarter: ${draftObj?.quarter || 'undefined'}`);
        try {
          alert(`현재 선택한 분기(${formatQuarterToDisplay(quarter)})와 일치하지 않는 이전 임시저장 자료가 발견되어 자동복원하지 않았습니다.`);
        } catch (_) {}
        return { draftStr: null, key: newKey, isLegacy: true, legacyBypassed: true };
      }
    } catch (e) {
      console.error('Failed to parse legacy draft for compatibility check', e);
    }
  }
  
  return { draftStr: null, key: newKey, isLegacy: false };
}

/**
 * @function toDeductionAmount
 * @description 입력된 재해현황 감점 수치를 양수 절대값으로 정규화하여 안전하게 반환합니다.
 *              사용자가 음수(-10)나 양수(10)를 입력하더라도 동일하게 양수(10)로 통일 보정합니다.
 * @param {unknown} value - 정형화 처리할 입력값
 * @returns {number} 정형화된 양수 감점액 수치
 */
export function toDeductionAmount(value: unknown): number {
  logFunctionCall('toDeductionAmount', { value });
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.abs(n);
}

/**
 * @function calculateDisasterDeductionAmount
 * @description 4일이상/30일이상/중대재해 항목의 입력값을 toDeductionAmount 유틸을 이용해 안전하게 양수로 합산한 총 감점액을 구합니다.
 * @param {any} deduction - 감점 설정 구조체
 * @param {boolean} useDisasterDeduction - 재해 감점 적용 여부
 * @returns {number} 양수로 정규화된 총 재해 감점액
 */
export function calculateDisasterDeductionAmount(deduction: any, useDisasterDeduction: boolean): number {
  logFunctionCall('calculateDisasterDeductionAmount', { useDisasterDeduction });
  if (!useDisasterDeduction || !deduction) return 0;

  const days4 = toDeductionAmount(deduction.days4PaidLeaveCount);
  const days30 = toDeductionAmount(deduction.days30PaidLeaveCount);
  const major = toDeductionAmount(
    deduction.majorAccidentDeductionScore !== undefined
      ? deduction.majorAccidentDeductionScore
      : deduction.majorAccidentExist
        ? 30
        : 0
  );

  return days4 + days30 + major;
}
import { ArrowLeft, Save, FileCheck, AlertTriangle, Image as ImageIcon, X, Trash2, HelpCircle, Lock, Unlock, RefreshCw, Eye, EyeOff, FolderMinus, FolderOpen, ArrowRight, CheckCircle, Layers, RefreshCw as RefreshIcon } from 'lucide-react';
import WorkplaceStatusTab, { getInitialWorkplaceStatus } from './WorkplaceStatusTab';
import { SignaturePad } from './SignaturePad';
import ChecklistItemMobile from './ChecklistItemMobile';
import { savePhotoLocally, deletePhotoLocally } from '../utils/photoStorage';
import { dedupePhotosByContent, getPhotoDisplaySrc, getChecklistPhotoDedupeKey, dedupeChecklistPhotos, normalizeInspectionPhotosBeforeSave, getInspectionRiskPhotos } from '../utils/photoUtils';
import { ensureFirebaseAuth } from '../utils/firebase';

/**
 * @function mergeDrivePhotosByItemId
 * @description 로컬 저장소 기록과 클라우드 원격 기록의 사진 메타데이터를 병합합니다.
 *              Firestore에 driveFileId가 있는 사진이 있고 로컬에 없으면 원격 사진을 로컬에 병합하여 복원합니다.
 * @param {any} localRecord - 로컬 IndexedDB에서 로드된 점검 기록
 * @param {any} remoteRecord - 원격 Firestore에서 로드된 점검 기록
 * @returns {any} 사진 데이터가 완벽하게 병합된 레코드 객체
 */
export function mergeDrivePhotosByItemId(localRecord: any, remoteRecord: any): any {
  logFunctionCall('ChecklistInput.mergeDrivePhotosByItemId', {
    localId: localRecord?.id,
    remoteId: remoteRecord?.id,
  });

  if (!localRecord) return remoteRecord;
  if (!remoteRecord) return localRecord;

  const mergedRecord = { ...localRecord };

  // 1. items 내부의 riskControlPhotos 병합
  const remoteItems = Array.isArray(remoteRecord.items) ? remoteRecord.items : [];
  const remoteItemsMap = new Map<string, any>(
    remoteItems.map((item: any) => [item.id || item.itemId || item.checklistItemId, item])
  );

  if (Array.isArray(localRecord.items)) {
    mergedRecord.items = localRecord.items.map((localItem: any) => {
      const itemId = localItem.id || localItem.itemId || localItem.checklistItemId;
      const remoteItem: any = remoteItemsMap.get(itemId);

      const localPhotos = getInspectionRiskPhotos({ riskControlPhotos: localItem.riskControlPhotos || [] });
      const remotePhotos = getInspectionRiskPhotos({ riskControlPhotos: remoteItem?.riskControlPhotos || [] });

      const mergedPhotos = dedupeChecklistPhotos([
        ...localPhotos,
        ...remotePhotos,
      ]).map((p: any) => ({
        ...p,
        itemId: p.itemId || itemId,
        checklistItemId: p.checklistItemId || itemId,
        originalItemId: p.originalItemId || itemId,
        linkedItemId: p.linkedItemId || itemId,
        provider: p.provider || (p.driveFileId ? 'google_drive' : 'local'),
        photoType: p.photoType || 'inspection_risk_control',
        proxyUrl: p.proxyUrl || (
          p.driveFileId
            ? `/api/google-drive/photo?fileId=${encodeURIComponent(p.driveFileId)}`
            : ''
        ),
      }));

      return {
        ...localItem,
        riskControlPhotos: mergedPhotos,
      };
    });
  }

  // 2. answers 맵 내부의 riskControlPhotos 병합
  const localAnswers = { ...(localRecord.answers || {}) };
  const remoteAnswers = remoteRecord.answers || {};

  for (const [key, remoteAns] of Object.entries(remoteAnswers)) {
    const localAns = localAnswers[key] || { questionId: key };
    const localPhotos = getInspectionRiskPhotos({ riskControlPhotos: localAns.riskControlPhotos || [] });
    const remotePhotos = getInspectionRiskPhotos({ riskControlPhotos: (remoteAns as any)?.riskControlPhotos || [] });

    const mergedPhotos = dedupeChecklistPhotos([
      ...localPhotos,
      ...remotePhotos,
    ]).map((p: any) => ({
      ...p,
      itemId: p.itemId || key,
      checklistItemId: p.checklistItemId || key,
      originalItemId: p.originalItemId || key,
      linkedItemId: p.linkedItemId || key,
      provider: p.provider || (p.driveFileId ? 'google_drive' : 'local'),
      photoType: p.photoType || 'inspection_risk_control',
      proxyUrl: p.proxyUrl || (
        p.driveFileId
          ? `/api/google-drive/photo?fileId=${encodeURIComponent(p.driveFileId)}`
          : ''
      ),
    }));

    localAnswers[key] = {
      ...localAns,
      riskControlPhotos: mergedPhotos,
    };
  }

  mergedRecord.answers = localAnswers;
  return mergedRecord;
}

interface ChecklistInputProps {
  editRecordId: string | null;
  onSave: (record: InspectionRecord, mode?: 'manual-save' | 'draft-save-and-exit' | 'final-submit' | boolean, forceAlert?: boolean, preserveScreen?: boolean) => any;
  onCancel: () => void;
  currentUser?: CurrentUser | null;
  showToast?: (message: string, type?: 'success' | 'error' | 'info' | 'warning') => void;
  onDirtyChange?: (isDirty: boolean) => void;
}

export default function ChecklistInput({ editRecordId, onSave, onCancel, currentUser, showToast: parentShowToast, onDirtyChange }: ChecklistInputProps) {
  const { isOnline, isQuotaExceeded, setIsQuotaExceeded } = useFirebase();
  // 1-1. 고유하고 고정된 점검 ID, 저장 상태 및 변경 추적용 Ref 선언 (실시간 자동저장 무한루프 차단 및 실지 지표 제공)
  const [recordId] = useState<string>(() => editRecordId || `INSP-${Date.now()}`);
  const [savingStatus, setSavingStatus] = useState<'saved' | 'saving' | 'error' | 'idle'>('idle');
  const [autoSaveError, setAutoSaveError] = useState<string | null>(null);
  const lastSavedJsonRef = useRef<string>('');
  const isInitializedRef = useRef(false);
  const loadedRecordRef = useRef<InspectionRecord | null>(null);

  // 수동 저장 및 변경 감지(isDirty) 관련 상태 추가 - 요구사항 5, 6
  const [isDirty, setIsDirty] = useState<boolean>(false);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);

  // 1-2. 기본 정보 및 동적 시기 상태 선언 (사업장 권한인 경우 최초 세팅 강제)
  const [selectedWpId, setSelectedWpId] = useState<string>(() => {
    if (currentUser?.role === 'site' && currentUser?.siteName) {
      const match = WORKPLACES.find(w => w.name === currentUser.siteName);
      return match ? match.id : '';
    }
    return '';
  });
  const [date, setDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [quarter, setQuarter] = useState<string>('');
  const [quartersList, setQuartersList] = useState<string[]>([]);
  // 관리자가 이 화면에서 평가표를 저장하면 증가시켜 평가표를 다시 불러옵니다.
  const [templateReloadKey, setTemplateReloadKey] = useState<number>(0);
  const [status, setStatus] = useState<'작성중' | '완료' | '반려'>('작성중');
  const [saveState, setSaveState] = useState<string>('저장 필요');
  
  // 평가문항 버전 관리 상태 추가
  const [questionSetVersionId, setQuestionSetVersionId] = useState<string>('');
  const [questionSetVersion, setQuestionSetVersion] = useState<number>(1);
  const [questionSetVersionName, setQuestionSetVersionName] = useState<string>('');
  const [templateScope, setTemplateScope] = useState<'global' | 'industry' | 'site' | 'custom'>('global');
  const [templateSource, setTemplateSource] = useState<ChecklistTemplateSource>('none');
  const [hasDraftOnly, setHasDraftOnly] = useState<boolean>(false);
  const [isTemplateLoading, setIsTemplateLoading] = useState<boolean>(false);
  const [templateError, setTemplateError] = useState<string | null>(null);
  
  // 점검자
  const [inspectorTeamLeader, setInspectorTeamLeader] = useState<string>('');
  const [inspectorPrimary, setInspectorPrimary] = useState<string>('');
  const [inspectorSecondary, setInspectorSecondary] = useState<string>('');
  
  // 수검자
  const [auditedGeneralManager, setAuditedGeneralManager] = useState<string>('');
  const [auditedSafetyOfficer, setAuditedSafetyOfficer] = useState<string>('');
  const [auditedSupervisor, setAuditedSupervisor] = useState<string>('');

  // 전자서명
  const [signatures, setSignatures] = useState<InspectionSignatures>({});

  // 삭제 처리된 사진들의 고유 키(UUID 및 내용 기반 중복제거 키) tombstone 목록 관리
  const [deletedPhotoKeys, setDeletedPhotoKeys] = useState<string[]>([]);
  const [deletedPhotoItemLinks, setDeletedPhotoItemLinks] = useState<{ itemId: string; photoKey: string; deletedAt: string; }[]>([]);

  /**
   * @function handleSaveSignature
   * @description 특정 역할의 전자 서명 저장을 처리하고 관련 직책자 정보도 동기화합니다.
   * @param {keyof InspectionSignatures} role - 직책 구분
   * @param {string} name - 서명자 실명
   * @param {string} image - Base64 서명 이미지
   * @param {string} time - 서명 일시
   */
  const handleSaveSignature = (role: keyof InspectionSignatures, name: string, image: string, time: string) => {
    logFunctionCall('ChecklistInput.handleSaveSignature', { role, name, time });
    
    // 1. 이름 성명 정보 동기화
    if (role === 'inspectorTeamLeader') setInspectorTeamLeader(name);
    else if (role === 'inspectorPrimary') setInspectorPrimary(name);
    else if (role === 'inspectorSecondary') setInspectorSecondary(name);
    else if (role === 'auditedSupervisor') setAuditedSupervisor(name);
    else if (role === 'auditedSafetyOfficer') setAuditedSafetyOfficer(name);
    else if (role === 'auditedGeneralManager') setAuditedGeneralManager(name);

    // 2. 서명 오브젝트 적재
    setSignatures(prev => ({
      ...prev,
      [role]: {
        signerName: name,
        signatureImage: image,
        signedAt: time
      }
    }));
  };

  /**
   * @function handleClearSignature
   * @description 특정 역할의 전자 서명을 제거합니다.
   * @param {keyof InspectionSignatures} role - 직책 구분
   */
  const handleClearSignature = (role: keyof InspectionSignatures) => {
    logFunctionCall('ChecklistInput.handleClearSignature', { role });
    setSignatures(prev => {
      const copy = { ...prev };
      delete copy[role];
      return copy;
    });
  };

  // 2. 체크리스트 데이터 및 탭 배치
  const [items, setItems] = useState<ChecklistItem[]>([]);
  const [selectedTab, setSelectedTab] = useState<'SYSTEM' | 'HAZARD' | 'OFFICER' | 'DISASTER'>('SYSTEM');

  // 3. 재해 감점 상태 (직접 입력값 및 양/음수 기입 호환)
  const [deduction, setDeduction] = useState({
    days4PaidLeaveCount: 0,
    days30PaidLeaveCount: 0,
    majorAccidentExist: false,
    majorAccidentDeductionScore: 0
  });

  // 3-2. 안전보건직책자 가점 상태 (0점 또는 5점, 자격증명 텍스트)
  const [officerBonus, setOfficerBonus] = useState<OfficerBonus>({
    generalManagerBonus: 0,
    generalManagerCert: '',
    safetyManagerBonus: 0,
    safetyManagerCert: '',
    supervisorBonus: 0,
    supervisorCert: ''
  });

  // 3-3. 가점 및 감점 참여/제외 설정 (문항관리 템플릿 연계)
  const [useOfficerBonus, setUseOfficerBonus] = useState<boolean>(true);
  const [useDisasterDeduction, setUseDisasterDeduction] = useState<boolean>(true);

  /**
   * 미입력 필수 점검문항 강조 표시를 위한 일시적 하이라이트 타겟 상태값
   */
  const [highlightedItemId, setHighlightedItemId] = useState<string | null>(null);
  const [isPostEditOpen, setIsPostEditOpen] = useState<boolean>(false);
  const [isFormUnlocked, setIsFormUnlocked] = useState<boolean>(false);

  // 1.1. 토스트 알림 상태 및 이펙트 설정
  const [notification, setNotification] = useState<{
    message: string;
    type: 'success' | 'error' | 'info' | 'warning';
  } | null>(null);

  /**
   * @function showToast
   * @description 화면 상단에 경고/알림 메세지를 아름다운 토스트 형식으로 출력하며, 일정 시간 후 자동으로 기화 소멸시킵니다.
   * @param {string} message - 노출시킬 메세지 본문
   * @param {'success' | 'error' | 'info' | 'warning'} type - 알림 종류
   */
  const showToast = (message: string, type: 'success' | 'error' | 'info' | 'warning' = 'info') => {
    logFunctionCall('ChecklistInput.showToast', { message, type });
    setNotification({ message, type });
    if (parentShowToast) {
      parentShowToast(message, type);
    }
  };

  useEffect(() => {
    if (notification) {
      const timer = setTimeout(() => {
        setNotification(null);
      }, 5000);
      return () => clearTimeout(timer);
    }
  }, [notification]);

  // 4. 첨부 이미지 파일 리스트 (Base64)
  const [photos, setPhotos] = useState<string[]>([]);
  const [generalRequirement, setGeneralRequirement] = useState<string>('');

  // 5. 사업장 현황 상태 (PDF 이미지 기반)
  const [workplaceStatus, setWorkplaceStatus] = useState<WorkplaceStatus>(() => syncWorkplaceStatusFields(getInitialWorkplaceStatus()));

  // 6. 모바일 점검 UX 개선 전용 필터 및 제어 상태
  const [viewUnenteredOnly, setViewUnenteredOnly] = useState<boolean>(false);
  const [viewPoorOnly, setViewPoorOnly] = useState<boolean>(false);
  const [isAutoCollapseEnabled, setIsAutoCollapseEnabled] = useState<boolean>(true); // 기본적으로 접기 기능을 켜서 깔끔하게 축소 관리
  const [isAutoAdvanceEnabled, setIsAutoAdvanceEnabled] = useState<boolean>(true); // 모바일 편의를 위해 자동 이동을 기본 켬
  const [autoSaveTime, setAutoSaveTime] = useState<string>('');

  // 자동 임시저장 디바운싱 타이머 레퍼런스
  const autoSaveTimerRef = useRef<any>(null);

  // 편집 모드 리로딩 유도
  /**
   * @function loadInspectionRecord
   * @description 지정된 고유 inspectionId를 인계받아 해당되는 기존 등록 점검기록 혹은 초안 데이터를 완벽히 원 복원하여 UI 상태들에 충족 연동합니다.
   * @param {string} inspectionId - 로드할 대상 점검 데이터 ID
   * @returns {Promise<boolean>} 로드 완수 성공 여부
   */
  const isFullInspectionRecord = (record: any): boolean => {
    if (!record) return false;
    const itemsCount = Array.isArray(record?.items) ? record.items.length : 0;
    const hasAnswers = Array.isArray(record?.items) && record.items.some((i: any) => normalizeInspectionAnswer(i.selectedAnswer || i.rating));
    const snapshotCount = Array.isArray(record?.checklistSnapshot) ? record.checklistSnapshot.length : 0;
    const answersCount = record?.answers ? Object.keys(record.answers).length : 0;
    const maxTarget = Math.max(snapshotCount, answersCount);

    // items 배열이 비어있거나(Firestore 경량화 문서 등), 스냅샷/답변 수 대비 결손된 경우(예: 8문항 vs 143문항)
    // 화면 표시를 위해 전체 143문항 hydration이 필요하므로 완전한 로컬 레코드가 아님
    if (itemsCount === 0) return false;
    if (maxTarget > 15 && itemsCount < maxTarget) return false;
    return itemsCount > 0 && hasAnswers;
  };

  const loadInspectionRecord = async (inspectionId: string): Promise<boolean> => {
    logFunctionCall('loadInspectionRecord', { inspectionId });
    if (!inspectionId) return false;
    
    try {
      // 1. IndexedDB에서 가장 먼저 전체 복원 로드 시도
      const localRecord = await loadFullRecordFromIndexedDB(inspectionId);
      let record = localRecord;

      // [Auto Sync Integration] 원격 클라우드의 최신 수정본 여부 확인 및 병합
      let isRemoteNewer = false;
      if (currentUser) {
        try {
          const freshRecord = await autoPullSingleChecklist(db, inspectionId, currentUser);
          if (freshRecord) {
            const localTime = localRecord && localRecord.updatedAt ? new Date(localRecord.updatedAt).getTime() : 0;
            const remoteTime = freshRecord.updatedAt ? new Date(freshRecord.updatedAt).getTime() : 0;

            if (remoteTime > localTime) {
              isRemoteNewer = true;
              // 원격이 최신이므로 원격을 베이스로 하되 로컬 사진도 병합
              record = mergeDrivePhotosByItemId(freshRecord, localRecord);
              console.log('[LOAD_MERGE] Remote record is newer. Using remote as base and merged photos.');
            } else {
              // 로컬이 최신이므로 로컬을 베이스로 하되 원격 사진을 병합
              record = mergeDrivePhotosByItemId(localRecord, freshRecord);
              console.log('[LOAD_MERGE] Local record is newer. Using local as base and merged photos.');
            }
          }
        } catch (syncErr) {
          console.warn('[ChecklistInput] Failed to auto pull single record on load:', syncErr);
        }
      }
      
      // 2. 만약 IndexedDB에 없으면 Firestore 또는 parent의 inspections (혹은 localStorage)에서 불러옴
      if (!record) {
        console.log(`[DRAFT_RECOVERY] Draft not found in IndexedDB. Trying fallback storages...`);
        
        // Firestore fallback
        try {
          const docRef = doc(db, 'inspections', inspectionId);
          const docSnap = await runWithTimeout(getDoc(docRef), 2000);
          if (docSnap.exists()) {
            record = docSnap.data() as any;
            console.log(`[DRAFT_RECOVERY] Loaded record from Firestore: ${inspectionId}`);
          }
        } catch (firestoreErr) {
          console.warn('[DRAFT_RECOVERY] Firestore load failed:', firestoreErr);
        }
      }

      // 3. 만약 여전히 없거나 items가 온전치 않으면 localStorage 및 종합 복구 가동
      if (!record || !isFullInspectionRecord(record)) {
        try {
          const stored = localStorage.getItem(APP_CONFIG.STORAGE_KEYS.INPECTIONS);
          let localCandidate: any = null;
          if (stored) {
            const records = JSON.parse(stored) as InspectionRecord[];
            localCandidate = records.find(r => r.id === inspectionId);
          }
          const { hydrateOrRecoverFullInspectionRecord } = await import('../utils/inspectionRecoveryService');
          const recovered = await hydrateOrRecoverFullInspectionRecord(db, inspectionId, record || localCandidate);
          if (recovered) {
            record = recovered;
            console.log('[DRAFT_RECOVERY] Successfully recovered and hydrated complete record for editing:', inspectionId);
          }
        } catch (recoverErr) {
          console.error('[DRAFT_RECOVERY_ERR]', recoverErr);
        }
      }

      if (!record) {
        showToast('점검 상세 데이터를 찾을 수 없습니다.', 'error');
        return false;
      }

      // 11. 편집 진입 시 데이터 무결성 검증 로그 추가
      console.log(`[DATA_INTEGRITY_CHECK] Loading Record ID: ${record.id}`);
      console.log(`- workplaceId: ${record.workplaceId}, workplaceName: ${record.workplaceName}`);
      console.log(`- items count: ${record.items?.length || 0}`);
      console.log(`- checklistSnapshot count: ${record.checklistSnapshot?.length || 0}`);
      console.log(`- answers keys count: ${Object.keys(record.answers || {}).length}`);
      
      // 마이그레이션 실행
      record = migrateLegacyRecord(record);

      // 사진 중복 및 오부착 방지를 위한 불러오기 정상화 정규화 (Load Normalization)
      try {
        const { normalizeItemPhotoLinksAfterLoad } = await import('../utils/photoUtils');
        record = normalizeItemPhotoLinksAfterLoad(record);
        console.log('[LOAD_NORMALIZATION_SUCCESS] Normalization applied on load. Unlinked photos count:', record.unlinkedPhotos?.length || 0);
      } catch (normErr) {
        console.error('Failed to normalize photo links after load:', normErr);
      }

      if (isRemoteNewer) {
        setSaveState('클라우드 최신 데이터 불러옴');
      } else {
        setSaveState('이 PC의 저장본이 최신입니다');
      }

      // 원격 Firestore에서 격리 저장된 분할 사진들 로딩하여 병합 복원
      let remotePhotos: any[] = [];
      let quotaExceededDuringLoad = false;
      try {
        if (!isQuotaExceeded) {
          remotePhotos = await loadInspectionPhotosFromFirestore(db, inspectionId);
          console.log(`[PHOTO_RESTORE] Loaded ${remotePhotos.length} photos from Firestore for record ${inspectionId}`);
        } else {
          quotaExceededDuringLoad = true;
        }
      } catch (err: any) {
        console.error('[PHOTO_RESTORE] Failed to load photos from Firestore', err);
        if (err?.message?.includes('quota') || err?.code === 'resource-exhausted') {
          quotaExceededDuringLoad = true;
          if (setIsQuotaExceeded) {
            setIsQuotaExceeded(true);
          }
        }
      }

      if (quotaExceededDuringLoad) {
        showToast('클라우드 사용량 제한으로 사진 데이터의 일부를 불러오지 못했습니다.', 'warning');
      }

      // 원격 분할 사진만 병합 복원 (개선조치 사진 절대 차단)
      try {
        const { mergePhotosIntoInspectionItems } = await import('../utils/photoUtils');
        
        record = mergePhotosIntoInspectionItems({
          inspection: record,
          remotePhotos,
          correctiveActions: []
        });
        console.log(`[PHOTO_RESTORE_COMPREHENSIVE] Merged ${remotePhotos.length} remote photos into inspection items without corrective actions.`);

        console.log('[INSPECTION_PHOTO_PURPOSE_VERIFY]', {
          inspectionId,
          items: (record.items || []).map((item: any) => ({
            itemId: item.id || item.itemId,
            riskCount: item.riskControlPhotos?.length || 0,
            wrongCompletionPhotos: (item.riskControlPhotos || []).filter((p: any) =>
              p.photoType === 'improvement_completion' ||
              p.ownerType === 'improvement_action' ||
              p.actionId ||
              p.improvementActionId
            ).length,
            driveFileIds: (item.riskControlPhotos || []).map((p: any) => p.driveFileId).filter(Boolean),
          })),
        });
      } catch (compreErr) {
        console.error('[PHOTO_RESTORE_COMPREHENSIVE_ERR] Comprehensive merge failed:', compreErr);
        if (remotePhotos.length > 0) {
          record = mergeRemotePhotosIntoInspection(record, remotePhotos);
        }
      }

      // 즉시 IndexedDB 백업을 병합완료 기록으로 보강
      try {
        await saveFullRecordToIndexedDB(record, 'synced');
        console.log('[PHOTO_RESTORE_CACHE] Caching merged inspection record to IndexedDB');
      } catch (cacheErr) {
        console.error('[PHOTO_RESTORE_CACHE] Failed to cache merged record:', cacheErr);
      }

      // localStorage draft 백업 병합 체크 (Requirement 5)
      const userEmail = currentUser?.email || 'anonymous';
      const { draftStr: storedDraftStr, key: draftKey } = findAndResolveDraft({
        siteId: record.workplaceId,
        quarter: record.quarter || quarter,
        date: record.date,
        userEmail
      });
      if (storedDraftStr) {
        try {
          const draft = JSON.parse(storedDraftStr) as InspectionRecord;
          const draftUpdatedAt = new Date(draft.updatedAt || 0).getTime();
          const recordUpdatedAt = new Date(record.updatedAt || 0).getTime();

          const draftTotal =
            draft.items?.length ||
            draft.checklistSnapshot?.length ||
            Object.keys(draft.answers || {}).length ||
            0;

          const recordTotal =
            record.items?.length ||
            record.checklistSnapshot?.length ||
            Object.keys(record.answers || {}).length ||
            0;

          if (
            draft.id === record.id &&
            draftUpdatedAt > recordUpdatedAt &&
            draftTotal >= recordTotal &&
            (draft.completedCount || 0) >= (record.completedCount || 0)
          ) {
            record = draft;
            console.log('[STALE_DRAFT_OVERWRITE] Overwrote record with newer and complete local storage draft.');
          } else {
            console.warn('[STALE_DRAFT_IGNORED]', {
              draftTotal,
              recordTotal,
              draftCompleted: draft.completedCount,
              recordCompleted: record.completedCount
            });
          }
        } catch (e) {
          console.error('Failed to parse draft for stale draft check:', e);
        }
      }
      
      setSelectedWpId(record.workplaceId || '');
      setDate(record.date || '');
      setQuarter(record.quarter || '');
      setStatus(record.status);
      setSaveState(record.status === '완료' ? '최종저장 완료' : '임시저장 완료');
      setInspectorTeamLeader(record.inspectorTeamLeader);
      setInspectorPrimary(record.inspectorPrimary);
      setInspectorSecondary(record.inspectorSecondary);
      setAuditedGeneralManager(record.auditedGeneralManager);
      setAuditedSafetyOfficer(record.auditedSafetyOfficer);
      setAuditedSupervisor(record.auditedSupervisor);
      
      // 평가문항 버전 상태 복원
      setQuestionSetVersionId(record.questionSetVersionId || 'VER_DEFAULT_2026_V1');
      setQuestionSetVersion(record.questionSetVersion || 1);
      setQuestionSetVersionName(record.questionSetVersionName || '2026년 정기 점검표 기본본 v1');
      
      const loadedTombstones = Array.isArray(record.deletedPhotoKeys) ? record.deletedPhotoKeys : [];
      setDeletedPhotoKeys(loadedTombstones);
      const loadedItemLinks = Array.isArray(record.deletedPhotoItemLinks) ? record.deletedPhotoItemLinks : [];
      setDeletedPhotoItemLinks(loadedItemLinks);
      
      let finalItemsList = resolveCanonicalInspectionItems(record);
      console.log(`[CANONICAL_RESTORE] Hydrated canonical checklist items using resolveCanonicalInspectionItems. Count: ${finalItemsList.length}`);

      // Ensure finalItemsList is updated with remote photos only (corrective actions strictly excluded)
      try {
        const { mergePhotosIntoInspectionItems } = await import('../utils/photoUtils');

        const updatedRecord = mergePhotosIntoInspectionItems({
          inspection: { ...record, deletedPhotoKeys: loadedTombstones, items: finalItemsList },
          remotePhotos,
          correctiveActions: []
        });
        finalItemsList = updatedRecord.items || [];
      } catch (finalMergeErr) {
        console.error('[FINAL_ITEMS_MERGE_ERR]', finalMergeErr);
      }

      setItems(finalItemsList);
      console.log(`[로드 복원 완료] 최종 병합 문항 수: ${finalItemsList.length}`);

      console.log('[INSPECTION_LOAD_VERIFY]', {
        id: record.id,
        totalItems: record.items?.length || 0,
        snapshotLength: record.checklistSnapshot?.length || 0,
        answersLength: Object.keys(record.answers || {}).length,
        completedCount: record.completedCount || 0,
        first10: (record.items || []).slice(0, 10).map((i: any) => ({
          id: i.id,
          no: i.no,
          displayNo: i.displayNo,
          sortOrder: i.sortOrder,
          order: i.order,
          selectedAnswer: i.selectedAnswer,
          item: i.item || i.question
        }))
      });
      
      setDeduction({
        days4PaidLeaveCount: record.deduction.days4PaidLeaveCount || 0,
        days30PaidLeaveCount: record.deduction.days30PaidLeaveCount || 0,
        majorAccidentExist: record.deduction.majorAccidentExist || false,
        majorAccidentDeductionScore: record.deduction.majorAccidentDeductionScore !== undefined 
          ? record.deduction.majorAccidentDeductionScore 
          : (record.deduction.majorAccidentExist ? 30 : 0)
      });
      
      setOfficerBonus(record.officerBonus || {
        generalManagerBonus: 0,
        generalManagerCert: '',
        safetyManagerBonus: 0,
        safetyManagerCert: '',
        supervisorBonus: 0,
        supervisorCert: ''
      });
      
      setPhotos(record.photos || []);
      setGeneralRequirement(record.generalRequirement || '');
      setWorkplaceStatus(syncWorkplaceStatusFields(record.workplaceStatus || getInitialWorkplaceStatus()));
      
      const normalizedLoadedSigs = normalizeInspectionSignatures(
        record.signatures || record.approvalSignatures || record.signatureData
      );
      setSignatures(normalizedLoadedSigs);
      loadedRecordRef.current = {
        ...record,
        signatures: normalizedLoadedSigs
      };
      
      if (record.useOfficerBonus !== undefined) {
        setUseOfficerBonus(record.useOfficerBonus);
      }
      if (record.useDisasterDeduction !== undefined) {
        setUseDisasterDeduction(record.useDisasterDeduction);
      }
      
      console.log(`[로드 성공] ${inspectionId}`);
      isInitializedRef.current = true;
      return true;
    } catch (err) {
      console.error("[로드 실패]", err);
      return false;
    }
  };

  useEffect(() => {
    logEvent('INPUT', 'Loading state for ChecklistInput', { editRecordId });
    if (isInitializedRef.current && editRecordId === recordId) {
      logEvent('INPUT', 'Skipping loadQuarters and record reload because record is already initialized and matches current id.');
      return;
    }
    
    const loadQuartersFromFirestore = async () => {
      let activeQuarters = getSavedQuarters();
      try {
        const docRef = doc(db, 'checklist_templates', 'global_quarters');
        const docSnap = await runWithTimeout(getDoc(docRef), 1500);
        if (docSnap.exists()) {
          const data = docSnap.data();
          if (data && Array.isArray(data.quarters)) {
            const standardized = data.quarters.map((q: string) => formatQuarterToInternal(q));
            const uniqueQuarters = Array.from(new Set(standardized)) as string[];
            if (uniqueQuarters.length > 0) {
              activeQuarters = uniqueQuarters;
              saveQuarters(uniqueQuarters);
              logEvent('INPUT_SYNC', `Loaded quarters list from Firestore: ${uniqueQuarters.join(', ')}`);
            }
          }
        }
      } catch (err) {
        console.warn('Failed to load quarters list from Firestore in ChecklistInput, falling back to local storage:', err);
      }
      
      setQuartersList(activeQuarters);
      
      if (editRecordId) {
        loadInspectionRecord(editRecordId).catch(err => {
          console.error("Failed to load inspection record in effect:", err);
        });
      } else {
        if (activeQuarters.length > 0) {
          setQuarter(activeQuarters[0]);
        } else {
          setQuarter(APP_CONFIG.DEFAULT_QUARTER);
        }
        
        const storedGlobal = localStorage.getItem(APP_CONFIG.STORAGE_KEYS.WORKPLACE_STATUS || 'safety_guardians_global_workplace_status');
        if (storedGlobal) {
          try {
            setWorkplaceStatus(JSON.parse(storedGlobal) as WorkplaceStatus);
            logEvent('INPUT', 'Loaded global persistent workplace status for new inspection');
          } catch (e) {
            setWorkplaceStatus(getInitialWorkplaceStatus());
          }
        } else {
          setWorkplaceStatus(getInitialWorkplaceStatus());
        }
        // 신규 점검 마운트 완료 표시 - 요구사항 5, 6
        isInitializedRef.current = true;
      }
    };

    loadQuartersFromFirestore();
  }, [editRecordId]);

  // 부모 컴포넌트에 dirty 상태 전파 - 요구사항 5, 6
  useEffect(() => {
    logFunctionCall('[DIRTY_CHANGED]', { isDirty });
    console.log('[DIRTY_CHANGED] Status:', isDirty);
    if (onDirtyChange) {
      onDirtyChange(isDirty);
    }
  }, [isDirty, onDirtyChange]);

  // 브라우저 닫기/새로고침 가드 - 요구사항 6
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty) {
        e.preventDefault();
        e.returnValue = '저장되지 않은 변경사항이 있습니다. 정말로 이탈하시겠습니까?';
        return '저장되지 않은 변경사항이 있습니다. 정말로 이탈하시겠습니까?';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty]);

  /**
   * 신규 점검 작성 시, 선택된 사업장에 부합하는 개별 설비/조직 현황 기입본을 실시간으로 가져와 바인딩하는 반응형 이펙트입니다.
   * 이때 안전보건총괄책임자, 안전보건관리담당자, 관리감독자명 정보를 함께 폼 레이아웃 상에 자동으로 탑재합니다.
   */
  useEffect(() => {
    if (editRecordId) return; // 편집 모드일 때는 점검 기록에 저장된 원본 스냅샷을 훼손치 않고 보존
    if (!selectedWpId) return;

    logFunctionCall('ChecklistInput.loadSpecificWorkplaceStatus', { selectedWpId });
    
    // 1. 사업장별 개별 데이터 맵 조회
    const storedMap = localStorage.getItem('safety_guardians_workplace_status_map');
    let loadedStatus: WorkplaceStatus | null = null;
    
    if (storedMap) {
      try {
        const map = JSON.parse(storedMap) as Record<string, WorkplaceStatus>;
        if (map[selectedWpId]) {
          loadedStatus = map[selectedWpId];
        }
      } catch (e) {
        console.error('Failed to parse workplace status map inside ChecklistInput', e);
      }
    }
    
    if (loadedStatus) {
      setWorkplaceStatus(loadedStatus);
      setAuditedGeneralManager(loadedStatus.generalManager?.name || '');
      setAuditedSafetyOfficer(loadedStatus.safetyManager?.name || '');
      setAuditedSupervisor(loadedStatus.supervisor?.name || '');
      logEvent('INPUT', `Loaded workplace-specific status and safety officers for [${selectedWpId}] into new inspection.`);
    } else {
      // 2. 글로벌 폴백 조회
      const storedGlobal = localStorage.getItem(APP_CONFIG.STORAGE_KEYS.WORKPLACE_STATUS || 'safety_guardians_global_workplace_status');
      if (storedGlobal) {
        try {
          const parsedGlobal = JSON.parse(storedGlobal) as WorkplaceStatus;
          setWorkplaceStatus(parsedGlobal);
          setAuditedGeneralManager(parsedGlobal.generalManager?.name || '');
          setAuditedSafetyOfficer(parsedGlobal.safetyManager?.name || '');
          setAuditedSupervisor(parsedGlobal.supervisor?.name || '');
          logEvent('INPUT', `Loaded global fallback status and safety officers for [${selectedWpId}] into new inspection.`);
        } catch (e) {
          const initial = getInitialWorkplaceStatus();
          setWorkplaceStatus(initial);
          setAuditedGeneralManager(initial.generalManager?.name || '');
          setAuditedSafetyOfficer(initial.safetyManager?.name || '');
          setAuditedSupervisor(initial.supervisor?.name || '');
        }
      } else {
        const initial = getInitialWorkplaceStatus();
        setWorkplaceStatus(initial);
        setAuditedGeneralManager(initial.generalManager?.name || '');
        setAuditedSafetyOfficer(initial.safetyManager?.name || '');
        setAuditedSupervisor(initial.supervisor?.name || '');
      }
    }
  }, [selectedWpId, editRecordId]);

  /**
   * 점검 기록 작성/수정 중 대상 사업장 셀렉트박스를 변경하였을 때 호출됩니다.
   * 선택된 사업장 고유 ID를 업데이트하고, 해당 사업장의 법정 담당자 선임 현황 정보를
   * 조회하여 점검 기본정보의 안전보건총괄책임자, 안전보건관리담당자, 관리감독자명을 자동으로 끌어옵니다.
   * 
   * @param {string} wpId 선택된 사업장 고유 ID
   */
  const handleWorkplaceChange = (wpId: string) => {
    logFunctionCall('ChecklistInput.handleWorkplaceChange', { wpId });
    setSelectedWpId(wpId);
    
    if (!wpId) {
      setAuditedGeneralManager('');
      setAuditedSafetyOfficer('');
      setAuditedSupervisor('');
      setWorkplaceStatus(getInitialWorkplaceStatus());
      return;
    }

    // 사업장별 현황 기입본 로드
    const storedMap = localStorage.getItem('safety_guardians_workplace_status_map');
    let loadedStatus: WorkplaceStatus | null = null;
    
    if (storedMap) {
      try {
        const map = JSON.parse(storedMap) as Record<string, WorkplaceStatus>;
        if (map[wpId]) {
          loadedStatus = map[wpId];
        }
      } catch (e) {
        console.error('Failed to parse workplace status map inside handleWorkplaceChange', e);
      }
    }
    
    if (loadedStatus) {
      setWorkplaceStatus(loadedStatus);
      setAuditedGeneralManager(loadedStatus.generalManager?.name || '');
      setAuditedSafetyOfficer(loadedStatus.safetyManager?.name || '');
      setAuditedSupervisor(loadedStatus.supervisor?.name || '');
      logEvent('INPUT', `Automatically pulled safety officer credentials for [${wpId}] from custom status map.`);
    } else {
      const storedGlobal = localStorage.getItem(APP_CONFIG.STORAGE_KEYS.WORKPLACE_STATUS || 'safety_guardians_global_workplace_status');
      if (storedGlobal) {
        try {
          const parsedGlobal = JSON.parse(storedGlobal) as WorkplaceStatus;
          setWorkplaceStatus(parsedGlobal);
          setAuditedGeneralManager(parsedGlobal.generalManager?.name || '');
          setAuditedSafetyOfficer(parsedGlobal.safetyManager?.name || '');
          setAuditedSupervisor(parsedGlobal.supervisor?.name || '');
          logEvent('INPUT', `Automatically pulled safety officer credentials for [${wpId}] from global fallback.`);
        } catch (e) {
          const initial = getInitialWorkplaceStatus();
          setWorkplaceStatus(initial);
          setAuditedGeneralManager(initial.generalManager?.name || '');
          setAuditedSafetyOfficer(initial.safetyManager?.name || '');
          setAuditedSupervisor(initial.supervisor?.name || '');
        }
      } else {
        const initial = getInitialWorkplaceStatus();
        setWorkplaceStatus(initial);
        setAuditedGeneralManager(initial.generalManager?.name || '');
        setAuditedSafetyOfficer(initial.safetyManager?.name || '');
        setAuditedSupervisor(initial.supervisor?.name || '');
      }
    }
  };

  // 2-1. 해당 공업 소분류 선언 (useEffect 위쪽으로 선언 위치 조율)
  const currentWorkplace = useMemo(() => {
    return WORKPLACES.find(w => w.id === selectedWpId);
  }, [selectedWpId]);

  useEffect(() => {
    logFunctionCall('ChecklistInput.fetchTemplate', { quarter, editRecordId });
    if (isInitializedRef.current && editRecordId === recordId) {
      logEvent('INPUT', 'Skipping fetchTemplate because template is already initialized and matches current id.');
      return;
    }
    
    // 편집 중일 때도 최신 문항관리의 수정/추가사항이 반영되도록 병합 싱크를 수행합니다.

    let active = true;
    const industry = currentWorkplace?.industry || '';

    /**
     * @function fetchTemplate
     * @description 지정된 분기(quarter) 및 업종(industry)에 따른 점검 평가표 템플릿 문항들을 
     *              우선순위에 따라 정밀 해결(Resolve)하는 공통 모듈을 사용하여 불러옵니다.
     */
    const fetchTemplate = async () => {
      logFunctionCall('ChecklistInput.fetchTemplate.internal', { quarter, industry, selectedWpId, editRecordId });
      
      // 신규 점검 작성 시 사업장이 미선택된 경우 8문항 기본본을 자동 적용하지 않고 선택 대기 상태 유지
      if (!editRecordId && !selectedWpId) {
        logEvent('INPUT', 'Skipping template fetch because workplace is not selected yet for new inspection');
        setItems([]);
        setIsTemplateLoading(false);
        setTemplateError(null);
        setQuestionSetVersionName('사업장 선택 대기 중');
        setQuestionSetVersion(0);
        return;
      }

      if (!quarter) {
        logEvent('INPUT', 'Skipping template fetch because quarter is not set yet');
        setIsTemplateLoading(false);
        return;
      }
      
      setIsTemplateLoading(true);
      setTemplateError(null);

      let targetTemplateItems: ChecklistItem[] | null = null;
      let targetUseOfficerBonus = true;
      let targetUseDisasterDeduction = true;

      try {
        const resolved = await resolveChecklistTemplate({
          db,
          quarter,
          industry,
          forceRefresh: false,
          allowInitialFallback: false
        });

        if (!resolved || resolved.source === 'none' || !resolved.items || resolved.items.length === 0) {
          logEvent('INPUT_WARN', `No active template found for quarter: ${quarter}, industry: ${industry}`);
          if (active) {
            setHasDraftOnly(!!resolved?.hasDraftOnly);
            setTemplateError('현재 게시(활성화)된 평가표가 없습니다. 문항 버전관리에서 초안을 [활성화 게시]해 주세요.');
            setItems([]);
            setQuestionSetVersionId('');
            setQuestionSetVersion(0);
            setQuestionSetVersionName('적용 가능한 평가표 없음');
            setTemplateScope('global');
            setTemplateSource('none');
          }
          return;
        }

        targetTemplateItems = resolved.items;
        targetUseOfficerBonus = resolved.useOfficerBonus;
        targetUseDisasterDeduction = resolved.useDisasterDeduction;
        
        if (active) {
          setQuestionSetVersionId(resolved.templateId || '');
          setQuestionSetVersion(resolved.versionNumber || 1);
          setQuestionSetVersionName(resolved.templateName || `${formatQuarterToDisplay(quarter)} 점검표`);
          setTemplateScope(resolved.templateScope || 'global');
          setTemplateSource(resolved.source);
          setHasDraftOnly(false);
          setTemplateError(null);
        }
        
        logEvent('INPUT', `Resolved template with ${targetTemplateItems.length} items from source: ${resolved.source} scope: ${resolved.templateScope}`);
      } catch (err: any) {
        console.error('Failed to resolve checklist template:', err);
        if (active) {
          setTemplateError(`점검 문항 로딩 실패: ${err.message || err}`);
          setItems([]);
          setQuestionSetVersionName('평가표 로딩 실패');
          setQuestionSetVersion(0);
          setHasDraftOnly(false);
        }
        return;
      } finally {
        if (active) {
          setIsTemplateLoading(false);
        }
      }

      if (active) {
        // 현재 대상 draftKey 검증
        const userEmail = currentUser?.email || 'anonymous';
        const { draftStr, key: draftKey } = findAndResolveDraft({
          siteId: selectedWpId,
          quarter,
          date,
          userEmail
        });
        
        let draftToMerge: ChecklistItem[] | null = null;
        let draftHasSnapshot = false;
        
        if (!editRecordId && draftStr) {
          try {
            const draftObj = JSON.parse(draftStr) as InspectionRecord;
            if (draftObj) {
              if (draftObj.checklistSnapshot && draftObj.checklistSnapshot.length > 0) {
                // 만약 드래프트가 신형 고밀도 스냅샷을 들고 있다면 해당 스냅샷으로 무결복구
                draftToMerge = convertSnapshotAndAnswersToItems(draftObj.checklistSnapshot, draftObj.answers);
                draftHasSnapshot = true;
                logEvent('SYNC', `Detected draft with STABLE checklistSnapshot. Rehydrated ${draftToMerge.length} items without latest merging.`);
              } else if (draftObj.items && draftObj.items.length > 0) {
                draftToMerge = draftObj.items;
                logEvent('SYNC', `Detected existing draft in storage for key [${draftKey}]. Merging items to prevent empty overwrite.`);
              }
            }
          } catch (e) {
            console.error('Failed to parse draft for template merger verification', e);
          }
        }

        if (editRecordId) {
          // 편집 중일 때는 최초 로드 이펙트에서 snapshot과 answers를 사용하여 복원했으므로,
          // 템플릿 로딩을 통해 자동으로 문항 무결성 및 순서를 뒤섞지 않고 완전 격리 보존합니다.
          setUseOfficerBonus(targetUseOfficerBonus);
          setUseDisasterDeduction(targetUseDisasterDeduction);
          logEvent('SYNC', 'In EDIT mode, skipped automatic latest template merging to protect stable snapshot order.');
        } else {
          // 신규 작성 시, 기존 임시 저장 초안 데이터(draftToMerge)가 존재하면 해당 내용 적용, 없으면 기본 템플릿으로 세팅
          if (draftToMerge) {
            if (draftHasSnapshot) {
              setItems(normalizeChecklistOrder(draftToMerge));
            } else {
              const merged = normalizeChecklistOrder(mergeItemsWithTemplate(draftToMerge, targetTemplateItems || []));
              setItems(merged);
            }
            logEvent('SYNC', `New inspection restored with blended draft content.`);
          } else {
            const initializedTemplate = normalizeChecklistOrder(targetTemplateItems || []);
            setItems(initializedTemplate);
          }
          setUseOfficerBonus(targetUseOfficerBonus);
          setUseDisasterDeduction(targetUseDisasterDeduction);
          isInitializedRef.current = true;
        }
      }
    };
    
    fetchTemplate();
    
    return () => {
      active = false;
    };
  }, [quarter, currentWorkplace, editRecordId, selectedWpId, date, currentUser, templateReloadKey]);

  // 사업장, 점검일자, 로그인 사용자 변경에 따른 임시 저장 드래프트 자동 복원 이펙트
  useEffect(() => {
    logFunctionCall('ChecklistInput.draftAutoRestoreEffect', { selectedWpId, date, editRecordId });
    if (editRecordId) return; // 기존 이력 편집 시에는 전용 로드 로직으로만 기동
    if (!selectedWpId || !date || !quarter) return;
    
    const userEmail = currentUser?.email || 'anonymous';
    const { draftStr: stored, key: draftKey } = findAndResolveDraft({
      siteId: selectedWpId,
      quarter,
      date,
      userEmail
    });
    
    if (stored) {
      try {
        const draft = JSON.parse(stored) as InspectionRecord;
        if (draft) {
          logEvent('DRAFT_AUTO_RESTORE', `Detected active draft backup for ${draftKey}. Rehydrating states...`);
          // 폼 담당자 등 일반 상태들을 전격 복원 (items와 템플릿은 fetchTemplate 쪽에서 안전하게 머지 및 복원 처리됨)
          setStatus(draft.status || '작성중');
          setInspectorTeamLeader(draft.inspectorTeamLeader || '');
          setInspectorPrimary(draft.inspectorPrimary || '');
          setInspectorSecondary(draft.inspectorSecondary || '');
          setAuditedGeneralManager(draft.auditedGeneralManager || '');
          setAuditedSafetyOfficer(draft.auditedSafetyOfficer || '');
          setAuditedSupervisor(draft.auditedSupervisor || '');
          
          if (draft.deduction) {
            setDeduction({
              days4PaidLeaveCount: draft.deduction.days4PaidLeaveCount || 0,
              days30PaidLeaveCount: draft.deduction.days30PaidLeaveCount || 0,
              majorAccidentExist: draft.deduction.majorAccidentExist || false,
              majorAccidentDeductionScore: draft.deduction.majorAccidentDeductionScore !== undefined 
                ? draft.deduction.majorAccidentDeductionScore 
                : (draft.deduction.majorAccidentExist ? 30 : 0)
            });
          }
          
          if (draft.officerBonus) {
            setOfficerBonus(draft.officerBonus);
          }
          
          setPhotos(draft.photos || []);
          setGeneralRequirement(draft.generalRequirement || '');
          setWorkplaceStatus(syncWorkplaceStatusFields(draft.workplaceStatus || workplaceStatus));
          setSignatures(draft.signatures || {});
          
          if (draft.useOfficerBonus !== undefined) {
            setUseOfficerBonus(draft.useOfficerBonus);
          }
          if (draft.useDisasterDeduction !== undefined) {
            setUseDisasterDeduction(draft.useDisasterDeduction);
          }
        }
      } catch (e) {
        console.error('Failed to auto restore matching draft inside checklist input', e);
      }
    }
  }, [selectedWpId, date, currentUser, editRecordId, quarter]);

  /**
   * 점수 자동 계산 합원 (유효 집합)
   */
  const scoresSummary = useMemo(() => {
    logFunctionCall('calculateFormScores');
    let itemScore = 0;
    let completedCount = 0;
    
    items.forEach(itm => {
      if (itm.selectedAnswer) {
        itemScore += itm.scoreOptions[itm.selectedAnswer];
        completedCount++;
      }
    });

    // 재해 감점 수치 변환: 항상 양수 감점액으로 정규화하여 연산 누계에 반영 (활성화된 경우에만 적용)
    const deductionScore = calculateDisasterDeductionAmount(deduction, useDisasterDeduction);

    // 안전보건직책자 가점 수치 변환 (활성화된 경우에만 적용)
    let officerBonusScore = 0;
    if (useOfficerBonus && officerBonus) {
      officerBonusScore += Number(officerBonus.generalManagerBonus || 0);
      officerBonusScore += Number(officerBonus.safetyManagerBonus || 0);
      officerBonusScore += Number(officerBonus.supervisorBonus || 0);
    }

    const unenteredCount = items.length - completedCount;
    
    // 문항관리 최대치 득점값 동적합산
    const maxPossibleScore = calculateDynamicMaxScore(items);

    // 최종 산출점수 연산 (만점 초과 방지 상한 처리 포함)
    const rawFinalScore = itemScore + officerBonusScore - deductionScore;
    const finalScore = Math.min(maxPossibleScore, Math.max(0, rawFinalScore));

    // 평가 상태 분류 (요구사항 9: 평가 상태)
    let evaluationState: '평가 전' | '작성 중' | '입력 완료' = '평가 전';
    if (completedCount > 0) {
      if (unenteredCount > 0) {
        evaluationState = '작성 중';
      } else {
        evaluationState = '입력 완료';
      }
    }

    // 점수 상태 분류 (요구사항 9: 점수 상태)
    const scoreState: '산출 전' | '산출 완료' = (unenteredCount > 0) ? '산출 전' : '산출 완료';

    // 최종 산출 등급 표시 (요구사항 2: 미완료 시 점수/등급 보류)
    let displayGrade = '평가 전';
    let displayBgColor = 'bg-slate-850/50';
    let displayTextColor = 'text-slate-400';
    let displayBorderColor = 'border-slate-800';

    if (evaluationState === '작성 중') {
      displayGrade = '작성 중';
      displayBgColor = 'bg-amber-500/10';
      displayTextColor = 'text-amber-400';
      displayBorderColor = 'border-amber-500/30 animate-pulse';
    } else if (evaluationState === '입력 완료') {
      const info = getGradeInfo(finalScore, maxPossibleScore);
      displayGrade = info.grade;
      displayBgColor = info.bgColor === 'bg-emerald-50' 
        ? 'bg-emerald-550/10' 
        : info.bgColor === 'bg-amber-50'
        ? 'bg-amber-550/10'
        : 'bg-rose-550/10';
      displayTextColor = info.textColor === 'text-emerald-700'
        ? 'text-emerald-400'
        : info.textColor === 'text-amber-700'
        ? 'text-amber-400'
        : 'text-rose-400';
      displayBorderColor = info.borderColor;
    }

    return {
      itemScore,
      deductionScore,
      officerBonusScore,
      finalScore,
      completedCount,
      unenteredCount,
      totalCount: items.length,
      maxPossibleScore,
      evaluationState,
      scoreState,
      displayGrade,
      displayBgColor,
      displayTextColor,
      displayBorderColor
    };
  }, [items, deduction, officerBonus, useDisasterDeduction, useOfficerBonus]);

  /**
   * @function triggerAutoSave
   * @description 사용자가 문항의 평가 선택, 지적의견, 시정요구사항 등을 보완하거나 사진을 등록/삭제할 때
   *              자동 저장을 방지하기 위해 완전히 비활성화된 함수입니다. (요구사항 5)
   */
  const triggerAutoSave = (updatedItems?: ChecklistItem[]) => {
    logFunctionCall('ChecklistInput.triggerAutoSave');
    console.warn('[AUTO_SAVE_DISABLED] 자동저장은 완전히 비활성화되었습니다. 명시적 수동 저장을 사용해 주십시오.');
  };

  // 타이머 클린업 이펙트
  useEffect(() => {
    return () => {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current);
      }
    };
  }, []);

  /**
   * 특정 문항 등급 선택 시 상태 관리 처리 및 자동저장 트리거
   */
  const handleItemAnswer = (itemId: string, answer: '우수' | '보통' | '미흡') => {
    logFunctionCall('handleItemAnswer', { itemId, answer });
    setIsDirty(true);
    setSaveState('저장되지 않은 변경사항 있음');
    setItems(prevItems => {
      const nextItems = normalizeChecklistOrder(
        prevItems.map(itm => {
          if (itm.id === itemId) {
            return { ...itm, selectedAnswer: answer };
          }
          return itm;
        })
      );
      triggerAutoSave(nextItems);
      return nextItems;
    });
  };

  /**
   * @function handleAllExcellentForCurrentTab
   * @description 현재 활성화된 대분류 탭의 모든 평가 문항을 일괄 "우수" 등급으로 체크 처리합니다.
   *              이미 "보통" 또는 "미흡"으로 사용자가 작성해둔 지표가 존재하는 경우에 한해 변경 승인 여부를
   *              확인창으로 물어보고, 그 외의 경우에는 즉시 '우수'로 상태를 일괄 갱신합니다.
   *              수동 저장 정책을 보호하기 위해 자동저장은 유발하지 않으며 변경 플래그만 마킹합니다.
   */
  const handleAllExcellentForCurrentTab = () => {
    logFunctionCall('handleAllExcellentForCurrentTab', { selectedTab });

    if (selectedTab === 'DISASTER') {
      logEvent('ALL_EXCELLENT_SKIPPED', 'Disaster tab is active, skipping');
      return;
    }

    // 1. 현재 탭에 해당하는 문항 목록을 필터링합니다.
    const currentTabItems = items.filter(i => {
      const divisionClean = (i.division || '').trim().replace(/\s+/g, '');
      let itemTab: 'SYSTEM' | 'HAZARD' | 'OFFICER' | 'DISASTER' = 'HAZARD';
      if (divisionClean.includes('관리체계') || divisionClean === 'SYSTEM' || divisionClean.includes('체계')) {
        itemTab = 'SYSTEM';
      } else if (divisionClean.includes('직책자') || divisionClean.includes('임원') || divisionClean.includes('간부') || divisionClean.includes('책임자') || divisionClean === 'OFFICER' || divisionClean.includes('평가') || divisionClean.includes('소장')) {
        itemTab = 'OFFICER';
      } else if (divisionClean.includes('재해') || divisionClean.includes('감점') || divisionClean === 'DISASTER' || divisionClean.includes('사고')) {
        itemTab = 'DISASTER';
      } else {
        itemTab = 'HAZARD';
      }
      return itemTab === selectedTab;
    });

    if (currentTabItems.length === 0) {
      logEvent('ALL_EXCELLENT_EMPTY', 'No items found for current active tab');
      return;
    }

    // 2. 이미 보통 또는 미흡인 항목이 존재하는지 식별
    const hasExistingDefectOrNormal = currentTabItems.some(
      i => i.selectedAnswer === '보통' || i.selectedAnswer === '미흡'
    );

    if (hasExistingDefectOrNormal) {
      const confirmResult = window.confirm(
        "이미 '보통' 또는 '미흡'으로 평가된 문항이 포함되어 있습니다. 이 탭의 모든 문항을 '우수'로 변경하시겠습니까?"
      );
      if (!confirmResult) {
        logEvent('ALL_EXCELLENT_USER_DECLINED', 'User cancelled all excellent processing');
        return;
      }
    }

    // 3. 일괄 우수 처리 수행 (자동저장 없이)
    setIsDirty(true);
    setSaveState('저장되지 않은 변경사항 있음');

    setItems(prevItems => {
      const nextItems = normalizeChecklistOrder(
        prevItems.map(itm => {
          const divisionClean = (itm.division || '').trim().replace(/\s+/g, '');
          let itemTab: 'SYSTEM' | 'HAZARD' | 'OFFICER' | 'DISASTER' = 'HAZARD';
          if (divisionClean.includes('관리체계') || divisionClean === 'SYSTEM' || divisionClean.includes('체계')) {
            itemTab = 'SYSTEM';
          } else if (divisionClean.includes('직책자') || divisionClean.includes('임원') || divisionClean.includes('간부') || divisionClean.includes('책임자') || divisionClean === 'OFFICER' || divisionClean.includes('평가') || divisionClean.includes('소장')) {
            itemTab = 'OFFICER';
          } else if (divisionClean.includes('재해') || divisionClean.includes('감점') || divisionClean === 'DISASTER' || divisionClean.includes('사고')) {
            itemTab = 'DISASTER';
          } else {
            itemTab = 'HAZARD';
          }

          if (itemTab === selectedTab) {
            return { ...itm, selectedAnswer: '우수' as const };
          }
          return itm;
        })
      );
      return nextItems;
    });

    logEvent('ALL_EXCELLENT_SUCCESS', `Successfully processed all items in ${selectedTab} tab as Excellent`);
  };

  /**
   * 특정 문항 평가의견 기입 수용 및 자동저장 트리거
   */
  const handleItemCommentChange = (itemId: string, text: string) => {
    logFunctionCall('handleItemCommentChange', { itemId, textLength: text.length });
    setIsDirty(true);
    setSaveState('저장되지 않은 변경사항 있음');
    setItems(prevItems => {
      const nextItems = normalizeChecklistOrder(
        prevItems.map(itm => (itm.id === itemId ? { ...itm, comment: text } : itm))
      );
      triggerAutoSave(nextItems);
      return nextItems;
    });
  };

  /**
   * @function handleCleanDuplicatePhotos
   * @description 현재 점검지의 모든 평가 문항 사진들을 대상으로 중복을 제거하고 IndexedDB 및 Firestore(soft-delete)에 반영합니다.
   */
  const handleCleanDuplicatePhotos = async () => {
    logFunctionCall('handleCleanDuplicatePhotos');
    let cleanedCount = 0;
    const updatedItems = items.map(item => {
      const origPhotos = item.riskControlPhotos || [];
      const deduped = dedupeChecklistPhotos(origPhotos);
      
      const itemPhotos = item.photos || [];
      const itemBeforePhotos = item.beforePhotos || [];
      const itemInspectionPhotos = item.inspectionPhotos || [];
      const hasLegacyPhotos = itemPhotos.length > 0 || itemBeforePhotos.length > 0 || itemInspectionPhotos.length > 0;

      if (deduped.length !== origPhotos.length || hasLegacyPhotos) {
        cleanedCount += (origPhotos.length - deduped.length);
        
        const duplicates = origPhotos.filter(op => !deduped.some(dp => dp.photoId === op.photoId));
        duplicates.forEach(async (dup) => {
          try {
            await deletePhotoLocally(dup.photoId);
            
            const docRef = doc(db, 'inspectionPhotos', recordId || '', 'photos', dup.photoId);
            await setDoc(docRef, {
              hidden: true,
              duplicateOf: deduped[0]?.photoId || 'unknown',
              hiddenReason: 'DUPLICATE_PHOTO',
              updatedAt: new Date().toISOString()
            }, { merge: true });
          } catch (err) {
            console.warn('Failed to soft delete duplicate photo doc:', dup.photoId, err);
          }
        });

        return {
          ...item,
          riskControlPhotos: deduped,
          photos: [],
          beforePhotos: [],
          inspectionPhotos: []
        };
      }
      return item;
    });

    if (cleanedCount > 0) {
      setItems(updatedItems);
      setIsDirty(true);
      if (parentShowToast) {
        parentShowToast(`총 ${cleanedCount}건의 중복 사진을 정리했습니다. 변경사항이 반영되었습니다.`, 'success');
      } else {
        alert(`총 ${cleanedCount}건의 중복 사진을 정리했습니다. 변경사항이 반영되었습니다.`);
      }
    } else {
      if (parentShowToast) {
        parentShowToast('중복 등록된 사진이 존재하지 않습니다.', 'info');
      } else {
        alert('중복 등록된 사진이 존재하지 않습니다.');
      }
    }
  };

  /**
   * @function handleRetryFailedPhotoUploads
   * @description 미동기화 혹은 동기화 실패된 (localOnly: true) 사진들을 수집해 Firestore에 재동기화(업로드)합니다.
   */
  const handleRetryFailedPhotoUploads = async () => {
    logFunctionCall('handleRetryFailedPhotoUploads');
    try {
      await ensureFirebaseAuth();
      
      let successCount = 0;
      let failCount = 0;
      
      const updatedItems = await Promise.all(items.map(async (item) => {
        const photos = item.riskControlPhotos || [];
        const updatedPhotos = await Promise.all(photos.map(async (p) => {
          if (p.localOnly || p.syncStatus === 'failed') {
            try {
              const srcToFetch = p.imageData || p.dataUrl;
              if (!srcToFetch) return p;
              
              const response = await fetch(srcToFetch);
              const blob = await response.blob();
              const file = new File([blob], p.fileName || 'recovered_photo.webp', { type: blob.type || 'image/webp' });
              
              const { savePhotoToImprovementAction } = await import('../utils/firestorePhotoStorage');
              const photoDoc = await savePhotoToImprovementAction({
                db,
                inspectionId: recordId || '',
                item,
                file,
                currentUser: { email: currentUser?.id || currentUser?.email || 'inspector' }
              });
              
              successCount++;
              return {
                ...p,
                photoId: photoDoc.photoId || p.photoId,
                imageData: photoDoc.dataUrl || p.imageData,
                localOnly: false,
                syncStatus: 'synced',
                imageHash: photoDoc.imageHash || p.imageHash
              };
            } catch (err: any) {
              console.error('[RETRY_UPLOAD_FAILED]', p.photoId, err);
              failCount++;
              return p;
            }
          }
          return p;
        }));
        return { ...item, riskControlPhotos: updatedPhotos };
      }));

      if (successCount > 0) {
        setItems(updatedItems);
        setIsDirty(true);
        if (parentShowToast) {
          parentShowToast(`사진 재동기화 성공: ${successCount}건, 실패: ${failCount}건`, 'success');
        } else {
          alert(`사진 재동기화 성공: ${successCount}건, 실패: ${failCount}건`);
        }
      } else if (failCount > 0) {
        if (parentShowToast) {
          parentShowToast(`재동기화 실패: ${failCount}건의 사진을 여전히 업로드하지 못했습니다.`, 'error');
        } else {
          alert(`재동기화 실패: ${failCount}건의 사진을 여전히 업로드하지 못했습니다.`);
        }
      } else {
        if (parentShowToast) {
          parentShowToast('재동기화할 미업로드/실패 사진이 없습니다.', 'info');
        } else {
          alert('재동기화할 미업로드/실패 사진이 없습니다.');
        }
      }
    } catch (authErr: any) {
      console.error('[RETRY_AUTH_FAILED]', authErr);
      if (parentShowToast) {
        parentShowToast(`인증 준비 실패로 재동기화를 할 수 없습니다: ${authErr.message}`, 'error');
      } else {
        alert(`인증 준비 실패로 재동기화를 할 수 없습니다: ${authErr.message}`);
      }
    }
  };

  useEffect(() => {
    (window as any).retryFailedPhotoUploads = async (inspectionId: string) => {
      console.log('[DEVELOPER_RETRY_FAILED_PHOTOS_TRIGGERED]', inspectionId);
      await handleRetryFailedPhotoUploads();
    };
    return () => {
      delete (window as any).retryFailedPhotoUploads;
    };
  }, [items, recordId, currentUser]);

  /**
   * 특정 문항 개선요청사항 기입 수용 및 자동저장 트리거
   */
  const handleItemRequirementChange = (itemId: string, text: string) => {
    logFunctionCall('handleItemRequirementChange', { itemId, textLength: text.length });
    setIsDirty(true);
    setSaveState('저장되지 않은 변경사항 있음');
    setItems(prevItems => {
      const nextItems = normalizeChecklistOrder(
        prevItems.map(itm => (itm.id === itemId ? { ...itm, requirement: text } : itm))
      );
      triggerAutoSave(nextItems);
      return nextItems;
    });
  };

  /**
   * @function handleItemPhotosChange
   * @description 특정 문항의 위험요인 파악 및 통제 전용 첨부사진 목록이 변경되었을 때 상태를 일치 갱신하고
   *              백그라운드 자동 임시저장 프로세스를 병행 구동합니다.
   *              또한 IndexedDB 로컬 전용 저장소(photoStorage)와 자동 연동합니다.
   * @param {string} itemId - 대상 문항 고유 ID
   * @param {any[]} updatedPhotos - 업데이트된 사진 구조체 배열
   */
  const handleItemPhotosChange = (itemId: string, updatedPhotos: any[]) => {
    logFunctionCall('handleItemPhotosChange', { itemId, count: updatedPhotos.length });
    setIsDirty(true);
    setSaveState('저장되지 않은 변경사항 있음');
    
    // IndexedDB 로컬 사진 저장소 연동 처리
    const currentItem = items.find(it => it.id === itemId);
    const oldPhotos = currentItem?.riskControlPhotos || [];

    const getPhotoKey = (p: any) => {
      try {
        return getChecklistPhotoDedupeKey(p);
      } catch (e) {
        return p.photoId || p.id || '';
      }
    };
    
    // 추가된 사진 식별 후 IndexedDB에 비동기 병행 영속 저장
    const addedPhotos = updatedPhotos.filter(up => {
      const upKey = getPhotoKey(up);
      return !oldPhotos.some(op => getPhotoKey(op) === upKey || op.photoId === up.photoId);
    });
    // 삭제된 사진 식별 후 IndexedDB에서 파괴 제거
    const removedPhotos = oldPhotos.filter(op => {
      const opKey = getPhotoKey(op);
      return !updatedPhotos.some(up => getPhotoKey(up) === opKey || up.photoId === op.photoId);
    });

    addedPhotos.forEach(async (p) => {
      try {
        await savePhotoLocally({
          photoId: p.photoId,
          inspectionId: recordId,
          answerId: itemId,
          checklistItemId: itemId,
          workplaceId: selectedWpId,
          periodId: quarter,
          itemTitle: currentItem?.question || '',
          categoryName: currentItem?.division || '',
          subCategoryName: currentItem?.subDivision || '',
          imageData: p.imageData,
          caption: p.caption || '',
          uploadedAt: p.uploadedAt || new Date().toISOString(),
          uploadedBy: currentUser?.name || currentUser?.id || 'inspector',
          source: 'inspection',
          photoType: 'risk_control',
          syncStatus: 'pending_sync'
        });
      } catch (err) {
        console.error('Failed to save added photo to IndexedDB:', err);
      }
    });

    removedPhotos.forEach(async (p) => {
      try {
        await deletePhotoLocally(p.photoId);
      } catch (err) {
        console.error('Failed to remove photo from IndexedDB:', err);
      }
    });

    let keysToAdd: string[] = [];
    let linksToAdd: { itemId: string; photoKey: string; deletedAt: string; }[] = [];
    if (removedPhotos.length > 0) {
      keysToAdd = removedPhotos.flatMap(p => {
        const keys = [p.photoId, p.id];
        try {
          const dedupeKey = getChecklistPhotoDedupeKey(p);
          if (dedupeKey) keys.push(dedupeKey);
        } catch (e) {}
        return keys.filter(Boolean) as string[];
      });
      const timestamp = new Date().toISOString();
      linksToAdd = removedPhotos.map(p => {
        let photoKey = p.photoId || p.id || '';
        try {
          const dedupeKey = getChecklistPhotoDedupeKey(p);
          if (dedupeKey) photoKey = dedupeKey;
        } catch (e) {}
        return {
          itemId,
          photoKey,
          deletedAt: timestamp
        };
      });
      setDeletedPhotoKeys(prev => {
        const next = Array.from(new Set([...prev, ...keysToAdd]));
        console.log('[TOMBSTONE_ADDED] Added tombstone keys:', keysToAdd, 'Total tombstones:', next.length);
        return next;
      });
      setDeletedPhotoItemLinks(prev => {
        const next = [...prev, ...linksToAdd];
        console.log('[TOMBSTONE_LINKS_ADDED] Added deleted links:', linksToAdd, 'Total links:', next.length);
        return next;
      });
    }

    setItems(prevItems => {
      const nextItems = normalizeChecklistOrder(
        prevItems.map(itm => {
          if (itm.id === itemId) {
            const currentDeletedKeys = Array.isArray(itm.deletedPhotoKeys) ? itm.deletedPhotoKeys : [];
            const updatedDeletedKeys = Array.from(new Set([...currentDeletedKeys, ...keysToAdd]));
            return {
              ...itm,
              riskControlPhotos: updatedPhotos,
              deletedPhotoKeys: updatedDeletedKeys
            };
          }
          return itm;
        })
      );
      triggerAutoSave(nextItems);
      return nextItems;
    });
  };

  /**
   * @function handleAdvanceToNext
   * @description 평가 완료 시 다음 미입력 문항으로 부드럽게 스크롤 스무스 진행하여 모바일 기입 편의를 강화합니다.
   * @param {string} currentId - 방금 기입 완료한 문항 ID
   */
  const handleAdvanceToNext = (currentId: string) => {
    logFunctionCall('handleAdvanceToNext', { currentId });
    if (!tabItems || tabItems.length === 0) return;

    const currentIdx = tabItems.findIndex(i => i.id === currentId);
    if (currentIdx === -1) return;

    // 현재 탭 안에서 그 이후의 미입력 문항 탐색
    const nextUnentered = tabItems.slice(currentIdx + 1).find(itm => !itm.selectedAnswer);
    if (nextUnentered) {
      logEvent('UX_ADVANCE', `Smooth advancing to next unentered item: ${nextUnentered.id}`);
      setTimeout(() => {
        const element = document.getElementById(`input-row-${nextUnentered.id}`);
        if (element) {
          element.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }, 100);
    }
  };

  /**
   * 사진 드래그 앤 드롭 파일 로적 처리
   */
  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    logFunctionCall('handlePhotoUpload');
    const files = e.target.files;
    if (!files) return;

    const fileList = Array.from(files) as File[];
    for (const file of fileList) {
      if (file.size > 20 * 1024 * 1024) {
        alert('파일의 크기가 지나치게 큽니다. 20MB 이내 이미지를 사용해 주십시오.');
        continue;
      }

      try {
        const compressed = await compressImageFile(file, { maxBytes: 100 * 1024 });
        setPhotos(prev => [...prev, compressed.dataUrl].slice(0, 10)); // 최대 10장 제한
      } catch (err: any) {
        console.error('Image compression error:', err);
        // 압축 실패 시, fallback으로 기존 reader 가동
        const reader = new FileReader();
        reader.onloadend = () => {
          if (typeof reader.result === 'string') {
            setPhotos(prev => [...prev, reader.result as string].slice(0, 10));
          }
        };
        reader.readAsDataURL(file);
      }
    }
  };

  /**
   * 사진 소거
   */
  const handleRemovePhoto = (index: number) => {
    logFunctionCall('handleRemovePhoto', { index });
    setPhotos(prev => prev.filter((_, idx) => idx !== index));
  };

  /**
   * @function buildInspectionPayload
   * @description 현재 화면의 모든 입력 상태(기본 정보, 문항, 가감치, 서명, 사진 등)와 계산 지표들을 실시간 취합하여 단일 레코드 페이로드를 생성합니다.
   *              최신 입력값이 누락되지 않도록 저장 직전에 값을 수집합니다.
   * @param {'작성중' | '완료'} [finalStatus] - 현재 마감 상태 수렴 구분 코드
   * @returns {any} 실 최신 데이터 페이로드 객체
   */
  const buildInspectionPayload = (finalStatus?: '작성중' | '완료', customItems?: ChecklistItem[]): any => {
    logFunctionCall('buildInspectionPayload', { finalStatus, customItemsCount: customItems?.length });
    
    const rawActiveItems = normalizeChecklistOrder(customItems || items);
    const activeItems = rawActiveItems.map(item => {
      const cDiv = resolveCanonicalQuestionDivision(item);
      return {
        ...item,
        division: getDivisionKoreanName(cDiv),
        canonicalDivision: cDiv
      };
    });
    const matchedWp = WORKPLACES.find(w => w.id === selectedWpId);
    const wpName = matchedWp ? matchedWp.name : '';
    
    // activeItems 기준 점수 및 진도 요약 동적 계산
    let itemScore = 0;
    let completedCount = 0;
    activeItems.forEach(itm => {
      if (itm.selectedAnswer) {
        itemScore += itm.scoreOptions[itm.selectedAnswer];
        completedCount++;
      }
    });

    const deductionScore = calculateDisasterDeductionAmount(deduction, useDisasterDeduction);

    let officerBonusScore = 0;
    if (useOfficerBonus && officerBonus) {
      officerBonusScore += Number(officerBonus.generalManagerBonus || 0);
      officerBonusScore += Number(officerBonus.safetyManagerBonus || 0);
      officerBonusScore += Number(officerBonus.supervisorBonus || 0);
    }

    const maxPossibleScore = calculateDynamicMaxScore(activeItems);

    // 최종 산출점수 연산 (만점 초과 방지 상한 처리 포함)
    const rawFinalScore = itemScore + officerBonusScore - deductionScore;
    const finalScore = Math.min(maxPossibleScore, Math.max(0, rawFinalScore));
    
    const unenteredCount = activeItems.length - completedCount;
    
    // 평가 등급 산정
    const gradeInfo = getGradeInfo(finalScore, maxPossibleScore);
    const evaluationState = completedCount > 0 ? (unenteredCount > 0 ? '작성 중' : '입력 완료') : '평가 전';
    const finalGrade = evaluationState === '입력 완료' ? gradeInfo.grade : (evaluationState === '작성 중' ? '작성 중' : '평가 전');

    const snapshotAndAnswers = convertItemsToSnapshotAndAnswers(activeItems);
    const resolvedStatus = finalStatus || status || '작성중';
    const timestampStr = new Date().toISOString();

    const payload = {
      id: recordId,
      workplaceId: selectedWpId,
      workplaceName: wpName,
      date,
      quarter,
      status: resolvedStatus,
      inspectorTeamLeader,
      inspectorPrimary,
      inspectorSecondary,
      auditedGeneralManager,
      auditedSafetyOfficer,
      auditedSupervisor,
      deletedPhotoKeys,
      deletedPhotoItemLinks,
      
      // 평가문항 버전 및 개별 문항/기준/배점 영구 고정 스냅샷
      questionSetVersionId: questionSetVersionId || 'VER_DEFAULT_2026_V1',
      questionSetVersion: questionSetVersion || 1,
      questionSetVersionName: questionSetVersionName || '2026년 정기 점검표 기본본 v1',
      questionSnapshot: createSnapshotFromChecklistItems(activeItems),
      items: activeItems,
      checklistSnapshot: snapshotAndAnswers.checklistSnapshot,
      answers: snapshotAndAnswers.answers,
      siteId: selectedWpId,
      siteName: wpName,
      deduction: {
        days4PaidLeaveCount: toDeductionAmount(deduction.days4PaidLeaveCount),
        days30PaidLeaveCount: toDeductionAmount(deduction.days30PaidLeaveCount),
        majorAccidentExist: deduction.majorAccidentExist,
        majorAccidentDeductionScore: toDeductionAmount(
          deduction.majorAccidentDeductionScore !== undefined 
            ? deduction.majorAccidentDeductionScore 
            : (deduction.majorAccidentExist ? 30 : 0)
        )
      },
      officerBonus,
      photos: [
        ...photos,
        ...(activeItems
          .filter(itm => itm.riskControlPhotos && itm.riskControlPhotos.length > 0)
          .flatMap(itm => itm.riskControlPhotos!.map(p => p.imageData))
        )
      ].slice(0, 15),
      itemScore,
      deductionScore,
      officerBonusScore,
      finalScore,
      finalGrade,
      generalRequirement,
      workplaceStatus,
      signatures: mergeSignaturesWithoutDeletion(
        loadedRecordRef.current?.signatures,
        signatures
      ),
      postCompletionEditHistory: loadedRecordRef.current?.postCompletionEditHistory || [],
      useOfficerBonus,
      useDisasterDeduction,
      completedCount,
      unenteredCount,
      totalCount: activeItems.length,
      maxPossibleScore,
      isDraft: resolvedStatus === '작성중',
      isLightweight: false,
      hasFullData: true,
      createdAt: timestampStr,
      updatedAt: timestampStr,

      // 표준 정규화 환산 점수 및 정책 스냅샷
      ...buildScorePolicySnapshot({
        id: recordId,
        status: resolvedStatus,
        items: activeItems,
        templateId: questionSetVersionId,
        templateVersion: questionSetVersion,
        itemScore,
        deductionScore,
        officerBonusScore,
        useOfficerBonus,
        useDisasterDeduction,
        finalScore
      } as any),

      // 사용자가 요청한 전용 속성 구조 매핑
      inspectionId: recordId,
      inspectionDate: date,
      progressCount: completedCount,
      remainingCount: unenteredCount,
      totalScore: finalScore,
      grade: finalGrade,
      isSubmitted: resolvedStatus === '완료',
    };

    return normalizeInspectionPhotosBeforeSave(payload);
  };

  /**
   * @function updateInspectionProgress
   * @description 현재까지의 체크리스트 응답 갯수 및 잔여 미입력 문항수를 계산하여 리턴합니다.
   * @returns {{ completedCount: number, unenteredCount: number, totalCount: number }} 문항 관련 실 진도 지표
   */
  const updateInspectionProgress = () => {
    logFunctionCall('updateInspectionProgress');
    return {
      completedCount: scoresSummary.completedCount,
      unenteredCount: scoresSummary.unenteredCount,
      totalCount: scoresSummary.totalCount
    };
  };

  /**
   * @function calculateInspectionScore
   * @description 현재 입력 기준으로 가점과 감점을 동시 합원하여 등급 및 취득 스코어를 정밀 재연산합니다.
   * @returns {{ finalScore: number, finalGrade: string, maxPossibleScore: number }} 합산 점수 및 대응 등급 요약
   */
  const calculateInspectionScore = () => {
    logFunctionCall('calculateInspectionScore');
    const gradeInfo = getGradeInfo(scoresSummary.finalScore, scoresSummary.maxPossibleScore);
    return {
      finalScore: scoresSummary.finalScore,
      finalGrade: gradeInfo.grade,
      maxPossibleScore: scoresSummary.maxPossibleScore
    };
  };

  /**
   * @function saveInspectionRecord
   * @description localStorage 대신 IndexedDB 및 Firestore를 사용하여 점검 데이터를 저장합니다.
   *              기존 에러가 조용히 실패하지 않도록 try/catch 및 검증 알림을 철저히 진행합니다.
   * @param {any} payload - 저장 대상 안전보건 점검기록 페이로드
   * @param {boolean} [isAutoSave=false] - 실시간 자동 저장인지 여부 (자동 저장 시 성공/실패 알림 메시지 생략)
   * @returns {Promise<boolean>} 저장 성공 여부
   */
  /**
   * @function validateInspectionPayload
   * @description 점검 기록 페이로드의 문항수, 답변수, 스냅샷수 일치 및 완결성을 철저히 검증하고 검증 로그를 남깁니다.
   */
  const validateInspectionPayload = (payload: any, context: string): boolean => {
    const total = payload.items?.length || 0;
    const snapshotCount = payload.checklistSnapshot?.length || 0;
    const answersCount = Object.keys(payload.answers || {}).length;
    const completed = payload.items?.filter((i: any) => !!i.selectedAnswer).length || 0;

    console.log(`[${context}_VERIFY]`, {
      id: payload.id,
      total,
      snapshotCount,
      answersCount,
      completed,
      first10: payload.items?.slice(0, 10).map((i: any) => ({
        id: i.id,
        no: i.no,
        displayNo: i.displayNo,
        order: i.order,
        sortOrder: i.sortOrder,
        selectedAnswer: i.selectedAnswer,
        question: i.question || i.item
      }))
    });

    if (total === 0) {
      alert('저장 오류: 저장할 문항이 없습니다.');
      return false;
    }

    if (snapshotCount !== total || answersCount !== total) {
      alert(`저장 오류: 문항 수(${total}), 스냅샷 수(${snapshotCount}), 답변 수(${answersCount})가 일치하지 않습니다. 저장을 중단합니다.`);
      return false;
    }

    payload.completedCount = completed;
    payload.totalCount = total;
    payload.unenteredCount = total - completed;

    return true;
  };

  interface SaveOptions {
    mode?: 'manual-save' | 'draft-save-and-exit' | 'final-submit';
    preserveScreen?: boolean;
    showAlert?: boolean;
  }

  /**
   * @function saveInspectionRecord
   * @description 점검표의 세부 데이터 전체(문항, 대용량 스냅샷, 서명, 사진 일체)를 로컬 IndexedDB 데이터베이스에 안전하게 영구 저장합니다.
   *              저장 성공 후, 브라우저 스토리지 5MB Quota 초과 한계를 예방하기 위해 메타데이터와 캐시 목록을 완벽히 경량화 정제(sanitize)하여 localStorage에 반영합니다.
   *              동시에 클라우드 Firestore 동기화를 연쇄 위탁하고 결과에 따라 단계별 피드백 및 상세 경고 메시지를 사용자에게 표시합니다.
   * @param {any} payload - 점검표 데이터 페이로드
   * @param {SaveOptions} options - 화면 전파 및 얼럿 옵션 객체
   * @returns {Promise<boolean>} 저장 성공(IndexedDB 최종 완수 기준) 시 true, 그렇지 않으면 false
   */
  const saveInspectionRecord = async (payload: any, options: SaveOptions = {}): Promise<boolean> => {
    const { mode = 'manual-save', preserveScreen = false, showAlert = true } = options;
    logFunctionCall('saveInspectionRecord', { id: payload.id, mode, preserveScreen, showAlert });
    console.log("[SAVE_START]", { id: payload?.id, mode, preserveScreen, showAlert });

    // 수동 저장 트리거 모드별 시작 로그 출력 - 요구사항 10
    if (mode === 'manual-save') {
      console.log("[MANUAL_SAVE_START]");
    } else if (mode === 'draft-save-and-exit') {
      console.log("[DRAFT_SAVE_START]");
    } else if (mode === 'final-submit') {
      console.log("[FINAL_SUBMIT_START]");
    }
    
    // 1. 필수값 누락 검증 (Required fields validation)
    if (currentUser?.role === 'site') {
      console.warn("[SAVE_INSPECTION] Blocked - Site user role is not authorized to write or save inspections.");
      console.log("[SAVE_RESULT] FAILED - Unauthorized site user role");
      console.log("[SAVE_FAILED]");
      if (showAlert) {
        try {
          alert("저장 실패: 사업장 계정은 점검 작성 및 수정 권한이 없습니다.");
        } catch (_) {}
      }
      return false;
    }
    
    if (!payload.workplaceId || !payload.siteId) {
      console.error("[SAVE_INSPECTION] failed - Chosen workplace (workplaceId/siteId) is empty or missing");
      console.log("[SAVE_RESULT] FAILED - Missing workplace ID/site ID");
      console.log("[SAVE_FAILED]");
      if (showAlert) {
        try {
          alert("저장 실패: 기본 점검 필수 정보(사업장명, 점검자명 등)가 입력되지 않았습니다. (점검 대상 사업장 지정 누락)");
        } catch (_) {}
      }
      return false;
    }

    if (!payload.inspectorPrimary) {
      console.error("[SAVE_INSPECTION] failed - Primary inspector name (inspectorPrimary) is missing");
      console.log("[SAVE_RESULT] FAILED - Missing primary inspector");
      console.log("[SAVE_FAILED]");
      if (showAlert) {
        try {
          alert("저장 실패: 기본 점검 필수 정보(사업장명, 점검자명 등)가 입력되지 않았습니다. (점검자(정)명 누락)");
        } catch (_) {}
      }
      return false;
    }
    
    // 권한 검사 기습 방어벽
    const canSaveUser = currentUser ? (
      (currentUser.role as any) === "admin" ||
      (currentUser.role as any) === "관리자" ||
      (currentUser.role as any) === "manager" ||
      currentUser.isAdmin === true ||
      currentUser.approved === true ||
      currentUser.isApproved === true ||
      currentUser.canSave === true
    ) : true;
    
    if (!canSaveUser) {
      console.error("[SAVE_INSPECTION] failed - User permissions check failed", currentUser);
      console.log("[SAVE_RESULT] FAILED - Unauthorized user permission");
      console.log("[SAVE_FAILED]");
      if (showAlert) {
        try {
          alert("저장 실패: 클라우드 저장소(Firestore) 또는 로컬 쓰기 권한이 없습니다.");
        } catch (_) {}
      }
      return false;
    }

    // 2. 문항 / 스냅샷 / 답변 개수 무결성 검증 (Integrity check)
    const itemsCount = payload.items?.length || 0;
    const snapshotCount = payload.checklistSnapshot?.length || 0;
    const answersCount = Object.keys(payload.answers || {}).length;

    if (itemsCount === 0) {
      console.error("[SAVE_INSPECTION] failed - No items to save");
      console.log("[SAVE_RESULT] FAILED - Items count is zero");
      console.log("[SAVE_FAILED]");
      if (showAlert) {
        try {
          alert("저장 실패: 체크리스트 무결성 검증 실패: 저장할 문항이 전혀 존재하지 않습니다.");
        } catch (_) {}
      }
      return false;
    }

    if (snapshotCount !== itemsCount || answersCount !== itemsCount) {
      const mismatchMsg = `체크리스트 무결성 검증 실패: 문항 수(${itemsCount}), 스냅샷 수(${snapshotCount}), 답변 수(${answersCount})가 일치하지 않습니다.`;
      console.error("[SAVE_INSPECTION] failed - " + mismatchMsg);
      console.log("[SAVE_RESULT] FAILED - Items, snapshot, and answers count mismatch");
      console.log("[SAVE_FAILED]");
      if (showAlert) {
        try {
          alert("저장 실패: " + mismatchMsg);
        } catch (_) {}
      }
      return false;
    }

    const userEmail = currentUser?.email || 'anonymous';
    const syncStatusVal = payload.status === '완료' ? 'pending_submit_sync' : 'waiting';
    
    // 2-1. 완료된 점검기록 편집인 경우 서명 보존 및 사후 편집 이력(Audit Log) 생성
    if (loadedRecordRef.current && loadedRecordRef.current.status === '완료') {
      const changeClass = classifyCompletedInspectionChanges(loadedRecordRef.current, payload);
      
      // 기존 서명이 절대 손실되지 않도록 완벽 보완
      payload.signatures = mergeSignaturesWithoutDeletion(
        loadedRecordRef.current.signatures,
        payload.signatures
      );

      if (!changeClass.hasSignedContentChanges) {
        // 사진/첨부파일만 추가 또는 변경된 경우 -> 사후 변경 감사 기록 생성
        const editEntry = createPostCompletionEditEntry(
          currentUser,
          payload.photos?.length || 0,
          '완료 후 현장사진 사후첨부'
        );
        payload.postCompletionEditHistory = [
          ...(loadedRecordRef.current.postCompletionEditHistory || []),
          editEntry
        ];
      } else if (changeClass.hasSignedContentChanges) {
        // 핵심 점검 내용(답변, 점수, 서명자 등)이 변경된 경우
        const warningText = `[결재 서명 보존 안내]\n\n최종 완료된 점검표의 주요 점검 내용이 변경되었습니다.\n• 변경된 영역: ${changeClass.changedCoreFields.join(', ')}\n\n기존 디지털 서명(6종)을 그대로 보존한 상태로 수정 내용을 저장하시겠습니까?`;
        if (showAlert && !confirm(warningText)) {
          return false;
        }
        
        const editEntry = createPostCompletionEditEntry(
          currentUser,
          payload.photos?.length || 0,
          `완료 후 핵심 점검 내용 수정 (${changeClass.changedCoreFields.join(', ')})`
        );
        payload.postCompletionEditHistory = [
          ...(loadedRecordRef.current.postCompletionEditHistory || []),
          editEntry
        ];
      }
    }

    // 3. IndexedDB 데이터베이스 저장 (Step 1) - 최상위 성공 판정 기준
    try {
      await saveFullRecordToIndexedDB(payload, syncStatusVal);
      console.log("[INDEXEDDB_SAVE_SUCCESS]");
    } catch (idbErr: any) {
      console.error("[SAVE_INSPECTION] IndexedDB save failed", idbErr);
      console.log("[SAVE_RESULT] FAILED - IndexedDB save failed");
      console.log("[SAVE_FAILED]");
      if (showAlert) {
        try {
          alert(`저장 실패: 로컬 데이터베이스(IndexedDB) 저장에 실패했습니다. 기기 여유 공간을 확인하십시오. (상세: ${idbErr.message || idbErr})`);
        } catch (_) {}
      }
      return false; // IndexedDB 실패 시 최종 실패 처리
    }
    
    // 4. localStorage 인덱스 메타데이터 및 대장 목록 캐시 갱신 (Step 2)
    let isLocalStorageQuotaExceeded = false;
    try {
      // (1) Index List 저장
      const indexKey = 'safety_guardians_inspection_draft_index';
      const storedIndex = localStorage.getItem(indexKey) || '[]';
      let indexList: any[] = [];
      try {
        indexList = JSON.parse(storedIndex);
        if (!Array.isArray(indexList)) indexList = [];
      } catch (_) {
        indexList = [];
      }

      const metaItem = {
        draftId: payload.id,
        inspectionId: payload.id,
        workplaceId: payload.workplaceId,
        workplaceName: payload.workplaceName,
        periodId: payload.quarter,
        periodName: payload.quarter,
        inspectionDate: payload.date,
        userEmail: userEmail,
        status: payload.status,
        saveSource: 'indexeddb',
        syncStatus: syncStatusVal,
        updatedAt: new Date().toISOString(),
        completedCount: payload.completedCount,
        unenteredCount: payload.unenteredCount,
        totalCount: payload.totalCount,
        finalScore: payload.finalScore,
        finalGrade: payload.finalGrade,
        inspectorPrimary: payload.inspectorPrimary,
        inspectorSecondary: payload.inspectorSecondary,
        inspectorTeamLeader: payload.inspectorTeamLeader
      };

      const idx = indexList.findIndex(r => r.draftId === payload.id);
      if (idx !== -1) {
        indexList[idx] = metaItem;
      } else {
        indexList.push(metaItem);
      }

      localStorage.setItem(indexKey, JSON.stringify(indexList));

      // (2) safety_guardians_inspections 캐시 목록 저장
      const primaryKey = APP_CONFIG.STORAGE_KEYS.INPECTIONS;
      const storedInspections = localStorage.getItem(primaryKey) || '[]';
      let list: any[] = [];
      try {
        list = JSON.parse(storedInspections);
        if (!Array.isArray(list)) list = [];
      } catch (_) {
        list = [];
      }

      const lightweightRecord = {
        ...payload,
        isLightweight: true,
        hasFullData: false,
        items: undefined,
        checklistSnapshot: undefined,
        answers: undefined,
        photos: payload.photos ? payload.photos.map((p: any) => p.photoId || p) : [],
        signatures: undefined
      };

      const pIdx = list.findIndex(r => r.id === payload.id);
      if (pIdx !== -1) {
        list[pIdx] = lightweightRecord;
      } else {
        list.push(lightweightRecord);
      }

      // 목록 캐시 전체를 완벽히 가볍게 정제하여 quota 방지
      const sanitizedList = sanitizeInspectionListForLocalStorage(list);
      localStorage.setItem(primaryKey, JSON.stringify(sanitizedList));

      console.log("[SAVE_LOCALSTORAGE_SUCCESS]");
    } catch (storageErr: any) {
      if (
        storageErr.name === 'QuotaExceededError' ||
        storageErr.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
        storageErr.code === 22 ||
        storageErr.message?.includes('quota') ||
        storageErr.message?.includes('Quota') ||
        storageErr.message?.includes('exceeded')
      ) {
        isLocalStorageQuotaExceeded = true;
        console.warn("[SAVE_LOCALSTORAGE_QUOTA_EXCEEDED]", storageErr);
      } else {
        console.error("[SAVE_INSPECTION] localStorage cache sync unknown error:", storageErr);
      }
    }

    // 성공 시 fingerprint 갱신하여 중복 저장 차단
    lastSavedJsonRef.current = JSON.stringify({
      workplaceId: payload.workplaceId,
      date: payload.date,
      quarter: payload.quarter,
      inspectorTeamLeader: payload.inspectorTeamLeader,
      inspectorPrimary: payload.inspectorPrimary,
      inspectorSecondary: payload.inspectorSecondary,
      auditedGeneralManager: payload.auditedGeneralManager,
      auditedSafetyOfficer: payload.auditedSafetyOfficer,
      auditedSupervisor: payload.auditedSupervisor,
      deduction: payload.deduction,
      officerBonus: payload.officerBonus,
      generalRequirement: payload.generalRequirement,
      workplaceStatus: payload.workplaceStatus,
      signatures: payload.signatures,
      useOfficerBonus: payload.useOfficerBonus,
      useDisasterDeduction: payload.useDisasterDeduction
    });

    // 5. Firestore 클라우드 동기화 대리 위탁 시도 (Step 3)
    let isCloudSuccess = false;
    let isCloudPermissionDenied = false;
    let cloudErrorMsg = "";
    let cloudResult: any = null;

    try {
      cloudResult = await Promise.resolve(onSave(payload, mode, false, preserveScreen));
      logEvent('DRAFT_SAVE', `Cloud database push requested consecutively. Mode: ${mode}`);
      
      if (cloudResult && typeof cloudResult === 'object') {
        isCloudSuccess = cloudResult.firestoreSuccess;
        isCloudPermissionDenied = cloudResult.firestorePermissionDenied;
        cloudErrorMsg = cloudResult.firestoreErrorMsg || "";
      } else {
        // onSave가 특별한 결과를 리턴하지 않았으나 완료되었으면 성공으로 간주
        isCloudSuccess = true;
      }
    } catch (cloudErr: any) {
      console.error('[SAVE_INSPECTION] cloud sync partially failed but IndexedDB is preserved', cloudErr);
      cloudErrorMsg = cloudErr?.message || String(cloudErr);
      if (
        cloudErr?.code === 'permission-denied' ||
        cloudErr?.message?.includes('permission') ||
        cloudErr?.message?.includes('insufficient')
      ) {
        isCloudPermissionDenied = true;
      }
    }

    // 클라우드 최종 동기화 결과에 따른 상태 로그 기록 - 요구사항 10
    if (isCloudSuccess) {
      console.log("[FIRESTORE_SAVE_SUCCESS]");
    } else {
      console.log("[FIRESTORE_SAVE_FAILED]");
      if (isCloudPermissionDenied) {
        console.log("[SAVE_FIRESTORE_PERMISSION_DENIED]");
      }
    }

    // 최종 결과 요약 출력 및 상태 업데이트 - 요구사항 5, 7, 10
    console.log("[SAVE_RESULT] SUCCESS - Saved to IndexedDB");
    console.log("[SAVE_COMPLETE]");

    const isPayloadTooLarge = cloudResult?.isPayloadTooLarge || false;

    setIsDirty(false);
    setLastSavedAt(new Date().toISOString());

    if (isPayloadTooLarge) {
      setSaveState('로컬 저장 완료 / 클라우드 반영 대기');
    } else if (isCloudSuccess) {
      setSaveState('저장 완료 / 다른 PC에서도 확인 가능');
    } else {
      setSaveState('로컬 저장 완료 / 클라우드 반영 대기');
    }

    // 6. 경고 및 메시지 최종 조율 노출 (Requirements 4, 5, 7, 10 만족)
    if (showAlert) {
      if (isLocalStorageQuotaExceeded) {
        try {
          alert("경고: 브라우저 저장공간이 부족하여 대장 캐시 목록 갱신에 실패했습니다. (하지만 점검 기록의 상세 상세정보는 로컬 IndexedDB 데이터베이스에 아주 안전하게 임시저장 완료되었습니다!)");
        } catch (_) {}
      } else if (isPayloadTooLarge) {
        try {
          alert("로컬 저장은 완료되었습니다.\n클라우드 저장은 데이터 용량이 커서 보류되었습니다.\n사진 저장소 구조 개선 후 다른 PC 동기화가 가능합니다.");
        } catch (_) {}
      } else if (!isCloudSuccess) {
        if (isCloudPermissionDenied) {
          try {
            alert("임시저장 성공: 로컬에 성공적으로 저장되었습니다.\n단, 클라우드 저장소(Firestore) 쓰기 권한이 없어 동기화되지 않았습니다. (메시지: 클라우드 저장소(Firestore) 쓰기 권한이 없습니다.)");
          } catch (_) {}
        } else {
          try {
            alert("로컬 저장 완료, 클라우드 동기화 실패\n(상세: " + (cloudErrorMsg || "네트워크 연결 불안정") + ")");
          } catch (_) {}
        }
      }
    }

    return true; // IndexedDB 성공 기준으로 true 반환
  };

  /**
   * @function handleBack
   * @description 저장되지 않은 변경사항(isDirty)이 있는 경우 브라우저 confirm 확인 모달을 띄우고,
   *              그렇지 않거나 승인받은 경우 취소 및 뒤로 가기 콜백을 정상 실행합니다.
   */
  const handleBack = () => {
    logFunctionCall('ChecklistInput.handleBack', { isDirty });
    if (isDirty) {
      const confirmLeave = window.confirm(
        "저장되지 않은 변경사항이 있습니다. 저장하지 않고 이동하면 입력 내용이 사라질 수 있습니다. 이동하시겠습니까?"
      );
      if (!confirmLeave) return;
    }
    onCancel();
  };

  /**
   * @function handleSaveStay
   * @description 현재 저장(화면 유지) 버튼 클릭 시 동작하는 처리기입니다.
   */
  const handleSaveStay = async () => {
    logFunctionCall('handleSaveStay');
    console.log("[현재 저장 클릭]");
    console.log("[SAVE_TEMPLATE] button clicked - currently saving stay inside screen");
    
    setSavingStatus('saving');
    
    try {
      const normalizedItems = normalizeChecklistOrder(items);
      const payload = buildInspectionPayload('작성중', normalizedItems);
      console.log("[SAVE_TEMPLATE] payload", payload);
      
      if (!validateInspectionPayload(payload, 'INSPECTION_SAVE')) {
        setSavingStatus('idle');
        return;
      }
      
      const success = await saveInspectionRecord(payload, { mode: 'manual-save', preserveScreen: true, showAlert: true });
      if (success) {
        setSavingStatus('saved');
        console.log("[SAVE_TEMPLATE] success", payload.id);
        showToast("안전보건 점검 내용이 로컬에 저장되었습니다.", "success");
      } else {
        console.error("[SAVE_TEMPLATE] failed - saveInspectionRecord returned false");
        setSavingStatus('idle');
        setSaveState('저장 실패');
        showToast("저장에 실패했습니다. 필수값 입력 및 권한을 확인해주세요.", "error");
      }
    } catch (error: any) {
      console.error("[SAVE_TEMPLATE] failed with exception", error);
      setSavingStatus('idle');
      setSaveState('저장 실패');
      showToast("저장 시 예외 오류가 발생했습니다.", "error");
      try {
        alert("저장 오류: " + error.message);
      } catch (_) {}
    } finally {
      setTimeout(() => {
        setSavingStatus('idle');
      }, 1500);
    }
  };

  /**
   * @function handleSaveAndGoList
   * @description 임시 저장 후 목록 이동 버튼 클릭 시 동작하는 처리기입니다.
   */
  const handleSaveAndGoList = async () => {
    logFunctionCall('handleSaveAndGoList');
    console.log("[임시 저장 클릭]");
    console.log("[SAVE_TEMPLATE] button clicked - saving and navigating to list");
    
    setSavingStatus('saving');
    showToast("저장 중입니다...", "info");
    
    try {
      const normalizedItems = normalizeChecklistOrder(items);
      const payload = buildInspectionPayload('작성중', normalizedItems);
      console.log("[SAVE_TEMPLATE] payload", payload);

      if (!validateInspectionPayload(payload, 'INSPECTION_SAVE')) {
        setSavingStatus('idle');
        return;
      }
      
      const success = await saveInspectionRecord(payload, { mode: 'draft-save-and-exit', preserveScreen: false, showAlert: true });
      if (success) {
        setSavingStatus('saved');
        console.log("[SAVE_TEMPLATE] success", payload.id);
        showToast("임시 저장 완료! 목록 대장 화면으로 이동합니다.", "success");
        try {
          alert("임시 저장되었습니다. 목록 대장 화면으로 이동합니다.");
        } catch (_) {}
        
        // 목록 이전 이동
        setTimeout(() => {
          onCancel();
        }, 200);
      } else {
        console.error("[SAVE_TEMPLATE] failed - saveInspectionRecord returned false");
        setSavingStatus('idle');
        setSaveState('저장 실패');
        showToast("저장에 실패했습니다. 필수값 입력 및 권한을 확인해주세요.", "error");
      }
    } catch (error: any) {
      console.error("[SAVE_TEMPLATE] failed with exception", error);
      setSavingStatus('idle');
      setSaveState('저장 실패');
      showToast("저장 시 예외 오류가 발생했습니다.", "error");
      try {
        alert("종료 및 세이브 중 오류: " + error.message);
      } catch (_) {}
    }
  };

  /**
   * @function saveInspectionDraft
   * @description 레거시 코드 및 handleSubmit 연동 하위 호환성을 위해 제공되는 가구 대리 매핑 함수입니다.
   */
  const saveInspectionDraft = async (payload: InspectionRecord, stayCurrentScreen: boolean = false, isAutoSave = false): Promise<boolean> => {
    return saveInspectionRecord(payload, {
      mode: isAutoSave ? 'manual-save' : (stayCurrentScreen ? 'manual-save' : 'draft-save-and-exit'),
      preserveScreen: stayCurrentScreen || isAutoSave,
      showAlert: !isAutoSave
    });
  };

  /**
   * @function loadInspectionDraft
   * @description 레거시 복원 로직 호환성을 위한 복원 어시스턴트 매퍼입니다.
   */
  const loadInspectionDraft = (siteId: string, inspectionDate: string, userEmail: string): boolean => {
    logFunctionCall('loadInspectionDraft', { siteId, inspectionDate, userEmail });
    if (!siteId || !inspectionDate) return false;
    const { draftStr: stored, key: draftKey } = findAndResolveDraft({
      siteId,
      quarter,
      date: inspectionDate,
      userEmail
    });
    if (stored) {
      try {
        const draft = JSON.parse(stored) as InspectionRecord;
        if (draft) {
          loadInspectionRecord(draft.id);
          return true;
        }
      } catch (e) {
        console.error('Failed to parse matched draft payload', e);
      }
    }
    return false;
  };

  /**
   * @function handleApplyLatestQuestions
   * @description 최신 체크리스트 템플릿 정보를 원격 Firestore로부터 강제 재동기화하여 조회하고, 작성 중인 내용과 안전하게 수동 결합합니다.
   */
  const handleApplyLatestQuestions = async () => {
    logFunctionCall('handleApplyLatestQuestions');
    if (!quarter || !selectedWpId) {
      alert('분기 및 사업장이 올바르게 명시되지 않았습니다.');
      return;
    }
    
    if (!window.confirm('체크리스트 문항관리의 최신 활성화 버전을 현재 기입/수정 중인 문항에 반영하겠습니까? 작성 중인 점검 내용 평가는 유지되나 신규 문항이 유입되거나 순서가 조정될 수 있습니다.')) {
      return;
    }

    const industry = currentWorkplace?.industry || '';
    setIsTemplateLoading(true);

    try {
      const resolved = await resolveChecklistTemplate({
        db,
        quarter,
        industry,
        forceRefresh: true,
        allowInitialFallback: false
      });

      if (!resolved || resolved.source === 'none' || !resolved.items || resolved.items.length === 0) {
        setHasDraftOnly(!!resolved?.hasDraftOnly);
        const msg = resolved?.hasDraftOnly
          ? '현재 게시(활성화)된 평가표가 없습니다.\n문항 버전관리에서 업로드된 초안을 [활성화 게시]해 주세요.'
          : '현재 게시(활성화)된 평가표가 없습니다.\n문항 버전관리에서 평가표를 [활성화 게시]해 주십시오.';
        alert(msg);
        setTemplateError(msg.replace(/\n/g, ' '));
        return;
      }

      setQuestionSetVersionId(resolved.templateId || '');
      setQuestionSetVersion(resolved.versionNumber || 1);
      setQuestionSetVersionName(resolved.templateName || `${formatQuarterToDisplay(quarter)} 점검표`);
      setTemplateScope(resolved.templateScope || 'global');
      setTemplateSource(resolved.source);
      setHasDraftOnly(false);
      setUseOfficerBonus(resolved.useOfficerBonus);
      setUseDisasterDeduction(resolved.useDisasterDeduction);
      setTemplateError(null);

      setItems(prevItems => {
        const merged = normalizeChecklistOrder(mergeItemsWithTemplate(prevItems, resolved.items));
        alert(`최신 활성 문항 버전이 정상 반영되었습니다!\n- 버전: ${resolved.templateName} (v${resolved.versionNumber || 1})\n- 총 문항 수: ${merged.length}개\n- 최대 배점: ${calculateDynamicMaxScore(merged)}점`);
        return merged;
      });
    } catch (err: any) {
      console.error('Failed to resolve checklist template for manual sync:', err);
      alert(`점검 문항 동기화 실패: ${err.message || err}`);
    } finally {
      setIsTemplateLoading(false);
    }
  };

  /**
   * @function handleSubmit
   * @description 작성중인 폼의 전체 내용을 수집하여 임시 보관하거나, 최종적인 필수 데이터 검증 절차를 거친 후 완료 제출 처리를 단행합니다.
   * @param {'작성중' | '완료'} finalStatus - 저장하고자 하는 점검결과의 마감 상태 구분
   * @param {boolean} [stayCurrentScreen=false] - 저장 작업 완료 후 화면 목록으로의 복귀를 미루고 현 위치에 체류할지 여부
   */
  const handleSubmit = (finalStatus: '작성중' | '완료', stayCurrentScreen: boolean = false) => {
    logFunctionCall('handleSubmitForm', { finalStatus, stayCurrentScreen });

    // 완료기록 일반 수정 차단 가드 (단, 잠금 해제 상태일 때는 원활한 수정 허용)
    if (!isFormUnlocked && loadedRecordRef.current && isInspectionLocked(loadedRecordRef.current)) {
      if (confirm("해당 점검기록은 최종완료된 상태입니다.\n\n사후 수정을 위해 점검표 잠금을 해제하고 수정을 진행하시겠습니까?")) {
        loadedRecordRef.current = {
          ...loadedRecordRef.current,
          isLocked: false,
          status: '작성중'
        };
        setIsFormUnlocked(true);
        setStatus('작성중');
        setIsDirty(true);
        setSaveState('잠금 해제됨 (수정 가능)');
        showToast('점검 완료 잠금이 해제되었습니다. 수정 후 저장이 진행됩니다.', 'info');
      } else {
        setIsPostEditOpen(true);
        return;
      }
    }
    
    // (1) 기본 필수 기입장 필수 유효 검진
    if (!selectedWpId) {
      showToast('점검 사업장을 필수로 지정해주십시오.', 'warning');
      try {
        alert('점검 사업장을 필수로 지정해주십시오.');
      } catch (_) {}
      return;
    }

    if (items.length === 0) {
      showToast('유효한 점검 문항이 없습니다. 평가표를 먼저 확인해 주십시오.', 'warning');
      try {
        alert('유효한 점검 문항이 없습니다. 사업장을 선택하거나 문항 버전관리에서 활성 평가표를 확인해 주십시오.');
      } catch (_) {}
      return;
    }

    if (!inspectorPrimary) {
      showToast('점검자(정)명을 구체적으로 기재해주십시오.', 'warning');
      try {
        alert('점검자(정)명을 구체적으로 기재해주십시오.');
      } catch (_) {}
      return;
    }

    // (2) 권한 유효성 선제 진단 (ChecklistInput 단에서도 canSave 보안 처리 가이드)
    if (currentUser) {
      const isAllowed = canSave(currentUser);
      if (!isAllowed) {
        showToast("점검 저장 권한이 없습니다. 관리자 및 지정 승인자 계정만 작성 저장할 수 있습니다.", "error");
        try {
          alert("점검 저장 권한이 없습니다. 관리자 및 지정 승인자 계정만 작성 저장할 수 있습니다.");
        } catch (_) {}
        logEvent('AUTH_DENIED', 'Insufficent authority level to commit inspection edits.');
        return;
      }
    }

    // (3) 미입력 항목이 잔존할 시 최종 완료 저장 차단 및 자동 포커스/이동 기능 작동
    if (finalStatus === '완료') {
      const firstUnentered = items.find(itm => !itm.selectedAnswer);
      if (firstUnentered) {
        logEvent('VALIDATION_FAIL', `Unentered checklist item caught: [${firstUnentered.id}]`);
        
        // 해당 문항이 속한 탭 탐색 후 동기화 조정 - 지능형 카테고리 맵퍼 적용으로 안전하고 유연하게 이동
        const cDiv = resolveCanonicalQuestionDivision(firstUnentered);
        let targetTab: 'SYSTEM' | 'HAZARD' | 'OFFICER' | 'DISASTER' = 'HAZARD';
        
        if (cDiv === 'SYSTEM') {
          targetTab = 'SYSTEM';
        } else if (cDiv === 'OFFICER') {
          targetTab = 'OFFICER';
        } else if (cDiv === 'HAZARD') {
          targetTab = 'HAZARD';
        } else {
          const divisionClean = (firstUnentered.division || '').trim().replace(/\s+/g, '');
          if (divisionClean.includes('재해') || divisionClean.includes('감점') || divisionClean === 'DISASTER' || divisionClean.includes('사고')) {
            targetTab = 'DISASTER';
          } else {
            targetTab = 'HAZARD';
          }
        }

        setSelectedTab(targetTab);
        setHighlightedItemId(firstUnentered.id);

        const firstUnenteredDisplayNo = firstUnentered.displayNo ?? firstUnentered.questionNo ?? firstUnentered.order ?? firstUnentered.no ?? (items.indexOf(firstUnentered) + 1);
        
        const warningMsg = `미입력된 점검 항목이 존재합니다. 미입력 항목(No. ${firstUnenteredDisplayNo} - ${firstUnentered.question})이 위치한 [${targetTab === 'SYSTEM' ? '안전보건관리체계' : targetTab === 'HAZARD' ? '위험요인 파악 및 통제' : '안전보건직책자평가'}] 탭으로 연동 스크롤 이동합니다.`;
        showToast(warningMsg, 'warning');
        try {
          alert(warningMsg);
        } catch (_) {}

        // DOM 렌더링 동기화 및 탭 변경 완료를 위해 약간의 지연시간을 연출
        setTimeout(() => {
          const element = document.getElementById(`input-row-${firstUnentered.id}`);
          if (element) {
            element.scrollIntoView({ behavior: 'smooth', block: 'center' });
            
            // 해당 평가등급 버튼 그룹 중 우수 버튼에 포커싱
            const firstButton = element.querySelector('button');
            if (firstButton) {
              firstButton.focus();
            }
          }
        }, 150);

        // 4초 후 하이라이트 상태 해제
        setTimeout(() => {
          setHighlightedItemId(null);
        }, 4050);

        return;
      }
    }

    const matchedWp = WORKPLACES.find(w => w.id === selectedWpId);
    if (!matchedWp) return;

    setSavingStatus('saving');

    const normalizedItems = normalizeChecklistOrder(items);
    const payload = buildInspectionPayload(finalStatus, normalizedItems);

    if (!validateInspectionPayload(payload, 'INSPECTION_SAVE')) {
      setSavingStatus('idle');
      return;
    }

    // (5) 하이브리드 세이브 동작 제어
    const saveMode = finalStatus === '완료' ? 'final-submit' : (stayCurrentScreen ? 'manual-save' : 'draft-save-and-exit');
    saveInspectionRecord(payload, { mode: saveMode, preserveScreen: stayCurrentScreen, showAlert: true })
      .then((success) => {
        if (success) {
          setSavingStatus('saved');
          // 수동 저장 규격으로 상태 반영 (요구사항 7)
          setSaveState(finalStatus === '완료' ? '저장 완료' : '저장 완료');
          setStatus(finalStatus);
          console.log('[ChecklistInput] Inspection draft saved payload successfully:', payload);
          
          if (stayCurrentScreen) {
            // "현재 저장 (화면 유지)" 클릭 행동 수렴 시
            showToast("현재 점검 사항이 화면 상에서 성공적으로 저장되었습니다.", "success");
            try {
              alert("현재 내용이 저장되었습니다.");
            } catch (_) {}
          } else {
            const successMsg = finalStatus === '완료'
              ? "안전보건 점검 사항 최종 제출이 완료되어 목록판으로 이동합니다!"
              : "안전보건 점검 사항 임시 보정이 저장되어 목록판으로 이동합니다.";
            showToast(successMsg, "success");
          }

          // 최종완료 정식 완료 제출일 때만 드래프트 임시 초안을 폐쇄 소거 처리
          if (finalStatus === '완료') {
            const userEmail = currentUser?.email || 'anonymous';
            const draftKey = buildInspectionDraftKey({ siteId: selectedWpId, quarter, date, userEmail });
            localStorage.removeItem(draftKey);
            const legacyKey = `inspection_draft_${selectedWpId}_${date}_${userEmail}`;
            localStorage.removeItem(legacyKey);
            logEvent('DRAFT_CLEAR', `Cleared active draft since record has been officially submitted. Keys: ${draftKey}, ${legacyKey}`);
          }
        } else {
          throw new Error('Save result indicates failure.');
        }
        
        setTimeout(() => {
          setSavingStatus('idle');
        }, 1500);
      })
      .catch(err => {
        console.error('ChecklistInput save callback error:', err);
        setSavingStatus('idle');
        alert("점검 데이터 저장 중 오류가 발생했습니다. 개발자 도구의 console.error 정보를 참고해 주십시오.");
      });
  };

  // 세부 탭 렌더 필터링
  const tabItems = useMemo(() => {
    logFunctionCall('tabItemsFiltering', { selectedTab, itemsCount: items.length });
    const filtered = items.filter(i => {
      const cDiv = resolveCanonicalQuestionDivision(i);
      let itemTab: 'SYSTEM' | 'HAZARD' | 'OFFICER' | 'DISASTER' = 'HAZARD';
      
      if (cDiv === 'SYSTEM') {
        itemTab = 'SYSTEM';
      } else if (cDiv === 'OFFICER') {
        itemTab = 'OFFICER';
      } else if (cDiv === 'HAZARD') {
        itemTab = 'HAZARD';
      } else {
        const divisionClean = (i.division || '').trim().replace(/\s+/g, '');
        if (divisionClean.includes('재해') || divisionClean.includes('감점') || divisionClean === 'DISASTER' || divisionClean.includes('사고')) {
          itemTab = 'DISASTER';
        } else {
          itemTab = 'HAZARD';
        }
      }
      
      return itemTab === selectedTab;
    });

    // 모바일 전용 미입력/미흡 필터 레이어 통합
    let list = filtered;
    if (viewUnenteredOnly) {
      list = list.filter(itm => !itm.selectedAnswer);
    }
    if (viewPoorOnly) {
      list = list.filter(itm => itm.selectedAnswer === '미흡');
    }
    // 탭 필터링은 오직 필터 역할만 수행하므로 원래의 고유 일련번호(no, displayNo 등)가 임의 수정되지 않도록 normalize를 호출하지 않고 그대로 반환합니다.
    return list;
  }, [items, selectedTab, viewUnenteredOnly, viewPoorOnly]);

  return (
    <div id="checklist-input-view" className="space-y-6">
      
      {/* 최상단 네비 랙 */}
      <div className="flex items-center justify-between bg-white p-4.5 rounded-2xl border border-slate-100 shadow-sm">
        <button
          id="btn-input-back"
          onClick={handleBack}
          className="py-1.5 px-3 rounded-lg hover:bg-slate-50 transition-all font-semibold text-slate-500 hover:text-slate-700 text-xs flex items-center gap-1.5 border border-slate-200"
        >
          <ArrowLeft className="w-4 h-4" />
          목록으로 이탈
        </button>

        {/* 실시간 실지 자동 저장 인디케이터 배지 보강 */}
        <div className="flex items-center gap-2">
          {savingStatus === 'saving' && (
            <span className="inline-flex items-center gap-1.5 py-1 px-2.5 rounded-full text-[10px] font-bold text-amber-600 bg-amber-50 border border-amber-200 animate-pulse">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500"></span>
              저장 중...
            </span>
          )}
          {savingStatus === 'saved' && (
            <span className="inline-flex items-center gap-1.5 py-1 px-2.5 rounded-full text-[10px] font-bold text-emerald-600 bg-emerald-50 border border-emerald-200 animate-scale-in">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
              자동저장 완료 {autoSaveTime ? `${autoSaveTime}` : ''}
            </span>
          )}
          {savingStatus === 'error' && (
            <span className="inline-flex items-center gap-1.5 py-1 px-2.5 rounded-full text-[10px] font-bold text-rose-600 bg-rose-50 border border-rose-200 animate-bounce">
              <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-ping"></span>
              저장 실패 {autoSaveError ? `(${autoSaveError})` : ''}
            </span>
          )}
          {savingStatus === 'idle' && (
            <span className="inline-flex items-center gap-1.5 py-1 px-2.5 rounded-full text-[10px] font-bold text-slate-500 bg-slate-50 border border-slate-200">
              <span className="w-1.5 h-1.5 rounded-full bg-slate-400"></span>
              대기 중
            </span>
          )}
          
          <span className="hidden sm:inline text-xs font-bold text-slate-400">
            {editRecordId ? '점검 이력 상세편집수정기' : '신규 점검 체크시트 입력기'}
          </span>
        </div>
      </div>

      {/* 완료된 점검기록 편집 시 6종 디지털 서명 보존 안내 배너 */}
      {editRecordId && loadedRecordRef.current?.status === '완료' && (
        <div className="bg-amber-50 border border-amber-200 text-amber-900 px-4 py-3 rounded-2xl flex items-center justify-between shadow-xs">
          <div className="flex items-center gap-2.5">
            <CheckCircle className="w-5 h-5 text-amber-600 shrink-0" />
            <div>
              <span className="text-xs font-bold block">완료된 점검기록 편집 모드 (사진 사후첨부 모드)</span>
              <span className="text-[11px] text-amber-700/90 block mt-0.5">
                완료된 점검기록의 현장사진/첨부파일을 보강하는 모드입니다. 기존 등록된 6종 디지털 결재 서명 및 완결 상태는 안전하게 보존됩니다.
              </span>
            </div>
          </div>
          {Object.keys(normalizeInspectionSignatures(loadedRecordRef.current?.signatures)).length > 0 && (
            <span className="bg-amber-200/80 text-amber-950 text-[11px] font-extrabold px-3 py-1 rounded-full whitespace-nowrap shadow-2xs border border-amber-300">
              디지털 서명 6종 보존 중
            </span>
          )}
        </div>
      )}

      {/* 2단 반응형 그리드 주 양식 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        
        {/* 왼쪽 상세 지표 입력 폼 (8레벨) */}
        <div className="lg:col-span-8 space-y-6">
          
          {/* 1. 기본 정보 입력 세션 */}
          <div className="bg-white p-6 rounded-2xl border border-slate-100 shadow-sm space-y-4">
            <h3 className="text-[15px] md:text-[16px] font-bold text-slate-800 border-l-4 border-indigo-600 pl-2">1. 점검 기본 정보</h3>
            
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-[14px] md:text-[15px]">
              
              <div>
                <label className="text-slate-600 font-bold mb-1.5 block flex items-center gap-1.5">
                  대상 사업장
                  {currentUser?.role === 'site' && (
                    <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 bg-amber-50 text-amber-700 border border-amber-200 rounded text-[11px] font-bold">
                      <Lock className="w-3 h-3" /> 소속 정보 고정
                    </span>
                  )}
                </label>
                <select
                  id="select-input-wp"
                  value={selectedWpId}
                  disabled={currentUser?.role === 'site'}
                  onChange={(e) => handleWorkplaceChange(e.target.value)}
                  className="w-full h-11 py-2 px-3 border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none focus:border-indigo-600 transition-all font-semibold text-[15px] md:text-[16px] text-slate-800 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                >
                  <option value="">사업장 선택...</option>
                  {WORKPLACES.filter(w => 
                    (!isHeadOfficeWorkplace(w) && w.status !== 'closed' && w.status !== 'paused' && w.isActive !== false && w.isDeleted !== true) || 
                    w.id === selectedWpId
                  ).map(w => (
                    <option key={w.id} value={w.id}>{w.name} ({w.region} - {w.industry})</option>
                  ))}
                </select>
                {currentWorkplace && (
                  isTemplateLoading ? (
                    <span className="mt-2 text-[12px] text-indigo-700 font-bold bg-indigo-50 border border-indigo-200 px-2.5 py-1 rounded-md inline-flex items-center gap-1.5">
                      <RefreshCw className="w-3 h-3 animate-spin text-indigo-600" />
                      산업 분류: {currentWorkplace.industry} 평가표 조회 중...
                    </span>
                  ) : templateError ? (
                    <span className="mt-2 text-[12px] text-rose-700 font-bold bg-rose-50 border border-rose-200 px-2.5 py-1 rounded-md inline-flex items-center gap-1.5">
                      <AlertTriangle className="w-3 h-3 text-rose-600" />
                      산업 분류: {currentWorkplace.industry} (활성 평가표 없음)
                    </span>
                  ) : questionSetVersionId === 'VER_DEFAULT_2026_V1' ? (
                    <span className="mt-2 text-[12px] text-amber-700 font-bold bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-md inline-flex items-center gap-1.5">
                      <AlertTriangle className="w-3 h-3 text-amber-600" />
                      시스템 기본본 (운영 활성 평가표 등록 필요)
                    </span>
                  ) : items.length > 0 ? (
                    templateScope === 'industry' ? (
                      <span className="mt-2 text-[12px] text-emerald-700 font-bold bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-md inline-flex items-center gap-1.5">
                        <CheckCircle className="w-3 h-3 text-emerald-600" />
                        {currentWorkplace.industry} 맞춤 평가표 적용 · v{questionSetVersion} · {items.length}문항
                      </span>
                    ) : (
                      <span className="mt-2 text-[12px] text-emerald-700 font-bold bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-md inline-flex items-center gap-1.5">
                        <CheckCircle className="w-3 h-3 text-emerald-600" />
                        전사 공통 평가표 적용 · v{questionSetVersion} · {items.length}문항
                      </span>
                    )
                  ) : (
                    <span className="mt-2 text-[12px] text-amber-700 font-bold bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-md inline-flex items-center gap-1.5">
                      <AlertTriangle className="w-3 h-3 text-amber-600" />
                      산업 분류: {currentWorkplace.industry} (적용 가능한 활성 평가표 없음)
                    </span>
                  )
                )}
              </div>

              <div>
                <label className="text-slate-600 font-bold mb-1.5 block">점검 실시자(일시)</label>
                <input
                  id="input-input-date"
                  type="date"
                  value={date}
                  disabled={currentUser?.role === 'site'}
                  onChange={(e) => { setDate(e.target.value); setIsDirty(true); setSaveState('저장되지 않은 변경사항 있음'); }}
                  className="w-full h-11 py-2 px-3 border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none focus:border-indigo-600 transition-all font-mono text-[15px] md:text-[16px] text-slate-800 font-semibold disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                />
              </div>

              <div>
                <label htmlFor="select-input-quarter" className="text-slate-600 font-bold mb-1.5 block">평가 점검 분기</label>
                <select
                  id="select-input-quarter"
                  value={quarter}
                  disabled={currentUser?.role === 'site'}
                  onChange={(e) => { setQuarter(e.target.value); setIsDirty(true); setSaveState('저장되지 않은 변경사항 있음'); }}
                  className="w-full h-11 py-2 px-3 border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none focus:border-indigo-600 transition-all font-semibold text-[15px] md:text-[16px] text-slate-800 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                >
                  {quartersList.map(q => (
                    <option key={q} value={q}>{formatQuarterToDisplay(q)}</option>
                  ))}
                </select>
              </div>

            </div>

            {/* 적용 문항 버전 메타 표시기 */}
            <div className={`border rounded-xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-4 transition-all ${
              templateError 
                ? 'bg-rose-50/70 border-rose-200 text-rose-900' 
                : isTemplateLoading 
                ? 'bg-indigo-50/40 border-indigo-200 text-indigo-950' 
                : 'bg-slate-50 border-slate-200'
            }`}>
              <div className="space-y-1">
                <span className="text-[10px] font-black text-indigo-600 uppercase tracking-wider block">평가문항 버전 정보</span>
                {isTemplateLoading ? (
                  <strong className="text-sm text-indigo-700 flex items-center gap-2 font-bold">
                    <RefreshCw className="w-4 h-4 animate-spin text-indigo-600" />
                    최신 평가표 문항을 동기화하여 불러오는 중...
                  </strong>
                ) : templateError ? (
                  <div>
                    <strong className="text-sm text-rose-700 flex items-center gap-1.5 font-bold">
                      <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                      {templateError}
                    </strong>
                    <p className="text-[11px] text-rose-600 mt-1 font-medium">
                      {hasDraftOnly
                        ? '업로드된 초안(draft) 평가표가 식별되었습니다. 신규 점검에 적용하려면 [문항 버전관리]에서 [현재 초안 활성화 게시]를 진행해 주십시오.'
                        : '[문항 버전관리] 메뉴에서 평가표를 새로 업로드하거나 기존 초안 버전을 활성화(active)한 후 다시 시도해 주십시오.'}
                    </p>
                  </div>
                ) : !editRecordId && !selectedWpId ? (
                  <div>
                    <strong className="text-sm text-slate-700 flex items-center gap-1.5 font-bold">
                      <Layers className="w-4 h-4 text-slate-400" />
                      점검 사업장 선택 대기
                    </strong>
                    <p className="text-[11px] text-slate-500">
                      상단에서 사업장을 선택하면 해당 업종 및 분기에 배정된 활성 평가표가 자동으로 불러와집니다.
                    </p>
                  </div>
                ) : (
                  <>
                    <strong className="text-sm text-slate-800 flex items-center gap-1.5 font-bold">
                      <Layers className="w-4 h-4 text-indigo-500" />
                      {questionSetVersionName || `${formatQuarterToDisplay(quarter)} 점검표`} {templateSource === 'scoped_question_version' && questionSetVersion > 0 ? `(버전 #${questionSetVersion})` : ''}
                    </strong>
                    <p className="text-[11px] text-slate-500 max-w-xl">
                      이 점검은 생성 시점의 문항, 배점 및 평가기준을 스냅샷으로 영구 고정합니다. 사후 문항 개정이 있더라도 이 점검기록은 변경되지 않습니다.
                    </p>
                  </>
                )}
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <div className="grid grid-cols-2 gap-4 shrink-0 font-mono text-[11px] bg-white border border-slate-100 p-3 rounded-lg text-slate-600 min-w-[150px]">
                  <div>
                    <span className="text-slate-400 block text-[9px] font-black uppercase">총 문항 수</span>
                    <strong className="text-slate-800 text-sm font-extrabold">{items.length}개</strong>
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[9px] font-black uppercase">최대 배점</span>
                    <strong className="text-indigo-600 text-sm font-extrabold">{calculateDynamicMaxScore(items)}점</strong>
                  </div>
                </div>

                {selectedWpId && (
                  <button
                    type="button"
                    onClick={handleApplyLatestQuestions}
                    disabled={isTemplateLoading}
                    title="Firestore에서 최신 활성 평가표를 다시 불러옵니다."
                    className="p-2.5 bg-white border border-slate-200 hover:bg-slate-50 active:scale-95 text-slate-700 font-bold rounded-lg text-xs flex items-center gap-1.5 shadow-3xs cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isTemplateLoading ? 'animate-spin text-indigo-600' : 'text-slate-500'}`} />
                    <span className="hidden sm:inline">평가표 새로고침</span>
                  </button>
                )}
              </div>
            </div>

            {/* 관리자 평가표 도구: 신규 점검 생성 · CSV 양식 다운로드 · CSV 업로드 (쓰기 권한은 Firestore 규칙이 검증) */}
            {isUserAdmin(currentUser) && (
              <ChecklistTemplateToolbar
                quartersList={quartersList}
                quarter={quarter}
                defaultIndustry={currentWorkplace?.industry}
                onQuartersChanged={(quarters, createdQuarter) => {
                  setQuartersList(quarters);
                  saveQuarters(quarters);
                  // 신규 작성 중일 때만 새 분기로 전환합니다 (기존 점검기록 수정 중에는 분기를 바꾸지 않음)
                  if (!editRecordId) setQuarter(createdQuarter);
                }}
                onTemplateSaved={(savedQuarter, savedIndustry) => {
                  if (savedQuarter !== quarter || savedIndustry !== (currentWorkplace?.industry || '')) return;
                  const hasAnswers = items.some(it => it.selectedAnswer);
                  if (!editRecordId && !hasAnswers) {
                    setTemplateReloadKey(k => k + 1);
                  } else {
                    alert('작성 중인 점검에 새 평가표를 반영하려면 「평가표 새로고침」을 눌러 주세요.');
                  }
                }}
              />
            )}

            {/* 수검자 및 점검자 이름 수집 슬롯 */}
            <div className="space-y-4 pt-4 border-t border-slate-100 text-[14px]">
              
              {/* Row 1: 점검자 라인 */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="text-slate-500 mb-1.5 block font-bold">안전보건팀장</label>
                  <input
                    id="input-inspector-team-leader"
                    type="text"
                    placeholder="예: 정대운"
                    value={inspectorTeamLeader}
                    disabled={currentUser?.role === 'site'}
                    onChange={(e) => { setInspectorTeamLeader(e.target.value); setIsDirty(true); setSaveState('저장되지 않은 변경사항 있음'); }}
                    className="w-full h-11 py-2 px-3 border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none text-[15px] md:text-[16px] text-slate-800 font-medium disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                  />
                </div>

                <div>
                  <label className="text-slate-500 mb-1 block font-bold">점검자(정)</label>
                  <input
                    id="input-inspector-primary"
                    type="text"
                    placeholder="예: 홍길동"
                    value={inspectorPrimary}
                    disabled={currentUser?.role === 'site'}
                    onChange={(e) => { setInspectorPrimary(e.target.value); setIsDirty(true); setSaveState('저장되지 않은 변경사항 있음'); }}
                    className="w-full py-1.5 px-3.5 border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none text-slate-800 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                  />
                </div>

                <div>
                  <label className="text-slate-500 mb-1 block font-bold">점검자(부)</label>
                  <input
                    id="input-inspector-secondary"
                    type="text"
                    placeholder="예: 이순신"
                    value={inspectorSecondary}
                    disabled={currentUser?.role === 'site'}
                    onChange={(e) => { setInspectorSecondary(e.target.value); setIsDirty(true); setSaveState('저장되지 않은 변경사항 있음'); }}
                    className="w-full py-1.5 px-3.5 border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none text-slate-800 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                  />
                </div>
              </div>

              {/* Row 2: 피점검자(수검자) 라인 */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="text-slate-500 mb-1 block font-bold">안전보건총괄책임자</label>
                  <input
                    id="input-audited-general"
                    type="text"
                    placeholder="예: 공장장"
                    value={auditedGeneralManager}
                    disabled={currentUser?.role === 'site'}
                    onChange={(e) => { setAuditedGeneralManager(e.target.value); setIsDirty(true); setSaveState('저장되지 않은 변경사항 있음'); }}
                    className="w-full py-1.5 px-3.5 border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none text-slate-800 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                  />
                </div>

                <div>
                  <label className="text-slate-500 mb-1 block font-bold">안전보건관리담당자</label>
                  <input
                    id="input-audited-safety"
                    type="text"
                    placeholder="예: 안전담당자"
                    value={auditedSafetyOfficer}
                    disabled={currentUser?.role === 'site'}
                    onChange={(e) => { setAuditedSafetyOfficer(e.target.value); setIsDirty(true); setSaveState('저장되지 않은 변경사항 있음'); }}
                    className="w-full py-1.5 px-3.5 border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none text-slate-800 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                  />
                </div>

                <div>
                  <label className="text-slate-500 mb-1 block font-bold">관리감독자</label>
                  <input
                    id="input-audited-supervisor"
                    type="text"
                    placeholder="예: 생산팀장"
                    value={auditedSupervisor}
                    disabled={currentUser?.role === 'site'}
                    onChange={(e) => { setAuditedSupervisor(e.target.value); setIsDirty(true); setSaveState('저장되지 않은 변경사항 있음'); }}
                    className="w-full py-1.5 px-3.5 border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none text-slate-800 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                  />
                </div>
              </div>

            </div>

          </div>

          {/* 2. 대분류 세부 탭 배치 */}
          <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
            <div className="p-4.5 border-b border-slate-100 bg-white">
              <h3 className="text-sm font-bold text-slate-800 border-l-4 border-indigo-600 pl-2">2. 현장 체크리스트 평가 문항 입력</h3>
            </div>
            
            {/* 세부 탭 헤더 */}
            <div className="flex border-b border-slate-200 bg-slate-50 flex-wrap">
              <button
                id="tab-input-sys"
                type="button"
                onClick={() => setSelectedTab('SYSTEM')}
                className={`flex-1 min-w-[120px] py-3 text-center text-xs font-bold transition-all border-b-2 select-none ${
                  selectedTab === 'SYSTEM'
                    ? 'border-indigo-600 text-indigo-600 bg-white font-extrabold'
                    : 'border-transparent text-slate-500 hover:text-slate-800 hover:bg-slate-100/50'
                }`}
              >
                안전보건관리체계
              </button>
              <button
                id="tab-input-haz"
                type="button"
                onClick={() => setSelectedTab('HAZARD')}
                className={`flex-1 min-w-[120px] py-3 text-center text-xs font-bold transition-all border-b-2 select-none ${
                  selectedTab === 'HAZARD'
                    ? 'border-indigo-600 text-indigo-600 bg-white font-extrabold'
                    : 'border-transparent text-slate-500 hover:text-slate-800 hover:bg-slate-100/50'
                }`}
              >
                위험요인 파악 및 통제
              </button>
              <button
                id="tab-input-off"
                type="button"
                onClick={() => setSelectedTab('OFFICER')}
                className={`flex-1 min-w-[120px] py-3 text-center text-xs font-bold transition-all border-b-2 select-none ${
                  selectedTab === 'OFFICER'
                    ? 'border-indigo-600 text-indigo-600 bg-white font-extrabold'
                    : 'border-transparent text-slate-500 hover:text-slate-800 hover:bg-slate-100/50'
                }`}
              >
                안전보건직책자평가
                {!useOfficerBonus && <span className="text-[10px] text-rose-500 font-black ml-1.5 whitespace-nowrap bg-rose-50 px-1 py-0.5 border border-rose-150 rounded">제외</span>}
              </button>
              <button
                id="tab-input-dis"
                type="button"
                onClick={() => setSelectedTab('DISASTER')}
                className={`flex-1 min-w-[120px] py-3 text-center text-xs font-bold transition-all border-b-2 select-none ${
                  selectedTab === 'DISASTER'
                    ? 'border-indigo-600 text-indigo-600 bg-white font-extrabold'
                    : 'border-transparent text-slate-500 hover:text-slate-800 hover:bg-slate-100/50'
                }`}
              >
                재해현황 (감점)
                {!useDisasterDeduction && <span className="text-[10px] text-rose-500 font-black ml-1.5 whitespace-nowrap bg-rose-50 px-1 py-0.5 border border-rose-150 rounded">제외</span>}
              </button>
            </div>

            {/* 모바일 최적화 기입 편의 필터 제어반 */}
            <div className="bg-indigo-50/20 border-b border-indigo-150 p-4.5 space-y-3.5">
              <div className="flex items-center justify-between">
                <span className="text-[11.5px] font-black text-indigo-900 flex items-center gap-1.5">
                  <span>📱 모바일 점검 UX 도우미</span>
                </span>
                <div className="flex gap-1.5 text-[10.5px]">
                  <span className="bg-indigo-600 text-white font-extrabold px-2 py-0.5 rounded-full font-mono">
                    잔여 {scoresSummary.unenteredCount}개
                  </span>
                  {items.filter(i => i.selectedAnswer === '미흡').length > 0 && (
                    <span className="bg-rose-500 text-white font-extrabold px-2 py-0.5 rounded-full font-mono animate-pulse">
                      미흡 {items.filter(i => i.selectedAnswer === '미흡').length}건
                    </span>
                  )}
                </div>
              </div>

              {/* 4대 핵심 모바일 편의 조작 필터 패널 */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10.5px] font-black">
                {/* 미입력만 보기 */}
                <button
                  type="button"
                  onClick={() => setViewUnenteredOnly(!viewUnenteredOnly)}
                  className={`p-2 border rounded-xl flex items-center justify-center gap-1 cursor-pointer transition-all ${
                    viewUnenteredOnly 
                      ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm' 
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {viewUnenteredOnly ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  <span>미입력 문항만 보기</span>
                </button>

                {/* 미흡만 보기 */}
                <button
                  type="button"
                  onClick={() => setViewPoorOnly(!viewPoorOnly)}
                  className={`p-2 border rounded-xl flex items-center justify-center gap-1 cursor-pointer transition-all ${
                    viewPoorOnly 
                      ? 'bg-rose-600 text-white border-rose-600 shadow-sm' 
                      : 'bg-white text-rose-600 border-rose-100 hover:bg-rose-50/50'
                  }`}
                >
                  <AlertTriangle className="w-3.5 h-3.5 text-rose-500" />
                  <span>미흡 문항만 보기</span>
                </button>

                {/* 입력완료 접기 */}
                <button
                  type="button"
                  onClick={() => setIsAutoCollapseEnabled(!isAutoCollapseEnabled)}
                  className={`p-2 border rounded-xl flex items-center justify-center gap-1 cursor-pointer transition-all ${
                    isAutoCollapseEnabled 
                      ? 'bg-teal-600 text-white border-teal-600 shadow-sm' 
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <FolderMinus className="w-3.5 h-3.5" />
                  <span>입력완료 문항 접기</span>
                </button>

                {/* 다음 자동 이동 */}
                <button
                  type="button"
                  onClick={() => setIsAutoAdvanceEnabled(!isAutoAdvanceEnabled)}
                  className={`p-2 border rounded-xl flex items-center justify-center gap-1 cursor-pointer transition-all ${
                    isAutoAdvanceEnabled 
                      ? 'bg-amber-600 text-white border-amber-600 shadow-sm' 
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <ArrowRight className="w-3.5 h-3.5" />
                  <span>평가시 다음 이동</span>
                </button>
              </div>

              {/* 일괄 우수 처리 패널 (재해현황 제외) */}
              {selectedTab !== 'DISASTER' && (
                <div className="pt-2 border-t border-indigo-150/30">
                  <button
                    type="button"
                    onClick={handleAllExcellentForCurrentTab}
                    className="w-full p-2.5 bg-indigo-600 hover:bg-indigo-700 active:scale-[0.99] text-white font-extrabold rounded-xl shadow-sm text-[11px] flex items-center justify-center gap-2 transition-all cursor-pointer mb-2"
                  >
                    <CheckCircle className="w-4 h-4 text-white" />
                    <span>현재 대분류 전체 우수 처리</span>
                  </button>
                </div>
              )}

              {/* 사진 보조 유틸리티 버튼 */}
              <div className="pt-2 border-t border-indigo-150/30 flex gap-2">
                <button
                  type="button"
                  onClick={handleCleanDuplicatePhotos}
                  className="flex-1 p-2 bg-slate-100 hover:bg-slate-200 active:scale-[0.99] text-slate-700 border border-slate-250 font-bold rounded-xl shadow-xs text-[10px] flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                  title="현재 입력된 위험요인 현장사진 목록의 중복 항목을 정리합니다."
                >
                  <Trash2 className="w-3.5 h-3.5 text-slate-500" />
                  <span>중복 사진 정리</span>
                </button>
                <button
                  type="button"
                  onClick={handleRetryFailedPhotoUploads}
                  className="flex-1 p-2 bg-amber-50 hover:bg-amber-100 active:scale-[0.99] text-amber-800 border border-amber-250 font-bold rounded-xl shadow-xs text-[10px] flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                  title="인증 권한 실패 또는 미동기화된 임시 사진들을 재동기화(업로드)합니다."
                >
                  <RefreshCw className="w-3.5 h-3.5 text-amber-650" />
                  <span>사진 재동기화</span>
                </button>
              </div>
            </div>

            {/* 문항 입력 리스트 본문 */}
            <div className="divide-y divide-slate-100 max-h-[600px] overflow-y-auto p-6 space-y-6">
              
              <>
                <div className="space-y-4">
                  {isTemplateLoading ? (
                    <div className="p-12 text-center bg-indigo-50/30 border border-indigo-150 rounded-2xl">
                      <RefreshCw className="w-8 h-8 text-indigo-600 animate-spin mx-auto mb-3" />
                      <p className="text-indigo-950 font-bold text-sm">해당 분기/업종의 최신 평가표를 불러오는 중입니다...</p>
                      <p className="text-indigo-600/80 text-xs mt-1">Firestore 버전 데이터 및 오프라인 캐시를 동기화하고 있습니다.</p>
                    </div>
                  ) : templateError ? (
                    <div className="p-10 text-center bg-rose-50 border border-rose-200 rounded-2xl space-y-3">
                      <AlertTriangle className="w-8 h-8 text-rose-500 mx-auto" />
                      <div>
                        <h4 className="text-rose-900 font-extrabold text-sm">적용 가능한 활성 평가표가 없습니다</h4>
                        <p className="text-rose-700 text-xs mt-1 max-w-md mx-auto">{templateError}</p>
                      </div>
                      <div className="pt-2">
                        <button
                          type="button"
                          onClick={handleApplyLatestQuestions}
                          className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-lg text-xs shadow-sm transition-all"
                        >
                          평가표 다시 불러오기
                        </button>
                      </div>
                    </div>
                  ) : !editRecordId && !selectedWpId ? (
                    <div className="p-12 text-center bg-slate-50 border border-slate-200 border-dashed rounded-2xl">
                      <Layers className="w-8 h-8 text-slate-400 mx-auto mb-2" />
                      <p className="text-slate-700 font-bold text-sm">점검 대상 사업장을 먼저 선택해 주십시오</p>
                      <p className="text-slate-500 text-xs mt-1">사업장(업종)과 점검 분기를 선택하면 배정된 평가표 문항이 자동으로 로드됩니다.</p>
                    </div>
                  ) : (
                    <>
                      {/* 모바일 렌더링 카드 연동 */}
                      {tabItems.map((item) => {
                        const isHazard = (item.division || '').trim().replace(/\s+/g, '').includes('위험요인');
                        return (
                          <ChecklistItemMobile
                            key={item.id}
                            item={item}
                            isHazardSection={isHazard}
                            isHighlighted={highlightedItemId === item.id}
                            isAutoCollapseEnabled={isAutoCollapseEnabled}
                            isAutoAdvanceEnabled={isAutoAdvanceEnabled}
                            onAnswerChange={handleItemAnswer}
                            onCommentChange={handleItemCommentChange}
                            onRequirementChange={handleItemRequirementChange}
                            onPhotosChange={handleItemPhotosChange}
                            onAdvanceToNext={handleAdvanceToNext}
                            readOnly={currentUser?.role === 'site'}
                            inspectionId={recordId}
                            isQuotaExceeded={isQuotaExceeded}
                            userId={currentUser?.id || currentUser?.email || 'inspector'}
                            quarter={quarter}
                            workplaceName={currentWorkplace?.name}
                          />
                        );
                      })}

                      {/* 필터링 결과가 하나도 없을 때 안내 */}
                      {tabItems.length === 0 && (
                        <div className="p-12 text-center bg-slate-50 border border-slate-200 border-dashed rounded-2xl shadow-3xs">
                          <p className="text-slate-500 font-extrabold text-xs">선택한 조건에 매칭되는 점검 항목이 없습니다.</p>
                          <p className="text-slate-400 text-[10px] mt-1.5 font-medium">상단의 모바일 점검 UX 필터링 조작을 변경하거나 다른 탭을 선택해 주십시오.</p>
                        </div>
                      )}
                    </>
                  )}
                </div>

                  {/* 재해현황 (DISASTER) 탭일 때는 감점 수치 입력 패널 부가 노출 */}
                  {selectedTab === 'DISASTER' && (
                    <div className="space-y-4 pt-6 border-t border-slate-200 mt-6 bg-white">
                      <h4 className="text-xs font-black uppercase text-slate-400 font-bold block mb-2">휴업재해 및 사외 대형 사고 직접 감정 점수 직접 기입 (음수 및 양수 입력 가능)</h4>
                      
                      {!useDisasterDeduction ? (
                        <div className="p-8 bg-slate-50 border border-slate-200 rounded-2xl text-center space-y-2 mt-4 shadow-3xs">
                          <p className="text-sm font-black text-rose-950 flex items-center justify-center gap-1.5">
                            <span>🏥</span>
                            재해현황 감점 적용 제외 설정됨
                          </p>
                          <p className="text-[11px] text-slate-500 leading-relaxed max-w-lg mx-auto font-medium">
                            본 분기의 체크리스트 양식 설정 규약에 따라 <strong>재해현황 감점 제도</strong>가 안전 표준 점검에서 배제되도록 설정되어 비활성화 상태입니다. 감점 점수가 최종 산출 결과 총액에 가합되지 않습니다.
                          </p>
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                          <div className="p-4 bg-rose-50/35 rounded-xl border border-rose-100 shadow-3xs font-medium text-rose-950">
                            <label className="font-black text-rose-950 mb-2 block flex items-center justify-between font-bold">
                              <span>🚑 휴업재해 4일 이상 감점</span>
                            </label>
                            <input
                              id="input-deduct-4days"
                              type="number"
                              value={deduction.days4PaidLeaveCount}
                              disabled={currentUser?.role === 'site'}
                              onChange={(e) => {
                                const val = parseInt(e.target.value);
                                setDeduction(prev => ({ ...prev, days4PaidLeaveCount: isNaN(val) ? 0 : val }));
                              }}
                              className="w-full py-2 px-3 border border-slate-200 focus:border-rose-500 focus:ring-2 focus:ring-rose-100 rounded-lg bg-white font-bold text-rose-950 focus:outline-none transition-all cursor-pointer disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                              placeholder="점수 직접 입력 (예: 5 또는 -5)"
                            />
                            <div className="mt-1.5 text-[11px] font-black text-rose-600">
                              실제 감점 반영: -{toDeductionAmount(deduction.days4PaidLeaveCount)}점
                            </div>
                          </div>

                          <div className="p-4 bg-rose-50/35 rounded-xl border border-rose-100 shadow-3xs font-medium text-rose-950">
                            <label className="font-black text-rose-950 mb-2 block flex items-center justify-between font-bold">
                              <span>🏥 휴업재해 30일 이상 감점</span>
                            </label>
                            <input
                              id="input-deduct-30days"
                              type="number"
                              value={deduction.days30PaidLeaveCount}
                              disabled={currentUser?.role === 'site'}
                              onChange={(e) => {
                                const val = parseInt(e.target.value);
                                setDeduction(prev => ({ ...prev, days30PaidLeaveCount: isNaN(val) ? 0 : val }));
                              }}
                              className="w-full py-2 px-3 border border-slate-200 focus:border-rose-500 focus:ring-2 focus:ring-rose-100 rounded-lg bg-white font-bold text-rose-950 focus:outline-none transition-all cursor-pointer disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                              placeholder="점수 직접 입력 (예: 10 또는 -10)"
                            />
                            <div className="mt-1.5 text-[11px] font-black text-rose-600">
                              실제 감점 반영: -{toDeductionAmount(deduction.days30PaidLeaveCount)}점
                            </div>
                          </div>

                          <div className="p-4 bg-rose-50/35 rounded-xl border border-rose-100 shadow-3xs font-medium text-rose-950">
                            <label className="font-black text-rose-950 mb-2 block flex items-center justify-between font-bold">
                              <span>🚨 중대재해 발생 직접 감점</span>
                            </label>
                            <input
                              id="input-deduct-major"
                              type="number"
                              value={deduction.majorAccidentDeductionScore !== undefined ? deduction.majorAccidentDeductionScore : (deduction.majorAccidentExist ? 30 : 0)}
                              disabled={currentUser?.role === 'site'}
                              onChange={(e) => {
                                const val = parseInt(e.target.value);
                                const scoreVal = isNaN(val) ? 0 : val;
                                setDeduction(prev => ({ 
                                  ...prev, 
                                  majorAccidentDeductionScore: scoreVal,
                                  majorAccidentExist: scoreVal !== 0
                                }));
                              }}
                              className="w-full py-2 px-3 border border-slate-200 focus:border-rose-500 focus:ring-2 focus:ring-rose-100 rounded-lg bg-white font-bold text-rose-950 focus:outline-none transition-all cursor-pointer disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                              placeholder="점수 직접 입력 (예: 30 또는 -30)"
                            />
                            <div className="mt-1.5 text-[11px] font-black text-rose-600">
                              실제 감점 반영: -{toDeductionAmount(deduction.majorAccidentDeductionScore !== undefined ? deduction.majorAccidentDeductionScore : (deduction.majorAccidentExist ? 30 : 0))}점
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* 안전보건직책자평가 (OFFICER) 탭일 때는 가점 수치 입력 패널 부가 노출 */}
                  {selectedTab === 'OFFICER' && (
                    <div className="space-y-4 pt-6 border-t border-slate-200 mt-6 bg-white">
                      <div className="flex items-center gap-2">
                        <span className="py-0.5 px-1.5 bg-indigo-50 border border-indigo-200 text-indigo-700 text-[10px] font-bold rounded">가산 한도 +15점</span>
                        <h4 className="text-xs font-black uppercase text-slate-700 font-bold">안전보건직책자 자격 가점 부여</h4>
                      </div>
                      
                      {!useOfficerBonus ? (
                        <div className="p-8 bg-slate-50 border border-slate-200 rounded-2xl text-center space-y-2 mt-4 shadow-3xs">
                          <p className="text-sm font-black text-indigo-950 flex items-center justify-center gap-1.5">
                            <span>🎖️</span>
                            안전보건직책자 가점 적용 제외 설정됨
                          </p>
                          <p className="text-[11px] text-slate-500 leading-relaxed max-w-lg mx-auto font-medium">
                            본 분기의 체크리스트 양식 설정 규약에 따라 <strong>안전보건직책자 가점 부여 제도</strong>가 안전 표준 점검에서 배제되도록 설정되어 비활성화 상태입니다. 가율 점수가 최종 산출 결과 총액에 가합되지 않습니다.
                          </p>
                        </div>
                      ) : (
                        <div className="overflow-x-auto rounded-xl border border-slate-200">
                          <table className="w-full text-left text-xs border-collapse">
                            <thead>
                              <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold">
                                <th className="p-3 font-bold">직책자 가점 부여</th>
                                <th className="p-3 w-40 text-center font-bold">가점</th>
                                <th className="p-3 font-bold">자격증명</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-150 text-slate-800">
                              <tr>
                                <td className="p-3 font-semibold bg-slate-50/50 font-sans">안전보건총괄책임자</td>
                                <td className="p-3 text-center bg-indigo-50/10">
                                  <input
                                    id="input-bonus-general"
                                    type="number"
                                    value={officerBonus.generalManagerBonus}
                                    disabled={currentUser?.role === 'site'}
                                    onChange={(e) => {
                                      const val = parseInt(e.target.value);
                                      setOfficerBonus(prev => ({ ...prev, generalManagerBonus: isNaN(val) ? 0 : val }));
                                    }}
                                    className="mx-auto w-28 py-1 px-2 border border-slate-200 rounded-lg bg-white focus:outline-none focus:border-indigo-500 font-bold text-center text-xs disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                                    placeholder="가점 (예: 5)"
                                  />
                                </td>
                                <td className="p-3">
                                  <input
                                    id="input-cert-general"
                                    type="text"
                                    placeholder="가점 대상 자격증 직접 입력 (선택)"
                                    value={officerBonus.generalManagerCert}
                                    disabled={currentUser?.role === 'site'}
                                    onChange={(e) => setOfficerBonus(prev => ({ ...prev, generalManagerCert: e.target.value }))}
                                    className="w-full py-1.5 px-3 border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-500 bg-slate-50 focus:bg-white font-medium disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                                  />
                                </td>
                              </tr>
                              <tr>
                                <td className="p-3 font-semibold bg-slate-50/50 font-sans">안전보건관리담당자</td>
                                <td className="p-3 text-center bg-indigo-50/10">
                                  <input
                                    id="input-bonus-safety"
                                    type="number"
                                    value={officerBonus.safetyManagerBonus}
                                    disabled={currentUser?.role === 'site'}
                                    onChange={(e) => {
                                      const val = parseInt(e.target.value);
                                      setOfficerBonus(prev => ({ ...prev, safetyManagerBonus: isNaN(val) ? 0 : val }));
                                    }}
                                    className="mx-auto w-28 py-1 px-2 border border-slate-200 rounded-lg bg-white focus:outline-none focus:border-indigo-500 font-bold text-center text-xs disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                                    placeholder="가점 (예: 5)"
                                  />
                                </td>
                                <td className="p-3">
                                  <input
                                    id="input-cert-safety"
                                    type="text"
                                    placeholder="가점 대상 자격증 직접 입력 (선택)"
                                    value={officerBonus.safetyManagerCert}
                                    disabled={currentUser?.role === 'site'}
                                    onChange={(e) => setOfficerBonus(prev => ({ ...prev, safetyManagerCert: e.target.value }))}
                                    className="w-full py-1.5 px-3 border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-500 bg-slate-50 focus:bg-white font-medium disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                                  />
                                </td>
                              </tr>
                              <tr>
                                <td className="p-3 font-semibold bg-slate-50/50 font-sans">안전보건관리감독자</td>
                                <td className="p-3 text-center bg-indigo-50/10">
                                  <input
                                    id="input-bonus-supervisor"
                                    type="number"
                                    value={officerBonus.supervisorBonus}
                                    onChange={(e) => {
                                      const val = parseInt(e.target.value);
                                      setOfficerBonus(prev => ({ ...prev, supervisorBonus: isNaN(val) ? 0 : val }));
                                    }}
                                    className="mx-auto w-28 py-1 px-2 border border-slate-200 rounded-lg bg-white focus:outline-none focus:border-indigo-500 font-bold text-center text-xs"
                                    placeholder="가점 (예: 5)"
                                  />
                                </td>
                                <td className="p-3">
                                  <input
                                    id="input-cert-supervisor"
                                    type="text"
                                    placeholder="가점 대상 자격증 직접 입력 (선택)"
                                    value={officerBonus.supervisorCert}
                                    onChange={(e) => setOfficerBonus(prev => ({ ...prev, supervisorCert: e.target.value }))}
                                    className="w-full py-1.5 px-3 border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-500 bg-slate-50 focus:bg-white font-medium"
                                  />
                                </td>
                              </tr>
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}

                  {tabItems.length === 0 && selectedTab !== 'DISASTER' && (
                    <div className="text-center py-12 text-slate-400 text-xs">
                      선택한 대분류에 소속된 표준 점검 문항이 존재하지 않습니다.
                    </div>
                  )}

                  {tabItems.length === 0 && selectedTab === 'DISASTER' && (
                    <div className="text-center py-6 text-slate-400 text-xs">
                      기본 배점 문항은 없사오나, 위의 휴업재해 및 사외대형재해 감점 설정을 진행해 주십시오.
                    </div>
                  )}
                </>

            </div>
          </div>

          {/* 3. 종합 의견 및 사진 첨부 디렉토리 */}
          <div className="bg-white p-6 rounded-2xl border border-slate-100 shadow-sm space-y-4">
            <h3 className="text-sm font-bold text-slate-800 border-l-4 border-indigo-600 pl-2">3. 종합의견 {photos.length > 0 ? `(${photos.length}장)` : ''}</h3>
            
            <div className="text-xs space-y-3.5">
              <div>
                <label className="text-slate-600 font-bold mb-1.5 block">공장총괄 종합 안전평가 소견보고서 요약</label>
                <textarea
                  id="textarea-general-report"
                  rows={4}
                  placeholder="사업장 전반의 우수한 보완 상태 및 보조 개선 사안을 요약적으로 기입하십시오."
                  value={generalRequirement}
                  onChange={(e) => setGeneralRequirement(e.target.value)}
                  className="w-full p-3 border border-slate-200 rounded-xl bg-slate-50 focus:bg-white focus:outline-none focus:border-indigo-600 transition-all font-medium leading-relaxed"
                />
              </div>


            </div>
          </div>

          {/* 4. 모바일/PC 대응 디지털 전자 서명 (6종 결재 라인) */}
          <div className="bg-white p-6 rounded-2xl border border-slate-100 shadow-sm space-y-4">
            <h3 className="text-sm font-bold text-slate-800 border-l-4 border-indigo-600 pl-2">
              4. 모바일/PC 대응 디지털 전자 서명 (6종 결재 라인)
            </h3>
            
            <p className="text-[11px] text-slate-500 leading-relaxed bg-indigo-50/50 p-3 rounded-xl border border-indigo-100/50">
              안전점검의 실효성을 담보하기 위해 각 결재권자의 실서명을 정밀하게 등록합니다. 
              PC에서는 마우스를, 태블릿이나 스마트폰 기기에서는 터치펜 혹은 손가락으로 가볍게 그려주세요.
              서명 완료 후 꼭 <strong className="text-indigo-700">"서명 저장"</strong> 버튼을 눌러 승인 상태를 등록해주십시오. (미서명 시에도 저장은 완료될 수 있습니다.)
            </p>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <SignaturePad
                title="① 점검자(부) 서명"
                signerType="inspectorSecondary"
                signerName={inspectorSecondary || signatures.inspectorSecondary?.signerName || ''}
                value={signatures.inspectorSecondary?.signatureImage || signatures.inspectorSecondary?.signatureDataUrl}
                signedAt={signatures.inspectorSecondary?.signedAt}
                onSave={(name, img, time) => handleSaveSignature('inspectorSecondary', name, img, time)}
                onClear={() => handleClearSignature('inspectorSecondary')}
                readOnly={currentUser?.role === 'site'}
              />
              <SignaturePad
                title="② 점검자(정) 서명"
                signerType="inspectorPrimary"
                signerName={inspectorPrimary || signatures.inspectorPrimary?.signerName || ''}
                value={signatures.inspectorPrimary?.signatureImage || signatures.inspectorPrimary?.signatureDataUrl}
                signedAt={signatures.inspectorPrimary?.signedAt}
                onSave={(name, img, time) => handleSaveSignature('inspectorPrimary', name, img, time)}
                onClear={() => handleClearSignature('inspectorPrimary')}
                readOnly={currentUser?.role === 'site'}
              />
              <SignaturePad
                title="③ 안전보건팀장 서명"
                signerType="inspectorTeamLeader"
                signerName={inspectorTeamLeader || signatures.inspectorTeamLeader?.signerName || ''}
                value={signatures.inspectorTeamLeader?.signatureImage || signatures.inspectorTeamLeader?.signatureDataUrl}
                signedAt={signatures.inspectorTeamLeader?.signedAt}
                onSave={(name, img, time) => handleSaveSignature('inspectorTeamLeader', name, img, time)}
                onClear={() => handleClearSignature('inspectorTeamLeader')}
                readOnly={currentUser?.role === 'site'}
              />
              <SignaturePad
                title="④ 관리감독자 서명"
                signerType="auditedSupervisor"
                signerName={auditedSupervisor || signatures.auditedSupervisor?.signerName || ''}
                value={signatures.auditedSupervisor?.signatureImage || signatures.auditedSupervisor?.signatureDataUrl}
                signedAt={signatures.auditedSupervisor?.signedAt}
                onSave={(name, img, time) => handleSaveSignature('auditedSupervisor', name, img, time)}
                onClear={() => handleClearSignature('auditedSupervisor')}
                readOnly={currentUser?.role === 'site'}
              />
              <SignaturePad
                title="⑤ 안전보건관리담당자 서명"
                signerType="auditedSafetyOfficer"
                signerName={auditedSafetyOfficer || signatures.auditedSafetyOfficer?.signerName || ''}
                value={signatures.auditedSafetyOfficer?.signatureImage || signatures.auditedSafetyOfficer?.signatureDataUrl}
                signedAt={signatures.auditedSafetyOfficer?.signedAt}
                onSave={(name, img, time) => handleSaveSignature('auditedSafetyOfficer', name, img, time)}
                onClear={() => handleClearSignature('auditedSafetyOfficer')}
                readOnly={currentUser?.role === 'site'}
              />
              <SignaturePad
                title="⑥ 안전보건총괄책임자 서명"
                signerType="auditedGeneralManager"
                signerName={auditedGeneralManager || signatures.auditedGeneralManager?.signerName || ''}
                value={signatures.auditedGeneralManager?.signatureImage || signatures.auditedGeneralManager?.signatureDataUrl}
                signedAt={signatures.auditedGeneralManager?.signedAt}
                onSave={(name, img, time) => handleSaveSignature('auditedGeneralManager', name, img, time)}
                onClear={() => handleClearSignature('auditedGeneralManager')}
                readOnly={currentUser?.role === 'site'}
              />
            </div>
          </div>

        </div>

        {/* 오른쪽 스코어 보드 및 조작 바디 (4레벨) */}
        <div className="lg:col-span-4 space-y-6">
          <div className="bg-slate-900 text-slate-300 p-6 rounded-3xl space-y-5 sticky top-6 border border-slate-800 shadow-xl">
            <div>
              <span className="text-[10px] text-indigo-400 uppercase tracking-widest font-extrabold font-mono">Live Score Engine</span>
              <h3 className="text-lg font-black text-white tracking-tight mt-1">실시간 합산 평가지표</h3>
              <p className="text-[10.5px] text-slate-400 mt-1">필수 문항의 선정 상태 및 감점이 연동 적용된 현재 시점의 등급입니다.</p>
            </div>

            {/* 현재 등급 표시 */}
            <div className={`p-4 rounded-2xl border text-center transition-all ${scoresSummary.displayBgColor} ${scoresSummary.displayBorderColor} ${scoresSummary.displayTextColor}`}>
              <span className="text-xs uppercase tracking-wider block font-bold text-slate-400">현재 등급</span>
              <strong className="text-3xl font-black block mt-1.5">{scoresSummary.displayGrade}</strong>
              <span className="text-[11px] block mt-1">
                {scoresSummary.scoreState === '산출 전' ? (
                  <span className="text-amber-500 font-bold animate-pulse">모든 문항 입력 완료 시 점수가 자동 산출됩니다.</span>
                ) : (
                  <>최종 산출점수: <strong className="font-mono">{scoresSummary.finalScore}점</strong> / {scoresSummary.maxPossibleScore}점</>
                )}
              </span>
            </div>

            {/* 세부 상태 정보 (평가 상태, 점수 상태, 저장 상태 분리 표기 - 요구사항 9) */}
            <div className="bg-slate-800/40 border border-slate-800 p-3.5 rounded-2xl space-y-2 text-xs text-slate-400">
              <div className="flex justify-between items-center">
                <span>평가 상태:</span>
                <span className={`font-bold ${
                  scoresSummary.evaluationState === '입력 완료' ? 'text-emerald-400' :
                  scoresSummary.evaluationState === '작성 중' ? 'text-amber-400' : 'text-slate-500'
                }`}>{scoresSummary.evaluationState}</span>
              </div>
              <div className="flex justify-between items-center">
                <span>점수 상태:</span>
                <span className={`font-bold ${scoresSummary.scoreState === '산출 완료' ? 'text-emerald-400' : 'text-slate-500'}`}>
                  {scoresSummary.scoreState}
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span>저장 상태:</span>
                <span className={`font-bold ${
                  saveState === '최종저장 완료' ? 'text-emerald-400' :
                  saveState === '임시저장 완료' ? 'text-indigo-400 font-extrabold' : 'text-amber-500 font-semibold animate-pulse'
                }`}>{saveState}</span>
              </div>
            </div>

            {/* 세부 통계 바 */}
            <div className="space-y-3.5 text-xs border-t border-b border-slate-800 py-4">
              <div className="flex justify-between items-center">
                <span className="text-slate-400">총 진행 문항수:</span>
                <span className="font-mono font-bold text-white">{scoresSummary.completedCount} / {scoresSummary.totalCount} 개</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-slate-400">미입력 잔여문항수:</span>
                <span className={`font-mono font-bold ${scoresSummary.unenteredCount > 0 ? 'text-amber-500 font-extrabold animate-pulse' : 'text-emerald-500'}`}>
                  {scoresSummary.unenteredCount} 개 항목
                </span>
              </div>
              <div className="flex justify-between items-center text-rose-400 pt-1">
                <span>휴업 및 중대재해 감점:</span>
                <span className="font-mono font-bold">
                  {scoresSummary.deductionScore > 0 ? `-${scoresSummary.deductionScore}점` : '0점'}
                </span>
              </div>
            </div>

            {/* 기본정보 에러 가이드 */}
            {scoresSummary.unenteredCount > 0 && (
              <div className="bg-amber-500/10 p-3.5 rounded-xl border border-amber-500/20 text-xs text-amber-300/90 leading-normal flex gap-2">
                <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0" />
                <span>체크리스트에 아직 빈 문항이 잔재합니다. 최종 점검 완료 저장을 위해서는 빈 문항 지표 선택이 권장됩니다. <strong className="font-bold underline">({scoresSummary.unenteredCount}개 남음)</strong></span>
              </div>
            )}

            {/* 제출 버튼 트랙 */}
            <div className="space-y-2.5">
              {currentUser?.role === 'site' ? (
                <>
                  <button
                    id="btn-back-to-list-readonly"
                    type="button"
                    onClick={handleBack}
                    className="w-full py-3 px-4 bg-slate-700 hover:bg-slate-600 font-bold text-white rounded-2xl text-xs transition-all flex items-center justify-center gap-2 shadow-md cursor-pointer"
                  >
                    목록으로 돌아가기 (조회 종료)
                  </button>
                  <p className="text-[10.5px] text-slate-400 text-center leading-relaxed font-semibold">
                    🔒 본 계정은 <strong className="text-indigo-400 font-extrabold">사업장 전용(Read-Only)</strong> 조회 권한으로 로그인되어 있습니다. 점검표 내용의 입력, 편집, 서명 등록 및 저장이 차단됩니다.
                  </p>
                </>
              ) : loadedRecordRef.current && !isFormUnlocked && isInspectionLocked(loadedRecordRef.current) ? (
                <>
                  <button
                    id="btn-open-post-edit"
                    type="button"
                    onClick={() => setIsPostEditOpen(true)}
                    className="w-full py-3 px-4 bg-indigo-600 hover:bg-indigo-700 font-bold text-white rounded-2xl text-xs transition-all flex items-center justify-center gap-2 shadow-md cursor-pointer"
                  >
                    <Lock className="w-4.5 h-4.5" />
                    사후보완 작업 열기 (사업장, 사진, 오탈자, 개정)
                  </button>
                  <button
                    id="btn-unlock-for-edit"
                    type="button"
                    onClick={() => {
                      if (confirm("점검 완료 잠금을 해제하고 전체 수정 모드로 전환하시겠습니까?\n\n- 대상 사업장 변경, 점검일자, 모든 평가문항, 사진, 감점내역을 자유롭게 수정한 뒤 다시 완료 저장할 수 있습니다.")) {
                        if (loadedRecordRef.current) {
                          loadedRecordRef.current = {
                            ...loadedRecordRef.current,
                            isLocked: false,
                            status: '작성중'
                          };
                        }
                        setIsFormUnlocked(true);
                        setStatus('작성중');
                        setIsDirty(true);
                        setSaveState('잠금 해제됨 (수정 가능)');
                        showToast('점검 완료 잠금이 해제되었습니다. 전체 점검표 수정이 가능합니다.', 'info');
                      }
                    }}
                    className="w-full py-2.5 px-4 bg-amber-600 hover:bg-amber-700 font-bold text-white rounded-2xl text-xs transition-all flex items-center justify-center gap-2 shadow-sm cursor-pointer"
                  >
                    <Unlock className="w-4 h-4" />
                    점검표 잠금 해제 (전체 수정 모드로 전환)
                  </button>
                  <p className="text-[10.5px] text-amber-400 text-center leading-relaxed font-semibold">
                    🔒 최종완료된 점검기록입니다. 사후보완 대화상자를 열거나 잠금 해제하여 전체 점검표를 수정하십시오.
                  </p>
                </>
              ) : (
                <>
                  <button
                    id="btn-save-and-stay"
                    type="button"
                    onClick={handleSaveStay}
                    className="w-full py-3 px-4 bg-indigo-600 hover:bg-indigo-700 font-bold text-white rounded-2xl text-xs transition-all flex items-center justify-center gap-2 shadow-md cursor-pointer"
                  >
                    <Save className="w-4.5 h-4.5" />
                    현재 저장 (화면 유지)
                  </button>
                  <button
                    id="btn-save-as-draft"
                    type="button"
                    onClick={handleSaveAndGoList}
                    className="w-full py-2.5 px-4 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-2xl text-xs font-semibold transition-all flex items-center justify-center gap-2 border border-slate-700 cursor-pointer"
                  >
                    <FileCheck className="w-4.5 h-4.5" />
                    임시 저장 후 목록 이동
                  </button>
                  {editRecordId && (
                    <button
                      id="btn-apply-latest-questions"
                      type="button"
                      onClick={handleApplyLatestQuestions}
                      className="w-full py-2.5 px-4 bg-amber-500/10 hover:bg-amber-500/20 text-amber-400 hover:text-amber-300 border border-amber-500/20 rounded-2xl text-xs font-bold transition-all flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <RefreshCw className="w-4 h-4 text-amber-500" />
                      최신 문항관리 동기화
                    </button>
                  )}
                  <button
                    id="btn-save-as-completed"
                    type="button"
                    onClick={() => handleSubmit('완료', false)}
                    className="w-full py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl text-xs font-bold transition-all flex items-center justify-center gap-2 shadow-sm cursor-pointer"
                  >
                    <FileCheck className="w-4.5 h-4.5" />
                    점검 최종완료 및 제출
                  </button>
                  <p className="text-[10.5px] text-slate-400 text-center leading-relaxed font-semibold">
                    🔔 <strong className="text-indigo-400 font-extrabold">[현재 저장 (화면 유지)]</strong> 버튼을 클릭하여 작업 중인 내용을 수시로 백업해 주십시오. (현 화면 상에서 즉시 임시 저장됩니다)
                  </p>
                </>
              )}
            </div>
          </div>
        </div>

      </div>

      {/* 완료기록 사후보완 전용 모달 */}
      {isPostEditOpen && loadedRecordRef.current && (
        <PostCompletionEditModal
          isOpen={isPostEditOpen}
          onClose={() => setIsPostEditOpen(false)}
          record={loadedRecordRef.current}
          currentUser={{
            uid: currentUser?.id || 'user',
            name: currentUser?.name || '안전관리자',
            role: currentUser?.role
          }}
          onRecordUpdated={updated => {
            loadedRecordRef.current = updated;
            if (updated.workplaceId) setSelectedWpId(updated.workplaceId);
            if (updated.date) setDate(updated.date);
            if (updated.quarter) setQuarter(updated.quarter);
            if (updated.inspectorPrimary) setInspectorPrimary(updated.inspectorPrimary);
            if (updated.generalRequirement) setGeneralRequirement(updated.generalRequirement);
            if (Array.isArray(updated.items)) setItems(updated.items);
            if (onSave) onSave(updated, 'final-submit');
            setIsPostEditOpen(false);
          }}
          onOpenFullEditor={recordToEdit => {
            loadedRecordRef.current = {
              ...recordToEdit,
              isLocked: false,
              status: '작성중'
            };
            if (recordToEdit.workplaceId) setSelectedWpId(recordToEdit.workplaceId);
            if (recordToEdit.date) setDate(recordToEdit.date);
            if (recordToEdit.quarter) setQuarter(recordToEdit.quarter);
            if (recordToEdit.inspectorPrimary) setInspectorPrimary(recordToEdit.inspectorPrimary);
            if (recordToEdit.generalRequirement) setGeneralRequirement(recordToEdit.generalRequirement);
            if (Array.isArray(recordToEdit.items)) setItems(recordToEdit.items);
            setIsDirty(true);
            setSaveState('잠금 해제됨 (수정 가능)');
            setIsPostEditOpen(false);
            showToast('점검 완료 잠금이 해제되었습니다. 전체 점검표 수정이 가능합니다.', 'info');
          }}
        />
      )}

    </div>
  );
}
