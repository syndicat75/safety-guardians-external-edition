/** Shared PDF evidence support. Existing photo records remain unchanged. */
import { authorizedFetch } from './authorizedFetch';
export const PDF_MAX_BYTES = 3 * 1024 * 1024;
export const EVIDENCE_ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf,.pdf';
export function isPdfFile(file: File): boolean {
  return file.type.toLowerCase() === 'application/pdf' || (!file.type && /\.pdf$/i.test(file.name));
}
export function isPdfAttachment(value: any): boolean {
  if (!value) return false;
  if (typeof value === 'string') return /[?&]pdfToken=/.test(value) || value.startsWith('data:application/pdf;');
  return String(value.mimeType || '').toLowerCase() === 'application/pdf' || /\.pdf$/i.test(value.fileName || '') || Boolean(pdfAttachmentUrl(value));
}
export function pdfAttachmentUrl(value: any): string {
  const candidates = typeof value === 'string' ? [value] : [value?.proxyUrl, value?.downloadUrl, value?.downloadURL, value?.imageData, value?.dataUrl, value?.src, value?.url, value?.remoteUrl];
  return candidates.find(url => typeof url === 'string' && url.startsWith('/api/google-drive/photo?') && /[?&]pdfToken=/.test(url)) || '';
}
export function pdfAttachmentName(value: any): string {
  if (typeof value === 'object' && /\.pdf$/i.test(value?.fileName || '')) return String(value.fileName);
  try { return new URL(pdfAttachmentUrl(value), 'https://local.invalid').searchParams.get('name') || '첨부문서.pdf'; } catch { return '첨부문서.pdf'; }
}
export async function readPdfDataUrl(file: File): Promise<string> {
  if (!isPdfFile(file) || !/\.pdf$/i.test(file.name)) throw new Error('PDF 파일만 선택해 주세요.');
  if (!file.size || file.size > PDF_MAX_BYTES) throw new Error('PDF는 파일당 최대 3MB까지 첨부할 수 있습니다.');
  const head = new Uint8Array(await file.slice(0, 5).arrayBuffer());
  if (String.fromCharCode(...head) !== '%PDF-') throw new Error('유효한 PDF 파일이 아닙니다.');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^;]*;base64,/, 'data:application/pdf;base64,'));
    reader.onerror = () => reject(new Error('PDF 파일을 읽을 수 없습니다.'));
    reader.readAsDataURL(file);
  });
}
export async function uploadPdfAttachment(file: File, context: { inspectionId: string; itemId: string; quarter: string; workplaceName: string }): Promise<string> {
  const res = await authorizedFetch('/api/google-drive/upload', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...context, fileName: file.name, base64Image: await readPdfDataUrl(file) })
  });
  const result = await res.json().catch(() => ({}));
  if (!res.ok || !pdfAttachmentUrl(result)) throw new Error(result.message || 'PDF 업로드에 실패했습니다.');
  return result.proxyUrl;
}
