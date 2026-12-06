// 生成一个 256x256 的图标（红底 + K线），输出 PNG 与 ICO（PNG 内嵌）
const fs = require('fs');
const zlib = require('zlib');
const path = require('path');

const S = 256;
const buf = Buffer.alloc(S * S * 4);

function px(x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= S || y >= S) return;
  const i = (y * S + x) * 4;
  buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; buf[i + 3] = a;
}
function fill(x0, y0, x1, y1, c) {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) px(x, y, c[0], c[1], c[2], c[3]);
}
function roundRect(x0, y0, x1, y1, r, c) {
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      let inside = true;
      const cx = x < x0 + r ? x0 + r : (x > x1 - r - 1 ? x1 - r - 1 : x);
      const cy = y < y0 + r ? y0 + r : (y > y1 - r - 1 ? y1 - r - 1 : y);
      const dx = x - cx, dy = y - cy;
      if (dx * dx + dy * dy > r * r) inside = false;
      if (inside) px(x, y, c[0], c[1], c[2], c[3]);
    }
  }
}

const bg = [13, 17, 23, 255];
const red = [224, 55, 79, 255];
const redDark = [184, 41, 61, 255];
const white = [245, 248, 252, 255];

fill(0, 0, S, S, bg);
roundRect(20, 20, 236, 236, 46, redDark);
roundRect(20, 20, 236, 226, 46, red);

// K 线：三根蜡烛
const bars = [
  { x: 78, top: 96, bot: 168, body: 112 },
  { x: 122, top: 74, bot: 150, body: 92 },
  { x: 166, top: 108, bot: 186, body: 126 }
];
bars.forEach(function (b) {
  fill(b.x + 12, b.top, b.x + 20, b.bot, white);            // 影线
  fill(b.x, b.body, b.x + 32, b.body + 34, white);          // 实体
});

// 底部一条涨势折线
for (let i = 0; i < 150; i++) {
  const x = 56 + i;
  const y = 208 - Math.round(Math.sin(i / 26) * 6 + i * 0.12);
  fill(x, y, x + 1, y + 4, [255, 206, 84, 255]);
}

function crc32(buf2) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf2.length; n++) {
    c = (crc ^ buf2[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

// 原始扫描行：每行前面加 filter 字节 0
const raw = Buffer.alloc(S * (S * 4 + 1));
for (let y = 0; y < S; y++) {
  raw[y * (S * 4 + 1)] = 0;
  buf.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0);
ihdr.writeUInt32BE(S, 4);
ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0))
]);

const outDir = path.join(__dirname, 'app', 'icons');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'icon.png'), png);

// ICO：单个 256x256 PNG 条目（Windows Vista+ 支持）
const head = Buffer.alloc(6);
head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(1, 4);
const entry = Buffer.alloc(16);
entry[0] = 0; entry[1] = 0;              // 宽高 0 表示 256
entry[2] = 0; entry[3] = 0;
entry.writeUInt16LE(1, 4);               // planes
entry.writeUInt16LE(32, 6);              // bpp
entry.writeUInt32LE(png.length, 8);      // size
entry.writeUInt32LE(22, 12);             // offset
fs.writeFileSync(path.join(outDir, 'icon.ico'), Buffer.concat([head, entry, png]));
console.log('icon ok', png.length);
