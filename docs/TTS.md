# 旁白与 TTS provider

核查日期：2026-12-24。底座把语音服务商做成独立适配器，逐句合成、重试、时长探测、波形和渲染主流程不绑定任何一家。没有 `script.tts` 的项目默认使用免费 Edge，需要付费定稿的项目可以显式配置火山引擎豆包语音合成 3.0。

## 推荐工作流：免费试错，付费定稿

1. **文案与节奏试错用免费 Edge。** 新项目默认不写 `tts`，或显式设 `provider: "edge"`。先用零成本旁白确认台词、断句、信息密度和场景分配，必要时反复改稿重跑。
2. **确认后再启付费云端。** 当文案和结构基本稳定，改用准备作为成片音色的付费 provider 与音色。provider、模型、音色或声音设置变化后，旧配音自动失效，重新生成的是最终定稿声轨。
3. **付费额度只服务已确认内容。** 免费额度优先用于同文多音色试听；不要用付费接口反复试错文案。需要继续大改内容时先切回 Edge，定稿前再切回云端。

这会把付费调用集中在真正要交付的句子上。实际费用由最终字数、模型和声音设置决定，开始前应先查看账户额度与最新价格。

## 模块结构

| 路径 | 职责 |
|---|---|
| `scripts/tts.mjs` | 命令行入口：解析参数、读取剧本并选择 provider |
| `scripts/lib/tts/pipeline.mjs` | 通用逐句循环、失败重试、ffprobe 实测时长、清单增量保存与续跑 |
| `scripts/lib/tts/registry.mjs` | provider 注册、配置解析、能力声明读取与 TTS 身份比较 |
| `scripts/lib/tts/providers/edge.mjs` | 免费 Edge 适配器与旧项目兼容 |
| `scripts/lib/tts/providers/volcengine.mjs` | 火山引擎豆包语音 3.0 请求、JSONL 音频流解析、错误分类与密钥读取 |

每个适配器只通过声明式能力接入主流程。`normalize(script, tts, voiceOverride)` 校验并归一化配置，`capabilities(config)` 声明输出扩展名、是否统计计费字符和启动摘要，`resolveApiKey()` 返回凭证或 `null`，`synthesize({text, config, apiKey, tempPath})` 把音频写入临时文件并返回服务端计费字符数。主流程只读这些统一字段，不判断任何具体 provider 名称；新增服务商只需实现接口并在 `PROVIDERS` 注册。

`durations.json` 记录 provider、模型、音色、输出参数与声音设置。任一身份字段变化，预检会把配音标为过期并要求重新生成，避免旧音频冒充新设置。

## 免费兜底：Edge TTS

没有 `script.tts` 的旧项目继续读取 `script.voice`，默认 `zh-CN-YunxiNeural`。它安装轻、无需账号，适合测试、草稿和改稿阶段；合成时需要联网，已生成音频的渲染与画面构建不依赖网络。

`edge-tts` 是社区库，不是微软官方公开 API，声音控制有限，服务可用性与条款不适合作为唯一长期底座。云端配置出问题时，可把 `script.tts.provider` 改为 `edge`，或移除 `tts` 对象，主流程不需要修改。

## 火山引擎豆包语音 3.0

### 官方入口

| 用途 | 官方地址 |
|---|---|
| 注册火山引擎账号 | <https://console.volcengine.com/auth/signup> |
| 登录并进入豆包语音控制台 | <https://console.volcengine.com/speech/> |
| 产品主页 | <https://www.volcengine.com/product/tts> |
| 快速入门（新版控制台） | <https://docs.volcengine.com/docs/doubao-voice/quick-start-new-console> |
| 控制台指引与 API Key | <https://docs.volcengine.com/docs/doubao-voice/console-guidance> |
| 语音合成 3.0 接口概览 | <https://docs.volcengine.com/docs/doubao-voice/seed-tts-3-0-intro> |
| 单向流式 HTTP 接口 | <https://docs.volcengine.com/docs/doubao-voice/seed-tts-3-0-http-streaming> |
| 音色列表 3.0 | <https://docs.volcengine.com/docs/doubao-voice/voice-list-3-0-1> |
| 模型价格 | <https://docs.volcengine.com/docs/doubao-voice/billing-instructions> |
| 计费与试用额度 | <https://docs.volcengine.com/docs/doubao-voice/billing-overview> |

新版控制台使用 `X-Api-Key` 鉴权，不需要旧版的 AppID。API Key 按项目隔离，豆包语音控制台生成的密钥才适用于语音接口，火山方舟的 `ark-` 密钥不能直接调用语音服务。

### 密钥与开通

适配器请求 `https://voice.cn-beijing.volces.com/api/v3/text-to-speech/{voice_id}/streaming`，按以下优先级读取密钥：

1. 环境变量 `VOLCENGINE_SPEECH_API_KEY`。
2. 环境变量 `VIDEO_STUDIO_VOLCENGINE_ENV_FILE` 指向的显式 env 文件，供自动化隔离使用。
3. 仓库根目录 `.env.local`。
4. 仓库根目录 `.env`。

开源使用者只需把仓库内 [.env.example](../.env.example) 复制为 `.env` 或 `.env.local`，填入 `VOLCENGINE_SPEECH_API_KEY=...`。两者均被 `.gitignore` 忽略，环境变量优先级高于文件。`.env.example` 不含真实密钥，可以正常入库。本机私有 `.env` 权限设为 600，不从终端或文档输出内容。

密钥不会写入 `script.json`、`durations.json`、日志或 Git。提交前仍应检查 `git status`，不要用 `git add -f` 强制加入被忽略的 env 文件。

要在 API 中调用，需要先在豆包语音控制台的“API 调用 → 选择模型并开通”中开通语音合成 3.0。服务默认按字符数后付费，开通前应先确认剩余免费额度与计费规则。账号有免费试用额度时通常优先抵扣，再按量后付；具体以控制台显示为准。

### 配置

`script.json` 示例：

```json
{
  "voice": "zh-CN-YunxiNeural",
  "tts": {
    "provider": "volcengine",
    "model": "doubao-seed-tts-3.0",
    "voice": "multi_female_tuanzi_v3_uranus_bigtts"
  },
  "lines": []
}
```

`voice` 是豆包语音 3.0 的音色 ID，可在控制台音色库复制。换音色只需改这个 ID 后重跑 `npm run tts -- <slug>`。临时的单次覆盖可用 `npm run tts -- <slug> --voice <音色ID>`，但正式配置应写回 `script.json`。

可选项与默认值：

| 字段 | 默认 | 说明 |
|---|---|---|
| `language` | `auto` | 合成语种代码，中文为 `zh`，四川话等方言见官方语种列表 |
| `output.format` | `mp3` | 底座当前只接收 mp3，便于 ffprobe、波形与母带统一处理 |
| `output.sampleRate` | `48000` | 可选 8000～48000 的官方支持档位 |
| `output.bitRate` | `160000` | 可选 64000 或 160000 bps |
| `voiceSettings.speed` | `1` | 0.5～2.0 |
| `voiceSettings.volume` | `1` | 0.5～2.0 |
| `voiceSettings.pitch` | `0` | -12～12 的整数 |
| `voiceSettings.instructions` | `[]` | 表达指令字符串数组，例如 `["自然亲切"]` |
| `voiceSettings.fidelityBoost` | `true` | 优先合成质量；设为 false 可缩短首包等待并开放更多行内表达标签 |

文本中的官方行内情感、语气和副语言标签会原样透传给模型。支持范围与写法以官方音频标签文档为准。

### 计费

- 3.0 按输入文本计费，1 个汉字计 2 个字符，英文字母、标点、空格、换行各计 1 个字符。
- 后付费参考价 1.5 元/万字符；20,000 字符免费试用额度有效期以控制台为准。
- 每次成功合成后，`durations.json` 逐句记录服务端返回的 `usageCharacters`，并汇总 `totalCharacters`。

## 其他云端候选

| 服务与模型 | 官方免费额度 | 超出后参考价 | 当前状态 |
|---|---|---|---|
| [腾讯云超自然大模型 2.0](https://cloud.tencent.com/document/product/1073/34112) | 超自然 2.0 与 1.0 各 2 万字符，大模型音色 10 万字符，领取后 3 个月 | 超自然 2.0 约 2.5 元/万字符 | 尚未接入，可作为下一个独立适配器 |
| [阿里云百炼 CosyVoice](https://help.aliyun.com/zh/model-studio/model-pricing) | v3.5 Plus 与 Flash 各 1 万字符，90 天，北京地域 | Plus 1.5 元/万字符，Flash 0.8 元/万字符 | 尚未接入 |
| [微软 Azure Speech](https://azure.microsoft.com/en-us/pricing/details/speech) | Neural 每月 50 万字符 | 按字符计费 | 尚未接入 |
| [MiniMax Speech](https://platform.minimax.io/docs/pricing/overview) | API 无公开固定免费额度，以控制台为准 | HD 约 3.5 元/万字符 | 尚未接入 |

## 新增 provider

1. 在 `scripts/lib/tts/providers/` 新建独立模块，实现 normalize、capabilities、resolveApiKey、synthesize。
2. 在 `scripts/lib/tts/registry.mjs` 的 `PROVIDERS` 注册，并把该服务商特有设置加入 normalize 的身份对象。
3. 增加请求构造、流解析、鉴权失败与重试分类的单元测试，不改 `scripts/tts.mjs` 主循环。
4. 用同一段中文分别生成试听，确认自然度、语速稳定性、实际计费字符和密钥不泄露，再写入作品配置。

任何 provider 都不得把密钥写入仓库或从日志输出。商业服务应默认由用户显式配置，免费 Edge 继续保留用于测试与兜底。
