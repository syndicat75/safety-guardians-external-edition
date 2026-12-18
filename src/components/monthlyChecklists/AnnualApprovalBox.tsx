/**
 * @file AnnualApprovalBox.tsx
 * @description 월별 점검표 연간 결재 워크플로우(상신, 총괄책임자 서명승인, 반려, 개정 이력)를 처리하는 서명/결재함 컴포넌트입니다.
 */

import React, { useState } from 'react';
import { 
  FileCheck, 
  Send, 
  CheckCircle, 
  XCircle, 
  Lock, 
  RotateCcw, 
  AlertTriangle, 
  History, 
  ShieldCheck,
  ChevronDown,
  ChevronUp
} from 'lucide-react';
import { MonthlyChecklistAnnualRecord } from '../../types/monthlyChecklist';
import { SignaturePad } from '../SignaturePad';
import { canManageMonthlyApproval, canSubmitMonthlyApproval, isMonthlyHeadOffice } from '../../services/monthlyChecklistService';
import { logFunctionCall, logEvent } from '../../utils/logger';

interface AnnualApprovalBoxProps {
  record: MonthlyChecklistAnnualRecord;
  currentUser: any;
  isReadyForSubmission: boolean;
  serverConfirmed: boolean;
  validationErrors: string[];
  requiredMonthsCount: number;
  onSubmitForApproval: (userName: string) => Promise<void>;
  onApproveByGeneralManager: (approverInfo: {
    approverUid: string;
    approverName: string;
    approverPosition: string;
    signatureDataUrl?: string;
    approvalComment?: string;
  }) => Promise<void>;
  onReturnRecord: (reason: string) => Promise<void>;
  onRequestRevision: (reason: string) => Promise<void>;
}

/**
 * @function AnnualApprovalBox
 * @description 연간 결재 결재란, 서명 상태, 승인/반려 모달 및 개정 이력 표시 레이아웃입니다.
 */
export const AnnualApprovalBox: React.FC<AnnualApprovalBoxProps> = ({
  record,
  currentUser,
  isReadyForSubmission,
  serverConfirmed,
  validationErrors,
  requiredMonthsCount,
  onSubmitForApproval,
  onApproveByGeneralManager,
  onReturnRecord,
  onRequestRevision,
}) => {
  logFunctionCall('AnnualApprovalBox', { recordId: record.id, approvalStatus: record.approvalStatus });

  const [showApprovalModal, setShowApprovalModal] = useState(false);
  const [showReturnModal, setShowReturnModal] = useState(false);
  const [showRevisionModal, setShowRevisionModal] = useState(false);
  const [showHistoryModal, setShowHistoryModal] = useState(false);

  const approverName = currentUser?.name || currentUser?.displayName || '';
  const approverPosition = currentUser?.role === 'admin' || currentUser?.role === 'super_admin' ? '최고관리자(본사)' : '안전보건총괄책임자';
  const [approvalComment, setApprovalComment] = useState('이상없이 적정하여 승인함.');
  const [isAgreedToApprove, setIsAgreedToApprove] = useState(false);

  const [returnReason, setReturnReason] = useState('');
  const [revisionReason, setRevisionReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const isHQ = isMonthlyHeadOffice(record.workplaceId);
  const canSubmit = canSubmitMonthlyApproval(currentUser, record.workplaceId);
  const isGeneralManager = serverConfirmed && canManageMonthlyApproval(currentUser, record.workplaceId);
  const canApproveCurrent = isGeneralManager && (!isHQ || (record.submittedByUid === 'admin01' && !!record.submittedByAuthUid && record.submittedByAuthUid !== currentUser?.authUid));

  const handleApproveSubmit = async () => {
    logFunctionCall('AnnualApprovalBox.handleApproveSubmit');
    if (!canApproveCurrent || record.approvalStatus !== 'pending_approval') return;
    if (!isAgreedToApprove) {
      alert('전자승인 확인 항목에 체크해 주세요.');
      return;
    }

    setSubmitting(true);
    try {
      await onApproveByGeneralManager({
        approverUid: currentUser?.id || 'admin',
        approverName,
        approverPosition,
        approvalComment,
      });
      setShowApprovalModal(false);
      logEvent('APPROVAL', 'Approved annual checklist via account electronic confirmation.');
    } catch (e: any) {
      alert(`승인 처리 중 오류가 발생했습니다: ${e.message}`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleReturnSubmit = async () => {
    logFunctionCall('AnnualApprovalBox.handleReturnSubmit');
    if (!isGeneralManager || record.approvalStatus !== 'pending_approval') return;
    if (!returnReason.trim()) {
      alert('반려 사유를 입력해주세요.');
      return;
    }

    setSubmitting(true);
    try {
      await onReturnRecord(returnReason);
      setShowReturnModal(false);
      setReturnReason('');
      logEvent('APPROVAL', 'Returned annual checklist successfully.');
    } catch (e: any) {
      alert(`반려 처리 중 오류가 발생했습니다: ${e.message}`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevisionSubmit = async () => {
    logFunctionCall('AnnualApprovalBox.handleRevisionSubmit');
    if (!revisionReason.trim()) {
      alert('개정 사유를 입력해주세요.');
      return;
    }

    setSubmitting(true);
    try {
      await onRequestRevision(revisionReason);
      setShowRevisionModal(false);
      setRevisionReason('');
      logEvent('REVISION', 'Created new revision snapshot.');
    } catch (e: any) {
      alert(`개정 신청 중 오류가 발생했습니다: ${e.message}`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 my-6">
      {/* 결재란 헤더 */}
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200">
        <div className="flex items-center gap-3">
          <div className="p-2.5 bg-blue-50 text-blue-600 rounded-lg">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-lg font-bold text-slate-900">{isHQ ? '본사 연간 결재 (admin01 → admin)' : '연간 결재 및 안전보건총괄책임자 승인'}</h3>
              {record.isLocked && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-700 border border-slate-300">
                  <Lock className="w-3 h-3 text-slate-500" />
                  문서 잠금 (수정불가)
                </span>
              )}
              {record.revisionNumber > 0 && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-800 border border-amber-300">
                  <RotateCcw className="w-3 h-3 text-amber-600" />
                  개정 {record.revisionNumber}차
                </span>
              )}
            </div>
            <p className="text-sm text-slate-500">
              {isHQ ? 'admin01이 월별 점검을 완료하고 상신하면 admin이 최종 전자승인합니다.' : '관리 대상 월 점검 완료 후 총괄책임자 전자승인 시 연간 대장이 최종 확정 및 잠금 처리됩니다.'}
            </p>
            <p className="text-xs text-slate-500 mt-1">연간 결재 대상: {requiredMonthsCount}개월 (관리기간 이전 월 제외)</p>
          </div>
        </div>

        {/* 결재 상태 태그 */}
        <div className="flex items-center gap-2">
          {record.approvalStatus === 'draft' && (
            <span className="px-3 py-1 bg-slate-100 text-slate-700 font-semibold text-sm rounded-lg border border-slate-300">
              작성중 (상신 대기)
            </span>
          )}
          {record.approvalStatus === 'pending_approval' && (
            <span className="px-3 py-1 bg-amber-100 text-amber-800 font-semibold text-sm rounded-lg border border-amber-300 animate-pulse">
              {isHQ ? '결재 대기 (admin 승인 필요)' : '결재 대기 (총괄책임자 승인 필요)'}
            </span>
          )}
          {record.approvalStatus === 'approved' && (
            <span className="px-3 py-1 bg-emerald-100 text-emerald-800 font-semibold text-sm rounded-lg border border-emerald-300 flex items-center gap-1">
              <CheckCircle className="w-4 h-4 text-emerald-600" />
              최종 승인 완료 (결재 필)
            </span>
          )}
          {record.approvalStatus === 'returned' && (
            <span className="px-3 py-1 bg-rose-100 text-rose-800 font-semibold text-sm rounded-lg border border-rose-300 flex items-center gap-1">
              <XCircle className="w-4 h-4 text-rose-600" />
              보완 반려됨
            </span>
          )}

          {record.revisionHistory && record.revisionHistory.length > 0 && (
            <button
              onClick={() => setShowHistoryModal(true)}
              className="px-3 py-1.5 bg-slate-50 hover:bg-slate-100 text-slate-700 font-medium text-xs rounded-lg border border-slate-300 transition flex items-center gap-1.5"
            >
              <History className="w-3.5 h-3.5 text-slate-500" />
              개정이력 ({record.revisionHistory.length})
            </button>
          )}
        </div>
      </div>

      {/* 반려 사유 경고 박스 (반려 시) */}
      {record.approvalStatus === 'returned' && record.returnReason && (
        <div className="mt-4 p-4 bg-rose-50 border border-rose-200 rounded-lg flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
          <div>
            <h4 className="font-semibold text-rose-900 text-sm">반려 사유 (결재 보완 요청)</h4>
            <p className="text-sm text-rose-700 mt-0.5">{record.returnReason}</p>
            <p className="text-xs text-rose-500 mt-1">
              반려 일시: {record.returnedAt ? new Date(record.returnedAt).toLocaleString('ko-KR') : '-'}
            </p>
          </div>
        </div>
      )}

      {/* 결재란 직인 도장 카드 및 액션 버튼 그리드 */}
      <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* 1. 담당 작성자 */}
        <div className="border border-slate-200 rounded-lg p-3 bg-slate-50/50 flex flex-col justify-between">
          <div>
            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">작성 / 상신자</span>
            <div className="mt-2 text-sm font-semibold text-slate-800">
              {record.submittedByName || (isHQ ? '본사 작성·상신 담당 (admin01)' : '안전보건관리자')}
            </div>
            <p className="text-xs text-slate-500 mt-1">
              {record.submittedAt ? new Date(record.submittedAt).toLocaleDateString('ko-KR') : '상신 대기'}
            </p>
          </div>
          <div className="mt-3 pt-2 border-t border-slate-200 flex items-center justify-between">
            <span className="text-xs text-slate-500">상신 상태</span>
            <span className="text-xs font-semibold text-blue-600">
              {record.submittedAt ? '상신 완료' : '미상신'}
            </span>
          </div>
        </div>

        {/* 2. 안전보건총괄책임자 승인란 */}
        <div className="border border-slate-200 rounded-lg p-3 bg-slate-50/50 flex flex-col justify-between">
          <div>
            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">{isHQ ? '본사 최종 승인 (admin)' : '안전보건총괄책임자 승인'}</span>
            {record.generalManagerAccountApproval ? (
              <div className="mt-2 space-y-1">
                <div className="flex items-center gap-1.5 font-bold text-sm text-slate-900">
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                  {record.generalManagerAccountApproval.approverName} ({record.generalManagerAccountApproval.approverPosition})
                </div>
                <div className="text-xs text-slate-600">
                  계정: <span className="font-semibold text-slate-800">{record.generalManagerAccountApproval.approverAccountId}</span>
                </div>
                <div className="text-[11px] text-slate-500">
                  승인일시: {new Date(record.generalManagerAccountApproval.approvedAt).toLocaleString('ko-KR')}
                </div>
                <div className="inline-block px-2 py-0.5 bg-emerald-50 text-emerald-800 font-mono text-[10px] rounded border border-emerald-200">
                  확인코드: {record.generalManagerAccountApproval.verificationCode}
                </div>
              </div>
            ) : record.generalManagerApproval ? (
              <div className="mt-2 flex items-center gap-3">
                {record.generalManagerApproval.signatureDataUrl && (
                  <img
                    src={record.generalManagerApproval.signatureDataUrl}
                    alt="총괄책임자 서명"
                    className="h-10 max-w-[120px] object-contain border border-slate-200 rounded bg-white p-0.5"
                  />
                )}
                <div>
                  <p className="text-sm font-bold text-slate-900">
                    {record.generalManagerApproval.approverName} ({record.generalManagerApproval.approverPosition})
                  </p>
                  <p className="text-xs text-slate-500">
                    {new Date(record.generalManagerApproval.approvedAt).toLocaleDateString('ko-KR')} 승인 (기존 서명)
                  </p>
                </div>
              </div>
            ) : (
              <div className="mt-2 text-sm text-slate-400 italic">
                {record.approvalStatus === 'pending_approval' ? (isHQ ? 'admin 최종 승인 대기' : '총괄책임자 결재 승인 대기') : '미결재'}
              </div>
            )}
          </div>
          <div className="mt-3 pt-2 border-t border-slate-200 flex items-center justify-between">
            <span className="text-xs text-slate-500">결재 여부</span>
            <span className="text-xs font-semibold text-emerald-600">
              {record.generalManagerAccountApproval || record.generalManagerApproval ? '전자승인 완료 (결재 필)' : '미결재'}
            </span>
          </div>
        </div>

        {/* 3. 액션 컨트롤 버튼 구역 */}
        <div className="border border-blue-100 rounded-lg p-3 bg-blue-50/30 flex flex-col justify-center gap-2">
          {/* A. 작성중/반려 상태 -> 상신 버튼 */}
          {(record.approvalStatus === 'draft' || record.approvalStatus === 'returned') && !record.isLocked && !canSubmit && <p className="text-xs text-slate-600">본사 작성 및 상신은 admin01 계정에서 진행합니다.</p>}
          {(record.approvalStatus === 'draft' || record.approvalStatus === 'returned') && !record.isLocked && canSubmit && (
            <div>
              <button
                disabled={!isReadyForSubmission || !serverConfirmed || submitting}
                onClick={async () => {
                  if (confirm(isHQ ? '본사 연간 점검 결과를 admin에게 결재 상신하시겠습니까?' : '관리 대상 월의 점검 결과를 안전보건총괄책임자에게 결재 상신하시겠습니까?')) {
                    setSubmitting(true);
                    try { await onSubmitForApproval(currentUser?.name || '안전관리자'); }
                    catch (e: any) { alert('서버 상신 실패: ' + (e?.message || e)); }
                    finally { setSubmitting(false); }
                  }
                }}
                className={`w-full py-2.5 px-4 rounded-lg font-bold text-sm flex items-center justify-center gap-2 transition shadow-sm ${
                  isReadyForSubmission
                    ? 'bg-blue-600 hover:bg-blue-700 text-white'
                    : 'bg-slate-200 text-slate-400 cursor-not-allowed'
                }`}
              >
                <Send className="w-4 h-4" />
                {isHQ ? '본사 연간 대장 결재 상신 (admin01)' : '연간 대장 결재 상신'}
              </button>
              {!isReadyForSubmission && validationErrors.length > 0 && (
                <p className="text-xs text-rose-600 mt-1.5 font-medium">
                  * 미작성 월 또는 서명 누락 항목이 있어 상신할 수 없습니다 ({validationErrors.length}건).
                </p>
              )}
            </div>
          )}

          {/* B. 결재 대기 상태 -> 총괄책임자 승인 및 반려 버튼 */}
          {record.approvalStatus === 'pending_approval' && !isGeneralManager && <p className="text-xs text-slate-600">{serverConfirmed ? (isHQ ? 'admin 최종 승인 대기' : '해당 사업장 총괄책임자 승인 대기') : '기기에만 저장된 상신 기록 · 서버 복구 필요'}</p>}
          {record.approvalStatus === 'pending_approval' && isGeneralManager && (
            <div className="flex flex-col gap-2">
              <button
                disabled={!canApproveCurrent || submitting}
                onClick={() => setShowApprovalModal(true)}
                className="w-full py-2 px-3 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm rounded-lg flex items-center justify-center gap-2 shadow-sm transition"
              >
                <CheckCircle className="w-4 h-4" />
                {isHQ ? '본사 최종 전자승인 (admin)' : '총괄책임자 전자서명 승인'}
              </button>
              {isHQ && !canApproveCurrent && <p className="text-xs text-amber-700">이전 상신 기록은 admin01 인증 상신이 확인되지 않습니다. 반려 후 다시 상신해 주세요.</p>}
              <button
                onClick={() => setShowReturnModal(true)}
                className="w-full py-2 px-3 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-300 font-semibold text-xs rounded-lg flex items-center justify-center gap-1.5 transition"
              >
                <XCircle className="w-4 h-4 text-rose-600" />
                보완 사항 반려
              </button>
            </div>
          )}

          {/* C. 승인완료 & 잠금 상태 -> 개정 이력 작성 버튼 */}
          {record.isLocked && serverConfirmed && (isGeneralManager || currentUser?.role === 'admin' || currentUser?.role === 'super_admin') && (
            <div>
              <button
                onClick={() => setShowRevisionModal(true)}
                className="w-full py-2.5 px-3 bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs rounded-lg flex items-center justify-center gap-1.5 shadow-sm transition"
              >
                <RotateCcw className="w-4 h-4" />
                대장 개정 (잠금해제 및 수정)
              </button>
              <p className="text-[11px] text-slate-500 mt-1 text-center">
                * 개정 사유 작성 후 스냅샷을 남기고 수정할 수 있습니다.
              </p>
            </div>
          )}
        </div>
      </div>

      {/* ------------------------------------------------------------- */}
      {/* 1. 총괄책임자 전자서명 승인 모달 */}
      {/* ------------------------------------------------------------- */}
      {showApprovalModal && canApproveCurrent && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-6 border border-slate-200 animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                <FileCheck className="w-5 h-5 text-emerald-600" />
                {isHQ ? '본사 최고관리자 최종 결재 승인' : '안전보건총괄책임자 최종 결재 승인'}
              </h3>
              <button
                onClick={() => setShowApprovalModal(false)}
                className="text-slate-400 hover:text-slate-600 font-bold"
              >
                ✕
              </button>
            </div>

            <div className="mt-4 space-y-4">
              {/* 승인자 계정 정보 안내 박스 */}
              <div className="p-3 bg-emerald-50/60 border border-emerald-200 rounded-lg text-xs space-y-1.5 text-slate-800">
                <div className="font-bold text-emerald-900 flex items-center gap-1">
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                  현재 로그인 결재 승인 계정 (성명·직책 변경 불가)
                </div>
                <div className="grid grid-cols-2 gap-2 pt-1 border-t border-emerald-200/60 text-slate-700">
                  <div>
                    <span className="text-slate-500">계정 ID:</span>{' '}
                    <span className="font-semibold text-slate-900">{currentUser?.accountId || currentUser?.id || currentUser?.email || 'admin'}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">성명:</span>{' '}
                    <span className="font-semibold text-slate-900">{approverName}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">직책:</span>{' '}
                    <span className="font-semibold text-slate-900">{approverPosition}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">권한:</span>{' '}
                    <span className="font-semibold text-slate-900">{approverPosition}</span>
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">총괄책임자 성명</label>
                <input
                  type="text"
                  value={approverName}
                  readOnly
                  className="w-full text-sm border border-slate-300 rounded-lg p-2 font-medium"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">직위/직책</label>
                <input
                  type="text"
                  value={approverPosition}
                  readOnly
                  className="w-full text-sm border border-slate-300 rounded-lg p-2 font-medium"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">승인 의견 / 지시사항</label>
                <input
                  type="text"
                  value={approvalComment}
                  onChange={(e) => setApprovalComment(e.target.value)}
                  className="w-full text-sm border border-slate-300 rounded-lg p-2 font-medium"
                  placeholder="예: 이상없이 적정하여 승인함."
                />
              </div>

              {/* 전자승인 동의 체크박스 */}
              <div className="border border-slate-300 rounded-lg p-3 bg-slate-50">
                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isAgreedToApprove}
                    onChange={(e) => setIsAgreedToApprove(e.target.checked)}
                    className="w-4 h-4 mt-0.5 text-emerald-600 rounded focus:ring-emerald-500"
                  />
                  <span className="text-xs font-bold text-slate-800 leading-snug">
                    {isHQ ? '본인(admin)은 본사 연간 점검 내역을 확인하였으며, 위 로그인 계정으로 전자승인합니다.' : '본인(안전보건총괄책임자)은 관리 대상 월 점검 내역을 종합 확인하였으며, 위 로그인 계정으로 전자승인합니다.'}
                  </span>
                </label>
              </div>
            </div>

            <div className="mt-6 flex items-center justify-end gap-3 pt-3 border-t border-slate-200">
              <button
                onClick={() => setShowApprovalModal(false)}
                className="px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100 rounded-lg transition"
              >
                취소
              </button>
              <button
                disabled={submitting || !isAgreedToApprove}
                onClick={handleApproveSubmit}
                className={`px-5 py-2 text-sm font-bold text-white rounded-lg shadow transition flex items-center gap-1.5 ${
                  isAgreedToApprove ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-slate-300 cursor-not-allowed'
                }`}
              >
                <CheckCircle className="w-4 h-4" />
                {submitting ? '전자승인 처리중...' : '최종 전자승인 완료'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------- */}
      {/* 2. 반려 사유 작성 모달 */}
      {/* ------------------------------------------------------------- */}
      {showReturnModal && isGeneralManager && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-6 border border-slate-200">
            <h3 className="text-lg font-bold text-slate-900 pb-2 border-b border-slate-200 flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-rose-600" />
              결재 대장 보완 반려
            </h3>

            <div className="mt-4">
              <label className="block text-xs font-bold text-slate-700 mb-1">반려 및 보완 요구 사유</label>
              <textarea
                rows={4}
                value={returnReason}
                onChange={(e) => setReturnReason(e.target.value)}
                placeholder="예: 7월 점검 항목 중 소화기 축압 상태 누락 건 보완 필요"
                className="w-full text-sm border border-slate-300 rounded-lg p-2.5 focus:outline-none focus:ring-2 focus:ring-rose-500"
              />
            </div>

            <div className="mt-6 flex items-center justify-end gap-3 pt-3 border-t border-slate-200">
              <button
                onClick={() => setShowReturnModal(false)}
                className="px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100 rounded-lg"
              >
                취소
              </button>
              <button
                disabled={submitting || !returnReason.trim()}
                onClick={handleReturnSubmit}
                className="px-5 py-2 text-sm font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-lg shadow"
              >
                {submitting ? '처리중...' : '반려 처리'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------- */}
      {/* 3. 대장 개정 사유 작성 모달 */}
      {/* ------------------------------------------------------------- */}
      {showRevisionModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-6 border border-slate-200">
            <h3 className="text-lg font-bold text-slate-900 pb-2 border-b border-slate-200 flex items-center gap-2">
              <RotateCcw className="w-5 h-5 text-amber-600" />
              연간 대장 개정 신청
            </h3>

            <p className="text-xs text-slate-500 mt-2">
              현재 대장 데이터는 버전 스냅샷으로 보존되며, 문서 잠금이 해제되어 수정할 수 있습니다.
            </p>

            <div className="mt-4">
              <label className="block text-xs font-bold text-slate-700 mb-1">개정 사유</label>
              <textarea
                rows={4}
                value={revisionReason}
                onChange={(e) => setRevisionReason(e.target.value)}
                placeholder="예: 신규 소화기 추가 비치에 따른 9월~12월 점검 설비 목록 재구성"
                className="w-full text-sm border border-slate-300 rounded-lg p-2.5 focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
            </div>

            <div className="mt-6 flex items-center justify-end gap-3 pt-3 border-t border-slate-200">
              <button
                onClick={() => setShowRevisionModal(false)}
                className="px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100 rounded-lg"
              >
                취소
              </button>
              <button
                disabled={submitting || !revisionReason.trim()}
                onClick={handleRevisionSubmit}
                className="px-5 py-2 text-sm font-bold text-white bg-amber-600 hover:bg-amber-700 rounded-lg shadow"
              >
                {submitting ? '개정 처리중...' : '개정 승인 및 수정'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------- */}
      {/* 4. 개정 이력 조회 모달 */}
      {/* ------------------------------------------------------------- */}
      {showHistoryModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-lg w-full p-6 border border-slate-200">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                <History className="w-5 h-5 text-blue-600" />
                연간 대장 개정 히스토리
              </h3>
              <button onClick={() => setShowHistoryModal(false)} className="text-slate-400 hover:text-slate-600">
                ✕
              </button>
            </div>

            <div className="mt-4 max-h-[350px] overflow-y-auto space-y-3">
              {record.revisionHistory?.map((hist, idx) => (
                <div key={idx} className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-sm">
                  <div className="flex items-center justify-between font-bold text-slate-800">
                    <span>개정 {hist.revisionNumber}차</span>
                    <span className="text-xs text-slate-500">
                      {new Date(hist.snapshotAt).toLocaleString('ko-KR')}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 mt-1">개정 사유: {hist.reason}</p>
                  <p className="text-[11px] text-slate-400 mt-1">개정 작성자: {hist.snapshotByName}</p>
                </div>
              ))}
            </div>

            <div className="mt-4 pt-3 border-t border-slate-200 text-right">
              <button
                onClick={() => setShowHistoryModal(false)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-xs rounded-lg"
              >
                닫기
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
