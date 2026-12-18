/**
 * @file noticeLinkedInspectionService.ts
 * @description 공지사항 연계 자체점검표 조회, 템플릿 버전 자동 매핑, 복원 및 사업장 점검 이행 상태 확인 서비스 모듈입니다.
 */

import { collection, doc, getDoc, getDocs, query, where } from 'firebase/firestore';
import { db } from './firebase';
import { SelfInspectionTemplate, SelfInspectionTemplateVersion, SelfInspectionRecord } from '../types';
import { LinkedSelfInspection } from '../types/notice';
import { logFunctionCall, logEvent } from './logger';
import { seedInitialSelfInspectionTemplate } from './selfInspectionService';
import { HAZARD_CATEGORIES } from '../components/selfInspection/SelectTemplateModal';

export interface InspectionTemplateSummaryItem {
  id: string;                      // Template Document ID (e.g. "template_fire_explosion")
  templateCode: string;            // Template Code (e.g. "fire_explosion" or ID)
  title: string;                   // Template Title
  description: string;
  hazardCategory: string;          // Category Key (e.g. "fireExplosion")
  hazardCategoryName: string;      // Category Name (e.g. "화재·폭발 예방")
  sourceOrganization: string;
  inspectionType: string;
  currentVersion: number;
  versionId: string;               // e.g. "template_fire_explosion_v1"
  versionString: string;           // e.g. "v1"
  questionCount: number;           // Number of questions
  status: 'draft' | 'review' | 'published' | 'archived';
  allowAdHocInspection: boolean;
  updatedAt: string;
  isDefaultTemplate?: boolean;      // Whether this is the system default template
}

/**
 * @function fetchAvailableInspectionTemplates
 * @description Firestore의 self_inspection_templates 및 버전 정보를 수집하여 공지 연결 가능한 점검표 목록을 조회합니다.
 * 백엔드 컬렉션이 비어있는 경우 기본 화재폭발 점검표 시딩을 보장합니다.
 * @returns {Promise<InspectionTemplateSummaryItem[]>} 연결 가능한 점검표 요약 정보 목록
 */
export async function fetchAvailableInspectionTemplates(): Promise<InspectionTemplateSummaryItem[]> {
  logFunctionCall('fetchAvailableInspectionTemplates');

  try {
    // 1. 시드 데이터 존재 보장
    await seedInitialSelfInspectionTemplate({ id: 'admin', name: 'System', role: 'admin' } as any);

    // 2. 템플릿 마스터 문서 전체 조회
    const templatesSnap = await getDocs(collection(db, 'self_inspection_templates'));
    const rawTemplates = templatesSnap.docs.map(d => ({
      id: d.id, ...d.data()
    })) as SelfInspectionTemplate[];

    // 3. 템플릿 버전 문서 전체 조회 (문항 수 및 버전 ID 매핑용)
    const versionsSnap = await getDocs(collection(db, 'self_inspection_template_versions'));
    const rawVersions = versionsSnap.docs.map(d => ({
      id: d.id, ...d.data()
    })) as SelfInspectionTemplateVersion[];

    // 4. 버전 맵 생성
    const versionMap = new Map<string, SelfInspectionTemplateVersion>();
    rawVersions.forEach(v => {
      // 최신 버전 정보 혹은 매칭 버전 저장
      const key = `${v.templateId}_v${v.version}`;
      versionMap.set(key, v);
      versionMap.set(v.id, v);
    });

    const summaryItems: InspectionTemplateSummaryItem[] = rawTemplates.map(tmpl => {
      const versionKey = `${tmpl.id}_v${tmpl.currentVersion}`;
      const matchedVersion = versionMap.get(versionKey) || versionMap.get(tmpl.id);
      
      const qCount = matchedVersion?.totalQuestionCount ?? 
        (matchedVersion?.categories?.reduce((sum, c) => sum + (c.questions?.length || 0), 0) ?? 24);

      const categoryKey = tmpl.hazardCategory || 'fireExplosion';
      const categoryName = HAZARD_CATEGORIES[categoryKey] || tmpl.hazardCategory || '기타 자체점검';

      // 템플릿 코드 추출 (template_ 접두어 제거 혹은 원본 ID)
      const templateCode = tmpl.id.startsWith('template_') ? tmpl.id.replace('template_', '') : tmpl.id;

      return {
        id: tmpl.id,
        templateCode,
        title: tmpl.title,
        description: tmpl.description || '',
        hazardCategory: categoryKey,
        hazardCategoryName: categoryName,
        sourceOrganization: tmpl.sourceOrganization || '안전보건공단',
        inspectionType: tmpl.inspectionType || 'regular',
        currentVersion: tmpl.currentVersion || 1,
        versionId: matchedVersion?.id || `${tmpl.id}_v${tmpl.currentVersion || 1}`,
        versionString: `v${tmpl.currentVersion || 1}`,
        questionCount: qCount,
        status: tmpl.status || 'published',
        allowAdHocInspection: tmpl.allowAdHocInspection ?? true,
        updatedAt: tmpl.updatedAt || tmpl.createdAt || new Date().toISOString(),
        isDefaultTemplate: tmpl.id === 'template_fire_explosion' || templateCode === 'fire_explosion'
      };
    });

    logEvent('FETCH_INSPECTION_TEMPLATES_SUCCESS', `Found ${summaryItems.length} templates.`);
    return summaryItems;
  } catch (err) {
    console.error('[fetchAvailableInspectionTemplates Failed]', err);
    return [];
  }
}

/**
 * @function resolveLinkedTemplateForNotice
 * @description 기존 공지사항 데이터에 저장된 templateId / templateCode 정보를 바탕으로 정확한 템플릿 및 버전 정보를 복원합니다.
 * @param {LinkedSelfInspection | null} linked - 공지에 저장된 연결 정보
 * @param {InspectionTemplateSummaryItem[]} availableTemplates - 전체 점검표 목록
 * @returns {InspectionTemplateSummaryItem | null} 일치하는 점검표 요약 정보 (미일치 시 null)
 */
export function resolveLinkedTemplateForNotice(
  linked: LinkedSelfInspection | null,
  availableTemplates: InspectionTemplateSummaryItem[]
): InspectionTemplateSummaryItem | null {
  logFunctionCall('resolveLinkedTemplateForNotice', { linked });

  if (!linked || !linked.enabled) return null;

  const targetId = linked.templateId?.trim();
  const targetCode = linked.templateCode?.trim();

  // 1. templateId 완전 일치 조회
  if (targetId) {
    const directMatch = availableTemplates.find(t => t.id === targetId);
    if (directMatch) return directMatch;
  }

  // 2. templateCode 혹은 id 매칭 조회
  if (targetCode) {
    const codeMatches = availableTemplates.filter(
      t => t.templateCode === targetCode || t.id === targetCode || t.id === `template_${targetCode}`
    );
    if (codeMatches.length === 1) {
      return codeMatches[0];
    }
  }

  // 3. templateTitle 키워드 부분 일치 후속 탐색
  if (linked.templateTitle) {
    const titleMatches = availableTemplates.filter(t => t.title.includes(linked.templateTitle!));
    if (titleMatches.length === 1) {
      return titleMatches[0];
    }
  }

  return null;
}

/**
 * @function getSiteInspectionRecordStatusForNotice
 * @description 지정된 사업장이 해당 공지/템플릿에 대해 작성한 자체점검 기록의 진행 상태를 반환합니다.
 * @param {string} siteId - 사업장 ID
 * @param {string} templateId - 자체점검표 템플릿 ID
 * @returns {Promise<{ status: 'none' | 'in_progress' | 'completed'; recordId?: string }>} 점검 상태 및 기록 ID
 */
export async function getSiteInspectionRecordStatusForNotice(
  siteId: string,
  templateId: string
): Promise<{ status: 'none' | 'in_progress' | 'completed'; recordId?: string }> {
  logFunctionCall('getSiteInspectionRecordStatusForNotice', { siteId, templateId });

  if (!siteId || !templateId) {
    return { status: 'none' };
  }

  try {
    const q = query(
      collection(db, 'self_inspection_records'),
      where('siteId', '==', siteId)
    );
    const snap = await getDocs(q);
    const records = snap.docs
      .map(d => ({ id: d.id, ...d.data() } as SelfInspectionRecord))
      .filter(r => r.templateId === templateId || r.templateId === templateId.replace('template_', ''));

    if (records.length === 0) {
      return { status: 'none' };
    }

    // 제출/승인 상태 레코드가 존재하는지 확인
    const completedRecord = records.find(r => 
      r.status === 'submitted' || r.status === 'confirmed' || r.status === 'selfConfirmed' || r.status === 'closed'
    );
    if (completedRecord) {
      return { status: 'completed', recordId: completedRecord.id };
    }

    // 작성 중(draft/returned) 상태 레코드 존재 확인
    const draftRecord = records.find(r => r.status === 'draft' || r.status === 'returned');
    if (draftRecord) {
      return { status: 'in_progress', recordId: draftRecord.id };
    }

    return { status: 'none' };
  } catch (err) {
    console.error('[getSiteInspectionRecordStatusForNotice Failed]', err);
    return { status: 'none' };
  }
}
