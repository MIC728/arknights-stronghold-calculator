#!/usr/bin/env python3
"""Build src/data/json/potentials.json (potential + cultivation talent data).

Reproducible: reads the raw client character_table / char_patch_table and the
already-generated operator-kits.json (which knows which operators are actually
in the pool and which ones have numeric talents). Writes ONLY potentials.json.

Per operator:
  max     : 0..5 (from character_table.potentialRanks length)
  stats   : cumulative flat additions for ATK / MAX_HP / DEF / MAGIC_RESISTANCE /
            ATTACK_SPEED, index = potential level 0..max (length max + 1).
            Only `formulaItem == 'ADDITION'` modifiers count; COST / RESPAWN_TIME
            are ignored here (they do not affect DPS).
  talents : { normal: [ {values}, ... ], golden: [ {values}, ... ] }
            index = potential level 0..max. Only emitted when the operator-kits
            entry has `talents` (i.e. the operator is modeled against numeric
            talent blackboards) AND raw talents exist. The existing kit baseline
            stays authoritative; the runtime merges these overrides on top.
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

def arg(name, default):
    argv = sys.argv[1:]
    flag = '--' + name
    if flag in argv:
        i = argv.index(flag)
        if i + 1 < len(argv):
            return argv[i + 1]
    return default

TABLES = arg('tables', os.path.join(ROOT, 'data', 'raw'))
SRC_CHARS = arg('chars', os.path.join(TABLES, 'character_table.json'))
SRC_CHAR_PATCHES = arg('char-patches',
                       os.path.join(os.path.dirname(SRC_CHARS), 'char_patch_table.json'))
SRC_KITS = arg('kits', os.path.join(ROOT, 'src', 'data', 'json', 'operator-kits.json'))
SRC_OPERATORS = arg('operators', os.path.join(ROOT, 'src', 'data', 'json', 'operators.json'))
OUT = arg('out', os.path.join(ROOT, 'src', 'data', 'json', 'potentials.json'))

# Numeric potential attributes we model. COST / RESPAWN_TIME deliberately omitted.
STAT_KEYS = {
    'ATK': 'atk',
    'MAX_HP': 'hp',
    'DEF': 'def',
    'MAGIC_RESISTANCE': 'res',
    'ATTACK_SPEED': 'aspd',
}
PHASE_INDEX = {'PHASE_0': 0, 'PHASE_1': 1, 'PHASE_2': 2}

# Exact copy of scripts/kits-data.mjs `NORMAL_TALENT_PHASE`. Golden always uses 2.
NORMAL_TALENT_PHASE = {
    'char_1037_amiya3': 2,
    'char_180_amgoat': 2, 'char_4133_logos': 2,
    'char_4211_snhunt': 1, 'char_332_archet': 2, 'char_4182_oblvns': 2,
    'char_1035_wisdel': 2, 'char_4027_heyak': 2, 'char_1050_chen3': 2, 'char_4247_oxi': 2,
    'char_1041_angel2': 2,
    'char_1046_sbell2': 2,
    'char_1045_svash2': 2,
    'char_202_demkni': 2,
    'char_4179_monstr': 2,
    'char_358_lisa': 2,
    'char_1040_blaze2': 2,
    'char_1038_whitw2': 2,
    'char_4244_tocka': 2,
    'char_4064_mlynar': 2,
    'char_4152_morphs': 2,
    'char_4116_blkkgt': 2, 'char_4082_qiubai': 2, 'char_4098_vvana': 2,
    'char_4037_demetr': 2, 'char_4065_judge': 2, 'char_4010_etlchi': 2,
    'char_4009_irene': 2, 'char_4177_brigid': 2, 'char_1012_skadi2': 2,
    'char_350_surtr': 2,
    'char_4193_lemuen': 2,
    'char_4054_malist': 2,
    'char_472_pasngr': 2,
}

MAX_POTENTIAL = 5

def read_json(path):
    with open(path, 'r', encoding='utf-8') as fh:
        return json.load(fh)

def blackboard_values(talent):
    values = {}
    for bb in talent['blackboard']:
        value = bb.get('value')
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            values[bb['key']] = value
    return values

def talent_bundle(character, phase, potential):
    """Mirror kits-data talentBundle, but pick requiredPotentialRank <= potential."""
    out = {}
    for talent in character.get('talents') or []:
        usable = [c for c in talent['candidates']
                  if (c.get('requiredPotentialRank') or 0) <= potential
                  and PHASE_INDEX.get(c['unlockCondition']['phase'], 0) <= phase]
        best = usable[-1] if usable else None
        if best:
            out.update(blackboard_values(best))
    return out

def potential_stats(character):
    """Cumulative flat additions indexed by potential level; length max + 1."""
    ranks = character.get('potentialRanks') or []
    max_level = min(MAX_POTENTIAL, len(ranks))
    running = {k: 0 for k in STAT_KEYS.values()}
    stats = [dict(running)]  # potential 0 = no ranks applied
    for level in range(max_level):
        rank = ranks[level]
        buff = rank.get('buff') if rank else None
        attrs = (buff or {}).get('attributes') or {}
        for mod in attrs.get('attributeModifiers') or []:
            if mod.get('formulaItem') != 'ADDITION':
                continue
            key = STAT_KEYS.get(mod.get('attributeType'))
            if key is None:
                continue
            running[key] += mod.get('value') or 0
        stats.append(dict(running))
    return max_level, stats

def main():
    raw = read_json(SRC_CHARS)
    patches = read_json(SRC_CHAR_PATCHES).get('patchChars', {}) if os.path.exists(SRC_CHAR_PATCHES) else {}
    chars = {**raw, **patches}
    kits = read_json(SRC_KITS).get('operators', {})
    pool = read_json(SRC_OPERATORS).get('operators', [])

    table = {}
    missing = []
    with_stats = 0
    with_talents = 0
    for op in pool:
        op_id = op['id']
        character = chars.get(op_id)
        kit = kits.get(op_id)
        if not character:
            missing.append((op_id, op.get('name')))

        if character is None:
            max_level, stats = 0, [{k: 0 for k in STAT_KEYS.values()}]
        else:
            max_level, stats = potential_stats(character)

        entry = {'max': max_level, 'stats': stats}

        # Talent overrides only when the kit models numeric talents and raw talents exist.
        if kit is not None and 'talents' in kit and character and character.get('talents'):
            normal_phase = NORMAL_TALENT_PHASE.get(op_id, 0)
            key = 'values'
            normal = [talent_bundle(character, normal_phase, p) for p in range(max_level + 1)]
            golden = [talent_bundle(character, 2, p) for p in range(max_level + 1)]
            entry['talents'] = {
                'normal': [{key: v} for v in normal],
                'golden': [{key: v} for v in golden],
            }
            with_talents += 1

        if max_level > 0:
            with_stats += 1
        table[op_id] = entry

    payload = {'schemaVersion': 1, 'operators': table}

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    text = json.dumps(payload, ensure_ascii=False, indent=1)
    with open(OUT, 'w', encoding='utf-8') as fh:
        fh.write(text)

    print('operators          %d' % len(table))
    print('with potential>0   %d' % with_stats)
    print('with talent ovr    %d' % with_talents)
    if missing:
        print('missing raw (%d):' % len(missing))
        for op_id, name in missing:
            print('  %s\t%s' % (op_id, name))
    else:
        print('missing raw        0')
    print('wrote %s' % OUT)

if __name__ == '__main__':
    main()
