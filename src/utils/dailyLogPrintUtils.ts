import { SafetyDailyLog } from "../types";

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
      if (typeof dateVal === "string" && /^\d{4}[.-]\d{2}[.-]\d{2}/.test(dateVal)) {
        return dateVal.replace(/-/g, ".");
      }
      return "-";
    }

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
  if (!filename) return "안전보건업무일지";
  return filename
    .replace(/[\/\\:\*\?"<>\|]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 권장 PDF 출력 파일명 생성
 * 예: 2026-07-23_제1사업장_안전보건관리담당자_업무일지
 */
export function getDailyLogPrintFilename(log: Partial<SafetyDailyLog>): string {
  const dateStr = (log.workDate || new Date().toISOString().substring(0, 10)).replace(/\./g, "-");
  const siteStr = log.siteName || "사업장";

  const rawName = `${dateStr}_${siteStr}_안전보건관리담당자_업무일지`;
  return sanitizeFilename(rawName);
}

/**
 * 문서 결재상태별 워터마크, 상태 라벨 및 디자인 테마 반환
 */
export function getDailyLogWatermarkInfo(status?: SafetyDailyLog["status"]) {
  switch (status) {
    case "draft":
      return {
        label: "결재 전 (작성 중)",
        statusText: "작성 중",
        badgeLabel: "결재 전",
        color: "text-amber-600 border-amber-400",
        bg: "bg-amber-50 text-amber-900 border-amber-300",
        isApproved: false,
      };
    case "submitted":
      return {
        label: "결재대기 (검토 중)",
        statusText: "결재대기",
        badgeLabel: "결재대기",
        color: "text-blue-600 border-blue-400",
        bg: "bg-blue-50 text-blue-900 border-blue-300",
        isApproved: false,
      };
    case "returned":
      return {
        label: "반려 (보완 필요)",
        statusText: "반려됨",
        badgeLabel: "반려",
        color: "text-rose-600 border-rose-400",
        bg: "bg-rose-50 text-rose-900 border-rose-300",
        isApproved: false,
      };
    case "reopened":
      return {
        label: "결재 전 (보완 중)",
        statusText: "보완 작성 중",
        badgeLabel: "결재 전",
        color: "text-amber-600 border-amber-400",
        bg: "bg-amber-50 text-amber-900 border-amber-300",
        isApproved: false,
      };
    case "approved":
      return {
        label: "결재 완료",
        statusText: "결재완료",
        badgeLabel: "결재완료",
        color: "text-emerald-600 border-emerald-500",
        bg: "bg-emerald-50 text-emerald-900 border-emerald-300",
        isApproved: true,
      };
    case "cancelled":
      return {
        label: "취소 문서",
        statusText: "취소됨",
        badgeLabel: "취소",
        color: "text-slate-500 border-slate-400",
        bg: "bg-slate-100 text-slate-800 border-slate-300",
        isApproved: false,
      };
    default:
      return {
        label: "결재 전",
        statusText: "작성 중",
        badgeLabel: "결재 전",
        color: "text-amber-600 border-amber-400",
        bg: "bg-amber-50 text-amber-900 border-amber-300",
        isApproved: false,
      };
  }
}

/**
 * 해시값 축약 표시 (앞 12자리)
 */
export function formatContentHash(hash?: string | null): string {
  if (!hash) return "SG-LOG-DRAFT-SECURED";
  const clean = hash.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  if (clean.length < 12) {
    return (clean + "000000000000").substring(0, 12);
  }
  return clean.substring(0, 12);
}
