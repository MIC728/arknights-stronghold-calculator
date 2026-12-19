import covenantsJson from './json/covenants.json' with { type: 'json' };
import equipmentJson from './json/equipment.json' with { type: 'json' };
import operatorsJson from './json/operators.json' with { type: 'json' };
import statsJson from './json/operator-stats.json' with { type: 'json' };
import modeJson from './json/mode-constants.json' with { type: 'json' };
import targetsJson from './json/targets.json' with { type: 'json' };
import skillsJson from './json/kit-skill-profiles.json' with { type: 'json' };
import potentialsJson from './json/potentials.json' with { type: 'json' };

import type { TargetProfile } from '../domain/scenario.ts';
import type { DeployPosition } from '../domain/team.ts';
import type {
  CovenantDef, CovenantTable, CultivationTier, EquipmentDef, EquipmentTable,
  ModeConstants, OperatorDef, OperatorTable, PotentialEntry, PotentialTable, StatFrame, StatTable,
  TargetPresetDef, TargetTable, SkillProfileDef, SkillTable,
} from './types.ts';

const covenantTable = covenantsJson as unknown as CovenantTable;
const equipmentTable = equipmentJson as unknown as EquipmentTable;
const operatorTable = operatorsJson as unknown as OperatorTable;
const statTable = statsJson as unknown as StatTable;
const targetTable = targetsJson as unknown as TargetTable;
const skillTable = skillsJson as unknown as SkillTable;
const potentialTable = potentialsJson as unknown as PotentialTable;

export const modeConstants = modeJson as unknown as ModeConstants;

const byId = <T extends { id: string }>(xs: readonly T[]): Map<string, T> =>
  new Map(xs.map((x) => [x.id, x]));

export const covenantIndex: ReadonlyMap<string, CovenantDef> = byId(covenantTable.covenants);
export const equipmentIndex: ReadonlyMap<string, EquipmentDef> = byId(equipmentTable.equipment);
export const operatorIndex: ReadonlyMap<string, OperatorDef> = byId(operatorTable.operators);

/** `id|elite|level` → 面板帧 */
const frameIndex = new Map<string, StatFrame>(
  statTable.frames.map((f) => [`${f.id}|${f.elite}|${f.level}`, f]),
);

/** `id|elite` → 按等级升序的关键帧列表（用于插值） */
const framesByIdElite = new Map<string, StatFrame[]>();
for (const f of statTable.frames) {
  const k = `${f.id}|${f.elite}`;
  const arr = framesByIdElite.get(k) ?? [];
  arr.push(f);
  framesByIdElite.set(k, arr);
}
for (const arr of framesByIdElite.values()) arr.sort((a, b) => a.level - b.level);

export const getOperator = (id: string): OperatorDef | undefined => operatorIndex.get(id);
export const getCovenant = (id: string): CovenantDef | undefined => covenantIndex.get(id);
/** 真正吃层数的盟约；调和/独行等开关型盟约没有层数，不应报「层数未识别」。 */
const STACK_COVENANTS = new Set([
  'ursusShip', 'arcaneShip', 'lethaniaShip', 'egirShip',
  'siracusaShip', 'kazimierzShip', 'iberiaShip', 'sargonShip', 'indomShip',
  'swiftShip', 'skillfulShip', 'raidShip', 'investShip', 'miraShip', 'visiShip',
]);
export function covenantUsesStacks(id: string): boolean {
  const definition = getCovenant(id);
  if (!definition) return false;
  if (STACK_COVENANTS.has(id)) return true;
  // 必须是「随层数变化」才算：`per: 0` 表示静态值，
  // 用 `per !== undefined` 会把这类静态盟约误判成有层数，导致 UI 多出层数框和假 warning。
  const scales = (per: number | undefined): boolean => typeof per === 'number' && per !== 0;
  return definition.hooks.some((hook) =>
    hook.mods?.some((mod) => scales(mod.per)) ||
    scales(hook.additional?.atkScale.per) ||
    scales(hook.debuff?.per));
}
export const getEquipment = (id: string): EquipmentDef | undefined => equipmentIndex.get(id);
export const getEquipmentTier = (definition: EquipmentDef, grade: 1 | 2) =>
  definition.tiers.find((tier) => tier.grade === grade) ?? definition.tiers[0];
/** 该装备是否真的有这一档；单档装备不能切「进阶」。 */
export const equipmentHasGrade = (definition: EquipmentDef, grade: 1 | 2): boolean =>
  definition.tiers.some((tier) => tier.grade === grade);

export const getDeployPosition = (id: string): DeployPosition => {
  const p = operatorIndex.get(id)?.position;
  if (p === 'RANGED' || p === 'MELEE' || p === 'ALL') return p;
  return null;
};

export const getStatFrame = (id: string, elite: number, level: number): StatFrame | undefined =>
  frameIndex.get(`${id}|${elite}|${level}`);

/** 找不到精确帧时退到同干员同精英的最高等级 */
export const getStatFrameLoosely = (
  id: string, elite: number, level: number,
): StatFrame | undefined => {
  const exact = getStatFrame(id, elite, level);
  if (exact) return exact;

  // 游戏只在关键帧存面板，中间等级按线性插值。
  // 不能直接退到满级：E2 满级 80 的面板不等于模式内的 Lv60。
  const list = framesByIdElite.get(`${id}|${elite}`);
  if (list && list.length > 0) {
    const first = list[0]!;
    const last = list[list.length - 1]!;
    if (level <= first.level) return first;
    if (level >= last.level) return last;
    for (let i = 0; i < list.length - 1; i++) {
      const a = list[i]!;
      const b = list[i + 1]!;
      if (level >= a.level && level <= b.level) {
        const t = (level - a.level) / (b.level - a.level || 1);
        const lerp = (x: number, y: number): number => x + (y - x) * t;
        return {
          ...a,
          level,
          // PRTS 属性计算器对插值结果使用 Math.round；游戏面板基础属性是整数。
          hp: Math.round(lerp(a.hp, b.hp)),
          atk: Math.round(lerp(a.atk, b.atk)),
          def: Math.round(lerp(a.def, b.def)),
          res: Math.round(lerp(a.res, b.res)),
        };
      }
    }
  }

  let best: StatFrame | undefined;
  for (const f of statTable.frames) {
    if (f.id === id && (!best || f.level > best.level)) best = f;
  }
  return best;
};

export const allCovenants = (): readonly CovenantDef[] => covenantTable.covenants;
export const allEquipment = (): readonly EquipmentDef[] => equipmentTable.equipment;
const seasonOperators = operatorTable.operators.filter((operator) => !operator.rotatedOut);
export const allOperators = (): readonly OperatorDef[] => seasonOperators;
export const allFrames = (): readonly StatFrame[] => statTable.frames;

// ---------------- 木桩预设 ----------------

export const allTargetPresets = (): readonly TargetPresetDef[] => targetTable.targets;

// ---------------- 技能 ----------------

export const allSkills = (): readonly SkillProfileDef[] => skillTable.skills;

const skillsById = new Map<string, SkillProfileDef>();
const skillsByOperator = new Map<string, SkillProfileDef[]>();
for (const skill of skillTable.skills) {
  if (!skillsById.has(skill.id)) skillsById.set(skill.id, skill);
  const group = skillsByOperator.get(skill.operatorId);
  if (group) group.push(skill);
  else skillsByOperator.set(skill.operatorId, [skill]);
}

export const getSkill = (id: string): SkillProfileDef | undefined =>
  skillsById.get(id);

export const skillsForOperator = (operatorId: string): readonly SkillProfileDef[] =>
  skillsByOperator.get(operatorId) ?? [];

// ---------------- 潜力 / 自持有养成 ----------------

/** 自持有养成可选档位（客户端 `cultivateEffectList`，最高档在前）。 */
export const cultivationTiers: readonly CultivationTier[] = modeConstants.cultivationTiers;

/** 默认档位：最高档（E2 Lv60 → +10%/+10%/+10%）。 */
export const defaultCultivationTier = (): CultivationTier => {
  const tiers = modeConstants.cultivationTiers;
  if (!tiers.length) {
    // 数据缺档时回退到旧 simBonus 的等价档，保证行为不变。
    const b = modeConstants.simBonus;
    return {
      cultivateNum: 2060,
      atkPer: Math.round((b.atkBaseMult - 1) * 100),
      defPer: Math.round((b.defBaseMult - 1) * 100),
      hpPer: Math.round((b.hpBaseMult - 1) * 100),
    };
  }
  return tiers.reduce((best, tier) => (tier.cultivateNum > best.cultivateNum ? tier : best), tiers[0]!);
};

/**
 * 按 `cultivateNum` 取档。
 *   - `undefined` → 默认最高档；
 *   - `0` → 无养成加成（`ownCultivation: 'none'` 的哨兵值，全 0%）；
 *   - 未知 id → 回退默认最高档（不把脏值静默当成 0%）。
 */
export const cultivationTier = (cultivateNum?: number): CultivationTier => {
  if (cultivateNum === undefined) return defaultCultivationTier();
  if (cultivateNum === 0) return { cultivateNum: 0, atkPer: 0, defPer: 0, hpPer: 0 };
  const tiers = modeConstants.cultivationTiers;
  return tiers.find((tier) => tier.cultivateNum === cultivateNum)
    ?? defaultCultivationTier();
};

/** 潜力数据（白值 + 天赋覆盖）；缺省返回 undefined（视作 0 潜）。 */
export const getPotential = (id: string): PotentialEntry | undefined =>
  potentialTable.operators[id];

/** 某潜力档的累计白值；潜力是面板属性，必须在局外养成乘法之前加入 frame。 */
export const getPotentialStats = (id: string, potential: number) => {
  const entry = getPotential(id);
  if (!entry || entry.max <= 0) return undefined;
  const p = Math.max(0, Math.min(entry.max, Math.floor(potential || 0)));
  return entry.stats[p];
};

export const getTargetPreset = (id: string): TargetPresetDef | undefined =>
  targetTable.targets.find((t) => t.id === id);

/** 预设 → TargetProfile（带 presetId 便于回显） */
export const toTargetProfile = (p: TargetPresetDef): TargetProfile => ({
  def: p.def,
  res: p.res,
  hp: p.hp,
  presetId: p.id,
  ...(p.elementRes !== undefined ? { elementRes: p.elementRes } : {}),
  ...(p.hpPooled !== undefined ? { hpPooled: p.hpPooled } : {}),
  ...(p.hpRatioBasis ? { hpRatioBasis: p.hpRatioBasis } : {}),
  ...(p.size ? { size: p.size } : {}),
});

/** 按 id 取木桩，找不到就抛错（避免静默用错靶子） */
export const requireTargetProfile = (id: string): TargetProfile => {
  const p = getTargetPreset(id);
  if (!p) throw new Error(`未知木桩预设: ${id}`);
  return toTargetProfile(p);
};
