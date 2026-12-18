/**
 * @file LegalComplianceTab.tsx
 * @description 법정검사·교육 만료관리 핵심 사용자 인터페이스 컴포넌트입니다.
 *             사업장의 안전검사 대상설비 및 소속 임직원의 법정 선임교육 수료일자를 추적하고,
 *             만료 알림 계산, 월간 일정 캘린더 매핑, 성적서/수료증 첨부 및 이력조회 기능을 입체적으로 지원합니다.
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { 
  Calendar, Shield, AlertTriangle, CheckCircle, Clock, Plus, Edit, Trash2, 
  Download, Upload, History, FileText, Check, X, Search, Building, RefreshCw,
  FileCheck, FileWarning, HelpCircle, ChevronLeft, ChevronRight
} from 'lucide-react';
import { Firestore } from 'firebase/firestore';
import { logFunctionCall, logEvent } from '../utils/logger';
import { 
  LegalInspectionAsset, 
  LegalTrainingRecord, 
  InspectionHistory, 
  TrainingHistory, 
  CurrentUser,
  Workplace,
  LegalDocumentAttachment
} from '../types';
import { 
  getLocalAssets, 
  saveAsset, 
  getLocalTrainings, 
  saveTraining, 
  getLocalInspectionHistories, 
  getLocalTrainingHistories,
  runDataMigration,
  softDeleteRecord,
  completeInspection,
  completeTraining,
  loadLegalAssetsBySite,
  loadLegalTrainingsBySite,
  loadInspectionHistoriesBySite,
  loadTrainingHistoriesBySite,
  syncLocalCacheToCloud
} from '../utils/legalSync';
import { calculateNextDate, calculateExpiryStatus, getKSTTodayString, formatKSTDate } from '../utils/legalUtils';
import { 
  getLegalStatusMeta, 
  getLegalStatusGroup, 
  LEGAL_STATUS_PATCH_VERSION 
} from '../config/legalConfig';

interface LegalComplianceTabProps {
  selectedWpId: string;
  currentWorkplace: Workplace;
  currentUser: CurrentUser | null;
  db: Firestore;
}

/**
 * 법정검사 및 교육 만료관리를 담당하는 탭 패널 컴포넌트입니다.
 * 
 * @param {LegalComplianceTabProps} props - 사업장 식별 정보 및 Firestore 커넥션 구조체
 * @returns {React.JSX.Element} 고밀도 법정 점검·교육 관리 터미널 UI
 */
export default function LegalComplianceTab({
  selectedWpId,
  currentWorkplace,
  currentUser,
  db
}: LegalComplianceTabProps): React.JSX.Element {
  logFunctionCall('LegalComplianceTab.Render', { selectedWpId, siteName: currentWorkplace.name });

  // --- UI 상태 관리 ---
  const [activeSubView, setActiveSubView] = useState<'register' | 'calendar'>('register');
  const [activeTab, setActiveTab] = useState<'asset' | 'training'>('asset');
  const [statusFilter, setStatusFilter] = useState<'all' | 'safe' | 'warning' | 'expired'>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // 실시간 메모리 데이터 세트
  const [assets, setAssets] = useState<LegalInspectionAsset[]>([]);
  const [trainings, setTrainings] = useState<LegalTrainingRecord[]>([]);
  const [inspHistories, setInspHistories] = useState<InspectionHistory[]>([]);
  const [trainHistories, setTrainHistories] = useState<TrainingHistory[]>([]);

  // 클라우드 동기화 및 전송 상태 추가
  const [isLoading, setIsLoading] = useState(false);
  const [isCloudSynced, setIsCloudSynced] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // 모달 제어 상태
  const [isAssetModalOpen, setIsAssetModalOpen] = useState(false);
  const [isTrainingModalOpen, setIsTrainingModalOpen] = useState(false);
  const [isCompletionModalOpen, setIsCompletionModalOpen] = useState(false);
  const [isHistoryModalOpen, setIsHistoryModalOpen] = useState(false);

  // 선택 대상 레코드 버퍼
  const [selectedAsset, setSelectedAsset] = useState<LegalInspectionAsset | null>(null);
  const [selectedTraining, setSelectedTraining] = useState<LegalTrainingRecord | null>(null);
  const [completionTarget, setCompletionTarget] = useState<{ type: 'asset' | 'training'; id: string } | null>(null);
  const [historyTarget, setHistoryTarget] = useState<{ type: 'asset' | 'training'; id: string; name: string } | null>(null);

  // --- 신규/수정 에셋 폼 버퍼 ---
  const [assetForm, setAssetForm] = useState({
    equipmentCategory: '안전검사 대상 기계·기구',
    equipmentName: '',
    equipmentNumber: '',
    installationLocation: '',
    inspectionType: '정기 안전검사',
    nextInspectionDate: '',
    inspectionCycleValue: 2,
    inspectionCycleUnit: 'year' as 'year' | 'month',
    remarks: ''
  });

  // --- 신규/수정 교육 폼 버퍼 ---
  const [trainingForm, setTrainingForm] = useState({
    trainingType: '안전보건총괄책임자',
    trainingName: '안전보건총괄책임자 교육',
    targetName: '',
    completionDate: '',
    nextTrainingDate: '',
    trainingCycleValue: 1,
    trainingCycleUnit: 'year' as 'year' | 'month',
    remarks: ''
  });

  // --- 완료 이행(실적) 등록 폼 버퍼 ---
  const [completionForm, setCompletionForm] = useState({
    completionDate: getKSTTodayString(),
    agency: '',
    result: 'pass' as 'pass' | 'conditional' | 'fail' | 'pending',
    hours: 8,
    certificateNumber: '',
    remarks: '',
    attachments: [] as LegalDocumentAttachment[]
  });

  // --- 캘린더 전용 상태 ---
  const [calendarDate, setCalendarDate] = useState(new Date());

  useEffect(() => {
    console.info(
      "[LEGAL_STATUS_PATCH_ACTIVE]",
      LEGAL_STATUS_PATCH_VERSION
    );
  }, []);

  // --- 에러 메세지 한글 변환기 ---
  const getFriendlyErrorMessage = (error: any): string => {
    if (error?.message === 'LEGAL_FIREBASE_AUTH_REQUIRED') {
      return '원격 저장을 위해서 Firebase에 유효한 사용자로 로그인해야 합니다. (익명 로그인 혹은 비로그인 상태로는 클라우드 저장이 불가능합니다)';
    }
    if (error?.code === 'permission-denied' || error?.message?.includes('permission-denied') || error?.message?.includes('Permission Denied')) {
      return '이 사업장의 법정관리 데이터를 읽거나 쓸 권한이 부재합니다. 현재 귀하의 소속 사업장 정보 또는 관리자 직인을 점검해 주세요.';
    }
    if (error?.message?.includes('timeout') || error?.message?.includes('Timeout')) {
      return '네트워크 통신 시간 초과(Timeout)가 발생했습니다. 잠시 후 재시도 바랍니다.';
    }
    return error?.message || '알 수 없는 서버 혹은 클라우드 오류가 유발되었습니다.';
  };

  // --- 1. 초기 데이터 하이드레이션 및 로컬 동기화 ---
  const loadAllDataFromRemote = async () => {
    logFunctionCall('LegalComplianceTab.loadAllDataFromRemote', { selectedWpId });
    setIsLoading(true);
    setSyncError(null);
    try {
      const [
        remoteAssets,
        remoteTrainings,
        remoteInspectionHistories,
        remoteTrainingHistories
      ] = await Promise.all([
        loadLegalAssetsBySite(db, selectedWpId),
        loadLegalTrainingsBySite(db, selectedWpId),
        loadInspectionHistoriesBySite(db, selectedWpId),
        loadTrainingHistoriesBySite(db, selectedWpId)
      ]);

      setAssets(remoteAssets);
      setTrainings(remoteTrainings);
      setInspHistories(remoteInspectionHistories);
      setTrainHistories(remoteTrainingHistories);

      // 로컬 스토리지 캐시 반영
      const getLocalRaw = (key: string): any[] => {
        try {
          const stored = localStorage.getItem(key);
          return stored ? JSON.parse(stored) : [];
        } catch {
          return [];
        }
      };

      localStorage.setItem('safety_guardians_legal_inspection_assets', JSON.stringify([
        ...getLocalRaw('safety_guardians_legal_inspection_assets').filter((a: any) => a.siteId !== selectedWpId),
        ...remoteAssets
      ]));

      localStorage.setItem('safety_guardians_legal_training_records', JSON.stringify([
        ...getLocalRaw('safety_guardians_legal_training_records').filter((t: any) => t.siteId !== selectedWpId),
        ...remoteTrainings
      ]));

      localStorage.setItem('safety_guardians_legal_inspection_histories', JSON.stringify([
        ...getLocalRaw('safety_guardians_legal_inspection_histories').filter((h: any) => h.siteId !== selectedWpId),
        ...remoteInspectionHistories
      ]));

      localStorage.setItem('safety_guardians_legal_training_histories', JSON.stringify([
        ...getLocalRaw('safety_guardians_legal_training_histories').filter((h: any) => h.siteId !== selectedWpId),
        ...remoteTrainingHistories
      ]));

      setIsCloudSynced(true);
    } catch (error: any) {
      console.error("[LEGAL_REMOTE_LOAD_FAILED]", error);
      setIsCloudSynced(false);
      
      let errMsg = "클라우드 통신 실패";
      if (error?.code === 'permission-denied') {
        errMsg = "권한 부족";
      } else if (error?.message?.includes("timeout") || error?.message?.includes("Timeout")) {
        errMsg = "시간 초과";
      }
      setSyncError(errMsg);

      // 리모트 실패 시 로컬 캐시 포백 로딩 실행
      loadLocalFallback();
    } finally {
      setIsLoading(false);
    }
  };

  const loadLocalFallback = () => {
    logFunctionCall('LegalComplianceTab.loadLocalFallback');
    const localAssets = getLocalAssets().filter(a => a.siteId === selectedWpId);
    const localTrainings = getLocalTrainings().filter(t => t.siteId === selectedWpId);
    const localInspHist = getLocalInspectionHistories().filter(h => h.siteId === selectedWpId);
    const localTrainHist = getLocalTrainingHistories().filter(h => h.siteId === selectedWpId);

    setAssets(localAssets);
    setTrainings(localTrainings);
    setInspHistories(localInspHist);
    setTrainHistories(localTrainHist);
  };

  const loadAllData = () => {
    loadAllDataFromRemote();
  };

  useEffect(() => {
    loadAllDataFromRemote();
  }, [selectedWpId]);

  // --- D-DAY 만료 기한 경고 요약 데이터 ---
  const statistics = useMemo(() => {
    logFunctionCall('LegalComplianceTab.useMemo[statistics]');
    const totalAssets = assets.length;
    const totalTrainings = trainings.length;

    const assetExpired = assets.filter(
      item => getLegalStatusGroup(item.inspectionStatus) === "expired"
    ).length;
    const assetWarning = assets.filter(
      item => getLegalStatusGroup(item.inspectionStatus) === "warning"
    ).length;
    const assetSafe = assets.filter(
      item => getLegalStatusGroup(item.inspectionStatus) === "safe"
    ).length;

    const trainExpired = trainings.filter(
      item => getLegalStatusGroup(item.trainingStatus) === "expired"
    ).length;
    const trainWarning = trainings.filter(
      item => getLegalStatusGroup(item.trainingStatus) === "warning"
    ).length;
    const trainSafe = trainings.filter(
      item => getLegalStatusGroup(item.trainingStatus) === "safe"
    ).length;

    return {
      totalAssets,
      totalTrainings,
      totalExpired: assetExpired + trainExpired,
      totalWarning: assetWarning + trainWarning,
      totalSafe: assetSafe + trainSafe,
      assetExpired,
      assetWarning,
      assetSafe,
      trainExpired,
      trainWarning,
      trainSafe
    };
  }, [assets, trainings]);

  // --- 2. 필터링된 데이터 그리드 추출 ---
  const filteredAssets = useMemo(() => {
    logFunctionCall('LegalComplianceTab.useMemo[filteredAssets]');
    return assets.filter(item => {
      const matchStatus = statusFilter === 'all' || getLegalStatusGroup(item.inspectionStatus) === statusFilter;
      const matchQuery = !searchQuery.trim() || 
        item.equipmentName.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.equipmentCategory.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.installationLocation.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (item.inspectionAgency && item.inspectionAgency.toLowerCase().includes(searchQuery.toLowerCase()));
      return matchStatus && matchQuery;
    });
  }, [assets, statusFilter, searchQuery]);

  const filteredTrainings = useMemo(() => {
    logFunctionCall('LegalComplianceTab.useMemo[filteredTrainings]');
    return trainings.filter(item => {
      const matchStatus = statusFilter === 'all' || getLegalStatusGroup(item.trainingStatus) === statusFilter;
      const matchQuery = !searchQuery.trim() ||
        item.targetName.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.trainingType.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.trainingName.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (item.trainingInstitution && item.trainingInstitution.toLowerCase().includes(searchQuery.toLowerCase()));
      return matchStatus && matchQuery;
    });
  }, [trainings, statusFilter, searchQuery]);

  // --- 3. 마이그레이션 수동 강제 구동 ---
  const handleTriggerMigration = async () => {
    logFunctionCall('LegalComplianceTab.handleTriggerMigration');
    const actor = currentUser?.id || 'manual_admin';
    const isConfirmed = window.confirm(
      '기존 설비 기재 항목과 담당자 교육수료일 데이터로부터 법정 검사 대장 및 교육 관리 대장을 새로 생성하시겠습니까?\n동일 장비나 중복 선임자는 자동으로 걸러져 안전하게 마이그레이션이 수행됩니다.'
    );
    if (!isConfirmed) return;

    setIsLoading(true);
    try {
      const result = await runDataMigration(db, actor, true);
      if (result) {
        alert('기초자료 연동 마이그레이션이 성공적으로 처리되었습니다!');
        loadAllData();
      } else {
        alert('이주할 데이터가 없거나 이미 정식 변환이 완료되었습니다.');
      }
    } catch (e: any) {
      console.error('Migration execution failed:', e);
      alert(`[마이그레이션 실패] ${getFriendlyErrorMessage(e)}`);
    } finally {
      setIsLoading(false);
    }
  };

  // --- 3.5 관리자 수동 로컬자료 클라우드 동기화 ---
  const handleManualCloudSync = async () => {
    logFunctionCall('LegalComplianceTab.handleManualCloudSync');
    if (currentUser?.role !== 'admin') {
      alert('관리자 권한이 필요합니다.');
      return;
    }

    const isConfirmed = window.confirm(
      '로컬 브라우저에만 저장된 법정검사 대장 및 교육 선임 데이터를 클라우드 데이터베이스와 안전하게 수동 동기화하시겠습니까?\n' +
      '중복되거나 리모트가 더 최신인 데이터는 덮어쓰지 않고 로컬의 새로운 변경사항만 병합 업로드됩니다.'
    );
    if (!isConfirmed) return;

    setIsLoading(true);
    try {
      const { uploadedCount, skippedCount } = await syncLocalCacheToCloud(db, selectedWpId);
      alert(`클라우드 수동 동기화가 성공적으로 완료되었습니다!\n\n업로드된 신규/수정 문서: ${uploadedCount}건\n건너뛴 동일/하위 문서: ${skippedCount}건`);
      await loadAllDataFromRemote();
    } catch (error: any) {
      console.error('Manual cloud sync failed:', error);
      alert(`[동기화 실패] ${getFriendlyErrorMessage(error)}`);
    } finally {
      setIsLoading(false);
    }
  };

  // --- 4. 설비 등록/수정 CRUD 처리 ---
  const handleOpenAssetModal = (asset?: LegalInspectionAsset) => {
    logFunctionCall('LegalComplianceTab.handleOpenAssetModal', { isEdit: !!asset });
    if (asset) {
      setSelectedAsset(asset);
      setAssetForm({
        equipmentCategory: asset.equipmentCategory,
        equipmentName: asset.equipmentName,
        equipmentNumber: asset.equipmentNumber || '',
        installationLocation: asset.installationLocation,
        inspectionType: asset.inspectionType,
        nextInspectionDate: asset.nextInspectionDate || '',
        inspectionCycleValue: asset.inspectionCycleValue || 2,
        inspectionCycleUnit: asset.inspectionCycleUnit || 'year',
        remarks: asset.remarks || ''
      });
    } else {
      setSelectedAsset(null);
      setAssetForm({
        equipmentCategory: '안전검사 대상 기계·기구',
        equipmentName: '',
        equipmentNumber: '',
        installationLocation: '공장 내 작업장',
        inspectionType: '정기 안전검사',
        nextInspectionDate: '',
        inspectionCycleValue: 2,
        inspectionCycleUnit: 'year',
        remarks: ''
      });
    }
    setIsAssetModalOpen(true);
  };

  const handleSaveAssetForm = async (e: React.FormEvent) => {
    e.preventDefault();
    logFunctionCall('LegalComplianceTab.handleSaveAssetForm');
    const actor = currentUser?.id || 'anonymous';
    const nowISO = new Date().toISOString();

    const id = selectedAsset?.id || `ASSET_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const newAssetItem: LegalInspectionAsset = {
      id,
      siteId: selectedWpId,
      equipmentCategory: assetForm.equipmentCategory,
      equipmentName: assetForm.equipmentName,
      equipmentNumber: assetForm.equipmentNumber,
      installationLocation: assetForm.installationLocation,
      inspectionType: assetForm.inspectionType,
      lastInspectionDate: selectedAsset?.lastInspectionDate || null,
      nextInspectionDate: assetForm.nextInspectionDate || null,
      inspectionCycleValue: assetForm.inspectionCycleValue,
      inspectionCycleUnit: assetForm.inspectionCycleUnit,
      inspectionStatus: calculateExpiryStatus(assetForm.nextInspectionDate || null, getKSTTodayString()),
      remarks: assetForm.remarks,
      createdAt: selectedAsset?.createdAt || nowISO,
      createdBy: selectedAsset?.createdBy || actor,
      updatedAt: nowISO,
      updatedBy: actor
    };

    setIsSubmitting(true);
    try {
      await saveAsset(db, newAssetItem);
      setIsAssetModalOpen(false);
      loadAllData();
      alert('설비 정보가 클라우드에 성공적으로 영속화되었습니다.');
    } catch (error: any) {
      console.error('[LEGAL_ASSET_SAVE_FAILED]', error);
      alert(`[저장 실패] ${getFriendlyErrorMessage(error)}\n\n입력한 설비 정보는 유지되니 잠시 후 다시 전송해 주세요.`);
    } finally {
      setIsSubmitting(false);
    }
  };

  // --- 5. 교육 대장 등록/수정 CRUD 처리 ---
  const handleOpenTrainingModal = (rec?: LegalTrainingRecord) => {
    logFunctionCall('LegalComplianceTab.handleOpenTrainingModal', { isEdit: !!rec });
    if (rec) {
      setSelectedTraining(rec);
      setTrainingForm({
        trainingType: rec.trainingType,
        trainingName: rec.trainingName,
        targetName: rec.targetName,
        completionDate: rec.completionDate || '',
        nextTrainingDate: rec.nextTrainingDate || '',
        trainingCycleValue: rec.trainingCycleValue || 1,
        trainingCycleUnit: rec.trainingCycleUnit || 'year',
        remarks: rec.remarks || ''
      });
    } else {
      setSelectedTraining(null);
      setTrainingForm({
        trainingType: '안전보건총괄책임자',
        trainingName: '안전보건총괄책임자 교육',
        targetName: '',
        completionDate: '',
        nextTrainingDate: '',
        trainingCycleValue: 1,
        trainingCycleUnit: 'year',
        remarks: ''
      });
    }
    setIsTrainingModalOpen(true);
  };

  const handleSaveTrainingForm = async (e: React.FormEvent) => {
    e.preventDefault();
    logFunctionCall('LegalComplianceTab.handleSaveTrainingForm');
    const actor = currentUser?.id || 'anonymous';
    const nowISO = new Date().toISOString();

    const id = selectedTraining?.id || `TRAIN_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const newTrainingItem: LegalTrainingRecord = {
      id,
      siteId: selectedWpId,
      trainingType: trainingForm.trainingType,
      trainingName: trainingForm.trainingName,
      targetName: trainingForm.targetName,
      completionDate: trainingForm.completionDate || null,
      nextTrainingDate: trainingForm.nextTrainingDate || null,
      trainingCycleValue: trainingForm.trainingCycleValue,
      trainingCycleUnit: trainingForm.trainingCycleUnit,
      trainingStatus: calculateExpiryStatus(trainingForm.nextTrainingDate || null, getKSTTodayString()),
      remarks: trainingForm.remarks,
      createdAt: selectedTraining?.createdAt || nowISO,
      createdBy: selectedTraining?.createdBy || actor,
      updatedAt: nowISO,
      updatedBy: actor
    };

    setIsSubmitting(true);
    try {
      await saveTraining(db, newTrainingItem);
      setIsTrainingModalOpen(false);
      loadAllData();
      alert('법정 선임 임직원 교육 대장이 클라우드에 성공적으로 영속화되었습니다.');
    } catch (error: any) {
      console.error('[LEGAL_TRAINING_SAVE_FAILED]', error);
      alert(`[저장 실패] ${getFriendlyErrorMessage(error)}\n\n입력한 교육 선임 정보는 유지되니 잠시 후 다시 전송해 주세요.`);
    } finally {
      setIsSubmitting(false);
    }
  };

  // --- 6. 삭제(소프트 삭제) 처리 ---
  const handleDeleteRecord = async (type: 'asset' | 'training', id: string) => {
    logFunctionCall('LegalComplianceTab.handleDeleteRecord', { type, id });
    const isConfirmed = window.confirm('해당 대장 정보를 삭제하시겠습니까? 삭제 시 목록 조회가 비활성화되며 과거 이력만 보관됩니다.');
    if (!isConfirmed) return;

    try {
      await softDeleteRecord(db, type, id, currentUser?.id || 'anonymous');
      loadAllData();
      alert('삭제가 성공적으로 이행되었습니다.');
    } catch (error: any) {
      console.error('[LEGAL_DELETE_FAILED]', error);
      alert(`[삭제 실패] ${getFriendlyErrorMessage(error)}`);
    }
  };

  // --- 7. 실적(완료 이행) 등록 모달 오픈 ---
  const handleOpenCompletionModal = (type: 'asset' | 'training', id: string) => {
    logFunctionCall('LegalComplianceTab.handleOpenCompletionModal', { type, id });
    setCompletionTarget({ type, id });
    setCompletionForm({
      completionDate: getKSTTodayString(),
      agency: '',
      result: 'pass',
      hours: type === 'training' ? 8 : 0,
      certificateNumber: '',
      remarks: '',
      attachments: []
    });
    setIsCompletionModalOpen(true);
  };

  // 첨부파일을 Base64로 안전하게 변환하는 리더함수
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    logFunctionCall('LegalComplianceTab.handleFileChange');
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const file = files[0];
    if (file.size > 2 * 1024 * 1024) {
      alert('파일 보관 용량 한계 초과 경고: 모바일 오프라인 캐싱 및 리모트 대장 규격을 준수하기 위해 2MB 미만의 PDF 혹은 압축 이미지 파일만 선별 등록해 주십시오.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const base64 = reader.result as string;
      const extension = file.name.split('.').pop()?.toLowerCase() || '';
      const newAttach: LegalDocumentAttachment = {
        id: `FILE_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        fileName: file.name,
        fileType: extension as any,
        documentType: 'other',
        fileUrl: base64,
        uploadedAt: new Date().toISOString(),
        uploadedBy: currentUser?.id || 'anonymous'
      };

      setCompletionForm(prev => ({
        ...prev,
        attachments: [...prev.attachments, newAttach]
      }));
      logEvent('FILE_ATTACH_SUCCESS', `File loaded successfully: ${file.name}`);
    };
    reader.onerror = (err) => {
      console.error('File conversion to Base64 failed:', err);
    };
    reader.readAsDataURL(file);
  };

  const handleSaveCompletion = async (e: React.FormEvent) => {
    e.preventDefault();
    logFunctionCall('LegalComplianceTab.handleSaveCompletion');
    if (!completionTarget) return;

    const actor = currentUser?.id || 'anonymous';
    setIsSubmitting(true);
    try {
      if (completionTarget.type === 'asset') {
        await completeInspection(db, completionTarget.id, {
          inspectionDate: completionForm.completionDate,
          inspectionAgency: completionForm.agency || '자체 검사팀',
          inspectionResult: completionForm.result,
          certificateNumber: completionForm.certificateNumber,
          remarks: completionForm.remarks,
          attachments: completionForm.attachments,
          createdBy: actor
        });
      } else {
        await completeTraining(db, completionTarget.id, {
          completionDate: completionForm.completionDate,
          trainingInstitution: completionForm.agency || '자체 안전보건공단 교육',
          trainingHours: completionForm.hours,
          certificateNumber: completionForm.certificateNumber,
          remarks: completionForm.remarks,
          attachments: completionForm.attachments,
          createdBy: actor
        });
      }

      setIsCompletionModalOpen(false);
      loadAllData();
      alert('완료 실적 등록 및 차기 만료 예정일 자동 갱신이 완료되었습니다!');
    } catch (err: any) {
      console.error('[LEGAL_COMPLETION_FAILED]', err);
      alert(`[실적 등록 실패] ${getFriendlyErrorMessage(err)}\n\n입력한 실적 내용은 안전하게 보관되니 다시 시도해 주세요.`);
    } finally {
      setIsSubmitting(false);
    }
  };

  // --- 8. 이력조회 모달 오픈 ---
  const handleOpenHistoryModal = (type: 'asset' | 'training', id: string, name: string) => {
    logFunctionCall('LegalComplianceTab.handleOpenHistoryModal', { type, id });
    setHistoryTarget({ type, id, name });
    setIsHistoryModalOpen(true);
  };

  // --- 9. 월간 캘린더 관련 계산 함수들 ---
  const daysInMonth = useMemo(() => {
    logFunctionCall('LegalComplianceTab.useMemo[daysInMonth]');
    const year = calendarDate.getFullYear();
    const month = calendarDate.getMonth();
    return new Date(year, month + 1, 0).getDate();
  }, [calendarDate]);

  const firstDayOfMonth = useMemo(() => {
    logFunctionCall('LegalComplianceTab.useMemo[firstDayOfMonth]');
    const year = calendarDate.getFullYear();
    const month = calendarDate.getMonth();
    return new Date(year, month, 1).getDay();
  }, [calendarDate]);

  // 해당 월의 스케줄 이벤트들 매핑
  const calendarEvents = useMemo(() => {
    logFunctionCall('LegalComplianceTab.useMemo[calendarEvents]');
    const events: { dateStr: string; label: string; type: 'asset' | 'training'; status: 'expired' | 'warning' | 'safe' }[] = [];
    
    const year = calendarDate.getFullYear();
    const month = (calendarDate.getMonth() + 1).toString().padStart(2, '0');
    const monthPrefix = `${year}-${month}`;

    assets.forEach(a => {
      if (a.nextInspectionDate && a.nextInspectionDate.startsWith(monthPrefix)) {
        const group = getLegalStatusGroup(a.inspectionStatus);
        if (group === "safe" || group === "warning" || group === "expired") {
          events.push({
            dateStr: a.nextInspectionDate,
            label: `[설비검사] ${a.equipmentName}`,
            type: "asset",
            status: group
          });
        }
      }
    });

    trainings.forEach(t => {
      if (t.nextTrainingDate && t.nextTrainingDate.startsWith(monthPrefix)) {
        const group = getLegalStatusGroup(t.trainingStatus);
        if (group === "safe" || group === "warning" || group === "expired") {
          events.push({
            dateStr: t.nextTrainingDate,
            label: `[임원교육] ${t.targetName} (${t.trainingType})`,
            type: "training",
            status: group
          });
        }
      }
    });

    return events;
  }, [assets, trainings, calendarDate]);

  // 특정 일자의 이벤트 추출
  const getEventsForDay = (day: number) => {
    const year = calendarDate.getFullYear();
    const month = (calendarDate.getMonth() + 1).toString().padStart(2, '0');
    const targetDateStr = `${year}-${month}-${day.toString().padStart(2, '0')}`;
    return calendarEvents.filter(ev => ev.dateStr === targetDateStr);
  };

  return (
    <div id="legal-compliance-root" className="space-y-6 relative">
      {isLoading && (
        <div className="absolute inset-0 bg-white/70 backdrop-blur-xs z-50 flex flex-col items-center justify-center min-h-[350px] rounded-3xl">
          <RefreshCw className="w-8 h-8 text-indigo-600 animate-spin mb-3" />
          <p className="text-xs font-black text-slate-700">안전보건 클라우드 데이터를 실시간 동기화하고 있습니다...</p>
          <p className="text-[10px] text-slate-400 mt-1">네트워크 환경에 따라 최대 8초 가량 소요될 수 있습니다.</p>
        </div>
      )}
      
      {/* (A) 상단 핵심 KPI 요약 카드 */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        
        <div className="bg-slate-50 border border-slate-200/60 rounded-2xl p-4 flex items-center justify-between shadow-3xs">
          <div className="space-y-1">
            <span className="text-[10px] text-slate-400 block font-bold uppercase tracking-wider">법정 대상 설비 대수</span>
            <strong className="text-xl font-black text-slate-900 block">{statistics.totalAssets}대</strong>
            <span className="text-[9px] text-slate-500 font-semibold">검사 안전성 {statistics.assetSafe}대 적합</span>
          </div>
          <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
            <Shield className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-slate-50 border border-slate-200/60 rounded-2xl p-4 flex items-center justify-between shadow-3xs">
          <div className="space-y-1">
            <span className="text-[10px] text-slate-400 block font-bold uppercase tracking-wider">법정 선임 교육 대상자</span>
            <strong className="text-xl font-black text-slate-900 block">{statistics.totalTrainings}명</strong>
            <span className="text-[9px] text-slate-500 font-semibold">교육 유효 {statistics.trainSafe}명 정상수료</span>
          </div>
          <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
            <Calendar className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-rose-50/40 border border-rose-200/60 rounded-2xl p-4 flex items-center justify-between shadow-3xs">
          <div className="space-y-1">
            <span className="text-[10px] text-rose-500 block font-bold uppercase tracking-wider">만료 / 기한초과 긴급 경보</span>
            <strong className="text-xl font-black text-rose-700 block">{statistics.totalExpired}건</strong>
            <span className="text-[9px] text-rose-600 font-semibold">즉시 실적 조치 및 검사 필요</span>
          </div>
          <div className="w-10 h-10 rounded-xl bg-rose-100 text-rose-600 flex items-center justify-center animate-pulse">
            <AlertTriangle className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-amber-50/40 border border-amber-200/60 rounded-2xl p-4 flex items-center justify-between shadow-3xs">
          <div className="space-y-1">
            <span className="text-[10px] text-amber-600 block font-bold uppercase tracking-wider">만료 예비 경보 (D-90 이내)</span>
            <strong className="text-xl font-black text-amber-700 block">{statistics.totalWarning}건</strong>
            <span className="text-[9px] text-amber-600 font-semibold">검사 및 교육 사전 일정 수립 요망</span>
          </div>
          <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-600 flex items-center justify-center">
            <Clock className="w-5 h-5" />
          </div>
        </div>

      </div>

      {/* (B) 만료 D-DAY 발생 경보 안내 보드 (긴급 현황) */}
      {(statistics.totalExpired > 0 || statistics.totalWarning > 0) && (
        <div className="p-4 bg-slate-900 rounded-2xl border border-slate-800 text-white flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-rose-500/20 text-rose-400 flex items-center justify-center flex-shrink-0 animate-ping duration-1000">
              <FileWarning className="w-5 h-5" />
            </div>
            <div className="space-y-0.5">
              <h4 className="text-xs font-black text-white flex items-center gap-2">
                법정검사 및 교육 만료 임박 경보 활성화
                <span className="px-2 py-0.5 bg-rose-600 text-white font-black text-[9px] rounded-md animate-pulse">CRITICAL ALARM</span>
              </h4>
              <p className="text-[11px] text-slate-400">
                현재 [ {currentWorkplace.name} ] 사업장 내에 {statistics.totalExpired}건의 기한 초과 사항 및 {statistics.totalWarning}건의 만료 예정 사항이 감지되었습니다. 벌금 및 안전 사고를 사전에 차단하기 위해 서둘러 점검 및 교육을 집행해 주십시오.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setStatusFilter('expired')}
            className="px-3.5 py-1.5 bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-black rounded-lg transition shrink-0 cursor-pointer text-center"
          >
            기한초과 대장 필터 조회
          </button>
        </div>
      )}

      {/* (C) 서브 뷰 토글 영역 (대장 목록 vs 월간 일정표) */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-slate-200 pb-3 gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => { logFunctionCall('subView.register'); setActiveSubView('register'); }}
            className={`px-4 py-2 text-xs font-black rounded-xl transition ${
              activeSubView === 'register'
                ? 'bg-slate-900 text-white'
                : 'bg-white hover:bg-slate-50 text-slate-600 border border-slate-200'
            }`}
          >
            📋 법정 관리 대장 목록
          </button>
          <button
            type="button"
            onClick={() => { logFunctionCall('subView.calendar'); setActiveSubView('calendar'); }}
            className={`px-4 py-2 text-xs font-black rounded-xl transition ${
              activeSubView === 'calendar'
                ? 'bg-slate-900 text-white'
                : 'bg-white hover:bg-slate-50 text-slate-600 border border-slate-200'
            }`}
          >
            📅 정기검사·교육 월간 캘린더
          </button>
        </div>

        {/* 유틸리티 메뉴 (동기화 표시 및 마이그레이션 버튼) */}
        <div className="flex items-center gap-2 flex-wrap self-start sm:self-center">
          {/* 동기화 상태 표시 배지 */}
          <div className="flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-100 border border-slate-200/60 rounded-xl text-[10px] font-black text-slate-600">
            {isLoading ? (
              <>
                <RefreshCw className="w-3 h-3 animate-spin text-slate-500" />
                <span>클라우드 동기화 중...</span>
              </>
            ) : isCloudSynced ? (
              <>
                <Check className="w-3 h-3 text-emerald-600 font-bold" />
                <span className="text-emerald-700">클라우드 동기화 완료</span>
              </>
            ) : (
              <>
                <X className="w-3 h-3 text-rose-500 font-bold" />
                <span className="text-rose-700">로컬 캐시 전용 {syncError ? `(${syncError})` : ''}</span>
              </>
            )}
          </div>

          {/* 관리자 전용 수동 클라우드 업로드 버튼 */}
          {currentUser?.role === 'admin' && (
            <button
              type="button"
              disabled={isLoading}
              onClick={handleManualCloudSync}
              className="px-3.5 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-100 disabled:opacity-50 font-extrabold text-[11px] rounded-lg transition flex items-center gap-1 cursor-pointer"
              title="로컬에만 있거나 로컬에서 수정된 내용을 클라우드에 덮어쓰지 않고 병합 업로드합니다."
            >
              <Upload className="w-3 h-3" />
              로컬자료 클라우드 동기화
            </button>
          )}

          <button
            type="button"
            onClick={handleTriggerMigration}
            className="px-3.5 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-100 font-extrabold text-[11px] rounded-lg transition flex items-center gap-1 cursor-pointer"
            title="기존 기재자료 설비명세 및 안전관리자 수료정보를 신구조로 대조 이주합니다."
          >
            <RefreshCw className="w-3 h-3 animate-spin duration-[4000ms]" />
            기존 자료 자동 마이그레이션 실행
          </button>
        </div>
      </div>

      {/* (D) 상세 뷰 1: 법정 관리 대장 목록 */}
      {activeSubView === 'register' && (
        <div className="space-y-4">
          
          {/* 필터 통제 및 검색 바 */}
          <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200/80 flex flex-col md:flex-row md:items-center justify-between gap-4">
            
            {/* 탭 전환 (설비 대장 vs 교육 선임) */}
            <div className="flex items-center gap-1.5 p-1 bg-white rounded-xl border border-slate-200 shrink-0">
              <button
                type="button"
                onClick={() => { logFunctionCall('tab.asset'); setActiveTab('asset'); }}
                className={`px-3 py-1.5 text-xs font-black rounded-lg transition ${
                  activeTab === 'asset'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'bg-white hover:bg-slate-50 text-slate-600'
                }`}
              >
                🛠️ 안전검사 대상설비 대장
              </button>
              <button
                type="button"
                onClick={() => { logFunctionCall('tab.training'); setActiveTab('training'); }}
                className={`px-3 py-1.5 text-xs font-black rounded-lg transition ${
                  activeTab === 'training'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'bg-white hover:bg-slate-50 text-slate-600'
                }`}
              >
                🎓 법정 교육 관리 대장
              </button>
            </div>

            {/* 필터링 및 검색 창 */}
            <div className="flex flex-wrap items-center gap-3 w-full md:w-auto">
              
              <div className="flex items-center gap-1 p-1 bg-white rounded-xl border border-slate-200">
                {[
                  { id: 'all', label: '전체' },
                  { id: 'safe', label: '정상' },
                  { id: 'warning', label: '만료예정' },
                  { id: 'expired', label: '기한초과' }
                ].map(item => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => { logFunctionCall(`statusFilter.${item.id}`); setStatusFilter(item.id as any); }}
                    className={`px-2.5 py-1 text-[11px] font-bold rounded-lg transition ${
                      statusFilter === item.id
                        ? 'bg-slate-800 text-white'
                        : 'bg-white hover:bg-slate-50 text-slate-500'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              {/* 검색어 */}
              <div className="relative flex-1 sm:flex-initial">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="장비명, 자산코드, 담당자명 검색"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full sm:w-52 pl-9 pr-3 py-1.5 text-xs font-semibold rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-1 focus:ring-indigo-500"
                />
              </div>

              {/* 추가하기 단추 */}
              <button
                type="button"
                onClick={() => activeTab === 'asset' ? handleOpenAssetModal() : handleOpenTrainingModal()}
                className="px-3.5 py-1.5 bg-slate-900 hover:bg-slate-800 text-white font-black text-xs rounded-xl transition flex items-center gap-1 shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                대장 항목 추가
              </button>

            </div>

          </div>

          {/* 메인 리스트 컨테이너 - 안전검사 대상설비 */}
          {activeTab === 'asset' ? (
            <div className="overflow-x-auto border border-slate-200 rounded-2xl bg-white shadow-3xs">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50/75 text-slate-500 text-[10.5px] font-extrabold border-b border-slate-150">
                    <th className="p-3">검사 상태</th>
                    <th className="p-3">설비 분류 / 자산코드</th>
                    <th className="p-3">설비명</th>
                    <th className="p-3">설치 위치</th>
                    <th className="p-3">최근 검사일</th>
                    <th className="p-3 text-indigo-700">차기 만료일</th>
                    <th className="p-3">검사주기</th>
                    <th className="p-3 text-center">작업 관리</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredAssets.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="p-8 text-center text-slate-400 font-medium">
                        조건에 부합하는 안전검사 대상 설비 자산이 존재하지 않습니다.
                      </td>
                    </tr>
                  ) : (
                    filteredAssets.map(item => {
                      const statusMeta = getLegalStatusMeta(item.inspectionStatus);
                      return (
                        <tr key={item.id} className="hover:bg-slate-50/50 transition">
                          <td className="p-3">
                            <span className={`px-2.5 py-0.5 rounded-md text-[10px] font-bold border ${statusMeta.color}`}>
                              {statusMeta.text}
                            </span>
                          </td>
                        <td className="p-3">
                          <div className="font-semibold text-slate-800">{item.equipmentCategory}</div>
                          <div className="text-[10px] text-slate-400 font-mono mt-0.5">{item.equipmentNumber || '코드 미등록'}</div>
                        </td>
                        <td className="p-3 font-black text-slate-900">{item.equipmentName}</td>
                        <td className="p-3 text-slate-500 font-medium">{item.installationLocation}</td>
                        <td className="p-3 text-slate-500 font-medium font-mono">{formatKSTDate(item.lastInspectionDate)}</td>
                        <td className="p-3 font-black font-mono text-indigo-800 bg-indigo-50/10">
                          {formatKSTDate(item.nextInspectionDate)}
                        </td>
                        <td className="p-3 text-slate-400 font-mono">
                          {item.inspectionCycleValue}{item.inspectionCycleUnit === 'year' ? '개년' : '개월'}
                        </td>
                        <td className="p-3">
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleOpenCompletionModal('asset', item.id)}
                              className="px-2 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-150 font-bold text-[10px] rounded-lg transition cursor-pointer"
                              title="정기검사 조치를 완료 처리하고 차기 예정일을 산정합니다."
                            >
                              검사이행 완료
                            </button>
                            <button
                              type="button"
                              onClick={() => handleOpenHistoryModal('asset', item.id, item.equipmentName)}
                              className="p-1 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-md transition cursor-pointer"
                              title="과거 검사 이력 및 성적서 보관 파일 조회"
                            >
                              <History className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleOpenAssetModal(item)}
                              className="p-1 text-slate-400 hover:text-indigo-600 hover:bg-slate-100 rounded-md transition cursor-pointer"
                              title="상세 내역 편집"
                            >
                              <Edit className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteRecord('asset', item.id)}
                              className="p-1 text-slate-400 hover:text-rose-600 hover:bg-slate-100 rounded-md transition cursor-pointer"
                              title="대장 항목 제거"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ); })
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            // 법정 교육 대장
            <div className="overflow-x-auto border border-slate-200 rounded-2xl bg-white shadow-3xs">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50/75 text-slate-500 text-[10.5px] font-extrabold border-b border-slate-150">
                    <th className="p-3">교육 수료상태</th>
                    <th className="p-3">법정 선임 직무역할</th>
                    <th className="p-3">대상 임직원명</th>
                    <th className="p-3">수료 교육명</th>
                    <th className="p-3">최근 교육 수료일</th>
                    <th className="p-3 text-indigo-700">차기 교육 기한</th>
                    <th className="p-3">유효 기한</th>
                    <th className="p-3 text-center">작업 관리</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredTrainings.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="p-8 text-center text-slate-400 font-medium">
                        조건에 부합하는 법정 선임 대상자 교육 관리 기록이 존재하지 않습니다.
                      </td>
                    </tr>
                  ) : (
                    filteredTrainings.map(item => {
                      const statusMeta = getLegalStatusMeta(item.trainingStatus);
                      return (
                        <tr key={item.id} className="hover:bg-slate-50/50 transition">
                          <td className="p-3">
                            <span className={`px-2.5 py-0.5 rounded-md text-[10px] font-bold border ${statusMeta.color}`}>
                              {statusMeta.text}
                            </span>
                          </td>
                        <td className="p-3">
                          <span className="p-1 px-2 bg-indigo-50 text-indigo-700 border border-indigo-100 rounded-lg text-[9.5px] font-black tracking-tight">
                            {item.trainingType}
                          </span>
                        </td>
                        <td className="p-3 font-black text-slate-900">{item.targetName}</td>
                        <td className="p-3 text-slate-500 font-semibold">{item.trainingName}</td>
                        <td className="p-3 text-slate-500 font-medium font-mono">{formatKSTDate(item.completionDate)}</td>
                        <td className="p-3 font-black font-mono text-indigo-800 bg-indigo-50/10">
                          {formatKSTDate(item.nextTrainingDate)}
                        </td>
                        <td className="p-3 text-slate-400 font-mono">
                          {item.trainingCycleValue}{item.trainingCycleUnit === 'year' ? '개년' : '개월'}
                        </td>
                        <td className="p-3">
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleOpenCompletionModal('training', item.id)}
                              className="px-2 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-150 font-bold text-[10px] rounded-lg transition cursor-pointer"
                              title="신규 직무교육 수료증 등을 실적 등록하여 기한을 연장합니다."
                            >
                              교육수료 등록
                            </button>
                            <button
                              type="button"
                              onClick={() => handleOpenHistoryModal('training', item.id, item.targetName)}
                              className="p-1 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-md transition cursor-pointer"
                              title="과거 수료 이력 및 이수증 PDF 조회"
                            >
                              <History className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleOpenTrainingModal(item)}
                              className="p-1 text-slate-400 hover:text-indigo-600 hover:bg-slate-100 rounded-md transition cursor-pointer"
                              title="대장 기초정보 변경"
                            >
                              <Edit className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteRecord('training', item.id)}
                              className="p-1 text-slate-400 hover:text-rose-600 hover:bg-slate-100 rounded-md transition cursor-pointer"
                              title="선임 대장 제외"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ); })
                  )}
                </tbody>
              </table>
            </div>
          )}

        </div>
      )}

      {/* (E) 상세 뷰 2: 법정검사·교육 월간 캘린더 */}
      {activeSubView === 'calendar' && (
        <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-3xs space-y-4">
          
          {/* 달력 컨트롤러 바 */}
          <div className="flex items-center justify-between">
            <div className="space-y-0.5 text-left">
              <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
                <Calendar className="w-5 h-5 text-indigo-600" />
                {calendarDate.getFullYear()}년 {(calendarDate.getMonth() + 1)}월 법정일정표
              </h3>
              <p className="text-[10.5px] text-slate-400 font-medium">안전검사 도래 및 담당 법정 선임 인력 교육 이수 만기일이 캘린더에 표시됩니다.</p>
            </div>

            <div className="flex items-center gap-1 bg-slate-50 border border-slate-200 rounded-xl p-1 shrink-0">
              <button
                type="button"
                onClick={() => setCalendarDate(new Date(calendarDate.getFullYear(), calendarDate.getMonth() - 1, 1))}
                className="p-1.5 hover:bg-white text-slate-600 hover:text-slate-900 rounded-lg transition cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setCalendarDate(new Date())}
                className="px-2.5 py-1 text-[11px] font-black hover:bg-white text-slate-700 hover:text-slate-900 rounded-lg transition cursor-pointer"
              >
                이번달
              </button>
              <button
                type="button"
                onClick={() => setCalendarDate(new Date(calendarDate.getFullYear(), calendarDate.getMonth() + 1, 1))}
                className="p-1.5 hover:bg-white text-slate-600 hover:text-slate-900 rounded-lg transition cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* 달력 그리드 */}
          <div className="grid grid-cols-7 gap-2 text-center" id="calendar-grid-container">
            {/* 요일 헤더 */}
            {['일', '월', '화', '수', '목', '금', '토'].map((dow, idx) => (
              <div key={idx} className={`py-1.5 text-[11px] font-black text-slate-400 tracking-wider ${
                idx === 0 ? 'text-rose-500' : idx === 6 ? 'text-indigo-500' : ''
              }`}>
                {dow}
              </div>
            ))}

            {/* 빈 날짜들 */}
            {Array.from({ length: firstDayOfMonth }).map((_, idx) => (
              <div key={`empty-${idx}`} className="bg-slate-50/25 border border-slate-100 rounded-xl min-h-[90px]" />
            ))}

            {/* 실제 일자들 */}
            {Array.from({ length: daysInMonth }).map((_, idx) => {
              const day = idx + 1;
              const events = getEventsForDay(day);
              const isToday = 
                new Date().getDate() === day && 
                new Date().getMonth() === calendarDate.getMonth() && 
                new Date().getFullYear() === calendarDate.getFullYear();

              return (
                <div 
                  key={`day-${day}`} 
                  className={`bg-white border text-left p-2 rounded-xl min-h-[95px] flex flex-col justify-between transition group hover:border-indigo-300 ${
                    isToday ? 'border-indigo-600 bg-indigo-50/10 shadow-3xs' : 'border-slate-150'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className={`text-[11px] font-black ${
                      isToday ? 'w-5 h-5 bg-indigo-600 text-white rounded-full flex items-center justify-center font-extrabold' : 'text-slate-700'
                    }`}>
                      {day}
                    </span>
                    {events.length > 0 && (
                      <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
                    )}
                  </div>

                  {/* 일자별 이벤트 목록 */}
                  <div className="mt-1 space-y-1 overflow-y-auto max-h-[60px] scrollbar-thin">
                    {events.map((ev, eIdx) => (
                      <div 
                        key={eIdx}
                        className={`text-[8.5px] p-1 font-black rounded-md truncate leading-tight border ${
                          ev.status === 'expired' 
                            ? 'bg-rose-50 text-rose-700 border-rose-100' 
                            : ev.status === 'warning'
                            ? 'bg-amber-50 text-amber-700 border-amber-100'
                            : 'bg-slate-50 text-slate-700 border-slate-150'
                        }`}
                        title={ev.label}
                      >
                        {ev.label}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

        </div>
      )}

      {/* ==========================================
          M1. 설비 대장 항목 추가/수정 모달
         ========================================== */}
      {isAssetModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-3xl shadow-xl border border-slate-100 max-w-md w-full overflow-hidden flex flex-col">
            <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between flex-shrink-0">
              <h3 className="font-black text-sm flex items-center gap-1.5">
                <Shield className="w-4.5 h-4.5 text-indigo-400" />
                {selectedAsset ? '설비 대장 항목 상세정보 수정' : '법정 안전검사 대상설비 신규 추가'}
              </h3>
              <button 
                type="button" 
                onClick={() => setIsAssetModalOpen(false)}
                className="text-white/70 hover:text-white p-1.5 rounded-lg transition"
              >
                <X className="w-4.5 h-4.5" />
              </button>
            </div>

            <form onSubmit={handleSaveAssetForm} className="p-6 space-y-4 overflow-y-auto max-h-[80vh]">
              
              <div className="space-y-1">
                <label className="text-[10.5px] font-bold text-slate-400 uppercase tracking-wider block">설비 법정 카테고리</label>
                <select
                  value={assetForm.equipmentCategory}
                  onChange={(e) => setAssetForm(prev => ({ ...prev, equipmentCategory: e.target.value }))}
                  className="w-full text-xs font-bold p-2 rounded-lg border border-slate-200 outline-none focus:border-indigo-500 bg-slate-50 focus:bg-white"
                >
                  <option value="안전검사 대상 기계·기구">안전검사 대상 기계·기구 (압력용기, 호이스트 등)</option>
                  <option value="유해위험물질 저장설비">유해위험물질 저장설비 (사일로, 집진기 등)</option>
                  <option value="기타 주요 방호장치">기타 주요 방호장치 및 보호구</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[10.5px] font-bold text-slate-400 block">설비명 <span className="text-rose-500">*</span></label>
                  <input
                    type="text"
                    required
                    placeholder="예: 압력용기 A동"
                    value={assetForm.equipmentName}
                    onChange={(e) => setAssetForm(prev => ({ ...prev, equipmentName: e.target.value }))}
                    className="w-full text-xs font-semibold p-2 rounded-lg border border-slate-200 focus:border-indigo-500 bg-slate-50 focus:bg-white outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10.5px] font-bold text-slate-400 block">자산관리 코드 / 일련번호</label>
                  <input
                    type="text"
                    placeholder="예: SN-202601"
                    value={assetForm.equipmentNumber}
                    onChange={(e) => setAssetForm(prev => ({ ...prev, equipmentNumber: e.target.value }))}
                    className="w-full text-xs font-semibold p-2 rounded-lg border border-slate-200 focus:border-indigo-500 bg-slate-50 focus:bg-white outline-none font-mono"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[10.5px] font-bold text-slate-400 block">설치 구체적 현장 위치</label>
                <input
                  type="text"
                  placeholder="예: 레미콘 배처플랜트 후면 2층"
                  value={assetForm.installationLocation}
                  onChange={(e) => setAssetForm(prev => ({ ...prev, installationLocation: e.target.value }))}
                  className="w-full text-xs font-semibold p-2 rounded-lg border border-slate-200 focus:border-indigo-500 bg-slate-50 focus:bg-white outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[10.5px] font-bold text-slate-400 block">정기 법정검사 유형</label>
                  <input
                    type="text"
                    value={assetForm.inspectionType}
                    onChange={(e) => setAssetForm(prev => ({ ...prev, inspectionType: e.target.value }))}
                    className="w-full text-xs font-semibold p-2 rounded-lg border border-slate-200 focus:border-indigo-500 bg-slate-50 focus:bg-white outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10.5px] font-bold text-indigo-600 font-extrabold block">차기 법정 검사 만료예정일</label>
                  <input
                    type="date"
                    required
                    value={assetForm.nextInspectionDate}
                    onChange={(e) => setAssetForm(prev => ({ ...prev, nextInspectionDate: e.target.value }))}
                    className="w-full text-xs font-bold p-2 rounded-lg border border-indigo-200 focus:border-indigo-500 bg-indigo-50/10 outline-none text-indigo-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[10.5px] font-bold text-slate-400 block">검사 도래 주기값</label>
                  <input
                    type="number"
                    required
                    value={assetForm.inspectionCycleValue}
                    onChange={(e) => setAssetForm(prev => ({ ...prev, inspectionCycleValue: parseInt(e.target.value) || 2 }))}
                    className="w-full text-xs font-semibold p-2 rounded-lg border border-slate-200 focus:border-indigo-500 bg-slate-50 focus:bg-white outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10.5px] font-bold text-slate-400 block">주기 단위</label>
                  <select
                    value={assetForm.inspectionCycleUnit}
                    onChange={(e) => setAssetForm(prev => ({ ...prev, inspectionCycleUnit: e.target.value as any }))}
                    className="w-full text-xs font-bold p-2 rounded-lg border border-slate-200 outline-none bg-slate-50"
                  >
                    <option value="year">년 (Year)</option>
                    <option value="month">개월 (Month)</option>
                  </select>
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[10.5px] font-bold text-slate-400 block">비고 / 참고 메모사항</label>
                <textarea
                  rows={2}
                  placeholder="특이 고온 가압 장치, 방폭 안전밸브 등 명시"
                  value={assetForm.remarks}
                  onChange={(e) => setAssetForm(prev => ({ ...prev, remarks: e.target.value }))}
                  className="w-full text-xs font-semibold p-2 rounded-lg border border-slate-200 focus:border-indigo-500 bg-slate-50 focus:bg-white outline-none resize-none"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => setIsAssetModalOpen(false)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl transition"
                >
                  닫기
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-400 text-white font-black text-xs rounded-xl shadow-xs transition cursor-pointer"
                >
                  {isSubmitting ? '저장 중...' : '대장 저장하기'}
                </button>
              </div>

            </form>
          </div>
        </div>
      )}

      {/* ==========================================
          M2. 교육 선임 등록/수정 모달
         ========================================== */}
      {isTrainingModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-3xl shadow-xl border border-slate-100 max-w-md w-full overflow-hidden flex flex-col">
            <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between flex-shrink-0">
              <h3 className="font-black text-sm flex items-center gap-1.5">
                <Calendar className="w-4.5 h-4.5 text-indigo-400" />
                {selectedTraining ? '선임자 교육 대장 상세수정' : '법정 선임 담당자 정기 교육 추가'}
              </h3>
              <button 
                type="button" 
                onClick={() => setIsTrainingModalOpen(false)}
                className="text-white/70 hover:text-white p-1.5 rounded-lg transition"
              >
                <X className="w-4.5 h-4.5" />
              </button>
            </div>

            <form onSubmit={handleSaveTrainingForm} className="p-6 space-y-4 overflow-y-auto max-h-[80vh]">
              
              <div className="space-y-1">
                <label className="text-[10.5px] font-bold text-slate-400 uppercase tracking-wider block">선임 직무 역할명</label>
                <select
                  value={trainingForm.trainingType}
                  onChange={(e) => setTrainingForm(prev => ({ ...prev, trainingType: e.target.value, trainingName: `${e.target.value} 직무교육` }))}
                  className="w-full text-xs font-bold p-2 rounded-lg border border-slate-200 outline-none focus:border-indigo-500 bg-slate-50 focus:bg-white"
                >
                  <option value="안전보건총괄책임자">안전보건총괄책임자 (공장장 등)</option>
                  <option value="안전보건관리담당자">안전보건관리담당자 (선임자)</option>
                  <option value="관리감독자">관리감독자 (부서장)</option>
                  <option value="위험성평가 평가자">위험성평가 이수자</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[10.5px] font-bold text-slate-400 block">대상 임직원 성명 <span className="text-rose-500">*</span></label>
                  <input
                    type="text"
                    required
                    placeholder="홍길동"
                    value={trainingForm.targetName}
                    onChange={(e) => setTrainingForm(prev => ({ ...prev, targetName: e.target.value }))}
                    className="w-full text-xs font-semibold p-2 rounded-lg border border-slate-200 focus:border-indigo-500 bg-slate-50 focus:bg-white outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10.5px] font-bold text-slate-400 block">수료 및 기한대상 교육명</label>
                  <input
                    type="text"
                    required
                    value={trainingForm.trainingName}
                    onChange={(e) => setTrainingForm(prev => ({ ...prev, trainingName: e.target.value }))}
                    className="w-full text-xs font-semibold p-2 rounded-lg border border-slate-200 focus:border-indigo-500 bg-slate-50 focus:bg-white outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[10.5px] font-bold text-slate-400 block">최근 교육 이수일</label>
                  <input
                    type="date"
                    value={trainingForm.completionDate}
                    onChange={(e) => setTrainingForm(prev => ({ ...prev, completionDate: e.target.value }))}
                    className="w-full text-xs font-semibold p-2 rounded-lg border border-slate-200 focus:border-indigo-500 bg-slate-50 focus:bg-white outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10.5px] font-bold text-indigo-600 font-extrabold block">차기 교육 만료 마감일 <span className="text-rose-500">*</span></label>
                  <input
                    type="date"
                    required
                    value={trainingForm.nextTrainingDate}
                    onChange={(e) => setTrainingForm(prev => ({ ...prev, nextTrainingDate: e.target.value }))}
                    className="w-full text-xs font-bold p-2 rounded-lg border border-indigo-200 focus:border-indigo-500 bg-indigo-50/10 outline-none text-indigo-955"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[10.5px] font-bold text-slate-400 block">교육 유효 주기</label>
                  <input
                    type="number"
                    required
                    value={trainingForm.trainingCycleValue}
                    onChange={(e) => setTrainingForm(prev => ({ ...prev, trainingCycleValue: parseInt(e.target.value) || 1 }))}
                    className="w-full text-xs font-semibold p-2 rounded-lg border border-slate-200 focus:border-indigo-500 bg-slate-50 focus:bg-white outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10.5px] font-bold text-slate-400 block">주기 구분</label>
                  <select
                    value={trainingForm.trainingCycleUnit}
                    onChange={(e) => setTrainingForm(prev => ({ ...prev, trainingCycleUnit: e.target.value as any }))}
                    className="w-full text-xs font-bold p-2 rounded-lg border border-slate-200 outline-none bg-slate-50"
                  >
                    <option value="year">년 (Year)</option>
                    <option value="month">개월 (Month)</option>
                  </select>
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[10.5px] font-bold text-slate-400 block">선임 이력 특이 사항 비고</label>
                <textarea
                  rows={2}
                  placeholder="예: 공단 정기 위탁 교육 대상자 등"
                  value={trainingForm.remarks}
                  onChange={(e) => setTrainingForm(prev => ({ ...prev, remarks: e.target.value }))}
                  className="w-full text-xs font-semibold p-2 rounded-lg border border-slate-200 focus:border-indigo-500 bg-slate-50 focus:bg-white outline-none resize-none"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => setIsTrainingModalOpen(false)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl"
                >
                  취소
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-400 text-white font-black text-xs rounded-xl shadow-xs transition cursor-pointer"
                >
                  {isSubmitting ? '저장 중...' : '교육 대장 반영'}
                </button>
              </div>

            </form>
          </div>
        </div>
      )}

      {/* ==========================================
          M3. 검사/교육 이행완료 실적 등록 모달
         ========================================== */}
      {isCompletionModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-3xl shadow-xl border border-slate-100 max-w-md w-full overflow-hidden flex flex-col">
            <div className="bg-emerald-600 text-white px-6 py-4 flex items-center justify-between flex-shrink-0">
              <h3 className="font-black text-sm flex items-center gap-1.5">
                <CheckCircle className="w-5 h-5" />
                {completionTarget?.type === 'asset' ? '정기 검사 이행 실적 등록' : '정기 법정직무교육 이수 실적 등록'}
              </h3>
              <button 
                type="button" 
                onClick={() => setIsCompletionModalOpen(false)}
                className="text-white hover:bg-white/10 p-1 rounded-lg transition"
              >
                <X className="w-4.5 h-4.5" />
              </button>
            </div>

            <form onSubmit={handleSaveCompletion} className="p-6 space-y-4 overflow-y-auto max-h-[80vh]">
              
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[10.5px] font-bold text-slate-400 block">이행 완료(수료) 일자 <span className="text-rose-500">*</span></label>
                  <input
                    type="date"
                    required
                    value={completionForm.completionDate}
                    onChange={(e) => setCompletionForm(prev => ({ ...prev, completionDate: e.target.value }))}
                    className="w-full text-xs font-semibold p-2 rounded-lg border border-slate-200 outline-none focus:border-emerald-500"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10.5px] font-bold text-slate-400 block">
                    {completionTarget?.type === 'asset' ? '검사 대행 기관' : '교육 위탁 기관'}
                  </label>
                  <input
                    type="text"
                    placeholder={completionTarget?.type === 'asset' ? '예: 한국안전기술협회' : '예: 대한산업안전협회'}
                    value={completionForm.agency}
                    onChange={(e) => setCompletionForm(prev => ({ ...prev, agency: e.target.value }))}
                    className="w-full text-xs font-semibold p-2 rounded-lg border border-slate-200 outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[10.5px] font-bold text-slate-400 block">증빙서 / 수료 인증번호</label>
                  <input
                    type="text"
                    placeholder="예: CERT-102930"
                    value={completionForm.certificateNumber}
                    onChange={(e) => setCompletionForm(prev => ({ ...prev, certificateNumber: e.target.value }))}
                    className="w-full text-xs font-semibold p-2 rounded-lg border border-slate-200 outline-none focus:border-emerald-500 font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10.5px] font-bold text-slate-400 block">
                    {completionTarget?.type === 'asset' ? '검사 합격 유무' : '교육 수수료(시간)'}
                  </label>
                  {completionTarget?.type === 'asset' ? (
                    <select
                      value={completionForm.result}
                      onChange={(e) => setCompletionForm(prev => ({ ...prev, result: e.target.value as any }))}
                      className="w-full text-xs font-bold p-2 rounded-lg border border-slate-200 outline-none"
                    >
                      <option value="pass">합격 (PASS)</option>
                      <option value="conditional">조건부 합격</option>
                      <option value="fail">불합격 (FAIL)</option>
                    </select>
                  ) : (
                    <input
                      type="number"
                      value={completionForm.hours}
                      onChange={(e) => setCompletionForm(prev => ({ ...prev, hours: parseInt(e.target.value) || 0 }))}
                      className="w-full text-xs font-semibold p-2 rounded-lg border border-slate-200 outline-none focus:border-emerald-500"
                    />
                  )}
                </div>
              </div>

              {/* PDF 및 수료증 파일 첨부 영역 */}
              <div className="space-y-1.5 bg-slate-50 p-3 rounded-2xl border border-slate-200">
                <label className="text-[10.5px] font-black text-slate-500 flex items-center gap-1">
                  <Upload className="w-3.5 h-3.5 text-emerald-600" />
                  검사성적서 및 이수증 수료증 첨부보관
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="file"
                    accept=".pdf, image/*"
                    onChange={handleFileChange}
                    className="hidden"
                    id="legal-certificate-file-input"
                  />
                  <label
                    htmlFor="legal-certificate-file-input"
                    className="px-3.5 py-1.5 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-xl text-[10px] font-bold cursor-pointer transition select-none flex items-center gap-1"
                  >
                    📂 파일 탐색기에서 선택
                  </label>
                  <span className="text-[9px] text-slate-400">PDF, JPG, PNG 규격 (최대 2MB)</span>
                </div>

                {/* 첨부파일 실시간 리스트 */}
                {completionForm.attachments.length > 0 && (
                  <div className="mt-2 space-y-1">
                    {completionForm.attachments.map((file, fIdx) => (
                      <div key={file.id} className="flex items-center justify-between bg-white px-2.5 py-1 rounded-lg border border-slate-150 text-[10px] text-slate-600 font-semibold">
                        <span className="truncate max-w-[200px]">📄 {file.fileName}</span>
                        <button
                          type="button"
                          onClick={() => setCompletionForm(prev => ({ ...prev, attachments: prev.attachments.filter(a => a.id !== file.id) }))}
                          className="text-rose-500 hover:text-rose-700 p-0.5"
                        >
                          제거
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-1">
                <label className="text-[10.5px] font-bold text-slate-400 block">비고 및 조치 내용 메모</label>
                <textarea
                  rows={2}
                  placeholder="특이 교체 부품, 지적사항 개선조치 유무 기입"
                  value={completionForm.remarks}
                  onChange={(e) => setCompletionForm(prev => ({ ...prev, remarks: e.target.value }))}
                  className="w-full text-xs font-semibold p-2 rounded-lg border border-slate-200 outline-none resize-none"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => setIsCompletionModalOpen(false)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl"
                >
                  취소
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-400 text-white font-black text-xs rounded-xl shadow-xs transition cursor-pointer"
                >
                  {isSubmitting ? '수료 등록 중...' : '실적 수료 등록완료'}
                </button>
              </div>

            </form>
          </div>
        </div>
      )}

      {/* ==========================================
          M4. 과거 검사/교육 이력 조회 모달
         ========================================== */}
      {isHistoryModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-3xl shadow-xl border border-slate-100 max-w-2xl w-full overflow-hidden flex flex-col max-h-[85vh]">
            <div className="bg-indigo-900 text-white px-6 py-4 flex items-center justify-between flex-shrink-0">
              <h3 className="font-black text-sm flex items-center gap-1.5">
                <History className="w-5 h-5 text-indigo-400" />
                [ {historyTarget?.name} ] 정기 이행 이력 및 성적서 보관함
              </h3>
              <button 
                type="button" 
                onClick={() => setIsHistoryModalOpen(false)}
                className="text-white hover:bg-white/10 p-1.5 rounded-lg transition"
              >
                <X className="w-4.5 h-4.5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4 flex-1">
              
              {historyTarget?.type === 'asset' ? (
                // 검사 이력 목록
                <div className="space-y-3">
                  {inspHistories.filter(h => h.assetId === historyTarget.id).length === 0 ? (
                    <div className="text-center py-12 text-slate-400 font-semibold">
                      완료 수료 등록된 정기 검사 과거 실적 이력이 존재하지 않습니다.
                    </div>
                  ) : (
                    inspHistories.filter(h => h.assetId === historyTarget.id).map(h => (
                      <div key={h.id} className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-2 text-xs">
                        <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                          <span className="font-black text-slate-800">📅 이행 완료일: {formatKSTDate(h.inspectionDate)}</span>
                          <span className="px-2 py-0.5 bg-emerald-50 text-emerald-700 border border-emerald-200 text-[9px] font-black rounded-md">
                            {h.inspectionResult === 'pass' ? '합격(PASS)' : h.inspectionResult === 'conditional' ? '조건부 합격' : '불합격'}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-2 text-slate-600 font-medium">
                          <div><strong className="text-slate-800">차기 만료일:</strong> {formatKSTDate(h.nextInspectionDate)}</div>
                          <div><strong className="text-slate-800">검사 대행기관:</strong> {h.inspectionAgency}</div>
                          <div><strong className="text-slate-800">성적서 번호:</strong> {h.certificateNumber || '없음'}</div>
                          <div><strong className="text-slate-800">등록 주체 ID:</strong> {h.createdBy}</div>
                        </div>

                        {/* 첨부파일 다운로드 */}
                        {h.attachments && h.attachments.length > 0 && (
                          <div className="pt-2 border-t border-slate-100 space-y-1.5">
                            <div className="text-[10px] font-bold text-slate-400">📁 첨부된 보관 문서</div>
                            {h.attachments.map((file: LegalDocumentAttachment) => (
                              <div key={file.id} className="flex items-center justify-between bg-white px-3 py-1.5 rounded-xl border border-slate-150">
                                <span className="text-[10.5px] text-slate-700 font-semibold">📄 {file.fileName}</span>
                                <a
                                  href={file.fileUrl}
                                  download={file.fileName}
                                  className="px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[9px] font-black rounded-lg transition flex items-center gap-1 select-none"
                                >
                                  <Download className="w-3 h-3" />
                                  성적서 다운로드
                                </a>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              ) : (
                // 교육 이력 목록
                <div className="space-y-3">
                  {trainHistories.filter(h => h.trainingRecordId === historyTarget?.id).length === 0 ? (
                    <div className="text-center py-12 text-slate-400 font-semibold">
                      수료 이력 정보가 대장에 등록되어 있지 않습니다.
                    </div>
                  ) : (
                    trainHistories.filter(h => h.trainingRecordId === historyTarget?.id).map(h => (
                      <div key={h.id} className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-2 text-xs">
                        <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                          <span className="font-black text-slate-800">📅 교육 수료일: {formatKSTDate(h.completionDate)}</span>
                          <span className="text-slate-400 text-[10px] font-mono">이수시간: {h.trainingHours}시간</span>
                        </div>
                        <div className="grid grid-cols-2 gap-2 text-slate-600 font-medium">
                          <div><strong className="text-slate-800">차기 만료일:</strong> {formatKSTDate(h.nextTrainingDate)}</div>
                          <div><strong className="text-slate-800">교육 수료기관:</strong> {h.trainingInstitution}</div>
                          <div><strong className="text-slate-800">수료증 번호:</strong> {h.certificateNumber || '없음'}</div>
                          <div><strong className="text-slate-800">등록자 ID:</strong> {h.createdBy}</div>
                        </div>

                        {/* 첨부파일 다운로드 */}
                        {h.attachments && h.attachments.length > 0 && (
                          <div className="pt-2 border-t border-slate-100 space-y-1.5">
                            <div className="text-[10px] font-bold text-slate-400">📁 수료증 PDF 및 영수증 증빙서</div>
                            {h.attachments.map((file: LegalDocumentAttachment) => (
                              <div key={file.id} className="flex items-center justify-between bg-white px-3 py-1.5 rounded-xl border border-slate-150">
                                <span className="text-[10.5px] text-slate-700 font-semibold font-mono">📄 {file.fileName}</span>
                                <a
                                  href={file.fileUrl}
                                  download={file.fileName}
                                  className="px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[9px] font-black rounded-lg transition flex items-center gap-1 select-none"
                                >
                                  <Download className="w-3 h-3" />
                                  수료증 다운로드
                                </a>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}

            </div>

            <div className="p-4 bg-slate-50 border-t border-slate-200 flex justify-end flex-shrink-0">
              <button
                type="button"
                onClick={() => setIsHistoryModalOpen(false)}
                className="px-4 py-2 bg-slate-900 text-white hover:bg-slate-800 font-black text-xs rounded-xl"
              >
                조회 종료
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
