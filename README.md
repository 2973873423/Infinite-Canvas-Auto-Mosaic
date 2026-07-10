# Infinite Canvas Auto Mosaic

为 [Infinite Canvas（大熊画布）](https://github.com/hero8152/Infinite-Canvas) 提供画布内自动人脸马赛克。算法和默认参数来自“一键自动打码智能体”，处理结果直接进入大熊画布现有图片编辑器的画笔图层，可继续撤销、手动补涂并保存回节点。

## 快速安装

1. 从 Releases 下载并解压补丁。
2. 双击 `安装补丁.bat`。
3. 选择包含 `main.py` 的 Infinite Canvas 根目录。
4. 刷新画布页面。

安装不会覆盖 `main.py`、`canvas.js` 或 `smart-canvas.js`。它只把资源复制到 `static/face-mosaic/`，并在 `canvas.html`、`smart-canvas.html` 中加入带明确标记的 CSS 和模块脚本标签。重复运行安装程序可安全升级，不会重复注入。

## 使用

打开任意图片节点的图片编辑器，点击右上方“自动打码”。检测完成后会自动进入画笔模式：

- 直接点击“应用画笔”保存；
- 使用现有画笔或矩形工具补涂；
- 使用现有撤销按钮撤销本次自动打码；
- 点击设置图标调整识别强度、近景/远景/混合检测、隐私强度、扩展范围和块大小；
- 开启“自动保存”后，一次点击即可检测并替换当前图片。

补丁当前处理图片素材。智能画布中的视频预览会自动隐藏打码按钮，不会误处理视频节点。

## 客制化

设置保存在浏览器 `localStorage` 中，不修改画布数据：

| 设置 | 用途 | 默认值 |
| --- | --- | --- |
| 识别 | 宽松提高召回，严格减少误检 | 标准 |
| 范围 | 近景、远景或双模型混合检测 | 混合 |
| 强度 | 控制马赛克块和遮挡范围预设 | 轻隐私 |
| 扩展 | 在检测框外增加打码边距 | 12% |
| 块大小 | 按人脸宽度缩放马赛克块 | 自动 |
| 自动保存 | 检测完成后直接保存回节点 | 关闭 |

小脸、多人图或横向拼图建议使用“宽松 + 混合”。重要隐私内容应预览并手动补涂；自动检测不能保证识别到每一张脸，也不等同于严格匿名化。

## 兼容与恢复

- 同时支持普通画布 `canvas.html` 和智能画布 `smart-canvas.html`。
- MediaPipe 运行时、WASM 和两个 BlazeFace 模型均随补丁提供，检测时不临时下载模型。
- 安装器保留 UTF-8 BOM 和 CRLF/LF 换行风格，写入页面时使用同目录原子替换。
- 每次安装后会逐文件比对 SHA-256；`verify` 可随时复查完整性。
- 卸载只移除补丁标记块和 `static/face-mosaic/`，不会恢复旧页面副本或覆盖宿主后续升级。

命令行用法：

```powershell
python patch.py install "F:\大熊画布"
python patch.py verify "F:\大熊画布"
python patch.py uninstall "F:\大熊画布"
```

更新 Infinite Canvas 后若页面文件被替换，重新运行 `安装补丁.bat` 即可。

## 开发验证

```powershell
npm test
node --check dist/face-mosaic/face-mosaic.js
python -m py_compile patch.py
```

本机已有 Playwright 且 Infinite Canvas 正在运行时，可额外执行真实浏览器冒烟测试：

```powershell
$env:PLAYWRIGHT_PATH="C:\path\to\node_modules\playwright"
$env:MOSAIC_SMOKE_IMAGE_URL="http://localhost:3000/static/face-mosaic/test-face.jpeg"
node tests/browser-smoke.mjs
```

核心测试固定了原项目的块平均马赛克效果、识别过滤、重复框去重和宽图多窗口扫描；安装器测试覆盖重复安装、完整性检查、无损卸载和无效目录拒绝。

## 许可

补丁代码使用 MIT License。随包提供的 MediaPipe 运行时和 BlazeFace 模型按 Apache License 2.0 分发，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
