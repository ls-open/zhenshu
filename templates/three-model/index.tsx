import React from 'react';
import {AbsoluteFill} from 'remotion';
import {FixedThreeCanvas, Three, type FixedCameraConfig, type ThreeModel} from '../../src/three';

/**
 * 页面内固定机位三维起点。这里只放一个单铰链占位机构，
 * 配色、材质、灯光、说明文字与辅助图形都由具体作品重新设计。
 */
const CAMERA: FixedCameraConfig = {
  projection: 'orthographic',
  position: [0, 1.2, 7],
  target: [0, 0, 0],
  viewHeight: 4.8,
};

const createModel = (three: typeof Three): ThreeModel => {
  const scene = new three.Scene();
  scene.add(new three.HemisphereLight(0xffffff, 0x333333, 1.8));
  const key = new three.DirectionalLight(0xffffff, 3);
  key.position.set(3, 5, 6);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.left = -4;
  key.shadow.camera.right = 4;
  key.shadow.camera.top = 4;
  key.shadow.camera.bottom = -4;
  scene.add(key);

  const material = new three.MeshStandardMaterial({color: 0x7b8794, roughness: 0.52, metalness: 0.24});
  const base = new three.Mesh(new three.BoxGeometry(2.2, 0.24, 0.8), material);
  base.castShadow = true;
  base.receiveShadow = true;
  scene.add(base);

  const hinge = new three.Group();
  hinge.position.x = -0.95;
  scene.add(hinge);
  const panel = new three.Mesh(new three.BoxGeometry(1.9, 1.25, 0.18), material);
  panel.position.x = 0.95;
  panel.castShadow = true;
  panel.receiveShadow = true;
  hinge.add(panel);

  const shadowCatcher = new three.Mesh(
    new three.PlaneGeometry(8, 6),
    new three.ShadowMaterial({color: 0x111827, opacity: 0.2}),
  );
  shadowCatcher.position.y = -1.25;
  shadowCatcher.rotation.x = -Math.PI / 2;
  shadowCatcher.receiveShadow = true;
  scene.add(shadowCatcher);

  const start = 18;
  const travel = Math.max(1, __DURATION_FRAMES__ - start - 36);
  return {
    scene,
    update(frame) {
      const raw = Math.min(1, Math.max(0, (frame - start) / travel));
      const eased = raw * raw * (3 - 2 * raw);
      hinge.rotation.z = -1.05 * (1 - eased);
    },
    dispose() {
      scene.traverse((object) => {
        if (!(object instanceof three.Mesh)) return;
        object.geometry.dispose();
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        for (const item of materials) item.dispose();
      });
    },
  };
};

export const __PASCAL__: React.FC = () => (
  <AbsoluteFill style={{background: '#e9ecef'}}>
    <FixedThreeCanvas
      width={__WIDTH__}
      height={__HEIGHT__}
      camera={CAMERA}
      createModel={createModel}
      renderer={{shadowMap: 'pcfSoft'}}
    />
  </AbsoluteFill>
);
