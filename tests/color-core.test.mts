import test from 'node:test';
import assert from 'node:assert/strict';
import {contrastRatio, gradientHexStops, parseCssColor} from '../src/design-system/color.ts';

test('parseCssColor 支持 hex、rgb 与 rgba', () => {
  assert.deepEqual(parseCssColor('#fff'), [255, 255, 255, 1]);
  assert.deepEqual(parseCssColor('#123456'), [18, 52, 86, 1]);
  assert.deepEqual(parseCssColor('rgb(12, 34, 56)'), [12, 34, 56, 1]);
  assert.deepEqual(parseCssColor('rgba(12,34,56,0.5)'), [12, 34, 56, 0.5]);
  assert.throws(() => parseCssColor('not-a-color'), /无法解析颜色/);
});

test('contrastRatio 对黑白与半透明前景给出稳定结果', () => {
  assert.equal(Math.round(contrastRatio('#000000', '#ffffff')), 21);
  assert.equal(contrastRatio('#111111', '#111111'), 1);
  const halfBlackOnWhite = contrastRatio('rgba(0,0,0,0.5)', '#ffffff');
  assert.ok(halfBlackOnWhite > 3.9 && halfBlackOnWhite < 4.1);
});

test('gradientHexStops 提取渐变色标且忽略非 hex 片段', () => {
  assert.deepEqual(gradientHexStops('linear-gradient(155deg, #C64B2A 0%, rgb(1,2,3) 50%, #A53A1D 100%)'), ['#C64B2A', '#A53A1D']);
});
