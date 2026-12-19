# 攻击跨越技能边界时，哪一段还能发出？

本次核对 PC 客户端 GameAssembly.dll（SHA256 为 `814b3bc4344cc46df5d1e0b5817acb41510f46d22e611c509688e9829e660c81`），下文地址均为 RVA。批量样本来自同一 DLL 的资源记录 `26-11-27-15-08-30-14016618`。本机模板也核对了开关两侧的重启配置。其他热更版本需重新提取组件。

## 攻速变化时分开看动作与冷却

同组件、按攻速计时的通用路径中，`AbstractAnimatedAbility.OnAttackTimeChanged` 在 `0xfc08d9` 更新能力播放倍率，在 `0xfc091b` 调用 `ResetButKeepProgress`。原版计时器保留完成比例。当前动作时长已由 `EasyToStartAbility.OnCastStart` 在 `0xfcba2d` 缓存，所查回调没有重新设置当前动画的时间缩放。故离线回放沿用起手时的动作事件。独立弹道和浮游单元要单查。

见[原版计时器实验及回放](attack-transition-timing.md)。莫菲丝 S3、20 fps、F0 起手、F8 处理完后变速。下表仅冷却就绪来自原版计时器，其余为回放，发出与伤害落点分开计算。

| 总攻速 | 本击发出 | 冷却就绪 | 动作结束 | 下击起手 | 下击发出 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 100 保持 | 11 | 32 | 32 | 32 | 43 |
| 100 → 200 | 11 | 20 | 32 | 32 | 38 |
| 200 → 100 | 6 | 24 | 16 | 25 | 36 |

回放与 [AttackFrameSchedule](../src/timing/attack-frame-schedule.ts) 对照了 90,180 组，首击发出、下击起手、下击发出均一致。初速取 100、107、125、150、200、250、300、400、500、540、541、600，新速遍历 100 至 600 的整数，切换点从 F0 帧末到原动作结束前一帧帧末。双方共用本轮动画保持原速的假设，只验证了固定技能形态下实现的一致性。

## 关技时先找旧组件

1. `AttackState.OnEnter` 在 `0xadeca3` 调用 `_StartAttack`，后者有 `OnBeforeAttack` 和 `CheckModeChangeBeforeAttack`。这条通用路径未见要求剩余技能时间足够完成整个攻击周期的判断。
2. `switch_mode_restart_fsm` 在挂载与移除时都要求重启。以模式实际切换为界。`Unit.SwitchMode` 在 `0xb497dc` 停用旧模式，`0xb497f2` 写入新模式，`0xb49814` 启用新模式，`0xb49859` 派发模式变更，随后才走状态机重启。
3. 卸载旧组件时，若拥有者有效且 `_interruptAbilityOnDetach=1`，`Ability.DoDetach` 在 `0x60aeba` 调用 `InterruptIfNot`。旧动作中尚未执行的攻击段会被中断。已经独立发出的弹道需继续查弹道生命周期与伤害取值时间。
4. **标志为 0 也会清理旧协程。** 两支汇合后，`DoDetach` 在 `0x60b01e` 调用虚表 +0x410 的 `CleanupForNextCast`。旧组件的待发段在这里失效。`AttackState.OnExit` 在 `0xadedd3` 读取当前攻击，`0xadee2d` 尝试中断。无替换时此时取到的是新模式攻击，不能靠这个调用推断旧攻击的命运。
5. 挂载组件时 `0xfc0254` 调用 `ResetButKeepPastTime`，使用该组件自己的计时器。切换组件不能直接套用同组件变速的进度公式。

## 同帧自然到期和攻击协程的先后

在客户端确定性战斗分支，若切模式 Buff 在本帧角色更新中自然到期，且卸载会中断旧攻击，则本帧稍后才要由旧协程执行的攻击段取消。此结论限定于已在等待中的协程。已经执行的攻击、独立弹道、触发式关技与其他协程主动移除 Buff 需分别判断。

莫菲丝 S3 的 `morphs_s_3[mode]` 和陈 S3 的 `chen3_s3[switch_mode]` 均来自 `ActiveBuffAbility`，引用 `switch_mode_restart_fsm`，使用 `lifeTimeType=1`、`durationKey=duration`、`maxStackCnt=1`。下表为未被 Lua 覆盖的原生路径，地址沿用本文 DLL。

| 本帧阶段 | 客户端执行路径 |
| --- | --- |
| 更新角色 | `BattleController.OnTick` 在 `0x6633f4` 调用 `ObjectManager.OnFixedUpdate`。后者在 `0x95b7a7` 通过虚表槽 27 调用对象的 `OnTick`。角色经 `0xabf7f3`、`0xb473db` 进入 `Entity.OnTick`。 |
| 状态机先判断 | `0x73e4a8` 调用 `StateMachine.Tick`，随后 `0x73e4c9` 调用 `BuffContainer.Tick`。本帧状态机有机会按旧模式起手，不能把所有攻击逻辑都移到 Buff 处理之后。 |
| 扣除时长 | `0x6ee812` 调用 `Buff.OnTick`。经 `0x6c770f` 预处理步长后，在 `0x6c783b` 扣减剩余时间，`0x6c785c` 判断是否小于等于零，`0x6c787f` 调用 `DecStackCntOrMarkFinish`。最后一层走 `0x6c0c0a` 的 `MarkFinish`。 |
| 本帧执行移除 | `MarkFinish` 的事件号为 111。恢复默认模式依赖事件 1。容器在 `0x6eea8a` 调用 `_CheckFinishedBuffs`，经 `0x6f17f4` 检查完成标记，`0x6f180a → 0x6f29ef → 0x6f2ad6` 到达 `Buff.OnFinish`。在 `0x6c4a91` 设置事件 1，`0x6c4a9f` 执行动作。延迟回收对象不影响该事件。 |
| 停止旧攻击 | 主动中断可经 `FinishIfNot` 在 `0x60b64f` 提前清理。卸载公共路径在 `0x60b01e` 也调用槽 45。经 `0x604dc0 → 0x60a8a8` 调用 `StopAllBattleCoroutines`，确定性分支在 `0x66a521 → 0x6918fb` 停止该组件的协程。 |
| 推进剩余协程 | 战斗主循环在 `0x6637cf` 才调用 `CoroutineSimulator.SimulateTick`，在 `0x691561` 推进运行中的协程。之后 `0x66387e` 才是 `ObjectManager.OnLateFixedUpdate`。 |

动画事件与攻击执行分开。通用 `EasyToStartAbility._OnReceiveEvent` 在 `0xfcc253` 写入收到事件的标志。对目标施法时，`CastToTarget` 在 `0x6049a5` 创建 `_DoCast`，在 `0x6049d0` 以能力组件为拥有者启动协程。`_DoCast.MoveNext` 在 `0x63385b` 调用等待前摇的槽 81，在恢复后的执行路径上通过 `0x633617` 调用槽 84 的 `OnSpellStart`。即使通知已经到达，也不能据此将待发段计入伤害。

### 计算器对照和剩余误差

[攻击推进](../src/engine/attack-tick.ts)在公共调度路径先调用 `schedule.syncMode` 再在全队更新后调用 `schedule.advance`，对上述会中断的旧段符合该先后关系。尚未据此确认新模式首击帧。以下为计算器回归用例，帧号来自模拟窗口。

- [陈 S3](../tests/chen3.test.ts) 总攻速 540，周期 6 帧，每轮在 +3、+4、+5 帧出手。以窗口开始为 F0，F396 起手，F399、F400 各发一段，F401 关技取消第三段，共 200 段。
- [莫菲丝 S3](../tests/morphs.test.ts) 在 107 攻速下，F772 出弹，F773 关技。102 攻速两格外待机重入时 F771 已发出的弹道在 F775 落地，单独验证跨窗弹道处理。

**非训练首领战步长已实测为 214748364。** `Buff.Reset` 在 `0x6c87a3` 写入初始剩余时长，`FP.op_LessThanOrEqual` 在 `0x6234c50` 直接比较整数。恰好 20 秒扣减 400 次还剩 320 个定点单位。各技能还需确定初始剩余时长和首次扣减位置，详见[步长、挂载和帧末事件](battle-frame-phases.md)。

## 可接入引擎的单帧自动机

保留每个角色的状态 ID、当前组件 ID、逐组件冷却、当前动作和独立弹道队列。动作保存起手帧、起手帧表行、下一个发射段、目标和施放编号。技能窗口单独记录模式 Buff 的生效帧、首次扣减帧及 Q32 剩余值。角色状态和攻击动作要分别记录，冷却中的角色也可能处于攻击态。

| 阶段 | 进入条件和转移 | 对应实现 |
| --- | --- | --- |
| 1. 状态机 | 用旧模式、上帧末冷却检查目标和起手许可。起手锁存动作行并重置本组件冷却。 | `AttackFrameSchedule.start` |
| 2. Buff | 处理普通 Tick、LateTick 和到期检查。自然到期时卸载旧组件、清理它的待发段，恢复新组件计时器，重入保存的状态。 | `sync(frame, form, row, { state, phase: 'buffTick' })` |
| 3. 能力计时 | 本帧起手的动作跳过一次冷却扣减。冷却到零只改变就绪状态。 | 调度器按 anchor 延迟计算，`Entity.OnTick` 在 `0x73e692` 检查首帧 |
| 4. 协程 | 继续仍存活的动作，逐段发出，结束时按策略清冷却并检查是否可接下一击。已独立发出的弹道另行结算。 | `advance`，以及引擎的投射物队列 |
| 5. 动画帧末 | 派发 bakedEvents，等待该事件的协程最早下一帧阶段 4 消费。 | `scripts/attack_replay_core.c` 已折入发射偏移，不再加一帧 |

前三阶段按实体执行，角色技能 Tick 在该角色的阶段 3 后执行，阶段 4、5 属于全局循环。`CoroutineSimulator.StartCoroutine`（6915e0）在加入队列前先调用一次 `RuntimeHandler.MoveNext`（693250）。调度器 `start` 同步推进到首个等待点，发射回调替换动作后停止推进旧动作。另有 `BuffContainer.Tick` 首轮已经标为 needRemove 的对象可在 6ee83a 直接移除。

### 切换后的起手许可

- `Unit.OnSwitchMode` 在 b471b5 读取当前状态 ID，b471bd 停止，b471d0 用原 ID 启动。`StateMachine.Start` 将其传给 26a2b00，只有 ID 为 0 才替换成默认状态。内部切换锁已占用时会排队，应以实际切换点为准。
- 攻击态 2（acbd00）重入 adeb40 时先检查是否可攻击、触发器、必要时重新索敌，再在 adeca3 调用 adf7c0。对目标施法最终在 6046b0 内检查槽 19 的 `Ability.get_isReady`（60dd50）。失败分支 adece0 请求状态 1。待机态 1（acbf40）的 afc8f0 没有起手，afca00 才检查目标。
- 在 F 帧 Buff 阶段，若新组件已经就绪，攻击态最早 F 起手，待机态最早 F+1。若还需 n>0 次冷却扣减，当前帧还能扣减时最早 F+n，已扣减完才换组件时最早 F+n+1。后两个公式假定连续有目标、没有控制和其他回调干预。
- [调度器](../src/timing/attack-frame-schedule.ts) 的第四个参数只在实际卸载重挂并重启时传一次。同一对象只变速时省略它，保留旧动作。确实卸载同一对象再挂上时传入它，清理旧动作。测试见 [attack-restart.test.ts](../tests/attack-restart.test.ts)。通用分段调度器从待机开始，起手后进入攻击态，失去目标或起手检查失败且没有动作时回到待机。换组件时传递保存的状态。这个简化模型不覆盖客户端全部状态 ID，已核对的首领战模式 Buff 开技按 Ability 扣时后重入，其他开技仍沿用前置检查。关技按 Buff 阶段处理。

### 霍尔海雅 S2 与 Buff 起算

**满攻速周期复核（2026-12-13）**。用户实测满攻速为 14 帧，与计算器一致，保留原表。未独立复核原片，581/582 断点仍为推演。模式 1 的 `_attack` 直接指向 `-1999668066054632019`，未经过贝洛内普攻的外层能力组。

- 以起手为第 0 帧。无剪辑分支按倍率 1 处理，前摇取 0.5 秒与本轮时长的较小值（fc1020、fc13f0、fc1ce0）。f9cfe0 调用基础前摇协程，fcde30 走固定等待。694010 对等待帧数调用 RoundToInt，至少等一帧。600 攻速时原生间隔约 0.266667 秒，前摇 5.333 帧取 5。581.81 和 581.82 两个探针点分别取 6 和 5。
- 首发后只在还有下一发时进入追加等待（6331d0）。模型在第 5–13 帧发射九次。`_waitForProjectileInvalid=0`，按常规后摇等待（f9ca80、fcd6e0）。此时冷却早已归零，零后摇仍等一帧。**第 14 帧收招后同帧再起手**是周期为 14 的最后一个条件。现有 [S2 测试](../tests/heyak.test.ts#L136)检查计算器是否按表发射，不能独立验证实战。
- 验收时在技能持续、目标稳定、总攻速恒定的中段记录连续几轮发射。14 帧模型预测相邻两轮首发差 14、末发到下一轮首发差 6。15 帧且轮内每帧一发时，两者分别为 15、7。首领轮 1.5 倍速、60 FPS 恒帧录像下分别对应 28/12 和 30/14 录像帧。再测 581 与 582 两侧；仅凭满速周期不能区分首发晚一帧和收招后晚一帧起手。

`UnitMode._InitAbilities`（b401c0）将 +0x40 主攻击加入 +0x90 列表，b445b0 遍历该列表调用 60aaa0，已挂载组件经槽 +0x350 进入卸载。霍尔海雅 S2 的 `MultiRangedAttack` 在 6331d0 内经 +0x720 调 f92710 判断是否再发，槽 0x53 返回 f93cc0 的等待迭代器，f9d190 处理 0.05 秒间隔。八次追加属于同一施法协程。[干员实现](../src/attack/builtin/operators/heyak.ts) 在 20 和 30 帧下使用通用调度器随组件卸载清理连发。基础间隔偏离帧表时，由干员回退队列在关技时清理。独立飞行时间仍未建模。

6db390 将新 Buff 加入容器并在条件满足时立即调 6c7090 的启动动作。6c75a0 首次 Tick 可补做启动，随后只要仍有效就继续扣时。固定步长、无修正、单层且时长为正时，**到期帧 = 首次实际扣减帧 + ceil(初始剩余 Q32 / 步长 Q32) − 1**。在容器遍历中途加入的对象要看它是否参与此次遍历。技能点击、模式生效、首次扣减三个时点不能混用。

## 批量复核

运行 `python scripts/audit_attack_detach.py out/attack-cycle/batch-expanded/traces`。289 份记录中，225 份未见该模板，3 份模式复杂。其余 61 份有模式 0 和另一模式，且主攻击组件不同。按默认模式 → 技能模式 → 默认模式解释时，开技卸载前者，关技卸载后者。模板引用只能用于筛选，实际触发还需核对技能路径。

| 默认 / 技能标志 | 数量 | 对接时应检查的路径 |
| --- | ---: | --- |
| 1 / 1 | 29 | 两侧待发段中断及各自冷却 |
| 0 / 1 | 5 | 两侧主动中断回调不同，均检查公共清理 |
| 0 / 0 | 27 | 核对是否覆盖清理函数，以及独立弹道的拥有者 |

五份不对称记录为 `etlchi-s2`、`halo2-s1`、`halo2-s3`、`whitw2-s2`、`whitw2-s3`。标志只统计主动中断配置，不代表两侧待发段存活率。

## Ghidra 复现

本机使用工作区内的 Ghidra 11.4.2 和 JDK 21。工程为 `_scratch/ghidra-project/AttackRanges_814b3bc4344cc46d.gpr`。按函数读取 `_scratch/ghidra-cache/814b3bc4344cc46d/<rva>.c`，方法名与范围见同目录 `meta.json`。合并文件为 `_scratch/fsm-review.c`。上述本机产物不入库。下列[79 个 RVA](../scripts/ghidra/attack-transitions-814b3bc4.rva)仅用于本文 DLL，换版请按符号重新定位。伪 C 可能将跳转的外部代码拼入函数，超出索引范围的部分需对照汇编。

```powershell
$env:GHIDRA_HOME = (Resolve-Path _scratch/ghidra_11.4.2_PUBLIC).Path
$env:JAVA_HOME = 'C:/Program Files/Java/jdk-21.0.7'
$client = 'D:/Program Files/Hypergryph Launcher/games/Arknights Game'
$rvas = Get-Content scripts/ghidra/attack-transitions-814b3bc4.rva
& 'D:/condaData/envs_dirs/env1/python.exe' -X utf8 scripts/ghidra_decompile.py --client-root $client --out _scratch/fsm-review.c --rva @rvas
```

只看个别函数可将最后的 `@rvas` 改成 `60adf0 604d70 60a840`。完整缓存命中时无需启动 Java，缺失的函数通过 `-process` 增量补齐。首次导入和缓存说明见[工具链文档](attack-cycle-automation.md#15-ghidra-反编译缓存)。
