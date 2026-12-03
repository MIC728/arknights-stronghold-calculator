# 浏览器 CV 交接说明

本文交接“截图识别从 Python 后端迁移到纯浏览器”的集成、打包与已知问题。CV 算法细节由后续负责人继续修；本文说明**接口、构建、验证方式、已知差异**。

## 1. 现状

- `ui-next` 的默认公开构建为无素材静态 SPA，截图导入停用。带本地识别包的开发模式及 `build:local` 默认走浏览器 CV，不再自动回退到 Python `/api/recognize`。
- 开发和生产预览均通过了 8 名干员的截图导入验证。
- Release candidate 已移除 SIFT bank（不再请求 `/cv/packs/sift/*`）；`cv/experiments`、samples、fixtures 不进入正式 dist。
- 9 张测试截图中，浏览器与 Python 的场景和数量有 8 张一致。剩余差异见第 5 节。
- 截图解码、检测、模板匹配和 OCR 默认都在独立的 CV Worker 中执行。当前工作区已安装五类 INT8 检测模型。

## 2. 关键文件

| 文件 | 作用 |
|---|---|
| `ui-next/src/api/cv.ts` | 浏览器模式；无自动 `/api` 回退；`getCvEnginePreference` / `setCvEnginePreference`（localStorage key `weishu.cv.engine`） |
| `ui-next/src/cv/detector.ts` | ORT Web WASM/CPU + INT8 YOLO；`/cv/model`、`/cv/ort` |
| `ui-next/src/cv/descriptor.ts` | PIL 兼容 Lanczos-3 + `cheap()` 176 维描述子 |
| `ui-next/src/cv/npy.ts` | `.npy` 解析（int8 / float16 / float32） |
| `ui-next/src/cv/assets.ts` | 加载 `/cv/packs/*`（operator/equipment/covenant/digits）；**SIFT bank 已移除，不再请求** |
| `ui-next/src/cv/opencv.ts` | Worker 加载 `/cv/opencv/opencv.js` 并等待全局模块初始化 |
| `ui-next/src/cv/identity.ts` | 头像描述子粗筛与短名单模板复核，装备匹配与品质判定 |
| `ui-next/src/cv/recognize.ts` | `recognize_screenshot.py` 移植（整条识别流程） |
| `ui-next/src/cv/client.ts` + `cv.worker.ts` | 浏览器导入入口，复用同一个 Worker 和模型缓存 |
| `scripts/build-cv-web-assets.py` | 导出/量化模型、拷 ORT/OpenCV、解包资源、生成 digits.json |
| `scripts/gen-cv-parity-fixtures.py` / `gen-cv-rank-fixtures.py` | 生成 Python 参考 fixtures |
| `scripts/diff-cv-batch.py` | 对比浏览器批量结果与 Python 参考 |

### 集成时最重要的坑（已修）
`recognize(bitmap, config)` 的 `config` **不能包含显式 `undefined`**：例如 `detection_conf: undefined` 会被当成“已设置”，使内部 `confidence` 变成 `undefined`，从而过滤掉**所有卡片**（表现为 `cards 0`）。`api/cv.ts` 现在只把调用方真正设置的字段放进 config。

## 3. 构建

```powershell
# 1) 安装新模型并生成浏览器资源
python scripts/build-cv-web-assets.py --detector-onnx assets/models/your-detector.onnx

# 2) 构建静态 SPA
npm run --prefix ui-next build:local
```

- 资源输出为 `ui-next/public/cv/`。使用 `scripts/quantize-cv-portrait.py` 时，提供动态 FP32 ONNX 和量化校准数据集。
- 若只有参考图片，按[根目录说明](../README.md#截图识别)使用 `--reference-images` 生成识别包。
- `dist-local/` 保留推理所需资源。构建时会排除 `cv/fixtures`、`cv/samples`、`cv/experiments` 和 `cv/packs/sift`。
- 默认 `dist/` 不包含识别资源。测试完整识别时使用 `npm run --prefix ui-next preview:local`。
- 静态托管必须设置（WASM 多线程/SharedArrayBuffer）：
  - `Cross-Origin-Opener-Policy: same-origin`
  - `Cross-Origin-Embedder-Policy: require-corp`
  - `Cross-Origin-Resource-Policy: same-origin`
  - `.wasm` 的 MIME = `application/wasm`
  否则 ORT 退化为单线程（功能可用，速度慢约 2–3×）。

## 4. 体积（历史旧三类模型测量，供对照）

| 组成 | 原始 | gzip |
|---|---:|---:|
| app（JS/CSS/图片/index.html） | 2.97 MB | 1.20 MB |
| `cv/opencv/opencv.js` | 12.68 MB | 3.59 MB |
| `cv/ort/*`（wasm + js + mjs） | 14.24 MB | 3.68 MB |
| `cv/model/report_int8.onnx` | 9.84 MB | 7.65 MB |
| `cv/packs/*`（operators/equipment/skins/covenants/digits） | 1.92 MB | 1.33 MB |
| 其他（favicon 等） | 0.06 MB | 0.04 MB |
| **合计** | **41.70 MB** | **17.50 MB** |

- 首屏只加载 app（约 2.97MB / 1.20MB gzip）。
- CV 资源在**第一次截图识别**时加载：约 38.7MB 原始 / 16.3MB gzip。
- OpenCV 确实偏重（12.68MB / 3.59MB gzip），约占 CV 载荷的 1/3；如需瘦身可自定义 OpenCV.js 构建（只保留 imgproc/features2d/calib3d）或改写为纯 JS/Canvas 匹配。

### 当前 release candidate（2026-12-02）

- **SIFT bank 已移除**；`cv/experiments`、`cv/samples`、`cv/fixtures` 不进入正式 dist。
- 生产预览不会请求 `/cv/packs/sift/*`。

| 组成 | 原始 |
|---|---:|
| `cv/opencv/opencv.js` | 10.47 MB |
| `cv/ort/*` | 14.26 MB |
| `cv/model/report_portrait_int8.onnx` | 9.94 MB |
| `cv/packs/*`（无 SIFT） | 2.04 MB |
| app/其他 | ~4.05 MB |
| **dist 合计** | **40.76 MB** |
| **部署 zip** | **17.96 MB** |

- 部署包已包含 `_headers`：COOP/COEP/CORP、`.wasm` 和 `.mjs` MIME。
- 包内不含 SIFT/experiments/samples/fixtures；目标 30MB 以下的 zip 已达成。

## 5. 旧模型差异与训练记录

以下是移除 SIFT 前的对照记录。

可通过 `python scripts/diff-cv-batch.py` 对照浏览器批量结果和 Python 参考结果。

| 图 | 差异 |
|---|---|
| 一张游戏战报 | 浏览器多记了 2 个空槽，两端识别到的 2 件装备一致 |
| 多张 web/game report | 部分卡片 `level` 为 `null`（Python 读到 1/60） |
| 若干战报 | 部分盟约图标或装备槽漏识别 |

### 检测模型与 CV 各自负责的差异

- **YOLO 检测侧**负责框是否存在、位置和大类是否正确。新竖卡截图首排第 5 张是维什戴尔的卡通立绘。现用 INT8 在浏览器将整张卡输出为 `equip`（约 0.38）。在同一预处理下对比当前 `report.pt` 导出的 FP32 与 INT8，两者的 `card` 最高分都低于 0.08。应将这类立绘加入整排实图训练及独立验证，并把同一张卡下的两个实际装备槽独立标作 `equip`。
- **浏览器 CV**负责已有目标框内的身份、层数、品质和空槽判断，也可以在已确认的卡片下面按固定槽位找回漏掉的装备。新竖卡图首排第 4 张已有 `card` 框（约 0.92），当前模板未能确认身份，应继续检查裁片与参考立绘。第 5 张在人工校正的裁片上可以通过浏览器模板匹配确认身份。正式导入保留原检测类，不做装备框跨类转为干员卡的补偿。

其他差异的待核查原因如下。
1. **INT8 检测框与 torch 框有 ~5–10px 偏移** → 图标/槽位对齐敏感（`matchIcon` 已加 dy 扫描补偿，但仍有个别漏）。
2. 原 ORB 路径在部分游戏战报上缺少可靠关键点，且读取仿射矩阵时混淆了 `Float32` 和 `Float64`。浏览器竖卡现在先用 48 像素模板筛候选，再独立调整模板宽高、搜索面部位置。部分皮肤由上半脸模板复核。识别在浏览器内完成。
3. 数字 OCR（`readWebCardLevel`/`digitVector`/`classifyDigit`）部分失败。
4. 装备颜色/细节/锤头验证的边界阈值。

建议下一步：
- 先做 **FP32 检测器 A/B**，确认哪些差异来自 INT8 框偏移。
- 核对原生战报中的槽位数量，以及缺少参考立绘的皮肤。
- 修数字 OCR；对比 `digits.json` 与 `digit_vector` 的裁剪/插值。
- 用 `scripts/diff-cv-batch.py` 做回归门禁。

### 近方形头像检测的重训数据

`dataset_portrait_reviewed/data.yaml` 使用 `covenant`、`portrait`、`equip` 三类。`portrait` 框围绕头部，避开装备槽。`manifest.json` 保留原始来源分组，以及不写入训练标签的商店框，可单独统计误检。

- 训练集包括 3 个真实编队底板重组的样本，以及独立合成的原生战报、方卡战报、观战、商店和战斗顶部栏。重组替换立绘和装备，在有文字的战报上同步替换干员名。观战样本包含小尺寸头像、同人物出现在编队和商店中的难负例，以及只看到商店的截图片段。
- 同一真实来源及衍生图使用同一分组。验证和测试都用原始截图，卡通维什戴尔和观战商店截图一起保留在测试分区，各有独立来源组。测试来源数量有限，评估时记录每种版式的结果。

首轮使用 1,014 张训练图跑了 6 轮。在 5 张测试图的近方形标注上，候选命中 60/60 个头像，另有 3 个额外框。商店误框从 2 个降为 0 个。装备命中 57/57 个，盟约命中从 43/45 降到 39/45。这份权重供离线验收，浏览器仍使用原检测资源。

### 盟约图标、罗马等级和层数

`dataset_covenant_roles/data.yaml` 在原三类后增加 `covenant_level` 和 `covenant_stacks`。图标框止于环形本体，等级框覆盖整组 `I` 或 `II`，层数框覆盖整组数字。两种文字均可缺省。战斗界面中文字可能叠在圆环边缘，OCR 使用对应文字框裁切。

新版 1,686 张训练图沿用上一轮编队和装备素材，增加了真实盟约条带的换字和合成战报、战斗、观战条带。196 张加入同字体干扰，比如等级徽章、回合数和顺序错开的数字。原图留出集与由它衍生的干扰测试分开，两者都与训练来源隔离。


OCR 窗口保留笔画周围的上下文。校准窗口时用紧贴笔画的标注核对覆盖率，避免把干扰字纳入窗口。

浏览器候选每张图用同一模型推理一次。宽高比达到 1.4 时，长边用 960，短边只补齐到 32 的倍数。其余截图用 640 方形输入，保留近景头像的召回率。等级与层数分别按图标上方、下方和同列归属，每种文字对同一图标最多认领一个框。现有 TS OCR 在原图上裁切复核，允许两种文字分别缺省。

5 张留出原图中，图标框命中 45/45（多出 1 框），头像 60/60（多出 1 框），装备 57/57（多出 2 框）。浏览器读对 5/5 个等级，另两张验证图读对 3/3 个等级。层数窗口正确归属且覆盖了 33/37 组笔画，端到端读对 26/37 组，10 组未读出，1 组将 116 读成 110。5 张带干扰的留出原图副本中，没有干扰字通过归属和 OCR 复核。

浏览器预热后，5 张原图的 FP32 推理中位数约 268 ms，盟约 OCR 中位数约 51 ms。小裁片额外做一次 2 倍放大只多读对 1 组原图层数，还在干扰测试里多出 1 个误读。

## 6. TS Worker 与 INT8 识别

> Release candidate 已移除 SIFT bank；下文提到的 SIFT 路径为历史实现。竖卡/native 现在直接走模板 + YOLO，不再加载 SIFT 特征库。

Worker 按顺序处理导入请求，复用 ORT、OpenCV 和识别资源。模块加载 OpenCV 的 UMD 脚本时，从 `globalThis.cv` 等待初始化。页面只发送可转移的图片缓冲区并接收结果。ORT 在跨源隔离可用时启用最多 4 个 WASM 线程，缺少相应响应头时自动使用单线程。

五类模型先检测近方形头像和装备，再把装备按头像下方的相对位置分配到左右槽。头像使用描述子打分，优先精查 6 人，难例再用较大的短名单和卡面上下文复核。盟约先读关联的层数框，框缺失或读不出时对已知有计数的盟约使用原有按图标裁切的 OCR。

模型为 10,419,285 字节。在 7 张截图中预热后的 INT8 推理中位数从单线程的 442 ms 降到 4 线程的 156 ms。这个数字只含模型推理，完整导入还包含身份和文字识别。

51 个有参考身份的头像中，描述子前 16 名覆盖率从 43/51 提高到 50/51，精匹配均读对 51 个。单头像匹配中位数从 67 ms 降到 33 ms。98 件有参考标注并纳入本次复测的装备中，名称、归属及品质均正确的数量从 91 件提高到 98 件。7 张对应战报的完整导入中位数从 5.20 s 降到 3.41 s。浏览器以 16 ms 的计时器采样，识别时主线程最大间隔为 20.6 ms。

原生卡通战报上的 8 张头像均有框，7 张认出身份，包括维什戴尔。首排第 4 张身份仍未确认，14 件装备均读出，层数 999、875、508 均正确。屏蔽层数框后的横屏截图仍读出灵巧 149、奇迹 146、精准 2。

### 截断盟约与固定位置装备匹配

盟约框在进入图标匹配及文字归属前排除贴近边缘并明显缺边的框。编队仍用现有的户口规则推导激活状态，层数来自已读出的截图快照或手动输入。原生卡通战报去掉右侧截断框后，保留 999、875、508，热导入从 9.27 s 降到 2.97 s。以浏览器导入结果清空识图盟约后，自动推导与导入转手动的预填都通过验证。

装备先按槽位边框裁成正方形，再对候选贴图做固定中心、少量比例下的遮罩对比。评分合并亮度结构与颜色误差。分数不够确定时只在描述子前 4 / 前 12 名和相关维式重锤变体中做局部复核。98 件真实战报装备的名称、归属和品质全部正确，其中 76 件直接对齐通过。70 件游戏图鉴裁片全部认对，其中 61 件直接对齐通过。

## 7. 开发自测页（不进入生产构建）

在 `ui-next` 下 `npm run dev` 后访问：

| 页面 | 用途 |
|---|---|
| `/cv-selftest.html` | 检测器主线程/Worker 冒烟 |
| `/cv-parity-selftest.html` | `cheap()` 与 Python fixtures 对比 |
| `/cv-rank-selftest.html` | `equipment_pack.rank()` top-k 对比 |
| `/cv-identity-selftest.html` | 方形头像、原生战报竖卡和装备模板匹配 |
| `/cv-recognize-selftest.html` | 单张样图完整识别 |
| `/cv-batch-selftest.html` | 9 张根目录图批量识别 |
| `/cv-worker-selftest.html` | Worker 完整识别冒烟 |
| `/cv-cov-debug.html` | 盟约模板校验 |

生产 `vite build` 只构建 `index.html`；这些页面不会进 `dist`。

## 8. 未完成/注意

- `cv-web/`（最初的独立打包 demo）已移除；以 `ui-next/src/cv` 为准。
- `ui-next/public/cv/` 是生成物（gitignore）；重建需要 `report.pt` 与校准截图。
- 浏览器模式不再自动回退 `/api/recognize`；纯静态部署必须由浏览器路径处理该图，否则会报错。仅在显式设置 backend 时才走 Python。
- `UnsupportedScreenshot`（多人面板/无可导出内容）是**有效结果**，不会触发 `/api` 回退。

## 9. 头像匹配实验

本地运行 `npm run --prefix ui-next dev`，在工作台地址带上 `?cvPortrait=yolo-art`，再走正常的截图导入。调用方也可向 `recognizeImage` 传入 `{ portraitMatcher: 'yolo-art' }`。实验使用浏览器 Worker。

要单独对照粗筛，使用 `?cvPortrait=yolo-template`。它用同一组 YOLO 候选，复用原版无 SIFT 的头像模板和卡面复核，候选身份均来自 YOLO 向量检索。

实验以当前五类 INT8 YOLO 模型的 stride-8 骨干特征为输入。它在同一次推理里取得检测框和特征图，将脸框每边外扩 20% 并裁到原图边界，在扩展框内进行 3×3 采样，再用余弦相似度对候选干员粗筛。精排用原始脸框像素作为模板，在候选干员的完整立绘上做多尺度滑窗。低置信度结果保留候选并等待人工确认。实验头像路径不调用 SIFT，也不读取 SIFT 特征库。

> 实验资源只供开发服务使用。`build:local` 会从输出中移除 `cv/experiments`，默认构建会排除整个 `cv/`。

先准备现有的 `ui-next/public/cv/model/report_portrait_int8.onnx`，再运行以下命令：

```sh
python scripts/build-cv-portrait-experiment.py --download-art
```

构建工具依赖 Pillow、NumPy、OpenCV、ONNX 和 ONNX Runtime。它把实验模型、向量索引及 WebP 立绘写进 `ui-next/public/cv/experiments/portrait-yolo/`。完整立绘来自客户端素材镜像的 `skin/`。模型或头像包更新后重新运行构建命令。已有缓存可省略 `--download-art`。只有立绘更新时可传 `--art-only`，沿用已有模型和向量库。有完整立绘的形态才能参与滑窗评分。[立绘来源](https://github.com/yuanyan3060/ArknightsGameResource/tree/main/skin)
