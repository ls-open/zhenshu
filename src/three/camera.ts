export type Vec3 = readonly [number, number, number];

type FixedCameraBase = Readonly<{
  position: Vec3;
  target?: Vec3;
  near?: number;
  far?: number;
}>;

export type PerspectiveFixedCamera = FixedCameraBase & Readonly<{
  projection?: 'perspective';
  fov: number;
}>;

export type OrthographicFixedCamera = FixedCameraBase & Readonly<{
  projection: 'orthographic';
  /** 画面纵向覆盖的世界坐标高度，横向范围按画布宽高比推导。 */
  viewHeight: number;
  zoom?: number;
}>;

export type FixedCameraConfig = PerspectiveFixedCamera | OrthographicFixedCamera;

export type ResolvedFixedCamera =
  | Readonly<{
      projection: 'perspective';
      position: Vec3;
      target: Vec3;
      near: number;
      far: number;
      fov: number;
    }>
  | Readonly<{
      projection: 'orthographic';
      position: Vec3;
      target: Vec3;
      near: number;
      far: number;
      left: number;
      right: number;
      top: number;
      bottom: number;
      zoom: number;
    }>;

const assertVec3 = (value: Vec3, label: string): void => {
  if (!Array.isArray(value) || value.length !== 3 || value.some((part) => !Number.isFinite(part))) {
    throw new RangeError(`${label} 必须是三个有限数`);
  }
};

/** 把作品声明的固定机位换算成 Three.js 相机参数，不包含任何随时间变化的量。 */
export const resolveFixedCamera = (camera: FixedCameraConfig, width: number, height: number): ResolvedFixedCamera => {
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
    throw new RangeError(`FixedThreeCanvas 需要正数宽高，收到 ${width}×${height}`);
  }
  assertVec3(camera.position, 'camera.position');
  const target = camera.target ?? [0, 0, 0];
  assertVec3(target, 'camera.target');
  const near = camera.near ?? 0.1;
  const far = camera.far ?? 100;
  if (!Number.isFinite(near) || near <= 0 || !Number.isFinite(far) || far <= near) {
    throw new RangeError(`camera.near/far 必须满足 0 < near < far，收到 ${near}/${far}`);
  }

  if (camera.projection === 'orthographic') {
    if (!Number.isFinite(camera.viewHeight) || camera.viewHeight <= 0) {
      throw new RangeError(`正交机位 viewHeight 必须是正数，收到 ${camera.viewHeight}`);
    }
    const zoom = camera.zoom ?? 1;
    if (!Number.isFinite(zoom) || zoom <= 0) {
      throw new RangeError(`正交机位 zoom 必须是正数，收到 ${zoom}`);
    }
    const halfHeight = camera.viewHeight / 2;
    const halfWidth = halfHeight * (width / height);
    return Object.freeze({
      projection: 'orthographic',
      position: camera.position,
      target,
      near,
      far,
      left: -halfWidth,
      right: halfWidth,
      top: halfHeight,
      bottom: -halfHeight,
      zoom,
    });
  }

  if (!Number.isFinite(camera.fov) || camera.fov <= 0 || camera.fov >= 180) {
    throw new RangeError(`透视机位 fov 必须在 0 与 180 之间，收到 ${camera.fov}`);
  }
  return Object.freeze({
    projection: 'perspective',
    position: camera.position,
    target,
    near,
    far,
    fov: camera.fov,
  });
};
