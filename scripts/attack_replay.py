"""Replay consecutive attack cycles from a trace's baked clip and native timers.

The trace must contain `objects` with `timingRoutes` (from trace_attack_cycle.py).
Baked events are taken from `bakedEvents` when present, otherwise from the client
asset index (scripts/client_index.py build).

Branch coverage:
    single_event            one baked event, then the post delay
    per_hit_animation_event every hit waits for its own baked event, post delay after the last
    fixed_timed_volley      no animation clip, configured pre-delay and timed additional shots

Unsupported branches raise UnsupportedBranch with the exact route so the caller can
report them instead of silently approximating.
"""

import argparse
import ctypes as ct
import csv
import json
import math
import struct
import subprocess
import sys
from hashlib import sha256
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import baked_events  # noqa: E402
import client_index  # noqa: E402
import attack_breakpoints  # noqa: E402
from native_probe import FP_ONE, NativeProbe  # noqa: E402

CORE = ROOT / "scripts/attack_replay_core.c"
CACHE = ROOT / "_scratch/attack-replay"
ROUND_WAIT = ct.CFUNCTYPE(ct.c_int32, ct.c_int64)
MAX_EVENTS = 16
DEFAULT_STEP = 0.05
ATTACK_HINTS = ("MeleeAttack", "RangedAttack", "MultiMeleeAttack", "MultiHit")
NON_ATTACK_HINTS = ("EmptyAnimatedAbility", "CastSkill", "ActiveAbilityWrapper")


def attack_like(record):
    tree = record.get("tree") or {}
    script = (record.get("script") or {}).get("type") or ""
    if any(token in script for token in NON_ATTACK_HINTS):
        return False
    # AnimatedAction* wrappers can be the real attack (e.g. 凛御银灰 S3),
    # so only clearly non-attack classes are excluded.
    return True


class UnsupportedBranch(RuntimeError):
    pass


class Timing(ct.Structure):
    _fields_ = [
        ("cooldown", ct.c_int64),
        ("duration", ct.c_int64),
        ("step", ct.c_int64),
        ("largest_resettable_remainder", ct.c_int64),
        ("largest_ready_remainder", ct.c_int64),
        ("animation_step", ct.c_float),
        ("event_count", ct.c_int32),
        ("event_time", ct.c_float * MAX_EVENTS),
        ("duration_matches_cooldown", ct.c_int32),
        ("target_search_period", ct.c_int32),
        ("first_timed_frame", ct.c_int32),
        ("timed_step", ct.c_int32),
    ]


class Cycle(ct.Structure):
    _fields_ = [
        ("remaining_at_finish", ct.c_int64),
        ("start", ct.c_int32),
        ("finish", ct.c_int32),
        ("next_start", ct.c_int32),
        ("next_start_source", ct.c_int32),
        ("event_count_seen", ct.c_int32),
        ("reset_cooldown", ct.c_int32),
        ("event_dispatch", ct.c_int32 * MAX_EVENTS),
        ("event_consume", ct.c_int32 * MAX_EVENTS),
    ]


def f32(value):
    return ct.c_float(value).value


def q32_from_float(value):
    """FP.FromFloat: truncate the float32 value after scaling by 2^32."""
    return int(math.floor(f32(value) * FP_ONE))


def largest_accepted(predicate):
    low, high = 0, FP_ONE
    while high - low > 1:
        middle = (low + high) // 2
        if predicate(middle):
            low = middle
        else:
            high = middle
    return low


def compile_core():
    CACHE.mkdir(parents=True, exist_ok=True)
    key = sha256(CORE.read_bytes()).hexdigest()[:16]
    target = CACHE / f"core-{key}.dll"
    if not target.exists():
        subprocess.run(["gcc", "-std=c11", "-O2", "-ffp-contract=off", "-shared",
                        "-o", str(target), str(CORE)], check=True)
    engine = ct.CDLL(str(target))
    replay = engine.replay_attacks
    replay.argtypes = [ct.POINTER(Timing), ROUND_WAIT, ct.POINTER(Cycle), ct.c_int32]
    replay.restype = ct.c_int
    return replay


def probe_limits(probe):
    max_reset = largest_accepted(probe.in_half_frame)
    zero = probe.at(0x6A43680, ct.c_bool, ct.c_int64, ct.c_void_p)
    max_ready = largest_accepted(lambda remainder: zero(remainder, None))
    return max_reset, max_ready


def resolve_ability(trace, override=None):
    operator = trace["operators"][0]
    objects = operator.get("objects") or {}
    modes = operator.get("modes") or []
    aliases = ((operator.get("animations") or {}).get("keyToName") or {})
    mode_objects = {}
    mode_members = {}
    sub_parents = {}
    for mode in modes:
        members = set()
        for attack in mode.get("attacks") or []:
            object_id = attack.get("object")
            mode_objects[object_id] = attack.get("animationKeys") or {}
            members.add(object_id)
            for sub in attack.get("subAbilities") or []:
                members.add(sub["object"])
                mode_objects[sub["object"]] = sub["animationKeys"]
                sub_parents[sub["object"]] = attack
        mode_members.setdefault(mode.get("modeIndex"), set()).update(members)

    def effective_anim(object_id, tree):
        # The mode table carries the animation remap (e.g. Attack -> Skill_3_Attack).
        return mode_objects.get(object_id, {}).get("_animKey") or tree.get("_animKey")

    def clip_key(anim):
        # Spine/baked clips may be a different name than the serialized anim key.
        return aliases.get(anim, anim)

    if override:
        for object_id, record in objects.items():
            if object_id == override or object_id.split("/", 1)[-1] == override:
                anim = effective_anim(object_id, record.get("tree") or {})
                return object_id, record, clip_key(anim)
        raise KeyError(f"object {override!r} not in trace")

    allowed = None
    if operator.get("skillSlot") == 0:
        # Normal attack only comes from mode 0.
        allowed = mode_members.get(0, set())

    clips = set()
    for clip_map in ((operator.get("animations") or {}).get("skeletons") or {}).values():
        clips.update(clip_map)
    ranked = []
    for object_id, record in objects.items():
        if allowed is not None and object_id not in allowed:
            continue
        if not attack_like(record):
            continue
        tree = record.get("tree") or {}
        routes = record.get("timingRoutes") or {}
        anim = effective_anim(object_id, tree)
        if anim:
            key = clip_key(anim)
        elif (operator.get("operator"), operator.get("skillSlot")) == ("char_4193_lemuen", 0):
            key = "Attack_Loop"
        elif operator.get("skillSlot") == 0:
            # Normal attacks without an explicit key use the default "Attack" clip.
            key = "Attack"
        else:
            # Skill attacks with no key use their own animation (e.g. Skill_Loop),
            # which may carry no OnAttack; do not borrow the normal "Attack" event.
            key = ""
        if clips and key not in clips:
            key = ""  # unknown clip: allowed for attack-like abilities, resolved as no-event
        if "preDelay" not in routes or tree.get("_category") is not None:
            continue
        score = 0
        # The mode table names the ability actually used by the current skill mode.
        if object_id in mode_objects and mode_objects[object_id].get("_animKey") == anim:
            score += 20
        if operator.get("skillSlot") and any(index and object_id in members
                                             for index, members in mode_members.items()):
            score += 20
        if operator.get("skillSlot") and "skill" in object_id.split("/", 1)[0].lower():
            score += 10
            # A skill prefab can carry the actual enhanced attack while the
            # mode still exposes its ordinary attack selector (e.g. Demetr S1).
            if routes.get("additionalAttacks") == "per_hit_animation_event":
                score += 25
        if "_additionalTimes" in tree:
            score += 5
        if "_atkScaleKey" in tree:
            score += 3
        if tree.get("_waitForAttackEvent") == 1:
            score += 2
        if "_cooldownKey" in tree:
            score += 1
        ranked.append((score, object_id, record, key))
    if not ranked:
        raise UnsupportedBranch("no animation-event attack ability in trace objects")
    ranked.sort(key=lambda item: (-item[0], item[1]))
    object_id, record, key = ranked[0][1], ranked[0][2], ranked[0][3]
    parent = sub_parents.get(object_id)
    if parent and len(parent.get("subAbilities") or []) > 1:
        variants = set()
        for sub in parent["subAbilities"]:
            anim = sub["animationKeys"].get("_animKey") or ""
            if anim:
                candidate = clip_key(anim)
            elif operator.get("skillSlot") == 0:
                candidate = "Attack"
            else:
                candidate = ""
            variants.add(candidate if candidate and candidate in clips else "")
        if "" in variants:
            raise UnsupportedBranch(f"selector attack variants have no readable clip: {sorted(variants)}")
    return object_id, record, key


def clip_seconds(trace, anim_key, override=None, client=None):
    if override:
        return float(override)
    operator = trace["operators"][0]
    skeletons = (operator.get("animations") or {}).get("skeletons") or {}
    values = [clip[anim_key]["durationSeconds"] for clip in skeletons.values() if anim_key in clip]
    if (not values and client is not None
            and (operator.get("operator"), operator.get("skillSlot")) == ("char_4193_lemuen", 0)
            and anim_key == "Attack_Loop"):
        import trace_attack_cycle
        from trace_operator import read_tools
        load = read_tools(ROOT / "_scratch/ark-il2cpp/unitypy")
        from ark_bundle import bundle_members
        resources = trace_attack_cycle.Resources(Path(client), load, bundle_members, [])
        loaded = (trace_attack_cycle.read_animations(resources, "char_4193_lemuen", [anim_key]) or {}).get("skeletons") or {}
        values = [clip[anim_key]["durationSeconds"] for clip in loaded.values() if anim_key in clip]
    if not values:
        raise UnsupportedBranch(f"clip {anim_key!r} missing from trace animations; pass --clip")
    if max(values) - min(values) > 1e-4:
        raise UnsupportedBranch(f"clip {anim_key!r} has inconsistent durations: {values}")
    return max(values)


def baked_events_for(trace, client, anim_key, skin="defaultskin", facing=None):
    operator = trace["operators"][0]
    baked = operator.get("bakedEvents") or {}
    faces = (baked.get("clips") or {}).get(anim_key)
    evidence = {"source": "trace", "path": baked.get("path"),
                "sha256": baked.get("payloadSha256"), "bundle": baked.get("bundle")}
    if faces is None:
        asset = f"dyn/gamedata/bakemuzzledata/character/{operator['operator']}_{skin}.bytes"
        document = client_index.load_index(client)
        if document is None:
            raise UnsupportedBranch("client index missing; run scripts/client_index.py build")
        hits = client_index.lookup(document, asset)
        if not hits:
            raise UnsupportedBranch(f"baked clip asset not found: {asset}")
        record = document["assets"][hits[0]]
        data, digest = baked_events.payload(client_index.open_baked(client, hits[0]))
        faces = baked_events.read_faces(data, anim_key)
        evidence = {"source": "index", "path": hits[0], "sha256": digest, "bundle": record["bundle"]}
    if not faces:
        raise UnsupportedBranch(f"no baked events for {anim_key!r}")
    primary_name = facing if facing in faces else "Front" if "Front" in faces else next(iter(faces))
    front = [event for event in faces[primary_name]["events"] if event["name"] == "OnAttack"]
    if not front:
        raise UnsupportedBranch(f"no OnAttack event in {anim_key!r}")
    different_faces = []
    for name, value in faces.items():
        other = [event for event in value["events"] if event["name"] == "OnAttack"]
        if [event["seconds"] for event in other] != [event["seconds"] for event in front]:
            different_faces.append(name)
    evidence = dict(evidence, animKey=anim_key, faces=sorted(faces), primaryFace=primary_name,
                    differingFaces=sorted(different_faces),
                    events=front,
                    allEvents={face: value["events"] for face, value in faces.items()})
    return [event["seconds"] for event in front], evidence


def resolve_branch(trace, client, record, anim_key, skin="defaultskin", facing=None):
    tree = record["tree"]
    routes = record.get("timingRoutes") or {}
    operator = trace["operators"][0]
    form = (operator["operator"], operator.get("skillSlot"))
    if routes.get("projectileGate") and not (
        form in {
            ("char_4193_lemuen", 0), ("char_4193_lemuen", 1),
            ("char_472_pasngr", 0), ("char_472_pasngr", 1),
        }
        and not tree.get("_waitForAnimEndWhenProjectileInvalid")
    ):
        raise UnsupportedBranch("projectile wait branch is not modeled")
    extra = routes.get("additionalAttacks")
    if (form == ("char_4027_heyak", 3) and anim_key and routes.get("preDelay") == "configured_wait"
            and not extra and tree.get("_preDelay", 0) > 0):
        return "fixed_wait", 1, [], {"source": "configured_wait"}
    if (form == ("char_1040_blaze2", 3) and routes.get("preDelay") == "configured_wait"
            and not extra and not anim_key
            and not any(tree.get(key) for key in ("_animKey", "_downAnimKey", "_upAnimKey"))
            and tree.get("_timeMode") == 0 and tree.get("_preDelay") == 0
            and (record.get("script") or {}).get("type") == "Torappu.Battle.Abilities.RangedAttack"):
        # Skill_3_Loop is the idle loop for this mode. The launch waits for the fixed pre-delay.
        return "fixed_wait", 1, [], {"source": "configured_wait"}
    if (routes.get("preDelay") == "configured_wait" and extra == "trigger_delta"
            and not tree.get("_animKey") and not any(tree.get(key) for key in ("_downAnimKey", "_upAnimKey"))
            and not tree.get("_affectedBySlowDown") and tree.get("_timeMode") == 0
            and (record.get("script") or {}).get("type") == "Torappu.Battle.Abilities.MultiRangedAttack"):
        count = int(tree["_additionalTimes"]) + 1
        if not 1 < count <= MAX_EVENTS or not tree["_preDelay"] > 0 or not tree["_triggerDelta"] > 0:
            raise UnsupportedBranch("invalid configured waits for a timed volley")
        return "fixed_timed_volley", count, [], {"source": "configured_wait"}
    if routes.get("preDelay") != "animation_event":
        raise UnsupportedBranch(f"pre-delay route {routes.get('preDelay')!r} is not modeled")
    if (extra == "trigger_delta" and form == ("char_129_bluep", 2) and not tree["_additionalTimes"]
            and (record.get("script") or {}).get("type") == "Torappu.Battle.Abilities.MultiRangedAttack"):
        # DoSetData stores max(0, attack@times - 1). R4 and R7 both fire once.
        if any(entry["key"] == "attack@times" and entry["value"] == 1
               for entry in operator["skills"][0]["blackboard"]):
            extra = None
    if extra == "trigger_delta":
        if form == ("char_4182_oblvns", 0) and not tree["_additionalTimes"] and not tree["_triggerDelta"]:
            extra = None
        elif form in {("char_332_archet", 3), ("char_4098_vvana", 2), ("char_4098_vvana", 3),
                      ("char_1041_angel2", 3)} and anim_key:
            count = int(tree["_additionalTimes"]) + 1
            if form[0] == "char_332_archet":
                board = operator["skills"][0]["blackboard"]
                count = int(next(entry["value"] for entry in board if entry["key"] == "attack@times"))
            if not 1 < count <= MAX_EVENTS:
                raise UnsupportedBranch("invalid attack segment count")
            baked, evidence = baked_events_for(trace, client, anim_key, skin, facing)
            return "mixed_timed_volley", count, baked[:1], evidence
        else:
            raise UnsupportedBranch("trigger_delta additional attacks are not modeled")
    if extra == "per_hit_animation_event":
        kind = "per_hit_animation_event"
        count = int(tree.get("_additionalTimes", 1)) + 1
    else:
        kind = "single_event"
        count = 1
    if not anim_key:
        if not attack_like(record):
            raise UnsupportedBranch("no animation clip and not an attack ability")
        if (form == ("char_180_amgoat", 3) and tree.get("_waitForAttackEvent")
                and not any(tree.get(key) for key in ("_animKey", "_downAnimKey", "_upAnimKey"))):
            # S3 plays the Skill_Loop channel animation, which has no OnAttack
            # (see docs/client-attack-timing-14016618.md). Model it as a no-event
            # attack: hit at cast start, post delay covers the cooldown. This is what
            # produces 4 frames at 400-428 ASPD instead of 3.
            return "no_event", 0, [], {"source": "model",
                                       "reason": "channel loop without OnAttack"}
        if (form in {("char_1045_svash2", 0), ("char_4244_tocka", 0)}
                and not any(tree.get(key) for key in ("_animKey", "_downAnimKey", "_upAnimKey"))
                and tree.get("_timeMode") == 0 and tree.get("_preDelay") == 0):
            return "timer_attack", 0, [], {"source": "configured_no_clip"}
        return "no_event", 0, [], {"source": "model", "reason": "no readable animation clip"}
    events, evidence = baked_events_for(trace, client, anim_key, skin, facing)
    if len(events) < count:
        raise UnsupportedBranch(f"{kind} needs {count} events, clip has {len(events)}")
    return kind, count, events[:count], evidence


def build_timing(probe, tree, base, clip, events, step, max_reset, max_ready, aspd, timed_count=0,
                 event_timeout=False, cooldown_cap=None, base_q32=None):
    # The client stores the character base and blackboard modifiers as float32 and
    # converts them with FP.FromFloat; callers pass the resulting Q32 when they
    # need an additive sum (And 1.6f + (-1.3f) != FP.FromDouble(0.3)).
    if base_q32 is None:
        base_q32 = q32_from_float(base)
    cooldown = probe.interval(base_q32, probe.from_double(float(aspd), None), None)
    if cooldown_cap is not None:
        # A fixed-length action (e.g. 斥罪 S1) caps the action duration while the cooldown keeps running.
        cooldown = min(cooldown, q32_from_float(cooldown_cap))
    strategy = tree.get("_resetCdStrategy")
    if strategy == 1:
        threshold = max_reset
    elif strategy == 3:
        threshold = max_ready
    else:
        raise UnsupportedBranch(f"reset cooldown strategy {strategy!r} is not modeled")
    if timed_count and not clip:
        # No clip leaves playback scale at one and duration equal to the cooldown.
        # The native pre-delay clamps to that duration; every extra shot waits on its own timer.
        pre_delay = cooldown if event_timeout else min(cooldown, probe.from_float(tree["_preDelay"], None))
        first = probe.rounded_wait(pre_delay, step)
        gap = probe.rounded_wait(probe.from_float(tree.get("_triggerDelta", 0), None), step)
        timing = Timing(cooldown, cooldown, step, threshold, max_ready, 0.0, timed_count,
                        (ct.c_float * MAX_EVENTS)(), 1, 3, first, gap)
        return timing, {"scale": 1.0, "resetStrategy": strategy, "maxAnimScale": tree.get("_maxAnimScale"),
                        "cooldownSeconds": cooldown / FP_ONE, "durationSeconds": cooldown / FP_ONE}
    if not events and not timed_count:
        # No animation event: the hit happens at cast start, post delay covers the cooldown.
        timing = Timing(cooldown, cooldown, step, threshold, max_ready, 0.0, 0,
                        (ct.c_float * MAX_EVENTS)(), 1, 3)
        return timing, {"scale": 1.0, "resetStrategy": strategy, "maxAnimScale": tree.get("_maxAnimScale"),
                        "cooldownSeconds": cooldown / FP_ONE, "durationSeconds": cooldown / FP_ONE}
    scale = max(f32(0.1), f32(probe.to_float(cooldown) / clip))
    cap = tree.get("_maxAnimScale")
    if cap is not None and cap >= 0:
        # UpdatePlaybackSpeed clamps playbackScale to _maxAnimScale (2.5 / animSlowDown when slowable).
        # The boss scenario has no action slow-down, so animSlowDown = 1.
        if tree.get("_affectedBySlowDown"):
            scale = min(scale, f32(min(2.5, cap)))
        else:
            scale = min(scale, f32(cap))
    duration = probe.from_float(f32(scale * clip), None)
    first = -1
    gap = 0
    if timed_count:
        if not events:
            first = probe.rounded_wait(min(duration, probe.from_float(f32(tree["_preDelay"] * scale), None)), step)
        gap = probe.rounded_wait(probe.from_float(f32(tree.get("_triggerDelta", 0) * scale), None), step)
    timing = Timing(
        cooldown, duration, step, threshold, max_ready,
        f32(f32(1 / scale) * probe.to_float(step)),
        timed_count or len(events), (ct.c_float * MAX_EVENTS)(*events),
        int(probe.equals(duration, cooldown, None)),
        3, first, gap,
    )
    return timing, {"scale": scale, "resetStrategy": strategy, "maxAnimScale": cap,
                    "cooldownSeconds": cooldown / FP_ONE, "durationSeconds": duration / FP_ONE}


def python_replay(timing, round_wait, count=6):
    """Independent frame automaton with single-precision animation accumulation."""
    index = 0
    casting = True
    finish_due = -1
    next_search_allowed = timing.target_search_period
    remaining = timing.cooldown
    animation_time = 0.0
    dispatched = consumed = 0
    cycles = [{"start": 0, "dispatch": [], "consume": [], "finish": -1, "next_start": -1,
               "source": 0, "remaining": 0, "reset": False}]
    frame = 0
    while frame < 32768 and index < count:
        cast = cycles[index]
        if not casting and frame >= next_search_allowed and remaining <= timing.largest_ready_remainder:
            cast["next_start"] = frame
            cast["source"] = 1
            index += 1
            next_search_allowed = frame + timing.target_search_period
            if index == count:
                break
            remaining = timing.cooldown
            animation_time = 0.0
            dispatched = consumed = 0
            finish_due = -1
            casting = True
            cycles.append({"start": frame, "dispatch": [], "consume": [], "finish": -1,
                           "next_start": -1, "source": 0, "remaining": 0, "reset": False})
            cast = cycles[index]
        if frame != cast["start"]:
            remaining = remaining - timing.step if remaining > timing.step else 0
        timed_due = (timing.timed_step > 0 and consumed < timing.event_count
                     and (frame == cast["consume"][-1] + timing.timed_step if consumed else
                          timing.first_timed_frame >= 0 and frame == cast["start"] + timing.first_timed_frame))
        if casting and (dispatched > consumed or timed_due):
            cast["consume"].append(frame)
            consumed += 1
            if consumed == timing.event_count:
                elapsed = (frame - cast["start"]) * timing.step
                delay = timing.duration - elapsed
                finish_due = frame + round_wait(delay if delay > 0 else 0)
        if casting and frame == finish_due:
            cast["finish"] = frame
            cast["remaining"] = remaining
            casting = False
            if timing.duration_matches_cooldown and remaining <= timing.largest_resettable_remainder:
                remaining = 0
                cast["reset"] = True
            if frame >= next_search_allowed and remaining <= timing.largest_ready_remainder:
                cast["next_start"] = frame
                cast["source"] = 2
                index += 1
                next_search_allowed = frame + timing.target_search_period
                if index == count:
                    break
                remaining = timing.cooldown
                animation_time = 0.0
                dispatched = consumed = 0
                finish_due = -1
                casting = True
                cycles.append({"start": frame, "dispatch": [], "consume": [], "finish": -1,
                               "next_start": -1, "source": 0, "remaining": 0, "reset": False})
                cast = cycles[index]
        if casting and timing.event_count == 0 and finish_due < 0:
            finish_due = frame + round_wait(timing.duration)
        animation_events = timing.event_count if not timing.timed_step else int(timing.first_timed_frame < 0)
        if casting and dispatched < animation_events:
            animation_time = f32(animation_time + timing.animation_step)
            while dispatched < animation_events and animation_time > timing.event_time[dispatched]:
                cast["dispatch"].append(frame)
                dispatched += 1
        frame += 1
    if index != count:
        return None
    return cycles


def replay_one(probe, replay, tree, events, base, clip, step, limits, aspd, timed_count=0,
               event_timeout=False, cooldown_cap=None, base_q32=None):
    max_reset, max_ready = limits
    timing, meta = build_timing(probe, tree, base, clip, events, step, max_reset, max_ready, aspd, timed_count,
                                event_timeout, cooldown_cap, base_q32)

    @ROUND_WAIT
    def wait_frames(seconds):
        return probe.rounded_wait(seconds, timing.step)

    cycles = (Cycle * 6)()
    for cast in cycles:
        for slot in range(MAX_EVENTS):
            cast.event_dispatch[slot] = -1
            cast.event_consume[slot] = -1
    if not replay(ct.byref(timing), wait_frames, cycles, len(cycles)):
        raise RuntimeError(f"replay stalled at {aspd} ASPD")

    reference = python_replay(timing, wait_frames, len(cycles))
    if reference is None:
        raise RuntimeError(f"reference replay stalled at {aspd} ASPD")
    period = cycles[0].next_start - cycles[0].start
    for cast, expected in zip(cycles, reference):
        if (cast.start, cast.finish, cast.next_start, cast.reset_cooldown) != \
                (expected["start"], expected["finish"], expected["next_start"], expected["reset"]):
            raise RuntimeError(f"compiled/reference mismatch at {aspd} ASPD")
        if [cast.event_consume[i] for i in range(timing.event_count)] != expected["consume"]:
            raise RuntimeError(f"event consumption mismatch at {aspd} ASPD")
        if cast.next_start - cast.start != period:
            raise RuntimeError(f"unstable period at {aspd} ASPD")

    first = cycles[0]
    has_events = timing.event_count > 0
    total = int(aspd) if float(aspd).is_integer() else aspd
    return {
        "fps": 20 if step == probe.from_double(DEFAULT_STEP, None) else 30,
        "total_aspd": total,
        "attack_interval_frames": period,
        "attack_interval_seconds": f"{period * timing.step / FP_ONE:.9f}",
        "raw_interval_seconds": f"{timing.cooldown / FP_ONE:.9f}",
        "playback_scale": f"{meta['scale']:.9f}",
        "event_count": timing.event_count,
        "first_event_dispatch_frame": first.event_dispatch[0] if has_events else -1,
        "first_event_consume_frame": first.event_consume[0] if has_events else -1,
        "last_event_dispatch_frame": first.event_dispatch[timing.event_count - 1] if has_events else -1,
        "last_event_consume_frame": first.event_consume[timing.event_count - 1] if has_events else -1,
        "event_consume_frames": " ".join(str(first.event_consume[i]) for i in range(timing.event_count)),
        "cast_end_frame": first.finish,
        "remaining_at_cast_end_seconds": f"{first.remaining_at_finish / FP_ONE:.9f}",
        "reset_at_cast_end": bool(first.reset_cooldown),
        "second_start_source": {1: "state_tick", 2: "finish_callback"}[first.next_start_source],
        "cycle_start_frames": " ".join(str(cast.start) for cast in cycles) + f" {cycles[-1].next_start}",
    }


def attack_group(operator, object_id):
    """Find the mode's actual timer owner, including unflattened selector configs."""
    for mode in operator["modes"]:
        for attack in mode["attacks"]:
            parent = attack["object"]
            record = operator["objects"].get(parent, {})
            kind = (record.get("script") or {}).get("type", "").split(".")[-1]
            if kind not in ("AbilityRandomGroup", "AbilitySelectableGroup", "AbilityFirstSucceedGroup",
                            "BurstAttackGroup"):
                continue
            tree = record["tree"]
            children = []
            for item in tree.get("_abilities") or tree.get("_abilityConfigs") or []:
                ref = item.get("_ability", item)
                if not ref.get("m_FileID") and ref.get("m_PathID"):
                    children.append(f"{parent.split('/')[0]}/{ref['m_PathID']}")
            if object_id not in children:
                continue
            index = tree.get("_coolDownAbilityIndex", -1)
            if (tree.get("_timeMode") != 0 or not 0 <= index < len(children)
                    or len(children) != len(tree.get("_abilities") or tree.get("_abilityConfigs"))
                    or operator["objects"].get(children[index], {}).get("tree", {}).get("_cooldownKey") != "duration"
                    or not tree.get("_clearInternalCooldownWhenFinish")
                    or tree.get("_updateCooldownBySubAbilityCooldownDuringCasting")):
                raise UnsupportedBranch(f"unverified group cooldown: {parent}")
            return {"object": parent, "type": kind, "field": attack["field"], "mode": mode["modeIndex"]}
    return None


def build_plan(trace, client, fps=20, object_override=None, skin="defaultskin", clip_override=None,
               facing=None, base_interval=None, cooldown_cap=None, base_q32=None):
    operator = trace["operators"][0]
    base = operator.get("characterBaseAttackSeconds") if base_interval is None else base_interval
    if base_q32 is None:
        base_q32 = q32_from_float(base)
    object_id, record, anim_key = resolve_ability(trace, object_override)
    tree = record["tree"]
    kind, count, events, evidence = resolve_branch(trace, client, record, anim_key, skin, facing)
    event_timeout = kind == "timeout_attack"
    timed_count = count if event_timeout or kind in ("fixed_timed_volley", "mixed_timed_volley", "fixed_wait") else 0
    if kind == "fixed_timed_volley":
        anim_key = ""
    clip = clip_seconds(trace, anim_key, clip_override, client) if count and anim_key else None
    probe = NativeProbe(client)
    step = probe.from_double(DEFAULT_STEP, None) if fps == 20 else probe.from_float(probe.default_step, None)
    group = attack_group(operator, object_id)
    limits = probe_limits(probe)
    if group:
        # Normal completion passes resetCd=false to the parent. Only the child's
        # timer is cleared early. Keep the parent's natural readiness tolerance.
        limits = (-1, limits[1])
    return {
        "operator": operator, "object": object_id, "record": record, "tree": tree,
        "base": base, "base_q32": base_q32, "clip": clip, "events": events, "kind": kind, "count": count,
        "evidence": evidence, "timed_count": timed_count, "event_timeout": event_timeout,
        "anim": anim_key, "probe": probe, "step": step, "limits": limits, "group": group,
        "fps": fps, "cooldown_cap": cooldown_cap,
    }


def timing_at(plan, aspd):
    return build_timing(plan["probe"], plan["tree"], plan["base"], plan["clip"], plan["events"],
                        plan["step"], plan["limits"][0], plan["limits"][1], aspd,
                        plan["timed_count"], plan["event_timeout"], plan["cooldown_cap"],
                        plan["base_q32"])[0]


def cycle_at(plan, aspd, count=1):
    timing = timing_at(plan, aspd)
    cycles = python_replay(timing, lambda delay: plan["probe"].rounded_wait(delay, timing.step), count)
    if cycles is None:
        raise RuntimeError(f"reference replay stalled at {aspd} ASPD")
    return cycles[0]


def frames_at(plan, aspd):
    cast = cycle_at(plan, aspd, 1)
    return cast["next_start"] - cast["start"]


def cycle_c(plan, aspd, count=1):
    """One cycle from the compiled C automaton (fast path for breakpoint scans)."""
    timing = timing_at(plan, aspd)
    replay = plan.get("replay")
    if replay is None:
        replay = plan["replay"] = compile_core()

    @ROUND_WAIT
    def wait_frames(seconds):
        return plan["probe"].rounded_wait(seconds, timing.step)

    cycles = (Cycle * count)()
    for cast in cycles:
        for slot in range(MAX_EVENTS):
            cast.event_dispatch[slot] = -1
            cast.event_consume[slot] = -1
    if not replay(ct.byref(timing), wait_frames, cycles, count):
        raise RuntimeError(f"replay stalled at {aspd} ASPD")
    return cycles[0]


def frames_at_c(plan, aspd):
    cast = cycle_c(plan, aspd, 1)
    return cast.next_start - cast.start


def row_at(plan, aspd):
    cast = cycle_at(plan, aspd, 1)
    return (cast["next_start"] - cast["start"], cast["finish"], tuple(cast["consume"]), cast["reset"])


def row_at_c(plan, aspd):
    cast = cycle_c(plan, aspd, 1)
    return (cast.next_start - cast.start, cast.finish,
            tuple(cast.event_consume[index] for index in range(plan["count"])),
            bool(cast.reset_cooldown))


def replay_trace(trace, client, aspd_range, fps=20, object_override=None, skin="defaultskin",
                 clip_override=None, anchors=None, facing=None, base_interval=None, aspd_step=1.0,
                 cooldown_cap=None, breakpoints=None, light=False, base_q32=None):
    plan = build_plan(trace, client, fps, object_override, skin, clip_override, facing, base_interval,
                      cooldown_cap, base_q32)
    operator, probe, step, limits = plan["operator"], plan["probe"], plan["step"], plan["limits"]
    clock = (trace.get("native") or {}).get("bossStepClock") or {}
    replay = compile_core()
    fps_value = 20 if step == probe.from_double(DEFAULT_STEP, None) else 30
    # Iterate tenths (or whole units) as integers to avoid 0.1 accumulation drift.
    step10 = max(1, int(round(aspd_step * 10)))
    start10 = int(round(aspd_range[0] * 10))
    stop10 = int(round(aspd_range[1] * 10))
    speeds = [speed10 / 10 for speed10 in range(start10, stop10, step10)]
    if light:
        # Full C+Python validation on every whole ASPD point; the fractional
        # points come from the same compiled automaton (cross-checked by gates).
        rows = []
        for speed in speeds:
            if float(speed).is_integer():
                rows.append(replay_one(probe, replay, plan["tree"], plan["events"], plan["base"],
                                       plan["clip"], step, limits, speed, plan["timed_count"],
                                       plan["event_timeout"], cooldown_cap, plan["base_q32"]))
            else:
                rows.append({"fps": fps_value, "total_aspd": speed,
                             "attack_interval_frames": frames_at_c(plan, speed),
                             "event_consume_frames": "", "cast_end_frame": -1,
                             "reset_at_cast_end": False})
    else:
        rows = [replay_one(probe, replay, plan["tree"], plan["events"], plan["base"], plan["clip"], step,
                           limits, speed, plan["timed_count"], plan["event_timeout"], cooldown_cap,
                           plan["base_q32"])
                for speed in speeds]
    baseline = next((row for row in rows if row["total_aspd"] == 100), rows[0])
    for row in rows:
        row["relative_damage_percent"] = f"{100 * baseline['attack_interval_frames'] / row['attack_interval_frames']:.6f}"

    checked = {}
    for speed, expected in (anchors or {}).items():
        actual = next((row["attack_interval_frames"] for row in rows if row["total_aspd"] == int(speed)), None)
        checked[speed] = {"expected": expected, "actual": actual, "ok": actual == expected}
    summary = {
        "operator": operator["operator"], "skillSlot": operator.get("skillSlot"), "rank": (operator.get("skills") or [{}])[0].get("rank"),
        "object": plan["object"], "animKey": plan["anim"], "rawAnimKey": plan["tree"].get("_animKey"),
        "animKeyRemapped": plan["tree"].get("_animKey") != plan["anim"], "branch": plan["kind"],
        "eventCount": plan["count"],
        "baseAttackSeconds": plan["base"], "clipSeconds": plan["clip"], "fps": fps,
        "stepSeconds": step / FP_ONE, "bossStepClock": clock,
        "resetStrategy": plan["tree"].get("_resetCdStrategy"), "cooldownGroup": plan["group"],
        "maxAnimScale": plan["tree"].get("_maxAnimScale"),
        "animatedField": plan["tree"].get("_animKey"), "baked": plan["evidence"],
        "baselineAspd": baseline["total_aspd"], "baselineFrames": baseline["attack_interval_frames"],
        "aspd": [rows[0]["total_aspd"], rows[-1]["total_aspd"]],
        "anchors": checked, "warnings": operator.get("warnings") or [],
    }
    if breakpoints:
        # Scan resolution is independent of whether this timer can reset early.
        tolerance = (probe_limits(probe)[0] / FP_ONE) if breakpoints is True else float(breakpoints)
        low = aspd_range[0]
        high = aspd_range[1] - aspd_step
        step_at = lambda value: attack_breakpoints.adaptive_step(value, tolerance, plan["base"])
        runs = attack_breakpoints.find_runs(lambda value: frames_at_c(plan, value), low, high, step_at)
        # The scan runs on the C automaton; re-check every edge with the Python model.
        attack_breakpoints.verify_runs(lambda value: frames_at(plan, value), runs, low, high)
        summary["breakpoints"] = [{"aspd": start, "frames": frames} for start, frames in runs]
    return rows, summary


def write_csv(rows, path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def parse_range(text):
    low, _, high = text.partition(":")
    return int(low), int(high) + 1


def parse_aspd_range(text):
    """Accept ``20:600`` (whole units) or ``100.8`` / ``100.8:101.2`` (0.1 steps)."""
    if ":" in text:
        low, _, high = text.partition(":")
        if "." not in low and "." not in high:
            return parse_range(text), 1.0
        return (float(low), float(high) + 0.1), 0.1
    value = float(text)
    return (value, value + 0.1), 0.1


def parse_anchors(text):
    anchors = {}
    for item in filter(None, (part.strip() for part in text.split(","))):
        speed, _, frames = item.partition(":")
        anchors[speed] = int(frames)
    return anchors


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--trace", type=Path, required=True)
    parser.add_argument("--client-root", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True, help="CSV output")
    parser.add_argument("--summary", type=Path, help="JSON summary output")
    parser.add_argument("--aspd", default="10:600")
    parser.add_argument("--fps", type=int, choices=(20, 30), default=20)
    parser.add_argument("--object", help="Override the attack ability object id")
    parser.add_argument("--skin", default="defaultskin")
    parser.add_argument("--clip", type=float, help="Override the clip duration in seconds")
    parser.add_argument("--anchor", default="", help="e.g. 100:32,581:6")
    args = parser.parse_args()

    trace = json.loads(args.trace.read_text(encoding="utf-8"))
    client = args.client_root.resolve(strict=True)
    aspd_range, aspd_step = parse_aspd_range(args.aspd)
    rows, summary = replay_trace(trace, client, aspd_range, args.fps, args.object,
                                 args.skin, args.clip, parse_anchors(args.anchor), aspd_step=aspd_step)
    write_csv(rows, args.out)
    if args.summary:
        args.summary.write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    print(f"{summary['operator']} S{summary['skillSlot']} {summary['branch']} "
          f"({summary['animKey'] or 'no-clip'}, {summary['eventCount']} events, "
          f"clip {summary['clipSeconds']:.6f}s)" if summary["clipSeconds"] is not None else
          f"{summary['operator']} S{summary['skillSlot']} {summary['branch']} "
          f"(no-clip, {summary['eventCount']} events)")
    for row in rows:
        if row["total_aspd"] in (100, 200, 300, 400, 500, 581, 600):
            print(f"  {row['total_aspd']:>3} ASPD -> {row['attack_interval_frames']:>3} frames "
                  f"({row['relative_damage_percent']}%)")
    increases = [b["total_aspd"] for a, b in zip(rows, rows[1:])
                 if b["attack_interval_frames"] > a["attack_interval_frames"]]
    print(f"  {len(increases)} upward frame transitions: {increases}")
    failed = {speed: item for speed, item in summary["anchors"].items() if not item["ok"]}
    if failed:
        raise SystemExit(f"anchor mismatch: {failed}")


if __name__ == "__main__":
    main()
