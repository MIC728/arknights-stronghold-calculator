interface LocalAssets {
  readonly art: Partial<Record<'operators' | 'equipment' | 'covenants' | 'modules' | 'module-types' | 'skills', string>>;
  readonly browserCv: boolean;
  readonly backendCv: boolean;
}

declare const __LOCAL_ASSETS__: LocalAssets;

export const localAssets: LocalAssets = typeof __LOCAL_ASSETS__ === 'undefined'
  ? { art: {}, browserCv: false, backendCv: false }
  : __LOCAL_ASSETS__;
