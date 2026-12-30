# 卫戍协议客户端机制与代码追踪

记录《卫戍协议·规程·序列Ⅰ》中已核实的攻击力、属性修饰和连击时序。配置用于确认效果的数值、目标和触发条件，客户端执行路径用于确认加算、乘算和取整发生在哪一步。计算器的实现入口见[引擎文档](engine.md)和[首批干员建模](operators.md)。

## 版本与证据

- 12 月 2 日正式赛程使用 `activity_table.json` 的 `activity.AUTOCHESS.act3autochess.V3_1_1`，客户端资源版本为 `26-11-27-15-08-30-14016618`。[卫戍特质数值与建模状态](operators.md#101-卫戍特质)
- 下文未标明 1.0.1 的赛季表取证沿用历史 `V3_1`。可从国服数据提交 `6f63c14e` 查阅。[历史国服活动表](https://github.com/Kengxxiao/ArknightsGameData/blob/6f63c14e/zh_CN/gamedata/excel/activity_table.json)
- 历史静态核查使用国服 PC 客户端，安装包资源清单为 `V079`，热更资源标识为 `26-11-13-06-34-18-84612175`。下面的 RVA 和预制件对象 ID 属于这次核查，换客户端版本后需要重新定位。
- `GameAssembly.dll` SHA-256 为 `CF7956BF88A61986859EF55C026D231713E2D12CF69FFD9A19779AB491CF76FF`，`global-metadata.dat` SHA-256 为 `E58FB854AE519BC22F7D8BC7AC83502425A51B896A907A3374F5215202F9CAA5`。

## 本地客户端复核

2026-12-12 核查的 PC 端 `GameAssembly.dll` SHA-256 为 `814B3BC4344CC46DF5D1E0B5817ACB41510F46D22E611C509688E9829E660C81`。本节地址均为此文件的 RVA。动作模板取自热更包 `buff_template_holder.a2bb13.ab`，全局 Buff 取自 `[uc]globalbuffs.685268.ab`。装备 ID 使用 12 月 2 日保存的活动表对齐。

| 核查项 | 客户端路径与计算器处理 |
|---|---|
| 战前符文 | `Rune.ApplyChangesToAttributesMul` 位于 `0xdaf350`，乘法回调位于 `0xdb42b0`。`AttributesData.WriteAttributesField` 在 `0x23756d0` 经 `FP.AsFloat` 调用 `0x23753a0`。整数分支 `0x2375636` 调用 `0x7310`，比较 0.5 后检查整数最低位。计算器将乘积转为单精度再做半数取偶。375 × 1.1 得 412，675 × 1.1 得 742。此处未模拟每一步 FP 乘法的低位误差。 |
| 伊比利亚 | `act3autochess_bond_eff_iberia[enemy][dot]` 事件 2 的 `CheckUnitAlive` 成功分支先执行 `AdvancedApplyDamage`（来源存活时进入 `CalculateDamageBySource` 读取实时 `Entity::get_atk`），再由 `AssignAttributeToBB` 把来源的实时 ATK 写入 `atk_cache`，`_useRawValue=false`。失败分支要求缓存大于 0，使用当前倍率和缓存执行 `NoSourceDamage`（`0x1163f90`）。缓存按来源和目标隔离。 |
| 阿戈尔 | 主模板事件 96 发放标记，`egir[eat_mark]` 事件 0 检查重复标记、卡片与 `eat_calculated`，读取原始攻击力。事件 32 执行固定流失。不同来源可分别标记同一目标，按发放顺序结算，每个目标首次被击倒后取消其未结算的标记。 |
| 伊比利亚骨刺刀 | `act3autochess_equip_acarm133_global_buff` 事件 21 为各追加段分别调用 `AdvancedApplyDamage`（`0x1152240`），目标为 `MODIFIER_TARGET`。引擎逐段重读目标。当前沿用干员回调、灼燃、装备段的先后次序，以 HP 归零为停止条件。客户端同帧死亡回调及不同 Buff 之间的完整优先级仍待实战核对。 |
| 终极维式重锤 | `eff_acarm155` 指向 `act1autochess_equip_acarm079_global_buff`。全局组件 `-425479324688964405` 的父 Buff 设置 `disableOverride=1`。模板 `act1autochess_acarm079_buff` 对五类锤各做两次检查。创建子 Buff 时排除自身，子 Buff 为默认覆盖、上限 1。计算攻击种类时包含自身，最后按 `hammer_cnt × atk_per_hammer` 加攻。据此每件终极锤独立加攻，同名继承效果只计一次。重复配装的处理是由模板推导的计算器口径。 |

自定义附伤和禁止自动合成属于计算器输入规则。见[引擎说明](engine.md#独立命中与伤害顺序)。

## 攻击力的结算顺序

战前符文 `char_attribute_mul` 先将倍数乘到角色的基础属性上，并把结果写回 `AttributesData`。攻击力、防御力、生命上限等整数型字段在写回时就近取整，恰好半数取偶。暴躁铁皮普通档的攻击力示例是 `691 × 1.6 → 1106`，后续战中百分比以 `1106` 为基础。

战中 `Attributes::_CalculateAttributeValue` 读取已生效的修饰，依次做以下运算。公式中的百分比使用小数，例如 `0.30` 表示加 30%。

```text
raw = 战前处理后的基础属性
value = ((raw + sum(ADDITION)) × max(0, 1 + sum(MULTIPLIER))
         + sum(FINAL_ADDITION)) × product(FINAL_SCALER)
result = clamp(value, 属性下限, 属性上限)
```

| 客户端字段 | 合并方式 | 本项目的攻击力表示 |
| --- | --- | --- |
| `char_attribute_mul` | 战前乘到基础属性并写回 | `atkBaseMult` |
| `ADDITION` | 先加固定值 | `atkAdd` |
| `MULTIPLIER` | 同组百分比求和，例如 `+30% +50%` 得 `×1.80` | `atkPct` |
| `FINAL_ADDITION` | 百分比结算后加固定值 | `atkFinalAdd` |
| `FINAL_SCALER` | 对最终属性逐项相乘 | 客户端通用属性项，具体效果需核对落点 |

客户端用定点数进行这些运算。`Attributes::GetValueRoundToInt` 是另一个整数读取入口，只有调用该入口的路径才适用这一层取整。面板属性、单次攻击倍率、伤害结算和显示数字各有自己的读取或处理路径。[计算器属性归并](../src/resolve/fold.ts)

## 已核实的序列Ⅰ效果

| 效果 | 配置和执行路径 | 结算 |
| --- | --- | --- |
| 炎盟约加攻 | `bondeffect_yan_2` → `act3autochess_bond_eff_yan` | `23% + 0.9% × 炎层数` 写入 `ATK / MULTIPLIER`。此项只涵盖加攻。 |
| 乌萨斯呼吸器 | `eff_acarm138` / `eff_acgarm138` → `act3autochess_equip_acarm138_global_buff` | 普通和金色的 `atk_cell` 为 0.20 / 0.30。初始化和重新登场的攻击力修改都写入 `ATK / MULTIPLIER`，叠层分支取 `atk_cell × layer`。 |
| 佣兵名牌 | `eff_acarm141` / `eff_acgarm141` → `act3autochess_equip_acarm141_global_buff` | Buff 初始化时读取持有者所属玩家已激活的盟约数，最多计 8 个。普通每个加 6%，金色每个加 12%，攻击力与生命上限各写入自己的 `MULTIPLIER`。 |
| 暴躁铁皮卫戍特质 | `char_618_acrbot` → `garrison_195_a/b` → `char_attribute_mul` | 基础攻击力和生命上限普通乘 1.6、精锐乘 2.2，再写回取整。 |
| 艾雅法拉卫戍特质 | `char_180_amgoat` → `garrison_09_a/b` → `act1autochess_gar_eff_attrByBond` | 合计莱塔尼亚与奥术层数。普通除以 2、精锐除以 1，再向下取整。每个整档加 1% 攻击力和每秒 0.02 自然技力，分别对应 `ATK / MULTIPLIER` 和 `SP_RECOVERY_PER_SEC / ADDITION`。 |
| 艾雅法拉天赋「炎息」 | `charpack/char_180_amgoat.ab` → `amgoat_t_1` | 干员预制件的加攻也写入 `ATK / MULTIPLIER`。卫戍特质、天赋与主动技能使用各自的配置入口。 |
| 盟约·辅助干员卫戍特质 | `char_616_pithst` → `garrison_149_a/b` → `char_attribute_mul` | 基础攻击力和生命上限普通乘 1.2、精锐乘 1.4。它是调和隐藏棋子，Pith 的「优等生」在第 1 回合发放。 |
| 自持有养成 | `cultivateEffectList` → `aceffect_char_1` 至 `aceffect_char_4` → `char_attribute_mul` | 国服配置的攻击力倍率依次为 1、1.05、1.1、1.1。项目当前使用固定精二 60 级档的三个 `BaseMult`，原型干员可用 `ownCultivation: 'none'` 跳过。 |
| 阿戈尔加攻节点 | `bondeffect_egir` → `act1autochess_bond_eff_egir` | 已核实 `egir_bond_atk` 写入 `ATK / FINAL_ADDITION`。 |
| 逻各斯天赋「语汇演化」 | `logos_t_1` → `EmitProjectileUseAbilitySelector` → `AdvancedApplyDamage` | 额外法术段的 `_attackType` 为 `NORMAL`，命中时可以在天赋实际打中的目标上触发奥术。 |
| 逻各斯 Δ 模组「语汇演化」 | `logos_e_002_t_1` → `AdvancedApplyDamage` | 凋亡爆发期间的元素伤害段也标为 `NORMAL`，直接扣除生命值，可以额外触发一次奥术。当前计算器给该段设了 `additional: true`，因此漏算这次触发。 |
| 逻各斯天赋「剜魂具辞」 | `logos_t_2[core]` → `ON_BEING_CALCULATE_DAMAGE` → `AtkAdditionUpBeforeCalcDamage` | 法术伤害加值并入当前法术段，在法抗结算前生效，无独立的奥术触发。 |
| 奥术附伤 | `V3_1_1.effectBuffInfoDataDict.bondeffect_arcane` → `act3autochess_bond_eff_arcane` → `ON_AFTER_OUTPUT_DAMAGE`（21）→ `AdvancedApplyDamage` | 单段倍率 `0.2 + 0.004 × 层数`，无取整。节点在来源存活且未使用缓存攻击力时进入 `CalculateDamageBySource`，取实时攻击力。跳过取消的伤害与 `ADDITION`。生成的附伤也是 `ADDITION`，无法连续触发。 |
| 三人奥术减法抗 | `act3autochess_bond_eff_arcane_power[enemy]` → `CalculateBlackboardValueViaParams` → `AttributeModifierWithBB` | 上限为 `min(100, 30 + 0.05 × 层数)` 点。客户端保留小数，668 层可减至上限 63.4 点。 |
| 圣聆初雪 Y 模组 | `battle_equip_table.uniequip_002_sbell2` → `sbell2_e_002_trait[interval]` | `ON_OUTPUT_DAMAGE`（11）的 `DamageScale` 按范围内敌人数乘算最终伤害，每名 3%，上限 5 名。模型固定按单 Boss 乘 1.03。 |
| 圣聆初雪积雪 | `sbell2_t1[s2_dot]`／`sbell2_t1[enemy_enter]` → `AdvancedApplyDamage` | 两条路径均走 `CalculateDamageBySource`，取 `Entity::get_atk`。S2 周期段为 `BUFF`，入雪段为 `NORMAL`。模型保留 S2 周期段。 |
| 初雪「虚弱化」 | `charpack/char_174_slbell.ab` 的 `slbell_t_1` → `weak[aura]` → `weak[inf]` | `FilterByTargetHpRatio` 用严格小于。精二 0 潜的 `hp_ratio` 为 0.4，`damage_scale` 为 1.30。模型在命中前检查。坚守的 `weak[limit]` 也使用 `overrideKey: weak[bonus]`，按 `damage_scale` 取较高值。 |
| 初雪两个技能 | `[uc]skills.ab` 的 `slbell_s_1[aura]` 和 `slbell_s_2` | S1 对敌方攻速写 `ADDITION`。S2 分别对敌人的防御和法抗写 `FINAL_SCALER`。两技能的攻击模式都保留 100% 攻击力法伤。 |
| 弱点伤害（形意洞照） | `charpack/char_1050_chen3.ab` 对象 `3596095358020829763` 的 `_buffs[1]` = `common_weak_damage` → `buff_template_holder.ab` 的 `common_weak_damage_buff` `event 14` | `CheckContainsBuff(common_weak_damage_flag)` 命中则 `AssignBuffBlackboardFromOthers` 取目标的 `weak_damage_type`；否则自身 `weak_damage_type` 1→`PHYSICAL`、2→`MAGICAL`，最后由 `WeakDamage` 节点比较理论物理/法术取高。`ModifyDamageType` 改写的是本次伤害类型，所以**减伤、脆弱、弱点都必须用改完的类型**；本项目由 `settleDamage()` 把选完的类型写回 `byType`。 |
| 剑气（S3） | `prefabs/[uc]projectiles.ab` 对象 `-7184035833769410664` 的 `_actions` = `DamageViaCurHpRatio`：`_damageType: MAGICAL`、`_attackType: NORMAL`、`_triggerOnCalculateDamage: true`、`_damageNoLessThanValueBasedOnSourceAtk: true`、`_atkScaleKey: projectile_min_atk_scale`、`_modifierKey: chen3_s3_projectile` | `Execute`（`RVA 0x10ff960`）先取 `GetFpOrDefault(bb, "hp_ratio")` × `Entity::get_hp()`（`0x10ffacd`），`[rsi+0x31]` 分支再取 `Entity::get_atk()` × `projectile_min_atk_scale`（`0x10ffb9e`），最后由 `TSMath::Max`（`0x10ffbd2`）取大。取大发生在防御/法抗/脆弱之前，因此百分比项与攻击力保底项都能参与弱点转换，最终伤害可以低于基值。**读本地实体 HP，不是服务器全队血量。** |
| 火陈 S2 斩击与落地 | `[uc]skills.ab/3661834811810551242` → `chen3_s2[time_bb]` → `MultiMeleeAttack::CheckAnotherSpell`（RVA `0xf53400`） | 黑板 `times=10` 读入后减 1 作为追加段数，`_triggerDelta=0.4`。再部署加载 `chen3_s2[respawn_buff]` 和 `chen3_s2[ban_sp]`，前者加攻，后者清技力并挂随父 Buff 一同结束的 `SP_RECOVER_STOPPED`，父 Buff 取技能表的 6 秒。`Chen3S2CastSkill::get_isAffecting`（RVA `0x9aff20`）在斩击和落地强化期间均判定为技能生效。 |

| 雪猎「裂云一击」 | `charpack/char_4211_snhunt.ab` 天赋能力 `-8963850864112082827` → `EmitProjectile("projectile_chr_snhunt_animal", _cacheAtkToActions: true)` → `AdvancedApplyDamage` | `_damageType: PHYSICAL`、`_atkScaleVar: atk_scale`、`_baseOnHostAtk: false`、`_attackType: NORMAL`（可触发奥术附伤）、`_forceUseProjectileCachedAtk: false`。原生 `AdvancedApplyDamage::Execute`（RVA `0x1152240`）仅在 `_baseOnHostAtk == true` 时调用 `Character::TryGetAtkAsHostBased`（RVA `0xac31f0`，供召唤物读取召唤者攻击力，仅在召唤者离场时回退 `Deck.Card`）；`_baseOnHostAtk == false` 且来源存活时直接进入 `BattleUtil::CalculateDamageBySource`（RVA `0xb6d5a0`）读取**实时局内攻击力 `Entity::get_atk()`**（吃全部加攻；发射后离场则读发射瞬间缓存的实时攻击力）。命中时 `snhunt_t[try_cold]` 挂 `cold` 秒寒冷。 |
| 雪猎 S2「风雪连弩」 | `skill_table.skchr_snhunt_2` 攻击能力 `9135489955668255858` → buff `snhunt_2[atk_up]` | `_additionalTimes: 1`（两连击）、`_triggerDelta: 0.18`；事件 73 对 `CheckEnemyIsStayStill`（或 `NONE,TRAP` 职业）成功时 `AtkScaleUp(atk_scale_2)`，失败时 `atk_scale_1`。 |
| 雪猎猎手特性 | `character_table.trait`（`atk_scale = 1.2`）+ 常态攻击 `_atkScaleKey: atk_scale` + `snhunt_tr_init/sub/add` | 普攻倍率 1.2；`cnt/max_cnt` 由特性 `value`（E2 = 8）初始化，`snhunt_tr_sub` 消耗、`snhunt_tr_add` 装填（装填间隔未在可读配置中，未建模）。 |

| 空弦天赋「兰登战术」 | `character_table.char_332_archet.talents` → 引擎 `auraSpInterval` 钩子 | 精二每 2.5 秒向【狙击】的攻击回复技能发放 1 点技力，各来源独立计时。X2／X3 的间隔为 2.3／2.2 秒，场上还有其他【狙击】时自身改为 2.0／1.8 秒。天赋 1（`sp=1`）与天赋 2「铁弦」（`sp=7`）在合并的 `talents` 对象里共用同一个键。 |
| 空弦三个技能 | `skill_table.skchr_archet_1/2/3` | S1：`nextAttack` 的 `atk_scale` + 周围最多 `show_max_target`(3) 个 `atk_scale_2`；S2：瞬发 `times`(5) 连击 `atk_scale`，`cnt` 充能（弹射减次未建模）；S3：20 秒 `atk`% + `attack@times`(3) 连击、每次 `attack@max_target`(2) 目标。 |
| 空弦 Y 模组攻速与部署技力 | `battle_equip_table.uniequip_002_archet` | `attributeBlackboard.attack_speed` 为 2／3／4，范围内有地面敌人时另加 8 攻速。Y2／Y3 的 `archet_e_t_2.sp` 为 5／9，部署时立即发放。 |

| 霍尔海雅普攻/S1/S3 | `charpack/char_4027_heyak.ab` 常态与技能攻击能力 | 全部 `_damageType: 2`(MAGICAL) / `_attackType: 1`(NORMAL)，可触发奥术。普攻 `_atkScaleKey: atk_scale`(1.0)；S1 额外弹 `_atkScaleKey: atk_scale`（200%/240%），`_waitForAttackEvent: 1` 在普攻之后追加（单目标命同体）；S3 `_atkScaleKey: atk_scale` / `_timeMode: 2`，实际伤害取 `attack@max_atk_scale`（350%/380%），攻击间隔 `base_attack_time` +1.4 秒。 |
| 霍尔海雅 S2 | 技能攻击组件 `-1999668066054632019` | `_additionalTimes: 8`，`_triggerDelta: 0.05`。每次攻击 9 连发，单发 `attack@atk_scale`（27%／35%），投射物 `projectile_chr_heyak_s2`。单目标模型按发射等待逐帧结算。 |
| 霍尔海雅模组 | `battle_equip_table.uniequip_002/003/004_heyak` | X／A 含 `magic_resist_penetrate_fixed = 10`。Y 普攻命中精英或领袖敌人时回复 1 点技力。Y2／Y3 对攻击范围内血量低于 50% 的敌人施加 10%／20% 法术脆弱。 |

| 塔露拉灼燃累积 | `charpack/char_4247_oxi.ab` 天赋 buff `oxi_t_1_burning_damage`，`event 21` | `FilterDamageModifer` 只放行 MAGICAL（`_source: BUFF_OWNER`、`_filterModifierCancelled`）；`ApplyElementDamageBasedOnDamageValue` 取**实际伤害值** × `ep_damage_ratio`。模型用 `ctx.attack` 返回的结算伤害累积，不是攻击力×倍率。 |
| 塔露拉怒火 | buff `oxi_t_1_arcane_stack`，`event 11` | damage mask 为 MAGICAL 或 ELEMENT（`_isAnd: false`）→ 只加法术/元素；引擎用类型化 `damageMultByType` 实现，物理附伤不吃。 |
| 塔露拉我即火焰 | `oxi_t_2_fire_break_detector`（`event 81`）→ `oxi_t_2_trail` | 爆发后创建 lifeTime 5s 的 trail（triggerInterval 0.5），每次刷新 `oxi_fire_field_lease` 地块租约；单格足迹 3s、每 `field_interval` 0.3s 一次法术伤害，可被后续爆发刷新 → 约 8s。 |
| 塔露拉 S3 波次 | 技能预制件 `skchr_oxi_3` 的 `oxi_s_3_wave` 模板 | 普通 buff `triggerInterval 2.667`、`firstTriggerInterval 0`；过载 buff `triggerInterval 2.0`、`firstTriggerInterval 0`，由 `_startEvent 8` 触发。发射范围普通 5 行、过载最多 13 行，`_emitSingleTileLane: true`。同波次不同簇火命中同一目标时，后续命中乘 `same_wave_repeat_damage_scale 0.15`。单目标配装可分别填写两段的每波命中数。 |
| 塔露拉 S2 | `skill_table.skchr_oxi_2` | `skillType AUTO`、`maxChargeTime 5`、`initSp 18`；受击触发，反伤 `retaliate_atk_scale` 1.7/2.3，攻/防 +0.37/0.47 可叠 5 层。 |
| 塔露拉卫戍特质 | `activity_table` `garrisonDataDict.garrison_23_a/b` | `ex_bond_cnt` 2/4：乌萨斯击倒临时层数 4/6（普通）、6/8（精锐）。 |

| 强力击类技能的阻回 | `SP_RECOVER_STOPPED`（异常效果编号 1，PRTS「阻回」）+ 对应技能的动作时长 | 技能期间停止自然回技，并阻止非强制性技力增加。先查专属技能规则，例如[塔露拉 S1](#塔露拉-s1-阻回与攻速)固定 1.2 秒。缺少独立时长时，计算器的 `attackSkill` 默认以到下一次攻击的间隔近似。 |

| 瞬时技能的阻回 | `SP_RECOVER_STOPPED` + 技能预制件的 `_timeMode` / `_animKey` | 瞬发技能仍可能持有阻回。`_timeMode: 1`（FROM_ANIMATION）= 剪辑长度，不随攻速；`2`（FROM_ATTACK_SPEED）才随攻击间隔。配置没给时长时退回「≈实际攻击间隔」（凛御银灰 S1/S2）。判定流程见[瞬时技能阻回判定](#瞬时技能阻回判定)。 |
| 凛御银灰 S2 | `skill_table.skchr_svash2_2` | `AUTO`/手动、duration 0、maxChargeTime 2；`atk_scale` 2.6/3.2（R4/R7）、`max_target` 6、`cold` 4/5；物理，每个目标各结算一次。 |
| 凛御银灰 S3 | `skill_table.skchr_svash2_3` | duration 48；`bird_atk_scale` 1.4/1.7、`damage_scale_display` 0.2/0.25、`weak[limit]` 2。本体不普攻，丹增用本体攻击力/攻击间隔代打；脆弱由 `damage_scale_display` 给出（内部值 `damage_scale` 是 1.2/1.25，不要当倍率）。 |
| 凛御银灰模组 | `battle_equip_table.uniequip_002_svash2` | `attributeBlackboard.atk` 40/50/65；Stg.2/3 的 `addOrOverrideTalentDataBundle` 给天赋 1 追加 `atk` 0.07/0.10（+7%/+10%，未标注修饰器，模型按 `atkPct`）。 |
| 停顿（铃兰） | `character_table.char_358_lisa.trait`（`sluggish: 0.8`）+ 术语释义 | 停顿 = 移动速度 -80%（最终乘算、同名不叠加），**不是眩晕**。模型只把它作为目标标记 `stopped`，用于天赋脆弱的条件；Y 模组 `overrideTraitDataBundle` 改为 1.2。 |
| 铃兰天赋 2「画地为牢」 | `char_358_lisa` → `lisa_t_2` → 检测 `sluggish` → `CreateBuffById('weak[inf]')`；`character_table.talents` 的 `damage_scale` 为 1.20，Y 模组为 1.21/1.22 | 范围内被停顿的敌人获得 20/21/22% 通用脆弱，作用于物理、法术和真实伤害。引擎以 `TargetModifierDraft.requires: ['stopped']` 表达停顿条件。S3 的 `scale_delta_to_one` 1.4/1.7 乘在脆弱百分点上。 |
| 铃兰 S3 | `skill_table.skchr_lisa_3` | 停止攻击、范围扩大、范围内所有敌人被停顿；`scale_delta_to_one` 1.4/1.7、`attack@atk_to_hp_recovery_ratio` 0.09/0.11；无直接伤害。 |
| 铃兰天赋 1「技力光环·辅助」 | `buff_template_holder` `lisa_e_trait` → `lisa_e_trait[sp_recover]`（A 级） | `SP_RECOVERY_PER_SEC: ADDITION`，但 buff `overrideType: DEFAULT` / `maxStackCnt: 1` / `disableOverride: false` / `independentCharacterSource: false` → **多个铃兰只保留一份**。同干员 `lisa_e_heal` 是 `independentCharacterSource: true`（对照组）。引擎 `auraSpPerSecond` 在 `INCREASE_WITH_TIME` 分支按来源取**最大值**。 |
| 空弦兰登战术 | `buff_template_holder` `archet_e_004_t[sp+]` / `archet_t_1`（A 级） | `ModifySp` 每 `interval` 触发一次，`_spMask: INCREASE_WHEN_ATTACK` 筛选攻击回复技能。`disableOverride: true` 使多名空弦的光环共存，在各自周期到期时独立回技。 |

| 塞雷娅天赋 1 | `character_table.char_202_demkni.talents[0]`（B 级） | E2 0 潜 `{max_stack_cnt:5, interval:20, atk:0.05, def:0.04}`：每 20s 叠 1 层，最多 5 层，每层攻/防 +5%/+4%。模型按 atkPct 每层 +5%、首层 20s 起算（初始层数与乘区归属未逐字段核实）。（A 级未取：未解 charpack 的护服 buff 模板。） |
| 塞雷娅 S3 易伤（A 级） | `battle/prefabs/[uc]skills.ab`：ability `_buffs` = `{ buffKey: "demkni_s_3", templateKey: "damage_scale[mag]", attributes.attributeModifiers: [{attributeType:6(MAGICAL), formulaItem:3, loadFromBlackboard:1}], maxStackCnt:1 }`；模板 `damage_scale[mag]` 的节点 = `Torappu.Battle.Action.Nodes+DamageScale`（event 10 受击侧、`_damageMask:"MAGICAL"`、`_isOneMinus:false`、`_isStackable:false`） | 持续 16/22 秒，值取 `demkni_s_3.damage_scale` 的 1.3/1.4（全 10 级 `= 1 + fake.b`）。引擎在技能期间通过 `targetModifiers({active})` 施加目标侧 `artsDamageScale`，与通用及法术脆弱合成的倍率相乘。 |
| 塞雷娅模组 | `battle_equip_table.uniequip_002/003_demkni`（B 级） | 仅 `attributeBlackboard` 的 max_hp/atk/def，无 `addOrOverrideTalentDataBundle` / `overrideTraitDataBundle`。平属性由引擎 `frame` 加一次，模型对 DPS 无模组分叉 → 复用。 |

| Mon3tr 天赋 1 | `character_table.char_4179_monstr.talents[0]`（B 级） | E2 0 潜 `atk = 0.15`：**重构体周围**友方攻击 +15%（buff 属于重构体 token，不是 M3 本体）。不模拟站位，模型按全队（含自身）处理。 |
| Mon3tr 天赋 2 | `charpack/char_4179_monstr.ab` buff `monstr_t_2[atk_spd]`（A 级 buffKey）+ `character_table`（B 级数值） | E2 `attack_speed = 20`、`buff_duration = 10`：自身或重构体治疗时，目标及自身 +20 攻速、10s、不叠加（`无法叠加`）。不模拟站位，模型按全队 100% 覆盖。 |
| Mon3tr S2 | `skill_table.skchr_monstr_2` | duration 30、`talent_scale` 1.8/2.3；「第二天赋效果提升至 `talent_scale` 倍」→ 只放大战术协同攻速（20→36/46），不动天赋 1 攻击。技能本身无伤害。 |
| Mon3tr S3 | `skill_table.skchr_monstr_3`（B 级；描述明确「伤害类型变为真实」） | duration 25；`atk` 2.5/2.8 → 攻击力 +250%/280%（MULTIPLIER，模型按 `atkPct`）；`base_attack_time` −1.5（2.85→1.35）；`max_hp` +5000；`block_cnt` +2（1→3）；`attack@heal_scale` 0.5（攻击治疗自身）；`damage_per_second` 80 = **自身**每秒流失生命，不是伤害。 |
| Mon3tr 模组 | `battle_equip_table.uniequip_002_monstr`（B 级） | phase 仅 `attributeBlackboard` atk/def，`tokenAttributeBlackboard` 为空，无 talent/trait override → 零拐力，只抬高 S3 真伤。 |

| 丰川祥子天赋 2 攻速 | `charpack/char_4182_oblvns.ab` 的 AuraAbility（`_targetValidator` + `_buffs = oblvns_t_2[attack_speed]`） | 攻击范围内干员 `ATTACK_SPEED` / `ADDITION`（`loadFromBlackboard`），E2 = +12。走 `auraModifiers`；范围默认理想覆盖。 |
| 丰川祥子模组攻速 | `battle_equip_table.uniequip_002_oblvns` | `attributeBlackboard.attack_speed` = 5/6/7（引擎 `frame` 不处理，需模型注入）；`overrideTraitDataBundle`「攻击范围内存在 2 名及以上敌人时攻速 +12」由 `oblvns_e_002_tr[trigger]` 在 `enemy_cnt >= 2` 时创建属性 buff。 |
| 丰川祥子 Fever | `env_033_fever`（`AddFeverBySourceIfNotFull`）+ `oblvns_t_2[fever]` | PRTS：450 点满，任意 Ave Mujica 成员**手动开技能**后进入 20 秒 Fever，期间成员**持续开启技能、不耗技力**，且 20 秒计入技能时长；进入 Fever 前正在释放的持续类技能暂停计时。模型把 Fever 并入技能窗口（`skillExtend` +20 秒）。 |

`Entity::OnAppliedModifier` 在 `0x72803e` 将通过 `Modifier::get_isDamage` 的伤害转给来源方的 `OnAfterOutputDamage`。该判定接收 `ELEMENT` 类型的生命值伤害。元素损伤积累使用 `EP` 目标类型，走独立的 `ON_AFTER_OUTPUT_ELEMENT_DAMAGE`（83）。逻各斯 Δ 模组的额外元素段走前一条路径。这里的结论来自客户端静态路径。[计算器的 Δ 模组分段](../src/attack/builtin/operators/logos.ts#L68)

逻各斯额外段按期望结算：客户端 `logos_t_1` 的触发事件是 `ON_HIT_OBJECT`，所以**每个被命中的目标各判定一次** `prob=0.4`。天赋基础档 `emit_count=1`，单目标命中期望额外 0.4 段；Y 模组 `emit_count=2`，每次成功判定打 2 个随机目标，单目标命中期望 0.8 段。一次技能命中 N 个目标时，N 次判定合计期望 N×0.8 段（3 目标 = 2.4 段），不是把 N 个敌人合并成一次 0.4。额外段每个候选目标分到 `0.4 × emit_count / N`，N 为攻击范围内目标数；额外段触发的奥术附伤继承同一 `weight`，所以也按对应期望计，不是按 1 计。项目里额外段用独立 `modelId: talent:logos.extra`，奥术附伤仍是 `covenant:arcaneShip`。

335 条 `garrisonDataDict` 记录中，直接声明 `char_attribute_mul` 的四条对应铁皮和盟约·辅助干员的普通、精锐档。另在 465 条 `effectBuffInfoDataDict` 记录中查到四个自持有养成档直接使用同一角色符文。扫描涵盖直接声明。动态派生 Buff、动作节点和 Lua 热修要继续沿引用追踪。[序列Ⅰ策略记录](https://prts.wiki/w/盟约记录) · [项目导表入口](../scripts/build-data.mjs) · [养成加成入口](../src/resolve/pipeline.ts)

**当前项目状态**　佣兵名牌的普通/金色两档都已配置：普通每层 +6%、金色每层 +12%，8 层封顶；8 个激活盟约时分别为 48% / 96%。[装备定义](../scripts/build-data.mjs) · [装备档位查询](../src/data/store.ts)

## 六炎和阿戈尔

本节 A 级依据来自 V3_1_1 活动表与本地 Buff 模板。敌方元素爆发参数与多来源顺序另按 [PRTS 元素](https://prts.wiki/w/元素)和 [PRTS 盟约报告](https://prts.wiki/w/卫戍协议·规程/PRTS盟约记录/盟约报告)核对。

| 机制 | 依据及触发 | 实现与范围 |
| --- | --- | --- |
| 六炎随机损伤 | A，`bondeffect_yan_2`、`act3autochess_bond_eff_yan_power` 事件 21，排除取消和 ADDITION。`RandomSetter` 取整数 1 至 5，`ApplyElementDamage` 的比例 `ex_atk_scale_base=0.2` | 有效命中按来源当前攻击力的 20% 累积一种损伤。普通与精英阈值 1000，首领 2000。五条独立，先爆者占用全部冷却，恢复后各条重新开始。已按期望折算的命中沿用其正伤害权重。 |
| 六炎全场恢复 | A，敌方事件 2，`EP_BREAK_RECOVER_SPEED / MULTIPLIER` 的基础、每层和上限为 0.8、0.015、30 | 冷却除以 `1 + min(30, 0.8 + 0.015 × 炎层数)`。克莱门莎另给侵蚀速度加成。非炎来源和装备也共用目标状态。 |
| 对敌爆发 | PRTS 元素 ID 1 到 5 | 神经 6000 与麻痹标记，10 秒。侵蚀 5000 与永久减防 120，8 秒。灼燃 7000 与期间法抗减 20，10 秒。凋亡每跳 800，狂躁从 290 起每跳递增 130，均为 15 秒 15 跳，加速缩短跳间隔。木桩不模拟敌人主动攻击或麻痹消耗。 |
| 吞噬 | A，`act3autochess_bond_eff_egir[eat_mark]` 的 `AssignAttributeRawDataIntoBlackboard`、`ATK / FINAL_ADDITION` | 先读各目标含养成的基础攻击力，再逐标记扣 5000 生命。层数固定，未继承阻挡数。六人档只处理开场吞噬的前三次不同受益人击倒，按复活后沿用开场状态近似。 |

### 乌尔比安与深巡的卫戍特质复核

| 审计项 | 结论和 A 级依据 | 代码位置 | 验证 |
| --- | --- | --- | --- |
| 普通与精锐的层数分档、范围 | 采纳。活动表 `garrison_60/63` 对应 `142/144`，范围 `x-5`。普通每 20 层，精锐每 10 层，向下取整 | `operators/egir.ts`，由 `udflow.ts` 和 `ulpia.ts` 在部署时调用 | `tests/egir.test.ts` 用 119 层检查 5 档和 11 档，覆盖自身、正交格，排除斜角 |
| 属性与持续时间 | 采纳。`act3autochess_gar_effect_attrbybond_inrange` 每档攻速 1 或攻击力倍率 0.01，持续 30 秒 | `egirDeploymentBuff` 写入 `aspd` 或 `atkPct`，不产生独立伤害段 | 同上，核对 30 秒前后的普攻伤害比 |
| 同来源类型叠加与退场 | 采纳。派生 Buff 的 `disableOverride=true`、`_finishDerivedBuffIfParentFinish=false` | `battle-round.ts` 先发放部署增益，再结算吞噬 | 双深巡给同一队友加 20 攻速，普通深巡被击倒后保留已发放的 1 攻速 |

手算校验见 `tests/yan.test.ts`。普通目标首击就能爆发且下一帧前结束时，五条路径的伤害均值为 `(6000 + 5000 + 7000 + 0 + 0) / 5 = 3600`。对首领，攻击力 1028.16 的连续同元素命中需要 10 次，增加目标防御不改变这一结果。

## 克莱门莎与侵蚀

| 机制 | 客户端路径 | 结算 |
| --- | --- | --- |
| 克莱门莎 S2 前摇与放逐仓 | `chararts/char_4231_clemnt.ab/-3358088756750772323`、`[uc]skills.ab/4047353524678876865`、`[uc]projectiles.ab/9158542470471618771` 与 `-4062173745952660771` | `Skill_2_Begin` 和朝下版本在 7/30 秒触发 `OnAttack`，施加 16 秒的切换状态 Buff。仓体移速 2 格／秒，最大 3 格。仓体停止时 `clemnt_s2[emit_projectile]` 生成漩涡并移除缴械。 |
| 克莱门莎 S2 漩涡 | `clemnt_s2[damage]`、`[uc]projectiles.ab/8337644100188269536` | 漩涡寿命类型为无限，随技能清理，命中目标后等 1 秒触发。每跳先应用固定 `water_element`，再用 `physical_atk_scale` 和来源当前攻击力结算物理伤害。 |
| 克莱门莎 S2 落点后的首发普攻 | `chararts/char_4231_clemnt.ab/-3358088756750772323`、`AbilityStandard::UpdatePlaybackSpeed` | `Skill_2_Loop` 和朝下版本长 1.2 动画秒，`OnAttack` 位于 0.4 动画秒。按当前攻击间隔缩放，首发等三分之一攻击间隔。 |
| 克莱门莎 S3 轰炸 | `clemnt_s3[ep_break_listener]`、`clemnt_s3[rocket_damage]`、`[uc]projectiles.ab/-8964397022292288695` | 水元素爆发产生 1 秒标记，发射后等 1 秒开始每秒命中一次，共 3 波，每波依次结算 `s3_atk_scale` 物理和 `ep_damage_scale` 元素伤害。 |
| 元素抗性与损伤抵抗 | `BattleFormula::CalculateDamageInternal`（RVA `0x6858eb`）与 `CalculateElementDamage`（RVA `0x686636`） | 前者读取 `epDamageResistance` 计算元素伤害，后者读取 `epResistance` 计算元素条累积。 |

## 烛煌的灼燃、模组与弹道

| 来源 | 证据 | 结算 |
| --- | --- | --- |
| S1 落圈与周期伤害 | `[uc]skills.ab/5063277333753124571`、`skinpack/char_1040_blaze2.ab/4677335701989588851`、`blaze2_s_1`、`blaze2_s_1[aura]` | `Skill_1` 的攻击事件在第 14 帧，动作 38 帧。火圈记录当时的攻击力。周期节点为 `FixedValueDamage`，其 `_noSourceDamage = true`，后续节点读实际扣血再累积灼燃。 |
| S2 地块与主击 | `char_1040_blaze2.ab/-3195934114113625351` 与 `2718886294881788665`、`blaze2_s_2[on_tile]` | 主击倍率使用攻击模式黑板，根黑板的 `atk_scale = 0.35` 供地块伤害。地块有 1 秒触发间隔，`waitFirstTriggerInterval = false`。`AdvancedApplyDamage` 取实时攻击力，紧接着以实际扣血 ×0.3 累积。模型将速度 99 格／秒的主击弹道合入攻击事件。 |
| S3 弹药与落点 | `char_1040_blaze2.ab/-3061221568776543495` 与 `5926524619313734393`、`[uc]projectiles.ab/7869333400771666986` | 主击倍率使用 `common_atk_scale`，默认 1。弹道 `_delayToStart = 0.3` 后立即到点，额外元素伤害由目标身上的 `[additional_damage]` 先触发。弹药监听在事件 81 获得 2 发，补到容量为止。 |
| X2／X3 的加攻与熔点引爆 | `blaze2_e_002_t_2`、`blaze2_t_1`、`OnElementBreak`（RVA `0x74e080`）、`Buff::_ExtendRemainingTime`（RVA `0x6d94b0`） | 先跑事件 81 并施加 `ATK / MULTIPLIER`，再建立爆发状态并跑事件 69。熔点引爆使用实时面板，享受本次加攻和 X 模组的条件增伤。已存在的加攻状态沿 `EXTEND` 分支延时。 |
| X 伤害事件与 Y 条件回技 | `blaze2_e_002_tr[dmg_up]`、`blaze2_e_003_tr[check]`、`battle_equip_table` | X 在攻击方事件 11 按实际目标的元素爆发状态乘 1.10，未限制伤害类型。Y 监听目标元素爆发开始与结束，给自身 `SP_RECOVERY_PER_SEC / ADDITION = 0.2`，各档一致。 |

`AdvancedApplyDamage::Execute`（RVA `0x10f53a0`）在烛煌上述有来源、没有指定缓存的场合进入 `CalculateDamageBySource`（RVA `0xb3fff0`）。伤害采用 `Entity::get_atk` 的实时值，三处 `_attackType = NORMAL` 分别对应 S2 地块、S3 元素附段和熔点引爆。

## 荒芜拉普兰德的浮游单元

| 来源 | 客户端证据 | 结算 |
| --- | --- | --- |
| 本体与独立狼群 | `char_1038_whitw2.ab/1782122181183635773`、`8116426389566882109`、`-5894285726353424067`；`MultiFunnelHitBehaviour::DealHitTarget`（RVA `0xdc31a0`） | 本体走 `RangedAttack`，附属狼另走 `SetFunnelAtkScale`。倍率按能力实例保存，上次目标改变时回到首击。*常态*狼附加伤害，技能释放的狼为独立命中。常态狼的 `_delayAfterReached = 1`、`_delayTime = .5`；远程锁定狼 `_waitFirstPeriod = 0`，锁定即可起跳。 |
| 头狼与 X1 | `whitw2_t[extra_ability]`、`MultiFunnelTrait::UpdateMaxAtkScaleMultiplier`（RVA `0xff11b0`）、`battle_equip_table.uniequip_002_whitw2` | 把目标上限乘 1.10 后按 `ceil((cap - initial) / 0.15)` 重算可累计次数，X1 的 35% 首击仍可叠至 121%。 |
| S3 狼群与范围伤害 | `3575920668682846525`、`-661545081116982979`、`projectile_chr_whitw2_funnel_s3_1` 及 `_attach`、`whitw2_s3_t[slow_and_damage]` | 开技后由寿命 0.1 秒的触发 buff 发出狼群，先散开 1.3 秒。移动弹道的范围碰撞附着 1 秒间隔的伤害 buff，`waitFirstTriggerInterval = false`。锁定弹道仍独立调用基于当前攻击间隔的狼攻击。本体用 `projectile_chr_whitw2_s3` 另外发射。范围伤害采用 `AdvancedApplyDamage` 的实时攻击力路径，节点 `_attackType = NORMAL`。 |
| 阵营天赋与模块 | `char_1038_whitw2.ab/1516058703642198333`、`whitw2_e[attack_speed_up_after_skill]` | Deck selector 的 `filterTag = siracusa`。事件 33／80 在接收者首次用技时赋予永久 `ATTACK_SPEED / ADDITION`。卫戍授予使用另一条按盟约户口的路径 `garrison_79_b → garrison_145_a`。 |

## 医疗阿米娅

商店行 `chess_char_5_26_a` 的 `charId` 指向阿米娅本体，`tmplId` 指向 `char_1037_amiya3`。面板与天赋来自 `char_patch_table.patchChars`，技能档位来自 `skill_table.skchr_amiya3_1/2`。模组表也用 `tmplId` 区分形态，`battle_equip_table.uniequip_002_amiya3` 给出固定属性与特性、天赋各档改写。

| 复核项 | 客户端依据 | 模型与验证 |
| --- | --- | --- |
| 普攻和 S1 的伤害、治疗 | `char_1037_amiya3.ab` 中 `7223227860240500211` 和 `1384560687938274803` 使用 NORMAL 法伤与 `atk_scale=1`。模板 `amiya3_tr` 事件 21 以结算伤害乘 `scale`，选择器 `4867660826156140019` 选一人且允许自身。S1 的事件 14 通过 `amiya3_skill1` 选取范围内全体。 | 按命中记录伤害及理论治疗。S1 治疗覆盖沿用 `alliesInRange`。测试对账攻速、伤害、治疗和稳态 DPS。 |
| S2 叠攻、伤害类型与限开 | `[uc]skills.ab/3915156506434781326` 限制全局释放次数。`BuffToOwner` 对象 `-7983620827201683314` 在 `ON_CAST_START` 应用 `amiya3_s_2[atk_holder]`，再经 `atk_trigger` 添加 `ATK / MULTIPLIER`。`-3936013573671436146` 使用 NORMAL 法伤，等待 `Skill_2_Begin` 的攻击事件。角色对象 `8831638944291423731` 使用 NORMAL 真伤，选择器 `-5523266684462955021` 的 `_maxNum=2`。技能结束时由 `amiya3_s_2[passive]` 清除加攻。 | 先叠攻再结算法伤，后续双目标真伤。测试覆盖两种技能档、叠层上限、结束回落和每场限开一次。木桩按施法帧计入首击，敌方攻速与移速减益保留为报告提示。 |
| 天赋同源叠加 | 角色对象 `9076201804656543219` 的 `amiya3_t_1` 为生命上限乘算，`5341537068325864947` 和 `4996852043280287219` 的 `amiya3_t_1[s]` 为按生命上限比例恢复，均为 `maxStackCnt=1`、`independentCharacterSource=0`。 | 生命上限与战中恢复各按同源取最高。各模组档的面板和治疗对账覆盖两技能。 |
| 卫戍授予与额外层数 | `garrison_114_a/b` 经 `give_garrison_to_front` 授予 `garrison_235_a/b`。`_ParseGrantGarrison`（RVA `0xbb7ed0`）按坐标加朝向找接收者，`_GrantGarrisonToInst`（RVA `0xbb7a40`）将符文写入接收棋子。模板 `act3autochess_gar_effect_ex_bond_cnt` 写入 `extra_cnt=1/2`，`AddBondStackCount`（RVA `0xbe7e10`）只对正向增量相加。 | 战前授予，来源退场后继续生效。测试覆盖正面、反向、授予者退场以及来源叠层上限。 |

可用静态追踪脚本复核角色资源和模板，另查技能、模组及活动表获取档位参数。

```bash
python -X utf8 scripts/trace_operator.py char_1037_amiya3 --client-root $gameRoot --template 'amiya3_s_2[atk_holder]' --template act3autochess_gar_effect_ex_bond_cnt
```

## 冻河的触发型效果

用[静态追踪脚本](#0-生成静态追踪报告)检查 `char_4244_tocka`。角色预制件 SHA-256 以 `9c70e4e7` 开头，Buff 模板以 `f486df86` 开头。技能数值取 `skill_table` Rank 4／7，天赋取 `character_table` 精二零潜。

| 机制 | 客户端执行路径或配置 | 模型 |
| --- | --- | --- |
| 普攻、印痕物伤、三技能物伤 | 角色预制件对象 `8046621826683672278`、`2520460471528429270`、`-380270875119544618`，三者均为 `_damageType:1`、`_attackType:1`。印痕用 `projectile_chr_tocka_t2`，三技能带 `stun` | 普攻与印痕倍率 1.0，三技能倍率 1.75／1.90，均走正常物理伤害 |
| 一技能 | `[uc]skills.ab/-7208353409014538972` 使用 `_Filter_HpRatioAscCreatedTimeDesFirst`，来源自身可选。 `tocka_s1[trigger]` event 0 装填印痕，event 5 排除元素并产生屏障与晕眩 | 施加、过滤、晕眩、回技已实现。按友方等血量近似选人，屏障吸收未进入引擎 |
| 二技能 | `[uc]skills.ab/-8026923330093192562` 两级筛选，第二级允许自身，`_filterBuffSource:0`，按 `_Filter_CreatedTimeDes` 排序。 `tocka_s2[trigger]` events 2、33、80 消耗，`tocka_s2[auto_skill]` 用 `ATTACK_SPEED/ADDITION`，间隔 0.2 秒 | 将场上创建顺序映射为编队顺序，按技能就绪、开启及现有自动施法条件结算 |
| 三技能触发 | `tocka_s3[trigger_listener]`、`tocka_s3[trigger]`、`[uc]skills.ab/4307741335078991844`。 `0x51` 在 `FilterUtil` RVA `a2298f` 注册为 `_Filter_SpRatioDesCreatedTimeDesMaxSpNonZeroFirst` | 标记持有者在施法事件中获得加攻并触发转移。成功施加新标记才装填印痕 |
| 三技能加攻与回技 | `tocka_s3[bonus]` 使用 `ATK/MULTIPLIER`，每秒扣 `bonus_atk_dec_per_sec`，消费时清除同源旧加成。 `tocka_s3[skill_add_sp]` 每秒触发，检查来源技能生效且 `_spMask:ALL`、`_forceFlag:false` | 加攻走 `atkPct`，逐秒阶梯衰减。回技从新持有者获标起计时，受技力上限与阻回限制 |
| 夜的哑然 | `tocka_t1[sp_and_heal]` event 2 通过 `ModifySp` 和 `SelectHealTarget`。 `heal_core` 的 `AdvancedApplyHeal` 取来源攻击力 | 精二零潜每次消费回 2 技力。80% 治疗及其生命影响未计入 |
| 雪的印痕持续法伤 | 角色预制件直接引用 `tocka_mx_a[t2_dot]`。 `FixedValueDamage` 用 `cached_atk × 0.8`，类型 `MAGICAL / BUFF`。 `CalculateDamageByAtkWithSourceNoOnCalDmg` RVA `b3fb90` 略过源侧伤害事件，RVA `685ddf`、`685eb8` 保留法穿。 `OverrideGroup::_DoUpdateInternal` RVA `6e1030` 仅启用首个实例，`Buff::OnTick` RVA `6d54d0` 继续扣未启用实例的寿命 | 同源实例按施加顺序排队，保留快照与目标防御结算。20% 虚弱属于敌方减攻，当前没有对应的敌方伤害模拟 |
| 卫戍特质 | 1.0.1 `V3_1_1.garrisonDataDict` 中，`garrison_190_a/b` 对应乌萨斯，`garrison_246_a/b` 对应迅捷。两条均为 `act1autochess_gar_event_enemykilled_inrange`、`at_root:1`、每次 1／2 层，每场上限分别为 16／32 与 8／16。精二攻击范围为 `range_table.3-18` | 客户端按任意友方的击倒事件、目标根格与冻河朝向判定。计算器按开战输入结算。 |

`chararts/char_4244_tocka.ab` 骨骼对象 `-1601489033387964317` 的一、二技能剪辑长度为 35/30 秒、65/30 秒，攻击事件在 11/30 秒、24/30 秒。两技能使用 `FROM_ANIMATION`，`AbstractAnimatedAbility::DoAttach` RVA `f90640` 读取剪辑长度，常规攻速不会缩放这一时长。三技能 `PlayBeginAnimation` RVA `9bdbf0` 等完 24/30 秒再调 `DoStartSkill`，20 秒效果从后者起算。常态与三技能循环剪辑均为 63/30 秒，攻击事件分别在第 1、3 个资源帧。投射物速度为普攻、印痕及二技能 10 格/秒，三技能 6 格/秒。计算器用格心距离代替原版挂点坐标，无法取得坐标时飞行时间为 0。同帧的多人事件按编队顺序结算。

独立审查核对了选择器、技力、伤害和动画。处置与回归项如下。

| 审查项 | 处置 | 依据与验证 |
| --- | --- | --- |
| 二技能自选回退、同类效果排除、原生手动技能检查 | 已纳入 | `-8026923330093192562` 两级筛选与 `tocka_s2[auto_skill]`，测试覆盖全场选择、单人回退和手动开启。客户端完整异常与可开启条件按计算器已有场景能力近似 |
| 三技能转移、回技和加攻刷新 | 已纳入 | `tocka_s3[trigger]`、`[skill_add_sp]`、`[bonus]`，测试覆盖 1 SP 整秒回技、同技力比例优先级和逐秒衰减 |
| 固定法伤跳过攻击方伤害事件并保留穿透，同源周期依实例排队 | 已纳入 | `CalculateDamageByAtkWithSourceNoOnCalDmg`、`OverrideGroup::_DoUpdateInternal`。测试覆盖攻击力快照、重叠实例的跳伤、法穿与目标减抗、离场后跳伤和伤害拆账 |
| 阻回、开技时点与伤害间隔 | 已纳入 | 静态剪辑与技能状态机。测试以固定帧率核对阻回、落点、完整周期和 DPS。挂点与实战同帧顺序仍为近似 |
| 队友击倒和卫戍层数上限 | 已接入触发，迅捷上限待同步 | 测试覆盖范围内外、迅捷跨过 40 层以及普通／精锐共用上限。新版 `garrison_246_a/b` 为迅捷单列上限 |
| 友方生命、屏障与敌方虚弱 | 已记录边界 | `tocka_s1[shield]`、`tocka_t1[heal_core]` 与 `attr_down[atk]` 需要完整的友方生命和敌方伤害输入，见冻河模型警告 |

## 玛恩纳的蓄力、反伤与附伤

用[静态追踪脚本](#0-生成静态追踪报告)检查 `char_4064_mlynar` 的 `mlynar_s_3`、`mlynar_s_3[aura]` 和 `mlynar_e_002_tr` 模板。角色包 SHA-256 以 `33d3bfe3` 开头，Buff 模板以 `f486df86` 开头。

| 机制 | 客户端证据 | 模型和验证 |
| --- | --- | --- |
| 解放者与模组 | `mlynar_tr` 每 1 秒叠 `mlynar_tr_atk`。`AttributeModifierWithCertainBuffCount` RVA `10c5920` 按层数上限 40 折算到 `ATK/MULTIPLIER`。模组 `mlynar_e_002_tr` 根据 `init_atk:1` 写入初始蓄力。模组表另给固定攻击、生命和攻速 | 开场面板按各模组档手算，技能内冻结，技能结束按保留条件重算 |
| 游侠 | 包内对象 `7193546588219896099` 的 `critical_atkscale` 改写攻击倍率，`mlynar_t_1[multi]` 在 0.05 秒首检，此后每 0.2 秒用 `x-4` 统计 3×3 格内敌人数。B 级表提供模组各档倍率及减伤数值 | 验证各模组单目标倍率和含后方目标的三敌倍率。减伤依赖敌方伤害结算 |
| 无动于衷 | `charpack/1126647991853117731` 筛全场 `kazimierz`，`character_table.mainPower/subPower` 提供主／隐藏阵营。 `mlynar_t_2[inverse]` event 10 对敌方伤害来源生成 `PURE/NORMAL`，`InverseDamage::Execute` RVA `11029f0` 取实时 `Entity::get_atk`，调用 `CalculateDamageByAtkWithSourceNoOnCalDmg` | 15% 预计算真伤保留玛恩纳来源。测试覆盖实时蓄力、源侧乘区隔离、受击事件优先、隐藏阵营和离场 |
| 一二三技能时序 | 三个技能组件的 `_playSkillBeginAnim:1`。骨骼对象 `-1250593121726638697` 和 `7134682881540116318` 的三段 `Skill_N_Start` 均为 10/30 秒。S1/S3 循环时长 36 个资源帧，第 16 帧命中。S2 `DoubleAttack` 对象 `7735429415023866147` 等待两个动作事件，剪辑长度 48 帧，命中在第 8、17 帧。`_refreshInputTargetOnCheckSpell:0` 在 RVA `f5341c` 使第二段保留原目标 | 帧时钟按当时攻速调度，专项测试核对两次命中的时点。S3 按场地敌人触发，S1/S2 按技能范围敌人触发。[卫戍技能方案](https://prts.wiki/w/%E5%8D%AB%E6%88%8D%E5%8D%8F%E8%AE%AE/%E5%B8%AE%E5%8A%A9) |
| 二技能击倒、三技能衰减 | `mlynar_s_2` event 9 过滤 `DoubleAttack` 后设置保留标记。`mlynar_s_3` event 9 过滤 `BigAttack` 后累计，event 23 批量加 `per_kill_reduce:-0.1`。客户端初次结算 S3 蓄力至少取一层。 `AbilityStandard::ExecuteSpell` RVA `5fd4c1` 推入当前能力，`DamageViaAttr` RVA `10ff6cb` 同步重入伤判并保留能力，`FilterAbilityName` RVA `11ba3e6` 仍可识别自己的 `BigAttack` | 测试核对 S2 保留与清零，以及 S3 同一剑物伤或自带真伤击倒后，下一剑才衰减 |
| 三技能真伤 | `mlynar_s_3[aura]` 在目标 event 10 筛原生 `kazimierz` 的 `NORMAL/SPLASH`。 `DamageViaAttr::Execute` RVA `10ff360` 读取玛恩纳实时攻击，RVA `10ff5f8` 进入预计算路径，伤害标记为 `PURE/ADDITION` | 自身和队友普通命中、反伤均可触发，附伤不可递归。独立统计真伤 |
| 卫戍特质 | `garrison_71_a/b` 指向 `act2autochess_gar_eff_attrByBond_add_onstart`，event 0 读取部署时层数，使用 `ATK/MAX_HP: ADDITION` | 测试核对五层取整、先加基础再进百分比桶，以及 100 秒到期 |

独立审查已校正游侠首检、二段索敌、部署快照和预计算伤害乘区。缺坐标、主动取消、嘲讽、减伤以及多名玛恩纳光环仲裁的边界在干员说明与对应场景警告中列出。

## 艾丽妮、水灯心与浊心斯卡蒂

本轮从角色包、技能与 Buff 模板（A 级）及 B 级配置表（`character_table` / `skill_table` / `battle_equip_table`）交叉取证，三名干员均接入专属结算模型。

| 干员 / 机制 | 客户端证据 | 模型和验证 |
| --- | --- | --- |
| 艾丽妮 天赋与模组 | `irene_t_1` event 14 依次判 `LEVITATE` 与 `FLY_ONLY`，否则 `Dice(prob)` 挂 `DEF_PENETRATE/ADDITION`（event 21/1 移除）。`irene_t_2` 挂 `ATTACK_SPEED/ADDITION` 与 `ATK/MULTIPLIER`（Y 模 2/3 阶 +3%/+5%，场上有【海怪】敌人时翻倍）。`irene_e_trait[dmgup_holder]` event 11/33 用 `DamageScale` 独立乘技能伤害；`irene_e[kill_air_target]` 在 event 33 挂 core、event 9 判 `LEVITATE`/`FLY_ONLY` 击倒后于 event 20 延迟 `0.1s`（`irene_equip[add_sp][core]`）回技。`uniequip_004_irene`（A）为集成战略专属 | 穿防按浮空期望拆两段（`penPct.phys`）；X 模固定攻速（5/6/7）经 `traitModifiers` 注入，技能段 `damageScale * 1.1`；X2/X3 击倒浮空目标每技能至多回 4/6 SP，延后 `0.1s` 入账。A 模仅计固定属性。`garrison_167_a/b`（伊比利亚每满 2/1 层 +1% 攻击）接入 `stackAttack` |
| 艾丽妮 技能时序 | 普攻双段 14/30、17/30 秒（随攻速缩放）。`skchr_irene_1` 为 `MultiMeleeAttack`（`_additionalTimes: 1`、`_waitAttackEventForAllAttacks: 1`、`_onlyFeedActiveBuffToFirstOne: 1`），`Skill_1` 两套骨骼的 `OnAttack` 分别为 11/30 & 20/30 秒（`-4459133033827335622`）与 12/30 & 20/30 秒（`6209252132648479393`），首段先伤后浮空。`skchr_irene_2` 命中 8/30 秒，`irene_s_2[levitate]` 以 `FilterByTargetMassLevel(LE)` 限制重量。`skchr_irene_3` `_timeMode: 1`（固定时长 4.1 秒，不随攻速缩放），起手 4/30 秒浮空，随后 10 发轰炸自 8/30 秒起每 0.3 秒触发 | S1 取 11/30 & 20/30 秒并附 1 帧骨骼差异注记；S1/S2 均设 `recoveryBlock = attackPeriod`，S2 设 `instant` 与 `chargeCount: 2`；S3 多目标按等权随机中心与半径 1.0 溅射期望分摊 |
| 水灯心 回旋镖与切割 | `projectile_chr_brigid_logic/_s1/_s2`：`_speed: 15`、`_comeBackSpeedScale: 0.25`（回程 3.75）、`_delayAfterReached: 0.01`、S1 `_speedAfterFirstReach: 6` 且描述允许在敌人间重复弹射。`skchr_brigid_2` 含 `switch_mode_restart_fsm`（开技重置普攻）；`brigid_s2[cut]` event 2 `AdvancedApplyDamage` 为 `SOURCE / PHYSICAL / NORMAL`，`_baseOnHostAtk: false`、`_forceUseProjectileCachedAtk: false`、`_getCachedAtkFromBlackboard: false` | 按飞行时间门控 `canAttack`；`brigid.s2.cut` 走实时攻击力且标记 `normalAttack: true`（不锁面板），目标提前击倒时跳过剩余切割 |
| 水灯心 天赋与 X 模 | `brigid_e_t_1` event 11 累加 `brigid_talent_damage_count`，达到 `trigger_damage_count`（20/18/16）后挂永久 `brigid_t[evade_core]`（`ATK/MULTIPLIER`，X2 +6%、X3 +10%）。X 模特性「周围 8 格攻击力提升至 110%」 | 卫戍特质设 `weaknessAll: true`；`onDamageDealt` 仅计非附伤段；X 模在有坐标时按切比雪夫距离 `≤ 1`、无坐标时按 `dist ≤ √2` 乘 `atkScale * 1.1` |
| 浊心斯卡蒂 天赋与鼓舞 | `skadi2_t_2` 与 `skadi2_e_003_t_2` 均按 `CheckCharacterGroupTag("abyssal")` 互斥挂 `[atk][2]` / `[atk][1]`（`overrideKey`）；`skadi2_e_003_t_2[sp]` 对每名范围内友方以标记 Buff 仅回技一次（Y2 +2、Y3 +3 SP）。`skadi2_e_002_tr[core]` 统计本体与海嗣范围内不重复友方数 `≥ 2` 后挂 `ATK/MULTIPLIER`（+8%） | `teamTalentTargets` 筛 `groupId === 'abyssal'`（6 人，与 `mainPower/subPower` 一致）。S2 在 66/64 SP 自然回满后开启永久攻防鼓舞；S3 鼓舞持续 20 秒 |
| 浊心斯卡蒂 S3 真伤 | `skadi2_s_3[damage]` event 2 `AdvancedApplyDamage` 为 `SOURCE / PURE / NORMAL`，`_baseOnHostAtk: false`、`_forceUseProjectileCachedAtk: false`、`_getCachedAtkFromBlackboard: false` | 本体 20 跳（首跳 0.9s、间隔 1.0s）与可选海嗣 20 跳（首跳 0.85s、间隔 1.0s）均走实时攻击力；自身流血 20 × `hp_ratio`（首跳 0.95s）经 `loseLife` 累计 |

## 史尔特尔

从 `char_350_surtr.538a93.ab`、`[uc]skills.9ad938.ab`、`[uc]equips.77da25.ab` 与 `buff_template_holder.a2bb13.ab`（A 级）及 B 级配置表交叉取证，接入专属结算模型。

| 机制 | 客户端证据 | 模型和验证 |
| --- | --- | --- |
| T1 熔火与 T2 余烬 | `surtr_t_1`（`-2507101614585765621`）为 `MAGIC_RESIST_PENETRATE_FIXED / ADDITION`（E2 20，P5 +2）。`surtr_t_2`（`4712058816439623947`）event 27/82 挂一次 `UNDEADABLE`，`surtr_t_2[withdraw]`（`-1846860938188447477`）`waitFirstTriggerInterval: 1`、`triggerCnt: 1`，event 2 强制退场（E2 8s，P3 +1s） | T1 经 `traitModifiers` 注入 `ignoreResFlat`（含潜能与 X2/X3 覆盖）。T2 由 `lethal-hit` 触发一次，记录锁血结束时刻（供 Y2/Y3 攻速窗口使用），到期不自动退场 |
| X / Y 模组 | X 模 `surtr_equip_1_1..3_p1` 挂 `surtr_e_002_trait`（`ATTACK_SPEED / ADDITION`，`attack_speed: 8`）；2/3 阶 `TALENT_DATA_ONLY` 将 T1 提升至 24/26 与 26/28。Y 模 `surtr_equip_2_1..3_p1` 经 `_buffsToBlockee` 挂 `weak[magic][inf]`（`damage_scale: 1.1`）；2/3 阶 `surtr_equip_2_2/3_p2` 向 `surtr_t_2[withdraw]` 追加 `ATTACK_SPEED / ADDITION`（+20/+30），Y3 锁血时长 9/10s | X 模按 `!blocking` 注入 `aspd +8`；Y 模按 `targetModifiers` 的 `blocked` 挂 `artsFragility: 10`，Y2/Y3 在 `at < undyingUntil` 注入 `aspd +20/+30` |
| S1 烈焰魔剑 | `skchr_surtr_1`（`5793075565104772723`）攻击回复 3 SP，`surtr_s_1`（`-8967284014038469005`）event 9 `ModifySp(_modifyByRatio: true, sp: 1.0)` | `attackSkill: true`；`fire()` 内置位 `s1Firing`，在 `onEnemyDefeated`（命中 `surtr.s1` 且来源为自身）时调用 `ctx.recover(ctx.cost)` 返还全部技力 |
| S2 熔核巨影 | `skchr_surtr_2`（`8791833315875510675`），`surtr_s_2` event 0 `SwitchMode(1, _restartFSM: true)`，攻击距离 +1，最多 2 目标。`surtr_s_2[critical]` event 9 置 `surtr_s_2[kill_one]`，event 14 同时要求 `!kill_one` 与 `FilterAbilityValidCastTargetCnt(EQUALS, 1)` 才触发 `AtkScaleUp`（1.4/1.5） | `resetAttackOnCast: true`，`targetInRange` 前伸 1 格；在循环结算前锁定 `chosen` 与 `single = chosen.length === 1`，防止双目标击倒首个后误抬次目标倍率 |
| S3 黄昏 | `skchr_surtr_3`（`-6579303629360848346`），`surtr_s_3` event 0 `SwitchMode(2, _restartFSM: true)` + `HealViaMaxHpRatio(1.0)`，`MAX_HP / ADDITION` +5000，攻击距离 +2，最多 3 目标。`surtr_s_3[bleeding]`（`6070581171229484677`）每 `0.2s` 触发 `BleedingDamagePerSec`（`_baseDamageKey: null`、`hp_ratio: 0.2`、`duration: 60`） | `resetAttackOnCast: true`，`hpAdd: 5000` 经 `activeModifiers` 生效（`cast()` 时 `ctx.selfMaxHp` 已含加成并调用 `ctx.heal`）；`update()` 按 `0.2s` 累加递增自损比例至 `selfLifeLoss` |

## 蕾缪安

从 `char_4193_lemuen.b91a55.ab`、`dyn/gamedata/bakemuzzledata/character/char_4193_lemuen_defaultskin.bytes` 与客户端原生符号（资源版本 `26-11-27-15-08-30-14016618`，A 级）及 B 级配置表交叉取证，接入专属结算模型与 S0/S1 精确攻速帧表。

| 机制 | 客户端证据 | 模型和验证 |
| --- | --- | --- |
| S0 / S1 帧表 | Mode 0 `_attack`（`char_4193_lemuen.b91a55.ab/-8402605109158421989`，`_animKey: ""`）与 Mode 1 `_attack`（`-5932394946072290789`，`_animKey: "Skill_1_Loop"`）均为 `animation_event` + `projectileGate: true`、`_waitForAnimEndWhenProjectileInvalid: 0`；`Attack_Loop` 与 `Skill_1_Loop` 时长均为 `2.700000047683716s`、`OnAttack: 0.1666666716337204s`（Front/Back 一致），`baseQ32 = 11596411904` | 经 `out/attack-cycle/extras` 导出 `single_event` 精确断点并导入 `src/data/json/attack-cadence.json`（槽位 0/1）；> 4.2 格高攻速弹道等待以 `warning` 提示。S1/S3 `ActiveBuffAbility` 均 `_waitForCasting: 0`，开技即挂 Buff，不加 `castWindup` |
| T1 跨境追缉许可 | `char_lemuen_laterano_range` → `char_lemuen_range_aim` 对 ELITE/BOSS（`_enemyLevelMask: 6`）停留 `interval` 秒后永久通缉，`DamageScale`（全伤害类型独立乘区）；X2/X3（`_e_003`）自身额外叠加 `damage_scale_add`（+0.06/+0.1） | 自身增伤经 `traitModifiers` 按 `at >= wantedAt` 注入 `damageMultIndependent`；其余拉特兰友方经 `auraModifiers`（`teamTalentTargets` 共 26 个 ID）共享 `damage_scale`；5 潜由 `t.damage_scale >= 1.18` 识别 |
| T2 逃犯引渡手续 | `lemuen_t_2` event 2（`waitFirstTriggerInterval: 1`、`triggerCnt: 1`）永久施加 `ATK / MULTIPLIER`、自身 `add_count` 与其他拉特兰 `ex_add_count`（`_selfOption: 2`）。原生 `CastSkillWithLimitTimes::SetMaxAdditionCount @ 0x9e1620` 在 `get_isAffecting()` 为真时跳过 `_UpdateMaxAdditionCount` | 攻击加成经 `traitModifiers` 按 `at >= t2Interval` 注入 `atkPct`；自身弹药上限通过 `get rounds()` 在 `start(ctx)` 锁存，技能中途触发 T2 延后至下次开技生效；Y3 队友 +1 弹药上限于 `warning` 说明 |
| Y / X 模组 | Y1「“弹匣与花窗”」`lemuen_uniequip_check` 在 Mode 0 命中存活目标后 +1 SP；Y2/Y3 强化 T2 至 `20s/+15%/+2` 与 `15s/+18%/+2/+1`。X1「胜算」`DamageScaleBaseOnDistance`（`min_dist: 1.0`、`max_dist: 4.5`、`damage_scale: 0.15`）；X2/X3 强化 T1（7/5s、1.19/1.22 自身 +0.06；6/4s、1.22/1.25 自身 +0.1） | Y1 经 `spOnAttack` 在 `!active` 且 `hp > 0` 时返还 +1 SP。X1 经 `modifyDamageHit` 对 `lemuen.*` 乘算 `damageScale`；无坐标时回退参数 `lemuen_target_distance`（默认 `4.5` 格） |
| S1 重逢问候 | `skchr_lemuen_1` 自动触发、攻击回复 11/10 SP、弹药 5 发；`_maxNum: 2`、1 弹药/次攻击，倍率 `1.65/1.8` | `consumeRoundOnAttack: true`、`resetAttackOnCast: true`，命中至多 2 名存活目标（`lemuen.s1`） |
| S2 归乡邀约 | `skchr_lemuen_2` 手动触发、自然回复 37/34 SP（初 8/12）、弹药 6 发，攻 +40%/50%、攻速 +50/65。通缉分支 `m2_sub0`（`-3206290821302134245`）固定瞄准 `2.5/3.0s`、`lemuen_s2_aim_attack` 每 `0.25s` 跳变（`waitFirstTriggerInterval: 0`）自 `1.8` 递增 `0.175` 至 `3.55/3.90`，斩杀即停并快照 `ATK * curr_atk_scale` 发射 `FixedValueDamage`（无视闪避），后摇 `Skill_2_End = 1.2s`。非通缉分支 `m2_sub1`（`7634395930177755675`）为 `1.0x` 不耗弹 | 非通缉走 `fire()` 公式帧（`lemuen.s2`，0 耗弹）；通缉分支在 `update()`/`cast()` 驱动瞄准循环（`lemuen.s2.aim`，`precomputed: true` + `atkBase`），后摇 `1.2s` 阻断下次瞄准与收尾普攻；因 `BattleActions` 未暴露目标防御，斩杀判定按 `snapshotAtk * scale >= hp` 近似并在 `warning` 标注 |
| S3 礼炮·强制追思 | `skchr_lemuen_3` 手动触发（`_allowNoTarget: 0`）、自然回复 45/42 SP（初 26/29）、弹药 5 发。Mode 3（`-3762993244653430245`）`_aim_interval: 0.5s`、`_preDelay: 0.1s`，`ExCludeCastTargetsWhenSucceeded`（`-174598293653431781`）轮询锁定；Mode 4 `Skill_3_End = 2.0s`（`abnormalFlags: [24]` 阻回），`lemuen_s3_end` 快照攻击力并于 `t_m4 + 0.1 + 0.3k` 发射弹道（`_lifeTime: 0.25s`，落地 `0.35 + 0.3k`），中心 `<= 0.8` 格 `3.6/3.9`、外圈 `<= 1.5` 格 `2.4/2.7` | `requiresTargetToCast: true`、`deferAmmoFinish: true`、`canAttack: (active) => !active`；`update()` 在 `!active` 时继续排空 `s3Bombs`（7 弹第 7 发在 `t_m4 + 2.15s` 落地，晚于关技 `0.15s`），并保留发射时 `atkBase` 与 `castIndex` |

## 至简

从 `char_4054_malist.7f297d.ab`、`[uc]skills.9ad938.ab`、`buff_template_holder.a2bb13.ab`（`6070581171229484677`）与 `GameAssembly.dll` 原生符号（A 级）及 B 级配置表交叉取证，升级为 `DETAILED_IDS` 专属结算模型（`src/attack/builtin/operators/malist.ts`）。随 `26-12-16-17-03-02-23582173` 全量 20 fps 帧表重导，已补齐 S0/S1/S2 精确起手帧表（`hostOnly`，`baseQ32: 5583457280`，`20→130`、`100→26`、`600→6`）。

| 机制 | 客户端证据 | 模型和验证 |
| --- | --- | --- |
| 本体与浮游单元 | 本体 `RangedAttack`（`-6027145717244080580`），`Funnel`（`4490310067924651580`）与 `Funnel_s2`（`-2408162207599903286`）均为 `MultiFunnelNormalAttack`，三者 `_attackType: 1`（NORMAL）、`_damageType: 2`（法术）。`AbstractBasicAttack::get_attackType`（RVA `0xf6eea0`）未被覆写；`MultiFunnelNormalAttack::OnOutputAttackOrHeal`（RVA `0xf8fc30`）为空实现，不触发事件 22（攻击回技） | 每次普攻拆分为 `malist.attack`（`primaryAttack: true`）与 `malist.funnel`（`tag: 'proc'`、`additional: false`，不触发攻击回技）。注：荒芜拉普兰德常态狼预制件同样为 `_attackType: 1`，但其模型按旧约定保留 `additional: true`，至简按 A 级取证设为 `additional: false` |
| 浮游叠层与覆盖 | `malist_tr`（`overrideKey: "malist_funnel"`、`priority: 0`）与 `malist_s_2`（`priority: 1`）在事件 19（`OnCastOnTarget`）触发 `Funnel` / `Funnel_s2`；`malist_s_2` 事件 14 经 `FilterAbilityName("Funnel_s2")` 仅对 `Funnel_s2` 乘算 `atk_scale`。`MultiFunnelTrait::SetNormalAtkScale`（RVA `0x10460a0`）在 `Funnel` 与 `Funnel_s2` 间共享 `lastTarget` 与 `stack` | 同目标连续命中按 `0.2 + 0.15×层` 递增，上限 `1.1 / 6`（Y 模组 `1.2 / 7`），切换目标重置；普攻与 S2 共用叠层。全部投射物均为 `SimpleProjectile`（速度 10 格/秒，无起飞/命中延迟），本模型忽略飞行时间 |
| S1 迅捷打击·γ型 | `skcom_quickattack[3]`（手动，35s，42/39 SP，初 5/10），黑板 `atk: 0.27/0.34`、`attack_speed: 25/35` | 经 `activeModifiers` 注入 `atkPct` 与 `aspd`；本体与浮游单元拆分仍生效，S0/S1 在 20 fps 下走导入帧表（S2 同步导入起手帧表，内部两段仍按动画比例缩放） |
| S2 神工意匠 | `[uc]skills.9ad938.ab/-7100181449093169718` `MultiRangedAttack`（自动，0s，7/6 SP，初 1/2，充能 2/3，倍率 `1.3/1.6`），`_animKey: "Skill_2"`（`1.3s`、`_timeMode: 0` `FROM_ATTACK_TIME`）、`_additionalTimes: 1`、`_waitAttackEventForAllAttacks: 1`、`_castToFirstRoundTargetLocationsAtProjectileBirth: 0`。`MultiRangedAttack::DoCastOnTargets`（RVA `0xf92ea0`）与 `AfterCastOnTarget`（RVA `0xf925a0`）在 `[rbx+0x2f1] == 0` 时第二段走 `RangedAttack::DoCastOnTargets`（RVA `0xf99460`）→ `AbilityStandard::DoCastOnTargets`（RVA `0x604f10`），再次触发事件 19。`Skill_2` 两段 `OnAttack` 位于 `10/30s` 与 `16/30s` | `attackSkill: true`、`chargeCount: ct`；`fire()` 按当前攻速缩放排队两段（`10/39`、`16/39`），锁存 `castIndex`，每段各发 `malist.s2` 与 `malist.s2.funnel`（单次施放共 2 本体 + 2 浮游单元）。因 `Skill_2` 长度等于基础攻击间隔 `1.3s`，省略 `recoveryBlock` 使 `a.end === a.nextAttack`，避免帧取整产生幻影二次 S2 |
| 天赋与 Y 模组 / 潜能 | `malist_t_1` 事件 14 `Dice("prob")` → `AtkScaleUp("atk_scale", _overwriteAtkScale: false)`，无能力过滤。`NORMAL_TALENT_PHASE = 2`；5 潜（`requiredPotentialRank: 4`）`prob +0.05`（`0.25 → 0.30`）。`uniequip_002_malist`（Y）Y1 叠层上限 `1.2 / 7`，Y2 天赋 `0.30/0.35 × 1.55`，Y3 `0.30/0.35 × 1.60`；固定 `atk +20/25/30`、`max_hp +60/85/100` | 本体与浮游单元各自挂 `expectation.critical` 期望结算；`potentials.json` 补齐 `talents` 分潜能档；`moduleType === 'Y'` 才启用模组效果，固定生命上限忽略。`cammou.ts` 与 `kjera.ts` 仍沿用无本体攻击的旧近似，待后续单独核查 |

## 异客

从热更资源版本 `26-12-16-17-03-02-23582173`（`GameAssembly.dll` 与 `global-metadata.dat` SHA-256 较 `14016618` 未变）的 A 级预制件与 B 级配置表交叉取证，升级为 `DETAILED_IDS`（`NORMAL_TALENT_PHASE: 2`）专属结算模型（`src/attack/builtin/operators/pasngr.ts`），并随本轮全量帧表重导接入 S0/S1 20 fps 精确帧表。

- 取证输入 SHA-256：`character_table.json` `040950bf60dd9686829f1cf5f0813677a5cce281b97c6a1507670caa8ff5af2b`；`skill_table.json` `02b51ef46c2eea13d2c5624d6398c62ed009993ef89736114b99b26b3b556a47`；`char_472_pasngr.745993.ab` `4b890229ddade52d812ca354c4fbe04463f421a4870c48cd509abe94ec937baa`；`[uc]skills.9ad938.ab` `7446dd7126fe46e427768c291da9e4e91ae21249d06002dd4d43370995e204a0`；`buff_template_holder.118f18.ab` `482f2ff64460136b47f7f0973af2be52c17b1052c39910113b988f2c9ab989bd`；`[uc]projectiles.c4ef20.ab` `5fa12ff877f1b9805a47b284881edfaa9695c784617ea366f95b3d36b0e695c5`。
- 射程表说明：客户端 `range_table.bytes` / `morph-range.bin` 经加密/异或掩码（`morph-range.bin` 前 16 字节 `335f476357725f437b6e7362485a494c`），且本机 `_scratch/client-preload-2026-12-02/tools/schemas` 无 `range_table.fbs`，本次未解出 `range_table.bytes` 原始格点；S3 `BoxRange x-1` 按常规 3×3（切比雪夫距离 `≤ 1`）近似。

| 机制 | 客户端证据 | 模型和验证 |
| --- | --- | --- |
| 普攻与链式跳跃 | Mode 0 `_attack` `char_472_pasngr.745993.ab/3336707393182281205`，`Attack` 剪辑 `2.3333332538604736s`（`70/30s`），`OnAttack: 0.4333333373069763s`（`13/30s`）。投射物 `projectile_chr_pasngr`（`_speed: 15.0`、`_waitForProjectileInvalid: 1`），跳跃碰撞体 `CircleCollider2D m_Radius: 1.7000000476837158`；E0/E1 最多 3 目标、E2 最多 4 目标，衰减 `0.85`（X 模 `0.9`、Y 模 `1.0`），停顿 `0.5s`（X 模 `0.8s`）。 | `pasngr.attack`（`primaryAttack: k === 0`、`additional: false`），按欧氏距离最近邻贪心跳跃；无坐标时按全体存活目标近似，单木桩自然退化为单体。20 fps 走导入帧表（`baseQ32: 9878424576`，`20→231`、`100→46`、`600→8`）；600 攻速消费帧 2、收招帧 8，余 6 帧（`0.30s`）折合 `4.5` 格，常规 `3-1` 射程内不额外拖帧。 |
| T1 机理分析 | 对象 `-3130240726752973323`（`pasngr_t_1`，`_additiveActiveBuffs`、`_targetFamilyMask: 31`）。伤前检查目标血量比例 `≥ hp_ratio`（`0.8`，Y3 `0.7`），施加非派生 `pasngr_t_1[enhance]`（`overrideType: DEFAULT`、`maxStackCnt: 1`），事件 10 按 `CheckEntityEquals(BUFF_SOURCE, MODIFIER_SOURCE)` 无过滤乘算 `DamageScale`（触发段即生效）。E1 `1.1`、E2 `1.2`，6 潜 `+0.05`（`1.15/1.25`）；Y2 `1.25/1.30`（`4s`）、Y3 `1.28/1.33`（`4s`，`hp_ratio: 0.7`）。 | `fire()` / `emitChain()` 伤前写入 `enhanceUntil`，经 `modifyDamageHit` 对全来源 `DamageScale` 乘算；低于阈值不刷新到期时刻，无限血木桩视作 100% 血量常驻。装备附加伤害绕过引擎 `modifyDamageHit`，在 `warnings` 注明。 |
| T2 孤卒 / X 模组 / 潜能 | 对象 `5462796702257294837`（`pasngr_t_2`，`triggerInterval: 0.20000000298023224`、`waitFirstTriggerInterval: 1`、`range_id: "x-5"`），周围 4 格无敌人时施加 `ATK / MULTIPLIER`（E2 `0.08`，3 潜 `0.10`）。X2/X3 `pasngr_e_t_10`（`815731413120` / `793818365787`）同间隔施加 `sp_recovery_per_sec: 0.15 / 0.25`。X 模 `uniequip_002_pasngr` 固定 `atk +65/80/90`、`attack_speed +5`；4 潜起（`index 3..5`）`atk +32`。 | 由参数 `pasngr_no_enemy_around` 控制（默认 `1`，周围无敌人），于 `t ≥ 0.2s` 生效；X 模固定攻速经 `traitModifiers` 注入，`spRecoveryPerSecond` 返回额外自然回技。Y 模（`uniequip_003_pasngr`）固定 `max_hp +20/40/60` 与 A 模（`uniequip_004_pasngr`，RA-A 生息演算专属）特效及 `max_hp +100/130/150` 忽略并写入 `warnings`。 |
| S1 电能之触 | `skchr_pasngr_1` 自动触发、自然回复 6 SP（初 0），`[uc]skills.9ad938.ab/-8503048755615441650`。与 Mode 0 预制件 `3336707393182281205` 做 TypeTree 对比，仅 `m_GameObject`、`_metadata.blackboardPrefix`（`""` vs `"pasngr_s_1."`）与 `_projectileKey`（`projectile_chr_pasngr` vs `projectile_chr_pasngr_s1`，两者 `_speed: 15.0`）不同。倍率 `1.8 / 2.1`、4 目标、停顿 `pasngr_s_1.sluggish: 1.5s`（不被 X 模 `skill@sluggish: 0.8` 覆盖）。 | `attackSkill: true`，产出 `pasngr.s1`，20 fps 复用 Mode 0 `3336707393182281205` 导入帧表（`matches=true`）。 |
| S2 聚焦指令 | `skchr_pasngr_2` 手动 `28 / 31s`（47/44 SP，初 13/16），`switch_mode_restart_fsm` 切 Mode 1 `_attack` `4688293537016360437`（`Skill_2` `1.3333333730697632s`、`OnAttack: 0.10000000149011612s`）。`atk: 0.15 / 0.20`、`attack@max_target: 5`、`base_attack_time: -0.3 / -0.4`（`MULTIPLIER`，即 `×0.7 / ×0.6`，`1.61s / 1.38s`）、`ability_range_forward_extend: 1`。 | `resetAttackOnCast: true`，`activeModifiers` 注入 `atkPct` 与 `intervalMult`，产出 `pasngr.s2`，沿用公式帧间隔；关技 FSM 重置与前伸射程未在无坐标场景强行截断，写入 `warnings`。 |
| S3 辉煌裂片 | `skchr_pasngr_3` 手动瞬发（35/34 SP，初 0，2 充能），对象 `2750893047841467365`（`_timeMode: 1`、`_allowNoTarget: 0`、`_useCachedAtkOnly: 1`、`_emitToInputPosWhenTargetIsInvalid: 1`）。剪辑 `Skill3` 正面 `1.2000000476837158s`（`36/30s`，`9007739889251130314`）、背面 `1.0s`（`30/30s`，`6738207678748407750`），`OnAttack: 0.2666666805744171s`（`8/30s`）。`projectile_chr_pasngr_s3` 持续 `4.0s`（`_waitFirstPeriod: 1`、`interval: 0.5s`，共 8 次落雷，`_stopWhenSourceInvalid: 1`、`_detachAllBuffsWhenStopped: 1`），`BoxRange x-1`（`-8946856575204976195`）择首目标后以 `r = 1.7` 跳跃最多 4 目标。 | `instant: true`、`chargeCount: ct`、`requiresTargetToCast: true`、`recoveryBlock: () => 1.2`；`start()` 锁攻并延迟下次普攻 `1.2s`，`t + 8/30s` 快照攻击力生成风暴（锚点死亡保留原坐标），每 `0.5s` 产出 `pasngr.s3` 并将停顿夹取至剩余风暴时长（第 8 雷 `0s`）；不定义 `updateAfterDeath`，干员被击倒时风暴立即停止。卫戍特质 `garrison_161_a/b`（`SERVER_PREP_START`）忽略。 |

## 连击、攻速和逻辑帧

假日威龙陈「假日风暴」是已核实的样本。本机 `charpack/char_1013_chen2.ab` 的 S3 主能力是 `MultiMeleeAttack`，对象 ID 为 `3571134915518950469`。配置为 `additionalTimes=1`、`waitForAttackEvent=true`、`waitAttackEventForAllAttacks=false`、`triggerDelta=0`、`splitDamage=false`。

第一段由攻击动画事件触发。攻击协程检查当前施放状态和剩余段数，再让第二段走 `OnWaitForTriggerDelta`。其浮点参数版 `WaitForFixedSeconds` 将等待限制为至少一逻辑帧。因此正常施放的两段相隔一逻辑帧，每段独立结算伤害。静态路径中未看到攻速减少段数的分支，满攻速实战伤害尚未复现验证。其他连击要读取各自的间隔和动画事件配置，模拟时还要保留目标失效、攻击中断和回合结束的边界。[假日风暴技能说明](https://closure.wiki/zh-cn/operators/chen-the-holungday) · [计算器的相位时钟](../src/time/clock.ts)

## 领袖配置

领袖名单和各档生命值来自 `activity_table.json` 的 `act3autochess.V3_1_1.bossInfoDict`，可用难度由同一节的 `battleDataDict` 校验。国服 PC 客户端 2.8.01 的资源版本为 `26-11-27-15-08-30-14016618`。该活动表同时包含旧的 `V3_1`，重建使用 `V3_1_1`。防御、法抗、元素抗性与免疫先读取该关卡引用的敌人，再覆盖关卡显式定义的 `overwrittenData.attributes`。单人关卡文件带 `_s` 后缀，多人使用独立关卡文件。

```powershell
node scripts/build-boss-data.mjs <activity_table.json> <enemy_database.json> <act3autochess 关卡目录>
```

伤害沿用领袖轮 20 fps 的命中时点。每段先读当前血线和防御状态，命中期望伤害扣血后才触发后续血线机制。闪避用期望值折算该段的伤害和命中次数。实战曲线、完整技能和峰值预演都按该档配置生命推进血线，后两者在击破后继续结算已触发的防御。实战稳态 DPS 按击破时刻或完整相位时长计算。

血线回归覆盖单人和多人版的胄（20% 以下物法减伤）、管（50% 以下物法闪避）、阿利斯泰尔（50% 以下加防御和法抗）、萨米的意志（50% 以下物法减伤）、普通械（50% 以下且符合侧翼条件）以及茧（75%、50%、25% 的限时物法闪避）。隐秘核心械从登场起即可触发侧翼减伤。[12 月 2 日领袖资料](https://prts.wiki/w/%E5%8D%AB%E6%88%8D%E5%8D%8F%E8%AE%AE%C2%B7%E8%A7%84%E7%A8%8B/PRTS%E7%9B%9F%E7%BA%A6%E8%AE%B0%E5%BD%95/%E6%95%8C%E6%96%B9%E8%B5%84%E6%96%99)

鳍盾读取敌人技能表 `ShieldGen.blackboard.damage_resistance`。普通版为 0.4，隐秘核心为 0.7，两种关卡均无覆盖。客户端 Buff 模板 `aceel[shield]` 对物理和法术伤害使用 `DamageScale`，并设定 `_isOneMinus: true`。 [PRTS 假想敌：鳍](https://prts.wiki/w/%E5%81%87%E6%83%B3%E6%95%8C%EF%BC%9A%E9%B3%8D)

多人难度使用对应领袖的活动配置生命，按单一目标结算。领袖攻击、共享血量、多单位伤害传递和换场暂未接入。单独由站位、同伴存活或阻挡决定的防御状态在场景中手动设置。具体机制及模型假设可在场景面板查看。 [PRTS 规程盟约记录](https://prts.wiki/w/%E7%9B%9F%E7%BA%A6%E8%AE%B0%E5%BD%95)

## tier-3 增量建模：海沫 / 至简 / 青枳

三名 shop tier 3 的 5★ 棋子机制简单，本轮以配置表（B 级）取证，并复用已核实的同分支执行路径。A 级 charpack 未针对这三人单独重挖；涉及不确定处均进入模型 `warnings`。

| 干员 / 机制 | 字段（B 级） | 落点与口径 |
| --- | --- | --- |
| 海沫 收割者 | `character_table.char_4066_highmo.trait.candidates[0].blackboard.value = 50`；`description`「攻击造成群体伤害」 | 群攻命中 `ctx.targets` 全部目标（单木桩等同单体）。回复生命/元素损伤为生存，不计。 |
| 海沫 S1 | `skill_table.skchr_highmo_1`：`atk_scale` 1.2/1.35；描述「连续攻击两次」 | 每次强化出手两段，`highmo.s1`；攻击回复 3 SP，每 4 次出手触发一次。 |
| 海沫 X 模组 | `battle_equip_table.uniequip_002_highmo`：`attack_speed` 4/5/6 | 引擎 `frame` 不处理模组攻速，由 `traitModifiers` 注入 `aspd`。 |
| 至简（已升级 A 级） | 见 [`## 至简`](#至简) | 已移入 `DETAILED_IDS` 并补齐 `NORMAL_TALENT_PHASE: 2`、本体攻击、S2 2+2 动画事件与 5 潜天赋。 |
| 青枳 S2 | `skill_table.skchr_buildr_2`：`atk` 0.1/0.2、`def` 0.4/0.5、`cost`、`buildr_s_2[b].interval` 4.5/4 | 生成器 `basic-skill.mjs` 未识别「技能持续时间内攻击力+」措辞 → 模型按 Rank 硬编码 `atkPct`；防御/费用不计。 |
| 青枳 X 模组 | `battle_equip_table.uniequip_002_buildr` `overrideTraitDataBundle`：`atk 0.08` / `def 0.08` | 「阻挡敌人时攻击力+8%」按 `TraitContext.blocking` 走 `atkPct`；默认木桩不触发。 |

## 锏、仇白与薇薇安娜

12 月 2 日正式服资源及当前 `GameAssembly.dll`。配装倍率同时用 `skill_table`、`character_table` 和 `battle_equip_table` 对账。

| 干员 | 客户端证据 |
|---|---|
| 锏 | A 级。事件 14 的 `blkkgt_t_2[check]` 优先级 −1000，先读取目标原有的战栗以判百分比穿防。`blkkgt_t_1[check_disarmed]` 优先级 0，再判当次攻击倍率和施加战栗。X 模组事件 11 用 `DamageScale` 独立乘技能伤害。S3 的三个动画共 150 帧，动作节点按 `d_hit_interval=0.3` 等待后续斩击。 |
| 仇白 | A 级。`qiubai_s_3[atk_speed]` 在事件 23 每次出手后加攻速。`qiubai_s_2[end_damage]` 的 `AdvancedApplyDamage` 在来源仍存活时由 `0x1152634` 进入 `CalculateDamageBySource`，尾斩沿用实时攻击力。入隙和 X 模分别由 `DamageViaAttr` 产生来源法术附伤，绕过来源伤害计算事件，防止相互触发。 |
| 薇薇安娜 | A 级。`vvana_s_1[mode]` 在满蓄力的事件 33 清技力。Δ 模 `vvana_e_002_trait` 在事件 11 查目标是否处在灼燃爆发，并通过 `CalculateDamageBySource` 产生实时攻击倍率的元素附伤。`vvana_t_1[self]/[super]` 在事件 21 按结算法伤比例累积损伤。模型由统一时钟量化，伤害倍率不取整。 |

## 批量复核流程

检查现有模型时，先用已有数据和脚本扫本批全部适用组合。AI 按**差异原因**读证据。同一次复核可以包含建模、数值和帧流程，每项独立记录结论和覆盖范围。

### 开始前固定输入

- 记录计算器版本和工作区差异、客户端与热更版本、赛季、干员范围以及本次的检查项。用 `角色 ID + 形态 + 技能 ID/档位 + 模组/阶段` 对齐身份。测试输入再记目标、位置、相位、攻速、起始技力和随机种子中实际影响该项的字段。对旧缓存先核对版本和相关输入，符合则复用。
- 每项先写清比较的字段或事件、参考来源以及容差。数值断言列出单位、取整位置和比较精度。帧断言列出零点、相位帧率、同帧事件的顺序依据、窗口首尾是否计入。执行期间发现口径缺失，标为待证并补上缺项。

### 建模检查

用已有原表、生成表和 [客户端 trace](#0-生成静态追踪报告)对齐能读取的字段。先查技能档位、配置默认值、触发事件、Buff 或技能预制件引用。能直接比对的字段逐条跑。差异出现后，只沿对应字段追到有效的角色形态、模组覆盖、模板或原生分支。配置值、代码行为和实测分别有各自的证据范围。发现同一默认值、同一模板或同一映射出错时，集中记录原因和受影响组合。

### 数值计算检查

先按[角色 DPS 计算顺序](engine.md#角色-dps-计算顺序)写出乘区、DPH、间隔、hit 数和分母，再用同一口径对照计算器。

固定事件与命中数，再核对单次伤害、乘区、减伤、取整和技力入账等中间值。参考值从已核实规则做独立计算，可以用小算式、短脚本或原生组件探针。批量用例优先复用既有 `tests/` 的场景与入口，随机用例保存种子和完整输入。只在结果冲突时做手算复核，先把输入缩到第一处中间值差异。LLM 手算的结论经独立复算或原生结果确认后再写成基准。

### 潜能复核

潜能既改白值，也可能改天赋数值；两条链都要走，不能只看 `potential: 0`。潜力只影响面板/天赋，不改帧表，但会改变出手数与单发伤害，20fps 与 30fps 都要按同一套潜力档核对。

**先读**：[engine.md 的角色 DPS 计算顺序](engine.md#角色-dps-计算顺序)与潜力白值入 frame 的位置、[operators.md](operators.md) 该干员条目里的潜能说明、`tests/potential-talent-coverage.test.ts`（销账表）、`scripts/build-potential-data.py`（生成规则）。

**数据链（按顺序查）**

1. `scripts/build-potential-data.py`
   - `potential_stats()` 只收 `formulaItem == 'ADDITION'` 的 `ATK / MAX_HP / DEF / MAGIC_RESISTANCE / ATTACK_SPEED`；`COST` / `RESPAWN_TIME` 故意忽略。
   - `talent_bundle()` 按 `requiredPotentialRank <= potential` 且 `unlockCondition.phase` 取候选最高档。
   - 它的 `NORMAL_TALENT_PHASE` 必须与 `scripts/kits-data.mjs` 同名表逐项一致（两份是拷贝关系，改一处要同步另一处）。
2. `src/data/json/potentials.json`（生成物，勿手改）
   - `operators[<id>].stats[p]`：潜力 p 的累计白值。
   - `operators[<id>].talents.{normal,golden}[p].values`：潜力 p 的天赋覆盖值。
3. `src/data/kits.ts`
   - `resolveTalents(build, operator, state)` 在 `operator.talents` 基线上按 `build.potential` 合并同名 key；`kitLoadout()` 把结果作为 `loadout.talents`，经 `src/engine/battle.ts` 的 `OperatorConfig.talents` 交给模型。
4. 结算侧
   - 白值：`src/engine/battle.ts` 的 frame 组装、`src/resolve/pipeline.ts::resolveStats` 把潜能 `atk/hp/def/res` 加到 `frame`，位置在局外养成 `*BaseMult` **之前**。
   - 攻速：`src/resolve/pipeline.ts::potentialModifiers` 以 `aspd` modifier 注入。
   - 天赋：模型必须真正读 `OperatorConfig.talents` 的对应 key。

**检查步骤**

1. 在 `potentials.json` 记下该干员的 `max` 和每个潜力档改动的 key。
2. 白值：`createKitBuild(...)` 后设 `build.potential = p`，断言 `report.panel.atStart.atk/aspd` 与手算一致；确认攻击力先于 `atkBaseMult`，攻速走 modifier。
3. 天赋：`resolveTalents({ ...build, potential: p }, kit, state)` 断言覆盖值；再到 `src/attack/builtin/operators/<short>.ts` 确认同名 key 被消费（如 `t.atk`、`t.attack_speed`）。
4. 非 DPS 改动（治疗、承伤、回血、复活等）必须显式写进 `tests/potential-talent-coverage.test.ts` 的 `IGNORED` 并注明原因。
5. 跑 `node --test tests/potential.test.ts tests/potential-talent-coverage.test.ts`；有专属模型的干员再补一条 `p0 vs p4/p5` 的面板/伤害断言。

**判据**

- `potential-talent-coverage.test.ts` 的 `missing` 必须为空。
- 有独立模型的干员，潜能天赋差异必须能在模型源码找到消费点；找不到就是漏建模，不能只靠 `warnings` 掩盖。
- `potential-talent-coverage.test.ts` 用字符串包含判断消费点，`atk` 这类通用 key 容易被 `atkPct` 误命中；关键天赋仍要人工确认模型真的读了 `t.<key>`。
- 连续性：`potential: 0` 与 `potential: 1` 之间不应出现数量级跳变。凡是 `potential > 0` 才切换取值来源的分支（例如积雪倍率从技能黑板切到天赋黑板），必须证明 0→1 连续；否则优先怀疑分支选错了 key。
- 面板断言要能区分「潜能先加白值再乘养成」与「潜能当 `atkPct`」两种写法。

**示例（火陈 `char_1050_chen3`，20fps，精锐 S3）**：`stats` 在 p3 起 +28 攻击；`talents` 在 p4/p5 把 `atk 0.13→0.16`、`attack_speed 13→16`；`heal_atk_scale_*` 在 p2 起 30/161→35/166（非 DPS，已进 `IGNORED`）。实测 `panel.atStart`：p0 `854.28 / 121`，p3 `889.31 / 121`，p4 `912.92 / 124`，p5 与 p4 相同；`battleDps` 1767.24 → 1847.63 → 2010.50。

### 帧流程复核

先读 [已有帧表、逐段事件和批量清单](attack-cycle-automation.md#10-批量)，按同一形态、攻速和相位对齐。回放成功只说明相应的攻击分支能生成轨迹，证据与覆盖范围以清单为准。比较实际关心的事件，例如技能请求与受理、开始生效、攻击起手、出手、落地、技能结束、阻回变化及实际入账。技能窗口内 hit 数与归属于该技能的 hit 数各自明确统计条件。出现 ±1 hit 或 ±1 帧时，只留首个错位事件及相邻事件，再检查窗口口径或原生顺序。组件探针只能验证它实际跑过的计时器或结算路径。

查技能时长或阻回时，先在角色文档找专属动作和例外，再用技能预制件的 `_timeMode` 找对应计时分支。`_waitForAttackEvent` 说明命中等待动画事件。若要判断是否吃攻速，对照基础档与一个能让两种假设给出不同结果的档位。见[塔露拉 S1 的 100／200 攻速对照](#塔露拉-s1-阻回与攻速)。

### 瞬时技能阻回判定

技能表 `duration` 为 -1/0 的瞬发技能不等于「没有阻回」。先查技能预制件的 CastSkill，再决定阻回时长：

1. 用 `scripts/trace_operator.py <char_id> --client-root <client> --skill <n> --tables <decoded> --deps-dir <UnityPy>` 找到 CastSkill，看 `_timeMode`：
   - `1`（FROM_ANIMATION）：阻回 = `_animKey` 对应的 Spine 剪辑长度，**常规攻速不会缩放**。用 `scripts/trace_attack_cycle.py <char_id> --skill <n> --no-native --no-baked --out <json>` 读 `operators[*].animations.skeletons[*][<anim>].durationSeconds`；`OnAttack` 事件时间另算。
   - `2`（FROM_ATTACK_SPEED）：时长随攻击间隔变化，按 FROM_ATTACK_SPEED 的公式处理。
   - `0`（配置/计时模式）：先看 `_cooldownKey` 和有无独立动画；若确认按 `_animKey` 的完整剪辑计，取剪辑常量并在 `warnings` 标注「暂用/待原生确认」。空弦 S2 暂按 `Skill_2` 1.3333s（`OnAttack` 0.7s）。
   - 其它或配置没给时长：退回「≈实际攻击间隔」（凛御银灰 S1/S2），并在 `warnings` 里说明。
2. 阻回写成**常量**：`recoveryBlock: () => <秒>`。不要因为「它约等于攻击间隔」就写 `ctx.interval`——攻速一高会错误缩短（圣聆初雪 S1 用 `ctx.interval` 会在 200 攻速下从 2.0s 掉到 1.0s）。
3. 回归至少覆盖两档攻速，断言阻回不变（塔露拉 S1 的 100/200 对照；圣聆初雪 S1 的 20/30fps 用例）。

已核实：圣聆初雪 S1 `[uc]skills.9ad938.ab/6517358655524028168` 的 CastSkill `_timeMode: 1`、`_animKey: "Skill"`；`Skill` 剪辑 2.0s、`OnAttack` 0.7667s → 阻回固定 2.0s。

### 记录、复用与结束

每类差异留一条记录。批量输出保留所有受影响的组合及其所属记录，给下一轮提供直接可用的查找入口。

| 记录项 | 内容 |
| --- | --- |
| 检查项与适用范围 | 机制、原生分支或模板、适用条件、受影响的干员和技能 |
| 观察 | 期望值与实际值，或第一处不同的帧事件 |
| 可复跑证据 | 版本、具体输入或种子、运行命令、产物位置、证据等级 |
| 结论与后续 | 一致、存在差异、已知模型边界、待证或工具未覆盖。未结项写明缺哪份证据或输入 |

1. **先读既有记录。** 输入和适用条件匹配时直接引用。出现版本变化、独立分支、相反结果或新证据时，只重开受影响的结论。
2. **同一原因集中追证。** 先复现再定位最早分歧。重复失败共用原因和记录。当前证据只够定位到某一层，且缺少具体的后续线索时，记下下一份能改变结论的证据，结束这一项。
3. **以清单收尾。** 本次范围内的每个检查项都有状态，汇总实际检查数和待证数。若另行修正模型，保留最小反例并重跑受影响组合，再更新记录。新增自动化优先解决已经重复出现、输入稳定、能保留证据的差异。

## 塔露拉复核入口

接到「检查塔露拉」时，从 `char_4247_oxi` 开始。先读[塔露拉技能文档](operators.md#塔露拉)和本页[已核实的序列Ⅰ效果](#已核实的序列ⅰ效果)中的塔露拉行，再对照[角色实现](../src/attack/builtin/operators/oxi.ts)和[回归用例](../tests/oxi.test.ts)。属性查 `character_table.char_4247_oxi`，技能查 `skill_table.skchr_oxi_1/2/3`，Rank 4／7 对应 `levels[3]`／`levels[6]`。天赋查 `character_table.talents` 的精二档。以下数字以现有测试的精锐无模组、默认 Lv.60 自持有养成、30 fps、单木桩零防零抗为场景。按任务替换配置时重新计算参考值。

```powershell
node --test tests/oxi.test.ts tests/attack-cadence.test.ts tests/svash2.test.ts
```

| 要查的问题 | 预期与证据边界 | 去哪里对账 |
| --- | --- | --- |
| S1 强化打多少，阻回多长 | Rank 7 倍率 4.9。该场景首次强化前无怒火，首发为 `round(831 × 1.1) × 4.9 = 4478.6` 法术伤害。阻回按[专属固定时长 1.2 秒](#塔露拉-s1-阻回与攻速)结算。 | 查 `oxi.s1` 首击和 `skillWindows`。 |
| S2 何时反击，哪次叠层生效 | 无受击时 0 次反击。测试在 1、2 秒各注入一次 `hit-by`，初始 18 SP 足够两次 8 SP 消耗。Rank 7 每层攻防 +47%、持续 5 秒、最多五层。 | `oxi.s2.counter`、`skillCasts`、受击前后面板和叠层到期。 |
| S3 技能期打几次 | 默认每波单目标 1 hit，每轮普通段在相对时间 `0, 8/3, ..., 16 s` 共 7 次，过载在 `18, 20, ..., 34 s` 共 9 次。若过载每波吃 3 枚，先取一枚全额，再取两枚各 15%。 | 按 `castIndex` 只取一个完整技能，数 `oxi.s3.heatwave`、`oxi.s3.overload` 和 `.repeat`。足迹和灼燃爆发各用自己的来源 ID。 |
| 瞬发技能的阻回能否套用 S1 | 凛御银灰 S2 的 `instant: true` 在 `start()` 当帧结算，现有模型以当时的攻击间隔估算阻回。精确客户端时长和前后摇仍待验证。 | [瞬发实现](../src/attack/builtin/operators/svash2.ts)与[阻回测试](../tests/svash2.test.ts)。看 `spBlockedUntil` 的写入和 `up()` 的判断。 |

### 塔露拉 S1 阻回与攻速

**照霎白夜（`skchr_oxi_1`）按原始 1.2 秒技能动作计阻回，常规攻速加成不会缩短这个时长。** 先核对这一技能的专属动作，再判断回技周期。

| 总攻速 | 计算器普攻间隔 | 计算器 S1 阻回 |
| --- | --- | --- |
| 50 | 2.4 秒 | 1.2 秒 |
| 100 | 1.2 秒 | 1.2 秒 |
| 200 | 0.6 秒 | 1.2 秒 |
| 600 | 0.2 秒 | 1.2 秒 |

- **客户端资源。** 热更 `14016618` 的 `[uc]skills.9ad938.ab` 中，`CastSkill` 对象 `7552222088499482056` 设 `_switchToState: 1` 和 `_allowSpRecoveryWhenAffecting: 0`。攻击动作 `5996211561874771400` 的 `_timeMode: 1` 是 `FROM_ANIMATION`。原生 `DoAttach`（`0xfc0130`）读取 `Skill_1` 的剪辑长度。两份骨骼资源均为 36 个原片帧（1.2 秒），`OnAttack` 都在第 10 个原片帧。
- **原生组件验证。** 用上述计时模式和剪辑长度初始化 `MeleeAttack` 的时长缓存，使用空子行为列表，在独立进程里调用 `OnAttackTimeChanged`（`0xfc0870`）。输入 1.2／0.6／0.2 秒普通攻击间隔，`GetDuration`（`0xfc03e0`）均返回约 1.2 秒。这一验证覆盖原生时长对攻速变化的响应。
- **计算器回归。** 查[跨攻速用例](../tests/oxi.test.ts)，分别在 20／30 fps 验证上表，阻回为 24／36 帧。计算器在下一次出手时触发技能，以强化命中帧为阻回窗起点。30 fps、100 攻速下，首窗为 `[8.4 s, 9.6 s)`。单测 100 攻速会得到两种计时规则都能通过的结果，复核时务必同时看 200 攻速下的 0.6 秒普攻与 1.2 秒阻回。
- **实战待证。** 记录技能受理帧、第一次攻击事件帧、技力条转入和退出阻回的帧。确认实际回技时，核对解除帧的第一笔自然技力入账。现有证据可以复用到时长结论，准确的起止帧序仍需实战录像或完整运行轨迹。

```powershell
node --test --test-name-pattern 'S1 普攻间隔随攻速变化' tests/oxi.test.ts
```

### 塔露拉与烛煌的 Buff 联动

从一条能观测的链开始。这里的链是**烛煌造成灼燃爆发 → 塔露拉读到爆发 → 足迹定期造成法术伤害 → 计入塔露拉自己的 DPS**。开关设在烛煌是否在场。双方均精锐，烛煌 S1，塔露拉 S3 的两段每波命中都设 0，手动盟约模式下无额外盟约。战斗只跑 30 秒，以便完整看完一次足迹且避开下一次爆发。回归用例直接跑两人的队伍时间轴。

| 核对点 | 预期和本次运行结果 |
| --- | --- |
| 烛煌离场 | 塔露拉只结算 6 次 `oxi.attack`，总伤 `6 × 914 = 5484`，DPS `5484 ÷ 30 = 182.8`，足迹 0 次。 |
| 烛煌在场 | `blaze2.burning` 在约 17.467 秒产生 7000 元素伤害，归烛煌。足迹在爆发后 0.3 秒首次命中，此后每 0.3 秒一次，8 秒近似窗口中共有 `floor(8 ÷ 0.3) = 26` 次。塔露拉没有打出簇火或新的普攻。 |
| 足迹数值和 DPS | 足迹期间塔露拉处于 S3 窗口（攻 +120%），实时攻击力为 `round(831 × 1.1) × 2.2 = 2010.8`，倍率 0.12，并吃满层怒火的法术倍率 1.15。本场景每跳 `2010.8 × 0.12 × 1.15 = 277.4904`。塔露拉总伤 `5484 + 26 × 277.4904 = 12698.7504`，DPS `12698.7504 ÷ 30 = 423.29168`。 |

排查联动时逐个确认**来源事件、接收资格、生效窗口、结算数值、伤害归属**。某环已错就先修复或记录该环，不靠队伍总 DPS 猜原因。两个 Buff 争同一乘区或同类取最高时，做「都关／只开 A／只开 B／两者都开」四组。对触发链，先跑一组有来源和一组无来源，再按问题补目标、叠层或到期边界。用 `battleDps` 时先确认是整段相位的总伤除以相位时长，其他 DPS 指标遵循[伤害度量口径](engine.md#6-伤害度量口径)。上表的逐帧结果来自计算器，真实足迹铺设和阻回边界仍需要客户端或实战证据。

## 新约能天使的弹药与轰炸

取证版本为 `26-11-27-15-08-30-14016618`。技能、天赋、模组数值来自 `character_table`、`skill_table` 和 `battle_equip_table`。正式赛程 `V3_1_1` 商店无 `char_1041_angel2`，训练场卡提供 S3 与 X 模组参考，自选外援槽给出养成档位。户口按本项目的协防干员口径。[技能与模组资料](https://prts.wiki/w/新约能天使)

| 复核项 | 客户端证据及模型 |
| --- | --- |
| 耗弹事件 | S3 两方向的 `AbilityEventCounter` 为 `_countEvent=4`、`_expendPerTrigger=5`。`OnEventCountConsumed` RVA `0x1064160` 向全局派发请求消耗的发数。共用引擎钩子发出同样的批量事件。 |
| 火力电台的目标和倍率 | `ListenAmmoConsumeAbility::_OnConsumeAmmo` RVA `0xff38d0` 将发数传给 `angel2_t_1[target]`。模板循环掷骰后一次索敌。计算器对成功次数的尾概率逐枚出伤，统一锁定木桩。 |
| 火力电台的落点与乘区 | 主链 `TalentBomb` 对象 `-6325590004108499729` 为物理普通伤害。弹道延迟约 0.3 秒，附加段间隔 0.1 秒。命中时 `Projectile.ActionController::_RunActions` RVA `0x963d70` 恢复伤害来源，有效来源经 `CalculateDamageBySource` 读取实时攻击力。 |
| 铳弹协约和 X 模组 | `angel2_t_2` 先检查 `AMMO`，再检查 `laterano`，修改 ATK 的 `MULTIPLIER`。模组模板 `angel2_tr[e]` 使用 `GE` 比较自身血线和 0.8。 |
| S2 偷取和攻击 | `angel2_s_2[select_target]` 对有效受体修改弹药上限并补弹，模式切换重启攻击状态机。攻击对象 `3670591584193012975` 为 `_useCachedAtkOnly=1`，模型在发射点取攻击力快照。 |
| S1、S3 动作时间 | S1 对象 `1907782741202953455` 等待首个 `OnAttack`。S3 对象 `7303740197574534383` 等待首个 `OnAttack` 后追加 4 段，`_triggerDelta=0.1` 随动画速度换算。沿用逐帧回放生成 20、30 帧时序表，用烘焙事件核对首发。 |

卫戍的整备场地开局不发送 S3 的投递坐标。模型按此起始状态运行，S1 的主动倾泻及 S2 的屏障不进入木桩输出。S1、S3 以发射时刻作为直击结算时刻。[卫戍协议帮助](https://prts.wiki/w/卫戍协议/帮助v2) · [攻击时序工具](attack-cycle-automation.md) · [干员模型](../src/attack/builtin/operators/angel2.ts)

## 如何从配置追到客户端代码

### 0. 生成静态追踪报告

从仓库根目录运行 `scripts/trace_operator.py`。它从技能表提供的 `prefabId` 找到技能预制件，沿技能引用的角色模式、攻击组件、Buff 模板和投射物定位动作节点。报告保留原始字段、对象 ID、事件号、分支路径与资源哈希。天赋预制件分组和同名前缀候选可用于找入口，实际生效的精英档、模组与触发时点仍需核对。

```powershell
python -X utf8 scripts/trace_operator.py char_1013_chen2 --client-root $gameRoot --skill 3 --rank 7
python -X utf8 scripts/trace_operator.py char_4247_oxi --client-root $gameRoot --skill 3 --json
python -X utf8 scripts/trace_operator.py char_4133_logos --client-root $gameRoot --skill 2 --template logos_e_002_t_1 --template act3autochess_bond_eff_arcane
```

示例中的 `$gameRoot` 指向客户端安装目录。`--tables` 指定原始数据表目录，默认为 `data/raw`。依赖 `UnityPy` 和 `lz4`，可直接安装，也可通过 `--deps-dir` 指定依赖目录。脚本优先读取同名热更资源，`--json` 便于对比不同版本的追踪结果。

静态报告可以直接确认某个动作配置的伤害类型、倍率键、面板读取标志和挂载的事件。数值进入哪个乘区、过载切换的生效帧、第二段是否因取消施法而跳过等问题，沿报告定位到的方法还需继续查 IL2CPP 函数。运行时派发、Lua 热修、跨包引用和模组替换可能改变实际路径。报告中没有自动求解这些分支。

### 1. 定位赛季配置和效果 ID

- **盟约**从 `V3_1.bondInfoDict[bondId].effectId` 到 `effectBuffInfoDataDict[effectId]`，记录 Buff 或符文名和 `blackboard`。
- **装备**通过 `trapShopChessDatas` 定位商店条目，再读 `trapChessDataDict[chessId].effectId`。普通和金色分别查，升阶关联看 `upgradeChessId`。
- **卫戍特质**通过 `charShopChessDatas` 将 `charId` 对到棋子，沿 `charChessDataDict[chessId].garrisonIds` 读 `garrisonDataDict` 中的 `battleRuneKey` 和 `blackboard`。隐藏棋子的发放来源可反查 `effectBuffInfoDataDict`，再由 `bandDataListDict` 对到策略。
- **干员技能**从 `character_table.json` 的 `skillId` 到 `skill_table.json`，按技能等级读参数。接着在角色预制件中确认实际攻击能力、子能力和参数读取位置。

### 2. 读取 Buff 模板和预制件

本地资源在 `Arknights_Data/StreamingAssets/AB/Windows` 和 `Arknights_Data/PersistentData/Bundles`，同名资源优先取热更。可用 Ark-Unpacker 提取 AssetBundle，再用 UnityPy 读导出对象的 TypeTree。也可以先从固定提交的公开 JSON 查模板，再回到本机验证。运行所用的 Lua 修订可在 `gamedata/[uc]lua/hotfixes` 查找。 [Ark-Unpacker](https://github.com/isHarryh/Ark-Unpacker) · [UnityPy](https://github.com/K0lb3/UnityPy) · [国服 Buff 模板](https://github.com/Kengxxiao/ArknightsGameData/blob/6f63c14e/zh_CN/gamedata/battle/buff_template_data.json) · [同一提交的热修文件清单](https://github.com/Kengxxiao/ArknightsGameData/commit/6f63c14e)

- `config/buff_template_holder.ab` 中 `buff_template_holder._templates` 以 `templateKey` 定位，动作在 `eventToActions._items[].value.SerializedState` 的 JSON 中。顺着事件和条件分支读 `$type`、`_attributeType`、`_formulaType`、`_valueKey` 与目标。若动作创建新的 Buff，继续查其内嵌 `attributeModifiers` 或引用的模板。
- `charpack/char_*.ab` 从主对象的 `_modes` 找技能模式，沿 `_attack`、`_mainAbility` 和 `_abilities` 追子能力。记录额外段数、段间隔、是否每段等待攻击事件、弹药扣减和伤害发生点。

项目的 `scripts/ark_bundle.py` 可解压 UnityFS 数据。读取序列化文件后，遍历 `env.objects`，对目标 `MonoBehaviour` 调用 `read_typetree()`。

### 3. 用元数据定位原生函数

从同一套客户端取 `GameAssembly.dll` 和 `Arknights_Data/il2cpp_data/Metadata/global-metadata.dat`。先用 Il2CppDumper 尝试导出方法映射，并用 Ghidra 或 objdump 查看对应指令。`dump.cs` 和 `DummyDll` 用于查签名和定位地址。逻辑细节要追到 DLL 中的函数体。[Il2CppDumper](https://github.com/Perfare/Il2CppDumper) · [Ghidra](https://github.com/NationalSecurityAgency/ghidra)

本次 Il2CppDumper 读出了 IL2CPP 版本 29，自动找不到 `MetadataRegistration`。可直接从元数据的方法表拿 token，在 DLL 中定位 `Assembly-CSharp.dll` 的 `Il2CppCodeGenModule` 及其方法指针数组。对于该版本的模块内方法，取索引 `(token & 0xFFFFFF) - 1`。先核对 token 对应的程序集和数组边界，再验证取到的指针落在代码段，并用方法签名、参数和调用关系交叉确认。对于虚调用，从所属类的虚表槽查实际覆盖方法。遇到 Lua 转发分支时，另核对同版本热修。[IL2CPP 元数据结构](https://github.com/Perfare/Il2CppDumper/blob/v6.7.46/Il2CppDumper/Il2Cpp/MetadataClass.cs)

下面用本次 DLL 的 PE 映像基址 `0x180000000` 查看属性函数的一个片段。objdump 的起止参数使用虚地址，换版本要重新读映像基址和 RVA。

```powershell
$gameAssembly = Join-Path $gameRoot 'GameAssembly.dll'
objdump -p $gameAssembly | Select-String 'ImageBase'
objdump -d -M intel --no-show-raw-insn --start-address=0x180679c2f --stop-address=0x180679df0 $gameAssembly
```

| 观察点 | 本次 RVA | 核对内容 |
| --- | --- | --- |
| `Attributes::_CalculateAttributeValue` | `0x679970` | `0x679c38` 起依次累加前三项、累乘第四项，`0x679d86` 起合并，`0x679f62` 执行属性上下限裁剪。 |
| `AttributeModifierWithBB::Execute` | `0x10dd850` | 追黑板值进入 `TryUpdateAttributeModifier` 的哪个参数。公式枚举值 0、1、2、3 分别为直接加算、直接乘算、最终加算、最终乘算。 |
| `CAttributesMul::DoPreprocessChar` | `0xd71710` | 调用 `Rune::ApplyChangesToAttributesMul`。`0xd8250d` 写回基本属性，整数写回的就近取整入口在 `0x7310`。 |
| `MultiMeleeAttack::CheckAnotherSpell` | `0xf53330` | 核对技能的已执行段数与额外段数。 |
| `MultiMeleeAttack` 段间等待 | `0xf56855` | 调用 `WaitForFixedSeconds`，其迭代器在 `0x68ffcb` 附近把等待下限设为一逻辑帧。 |

### 4. 留下可验证的结论

每条记录至少写明 **客户端和热更版本、赛季、效果 ID、触发事件、目标、属性或伤害的落点、合并方式、取整位置**。把「配置给了多少」「代码怎样结算」「游戏里观察到什么」分别写清楚。对确实影响计算结果的边界，保留能区分两种公式的例子。比如基础攻击力 100、同组加攻 30% 和 50%，同区相加得到 180，两个独立倍率相乘得到 195。
