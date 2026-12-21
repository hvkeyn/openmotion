import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bezierEasing, EASES, perlin2, fbm2, dampedEnvelope, shakeSample, motionBlurPx, mirrorUV, sCurve, parallaxOffset, depthOfFieldPx,
} from '../../skills/openmotion-recreate/assets/effects/pro/pro-math.mjs';

test('cubic-bezier easing matches the CSS curve shape and stays monotonic', () => {
  const ease = bezierEasing(0.85, 0, 0.15, 1);
  assert.equal(ease(0), 0);
  assert.equal(ease(1), 1);
  let last = -1;
  for (let i = 0; i <= 100; i++) { const value = ease(i / 100); assert.ok(value >= last - 1e-9, `monotonic at ${i}`); last = value; }
  assert.ok(ease(0.25) < 0.1, 'snap curve starts slowly');
  assert.ok(ease(0.75) > 0.9, 'snap curve lands fast');
  assert.ok(EASES.expoOut(0.1) > 0.4, 'expo-out is fast at the start');
});

test('Perlin and fbm noise are bounded and continuous; the damped shake decays', () => {
  for (let i = 0; i < 60; i++) { const value = perlin2(i * 0.37, i * 0.11, 3); assert.ok(value >= -1.5 && value <= 1.5); }
  assert.ok(Math.abs(perlin2(1.2, 3.4, 5) - perlin2(1.2001, 3.4, 5)) < 0.05);
  assert.ok(Math.abs(fbm2(1.2, 3.4, { octaves: 3 })) <= 1.5);
  assert.equal(dampedEnvelope(-0.1), 0);
  assert.ok(Math.abs(dampedEnvelope(0, { amplitude: 5 }) - 5) < 1e-9);
  assert.ok(Math.abs(dampedEnvelope(1, { frequency: 6, decay: 6 })) < Math.exp(-6) + 1e-9);
  const early = shakeSample(0.05, { amplitudePx: 20, frequency: 7, decay: 4 });
  const late = shakeSample(1.5, { amplitudePx: 20, frequency: 7, decay: 4 });
  assert.ok(Math.abs(early.x) > Math.abs(late.x));
  assert.ok(Math.abs(late.x) < 0.02);
  assert.deepEqual(shakeSample(-1, {}), { x: 0, y: 0, rotation: 0 });
});

test('motion blur, parallax, DOF, mirror tile and S-curve helpers behave', () => {
  assert.equal(motionBlurPx(300, 0.5, 30), 5);
  assert.deepEqual(parallaxOffset(2, 10, -4), { x: -20, y: 8 });
  assert.equal(depthOfFieldPx(3, 1, 4), 8);
  assert.ok(Math.abs(mirrorUV(1.2) - 0.8) < 1e-9);
  assert.ok(Math.abs(sCurve(0.5) - 0.5) < 1e-9);
  assert.ok(sCurve(0.25, 1) < 0.25 && sCurve(0.75, 1) > 0.75);
});
