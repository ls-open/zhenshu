export type ToneMappingMode = 'none' | 'linear' | 'reinhard' | 'cineon' | 'aces' | 'agx' | 'neutral';
export type ShadowMapMode = 'none' | 'basic' | 'pcf' | 'pcfSoft' | 'vsm';

export type FixedThreeRendererConfig = Readonly<{
  /** 是否保留透明背景，默认 true。 */
  alpha?: boolean;
  antialias?: boolean;
  /** 默认 none；写实材质可显式选择 aces，但不会由底座替作品决定。 */
  toneMapping?: ToneMappingMode;
  exposure?: number;
  /** 默认关闭；需要模型投影时显式开启，阴影仍由场景中的灯光与网格控制。 */
  shadowMap?: ShadowMapMode;
}>;

export type ResolvedFixedThreeRendererConfig = Readonly<{
  alpha: boolean;
  antialias: boolean;
  toneMapping: ToneMappingMode;
  exposure: number;
  shadowMap: ShadowMapMode;
}>;

export const resolveFixedThreeRendererConfig = (
  config: FixedThreeRendererConfig = {},
): ResolvedFixedThreeRendererConfig => {
  const exposure = config.exposure ?? 1;
  if (!Number.isFinite(exposure) || exposure < 0) {
    throw new RangeError('Three.js exposure 必须是非负有限数');
  }
  return Object.freeze({
    alpha: config.alpha ?? true,
    antialias: config.antialias ?? true,
    toneMapping: config.toneMapping ?? 'none',
    exposure,
    shadowMap: config.shadowMap ?? 'none',
  });
};
