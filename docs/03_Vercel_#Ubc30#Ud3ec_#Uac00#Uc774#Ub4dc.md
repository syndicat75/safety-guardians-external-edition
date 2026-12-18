# 03. Vercel 배포 가이드

GitHub 저장소를 도입 회사의 Vercel 계정에 연결해 웹 주소로 서비스합니다.

## 요금제 안내
- **Hobby(무료)**: 개인·비상업용 조건이 있습니다. 회사 업무용 운영이라면 Vercel 약관상 **Pro 요금제**가 필요할 수 있으니 회사 정책에 맞게 선택하세요.
- Hobby에서는 Cron(예약 실행)이 **하루 1회**로 제한됩니다. 기본 설정(`vercel.json`)은 하루 1회(한국시간 오전 8시)로 되어 있어 Hobby에서도 동작합니다.
- 요금제 변경·결제는 회사 승인 절차에 따라 담당자가 직접 진행하세요.

## 1. 프로젝트 가져오기
1. https://vercel.com 로그인(GitHub 계정으로 로그인 권장) → **Add New… → Project**
2. **Import Git Repository**에서 01 가이드로 만든 저장소 선택
   - 목록에 없으면 "Adjust GitHub App Permissions"에서 해당 저장소 접근 허용
3. 설정 확인
   - Framework Preset: **Vite** (자동 감지)
   - Root Directory: `./` (저장소 최상위에 `package.json`이 있는 경우)
   - Build Command: `npm run build` (기본값)
   - Output Directory: `dist` (기본값)
   - Install Command: 기본값(`npm install`)
4. **Environment Variables** 펼치기 → 아래 2번 변수를 입력 (지금 입력하지 않으면 첫 배포는 "환경변수 미설정" 화면이 나옵니다)
5. **Deploy**

## 2. 환경변수 등록
Project → **Settings → Environment Variables**

| 우선순위 | 변수 | 비고 |
|---|---|---|
| 필수 | `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID` | 02 가이드 2번 |
| 선택 | `VITE_FIREBASE_VAPID_KEY`, `FIREBASE_ADMIN_PROJECT_ID`, `FIREBASE_ADMIN_CLIENT_EMAIL`, `FIREBASE_ADMIN_PRIVATE_KEY`, `CRON_SECRET` | 푸시 알림 |
| 선택 | `AI_API_BASE_URL`, `AI_API_KEY`, `AI_MODEL` | AI |
| 선택 | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `GOOGLE_REFRESH_TOKEN`, `GOOGLE_DRIVE_ROOT_FOLDER_ID` | Google Drive |

- Environment는 **Production**과 **Preview**를 모두 체크하세요. (Preview를 빼면 테스트 배포에서 안내 화면이 나옵니다.)
- 비밀 값(`FIREBASE_ADMIN_PRIVATE_KEY`, `AI_API_KEY`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`, `CRON_SECRET`)은 등록 시 **Sensitive** 옵션을 켜 두면 이후 값이 화면에 표시되지 않습니다.
- `FIREBASE_ADMIN_PRIVATE_KEY`는 JSON의 `private_key` 값 전체(BEGIN PRIVATE KEY 머리줄부터 END PRIVATE KEY 꼬리줄과 끝의 \n까지)를 그대로 붙여넣습니다. `\n` 문자열 형태여도 서버가 자동 변환합니다.
- **환경변수를 추가·수정한 뒤에는 반드시 재배포**: Deployments → 최신 배포의 `⋯` → **Redeploy**. (`VITE_` 값은 빌드 시점에 화면 코드에 들어가므로 재배포 전에는 반영되지 않습니다.)

자세한 발급 방법: `docs/04_환경변수_가이드.md`

## 3. Firebase에 배포 주소 등록 (필수)
1. 배포 완료 후 Vercel 프로젝트 화면의 **Domains** 주소 확인 (예: `your-app.vercel.app`)
2. Firebase 콘솔 → Authentication → 설정 → **승인된 도메인 → 도메인 추가** → `your-app.vercel.app` 입력
3. 사용자 도메인을 연결했다면 그 도메인도 추가
   - Preview 배포 주소(`your-app-git-브랜치명.vercel.app`)에서 로그인하려면 그 주소도 추가해야 합니다. 운영은 Production 주소만 등록하는 것을 권장합니다.

## 4. 사용자 도메인 연결 (선택)
Project → Settings → **Domains** → 도메인 입력 → 안내된 DNS 레코드(CNAME/A)를 회사 DNS에 등록 → Firebase 승인 도메인에도 추가.

## 5. 예약 알림(Cron) 확인 (푸시를 쓰는 경우)
- `vercel.json`의 `crons`가 자동 등록됩니다: `/api/safety-calendar`, 매일 `23:00 UTC`(= 한국시간 08:00).
- Vercel은 Cron 호출 시 `Authorization: Bearer <CRON_SECRET>` 헤더를 자동으로 붙입니다. `CRON_SECRET`이 없으면 예약 발송 요청은 401로 거부됩니다(정상 보호 동작).
- Pro 요금제에서 더 자주 실행하려면 `vercel.json`의 `schedule`(예: `*/15 * * * *`)과 환경변수 `SAFETY_CALENDAR_CRON_INTERVAL_MIN`(예: `15`)을 함께 바꾸세요.
- 확인: Project → Settings → **Cron Jobs**, 실행 로그는 Logs 탭.
- 앱 안에서는 관리자가 안전보건캘린더 → 관리자 현황에서 수동 실행·테스트 푸시를 할 수 있습니다.

## 6. 배포 후 점검 목록
- [ ] 배포 주소 접속 시 "SAFETY GUARDIANS 최초 설치" 화면이 표시된다 (05 가이드로 진행)
- [ ] Google 로그인 팝업이 열리고 로그인된다
- [ ] 설치 후 로그인 화면/사이드바에 회사명이 표시된다
- [ ] (푸시 사용 시) 알림 설정 → 테스트 푸시 수신

## 7. 업데이트 배포
GitHub `main` 브랜치에 변경을 병합하면 Vercel이 자동으로 Production에 배포합니다.
문제가 생기면 Deployments에서 이전 배포의 `⋯` → **Promote to Production**(또는 Instant Rollback)으로 즉시 되돌릴 수 있습니다.
보안 규칙이 바뀐 버전이면 `npx firebase-tools deploy --only firestore:rules,firestore:indexes`도 함께 실행하세요(`CHANGELOG.md`에 표시).

## 문제 해결
| 증상 | 해결 |
|---|---|
| 빌드 실패 `Node.js version` | Settings → General → Node.js Version을 **20.x 이상**으로 |
| 빌드는 성공했는데 "Firebase 환경변수가 설정되지 않았습니다" | 변수 이름 오타, Production 미체크, 또는 등록 후 재배포 안 함 |
| 새로고침 시 404 | `vercel.json`의 rewrites가 삭제됨 — 원본 파일 복원 |
| `/api/...` 500 오류 | Logs 탭에서 함수 로그 확인. 서버 변수(`FIREBASE_ADMIN_*` 등) 누락 메시지가 표시됩니다 |
| `auth/unauthorized-domain` | 3번(승인된 도메인 추가) 미실시 |
| Cron이 실행되지 않음 | Hobby는 하루 1회만 가능, Production 배포에만 Cron이 동작, `CRON_SECRET` 등록 여부 확인 |
