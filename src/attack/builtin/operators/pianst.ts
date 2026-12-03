import { genericKitMechanics } from './generic.ts';
import { strike } from './helpers.ts';
import type { OperatorConfig, OperatorMechanics, BattleActions } from './types.ts';

export const pianst = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, moduleType } = cfg;
  const moduleOn = moduleType === 'X' && stage > 0;
  const s2ExplodeScale = 1.9;
  const echoScale = 0.8;
  const moduleArtsScale = 0.1;
  return {
    ...base,
    fire(ctx: BattleActions, active: boolean) {
      base.fire(ctx, active);
      if (!moduleOn) return;
      const target = ctx.targets[0];
      if (target === undefined) return;
      strike(ctx, target, 'arts', moduleArtsScale, active ? 'skill' : 'attack', true, 0, 'pianst.module.arts');
    },
    skillFinished(ctx: BattleActions) {
      base.skillFinished?.(ctx);
      if (index !== 2) return;
      for (const target of ctx.targets) {
        strike(ctx, target, 'arts', s2ExplodeScale, 'skill', false, 0, 'pianst.s2.explode');
      }
    },
    onHitBy(ctx: BattleActions, target: number) {
      strike(ctx, target, 'arts', echoScale, 'proc', true, 0, 'pianst.talent.echo');
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      'talent Echo: triggers a 0.8xATK arts counter-hit on every hit-by event; hit-by events do not carry a damage type, so it is approximated as any incoming attack rather than filtered to arts attacks',
      'talent Echo: with no hit-by event in the scenario it never triggers (0 counter-hits precomputed)',
      'S1 Flurry of Fingers: atkPct window handled by generic; magic resistance +80 is survival and ignored',
      'S2 Song Shakes the Halls: hp/max_hp, taunt and on-hit atk stacking (max 10, +24% each) depend on being hit and are ignored (0 stacks with no hit-by); the on-skill-finish 1.9xATK arts AoE to all targets is modeled',
      'X module: fixed max_hp/def are added by the frame; overrideTrait "skill-active attacks deal arts and deal extra 10% ATK arts on attack and when hit" is modeled only as the extra 0.1xATK arts per attack; the when-hit half depends on hit-by and is ignored',
    ],
  };
};
