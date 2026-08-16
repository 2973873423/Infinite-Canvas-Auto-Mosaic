# Infinite Canvas 自动人脸特效插件

为大熊无限画布编辑器添加完全离线的自动人脸处理。0.3.0 支持图片马赛克、图片赛博金属网格，以及智能画布中的视频赛博网格预览与导出。

## 功能

- 本地 MediaPipe Face Detector 双模型，支持近景、远景、混合检测和宽图分区扫描。
- `马赛克 / 赛博金属网格` 双模式。
- 网格支持银色、冰蓝、赤红，以及线宽、辉光、透明度和节点开关。
- 首次使用及旧版设置迁移后默认进入赛博网格，默认样式为冰蓝、25% 线宽、0% 辉光、22% 透明度且不显示节点。
- 设置使用 `localStorage` v2 保存，首次运行会自动迁移原 v1 马赛克设置。
- 直接绘制到宿主 `editDrawCanvas`，每次自动处理只调用一次 `pushEditDrawHistory()`。
- 保留宿主原有画笔修正、撤销和“应用”流程；可选自动保存。
- 智能画布视频预览器支持最多 4 张脸的实时网格跟踪；经典画布的视频行为保持不变。
- 视频最长 60 秒，导出尺寸最高为横屏 1920×1080／竖屏 1080×1920，成片固定静音。
- 导出按素材原时长从头播放录制，优先 MP4，不支持时自动降级为 WebM，并在原视频右侧创建新节点。
- 成片超过 50MB 或上传失败时自动下载到本地，原视频始终不变。
- 全部模型、WASM 和脚本随插件本地安装，运行时不请求 CDN。

## 安装

```powershell
python patch.py install "F:\你的\Infinite-Canvas"
python patch.py verify "F:\你的\Infinite-Canvas"
```

也可以双击 `安装补丁.bat`。安装器只做两件事：

1. 把 `dist\face-mosaic` 复制到宿主的 `static\face-mosaic`。
2. 在 `static\canvas.html` 和 `static\smart-canvas.html` 注入带标记的 CSS/JS 标签。

它只检查宿主 `main.py` 是否存在，不读取或改写其内容。重复安装是幂等的。

## 卸载

```powershell
python patch.py uninstall "F:\你的\Infinite-Canvas"
```

卸载只移除插件静态目录和插件自己的注入标记。

## 测试

```powershell
npm test
node --check dist/face-mosaic/face-mosaic.js
```

若本机已有运行中的大熊无限画布和 Playwright，可执行端到端检查：

```powershell
$env:CANVAS_URL = "http://localhost:3000"
$env:MOSAIC_SMOKE_IMAGE_PATH = "F:\测试素材\人脸.png"
node tests/browser-smoke.mjs
```

只检查智能画布的视频 UI、宿主接口以及 MP4/WebM 静音录制能力时，可额外设置 `$env:VIDEO_UI_ONLY = "1"`。

## 目录

- `dist\face-mosaic\core.js`：纯几何、马赛克、网格样式、视频输出参数和轨迹匹配。
- `dist\face-mosaic\face-mosaic.js`：宿主 UI、图片处理、视频预览、实时录制与节点创建。
- `dist\face-mosaic\models`：本地检测与关键点模型。
- `dist\face-mosaic\vendor`：本地 MediaPipe Tasks Vision 运行时。
- `patch.py`：安装、校验、卸载。

视频第一版不支持马赛克、区间裁剪、后台或快速导出、4K、长视频和逐帧手工修正。

## 许可

插件代码使用 MIT License；随包提供的 MediaPipe 运行时和模型按 Apache License 2.0 分发，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
