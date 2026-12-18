#!/usr/bin/env node
// Safety Guardians External Edition — 배포 전 비밀정보·개인정보 검사
// 사용법:  node scripts/secret-scan.mjs [검사할 폴더 ...]   (기본: 현재 폴더)
//          npm run secret-scan
//          npm run secret-scan -- dist          (빌드 결과물 검사)
// 발견 항목이 있으면 종료코드 1 을 반환합니다. CI 나 배포 전에 실행하세요.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, extname } from 'node:path';

const roots = process.argv.slice(2).length ? process.argv.slice(2) : ['.'];
const SKIP_DIRS = new Set(['node_modules', '.git', '.vercel', '.firebase', 'coverage', '.cache']);
const SKIP_FILES = new Set(['package-lock.json', 'secret-scan.mjs']);
const BINARY_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.woff', '.woff2', '.ttf', '.otf', '.eot', '.pdf', '.zip', '.xlsx', '.map']);

// 허용되는 예시 값 (문서·플레이스홀더)
const ALLOWED_EMAIL_EXACT = new Set([
  'unknown@google.com',
  // 서드파티 라이브러리(jsPDF) 소스에 포함된 저작자 표기 — 빌드 결과물에만 나타남
  'sstoo@gmail.com', 'u-jussi@suomi24.fi',
]);
const ALLOWED_EMAIL = /@(example\.(com|org|net)|your-company\.com|company\.com|noreply\.github\.com|anthropic\.com|[a-z0-9-]+\.iam\.gserviceaccount\.com|system\.gserviceaccount\.com)$/i;

const RULES = [
  { id: 'google-api-key', re: /AIza[0-9A-Za-z_\-]{35}/g },
  { id: 'private-key', re: /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/g },
  { id: 'openai-like-key', re: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_\-]{24,}/g },
  { id: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{30,}/g },
  { id: 'slack-token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { id: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { id: 'private-ip', re: /\b(?:192\.168|10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/g },
  { id: 'kr-mobile-number', re: /\b01[016789][-. ]?\d{3,4}[-. ]?\d{4}\b/g },
  { id: 'kr-resident-number', re: /\b\d{6}-[1-4]\d{6}\b/g },
  { id: 'vercel-app-domain', re: /(?<![a-z0-9-])(?!your-app\.)[a-z0-9-]+\.vercel\.app\b/gi },
  { id: 'cloud-run-domain', re: /(?<![a-z0-9-])[a-z0-9-]+\.run\.app\b/gi },
  { id: 'firebase-project-domain', re: /(?<![a-z0-9-])(?!your-project-id\.|demo-)[a-z0-9-]+\.(?:firebaseapp\.com|firebasestorage\.app|appspot\.com)\b/gi },
  { id: 'password-assignment', re: /\b(?:password|passwd|pwd)\s*[:=]\s*['"][^'"\s]{6,}['"]/gi, filter: m => !/['"]password['"]$/i.test(m) },
  { id: 'previous-company-marker', re: /syndicat|eugene|유진|synd-e4600|ai-studio-575018/gi },
  { id: 'email', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, filter: m => !ALLOWED_EMAIL.test(m) && !ALLOWED_EMAIL_EXACT.has(m.toLowerCase()) },
];

const findings = [];
function scanFile(path) {
  const ext = extname(path).toLowerCase();
  if (BINARY_EXT.has(ext)) return;
  let text;
  try { text = readFileSync(path, 'utf8'); } catch { return; }
  if (text.includes('\u0000')) return;
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    if (line.length > 5000) line = line.slice(0, 5000);
    for (const rule of RULES) {
      for (const m of line.matchAll(rule.re)) {
        const v = m[0];
        if (rule.filter && !rule.filter(v)) continue;
        // 버전 번호(예: 10.4.1.2)·날짜 형태 오탐 제외
        if (rule.id === 'private-ip' && /\d+\.\d+\.\d+\.\d+\.\d/.test(line.slice(m.index, m.index + v.length + 3))) continue;
        findings.push({ file: path, line: i + 1, rule: rule.id, match: v.length > 60 ? v.slice(0, 57) + '...' : v });
      }
    }
  });
}
function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name) || SKIP_FILES.has(name)) continue;
    const p = join(dir, name);
    let st; try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) walk(p);
    else if (st.size < 8 * 1024 * 1024) scanFile(p);
  }
}
for (const r of roots) { const st = statSync(r); st.isDirectory() ? walk(r) : scanFile(r); }

// .env 실제 파일 존재 여부 (예시 파일 제외)
for (const r of roots) {
  try { for (const n of readdirSync(r)) if (/^\.env(\..+)?$/.test(n) && n !== '.env.example') findings.push({ file: join(r, n), line: 0, rule: 'env-file-present', match: n }); } catch { /* file root */ }
}

if (!findings.length) {
  console.log(`[secret-scan] OK — ${roots.join(', ')} 에서 비밀정보·개인정보 패턴이 발견되지 않았습니다.`);
  process.exit(0);
}
console.log(`[secret-scan] 확인 필요 ${findings.length}건`);
for (const f of findings) console.log(`  ${relative('.', f.file)}:${f.line}  [${f.rule}]  ${f.match}`);
console.log('\n각 항목이 실제 비밀정보·개인정보가 아닌지 확인하고, 실제 값이면 제거한 뒤 해당 키를 재발급(폐기)하세요.');
process.exit(1);
