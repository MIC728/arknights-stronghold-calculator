# 卫戍首领战攻速解包复核

本机热更清单 `Arknights_Data/PersistentData/Bundles/hot_update_list.json` 的 `versionId` 为 `26-11-27-15-08-30-14016618`，与参考图一致。用本机现装 DLL 和 IL2CPP 元数据重建方法地址，参考图的 11 个 RVA 均对上了对应的计时函数。下文区分资源字段、原版组件探针和完整战斗的起手周期。

| 输入 | SHA-256 |
| --- | --- |
| `GameAssembly.dll` | `814B3BC4344CC46DF5D1E0B5817ACB41510F46D22E611C509688E9829E660C81` |
| `global-metadata.dat` | `B441C2BCEE7B8FD309894239156EBFF019D36CF76180901F45A8A231E99B0084` |

## 原生计时位点

| RVA | 对应方法和复核结果 |
| --- | --- |
| `0xc2cc20` / `0xb6bd50` | `AutoChessGameManager.<StartBattle>d__113.MoveNext` / `AutoChessBattleConst..cctor`。非训练首领战分支在 `0xc2cd62` 请求设置步长，常量构造方法从 `0x71ba5f0` 读取双精度值 `0.05` 再转为定点数。 |
| `0xfc1020` / `0x6883b0` | `AbstractAnimatedAbility.UpdatePlaybackSpeed` / `BakeMuzzleController._CheckBakedEvent`。分别负责动作缩放和检查烘焙事件。 |
| `0xfcde30` / `0xf860d0` | `EasyToStartAbility.<OnWaitForPreDelay>d__20.MoveNext` / `MultiMeleeAttack.<OnWaitForTriggerDelta>d__38.MoveNext`。前者包含等待事件和固定时长入口，后者包含分段等待入口。 |
| `0x694010` / `0xfcc320` / `0xfcbd30` | `AsyncUtil.<WaitForFixedSeconds>d__5.MoveNext` / `EasyToStartAbility.get_postDelay` / `EasyToStartAbility._CheckNeedResetCooldown`。固定等待调用 `RoundToInt` 并设至少一帧。冷却重置按策略查看剩余时间，分支分别检查半帧、一帧或非正剩余时间。 |
| `0xe0c030` / `0xe0c640` | `MultiFunnelHitBehaviour.Init` / `OnTick`。初始化分支在 `0xe0c180` 从周期减去当前逻辑步长，再用结果重置计时器。 |

## 九个技能的资源输入

基础间隔取自本机 `character_table`，以下技能倍率取自本机 `skill_table` 的 Rank 7 档。重新读出的两个原始表载荷哈希与本地同版本解码记录一致。动画帧号使用资源原片的 30 帧时间轴，实战首领轮按每秒 20 逻辑帧推进。

| 技能 | 基础间隔 | 重新读取的字段或动画 |
| --- | --- | --- |
| 艾雅法拉 S3 | 0.50 秒 | `1.6 − 1.1`，`Skill_Loop` 长 36 帧，原片无 `OnAttack`。 |
| 赤刃明霄陈 S3 | 1.25 秒 | `char_1050_chen3.1353b8.ab` 的节点 `-7530996506977942973` 使用 `Skill_3_Loop`。原片 37 帧，`OnAttack` 在第 16、18、20 帧。额外两段，三段均等攻击事件。 |
| 霍尔海雅 S2 | 1.60 秒 | 节点 `-1999668066054632019` 的 `_preDelay = 0.5`，额外 8 发，`_triggerDelta ≈ 0.05`，前摇及追加发射配置均关闭等待 `OnAttack`。 |
| 莫菲丝 S3 | 1.60 秒 | 节点 `-5768901269405250409` 等待 `Skill_3_Loop` 的攻击事件。原片 48 帧，`OnAttack` 在第 16 帧。 |
| 逻各斯 S3 | 1.60 秒 | 角色模式把 `Attack` 映射到 `Skill_3_Attack`。原片 48 帧，`OnAttack` 在第 20 帧。 |
| 贝洛内 S1 | 0.78 秒 | `[uc]skills.9ad938.ab` 的节点 `-928827624473682449` 使用 `Skill_1`，两段均等事件。原片 24 帧，`OnAttack` 在第 7、13 帧。 |
| 荒芜拉普兰德 S2 | 1.30 秒 | 浮游单元预制件在 `[uc]projectiles.c4ef20.ab`，锁敌后的独立计时路径见 `MultiFunnelHitBehaviour`。 |
| 安洁莉娜 S2 | 0.285 秒 | `1.9 × 0.15`。技能预制件位于 `[uc]skills.9ad938.ab`，`Skill1_Loop` 原片 14 帧，`OnAttack` 在第 7 帧。 |
| 空弦 S3 | 1.00 秒 | 节点 `-5019983563294223072` 首箭等待 `Skill_3` 第 16 帧的事件，技能配置三箭，节点间隔字段 `_triggerDelta ≈ 0.18`。 |

## 边界探针

探针用独立进程调用这个版本的原版 `PeriodicTimer` 和 Spine。计时器读数是冷却就绪帧，Spine 读数是缩放动画跨过事件的帧。完整战斗还需记录攻击协程、冷却更新和相邻两轮起手。

| 技能、总攻速 | 首个动画事件帧 | 独立冷却就绪帧 | 参考图的完整周期 |
| --- | --- | --- | --- |
| 赤刃明霄陈 S3，540 | 3 | 5 | 6 帧 |
| 赤刃明霄陈 S3，541 | 2 | 5 | 5 帧 |
| 赤刃明霄陈 S3，600 | 2 | 5 | 5 帧 |
| 逻各斯 S3，581 | 3 | 6 | 6 帧 |
| 逻各斯 S3，582 | 3 | 6 | 7 帧 |
| 逻各斯 S3，600 | 3 | 6 | 7 帧 |

陈 S3 的首刀时间按缩放为 `(125 / 总攻速) × (16 / 37)` 秒。在 540 时约为 `0.10010` 秒，在 541 时约为 `0.09992` 秒。原版 Spine 复现了首刀从第 3 帧提前到第 2 帧。后两刀的实际结算帧和下一轮何时起手仍需从战斗调度复核。

逻各斯 S3 在 581、582 和 600 三档的独立冷却均在第 6 帧就绪，独立动画也均在第 6 帧播完。图中的 6→7 帧涉及后摇取整、冷却容差与帧内顺序，单独测这两个组件无法确认掉档。旧记录中的满速 6 帧候选与本次冷却探针相符，完整周期仍待验证。

计算器目前由通用调度量化整段攻击间隔，并设三帧下限。陈 S3 的三次伤害共用一次出手时间戳。九条完整周期曲线仍需按各技能的实际攻击流程复算，并与实战逐帧对照。[攻击调度](../src/engine/battle.ts#L1380) · [陈 S3 分段结算](../src/attack/builtin/operators/chen3.ts#L166) · [攻击间隔下限](../src/time/quantize.ts#L6)

## 从角色入口导出攻击分支

使用 Python 3.11 或更新版本、UnityPy、lz4 和支持 x64 的 GNU `objdump`。将同版本已解码的 `character_table.json`、`skill_table.json` 放在 `--tables` 指定的目录。安装资源从 `--client-root` 读取。

```powershell
python scripts/trace_attack_cycle.py char_1050_chen3 char_4133_logos --skill 3 `
  --client-root 'D:/Program Files/Hypergryph Launcher/games/Arknights Game' `
  --tables '_scratch/client-preload-2026-12-02/live/decoded' `
  --out 'out/attack-cycle/chen3-logos-s3.json'
```

`--skill 0` 提取普攻，同一次可处理多个角色。脚本根据技能预制件的模式引用追踪角色包里的攻击、动画替换和关联弹道。通过外部 AssetBundle 的 MonoScript 指针解析组件类型，再用 DLL 和 IL2CPP 元数据定位对应的原生方法。动画事件由同版本的 Spine 解析器在独立进程中读取。需要只检查资源和反汇编时可传 `--no-spine`。

| JSON 字段 | 内容 |
| --- | --- |
| `operators[].modes` | 角色攻击模式及其技能引用、攻击组件、重映射后的动画键。 |
| `operators[].objects` | 完整 TypeTree、对象指针、MonoScript 类型、由配置可判定的等待路径及其原生方法地址。 |
| `operators[].animations` | 各战斗骨骼片段的原始时长和事件秒数。 |
| `native.bossStepClock` | 从卫戍计时常量构造方法读取的首领战步长及证据地址。 |
| `native.sharedTiming`、`native.methods` | 公用战斗调度入口及攻击组件相关方法，保留原生基本块、跳转、直接调用和未解析的间接调用。 |

输出可用于重建逐帧模型。选择器、虚调用、热修和同帧调度需要继续按分支核验，再由模型生成起手周期。单个配置里的计时常量和动画事件均附有来源，后续版本可重新定位地址。
