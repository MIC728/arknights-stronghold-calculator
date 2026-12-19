import { defineConfig, loadEnv, type ConfigEnv, type Connect, type Plugin, type UserConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const host = '127.0.0.1';
const projectDir = fileURLToPath(new URL('.', import.meta.url));
const defaultRepositoryUrl = 'https://github.com/MIC728/arknights-stronghold-calculator';
const cvProxy = {
  '/api': {
    target: process.env.CV_TARGET ?? 'http://127.0.0.1:8774',
    timeout: 180_000,
  },
};

// onnxruntime-web 多线程需要 SharedArrayBuffer；开发/预览服务器必须带这组头。
const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

function missingPageMiddleware(root: string, base: string, loadPage: () => Promise<string>): Connect.NextHandleFunction {
  return async (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const destination = req.headers['sec-fetch-dest'];
    if (destination && destination !== 'document' && destination !== 'iframe') return next();
    const accept = req.headers.accept;
    if (accept && !accept.includes('text/html') && !accept.includes('*/*')) return next();

    try {
      const { pathname, search } = new URL(req.url ?? '/', 'http://localhost');
      if (pathname === '/about') {
        res.writeHead(308, { Location: `${base}about/${search}` });
        return res.end();
      }

      // Vite rewrites recognized routes to their HTML file before this hook.
      const file = resolve(root, `.${decodeURIComponent(pathname)}`);
      const name = relative(root, file);
      if (name.endsWith('.html') && !isAbsolute(name) && !name.startsWith(`..${sep}`)
          && statSync(file, { throwIfNoEntry: false })?.isFile()) return next();

      const page = await loadPage();
      res.writeHead(404, { ...isolationHeaders, 'Content-Type': 'text/html; charset=utf-8' });
      res.end(req.method === 'HEAD' ? undefined : page);
    } catch (error) {
      next(error);
    }
  };
}

function missingPage(): Plugin {
  return {
    name: 'project-not-found',
    configureServer(server) {
      const { root, base } = server.config;
      return () => {
        server.middlewares.use(missingPageMiddleware(root, base, async () => {
          const page = await readFile(resolve(root, '404.html'), 'utf8');
          return server.transformIndexHtml('/404.html', page);
        }));
      };
    },
    configurePreviewServer(server) {
      const { root, base, build } = server.config;
      const dist = resolve(root, build.outDir);
      return () => {
        server.middlewares.use(missingPageMiddleware(dist, base, () => readFile(resolve(dist, '404.html'), 'utf8')));
      };
    },
  };
}

/**
 * Keep test screenshots, experiments, unused legacy detector, and the dropped
 * SIFT bank out of the static build.
 */
function stripCvDevAssets(): Plugin {
  let dist: string;
  return {
    name: 'strip-cv-dev-assets',
    apply: 'build',
    configResolved(config) {
      dist = resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      const manifest = await readFile(`${dist}/cv/manifest.json`, 'utf8').then(data => JSON.parse(data)).catch(() => null);
      const detector = manifest?.detector;
      const unusedModels = detector === 'allinone_int8'
        ? ['report_int8.onnx', 'report_portrait_int8.onnx']
        : detector === 'portrait_int8'
          ? ['report_int8.onnx', 'report_allinone_int8.onnx']
          : [];
      await Promise.all([
        rm(`${dist}/cv/fixtures`, { recursive: true, force: true }),
        rm(`${dist}/cv/samples`, { recursive: true, force: true }),
        rm(`${dist}/cv/experiments`, { recursive: true, force: true }),
        rm(`${dist}/cv/packs/sift`, { recursive: true, force: true }),
        ...unusedModels.map(name => rm(`${dist}/cv/model/${name}`, { force: true })),
      ]);
    },
  };
}

const publicPath = (name: string) => fileURLToPath(new URL(`./public/${name}`, import.meta.url));

/** CV 包内容指纹：包文件一更新，URL 版本号就变，绕过用户浏览器里的旧缓存。 */
function cvPackVersion(): string {
  const root = publicPath('cv/packs');
  if (!existsSync(root)) return '';
  const hash = createHash('sha1');
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = resolve(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        hash.update(relative(root, full));
        hash.update(readFileSync(full));
      }
    }
  };
  walk(root);
  return hash.digest('hex').slice(0, 12);
}

/** 检测模型 / manifest 的指纹；与识别包分开，避免换干员时让用户重下模型。 */
function cvModelVersion(): string {
  const files = ['cv/manifest.json'];
  const modelDir = publicPath('cv/model');
  if (existsSync(modelDir)) {
    for (const entry of readdirSync(modelDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isFile()) files.push(`cv/model/${entry.name}`);
    }
  }
  const hash = createHash('sha1');
  for (const file of files) {
    const full = publicPath(file);
    if (!existsSync(full)) continue;
    hash.update(file);
    hash.update(readFileSync(full));
  }
  return hash.digest('hex').slice(0, 12);
}

function hasBrowserCvPack(): boolean {
  try {
    const { detector } = JSON.parse(readFileSync(publicPath('cv/manifest.json'), 'utf8'));
    if (detector !== 'allinone_int8' && detector !== 'portrait_int8' && detector !== 'legacy_int8') return false;
    const model = detector === 'allinone_int8'
      ? 'report_allinone_int8.onnx'
      : detector === 'portrait_int8'
        ? 'report_portrait_int8.onnx'
        : 'report_int8.onnx';
    const names: unknown = JSON.parse(readFileSync(publicPath('cv/packs/covenants/index.json'), 'utf8'));
    return Array.isArray(names) && names.length > 0 && [
      `model/${model}`, 'opencv/opencv.js', 'ort/ort-wasm-simd-threaded.js', 'ort/ort-wasm-simd-threaded.wasm',
      'packs/operators/meta.json', 'packs/operators/thumbs.webp', 'packs/operators/desc.i8.npy',
      'packs/equipment/index.json', 'packs/equipment/icons.webp', 'packs/equipment/descriptors.npy',
      'packs/digits.json', ...names.map(name => `packs/covenants/${name}.png`),
    ].every(file => existsSync(publicPath(`cv/${file}`)));
  } catch {
    return false;
  }
}

export default defineConfig(({ command, mode, isPreview }: ConfigEnv): UserConfig => {
  const env = loadEnv(mode, projectDir);
  const repositoryUrl = (env.VITE_GITHUB_URL?.trim() || defaultRepositoryUrl).replace(/\/+$/, '').replace(/\.git$/, '');
  const repositoryHref = repositoryUrl.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
  const withLocalAssets = (command === 'serve' && !isPreview) || mode === 'local-assets';
  const faviconHref = withLocalAssets && existsSync(publicPath('ui-art/favicon.svg')) ? '/ui-art/favicon.svg' : 'data:,';
  const art = Object.fromEntries(['operators', 'equipment', 'covenants', 'modules', 'module-types', 'skills'].flatMap(kind => {
    const file = `ui-art/${kind}.webp`;
    const path = publicPath(file);
    return withLocalAssets && existsSync(path) ? [[kind, `/${file}?v=${statSync(path).mtimeMs}`]] : [];
  }));
  const scanUiArtDir = (subdir: string): Record<string, string> => {
    const dir = publicPath(`ui-art/${subdir}`);
    if (!withLocalAssets || !existsSync(dir)) return {};
    const out: Record<string, string> = {};
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !/\.(webp|png|svg|jpe?g)$/i.test(entry.name)) continue;
      const key = entry.name.replace(/\.[^.]+$/, '');
      const full = resolve(dir, entry.name);
      // Prefer webp/png/svg consistently if duplicates exist by skipping if already set only when lower priority
      if (!(key in out) || entry.name.endsWith('.webp')) {
        out[key] = `/ui-art/${subdir}/${entry.name}?v=${statSync(full).mtimeMs}`;
      }
    }
    return out;
  };
  const tiers = scanUiArtDir('tiers');
  const gearFrames = scanUiArtDir('gear-frames');
  const bosses = scanUiArtDir('bosses');
  return {
    appType: 'mpa',
    plugins: [
      react(),
      missingPage(),
      {
        name: 'project-page-links',
        transformIndexHtml: {
          order: 'pre',
          handler: html => html.replaceAll('%PROJECT_REPOSITORY_URL%', () => repositoryHref)
            .replaceAll('%PROJECT_FAVICON_URL%', faviconHref),
        },
      },
      ...(withLocalAssets ? [stripCvDevAssets()] : []),
    ],
    publicDir: withLocalAssets ? 'public' : false,
    build: {
      rollupOptions: { input: ['index.html', 'about/index.html', '404.html'].map(file => resolve(projectDir, file)) },
    },
    define: {
      __PROJECT_REPOSITORY_URL__: JSON.stringify(repositoryUrl),
      __CV_PACK_VERSION__: JSON.stringify(cvPackVersion()),
      __CV_MODEL_VERSION__: JSON.stringify(cvModelVersion()),
      __LOCAL_ASSETS__: JSON.stringify({ art, tiers, gearFrames, bosses, browserCv: withLocalAssets && hasBrowserCvPack(), backendCv: withLocalAssets }),
    },
    resolve: {
      dedupe: ['react', 'react-dom', 'antd', 'echarts'],
      alias: {
        // ORT loader 使用 .js，wasm 仍从 /cv/ort/ 加载。
        'onnxruntime-web/wasm': fileURLToPath(new URL('./src/cv/ort-wasm-api.mjs', import.meta.url)),
      },
    },
    // opencv.js 是 12MB 单文件，不要让 Vite 预打包它。
    optimizeDeps: { exclude: ['@techstark/opencv-js'] },
    worker: { format: 'es' },
    server: {
      host,
      port: 5189,
      strictPort: true,
      headers: isolationHeaders,
      // 打包产物 / zip 不参与热更新：Windows 上被压缩工具占用时 watcher 会 EBUSY 崩溃。
      watch: { ignored: ['**/*.zip', '**/dist/**', '**/dist-local/**'] },
      fs: { allow: ['./', '../src/', '../assets/'].map((dir) => fileURLToPath(new URL(dir, import.meta.url))) },
      proxy: cvProxy,
    },
    preview: { host, port: 4175, strictPort: true, headers: isolationHeaders, proxy: cvProxy },
  };
});
