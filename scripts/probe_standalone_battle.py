"""Probe stock IL2CPP skill loading, polling, and SP recovery in isolation.

The polling fixture has an empty deck. The timed-SP fixture attaches a synthetic
Buff and advances its original timer. Its frame order is explicit test input.
"""

import argparse
import ctypes as ct
import json
import math
from pathlib import Path

from native_probe import FP_ONE, NativeProbe


PTR = ct.c_void_p
STR = ct.c_char_p
FP = ct.c_int64
SP_RECOVER_STOPPED = 1


class Runtime:
    def __init__(self, client):
        self.native = NativeProbe(client)
        bind = self.native.bind
        self.domain = bind('domain_get', PTR)()
        self.open_assembly = bind('domain_assembly_open', PTR, PTR, STR)
        self.image_of = bind('assembly_get_image', PTR, PTR)
        self.image = self.assembly_image(b'Assembly-CSharp')
        self.find_class = bind('class_from_name', PTR, PTR, STR, STR)
        self.init_class = bind('runtime_class_init', None, PTR)
        self.new_string = bind('string_new', PTR, STR)
        self.string_chars = bind('string_chars', PTR, PTR)
        self.string_length = bind('string_length', ct.c_int32, PTR)
        self.object_class = bind('object_get_class', PTR, PTR)
        self.object_new = bind('object_new', PTR, PTR)
        self.get_class_name = bind('class_get_name', STR, PTR)
        self.get_parent = bind('class_get_parent', PTR, PTR)
        self.keep_alive = bind('gchandle_new', ct.c_uint32, PTR, ct.c_bool)
        self.get_method = bind('class_get_method_from_name', PTR, PTR, STR, ct.c_int)
        self.invoke = bind('runtime_invoke', PTR, PTR, PTR, ct.POINTER(PTR), ct.POINTER(PTR))
        self.format_error = bind('format_exception', None, PTR, STR, ct.c_int)
        self.format_stack = bind('format_stack_trace', None, PTR, STR, ct.c_int)
        self.unbox = bind('object_unbox', PTR, PTR)
        self.get_field = bind('class_get_field_from_name', PTR, PTR, STR)
        self.get_field_object = bind('field_get_value_object', PTR, PTR, PTR)
        self.set_field_object = bind('field_set_value_object', None, PTR, PTR, PTR)
        self.set_field = bind('field_set_value', None, PTR, PTR, PTR)
        self.set_static = bind('field_static_set_value', None, PTR, PTR)
        self.array_header = bind('array_object_header_size', ct.c_uint32)()
        self.array_length = bind('array_length', ct.c_size_t, PTR)

    def klass(self, name, namespace=b'Torappu.Battle'):
        return self.required(self.find_class(self.image, namespace, name), name)

    def assembly_image(self, name):
        return self.image_of(self.required(self.open_assembly(self.domain, name), name))

    @staticmethod
    def required(value, name):
        if not value:
            raise RuntimeError(f'Missing {name!r}')
        return value

    def allocate(self, klass):
        self.init_class(klass)
        obj = self.required(self.object_new(klass), self.get_class_name(klass))
        self.keep_alive(obj, False)
        return obj

    def call(self, obj, name, *args):
        return self.call_method(self.object_class(obj), obj, name, *args)

    def call_method(self, klass, obj, name, *args):
        method = self.required(self.get_method(klass, name, len(args)), name)
        error = PTR()
        result = self.invoke(method, obj, (PTR * len(args))(*args), ct.byref(error))
        if error.value:
            exception_name = self.get_class_name(self.object_class(error.value)).decode()
            message = ct.create_string_buffer(2048)
            self.format_error(error.value, message, len(message))
            stack = ct.create_string_buffer(4096)
            self.format_stack(error.value, stack, len(stack))
            raise RuntimeError(f'{name.decode()} raised {exception_name}: {message.value.decode(errors="replace")}\n'
                               f'{stack.value.decode(errors="replace")}')
        return result

    def construct(self, klass):
        obj = self.allocate(klass)
        self.call(obj, b'.ctor')
        return obj

    def boolean(self, obj, name):
        result = self.required(self.call(obj, name), name)
        return ct.c_bool.from_address(self.unbox(result)).value

    def field(self, klass, name):
        while klass:
            if field := self.get_field(klass, name):
                return field
            klass = self.get_parent(klass)
        raise RuntimeError(f'Missing field {name!r}')

    def field_object(self, obj, name):
        return self.get_field_object(self.field(self.object_class(obj), name), obj)

    def set_reference(self, obj, name, value):
        self.set_field_object(obj, self.field(self.object_class(obj), name), value)

    def set_value(self, obj, name, value):
        self.set_field(obj, self.field(self.object_class(obj), name), ct.byref(value))


def auto_trigger_wait(rt):
    trigger_class = rt.klass(b'AutoChessBattleTrigger', b'Torappu.Battle.AutoChess')
    deck = rt.allocate(rt.klass(b'Deck'))
    controller = rt.klass(b'BattleController')
    rt.init_class(controller)
    clock = rt.field(controller, b's_deltaPlayTimeFP')
    rows = []

    for step, expected_frames in ((rt.native.default_step, 6), (0.05, 4)):
        rt.set_static(clock, ct.byref(FP(rt.native.from_float(step, None))))
        trigger = rt.construct(trigger_class)
        # The empty deck lets the stock coroutine keep polling without a battlefield.
        rt.set_reference(trigger, b'm_deck', deck)
        coroutine = rt.required(rt.call(trigger, b'_AutoTrigger'), 'AutoTrigger iterator')
        rt.keep_alive(coroutine, False)
        wait_frames = []
        for _ in range(3):
            if not rt.boolean(coroutine, b'MoveNext'):
                raise RuntimeError('AutoTrigger stopped polling the empty deck')
            wait = rt.required(rt.field_object(coroutine, b'<>2__current'), 'wait iterator')
            frames = 0
            while rt.boolean(wait, b'MoveNext'):
                frames += 1
                if frames > 12:
                    raise RuntimeError('Original wait did not complete within 12 advances')
            wait_frames.append(frames)
        if wait_frames != [expected_frames] * 3:
            raise RuntimeError(f'Unexpected polling wait at {step:g}s per frame: {wait_frames}')
        rows.append({'stepSeconds': step, 'waitFrames': wait_frames})
    return rows


def sp_fixture(rt):
    owner = rt.construct(rt.klass(b'Character'))
    state_machine = rt.field_object(owner, b'm_stateMachine')
    rt.set_value(state_machine, b'<currentStateId>k__BackingField', ct.c_int32(1))
    rt.set_value(owner, b'm_hp', FP(rt.native.from_double(1.0, None)))
    rt.set_value(owner, b'<maxSp>k__BackingField', ct.c_int32(10))

    sp = rt.field_object(owner, b'm_spController')
    rt.set_reference(sp, b'm_owner', owner)
    return owner, sp


def sp_recovery(rt):
    owner, sp = sp_fixture(rt)

    attributes = rt.field_object(owner, b'm_attributes')
    flags = rt.required(rt.field_object(attributes, b'm_abnormalFlagsCounter'), 'flag counters')
    counters = (ct.c_int16 * rt.array_length(flags)).from_address(flags + rt.array_header)
    blocked = rt.native.at(0x74BEA0, ct.c_bool, PTR, PTR)
    get_sp = rt.native.at(0x74C0A0, FP, PTR, PTR)
    amount = FP(rt.native.from_double(1.0, None))
    rows = []

    for stop, forced in ((False, False), (True, False), (True, True), (False, False)):
        counters[SP_RECOVER_STOPPED] = int(stop)
        actual_stop = blocked(owner, None)
        if actual_stop != stop:
            raise RuntimeError(f'Blocked flag mismatch: {actual_stop} versus {stop}')
        before = get_sp(owner, None)
        force = ct.c_bool(forced)
        rt.call(sp, b'_RecoverMp', ct.addressof(amount), ct.addressof(force))
        after = get_sp(owner, None)
        expected_gain = 0 if stop and not forced else FP_ONE
        if after - before != expected_gain:
            raise RuntimeError(f'Unexpected SP gain with blocked={stop}, forced={forced}: {after - before}')
        rows.append({'blocked': actual_stop, 'forced': forced, 'spBeforeQ32': before, 'spAfterQ32': after})
    return rows


def timed_sp_recovery(rt, fps, seconds):
    owner, sp = sp_fixture(rt)
    attributes = rt.construct(rt.klass(b'Attributes'))
    rt.set_reference(owner, b'm_attributes', attributes)
    container = rt.field_object(owner, b'<buffContainer>k__BackingField')
    buff = rt.construct(rt.klass(b'Buff'))
    data = rt.construct(rt.klass(b'BuffData', b'Torappu'))
    key = rt.new_string(b'standalone-sp-recovery-stop')
    rt.set_reference(buff, b'<key>k__BackingField', key)
    rt.set_reference(buff, b'<overrideKey>k__BackingField', key)
    rt.set_reference(buff, b'm_container', container)
    rt.set_reference(buff, b'm_data', data)
    rt.set_value(buff, b'm_started', ct.c_bool(True))
    rt.set_value(buff, b'm_stackCnt', ct.c_int32(1))
    rt.set_value(buff, b'm_maxValidStackCnt', ct.c_int32(1))
    rt.set_value(buff, b'<abnormalFlagMask>k__BackingField', ct.c_int64(1 << SP_RECOVER_STOPPED))

    duration = FP(rt.native.from_float(seconds, None))
    if duration.value <= 0:
        raise ValueError('The duration rounds to zero in the original fixed-point format')
    step_seconds = rt.native.default_step if fps == 30 else 0.05
    delta = FP(rt.native.from_double(step_seconds, None))
    rt.call(buff, b'ForceSetLifeTimeAndRemainingTime_Unsafe', ct.addressof(duration))
    rt.call(attributes, b'AddModifier', buff)

    is_blocked = rt.native.at(0x74BEA0, ct.c_bool, PTR, PTR)
    get_sp = rt.native.at(0x74C0A0, FP, PTR, PTR)
    remaining = rt.native.at(0x6D0650, FP, PTR, PTR)
    amount = FP(FP_ONE)
    force = ct.c_bool(False)
    rows = []
    for frame in range(math.ceil(seconds / step_seconds) + 2):
        if frame:
            rt.call(buff, b'OnTick', ct.addressof(delta))
        finished = rt.boolean(buff, b'get_isFinished')
        if finished:
            rt.call(attributes, b'RemoveModifier', buff)
        before = get_sp(owner, None)
        blocked = is_blocked(owner, None)
        rt.call(sp, b'_RecoverMp', ct.addressof(amount), ct.addressof(force))
        after = get_sp(owner, None)
        expected_gain = FP_ONE if finished else 0
        if blocked == finished or after - before != expected_gain:
            raise RuntimeError(f'Unexpected recovery at frame {frame}: blocked={blocked}, gain={after - before}')
        rows.append({'frame': frame, 'buffRemainingQ32': remaining(buff, None),
                     'buffFinished': finished, 'blocked': blocked, 'spBeforeQ32': before, 'spAfterQ32': after})
        if finished:
            return {'fixture': 'synthetic buff; tick, detach if finished, then request ordinary SP',
                    'fps': fps, 'stepQ32': delta.value, 'durationQ32': duration.value, 'frames': rows}
    raise RuntimeError('Original Buff did not expire within the probe window')


def skill_bundle(rt, client, assets):
    paths = [Path(entry['path']) for entry in assets]
    candidates = [path for path in paths if path.name.startswith('[uc]skills') and path.suffix == '.ab']
    if len(candidates) != 1:
        return {'status': 'skipped', 'reason': 'trace does not identify a single skill bundle'}
    bundle = (client / candidates[0]).resolve()
    if not bundle.is_relative_to(client) or not bundle.is_file():
        return {'status': 'skipped', 'reason': 'recorded bundle is unavailable under the client root'}
    image = rt.assembly_image(b'UnityEngine.AssetBundleModule')
    klass = rt.required(rt.find_class(image, b'UnityEngine', b'AssetBundle'), 'AssetBundle')
    path = rt.new_string(str(bundle).encode('utf-8'))
    try:
        rt.required(rt.call_method(klass, None, b'LoadFromFile', path), 'loaded bundle')
    except RuntimeError as error:
        return {'path': candidates[0].as_posix(), 'status': 'blocked', 'error': str(error).strip()}
    return {'path': candidates[0].as_posix(), 'status': 'loaded'}


def skill_factory(rt, client, trace, slot):
    document = json.loads(trace.read_text(encoding='utf-8'))
    operators = document['operators']
    if len(operators) != 1:
        raise ValueError('The trace must contain exactly one operator')
    actor = operators[0]
    skill = next((entry for entry in actor['skills'] if entry['slot'] == slot), None)
    if skill is None or not skill.get('prefab'):
        raise ValueError(f'Trace has no prefab for skill slot {slot}')

    key = rt.new_string(skill['prefab'].encode('utf-8'))
    path = rt.required(rt.call_method(rt.klass(b'ResourceRouter'), None, b'GetSkillPath', key), 'skill path')
    report = {'operator': actor['operator'], 'skill': skill['id'], 'prefab': skill['prefab'],
              'resourcePath': ct.wstring_at(rt.string_chars(path), rt.string_length(path))}
    factory = rt.construct(rt.klass(b'BattleFactory'))
    try:
        loaded = rt.required(rt.call(factory, b'CreateSkill', key), 'loaded skill')
    except RuntimeError as error:
        return {**report, 'stage': 'BattleFactory::CreateSkill', 'status': 'blocked', 'error': str(error).strip(),
                'bundleProbe': skill_bundle(rt, client, document.get('assets', []))}
    return {**report, 'status': 'loaded', 'component': rt.get_class_name(rt.object_class(loaded)).decode()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--client-root', type=Path, required=True)
    parser.add_argument('component', choices=['poll', 'sp', 'timed-sp', 'skill-factory'])
    parser.add_argument('--fps', type=int, choices=[20, 30], default=20)
    parser.add_argument('--buff-seconds', type=float, default=0.2)
    parser.add_argument('--trace', type=Path, help='Single operator output from trace_attack_cycle.py')
    parser.add_argument('--skill', type=int, choices=[1, 2, 3], help='Skill slot in the trace')
    args = parser.parse_args()
    if args.component == 'skill-factory' and (args.trace is None or args.skill is None):
        parser.error('skill-factory requires --trace and --skill')
    if args.component == 'timed-sp' and not (0 < args.buff_seconds <= 60):
        parser.error('--buff-seconds must be within (0, 60]')
    client = args.client_root.resolve(strict=True)
    runtime = Runtime(client)
    if args.component == 'poll':
        report = auto_trigger_wait(runtime)
    elif args.component == 'sp':
        report = sp_recovery(runtime)
    elif args.component == 'timed-sp':
        report = timed_sp_recovery(runtime, args.fps, args.buff_seconds)
    else:
        report = skill_factory(runtime, client, args.trace, args.skill)
    print(json.dumps(report, indent=2))
    if args.component == 'skill-factory' and report['status'] == 'blocked':
        raise SystemExit(1)


if __name__ == '__main__':
    main()
