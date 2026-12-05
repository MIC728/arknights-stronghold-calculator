/** Offsets are logical frames. Cooldown and duration values are raw Q32 seconds. */
export type AttackFrameRow = readonly [
  cycle: number, finish: number, cooldown: number, duration: number, emissions: readonly number[], clearOnFinish: boolean,
];

export interface AttackFrameForm {
  /** Forms with the same component can change mid-attack without interrupting its emissions. */
  readonly component: string;
  readonly baseInterval: number;
  readonly attachCooldown: 'keepElapsed' | 'ready';
  /** If present, a matching action duration can clear up to this much remaining cooldown. */
  readonly finishResetTolerance: number | null;
  readonly rows: readonly AttackFrameRow[];
}

export interface AttackFrameProfile {
  readonly tickRate: number;
  readonly minimumAspd: number;
  readonly step: number;
  readonly readyTolerance: number;
  readonly durationTolerance: number;
  readonly forms: Readonly<Record<string, AttackFrameForm>>;
}

export function attackFrameRow(profile: AttackFrameProfile, key: string, aspd: number, interval: number) {
  const form = profile.forms[key];
  if (!form || !Number.isInteger(aspd) || !Number.isFinite(interval) ||
      Math.abs(interval - form.baseInterval * 100 / aspd) > 1e-8) return;
  return form.rows[aspd - profile.minimumAspd];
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

/** The table owns each attack's emission, finish and steady start-to-start offsets. */
export class AttackFrameSchedule {
  private readonly profile: AttackFrameProfile;
  private readonly detached = new Map<string, Timer>();
  private timer: Timer | undefined;
  private attack: Attack | undefined;
  private component: string | undefined;
  nextStart = 0;

  constructor(profile: AttackFrameProfile) {
    this.profile = profile;
  }

  private remainingAt(timer: Timer, frame: number) {
    return Math.max(0, timer.remaining - Math.max(0, frame - timer.anchor) * this.profile.step);
  }

  private canClear(attack: Attack, timer: Timer) {
    const tolerance = this.profile.forms[attack.form]?.finishResetTolerance;
    return tolerance != null &&
      Math.abs(attack.row[3] - timer.row[2]) <= this.profile.durationTolerance &&
      this.remainingAt(timer, attack.start + attack.row[1]) <= tolerance;
  }

  sync(frame: number, key: string, row: AttackFrameRow) {
    const form = this.profile.forms[key]!;
    const previous = this.timer;
    if (this.component === form.component && row[2] === previous?.row[2]) return;
    // Stat and mode changes arrive before the current frame's cooldown tick.
    const anchor = frame - 1;
    let remaining: number;
    if (this.component !== form.component || !previous) {
      if (previous && this.component !== undefined) {
        this.detached.set(this.component, { ...previous, anchor, remaining: this.remainingAt(previous, anchor) });
      }
      this.attack = undefined;
      this.component = form.component;
      const saved = this.detached.get(form.component);
      remaining = form.attachCooldown === 'keepElapsed' && saved
        ? Math.max(0, row[2] - (saved.row[2] - saved.remaining))
        : 0;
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
      this.nextStart = frame + untilReady;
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
    const timer = this.timer;
    if (!attack || !timer) return;
    let offset = attack.row[4][attack.nextEmission];
    while (offset !== undefined && attack.start + offset <= frame) {
      emit(attack.form, attack.nextEmission++, attack.context);
      offset = attack.row[4][attack.nextEmission];
    }
    const finish = attack.start + attack.row[1];
    if (frame < finish) return;
    if (attack.clearOnFinish) this.timer = { ...timer, anchor: finish, remaining: 0 };
    this.attack = undefined;
  }

  start(frame: number, form: string, row: AttackFrameRow, context: AttackFrameStart) {
    this.attack = { form, start: frame, row, context, nextEmission: 0, clearOnFinish: row[5] };
    this.timer = { row, anchor: frame, remaining: row[2] };
    this.nextStart = frame + row[0];
  }
}
