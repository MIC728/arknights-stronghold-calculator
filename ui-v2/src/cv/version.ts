/**
 * 浏览器 CV 资源版本号：构建时由 `vite.config.ts` 按 `public/cv/packs`
 * 的内容指纹注入。包一更新，URL 就带新的 `?v=`，避免用户浏览器继续用旧包。
 *
 * 开发模式下版本号在启动时计算；重新生成识别包后重启 dev 服务即可。
 */
declare const __CV_PACK_VERSION__: string;
declare const __CV_MODEL_VERSION__: string;

const packVersion = typeof __CV_PACK_VERSION__ === 'string' ? __CV_PACK_VERSION__ : '';
const modelVersion = typeof __CV_MODEL_VERSION__ === 'string' ? __CV_MODEL_VERSION__ : '';

function withVersion(path: string, version: string): string {
  if (!version) return path;
  return `${path}${path.includes('?') ? '&' : '?'}v=${version}`;
}

/** 给 `/cv/packs/...` 资源追加内容指纹。 */
export function cvPackUrl(path: string): string {
  return withVersion(path, packVersion);
}

/** 给 `/cv/manifest.json`、`/cv/model/...` 追加内容指纹。 */
export function cvModelUrl(path: string): string {
  return withVersion(path, modelVersion);
}
