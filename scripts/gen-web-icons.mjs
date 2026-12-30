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
  ihdr[8] = 8;
  ihdr[9] = 6;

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

function drawPwaIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Solid dark canvas (#0D0F12) for maskable PWA icons
      const idx = (y * size + x) * 4;
      buf[idx] = 13;
      buf[idx + 1] = 15;
      buf[idx + 2] = 18;
      buf[idx + 3] = 255;

      const d = Math.hypot(x - cx, y - cy);
      const rOuter = size * 0.34;
      const rInner = size * 0.14;
      const ringAlpha =
        Math.max(0, Math.min(1, rOuter + 0.5 - d)) *
        Math.max(0, Math.min(1, d - (rInner - 0.5)));

      const gap = Math.abs(x - cx) - size * 0.032;
      const splitMask = Math.max(0, Math.min(1, gap + 0.5));

      if (ringAlpha * splitMask > 0) {
        if (x < cx) {
          blendPixel(buf, size, x, y, 249, 115, 22, ringAlpha * splitMask);
        } else {
          blendPixel(buf, size, x, y, 56, 189, 248, ringAlpha * splitMask);
        }
      }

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

const outDir = path.resolve("web", "public", "icons");
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "icon-192.png"), drawPwaIcon(192));
fs.writeFileSync(path.join(outDir, "icon-512.png"), drawPwaIcon(512));
fs.writeFileSync(path.join(outDir, "apple-touch-icon.png"), drawPwaIcon(180));
console.log("Generated PWA icons in", outDir);
