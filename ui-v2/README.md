# 卫戍计算器前端（ui-v2）

`ui-v2` 是 `ui-next` 的副本，用于在不改动 `ui-next` 的前提下整理界面结构与交互一致性。

在仓库根目录运行以下命令，打开 [编队工作台](http://127.0.0.1:5189/)。

```powershell
npm ci --prefix ui-v2
npm run --prefix ui-v2 dev
```

## 截图识别与可选图集

截图识别需要自备参考图片和兼容模型。将已有识别包放在 `ui-v2/public/cv/`，或者按[根目录说明](../README.md#截图识别)从本地参考图生成。资源缺失时，界面会显示文件夹位置并禁用截图导入。添加资源后重启开发服务。

识别包和检测模型会按文件内容计算指纹并追加 `?v=`，更新资源后用户浏览器会自动请求新版本，不需要手动清缓存。开发模式下版本号在启动时计算，重新生成识别包后重启 `npm run dev` 即可。

界面图集独立于识别资源。若需要本地图集，可将 `operators.webp`、`equipment.webp`、`covenants.webp`、`modules.webp`、`skills.webp` 放入 `ui-v2/public/ui-art/`，分别使用仓库中的干员索引、`src/art/tiles.json` 和 `src/art/loadout-tiles.json` 排列。缺哪一类图集，该类就继续显示占位符。

`modules.webp` 与 `skills.webp` 可直接从本地 PC 客户端生成（需要 `_scratch/ark-il2cpp/unitypy` 和仓库脚本）：

```powershell
python -X utf8 scripts/build-ui-loadout-atlas.py --client-root "D:\Program Files\Hypergryph Launcher\games\Arknights Game"
```

脚本会读取客户端 `spritepack` 里的模组/技能图标，输出两个图集和 `ui-v2/src/art/loadout-tiles.json`。缺失模组（如证章）回落到通用模组图，缺失技能（如雪猎 S1）回落到客户端通用技能图标。

图集默认以有损 WebP（q82）输出：卡片按 34-64px 显示，无损图集会让首屏多下载好几 MB。若手头已有无损图集，可运行 `python -X utf8 scripts/optimize-ui-art.py` 统一压缩（`module-types`、`covenants` 是线稿，保持无损）。

开发服务和 `build:local` 也会使用该目录中的 `favicon.svg`。

开发模式还可以连接 `python scripts/serve_cv_preview.py --port 8774`，通过 `CV_TARGET` 指定代理目标，并将浏览器中的 `weishu.cv.engine` 设为 `backend`。截图会发往该服务；默认浏览器识别在本机执行。

## 构建和预览

```powershell
npm run --prefix ui-v2 typecheck
npm run --prefix ui-v2 build
npm run --prefix ui-v2 preview
```

默认构建输出到 `ui-v2/dist/`。包含本地资源的构建使用以下命令。

```powershell
npm run --prefix ui-v2 build:local
npm run --prefix ui-v2 preview:local
```

`ui-v2/dist-local/` 是带已安装本地资源的版本。将此目录部署到静态服务器时，浏览器会下载相应的图集和模型。两个预览命令默认使用 `http://127.0.0.1:4175/`。

使用须知和页脚可打开独立的 `about/` 页面。页面上的 GitHub 链接与使用须知共用 [项目仓库](https://github.com/MIC728/arknights-stronghold-calculator)地址，分支版本可用 `VITE_GITHUB_URL` 覆盖。

开发和预览服务会为缺失的页面地址显示 404 页。静态部署时，将构建目录中的 `404.html` 用作找不到页面时的响应，并保留 HTTP 404 状态。

## 与 ui-next 并存

两个工作台可以同时运行：`ui-next` 用 5188（预览 4174），`ui-v2` 用 5189（预览 4175）。浏览器里的本地存储键（`weishu.next.*`）两边共用，所以方案、比较快照和偏好会互通；当前编队草稿不持久化。
