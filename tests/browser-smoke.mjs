import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const playwright = require(process.env.PLAYWRIGHT_PATH || "playwright");
const { chromium } = playwright;
const baseUrl = (process.env.CANVAS_URL || "http://localhost:3000").replace(/\/$/, "");
const smokeImagePath = process.env.MOSAIC_SMOKE_IMAGE_PATH || "";
const smokeImage = smokeImagePath
  ? `data:image/${path.extname(smokeImagePath).slice(1) || "png"};base64,${readFileSync(smokeImagePath).toString("base64")}`
  : process.env.MOSAIC_SMOKE_IMAGE_URL || `${baseUrl}/static/face-mosaic/__smoke_face.jpeg`;
const screenshotPath = process.env.MOSAIC_SCREENSHOT || "";
const mobileScreenshotPath = process.env.MOSAIC_MOBILE_SCREENSHOT || "";
const browserExecutable = process.env.BROWSER_EXECUTABLE || undefined;
const canvasIndex = await fetch(`${baseUrl}/api/canvases`).then((response) => response.json());
const canvases = Array.isArray(canvasIndex.canvases) ? canvasIndex.canvases : [];
const classicCanvasId = process.env.CLASSIC_CANVAS_ID || [...canvases]
  .filter((canvas) => canvas.kind !== "smart")
  .sort((a, b) => Number(a.node_count || 0) - Number(b.node_count || 0))[0]?.id;
const smartCanvasId = process.env.SMART_CANVAS_ID || canvases.find((canvas) => canvas.kind === "smart")?.id;
assert.ok(classicCanvasId, "no classic canvas is available for the browser smoke test");
assert.ok(smartCanvasId, "no smart canvas is available for the browser smoke test");

const browser = await chromium.launch({ headless: true, executablePath: browserExecutable });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });

  async function openCanvas(pageName, canvasId) {
    const page = await context.newPage();
    const failures = [];
    const diagnostics = [];
    const pluginRequests = [];
    page.on("console", (message) => {
      if (message.type() === "error" || message.text().includes("Face Effects")) diagnostics.push(`console: ${message.text()}`);
    });
    page.on("pageerror", (error) => diagnostics.push(`pageerror: ${error.message}`));
    page.on("requestfailed", (request) => {
      if (request.url().includes("/face-mosaic/")) failures.push(`${request.url()}: ${request.failure()?.errorText}`);
    });
    page.on("request", (request) => {
      if (request.url().includes("/face-mosaic/")) pluginRequests.push(request.url());
    });
    await page.goto(`${baseUrl}/static/${pageName}?id=${encodeURIComponent(canvasId)}`, { waitUntil: "load" });
    await page.waitForTimeout(750);
    try {
      await page.waitForSelector("[data-ic-face-mosaic-run]", { state: "attached", timeout: 30000 });
    } catch (error) {
      const facts = await page.evaluate(() => ({
        api: Boolean(window.InfiniteCanvasFaceMosaic),
        modal: Boolean(document.getElementById("imageEditModal")),
        head: Boolean(document.querySelector("#imageEditModal .image-edit-head")),
        hook: typeof window.setImageEditMode,
        bodyConnected: document.body?.isConnected
      }));
      throw new Error(`${pageName} did not install the patch UI: ${[...diagnostics, ...failures, JSON.stringify(facts)].join(" | ") || error.message}`);
    }
    assert.equal(await page.locator("[data-ic-face-mosaic-run]").count(), 1);
    assert.deepEqual(failures, []);
    page.pluginRequests = pluginRequests;
    return page;
  }

  async function setSmokeImage(page) {
    await page.evaluate((url) => {
      const modal = document.getElementById("imageEditModal");
      const image = document.getElementById("cropImage");
      modal.classList.add("open");
      image.removeAttribute("crossorigin");
      image.src = url;
    }, smokeImage);
    await page.waitForFunction(() => {
      const image = document.getElementById("cropImage");
      return image?.complete && image.naturalWidth > 0 && image.naturalHeight > 0;
    });
  }

  const smartPage = await openCanvas("smart-canvas.html", smartCanvasId);
  console.log("smoke: smart canvas loaded");
  await smartPage.setViewportSize({ width: 390, height: 844 });
  await smartPage.reload({ waitUntil: "load" });
  await smartPage.waitForSelector("[data-ic-face-mosaic-run]", { state: "attached", timeout: 30000 });
  const mobileWidth = await smartPage.locator("[data-ic-face-mosaic-run]").evaluate((element) => element.getBoundingClientRect().width);
  assert.ok(mobileWidth <= 34, `mobile action button is too wide: ${mobileWidth}`);
  if (mobileScreenshotPath) {
    await setSmokeImage(smartPage);
    await smartPage.locator(".ic-face-mosaic-settings-button").click();
    await smartPage.waitForSelector(".ic-face-mosaic-tools.open");
    await smartPage.screenshot({ path: path.resolve(mobileScreenshotPath), fullPage: true });
  }
  await smartPage.evaluate(() => {
    document.getElementById("imageEditModal").classList.add("open");
    document.querySelector(".image-edit-panel").classList.add("video-preview-mode");
  });
  await smartPage.waitForFunction(() => !document.querySelector("[data-ic-video-export]")?.hidden);
  if (!await smartPage.locator(".ic-face-mosaic-tools").evaluate((element) => element.classList.contains("open"))) {
    await smartPage.locator(".ic-face-mosaic-settings-button").click();
  }
  assert.equal(await smartPage.locator("[data-ic-face-mosaic-run]").isVisible(), true);
  assert.equal(await smartPage.locator("[data-ic-video-export]").isVisible(), true);
  assert.equal(await smartPage.locator(".ic-image-only").first().isVisible(), false);
  const videoCapabilities = await smartPage.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 90;
    const stream = canvas.captureStream(0);
    const videoTrack = stream.getVideoTracks()[0];
    const mimeTypes = ["video/mp4;codecs=avc1.42E01E", "video/mp4", "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];
    const mimeType = mimeTypes.find((type) => MediaRecorder.isTypeSupported(type)) || "";
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : {});
    const chunks = [];
    recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
    const stopped = new Promise((resolve) => recorder.addEventListener("stop", resolve, { once: true }));
    const context = canvas.getContext("2d");
    context.fillStyle = "#071a2c";
    context.fillRect(0, 0, canvas.width, canvas.height);
    recorder.start(50);
    await new Promise((resolve) => recorder.addEventListener("start", resolve, { once: true }));
    for (let frame = 0; frame < 6; frame += 1) {
      context.fillStyle = frame % 2 ? "#00c8ff" : "#071a2c";
      context.fillRect(0, 0, canvas.width, canvas.height);
      videoTrack.requestFrame();
      await new Promise((resolve) => setTimeout(resolve, 34));
    }
    recorder.stop();
    await stopped;
    const size = chunks.reduce((total, chunk) => total + chunk.size, 0);
    const audioTracks = stream.getAudioTracks().length;
    stream.getTracks().forEach((track) => track.stop());
    return {
      apiVersion: window.InfiniteCanvasFaceMosaic.version,
      host: [window.currentEditImage, window.uploadFiles, window.createImageNodeAt, window.pushUndo].every((fn) => typeof fn === "function"),
      size,
      mimeType: recorder.mimeType,
      audioTracks
    };
  });
  assert.equal(videoCapabilities.apiVersion, "0.3.0");
  assert.equal(videoCapabilities.host, true);
  assert.ok(videoCapabilities.size > 0, "canvas MediaRecorder did not produce video data");
  assert.match(videoCapabilities.mimeType, /^video\/(mp4|webm)/);
  assert.equal(videoCapabilities.audioTracks, 0);
  await smartPage.close();
  console.log("smoke: smart video UI passed");

  if (process.env.VIDEO_UI_ONLY === "1") {
    console.log(JSON.stringify({ videoUi: true, ...videoCapabilities }));
  } else {
    const canvasPage = await openCanvas("canvas.html", classicCanvasId);
  await setSmokeImage(canvasPage);
  console.log("smoke: classic image loaded");
  await canvasPage.locator(".ic-face-mosaic-settings-button").click();
  await canvasPage.waitForSelector(".ic-face-mosaic-tools.open");
  const effectControl = canvasPage.locator('[data-ic-mosaic-setting="effect"]');
  assert.equal(await effectControl.inputValue(), "cybermesh");
  assert.deepEqual(await canvasPage.evaluate(() => window.InfiniteCanvasFaceMosaic.getSettings()), {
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
  await effectControl.selectOption("mosaic");
  assert.equal(await canvasPage.locator(".ic-effect-mosaic").first().isVisible(), true);
  assert.equal(await canvasPage.locator(".ic-effect-cybermesh").first().isVisible(), false);
  await effectControl.selectOption("cybermesh");
  assert.equal(await canvasPage.locator(".ic-effect-cybermesh").first().isVisible(), true);
  await canvasPage.evaluate(() => {
    window.__faceEffectHistoryPushes = 0;
    window.__faceEffectApplyCalls = 0;
    window.__faceEffectNotifications = [];
    const original = window.pushEditDrawHistory;
    window.pushEditDrawHistory = (...args) => {
      window.__faceEffectHistoryPushes += 1;
      return original?.(...args);
    };
    window.applyImageEdit = async () => {
      window.__faceEffectApplyCalls += 1;
    };
    window.toast = (message) => {
      window.__faceEffectNotifications.push(message);
    };
  });

  console.log("smoke: starting model-load cancellation");
  await canvasPage.locator("[data-ic-face-mosaic-run]").click();
  console.log("smoke: image run clicked");
  await canvasPage.waitForFunction(() => document.querySelector(".ic-face-mosaic-status")?.textContent === "加载本地人脸模型…");
  console.log("smoke: detector loading observed");
  await canvasPage.evaluate(() => document.getElementById("imageEditModal").classList.remove("open"));
  await canvasPage.waitForFunction(() => !document.querySelector("[data-ic-face-mosaic-run]")?.disabled, null, { timeout: 60000 });
  assert.equal(await canvasPage.locator(".ic-face-mosaic-status").textContent(), "");

  await canvasPage.evaluate(() => document.getElementById("imageEditModal").classList.add("open"));
  await canvasPage.locator("[data-ic-face-mosaic-run]").click();
  await canvasPage.waitForFunction(() => document.querySelector(".ic-face-mosaic-status")?.textContent === "正在定位面部网格…");
  await canvasPage.evaluate(() => document.getElementById("imageEditModal").classList.remove("open"));
  await canvasPage.waitForFunction(() => !document.querySelector("[data-ic-face-mosaic-run]")?.disabled);
  console.log("smoke: model-load cancellation passed");
  assert.equal(await canvasPage.evaluate(() => window.__faceEffectHistoryPushes), 0);
  assert.deepEqual(await canvasPage.evaluate(() => window.__faceEffectNotifications), []);
  assert.equal(await canvasPage.locator(".ic-face-mosaic-status").textContent(), "");
  console.log("smoke: landmark cancellation passed");

  await canvasPage.evaluate(() => document.getElementById("imageEditModal").classList.add("open"));
  await canvasPage.locator(".ic-face-mosaic-settings-button").click();
  await canvasPage.waitForSelector(".ic-face-mosaic-tools.open");
  await canvasPage.locator("[data-ic-face-mosaic-run]").click();
  await canvasPage.waitForFunction(() => {
    const text = document.querySelector(".ic-face-mosaic-status")?.textContent || "";
    return text.startsWith("已添加赛博网格") || text.startsWith("未检测到人脸") || text.startsWith("自动人脸特效失败");
  }, null, { timeout: 60000 });
  const manualStatus = await canvasPage.locator(".ic-face-mosaic-status").textContent();
  assert.match(manualStatus, /^已添加赛博网格：[1-9]\d* 张脸$/);
  assert.equal(await canvasPage.evaluate(() => window.__faceEffectHistoryPushes), 1);
  assert.equal(await canvasPage.evaluate(() => window.__faceEffectApplyCalls), 0);
  assert.equal(await canvasPage.locator("#imageEditApplyBtn").isVisible(), true);
  console.log("smoke: manual image effect passed");

  await canvasPage.evaluate(() => {
    window.__faceEffectHistoryPushes = 0;
    window.__faceEffectApplyCalls = 0;
  });
  await canvasPage.locator('[data-ic-mosaic-setting="autoApply"]').check();
  await canvasPage.locator("[data-ic-face-mosaic-run]").click();
  await canvasPage.waitForFunction(() => !document.querySelector("[data-ic-face-mosaic-run]")?.disabled, null, { timeout: 60000 });
  const status = await canvasPage.locator(".ic-face-mosaic-status").textContent();
  assert.match(status, /^已添加赛博网格：[1-9]\d* 张脸$/);
  assert.equal(await canvasPage.evaluate(() => window.__faceEffectHistoryPushes), 1);
  assert.equal(await canvasPage.evaluate(() => window.__faceEffectApplyCalls), 1);
  const paintedPixels = await canvasPage.evaluate(() => {
    const canvas = document.getElementById("editDrawCanvas");
    const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    let count = 0;
    for (let index = 3; index < data.length; index += 4) if (data[index] > 0) count += 1;
    return count;
  });
  assert.ok(paintedPixels > 0, "cyber mesh did not paint any pixels into the host brush layer");
  console.log("smoke: image auto-apply passed");
  assert.ok(canvasPage.pluginRequests.length > 0, "no local plugin resources were requested");
  assert.ok(
    canvasPage.pluginRequests.every((url) => new URL(url).origin === new URL(baseUrl).origin),
    `plugin requested a non-local resource: ${canvasPage.pluginRequests.join(", ")}`
  );
  if (screenshotPath) await canvasPage.screenshot({ path: path.resolve(screenshotPath), fullPage: true });
  await canvasPage.close();
    console.log(JSON.stringify({ pages: 2, status, paintedPixels, smokeImage }));
  }
} finally {
  await browser.close();
}
