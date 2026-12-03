import type { CustomBuffInput } from '../domain/custom-buff.ts';
import { customBuffActive, customBuffAppliesTo } from '../domain/custom-buff.ts';
import type { DamageType } from '../domain/damage.ts';
import type { Modifier } from '../domain/modifier.ts';
import type { TargetModifierDraft } from '../domain/target.ts';
import { ALWAYS } from '../domain/target.ts';

/**
 * 用户自定义增益 → 引擎输入。
 *
 * 只负责把 `CustomBuffInput` 翻译成 Modifier / TargetModifierDraft / 标量，
 * 不区分 UI 模板。数值单位见 `domain/custom-buff.ts`。
 */

const srcOf = (buff: CustomBuffInput): string => `user:${buff.id}`;

/** 攻击方修饰符（atkPct / atkAdd / aspd / damageMult / damageMultIndependent）。 */
export function customModifiersFor(
  buffs: readonly CustomBuffInput[],
  operatorId: string,
  slotId?: string,
): Modifier[] {
  const out: Modifier[] = [];
  for (const buff of buffs) {
    if (!customBuffAppliesTo(buff, operatorId, slotId)) continue;
    const src = srcOf(buff);
    switch (buff.kind) {
      case 'atkPct':
        out.push({ k: 'atkPct', v: buff.value, src });
        break;
      case 'atkAdd':
        out.push({ k: 'atkAdd', v: buff.value, src });
        break;
      case 'aspd':
        out.push({ k: 'aspd', v: buff.value, src });
        break;
      case 'damageMult':
        out.push({
          k: 'damageMult', v: 1 + buff.value / 100, src,
          ...(buff.damageType ? { damageType: buff.damageType } : {}),
          ...(buff.group ? { group: buff.group } : {}),
        });
        break;
      case 'damageMultIndependent':
        // 每条独立相乘：不带 group，避免被 mergeModifiers 合并。
        out.push({ k: 'damageMultIndependent', v: 1 + buff.value / 100, src });
        break;
      case 'ignoreDef':
      case 'ignoreRes': {
        // 攻击方无视防御/法抗，不做目标侧削减。百分比或固定点数。
        const k = buff.kind === 'ignoreRes'
          ? (buff.targetMode === 'flat' ? 'ignoreResFlat' : 'ignoreResPct')
          : (buff.targetMode === 'flat' ? 'ignoreDefFlat' : 'ignoreDefPct');
        out.push({ k, v: buff.value, src });
        break;
      }
      case 'targetShred':
      case 'fragility':
      case 'spPerSecond':
      case 'initialSp':
      case 'extraDamage':
      case 'weakness':
        break;
    }
  }
  return out;
}

/**
 * 将自定义减防、减抗和脆弱转为目标时间轴草稿。
 * 目标侧不按 scope 过滤；`targetMode` 决定百分比减防/抗还是固定点数。
 */
export function customTargetDrafts(buffs: readonly CustomBuffInput[]): TargetModifierDraft[] {
  const out: TargetModifierDraft[] = [];
  for (const buff of buffs) {
    if (!customBuffActive(buff)) continue;
    const src = srcOf(buff);
    if (buff.kind === 'targetShred') {
      const flat = buff.targetMode === 'flat';
      const k = buff.targetStat === 'res'
        ? (flat ? 'resShredFlat' : 'resShred')
        : (flat ? 'defShredFlat' : 'defShred');
      out.push({ k, v: buff.value, name: src, src, uptime: ALWAYS });
      continue;
    }
    if (buff.kind !== 'fragility') continue;
    const type = buff.damageType === 'physical' ? 'physical'
      : buff.damageType === 'arts' ? 'arts'
        : buff.damageType === 'element' ? 'element' : 'general';
    const k = type === 'physical' ? 'physicalFragility'
      : type === 'arts' ? 'artsFragility'
        : type === 'element' ? 'elementFragility' : 'fragility';
    // 目标时间轴按脆弱类型统一归组；name 仅保留来源信息。
    out.push({ k, v: buff.value, name: src, src, uptime: ALWAYS });
  }
  return out;
}

/** 一次性初始技力，按 scope 过滤后求和；封顶到技力槽由战斗初始化负责。 */
export function customInitialSpFor(
  buffs: readonly CustomBuffInput[],
  operatorId: string,
  slotId?: string,
): number {
  let acc = 0;
  for (const buff of buffs) {
    if (buff.kind !== 'initialSp' || !customBuffAppliesTo(buff, operatorId, slotId)) continue;
    acc += buff.value;
  }
  return acc;
}

/** 每秒回技力，按 scope 过滤后求和对该干员生效的部分。 */
export function customSpPerSecondFor(
  buffs: readonly CustomBuffInput[],
  operatorId: string,
  slotId?: string,
): number {
  let acc = 0;
  for (const buff of buffs) {
    if (buff.kind !== 'spPerSecond' || !customBuffAppliesTo(buff, operatorId, slotId)) continue;
    acc += buff.value;
  }
  return acc;
}

/** 额外命中的 modelId 前缀（含 preset label，来自 buff.id 的 `label:uuid`）。 */
const EXTRA_MODEL_PREFIX = 'user.extra:';
export const customExtraModelId = (buff: CustomBuffInput): string => `${EXTRA_MODEL_PREFIX}${buff.id}`;

/** 直接加伤：命中最终匹配类型伤害 ×(1 + value/100)，独立乘区。 */
export interface CustomDirectExtra {
  readonly id: string;
  readonly value: number;
  readonly type: DamageType;
}

/** 额外一击：每次宿主命中额外发射一次独立附加命中。 */
export interface CustomExtraHit {
  readonly id: string;
  readonly value: number;
  readonly type: DamageType;
  /** 生成命中的 modelId：`user.extra:${buff.id}`。 */
  readonly modelId: string;
}

/**
 * 按 scope 过滤出该干员的 extraDamage。
 * 缺少 damageType 的条目安全跳过（不产出，不报错）。
 */
export function customExtrasFor(
  buffs: readonly CustomBuffInput[],
  operatorId: string,
  slotId?: string,
): { readonly direct: readonly CustomDirectExtra[]; readonly hits: readonly CustomExtraHit[] } {
  const direct: CustomDirectExtra[] = [];
  const hits: CustomExtraHit[] = [];
  for (const buff of buffs) {
    if (buff.kind !== 'extraDamage' || !customBuffAppliesTo(buff, operatorId, slotId)) continue;
    const type = buff.damageType;
    if (!type) continue;
    if (buff.extraMode === 'hit') {
      hits.push({ id: buff.id, value: buff.value, type, modelId: customExtraModelId(buff) });
    } else {
      // 缺省 extraMode 视为 direct。
      direct.push({ id: buff.id, value: buff.value, type });
    }
  }
  return { direct, hits };
}

/**
 * 触发规则：自定义 extraDamage 只在根/普通命中结算时触发。
 *
 * 由 extraDamage 生成的命中带 `customExtra` 标记，永不再触发任何自定义额外伤害，
 * 因此两条 buff 可以同时从同一条根命中各触发一次，但彼此不会交叉触发。
 */
export const customExtraCanTrigger = (host: { readonly customExtra?: boolean }): boolean =>
  host.customExtra !== true;

/** 是否给该干员附带「弱点伤害」。 */
export function customWeaknessFor(
  buffs: readonly CustomBuffInput[],
  operatorId: string,
  slotId?: string,
): boolean {
  return buffs.some((buff) =>
    buff.kind === 'weakness' && customBuffAppliesTo(buff, operatorId, slotId));
}
