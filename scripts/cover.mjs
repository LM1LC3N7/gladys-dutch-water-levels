// -----------------------------------------------------------------------------
// Generates cover.png (800×534, the store size): a dusk sky over a dyke and
// the sea, a tide gauge with its graduations standing in the water, and a
// card with a level curve (measured, then forecast in dashes). No logo: the
// only one is the logo of the Dutch State, which no licence lets us use (see
// TODO.md "Decisions"). Colours of its own.
// Plain Node (zlib), no dependency. Run: npm run cover
// -----------------------------------------------------------------------------

import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const WIDTH = 800;
const HEIGHT = 534;

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return c >>> 0;
});

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) {
    c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * Math.min(1, Math.max(0, t))));

const SKY_TOP = [26, 38, 74];
const SKY_LOW = [238, 160, 110];
const SEA = [24, 70, 104];
const DEEP = [10, 34, 58];
const DYKE = [62, 104, 62];
const GAUGE = [246, 246, 240];
const MARK = [200, 40, 40];
const CARD = [14, 24, 38];
const MEASURED = [96, 200, 240];
const FORECAST = [255, 196, 90];

function roundedBox(x, y, cx, cy, halfW, halfH, radius) {
  const dx = Math.max(Math.abs(x - cx) - halfW + radius, 0);
  const dy = Math.max(Math.abs(y - cy) - halfH + radius, 0);
  return Math.hypot(dx, dy) - radius;
}

/** The water surface at column x (waves). */
const surface = (x) => 330 + 6 * Math.sin(x / 26) + 3 * Math.sin(x / 9 + 1);

/** The level curve of the card, over its width (0..1): a tide. */
const curve = (t) => 300 - 50 * Math.sin(t * Math.PI * 3.2 + 0.6);

function pixel(x, y) {
  let color = mix(SKY_TOP, SKY_LOW, y / 320);
  // The sun low on the horizon.
  const sun = Math.hypot(x - 150, y - 300);
  if (sun < 46) color = mix([255, 220, 150], color, sun / 60);
  // The dyke on the left, green, with its slope.
  if (y > 270 - Math.max(0, 120 - x) * 0.4 && x < 260 && y < surface(x) + 4) {
    color = mix(DYKE, [40, 70, 40], (y - 240) / 100);
  }
  // The sea.
  if (y >= surface(x)) {
    color = mix(SEA, DEEP, (y - 330) / 200);
    if ((x + Math.round(y * 1.7)) % 47 < 3 && y < 420) color = mix(color, [200, 220, 240], 0.35);
  }
  // The tide gauge: a white board with red graduations, half in the water.
  if (Math.abs(x - 300) < 18 && y > 140 && y < 470) {
    color = y >= surface(x) ? mix(GAUGE, SEA, 0.55) : GAUGE;
    if ((y - 140) % 24 < 4 && x < 306) color = y >= surface(x) ? mix(MARK, SEA, 0.55) : MARK;
    if ((y - 140) % 96 < 8 && x < 314) color = y >= surface(x) ? mix(MARK, SEA, 0.55) : MARK;
  }
  if (Math.abs(x - 300) < 4 && y >= 470 && y < 534) color = mix(GAUGE, DEEP, 0.6);
  // The card: a level curve, measured (solid) then forecast (dashes).
  if (roundedBox(x, y, 590, 200, 170, 120, 16) < 0) {
    color = CARD;
    if (x > 440 && x < 740 && (y - 100) % 40 === 0) color = mix(CARD, [255, 255, 255], 0.12);
    const t = (x - 440) / 300;
    if (t >= 0 && t <= 1) {
      const cy = curve(t) - 100;
      const near = Math.abs(y - cy) < 4;
      if (near && t < 0.55) color = MEASURED;
      if (near && t >= 0.55 && Math.floor((x - 440) / 10) % 2 === 0) color = FORECAST;
      if (Math.abs(x - 605) < 2 && y > 100 && y < 300 && y % 8 < 4) {
        color = mix(CARD, [255, 255, 255], 0.4);
      }
    }
  }
  return color;
}

const raw = Buffer.alloc((WIDTH * 3 + 1) * HEIGHT);
for (let y = 0; y < HEIGHT; y += 1) {
  const row = y * (WIDTH * 3 + 1);
  raw[row] = 0;
  for (let x = 0; x < WIDTH; x += 1) {
    const [r, g, b] = pixel(x, y);
    raw.set([r, g, b], row + 1 + x * 3);
  }
}

const header = Buffer.alloc(13);
header.writeUInt32BE(WIDTH, 0);
header.writeUInt32BE(HEIGHT, 4);
header[8] = 8; // bit depth
header[9] = 2; // RGB
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', header),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
writeFileSync(new URL('../cover.png', import.meta.url), png);
console.log(`cover.png: ${WIDTH}×${HEIGHT}, ${png.length} bytes`);
