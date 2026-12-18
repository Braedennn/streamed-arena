import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const androidRes = join(root, 'android', 'app', 'src', 'main', 'res');

// Custom outlined, forward-leaning S. Keeping the letter as a path makes every
// export identical and avoids depending on fonts installed on the build machine.
const S_PATH = 'M735.41 276.84 714.6 382.92Q676.66 364.12 639.73 354.89Q602.81 345.66 567.56 345.66Q519.22 345.66 492.19 360.77Q465.17 375.87 465.17 402.73Q465.17 419.85 477.09 429.42Q489 438.99 526.27 448.05L579.31 461.14Q645.78 477.93 676.83 509.65Q707.88 541.37 707.88 591.73Q707.88 673.3 645.94 722.65Q584.01 772 479.6 772Q430.93 772 382.76 762.94Q334.58 753.87 288.59 736.08L309.07 626.98Q353.72 652.83 395.85 665.58Q437.98 678.34 478.93 678.34Q523.25 678.34 550.94 660.21Q578.64 642.08 578.64 613.89Q578.64 595.42 566.22 585.18Q553.79 574.94 511.83 564.2L459.13 551.11Q400.72 536.67 372.18 505.45Q343.65 474.23 343.65 424.55Q343.65 346.33 403.57 299.17Q463.49 252 564.87 252Q605.49 252 648.29 258.21Q691.1 264.42 735.41 276.84Z';

function iconSvg({ shape = 'rounded', symbol = true } = {}) {
  const rounded = shape === 'rounded';
  const circle = shape === 'circle';
  const full = shape === 'full';
  const tile = rounded
    ? '<rect x="32" y="28" width="960" height="960" rx="220"/>'
    : circle
      ? '<circle cx="512" cy="512" r="496"/>'
      : '<rect width="1024" height="1024"/>';
  const border = rounded
    ? '<rect x="38" y="34" width="948" height="948" rx="214"/>'
    : circle
      ? '<circle cx="512" cy="512" r="489"/>'
      : '<rect x="7" y="7" width="1010" height="1010" rx="0"/>';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="arena-red" x1="12%" y1="4%" x2="88%" y2="96%">
      <stop offset="0" stop-color="#ff4255"/>
      <stop offset="0.28" stop-color="#ed1c32"/>
      <stop offset="0.64" stop-color="#bd0a23"/>
      <stop offset="1" stop-color="#680416"/>
    </linearGradient>
    <radialGradient id="arena-light" cx="25%" cy="12%" r="92%">
      <stop offset="0" stop-color="#ffabb5" stop-opacity="0.46"/>
      <stop offset="0.32" stop-color="#ff4659" stop-opacity="0.14"/>
      <stop offset="1" stop-color="#3a000c" stop-opacity="0.36"/>
    </radialGradient>
    <linearGradient id="lower-shade" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0.46" stop-color="#260008" stop-opacity="0"/>
      <stop offset="1" stop-color="#260008" stop-opacity="0.48"/>
    </linearGradient>
    <linearGradient id="rim" x1="8%" y1="0" x2="88%" y2="100%">
      <stop offset="0" stop-color="#ffd5da" stop-opacity="0.86"/>
      <stop offset="0.22" stop-color="#ff7181" stop-opacity="0.52"/>
      <stop offset="0.62" stop-color="#ff2b42" stop-opacity="0.12"/>
      <stop offset="1" stop-color="#3b000d" stop-opacity="0.84"/>
    </linearGradient>
    <linearGradient id="letter" x1="0" y1="0" x2="0.18" y2="1">
      <stop offset="0" stop-color="#ffffff"/>
      <stop offset="0.52" stop-color="#fffdfd"/>
      <stop offset="1" stop-color="#ffdce2"/>
    </linearGradient>
    <linearGradient id="signal" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#ffb5bf" stop-opacity="0.26"/>
      <stop offset="0.5" stop-color="#ffffff" stop-opacity="0.78"/>
      <stop offset="1" stop-color="#ffb5bf" stop-opacity="0.26"/>
    </linearGradient>
    <linearGradient id="glass" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.2"/>
      <stop offset="0.55" stop-color="#ffffff" stop-opacity="0.025"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
    </linearGradient>
    <filter id="tile-shadow" x="-25%" y="-25%" width="150%" height="165%">
      <feDropShadow dx="0" dy="24" stdDeviation="25" flood-color="#160107" flood-opacity="0.72"/>
    </filter>
    <filter id="letter-shadow" x="-35%" y="-30%" width="170%" height="175%">
      <feDropShadow dx="0" dy="19" stdDeviation="13" flood-color="#4a000e" flood-opacity="0.72"/>
    </filter>
    <filter id="soft-glow" x="-60%" y="-60%" width="220%" height="220%">
      <feGaussianBlur stdDeviation="16"/>
    </filter>
    <filter id="signal-glow" x="-80%" y="-40%" width="260%" height="180%">
      <feGaussianBlur stdDeviation="8"/>
    </filter>
    <clipPath id="tile-clip">${tile}</clipPath>
    <path id="arena-s" d="${S_PATH}"/>
  </defs>
  ${shape === 'foreground' ? '' : `<g${full ? '' : ' filter="url(#tile-shadow)"'}><g fill="url(#arena-red)">${tile}</g></g>`}
  ${shape === 'foreground' ? '' : `<g clip-path="url(#tile-clip)">
    <g fill="url(#arena-light)">${tile}</g>
    <path d="M-180 934 850-96h240L60 1174Z" fill="#3b000d" opacity="0.18"/>
    <path d="M-220 604 424-40h160L-60 804Z" fill="#ffffff" opacity="0.055"/>
    <path d="M680-80 1104 344v190L490-80Z" fill="#ff7281" opacity="0.08"/>
    <ellipse cx="512" cy="524" rx="363" ry="336" fill="none" stroke="#ff9aa6" stroke-width="3" opacity="0.15"/>
    <ellipse cx="512" cy="524" rx="316" ry="291" fill="none" stroke="#660014" stroke-width="18" opacity="0.13"/>
    <ellipse cx="512" cy="520" rx="250" ry="226" fill="#ff5365" opacity="0.12" filter="url(#soft-glow)"/>
    <path d="M-40-20h1104v196C760 52 348 48-40 326Z" fill="url(#glass)"/>
    <rect width="1024" height="1024" fill="url(#lower-shade)"/>
  </g>`}
  ${symbol ? `<g fill="none" stroke-linecap="round">
    <path d="M253 340C156 442 156 582 253 684M771 340C868 442 868 582 771 684" stroke="#ffccd2" stroke-width="25" opacity="0.24" filter="url(#signal-glow)"/>
    <path d="M253 340C156 442 156 582 253 684M771 340C868 442 868 582 771 684" stroke="url(#signal)" stroke-width="13" opacity="0.68"/>
  </g>
  <use href="#arena-s" fill="#ffdae0" opacity="0.38" filter="url(#soft-glow)"/>
  <use href="#arena-s" fill="url(#letter)" filter="url(#letter-shadow)"/>
  <use href="#arena-s" fill="none" stroke="#ffffff" stroke-width="2" stroke-opacity="0.44"/>` : ''}
  ${shape === 'foreground' || full ? '' : `<g fill="none" stroke="url(#rim)" stroke-width="5">${border}</g>`}
  ${rounded ? '<path d="M250 40H724" fill="none" stroke="#ffffff" stroke-width="4" stroke-linecap="round" opacity="0.3"/>' : ''}
</svg>`;
}

function png(size, input, opaque = false) {
  const image = sharp(input)
    .resize(size, size, { fit: 'fill', kernel: sharp.kernel.lanczos3 });
  if (opaque) image.removeAlpha();
  return image
    .png({ compressionLevel: 9, adaptiveFiltering: true })
    .toBuffer();
}

async function writePng(path, size, svg, opaque = false) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, await png(size, Buffer.from(svg), opaque));
}

// Small Windows icon entries are stored as raw BGRA bitmaps for compatibility
// with older shell and installer tooling; the large entries remain PNGs.
function bmpPngReplacement(buffer, size) {
  return sharp(buffer).ensureAlpha().raw().toBuffer().then((rgba) => {
    const xor = Buffer.alloc(size * size * 4);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const source = ((size - 1 - y) * size + x) * 4;
        const target = (y * size + x) * 4;
        xor[target] = rgba[source + 2];
        xor[target + 1] = rgba[source + 1];
        xor[target + 2] = rgba[source];
        xor[target + 3] = rgba[source + 3];
      }
    }
    const header = Buffer.alloc(40);
    header.writeUInt32LE(40, 0);
    header.writeInt32LE(size, 4);
    header.writeInt32LE(size * 2, 8);
    header.writeUInt16LE(1, 12);
    header.writeUInt16LE(32, 14);
    header.writeUInt32LE(xor.length, 20);
    return Buffer.concat([header, xor, Buffer.alloc(size * size / 8)]);
  });
}

async function makeIco(svg) {
  const sizes = [256, 64, 48, 32, 24, 16];
  const blobs = [];
  for (const size of sizes) {
    const data = await png(size, Buffer.from(svg));
    blobs.push({ size, data: size <= 48 ? await bmpPngReplacement(data, size) : data });
  }
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(blobs.length, 4);
  const entries = [];
  let offset = 6 + blobs.length * 16;
  for (const blob of blobs) {
    const entry = Buffer.alloc(16);
    entry[0] = blob.size === 256 ? 0 : blob.size;
    entry[1] = blob.size === 256 ? 0 : blob.size;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(blob.data.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += blob.data.length;
  }
  return Buffer.concat([header, ...entries, ...blobs.map((blob) => blob.data)]);
}

const roundedIcon = iconSvg();
mkdirSync(join(root, 'assets', 'branding'), { recursive: true });
writeFileSync(join(root, 'assets', 'branding', 'streamed-arena-icon.svg'), roundedIcon);
await writePng(join(root, 'assets', 'branding', 'streamed-arena-tv-icon.png'), 1024, roundedIcon);
await writePng(join(root, 'ios', 'App', 'App', 'Assets.xcassets', 'AppIcon.appiconset', 'AppIcon-512@2x.png'), 1024, iconSvg({ shape: 'full' }), true);
await writePng(join(root, 'assets', 'branding', 'streamed-arena-touch-icon.png'), 180, iconSvg({ shape: 'full' }), true);

const densities = [
  ['mdpi', 48, 108],
  ['hdpi', 72, 162],
  ['xhdpi', 96, 216],
  ['xxhdpi', 144, 324],
  ['xxxhdpi', 192, 432],
];
for (const [density, launcherSize, adaptiveSize] of densities) {
  const directory = join(androidRes, `mipmap-${density}`);
  await writePng(join(directory, 'ic_launcher.png'), launcherSize, roundedIcon);
  await writePng(join(directory, 'ic_launcher_round.png'), launcherSize, iconSvg({ shape: 'circle' }));
  await writePng(join(directory, 'ic_launcher_foreground.png'), adaptiveSize, iconSvg({ shape: 'foreground' }));
  await writePng(join(directory, 'ic_launcher_background.png'), adaptiveSize, iconSvg({ shape: 'full', symbol: false }));
}

const adaptiveXml = () => `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@mipmap/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
`;
writeFileSync(join(androidRes, 'mipmap-anydpi-v26', 'ic_launcher.xml'), adaptiveXml());
writeFileSync(join(androidRes, 'mipmap-anydpi-v26', 'ic_launcher_round.xml'), adaptiveXml());
writeFileSync(join(androidRes, 'values', 'ic_launcher_background.xml'), `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#BD0A23</color>
</resources>
`);
writeFileSync(join(androidRes, 'drawable', 'ic_launcher_background.xml'), `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp" android:height="108dp"
    android:viewportWidth="1024" android:viewportHeight="1024">
    <path android:fillColor="#E0202F" android:pathData="M0,0h1024v1024h-1024z"/>
    <path android:fillColor="#26FFFFFF" android:pathData="M0,640L640,0h160L0,800z"/>
    <path android:fillColor="#3D070405" android:pathData="M0,1024L1024,0v1024z"/>
</vector>
`);
writeFileSync(join(androidRes, 'drawable-v24', 'ic_launcher_foreground.xml'), `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp" android:height="108dp"
    android:viewportWidth="1024" android:viewportHeight="1024">
    <path android:fillColor="#FFFFFFFF" android:pathData="${S_PATH}"/>
</vector>
`);

writeFileSync(join(root, 'electron', 'icon.ico'), await makeIco(roundedIcon));

const preview = sharp({
  create: { width: 1280, height: 720, channels: 4, background: '#08090c' },
});
const previewIcon = await png(512, Buffer.from(roundedIcon));
const previewLabel = Buffer.from(`<svg width="640" height="512" xmlns="http://www.w3.org/2000/svg">
  <text x="0" y="218" fill="#ffffff" font-family="Arial,Helvetica,sans-serif" font-size="72" font-weight="800" letter-spacing="2">STREAMED</text>
  <text x="2" y="286" fill="#9a9ca8" font-family="Arial,Helvetica,sans-serif" font-size="39" font-weight="400" letter-spacing="7">ARENA TV</text>
  <rect x="2" y="332" width="72" height="5" rx="2.5" fill="#e0202f"/>
  <text x="2" y="382" fill="#686b78" font-family="Arial,Helvetica,sans-serif" font-size="20" letter-spacing="3">LIVE SPORTS. BIG SCREEN.</text>
</svg>`);
writeFileSync(join(root, 'assets', 'branding', 'streamed-arena-tv-preview.png'), await preview
  .composite([
    { input: previewIcon, left: 88, top: 104 },
    { input: previewLabel, left: 660, top: 104 },
  ])
  .png({ compressionLevel: 9 })
  .toBuffer());

console.log('Streamed Arena TV branding exported:');
console.log('  Vector master: assets/branding/streamed-arena-icon.svg');
console.log('  PNG master:    assets/branding/streamed-arena-tv-icon.png');
console.log('  Preview:       assets/branding/streamed-arena-tv-preview.png');
console.log('  Android:       adaptive, round and legacy icons at all densities');
console.log('  Apple:         iOS 1024px and web 180px icons');
console.log('  Windows:       electron/icon.ico (16–256px)');
