/**
 * @file driveUtils.js
 * @description Google Drive API 연동에 사용되는 인증, 폴더 정규화, 사전조회, 계정 조회, 공유 드라이브 호환 폴더 생성,
 *             안전 응답 파싱 및 타임아웃 적용 공통 유틸리티 모듈입니다.
 *             Node.js ESM 환경에서 상대 경로 모듈 로딩(.js 확장자)을 지원하기 위해 순수 JavaScript로 작성되었습니다.
 */

/**
 * 이메일 주소를 안전하게 마스킹 처리합니다.
 * 예: "sa***@example.com"
 */
export function maskEmail(email) {
  if (!email || typeof email !== 'string') return 'unknown';
  const trimmed = email.trim();
  const atIndex = trimmed.indexOf('@');
  if (atIndex <= 0) return '***';

  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex);

  if (local.length <= 2) {
    return `${local}***${domain}`;
  }
  return `${local.slice(0, 2)}***${domain}`;
}

/**
 * GOOGLE_DRIVE_ROOT_FOLDER_ID 환경변수 또는 전달된 폴더 ID 문자열을 정규화합니다.
 */
export function normalizeGoogleDriveFolderId(rawValue) {
  const value = String(rawValue || '')
    .trim()
    .replace(/^["']|["']$/g, '');

  const folderUrlMatch = value.match(/\/folders\/([A-Za-z0-9_-]+)/);
  if (folderUrlMatch && folderUrlMatch[1]) {
    return folderUrlMatch[1];
  }

  return value;
}

/**
 * 정규화된 Google Drive 폴더 ID의 유효 형식을 검증합니다.
 */
export function isValidGoogleDriveFolderId(folderId) {
  if (!folderId || typeof folderId !== 'string') return false;
  const trimmed = folderId.trim();

  if (
    !trimmed ||
    trimmed === '.' ||
    trimmed === './' ||
    trimmed === '/' ||
    trimmed === 'undefined' ||
    trimmed === 'null'
  ) {
    return false;
  }

  return /^[A-Za-z0-9_-]{5,}$/.test(trimmed);
}

/**
 * Google API 응답 객체를 안전하게 읽고 JSON으로 파싱합니다.
 */
export async function readGoogleResponse(response) {
  try {
    const rawText = await response.text();
    if (!rawText || !rawText.trim()) {
      return { rawText: '', data: null };
    }
    try {
      const data = JSON.parse(rawText);
      return { rawText, data };
    } catch {
      return { rawText, data: null };
    }
  } catch (err) {
    console.error('[READ_GOOGLE_RESPONSE_ERR]', err && err.message);
    return { rawText: '', data: null };
  }
}

/**
 * 타임아웃(AbortController)이 적용된 fetch 함수입니다.
 */
export async function googleFetchWithTimeout(
  url,
  accessToken,
  options = {},
  timeoutMs = 10000
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const headers = {
    ...options.headers,
    Authorization: `Bearer ${accessToken}`,
  };

  try {
    const res = await fetch(url, {
      ...options,
      headers,
      signal: controller.signal,
    });
    return res;
  } catch (err) {
    if (err && err.name === 'AbortError') {
      const timeoutError = new Error(`Google Drive API 요청 시간이 초과되었습니다. (${timeoutMs / 1000}초)`);
      timeoutError.errorCode = 'GOOGLE_DRIVE_REQUEST_TIMEOUT';
      timeoutError.failedStage = 'NETWORK_FETCH';
      throw timeoutError;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Google OAuth 2.0 Refresh Token을 사용하여 새로운 Access Token을 발급받습니다.
 */
export async function getGoogleAccessToken() {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const refreshToken = process.env.GOOGLE_REFRESH_TOKEN;

  if (!clientId || !clientId.trim() || !clientSecret || !clientSecret.trim() || !refreshToken || !refreshToken.trim()) {
    const error = new Error('Google OAuth 필수 환경변수(GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN)가 누락되었습니다.');
    error.errorCode = 'GOOGLE_DRIVE_CONFIG_MISSING';
    error.failedStage = 'ENV_CHECK';
    throw error;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);

  try {
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: clientId.trim(),
        client_secret: clientSecret.trim(),
        refresh_token: refreshToken.trim(),
        grant_type: 'refresh_token',
      }).toString(),
      signal: controller.signal,
    });

    const { rawText, data } = await readGoogleResponse(response);

    if (!response.ok) {
      console.error('[TOKEN_REFRESH_ERROR] Status:', response.status);

      let errorCode = 'GOOGLE_TOKEN_INVALID';
      let errorMessage = `Google Drive 인증에 실패했습니다. (HTTP ${response.status})`;

      const oauthErr = data && data.error;
      if (oauthErr === 'invalid_grant') {
        errorCode = 'GOOGLE_REFRESH_TOKEN_INVALID';
        errorMessage = 'Google Drive Refresh Token이 만료·취소되었거나 OAuth 설정과 일치하지 않습니다.';
      } else if (oauthErr === 'invalid_client') {
        errorCode = 'GOOGLE_OAUTH_CLIENT_INVALID';
        errorMessage = 'Google OAuth Client ID 또는 Client Secret이 올바르지 않습니다.';
      } else if (oauthErr === 'unauthorized_client') {
        errorCode = 'GOOGLE_OAUTH_CLIENT_UNAUTHORIZED';
        errorMessage = '현재 OAuth 클라이언트에는 이 인증방식이 허용되지 않았습니다.';
      } else if (data && data.error_description) {
        errorMessage = `OAuth 토큰 발급 오류: ${data.error_description}`;
      }

      const error = new Error(errorMessage);
      error.errorCode = errorCode;
      error.failedStage = 'ACCESS_TOKEN';
      error.httpStatus = response.status;
      error.detail = rawText;
      throw error;
    }

    if (!data || !data.access_token) {
      const error = new Error('Google OAuth 응답에 access_token 필드가 없습니다.');
      error.errorCode = 'GOOGLE_TOKEN_EMPTY';
      error.failedStage = 'ACCESS_TOKEN';
      throw error;
    }

    return data.access_token;
  } catch (err) {
    if (err && err.name === 'AbortError') {
      const timeoutError = new Error('Google OAuth Token 서버 응답 시간이 초과되었습니다 (10초).');
      timeoutError.errorCode = 'GOOGLE_DRIVE_REQUEST_TIMEOUT';
      timeoutError.failedStage = 'ACCESS_TOKEN';
      throw timeoutError;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Access Token 발급 직후 현재 인증된 Google 계정 메타데이터를 조회합니다.
 */
export async function getConnectedGoogleDriveUser(accessToken) {
  const url = 'https://www.googleapis.com/drive/v3/about?fields=user';
  try {
    const res = await googleFetchWithTimeout(url, accessToken, {}, 10000);
    const { data } = await readGoogleResponse(res);

    if (!res.ok || !data) {
      console.error('[GET_CONNECTED_USER_FAILED]', res.status);
      return {
        displayName: '알 수 없음',
        emailAddress: 'unknown@google.com',
        permissionId: 'unknown',
      };
    }

    const user = data.user || {};
    return {
      displayName: user.displayName || '이름 없음',
      emailAddress: user.emailAddress || 'unknown@google.com',
      permissionId: user.permissionId || 'unknown',
    };
  } catch (err) {
    console.warn('[GET_CONNECTED_USER_WARN]', err && err.message);
    return {
      displayName: '알 수 없음',
      emailAddress: 'unknown@google.com',
      permissionId: 'unknown',
    };
  }
}

/**
 * 설정된 루트 폴더를 직접 조회하고 검증합니다.
 */
export async function verifyGoogleDriveRootFolder(
  rawRootFolderId,
  accessToken,
  connectedUser
) {
  const normalizedId = normalizeGoogleDriveFolderId(rawRootFolderId);
  const suffix = normalizedId ? normalizedId.slice(-4) : '????';
  const maskedEmail = connectedUser ? maskEmail(connectedUser.emailAddress) : '연결계정';

  if (!isValidGoogleDriveFolderId(normalizedId)) {
    const error = new Error(
      `설정된 GOOGLE_DRIVE_ROOT_FOLDER_ID 값("${rawRootFolderId}")이 유효한 Google Drive 폴더 ID 형식이 아닙니다.`
    );
    error.errorCode = 'GOOGLE_DRIVE_ROOT_FOLDER_INVALID_FORMAT';
    error.failedStage = 'FOLDER_ID_NORMALIZE';
    error.rootFolderIdSuffix = suffix;
    error.connectedAccount = maskedEmail;
    throw error;
  }

  const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
    normalizedId
  )}?fields=id,name,mimeType,driveId,trashed,capabilities(canAddChildren)&supportsAllDrives=true`;

  const res = await googleFetchWithTimeout(url, accessToken, {}, 10000);
  const { rawText, data } = await readGoogleResponse(res);

  if (!res.ok || !data) {
    console.error('[ROOT_FOLDER_VERIFY_FAILED]', { status: res.status, rawText, normalizedId });

    let errorCode = 'GOOGLE_DRIVE_ROOT_FOLDER_NOT_FOUND_OR_FORBIDDEN';
    let message = `설정된 Google Drive 폴더를 찾지 못했습니다. 폴더가 삭제됐거나, 현재 Google Drive 연결계정(${maskedEmail})에 해당 폴더 접근권한이 없을 수 있습니다.`;

    if (res.status === 403) {
      errorCode = 'GOOGLE_DRIVE_ROOT_FOLDER_FORBIDDEN';
      message = `현재 Google Drive 연결계정(${maskedEmail})에 해당 폴더의 편집권한이 없습니다.`;
    }

    if (data && data.error && data.error.message) {
      message += ` (${data.error.message})`;
    }

    const error = new Error(message);
    error.errorCode = errorCode;
    error.failedStage = 'ROOT_FOLDER_ACCESS';
    error.httpStatus = res.status;
    error.detail = rawText;
    error.rootFolderIdSuffix = suffix;
    error.connectedAccount = maskedEmail;
    throw error;
  }

  if (data.trashed === true) {
    const error = new Error('설정된 Google Drive 폴더가 휴지통에 있습니다.');
    error.errorCode = 'GOOGLE_DRIVE_ROOT_FOLDER_TRASHED';
    error.failedStage = 'TRASHED_CHECK';
    error.rootFolderIdSuffix = suffix;
    error.connectedAccount = maskedEmail;
    throw error;
  }

  if (data.mimeType !== 'application/vnd.google-apps.folder') {
    const error = new Error('GOOGLE_DRIVE_ROOT_FOLDER_ID가 폴더가 아닌 파일을 가리킵니다.');
    error.errorCode = 'GOOGLE_DRIVE_ROOT_FOLDER_INVALID_TYPE';
    error.failedStage = 'FOLDER_TYPE_CHECK';
    error.rootFolderIdSuffix = suffix;
    error.connectedAccount = maskedEmail;
    throw error;
  }

  const canAddChildren = data.capabilities ? Boolean(data.capabilities.canAddChildren) : true;
  if (!canAddChildren) {
    const error = new Error(
      `현재 Google Drive 연결계정(${maskedEmail})은 폴더를 볼 수 있지만 사진을 추가할 수 없습니다.`
    );
    error.errorCode = 'GOOGLE_DRIVE_ROOT_FOLDER_NOT_WRITABLE';
    error.failedStage = 'WRITE_PERMISSION_CHECK';
    error.rootFolderIdSuffix = suffix;
    error.connectedAccount = maskedEmail;
    throw error;
  }

  return {
    id: data.id,
    name: data.name || '루트 폴더',
    mimeType: data.mimeType,
    driveId: data.driveId,
    trashed: false,
    canAddChildren: true,
    isSharedDrive: Boolean(data.driveId),
  };
}

/**
 * Google Drive 폴더/파일 이름에서 금지 문자를 정제합니다.
 */
export function sanitizeDriveName(name) {
  if (!name) return 'Unknown';
  return name.replace(/[\/\\?%*:|"<>\x00-\x1F\x7F]/g, '_').trim();
}

/**
 * Base64 이미지 데이터 파싱
 */
export function parseBase64Image(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl.trim()) {
    const error = new Error('전달된 이미지 데이터가 유효한 문자열이 아닙니다.');
    error.errorCode = 'INVALID_IMAGE_PAYLOAD';
    error.failedStage = 'PREPARE_IMAGE';
    throw error;
  }

  const trimmed = dataUrl.trim();
  const match = trimmed.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\r\n]+)$/i);

  let mimeType = 'image/jpeg';
  let base64Data = '';

  if (match && match[1] && match[2]) {
    mimeType = match[1].toLowerCase();
    base64Data = match[2].replace(/\s+/g, '');
  } else if (!trimmed.startsWith('data:')) {
    base64Data = trimmed.replace(/\s+/g, '');
  } else {
    const error = new Error('지원하지 않거나 손상된 Base64 이미지 데이터 형식입니다.');
    error.errorCode = 'INVALID_IMAGE_FORMAT';
    error.failedStage = 'PREPARE_IMAGE';
    throw error;
  }

  const estimatedBytes = Math.floor(base64Data.length * 0.75);
  if (estimatedBytes > 500 * 1024) {
    const error = new Error(
      `사진 용량이 서버 업로드 제한(500KB)을 초과했습니다. (약 ${(estimatedBytes / 1024).toFixed(1)}KB)`
    );
    error.errorCode = 'IMAGE_PAYLOAD_TOO_LARGE';
    error.failedStage = 'PREPARE_IMAGE';
    throw error;
  }

  const buffer = Buffer.from(base64Data, 'base64');
  if (buffer.length === 0) {
    const error = new Error('디코딩된 이미지 바이너리 데이터가 비어 있습니다.');
    error.errorCode = 'EMPTY_IMAGE_BUFFER';
    error.failedStage = 'PREPARE_IMAGE';
    throw error;
  }

  return { mimeType, buffer };
}

/**
 * 폴더 검색 및 생성
 */
export async function findOrCreateDriveFolder(
  folderName,
  parentId,
  accessToken,
  driveId
) {
  const sanitized = sanitizeDriveName(folderName);

  const query = `mimeType = 'application/vnd.google-apps.folder' and name = '${sanitized.replace(
    /'/g,
    "\\'"
  )}' and '${parentId}' in parents and trashed = false`;

  let searchUrl = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
    query
  )}&fields=files(id,name,driveId)&supportsAllDrives=true&includeItemsFromAllDrives=true`;

  if (driveId) {
    searchUrl += `&corpora=drive&driveId=${encodeURIComponent(driveId)}`;
  }

  const searchRes = await googleFetchWithTimeout(searchUrl, accessToken, {}, 10000);
  const { rawText: searchRawText, data: searchData } = await readGoogleResponse(searchRes);

  if (!searchRes.ok) {
    const errDetail = (searchData && searchData.error && searchData.error.message) || searchRawText.slice(0, 200);
    const error = new Error(`Google Drive 폴더 검색 실패: HTTP ${searchRes.status} (${errDetail})`);
    error.errorCode = 'GOOGLE_FOLDER_SEARCH_FAILED';
    error.failedStage = 'FIND_OR_CREATE_FOLDER';
    throw error;
  }

  if (searchData && searchData.files && searchData.files.length > 0) {
    return searchData.files[0].id;
  }

  const createUrl = 'https://www.googleapis.com/drive/v3/files?fields=id&supportsAllDrives=true';
  const createRes = await googleFetchWithTimeout(
    createUrl,
    accessToken,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: sanitized,
        mimeType: 'application/vnd.google-apps.folder',
        parents: [parentId],
      }),
    },
    10000
  );

  const { rawText: createRawText, data: createData } = await readGoogleResponse(createRes);

  if (!createRes.ok || !createData || !createData.id) {
    const errDetail = (createData && createData.error && createData.error.message) || createRawText.slice(0, 200);
    const error = new Error(`Google Drive 폴더 생성 실패: HTTP ${createRes.status} (${errDetail})`);
    error.errorCode = 'GOOGLE_FOLDER_CREATE_FAILED';
    error.failedStage = 'FIND_OR_CREATE_FOLDER';
    throw error;
  }

  return createData.id;
}
