/**
 * CV 服务的契约（schema_version = 1）。
 *
 * 后端：`python scripts/serve_cv_preview.py --port 8774`
 * 接口：`POST /api/recognize?scene=auto&conf=0.3&slot_conf=0.3`
 *       **body 必须是图片的原始二进制**（不是 FormData，不是 base64）
 *
 * `tier` 是棋子等阶，`level` 是小黑盒卡片上读到的等级。精英化与模组档由导入逻辑补齐。
 */
import { CvUnsupportedError, getCvClient } from '../cv/client.ts';
import { localAssets } from '../local-assets.ts';

export type CvScene = 'battle' | 'report' | 'web_report' | 'game_report';

export interface CvCandidate {
  readonly id: string;
  readonly name: string;
  readonly score: number;
  readonly [extra: string]: unknown;
}

export type CvBBox = readonly [number, number, number, number];
export type CvCardTier = 5 | 6;

export interface CvCovenant {
  readonly bbox: CvBBox;
  readonly detection_score: number;
  readonly id: string | null;
  readonly name: string | null;
  readonly active: boolean | null;
  readonly level: 1 | 2 | null;
  readonly active_status: 'read' | 'not_displayed' | 'uncertain';
  readonly level_status: 'read' | 'not_displayed' | 'uncertain';
  readonly stacks: number | null;
  readonly stacks_status: 'read' | 'partial' | 'unreadable' | 'uncertain' | 'not_displayed';
  readonly stacks_score: number | null;
  readonly icon_candidates: readonly CvCandidate[];
}

export interface CvEquipmentItem {
  readonly bbox: CvBBox;
  readonly detection_score: number;
  readonly source: 'yolo' | 'yolo_960' | 'yolo_crop';
  readonly occupied: boolean;
  readonly slot_index?: number;
  readonly equipment_id: string | null;
  readonly equipment_name: string | null;
  readonly grade: 1 | 2 | null;
  readonly grade_evidence: Record<string, number> | null;
  readonly equipment_candidates: readonly CvCandidate[];
}

export interface CvCard {
  readonly bbox: CvBBox;
  readonly detection_score: number;
  readonly operator_id: string | null;
  readonly operator_name: string | null;
  readonly operator_candidates: readonly CvCandidate[];
  readonly state: 'golden' | 'normal' | null;
  readonly tier?: CvCardTier | null;
  readonly level?: number | null;
  readonly state_evidence: Record<string, unknown> | null;
  readonly detected_equipment_count: number;
  readonly slots: readonly CvEquipmentItem[];
}

export interface CvTeam {
  readonly index: number;
  readonly covenants: readonly CvCovenant[];
  readonly cards: readonly CvCard[];
}

export interface CvResponse {
  readonly schema_version: 1;
  readonly scene: CvScene;
  readonly image_size: readonly [number, number];
  readonly covenants: readonly CvCovenant[];
  readonly cards: readonly CvCard[];
  readonly inventory: readonly CvEquipmentItem[];
  readonly unassigned_equipment: readonly CvEquipmentItem[];
  readonly teams?: readonly CvTeam[];
}

export interface RecognizeOptions {
  scene?: 'auto' | 'battle' | 'report';
  conf?: number;
  slotConf?: number;
  portraitMatcher?: 'default' | 'yolo-art' | 'yolo-template';
  signal?: AbortSignal;
}

export type CvEngine = 'browser' | 'backend';
export type CvResponseWithEngine = CvResponse & { readonly engine: CvEngine };

const ENGINE_KEY = 'weishu.cv.engine';
const BROWSER_CV_USED_KEY = 'weishu.cv.browser-used';
export const MISSING_CV_ASSETS = '截图识别需要自备资源。请将完整识别包放到 ui-v2/public/cv/，重启开发服务或重新构建本地版。';

function experimentalPortraitMatcher(): RecognizeOptions['portraitMatcher'] {
  if (typeof window === 'undefined') return undefined;
  const mode = new URLSearchParams(window.location.search).get('cvPortrait');
  return mode === 'yolo-art' || mode === 'yolo-template' ? mode : undefined;
}

/** 识别引擎偏好：默认浏览器；`backend` 强制走 Python 服务。 */
export function getCvEnginePreference(): CvEngine {
  try {
    return localStorage.getItem(ENGINE_KEY) === 'backend' ? 'backend' : 'browser';
  } catch {
    return 'browser';
  }
}

export function setCvEnginePreference(engine: CvEngine): void {
  try {
    localStorage.setItem(ENGINE_KEY, engine);
  } catch {
    /* storage disabled: keep the in-memory default */
  }
}

export function canImportScreenshot(): boolean {
  return localAssets.browserCv || (localAssets.backendCv && getCvEnginePreference() === 'backend');
}

/** Warm on import intent, or during idle time for returning CV users. */
export function prewarmBrowserCv(automatic = false): void {
  if (!localAssets.browserCv || getCvEnginePreference() !== 'browser' || experimentalPortraitMatcher()) return;
  if (automatic) {
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    if (document.hidden || connection?.saveData) return;
    try {
      if (localStorage.getItem(BROWSER_CV_USED_KEY) !== '1') return;
    } catch {
      return;
    }
  }
  void getCvClient().prewarm().catch(() => {});
}

/**
 * 后端识别（Python `scripts/serve_cv_preview.py`）。走 Vite 的同源代理，
 * 浏览器侧不需要 CORS。
 */
async function recognizeImageBackend(
  image: Blob,
  opts: RecognizeOptions = {},
): Promise<CvResponse> {
  const query = new URLSearchParams();
  if (opts.scene) query.set('scene', opts.scene);
  if (opts.conf !== undefined) query.set('conf', String(opts.conf));
  if (opts.slotConf !== undefined) query.set('slot_conf', String(opts.slotConf));

  const qs = query.toString();
  const res = await fetch(`/api/recognize${qs ? `?${qs}` : ''}`, {
    method: 'POST',
    headers: { 'Content-Type': image.type || 'image/png' },
    body: image,
    signal: opts.signal,
  });

  const payload = (await res.json().catch(() => null)) as
    | (CvResponse & { error?: never })
    | { error?: string }
    | null;

  if (!res.ok) {
    const msg = payload && 'error' in payload ? payload.error : undefined;
    throw new Error(msg ?? `识别失败（HTTP ${res.status}）`);
  }
  if (!payload || !('schema_version' in payload)) {
    throw new Error('识别服务返回了无法解析的内容');
  }
  return payload;
}

/**
 * 识别一张截图：默认只走浏览器 Worker（纯静态可用）。
 *
 * - 显式把引擎偏好设为 `backend` 时才走 Python `/api/recognize`。
 * - 浏览器模式失败时直接抛出真实原因，不再自动回退到不存在的 `/api`（避免静态站 404）。
 * - `UnsupportedScreenshot` 是有效结果（多人面板/没有可导出内容），原样抛出。
 * - 用户取消（AbortSignal）原样抛出。
 */
export async function recognizeImage(
  image: Blob,
  opts: RecognizeOptions = {},
): Promise<CvResponseWithEngine> {
  const portraitMatcher = opts.portraitMatcher ?? experimentalPortraitMatcher() ?? 'default';
  if (localAssets.backendCv && portraitMatcher === 'default' && getCvEnginePreference() === 'backend') {
    const response = await recognizeImageBackend(image, opts);
    return { ...response, engine: 'backend' };
  }

  if (!localAssets.browserCv) throw new Error(MISSING_CV_ASSETS);
  if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const buffer = await image.arrayBuffer();
  opts.signal?.throwIfAborted();
  const config = {
    ...(opts.scene !== undefined && { scene: opts.scene }),
    ...(opts.conf !== undefined && { detection_conf: opts.conf }),
    ...(opts.slotConf !== undefined && { slot_conf: opts.slotConf }),
    portrait_matcher: portraitMatcher,
  } as const;
  const response = await getCvClient().recognize(buffer, image.type, config);
  opts.signal?.throwIfAborted();
  try {
    localStorage.setItem(BROWSER_CV_USED_KEY, '1');
  } catch {
    /* Recognition also works without persistent storage. */
  }
  return { ...response, engine: 'browser' };
}

/** 从剪贴板读取图片。返回 null 表示剪贴板里没有图片。 */
export async function readClipboardImage(): Promise<File | null> {
  if (!navigator.clipboard?.read) return null;
  const items = await navigator.clipboard.read();
  for (const item of items) {
    const type = item.types.find((t) => t.startsWith('image/'));
    if (!type) continue;
    const blob = await item.getType(type);
    return new File([blob], 'clipboard.png', { type });
  }
  return null;
}
