# 攻击循环流水线：自动化工具

`docs/attack-cycle-pipeline.md` 描述的是设计；本文记录**落地后的工具、缓存和回归**。目标是让"新增一个干员技能"从十几分钟的手工定包、提取、写回放，变成一条命令。

## 1. 一条命令

```powershell
python -X utf8 scripts/attack_cycle.py char_4037_demetr --skill 1 `
  --client-root "D:/Program Files/Hypergryph Launcher/games/Arknights Game"
```

产物写到 `out/attack-cycle/<短名>-s<技能>/`（`char_4037_demetr` → `demetr-s1`）：

| 文件 | 内容 |
| --- | --- |
| `<slug>.json` | 资源 trace（组件、动画重映射、烘焙事件、原生方法地址），默认复用 |
| `intervals.csv` | 10–600 攻速逐点回放：事件派发/消费帧、施法结束帧、剩余冷却、是否清零、起手来源 |
| `frames.csv` | 100–600 的 `aspd,frames` 导出表（与批量同格式） |
| `<slug>-relative-damage.png` | 相对伤害曲线（100 攻速基准）+ 理想线 |
| `summary.json` | 命中的攻击节点、分支、事件、动画长度、锚点结果、关键行 |

常用参数：`--rank 7`、`--aspd 10:600`、`--fps 20|30`、`--object <pathId>`（覆盖节点解析）、`--anchor 100:16,600:3`、`--check`（锚点不符即失败）、`--force`（重跑 trace）、`--no-plot`。

只调图时不必重跑回放：

```powershell
python -X utf8 scripts/plot_attack_cycle.py `
  --csv out/attack-cycle/demetr-s1/intervals.csv `
  --out out/attack-cycle/demetr-s1/demetr-s1-relative-damage.png `
  --interval-panel
```

## 2. 文件与职责

| 文件 | 职责 |
| --- | --- |
| `scripts/client_index.py` | 扫描匿名包，建立 `assetPath → {bundle,pathId}` 索引；按资源版本哈希缓存 |
| `scripts/baked_events.py` | 解析烘焙事件 FlatBuffer（逐朝向的事件名/时间），供 trace 和回放共用 |
| `scripts/trace_attack_cycle.py` | 原资源提取；新增 `--baked/--no-baked`、`--baked-skin`，输出 `bakedEvents` |
| `scripts/native_probe.py` | 调用同版 DLL 的定点运算、攻击间隔、半帧判据、`PeriodicTimer`（原 `probe_intervals.py`） |
| `scripts/attack_replay_core.c` | 逐帧自动机（C），支持最多 16 段的动画事件或定时连发 |
| `scripts/attack_replay.py` | 读 trace → 选节点 → 定分支 → 编译/加载 C → 逐攻速回放；Python 自动机逐帧对照 |
| `scripts/plot_attack_cycle.py` | 只读 CSV 画图 |
| `scripts/attack_cycle.py` | 编排：trace 缓存 → 回放 → CSV/PNG/summary → 锚点；支持 `--batch` |
| `scripts/check_attack_regressions.py` | 跑 `out/attack-cycle/regressions.json` 里的全部锚点 |
| `scripts/ghidra_decompile.py` | 按 RVA 反编译并缓存（Ghidra headless） |

## 3. 资产索引

```powershell
python -X utf8 scripts/client_index.py build   --client-root <client> [--force]
python -X utf8 scripts/client_index.py lookup  --client-root <client> bakemuzzledata/character/char_4037
python -X utf8 scripts/client_index.py status  --client-root <client>
```

- 只扫两个匿名包目录：`PersistentData/Bundles/anon`、`StreamingAssets/AB/Windows/anon`。烘焙动画、剧情文本等热更资源都在这里；具名包按已知路径直接取，无需索引。
- 键是 `hot_update_list.json` 的 sha256 前 16 位，版本更新后自动失效并重建。
- 本版索引：13,209 个资源，缓存于 `_scratch/client-index/050137925e2c636f.json`。
- 一次性成本约 1–2 分钟；此后查找是 O(1)。之前每个干员都要盲扫 166 个包，这是最大的时间坑。

## 4. trace 的 `bakedEvents`

`trace_attack_cycle.py` 现在把战斗实际加载的烘焙表并入同一份报告：

```json
"bakedEvents": {
  "bundle": "Arknights_Data/StreamingAssets/AB/Windows/anon/b5c9439b....bin",
  "path": "dyn/gamedata/bakemuzzledata/character/char_4037_demetr_defaultskin.bytes",
  "pathId": "-5460931706546008474",
  "bytes": 21690,
  "payloadSha256": "3912b1e5...",
  "clips": {"Skill_1": {"Front": {"events": [...]}, "Back": {...}}},
  "missingClips": []
}
```

索引缺失时只给 warning，不影响其余 trace；回放会再尝试用索引补。

## 5. 攻击节点解析

一个技能里常同时存在普攻、技能攻击、结束动画等多个带 `_animKey` 的能力。选择规则：

1. 优先 `modes[].attacks[].object` 指向的节点，并使用该表里的动画重映射（`animationOverrides`）。
2. 其余按分数：技能预制件 +10、`_additionalTimes` +5、`_atkScaleKey` +3、`_waitForAttackEvent==1` +2、`_cooldownKey` +1。
3. `--object <pathId>` 可强制指定；`summary.json` 会记录 `object`、`animKey`、`rawAnimKey`、`animKeyRemapped`。

这一步修过两个真实坑：

- **逻各斯 S3**：节点序列化的 `_animKey` 是 `Attack`，角色模式把它重映射成 `Skill_3_Attack`。只看 `tree._animKey` 会漏掉该节点，最后错选到 `Skill_3_End`（1.1667 秒）。现在按模式表取有效动画键。
- **逻各斯普攻**：有效键是 `Attack`，但 Spine 与烘焙表里的实际剪辑名是 `Attack_1`（`animations.keyToName = {"Attack": "Attack_1"}`）。现在节点解析和烘焙读取都先过别名表，否则会误判为"没有动画事件攻击能力"。
- **莫菲丝 S3**：`Attack` 与 `Skill_3_Loop` 两个节点分数相同，原先按字典序选中了普攻。现在模式表命中给 +20，选中 `Skill_3_Loop`。

## 6. 回放分支

| `timingRoutes` / 配置 | 分支 | 状态 |
| --- | --- | --- |
| `preDelay=animation_event`，无追加 | `single_event` | 已支持（莫菲丝 S3、逻各斯 S3、凛御银灰 S3） |
| 攻击能力没有可读动画剪辑 | `no_event`：命中取施法开始，后摇 = 冷却 | 已支持，`model` 证据；与理想帧数差 ±1 |
| `additionalAttacks=per_hit_animation_event` | `per_hit_animation_event`，事件数 = `_additionalTimes + 1` | 已支持（贝洛内 S1）；默认按"无连击"过滤 |
| `additionalAttacks=trigger_delta` | 按 `_triggerDelta` 定时追加 | 未支持，明确报错 |
| 无攻击剪辑且固定前摇、定时追加 | `fixed_timed_volley`，首发前摇取配置值与本轮时长的较小值，余段各按定时等待 | 已支持霍尔海雅 S2；带剪辑的固定前摇与其他追加组合需分别确认 |
| `projectileGate=true` | 等弹道失效/回调 | 未支持 |
| `_resetCdStrategy=2` | 单帧判据 | 未支持（需要 `deltaPlayTimeFP` 输入） |

事件消费按 `MultiEventListener.ConsumeNext` 每 tick 一个；最后一个事件消费后才计算后摇。只消费名为 `OnAttack` 的烘焙事件：同一个剪辑里的特效事件（如凛御银灰 S3 的 `OnActivateEffect`/`OnDeactivateEffect`）不参与攻击循环，Front/Back 可以不同。技能切换到另一形态时（凛御银灰 S3 的模式 1），按模式表重映射后的动画键（`Skill_3_Combat`）建模。`summary.json` 的 `branch` 字段会写清用了哪条，批量扫描时可直接统计覆盖率。

## 7. 计时口径

- 攻击间隔：`base × 100 / clamp(攻速, 10, 600)`，`base` 取 `characterBaseAttackSeconds`。
- 播放速度：`scale = max(cooldown / clip, 0.1)`；`_maxAnimScale >= 0` 时再夹一次（可减速时上限为 `min(2.5, _maxAnimScale)`）；喂给动画的速度是 `1/scale`。`_maxAnimScale = -1`（贝洛内）表示不夹上限。
- 后摇：`duration − 已过时间`，其中 `duration = scale × clip`；等待帧数 `max(1, RoundToInt(postDelay / step))`。
- 清零：回放对所选能力先检查动作时长与冷却是否相等，再按策略判断。策略 1 用 Unity 固定步长半帧（扣除容差后约 `0.01665665` 秒），策略 3 用就绪容差。子能力清零不能直接推断外层能力组就绪。见[能力组复核](attack-group-audit.md)。
- 首领轮 `step = 0.05`（20 fps）；`--fps 30` 时用 Unity 默认步长。
- 就绪容差、取整、比较全部调用同版 DLL（`scripts/native_probe.py`），不在 Python 里重写。

## 8. 缓存

| 对象 | 位置 | 失效条件 |
| --- | --- | --- |
| 资产索引 | `_scratch/client-index/<versionHash>.json` | `hot_update_list.json` 变化 |
| trace | `<slug>/<slug>.json` | `--force` |
| 回放 DLL | `_scratch/attack-replay/core-<sourceHash>.dll` | C 源码变化 |
| Ghidra 反编译 | `_scratch/ghidra-cache/<dllHash>/<rva>.c` | DLL 变化 / `--refresh` |

## 9. 回归

`out/attack-cycle/regressions.json` 按干员登记技能、trace 路径、锚点和证据等级（`validated` = 有参考/实测，`resource` = 仅静态回放）：

```powershell
python -X utf8 scripts/check_attack_regressions.py `
  --client-root "D:/Program Files/Hypergryph Launcher/games/Arknights Game"
```

本版结果：

```
char_4152_morphs  S3  single_event            100:32 492:7 493:8 505:8 506:6 581:6 582:7 600:7  ok [validated]
char_4133_logos   S3  single_event            581:6 582:7 600:7                                      ok [validated]
char_4037_demetr  S1  per_hit_animation_event 100:16 200:8 300:5 400:4 500:3 581:3 600:3              ok [resource]
char_1045_svash2  S3  single_event            100:24 200:12 300:8 400:6 500:5 581:4 600:4             ok [resource]
```

贝洛内 S1 的 `500:3` 是连续回放同一技能节点的资源锚点。它没有测试普攻外层组，也没有测试四次普攻接一次 S1。改回放内核（`attack_replay_core.c` / 分支解析）后必须跑这一条，并另查实际循环。

## 10. 批量

`scripts/attack_batch.py` 按 roster 枚举「普攻 + S1..S3」，先做轻量 trace（`--no-native`），再分类、回放、导出。

```powershell
python -X utf8 scripts/attack_batch.py `
  --client-root "D:/Program Files/Hypergryph Launcher/games/Arknights Game" `
  --out out/attack-cycle/batch-expanded --jobs 4 --include-per-hit --facing Front
```

输出（默认 `out/attack-cycle/batch/`）：

| 文件 | 内容 |
| --- | --- |
| `frames-all.csv` | 宽表：行 100–600，列 = 干员+技能，值 = 攻击帧 |
| `frames/<slug>.csv` | 单个组合的 `aspd,frames` 表 |
| `events/<slug>.csv` | 逐段攻击的起手间隔、各段消费帧和收招帧，偏移从本轮起手计 |
| `manifest.json` | 每条组合的状态、排除原因、分支、动画键、证据 |
| `batch-summary.csv` | 一行一条组合的扁平汇总 |
| `traces/<slug>.json` | 轻量 trace 缓存 |

过滤条件（不满足即跳过，并写入 `manifest.json`）：

| 条件 | 判定 |
| --- | --- |
| 攻击事件 | 默认导出 `single_event`。加 `--include-per-hit` 后同时导出已支持的逐段事件连击，并写逐段表 |
| 非顺发 | 必须存在等待动画事件的前摇和 `OnAttack` 烘焙事件；纯增益/无攻击动画的技能自然跳过 |
| 无浮游单元 | 脚本类名含 `Funnel`/`Summon`/`Spawn`，或技能 `_extraAbilities` 指向这类能力时跳过 |
| 攻击选择器 | 提取 `_abilities` 和 `_abilityConfigs` 的子能力，解析模式重映射与美术别名。批处理在整数攻速点比较候选的出手、收招和起手间隔（薇薇安娜 S2 只比周期）。父组独立计时，仇白和丰川祥子的远程与近战分别生成断点。兄弟节点整数比较不覆盖小数档分叉或跨组件切换 |
| 朝向 | 默认要求各朝向的事件一致。`--facing Front` 允许使用正面事件，存在差异时在清单记录所用朝向 |
| 计时可复用 | `trigger_delta`、固定前摇、弹道等待、非半帧重置策略跳过 |

本版实测（资源版本 14016618，roster 76 人，289 条组合）：

```
ok 232 / skipped 57 / replay_error 0
```

- 冷启动（含 289 条轻量 trace）约 5.7 分钟（`--jobs 4`）；trace 缓存后 0.1 档全量约 2 分钟。
- 交叉校验：逻各斯 S3 在 100/581/600 为 32/6/7；凛御银灰 S3 为 24/4；贝洛内 S2 为 16/3。
- 原先过滤掉的 7 条逐段连击均已导出。攻击节点筛选更新后，奥尔佳 S1、怒潮凛冬 S3、赫拉格 S1 也导出逐段表，共 10 张。玛恩纳 S2 按技能黑板的 0.3 秒基础间隔加算生成，清单保留调整值。
- 焰尾 S1/S3、维伊 S1/S2、贝洛内 S3 补齐攻击剪辑。焰尾与贝洛内的 S3 候选剪辑均通过 501 档对照。维娜·维多利亚 S2、归溟幽灵鲨 S3 使用正面烘焙事件，清单标记 `conflict`。
- 塔露拉 S3 的技能模式没有常规攻击组件，伺夜 S1/S2 选中的是施法动作，玛恩纳常态是待机，这些组合继续跳过。
- 扩展批次将薇薇安娜 S2、霍尔海雅 S3 和黍 S3 定位到各自的技能模式。后续定点批次补入前两项，黍 S3 的候选时序仍有差异。
- `no_event`（无动画事件）8 条：伺夜普攻、可露希尔 S3、斯卡蒂 S0–S3、鸿雪普攻、艾雅法拉 S3。命中取施法开始、后摇 = 冷却；与 `ceil(base×100/攻速/0.05)` 相比约一半档位差 ±1（如斯卡蒂 262/501），不是理论帧数，证据标 `model`。
- 艾雅法拉 S3 用 `Skill_Loop`（无 `OnAttack`），基础间隔 `1.6 − 1.1 = 0.5` 秒。400–428 攻速为 4 帧，429 起回到 3 帧；其余档位与"借用普通 Attack 事件"的算法一致。原因是 400–428 时第 2 帧结束还剩 `0.0168–0.025s`，高于 `0.01665665` 的半帧清零线，要多等一帧。
- 艾雅法拉普攻走真实 `Attack` 事件（1.2 秒，`OnAttack` 0.6667 秒），不需要按无事件处理。437、493、506、582 的半帧边界与莫菲丝 S3 的已验证锚点一致；427 的 8→9 是剪辑/事件差异带来的额外边界。区间为 427–436=9、437–492=7、493–505=8、506–581=6、582–600=7。
- 仇白两种近战动作共用父组，远程独立。100 和 600 攻速分别为 26、6 帧；500 攻速远程 5 帧、近战 7 帧。
- `frames-all.csv` 共 502 行（表头 + 501 档），233 列（`aspd` + 232 个组合）。

### 0.1 攻速与精确断点

- `frames/<slug>.csv` 覆盖 **20.0–600.0** 共 5,801 行；`frames-all.csv` 仍是 100–600 的 501 行整数宽表。小数档由编译后的 C 自动机计算，整数档再跑一遍 C + Python 双实现校验。
- 每组合另写 `breakpoints/<slug>.json`：按真实断点分段存储稳态帧数。主批次 232 条组合平均 222 段；任意小数攻速（含 105.60000000000001）直接二分命中，不做就近取整。
- 阶段 1 基线（`scripts/check_attack_aspd_tables.py --full`）是 double 基础的历史快照；改成 `FP.FromFloat` 后，加法形态的 `.5` 端点（烛煌 S3、Mon3tr S3 等）按导入后门禁和客户端反汇编为准，不再以旧基线做 0 差异。
- 导入：`python -X utf8 scripts/import_attack_cadence.py --batch out/attack-cycle/extras --batch out/attack-cycle/priority-frames --batch out/attack-cycle/batch-expanded --batch out/attack-cycle/batch`。导入 253 条组合、101 张去重表。[能力组计时](attack-group-audit.md)在回放时生效，导入校验另用子动作收招帧和父组就绪帧核对完整周期。
- 导入后门禁：`python -X utf8 scripts/check_attack_imported_tables.py --client-root "<客户端>"`。量化后的表复跑 2,436,420 个 0.1 格点、262,920 个叙拉古 `100 + 0.8k` 点、232,218 个 profile 点（20–60 按 0.002）、16,603 个单技能点，0 差异。
- TS 侧 `BigInt + Math.fround` 对拍：`tests/attack-timing-math.test.ts` 直接校验 9 个形态 × 5,801 行 = 52,209 组 Q32 冷却/时长，逐 bit 一致；冷却用组合/形态上的 `baseQ32`（`FP.FromFloat` 或加法形态的 FP 和），不取整攻速时才压到 Q32 除法与 float32 舍入边界。
- 攻速超出 20–600 时按客户端夹取（`600.5 → 600`、`19.9 → 20`），`interval` 也必须对应夹取后的值，否则退回公式；单测在 `tests/attack-cadence.test.ts`。
- 运行时表不逐行存 `cooldown`/`duration`，只存离散行和 `clipSeconds`/`maxAnimScale`/`affectedBySlowDown`；Q32 冷却和动作时长在运行时重算，`tests/attack-timing-math.test.ts` 已对 52,209 行做逐 bit 对拍。
- 历史说明：客户端 `hot_update_list.json` 曾从 `14016618` 漂到 `85827892`，现已升级并完成 `26-12-16-17-03-02-23582173` 全量重导（见下节 `0.2`）；`GameAssembly.dll` 与 `global-metadata.dat` 的 SHA-256 始终未变。

### 0.2 资源版本 26-12-16-17-03-02-23582173 全量重导记录

- **版本与索引**：客户端 `versionId` 为 `26-12-16-17-03-02-23582173`，冻结烘焙索引 `_scratch/client-index/ca7affb71fb2fe71.json`。`GameAssembly.dll`（`814b3bc4344cc46df5d1e0b5817acb41510f46d22e611c509688e9829e660c81`）与 `global-metadata.dat`（`b441c2bcee7b8fd309894239156ebff019d36cf76180901f45a8a231e99b0084`）SHA-256 与 `14016618` 完全一致。
- **备份位置**：`_scratch/attack-cycle-14016618-bak/`，保留旧版 `attack-cadence.json`（269,260 字节）、旧索引 `050137925e2c636f.json`（2,592,891 字节），以及迁出的旧批次目录 `batch`、`batch-expanded`、`priority-frames`、`extras`。
- **脚本最小变更**：
  - `scripts/attack_replay.py`：`projectileGate` 白名单新增 `("char_472_pasngr", 0/1)`（与 `lemuen:0/1` 一致）；`clip_seconds(..., client=None)` 为 `("char_4193_lemuen", 0)` 缺失的 `Attack_Loop` 补充从 `trace_attack_cycle.Resources` + `read_animations` 回读（经 `_scratch/ark-il2cpp/unitypy`），导出的 `lemuen-s0.csv` 与 `14016618` 备份逐字节一致（SHA-256 `9f2af22950d685c339ac4919107cbf4d1e9cc39de1a0b154b0c92bd0339129df`）。
  - `scripts/attack_batch.py`：`host_only` 扩展至 `char_4054_malist` S0/S1/S2（S2 匹配 `-7100181449093169718`）。
  - `scripts/import_attack_cadence.py`：`NEXT_ATTACK_ABILITIES` 改为 `(char, skill)` 元组键，覆盖 `demetr:1`、`blkkgt:1`、`malist:2`（`pasngr:1` 仅含 Mode 0，`resolve_ability` 直接选用 Mode 0 `3336707393182281205`，沿用 `surtr:1` 约定）。
- **三批次导出结果**（旧重复目录 `out/attack-cycle/batch` 未重建，覆盖已由 `batch-expanded` 包含）：
  - `out/attack-cycle/extras`：6/6 `ok`（含 `lemuen:0`）。
  - `out/attack-cycle/priority-frames`：16/16 `ok`。
  - `out/attack-cycle/batch-expanded`：289 条组合（76 人），248 `ok` / 41 `skipped` / 0 `replay_error`。
- **合并导入与差异**（`extras` + `priority-frames` + `batch-expanded` → `src/data/json/attack-cadence.json`，272,449 字节）：共 **78 名干员、259 条组合、236 条匹配目标形态（`matches=true`）、103 张去重表**（旧版 `14016618` 为 77 人、255 条组合、102 张表）。与旧版对比 **0 条已有组合变更**；新增 5 条（均 `matches=true`）：`char_4054_malist:0/1/2`（`1.3s`，`baseQ32: 5583457280`）与 `char_472_pasngr:0/1`（`2.3s`，`baseQ32: 9878424576`）；移除 1 条：`char_4211_snhunt:1`（旧版已为 `matches=false`，运行时 `src/data/attack-cadence.ts` 本就不使用，现因 `selector attack variants have no readable clip: ['']` 跳过）。
- **导入后门禁**：`python -X utf8 scripts/check_attack_imported_tables.py --frozen-index _scratch/client-index/ca7affb71fb2fe71.json` 通过（0 差异）：校验上述 3 个活跃批次共 247 条 `(batch, combo)` 匹配记录（`1,432,847` 个 cadence 0.1 格点、`154,622` 个叙拉古 `100 + 0.8k` 点）、`309,624` 个 profile 格点与 `16,603` 个 special 格点；`scripts/check_attack_regressions.py` 全部锚点复现（`morphs:3`、`logos:3`、`demetr:1`、`svash2:3`）。

`scripts/attack_cycle.py --batch pairs.txt` 仍保留，用于"已知干员:技能 列表"的定点导出。

### 导入计算器

```powershell
python -X utf8 scripts/import_attack_cadence.py `
  --batch out/attack-cycle/followup-frames `
  --batch out/attack-cycle/priority-frames `
  --batch out/attack-cycle/batch-expanded --batch out/attack-cycle/batch
```

导入器用 `manifest.json`、单组合 CSV 和同名 trace 核对干员 ID、技能槽、客户端版本、100–600 的整数档位和形态。可合并同一版本的多个批次。重复条目优先采用匹配目标攻击形态的数据，匹配情况相同时采用命令中靠前的批次。生成物为 `src/data/json/attack-cadence.json`，相同的 501 档数组共用一份数据。计算器及前端直接读取该文件。

四个批次合并后保留 250 条曲线，其中 218 条的攻击组件和动画键匹配目标形态。普攻匹配模式 0，技能若声明其他攻击模式则匹配相应的非零模式。战斗运行时还会核对 20 帧、总攻速档位和计算所得基础间隔。

批量表在每次起手时给出到下一轮的间隔，具体命中、弹道和技能行为由干员模型结算。需要为当前轮保留出手、收招及冷却转换信息时，使用莫菲丝采用的[完整时序表](attack-transition-timing.md#计算器接入)。详情面板的秒数由实际模拟帧数换算。

#### 定点批次

```powershell
$attackForms = @(
  'char_4179_monstr:3', 'char_618_acrbot:1', 'char_291_aglina:2', 'char_437_mizuki:2',
  'char_1040_blaze2:2', 'char_4055_bgsnow:3', 'char_180_amgoat:3', 'char_332_archet:3',
  'char_129_bluep:2', 'char_4098_vvana:2', 'char_4098_vvana:3', 'char_4027_heyak:3',
  'char_4152_morphs:2', 'char_1050_chen3:1', 'char_1050_chen3:2', 'char_1045_svash2:0',
  'char_4244_tocka:0', 'char_1035_wisdel:0', 'char_4182_oblvns:0'
) -join ','
python -X utf8 scripts/attack_batch.py --client-root "<client>" `
  --forms $attackForms --include-per-hit --jobs 4 --out out/attack-cycle/priority-frames
```

- 19 项中 16 项通过导入。技能基础间隔按实际模式和技能黑板生成。凛御银灰和冻河普攻走无剪辑定时组件，四名普攻的模式变体均通过 501 档对照。
- 薇薇安娜 S2 的单击和双击共享起手间隔，逐段偏移由干员模型结算。莫菲丝 S2 只导入本体攻击周期，赤刃明霄陈 S2 只导入返场后的常规攻击周期。
- 安洁莉娜 S2 已修正基础间隔倍率 ×0.15。已确认独立预制件的 `Skill1_Loop` 在原片第 7 帧派发 `OnAttack`，攻击组件自身的动画键为空。两帧循环仍需验证技能循环动画与超时的竞争，计算器使用带通用三帧下限的公式。
- 初次回放中艾雅法拉 S3 在 400–428 攻速得到 4 帧，触发参考值校验。后续批次已修正该分支。

#### 暴躁铁皮 S1 曲线复核

R4、R7 都把基础间隔从 1.60 秒减为 1.00 秒，并继续使用模式 0 的 `Attack`。资源中的 `_attack` 和 `_combat` 两个节点在 501 档上的出手、收招、清冷却和起手间隔一致。用原版 `PeriodicTimer` 逐帧推进冷却后，501 档均复现了已导入的间隔。

| 总攻速 | 首击帧 | 收招帧 | 收招时剩余冷却 | 下一轮起手帧 |
| ---: | ---: | ---: | ---: | ---: |
| 444 | 2 | 5 | 0 | 5 |
| 445 | 2 | 4 | 0.024719 秒 | 6 |
| 461 | 2 | 4 | 0.016920 秒 | 6 |
| 462 | 2 | 4 | 0.016450 秒 | 4 |
| 571 | 2 | 4 | 0 | 4 |
| 572 | 2 | 3 | 0.024825 秒 | 5 |
| 600 | 2 | 3 | 0.016667 秒 | 5 |

动作收尾按首领轮的 0.05 秒步长取整。策略 1 的清冷却判据走 `MathUtil.IsInHalfFrame`（`0x6a43470`），读取 `GlobalConsts` 的 Unity 固定步长半帧，实际判定约为 0.016657 秒。冷却未清零时，角色状态机先判断能否起手，再更新能力冷却。因此 445 的收招早了一帧，下一轮反而晚一帧。复核采用同版客户端原生计时器和资源回放，完整对局尚无逐帧录像。

#### 补充批次

```powershell
python -X utf8 scripts/attack_batch.py --client-root "<client>" `
  --forms 'char_129_bluep:2,char_180_amgoat:3,char_1038_whitw2:0,char_1038_whitw2:1,char_1038_whitw2:2,char_1038_whitw2:3,char_1040_blaze2:3' `
  --jobs 4 --out out/attack-cycle/followup-frames
python -X utf8 scripts/probe_attack_transitions.py --client-root "<client>" --base-interval 1.3 --locked-funnel
```

- 蓝毒 S2 的 `MultiRangedAttack.DoSetData`（`0xf93330`）将 `attack@times - 1` 的非负值写入 `_additionalTimes`，`CheckAnotherSpell`（`0xf92710`）先用这个字段判定是否追加。计算器使用 R4、R7，两档的字段均为 1，均按一轮射击导表。R8–R10 的字段为 2，需要追加分支。
- 艾雅法拉 S3 的 `Skill_Loop` 无 `OnAttack`。攻击组件使用 0.50 秒的基础间隔，`WaitForNextEvent`（`0xfce6b0`）等到超时才发射，后摇仍至少占一帧。新回放在 100、399、400、600 攻速分别为 11、4、3、3 帧。400 和 600 两档与参考表一致。已有旧 trace 可加 `--force` 更新循环动画证据。
- 荒芜拉普兰德四张帧表只描述本体，由 `manifest.json` 的 `hostOnly` 标记。本体普通、S1、S2、S3 分别从自己的模式导出。常态狼仍跟随本体发射，已经发射的狼弹道保留原本技能归属。
- S2 和 S3 的锁敌狼走 `MultiFunnelHitBehaviour`，原版把 `attackTime - 一个逻辑步长` 交给独立的 `PeriodicTimer`。20 帧下将 100–600 的整数攻速周期预先计算，501 档均与原版计时器一致。520 攻速下，S2 本体 5 帧一轮，锁敌狼稳态 4 帧一次。开技到首次锁定的时间使用现有模型，已锁定狼的攻速变化当前从下一周期取新值。
- S1 狼继续使用现有的间隔估计。S3 追击抵达单独计算，范围伤害保持每秒一次。
- 烛煌 S3 走模式 3 的单发定时攻击组件 `-3061221568776543495`。基础间隔为 `1.6 − 1.3 = 0.30` 秒，攻击键为空，`Skill_3_Loop` 是片段结束后的待机循环。前摇按原版固定等待处理，等待至少占一帧。100、240、258、600 总攻速分别为 6、4、3、3 帧。首领战按表安排稳态发射间隔，0.30 秒弹道、灼燃补弹与末发落地由技能模型结算。

## 11. 新增干员清单

1. `client_index.py build`（只需在客户端更新后做一次）。
2. `attack_cycle.py <charId> --skill N`；若报 `UnsupportedBranch`，看 `timingRoutes` 属于哪条未支持分支。
3. 节点选错时用 `--object <pathId>`，并把该规则补进 `resolve_ability` 的评分。
4. 用 `--anchor` 填已知参考帧；确认后写进 `regressions.json`。
5. 跨组件复用同一分支时，补一条 `evid` 说明来源。

## 12. 性能（本机实测）

| 步骤 | 耗时 |
| --- | --- |
| 索引（一次） | 1–2 分钟 |
| trace（含烘焙事件） | 40–70 秒 |
| 591 档回放 + Python 对照 | 约 2 秒 |
| 画图 | <1 秒 |
| 回归三条 | 约 5 秒（trace 已缓存） |

之前一个干员 8–12 分钟，主要耗在盲扫包和手写回放；现在索引就绪后 1–2 分钟。

## 13. 已知限制

- 仍是**静态回放**：资源 + 原生方法，没有实战逐帧录像。`evidence` 字段区分 `validated` / `resource`。
- 低攻速且存在播放速度上限时，`duration = scale × clip` 与 `get_cooldown` 的取值可能不同（莫菲丝 <100 攻速）。当前沿用已验证实现的写法，100 及以上不受影响，低攻速段待实战核。
- 陈 S3 这类"多段 + 定时追加"的完整结算仍未接入；文档已标注其参考值待复核。
- 独立攻击源（浮游单元）未接入。

## 14. 一次性投入：Il2CppDumper 修复

原失败不是注册缺失，而是 v6.7.46 对该客户端 metadata v29 的布局假设错误：`Il2CppTypeDefinition` 实际 92 字节（多一个 int，counts 在 `+68`），工具按 88 字节解析，`typeDefs.Length` 偏大，`FindMetadataRegistrationV21` 返回 0。

修复方式：把 typeDef 表压成工具期望的 88 字节布局，写一份**补丁副本**（原文件不动），再正常调用：

```powershell
python -X utf8 scripts/il2cpp_metadata_patch.py `
  --source "<client>/Arknights_Data/il2cpp_data/Metadata/global-metadata.dat" `
  --out "$env:TEMP/global-metadata-fixed.dat"

& "<il2cppdumper>/Il2CppDumper.exe" `
  "<client>/GameAssembly.dll" `
  "$env:TEMP/global-metadata-fixed.dat" `
  "<output-dir>"
```

产出（temp，未入库）：`dump.cs`（84.5 MB）、`il2cpp.h`（147 MB）、`script.json`（249.7 MB）；自动识别的 `CodeRegistration = 0x187430950`、`MetadataRegistration = 0x188008920`。

**字段偏移修正**（此前靠 Ghidra 推理，有偏差）：

| 字段 | 真实偏移 | 旧推断 |
| --- | --- | --- |
| `AbstractAnimatedAbility._maxAnimScale` | +0x1E0 | +0x1e0（一致） |
| `MultiMeleeAttack._additionalTimes` | +0x260 | +0x168（错） |
| `MultiMeleeAttack._waitAttackEventForAllAttacks` | +0x268 | +0x16c（错） |
| `AbstractBasicAttack._atkScaleKey` | +0x218 | +0x158（错，且不在 `AbstractAnimatedAbility` 上） |

本流水线读的是资源 TypeTree 里的字段值，不依赖这些偏移，因此上述修正**不改变任何回放结果**；它只影响以后把 Ghidra C 代码映射回字段名。

## 15. Ghidra 反编译缓存

```powershell
$env:GHIDRA_HOME = "C:/path/to/ghidra_12.2_PUBLIC"
$env:JAVA_HOME   = "C:/path/to/jdk-25"

python -X utf8 scripts/ghidra_decompile.py --client-root <client> --rva 0xfc1020 0xfcbd30 0xfcbb00
python -X utf8 scripts/ghidra_decompile.py --client-root <client> --rva 0xfc1020 --dry-run
```

- 首次会导入 `GameAssembly.dll` 到 `_scratch/ghidra-project`（数分钟），之后走 `-process` 复用。
- 结果按 `(DLL 哈希, RVA)` 缓存到 `_scratch/ghidra-cache/`；`--refresh` 重反编译，`--refresh-project` 重导入。
- 函数边界来自 `.pdata`（`NativeCode.extract`），不依赖 Ghidra 自动分析。
