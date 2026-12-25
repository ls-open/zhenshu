import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import type {Palette} from '../src/design-system/palette.ts';
import {contrastRatio, gradientHexStops} from '../src/design-system/color.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const candidates: [string, string][] = [
  ['narration-explainer-template', path.join(ROOT, 'templates/narration-explainer/palette.ts')],
];
const videosDir = path.join(ROOT, 'videos');
if (fs.existsSync(videosDir)) {
  for (const entry of fs.readdirSync(videosDir, {withFileTypes: true})) {
    if (!entry.isDirectory()) continue;
    const file = path.join(videosDir, entry.name, 'palette.ts');
    if (fs.existsSync(file)) candidates.push([entry.name, file]);
  }
}

for (const [name, file] of candidates) {
  const palette = (await import(pathToFileURL(file).href)).palette as Palette;
  test(`${name}: body and secondary text reach >=7:1 / >=4.5:1 on surface`, () => {
    assert.ok(contrastRatio(palette.ink, palette.surface) >= 7, 'ink on surface');
    assert.ok(contrastRatio(palette.inkSoft, palette.surface) >= 4.5, 'inkSoft on surface');
  });
  test(`${name}: text on accent reaches contrast`, () => {
    const accentGradient = (palette as Palette & {accentGradient?: string}).accentGradient;
    const stops = accentGradient ? gradientHexStops(accentGradient) : [palette.accent, palette.accentDeep];
    for (const bg of stops) {
      assert.ok(contrastRatio(palette.onAccent, bg) >= 4.5, `onAccent on ${bg}`);
    }
  });
  test(`${name}: ink is readable on card`, () => {
    assert.ok(contrastRatio(palette.ink, palette.card) >= 7);
  });
}
