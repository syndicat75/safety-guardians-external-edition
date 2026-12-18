# Safety Guardians External Edition (v1.0.0)

사업장 안전보건 점검·위험성평가·개선조치·안전보건 일정을 한곳에서 관리하는 웹 애플리케이션입니다.
이 패키지는 **도입 회사가 자체 GitHub · Vercel · Firebase 계정에 직접 설치**하는 독립 설치형 배포본입니다.

- 이전 운영 회사의 데이터·계정·인증키·서버 주소는 포함되어 있지 않습니다.
- 회사명·로고·업종·문의처는 **최초 설치 화면**과 **회사 정보 설정** 메뉴에서 입력합니다.
- 최고관리자는 Firebase 콘솔에서 지정한 Google 계정 1개만 최초 설치를 진행할 수 있습니다.

---

## 1. 구성

| 구분 | 내용 |
|---|---|
| 화면(프런트엔드) | React 19 · Vite 6 · Tailwind CSS 4 (PWA 지원) |
| 서버 함수 | Vercel Serverless Functions (`api/*.ts`) |
| 데이터베이스 | Firebase Cloud Firestore (기본 데이터베이스 `(default)`) |
| 로그인 | Firebase Authentication — Google 로그인 |
| 파일 저장 | Firebase Storage(일정 첨부 등) / Google Drive(선택, 점검·개선 사진) |
| 푸시 알림 | Firebase Cloud Messaging + Vercel Cron (선택) |
| AI | OpenAI 호환 API (선택) |

### 주요 기능
- 현장 점검기록(업종별 평가표 CSV 업로드, 분기별 신규 점검 생성, 점수·등급 자동 산출)
- 개선조치 관리(미흡 문항 + 개선요구사항 → 개선요청 자동 생성, 이행·증빙·종결)
- 안전보건캘린더(전사·사업장·개인 일정, 반복 일정, 이행 현황, 푸시 알림, Excel/ICS 내보내기)
- 위험성평가, 월별 점검표, 사업장 자체점검, 법정 검사·교육, 재해 관리
- 분기 점검결과 보고서, 경영진 대시보드, 예산 관리
- 사업장 현황 관리, 사용자 관리(Google 계정 연결·사업장 권한·직무 역할)
- 회사 정보 설정(회사명·로고·업종·문서번호 접두어·문의처)

---

## 2. 빠른 설치 순서 (요약)

> 처음 설치하는 경우 아래 순서대로 `docs/` 폴더의 가이드를 따라 하세요. 전체 소요 시간 약 30~60분.

1. **GitHub 업로드** — 압축을 풀고 새 비공개 저장소에 올립니다. → `docs/01_GitHub_업로드_가이드.md`
2. **Firebase 프로젝트 생성** — Google 로그인, Firestore, 보안 규칙·인덱스 배포, 설치 소유자 문서 생성 → `docs/02_Firebase_설정_가이드.md`
3. **환경변수 준비** — 필수 6개(Firebase 웹 설정) + 선택 기능 → `docs/04_환경변수_가이드.md`
4. **Vercel 배포** — GitHub 저장소 연결, 환경변수 등록, 배포, Firebase 승인 도메인 추가 → `docs/03_Vercel_배포_가이드.md`
5. **최초 설치** — 배포 주소 접속 → 설치 소유자 Google 계정으로 로그인 → 회사 정보·최고관리자 입력 → `docs/05_최초설치_최고관리자_가이드.md`
6. **운영 준비** — 사업장 등록 → 평가표 CSV 업로드 → 사용자 등록 → `docs/06_사용자_매뉴얼.md`

---

## 3. 필수 / 선택 환경변수

| 구분 | 환경변수 | 미설정 시 |
|---|---|---|
| **필수** | `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID` | 앱이 시작되지 않고 "Firebase 환경변수가 설정되지 않았습니다" 안내 화면 표시 |
| 필수(권장) | `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID` | 파일 첨부·푸시 기능 사용 불가 |
| 선택 | `FIREBASE_ADMIN_PROJECT_ID`, `FIREBASE_ADMIN_CLIENT_EMAIL`, `FIREBASE_ADMIN_PRIVATE_KEY` | 서버 예약 푸시 발송만 비활성 |
| 선택 | `VITE_FIREBASE_VAPID_KEY`, `CRON_SECRET` | 웹 푸시 알림만 비활성 (화면 내 알림은 정상) |
| 선택 | `AI_API_BASE_URL`, `AI_API_KEY`, `AI_MODEL` (+ `AI_PDF_MODEL`, `AI_PDF_API_STYLE`) | AI 버튼에 "AI 기능이 설정되지 않았습니다" 안내, 나머지 정상 |
| 선택 | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `GOOGLE_REFRESH_TOKEN`, `GOOGLE_DRIVE_ROOT_FOLDER_ID` | Google Drive 사진 업로드만 비활성 |
| 선택 | `SMTP_*` | (로컬 Node 서버 실행 시) 메일 미발송, 로그만 기록 |
| 선택 | `VITE_KAKAO_MAP_API_KEY` | 내장 전국 지도만 사용 |

전체 목록과 발급 방법은 `.env.example` 및 `docs/04_환경변수_가이드.md`를 참고하세요.

> ⚠️ `VITE_`로 시작하는 값은 브라우저에 공개됩니다. 서비스 계정 비밀키, AI 키, OAuth Client Secret, CRON_SECRET에는 **절대 `VITE_`를 붙이지 마세요.**

---

## 4. 로컬 실행 (개발자용)

요구 사항: Node.js 20 이상, (보안규칙 테스트 시) Java 11 이상

```bash
npm install
```

```bash
cp .env.example .env.local
```

`.env.local`에 Firebase 웹 설정값을 입력한 뒤:

```bash
npm run dev
```

브라우저에서 `http://localhost:3000` 접속. (Vite 개발 서버와 `/api/*` 서버 함수가 함께 실행됩니다.)

### 빌드 / 점검 명령

| 명령 | 내용 |
|---|---|
| `npm run build` | 프런트엔드(`dist/`) + 로컬 서버(`dist/server.cjs`) 빌드 |
| `npm start` | 빌드 결과를 Node 서버로 실행 (Vercel을 쓰지 않는 자체 서버 운영 시) |
| `npm run typecheck` | TypeScript 검사 |
| `npm run secret-scan` | 비밀정보·개인정보 패턴 검사 (`npm run secret-scan -- dist` 로 빌드 결과물 검사) |
| `npm run emulators` | Firebase Emulator(Auth·Firestore·Storage) 실행 |
| `npm run test:rules` | Firestore 보안 규칙 자동 테스트 (Emulator 실행 중이어야 함, 49개 시나리오) |

### Firebase Emulator로 실제 Firebase 없이 시험하기

```bash
npm run emulators
```

다른 터미널에서 (macOS/Linux):

```bash
VITE_USE_FIREBASE_EMULATOR=true VITE_FIREBASE_API_KEY=demo VITE_FIREBASE_AUTH_DOMAIN=localhost VITE_FIREBASE_PROJECT_ID=demo-safety-guardians VITE_FIREBASE_APP_ID=demo npx vite --port 5173
```

Windows PowerShell에서는 위 변수를 `.env.local`에 적고 `npx vite --port 5173`으로 실행하세요.
Emulator UI(`http://127.0.0.1:4000`) → Firestore에서 `system_bootstrap/owner` 문서(`email` 필드)를 만든 뒤 설치를 진행합니다.
(Emulator에서는 Google 팝업 로그인이 Emulator 전용 가짜 계정 화면으로 표시됩니다.)

---

## 5. 보안 설계 요약

- **관리자 판정은 서버(보안 규칙)에서** 합니다: 검증된 Google 계정 + `users/{uid}` 프로필 + 관리자 역할의 `user_accounts` 계정이 같은 UID로 연결된 경우에만 관리자입니다. 계정 아이디 문자열이나 이메일 하드코딩으로 관리자 권한을 주지 않습니다.
- **최초 설치는 1회만** 가능하며, Firebase 콘솔에서 `system_bootstrap/owner`에 지정한 이메일의 Google 계정만 진행할 수 있습니다.
- 관리자가 사용자관리에 등록하지 않은 Google 계정은 로그인해도 데이터에 접근할 수 없습니다.
- 사업장 사용자는 자기 프로필의 역할·사업장·직무를 스스로 바꿀 수 없습니다(규칙에서 차단).
- 서버 함수(AI, Google Drive, 푸시 테스트, 법정점검 수동 실행)는 Firebase ID 토큰을 검증합니다. 예약 발송은 `CRON_SECRET`으로 보호됩니다.
- 비밀키는 서버 환경변수에만 둡니다. 저장소에는 실제 키가 없습니다(`npm run secret-scan`으로 확인).

---

## 6. 문제 해결 (자주 발생하는 오류)

| 증상 | 원인 / 해결 |
|---|---|
| "Firebase 환경변수가 설정되지 않았습니다" 화면 | Vercel에 `VITE_FIREBASE_*` 미등록 또는 등록 후 **재배포하지 않음**. VITE_ 변수는 빌드 시점에 반영되므로 등록 후 Deployments → Redeploy. |
| Google 로그인 팝업에서 `auth/unauthorized-domain` | Firebase 콘솔 → Authentication → 설정 → **승인된 도메인**에 Vercel 주소(`your-app.vercel.app`, 사용자 도메인) 추가. |
| `auth/operation-not-allowed` | Authentication → 로그인 방법에서 **Google** 제공업체를 사용 설정. |
| 로그인 팝업이 바로 닫힘 / 차단 | 브라우저 팝업 차단 해제. 사내망에서 `apis.google.com`, `*.googleapis.com` 차단 여부 확인. |
| 설치 화면에서 "이 Google 계정은 설치 소유자로 지정되어 있지 않습니다" | Firestore에 `system_bootstrap` 컬렉션 / 문서 ID `owner` / 필드 `email`(문자열)을 만들고 로그인할 Google 이메일과 정확히 일치하는지 확인(대소문자 무관). |
| 설치 화면에서 "Firestore 보안 규칙이 배포되지 않았거나…" | 보안 규칙이 배포되지 않음. `npx firebase-tools deploy --only firestore:rules,firestore:indexes` 실행. |
| 설치 화면에서 "Firestore 데이터베이스에 연결할 수 없습니다" | Firestore 데이터베이스를 아직 만들지 않았거나 `VITE_FIREBASE_DATABASE_ID`가 잘못됨(기본 DB면 비워 두기). |
| 로그인 후 "등록되지 않은 사용자입니다" | 정상 동작입니다. 관리자가 **사용자 관리 → 신규 사용자 가입**에서 해당 Google 이메일로 계정을 등록해야 합니다. |
| 관리자 메뉴가 보이지만 저장 시 "권한이 없습니다" | 브라우저에 남은 이전 세션입니다. 로그아웃 후 Google로 다시 로그인하세요. |
| 사용자/사업장 화면 "The query requires an index" | 인덱스 미배포. `npx firebase-tools deploy --only firestore:indexes` 후 수 분 대기. |
| 사진·첨부 업로드 실패 (`storage/unauthorized`, 버킷 없음) | Firebase Storage 미생성 또는 `storage.rules` 미배포. Storage 생성에는 Blaze(종량제) 요금제가 필요할 수 있습니다(가이드 02 참고). |
| AI 버튼 "AI 기능이 설정되지 않았습니다" | 정상. 선택 기능입니다. `AI_API_BASE_URL`, `AI_API_KEY`, `AI_MODEL` 등록 후 재배포. |
| 푸시 테스트 "VAPID 키 미설정" / "서비스 계정 미설정" | `VITE_FIREBASE_VAPID_KEY` 또는 `FIREBASE_ADMIN_*` 등록 후 재배포. |
| 현장 점검기록에 문항이 비어 있음 | 해당 분기·업종 평가표가 없습니다. 현장 점검기록 화면의 「평가표 CSV 업로드」로 등록(`samples/평가항목_샘플_공통.csv` 참고). |
| 평가표 CSV 업로드 시 한글 깨짐 | CSV를 UTF-8(또는 Excel의 "CSV UTF-8") 형식으로 저장. |

추가 문제 해결은 각 가이드 문서 끝의 "문제 해결" 절을 참고하세요.

---

## 7. 문서 목록

| 문서 | 내용 |
|---|---|
| `docs/01_GitHub_업로드_가이드.md` | 저장소 생성·업로드 |
| `docs/02_Firebase_설정_가이드.md` | Firebase 프로젝트·로그인·DB·규칙·인덱스·Storage·FCM |
| `docs/03_Vercel_배포_가이드.md` | Vercel 프로젝트·환경변수·Cron·도메인 |
| `docs/04_환경변수_가이드.md` | 환경변수 발급·등록 방법 |
| `docs/05_최초설치_최고관리자_가이드.md` | 최초 설치, 최고관리자, 관리자 추가·교체 |
| `docs/06_사용자_매뉴얼.md` | 메뉴별 사용 방법 |
| `CHANGELOG.md` | 버전 및 업데이트 이력 |
| `samples/평가항목_샘플_공통.csv` | 평가표 CSV 예시(일반 예시 문항) |

## 8. 라이선스 / 책임

- 본 소프트웨어가 생성하는 점검·평가 결과는 사업장의 법적 의무 이행을 보조하는 도구이며, 법령 해석과 최종 판단은 각 사업장의 책임자에게 있습니다.
- 샘플 평가항목은 일반 예시이며 각 사업장 실정에 맞게 수정해 사용하세요.
- Firebase·Vercel·AI 서비스 이용 요금은 도입 회사의 각 서비스 계정으로 청구됩니다.
