/**
 * @file FirebaseProvider.tsx
 * @description Provides global React context for Firebase Authentication and Firestore synchronization.
 *             Ensures that local mock data and inspection records are synchronized with Cloud Firestore 
 *             conforming to zero-trust requirements. Includes connection validation check on boot.
 */

import React, { createContext, useContext, useState, useEffect } from 'react';
import { 
  User, 
  signInWithPopup, 
  signInWithRedirect,
  getRedirectResult,
  GoogleAuthProvider, 
  signOut, 
  onAuthStateChanged,
  signInAnonymously
} from 'firebase/auth';
import { 
  collection, 
  doc, 
  getDocFromServer, 
  setDoc, 
  deleteDoc
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType, runWithTimeout, isQuotaExceededError } from '../utils/firebase';
import { isQuotaCurrentlyExceeded, setQuotaExceeded, clearQuotaExceeded, getQuotaState } from '../utils/quotaManager';
import { trackFirestoreWrite, trackDedupedRequest } from '../utils/firestoreUsageTracker';
import { logFunctionCall, logEvent } from '../utils/logger';
import { InspectionRecord } from '../types';
import { APP_CONFIG } from '../config';
import { loadFullRecordFromIndexedDB } from '../utils/inspectionDraftStorage';

/**
 * Checks if a given inspection record contains complete, non-lightweight data.
 */
function isFullInspectionRecord(record: any): boolean {
  if (!record) return false;
  if (record.isLightweight === true || record.hasFullData === false) return false;
  const itemsCount = Array.isArray(record.items) ? record.items.length : 0;
  const snapshotCount = Array.isArray(record.checklistSnapshot) ? record.checklistSnapshot.length : 0;
  const answersCount = record.answers ? Object.keys(record.answers).length : 0;
  return itemsCount > 0 || snapshotCount > 0 || answersCount > 0;
}

/**
 * Asserts that an inspection record is fully complete, throwing an error if it is not.
 */
function assertFullInspectionRecord(record: any) {
  if (!isFullInspectionRecord(record)) {
    throw new Error(`[SYNC_BLOCKED_LIGHTWEIGHT_RECORD] Record ${record?.id || 'unknown'} is lightweight or does not have full data.`);
  }
}

/**
 * Sanitizes the inspection payload for Firestore by stripping undefined values and large base64 image data.
 */
export function sanitizeInspectionForFirestore(record: any): any {
  if (!record) return record;
  const cleaned = JSON.parse(JSON.stringify(record));

  function strip(value: any, parentKey?: string): any {
    if (Array.isArray(value)) {
      return value.map(item => strip(item, parentKey));
    }

    if (value && typeof value === 'object') {
      const result: any = {};

      for (const [key, val] of Object.entries(value)) {
        // 전자서명 관련 데이터(signatures 필드 및 signatureImage/signatureDataUrl 등)는 절대 제거하지 않음
        const isSignatureContext = 
          parentKey === 'signatures' || 
          key === 'signatures' || 
          key === 'approvalSignatures' ||
          key === 'signatureData' ||
          key.includes('signature') || 
          key.includes('Signature');

        if (!isSignatureContext) {
          if (
            key === 'dataUrl' ||
            key === 'base64' ||
            key === 'imageData' ||
            key === 'blob' ||
            key === 'file' ||
            key === 'rawImage' ||
            key === 'canvasData' ||
            key === 'base64Image' ||
            key === 'preview' ||
            key === 'localPreview'
          ) {
            continue;
          }

          if (typeof val === 'string' && (val.startsWith('data:image/') || val.startsWith('blob:'))) {
            continue;
          }
        }

        result[key] = strip(val, key);
      }

      return result;
    }

    return value;
  }

  const finalized = strip(cleaned);
  
  // 추가 안전장치: 전송 객체의 전체 용량 추정 및 1MB에 극도로 가까우면 원천 경보 로그
  const recordSize = new Blob([JSON.stringify(finalized)]).size;
  if (recordSize > 800 * 1024) {
    console.error('[CRITICAL_SANITY_ALERT] Sanitized inspection record size exceeds 800KB!', recordSize);
  }
  
  return finalized;
}

interface FirebaseContextType {
  user: User | null;
  authReady: boolean;
  isOnline: boolean;
  isQuotaExceeded: boolean;
  setIsQuotaExceeded: (val: boolean) => void;
  authError: Error | null;
  clearAuthError: () => void;
  signInWithGoogle: () => Promise<User>;
  ensureCloudAuth: () => Promise<void>;
  signOutUser: () => Promise<void>;
  syncLocalToFirestore: (records: InspectionRecord[]) => Promise<void>;
}

const FirebaseContext = createContext<FirebaseContextType | undefined>(undefined);

/**
 * Hook to access the Firebase Auth context inside React components.
 * 
 * @returns {FirebaseContextType} Checked firebase context payload
 */
export function useFirebase() {
  const context = useContext(FirebaseContext);
  if (!context) {
    throw new Error('useFirebase must be used within a FirebaseProvider');
  }
  return context;
}

export default function FirebaseProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isOnline, setIsOnline] = useState(true);
  const [isQuotaExceeded, setIsQuotaExceededState] = useState(() => {
    return isQuotaCurrentlyExceeded();
  });
  const [authError, setAuthError] = useState<Error | null>(null);

  const setIsQuotaExceeded = (val: boolean) => {
    setIsQuotaExceededState(val);
    if (val) {
      const existing = getQuotaState();
      if (!existing?.exceeded) {
        setQuotaExceeded('unknown');
      }
    } else {
      clearQuotaExceeded();
    }
  };

  /**
   * Clears the current authentication error.
   */
  const clearAuthError = () => {
    logFunctionCall('clearAuthError');
    setAuthError(null);
  };

  /**
   * Performs the critical connection validation check on initial boot as defined in the rules.
   * Optimized to run non-blocking with a 2-second timeout and sessionStorage caching.
   */
  useEffect(() => {
    logEvent('FIREBASE', 'Checking cached/fresh connection status on boot');
    async function testConnection() {
      // 1. Quota Check
      if (isQuotaCurrentlyExceeded()) {
        logEvent('FIREBASE', 'Bypassing boot connection validation due to active Firestore quota limitation.');
        setIsOnline(false);
        return;
      }

      // 2. SessionStorage Cache Check (Cache for 5 minutes)
      const lastOk = sessionStorage.getItem('firebase_conn_last_ok');
      if (lastOk) {
        const diff = Date.now() - parseInt(lastOk, 10);
        if (diff < 300000) { // 5 minutes
          logEvent('FIREBASE', 'Using cached online connection status from sessionStorage');
          setIsOnline(true);
          return;
        }
      }

      // 3. Connection Check with 5-second timeout
      try {
        const testPromise = getDocFromServer(doc(db, 'test', 'connection'));
        const timeoutPromise = new Promise((_, reject) => 
          setTimeout(() => reject(new Error('Firebase connection check timeout (5s)')), 5000)
        );

        await Promise.race([testPromise, timeoutPromise]);
        
        logEvent('FIREBASE', 'Firestore connection validated - Online');
        setIsOnline(true);
        sessionStorage.setItem('firebase_conn_last_ok', Date.now().toString());
      } catch (error: any) {
        logEvent('FIREBASE', `Firestore connection validation result: ${error?.message || 'failed'}`);
        if (isQuotaExceededError(error)) {
          logEvent('FIREBASE', 'Firestore quota exceeded during boot connection validation');
          setIsQuotaExceeded(true);
          setIsOnline(false);
        } else {
          if (error instanceof Error && error.message.includes('the client is offline')) {
            console.warn("Firestore client is operating offline. Using persistent offline local storage.");
          } else {
            console.warn("Firestore connection check failed or timed out. Using persistent offline local storage.", error);
          }
          setIsOnline(false);
        }
      }
    }
    testConnection();
  }, []);

  useEffect(() => {
    async function completeRedirectSignIn() {
      try {
        const result = await getRedirectResult(auth);
        if (result?.user) {
          logEvent('AUTH', `Google redirect sign-in completed as: ${result.user.email || result.user.uid}`);
        }
      } catch (error) {
        console.error('Failed to complete Google redirect sign-in:', error);
        setAuthError(error instanceof Error ? error : new Error(String(error)));
      }
    }
    completeRedirectSignIn();
  }, []);

  /**
   * Listen for Auth status changes.
   * Silenced anonymous baseline login to prevent accounts:signUp 400 errors.
   */
  useEffect(() => {
    logFunctionCall('onAuthStateChangedListener');
    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);
      if (currentUser) {
        const identifier = currentUser.email || `User (${currentUser.uid})`;
        logEvent('AUTH', `Signed in/Established session as: ${identifier}`);
      } else {
        logEvent('AUTH', 'Signed out from Firebase Auth');
      }
    });
    return () => unsubscribe();
  }, []);

  /**
   * Signs in the user via popup using Google Auth.
   */
  const signInWithGoogle = async (): Promise<User> => {
    logFunctionCall('signInWithGoogle');
    setAuthError(null);

    if (window.self !== window.top) {
      logEvent('AUTH', 'Google auth blocked: running inside an iframe.');
      throw new Error("GOOGLE_REAUTH_REQUIRES_TOP_LEVEL");
    }

    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({
      prompt: 'select_account'
    });

    try {
      const result = await signInWithPopup(auth, provider);
      logEvent('AUTH', `Successfully authenticated with Google popup as: ${result.user.email}`);
      return result.user;
    } catch (error: any) {
      console.error('Failed to sign in with Google Popup:', error);
      setAuthError(error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  };

  const ensureCloudAuth = async () => {
    logFunctionCall('ensureCloudAuth');
    if (auth.currentUser) return;

    try {
      logEvent('FIREBASE', 'No active authenticated user. Establishing anonymous cloud connection for transaction security...');
      await runWithTimeout(signInAnonymously(auth), 5000);
      logEvent('FIREBASE', `Anonymous Auth successfully established. UID: ${auth.currentUser?.uid}`);
    } catch (e: any) {
      console.warn('Failed to establish anonymous Firebase Auth connection. Bypassing anonymous auth for manual login:', e);
      const errCode = e?.code || '';
      const errMsg = e?.message || '';
      if (errCode === 'auth/admin-restricted-operation' || errMsg.includes('admin-restricted-operation')) {
        logEvent('FIREBASE', 'Anonymous signup is restricted. Proceeding to manual email/password login.');
        return;
      }
      logEvent('FIREBASE', `Bypassing anonymous authentication helper: ${errMsg || e}`);
    }
  };

  /**
   * Cleanly signs the user out of the platform.
   */
  const signOutUser = async () => {
    logFunctionCall('signOutUser');
    try {
      await signOut(auth);
      setAuthError(null);
    } catch (error) {
      console.error('Failed to sign out:', error);
    }
  };

  /**
   * Synchronizes local storage checklist records up to Firestore if authenticated.
   * 
   * @param {InspectionRecord[]} records - Local database inspections.
   */
  const syncLocalToFirestore = async (records: InspectionRecord[]) => {
    logFunctionCall('syncLocalToFirestore', { recordCount: records.length });
    if (!auth.currentUser) {
      try {
        await ensureCloudAuth();
      } catch (e) {
        console.warn('Could not authenticate for remote synchronization, skipping cloud upload:', e);
        return;
      }
    }

    const localStored = localStorage.getItem(APP_CONFIG.STORAGE_KEYS.INPECTIONS);
    let currentLocalList: InspectionRecord[] = [];
    if (localStored) {
      try {
        currentLocalList = JSON.parse(localStored);
      } catch (e) {
        console.error('Failed to parse local inspections before sync updates:', e);
      }
    }

    for (const record of records) {
      const recordPath = `inspections/${record.id}`;
      try {
        let fullRecord = record;
        // If the record from localStorage is lightweight or doesn't have full data, hydrate from IndexedDB
        if (record.isLightweight || !isFullInspectionRecord(record)) {
          console.log(`[SYNC] Record ${record.id} is lightweight. Hydrating from IndexedDB...`);
          const hydrated = await loadFullRecordFromIndexedDB(record.id);
          if (hydrated) {
            fullRecord = hydrated;
          }
        }

        // Block sync if there are no valid checklist details
        if (!isFullInspectionRecord(fullRecord)) {
          console.warn('[SYNC_BLOCKED_LIGHTWEIGHT_RECORD]', record.id, 'No valid full data found to sync.');
          continue;
        }

        // Assert full data integrity check
        assertFullInspectionRecord(fullRecord);

        // Sanitize the record to clear undefined values and remove heavy base64 strings
        const recordToUpload = sanitizeInspectionForFirestore({
          ...fullRecord,
          isSynced: true,
          hasFullData: true,
          isLightweight: false,
        });

        console.log(`[SAVE_VERIFY] Syncing full record to Firestore: ${record.id}`, {
          itemsLength: recordToUpload.items?.length,
          snapshotLength: recordToUpload.checklistSnapshot?.length,
          answersLength: Object.keys(recordToUpload.answers || {}).length,
          completedCount: recordToUpload.completedCount
        });

        // Safe setDoc wrapping with timeout and error handler
        await runWithTimeout(setDoc(doc(db, 'inspections', record.id), recordToUpload), 2000);
        trackFirestoreWrite('inspections', 1, 'FirebaseProvider.syncLocalToFirestore');
        
        // Update isSynced to true locally in the lightweight list
        const idx = currentLocalList.findIndex(r => r.id === record.id);
        if (idx !== -1) {
          currentLocalList[idx] = {
            ...currentLocalList[idx],
            isSynced: true
          };
        }
        logEvent('FIREBASE', `Successfully uploaded and marked as synced: ${record.id}`);
      } catch (error: any) {
        const errStr = String(error);
        const isQuotaError = isQuotaExceededError(error);
        
        if (isQuotaError) {
          logEvent('SYNC_UPLOAD_QUOTA_BYPASS', `Firestore quota limit exceeded during upload of ${record.id}, bypassed gracefully to local-only.`);
          setQuotaExceeded('write', error);
          setIsQuotaExceeded(true);
          break; // Break the loop to avoid repetitively warning on subsequent records
        } else {
          try {
            handleFirestoreError(error, OperationType.WRITE, recordPath);
          } catch (handlerErr) {
            console.error('Handled sync error:', handlerErr);
          }
        }
      }
    }

    // Save back to local storage so the updated isSynced flags are persisted
    if (currentLocalList.length > 0) {
      localStorage.setItem(APP_CONFIG.STORAGE_KEYS.INPECTIONS, JSON.stringify(currentLocalList));
    }
    logEvent('SYNC', 'Checked local records synchronization status.');
  };

  return (
    <FirebaseContext.Provider value={{
      user,
      authReady,
      isOnline,
      isQuotaExceeded,
      setIsQuotaExceeded,
      authError,
      clearAuthError,
      signInWithGoogle,
      ensureCloudAuth,
      signOutUser,
      syncLocalToFirestore
    }}>
      {children}
    </FirebaseContext.Provider>
  );
}
