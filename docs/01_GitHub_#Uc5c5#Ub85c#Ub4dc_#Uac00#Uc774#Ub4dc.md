# 01. GitHub 업로드 가이드

배포 패키지(ZIP)를 도입 회사의 GitHub 저장소에 올리는 방법입니다.
ZIP에는 이전 운영 회사의 Git 이력(`.git`)이 포함되어 있지 않으므로 **새 저장소로 시작**합니다.

## 준비물
- 도입 회사 소유의 GitHub 계정 또는 조직(Organization)
- `SafetyGuardians-External-Edition-v1.0.0.zip`

## 방법 A. 웹 브라우저로 업로드 (개발 도구 없이)

1. https://github.com 로그인 → 오른쪽 위 **+ → New repository**
2. 입력
   - Repository name: 예) `safety-guardians`
   - **Private** 선택 (권장: 사내 시스템 소스는 비공개)
   - README / .gitignore / license 추가 체크는 **하지 않음**
3. **Create repository**
4. ZIP 압축을 PC에서 해제합니다. (폴더 안에 `package.json`, `src`, `api` 등이 보여야 합니다)
5. 저장소 화면의 **uploading an existing file** 링크 클릭
6. 압축 해제한 폴더 **안의 파일과 폴더 전체**를 드래그해서 놓습니다.
   - 폴더 자체가 아니라 내용물을 올려야 저장소 최상위에 `package.json`이 위치합니다.
   - 숨김 파일(`.env.example`, `.gitignore`)도 올라가야 합니다. 탐색기/Finder에서 숨김 파일 표시를 켜세요.
     (Windows: 보기 → 숨긴 항목, macOS: Finder에서 `Cmd + Shift + .`)
7. 아래 Commit 메시지 `Safety Guardians External Edition v1.0.0` 입력 → **Commit changes**

> 웹 업로드는 한 번에 100개 파일 제한이 있어 여러 번 나눠 올려야 할 수 있습니다. 파일이 많아 번거로우면 방법 B를 권장합니다.

## 방법 B. Git 명령어로 업로드 (권장)

PC에 Git 설치 후, 압축을 푼 폴더에서 실행합니다.

```bash
git init
```

```bash
git add .
```

```bash
git commit -m "Safety Guardians External Edition v1.0.0"
```

```bash
git branch -M main
```

```bash
git remote add origin https://github.com/<회사계정>/<저장소이름>.git
```

```bash
git push -u origin main
```

## 업로드 전 확인 사항
- **`.env`, `.env.local` 등 실제 키가 든 파일을 절대 올리지 마세요.** `.gitignore`가 기본 차단하지만, 업로드 전 아래 명령으로 한 번 더 검사하세요.

```bash
npm run secret-scan
```

- `node_modules`, `dist` 폴더는 올리지 않습니다(`.gitignore`에 포함).

## 업로드 후 권장 설정
- Settings → Collaborators/Teams: 유지보수 담당자만 쓰기 권한
- Settings → Branches: `main` 브랜치 보호(직접 push 제한, PR 리뷰) — 선택
- Settings → Code security: Secret scanning 사용(가능한 요금제인 경우)

## 업데이트 받는 방법
새 버전 ZIP을 받으면 변경 내역(`CHANGELOG.md`)을 확인한 뒤, 새 브랜치에서 파일을 덮어쓰고 차이를 검토해 병합하세요.
도입 회사가 직접 수정한 파일이 있다면 덮어쓰기 전에 백업하세요. Vercel은 `main`에 병합되는 순간 운영에 자동 배포됩니다.

## 문제 해결
| 증상 | 해결 |
|---|---|
| Vercel 빌드에서 `package.json not found` | 저장소 최상위가 아니라 하위 폴더에 올라감. 파일을 최상위로 옮기거나 Vercel의 Root Directory를 해당 폴더로 지정 |
| `.env.example`이 없음 | 숨김 파일이 업로드되지 않음. 숨김 파일 표시 후 다시 업로드 |
| push 시 인증 실패 | GitHub는 비밀번호 대신 Personal Access Token 또는 GitHub Desktop/CLI 로그인 사용 |
