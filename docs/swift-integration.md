# 迅捷统计与代表战斗

## 调用与展示

```ts
const { reports, peaks } = calculateTeamWithPeaks(
  { ...input, sampling: 'medium', includeSkillRounds: true }, [5, 10, 15],
);
const report = reports.get(slotId)!;
const stats = report.sampling;
const displayedDps = stats?.member.steadyDps ?? report.metrics.steadyDps;
const displayedDamage = stats?.member.battleDamage ?? report.metrics.battleDamage;
```

入口为 calculate、calculateTeam、calculateTeamWithPeaks。原返回形状不变，DpsReport 上新增可选 sampling。省略或传 off 保持现有期望行为。界面可显示「快速 / 均衡 / 高精度」，传 low / medium / high。建议手机默认快速，桌面默认均衡。设备、实时耗时和系统负载不进入采样器。

| 界面区域 | 开启统计且实际分支存在时的数据 |
|---|---|
| 全队伤害、交战 DPS、整场 DPS | 任意成员的 sampling.team，只读取一次 |
| 个人排行、占比、类型、模型 | sampling.member 下的 battleDamage、steadyDps、share、byType、byModel。hits 是加权命中数，可为小数 |
| 平均交战时间 | sampling.combatDuration，未击破也计入 |
| 击破率、成功样本平均交战时间 | sampling.clearProbability、sampling.meanClearDuration。无成功时后者为 null。重置回合要求每轮均击破，时长为各轮交战时间之和 |
| 实战曲线、Buff、单次命中、实际技能详情 | 原 report.series、battle、observedSkillRounds、maxHitDetail、panel。均来自同一代表路径 |
| 图上击破标记 | 逐轮读取 sampling.representativeRanges 中的 clearedAt，未击破不画。多轮不能把累计交战时长当作最后一轮的绝对时间 |
| 木桩预演 | skillRounds、peaks 和周期指标继续沿用耐久目标参考语义，不能代替 observedSkillRounds |

同一队各成员共享同一代表路径编号。建议统计区标「概率统计」，实战区标「代表战斗」，并在实战区单列本场伤害和本场交战时长。平均交战时长不画到实战图上。曲线积分对应 report.metrics.battleDamage。实战原始 byType、byModel 也对应这条路径。不要把 sampling 的统计结果覆写到原始 report 后再传给排轴组件。无 sampling 字段时直接沿用已有报告，不展示概率标记。

## 预算

引擎先跑期望战斗，只统计实际目标仍存活、剩余技力容量为正、概率在 0 和 1 之间的迅捷判定。成员档和全队档沿用独立判定假设，均有效时计两次。参考木桩不会触发采样。没有有效判定时直接复用第一次结果。

用期望交战秒数乘以 0.5 + min(场上人数, 8) / 16 确定下表列。预算用于分配样本，绝不截断某条世界线。每条独立运行到本轮清场或自然结束。

| 档位 | ≤60 | ≤120 | ≤180 | 更长 |
|---|---:|---:|---:|---:|
| low | 6 | 5 | 3 | 3 |
| medium | 12 | 12 | 8 | 6 |
| high | 24 | 24 | 16 | 12 |

基础档 6 在 5 的单次分层方差更小时取 5。探针只有 1–3 次判定时预算至少为 2 的对应次方，以便尝试精确枚举。复杂阵容没有硬延迟保证。

## 枚举与回放

探针的 effectiveDraws 是期望轨迹上的计数。若不超过 floor(log2(budget))，尝试枚举实际路径，每次先探成功分支。出现更深的路径即丢弃不完整结果，重新执行整批 MC。失败尝试会额外耗时，不计入 samples。精确仅指当前迅捷模型，未展开其他随机机制。

MC 按槽位、回技档、有效抽取序号独立洗牌分层，固定种子 12345。串行复用准备计划，不建立后台线程。每条路径只保存轻量统计和随机记录。按路径概率或 MC 等权求平均伤害与平均交战时长，两者相除得到稳态 DPS。沿用原引擎伤害结算口径，末击可能有溢出伤害。

选取交战时长最接近全体平均交战时长的路径，同差时取总伤害最接近均值者，再平局取首条。部分成功时可能选到未击破样本。按记录重放完整战斗，并核对抽取次数、逐人伤害及交战时长。代表路径只保证真实可达，不保证每个干员都接近均值。

## 验证

```powershell
node --test tests/swift-sampling.test.ts
node scripts/bench-sampling-report.mjs
```

本机 Node 24 完整调用，八人 240 s，40 层，含逐轮明细与三个峰值窗口。预热一轮后轮换各档，五次取中位数，单位为 ms。

| 目标 HP | 关闭 | 快速 | 均衡 | 高精度 |
|---|---:|---:|---:|---:|
| 10 亿 | 278 | 708 | 974 | 1526 |
| 80 万 | 217 | 390 | 524 | 811 |
| 20 万 | 211 | 187 | 195 | 192 |

20 万在首次有效迅捷判定前清场，各档均跳过采样，差异为计时波动。未测手机端和前端渲染。
