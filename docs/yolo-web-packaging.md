# YOLO 浏览器推理手动打包记录（WASM/CPU + INT8）

本文记录把 `assets/models/report.pt`（YOLO26s，3 类：`covenant/card/equip`）打包成**纯浏览器、无 Python 后端**可跑版本的过程、实测数据与踩坑。

本地导出使用 Ultralytics YOLO26s，其代码和官方模型适用 [AGPL-3.0 或 Ultralytics 商业许可](https://www.ultralytics.com/license)。微调、导出或量化后的模型仍需核对原模型的适用许可。浏览器推理通过 ONNX Runtime Web 加载用户提供的兼容模型。

> **更新**：这是最初的独立 `cv-web/` 实验记录；最终实现已并入 `ui-next/src/cv/`，`cv-web/` 已移除。集成方式、构建、体积与已知 CV 差异见 [`docs/cv-handoff.md`](./cv-handoff.md)。

## 0. 结论先行

- **产物**：`cv-web/`，原始 **24.28 MB**；首次网络传输约 **10.8 MB（brotli）/ 11.5 MB（gzip）**。
- **模型**：INT8 ONNX **9.84 MB**（FP32 是 36.39 MB，FP16 是 18.26 MB）。
- **运行时**：只依赖 `onnxruntime-web` 的 3 个文件，其中 wasm **14.16 MB**（brotli **3.05 MB**）。
- **浏览器实测**（Chrome headless，4 线程 WASM）：

  | 阶段 | 耗时 |
  |---|---:|
  | 模型加载 | 514 ms |
  | 预处理(letterbox+归一化) | 24 ms |
  | 推理 | **约 105–115 ms** |
  | 后处理(NMS) | 6 ms |

  示例图检测结果：盟约 5 / 干员卡 8 / 装备 10，与 Python 流程一致。

## 1. 前置环境

```powershell
# Python：导出 + 量化
python -m pip install ultralytics onnx onnxslim
# Node：本地静态服务器（也可用任意静态服务器）
node --version   # >= 18

# 取 onnxruntime-web 运行时文件（npm 包 150MB，只挑 3 个文件）
npm pack onnxruntime-web@1.31.1
```

浏览器用 Chrome / Edge 即可（WASM SIMD + 多线程）。

## 2. 导出 ONNX（关键：opset 13）

```python
from ultralytics import YOLO
m = YOLO(r"assets/models/report.pt")
m.export(format="onnx", imgsz=640, opset=13, simplify=True, dynamic=False, half=False)
# -> report.onnx  ≈ 36.39 MB (FP32)
```

**为什么必须 opset ≥ 13**：INT8 QDQ 量化会生成带 `axis` 属性的 `DequantizeLinear`，opset 12 不支持，加载时会报
`Unrecognized attribute: axis for operator DequantizeLinear`。第一次用 opset 12 就踩了这个坑。

FP16 可选：`half=True` → 18.26 MB，但**只建议给 WebGPU**，CPU/WASM 上会更慢（实测 96→117 ms）。

## 3. INT8 静态量化（关键：排除检测头尾部）

```python
import numpy as np
from pathlib import Path
from PIL import Image
import onnxruntime as ort
from onnxruntime.quantization import (
    quantize_static, CalibrationDataReader, QuantFormat, QuantType,
)

FP32 = "report_fp32.onnx"
INT8 = "report_int8.onnx"

def letterbox(path, size=640):
    im = Image.open(path).convert("RGB")
    w, h = im.size
    r = min(size / w, size / h)
    nw, nh = max(1, round(w * r)), max(1, round(h * r))
    px, py = (size - nw) // 2, (size - nh) // 2
    c = Image.new("RGB", (size, size), (114, 114, 114))
    c.paste(im.resize((nw, nh), Image.BILINEAR), (px, py))
    a = np.asarray(c, dtype=np.float32) / 255.0
    return np.ascontiguousarray(a.transpose(2, 0, 1)[None])

CALIB = ["截图1.jpg", "截图2.png", "截图3.jpg"]  # 用真实游戏截图，5~20 张

class Reader(CalibrationDataReader):
    def __init__(self, name):
        self.it = iter([{name: letterbox(f)} for f in CALIB])
    def get_next(self):
        return next(self.it, None)

so = ort.InferenceSession(FP32, providers=["CPUExecutionProvider"])
name = so.get_inputs()[0].name

# ⚠️ 必须排除检测头最后几个节点，否则类别分数会被量化成 0
EXCLUDE = ["/model.23/Concat_3", "/model.23/Sigmoid", "/model.23/Mul_2"]

quantize_static(
    FP32, INT8, Reader(name),
    quant_format=QuantFormat.QDQ,
    per_channel=True,
    activation_type=QuantType.QUInt8,
    weight_type=QuantType.QInt8,
    calibrate_method=ort.quantization.CalibrationMethod.MinMax,
    nodes_to_exclude=EXCLUDE,
)
# -> report_int8.onnx ≈ 9.84 MB
```

**为什么排除这三节点**：模型最后一层 `Concat_3` 把「框坐标（0~650）」和「类别分数（0~1）」拼在同一个输出里。
对整个张量做一套量化 scale 时，0~1 的类别分数会被压成 0（实测三类分数全 0，但框坐标正常）。排除尾部后，
INT8 分数与 FP32 基本一致。

### 量化精度抽查（conf ≥ 0.3 的候选数）

| 截图 | FP32 (盟约/卡/装备) | INT8 (盟约/卡/装备) |
|---|---|---|
| b4c548… | 52 / 77 / 130 | 44 / 77 / 130 |
| 095f2f… | 79 / 75 / 210 | 75 / 73 / 211 |
| b6776b…（战斗） | 49 / 0 / 0 | 49 / 0 / 0 |
| 0c2dbb…（web 报告） | 46 / 69 / 85 | 46 / 70 / 85 |

盟约类在一张图上掉了约 15% 候选，其余基本一致。**上线前建议用 `dataset_*` 跑一遍 mAP/召回**，
必要时增加校准图或对盟约头做 QAT。

## 4. 运行时文件（只挑 3 个）

从 `onnxruntime-web@1.31.1` 的 `package/dist/` 复制：

| 文件 | 原始 | gzip | brotli | 作用 |
|---|---:|---:|---:|---|
| `ort.wasm.min.js` | 0.05 MB | 0.02 MB | 0.01 MB | WASM/CPU 入口 |
| `ort-wasm-simd-threaded.mjs` | 0.02 MB | 0.01 MB | 0.01 MB | Emscripten glue |
| `ort-wasm-simd-threaded.wasm` | **14.16 MB** | 3.66 MB | **3.05 MB** | 推理内核 |

放到 `cv-web/vendor/ort/`，并在初始化时指定路径：

```js
ort.env.wasm.wasmPaths = new URL('./vendor/ort/', location.href).href;
ort.env.wasm.simd = true;
ort.env.wasm.numThreads = self.crossOriginIsolated
  ? Math.min(4, navigator.hardwareConcurrency || 4)
  : 1;
```

> npm 包解压后 150MB 是因为包含 WebGPU/JSPI/Asyncify/调试等所有变体；**不要整包部署**。

## 5. 浏览器端接入

1. **预处理**：等比缩放 + 114 灰边居中补到 640（与 ultralytics `letterbox` 一致），RGB、`/255`、NCHW。
2. **推理**：`ort.InferenceSession.create('./model/report_int8.onnx', { executionProviders: ['wasm'] })`。
3. **输出**：`(1, 7, 8400)` = `xywh + 3 类分数`（分数已 sigmoid，无需再激活）。
4. **后处理**：按类取最大分数 → 置信度过滤 → 反 letterbox（减 padding / 除 scale）→ 按类 NMS（IoU 0.45）。

完整实现见 `cv-web/app.js`。

## 6. 多线程部署要点（COOP/COEP）

WASM 多线程依赖 `SharedArrayBuffer`，静态服务器必须返回：

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
Cross-Origin-Resource-Policy: same-origin
```

并且 `.wasm` 的 MIME 必须是 `application/wasm`，`.onnx` 用 `application/octet-stream`。
否则会退化为**单线程**，速度约慢 2~3 倍。

本地验证服务器：`node cv-web/serve.mjs`，然后打开 `http://127.0.0.1:8788/`。

## 7. 实测速度对比

原生 ONNX Runtime（CPU，640 输入，中位数）：

| 后端/精度 | 1 线程 | 4 线程 | 说明 |
|---|---:|---:|---|
| FP32 | 281.9 ms | 109.2 ms | 基线 |
| INT8 | 160.1 ms | 42.1 ms | 约 1.8× / 2.6× 加速 |
| FP16 | — | 117.4 ms (vs FP32 96.3) | **CPU 上更慢，别用** |

浏览器（Chrome headless + 4 线程 WASM + INT8）：**约 105–115 ms**，比原生慢约 3.5×，但对「上传一张截图识别一次」完全够用。

结论：
- **WASM/CPU → 用 INT8**，确实更快、体积更小。
- **WebGPU → 用 FP16**；INT8 在 WebGPU 后端支持有限，经常没收益甚至回退。
- **CPU 上不要用 FP16**。

## 8. 体积明细（`cv-web/`）

| 文件 | 原始 | gzip | brotli |
|---|---:|---:|---:|
| `model/report_int8.onnx` | 9.84 MB | 7.65 MB | 7.55 MB |
| `vendor/ort/ort-wasm-simd-threaded.wasm` | 14.16 MB | 3.66 MB | 3.05 MB |
| `vendor/ort/ort.wasm.min.js` | 0.05 MB | 0.02 MB | 0.02 MB |
| `vendor/ort/ort-wasm-simd-threaded.mjs` | 0.02 MB | 0.01 MB | 0.01 MB |
| `samples/sample_report.jpg` | 0.19 MB | 0.17 MB | 0.17 MB |
| 代码（html/js/css/serve） | ~0.03 MB | — | — |
| **合计** | **24.28 MB** | **11.51 MB** | **10.80 MB** |

> 加上现有静态站 `ui-next/dist`（2.91 MB），纯前端完整站点约 **13–14 MB 传输**（brotli）。

## 9. 已知坑清单

1. **opset 12 不能做 INT8 QDQ** → 用 opset 13。
2. **量化必须排除检测头尾部**（`Concat_3 / Sigmoid / Mul_2`），否则类别分数全 0。
3. **多线程必须 COOP/COEP**，否则单线程。
4. **`.wasm` MIME 必须是 `application/wasm`**。
5. **CPU 上 FP16 更慢**；FP16 只给 WebGPU。
6. **INT8 精度**：盟约类在个别图上候选数下降，需用数据集验证。
7. **只搬了 YOLO**：当前完整识别流程里，YOLO 只负责出框；后续的干员/装备身份匹配是 OpenCV 模板匹配
   （`scripts/screenshot_identity.py`，耗时 3–22 s）。要「整套纯浏览器」，还需要把这部分也搬到前端
   （OpenCV.js，或改成基于 `desc.i8.npy` 的向量检索 + Canvas 匹配）。本包只解决「检测」这一段。

## 10. 复现命令

```powershell
# 1) 导出 + 量化（见第 2、3 节脚本）
# 2) 准备运行时
npm pack onnxruntime-web@1.31.1
# 解压后复制 3 个文件到 cv-web/vendor/ort/

# 3) 本地跑
node cv-web/serve.mjs
# 打开 http://127.0.0.1:8788/
```

## 11. 要不要上 CI/CD？

建议：**先手动跑通（本次已完成），再固化成 CI**。CI 值得自动化的部分：

1. `report.pt` → ONNX(opset 13) → INT8 量化（固定校准集）。
2. 复制 `onnxruntime-web` 指定版本文件。
3. **回归门禁**：用几张基准截图跑 FP32 vs INT8，断言检测数量/分数差异在阈值内。
4. **体积门禁**：`cv-web/` 总体积、模型体积超阈值则失败。
5. **浏览器冒烟**：Playwright/Puppeteer headless 加载页面，断言能出框、记录推理耗时。

这套检查需要安装 `ultralytics` 和 `onnx`，并由执行者提供有权使用的模型及校准图。默认公开构建使用源码即可完成。
