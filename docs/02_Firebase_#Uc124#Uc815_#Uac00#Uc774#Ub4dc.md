# 02. Firebase 설정 가이드

도입 회사 전용 Firebase 프로젝트를 새로 만들고 앱에 필요한 설정을 합니다.
**이전 운영 회사의 Firebase 프로젝트와는 아무 연결이 없습니다.**

## 요금제 안내 (먼저 읽어 주세요)
- Authentication(Google 로그인), Cloud Firestore, Cloud Messaging(푸시)은 **무료(Spark) 요금제**로 시작할 수 있습니다(사용량 한도 내).
- **Cloud Storage(파일 첨부)**: 새 프로젝트에서 기본 Storage 버킷을 만들려면 **Blaze(종량제) 요금제 전환이 요구될 수 있습니다.** 이 경우 결제 계정 연결이 필요하며, 사용량에 따라 요금이 청구됩니다.
  - Storage 없이도 로그인·점검·개선조치·일정 등 핵심 기능은 동작합니다. 일정 첨부파일, 자체점검 파일 등 Storage를 쓰는 기능만 업로드에 실패합니다.
  - 요금제 변경은 반드시 회사의 결제 승인 절차를 거쳐 담당자가 직접 진행하세요. Blaze 전환 시 **예산 알림(Budget alert)** 설정을 권장합니다.

## 1. 프로젝트 만들기
1. https://console.firebase.google.com → **프로젝트 추가**
2. 프로젝트 이름: 예) `your-project-id` (프로젝트 ID가 함께 정해지며 이후 변경 불가)
3. Google 애널리틱스: 선택 사항(사용 안 함 가능)

## 2. 웹 앱 등록 (필수 환경변수 확보)
1. 프로젝트 개요 → **웹(</>) 아이콘** → 앱 닉네임 입력 → 앱 등록 (Firebase Hosting 체크 불필요)
2. 표시되는 `firebaseConfig` 값을 메모합니다.

| firebaseConfig 항목 | 환경변수 |
|---|---|
| apiKey | `VITE_FIREBASE_API_KEY` |
| authDomain | `VITE_FIREBASE_AUTH_DOMAIN` |
| projectId | `VITE_FIREBASE_PROJECT_ID` |
| storageBucket | `VITE_FIREBASE_STORAGE_BUCKET` |
| messagingSenderId | `VITE_FIREBASE_MESSAGING_SENDER_ID` |
| appId | `VITE_FIREBASE_APP_ID` |
| measurementId (있으면) | `VITE_FIREBASE_MEASUREMENT_ID` |

나중에 다시 보려면: 프로젝트 설정(톱니바퀴) → 일반 → 내 앱.

> 이 값들은 브라우저에 공개되는 식별자입니다. 데이터 보호는 보안 규칙(아래 5번)과 승인 도메인(3번)으로 이루어집니다.

## 3. Authentication (Google 로그인)
1. 빌드 → **Authentication** → 시작하기
2. 로그인 방법 → **Google** → 사용 설정 → 프로젝트 지원 이메일 선택 → 저장
3. 설정 → **승인된 도메인**
   - Vercel 배포 후 `your-app.vercel.app` 주소와 사내 사용자 도메인(있다면)을 **추가**합니다. (03 가이드 참고)
   - `localhost`는 로컬 개발용으로 기본 포함됩니다.
4. (권장) 설정 → 사용자 작업 → **이메일 열거 보호** 사용

> 앱은 Google 로그인만 사용합니다. 이메일/비밀번호 로그인 제공업체는 켜지 않아도 됩니다.

## 4. Cloud Firestore 데이터베이스
1. 빌드 → **Firestore Database** → 데이터베이스 만들기
2. 데이터베이스 ID: **(default)** 그대로 사용 (권장)
   - 다른 ID로 만들었다면 `VITE_FIREBASE_DATABASE_ID`와 `FIREBASE_DATABASE_ID`에 그 ID를 입력하고 `firebase.json`의 `"database"` 값도 바꿔야 합니다.
3. 위치: `asia-northeast3 (서울)` 권장 — 생성 후 변경 불가
4. 보안 규칙: **프로덕션 모드**로 시작 (아래에서 저장소의 규칙으로 덮어씁니다)

## 5. 보안 규칙·인덱스 배포 (필수)
저장소에 포함된 `firestore.rules`, `firestore.indexes.json`, `storage.rules`를 배포합니다.
Node.js 20 이상이 설치된 PC에서 저장소(압축 해제 폴더)로 이동 후:

```bash
npx firebase-tools login
```

```bash
npx firebase-tools use --add
```
(목록에서 방금 만든 프로젝트 선택, 별칭은 `default`)

```bash
npx firebase-tools deploy --only firestore:rules,firestore:indexes
```

Storage를 생성한 경우(6번) Storage 규칙도 배포합니다.

```bash
npx firebase-tools deploy --only storage
```

- 인덱스는 생성에 수 분이 걸릴 수 있습니다. Firestore → 색인 탭에서 "사용 설정됨"을 확인하세요.
- 콘솔에서 규칙을 직접 붙여넣어도 되지만, 파일이 길어 누락될 수 있으므로 CLI 배포를 권장합니다.
- **규칙을 수정하면** 배포 전에 Emulator로 테스트하세요: `npm run emulators` 실행 후 다른 터미널에서 `npm run test:rules`.

## 6. Cloud Storage (선택 · 요금제 확인)
1. 빌드 → **Storage** → 시작하기
2. Blaze 요금제 전환 요구 시, 회사 결제 승인 후 진행하거나 건너뜁니다(앞의 요금제 안내 참고).
3. 생성 후 위 5번의 `deploy --only storage`로 규칙 배포
4. 생성된 버킷 이름(예: `your-project-id.firebasestorage.app`)이 `VITE_FIREBASE_STORAGE_BUCKET`과 같은지 확인

## 7. 설치 소유자(최초 최고관리자) 지정 (필수)
최초 설치 화면은 이 문서에 적힌 Google 계정만 진행할 수 있습니다.

1. Firestore Database → 데이터 → **컬렉션 시작**
2. 컬렉션 ID: `system_bootstrap`
3. 문서 ID: `owner` (자동 ID 사용 금지)
4. 필드: `email` / 유형 `string` / 값: 최고관리자가 사용할 **Google 계정 이메일** (예: `safety.admin@example.com`)
5. 저장

- 이 문서는 앱에서 수정할 수 없고(규칙상 쓰기 금지) 콘솔에서만 관리합니다.
- 설치가 끝난 뒤에는 다시 설치할 수 없습니다(`system_settings/install` 문서가 생성됨). 문서를 지워도 앱 데이터는 유지됩니다.

## 8. 푸시 알림 (선택)
1. 프로젝트 설정 → **클라우드 메시징** → 웹 구성 → 웹 푸시 인증서 → **키 쌍 생성**
   - 생성된 공개 키 → `VITE_FIREBASE_VAPID_KEY`
2. 서버 예약 발송용 서비스 계정 (선택):
   - 프로젝트 설정 → **서비스 계정** → **새 비공개 키 생성** → JSON 다운로드
   - JSON의 `project_id` → `FIREBASE_ADMIN_PROJECT_ID`, `client_email` → `FIREBASE_ADMIN_CLIENT_EMAIL`, `private_key` → `FIREBASE_ADMIN_PRIVATE_KEY`
   - ⚠️ 이 JSON은 프로젝트 전체 관리 권한을 가진 비밀키입니다. **Vercel 환경변수에만 등록**하고, 메신저·메일·저장소에 올리지 마세요. 등록 후 PC의 JSON 파일은 안전하게 삭제하세요. 유출이 의심되면 같은 화면에서 키를 삭제(폐기)하고 재발급합니다.

## 9. 백업 (권장)
- Firestore → **백업/재해 복구**: 일정 백업 예약(Blaze 필요할 수 있음) 또는
- 또는 Google Cloud 콘솔의 Firestore 내보내기(`gcloud firestore export`)를 주기적으로 실행
- 앱의 **Firebase 데이터 관리** 메뉴는 데이터 정리(삭제) 전에 해당 데이터를 JSON 파일로 백업 다운로드하는 기능을 제공합니다(전체 정기 백업 용도는 아님).

## 문제 해결
| 증상 | 해결 |
|---|---|
| `firebase-tools deploy` 에서 `Error: Not in a Firebase app directory` | `firebase.json`이 있는 저장소 최상위 폴더에서 실행 |
| `HTTP Error: 403, The caller does not have permission` | 로그인한 Google 계정이 해당 Firebase 프로젝트의 소유자/편집자인지 확인 |
| 규칙 배포 후에도 "권한 거부" | 브라우저 새로고침(캐시), Firestore → 규칙 탭에서 최신 게시 시각 확인 |
| `database (default) does not exist` | 4번에서 Firestore 데이터베이스를 만들지 않음 |
| Storage 규칙 배포 시 `Could not find rules for the following storage targets` | Storage를 아직 만들지 않음(6번) — Storage를 쓰지 않으면 이 단계 생략 |
