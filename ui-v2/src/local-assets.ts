interface LocalAssets {
  readonly art: Partial<Record<'operators' | 'equipment' | 'covenants' | 'modules' | 'module-types' | 'skills', string>>;
  /** 可选等阶角标素材：public/ui-art/tiers/tier-{1..6}.(webp|png|svg) */
  readonly tiers?: Readonly<Record<string, string>>;
  /** 可选装备框底图与角标：public/ui-art/gear-frames/(normal|golden|badge-normal|badge-golden).(webp|png|svg) */
  readonly gearFrames?: Readonly<Record<string, string>>;
  /** 可选 Boss 头像素材：public/ui-art/bosses/<bossId>.(webp|png|svg) 及可选 dummy.(webp|png|svg) */
  readonly bosses?: Readonly<Record<string, string>>;
  readonly browserCv: boolean;
  readonly backendCv: boolean;
}

declare const __LOCAL_ASSETS__: LocalAssets;

export const localAssets: LocalAssets = typeof __LOCAL_ASSETS__ === 'undefined'
  ? { art: {}, tiers: {}, gearFrames: {}, bosses: {}, browserCv: false, backendCv: false }
  : __LOCAL_ASSETS__;
