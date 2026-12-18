/**
 * @file UserCsvImportModal.tsx
 * @description 사용자 관리 전용 CSV 일괄 가져오기 모달 컴포넌트입니다.
 * RFC 4180 호환 PapaParse 적용, 엄격한 담당 역할 파싱(parseSafetyDutyRole),
 * CSV 사전 미리보기 검증, Firestore 저장값 검증, users/{authUid} 프로필 동기화,
 * 담당 역할 변경이력(safetyDutyRoleHistory) 기록을 모두 지원합니다.
 */

import React, { useState, useMemo } from 'react';
import Papa from 'papaparse';
import { UserAccount } from '../../types';
import {
  SafetyDutyRole,
  parseSafetyDutyRole,
  normalizeSafetyDutyRole,
  getSafetyDutyRoleLabel,
  SAFETY_DUTY_ROLES
} from '../../constants/safetyDutyRoles';
import { db } from '../../utils/firebase';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { saveUserAccountToRemote } from '../../utils/firebaseSync';
import { removeUndefinedDeep } from '../../utils/firestoreSanitizer';
import { saveAllUsers } from '../../utils/authHelper';
import {
  Upload, X, Check, AlertCircle, RefreshCw, FileText,
  Search, ShieldCheck, CheckCircle2, XCircle, AlertTriangle, ArrowRight
} from 'lucide-react';

export type CsvRowStatus =
  | 'ROLE_CHANGED'      // 기존 계정: 담당 역할 변경 예정
  | 'ROLE_UNCHANGED'    // 기존 계정: 담당 역할 동일 또는 빈 값 유지
  | 'NEW_USER'          // 신규 계정: CSV에서 담당 역할 정상 지정
  | 'NEW_USER_DEFAULT'  // 신규 계정: 담당 역할 미입력 -> 일반사용자 기본 적용
  | 'INVALID_ROLE'      // 오류: 잘못된 담당 역할 입력
  | 'USER_MISMATCH';    // 오류: 계정 ID 미입력

export interface ParsedCsvRow {
  rowNum: number;
  rawId: string;
  rawEmail: string;
  rawSite: string;
  rawDutyRole: string;
  parsedDutyRole: SafetyDutyRole | null;
  existingUser: UserAccount | null;
  status: CsvRowStatus;
  targetRole: SafetyDutyRole;
  errorMessage?: string;
}

interface UserCsvImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  users: UserAccount[];
  currentUserId: string;
  onSuccess: (updatedList: UserAccount[]) => void;
}

function cleanHeader(h: string): string {
  if (!h) return '';
  return h
    .replace(/^\uFEFF/, '')
    .replace(/^["']|["']$/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '');
}

export function UserCsvImportModal({
  isOpen,
  onClose,
  users,
  currentUserId,
  onSuccess
}: UserCsvImportModalProps) {
  const [step, setStep] = useState<'FILE_SELECT' | 'PREVIEW' | 'PROCESSING' | 'RESULT'>('FILE_SELECT');
  const [fileName, setFileName] = useState<string>('');
  const [parsedRows, setParsedRows] = useState<ParsedCsvRow[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [isExecuting, setIsExecuting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // 결과 집계용 상태
  const [importSummary, setImportSummary] = useState<{
    totalCount: number;
    updatedCount: number;
    newCount: number;
    roleChangedCount: number;
    roleUnchangedCount: number;
    errorCount: number;
    verifiedSuccessCount: number;
    verifiedFailCount: number;
    roleDistribution: Record<SafetyDutyRole, number>;
    failedItems: Array<{ id: string; rowNum: number; expected: string; reason: string }>;
  } | null>(null);

  // 헤더 탐색 알고리즘
  const resolveHeaderIndices = (headers: string[]) => {
    const cleaned = headers.map(cleanHeader);

    // 1. 계정 ID
    const idCandidates = ['계정id', '사용자id', '로그인id', 'loginid', 'id'];
    let idIdx = cleaned.findIndex(h => idCandidates.includes(h));
    if (idIdx === -1) {
      idIdx = cleaned.findIndex(h => h.includes('계정') || h.includes('사용자') || h.includes('id'));
    }

    // 2. Google 이메일
    const emailCandidates = ['google이메일', '구글이메일', 'googleemail', 'authemail', '이메일', 'email'];
    let emailIdx = cleaned.findIndex(h => emailCandidates.includes(h));

    // 3. 사업장
    const siteCandidates = ['사업장명', '사업장', '소속사업장', 'sitename', 'workplacename'];
    let siteIdx = cleaned.findIndex(h => siteCandidates.includes(h));

    // 4. 시스템 권한 (담당 역할과 구분을 위해 사전 탐색)
    const sysRoleCandidates = ['시스템권한', '사용자유형', 'role', 'systemrole'];
    const sysRoleIdx = cleaned.findIndex(h => sysRoleCandidates.includes(h));

    // 5. 담당 역할 (우선순위 1~8)
    const dutyRoleCandidates = [
      '담당역할',
      '업무역할',
      '안전보건담당역할',
      'safetydutyrole',
      'safety_duty_role',
      'dutyrole'
    ];

    let dutyRoleIdx = cleaned.findIndex((h, idx) => {
      if (idx === sysRoleIdx) return false;
      return dutyRoleCandidates.includes(h);
    });

    if (dutyRoleIdx === -1) {
      dutyRoleIdx = cleaned.findIndex((h, idx) => {
        if (idx === sysRoleIdx) return false;
        if (h.includes('시스템') || (h.includes('role') && !h.includes('duty'))) return false;
        return h.includes('담당') || h.includes('duty');
      });
    }

    return { idIdx, emailIdx, siteIdx, dutyRoleIdx, sysRoleIdx };
  };

  // 파일 분석 처리
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setFileName(file.name);
    setErrorMessage(null);

    Papa.parse<string[]>(file, {
      skipEmptyLines: true,
      complete: (results) => {
        try {
          const rawData = results.data;
          if (!rawData || rawData.length < 2) {
            setErrorMessage('CSV 파일 데이터가 비어 있거나 헤더 행만 존재합니다.');
            return;
          }

          const headers = rawData[0];
          const { idIdx, emailIdx, siteIdx, dutyRoleIdx } = resolveHeaderIndices(headers);

          if (idIdx === -1) {
            setErrorMessage('CSV 파일에서 계정ID 헤더를 인식하지 못했습니다. (필요 헤더: 계정ID, 사용자ID, loginId 등)');
            return;
          }

          const rows: ParsedCsvRow[] = [];

          for (let i = 1; i < rawData.length; i++) {
            const cols = rawData[i].map(c => c ? c.trim() : '');
            const rawId = cols[idIdx] || '';
            const rawEmail = emailIdx !== -1 ? cols[emailIdx] || '' : '';
            const rawSite = siteIdx !== -1 ? cols[siteIdx] || '' : '';
            const rawDutyRole = dutyRoleIdx !== -1 ? cols[dutyRoleIdx] || '' : '';

            if (!rawId) {
              rows.push({
                rowNum: i,
                rawId: '(미입력)',
                rawEmail,
                rawSite,
                rawDutyRole,
                parsedDutyRole: null,
                existingUser: null,
                status: 'USER_MISMATCH',
                targetRole: 'generalUser',
                errorMessage: '사용자 ID가 비어 있습니다.'
              });
              continue;
            }

            const existingUser = users.find(u => u.id.toLowerCase() === rawId.toLowerCase()) || null;
            const parsedRole = parseSafetyDutyRole(rawDutyRole);

            // 잘못된 담당 역할 입력 판정
            if (rawDutyRole.trim().length > 0 && !parsedRole) {
              rows.push({
                rowNum: i,
                rawId,
                rawEmail,
                rawSite,
                rawDutyRole,
                parsedDutyRole: null,
                existingUser,
                status: 'INVALID_ROLE',
                targetRole: existingUser ? normalizeSafetyDutyRole(existingUser.safetyDutyRole) : 'generalUser',
                errorMessage: `허용되지 않은 담당 역할명입니다: '${rawDutyRole}'`
              });
              continue;
            }

            if (existingUser) {
              const currentDutyRole = normalizeSafetyDutyRole(existingUser.safetyDutyRole);
              const nextRole = parsedRole ?? currentDutyRole;

              if (parsedRole && parsedRole !== currentDutyRole) {
                rows.push({
                  rowNum: i,
                  rawId,
                  rawEmail,
                  rawSite,
                  rawDutyRole,
                  parsedDutyRole: parsedRole,
                  existingUser,
                  status: 'ROLE_CHANGED',
                  targetRole: nextRole
                });
              } else {
                rows.push({
                  rowNum: i,
                  rawId,
                  rawEmail,
                  rawSite,
                  rawDutyRole,
                  parsedDutyRole: parsedRole,
                  existingUser,
                  status: 'ROLE_UNCHANGED',
                  targetRole: nextRole
                });
              }
            } else {
              // 신규 계정
              if (parsedRole) {
                rows.push({
                  rowNum: i,
                  rawId,
                  rawEmail,
                  rawSite,
                  rawDutyRole,
                  parsedDutyRole: parsedRole,
                  existingUser: null,
                  status: 'NEW_USER',
                  targetRole: parsedRole
                });
              } else {
                rows.push({
                  rowNum: i,
                  rawId,
                  rawEmail,
                  rawSite,
                  rawDutyRole: rawDutyRole || '(미입력)',
                  parsedDutyRole: null,
                  existingUser: null,
                  status: 'NEW_USER_DEFAULT',
                  targetRole: 'generalUser'
                });
              }
            }
          }

          setParsedRows(rows);
          setStep('PREVIEW');
        } catch (err: any) {
          setErrorMessage(`CSV 데이터 분석 중 오류가 발생했습니다: ${err.message || err}`);
        }
      },
      error: (err) => {
        setErrorMessage(`CSV 파일 로딩 실패: ${err.message}`);
      }
    });
  };

  // 통계 계산
  const previewStats = useMemo(() => {
    const total = parsedRows.length;
    const roleChanged = parsedRows.filter(r => r.status === 'ROLE_CHANGED').length;
    const roleUnchanged = parsedRows.filter(r => r.status === 'ROLE_UNCHANGED').length;
    const newUser = parsedRows.filter(r => r.status === 'NEW_USER' || r.status === 'NEW_USER_DEFAULT').length;
    const invalid = parsedRows.filter(r => r.status === 'INVALID_ROLE' || r.status === 'USER_MISMATCH').length;
    const validToImport = parsedRows.filter(r => r.status !== 'INVALID_ROLE' && r.status !== 'USER_MISMATCH').length;

    return { total, roleChanged, roleUnchanged, newUser, invalid, validToImport };
  }, [parsedRows]);

  // 필터링된 테이블 행
  const filteredRows = useMemo(() => {
    return parsedRows.filter(r => {
      if (statusFilter !== 'ALL') {
        if (statusFilter === 'ERROR' && r.status !== 'INVALID_ROLE' && r.status !== 'USER_MISMATCH') return false;
        if (statusFilter === 'CHANGED' && r.status !== 'ROLE_CHANGED') return false;
        if (statusFilter === 'NEW' && r.status !== 'NEW_USER' && r.status !== 'NEW_USER_DEFAULT') return false;
        if (statusFilter === 'UNCHANGED' && r.status !== 'ROLE_UNCHANGED') return false;
      }
      if (searchTerm) {
        const term = searchTerm.toLowerCase();
        const matchId = r.rawId.toLowerCase().includes(term);
        const matchEmail = r.rawEmail.toLowerCase().includes(term);
        const matchSite = r.rawSite.toLowerCase().includes(term);
        const matchDuty = r.rawDutyRole.toLowerCase().includes(term);
        return matchId || matchEmail || matchSite || matchDuty;
      }
      return true;
    });
  }, [parsedRows, statusFilter, searchTerm]);

  // 일괄 반영 실행
  const handleStartImport = async () => {
    setIsExecuting(true);
    setStep('PROCESSING');

    try {
      const validRows = parsedRows.filter(r => r.status !== 'INVALID_ROLE' && r.status !== 'USER_MISMATCH');
      const updatedList = [...users];

      let roleChangedCount = 0;
      let roleUnchangedCount = 0;
      let newCount = 0;
      let updatedCount = 0;

      const itemsToVerify: Array<{ accountId: string; expectedRole: SafetyDutyRole; authUid?: string | null }> = [];

      for (const row of validRows) {
        const existingIdx = updatedList.findIndex(u => u.id.toLowerCase() === row.rawId.toLowerCase());

        if (existingIdx !== -1) {
          const existingUser = updatedList[existingIdx];
          const previousRole = normalizeSafetyDutyRole(existingUser.safetyDutyRole);
          const nextRole = row.targetRole;

          let nextHistory = existingUser.safetyDutyRoleHistory || [];
          if (previousRole !== nextRole) {
            roleChangedCount++;
            nextHistory = [
              ...nextHistory,
              {
                previousRole,
                newRole: nextRole,
                updatedByUid: currentUserId,
                updatedByName: currentUserId,
                updatedAt: new Date().toISOString(),
                source: 'csvImport',
                importFileName: fileName
              }
            ];
          } else {
            roleUnchangedCount++;
          }

          updatedList[existingIdx] = removeUndefinedDeep({
            ...existingUser,
            googleEmail: row.rawEmail || existingUser.googleEmail,
            email: row.rawEmail || existingUser.email,
            authEmail: row.rawEmail || existingUser.authEmail,
            siteName: row.rawSite || existingUser.siteName,
            workplaceName: row.rawSite || existingUser.workplaceName,
            safetyDutyRole: nextRole,
            safetyDutyRoleHistory: nextHistory,
            updatedAt: new Date().toISOString()
          });

          updatedCount++;
          if (existingUser.role !== 'admin') {
            itemsToVerify.push({
              accountId: existingUser.id,
              expectedRole: nextRole,
              authUid: existingUser.authUid
            });
          }
        } else {
          // 신규 계정
          newCount++;
          if (row.parsedDutyRole) roleChangedCount++;
          else roleUnchangedCount++;

          const newUserRecord: UserAccount = removeUndefinedDeep({
            id: row.rawId,
            loginId: row.rawId,
            name: row.rawSite || row.rawId,
            displayName: row.rawSite || row.rawId,
            role: 'site',
            permissions: ['view_own_result', 'edit_own_site_status'],
            safetyDutyRole: row.targetRole,
            siteName: row.rawSite,
            workplaceName: row.rawSite,
            googleEmail: row.rawEmail,
            email: row.rawEmail,
            authEmail: row.rawEmail,
            isActive: true,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          });

          updatedList.push(newUserRecord);
          itemsToVerify.push({
            accountId: row.rawId,
            expectedRole: row.targetRole,
            authUid: null
          });
        }
      }

      // 1. remote sync & local save
      for (const item of updatedList) {
        const isTarget = validRows.some(r => r.rawId.toLowerCase() === item.id.toLowerCase());
        if (isTarget) {
          await saveUserAccountToRemote(db, item);
        }
      }

      saveAllUsers(updatedList);

      // 2. Firestore 저장값 정밀 재조회 검증
      let verifiedSuccessCount = 0;
      let verifiedFailCount = 0;
      const failedItems: Array<{ id: string; rowNum: number; expected: string; reason: string }> = [];

      for (const item of itemsToVerify) {
        try {
          const snap = await getDoc(doc(db, 'user_accounts', item.accountId));
          if (!snap.exists()) {
            verifiedFailCount++;
            failedItems.push({
              id: item.accountId,
              rowNum: 0,
              expected: getSafetyDutyRoleLabel(item.expectedRole),
              reason: 'Firestore 문서를 찾을 수 없음'
            });
            continue;
          }

          const savedRole = normalizeSafetyDutyRole(snap.data()?.safetyDutyRole);
          if (savedRole === item.expectedRole) {
            verifiedSuccessCount++;
          } else {
            verifiedFailCount++;
            failedItems.push({
              id: item.accountId,
              rowNum: 0,
              expected: getSafetyDutyRoleLabel(item.expectedRole),
              reason: `역할 불일치 (기대: ${getSafetyDutyRoleLabel(item.expectedRole)}, 실제: ${getSafetyDutyRoleLabel(savedRole)})`
            });
          }

          // 3. users/{authUid} 프로필 문서 동기화 (authUid가 있는 경우)
          if (item.authUid) {
            try {
              const userProfileRef = doc(db, 'users', item.authUid);
              await setDoc(userProfileRef, {
                safetyDutyRole: item.expectedRole,
                updatedAt: new Date().toISOString()
              }, { merge: true });
            } catch (pErr) {
              console.warn('[USERS_PROFILE_SYNC_FAILED]', item.authUid, pErr);
            }
          }
        } catch (vErr: any) {
          verifiedFailCount++;
          failedItems.push({
            id: item.accountId,
            rowNum: 0,
            expected: getSafetyDutyRoleLabel(item.expectedRole),
            reason: `검증 중 예외 발생: ${vErr.message || vErr}`
          });
        }
      }

      // 4. 역할별 최종 분포 집계
      const roleDistribution: Record<SafetyDutyRole, number> = {
        generalManager: 0,
        safetyHealthManager: 0,
        supervisor: 0,
        riskAssessmentManager: 0,
        generalUser: 0
      };

      updatedList.forEach(u => {
        if (u.role === 'site') {
          const r = normalizeSafetyDutyRole(u.safetyDutyRole);
          roleDistribution[r] = (roleDistribution[r] || 0) + 1;
        }
      });

      const invalidRows = parsedRows.filter(r => r.status === 'INVALID_ROLE' || r.status === 'USER_MISMATCH');
      invalidRows.forEach(r => {
        failedItems.push({
          id: r.rawId,
          rowNum: r.rowNum,
          expected: r.rawDutyRole || '(미입력)',
          reason: r.errorMessage || '입력값 오류'
        });
      });

      setImportSummary({
        totalCount: parsedRows.length,
        updatedCount,
        newCount,
        roleChangedCount,
        roleUnchangedCount,
        errorCount: previewStats.invalid,
        verifiedSuccessCount,
        verifiedFailCount,
        roleDistribution,
        failedItems
      });

      onSuccess(updatedList);
      setStep('RESULT');
    } catch (err: any) {
      console.error('[CSV_IMPORT_FAILED]', err);
      setErrorMessage(`일괄 반영 도중 오류가 발생했습니다: ${err.message || err}`);
      setStep('PREVIEW');
    } finally {
      setIsExecuting(false);
    }
  };

  const handleReset = () => {
    setStep('FILE_SELECT');
    setFileName('');
    setParsedRows([]);
    setErrorMessage(null);
    setImportSummary(null);
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 overflow-y-auto">
      <div className="bg-white rounded-3xl max-w-4xl w-full border border-slate-200 shadow-2xl overflow-hidden my-8 flex flex-col max-h-[90vh]">
        
        {/* 모달 헤더 */}
        <div className="p-5 bg-slate-900 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-indigo-500/20 text-indigo-400 rounded-xl border border-indigo-500/30">
              <Upload className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-black tracking-tight">CSV 사용자 정보 및 담당 역할 일괄 가져오기</h2>
              <p className="text-[11px] text-slate-400 font-medium mt-0.5">
                한글 담당 역할명 자동 정규화, Firestore 저장값 검증 및 이메일 수신 대상 연계
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-xl transition-all cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 바디 컨텐츠 */}
        <div className="p-6 overflow-y-auto flex-1 space-y-6">

          {/* 에러 메시지 알림 */}
          {errorMessage && (
            <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl flex items-start gap-3 text-rose-700 text-xs font-semibold">
              <AlertCircle className="w-5 h-5 text-rose-500 shrink-0 mt-0.5" />
              <div className="flex-1 leading-relaxed">{errorMessage}</div>
            </div>
          )}

          {/* STEP 1: 파일 선택 */}
          {step === 'FILE_SELECT' && (
            <div className="space-y-6">
              <div className="border-2 border-dashed border-slate-300 hover:border-indigo-500 rounded-3xl p-8 text-center transition-all bg-slate-50/50 hover:bg-indigo-50/30 group">
                <input
                  type="file"
                  accept=".csv"
                  onChange={handleFileChange}
                  className="hidden"
                  id="csv-file-input"
                />
                <label htmlFor="csv-file-input" className="cursor-pointer flex flex-col items-center">
                  <div className="p-4 bg-white rounded-2xl border border-slate-200 text-indigo-600 group-hover:scale-105 transition-all shadow-xs mb-3">
                    <FileText className="w-8 h-8" />
                  </div>
                  <span className="text-sm font-black text-slate-800 mb-1">CSV 파일 업로드 (클릭하여 선택)</span>
                  <span className="text-xs text-slate-400 font-medium">.csv 형식의 사용자 목록 파일 지원</span>
                </label>
              </div>

              {/* 입력 가능 헤더 및 규격 안내 */}
              <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200/80 space-y-2 text-xs">
                <h4 className="font-bold text-slate-800 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-indigo-600" />
                  지원 CSV 열 헤더 목록
                </h4>
                <ul className="list-disc list-inside text-slate-600 space-y-1 font-medium text-[11px]">
                  <li><strong>계정 ID</strong>: <code className="text-indigo-600 font-mono">계정ID</code>, <code className="text-indigo-600 font-mono">사용자ID</code>, <code className="text-indigo-600 font-mono">loginId</code></li>
                  <li><strong>담당 역할</strong>: <code className="text-indigo-600 font-mono">담당역할</code>, <code className="text-indigo-600 font-mono">업무역할</code>, <code className="text-indigo-600 font-mono">safetyDutyRole</code></li>
                  <li><strong>Google 이메일</strong>: <code className="text-indigo-600 font-mono">Google이메일</code>, <code className="text-indigo-600 font-mono">이메일</code>, <code className="text-indigo-600 font-mono">googleEmail</code></li>
                  <li><strong>소속 사업장</strong>: <code className="text-indigo-600 font-mono">사업장명</code>, <code className="text-indigo-600 font-mono">사업장</code>, <code className="text-indigo-600 font-mono">siteName</code></li>
                </ul>
                <p className="text-[11px] text-indigo-600 font-semibold pt-1">
                  * 한글 역할명(안전보건총괄책임자, 안전보건관리담당자, 관리감독자, 위험성평가관리담당자, 일반사용자) 및 호환 명칭이 자동 인식됩니다.
                </p>
              </div>
            </div>
          )}

          {/* STEP 2: 미리보기 및 검증 */}
          {step === 'PREVIEW' && (
            <div className="space-y-4">
              
              {/* 상단 통계 요약 카드 */}
              <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5">
                <div className="bg-slate-50 p-3 rounded-2xl border border-slate-200 text-center">
                  <span className="text-[10px] font-bold text-slate-400 block">전체 행</span>
                  <span className="text-base font-black text-slate-800">{previewStats.total}건</span>
                </div>
                <div className="bg-indigo-50/70 p-3 rounded-2xl border border-indigo-200/80 text-center">
                  <span className="text-[10px] font-bold text-indigo-600 block">역할 변경</span>
                  <span className="text-base font-black text-indigo-700">{previewStats.roleChanged}건</span>
                </div>
                <div className="bg-slate-100 p-3 rounded-2xl border border-slate-200 text-center">
                  <span className="text-[10px] font-bold text-slate-500 block">역할 유지</span>
                  <span className="text-base font-black text-slate-700">{previewStats.roleUnchanged}건</span>
                </div>
                <div className="bg-emerald-50/70 p-3 rounded-2xl border border-emerald-200/80 text-center">
                  <span className="text-[10px] font-bold text-emerald-600 block">신규 계정</span>
                  <span className="text-base font-black text-emerald-700">{previewStats.newUser}건</span>
                </div>
                <div className="bg-rose-50 p-3 rounded-2xl border border-rose-200 text-center">
                  <span className="text-[10px] font-bold text-rose-600 block">오류 항목</span>
                  <span className="text-base font-black text-rose-700">{previewStats.invalid}건</span>
                </div>
                <div className="bg-indigo-900 text-white p-3 rounded-2xl text-center">
                  <span className="text-[10px] font-bold text-indigo-200 block">반영 대상</span>
                  <span className="text-base font-black text-white">{previewStats.validToImport}건</span>
                </div>
              </div>

              {/* 미리보기 필터 및 검색 바 */}
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2">
                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <button
                    onClick={() => setStatusFilter('ALL')}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                      statusFilter === 'ALL' ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    전체 보기 ({parsedRows.length})
                  </button>
                  <button
                    onClick={() => setStatusFilter('CHANGED')}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                      statusFilter === 'CHANGED' ? 'bg-indigo-600 text-white' : 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
                    }`}
                  >
                    역할 변경 ({previewStats.roleChanged})
                  </button>
                  <button
                    onClick={() => setStatusFilter('ERROR')}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                      statusFilter === 'ERROR' ? 'bg-rose-600 text-white' : 'bg-rose-50 text-rose-700 hover:bg-rose-100'
                    }`}
                  >
                    오류만 ({previewStats.invalid})
                  </button>
                </div>

                <div className="relative w-full sm:w-60">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder="ID, 이메일, 사업장 검색..."
                    className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              {/* 미리보기 테이블 */}
              <div className="border border-slate-200 rounded-2xl overflow-hidden max-h-[360px] overflow-y-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-slate-100 text-slate-600 sticky top-0 font-bold border-b border-slate-200 text-[11px]">
                    <tr>
                      <th className="p-2.5 text-center w-12">행</th>
                      <th className="p-2.5">계정 ID</th>
                      <th className="p-2.5">사업장명</th>
                      <th className="p-2.5">Google 이메일</th>
                      <th className="p-2.5">기존 역할</th>
                      <th className="p-2.5">CSV 역할</th>
                      <th className="p-2.5">반영 후 역할</th>
                      <th className="p-2.5 text-center">처리 상태</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-[11px] font-medium text-slate-700">
                    {filteredRows.map((r) => {
                      const isError = r.status === 'INVALID_ROLE' || r.status === 'USER_MISMATCH';
                      return (
                        <tr key={r.rowNum} className={isError ? 'bg-rose-50/60' : r.status === 'ROLE_CHANGED' ? 'bg-indigo-50/40' : 'hover:bg-slate-50'}>
                          <td className="p-2.5 text-center text-slate-400 font-mono">{r.rowNum}</td>
                          <td className="p-2.5 font-bold text-slate-900">{r.rawId}</td>
                          <td className="p-2.5 text-slate-600">{r.rawSite || '-'}</td>
                          <td className="p-2.5 text-slate-600">{r.rawEmail || '-'}</td>
                          <td className="p-2.5 text-slate-500">
                            {r.existingUser ? getSafetyDutyRoleLabel(r.existingUser.safetyDutyRole) : '(신규)'}
                          </td>
                          <td className="p-2.5 font-semibold text-indigo-700">
                            {r.rawDutyRole || '(미입력)'}
                          </td>
                          <td className="p-2.5 font-bold text-emerald-700">
                            {getSafetyDutyRoleLabel(r.targetRole)}
                          </td>
                          <td className="p-2.5 text-center">
                            {r.status === 'ROLE_CHANGED' && (
                              <span className="px-2 py-0.5 rounded-md bg-indigo-100 text-indigo-800 font-bold text-[10px]">역할 변경</span>
                            )}
                            {r.status === 'ROLE_UNCHANGED' && (
                              <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 font-medium text-[10px]">변경 없음</span>
                            )}
                            {r.status === 'NEW_USER' && (
                              <span className="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 font-bold text-[10px]">신규 계정</span>
                            )}
                            {r.status === 'NEW_USER_DEFAULT' && (
                              <span className="px-2 py-0.5 rounded-md bg-teal-100 text-teal-800 font-medium text-[10px]">신규(기본역할)</span>
                            )}
                            {r.status === 'INVALID_ROLE' && (
                              <span className="px-2 py-0.5 rounded-md bg-rose-100 text-rose-800 font-bold text-[10px]" title={r.errorMessage}>
                                역할 오류
                              </span>
                            )}
                            {r.status === 'USER_MISMATCH' && (
                              <span className="px-2 py-0.5 rounded-md bg-rose-100 text-rose-800 font-bold text-[10px]">
                                ID 누락
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {previewStats.invalid > 0 && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-800 text-[11px] font-semibold flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>오류 항목 ({previewStats.invalid}건)은 일괄반영에서 자동으로 제외되며, 정상 항목 ({previewStats.validToImport}건)만 반영됩니다.</span>
                </div>
              )}
            </div>
          )}

          {/* STEP 3: 처리 중 */}
          {step === 'PROCESSING' && (
            <div className="py-12 text-center space-y-4">
              <RefreshCw className="w-10 h-10 text-indigo-600 animate-spin mx-auto" />
              <h3 className="text-base font-black text-slate-800">CSV 데이터 반영 및 Firestore 저장 검증 진행 중...</h3>
              <p className="text-xs text-slate-500 font-medium">
                사용자 정보 업데이트, Firestore 저장값 실시간 재조회 및 users/{'{authUid}'} 프로필을 동기화하고 있습니다.
              </p>
            </div>
          )}

          {/* STEP 4: 결과 리포트 */}
          {step === 'RESULT' && importSummary && (
            <div className="space-y-5">
              
              {/* 처리 완료 안내 상단 헤더 */}
              <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-2xl flex items-center gap-3">
                <CheckCircle2 className="w-6 h-6 text-emerald-600 shrink-0" />
                <div>
                  <h3 className="text-sm font-black text-emerald-900">CSV 반영 및 저장 검증 처리가 완료되었습니다.</h3>
                  <p className="text-xs text-emerald-700 font-medium mt-0.5">
                    모든 정상 반영 항목에 대하여 Firestore 원격 DB 재조회 검증이 수행되었습니다.
                  </p>
                </div>
              </div>

              {/* 핵심 반영 통계 그리드 */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3 bg-slate-50 rounded-2xl border border-slate-200 text-center">
                  <span className="text-[10px] font-bold text-slate-400 block">기존 계정 수정</span>
                  <span className="text-lg font-black text-slate-800">{importSummary.updatedCount}건</span>
                </div>
                <div className="p-3 bg-indigo-50 rounded-2xl border border-indigo-200 text-center">
                  <span className="text-[10px] font-bold text-indigo-600 block">담당 역할 변경</span>
                  <span className="text-lg font-black text-indigo-700">{importSummary.roleChangedCount}건</span>
                </div>
                <div className="p-3 bg-emerald-50 rounded-2xl border border-emerald-200 text-center">
                  <span className="text-[10px] font-bold text-emerald-600 block">저장 검증 성공</span>
                  <span className="text-lg font-black text-emerald-700">{importSummary.verifiedSuccessCount}건</span>
                </div>
                <div className="p-3 bg-rose-50 rounded-2xl border border-rose-200 text-center">
                  <span className="text-[10px] font-bold text-rose-600 block">제외/검증 실패</span>
                  <span className="text-lg font-black text-rose-700">{importSummary.errorCount + importSummary.verifiedFailCount}건</span>
                </div>
              </div>

              {/* 역할별 반영 결과 수치 */}
              <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-2">
                <h4 className="text-xs font-bold text-slate-800">역할별 전체 현황 분포</h4>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-1">
                  {SAFETY_DUTY_ROLES.map(role => (
                    <div key={role.value} className="bg-white p-2.5 rounded-xl border border-slate-200 text-center">
                      <span className="text-[10px] font-semibold text-slate-500 block truncate">{role.label}</span>
                      <span className="text-sm font-black text-indigo-900 mt-1 block">
                        {importSummary.roleDistribution[role.value] || 0}명
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* 실패 및 오류 항목 상세 리스트 */}
              {importSummary.failedItems.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-bold text-rose-800 flex items-center gap-1.5">
                    <XCircle className="w-4 h-4 text-rose-600" />
                    오류 및 검증 실패 상세 목록 ({importSummary.failedItems.length}건)
                  </h4>
                  <div className="border border-rose-200 rounded-2xl overflow-hidden max-h-[160px] overflow-y-auto bg-rose-50/30">
                    <table className="w-full text-left text-[11px]">
                      <thead className="bg-rose-100/70 text-rose-900 font-bold sticky top-0">
                        <tr>
                          <th className="p-2 text-center w-12">행</th>
                          <th className="p-2">계정 ID</th>
                          <th className="p-2">입력/기대 역할</th>
                          <th className="p-2">오류 및 실패 사유</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-rose-100 text-rose-800">
                        {importSummary.failedItems.map((item, idx) => (
                          <tr key={idx}>
                            <td className="p-2 text-center font-mono text-slate-500">{item.rowNum || '-'}</td>
                            <td className="p-2 font-bold">{item.id}</td>
                            <td className="p-2 font-semibold">{item.expected}</td>
                            <td className="p-2 text-rose-700">{item.reason}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

            </div>
          )}

        </div>

        {/* 푸터 버튼 구역 */}
        <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between shrink-0">
          <div className="text-xs text-slate-500 font-medium">
            {step === 'PREVIEW' && `반영 가능 대상: ${previewStats.validToImport}건 / 전체: ${previewStats.total}건`}
          </div>
          <div className="flex items-center gap-2">
            {step === 'PREVIEW' && (
              <>
                <button
                  onClick={handleReset}
                  className="px-4 py-2 bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 rounded-xl text-xs font-bold transition-all cursor-pointer"
                >
                  다시 선택
                </button>
                <button
                  onClick={handleStartImport}
                  disabled={previewStats.validToImport === 0 || isExecuting}
                  className="px-5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-black transition-all shadow-md shadow-indigo-600/20 disabled:opacity-50 cursor-pointer flex items-center gap-1.5"
                >
                  <Check className="w-4 h-4" />
                  정상 항목 일괄반영 ({previewStats.validToImport}건)
                </button>
              </>
            )}

            {step === 'RESULT' && (
              <button
                onClick={onClose}
                className="px-6 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-black transition-all shadow-md cursor-pointer"
              >
                닫기 및 사용자 목록 확인
              </button>
            )}

            {step === 'FILE_SELECT' && (
              <button
                onClick={onClose}
                className="px-4 py-2 bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 rounded-xl text-xs font-bold transition-all cursor-pointer"
              >
                취소
              </button>
            )}
          </div>
        </div>

      </div>
    </div>
  );
}
