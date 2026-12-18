/**
 * @file SafetyDailyLogForm.tsx
 * @description 법정 서식 규격을 충족하는 안전보건관리담당자 업무일지 작성, 수정 및 결재 승인/반려 모달형 디테일 폼 컴포넌트입니다.
 */

import React, { useState, useEffect } from 'react';
import { 
  getWorkplaceSafetyPersonnel, 
  WorkplaceSafetyPersonnel, 
  resolveDailyLogApprovalMembers, 
  normalizeSiteId, 
  DailyLogApprovalMembers 
} from '../utils/workplaceOrganizationService';
import { DEFAULT_SAFETY_DAILY_CHECK_ITEMS } from '../data/safetyDailyLogDefaultCheckItems';
import { 
  SafetyDailyLog, 
  SafetyCheckItemSnapshot, 
  TrainingRecord, 
  DailyLogAccidentRecord, 
  ContractWorkRecord, 
  HazardActionRecord,
  SafetyDailyLogHistory,
  UserAccount
} from '../types';
import { 
  getLog, 
  saveLogDraft, 
  submitLogForApproval, 
  approveLog, 
  returnLogToWriter, 
  getLogHistories,
  calculateAnnualCumulativeHours,
  getLogSettings
} from '../utils/safetyDailyLogService';
import { db } from '../utils/firebase';
import { syncUserAccountsFromRemote } from '../utils/firebaseSync';
import { collection, getDocs, doc, getDoc } from 'firebase/firestore';
import { validateSafetyDailyLog, ValidationError } from '../utils/safetyDailyLogValidation';
import { 
  FileText, Save, Send, CheckSquare, AlertTriangle, ArrowLeft, Plus, 
  Trash2, HelpCircle, History, ShieldAlert, FileSignature, CheckCircle, XCircle, Loader2, Printer 
} from 'lucide-react';
import DailyLogPrintPage from './dailyLog/DailyLogPrintPage';

interface SafetyDailyLogFormProps {
  siteId: string;
  workDate: string;
  siteName: string;
  currentUser: { uid: string; name: string; position: string; role: string; workplaceId?: string };
  onBack: () => void;
  onSaved: () => void;
}

export default function SafetyDailyLogForm({
  siteId,
  workDate,
  siteName,
  currentUser,
  onBack,
  onSaved
}: SafetyDailyLogFormProps) {
  // 1. 상태 세트
  const [log, setLog] = useState<SafetyDailyLog | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [histories, setHistories] = useState<SafetyDailyLogHistory[]>([]);
  const [validationErrors, setValidationErrors] = useState<ValidationError[]>([]);
  const [isWriterConfirmed, setIsWriterConfirmed] = useState<boolean>(false);
  const [isDirty, setIsDirty] = useState<boolean>(false);
  const initializedLogKeyRef = React.useRef<string | null>(null);
  
  // 조직도 정합성 상태
  const [orgPersonnel, setOrgPersonnel] = useState<WorkplaceSafetyPersonnel | null>(null);
  const [orgError, setOrgError] = useState<{ safetyManager?: string; generalManager?: string } | null>(null);
  const [showVersionModal, setShowVersionModal] = useState<boolean>(false);

  // 조직도 및 결재권자 정밀 연계 로딩 상태
  const [approvalMembersLoading, setApprovalMembersLoading] = useState<boolean>(true);
  const [resolvedMembers, setResolvedMembers] = useState<DailyLogApprovalMembers | null>(null);

  // 결재 정보 수립용 상태
  const [approvers, setApprovers] = useState<UserAccount[]>([]);
  const [selectedApproverUid, setSelectedApproverUid] = useState<string>('');
  const [approvalComment, setApprovalComment] = useState<string>('');
  const [returnReason, setReturnReason] = useState<string>('');
  
  // 탭 제어 (일지내용 vs 이력조회)
  const [activeTab, setActiveTab] = useState<'content' | 'history'>('content');

  // 인쇄 / PDF 저장 모달 상태
  const [showPrintModal, setShowPrintModal] = useState<boolean>(false);

  // 인쇄 버튼 클릭 핸들러 (저장되지 않은 변경사항 감지 및 경고)
  const handlePrintClick = () => {
    if (isDirty) {
      const confirmPrint = window.confirm(
        '저장되지 않은 변경사항이 있습니다.\n인쇄 전 저장하지 않고 현재 화면 작성 내용대로 출력하시겠습니까?\n\n- [확인]: 인쇄 진행\n- [취소]: 취소 후 임시저장 진행'
      );
      if (!confirmPrint) return;
    }
    setShowPrintModal(true);
  };

  // 최신 조직도 및 사용자 계정 연계 최신 정보 조회 함수
  const fetchLatestApprovalMembers = async (sId: string, preloadedUsers?: UserAccount[]): Promise<DailyLogApprovalMembers> => {
    const norm = normalizeSiteId(sId);
    let statusData: any = null;
    let userAccountsList: UserAccount[] = preloadedUsers || [];

    try {
      const statusSnap = await getDoc(doc(db, 'workplace_status', norm.siteId));
      if (statusSnap.exists()) {
        statusData = statusSnap.data();
      }
    } catch (e) {
      console.warn('[WORKPLACE_STATUS_REMOTE_LOAD_FALLBACK]', e);
    }

    if (!userAccountsList || userAccountsList.length === 0) {
      try {
        userAccountsList = await syncUserAccountsFromRemote(db);
      } catch (e) {
        console.warn('[USER_ACCOUNTS_REMOTE_LOAD_FALLBACK]', e);
      }
    }

    const resolved = resolveDailyLogApprovalMembers({
      siteId: norm.siteId,
      organizationChart: statusData,
      userAccounts: userAccountsList
    });

    console.info('[DAILY_LOG_APPROVAL_MEMBERS_LOADED]', {
      siteId: norm.siteId,
      writer: {
        uid: resolved.writer?.uid || null,
        accountId: resolved.writer?.accountId || null,
        name: resolved.writer?.name || null,
        roleCode: resolved.writer?.roleCode || null
      },
      approver: {
        uid: resolved.approver?.uid || null,
        accountId: resolved.approver?.accountId || null,
        name: resolved.approver?.name || null,
        roleCode: resolved.approver?.roleCode || null
      },
      errors: resolved.errors
    });

    return resolved;
  };

  // 2. 업무일지 데이터 로드 및 결재권자(총괄책임자) 풀 로드
  const loadLogAndUserMeta = async () => {
    const norm = normalizeSiteId(siteId);
    const currentKey = `${norm.siteId}_${workDate}`;
    if (initializedLogKeyRef.current === currentKey && isDirty) {
      return;
    }
    setLoading(true);
    setApprovalMembersLoading(true);

    try {
      // 1. 일지 로드
      const { log: loadedLog, isNew } = await getLog(norm.siteId, workDate, siteName);
      
      // 2. 공통 사용자 계정 동기화 (15분 Persistent TTL 및 in-flight 중복제거 단일 획득)
      const allUsers = await syncUserAccountsFromRemote(db);

      // 최신 조직도 및 사용자 계정연결 조회 (사전 동기화된 allUsers 전달)
      const resolved = await fetchLatestApprovalMembers(norm.siteId, allUsers);
      setResolvedMembers(resolved);

      const personnel = getWorkplaceSafetyPersonnel(norm.siteId);
      setOrgPersonnel(personnel);

      if (resolved.errors.length > 0) {
        setOrgError({
          safetyManager: resolved.errors.find(e => e.includes('안전보건관리담당자')),
          generalManager: resolved.errors.find(e => e.includes('안전보건총괄책임자'))
        });
      } else {
        setOrgError(null);
      }

      // 3. 일지가 신규이거나 작성 진행 상태인 경우 최신 계정 연결 적용
      const isEditingMode = isNew || loadedLog.status === 'draft' || loadedLog.status === 'returned' || loadedLog.status === 'reopened';

      if (isEditingMode) {
        if (isNew) {
          if (resolved.writer) {
            loadedLog.writerUid = resolved.writer.uid;
            loadedLog.writerAccountId = resolved.writer.accountId;
            loadedLog.writerName = resolved.writer.name;
            loadedLog.writerPosition = resolved.writer.position;
            loadedLog.writerOrganizationRole = resolved.writer.roleLabel;
          }
          if (resolved.approver) {
            loadedLog.approverUid = resolved.approver.uid;
            loadedLog.approverAccountId = resolved.approver.accountId;
            loadedLog.approverName = resolved.approver.name;
            loadedLog.approverPosition = resolved.approver.position;
            loadedLog.approverOrganizationRole = resolved.approver.roleLabel;
          }
        } else {
          // 기존 작성중/반려 일지의 경우 저장된 UID가 없을 때 최신 결재선으로 보완
          if (!loadedLog.writerUid?.trim() && resolved.writer) {
            loadedLog.writerUid = resolved.writer.uid;
            loadedLog.writerAccountId = resolved.writer.accountId;
            loadedLog.writerName = resolved.writer.name;
            loadedLog.writerPosition = resolved.writer.position;
            loadedLog.writerOrganizationRole = resolved.writer.roleLabel;
          }
          if (!loadedLog.approverUid?.trim() && resolved.approver) {
            loadedLog.approverUid = resolved.approver.uid;
            loadedLog.approverAccountId = resolved.approver.accountId;
            loadedLog.approverName = resolved.approver.name;
            loadedLog.approverPosition = resolved.approver.position;
            loadedLog.approverOrganizationRole = resolved.approver.roleLabel;
          }
        }

        if (resolved.writer && resolved.approver) {
          loadedLog.approvalLine = {
            writer: resolved.writer,
            approver: resolved.approver,
            resolvedAt: new Date().toISOString(),
            source: 'organizationChart'
          };
        }
      }

      if (isNew) {
        const year = new Date(workDate).getFullYear();
        const annualHrs = await calculateAnnualCumulativeHours(norm.siteId, year);
        loadedLog.annualCumulativeSafetyWorkHours = annualHrs;
      }
      
      initializedLogKeyRef.current = currentKey;
      setLog(loadedLog);
      setIsWriterConfirmed(!!loadedLog.writerConfirmation?.confirmed);
      setIsDirty(false);

      // 결재자 목록 로드 (기존 getDocs(user_accounts) 중복 제거 -> allUsers 공유 재사용)
      const list: UserAccount[] = allUsers.filter(u => {
        if (u.role === 'admin' || u.role === 'site' || u.selfInspectionApprovalRole === 'general_manager' || u.safetyDutyRole === 'generalManager') {
          const uNorm = normalizeSiteId(u.siteId || u.workplaceId || u.siteName);
          if (u.role === 'admin' || !uNorm.siteId || uNorm.siteId === norm.siteId) {
            return true;
          }
        }
        return false;
      });
      setApprovers(list);

      // 개발환경 debug 로그 (요구사항 32번 준수)
      if (process.env.NODE_ENV !== 'production') {
        console.table({
          userAccountsSource: 'syncUserAccountsFromRemote',
          userAccountsReadCount: allUsers.length,
          annualHoursSource: isNew ? 'safety_daily_log_monthly_summaries' : 'loadedLog.annualCumulativeSafetyWorkHours',
          monthlySummaryDocs: isNew ? 12 : 0,
          fallbackDailyLogDocs: 0
        });
      }

      if (loadedLog.approverUid) {
        setSelectedApproverUid(loadedLog.approverUid);
      }

      if ((loadedLog.status === 'draft' || loadedLog.status === 'returned') && (!loadedLog.checkItemsVersion || loadedLog.checkItemsVersion === 'daily_safety_check_v1')) {
        setShowVersionModal(true);
      }

      if (!isNew) {
        const hList = await getLogHistories(loadedLog.id);
        setHistories(hList);
      }
    } catch (error) {
      console.error('Failed to load daily log content:', error);
      alert('일지를 불러오는 중 오류가 발생했습니다.');
    } finally {
      setLoading(false);
      setApprovalMembersLoading(false);
    }
  };

  useEffect(() => {
    loadLogAndUserMeta();
  }, [siteId, workDate]);

  // 3. 결재 대상자 매핑 변경 시
  const handleApproverChange = (appUid: string) => {
    const matched = approvers.find(a => a.id === appUid);
    if (matched) {
      setSelectedApproverUid(appUid);
      setIsDirty(true);
      setLog(prev => prev ? ({
        ...prev,
        approverUid: appUid,
        approverName: matched.name || matched.id,
        approverPosition: matched.selfInspectionApprovalRole === 'general_manager' ? '안전보건총괄책임자' : '총괄책임자'
      }) : null);
    }
  };

  // 4. 입력 필드 갱신
  const handleFieldChange = (field: keyof SafetyDailyLog, value: any) => {
    setIsDirty(true);
    setLog(prev => prev ? ({
      ...prev,
      [field]: value
    }) : null);
  };

  const handleWorkerCountChange = (field: 'regularWorkerCount' | 'contractWorkerCount' | 'mtTransportOperatorCount', rawValue: string) => {
    const cleaned = rawValue.replace(/[^0-9]/g, '');
    let numVal = cleaned ? parseInt(cleaned, 10) : 0;
    if (numVal < 0) numVal = 0;
    if (numVal > 99999) numVal = 99999;

    setIsDirty(true);
    setLog(prev => {
      if (!prev) return null;
      const newLog = {
        ...prev,
        [field]: numVal
      };

      const reg = newLog.regularWorkerCount || 0;
      const con = newLog.contractWorkerCount || 0;
      const mt = newLog.mtTransportOperatorCount || 0;
      newLog.totalWorkerCount = reg + con + mt;
      
      newLog.employeeCount = reg;
      newLog.contractorCount = con;

      return newLog;
    });
  };

  // 점검 문항 10대 항목 평가 상태/조치내용 등 변경
  const handleCheckItemChange = (itemId: string, field: keyof SafetyCheckItemSnapshot, value: any) => {
    setIsDirty(true);
    setLog(prev => {
      if (!prev) return null;
      const updatedItems = prev.safetyCheckItems.map(item => {
        if (item.itemId === itemId) {
          return { ...item, [field]: value };
        }
        return item;
      });
      return {
        ...prev,
        safetyCheckItems: updatedItems
      };
    });
  };

  // --- 레코드 생성 헬퍼 함수 ---
  const createEmptyTrainingRecord = (): TrainingRecord => ({
    id: `train_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
    trainingType: '정기교육',
    participantCount: 1,
    timeAndPlace: '',
    content: ''
  });

  const createEmptyAccidentRecord = (): DailyLogAccidentRecord => ({
    id: `accident_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
    affiliationAndName: '',
    occurredAt: new Date().toISOString().slice(0, 16),
    location: '',
    severityAndDescription: ''
  });

  const createEmptyContractRecord = (): ContractWorkRecord => ({
    id: `contract_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
    contractorName: '',
    startDate: new Date().toISOString().slice(0, 10),
    endDate: new Date().toISOString().slice(0, 10),
    workDescription: '',
    hazardsAndControls: ''
  });

  const createEmptyHazardRecord = (): HazardActionRecord => ({
    id: `hazard_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
    hazardDescription: '',
    location: '',
    correctiveAction: '',
    dueDate: new Date().toISOString().slice(0, 10),
    status: 'open',
    completedDate: null,
    completedByUid: null,
    completedByName: null,
    verifiedAt: null,
    remark: ''
  });

  // --- 원자적 존재 여부 드롭다운 상태 업데이트 (1차 클릭 즉시 반영) ---

  const handleTrainingPresenceChange = (value: 'yes' | 'no') => {
    if (!log) return;
    const isYes = value === 'yes';

    if (!isYes && log.hasTraining) {
      const hasExistingContent = log.trainingRecords.some(
        r => (r.timeAndPlace && r.timeAndPlace.trim() !== '') || (r.content && r.content.trim() !== '')
      ) || log.trainingRecords.length > 1;

      if (hasExistingContent) {
        const confirmDelete = window.confirm(
          "입력한 법정 안전보건교육 내역이 있습니다.\n'교육 없음'으로 변경하면 작성한 교육내역이 삭제됩니다. 계속하시겠습니까?"
        );
        if (!confirmDelete) return;
      }
    }

    setIsDirty(true);
    setLog(prev => {
      if (!prev) return null;
      if (isYes) {
        return {
          ...prev,
          hasTraining: true,
          trainingRecords: prev.trainingRecords.length > 0 ? prev.trainingRecords : [createEmptyTrainingRecord()]
        };
      } else {
        return {
          ...prev,
          hasTraining: false,
          trainingRecords: []
        };
      }
    });
  };

  const handleAccidentPresenceChange = (value: 'yes' | 'no') => {
    if (!log) return;
    const isYes = value === 'yes';

    if (!isYes && log.hasAccident) {
      const hasExistingContent = log.accidentRecords.some(
        r => (r.affiliationAndName && r.affiliationAndName.trim() !== '') ||
             (r.location && r.location.trim() !== '') ||
             (r.severityAndDescription && r.severityAndDescription.trim() !== '')
      ) || log.accidentRecords.length > 1;

      if (hasExistingContent) {
        const confirmDelete = window.confirm(
          "입력한 산업안전 재해 및 안전사고 내역이 있습니다.\n'사고 없음'으로 변경하면 작성한 사고내역이 삭제됩니다. 계속하시겠습니까?"
        );
        if (!confirmDelete) return;
      }
    }

    setIsDirty(true);
    setLog(prev => {
      if (!prev) return null;
      if (isYes) {
        return {
          ...prev,
          hasAccident: true,
          accidentRecords: prev.accidentRecords.length > 0 ? prev.accidentRecords : [createEmptyAccidentRecord()]
        };
      } else {
        return {
          ...prev,
          hasAccident: false,
          accidentRecords: []
        };
      }
    });
  };

  const handleContractWorkPresenceChange = (value: 'yes' | 'no') => {
    if (!log) return;
    const isYes = value === 'yes';

    if (!isYes && log.hasContractWork) {
      const hasExistingContent = log.contractWorkRecords.some(
        r => (r.contractorName && r.contractorName.trim() !== '') ||
             (r.workDescription && r.workDescription.trim() !== '') ||
             (r.hazardsAndControls && r.hazardsAndControls.trim() !== '')
      ) || log.contractWorkRecords.length > 1;

      if (hasExistingContent) {
        const confirmDelete = window.confirm(
          "입력한 도급 및 외주공사 안전관리 내역이 있습니다.\n'외주공사 없음'으로 변경하면 작성한 외주공사 내역이 삭제됩니다. 계속하시겠습니까?"
        );
        if (!confirmDelete) return;
      }
    }

    setIsDirty(true);
    setLog(prev => {
      if (!prev) return null;
      if (isYes) {
        return {
          ...prev,
          hasContractWork: true,
          contractWorkRecords: prev.contractWorkRecords.length > 0 ? prev.contractWorkRecords : [createEmptyContractRecord()]
        };
      } else {
        return {
          ...prev,
          hasContractWork: false,
          contractWorkRecords: []
        };
      }
    });
  };

  const handleHazardActionPresenceChange = (value: 'yes' | 'no') => {
    if (!log) return;
    const isYes = value === 'yes';

    if (!isYes && log.hasHazardAction) {
      const hasExistingContent = log.hazardActionRecords.some(
        r => (r.hazardDescription && r.hazardDescription.trim() !== '') ||
             (r.location && r.location.trim() !== '') ||
             (r.correctiveAction && r.correctiveAction.trim() !== '')
      ) || log.hazardActionRecords.length > 1;

      if (hasExistingContent) {
        const confirmDelete = window.confirm(
          "입력한 유해·위험요인 개선조치 발굴 내역이 있습니다.\n'발생 사항 없음'으로 변경하면 작성한 개선조치 내역이 삭제됩니다. 계속하시겠습니까?"
        );
        if (!confirmDelete) return;
      }
    }

    setIsDirty(true);
    setLog(prev => {
      if (!prev) return null;
      if (isYes) {
        return {
          ...prev,
          hasHazardAction: true,
          hazardActionRecords: prev.hazardActionRecords.length > 0 ? prev.hazardActionRecords : [createEmptyHazardRecord()]
        };
      } else {
        return {
          ...prev,
          hasHazardAction: false,
          hazardActionRecords: []
        };
      }
    });
  };

  // 5. 안전교육 덧셈/뺄셈 동적 행 제어
  const handleAddTrainingRecord = () => {
    setIsDirty(true);
    setLog(prev => prev ? ({
      ...prev,
      trainingRecords: [...prev.trainingRecords, createEmptyTrainingRecord()]
    }) : null);
  };

  const handleRemoveTrainingRecord = (id: string) => {
    setIsDirty(true);
    setLog(prev => prev ? ({
      ...prev,
      trainingRecords: prev.trainingRecords.filter(r => r.id !== id)
    }) : null);
  };

  const handleTrainingRecordChange = (id: string, field: keyof TrainingRecord, value: any) => {
    setIsDirty(true);
    setLog(prev => {
      if (!prev) return null;
      const updated = prev.trainingRecords.map(r => {
        if (r.id === id) {
          return { ...r, [field]: value };
        }
        return r;
      });
      return {
        ...prev,
        trainingRecords: updated
      };
    });
  };

  // 6. 안전사고 덧셈/뺄셈 동적 행 제어
  const handleAddAccidentRecord = () => {
    setIsDirty(true);
    setLog(prev => prev ? ({
      ...prev,
      accidentRecords: [...prev.accidentRecords, createEmptyAccidentRecord()]
    }) : null);
  };

  const handleRemoveAccidentRecord = (id: string) => {
    setIsDirty(true);
    setLog(prev => prev ? ({
      ...prev,
      accidentRecords: prev.accidentRecords.filter(r => r.id !== id)
    }) : null);
  };

  const handleAccidentRecordChange = (id: string, field: keyof DailyLogAccidentRecord, value: any) => {
    setIsDirty(true);
    setLog(prev => {
      if (!prev) return null;
      const updated = prev.accidentRecords.map(r => {
        if (r.id === id) {
          return { ...r, [field]: value };
        }
        return r;
      });
      return {
        ...prev,
        accidentRecords: updated
      };
    });
  };

  // 7. 외주공사 동적 행 제어
  const handleAddContractRecord = () => {
    setIsDirty(true);
    setLog(prev => prev ? ({
      ...prev,
      contractWorkRecords: [...prev.contractWorkRecords, createEmptyContractRecord()]
    }) : null);
  };

  const handleRemoveContractRecord = (id: string) => {
    setIsDirty(true);
    setLog(prev => prev ? ({
      ...prev,
      contractWorkRecords: prev.contractWorkRecords.filter(r => r.id !== id)
    }) : null);
  };

  const handleContractRecordChange = (id: string, field: keyof ContractWorkRecord, value: any) => {
    setIsDirty(true);
    setLog(prev => {
      if (!prev) return null;
      const updated = prev.contractWorkRecords.map(r => {
        if (r.id === id) {
          return { ...r, [field]: value };
        }
        return r;
      });
      return {
        ...prev,
        contractWorkRecords: updated
      };
    });
  };

  // 8. 개선조치사항 동적 행 제어
  const handleAddHazardRecord = () => {
    setIsDirty(true);
    setLog(prev => prev ? ({
      ...prev,
      hazardActionRecords: [...prev.hazardActionRecords, createEmptyHazardRecord()]
    }) : null);
  };

  const handleRemoveHazardRecord = (id: string) => {
    setIsDirty(true);
    setLog(prev => prev ? ({
      ...prev,
      hazardActionRecords: prev.hazardActionRecords.filter(r => r.id !== id)
    }) : null);
  };

  const handleHazardRecordChange = (id: string, field: keyof HazardActionRecord, value: any) => {
    setIsDirty(true);
    setLog(prev => {
      if (!prev) return null;
      const updated = prev.hazardActionRecords.map(r => {
        if (r.id === id) {
          return { ...r, [field]: value };
        }
        return r;
      });
      return {
        ...prev,
        hazardActionRecords: updated
      };
    });
  };

  // 조직도 스냅샷 빌더
  const buildOrganizationSnapshot = (currentLog: SafetyDailyLog) => {
    return {
      capturedAt: new Date().toISOString(),
      writer: {
        uid: currentLog.writerUid || null,
        name: currentLog.writerName || '',
        displayPosition: currentLog.writerPosition || '안전보건관리담당자',
        originalPosition: currentLog.writerOriginalPosition || '',
        organizationRole: currentLog.writerOrganizationRole || '안전보건관리담당자'
      },
      approver: {
        uid: currentLog.approverUid || null,
        name: currentLog.approverName || '',
        displayPosition: currentLog.approverPosition || '안전보건총괄책임자',
        originalPosition: currentLog.approverOriginalPosition || '',
        organizationRole: currentLog.approverOrganizationRole || '안전보건총괄책임자(공장장)'
      }
    };
  };

  // 조직도 최신 정보 강제 갱신 핸들러
  const handleRefreshOrgInfo = async () => {
    if (!log) return;
    setApprovalMembersLoading(true);
    try {
      const resolved = await fetchLatestApprovalMembers(siteId);
      setResolvedMembers(resolved);

      const nextLog = { ...log };

      if (resolved.writer) {
        nextLog.writerUid = resolved.writer.uid;
        nextLog.writerAccountId = resolved.writer.accountId;
        nextLog.writerName = resolved.writer.name;
        nextLog.writerPosition = resolved.writer.position;
        nextLog.writerOrganizationRole = resolved.writer.roleLabel;
      }

      if (resolved.approver) {
        nextLog.approverUid = resolved.approver.uid;
        nextLog.approverAccountId = resolved.approver.accountId;
        nextLog.approverName = resolved.approver.name;
        nextLog.approverPosition = resolved.approver.position;
        nextLog.approverOrganizationRole = resolved.approver.roleLabel;
      }

      if (resolved.writer && resolved.approver) {
        nextLog.approvalLine = {
          writer: resolved.writer,
          approver: resolved.approver,
          resolvedAt: new Date().toISOString(),
          source: 'organizationChart'
        };
      }

      if (resolved.errors.length > 0) {
        setOrgError({
          safetyManager: resolved.errors.find(e => e.includes('안전보건관리담당자')),
          generalManager: resolved.errors.find(e => e.includes('안전보건총괄책임자'))
        });
      } else {
        setOrgError(null);
      }

      setLog(nextLog);
      setIsDirty(true);

      if (resolved.errors.length > 0) {
        alert(`사업장 조직도 확인 경고:\n${resolved.errors.join('\n')}`);
      } else {
        alert('사업장 조직도의 작성자 및 결재권자 계정정보를 갱신했습니다.');
      }
    } catch (e) {
      console.error('Org info refresh failed:', e);
      alert('조직도 최신 정보를 불러오는 중 오류가 발생했습니다.');
    } finally {
      setApprovalMembersLoading(false);
    }
  };

  // 법정 10대 보건안전 점검문항 전환 수락 핸들러
  const handleApplyNewCheckItems = () => {
    if (!log) return;
    const updatedItems = DEFAULT_SAFETY_DAILY_CHECK_ITEMS.map(i => {
      return {
        itemId: i.itemId,
        order: i.order,
        itemText: i.itemText,
        status: '',
        actionText: '',
        remark: ''
      };
    });
    setLog({
      ...log,
      checkItemsVersion: 'daily_safety_check_v2',
      safetyCheckItems: updatedItems
    });
    setShowVersionModal(false);
    alert('신규 법정 안전보건점검사항 10대 문항으로 교체되었습니다. 점검을 작성해 주십시오.');
  };

  const handleKeepLegacyCheckItems = () => {
    setShowVersionModal(false);
  };

  // 9. 임시저장 제출 핸들러
  const handleSaveDraft = async () => {
    if (!log) return;
    setSubmitting(true);
    try {
      const reg = Number(log.regularWorkerCount) || 0;
      const con = Number(log.contractWorkerCount) || 0;
      const mt = Number(log.mtTransportOperatorCount) || 0;
      const tot = reg + con + mt;

      const snapLog = {
        ...log,
        regularWorkerCount: reg,
        contractWorkerCount: con,
        mtTransportOperatorCount: mt,
        totalWorkerCount: tot,
        employeeCount: reg,
        contractorCount: con,
        organizationSnapshot: buildOrganizationSnapshot(log)
      };
      await saveLogDraft(snapLog, {
        uid: currentUser.uid,
        name: currentUser.name,
        position: currentUser.position || '안전관리자'
      });
      alert('일지가 안전하게 임시저장 되었습니다.');
      onSaved();
    } catch (error) {
      console.error(error);
      alert('임시저장에 실패했습니다.');
    } finally {
      setSubmitting(false);
    }
  };

  // 10. 결재 상신(제출) 핸들러
  const handleSubmitApproval = async () => {
    if (!log || submitting) return;

    setSubmitting(true);
    try {
      const norm = normalizeSiteId(siteId);

      // 상신 직전 최신 조직도 및 계정 연결 재조회
      const resolved = await fetchLatestApprovalMembers(norm.siteId);
      setResolvedMembers(resolved);

      console.info('[DAILY_LOG_APPROVAL_SUBMIT_VALIDATION]', {
        dailyLogId: log.id,
        siteId: norm.siteId,
        writerUid: resolved.writer?.uid || null,
        approverUid: resolved.approver?.uid || null,
        validationErrors: resolved.errors
      });

      // 작성자 및 결재권자 검증
      if (resolved.errors.length > 0 || !resolved.writer || !resolved.approver) {
        const errMsg = resolved.errors.length > 0
          ? resolved.errors.join('\n')
          : '작성자 또는 결재권자의 계정 연결이 올바르지 않습니다. 사업장현황 조직도를 확인해 주십시오.';
        alert(`결재 상신을 진행할 수 없습니다.\n\n${errMsg}`);
        setSubmitting(false);
        return;
      }

      const finalWriter = resolved.writer;
      const finalApprover = resolved.approver;

      const currentLog: SafetyDailyLog = {
        ...log,
        writerUid: finalWriter.uid,
        writerAccountId: finalWriter.accountId,
        writerName: finalWriter.name,
        writerPosition: finalWriter.position,
        writerOrganizationRole: finalWriter.roleLabel,

        approverUid: finalApprover.uid,
        approverAccountId: finalApprover.accountId,
        approverName: finalApprover.name,
        approverPosition: finalApprover.position,
        approverOrganizationRole: finalApprover.roleLabel,

        approvalLine: {
          writer: finalWriter,
          approver: finalApprover,
          resolvedAt: new Date().toISOString(),
          source: 'organizationChart'
        }
      };

      // 정밀 밸리데이션 검사
      const errors = validateSafetyDailyLog(currentLog, isWriterConfirmed);
      if (errors.length > 0) {
        setValidationErrors(errors);
        alert(`일지 제출을 완료할 수 없습니다.\n미입력된 항목 또는 정합성 경고가 있습니다. (${errors.length}건)`);
        setSubmitting(false);
        return;
      }

      setValidationErrors([]);

      const isResubmit = currentLog.status === 'returned';
      const reg = Number(currentLog.regularWorkerCount) || 0;
      const con = Number(currentLog.contractWorkerCount) || 0;
      const mt = Number(currentLog.mtTransportOperatorCount) || 0;
      const tot = reg + con + mt;

      const snapLog: SafetyDailyLog = {
        ...currentLog,
        regularWorkerCount: reg,
        contractWorkerCount: con,
        mtTransportOperatorCount: mt,
        totalWorkerCount: tot,
        employeeCount: reg,
        contractorCount: con,
        organizationSnapshot: buildOrganizationSnapshot(currentLog)
      };

      console.info('[DAILY_LOG_APPROVAL_SUBMIT_PAYLOAD]', {
        dailyLogId: snapLog.id,
        siteId: snapLog.siteId,
        writerUid: snapLog.writerUid,
        approverUid: snapLog.approverUid,
        status: 'submitted'
      });

      await submitLogForApproval(snapLog, {
        uid: currentUser.uid,
        name: currentUser.name,
        position: currentUser.position || '안전관리자'
      }, isResubmit);

      alert('결재자(안전보건총괄책임자)에게 결재요청 상신이 완료되었습니다.');
      onSaved();
    } catch (error) {
      console.error('[DAILY_LOG_SUBMIT_ERROR]', error);
      alert('상신 도중 오류가 발생했습니다.');
    } finally {
      setSubmitting(false);
    }
  };

  // 11. 결재 승인 핸들러
  const handleApprove = async () => {
    if (!log) return;
    setSubmitting(true);
    try {
      await approveLog(log, {
        uid: currentUser.uid,
        name: currentUser.name,
        position: currentUser.position || '안전총괄책임자'
      }, approvalComment);
      alert('결재 승인 처리가 완료되었습니다.');
      onSaved();
    } catch (error) {
      console.error(error);
      alert('승인 중 오류 발생.');
    } finally {
      setSubmitting(false);
    }
  };

  // 12. 결재 반려 핸들러
  const handleReturn = async () => {
    if (!log) return;
    if (!returnReason.trim()) {
      alert('작성자에게 전달할 일지 보완 반려 사유를 반드시 작성해 주십시오.');
      return;
    }
    setSubmitting(true);
    try {
      await returnLogToWriter(log, {
        uid: currentUser.uid,
        name: currentUser.name,
        position: currentUser.position || '안전총괄책임자'
      }, returnReason);
      alert('업무일지 문서가 반려되었습니다.\n작성자에게 수정 사유가 전달됩니다.');
      onSaved();
    } catch (error) {
      console.error(error);
      alert('반려 처리 중 오류 발생.');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="py-12 text-center text-gray-500">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500 mx-auto mb-2" />
        서식 서류를 불러오는 중입니다...
      </div>
    );
  }

  if (!log) return null;

  // 작성 제한 체크 (작성자이며 임시저장/반려 상태인 경우만 편집 폼 인풋 활성화)
  const isEditable = (log.status === 'draft' || log.status === 'returned' || log.status === 'reopened') && 
                     (currentUser.role === 'admin' || currentUser.uid === log.writerUid || log.writerUid === '');

  // 결재 가능 여부 체크
  const isApprovalReady = log.status === 'submitted' && 
                          (currentUser.role === 'admin' || currentUser.uid === log.approverUid);

  return (
    <div id="safety-log-form-container" className="space-y-6">
      {/* 상단 액션바 */}
      <div className="flex items-center justify-between border-b border-gray-100 pb-4">
        <button
          onClick={onBack}
          className="inline-flex items-center gap-1 px-3 py-1.5 border border-gray-200 hover:bg-gray-50 rounded-lg text-sm text-gray-600 font-semibold focus:outline-none transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          목록으로
        </button>

        <div className="flex items-center gap-2">
          {/* 탭 제어 */}
          <div className="flex bg-gray-100 rounded-lg p-0.5 text-xs mr-2">
            <button
              onClick={() => setActiveTab('content')}
              className={`px-3 py-1.5 rounded-md font-semibold focus:outline-none ${activeTab === 'content' ? 'bg-white text-gray-900 shadow-xs' : 'text-gray-500 hover:text-gray-900'}`}
            >
              업무일지 서식
            </button>
            <button
              onClick={() => setActiveTab('history')}
              className={`px-3 py-1.5 rounded-md font-semibold focus:outline-none ${activeTab === 'history' ? 'bg-white text-gray-900 shadow-xs' : 'text-gray-500 hover:text-gray-900'}`}
            >
              진행이력 ({histories.length})
            </button>
          </div>

          {/* 인쇄 및 PDF 저장 (결재 상태와 상관없이 항시 출력 가능) */}
          <button
            type="button"
            onClick={handlePrintClick}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-800 hover:bg-slate-700 active:bg-slate-900 text-white rounded-lg text-xs font-bold focus:outline-none transition-all active:scale-95 shadow-xs"
            title="결재 전, 결재대기, 완료 상태 등 상관없이 업무일지를 종이로 출력하거나 PDF 파일로 저장합니다."
          >
            <Printer className="w-4 h-4 text-emerald-400" />
            <span>인쇄 / PDF 저장</span>
          </button>

          {/* 작성 보완 / 임시저장 / 상신 */}
          {isEditable && (
            <>
              <button
                onClick={handleSaveDraft}
                disabled={submitting || approvalMembersLoading}
                className="inline-flex items-center gap-1.5 px-4 py-2 border border-gray-200 hover:bg-gray-50 text-gray-700 rounded-lg text-xs font-bold focus:outline-none transition-all active:scale-95 disabled:opacity-50"
              >
                <Save className="w-4 h-4 text-gray-400" />
                임시저장
              </button>
              <button
                onClick={handleSubmitApproval}
                disabled={submitting || approvalMembersLoading}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white rounded-lg text-xs font-bold focus:outline-none transition-all active:scale-95 disabled:opacity-50 shadow-xs"
              >
                {approvalMembersLoading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    조직도 확인 중...
                  </>
                ) : (
                  <>
                    <Send className="w-4 h-4" />
                    결재 상신
                  </>
                )}
              </button>
            </>
          )}
        </div>
      </div>

      {activeTab === 'history' ? (
        /* 진행 이력 탭 렌더 */
        <div id="log-history-tab" className="bg-white rounded-2xl border border-gray-100 p-6 shadow-xs space-y-4">
          <h3 className="text-sm font-bold text-gray-900 flex items-center gap-2 border-b border-gray-50 pb-2">
            <History className="w-5 h-5 text-blue-500" />
            업무일지 결재 및 수정 이력 추적로그 (Audit Trail)
          </h3>
          
          {histories.length === 0 ? (
            <div className="text-center py-12 text-gray-400 text-xs">일지 신규 개설 상태로 결재 이력이 없습니다.</div>
          ) : (
            <div className="relative border-l border-gray-200 ml-4 pl-6 space-y-6 py-2">
              {histories.map((h, idx) => (
                <div key={h.id} className="relative">
                  {/* 이력 점 아이콘 */}
                  <div className="absolute -left-[31px] top-1 w-4 h-4 rounded-full bg-white border-2 border-blue-500 flex items-center justify-center">
                    <div className="w-1.5 h-1.5 rounded-full bg-blue-500" />
                  </div>
                  
                  <div className="bg-gray-50 rounded-xl p-4 border border-gray-100 space-y-1.5 max-w-2xl">
                    <div className="flex items-center justify-between text-xs text-gray-500">
                      <span className="font-mono">{h.changedAt}</span>
                      <span className="bg-gray-200 text-gray-700 font-semibold px-2 py-0.5 rounded">
                        {h.action === 'submit' ? '상신' : h.action === 'resubmit' ? '재상신' : h.action === 'approve' ? '승인완료' : h.action === 'return' ? '반려' : '기타'}
                      </span>
                    </div>
                    <div className="text-sm font-semibold text-gray-900">
                      {h.actorName} ({h.actorRole === 'writer' ? '작성담당자' : '총괄책임자'})
                    </div>
                    <p className="text-xs text-gray-600 bg-white p-2.5 rounded border border-gray-100 font-medium leading-relaxed">
                      {h.comment || '사유 없음'}
                    </p>
                    {h.contentHash && (
                      <div className="text-[10px] font-mono text-gray-400 border-t border-gray-100 pt-1.5 flex items-center gap-1">
                        <CheckSquare className="w-3.5 h-3.5 text-gray-300" />
                        디지털 검증 Hash: {h.contentHash}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        /* 업무일지 본문 서식 탭 렌더 */
        <div id="log-form-view" className="space-y-6">
          {/* 상단 밸리데이션 통계 요약 바 */}
          {validationErrors.length > 0 && (
            <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl flex flex-col gap-1.5">
              <span className="text-xs font-bold text-rose-800 flex items-center gap-1">
                <AlertTriangle className="w-4 h-4 text-rose-500" />
                일지 제출 전 누락 문항 또는 미충족 조건이 {validationErrors.length}건 검출되었습니다.
              </span>
              <ul className="text-[11px] text-rose-700 list-disc pl-5 space-y-0.5 font-medium">
                {validationErrors.map((err, idx) => (
                  <li key={idx}>{err.message}</li>
                ))}
              </ul>
            </div>
          )}

          {/* PDF 서식 바디 감싸기 (A4 스타일 고풍스런 고해상 테두리) */}
          <div className="bg-white rounded-3xl border border-gray-200 shadow-sm overflow-hidden p-6 sm:p-8 space-y-6">
            
            {/* 1. PDF 헤더 타이틀 */}
            <div className="text-center space-y-1.5 border-b-2 border-gray-800 pb-5">
              <div className="text-xs font-extrabold text-blue-600 tracking-wider">법정 보건안전 문서 관리 대장</div>
              <h1 className="text-2xl sm:text-3xl font-extrabold text-gray-900 tracking-tight">안전보건관리담당자 업무일지</h1>
              <div className="text-xs text-gray-400 font-mono">DOCUMENT ID: {log.id}</div>
            </div>

            {/* 조직도 로딩 또는 정합성 배너 */}
            {approvalMembersLoading ? (
              <div className="p-4 bg-blue-50 border border-blue-200 rounded-2xl flex items-center gap-2 text-xs font-bold text-blue-800 shadow-xs animate-pulse">
                <Loader2 className="w-4 h-4 text-blue-600 animate-spin" />
                <span>사업장 조직도와 결재권자 정보를 확인하고 있습니다.</span>
              </div>
            ) : resolvedMembers && resolvedMembers.errors.length > 0 ? (
              <div className="p-4 bg-amber-50 border border-amber-200 rounded-2xl flex flex-col gap-1.5 shadow-xs">
                <span className="text-xs font-bold text-amber-800 flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4 text-amber-600" />
                  작성자 및 결재권자 계정 연결 상태 점검이 필요합니다.
                </span>
                <ul className="text-[11px] text-amber-700 list-disc pl-5 space-y-0.5 font-semibold">
                  {resolvedMembers.errors.map((err, idx) => (
                    <li key={idx}>{err}</li>
                  ))}
                </ul>
              </div>
            ) : orgError && (
              <div className="p-4 bg-amber-50 border border-amber-200 rounded-2xl flex flex-col gap-1.5 shadow-xs">
                <span className="text-xs font-bold text-amber-800 flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4 text-amber-600" />
                  작성자 및 결재권자 정보가 올바르지 않습니다. 사업장 조직도 지정을 확인하십시오.
                </span>
                <ul className="text-[11px] text-amber-700 list-disc pl-5 space-y-0.5 font-semibold">
                  {orgError.safetyManager && <li>안전보건관리담당자: {orgError.safetyManager}</li>}
                  {orgError.generalManager && <li>안전보건총괄책임자: {orgError.generalManager}</li>}
                </ul>
              </div>
            )}

            {/* 2. 결재 및 기본 인적사항 헤더 표 (Grid) */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 border border-gray-200 rounded-xl p-4 bg-gray-50/50 relative">
              
              {/* 조직도 새로고침 버튼 (draft/returned 일 때 노출) */}
              {(log.status === 'draft' || log.status === 'returned' || log.status === 'reopened') && (
                <div className="absolute top-3 right-3">
                  <button
                    type="button"
                    onClick={handleRefreshOrgInfo}
                    className="inline-flex items-center gap-1 px-2.5 py-1 bg-white hover:bg-gray-100 border border-gray-200 rounded-lg text-[11px] font-bold text-blue-600 shadow-xs focus:outline-none transition-all active:scale-95"
                    title="사업장현황 조직도의 최신 지정 정보를 다시 불러옵니다."
                  >
                    <History className="w-3.5 h-3.5" />
                    조직도 최신정보 불러오기
                  </button>
                </div>
              )}

              <div className="space-y-2.5">
                <h3 className="text-xs font-bold text-gray-500 flex items-center gap-1.5">
                  <FileSignature className="w-4 h-4 text-gray-400" />
                  I. 작성 부서 (안전보건관리담당자)
                </h3>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div>
                    <span className="block text-gray-400 font-semibold mb-0.5">작성 날짜</span>
                    <strong className="text-gray-900 text-sm font-mono">{log.workDate} ({log.dayOfWeek}요일)</strong>
                  </div>
                  <div>
                    <span className="block text-gray-400 font-semibold mb-0.5">소속 사업장</span>
                    <strong className="text-gray-900 text-sm">{log.siteName}</strong>
                  </div>
                  <div className="mt-1">
                    <span className="block text-gray-400 font-semibold mb-0.5">작성자 성명</span>
                    <span className="font-bold text-gray-900 text-sm bg-gray-100/50 px-2.5 py-1.5 rounded-lg border border-gray-200/50 block">
                      {log.writerName || '(지정되지 않음)'}
                    </span>
                  </div>
                  <div className="mt-1">
                    <span className="block text-gray-400 font-semibold mb-0.5">작성 담당자 역할</span>
                    <span className="font-bold text-gray-500 text-xs bg-gray-100/50 px-2.5 py-1.5 rounded-lg border border-gray-200/50 block">
                      안전보건관리담당자
                    </span>
                  </div>
                </div>
                {log.writerOriginalPosition && (
                  <p className="text-[10px] text-gray-400 font-medium font-mono bg-white p-1.5 rounded border border-gray-100 mt-2">
                    조직도 정보: {log.writerOriginalPosition}
                  </p>
                )}
              </div>

              <div className="space-y-2.5 border-t md:border-t-0 md:border-l border-gray-200 pt-3.5 md:pt-0 md:pl-4">
                <h3 className="text-xs font-bold text-gray-500 flex items-center gap-1.5">
                  <CheckSquare className="w-4 h-4 text-gray-400" />
                  II. 결재 부서 (안전보건총괄책임자)
                </h3>
                
                <div className="space-y-2">
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <span className="block text-gray-400 font-semibold mb-0.5">결재권자 성명</span>
                      <span className="font-bold text-gray-900 text-sm bg-gray-100/50 px-2.5 py-1.5 rounded-lg border border-gray-200/50 block">
                        {log.approverName || '(지정되지 않음)'}
                      </span>
                    </div>
                    <div>
                      <span className="block text-gray-400 font-semibold mb-0.5">결재 역할명</span>
                      <span className="font-bold text-gray-500 text-xs bg-gray-100/50 px-2.5 py-1.5 rounded-lg border border-gray-200/50 block">
                        안전보건총괄책임자
                      </span>
                    </div>
                  </div>

                  {log.approverOriginalPosition && (
                    <p className="text-[10px] text-gray-400 font-medium font-mono bg-white p-1.5 rounded border border-gray-100 mt-2">
                      조직도 정보: {log.approverOriginalPosition}
                    </p>
                  )}

                  <div className="flex gap-2 text-xs pt-1 mt-2">
                    <div className="flex-1">
                      <span className="block text-gray-400 font-semibold">결재권자 직책</span>
                      <strong className="text-gray-900 font-bold">{log.approverPosition || '안전보건총괄책임자'}</strong>
                    </div>
                    <div className="flex-1">
                      <span className="block text-gray-400 font-semibold">결재 진행상황</span>
                      <strong className="text-blue-600 font-extrabold text-sm">
                        {log.status === 'draft' ? '작성 중' : log.status === 'submitted' ? '결재대기' : log.status === 'returned' ? '반려됨' : '결재승인완료'}
                      </strong>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* 3. 주요업무 및 안전지시사항 */}
            <div className="space-y-4">
              <h3 className="text-sm font-extrabold text-gray-900 border-l-4 border-blue-600 pl-2">I. 업무 및 안전지시사항 개요</h3>
              
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-gray-500">주요 업무 사항 (당일 실시한 보건안전 업무 요약)</label>
                  <textarea
                    disabled={!isEditable}
                    value={log.mainWorkContents}
                    onChange={(e) => handleFieldChange('mainWorkContents', e.target.value)}
                    placeholder="예: 금일 보일러 점검 및 가설 안전 난간 이상 유무 확인. 안전 통로 장애물 수거 조치."
                    className="w-full h-[120px] p-3 border border-gray-200 rounded-xl text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white disabled:bg-gray-50/50 disabled:text-gray-500 leading-relaxed resize-none"
                    maxLength={3000}
                  />
                  <div className="text-right text-[10px] text-gray-400">{log.mainWorkContents.length}/3,000자</div>
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-bold text-gray-500">안전보건 지시사항 및 협의 전파 사항 (선택)</label>
                  <textarea
                    disabled={!isEditable}
                    value={log.safetyInstructions}
                    onChange={(e) => handleFieldChange('safetyInstructions', e.target.value)}
                    placeholder="예: 고소 작업 차량 진입 전 지반 견고성 측정 필수 전파. 개인안전고리 2중 체결 절차 준수 교육 지시."
                    className="w-full h-[120px] p-3 border border-gray-200 rounded-xl text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white disabled:bg-gray-50/50 disabled:text-gray-500 leading-relaxed resize-none"
                    maxLength={3000}
                  />
                  <div className="text-right text-[10px] text-gray-400">{log.safetyInstructions.length}/3,000자</div>
                </div>
              </div>
            </div>

            {/* 4. 근무 상황 및 안전수행 근무시간 상황 */}
            <div className="space-y-4">
              <h3 className="text-sm font-extrabold text-gray-900 border-l-4 border-blue-600 pl-2">II. 근무상황 및 안전보건 업무 수행 실적</h3>
              
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 p-4 border border-gray-100 rounded-xl bg-gray-50/30 text-xs font-medium text-gray-700">
                {/* 1. 상시근로자수 */}
                <div className="space-y-1">
                  <div className="flex justify-between items-center">
                    <label className="block text-gray-500 font-bold">상시근로자수</label>
                  </div>
                  <input
                    type="number"
                    disabled={!isEditable}
                    value={log.regularWorkerCount ?? ''}
                    onChange={(e) => handleWorkerCountChange('regularWorkerCount', e.target.value)}
                    onWheel={(e) => (e.target as HTMLElement).blur()}
                    className="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg text-sm bg-white font-semibold text-right focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-100 disabled:text-gray-500"
                    min={0}
                    max={99999}
                    title="해당 사업장에 상시 근무하는 근로자 수를 입력하세요."
                    placeholder="0"
                  />
                  <p className="text-[10px] text-gray-400 font-normal leading-tight">해당 사업장에 상시 근무하는 근로자 수를 입력하세요.</p>
                </div>

                {/* 2. 도급근로자수 */}
                <div className="space-y-1">
                  <div className="flex justify-between items-center">
                    <label className="block text-gray-500 font-bold">도급근로자수</label>
                  </div>
                  <input
                    type="number"
                    disabled={!isEditable}
                    value={log.contractWorkerCount ?? ''}
                    onChange={(e) => handleWorkerCountChange('contractWorkerCount', e.target.value)}
                    onWheel={(e) => (e.target as HTMLElement).blur()}
                    className="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg text-sm bg-white font-semibold text-right focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-100 disabled:text-gray-500"
                    min={0}
                    max={99999}
                    title="해당 날짜에 사업장 내에서 작업하는 도급업체 근로자 수를 입력하세요."
                    placeholder="0"
                  />
                  <p className="text-[10px] text-gray-400 font-normal leading-tight">해당 날짜에 사업장 내에서 작업하는 도급업체 근로자 수를 입력하세요.</p>
                </div>

                {/* 3. MT운송사업자 수 */}
                <div className="space-y-1">
                  <div className="flex justify-between items-center">
                    <label className="block text-gray-500 font-bold">MT운송사업자 수</label>
                  </div>
                  <input
                    type="number"
                    disabled={!isEditable}
                    value={log.mtTransportOperatorCount ?? ''}
                    onChange={(e) => handleWorkerCountChange('mtTransportOperatorCount', e.target.value)}
                    onWheel={(e) => (e.target as HTMLElement).blur()}
                    className="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg text-sm bg-white font-semibold text-right focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-100 disabled:text-gray-500"
                    min={0}
                    max={99999}
                    title="해당 날짜에 근무하거나 운송업무를 수행한 MT운송사업자 수를 입력하세요."
                    placeholder="0"
                  />
                  <p className="text-[10px] text-gray-400 font-normal leading-tight">해당 날짜에 근무하거나 운송업무를 수행한 MT운송사업자 수를 입력하세요.</p>
                </div>

                {/* 4. 총 근로자수 */}
                <div className="space-y-1">
                  <label className="block text-gray-500 font-bold">총 근로자수</label>
                  <div className="bg-gray-100/80 rounded-lg px-2.5 py-1.5 flex items-center justify-between border border-gray-200 h-[38px]">
                    <span className="text-[11px] text-gray-400 font-normal">자동 계산</span>
                    <strong className="text-sm text-gray-800 font-bold font-mono">{(log.regularWorkerCount || 0) + (log.contractWorkerCount || 0) + (log.mtTransportOperatorCount || 0)}명</strong>
                  </div>
                  <p className="text-[10px] text-gray-400 font-normal leading-tight">상시근로자수, 도급근로자수 및 MT운송사업자 수의 합계입니다.</p>
                </div>

                {/* 5. 안전보건 업무 수행시간 */}
                <div className="space-y-1">
                  <label className="block text-gray-500 font-bold">안전보건 업무 수행시간</label>
                  <div className="relative">
                    <input
                      type="number"
                      disabled={!isEditable}
                      value={log.dailySafetyWorkHours || ''}
                      onChange={(e) => handleFieldChange('dailySafetyWorkHours', Math.min(24, Math.max(0, Number(e.target.value))))}
                      onWheel={(e) => (e.target as HTMLElement).blur()}
                      className="w-full pl-2.5 pr-8 py-1.5 border border-gray-200 rounded-lg text-sm bg-white font-semibold text-right focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-100 disabled:text-gray-500"
                      min={0}
                      max={24}
                    />
                    <span className="absolute inset-y-0 right-0 flex items-center pr-2.5 text-gray-400 font-bold text-xs">H</span>
                  </div>
                  <p className="text-[10px] text-gray-400 font-normal leading-tight">당일 안전보건관리활동 수행 시간(최대 24시간)</p>
                </div>

                {/* 6. 연간 누적 시간 */}
                <div className="space-y-1">
                  <label className="block text-gray-500 font-bold">연간 누적 시간</label>
                  <div className="bg-blue-50/50 rounded-lg px-2.5 py-1.5 flex items-center justify-between border border-blue-100/30 h-[38px]">
                    <span className="text-[11px] text-blue-400 font-semibold font-mono">CUMULATIVE</span>
                    <strong className="text-sm text-blue-800 font-bold font-mono">{log.annualCumulativeSafetyWorkHours}H / {log.annualTargetSafetyWorkHours}H</strong>
                  </div>
                  <p className="text-[10px] text-blue-400/80 font-normal leading-tight">연도별 전사 목표대비 현재까지 누적 실적</p>
                </div>
              </div>
            </div>

            {/* 5. 체크리스트 기본 10개 점검 문항 */}
            <div className="space-y-4">
              <h3 className="text-sm font-extrabold text-gray-900 border-l-4 border-blue-600 pl-2">
                {log.checkItemsVersion === 'daily_safety_check_v2' ? 'III. 안전보건점검사항' : 'III. 일일 보건안전 10대 기본 점검 사항'}
              </h3>
              
              <div className="border border-gray-200 rounded-2xl overflow-hidden shadow-xs">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-gray-800 text-white font-semibold">
                      <th className="py-2.5 px-4 w-[50px] text-center border-r border-gray-700">번호</th>
                      <th className="py-2.5 px-4 border-r border-gray-700">
                        {log.checkItemsVersion === 'daily_safety_check_v2' ? '안전보건 점검 내용' : '점검 평가 항목(법정대비 마스터 문항)'}
                      </th>
                      <th className="py-2.5 px-4 w-[180px] text-center border-r border-gray-700">평가 점검결과</th>
                      <th className="py-2.5 px-4 w-[240px]">미흡 조치 내용 / 비해당 사유 비고</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200">
                    {log.safetyCheckItems.map((item, idx) => (
                      <tr key={item.itemId} className="hover:bg-gray-5/20 transition-colors">
                        <td className="py-2.5 px-4 text-center font-mono font-bold border-r border-gray-100">{idx + 1}</td>
                        <td className="py-2.5 px-4 font-semibold text-gray-800 border-r border-gray-100">{item.itemText}</td>
                        <td className="py-2.5 px-4 border-r border-gray-100" onClick={(e) => e.stopPropagation()}>
                          <div className="flex justify-center gap-1.5">
                            {/* 양호 */}
                            <button
                              type="button"
                              disabled={!isEditable}
                              onClick={() => handleCheckItemChange(item.itemId, 'status', 'normal')}
                              className={`px-2.5 py-1 text-[10px] font-bold border rounded-md transition-all ${
                                item.status === 'normal'
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-500 font-extrabold'
                                  : 'bg-white text-gray-400 border-gray-200 hover:bg-gray-50'
                              }`}
                            >
                              양호
                            </button>
                            {/* 미흡 */}
                            <button
                              type="button"
                              disabled={!isEditable}
                              onClick={() => handleCheckItemChange(item.itemId, 'status', 'deficient')}
                              className={`px-2.5 py-1 text-[10px] font-bold border rounded-md transition-all ${
                                item.status === 'deficient'
                                  ? 'bg-rose-50 text-rose-700 border-rose-500 font-extrabold'
                                  : 'bg-white text-gray-400 border-gray-200 hover:bg-gray-50'
                              }`}
                            >
                              미흡
                            </button>
                            {/* 비해당 */}
                            <button
                              type="button"
                              disabled={!isEditable}
                              onClick={() => handleCheckItemChange(item.itemId, 'status', 'na')}
                              className={`px-2.5 py-1 text-[10px] font-bold border rounded-md transition-all ${
                                item.status === 'na'
                                  ? 'bg-gray-100 text-gray-700 border-gray-400 font-extrabold'
                                  : 'bg-white text-gray-400 border-gray-200 hover:bg-gray-50'
                              }`}
                            >
                              비해당
                            </button>
                          </div>
                        </td>
                        <td className="py-2.5 px-4">
                          {item.status === 'deficient' ? (
                            <input
                              type="text"
                              disabled={!isEditable}
                              required
                              placeholder="[필수] 미흡에 따른 조치 내역 기입"
                              value={item.actionText}
                              onChange={(e) => handleCheckItemChange(item.itemId, 'actionText', e.target.value)}
                              className="w-full px-2 py-1.5 border border-rose-200 rounded text-xs bg-rose-50/20 focus:outline-none focus:ring-1 focus:ring-rose-500 font-semibold"
                            />
                          ) : item.status === 'na' ? (
                            <input
                              type="text"
                              disabled={!isEditable}
                              required
                              placeholder="[필수] 비해당 적용 사유 기입"
                              value={item.remark}
                              onChange={(e) => handleCheckItemChange(item.itemId, 'remark', e.target.value)}
                              className="w-full px-2 py-1.5 border border-gray-300 rounded text-xs bg-gray-50 focus:outline-none focus:ring-1 focus:ring-gray-500 font-semibold"
                            />
                          ) : (
                            <input
                              type="text"
                              disabled={!isEditable}
                              placeholder="특이사항 비고 사항 기입"
                              value={item.remark}
                              onChange={(e) => handleCheckItemChange(item.itemId, 'remark', e.target.value)}
                              className="w-full px-2 py-1.5 border border-gray-200 rounded text-xs focus:outline-none focus:ring-1 focus:ring-blue-500"
                            />
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* 6. 법정안전교육 실시현황 (hasTraining) */}
            <div className="space-y-4 border-t border-gray-100 pt-5">
              <div className="flex items-center justify-between border-b border-gray-100 pb-2">
                <h3 className="text-sm font-extrabold text-gray-900 border-l-4 border-blue-600 pl-2">IV. 법정 안전보건교육 실시 현황</h3>
                
                <div className="flex items-center gap-2">
                  <label className="text-xs font-bold text-gray-500">당일 교육 실시 여부</label>
                  <select
                    disabled={!isEditable}
                    value={log.hasTraining ? 'yes' : 'no'}
                    onChange={(e) => handleTrainingPresenceChange(e.target.value as 'yes' | 'no')}
                    className="pl-2 pr-6 py-1 border border-gray-200 rounded bg-white text-xs font-bold focus:outline-none"
                  >
                    <option value="no">교육 없음</option>
                    <option value="yes">교육 있음</option>
                  </select>
                </div>
              </div>

              {log.hasTraining && (
                <div className="space-y-3">
                  <div className="border border-gray-200 rounded-xl overflow-hidden">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead>
                        <tr className="bg-gray-100 text-gray-700 font-semibold">
                          <th className="py-2 px-3 w-[150px] border-r border-gray-200">구분 (정기, 특별 등)</th>
                          <th className="py-2 px-3 w-[80px] text-center border-r border-gray-200">인원(명)</th>
                          <th className="py-2 px-3 w-[200px] border-r border-gray-200">시간 및 장소</th>
                          <th className="py-2 px-3 border-r border-gray-200">교육 세부 내용</th>
                          {isEditable && <th className="py-2 px-3 w-[60px] text-center">작업</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {log.trainingRecords.map((r, rIdx) => (
                          <tr key={r.id}>
                            <td className="p-2 border-r border-gray-100">
                              <select
                                disabled={!isEditable}
                                value={r.trainingType}
                                onChange={(e) => handleTrainingRecordChange(r.id, 'trainingType', e.target.value)}
                                className="w-full p-1 border border-gray-200 rounded text-xs bg-white focus:outline-none font-semibold"
                              >
                                <option value="정기교육">정기교육</option>
                                <option value="채용시교육">채용시교육</option>
                                <option value="작업내용변경시교육">작업내용변경시교육</option>
                                <option value="특별교육">특별교육</option>
                                <option value="기타안전교육">기타안전교육</option>
                              </select>
                            </td>
                            <td className="p-2 border-r border-gray-100 text-center">
                              <input
                                type="number"
                                disabled={!isEditable}
                                value={r.participantCount || ''}
                                onChange={(e) => handleTrainingRecordChange(r.id, 'participantCount', Math.max(1, Number(e.target.value)))}
                                className="w-full p-1 border border-gray-200 rounded text-xs text-center font-semibold"
                                min={1}
                              />
                            </td>
                            <td className="p-2 border-r border-gray-100">
                              <input
                                type="text"
                                disabled={!isEditable}
                                placeholder="예: 08:30~09:00 (사무실)"
                                value={r.timeAndPlace}
                                onChange={(e) => handleTrainingRecordChange(r.id, 'timeAndPlace', e.target.value)}
                                className="w-full p-1 border border-gray-200 rounded text-xs font-semibold"
                              />
                            </td>
                            <td className="p-2 border-r border-gray-100">
                              <input
                                type="text"
                                disabled={!isEditable}
                                placeholder="예: 보일러 기계 수리 시 주의사항 및 LOTO 안내"
                                value={r.content}
                                onChange={(e) => handleTrainingRecordChange(r.id, 'content', e.target.value)}
                                className="w-full p-1 border border-gray-200 rounded text-xs"
                              />
                            </td>
                            {isEditable && (
                              <td className="p-2 text-center">
                                <button
                                  type="button"
                                  onClick={() => handleRemoveTrainingRecord(r.id)}
                                  className="p-1 text-gray-400 hover:text-rose-500 rounded hover:bg-rose-50 focus:outline-none"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  
                  {isEditable && (
                    <button
                      type="button"
                      onClick={handleAddTrainingRecord}
                      className="inline-flex items-center gap-1 px-3 py-1.5 border border-dashed border-gray-300 rounded-lg text-xs font-bold hover:bg-gray-50 focus:outline-none text-gray-600 transition-colors"
                    >
                      <Plus className="w-4 h-4 text-gray-400" />
                      교육 내역 행 추가
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* 7. 산업안전재해/안전사고 발생현황 (hasAccident) */}
            <div className="space-y-4 border-t border-gray-100 pt-5">
              <div className="flex items-center justify-between border-b border-gray-100 pb-2">
                <h3 className="text-sm font-extrabold text-gray-900 border-l-4 border-blue-600 pl-2">V. 산업안전 재해 및 안전사고 발생 현황</h3>
                
                <div className="flex items-center gap-2">
                  <label className="text-xs font-bold text-gray-500">당일 사고 발생 여부</label>
                  <select
                    disabled={!isEditable}
                    value={log.hasAccident ? 'yes' : 'no'}
                    onChange={(e) => handleAccidentPresenceChange(e.target.value as 'yes' | 'no')}
                    className="pl-2 pr-6 py-1 border border-gray-200 rounded bg-white text-xs font-bold focus:outline-none"
                  >
                    <option value="no">사고 없음 (무재해)</option>
                    <option value="yes">사고 있음 (재해발생)</option>
                  </select>
                </div>
              </div>

              {log.hasAccident && (
                <div className="space-y-3">
                  <div className="border border-gray-200 rounded-xl overflow-hidden">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead>
                        <tr className="bg-gray-100 text-gray-700 font-semibold">
                          <th className="py-2 px-3 w-[150px] border-r border-gray-200">피해 근로자 소속 및 성명</th>
                          <th className="py-2 px-3 w-[160px] border-r border-gray-200">발생 일시</th>
                          <th className="py-2 px-3 w-[180px] border-r border-gray-200">발생 장소</th>
                          <th className="py-2 px-3 border-r border-gray-200">재해 정도 및 사고 경위 기술</th>
                          {isEditable && <th className="py-2 px-3 w-[60px] text-center">작업</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {log.accidentRecords.map((a, aIdx) => (
                          <tr key={a.id}>
                            <td className="p-2 border-r border-gray-100">
                              <input
                                type="text"
                                disabled={!isEditable}
                                placeholder="예: 보일러팀 김철수 대리"
                                value={a.affiliationAndName}
                                onChange={(e) => handleAccidentRecordChange(a.id, 'affiliationAndName', e.target.value)}
                                className="w-full p-1 border border-gray-200 rounded text-xs font-semibold"
                              />
                            </td>
                            <td className="p-2 border-r border-gray-100">
                              <input
                                type="datetime-local"
                                disabled={!isEditable}
                                value={a.occurredAt}
                                onChange={(e) => handleAccidentRecordChange(a.id, 'occurredAt', e.target.value)}
                                className="w-full p-1 border border-gray-200 rounded text-xs font-mono font-semibold"
                              />
                            </td>
                            <td className="p-2 border-r border-gray-100">
                              <input
                                type="text"
                                disabled={!isEditable}
                                placeholder="예: 제2공장 보일러동 서측"
                                value={a.location}
                                onChange={(e) => handleAccidentRecordChange(a.id, 'location', e.target.value)}
                                className="w-full p-1 border border-gray-200 rounded text-xs"
                              />
                            </td>
                            <td className="p-2 border-r border-gray-100">
                              <input
                                type="text"
                                disabled={!isEditable}
                                placeholder="예: 배관 밸브 점검 중 스팀 누출로 우측 손등 가벼운 1도 화상 (연고 조치)"
                                value={a.severityAndDescription}
                                onChange={(e) => handleAccidentRecordChange(a.id, 'severityAndDescription', e.target.value)}
                                className="w-full p-1 border border-gray-200 rounded text-xs"
                              />
                            </td>
                            {isEditable && (
                              <td className="p-2 text-center">
                                <button
                                  type="button"
                                  onClick={() => handleRemoveAccidentRecord(a.id)}
                                  className="p-1 text-gray-400 hover:text-rose-500 rounded hover:bg-rose-50 focus:outline-none"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {isEditable && (
                    <button
                      type="button"
                      onClick={handleAddAccidentRecord}
                      className="inline-flex items-center gap-1 px-3 py-1.5 border border-dashed border-gray-300 rounded-lg text-xs font-bold hover:bg-gray-50 focus:outline-none text-gray-600 transition-colors"
                    >
                      <Plus className="w-4 h-4 text-gray-400" />
                      사고 내역 행 추가
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* 8. 도급/외주공사 안전관리 현황 (hasContractWork) */}
            <div className="space-y-4 border-t border-gray-100 pt-5">
              <div className="flex items-center justify-between border-b border-gray-100 pb-2">
                <h3 className="text-sm font-extrabold text-gray-900 border-l-4 border-blue-600 pl-2">VI. 도급 및 외주공사 안전관리 현황</h3>
                
                <div className="flex items-center gap-2">
                  <label className="text-xs font-bold text-gray-500">외주공사 존재 여부</label>
                  <select
                    disabled={!isEditable}
                    value={log.hasContractWork ? 'yes' : 'no'}
                    onChange={(e) => handleContractWorkPresenceChange(e.target.value as 'yes' | 'no')}
                    className="pl-2 pr-6 py-1 border border-gray-200 rounded bg-white text-xs font-bold focus:outline-none"
                  >
                    <option value="no">외주공사 없음</option>
                    <option value="yes">외주공사 있음</option>
                  </select>
                </div>
              </div>

              {log.hasContractWork && (
                <div className="space-y-3">
                  <div className="border border-gray-200 rounded-xl overflow-hidden">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead>
                        <tr className="bg-gray-100 text-gray-700 font-semibold">
                          <th className="py-2 px-3 w-[140px] border-r border-gray-200">협력업체명</th>
                          <th className="py-2 px-3 w-[220px] border-r border-gray-200">작업 기간</th>
                          <th className="py-2 px-3 w-[180px] border-r border-gray-200">구체적 작업내용</th>
                          <th className="py-2 px-3 border-r border-gray-200">주요 위험요인 및 협의 대책</th>
                          {isEditable && <th className="py-2 px-3 w-[60px] text-center">작업</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {log.contractWorkRecords.map((c, cIdx) => (
                          <tr key={c.id}>
                            <td className="p-2 border-r border-gray-100">
                              <input
                                type="text"
                                disabled={!isEditable}
                                placeholder="예: (주)한국설비"
                                value={c.contractorName}
                                onChange={(e) => handleContractRecordChange(c.id, 'contractorName', e.target.value)}
                                className="w-full p-1 border border-gray-200 rounded text-xs font-semibold"
                              />
                            </td>
                            <td className="p-2 border-r border-gray-100">
                              <div className="flex items-center gap-1 text-[10px]">
                                <input
                                  type="date"
                                  disabled={!isEditable}
                                  value={c.startDate}
                                  onChange={(e) => handleContractRecordChange(c.id, 'startDate', e.target.value)}
                                  className="p-1 border border-gray-200 rounded bg-white font-mono"
                                />
                                <span className="text-gray-400 font-bold">~</span>
                                <input
                                  type="date"
                                  disabled={!isEditable}
                                  value={c.endDate}
                                  onChange={(e) => handleContractRecordChange(c.id, 'endDate', e.target.value)}
                                  className="p-1 border border-gray-200 rounded bg-white font-mono"
                                />
                              </div>
                            </td>
                            <td className="p-2 border-r border-gray-100">
                              <input
                                type="text"
                                disabled={!isEditable}
                                placeholder="예: 2공장 외부 배수관 고압 청소"
                                value={c.workDescription}
                                onChange={(e) => handleContractRecordChange(c.id, 'workDescription', e.target.value)}
                                className="w-full p-1 border border-gray-200 rounded text-xs"
                              />
                            </td>
                            <td className="p-2 border-r border-gray-100">
                              <input
                                type="text"
                                disabled={!isEditable}
                                placeholder="예: 맨홀 개방 작업 시 산소 및 유해가스 측정 후 환기 송풍기 상시 가동 대책 수립"
                                value={c.hazardsAndControls}
                                onChange={(e) => handleContractRecordChange(c.id, 'hazardsAndControls', e.target.value)}
                                className="w-full p-1 border border-gray-200 rounded text-xs"
                              />
                            </td>
                            {isEditable && (
                              <td className="p-2 text-center">
                                <button
                                  type="button"
                                  onClick={() => handleRemoveContractRecord(c.id)}
                                  className="p-1 text-gray-400 hover:text-rose-500 rounded hover:bg-rose-50 focus:outline-none"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {isEditable && (
                    <button
                      type="button"
                      onClick={handleAddContractRecord}
                      className="inline-flex items-center gap-1 px-3 py-1.5 border border-dashed border-gray-300 rounded-lg text-xs font-bold hover:bg-gray-50 focus:outline-none text-gray-600 transition-colors"
                    >
                      <Plus className="w-4 h-4 text-gray-400" />
                      외주공사 내역 행 추가
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* 9. 유해·위험요인 조치 발굴 현황 (hasHazardAction) */}
            <div className="space-y-4 border-t border-gray-100 pt-5">
              <div className="flex items-center justify-between border-b border-gray-100 pb-2">
                <h3 className="text-sm font-extrabold text-gray-900 border-l-4 border-blue-600 pl-2">VII. 유해·위험요인 개선조치 발굴 현황</h3>
                
                <div className="flex items-center gap-2">
                  <label className="text-xs font-bold text-gray-500">개선조치 사항 발굴 여부</label>
                  <select
                    disabled={!isEditable}
                    value={log.hasHazardAction ? 'yes' : 'no'}
                    onChange={(e) => handleHazardActionPresenceChange(e.target.value as 'yes' | 'no')}
                    className="pl-2 pr-6 py-1 border border-gray-200 rounded bg-white text-xs font-bold focus:outline-none"
                  >
                    <option value="no">발생 사항 없음</option>
                    <option value="yes">발생 사항 있음 (기입)</option>
                  </select>
                </div>
              </div>

              {log.hasHazardAction && (
                <div className="space-y-3">
                  <div className="border border-gray-200 rounded-xl overflow-hidden">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead>
                        <tr className="bg-gray-100 text-gray-700 font-semibold">
                          <th className="py-2 px-3 w-[150px] border-r border-gray-200">식별된 유해위험요인</th>
                          <th className="py-2 px-3 w-[140px] border-r border-gray-200">발견 위치</th>
                          <th className="py-2 px-3 border-r border-gray-200">구체적 개선조치 계획 (대책)</th>
                          <th className="py-2 px-3 w-[120px] border-r border-gray-200">조치 완료 기한</th>
                          {isEditable && <th className="py-2 px-3 w-[60px] text-center">작업</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {log.hazardActionRecords.map((h, hIdx) => (
                          <tr key={h.id}>
                            <td className="p-2 border-r border-gray-100">
                              <input
                                type="text"
                                disabled={!isEditable}
                                placeholder="예: 비상정지 스위치 접촉 불량"
                                value={h.hazardDescription}
                                onChange={(e) => handleHazardRecordChange(h.id, 'hazardDescription', e.target.value)}
                                className="w-full p-1 border border-gray-200 rounded text-xs font-semibold"
                              />
                            </td>
                            <td className="p-2 border-r border-gray-100">
                              <input
                                type="text"
                                disabled={!isEditable}
                                placeholder="예: 포장설비 3호기 조작반"
                                value={h.location}
                                onChange={(e) => handleHazardRecordChange(h.id, 'location', e.target.value)}
                                className="w-full p-1 border border-gray-200 rounded text-xs"
                              />
                            </td>
                            <td className="p-2 border-r border-gray-100">
                              <input
                                type="text"
                                disabled={!isEditable}
                                placeholder="예: 리밋 보강 센서 배선 교체 및 작동 검증 완료"
                                value={h.correctiveAction}
                                onChange={(e) => handleHazardRecordChange(h.id, 'correctiveAction', e.target.value)}
                                className="w-full p-1 border border-gray-200 rounded text-xs"
                              />
                            </td>
                            <td className="p-2 border-r border-gray-100">
                              <input
                                type="date"
                                disabled={!isEditable}
                                value={h.dueDate}
                                onChange={(e) => handleHazardRecordChange(h.id, 'dueDate', e.target.value)}
                                className="w-full p-1 border border-gray-200 rounded text-xs font-mono"
                              />
                            </td>
                            {isEditable && (
                              <td className="p-2 text-center">
                                <button
                                  type="button"
                                  onClick={() => handleRemoveHazardRecord(h.id)}
                                  className="p-1 text-gray-400 hover:text-rose-500 rounded hover:bg-rose-50 focus:outline-none"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {isEditable && (
                    <button
                      type="button"
                      onClick={handleAddHazardRecord}
                      className="inline-flex items-center gap-1 px-3 py-1.5 border border-dashed border-gray-300 rounded-lg text-xs font-bold hover:bg-gray-50 focus:outline-none text-gray-600 transition-colors"
                    >
                      <Plus className="w-4 h-4 text-gray-400" />
                      개선조치 내역 행 추가
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* 10. 작성자 서명 서명대용 및 본인사실확인 */}
            <div className="space-y-4 border-t border-gray-100 pt-5">
              <h3 className="text-sm font-extrabold text-gray-900 border-l-4 border-blue-600 pl-2">VIII. 작성 사실 확인 및 서명</h3>
              
              <div className="p-4 bg-gray-50 border border-gray-200 rounded-2xl space-y-3 text-xs">
                <div className="flex items-start gap-3">
                  <input
                    type="checkbox"
                    disabled={!isEditable}
                    checked={isWriterConfirmed}
                    onChange={(e) => setIsWriterConfirmed(e.target.checked)}
                    className="w-4 h-4 rounded text-blue-600 border-gray-300 focus:ring-blue-500 mt-0.5"
                  />
                  <div>
                    <label className="font-extrabold text-gray-800 block">업무일지 본인 직접 작성 및 사실 보증 체크서명</label>
                    <p className="text-gray-500 mt-1 font-semibold">
                      "본인({log.writerName || currentUser.name})은 금일 사업장 안전보건 상태를 직접 사명감 있게 정밀 점검하고 본 업무일지를 사실 그대로 작성하였으며 일지 내 위변조나 거짓 보고가 없음을 서명 확인합니다."
                    </p>
                  </div>
                </div>

                {log.writerConfirmation?.contentHash && (
                  <div className="text-[10px] font-mono text-gray-400 border-t border-gray-100 pt-2 flex flex-wrap justify-between">
                    <span>작성자 서명인: <strong className="text-gray-700">{log.writerConfirmation.confirmerName} ({log.writerConfirmation.confirmerPosition})</strong></span>
                    <span>서명인증타임: <strong className="text-gray-700">{log.writerConfirmation.confirmedAt}</strong></span>
                    <span>보안 해시: <strong className="text-gray-700">{log.writerConfirmation.contentHash}</strong></span>
                  </div>
                )}
              </div>
            </div>

            {/* 11. 결재권자 승인 / 반려 피드백 블록 */}
            {(isApprovalReady || log.status === 'approved') && (
              <div className="space-y-4 border-t-2 border-gray-800 pt-5 bg-blue-50/10 p-5 rounded-2xl border border-blue-100/40">
                <h3 className="text-sm font-extrabold text-gray-900 border-l-4 border-blue-600 pl-2">IX. 안전보건총괄책임자 결재 검토의견</h3>
                
                {isApprovalReady ? (
                  /* 결재 가능 상태: 승인 / 반려 입력 컨트롤 */
                  <div className="space-y-4 text-xs">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {/* 승인 부문 */}
                      <div className="p-4 bg-white rounded-xl border border-gray-100 shadow-xs space-y-3">
                        <h4 className="font-bold text-emerald-600 flex items-center gap-1">
                          <CheckCircle className="w-4 h-4" />
                          결재 승인 진행
                        </h4>
                        <div>
                          <label className="block text-[10px] text-gray-400 font-bold mb-1">결재 승인 코멘트 (선택)</label>
                          <input
                            type="text"
                            placeholder="승인 완료 하였습니다. 수고하셨습니다."
                            value={approvalComment}
                            onChange={(e) => setApprovalComment(e.target.value)}
                            className="w-full px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={handleApprove}
                          disabled={submitting}
                          className="w-full py-2 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white rounded-lg font-bold shadow-xs transition-all active:scale-95 disabled:opacity-50"
                        >
                          최종 결재 승인하기 (Approve)
                        </button>
                      </div>

                      {/* 반려 부문 */}
                      <div className="p-4 bg-white rounded-xl border border-gray-100 shadow-xs space-y-3">
                        <h4 className="font-bold text-rose-600 flex items-center gap-1">
                          <XCircle className="w-4 h-4" />
                          보완 지시 반려 진행
                        </h4>
                        <div>
                          <label className="block text-[10px] text-gray-400 font-bold mb-1">반려 보완요구 내용 (필수)</label>
                          <input
                            type="text"
                            required
                            placeholder="예: 교육시간 기입 오류가 발견되었습니다. 확인 후 정정하여 재상신 바람."
                            value={returnReason}
                            onChange={(e) => setReturnReason(e.target.value)}
                            className="w-full px-3 py-2 border border-rose-200 focus:border-rose-500 bg-rose-50/10 rounded-lg focus:outline-none focus:ring-2 focus:ring-rose-200"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={handleReturn}
                          disabled={submitting}
                          className="w-full py-2 bg-rose-600 hover:bg-rose-700 active:bg-rose-800 text-white rounded-lg font-bold shadow-xs transition-all active:scale-95 disabled:opacity-50"
                        >
                          보완 반려 조치 (Return)
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  /* 승인 완료 이력 정보 */
                  <div className="p-4 bg-white border border-emerald-100 rounded-2xl text-xs space-y-2">
                    <div className="flex items-center justify-between text-emerald-700 font-bold">
                      <span className="flex items-center gap-1">
                        <CheckCircle className="w-4 h-4" />
                        안전보건총괄책임자 최종 결재 승인 완료
                      </span>
                      <span>결재 타임: {log.approverConfirmation?.approvedAt}</span>
                    </div>
                    <div className="p-3 bg-gray-50 rounded-xl border border-gray-100 text-gray-700 font-medium leading-relaxed">
                      <strong>결재자 의견:</strong> "{log.approverConfirmation?.approvalComment}"
                    </div>
                    {log.approverConfirmation?.contentHash && (
                      <div className="text-[10px] font-mono text-gray-400 flex flex-wrap justify-between border-t border-gray-50 pt-1.5">
                        <span>승인인증자: <strong className="text-gray-700">{log.approverConfirmation.approverName} ({log.approverConfirmation.approverPosition})</strong></span>
                        <span>서명 해시 검증키: <strong className="text-gray-700">{log.approverConfirmation.contentHash}</strong></span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 10대 보건안전 점검문항 v2 업그레이드 전향 컨펌 모달 */}
      {showVersionModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-fade-in">
          <div className="bg-white rounded-2xl max-w-md w-full border border-gray-100 p-6 shadow-2xl space-y-4">
            <div className="flex items-center gap-3 text-blue-600">
              <div className="p-2.5 bg-blue-50 rounded-xl">
                <AlertTriangle className="w-6 h-6 text-blue-500" />
              </div>
              <div>
                <h3 className="text-base font-extrabold text-gray-900">법정 안전보건점검사항 개정 안내</h3>
                <p className="text-[11px] text-gray-400">DAILY_SAFETY_CHECK_V2 MIGRATION</p>
              </div>
            </div>
            
            <p className="text-xs text-gray-600 font-medium leading-relaxed bg-blue-50/30 p-3 rounded-xl border border-blue-100/50">
              본 업무일지의 보건안전 점검 항목이 첨부 법정 서식에 맞춤화된 <strong>“안전보건점검사항 10대 기본 문항”</strong>으로 개정되었습니다.<br/><br/>
              신규 일지의 점검 항목 구조를 최신 법정 문항으로 일괄 교체하시겠습니까?<br/>
              <span className="text-[11px] text-rose-600 font-semibold">(주의: 진행 시 기존 입력된 임시 결과가 초기화될 수 있습니다.)</span>
            </p>

            <div className="flex gap-2 justify-end pt-1">
              <button
                type="button"
                onClick={handleKeepLegacyCheckItems}
                className="px-4 py-2 text-xs font-bold text-gray-500 bg-gray-50 hover:bg-gray-100 active:bg-gray-200 border border-gray-100 rounded-lg focus:outline-none transition-all active:scale-95"
              >
                기존 양식 유지 (Legacy)
              </button>
              <button
                type="button"
                onClick={handleApplyNewCheckItems}
                className="px-4 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 active:bg-blue-800 rounded-lg shadow-xs focus:outline-none transition-all active:scale-95"
              >
                신규 양식 적용 (Update v2)
              </button>
            </div>
          </div>
        </div>
      )}
      {/* 업무일지 인쇄 및 PDF 저장 모달 */}
      {showPrintModal && log && (
        <DailyLogPrintPage
          log={log}
          onClose={() => setShowPrintModal(false)}
        />
      )}
    </div>
  );
}
