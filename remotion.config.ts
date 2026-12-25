import {Config} from '@remotion/cli/config';

Config.setVideoImageFormat('jpeg');
Config.setOverwriteOutput(true);
Config.setConcurrency(4);
// 页面内三维与二维共用同一 Chromium 渲染配置；本地 Three.js 官方建议 angle。
Config.setChromiumOpenGlRenderer('angle');
