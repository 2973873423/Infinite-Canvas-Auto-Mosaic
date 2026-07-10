import { FaceDetector, FilesetResolver } from "./vendor/mediapipe/vision_bundle.mjs";
import {
  autoMosaicProfile,
  dedupeDetections,
  detectionScanWindows,
  expandRect,
  filterDetections,
  mapDetectionToWindow,
  mosaicRegion,
  recognitionProfile
} from "./core.js";

const VERSION = "0.1.0";
const STORAGE_KEY = "infiniteCanvas.faceMosaic.settings.v1";
const DEFAULT_SETTINGS = Object.freeze({
  recognitionStrength: "standard",
  detectionModel: "mixed",
  mosaicStrength: "light",
  paddingPercent: 12,
  blockScalePercent: 100,
  autoApply: false
});
const MODEL_URLS = {
  short: new URL("./models/blaze_face_short_range.tflite", import.meta.url).href,
  full: new URL("./models/blaze_face_full_range.tflite", import.meta.url).href
};
const WASM_ROOT = new URL("./vendor/mediapipe/wasm/", import.meta.url).href;

const state = {
  busy: false,
  runToken: 0,
  detectorPromises: new Map(),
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
  const recognitionStrength = ["loose", "standard", "strict"].includes(value.recognitionStrength)
    ? value.recognitionStrength
    : DEFAULT_SETTINGS.recognitionStrength;
  const detectionModel = ["mixed", "short", "full"].includes(value.detectionModel)
    ? value.detectionModel
    : DEFAULT_SETTINGS.detectionModel;
  const mosaicStrength = ["light", "standard", "strong"].includes(value.mosaicStrength)
    ? value.mosaicStrength
    : DEFAULT_SETTINGS.mosaicStrength;
  return {
    recognitionStrength,
    detectionModel,
    mosaicStrength,
    paddingPercent: clamp(value.paddingPercent ?? DEFAULT_SETTINGS.paddingPercent, 0, 35),
    blockScalePercent: clamp(value.blockScalePercent ?? DEFAULT_SETTINGS.blockScalePercent, 50, 160),
    autoApply: Boolean(value.autoApply)
  };
}

function loadSettings() {
  try {
    return normalizedSettings(JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}"));
  } catch (_error) {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.settings));
  } catch (_error) {
    // The patch remains usable when storage is disabled.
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
    console.warn("[Face Mosaic] Infinite Canvas image editor hooks were not found.");
    return;
  }
  if (head.querySelector("[data-ic-face-mosaic-run]")) return;

  state.modal = modal;
  const controls = document.createElement("div");
  controls.className = "ic-face-mosaic-controls";
  const runButton = createIconButton({
    className: "image-edit-btn primary ic-face-mosaic-run",
    icon: "scan-face",
    label: "自动打码",
    title: "自动识别人脸并打码"
  });
  runButton.dataset.icFaceMosaicRun = "1";
  const settingsButton = createIconButton({
    className: "preview-icon-btn ic-face-mosaic-settings-button",
    icon: "settings-2",
    title: "自动打码设置"
  });
  controls.append(runButton, settingsButton);

  const headEnd = head.querySelector(":scope > .image-edit-head-end");
  const closeButton = head.querySelector(":scope > .preview-icon-btn");
  if (headEnd) headEnd.insertBefore(controls, headEnd.firstChild);
  else if (closeButton) head.insertBefore(controls, closeButton);
  else head.append(controls);

  const tools = document.createElement("div");
  tools.className = "image-edit-tools ic-face-mosaic-tools";
  tools.setAttribute("aria-label", "自动打码设置");
  tools.innerHTML = `
    <label><span>识别</span><select data-ic-mosaic-setting="recognitionStrength">
      <option value="loose">宽松</option><option value="standard">标准</option><option value="strict">严格</option>
    </select></label>
    <label><span>范围</span><select data-ic-mosaic-setting="detectionModel">
      <option value="mixed">混合</option><option value="short">近景</option><option value="full">远景</option>
    </select></label>
    <label><span>强度</span><select data-ic-mosaic-setting="mosaicStrength">
      <option value="light">轻隐私</option><option value="standard">标准隐私</option><option value="strong">强隐私</option>
    </select></label>
    <label class="ic-face-mosaic-range"><span>扩展 <output data-ic-mosaic-output="paddingPercent"></output></span>
      <input type="range" min="0" max="35" step="1" data-ic-mosaic-setting="paddingPercent">
    </label>
    <label class="ic-face-mosaic-range"><span>块大小 <output data-ic-mosaic-output="blockScalePercent"></output></span>
      <input type="range" min="50" max="160" step="5" data-ic-mosaic-setting="blockScalePercent">
    </label>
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

  runButton.addEventListener("click", runAutoMosaic);
  settingsButton.addEventListener("click", () => {
    tools.classList.toggle("open");
    settingsButton.classList.toggle("active", tools.classList.contains("open"));
  });
  tools.querySelector("[data-ic-mosaic-rerun]").addEventListener("click", runAutoMosaic);
  tools.querySelectorAll("[data-ic-mosaic-setting]").forEach((control) => {
    const update = () => {
      const key = control.dataset.icMosaicSetting;
      state.settings[key] = control.type === "checkbox" ? control.checked : control.type === "range" ? Number(control.value) : control.value;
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
  const padding = state.tools.querySelector('[data-ic-mosaic-output="paddingPercent"]');
  const blocks = state.tools.querySelector('[data-ic-mosaic-output="blockScalePercent"]');
  if (padding) padding.textContent = `${state.settings.paddingPercent}%`;
  if (blocks) blocks.textContent = state.settings.blockScalePercent === 100 ? "自动" : `${state.settings.blockScalePercent}%`;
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
    if (label) label.textContent = busy ? "检测中" : "自动打码";
    state.runButton.classList.toggle("running", busy);
  }
  state.tools?.querySelectorAll("button,select,input").forEach((control) => {
    control.disabled = busy;
  });
}

function notify(message, error = false) {
  if (typeof window.toast === "function") window.toast(message);
  else if (error && typeof window.showErrorModal === "function") window.showErrorModal(message, "自动打码");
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

async function detectorInstance(key) {
  if (!state.detectorPromises.has(key)) {
    state.detectorPromises.set(key, createDetector(key).catch((error) => {
      state.detectorPromises.delete(key);
      throw error;
    }));
  }
  return state.detectorPromises.get(key);
}

async function createDetector(key) {
  const vision = await FilesetResolver.forVisionTasks(WASM_ROOT);
  return FaceDetector.createFromOptions(vision, {
    baseOptions: { modelAssetPath: MODEL_URLS[key] },
    runningMode: "IMAGE",
    minDetectionConfidence: recognitionProfile(state.settings.recognitionStrength).minScore
  });
}

async function detectorInstances() {
  const detectors = await Promise.all(selectedModelKeys().map(detectorInstance));
  const confidence = recognitionProfile(state.settings.recognitionStrength).minScore;
  await Promise.all(detectors.map((detector) => detector.setOptions?.({ minDetectionConfidence: confidence })));
  return detectors;
}

function croppedImage(image, windowRect) {
  const canvas = document.createElement("canvas");
  canvas.width = windowRect.width;
  canvas.height = windowRect.height;
  canvas.getContext("2d").drawImage(
    image,
    windowRect.x,
    windowRect.y,
    windowRect.width,
    windowRect.height,
    0,
    0,
    windowRect.width,
    windowRect.height
  );
  return canvas;
}

async function detectAcrossWindows(detectors, image, bounds, runToken) {
  const detections = [];
  for (const windowRect of detectionScanWindows(bounds)) {
    if (runToken !== state.runToken || !isEditorOpen()) return [];
    const isFull = windowRect.x === 0 && windowRect.y === 0 && windowRect.width === bounds.width && windowRect.height === bounds.height;
    const source = isFull ? image : croppedImage(image, windowRect);
    for (const detector of detectors) {
      const result = detector.detect(source);
      detections.push(...(result.detections || []).map((detection) => mapDetectionToWindow(detection, windowRect)));
    }
    await Promise.resolve();
  }
  return detections;
}

function paintFaces(image, faces) {
  const overlay = document.getElementById("editDrawCanvas");
  if (!overlay?.width || !overlay.height) throw new Error("画笔图层尚未准备好");
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  if (overlay.width !== width || overlay.height !== height) throw new Error("画笔图层尺寸与图片不一致");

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
    const mosaicked = mosaicRegion(
      pixels,
      { x: 0, y: 0, width: region.width, height: region.height },
      profile.blockSize
    );
    workingContext.putImageData(mosaicked, region.x, region.y);
    regions.push(region);
  }

  window.pushEditDrawHistory?.();
  const overlayContext = overlay.getContext("2d");
  for (const region of regions) {
    overlayContext.drawImage(
      working,
      region.x,
      region.y,
      region.width,
      region.height,
      region.x,
      region.y,
      region.width,
      region.height
    );
  }
  window.syncEditDrawingHistoryButtons?.();
  return regions.length;
}

async function runAutoMosaic() {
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
    setStatus("准备图片...");
    await waitForStableEditorImage(image);
    if (runToken !== state.runToken || !isEditorOpen()) return;
    const bounds = { width: image.naturalWidth, height: image.naturalHeight };

    setStatus("加载人脸模型...");
    const detectors = await detectorInstances();
    if (runToken !== state.runToken || !isEditorOpen()) return;

    setStatus("正在识别人脸...");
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
    const painted = paintFaces(image, faces);
    setStatus(`已打码 ${painted} 张脸`, "success");
    notify(`已自动打码 ${painted} 张脸`);
    if (state.settings.autoApply && painted > 0) {
      if (typeof window.applyImageEdit !== "function") throw new Error("画布保存接口不可用，请关闭自动保存后手动应用画笔");
      await window.applyImageEdit();
    }
  } catch (error) {
    console.error("[Face Mosaic]", error);
    const message = error?.name === "SecurityError"
      ? "图片像素受跨域限制，请重新上传到画布后再试"
      : `自动打码失败：${error?.message || error}`;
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
  run: runAutoMosaic,
  getSettings: () => ({ ...state.settings })
});
