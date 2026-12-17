#!/usr/bin/env node
/**
 * Generates every icon the app needs from pure code — no binary asset is
 * hand-authored, which keeps the repo "zero external assets" (see
 * TECHNICAL_DESIGN.md §2.1). Output (all committed to git):
 *
 *   src-tauri/icons/32x32.png, 128x128.png, 128x128@2x.png   bundle + default window icon
 *   src-tauri/icons/icon.png                                 1024px source
 *   src-tauri/icons/icon.ico                                 Windows (BMP frames + PNG 256)
 *   src-tauri/icons/icon.icns                                macOS (via `iconutil`, macOS only)
 *   src-tauri/icons/tray.png, tray@2x.png                    macOS template tray silhouette
 *
 * Usage: npm run icons
 */
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync, rmSync, mkdtempSync, copyFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(root, 'src-tauri/icons');

/* ------------------------------------------------------------------ */
/* Geometry helpers (unit square coordinates, 0..1)                    */
/* ------------------------------------------------------------------ */
const inCircle = (u, v, cx, cy, r) => (u - cx) ** 2 + (v - cy) ** 2 <= r * r;
const inEllipse = (u, v, cx, cy, rx, ry) => ((u - cx) / rx) ** 2 + ((v - cy) / ry) ** 2 <= 1;
const inRoundRect = (u, v, x0, y0, x1, y1, r) => {
  if (u < x0 || u > x1 || v < y0 || v > y1) return false;
  const cx = Math.max(x0 + r, Math.min(u, x1 - r));
  const cy = Math.max(y0 + r, Math.min(v, y1 - r));
  return (u - cx) ** 2 + (v - cy) ** 2 <= r * r;
};
const inTriangle = (u, v, [ax, ay], [bx, by], [cx, cy]) => {
  const d1 = (u - bx) * (ay - by) - (ax - bx) * (v - by);
  const d2 = (u - cx) * (by - cy) - (bx - cx) * (v - cy);
  const d3 = (u - ax) * (cy - ay) - (cx - ax) * (v - ay);
  const neg = d1 < 0 || d2 < 0 || d3 < 0;
  const pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
};
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

/* ------------------------------------------------------------------ */
/* Siamese cat face (matches the `siamese-cat` rig palette)            */
/* ------------------------------------------------------------------ */
const CREAM = hex('#F1DCC2');
const SEAL = hex('#4A3126');
const BLUE = hex('#58B4F0');
const INK = hex('#0E141B');
const PINK = hex('#D9907F');
const BG = hex('#101216');
const HEAD = { cx: 0.5, cy: 0.575, r: 0.275 };
const EAR_L = [[0.235, 0.545], [0.285, 0.2], [0.505, 0.335]];
const EAR_R = [[0.765, 0.545], [0.715, 0.2], [0.495, 0.335]];
const INNER_L = [[0.292, 0.468], [0.317, 0.278], [0.437, 0.348]];
const INNER_R = [[0.708, 0.468], [0.683, 0.278], [0.563, 0.348]];
const EYES = [
  { cx: 0.405, cy: 0.575, rx: 0.052, ry: 0.045 },
  { cx: 0.595, cy: 0.575, rx: 0.052, ry: 0.045 },
];

/** Full-colour app icon: dark rounded tile + seal-point cat face. */
function appIcon(u, v) {
  let r = 0, g = 0, b = 0, a = 0;
  const over = (c, alpha) => {
    if (alpha <= 0) return;
    r = c[0] * alpha + r * (1 - alpha);
    g = c[1] * alpha + g * (1 - alpha);
    b = c[2] * alpha + b * (1 - alpha);
    a = alpha + a * (1 - alpha);
  };
  if (inRoundRect(u, v, 0, 0, 1, 1, 0.225)) over(BG, 1);
  if (inTriangle(u, v, ...EAR_L) || inTriangle(u, v, ...EAR_R)) over(CREAM, 1);
  if (inCircle(u, v, HEAD.cx, HEAD.cy, HEAD.r)) {
    over(CREAM, 1);
    // seal-point mask: radial fade centred on the muzzle
    const d = Math.hypot(u - 0.5, v - 0.64);
    const t = Math.max(0, Math.min(1, (d - 0.12) / 0.17));
    over(SEAL, 0.95 * (1 - t * t * (3 - 2 * t)));
  }
  if (inTriangle(u, v, ...INNER_L) || inTriangle(u, v, ...INNER_R)) over(PINK, 0.9);
  for (const e of EYES) {
    if (inEllipse(u, v, e.cx, e.cy, e.rx, e.ry)) over(BLUE, 1);
    if (inEllipse(u, v, e.cx, e.cy, e.rx * 0.27, e.ry * 0.82)) over(INK, 1);
    if (inCircle(u, v, e.cx - e.rx * 0.34, e.cy - e.ry * 0.36, e.rx * 0.2)) over([255, 255, 255], 0.92);
  }
  if (inTriangle(u, v, [0.472, 0.668], [0.528, 0.668], [0.5, 0.70])) over(hex('#8C5A4C'), 1);
  return [r, g, b, a];
}

/** Monochrome tray silhouette (alpha only, drawn black for template-image use). */
function trayIcon(u, v) {
  const s = 1.18; // scale up a little: trays have lots of padding
  const x = (u - 0.5) * s + 0.5;
  const y = (v - 0.5) * s + 0.5;
  if (inCircle(x, y, HEAD.cx, HEAD.cy, HEAD.r) || inTriangle(x, y, ...EAR_L) || inTriangle(x, y, ...EAR_R)) {
    for (const e of EYES) if (inEllipse(x, y, e.cx, e.cy, e.rx * 0.9, e.ry * 1.5)) return [0, 0, 0, 0];
    return [0, 0, 0, 1];
  }
  return [0, 0, 0, 0];
}

/* ------------------------------------------------------------------ */
/* Rasterizer (supersampled) + PNG/ICO encoders                        */
/* ------------------------------------------------------------------ */
function render(size, paint, ss = 4) {
  const px = Buffer.alloc(size * size * 4);
  const n = ss * ss;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const c = paint((x + (sx + 0.5) / ss) / size, (y + (sy + 0.5) / ss) / size);
          r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3];
        }
      }
      const i = (y * size + x) * 4;
      const A = a / n;
      px[i] = a > 0 ? Math.round(r / a) : 0;
      px[i + 1] = a > 0 ? Math.round(g / a) : 0;
      px[i + 2] = a > 0 ? Math.round(b / a) : 0;
      px[i + 3] = Math.round(A * 255);
    }
  }
  return px;
}

const CRC_TABLE = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
const crc32 = (buf) => {
  let c = -1;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};

function png(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 32-bit BGRA BMP frame (bottom-up) + all-zero AND mask, as Windows expects in .ico. */
function icoBmpFrame(size, rgba) {
  const stride = size * 4;
  const maskStride = Math.ceil(size / 32) * 4;
  const header = Buffer.alloc(40);
  header.writeInt32LE(size, 0); header.writeInt32LE(size * 2, 4);
  header.writeInt16LE(1, 12); header.writeInt16LE(32, 14); header.writeInt32LE(stride * size, 20);
  const px = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y++) {
    const src = (size - 1 - y) * stride;
    for (let x = 0; x < size; x++) {
      const s = src + x * 4, d = y * stride + x * 4;
      px[d] = rgba[s + 2]; px[d + 1] = rgba[s + 1]; px[d + 2] = rgba[s]; px[d + 3] = rgba[s + 3];
    }
  }
  return Buffer.concat([header, px, Buffer.alloc(maskStride * size)]);
}

function ico(frames) {
  const dir = Buffer.alloc(6 + 16 * frames.length);
  dir.writeUInt16LE(1, 2); dir.writeUInt16LE(frames.length, 4);
  let offset = dir.length;
  frames.forEach(({ size, data }, i) => {
    const e = 6 + i * 16;
    dir[e] = size >= 256 ? 0 : size; dir[e + 1] = size >= 256 ? 0 : size;
    dir.writeUInt16LE(1, e + 4); dir.writeUInt16LE(32, e + 6);
    dir.writeUInt32LE(data.length, e + 8); dir.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  return Buffer.concat([dir, ...frames.map((f) => f.data)]);
}

/* ------------------------------------------------------------------ */
const cache = new Map();
const raster = (size, paint) => {
  const key = `${paint.name}:${size}`;
  if (!cache.has(key)) cache.set(key, render(size, paint, size >= 512 ? 3 : 4));
  return cache.get(key);
};
const write = (name, buf) => {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(resolve(outDir, name), buf);
  console.log(`  icons/${name}  ${buf.length} B`);
};

console.log('Generating icons (pure code, no external assets)');
for (const [name, size] of [['32x32.png', 32], ['128x128.png', 128], ['128x128@2x.png', 256], ['icon.png', 1024]]) {
  write(name, png(size, raster(size, appIcon)));
}
write('tray.png', png(22, raster(22, trayIcon)));
write('tray@2x.png', png(44, raster(44, trayIcon)));

write('icon.ico', ico([
  { size: 16, data: icoBmpFrame(16, raster(16, appIcon)) },
  { size: 32, data: icoBmpFrame(32, raster(32, appIcon)) },
  { size: 48, data: icoBmpFrame(48, raster(48, appIcon)) },
  { size: 256, data: png(256, raster(256, appIcon)) },
]));

if (process.platform === 'darwin') {
  const iconset = resolve(mkdtempSync(resolve(tmpdir(), 'pet-agent-iconset-')), 'icon.iconset');
  mkdirSync(iconset);
  const spec = { 16: '16x16', 32: '32x32', 128: '128x128', 256: '256x256', 512: '512x512' };
  const put = (size, name) => writeFileSync(resolve(iconset, `icon_${name}.png`), png(size, raster(size, appIcon)));
  for (const [size, name] of Object.entries(spec)) put(Number(size), name);
  put(32, '16x16@2x'); put(64, '32x32@2x'); put(256, '128x128@2x'); put(512, '256x256@2x'); put(1024, '512x512@2x');
  try {
    execFileSync('iconutil', ['-c', 'icns', iconset, '-o', resolve(outDir, 'icon.icns')]);
    console.log('  icons/icon.icns');
  } catch (err) {
    if (!existsSync(resolve(outDir, 'icon.icns'))) {
      console.warn('  ! iconutil failed, falling back to a 1024px PNG named icon.icns (re-run on macOS)');
      copyFileSync(resolve(outDir, 'icon.png'), resolve(outDir, 'icon.icns'));
    }
    console.warn(String(err.message).split('\n')[0]);
  } finally {
    rmSync(resolve(iconset, '..'), { recursive: true, force: true });
  }
}
