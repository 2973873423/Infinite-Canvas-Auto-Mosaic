const RECOGNITION_PROFILES = {
  loose: { minScore: 0.35, minFaceRatio: 0.025 },
  standard: { minScore: 0.55, minFaceRatio: 0.04 },
  strict: { minScore: 0.75, minFaceRatio: 0.06 }
};

const AUTO_PROFILES = {
  light: { paddingRatio: 0.12, blockRatio: 0.045, minBlock: 6, maxBlock: 18 },
  standard: { paddingRatio: 0.18, blockRatio: 0.065, minBlock: 8, maxBlock: 26 },
  strong: { paddingRatio: 0.25, blockRatio: 0.09, minBlock: 10, maxBlock: 36 }
};

const CYBER_MESH_PRESETS = {
  silver: { shadow: "#17202A", glow: "#7AD8FF", highlight: "#F4FAFF" },
  "ice-blue": { shadow: "#071A2C", glow: "#00C8FF", highlight: "#C8F7FF" },
  red: { shadow: "#2A0808", glow: "#FF3344", highlight: "#FFD5D8" }
};

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

export function recognitionProfile(strength = "standard") {
  return RECOGNITION_PROFILES[strength] || RECOGNITION_PROFILES.standard;
}

export function expandRect(rect, paddingRatio, bounds) {
  const padX = Math.round(rect.width * paddingRatio);
  const padY = Math.round(rect.height * paddingRatio);
  const x1 = clamp(Math.floor(rect.x - padX), 0, bounds.width);
  const y1 = clamp(Math.floor(rect.y - padY), 0, bounds.height);
  const x2 = clamp(Math.ceil(rect.x + rect.width + padX), 0, bounds.width);
  const y2 = clamp(Math.ceil(rect.y + rect.height + padY), 0, bounds.height);

  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

export function normalizeDetection(detection) {
  const box = detection.boundingBox || detection;
  const score = detection.categories?.[0]?.score ?? detection.score ?? 1;

  return {
    x: Math.round(box.originX ?? box.x ?? 0),
    y: Math.round(box.originY ?? box.y ?? 0),
    width: Math.round(box.width ?? 0),
    height: Math.round(box.height ?? 0),
    score,
    source: "auto"
  };
}

export function mapDetectionToWindow(detection, window) {
  const face = normalizeDetection(detection);

  return { ...face, x: face.x + window.x, y: face.y + window.y };
}

export function detectionScanWindows(bounds) {
  const full = { x: 0, y: 0, width: bounds.width, height: bounds.height };
  if (bounds.width < bounds.height * 1.35) return [full];

  const windowWidth = Math.round(bounds.width * 0.55);
  const starts = [0, Math.round(bounds.width * 0.225), bounds.width - windowWidth];
  const windows = starts.map((x) => ({
    x,
    y: 0,
    width: Math.min(windowWidth, bounds.width - x),
    height: bounds.height
  }));

  return [full, ...windows];
}

export function filterDetections(detections, strength, bounds) {
  const profile = recognitionProfile(strength);
  const baseSide = Math.min(bounds.width, bounds.height) || 1;

  return detections
    .map(normalizeDetection)
    .filter((face) => face.width > 0 && face.height > 0)
    .filter((face) => face.score >= profile.minScore)
    .filter((face) => Math.max(face.width, face.height) / baseSide >= profile.minFaceRatio);
}

export function dedupeDetections(faces, iouThreshold = 0.35) {
  const kept = [];
  const sorted = [...faces].sort((a, b) => b.score - a.score);

  for (const face of sorted) {
    if (!kept.some((entry) => intersectionOverUnion(face, entry) >= iouThreshold)) {
      kept.push(face);
    }
  }

  return kept.sort((a, b) => a.y - b.y || a.x - b.x);
}

export function autoMosaicProfile(level = "light", faceWidth = 0, overrides = {}) {
  const profile = AUTO_PROFILES[level] || AUTO_PROFILES.light;
  const paddingRatio = overrides.paddingRatio ?? profile.paddingRatio;
  const blockScale = overrides.blockScale ?? 1;
  const blockSize = clamp(
    Math.round(faceWidth * profile.blockRatio * blockScale),
    profile.minBlock,
    profile.maxBlock
  );

  return { paddingRatio, blockSize };
}

export function cyberMeshStyle(preset = "ice-blue", overrides = {}) {
  const selected = CYBER_MESH_PRESETS[preset] || CYBER_MESH_PRESETS["ice-blue"];
  return {
    preset: CYBER_MESH_PRESETS[preset] ? preset : "ice-blue",
    ...selected,
    lineScale: clamp((overrides.lineScalePercent ?? 25) / 100, 0.25, 3),
    glowScale: clamp((overrides.glowScalePercent ?? 0) / 100, 0, 3),
    opacity: clamp((overrides.opacityPercent ?? 22) / 100, 0, 1),
    showPoints: overrides.showPoints === true
  };
}

export function mapLandmarksToImage(landmarks, crop, bounds) {
  return landmarks.map((point) => ({
    x: clamp((crop.x + point.x * crop.width) / bounds.width, 0, 1),
    y: clamp((crop.y + point.y * crop.height) / bounds.height, 0, 1),
    z: point.z * crop.width / bounds.width
  }));
}

export function manualBrushRect(point, size, bounds) {
  const brushSize = Math.max(1, Math.round(size));
  const width = Math.min(brushSize, bounds.width);
  const height = Math.min(brushSize, bounds.height);
  const x = clamp(Math.round(point.x - brushSize / 2), 0, Math.max(0, bounds.width - width));
  const y = clamp(Math.round(point.y - brushSize / 2), 0, Math.max(0, bounds.height - height));

  return { x, y, width, height };
}

export function mosaicRegion(imageData, rect, blockSize) {
  const result = {
    width: imageData.width,
    height: imageData.height,
    data: new Uint8ClampedArray(imageData.data)
  };
  const source = {
    width: imageData.width,
    height: imageData.height,
    data: new Uint8ClampedArray(imageData.data)
  };
  const target = expandRect(rect, 0, imageData);
  const size = Math.max(1, Math.floor(blockSize));

  for (let y = target.y; y < target.y + target.height; y += size) {
    for (let x = target.x; x < target.x + target.width; x += size) {
      const width = Math.min(size, target.x + target.width - x);
      const height = Math.min(size, target.y + target.height - y);
      const color = averageBlock(source, x, y, width, height);
      fillBlock(result, x, y, width, height, color);
    }
  }

  return typeof ImageData === "function" ? new ImageData(result.data, result.width, result.height) : result;
}

export function selectedFiles(items) {
  return items.filter((item) => item.selected && item.image && item.outputName);
}

export function videoOutputSize(width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { width: 0, height: 0 };
  }
  const landscape = width >= height;
  const maxWidth = landscape ? 1920 : 1080;
  const maxHeight = landscape ? 1080 : 1920;
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  return {
    width: Math.max(2, Math.floor(width * scale / 2) * 2),
    height: Math.max(2, Math.floor(height * scale / 2) * 2)
  };
}

export function videoFrameRate(value) {
  return Number.isFinite(value) && value > 0 ? Math.min(value, 30) : 30;
}

export function videoBitrate(width, height) {
  const pixels = width * height;
  if (pixels >= 1920 * 1080) return 4_000_000;
  if (pixels >= 1280 * 720) return 2_500_000;
  return 1_500_000;
}

export function selectVideoRecorderFormat(isTypeSupported) {
  const formats = [
    ["video/mp4;codecs=avc1.42E01E", "mp4"],
    ["video/mp4", "mp4"],
    ["video/webm;codecs=vp9", "webm"],
    ["video/webm;codecs=vp8", "webm"],
    ["video/webm", "webm"]
  ];
  const selected = formats.find(([mime]) => isTypeSupported(mime));
  return selected
    ? { mimeType: selected[0], extension: selected[1] }
    : { mimeType: "", extension: "webm" };
}

export function validateVideoExportRequest(metadata, capabilities) {
  if (!Number.isFinite(metadata.duration) || metadata.duration <= 0) return "不支持直播流或时长未知的视频";
  if (metadata.duration > 60.05) return "视频最长支持 60 秒";
  if (!(metadata.width > 0) || !(metadata.height > 0)) return "视频尺寸尚未读取完成";
  if (!capabilities.frameCallbacks) return "当前浏览器不支持逐帧视频处理";
  if (!capabilities.recording) return "当前浏览器不支持视频录制";
  if (!capabilities.host) return "当前画布不支持视频节点导出";
  return "";
}

export function updateVideoFaceTracks(tracks, detections, timestamp, options = {}) {
  const matchDistance = options.matchDistance ?? 0.2;
  const maxAge = options.maxAge ?? 250;
  const maxFaces = options.maxFaces ?? 4;
  const remaining = tracks
    .filter((track) => timestamp - track.lastSeen <= maxAge)
    .map((track) => ({ ...track, landmarks: track.landmarks.map((point) => ({ ...point })) }));
  const matched = new Set();

  for (const landmarks of detections.slice(0, maxFaces)) {
    if (!Array.isArray(landmarks) || landmarks.length === 0) continue;
    const center = landmarkCenter(landmarks);
    let bestIndex = -1;
    let bestDistance = matchDistance;
    for (let index = 0; index < remaining.length; index += 1) {
      if (matched.has(index)) continue;
      const previousCenter = landmarkCenter(remaining[index].landmarks);
      const distance = Math.hypot(center.x - previousCenter.x, center.y - previousCenter.y);
      if (distance <= bestDistance) {
        bestDistance = distance;
        bestIndex = index;
      }
    }

    if (bestIndex >= 0) {
      const track = remaining[bestIndex];
      track.landmarks = landmarks.map((point, index) => {
        const old = track.landmarks[index] || point;
        return {
          x: old.x * 0.4 + point.x * 0.6,
          y: old.y * 0.4 + point.y * 0.6,
          z: (old.z || 0) * 0.4 + (point.z || 0) * 0.6
        };
      });
      track.lastSeen = timestamp;
      matched.add(bestIndex);
    } else if (remaining.length < maxFaces) {
      remaining.push({
        id: `${timestamp}-${remaining.length}`,
        landmarks: landmarks.map((point) => ({ ...point })),
        lastSeen: timestamp
      });
      matched.add(remaining.length - 1);
    }
  }

  return remaining.slice(0, maxFaces);
}

function landmarkCenter(landmarks) {
  const total = landmarks.reduce((center, point) => ({
    x: center.x + point.x,
    y: center.y + point.y
  }), { x: 0, y: 0 });
  return { x: total.x / landmarks.length, y: total.y / landmarks.length };
}

function averageBlock(imageData, x, y, width, height) {
  const total = width * height;
  const sums = [0, 0, 0, 0];

  for (let row = y; row < y + height; row += 1) {
    for (let col = x; col < x + width; col += 1) {
      const offset = (row * imageData.width + col) * 4;
      sums[0] += imageData.data[offset];
      sums[1] += imageData.data[offset + 1];
      sums[2] += imageData.data[offset + 2];
      sums[3] += imageData.data[offset + 3];
    }
  }

  return sums.map((sum) => Math.round(sum / total));
}

function fillBlock(imageData, x, y, width, height, color) {
  for (let row = y; row < y + height; row += 1) {
    for (let col = x; col < x + width; col += 1) {
      const offset = (row * imageData.width + col) * 4;
      imageData.data[offset] = color[0];
      imageData.data[offset + 1] = color[1];
      imageData.data[offset + 2] = color[2];
      imageData.data[offset + 3] = color[3];
    }
  }
}

function intersectionOverUnion(a, b) {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  const intersection = Math.max(0, right - left) * Math.max(0, bottom - top);
  const union = a.width * a.height + b.width * b.height - intersection;

  return union > 0 ? intersection / union : 0;
}
