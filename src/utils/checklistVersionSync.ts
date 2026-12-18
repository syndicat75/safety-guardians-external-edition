/**
 * @file checklistVersionSync.ts
 * @description 안전점검표 체크리스트 템플릿의 분기별 버전 정보(ChecklistVersion) 및 문항 변경 이력(ChecklistItemHistory)의
 *             클라우드 동기화와 로컬 영속화 관리 비즈니스 로직을 취급하는 유틸리티 모듈입니다.
 */

import { doc, getDocs, setDoc, deleteDoc, collection, Firestore } from 'firebase/firestore';
import { runWithTimeout, isQuotaExceededError } from './firebase';
import { ChecklistVersion, ChecklistItemHistory, ChecklistItem } from '../types';
import { INITIAL_CHECKLIST } from '../data/initialChecklist';
import { logFunctionCall, logEvent } from './logger';

const VERSIONS_COLLECTION = 'checklist_versions';
const HISTORY_COLLECTION = 'checklist_item_history';

/**
 * 로컬 브라우저 저장소(LocalStorage)에서 모든 체크리스트 버전 정보를 로드합니다.
 * 만약 비어 있는 경우 디폴트 기본 버전(v1.0)을 자동 주입 기입합니다.
 * 
 * @returns {ChecklistVersion[]} 영속화된 체크리스트 버전 목록 배열
 */
export function getSavedVersions(): ChecklistVersion[] {
  logFunctionCall('checklistVersionSync.getSavedVersions');
  const stored = localStorage.getItem('safety_guardians_checklist_versions');
  if (stored) {
    try {
      return JSON.parse(stored) as ChecklistVersion[];
    } catch (e) {
      console.error('Failed to parse checklist versions from localStorage:', e);
    }
  }

  // 기본 최초 버전(v1.0) 자동 빌드 수립
  const defaultVersions: ChecklistVersion[] = [
    {
      id: 'VER_2026_Q2_V1',
      name: '2026년 2분기 정기 점검표 기본본',
      quarter: '2026년 2분기',
      version: 'v1.0',
      isActive: true,
      description: '2026년 2분기 실무 운영을 위한 안전보건 목표 성과 분석 및 위험 통제 표준 점검표 마스터 버전입니다.',
      createdAt: new Date().toISOString(),
      createdBy: 'admin',
      updatedAt: new Date().toISOString(),
      updatedBy: 'admin'
    }
  ];
  localStorage.setItem('safety_guardians_checklist_versions', JSON.stringify(defaultVersions));
  return defaultVersions;
}

/**
 * 변경된 체크리스트 버전 목록을 로컬 브라우저 저장소에 영속화 보존합니다.
 * 
 * @param {ChecklistVersion[]} list - 영속화할 전체 버전 목록
 * @returns {void}
 */
export function saveVersions(list: ChecklistVersion[]): void {
  logFunctionCall('checklistVersionSync.saveVersions', { count: list.length });
  try {
    localStorage.setItem('safety_guardians_checklist_versions', JSON.stringify(list));
  } catch (e) {
    console.error('Failed to save checklist versions to localStorage:', e);
  }
}

/**
 * 원격 Cloud Firestore 로부터 모든 체크리스트 버전 목록을 로드하여 로컬 캐시를 대조 동기화합니다.
 * 
 * @param {Firestore} db - Firestore 데이터베이스 커넥션 인스턴스
 * @returns {Promise<ChecklistVersion[]>} 동기화 완료된 전체 버전 목록
 */
export async function syncVersionsFromRemote(db: Firestore): Promise<ChecklistVersion[]> {
  logFunctionCall('checklistVersionSync.syncVersionsFromRemote');
  try {
    const colRef = collection(db, VERSIONS_COLLECTION);
    const snap = await runWithTimeout(getDocs(colRef), 2500);
    
    const remoteList: ChecklistVersion[] = [];
    snap.forEach((docSnap) => {
      remoteList.push(docSnap.data() as ChecklistVersion);
    });
    
    if (remoteList.length > 0) {
      saveVersions(remoteList);
    }
    logEvent('VERSION_SYNC', `Successfully synchronized ${remoteList.length} checklist versions from Cloud Firestore.`);
    return remoteList.length > 0 ? remoteList : getSavedVersions();
  } catch (error) {
    if (isQuotaExceededError(error)) {
      console.warn('Firestore quota exceeded during syncVersionsFromRemote. Fallback to local cache.');
    } else {
      console.error('Failed to sync checklist versions from remote Firestore:', error);
    }
    return getSavedVersions();
  }
}

/**
 * 특정 체크리스트 버전 정의서를 원격 Cloud Firestore 및 로컬 캐시에 영속화 저장합니다.
 * 
 * @param {Firestore} db - Firestore 데이터베이스 커넥션 인스턴스
 * @param {ChecklistVersion} version - 저장할 체크리스트 버전 데이터 객체
 * @returns {Promise<void>}
 */
export async function saveVersionToRemote(db: Firestore, version: ChecklistVersion): Promise<void> {
  logFunctionCall('checklistVersionSync.saveVersionToRemote', { id: version.id, versionNo: version.version });
  
  // 1. 로컬 캐시 즉시 업데이트
  const localList = getSavedVersions();
  const idx = localList.findIndex(v => v.id === version.id);
  
  if (idx > -1) {
    localList[idx] = version;
  } else {
    localList.push(version);
  }
  saveVersions(localList);

  // 2. 원격 Firestore 기입 시도
  try {
    const docRef = doc(db, VERSIONS_COLLECTION, version.id);
    await runWithTimeout(setDoc(docRef, version), 2000);
    logEvent('VERSION_SAVE', `Successfully uploaded version ${version.id} (${version.version}) to Cloud Firestore.`);
  } catch (error) {
    if (isQuotaExceededError(error)) {
      console.warn(`Firestore quota limit exceeded during saving checklist version ${version.id}. Kept locally.`);
    } else {
      console.error(`Failed to save version ${version.id} to remote Firestore:`, error);
    }
  }
}

/**
 * 로컬 및 원격에서 체크리스트 버전 변경 감사 로그(ChecklistItemHistory) 목록을 관리합니다.
 * 
 * @returns {ChecklistItemHistory[]} 로컬 영속화 변경 이력 로그 배열
 */
export function getSavedItemHistory(): ChecklistItemHistory[] {
  logFunctionCall('checklistVersionSync.getSavedItemHistory');
  const stored = localStorage.getItem('safety_guardians_checklist_item_history');
  if (stored) {
    try {
      return JSON.parse(stored) as ChecklistItemHistory[];
    } catch (e) {
      console.error('Failed to parse checklist item history from localStorage:', e);
    }
  }
  return [];
}

/**
 * 새로운 문항 변경 감사 이력(History)을 영속 기록하고 원격에 송출합니다.
 * 
 * @param {Firestore} db - Firestore 데이터베이스 커넥션 인스턴스
 * @param {ChecklistItemHistory} history - 생성할 감사 이력 객체
 * @returns {Promise<void>}
 */
export async function recordHistoryToRemote(db: Firestore, history: ChecklistItemHistory): Promise<void> {
  logFunctionCall('checklistVersionSync.recordHistoryToRemote', { action: history.action, itemId: history.itemId });
  
  // 1. 로컬 보관 업데이트
  const localLogs = getSavedItemHistory();
  localLogs.push(history);
  try {
    localStorage.setItem('safety_guardians_checklist_item_history', JSON.stringify(localLogs));
  } catch (e) {
    console.error(e);
  }

  // 2. 원격 기입
  try {
    const docRef = doc(db, HISTORY_COLLECTION, history.id);
    await runWithTimeout(setDoc(docRef, history), 2000);
    logEvent('AUDIT_LOG_SAVE', `Logged audit event ${history.action} on itemId ${history.itemId}`);
  } catch (error) {
    console.error('Failed to log audit event to Firestore:', error);
  }
}

/**
 * 특정 버전에 연결된 활성 점검 항목(ChecklistItem) 일람을 로드합니다.
 * 만약 별도의 사용자 설정 커스텀 항목 템플릿이 로컬 스토리지에 있으면 이를 복제 대입하고,
 * 비어 있다면 INITIAL_CHECKLIST 데이터를 참조하여 최초 가동 보장합니다.
 * 
 * @param {string} versionId - 대상 체크리스트 버전 고유 ID
 * @returns {ChecklistItem[]} 해당 버전에 귀속되는 복사본 체크리스트 문항 일람
 */
export function getChecklistItemsForVersion(versionId: string): ChecklistItem[] {
  logFunctionCall('checklistVersionSync.getChecklistItemsForVersion', { versionId });
  const key = `safety_guardians_items_for_${versionId}`;
  const stored = localStorage.getItem(key);
  if (stored) {
    try {
      return JSON.parse(stored) as ChecklistItem[];
    } catch (e) {
      console.error('Failed to parse checklist items for version:', versionId, e);
    }
  }

  // 디폴트 마스터 복제본 주입 후 기입 보장
  const defaultItems = JSON.parse(JSON.stringify(INITIAL_CHECKLIST)) as ChecklistItem[];
  localStorage.setItem(key, JSON.stringify(defaultItems));
  return defaultItems;
}

/**
 * 특정 버전에 할당된 세부 점검 항목들을 수정 저장 처리합니다.
 * 
 * @param {string} versionId - 대상 체크리스트 버전 고유 ID
 * @param {ChecklistItem[]} items - 동적 수정 완료된 전체 점검 항목 리스트
 * @returns {void}
 */
export function saveChecklistItemsForVersion(versionId: string, items: ChecklistItem[]): void {
  logFunctionCall('checklistVersionSync.saveChecklistItemsForVersion', { versionId, itemsCount: items.length });
  const key = `safety_guardians_items_for_${versionId}`;
  localStorage.setItem(key, JSON.stringify(items));
}
