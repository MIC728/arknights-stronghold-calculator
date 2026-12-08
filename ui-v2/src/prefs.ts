/**
 * 本地偏好：记住用户对每个干员显式选择过的配装和建模参数。
 *
 * 规则（与用户确认的需求一致）：
 *   - 用户把某干员改成二技能 → 下次**手动选这个干员**时默认就是二技能
 *   - 截图识别会套用偏好，载入方案、示例和分享时使用编队自身的配置
 *   - 只记录**用户显式修改**，不记录默认推导值，否则会把默认值固化成偏好
 *
 * 存储按干员 id 索引，技能只存序号（1..3）。技能 id 的 rank 后缀随养成档变化
 * （精锐 r7 / 普通 r4），存序号才不会串档。
 */

import { cultivationTiers, defaultCultivationTier } from '../../src/data/store.ts';
import { getOperatorKit } from '../../src/data/kits.ts';
import { kitParamsFor } from '../../src/attack/builtin/operators/registry.ts';

const KEY = 'operator-prefs';

export interface OperatorPref {
  /** 上次显式选择的技能序号 1..3 */
  skill?: 1 | 2 | 3;
  /** 上次显式选择的模组等级 0..3 */
  moduleStage?: 0 | 1 | 2 | 3;
  /** 上次显式选择的模组 id；'' 表示显式选「无模组」，undefined 表示无偏好（用默认） */
  moduleId?: string;
  /** 上次显式选择的潜能 0..5 */
  potential?: number;
  /** 上次显式选择的自持有养成档 cultivateNum；0 = 不适用/无加成 */
  cultivationTier?: number;
  /** 按参数键记住该干员显式设置过的数值。 */
  params?: Record<string, number | string>;
}

export type OperatorPrefs = Record<string, OperatorPref>;

export interface TeamPotentialPref {
  mode: 'team' | 'per';
  /** team 模式全队潜能 0..5 */
  potential: number;
  /** team 模式养成档 cultivateNum */
  cultivationTier: number;
}

const VALID_SKILL = new Set([1, 2, 3]);
const VALID_STAGE = new Set([0, 1, 2, 3]);
const VALID_POTENTIAL = new Set([0, 1, 2, 3, 4, 5]);
const VALID_CULTIVATION = new Set([0, ...cultivationTiers.map((tier) => tier.cultivateNum)]);
const TEAM_KEY = 'potential-config';

const storageKey = (): string => `weishu.next.${KEY}`;

function validOperatorParams(operatorId: string, value: unknown): OperatorPref['params'] {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !getOperatorKit(operatorId)) return undefined;
  const short = operatorId.split('_').at(-1) ?? '';
  // 数字参数：有限 number；member 参数（kind==='member'）：非空 string（不校验 slotId 是否存在，UI 回落自己）。
  const specByKey = new Map(
    [0, 1, 2, 3].flatMap((stage) => kitParamsFor(short, stage)).map((spec) => [spec.key, spec] as const));
  const entries = Object.entries(value).filter(([key, amount]) => {
    const spec = specByKey.get(key);
    if (!spec) return false;
    if (spec.kind === 'member') return typeof amount === 'string' && amount.length > 0;
    return typeof amount === 'number' && Number.isFinite(amount);
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}

/** 读取全部偏好。数据非法时逐项丢弃，不让坏数据把整份偏好清空。 */
export function loadOperatorPrefs(): OperatorPrefs {
  let raw: unknown;
  try {
    raw = JSON.parse(localStorage.getItem(storageKey()) ?? '{}');
  } catch {
    return {};
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: OperatorPrefs = {};
  for (const [operatorId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue;
    const { skill, moduleStage, moduleId, potential, cultivationTier, params } = value as Partial<OperatorPref>;
    const pref: OperatorPref = {};
    if (typeof skill === 'number' && VALID_SKILL.has(skill)) pref.skill = skill as 1 | 2 | 3;
    if (typeof moduleStage === 'number' && VALID_STAGE.has(moduleStage)) {
      pref.moduleStage = moduleStage as 0 | 1 | 2 | 3;
    }
    if (typeof moduleId === 'string') pref.moduleId = moduleId;
    if (typeof potential === 'number' && Number.isInteger(potential) && VALID_POTENTIAL.has(potential)) {
      pref.potential = potential;
    }
    if (typeof cultivationTier === 'number' && Number.isInteger(cultivationTier) &&
      VALID_CULTIVATION.has(cultivationTier)) {
      pref.cultivationTier = cultivationTier;
    }
    const validParams = validOperatorParams(operatorId, params);
    if (validParams) pref.params = validParams;
    if (Object.keys(pref).length) out[operatorId] = pref;
  }
  return out;
}

export function saveOperatorPrefs(prefs: OperatorPrefs): void {
  try {
    localStorage.setItem(storageKey(), JSON.stringify(prefs));
  } catch {
    // 隐私模式 / 配额满：偏好写不进去不影响本次会话，静默降级。
  }
}

/** 合并一个干员的偏好，建模参数按键更新。 */
export function withOperatorPref(
  prefs: OperatorPrefs,
  operatorId: string,
  patch: OperatorPref,
): OperatorPrefs {
  const previous = prefs[operatorId];
  const merged: OperatorPref = { ...previous, ...patch };
  if (patch.params) {
    const validParams = validOperatorParams(operatorId, patch.params);
    merged.params = validParams ? { ...previous?.params, ...validParams } : previous?.params;
  }
  if (merged.skill === undefined) delete merged.skill;
  if (merged.moduleStage === undefined) delete merged.moduleStage;
  if (merged.moduleId === undefined) delete merged.moduleId;
  if (merged.potential === undefined) delete merged.potential;
  if (merged.cultivationTier === undefined) delete merged.cultivationTier;
  if (merged.params === undefined) delete merged.params;
  if (!Object.keys(merged).length) {
    if (!(operatorId in prefs)) return prefs;
    const { [operatorId]: _drop, ...rest } = prefs;
    return rest;
  }
  return { ...prefs, [operatorId]: merged };
}

/** 读取全队潜能/养成偏好；非法数据逐项回退默认。 */
export function loadTeamPotentialPref(): TeamPotentialPref {
  const fallback: TeamPotentialPref = {
    mode: 'team',
    potential: 0,
    cultivationTier: defaultCultivationTier().cultivateNum,
  };
  let raw: unknown;
  try {
    raw = JSON.parse(localStorage.getItem(`weishu.next.${TEAM_KEY}`) ?? 'null');
  } catch {
    return fallback;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fallback;
  const { mode, potential, cultivationTier } = raw as Partial<TeamPotentialPref>;
  return {
    mode: mode === 'per' ? 'per' : 'team',
    potential: typeof potential === 'number' && Number.isInteger(potential) && VALID_POTENTIAL.has(potential)
      ? potential : fallback.potential,
    cultivationTier: typeof cultivationTier === 'number' && Number.isInteger(cultivationTier) &&
      VALID_CULTIVATION.has(cultivationTier) ? cultivationTier : fallback.cultivationTier,
  };
}

export function saveTeamPotentialPref(pref: TeamPotentialPref): void {
  try {
    localStorage.setItem(`weishu.next.${TEAM_KEY}`, JSON.stringify(pref));
  } catch {
    // 隐私模式 / 配额满：不影响当前会话。
  }
}

/** 从技能绑定 id（`short.s2.r7`）中取出技能序号。 */
export function skillIndexOf(activeSkill: string | null | undefined): 1 | 2 | 3 | undefined {
  const match = activeSkill?.match(/\.s([123])\./);
  if (!match) return undefined;
  const index = Number(match[1]);
  return VALID_SKILL.has(index) ? (index as 1 | 2 | 3) : undefined;
}
