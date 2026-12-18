import { db, storage, auth, ensureFirebaseAuth } from "./firebase";
import { ref, uploadBytes, getDownloadURL } from "firebase/storage";
import { 
  collection, 
  doc, 
  getDoc, 
  getDocs, 
  setDoc, 
  addDoc, 
  updateDoc, 
  deleteDoc, 
  query, 
  where, 
  orderBy, 
  writeBatch,
  serverTimestamp,
  getCountFromServer,
  limit
} from "firebase/firestore";
import { removeUndefinedDeep } from "./firestoreSanitizer";
import { 
  SelfInspectionTemplate, 
  SelfInspectionTemplateVersion, 
  SelfInspectionAssignment, 
  SelfInspectionRecord, 
  SelfInspectionAction, 
  SelfInspectionHistory,
  SelfInspectionCategory,
  SelfInspectionQuestion,
  CurrentUser
} from "../types";
import { 
  fireExplosionSelfInspectionCategories, 
  FIRE_EXPLOSION_TEMPLATE_ID, 
  FIRE_EXPLOSION_TEMPLATE_TITLE, 
  FIRE_EXPLOSION_TEMPLATE_DESC 
} from "../data/fireExplosionSelfInspectionTemplate";
import {
  normalizeSelfInspectionAssignment,
  normalizeSelfInspectionRecord,
  normalizeSelfInspectionTemplateVersion,
  normalizeSelfInspectionAction
} from "./selfInspectionNormalizer";
import { trackFirestoreRead, trackCacheHit, trackDedupedRequest } from "./firestoreUsageTracker";

/** 자체점검 마스터 및 이력 데이터 15분 Persistent TTL */
export const SELF_INSPECTION_TTL_MS = 15 * 60 * 1000;

// 싱글톤 메모리 캐시 및 in-flight promise
let templatesMemoryCache: { data: SelfInspectionTemplate[]; timestamp: number } | null = null;
let inFlightTemplatesPromise: Promise<SelfInspectionTemplate[]> | null = null;

let assignmentsMemoryCache: { data: SelfInspectionAssignment[]; timestamp: number } | null = null;
let inFlightAssignmentsPromise: Promise<SelfInspectionAssignment[]> | null = null;

const recordsMemoryCache = new Map<string, { data: SelfInspectionRecord[]; timestamp: number }>();
const inFlightRecordsMap = new Map<string, Promise<SelfInspectionRecord[]>>();

const actionsMemoryCache = new Map<string, { data: SelfInspectionAction[]; timestamp: number }>();
const inFlightActionsMap = new Map<string, Promise<SelfInspectionAction[]>>();

const templateVersionsMemoryCache = new Map<string, { data: SelfInspectionTemplateVersion[]; timestamp: number }>();
const inFlightTemplateVersionsMap = new Map<string, Promise<SelfInspectionTemplateVersion[]>>();

const singleRecordMemoryCache = new Map<string, { data: SelfInspectionRecord; timestamp: number }>();
const inFlightSingleRecordMap = new Map<string, Promise<SelfInspectionRecord | null>>();

let historiesMemoryCache: { data: SelfInspectionHistory[]; timestamp: number } | null = null;
let inFlightHistoriesPromise: Promise<SelfInspectionHistory[]> | null = null;

export function invalidateSelfTemplatesCache(): void {
  templatesMemoryCache = null;
  inFlightTemplatesPromise = null;
  try {
    localStorage.removeItem('safety_guardians_self_templates_last_fetched');
    localStorage.removeItem('safety_guardians_self_templates_cache');
  } catch (_) {}
}

export function invalidateSelfTemplateVersionsCache(templateId?: string): void {
  if (templateId) {
    templateVersionsMemoryCache.delete(templateId);
    inFlightTemplateVersionsMap.delete(templateId);
    try {
      localStorage.removeItem(`safety_guardians_self_tversions_${templateId}_last_fetched`);
      localStorage.removeItem(`safety_guardians_self_tversions_${templateId}_cache`);
    } catch (_) {}
  } else {
    templateVersionsMemoryCache.clear();
    inFlightTemplateVersionsMap.clear();
    try {
      Object.keys(localStorage).forEach(key => {
        if (key.startsWith('safety_guardians_self_tversions_')) {
          localStorage.removeItem(key);
        }
      });
    } catch (_) {}
  }
}

export function invalidateSelfHistoriesCache(): void {
  historiesMemoryCache = null;
  try {
    localStorage.removeItem('safety_guardians_self_histories_last_fetched');
  } catch (_) {}
}

export function invalidateSelfAssignmentsCache(): void {
  assignmentsMemoryCache = null;
  try {
    localStorage.removeItem('safety_guardians_self_assignments_last_fetched');
  } catch (_) {}
}

export function invalidateSelfRecordsCache(siteId?: string): void {
  singleRecordMemoryCache.clear();
  if (siteId) {
    recordsMemoryCache.delete(`site_${siteId}`);
    try {
      localStorage.removeItem(`safety_guardians_self_records_site_${siteId}_last_fetched`);
    } catch (_) {}
  } else {
    recordsMemoryCache.clear();
  }
  recordsMemoryCache.delete('all');
  try {
    localStorage.removeItem('safety_guardians_self_records_all_last_fetched');
  } catch (_) {}
}

export function invalidateSelfActionsCache(siteId?: string): void {
  if (siteId) {
    actionsMemoryCache.delete(`site_${siteId}`);
    try {
      localStorage.removeItem(`safety_guardians_self_actions_site_${siteId}_last_fetched`);
    } catch (_) {}
  } else {
    actionsMemoryCache.clear();
  }
  actionsMemoryCache.delete('all');
  try {
    localStorage.removeItem('safety_guardians_self_actions_all_last_fetched');
  } catch (_) {}
}

/**
 * 1. AI 기반 템플릿 파일(PDF, Excel, CSV) 파싱 요청 API 호출 브릿지
 */
export async function parseTemplateFileWithAI(
  fileData: string, // Base64 String
  mimeType: string,
  fileName: string
): Promise<any[]> {
  try {
    if (!auth.currentUser || auth.currentUser.isAnonymous) throw new Error("Google 계정으로 로그인한 후 이용해 주세요.");
    const token = await auth.currentUser.getIdToken();
    const response = await fetch("/api/self-inspection/import-template", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + token
      },
      body: JSON.stringify({ fileData, mimeType, fileName })
    });

    if (!response.ok) {
      const errData = await response.json();
      throw new Error(errData.error || "파일 분석 중 서버 에러가 발생했습니다.");
    }

    const data = await response.json();
    return data.categories || [];
  } catch (error: any) {
    console.error("[parseTemplateFileWithAI Error]", error);
    throw error;
  }
}

/**
 * 2. 시스템 구동 시 "화재·폭발 예방 자체점검 체크리스트" 초기 시딩 (마이그레이션)
 */
export async function seedInitialSelfInspectionTemplate(currentUser: CurrentUser): Promise<boolean> {
  const isAdmin = currentUser.role === "admin" || currentUser.id === "admin";
  if (!isAdmin) {
    console.log("[Seeding self-inspection] Only admins can run seed migrations.");
    return false;
  }

  try {
    // 마이그레이션 중복 검사
    const migrationId = "migration_self_inspection_fire_explosion_v1";
    const migRef = doc(db, "system_migrations", migrationId);
    const migSnap = await getDoc(migRef);
    if (migSnap.exists()) {
      console.log("[Seeding self-inspection] Migration already executed.");
      return false;
    }

    const timestamp = new Date().toISOString();
    const actorUid = currentUser.id || "admin";

    // 2-1. 템플릿 마스터 도출
    const templateData: SelfInspectionTemplate = {
      id: FIRE_EXPLOSION_TEMPLATE_ID,
      title: FIRE_EXPLOSION_TEMPLATE_TITLE,
      description: FIRE_EXPLOSION_TEMPLATE_DESC,
      sourceType: "safety", // 안전보건공단 가이드라인 기반
      sourceOrganization: "한국산업안전보건공단",
      inspectionType: "regular",
      currentVersion: 1,
      status: "published",
      allowAdHocInspection: true,
      createdAt: timestamp,
      createdByUid: actorUid,
      updatedAt: timestamp,
      updatedByUid: actorUid
    };

    // 2-2. 템플릿 버전 v1 도출
    const totalCount = fireExplosionSelfInspectionCategories.reduce(
      (acc, cat) => acc + (cat.questions?.length || 0), 
      0
    );

    const versionData: SelfInspectionTemplateVersion = {
      id: `${FIRE_EXPLOSION_TEMPLATE_ID}_v1`,
      templateId: FIRE_EXPLOSION_TEMPLATE_ID,
      version: 1,
      title: FIRE_EXPLOSION_TEMPLATE_TITLE,
      categories: fireExplosionSelfInspectionCategories,
      answerOptions: ["normal", "deficient", "na"], // 적합, 부적합, 해당없음
      totalQuestionCount: totalCount,
      publishedAt: timestamp,
      publishedByUid: actorUid,
      createdAt: timestamp,
      createdByUid: actorUid
    };

    // Firestore에 Batch 쓰기로 일원 등록
    const batch = writeBatch(db);
    batch.set(doc(db, "self_inspection_templates", templateData.id), templateData);
    batch.set(doc(db, "self_inspection_template_versions", versionData.id), versionData);
    batch.set(migRef, {
      id: migrationId,
      migratedAt: timestamp,
      migratedBy: actorUid,
      status: "completed",
      description: "화재폭발 예방 자체점검 체크리스트 시드 데이터 24개 문항 정합 등록"
    });

    await batch.commit();
    console.log("[Seeding self-inspection] Successfully seeded fire-explosion inspection template!");

    // 이력 로깅
    await logSelfInspectionHistory({
      id: `hist_${Date.now()}_seed`,
      entityType: "template",
      entityId: FIRE_EXPLOSION_TEMPLATE_ID,
      action: "seed",
      before: null,
      after: templateData,
      reason: "시스템 초기 24개 화재폭발 자체점검 체크리스트 시딩 탑재",
      changedAt: timestamp,
      changedByUid: actorUid,
      changedByName: currentUser.name || "System"
    });

    return true;
  } catch (error) {
    console.error("[Seeding self-inspection failed]", error);
    return false;
  }
}

export async function migrateSelfInspectionAssignmentsToV2(currentUser: CurrentUser): Promise<boolean> {
  const isAdmin = currentUser.role === "admin" || currentUser.id === "admin";
  if (!isAdmin) {
    console.log("[Migration v2] Only admins can run schema migrations.");
    return false;
  }

  try {
    const migrationId = "migration_self_inspection_assignment_schema_v2";
    const migRef = doc(db, "system_migrations", migrationId);
    const migSnap = await getDoc(migRef);
    if (migSnap.exists()) {
      console.log("[Migration v2] Already executed.");
      return false;
    }

    const timestamp = new Date().toISOString();
    const actorUid = currentUser.id || "admin";

    // 1) Get all assignments
    const snap = await getDocs(collection(db, "self_inspection_assignments"));
    const batch = writeBatch(db);
    let count = 0;

    for (const d of snap.docs) {
      const normalized = normalizeSelfInspectionAssignment(d.id, d.data() as Record<string, unknown>);
      batch.set(doc(db, "self_inspection_assignments", d.id), normalized);
      count++;
    }

    // Mark migration as completed
    batch.set(migRef, {
      id: migrationId,
      migratedAt: timestamp,
      migratedBy: actorUid,
      status: "completed",
      description: `배포 계획 스키마 v2 마이그레이션 완료 (대상 ${count}개 문서)`
    });

    await batch.commit();
    console.log(`[Migration v2] Successfully migrated ${count} assignments to schema v2!`);
    return true;
  } catch (error) {
    console.error("[Migration v2 Failed]", error);
    return false;
  }
}

/**
 * 3. 템플릿(SelfInspectionTemplate) CRUD
 * 15분 Persistent TTL, 메모리 캐시, In-flight Promise 중복제거 적용
 */
export async function getTemplateList(forceRefresh: boolean = false): Promise<SelfInspectionTemplate[]> {
  const colName = "self_inspection_templates";
  const now = Date.now();

  // 1. 메모리 캐시 확인 (0-Read)
  if (!forceRefresh && templatesMemoryCache && (now - templatesMemoryCache.timestamp < SELF_INSPECTION_TTL_MS)) {
    trackCacheHit(colName, templatesMemoryCache.data.length, "selfInspectionService.getTemplateList.memory");
    return templatesMemoryCache.data;
  }

  // 2. Persistent LocalStorage 캐시 확인 (0-Read)
  if (!forceRefresh) {
    try {
      const lastFetchedStr = localStorage.getItem("safety_guardians_self_templates_last_fetched");
      const lastFetched = lastFetchedStr ? parseInt(lastFetchedStr, 10) : 0;
      if (lastFetched > 0 && (now - lastFetched < SELF_INSPECTION_TTL_MS)) {
        const stored = localStorage.getItem("safety_guardians_self_templates_cache");
        if (stored) {
          const parsed = JSON.parse(stored) as SelfInspectionTemplate[];
          templatesMemoryCache = { data: parsed, timestamp: lastFetched };
          trackCacheHit(colName, parsed.length, "selfInspectionService.getTemplateList.persistent");
          return parsed;
        }
      }
    } catch (err) {
      console.warn("[SELF_TEMPLATES_CACHE_READ_WARN]", err);
    }
  }

  // 3. In-flight Promise 동시 요청 중복제거 (forceRefresh 시에는 재사용 금지)
  if (!forceRefresh && inFlightTemplatesPromise) {
    trackDedupedRequest(colName, "selfInspectionService.getTemplateList.inFlight");
    return inFlightTemplatesPromise;
  }

  inFlightTemplatesPromise = (async () => {
    try {
      await ensureFirebaseAuth();
      const snap = await getDocs(collection(db, colName));
      trackFirestoreRead(colName, snap.size, "selfInspectionService.getTemplateList.remote");
      const list = snap.docs
        .map(d => d.data() as SelfInspectionTemplate)
        .filter(t => t.isDeleted !== true);
      const fetchTime = Date.now();
      templatesMemoryCache = { data: list, timestamp: fetchTime };
      try {
        localStorage.setItem("safety_guardians_self_templates_cache", JSON.stringify(list));
        localStorage.setItem("safety_guardians_self_templates_last_fetched", String(fetchTime));
      } catch (quotaErr) {
        console.warn("[SELF_TEMPLATES_STORAGE_SAVE_WARN]", quotaErr);
      }
      return list;
    } catch (error) {
      console.error("[getTemplateList Remote Error]", error);
      // 원격 조회 실패 시 최신 메모리 캐시가 있으면 최우선 유지 (방금 저장된 신규 템플릿 보존)
      if (templatesMemoryCache?.data && templatesMemoryCache.data.length > 0) {
        return templatesMemoryCache.data;
      }
      const stored = localStorage.getItem("safety_guardians_self_templates_cache");
      if (stored) {
        try {
          return JSON.parse(stored) as SelfInspectionTemplate[];
        } catch (_) {}
      }
      return [];
    } finally {
      inFlightTemplatesPromise = null;
    }
  })();

  return inFlightTemplatesPromise;
}

export async function getTemplateVersions(templateId: string, forceRefresh: boolean = false): Promise<SelfInspectionTemplateVersion[]> {
  if (!templateId) return [];
  const colName = "self_inspection_template_versions";
  const now = Date.now();

  // 1. 메모리 캐시 확인 (0-Read)
  const mem = templateVersionsMemoryCache.get(templateId);
  if (!forceRefresh && mem && (now - mem.timestamp < SELF_INSPECTION_TTL_MS)) {
    trackCacheHit(colName, mem.data.length, `selfInspectionService.getTemplateVersions.${templateId}.memory`);
    return mem.data;
  }

  // 2. LocalStorage 캐시 확인
  if (!forceRefresh) {
    try {
      const lastFetchedStr = localStorage.getItem(`safety_guardians_self_tversions_${templateId}_last_fetched`);
      const stored = localStorage.getItem(`safety_guardians_self_tversions_${templateId}_cache`);
      if (lastFetchedStr && stored) {
        const lastFetched = parseInt(lastFetchedStr, 10);
        if (now - lastFetched < SELF_INSPECTION_TTL_MS) {
          const parsed = JSON.parse(stored) as SelfInspectionTemplateVersion[];
          templateVersionsMemoryCache.set(templateId, { data: parsed, timestamp: lastFetched });
          trackCacheHit(colName, parsed.length, `selfInspectionService.getTemplateVersions.${templateId}.persistent`);
          return parsed;
        }
      }
    } catch (err) {
      console.warn("[SELF_TVERSIONS_CACHE_READ_WARN]", err);
    }
  }

  // 3. In-flight Promise 동시 요청 중복제거
  if (inFlightTemplateVersionsMap.has(templateId)) {
    trackDedupedRequest(colName, `selfInspectionService.getTemplateVersions.${templateId}.inFlight`);
    return inFlightTemplateVersionsMap.get(templateId)!;
  }

  const promise = (async () => {
    try {
      const q = query(
        collection(db, colName), 
        where("templateId", "==", templateId)
      );
      const snap = await getDocs(q);
      trackFirestoreRead(colName, snap.size, `selfInspectionService.getTemplateVersions.${templateId}.remote`);
      const list = snap.docs.map(d => normalizeSelfInspectionTemplateVersion(d.id, d.data() as Record<string, unknown>));
      const fetchTime = Date.now();
      templateVersionsMemoryCache.set(templateId, { data: list, timestamp: fetchTime });

      try {
        localStorage.setItem(`safety_guardians_self_tversions_${templateId}_cache`, JSON.stringify(list));
        localStorage.setItem(`safety_guardians_self_tversions_${templateId}_last_fetched`, String(fetchTime));
      } catch (quotaErr) {
        console.warn("[SELF_TVERSIONS_STORAGE_SAVE_WARN]", quotaErr);
      }

      return list;
    } catch (error) {
      console.error(`[getTemplateVersions ${templateId} Remote Error]`, error);
      const stored = localStorage.getItem(`safety_guardians_self_tversions_${templateId}_cache`);
      if (stored) {
        try {
          return JSON.parse(stored) as SelfInspectionTemplateVersion[];
        } catch (_) {}
      }
      return [];
    } finally {
      inFlightTemplateVersionsMap.delete(templateId);
    }
  })();

  inFlightTemplateVersionsMap.set(templateId, promise);
  return promise;
}

export async function saveNewTemplateAndVersion(
  template: Omit<SelfInspectionTemplate, "createdAt" | "updatedAt">,
  categories: SelfInspectionCategory[],
  currentUser: CurrentUser
): Promise<{ templateId: string; versionId: string; totalQuestionCount: number }> {
  await ensureFirebaseAuth();
  const timestamp = new Date().toISOString();
  const actorUid = currentUser.id || "admin";

  const fullTemplate: SelfInspectionTemplate = {
    ...template,
    createdAt: timestamp,
    updatedAt: timestamp,
    createdByUid: actorUid,
    updatedByUid: actorUid
  };

  const totalCount = categories.reduce((acc, cat) => acc + (cat.questions?.length || 0), 0);

  const fullVersion: SelfInspectionTemplateVersion = {
    id: `${template.id}_v${template.currentVersion}`,
    templateId: template.id,
    version: template.currentVersion,
    title: template.title,
    categories,
    answerOptions: ["normal", "deficient", "na"],
    totalQuestionCount: totalCount,
    publishedAt: template.status === "published" ? timestamp : null,
    publishedByUid: template.status === "published" ? actorUid : null,
    createdAt: timestamp,
    createdByUid: actorUid
  };

  // Firestore Batch 원자적 영구 저장
  const batch = writeBatch(db);
  batch.set(doc(db, "self_inspection_templates", template.id), fullTemplate);
  batch.set(doc(db, "self_inspection_template_versions", fullVersion.id), fullVersion);
  await batch.commit();

  try {
    await logSelfInspectionHistory({
      id: `hist_${Date.now()}_create_temp`,
      entityType: "template",
      entityId: template.id,
      action: "create",
      before: null,
      after: fullTemplate,
      reason: "신규 체크리스트 템플릿 마스터 등록",
      changedAt: timestamp,
      changedByUid: actorUid,
      changedByName: currentUser.name || "Admin"
    });
  } catch (histErr) {
    console.warn("[logSelfInspectionHistory Non-fatal Error]", histErr);
  }

  // 즉시 메모리 캐시에 새 템플릿 주입 (0-Read 즉시 가용성)
  const prevTemplates = templatesMemoryCache?.data || [];
  const nextTemplates = [fullTemplate, ...prevTemplates.filter(t => t.id !== fullTemplate.id)];
  templatesMemoryCache = { data: nextTemplates, timestamp: Date.now() };

  templateVersionsMemoryCache.set(template.id, { data: [fullVersion], timestamp: Date.now() });

  // Persistent LocalStorage 캐시 안전 업데이트 (QuotaExceededError 방어)
  try {
    localStorage.setItem("safety_guardians_self_templates_cache", JSON.stringify(nextTemplates));
    localStorage.setItem("safety_guardians_self_templates_last_fetched", String(Date.now()));
    localStorage.setItem(`safety_guardians_self_tversions_${template.id}_cache`, JSON.stringify([fullVersion]));
    localStorage.setItem(`safety_guardians_self_tversions_${template.id}_last_fetched`, String(Date.now()));
  } catch (quotaErr) {
    console.warn("[SELF_TEMPLATES_STORAGE_SAVE_WARN QuotaExceeded]", quotaErr);
  }

  // In-flight Promise 동기화 해제
  inFlightTemplatesPromise = null;
  inFlightTemplateVersionsMap.delete(template.id);

  return {
    templateId: template.id,
    versionId: fullVersion.id,
    totalQuestionCount: totalCount
  };
}

export interface TemplateUsageInfo {
  isUsed: boolean;
  assignmentCount: number;
  recordCount: number;
  actionCount: number;
}

/**
 * 템플릿 사용 여부 및 연관 데이터 건수 정밀 검사
 * Firestore READ 최적화: count aggregation 또는 limit(1) 쿼리로 전체 스캔 방지
 */
export async function checkTemplateUsage(templateId: string): Promise<TemplateUsageInfo> {
  if (!templateId) {
    return { isUsed: false, assignmentCount: 0, recordCount: 0, actionCount: 0 };
  }
  await ensureFirebaseAuth();

  let assignmentCount = 0;
  let recordCount = 0;
  let actionCount = 0;

  try {
    const qAssign = query(collection(db, "self_inspection_assignments"), where("templateId", "==", templateId));
    const qRecord = query(collection(db, "self_inspection_records"), where("templateId", "==", templateId));
    const qAction = query(collection(db, "self_inspection_actions"), where("templateId", "==", templateId));

    const [assignSnap, recordSnap, actionSnap] = await Promise.all([
      getCountFromServer(qAssign),
      getCountFromServer(qRecord),
      getCountFromServer(qAction)
    ]);

    assignmentCount = assignSnap.data().count;
    recordCount = recordSnap.data().count;
    actionCount = actionSnap.data().count;
  } catch (err) {
    console.warn("[checkTemplateUsage] getCountFromServer failed, fallback to limit(1)", err);
    try {
      const qAssign = query(collection(db, "self_inspection_assignments"), where("templateId", "==", templateId), limit(1));
      const qRecord = query(collection(db, "self_inspection_records"), where("templateId", "==", templateId), limit(1));
      const qAction = query(collection(db, "self_inspection_actions"), where("templateId", "==", templateId), limit(1));

      const [aDoc, rDoc, acDoc] = await Promise.all([getDocs(qAssign), getDocs(qRecord), getDocs(qAction)]);
      assignmentCount = aDoc.size;
      recordCount = rDoc.size;
      actionCount = acDoc.size;
    } catch (fallbackErr) {
      console.error("[checkTemplateUsage fallback failed]", fallbackErr);
      throw fallbackErr;
    }
  }

  return {
    isUsed: assignmentCount > 0 || recordCount > 0 || actionCount > 0,
    assignmentCount,
    recordCount,
    actionCount
  };
}

/**
 * 미사용 자체점검 템플릿 영구 삭제
 * 관리자 권한 필수 + 사용 이력 0건일 때만 허용
 */
export async function deleteTemplateMaster(
  templateId: string,
  currentUser: CurrentUser
): Promise<{ success: boolean; message: string }> {
  const isAdmin = currentUser.role === "admin" || currentUser.id === "admin";
  if (!isAdmin) {
    throw new Error("템플릿 삭제는 최고관리자 권한만 가능합니다.");
  }

  await ensureFirebaseAuth();

  // 1. 사용 여부 검증 (assignment, record, action)
  const usage = await checkTemplateUsage(templateId);
  if (usage.isUsed) {
    throw new Error(
      `이 템플릿은 이미 사용 중이므로 삭제할 수 없습니다. (배포 이력: ${usage.assignmentCount}건, 점검 기록: ${usage.recordCount}건, 개선조치: ${usage.actionCount}건)`
    );
  }

  // 2. 삭제 전 원본 데이터 조회 (감사 로그용)
  const templateDocRef = doc(db, "self_inspection_templates", templateId);
  const templateSnap = await getDoc(templateDocRef);
  if (!templateSnap.exists()) {
    throw new Error("삭제할 템플릿 문서를 찾을 수 없습니다.");
  }
  const beforeData = templateSnap.data() as SelfInspectionTemplate;

  // 3. 연관된 템플릿 버전 조회
  const qVersions = query(
    collection(db, "self_inspection_template_versions"),
    where("templateId", "==", templateId)
  );
  const versionsSnap = await getDocs(qVersions);

  // 4. Firestore WriteBatch로 원자적 물리 삭제
  const batch = writeBatch(db);
  batch.delete(templateDocRef);
  versionsSnap.docs.forEach(vDoc => {
    batch.delete(doc(db, "self_inspection_template_versions", vDoc.id));
  });
  await batch.commit();

  // 5. 감사 추적 이력(SelfInspectionHistory) 공통 기록
  const timestamp = new Date().toISOString();
  const actorUid = currentUser.id || "admin";
  try {
    await logSelfInspectionHistory({
      id: `hist_${Date.now()}_delete_temp`,
      entityType: "template",
      entityId: templateId,
      action: "delete",
      before: beforeData,
      after: null,
      reason: `미사용 자체점검 템플릿 및 관련 버전 일괄 삭제: [${beforeData.title || templateId}]`,
      changedAt: timestamp,
      changedByUid: actorUid,
      changedByName: currentUser.name || "Admin"
    });
  } catch (auditErr) {
    console.warn("[logSelfInspectionHistory delete error]", auditErr);
  }

  // 6. 캐시 즉시 무효화 및 메모리 캐시 갱신
  if (templatesMemoryCache?.data) {
    templatesMemoryCache = {
      data: templatesMemoryCache.data.filter(t => t.id !== templateId),
      timestamp: Date.now()
    };
  }
  invalidateSelfTemplatesCache();
  invalidateSelfTemplateVersionsCache(templateId);

  return { success: true, message: `[${beforeData.title}] 템플릿이 성공적으로 삭제되었습니다.` };
}

/**
 * 사용 중인 템플릿 사용중지(보관) 처리
 */
export async function archiveTemplateMaster(
  templateId: string,
  currentUser: CurrentUser
): Promise<{ success: boolean; message: string }> {
  const isAdmin = currentUser.role === "admin" || currentUser.id === "admin";
  if (!isAdmin) {
    throw new Error("템플릿 상태 변경은 관리자 권한만 가능합니다.");
  }

  await ensureFirebaseAuth();
  const templateDocRef = doc(db, "self_inspection_templates", templateId);
  const templateSnap = await getDoc(templateDocRef);
  if (!templateSnap.exists()) {
    throw new Error("템플릿 문서를 찾을 수 없습니다.");
  }
  const before = templateSnap.data() as SelfInspectionTemplate;
  const timestamp = new Date().toISOString();
  const actorUid = currentUser.id || "admin";

  await updateDoc(templateDocRef, {
    status: "archived",
    updatedAt: timestamp,
    updatedByUid: actorUid
  });

  try {
    await logSelfInspectionHistory({
      id: `hist_${Date.now()}_archive_temp`,
      entityType: "template",
      entityId: templateId,
      action: "archive",
      before,
      after: { ...before, status: "archived", updatedAt: timestamp, updatedByUid: actorUid },
      reason: `자체점검 템플릿 사용중지(보관) 처리: [${before.title || templateId}]`,
      changedAt: timestamp,
      changedByUid: actorUid,
      changedByName: currentUser.name || "Admin"
    });
  } catch (auditErr) {
    console.warn("[logSelfInspectionHistory archive error]", auditErr);
  }

  // 캐시 무효화
  invalidateSelfTemplatesCache();
  invalidateSelfTemplateVersionsCache(templateId);

  return { success: true, message: `[${before.title}] 템플릿이 사용중지(보관) 처리되었습니다.` };
}

/**
 * 4. 배포 관리(SelfInspectionAssignment) CRUD
 */
export async function createAssignment(
  assignment: Omit<SelfInspectionAssignment, "createdAt" | "createdByUid">,
  currentUser: CurrentUser
): Promise<void> {
  const timestamp = new Date().toISOString();
  const actorUid = currentUser.id || "admin";

  const fullAssignment: SelfInspectionAssignment = {
    ...assignment,
    createdAt: timestamp,
    createdByUid: actorUid
  };

  await setDoc(doc(db, "self_inspection_assignments", assignment.id), fullAssignment);

  await logSelfInspectionHistory({
    id: `hist_${Date.now()}_create_assign`,
    entityType: "assignment",
    entityId: assignment.id,
    action: "create",
    before: null,
    after: fullAssignment,
    reason: `자체점검 배포 계획 수립: [${assignment.title}]`,
    changedAt: timestamp,
    changedByUid: actorUid,
    changedByName: currentUser.name || "Admin"
  });

  invalidateSelfAssignmentsCache();
}

/**
 * 배포 목록 조회 (15분 Persistent TTL, 메모리 캐시, In-flight Promise 중복제거)
 */
export async function getAssignments(forceRefresh: boolean = false): Promise<SelfInspectionAssignment[]> {
  const colName = "self_inspection_assignments";
  const now = Date.now();

  // 1. 메모리 캐시 확인 (0-Read)
  if (!forceRefresh && assignmentsMemoryCache && (now - assignmentsMemoryCache.timestamp < SELF_INSPECTION_TTL_MS)) {
    trackCacheHit(colName, assignmentsMemoryCache.data.length, "selfInspectionService.getAssignments.memory");
    return assignmentsMemoryCache.data;
  }

  // 2. Persistent LocalStorage 캐시 확인 (0-Read)
  if (!forceRefresh) {
    try {
      const lastFetchedStr = localStorage.getItem("safety_guardians_self_assignments_last_fetched");
      const lastFetched = lastFetchedStr ? parseInt(lastFetchedStr, 10) : 0;
      if (lastFetched > 0 && (now - lastFetched < SELF_INSPECTION_TTL_MS)) {
        const stored = localStorage.getItem("safety_guardians_self_assignments_cache");
        if (stored) {
          const parsed = JSON.parse(stored) as SelfInspectionAssignment[];
          assignmentsMemoryCache = { data: parsed, timestamp: lastFetched };
          trackCacheHit(colName, parsed.length, "selfInspectionService.getAssignments.persistent");
          return parsed;
        }
      }
    } catch (err) {
      console.warn("[SELF_ASSIGNMENTS_CACHE_READ_WARN]", err);
    }
  }

  // 3. In-flight Promise 동시 요청 중복제거
  if (inFlightAssignmentsPromise) {
    trackDedupedRequest(colName, "selfInspectionService.getAssignments.inFlight");
    return inFlightAssignmentsPromise;
  }

  inFlightAssignmentsPromise = (async () => {
    try {
      const snap = await getDocs(collection(db, colName));
      trackFirestoreRead(colName, snap.size, "selfInspectionService.getAssignments.remote");
      const list = snap.docs.map(d => normalizeSelfInspectionAssignment(d.id, d.data() as Record<string, unknown>));
      const fetchTime = Date.now();
      assignmentsMemoryCache = { data: list, timestamp: fetchTime };
      try {
        localStorage.setItem("safety_guardians_self_assignments_cache", JSON.stringify(list));
        localStorage.setItem("safety_guardians_self_assignments_last_fetched", String(fetchTime));
      } catch (quotaErr) {
        console.warn("[SELF_ASSIGNMENTS_STORAGE_SAVE_WARN]", quotaErr);
      }
      return list;
    } catch (error) {
      console.error("[getAssignments Remote Error]", error);
      const stored = localStorage.getItem("safety_guardians_self_assignments_cache");
      if (stored) {
        try {
          return JSON.parse(stored) as SelfInspectionAssignment[];
        } catch (_) {}
      }
      return [];
    } finally {
      inFlightAssignmentsPromise = null;
    }
  })();

  return inFlightAssignmentsPromise;
}

export async function updateAssignmentStatus(
  assignmentId: string,
  status: 'active' | 'closed' | 'cancelled',
  currentUser: CurrentUser
): Promise<void> {
  const assignRef = doc(db, "self_inspection_assignments", assignmentId);
  const snap = await getDoc(assignRef);
  if (!snap.exists()) throw new Error("배포 건을 찾을 수 없습니다.");

  const before = normalizeSelfInspectionAssignment(snap.id, snap.data() as Record<string, unknown>);
  const after = { ...before, status };

  await updateDoc(assignRef, { status });

  await logSelfInspectionHistory({
    id: `hist_${Date.now()}_update_assign_status`,
    entityType: "assignment",
    entityId: assignmentId,
    action: "update_status",
    before,
    after,
    reason: `배포 상태 수동 변경: [${status}]`,
    changedAt: new Date().toISOString(),
    changedByUid: currentUser.id || "admin",
    changedByName: currentUser.name || "Admin"
  });

  invalidateSelfAssignmentsCache();
}

/**
 * 요청 타임아웃 래퍼
 */
export function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string
): Promise<T> {
  let timer: any;
  const timeoutPromise = new Promise<T>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(message || `요청 처리 시간이 초과되었습니다. (${timeoutMs / 1000}초)`));
    }, timeoutMs);
  });

  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * 로그인 계정의 Firebase Auth 인증 상태 및 Firestore user 프로필 상태 정밀 확인
 */
export async function ensureFirebaseAuthAndProfile(currentUser: CurrentUser): Promise<{
  authUid: string;
  email: string;
  provider: string;
}> {
  if (!auth.currentUser) {
    await ensureFirebaseAuth();
  }

  const fireUser = auth.currentUser;
  if (!fireUser) {
    throw new Error("로그인 계정의 클라우드 인증정보를 확인할 수 없습니다. 다시 로그인한 후 시도해 주세요.");
  }

  try {
    const uRef = doc(db, "users", fireUser.uid);
    const uSnap = await getDoc(uRef);
    if (uSnap.exists()) {
      const uData = uSnap.data();
      if (uData.isActive === false) {
        throw new Error("비활성화된 사용자 계정입니다. 관리자에게 문의해 주세요.");
      }
    }
  } catch (err: any) {
    if (err.message && err.message.includes("비활성화")) throw err;
    console.warn("User profile verification warning", err);
  }

  const provider = fireUser.providerData?.[0]?.providerId || (fireUser.isAnonymous ? "anonymous" : "password");

  return {
    authUid: fireUser.uid,
    email: fireUser.email || currentUser.email || currentUser.authEmail || "계정 미인증",
    provider
  };
}

/**
 * 5. 사업장 자체점검 일지 레코드 저장 (핵심 데이터 저장과 부가 작업 분리)
 */
export async function saveSelfInspectionRecordCore(
  record: SelfInspectionRecord,
  currentUser: CurrentUser
): Promise<void> {
  const timestamp = new Date().toISOString();
  const actorUid = currentUser.id || "admin";

  const cleanRecord = removeUndefinedDeep({
    ...record,
    serverRecordedAt: serverTimestamp(),
    updatedAt: timestamp,
    updatedByUid: actorUid
  });

  const recordRef = doc(db, "self_inspection_records", record.id);
  await setDoc(recordRef, cleanRecord, { merge: true });
}

export async function saveSelfInspectionRecord(
  record: SelfInspectionRecord,
  currentUser: CurrentUser
): Promise<{ success: boolean; syncWarning?: string }> {
  // 1. 핵심 점검 기록 저장 (20초 타임아웃 적용)
  await withTimeout(
    saveSelfInspectionRecordCore(record, currentUser),
    20000,
    "점검결과 저장 시간이 초과되었습니다. 다시 시도해 주세요."
  );

  let syncWarning: string | undefined = undefined;

  // 2. 개선조치 동기화 (20초 타임아웃 적용)
  if (record.status === "selfConfirmed" || record.status === "submitted" || record.status === "confirmed") {
    try {
      await withTimeout(
        syncCorrectiveActionsFromRecord(record, currentUser),
        20000,
        "개선조치 동기화 시간이 초과되었습니다."
      );
    } catch (error: any) {
      console.error("[Corrective Actions Sync Failed]", error);
      syncWarning = "점검결과는 저장되었으나 개선조치 동기화가 지연되었습니다. 관리자 화면에서 다시 확인할 수 있습니다.";
    }
  }

  // 3. 이력 감사 로그 저장 (10초 타임아웃 적용)
  try {
    const historyAction = 
      record.status === "submitted" ? "inspector_account_confirmed" :
      record.status === "confirmed" ? "general_manager_account_approved" :
      record.status === "returned" ? "general_manager_returned" : "save";

    await withTimeout(
      logSelfInspectionHistory({
        id: `hist_${Date.now()}_${record.id}`,
        entityType: "inspection",
        entityId: record.id,
        siteId: record.siteId,
        action: historyAction,
        actorUid: currentUser.authUid || auth.currentUser?.uid || currentUser.id,
        actorAccountId: currentUser.id,
        actorName: currentUser.name || currentUser.displayName || "User",
        actorPosition: currentUser.position || "담당자",
        actorRole: currentUser.selfInspectionApprovalRole || currentUser.role || "user",
        contentHash: record.signedContentHash || "",
        previousStatus: "draft",
        nextStatus: record.status,
        before: null,
        after: { id: record.id, status: record.status, complianceRate: record.complianceRate },
        reason: `사업장 자체점검 계정 기반 전자확인/결재: 상태 [${record.status}]`,
        changedAt: new Date().toISOString(),
        changedByUid: currentUser.id,
        changedByName: currentUser.name || "User"
      }),
      10000,
      "이력 기록 저장 시간이 초과되었습니다."
    );
  } catch (error) {
    console.warn("[History Trail Warning]", error);
  }

  invalidateSelfRecordsCache(record.siteId);
  invalidateSelfActionsCache(record.siteId);

  return { success: true, syncWarning };
}

export async function getInspectionRecords(forceRefresh: boolean = false): Promise<SelfInspectionRecord[]> {
  return fetchScopedInspectionRecords('all', undefined, forceRefresh);
}

export async function getInspectionRecordById(recordId: string, forceRefresh: boolean = false): Promise<SelfInspectionRecord | null> {
  if (!recordId) return null;
  const colName = "self_inspection_records";
  const now = Date.now();

  // 1. 단일 레코드 메모리 캐시 확인
  const single = singleRecordMemoryCache.get(recordId);
  if (!forceRefresh && single && (now - single.timestamp < SELF_INSPECTION_TTL_MS)) {
    trackCacheHit(colName, 1, `selfInspectionService.getInspectionRecordById.${recordId}.singleMemory`);
    return single.data;
  }

  // 2. 전체/사이트별 메모리 캐시에서 해당 레코드 탐색 (0-Read)
  if (!forceRefresh) {
    for (const cached of recordsMemoryCache.values()) {
      if (now - cached.timestamp < SELF_INSPECTION_TTL_MS) {
        const found = cached.data.find(r => r.id === recordId);
        if (found) {
          singleRecordMemoryCache.set(recordId, { data: found, timestamp: cached.timestamp });
          trackCacheHit(colName, 1, `selfInspectionService.getInspectionRecordById.${recordId}.parentMemory`);
          return found;
        }
      }
    }
  }

  // 3. In-flight Promise 동시 요청 중복제거
  if (inFlightSingleRecordMap.has(recordId)) {
    trackDedupedRequest(colName, `selfInspectionService.getInspectionRecordById.${recordId}.inFlight`);
    return inFlightSingleRecordMap.get(recordId)!;
  }

  const promise = (async () => {
    try {
      const docRef = doc(db, colName, recordId);
      const snap = await getDoc(docRef);
      trackFirestoreRead(colName, 1, `selfInspectionService.getInspectionRecordById.${recordId}.remote`);
      if (!snap.exists()) return null;
      const record = normalizeSelfInspectionRecord(snap.id, snap.data() as Record<string, unknown>);
      singleRecordMemoryCache.set(recordId, { data: record, timestamp: Date.now() });
      return record;
    } catch (error) {
      console.error(`[getInspectionRecordById ${recordId} Error]`, error);
      return null;
    } finally {
      inFlightSingleRecordMap.delete(recordId);
    }
  })();

  inFlightSingleRecordMap.set(recordId, promise);
  return promise;
}

export async function getInspectionRecordsForSite(siteId: string, forceRefresh: boolean = false): Promise<SelfInspectionRecord[]> {
  return fetchScopedInspectionRecords(`site_${siteId}`, siteId, forceRefresh);
}

async function fetchScopedInspectionRecords(scopeKey: string, siteId?: string, forceRefresh: boolean = false): Promise<SelfInspectionRecord[]> {
  const colName = "self_inspection_records";
  const now = Date.now();

  // 1. 메모리 캐시 확인 (0-Read)
  const mem = recordsMemoryCache.get(scopeKey);
  if (!forceRefresh && mem && (now - mem.timestamp < SELF_INSPECTION_TTL_MS)) {
    trackCacheHit(colName, mem.data.length, `selfInspectionService.getRecords.${scopeKey}.memory`);
    if (process.env.NODE_ENV !== 'production') {
      console.table({
        scopeKey,
        recordsSource: 'Memory Cache',
        readCount: 0,
        cacheAgeMs: now - mem.timestamp
      });
    }
    return mem.data;
  }

  // 2. Persistent LocalStorage 캐시 확인 (0-Read)
  if (!forceRefresh) {
    try {
      const lastFetchedStr = localStorage.getItem(`safety_guardians_self_records_${scopeKey}_last_fetched`);
      const lastFetched = lastFetchedStr ? parseInt(lastFetchedStr, 10) : 0;
      if (lastFetched > 0 && (now - lastFetched < SELF_INSPECTION_TTL_MS)) {
        const stored = localStorage.getItem(`safety_guardians_self_records_${scopeKey}_cache`);
        if (stored) {
          const parsed = JSON.parse(stored) as SelfInspectionRecord[];
          recordsMemoryCache.set(scopeKey, { data: parsed, timestamp: lastFetched });
          trackCacheHit(colName, parsed.length, `selfInspectionService.getRecords.${scopeKey}.persistent`);
          if (process.env.NODE_ENV !== 'production') {
            console.table({
              scopeKey,
              recordsSource: 'Persistent localStorage Cache',
              readCount: 0,
              cacheAgeMs: now - lastFetched
            });
          }
          return parsed;
        }
      }
    } catch (err) {
      console.warn("[SELF_RECORDS_CACHE_READ_WARN]", err);
    }
  }

  // 3. In-flight Promise 중복제거
  if (inFlightRecordsMap.has(scopeKey)) {
    trackDedupedRequest(colName, `selfInspectionService.getRecords.${scopeKey}.inFlight`);
    return inFlightRecordsMap.get(scopeKey)!;
  }

  const promise = (async () => {
    try {
      let snap;
      if (siteId) {
        const q = query(collection(db, colName), where("siteId", "==", siteId));
        snap = await getDocs(q);
      } else {
        snap = await getDocs(collection(db, colName));
      }

      trackFirestoreRead(colName, snap.size, `selfInspectionService.getRecords.${scopeKey}.remote`);
      const list = snap.docs.map(d => normalizeSelfInspectionRecord(d.id, d.data() as Record<string, unknown>));
      const fetchTime = Date.now();
      recordsMemoryCache.set(scopeKey, { data: list, timestamp: fetchTime });

      try {
        localStorage.setItem(`safety_guardians_self_records_${scopeKey}_cache`, JSON.stringify(list));
        localStorage.setItem(`safety_guardians_self_records_${scopeKey}_last_fetched`, String(fetchTime));
      } catch (quotaErr) {
        console.warn("[SELF_RECORDS_STORAGE_SAVE_WARN]", quotaErr);
      }

      if (process.env.NODE_ENV !== 'production') {
        console.table({
          scopeKey,
          recordsSource: 'Firestore Remote',
          readCount: snap.size,
          cacheAgeMs: 0
        });
      }

      return list;
    } catch (error) {
      console.error(`[getRecords ${scopeKey} Remote Error]`, error);
      const stored = localStorage.getItem(`safety_guardians_self_records_${scopeKey}_cache`);
      if (stored) {
        try {
          return JSON.parse(stored) as SelfInspectionRecord[];
        } catch (_) {}
      }
      return [];
    } finally {
      inFlightRecordsMap.delete(scopeKey);
    }
  })();

  inFlightRecordsMap.set(scopeKey, promise);
  return promise;
}

/**
 * 6. 개선조치(SelfInspectionAction) CRUD
 */
export async function getActions(forceRefresh: boolean = false): Promise<SelfInspectionAction[]> {
  return fetchScopedActions('all', undefined, forceRefresh);
}

export async function getActionsForSite(siteId: string, forceRefresh: boolean = false): Promise<SelfInspectionAction[]> {
  return fetchScopedActions(`site_${siteId}`, siteId, forceRefresh);
}

async function fetchScopedActions(scopeKey: string, siteId?: string, forceRefresh: boolean = false): Promise<SelfInspectionAction[]> {
  const colName = "self_inspection_actions";
  const now = Date.now();

  // 1. 메모리 캐시 확인 (0-Read)
  const mem = actionsMemoryCache.get(scopeKey);
  if (!forceRefresh && mem && (now - mem.timestamp < SELF_INSPECTION_TTL_MS)) {
    trackCacheHit(colName, mem.data.length, `selfInspectionService.getActions.${scopeKey}.memory`);
    if (process.env.NODE_ENV !== 'production') {
      console.table({
        scopeKey,
        actionsSource: 'Memory Cache',
        readCount: 0,
        cacheAgeMs: now - mem.timestamp
      });
    }
    return mem.data;
  }

  // 2. Persistent LocalStorage 캐시 확인 (0-Read)
  if (!forceRefresh) {
    try {
      const lastFetchedStr = localStorage.getItem(`safety_guardians_self_actions_${scopeKey}_last_fetched`);
      const lastFetched = lastFetchedStr ? parseInt(lastFetchedStr, 10) : 0;
      if (lastFetched > 0 && (now - lastFetched < SELF_INSPECTION_TTL_MS)) {
        const stored = localStorage.getItem(`safety_guardians_self_actions_${scopeKey}_cache`);
        if (stored) {
          const parsed = JSON.parse(stored) as SelfInspectionAction[];
          actionsMemoryCache.set(scopeKey, { data: parsed, timestamp: lastFetched });
          trackCacheHit(colName, parsed.length, `selfInspectionService.getActions.${scopeKey}.persistent`);
          if (process.env.NODE_ENV !== 'production') {
            console.table({
              scopeKey,
              actionsSource: 'Persistent localStorage Cache',
              readCount: 0,
              cacheAgeMs: now - lastFetched
            });
          }
          return parsed;
        }
      }
    } catch (err) {
      console.warn("[SELF_ACTIONS_CACHE_READ_WARN]", err);
    }
  }

  // 3. In-flight Promise 중복제거
  if (inFlightActionsMap.has(scopeKey)) {
    trackDedupedRequest(colName, `selfInspectionService.getActions.${scopeKey}.inFlight`);
    return inFlightActionsMap.get(scopeKey)!;
  }

  const promise = (async () => {
    try {
      let snap;
      if (siteId) {
        const q = query(collection(db, colName), where("siteId", "==", siteId));
        snap = await getDocs(q);
      } else {
        snap = await getDocs(collection(db, colName));
      }

      trackFirestoreRead(colName, snap.size, `selfInspectionService.getActions.${scopeKey}.remote`);
      const list = snap.docs.map(d => normalizeSelfInspectionAction(d.id, d.data() as Record<string, unknown>));
      const fetchTime = Date.now();
      actionsMemoryCache.set(scopeKey, { data: list, timestamp: fetchTime });

      try {
        localStorage.setItem(`safety_guardians_self_actions_${scopeKey}_cache`, JSON.stringify(list));
        localStorage.setItem(`safety_guardians_self_actions_${scopeKey}_last_fetched`, String(fetchTime));
      } catch (quotaErr) {
        console.warn("[SELF_ACTIONS_STORAGE_SAVE_WARN]", quotaErr);
      }

      if (process.env.NODE_ENV !== 'production') {
        console.table({
          scopeKey,
          actionsSource: 'Firestore Remote',
          readCount: snap.size,
          cacheAgeMs: 0
        });
      }

      return list;
    } catch (error) {
      console.error(`[getActions ${scopeKey} Remote Error]`, error);
      const stored = localStorage.getItem(`safety_guardians_self_actions_${scopeKey}_cache`);
      if (stored) {
        try {
          return JSON.parse(stored) as SelfInspectionAction[];
        } catch (_) {}
      }
      return [];
    } finally {
      inFlightActionsMap.delete(scopeKey);
    }
  })();

  inFlightActionsMap.set(scopeKey, promise);
  return promise;
}

export async function updateActionState(
  action: SelfInspectionAction,
  currentUser: CurrentUser
): Promise<void> {
  const timestamp = new Date().toISOString();
  const actorUid = currentUser.id || "admin";

  const updatedAction: SelfInspectionAction = {
    ...action,
    updatedAt: timestamp
  };

  await setDoc(doc(db, "self_inspection_actions", action.actionId), updatedAction);
  invalidateSelfActionsCache(action.siteId);

  await logSelfInspectionHistory({
    id: `hist_${Date.now()}_update_action`,
    entityType: "action",
    entityId: action.actionId,
    siteId: action.siteId,
    action: "update",
    before: null,
    after: { actionId: action.actionId, status: action.status },
    reason: `개선조치 상태 업데이트: 상태 [${action.status}]`,
    changedAt: timestamp,
    changedByUid: actorUid,
    changedByName: currentUser.name || "User"
  });
}

/**
 * 7. 자체점검 점검표 결과를 바탕으로 개선조치(SelfInspectionAction) 컬렉션 자동 생성/동기화 연계
 */
async function syncCorrectiveActionsFromRecord(
  record: SelfInspectionRecord,
  currentUser: CurrentUser
): Promise<void> {
  try {
    const timestamp = new Date().toISOString();
    const batch = writeBatch(db);

    // 1) 해당 점검기록에서 도출된 기존 액션 조회
    const q = query(
      collection(db, "self_inspection_actions"), 
      where("inspectionId", "==", record.id)
    );
    const existingSnap = await getDocs(q);
    const existingActionsMap = new Map<string, SelfInspectionAction>();
    existingSnap.docs.forEach(docSnap => {
      const act = normalizeSelfInspectionAction(docSnap.id, docSnap.data() as Record<string, unknown>);
      existingActionsMap.set(act.questionId, act);
    });

    // 2) 부적합("deficient") 답변들에 대해 액션 구성
    record.responses.forEach(resp => {
      if (resp.selectedAnswer === "deficient") {
        const existingAction = existingActionsMap.get(resp.questionId);

        // 이미 완료된 액션은 수정하지 않고 그대로 보존 (역사적 데이터 보전)
        if (existingAction && existingAction.status === "completed") {
          return;
        }

        // 새롭거나 미완료된 조치는 정보 동기화 업데이트 진행
        const actionId = existingAction?.actionId || `action_${record.id}_${resp.questionId}`;
        const newAction: SelfInspectionAction = {
          actionId,
          inspectionId: record.id,
          assignmentId: record.assignmentId,
          siteId: record.siteId,
          siteName: record.siteName,
          templateId: record.templateId,
          templateVersion: record.version,
          categoryName: resp.categoryName,
          questionId: resp.questionId,
          questionText: resp.questionText,
          riskLevel: resp.riskLevel,
          
          deficientDescription: resp.deficientDescription || "미흡 지적사항",
          location: resp.location || "공장 현장",
          beforePhotos: resp.photos || [],
          immediateAction: resp.immediateAction || "",
          correctiveActionPlan: resp.correctiveActionPlan || "",
          actionOwnerName: resp.actionOwnerName || currentUser.name || "",
          actionOwnerUid: resp.actionOwnerUid || currentUser.id || "",
          dueDate: resp.dueDate || record.inspectionDate, // 미입력 시 점검일로 폴백
          
          status: existingAction?.status || "open",
          createdAt: existingAction?.createdAt || timestamp,
          updatedAt: timestamp
        };

        batch.set(doc(db, "self_inspection_actions", actionId), newAction);
      } else {
        // 만약 예전엔 부적합이었으나 이번에 적합("normal" / "na")으로 고쳐진 경우, 미종결인 기존 액션은 제거(또는 종결)
        const existingAction = existingActionsMap.get(resp.questionId);
        if (existingAction && existingAction.status !== "completed") {
          batch.delete(doc(db, "self_inspection_actions", existingAction.actionId));
        }
      }
    });

    await batch.commit();
    invalidateSelfActionsCache(record.siteId);
    console.log("[syncCorrectiveActionsFromRecord] Batch sync complete.");
  } catch (error) {
    console.error("[syncCorrectiveActionsFromRecord failed]", error);
  }
}

/**
 * 8. 자체점검 감사 추적 이력(SelfInspectionHistory) 공통 기록
 */
export async function logSelfInspectionHistory(history: SelfInspectionHistory): Promise<void> {
  try {
    await setDoc(doc(db, "self_inspection_histories", history.id), history);
    invalidateSelfHistoriesCache();
  } catch (error) {
    console.warn("Failed to write self inspection history trail", error);
  }
}

export async function getHistories(forceRefresh: boolean = false): Promise<SelfInspectionHistory[]> {
  const colName = "self_inspection_histories";
  const now = Date.now();

  // 1. 메모리 캐시 확인 (0-Read)
  if (!forceRefresh && historiesMemoryCache && (now - historiesMemoryCache.timestamp < SELF_INSPECTION_TTL_MS)) {
    trackCacheHit(colName, historiesMemoryCache.data.length, "selfInspectionService.getHistories.memory");
    return historiesMemoryCache.data;
  }

  // 2. LocalStorage 캐시 확인
  if (!forceRefresh) {
    try {
      const lastFetchedStr = localStorage.getItem("safety_guardians_self_histories_last_fetched");
      const stored = localStorage.getItem("safety_guardians_self_histories_cache");
      if (lastFetchedStr && stored) {
        const lastFetched = parseInt(lastFetchedStr, 10);
        if (now - lastFetched < SELF_INSPECTION_TTL_MS) {
          const parsed = JSON.parse(stored) as SelfInspectionHistory[];
          historiesMemoryCache = { data: parsed, timestamp: lastFetched };
          trackCacheHit(colName, parsed.length, "selfInspectionService.getHistories.persistent");
          return parsed;
        }
      }
    } catch (err) {
      console.warn("[SELF_HISTORIES_CACHE_READ_WARN]", err);
    }
  }

  // 3. In-flight Promise 동시 요청 중복제거
  if (inFlightHistoriesPromise) {
    trackDedupedRequest(colName, "selfInspectionService.getHistories.inFlight");
    return inFlightHistoriesPromise;
  }

  inFlightHistoriesPromise = (async () => {
    try {
      const snap = await getDocs(collection(db, colName));
      trackFirestoreRead(colName, snap.size, "selfInspectionService.getHistories.remote");
      const list = snap.docs.map(d => d.data() as SelfInspectionHistory);
      const fetchTime = Date.now();
      historiesMemoryCache = { data: list, timestamp: fetchTime };

      try {
        localStorage.setItem("safety_guardians_self_histories_cache", JSON.stringify(list));
        localStorage.setItem("safety_guardians_self_histories_last_fetched", String(fetchTime));
      } catch (quotaErr) {
        console.warn("[SELF_HISTORIES_STORAGE_SAVE_WARN]", quotaErr);
      }

      return list;
    } catch (error) {
      console.error("[getHistories Remote Error]", error);
      const stored = localStorage.getItem("safety_guardians_self_histories_cache");
      if (stored) {
        try {
          return JSON.parse(stored) as SelfInspectionHistory[];
        } catch (_) {}
      }
      return [];
    } finally {
      inFlightHistoriesPromise = null;
    }
  })();

  return inFlightHistoriesPromise;
}

/**
 * 9. 서명 이미지 검증, Blob 변환 및 Firebase Storage 업로드
 */

/**
 * Base64 Data URL 이미지 형식 검증
 */
export function isValidSignatureDataUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  return /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\r\n]+$/.test(value.trim());
}

/**
 * 원격 이미지 URL (http / https) 검증
 */
export function isValidRemoteImageUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * Base64 Data URL을 Blob 객체로 변환
 */
export function signatureDataUrlToBlob(dataUrl: string): Blob {
  if (!isValidSignatureDataUrl(dataUrl)) {
    throw new Error("유효하지 않은 전자서명 이미지입니다. 다시 서명해 주세요.");
  }

  const [metadata, encodedData] = dataUrl.split(",");
  const mimeMatch = metadata.match(/^data:(image\/[^;]+);base64$/);

  if (!mimeMatch || !encodedData) {
    throw new Error("전자서명 이미지 형식을 해석할 수 없습니다.");
  }

  const mimeType = mimeMatch[1];
  const binary = atob(encodedData);
  const bytes = new Uint8Array(binary.length);

  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }

  return new Blob([bytes], { type: mimeType });
}

export async function uploadSignatureToStorage(
  recordId: string,
  siteId: string,
  signerType: "inspector" | "general_manager",
  base64DataUrl: string
): Promise<string> {
  if (!base64DataUrl) {
    throw new Error("서명 이미지 데이터가 존재하지 않습니다.");
  }

  // 1. 이미 원격 업로드된 정상 http/https URL인 경우 재업로드 없이 반환
  if (isValidRemoteImageUrl(base64DataUrl)) {
    return base64DataUrl;
  }

  // 2. Base64 Data URL 형식이 유효한지 사전에 검증
  if (!isValidSignatureDataUrl(base64DataUrl)) {
    throw new Error("서명 이미지 데이터가 올바르지 않습니다. 서명을 지운 후 다시 작성해 주세요.");
  }

  try {
    const blob = signatureDataUrlToBlob(base64DataUrl);
    const storageRef = ref(
      storage,
      `self-inspections/signatures/${siteId}/${recordId}/${signerType}_signature.png`
    );

    await uploadBytes(storageRef, blob, {
      contentType: blob.type || "image/png",
      customMetadata: {
        recordId,
        siteId,
        signerType
      }
    });

    const downloadUrl = await getDownloadURL(storageRef);
    return downloadUrl;
  } catch (error: any) {
    console.error(`[uploadSignatureToStorage error] (${signerType})`, error);
    if (error.code === 'storage/unauthorized') {
      throw new Error("서명 이미지를 저장할 권한이 없습니다. 로그인 계정의 사업장 권한을 확인해 주세요.");
    } else if (error.code === 'storage/object-not-found') {
      throw new Error("저장된 서명 이미지를 찾을 수 없습니다. 다시 서명해 주세요.");
    } else if (error.code === 'storage/quota-exceeded') {
      throw new Error("Firebase Storage 사용한도를 확인해 주세요.");
    } else if (error.message && (error.message.includes("유효하지 않은") || error.message.includes("올바르지") || error.message.includes("전자서명"))) {
      throw error;
    } else {
      throw new Error("서명 이미지를 클라우드에 저장하지 못했습니다. 네트워크 연결을 확인한 뒤 다시 시도해 주세요.");
    }
  }
}

/**
 * Web Crypto API 기반 64자리 SHA-256 전자서명 무결성 해시 계산
 */
export function canonicalizeSelfInspectionForHash(record: Partial<SelfInspectionRecord>) {
  const responses = (record.responses || []).slice().sort((a, b) => 
    (a.questionId || "").localeCompare(b.questionId || "")
  ).map(r => ({
    questionId: r.questionId || "",
    categoryId: r.categoryId || "",
    questionText: r.questionText || "",
    selectedAnswer: r.selectedAnswer || null,
    deficientDescription: r.deficientDescription || "",
    location: r.location || "",
    immediateAction: r.immediateAction || "",
    correctiveActionPlan: r.correctiveActionPlan || "",
    actionOwnerName: r.actionOwnerName || "",
    dueDate: r.dueDate || "",
    naReason: r.naReason || "",
    remarks: r.remarks || ""
  }));

  return {
    recordId: record.id || "",
    templateId: record.templateId || "",
    templateVersionId: record.templateVersionId || "",
    assignmentId: record.assignmentId || null,
    siteId: record.siteId || "",
    siteName: record.siteName || "",
    inspectionDate: record.inspectionDate || "",
    inspectionLocation: record.inspectionLocation || "",
    inspectorUid: record.inspectorUid || "",
    responses,
    normalCount: record.normalCount ?? 0,
    deficientCount: record.deficientCount ?? 0,
    naCount: record.naCount ?? 0,
    complianceRate: record.complianceRate ?? 0,
    criticalDeficiencyCount: record.criticalDeficiencyCount ?? 0
  };
}

export async function calculateSelfInspectionContentHash(record: Partial<SelfInspectionRecord>): Promise<string> {
  try {
    const canonicalData = canonicalizeSelfInspectionForHash(record);
    const jsonString = JSON.stringify(canonicalData);
    const encoded = new TextEncoder().encode(jsonString);
    const hashBuffer = await crypto.subtle.digest("SHA-256", encoded);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    const hashHex = hashArray.map(b => b.toString(16).padStart(2, "0")).join("").toUpperCase();
    return hashHex;
  } catch (error) {
    console.error("[SHA-256 Hash Calculation Error]", error);
    return calculateRecordHash(record);
  }
}

/**
 * 10. 데이터 위변조 탐지용 결정론적 해시 계산 (레거시)
 */
export function calculateRecordHash(record: Partial<SelfInspectionRecord>): string {
  if (!record || !record.responses) return "";
  
  // 상태 및 핵심 답변 데이터 직렬화
  const serialized = record.responses.map(r => 
    `${r.questionId}:${r.selectedAnswer || ""}:${r.deficientDescription || ""}:${r.immediateAction || ""}`
  ).join("|");

  let h1 = 0x811c9dc5;
  for (let i = 0; i < serialized.length; i++) {
    h1 ^= serialized.charCodeAt(i);
    h1 += (h1 << 1) + (h1 << 4) + (h1 << 7) + (h1 << 8) + (h1 << 24);
  }
  
  let h2 = 5381;
  for (let i = 0; i < serialized.length; i++) {
    h2 = (h2 * 33) ^ serialized.charCodeAt(i);
  }
  
  return ((h1 >>> 0).toString(16) + (h2 >>> 0).toString(16)).toUpperCase();
}
