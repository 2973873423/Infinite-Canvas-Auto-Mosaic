import assert from "node:assert/strict";
import { test } from "node:test";

import {
  autoMosaicProfile,
  cyberMeshStyle,
  dedupeDetections,
  detectionScanWindows,
  expandRect,
  filterDetections,
  mapDetectionToWindow,
  mapLandmarksToImage,
  mosaicRegion,
  selectVideoRecorderFormat,
  updateVideoFaceTracks,
  validateVideoExportRequest,
  videoBitrate,
  videoFrameRate,
  videoOutputSize
} from "../dist/face-mosaic/core.js";

test("mosaic effect matches the source project's block averaging", () => {
  const imageData = {
    width: 4,
    height: 2,
    data: new Uint8ClampedArray([
      10, 0, 0, 255, 20, 0, 0, 255, 90, 0, 0, 255, 100, 0, 0, 255,
      30, 0, 0, 255, 40, 0, 0, 255, 110, 0, 0, 255, 120, 0, 0, 255
    ])
  };

  const result = mosaicRegion(imageData, { x: 0, y: 0, width: 2, height: 2 }, 2);

  assert.deepEqual(Array.from(result.data.slice(0, 8)), [25, 0, 0, 255, 25, 0, 0, 255]);
  assert.deepEqual(Array.from(result.data.slice(8, 16)), [90, 0, 0, 255, 100, 0, 0, 255]);
});

test("cyber mesh defaults match the desktop ice-blue subtle style", () => {
  const style = cyberMeshStyle();

  assert.equal(style.preset, "ice-blue");
  assert.equal(style.lineScale, 0.25);
  assert.equal(style.glowScale, 0);
  assert.equal(style.opacity, 0.22);
  assert.equal(style.showPoints, false);
});

test("cyber mesh presets clamp controls and map crop landmarks", () => {
  const style = cyberMeshStyle("ice-blue", {
    lineScalePercent: 900,
    glowScalePercent: -20,
    opacityPercent: 200,
    showPoints: false
  });
  assert.equal(style.preset, "ice-blue");
  assert.equal(style.lineScale, 3);
  assert.equal(style.glowScale, 0);
  assert.equal(style.opacity, 1);
  assert.equal(style.showPoints, false);
  assert.equal(cyberMeshStyle("silver").showPoints, false);
  assert.deepEqual(
    mapLandmarksToImage(
      [{ x: 0, y: 0, z: -0.1 }, { x: 1, y: 1, z: 0.2 }],
      { x: 100, y: 50, width: 200, height: 100 },
      { width: 1000, height: 500 }
    ),
    [{ x: 0.1, y: 0.1, z: -0.02 }, { x: 0.3, y: 0.3, z: 0.04 }]
  );
});

test("face filtering, scan windows and privacy profiles stay compatible", () => {
  const detections = [
    { boundingBox: { originX: 0, originY: 0, width: 40, height: 40 }, categories: [{ score: 0.38 }] },
    { boundingBox: { originX: 50, originY: 50, width: 120, height: 120 }, categories: [{ score: 0.82 }] }
  ];
  assert.equal(filterDetections(detections, "loose", { width: 1000, height: 1000 }).length, 2);
  assert.equal(filterDetections(detections, "strict", { width: 1000, height: 1000 }).length, 1);
  assert.deepEqual(autoMosaicProfile("light", 200), { paddingRatio: 0.12, blockSize: 9 });
  assert.deepEqual(expandRect({ x: 2, y: 4, width: 10, height: 20 }, 0.25, { width: 30, height: 30 }), {
    x: 0, y: 0, width: 15, height: 29
  });
  assert.equal(detectionScanWindows({ width: 1000, height: 500 }).length, 4);
  assert.deepEqual(
    mapDetectionToWindow(detections[1], { x: 225, y: 0, width: 550, height: 500 }),
    { x: 275, y: 50, width: 120, height: 120, score: 0.82, source: "auto" }
  );
  assert.equal(dedupeDetections([
    { x: 10, y: 10, width: 100, height: 100, score: 0.6 },
    { x: 12, y: 12, width: 100, height: 100, score: 0.9 }
  ])[0].score, 0.9);
});

test("video output keeps aspect ratio, caps at 1080p and uses even pixels", () => {
  assert.deepEqual(videoOutputSize(1920, 1080), { width: 1920, height: 1080 });
  assert.deepEqual(videoOutputSize(1080, 1920), { width: 1080, height: 1920 });
  assert.deepEqual(videoOutputSize(3840, 2160), { width: 1920, height: 1080 });
  assert.deepEqual(videoOutputSize(1111, 777), { width: 1110, height: 776 });
  assert.deepEqual(videoOutputSize(0, 777), { width: 0, height: 0 });
});

test("video export chooses bounded frame rate, bitrate and recorder fallback", () => {
  assert.equal(videoFrameRate(60), 30);
  assert.equal(videoFrameRate(23.976), 23.976);
  assert.equal(videoFrameRate(), 30);
  assert.equal(videoBitrate(1920, 1080), 4_000_000);
  assert.equal(videoBitrate(1280, 720), 2_500_000);
  assert.equal(videoBitrate(640, 360), 1_500_000);

  assert.deepEqual(selectVideoRecorderFormat((mime) => mime === "video/mp4"), {
    mimeType: "video/mp4",
    extension: "mp4"
  });

  const supported = new Set(["video/webm;codecs=vp8", "video/webm"]);
  assert.deepEqual(selectVideoRecorderFormat((mime) => supported.has(mime)), {
    mimeType: "video/webm;codecs=vp8",
    extension: "webm"
  });
  assert.deepEqual(selectVideoRecorderFormat(() => false), { mimeType: "", extension: "webm" });
});

test("video export validation rejects unknown, long and unsupported inputs", () => {
  const capabilities = { frameCallbacks: true, recording: true, host: true };
  assert.equal(validateVideoExportRequest({ duration: 60, width: 1920, height: 1080 }, capabilities), "");
  assert.match(validateVideoExportRequest({ duration: Infinity, width: 1, height: 1 }, capabilities), /时长未知/);
  assert.match(validateVideoExportRequest({ duration: 61, width: 1, height: 1 }, capabilities), /60 秒/);
  assert.match(validateVideoExportRequest({ duration: 1, width: 0, height: 1 }, capabilities), /尺寸/);
  assert.match(validateVideoExportRequest({ duration: 1, width: 1, height: 1 }, { ...capabilities, recording: false }), /录制/);
  assert.match(validateVideoExportRequest({ duration: 1, width: 1, height: 1 }, { ...capabilities, host: false }), /画布/);
});

test("video face tracks match, smooth, expire and remain capped at four", () => {
  const face = (x, y) => [
    { x, y, z: 0 },
    { x: x + 0.1, y: y + 0.1, z: 0 }
  ];
  let tracks = updateVideoFaceTracks([], [face(0.1, 0.1), face(0.3, 0.1), face(0.5, 0.1), face(0.7, 0.1), face(0.9, 0.1)], 0);
  assert.equal(tracks.length, 4);

  tracks = updateVideoFaceTracks(tracks, [face(0.18, 0.1)], 100);
  assert.equal(tracks.length, 4);
  assert.ok(Math.abs(tracks[0].landmarks[0].x - 0.148) < 1e-9);
  assert.equal(tracks[0].lastSeen, 100);

  tracks = updateVideoFaceTracks(tracks, [], 251);
  assert.equal(tracks.length, 1);
  tracks = updateVideoFaceTracks(tracks, [], 351);
  assert.equal(tracks.length, 0);
});
