# AGENT.md

> 想了解引擎的**概念与口径**（而不是改代码）请先看 [docs/engine.md](docs/engine.md)。
> 手算或对账时，直接查[角色 DPS 计算顺序](docs/engine.md#角色-dps-计算顺序)。
> 批量检查现有干员的建模、数值或时序时，先读[批量复核流程](docs/client-mechanics.md#批量复核流程)。单角色的证据入口、手算基准和联动用例可参考[塔露拉复核入口](docs/client-mechanics.md#塔露拉复核入口)。

给在本仓库上继续开发的 Agent（包括 AI）的说明。**先读第 2 节的硬约束，再动代码。**

---

## 1. 项目是什么

《明日方舟》**卫戍协议 · 序列Ⅰ** 的理论 DPS 计算器。

纯前端 SPA，核心是一个分相位、帧量化、支持队伍级 buff 链的离散事件数值引擎。

当前状态：

| 能力 | 状态 |
|---|---|
| 静态数据表（盟约 / 装备 / 干员 / 面板 / 模式常量） | 已生成 |
| 属性管线（攻击力 / 攻速 / 伤害乘区 / 穿透） | 已实现 |
| 帧量化 + 分相位时钟（道中 30fps / Boss 20fps） | 已实现 |
| 减伤（物理 / 法术 / 真实 / 元素 + 5% 下限） | 已实现 |
| **目标侧状态**（脆弱 / 减防 / 减抗 / 时间窗） | 已实现 |
| **木桩统一建模**（DEF / RES / 元素抗 / 本地血量口径） | 已实现（真实敌人预设待数据源） |
| **回合时长相位表**（PRTS 实测表） | 已实现 |
| **队伍级支援效果**（鼓舞：最终加算 + 同类取倍率最高） | 已实现（魔王/浊心斯卡蒂数值已填） |
| 指标（持续 DPS / 滑动窗口峰值 / 分相位） | 已实现 |
| 普通攻击模型 | 已实现 |
| 技能模型 / SP 循环 | 专属和通用模型共用逐帧技力循环 |
| 逐干员专属效果 | 已建模干员有独立机制，其余使用通用估算 |
| `entity` 钩子 | 只有接口，不执行 |
| `from-timeline` 覆盖率 | **未实现**（按 100% 处理并告警） |
| 截图识别（CV） | 独立在 `scripts/recognize_screenshot.py`，**与 TS 代码无耦合** |
| UI | `ui-next/`（Vite + React 编队工作台） |


---

## 2. 硬约束（违反会破坏架构）

### 2.1 依赖只能向下

```
L5  ui-next       编队、截图识别、伤害分析
L4  engine        减伤、汇总、编排
L3  mechanics     干员、盟约与装备机制
L2  resolve       属性管线、配装与盟约
L1  time          帧量化、分相位时钟（纯数学，只依赖 domain）
L1  domain        纯类型
L0  data          静态 JSON + 索引
```

- `attack/**` 的干员模型通过 `OperatorConfig` 和 `BattleActions` 接收数据和战斗状态。
- `domain/**` 不许 import 任何其他目录，不许有业务逻辑。
- `time/**` 只依赖 `domain`，不许依赖 `engine`。

### 2.2 干员机制与战斗结算

干员通过 `OperatorMechanics` 表达攻击、施法、支援和减益。攻击转为命中事件，支援进入属性管线，减益进入目标状态。战斗引擎统一执行帧调度、伤害结算和事件记录。

盟约层数固定使用开战输入。部署、开技、击倒和元素爆发等战斗事件均保持该快照。卡西米尔部署加攻默认按开场上场人数，手填次数可以覆盖。开战后固定该次数。

### 2.3 攻击方属性 ≠ 目标属性（最容易搞错的一条）

| 概念 | 归属 | 例子 |
|---|---|---|
| `atkPct` / `aspd` / `damageMult` / `penPct` / `ignoreDefPct` | **攻击方** `ResolvedStats` | 炎 +ATK%、精准 无视 30% 防御 |
| `fragility` / `physicalFragility` / `artsFragility` / `elementFragility` | **目标** `TargetState` | 三坚守 40% 脆弱 |
| `defShred` / `resShred` / `defShredFlat` / `resShredFlat` | **目标** `TargetState` | 灼燃 -20 法抗、侵蚀 -100 防御 |
| 减防/减抗的扣减、脆弱乘算 | **只在 `engine/target.ts`** | — |

**脆弱必须分伤害类型。** PRTS《术语释义》把它拆成四类，各有独立条目：

| 术语 | 作用于 | 合并规则 |
|---|---|---|
| 脆弱 | 物理 / 法术 / 真实 | 同名效果取最高 |
| 物理脆弱 | 仅物理 | 同名效果取最高 |
| 法术脆弱 | 仅法术 | 同名效果取最高 |
| 元素脆弱 | 仅元素 | 同名效果取最高 |

「同名」对应表中的四个脆弱类别。引擎按 `TargetModifierDraft.k` 跨来源取最高，`name` 保留效果标识。通用脆弱与适用的物理或法术脆弱按倍率相乘。

时点也很关键：「脆弱……时点为**受到伤害时**，其后于防御力计算、法术抗性计算处理」
—— 所以脆弱乘在减伤**之后**，与 `damageMult`（攻击方乘区）是两个不同的乘区。

`damageMult` 和 `fragility` 在物理上是两个不同的东西，永远不能合并成一个数。

### 2.4 时间量化必须经过 `Clock`

禁止在模型里写 `1/30`、`Math.round(t * 30)`。

```ts
ctx.clock.tickRateAt(t)          // 当前相位帧率，30 或 20
ctx.clock.snapInterval(sec, atT) // 把持续时长量化成整数帧
ctx.clock.snapTime(t)            // 把绝对时刻对齐到帧
```

### 2.5 附伤不可递归

`Hit.isAdditional` 是语义字段。PRTS 明确「附加伤害无法触发盟约的附伤效果」：

```ts
if (draft.hit.isAdditional) return [draft];   // 短路
```

新增 Hit 必须打 `isAdditional: true`。

---

## 3. 目录与职责

```
src/
  domain/            纯类型
    damage.ts        DamageType, Hit, HitTag, zeroByType
    modifier.ts      Modifier / ModifierKey / TimeWindow / sumOf / productOf / activeAt
    build.ts         OperatorBuild, EquipmentInstance, CovenantState, SkillScheme
    scenario.ts      Phase, TickRate, RoundingPolicy, FormulaProfile, ScenarioProfile
    stats.ts         ResolvedStats（攻击方）
    target.ts        TargetState, TargetModifierDraft, UptimePolicy
    team.ts          TeamInput, TeamMember, coversSupportRange
    report.ts        PhaseMetrics, DpsReport（含 target 快照）
    index.ts

  data/              L0
    types.ts         表结构 TS 类型
    store.ts         索引、getStatFrameLoosely、getDeployPosition
    json/            生成物，勿手改

  time/              L1
    quantize.ts      applyRounding / snapIntervalSeconds / snapTimeSeconds
    clock.ts         createClock / phaseSpans / phaseWindows

  resolve/           L2
    fold.ts          fold() —— 四阶段属性管线（纯函数）
    pipeline.ts      collectModifiers()（含同类取最高归并）/ resolveStats()

  attack/builtin/operators/           首批干员专属模型：每个干员一个文件
    registry.ts                       short → 工厂注册表 + genericKitMechanics 兜底
    types.ts / helpers.ts              共享类型与小工具
  covenants/interpreter.ts            盟约 → Modifier / TargetDraft / perDamage
  data/kits.ts                      首批干员数据索引 / 配装枚举

  engine/            L4
    target.ts        buildTargetTimeline() / mitigate() / baseTargetState()
    aggregate.ts     maxWindowDamage / metricsOf
    evaluate.ts      calculateTeam() / calculate()
    battle.ts  共享队伍战斗时间轴（simulateTeamBattle）
    battle-report.ts  从实战与参考战斗生成报告

  index.ts           对外唯一入口

data/
  roster/            人工挑选的建模名单（不是 build-data 的输入）
    operators.txt          一行一个干员名，当前 76 人
    operators-by-role.txt  按「纯粹主C / 有辅助能力」粗分
```

---

## 4. 必须理解的几个概念

### 4.1 `Hit`

```ts
{ t, type, atkScale, flat?, isAdditional, tags, modelId }
```

`t` 已是量化后的相对秒数。所有攻击、DoT、附伤最终都是 `Hit`。

### 4.2 `Modifier` 的几个阶段

游戏内部公式：`最终 = F_t[ (A + D_p)(1 + D_t) + F_p ]`

| 阶段 | Key | 合并 | 说明 |
|---|---|---|---|
| `A×` 战斗属性乘算 | `atkBaseMult` / `defBaseMult` / `hpBaseMult` | 相乘，结果就近取整 | 先于 `D_t`；自持有养成 +10%、原型干员卫戍特质（691→1106） |
| `D_p` 直接加算 | `atkAdd` | 相加 | 乘区**之前**的固定值 |
| `D_t` 直接乘算 | `atkPct` | 默认相加（`FormulaProfile.atkBucket`） | 攻击力百分比（技能/盟约） |
| `F_p` 最终加算 | `atkFinalAdd` | 相加（同组取最高） | **鼓舞落在这里** |
| `F_t` 最终乘算 | — | 暂未使用 | |
| 伤害提升 | `damageMult` | 默认相乘（`FormulaProfile.damageBucket`） | 谢拉格、维多利亚 |
| 攻速 | `aspd` | 相加到 100 基准，再 clamp `[20,600]` | |

`atkBaseMult` 和 `atkPct` 是两个不同阶段：前者先乘基础白值并就近取整，后者再乘技能/盟约的百分比。暴躁铁皮就是 `691 × 1.6 = 1106`，开 S1 再 `× 2.6 = 2875.6`（面板显示 2876）。自持有养成 +10% 也走 `atkBaseMult`：基础 100、养成 +10%、战中 +50% → `110 × 1.5 = 165`，不是 160。

把 `atkPct` 和 `atkFinalAdd` 混为一谈会直接算错：前者在乘区内，后者在乘区外。
`Modifier.window` 支持限时加成；`resolveStats({ at })` 会按 `at` 过滤。

### 4.2b 「同类取最高」（`mergeModifiers`）

`Modifier` 有 `group` 与 `ratio` 两个字段。同 `group` 同 `key` 的条目只保留
`ratio` 最大的一条，**不是相加**。这是 PRTS 对「鼓舞 / 偷取 / 坚忍 / 精力充沛」
一类效果的统一规则。归并在 `collectModifiers()` 里做，`fold()` 保持纯加法。

### 4.3 `Scope` —— 支援作用域

`'self' | 'team' | 'ranged' | 'melee' | 'adjacent'`

- 除 `self` 外，**给予者不作用于自己**（Arknights 光环的常规语义）
- DPS 队伍结算下，`adjacent` 默认按理想全队覆盖，可用 `TeamMember.alliesInRange` 显式指定。位置仍用于吞噬等空间事件。
- `ranged` / `melee` 依据 `operators.json.position`（RANGED / MELEE）

### 4.4 `UptimePolicy` —— 覆盖率是一等公民

```ts
{ mode: 'always' } | { mode: 'never' } | { mode: 'fixed', fraction } | { mode: 'from-timeline' }
```

例：三坚守的 40% 脆弱需要敌人攻击坚守干员才触发，木桩目标下永不成立，
所以数据里写 `uptime: { mode: 'never' }`。**不要把它当 100% 覆盖来算持续 DPS。**

`buildTargetState()` 会把 `never` 丢弃、`fixed` 折算、`from-timeline` 按 100% 处理并写 note。

### 4.5 队伍支援

逐帧结算读取支援来源和覆盖窗口。鼓舞按给予者的属性和技能倍率冻结数值，写入 `atkFinalAdd` 等最终加算项。同组取倍率最高。吟游者无法接受鼓舞，所以鼓舞不会形成反馈环。`alliesInRange` 可限定覆盖的友方位置。

### 4.6 取整规则（**不要在伤害链路上取整**）

游戏内部所有属性都是**定点数（FP，基数 2⁻³²）**，整条「属性 → 伤害 → HP」链路
**保留小数**。《数值范围》明确列出每个属性的上下限均为定点数。

只有两处真的取整：

| 位置 | 规则 | 依据 |
|---|---|---|
| **符文/属性加成后的属性值** | **就近取整 = 四舍六入五成双（.NET `MidpointRounding.ToEven`）** | PRTS《就近取整》 |
| **显示层**（红字伤害、面板数字） | 就近取整，**明确不影响实际数值** | PRTS《作战机制》 |
| 坐标/格子判定 | round（ToEven） | PRTS《作战机制》 |

PRTS《就近取整》的实例：`350 × 1.23 = 430.5 → 430`、`50 × 1.23 = 61.5 → 62`。

实现位置：`resolve/fold.ts` 只对 `atkBaseMult` / `defBaseMult` / `hpBaseMult` 乘完后的基础值调用 `roundHalfToEven()`；没有这类乘算时不取整，保持原有小数链路。暴躁铁皮的 `691 × 1.6 = 1105.6 → 1106`、以及自持有养成 `100 × 1.1 = 110` 都是这一步。

**伤害链路一律不取整**（有原文实例佐证）：
- 最终伤害 `109839.61477566` → 显示 `109840`，实际值仍是小数
- 谜图单次伤害 `0.4224` → 显示 0，但仍是非零伤害
- `max(5%, 基础 - 防御)`、法术 `基础 × (100-抗)/100`、伤害提升乘区、脆弱乘算 —— 全都不取整

**鼓舞的 `F_p` 本身没有取整记载**（`fetchBaseValueFromSourceEntity` 重写表只写 `×`），
所以保留小数，不要 floor。

**唯一未记载的是「攻击间隔 → 帧」的取整方向，但已用实测校准为 `round`。**
判据是一次能区分 round 与 ceil 的样本：满攻速干员（基础间隔 1.6s、攻速 600）

| 环境 | 理论帧数 | round | ceil | 实测 |
|---|---|---|---|---|
| 常规 30fps | 1.6/6×30 = 8.000 | 8 | 8 | **8** |
| 卫戍 Boss 20fps | 1.6/6×20 = 5.333 | **5** | 6 | **5** |

20fps 那一行的小数部分只有 round 才会掉到 5，所以 `DEFAULT_ROUNDING.interval = 'round'`。
（`tests/quantize.test.ts` 有对应用例锁死。）

⚠️ 注意取整方向的**方向性影响**：20fps 下 5 帧 = 4 次/秒、6 帧 = 3.33 次/秒，**差 20%**。
所有高攻速干员在 Boss 轮都会因此掉速，卫戍 Boss 轮的 DPS 不能直接沿用常规模板。

⚠️ 两个实现陷阱：
1. **不要用 `Math.round` 冒充「就近取整」**。JS 的 `Math.round(6.5) === 7`（向 +∞），
   .NET 的 ToEven 要求 `6.5 → 6`。   `src/time/quantize.ts` 的 `roundHalfToEven()` 已实现：
   ```ts
   export const roundHalfToEven = (x: number): number => {
     const f = Math.floor(x), d = x - f;
     if (d > 0.5) return f + 1;
     if (d < 0.5) return f;
     return f % 2 === 0 ? f : f + 1;
   };
   ```
2. **不要给 `fold()` / `mitigate()` 的其他阶段加 `Math.floor`**。社区实现
   （`CastleYu/ArknightsCalculator`）全程 `double`，只在 UI 层 `Math.round` 显示；
   除了 `atkBaseMult` / `defBaseMult` / `hpBaseMult` 这三处战前乘算，引擎其余阶段取整会系统性偏离游戏值。

### 4.7 目标是有状态的：`TargetTimeline`

`TargetState` 不是常量。目标的防御/法抗会被 debuff 改变，而且**带窗口**：

| 来源 | 效果 | 形态 |
|---|---|---|
| 三坚守（3 人） | 脆弱 40% | 条件型，默认 `uptime: never` |
| 灼燃损伤爆发 | 10 秒内法抗 -20（直接加算） | **时间窗** |
| 侵蚀损伤爆发 | 永久防御 -100（直接加算，可无限叠加） | 永久，多次叠加 |
| 冻结 | 敌方被冻结时法抗 -15（直接加算） | 状态型 |
| 电流维式重锤 | 对**麻痹**目标无视 30% 防御/法抗 | **条件型攻击方效果** |

所以用 `buildTargetTimeline(base, drafts)`：

```ts
const tl = buildTargetTimeline(scenario.target, [
  ...debuffDrafts,        // 数值类，带 start/end 窗口
], flagDrafts);           // 状态类（paralyzed / frozen / cold / ...）

tl.at(15).res            // 该时刻的法抗
tl.at(15).fragility      // { physical, arts, true, element }
tl.at(15).flags          // Set<TargetFlag>
```

- 同类脆弱按 `k` 取最高，通用与物理或法术脆弱按倍率相乘。快照保留各伤害类型的等效百分比。
- 攻击方用 `ctx.targetAt(t)` 查询
- `Modifier.condition` 是**条件型攻击方加成**的出口，例如
  `{ k: 'ignoreDefPct', v: 30, condition: 'target-paralyzed' }`；
  `collectModifiers()` 会按该时刻的目标状态过滤

**元素损伤累积本身还没建模**（每帧累加 → 满 1000 爆发 → 冷却）。
现在的做法是把它当成外部输入：用 `uptime` / `start` / `end` 描述爆发覆盖率，
不要让引擎假设计算过元素累积。

### 4.8 目标建模（`TargetProfile`）

靶子只有一个入口：`TargetProfile`。

```ts
{
  def, res, elementRes,
  hp,            // 本地血量
  hpPooled?,     // 多人 Boss 的全队血量；缺省 = 单人
  hpRatioBasis?, // 'local'(默认) | 'pooled'
  size?, presetId?
}
```

**血量是特殊的。** 多人 Boss 每个客户端只看得到自己那一份血量，
而 PRTS 关于血量口径只写了这一句：

> 进入最终领袖轮时，所有玩家剩余的**目标生命值将合并**。
> 计时结束后战斗仍然会继续，每超时 1 秒扣 1 目标生命值。

注意这句说的是**玩家的目标生命值**，不是 Boss 血量。所以：

- Boss 的「按血量百分比」判定口径**没有文档**，只能估算
- 默认 `hpRatioBasis: 'local'`（按本地血量，这也是使用者的口径）
- `hpPooled` 与 `hp` 不一致时，`TargetState.hp.ambiguous === true`，
  **`calculate()` 必须把它写进 warnings**，不允许静默给一个精确数字

配套工具：

```ts
hpForRatio(target)          // 按 ratioBasis 取基准血量
hpRatioPercent(target, hp)  // 剩余血量百分比
hasHpAmbiguity(target)      // 本地 ≠ 全队
```

木桩预设放在 `src/data/json/targets.json`，用 `store.requireTargetProfile(id)` 读取。
卫戍普通与隐秘核心领袖由 `resolveBoss({ bossId, modeId })` 解析成同一套 `TargetProfile`。
多人难度使用活动表配置的该档领袖生命。资料来源、更新方式与模型边界见[领袖配置](docs/client-mechanics.md#领袖配置)。

### 4.10 等阶 → (等级 / 技能等级 / 模组) 映射

PRTS《卫戍协议·规程 · 模拟配置》原文表：

| 等阶 | 初始（普通） | 精锐（金色） |
|---|---|---|
| Ⅰ | **E1** Lv.55 / Rank4 / 无模组 | **E2** Lv.50 / Rank7 / **Stg.1** |
| Ⅱ | **E1** Lv.60 / Rank4 / 无模组 | **E2** Lv.55 / Rank7 / **Stg.1** |
| Ⅲ | E2 Lv.1 / Rank4 / 无模组 | E2 Lv.60 / Rank7 / **Stg.1** |
| Ⅳ | E2 Lv.1 / Rank4 / 无模组 | E2 Lv.60 / Rank7 / **Stg.1** |
| Ⅴ | E2 Lv.1 / Rank4 / 无模组 | E2 Lv.60 / Rank7 / **Stg.1** |
| Ⅵ | E2 Lv.1 / Rank4 / 无模组 | E2 Lv.60 / Rank7 / **Stg.3** |

※ 所有干员信赖值均为 0%。
※ **精锐永远带模组**（Ⅰ~Ⅴ = Stg.1，Ⅵ = Stg.3）；普通状态永远无模组。
※ **Ⅰ、Ⅱ 阶的初始状态是 E1**，不是 E2 —— 用 E2 面板会高估。
※ **原型干员（如 `char_618_acrbot` 暴躁铁皮）不可获得**，`ownCultivation: 'none'` 是统一开关（`none` = 0，`level60` = +10%）。自持有养成和卫戍战前符文一样走 `char_attribute_mul`：先乘白值并就近取整，再让战中 `atkPct` 乘上去。基础 100、养成 +10%、战中 +50% 得 `110 × 1.5 = 165`，不是 160。普通形态面板保持原始白值（暴躁铁皮 = 691 攻击）。

### 4.11 技能与模组变体

`kitLoadout()` 解析配装的技能、Rank 和模组阶段，再把数据交给干员工厂。伤害明细按命中的 `modelId` 汇总。普通、精锐及不同技能或模组的默认来源 ID 由配装生成，天赋、附伤和周期伤害可以提供独立来源 ID。

### 4.12 度量口径的不变性（硬约束）

`report.metrics` 区分理论周期与实战统计。

| 字段 | 依赖观测窗口 | 用途 |
|---|---|---|
| `activeDps` | 否 | 技能内强度 |
| `cycleDps` | 否 | 理论周期平均，计入充能期伤害 |
| `steadyDps` | 是 | 实战总伤害除以交战时长 |
| `battleDps` | 是 | 实战总伤害除以完整相位时长，供引擎接口使用 |
| `overall.peakBurst` | 是（`peakWindow`） | 爆发 |

- `overall.sustained` 已 `@deprecated`，语义等于 `battleDps`。
- `period` 从参考战斗的施放时刻推导。
- 攻击方属性按**命中时刻**求值。伤害按结算后的类型归类，同一命中的期望分支仍计作一次命中。
- 新增 metric 前必须回答「它依赖窗口吗」。依赖就不要放进比较字段。
- `report.byModel` 是伤害来源拆分：按 `Hit.modelId` 汇总 `hits / damage / share`（`share = damage / totalDamage`）。UI 的「伤害来源」表直接用它，按总伤降序展示普通攻击、技能、盟约附伤、装备触发等来源。
- 修改汇总逻辑时运行 `tests/metrics.test.ts`。

来自 PRTS《卫戍协议/帮助v2 · 作战时长》，**不要再手写 `wave 100s + boss 150s`**：

```ts
ROUND_DURATIONS // [45,45,55,55,55,70,85,85,120]
phasesFromRounds(9) // → 8 个 wave(30fps) + 1 个 boss(120s, 20fps)
```

补充事实：

- 标准模拟共 **9 回合**，第 9 回合即**领袖轮**
- 局内倒计时包含开局部署，显示值比表里多约 **4~5 秒**
- 领袖轮**超时后战斗继续**，每超时 1 秒扣 1 目标生命值 → boss 时长是**软上限**


---

## 5. 运行

```bash
npm test                # 引擎测试
npm run typecheck       # src（无 node 类型）+ tests（有 node 类型）
npm run build:data -- --tables data/raw  # 重新生成 src/data/json
node scripts/demo.mjs   # 端到端演示（含支援链）
npm run --prefix ui-next dev    # 前端工作台
npm run --prefix ui-next build  # 生产前端构建
```

> 引擎脚本和测试使用 Node 24 直接运行 `.ts`（type stripping）。前端生产构建由 Vite 完成。

`tsconfig.json` 只包含 `src`（`types: []`，保证 src 不会误用 Node API）。
`tests/tsconfig.json` 才引入 `@types/node`。

---

## 6. 数据管线

`scripts/build-data.mjs` 从原始档案生成 10 张表（首批干员数据由 `kits-data.mjs` 组装）：

| 输入 | 用途 |
|---|---|
| `activity_table.json` → `autoChessData` | 盟约 27、装备 61（干员专属）、模式常量、敌方缩放系数、商店/棋子配置 |
| `character_table.json` | 干员面板 894 帧、`profession`、`position`、`rarity` |
| `skill_table.json` | 技能 Rank4/Rank7 数值（含首批干员的 S1/S2/S3） |
| `battle_equip_table.json` | 模组面板 `attributeBlackboard` |
| `uniequip_table.json` | 模组名称 / 类型 |
| `assets/operators/pack/meta.json` | 156 人名单与别名 |
| `assets/equipment/*.png` 文件名 | 68 件通用装备名 |

```bash
npm run build:data -- --tables data/raw
```

`--tables` 指向原始 JSON 目录。`--activity`、`--chars`、`--skills`、`--battle-equip` 和 `--modules` 可分别覆盖输入文件。

生成物（`src/data/json/*.json`）**要提交**，约 280 KB。

### 6.1 干员轮替、CV 与分享链接

- 干员增减同时更新 `assets/operators/index.json`、头像包和引擎数据。新干员的职业、面板帧、Rank 4／7 技能和模组从客户端档案生成。轮替干员在 `operators.json` 标记 `rotatedOut`，从本季名单、`membership.json` 和 CV 参考包移除。保留按 ID 读取的干员、面板、技能与配装，旧编队仍可计算。重新入池时将干员加回头像名单，重建会移除轮替标记。
- 归属同步到 `membership.json` 和 `operator-kits.json` 的 `bonds`。运行时优先读取后者。1.0.1 的 20 项归属以游戏内更新日志核对。新版活动表 `V3_1_1` 确认默认技能为镜匠 S2、截云 S1、诗怀雅 S1。FlatBuffers 省略的 `defaultSkillIndex` 默认值是 0，对应 S1。
- 基础、精二及皮肤参考图与对应的描述子行一起更新。基础包的 `entries[i].op` 指向 `meta.operators`，`entries[i].i` 同时指向缩略图格和描述子行。皮肤包按索引顺序对齐三者。复用未变条目的描述子，使用原图重铺 atlas，保持原有压缩设置。增减身份模板可以复用现有检测模型。
- 运行 `node scripts/build-share-tables.mjs` 追加干员和模组 ID。已发布的每个字典项永久保留原下标，包含本季轮替干员。更新后用发布前的分享令牌检查旧编队，再对新干员的编队做编解码往返验证。
- 用 `--out <目录>` 可先生成到临时目录。若要验证历史配装和轮替保护，先把当前 `src/data/json` 复制进去作为基线。拿到新版活动表前可对照日志做本季名单的定向更新，保留现有专项模型所依赖的手工维护字段。

---

## 7. 扩展配方

### 7.1 加一个干员机制

按 `.opencode/skills/operator-modeling/SKILL.md` 核实机制和数据来源。干员工厂在 `src/attack/builtin/operators/registry.ts` 注册，通过 `fire`、`cast`、`activeModifiers` 和 `traitModifiers` 表达战斗行为。通用模型使用生成的技能描述和配装数据。

### 7.2 加一个支援机制

常驻光环用 `auraModifiers`，常驻鼓舞可在 `battleStart` 登记，技能鼓舞在 `cast` 里登记。鼓舞以给予者当时的属性冻结数值，由引擎按适用对象和时间窗分发。

### 7.3 加一个目标减益

盟约走数据（`build-data.mjs` 的 `COVENANT_EFFECTS`）：

```js
{
  when: 'targetDebuff',
  if: { contributors: 3 },
  debuff: { k: 'fragility', value: 40, uptime: { mode: 'never' } },
  note: '需要敌人攻击坚守干员才触发',
}
```

干员造成的目标减益使用 `BattleActions.debuff()`，由引擎管理目标和结束时间。

### 7.4 改公式假设

只改 `ScenarioProfile.formula` / `.rounding`。**不要**在模型里写死乘区或帧率。

---

## 8. 编码约定

Type stripping 的硬限制：

- **import 必须带 `.ts` 扩展名**
- **类型导入必须 `import type`**（`verbatimModuleSyntax`）
- **不许 `enum` / `namespace` / 构造函数参数属性 / 装饰器**
- JSON 用 `import x from './x.json' with { type: 'json' }`
- `noUncheckedIndexedAccess: true`，数组下标返回 `T | undefined`

其它：

- 数值一律 SI 秒
- 对外函数写 JSDoc 说明「为什么」
- 新增行为先补测试（`tests/` 按模块命名）

---

## 9. 已知问题 / TODO

1. **7 个干员缺面板**：`Pith / Sharp / Stormeye / Touch / 郁金香 / 预备干员-术师 / 预备干员-重装`
   面板在 `char_patch_table.json`，需要给 `build-data.mjs` 加数据源。
2. ~~**`RoundingPolicy` 未校准**~~ —— 已校准：`interval = 'round'`（实测 30fps→8帧 / 20fps→5帧）。
   `duration` / `dot` 仍为 `ceil`，未校准。
3. **技能与 SP 循环**：专属和通用技能共用时间轴；未识别的技能行为会告警。
4. **专属效果**：`needsModel: true` 的盟约和装备仍会在 `report.warnings` 说明未实现效果。
5. **实体行为**：影子装备、召唤物等模型未完整实现。
6. **`from-timeline` 覆盖率未实现**：按 100% 处理并告警。
7. **浊心斯卡蒂 S2 启动**：当前按常驻 60% 攻击力和防御力鼓舞估算。
8. **无反伤模型**：三坚守 `(850+10×层数)` 反伤尚未实现。

---

## 10. 边界：截图识别

`scripts/recognize_screenshot.py` 是独立的 Python 流程（YOLO 检测 + 头像 Top-K + OCR 融合），
**不参与 TS 引擎，也不被引擎依赖**。

- 不要把它 import 进 `src/`
- 截图识别资源的准备方式见 [README](README.md#截图识别)。
- 这套东西正在重构中，**不要在这个仓库里改动它**

---

## 11. Git

- 默认分支 `master`
- 提交信息：`<scope>: <做了什么>`，正文写「为什么」
- 只提交源码、测试、脚本、`src/data/json/*.json`、小体积索引
- 不提交依赖、构建产物、游戏图片、模型、数据集或截图。
