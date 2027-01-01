import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HSL_BAND_NAMES, normalizeToneCurve, normalizeToneCurves, evaluateToneCurve, buildToneCurveLut,
  normalizeHslBand, normalizeColorWheel, isColorWheelActive, normalizeCurveRegions,
} from '../../skills/openmotion-recreate/assets/effects/pro/pro-color.mjs';

test('Stage 40 tone curves: endpoints, PCHIP shape and invalid input', () => {
  assert.equal(HSL_BAND_NAMES.length, 8);
  const curve = normalizeToneCurve([[0.25, 0.16], [0.75, 0.86]])!;
  assert.deepEqual(curve, [[0, 0], [0.25, 0.16], [0.75, 0.86], [1, 1]]);
  assert.deepEqual(normalizeToneCurve([{ x: 0, y: 0 }, { x: 0.5, y: 0.62 }, { x: 1, y: 1 }]), [[0, 0], [0.5, 0.62], [1, 1]]);
  assert.equal(normalizeToneCurve([[0, 0], [0.5, 0.5], [0.5, 0.6], [1, 1]]), null, 'duplicate x is rejected');
  assert.equal(normalizeToneCurve([[0, 0]]), null, 'one point is not a curve');
  assert.equal(evaluateToneCurve(curve, 0), 0);
  assert.equal(evaluateToneCurve(curve, 1), 1);
  assert.equal(evaluateToneCurve(curve, 0.25), 0.16);
  assert.equal(evaluateToneCurve(curve, 0.75), 0.86);
  let prev = -1;
  for (let i = 0; i <= 100; i++) {
    const y = evaluateToneCurve(curve, i / 100);
    assert.ok(y >= 0 && y <= 1, 'curve stays in [0,1]: ' + y);
    assert.ok(y >= prev - 1e-9, 'S-curve is monotone');
    prev = y;
  }
  const soft = evaluateToneCurve(curve, 0.5);
  assert.ok(soft > 0.48 && soft < 0.55, 'PCHIP passes smoothly through the middle: ' + soft);
});

test('Stage 40 tone curves: master/RGB LUT rows and cache signature', () => {
  const curves = normalizeToneCurves({ toneCurve: [[0, 1], [1, 0]], toneCurveR: [[0, 0], [1, 0.5]] });
  assert.equal(curves.active, true);
  assert.ok(curves.signature.includes('[[0,1],[1,0]]'), 'signature tracks the master curve');
  const lut = buildToneCurveLut(curves);
  assert.equal(lut.length, 256 * 4 * 4);
  assert.equal(lut[0], 255, 'master inversion maps 0 to 255');
  assert.equal(lut[255 * 4], 0, 'master inversion maps 1 to 0');
  assert.equal(lut[(256 + 255) * 4], 128, 'red channel curve maps 1 to 0.5');
  assert.equal(lut[(2 * 256 + 255) * 4], 255, 'green channel defaults to identity');
  assert.equal(lut[(3 * 256 + 128) * 4] > 120 && lut[(3 * 256 + 128) * 4] < 136, true, 'blue channel defaults to identity');
  assert.equal(normalizeToneCurves({}).active, false);
  assert.notEqual(normalizeToneCurves({ toneCurve: [[0, 0], [1, 1]] }).signature, curves.signature);
});

test('Stage 40 HSL bands, colour wheels and tone-curve regions clamp like Adobe sliders', () => {
  assert.deepEqual(normalizeHslBand([-0.5, 2, 0.25]), [-0.5, 1, 0.25, 0, 0, 0, 0, 0]);
  assert.deepEqual(normalizeHslBand(null), [0, 0, 0, 0, 0, 0, 0, 0]);
  const wheel = normalizeColorWheel([-30, 1.5, -2]);
  assert.deepEqual(wheel, [330, 1, -1], 'hue wraps, saturation and luminance clamp');
  assert.equal(isColorWheelActive(wheel), true);
  assert.equal(isColorWheelActive([120, 0, 0]), false);
  assert.equal(isColorWheelActive([120, 0, -0.1]), true, 'luminance alone activates the wheel');
  assert.deepEqual(normalizeCurveRegions([0.5, -2, 1]), [0.5, -1, 1, 0]);
});
