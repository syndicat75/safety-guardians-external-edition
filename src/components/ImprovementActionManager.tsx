/**
 * @file ImprovementActionManager.tsx
 * @description 현장 점검에서 발견된 미흡사항(개선필요사항)에 대해 담당자 지정, 조치내용 및 사진 입력, 최종 검토 및 승인/반려에 이르는 전체 개선조치 라이프사이클을 추적 및 모니터링하는 핵심 컴포넌트입니다.
 */

import { authorizedFetch } from '../utils/authorizedFetch';
import { getCompanyName } from '../config/companyBranding';
import { isPdfFile, readPdfDataUrl, EVIDENCE_ACCEPT, isPdfAttachment } from '../utils/evidenceAttachments';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'motion/react';
import { 
  Wrench, 
  Search, 
  Filter, 
  Calendar, 
  User, 
  Users, 
  Clock, 
  CheckCircle2, 
  AlertTriangle, 
  ArrowUpDown, 
  ChevronRight, 
  FileText, 
  X, 
  Image as ImageIcon, 
  Upload, 
  Check, 
  AlertCircle,
  FileSpreadsheet,
  Printer,
  RotateCcw,
  Trash2,
  RefreshCw
} from 'lucide-react';
import { db, auth, loadUserAccountById, syncUserProfile, runWithTimeout } from '../utils/firebase';
import { doc, setDoc, writeBatch, collection, getDocs, getDocFromServer } from 'firebase/firestore';
import { ImprovementAction, ImprovementStatus, CurrentUser } from '../types';
import { getCachedInspectionSchedules, getLocalInspectionSchedulesOnly } from '../services/inspectionRepository';
import { trackCacheHit } from '../utils/firestoreUsageTracker';
import { 
  hasActionRequiredText, 
  shouldShowImprovementRequest,
  isClearlyEmptyImprovementAction,
  isValidImprovementAction,
  deduplicateImprovementActions,
  getImprovementFindingText,
  resolveActionWorkplaceName,
  getCanonicalWorkplaceId,
  getValidImprovementActions,
  isActionCompleted,
  isActionOverdue,
  formatActionStatusWithOverdue,
  getLocalTodayYMD
} from '../utils/correctiveActionUtils';
import { 
  getSavedActions, 
  saveActionToRemote,
  saveImprovementWorkflowToServer,
  fetchImprovementWorkflowOriginal,
  describeImprovementWorkflowError, 
  deleteActionFromRemote, 
  syncActionsFromRemote,
  normalizeActionStatus,
  restoreActionFromRemote,
  saveActions,
  resolveImprovementActionScope,
  getLastActionsSyncError,
  getLegacyImprovementActionsForRecovery,
  recoverLegacyImprovementActionsToCloud,
  backfillMissingImprovementActionsFromInspections
} from '../utils/improvementSync';
import { diagnoseQ3ImprovementActionsReadOnly, Q3DiagnosticSummary } from '../utils/q3ActionDiagnostics';
import { logFunctionCall, logEvent } from '../utils/logger';
import { WORKPLACES } from '../data/workplaces';
import { APP_CONFIG } from '../config';
import { getImprovementCompletionPhotos, normalizeImprovementPhotosBeforeSave, hasUsablePhotoSource } from '../utils/photoUtils';
import VoiceInputButton from './VoiceInputButton';
import PhotoImage from './PhotoImage';

/**
 * 다양한 명칭으로 저장되었던 완료사진 필드들을 completionPhotos로 단일 정규화하여 중복없이 조회합니다.
 * 
 * @param {any} action - 개선조치 데이터 객체
 * @returns {any[]} 정규화 및 중복 제거된 조치 완료 사진 객체 리스트
 */
function getCompletionPhotos(action: any): any[] {
  if (!action) return [];
  return getImprovementCompletionPhotos(action);
}

/**
 * URL 등 문자열 형태의 사진 주소에서 Google Drive 파일 ID를 안전하게 파싱해 냅니다.
 * 
 * @param {string} src - 추출 대상 소스 문자열
 * @returns {string} 찾아낸 파일 ID (없을 시 빈 문자열)
 */
function extractDriveFileIdFromPhotoUrl(src: string): string {
  if (!src) return '';
  const match = src.match(/[?&]fileId=([^&]+)/);
  return match ? decodeURIComponent(match[1]) : '';
}

/**
 * 사진 고유 식별키를 생성합니다. (해시, 구글드라이브ID, URL 등 기반)
 * 
 * @param {any} photo - 사진 객체 또는 문자열
 * @returns {string} 사진을 유일하게 식별할 수 있는 키
 */
function getActionPhotoKey(photo: any): string {
  if (!photo) return '';

  if (typeof photo === 'string') {
    const driveFileId = extractDriveFileIdFromPhotoUrl(photo);
    if (driveFileId) return `drive_${driveFileId}`;
    return `src_${photo}`;
  }

  if (photo.imageHash) return `hash_${photo.imageHash}`;
  if (photo.driveFileId) return `drive_${photo.driveFileId}`;
  if (photo.photoId) return `id_${photo.photoId}`;
  if (photo.webViewLink) return `url_${photo.webViewLink}`;

  const src = photo.src || photo.remoteUrl || photo.webUrl || '';
  if (src) {
    const driveFileId = extractDriveFileIdFromPhotoUrl(src);
    if (driveFileId) return `drive_${driveFileId}`;
    return `src_${src}`;
  }

  return '';
}

/**
 * 완료사진 목록에서 중복된 사진 데이터를 필터링하여 제거합니다.
 * 
 * @param {any[]} photos - 중복 제거할 사진 데이터 리스트
 * @returns {any[]} 중복이 배제된 고유 사진 데이터 리스트
 */
function dedupeActionPhotos(photos: any[]): any[] {
  const seen = new Set<string>();
  const result: any[] = [];

  for (const photo of photos || []) {
    const key = getActionPhotoKey(photo);
    if (!key) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(photo);
  }

  return result;
}

/**
 * 개선조치 저장 직전에 legacy 사진 필드를 정리하는 헬퍼 함수입니다.
 * 
 * @param {any} action - 정리 대상 개선조치 데이터 객체
 * @returns {any} completionPhotos가 소스오브트루스인 정규화된 개선조치 데이터 객체
 */
function normalizeImprovementActionPhotosBeforeSave(action: any): any {
  return normalizeImprovementPhotosBeforeSave(action);
}

/**
 * 사진 객체에서 뷰 화면에 렌더링하기에 적합한 이미지 소스 URL을 추출합니다.
 * 구글 드라이브 파일의 경우 자체 프록시 API 주소를 빌드합니다.
 * 
 * @param {any} photo - 사진 객체 또는 문자열 URL
 * @returns {string} <img> 태그의 src 속성에 들어갈 이미지 경로
 */
function getPhotoDisplaySrc(photo: any): string {
  if (!photo) return '';
  if (typeof photo === 'string') return photo;
  if (photo.proxyUrl) return photo.proxyUrl;
  if (photo.provider === 'google_drive' && photo.driveFileId) {
    return `/api/google-drive/photo?fileId=${encodeURIComponent(photo.driveFileId)}`;
  }
  return photo.remoteUrl || photo.webUrl || photo.webViewLink || photo.dataUrl || photo.imageData || photo.src || '';
}

/**
 * 파일 데이터를 기반으로 브라우저 내장 SubtleCrypto를 이용해 고유 SHA-256 해시를 생성합니다.
 * 
 * @param {Blob} blob - 해시 대상 이미지 블롭 데이터
 * @returns {Promise<string>} 64글자 SHA-256 16진수 문자열 해시값
 */
async function generateImageHash(blob: Blob): Promise<string> {
  const arrayBuffer = await blob.arrayBuffer();
  const hashBuffer = await crypto.subtle.digest('SHA-256', arrayBuffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
  return hashHex;
}

/**
 * 첨부 이미지를 클라이언트 브라우저 캔버스를 통해 WebP 또는 JPEG 형식으로 리사이즈 압축합니다.
 * 
 * @param {File} file - 원본 업로드 파일
 * @param {number} [maxWidth=1200] - 최대 가로폭 규격
 * @param {number} [maxHeight=1200] - 최대 세로폭 규격
 * @param {number} [quality=0.8] - 이미지 압축 퀄리티 품질 설정
 * @returns {Promise<Blob>} 압축 완료된 WebP 또는 JPEG 이미지 블롭
 */
async function compressImage(file: File, maxWidth = 1200, maxHeight = 1200, quality = 0.8): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let width = img.width;
        let height = img.height;

        if (width > height) {
          if (width > maxWidth) {
            height = Math.round((height * maxWidth) / width);
            width = maxWidth;
          }
        } else {
          if (height > maxHeight) {
            width = Math.round((width * maxHeight) / height);
            height = maxHeight;
          }
        }

        canvas.width = width;
        canvas.height = height;

        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas context 2D is unavailable.'));
          return;
        }

        ctx.drawImage(img, 0, 0, width, height);

        canvas.toBlob(
          (blob) => {
            if (blob) resolve(blob);
            else reject(new Error('Failed to compress image on Canvas.'));
          },
          'image/webp',
          quality
        );
      };
      img.onerror = () => reject(new Error('Image failed to load.'));
      img.src = e.target?.result as string;
    };
    reader.onerror = () => reject(new Error('File reader failed to read.'));
    reader.readAsDataURL(file);
  });
}

interface ImprovementActionManagerProps {
  currentUser: CurrentUser | null;
  onNavigateToInspection?: (inspectionId: string) => void;
  onNavigateToReport?: () => void;
}

/**
 * 개선조치 관리 전반을 담당하는 메인 화면 컴포넌트입니다.
 * 
 * @param {ImprovementActionManagerProps} props - 컴포넌트 입력 프로퍼티
 * @returns {React.JSX.Element} 개선조치 관리 인터페이스 요소
 */
export default function ImprovementActionManager({ 
  currentUser,
  onNavigateToInspection,
  onNavigateToReport 
}: ImprovementActionManagerProps): React.JSX.Element {
  logFunctionCall('ImprovementActionManager.Render', { currentUserId: currentUser?.id, role: currentUser?.role });

  // --- 어드민 및 사용자 스코프 고정 규칙 ---
  const actionScope = resolveImprovementActionScope(currentUser);
  const isAdmin =
    actionScope === 'admin_all' &&
    String(currentUser?.role || '').toLowerCase().trim() !== 'executive_viewer';
  const siteName = currentUser?.siteName;
  const legacyRecoveryCount = getLegacyImprovementActionsForRecovery().length;

  // Confirm the registered administrator and Firebase identity before changing a workflow.
  // Never grant permissions from a local session alone, or silently sign in anonymously.
  const ensureImprovementAdminWriteReady = async () => {
    if (!isAdmin) return;
    if (!currentUser?.id) throw new Error('관리자 로그인 정보를 확인해 주세요.');
    const firebaseUser = auth.currentUser;
    const reauthHint = '좌측 메뉴 하단의 클라우드 동기화(구글 재인증)를 눌러 연결된 관리자 Google 계정으로 인증해 주세요. 인증 전 작성 내용과 첨부 원본을 별도로 보관해 주세요.';
    if (!firebaseUser || firebaseUser.isAnonymous) throw new Error('Firebase 관리자 Google 인증이 필요합니다. ' + reauthHint);
    const token = await runWithTimeout(firebaseUser.getIdTokenResult(true), 10000);
    if (token.signInProvider !== 'google.com' || token.claims.email_verified !== true || !firebaseUser.email) {
      throw new Error('확인된 Google 관리자 인증이 필요합니다. ' + reauthHint);
    }
    const email = firebaseUser.email.trim().toLowerCase();
    // admin01 has a separately registered Firebase account (also used by HQ monthly checks).
    // Read its authoritative server record instead of a potentially stale PostgreSQL mirror.
    // The name "admin01" alone NEVER grants any permission.
    const isNamedAdmin01 = currentUser.id === 'admin01';
    let account: any;
    if (isNamedAdmin01) {
      const accountSnap = await runWithTimeout(getDocFromServer(doc(db, 'user_accounts', 'admin01')), 10000);
      account = accountSnap.exists() ? { ...accountSnap.data(), id: accountSnap.id } : null;
    } else {
      account = await runWithTimeout(loadUserAccountById(currentUser.id), 10000);
    }
    const role = String(account?.role || '').trim().toLowerCase();
    if (!account || account.isActive === false || (isNamedAdmin01 && account.isActive !== true)
        || !['admin', 'super_admin', '관리자'].includes(role)) {
      throw new Error(isNamedAdmin01
        ? 'admin01의 서버 사용자관리 계정이 활성 관리자 상태인지 확인해 주세요.'
        : '등록된 활성 관리자 계정의 권한을 확인할 수 없습니다.');
    }
    const linkedUid = String(account.authUid || account.linkedUid || '').trim();
    const registeredEmails = [account.googleEmail, account.authEmail]
      .map(v => String(v || '').trim().toLowerCase()).filter(Boolean);
    // Legacy admin01 records may store the registered Google address in email only.
    // Do not accept a general contact email in place of an explicitly registered Google address.
    const linkedEmails = isNamedAdmin01 && registeredEmails.length === 0
      ? [String(account.email || '').trim().toLowerCase()].filter(Boolean)
      : registeredEmails;
    if (isNamedAdmin01 && currentUser.authUid && currentUser.authUid !== firebaseUser.uid) {
      throw new Error('admin01 앱 로그인과 Google 로그인 계정이 다릅니다. ' + reauthHint);
    }
    if ((!linkedUid && !linkedEmails.length) || (linkedUid && linkedUid !== firebaseUser.uid) || (linkedEmails.length > 0 && !linkedEmails.includes(email))) {
      throw new Error('현재 Google 인증과 등록된 관리자 계정이 일치하지 않습니다. ' + reauthHint);
    }
    const assertIdentity = () => {
      if (auth.currentUser?.uid !== firebaseUser.uid || auth.currentUser?.email?.trim().toLowerCase() !== email) {
        throw new Error('인증 계정이 변경되었습니다. 서버 저장을 중단했습니다.');
      }
    };
    assertIdentity();
    const profileRef = doc(db, 'users', firebaseUser.uid);
    const profileValid = (p: any) => p?.id === currentUser.id && p?.isActive === true
      && ['admin', 'super_admin'].includes(p?.role)
      && String(p?.email || '').trim().toLowerCase() === email;
    let profile = await runWithTimeout(getDocFromServer(profileRef), 10000);
    if (!profileValid(profile.data())) {
      if (account.isActive !== true) throw new Error('관리자 계정의 활성 상태를 확인한 후 재인증해 주세요.');
      assertIdentity();
      await syncUserProfile({
        ...currentUser,
        ...(isNamedAdmin01 ? { id: 'admin01', loginId: account.loginId || 'admin01',
          authUid: firebaseUser.uid, email: firebaseUser.email, googleEmail: firebaseUser.email,
          authEmail: firebaseUser.email, authProvider: 'google', isActive: true } : {}),
        role: role === 'super_admin' ? 'super_admin' : 'admin', scope: 'all', isAdmin: true
      }, { throwOnFailure: true });
      assertIdentity();
      profile = await runWithTimeout(getDocFromServer(profileRef), 10000);
      if (!profileValid(profile.data())) throw new Error('Firebase 관리자 권한 프로필 확인에 실패했습니다. ' + reauthHint);
    }
    assertIdentity();
    if (isNamedAdmin01) console.info('[IMPROVEMENT_ADMIN01_AUTH_READY]', { role, profileVerified: true });
  };

  const describeActionWriteError = (error: any) => {
    const code = String(error?.code || '').replace(/^firestore\//, '');
    if (isAdmin && code === 'permission-denied') {
      return 'Firebase가 관리자 인증 또는 개선조치 서버 저장 권한을 거부했습니다. 좌측 메뉴 하단에서 Google 재인증 후 다시 확인해 주세요. 계속 발생하면 운영 Firestore 보안 규칙 및 관리자 연결 정보를 확인해야 합니다. (permission-denied)';
    }
    return describeImprovementWorkflowError(error);
  };

  // --- 상태값 정의 ---
  const [actions, setActions] = useState<ImprovementAction[]>([]);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [syncErrorMessage, setSyncErrorMessage] = useState<string>('');
  const [selectedAction, setSelectedAction] = useState<ImprovementAction | null>(null);
  const [diagnosticPanelOpen, setDiagnosticPanelOpen] = useState<boolean>(false);
  const [q3DiagnosticResult, setQ3DiagnosticResult] = useState<Q3DiagnosticSummary | null>(null);
  const [isRunningQ3Diagnostic, setIsRunningQ3Diagnostic] = useState<boolean>(false);
  const [q3DiagnosticError, setQ3DiagnosticError] = useState<string>('');
  
  // 원본 점검 및 계획 Map 상태 (Source of Truth 정합성 용)
  const [inspectionMap, setInspectionMap] = useState<Map<string, any>>(new Map());
  const [scheduleMap, setScheduleMap] = useState<Map<string, any>>(new Map());
  
  // 검색 및 필터링 상태
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [filterWorkplace, setFilterWorkplace] = useState<string>('');
  const [filterQuarter, setFilterQuarter] = useState<string>('');
  const [filterStatus, setFilterStatus] = useState<string>('');
  const [filterAssignee, setFilterAssignee] = useState<string>('');
  const [showOverdueOnly, setShowOverdueOnly] = useState<boolean>(false);
  const [showIncompleteOnly, setShowIncompleteOnly] = useState<boolean>(false);
  const [excludeCompleted, setExcludeCompleted] = useState<boolean>(false);
  
  // 정렬 상태
  const [sortBy, setSortBy] = useState<'dueDate' | 'overduePriority' | 'recent' | 'workplace'>('recent');

  // 삭제 및 복원 관리 상태
  const [showDeletedOnly, setShowDeletedOnly] = useState<boolean>(false);
  const [showEmptyOnly, setShowEmptyOnly] = useState<boolean>(false);
  const [selectedActionIds, setSelectedActionIds] = useState<string[]>([]);
  const [deleteModalOpen, setDeleteModalOpen] = useState<boolean>(false);
  const [deleteTarget, setDeleteTarget] = useState<ImprovementAction | 'bulk' | null>(null);
  const [deleteReasonInput, setDeleteReasonInput] = useState<string>('');
  const [deleteConfirmInput, setDeleteConfirmInput] = useState<string>('');
  const [deleteTypeOption, setDeleteTypeOption] = useState<'soft' | 'hard'>('soft');
  const [isDeleting, setIsDeleting] = useState<boolean>(false);

  // 복원 모달 상태
  const [restoreModalOpen, setRestoreModalOpen] = useState<boolean>(false);
  const [restoreTarget, setRestoreTarget] = useState<ImprovementAction | null>(null);
  const [restoreReasonInput, setRestoreReasonInput] = useState<string>('');
  const [isRestoring, setIsRestoring] = useState<boolean>(false);

  /**
   * 개선조치 삭제 이력을 Firestore 로그 컬렉션에 보존 적재합니다.
   * 
   * @param {ImprovementAction} action - 삭제 대상 개선조치 데이터
   * @param {'soft' | 'hard'} type - 삭제 유형 (소프트/하드)
   * @param {string} reason - 삭제 사유
   * @param {boolean} success - 성공 여부
   * @param {string} [errMsg] - 에러 메시지 (실패 시)
   * @returns {Promise<void>}
   */
  const writeDeletionLog = async (
    action: ImprovementAction,
    type: 'soft' | 'hard',
    reason: string,
    success: boolean,
    errMsg?: string
  ): Promise<void> => {
    logFunctionCall('ImprovementActionManager.writeDeletionLog', { actionId: action.id, type, success });
    const logId = `${action.id}_DEL_${Date.now()}`;
    const logData = {
      logId,
      correctiveActionId: action.id,
      workplaceName: resolveActionWorkplaceName(action, inspectionMap, scheduleMap),
      periodName: action.quarter || '분기 미지정',
      itemTitle: action.question || '평가 항목 내용 없음',
      deletedBy: currentUser?.id || 'admin',
      deletedAt: new Date().toISOString(),
      deleteReason: reason,
      deleteType: type,
      previousStatus: action.status || '접수',
      relatedInspectionId: action.inspectionId || '',
      relatedAnswerId: action.itemId || '',
      result: success ? 'SUCCESS' : 'FAILED',
      errorMessage: errMsg || ''
    };

    try {
      await setDoc(doc(db, 'correctiveActionDeletionLogs', logId), logData);
      logEvent('IMPROVEMENT_LOG_WRITE_SUCCESS', `Successfully saved deletion log for ${action.id}`);
    } catch (e) {
      console.error('Failed to write deletion log to Firestore:', e);
    }
  };

  /**
   * 개선조치 복원 이력을 Firestore 로그 컬렉션에 보존 적재합니다.
   * 
   * @param {ImprovementAction} action - 복원 대상 개선조치 데이터
   * @param {string} reason - 복원 사유
   * @param {boolean} success - 성공 여부
   * @param {string} [errMsg] - 에러 메시지 (실패 시)
   * @returns {Promise<void>}
   */
  const writeRestorationLog = async (
    action: ImprovementAction,
    reason: string,
    success: boolean,
    errMsg?: string
  ): Promise<void> => {
    logFunctionCall('ImprovementActionManager.writeRestorationLog', { actionId: action.id, success });
    const logId = `${action.id}_REST_${Date.now()}`;
    const logData = {
      logId,
      correctiveActionId: action.id,
      restoredBy: currentUser?.id || 'admin',
      restoredAt: new Date().toISOString(),
      restoreReason: reason,
      result: success ? 'SUCCESS' : 'FAILED',
      errorMessage: errMsg || ''
    };

    try {
      await setDoc(doc(db, 'correctiveActionDeletionLogs', logId), logData);
      logEvent('IMPROVEMENT_REST_LOG_SUCCESS', `Successfully saved restoration log for ${action.id}`);
    } catch (e) {
      console.error('Failed to write restoration log to Firestore:', e);
    }
  };

  /**
   * 빈 개선조치 후보 데이터(필수 내용 미기입)들을 일괄 소프트 삭제 처리합니다.
   * 
   * @returns {Promise<void>}
   */
  const handleBulkSoftDeleteEmpty = async (): Promise<void> => {
    logFunctionCall('ImprovementActionManager.handleBulkSoftDeleteEmpty');
    const emptyCandidates = actions.filter(a => isClearlyEmptyImprovementAction(a) && !a.isDeleted);
    if (emptyCandidates.length === 0) {
      alert("정리할 수 있는 미기입 빈 개선조치 데이터 후보가 없습니다.");
      return;
    }
    if (!confirm(`필수 정보가 전혀 입력되지 않은 빈 개선조치 레코드 ${emptyCandidates.length}건을 일괄 소프트 삭제하시겠습니까? (정상 데이터는 보존되며 최고관리자가 복구할 수 있습니다.)`)) {
      return;
    }
    setIsSyncing(true);
    try {
      let count = 0;
      for (const a of emptyCandidates) {
        const updatedAction = {
          ...a,
          isDeleted: true,
          deletedAt: new Date().toISOString(),
          status: 'deleted' as any,
          updatedAt: new Date().toISOString()
        };
        await saveActionToRemote(db, updatedAction, actionScope);
        await writeDeletionLog(a, 'soft', '어드민 일괄 데이터 정리: 필수내용 미기입 빈 레코드 정리', true);
        count++;
      }
      const refreshed = await syncActionsFromRemote(db, false, actionScope);
      setActions(refreshed);
      alert(`총 ${count}건의 빈 개선조치 데이터를 성공적으로 소프트 삭제 처리하였습니다.`);
    } catch (e) {
      console.error('Failed to bulk soft-delete empty actions:', e);
      alert('일괄 삭제 작업 도중 에러가 발생하였습니다.');
    } finally {
      setIsSyncing(false);
    }
  };

  /**
   * 체크박스로 선택한 개선조치 레코드들을 일괄 소프트 삭제 처리합니다.
   * 
   * @returns {Promise<void>}
   */
  const handleBulkSoftDeleteSelected = async (): Promise<void> => {
    logFunctionCall('ImprovementActionManager.handleBulkSoftDeleteSelected');
    if (selectedActionIds.length === 0) {
      alert("선택된 개선조치 항목이 없습니다.");
      return;
    }
    if (!confirm(`선택한 ${selectedActionIds.length}건의 항목들을 소프트 삭제 처리하시겠습니까?`)) {
      return;
    }
    setIsSyncing(true);
    try {
      let count = 0;
      for (const id of selectedActionIds) {
        const found = actions.find(a => a.id === id);
        if (found && !found.isDeleted) {
          const updatedAction = {
            ...found,
            isDeleted: true,
            deletedAt: new Date().toISOString(),
            status: 'deleted' as any,
            updatedAt: new Date().toISOString()
          };
          await saveActionToRemote(db, updatedAction, actionScope);
          await writeDeletionLog(found, 'soft', '어드민 선택 항목 일괄 소프트 삭제', true);
          count++;
        }
      }
      setSelectedActionIds([]);
      const refreshed = await syncActionsFromRemote(db, false, actionScope);
      setActions(refreshed);
      alert(`총 ${count}건의 개선조치를 일괄 소프트 삭제하였습니다.`);
    } catch (e) {
      console.error('Failed to bulk soft-delete selected actions:', e);
      alert('선택 소프트 삭제 중 오류가 발생했습니다.');
    } finally {
      setIsSyncing(false);
    }
  };

  /**
   * 체크박스로 선택한 소프트 삭제된 개선조치 레코드들을 일괄 정상 복원 처리합니다.
   * 
   * @returns {Promise<void>}
   */
  const handleBulkRestoreSelected = async (): Promise<void> => {
    logFunctionCall('ImprovementActionManager.handleBulkRestoreSelected');
    if (selectedActionIds.length === 0) {
      alert("복원할 항목을 선택해주세요.");
      return;
    }
    const deletedSelected = actions.filter(a => selectedActionIds.includes(a.id) && a.isDeleted);
    if (deletedSelected.length === 0) {
      alert("선택된 항목 중 복원 가능한 (소프트 삭제된) 레코드가 없습니다.");
      return;
    }
    if (!confirm(`선택한 ${deletedSelected.length}건의 소프트 삭제된 항목을 원상태로 복원하시겠습니까?`)) {
      return;
    }
    setIsSyncing(true);
    try {
      let count = 0;
      for (const found of deletedSelected) {
        const updatedAction = {
          ...found,
          isDeleted: false,
          isActive: true,
          deletedAt: null,
          deletedBy: null,
          deleteReason: null,
          deleteType: null,
          status: found.previousStatus || ('접수' as ImprovementStatus),
          restoredAt: new Date().toISOString(),
          restoredBy: currentUser?.id || 'admin',
          updatedAt: new Date().toISOString(),
          updatedBy: currentUser?.id || 'admin'
        };
        await saveActionToRemote(db, updatedAction, actionScope);
        await writeRestorationLog(found, '어드민 선택 항목 일괄 복원', true);
        count++;
      }
      setSelectedActionIds([]);
      const refreshed = await syncActionsFromRemote(db, false, actionScope);
      setActions(refreshed);
      alert(`총 ${count}건의 개선조치 레코드를 안전하게 복원하였습니다.`);
    } catch (e) {
      console.error('Failed to bulk restore selected actions:', e);
      alert('선택 레코드 복원 중 오류가 발생했습니다.');
    } finally {
      setIsSyncing(false);
    }
  };

  /**
   * 2026-Q3 실DB 원본 데이터를 100% READ-ONLY로 진단합니다. (쓰기/삭제/캐시 변경 0건)
   *
   * @returns {Promise<void>}
   */
  const handleRunQ3ReadOnlyDiagnostic = async (): Promise<void> => {
    logFunctionCall('ImprovementActionManager.handleRunQ3ReadOnlyDiagnostic');
    setIsRunningQ3Diagnostic(true);
    setQ3DiagnosticError('');
    try {
      const result = await diagnoseQ3ImprovementActionsReadOnly(db, {
        renderedUiCount: actions.length
      });
      setQ3DiagnosticResult(result);
    } catch (err: any) {
      console.error('Q3 READ-ONLY diagnostic failed:', err);
      setQ3DiagnosticError(getDetailedErrorMessage(err));
    } finally {
      setIsRunningQ3Diagnostic(false);
    }
  };

  /**
   * 이 브라우저에 남아 있는 레거시 개선조치 캐시를 Firestore와 비교해 안전하게 복구합니다.
   * 정상 원격 문서는 덮어쓰지 않으며, 누락 문서 및 시스템 자동삭제 문서만 복구합니다.
   */
  const handleRecoverLegacyCacheToCloud = async (): Promise<void> => {
    logFunctionCall('ImprovementActionManager.handleRecoverLegacyCacheToCloud', { legacyRecoveryCount });

    if (!isAdmin) {
      alert('레거시 개선조치 복구는 관리자 계정에서만 실행할 수 있습니다.');
      return;
    }
    if (legacyRecoveryCount <= 0) {
      alert('이 기기에 복구 가능한 레거시 개선조치 캐시가 없습니다.');
      return;
    }

    const ok = confirm(
      `이 기기에 보존된 레거시 개선조치 ${legacyRecoveryCount}건을 클라우드와 대조합니다.\n\n` +
      '• Firestore에 없는 문서만 신규 복구\n' +
      '• 시스템 자동삭제 문서만 원상복원\n' +
      '• 정상 문서/수동 삭제 문서는 덮어쓰지 않음\n\n' +
      '안전 복구를 실행하시겠습니까?'
    );
    if (!ok) return;

    setIsSyncing(true);
    try {
      const report = await recoverLegacyImprovementActionsToCloud(
        db,
        currentUser?.id || 'admin'
      );
      const refreshed = await syncActionsFromRemote(db, true, actionScope);
      setActions(refreshed);
      setSyncErrorMessage(getLastActionsSyncError(actionScope) || '');

      alert(
        '레거시 개선조치 안전 복구가 완료되었습니다.\n\n' +
        `레거시 캐시: ${report.legacyCount}건\n` +
        `유효 복구 후보: ${report.validLegacyCount}건\n` +
        `클라우드 누락 신규 복구: ${report.createdMissing}건\n` +
        `시스템 자동삭제 복원: ${report.restoredAutoDeleted}건\n` +
        `기존 정상 문서 유지: ${report.skippedExisting}건\n` +
        `수동 삭제 보호(복원 안 함): ${report.skippedManualDeleted}건`
      );
    } catch (err: any) {
      console.error('Legacy improvement recovery failed:', err);
      alert(`레거시 개선조치 복구 중 오류가 발생했습니다.\n${getDetailedErrorMessage(err)}`);
    } finally {
      setIsSyncing(false);
    }
  };

  /**
   * 개선조치 데이터를 재집계, 중복제거하고 로컬 캐시 및 파이어스토어 상태를 정렬 동기화합니다.
   * 
   * @returns {Promise<void>}
   */
  const handleReaggregate = async (): Promise<void> => {
    logFunctionCall('ImprovementActionManager.handleReaggregate');
    setIsSyncing(true);
    try {
      const deduplicated = deduplicateImprovementActions(actions);
      saveActions(deduplicated, actionScope);
      const refreshed = await syncActionsFromRemote(db, true, actionScope);
      setActions(refreshed);
      alert('개선조치 리스트의 중복 제거 및 데이터 재집계를 완료하였습니다.');
    } catch (e) {
      console.error('Failed to run re-aggregation:', e);
      alert('데이터 재집계 처리 중 오류가 발생했습니다.');
    } finally {
      setIsSyncing(false);
    }
  };

  /**
   * Firestore 통신 및 권한 에러 코드별 구체적인 안내 문구를 반환합니다.
   * 
   * @param {any} error - 던져진 에러 객체
   * @returns {string} 분석된 상세 한국어 가이드 메시지
   */
  const getDetailedErrorMessage = (error: any): string => {
    if (!error) return '원격 서버와의 통신 과정에서 오류가 발생했습니다.';
    const code = error.code || '';
    const message = error.message || '';
    
    if (code === 'permission-denied' || message.includes('permission-denied') || message.includes('Missing or insufficient permissions')) {
      return '삭제 권한이 없습니다. Firebase Auth 관리자 권한 또는 Firestore 보안 규칙을 확인해주세요.';
    }
    if (code === 'unauthenticated' || message.includes('unauthenticated')) {
      return 'Firebase 인증이 만료되었습니다. 다시 로그인해주세요.';
    }
    if (code === 'resource-exhausted' || message.includes('resource-exhausted')) {
      return 'Firestore 사용량 한도를 초과했습니다. 사용량 초기화 후 다시 시도해주세요.';
    }
    if (code === 'not-found' || message.includes('not-found')) {
      return '이미 삭제되었거나 존재하지 않는 개선조치입니다.';
    }
    return error.message || '삭제 처리 중 알 수 없는 통신 장해가 감지되었습니다.';
  };

  /**
   * 단건 또는 일괄 삭제를 최종 검토 승인하고 Firestore와 동기화 처리를 지휘합니다.
   * 
   * @returns {Promise<void>}
   */
  const handleDeleteConfirm = async (): Promise<void> => {
    logFunctionCall('ImprovementActionManager.handleDeleteConfirm', { target: deleteTarget === 'bulk' ? 'bulk' : deleteTarget?.id });
    if (!deleteTarget) return;

    // 0. 관리자 권한 최종 재검증 (일반 사용자 직접 호출 방지 이중화)
    if (!isAdmin) {
      alert('개선조치 삭제는 관리자만 가능합니다.');
      return;
    }

    // 1. 유효성 검사
    if (!deleteReasonInput.trim()) {
      alert('삭제 사유를 반드시 입력해주세요.');
      return;
    }

    const expectedPhrase = deleteTarget === 'bulk' ? '선택한 개선조치를 삭제합니다' : '이 개선조치를 삭제합니다';
    if (deleteConfirmInput.trim() !== expectedPhrase) {
      alert(`확인 문구를 정확히 입력해주세요.\n(입력할 문구: "${expectedPhrase}")`);
      return;
    }

    setIsDeleting(true);

    try {
      if (deleteTarget === 'bulk') {
        // 일괄 삭제 시나리오 (소프트 삭제 고정)
        const targets = actions.filter(a => selectedActionIds.includes(a.id));
        
        // Firestore batch 처리 (batch당 450건 이하로 분할)
        const batchSize = 400;
        for (let i = 0; i < targets.length; i += batchSize) {
          const chunk = targets.slice(i, i + batchSize);
          const batch = writeBatch(db);

          const nowStr = new Date().toISOString();
          const userId = currentUser?.id || 'admin';

          chunk.forEach(act => {
            const updated = {
              ...act,
              isDeleted: true,
              deletedAt: nowStr,
              deletedBy: userId,
              deleteReason: deleteReasonInput,
              deleteType: 'soft' as const,
              previousStatus: act.status,
              updatedAt: nowStr,
              updatedBy: userId
            };
            const docRef = doc(db, 'improvement_actions', act.id);
            batch.set(docRef, updated);
          });

          await batch.commit();
        }

        // 로그 기록 및 로컬 캐시 업데이트
        const nowStr = new Date().toISOString();
        const userId = currentUser?.id || 'admin';
        const updatedLocal = actions.map(act => {
          if (selectedActionIds.includes(act.id)) {
            // 비동기로 로그 기록 전송
            writeDeletionLog(act, 'soft', deleteReasonInput, true);
            return {
              ...act,
              isDeleted: true,
              deletedAt: nowStr,
              deletedBy: userId,
              deleteReason: deleteReasonInput,
              deleteType: 'soft' as const,
              previousStatus: act.status,
              updatedAt: nowStr,
              updatedBy: userId
            };
          }
          return act;
        });

        // 스코프 전용 로컬 영속화 후 상태값 반영 (레거시 글로벌 키 덮어쓰기 금지)
        setActions(updatedLocal);
        saveActions(updatedLocal, actionScope);
        setSelectedActionIds([]);
        
        logEvent('IMPROVEMENT_BULK_DELETE_SUCCESS', `Successfully batch deleted ${targets.length} corrective actions.`);
        alert(`총 ${targets.length}건의 개선조치 문서가 성공적으로 소프트 삭제 처리되었습니다.`);
      } else {
        // 단건 삭제 시나리오
        const act = deleteTarget;
        
        await deleteActionFromRemote(
          db,
          act.id,
          currentUser?.id || 'admin',
          deleteReasonInput,
          deleteTypeOption,
          act.status,
          actionScope
        );

        // 로그 적재
        await writeDeletionLog(act, deleteTypeOption, deleteReasonInput, true);

        // 로컬 뷰 업데이트
        if (deleteTypeOption === 'hard') {
          setActions(prev => prev.filter(a => a.id !== act.id));
        } else {
          setActions(prev => prev.map(a => {
            if (a.id === act.id) {
              return {
                ...a,
                isDeleted: true,
                deletedAt: new Date().toISOString(),
                deletedBy: currentUser?.id || 'admin',
                deleteReason: deleteReasonInput,
                deleteType: 'soft',
                previousStatus: act.status,
                updatedBy: currentUser?.id || 'admin',
                updatedAt: new Date().toISOString()
              };
            }
            return a;
          }));
        }

        if (selectedAction && selectedAction.id === act.id) {
          setSelectedAction(null);
        }

        logEvent('IMPROVEMENT_DELETE_SUCCESS', `Deleted action ${act.id} with type ${deleteTypeOption}`);
        alert(`개선조치 문서가 성공적으로 ${deleteTypeOption === 'soft' ? '소프트 삭제(임시 보존)' : '영구 영속 소멸'} 처리되었습니다.`);
      }

      setDeleteModalOpen(false);
      setDeleteTarget(null);
      setDeleteReasonInput('');
      setDeleteConfirmInput('');
    } catch (err: any) {
      console.error('Failed to complete delete transaction:', err);
      // 실패 로그 저장
      if (deleteTarget !== 'bulk') {
        writeDeletionLog(deleteTarget, deleteTypeOption, deleteReasonInput, false, err?.message || 'Unknown network error');
      }
      
      const refinedMsg = getDetailedErrorMessage(err);
      alert(`개선조치 삭제에 실패하였습니다.\n사유: ${refinedMsg}`);
    } finally {
      setIsDeleting(false);
    }
  };

  /**
   * 소프트 삭제된 항목의 복원 행위를 최종 처리하고 클라우드에 원상복구 상태를 통보합니다.
   * 
   * @returns {Promise<void>}
   */
  const handleRestoreConfirm = async (): Promise<void> => {
    logFunctionCall('ImprovementActionManager.handleRestoreConfirm', { target: restoreTarget?.id });
    if (!restoreTarget) return;

    // 0. 관리자 권한 최종 재검증 (일반 사용자 직접 호출 방지 이중화)
    if (!isAdmin) {
      alert('개선조치 복원은 관리자만 가능합니다.');
      return;
    }

    if (!restoreReasonInput.trim()) {
      alert('복원 사유를 상세 기술해주세요.');
      return;
    }

    setIsRestoring(true);

    try {
      await restoreActionFromRemote(
        db,
        restoreTarget.id,
        currentUser?.id || 'admin',
        restoreReasonInput,
        actionScope
      );

      // 복원 로그 적재
      await writeRestorationLog(restoreTarget, restoreReasonInput, true);

      // 로컬 뷰 업데이트
      setActions(prev => prev.map(a => {
        if (a.id === restoreTarget.id) {
          return {
            ...a,
            isDeleted: false,
            isActive: true,
            deletedAt: null,
            deletedBy: null,
            deleteReason: null,
            deleteType: null,
            restoredAt: new Date().toISOString(),
            restoredBy: currentUser?.id || 'admin',
            restoreReason: restoreReasonInput,
            status: restoreTarget.previousStatus || '접수',
            updatedAt: new Date().toISOString(),
            updatedBy: currentUser?.id || 'admin'
          };
        }
        return a;
      }));

      logEvent('IMPROVEMENT_RESTORE_SUCCESS', `Successfully restored ${restoreTarget.id}`);
      alert('해당 개선조치 문서가 성공적으로 복구 완료되어 조치 단계에 정상 환원되었습니다.');
      
      setRestoreModalOpen(false);
      setRestoreTarget(null);
      setRestoreReasonInput('');
    } catch (err: any) {
      console.error('Failed to restore document:', err);
      writeRestorationLog(restoreTarget, restoreReasonInput, false, err?.message || 'Restore processing failed');
      
      const refinedMsg = getDetailedErrorMessage(err);
      alert(`복원 수행 중 오류가 발생하였습니다.\n사유: ${refinedMsg}`);
    } finally {
      setIsRestoring(false);
    }
  };

  // 상세 폼 기입 임시 상태 (담당자 지정)
  const [formDepartment, setFormDepartment] = useState<string>('');
  const [formAssignee, setFormAssignee] = useState<string>('');
  const [formDueDate, setFormDueDate] = useState<string>('');
  const [formRemarks, setFormRemarks] = useState<string>('');

  // 상세 폼 기입 임시 상태 (조치 조치내용)
  const [formActionContent, setFormActionContent] = useState<string>('');
  const [formActionPhotos, setFormActionPhotos] = useState<any[]>([]);
  const [isUploadingPhoto, setIsUploadingPhoto] = useState<boolean>(false);
  const [workflowSaving,setWorkflowSaving]=useState(false);
  const workflowSavingRef=useRef(false);
  const preserveWorkflowFormRef=useRef<string|null>(null);
  const [formActionCompletedDate, setFormActionCompletedDate] = useState<string>('');
  const [formActionUser, setFormActionUser] = useState<string>('');
  // 고화질 확대 전면 이미지 모달 팝업 상태
  const [activeEnlargedPhoto, setActiveEnlargedPhoto] = useState<any>(null);

  // 상세 폼 기입 임시 상태 (검토 의견)
  const [formReviewComment, setFormReviewComment] = useState<string>('');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadingActionKeysRef = useRef<Set<string>>(new Set());

  const currentUserUid = (currentUser as any)?.uid;

  // --- 최초 데이터 수집 및 사용자/권한/스코프 전환 시 상태 완전 초기화 + 재조회 ---
  useEffect(() => {
    logFunctionCall('ImprovementActionManager.LoadEffect', {
      userId: currentUser?.id,
      role: currentUser?.role,
      isAdmin,
      actionScope
    });
    let active = true;

    // 계정/권한/스코프 변경 시 이전 사용자 상태 잔존 방지 초기화
    setActions([]);
    setSelectedAction(null);
    setSelectedActionIds([]);
    setSearchQuery('');
    setFilterWorkplace('');
    setFilterQuarter('');
    setFilterStatus('');
    setFilterAssignee('');
    setShowOverdueOnly(false);
    setShowIncompleteOnly(false);
    setExcludeCompleted(false);
    setShowDeletedOnly(false);
    setShowEmptyOnly(false);
    setQ3DiagnosticResult(null);
    setQ3DiagnosticError('');
    setSyncErrorMessage('');

    const loadInitialData = async () => {
      // 1. 스코프 전용 로컬 캐시 로드 (미일치/레거시 캐시는 자동 폐기됨)
      const localActions = getSavedActions(actionScope);
      if (active) {
        setActions(localActions);
      }

      // 2. inspection_schedules 및 inspections Map 구축 (로컬 캐시 우선 0-Read 보장)
      try {
        const cachedSchedules = getLocalInspectionSchedulesOnly();
        const sMap = new Map<string, any>();
        cachedSchedules.forEach((raw: any) => {
          const normalized = {
            ...raw,
            id: raw.id
          };
          sMap.set(raw.id, normalized);
        });

        const iMap = new Map<string, any>();
        try {
          const localStored = localStorage.getItem(APP_CONFIG.STORAGE_KEYS.INPECTIONS);
          if (localStored) {
            const list = JSON.parse(localStored);
            if (Array.isArray(list)) {
              list.forEach((raw: any) => {
                const normalized = { ...raw, id: raw.id };
                if (raw.id) iMap.set(raw.id, normalized);
              });
              trackCacheHit('inspections', list.length, 'ImprovementActionManager.localStorageInspections');
            }
          }
        } catch (e) {
          console.warn(e);
        }

        if (active) {
          setScheduleMap(sMap);
          setInspectionMap(iMap);
        }
      } catch (mapErr) {
        console.warn('Failed to fetch inspection maps during mount:', mapErr);
      }

      // 3. 비동기 원격 파이어스토어 동기화 수행 (스코프 격리 캐시 기반)
      setIsSyncing(true);
      try {
        // 로컬 스코프 캐시가 비어 있으면 TTL/quota 잔존 상태에 의존하지 않고
        // Firestore 원본 복구를 1회 강제로 시도합니다.
        const synced = await syncActionsFromRemote(db, localActions.length === 0, actionScope);
        if (active) {
          setActions(synced);
          setSyncErrorMessage(getLastActionsSyncError(actionScope) || '');
        }
      } catch (e: any) {
        console.error('Failed to sync actions during mount:', e);
        if (active) {
          // 기존 valid cache는 유지하고 오류 상태만 명시 표시
          setSyncErrorMessage(e?.message || '클라우드 개선조치 데이터를 불러오지 못했습니다. 기존 데이터는 유지됩니다.');
        }
      } finally {
        if (active) setIsSyncing(false);
      }
    };

    loadInitialData();

    return () => {
      active = false;
    };
  }, [currentUser?.id, currentUserUid, currentUser?.role, isAdmin, actionScope]);

  // 개선조치관리 목록 로딩 로그 관찰용
  useEffect(() => {
    if (actions && actions.length > 0) {
      console.log("[IMPROVEMENT_ACTIONS_LIST_LOAD]", {
        totalCount: actions.length,
        actions: actions.map(action => ({
          id: action.id,
          actionKey: (action as any).actionKey || '',
          workplaceName: resolveActionWorkplaceName(action, inspectionMap, scheduleMap),
          quarter: action.quarter,
          questionText: (action as any).questionText || action.question || '',
          actionRequired: (action as any).actionRequired || action.requirement || '',
          status: action.status,
        })),
      });
    }
  }, [actions, inspectionMap, scheduleMap]);

  // --- 상세 모달 진입 시 상태값 하이드레이션 ---
  useEffect(() => {
    if (selectedAction) {
      if(preserveWorkflowFormRef.current===selectedAction.id){preserveWorkflowFormRef.current=null;return;}
      logFunctionCall('ImprovementActionManager.HydrateForm', { actionId: selectedAction.id });
      setFormDepartment(selectedAction.department || '');
      setFormAssignee(selectedAction.assignee || '');
      setFormDueDate(selectedAction.dueDate || '');
      setFormRemarks(selectedAction.remarks || '');

      setFormActionContent(selectedAction.actionContent || '');
      
      const loadedCompletionPhotos = getCompletionPhotos(selectedAction);
      setFormActionPhotos(loadedCompletionPhotos);
      
      console.log('[ACTION_COMPLETION_PHOTOS_LOADED]', {
        actionId: selectedAction.id,
        completionPhotoCount: loadedCompletionPhotos.length,
      });

      setFormActionCompletedDate(selectedAction.actionCompletedDate || new Date().toISOString().split('T')[0]);
      setFormActionUser(selectedAction.actionUser || currentUser?.name || currentUser?.id || '');

      setFormReviewComment(selectedAction.reviewComment || '');
    }
  }, [selectedAction, currentUser]);

  // 모달 열림 시 배경 스크롤 잠금 및 ESC 키 닫기 핸들러
  const isAnyModalActive = Boolean(selectedAction || deleteModalOpen || restoreModalOpen || activeEnlargedPhoto);
  useEffect(() => {
    if (isAnyModalActive) {
      const originalOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';

      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          if (activeEnlargedPhoto) {
            setActiveEnlargedPhoto(null);
          } else if (restoreModalOpen) {
            setRestoreModalOpen(false);
            setRestoreTarget(null);
          } else if (deleteModalOpen) {
            setDeleteModalOpen(false);
            setDeleteTarget(null);
          } else if (selectedAction && !workflowSavingRef.current) {
            setSelectedAction(null);
          }
        }
      };

      window.addEventListener('keydown', handleKeyDown);
      return () => {
        document.body.style.overflow = originalOverflow;
        window.removeEventListener('keydown', handleKeyDown);
      };
    }
  }, [isAnyModalActive, activeEnlargedPhoto, restoreModalOpen, deleteModalOpen, selectedAction]);

  // --- 조치상태별 텍스트 및 컬러 렌더 도우미 ---
  /**
   * 개선조치 워크플로 상태와 파생 기한경과 여부에 따른 배지 스타일 및 텍스트를 반환합니다.
   *
   * @param {ImprovementStatus} status - 영속 워크플로 상태
   * @param {boolean} [overdue=false] - 파생 기한경과 여부
   * @returns {object} 배경, 텍스트, 아이콘 속성이 정의된 배지 설정 객체
   */
  const getStatusBadgeConfig = (status: ImprovementStatus, overdue: boolean = false) => {
    const label = formatActionStatusWithOverdue(status, overdue);

    if (isActionCompleted({ status } as ImprovementAction)) {
      if (status === '조치완료') {
        return { bg: 'bg-purple-50 border-purple-200 text-purple-700 font-bold', text: '조치완료', icon: Check };
      }
      return { bg: 'bg-emerald-50 border-emerald-200 text-emerald-700 font-bold', text: '최종완료', icon: CheckCircle2 };
    }

    if (status === '검토중') {
      return overdue
        ? { bg: 'bg-amber-50 border-rose-300 text-rose-700 font-extrabold', text: label, icon: Clock }
        : { bg: 'bg-amber-50 border-amber-200 text-amber-700', text: '검토중', icon: Clock };
    }

    switch (status) {
      case '접수':
        return overdue
          ? { bg: 'bg-rose-50 border-rose-200 text-rose-700 font-extrabold', text: label, icon: AlertTriangle }
          : { bg: 'bg-slate-100 border-slate-200 text-slate-700', text: '접수', icon: AlertCircle };
      case '조치중':
        return overdue
          ? { bg: 'bg-rose-50 border-rose-200 text-rose-700 font-extrabold', text: label, icon: AlertTriangle }
          : { bg: 'bg-blue-50 border-blue-200 text-blue-700', text: '조치중', icon: Wrench };
      case '반려':
        return overdue
          ? { bg: 'bg-red-50 border-rose-300 text-rose-800 font-extrabold', text: label, icon: RotateCcw }
          : { bg: 'bg-red-50 border-red-200 text-red-700 font-bold', text: '반려', icon: RotateCcw };
      case '기한초과':
        return { bg: 'bg-rose-100 border-rose-300 text-rose-800 font-black animate-pulse', text: '기한초과', icon: AlertTriangle };
      default:
        return { bg: 'bg-slate-100 border-slate-200 text-slate-700', text: label || '알수없음', icon: AlertCircle };
    }
  };

  // --- 분기 목록 옵션 수집 ---
  const quarterOptions = useMemo(() => {
    logFunctionCall('ImprovementActionManager.quarterOptions');
    const qs = actions.map(a => a.quarter);
    return Array.from(new Set(qs)).filter(Boolean);
  }, [actions]);

  // --- 담당자 목록 옵션 수집 ---
  const assigneeOptions = useMemo(() => {
    logFunctionCall('ImprovementActionManager.assigneeOptions');
    const assignees = actions.map(a => a.assignee).filter(Boolean);
    return Array.from(new Set(assignees)) as string[];
  }, [actions]);

  // --- 필터링 및 검색 연산자 ---
  const filteredActions = useMemo(() => {
    logFunctionCall('ImprovementActionManager.FilterAndSort', { sortBy, showOverdueOnly, showIncompleteOnly, showDeletedOnly, showEmptyOnly });
    
    let result: ImprovementAction[] = [];

    if (isAdmin && showEmptyOnly) {
      result = actions.filter(a => isClearlyEmptyImprovementAction(a));
    } else if (isAdmin && showDeletedOnly) {
      result = actions.filter(a => {
        const statusLower = String(a.status || '').toLowerCase();
        const isDeletedRecord = a.isDeleted === true || Boolean(a.deletedAt) || statusLower === 'deleted';
        return isDeletedRecord && shouldShowImprovementRequest(a, true);
      });
    } else {
      // Single Source of Truth 적용: getValidImprovementActions()
      result = getValidImprovementActions(actions);
    }

    // 1. 역할 기반 본인 담당 사업장 권한 필터 적용
    // 관리자(Admin)는 전체 사업장 열람 가능 (필터 미적용)
    // 일반 사업장 사용자(!isAdmin)는 본인 소속 사업장 데이터만 접근 가능
    // [원칙]: 절대 displayName으로 권한을 판정하지 않고, canonicalWorkplaceId === canonicalWorkplaceId 로 비교
    if (!isAdmin && currentUser) {
      const userWorkplaceId = getCanonicalWorkplaceId(currentUser);
      if (userWorkplaceId) {
        result = result.filter(a => getCanonicalWorkplaceId(a) === userWorkplaceId);
      }
    }

    // 2. 통합 텍스트 검색 필터 (사업장, 대분류, 지적사항, 평가항목)
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      result = result.filter(a => 
        (a.displayWorkplaceName && a.displayWorkplaceName.toLowerCase().includes(q)) ||
        (a.canonicalWorkplaceName && a.canonicalWorkplaceName.toLowerCase().includes(q)) ||
        resolveActionWorkplaceName(a, inspectionMap, scheduleMap).toLowerCase().includes(q) ||
        (a.division && a.division.toLowerCase().includes(q)) ||
        (a.subDivision && a.subDivision.toLowerCase().includes(q)) ||
        (a.question && a.question.toLowerCase().includes(q)) ||
        (a.requirement && a.requirement.toLowerCase().includes(q)) ||
        (a.assignee && a.assignee.toLowerCase().includes(q))
      );
    }

    // 3. 사업장 드롭다운 필터링 (canonicalWorkplaceId 우선 비교)
    if (filterWorkplace) {
      const targetWpId = getCanonicalWorkplaceId(filterWorkplace);
      if (targetWpId) {
        result = result.filter(a => getCanonicalWorkplaceId(a) === targetWpId);
      } else {
        result = result.filter(a => resolveActionWorkplaceName(a, inspectionMap, scheduleMap) === filterWorkplace);
      }
    }
    if (filterQuarter) {
      result = result.filter(a => a.quarter === filterQuarter);
    }
    if (filterStatus) {
      if (filterStatus === '기한초과') {
        result = result.filter(a => isActionOverdue(a));
      } else if (filterStatus === '최종완료') {
        result = result.filter(a => isActionCompleted(a));
      } else {
        result = result.filter(a => a.status === filterStatus);
      }
    }
    if (filterAssignee) {
      result = result.filter(a => a.assignee === filterAssignee);
    }

    // 4. 스위치 토글 조건 적용 (파생 기한초과 / 완료 SSOT 사용)
    if (showOverdueOnly) {
      result = result.filter(a => isActionOverdue(a));
    }
    if (showIncompleteOnly) {
      result = result.filter(a => !isActionCompleted(a));
    }
    if (excludeCompleted) {
      result = result.filter(a => !isActionCompleted(a));
    }

    // 5. 정렬(Sorting) 실행
    result.sort((a, b) => {
      if (sortBy === 'dueDate') {
        const dateA = a.dueDate || '9999-12-31';
        const dateB = b.dueDate || '9999-12-31';
        return dateA.localeCompare(dateB);
      }
      if (sortBy === 'overduePriority') {
        // 기한 초과 우선 (파생 기한경과 건을 맨 앞으로, 그 다음 기한 빠른 순)
        const isOverdueA = isActionOverdue(a) ? 0 : 1;
        const isOverdueB = isActionOverdue(b) ? 0 : 1;
        if (isOverdueA !== isOverdueB) return isOverdueA - isOverdueB;
        const dateA = a.dueDate || '9999-12-31';
        const dateB = b.dueDate || '9999-12-31';
        return dateA.localeCompare(dateB);
      }
      if (sortBy === 'workplace') {
        return resolveActionWorkplaceName(a, inspectionMap, scheduleMap).localeCompare(resolveActionWorkplaceName(b, inspectionMap, scheduleMap));
      }
      // 기본값: recent (최근 등록순 - createdAt 역순)
      const timeA = a.createdAt || '';
      const timeB = b.createdAt || '';
      return timeB.localeCompare(timeA);
    });

    return result;
  }, [actions, currentUser, searchQuery, filterWorkplace, filterQuarter, filterStatus, filterAssignee, showOverdueOnly, showIncompleteOnly, excludeCompleted, sortBy, showDeletedOnly, isAdmin, showEmptyOnly, inspectionMap, scheduleMap]);

  // --- 잔여 일수 계산 도우미 ---
  /**
   * 조치기한까지 남은 잔여 기한 일수를 로컬 날짜 기준으로 연산합니다.
   * - 완료 계열 상태('최종완료', '조치완료', 레거시 완료)는 절대 초과일수를 표기하지 않고 '완료'를 반환합니다.
   * - '검토중' 상태에서 기한이 경과한 경우 workflow 상태를 덮어쓰지 않고 '검토중 · 기한경과'를 반환합니다.
   *
   * @param {string | undefined} dueDate - 조치기한 (YYYY-MM-DD)
   * @param {string} status - 현재 조치 상태
   * @returns {string} 화면에 출력할 잔여일 상세 메시지
   */
  const calculateRemainingDays = (dueDate: string | undefined, status: string): string => {
    logFunctionCall('ImprovementActionManager.calculateRemainingDays', { dueDate, status });
    if (isActionCompleted({ status } as ImprovementAction)) return '완료';
    if (!dueDate) return '-';

    const trimmedDue = String(dueDate).trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmedDue)) return '-';

    const todayStr = getLocalTodayYMD();
    const today = new Date(`${todayStr}T00:00:00`);
    const due = new Date(`${trimmedDue}T00:00:00`);

    const diffTime = due.getTime() - today.getTime();
    const diffDays = Math.round(diffTime / (1000 * 60 * 60 * 24));

    if (diffDays < 0) {
      if (String(status).trim() === '검토중') {
        return '검토중 · 기한경과';
      }
      return `초과 ${Math.abs(diffDays)}일`;
    } else if (diffDays === 0) {
      return 'D-Day';
    } else {
      return `D-${diffDays}`;
    }
  };

  // --- 담당자 지정 기능 제어기 (Admin 전용) ---
  /**
   * 어드민 권한으로 담당부서, 담당자 및 기한을 확정하고 조치 상태를 '조치중'으로 변경 영속화합니다.
   */
  const handleAssignAssignee = async () => {
    logFunctionCall('ImprovementActionManager.handleAssignAssignee', { actionId: selectedAction?.id });
    if (!selectedAction) return;

    if (!formDueDate) {
      alert('조치기한을 반드시 지정해주세요.');
      return;
    }

    const updated: ImprovementAction = {
      ...selectedAction,
      department: formDepartment,
      assignee: formAssignee,
      dueDate: formDueDate,
      remarks: formRemarks,
      status: '조치중', // 담당자가 지정되면 상태가 "조치중"으로 변경
      updatedAt: new Date().toISOString(),
      updatedBy: currentUser?.id || 'admin'
    };

    try {
      await ensureImprovementAdminWriteReady();
      await saveActionToRemote(db, updated, actionScope);
      // 로컬 뷰 동기 갱신
      setActions(prev => prev.map(a => a.id === updated.id ? updated : a));
      setSelectedAction(updated);
      logEvent('IMPROVEMENT_ASSIGN_SUCCESS', `Assigned assignee [${formAssignee}] for action [${updated.id}].`);
      alert('담당자 지정이 성공적으로 반영되었습니다.');
    } catch (err) {
      console.error('Failed to assign assignee:', err);
      alert('담당자 지정 실패: '+describeActionWriteError(err));
    }
  };

  // --- 조치내용 및 완료사진 등록 (담당자/사용자 전용) ---
  /**
   * 사진 업로드 요청 발생 시 클라이언트 측 압축 및 고유 해시 생성을 거친 후,
   * Google Drive API 업로드 엔드포인트를 호출하여 획득한 메타데이터 객체를 다중 이미지 목록 상태에 기입합니다.
   * 
   * @param {React.ChangeEvent<HTMLInputElement>} e - 파일 입력 변경 이벤트 객체
   */
  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    logFunctionCall('ImprovementActionManager.handlePhotoUpload');
    const files = e.target.files;
    if (!files || files.length === 0 || !selectedAction || workflowSavingRef.current) return;

    setIsUploadingPhoto(true);

    try {
      const uploadPromises = (Array.from(files) as File[]).map(async (file) => {
        console.log('[ACTION_COMPLETION_PHOTO_UPLOAD_START]', {
          actionId: selectedAction.id,
          itemId: selectedAction.itemId || selectedAction.id,
          fileName: file.name,
        });

        const uploadKey = `${selectedAction.id}_${file.name}_${file.size}_${file.lastModified}`;
        if (uploadingActionKeysRef.current.has(uploadKey)) {
          console.warn('[ACTION_DUPLICATE_UPLOAD_EVENT_BLOCKED]', uploadKey);
          return null;
        }
        uploadingActionKeysRef.current.add(uploadKey);

        // 1. 이미지 압축
        const isPdf = isPdfFile(file);
        const pdfData = isPdf ? await readPdfDataUrl(file) : null;
        const compressedBlob = isPdf ? file : await compressImage(file, 1200, 1200, 0.85);

        // 2. 이미지 고유 해시 생성 (SHA-256)
        const imageHash = await generateImageHash(compressedBlob);

        // 3. Blob to Base64
        const base64Str = pdfData || await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => {
            if (typeof reader.result === 'string') resolve(reader.result);
            else reject(new Error('Base64 conversion failed.'));
          };
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(compressedBlob);
        });

        // 4. Google Drive 업로드 API 전송
        const payload = {
          inspectionId: selectedAction.inspectionId || 'COMP_TEMP',
          itemId: selectedAction.itemId || selectedAction.id,
          quarter: selectedAction.quarter || '분기 미지정',
          workplaceName: resolveActionWorkplaceName(selectedAction, inspectionMap, scheduleMap),
          fileName: file.name,
          base64Image: base64Str
        };

        const res = await authorizedFetch('/api/google-drive/upload', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        });

        const resRawText = await res.text();
        let gdriveMeta: any = {};
        try {
          gdriveMeta = JSON.parse(resRawText);
        } catch {
          gdriveMeta = { message: resRawText.slice(0, 500) };
        }

        if (!res.ok) {
          const cause = gdriveMeta.message || gdriveMeta.error || gdriveMeta.detail || `HTTP ${res.status}`;
          throw new Error(`Google Drive 업로드 실패: ${cause}`);
        }

        const fileIdVal = gdriveMeta.driveFileId || gdriveMeta.fileId;
        const photoMeta = {
          provider: 'google_drive',
          ownerType: 'improvement_action',
          photoType: 'improvement_completion',

          inspectionId: selectedAction.inspectionId || '',
          parentInspectionId: selectedAction.inspectionId || '',
          actionId: selectedAction.id,
          improvementActionId: selectedAction.id,
          itemId: selectedAction.itemId || '',
          checklistItemId: selectedAction.itemId || '',

          driveFileId: fileIdVal,
          webViewLink: gdriveMeta.webViewLink || '',
          proxyUrl: gdriveMeta.proxyUrl || `/api/google-drive/photo?fileId=${encodeURIComponent(fileIdVal)}`,
          fileName: gdriveMeta.fileName || file.name,
          mimeType: gdriveMeta.mimeType || 'image/webp',
          size: gdriveMeta.size || compressedBlob.size,
          sizeBytes: gdriveMeta.size || compressedBlob.size,
          imageHash,
          uploadedAt: gdriveMeta.uploadedAt || new Date().toISOString(),
          uploadedBy: currentUser?.name || currentUser?.id || 'assignee'
        };

        console.log('[ACTION_COMPLETION_PHOTO_UPLOAD_SUCCESS]', {
          actionId: selectedAction.id,
          driveFileId: photoMeta.driveFileId,
          fileName: photoMeta.fileName,
          size: photoMeta.size,
        });

        return photoMeta;
      });

      const uploadedMetasRaw = await Promise.all(uploadPromises);
      const uploadedMetas = uploadedMetasRaw.filter(Boolean) as any[];

      setFormActionPhotos(prev => dedupeActionPhotos([...prev, ...uploadedMetas]));

    } catch (err: any) {
      console.error('Photo upload failed:', err);
      alert(`사진 업로드 중 오류가 발생했습니다:\n${err.message || String(err)}`);
    } finally {
      setIsUploadingPhoto(false);
      uploadingActionKeysRef.current.clear();
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  /**
   * 기등록된 사진을 조치사진 배열 상태에서 제외 제거합니다.
   * 
   * @param {number} index - 제거 대상 항목의 배열 인덱스
   */
  const handleRemovePhoto = (index: number) => {
    logFunctionCall('ImprovementActionManager.handleRemovePhoto', { index });
    setFormActionPhotos(prev => prev.filter((_, i) => i !== index));
  };

  /**
   * 조치담당자 또는 관리자가 실제 수행한 물리적 조치 행위 정보 및 기입 증거 사진을 업데이트하고, '검토중' 단계로 진척시킵니다.
   */
  const handleRefreshWorkflowOriginal = async () => {
    if(!selectedAction || workflowSavingRef.current || isUploadingPhoto)return;
    if(!window.confirm('서버 원본 상태를 확인할까요? 현재 입력한 조치내용과 첨부자료는 유지됩니다. 다른 사용자의 변경사항이 있을 수 있으므로 확인 후 다시 처리하세요.'))return;
    workflowSavingRef.current=true;setWorkflowSaving(true);
    try {
      const live=await fetchImprovementWorkflowOriginal(db,selectedAction.id,actionScope);
      setActions(prev=>prev.map(a=>a.id===live.id?live:a));
      preserveWorkflowFormRef.current=live.id;
      setSelectedAction(current=>current?.id===live.id?live:current);
      alert('서버 원본 상태: '+live.status+'\n현재 작성 내용 및 첨부자료는 유지했습니다. 서버 상태를 확인한 후 필요한 경우에만 다시 처리하세요.');
    }catch(err){alert('서버 원본 확인 실패: '+describeImprovementWorkflowError(err));}
    finally{workflowSavingRef.current=false;setWorkflowSaving(false);}
  };

  const handleSubmitActionContent = async () => {
    logFunctionCall('ImprovementActionManager.handleSubmitActionContent', { actionId: selectedAction?.id });
    if (!selectedAction || workflowSavingRef.current || isUploadingPhoto) return;

    if (!formActionContent.trim()) {
      alert('조치내용을 입력해주세요.');
      return;
    }

    if (formActionPhotos.length === 0) {
      const confirmProceed = window.confirm('조치완료사진 첨부가 권장됩니다. 사진 없이 완료 처리하시겠습니까?');
      if (!confirmProceed) return;
    }

    const normalizedCompletionPhotos = dedupeActionPhotos(formActionPhotos);

    console.log('[ACTION_COMPLETION_SUBMIT_SAVE]', {
      actionId: selectedAction.id,
      completionPhotoCount: normalizedCompletionPhotos.length,
      completionPhotos: normalizedCompletionPhotos.map(p => ({
        provider: p.provider,
        driveFileId: !!p.driveFileId,
        fileName: p.fileName,
        imageHash: p.imageHash,
      })),
    });

    const updated: ImprovementAction = {
      ...selectedAction,
      actionContent: formActionContent,
      
      completionPhotos: normalizedCompletionPhotos,
      afterPhotos: [],
      actionCompletionPhotos: [],
      resultPhotos: [],
      completedPhotos: [],
      evidenceAfterPhotos: [],
      actionPhotos: [],
      
      actionCompletedDate: formActionCompletedDate,
      actionUser: formActionUser || currentUser?.name || currentUser?.id || '조치자',
      status: '검토중',
      updatedAt: new Date().toISOString(),
      updatedBy: currentUser?.id || 'assignee'
    };

    const normalizedUpdated = normalizeImprovementActionPhotosBeforeSave(updated);

    console.log('[IMPROVEMENT_COMPLETION_PHOTO_SAVE_VERIFY]', {
      actionId: selectedAction.id,
      status: normalizedUpdated.status,
      completionPhotos: (normalizedUpdated.completionPhotos || []).map((p: any) => ({
        photoId: p.photoId || p.id,
        fileName: p.fileName,
        driveFileId: p.driveFileId,
        ownerType: p.ownerType,
        photoType: p.photoType,
      })),
    });

    workflowSavingRef.current=true;
    setWorkflowSaving(true);
    try {
      await ensureImprovementAdminWriteReady();
      const saved=await saveImprovementWorkflowToServer(db,selectedAction,normalizedUpdated,actionScope);
      setActions(prev => prev.map(a => a.id === saved.id ? saved : a));
      setSelectedAction(current=>current?.id===saved.id?saved:current);
      logEvent('IMPROVEMENT_SUBMIT_SUCCESS', `Submitted action content for [${normalizedUpdated.id}]. Status changed to 검토중.`);
      alert('조치 완료 건이 성공적으로 보존 및 상신되었습니다.');
    } catch (err) {
      console.error('Failed to submit action content:', err);
      alert('상신 실패: '+describeActionWriteError(err)+'\n현재 입력 내용과 첨부자료는 화면에 유지됩니다.');
    } finally { workflowSavingRef.current=false; setWorkflowSaving(false); }
  };

  // --- 검토 및 승인/반려 (Admin/Reviewer 전용) ---
  /**
   * 원격 점검조치의 성실 이행 상태를 확인하고 '최종완료' 승인 처리합니다.
   * 기존 완료사진 및 메타데이터 필드가 덮어쓰여 유실되지 않도록 철저히 보존 동기화합니다.
   */
  const handleApproveAction = async () => {
    logFunctionCall('ImprovementActionManager.handleApproveAction', { actionId: selectedAction?.id });
    if (!selectedAction || workflowSavingRef.current || isUploadingPhoto) return;
    if (!isAdmin) {
      alert('최종승인은 활성 전사 관리자 계정만 가능합니다. 사용자관리 권한 및 Google 인증 상태를 확인해 주세요.');
      return;
    }

    const preservedPhotos = getCompletionPhotos(selectedAction);
    const todayStr = new Date().toISOString().split('T')[0];
    const updated: ImprovementAction = {
      ...selectedAction,
      
      completionPhotos: preservedPhotos,
      afterPhotos: [],
      actionCompletionPhotos: [],
      resultPhotos: [],
      completedPhotos: [],
      evidenceAfterPhotos: [],
      actionPhotos: [],

      status: '최종완료',
      reviewer: currentUser?.name || currentUser?.id || '관리자',
      reviewComment: formReviewComment,
      finalCompletedDate: todayStr,
      updatedAt: new Date().toISOString(),
      updatedBy: currentUser?.id || 'reviewer'
    };

    const normalizedUpdated = normalizeImprovementActionPhotosBeforeSave(updated);

    console.log('[IMPROVEMENT_COMPLETION_PHOTO_SAVE_VERIFY]', {
      actionId: selectedAction.id,
      status: normalizedUpdated.status,
      completionPhotos: (normalizedUpdated.completionPhotos || []).map((p: any) => ({
        photoId: p.photoId || p.id,
        fileName: p.fileName,
        driveFileId: p.driveFileId,
        ownerType: p.ownerType,
        photoType: p.photoType,
      })),
    });

    workflowSavingRef.current=true;
    setWorkflowSaving(true);
    try {
      await ensureImprovementAdminWriteReady();
      const saved=await saveImprovementWorkflowToServer(db,selectedAction,normalizedUpdated,actionScope);
      setActions(prev => prev.map(a => a.id === saved.id ? saved : a));
      setSelectedAction(current=>current?.id===saved.id?saved:current);
      logEvent('IMPROVEMENT_APPROVE_SUCCESS', `Approved action [${normalizedUpdated.id}]. Completed.`);
      alert('개선조치건이 최종 완료 승인되었습니다.');
    } catch (err) {
      console.error('Failed to approve action:', err);
      alert('승인 실패: '+describeActionWriteError(err)+'\n현재 입력 내용과 첨부자료는 화면에 유지됩니다.');
    } finally { workflowSavingRef.current=false; setWorkflowSaving(false); }
  };

  /**
   * 점검조치 내용이 부실할 시, 사유를 첨부하여 보강할 수 있도록 담당자 단계로 '반려' 회부합니다.
   * 기존 완료사진 및 메타데이터 필드가 덮어쓰여 유실되지 않도록 철저히 보존 동기화합니다.
   */
  const handleRejectAction = async () => {
    logFunctionCall('ImprovementActionManager.handleRejectAction', { actionId: selectedAction?.id });
    if (!selectedAction || !isAdmin || workflowSavingRef.current || isUploadingPhoto) return;

    if (!formReviewComment.trim()) {
      alert('반려 사유(검토의견 입력란)를 반드시 입력해주세요.');
      return;
    }

    const preservedPhotos = getCompletionPhotos(selectedAction);
    const updated: ImprovementAction = {
      ...selectedAction,
      
      completionPhotos: preservedPhotos,
      afterPhotos: [],
      actionCompletionPhotos: [],
      resultPhotos: [],
      completedPhotos: [],
      evidenceAfterPhotos: [],
      actionPhotos: [],

      status: '반려',
      reviewComment: formReviewComment,
      reviewer: currentUser?.name || currentUser?.id || '관리자',
      updatedAt: new Date().toISOString(),
      updatedBy: currentUser?.id || 'reviewer'
    };

    const normalizedUpdated = normalizeImprovementActionPhotosBeforeSave(updated);

    console.log('[IMPROVEMENT_COMPLETION_PHOTO_SAVE_VERIFY]', {
      actionId: selectedAction.id,
      status: normalizedUpdated.status,
      completionPhotos: (normalizedUpdated.completionPhotos || []).map((p: any) => ({
        photoId: p.photoId || p.id,
        fileName: p.fileName,
        driveFileId: p.driveFileId,
        ownerType: p.ownerType,
        photoType: p.photoType,
      })),
    });

    workflowSavingRef.current=true;
    setWorkflowSaving(true);
    try {
      await ensureImprovementAdminWriteReady();
      const saved=await saveImprovementWorkflowToServer(db,selectedAction,normalizedUpdated,actionScope);
      setActions(prev => prev.map(a => a.id === saved.id ? saved : a));
      setSelectedAction(current=>current?.id===saved.id?saved:current);
      logEvent('IMPROVEMENT_REJECT_SUCCESS', `Rejected action [${normalizedUpdated.id}]. Reason: ${formReviewComment}`);
      alert('반려 처리 완료되었습니다. 해당 건은 보완 조치 단계로 귀속됩니다.');
    } catch (err) {
      console.error('Failed to reject action:', err);
      alert('반려 실패: '+describeActionWriteError(err)+'\n현재 입력 내용과 첨부자료는 화면에 유지됩니다.');
    } finally { workflowSavingRef.current=false; setWorkflowSaving(false); }
  };

  // --- 개선요청서 인쇄 및 출력 기능 ---
  /**
   * 세부 항목을 인쇄 전용 팝업 창에 맞춤 설계된 HTML 레이아웃으로 도출하여 하드카피 인쇄를 촉진합니다.
   */
  const handlePrintRequest = () => {
    logFunctionCall('ImprovementActionManager.handlePrintRequest', { actionId: selectedAction?.id });
    if (!selectedAction) return;

    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      alert('팝업 차단이 설정되어 있습니다. 팝업을 허용해주세요.');
      return;
    }

    const statusBadge = getStatusBadgeConfig(selectedAction.status, isActionOverdue(selectedAction));
    const photoImgTag = isPdfAttachment(selectedAction.inspectionPhoto) ? '<span>PDF 첨부문서 (원본은 시스템에서 열람)</span>' : selectedAction.inspectionPhoto 
      ? `<img src="${selectedAction.inspectionPhoto}" style="max-height:220px; border-radius:8px; border:1px solid #cbd5e1; object-fit:contain;" />`
      : `<span style="color:#64748b; font-size:12px; font-style:italic;">미첨부</span>`;

    const printCompletionPhotos = getCompletionPhotos(selectedAction);
    let actionPhotosTags = '';
    if (printCompletionPhotos.length > 0) {
      printCompletionPhotos.forEach(photo => {
        if (isPdfAttachment(photo)) { actionPhotosTags += '<p>PDF 첨부문서 (원본은 시스템에서 열람)</p>'; return; }
        const src = getPhotoDisplaySrc(photo);
        if (!src) return;
        actionPhotosTags += `<img src="${src}" style="max-height:200px; max-width:48%; margin-right:1%; border-radius:8px; border:1px solid #cbd5e1; object-fit:contain; display:inline-block;" />`;
      });
    }
    if (!actionPhotosTags) {
      actionPhotosTags = `<span style="color:#64748b; font-size:12px; font-style:italic;">미첨부</span>`;
    }

    const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <title>개선조치요청서 - ${resolveActionWorkplaceName(selectedAction, inspectionMap, scheduleMap)}</title>
        <style>
          body { font-family: 'Malgun Gothic', 'Apple SD Gothic Neo', sans-serif; padding: 30px; color: #1e293b; background: white; }
          .header { text-align: center; margin-bottom: 30px; border-bottom: 3px double #1e3a8a; padding-bottom: 15px; }
          .header h1 { margin: 0; font-size: 26px; color: #1e3a8a; letter-spacing: 2px; }
          .doc-meta { text-align: right; font-size: 11px; color: #64748b; margin-top: 5px; }
          table { width: 100%; border-collapse: collapse; margin-bottom: 25px; font-size: 13px; }
          th, td { border: 1px solid #475569; padding: 10px 12px; text-align: left; }
          th { background-color: #f1f5f9; font-weight: bold; color: #0f172a; width: 18%; }
          .section-title { font-size: 15px; font-weight: bold; color: #1e3a8a; margin: 25px 0 10px 0; border-left: 4px solid #1e3a8a; padding-left: 10px; }
          .photo-container { text-align: center; padding: 15px; background: #f8fafc; border-radius: 8px; }
          .signature-box { float: right; display: flex; margin-bottom: 20px; }
          .sig-cell { width: 80px; height: 80px; border: 1px solid #475569; text-align: center; font-size: 11px; display: flex; flex-direction: column; justify-content: space-between; padding: 4px 0; }
          .sig-header { font-weight: bold; background: #e2e8f0; padding: 2px 0; }
          .sig-content { flex-grow: 1; display: flex; align-items: center; justify-content: center; font-weight: bold; color: #1e3a8a; }
          .badge { display: inline-block; padding: 4px 10px; font-size: 12px; font-weight: bold; border-radius: 4px; border: 1px solid #cbd5e1; }
          .footer { text-align: center; margin-top: 50px; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0; padding-top: 15px; }
          @media print {
            body { padding: 0; }
            .no-print { display: none; }
            button { display: none; }
          }
        </style>
      </head>
      <body>
        <div style="width: 100%; display: inline-block;" class="no-print">
          <button onclick="window.print()" style="padding: 10px 20px; background-color: #1e3a8a; color: white; font-weight: bold; border: none; border-radius: 6px; cursor: pointer; float: right; margin-bottom: 20px;">
            🖨️ 인쇄하기 / PDF로 저장
          </button>
        </div>
        
        <div class="signature-box">
          <div class="sig-cell">
            <div class="sig-header">담당자</div>
            <div class="sig-content">${selectedAction.assignee || ''}</div>
          </div>
          <div class="sig-cell" style="margin-left:-1px;">
            <div class="sig-header">팀장</div>
            <div class="sig-content">승인</div>
          </div>
          <div class="sig-cell" style="margin-left:-1px;">
            <div class="sig-header">공장장</div>
            <div class="sig-content">승인</div>
          </div>
        </div>

        <div style="clear: both;"></div>

        <div class="header">
          <h1>안 전 보 건 개 선 조 치 요 청 서</h1>
          <div class="doc-meta">요청서 고유식별코드: ${selectedAction.id} | 출력일시: ${new Date().toLocaleString()}</div>
        </div>

        <div class="section-title">1. 점검 및 기본 현황</div>
        <table>
          <tr>
            <th>사업장명</th>
            <td>${resolveActionWorkplaceName(selectedAction, inspectionMap, scheduleMap)}</td>
            <th>점검일자</th>
            <td>${selectedAction.inspectionDate}</td>
          </tr>
          <tr>
            <th>평가점검분기</th>
            <td>${selectedAction.quarter}</td>
            <th>점검자 (상신)</th>
            <td>${selectedAction.inspector}</td>
          </tr>
          <tr>
            <th>현재 조치상태</th>
            <td colspan="3">
              <span class="badge" style="background: #e0f2fe; color: #0369a1; border-color: #bae6fd;">
                ${statusBadge.text}
              </span>
            </td>
          </tr>
        </table>

        <div class="section-title">2. 지적 및 안전보건 미흡 사항</div>
        <table>
          <tr>
            <th>대분류</th>
            <td>${selectedAction.division}</td>
            <th>소분류 / 중분류</th>
            <td>${selectedAction.subDivision}</td>
          </tr>
          <tr>
            <th>평가항목</th>
            <td colspan="3" style="font-weight: bold;">${selectedAction.question}</td>
          </tr>
          <tr>
            <th>평가결과 등급</th>
            <td colspan="3" style="color: #e11d48; font-weight: bold;">${selectedAction.selectedAnswer || '미흡'}</td>
          </tr>
          <tr>
            <th>개선필요사항 (지적의견)</th>
            <td colspan="3" style="white-space: pre-wrap; line-height: 1.5; font-size:13px; font-weight: 500; background-color: #fffbeb;">${selectedAction.requirement}</td>
          </tr>
          <tr>
            <th>점검 당시 첨부사진</th>
            <td colspan="3" class="photo-container">
              ${photoImgTag}
            </td>
          </tr>
        </table>

        <div class="section-title">3. 개선 조치 이행 현황</div>
        <table>
          <tr>
            <th>담당부서</th>
            <td>${selectedAction.department || '-'}</td>
            <th>조치담당자</th>
            <td>${selectedAction.assignee || '-'}</td>
          </tr>
          <tr>
            <th>조치기한</th>
            <td>${selectedAction.dueDate || '-'}</td>
            <th>조치이행 잔여일</th>
            <td>${calculateRemainingDays(selectedAction.dueDate, selectedAction.status)}</td>
          </tr>
          <tr>
            <th>조치내용 (이행내역)</th>
            <td colspan="3" style="white-space: pre-wrap; line-height: 1.5; min-height: 80px;">${selectedAction.actionContent || '-'}</td>
          </tr>
          <tr>
            <th>조치 완료일 및 조치자</th>
            <td colspan="3">${selectedAction.actionCompletedDate || '-'} (${selectedAction.actionUser || '-'})</td>
          </tr>
          <tr>
            <th>조치완료 증빙사진</th>
            <td colspan="3" class="photo-container">
              ${actionPhotosTags}
            </td>
          </tr>
        </table>

        <div class="section-title">4. 안전보건 관리자 검토 및 완료 판정</div>
        <table>
          <tr>
            <th>검토자</th>
            <td>${selectedAction.reviewer || '-'}</td>
            <th>최종 완료결재일</th>
            <td>${selectedAction.finalCompletedDate || '-'}</td>
          </tr>
          <tr>
            <th>검토 / 반려 의견</th>
            <td colspan="3" style="white-space: pre-wrap; line-height: 1.5; font-weight: 500;">${selectedAction.reviewComment || '-'}</td>
          </tr>
        </table>

        <div class="footer">
          본 개선조치는 {getCompanyName()} 안전보건 관리 기준에 의거하여 추적 관리됩니다.<br/>
          <strong>SAFETY GUARDIANS SYSTEM</strong>
        </div>
      </body>
      </html>
    `;

    printWindow.document.write(htmlContent);
    printWindow.document.close();
  };

  return (
    <div className="w-full bg-slate-50 min-h-screen p-4 md:p-6" id="improvement-action-manager-root">
      
      {/* --- 최상단 정보 바 및 조율 버튼 --- */}
      <div className="mb-6 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <span className="text-xs font-black tracking-widest text-indigo-600 bg-indigo-50 border border-indigo-100 px-2.5 py-1 rounded-full uppercase">Action Plan Tracker</span>
          <h2 className="text-xl md:text-2xl font-black text-slate-900 mt-2 flex items-center gap-2">
            <Wrench className="w-6 h-6 text-indigo-600" />
            개선조치 이행관리 통제실
          </h2>
          <p className="text-xs text-slate-500 mt-1">현장점검기록 미흡사항의 배정, 보강, 사진 증빙, 최종 종결까지 일원화 관리합니다.</p>
        </div>

        <div className="flex items-center gap-2.5 self-start md:self-auto">
          {/* 경영진 보고서 바로가기 버튼 */}
          {onNavigateToReport && (
            <button
              onClick={() => {
                logFunctionCall('ImprovementActionManager.OpenExecutiveReport');
                onNavigateToReport();
              }}
              className="py-2 px-3.5 rounded-xl text-xs font-black flex items-center gap-1.5 transition-all shadow-sm border bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-600 hover:text-white hover:border-indigo-600 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>경영진 보고서</span>
            </button>
          )}

          {/* 어드민 전용 데이터 진단 통제실 버튼 */}
          {isAdmin && (
            <button
              onClick={() => {
                logFunctionCall('ImprovementActionManager.ToggleDiagnosticPanel');
                setDiagnosticPanelOpen(!diagnosticPanelOpen);
              }}
              className={`py-2 px-4 rounded-xl text-xs font-black flex items-center gap-1.5 transition-all shadow-sm border ${
                diagnosticPanelOpen
                  ? 'bg-rose-600 text-white border-rose-600 hover:bg-rose-700 hover:border-rose-700'
                  : 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
              }`}
            >
              <AlertCircle className="w-3.5 h-3.5" />
              {diagnosticPanelOpen ? '진단 패널 닫기' : '데이터 정합성 진단'}
            </button>
          )}

          {/* 동기화 조작 인디케이터 (수동 즉시 동기화: forceRefresh = true) */}
          <button
            onClick={async () => {
              logFunctionCall('ImprovementActionManager.ManualSync', { actionScope });
              setIsSyncing(true);
              try {
                let backfillCreated = 0;
                let backfillWorkplaces: string[] = [];

                // 관리자 수동 동기화 시에만 점검 원본과 개선조치 컬렉션을 1회 대조합니다.
                // 기존 문서는 절대 수정하지 않고, 원본 점검에 존재하지만 improvement_actions에 없는 문서만 생성합니다.
                if (isAdmin) {
                  try {
                    const backfillReport = await backfillMissingImprovementActionsFromInspections(
                      db,
                      currentUser?.id || 'admin'
                    );
                    backfillCreated = backfillReport.createdMissingActions;
                    backfillWorkplaces = backfillReport.affectedWorkplaces;
                    console.info('[IMPROVEMENT_MANUAL_SYNC_BACKFILL]', backfillReport);
                  } catch (backfillErr) {
                    console.warn('[IMPROVEMENT_MANUAL_SYNC_BACKFILL_WARN]', backfillErr);
                    // 백필 실패가 기존 목록 조회까지 막지 않도록 계속 진행
                  }
                }

                const updated = await syncActionsFromRemote(db, true, actionScope);
                setActions(updated);
                setSyncErrorMessage('');

                if (backfillCreated > 0) {
                  const wpSummary = backfillWorkplaces.length > 0
                    ? `\n대상 사업장: ${backfillWorkplaces.join(', ')}`
                    : '';
                  alert(
                    `클라우드 동기화 완료\n누락된 개선조치 ${backfillCreated}건을 점검 원본에서 안전하게 보강했습니다.${wpSummary}`
                  );
                } else {
                  alert('최신 클라우드 개선조치 목록을 성공적으로 갱신하였습니다. 누락된 개선조치는 발견되지 않았습니다.');
                }
              } catch (e: any) {
                const errMsg = e?.message || '클라우드 개선조치 데이터를 불러오지 못했습니다. 기존 데이터는 유지됩니다.';
                setSyncErrorMessage(errMsg);
                alert(errMsg);
              } finally {
                setIsSyncing(false);
              }
            }}
            disabled={isSyncing}
            className={`py-2 px-4 rounded-xl text-xs font-extrabold flex items-center gap-1.5 transition-all shadow-sm border ${
              isSyncing 
                ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed'
                : 'bg-white text-indigo-700 hover:text-white border-indigo-200 hover:bg-indigo-600 hover:border-indigo-600'
            }`}
          >
            <RotateCcw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
            {isSyncing ? '동기화 중...' : '클라우드 즉시 동기화'}
          </button>
        </div>
      </div>

      {/* --- 어드민 전용 고정밀 데이터 정합성 진단 패널 --- */}
      <AnimatePresence>
        {isAdmin && diagnosticPanelOpen && (
          <motion.div
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            className="mb-6 bg-gradient-to-br from-rose-50 to-white p-6 rounded-3xl border border-rose-200/60 shadow-md animate-in fade-in"
            id="admin-data-diagnostic-panel"
          >
            <div className="flex items-center justify-between border-b border-rose-100 pb-3 mb-4">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-5 h-5 text-rose-600 animate-pulse" />
                <div>
                  <h3 className="text-sm font-black text-rose-950">개선조치 데이터 정합성 자가진단 및 정리</h3>
                  <p className="text-[10px] text-rose-700/80 mt-0.5">시스템 내부 유실되거나 미기입된 정체 유령 데이터를 탐지하고 물리/논리 청소를 일괄 지원합니다.</p>
                </div>
              </div>
              <span className="text-[9px] font-black tracking-widest text-white bg-rose-600 px-2.5 py-0.5 rounded-full">SYSTEM DIAGNOSTIC</span>
            </div>

            {/* 8차원 복합 메트릭 보드 (Bento Grid) */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-5">
              <div className="bg-white/80 backdrop-blur-sm p-3 rounded-xl border border-rose-100/40">
                <p className="text-[10px] font-extrabold text-slate-500">전체 저장 레코드</p>
                <p className="text-lg font-black text-slate-800 mt-1">{actions.length}<span className="text-[10px] font-normal text-slate-400 ml-0.5">건</span></p>
              </div>
              <div className="bg-emerald-50/50 p-3 rounded-xl border border-emerald-100/40">
                <p className="text-[10px] font-extrabold text-emerald-800">유효 개선조치</p>
                <p className="text-lg font-black text-emerald-700 mt-1">{actions.filter(a => isValidImprovementAction(a)).length}<span className="text-[10px] font-normal text-emerald-500 ml-0.5">건</span></p>
              </div>
              <div className="bg-rose-100/30 p-3 rounded-xl border border-rose-200/30">
                <p className="text-[10px] font-extrabold text-rose-800">빈 레코드 후보 (청소 대상)</p>
                <p className="text-lg font-black text-rose-700 mt-1">{actions.filter(a => isClearlyEmptyImprovementAction(a)).length}<span className="text-[10px] font-normal text-rose-500 ml-0.5">건</span></p>
              </div>
              <div className="bg-amber-50/50 p-3 rounded-xl border border-amber-100/40">
                <p className="text-[10px] font-extrabold text-amber-800">중복 레코드 후보</p>
                <p className="text-lg font-black text-amber-700 mt-1">{actions.length - deduplicateImprovementActions(actions).length}<span className="text-[10px] font-normal text-amber-500 ml-0.5">건</span></p>
              </div>
              <div className="bg-slate-100/50 p-3 rounded-xl border border-slate-200/40">
                <p className="text-[10px] font-extrabold text-slate-600">삭제 레코드 (isDeleted)</p>
                <p className="text-lg font-black text-slate-700 mt-1">{actions.filter(a => a.isDeleted === true).length}<span className="text-[10px] font-normal text-slate-500 ml-0.5">건</span></p>
              </div>
              <div className="bg-orange-50/60 p-3 rounded-xl border border-orange-200/50">
                <p className="text-[10px] font-extrabold text-orange-800">이 기기 레거시 복구 캐시</p>
                <p className="text-lg font-black text-orange-700 mt-1">{legacyRecoveryCount}<span className="text-[10px] font-normal text-orange-500 ml-0.5">건</span></p>
              </div>
              <div className="bg-blue-50/50 p-3 rounded-xl border border-blue-100/40">
                <p className="text-[10px] font-extrabold text-blue-800">임시저장 레코드</p>
                <p className="text-lg font-black text-blue-700 mt-1">{actions.filter(a => ['draft', 'temporary', 'cancelled'].includes(String(a.status).toLowerCase())).length}<span className="text-[10px] font-normal text-blue-500 ml-0.5">건</span></p>
              </div>
              <div className="bg-violet-50/50 p-3 rounded-xl border border-violet-100/40">
                <p className="text-[10px] font-extrabold text-violet-800">LocalStorage 전용</p>
                <p className="text-lg font-black text-violet-700 mt-1">{actions.filter(a => !a.createdAt || (a as any).localOnly).length}<span className="text-[10px] font-normal text-violet-500 ml-0.5">건</span></p>
              </div>
              <div className="bg-sky-50/50 p-3 rounded-xl border border-sky-100/40">
                <p className="text-[10px] font-extrabold text-sky-800">Firestore 정상 레코드</p>
                <p className="text-lg font-black text-sky-700 mt-1">{actions.filter(a => !a.isDeleted && isValidImprovementAction(a)).length}<span className="text-[10px] font-normal text-sky-500 ml-0.5">건</span></p>
              </div>
            </div>

            {/* 정합성 제어 버튼 스위트 */}
            <div className="flex flex-wrap items-center gap-2 border-t border-rose-100/70 pt-4">
              <button
                onClick={() => {
                  logFunctionCall('ImprovementActionManager.toggleShowEmptyOnly');
                  setShowEmptyOnly(!showEmptyOnly);
                }}
                className={`py-2 px-3.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 ${
                  showEmptyOnly 
                    ? 'bg-rose-700 text-white shadow-inner'
                    : 'bg-white text-rose-700 border border-rose-200 hover:bg-rose-50'
                }`}
              >
                <Filter className="w-3.5 h-3.5" />
                {showEmptyOnly ? '전체 개선조치 목록 보기' : '빈 데이터 후보만 필터링 보기'}
              </button>

              <button
                onClick={handleBulkSoftDeleteSelected}
                disabled={selectedActionIds.length === 0}
                className="py-2 px-3.5 rounded-xl text-xs font-bold bg-white text-rose-800 border border-rose-200 hover:bg-rose-50 transition-all flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                선택 소프트 삭제 ({selectedActionIds.length}건)
              </button>

              <button
                onClick={handleBulkSoftDeleteEmpty}
                className="py-2 px-3.5 rounded-xl text-xs font-bold bg-rose-600 text-white hover:bg-rose-700 transition-all flex items-center gap-1.5 shadow-sm"
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                전체 빈 데이터 소프트 삭제
              </button>

              <button
                onClick={handleBulkRestoreSelected}
                disabled={selectedActionIds.length === 0}
                className="py-2 px-3.5 rounded-xl text-xs font-bold bg-white text-emerald-800 border border-emerald-200 hover:bg-emerald-50 transition-all flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <RefreshCw className="w-3.5 h-3.5 text-emerald-600" />
                선택자료 원상복원
              </button>

              <button
                onClick={handleRecoverLegacyCacheToCloud}
                disabled={isSyncing || legacyRecoveryCount === 0}
                className="py-2 px-3.5 rounded-xl text-xs font-extrabold bg-orange-600 text-white hover:bg-orange-700 transition-all flex items-center gap-1.5 shadow-sm disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                레거시 캐시 → 클라우드 안전복구 ({legacyRecoveryCount}건)
              </button>

              <button
                onClick={handleRunQ3ReadOnlyDiagnostic}
                disabled={isRunningQ3Diagnostic}
                className="py-2 px-3.5 rounded-xl text-xs font-extrabold bg-slate-900 text-white hover:bg-slate-800 transition-all flex items-center gap-1.5 shadow-sm disabled:opacity-50"
              >
                <Search className={`w-3.5 h-3.5 ${isRunningQ3Diagnostic ? 'animate-spin' : ''}`} />
                {isRunningQ3Diagnostic ? 'Q3 실DB READ-ONLY 조회 중...' : '2026-Q3 실DB 원본 READ-ONLY 진단'}
              </button>

              <button
                onClick={handleReaggregate}
                className="py-2 px-3.5 rounded-xl text-xs font-bold bg-white text-indigo-800 border border-indigo-200 hover:bg-indigo-50 transition-all flex items-center gap-1.5 ml-auto"
              >
                <RotateCcw className="w-3.5 h-3.5 text-indigo-600" />
                재집계 및 정합성 강제 정렬
              </button>
            </div>

            {/* 2026-Q3 실DB 원본 READ-ONLY 진단 리포트 */}
            {q3DiagnosticError && (
              <div className="mt-4 p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 font-bold">
                Q3 진단 조회 오류: {q3DiagnosticError}
              </div>
            )}

            {q3DiagnosticResult && (
              <div className="mt-4 bg-white rounded-2xl border border-slate-200 p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="text-xs font-black text-slate-900">
                        Firestore 실DB vs PC 캐시 READ-ONLY 비교 진단 결과 (Firestore Write: {q3DiagnosticResult.firestoreWriteCount}건)
                      </h4>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                          q3DiagnosticResult.cacheParity.parityStatus === 'SYNCED'
                            ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                            : q3DiagnosticResult.cacheParity.parityStatus === 'CACHE_SCOPE_CORRUPTION'
                              ? 'bg-rose-100 text-rose-800 border border-rose-300'
                              : 'bg-amber-100 text-amber-800 border border-amber-200'
                        }`}
                      >
                        {q3DiagnosticResult.cacheParity.parityStatus}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      조회시각: {q3DiagnosticResult.executedAt} · 전체 DB {q3DiagnosticResult.totalActionsInDb}건(유효 {q3DiagnosticResult.validActionsInDb}건) · Q3 {q3DiagnosticResult.q3ActionCount}건 · Q4 {q3DiagnosticResult.q4ActionCount}건 · inspections {q3DiagnosticResult.totalInspectionsInDb}건
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      logFunctionCall('ImprovementActionManager.copyQ3DiagnosticJson');
                      try {
                        navigator.clipboard?.writeText(JSON.stringify(q3DiagnosticResult, null, 2));
                        alert('Firestore vs PC 캐시 READ-ONLY 진단 JSON이 클립보드에 복사되었습니다.');
                      } catch {
                        alert('클립보드 복사에 실패했습니다. 콘솔([FIRESTORE_VS_PC_CACHE_READONLY_DIAGNOSTIC])을 확인하세요.');
                      }
                    }}
                    className="py-1.5 px-3 rounded-lg text-[11px] font-bold bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 transition-all"
                  >
                    진단 JSON 복사
                  </button>
                </div>

                {/* Firestore 실원본 vs PC 캐시 / UI 렌더링 건수 직접 대조표 */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                  <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                    <span className="text-[10px] font-bold text-slate-500 block">Firestore 전체 / 유효</span>
                    <strong className="text-sm font-black text-slate-900">
                      {q3DiagnosticResult.totalActionsInDb} / {q3DiagnosticResult.validActionsInDb}건
                    </strong>
                    <span className="text-[10px] text-slate-500 block mt-0.5">
                      Q3: {q3DiagnosticResult.q3ActionCount} · Q4: {q3DiagnosticResult.q4ActionCount}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-indigo-50 border border-indigo-200">
                    <span className="text-[10px] font-bold text-indigo-700 block">PC admin_all 캐시</span>
                    <strong className="text-sm font-black text-indigo-900">
                      {q3DiagnosticResult.cacheParity.pcAdminAllCount}건
                    </strong>
                    <span className="text-[10px] text-indigo-600 block mt-0.5">
                      현재 UI state: {q3DiagnosticResult.cacheParity.renderedUiCount}건
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-sky-50 border border-sky-200">
                    <span className="text-[10px] font-bold text-sky-700 block">완료증적 / 중복쌍(전체)</span>
                    <strong className="text-sm font-black text-sky-900">
                      {q3DiagnosticResult.completionEvidenceCountAll}건 / {q3DiagnosticResult.allDuplicatePairCount}쌍
                    </strong>
                    <span className="text-[10px] text-sky-600 block mt-0.5">
                      workplace 캐시: {q3DiagnosticResult.cacheParity.pcCacheSnapshot.workplaceCaches.length}개
                    </span>
                  </div>
                  <div className={`p-2.5 rounded-xl border ${
                    q3DiagnosticResult.cacheParity.legacyGlobalExists
                      ? 'bg-rose-50 border-rose-200'
                      : 'bg-emerald-50 border-emerald-200'
                  }`}>
                    <span className="text-[10px] font-bold text-slate-600 block">레거시 글로벌 캐시</span>
                    <strong className={`text-sm font-black ${
                      q3DiagnosticResult.cacheParity.legacyGlobalExists ? 'text-rose-800' : 'text-emerald-800'
                    }`}>
                      {q3DiagnosticResult.cacheParity.legacyGlobalExists
                        ? `잔존 (${q3DiagnosticResult.cacheParity.legacyGlobalCount}건)`
                        : '미존재 (격리 완료)'}
                    </strong>
                    <span className="text-[10px] text-slate-500 block mt-0.5">
                      스키마: {q3DiagnosticResult.cacheParity.pcCacheSnapshot.migrationVersion || 'v1'}
                    </span>
                  </div>
                </div>

                {q3DiagnosticResult.cacheParity.parityReasons.length > 0 && (
                  <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-[11px] text-rose-800 font-bold">
                    불일치 감지 사유: {q3DiagnosticResult.cacheParity.parityReasons.join(' / ')}
                  </div>
                )}

                <div className="text-[11px] text-slate-600 bg-slate-50 p-2.5 rounded-xl border border-slate-100 space-y-1">
                  <div>
                    <strong>전체 Firestore status 분포:</strong>{' '}
                    {Object.entries(q3DiagnosticResult.rawStatusDistAll).map(([k, v]) => `${k}(${v})`).join(', ') || '없음'}
                  </div>
                  <div>
                    <strong>workplace_* 캐시 키 현황:</strong>{' '}
                    {q3DiagnosticResult.cacheParity.pcCacheSnapshot.workplaceCaches.length > 0
                      ? q3DiagnosticResult.cacheParity.pcCacheSnapshot.workplaceCaches
                          .map(w => `${w.scope}(${w.count}건, valid=${String(w.payloadScopeValid)})`)
                          .join(', ')
                      : '없음'}
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2 text-center">
                  <div className="p-2 rounded-xl bg-emerald-50 border border-emerald-100">
                    <span className="text-[10px] font-bold text-emerald-700 block">NORMAL</span>
                    <strong className="text-sm font-black text-emerald-900">{q3DiagnosticResult.caseCounts.NORMAL}건</strong>
                  </div>
                  <div className="p-2 rounded-xl bg-rose-50 border border-rose-200">
                    <span className="text-[10px] font-bold text-rose-700 block">CASE_A (오염)</span>
                    <strong className="text-sm font-black text-rose-900">{q3DiagnosticResult.caseCounts.CASE_A}건</strong>
                  </div>
                  <div className="p-2 rounded-xl bg-amber-50 border border-amber-200">
                    <span className="text-[10px] font-bold text-amber-700 block">CASE_B (중복)</span>
                    <strong className="text-sm font-black text-amber-900">{q3DiagnosticResult.caseCounts.CASE_B}건</strong>
                  </div>
                  <div className="p-2 rounded-xl bg-orange-50 border border-orange-200">
                    <span className="text-[10px] font-bold text-orange-700 block">CASE_C (검토중)</span>
                    <strong className="text-sm font-black text-orange-900">{q3DiagnosticResult.caseCounts.CASE_C}건</strong>
                  </div>
                  <div className="p-2 rounded-xl bg-purple-50 border border-purple-200">
                    <span className="text-[10px] font-bold text-purple-700 block">CASE_D (삭제/고아)</span>
                    <strong className="text-sm font-black text-purple-900">{q3DiagnosticResult.caseCounts.CASE_D}건</strong>
                  </div>
                  <div className="p-2 rounded-xl bg-sky-50 border border-sky-200">
                    <span className="text-[10px] font-bold text-sky-700 block">CASE_E (기타표기)</span>
                    <strong className="text-sm font-black text-sky-900">{q3DiagnosticResult.caseCounts.CASE_E}건</strong>
                  </div>
                  <div className="p-2 rounded-xl bg-slate-50 border border-slate-200">
                    <span className="text-[10px] font-bold text-slate-600 block">GENUINE_OPEN</span>
                    <strong className="text-sm font-black text-slate-800">{q3DiagnosticResult.caseCounts.GENUINE_OPEN}건</strong>
                  </div>
                </div>

                <div className="text-[11px] text-slate-600 bg-slate-50 p-2.5 rounded-xl border border-slate-100 flex flex-wrap gap-x-4 gap-y-1">
                  <span><strong>원시 status 분포:</strong> {Object.entries(q3DiagnosticResult.rawStatusDist).map(([k, v]) => `${k}(${v})`).join(', ') || '없음'}</span>
                  <span><strong>중복 pair:</strong> {q3DiagnosticResult.duplicatePairCount}쌍 ({q3DiagnosticResult.duplicateDocCount}건)</span>
                  <span><strong>inspection 미연결:</strong> {q3DiagnosticResult.missingInspectionCount}건</span>
                </div>

                <div className="overflow-x-auto max-h-72 border border-slate-200 rounded-xl">
                  <table className="w-full text-[11px] text-left border-collapse">
                    <thead className="bg-slate-100 sticky top-0 text-slate-700 font-bold">
                      <tr>
                        <th className="py-1.5 px-2 border-b">CASE</th>
                        <th className="py-1.5 px-2 border-b">사업장</th>
                        <th className="py-1.5 px-2 border-b">raw status</th>
                        <th className="py-1.5 px-2 border-b">기한</th>
                        <th className="py-1.5 px-2 border-b">조치완료일</th>
                        <th className="py-1.5 px-2 border-b">최종완료일</th>
                        <th className="py-1.5 px-2 border-b">사진</th>
                        <th className="py-1.5 px-2 border-b">검토자</th>
                        <th className="py-1.5 px-2 border-b">중복</th>
                        <th className="py-1.5 px-2 border-b">분류 근거</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {q3DiagnosticResult.rows.slice(0, 40).map(row => (
                        <tr key={row.docId} className="hover:bg-slate-50">
                          <td className="py-1.5 px-2 font-black">{row.classifiedCase}</td>
                          <td className="py-1.5 px-2 font-bold">{row.workplaceName}</td>
                          <td className="py-1.5 px-2">{row.rawStatus}</td>
                          <td className="py-1.5 px-2 font-mono">{row.dueDate || '-'}</td>
                          <td className="py-1.5 px-2 font-mono">{row.actionCompletedDate || '-'}</td>
                          <td className="py-1.5 px-2 font-mono">{row.finalCompletedDate || row.completedAt?.slice(0, 10) || '-'}</td>
                          <td className="py-1.5 px-2 text-center">{row.completionPhotosCount}</td>
                          <td className="py-1.5 px-2">{row.reviewer || '-'}</td>
                          <td className="py-1.5 px-2">{row.isDuplicate ? `중복(${row.duplicateGroupSize})` : '-'}</td>
                          <td className="py-1.5 px-2 text-slate-600">{row.caseReason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* --- 클라우드 동기화 실패 시 기존 캐시 유지 안내 배너 --- */}
      {syncErrorMessage && (
        <div className="mb-4 p-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-bold flex items-center gap-2 shadow-xs">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>{syncErrorMessage}</span>
        </div>
      )}

      {/* --- 검색 및 다차원 복합 필터 보드 --- */}
      <div className="bg-white p-4 rounded-2xl border border-slate-100 shadow-sm mb-6">
        <div className="flex flex-col md:flex-row items-stretch md:items-center gap-3">
          
          {/* 통합 텍스트 검색 */}
          <div className="flex-1 relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="사업장명, 분류, 지적사항, 담당자 검색..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl py-2 px-10 text-xs focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 outline-none transition-all placeholder:text-slate-400 font-medium"
            />
          </div>

          {/* 복합 필터 셀렉터 모음 */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            
            {/* 사업장 필터 (어드민 전용, 사이트는 자기 소속 고정이므로 비활성) */}
            <select
              value={isAdmin ? filterWorkplace : (currentUser?.siteName || '')}
              onChange={(e) => setFilterWorkplace(e.target.value)}
              disabled={!isAdmin}
              className="bg-slate-50 border border-slate-200 text-slate-700 py-2 px-3 rounded-xl text-xs font-bold outline-none cursor-pointer focus:ring-2 focus:ring-indigo-500/20 disabled:opacity-75 disabled:cursor-not-allowed"
            >
              {isAdmin ? (
                <>
                  <option value="">전체 사업장</option>
                  {WORKPLACES.map(wp => (
                    <option key={wp.id} value={wp.name}>{wp.name}</option>
                  ))}
                </>
              ) : (
                <option value={currentUser?.siteName || ''}>{currentUser?.siteName || '소속 사업장'}</option>
              )}
            </select>

            {/* 분기 필터 */}
            <select
              value={filterQuarter}
              onChange={(e) => setFilterQuarter(e.target.value)}
              className="bg-slate-50 border border-slate-200 text-slate-700 py-2 px-3 rounded-xl text-xs font-bold outline-none cursor-pointer focus:ring-2 focus:ring-indigo-500/20"
            >
              <option value="">전체 분기</option>
              {quarterOptions.map(q => (
                <option key={q} value={q}>{q}</option>
              ))}
            </select>

            {/* 조치 상태 필터 */}
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className="bg-slate-50 border border-slate-200 text-slate-700 py-2 px-3 rounded-xl text-xs font-bold outline-none cursor-pointer focus:ring-2 focus:ring-indigo-500/20"
            >
              <option value="">전체 상태</option>
              <option value="접수">접수</option>
              <option value="조치중">조치중</option>
              <option value="조치완료">조치완료</option>
              <option value="검토중">검토중</option>
              <option value="반려">반려</option>
              <option value="최종완료">최종완료</option>
              <option value="기한초과">기한초과</option>
            </select>

            {/* 담당자 필터 */}
            <select
              value={filterAssignee}
              onChange={(e) => setFilterAssignee(e.target.value)}
              className="bg-slate-50 border border-slate-200 text-slate-700 py-2 px-3 rounded-xl text-xs font-bold outline-none cursor-pointer focus:ring-2 focus:ring-indigo-500/20"
            >
              <option value="">전체 담당자</option>
              {assigneeOptions.map(name => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>

          </div>
        </div>

        {/* --- 세부 정렬 및 기한초과 빠른 토글 영역 --- */}
        <div className="mt-4 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-4">
            
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showOverdueOnly}
                onChange={(e) => setShowOverdueOnly(e.target.checked)}
                className="rounded text-indigo-600 focus:ring-indigo-500 w-3.5 h-3.5"
              />
              <span className="text-xs font-extrabold text-rose-600 flex items-center gap-1">
                <AlertTriangle className="w-3 h-3 text-rose-500" />
                기한초과 건만 보기
              </span>
            </label>

            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={excludeCompleted}
                onChange={(e) => setExcludeCompleted(e.target.checked)}
                className="rounded text-indigo-600 focus:ring-indigo-500 w-3.5 h-3.5"
              />
              <span className="text-xs font-bold text-slate-600">최종완료 건 제외</span>
              <span className="text-[10px] text-slate-400 font-medium ml-1 bg-slate-50 border border-slate-100 px-1 py-0.5 rounded">
                (해제 시 최종완료된 사진 및 항목 조회 가능)
              </span>
            </label>

            {isAdmin && (
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={showDeletedOnly}
                  onChange={(e) => {
                    setShowDeletedOnly(e.target.checked);
                    setSelectedActionIds([]); // 필터 변경 시 일괄 체크 초기화
                  }}
                  className="rounded text-rose-650 focus:ring-rose-500 w-3.5 h-3.5"
                />
                <span className="text-xs font-black text-rose-700 flex items-center gap-1 bg-rose-50 border border-rose-100 px-2 py-0.5 rounded-md">
                  <Trash2 className="w-3 h-3 text-rose-600" />
                  삭제된 항목 보기
                </span>
              </label>
            )}

          </div>

          {/* 정렬 셀렉터 */}
          <div className="flex items-center gap-2.5">
            <span className="text-[11px] font-bold text-slate-400 flex items-center gap-1">
              <ArrowUpDown className="w-3 h-3" />
              정렬 기준
            </span>
            <div className="flex bg-slate-100 p-0.5 rounded-lg border border-slate-200/50">
              <button
                onClick={() => setSortBy('recent')}
                className={`px-2.5 py-1 rounded-md text-[10px] font-black transition-all ${
                  sortBy === 'recent' ? 'bg-white text-indigo-600 shadow-xs' : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                최근등록순
              </button>
              <button
                onClick={() => setSortBy('dueDate')}
                className={`px-2.5 py-1 rounded-md text-[10px] font-black transition-all ${
                  sortBy === 'dueDate' ? 'bg-white text-indigo-600 shadow-xs' : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                조치기한순
              </button>
              <button
                onClick={() => setSortBy('overduePriority')}
                className={`px-2.5 py-1 rounded-md text-[10px] font-black transition-all ${
                  sortBy === 'overduePriority' ? 'bg-white text-indigo-600 shadow-xs' : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                기한초과 우선
              </button>
              <button
                onClick={() => setSortBy('workplace')}
                className={`px-2.5 py-1 rounded-md text-[10px] font-black transition-all ${
                  sortBy === 'workplace' ? 'bg-white text-indigo-600 shadow-xs' : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                사업장순
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* --- 일괄 조작 통제 패널 (선택된 항목이 있을 때만 출현) --- */}
      {isAdmin && selectedActionIds.length > 0 && (
        <div className="bg-rose-50 border border-rose-100 p-4 rounded-2xl flex items-center justify-between shadow-xs mb-4 animate-fade-in" id="bulk-operation-panel">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-rose-600 animate-pulse"></span>
            <span className="text-xs font-bold text-slate-700">
              현재 <strong className="text-rose-700 font-black">{selectedActionIds.length}개</strong>의 개선조치 건이 선택되었습니다.
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setSelectedActionIds([])}
              className="py-1.5 px-3 bg-white hover:bg-slate-100 text-slate-700 font-bold text-xs rounded-xl border border-slate-200 transition-all cursor-pointer"
            >
              선택 취소
            </button>
            <button
              onClick={() => {
                logFunctionCall('ImprovementActionManager.OpenBulkDelete');
                setDeleteTarget('bulk');
                setDeleteReasonInput('');
                setDeleteConfirmInput('');
                setDeleteModalOpen(true);
              }}
              className="py-1.5 px-4 bg-rose-600 hover:bg-rose-700 text-white font-extrabold text-xs rounded-xl shadow-xs transition-all flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              선택 항목 일괄 소프트 삭제
            </button>
          </div>
        </div>
      )}

      {/* --- 목록 뷰 및 테이블 데이터 하이라이터 --- */}
      <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
        {/* 데스크톱 전용 테이블 구조 */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-100">
                {isAdmin && (
                  <th className="py-3 px-3 text-center w-[40px]">
                    <input
                      type="checkbox"
                      checked={filteredActions.length > 0 && selectedActionIds.length === filteredActions.length}
                      onChange={(e) => {
                        logFunctionCall('ImprovementActionManager.handleSelectAllChange', { checked: e.target.checked });
                        if (e.target.checked) {
                          setSelectedActionIds(filteredActions.map(a => a.id));
                        } else {
                          setSelectedActionIds([]);
                        }
                      }}
                      className="rounded text-indigo-600 focus:ring-indigo-500 w-3.5 h-3.5 cursor-pointer"
                    />
                  </th>
                )}
                <th className="py-3 px-4 text-[10px] font-extrabold uppercase text-slate-400 tracking-wider w-[100px]">상태</th>
                <th className="py-3 px-4 text-[10px] font-extrabold uppercase text-slate-400 tracking-wider">사업장 / 분기</th>
                <th className="py-3 px-4 text-[10px] font-extrabold uppercase text-slate-400 tracking-wider">대분류 및 세부 문항</th>
                <th className="py-3 px-4 text-[10px] font-extrabold uppercase text-slate-400 tracking-wider">개선필요사항 (지적의견)</th>
                <th className="py-3 px-4 text-[10px] font-extrabold uppercase text-slate-400 tracking-wider">담당자</th>
                <th className="py-3 px-4 text-[10px] font-extrabold uppercase text-slate-400 tracking-wider w-[110px]">기한 / 잔여일</th>
                <th className="py-3 px-4 text-[10px] font-extrabold uppercase text-slate-400 tracking-wider w-[160px] text-center">동작</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredActions.length === 0 ? (
                <tr>
                  <td colSpan={isAdmin ? 8 : 7} className="py-12 text-center text-slate-400 text-xs font-semibold">
                    <AlertCircle className="w-10 h-10 text-slate-300 mx-auto mb-2" />
                    <div className="text-slate-700 font-bold mb-1">현재 등록된 개선조치 요청사항이 없습니다.</div>
                    <div className="text-slate-400 text-[11px] font-normal">체크리스트에서 현장 개선요구사항이 작성된 문항만 개선조치관리 대상에 표시됩니다.</div>
                  </td>
                </tr>
              ) : (
                filteredActions.map((action) => {
                  const isOverdue = isActionOverdue(action);
                  const badge = getStatusBadgeConfig(action.status, isOverdue);
                  const remaining = calculateRemainingDays(action.dueDate, action.status);

                  return (
                    <tr 
                      key={action.id} 
                      className={`hover:bg-slate-50/70 transition-all ${isOverdue ? 'bg-rose-50/30' : ''}`}
                    >
                      {isAdmin && (
                        <td className="py-3.5 px-3 text-center vertical-align-middle">
                          <input
                            type="checkbox"
                            checked={selectedActionIds.includes(action.id)}
                            onChange={(e) => {
                              logFunctionCall('ImprovementActionManager.handleSelectActionChange', { id: action.id, checked: e.target.checked });
                              if (e.target.checked) {
                                setSelectedActionIds(prev => [...prev, action.id]);
                              } else {
                                setSelectedActionIds(prev => prev.filter(x => x !== action.id));
                              }
                            }}
                            className="rounded text-indigo-600 focus:ring-indigo-500 w-3.5 h-3.5 cursor-pointer"
                          />
                        </td>
                      )}

                      {/* 상태 배치 */}
                      <td className="py-3.5 px-4 vertical-align-middle">
                        <span className={`inline-flex items-center gap-1 py-1 px-2.5 rounded-lg text-[10px] font-black border tracking-wide uppercase ${badge.bg}`}>
                          <badge.icon className="w-3 h-3" />
                          {badge.text}
                        </span>
                      </td>

                      {/* 사업장 / 분기 */}
                      <td className="py-3.5 px-4">
                        <div className="font-extrabold text-slate-900 text-xs">{resolveActionWorkplaceName(action, inspectionMap, scheduleMap)}</div>
                        <div className="text-[10px] text-slate-400 font-bold mt-0.5">{action.quarter}</div>
                      </td>

                      {/* 대분류 / 평가문항 */}
                      <td className="py-3.5 px-4 max-w-[260px]">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[10px] font-black text-indigo-600">{action.division}</span>
                          {action.creationReason === 'normalWithImprovementRequirement' || action.selectedAnswer === '보통' ? (
                            <span className="text-[9px] font-bold px-1.5 py-0.5 bg-amber-50 text-amber-800 border border-amber-200 rounded">
                              보통·개선요구
                            </span>
                          ) : (
                            <span className="text-[9px] font-bold px-1.5 py-0.5 bg-rose-50 text-rose-800 border border-rose-200 rounded">
                              불량 판정
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-600 truncate mt-0.5" title={action.question}>
                          {action.question}
                        </div>
                      </td>

                      {/* 개선필요사항 */}
                      <td className="py-3.5 px-4 max-w-[300px]">
                        <p className="text-xs text-slate-700 font-medium line-clamp-2" title={action.requirement}>
                          {action.requirement}
                        </p>
                      </td>

                      {/* 담당자 */}
                      <td className="py-3.5 px-4 font-bold text-xs text-slate-700">
                        {action.assignee ? (
                          <div className="flex items-center gap-1">
                            <User className="w-3 h-3 text-slate-400" />
                            {action.assignee}
                            {action.department && <span className="text-[10px] text-slate-400 font-normal">({action.department})</span>}
                          </div>
                        ) : (
                          <span className="text-[10px] text-slate-400 font-normal">미지정</span>
                        )}
                      </td>

                      {/* 기한 및 D-Day */}
                      <td className="py-3.5 px-4">
                        {action.dueDate ? (
                          <div>
                            <div className="text-xs font-bold text-slate-800">{action.dueDate}</div>
                            <span className={`inline-block text-[10px] font-black mt-1 py-0.5 px-1.5 rounded-md ${
                              isOverdue 
                                ? 'bg-rose-100 text-rose-700' 
                                : remaining === 'D-Day' 
                                ? 'bg-amber-100 text-amber-700 font-black' 
                                : remaining === '완료'
                                ? 'bg-slate-100 text-slate-500'
                                : 'bg-slate-100 text-indigo-700'
                            }`}>
                              {remaining}
                            </span>
                          </div>
                        ) : (
                          <span className="text-[10px] text-slate-400">-</span>
                        )}
                      </td>

                      {/* 상세보기 및 삭제/복원 조작 */}
                      <td className="py-3.5 px-4 text-center">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            onClick={() => {
                              logFunctionCall('ImprovementActionManager.OpenDetail', { actionId: action.id });
                              setSelectedAction(action);
                            }}
                            className="py-1.5 px-2.5 rounded-lg text-[11px] font-bold bg-slate-100 hover:bg-indigo-600 hover:text-white text-slate-700 shadow-xs border border-slate-200 transition-all flex items-center gap-1"
                          >
                            상세
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>

                          {isAdmin && !showDeletedOnly && (
                            <button
                              onClick={() => {
                                logFunctionCall('ImprovementActionManager.OpenDelete', { actionId: action.id });
                                setDeleteTarget(action);
                                setDeleteReasonInput('');
                                setDeleteConfirmInput('');
                                setDeleteTypeOption('soft');
                                setDeleteModalOpen(true);
                              }}
                              className="py-1.5 px-2.5 rounded-lg text-[11px] font-extrabold bg-rose-50 hover:bg-rose-600 hover:text-white text-rose-700 shadow-xs border border-rose-200 hover:border-rose-600 transition-all flex items-center gap-1"
                              title="삭제"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              삭제
                            </button>
                          )}

                          {isAdmin && showDeletedOnly && (
                            <>
                              <button
                                onClick={() => {
                                  logFunctionCall('ImprovementActionManager.OpenRestore', { actionId: action.id });
                                  setRestoreTarget(action);
                                  setRestoreReasonInput('');
                                  setRestoreModalOpen(true);
                                }}
                                className="py-1.5 px-2.5 rounded-lg text-[11px] font-extrabold bg-indigo-50 hover:bg-indigo-600 hover:text-white text-indigo-700 border border-indigo-200 transition-all flex items-center gap-1"
                                title="복원"
                              >
                                <RefreshCw className="w-3.5 h-3.5" />
                                복원
                              </button>
                              <button
                                onClick={() => {
                                  logFunctionCall('ImprovementActionManager.OpenHardDelete', { actionId: action.id });
                                  setDeleteTarget(action);
                                  setDeleteReasonInput('');
                                  setDeleteConfirmInput('');
                                  setDeleteTypeOption('hard');
                                  setDeleteModalOpen(true);
                                }}
                                className="py-1.5 px-2.5 rounded-lg text-[11px] font-extrabold bg-red-50 hover:bg-red-700 hover:text-white text-red-700 border border-red-200 transition-all flex items-center gap-1"
                                title="영구 삭제"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                완전삭제
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* 모바일 전용 카드형 리스트 구조 */}
        <div className="block md:hidden divide-y divide-slate-100">
          {filteredActions.length === 0 ? (
            <div className="py-12 px-4 text-center text-slate-400 text-xs font-semibold">
              <AlertCircle className="w-10 h-10 text-slate-300 mx-auto mb-2" />
              <div className="text-slate-700 font-bold mb-1">현재 등록된 개선조치 요청사항이 없습니다.</div>
              <div className="text-slate-400 text-[11px] font-normal">체크리스트에서 현장 개선요구사항이 작성된 문항만 개선조치관리 대상에 표시됩니다.</div>
            </div>
          ) : (
            filteredActions.map((action) => {
              const isOverdue = isActionOverdue(action);
              const badge = getStatusBadgeConfig(action.status, isOverdue);
              const remaining = calculateRemainingDays(action.dueDate, action.status);

              return (
                <div 
                  key={action.id} 
                  id={`card-action-${action.id}`}
                  className={`p-4 hover:bg-slate-50/50 transition-colors flex flex-col gap-2.5 text-left ${isOverdue ? 'bg-rose-50/20' : ''}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {isAdmin && (
                        <input
                          type="checkbox"
                          checked={selectedActionIds.includes(action.id)}
                          onChange={(e) => {
                            logFunctionCall('ImprovementActionManager.handleSelectActionChange', { id: action.id, checked: e.target.checked });
                            if (e.target.checked) {
                              setSelectedActionIds(prev => [...prev, action.id]);
                            } else {
                              setSelectedActionIds(prev => prev.filter(x => x !== action.id));
                            }
                          }}
                          className="rounded text-indigo-600 focus:ring-indigo-500 w-4 h-4 cursor-pointer mr-1 shrink-0"
                        />
                      )}
                      <strong className="text-[13px] text-slate-800 font-black truncate">{resolveActionWorkplaceName(action, inspectionMap, scheduleMap)}</strong>
                    </div>
                    <span className={`inline-flex items-center gap-1 py-1 px-2.5 rounded-lg text-[10px] font-black border tracking-wide uppercase shrink-0 ${badge.bg}`}>
                      <badge.icon className="w-3 h-3" />
                      {badge.text}
                    </span>
                  </div>

                  <div className="text-[11px] font-black text-indigo-600 border-t border-slate-50 pt-2">
                    {action.division}
                  </div>
                  
                  <div className="text-xs text-slate-600 font-bold truncate" title={action.question}>
                    {action.question}
                  </div>

                  <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-100 text-xs text-slate-700 font-medium whitespace-pre-wrap leading-relaxed">
                    {action.requirement}
                  </div>

                  <div className="grid grid-cols-2 gap-x-2 gap-y-1.5 text-[11px] text-slate-500 font-medium font-sans">
                    <div>
                      <span className="text-slate-400 mr-1.5">담당자:</span>
                      <span className="text-slate-700 font-bold">
                        {action.assignee ? (
                          `${action.assignee}${action.department ? ` (${action.department})` : ''}`
                        ) : (
                          '미지정'
                        )}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400 mr-1.5">기한/잔여:</span>
                      <span className="text-slate-700 font-bold">
                        {action.dueDate ? (
                          <span>{action.dueDate} ({remaining})</span>
                        ) : (
                          '-'
                        )}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 mt-1">
                    <button
                      type="button"
                      onClick={() => {
                        logFunctionCall('ImprovementActionManager.OpenDetail', { actionId: action.id });
                        setSelectedAction(action);
                      }}
                      className="flex-1 max-w-[100px] h-9 rounded-xl text-[11px] font-bold bg-slate-100 hover:bg-indigo-600 hover:text-white text-slate-700 shadow-xs border border-slate-200 transition-all flex items-center justify-center gap-1 cursor-pointer"
                    >
                      상세
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>

                    {isAdmin && !showDeletedOnly && (
                      <button
                        type="button"
                        onClick={() => {
                          logFunctionCall('ImprovementActionManager.OpenDelete', { actionId: action.id });
                          setDeleteTarget(action);
                          setDeleteReasonInput('');
                          setDeleteConfirmInput('');
                          setDeleteTypeOption('soft');
                          setDeleteModalOpen(true);
                        }}
                        className="flex-1 max-w-[100px] h-9 rounded-xl text-[11px] font-extrabold bg-rose-50 hover:bg-rose-600 hover:text-white text-rose-700 shadow-xs border border-rose-200 hover:border-rose-600 transition-all flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        삭제
                      </button>
                    )}

                    {isAdmin && showDeletedOnly && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            logFunctionCall('ImprovementActionManager.OpenRestore', { actionId: action.id });
                            setRestoreTarget(action);
                            setRestoreReasonInput('');
                            setRestoreModalOpen(true);
                          }}
                          className="flex-1 max-w-[100px] h-9 rounded-xl text-[11px] font-extrabold bg-indigo-50 hover:bg-indigo-600 hover:text-white text-indigo-700 border border-indigo-200 transition-all flex items-center justify-center gap-1 cursor-pointer"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          복원
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            logFunctionCall('ImprovementActionManager.OpenHardDelete', { actionId: action.id });
                            setDeleteTarget(action);
                            setDeleteReasonInput('');
                            setDeleteConfirmInput('');
                            setDeleteTypeOption('hard');
                            setDeleteModalOpen(true);
                          }}
                          className="flex-1 max-w-[100px] h-9 rounded-xl text-[11px] font-extrabold bg-red-50 hover:bg-red-700 hover:text-white text-red-700 border border-red-200 transition-all flex items-center justify-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          완전삭제
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* --- 개선조치 상세 검토 모달 --- */}
      {selectedAction && createPortal(
        <div 
          className="fixed inset-0 z-[9999] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 sm:p-6 animate-fade-in"
          onClick={() => {if(!workflowSavingRef.current) setSelectedAction(null);}}
        >
          <div 
            className="bg-white rounded-3xl w-full max-w-4xl max-h-[calc(100vh-32px)] sm:max-h-[calc(100vh-48px)] shadow-2xl border border-slate-100 overflow-hidden flex flex-col animate-scale-in"
            onClick={(e) => e.stopPropagation()}
          >
            {/* 모달 상단 헤더 */}
            <div className="p-5 border-b border-slate-100 bg-slate-50/50 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-3">
                {(() => {
                  const modalBadge = getStatusBadgeConfig(selectedAction.status, isActionOverdue(selectedAction));
                  return (
                    <span className={`inline-flex items-center gap-1.5 py-1 px-3 rounded-xl text-xs font-black border tracking-wide uppercase ${modalBadge.bg}`}>
                      {React.createElement(modalBadge.icon, { className: 'w-3.5 h-3.5' })}
                      {modalBadge.text}
                    </span>
                  );
                })()}
                <h3 className="text-base md:text-lg font-black text-slate-900">
                  개선조치 종합 조견표
                </h3>
              </div>

              <div className="flex items-center gap-1.5">
                <button type="button" disabled={workflowSaving || isUploadingPhoto} onClick={handleRefreshWorkflowOriginal} title="입력 내용을 보존하며 서버 상태 확인" className="text-xs font-bold text-indigo-700 px-2 py-2 rounded-lg border border-indigo-100 disabled:opacity-50">서버 상태 확인</button>
                <button
                  onClick={handlePrintRequest}
                  className="p-2 text-slate-500 hover:text-indigo-600 hover:bg-slate-100 rounded-xl transition-all cursor-pointer"
                  title="개선요청서 출력"
                >
                  <Printer className="w-5 h-5" />
                </button>
                <button
                  onClick={() => {if(!workflowSavingRef.current) setSelectedAction(null);}}
                  className="p-2 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-xl transition-all cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* 모달 주요 본문 영역 */}
            <div className="p-6 overflow-y-auto flex-1 space-y-6">
                
                {/* 1. 기본 현장 정보 & 지적 사항 */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  
                  {/* 왼쪽: 지적 및 점검 기본사항 */}
                  <div className="space-y-4">
                    <h4 className="text-xs font-black text-slate-400 uppercase tracking-wider flex items-center gap-1">
                      <FileText className="w-3.5 h-3.5" />
                      점검 지적 사항 개요
                    </h4>

                    <div className="bg-slate-50 p-4 rounded-2xl border border-slate-100 space-y-3">
                      <div className="grid grid-cols-2 gap-3 text-xs">
                        <div>
                          <div className="text-[10px] text-slate-400 font-bold">사업장명</div>
                          <div className="font-extrabold text-slate-800">{resolveActionWorkplaceName(selectedAction, inspectionMap, scheduleMap)}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-400 font-bold">점검일자 / 분기</div>
                          <div className="font-extrabold text-slate-800">{selectedAction.inspectionDate} ({selectedAction.quarter})</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-400 font-bold">대분류</div>
                          <div className="font-extrabold text-indigo-700">{selectedAction.division}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-400 font-bold">소분류 / 중분류</div>
                          <div className="font-bold text-slate-700">{selectedAction.subDivision}</div>
                        </div>
                      </div>

                      <div className="pt-2 border-t border-slate-200">
                        <div className="text-[10px] text-slate-400 font-bold">점검 항목명</div>
                        <div className="text-xs font-black text-slate-800 mt-0.5">{selectedAction.question}</div>
                      </div>

                      <div className="p-3 bg-rose-50 rounded-xl border border-rose-100">
                        <div className="text-[10px] text-rose-500 font-black">개선필요사항 (현장 지적의견)</div>
                        <p className="text-xs text-rose-800 font-bold mt-1 whitespace-pre-wrap leading-relaxed">
                          {selectedAction.requirement}
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* 오른쪽: 당초 점검사진 */}
                  <div className="space-y-4">
                    <h4 className="text-xs font-black text-slate-400 uppercase tracking-wider flex items-center gap-1">
                      <ImageIcon className="w-3.5 h-3.5" />
                      점검 당시 현장 사진
                    </h4>

                    <div className="bg-slate-50 rounded-2xl border border-slate-100 p-4 flex flex-col justify-center items-center min-h-[220px]">
                      {(() => {
                        const rawPhotos = (
                          (Array.isArray(selectedAction.inspectionPhotos) && selectedAction.inspectionPhotos.length > 0)
                            ? selectedAction.inspectionPhotos
                            : (Array.isArray(selectedAction.photos) && selectedAction.photos.length > 0)
                              ? selectedAction.photos
                              : (Array.isArray(selectedAction.riskControlPhotos) && selectedAction.riskControlPhotos.length > 0)
                                ? selectedAction.riskControlPhotos
                                : (Array.isArray(selectedAction.evidencePhotos) && selectedAction.evidencePhotos.length > 0)
                                  ? selectedAction.evidencePhotos
                                  : (Array.isArray(selectedAction.originalPhotos) && selectedAction.originalPhotos.length > 0)
                                    ? selectedAction.originalPhotos
                                    : selectedAction.inspectionPhoto
                                      ? [selectedAction.inspectionPhoto]
                                      : []
                        );

                        const filteredPhotos = rawPhotos.filter((p: any) => {
                          if (!p) return false;
                          return hasUsablePhotoSource(p);
                        });

                        const displayPhotosList = filteredPhotos;

                        return displayPhotosList.length > 0 ? (
                          <div className="w-full space-y-2">
                            <div className={`grid ${displayPhotosList.length > 1 ? 'grid-cols-2' : 'grid-cols-1'} gap-2`}>
                              {displayPhotosList.map((photoItem: any, idx: number) => {
                                const photoKey =
                                  (typeof photoItem === 'object' && photoItem
                                    ? photoItem.id || photoItem.photoId || photoItem.driveFileId
                                    : undefined) || `${selectedAction.id || 'item'}_insp_photo_${idx}`;
                                return (
                                  <div 
                                    key={photoKey} 
                                    className="relative aspect-video rounded-xl overflow-hidden border border-slate-200 shadow-xs bg-white cursor-zoom-in group"
                                    onClick={() => setActiveEnlargedPhoto(photoItem)}
                                  >
                                    <PhotoImage
                                      photo={photoItem}
                                      alt={`점검 당시 현장 사진 ${idx + 1}`}
                                      className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-105"
                                      context="ImprovementActionManager.InspectionPhotos"
                                    />
                                    <div className="absolute top-1 left-1 px-1.5 py-0.5 bg-black/50 rounded-md text-[8px] font-bold text-white uppercase">
                                      #{idx + 1}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                            <p className="text-[10px] text-slate-400 font-medium text-center mt-2">클릭 시 고화질로 크게 볼 수 있습니다.</p>
                          </div>
                        ) : (selectedAction.inspectionPhoto && hasUsablePhotoSource(selectedAction.inspectionPhoto)) ? (
                          <div className="w-full text-center cursor-zoom-in" onClick={() => setActiveEnlargedPhoto(selectedAction.inspectionPhoto)}>
                            <PhotoImage
                              photo={selectedAction.inspectionPhoto}
                              alt="당초 점검 지적 사진"
                              className="max-h-[180px] max-w-full rounded-xl border border-slate-200 object-contain mx-auto shadow-xs"
                              context="ImprovementActionManager.SingleInspectionPhoto"
                            />
                            <p className="text-[10px] text-slate-400 font-medium mt-2">점검자(정/부)가 등록한 지적 당시 실태 사진</p>
                          </div>
                        ) : (
                          <div className="text-center text-slate-400 text-xs py-10 font-bold">
                            <ImageIcon className="w-8 h-8 text-slate-300 mx-auto mb-1" />
                            등록된 점검 사진이 없습니다.
                          </div>
                        );
                      })()}
                    </div>
                  </div>

                </div>

                {/* 2. 조치 이행 배정 정보 (관리자: 입력 가능, 일반 유저: 리드온리) */}
                <div className="border-t border-slate-100 pt-6 space-y-4">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-black text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                      <Users className="w-4 h-4 text-indigo-600" />
                      개선조치 이행 담당 지정
                    </h4>
                    {!isAdmin && (
                      <span className="text-[10px] bg-slate-100 text-slate-500 py-0.5 px-2 rounded-md font-bold">읽기 전용</span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-4 gap-4 bg-slate-50 p-4 rounded-2xl border border-slate-100">
                    
                    {/* 담당 부서 */}
                    <div>
                      <label className="block text-[10px] text-slate-500 font-extrabold mb-1">담당 부서</label>
                      <input
                        type="text"
                        placeholder="예: 시설관리팀"
                        value={formDepartment}
                        onChange={(e) => setFormDepartment(e.target.value)}
                        disabled={!isAdmin}
                        className="w-full bg-white border border-slate-200 rounded-xl py-1.5 px-3 text-xs font-bold outline-none disabled:bg-slate-100 disabled:text-slate-500 transition-all focus:border-indigo-500"
                      />
                    </div>

                    {/* 조치 담당자 */}
                    <div>
                      <label className="block text-[10px] text-slate-500 font-extrabold mb-1">조치 담당자</label>
                      <input
                        type="text"
                        placeholder="성명 기입"
                        value={formAssignee}
                        onChange={(e) => setFormAssignee(e.target.value)}
                        disabled={!isAdmin}
                        className="w-full bg-white border border-slate-200 rounded-xl py-1.5 px-3 text-xs font-bold outline-none disabled:bg-slate-100 disabled:text-slate-500 transition-all focus:border-indigo-500"
                      />
                    </div>

                    {/* 조치 기한 */}
                    <div>
                      <label className="block text-[10px] text-slate-500 font-extrabold mb-1">조치 기한 (필수)</label>
                      <input
                        type="date"
                        value={formDueDate}
                        onChange={(e) => setFormDueDate(e.target.value)}
                        disabled={!isAdmin}
                        className="w-full bg-white border border-slate-200 rounded-xl py-1.5 px-3 text-xs font-extrabold outline-none disabled:bg-slate-100 disabled:text-slate-500 transition-all focus:border-indigo-500"
                      />
                    </div>

                    {/* 비고 */}
                    <div>
                      <label className="block text-[10px] text-slate-500 font-extrabold mb-1">지정 비고 (요청사항)</label>
                      <input
                        type="text"
                        placeholder="전달사항 기입"
                        value={formRemarks}
                        onChange={(e) => setFormRemarks(e.target.value)}
                        disabled={!isAdmin}
                        className="w-full bg-white border border-slate-200 rounded-xl py-1.5 px-3 text-xs font-bold outline-none disabled:bg-slate-100 disabled:text-slate-500 transition-all focus:border-indigo-500"
                      />
                    </div>

                  </div>

                  {/* 관리자: 담당자 배정 실행 버튼 */}
                  {isAdmin && (
                    <div className="flex justify-end">
                      <button
                        onClick={handleAssignAssignee}
                        className="py-1.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold text-xs rounded-xl shadow-xs transition-all flex items-center gap-1"
                      >
                        <Check className="w-3.5 h-3.5" />
                        담당자 및 기한 지정 완료
                      </button>
                    </div>
                  )}
                </div>

                {/* 3. 조치이행 내역 등록 (조치 담당자 또는 어드민) */}
                <div className="border-t border-slate-100 pt-6 space-y-4">
                  <h4 className="text-xs font-black text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                    <Wrench className="w-4 h-4 text-indigo-600" />
                    현장 실제 개선조치 내역 등록
                  </h4>

                  <div className="space-y-4 bg-slate-50 p-5 rounded-2xl border border-slate-100">
                    
                    {/* 조치 내용 */}
                    <div>
                      <label className="block text-[10px] text-slate-500 font-extrabold mb-1">개선조치 상세 수행내용 (필수)</label>
                      <textarea
                        rows={3}
                        placeholder="현장에서 실행한 구체적인 위험요소 개선 조치 행위를 입력해주세요."
                        value={formActionContent}
                        onChange={(e) => setFormActionContent(e.target.value)}
                        className="w-full bg-white border border-slate-200 rounded-xl py-2 px-3 text-xs font-medium outline-none transition-all focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                      />
                      <VoiceInputButton
                        value={formActionContent}
                        onChange={setFormActionContent}
                        sessionId={`imp_${selectedAction?.id || 'temp'}_actionContent`}
                        inspectionId={selectedAction?.inspectionId}
                        itemId={selectedAction?.itemId}
                        disabled={isActionCompleted(selectedAction)}
                      />
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {/* 조치 완료일 */}
                      <div>
                        <label className="block text-[10px] text-slate-500 font-extrabold mb-1">조치 완료일자</label>
                        <input
                          type="date"
                          value={formActionCompletedDate}
                          onChange={(e) => setFormActionCompletedDate(e.target.value)}
                          className="w-full bg-white border border-slate-200 rounded-xl py-1.5 px-3 text-xs font-extrabold outline-none"
                        />
                      </div>

                      {/* 조치자 */}
                      <div>
                        <label className="block text-[10px] text-slate-500 font-extrabold mb-1">조치 이행자명</label>
                        <input
                          type="text"
                          placeholder="성명 기입"
                          value={formActionUser}
                          onChange={(e) => setFormActionUser(e.target.value)}
                          className="w-full bg-white border border-slate-200 rounded-xl py-1.5 px-3 text-xs font-bold outline-none"
                        />
                      </div>
                    </div>

                    {/* 조치 완료 증빙 사진 등록 (여러 장 가능) */}
                    <div>
                      <span className="block text-[10px] text-slate-500 font-extrabold mb-1.5">조치 완료 사진·PDF 증빙 첨부 (다중 등록 가능)</span>
                      
                      <div className="flex flex-wrap gap-3 items-center">
                        
                        {/* 다중 사진 미리보기 카드 */}
                        {formActionPhotos.map((photo, index) => {
                          const photoKey = getActionPhotoKey(photo) || `${index}`;
                          return (
                            <div key={photoKey} className="relative w-24 h-24 rounded-xl overflow-hidden border border-slate-200 shadow-xs bg-white flex items-center justify-center cursor-zoom-in group">
                              <PhotoImage 
                                photo={photo} 
                                alt={`조치완료 증빙 ${index}`} 
                                onClick={() => setActiveEnlargedPhoto(photo)}
                                className="w-full h-full object-cover transition-transform duration-200 hover:scale-105" 
                              />
                              <button
                                onClick={() => handleRemovePhoto(index)}
                                className="absolute top-1 right-1 p-1 rounded-full bg-red-600/90 text-white hover:bg-red-700 transition-all opacity-100 md:opacity-0 group-hover:opacity-100 z-10"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </div>
                          );
                        })}

                        {/* 신규 사진 업로드 트리거 */}
                        <button
                          type="button"
                          disabled={isUploadingPhoto}
                          onClick={() => fileInputRef.current?.click()}
                          className={`w-24 h-24 rounded-xl border-2 border-dashed flex flex-col items-center justify-center gap-1 transition-all cursor-pointer ${
                            isUploadingPhoto 
                              ? 'border-indigo-300 bg-indigo-50/20 text-indigo-400 cursor-wait' 
                              : 'border-slate-300 hover:border-indigo-500 hover:bg-indigo-50/50 text-slate-400 hover:text-indigo-600'
                          }`}
                        >
                          {isUploadingPhoto ? (
                            <>
                              <RefreshCw className="w-5 h-5 animate-spin text-indigo-500" />
                              <span className="text-[9px] font-black text-indigo-600">업로드 중...</span>
                            </>
                          ) : (
                            <>
                              <Upload className="w-5 h-5" />
                              <span className="text-[9px] font-bold">사진·PDF 추가</span>
                            </>
                          )}
                        </button>
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept={EVIDENCE_ACCEPT}
                          multiple
                          onChange={handlePhotoUpload}
                          className="hidden"
                        />

                      </div>
                    </div>

                  </div>

                  {/* 조치완료 승인요청 등록 단추 */}
                  <div className="flex justify-end">
                    <button
                      onClick={handleSubmitActionContent}
                        disabled={workflowSaving || isUploadingPhoto}
                      className="py-2 px-5 bg-purple-600 hover:bg-purple-700 text-white font-extrabold text-xs rounded-xl shadow-md transition-all flex items-center gap-1.5"
                    >
                      <Check className="w-4 h-4" />
                      {workflowSaving ? '서버 저장 확인 중…' : '개선조치 완료 상신등록 (검토 요청)'}
                    </button>
                  </div>
                </div>

                {/* 4. 안전보건 관리자 및 검토자 승인/반려 판정 (Admin 또는 상급자 권한) */}
                <div className="border-t border-slate-100 pt-6 space-y-4">
                  <h4 className="text-xs font-black text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    안전보건부서 검토결과 통보 및 종결
                  </h4>

                  <div className="space-y-4 bg-slate-50 p-5 rounded-2xl border border-slate-100">
                    
                    {/* 검토 및 반려 의견 */}
                    <div>
                      <label className="block text-[10px] text-slate-500 font-extrabold mb-1">
                        안전보건담당 검토의견 또는 반려사유 (반려 시 필수 기입)
                      </label>
                      <textarea
                        rows={2}
                        placeholder="이행 적합성 검토 의견 또는 미흡에 따른 반려 사유를 기술해주세요."
                        value={formReviewComment}
                        onChange={(e) => setFormReviewComment(e.target.value)}
                        disabled={!isAdmin}
                        className="w-full bg-white border border-slate-200 rounded-xl py-2 px-3 text-xs font-medium outline-none transition-all focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 disabled:bg-slate-100 disabled:text-slate-500"
                      />
                      <VoiceInputButton
                        value={formReviewComment}
                        onChange={setFormReviewComment}
                        sessionId={`imp_${selectedAction?.id || 'temp'}_reviewComment`}
                        inspectionId={selectedAction?.inspectionId}
                        itemId={selectedAction?.itemId}
                        disabled={!isAdmin || isActionCompleted(selectedAction)}
                      />
                    </div>

                    {/* 검토 최종완료일 / 검토자 메타데이터 안내 */}
                    {selectedAction.finalCompletedDate && (
                      <div className="text-[11px] text-slate-400 font-medium">
                        최종 종결 검토자: <strong className="text-slate-700">{selectedAction.reviewer}</strong> | 종결종료일: <strong className="text-slate-700">{selectedAction.finalCompletedDate}</strong>
                      </div>
                    )}

                  </div>

                  {/* 관리자 승인/반려 전용 상호작용 액션 */}
                  {isAdmin && (
                    <div className="flex justify-end gap-2">
                      <button
                        onClick={handleRejectAction}
                        disabled={workflowSaving || isUploadingPhoto}
                        className="py-2 px-5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-extrabold text-xs rounded-xl transition-all flex items-center gap-1"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        조치 보완 필요 (반려 회송)
                      </button>

                      <button
                        onClick={handleApproveAction}
                        disabled={workflowSaving || isUploadingPhoto}
                        className="py-2 px-6 bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs rounded-xl shadow-md transition-all flex items-center gap-1.5"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        개선 조치 이행 승인 (최종종결)
                      </button>
                    </div>
                  )}
                </div>

              </div>

              {/* 모달 하단 푸터 바 */}
              <div className="p-4 bg-slate-50 border-t border-slate-100 text-right flex justify-between items-center">
                <div className="flex items-center gap-4">
                  {selectedAction.inspectionId && onNavigateToInspection && (
                    <button
                      onClick={() => {
                        logFunctionCall('ImprovementActionManager.NavigateToParent', { inspectionId: selectedAction.inspectionId });
                        onNavigateToInspection(selectedAction.inspectionId);
                        setSelectedAction(null);
                      }}
                      className="text-indigo-600 hover:text-indigo-800 text-xs font-black flex items-center gap-1 transition-all"
                    >
                      <FileText className="w-4 h-4" />
                      {selectedAction.sourceType === 'monthlyChecklist' ? '관련 월별점검표 원본 조회하기' : '관련 현장점검기록 원본 조회하기'}
                    </button>
                  )}

                  {isAdmin && (
                    <div className="flex items-center gap-2">
                      {selectedAction.isDeleted ? (
                        <>
                          <button
                            onClick={() => {
                              logFunctionCall('ImprovementActionManager.DetailRestore', { actionId: selectedAction.id });
                              setRestoreTarget(selectedAction);
                              setRestoreReasonInput('');
                              setRestoreModalOpen(true);
                            }}
                            className="py-1.5 px-3 bg-indigo-50 hover:bg-indigo-600 hover:text-white text-indigo-700 text-xs font-black border border-indigo-200 rounded-xl transition-all flex items-center gap-1 cursor-pointer"
                          >
                            <RefreshCw className="w-3.5 h-3.5 animate-spin-slow" />
                            삭제 취소 (복원)
                          </button>
                          <button
                            onClick={() => {
                              logFunctionCall('ImprovementActionManager.DetailHardDelete', { actionId: selectedAction.id });
                              setDeleteTarget(selectedAction);
                              setDeleteReasonInput('');
                              setDeleteConfirmInput('');
                              setDeleteTypeOption('hard');
                              setDeleteModalOpen(true);
                            }}
                            className="py-1.5 px-3 bg-red-100 hover:bg-red-700 hover:text-white text-red-750 text-xs font-black border border-red-200 rounded-xl transition-all flex items-center gap-1 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            데이터 영구 소멸 (완전삭제)
                          </button>
                        </>
                      ) : (
                        <button
                          onClick={() => {
                            logFunctionCall('ImprovementActionManager.DetailDelete', { actionId: selectedAction.id });
                            setDeleteTarget(selectedAction);
                            setDeleteReasonInput('');
                            setDeleteConfirmInput('');
                            setDeleteTypeOption('soft');
                            setDeleteModalOpen(true);
                          }}
                          className="py-1.5 px-3 bg-rose-50 hover:bg-rose-600 hover:text-white text-rose-700 text-xs font-black border border-rose-200 rounded-xl transition-all flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          이 문서 삭제
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <button
                  onClick={() => {if(!workflowSavingRef.current) setSelectedAction(null);}}
                  className="py-1.5 px-4 bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold text-xs rounded-xl transition-all cursor-pointer"
                >
                  닫기
                </button>
              </div>

            </div>
          </div>,
          document.body
        )}

      {/* --- 1. 개선조치 문서 삭제 확인 모달 --- */}
      {deleteModalOpen && createPortal(
        <div 
          className="fixed inset-0 z-[9999] bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4 sm:p-6 animate-fade-in"
          onClick={() => {
            setDeleteModalOpen(false);
            setDeleteTarget(null);
          }}
        >
          <div 
            className="bg-white rounded-3xl w-full max-w-lg max-h-[calc(100vh-32px)] sm:max-h-[calc(100vh-48px)] shadow-2xl border border-slate-100 overflow-hidden flex flex-col animate-scale-in"
            onClick={(e) => e.stopPropagation()}
            id="delete-confirmation-modal"
          >
            {/* 모달 헤더 */}
            <div className="p-5 bg-rose-50 border-b border-rose-100 flex items-center gap-3 shrink-0">
              <div className="p-2 bg-rose-100 rounded-2xl text-rose-600">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-sm font-black text-rose-900">안전 개선조치 문서 삭제 승인 검토</h3>
                <p className="text-[10px] text-rose-600 font-bold mt-0.5">본 작업은 안전 감사 이력 보존 정책의 제한적 승인을 받습니다.</p>
              </div>
            </div>

            {/* 모달 바디 */}
            <div className="p-6 space-y-4 text-left overflow-y-auto flex-1">
              {/* 대상 정보 요약 */}
              <div className="bg-slate-50 p-3.5 rounded-2xl border border-slate-100 space-y-2">
                <span className="text-[10px] text-slate-400 font-extrabold uppercase tracking-wider block">삭제 심의 대상</span>
                {deleteTarget === 'bulk' ? (
                  <div className="text-xs font-extrabold text-slate-800">
                    [일괄 소프트 삭제] 선택한 <span className="text-rose-600">{selectedActionIds.length}건</span>의 안전 개선조치 전체
                  </div>
                ) : (
                  deleteTarget && (
                    <div className="space-y-1">
                      <div className="text-xs font-extrabold text-slate-950">{resolveActionWorkplaceName(deleteTarget, inspectionMap, scheduleMap)} ({deleteTarget.quarter})</div>
                      <div className="text-[11px] text-slate-500 font-medium line-clamp-2">{deleteTarget.question}</div>
                    </div>
                  )
                )}
              </div>

              {/* 삭제 형식 선택 (단건일 때만 노출) */}
              {deleteTarget !== 'bulk' && deleteTarget && (
                <div className="space-y-2">
                  <label className="block text-[10px] text-slate-400 font-extrabold uppercase tracking-wider">삭제 정책 구분</label>
                  <div className="grid grid-cols-1 gap-2">
                    {/* 소프트 삭제 옵션 (이미 소프트삭제된 상태인 경우 선택 불가) */}
                    <label className={`flex items-start gap-2.5 p-3 rounded-2xl border transition-all cursor-pointer select-none ${
                      deleteTypeOption === 'soft' 
                        ? 'bg-indigo-50/50 border-indigo-200 text-indigo-950 font-extrabold' 
                        : 'bg-white border-slate-200 text-slate-500 hover:bg-slate-50'
                    } ${deleteTarget.isDeleted ? 'opacity-50 cursor-not-allowed' : ''}`}>
                      <input
                        type="radio"
                        name="deleteType"
                        value="soft"
                        checked={deleteTypeOption === 'soft'}
                        disabled={deleteTarget.isDeleted === true}
                        onChange={() => setDeleteTypeOption('soft')}
                        className="mt-0.5 text-indigo-600 focus:ring-indigo-500"
                      />
                      <div className="text-xs">
                        <div>소프트 삭제 (임시 보존 권장)</div>
                        <p className="text-[10px] text-slate-400 font-normal mt-0.5">휴지통 필터로 보존되며, 현장 원본 데이터 무결성이 완전 보장됩니다. 상시 복구 가능.</p>
                      </div>
                    </label>

                    {/* 하드 삭제 옵션 */}
                    <label className={`flex items-start gap-2.5 p-3 rounded-2xl border transition-all cursor-pointer select-none ${
                      deleteTypeOption === 'hard' 
                        ? 'bg-rose-50/50 border-rose-200 text-rose-950 font-extrabold' 
                        : 'bg-white border-slate-200 text-slate-500 hover:bg-slate-50'
                    }`}>
                      <input
                        type="radio"
                        name="deleteType"
                        value="hard"
                        checked={deleteTypeOption === 'hard'}
                        onChange={() => setDeleteTypeOption('hard')}
                        className="mt-0.5 text-rose-600 focus:ring-rose-500"
                      />
                      <div className="text-xs">
                        <div className="text-rose-900 flex items-center gap-1">
                          데이터 영구 영멸 (완전 삭제)
                          <span className="text-[9px] bg-rose-100 text-rose-700 font-black px-1 rounded">경고</span>
                        </div>
                        <p className="text-[10px] text-slate-400 font-normal mt-0.5">클라우드 데이터베이스에서 완전히 삭제되며, 복구 및 환원이 원천적으로 불가능합니다.</p>
                      </div>
                    </label>
                  </div>
                </div>
              )}

              {/* 삭제 사유 입력 */}
              <div className="space-y-1.5">
                <label className="block text-[10px] text-slate-500 font-extrabold">정당한 삭제 심의 사유 기입 (필수)</label>
                <textarea
                  rows={2.5}
                  value={deleteReasonInput}
                  onChange={(e) => setDeleteReasonInput(e.target.value)}
                  placeholder="감사 및 기록 정리를 위해 해당 문서를 삭제 처리하는 명확한 사유를 5자 이상 적어주십시오."
                  className="w-full bg-slate-50 border border-slate-200 rounded-2xl py-2 px-3 text-xs font-medium outline-none transition-all focus:bg-white focus:ring-2 focus:ring-rose-500/10 focus:border-rose-400"
                />
              </div>

              {/* 확약 문자 대조 */}
              <div className="space-y-2 pt-1">
                <div className="bg-rose-50 p-3 rounded-xl border border-rose-100">
                  <span className="block text-[10px] text-rose-700 font-extrabold">의도하지 않은 삭제 방지 확약 동의</span>
                  <p className="text-[10px] text-rose-600 mt-0.5">
                    오기입 방지를 위해 아래 문구를 띄어쓰기 포함하여 정확히 수동 기입해 주십시오:
                    <strong className="block text-rose-800 font-black mt-1 bg-white border border-rose-200 py-1 px-2.5 rounded text-xs text-center select-none">
                      {deleteTarget === 'bulk' ? '선택한 개선조치를 삭제합니다' : '이 개선조치를 삭제합니다'}
                    </strong>
                  </p>
                </div>
                <input
                  type="text"
                  value={deleteConfirmInput}
                  onChange={(e) => setDeleteConfirmInput(e.target.value)}
                  placeholder="위의 확약 동의 문구를 수동 타이핑하십시오."
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl py-2 px-3 text-xs font-bold outline-none transition-all focus:bg-white focus:ring-2 focus:ring-rose-500/10 focus:border-rose-400 text-center"
                />
              </div>
            </div>

            {/* 모달 푸터 */}
            <div className="p-4 bg-slate-50 border-t border-slate-100 flex justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setDeleteModalOpen(false);
                  setDeleteTarget(null);
                }}
                disabled={isDeleting}
                className="py-2 px-4 bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold text-xs rounded-xl transition-all cursor-pointer disabled:opacity-50"
              >
                취소
              </button>
              <button
                type="button"
                onClick={handleDeleteConfirm}
                disabled={isDeleting || !deleteReasonInput.trim() || !deleteConfirmInput.trim()}
                className="py-2 px-5 bg-rose-600 hover:bg-rose-700 text-white font-extrabold text-xs rounded-xl shadow-xs transition-all flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {isDeleting ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    삭제 진행 중...
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    삭제 최종 승인
                  </>
                )}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* --- 2. 개선조치 문서 복원 확인 모달 --- */}
      {restoreModalOpen && createPortal(
        <div 
          className="fixed inset-0 z-[9999] bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4 sm:p-6 animate-fade-in"
          onClick={() => {
            setRestoreModalOpen(false);
            setRestoreTarget(null);
          }}
        >
          <div 
            className="bg-white rounded-3xl w-full max-w-md max-h-[calc(100vh-32px)] sm:max-h-[calc(100vh-48px)] shadow-2xl border border-slate-100 overflow-hidden flex flex-col animate-scale-in"
            onClick={(e) => e.stopPropagation()}
            id="restore-confirmation-modal"
          >
            {/* 모달 헤더 */}
            <div className="p-5 bg-indigo-50 border-b border-indigo-100 flex items-center gap-3 shrink-0">
              <div className="p-2 bg-indigo-100 rounded-2xl text-indigo-600">
                <RefreshCw className="w-6 h-6 animate-spin-slow" />
              </div>
              <div>
                <h3 className="text-sm font-black text-indigo-900">안전 개선조치 문서 원상복구 및 환원 승인</h3>
                <p className="text-[10px] text-indigo-600 font-bold mt-0.5">임시 보존 상태였던 문서를 정식 조치관리 상태로 환원 조치합니다.</p>
              </div>
            </div>

            {/* 모달 바디 */}
            <div className="p-6 space-y-4 text-left overflow-y-auto flex-1">
              {/* 대상 정보 요약 */}
              <div className="bg-slate-50 p-3.5 rounded-2xl border border-slate-100 space-y-1.5">
                <span className="text-[10px] text-slate-400 font-extrabold uppercase tracking-wider block">복구 및 조치 환원 대상</span>
                {restoreTarget && (
                  <div>
                    <div className="text-xs font-extrabold text-slate-950">{resolveActionWorkplaceName(restoreTarget, inspectionMap, scheduleMap)} ({restoreTarget.quarter})</div>
                    <p className="text-[11px] text-slate-500 font-medium line-clamp-2 mt-1">{restoreTarget.question}</p>
                  </div>
                )}
              </div>

              {/* 복원 사유 입력 */}
              <div className="space-y-1.5">
                <label className="block text-[10px] text-slate-500 font-extrabold">현업 복원 및 환원 사유 기입 (필수)</label>
                <textarea
                  rows={3}
                  value={restoreReasonInput}
                  onChange={(e) => setRestoreReasonInput(e.target.value)}
                  placeholder="안전 점검 데이터의 명확한 복원 및 재활성화 사유를 기입해 주십시오."
                  className="w-full bg-slate-50 border border-slate-200 rounded-2xl py-2 px-3 text-xs font-medium outline-none transition-all focus:bg-white focus:ring-2 focus:ring-indigo-500/10 focus:border-indigo-400"
                />
              </div>
            </div>

            {/* 모달 푸터 */}
            <div className="p-4 bg-slate-50 border-t border-slate-100 flex justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setRestoreModalOpen(false);
                  setRestoreTarget(null);
                }}
                disabled={isRestoring}
                className="py-2 px-4 bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold text-xs rounded-xl transition-all cursor-pointer disabled:opacity-50"
              >
                취소
              </button>
              <button
                type="button"
                onClick={handleRestoreConfirm}
                disabled={isRestoring || !restoreReasonInput.trim()}
                className="py-2 px-5 bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold text-xs rounded-xl shadow-xs transition-all flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {isRestoring ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    복원 진행 중...
                  </>
                ) : (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    복원 환원 완료
                  </>
                )}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* 이미지 고화질 전면 돋보기 모달 팝업 */}
      {activeEnlargedPhoto && createPortal(
        <div 
          className="fixed inset-0 z-[99999] bg-black/90 backdrop-blur-xs flex items-center justify-center p-4 cursor-zoom-out animate-fade-in"
          onClick={() => setActiveEnlargedPhoto(null)}
        >
          <div className="relative max-w-4xl max-h-[90vh] flex flex-col items-center">
            <button
              onClick={() => setActiveEnlargedPhoto(null)}
              className="absolute -top-12 right-0 p-2 text-white/80 hover:text-white transition-colors bg-white/10 hover:bg-white/20 rounded-full cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
            <PhotoImage 
              photo={activeEnlargedPhoto} 
              alt="Enlarged Visual" 
              className="max-w-full max-h-[80vh] object-contain rounded-2xl shadow-2xl"
              onClick={(e: any) => e.stopPropagation()}
            />
          </div>
        </div>,
        document.body
      )}

    </div>
  );
}
