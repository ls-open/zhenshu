import assert from 'node:assert/strict';
import test from 'node:test';
import {requirePalette} from '../src/design-system/palette.ts';
import {palette} from '../templates/narration-explainer/palette.ts';

test('requirePalette 拒绝缺失的配色', () => {
  assert.throws(() => requirePalette(null), /需要.*PaletteProvider/);
  assert.throws(() => requirePalette(undefined), /需要.*PaletteProvider/);
});

test('requirePalette 原样返回显式提供的配色', () => {
  assert.equal(requirePalette(palette), palette);
});
