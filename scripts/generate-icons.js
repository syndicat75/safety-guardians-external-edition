import fs from 'fs';
import path from 'path';
import sharp from 'sharp';

// Exact replica of the user's provided safety shield + helmet + cross icon
const fullIconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <!-- Left shield clip -->
    <clipPath id="leftHalfClip">
      <rect x="0" y="0" width="256" height="512" />
    </clipPath>
    <!-- Right shield clip -->
    <clipPath id="rightHalfClip">
      <rect x="256" y="0" width="256" height="512" />
    </clipPath>
    <!-- Outer shield path clip for 2-color fill -->
    <clipPath id="shieldInnerClip">
      <path d="M 256 64
               C 360 64, 436 96, 436 150
               C 436 320, 360 415, 256 460
               C 152 415, 76 320, 76 150
               C 76 96, 152 64, 256 64 Z" />
    </clipPath>
    <!-- Soft shadow for helmet and cross -->
    <filter id="symbolShadow" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="8" stdDeviation="6" flood-color="#050a40" flood-opacity="0.3" />
    </filter>
  </defs>

  <!-- Solid / Squircle Background (Deep Blue #0220c4) -->
  <rect width="512" height="512" rx="96" fill="#0022cc" />

  <!-- Shield Group -->
  <g>
    <!-- Shield 2-Color Fill (Clipped to shield shape) -->
    <g clip-path="url(#shieldInnerClip)">
      <!-- Left Half: Vibrant Electric Blue -->
      <rect x="0" y="0" width="256" height="512" fill="#1466fa" />
      <!-- Right Half: Vibrant Royal Purple -->
      <rect x="256" y="0" width="256" height="512" fill="#631fe5" />
    </g>

    <!-- Thick Crisp White Shield Border -->
    <path d="M 256 64
             C 360 64, 436 96, 436 150
             C 436 320, 360 415, 256 460
             C 152 415, 76 320, 76 150
             C 76 96, 152 64, 256 64 Z"
          fill="none"
          stroke="#ffffff"
          stroke-width="16"
          stroke-linejoin="round" />
  </g>

  <!-- Symbols inside shield (Hardhat + Medical/Safety Cross) -->
  <g filter="url(#symbolShadow)" fill="#ffffff">
    <!-- 1. Safety Helmet (Hardhat) -->
    <!-- Helmet Dome Ribs/Panels -->
    <!-- Center panel -->
    <path d="M 230 192
             C 230 148, 238 120, 256 120
             C 274 120, 282 148, 282 192 Z" />
    
    <!-- Left panel -->
    <path d="M 222 192
             C 220 156, 196 142, 172 172
             C 166 180, 162 192, 160 192 Z" />

    <!-- Right panel -->
    <path d="M 290 192
             C 292 156, 316 142, 340 172
             C 346 180, 350 192, 352 192 Z" />

    <!-- Main Helmet Visor / Brim -->
    <path d="M 154 216
             C 150 216, 146 222, 146 227
             C 146 232, 152 234, 160 234
             L 352 234
             C 360 234, 366 232, 366 227
             C 366 222, 362 216, 358 216
             L 344 216
             C 344 200, 338 194, 332 194
             L 180 194
             C 174 194, 168 200, 168 216 Z" />

    <!-- 2. Medical / Safety Cross with Smooth Rounded Corners -->
    <path d="M 230 262
             C 230 256, 234 252, 240 252
             L 272 252
             C 278 252, 282 256, 282 262
             L 282 294
             L 314 294
             C 320 294, 328 298, 328 306
             L 328 334
             C 328 342, 320 346, 314 346
             L 282 346
             L 282 378
             C 282 384, 278 388, 272 388
             L 240 388
             C 234 388, 230 384, 230 378
             L 230 346
             L 198 346
             C 192 346, 184 342, 184 334
             L 184 306
             C 184 298, 192 294, 198 294
             L 230 294 Z" />
  </g>
</svg>`;

// Transparent variant for small favicon tabs
const transparentFaviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <clipPath id="shieldInnerClipT">
      <path d="M 256 36
               C 370 36, 452 70, 452 130
               C 452 316, 370 422, 256 472
               C 142 422, 60 316, 60 130
               C 60 70, 142 36, 256 36 Z" />
    </clipPath>
    <filter id="symbolShadowT" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="6" stdDeviation="6" flood-color="#050a40" flood-opacity="0.35" />
    </filter>
  </defs>

  <!-- Shield Group -->
  <g>
    <!-- Shield 2-Color Fill (Clipped) -->
    <g clip-path="url(#shieldInnerClipT)">
      <rect x="0" y="0" width="256" height="512" fill="#1466fa" />
      <rect x="256" y="0" width="256" height="512" fill="#631fe5" />
    </g>

    <!-- Thick Crisp White Shield Border -->
    <path d="M 256 36
             C 370 36, 452 70, 452 130
             C 452 316, 370 422, 256 472
             C 142 422, 60 316, 60 130
             C 60 70, 142 36, 256 36 Z"
          fill="none"
          stroke="#ffffff"
          stroke-width="18"
          stroke-linejoin="round" />
  </g>

  <!-- Symbols inside shield -->
  <g filter="url(#symbolShadowT)" fill="#ffffff">
    <!-- Helmet -->
    <path d="M 228 178
             C 228 130, 236 100, 256 100
             C 276 100, 284 130, 284 178 Z" />
    
    <path d="M 220 178
             C 218 138, 190 124, 164 156
             C 158 164, 154 178, 152 178 Z" />

    <path d="M 292 178
             C 294 138, 322 124, 348 156
             C 354 164, 358 178, 360 178 Z" />

    <path d="M 144 204
             C 140 204, 136 210, 136 216
             C 136 222, 142 225, 152 225
             L 360 225
             C 370 225, 376 222, 376 216
             C 376 210, 372 204, 368 204
             L 352 204
             C 352 186, 346 180, 338 180
             L 174 180
             C 166 180, 160 186, 160 204 Z" />

    <!-- Medical/Safety Cross -->
    <path d="M 226 256
             C 226 248, 232 244, 238 244
             L 274 244
             C 280 244, 286 248, 286 256
             L 286 292
             L 322 292
             C 330 292, 338 298, 338 306
             L 338 338
             C 338 346, 330 352, 322 352
             L 286 352
             L 286 388
             C 286 396, 280 400, 274 400
             L 238 400
             C 232 400, 226 396, 226 388
             L 226 352
             L 190 352
             C 182 352, 174 346, 174 338
             L 174 306
             C 174 298, 182 292, 190 292
             L 226 292 Z" />
  </g>
</svg>`;

async function run() {
  const publicDir = path.resolve('public');
  if (!fs.existsSync(publicDir)) {
    fs.mkdirSync(publicDir, { recursive: true });
  }

  // 1. Write SVG masters
  fs.writeFileSync(path.join(publicDir, 'favicon.svg'), transparentFaviconSvg, 'utf8');
  fs.writeFileSync(path.join(publicDir, 'app-icon.svg'), fullIconSvg, 'utf8');

  const fullBuffer = Buffer.from(fullIconSvg);
  const transBuffer = Buffer.from(transparentFaviconSvg);

  // 2. Generate PNGs
  console.log('Generating 512x512 PNGs...');
  await sharp(fullBuffer)
    .resize(512, 512)
    .png()
    .toFile(path.join(publicDir, 'icon-512.png'));

  await sharp(fullBuffer)
    .resize(512, 512)
    .png()
    .toFile(path.join(publicDir, 'favicon-512.png'));

  console.log('Generating 192x192 PNGs...');
  await sharp(fullBuffer)
    .resize(192, 192)
    .png()
    .toFile(path.join(publicDir, 'icon-192.png'));

  await sharp(fullBuffer)
    .resize(192, 192)
    .png()
    .toFile(path.join(publicDir, 'favicon-192.png'));

  console.log('Generating Apple Touch Icon 180x180...');
  await sharp(fullBuffer)
    .resize(180, 180)
    .png()
    .toFile(path.join(publicDir, 'apple-touch-icon.png'));

  console.log('Generating Main favicon.png...');
  await sharp(fullBuffer)
    .resize(256, 256)
    .png()
    .toFile(path.join(publicDir, 'favicon.png'));

  console.log('Generating 32x32 and 16x16 Favicons...');
  await sharp(fullBuffer)
    .resize(32, 32)
    .png()
    .toFile(path.join(publicDir, 'favicon-32x32.png'));

  await sharp(fullBuffer)
    .resize(16, 16)
    .png()
    .toFile(path.join(publicDir, 'favicon-16x16.png'));

  // 3. Generate Multi-size ICO
  const png16 = await sharp(fullBuffer).resize(16, 16).png().toBuffer();
  const png32 = await sharp(fullBuffer).resize(32, 32).png().toBuffer();
  const png48 = await sharp(fullBuffer).resize(48, 48).png().toBuffer();

  const icoBuffer = createIco([
    { width: 16, height: 16, buffer: png16 },
    { width: 32, height: 32, buffer: png32 },
    { width: 48, height: 48, buffer: png48 }
  ]);
  fs.writeFileSync(path.join(publicDir, 'favicon.ico'), icoBuffer);
  console.log('favicon.ico generated successfully.');

  // 4. Update manifest.json & site.webmanifest
  const manifest = {
    name: 'SAFETY GUARDIANS | 안전보건 점검 자동화',
    short_name: 'SAFETY GUARDIANS',
    description: '안전보건 점검 및 리스크 관리 자동화 시스템',
    start_url: '/',
    display: 'standalone',
    background_color: '#0022cc',
    theme_color: '#0022cc',
    icons: [
      {
        src: '/favicon.png?v=3',
        sizes: '256x256',
        type: 'image/png'
      },
      {
        src: '/favicon-192.png?v=3',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any maskable'
      },
      {
        src: '/favicon-512.png?v=3',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any maskable'
      }
    ]
  };

  fs.writeFileSync(path.join(publicDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  fs.writeFileSync(path.join(publicDir, 'site.webmanifest'), JSON.stringify(manifest, null, 2), 'utf8');
  console.log('Manifest files updated successfully.');
}

function createIco(images) {
  const numImages = images.length;
  const headerSize = 6;
  const dirEntrySize = 16;
  let offset = headerSize + numImages * dirEntrySize;

  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0); // Reserved
  header.writeUInt16LE(1, 2); // 1 = ICO
  header.writeUInt16LE(numImages, 4); // Number of images

  const dirEntries = [];
  for (const img of images) {
    const entry = Buffer.alloc(dirEntrySize);
    entry.writeUInt8(img.width === 256 ? 0 : img.width, 0);
    entry.writeUInt8(img.height === 256 ? 0 : img.height, 1);
    entry.writeUInt8(0, 2); // Color palette
    entry.writeUInt8(0, 3); // Reserved
    entry.writeUInt16LE(1, 4); // Color planes
    entry.writeUInt16LE(32, 6); // Bits per pixel
    entry.writeUInt32LE(img.buffer.length, 8); // Size of image data
    entry.writeUInt32LE(offset, 12); // Offset of image data
    dirEntries.push(entry);
    offset += img.buffer.length;
  }

  return Buffer.concat([header, ...dirEntries, ...images.map(img => img.buffer)]);
}

run().catch(console.error);
