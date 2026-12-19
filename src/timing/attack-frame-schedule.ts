import { aspdIndex, aspdStarts, clampAspd } from './aspd-breakpoints.ts';
import { durationQ32, intervalQ32, q32FromFloat } from './attack-timing-math.ts';

/** Offsets are logical frames. Emissions are consumption frames, never animator dispatch frames.
 * Cooldown and duration values are raw Q32 seconds. */
export type AttackFrameRow = readonly [
  cycle: number, finish: number, cooldown: number, duration: number, emissions: readonly number[], clearOnFinish: boolean,
];

/** A steady-state row without the ASPD-dependent Q32 quantities. */
export type AttackFramePlan = readonly (number | readonly number[] | boolean)[];

export interface AttackFrameForm {
  /** Forms with the same component can change mid-attack without interrupting its emissions. */
  readonly component: string;
  /** Only supplied when a parent group owns readiness for the selected child. */
  readonly cooldownOwner?: string;
  readonly baseInterval: number;
  /** Client FP.FromFloat base, precomputed because additive forms are not a double sum. */
  readonly baseQ32?: number;
  readonly attachCooldown: string;
  /** If present, a matching action duration can clear up to this much remaining cooldown. */
  readonly finishResetTolerance: number | null;
  /** 'cooldown' means duration equals cooldown; otherwise use clipSeconds. */
  readonly durationMode: string;
  readonly clipSeconds: number | null;
  readonly maxAnimScale: number | null;
  readonly affectedBySlowDown: boolean;
  readonly uniqueRows: readonly AttackFramePlan[];
  /** Delta-encoded ceil(aspd * 1e6) breakpoints. */
  readonly starts: readonly number[];
}

export interface AttackFrameProfile {
  readonly tickRate: number;
  readonly minimumAspd: number;
  readonly maximumAspd: number;
  readonly aspdScale: number;
  readonly step: number;
  readonly readyTolerance: number;
  readonly durationTolerance: number;
  readonly forms: Readonly<Record<string, AttackFrameForm>>;
}

export function attackFrameRow(profile: AttackFrameProfile, key: string, aspd: number, interval: number) {
  const form = profile.forms[key];
  if (!form || !Number.isFinite(aspd) || !Number.isFinite(interval)) return;
  const clamped = clampAspd(aspd, profile.minimumAspd, profile.maximumAspd);
  if (Math.abs(interval - form.baseInterval * 100 / clamped) > 1e-8) return;
  const starts = aspdStarts(form, form.starts, profile.aspdScale);
  const index = aspdIndex(starts, clamped);
  const plan = index < 0 ? undefined : form.uniqueRows[index];
  if (!plan) return;
  const cooldown = intervalQ32(form.baseQ32 ?? Number(q32FromFloat(form.baseInterval)), clamped);
  const duration = form.durationMode === 'cooldown'
    ? cooldown
    : durationQ32(cooldown, form.clipSeconds, form.maxAnimScale, form.affectedBySlowDown);
  return [plan[0] as number, plan[1] as number, cooldown, duration,
    plan[2] as unknown as readonly number[], Boolean(plan[3])] as const;
}

interface Timer {
  readonly row: AttackFrameRow;
  readonly anchor: number;
  readonly remaining: number;
}

export interface AttackFrameStart {
  readonly targets: readonly number[];
  readonly castIndex: number | null;
}

export type EmitAttackFrame = (form: string, segment: number, start: AttackFrameStart) => void;

interface Attack {
  readonly form: string;
  readonly start: number;
  readonly row: AttackFrameRow;
  readonly context: AttackFrameStart;
  nextEmission: number;
  clearOnFinish: boolean;
}

const ONE = 1n << 32n;

/** Pass once on actual detach/attach with FSM restart, even if the component is reused.
 * State is sampled immediately before Stop. The caller owns targets and cast permission. */
export interface AttackRestart {
  readonly state: 'idle' | 'attack';
  readonly phase: 'beforeFsm' | 'buffTick' | 'afterCooldown';
}

/** The table owns each attack's emission, finish and steady start-to-start offsets. */
export class AttackFrameSchedule {
  readonly profile: AttackFrameProfile;
  private readonly detached = new Map<string, Timer>();
  private timer: Timer | undefined;
  private attack: Attack | undefined;
  private component: string | undefined;
  private owner: string | undefined;
  private state: AttackRestart['state'] = 'idle';
  nextStart = 0;

  get hasAction() { return this.attack !== undefined; }

  due(frame: number) {
    const action = this.attack;
    return !!action && (frame >= action.start + action.row[1] ||
      frame >= action.start + (action.row[4][action.nextEmission] ?? Infinity));
  }

  /** No valid attack on this FSM check. A pending action keeps its state. */
  idle() { if (!this.attack) this.state = 'idle'; }

  syncMode(frame: number, key: string, row: AttackFrameRow, phase: AttackRestart['phase']) {
    const changed = this.component !== undefined && this.component !== this.profile.forms[key]!.component;
    this.sync(frame, key, row, changed ? { state: this.state, phase } : undefined);
  }

  constructor(profile: AttackFrameProfile) {
    this.profile = profile;
  }

  private lookup: { key: string; aspd: number; interval: number; row: AttackFrameRow | undefined } | undefined;

  resolveRow(key: string, aspd: number, interval: number) {
    const last = this.lookup;
    if (last && last.key === key && last.aspd === aspd && last.interval === interval) return last.row;
    const row = attackFrameRow(this.profile, key, aspd, interval);
    this.lookup = { key, aspd, interval, row };
    return row;
  }

  private remainingAt(timer: Timer, frame: number) {
    return Math.max(0, timer.remaining - Math.max(0, frame - timer.anchor) * this.profile.step);
  }

  private canClear(attack: Attack, timer: Timer) {
    const form = this.profile.forms[attack.form]!;
    if (form.cooldownOwner && form.cooldownOwner !== form.component) return false;
    const tolerance = form.finishResetTolerance;
    return tolerance != null &&
      Math.abs(attack.row[3] - timer.row[2]) <= this.profile.durationTolerance &&
      this.remainingAt(timer, attack.start + attack.row[1]) <= tolerance;
  }

  sync(frame: number, key: string, row: AttackFrameRow, restart?: AttackRestart) {
    const form = this.profile.forms[key]!;
    const owner = form.cooldownOwner ?? form.component;
    const previous = this.timer;
    if (!restart && this.component === form.component && this.owner === owner && row[2] === previous?.row[2]) return;
    // Freeze the outgoing timer at the last completed ability tick.
    const anchor = restart?.phase === 'afterCooldown' ? frame : frame - 1;
    let remaining: number;
    if (restart || this.component !== form.component || this.owner !== owner || !previous) {
      if (previous && this.owner !== undefined) {
        this.detached.set(this.owner, { ...previous, anchor, remaining: this.remainingAt(previous, anchor) });
      }
      this.attack = undefined;
      this.component = form.component;
      const saved = this.detached.get(owner);
      remaining = (form.attachCooldown === 'keepElapsed' || (owner === this.owner && owner !== form.component)) && saved
        ? Math.max(0, row[2] - (saved.row[2] - saved.remaining))
        : 0;
      this.owner = owner;
    } else {
      const oldPeriod = BigInt(previous.row[2]);
      const newPeriod = BigInt(row[2]);
      const oldRemaining = BigInt(this.remainingAt(previous, anchor));
      // ResetButKeepProgress truncates each Q32 operation separately.
      const elapsedFraction = ONE - oldRemaining * ONE / oldPeriod;
      remaining = Number(newPeriod - elapsedFraction * newPeriod / ONE);
    }
    const timer = { row, anchor, remaining };
    this.timer = timer;
    const untilReady = Math.max(0, Math.ceil((remaining - this.profile.readyTolerance) / this.profile.step));
    const attack = this.attack;
    if (!attack) {
      // AttackState.OnEnter can try immediately. IdleState needs a regular FSM tick.
      // A timer becoming ready during an ability tick is visible at the following FSM tick.
      const firstCheck = restart?.state === 'idle' && restart.phase !== 'beforeFsm' ? frame + 1 : frame;
      this.nextStart = untilReady === 0 ? firstCheck : anchor + untilReady + 1;
      return;
    }
    const finish = attack.start + attack.row[1];
    attack.clearOnFinish = this.canClear(attack, timer);
    const readyAfterTick = anchor + untilReady;
    this.nextStart = attack.clearOnFinish || readyAfterTick <= finish ? finish : readyAfterTick + 1;
  }

  /** Deliver due segments in order. A cancelled attack loses all pending segments. */
  advance(frame: number, key: string, emit: EmitAttackFrame) {
    if (this.component !== this.profile.forms[key]?.component) this.attack = undefined;
    const attack = this.attack;
    if (!attack || !this.timer) return;
    let offset = attack.row[4][attack.nextEmission];
    while (offset !== undefined && attack.start + offset <= frame) {
      emit(attack.form, attack.nextEmission++, attack.context);
      // A synchronous hit can detach this component or start a replacement cast.
      if (this.attack !== attack) return;
      offset = attack.row[4][attack.nextEmission];
    }
    const finish = attack.start + attack.row[1];
    if (frame < finish) return;
    if (attack.clearOnFinish) this.timer = { ...this.timer, anchor: finish, remaining: 0 };
    this.attack = undefined;
  }

  /** StartCoroutine runs the new action up to its first suspension before returning. */
  start(frame: number, form: string, row: AttackFrameRow, context: AttackFrameStart, emit: EmitAttackFrame) {
    this.state = 'attack';
    this.attack = { form, start: frame, row, context, nextEmission: 0, clearOnFinish: row[5] && this.owner === this.component };
    this.timer = { row, anchor: frame, remaining: row[2] };
    this.nextStart = frame + row[0];
    if (this.owner !== this.component) {
      // A grouped child may finish before its parent's first ready tick.
      const ready = Math.ceil((row[2] - this.profile.readyTolerance) / this.profile.step);
      if (ready > row[1]) this.nextStart = Math.max(this.nextStart, frame + ready + 1);
    }
    this.advance(frame, form, emit);
  }
}
