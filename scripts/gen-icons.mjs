import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", compressed),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

function blendPixel(buf, width, x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= width) return;
  const idx = (y * width + x) * 4;
  const alpha = Math.max(0, Math.min(1, a));
  const inv = 1 - alpha;
  buf[idx] = Math.round(r * alpha + buf[idx] * inv);
  buf[idx + 1] = Math.round(g * alpha + buf[idx + 1] * inv);
  buf[idx + 2] = Math.round(b * alpha + buf[idx + 2] * inv);
  buf[idx + 3] = Math.min(255, Math.round(255 * (alpha + (buf[idx + 3] / 255) * inv)));
}

function drawSpoolIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const radius = size * 0.45;
  const corner = size * 0.22;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Rounded square dark background (#14181E)
      const dx = Math.max(0, Math.abs(x - cx) - (radius - corner));
      const dy = Math.max(0, Math.abs(y - cy) - (radius - corner));
      const distRect = Math.hypot(dx, dy) - corner;
      const bgAlpha = Math.max(0, Math.min(1, 0.5 - distRect));
      if (bgAlpha > 0) {
        blendPixel(buf, size, x, y, 20, 24, 30, bgAlpha);
      }

      const d = Math.hypot(x - cx, y - cy);
      // Outer filament ring (#F97316 on left half, #38BDF8 on right half to represent split spool!)
      const rOuter = size * 0.34;
      const rInner = size * 0.14;
      const ringAlpha =
        Math.max(0, Math.min(1, rOuter + 0.5 - d)) *
        Math.max(0, Math.min(1, d - (rInner - 0.5)));

      // Vertical split gap in the middle
      const gap = Math.abs(x - cx) - size * 0.032;
      const splitMask = Math.max(0, Math.min(1, gap + 0.5));

      if (ringAlpha * splitMask > 0) {
        if (x < cx) {
          blendPixel(buf, size, x, y, 249, 115, 22, ringAlpha * splitMask); // #F97316
        } else {
          blendPixel(buf, size, x, y, 56, 189, 248, ringAlpha * splitMask); // #38BDF8
        }
      }

      // Inner hub ring (#E6E9EF)
      const hubOuter = size * 0.135;
      const hubInner = size * 0.085;
      const hubAlpha =
        Math.max(0, Math.min(1, hubOuter + 0.5 - d)) *
        Math.max(0, Math.min(1, d - (hubInner - 0.5)));
      if (hubAlpha > 0) {
        blendPixel(buf, size, x, y, 230, 233, 239, hubAlpha);
      }
    }
  }
  return encodePng(size, size, buf);
}

function makeIcoFromPngs(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);

  const dir = Buffer.alloc(16 * entries.length);
  let offset = 6 + dir.length;
  for (let i = 0; i < entries.length; i++) {
    const { size, png } = entries[i];
    const p = i * 16;
    dir[p] = size >= 256 ? 0 : size;
    dir[p + 1] = size >= 256 ? 0 : size;
    dir[p + 2] = 0;
    dir[p + 3] = 0;
    dir.writeUInt16LE(1, p + 4);
    dir.writeUInt16LE(32, p + 6);
    dir.writeUInt32LE(png.length, p + 8);
    dir.writeUInt32LE(offset, p + 12);
    offset += png.length;
  }
  return Buffer.concat([header, dir, ...entries.map((e) => e.png)]);
}

const outDir = path.resolve("src-tauri", "icons");
fs.mkdirSync(outDir, { recursive: true });

const png16 = drawSpoolIcon(16);
const png32 = drawSpoolIcon(32);
const png64 = drawSpoolIcon(64);
const png128 = drawSpoolIcon(128);
const png256 = drawSpoolIcon(256);

fs.writeFileSync(path.join(outDir, "32x32.png"), png32);
fs.writeFileSync(path.join(outDir, "128x128.png"), png128);
fs.writeFileSync(path.join(outDir, "128x128@2x.png"), png256);
fs.writeFileSync(path.join(outDir, "tray.png"), png32);
fs.writeFileSync(
  path.join(outDir, "icon.ico"),
  makeIcoFromPngs([
    { size: 16, png: png16 },
    { size: 32, png: png32 },
    { size: 64, png: png64 },
    { size: 128, png: png128 },
    { size: 256, png: png256 },
  ]),
);
console.log("Generated SpoolSplit icons in", outDir);
