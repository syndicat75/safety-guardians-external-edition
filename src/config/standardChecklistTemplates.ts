/**
 * @file standardChecklistTemplates.ts
 * @description 업종별 표준 평가항목 CSV 양식 (public/templates/checklist/*.csv).
 *  - 도입 회사가 필요하면 업종별 표준 평가항목 CSV를 등록해 사용할 수 있습니다 (기본값: 없음).
 *  - 「문항 관리」 화면에서 내려받거나 바로 불러와(미리보기 → 적용 → 저장) 신규 점검 평가항목으로 등록합니다.
 *  - 열 순서: no, majorCategory, subCategory, item, criteria, excellentScore, normalScore, poorScore, maxScore, required, useYn
 */
export interface StandardChecklistTemplate {
  industry: string;
  path: string;
  downloadName: string;
  basis: string;
  itemCount: number;
  totalMaxScore: number;
}

export const STANDARD_CSV_HEADER = 'no,majorCategory,subCategory,item,criteria,excellentScore,normalScore,poorScore,maxScore,required,useYn';

// External Edition: 회사별 업종 평가항목 원본은 포함하지 않습니다.
// 도입 회사는 「문항 관리 > 빈 양식 다운로드」로 표준 열 구성을 받은 뒤 자체 평가항목을 작성해 업로드합니다.
// 자체 표준 양식을 배포하려면 public/templates/checklist/ 에 CSV를 두고 아래 배열에 등록하십시오.
export const STANDARD_CHECKLIST_TEMPLATES: StandardChecklistTemplate[] = [];

export const findStandardTemplate = (industry: string) =>
  STANDARD_CHECKLIST_TEMPLATES.find(t => t.industry === industry.trim());

/** UTF-8 우선, 깨진 문자가 있으면 Excel 기본 저장 인코딩(EUC-KR/CP949)으로 다시 해독합니다. */
export function decodeCsvBuffer(buffer: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('euc-kr').decode(buffer).replace(/^﻿/, '');
  }
}
