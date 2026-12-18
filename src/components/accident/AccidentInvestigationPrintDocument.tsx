/**
 * @file AccidentInvestigationPrintDocument.tsx
 * @description 재해사고 조사대장(사고경위서 및 재발방지 계획서) 출력 및 PDF 저장을 위한 A4 규격 전용 컴포넌트입니다.
 *              - 4-5페이지 구조를 유지하며, 실제 HTML 표, 체크박스 및 서명 란을 정밀 렌더링합니다.
 *              - 개인정보 마스킹 옵션에 따라 성명 및 생년월일을 동적 비식별화 처리합니다.
 *              - 전자서명 데이터 및 현장 실물 증빙 도판(Photo)을 디스크로부터 복원 및 바인딩합니다.
 */

import { isPdfAttachment } from '../../utils/evidenceAttachments';
import React from 'react';
import { AccidentRecord, AccidentApprovalData, AccidentApprovalStep } from '../../types';
import { logFunctionCall } from '../../utils/logger';
import { getLocalSignature } from '../../utils/accidentApproval';
import { getPhotoDisplaySrc } from '../../utils/photoUtils';
import { 
  VICTIM_TYPE_LABELS, 
  INJURY_CLASSIFICATION_LABELS, 
  ACCIDENT_TYPE_LABELS,
  SIDE_LABELS,
  DOCUMENT_INFO,
  ACCIDENT_REPORT_TITLE
} from './AccidentConfig';

export interface AccidentInvestigationPrintDocumentProps {
  /** 현재 출력할 대상 재해사고 레코드 */
  accident: AccidentRecord;
  /** 결재 단계 마스터 데이터 */
  approval: AccidentApprovalData | undefined;
  /** 개인정보 마스킹 적용 여부 */
  maskPersonalInfo?: boolean;
}

/**
 * 성명을 가리는 마스킹 함수 (예: 홍길동 -> 홍**)
 * @function maskName
 * @param {string | undefined} name - 원본 성명
 * @returns {string} 마스킹된 성명
 */
export const maskName = (name: string | undefined): string => {
  if (!name) return '-';
  const trimmed = name.trim();
  if (trimmed.length <= 1) return trimmed;
  if (trimmed.length === 2) return trimmed.charAt(0) + '*';
  return trimmed.charAt(0) + '*'.repeat(trimmed.length - 1);
};

/**
 * 생년월일을 가리는 마스킹 함수 (예: 1976.04.12 -> 1976.**.**)
 * @function maskBirthdate
 * @param {string | undefined} date - 원본 생년월일
 * @returns {string} 마스킹된 생년월일
 */
export const maskBirthdate = (date: string | undefined): string => {
  if (!date) return '-';
  const trimmed = date.trim();
  if (trimmed.length < 4) return trimmed;
  return trimmed.substring(0, 4) + '.**.**';
};

/**
 * 날짜 형식을 YYYY.MM.DD 형태로 변환하는 함수
 * @function formatDate
 * @param {string | undefined | null} dateStr - 원본 날짜
 * @returns {string} 변환된 날짜 문자열
 */
const formatDate = (dateStr: string | undefined | null): string => {
  if (!dateStr) return '-';
  const dateObj = new Date(dateStr);
  if (isNaN(dateObj.getTime())) {
    // 이미 YYYY-MM-DD 형식이거나 YYYY.MM.DD인 경우 그대로 반환하되 구분선 가공
    return dateStr.replace(/-/g, '.');
  }
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}.${m}.${d}`;
};

/**
 * @function AccidentInvestigationPrintDocument
 * @description 인쇄 전용 영역에서 출력되는 공식 대장 규격 컴포넌트입니다.
 */
export const AccidentInvestigationPrintDocument: React.FC<AccidentInvestigationPrintDocumentProps> = ({
  accident,
  approval,
  maskPersonalInfo = false
}) => {
  logFunctionCall('AccidentInvestigationPrintDocument.render', { 
    accidentId: accident.id, 
    maskPersonalInfo,
    photosCount: accident.accidentScenePhotos?.length || 0 
  });

  const siteName = accident.siteName || '본사';
  const accidentDate = formatDate(accident.accidentDate);
  const accidentTime = accident.accidentTime || '-';
  const accidentLocation = accident.accidentLocation || '미입력';

  const rawName = accident.victimName;
  const displayName = maskPersonalInfo ? maskName(rawName) : (rawName || '-');

  const rawBirth = accident.victimBirthdate || accident.birthDate;
  const displayBirthDate = maskPersonalInfo ? maskBirthdate(rawBirth) : (rawBirth ? formatDate(rawBirth) : '-');

  const hireDate = formatDate(
    accident.hireDate
    ?? accident.victimHireDate
    ?? (accident as any).employmentDate
    ?? (accident as any).joinDate
    ?? (accident as any).entryDate
  );
  const victimType = accident.victimType;

  // 최종 수정자 이름 포맷팅 (UID 또는 Display Name)
  const finalEditorDisplayName =
    (accident as any).updatedByNameSnapshot ||
    accident.updatedBy ||
    accident.updatedByUid ||
    '-';

  // 5단계 결재 수립 데이터 바인딩
  const steps = approval?.steps || [];
  const step1 = steps.find(s => s.stepOrder === 1);
  const step2 = steps.find(s => s.stepOrder === 2);
  const step3 = steps.find(s => s.stepOrder === 3);
  const step4 = steps.find(s => s.stepOrder === 4);
  const step5 = steps.find(s => s.stepOrder === 5);

  /**
   * 결재 단계별 서명 이미지 URL 복원 헬퍼
   */
  const getSignatureSrc = (step: AccidentApprovalStep | undefined): string | null => {
    if (!step || step.status !== 'approved') return null;
    return step.signatureImageUrl || (step.signatureId ? getLocalSignature(step.signatureId) : null);
  };

  const step1Sig = getSignatureSrc(step1);
  const step2Sig = getSignatureSrc(step2);
  const step3Sig = getSignatureSrc(step3);
  const step4Sig = getSignatureSrc(step4);
  const step5Sig = getSignatureSrc(step5);

  // 상해 부위 가독성 문자열로 가공
  const bodyPartsStr = accident.injuryBodyParts && accident.injuryBodyParts.length > 0 
    ? accident.injuryBodyParts.map(ib => {
        const sidePrefix = ib.side && ib.side !== 'none' ? `[${SIDE_LABELS[ib.side] || ib.side}] ` : '';
        const detailSuffix = ib.detail ? ` (${ib.detail})` : '';
        return `${sidePrefix}${ib.part}${detailSuffix}`;
      }).join(', ')
    : '미입력';

  const detailBodyPartsStr = accident.injuryBodyParts && accident.injuryBodyParts.length > 0
    ? accident.injuryBodyParts.map(ib => ib.detail || '-').filter(d => d !== '-').join(', ') || '상세내용 없음'
    : '미입력';

  // 상해 분류 목록 보유 여부 분석
  const activeClassifications = accident.injuryClassifications || [];
  const otherClassificationValue = accident.injuryClassificationOther ? `기타 (${accident.injuryClassificationOther})` : '기타';

  // 재해발생 형태 목록
  const activeAccidentTypes = accident.secondaryAccidentTypes || [];
  const primaryTypeLabel = ACCIDENT_TYPE_LABELS[accident.primaryAccidentType || ''] || accident.accidentTypeOther || '기타';

  // 가해물 / 기인물
  const harmAgent = accident.harmAgent || accident.harmfulObject || '미입력';
  const rootAgent = accident.rootAgent || accident.causalObject || '미입력';

  // 1. 항목 정의를 하나의 배열에서 관리 (사용자 필수 가이드 준수)
  const ACCIDENT_PRINT_SECTIONS = [
    { key: "victim-info", title: "재해자 인적사항" },
    { key: "injury-info", title: "상해내용" },
    { key: "accident-type", title: "재해발생 형태" },
    { key: "accident-description", title: "사고경위" },
    { key: "scene-photos", title: "재해현장 사진" },
    { key: "accident-summary", title: "재해발생 개요" },
    { key: "cause-analysis", title: "재해발생 원인 및 분석" },
    { key: "prevention", title: "재발방지대책" },
    { key: "approval", title: "원장 등록 및 시스템 보고 정보" }
  ] as const;

  /**
   * @function getSections
   * @description 각 인쇄 항목들의 가시성(visible) 상태를 종합하여 동적 인쇄 대기 목록을 구성합니다.
   *              상해내용(2번), 재해발생형태(3번), 원인분석(7번) 등 핵심 보고 영역은
   *              데이터 유무와 무관하게 항상 출력하도록 강제합니다. (미입력 대응 포함)
   * @returns {Array} 가시성이 마킹된 섹션 리스트
   */
  const getSections = () => {
    logFunctionCall('AccidentInvestigationPrintDocument.getSections', { id: accident.id });
    return ACCIDENT_PRINT_SECTIONS.map(s => {
      let visible = true;
      if (s.key === 'scene-photos') {
        visible = !!(accident.accidentScenePhotos && accident.accidentScenePhotos.length > 0);
      }
      return {
        ...s,
        visible
      };
    });
  };

  const sections = getSections();
  const visibleSections = sections.filter(s => s.visible);

  /**
   * @function getSectionInfo
   * @description 주어진 섹션 키에 매칭되는 실제 일련번호(1부터 순차 증가)와 한글 항목명을 찾아 반환합니다.
   * @param {string} key - 섹션 고유 식별값
   * @returns {{ num: number, title: string } | null} 검색 결과 개체 또는 Null
   */
  const getSectionInfo = (key: string) => {
    logFunctionCall('AccidentInvestigationPrintDocument.getSectionInfo', { key });
    const idx = visibleSections.findIndex(s => s.key === key);
    if (idx === -1) return null;
    return {
      num: idx + 1,
      title: visibleSections[idx].title
    };
  };

  /**
   * @function isSectionVisible
   * @description 현재 섹션 키가 실제 렌더링(출력) 대상으로 승인되었는지 여부를 확인합니다.
   * @param {string} key - 섹션 고유 식별값
   * @returns {boolean} 가시 여부
   */
  const isSectionVisible = (key: string): boolean => {
    logFunctionCall('AccidentInvestigationPrintDocument.isSectionVisible', { key });
    return visibleSections.some(s => s.key === key);
  };

  /**
   * @function AccidentPrintSectionTitle
   * @description 재해사고 상세 조사대장의 개별 인쇄단위에 항목 타이틀 번호를 통일성 있게 제공합니다.
   * @param {string} sectionKey - 섹션 식별 키
   */
  const AccidentPrintSectionTitle: React.FC<{ sectionKey: string }> = ({ sectionKey }) => {
    const info = getSectionInfo(sectionKey);
    if (!info) return null;
    return (
      <h2 className="accident-print-section-title text-[10pt] font-extrabold border-l-4 border-black pl-2 mb-2">
        {info.num}. {info.title}
      </h2>
    );
  };

  const victimInfo = getSectionInfo('victim-info');
  const injuryInfo = getSectionInfo('injury-info');
  const accidentType = getSectionInfo('accident-type');
  const accidentDescription = getSectionInfo('accident-description');
  const scenePhotos = getSectionInfo('scene-photos');
  const accidentSummary = getSectionInfo('accident-summary');
  const causeAnalysis = getSectionInfo('cause-analysis');
  const prevention = getSectionInfo('prevention');
  const approvalInfo = getSectionInfo('approval');

  /**
   * @function hasPrintableValue
   * @description 값이 존재하며 인쇄/렌더링에 의미 있는 실제 값인지 판정합니다.
   * @param {unknown} value - 검증할 임의의 값
   * @returns {boolean} 출력 가능 여부
   */
  const hasPrintableValue = (value: unknown): boolean => {
    logFunctionCall('AccidentInvestigationPrintDocument.hasPrintableValue', { value });
    if (value === null || value === undefined) {
      return false;
    }
    if (typeof value === "string") {
      const trimmed = value.trim();
      return trimmed.length > 0 && trimmed !== '미입력' && trimmed !== '-';
    }
    if (Array.isArray(value)) {
      return value.length > 0;
    }
    return true;
  };

  const victimTypeLabels: Record<string, string> = {
    employee: "근로자",
    daily_worker: "일용직",
    mt_transport_operator: "MT운송사업자",
    contractor_employee: "협력업체 직원"
  };

  const selectedClassifications = activeClassifications.map(code => {
    const label = INJURY_CLASSIFICATION_LABELS[code] || code;
    if (code === 'other') {
      return accident.injuryClassificationOther ? `기타 (${accident.injuryClassificationOther})` : '기타';
    }
    return label;
  });

  // 공통 반복 문서 하단 푸터 렌더러
  const renderFooter = () => (
    <div className="accident-print-footer">
      <span className="accident-print-footer-left">{DOCUMENT_INFO.accidentReport.documentNumber}</span>
      <span className="accident-print-footer-center">{DOCUMENT_INFO.accidentReport.companyName}</span>
      <span className="accident-print-footer-right">{DOCUMENT_INFO.accidentReport.paperSize}</span>
    </div>
  );

  /**
   * 인쇄 전용 결재 셀 렌더러 (전자확인/전자승인 정보 또는 레거시 서명 이미지 바인딩)
   */
  const renderPrintApprovalCell = (step: AccidentApprovalStep | undefined, stepNum: number) => {
    if (!step || step.status !== 'approved') {
      return (
        <span className="text-slate-400 font-bold italic text-[7pt]">
          {step?.status === 'rejected' ? '반려' : '결재 대기'}
        </span>
      );
    }

    if (step.approvalMethod === 'AUTHENTICATED_ACCOUNT' || step.verificationCode || !step.signatureImageUrl) {
      return (
        <div className="flex flex-col items-center justify-center p-0.5 leading-tight">
          <span className="font-extrabold text-[7pt] text-emerald-800">
            [{stepNum === 1 ? '전자확인' : '전자승인'}]
          </span>
          <span className="font-bold text-[7.5pt] text-black truncate max-w-[65px]">
            {step.approverName || step.assignedUserNameSnapshot}
          </span>
          {step.approverPosition && (
            <span className="text-[6.5pt] text-slate-600">
              {step.approverPosition}
            </span>
          )}
          {step.verificationCode && (
            <span className="text-[6pt] font-mono text-slate-500">
              {step.verificationCode}
            </span>
          )}
        </div>
      );
    } else {
      return (
        <img 
          src={step.signatureImageUrl} 
          alt={`${stepNum}단계서명`} 
          className="h-8 max-w-full mx-auto object-contain mix-blend-multiply" 
          referrerPolicy="no-referrer" 
        />
      );
    }
  };

  return (
    <>
      <style>{`
        :root {
          --accident-print-footer-height: 8mm;
          --accident-print-footer-bottom: 5mm;
          --accident-print-footer-safe-area: 16mm;
        }

        .accident-print-title {
          margin: 0 0 6mm !important;
          text-align: center !important;
          font-size: 18pt !important;
          font-weight: 700 !important;
          line-height: 1.3 !important;
          color: #000000 !important;
          word-break: keep-all !important;
        }

        @media print {
          /* 1. 용지 규격 정의 (상단 10mm, 하단 20mm, 좌측 10mm, 우측 10mm) */
          @page {
            size: A4 portrait;
            margin: 10mm 10mm 20mm 10mm !important;
          }

          /* 2. 본문 및 페이지 여백 제어 */
          .accident-print-document {
            display: block !important;
            box-sizing: border-box !important;
            padding-bottom: 18mm !important;
          }

          .accident-print-page-content {
            box-sizing: border-box !important;
            padding-bottom: 16mm !important;
          }

          /* 3. 푸터 반복 출력 제어 */
          .accident-print-footer {
            position: fixed !important;
            left: 10mm !important;
            right: 10mm !important;
            bottom: 5mm !important;
            display: grid !important;
            grid-template-columns: 1fr 1fr 1fr !important;
            align-items: center !important;
            min-height: 7mm !important;
            padding-top: 1.5mm !important;
            border-top: 1px solid #000000 !important;
            background: #ffffff !important;
            color: #000000 !important;
            font-size: 8.5pt !important;
            line-height: 1.2 !important;
            z-index: 20 !important;
            box-sizing: border-box !important;
          }

          .accident-print-footer-left {
            text-align: left !important;
            white-space: nowrap !important;
          }

          .accident-print-footer-center {
            text-align: center !important;
            white-space: nowrap !important;
            font-weight: bold !important;
          }

          .accident-print-footer-right {
            text-align: right !important;
            white-space: nowrap !important;
          }

          /* 4. 마지막 표 출력 하단 여백 및 페이지 분리 방지 */
          .accident-print-system-info {
            margin-bottom: 12mm !important;
            break-inside: avoid !important;
            page-break-inside: avoid !important;
          }

          /* 5. 표 셀 긴 텍스트 줄바꿈 강제 */
          .accident-print-table td {
            overflow-wrap: anywhere !important;
            word-break: break-all !important;
          }

          /* 마지막 섹션 뒤 강제 분리 방지 */
          .accident-print-page:last-child,
          .accident-print-section:last-child {
            break-after: auto !important;
            page-break-after: auto !important;
          }
        }

        /* 6. 인쇄 미리보기용 CSS도 동일하게 설정 */
        .accident-print-preview {
          position: relative !important;
          padding-bottom: 18mm !important;
        }

        .accident-print-preview .accident-print-footer {
          position: absolute !important;
          left: 10mm !important;
          right: 10mm !important;
          bottom: 5mm !important;
          display: grid !important;
          grid-template-columns: 1fr 1fr 1fr !important;
          align-items: center !important;
          min-height: 7mm !important;
          padding-top: 1.5mm !important;
          border-top: 1px solid #000000 !important;
          background: #ffffff !important;
          color: #000000 !important;
          font-size: 8.5pt !important;
          line-height: 1.2 !important;
          box-sizing: border-box !important;
        }

        .accident-print-preview .accident-print-footer-left {
          text-align: left !important;
          white-space: nowrap !important;
        }

        .accident-print-preview .accident-print-footer-center {
          text-align: center !important;
          white-space: nowrap !important;
          font-weight: bold !important;
        }

        .accident-print-preview .accident-print-footer-right {
          text-align: right !important;
          white-space: nowrap !important;
        }
      `}</style>
      <div className="accident-print-document accident-print-preview font-sans text-black leading-relaxed hidden print:block space-y-6" id="accident-print-document-container">
      
      {/* 제목 영역 (가운데 정렬, 한 줄 표시, 굵은 글씨) */}
      <h1 className="accident-print-title">{ACCIDENT_REPORT_TITLE}</h1>

      {/* 1페이지 상단: 5단 순차 결재선 및 하단 구분선 */}
      <div className="flex justify-end border-b-2 border-black pb-3">
        
        {/* 5단 순차 결재선 테이블 */}
        <div className="flex gap-2.5">
          {/* 발신부서 (1, 2단계) */}
          <table className="accident-print-table-mini border-collapse border border-black text-[7.5pt] w-[135px] text-center">
            <thead>
              <tr className="bg-slate-100">
                <th colSpan={2} className="border border-black font-black p-1 text-[8pt] text-center">발신부서</th>
              </tr>
            </thead>
            <tbody>
              <tr className="h-4">
                <td className="border border-black font-bold w-1/2 p-0.5 text-center">담당자</td>
                <td className="border border-black font-bold w-1/2 p-0.5 text-center">총괄책임자</td>
              </tr>
              <tr style={{ height: '40px' }}>
                <td className="border border-black p-1 text-center align-middle">
                  {renderPrintApprovalCell(step1, 1)}
                </td>
                <td className="border border-black p-1 text-center align-middle">
                  {renderPrintApprovalCell(step2, 2)}
                </td>
              </tr>
              <tr className="bg-slate-50/50">
                <td className="border border-black p-0.5 font-mono text-[7pt] text-center">{step1?.approvedAt ? step1.approvedAt.split(' ')[0] : '-'}</td>
                <td className="border border-black p-0.5 font-mono text-[7pt] text-center">{step2?.approvedAt ? step2.approvedAt.split(' ')[0] : '-'}</td>
              </tr>
            </tbody>
          </table>

          {/* 수신부서 (3, 4, 5단계) */}
          <table className="accident-print-table-mini border-collapse border border-black text-[7.5pt] w-[202px] text-center">
            <thead>
              <tr className="bg-slate-100">
                <th colSpan={3} className="border border-black font-black p-1 text-[8pt] text-center">수신부서</th>
              </tr>
            </thead>
            <tbody>
              <tr className="h-4">
                <td className="border border-black font-bold w-1/3 p-0.5 text-center">개선팀 담당</td>
                <td className="border border-black font-bold w-1/3 p-0.5 text-center">개선팀장</td>
                <td className="border border-black font-bold w-1/3 p-0.5 text-center">담당임원</td>
              </tr>
              <tr style={{ height: '40px' }}>
                <td className="border border-black p-1 text-center align-middle">
                  {renderPrintApprovalCell(step3, 3)}
                </td>
                <td className="border border-black p-1 text-center align-middle">
                  {renderPrintApprovalCell(step4, 4)}
                </td>
                <td className="border border-black p-1 text-center align-middle">
                  {renderPrintApprovalCell(step5, 5)}
                </td>
              </tr>
              <tr className="bg-slate-50/50">
                <td className="border border-black p-0.5 font-mono text-[7pt] text-center">{step3?.approvedAt ? step3.approvedAt.split(' ')[0] : '-'}</td>
                <td className="border border-black p-0.5 font-mono text-[7pt] text-center">{step4?.approvedAt ? step4.approvedAt.split(' ')[0] : '-'}</td>
                <td className="border border-black p-0.5 font-mono text-[7pt] text-center">{step5?.approvedAt ? step5.approvedAt.split(' ')[0] : '-'}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* 1. 재해자 인적사항 */}
      {isSectionVisible('victim-info') && (
        <div className="accident-print-section pt-2">
          <AccidentPrintSectionTitle sectionKey="victim-info" />
          
          <table className="accident-print-table text-[9pt] border border-black w-full text-left">
            <tbody>
              <tr>
                <th className="border border-black bg-slate-100 p-1.5 font-bold text-center w-[15%]">사업장</th>
                <td className="border border-black p-1.5 w-[35%] font-medium">{siteName}</td>
                <th className="border border-black bg-slate-100 p-1.5 font-bold text-center w-[15%]">재해일자</th>
                <td className="border border-black p-1.5 w-[35%] font-medium font-mono">{accidentDate}</td>
              </tr>
              <tr>
                <th className="border border-black bg-slate-100 p-1.5 font-bold text-center w-[15%]">재해시간</th>
                <td className="border border-black p-1.5 w-[35%] font-medium font-mono">{accidentTime}</td>
                <th className="border border-black bg-slate-100 p-1.5 font-bold text-center w-[15%]">재해장소</th>
                <td className="border border-black p-1.5 w-[35%] font-medium">{accidentLocation}</td>
              </tr>
            </tbody>
          </table>

          {/* 등록된 피해자 구분 1행 축소 테이블 */}
          <table className="accident-print-table text-[9pt] border border-black w-full text-center mt-[-1px]">
            <thead>
              <tr className="bg-slate-100 font-bold">
                <th className="border border-black p-1.5 w-[20%] text-center">피해자 구분</th>
                <th className="border border-black p-1.5 w-[20%] text-center">성명</th>
                <th className="border border-black p-1.5 w-[25%] text-center">부서·직위</th>
                <th className="border border-black p-1.5 w-[18%] text-center">
                  {'입사(계약) 일자'}
                </th>
                <th className="border border-black p-1.5 w-[17%] text-center">생년월일</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th className="border border-black bg-slate-50/50 p-1.5 font-bold">
                  {victimTypeLabels[victimType || ''] || '미입력'}
                </th>
                <td className="border border-black p-1.5 font-medium">{displayName}</td>
                <td className="border border-black p-1.5 font-medium">
                  {[accident.victimDepartment || accident.department, accident.victimPosition || accident.position].filter(Boolean).join(' / ') || '-'}
                </td>
                <td className="border border-black p-1.5 font-mono">{hireDate || '-'}</td>
                <td className="border border-black p-1.5 font-mono">{displayBirthDate || '-'}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      {/* 2. 상해내용 */}
      {isSectionVisible('injury-info') && (
        <div className="accident-print-section pt-2">
          <AccidentPrintSectionTitle sectionKey="injury-info" />
          
          <table className="accident-print-table text-[9pt] border border-black w-full text-left">
            <tbody>
              {/* 휴업 사망 구분 및 일수 */}
              <tr>
                <th className="border border-black bg-slate-100 p-1.5 font-bold text-center w-[15%]">휴업·사망 구분</th>
                <td className="border border-black p-1.5 w-[35%] font-medium">
                  {accident.absenceType === 'none' ? '무장해' :
                   accident.absenceType === 'lost_time' ? '휴업재해' :
                   accident.absenceType === 'lost_time_30_plus' ? '휴업재해(30일 이상)' :
                   accident.absenceType === 'fatal' ? '사망' :
                   accident.absenceType === 'under_review' ? '확인 중' : '미입력'}
                </td>
                <th className="border border-black bg-slate-100 p-1.5 font-bold text-center w-[15%]">휴업일수</th>
                <td className="border border-black p-1.5 w-[35%] font-medium font-mono">
                  {accident.absenceType === 'fatal' ? '사망' : (accident.lostWorkDays != null ? `${accident.lostWorkDays}일` : '-')}
                </td>
              </tr>

              {/* 중대재해 여부 */}
              <tr>
                <th className="border border-black bg-slate-100 p-1.5 font-bold text-center w-[15%]">중대재해 여부</th>
                <td className="border border-black p-1.5 font-medium" colSpan={3}>
                  {accident.seriousAccidentStatus === 'yes' ? '중대재해 해당' :
                   accident.seriousAccidentStatus === 'under_review' ? '검토 중' : '해당 없음'}
                </td>
              </tr>

              {/* 상해 부위 */}
              <tr>
                <th className="border border-black bg-slate-100 p-1.5 font-bold text-center w-[15%]">상해 부위</th>
                <td className="border border-black p-1.5 font-medium" colSpan={3}>
                  <div><b>부위:</b> {bodyPartsStr}</div>
                  <div className="mt-1 text-slate-600"><b>상세 위치:</b> {detailBodyPartsStr}</div>
                </td>
              </tr>

              {/* 상해 분류 */}
              <tr>
                <th className="border border-black bg-slate-100 p-1.5 font-bold text-center w-[15%]">상해 분류</th>
                <td className="border border-black p-1.5 font-medium" colSpan={3}>
                  {selectedClassifications.length > 0 ? selectedClassifications.join(', ') : '미입력'}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      {/* 3. 재해발생 형태 */}
      {isSectionVisible('accident-type') && (
        <div className="accident-print-section pt-2">
          <AccidentPrintSectionTitle sectionKey="accident-type" />
          
          <table className="accident-print-table text-[9pt] border border-black w-full text-left">
            <tbody>
              <tr>
                <th className="border border-black bg-slate-100 p-1.5 font-bold text-center w-[15%]">주 재해유형</th>
                <td className="border border-black p-1.5 w-[35%] font-medium">
                  {ACCIDENT_TYPE_LABELS[accident.primaryAccidentType || ''] || (accident.primaryAccidentType === 'other' && accident.accidentTypeOther ? `기타 (${accident.accidentTypeOther})` : (accident.primaryAccidentType || '미입력'))}
                </td>
                <th className="border border-black bg-slate-100 p-1.5 font-bold text-center w-[15%]">보조 재해유형</th>
                <td className="border border-black p-1.5 w-[35%] font-medium">
                  {accident.secondaryAccidentTypes && accident.secondaryAccidentTypes.length > 0 
                    ? accident.secondaryAccidentTypes.map(c => ACCIDENT_TYPE_LABELS[c] || c).join(', ') 
                    : '해당 없음'}
                </td>
              </tr>
              {(hasPrintableValue(harmAgent) || hasPrintableValue(rootAgent)) && (
                <tr>
                  {hasPrintableValue(harmAgent) ? (
                    <>
                      <th className="border border-black bg-slate-100 p-1.5 font-bold text-center w-[15%]">가해물 (직접접촉)</th>
                      <td className="border border-black p-1.5 w-[35%] font-medium" colSpan={hasPrintableValue(rootAgent) ? 1 : 3}>{harmAgent}</td>
                    </>
                  ) : null}
                  {hasPrintableValue(rootAgent) ? (
                    <>
                      <th className="border border-black bg-slate-100 p-1.5 font-bold text-center w-[15%]">기인물 (설비/환경)</th>
                      <td className="border border-black p-1.5 w-[35%] font-medium" colSpan={hasPrintableValue(harmAgent) ? 1 : 3}>{rootAgent}</td>
                    </>
                  ) : null}
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* 4. 사고경위 */}
      {isSectionVisible('accident-description') && (
        <div className="accident-print-section pt-2">
          <AccidentPrintSectionTitle sectionKey="accident-description" />
          <table className="accident-print-table text-[9.5pt] border border-black w-full text-left">
            <tbody>
              <tr className="align-top">
                <th className="border border-black bg-slate-100 p-3 font-bold text-center w-[15%] leading-relaxed">
                  사고<br />발생<br />상세<br />경위
                </th>
                <td className="border border-black p-3 w-[85%] font-medium whitespace-pre-wrap leading-relaxed min-h-[120px]">
                  {accident.accidentDescription || '입력된 사고 경위 정보가 존재하지 않습니다.'}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      {/* 5. 재해현장 사진 */}
      {isSectionVisible('scene-photos') && (
        <div className="accident-print-section pt-2">
          <AccidentPrintSectionTitle sectionKey="scene-photos" />
          
          {accident.accidentScenePhotos && accident.accidentScenePhotos.length > 0 ? (
            <div className={`accident-print-photo-grid ${accident.accidentScenePhotos.length === 1 ? 'single-photo' : ''}`}>
              {accident.accidentScenePhotos.slice(0, 4).map((photo, pIdx) => (
                <div key={photo.id || pIdx} className="accident-print-photo-item">
                  {isPdfAttachment(photo) ? <div className="accident-print-photo-image flex items-center justify-center">PDF 첨부문서 (원본 별도 열람)</div> : <img 
                    src={getPhotoDisplaySrc(photo)} 
                    alt="재해현장" 
                    className="accident-print-photo-image" 
                    referrerPolicy="no-referrer"
                  />}
                  <div className="accident-print-photo-caption">
                    사진 {pIdx + 1}: {photo.description || photo.fileName || '현장 기록 증빙'}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="border border-dashed border-slate-300 p-8 text-center text-slate-400 font-bold text-[9pt]">
              등록된 현장 증빙 사진이 없습니다.
            </div>
          )}
          
          {accident.accidentScenePhotos && accident.accidentScenePhotos.length > 4 && (
            <p className="text-[8.5pt] text-right font-semibold text-slate-500 m-0 mt-2">
              * {accident.accidentScenePhotos.length - 4}장의 사진 추가분이 하위 별도 첨부되었습니다.
            </p>
          )}
        </div>
      )}

      {/* 6. 재해발생 개요 */}
      {isSectionVisible('accident-summary') && (
        <div className="accident-print-section pt-2">
          <AccidentPrintSectionTitle sectionKey="accident-summary" />
          <table className="accident-print-table text-[9pt] border border-black w-full text-left">
            <tbody>
              <tr>
                <th className="border border-black bg-slate-100 p-2 font-bold text-center w-[20%]">재해발생 개요</th>
                <td className="border border-black p-2 w-[80%] font-medium">사고 발생 상세 경위 참조</td>
              </tr>
              <tr>
                <th className="border border-black bg-slate-100 p-2 font-bold text-center w-[20%]">발생장소 / 공정</th>
                <td className="border border-black p-2 w-[80%] font-semibold">{accidentLocation}</td>
              </tr>
              <tr>
                <th className="border border-black bg-slate-100 p-2 font-bold text-center w-[20%]">피해정도 (상해)</th>
                <td className="border border-black p-2 w-[80%] font-semibold text-rose-800">{bodyPartsStr} ({activeClassifications.map(c => INJURY_CLASSIFICATION_LABELS[c] || c).join(', ')})</td>
              </tr>
              {hasPrintableValue(accident.hospitalTransferStatus) && (
                <tr>
                  <th className="border border-black bg-slate-100 p-2 font-bold text-center w-[20%]">병원 이송 여부</th>
                  <td className="border border-black p-2 w-[80%] font-medium">{accident.hospitalTransferStatus}</td>
                </tr>
              )}
              <tr>
                <th className="border border-black bg-slate-100 p-2 font-bold text-center w-[20%]">휴업일수</th>
                <td className="border border-black p-2 w-[80%] font-bold">{accident.absenceType === 'fatal' ? '사망' : (accident.lostWorkDays != null ? `${accident.lostWorkDays}일` : '-')}</td>
              </tr>
              <tr>
                <th className="border border-black bg-slate-100 p-2 font-bold text-center w-[20%]">중대재해 대상여부</th>
                <td className="border border-black p-2 w-[80%] font-bold text-rose-700">{accident.seriousAccidentStatus === 'yes' ? '중대재해 대상 사업장' : '일반 요인 재해'}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      {/* 7. 재해발생 원인 및 분석 */}
      {isSectionVisible('cause-analysis') && (
        <div className="accident-print-section pt-2">
          <AccidentPrintSectionTitle sectionKey="cause-analysis" />
          <table className="accident-print-table text-[9pt] border border-black w-full text-left">
            <tbody>
              <tr className="align-top">
                <th className="border border-black bg-slate-100 p-2.5 font-bold text-center w-[20%]">재해발생 원인</th>
                <td className="border border-black p-2.5 w-[80%] font-medium leading-relaxed">
                  <div className="font-bold text-indigo-950 mb-1">■ 가해 요인 및 인과물 정보:</div>
                  <ul className="list-disc list-inside space-y-1 ml-1 text-slate-800">
                    <li><b>기인물 (설비/환경):</b> {rootAgent}</li>
                    <li><b>가해물 (직접접촉):</b> {harmAgent}</li>
                  </ul>
                </td>
              </tr>
              {hasPrintableValue(accident.directCause) && (
                <tr>
                  <th className="border border-black bg-slate-100 p-2.5 font-bold text-center w-[20%]">직접적 원인</th>
                  <td className="border border-black p-2.5 w-[80%] font-medium">{accident.directCause}</td>
                </tr>
              )}
              {hasPrintableValue(accident.indirectCause) && (
                <tr>
                  <th className="border border-black bg-slate-100 p-2.5 font-bold text-center w-[20%]">간접적 원인</th>
                  <td className="border border-black p-2.5 w-[80%] font-medium">{accident.indirectCause}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* 8. 재발방지대책 */}
      {isSectionVisible('prevention') && (
        <div className="accident-print-section pt-2">
          <AccidentPrintSectionTitle sectionKey="prevention" />
          <table className="accident-print-table text-[9.5pt] border border-black w-full text-left">
            <tbody>
              <tr className="align-top">
                <th className="border border-black bg-slate-100 p-3 font-bold text-center w-[20%] leading-relaxed">
                  재발<br />방지<br />대책
                </th>
                <td className="border border-black p-3 w-[80%] font-black text-slate-900 whitespace-pre-wrap leading-relaxed min-h-[120px]">
                  {accident.recurrencePreventionMeasures || '수립 진행 중'}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      {/* 5. 재해현장 사진 추가분 (5개 이상인 경우만 출력) */}
      {accident.accidentScenePhotos && accident.accidentScenePhotos.length > 4 && (
        <div className="accident-print-section pt-2">
          <h2 className="text-[10pt] font-extrabold border-l-4 border-black pl-2 mb-2">현장 실물 기록 도판 추가분</h2>
          <div className={`accident-print-photo-grid ${accident.accidentScenePhotos.length - 4 === 1 ? 'single-photo' : ''}`}>
            {accident.accidentScenePhotos.slice(4).map((photo, pIdx) => (
              <div key={photo.id || pIdx + 4} className="accident-print-photo-item">
                {isPdfAttachment(photo) ? <div className="accident-print-photo-image flex items-center justify-center">PDF 첨부문서 (원본 별도 열람)</div> : <img 
                  src={getPhotoDisplaySrc(photo)} 
                  alt="재해현장" 
                  className="accident-print-photo-image" 
                  referrerPolicy="no-referrer"
                />}
                <div className="accident-print-photo-caption">
                  사진 {pIdx + 5}: {photo.description || photo.fileName || '현장 기록 추가 증빙'}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 반려 누적 이력 추적 테이블 */}
      {approval?.history && approval.history.length > 0 && (
        <div className="accident-print-section pt-2">
          <h2 className="text-[10pt] font-extrabold border-l-4 border-black pl-2 mb-2">반려 및 재작성 피드백 이력</h2>
          <table className="accident-print-table text-[8.5pt] border border-black w-full text-left">
            <thead>
              <tr className="bg-rose-50/50">
                <th className="border border-black p-1.5 font-bold text-center w-[15%]">반려단계</th>
                <th className="border border-black p-1.5 font-bold text-center w-[20%]">반려권자</th>
                <th className="border border-black p-1.5 font-bold text-center w-[45%]">반려 사유 피드백</th>
                <th className="border border-black p-1.5 font-bold text-center w-[20%]">반려 일시</th>
              </tr>
            </thead>
            <tbody>
              {approval.history.map((hist, hIdx) => {
                const rejectedStep = hist.steps.find(s => s.status === 'rejected');
                return (
                  <tr key={hIdx}>
                    <td className="border border-black p-1.5 text-center font-bold text-rose-700">
                      {rejectedStep?.stepOrder ? `${rejectedStep.stepOrder}단계` : '결재선'}
                    </td>
                    <td className="border border-black p-1.5 text-center font-semibold">
                      {rejectedStep?.assignedUserNameSnapshot || '결재권자'}
                    </td>
                    <td className="border border-black p-1.5 font-medium leading-relaxed">
                      {rejectedStep?.rejectionReason || '재심사 요청'}
                    </td>
                    <td className="border border-black p-1.5 text-center font-mono text-[8pt]">
                      {rejectedStep?.rejectedAt || '-'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* 9. 원장 등록 및 시스템 보고 정보 */}
      {isSectionVisible('approval') && (
        <section
          className="accident-print-section accident-print-system-info pt-2"
          data-print-section="system-report"
        >
          <AccidentPrintSectionTitle sectionKey="approval" />
          <table className="accident-print-table text-[9pt] border border-black w-full text-left">
            <tbody>
              <tr>
                <th className="border border-black bg-slate-100 p-2 font-bold text-center w-[20%]">작성 등록자</th>
                <td className="border border-black p-2 w-[30%] font-semibold">{accident.createdBy || '안전관리자'}</td>
                <th className="border border-black bg-slate-100 p-2 font-bold text-center w-[20%]">최초 등록일시</th>
                <td className="border border-black p-2 w-[30%] font-semibold font-mono">
                  {accident.createdAt ? new Date(accident.createdAt).toLocaleString() : '-'}
                </td>
              </tr>
              <tr>
                <th className="border border-black bg-slate-100 p-2 font-bold text-center w-[20%]">최종 수정자</th>
                <td className="border border-black p-2 w-[30%] font-medium">{finalEditorDisplayName}</td>
                <th className="border border-black bg-slate-100 p-2 font-bold text-center w-[20%]">최종 변경일시</th>
                <td className="border border-black p-2 w-[30%] font-medium font-mono">
                  {accident.updatedAt ? new Date(accident.updatedAt).toLocaleString() : '-'}
                </td>
              </tr>
              <tr>
                <th className="border border-black bg-slate-100 p-2 font-bold text-center w-[20%]">결재 종결상태</th>
                <td className="border border-black p-2 w-[30%] font-bold text-indigo-900">
                  {approval?.workflowStatus === 'approved' ? '최종 승인완료 (원장 종결)' : '결재 진행 중 (임시상태)'}
                </td>
                <th className="border border-black bg-slate-100 p-2 font-bold text-center w-[20%]">사고 관리번호</th>
                <td className="border border-black p-2 w-[30%] font-semibold font-mono text-[8.5pt]">
                  {accident.id || '-'}
                </td>
              </tr>
            </tbody>
          </table>
        </section>
      )}

      {/* 고정된 위치에서 인쇄 페이지 하단마다 나타나도록 처리 */}
      {renderFooter()}

    </div>
    </>
  );
};
