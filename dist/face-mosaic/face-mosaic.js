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
  recognitionProfile,
  selectVideoRecorderFormat,
  updateVideoFaceTracks,
  validateVideoExportRequest,
  videoBitrate,
  videoFrameRate,
  videoOutputSize
} from "./core.js";

const VERSION = "0.3.0";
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
  videoLandmarkerPromise: null,
  videoLandmarkerConfidence: null,
  settings: loadSettings(),
  modal: null,
  runButton: null,
  settingsButton: null,
  tools: null,
  status: null,
  modalObserver: null,
  video: {
    enabled: false,
    overlay: null,
    inferenceCanvas: null,
    tracks: [],
    frameCallback: 0,
    frameCallbackKind: "",
    lastInferenceAt: -Infinity,
    inferencePending: false,
    source: "",
    exportSession: null
  }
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
    <label class="ic-image-only"><span>效果</span><select data-ic-mosaic-setting="effect">
      <option value="mosaic">马赛克</option><option value="cybermesh">赛博金属网格</option>
    </select></label>
    <label><span>识别</span><select data-ic-mosaic-setting="recognitionStrength">
      <option value="loose">宽松</option><option value="standard">标准</option><option value="strict">严格</option>
    </select></label>
    <label class="ic-image-only"><span>范围</span><select data-ic-mosaic-setting="detectionModel">
      <option value="mixed">混合</option><option value="short">近景</option><option value="full">远景</option>
    </select></label>
    <label class="ic-image-only ic-effect-mosaic"><span>强度</span><select data-ic-mosaic-setting="mosaicStrength">
      <option value="light">轻隐私</option><option value="standard">标准隐私</option><option value="strong">强隐私</option>
    </select></label>
    <label class="ic-image-only ic-face-mosaic-range ic-effect-mosaic"><span>扩展 <output data-ic-mosaic-output="paddingPercent"></output></span>
      <input type="range" min="0" max="35" step="1" data-ic-mosaic-setting="paddingPercent">
    </label>
    <label class="ic-image-only ic-face-mosaic-range ic-effect-mosaic"><span>块大小 <output data-ic-mosaic-output="blockScalePercent"></output></span>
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
    <label class="ic-image-only ic-face-mosaic-toggle"><input type="checkbox" data-ic-mosaic-setting="autoApply"><span>自动保存</span></label>
    <button type="button" class="image-edit-btn secondary ic-image-only" data-ic-mosaic-rerun title="重新检测">
      <i data-lucide="refresh-cw" class="w-4 h-4"></i><span>重新检测</span>
    </button>
    <button type="button" class="image-edit-btn primary ic-video-only" data-ic-video-export title="从头播放并导出静音视频">
      <i data-lucide="download" class="w-4 h-4"></i><span>导出视频</span>
    </button>
    <button type="button" class="image-edit-btn secondary ic-video-only" data-ic-video-cancel title="取消导出" hidden>
      <i data-lucide="x" class="w-4 h-4"></i><span>取消</span>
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

  runButton.addEventListener("click", run);
  settingsButton.addEventListener("click", () => {
    tools.classList.toggle("open");
    settingsButton.classList.toggle("active", tools.classList.contains("open"));
  });
  tools.querySelector("[data-ic-mosaic-rerun]").addEventListener("click", run);
  tools.querySelector("[data-ic-video-export]").addEventListener("click", exportVideo);
  tools.querySelector("[data-ic-video-cancel]").addEventListener("click", cancelVideoExport);
  tools.querySelectorAll("[data-ic-mosaic-setting]").forEach((control) => {
    const update = () => {
      const key = control.dataset.icMosaicSetting;
      state.settings[key] = control.type === "checkbox"
        ? control.checked : control.type === "range" ? Number(control.value) : control.value;
      state.settings = normalizedSettings(state.settings);
      saveSettings();
      syncSettingsUi();
      if (isVideoEditor()) {
        state.video.lastInferenceAt = -Infinity;
        drawVideoMesh(state.video.overlay);
      }
    };
    control.addEventListener("input", update);
    control.addEventListener("change", update);
  });

  state.modalObserver?.disconnect();
  state.modalObserver = new MutationObserver(() => {
    if (!modal.classList.contains("open")) {
      state.runToken += 1;
      disposeVideoSession();
      setBusy(false);
      tools.classList.remove("open");
      settingsButton.classList.remove("active");
      setStatus("");
    }
    syncMediaUi();
  });
  state.modalObserver.observe(modal, { attributes: true, subtree: true, attributeFilter: ["class", "src"] });
  document.getElementById("previewCurrentVideo")?.addEventListener("seeked", resetVideoTracks);
  document.getElementById("previewCurrentVideo")?.addEventListener("loadedmetadata", syncMediaUi);
  syncMediaUi();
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
  const videoMode = isVideoEditor();
  state.tools.querySelectorAll(".ic-image-only").forEach((node) => node.hidden = videoMode);
  state.tools.querySelectorAll(".ic-video-only").forEach((node) => {
    node.hidden = !videoMode
      || (node.matches("[data-ic-video-cancel]") && !state.video.exportSession)
      || (node.matches("[data-ic-video-export]") && Boolean(state.video.exportSession));
  });
  state.tools.querySelectorAll(".ic-effect-mosaic").forEach((node) => node.hidden = videoMode || meshMode);
  state.tools.querySelectorAll(".ic-effect-cybermesh").forEach((node) => node.hidden = !videoMode && !meshMode);
  syncRunButtonLabel();
}

function syncMediaUi() {
  if (!state.tools) return;
  const videoMode = isVideoEditor();
  state.tools.classList.toggle("ic-video-mode", videoMode);
  if (!videoMode && (state.video.enabled || state.video.exportSession)) disposeVideoSession();
  syncSettingsUi();
}

function syncRunButtonLabel() {
  const label = state.runButton?.querySelector("span");
  if (!label) return;
  if (state.video.exportSession) label.textContent = "导出中";
  else if (state.busy) label.textContent = isVideoEditor() ? "加载中" : "检测中";
  else if (isVideoEditor()) label.textContent = state.video.enabled ? "关闭网格预览" : "开启网格预览";
  else label.textContent = state.settings.effect === "cybermesh" ? "自动赛博网格" : "自动打码";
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
    state.runButton.classList.toggle("running", busy);
  }
  state.tools?.querySelectorAll("button,select,input").forEach((control) => {
    control.disabled = busy && !control.matches("[data-ic-video-cancel]");
  });
  syncRunButtonLabel();
}

function notify(message, error = false) {
  if (typeof window.toast === "function") window.toast(message);
  else if (error && typeof window.showErrorModal === "function") window.showErrorModal(message, "自动人脸特效");
}

function isEditorOpen() {
  return Boolean(state.modal?.classList.contains("open"));
}

function isVideoEditor() {
  const panel = state.modal?.querySelector(".image-edit-panel");
  const video = document.getElementById("previewCurrentVideo");
  return Boolean(panel?.classList.contains("video-preview-mode") && video);
}

function currentVideo() {
  return document.getElementById("previewCurrentVideo");
}

function videoSource(video = currentVideo()) {
  return video?.currentSrc || video?.getAttribute("src") || "";
}

function resetVideoTracks() {
  state.video.tracks = [];
  state.video.lastInferenceAt = -Infinity;
  drawVideoMesh(state.video.overlay);
}

function ensureVideoOverlay(video) {
  const frame = document.getElementById("previewFrame");
  if (!frame || !video) throw new Error("视频预览器尚未准备好");
  let overlay = frame.querySelector(".ic-cybermesh-video-overlay");
  if (!overlay) {
    overlay = document.createElement("canvas");
    overlay.className = "ic-cybermesh-video-overlay";
    overlay.setAttribute("aria-hidden", "true");
    video.insertAdjacentElement("afterend", overlay);
  }
  const size = videoOutputSize(video.videoWidth, video.videoHeight);
  if (overlay.width !== size.width || overlay.height !== size.height) {
    overlay.width = size.width;
    overlay.height = size.height;
  }
  state.video.overlay = overlay;
  return overlay;
}

async function videoLandmarkerInstance() {
  if (!state.videoLandmarkerPromise) {
    state.videoLandmarkerPromise = (async () => {
      const vision = await visionFileset();
      return FaceLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: MODEL_URLS.landmarker },
        runningMode: "VIDEO",
        numFaces: 4,
        minFaceDetectionConfidence: recognitionProfile(state.settings.recognitionStrength).minScore,
        minFacePresenceConfidence: 0.25,
        minTrackingConfidence: 0.25
      });
    })().catch((error) => {
      state.videoLandmarkerPromise = null;
      throw error;
    });
  }
  const landmarker = await state.videoLandmarkerPromise;
  const confidence = recognitionProfile(state.settings.recognitionStrength).minScore;
  if (state.videoLandmarkerConfidence !== confidence) {
    await landmarker.setOptions?.({ minFaceDetectionConfidence: confidence });
    state.videoLandmarkerConfidence = confidence;
  }
  return landmarker;
}

function videoInferenceCanvas(video) {
  const longest = Math.max(video.videoWidth, video.videoHeight);
  const scale = Math.min(1, 960 / longest);
  const width = Math.max(1, Math.round(video.videoWidth * scale));
  const height = Math.max(1, Math.round(video.videoHeight * scale));
  const canvas = state.video.inferenceCanvas || document.createElement("canvas");
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  state.video.inferenceCanvas = canvas;
  return canvas;
}

async function inferVideoFrame(video, timestamp, runToken) {
  if (timestamp - state.video.lastInferenceAt < 100) return;
  state.video.lastInferenceAt = timestamp;
  const canvas = videoInferenceCanvas(video);
  canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
  const landmarker = await videoLandmarkerInstance();
  const result = await Promise.resolve(landmarker.detectForVideo(canvas, timestamp));
  if (runToken !== state.runToken) return;
  state.video.tracks = updateVideoFaceTracks(
    state.video.tracks,
    (result.faceLandmarks || []).slice(0, 4).map((landmarks) => landmarks.slice(0, 468)),
    timestamp
  );
}

function drawMeshLandmarks(context, tracks, width, height) {
  const style = cyberMeshStyle(state.settings.meshPreset, state.settings);
  const connections = FaceLandmarker.FACE_LANDMARKS_TESSELATION;
  context.save();
  context.lineCap = "round";
  context.lineJoin = "round";
  context.globalAlpha = style.opacity;
  for (const track of tracks) {
    const points = track.landmarks.map((point) => ({ x: point.x * width, y: point.y * height }));
    if (!points.length) continue;
    const xs = points.map((point) => point.x);
    const faceWidth = Math.max(...xs) - Math.min(...xs);
    const lineWidth = Math.max(1, Math.round(Math.max(1, faceWidth / 220) * style.lineScale));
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
}

function drawVideoMesh(overlay = state.video.overlay) {
  if (!overlay?.width || !overlay.height) return;
  const context = overlay.getContext("2d");
  context.clearRect(0, 0, overlay.width, overlay.height);
  drawMeshLandmarks(context, state.video.tracks, overlay.width, overlay.height);
}

function cancelPreviewFrame(video = currentVideo()) {
  if (!state.video.frameCallback) return;
  if (state.video.frameCallbackKind === "video") video?.cancelVideoFrameCallback?.(state.video.frameCallback);
  else cancelAnimationFrame(state.video.frameCallback);
  state.video.frameCallback = 0;
  state.video.frameCallbackKind = "";
}

function schedulePreviewFrame(runToken = state.runToken) {
  const video = currentVideo();
  if (runToken !== state.runToken || !state.video.enabled || state.video.exportSession || !video) return;
  const callback = async (now) => {
    state.video.frameCallback = 0;
    state.video.frameCallbackKind = "";
    const source = videoSource(video);
    if (runToken !== state.runToken || !state.video.enabled || state.video.exportSession || !isEditorOpen()) return;
    if (source !== state.video.source) {
      state.video.source = source;
      resetVideoTracks();
    }
    try {
      if (!state.video.inferencePending && video.readyState >= 2) {
        state.video.inferencePending = true;
        await inferVideoFrame(video, now, runToken);
        state.video.inferencePending = false;
      }
      if (runToken !== state.runToken || state.video.exportSession) return;
      drawVideoMesh(ensureVideoOverlay(video));
    } catch (error) {
      state.video.inferencePending = false;
      console.error("[Face Effects] video preview", error);
      setStatus(`视频预览失败：${error?.message || error}`, "error");
      stopVideoPreview();
      return;
    }
    schedulePreviewFrame(runToken);
  };
  state.video.frameCallbackKind = video.requestVideoFrameCallback ? "video" : "animation";
  state.video.frameCallback = state.video.frameCallbackKind === "video"
    ? video.requestVideoFrameCallback(callback)
    : requestAnimationFrame(callback);
}

async function startVideoPreview() {
  const video = currentVideo();
  if (!video || !video.videoWidth || !video.videoHeight) {
    setStatus("视频元数据尚未加载", "warning");
    return;
  }
  const runToken = ++state.runToken;
  state.video.enabled = true;
  state.video.source = videoSource(video);
  resetVideoTracks();
  ensureVideoOverlay(video);
  state.tools?.classList.add("open");
  state.settingsButton?.classList.add("active");
  setBusy(true);
  setStatus("加载本地视频人脸模型…");
  try {
    await videoLandmarkerInstance();
    if (runToken !== state.runToken || !state.video.enabled || !isEditorOpen()) return;
    setStatus("网格预览已开启", "success");
    schedulePreviewFrame(runToken);
  } catch (error) {
    if (runToken === state.runToken) {
      state.video.enabled = false;
      setStatus(`视频预览失败：${error?.message || error}`, "error");
    }
  } finally {
    if (runToken === state.runToken) {
      setBusy(false);
      syncSettingsUi();
    }
  }
}

function stopVideoPreview(removeOverlay = false) {
  state.runToken += 1;
  state.video.enabled = false;
  cancelPreviewFrame();
  resetVideoTracks();
  if (removeOverlay) {
    state.video.overlay?.remove();
    state.video.overlay = null;
  }
  syncSettingsUi();
}

function cancelVideoExport() {
  const session = state.video.exportSession;
  if (!session) return;
  session.cancelled = true;
  session.uploadController?.abort();
  if (session.recorder?.state !== "inactive") session.recorder?.stop();
  session.stream?.getTracks().forEach((track) => track.stop());
  currentVideo()?.pause?.();
  session.finish?.();
  setStatus("正在取消导出…", "warning");
}

function disposeVideoSession() {
  const exportSession = state.video.exportSession;
  cancelVideoExport();
  if (state.video.exportSession === exportSession) state.video.exportSession = null;
  stopVideoPreview(true);
  state.video.inferenceCanvas = null;
  state.video.source = "";
  state.video.inferencePending = false;
  const promise = state.videoLandmarkerPromise;
  state.videoLandmarkerPromise = null;
  state.videoLandmarkerConfidence = null;
  promise?.then((landmarker) => landmarker.close?.()).catch(() => {});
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

function videoMetadata(video) {
  const editing = window.currentEditImage?.() || {};
  const image = editing.image || {};
  return {
    editing,
    duration: Number(video.duration),
    width: Number(video.videoWidth),
    height: Number(video.videoHeight),
    frameRate: videoFrameRate(Number(image.fps || image.frame_rate || image.frameRate || 0))
  };
}

function validateVideoExport(video) {
  const metadata = videoMetadata(video);
  const error = !videoSource(video) ? "不支持直播流或时长未知的视频" : validateVideoExportRequest(metadata, {
    frameCallbacks: typeof video.requestVideoFrameCallback === "function",
    recording: typeof HTMLCanvasElement.prototype.captureStream === "function" && typeof MediaRecorder === "function",
    host: typeof window.createImageNodeAt === "function"
  });
  if (error) throw new Error(error);
  return metadata;
}

function seekVideo(video, time) {
  if (Math.abs(video.currentTime - time) < 0.002) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => finish(new Error("视频跳转超时")), 10_000);
    const finish = (error) => {
      window.clearTimeout(timeout);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("error", onError);
      error ? reject(error) : resolve();
    };
    const onSeeked = () => finish();
    const onError = () => finish(new Error("视频跳转失败"));
    video.addEventListener("seeked", onSeeked, { once: true });
    video.addEventListener("error", onError, { once: true });
    video.currentTime = time;
  });
}

function recorderOptions(width, height) {
  const format = selectVideoRecorderFormat((mime) => MediaRecorder.isTypeSupported?.(mime) === true);
  return {
    format,
    options: {
      ...(format.mimeType ? { mimeType: format.mimeType } : {}),
      videoBitsPerSecond: videoBitrate(width, height)
    }
  };
}

async function recordCyberMeshVideo(video, metadata, session) {
  const size = videoOutputSize(metadata.width, metadata.height);
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext("2d");
  const stream = canvas.captureStream(metadata.frameRate);
  const { format, options } = recorderOptions(size.width, size.height);
  const recorder = new MediaRecorder(stream, options);
  const chunks = [];
  session.recorder = recorder;
  session.stream = stream;
  recorder.addEventListener("dataavailable", (event) => {
    if (event.data?.size) chunks.push(event.data);
  });
  const stopped = new Promise((resolve) => recorder.addEventListener("stop", resolve, { once: true }));

  await seekVideo(video, 0);
  resetVideoTracks();
  context.drawImage(video, 0, 0, size.width, size.height);
  recorder.start(1000);
  await new Promise((resolve, reject) => {
    let frameCallback = 0;
    let settled = false;
    const timeout = window.setTimeout(() => finish(new Error("视频导出播放超时")), (metadata.duration + 10) * 1000);
    const finish = (error) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      if (frameCallback) video.cancelVideoFrameCallback(frameCallback);
      video.removeEventListener("ended", onEnded);
      video.removeEventListener("error", onError);
      session.finish = null;
      error ? reject(error) : resolve();
    };
    const onEnded = () => finish();
    const onError = () => finish(new Error("视频播放失败"));
    const frame = async (now) => {
      frameCallback = 0;
      if (session.cancelled) return finish();
      if (videoSource(video) !== session.source) {
        session.cancelled = true;
        return finish();
      }
      try {
        await inferVideoFrame(video, now, session.runToken);
        context.clearRect(0, 0, size.width, size.height);
        context.drawImage(video, 0, 0, size.width, size.height);
        drawMeshLandmarks(context, state.video.tracks, size.width, size.height);
        drawVideoMesh(ensureVideoOverlay(video));
        setStatus(`正在导出 ${Math.min(metadata.duration, video.currentTime).toFixed(1)} / ${metadata.duration.toFixed(1)} 秒`);
      } catch (error) {
        return finish(error);
      }
      if (video.ended) finish();
      else frameCallback = video.requestVideoFrameCallback(frame);
    };
    session.finish = finish;
    video.addEventListener("ended", onEnded, { once: true });
    video.addEventListener("error", onError, { once: true });
    frameCallback = video.requestVideoFrameCallback(frame);
    video.play().catch(finish);
  });

  if (recorder.state !== "inactive") recorder.stop();
  await stopped;
  stream.getTracks().forEach((track) => track.stop());
  if (session.cancelled) return null;
  const mimeType = recorder.mimeType || format.mimeType || "video/webm";
  if (!chunks.some((chunk) => chunk.size > 0)) throw new Error("浏览器没有生成视频数据");
  return {
    blob: new Blob(chunks, { type: mimeType }),
    extension: mimeType.includes("mp4") ? "mp4" : format.extension,
    width: size.width,
    height: size.height
  };
}

function videoExportName(editing, extension) {
  const raw = editing.image?.name || String(editing.image?.url || "").split("/").pop() || "video";
  const base = String(raw).split(/[?#]/)[0].replace(/\.[a-z0-9]{2,8}$/i, "").replace(/[\\/:*?"<>|]/g, "-") || "video";
  return `${base}-cybermesh.${extension}`;
}

function downloadVideo(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function addExportedVideoToCanvas(result, metadata, filename, session) {
  if (session.cancelled) return { cancelled: true };
  if (result.blob.size > 50 * 1024 * 1024) {
    downloadVideo(result.blob, filename);
    return { localOnly: true, reason: "成片超过 50MB，已下载到本地" };
  }
  const uploadController = new AbortController();
  session.uploadController = uploadController;
  try {
    const file = new File([result.blob], filename, { type: result.blob.type });
    const form = new FormData();
    form.append("files", file, filename);
    // ponytail: use the host endpoint directly because its upload helper cannot abort when the editor closes.
    const response = await fetch("/api/ai/upload", {
      method: "POST",
      body: form,
      signal: uploadController.signal
    });
    if (!response.ok) throw new Error((await response.text()) || "上传失败");
    const uploaded = (await response.json()).files?.[0];
    if (!uploaded?.url) throw new Error("上传没有返回文件地址");
    if (session.cancelled) return { cancelled: true };
    const sourceRect = metadata.editing.node ? window.nodeRect?.(metadata.editing.node) : null;
    const point = sourceRect
      ? { x: sourceRect.x + sourceRect.width + 240, y: sourceRect.y + sourceRect.height / 2 }
      : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    window.pushUndo?.();
    window.clearSelection?.();
    window.createImageNodeAt(point, [{
      ...uploaded,
      name: filename,
      kind: "video",
      natural_w: result.width,
      natural_h: result.height,
      duration: metadata.duration
    }], { select: true, skipUndo: true });
    return { localOnly: false };
  } catch (error) {
    if (session.cancelled || error?.name === "AbortError") return { cancelled: true };
    downloadVideo(result.blob, filename);
    return { localOnly: true, reason: `上传失败，已下载到本地：${error?.message || error}` };
  } finally {
    if (session.uploadController === uploadController) session.uploadController = null;
  }
}

async function exportVideo() {
  if (state.busy || !isEditorOpen() || !isVideoEditor()) return;
  const video = currentVideo();
  let metadata;
  try {
    metadata = validateVideoExport(video);
  } catch (error) {
    setStatus(error.message, "error");
    notify(error.message, true);
    return;
  }
  const original = {
    source: videoSource(video),
    time: video.currentTime,
    paused: video.paused,
    muted: video.muted,
    volume: video.volume,
    playbackRate: video.playbackRate
  };
  const session = {
    cancelled: false,
    finish: null,
    recorder: null,
    stream: null,
    uploadController: null,
    runToken: ++state.runToken,
    source: original.source
  };
  state.video.exportSession = session;
  cancelPreviewFrame(video);
  syncSettingsUi();
  setBusy(true);
  video.muted = true;
  video.volume = 0;
  video.playbackRate = 1;
  try {
    setStatus("准备静音视频导出…");
    await videoLandmarkerInstance();
    if (session.cancelled) return;
    while (state.video.inferencePending && !session.cancelled) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    if (session.cancelled) return;
    const result = await recordCyberMeshVideo(video, metadata, session);
    if (!result || session.cancelled) {
      if (state.video.exportSession === session && isEditorOpen()) setStatus("已取消导出", "warning");
      return;
    }
    const filename = videoExportName(metadata.editing, result.extension);
    setStatus("正在上传成片…");
    const saved = await addExportedVideoToCanvas(result, metadata, filename, session);
    if (saved.cancelled || session.cancelled) {
      if (state.video.exportSession === session && isEditorOpen()) setStatus("已取消导出", "warning");
      return;
    }
    setStatus(saved.localOnly ? saved.reason : "赛博网格视频已添加到原视频右侧", saved.localOnly ? "warning" : "success");
    notify(saved.localOnly ? saved.reason : "赛博网格视频已导出");
  } catch (error) {
    if (session.cancelled) return;
    console.error("[Face Effects] video export", error);
    const message = `视频导出失败：${error?.message || error}`;
    setStatus(message, "error");
    notify(message, true);
  } finally {
    if (session.recorder?.state !== "inactive") session.recorder?.stop();
    session.stream?.getTracks().forEach((track) => track.stop());
    const isCurrentSession = state.video.exportSession === session;
    if (isCurrentSession) state.video.exportSession = null;
    if (isCurrentSession && videoSource(video) === original.source && isEditorOpen()) {
      video.pause();
      try { await seekVideo(video, Math.min(original.time, metadata.duration)); } catch (_error) {}
      video.muted = original.muted;
      video.volume = original.volume;
      video.playbackRate = original.playbackRate;
      if (!original.paused) video.play().catch(() => {});
    }
    if (isCurrentSession) {
      setBusy(false);
      syncSettingsUi();
      if (state.video.enabled && isEditorOpen()) schedulePreviewFrame(state.runToken);
    }
  }
}

function run() {
  return isVideoEditor()
    ? (state.video.enabled ? stopVideoPreview() : startVideoPreview())
    : runAutoEffect();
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
  run,
  getSettings: () => ({ ...state.settings })
});
