import React, { useState, useRef, useMemo } from 'react';
import {
  X,
  Upload,
  FileSpreadsheet,
  CheckCircle,
  AlertTriangle,
  RefreshCw,
  Download,
  CheckSquare,
  Square,
  Filter,
  Search,
  ShieldCheck,
  Building2,
  Users,
  Info
} from 'lucide-react';
import { Workplace, UserAccount } from '../../types';
import {
  ParsedUserImportRow,
  UserImportOptions,
  UserImportStats,
  UserImportExecuteResult
} from '../../types/userImport';
import { parseUserExcelBuffer } from '../../utils/userExcelParser';
import { matchAndValidateImportRows } from '../../utils/userImportMatcher';
import { executeUserExcelImport } from '../../utils/userImportService';
import { getSafetyDutyRoleLabel } from '../../constants/safetyDutyRoles';

interface UserExcelImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  existingUsers: UserAccount[];
  workplaces: Workplace[];
  onImportComplete: () => void;
  currentUser: { uid: string; name: string };
}

export const UserExcelImportModal: React.FC<UserExcelImportModalProps> = ({
  isOpen,
  onClose,
  existingUsers,
  workplaces,
  onImportComplete,
  currentUser
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 진행 단계: 'SELECT' | 'PREVIEW' | 'CONFIRM' | 'PROCESSING' | 'RESULT'
  const [step, setStep] = useState<'SELECT' | 'PREVIEW' | 'CONFIRM' | 'PROCESSING' | 'RESULT'>('SELECT');
  const [file, setFile] = useState<File | null>(null);

  // 파싱 및 매칭 데이터 State
  const [parsedRows, setParsedRows] = useState<ParsedUserImportRow[]>([]);
  const [stats, setStats] = useState<UserImportStats | null>(null);

  // 옵션 설정 State
  const [options, setOptions] = useState<UserImportOptions>({
    updateDutyRole: true,
    updateEmail: true,
    updateWorkplace: true,
    updateNamePosition: true,
    createNewUsers: false
  });

  // 필터 및 검색 State
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [searchTerm, setSearchTerm] = useState<string>('');

  // 실행 및 검증 상태 State
  const [processingStage, setProcessingStage] = useState<string>('');
  const [result, setResult] = useState<UserImportExecuteResult | null>(null);
  const [isExecuting, setIsExecuting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // 4. 필터링된 행 목록
  const filteredRows = useMemo(() => {
    return parsedRows.filter(r => {
      if (statusFilter !== 'ALL' && r.status !== statusFilter) {
        return false;
      }
      if (searchTerm) {
        const term = searchTerm.toLowerCase();
        const matchName = r.parsedName.toLowerCase().includes(term);
        const matchId = r.rawUserId.toLowerCase().includes(term);
        const matchWp = r.rawWorkplace.toLowerCase().includes(term);
        const matchRole = r.parsedDutyRoleLabel.toLowerCase().includes(term);
        const matchEmail = r.parsedEmail.toLowerCase().includes(term);
        return matchName || matchId || matchWp || matchRole || matchEmail;
      }
      return true;
    });
  }, [parsedRows, statusFilter, searchTerm]);

  if (!isOpen) return null;
  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    if (selectedFile) {
      await processFile(selectedFile);
    }
  };

  const processFile = async (selectedFile: File) => {
    setErrorMessage(null);
    setProcessingStage('파일 읽는 중...');
    setFile(selectedFile);

    try {
      const arrayBuffer = await selectedFile.arrayBuffer();
      setProcessingStage('사용자 데이터 분석 중...');
      const { rows: initialRows, stats: rawStats } = parseUserExcelBuffer(arrayBuffer);

      setProcessingStage('기존 계정 비교 중...');
      const { matchedRows, stats: matchedStats } = matchAndValidateImportRows(
        initialRows,
        existingUsers,
        workplaces,
        options
      );

      setParsedRows(matchedRows);
      setStats(matchedStats);
      setStep('PREVIEW');
    } catch (err: any) {
      console.error('[EXCEL_IMPORT_PARSE_ERROR]', err);
      setErrorMessage(err.message || '엑셀 파일을 분석하는 중 오류가 발생했습니다.');
    } finally {
      setProcessingStage('');
    }
  };

  // 2. 옵션 변경 시 매칭 재계산
  const handleOptionChange = (key: keyof UserImportOptions) => {
    const nextOptions = { ...options, [key]: !options[key] };
    setOptions(nextOptions);

    if (parsedRows.length > 0) {
      const { matchedRows, stats: nextStats } = matchAndValidateImportRows(
        parsedRows,
        existingUsers,
        workplaces,
        nextOptions
      );
      setParsedRows(matchedRows);
      setStats(nextStats);
    }
  };

  // 3. 개별/전체 선택 토글
  const toggleRowSelection = (rowIndex: number) => {
    setParsedRows(prev =>
      prev.map(r => (r.rowIndex === rowIndex ? { ...r, isSelected: !r.isSelected } : r))
    );
  };

  const toggleSelectAll = () => {
    const selectableRows = filteredRows.filter(r => r.isSelectableForImport);
    const allSelected = selectableRows.every(r => r.isSelected);

    setParsedRows(prev => {
      const selectableIndexes = new Set(selectableRows.map(r => r.rowIndex));
      return prev.map(r =>
        selectableIndexes.has(r.rowIndex) ? { ...r, isSelected: !allSelected } : r
      );
    });
  };

  // 5. 일괄반영 실제 실행
  const handleStartImport = async () => {
    setStep('PROCESSING');
    setIsExecuting(true);
    setProcessingStage('Firestore 반영 준비 중...');

    try {
      setProcessingStage('Firestore 반영 중...');
      const executeRes = await executeUserExcelImport(parsedRows, options, currentUser);

      setProcessingStage('저장값 검증 중...');
      await new Promise(resolve => setTimeout(resolve, 800)); // UI 리듬 연결

      setResult(executeRes);
      setStep('RESULT');
      onImportComplete();
    } catch (err: any) {
      console.error('[EXCEL_IMPORT_EXECUTE_ERROR]', err);
      setErrorMessage(err.message || '일괄반영 실행 중 오류가 발생했습니다.');
      setStep('PREVIEW');
    } finally {
      setIsExecuting(false);
      setProcessingStage('');
    }
  };

  // 6. 실패 항목 CSV 다운로드
  const handleDownloadErrorCsv = () => {
    if (!parsedRows) return;
    const errorRows = parsedRows.filter(
      r => r.status === 'CONFLICT' || r.status === 'UNMATCHED_WORKPLACE' || r.status === 'ERROR'
    );

    const csvContent =
      '\uFEFF' +
      ['순번,사업장,성명,사용자ID,담당역할,이메일,상태,사유']
        .concat(
          errorRows.map(
            r =>
              `${r.rowIndex},"${r.rawWorkplace}","${r.parsedName}","${r.rawUserId}","${r.parsedDutyRoleLabel}","${r.parsedEmail}","${r.status}","${r.statusMessage}"`
          )
        )
        .join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `사업장_사용자_일괄반영_오류항목_${Date.now()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 overflow-y-auto">
      <div className="bg-slate-900 border border-slate-700 rounded-xl shadow-2xl w-full max-w-6xl max-h-[92vh] flex flex-col text-slate-100 overflow-hidden">
        {/* 모달 상단 헤더 */}
        <div className="flex items-center justify-between px-6 py-4 bg-slate-800/80 border-b border-slate-700">
          <div className="flex items-center space-x-3">
            <div className="p-2 bg-indigo-600/20 text-indigo-400 rounded-lg">
              <FileSpreadsheet className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white">사업장 사용자계정 엑셀 일괄반영</h2>
              <p className="text-xs text-slate-400">
                사업장 사용자계정 엑셀파일(.xlsx)을 분석하여 담당 역할, 이메일, 사업장을 일괄 수정합니다.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            disabled={isExecuting}
            className="p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-700 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 메인 내용 영역 */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {errorMessage && (
            <div className="flex items-center space-x-3 p-4 bg-red-950/60 border border-red-800 text-red-200 rounded-lg text-sm">
              <AlertTriangle className="w-5 h-5 text-red-400 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* STEP 1: 파일 선택 및 안내 */}
          {step === 'SELECT' && (
            <div className="space-y-6">
              <div
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-indigo-500/40 hover:border-indigo-400 bg-slate-800/40 hover:bg-slate-800/70 transition rounded-xl p-8 text-center cursor-pointer flex flex-col items-center justify-center space-y-4"
              >
                <div className="p-4 bg-indigo-600/10 text-indigo-400 rounded-full">
                  <Upload className="w-10 h-10" />
                </div>
                <div>
                  <p className="text-base font-semibold text-white">
                    사업장 사용자계정 엑셀파일(.xlsx, .xls)을 이곳에 드래그하거나 클릭하여 선택하세요
                  </p>
                  <p className="text-xs text-slate-400 mt-1">
                    지원 파일 형식: .xlsx, .xls (최대 10MB)
                  </p>
                </div>
                <input
                  type="file"
                  ref={fileInputRef}
                  onChange={handleFileChange}
                  accept=".xlsx, .xls"
                  className="hidden"
                />
              </div>

              {/* 구조 안내 카드 */}
              <div className="bg-slate-800/60 border border-slate-700 rounded-lg p-5 space-y-3">
                <div className="flex items-center space-x-2 text-indigo-400 font-semibold text-sm">
                  <Info className="w-4 h-4" />
                  <span>엑셀 파일 양식 규격 안내 (Sheet1 기준)</span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-5 gap-3 text-xs">
                  <div className="p-3 bg-slate-900/60 rounded border border-slate-700">
                    <span className="font-bold text-indigo-300 block mb-1">A열: 사업장</span>
                    <span className="text-slate-400">예: 1 제1사업장</span>
                  </div>
                  <div className="p-3 bg-slate-900/60 rounded border border-slate-700">
                    <span className="font-bold text-indigo-300 block mb-1">B열: 성명과 직급</span>
                    <span className="text-slate-400">예: 김우열 차장</span>
                  </div>
                  <div className="p-3 bg-slate-900/60 rounded border border-slate-700">
                    <span className="font-bold text-indigo-300 block mb-1">C열: 사용자 ID</span>
                    <span className="text-slate-400">예: user01</span>
                  </div>
                  <div className="p-3 bg-slate-900/60 rounded border border-slate-700">
                    <span className="font-bold text-indigo-300 block mb-1">D열: 담당 역할</span>
                    <span className="text-slate-400">예: 안전보건관리담당자</span>
                  </div>
                  <div className="p-3 bg-slate-900/60 rounded border border-slate-700">
                    <span className="font-bold text-indigo-300 block mb-1">E열: Google 이메일</span>
                    <span className="text-slate-400">예: user@example.com</span>
                  </div>
                </div>
                <p className="text-xs text-slate-400 leading-relaxed pt-1">
                  * 헤더 행 없이 1행부터 바로 실제 데이터가 등록된 양식을 자동으로 분석합니다. G열~J열의 참고·중복 자료는 자동으로 반영 대상에서 제외됩니다.
                </p>
              </div>
            </div>
          )}

          {/* STEP 2: 미리보기 & 데이터 분석 & 옵션 선택 */}
          {(step === 'PREVIEW' || step === 'CONFIRM') && stats && (
            <div className="space-y-6">
              {/* 상단 통계 요약 배지 */}
              <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-8 gap-2">
                <div className="p-3 bg-slate-800/80 rounded-lg border border-slate-700 text-center">
                  <span className="text-xs text-slate-400 block">전체 행</span>
                  <span className="text-lg font-bold text-white">{stats.totalRows}명</span>
                </div>
                <div className="p-3 bg-indigo-950/50 rounded-lg border border-indigo-800/50 text-center">
                  <span className="text-xs text-indigo-300 block">사업장</span>
                  <span className="text-lg font-bold text-indigo-200">{stats.workplaceCount}개소</span>
                </div>
                <div className="p-3 bg-blue-950/50 rounded-lg border border-blue-800/50 text-center">
                  <span className="text-xs text-blue-300 block">기존 계정 수정</span>
                  <span className="text-lg font-bold text-blue-200">{stats.updateCount}건</span>
                </div>
                <div className="p-3 bg-emerald-950/50 rounded-lg border border-emerald-800/50 text-center">
                  <span className="text-xs text-emerald-300 block">신규 생성 후보</span>
                  <span className="text-lg font-bold text-emerald-200">{stats.createCandidateCount}건</span>
                </div>
                <div className="p-3 bg-slate-800/60 rounded-lg border border-slate-700 text-center">
                  <span className="text-xs text-slate-400 block">변경 없음</span>
                  <span className="text-lg font-bold text-slate-300">{stats.noChangeCount}건</span>
                </div>
                <div className="p-3 bg-amber-950/50 rounded-lg border border-amber-800/50 text-center">
                  <span className="text-xs text-amber-300 block">충돌/검토필요</span>
                  <span className="text-lg font-bold text-amber-200">{stats.conflictCount}건</span>
                </div>
                <div className="p-3 bg-red-950/50 rounded-lg border border-red-800/50 text-center">
                  <span className="text-xs text-red-300 block">오류/사업장미일치</span>
                  <span className="text-lg font-bold text-red-200">{stats.errorCount}건</span>
                </div>
                <div className="p-3 bg-purple-950/50 rounded-lg border border-purple-800/50 text-center">
                  <span className="text-xs text-purple-300 block">반영 예정 선택</span>
                  <span className="text-lg font-bold text-purple-200">
                    {parsedRows.filter(r => r.isSelected).length}건
                  </span>
                </div>
              </div>

              {/* 역할별 분포 현황 */}
              <div className="flex flex-wrap gap-2 text-xs bg-slate-800/40 p-3 rounded-lg border border-slate-700/60">
                <span className="text-slate-400 self-center font-semibold mr-2">역할별 검증:</span>
                <span className="px-2.5 py-1 bg-slate-800 rounded border border-slate-700 text-slate-300">
                  안전보건총괄책임자: <strong className="text-white">{stats.generalManagerCount}</strong>
                </span>
                <span className="px-2.5 py-1 bg-slate-800 rounded border border-slate-700 text-slate-300">
                  안전보건관리담당자: <strong className="text-white">{stats.safetyHealthManagerCount}</strong>
                </span>
                <span className="px-2.5 py-1 bg-slate-800 rounded border border-slate-700 text-slate-300">
                  관리감독자: <strong className="text-white">{stats.supervisorCount}</strong>
                </span>
                <span className="px-2.5 py-1 bg-slate-800 rounded border border-slate-700 text-slate-300">
                  위험성평가관리담당자: <strong className="text-white">{stats.riskAssessmentManagerCount}</strong>
                </span>
              </div>

              {/* 옵션 설정 체크박스 그룹 */}
              <div className="bg-slate-800/60 border border-slate-700 rounded-lg p-4 space-y-3">
                <span className="text-xs font-bold text-indigo-300 block">일괄반영 선택 항목</span>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                  <label className="flex items-center space-x-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={options.updateDutyRole}
                      onChange={() => handleOptionChange('updateDutyRole')}
                      className="rounded border-slate-600 bg-slate-900 text-indigo-600 focus:ring-indigo-500"
                    />
                    <span className="text-slate-200 font-medium">담당 역할 반영</span>
                  </label>
                  <label className="flex items-center space-x-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={options.updateEmail}
                      onChange={() => handleOptionChange('updateEmail')}
                      className="rounded border-slate-600 bg-slate-900 text-indigo-600 focus:ring-indigo-500"
                    />
                    <span className="text-slate-200 font-medium">Google 이메일 반영</span>
                  </label>
                  <label className="flex items-center space-x-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={options.updateWorkplace}
                      onChange={() => handleOptionChange('updateWorkplace')}
                      className="rounded border-slate-600 bg-slate-900 text-indigo-600 focus:ring-indigo-500"
                    />
                    <span className="text-slate-200 font-medium">소속 사업장 반영</span>
                  </label>
                  <label className="flex items-center space-x-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={options.updateNamePosition}
                      onChange={() => handleOptionChange('updateNamePosition')}
                      className="rounded border-slate-600 bg-slate-900 text-indigo-600 focus:ring-indigo-500"
                    />
                    <span className="text-slate-200 font-medium">성명·직급 반영</span>
                  </label>
                  <label className="flex items-center space-x-2 cursor-pointer col-span-2 sm:col-span-1 text-emerald-400">
                    <input
                      type="checkbox"
                      checked={options.createNewUsers}
                      onChange={() => handleOptionChange('createNewUsers')}
                      className="rounded border-slate-600 bg-slate-900 text-emerald-600 focus:ring-emerald-500"
                    />
                    <span className="font-semibold">미등록 계정 신규 생성</span>
                  </label>
                </div>
              </div>

              {/* 검색 및 필터 컨트롤 */}
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-slate-800/40 p-3 rounded-lg border border-slate-700">
                <div className="flex items-center space-x-2 w-full sm:w-auto">
                  <Filter className="w-4 h-4 text-slate-400 shrink-0" />
                  <select
                    value={statusFilter}
                    onChange={e => setStatusFilter(e.target.value)}
                    className="bg-slate-900 border border-slate-700 text-xs rounded-lg px-3 py-1.5 text-slate-200 focus:outline-none focus:border-indigo-500"
                  >
                    <option value="ALL">전체 상태 보기 ({parsedRows.length})</option>
                    <option value="UPDATE">기존 계정 수정 ({stats.updateCount})</option>
                    <option value="CREATE_CANDIDATE">신규 생성 후보 ({stats.createCandidateCount})</option>
                    <option value="NO_CHANGE">변경 없음 ({stats.noChangeCount})</option>
                    <option value="CONFLICT">충돌 / 검토필요 ({stats.conflictCount})</option>
                    <option value="UNMATCHED_WORKPLACE">사업장 미일치 ({stats.errorCount})</option>
                  </select>
                </div>

                <div className="relative w-full sm:w-64">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={e => setSearchTerm(e.target.value)}
                    placeholder="성명, ID, 사업장 검색..."
                    className="w-full bg-slate-900 border border-slate-700 text-xs rounded-lg pl-9 pr-3 py-1.5 text-slate-200 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              {/* 미리보기 표 */}
              <div className="border border-slate-700 rounded-lg overflow-x-auto max-h-96">
                <table className="w-full text-xs text-left text-slate-300">
                  <thead className="bg-slate-800/90 text-slate-400 sticky top-0 z-10 font-semibold border-b border-slate-700">
                    <tr>
                      <th className="p-3 text-center w-10">
                        <button
                          onClick={toggleSelectAll}
                          title="선택 토글"
                          className="text-slate-400 hover:text-white"
                        >
                          <CheckSquare className="w-4 h-4" />
                        </button>
                      </th>
                      <th className="p-3 text-center w-12">순번</th>
                      <th className="p-3">반영상태</th>
                      <th className="p-3">사업장</th>
                      <th className="p-3">성명 / 직급</th>
                      <th className="p-3">사용자 ID</th>
                      <th className="p-3">Google 이메일</th>
                      <th className="p-3">기존 담당역할</th>
                      <th className="p-3">변경 담당역할</th>
                      <th className="p-3">매칭방법</th>
                      <th className="p-3">사유 및 비고</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {filteredRows.length === 0 ? (
                      <tr>
                        <td colSpan={11} className="p-8 text-center text-slate-500">
                          검색 및 필터 조건에 부합하는 항목이 없습니다.
                        </td>
                      </tr>
                    ) : (
                      filteredRows.map(row => {
                        const existingRoleLabel = row.matchedUser?.safetyDutyRole
                          ? getSafetyDutyRoleLabel(row.matchedUser.safetyDutyRole)
                          : '-';

                        return (
                          <tr
                            key={row.rowIndex}
                            className={`hover:bg-slate-800/50 transition ${
                              row.isSelected ? 'bg-indigo-950/20' : ''
                            }`}
                          >
                            <td className="p-3 text-center">
                              <input
                                type="checkbox"
                                checked={row.isSelected}
                                disabled={!row.isSelectableForImport}
                                onChange={() => toggleRowSelection(row.rowIndex)}
                                className="rounded border-slate-600 bg-slate-900 text-indigo-600 focus:ring-indigo-500 disabled:opacity-30"
                              />
                            </td>
                            <td className="p-3 text-center text-slate-500">{row.rowIndex}</td>
                            <td className="p-3 whitespace-nowrap">
                              {row.status === 'UPDATE' && (
                                <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-blue-900/60 text-blue-200 border border-blue-700">
                                  기존 수정
                                </span>
                              )}
                              {row.status === 'CREATE_CANDIDATE' && (
                                <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-emerald-900/60 text-emerald-200 border border-emerald-700">
                                  신규 생성
                                </span>
                              )}
                              {row.status === 'NO_CHANGE' && (
                                <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-slate-800 text-slate-400 border border-slate-700">
                                  변경 없음
                                </span>
                              )}
                              {row.status === 'CONFLICT' && (
                                <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-amber-900/60 text-amber-200 border border-amber-700">
                                  검토 필요
                                </span>
                              )}
                              {row.status === 'UNMATCHED_WORKPLACE' && (
                                <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-red-900/60 text-red-200 border border-red-700">
                                  사업장 오류
                                </span>
                              )}
                            </td>
                            <td className="p-3 font-medium text-slate-200">
                              {row.matchedSiteName || row.rawWorkplace}
                            </td>
                            <td className="p-3 font-semibold text-white">
                              {row.parsedName}{' '}
                              {row.parsedPosition && (
                                <span className="text-slate-400 font-normal">({row.parsedPosition})</span>
                              )}
                            </td>
                            <td className="p-3 font-mono text-indigo-300">{row.rawUserId}</td>
                            <td className="p-3 text-slate-300 font-mono text-[11px]">
                              {row.parsedEmail || '-'}
                            </td>
                            <td className="p-3 text-slate-400">{existingRoleLabel}</td>
                            <td className="p-3 font-bold text-emerald-400">
                              {row.parsedDutyRoleLabel}
                            </td>
                            <td className="p-3 text-slate-400 text-[11px]">
                              {row.matchMethod === 'USER_ID' && '사용자 ID'}
                              {row.matchMethod === 'EMAIL' && '이메일'}
                              {row.matchMethod === 'NAME_WORKPLACE' && '사업장+이름'}
                              {row.matchMethod === 'NONE' && '신규'}
                            </td>
                            <td className="p-3 text-slate-400 text-[11px] max-w-xs truncate">
                              {row.statusMessage}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {/* STEP 2-1: 최종 실행 확인 팝업 Layer */}
              {step === 'CONFIRM' && (
                <div className="bg-indigo-950/80 border border-indigo-700 rounded-xl p-5 space-y-4">
                  <div className="flex items-center space-x-3 text-indigo-300 font-bold text-base">
                    <ShieldCheck className="w-6 h-6 text-indigo-400" />
                    <span>최종 반영 확인</span>
                  </div>
                  <p className="text-xs text-slate-200 leading-relaxed">
                    선택된 <strong className="text-emerald-400 font-bold">{parsedRows.filter(r => r.isSelected).length}건</strong>의 사용자 정보를 Firestore에 일괄반영합니다.
                    <br />
                    - 기존 사용자 UID 및 시스템 권한(role)은 변경되지 않습니다.
                    <br />
                    - 반영 직후 Firestore 데이터 수신 및 저장 정합성 검증을 자동으로 수행합니다.
                  </p>
                  <div className="flex items-center justify-end space-x-3 pt-2">
                    <button
                      onClick={() => setStep('PREVIEW')}
                      className="px-4 py-2 text-xs font-semibold text-slate-300 bg-slate-800 hover:bg-slate-700 rounded-lg transition"
                    >
                      취소
                    </button>
                    <button
                      onClick={handleStartImport}
                      className="px-5 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg shadow-lg transition"
                    >
                      확인 후 일괄반영 실행
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* STEP 3: 처리 중 진행 상태 */}
          {step === 'PROCESSING' && (
            <div className="py-16 flex flex-col items-center justify-center space-y-6">
              <RefreshCw className="w-12 h-12 text-indigo-400 animate-spin" />
              <div className="text-center space-y-2">
                <h3 className="text-base font-bold text-white">
                  사용자 정보 Firestore 일괄반영 진행 중
                </h3>
                <p className="text-xs text-indigo-300">{processingStage}</p>
                <p className="text-xs text-slate-400">
                  잠시만 기다려 주세요. 중복 실행을 방지하기 위해 창을 닫지 마세요.
                </p>
              </div>
            </div>
          )}

          {/* STEP 4: 최종 결과 보고 */}
          {step === 'RESULT' && result && (
            <div className="space-y-6">
              <div className="p-6 bg-slate-800/80 border border-slate-700 rounded-xl space-y-4">
                <div className="flex items-center space-x-3 text-emerald-400 font-bold text-base">
                  <CheckCircle className="w-6 h-6" />
                  <span>사업장 사용자정보 일괄반영이 완료되었습니다.</span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs pt-2">
                  <div className="p-3 bg-slate-900 rounded border border-slate-700">
                    <span className="text-slate-400 block">전체 반영 대상</span>
                    <strong className="text-base text-white">{result.totalProcessed}건</strong>
                  </div>
                  <div className="p-3 bg-blue-950/40 rounded border border-blue-800/40">
                    <span className="text-blue-300 block">기존 계정 수정</span>
                    <strong className="text-base text-blue-200">{result.updatedCount}건</strong>
                  </div>
                  <div className="p-3 bg-emerald-950/40 rounded border border-emerald-800/40">
                    <span className="text-emerald-300 block">신규 계정 생성</span>
                    <strong className="text-base text-emerald-200">{result.createdCount}건</strong>
                  </div>
                  <div className="p-3 bg-slate-800 rounded border border-slate-700">
                    <span className="text-slate-400 block">변경 없음 / 제외</span>
                    <strong className="text-base text-slate-300">
                      {result.unchangedCount + result.skippedCount}건
                    </strong>
                  </div>
                </div>

                <div className="p-3 bg-indigo-950/30 rounded border border-indigo-800/40 text-xs text-indigo-200 flex items-center justify-between">
                  <span>Firestore 실제 저장 검증 완료: <strong>{result.verifiedCount}건 성공</strong></span>
                  {result.failedVerificationAccounts.length > 0 && (
                    <span className="text-red-400 font-bold">
                      검증 실패: {result.failedVerificationAccounts.length}건
                    </span>
                  )}
                </div>
              </div>

              {/* 결과 항목 상세 리스트 */}
              <div className="border border-slate-700 rounded-lg overflow-x-auto max-h-72">
                <table className="w-full text-xs text-left text-slate-300">
                  <thead className="bg-slate-800 text-slate-400 sticky top-0 font-semibold border-b border-slate-700">
                    <tr>
                      <th className="p-3">사용자 ID</th>
                      <th className="p-3">성명</th>
                      <th className="p-3">사업장</th>
                      <th className="p-3">기존 역할</th>
                      <th className="p-3">변경 역할</th>
                      <th className="p-3">상태</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {result.items.map(item => (
                      <tr key={item.id} className="hover:bg-slate-800/40">
                        <td className="p-3 font-mono text-indigo-300">{item.userId}</td>
                        <td className="p-3 font-semibold text-white">{item.userName}</td>
                        <td className="p-3 text-slate-300">{item.workplaceName}</td>
                        <td className="p-3 text-slate-400">
                          {getSafetyDutyRoleLabel(item.previousDutyRole || '')}
                        </td>
                        <td className="p-3 text-emerald-400 font-bold">
                          {getSafetyDutyRoleLabel(item.newDutyRole || '')}
                        </td>
                        <td className="p-3">
                          <span className="px-2 py-0.5 rounded text-[11px] bg-emerald-900/60 text-emerald-200">
                            {item.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* 모달 하단 푸터 컨트롤 */}
        <div className="px-6 py-4 bg-slate-800/80 border-t border-slate-700 flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="text-xs text-slate-400">
            {step === 'PREVIEW' && (
              <span>
                선택된 <strong className="text-white">{parsedRows.filter(r => r.isSelected).length}건</strong>을 Firestore에 일괄반영합니다.
              </span>
            )}
          </div>

          <div className="flex items-center space-x-3 w-full sm:w-auto justify-end">
            {step === 'SELECT' && (
              <button
                onClick={onClose}
                className="px-4 py-2 text-xs font-semibold text-slate-300 bg-slate-800 hover:bg-slate-700 rounded-lg transition"
              >
                닫기
              </button>
            )}

            {step === 'PREVIEW' && (
              <>
                {stats && (stats.conflictCount > 0 || stats.errorCount > 0) && (
                  <button
                    onClick={handleDownloadErrorCsv}
                    className="px-3.5 py-2 text-xs font-medium text-amber-300 bg-amber-950/60 hover:bg-amber-900/60 border border-amber-800 rounded-lg transition flex items-center space-x-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>검토/오류 항목 다운로드</span>
                  </button>
                )}
                <button
                  onClick={() => {
                    setStep('SELECT');
                    setParsedRows([]);
                    setStats(null);
                  }}
                  className="px-4 py-2 text-xs font-semibold text-slate-300 bg-slate-800 hover:bg-slate-700 rounded-lg transition"
                >
                  다시 파일 선택
                </button>
                <button
                  onClick={() => setStep('CONFIRM')}
                  disabled={parsedRows.filter(r => r.isSelected).length === 0}
                  className="px-5 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 rounded-lg shadow-lg transition flex items-center space-x-1.5"
                >
                  <span>일괄반영 실행</span>
                </button>
              </>
            )}

            {step === 'RESULT' && (
              <>
                <button
                  onClick={handleDownloadErrorCsv}
                  className="px-3.5 py-2 text-xs font-medium text-slate-300 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg transition flex items-center space-x-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>결과 리스트 다운로드</span>
                </button>
                <button
                  onClick={onClose}
                  className="px-5 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg shadow-lg transition"
                >
                  사용자 목록으로 돌아가기
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
