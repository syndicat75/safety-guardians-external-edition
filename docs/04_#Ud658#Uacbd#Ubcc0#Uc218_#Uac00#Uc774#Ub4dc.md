# 04. 환경변수 발급·등록 가이드

모든 인증키와 외부 서비스 연결 정보는 **환경변수**로만 설정합니다. 소스코드에는 실제 값이 없습니다.
예시 파일: 저장소 최상위 `.env.example`

## 0. 기본 원칙
| 구분 | 규칙 |
|---|---|
| `VITE_`로 시작 | 빌드 시 **브라우저 코드에 포함되는 공개 값**. Firebase 웹 설정, VAPID 공개 키, 지도 키만 해당 |
| `VITE_` 없음 | **서버 함수에서만** 읽는 값. 비밀 값은 반드시 여기 |
| 등록 위치 | 운영: Vercel → Settings → Environment Variables / 로컬: `.env.local` (Git 제외) |
| 반영 시점 | 등록·수정 후 **재배포(Redeploy)** 해야 반영 |
| 금지 | 비밀 값을 `VITE_` 이름으로 등록, 저장소·메일·메신저에 붙여넣기 |

## 1. 필수 — Firebase 웹 앱 설정
발급: Firebase 콘솔 → 프로젝트 설정 → 일반 → 내 앱 → 웹 앱 → SDK 설정 및 구성 (02 가이드 2번)

| 변수 | 예시 형식 | 필수 |
|---|---|---|
| `VITE_FIREBASE_API_KEY` | `AIza…` 로 시작하는 39자 | ● |
| `VITE_FIREBASE_AUTH_DOMAIN` | `your-project-id.firebaseapp.com` | ● |
| `VITE_FIREBASE_PROJECT_ID` | `your-project-id` | ● |
| `VITE_FIREBASE_APP_ID` | `1:123…:web:abc…` | ● |
| `VITE_FIREBASE_STORAGE_BUCKET` | `your-project-id.firebasestorage.app` | 권장 (첨부파일) |
| `VITE_FIREBASE_MESSAGING_SENDER_ID` | 숫자 12자리 내외 | 권장 (푸시) |
| `VITE_FIREBASE_MEASUREMENT_ID` | `G-XXXX` | 선택 |
| `VITE_FIREBASE_DATABASE_ID` | 비워 두기 = `(default)` | 선택 |

> Firebase `apiKey`는 비밀키가 아니라 프로젝트 식별자입니다. 보호는 보안 규칙과 승인 도메인이 담당합니다.
> 추가로 Google Cloud 콘솔 → API 및 서비스 → 사용자 인증 정보에서 해당 브라우저 키에 **HTTP 리퍼러 제한**(배포 도메인)을 걸어 두면 더 안전합니다.

## 2. 선택 — 푸시 알림 (안전보건캘린더)
| 변수 | 발급 방법 | 구분 |
|---|---|---|
| `VITE_FIREBASE_VAPID_KEY` | Firebase → 프로젝트 설정 → 클라우드 메시징 → 웹 푸시 인증서 → 키 쌍 생성 | 공개 |
| `FIREBASE_ADMIN_PROJECT_ID` | 서비스 계정 JSON의 `project_id` | 서버 |
| `FIREBASE_ADMIN_CLIENT_EMAIL` | 서비스 계정 JSON의 `client_email` (`…@…iam.gserviceaccount.com`) | 서버 |
| `FIREBASE_ADMIN_PRIVATE_KEY` | 서비스 계정 JSON의 `private_key` 전체 | **서버·비밀** |
| `CRON_SECRET` | 직접 생성한 임의 문자열 32자 이상 (아래 명령 예시) | **서버·비밀** |
| `SAFETY_CALENDAR_CRON_INTERVAL_MIN` | Cron 실행 주기(분). Hobby=`1440` | 서버 |
| `FIREBASE_DATABASE_ID` | 기본 DB면 비워 두기 | 서버 |

`CRON_SECRET` 생성 예시 (둘 중 하나):

```bash
openssl rand -hex 32
```

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

서비스 계정 키 발급: Firebase → 프로젝트 설정 → 서비스 계정 → **새 비공개 키 생성**.
이 키는 프로젝트 전체 권한을 가집니다. Vercel에 등록한 뒤 PC의 JSON 파일은 삭제하고, 유출이 의심되면 즉시 폐기·재발급하세요.

미설정 시: 화면 안 알림(종 모양)과 일정 기능은 정상이며, 휴대폰·PC 푸시 발송만 비활성화됩니다.

## 3. 선택 — AI 기능
| 변수 | 내용 |
|---|---|
| `AI_API_BASE_URL` | OpenAI 호환 API 주소. 예) `https://api.openai.com/v1`, `https://openrouter.ai/api/v1` |
| `AI_API_KEY` | 해당 AI 서비스의 API 키 (**서버·비밀**) |
| `AI_MODEL` | 사용할 모델 이름. 예) `gpt-4o-mini` |
| `AI_PDF_MODEL` | PDF 분석용 모델 (비우면 `AI_MODEL`) |
| `AI_PDF_API_STYLE` | `openai`(기본) 또는 `anthropic`(Anthropic Messages API 형식 게이트웨이) |

사용 기능: 경영진 대시보드 AI 요약, 사업장 자체점검 템플릿 문서 인식(OCR/PDF).
권한: 로그인한 활성 관리자(경영진 요약은 `executive_viewer` 역할 포함)만 호출 가능. AI 요금은 도입 회사 계정에 청구됩니다. AI 서비스 콘솔에서 **월 사용 한도**를 설정하세요.

미설정 시: AI 버튼에 "AI 기능이 설정되지 않았습니다" 안내가 표시되고 나머지 기능은 정상입니다.

## 4. 선택 — Google Drive 사진·증빙 업로드
| 변수 | 내용 |
|---|---|
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google Cloud 콘솔 → API 및 서비스 → 사용자 인증 정보 → **OAuth 클라이언트 ID**(웹 애플리케이션). Secret은 **서버·비밀** |
| `GOOGLE_REDIRECT_URI` | `https://<배포주소>/api/google-drive/oauth/callback` — OAuth 클라이언트의 **승인된 리디렉션 URI**에 똑같이 등록 |
| `GOOGLE_REFRESH_TOKEN` | 아래 절차로 발급 (**서버·비밀**) |
| `GOOGLE_DRIVE_ROOT_FOLDER_ID` | 사진을 저장할 Drive 폴더 URL의 마지막 ID 부분 |
| `GOOGLE_DRIVE_SCOPE` | 기본값 `https://www.googleapis.com/auth/drive.file` 유지 |

발급 절차
1. Google Cloud 콘솔(Firebase와 같은 프로젝트 사용 가능) → **Google Drive API 사용 설정**
2. OAuth 동의 화면 구성(내부/외부) → OAuth 클라이언트 ID 생성 → 리디렉션 URI 등록
3. `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` 등록 후 재배포
4. 관리자로 로그인 → **Firebase 데이터 관리 → Google Drive 연동 → OAuth 승인 재연결** → 사진을 저장할 회사 Google 계정으로 승인
5. 화면에 표시된 Refresh Token을 `GOOGLE_REFRESH_TOKEN`으로 등록 후 재배포 → 같은 화면 **연동 진단 실행**으로 확인
   - 토큰이 표시된 화면은 즉시 닫고, 토큰을 다른 곳에 저장하지 마세요.

미설정 시: Drive 업로드만 비활성화됩니다.

## 5. 선택 — 기타
| 변수 | 내용 |
|---|---|
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | `npm start`로 자체 Node 서버를 운영할 때 법정검사·교육 만료 메일 발송용. Vercel 배포에서는 사용하지 않음 |
| `VITE_KAKAO_MAP_API_KEY` | 카카오 개발자센터 JavaScript 키(공개). 플랫폼에 배포 도메인 등록 |
| `PORT` | 자체 Node 서버 포트(기본 3000) |
| `VITE_USE_FIREBASE_EMULATOR`, `VITE_FIREBASE_EMULATOR_HOST` | **개발 시험용**. 운영에 설정 금지 |

## 6. 등록 확인 방법
- 필수 변수가 빠지면 배포 주소 첫 화면에 **누락된 변수 이름 목록**이 표시됩니다.
- 서버 변수는 Vercel → Logs에서 함수 실행 시 "환경변수 … 가 설정되지 않아" 메시지로 확인할 수 있습니다.
- 저장소에 실제 값이 들어가지 않았는지: `npm run secret-scan`

## 7. 키 교체(로테이션)
1. 새 키 발급 → Vercel 값 수정 → Redeploy
2. 정상 동작 확인 후 이전 키 폐기 (서비스 계정 키: Firebase → 서비스 계정 → Google Cloud에서 키 관리 → 이전 키 삭제)
3. 담당자 변경·퇴사, 유출 의심 시 즉시 교체
