import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBeatSpeedCurve, dedupeGrayFrames, poolIndexForSourceFrame, rifeCacheSignature } from '../../skills/openmotion-recreate/assets/effects/pro/rife-velocity.mjs';

const timeline = {
  schema: 'openmotion.audio-timeline.v1',
  timeline: [
    { preset: 'smoothFlow', start: 0, end: 0.3, peak: 0.1 },
    { preset: 'hardImpact', start: 0.3, end: 0.85, peak: 0.5 },
    { preset: 'hardImpact', start: 0.8, end: 1.35, peak: 1.0 },
    { preset: 'hardImpact', start: 1.3, end: 1.85, peak: 1.5 },
  ],
};

test('beat speed curve: whip acceleration before a peak, slow-motion after, returns to 1x by the next beat', () => {
  const curve = buildBeatSpeedCurve(timeline, { fps: 30, slowmoFactor: 0.3, whipFactor: 2.2, leadFrames: 4 });
  assert.deepEqual(curve.peaks, [0.5, 1, 1.5]);
  const at = (t: number) => curve.keypoints.reduce((best: any, k: any) => Math.abs(k.t - t) < Math.abs(best.t - t) ? k : best).speed;
  assert.ok(at(0.5) > 2, 'whip peak at the impact: ' + at(0.5));
  assert.ok(at(0.12) === 1, 'normal speed before the whip window');
  assert.ok(Math.abs(at(0.6) - 0.3) < 0.01, 'slow-mo after the peak: ' + at(0.6));
  assert.ok(at(0.9667) > 1.8, 'next peak gets its whip window: ' + at(0.9667));
  assert.ok(curve.keypoints.every((k: any, i: number) => i === 0 || k.sourceTime >= curve.keypoints[i - 1].sourceTime), 'integral is monotonic');
  assert.ok(curve.keypoints[0].sourceTime === 0);
  const last = curve.keypoints[curve.keypoints.length - 1];
  assert.ok(Math.abs(last.sourceTime - last.t) < 0.3, 'average speed stays close to 1x: ' + last.sourceTime + ' vs ' + last.t);
});

test('speed curve respects the slowmoFactor and the integrated sourceTime defines output sampling', () => {
  const curve = buildBeatSpeedCurve(timeline, { fps: 30, slowmoFactor: 0.25, whipFactor: 2.2, leadFrames: 4 });
  const slow = curve.keypoints.filter((k: any) => k.speed <= 0.26);
  assert.ok(slow.length >= 2, 'slow-mo frames present');
  assert.ok(curve.keypoints.some((k: any) => k.speed === 1), 'baseline speed present');
  const k = curve.keypoints[15]; // 0.5s @30 fps
  assert.ok(k.sourceTime > 0 && k.sourceTime <= k.t + 0.2);
});

test('anime dedup: identical or near-identical grey frames collapse to unique phases', () => {
  const f = (v: number) => Uint8Array.from({ length: 64 }, () => v);
  const frames = [f(10), f(10), f(10), f(80), f(80), f(200), f(200), f(201)];
  const result = dedupeGrayFrames(frames, 0.012);
  assert.deepEqual(result.unique, [0, 3, 5]);
  assert.equal(result.duplicates, 5);
  assert.equal(result.duplicateFlags[1], true);
  assert.equal(result.duplicateFlags[3], false);
  const allUnique = dedupeGrayFrames([f(0), f(40), f(80)], 0.012);
  assert.deepEqual(allUnique.unique, [0, 1, 2]);
  assert.equal(allUnique.duplicates, 0);
});

test('pool indexing maps a fractional source frame into the RIFE x4 pool', () => {
  const unique = [0, 2, 4, 6];
  const poolCount = (unique.length - 1) * 4 + 1; // 13
  assert.equal(poolIndexForSourceFrame(0, unique, poolCount), 0);
  assert.equal(poolIndexForSourceFrame(2, unique, poolCount), 4);
  assert.equal(poolIndexForSourceFrame(3, unique, poolCount), 6);
  assert.equal(poolIndexForSourceFrame(1, unique, poolCount), 2);
  assert.equal(poolIndexForSourceFrame(99, unique, poolCount), poolCount - 1);
});

test('rife cache signature is deterministic and changes with inputs', () => {
  const a = rifeCacheSignature({ video: 'a.mp4', fps: 30, slowmoFactor: 0.3, dedup: 0.012, factor: 4 });
  const b = rifeCacheSignature({ video: 'a.mp4', fps: 30, slowmoFactor: 0.3, dedup: 0.012, factor: 4 });
  assert.equal(a, b);
  assert.notEqual(a, rifeCacheSignature({ video: 'a.mp4', fps: 30, slowmoFactor: 0.25, dedup: 0.012, factor: 4 }));
  assert.notEqual(a, rifeCacheSignature({ video: 'a.mp4', fps: 30, slowmoFactor: 0.3, dedup: 0.02, factor: 4 }));
});


