# 卫戍计算器

本分支更新 [ui-v2 工作台](ui-v2/README.md) 和共享计算引擎。旧版 [ui-next](ui-next/README.md) 仍可单独运行。识别资源和分享表生成脚本默认写入 ui-v2，两个工作台共用浏览器存储键。

《明日方舟》卫戍协议·规程的编队与伤害计算器，支持配装、伤害时间轴和方案分享。

## 本地运行

使用 Node.js 24，在仓库根目录运行以下命令。

```powershell
npm ci
npm ci --prefix ui-v2
npm run --prefix ui-v2 dev
```

打开 [编队工作台](http://127.0.0.1:5189/)。从干员库建队，或选择「载入示例」。

```powershell
npm run --prefix ui-v2 build
```

默认构建输出到 `ui-v2/dist/`，界面使用通用占位图，可直接编队和计算。

## 截图识别

截图导入需要本地识别资源。

- **已有识别包**。将 `manifest.json`、`model/`、`ort/`、`opencv/` 和 `packs/` 直接放到 `ui-v2/public/cv/` 内。
- **只有参考图片**。在 `assets/cv-reference/` 下按下面的结构放入自己准备的 PNG，并提供兼容的五类动态 INT8 ONNX 模型。干员图片的文件名见 [干员图片索引](assets/operators/index.json)，装备图片用装备名称，盟约图片用盟约 ID。只提供部分参考图片时，只能匹配该部分对象。

```text
assets/cv-reference/
  operators/   干员头像 PNG，文件名与索引对应
  equipment/   装备名称.png
  covenants/   盟约 ID.png，例如 arcaneShip.png
```

安装前端依赖后，在含 `numpy`、`Pillow`、`opencv-python` 和 `onnx` 的 Python 环境中运行以下命令。

```powershell
python scripts/build-cv-web-assets.py --reference-images assets/cv-reference --detector-onnx assets/models/your-detector.onnx
```

脚本产出 `ui-v2/public/cv/`。参考图用于身份匹配，检测模型用于定位卡片、装备和盟约，两者都需要。准备好资源后重启 `npm run --prefix ui-v2 dev`。如需构建和预览带本地资源的版本，使用 `npm run --prefix ui-v2 build:local` 和 `npm run --prefix ui-v2 preview:local`，产物在 `ui-v2/dist-local/`。

## 文件位置

- `src/` 与 `tests/` 保存计算引擎和测试，`ui-v2/` 保存前端。
- `scripts/` 保存数据生成、复现和校验工具。

更多本地配置见 [前端说明](ui-v2/README.md)。

## 开发检查

```powershell
npm run typecheck
npm test
npm run --prefix ui-v2 typecheck
node --test 'ui-v2/tests/*.test.ts'
```

## 许可

项目原创代码采用 [CC BY-NC 4.0](LICENSE)（署名、非商业性使用）。随附的 [ONNX Runtime Web](LICENSES/onnxruntime.txt) 保留其 MIT 许可。

可选的本地导出和 Python 识别流程用到 Ultralytics YOLO。仓库不提供模型权重或导出的 ONNX，自备模型按其来源许可使用。[Ultralytics 许可说明](https://www.ultralytics.com/license)
