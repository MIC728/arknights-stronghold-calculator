# 卫戍首领战的步长、技能挂载和帧末事件

与[攻击切换审计](attack-transition-audit.md)使用同一份 PC GameAssembly.dll（SHA-256 前缀 `814b3bc4344cc46d`）。下文十六进制地址均为 RVA。静态调用链限定在原生实现，未覆盖热更新替换、个别派生类覆盖或实战输入延时。

## 步长从哪里来

1. AutoChessBattleConst 的静态构造器 b6bd50 在 b6bd91 读取 71ba5f0 的双精度常量（小端 9a9999999999a93f）。b6bd9b 调 6a5c150，乘 2³² 后用 cvttsd2si 截断，写入 DELTA_TIME_FP_IN_STEPMODE。
2. AutoChessGameManager.StartBattle 迭代器 c2cc20 在 c2ccfb、c2cd09 检查首领战且非训练，c2cd62 调 ReqChangeDeltaTimeFPInStepMode（666340）。6663b0 写入 BattleController 静态字段 +48，678990 读回，662f9b 使用。RestoreDeltaTimeScale（667730）读的是另一份默认值，不能外推到所有模式。
3. 在本机初始化客户端类并读取静态字段，得到 **214748364（0x0ccccccc）**。同一 DLL 的 double 转换得到 214748364，FP.One / 20 得到 214748365，float32 的 0.05f 转换得到 214748368。已有首领攻击帧表的 step 正确。

若单层 Buff 初始时长恰好为整数秒，步长无修正且仅自然到期，首次扣减帧为 K，则最后一次扣减在 K + ceil(初始 Q32 / step) − 1。15、20、30、32 秒分别扣 301、401、601、641 次。20 秒的第 400 次扣完还剩 320。挂载在 F 且当帧扣时，到期在 F+400。若从 F+1 开始扣，到期在 F+401。到期帧仍先检查旧模式起手，再由 Buff 清理决定哪些段能保留。

## 从触发请求追到首次扣减

| 入口 | 原生路径 | 相对于本人的 Buff 阶段 |
| --- | --- | --- |
| CastSkill 自动检查 | Character.OnTick abf770 → Unit b47380 → Entity 73e3f0 返回后，abfa91 调 BasicSkill.Tick 9cbb30 → 槽 +610 进入 9d30a0，先调 9caa30，再检查 9d31a4 的类型 2 和施放条件，走 +4a0 UseSkill | 已过，当次新挂载最早下帧扣 |
| 排队手动操作 | AppendTrigSkill 6d2910 → Drain 6d2c00 → 6d2e70 → 673640 → Character.OpTrigSkill abfd50，按分支走槽 36 或 37 | 663561 排空队列，位于 6633f4 对象更新后、6637cf 协程前。关闭 shouldQueueOps 时可直接执行，需另看调用点 |
| 卫戍代开 | bc2300 注册协程，bdd490 等待后经 bc5640 → bc5940 → bc5c30 调槽 36 | 恢复协程时已过。首次执行先等待，不能把注册帧算作首次扫描 |
| 下一击类 | NextAttackOrCombatSkill.UseSkill 9ece60 在 9eceb7 调 BasicSkill.Cast | 需回查触发该次攻击的位置。攻回、自回描述的是技力来源，不能据此判定挂载阶段 |

代开每轮等待 AsyncUtil.WaitForFixedSeconds（682550），71b8cb8 为 0.2f（cdcc4c3e），693ec0 换算为至少一帧。成功后给该角色设计数 10，之后十轮递减并跳过，第十一轮才可再试。2.2 秒仅为名义最短重试间隔。引擎现有重试门槛没有复现全局扫描相位，本轮保留。

UseSkill（9d3540）可直接 Cast，也可经过 SwitchToSkillState ac2ee0 → SkillState.OnEnter afe040 → _StartSkill afe630 → BasicSkill.Cast 9c6dc0 → DoCast 9d2210。还要追实际施法动作。即使 _waitForCasting 为假，f9cea0 仍有 yield 固定更新的路径（61c1f0）。因此不能由首次 MoveNext 推出已挂 Buff。

对 ActiveBuffAbility，追到 DoOnSpellStart f868f0 内 f86a54 → AddBuff 732cb0 / 732b50 → NewBuff 6db390。条件成立可立即 OnStart（6c7090），否则在首次 OnTick（6c75a0）补做，然后继续扣时。分别记下请求、实际挂载、属性生效和首次参与扣减的帧。跨角色挂载看接收者是否已 Tick，遍历中插入还要核对快照。

## 模式 Buff 首扣

6db390 经 6f2f00 取得 owner。对同版 DLL 用 [probe_battle_step.py](../scripts/probe_battle_step.py) 查 Entity 继承自 BObject 的 `<inited>k__BackingField`，偏移为 +24。已初始化的场上角色在 NewBuff 内立即进入 6c7090，派发启动事件、置 +1f9，不在这里扣时。6c75a0 才调用 6cd970 并扣减。上文代开协程中自挂的 Buff 已错过自己的 Tick，首次扣减是挂载后下一帧。

6c86ca 通过 Blackboard.TryGetFP 读 duration 到 +80。6c875e 调 48046d0，类型 1 原样返回，随后 6cd650 的敌人修正不适用于这些干员。6c878f 尝试读 remainingTimeKey，未命中则 6c879c 读 +80，6c87a3 写 +88。三份 trace 的 ActiveBuffAbility 均配置 switch_mode_restart_fsm、单层、lifeTimeType=1、durationKey=duration、空 remainingTimeKey，且 _updateLifetimeWhenSpellStart=0。按正常自挂、无外部强制移除或时间倍率计算。

| 资源输入（相对 out/attack-cycle） | 模式键 | 精锐样本相对挂载的结束帧 |
| --- | --- | ---: |
| chen3-s3-integration/trace.json | chen3_s3[switch_mode] | 401 |
| morphs-s3.json | morphs_s_3[mode] | 641 |
| batch-expanded/traces/heyak-s2.json | heyak_s_2[switch_mode] | 321 |

引擎将现有 cast 生效帧作为挂载帧 F，按 F+1 首扣计算，保留 F 当帧旧组件的冷却扣减。攻击态可重入，待机态从下一帧检查。此处没有测量玩家点击到挂载的延迟，也没有把所有技能请求移到帧末。仅启用上述 20 Hz 首领战模板，跨帧率窗口沿用旧时钟。回归测试验证的是调用链推算，尚无同配置实战录像逐帧校验。

## 同帧失效和重入

- 6f2ba0 创建排序双缓冲列表。6fa6e0 按 6d0290 返回的 onEventPriority 降序插入，同优先级新项排在旧项后。6ee650 的 Tick、LateTick 用 5d8a470 正向枚举，6f1610 的结束检查用 5d8a850 逆向枚举。因此清理是低优先级先，同级后挂先清。
- 最后一层自然到期时，MarkFinish（6c18f0）先派发事件 111，6c1a80 清 +200，6c1a8b 调 6cec30。原本启用的属性修改器可在 6ceec9 调 RemoveModifier（684700）。因此通常在第一轮就撤销属性，早于 OnFinish（6c4a00）事件 1。不能只按结束回调的先后推断重入时的攻速。
- [独立计时器](../src/timing/buff-expiry.ts)只接受单个实体本次可扣时的快照，调用方提供唯一挂载序号，下一帧移除已结束项。[边界测试](../tests/buff-expiry.test.ts)将它与攻击调度器串接。尚未接管全局技能窗口，不能直接拿全队简化 Buff 数组排序。强制删除、刷新、叠层及回调修改列表需单独处理。

## 同步起手和帧末动画

6915e0 在入队前执行 693250，嵌套迭代器可同步执行到真正挂起。691460 在遍历前从 +20 复制到 +28，本轮中途新增的协程不会被本次遍历再次恢复。调度器 start 立即消费偏移 0 的段，回调切走旧动作后立即退出。无动画事件也可能有计时等待。

6637cf 协程后，66387e 调 ObjectManager.OnLateFixedUpdate（95b7e0）。Unit.OnLateTick b46280 在 b46366 推进动画，CharacterAnimator 620550 → SpineAnimator 645810 → BakeMuzzleController 6876f0 → 68792a 检查事件 6883b0。fcc253 将收到的事件记入标志。F 帧末派发的事件最早在 F+1 的协程阶段消费，期间若卸载则取消待发段。稳态帧表记录消费偏移，不能重复加一。以后实现动态动画变速或暂停时需分别保存动画进度和待消费事件。

## 复现

先按[审计文档](attack-transition-audit.md#ghidra-复现)设置环境并生成主干伪 C，再运行补充清单。原生探针需使用对应版本客户端。

```powershell
$rvas = Get-Content scripts/ghidra/battle-phases-814b3bc4.rva
& 'D:/condaData/envs_dirs/env1/python.exe' -X utf8 scripts/ghidra_decompile.py --client-root $client --out _scratch/phase-review.c --rva @rvas
& 'D:/condaData/envs_dirs/env1/python.exe' -X utf8 scripts/probe_battle_step.py --client-root $client
node --test tests/attack-restart.test.ts tests/buff-expiry.test.ts
```
