/**
 * @file AccidentStatusTab.tsx
 * @description 사업장별 재해사고 내역서 대장을 등록, 수정, 삭제, 조회 관리하는 메인 독립 탭 컴포넌트입니다.
 *              기능별 파일 분리 규칙에 의거하여 하위 컴포넌트(필터, 통계, 목록 테이블, 폼 입력, 상세보기 모달)를 조합하며,
 *              실시간 하이브리드 데이터 마이그레이션 및 권한 제어를 매끄럽게 처리합니다.
 */

import React, { useState, useEffect, useMemo } from 'react';
import { AccidentRecord, CurrentUser, Workplace } from '../types';
import { db } from '../utils/firebase';
import { 
  syncAccidentRecordsFromRemote, 
  saveAccidentRecordToRemote, 
  deleteAccidentRecordToRemote 
} from '../utils/firebaseSync';
import { logFunctionCall, logEvent } from '../utils/logger';
import { getWorkplaces } from '../data/workplaces';
import { migrateAccidentRecords } from '../utils/accidentMigration';
import { exportAccidentsToCSV, triggerPrint } from '../utils/accidentExcelPdf';
import { deduplicateAccidentsById, isCountableAccident } from '../utils/accidentUtils';
import { isUserAdmin, getAllUsers } from '../utils/authHelper';
import { getCanonicalWorkplaceId } from '../utils/correctiveActionUtils';
import { reconcileSenderDepartmentApprovals } from '../utils/accidentApproval';

// 하위 기능 모듈 임포트
import { AccidentStats } from './accident/AccidentStats';
import { AccidentFilter, FilterState } from './accident/AccidentFilter';
import { AccidentTable } from './accident/AccidentTable';
import { AccidentFormModal } from './accident/AccidentFormModal';
import { AccidentDetailModal } from './accident/AccidentDetailModal';
import { DOCUMENT_INFO } from './accident/AccidentConfig';
import { PrintDocumentFooter } from './PrintDocumentFooter';


import { ShieldAlert, Plus, Download, Printer } from 'lucide-react';

interface AccidentStatusTabProps {
  selectedWpId: string;
  currentWorkplace: Workplace;
  currentUser: CurrentUser | null;
  onAdminReauth: () => Promise<CurrentUser>;
}

/**
 * 재해사고 현황 메인 컨트롤러 탭 컴포넌트
 * @function AccidentStatusTab
 * @param {AccidentStatusTabProps} props - 부모로부터 상속받는 세션 및 사업장 정보
 * @returns {React.JSX.Element} UI 렌더링 엘리먼트
 */
export default function AccidentStatusTab({
  selectedWpId,
  currentWorkplace,
  currentUser,
  onAdminReauth
}: AccidentStatusTabProps): React.JSX.Element {
  logFunctionCall('AccidentStatusTab.Render', { selectedWpId, userId: currentUser?.id });

  // 1. 핵심 전역 상태 선언
  const [accidents, setAccidents] = useState<AccidentRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  
  // 모달 제어 상태
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [isDetailOpen, setIsDetailOpen] = useState(false);
  const [editingRecord, setEditingRecord] = useState<AccidentRecord | null>(null);
  const [selectedRecord, setSelectedRecord] = useState<AccidentRecord | null>(null);

  // 2. 검색 및 필터 다차원 구조체 정의 (기본값 설정)
  const initialFilters: FilterState = {
    year: '전체',
    startDate: '',
    endDate: '',
    siteId: selectedWpId || '전체', // 최초에는 사용자가 고른 사업장으로 타겟 고정
    victimType: '전체',
    injuryBodyPart: '전체',
    injuryClassification: '전체',
    primaryAccidentType: '전체',
    seriousAccidentStatus: '전체',
    absenceType: '전체',
    harmAgent: '',
    rootAgent: '',
    status: '전체',
    victimName: '',
    keyword: ''
  };

  const [filters, setFilters] = useState<FilterState>(initialFilters);

  // 3. 사업장 목록 로드 (getWorkplaces 데이터 취합)
  const workplacesList = useMemo(() => {
    logFunctionCall('AccidentStatusTab.getWorkplacesList');
    return getWorkplaces();
  }, []);

  // 현재 사이트가 교체되면 필터의 사업장 정보도 실시간 갱신 연동
  useEffect(() => {
    logFunctionCall('AccidentStatusTab.syncSelectedSiteFilter', { selectedWpId, userId: currentUser?.id });
    const userCanonical = !isUserAdmin(currentUser) ? getCanonicalWorkplaceId(currentUser) : null;
    const userMatchedWp = userCanonical ? workplacesList.find(w => getCanonicalWorkplaceId(w) === userCanonical) : null;
    const effectiveSiteId = !isUserAdmin(currentUser)
      ? (userMatchedWp?.id || selectedWpId || '전체')
      : (selectedWpId || '전체');

    setFilters(prev => ({
      ...prev,
      siteId: effectiveSiteId
    }));
  }, [selectedWpId, currentUser, workplacesList]);

  // 4. 리모트 및 로컬 데이터 동기화 풀링 & 안전 자동 마이그레이션 실행
  const fetchAndMigrateRecords = async () => {
    logFunctionCall('AccidentStatusTab.fetchAndMigrateRecords');
    setLoading(true);
    try {
      // A. 리모트 풀링
      // 사업장 사용자는 Firestore 보안규칙상 accident_records 전체 컬렉션을 조회할 수 없으므로
      // 반드시 본인 사업장 siteId로 제한한 쿼리를 사용합니다.
      const adminSession = isUserAdmin(currentUser);
      const currentUserCanonical = !adminSession ? getCanonicalWorkplaceId(currentUser) : '';
      const currentUserWorkplace = currentUserCanonical
        ? workplacesList.find(w => getCanonicalWorkplaceId(w) === currentUserCanonical)
        : null;
      const accidentReadScopeSiteId = !adminSession
        ? (currentUserWorkplace?.id || selectedWpId || undefined)
        : undefined;

      // 결재 무결성 복구 직후 stale 캐시가 남지 않도록 이 화면 진입 시 원본을 1회 강제 조회합니다.
      const remoteList = await syncAccidentRecordsFromRemote(db, true, accidentReadScopeSiteId);

      // B. 점진적 마이그레이션 실행 (기존 데이터를 완벽히 유지 및 보호하며 새 스펙으로 정렬)
      const migrated = migrateAccidentRecords(remoteList);

      // 소프트 삭제된 내역 사전 탈락 필터링
      const activeList = migrated.filter(r => r.isDeleted !== true);
      const deduplicatedList = deduplicateAccidentsById(activeList);

      // C. 기존 잘못된 발신부서 최고관리자 승인 상태 자동 복구
      // 최고관리자 화면에서만 원격 데이터까지 즉시 정정하고, 이전 승인 상태는 approval.history에 보존합니다.
      const userAccounts = getAllUsers();
      const repairedList: AccidentRecord[] = [];

      for (const record of deduplicatedList) {
        if (!record.approval) {
          repairedList.push(record);
          continue;
        }

        const repaired = reconcileSenderDepartmentApprovals(
          record.approval,
          record.siteId,
          userAccounts
        );

        if (!repaired.changed) {
          repairedList.push(record);
          continue;
        }

        const repairedRecord: AccidentRecord = {
          ...record,
          approval: repaired.approval,
          updatedAt: new Date().toISOString(),
          updatedBy: currentUser?.id || 'system_approval_repair',
          updatedByUid: currentUser?.id || 'system_approval_repair'
        };

        repairedList.push(repairedRecord);

        if (isUserAdmin(currentUser)) {
          try {
            await saveAccidentRecordToRemote(
              db,
              repairedRecord,
              currentUser?.id || 'system_approval_repair'
            );
            logEvent(
              'ACCIDENT_SENDER_APPROVAL_AUTO_REPAIR',
              `Repaired invalid sender approval for record ${record.id}: ${repaired.reason || 'sender approval mismatch'}`
            );
          } catch (repairSaveErr) {
            console.error('[ACCIDENT_SENDER_APPROVAL_AUTO_REPAIR_SAVE_FAILED]', {
              recordId: record.id,
              repairSaveErr
            });
          }
        }
      }
      
      setAccidents(repairedList);
      logEvent('ACCIDENT_SYNC_MIGRATION', `Fetched, migrated and deduplicated ${repairedList.length} records successfully.`);
    } catch (err) {
      console.error('Failed to sync or migrate accident records:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAndMigrateRecords();
  }, [selectedWpId, currentUser?.id]);

  // 5. 다차원 조건 필터링 메모라이징 파이프라인
  const filteredAccidents = useMemo(() => {
    logFunctionCall('AccidentStatusTab.calculateFilteredAccidents', { filters });
    
    return accidents.filter(acc => {
      // 최고 관리자(admin)가 아닐 경우 다른 사업장의 유출을 미연에 차단 (권한 스코핑 규칙 100% 보장)
      if (!isUserAdmin(currentUser)) {
        const userCanonical = getCanonicalWorkplaceId(currentUser || selectedWpId);
        const accCanonical = getCanonicalWorkplaceId(acc.siteId || acc);
        if (userCanonical && accCanonical && userCanonical !== accCanonical) {
          return false;
        }
      }

      // 사업장 필터링
      if (filters.siteId !== '전체') {
        const filterCanonical = getCanonicalWorkplaceId(filters.siteId);
        const accCanonical = getCanonicalWorkplaceId(acc.siteId || acc);
        if (filterCanonical && accCanonical && filterCanonical !== accCanonical) {
          return false;
        }
      }

      // 연도 필터링
      if (filters.year !== '전체') {
        const accYear = new Date(acc.accidentDate).getFullYear().toString();
        if (accYear !== filters.year) return false;
      }

      // 상세 기간 필터링
      if (filters.startDate && acc.accidentDate < filters.startDate) return false;
      if (filters.endDate && acc.accidentDate > filters.endDate) return false;

      // 피해자 구분 필터링
      if (filters.victimType !== '전체' && acc.victimType !== filters.victimType) {
        return false;
      }

      // 상해 부위 다중 검색 필터링 (injuryBodyParts 내 매칭)
      if (filters.injuryBodyPart !== '전체') {
        const hasPart = acc.injuryBodyParts?.some(ib => ib.part === filters.injuryBodyPart);
        if (!hasPart) return false;
      }

      // 상해 분류 다중 검색 필터링 (injuryClassifications 내 매칭)
      if (filters.injuryClassification !== '전체') {
        const hasClassification = acc.injuryClassifications?.includes(filters.injuryClassification);
        if (!hasClassification) return false;
      }

      // 재해발생 형태 필터링 (primaryAccidentType 기준)
      if (filters.primaryAccidentType !== '전체' && acc.primaryAccidentType !== filters.primaryAccidentType) {
        return false;
      }

      // 중대재해 여부 필터링
      if (filters.seriousAccidentStatus !== '전체' && acc.seriousAccidentStatus !== filters.seriousAccidentStatus) {
        return false;
      }

      // 휴업·사망 구분 필터링
      if (filters.absenceType !== '전체' && acc.absenceType !== filters.absenceType) {
        return false;
      }

      // 가해물 검색 (부분 일치)
      if (filters.harmAgent.trim() && !acc.harmAgent?.toLowerCase().includes(filters.harmAgent.toLowerCase())) {
        return false;
      }

      // 기인물 검색 (부분 일치)
      if (filters.rootAgent.trim() && !acc.rootAgent?.toLowerCase().includes(filters.rootAgent.toLowerCase())) {
        return false;
      }

      // 처리 상태 필터링
      if (filters.status !== '전체' && acc.status !== filters.status) {
        return false;
      }

      // 피해자 성명 부분일치 검색
      if (filters.victimName.trim() && !acc.victimName?.toLowerCase().includes(filters.victimName.toLowerCase())) {
        return false;
      }

      // 키워드 통합 검색 (사고 경위 및 예방 대책)
      if (filters.keyword.trim()) {
        const kw = filters.keyword.toLowerCase();
        const descMatch = acc.accidentDescription?.toLowerCase().includes(kw);
        const measureMatch = acc.recurrencePreventionMeasures?.toLowerCase().includes(kw);
        const remarkMatch = acc.accidentTypeOther?.toLowerCase().includes(kw);
        if (!descMatch && !measureMatch && !remarkMatch) {
          return false;
        }
      }

      return true;
    });
  }, [accidents, filters, currentUser, selectedWpId]);

  // 6. 필터 리셋 처리
  const handleResetFilters = () => {
    logFunctionCall('AccidentStatusTab.handleResetFilters');
    setFilters(initialFilters);
  };

  // 7. CRUD - 신규 생성 모달 가동
  const handleOpenCreateModal = () => {
    logFunctionCall('AccidentStatusTab.handleOpenCreateModal');
    setEditingRecord(null);
    setIsFormOpen(true);
  };

  // 8. CRUD - 수정 모달 가동
  const handleOpenEditModal = (record: AccidentRecord) => {
    logFunctionCall('AccidentStatusTab.handleOpenEditModal', { recordId: record.id });
    setEditingRecord(record);
    setIsFormOpen(true);
  };

  // 9. CRUD - 상세조회 모달 가동
  const handleOpenDetailModal = (record: AccidentRecord) => {
    logFunctionCall('AccidentStatusTab.handleOpenDetailModal', { recordId: record.id });
    setSelectedRecord(record);
    setIsDetailOpen(true);
  };

  // 10. CRUD - 저장 트랜잭션 동기화 (FormModal 완료 후 호출됨)
  const handleSaveRecord = async (record: AccidentRecord) => {
    logFunctionCall('AccidentStatusTab.handleSaveRecord', { recordId: record.id, status: record.status });
    
    try {
      // A. 원격 파이어스토어 저장 및 로컬 스토리지 캐싱
      await saveAccidentRecordToRemote(db, record, currentUser?.id || 'anonymous');

      // B. 로컬 상태 최적 갱신
      setAccidents(prev => {
        const exists = prev.some(x => x.id === record.id);
        if (exists) {
          return prev.map(x => x.id === record.id ? record : x);
        }
        return [record, ...prev];
      });

      alert('재해사고 조사 대장이 안전하게 저장 동기화되었습니다.');
    } catch (err) {
      console.error('Failed to save accident record callback:', err);
      throw err;
    }
  };

  // 11. CRUD - 소프트 삭제 실행
  const handleDeleteRecord = async (id: string) => {
    logFunctionCall('AccidentStatusTab.handleDeleteRecord', { id });
    if (!window.confirm('선택하신 재해사고 조사 기록을 영구 삭제 처리하시겠습니까?\n이 작업은 되돌릴 수 없습니다.')) {
      return;
    }

    try {
      // 리모트 소프트 삭제 혹은 하드 삭제 동기화 호출
      await deleteAccidentRecordToRemote(db, id, currentUser?.id || 'anonymous');

      // 로컬 상태 즉시 제외
      setAccidents(prev => prev.filter(x => x.id !== id));
      logEvent('ACCIDENT_DELETE', `Deleted accident record successfully: ${id}`);
      alert('정상적으로 삭제 처리되었습니다.');
    } catch (err) {
      console.error('Failed to delete accident record:', err);
      alert('데이터 삭제 연동 중 장애가 발생하였습니다.');
    }
  };

  // 12. 엑셀 내보내기 대리 작동
  const handleExportCSVAction = () => {
    logFunctionCall('AccidentStatusTab.handleExportCSVAction');
    exportAccidentsToCSV(filteredAccidents, currentWorkplace.name);
  };

  // 13. PDF 인쇄 대리 작동
  const handlePrintAction = () => {
    logFunctionCall('AccidentStatusTab.handlePrintAction');
    triggerPrint();
  };

  return (
    <div id="accident-status-tab-root" className="space-y-4">
      
      {/* A. 탭 서두 타이틀 및 종합 컨트롤 타워 */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 bg-white border border-slate-200/80 rounded-2xl p-4 shadow-3xs print:hidden">
        <div className="flex items-center gap-3">
          <div className="p-2.5 bg-rose-50 text-rose-600 rounded-xl">
            <ShieldAlert className="w-5 h-5 animate-pulse" />
          </div>
          <div>
            <h1 className="text-sm font-black text-slate-800 tracking-tight">재해사고 현황 및 공장 안심 모니터링</h1>
            <p className="text-[10.5px] text-slate-400 font-bold mt-0.5">
              현재 사업장: <span className="text-slate-600">{currentWorkplace.name}</span> | 사고 및 상해 유형 교차 정밀 조사서
            </p>
          </div>
        </div>

        {/* 액션 버튼 그룹 */}
        <div className="flex items-center gap-1.5 self-stretch sm:self-auto justify-end">
          <button
            type="button"
            onClick={handleExportCSVAction}
            className="flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-slate-600 hover:text-indigo-600 hover:bg-indigo-50 border border-slate-200 rounded-xl transition cursor-pointer"
            title="필터 결과 기반 엑셀 파일 다운로드"
          >
            <Download className="w-3.5 h-3.5" />
            엑셀 출력
          </button>
          
          <button
            type="button"
            onClick={handlePrintAction}
            className="flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-slate-600 hover:text-indigo-600 hover:bg-indigo-50 border border-slate-200 rounded-xl transition cursor-pointer"
            title="보고용 PDF 인쇄창 기동"
          >
            <Printer className="w-3.5 h-3.5" />
            인쇄 (PDF)
          </button>

          <button
            type="button"
            onClick={handleOpenCreateModal}
            className="flex items-center gap-1.5 px-4.5 py-2 text-xs font-black text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl shadow-xs transition cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            신규 재해사고 등록
          </button>
        </div>
      </div>

      {/* B. 종합 통계 계측 보드 구역 (우리가 모듈 분리한 AccidentStats 탑재) */}
      <AccidentStats accidents={filteredAccidents} />

      {/* C. 다차원 정밀 조건 검색 필터 패널 (우리가 모듈 분리한 AccidentFilter 탑재) */}
      <AccidentFilter 
        filters={filters} 
        setFilters={setFilters} 
        workplaces={workplacesList} 
        onReset={handleResetFilters} 
      />

      {/* D. 메인 리스트 격자 데이터 테이블 (우리가 모듈 분리한 AccidentTable 탑재) */}
      {loading ? (
        <div className="py-16 text-center text-slate-400 font-bold animate-pulse text-xs bg-white border border-slate-200 rounded-2xl">
          실시간 안전보건 데이터베이스 동기화 및 마이그레이션을 준비하는 중입니다...
        </div>
      ) : filteredAccidents.length === 0 ? (
        <div className="py-16 text-center text-slate-400 font-bold text-xs bg-slate-50/50 border border-dashed border-slate-200 rounded-2xl">
          선별 조건 필터에 부합하는 재해사고 등록 내역서가 포착되지 않았습니다.
        </div>
      ) : (
        <AccidentTable 
          accidents={filteredAccidents} 
          onView={handleOpenDetailModal} 
          onEdit={handleOpenEditModal} 
          onDelete={handleDeleteRecord} 
          currentUserId={currentUser?.id || 'anonymous'} 
          currentUserRole={currentUser?.role || 'user'} 
        />
      )}

      {/* E. 신규 등록 및 수정 전담 폼 모달 */}
      <AccidentFormModal 
        isOpen={isFormOpen} 
        onClose={() => setIsFormOpen(false)} 
        onSave={handleSaveRecord} 
        editingRecord={editingRecord} 
        workplaces={workplacesList} 
        currentUserId={currentUser?.id || 'anonymous'} 
        currentUserRole={currentUser?.role || 'user'} 
        userWorkplaceId={
          !isUserAdmin(currentUser)
            ? (workplacesList.find(w => getCanonicalWorkplaceId(w) === getCanonicalWorkplaceId(currentUser))?.id || currentUser?.workplaceId || currentUser?.siteId || selectedWpId)
            : undefined
        } 
        currentUser={currentUser}
        onAdminReauth={onAdminReauth}
      />

      {/* F. 상세조회 전담 대장 모달 */}
      <AccidentDetailModal 
        isOpen={isDetailOpen} 
        onClose={() => setIsDetailOpen(false)} 
        record={selectedRecord} 
        currentUser={currentUser}
        onSave={handleSaveRecord}
      />

      {/* 인쇄 전용 헤더 및 푸터 디자인 영역 */}
      <div className="hidden print:block text-center border-b border-slate-300 pb-4 mb-4">
        <h2 className="text-lg font-black text-slate-900">[ {currentWorkplace.name} ] 재해사고 종합 대장 보고서</h2>
        <span className="text-[10px] text-slate-500 block mt-1">출력 일자: {new Date().toLocaleString()} | 수신처: 본사 안전보건경영실</span>
      </div>

      <PrintDocumentFooter
        documentNumber={DOCUMENT_INFO.accidentReport.documentNumber}
        companyName={DOCUMENT_INFO.accidentReport.companyName}
        paperSize={DOCUMENT_INFO.accidentReport.paperSize}
      />


    </div>
  );
}
