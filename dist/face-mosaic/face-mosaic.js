import { FaceDetector, FaceLandmarker, FilesetResolver } from "./vendor/mediapipe/vision_bundle.mjs";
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
  recognitionProfile
} from "./core.js";

const VERSION = "0.2.0";
const STORAGE_KEY = "infiniteCanvas.faceMosaic.settings.v2";
const LEGACY_STORAGE_KEY = "infiniteCanvas.faceMosaic.settings.v1";
const DEFAULT_SETTINGS = Object.freeze({
  effect: "cybermesh",
  recognitionStrength: "standard",
  detectionModel: "mixed",
  mosaicStrength: "light",
  paddingPercent: 12,
  blockScalePercent: 100,
  meshPreset: "ice-blue",
  lineScalePercent: 25,
  glowScalePercent: 0,
  opacityPercent: 22,
  showPoints: false,
  autoApply: false
});
const MODEL_URLS = {
  short: new URL("./models/blaze_face_short_range.tflite", import.meta.url).href,
  full: new URL("./models/blaze_face_full_range.tflite", import.meta.url).href,
  landmarker: new URL("./models/face_landmarker.task", import.meta.url).href
};
const WASM_ROOT = new URL("./vendor/mediapipe/wasm/", import.meta.url).href;

const state = {
  busy: false,
  runToken: 0,
  detectorPromises: new Map(),
  landmarkerPromise: null,
  settings: loadSettings(),
  modal: null,
  runButton: null,
  settingsButton: null,
  tools: null,
  status: null,
  modalObserver: null
};

function clamp(value, min, max) {
  return Math.min(Math.max(Number(value) || 0, min), max);
}

function normalizedSettings(value = {}) {
  return {
    effect: ["mosaic", "cybermesh"].includes(value.effect) ? value.effect : DEFAULT_SETTINGS.effect,
    recognitionStrength: ["loose", "standard", "strict"].includes(value.recognitionStrength)
      ? value.recognitionStrength : DEFAULT_SETTINGS.recognitionStrength,
    detectionModel: ["mixed", "short", "full"].includes(value.detectionModel)
      ? value.detectionModel : DEFAULT_SETTINGS.detectionModel,
    mosaicStrength: ["light", "standard", "strong"].includes(value.mosaicStrength)
      ? value.mosaicStrength : DEFAULT_SETTINGS.mosaicStrength,
    paddingPercent: clamp(value.paddingPercent ?? DEFAULT_SETTINGS.paddingPercent, 0, 35),
    blockScalePercent: clamp(value.blockScalePercent ?? DEFAULT_SETTINGS.blockScalePercent, 50, 160),
    meshPreset: ["silver", "ice-blue", "red"].includes(value.meshPreset)
      ? value.meshPreset : DEFAULT_SETTINGS.meshPreset,
    lineScalePercent: clamp(value.lineScalePercent ?? DEFAULT_SETTINGS.lineScalePercent, 25, 300),
    glowScalePercent: clamp(value.glowScalePercent ?? DEFAULT_SETTINGS.glowScalePercent, 0, 300),
    opacityPercent: clamp(value.opacityPercent ?? DEFAULT_SETTINGS.opacityPercent, 0, 100),
    showPoints: typeof value.showPoints === "boolean" ? value.showPoints : DEFAULT_SETTINGS.showPoints,
    autoApply: Boolean(value.autoApply)
  };
}

function loadSettings() {
  try {
    const current = localStorage.getItem(STORAGE_KEY);
    if (current) return normalizedSettings(JSON.parse(current));
    const legacy = localStorage.getItem(LEGACY_STORAGE_KEY);
    const migrated = normalizedSettings(legacy ? JSON.parse(legacy) : {});
    localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
    return migrated;
  } catch (_error) {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.settings));
  } catch (_error) {
    // Storage is optional; the effect still works for this session.
  }
}

function createIconButton({ className, icon, label = "", title }) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.title = title;
  button.setAttribute("aria-label", title);
  button.innerHTML = `<i data-lucide="${icon}" class="w-4 h-4"></i>${label ? `<span>${label}</span>` : ""}`;
  return button;
}

function installUi() {
  const modal = document.getElementById("imageEditModal");
  const head = modal?.querySelector(".image-edit-head");
  if (!modal || !head || typeof window.setImageEditMode !== "function") {
    console.warn("[Face Effects] Infinite Canvas image editor hooks were not found.");
    return;
  }
  if (head.querySelector("[data-ic-face-mosaic-run]")) return;

  state.modal = modal;
  const controls = document.createElement("div");
  controls.className = "ic-face-mosaic-controls";
  const runButton = createIconButton({
    className: "image-edit-btn primary ic-face-mosaic-run",
    icon: "scan-face",
    label: "自动人脸特效",
    title: "自动识别人脸并添加特效"
  });
  runButton.dataset.icFaceMosaicRun = "1";
  const settingsButton = createIconButton({
    className: "preview-icon-btn ic-face-mosaic-settings-button",
    icon: "settings-2",
    title: "自动人脸特效设置"
  });
  controls.append(runButton, settingsButton);

  const headEnd = head.querySelector(":scope > .image-edit-head-end");
  const closeButton = head.querySelector(":scope > .preview-icon-btn");
  if (headEnd) headEnd.insertBefore(controls, headEnd.firstChild);
  else if (closeButton) head.insertBefore(controls, closeButton);
  else head.append(controls);

  const tools = document.createElement("div");
  tools.className = "image-edit-tools ic-face-mosaic-tools";
  tools.setAttribute("aria-label", "自动人脸特效设置");
  tools.innerHTML = `
    <label><span>效果</span><select data-ic-mosaic-setting="effect">
      <option value="mosaic">马赛克</option><option value="cybermesh">赛博金属网格</option>
    </select></label>
    <label><span>识别</span><select data-ic-mosaic-setting="recognitionStrength">
      <option value="loose">宽松</option><option value="standard">标准</option><option value="strict">严格</option>
    </select></label>
    <label><span>范围</span><select data-ic-mosaic-setting="detectionModel">
      <option value="mixed">混合</option><option value="short">近景</option><option value="full">远景</option>
    </select></label>
    <label class="ic-effect-mosaic"><span>强度</span><select data-ic-mosaic-setting="mosaicStrength">
      <option value="light">轻隐私</option><option value="standard">标准隐私</option><option value="strong">强隐私</option>
    </select></label>
    <label class="ic-face-mosaic-range ic-effect-mosaic"><span>扩展 <output data-ic-mosaic-output="paddingPercent"></output></span>
      <input type="range" min="0" max="35" step="1" data-ic-mosaic-setting="paddingPercent">
    </label>
    <label class="ic-face-mosaic-range ic-effect-mosaic"><span>块大小 <output data-ic-mosaic-output="blockScalePercent"></output></span>
      <input type="range" min="50" max="160" step="5" data-ic-mosaic-setting="blockScalePercent">
    </label>
    <label class="ic-effect-cybermesh"><span>配色</span><select data-ic-mosaic-setting="meshPreset">
      <option value="silver">银色</option><option value="ice-blue">冰蓝</option><option value="red">赤红</option>
    </select></label>
    <label class="ic-face-mosaic-range ic-effect-cybermesh"><span>线宽 <output data-ic-mosaic-output="lineScalePercent"></output></span>
      <input type="range" min="25" max="300" step="5" data-ic-mosaic-setting="lineScalePercent">
    </label>
    <label class="ic-face-mosaic-range ic-effect-cybermesh"><span>辉光 <output data-ic-mosaic-output="glowScalePercent"></output></span>
      <input type="range" min="0" max="300" step="5" data-ic-mosaic-setting="glowScalePercent">
    </label>
    <label class="ic-face-mosaic-range ic-effect-cybermesh"><span>透明度 <output data-ic-mosaic-output="opacityPercent"></output></span>
      <input type="range" min="0" max="100" step="5" data-ic-mosaic-setting="opacityPercent">
    </label>
    <label class="ic-face-mosaic-toggle ic-effect-cybermesh"><input type="checkbox" data-ic-mosaic-setting="showPoints"><span>节点</span></label>
    <label class="ic-face-mosaic-toggle"><input type="checkbox" data-ic-mosaic-setting="autoApply"><span>自动保存</span></label>
    <button type="button" class="image-edit-btn secondary" data-ic-mosaic-rerun title="重新检测">
      <i data-lucide="refresh-cw" class="w-4 h-4"></i><span>重新检测</span>
    </button>
    <span class="image-edit-sub ic-face-mosaic-status" role="status" aria-live="polite"></span>
  `;
  head.insertAdjacentElement("afterend", tools);

  state.runButton = runButton;
  state.settingsButton = settingsButton;
  state.tools = tools;
  state.status = tools.querySelector(".ic-face-mosaic-status");
  syncSettingsUi();
  setBusy(state.busy);

  runButton.addEventListener("click", runAutoEffect);
  settingsButton.addEventListener("click", () => {
    tools.classList.toggle("open");
    settingsButton.classList.toggle("active", tools.classList.contains("open"));
  });
  tools.querySelector("[data-ic-mosaic-rerun]").addEventListener("click", runAutoEffect);
  tools.querySelectorAll("[data-ic-mosaic-setting]").forEach((control) => {
    const update = () => {
      const key = control.dataset.icMosaicSetting;
      state.settings[key] = control.type === "checkbox"
        ? control.checked : control.type === "range" ? Number(control.value) : control.value;
      state.settings = normalizedSettings(state.settings);
      saveSettings();
      syncSettingsUi();
    };
    control.addEventListener("input", update);
    control.addEventListener("change", update);
  });

  state.modalObserver?.disconnect();
  state.modalObserver = new MutationObserver(() => {
    if (!modal.classList.contains("open")) {
      state.runToken += 1;
      tools.classList.remove("open");
      settingsButton.classList.remove("active");
      setStatus("");
    }
  });
  state.modalObserver.observe(modal, { attributes: true, attributeFilter: ["class"] });
  window.refreshIcons?.();
}

function syncSettingsUi() {
  if (!state.tools) return;
  state.tools.querySelectorAll("[data-ic-mosaic-setting]").forEach((control) => {
    const value = state.settings[control.dataset.icMosaicSetting];
    if (control.type === "checkbox") control.checked = Boolean(value);
    else control.value = String(value);
  });
  for (const key of ["paddingPercent", "blockScalePercent", "lineScalePercent", "glowScalePercent", "opacityPercent"]) {
    const output = state.tools.querySelector(`[data-ic-mosaic-output="${key}"]`);
    if (output) output.textContent = `${state.settings[key]}%`;
  }
  const meshMode = state.settings.effect === "cybermesh";
  state.tools.querySelectorAll(".ic-effect-mosaic").forEach((node) => node.hidden = meshMode);
  state.tools.querySelectorAll(".ic-effect-cybermesh").forEach((node) => node.hidden = !meshMode);
  const label = state.runButton?.querySelector("span");
  if (label && !state.busy) label.textContent = meshMode ? "自动赛博网格" : "自动打码";
}

function setStatus(message, kind = "") {
  if (!state.status) return;
  state.status.textContent = message;
  state.status.dataset.kind = kind;
}

function setBusy(busy) {
  state.busy = busy;
  if (state.runButton) {
    state.runButton.disabled = busy;
    const label = state.runButton.querySelector("span");
    if (label) label.textContent = busy ? "检测中" : state.settings.effect === "cybermesh" ? "自动赛博网格" : "自动打码";
    state.runButton.classList.toggle("running", busy);
  }
  state.tools?.querySelectorAll("button,select,input").forEach((control) => control.disabled = busy);
}

function notify(message, error = false) {
  if (typeof window.toast === "function") window.toast(message);
  else if (error && typeof window.showErrorModal === "function") window.showErrorModal(message, "自动人脸特效");
}

function isEditorOpen() {
  return Boolean(state.modal?.classList.contains("open"));
}

function imageReady(image) {
  return image.complete && image.naturalWidth > 0 && image.naturalHeight > 0;
}

function waitForImageLoad(image, timeoutMs = 20000) {
  if (imageReady(image)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => finish(new Error("图片加载超时")), timeoutMs);
    const finish = (error) => {
      window.clearTimeout(timeout);
      image.removeEventListener("load", onLoad);
      image.removeEventListener("error", onError);
      error ? reject(error) : resolve();
    };
    const onLoad = () => finish();
    const onError = () => finish(new Error("图片加载失败"));
    image.addEventListener("load", onLoad, { once: true });
    image.addEventListener("error", onError, { once: true });
  });
}

async function waitForStableEditorImage(image) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await waitForImageLoad(image);
    const source = image.currentSrc || image.src;
    await new Promise((resolve) => window.setTimeout(resolve, 180));
    if (source === (image.currentSrc || image.src) && image.dataset.editorQuick !== "1") return;
  }
  await waitForImageLoad(image);
}

function selectedModelKeys() {
  if (state.settings.detectionModel === "short") return ["short"];
  if (state.settings.detectionModel === "full") return ["full"];
  return ["short", "full"];
}

async function visionFileset() {
  return FilesetResolver.forVisionTasks(WASM_ROOT);
}

async function detectorInstance(key) {
  if (!state.detectorPromises.has(key)) {
    state.detectorPromises.set(key, (async () => {
      const vision = await visionFileset();
      return FaceDetector.createFromOptions(vision, {
        baseOptions: { modelAssetPath: MODEL_URLS[key] },
        runningMode: "IMAGE",
        minDetectionConfidence: recognitionProfile(state.settings.recognitionStrength).minScore
      });
    })().catch((error) => {
      state.detectorPromises.delete(key);
      throw error;
    }));
  }
  return state.detectorPromises.get(key);
}

async function detectorInstances() {
  const detectors = await Promise.all(selectedModelKeys().map(detectorInstance));
  const confidence = recognitionProfile(state.settings.recognitionStrength).minScore;
  await Promise.all(detectors.map((detector) => detector.setOptions?.({ minDetectionConfidence: confidence })));
  return detectors;
}

async function landmarkerInstance() {
  if (!state.landmarkerPromise) {
    state.landmarkerPromise = (async () => {
      const vision = await visionFileset();
      return FaceLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: MODEL_URLS.landmarker },
        runningMode: "IMAGE",
        numFaces: 1,
        minFaceDetectionConfidence: 0.25,
        minFacePresenceConfidence: 0.25
      });
    })().catch((error) => {
      state.landmarkerPromise = null;
      throw error;
    });
  }
  return state.landmarkerPromise;
}

function croppedImage(image, windowRect) {
  const canvas = document.createElement("canvas");
  canvas.width = windowRect.width;
  canvas.height = windowRect.height;
  canvas.getContext("2d").drawImage(
    image, windowRect.x, windowRect.y, windowRect.width, windowRect.height,
    0, 0, windowRect.width, windowRect.height
  );
  return canvas;
}

async function detectAcrossWindows(detectors, image, bounds, runToken) {
  const detections = [];
  for (const windowRect of detectionScanWindows(bounds)) {
    if (runToken !== state.runToken || !isEditorOpen()) return [];
    const isFull = windowRect.x === 0 && windowRect.y === 0
      && windowRect.width === bounds.width && windowRect.height === bounds.height;
    const source = isFull ? image : croppedImage(image, windowRect);
    for (const detector of detectors) {
      const result = detector.detect(source);
      detections.push(...(result.detections || []).map((detection) => mapDetectionToWindow(detection, windowRect)));
    }
    await Promise.resolve();
  }
  return detections;
}

async function localizeFaces(image, faces, bounds, runToken) {
  const landmarker = await landmarkerInstance();
  const meshes = [];
  for (const face of faces) {
    if (runToken !== state.runToken || !isEditorOpen()) return [];
    const crop = expandRect(face, 0.15, bounds);
    const result = landmarker.detect(croppedImage(image, crop));
    const landmarks = result.faceLandmarks?.[0];
    if (landmarks?.length) meshes.push({ face, landmarks: mapLandmarksToImage(landmarks.slice(0, 468), crop, bounds) });
    await Promise.resolve();
  }
  return meshes;
}

function assertOverlay(image) {
  const overlay = document.getElementById("editDrawCanvas");
  if (!overlay?.width || !overlay.height) throw new Error("画笔图层尚未准备好");
  if (overlay.width !== image.naturalWidth || overlay.height !== image.naturalHeight) {
    throw new Error("画笔图层尺寸与图片不一致");
  }
  return overlay;
}

function paintMosaic(image, faces) {
  const overlay = assertOverlay(image);
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  const working = document.createElement("canvas");
  working.width = width;
  working.height = height;
  const workingContext = working.getContext("2d", { willReadFrequently: true });
  workingContext.drawImage(image, 0, 0, width, height);
  const regions = [];
  for (const face of faces) {
    const profile = autoMosaicProfile(state.settings.mosaicStrength, face.width, {
      paddingRatio: state.settings.paddingPercent / 100,
      blockScale: state.settings.blockScalePercent / 100
    });
    const region = expandRect(face, profile.paddingRatio, { width, height });
    if (region.width <= 0 || region.height <= 0) continue;
    const pixels = workingContext.getImageData(region.x, region.y, region.width, region.height);
    workingContext.putImageData(mosaicRegion(pixels, { x: 0, y: 0, width: region.width, height: region.height }, profile.blockSize), region.x, region.y);
    regions.push(region);
  }
  if (!regions.length) return 0;
  window.pushEditDrawHistory?.();
  const context = overlay.getContext("2d");
  for (const region of regions) {
    context.drawImage(working, region.x, region.y, region.width, region.height, region.x, region.y, region.width, region.height);
  }
  window.syncEditDrawingHistoryButtons?.();
  return regions.length;
}

function traceMesh(context, points, connections) {
  context.beginPath();
  for (const connection of connections) {
    const start = points[connection.start];
    const end = points[connection.end];
    if (!start || !end) continue;
    context.moveTo(start.x, start.y);
    context.lineTo(end.x, end.y);
  }
  context.stroke();
}

function paintCyberMeshes(image, meshes) {
  if (!meshes.length) return 0;
  const overlay = assertOverlay(image);
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  const context = overlay.getContext("2d");
  const style = cyberMeshStyle(state.settings.meshPreset, state.settings);
  const connections = FaceLandmarker.FACE_LANDMARKS_TESSELATION;
  window.pushEditDrawHistory?.();
  context.save();
  context.lineCap = "round";
  context.lineJoin = "round";
  context.globalAlpha = style.opacity;
  for (const mesh of meshes) {
    const points = mesh.landmarks.map((point) => ({ x: point.x * width, y: point.y * height }));
    const lineWidth = Math.max(1, Math.round(Math.max(1, mesh.face.width / 220) * style.lineScale));
    context.shadowBlur = 0;
    context.strokeStyle = style.shadow;
    context.lineWidth = lineWidth * 3;
    traceMesh(context, points, connections);
    if (style.glowScale > 0) {
      context.strokeStyle = style.glow;
      context.shadowColor = style.glow;
      context.shadowBlur = Math.max(1, lineWidth * 5 * style.glowScale);
      context.lineWidth = lineWidth * 2;
      traceMesh(context, points, connections);
    }
    context.shadowBlur = 0;
    context.strokeStyle = style.highlight;
    context.fillStyle = style.highlight;
    context.lineWidth = lineWidth;
    traceMesh(context, points, connections);
    if (style.showPoints) {
      for (const point of points) {
        context.beginPath();
        context.arc(point.x, point.y, Math.max(1, lineWidth), 0, Math.PI * 2);
        context.fill();
      }
    }
  }
  context.restore();
  window.syncEditDrawingHistoryButtons?.();
  return meshes.length;
}

async function runAutoEffect() {
  if (state.busy || !isEditorOpen()) return;
  const image = document.getElementById("cropImage");
  if (!image?.src) {
    setStatus("当前素材不是图片", "error");
    return;
  }

  const runToken = ++state.runToken;
  setBusy(true);
  state.tools?.classList.add("open");
  state.settingsButton?.classList.add("active");
  try {
    setStatus("准备图片…");
    await waitForStableEditorImage(image);
    if (runToken !== state.runToken || !isEditorOpen()) return;
    const bounds = { width: image.naturalWidth, height: image.naturalHeight };
    setStatus("加载本地人脸模型…");
    const detectors = await detectorInstances();
    if (runToken !== state.runToken || !isEditorOpen()) return;
    setStatus("正在识别人脸…");
    const detections = await detectAcrossWindows(detectors, image, bounds, runToken);
    const faces = dedupeDetections(filterDetections(detections, state.settings.recognitionStrength, bounds));
    if (runToken !== state.runToken || !isEditorOpen()) return;
    if (!faces.length) {
      setStatus("未检测到人脸，可调整识别设置", "warning");
      notify("未检测到人脸");
      return;
    }

    window.setImageEditMode("brush", true);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    if (runToken !== state.runToken || !isEditorOpen()) return;
    let painted;
    if (state.settings.effect === "cybermesh") {
      setStatus("正在定位面部网格…");
      const meshes = await localizeFaces(image, faces, bounds, runToken);
      if (runToken !== state.runToken || !isEditorOpen()) return;
      painted = paintCyberMeshes(image, meshes);
    } else {
      painted = paintMosaic(image, faces);
    }
    if (!painted) throw new Error("检测到候选脸，但没有得到可绘制的面部网格");
    const effectName = state.settings.effect === "cybermesh" ? "赛博网格" : "马赛克";
    setStatus(`已添加${effectName}：${painted} 张脸`, "success");
    notify(`已添加${effectName}：${painted} 张脸`);
    if (state.settings.autoApply) {
      if (typeof window.applyImageEdit !== "function") throw new Error("画布保存接口不可用，请关闭自动保存后手动应用");
      await window.applyImageEdit();
    }
  } catch (error) {
    console.error("[Face Effects]", error);
    const message = error?.name === "SecurityError"
      ? "图片像素受跨域限制，请重新上传到画布后再试"
      : `自动人脸特效失败：${error?.message || error}`;
    setStatus(message, "error");
    notify(message, true);
  } finally {
    setBusy(false);
  }
}

installUi();
window.addEventListener("load", installUi, { once: true });
new MutationObserver(() => {
  if (!state.runButton?.isConnected) installUi();
}).observe(document.documentElement, { childList: true, subtree: true });

window.InfiniteCanvasFaceMosaic = Object.freeze({
  version: VERSION,
  run: runAutoEffect,
  getSettings: () => ({ ...state.settings })
});
