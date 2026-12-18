/**
 * @file safetyDailyLogValidation.ts
 * @description 업무일지 제출 전 필수값 입력 여부와 일치 관계를 정밀 검증하는 유틸리티입니다.
 */

import { SafetyDailyLog } from '../types';

export interface ValidationError {
  section: string;
  field: string;
  message: string;
}

/**
 * 업무일지의 정합성을 정밀하게 검증하여 오류 배열을 반환합니다.
 */
export function validateSafetyDailyLog(log: SafetyDailyLog, isWriterConfirmationChecked: boolean): ValidationError[] {
  const errors: ValidationError[] = [];

  // 1. 기본 인적사항 및 사업장 체크
  if (!log.siteId) {
    errors.push({ section: "basic", field: "siteId", message: "소속 사업장(공장) ID가 누락되었습니다." });
  }
  if (!log.workDate) {
    errors.push({ section: "basic", field: "workDate", message: "작성일자가 누락되었습니다." });
  }
  if (!log.writerUid) {
    errors.push({ section: "basic", field: "writerUid", message: "작성자 계정 식별정보가 누락되었습니다." });
  }
  if (!log.approverUid) {
    errors.push({ section: "basic", field: "approverUid", message: "해당 사업장의 안전보건총괄책임자가 지정되어 있지 않습니다. 관리자에게 결재자 지정을 요청해 주세요." });
  }

  // 2. 주요업무 필수
  if (!log.mainWorkContents || !log.mainWorkContents.trim()) {
    errors.push({ section: "work", field: "mainWorkContents", message: "주요업무사항은 제출 시 필수적으로 입력하셔야 합니다." });
  }

  // 글자 수 상한 제한 체크
  if (log.mainWorkContents && log.mainWorkContents.length > 3000) {
    errors.push({ section: "work", field: "mainWorkContents", message: "주요업무사항은 최대 3,000자까지 작성할 수 있습니다." });
  }
  if (log.safetyInstructions && log.safetyInstructions.length > 3000) {
    errors.push({ section: "work", field: "safetyInstructions", message: "안전 지시사항은 최대 3,000자까지 작성할 수 있습니다." });
  }

  // 3. 근무상황 계산 및 제약 검증
  if (log.regularWorkerCount === undefined || log.regularWorkerCount < 0) {
    errors.push({ section: "labor", field: "regularWorkerCount", message: "상시근로자수는 음수가 될 수 없으며, 올바른 숫자를 입력해 주십시오." });
  }
  if (log.contractWorkerCount === undefined || log.contractWorkerCount < 0) {
    errors.push({ section: "labor", field: "contractWorkerCount", message: "도급근로자수는 음수가 될 수 없으며, 올바른 숫자를 입력해 주십시오." });
  }
  if (log.mtTransportOperatorCount === undefined || log.mtTransportOperatorCount < 0) {
    errors.push({ section: "labor", field: "mtTransportOperatorCount", message: "MT운송사업자 수는 음수가 될 수 없으며, 올바른 숫자를 입력해 주십시오." });
  }

  const calculatedTotal = (Number(log.regularWorkerCount) || 0) + (Number(log.contractWorkerCount) || 0) + (Number(log.mtTransportOperatorCount) || 0);
  if (log.totalWorkerCount !== calculatedTotal) {
    errors.push({ section: "labor", field: "totalWorkerCount", message: "총 근로자수가 구성 항목의 합계와 일치하지 않습니다." });
  }

  if (log.dailySafetyWorkHours === undefined || log.dailySafetyWorkHours < 0 || log.dailySafetyWorkHours > 24) {
    errors.push({ section: "labor", field: "dailySafetyWorkHours", message: "안전보건관리담당자 당일 안전보건업무 수행시간은 0에서 24시간 범위 내여야 합니다." });
  }

  // 4. 안전점검사항 10개 문항 정밀 체크
  const items = log.safetyCheckItems || [];
  if (items.length < 10) {
    errors.push({ section: "checks", field: "safetyCheckItems", message: "최소 10개의 기본 안전점검 항목이 필요합니다." });
  } else {
    items.forEach((item, idx) => {
      const displayIdx = idx + 1;
      if (!item.status) {
        errors.push({ section: "checks", field: `item_${item.itemId}`, message: `안전점검사항 ${displayIdx}번 [${item.itemText}]의 평가가 누락되었습니다.` });
      } else if (item.status === "deficient" && (!item.actionText || !item.actionText.trim())) {
        errors.push({ section: "checks", field: `action_${item.itemId}`, message: `안전점검사항 ${displayIdx}번 [${item.itemText}] 항목이 '미흡'인 경우 조치사항 입력이 필수적입니다.` });
      } else if (item.status === "na" && (!item.remark || !item.remark.trim())) {
        errors.push({ section: "checks", field: `remark_${item.itemId}`, message: `안전점검사항 ${displayIdx}번 [${item.itemText}] 항목이 '비해당'인 경우 비해당 비고 사유 입력이 필수적입니다.` });
      }

      if (item.actionText && item.actionText.length > 1000) {
        errors.push({ section: "checks", field: `action_len_${item.itemId}`, message: `안전점검사항 ${displayIdx}번 조치사항은 최대 1,000자까지 입력 가능합니다.` });
      }
    });
  }

  // 5. 교육사항 검증
  if (log.hasTraining) {
    const records = log.trainingRecords || [];
    if (records.length === 0) {
      errors.push({ section: "training", field: "trainingRecords", message: "교육사항이 존재한다고 선택되었으나, 기재된 교육내역 행이 존재하지 않습니다." });
    } else if (records.length > 20) {
      errors.push({ section: "training", field: "trainingRecords", message: "교육내역은 하루 최대 20건까지만 입력 가능합니다." });
    } else {
      records.forEach((r, idx) => {
        const dIdx = idx + 1;
        if (!r.trainingType || !r.trainingType.trim()) {
          errors.push({ section: "training", field: `trainingType_${r.id}`, message: `교육사항 ${dIdx}번째 행의 구분(유형)을 입력/선택해 주십시오.` });
        }
        if (r.participantCount === undefined || r.participantCount < 1) {
          errors.push({ section: "training", field: `participantCount_${r.id}`, message: `교육사항 ${dIdx}번째 행의 교육 참석자 인원은 최소 1명 이상이어야 합니다.` });
        }
        if (!r.timeAndPlace || !r.timeAndPlace.trim()) {
          errors.push({ section: "training", field: `timeAndPlace_${r.id}`, message: `교육사항 ${dIdx}번째 행의 시간 및 장소를 필수 입력해 주십시오.` });
        }
        if (!r.content || !r.content.trim()) {
          errors.push({ section: "training", field: `content_${r.id}`, message: `교육사항 ${dIdx}번째 행의 구체적 교육내용을 필수 입력해 주십시오.` });
        }
      });
    }
  }

  // 6. 안전사고 검증
  if (log.hasAccident) {
    const records = log.accidentRecords || [];
    if (records.length === 0) {
      errors.push({ section: "accident", field: "accidentRecords", message: "안전사고가 발생했다고 선택되었으나, 기재된 사고내역 행이 존재하지 않습니다." });
    } else if (records.length > 10) {
      errors.push({ section: "accident", field: "accidentRecords", message: "안전사고내역은 하루 최대 10건까지만 입력 가능합니다." });
    } else {
      records.forEach((a, idx) => {
        const dIdx = idx + 1;
        if (!a.affiliationAndName || !a.affiliationAndName.trim()) {
          errors.push({ section: "accident", field: `affiliationAndName_${a.id}`, message: `안전사고 ${dIdx}번째 행의 소속 및 피해 근로자 성명을 입력해 주십시오.` });
        }
        if (!a.occurredAt) {
          errors.push({ section: "accident", field: `occurredAt_${a.id}`, message: `안전사고 ${dIdx}번째 행의 발생 일시를 정확히 선택해 주십시오.` });
        }
        if (!a.location || !a.location.trim()) {
          errors.push({ section: "accident", field: `location_${a.id}`, message: `안전사고 ${dIdx}번째 행의 발생장소(공장 내부 위치)를 입력해 주십시오.` });
        }
        if (!a.severityAndDescription || !a.severityAndDescription.trim()) {
          errors.push({ section: "accident", field: `severityAndDescription_${a.id}`, message: `안전사고 ${dIdx}번째 행의 재해 정도 및 세부 내용을 입력해 주십시오.` });
        }
      });
    }
  }

  // 7. 외주공사 검증
  if (log.hasContractWork) {
    const records = log.contractWorkRecords || [];
    if (records.length === 0) {
      errors.push({ section: "contractWork", field: "contractWorkRecords", message: "외주공사가 진행 중이라고 선택되었으나, 기재된 외주공사 내역 행이 존재하지 않습니다." });
    } else if (records.length > 20) {
      errors.push({ section: "contractWork", field: "contractWorkRecords", message: "외주공사내역은 하루 최대 20건까지만 입력 가능합니다." });
    } else {
      records.forEach((c, idx) => {
        const dIdx = idx + 1;
        if (!c.contractorName || !c.contractorName.trim()) {
          errors.push({ section: "contractWork", field: `contractorName_${c.id}`, message: `외주공사 ${dIdx}번째 행의 공사업체 협력사 명칭을 입력해 주십시오.` });
        }
        if (!c.startDate) {
          errors.push({ section: "contractWork", field: `startDate_${c.id}`, message: `외주공사 ${dIdx}번째 행의 작업 개시 날짜를 기입해 주십시오.` });
        }
        if (!c.endDate) {
          errors.push({ section: "contractWork", field: `endDate_${c.id}`, message: `외주공사 ${dIdx}번째 행의 작업 종료 예정 날짜를 기입해 주십시오.` });
        }
        if (c.startDate && c.endDate && c.endDate < c.startDate) {
          errors.push({ section: "contractWork", field: `endDate_range_${c.id}`, message: `외주공사 ${dIdx}번째 행의 종료 예정일이 개시일보다 선행될 수 없습니다.` });
        }
        if (!c.workDescription || !c.workDescription.trim()) {
          errors.push({ section: "contractWork", field: `workDescription_${c.id}`, message: `외주공사 ${dIdx}번째 행의 구체적 공사 작업내용을 입력해 주십시오.` });
        }
        if (!c.hazardsAndControls || !c.hazardsAndControls.trim()) {
          errors.push({ section: "contractWork", field: `hazardsAndControls_${c.id}`, message: `외주공사 ${dIdx}번째 행의 대상작업 유해위험요인 및 사고 예방 안전대책을 입력해 주십시오.` });
        }
      });
    }
  }

  // 8. 유해위험요인 조치사항 검증
  if (log.hasHazardAction) {
    const records = log.hazardActionRecords || [];
    if (records.length === 0) {
      errors.push({ section: "hazardAction", field: "hazardActionRecords", message: "유해·위험요인 발굴조치 건이 존재한다고 선택되었으나 기재된 개선조치 행이 없습니다." });
    } else if (records.length > 30) {
      errors.push({ section: "hazardAction", field: "hazardActionRecords", message: "개선조치내역은 하루 최대 30건까지만 입력 가능합니다." });
    } else {
      records.forEach((h, idx) => {
        const dIdx = idx + 1;
        if (!h.hazardDescription || !h.hazardDescription.trim()) {
          errors.push({ section: "hazardAction", field: `hazardDescription_${h.id}`, message: `개선조치 ${dIdx}번째 행의 발견된 유해위험요인을 기입해 주십시오.` });
        }
        if (!h.location || !h.location.trim()) {
          errors.push({ section: "hazardAction", field: `location_${h.id}`, message: `개선조치 ${dIdx}번째 행의 발견 위치(공정 및 장소)를 기입해 주십시오.` });
        }
        if (!h.correctiveAction || !h.correctiveAction.trim()) {
          errors.push({ section: "hazardAction", field: `correctiveAction_${h.id}`, message: `개선조치 ${dIdx}번째 행의 구체적 개선 조치 계획 및 실적 내용을 입력해 주십시오.` });
        }
        if (!h.dueDate) {
          errors.push({ section: "hazardAction", field: `dueDate_${h.id}`, message: `개선조치 ${dIdx}번째 행의 완료 조치 예정 기한일을 선택해 주십시오.` });
        }
      });
    }
  }

  // 9. 본인사실확인 완료 의사체크 강제
  if (!isWriterConfirmationChecked) {
    errors.push({ section: "confirmation", field: "isWriterConfirmationChecked", message: "업무일지 내용을 본인이 직접 누락없이 기재했으며 허위사실이 없다는 서명동의에 체크해 주십시오." });
  }

  return errors;
}
