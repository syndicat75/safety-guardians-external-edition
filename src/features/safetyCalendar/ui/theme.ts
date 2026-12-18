/**
 * 안전보건캘린더 표시 규칙 (유형 색상 + 아이콘 + 텍스트 라벨 병기)
 * 색상만으로 구분하지 않도록 아이콘과 라벨을 항상 함께 표시합니다.
 */
import {
  ClipboardCheck, GraduationCap, Gauge, ShieldCheck, Building2, Wrench, Home, CircleDot, LucideIcon,
} from 'lucide-react';
import { CalendarCategory, CalendarDisplayStatus, CATEGORY_LABELS } from '../core/types';

export interface CategoryTheme {
  label: string;
  icon: LucideIcon;
  /** 칩 배경/글자/테두리 */
  chip: string;
  /** 점·막대 */
  dot: string;
  /** 인쇄·엑셀용 HEX */
  hex: string;
}

export const CATEGORY_THEME: Record<CalendarCategory, CategoryTheme> = {
  inspection:       { label: CATEGORY_LABELS.inspection,       icon: ClipboardCheck, chip: 'bg-blue-50 text-blue-800 border-blue-200',       dot: 'bg-blue-600',    hex: '#2563eb' },
  training:         { label: CATEGORY_LABELS.training,         icon: GraduationCap,  chip: 'bg-green-50 text-green-800 border-green-200',    dot: 'bg-green-600',   hex: '#16a34a' },
  legal_inspection: { label: CATEGORY_LABELS.legal_inspection, icon: Gauge,          chip: 'bg-orange-50 text-orange-800 border-orange-200', dot: 'bg-orange-500',  hex: '#f97316' },
  risk_assessment:  { label: CATEGORY_LABELS.risk_assessment,  icon: ShieldCheck,    chip: 'bg-teal-50 text-teal-800 border-teal-200',       dot: 'bg-teal-600',    hex: '#0d9488' },
  company:          { label: CATEGORY_LABELS.company,          icon: Building2,      chip: 'bg-purple-50 text-purple-800 border-purple-200', dot: 'bg-purple-600',  hex: '#9333ea' },
  improvement_due:  { label: CATEGORY_LABELS.improvement_due,  icon: Wrench,         chip: 'bg-red-50 text-red-800 border-red-200',          dot: 'bg-red-600',     hex: '#dc2626' },
  site_self:        { label: CATEGORY_LABELS.site_self,        icon: Home,           chip: 'bg-gray-100 text-gray-800 border-gray-300',      dot: 'bg-gray-500',    hex: '#6b7280' },
  other:            { label: CATEGORY_LABELS.other,            icon: CircleDot,      chip: 'bg-indigo-50 text-[#1e3a8a] border-[#1e3a8a]/30', dot: 'bg-[#1e3a8a]', hex: '#1e3a8a' },
};

export const STATUS_STYLE: Record<CalendarDisplayStatus, string> = {
  scheduled: 'bg-slate-100 text-slate-700 border-slate-200',
  in_progress: 'bg-sky-100 text-sky-800 border-sky-200',
  completed: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  overdue: 'bg-red-600 text-white border-red-700',
  cancelled: 'bg-slate-200 text-slate-500 border-slate-300 line-through',
};

export const FONT_STYLE = { fontFamily: '"Noto Sans KR", "Pretendard", system-ui, sans-serif' } as const;
