const artsBranches = new Set(['artsfghter', 'blessing', 'ritualist', 'slower', 'underminer']);

export function basicAttack(character) {
  const branch = character.subProfessionId;
  const damageType = character.profession === 'CASTER' || artsBranches.has(branch) ? 'arts' : 'physical';
  return {
    damageType,
    attacksWhenInactive: !['librator', 'phalanx', 'bard'].includes(branch) && character.profession !== 'MEDIC',
    attacksWhenActive: !['blessing', 'bard'].includes(branch) && character.profession !== 'MEDIC',
    ...(branch === 'artsprotector' && { activeDamageType: 'arts' }),
  };
}

const damageTypes = { 物理: 'physical', 法术: 'arts', 真实: 'true', 元素: 'element' };
const clause = '(?:^|[，,；;。\\n])\\s*';
const numberRef = (key) => `\\{(?:${key})(?::[^}]+)?\\}`;
const unconditionalBonus = (text, name, key) =>
  new RegExp(`${clause}(?:自身)?${name}[+＋\\-－]${numberRef(`-?${key}`)}`).test(text);

/** Use description anchors to disambiguate blackboard keys reused by different mechanics. */
export function basicSkill(level, effects, attack) {
  const text = (level.description ?? '').replace(/<[^>]+>/g, '').replaceAll('\\n', '\n');
  // Later clauses can belong to a separate phase, a conditional effect, or a different actor.
  const direct = text.split(/(?:额外效果|过载|期间若|若|如果|被动效果|主动触发|蓄力)/, 1)[0];
  const stopsAttack = /停止(?:普通)?攻击|(?:无法|不再)(?:进行)?普通攻击/.test(direct.replace(/技能未开启时[^。\n]*/g, ''));
  const attacksWhenInactive = attack.attacksWhenInactive && !/技能未开启时(?:无法|不)(?:进行)?(?:普通)?攻击/.test(text);
  const attacksWhenActive = attack.attacksWhenActive && !stopsAttack;
  const attackScale = direct.match(new RegExp(
    `(?:下[一]?次攻击|每次攻击|${clause}攻击)(?:时|的攻击力)?(?:的)?(?:提高至|提升至|(?:只?能)?造成(?:相当于)?攻击力?)${numberRef('(attack@)?atk_scale|damage_scale')}(?:的(物理|法术|真实|元素)伤害)?`,
  ));
  const scaleKey = attackScale?.[0].match(/\{([^}:]+)/)?.[1];
  const damageType = damageTypes[attackScale?.at(-1)] ??
    damageTypes[direct.match(/攻击(?:时)?(?:伤害类型)?(?:变为|改为)(物理|法术|真实|元素)伤害/)?.[1]];
  const spType = level.spData.spType;
  const canRecover = spType === 'INCREASE_WITH_TIME' || spType === 'INCREASE_WHEN_ATTACK';
  const unsupported = { mode: 'unsupported', attacksWhenInactive };

  if (canRecover && level.skillType === 'AUTO' && level.duration <= 0 &&
      Number.isFinite(effects[scaleKey]) && /下[一]?次攻击/.test(attackScale[0]) && attacksWhenInactive) {
    return { mode: 'nextAttack', atkScale: effects[scaleKey], ...(damageType && { damageType }),
      ...(Number.isInteger(effects.ct) && effects.ct > 1 && /可(?:以)?充能\{ct\}/.test(text) && { chargeCount: effects.ct }) };
  }

  // Zero and negative duration also occur on toggles, ammunition and one-shot skills.
  const sustained = level.duration <= 0 && /持续时间无限/.test(text);
  const window = canRecover && level.skillType !== 'PASSIVE' &&
    (level.duration > 0 || sustained) && !/主动切换|状态间切换|发子弹|发弹药/.test(text);
  if (!window) return unsupported;

  const modifiers = {};
  if (Number.isFinite(effects.atk) && unconditionalBonus(direct, '攻击力', 'atk')) modifiers.atkPct = effects.atk * 100;
  if (Number.isFinite(effects.attack_speed) && unconditionalBonus(direct, '攻击速度', 'attack_speed')) modifiers.aspd = effects.attack_speed;
  const intervalDescription = direct.match(/攻击间隔[^，；。\n]{0,12}(缩短|缩小|降低|延长|增大)/)?.[1];
  const interval = effects.base_attack_time;
  // Positive values that shorten the interval are ambiguous in the generic path.
  if (intervalDescription && (['延长', '增大'].includes(intervalDescription) ? interval > 0 : interval < 0)) {
    modifiers.intervalAdd = interval;
  }
  const atkScale = scaleKey && !/下[一]?次攻击/.test(attackScale[0]) ? effects[scaleKey] : undefined;
  if (!Object.keys(modifiers).length && atkScale === undefined && !damageType && !attack.activeDamageType &&
      attacksWhenInactive === attacksWhenActive) return unsupported;
  return { mode: 'window', ...modifiers, attacksWhenInactive, attacksWhenActive,
    ...(sustained && { sustained }), ...(atkScale !== undefined && { atkScale }), ...(damageType && { damageType }) };
}
