# 攻速变化与技能切换的攻击衔接

取证使用热更 `26-11-27-15-08-30-14016618`。本文区分原版组件读数、客户端静态调用链与离线回放的攻击帧。首领轮 20 个逻辑帧每秒。版本哈希和资源输入见[同版解包记录](client-attack-timing-14016618.md)。

## 同一攻击形态内增加或移除攻速

1. `Entity.OnAttributeDirty`（`0x73a980`）在基础攻击间隔或攻速变化的分支中重算攻击间隔，并通过能力虚表槽 61 派发 `OnAttackTimeChanged`，调用点为 `0x73af05`。本版的 `MultiMeleeAttack` 直接落到 `AbstractAnimatedAbility.OnAttackTimeChanged`（`0xfc0870`）。`RangedAttack` 和继承它的 `RangedAttackWithExtraActions` 先走 `0xf99f40`，再调用相同的父类实现。
2. 对 `_timeMode = FROM_ATTACK_SPEED`，该回调重新计算能力的播放倍率，并在 `0xfc091b` 调用 `PeriodicTimer.ResetButKeepProgress`。剩余冷却按 `新周期 × 旧剩余 ÷ 旧周期` 换算，进度夹在 0 到 1。冷却和动作完成仍各有一道门槛。
3. 在已查的通用原生路径中，`DoUpdatePlaybackSpeed` 写能力的倍率字段。播放动画的调用在 `AbstractAnimatedAbility.OnCastStart`，而 `EasyToStartAbility.OnCastStart` 同时缓存本轮的动作总时长。后摇读取这份缓存减去实战已过时间。此次跟踪的攻速回调没有调用动画控制器的 `UpdateTimeScale`。据此回放普通路径时，本轮继续用起手倍率和缓存时长，下轮起手再用新倍率。自定义组件或 Lua 热修可能走额外路径。
4. `RangedAttack.OnAttackTimeChanged` 会在符合条件时转发给它跟踪的弹道。浮游单元 `MultiFunnelHitBehaviour.OnAttackTimeChanged`（`0xe0c3a0`）也调用 `ResetButKeepProgress`，因此独立攻击源可自行重算周期。应用规则时需识别实际弹道行为。

### 原版计时器实验

基础间隔 1.60 秒，从第 0 帧起手，表中的变化发生在对应帧完成计时更新之后。就绪帧由原版 `PeriodicTimer` 返回。完整战斗的下一轮还取决于起手检查和当前施法状态。

| 总攻速变化 | 变化帧 | 变化前剩余秒数 | 变化后剩余秒数 | 冷却就绪帧 |
| --- | ---: | ---: | ---: | ---: |
| 100 → 200 | 4 | 1.40 | 0.70 | 18 |
| 100 → 200 | 8 | 1.20 | 0.60 | 20 |
| 100 → 200 | 12 | 1.00 | 0.50 | 22 |
| 200 → 100 | 4 | 0.60 | 1.20 | 28 |
| 200 → 100 | 8 | 0.40 | 0.80 | 24 |
| 200 → 100 | 12 | 0.20 | 0.40 | 20 |

```powershell
python -X utf8 scripts/probe_attack_transitions.py --client-root 'D:/Program Files/Hypergryph Launcher/games/Arknights Game'
```

脚本也输出 `keep_elapsed` 作为模式挂载用的计时分支。同样在第 8 帧，100→200 的新剩余时间为 0.40 秒，200→100 为 1.20 秒。两种原版方法的结果可以用来区分事件到底进入攻速回调还是组件重新挂载。

### 莫菲丝 S3 的离线攻速切换回放

回放用同版烘焙事件、原版定点冷却计时器和已复核的首领轮帧内顺序。本轮动作沿用起手值，新动作使用变化后的攻速。变化时间统一选在第 8 帧全部处理完毕后。两列攻击帧表示 `OnAttack` 被协程消费并执行攻击的帧，飞行和伤害落点另计。

| 总攻速变化 | 本轮攻击帧 | 本轮结束帧 | 冷却就绪帧 | 下一轮起手帧 | 下一轮攻击帧 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 100 → 200 | 11 | 32 | 20 | 32 | 38 |
| 200 → 100 | 6 | 16 | 24 | 25 | 36 |

对照组第二次攻击在第 43 帧（保持 100）或第 22 帧（保持 200）。本次也把变化提前到第 4 帧。加速后的第二次攻击仍是第 38 帧，减速后的第二次攻击推迟到第 40 帧。此处用来验证共用状态机应独立推进动作与冷却。实战逐帧结果尚待采集。

## 开技与关技导致攻击形态切换

- 资源模板 `switch_mode_restart_fsm` 的挂载事件切到技能配置指定模式，移除事件恢复默认模式，两个动作的 `_restartFSM` 都为真。本版莫菲丝 S3、赤刃明霄陈 S3、荒芜拉普兰德 S2、霍尔海雅 S2 都引用该模板。以模式真正生效的帧为基准。陈 S3 还有前置技能能力序列，点击技能和模式切换需要分别记时。
- `SwitchMode.Execute`（`0x111a940`）转交给 `Unit.SwitchMode`，后者先停用旧模式再启用新模式。`Unit.OnSwitchMode`（`0xb47130`）在 `restartFSM` 分支执行状态机停止和启动，之后状态机按新模式重新判断攻击。`AttackState.OnEnter` 可以在确认目标后直接调用 `_StartAttack`。首个新攻击取决于模式变化事件在帧内的位置和新能力的就绪状态。
- 模式停用会卸载旧组件。`Ability.DoDetach`（`0x60adf0`）在拥有者仍有效且 `_interruptAbilityOnDetach` 为真时调用 `InterruptIfNot`。莫菲丝 S3 和陈 S3 的普通、技能攻击组件均设了该字段。对这条分支，若切换先于待处理的攻击事件，旧动作会中断，剩余攻击段随之取消。霍尔海雅 S2 的对应配置为 0，需要继续查状态退出及动画收尾。
- 新模式的攻击组件可能持有自己的冷却状态。`AbstractAnimatedAbility.DoAttach`（`0xfc0130`）在挂载时读取该组件当前周期，再调用 `ResetButKeepPastTime`。开关技能的帧模型需要保留各组件的计时器并跟踪是否确实挂载、取消或由技能额外重置。关技帧的旧攻击段、特殊收尾和普通攻击首帧需要各按对应技能路径核实。

## 计算器接入

公共调度器以**攻击形态、攻击组件、帧表**为输入。技能生效前后的形态可以共享一个组件，也可以绑定独立组件。形态描述基础间隔、重新挂载时怎样恢复冷却，以及后摇结束时能否提前清冷却。干员用 `frameAttack` 选择形态和实现出手回调。索敌、弹道、伤害与攻速来源仍走各自的正常入口。[公共调度器](../src/timing/attack-frame-schedule.ts) · [莫菲丝接入](../src/attack/builtin/operators/morphs.ts)

| 发生的事 | 调度 |
| --- | --- |
| 攻击起手 | 根据形态和总攻速读一行，安排各段出手、收招和下轮起手。表中同一帧可以有多段，按数组顺序执行。起手目标及技能归属随本轮计划保存。 |
| 攻速变化 | 保留当前轮各段出手和收招帧。用旧冷却进度及新行的冷却值更新下一轮起手，下一轮使用新行。这里用原版定点单位做一次换算，无需逐帧推进动画或冷却。 |
| 共用攻击组件的形态切换 | 当前轮走完原计划。新轮用新形态的行。两种形态基础间隔不同时，冷却按进度衔接。 |
| 换成独立且会中断的攻击组件 | 暂存旧组件的冷却并撤销它尚未执行的出手。首次挂载按就绪处理，重新挂载按该形态配置恢复已等时间或直接就绪。已出手的弹道继续结算。 |

数据按总攻速连续排列。每行依次是**稳态起手间隔、收招偏移、原始冷却、动作时长、出手偏移数组、稳态收招是否清冷却**。间隔和偏移用逻辑帧，原始冷却与动作时长用 Q32 秒。面板的间隔帧数读取稳态行。已有的属性管线每帧提供当前总攻速和基础间隔，调度器只读行、处理到期事件，并在切换时调整下一轮时间。[帧表格式](../src/timing/attack-frame-schedule.ts) · [生成表](../src/data/json/morphs-attack-frames.json)

同一套表结构适合固定攻速下能重复同一轮的单段和多段攻击。对新干员，先按默认皮肤和实际组件离线生成各形态的行，再用稳态、升降攻速、切换边界各一条独立样本核对。已经发出的段和攻击中断分别由出手回调与调度器负责。独立浮游攻击源、切换后仍在执行的旧组件、技能替换下一击及根据击中结果改变本轮段数的分支，需要各自验证和接入策略。

### 莫菲丝验证

本次接入 20 帧下携带 S3 的莫菲丝，覆盖普攻和 S3 各 581 行，总攻速 20–600。生成器对每行用同版资源、原版定点运算、Python 和 C 两份离线回放校验。30 帧、非整数总攻速和与表不同的基础间隔使用计算器现有的计时路径。跨帧率的攻击衔接、首挂就绪假设和关技帧的先后顺序仍需用正式客户端实战逐帧验证。

| 验证输入 | 计算器结果 |
| --- | --- |
| S3 总攻速 506、581、582 | 每轮依次 6、6、7 帧 |
| S3 在 F140 起手，F149 加速 112→124，F240 退到 112，F249 退到 100 | 零飞行时间下首五发为 F150、178、204、230、260。全部 21 发逐帧与原版 `PeriodicTimer` 和烘焙事件的独立回放一致。 |
| 100 攻速，F132 开技 | 取消原定 F139 的普攻出弹，S3 首发是 F143。 |
| 107 攻速，F772 关技 | 同帧待发的一发被取消，报表计 21 发。 |
| 102 攻速，目标在两格外 | F770 出弹，F772 关技，F774 命中仍归本次 S3。 |

### 重新生成与测试

使用与帧表指纹一致的已解包客户端及本地 C 编译器。版本和编译环境见[客户端资源记录](client-attack-timing-14016618.md)与[攻击循环生成工具](attack-cycle-automation.md)。生成器会校验 DLL 和元数据的 SHA-256。若重跑资源提取，请使用同版解码后的角色和技能表。

```powershell
$client = 'D:/Program Files/Hypergryph Launcher/games/Arknights Game'
python -X utf8 scripts/trace_attack_cycle.py char_4152_morphs --skill 3 --rank 7 `
  --client-root $client --tables '_scratch/client-preload-2026-12-02/live/decoded' `
  --out out/attack-cycle/morphs-s3.json
python -X utf8 scripts/build_attack_frame_profile.py `
  --trace out/attack-cycle/morphs-s3.json --client-root $client `
  --form normal 0 --form s3 2 --out src/data/json/morphs-attack-frames.json
node --test tests/attack-frame-schedule.test.ts tests/morphs.test.ts
```

同一生成器接受其他角色的 trace。`--form` 将引擎形态名称映射到资源模式编号。技能改基础间隔时，可给相应形态传入 `--base-interval`。生成器要求所选模式有单个可解析的攻击组件，并校验计时规则及组件更换时的中断条件。

### 赤刃明霄陈 S3 与霍尔海雅 S2

赤刃明霄陈属于外援，常规批量名单没有枚举她。计算器单独加载她的普攻和 S3 帧表，并在三个动画事件对应的逻辑帧分别结算伤害。以 S3 攻击起手为零点，540 总攻速为第 3、4、5 帧出手，每轮 6 帧。541 总攻速为第 2、3、4 帧出手，每轮 5 帧。开技剑气仍由单独的技能事件结算。

霍尔海雅 S2 使用无攻击剪辑的定时连发。原版播放倍率在无剪辑时保留 1，前摇取 `_preDelay` 和本轮时长的较小值，后八发各等一次 `_triggerDelta`。100 总攻速时，第 10–18 帧发射，每轮 32 帧。581 总攻速时为第 6–14 帧，每轮 15 帧。582–600 总攻速时为第 5–13 帧，每轮 14 帧。计算器读取稳态行安排发射和下一轮起手，关技后的待发段沿用原施放编号。跨形态的冷却交接和飞行时间仍按现有干员模型处理。

两张表当前用于 20 逻辑帧战斗，生成命令如下。火陈 trace 的生成参数为角色 `char_1050_chen3`、`--skill 3 --rank 7`，资源和客户端版本同上。

```powershell
python -X utf8 scripts/build_attack_frame_profile.py --client-root $client `
  --trace out/attack-cycle/chen3-s3-integration/trace.json `
  --form normal 0 --form s3 3 --out src/data/json/chen3-attack-frames.json
python -X utf8 scripts/build_attack_frame_profile.py --client-root $client `
  --trace out/attack-cycle/batch-expanded/traces/heyak-s2.json `
  --form s2 1 --out src/data/json/heyak-s2-attack-frames.json
```

## 逐帧核对口径

固定目标、朝向和版本，分别在前摇、两段连击之间、后摇、冷却就绪前一帧应用或移除攻速。技能切换以实际新模式生效帧为准，分别核对旧攻击事件之前与之后的切换。每条样本记录模式、出手与命中帧、施法结束帧、新旧冷却余量、下轮起手帧。原版计时器和静态路径能确定进度处理方式，完整战斗里同帧事件的先后及首击仍需单独采集。
