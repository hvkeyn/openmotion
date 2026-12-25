import test from 'node:test';
import assert from 'node:assert/strict';
import { cubicBezierEase, FLOW_IN_BEZIER, FLOW_OUT_BEZIER, buildFlowFramePlan, referenceFlowWindows, V25_SHOT_FRAMES } from '../../skills/openmotion-recreate/assets/effects/pro/pro-flow.mjs';

test('Stage 24 flow transitions: reference cuts produce non-overlapping 3-5 frame windows with exact camera eases', () => {
  assert.equal(V25_SHOT_FRAMES.reduce((a, b) => a + b, 0), 235);
  const windows = referenceFlowWindows();
  assert.equal(windows.length, 18);
  let prevEnd = -1;
  for (const w of windows) {
    assert.ok(w.start > prevEnd, 'flow windows must not overlap');
    const len = w.end - w.start + 1;
    assert.ok(len >= 3 && len <= 5, 'flow window is 3-5 frames: ' + JSON.stringify(w));
    prevEnd = w.end;
  }
  const out = buildFlowFramePlan({ windows });
  assert.equal(out.frames.length, 86);
  assert.deepEqual(out.bezier.out, [...FLOW_OUT_BEZIER]);
  assert.deepEqual(out.bezier.in, [...FLOW_IN_BEZIER]);
  const outCurve: [number, number, number, number] = [FLOW_OUT_BEZIER[0], FLOW_OUT_BEZIER[1], FLOW_OUT_BEZIER[2], FLOW_OUT_BEZIER[3]];
  const inCurve: [number, number, number, number] = [FLOW_IN_BEZIER[0], FLOW_IN_BEZIER[1], FLOW_IN_BEZIER[2], FLOW_IN_BEZIER[3]];
  assert.equal(cubicBezierEase(0, outCurve), 0);
  assert.equal(cubicBezierEase(1, outCurve), 1);
  assert.ok(cubicBezierEase(0.5, outCurve) < 0.3, 'outgoing curve is back-loaded');
  assert.ok(cubicBezierEase(0.5, inCurve) > 0.7, 'incoming curve is front-loaded');
  const f17 = out.frames.find((x: any) => x.frame === 17)!;
  const f19 = out.frames.find((x: any) => x.frame === 19)!;
  const f20 = out.frames.find((x: any) => x.frame === 20)!;
  const f21 = out.frames.find((x: any) => x.frame === 21)!;
  assert.equal(f17.amount, 0); assert.equal(f17.zoomScale, 1);
  assert.ok(f19.amount > 0.99 && f19.zoomScale > 1.07, 'shot A accelerates into the cut');
  assert.ok(f20.amount > 0.99 && f20.zoomScale > 1.07, 'shot B starts at peak, same direction');
  assert.equal(f21.amount, 0, 'shot B eases fully back to rest');
  assert.ok(f19.radialBlur > 0 && f20.radialBlur > 0 && f21.radialBlur > 0, 'radial blur is on all 3 junction frames');
  assert.ok(f19.a < 20 && f20.b === 20, 'outgoing and incoming textures switch at the cut');
  assert.equal(f19.mix, 0, 'outgoing frame stays 100% shot A');
  assert.equal(f20.mix, 1, 'incoming frame stays 100% shot B');
  assert.notEqual(f17.mix, f20.mix, 'no alpha cross-dissolve / ghost: switch is the peak of the camera impulse');
});
