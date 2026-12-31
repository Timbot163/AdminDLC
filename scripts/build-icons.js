import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

/**
 * Рисует PNG-иконку AdminDLC 512×512 без внешних зависимостей:
 * logo-mark.svg повторяется в растре (скруглённый квадрат, буква A, оранжевая точка).
 * Запуск: npm run icons
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'site', 'assets');
const SIZE = 512;
const VIEW = 64; // координаты как в SVG
const SUBSAMPLES = 4;

const COLORS = {
  blue: [44, 59, 255],
  ink: [17, 22, 43],
  white: [255, 255, 255],
  orange: [255, 107, 58],
};

const ROUNDED_RECT = { cx: 32, cy: 32, half: 29, radius: 14, stroke: 1.5 };
const LETTER_A = [
  [16.5, 46],
  [29, 17.5],
  [35.6, 17.5],
  [48, 46],
  [39.6, 46],
  [37.3, 40.4],
  [27.2, 40.4],
  [24.9, 46],
];
const HOLE_A = [
  [29.9, 33.4],
  [35.6, 33.4],
  [32.7, 26.8],
];
const DOT = { cx: 47.5, cy: 17, radius: 6.5, stroke: 1.3 };

function insidePolygon(x, y, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    const intersects = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function roundedRectDistance(x, y) {
  const { cx, cy, half, radius } = ROUNDED_RECT;
  const dx = Math.abs(x - cx) - (half - radius);
  const dy = Math.abs(y - cy) - (half - radius);
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  return outside + Math.min(Math.max(dx, dy), 0) - radius;
}

/** Возвращает [r, g, b, a] (0..255) для точки в координатах 0..64. */
function sample(x, y) {
  // 1. Скруглённый квадрат: заливка + обводка.
  const rectDist = roundedRectDistance(x, y);
  if (rectDist > ROUNDED_RECT.stroke) return [0, 0, 0, 0];

  let r;
  let g;
  let b;
  if (rectDist >= -ROUNDED_RECT.stroke) {
    [r, g, b] = COLORS.ink;
  } else {
    [r, g, b] = COLORS.blue;
  }

  // 2. Буква A.
  if (insidePolygon(x, y, LETTER_A)) {
    [r, g, b] = COLORS.white;
    if (insidePolygon(x, y, HOLE_A)) [r, g, b] = COLORS.blue;
  }

  // 3. Оранжевая точка с обводкой.
  const dotDist = Math.hypot(x - DOT.cx, y - DOT.cy);
  if (dotDist <= DOT.radius + DOT.stroke) {
    [r, g, b] = dotDist >= DOT.radius - DOT.stroke ? COLORS.ink : COLORS.orange;
  }

  return [r, g, b, 255];
}

function render() {
  const pixels = Buffer.alloc(SIZE * SIZE * 4);
  const step = VIEW / SIZE;
  const total = SUBSAMPLES * SUBSAMPLES;

  for (let py = 0; py < SIZE; py += 1) {
    for (let px = 0; px < SIZE; px += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;

      for (let sy = 0; sy < SUBSAMPLES; sy += 1) {
        for (let sx = 0; sx < SUBSAMPLES; sx += 1) {
          const x = (px + (sx + 0.5) / SUBSAMPLES) * step;
          const y = (py + (sy + 0.5) / SUBSAMPLES) * step;
          const [sr, sg, sb, sa] = sample(x, y);
          const alpha = sa / 255;
          r += sr * alpha;
          g += sg * alpha;
          b += sb * alpha;
          a += sa;
        }
      }

      const index = (py * SIZE + px) * 4;
      const cover = a / 255; // 0..total — суммарное покрытие
      pixels[index] = cover > 0 ? Math.round(r / cover) : 0;
      pixels[index + 1] = cover > 0 ? Math.round(g / cover) : 0;
      pixels[index + 2] = cover > 0 ? Math.round(b / cover) : 0;
      pixels[index + 3] = Math.round(a / total);
    }
  }

  return pixels;
}

// ---------- Минимальный PNG-энкодер ----------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', compressed),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const pixels = render();
fs.mkdirSync(OUT_DIR, { recursive: true });
const target = path.join(OUT_DIR, 'icon-512.png');
fs.writeFileSync(target, encodePng(SIZE, SIZE, pixels));
console.log(`Иконка сохранена: ${path.relative(ROOT, target)} (${SIZE}×${SIZE})`);
