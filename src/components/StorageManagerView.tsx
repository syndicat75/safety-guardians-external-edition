/**
 * @file StorageManagerView.tsx
 * @description SAFETY GUARDIANS 관리자 전용 로컬 저장공간 및 안전 캐시 관리 화면입니다.
 *
 * [주요 기능]
 * 1. localStorage 및 IndexedDB 저장공간 실측 및 브라우저 Quota 분석 (Firestore 읽기 0 최적화)
 * 2. 3등급 보안 체계(SAFE_CACHE, CONDITIONAL, PROTECTED)에 따른 투명한 캐시 분류
 * 3. 3가지 안전 정리 모드 (만료 캐시 정리 / 과거 문항표 이관 정리 / 전체 안전 캐시 정리)
 * 4. 세부 Key별 선택 정리 (PROTECTED 항목은 절대 선택 불가 처리)
 * 5. 현재 2026-Q4 문항표, 미동기화 점검초안, 업무일지, 서명, Firebase 인증 데이터 절대 보호
 * 6. "Firestore 원본 데이터는 삭제되지 않습니다" 안전 보장 알림
 */

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { CurrentUser } from '../types';
import { isUserAdmin } from '../utils/authHelper';
import {
  analyzeStorageUsage,
  cleanupExpiredSafeCaches,
  cleanupPastTemplateCaches,
  cleanupAllSafeCaches,
  cleanupSelectedKeys,
  formatBytes,
  StorageAnalysisReport,
  StorageKeyItem,
  CleanupResult
} from '../utils/storageManagerService';
import { logFunctionCall, logEvent } from '../utils/logger';
import {
  HardDrive,
  Database,
  Trash2,
  RefreshCw,
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  CheckCircle2,
  Lock,
  Layers,
  Search,
  Filter,
  Info,
  Check,
  X,
  Clock,
  Sparkles,
  ArrowRight,
  Server,
  Archive,
  BarChart3
} from 'lucide-react';

interface StorageManagerViewProps {
  currentUser: CurrentUser | null;
  showToast: (message: string, type: 'success' | 'error' | 'info') => void;
}

interface ConfirmModalState {
  isOpen: boolean;
  actionType: 'EXPIRED' | 'PAST_TEMPLATES' | 'ALL_SAFE' | 'SELECTED';
  targetKeys: string[];
  estimatedFreedBytes: number;
  title: string;
  description: string;
}

export const StorageManagerView: React.FC<StorageManagerViewProps> = ({
  currentUser,
  showToast
}) => {
  const [report, setReport] = useState<StorageAnalysisReport | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [actionProcessing, setActionProcessing] = useState<boolean>(false);

  // 필터 및 검색
  const [safetyFilter, setSafetyFilter] = useState<'ALL' | 'SAFE_CACHE' | 'CONDITIONAL' | 'PROTECTED'>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());

  // 모달 상태
  const [confirmModal, setConfirmModal] = useState<ConfirmModalState>({
    isOpen: false,
    actionType: 'EXPIRED',
    targetKeys: [],
    estimatedFreedBytes: 0,
    title: '',
    description: ''
  });
  const [resultModal, setResultModal] = useState<{
    isOpen: boolean;
    result: CleanupResult | null;
  }>({
    isOpen: false,
    result: null
  });

  const isAdmin = isUserAdmin(currentUser);

  // 저장공간 분석 로드
  const loadAnalysis = useCallback(async (isManualRefresh = false) => {
    logFunctionCall('StorageManagerView.loadAnalysis', { isManualRefresh });
    if (isManualRefresh) setRefreshing(true);
    else setLoading(true);

    try {
      const data = await analyzeStorageUsage();
      setReport(data);
      if (isManualRefresh) {
        showToast('저장공간 분석이 최신 상태로 갱신되었습니다.', 'info');
      }
    } catch (err) {
      console.error('[STORAGE_VIEW] Analysis error:', err);
      showToast('저장공간 분석 중 오류가 발생했습니다.', 'error');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadAnalysis();
  }, [loadAnalysis]);

  // 필터링된 키 목록
  const filteredKeys = useMemo(() => {
    if (!report) return [];
    return report.allKeys.filter((item) => {
      // 1. 안전 등급 필터
      if (safetyFilter !== 'ALL' && item.safetyLevel !== safetyFilter) {
        return false;
      }
      // 2. 검색어 필터
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchKey = item.key.toLowerCase().includes(q);
        const matchLabel = item.label.toLowerCase().includes(q);
        const matchCat = item.category.toLowerCase().includes(q);
        const matchDesc = item.description.toLowerCase().includes(q);
        return matchKey || matchLabel || matchCat || matchDesc;
      }
      return true;
    });
  }, [report, safetyFilter, searchQuery]);

  // 정리 가능한 키 수 및 용량 (체크박스 선택용)
  const selectableKeys = useMemo(() => {
    return filteredKeys.filter((k) => !k.isProtected && k.canDelete);
  }, [filteredKeys]);

  const allSelectableChecked = useMemo(() => {
    if (selectableKeys.length === 0) return false;
    return selectableKeys.every((k) => selectedKeys.has(k.key));
  }, [selectableKeys, selectedKeys]);

  // 전체 선택 / 해제 토글
  const handleToggleSelectAll = () => {
    const next = new Set(selectedKeys);
    if (allSelectableChecked) {
      selectableKeys.forEach((k) => next.delete(k.key));
    } else {
      selectableKeys.forEach((k) => next.add(k.key));
    }
    setSelectedKeys(next);
  };

  // 단일 선택 토글
  const handleToggleKey = (key: string, isProtected: boolean) => {
    if (isProtected) return; // 보호 데이터는 선택 불가
    const next = new Set(selectedKeys);
    if (next.has(key)) {
      next.delete(key);
    } else {
      next.add(key);
    }
    setSelectedKeys(next);
  };

  // 선택된 키들의 총 용량 계산
  const selectedFreedBytes = useMemo(() => {
    if (!report) return 0;
    let sum = 0;
    for (const item of report.allKeys) {
      if (selectedKeys.has(item.key) && !item.isProtected) {
        sum += item.sizeBytes;
      }
    }
    return sum;
  }, [report, selectedKeys]);

  // 확인 모달 열기 핸들러
  const openConfirmModal = (
    type: 'EXPIRED' | 'PAST_TEMPLATES' | 'ALL_SAFE' | 'SELECTED',
    title: string,
    description: string,
    keys: string[],
    estimatedBytes: number
  ) => {
    setConfirmModal({
      isOpen: true,
      actionType: type,
      targetKeys: keys,
      estimatedFreedBytes: estimatedBytes,
      title,
      description
    });
  };

  // 실제 정리 실행
  const executeCleanup = async () => {
    if (!confirmModal.isOpen) return;
    setActionProcessing(true);
    setConfirmModal((prev) => ({ ...prev, isOpen: false }));

    try {
      let result: CleanupResult;

      switch (confirmModal.actionType) {
        case 'EXPIRED':
          result = await cleanupExpiredSafeCaches();
          break;
        case 'PAST_TEMPLATES':
          result = await cleanupPastTemplateCaches();
          break;
        case 'ALL_SAFE':
          result = await cleanupAllSafeCaches();
          break;
        case 'SELECTED':
          result = await cleanupSelectedKeys(confirmModal.targetKeys);
          setSelectedKeys(new Set());
          break;
      }

      setResultModal({
        isOpen: true,
        result
      });

      // 데이터 재분석
      await loadAnalysis(false);
      logEvent('STORAGE_CLEANUP_SUCCESS', `Action: ${confirmModal.actionType}, Freed: ${result.freedFormatted}`);
    } catch (err: any) {
      console.error('[STORAGE_VIEW] Cleanup failed:', err);
      showToast(`정리 중 오류가 발생했습니다: ${err.message || '알 수 없는 오류'}`, 'error');
    } finally {
      setActionProcessing(false);
    }
  };

  // 비관리자 접근 차단 가드
  if (!isAdmin) {
    return (
      <div className="min-h-[70vh] flex flex-col items-center justify-center p-6 text-center">
        <div className="w-16 h-16 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center mb-4 shadow-sm border border-rose-100">
          <Lock className="w-8 h-8" />
        </div>
        <h2 className="text-xl font-bold text-slate-800 mb-2">관리자 전용 기능입니다</h2>
        <p className="text-sm text-slate-500 max-w-md">
          로컬 저장공간 및 캐시 관리는 시스템 보안과 데이터 정합성 보장을 위해 본사 최고 관리자만 접근할 수 있습니다.
        </p>
      </div>
    );
  }

  // 브라우저 5MB 기준 사용률 계산 (로컬스토리지 대략치)
  const LOCAL_STORAGE_CAPACITY_BYTES = 5 * 1024 * 1024;
  const localStorageUsagePercent = report
    ? Math.min(100, Math.round((report.totalLocalStorageBytes / LOCAL_STORAGE_CAPACITY_BYTES) * 100))
    : 0;

  return (
    <div className="space-y-6 pb-16 max-w-7xl mx-auto px-3 sm:px-6">
      {/* 1. 상단 타이틀 및 액션 헤더 */}
      <div className="bg-white rounded-2xl p-5 sm:p-6 border border-slate-200/80 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-3 mb-1">
            <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center shadow-xs">
              <HardDrive className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
                캐시 및 저장공간 관리
              </h1>
              <p className="text-xs sm:text-sm text-slate-500 font-medium">
                로컬스토리지 용량 초과(QuotaExceeded)를 예방하고 안전한 캐시만 선별 정리합니다.
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {report?.lastAutoCleanup && (
            <div className="hidden lg:flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-50 text-emerald-700 text-xs font-semibold border border-emerald-200/60">
              <Clock className="w-3.5 h-3.5" />
              <span>최근 자동 정리: {new Date(report.lastAutoCleanup.lastCleanupAt).toLocaleDateString('ko-KR')}</span>
              <span className="font-bold">({report.lastAutoCleanup.freedFormatted} 확보)</span>
            </div>
          )}

          <button
            onClick={() => loadAnalysis(true)}
            disabled={refreshing || actionProcessing}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 transition active:scale-95 disabled:opacity-50"
            title="Firestore 요청 없이 로컬 저장공간만 재분석합니다."
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin text-indigo-600' : ''}`} />
            <span>저장공간 다시 분석</span>
          </button>
        </div>
      </div>

      {/* 2. 안전 보장 안내 배너 (User Constraint: Firestore 원본 보존 & 미동기화 데이터 보호) */}
      <div className="bg-gradient-to-r from-blue-50 via-indigo-50/50 to-slate-50 rounded-2xl p-4 sm:p-5 border border-blue-200/70 shadow-xs flex items-start gap-3.5">
        <ShieldCheck className="w-5 h-5 text-indigo-600 shrink-0 mt-0.5" />
        <div className="text-xs sm:text-sm text-slate-700 space-y-1">
          <div className="font-bold text-slate-900 flex flex-wrap items-center gap-2">
            <span>클라우드 원본 및 현장 업무데이터 안전 보장</span>
            <span className="px-2 py-0.5 rounded text-[11px] font-extrabold bg-indigo-100 text-indigo-800">
              절대 localStorage.clear() 사용 안 함
            </span>
          </div>
          <p className="text-slate-600 leading-relaxed">
            캐시를 정리하더라도 <strong>Cloud Firestore의 원본 데이터는 절대 삭제되지 않습니다.</strong> 또한
            <strong> 미동기화 점검초안, 안전보건 업무일지, 전자서명, 작성 중인 문항표, Firebase 로그인 세션</strong>은
            절대 보호되어 안전하게 유지됩니다.
          </p>
        </div>
      </div>

      {/* 3. 저장공간 요약 카드 4종 */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* 카드 1: SAFETY GUARDIANS localStorage 총 사용량 */}
        <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs hover:shadow-sm transition">
          <div className="flex items-center justify-between text-slate-500 mb-2">
            <span className="text-xs font-bold uppercase tracking-wider">로컬스토리지 사용량</span>
            <Database className="w-4 h-4 text-indigo-500" />
          </div>
          <div className="flex items-baseline gap-2 mb-2">
            <span className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">
              {loading ? '계산 중...' : report?.totalLocalStorageFormatted}
            </span>
            <span className="text-xs text-slate-400 font-semibold">/ 약 5.0 MB</span>
          </div>
          {/* 프로그레스 바 */}
          <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden mb-1.5">
            <div
              className={`h-full rounded-full transition-all duration-500 ${
                localStorageUsagePercent >= 80
                  ? 'bg-rose-500'
                  : localStorageUsagePercent >= 60
                  ? 'bg-amber-500'
                  : 'bg-indigo-600'
              }`}
              style={{ width: `${Math.min(100, Math.max(5, localStorageUsagePercent))}%` }}
            />
          </div>
          <div className="flex justify-between items-center text-[11px] text-slate-500 font-medium">
            <span>사용률 약 {localStorageUsagePercent}%</span>
            <span>{report?.keyCount || 0}개 항목</span>
          </div>
        </div>

        {/* 카드 2: 브라우저 전체 스토리지 견적 (navigator.storage.estimate) */}
        <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs hover:shadow-sm transition">
          <div className="flex items-center justify-between text-slate-500 mb-2">
            <span className="text-xs font-bold uppercase tracking-wider">브라우저 전체 스토리지</span>
            <Server className="w-4 h-4 text-slate-500" />
          </div>
          {report?.browserEstimate.supported ? (
            <>
              <div className="flex items-baseline gap-2 mb-2">
                <span className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">
                  {report.browserEstimate.usageFormatted}
                </span>
                <span className="text-xs text-slate-400 font-semibold">
                  / {report.browserEstimate.quotaFormatted}
                </span>
              </div>
              <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden mb-1.5">
                <div
                  className="h-full rounded-full bg-emerald-500 transition-all duration-500"
                  style={{ width: `${Math.min(100, Math.max(3, report.browserEstimate.usagePercent))}%` }}
                />
              </div>
              <div className="flex justify-between items-center text-[11px] text-slate-500 font-medium">
                <span>디스크 사용률 {report.browserEstimate.usagePercent}%</span>
                <span className="text-emerald-600 font-bold">브라우저 할당량 여유</span>
              </div>
            </>
          ) : (
            <div className="py-2">
              <span className="text-sm font-bold text-slate-600">브라우저 전체 저장 한도 확인 불가</span>
              <p className="text-[11px] text-slate-400 mt-1">
                현재 브라우저 환경이 navigator.storage.estimate API를 미지원합니다.
              </p>
            </div>
          )}
        </div>

        {/* 카드 3: 정리 가능 예상 용량 (SAFE_CACHE) */}
        <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs hover:shadow-sm transition">
          <div className="flex items-center justify-between text-slate-500 mb-2">
            <span className="text-xs font-bold uppercase tracking-wider">정리 가능 예상 공간</span>
            <Trash2 className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="flex items-baseline gap-2 mb-2">
            <span className="text-2xl sm:text-3xl font-black text-emerald-600 tracking-tight">
              {loading ? '계산 중...' : report?.cleanupEligibleFormatted}
            </span>
            <span className="text-xs text-emerald-700/70 font-semibold">안전 삭제 가능</span>
          </div>
          <p className="text-[11px] text-slate-500 leading-normal">
            과거 문항표 캐시, 만료된 목록/요약 캐시 및 타임스탬프 등 즉시 확보 가능한 용량입니다.
          </p>
        </div>

        {/* 카드 4: 보호 데이터 용량 (PROTECTED) */}
        <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs hover:shadow-sm transition">
          <div className="flex items-center justify-between text-slate-500 mb-2">
            <span className="text-xs font-bold uppercase tracking-wider">절대 보호 데이터</span>
            <ShieldAlert className="w-4 h-4 text-indigo-600" />
          </div>
          <div className="flex items-baseline gap-2 mb-2">
            <span className="text-2xl sm:text-3xl font-black text-indigo-700 tracking-tight">
              {loading ? '계산 중...' : report?.protectedFormatted}
            </span>
            <span className="text-xs text-indigo-700/70 font-semibold">자동 삭제 제외</span>
          </div>
          <p className="text-[11px] text-slate-500 leading-normal">
            미동기화 점검초안, 2026-Q4 현재 분기 문항표, 안전일지, 전자서명 및 로그인 세션입니다.
          </p>
        </div>
      </div>

      {/* 4. 3대 안전 정리 액션 컨트롤 바 */}
      <div className="bg-white rounded-2xl p-5 sm:p-6 border border-slate-200/80 shadow-sm space-y-4">
        <div>
          <h2 className="text-base sm:text-lg font-bold text-slate-900">안전 캐시 원클릭 정리</h2>
          <p className="text-xs sm:text-sm text-slate-500">
            필요에 맞추어 원하는 정리 범위를 선택하세요. 모든 기능은 중요한 업무데이터를 100% 보존합니다.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {/* 버튼 A: 만료된 캐시만 정리 */}
          <button
            onClick={() =>
              openConfirmModal(
                'EXPIRED',
                '만료된 캐시만 정리',
                '유효기간(TTL)이 경과한 목록 캐시 및 24시간이 지난 구형 동기화 타임스탬프를 정리합니다. 문항표와 업무데이터는 일체 변경되지 않습니다.',
                [],
                0
              )
            }
            disabled={actionProcessing || loading}
            className="flex flex-col items-start p-4 rounded-xl border border-slate-200 hover:border-slate-300 hover:bg-slate-50/80 transition text-left group"
          >
            <div className="flex items-center justify-between w-full mb-2">
              <span className="text-xs font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-700">모드 A</span>
              <Clock className="w-4 h-4 text-slate-400 group-hover:text-slate-600 transition" />
            </div>
            <span className="text-sm font-extrabold text-slate-900 mb-1">만료된 캐시만 정리</span>
            <span className="text-xs text-slate-500">
              오래된 타임스탬프와 만료된 조회 캐시만 가볍게 청소합니다.
            </span>
          </button>

          {/* 버튼 B: 과거 문항표 캐시 정리 */}
          <button
            onClick={() =>
              openConfirmModal(
                'PAST_TEMPLATES',
                '과거 문항표 캐시 정리',
                '현재 분기(2026-Q4)와 직전 분기(2026-Q3)를 제외한 과거 분기 문항표를 IndexedDB 대용량 저장소로 안전 이관한 후, 로컬스토리지에서만 제거하여 QuotaExceededError를 해소합니다.',
                [],
                0
              )
            }
            disabled={actionProcessing || loading}
            className="flex flex-col items-start p-4 rounded-xl border border-amber-200 bg-amber-50/40 hover:bg-amber-50 hover:border-amber-300 transition text-left group"
          >
            <div className="flex items-center justify-between w-full mb-2">
              <span className="text-xs font-bold px-2 py-0.5 rounded bg-amber-100 text-amber-800">모드 B (권장)</span>
              <Archive className="w-4 h-4 text-amber-600 group-hover:scale-110 transition" />
            </div>
            <span className="text-sm font-extrabold text-slate-900 mb-1">과거 문항표 캐시 정리</span>
            <span className="text-xs text-slate-600">
              현재 Q4 문항표는 철저히 보존하고, 과거 분기 문항만 IndexedDB로 이관 후 로컬을 비웁니다.
            </span>
          </button>

          {/* 버튼 C: 전체 안전 캐시 정리 */}
          <button
            onClick={() =>
              openConfirmModal(
                'ALL_SAFE',
                '전체 안전 캐시 정리',
                '삭제 가능한 모든 SAFE_CACHE 항목(과거 문항표, 요약 캐시, 공지/사고 캐시 등)을 일괄 정리합니다. PROTECTED 및 CONDITIONAL 데이터는 온전히 보존됩니다.',
                [],
                report?.cleanupEligibleBytes || 0
              )
            }
            disabled={actionProcessing || loading}
            className="flex flex-col items-start p-4 rounded-xl border border-indigo-200 bg-indigo-50/40 hover:bg-indigo-50 hover:border-indigo-300 transition text-left group"
          >
            <div className="flex items-center justify-between w-full mb-2">
              <span className="text-xs font-bold px-2 py-0.5 rounded bg-indigo-100 text-indigo-800">모드 C (최대 확보)</span>
              <Sparkles className="w-4 h-4 text-indigo-600 group-hover:scale-110 transition" />
            </div>
            <span className="text-sm font-extrabold text-slate-900 mb-1">전체 안전 캐시 정리</span>
            <span className="text-xs text-slate-600">
              삭제 가능한 안전 캐시 전체를 정리하여 최대 {report?.cleanupEligibleFormatted} 공간을 확보합니다.
            </span>
          </button>
        </div>
      </div>

      {/* 5. IndexedDB 스토리지 현황 (대용량 안전 저장소 분석) */}
      <div className="bg-white rounded-2xl p-5 sm:p-6 border border-slate-200/80 shadow-sm space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-teal-50 text-teal-600 flex items-center justify-center">
              <Database className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-bold text-slate-900">
                IndexedDB 대용량 저장소 현황 (SafetyGuardiansInspectionDB)
              </h2>
              <p className="text-xs text-slate-500">
                5MB 제한이 없는 브라우저 고용량 로컬 DB로, 문항표 원본과 오프라인 초안을 안전하게 격리 보관합니다.
              </p>
            </div>
          </div>
          <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-teal-50 text-teal-700 border border-teal-200">
            총 추산: {report?.indexedDB.estimatedFormatted}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <div className="bg-slate-50 p-3 rounded-xl border border-slate-200/60">
            <span className="text-[11px] text-slate-500 font-semibold block">문항표 템플릿</span>
            <span className="text-lg font-extrabold text-slate-900">{report?.indexedDB.templatesCount || 0}개</span>
          </div>
          <div className="bg-slate-50 p-3 rounded-xl border border-slate-200/60">
            <span className="text-[11px] text-slate-500 font-semibold block">점검 초안 (Draft)</span>
            <span className="text-lg font-extrabold text-slate-900">{report?.indexedDB.draftsCount || 0}건</span>
          </div>
          <div className="bg-slate-50 p-3 rounded-xl border border-slate-200/60">
            <span className="text-[11px] text-slate-500 font-semibold block">문항별 응답</span>
            <span className="text-lg font-extrabold text-slate-900">{report?.indexedDB.answersCount || 0}건</span>
          </div>
          <div className="bg-slate-50 p-3 rounded-xl border border-slate-200/60">
            <span className="text-[11px] text-slate-500 font-semibold block">현장 사진 원본</span>
            <span className="text-lg font-extrabold text-slate-900">{report?.indexedDB.photosCount || 0}장</span>
          </div>
          <div className="bg-slate-50 p-3 rounded-xl border border-slate-200/60">
            <span className="text-[11px] text-slate-500 font-semibold block">결재 전자서명</span>
            <span className="text-lg font-extrabold text-slate-900">{report?.indexedDB.signaturesCount || 0}건</span>
          </div>
          <div className="bg-slate-50 p-3 rounded-xl border border-slate-200/60">
            <span className="text-[11px] text-slate-500 font-semibold block">미동기화 전송 큐</span>
            <span className="text-lg font-extrabold text-slate-900">{report?.indexedDB.syncQueueCount || 0}건</span>
          </div>
        </div>
      </div>

      {/* 6. TOP 10 대용량 Key 분석 테이블 */}
      <div className="bg-white rounded-2xl p-5 sm:p-6 border border-slate-200/80 shadow-sm space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base sm:text-lg font-bold text-slate-900 flex items-center gap-2">
              <BarChart3 className="w-5 h-5 text-indigo-600" />
              <span>가장 큰 Key TOP 10 분석</span>
            </h2>
            <p className="text-xs text-slate-500">
              로컬 저장공간 점유율이 높은 상위 항목입니다. 민감한 데이터 내용은 화면에 일체 노출되지 않습니다.
            </p>
          </div>
          <span className="text-xs font-bold text-slate-500">용량 내림차순</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs sm:text-sm">
            <thead className="bg-slate-50 text-slate-500 text-[11px] font-bold uppercase tracking-wider border-y border-slate-200/80">
              <tr>
                <th className="py-2.5 px-3 w-12 text-center">순위</th>
                <th className="py-2.5 px-3">식별자 (Key)</th>
                <th className="py-2.5 px-3">분류 / 명칭</th>
                <th className="py-2.5 px-3 text-right">용량</th>
                <th className="py-2.5 px-3 text-center">안전 등급</th>
                <th className="py-2.5 px-3 text-center">정리 가능</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-medium">
              {report?.top10Keys.map((item, idx) => (
                <tr key={item.key} className="hover:bg-slate-50/60 transition">
                  <td className="py-3 px-3 text-center font-extrabold text-slate-400">
                    {idx + 1}
                  </td>
                  <td className="py-3 px-3 font-mono text-xs text-slate-800 break-all max-w-xs sm:max-w-md">
                    {item.key}
                  </td>
                  <td className="py-3 px-3 text-slate-700 whitespace-nowrap">
                    <span className="font-semibold">{item.label}</span>
                    <span className="text-[11px] text-slate-400 block">{item.category}</span>
                  </td>
                  <td className="py-3 px-3 text-right font-bold text-slate-900 whitespace-nowrap">
                    {item.sizeFormatted}
                  </td>
                  <td className="py-3 px-3 text-center whitespace-nowrap">
                    {item.safetyLevel === 'SAFE_CACHE' && (
                      <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                        SAFE_CACHE
                      </span>
                    )}
                    {item.safetyLevel === 'CONDITIONAL' && (
                      <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                        CONDITIONAL
                      </span>
                    )}
                    {item.safetyLevel === 'PROTECTED' && (
                      <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                        PROTECTED
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-3 text-center whitespace-nowrap">
                    {item.isProtected ? (
                      <span className="inline-flex items-center gap-1 text-[11px] text-indigo-700 font-bold">
                        <Lock className="w-3 h-3" />
                        <span>보호됨</span>
                      </span>
                    ) : item.canDelete ? (
                      <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 font-bold">
                        <Check className="w-3.5 h-3.5" />
                        <span>정리 가능</span>
                      </span>
                    ) : (
                      <span className="text-[11px] text-slate-400 font-medium">조건부</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* 7. Key별 상세 목록 및 체크박스 선택 정리 */}
      <div className="bg-white rounded-2xl p-5 sm:p-6 border border-slate-200/80 shadow-sm space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h2 className="text-base sm:text-lg font-bold text-slate-900">전체 스토리지 Key 상세 관리</h2>
            <p className="text-xs text-slate-500">
              원하는 키를 개별 선택하여 삭제할 수 있습니다. 보호 데이터는 선택할 수 없습니다.
            </p>
          </div>

          {/* 선택 정리 버튼 */}
          {selectedKeys.size > 0 && (
            <button
              onClick={() =>
                openConfirmModal(
                  'SELECTED',
                  '선택한 항목 정리',
                  `선택하신 ${selectedKeys.size}개 항목을 로컬 스토리지에서 삭제합니다. 클라우드 원본에는 영향을 주지 않습니다.`,
                  Array.from(selectedKeys),
                  selectedFreedBytes
                )
              }
              disabled={actionProcessing}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-bold bg-rose-600 hover:bg-rose-700 text-white shadow-xs transition active:scale-95"
            >
              <Trash2 className="w-4 h-4" />
              <span>선택 항목 정리 ({selectedKeys.size}개, {formatBytes(selectedFreedBytes)})</span>
            </button>
          )}
        </div>

        {/* 필터 탭 및 검색창 */}
        <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
          <div className="flex flex-wrap gap-1 p-1 rounded-xl bg-slate-100 text-xs font-semibold">
            <button
              onClick={() => setSafetyFilter('ALL')}
              className={`px-3 py-1.5 rounded-lg transition ${
                safetyFilter === 'ALL' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              전체 ({report?.allKeys.length || 0})
            </button>
            <button
              onClick={() => setSafetyFilter('SAFE_CACHE')}
              className={`px-3 py-1.5 rounded-lg transition ${
                safetyFilter === 'SAFE_CACHE'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              정리 가능 ({report?.allKeys.filter((k) => k.safetyLevel === 'SAFE_CACHE').length || 0})
            </button>
            <button
              onClick={() => setSafetyFilter('CONDITIONAL')}
              className={`px-3 py-1.5 rounded-lg transition ${
                safetyFilter === 'CONDITIONAL'
                  ? 'bg-amber-600 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              조건부 ({report?.allKeys.filter((k) => k.safetyLevel === 'CONDITIONAL').length || 0})
            </button>
            <button
              onClick={() => setSafetyFilter('PROTECTED')}
              className={`px-3 py-1.5 rounded-lg transition ${
                safetyFilter === 'PROTECTED'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              보호 대상 ({report?.allKeys.filter((k) => k.safetyLevel === 'PROTECTED').length || 0})
            </button>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Key 이름 또는 설명 검색..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-9 pr-3 py-1.5 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-hidden focus:border-indigo-500 focus:bg-white w-full sm:w-64"
            />
          </div>
        </div>

        {/* 상세 목록 테이블 */}
        <div className="overflow-x-auto border border-slate-200/80 rounded-xl max-h-[500px] overflow-y-auto">
          <table className="w-full text-left text-xs sm:text-sm">
            <thead className="bg-slate-50 text-slate-500 text-[11px] font-bold uppercase tracking-wider border-b border-slate-200 sticky top-0 z-10">
              <tr>
                <th className="py-2.5 px-3 w-10 text-center">
                  <input
                    type="checkbox"
                    checked={allSelectableChecked}
                    onChange={handleToggleSelectAll}
                    disabled={selectableKeys.length === 0}
                    className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer disabled:opacity-40"
                    title="정리 가능한 항목 전체 선택/해제"
                  />
                </th>
                <th className="py-2.5 px-3">Key 식별자</th>
                <th className="py-2.5 px-3">카테고리 및 명칭</th>
                <th className="py-2.5 px-3 text-right">크기</th>
                <th className="py-2.5 px-3">설명</th>
                <th className="py-2.5 px-3 text-center">상태</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-medium">
              {filteredKeys.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-slate-400 text-xs">
                    조건에 일치하는 로컬 스토리지 항목이 없습니다.
                  </td>
                </tr>
              ) : (
                filteredKeys.map((item) => {
                  const isChecked = selectedKeys.has(item.key);
                  return (
                    <tr
                      key={item.key}
                      onClick={() => handleToggleKey(item.key, item.isProtected)}
                      className={`hover:bg-slate-50/80 transition cursor-pointer ${
                        isChecked ? 'bg-indigo-50/40' : ''
                      } ${item.isProtected ? 'opacity-80 cursor-not-allowed bg-slate-50/30' : ''}`}
                    >
                      <td className="py-3 px-3 text-center" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => handleToggleKey(item.key, item.isProtected)}
                          disabled={item.isProtected}
                          className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                        />
                      </td>
                      <td className="py-3 px-3 font-mono text-xs text-slate-900 break-all max-w-[200px] sm:max-w-xs">
                        {item.key}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span className="font-semibold text-slate-800">{item.label}</span>
                        <span className="text-[11px] text-slate-400 block">{item.category}</span>
                      </td>
                      <td className="py-3 px-3 text-right font-bold text-slate-900 whitespace-nowrap">
                        {item.sizeFormatted}
                      </td>
                      <td className="py-3 px-3 text-xs text-slate-500 max-w-xs truncate" title={item.description}>
                        {item.description}
                      </td>
                      <td className="py-3 px-3 text-center whitespace-nowrap">
                        {item.isProtected ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-200">
                            <Lock className="w-3 h-3" />
                            <span>보호됨</span>
                          </span>
                        ) : item.canDelete ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                            <span>정리 가능</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-700 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                            <span>조건부 유지</span>
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 8. 확인 모달 (User Requirement 12) */}
      {confirmModal.isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-fadeIn">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center gap-3 text-amber-600">
              <div className="w-10 h-10 rounded-xl bg-amber-50 flex items-center justify-center">
                <AlertTriangle className="w-5 h-5 text-amber-600" />
              </div>
              <h3 className="text-lg font-bold text-slate-900">{confirmModal.title}</h3>
            </div>

            <p className="text-sm text-slate-600 leading-relaxed">
              {confirmModal.description}
            </p>

            {/* 핵심 안전 문구 (Requirement: Firestore 원본 데이터는 삭제되지 않습니다) */}
            <div className="p-3.5 rounded-xl bg-blue-50 border border-blue-200/80 text-xs text-blue-900 font-semibold space-y-1">
              <div className="flex items-center gap-1.5 font-bold">
                <Info className="w-4 h-4 text-blue-600" />
                <span>안전 보장 안내</span>
              </div>
              <p className="text-blue-800 font-medium">
                Firestore 원본 데이터는 절대 삭제되지 않습니다. 오직 현재 브라우저의 로컬 캐시 메모리만 정리됩니다.
              </p>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setConfirmModal((prev) => ({ ...prev, isOpen: false }))}
                className="px-4 py-2 rounded-xl text-sm font-semibold text-slate-600 hover:bg-slate-100 transition"
              >
                취소
              </button>
              <button
                type="button"
                onClick={executeCleanup}
                className="px-5 py-2 rounded-xl text-sm font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs transition active:scale-95"
              >
                정리 실행
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 9. 정리 결과 완료 모달 (User Requirement 13) */}
      {resultModal.isOpen && resultModal.result && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-fadeIn">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-5">
            <div className="flex items-center gap-3 text-emerald-600">
              <div className="w-10 h-10 rounded-xl bg-emerald-50 flex items-center justify-center">
                <CheckCircle2 className="w-6 h-6 text-emerald-600" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-slate-900">캐시 정리 완료</h3>
                <p className="text-xs text-slate-500">로컬 스토리지 공간이 성공적으로 확보되었습니다.</p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 bg-slate-50 p-4 rounded-xl border border-slate-200/70 text-xs">
              <div>
                <span className="text-slate-500 block mb-0.5 font-medium">삭제된 Key 수</span>
                <span className="text-lg font-black text-slate-900">{resultModal.result.removedKeysCount}개</span>
              </div>
              <div>
                <span className="text-slate-500 block mb-0.5 font-medium">확보된 저장 공간</span>
                <span className="text-lg font-black text-emerald-600">{resultModal.result.freedFormatted}</span>
              </div>
              <div>
                <span className="text-slate-500 block mb-0.5 font-medium">보호된 항목 수</span>
                <span className="text-lg font-black text-indigo-700">{resultModal.result.protectedKeysCount}개</span>
              </div>
              <div>
                <span className="text-slate-500 block mb-0.5 font-medium">남은 캐시 용량</span>
                <span className="text-lg font-black text-slate-700">{resultModal.result.remainingCacheFormatted}</span>
              </div>
            </div>

            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={() => setResultModal({ isOpen: false, result: null })}
                className="w-full sm:w-auto px-5 py-2.5 rounded-xl text-sm font-bold bg-slate-900 hover:bg-slate-800 text-white shadow-xs transition active:scale-95"
              >
                확인
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
export default StorageManagerView;
