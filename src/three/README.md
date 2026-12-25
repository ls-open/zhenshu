# 页面内三维

`src/three/` 是工作室的正式基础能力，为单条视频里的模型窗口提供固定机位画布。它适合机构展开、结构剖面、部件位移和空间关系说明；摄影机运动和完整三维世界不属于这里。

## 统一使用方式

Three.js 与类型包已经进入根 `package.json`，不需要额外安装或第二套锁文件：

```bash
npm ci
npm run typecheck
npm run new-video -- my-model --template three-model --seconds 8
npm run render:draft -- my-model
npm run render -- my-model
```

在已有作品中从 `src/three` 导入 `FixedThreeCanvas`、`FixedCameraConfig` 和 `ThreeModel`；`Scene`、`Group`、`Mesh`、`Material`、`Object3D` 等常用 Three 类型也由这里统一转出。`createModel()` 只创建一次场景；`update(frame, fps)` 每帧接收 Remotion 帧号，只能修改模型。相机属于画布内部，更新函数拿不到它。

## 固定机位

透视机位使用 `fov`：

```ts
const camera = {position: [0, 1.2, 7], target: [0, 0, 0], fov: 32} as const;
```

正交机位使用 `viewHeight`，横向范围按画布宽高比自动推导，适合工程结构和等比例示意：

```ts
const camera = {projection: 'orthographic', position: [0, 1.2, 7], target: [0, 0, 0], viewHeight: 4.8} as const;
```

两种机位都只初始化一次，不提供随时间改变位置、目标或投影的接口。

## 渲染配置

- 默认透明、抗锯齿、无色调映射、无阴影。作品通过 `renderer` 显式选择 `aces`、`agx`、`neutral` 等色调，以及 `pcfSoft`、`vsm` 等阴影模式。
- 阴影由场景中的灯光和网格控制。开启 `shadowMap` 后，灯光设置 `castShadow`，接收面设置 `receiveShadow`。
- `preserveDrawingBuffer` 固定开启，配合 Remotion 延迟渲染句柄，确保逐帧截图读取到最新 WebGL 画面。
- `remotion.config.ts` 统一设置本地 `angle` 渲染器，二维与三维项目共用同一预览和渲染入口；命令行 `--gl` 仍可覆盖。

## 选型依据

截至 2026-12-24，Remotion 官方方案 `@remotion/three` 通过 `ThreeCanvas` 集成 React Three Fiber，需要同时安装 `three`、`@react-three/fiber`、`@remotion/three` 与类型包，并要求用 `useCurrentFrame()` 声明式驱动动画。它适合组件树复杂的完整三维场景。

本工作室需要固定机位、逐帧确定性和窄接口，因此直接使用 Three.js 渲染器，只保留 `three` 一个运行时依赖。官方同样推荐本地 Three.js 渲染设置 `angle`，项目已在全局 Remotion 配置中采用。

- Remotion `@remotion/three` 概览：https://www.remotion.dev/docs/three
- Remotion `ThreeCanvas` 帧同步说明：https://www.remotion.dev/docs/three-canvas
- Three.js 正交相机：https://threejs.org/docs/pages/OrthographicCamera.html
- Three.js 透视相机：https://threejs.org/docs/pages/PerspectiveCamera.html
