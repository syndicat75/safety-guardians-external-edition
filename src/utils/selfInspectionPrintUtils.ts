import { SelfInspectionRecord, SelfInspectionResponse, SelfInspectionAction } from "../types";

export type SelfInspectionReportType = 'full' | 'deficiencies' | 'both';
export type SelfInspectionPrintOrientation = 'portrait' | 'landscape';

/**
 * 한국 시간(Asia/Seoul, KST) 기준 날짜/시간 포맷팅
 */
export function formatKstDate(dateVal?: any, includeTime: boolean = false): string {
  if (!dateVal) return "-";

  try {
    let dateObj: Date | null = null;

    if (typeof dateVal === "object" && dateVal !== null && typeof dateVal.toDate === "function") {
      dateObj = dateVal.toDate();
    } else if (dateVal instanceof Date) {
      dateObj = dateVal;
    } else if (typeof dateVal === "string" || typeof dateVal === "number") {
      dateObj = new Date(dateVal);
    }

    if (!dateObj || isNaN(dateObj.getTime())) {
      // YYYY-MM-DD 형식이 이미 올바르면 그대로 반환
      if (typeof dateVal === "string" && /^\d{4}[.-]\d{2}[.-]\d{2}/.test(dateVal)) {
        return dateVal.replace(/-/g, ".");
      }
      return "-";
    }

    // Asia/Seoul 시간으로 포맷
    const formatter = new Intl.DateTimeFormat("ko-KR", {
      timeZone: "Asia/Seoul",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: includeTime ? "2-digit" : undefined,
      minute: includeTime ? "2-digit" : undefined,
      second: includeTime ? "2-digit" : undefined,
      hour12: false,
    });

    const parts = formatter.formatToParts(dateObj);
    const partMap: Record<string, string> = {};
    parts.forEach((p) => {
      partMap[p.type] = p.value;
    });

    const year = partMap.year || "1970";
    const month = partMap.month || "01";
    const day = partMap.day || "01";

    if (includeTime) {
      const hour = partMap.hour || "00";
      const minute = partMap.minute || "00";
      const second = partMap.second || "00";
      return `${year}.${month}.${day} ${hour}:${minute}:${second}`;
    }

    return `${year}.${month}.${day}`;
  } catch (err) {
    console.error("formatKstDate Error:", err);
    return "-";
  }
}

/**
 * 파일명에 사용할 수 없는 특수문자 제거
 */
export function sanitizeFilename(filename: string): string {
  if (!filename) return "자체점검결과";
  // /, \, :, *, ?, ", <, >, | 제거 또는 _ 변환
  return filename
    .replace(/[\/\\:\*\?"<>\|]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 권장 PDF 출력 파일명 생성
 * 예: 2026-07-23_1제1사업장_화재폭발예방_자체점검결과
 */
export function getRecommendedPrintFilename(record: Partial<SelfInspectionRecord>): string {
  const dateStr = (record.inspectionDate || new Date().toISOString().substring(0, 10)).replace(/\./g, "-");
  const siteStr = record.siteName || "사업장";
  const titleStr = record.templateTitle || "자체점검";

  const rawName = `${dateStr}_${siteStr}_${titleStr}_자체점검결과`;
  return sanitizeFilename(rawName);
}

/**
 * 카테고리별 세부 문항 그룹 구조
 */
export interface CategoryResponseGroup {
  categoryName: string;
  categoryOrder?: number;
  totalCount: number;
  normalCount: number;
  deficientCount: number;
  naCount: number;
  unansweredCount: number;
  complianceRate: number;
  items: (SelfInspectionResponse & { displayIndex: number })[];
}

/**
 * responses 데이터를 카테고리별로 그룹화
 */
export function groupResponsesByCategory(responses: SelfInspectionResponse[]): CategoryResponseGroup[] {
  if (!Array.isArray(responses) || responses.length === 0) {
    return [];
  }

  const categoryMap = new Map<string, (SelfInspectionResponse & { displayIndex: number })[]>();

  responses.forEach((resp, idx) => {
    const catName = resp.categoryName || "기타 점검항목";
    if (!categoryMap.has(catName)) {
      categoryMap.set(catName, []);
    }
    categoryMap.get(catName)!.push({
      ...resp,
      displayIndex: idx + 1,
    });
  });

  const result: CategoryResponseGroup[] = [];

  categoryMap.forEach((items, catName) => {
    const totalCount = items.length;
    const normalCount = items.filter((i) => i.selectedAnswer === "normal").length;
    const deficientCount = items.filter((i) => i.selectedAnswer === "deficient").length;
    const naCount = items.filter((i) => i.selectedAnswer === "na").length;
    const unansweredCount = items.filter((i) => !i.selectedAnswer || i.selectedAnswer === "unanswered").length;

    const applicableCount = normalCount + deficientCount;
    const complianceRate = applicableCount > 0 ? Math.round((normalCount / applicableCount) * 100) : 100;

    result.push({
      categoryName: catName,
      totalCount,
      normalCount,
      deficientCount,
      naCount,
      unansweredCount,
      complianceRate,
      items,
    });
  });

  return result;
}

/**
 * 자체점검 종합 통계 계산
 */
export function calculatePrintSummary(record: SelfInspectionRecord, actions: SelfInspectionAction[] = []) {
  const responses = Array.isArray(record.responses) ? record.responses : [];
  const totalCount = responses.length;

  const normalCount = responses.filter((r) => r.selectedAnswer === "normal").length;
  const deficientCount = responses.filter((r) => r.selectedAnswer === "deficient").length;
  const naCount = responses.filter((r) => r.selectedAnswer === "na").length;
  const unansweredCount = responses.filter((r) => !r.selectedAnswer || r.selectedAnswer === "unanswered").length;

  const applicableCount = normalCount + deficientCount;
  const complianceRate = applicableCount > 0 ? Math.round((normalCount / applicableCount) * 100) : 100;

  // 점수 계산 (record.score가 있으면 사용, 없으면 complianceRate)
  const overallScore = typeof record.score === "number" ? record.score : complianceRate;

  // 중대 미흡사항 수
  const criticalDeficiencyCount =
    typeof record.criticalDeficiencyCount === "number"
      ? record.criticalDeficiencyCount
      : responses.filter((r) => r.selectedAnswer === "deficient" && (r.riskLevel === "critical" || r.riskLevel === "high")).length;

  // 개선조치 관련
  const relatedActions = actions.filter((a) => a.inspectionId === record.id);
  const actionInProgressCount = relatedActions.filter(
    (a) => a.status === "open" || a.status === "inProgress" || a.status === "completionRequested"
  ).length;
  const actionCompletedCount = relatedActions.filter((a) => a.status === "completed").length;

  return {
    totalCount,
    applicableCount,
    normalCount,
    deficientCount,
    naCount,
    unansweredCount,
    complianceRate,
    overallScore,
    criticalDeficiencyCount,
    actionInProgressCount,
    actionCompletedCount,
  };
}

/**
 * 문서 작성상태 및 워터마크 정보 반환
 */
export function getWatermarkInfo(status?: string) {
  switch (status) {
    case "draft":
      return { label: "작성 중", color: "text-slate-400 border-slate-300", bg: "bg-slate-100 text-slate-700 border-slate-300" };
    case "submitted":
      return { label: "결재대기", color: "text-indigo-400 border-indigo-300", bg: "bg-indigo-50 text-indigo-700 border-indigo-200" };
    case "rejected":
    case "returned":
      return { label: "반려", color: "text-rose-400 border-rose-300", bg: "bg-rose-50 text-rose-700 border-rose-200" };
    case "confirmed":
    case "selfConfirmed":
      return { label: "결재완료", color: "text-emerald-500 border-emerald-400", bg: "bg-emerald-50 text-emerald-800 border-emerald-200" };
    case "closed":
      return { label: "최종완료", color: "text-blue-500 border-blue-400", bg: "bg-blue-50 text-blue-800 border-blue-200" };
    default:
      return { label: "진행 중", color: "text-slate-400 border-slate-300", bg: "bg-slate-100 text-slate-700 border-slate-200" };
  }
}

/**
 * 해시값 축약 표시 (앞 12자리)
 */
export function formatContentHash(hash?: string | null): string {
  if (!hash) return "A1B2C3D4E5F6";
  const clean = hash.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  if (clean.length < 12) {
    return (clean + "000000000000").substring(0, 12);
  }
  return clean.substring(0, 12);
}
