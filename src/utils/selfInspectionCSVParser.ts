import Papa from "papaparse";
import { SelfInspectionCategory, SelfInspectionQuestion } from "../types";

export interface CSVParseResult {
  totalRows: number;
  validCount: number;
  errorCount: number;
  categoryCount: number;
  duplicateCount: number;
  skippedCount: number;
  errors: { row: number; error: string; severity: "error" | "warning" }[];
  categories: SelfInspectionCategory[];
}

function parseYN(val: string | undefined, defaultVal: boolean): boolean {
  if (val === undefined || val === null) return defaultVal;
  const cleaned = val.toString().trim().toUpperCase();
  if (cleaned === "Y" || cleaned === "YES" || cleaned === "TRUE" || cleaned === "예" || cleaned === "참") {
    return true;
  }
  if (cleaned === "N" || cleaned === "NO" || cleaned === "FALSE" || cleaned === "아니오" || cleaned === "아니요" || cleaned === "거짓") {
    return false;
  }
  return defaultVal;
}

function getCSVColumnValue(row: Record<string, string>, candidates: string[], defaultVal: string = ""): string {
  if (!row || typeof row !== "object") return defaultVal;
  for (const name of candidates) {
    if (row[name] !== undefined && row[name] !== null) {
      const val = String(row[name]).trim();
      if (val !== "") return val;
    }
  }
  // Case-insensitive / whitespace-stripped matching
  const rowEntries = Object.entries(row);
  for (const name of candidates) {
    const cleanCandidate = name.replace(/\s+/g, "").toLowerCase();
    const found = rowEntries.find(([k]) => k.replace(/\s+/g, "").toLowerCase() === cleanCandidate);
    if (found && found[1] !== undefined && found[1] !== null) {
      const val = String(found[1]).trim();
      if (val !== "") return val;
    }
  }
  return defaultVal;
}

export function parseSelfInspectionCSV(csvText: string): CSVParseResult {
  // UTF-8 BOM 제거
  const cleanedText = csvText.replace(/^\uFEFF/, "");

  const parseResult = Papa.parse<Record<string, string>>(cleanedText, {
    header: true,
    skipEmptyLines: "greedy",
    transformHeader: (header) => header.trim(),
  });

  const rawRows = parseResult.data;
  const errors: { row: number; error: string; severity: "error" | "warning" }[] = [];
  
  let totalRows = 0;
  let skippedCount = 0;
  let errorCount = 0;

  // 임시 카테고리 맵 (대분류명 -> 카테고리 임시 구조)
  interface TempCategory {
    categoryName: string;
    categoryDescription: string;
    categoryOrder: number | null;
    rows: {
      rawRowIndex: number;
      questionOrder: number | null;
      questionText: string;
      guidance: string;
      legalBasis: string;
      riskLevel: "low" | "medium" | "high" | "critical";
      weight: number;
      answerType: "normal_deficient_na" | "yes_no_na" | "pass_fail_na" | "number" | "text" | "selection" | "photo" | "completion";
      required: boolean;
      photoRequiredWhenDeficient: boolean;
      actionRequiredWhenDeficient: boolean;
      naReasonRequired: boolean;
      useYn: boolean;
    }[];
  }

  const tempCategoriesMap = new Map<string, TempCategory>();
  const categoryAppearanceOrder: string[] = [];

  rawRows.forEach((row, index) => {
    const rowIndex = index + 2; // 헤더 라인이 1이므로 데이터 행은 2부터 시작
    
    // 행의 모든 값이 비어있는지 확인
    const isAllEmpty = Object.values(row).every(val => !val || String(val).trim() === "");
    if (isAllEmpty) {
      skippedCount++;
      return;
    }

    totalRows++;

    const categoryName = getCSVColumnValue(row, ["대분류명", "대분류", "분류", "카테고리", "Category", "categoryName", "분야", "점검분야"]);
    const questionText = getCSVColumnValue(row, ["평가문항", "문항", "점검문항", "문항내용", "질문", "Question", "questionText", "점검항목", "점검내용", "항목"]);

    // 필수 열 검증
    let hasError = false;
    if (!categoryName) {
      errors.push({
        row: rowIndex,
        error: "대분류명이 누락되었습니다. (열 이름: '대분류명' 또는 '대분류')",
        severity: "error",
      });
      hasError = true;
    }
    if (!questionText) {
      errors.push({
        row: rowIndex,
        error: "평가문항이 누락되었습니다. (열 이름: '평가문항' 또는 '문항')",
        severity: "error",
      });
      hasError = true;
    }

    if (hasError) {
      errorCount++;
      return;
    }

    // 값 파싱 및 가공
    const categoryDesc = getCSVColumnValue(row, ["대분류설명", "분류설명", "카테고리설명", "categoryDescription", "설명"]);
    
    // 대분류순서
    let categoryOrder: number | null = null;
    const catOrderStr = getCSVColumnValue(row, ["대분류순서", "분류순서", "categoryOrder", "대분류No"]);
    if (catOrderStr) {
      const parsedCatOrder = parseInt(catOrderStr, 10);
      if (!isNaN(parsedCatOrder)) {
        categoryOrder = parsedCatOrder;
      }
    }

    // 문항순서
    let questionOrder: number | null = null;
    const questOrderStr = getCSVColumnValue(row, ["문항순서", "순서", "번호", "No", "순번", "questionOrder", "no", "문항No", "항목번호"]);
    if (questOrderStr) {
      const parsedQuestOrder = parseInt(questOrderStr, 10);
      if (!isNaN(parsedQuestOrder)) {
        questionOrder = parsedQuestOrder;
      }
    }

    const guidance = getCSVColumnValue(row, ["점검기준", "기준", "조치기준", "판정기준", "지침", "guidance", "수검지침", "점검방법"]);
    const legalBasis = getCSVColumnValue(row, ["법적근거", "근거", "관련법령", "법령", "legalBasis", "관련근거", "법조항"]);

    // 위험도 검증 및 디폴트
    let riskLevel: "low" | "medium" | "high" | "critical" = "medium";
    const rawRisk = getCSVColumnValue(row, ["위험도", "중요도", "위험등급", "riskLevel", "risk", "위험구분"]).toLowerCase();
    if (rawRisk) {
      if (["low", "하", "낮음", "저위험", "보통이하"].includes(rawRisk)) {
        riskLevel = "low";
      } else if (["medium", "중", "보통", "중위험"].includes(rawRisk)) {
        riskLevel = "medium";
      } else if (["high", "상", "높음", "고위험"].includes(rawRisk)) {
        riskLevel = "high";
      } else if (["critical", "최상", "중대", "중대위험", "긴급"].includes(rawRisk)) {
        riskLevel = "critical";
      } else {
        errors.push({
          row: rowIndex,
          error: `잘못된 위험도 코드입니다 (입력값: "${rawRisk}", 기본값 "medium" 적용)`,
          severity: "warning",
        });
      }
    }

    // 가중치 파싱
    let weight = 1;
    const weightStr = getCSVColumnValue(row, ["가중치", "배점", "weight", "점수"]);
    if (weightStr) {
      const parsedWeight = parseFloat(weightStr);
      if (!isNaN(parsedWeight)) {
        weight = parsedWeight;
      } else {
        errors.push({
          row: rowIndex,
          error: `잘못된 가중치 값입니다 (입력값: "${weightStr}", 기본값 1 적용)`,
          severity: "warning",
        });
      }
    }

    // 응답유형 검증 및 디폴트
    let answerType: "normal_deficient_na" | "yes_no_na" | "pass_fail_na" | "number" | "text" | "selection" | "photo" | "completion" = "normal_deficient_na";
    const rawAnswerType = getCSVColumnValue(row, ["응답유형", "답변유형", "answerType", "평가방식"]).toLowerCase();
    if (rawAnswerType) {
      const validTypes = ["normal_deficient_na", "yes_no_na", "pass_fail_na", "number", "text", "selection", "photo", "completion"];
      if (validTypes.includes(rawAnswerType)) {
        answerType = rawAnswerType as any;
      } else if (["양호미흡해당없음", "적합부적합해당없음", "적합/부적합/해당없음", "우수/보통/미흡"].includes(rawAnswerType)) {
        answerType = "normal_deficient_na";
      } else if (["예아니오", "예/아니오", "yesno"].includes(rawAnswerType)) {
        answerType = "yes_no_na";
      } else if (["합격불합격", "합격/불합격", "passfail"].includes(rawAnswerType)) {
        answerType = "pass_fail_na";
      } else {
        errors.push({
          row: rowIndex,
          error: `잘못된 응답유형입니다 (입력값: "${rawAnswerType}", 기본값 "normal_deficient_na" 적용)`,
          severity: "warning",
        });
      }
    }

    // Y/N boolean 필드들
    const required = parseYN(getCSVColumnValue(row, ["필수문항", "필수", "required", "필수여부"]), true);
    const photoRequiredWhenDeficient = parseYN(getCSVColumnValue(row, ["미흡시사진필수", "사진필수", "photoRequiredWhenDeficient", "사진첨부"]), true);
    const actionRequiredWhenDeficient = parseYN(getCSVColumnValue(row, ["미흡시개선조치필수", "조치필수", "actionRequiredWhenDeficient", "개선조치필수"]), true);
    const naReasonRequired = parseYN(getCSVColumnValue(row, ["비해당사유필수", "해당없음사유필수", "naReasonRequired", "비해당사유"]), true);
    const useYn = parseYN(getCSVColumnValue(row, ["사용여부", "사용", "useYn", "활성화"]), true);

    // 대분류 저장
    if (!tempCategoriesMap.has(categoryName)) {
      tempCategoriesMap.set(categoryName, {
        categoryName,
        categoryDescription: categoryDesc,
        categoryOrder,
        rows: [],
      });
      categoryAppearanceOrder.push(categoryName);
    } else {
      // 대분류설명이나 대분류순서가 뒤에 행에서 보완될 수 있으므로 병합
      const existing = tempCategoriesMap.get(categoryName)!;
      if (categoryDesc && !existing.categoryDescription) {
        existing.categoryDescription = categoryDesc;
      }
      if (categoryOrder !== null && existing.categoryOrder === null) {
        existing.categoryOrder = categoryOrder;
      }
    }

    tempCategoriesMap.get(categoryName)!.rows.push({
      rawRowIndex: rowIndex,
      questionOrder,
      questionText,
      guidance,
      legalBasis,
      riskLevel,
      weight,
      answerType,
      required,
      photoRequiredWhenDeficient,
      actionRequiredWhenDeficient,
      naReasonRequired,
      useYn,
    });
  });

  // 최종 카테고리 목록 빌드 및 정렬
  const categories: SelfInspectionCategory[] = [];
  let duplicateCount = 0;

  categoryAppearanceOrder.forEach((catName, catIdx) => {
    const tempCat = tempCategoriesMap.get(catName)!;
    const categoryId = `cat_${Date.now()}_${catIdx}`;
    const categoryOrder = tempCat.categoryOrder !== null ? tempCat.categoryOrder : (catIdx + 1);

    const questions: SelfInspectionQuestion[] = [];
    const seenQuestionTexts = new Set<string>();
    const seenQuestionOrders = new Set<number>();

    tempCat.rows.forEach((row, qIdx) => {
      const questionOrder = row.questionOrder !== null ? row.questionOrder : (qIdx + 1);
      const questionId = `q_${Date.now()}_${catIdx}_${qIdx}`;

      // 중복 체크: 동일 대분류 내 동일 평가문항 중복
      if (seenQuestionTexts.has(row.questionText)) {
        errors.push({
          row: row.rawRowIndex,
          error: `[중복 경고] 동일한 대분류 "${catName}" 내에 중복된 평가문항 "${row.questionText}"이 존재합니다.`,
          severity: "warning",
        });
        duplicateCount++;
      } else {
        seenQuestionTexts.add(row.questionText);
      }

      // 중복 체크: 동일 대분류 내 동일 문항순서 중복
      if (seenQuestionOrders.has(questionOrder)) {
        errors.push({
          row: row.rawRowIndex,
          error: `[중복 경고] 동일한 대분류 "${catName}" 내에 중복된 문항순서 (${questionOrder})가 존재합니다.`,
          severity: "warning",
        });
      } else {
        seenQuestionOrders.add(questionOrder);
      }

      questions.push({
        questionId,
        questionOrder,
        questionText: row.questionText,
        guidance: row.guidance,
        legalBasis: row.legalBasis,
        riskLevel: row.riskLevel,
        answerType: row.answerType,
        required: row.required,
        photoRequiredWhenDeficient: row.photoRequiredWhenDeficient,
        actionRequiredWhenDeficient: row.actionRequiredWhenDeficient,
        naReasonRequired: row.naReasonRequired,
        weight: row.weight,
        useYn: row.useYn,
      });
    });

    // 질문 순서 기준 정렬
    questions.sort((a, b) => a.questionOrder - b.questionOrder);

    categories.push({
      categoryId,
      categoryName: tempCat.categoryName,
      categoryOrder,
      categoryDescription: tempCat.categoryDescription || undefined,
      questions,
    });
  });

  // 카테고리 순서 기준 정렬
  categories.sort((a, b) => a.categoryOrder - b.categoryOrder);

  const validCount = categories.reduce((sum, c) => sum + c.questions.length, 0);

  return {
    totalRows,
    validCount,
    errorCount,
    categoryCount: categories.length,
    duplicateCount,
    skippedCount,
    errors,
    categories,
  };
}

function escapeCSVCell(val: string | number | boolean | undefined | null): string {
  if (val === undefined || val === null) return "";
  const s = val.toString();
  if (s.includes(",") || s.includes('"') || s.includes("\n") || s.includes("\r")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportCategoriesToCSV(categories: SelfInspectionCategory[]): string {
  const headers = [
    "대분류순서",
    "대분류명",
    "대분류설명",
    "문항순서",
    "평가문항",
    "점검기준",
    "법적근거",
    "위험도",
    "가중치",
    "응답유형",
    "필수문항",
    "미흡시사진필수",
    "미흡시개선조치필수",
    "비해당사유필수",
    "사용여부"
  ];

  const rows: string[] = [headers.join(",")];

  categories.forEach(cat => {
    const questions = cat.questions || [];
    questions.forEach(q => {
      const rowData = [
        escapeCSVCell(cat.categoryOrder),
        escapeCSVCell(cat.categoryName),
        escapeCSVCell(cat.categoryDescription || ""),
        escapeCSVCell(q.questionOrder),
        escapeCSVCell(q.questionText),
        escapeCSVCell(q.guidance || ""),
        escapeCSVCell(q.legalBasis || ""),
        escapeCSVCell(q.riskLevel),
        escapeCSVCell(q.weight),
        escapeCSVCell(q.answerType),
        escapeCSVCell(q.required ? "Y" : "N"),
        escapeCSVCell(q.photoRequiredWhenDeficient ? "Y" : "N"),
        escapeCSVCell(q.actionRequiredWhenDeficient ? "Y" : "N"),
        escapeCSVCell(q.naReasonRequired ? "Y" : "N"),
        escapeCSVCell(q.useYn ? "Y" : "N")
      ];
      rows.push(rowData.join(","));
    });
  });

  return rows.join("\n");
}

export function generateEmptyCSVTemplate(): string {
  const headers = [
    "대분류순서",
    "대분류명",
    "대분류설명",
    "문항순서",
    "평가문항",
    "점검기준",
    "법적근거",
    "위험도",
    "가중치",
    "응답유형",
    "필수문항",
    "미흡시사진필수",
    "미흡시개선조치필수",
    "비해당사유필수",
    "사용여부"
  ];

  // 1-2 placeholder or guidelines rows as example to guide the user:
  const rows = [
    headers.join(","),
    [
      "1",
      "예시 대분류",
      "대분류에 대한 간략한 설명입니다.",
      "1",
      "이곳에 평가 문항 내용을 입력하세요.",
      "점검할 때 가이드가 되는 기준 설명입니다.",
      "소방시설법 제10조 등 관련 법적 근거가 있다면 작성합니다.",
      "medium",
      "1",
      "normal_deficient_na",
      "Y",
      "Y",
      "Y",
      "Y",
      "Y"
    ].map(escapeCSVCell).join(",")
  ];

  return rows.join("\n");
}

