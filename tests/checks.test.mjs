import test from 'node:test';
import assert from 'node:assert/strict';
import {checkAudioFiles, checkDurations, checkManifestCoverage, checkManifestFiles, checkTimeline, parseSceneLines, scanDeterminism, scriptHints, validateMediaManifest, validateScript} from '../scripts/lib/check-core.mjs';

test('validateScript: rejects empty, missing fields, duplicate ids', () => {
  assert.equal(validateScript({lines: []}).length, 1);
  assert.equal(validateScript(null).length, 1);
  const errs = validateScript({lines: [{id: 's01', text: 'a'}, {id: 's01', text: ''}, {text: 'x'}]});
  assert.ok(errs.some((e) => /重复/.test(e.msg)));
  assert.ok(errs.some((e) => /缺少 id/.test(e.msg)));
  assert.ok(errs.some((e) => /缺少 text/.test(e.msg)));
  assert.deepEqual(validateScript({lines: [{id: 's01', text: 'a'}]}), []);
});

test('parseSceneLines + checkTimeline: missing, unknown, duplicate', () => {
  const tl = `const SCENE_DEFS = [\n {id: 'a', lines: ['s01', 's02']},\n {id: 'b', lines: ['s02', 's99']},\n];`;
  assert.deepEqual(parseSceneLines(tl), ['s01', 's02', 's02', 's99']);
  const errs = checkTimeline(['s01', 's02', 's03'], ['s01', 's02', 's02', 's99']);
  const msgs = errs.map((e) => e.msg).join('\n');
  assert.match(msgs, /s03 没被分进/);
  assert.match(msgs, /s99/);
  assert.match(msgs, /s02 在 SCENE_DEFS 里出现 2 次/);
  assert.equal(parseSceneLines('export const X = 1;'), null);
});

test('checkDurations + checkAudioFiles', () => {
  const script = [
    {id: 's01', text: '第一句'},
    {id: 's02', text: '第二句'},
  ];
  const d = {voice: 'zh-CN-YunxiNeural', fps: 30, lines: {s01: {text: '第一句', file: 's01.mp3', seconds: 1.2, framesAtFps: 36}, s09: {text: '旧句', file: 's09.mp3', seconds: 1, framesAtFps: 30}}};
  const msgs = checkDurations(script, d, {voice: 'zh-CN-YunxiNeural'}).map((e) => e.msg).join('\n');
  assert.match(msgs, /s02 在 durations.json 里没有时长/);
  assert.match(msgs, /s09/);
  const a = checkAudioFiles(d, (f) => f === 's01.mp3').map((e) => e.msg).join('\n');
  assert.match(a, /s09 的音频 s09\.mp3 不存在/);
  assert.doesNotMatch(a, /s01/);
});

test('checkDurations: rejects stale text, wrong voice/fps and invalid timing', () => {
  const script = [{id: 's01', text: '新台词'}];
  const stale = {voice: 'zh-CN-YunxiNeural', fps: 30, lines: {s01: {text: '旧台词', file: 's01.mp3', seconds: 0, framesAtFps: 1.5}}};
  const msgs = checkDurations(script, stale, {voice: 'zh-CN-YunyangNeural', fps: 25}).map((e) => e.msg).join('\n');
  assert.match(msgs, /音色/);
  assert.match(msgs, /fps/);
  assert.match(msgs, /台词已修改/);
  assert.match(msgs, /seconds 必须是正数/);
  assert.match(msgs, /framesAtFps 必须是正整数/);

  const current = {voice: 'zh-CN-YunxiNeural', fps: 30, lines: {s01: {text: '新台词', file: 's01.mp3', seconds: 1, framesAtFps: 30}}};
  assert.deepEqual(checkDurations(script, current, {voice: 'zh-CN-YunxiNeural'}), []);
});

test('checkDurations: provider 与声音设置变化时要求重新配音', () => {
  const script = [{id: 's01', text: '同一句'}];
  const identity = {provider: 'volcengine', model: 'doubao-seed-tts-3.0', voice: 'voice-a', output: {format: 'mp3', sampleRate: 48000, bitRate: 160000}, voiceSettings: {speed: 1, volume: 1, pitch: 0, instructions: [], fidelityBoost: true}};
  const current = {...identity, fps: 30, lines: {s01: {text: '同一句', file: 's01.mp3', seconds: 1, framesAtFps: 30}}};
  assert.deepEqual(checkDurations(script, current, {identity}), []);
  const changedVoice = {...identity, voice: 'voice-b'};
  assert.match(checkDurations(script, current, {identity: changedVoice}).map((e) => e.msg).join('\n'), /音色/);
  const changedSettings = {...identity, voiceSettings: {...identity.voiceSettings, speed: 1.1}};
  assert.match(checkDurations(script, current, {identity: changedSettings}).map((e) => e.msg).join('\n'), /声音设置/);
  assert.match(checkDurations(script, current, {identity: {...identity, provider: 'edge'}}).map((e) => e.msg).join('\n'), /provider/);
});

test('scriptHints: digits only, non-blocking', () => {
  const h = scriptHints({lines: [{id: 's01', text: '共 15 项'}, {id: 's02', text: '没有数字'}]});
  assert.equal(h.length, 1);
  assert.match(h[0], /s01.*15/);
});

test('scanDeterminism: flags random/time/CSS, skips check-ignore', () => {
  const r1 = scanDeterminism('a.tsx', "const x = Math.random();\n<div style={{transition: 'all 1s'}} />");
  assert.equal(r1.length, 2);
  const r2 = scanDeterminism('a.tsx', "const x = Math.random(); // check-ignore: demo\nstyle={{animation: 'none'}} // check-ignore");
  assert.equal(r2.length, 0);
  const r3 = scanDeterminism('a.tsx', 'const d = new Date();\nconst k = Date.now();');
  assert.equal(r3.length, 2);
});

const assetEntry = (overrides = {}) => ({
  file: 'cover.png',
  type: 'screenshot',
  source: 'https://example.invalid/cover',
  license: 'MIT',
  attribution: 'Example Studio',
  date: '2026-12-19',
  ...overrides,
});

const bgmEntry = (overrides = {}) => ({
  file: 'theme.mp3',
  title: 'Theme',
  author: 'Example Composer',
  license: 'self-generated',
  attribution: '',
  date: '2026-12-19',
  ...overrides,
});

test('validateMediaManifest: accepts files/items schemas and license rules', () => {
  const assets = validateMediaManifest({files: [assetEntry()]});
  assert.equal(assets.schema, 'files');
  assert.deepEqual(assets.errors, []);
  assert.deepEqual(assets.hints, []);

  const bgm = validateMediaManifest({items: [bgmEntry()]});
  assert.equal(bgm.schema, 'items');
  assert.deepEqual(bgm.errors, []);
  assert.deepEqual(bgm.hints, []);

  const ccBy = validateMediaManifest({files: [assetEntry({license: 'CC BY 4.0', attribution: 'Author / CC BY 4.0'})]});
  assert.deepEqual(ccBy.errors, []);
  const cc0 = validateMediaManifest({files: [assetEntry({license: 'CC0 1.0', attribution: ''})]});
  assert.deepEqual(cc0.errors, []);
  const publicDomain = validateMediaManifest({files: [assetEntry({license: 'Public Domain', attribution: ''})]});
  assert.deepEqual(publicDomain.errors, []);
});

test('validateMediaManifest: rejects missing fields, empty licenses, and bad CC BY attribution', () => {
  const missing = validateMediaManifest({files: [{file: 'cover.png'}]});
  const missingMsgs = missing.errors.map((e) => e.msg).join('\n');
  assert.match(missingMsgs, /缺少 license/);
  assert.match(missingMsgs, /缺少 type/);
  assert.match(missingMsgs, /缺少 date/);
  assert.match(missingMsgs, /缺少 attribution/);
  assert.match(missingMsgs, /至少需要 author 或 source/);

  const emptyLicense = validateMediaManifest({items: [bgmEntry({license: '   '})]});
  assert.ok(emptyLicense.errors.some((e) => e.rule === 'manifest-fields' && /缺少 license/.test(e.msg)));

  const blankCcBy = validateMediaManifest({items: [bgmEntry({license: 'CC BY 4.0', attribution: '  '})]});
  assert.ok(blankCcBy.errors.some((e) => e.rule === 'manifest-attribution' && /非空 attribution/.test(e.msg)));

  const missingCcBy = validateMediaManifest({items: [(() => {
    const item = bgmEntry({license: 'CC-BY-4.0'});
    delete item.attribution;
    return item;
  })()]});
  assert.ok(missingCcBy.errors.some((e) => e.rule === 'manifest-attribution' && /缺少 attribution/.test(e.msg)));
});

test('validateMediaManifest: NC hint and self-generated provenance rules', () => {
  const nc = validateMediaManifest({items: [bgmEntry({license: 'CC BY-NC 4.0', attribution: 'Author'})]});
  assert.equal(nc.errors.length, 0);
  assert.ok(nc.hints.some((h) => h.rule === 'manifest-license-nc' && /NC/.test(h.msg)));

  const selfWithoutSource = validateMediaManifest({items: [bgmEntry({author: '   '})]});
  assert.ok(selfWithoutSource.errors.some((e) => e.rule === 'manifest-provenance' && /author 或 source/.test(e.msg)));
  assert.ok(!selfWithoutSource.errors.some((e) => e.rule === 'manifest-attribution'));

  const selfWithSource = validateMediaManifest({items: [bgmEntry({author: '', source: 'scripts/make-bgm.py'})]});
  assert.deepEqual(selfWithSource.errors, []);

  const selfWithoutAttributionField = validateMediaManifest({items: [(() => {
    const item = bgmEntry();
    delete item.attribution;
    return item;
  })()]});
  assert.deepEqual(selfWithoutAttributionField.errors, []);
});

test('validateMediaManifest: rejects unknown and ambiguous schemas', () => {
  const unknown = validateMediaManifest({media: []});
  assert.ok(unknown.errors.some((e) => e.rule === 'manifest-schema' && /未知 schema/.test(e.msg)));

  const ambiguous = validateMediaManifest({files: [assetEntry()], items: [bgmEntry()]});
  assert.ok(ambiguous.errors.some((e) => e.rule === 'manifest-schema' && /只能存在一种/.test(e.msg)));

  const notObject = validateMediaManifest([]);
  assert.ok(notObject.errors.some((e) => e.rule === 'manifest-schema'));
});

test('checkManifestFiles: missing entries are errors; unregistered sibling files are hints only', () => {
  const manifest = {files: [
    assetEntry({file: 'cover.png'}),
    assetEntry({file: 'nested/detail.png'}),
  ]};
  const paths = ['manifest.json', './cover.png', 'nested/detail.png', 'unused.png', 'stills/'];
  const result = checkManifestFiles(manifest, paths);
  assert.deepEqual(result.errors, []);
  assert.ok(result.hints.some((h) => h.rule === 'manifest-unregistered' && /unused\.png/.test(h.msg)));
  assert.ok(!result.hints.some((h) => /manifest\.json|cover\.png|detail\.png|stills/.test(h.msg)));

  const missing = checkManifestFiles(manifest, ['manifest.json', 'cover.png']);
  assert.ok(missing.errors.some((e) => e.rule === 'manifest-file-missing' && /nested\/detail\.png/.test(e.msg)));
});

test('checkManifestCoverage: 有素材但没有清单时拦截', () => {
  const errors = checkManifestCoverage([
    {label: 'public/assets/with-manifest', hasManifest: true, files: ['manifest.json', 'a.png']},
    {label: 'public/assets/missing-manifest', hasManifest: false, files: ['a.png']},
    {label: 'public/assets/empty', hasManifest: false, files: []},
  ]);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].rule, 'manifest-missing');
  assert.match(errors[0].msg, /missing-manifest/);
});
