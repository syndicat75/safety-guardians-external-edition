/**
 * @file logoImage.ts
 * @description 회사 로고 이미지를 Firestore 저장용 data URL(최대 512px, PNG/JPEG)로 축소합니다.
 */
export async function readLogoAsDataUrl(file: File, maxSize = 512): Promise<string> {
  if (!/^image\/(png|jpeg|jpg|webp|svg\+xml)$/i.test(file.type)) {
    throw new Error('PNG, JPG, WEBP, SVG 이미지 파일만 사용할 수 있습니다.');
  }
  if (file.size > 5 * 1024 * 1024) throw new Error('로고 파일은 5MB 이하만 가능합니다.');
  const original = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('이미지를 읽을 수 없습니다.'));
    reader.readAsDataURL(file);
  });
  if (file.type === 'image/svg+xml') {
    if (original.length > 300_000) throw new Error('SVG 로고는 약 200KB 이하만 가능합니다.');
    return original;
  }
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('이미지를 불러올 수 없습니다.'));
    el.src = original;
  });
  const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return original;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  let out = canvas.toDataURL('image/png');
  if (out.length > 300_000) out = canvas.toDataURL('image/jpeg', 0.85);
  if (out.length > 400_000) throw new Error('로고 이미지가 너무 큽니다. 더 작은 이미지를 사용해 주세요.');
  return out;
}
