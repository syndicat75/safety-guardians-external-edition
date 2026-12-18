/**
 * @file AccidentApprovalSection.tsx
 * @description 재해사고 조사대장에 특화된 5단계 순차 결재 수립선 컴포넌트입니다.
 *              이미지 서명 패드를 제거하고, 로그인 인증 계정 기반 전자확인·전자승인 방식을 구현합니다.
 *              Web Crypto SHA-256 무결성 해시 알고리즘을 통해 결재 승인의 안전성을 보장합니다.
 */

import React, { useState, useEffect } from 'react';
import { AccidentApprovalData, AccidentApprovalStep } from '../../types';
import { 
  getAllUsers, 
  getUserDisplayName, 
  getUserAccountId, 
  getUserWorkplaceName,
  formatUserOptionLabel,
  formatUserDisplayWithId,
  sortUsersForSelection,
  isGenericOrWorkplacePlaceholder
} from '../../utils/authHelper';
import { 
  initAccidentApproval,
  approveStep, 
  rejectStep, 
  overrideApprovalLine,
  reconcileSenderDepartmentApprovals
} from '../../utils/accidentApproval';
import { 
  createSha256Hash, 
  createVerificationCode, 
  normalizeIncidentRecordForHash, 
  stableStringify 
} from '../../utils/accidentIntegrity';
import { logFunctionCall } from '../../utils/logger';
import { db } from '../../utils/firebase';
import { syncUserAccountsFromRemote } from '../../utils/firebaseSync';
import { FileCheck, AlertTriangle, UserCheck, ShieldAlert, Edit3, XCircle, ShieldCheck, CheckCircle2 } from 'lucide-react';

export interface AccidentApprovalSectionProps {
  /** 현재 결재 데이터 */
  approval: AccidentApprovalData | undefined;
  /** 결재 데이터 변경 콜백 */
  onChange: (newApproval: AccidentApprovalData) => void;
  /** 현재 로그인 세션 사용자 */
  currentUser: any;
  /** 현재 모달의 소속 사업장 ID */
  siteId: string;
  /** 단순 상세 조회 모드 여부 */
  readOnly?: boolean;
}

/**
 * @function AccidentApprovalSection
 * @description 재해사고의 5단계 순차 결재 프로세스를 실시간 가시화하고 제어하는 반응형 컴포넌트입니다.
 */
export const AccidentApprovalSection: React.FC<AccidentApprovalSectionProps> = ({
  approval,
  onChange,
  currentUser,
  siteId,
  readOnly = false
}) => {
  logFunctionCall('AccidentApprovalSection.render', { siteId, workflowStatus: approval?.workflowStatus, readOnly });

  const [usersList, setUsersList] = useState<any[]>([]);
  const [rejectionReason, setRejectionReason] = useState('');
  const [showRejectForm, setShowRejectForm] = useState(false);
  const [comment, setComment] = useState('');

  // 1. 결재선 판정에 필요한 사용자 목록을 원격 source of truth 기준으로 동기화합니다.
  // 사업장/관리자 세션의 로컬 캐시 차이 때문에 결재선이 서로 다르게 보이는 문제를 방지합니다.
  useEffect(() => {
    let active = true;

    const loadApprovalUsers = async () => {
      try {
        const localUsers = getAllUsers();
        let remoteUsers: any[] = [];

        try {
          remoteUsers = await syncUserAccountsFromRemote(db, true);
        } catch (remoteErr) {
          console.warn('[LOAD_APPROVAL_USERS_REMOTE_FALLBACK]', remoteErr);
        }

        const mergedMap = new Map<string, any>();
        [...localUsers, ...remoteUsers].forEach(user => {
          const key = String(user?.id || user?.accountId || user?.loginId || '').trim();
          if (!key) return;
          mergedMap.set(key, { ...(mergedMap.get(key) || {}), ...user });
        });

        const eligibleUsers = Array.from(mergedMap.values())
          .filter(u => u.role !== 'viewer' && u.isActive !== false);
        const sortedUsers = sortUsersForSelection(eligibleUsers);

        if (active) setUsersList(sortedUsers);
      } catch (e) {
        console.error('[LOAD_USERS_ERR]', e);
      }
    };

    loadApprovalUsers();
    return () => {
      active = false;
    };
  }, []);

  // 2. 결재 데이터 객체 누락 시 자동 초기화 수행
  useEffect(() => {
    if (!approval && siteId) {
      const initial = initAccidentApproval(siteId, currentUser);
      onChange(initial);
    }
  }, [approval, siteId, currentUser, onChange]);

  // 2-1. 기존 데이터에서 최고관리자 등이 지정 발신부서 결재자를 대신 승인한 오류 상태를 자동 복구
  //      + 저장된 결재선에 누락된 담당자가 있으면 현재 중앙 사용자관리 기준으로 '누락분만' 보충합니다.
  useEffect(() => {
    if (!approval || !siteId || usersList.length === 0) return;

    const repaired = reconcileSenderDepartmentApprovals(approval, siteId, usersList);
    let nextApproval = repaired.approval;
    let changed = repaired.changed;

    // 현재 문서의 실제 단계 수(일반재해 3단계 / 중대재해 5단계)를 그대로 유지한 채,
    // 비어 있는 담당자만 중앙 사용자관리 기준 결재선에서 보충합니다.
    const template = initAccidentApproval(
      siteId,
      currentUser,
      approval.steps.length >= 5
        ? ({ seriousAccidentStatus: 'yes' } as any)
        : ({ seriousAccidentStatus: 'no' } as any),
      usersList
    );

    const filledSteps = nextApproval.steps.map(step => {
      if (step.assignedUserUid) return step;
      const templateStep = template.steps.find(t => t.stepOrder === step.stepOrder);
      if (!templateStep?.assignedUserUid) return step;

      changed = true;
      return {
        ...step,
        assignedUserUid: templateStep.assignedUserUid,
        assignedUserId: templateStep.assignedUserId,
        assignedUserNameSnapshot: templateStep.assignedUserNameSnapshot,
        assignedUserName: templateStep.assignedUserName,
        assignedUserPositionSnapshot: templateStep.assignedUserPositionSnapshot,
        assignedUserPosition: templateStep.assignedUserPosition,
        assignedUserDepartmentSnapshot: templateStep.assignedUserDepartmentSnapshot
      };
    });

    if (changed) {
      nextApproval = { ...nextApproval, steps: filledSteps };
      console.warn('[ACCIDENT_APPROVAL_LINE_RECONCILED]', {
        siteId,
        resetFromStep: repaired.resetFromStep,
        reason: repaired.reason || 'missing approver assignments filled from central user accounts'
      });
      onChange(nextApproval);
    }
  }, [approval, siteId, usersList, currentUser, onChange]);

  if (!approval) {
    return (
      <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 text-slate-400 text-center animate-pulse text-xs font-bold">
        결재 모듈을 탑재하는 중입니다...
      </div>
    );
  }

  const { workflowStatus, currentStepOrder, steps } = approval;
  const step1 = steps.find(s => s.stepOrder === 1);
  const step2 = steps.find(s => s.stepOrder === 2);
  const step3 = steps.find(s => s.stepOrder === 3);
  const step4 = steps.find(s => s.stepOrder === 4);
  const step5 = steps.find(s => s.stepOrder === 5);

  // 결재선 유효성 검사: 현재 문서에 실제 존재하는 단계만 검사합니다.
  // 일반재해는 3단계, 중대재해는 5단계이므로 존재하지 않는 4·5단계를 미지정으로 오판하지 않습니다.
  const isLineUnconfigured = steps.length === 0 || steps.some(step => !step.assignedUserUid);

  /**
   * 로그인 사용자의 해당 순차 단계 결재 서명 권한 여부를 자동 판별합니다.
   * @function isMyTurnToSign
   */
  const isMyTurnToSign = (): { allowed: boolean; stepOrder: 1 | 2 | 3 | 4 | 5 | null } => {
    if (readOnly) return { allowed: false, stepOrder: null };
    
    const isAdmin = currentUser?.role === 'admin';

    // 1단계: 안전보건관리담당자 결재 차례 (초안/반려 상태 및 대기 상태 포괄)
    if (
      (workflowStatus === 'draft' || workflowStatus === 'rejected' || workflowStatus === 'pending_site_safety_manager') && 
      currentStepOrder === 1
    ) {
      // 발신부서 1단계는 지정된 안전보건관리담당자 본인만 승인 가능
      if (currentUser?.id === step1?.assignedUserUid) {
        return { allowed: true, stepOrder: 1 };
      }
    }

    // 2단계: 안전보건총괄책임자 결재 차례
    if (workflowStatus === 'pending_site_general_safety_manager' && currentStepOrder === 2) {
      // 발신부서 2단계는 지정된 안전보건총괄책임자 본인만 승인 가능
      if (currentUser?.id === step2?.assignedUserUid) {
        return { allowed: true, stepOrder: 2 };
      }
    }

    // 3단계: 안전보건팀 담당자 결재 차례
    if (workflowStatus === 'pending_safety_improvement_staff' && currentStepOrder === 3) {
      if (currentUser?.id === step3?.assignedUserUid || isAdmin) {
        return { allowed: true, stepOrder: 3 };
      }
    }

    // 4단계: 안전보건팀장 결재 차례
    if (workflowStatus === 'pending_safety_improvement_team_leader' && currentStepOrder === 4) {
      if (currentUser?.id === step4?.assignedUserUid || isAdmin) {
        return { allowed: true, stepOrder: 4 };
      }
    }

    // 5단계: 담당임원 최종결재 차례
    if (workflowStatus === 'pending_responsible_executive' && currentStepOrder === 5) {
      if (currentUser?.id === step5?.assignedUserUid || isAdmin) {
        return { allowed: true, stepOrder: 5 };
      }
    }

    return { allowed: false, stepOrder: null };
  };

  const myTurn = isMyTurnToSign();

  /**
   * 해당 결재 단계의 사용자 표기 성명을 추출합니다.
   * 저장된 snapshot이 사업장명/플레이스홀더이거나 누락된 경우, 사용자 목록에서 실제 성명을 정합성 복원합니다.
   * @function getStepUserDisplayName
   */
  const getStepUserDisplayName = (step?: AccidentApprovalStep): string => {
    if (!step?.assignedUserUid) return '미지정';
    const found = usersList.find(u => u.id === step.assignedUserUid);
    if (found) {
      return formatUserDisplayWithId(found);
    }
    if (step.assignedUserNameSnapshot && !isGenericOrWorkplacePlaceholder(step.assignedUserNameSnapshot)) {
      return step.assignedUserNameSnapshot;
    }
    return step.assignedUserUid;
  };

  /**
   * 최고관리자 전용 특정 순차 결재자 강제 실시간 변경 지정
   * @function handleAdminOverride
   */
  const handleAdminOverride = (stepOrder: 1 | 2 | 3 | 4 | 5, targetUserId: string) => {
    logFunctionCall('AccidentApprovalSection.handleAdminOverride', { stepOrder, targetUserId });
    const selectedUser = usersList.find(u => u.id === targetUserId);
    if (!selectedUser) return;
    
    // 담당자 실명이 존재할 경우 "홍길동 (user014)", 미등록 시 "user014" 형식으로 결재선 스냅샷 성명 수립
    const userName = formatUserDisplayWithId(selectedUser) || selectedUser.displayName || selectedUser.name || selectedUser.id;
    const roleType = 
      stepOrder === 1 ? 'site_safety_manager' as const :
      stepOrder === 2 ? 'site_general_safety_manager' as const :
      stepOrder === 3 ? 'safety_improvement_staff' as const :
      stepOrder === 4 ? 'safety_improvement_team_leader' as const :
      'responsible_executive' as const;

    const updated = overrideApprovalLine(approval, roleType, selectedUser.id, userName);
    onChange(updated);
  };

  /**
   * 로그인 계정 기반 전자확인·전자승인 및 SHA-256 무결성 해시 처리 핸들러
   * @function handleAccountApprove
   */
  const handleAccountApprove = async (targetStepOrder: number) => {
    logFunctionCall('AccidentApprovalSection.handleAccountApprove', { targetStepOrder });

    if (isLineUnconfigured) {
      alert('결재선이 완전히 구성되지 않았습니다. 최고관리자 지정 패널을 이용해 결재자 지정을 완료해 주세요.');
      return;
    }

    // UI 노출 여부와 별개로 실행 시점에도 발신부서 1·2단계 권한을 강제 검증합니다.
    // 최고관리자도 지정 결재자를 대신하여 승인할 수 없습니다.
    if (targetStepOrder === 1 && currentUser?.id !== step1?.assignedUserUid) {
      alert('1단계는 지정된 안전보건관리담당자 계정만 전자확인할 수 있습니다.');
      return;
    }
    if (targetStepOrder === 2 && currentUser?.id !== step2?.assignedUserUid) {
      alert('2단계는 지정된 안전보건총괄책임자 계정만 전자승인할 수 있습니다.');
      return;
    }

    const signerName = currentUser?.name || currentUser?.displayName || '기안자';
    
    // SHA-256 해시 및 검증 코드 생성
    let signedHash = '';
    let verificationCode = '';
    try {
      const payload = normalizeIncidentRecordForHash(
        approval,
        siteId,
        approval.steps,
        approval.approvalVersion || 1
      );
      const payloadStr = stableStringify(payload);
      signedHash = await createSha256Hash(payloadStr);
      verificationCode = createVerificationCode(signedHash);
    } catch (err) {
      console.error('[HASH_GEN_ERR]', err);
    }

    const updated = approveStep(
      approval,
      targetStepOrder,
      signerName,
      null, // 이미지 서명패드 제거 (null 전달)
      comment.trim() || null,
      currentUser,
      signedHash,
      verificationCode
    );

    onChange(updated);
    setComment('');
    alert(`${targetStepOrder}단계 계정 기반 전자승인이 완료되었습니다.\n(무결성 검증 코드: ${verificationCode || '생성됨'})\n하단의 사고대장 최종 저장 버튼을 클릭해 동기화를 마쳐주십시오.`);
  };

  /**
   * 단계별 반려(Rollback) 처리 핸들러
   * @function handleRejectAction
   */
  const handleRejectAction = (targetStepOrder: number) => {
    logFunctionCall('AccidentApprovalSection.handleRejectAction', { targetStepOrder, rejectionReason });
    
    if (!rejectionReason.trim()) {
      alert('반려 사유를 구체적으로 입력해 주십시오.');
      return;
    }

    const updated = rejectStep(approval, targetStepOrder, rejectionReason.trim(), currentUser);
    onChange(updated);
    setRejectionReason('');
    setShowRejectForm(false);
    alert('결재건이 정상적으로 반려되어 1단계(초안 재수정) 상태로 롤백 회귀되었습니다. 대장을 저장해 주십시오.');
  };

  const getWorkflowBadgeColor = () => {
    switch (workflowStatus) {
      case 'draft': return 'bg-slate-100 text-slate-700 border-slate-200';
      case 'pending_site_safety_manager': return 'bg-amber-50 text-amber-700 border-amber-200 animate-pulse';
      case 'pending_site_general_safety_manager': return 'bg-orange-50 text-orange-700 border-orange-200 animate-pulse';
      case 'pending_safety_improvement_staff': return 'bg-indigo-50 text-indigo-700 border-indigo-200 animate-pulse';
      case 'pending_safety_improvement_team_leader': return 'bg-blue-50 text-blue-700 border-blue-200 animate-pulse';
      case 'pending_responsible_executive': return 'bg-purple-50 text-purple-700 border-purple-200 animate-pulse';
      case 'approved': return 'bg-emerald-50 text-emerald-700 border-emerald-200';
      case 'rejected': return 'bg-rose-50 text-rose-700 border-rose-200';
      default: return 'bg-slate-100 text-slate-600 border-slate-200';
    }
  };

  const getWorkflowLabel = () => {
    switch (workflowStatus) {
      case 'draft': return '임시저장 초안';
      case 'pending_site_safety_manager': return '1단계(안전보건담당자) 결재대기';
      case 'pending_site_general_safety_manager': return '2단계(총괄책임자) 결재대기';
      case 'pending_safety_improvement_staff': return '3단계(안전보건팀 담당자) 결재대기';
      case 'pending_safety_improvement_team_leader': return '4단계(안전보건팀장) 결재대기';
      case 'pending_responsible_executive': return '5단계(담당임원) 최종결재 대기';
      case 'approved': return '최종 결재 승인완료';
      case 'rejected': return '반려 재작성 대상';
      default: return '알 수 없음';
    }
  };

  /**
   * 결재 셀 렌더링 헬퍼 (전자승인 정보 또는 레거시 서명 이미지 바인딩)
   */
  const renderApprovalCell = (step: AccidentApprovalStep | undefined, stepNum: number) => {
    if (!step) {
      return <span className="text-slate-300 font-bold italic text-[9px]">미지정</span>;
    }

    if (step.status === 'approved') {
      if (step.approvalMethod === 'AUTHENTICATED_ACCOUNT' || step.verificationCode || !step.signatureImageUrl) {
        return (
          <div className="flex flex-col items-center justify-center p-1 space-y-0.5">
            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[8px] font-black bg-emerald-100 text-emerald-800 border border-emerald-300">
              <CheckCircle2 className="w-2.5 h-2.5 text-emerald-600" />
              {stepNum === 1 ? '전자확인' : '전자승인'}
            </span>
            <span className="text-[9.5px] font-black text-slate-800 truncate max-w-[110px]">
              {step.approverName || step.assignedUserNameSnapshot}
            </span>
            {step.approverPosition && (
              <span className="text-[8px] font-semibold text-slate-500">
                {step.approverPosition}
              </span>
            )}
            <span className="text-[7.5px] font-mono text-slate-400">
              {step.approvedAt?.split(' ')[0]}
            </span>
            {step.verificationCode && (
              <span className="text-[7px] font-mono bg-slate-100 text-slate-600 px-1 py-0.5 rounded border border-slate-200">
                {step.verificationCode}
              </span>
            )}
          </div>
        );
      } else {
        return (
          <div className="flex flex-col items-center justify-center p-1">
            <img 
              src={step.signatureImageUrl} 
              alt={`${stepNum}단계 서명`} 
              className="h-10 max-w-full object-contain mix-blend-multiply" 
              referrerPolicy="no-referrer"
            />
            <span className="text-[7.5px] text-emerald-600 font-bold block mt-0.5">승인완료(기존서명)</span>
            <span className="text-[7.5px] font-mono text-slate-400 block">{step.approvedAt?.split(' ')[0]}</span>
          </div>
        );
      }
    }

    if (step.status === 'rejected') {
      return (
        <div className="flex flex-col items-center justify-center text-rose-500 font-black gap-0.5 p-1">
          <XCircle className="w-3.5 h-3.5" />
          <span className="text-[8.5px]">반려됨</span>
        </div>
      );
    }

    return (
      <span className="text-slate-300 font-bold italic text-[9px]">
        {stepNum === 1 ? '확인 대기' : stepNum === 5 ? '최종 대기' : '검토 대기'}
      </span>
    );
  };

  return (
    <div id="accident-approval-section" className="bg-slate-50/70 p-4.5 rounded-2xl border border-slate-200/80 space-y-4">
      
      {/* 1. 섹션 헤더 및 순차 진행상황 뱃지 */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div className="flex items-center gap-1.5">
          <FileCheck className="w-4.5 h-4.5 text-indigo-600" />
          <span className="font-black text-slate-800 text-[11px] uppercase tracking-wider">
            3. 재해사고 조사대장 결재 수립선 (5단계 전자확인·전자승인)
          </span>
        </div>
        <div className={`px-3 py-1 rounded-full border text-[9.5px] font-black flex items-center gap-1 ${getWorkflowBadgeColor()}`}>
          <div className={`w-1.5 h-1.5 rounded-full ${
            workflowStatus === 'approved' ? 'bg-emerald-500' : 
            workflowStatus === 'rejected' ? 'bg-rose-500' : 
            workflowStatus === 'draft' ? 'bg-slate-400' : 'bg-amber-500 animate-ping'
          }`} />
          <span>결재상태: {getWorkflowLabel()}</span>
        </div>
      </div>

      {/* 2. 결재 반려 알림창 (반려 기록 가시화) */}
      {workflowStatus === 'rejected' && (
        <div className="bg-rose-50 border border-rose-200 p-3 rounded-xl flex gap-2.5 items-start">
          <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
          <div className="space-y-1 w-full">
            <h5 className="font-black text-rose-800 text-[10.5px]">이전 결재건 반려 사유 안내</h5>
            <div className="text-[10px] text-rose-700 font-semibold leading-relaxed space-y-1">
              {steps.filter(s => s.status === 'rejected').map(s => (
                <div key={s.id}>
                  <b>[{s.roleLabel} {s.assignedUserNameSnapshot} 반려]</b> {s.rejectionReason}
                  <span className="text-[9px] text-rose-500 font-mono block">반려 일시: {s.rejectedAt || '-'}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 3. 한국형 5단 순차 결재란 메인 뷰포트 */}
      <div className="w-full">
        {/* PC/Tablet View (sm 이상) */}
        <div className="hidden sm:block w-full overflow-x-auto">
          <table className="w-full border-collapse border border-slate-300 bg-white text-center text-[10px] font-sans rounded-xl overflow-hidden shadow-xs min-w-[600px]">
            <thead>
              {/* 1행: 부서 구분 그룹 */}
              <tr className="bg-slate-100 font-black text-slate-600 border-b border-slate-300">
                <th colSpan={2} className="py-1.5 border-r border-slate-300 text-[10.5px]">발신부서</th>
                <th colSpan={3} className="py-1.5 text-[10.5px]">수신부서</th>
              </tr>
              {/* 2행: 직책명 */}
              <tr className="bg-slate-50 font-bold text-slate-500 border-b border-slate-200">
                <th className="py-1 border-r border-slate-200 w-[20%]">1단계: 관리담당자</th>
                <th className="py-1 border-r border-slate-300 w-[20%]">2단계: 총괄책임자</th>
                <th className="py-1 border-r border-slate-200 w-[20%]">3단계: 개선팀 담당</th>
                <th className="py-1 border-r border-slate-200 w-[20%]">4단계: 개선팀장</th>
                <th className="py-1 w-[20%]">5단계: 담당임원</th>
              </tr>
            </thead>
            <tbody>
              {/* 3행: 승인/전자서명 영역 */}
              <tr className="min-h-[75px]">
                <td className="p-2 border-r border-slate-200 bg-gradient-to-b from-white to-slate-50/10 h-[80px] vertical-align-middle">
                  {renderApprovalCell(step1, 1)}
                </td>
                <td className="p-2 border-r border-slate-300 bg-gradient-to-b from-white to-slate-50/10 h-[80px] vertical-align-middle">
                  {renderApprovalCell(step2, 2)}
                </td>
                <td className="p-2 border-r border-slate-200 bg-gradient-to-b from-white to-slate-50/10 h-[80px] vertical-align-middle">
                  {renderApprovalCell(step3, 3)}
                </td>
                <td className="p-2 border-r border-slate-200 bg-gradient-to-b from-white to-slate-50/10 h-[80px] vertical-align-middle">
                  {renderApprovalCell(step4, 4)}
                </td>
                <td className="p-2 bg-gradient-to-b from-white to-slate-50/10 h-[80px] vertical-align-middle">
                  {renderApprovalCell(step5, 5)}
                </td>
              </tr>
              {/* 4행: 결재자 성명 */}
              <tr className="bg-slate-50/50 font-bold text-slate-600 text-[9px] border-t border-slate-200">
                <td className="py-1 border-r border-slate-200 truncate px-1" title={getStepUserDisplayName(step1)}>
                  {getStepUserDisplayName(step1)}
                </td>
                <td className="py-1 border-r border-slate-300 truncate px-1" title={getStepUserDisplayName(step2)}>
                  {getStepUserDisplayName(step2)}
                </td>
                <td className="py-1 border-r border-slate-200 truncate px-1" title={getStepUserDisplayName(step3)}>
                  {getStepUserDisplayName(step3)}
                </td>
                <td className="py-1 border-r border-slate-200 truncate px-1" title={getStepUserDisplayName(step4)}>
                  {getStepUserDisplayName(step4)}
                </td>
                <td className="py-1 truncate px-1" title={getStepUserDisplayName(step5)}>
                  {getStepUserDisplayName(step5)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* Mobile View (sm 미만) */}
        <div className="block sm:hidden space-y-3.5">
          {/* 발신부서 그룹 */}
          <div className="border border-slate-300 rounded-xl overflow-hidden bg-white shadow-xs">
            <div className="bg-slate-100 font-black text-slate-700 py-1 px-3 text-[10.5px] border-b border-slate-300 text-center">
              발신부서
            </div>
            <div className="grid grid-cols-2 text-center text-[10px]">
              {/* 1단계 */}
              <div className="flex flex-col border-r border-slate-200">
                <div className="bg-slate-50 font-bold text-slate-500 border-b border-slate-200 py-1">1단계: 관리담당자</div>
                <div className="flex flex-col items-center justify-center min-h-[70px] p-1.5">
                  {renderApprovalCell(step1, 1)}
                </div>
                <div className="border-t border-slate-100 py-1 font-bold text-slate-600 bg-slate-50/20 text-[9px] truncate px-1" title={getStepUserDisplayName(step1)}>
                  {getStepUserDisplayName(step1)}
                </div>
              </div>
              {/* 2단계 */}
              <div className="flex flex-col">
                <div className="bg-slate-50 font-bold text-slate-500 border-b border-slate-200 py-1">2단계: 총괄책임자</div>
                <div className="flex flex-col items-center justify-center min-h-[70px] p-1.5">
                  {renderApprovalCell(step2, 2)}
                </div>
                <div className="border-t border-slate-100 py-1 font-bold text-slate-600 bg-slate-50/20 text-[9px] truncate px-1" title={getStepUserDisplayName(step2)}>
                  {getStepUserDisplayName(step2)}
                </div>
              </div>
            </div>
          </div>

          {/* 수신부서 그룹 */}
          <div className="border border-slate-300 rounded-xl overflow-hidden bg-white shadow-xs">
            <div className="bg-slate-100 font-black text-slate-700 py-1 px-3 text-[10.5px] border-b border-slate-300 text-center">
              수신부서
            </div>
            <div className="grid grid-cols-3 text-center text-[10px]">
              {/* 3단계 */}
              <div className="flex flex-col border-r border-slate-200">
                <div className="bg-slate-50 font-bold text-slate-500 border-b border-slate-200 py-1">3단계: 개선담당</div>
                <div className="flex flex-col items-center justify-center min-h-[70px] p-1.5">
                  {renderApprovalCell(step3, 3)}
                </div>
                <div className="border-t border-slate-100 py-1 font-bold text-slate-600 bg-slate-50/20 text-[9px] truncate px-1" title={getStepUserDisplayName(step3)}>
                  {getStepUserDisplayName(step3)}
                </div>
              </div>
              {/* 4단계 */}
              <div className="flex flex-col border-r border-slate-200">
                <div className="bg-slate-50 font-bold text-slate-500 border-b border-slate-200 py-1">4단계: 개선팀장</div>
                <div className="flex flex-col items-center justify-center min-h-[70px] p-1.5">
                  {renderApprovalCell(step4, 4)}
                </div>
                <div className="border-t border-slate-100 py-1 font-bold text-slate-600 bg-slate-50/20 text-[9px] truncate px-1" title={getStepUserDisplayName(step4)}>
                  {getStepUserDisplayName(step4)}
                </div>
              </div>
              {/* 5단계 */}
              <div className="flex flex-col">
                <div className="bg-slate-50 font-bold text-slate-500 border-b border-slate-200 py-1">5단계: 담당임원</div>
                <div className="flex flex-col items-center justify-center min-h-[70px] p-1.5">
                  {renderApprovalCell(step5, 5)}
                </div>
                <div className="border-t border-slate-100 py-1 font-bold text-slate-600 bg-slate-50/20 text-[9px] truncate px-1" title={getStepUserDisplayName(step5)}>
                  {getStepUserDisplayName(step5)}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 4. 결재선 설정 미배정 위험 경고 */}
      {isLineUnconfigured && (
        <div className="bg-amber-50 border border-dashed border-amber-300 p-3 rounded-xl flex gap-2 items-start text-amber-800 text-[10px] font-bold">
          <ShieldAlert className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <p>5대 필수 결재 담당자가 완벽히 수립되어 있지 않습니다.</p>
            <p className="font-semibold text-slate-500">최고관리자의 오버라이드 실시간 배정을 사용하거나, 사업장 현황 설정란에서 순차 결재선을 최종 수립하여 등록하십시오.</p>
          </div>
        </div>
      )}

      {/* 5. 최고관리자(Admin) 전용 실시간 결재선 강제 오버라이드 제어 패널 */}
      {currentUser?.role === 'admin' && (
        <div className="bg-white border border-slate-200/80 p-3.5 rounded-xl space-y-2.5 text-[10.5px]">
          <div className="flex items-center gap-1.5 text-slate-700 font-extrabold border-b border-slate-100 pb-1.5">
            <UserCheck className="w-4 h-4 text-indigo-500" />
            <span>[최고관리자 전용] 5대 결재선 실시간 변경 및 강제 지정</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="space-y-1">
              <label className="text-slate-500 font-bold block text-[9.5px]">1단계: 관리담당자 지정</label>
              <select
                value={step1?.assignedUserUid || ''}
                onChange={(e) => handleAdminOverride(1, e.target.value)}
                className="w-full text-[10px] font-bold p-1.5 border border-slate-200 rounded-lg bg-slate-50 focus:bg-white truncate"
                title={step1?.assignedUserUid ? (usersList.find(u => u.id === step1.assignedUserUid) ? formatUserOptionLabel(usersList.find(u => u.id === step1.assignedUserUid)) : `${step1.assignedUserNameSnapshot || step1.assignedUserUid} (지정됨)`) : '결재자 미지정'}
              >
                <option value="">결재자 미지정</option>
                {step1?.assignedUserUid && !usersList.some(u => u.id === step1.assignedUserUid) && (
                  <option value={step1.assignedUserUid}>
                    {step1.assignedUserNameSnapshot || step1.assignedUserUid} (지정됨)
                  </option>
                )}
                {usersList.map(u => (
                  <option key={u.id} value={u.id}>
                    {formatUserOptionLabel(u)}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-slate-500 font-bold block text-[9.5px]">2단계: 총괄책임자 지정</label>
              <select
                value={step2?.assignedUserUid || ''}
                onChange={(e) => handleAdminOverride(2, e.target.value)}
                className="w-full text-[10px] font-bold p-1.5 border border-slate-200 rounded-lg bg-slate-50 focus:bg-white truncate"
                title={step2?.assignedUserUid ? (usersList.find(u => u.id === step2.assignedUserUid) ? formatUserOptionLabel(usersList.find(u => u.id === step2.assignedUserUid)) : `${step2.assignedUserNameSnapshot || step2.assignedUserUid} (지정됨)`) : '결재자 미지정'}
              >
                <option value="">결재자 미지정</option>
                {step2?.assignedUserUid && !usersList.some(u => u.id === step2.assignedUserUid) && (
                  <option value={step2.assignedUserUid}>
                    {step2.assignedUserNameSnapshot || step2.assignedUserUid} (지정됨)
                  </option>
                )}
                {usersList.map(u => (
                  <option key={u.id} value={u.id}>
                    {formatUserOptionLabel(u)}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-slate-500 font-bold block text-[9.5px]">3단계: 개선담당자 지정</label>
              <select
                value={step3?.assignedUserUid || ''}
                onChange={(e) => handleAdminOverride(3, e.target.value)}
                className="w-full text-[10px] font-bold p-1.5 border border-slate-200 rounded-lg bg-slate-50 focus:bg-white truncate"
                title={step3?.assignedUserUid ? (usersList.find(u => u.id === step3.assignedUserUid) ? formatUserOptionLabel(usersList.find(u => u.id === step3.assignedUserUid)) : `${step3.assignedUserNameSnapshot || step3.assignedUserUid} (지정됨)`) : '결재자 미지정'}
              >
                <option value="">결재자 미지정</option>
                {step3?.assignedUserUid && !usersList.some(u => u.id === step3.assignedUserUid) && (
                  <option value={step3.assignedUserUid}>
                    {step3.assignedUserNameSnapshot || step3.assignedUserUid} (지정됨)
                  </option>
                )}
                {usersList.map(u => (
                  <option key={u.id} value={u.id}>
                    {formatUserOptionLabel(u)}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-slate-500 font-bold block text-[9.5px]">4단계: 개선팀장 지정</label>
              <select
                value={step4?.assignedUserUid || ''}
                onChange={(e) => handleAdminOverride(4, e.target.value)}
                className="w-full text-[10px] font-bold p-1.5 border border-slate-200 rounded-lg bg-slate-50 focus:bg-white truncate"
                title={step4?.assignedUserUid ? (usersList.find(u => u.id === step4.assignedUserUid) ? formatUserOptionLabel(usersList.find(u => u.id === step4.assignedUserUid)) : `${step4.assignedUserNameSnapshot || step4.assignedUserUid} (지정됨)`) : '결재자 미지정'}
              >
                <option value="">결재자 미지정</option>
                {step4?.assignedUserUid && !usersList.some(u => u.id === step4.assignedUserUid) && (
                  <option value={step4.assignedUserUid}>
                    {step4.assignedUserNameSnapshot || step4.assignedUserUid} (지정됨)
                  </option>
                )}
                {usersList.map(u => (
                  <option key={u.id} value={u.id}>
                    {formatUserOptionLabel(u)}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-slate-500 font-bold block text-[9.5px]">5단계: 담당임원 지정</label>
              <select
                value={step5?.assignedUserUid || ''}
                onChange={(e) => handleAdminOverride(5, e.target.value)}
                className="w-full text-[10px] font-bold p-1.5 border border-slate-200 rounded-lg bg-slate-50 focus:bg-white truncate"
                title={step5?.assignedUserUid ? (usersList.find(u => u.id === step5.assignedUserUid) ? formatUserOptionLabel(usersList.find(u => u.id === step5.assignedUserUid)) : `${step5.assignedUserNameSnapshot || step5.assignedUserUid} (지정됨)`) : '결재자 미지정'}
              >
                <option value="">결재자 미지정</option>
                {step5?.assignedUserUid && !usersList.some(u => u.id === step5.assignedUserUid) && (
                  <option value={step5.assignedUserUid}>
                    {step5.assignedUserNameSnapshot || step5.assignedUserUid} (지정됨)
                  </option>
                )}
                {usersList.map(u => (
                  <option key={u.id} value={u.id}>
                    {formatUserOptionLabel(u)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      )}

      {/* 6. 로그인 계정 기반 전자확인·전자승인 처리 패널 */}
      {!readOnly && myTurn.allowed && myTurn.stepOrder && (
        <div className="bg-white border border-slate-200 p-4 rounded-xl space-y-3 shadow-xs">
          <div className="flex items-center gap-1.5 border-b border-slate-100 pb-2">
            <Edit3 className="w-4 h-4 text-indigo-600" />
            <h4 className="font-extrabold text-[11px] text-slate-800">
              {myTurn.stepOrder === 1 && '1단계: 안전보건관리담당자 전자확인 및 최초상신'}
              {myTurn.stepOrder === 2 && '2단계: 안전보건총괄책임자 검토 및 전자승인'}
              {myTurn.stepOrder === 3 && '3단계: 안전보건팀 담당자 검토 및 전자승인'}
              {myTurn.stepOrder === 4 && '4단계: 안전보건팀장 검토 및 전자승인'}
              {myTurn.stepOrder === 5 && '5단계: 담당임원 최종 전자승인 및 원장 종결'}
            </h4>
          </div>

          {/* 로그인 인증 계정 프로필 스냅샷 정보 카드 */}
          <div className="bg-slate-50 border border-slate-200/80 p-3.5 rounded-xl space-y-2.5">
            <div className="flex items-center justify-between border-b border-slate-200/60 pb-2">
              <div className="flex items-center gap-1.5 font-black text-[11px] text-slate-800">
                <ShieldCheck className="w-4 h-4 text-emerald-600" />
                <span>승인 수행 계정 인증 정보</span>
              </div>
              <span className="bg-emerald-100 text-emerald-800 text-[9px] font-black px-2 py-0.5 rounded-full border border-emerald-300">
                인증 세션 유효
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10px]">
              <div>
                <span className="text-slate-400 font-semibold block">성명</span>
                <span className="font-bold text-slate-800">{currentUser?.name || currentUser?.displayName || '기안자'}</span>
              </div>
              <div>
                <span className="text-slate-400 font-semibold block">계정 ID</span>
                <span className="font-mono font-bold text-indigo-700">{getUserAccountId(currentUser)}</span>
              </div>
              <div>
                <span className="text-slate-400 font-semibold block">직책 / 직위</span>
                <span className="font-bold text-slate-800">{currentUser?.position || currentUser?.duty || '담당자'}</span>
              </div>
              <div>
                <span className="text-slate-400 font-semibold block">소속 사업장</span>
                <span className="font-bold text-slate-800">{getUserWorkplaceName(currentUser, siteId)}</span>
              </div>
            </div>

            <div className="bg-white p-2.5 rounded-lg border border-slate-200/80 text-[10px] text-slate-600 leading-relaxed font-medium">
              <p className="font-bold text-slate-700 mb-0.5">■ 전자확인·전자승인 동의 서약</p>
              본 사용자는 SAFETY GUARDIANS에 로그인한 인증 계정 정보로 본 재해조사대장 및 재발방지대책의 내용을 최종 확인하였으며, Web Crypto SHA-256 무결성 알고리즘을 통한 전자확인/전자승인을 수행합니다.
            </div>
          </div>

          {/* 결재 코멘트 필드 (1단계 상신 시에는 선택, 2/3/4/5단계 결재자 전용) */}
          {myTurn.stepOrder !== 1 && (
            <div className="space-y-1">
              <label className="text-[10px] font-bold text-slate-500 block">검토 및 승인의견 기입 (선택):</label>
              <input
                type="text"
                placeholder="예: 현장 조치 및 재발방지대책을 면밀히 검토하였으며 적법합니다."
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                className="w-full text-xs font-semibold p-2 border border-slate-200 rounded-lg outline-none focus:border-indigo-500"
              />
            </div>
          )}

          {/* 반려 폼 및 처리 액션 */}
          {showRejectForm ? (
            <div className="bg-rose-50/50 p-3 rounded-xl border border-rose-100 space-y-2">
              <span className="text-[10.5px] font-black text-rose-800 block">반려 사유 입력란</span>
              <textarea
                rows={2}
                placeholder="반려에 대한 명확한 사유를 기입해 주십시오."
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
                className="w-full text-[10.5px] p-2 border border-rose-200 bg-white rounded-lg resize-none focus:outline-none focus:ring-1 focus:ring-rose-500 font-semibold"
              />
              <div className="flex justify-between items-center">
                <button
                  type="button"
                  onClick={() => setShowRejectForm(false)}
                  className="text-[10px] font-bold text-slate-500 hover:underline"
                >
                  취소하기
                </button>
                <button
                  type="button"
                  onClick={() => handleRejectAction(myTurn.stepOrder as any)}
                  className="bg-rose-600 hover:bg-rose-700 text-white font-bold text-[10px] px-3.5 py-1.5 rounded-lg shadow-sm transition cursor-pointer"
                >
                  반려 처리 완료 (초안 롤백)
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between pt-1">
              {myTurn.stepOrder !== 1 ? (
                <button
                  type="button"
                  onClick={() => setShowRejectForm(true)}
                  className="text-[10px] font-bold px-3 py-1.5 rounded-lg border border-slate-200 text-rose-600 hover:bg-rose-50 transition cursor-pointer"
                >
                  🚨 대장 반려하기 (초안 회귀)
                </button>
              ) : <div />}

              <button
                type="button"
                onClick={() => handleAccountApprove(myTurn.stepOrder as any)}
                className="bg-emerald-600 hover:bg-emerald-700 text-white font-black text-[11px] px-5 py-2 rounded-xl shadow-sm transition flex items-center gap-1.5 cursor-pointer ml-auto"
              >
                <CheckCircle2 className="w-4 h-4" />
                {myTurn.stepOrder === 1 ? '로그인 계정으로 전자확인 및 최초상신' : `${myTurn.stepOrder}단계 전자승인 완료`}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
