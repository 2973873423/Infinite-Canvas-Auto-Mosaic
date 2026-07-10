import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const playwright = require(process.env.PLAYWRIGHT_PATH || "playwright");
const { chromium } = playwright;
const baseUrl = (process.env.CANVAS_URL || "http://localhost:3000").replace(/\/$/, "");
const smokeImage = process.env.MOSAIC_SMOKE_IMAGE_URL || `${baseUrl}/static/face-mosaic/__smoke_face.jpeg`;
const screenshotPath = process.env.MOSAIC_SCREENSHOT || "";
const canvasIndex = await fetch(`${baseUrl}/api/canvases`).then((response) => response.json());
const canvases = Array.isArray(canvasIndex.canvases) ? canvasIndex.canvases : [];
const classicCanvasId = process.env.CLASSIC_CANVAS_ID || [...canvases]
  .filter((canvas) => canvas.kind !== "smart")
  .sort((a, b) => Number(a.node_count || 0) - Number(b.node_count || 0))[0]?.id;
const smartCanvasId = process.env.SMART_CANVAS_ID || canvases.find((canvas) => canvas.kind === "smart")?.id;
assert.ok(classicCanvasId, "no classic canvas is available for the browser smoke test");
assert.ok(smartCanvasId, "no smart canvas is available for the browser smoke test");

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });

  async function openCanvas(pageName, canvasId) {
    const page = await context.newPage();
    const failures = [];
    const diagnostics = [];
    page.on("console", (message) => {
      if (message.type() === "error" || message.text().includes("Face Mosaic")) diagnostics.push(`console: ${message.text()}`);
    });
    page.on("pageerror", (error) => diagnostics.push(`pageerror: ${error.message}`));
    page.on("requestfailed", (request) => {
      if (request.url().includes("/face-mosaic/")) failures.push(`${request.url()}: ${request.failure()?.errorText}`);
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
  await setSmokeImage(smartPage);
  await smartPage.locator("[data-ic-face-mosaic-run]").click();
  await smartPage.evaluate(() => document.getElementById("imageEditModal").classList.remove("open"));
  await smartPage.waitForFunction(() => !document.querySelector("[data-ic-face-mosaic-run]").disabled, null, { timeout: 30000 });
  await smartPage.setViewportSize({ width: 390, height: 844 });
  await smartPage.evaluate(() => document.getElementById("imageEditModal").classList.add("open"));
  const mobileWidth = await smartPage.locator("[data-ic-face-mosaic-run]").evaluate((element) => element.getBoundingClientRect().width);
  assert.ok(mobileWidth <= 34, `mobile action button is too wide: ${mobileWidth}`);
  await smartPage.close();

  const canvasPage = await openCanvas("canvas.html", classicCanvasId);
  await setSmokeImage(canvasPage);
  await canvasPage.locator(".ic-face-mosaic-settings-button").click();
  await canvasPage.waitForSelector(".ic-face-mosaic-tools.open");
  await canvasPage.locator("[data-ic-face-mosaic-run]").click();
  await canvasPage.waitForFunction(() => {
    const text = document.querySelector(".ic-face-mosaic-status")?.textContent || "";
    return text.startsWith("已打码") || text.startsWith("未检测") || text.startsWith("自动打码失败");
  }, null, { timeout: 60000 });
  const status = await canvasPage.locator(".ic-face-mosaic-status").textContent();
  assert.match(status, /^已打码 [1-9]\d* 张脸$/);
  const paintedPixels = await canvasPage.evaluate(() => {
    const canvas = document.getElementById("editDrawCanvas");
    const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    let count = 0;
    for (let index = 3; index < data.length; index += 4) if (data[index] > 0) count += 1;
    return count;
  });
  assert.ok(paintedPixels > 0, "mosaic did not paint any pixels into the host brush layer");
  if (screenshotPath) {
    await canvasPage.screenshot({ path: path.resolve(screenshotPath), fullPage: true });
  }
  await canvasPage.close();

  console.log(JSON.stringify({ pages: 2, status, paintedPixels, smokeImage }));
} finally {
  await browser.close();
}
