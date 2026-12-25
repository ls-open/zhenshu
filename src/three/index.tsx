import React, {useLayoutEffect, useRef} from 'react';
import {useCurrentFrame, useDelayRender, useVideoConfig} from 'remotion';
import * as Three from 'three';
import {
  resolveFixedThreeRendererConfig,
  type FixedThreeRendererConfig,
} from './render-config';
import {resolveFixedCamera, type FixedCameraConfig} from './camera';

export {Three};
// 作品只从 src/three 导入，常用类型在这里统一转出，避免直接依赖 three 包路径。
export type {
  BufferGeometry,
  Color,
  Group,
  Light,
  Material,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  Scene,
  Vector3,
} from 'three';
export {resolveFixedCamera, type FixedCameraConfig, type OrthographicFixedCamera, type PerspectiveFixedCamera, type Vec3} from './camera';
export {resolveFixedThreeRendererConfig, type FixedThreeRendererConfig, type ShadowMapMode, type ToneMappingMode} from './render-config';

export type ThreeModel = {
  scene: Three.Scene;
  /** 每一帧只更新模型；固定机位不向模型暴露相机。 */
  update(frame: number, fps: number): void;
  dispose?: () => void;
};

export type FixedThreeCanvasProps = {
  camera: FixedCameraConfig;
  createModel: (three: typeof Three) => ThreeModel;
  width?: number;
  height?: number;
  renderer?: FixedThreeRendererConfig;
  style?: React.CSSProperties;
};

const asError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)));

const TONE_MAPPING: Record<string, Three.ToneMapping> = {
  none: Three.NoToneMapping,
  linear: Three.LinearToneMapping,
  reinhard: Three.ReinhardToneMapping,
  cineon: Three.CineonToneMapping,
  aces: Three.ACESFilmicToneMapping,
  agx: Three.AgXToneMapping,
  neutral: Three.NeutralToneMapping,
};

const SHADOW_MAP: Record<string, Three.ShadowMapType> = {
  basic: Three.BasicShadowMap,
  pcf: Three.PCFShadowMap,
  pcfSoft: Three.PCFSoftShadowMap,
  vsm: Three.VSMShadowMap,
};

/**
 * 把 Three.js 限制在一个固定机位、逐帧确定的局部画布内。
 * 相机仅在初始化时设置；调用方只能按帧更新 scene，不能推进镜头或读取渲染时钟。
 */
export const FixedThreeCanvas: React.FC<FixedThreeCanvasProps> = ({
  camera,
  createModel,
  width: requestedWidth,
  height: requestedHeight,
  renderer: rendererConfig,
  style,
}) => {
  const video = useVideoConfig();
  const width = requestedWidth ?? video.width;
  const height = requestedHeight ?? video.height;
  const hostRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<Three.WebGLRenderer | null>(null);
  const cameraRef = useRef<Three.Camera | null>(null);
  const modelRef = useRef<ThreeModel | null>(null);
  const createModelRef = useRef(createModel);
  createModelRef.current = createModel;
  const frame = useCurrentFrame();
  const {delayRender, continueRender, cancelRender} = useDelayRender();
  const renderSettings = resolveFixedThreeRendererConfig(rendererConfig);
  const resolvedCamera = resolveFixedCamera(camera, width, height);
  const cameraKey = JSON.stringify(resolvedCamera);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let renderer: Three.WebGLRenderer | null = null;
    let model: ThreeModel | null = null;

    try {
      renderer = new Three.WebGLRenderer({
        alpha: renderSettings.alpha,
        antialias: renderSettings.antialias,
        // Remotion 在 React 提交后再截图；保留绘图缓冲，避免合成器读到已清空的帧。
        preserveDrawingBuffer: true,
        powerPreference: 'high-performance',
      });
      renderer.setPixelRatio(1);
      renderer.setSize(width, height, false);
      renderer.outputColorSpace = Three.SRGBColorSpace;
      renderer.toneMapping = TONE_MAPPING[renderSettings.toneMapping];
      renderer.toneMappingExposure = renderSettings.exposure;
      renderer.shadowMap.enabled = renderSettings.shadowMap !== 'none';
      if (renderSettings.shadowMap !== 'none') renderer.shadowMap.type = SHADOW_MAP[renderSettings.shadowMap];
      renderer.domElement.style.cssText = 'display:block;width:100%;height:100%';
      host.replaceChildren(renderer.domElement);

      const fixedCamera = resolvedCamera.projection === 'perspective'
        ? new Three.PerspectiveCamera(resolvedCamera.fov, width / height, resolvedCamera.near, resolvedCamera.far)
        : new Three.OrthographicCamera(
            resolvedCamera.left,
            resolvedCamera.right,
            resolvedCamera.top,
            resolvedCamera.bottom,
            resolvedCamera.near,
            resolvedCamera.far,
          );
      if (resolvedCamera.projection === 'orthographic') fixedCamera.zoom = resolvedCamera.zoom;
      fixedCamera.position.set(...resolvedCamera.position);
      fixedCamera.lookAt(resolvedCamera.target[0], resolvedCamera.target[1], resolvedCamera.target[2]);
      fixedCamera.updateProjectionMatrix();
      fixedCamera.updateMatrixWorld(true);

      model = createModelRef.current(Three);
      renderer.render(model.scene, fixedCamera);
      rendererRef.current = renderer;
      cameraRef.current = fixedCamera;
      modelRef.current = model;
    } catch (error) {
      cancelRender(asError(error));
      model?.dispose?.();
      renderer?.dispose();
      renderer = null;
      model = null;
    }

    return () => {
      rendererRef.current = null;
      cameraRef.current = null;
      modelRef.current = null;
      if (renderer?.domElement.parentElement === host) host.removeChild(renderer.domElement);
      renderer?.dispose();
      model?.dispose?.();
    };
  }, [width, height, cameraKey, renderSettings.alpha, renderSettings.antialias, renderSettings.toneMapping, renderSettings.exposure, renderSettings.shadowMap]);

  useLayoutEffect(() => {
    const renderer = rendererRef.current;
    const fixedCamera = cameraRef.current;
    const model = modelRef.current;
    if (!renderer || !fixedCamera || !model) return;

    const handle = delayRender(`等待 Three.js 渲染第 ${frame} 帧`);
    try {
      model.update(frame, video.fps);
      renderer.render(model.scene, fixedCamera);
    } catch (error) {
      cancelRender(asError(error));
    } finally {
      continueRender(handle);
    }
  }, [frame, video.fps, width, height, delayRender, continueRender, cancelRender]);

  return (
    <div
      ref={hostRef}
      style={{width, height, overflow: 'hidden', ...style}}
      aria-label="固定机位三维模型"
    />
  );
};
