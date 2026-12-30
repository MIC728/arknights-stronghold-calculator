/**
 * 分享链接的二进制打包器 —— 纯模块，无任何运行时导入。
 *
 * 设计要点：
 *   - 常用字段按位打包，默认场景和空列表按标记省略
 *   - 表内 ID 用稳定下标，超出紧凑编码范围时使用扩展表示
 *   - 数字默认走 varint，非安全整数再退回 f64，兼顾压缩率与保真
 *   - 解码端严格越界检查，坏数据抛清晰错误
 */

export type Ref8 = number | string | null;
export type RefVar = number | string | null;

export interface BinEquip {
  itemId: Ref8;
  grade: 1 | 2;
  source: 0 | 1 | 2 | 3;
}

export interface BinMember {
  /** v13 按编队下标引用，载入后重建槽位。 */
  egirTarget?: number;
  egirNeighbors?: number[];
  /** v14 成员引用参数（如帕拉斯 S3 队友）：`[paramKey, targetMemberIndex]`。 */
  memberParams?: [string, number][];
  operatorId: RefVar;
  state: 0 | 1;
  level: number;
  elite: 0 | 1 | 2;
  moduleStage: 0 | 1 | 2 | 3;
  /** 等阶（Ⅴ/Ⅵ）；0 表示未选等阶（走默认模组档）。v4 起。 */
  tier: 0 | 5 | 6;
  potential: number;
  modules: Ref8[];
  equipment: BinEquip[];
  skill: 0 | 1 | 2 | 3 | string;
  params: [string, number | string][];
  /** 暂离（不参与战斗，仍计入盟约）。v6 起，追加在每个成员字段末尾；旧格式缺省 0。 */
  away?: 0 | 1;
  /**
   * 自持有养成档 cultivateNum（per 模式使用）。v7 起追加在 away 之后；
   * 旧格式缺省 -1（表示最高档）。用 varint 存，兼容 2060 / 2001 等非字节值。
   */
  cultivationTier?: number;
}

export interface BinCovenant {
  id: Ref8;
  stacks: number;
  active: 0 | 1;
  /** 0 表示无档位，1/2 为档位 */
  level: 0 | 1 | 2;
  name: string;
}

/** 自定义 Buff（v4 起）。scopeMode：0=全队 / 1=按 memberKey / 2=按 operatorId。 */
export interface BinBuff {
  presetId: string;
  value: number;
  /** 0=百分比 / 1=固定值（加在白值）/ 2=固定值（最终加算）。 */
  valueMode: 0 | 1 | 2;
  scopeMode: 0 | 1 | 2;
  keys: string[];
  enabled: 0 | 1;
  /** v5 起：额外伤害字段；其它模板缺省。damageTypeCode：0=未选 / 1物理 / 2法术 / 3真实 / 4元素。 */
  damageTypeCode?: 0 | 1 | 2 | 3 | 4;
  /** 0=直伤(direct) / 1=独立命中(hit)；缺省 0。 */
  extraMode?: 0 | 1;
  /** 递归开关：仅旧链接兼容保留。新 UI 恒写 0（额外伤害不互相触发），解码时忽略。 */
  propagate?: 0 | 1;
}

export interface BinSettings {
  sampling?: 'off' | 'low' | 'medium' | 'high';
  damageCapZero?: boolean;
  phase: 0 | 1;
  duration: number;
  targetDef: number;
  targetRes: number;
  targetHp: number;
  boss: { bossId: Ref8; modeId: Ref8; players: number | null; condition: boolean | null } | null;
  ursusKills: number;
  ursusStacksPerKill: number | null;
  steadfastUptime: number | null;
  elementBurstCoverage: number | null;
  abnormalCoverage: number | null;
  paralysisCoverage: number | null;
  lethania6Aspd: number | null;
  kazimierzExtraDeployments?: number;
  /** v12：不屈 3 人档的「地面击倒间隔」（秒）；缺省 null = 关闭。 */
  indomKnockoutInterval?: number | null;
  /** v11：0=自动识别，1=手动默认组合；缺省自动。 */
  terminalHammerMode?: 0 | 1;
  /** v11：SPECIAL_HEAVY_HAMMERS 的位掩码；缺省按全选处理。 */
  terminalHammerMask?: number;
}

export interface ShareBinary {
  members: BinMember[];
  covenants: BinCovenant[];
  covenantMode: 0 | 1;
  unassigned: BinEquip[];
  settings: BinSettings;
  buffs: BinBuff[];
  /** 潜力生效模式（v7 起）：0=team / 1=per；旧格式缺省 team。 */
  potentialMode?: 0 | 1;
  /** team 模式全队潜力 0–5（v7 起，缺省 0）。 */
  teamPotential?: number;
  /** team 模式全队养成档 cultivateNum（v7 起，缺省 -1 → 最高档）。 */
  teamCultivationTier?: number;
}

/**
 * v5：自定义 Buff 追加额外伤害字段（damageType / extraMode / propagate）。
 * v6：每个成员末尾追加 away（暂离）字节。
 * v7：每个成员 away 后追加养成档 varint；buffs 之后追加全队潜力/养成配置。
 * v8：v7 的潜能/暂离/养成档改为每成员 1 字节位打包；全队配置也收成 1 字节。
 * v9：干员和装备位打包，场景仅存相对固定默认值的改动，空区段省略。
 * v10：场景变更掩码新增卡西米尔部署次数。缺省（自动）仍编码为 v9，显式 0 使用 v10。
 * v11：终极维式重锤的自动/默认组合与特殊锤位掩码；自动模式仍编码为 v9/v10。
 * v2–v10 仍可解码。
 */
const COMPACT_FORMAT_VERSION = 9;
const KAZIMIERZ_FORMAT_VERSION = 10;
const HAMMER_FORMAT_VERSION = 11;
const INDOM_FORMAT_VERSION = 12;
const RELATIONS_FORMAT_VERSION = 13;
const MEMBER_PARAMS_FORMAT_VERSION = 14;
const FORMAT_VERSION = MEMBER_PARAMS_FORMAT_VERSION;
const SAMPLING_MODES = ['off', 'low', 'medium', 'high'] as const;
const MIN_FORMAT_VERSION = 2;
const MAX_COUNT = 255;
export const REF8_MAX_INDEX = 253; // 下标 0..253 → u8 1..254

const HAS_COVENANTS = 1 << 0;
const MANUAL_COVENANTS = 1 << 1;
const HAS_UNASSIGNED = 1 << 2;
const HAS_BUFFS = 1 << 3;
const HAS_TEAM_META = 1 << 4;
const HAS_SCENARIO_OVERRIDES = 1 << 5;
const HAS_BOSS = 1 << 6;
const SINGLE_MEMBER = 1 << 7;

const EXTENDED_REF = 255;
const COMPACT_EQUIP_MAX_INDEX = 126;
const EXTENDED_EQUIP_COUNT = 15;
const HAS_MEMBER_MODULES = 1 << 4;
const HAS_INLINE_SKILL = 1 << 5;
const HAS_MEMBER_PARAMS = 1 << 6;
const EXTENDED_BOSS = 0xffff;

// v9 链接省略的值由此还原。界面默认值变更时，保留这组值供旧链接解码。
const V9_SCENARIO_DEFAULTS: Readonly<Omit<BinSettings, 'boss'>> = {
  phase: 0,
  duration: 240,
  targetDef: 0,
  targetRes: 0,
  targetHp: 1e9,
  ursusKills: 0,
  ursusStacksPerKill: null,
  steadfastUptime: null,
  elementBurstCoverage: null,
  abnormalCoverage: null,
  paralysisCoverage: null,
  lethania6Aspd: null,
  terminalHammerMode: 0,
  terminalHammerMask: 0,
};

// 下标对应 v9 场景变更掩码的位，顺序属于链接格式。
const SCENARIO_NUMBER_FIELDS = [
  'targetDef', 'targetRes', 'targetHp', 'ursusKills',
  'ursusStacksPerKill', 'steadfastUptime', 'elementBurstCoverage',
  'abnormalCoverage', 'paralysisCoverage', 'lethania6Aspd', 'kazimierzExtraDeployments',
] as const;
const WAVE_PHASE = 1 << 0;
const CUSTOM_DURATION = 1 << 1;
const FIRST_SCENARIO_NUMBER_BIT = 2;
/** v12：不屈地面击倒间隔。 */
const INDOM_INTERVAL_BIT = 1 << 13;

const enc = new TextEncoder();
const dec = new TextDecoder();

function assertCount(n: number, what: string): void {
  if (!Number.isInteger(n) || n < 0 || n > MAX_COUNT) {
    throw new Error(`分享数据「${what}」数量异常：${n}`);
  }
}

function clampByte(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(255, Math.round(n)));
}

/** v8 位打包用的养成档码：0=最高（默认），1=E2Lv1，2=E1Lv1，3=无加成，4=不适用哨兵。 */
const CULTIVATION_CODES = [2060, 2001, 1001, 1, 0] as const;

function cultivationCodeOf(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  const found = CULTIVATION_CODES.indexOf(value as (typeof CULTIVATION_CODES)[number]);
  return found >= 0 ? found : 0;
}

function cultivationValueOf(code: number): number {
  return CULTIVATION_CODES[code] ?? CULTIVATION_CODES[0];
}

/** v8 成员头：潜在 0..5（3 bits）+ 暂离（1 bit）+ 养成档（3 bits）。 */
function packMemberMeta(potential: number, away: 0 | 1 | undefined, cultivationTier: number | undefined): number {
  const p = Math.max(0, Math.min(5, Math.floor(potential || 0)));
  return p | ((away === 1 ? 1 : 0) << 3) | (cultivationCodeOf(cultivationTier) << 4);
}

function unpackMemberMeta(byte: number): { potential: number; away: 0 | 1; cultivationTier: number } {
  return {
    potential: byte & 0x07,
    away: ((byte >> 3) & 0x01) as 0 | 1,
    cultivationTier: cultivationValueOf((byte >> 4) & 0x07),
  };
}

/** v8 全队配置：模式（1 bit）+ 潜能（3 bits）+ 养成档（3 bits）。 */
function packTeamMeta(mode: 0 | 1, potential: number, cultivationTier: number | undefined): number {
  const p = Math.max(0, Math.min(5, Math.floor(potential || 0)));
  return (mode & 1) | (p << 1) | (cultivationCodeOf(cultivationTier) << 4);
}

function unpackTeamMeta(byte: number): { mode: 0 | 1; potential: number; cultivationTier: number } {
  return {
    mode: (byte & 0x01) as 0 | 1,
    potential: (byte >> 1) & 0x07,
    cultivationTier: cultivationValueOf((byte >> 4) & 0x07),
  };
}

class Writer {
  private buf: Uint8Array;
  private view: DataView;
  private pos = 0;

  constructor(initial = 256) {
    this.buf = new Uint8Array(initial);
    this.view = new DataView(this.buf.buffer);
  }

  private ensure(n: number): void {
    if (this.pos + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.pos + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }

  u8(n: number): void {
    this.ensure(1);
    this.view.setUint8(this.pos, n & 0xff);
    this.pos += 1;
  }

  u16le(n: number): void {
    this.ensure(2);
    this.view.setUint16(this.pos, n & 0xffff, true);
    this.pos += 2;
  }

  i8(n: number): void {
    this.ensure(1);
    this.view.setInt8(this.pos, n);
    this.pos += 1;
  }

  f64(n: number): void {
    this.ensure(8);
    this.view.setFloat64(this.pos, n, true);
    this.pos += 8;
  }

  varint(value: number): void {
    let v = value >>> 0;
    // 最多 5 字节（32 位）。
    for (let i = 0; i < 5; i += 1) {
      const byte = v & 0x7f;
      v >>>= 7;
      this.u8(v !== 0 ? byte | 0x80 : byte);
      if (v === 0) return;
    }
  }

  bytes(data: Uint8Array): void {
    this.ensure(data.length);
    this.buf.set(data, this.pos);
    this.pos += data.length;
  }

  str(s: string): void {
    const data = enc.encode(s);
    this.varint(data.length);
    this.bytes(data);
  }

  ref8(ref: Ref8): void {
    if (ref === null) {
      this.u8(0);
    } else if (typeof ref === 'number') {
      if (ref < 0 || ref > REF8_MAX_INDEX) throw new Error(`表下标越界：${ref}`);
      this.u8(ref + 1);
    } else {
      this.u8(255);
      this.str(ref);
    }
  }

  refVar(ref: RefVar): void {
    if (ref === null) {
      this.u8(0);
    } else if (typeof ref === 'number') {
      this.u8(1);
      this.varint(ref + 1);
    } else {
      this.u8(2);
      this.str(ref);
    }
  }

  number(n: number): void {
    if (Number.isInteger(n) && n >= 0 && n <= 0xffffffff) {
      this.u8(0);
      this.varint(n);
    } else {
      this.u8(1);
      this.f64(n);
    }
  }

  finish(): Uint8Array {
    return this.buf.subarray(0, this.pos);
  }
}

class Reader {
  private view: DataView;
  private pos = 0;
  private readonly buf: Uint8Array;

  constructor(buf: Uint8Array) {
    this.buf = buf;
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  private need(n: number): void {
    if (this.pos + n > this.buf.length) throw new Error('分享数据被截断或损坏');
  }

  u8(): number {
    this.need(1);
    const n = this.view.getUint8(this.pos);
    this.pos += 1;
    return n;
  }

  u16le(): number {
    this.need(2);
    const n = this.view.getUint16(this.pos, true);
    this.pos += 2;
    return n;
  }

  i8(): number {
    this.need(1);
    const n = this.view.getInt8(this.pos);
    this.pos += 1;
    return n;
  }

  f64(): number {
    this.need(8);
    const n = this.view.getFloat64(this.pos, true);
    this.pos += 8;
    return n;
  }

  varint(): number {
    let result = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      const byte = this.u8();
      result += (byte & 0x7f) * 2 ** shift;
      if ((byte & 0x80) === 0) return result >>> 0;
    }
    throw new Error('分享数据 varint 损坏');
  }

  bytes(): Uint8Array {
    const len = this.varint();
    this.need(len);
    const out = this.buf.subarray(this.pos, this.pos + len);
    this.pos += len;
    return out;
  }

  str(): string {
    return dec.decode(this.bytes());
  }

  ref8(): Ref8 {
    const tag = this.u8();
    if (tag === 0) return null;
    if (tag === 255) return this.str();
    return tag - 1;
  }

  refVar(): RefVar {
    const tag = this.u8();
    if (tag === 0) return null;
    if (tag === 1) return this.varint() - 1;
    if (tag === 2) return this.str();
    throw new Error('分享数据引用标记损坏');
  }

  number(): number {
    const tag = this.u8();
    if (tag === 0) return this.varint();
    if (tag === 1) return this.f64();
    throw new Error('分享数据数字标记损坏');
  }

  nullableNumber(): number | null {
    const flag = this.u8();
    if (flag === 0) return null;
    if (flag === 1) return this.number();
    throw new Error('分享数据可空数字标记损坏');
  }
}

function writeEquip(w: Writer, e: BinEquip): void {
  w.ref8(e.itemId);
  w.u8(e.grade);
  w.u8(e.source);
}

function readEquip(r: Reader): BinEquip {
  const itemId = r.ref8();
  const grade = r.u8() === 2 ? 2 : 1;
  const rawSource = r.u8();
  const source = (rawSource <= 3 ? rawSource : 0) as BinEquip['source'];
  return { itemId, grade, source };
}

function writeCompactEquip(w: Writer, equipment: BinEquip): void {
  const { itemId, grade, source } = equipment;
  if (typeof itemId === 'number' && itemId <= COMPACT_EQUIP_MAX_INDEX && source === 0) {
    w.u8(itemId | ((grade - 1) << 7));
    return;
  }
  w.u8(EXTENDED_REF);
  writeEquip(w, equipment);
}

function readCompactEquip(r: Reader): BinEquip {
  const code = r.u8();
  if (code === EXTENDED_REF) return readEquip(r);
  return { itemId: code & 0x7f, grade: code & 0x80 ? 2 : 1, source: 0 };
}

function writeCompactMember(w: Writer, member: BinMember): void {
  const { operatorId, modules, equipment, params, skill } = member;
  if (typeof operatorId === 'string' || (typeof operatorId === 'number' && operatorId > REF8_MAX_INDEX)) {
    w.u8(EXTENDED_REF);
    w.refVar(operatorId);
  } else {
    w.ref8(operatorId);
  }
  w.u8(clampByte(member.level));
  const tierCode = member.tier === 0 ? 0 : member.tier - 4;
  const skillCode = typeof skill === 'number' ? skill : 0;
  // 低 7 位沿用 v8 的潜能、暂离和养成档。其后依次是状态、精英、模组阶段、等阶、技能。
  w.u16le(packMemberMeta(member.potential, member.away, member.cultivationTier)
    | (member.state << 7) | (member.elite << 8) | (member.moduleStage << 10)
    | (tierCode << 12) | (skillCode << 14));

  const numericParams = params.filter((entry): entry is [string, number] => typeof entry[1] === 'number');
  assertCount(modules.length, '模组');
  assertCount(equipment.length, '干员装备');
  assertCount(numericParams.length, '干员参数');
  const inlineSkill = typeof skill === 'string';
  const equipCount = Math.min(equipment.length, EXTENDED_EQUIP_COUNT);
  w.u8(equipCount
    | (modules.length ? HAS_MEMBER_MODULES : 0)
    | (inlineSkill ? HAS_INLINE_SKILL : 0)
    | (numericParams.length ? HAS_MEMBER_PARAMS : 0));
  if (equipCount === EXTENDED_EQUIP_COUNT) w.u8(equipment.length);
  for (const item of equipment) writeCompactEquip(w, item);
  if (modules.length) {
    w.u8(modules.length);
    for (const ref of modules) w.ref8(ref);
  }
  if (inlineSkill) w.str(skill);
  if (numericParams.length) {
    w.u8(numericParams.length);
    for (const [key, value] of numericParams) {
      w.str(key);
      w.number(value);
    }
  }
}

function readCompactMember(r: Reader): BinMember {
  const operatorCode = r.u8();
  let operatorId: RefVar = null;
  if (operatorCode === EXTENDED_REF) operatorId = r.refVar();
  else if (operatorCode !== 0) operatorId = operatorCode - 1;
  const level = r.u8();
  const meta = r.u16le();
  const eliteCode = (meta >> 8) & 3;
  const tierCode = (meta >> 12) & 3;
  const flags = r.u8();
  const shortEquipCount = flags & 0x0f;
  const equipCount = shortEquipCount === EXTENDED_EQUIP_COUNT ? r.u8() : shortEquipCount;
  const equipment: BinEquip[] = [];
  for (let i = 0; i < equipCount; i += 1) equipment.push(readCompactEquip(r));
  const modules: Ref8[] = [];
  const moduleCount = flags & HAS_MEMBER_MODULES ? r.u8() : 0;
  for (let i = 0; i < moduleCount; i += 1) modules.push(r.ref8());
  const skill = flags & HAS_INLINE_SKILL ? r.str() : (meta >> 14) as 0 | 1 | 2 | 3;
  const params: BinMember['params'] = [];
  const paramCount = flags & HAS_MEMBER_PARAMS ? r.u8() : 0;
  for (let i = 0; i < paramCount; i += 1) params.push([r.str(), r.number()]);

  return {
    operatorId, level, equipment, modules, skill, params,
    state: ((meta >> 7) & 1) as BinMember['state'],
    elite: (eliteCode < 3 ? eliteCode : 0) as BinMember['elite'],
    moduleStage: ((meta >> 10) & 3) as BinMember['moduleStage'],
    tier: tierCode === 1 ? 5 : tierCode === 2 ? 6 : 0,
    ...unpackMemberMeta(meta),
  };
}

function writeCompactBoss(w: Writer, boss: NonNullable<BinSettings['boss']>): void {
  const { bossId, modeId, condition } = boss;
  const players = boss.players === null ? 0 : clampByte(boss.players);
  // 5 位 Boss、5 位难度、3 位人数（0=未指定）、2 位机制开关（0=默认）。
  if (typeof bossId === 'number' && bossId < 32 && typeof modeId === 'number' && modeId < 32 && players <= 4) {
    const conditionCode = condition === null ? 0 : condition ? 2 : 1;
    w.u16le(bossId | (modeId << 5) | (players << 10) | (conditionCode << 13));
    return;
  }
  w.u16le(EXTENDED_BOSS);
  w.ref8(bossId);
  w.ref8(modeId);
  w.u8(players);
  w.i8(condition === null ? -1 : condition ? 1 : 0);
}

function readBossFields(r: Reader): NonNullable<BinSettings['boss']> {
  const bossId = r.ref8();
  const modeId = r.ref8();
  const players = r.u8() || null;
  const condition = r.i8();
  return { bossId, modeId, players, condition: condition < 0 ? null : condition !== 0 };
}

function readCompactBoss(r: Reader): NonNullable<BinSettings['boss']> {
  const code = r.u16le();
  if (code === EXTENDED_BOSS) return readBossFields(r);
  const condition = (code >> 13) & 3;
  return {
    bossId: code & 31,
    modeId: (code >> 5) & 31,
    players: ((code >> 10) & 7) || null,
    condition: condition === 0 ? null : condition === 2,
  };
}

function scenarioOverrideMask(settings: BinSettings): number {
  let mask = settings.phase === 1 ? WAVE_PHASE : 0;
  if (settings.duration !== V9_SCENARIO_DEFAULTS.duration) mask |= CUSTOM_DURATION;
  for (const [index, key] of SCENARIO_NUMBER_FIELDS.entries()) {
    const value = settings[key] === undefined ? V9_SCENARIO_DEFAULTS[key] : settings[key];
    if (value !== V9_SCENARIO_DEFAULTS[key]) mask |= 1 << (FIRST_SCENARIO_NUMBER_BIT + index);
  }
  if (settings.indomKnockoutInterval != null) mask |= INDOM_INTERVAL_BIT;
  return mask;
}

function writeScenarioOverrides(w: Writer, settings: BinSettings, mask: number): void {
  w.varint(mask);
  if (mask & CUSTOM_DURATION) w.u16le(settings.duration);
  for (const [index, key] of SCENARIO_NUMBER_FIELDS.entries()) {
    const value = settings[key];
    if (value != null && (mask & (1 << (FIRST_SCENARIO_NUMBER_BIT + index)))) w.number(value);
  }
  if (mask & INDOM_INTERVAL_BIT) w.number(settings.indomKnockoutInterval!);
}

function readCompactSettings(r: Reader, flags: number, format: number): BinSettings {
  const boss = flags & HAS_BOSS ? readCompactBoss(r) : null;
  const settings: BinSettings = { ...V9_SCENARIO_DEFAULTS, boss };
  if (flags & HAS_SCENARIO_OVERRIDES) {
    const mask = r.varint();
    if (mask & WAVE_PHASE) settings.phase = 1;
    if (mask & CUSTOM_DURATION) settings.duration = r.u16le();
    for (const [index, key] of SCENARIO_NUMBER_FIELDS.entries()) {
      if (mask & (1 << (FIRST_SCENARIO_NUMBER_BIT + index))) settings[key] = r.number();
    }
    if (format >= INDOM_FORMAT_VERSION && (mask & INDOM_INTERVAL_BIT)) {
      settings.indomKnockoutInterval = r.number();
    }
  }
  if (format >= 11) {
    settings.terminalHammerMode = r.u8() === 1 ? 1 : 0;
    settings.terminalHammerMask = r.varint();
  }
  return settings;
}

function readLegacySettings(r: Reader): BinSettings {
  return {
    phase: r.u8() === 0 ? 0 : 1,
    duration: r.u16le(),
    targetDef: r.number(),
    targetRes: r.number(),
    targetHp: r.number(),
    boss: r.u8() === 1 ? readBossFields(r) : null,
    ursusKills: r.number(),
    ursusStacksPerKill: r.nullableNumber(),
    steadfastUptime: r.nullableNumber(),
    elementBurstCoverage: r.nullableNumber(),
    abnormalCoverage: r.nullableNumber(),
    paralysisCoverage: r.nullableNumber(),
    lethania6Aspd: r.nullableNumber(),
    terminalHammerMode: 0,
    terminalHammerMask: 0,
  };
}

export function encodeShareBinary(payload: ShareBinary, tableVersion: number): Uint8Array {
  const terminalManual = payload.settings.terminalHammerMode === 1;
  const relations = payload.members.some(m => m.egirTarget != null || m.egirNeighbors);
  const hasMemberParams = payload.members.some(m => (m.memberParams?.length ?? 0) > 0);
  const format = hasMemberParams ? MEMBER_PARAMS_FORMAT_VERSION
    : relations || payload.settings.sampling || payload.settings.damageCapZero ? RELATIONS_FORMAT_VERSION
    : payload.settings.indomKnockoutInterval != null ? INDOM_FORMAT_VERSION
    : terminalManual ? HAMMER_FORMAT_VERSION
      : payload.settings.kazimierzExtraDeployments !== undefined ? KAZIMIERZ_FORMAT_VERSION : COMPACT_FORMAT_VERSION;
  const w = new Writer();
  w.u8(format);
  w.u8(tableVersion);

  const scenarioMask = scenarioOverrideMask(payload.settings);
  const teamMeta = packTeamMeta(payload.potentialMode ?? 0, payload.teamPotential ?? 0, payload.teamCultivationTier);
  const flags = (payload.covenants.length ? HAS_COVENANTS : 0)
    | (payload.covenantMode ? MANUAL_COVENANTS : 0)
    | (payload.unassigned.length ? HAS_UNASSIGNED : 0)
    | (payload.buffs.length ? HAS_BUFFS : 0)
    | (teamMeta ? HAS_TEAM_META : 0)
    | (scenarioMask ? HAS_SCENARIO_OVERRIDES : 0)
    | (payload.settings.boss ? HAS_BOSS : 0)
    | (payload.members.length === 1 ? SINGLE_MEMBER : 0);
  w.u8(flags);

  assertCount(payload.members.length, '干员');
  if (!(flags & SINGLE_MEMBER)) w.u8(payload.members.length);
  for (const member of payload.members) writeCompactMember(w, member);

  assertCount(payload.covenants.length, '盟约');
  if (flags & HAS_COVENANTS) w.u8(payload.covenants.length);
  for (const c of payload.covenants) {
    w.ref8(c.id);
    // 盟约层数上限 999，用 varint（1~2 字节），不能截成 u8。
    w.varint(Math.max(0, Math.round(c.stacks)));
    w.u8(c.active);
    w.u8(c.level);
    if (typeof c.id === 'string') w.str(c.name);
  }

  assertCount(payload.unassigned.length, '待分配装备');
  if (flags & HAS_UNASSIGNED) w.u8(payload.unassigned.length);
  for (const equipment of payload.unassigned) writeCompactEquip(w, equipment);

  if (payload.settings.boss) writeCompactBoss(w, payload.settings.boss);
  if (scenarioMask) writeScenarioOverrides(w, payload.settings, scenarioMask);
  if (format >= HAMMER_FORMAT_VERSION) {
    // v11 只在 manual 时使用，固定写 1；v12 可能因其他字段升级，必须写真实模式。
    w.u8(payload.settings.terminalHammerMode === 1 ? 1 : 0);
    w.varint(payload.settings.terminalHammerMask ?? 0);
  }

  assertCount(payload.buffs.length, '自定义 Buff');
  if (flags & HAS_BUFFS) w.u8(payload.buffs.length);
  for (const b of payload.buffs) {
    w.str(b.presetId);
    w.number(b.value);
    w.u8(b.valueMode);
    w.u8(b.scopeMode);
    assertCount(b.keys.length, 'Buff 作用范围');
    w.u8(b.keys.length);
    for (const key of b.keys) w.str(key);
    w.u8(b.enabled);
    // v5：额外伤害三字段。缺省写 0，保持定宽、向后兼容。
    w.u8(b.damageTypeCode ?? 0);
    w.u8(b.extraMode ?? 0);
    w.u8(b.propagate ?? 0);
  }

  if (flags & HAS_TEAM_META) w.u8(teamMeta);

  if (format >= RELATIONS_FORMAT_VERSION) {
    const mode = payload.settings.sampling;
    w.u8((mode ? SAMPLING_MODES.indexOf(mode) + 1 : 0) | (payload.settings.damageCapZero ? 8 : 0) | (relations ? 16 : 0));
    if (relations) for (const m of payload.members) {
      w.u8(m.egirTarget ?? 255);
      w.u8(m.egirNeighbors?.length ?? 255);
      for (const index of m.egirNeighbors ?? []) w.u8(index);
    }
  }
  if (format >= MEMBER_PARAMS_FORMAT_VERSION) {
    const entries = payload.members.flatMap((m, memberIndex) =>
      (m.memberParams ?? []).map(([key, targetIndex]) => [memberIndex, key, targetIndex] as const));
    assertCount(entries.length, '干员成员参数');
    w.u8(entries.length);
    for (const [memberIndex, key, targetIndex] of entries) {
      w.u8(memberIndex);
      w.str(key);
      w.u8(targetIndex);
    }
  }

  return w.finish();
}

export function decodeShareBinary(bytes: Uint8Array): { payload: ShareBinary; tableVersion: number } {
  const r = new Reader(bytes);
  const format = r.u8();
  if (format < MIN_FORMAT_VERSION || format > FORMAT_VERSION) {
    throw new Error(`不支持的分享数据格式：${format}`);
  }
  const tableVersion = r.u8();
  const compact = format >= COMPACT_FORMAT_VERSION;
  const flags = compact ? r.u8() : 0;

  const memberCount = flags & SINGLE_MEMBER ? 1 : r.u8();
  const members: BinMember[] = [];
  for (let i = 0; i < memberCount; i += 1) {
    if (compact) {
      members.push(readCompactMember(r));
      continue;
    }
    const operatorId = r.refVar();
    const state = r.u8() === 1 ? 1 : 0;
    const level = r.u8();
    const rawElite = r.u8();
    const elite = (rawElite <= 2 ? rawElite : 0) as BinMember['elite'];
    const rawStage = r.u8();
    const moduleStage = (rawStage <= 3 ? rawStage : 0) as BinMember['moduleStage'];
    const rawTier = format >= 4 ? r.u8() : 0;
    const tier = (rawTier === 5 || rawTier === 6 ? rawTier : 0) as BinMember['tier'];
    let potential: number;
    let away: 0 | 1 = 0;
    let cultivationTier = -1;
    if (format >= 8) {
      const meta = unpackMemberMeta(r.u8());
      potential = meta.potential;
      away = meta.away;
      cultivationTier = meta.cultivationTier;
    } else {
      potential = r.u8();
    }
    const moduleCount = r.u8();
    const modules: Ref8[] = [];
    for (let j = 0; j < moduleCount; j += 1) modules.push(r.ref8());
    const equipCount = r.u8();
    const equipment: BinEquip[] = [];
    for (let j = 0; j < equipCount; j += 1) equipment.push(readEquip(r));
    const skillCode = r.u8();
    let skill: BinMember['skill'];
    if (skillCode === 255) skill = r.str();
    else if (skillCode >= 1 && skillCode <= 3) skill = skillCode as 1 | 2 | 3;
    else skill = 0;
    const paramCount = r.u8();
    const params: [string, number | string][] = [];
    for (let j = 0; j < paramCount; j += 1) {
      const key = r.str();
      params.push([key, r.f64()]);
    }
    if (format < 8) {
      // v6 起每个成员末尾有 away 字节；更早格式缺省为 0（在阵）。
      away = format >= 6 ? (r.u8() === 1 ? 1 : 0) : 0;
      // v7 起 away 后有养成档；缺省 -1（表示最高档，由上层解析）。
      const hasCultivation = format >= 7 ? r.u8() === 1 : false;
      cultivationTier = hasCultivation ? r.varint() : -1;
    }
    members.push({
      operatorId, state, level, elite, moduleStage, tier, potential, modules, equipment,
      skill, params, away, cultivationTier,
    });
  }

  const covenantCount = !compact || (flags & HAS_COVENANTS) ? r.u8() : 0;
  const covenants: BinCovenant[] = [];
  for (let i = 0; i < covenantCount; i += 1) {
    const id = r.ref8();
    // v2 用 u8，v3 起用 varint。
    const stacks = format >= 3 ? r.varint() : r.u8();
    const active = r.u8() === 1 ? 1 : 0;
    const rawLevel = r.u8();
    const level = (rawLevel === 1 || rawLevel === 2 ? rawLevel : 0) as BinCovenant['level'];
    const name = typeof id === 'string' ? r.str() : '';
    covenants.push({ id, stacks, active, level, name });
  }

  const manualCovenants = compact ? Boolean(flags & MANUAL_COVENANTS) : r.u8() === 1;

  const unassignedCount = !compact || (flags & HAS_UNASSIGNED) ? r.u8() : 0;
  const unassigned: BinEquip[] = [];
  for (let i = 0; i < unassignedCount; i += 1) {
    unassigned.push(compact ? readCompactEquip(r) : readEquip(r));
  }
  const settings = compact ? readCompactSettings(r, flags, format) : readLegacySettings(r);

  // buffs（v4 起；旧格式没有这段）
  const buffs: BinBuff[] = [];
  if (format >= 4 && (!compact || (flags & HAS_BUFFS))) {
    const buffCount = r.u8();
    for (let i = 0; i < buffCount; i += 1) {
      const presetId = r.str();
      const value = r.number();
      const rawValueMode = r.u8();
      const valueMode = (rawValueMode === 2 ? 2 : rawValueMode === 1 ? 1 : 0) as BinBuff['valueMode'];
      const rawScope = r.u8();
      const scopeMode = (rawScope === 1 ? 1 : rawScope === 2 ? 2 : 0) as BinBuff['scopeMode'];
      const keyCount = r.u8();
      const keys: string[] = [];
      for (let j = 0; j < keyCount; j += 1) keys.push(r.str());
      const enabled = r.u8() === 1 ? 1 : 0;
      if (format >= 5) {
        const rawDamageType = r.u8();
        const damageTypeCode = (rawDamageType <= 4 ? rawDamageType : 0) as BinBuff['damageTypeCode'];
        const extraMode = (r.u8() === 1 ? 1 : 0) as BinBuff['extraMode'];
        const propagate = (r.u8() === 1 ? 1 : 0) as BinBuff['propagate'];
        buffs.push({ presetId, value, valueMode, scopeMode, keys, enabled, damageTypeCode, extraMode, propagate });
      } else {
        buffs.push({ presetId, value, valueMode, scopeMode, keys, enabled });
      }
    }
  }

  // v7：全队潜力 / 养成配置；旧格式缺省 team 模式、潜力 0、最高养成档。
  let potentialMode: 0 | 1 = 0;
  let teamPotential = 0;
  let teamCultivationTier = -1;
  if (format >= 8) {
    const meta = unpackTeamMeta(!compact || (flags & HAS_TEAM_META) ? r.u8() : 0);
    potentialMode = meta.mode;
    teamPotential = meta.potential;
    teamCultivationTier = meta.cultivationTier;
  } else if (format >= 7) {
    potentialMode = r.u8() === 1 ? 1 : 0;
    teamPotential = r.u8();
    const hasTeamCultivation = r.u8() === 1;
    teamCultivationTier = hasTeamCultivation ? r.varint() : -1;
  }

  if (format >= RELATIONS_FORMAT_VERSION) {
    const mask = r.u8();
    const mode = SAMPLING_MODES[(mask & 7) - 1];
    if (mode) settings.sampling = mode;
    if (mask & 8) settings.damageCapZero = true;
    if (mask & 16) for (const member of members) {
      const target = r.u8(), count = r.u8();
      if (target < members.length && members[target] !== member) member.egirTarget = target;
      if (count === 255) continue;
      if (count > 4) throw new Error('阿戈尔四邻人数超出范围');
      member.egirNeighbors = Array.from({ length: count }, () => r.u8()).filter(i => i < members.length && members[i] !== member);
    }
  }
  if (format >= MEMBER_PARAMS_FORMAT_VERSION) {
    const count = r.u8();
    for (let i = 0; i < count; i += 1) {
      const memberIndex = r.u8();
      const key = r.str();
      const targetIndex = r.u8();
      if (memberIndex >= members.length || targetIndex >= members.length || memberIndex === targetIndex) continue;
      (members[memberIndex]!.memberParams ??= []).push([key, targetIndex]);
    }
  }
  const payload: ShareBinary = {
    members, covenants, covenantMode: manualCovenants ? 1 : 0, unassigned, settings, buffs,
    potentialMode, teamPotential, teamCultivationTier,
  };
  return { payload, tableVersion };
}
