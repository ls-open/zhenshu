# 第三方依赖与素材说明

本文件是发布前核查底稿，不替代各依赖的完整许可证文本。安装后的 `node_modules/` 保留每个包的许可证，`package-lock.json` 是完整版本清单。

本仓库自有通用源码与文档采用 Apache-2.0。具体作品、专属素材、派生时间线、配音与成片位于独立作品仓库，不随底座发行。第三方依赖、字体、音色、商标和外部素材继续适用各自许可。

## 运行时依赖

| 包 | 许可证 | 用途 |
|---|---|---|
| `remotion`、`@remotion/cli`、`@remotion/renderer`、`@remotion/bundler` 与平台合成器等 Remotion 包 | Remotion License | 逐帧渲染和预览。个人、非营利组织及不超过三人的营利组织可在其条款下免费使用，更大规模商用需核查 Company License。具体条款以安装后的 `LICENSE.md` 为准 |
| Remotion 的其余传递包（如 `@remotion/media-utils`、`@remotion/paths`、`@remotion/captions`） | MIT | Remotion 的不同子包并不采用同一许可，安装后的各包 `package.json` 与许可证文件是最终依据 |
| `react`、`react-dom` | MIT | 画面组件模型 |
| `pngjs` | MIT | 审片时合成 PNG 联系表 |
| `three` | MIT | 页面内固定机位三维画布 |
| `typescript` | Apache-2.0 | 类型检查 |
| `@types/react`、`@types/three` 及类型依赖 | MIT 等 | 类型检查，不进入运行时；少量传递类型包可能使用其它宽松许可 |

传递依赖中还包含 MIT、ISC、BSD、Apache-2.0、MPL-2.0 等许可，具体以 `package-lock.json` 固定的各包元数据与许可证文件为准。正式分发安装包或源码时，应另外生成覆盖全部传递依赖的第三方清单。

## Python 工具

仅重新生成免费 Edge 兜底旁白时需要 `edge-tts==7.4.2`，其许可证为 LGPL-3.0-only AND MIT。豆包语音 provider 直接调用火山引擎官方 HTTPS API，不随仓库分发 SDK 或模型，使用时适用火山引擎的服务条款与计费规则。画面渲染、响度母带、字幕与媒体检查不依赖 Python 数值库。

## 素材与字体

| 对象 | 来源 | 说明 |
|---|---|---|
| 作品生成的音频与成片 | 使用者选择的 TTS 服务与媒体工具 | 不进入底座仓库。对外分发前复核对应服务条款 |
| 画面字体 | 系统安装的 Noto Sans CJK SC、Noto Serif CJK SC、DejaVu Sans Mono | 仓库不分发字体文件。分发镜像时附 Noto 的 OFL 与 DejaVu 许可 |
| 作品自带脚本、调研、图片与成片 | 各作品仓库与权利人 | 不随底座 Apache-2.0 授权，按作品自己的许可与来源说明管理 |
