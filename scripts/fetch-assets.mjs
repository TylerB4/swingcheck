// Copies MediaPipe wasm into public/ and downloads the pose models, so the app
// serves everything itself (works offline, no third-party requests at runtime).
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";

const wasmSrc = "node_modules/@mediapipe/tasks-vision/wasm";
const wasmDst = "public/mediapipe/wasm";
mkdirSync(wasmDst, { recursive: true });
for (const f of ["vision_wasm_internal.js", "vision_wasm_internal.wasm"]) {
  cpSync(`${wasmSrc}/${f}`, `${wasmDst}/${f}`);
}

mkdirSync("public/models", { recursive: true });
for (const variant of ["lite", "full", "heavy"]) {
  const dst = `public/models/pose_landmarker_${variant}.task`;
  if (existsSync(dst)) continue;
  const url = `https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_${variant}/float16/latest/pose_landmarker_${variant}.task`;
  console.log(`Downloading ${url}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Model download failed: ${res.status}`);
  writeFileSync(dst, Buffer.from(await res.arrayBuffer()));
}
console.log("Assets ready.");
