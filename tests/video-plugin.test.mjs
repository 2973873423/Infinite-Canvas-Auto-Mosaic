import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const source = await readFile(new URL("../dist/face-mosaic/face-mosaic.js", import.meta.url), "utf8");
const css = await readFile(new URL("../dist/face-mosaic/face-mosaic.css", import.meta.url), "utf8");

test("video mode has preview, export and cancellation controls", () => {
  assert.match(source, /data-ic-video-export/);
  assert.match(source, /data-ic-video-cancel/);
  assert.match(source, /runningMode:\s*"VIDEO"/);
  assert.match(source, /numFaces:\s*4/);
  assert.match(source, /requestVideoFrameCallback/);
  assert.match(source, /captureStream/);
  assert.match(source, /MediaRecorder/);
  assert.match(source, /new AbortController\(\)/);
  assert.match(source, /if \(session\.cancelled\) return \{ cancelled: true \}/);
});

test("video overlay remains interactive-safe and video controls are visible", () => {
  assert.match(css, /\.ic-cybermesh-video-overlay/);
  assert.match(css, /pointer-events:\s*none/);
  assert.doesNotMatch(css, /video-preview-mode \.ic-face-mosaic-controls[^}]*display:\s*none/s);
});
