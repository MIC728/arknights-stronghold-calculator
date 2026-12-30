---
name: operator-modeling
description: 在卫戍计算器中建模或审查干员时使用。新增/修改干员、技能、模组、天赋、攻击间隔/攻速、加攻倍率、伤害乘区、Hit/附伤、事件时序、byModel 伤害来源拆分、DPS 数值对账、审计销账时触发。Use when adding, auditing, or reworking operator, skill, module, talent, attack-interval/aspd, atk-bucket, damage-bucket, DPS reconciliation, or hit/event models in this repo.
---

# 干员建模（卫戍协议 DPS 引擎）

这个项目的干员模型是**逐事件、逐乘区**的。不要只把干员当成一个倍率；技能、天赋、模组、装备、盟约、目标和时间轴都会改变命中。

开始前先读：

- `AGENT.md` §2（硬约束）、§4（概念）、§7.1b（加干员）
- `docs/engine.md`
- `docs/operators.md`
- `docs/client-mechanics.md`
- `src/attack/builtin/operators/types.ts`
- `src/engine/battle.ts`
- `src/resolve/fold.ts`（攻击力 / 攻速 / 攻击间隔的**唯一**折算入口，§3.1/§3.2 抄的就是它）
- `src/engine/target.ts`（单发伤害结算、减伤、弱点）
- `scripts/kits-data.mjs`

---

## 0. 证据等级（最重要的一条）

**客户端执行路径 > 客户端配置数据 > PRTS 文本 > 你的直觉。** 顺序不能颠倒。

| 等级 | 来源 | 能用来说什么 |
| --- | --- | --- |
| A | 客户端 Buff 模板 / charpack / `GameAssembly.dll` 反汇编 | 伤害类型、攻击力基数、触发时机、`_attackType`、乘区落点 |
| B | `character_table` / `skill_table` / `battle_equip_table` / `activity_table` | 数值、倍率、概率、目标数、持续时间 |
| C | PRTS 页面文本 | 描述性机制、数值复核；**只能用来提出假设，不能用来下结论** |
| D | 玩家直觉 / 「看起来差不多」 | 什么都不能用来说 |

判定乘区归属、攻击力基数、触发条件这类**可执行行为**，必须有 A 级证据。PRTS 只说「攻击力12%」时，**不许猜**这个「攻击力」是面板还是白值、吃不吃技能加成——去 `AdvancedApplyDamage` 的字段里找 `_baseOnHostAtk` / `_atkScaleVar` / `_forceUseProjectileCachedAtk`。

**反例（真实踩过的坑）**：
- 看 PRTS 写「每0.3秒」就以为伤害间隔 0.3s，实际客户端里 `oxi_t_2_fire_break_detector` 把它 `_copyFromKey: "field_interval"` 复制过去，而另一层 buff 的 `triggerInterval: 0.5` 是别的东西。两个值都在，得看清哪个才是伤害节拍。
- 早期曾把 `AdvancedApplyDamage` 的 `_baseOnHostAtk: false` 误读为「走 `Deck.Card` 卡面白值、不吃加攻」；反汇编 `AdvancedApplyDamage::Execute`（RVA `0x1152240`）证实：只有 `_baseOnHostAtk: true` 才调用 `Character::TryGetAtkAsHostBased`（RVA `0xac31f0`，召唤物读召唤者攻击，仅在召唤者离场时回退 `Deck.Card`），而 `_baseOnHostAtk: false` 在来源存活且未强制缓存时直接进入 `CalculateDamageBySource` 读实时 `Entity::get_atk()`（**吃加攻**）。
- 以为足迹只是「折算成灼燃累积」，实际它是个独立 `AdvancedApplyDamage`，**本身要产 Hit**。漏了整整一条伤害来源。

**「查不到」≠「可以不查」。** 如果用 A 级证据挖不出来，必须：
1. 在代码注释里写明「未找到客户端依据」；
2. 在 `warnings` 里写出来；
3. 在提交说明/model 文档里标注为「推断」。

不许把推断当成定论写进代码，也不许因为查起来麻烦就用 B/C 级证据凑合。

---

## 0.1 三条不可妥协的底线（返工教训）

上一轮建模被整体返工，不是因为漏了某个冷门天赋，而是下面三条底线被打破。每条都是**硬门槛**，不满足就不算完成：

1. **机制完整性：客户端里有的，就必须有归属。** 每个干员在 charpack / buff 模板 / `character_table` / `battle_equip_table` / `garrisonDataDict` 里出现的攻击力、攻速、间隔、目标数、概率、元素损伤、SP、DoT、附伤，要么在 `operators/<short>.ts` 里实现，要么**显式**写进 `warnings` + 文档。**不允许"看起来不像伤害"就跳过，更不允许默默忽略。** 完整性靠 §10 清单逐条过，不能靠印象。

2. **审计闭环：审查意见必须逐条销账。** 对抗式审查（§9 阶段 D）给的每一条，都要落进「审计销账表」（§9.5），写明**采纳 / 驳回 + A 级依据 + 代码位置 + 测试**。驳回必须拿客户端字段/反汇编反驳，不能"我觉得不是这样"。**有审计项没销账 = 任务未完成**；"看到了但没改也没说"是最严重的流程错误。

3. **数值对账：DPS 必须能和手算对上。** 不能只断言"能算、>0"。攻击间隔、攻速、加攻桶、单发伤害至少各有一条**断言具体数值**的对账测试（§12）。DPS 对不上时，先怀疑基础数值链（§3.1/§3.2 的 interval / atk 公式），再查伤害来源。只对了一条默认配装就宣布"对上" = 没对上。

---

## 1. 硬约束

1. **数据不能拍脑袋。** 按 §0 的证据等级取证。**A 级优先**：能挖 Buff 模板/charpack/反汇编就先挖，PRTS 只用来提出假设和复核数值。数值、概率、`emit_count`、`_attackType`、攻击力基数、乘区落点都要有来源。
2. **每个干员一个文件。** 不要让公共文件继续膨胀：
   - 新模型：`src/attack/builtin/operators/<short>.ts`
   - 注册：`src/attack/builtin/operators/registry.ts`
   - 共享类型/工具：`operators/types.ts`、`operators/helpers.ts`
   - 兜底：`operators/generic.ts`
3. **不要在 `battle.ts` 里加 `if (short === 'xxx')`。** 干员行为写进自己的 `OperatorMechanics` 钩子；引擎只负责调度。
4. **每个伤害来源一个 `modelId`。** 普通攻击、技能、DoT、天赋额外段、积雪、装备触发、盟约附伤、元素伤害必须能分开；`report.byModel` 的 `hits/damage/share` 是 UI「伤害来源」表的数据源。
5. **不要在伤害链路取整。** 只有战前 `*BaseMult`（`char_attribute_mul`）写回基础属性时用 `roundHalfToEven`；伤害、减伤、脆弱、减防/减抗都保留小数。
6. **技能与模组是排列组合。** 每个干员至少覆盖 S1/S2/S3 × Rank4/Rank7 × 每个模组（默认档）；需要比较其他档位时显式设置 `build.moduleStage`。用 `kitVariants()` 和 `activeSkill` 跑默认全量，再补显式档位变体。
7. **天赋/模组只要加伤、加 Hit、加概率、加目标数、加元素损伤，就必须建模并写测试。** 不要只解析 `attributeBlackboard` 的固定属性。
8. **数据生成脚本不要整跑。** `build-data.mjs` 会重写全部 10 个 JSON，可能打乱已核对的户口/技能数据。**详见 §6.3**。

---

## 2. 文件与注册

```
src/attack/builtin/operators/
  types.ts      OperatorConfig / OperatorMechanics / BattleActions / TraitContext
  helpers.ts    mod / traitMod / strike
  amgoat.ts
  logos.ts
  clemnt.ts     含 erosionSalvo
  sbell2.ts
  monstr.ts
  cetsyr.ts
  acrbot.ts
  generic.ts
  registry.ts   short → 工厂
```

`registry.ts`：

```ts
export const kitAttackModels = {
  amgoat: eyjafjalla,
  logos,
  clemnt: clemencia,
  // ...
};
export const hasKitMechanics = (short: string) => Object.hasOwn(kitAttackModels, short);
export const kitMechanicsFor = (short: string) =>
  kitAttackModels[short] ?? genericKitMechanics;
```

新增干员只做三件事：加数据、加 `operators/<short>.ts`、在 `registry.ts` 加一行。

---

## 3. 乘区与取整

客户端属性顺序（见 `docs/client-mechanics.md`）：

```text
战前 char_attribute_mul：基础属性 × 倍数，写回并就近取整（ToEven）
战中：
raw = 战前处理后的基础属性
value = ((raw + sum(ADDITION)) × max(0, 1 + sum(MULTIPLIER))
         + sum(FINAL_ADDITION)) × product(FINAL_SCALER)
```

| 客户端 | 本项目 Key | 用法 |
| --- | --- | --- |
| `char_attribute_mul`（战前） | `atkBaseMult` / `defBaseMult` / `hpBaseMult` | 自持有养成、暴躁铁皮 1.6/2.2、盟约·辅助干员 1.2/1.4。先乘白值，`roundHalfToEven` 后再进战中 |
| `ADDITION` | `atkAdd` | 战前/战中的固定值 |
| `MULTIPLIER` | `atkPct` | 技能、装备、炎盟约、佣兵名牌；同组百分比**相加** |
| `FINAL_ADDITION` | `atkFinalAdd` | 鼓舞、阿戈尔吞噬/加攻节点 |
| `FINAL_SCALER` | 客户端通用属性项 | 具体落点必须核对；不要随手当 `damageMult` |
| 伤害乘区 | `damageMult` / `damageMultIndependent` | 谢拉格、维多利亚、协防干员等 |
| 攻速 | `aspd` | 加到 100 基准，clamp 20~600 |
| 间隔 | `intervalAdd` / `intervalMult` | 固定秒数 vs 百分比 |
| 穿透 | `penPct` / `ignoreDefPct` | 法术穿透 vs 无视防御/法抗百分比 |

关键区别：

- **`atkBaseMult` 与 `atkPct` 不能混。** 基础 100、养成 +10%、战中 +50% 是 `110 × 1.5 = 165`，不是 `100 × 1.6 = 160`。
- **`atkPct` 是加法桶。** 技能 +160% 与装备 +30% 是 `×2.90`，不是 `×2.6 × 1.3`。
- **`atkFinalAdd` 在百分比之后。** 鼓舞是固定值，不是百分比。
- **不要给 `fold()` / `mitigate()` 加 `Math.floor`。** 除了 `*BaseMult` 的 ToEven，其他阶段取整会系统性偏离。

### 3.1 攻击间隔 / 攻速（返工高发区）

引擎里只有一条公式（`src/resolve/fold.ts`）：

```text
aspd     = clamp(100 + Σ aspd, 20, 600)                       // clamp = formula.aspdClamp
interval = (baseAttackTime + Σ intervalAdd) * 100 / aspd * Π intervalMult
```

- `baseAttackTime` 是 `operators.json` 的**面板基础间隔**，不是技能 blackboard 里的 `base_attack_time`（后者多半是"增量秒数"，进 `intervalAdd`：魔王 −1.5、霍尔海雅 +1.4、小羊 `base_attack_time` 也是增量）。
- `intervalAdd` **加在 base 上再除以攻速**，所以它会被攻速放大/缩小；不能写成"最终间隔 + 增量"，也不能当 `intervalMult`。
- `intervalMult` 是**最后的独立连乘**。
- 帧对齐用 **round（四舍五入）**，不是 ceil。先算秒，再交给 `clock.snapInterval`；`DEFAULT_ROUNDING.interval === 'round'`，这是实测校准过的（满攻速 20fps 得 5 帧，只有 round 成立）。
- `fixedInterval`（如逻各斯 S2）会覆盖攻击间隔，别漏。
- 稳态 DPS ≈ 每秒出手数 × 单发伤害，所以攻击间隔错 10%，DPS 大约就错 10%。

**自检**：给定 `aspd` / `baseAttackTime` 手算 interval，和 `report.panel.atStart.interval` 对照；攻速 100→200 时 interval 应减半。

### 3.2 攻击力（加攻倍率）

默认口径是 `atkBucket: 'additive'`（`DEFAULT_FORMULA`）：

```text
baseAtk = roundHalfToEven(frame.atk * Π atkBaseMult)          // 战前，只在这里取整一次
atk     = (baseAtk + Σ atkAdd) * (1 + Σ atkPct / 100) + Σ atkFinalAdd
```

- `atkPct` 是**加法桶**：技能 +160% 与装备 +30% 是 ×2.90，**不是** ×2.6×1.3。
- blackboard 里的比例项（`atk: 0.13` / `1.4`）进 `atkPct` 时**要 ×100**（13 / 140）；忘了 ×100 是最常见的静默错。
- `atkBaseMult` 在 `atkPct` 之前、只对白值取整一次；别和 `atkPct` 混。
- `atkFinalAdd`（鼓舞）在百分比**之后**加。
- 单发基础伤害 = `atk × atkScale + flat`，再进 `mitigate()`：物理减 DEF、法术乘 (1−RES)、真伤直取、元素按元素抗；最后乘 `damageMult`（默认连乘）× 类型乘区 × 脆弱。
- 断言攻击力：`report.panel.atStart.atk` 应等于上面手算值。

实现入口：`src/resolve/fold.ts`、`src/engine/target.ts`、`src/domain/modifier.ts`、`src/time/quantize.ts`。

---

## 4. 生命周期与钩子

`OperatorMechanics`（`operators/types.ts`）：

| 钩子 | 何时执行 | 用途 |
| --- | --- | --- |
| `canAttack(active)` | 每次准备攻击 | 常态是否攻击、技能内是否攻击 |
| `fire(ctx, active)` | 每次攻击 | 产出普通/技能 Hit |
| `start(ctx)` | 技能释放瞬间 | 瞬时技能、充能技能、开场效果 |
| `update(ctx, active, dt)` | 每帧 | DoT、旋涡、积雪、周期伤害 |
| `activeModifiers(casts)` | 技能窗口内 | 技能自身 `atkPct`/`aspd`/`intervalAdd`/`hpPct` |
| `traitModifiers(ctx)` | 每次属性结算 | 卫戍特质、天赋、模组被动 |
| `initialSp` | 部署 | 初始技力 |
| `chargeCount` | 技能释放 | 充能次数 |
| `attackSkill` | 攻击时 | 攻击回复型技能（普攻即释放） |
| `instant` | 释放 | 瞬时技能，不进入持续时间窗口 |
| `rounds` | 释放 | 弹药/轮次型技能 |
| `fixedInterval` | 攻击 | 固定攻击间隔（如逻各斯 S2） |

`OperatorConfig`：`index`（1/2/3）、`stage`（**模组档位 0/1/2/3，不是精英化等级**）、`moduleType`（X/Y/D/…）、`effects`（当前技能 blackboard）、`talents`（按 `build.state` 取的天赋 blackboard）。

> ⚠️ **`stage === 0` 不代表「未精英化」。** 无模组的干员 `stage` 恒为 0。用 `stage >= 2` 判断天赋是否解锁会让天赋全部静默失效（塔露拉踩过）。要判断精英档，用 `talents` 里有没有对应 key，或从 `build.state`（normal/golden）判断。

`TraitContext`：`state`（normal/golden）、`snowLayers`、`at`（当前结算时刻，**时间相关特质必须用它**）、`alliesInRange()`、`stacks(id)`。
**动态值放这里，静态值（stage/moduleType/effects/talents）放工厂闭包。**

`BattleActions`：

- `attack(target, strike)`：产出 Hit；`strike.modelId` 可覆盖来源
- `debuff(target, k, amount, seconds, name)`：目标减益
- `element(target, kind, amount)`：侵蚀/凋亡累积
- `bursting(target, kind)`：元素爆发窗口（`'erosion' | 'necrosis' | 'burning2'`）
- `accumulateBurning(selfDealt, footstepPerSecond, modelId)`：累积灼燃损伤，返回 `{ fired }`
- `lastBurningBurst()`：全场最近一次灼燃爆发时刻（**任意来源**），用于「全场敌人爆发后」类天赋
- `snapshotAtk(target)` / `cardAtk()`：实时面板攻击力 vs **卡面白值快照**
- `cold` / `loweredDef` / `hp` / `atk` / `execute` / `recover` / `splash`

Hit 语义：

```ts
{ t, type, atkScale, flat?, isAdditional, tags, modelId, atkBase? }
```

- `isAdditional: true` 表示附加伤害，**不能再触发盟约附伤**。
- 天赋额外段是否 `additional` 取决于客户端 `_attackType`：
  - `NORMAL` → 可以触发奥术附伤
  - `ADDITION` → 不触发
  - `BUFF` → 通常是独立伤害源（自己产 Hit、自己独立 modelId）
- `atkBase`：覆盖攻击力基数（如发射瞬间缓存快照、召唤物面板或离场缓存）。客户端 `_baseOnHostAtk: false` 在来源存活时走实时 `Entity::get_atk()`，**不要**传 `ctx.cardAtk()`。
- 奥术自己的附加段是 `ADDITION`，所以不会递归。

**新增 `BattleActions` 方法后，所有手写 mock ctx 的测试和 `generic.ts` 都要同步补。**

---

## 5. 技能与模组排列组合

`kitLoadout`（`src/data/kits.ts`）负责选：

- 技能：`activeSkill`（如 `logos.s3.r7`）→ `skillIndex` → `operator.defaultSkill`
- 模组：`build.moduleId` / `build.modules[0]` / `operator.defaultModule`
- 档位：`build.moduleStage` / `operator.moduleStage`
- 普通状态永远 `stage = 0`

`operator-kits.json` 只保存模组的 `attributeBlackboard`（atk/hp/def/res），**不包含**天赋改写和特性改写。模组的天赋/特性必须从 `battle_equip_table.json` 的：

- `addOrOverrideTalentDataBundle.candidates`
- `overrideTraitDataBundle.candidates`
- `additionalDescription` / `upgradeDescription` / `blackboard`

手写进对应干员文件。

必查组合：

```ts
kitVariants(operatorId) // 每个技能 × 普通 / 精锐无模组 / 精锐每个模组的默认档；其他 Stg. 需显式 moduleStage 构造
```

并跑 `tests/kits.test.ts` 的配装断言（数量随干员/技能/模组增减，改了就同步改数字）。新增干员后要覆盖它自己的所有技能和模组档。

**天赋数值不在技能 blackboard 里。** `character_table.talents[].candidates[]` 才是有 `blackboard` 的地方，且按 `unlockCondition.phase` 分精英 0/1/2 档。`scripts/kits-data.mjs` 已把「已解锁最高精英档 + 0 潜」提取成 `talents.normal` / `talents.golden`，经 `kitLoadout().talents` → `OperatorConfig.talents` 传给模型。新干员若天赋数值不在黑板上，先确认这条链路走通了。

例子：

- 艾雅法拉
  - X：10 点法穿；炎息 14/18/22% 给术师；固定 +atk/hp
  - Y：乱火初始 SP 7~15（精英取 15）；Stg.3 攻速 6~15；普攻精英回 1 SP
- 逻各斯
  - D：8% 凋亡；天赋概率 50/60%；元素 40/60%
  - Y：`emit_count=2`，40% 一次判定打两个随机目标；63/65%；普攻精英回 1 SP
- 圣聆初雪
  - 天赋积雪：每层 75/90/100% 进入伤害；S2 20%/s；模组每层 +3% 伤害
- 魔王
  - 不攻击；S2 攻击鼓舞；S3 生命上限鼓舞；模组 2 友方 +8% 攻击
- 暴躁铁皮
  - 卫戍特质 `char_attribute_mul` 1.6/2.2；S1 间隔 -0.6s、攻击 +160/190%
- 塔露拉（无模组）
  - 天赋 1：法术伤害附带 11% 灼燃损伤；怒火每 0.5s +1 层（满 6 层 = +15%），每次普攻掉 1 层并锁 3 秒
  - 天赋 2：全场灼燃爆发后留 3 秒足迹，每 0.3s **法术**伤害，攻击力取**卡面白值**
  - S3：攻击 +140%，停攻引导簇火，过载（技能过半）间隔 2.67s → 2.0s

---

## 6. 数据来源与证据

### 6.1 静态 JSON

将原始表放入同一目录，通过 `--tables` 提供给数据生成器。主要输入包括活动、角色、技能和模组配置。

- 干员面板：`character_table.phases[].attributesKeyFrames`（关键帧，不是每级）
- **天赋**：`character_table.talents[].candidates[]` → `unlockCondition.phase`（PHASE_0/1/2）+ `requiredPotentialRank` + `blackboard`。**天赋数值只在这里，不在 skill blackboard。**
- 技能：`skill_table.levels`，Rank4 = index 3，Rank7 = index 6
- 模组固定属性：`battle_equip_table[moduleId].phases[].attributeBlackboard`
- 模组天赋/特性：同上 `addOrOverrideTalentDataBundle` / `overrideTraitDataBundle`
- 卫戍商店/棋子：`activity.AUTOCHESS.act3autochess.V3_1.charShopChessDatas` / `charChessDataDict`
- 卫戍特质：`garrisonDataDict[garrisonId]` 的 `battleRuneKey` / `blackboard`
- 自持有养成：`autoChessData.cultivateEffectList` → `char_attribute_mul`

可复现基线：国服数据提交 `6f63c14e`。不要把本机 `Temp` 文件当成永远正确；看版本和哈希。

**注意 `activity_table` 的层级**：`activity.AUTOCHESS.act3autochess.V3_1`（不是 `autoChessData`，那是另一套常量表）。

**生成物**（`src/data/json/`，由 `scripts/build-data.mjs` 全量重写，使用前先读 §6.3）：

| 文件 | 内容 |
| --- | --- |
| `membership.json` | 干员 → 盟约户口（改动影响面极大，最容易被打乱） |
| `operator-kits.json` | 首批干员的等阶/技能/模组/盟约/常驻特质 |
| `kit-skill-profiles.json` | 技能倍率与基础档案 |
| `operator-stats.json` / `operators.json` | 面板关键帧与干员元数据 |
| `covenants.json` / `equipment.json` / `bands.json` / `targets.json` / `mode-constants.json` | 对应静态表 |

### 6.2 PRTS + 客户端源码

**查证顺序（严格执行 §0）**：

1. **A 级先挖客户端**：直接定位这个干员的 buff 模板 / charpack，看 `AdvancedApplyDamage` 的字段。
2. **B 级补数值**：`activity_table` / `skill_table` / `battle_equip_table` 拿倍率、概率、时长。
3. **C 级只做复核**：PRTS 文本用来对照，**发现和 A 级冲突时以 A 级为准**。
4. 把结论写进 `docs/client-mechanics.md`（版本、效果 ID、触发事件、目标、乘区、取整、**证据等级**）。

#### 6.2.1 干员预制件

按 [客户端追踪说明](../../../docs/client-mechanics.md#如何从配置追到客户端代码) 读取角色预制件。用 `namedAsAlias`、`_metadata`、`buffKey` 或 `templateKey` 识别对象，`m_Name` 经常为空。

#### 6.2.2 挖 buff 模板

`buff_template_holder.ab` → 用 `read_bundle.py` 解出 → UnityPy 读单个 MonoBehaviour → `_templates[]`，每个有 `templateKey`。
`eventToActions._items[].value.SerializedState` 是**字符串化的 JSON 数组**，`json.loads` 后看节点 `$type`。

**`AdvancedApplyDamage` 必须逐字段核对**（这是最容易猜错的地方）：

| 字段 | 含义 | 常见坑 |
| --- | --- | --- |
| `_damageType` | `MAGICAL` / `PHYSICAL` / `TRUE` / `ELEMENT` | 别拿 PRTS 中文反推，看字段 |
| `_attackType` | `NORMAL` / `ADDITION` / `BUFF` | 决定能否触发奥术附伤；`BUFF` 一般是独立伤害源 |
| `_atkScaleVar` | 倍率取的 BB key，如 `field_atk_scale` | 别和同名字段的**百分比显示**混淆 |
| `_baseOnHostAtk` | **`true` = 召唤物尝试基于召唤者攻击力**（`TryGetAtkAsHostBased`） | 设 `false` 且来源存活时走 `CalculateDamageBySource` 实时 `Entity::get_atk()`（**吃加攻**），不要错传 `cardAtk()` |
| `_forceUseProjectileCachedAtk` | 是否用弹道缓存攻击力 | 簇火这类周期生成物的关键 |
| `_getCachedAtkFromBlackboard` / `_cachedAtkKey` | 从 BB 取缓存攻击力 | |
| `_useSourceWhenUseCachedAtk` | 缓存 vs 实时 | |
| `_emitSourceOnCalculateDamage` / `_noSource` | 伤害是否归属来源 | 影响 `byModel` |
| `_modifierKey` | 伤害去重/共享标记 | |
| `_setSharedFlag` / `_sharedFlagIndex` | 地块共享 DoT | 多格叠加判定 |

**Buff 的 `triggerInterval` 不一定是伤害节拍。** 一个 buff 可能每 0.5s 触发一次「刷新一个 1.0s 寿命的伤害 buff」，真正伤害节拍来自被刷新的那个 buff 的 BB 复制（例如 `_copyFromKey: "field_interval"`）。**两个数都在时，要顺着 `CreateBuff.buff.templateKey` 找到真正结算伤害的那层。**

#### 6.2.3 反汇编确认语义

沿 `AdvancedApplyDamage::Execute` 的 `_baseOnHostAtk` / `_forceUseProjectileCachedAtk` / `_getCachedAtkFromBlackboard` / `_noSource` 分支确认实际取值路径（实时 `Entity::get_atk`、弹道缓存、黑板缓存还是离场回退 `Deck.Card.ObscuredAttributesSnapshot::get_atk`）。工具与步骤见 [客户端追踪说明](../../../docs/client-mechanics.md#如何从配置追到客户端代码)。

### 6.3 数据生成脚本的纪律 ⚠️

**`node scripts/build-data.mjs` 会一次重写 `src/data/json/` 下的全部 10 个文件：**

```
covenants.json  equipment.json  bands.json  operators.json  operator-stats.json
mode-constants.json  operator-kits.json  membership.json  targets.json  kit-skill-profiles.json
```

**不要为了加一个小字段就整跑一遍。** 这是踩过的真实事故：为了让装备 hover 显示描述而跑了全量生成，结果 `membership.json`（干员户口）被生成器重新算了一遍，与仓库里已核对/已修正的值不一致，几十名干员的盟约归属被打乱，只能 `git checkout` 回滚。

规则：

1. **先 `git status` / `git diff` 确认这些文件当前是否干净**；有未提交改动时**绝不整跑**。
2. **优先写一次性定向脚本**：只读现有 JSON，注入需要的字段再写回，不碰其它文件。
3. 确实需要整跑时，跑完**必须逐文件看 diff**，尤其是：
   - `membership.json`（户口）
   - `operator-kits.json`（技能/模组/特质）
   - 任何 `-` 行（删除或改值）都要能解释
4. 记录原始数据的版本。输入表与提交基线不同时，将数据更新作为独立改动并说明差异。
5. 并行开发时更容易踩：别人可能正在改 `scripts/`，生成器行为已变。

**判据：如果 diff 里出现大量你看不懂的「值变化」（而不是纯新增），先停下来查，不要提交。**

---

## 7. 天赋/模组加伤与 Hit 的检查清单

每个天赋/模组候选至少回答：

- [ ] 有没有额外伤害段 / 额外 Hit？
- [ ] 触发概率是多少？期望怎么结算（`expectation.weight`）？
- [ ] 触发后打几个目标？`emit_count` / `max_target` / `splash` / `block`？
- [ ] 是 `NORMAL` 还是 `ADDITION`？能否触发奥术附伤？
- [ ] 是否按目标逐一判定？多目标时总期望是否按目标数放大？
- [ ] 有没有 DoT / 周期伤害？周期经过 `clock` 量化了吗？
- [ ] 有没有元素损伤（侵蚀/凋亡）？爆发窗口怎么表达？
- [ ] 有没有 SP 回复？是普通攻击限定还是技能内也生效？
- [ ] 有没有改攻击间隔 / 攻速 / 目标数 / 弹药？
- [ ] 模组固定属性是否只加一次？
- [ ] 是否需要独立 `modelId` 让 UI 分开显示？

多目标期望示例（逻各斯）：

- 天赋事件是 `ON_HIT_OBJECT`，每个被命中目标各判定一次 40%。
- 基础档：成功打 1 个随机目标 → 单目标 0.4 段。
- Y 模组：`emit_count=2`，成功打 2 个随机目标 → 单目标 0.8 段。
- 一次技能命中 3 个目标：3 次判定 × 0.8 = 2.4 段额外伤害/次行动。
- 不要写成“每个敌人 0.4 段”，也不要写成“整次行动只有 0.4 段”。

奥术示例：

- `logos_t_1` 的 `AdvancedApplyDamage` 是 `_attackType: NORMAL` → **能**触发奥术。
- `act3autochess_bond_eff_arcane` 过滤 `ADDITION`，自己再产生 `_attackType: ADDITION` → 不递归。
- 引擎里额外段必须 `additional: false`，奥术 Hook 继承同一个 `weight`，所以额外段触发的奥术也按 0.4 期望计。

---

## 8. 常见错误

1. **把 `char_attribute_mul` 写成 `atkPct`** → 与技能/装备的百分比错误相加。战前乘算必须用 `atkBaseMult` / `defBaseMult` / `hpBaseMult`。
2. **把模组固定攻击力加两次** → `battle` 组装 frame 加一次；`resolveStats` 也走 `kitModuleAttributes`，不要在两处都加。面板 `frame.atk` 已含模组。
3. **把天赋额外段标成 `additional: true`** → 奥术附伤被跳过。先查客户端 `_attackType`。
4. **多目标按单目标算** → 每个被命中目标可能各触发一次天赋；用 `emit_count` / 目标数算总期望。
5. **忘记独立 `modelId`** → byModel 把主攻击、雪、天赋、奥术都合在一起，UI 看不出贡献。
6. **技能期间乱加 SP** → `up()` 内部有 `!active` 保护；但普通攻击限定的回技要自己判断 `!on` / `!ticket`。
7. **模组只读了 `attributeBlackboard`** → 漏掉 `addOrOverrideTalentDataBundle` / `overrideTraitDataBundle` 的天赋/特性改写。
8. **把 `damageMult` 和 `atkPct` 混用** → 一个是伤害乘区，一个是攻击力桶。
9. **在伤害链路取整** → 只有战前 `*BaseMult` 用 ToEven。
10. **没跑全排列** → 只测默认技能/默认模组，漏掉 S1/S2/S3 或 Stg.2/3。
11. **数据靠猜** → 按 §0 取证，PRTS 冲突时以客户端为准。
12. **雪/事件默认假设没写 warning** → 例如初雪 S2 没有 `snow-enter` 时按常驻积雪估算，要写 warning。

### 8.1 真实踩过的坑（塔露拉，2026-03）

13. **把「配置里的数值」当成「实际生效的数值」** → 天赋数值不在 skill blackboard，而在 `character_table.talents`。且 `OperatorConfig.stage` 是**模组档位**，`stage=0` 不等于「未精英化」。塔露拉无模组 → `stage` 恒为 0，用 `stage >= 2` 判断天赋是否解锁会让**整个天赋 1/天赋 2 全部失效**却毫无报错。
    - 正解：天赋数据单独从 `character_table.talents` 提取成 `talents.normal / talents.golden`，按 `unlockCondition.phase` 取「已解锁最高档 + 0 潜」，随 `OperatorConfig.talents` 传入。

14. **只建模「看起来是伤害」的那部分** → 天赋 2「足迹」被当成「折算成灼燃累积的系数」，结果**整条伤害来源为 0**。客户端里它是独立的 `AdvancedApplyDamage`（`_attackType: BUFF`），必须产 Hit、必须有独立 `modelId`。
    - 正解：`update()` 里按 `field_interval` 逐跳结算，`modelId: oxi.field`。

15. **状态机写成「累计涨 N 次 − 累计触发 M 次」** → 怒火用这个式子，等于每次普攻**永久扣一层**，停攻再久也涨不回来。
    - 正解：把状态重放成 `(time → 值)` 表，查询走二分；因为 `traitModifiers` 会被引擎**乱序/重复**调用，不能靠「推进状态」。

16. **`TraitContext` 缺时间轴** → 时间相关的特质拿不到 `t`，只能维护可变层数，然后被重复调用吃光。
    - 正解：`TraitContext.at` 提供当前结算时刻，特质写成 `t` 的纯函数。

17. **闭区间/开区间算错导致少一跳** → 足迹持续 3s、每 0.3s 一跳，用 `time >= end` 判过期会漏掉**恰好落在 end 上的最后一跳**，10 跳变 9 跳。
    - 正解：`time > end + 1e-8` 判过期，跳点 0.3/0.6/…/3.0 共 10 跳。

18. **拿「同名但不同层」的 buff 间隔当伤害节拍** → 见 §6.2.2。

19. **改了共享接口却没同步全部实现** → 给 `BattleActions` 加方法后，测试里手写的 mock ctx 和 `generic.ts` 都要补，否则 typecheck 或运行时才炸。

20. **为加一个小字段整跑 `build-data.mjs`** → 它重写全部 10 个数据文件，会把户口（`membership.json`）等已核对数据一起改掉。**详见 §6.3**。要用定向脚本，或跑完逐文件看 diff。

21. **判断「这个机制是否按层数结算」时只看 `per` 是否存在** → 客户端数据里 `per: 0` 表示**静态值**（如萨尔贡 `aspd c:12 per:0`、协防干员 `damageMult c:1.2 per:0`、独行 `atkPct c:60 per:0`、绝技 `atkPct c:30 per:0`），`per !== undefined` 会把它们误判成层数相关，导致 UI 多出层数输入框和假的「层数未识别」warning。
    - 正解：`typeof per === 'number' && per !== 0` 才算随层数变化（见 `store.covenantUsesStacks`）。
    - 修完后要重跑一遍分类，确认「有层数/无层数」的集合符合游戏内实际。

22. **React 列表 key 拼了 `index`** → 自动推导出来的行 `index` 是 `-1`，用户编辑后变成真实下标，key 一变 React 就**销毁重建 DOM**，输入框立刻失焦，表现为「输入 60 刚敲 6 就被打断」。
    - 正解：key 用稳定 id（`row.id`），排序只调整 DOM 顺序、不重建节点，焦点得以保留。
    - 排序要有稳定的次要序（`Array.sort` 本身稳定），否则同值行会抖动。

23. **列表排序把「无值」当成 0** → 「没有这个概念的项」应该用哨兵值（如 `-1`）排到最后，不能和「值等于 0 的项」混在一起。

### 8.2 返工教训：数值链与审计（2026）

24. **攻击间隔算错** → `intervalAdd` 加在最终间隔上、攻速写成 `base×(1−aspd%)`、或帧对齐用 ceil，都会让出手数系统性偏移。正解只有 §3.1 一条公式。
25. **加攻桶算错** → `atkPct` 连乘、`atkBaseMult` 与 `atkPct` 混用、blackboard 比例忘 ×100，攻击力整体偏，DPS 全错。正解见 §3.2。
26. **只对了一条默认配装、或只断言"能算出来"就宣布 DPS 对上** → 必须多配装 + 手算对账 + 断言具体数值（§12）。
27. **审计意见「看到了、觉得不对、但没改也没写 warning」** → 静默忽略审计是最严重的流程错误。必须逐条销账（§9.5），否则不算完成。
28. **只建模"看起来是伤害"的部分**，把元素/攻速/间隔/目标数/SP 当成"顺带" → 机制不完整。完整性优先于局部精确。
29. **改了共享数值链（`fold.ts` / `battle.ts` / `target.ts`）只测一个干员** → 必须跑全量 `tests/` 回归，确认没把别的干员带偏。

---

## 9. 建模流程

**这个流程是「对抗式」的：建模者和审查者是两个独立角色，审查者默认认为建模者是错的。**

### 阶段 A：取证（A 级优先）

1. 定位 `<short>` 的 charpack → 解包 → 找 `_metadata.namedAsAlias` / `buffKey` 相关的 Ability 对象
2. 顺着 `_abilityName` / `_effectKey` / `_buffKey` 找到 buff 模板，导出 `AdvancedApplyDamage` 全部字段
3. 需要确认语义时反汇编（§6.2.3）
4. 用 `character_table` / `skill_table` / `battle_equip_table` / `activity_table` 补数值
5. **产出一张「机制覆盖清单」（不止伤害来源）**，每行：机制 / 触发条件 / 数值与单位 / 落点（`atkPct`·`aspd`·`intervalAdd`·`damageMult`·Hit…）/ 攻击力基数 / `_attackType` / 归属 modelId / 证据等级 / **状态（实现 / 显式跳过+warning）**。机制清单必须覆盖：普攻、技能、DoT、附伤、天赋、模组改写、卫戍特质、元素损伤、SP、**攻速/间隔改写**、目标数/弹药、地块/领域。**每一行都要有状态，没有"未分类"的项。** 这张表同时是阶段 D 审查和 §9.5 销账的输入。

### 阶段 B：写模型

6. 数据：`scripts/kits-data.mjs` 加 id；天赋单独提取；重新生成 json
   **⚠️ 先读 §6.3。** 加数据前先确认 `src/data/json/` 干净；跑完必须逐文件看 diff，重点检查 `membership.json` 有无意外的值变化。
7. 模型：`operators/<short>.ts`，按「机制覆盖清单」逐行实现；每一行的"显式跳过"都要真的写进 `warnings`
8. 注册 + 拆 `modelId`

### 阶段 C：测试与数值对账

9. 全技能 × 全模组变体
10. **每个伤害来源至少一条断数值的测试**（不是只断言 >0）
11. 状态机类效果要测「连续触发后仍能恢复」
12. **按 §12 做一次受控手算对账**：`panel.atStart.atk` / `panel.atStart.interval` / `aspd` / `steadyDps` 都要和手算对上，并写成断言。这是上一轮返工的直接补丁，不能省。

### 阶段 D：对抗式审查（必做，不可跳过）

**审查结果一律落进 §9.5 的「审计销账表」，逐条关闭后才能进入阶段 E。** 不是派一次、看一眼、心里判断就结束。

**派一个独立 review 子智能体**（`@oracle` 或 `@explorer`，只读权限），喂给它：
- 干员 id、已实现的 `operators/<short>.ts` 全文
- 阶段 A 的「机制覆盖清单」
- 让它**去客户端重新挖一遍**，而不是看你的结论

审查者必须回答下面 §10 的每一条，并且**每一条结论都要给出客户端字段/文件/反汇编地址**。只给结论不给依据的，视为未通过。

**审查者的默认立场是「你漏了东西」，要找的是**：
- 卡面/PRTS 没写、但客户端里存在的东西：**天赋、模组改写、卫戍特质、隐藏 buff、地块效果、元素损伤、SP 回复、攻速/间隔改写**
- 每个伤害来源的**攻击力基数**到底取什么（面板 / 白值 / 缓存 / 快照）
- 每个伤害来源**吃不吃**技能加成、怒火、盟约附伤、脆弱
- 触发**时机与频率**（帧数 vs 秒数、闭区间 vs 开区间）
- 多目标 / 多格 / 多段 的叠加规则
- **基础数值链**：攻击间隔 / 攻速 / 加攻桶是否按 §3.1/§3.2 算对？受控手算 DPS 能否对上（§12）？
- `byModel` 是否能对上

**派发模板**（直接改干员 id 用）：

```
纯审查任务，不要改代码。你是塔露拉建模的对抗式审查者，默认认为建模者漏了东西。

待审文件：src/attack/builtin/operators/<short>.ts
建模者的「机制覆盖清单」：<粘贴阶段 A 产出>

请自己从客户端取证（不要相信上面的清单），逐条回答：
1. 该干员在 charpack 里所有 _abilityName / _buffKey / _effectKey 指向的 buff 模板，
   各自的 AdvancedApplyDamage 字段是什么？（_damageType / _attackType / _atkScaleVar /
   _baseOnHostAtk / _forceUseProjectileCachedAtk / _emitSourceOnCalculateDamage / _modifierKey）
2. character_table.talents 每个候选档（精英 0/1/2 × 潜 0/4）的 blackboard 分别是什么？
3. battle_equip_table 里是否有 addOrOverrideTalentDataBundle / overrideTraitDataBundle？
4. 卫戍特质 garrisonDataDict 的 battleRuneKey 是什么？
5. 上面每一步，建模代码里对应实现了哪一行？没实现的，是漏了还是写在 warnings 里？
6. 每个伤害来源的攻击力基数和吃/不吃的加成，代码里是用哪个字段实现的？
7. 攻击间隔 / 攻速 / 加攻桶是否按 §3.1/§3.2 实现？用受控场景手算一遍 DPS，和 `metrics.steadyDps` 对不对得上（§12）？

每条结论必须附客户端字段取值 / 文件路径 / 反汇编地址。找不到就写「未找到依据」，不要推断。
最后输出：{漏建模项清单} / {建模错误清单} / {warnings 应覆盖但没覆盖的项}。
```

### 9.5 审计销账表（禁止静默忽略）

审查回来后，**先把每条意见抄进下表，再动手**。每条必须有结论；留空或跳过 = 未完成：

| # | 审计意见（原始措辞） | 结论 | 依据（字段取值 / 文件 / 反汇编 / 行号） | 代码位置 | 测试 |
| --- | --- | --- | --- | --- | --- |
| 1 | …… | 采纳 / 驳回 / 已知缺口 | …… | `operators/<short>.ts:NN` | `tests/<short>.test.ts` |

规则：

- **采纳**：改代码 + 加/改测试，回填后两列。
- **驳回**：必须给 A 级证据反驳（客户端字段取值 / 反汇编地址），不能只写"我觉得"。
- **已知缺口**（确认存在、本轮不做）：必须同时进 `warnings` 和 `docs/operators.md`，并在表里标注原因和影响。
- **改完要重新审查同一批点**（reviewer 再跑一遍，或至少逐条自评回填），直到表里没有"待定"。
- 销账表清零之前，**不许对用户说"完成 / 已修好"**。
- 审计意见和自己的判断冲突时，**默认先按审计意见查证据**；草率驳回正是上一轮返工的原因之一。

### 阶段 E：验证与文档

```bash
npm test
npm run typecheck
cd ui && npm run typecheck && npm run build
```

13. 更新 `docs/client-mechanics.md`（含证据等级）
14. 更新 `docs/operators.md`（模型范围 + warning）
15. 未建模项一律进 `warnings`；§9.5 销账表里的「已知缺口」必须在这里有对应记录

---

## 10. 对抗式审查清单

> 审查者逐条回答，**每条附客户端依据**。找不到依据 = 不通过。

**覆盖度（最容易漏的一类）**

- [ ] `character_table.talents` 的**每个**候选档都看过了吗？精英 0/1/2 分别解锁什么？
- [ ] `battle_equip_table` 的 `addOrOverrideTalentDataBundle` / `overrideTraitDataBundle` 都看了吗？模组是否**改写**了天赋/特性？
- [ ] 卫戍特质（`garrisonDataDict[garrisonId]`）看了吗？是 `char_attribute_mul` 还是别的？
- [ ] 技能带出来的**隐藏 buff**（charpack 里 `_abilityName` / `_buffKey` / `_effectKey` 指向的模板）都追下去看了吗？
- [ ] 有没有「地块/领域/共享 DoT」类效果？
- [ ] 元素损伤（侵蚀/灼燃/凋亡）、SP 回复、攻速/间隔改写、目标数/弹药改写，各自检查过了吗？

**每个伤害来源逐项**

- [ ] 伤害类型：`_damageType` 字段是什么？（不许从中文反推）
- [ ] 攻击力基数：`_baseOnHostAtk` / `_forceUseProjectileCachedAtk` / `_getCachedAtkFromBlackboard` 各是什么？**这条必须给字段值**
- [ ] 吃不吃技能攻击力加成？依据是什么？
- [ ] 吃不吃怒火/加伤乘区？依据是哪个 `FilterDamageModifer` 的 mask？
- [ ] `_attackType` 是 `NORMAL` / `ADDITION` / `BUFF`？能否触发奥术附伤？
- [ ] 触发频率：`triggerInterval` 是伤害节拍还是刷新节拍？真正的节拍来自哪个 BB？
- [ ] 持续时间与跳数：闭区间还是开区间？实际几跳？
- [ ] 多目标 / 多格：每目标判定还是一次判定多目标？叠加吗？
- [ ] 独立 `modelId` 有了吗？`byModel.share` 加起来是 1 吗？

**引擎侧**

- [ ] `atkBaseMult` / `atkPct` / `atkAdd` / `atkFinalAdd` / `damageMult` 放对桶了吗？
- [ ] `aspd` / `intervalAdd` / `intervalMult` 按 §3.1 的公式放对了吗？帧对齐是 round 吗？
- [ ] 瞬发技能（`duration` -1/0）是否漏了阻回？查 CastSkill 的 `_timeMode`：`1`=FROM_ANIMATION（剪辑长度、不随攻速），`2`=FROM_ATTACK_SPEED（随攻击间隔）；阻回用常量，别用 `ctx.interval` 凑。详见 `docs/client-mechanics.md#瞬时技能阻回判定`。
- [ ] blackboard 比例项进 `atkPct` 前 ×100 了吗？`base_attack_time` 当成增量而不是 base 了吗？
- [ ] 模组固定属性只加一次吗？`panel.frame.atk` 与 `resolveStats` 一致吗？
- [ ] 状态机是 `t` 的纯函数吗？被乱序/重复调用会出错吗？
- [ ] 有没有把「面板显示」和「实际结算」混在一起？

**测试与对账**

- [ ] 新增的每个分支都有测试吗？有没有只测默认配装？
- [ ] 有没有至少一条**断言具体数值**的测试（而不是只 `> 0`）？
- [ ] 按 §12 做过手算对账吗？`panel.atStart.atk/interval/aspd` 和 `steadyDps` 都在容差内吗？
- [ ] §9.5 销账表清零了吗？有没有审计意见被静默跳过？

---

## 11. 提交规范与并行开发

工作区经常有**其他 agent / 其他人**的在途改动（历史上出现过：`batch1 → kit` 全量重命名、`ui/ → ui-next/` 目录迁移、`battle.ts` 多成员 traces 重构）。规则：

**只提交本次干员相关的最小集合。**

- 用 `git status` 逐文件确认
- 混有他人改动的文件（如 `src/engine/battle.ts`、`build-data.mjs`）用 `git diff` 看 hunk，必要时 `git apply --cached` 逐块暂存
- 生成物（`operator-kits.json` / `kit-skill-profiles.json`）若混入他人数据，单独说明
- 提交后确认 `git status` 里剩下的都是无关改动

### 11.1 判断「谁弄坏的」

**不要假定是自己，也不要假定不是自己——用证据定位。**

1. 先看报错所在文件是否在你改过的范围内
2. `git status` 看该文件是否被标记为 modified（未提交 = 可能是别人正在改）
3. `git log --oneline -3 -- <file>` 看最近谁动过
4. 只有确认是自己的改动引入的，才去修

**反例**：`battle-report.ts` 报 `warnings.push` 类型错误，实际是别人的 `battle.ts` 重构改了返回结构，与自己无关。若盲目去「修」会破坏对方的在途工作。

### 11.2 危险操作

| 操作 | 风险 |
| --- | --- |
| `git checkout -- <目录>/` | **会连带回滚该目录下别人未提交的改动**。优先按具体文件回滚 |
| `node scripts/build-data.mjs` | 重写 10 个数据文件，见 §6.3 |
| `git add -A` | 会把别人的在途改动一起提交 |
| `git reset --hard` | 全盘丢弃，绝对不要用 |

### 11.3 并行改动下的自检

- 别人可能在你编辑期间**改掉 import 路径**（目录迁移）。收尾时重跑一次 `typecheck`，不要依赖早先的结果。
- 你的新文件若引用了别人正在迁移的模块，路径要跟着改。
- 报告「已修好」之前，确认验证是在**当前**工作区状态上跑的。

---

## 12. 数值对账（DPS 必须和手算对上）

这是上一轮返工的直接教训：**「能算」不等于「算对」。** 每个干员至少做一次受控对账，并写成测试。

**受控场景**：单木桩、固定目标 `def/res`、无盟约/装备（或只加一件已知装备）、`golden` / `normal` 明确、`bucketSeconds: 0`。

**手算链路（按顺序逐段核对）**：

1. `baseAtk`：`operators.json` 面板攻击力（含精英/等级）。
2. `atkBaseMult`：卫戍特质 / 自持有养成，乘完取整一次（ToEven）。
3. `atkPct`：技能 + 装备 + 天赋 + 盟约**相加**，再 ×(1+Σ/100)。
4. `atkFinalAdd`：鼓舞等固定值，最后加。→ 对 `report.panel.atStart.atk`。
5. `interval`：`(base + Σ intervalAdd) × 100 / clamp(100+Σaspd,20,600) × Π intervalMult`，再帧对齐（round）。→ 对 `report.panel.atStart.interval` / `aspd`。
6. 出手数 = 时长 / interval（注意技能窗口切换间隔、`fixedInterval`、弹药/轮次）。
7. 单发 = `atk × atkScale + flat`；减伤：物理 `max(5%, base−DEF)`、法术 `base×(1−RES)`、真伤直取。
8. × `damageMult`（默认连乘）× 类型乘区 × 脆弱。
9. 汇总 = Σ 每段伤害；和 `report.byModel` / `metrics.steadyDps` 对上。

**容差**：帧对齐和期望概率会带来小误差，默认要求稳态 DPS 与手算差 **≤ 0.5%**（或落在明确的 `assert.ok(Math.abs(a−b) < tol)` 里）。超了就是没对上——**回去按第 2→9 步二分定位，不要调参数凑数**。

**测试锚点**（照 `tests/chen3.test.ts` / `tests/p1-settlement.test.ts` 的写法）：

- `assert.equal(report.panel.atStart.aspd, 预期)` —— 攻速是整数，可精确断言。
- `assert.ok(Math.abs(report.panel.atStart.atk - 预期) < 1e-9)` —— 攻击力精确到浮点。
- `assert.ok(Math.abs(report.metrics.steadyDps - 手算) / 手算 < 0.005)` —— DPS 容差。
- 每个伤害来源至少一条**断言数值**的用例，不能只 `> 0`。

**DPS 对不上时的排查顺序（先基础后花哨）**：

1. 攻击间隔 / 攻速（§3.1）—— 最常见。
2. 加攻桶 / blackboard 单位（§3.2）。
3. 出手数 / 技能窗口 / `fixedInterval` / 弹药。
4. 单发倍率 `atkScale` / 攻击力基数（`_baseOnHostAtk`）。
5. 伤害乘区 / 脆弱 / 目标减伤。
6. 最后才是伤害来源拆分（byModel 合不合）。**先确认「总数」对，再看「拆分」对。**
