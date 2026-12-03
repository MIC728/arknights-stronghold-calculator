#!/usr/bin/env node
/**
 * Build the offline SIFT bank with the exact custom OpenCV.js SIFT build used
 * by the browser. Input: out/sift-bank/{raw.bin,raw-meta.json} from
 * scripts/build-sift-bank.py. Output: ui-next/public/cv/packs/sift/{meta.json,bank.bin}.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const OUT = path.join(ROOT, "out", "sift-bank");
const PACK_OUT = path.join(ROOT, "ui-next", "public", "cv", "packs", "sift");
const OPENCV = path.join(ROOT, "ui-next", "public", "cv", "opencv", "opencv.js");
const OPENCV_CJS = path.join(OUT, "opencv.cjs");
const SIDE = 160;
const DIM = 128;

async function loadCv() {
  fs.copyFileSync(OPENCV, OPENCV_CJS);
  let mod = require(OPENCV_CJS);
  if (typeof mod === "function") mod = mod();
  if (mod && typeof mod.then === "function") mod = await mod;
  if (mod && mod.Mat) return mod;
  return await new Promise((resolve) => { mod.onRuntimeInitialized = () => resolve(mod); });
}

async function main() {
  const raw = fs.readFileSync(path.join(OUT, "raw.bin"));
  const rawMeta = JSON.parse(fs.readFileSync(path.join(OUT, "raw-meta.json"), "utf8"));
  const cv = await loadCv();
  const sift = new cv.SIFT(150, 3, 0.02, 12, 1.6, false);
  const rows = [];
  const chunks = [];
  let offset = 0;

  for (const row of rawMeta.rows) {
    const start = row.i * SIDE * SIDE;
    const mat = new cv.Mat(SIDE, SIDE, cv.CV_8UC1);
    mat.data.set(raw.subarray(start, start + SIDE * SIDE));
    const keypoints = new cv.KeyPointVector();
    const descriptors = new cv.Mat();
    const mask = new cv.Mat();
    try {
      sift.detectAndCompute(mat, mask, keypoints, descriptors);
      const count = keypoints.size();
      if (count > 0 && descriptors.rows === count && descriptors.cols === DIM) {
        const points = new Float32Array(count * 2);
        for (let i = 0; i < count; i++) {
          const pt = keypoints.get(i).pt;
          points[i * 2] = pt.x;
          points[i * 2 + 1] = pt.y;
        }
        const desc = new Float32Array(count * DIM);
        desc.set(descriptors.data32F.subarray(0, count * DIM));
        // SIFT descriptors from this build are integer values 0..255; store them as
        // uint8 for a lossless 4x size reduction (see assets.ts decoder).
        const buffer = Buffer.alloc(4 + count * 2 * 4 + count * DIM);
        buffer.writeUInt32LE(count, 0);
        let cursor = 4;
        for (let i = 0; i < points.length; i++) { buffer.writeFloatLE(points[i], cursor); cursor += 4; }
        for (let i = 0; i < desc.length; i++) {
          const value = desc[i];
          if (value < 0 || value > 255 || Math.round(value) !== value) {
            throw new Error(`SIFT descriptor ${i} is not uint8 (${value}); refusing lossy bank`);
          }
          buffer.writeUInt8(value, cursor);
          cursor += 1;
        }
        chunks.push(buffer);
        rows.push({ ...row, count, offset });
        offset += buffer.length;
      } else {
        rows.push({ ...row, count: 0, offset });
      }
    } finally {
      mask.delete();
      descriptors.delete();
      keypoints.delete();
      mat.delete();
    }
  }
  sift.delete();

  const bank = Buffer.concat(chunks);
  fs.mkdirSync(PACK_OUT, { recursive: true });
  fs.writeFileSync(path.join(PACK_OUT, "bank.bin"), bank);
  fs.writeFileSync(path.join(PACK_OUT, "meta.json"), JSON.stringify({
    version: 2, side: SIDE, dim: DIM, encoding: "uint8", rows,
  }));
  fs.writeFileSync(path.join(OUT, "bank.bin"), bank);
  fs.writeFileSync(path.join(OUT, "meta.json"), JSON.stringify({ version: 2, side: SIDE, dim: DIM, encoding: "uint8", rows }));
  console.log(`rows=${rows.length} detected=${rows.filter(r => r.count > 0).length} bank=${bank.length} bytes`);
  console.log(`pack=${PACK_OUT}`);
}

main().catch((error) => { console.error(error); process.exit(1); });
