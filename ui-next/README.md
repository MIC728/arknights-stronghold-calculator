# 卫戍计算器前端

在仓库根目录运行以下命令，打开 [编队工作台](http://127.0.0.1:5188/)。

```powershell
npm ci --prefix ui-next
npm run --prefix ui-next dev
```

## 截图识别与可选图集

截图识别需要自备参考图片和兼容模型。将已有识别包放在 `ui-next/public/cv/`，或者按[根目录说明](../README.md#截图识别)从本地参考图生成。资源缺失时，界面会显示文件夹位置并禁用截图导入。添加资源后重启开发服务。

界面图集独立于识别资源。若需要本地图集，可将 `operators.webp`、`equipment.webp`、`covenants.webp` 放入 `ui-next/public/ui-art/`，分别使用仓库中的干员索引和 `src/art/tiles.json` 排列。缺哪一类图集，该类就继续显示占位符。

开发服务和 `build:local` 也会使用该目录中的 `favicon.svg`。

开发模式还可以连接 `python scripts/serve_cv_preview.py --port 8774`，通过 `CV_TARGET` 指定代理目标，并将浏览器中的 `weishu.cv.engine` 设为 `backend`。截图会发往该服务；默认浏览器识别在本机执行。

## 构建和预览

```powershell
npm run --prefix ui-next typecheck
npm run --prefix ui-next build
npm run --prefix ui-next preview
```

默认构建输出到 `ui-next/dist/`。包含本地资源的构建使用以下命令。

```powershell
npm run --prefix ui-next build:local
npm run --prefix ui-next preview:local
```

`ui-next/dist-local/` 是带已安装本地资源的版本。将此目录部署到静态服务器时，浏览器会下载相应的图集和模型。两个预览命令默认使用 `http://127.0.0.1:4174/`。

使用须知和页脚可打开独立的 `about/` 页面。页面上的 GitHub 链接与使用须知共用 [项目仓库](https://github.com/MIC728/arknights-stronghold-calculator)地址，分支版本可用 `VITE_GITHUB_URL` 覆盖。

开发和预览服务会为缺失的页面地址显示 404 页。静态部署时，将构建目录中的 `404.html` 用作找不到页面时的响应，并保留 HTTP 404 状态。
