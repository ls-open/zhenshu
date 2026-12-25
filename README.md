# 帧述 zhenshu

帧述（`zhenshu`）是一个基于 Remotion 的本地讲解片制作底座，默认制作 1080p30 横屏视频。它把旁白时长、逐帧确定性、配色与对比度约束、页面内固定机位三维、审片、响度归一、渲染调度和项目预检放在同一条可复现的交付链路中。

本仓库只维护通用能力、模板、脚本和验证规则，不携带具体作品、项目脚本、专属素材、配音或成片。每个作品独立决定配色、字体、版式、图形和运动语法。项目可以放在独立作品仓库，也可以在工作区生成后单独管理。

- 制作手册见 [docs/GUIDE.md](docs/GUIDE.md)
- 旁白与 TTS provider 见 [docs/TTS.md](docs/TTS.md)
- 第三方依赖说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
- 编码代理工作约定见 [AGENTS.md](AGENTS.md)
- 许可为 [Apache-2.0](LICENSE)

## 让 AI 从一句话开始

把仓库交给能够编辑本地文件并运行命令的编码代理，直接描述想讲清楚的问题。例如：

> 请用帧述做一条中文讲解片，讲清楚“为什么飞机舷窗是圆角的？”，面向普通观众。先根据这一句话做出可看的初稿，再根据我的反馈继续打磨。

代理会读取 [AGENTS.md](AGENTS.md)，补全受众、核心问题、台词、节奏和视觉方向，用免费旁白先完成草稿，再通过预检和审片报告需要修改的地方。一句话适合启动草稿，补充真实来源、成品用途和审美偏好会让后续打磨更准确。

## 环境

- Node.js 24 或更新版本。
- 媒体工具优先使用 `npm ci` 安装的 Remotion 平台合成器，其中已包含 ffmpeg 与 ffprobe。需要回退到系统工具时，macOS 可运行 `brew install ffmpeg`，Windows 可运行 `winget install --id Gyan.FFmpeg -e`，Ubuntu 或 Debian 可运行 `sudo apt install ffmpeg`。
- 重新生成免费 Edge 兜底旁白时需要 Python 与 `requirements.txt`。macOS 或 Linux 可用 `python3 -m venv .venv && source .venv/bin/activate`，Windows 可用 `py -3 -m venv .venv` 后执行 `.venv\\Scripts\\Activate.ps1`，再运行 `python -m pip install -r requirements.txt`。代理会依次尝试 `python3`、`python`，Windows 还会尝试 `py -3`；也可用 `ZHENSHU_PYTHON` 指定解释器。
- 豆包语音走官方 HTTPS API，不需要额外 SDK。复制 [.env.example](.env.example) 为 `.env` 或 `.env.local`，建议设置 `chmod 600 .env`，再填入 `VOLCENGINE_SPEECH_API_KEY`。也可以直接设置同名环境变量。`.env` 与 `.env.local` 均被 Git 忽略。
- 字体使用 Noto Sans CJK SC、Noto Serif CJK SC 与 DejaVu Sans Mono。macOS 可运行 `brew install --cask font-noto-sans-cjk-sc font-noto-serif-cjk-sc font-dejavu`，Ubuntu 或 Debian 可运行 `sudo apt install fonts-noto-cjk fonts-dejavu-core`。Windows 请安装对应字体并保持上述字体名可用。

macOS、Linux 与 Windows 的脚本入口使用 Node.js 跨平台写法。CI 在三个系统上运行类型检查、单元测试和空项目预检。视频渲染与浏览器下载仍受各平台硬件、网络和字体环境影响，正式发布前应在目标系统完成一次实际出片。Windows 当前不支持按内存硬阈值终止 Remotion 进程组，低内存时会跳过强制终止保护。

## 快速开始

```bash
npm ci
npm run typecheck
npm test
npm run check

npm run studio                         # 预览底座占位入口
npm run studio:project -- <slug>       # 只预览一条本地作品
npm run status                         # 查看本地作品的配音、成片与源码状态

npm run new-video -- my-topic --template narration-explainer --ratio landscape
npm run tts -- my-topic
npm run plan:sync -- my-topic
npm run render -- my-topic
```

新作品可使用 `my-topic` 一类的独立目录名。`narration-explainer` 从旁白时间线开始，`three-model` 提供页面内固定机位三维起点。创建后按 `project.json`、`script.json` 和场景文件完成内容。

旁白模板生成后先运行 `npm run tts -- <slug>`。它会生成 `durations.json` 和台词时长，`timeline.ts`、`npm run typecheck` 与项目预检随后才能读取完整的旁白时间线。首次实际渲染还会下载约 147 MB 的 Chrome Headless Shell，应预留下载时间和网络。如果普通网页正常而下载停在十几 MB，重点检查代理或分流规则是否影响 `remotion.media`。也可先用 `npx remotion browser ensure` 完成浏览器安装，或给渲染命令增加 `--browser-executable=/path/to/chrome` 使用已经安装的 Chrome。

`npm run check` 不传参数时检查当前工作区中所有带 `project.json` 的项目。没有作品时可以通过并报告 0 个项目。

## 制作与交付

`npm run render -- <slug>` 默认启用机器级自适应调度。它按 CPU、可用内存和 Unix 1 分钟负载计算容量，并在同一台机器上的多个渲染进程之间共享槽位。需要固定并发时传 `--concurrency=N`。自动化可用 `VIDEO_STUDIO_RENDER_STATE_DIR` 指定独立的调度状态目录。

正式成片输出到 `out/<中文成片名>.mp4`，草稿输出到 `out/review/`。`out/`、原始 MP3、依赖目录和本地密钥文件都不入库。

有 `shot-plan.json` 的作品可运行 `npm run review -- <slug> --strict`。低分辨率采样用于黑帧、静态段、邻帧跳变和切点指标。命令还会默认输出每个镜头首 / 中 / 尾的全分辨率复核帧到 `out/review/<slug>/inspection-frames/`，并写入 `inspection-manifest.json`。自动报告不判断文字裁切、元素重叠、构图和语义，制作代理需要实际查看这些高清帧。`--keep-frames` 会额外保留低分辨率抽帧。

渲染与审片遇到 Remotion 明确的根组件加载超时时，通用运行层只清理可重建的 production Webpack 缓存并自动重试一次。普通脚本错误、资源失败和人工中断不重试，也不会清理素材、配音或浏览器依赖。

`npm run tts -- <slug>` 按 `script.json` 的 `tts.provider` 选择适配器。目前支持免费 `edge` 与付费 `volcengine`。新增服务商只需增加独立适配器并在注册表登记，不改动逐句合成、重试、时长记录和时间线主流程。配置与密钥规则见 [docs/TTS.md](docs/TTS.md)。

## 能力边界

排版、图表、截图、SVG、HTML/CSS 与页面内三维是底座能力。页眉、卡片、纹理、转场和标题装饰属于具体作品，放在作品自己的 `editorial.tsx` 或 `visual.tsx`。底座共享阅读约束、素材处理、三维机制和交付能力。

`src/three/` 提供透明画布、透视与正交固定机位、逐帧模型更新、阴影和色调配置。它不暴露相机动画，也不提供摄影机世界。Three.js 与类型包直接进入根依赖，所有项目统一使用 `npm ci`、`npm run typecheck` 和 `npm run render`。

## 目录

| 路径 | 职责 |
|---|---|
| `src/core/` | 字体栈与确定性运动函数 |
| `src/design-system/` | 配色契约、安全区、对比度、素材适配、字幕与音轨 |
| `src/three/` | 页面内固定机位三维画布、机位、逐帧模型更新与渲染配置 |
| `templates/` | 空白、旁白讲解与固定机位三维起点 |
| `scripts/` | 新建、预检、TTS、状态、审片、渲染、响度母带与调度 |
| `tests/` | 单元、边界、确定性与交付检查 |
| `docs/` | 制作手册、TTS 与维护约定 |
| `videos/<slug>/` | 本地作品工作目录，属于项目仓库，不进入底座版本控制 |
| `public/audio/<slug>/` | 项目配音与派生时间线数据，随项目仓库管理 |
| `public/assets/<slug>/` | 项目专属图片、截图和素材清单，随项目仓库管理 |

## 贡献

提交前至少运行 `npm run typecheck`、`npm test` 和 `npm run check`。底座只接受能跨题材提高正确性、可读性、确定性或交付稳定性的通用改动。具体作品的视觉皮肤、商业素材和未经许可的内容应保留在对应作品仓库。详见 [CONTRIBUTING.md](CONTRIBUTING.md)。
