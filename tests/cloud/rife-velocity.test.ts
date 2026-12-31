import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBeatSpeedCurve, buildKeyframeSpeedCurve, buildStretchSpeedCurve, pchipInterpolate, writePoolSample, writePoolAverage, flowShutterSamples, applyShutterBlend, dedupeGrayFrames, poolIndexForSourceFrame, poolBlendForSourceFrame, rifeCacheSignature, DEFAULT_DEDUP_THRESHOLD,
  normalizedFrameMae, framePairMae, largeMotionBypass, largeMotionThresholdForSpeed, DEFAULT_MAX_FLOW_MAE, SLOWMO_BYPASS_RELAX } from '../../skills/openmotion-recreate/assets/effects/pro/rife-velocity.mjs';
import sharp from 'sharp';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const timeline = {
  schema: 'openmotion.audio-timeline.v1',
  timeline: [
    { preset: 'smoothFlow', start: 0, end: 0.3, peak: 0.1 },
    { preset: 'hardImpact', start: 0.3, end: 0.85, peak: 0.5, intensity: 0.9 },
    { preset: 'hardImpact', start: 0.8, end: 1.35, peak: 1.0, intensity: 0.2 },
    { preset: 'hardImpact', start: 1.3, end: 1.85, peak: 1.5, intensity: 0.2 },
    { preset: 'hardImpact', start: 2.35, end: 2.85, peak: 2.6, intensity: 0.95 },
    { preset: 'hardImpact', start: 3.75, end: 4.25, peak: 4.0, intensity: 0.6 },
  ],
};

test('beat speed curve: only strong isolated drops ramp, smooth whip/slow/return, skipped rapid peaks stay 1x', () => {
  const curve = buildBeatSpeedCurve(timeline, { fps: 30, slowmoFactor: 0.3, whipFactor: 2.2, duration: 6 });
  assert.equal(curve.minRampGap, 1.2);
  assert.deepEqual(curve.candidatePeaks, [0.5, 1, 1.5, 2.6, 4]);
  assert.deepEqual(curve.peaks, [0.5, 2.6, 4], 'rapid 0.5 s neighbours are deduped by cooldown; stronger drop wins');
  assert.deepEqual(curve.skippedPeaks, [1, 1.5]);
  const baseline = curve.baselineSpeed;
  assert.equal(baseline, 1, 'the normalized baseline speed is exactly 1x');
  assert.deepEqual(curve.rampFrames, { lead: 10, drop: 8, hold: 2, recovery: 8 }, 'S-curve ingress/egress is 8–10 frames');
  const at = (t: number) => curve.keypoints.reduce((best: any, k: any) => Math.abs(k.t - t) < Math.abs(best.t - t) ? k : best).speed;
  assert.ok(at(0.5) > 1.8, 'whip peak at the impact: ' + at(0.5));
  assert.ok(at(0.1) === baseline, 'normal speed before the whip window');
  assert.ok(at(0.8) < 0.35, 'slow-mo after the 8-frame drop: ' + at(0.8));
  assert.ok(at(1.3) === baseline && at(1.5) === baseline, 'skipped high-BPM peaks do not produce speed hiccups');
  assert.ok(at(2.5) > 1 && at(2.5) < 2.2, 'smooth whip ramp-in before the next strong drop: ' + at(2.5));
  assert.ok(at(2.6) > 1.8, 'next selected drop gets its whip: ' + at(2.6));
  assert.ok(curve.keypoints.every((k: any, i: number) => i === 0 || k.sourceTime >= curve.keypoints[i - 1].sourceTime), 'integral is monotonic');
  assert.ok(curve.keypoints[0].sourceTime === 0);
  const last = curve.keypoints[curve.keypoints.length - 1];
  assert.ok(Math.abs(last.sourceTime - last.t) < 0.03, 'source consumption is exact: ' + last.sourceTime + ' vs ' + last.t);
  assert.equal(last.speed, 1, 'every S-window returns to 1.0x before the clip ends');
  let maxJump = 0;
  for (let i = 1; i < curve.keypoints.length; i++) maxJump = Math.max(maxJump, Math.abs(curve.keypoints[i].speed - curve.keypoints[i - 1].speed));
  assert.ok(maxJump < 1.0, 'quintic ramps have no stepped speed jump: max adjacent delta ' + maxJump);
  assert.equal(curve.rampWindows.length, 3, 'one RIFE-only window per author-selected smooth-camera peak');
  assert.deepEqual(curve.rampWindows.map((w: any) => w.start), [0.1667, 2.2667, 3.6667]);
  assert.deepEqual(curve.rampWindows.map((w: any) => w.end), [1.1, 3.2, 4.6]);
  // A short clip handed a full-track audio timeline only schedules ramps inside that clip
  // and still consumes exactly its own source range (no truncated tail).
  const clip = buildBeatSpeedCurve(timeline, { fps: 30, duration: 2 });
  assert.equal(clip.duration, 2);
  assert.deepEqual(clip.peaks, [0.5]);
  assert.ok(Math.abs(clip.keypoints[clip.keypoints.length - 1].sourceTime - 2) < 0.01);
  // A peak whose 28-frame S-window would cross the end is skipped rather than ending mid-ramp.
  const full = buildBeatSpeedCurve(timeline, { fps: 30, duration: 6 });
  assert.deepEqual(full.peaks, [0.5, 2.6, 4]);
  assert.equal(full.keypoints[full.keypoints.length - 1].speed, 1);
});

test('15 high-BPM hardImpact peaks are reduced by the 1.2 s ramp cooldown', () => {
  const busy = { timeline: Array.from({ length: 15 }, (_, i) => ({ preset: 'hardImpact', start: Math.max(0, 0.5 + i * 0.25 - 0.1), end: 0.5 + i * 0.25 + 0.1, peak: 0.5 + i * 0.25, intensity: 0.4 + (i % 3) * 0.2 })) };
  const curve = buildBeatSpeedCurve(busy, { fps: 24, slowmoFactor: 0.35, minRampGap: 1.2 });
  assert.equal(curve.candidatePeaks.length, 14, 'peak at the very end is ineligible because its full S-window would not fit');
  assert.ok(curve.peaks.length <= 7, 'cooldown must cut 15 crowded peaks to <=7: ' + curve.peaks.length);
  assert.ok(curve.peaks.length >= 2, 'main drops are still smoothed');
  for (let i = 1; i < curve.peaks.length; i++) assert.ok(curve.peaks[i] - curve.peaks[i - 1] >= 1.2 - 1e-6, 'ramp gap ' + (curve.peaks[i] - curve.peaks[i - 1]));
  assert.ok(curve.skippedPeaks.length >= 8);
});

test('speed curve respects the slowmoFactor and the integrated sourceTime defines output sampling', () => {
  const curve = buildBeatSpeedCurve(timeline, { fps: 30, slowmoFactor: 0.25, whipFactor: 2.2, duration: 6 });
  const slow = curve.keypoints.filter((k: any) => k.speed <= 0.26 * curve.baselineSpeed);
  assert.ok(slow.length >= 2, 'slow-mo frames present');
  assert.ok(curve.keypoints.some((k: any) => k.speed === curve.baselineSpeed), 'baseline speed present');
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
  // Default conservative threshold keeps a small 1/255 effect-phase change; old 0.012 dropped it.
  assert.equal(DEFAULT_DEDUP_THRESHOLD, 0.003);
  const phase = dedupeGrayFrames([f(10), f(10), f(11), f(80)]);
  assert.deepEqual(phase.unique, [0, 2, 3]);
  assert.equal(phase.duplicates, 1);
});

test('pool indexing maps a fractional source frame into the RIFE x4 pool', () => {
  const unique = [0, 1, 2, 3];
  // rife-ncnn-vulkan maps M outputs over N inputs as source = i*N/M. Requesting
  // M = N*factor makes the tool's source position simply i/factor, so unique
  // frame j lives at pool index j*factor (not the old (N-1)*4+1 layout).
  const poolCount = unique.length * 4; // 16
  assert.equal(poolIndexForSourceFrame(0, unique, poolCount), 0);
  assert.equal(poolIndexForSourceFrame(2, unique, poolCount), 8);
  assert.equal(poolIndexForSourceFrame(1, unique, poolCount), 4);
  assert.equal(poolIndexForSourceFrame(99, unique, poolCount), (unique.length - 1) * 4, 'last unique frame, not the trailing tool duplicates');
  assert.ok(Math.abs(poolIndexForSourceFrame(1.2, unique, poolCount) - 4.8) < 1e-9, 'fractional pool position, no rounding');
  const blend = poolBlendForSourceFrame(1.2, unique, poolCount);
  assert.equal(blend.a, 4); assert.equal(blend.b, 5); assert.ok(Math.abs(blend.mix - 0.8) < 1e-9);
  assert.ok(poolIndexForSourceFrame(1.01, unique, poolCount) > poolIndexForSourceFrame(1.0, unique, poolCount), 'sub-frame movement always advances');
  // A dedupe gap is a hold of the previous unique frame, not a compressed morph
  // toward the next unrelated pose: pool indices of the 4-step pair must not be used.
  const sparse = [0, 2, 4, 6];
  assert.equal(poolIndexForSourceFrame(1, sparse, poolCount), 0);
  assert.equal(poolIndexForSourceFrame(1.99, sparse, poolCount), 0);
  assert.equal(poolIndexForSourceFrame(2, sparse, poolCount), 4);
  assert.equal(poolIndexForSourceFrame(3, sparse, poolCount), 4, 'deduped frame 3 holds unique frame 2');
  assert.equal(poolIndexForSourceFrame(4, sparse, poolCount), 8);
  assert.equal(poolIndexForSourceFrame(5.5, sparse, poolCount), 8);
  // smoothCadence spreads a multi-frame duplicate gap across the interpolated pair.
  assert.equal(poolIndexForSourceFrame(1, sparse, poolCount, true), 2);
  assert.ok(Math.abs(poolIndexForSourceFrame(1.5, sparse, poolCount, true) - 3) < 1e-9);
  assert.equal(poolIndexForSourceFrame(2, sparse, poolCount, true), 4);
  // Ten unique frames at factor 4 request 40 pool frames: the unique frames sit at
  // exact multiples of 4 and the final 3 tool outputs are duplicates we never sample.
  const ten = [0, 3, 6, 9, 12, 15, 18, 21, 24, 27];
  const full = ten.length * 4;
  for (let j = 0; j < ten.length; j++) assert.equal(poolIndexForSourceFrame(ten[j], ten, full), j * 4, 'unique ' + j + ' is exact');
  assert.equal(poolIndexForSourceFrame(1, ten, full, true), 4 / 3, 'one third of a three-frame gap is pool 1.333');
});

test('rife cache signature is deterministic and changes with inputs', () => {
  const a = rifeCacheSignature({ video: 'a.mp4', fps: 30, slowmoFactor: 0.3, dedup: 0.012, factor: 4 });
  const b = rifeCacheSignature({ video: 'a.mp4', fps: 30, slowmoFactor: 0.3, dedup: 0.012, factor: 4 });
  assert.equal(a, b);
  assert.notEqual(a, rifeCacheSignature({ video: 'a.mp4', fps: 30, slowmoFactor: 0.25, dedup: 0.012, factor: 4 }));
  assert.notEqual(a, rifeCacheSignature({ video: 'a.mp4', fps: 30, slowmoFactor: 0.3, dedup: 0.02, factor: 4 }));
});

test('Stage 23 Large-Motion Bypass: a >0.042 MAE jump uses the nearest whole original frame, not RIFE morph', () => {
  const f = (v: number) => Uint8Array.from({ length: 64 }, () => v);
  const frames = [f(10), f(11), f(200), f(201)];
  assert.equal(DEFAULT_MAX_FLOW_MAE, 0.042);
  assert.ok(Math.abs(normalizedFrameMae(frames[0], frames[2]) - 190 / 255) < 1e-9);
  const pair = framePairMae(frames);
  assert.equal(pair[0], 0);
  assert.ok(Math.abs(pair[1] - 1 / 255) < 1e-9);
  assert.ok(pair[2] > 0.042, 'the cut between frame 1 and 2 is a large-motion pair');
  assert.deepEqual(largeMotionBypass(1.4, pair), { bypass: true, nearest: 1, pairIndex: 2, mae: pair[2] });
  assert.deepEqual(largeMotionBypass(1.9, pair), { bypass: true, nearest: 2, pairIndex: 2, mae: pair[2] });
  assert.equal(largeMotionBypass(0.4, pair).bypass, false, 'small motion still uses RIFE interpolation');
  assert.equal(largeMotionBypass(2.7, pair).bypass, false, 'frames after the cut return to the smooth pool');
  const boundary = [0, 0, 0.042, 0.2];
  assert.equal(largeMotionBypass(1.6, boundary).bypass, false, 'threshold is strictly greater than maxFlowMae');
  assert.equal(largeMotionBypass(1.61, boundary).bypass, false);
  assert.equal(largeMotionBypass(2.6, boundary).bypass, true);
  assert.notEqual(rifeCacheSignature({ maxFlowMae: 0.075, factor: 4 }), rifeCacheSignature({ maxFlowMae: 0.1, factor: 4 }));
});

test('slow-mo relaxes the large-motion threshold so fast action stays interpolated', () => {
  assert.equal(SLOWMO_BYPASS_RELAX, 1.8);
  assert.equal(largeMotionThresholdForSpeed(1, DEFAULT_MAX_FLOW_MAE), DEFAULT_MAX_FLOW_MAE);
  assert.equal(largeMotionThresholdForSpeed(0.9, DEFAULT_MAX_FLOW_MAE), DEFAULT_MAX_FLOW_MAE, '0.9 is not slow-mo');
  assert.ok(Math.abs(largeMotionThresholdForSpeed(0.3, DEFAULT_MAX_FLOW_MAE) - 0.0756) < 1e-9);
  const pair = [0, 0.01, 0.045, 0.2];
  // At normal speed .045 is a large-motion pair; in slow-mo it interpolates; a real cut (.2) still bypasses.
  assert.equal(largeMotionBypass(1.6, pair, largeMotionThresholdForSpeed(1, 0.042)).bypass, true);
  assert.equal(largeMotionBypass(1.6, pair, largeMotionThresholdForSpeed(0.3, 0.042)).bypass, false);
  assert.equal(largeMotionBypass(1.6, [0, 0, 0.2, 0.2], largeMotionThresholdForSpeed(0.3, 0.042)).bypass, true);
});

test('authored speed keyframes: PCHIP slow-mo ramp, monotonic integral, normalization', () => {
  const keyframes = [{ t: 0, speed: 1 }, { t: 0.4, speed: 1 }, { t: 0.6, speed: 0.25 }, { t: 1.1, speed: 0.25 }, { t: 1.3, speed: 1 }, { t: 1.5, speed: 1 }];
  const speedAt = (points: any[], t: number) => points.reduce((best: any, k: any) => Math.abs(k.t - t) < Math.abs(best.t - t) ? k : best).speed;
  assert.equal(pchipInterpolate(keyframes, 0.6), 0.25, 'knots are exact');
  assert.equal(pchipInterpolate(keyframes, 0.9), 0.25);
  assert.ok(pchipInterpolate(keyframes, 0.5) > 0.25 && pchipInterpolate(keyframes, 0.5) < 1, 'monotone ramp between knots');
  for (let t = 0; t <= 1.5; t += 0.01) {
    const v = pchipInterpolate(keyframes, t);
    assert.ok(v >= 0.25 - 1e-9 && v <= 1 + 1e-9, 'PCHIP never overshoots: ' + t + ' -> ' + v);
  }
  const literal = buildKeyframeSpeedCurve({ speedKeyframes: keyframes }, { fps: 30, duration: 1.5, normalize: false });
  assert.equal(literal.mode, 'keyframes');
  assert.equal(literal.normalize, false);
  assert.equal(literal.speedScale, 1);
  assert.equal(speedAt(literal.keypoints, 0), 1);
  assert.ok(Math.abs(speedAt(literal.keypoints, 0.9) - 0.25) < 0.01, 'slow hold is quarter speed');
  assert.ok(Math.abs(speedAt(literal.keypoints, 1.45) - 1) < 0.01, 'returns to 1x');
  assert.ok(literal.keypoints.every((k: any, i: number) => i === 0 || k.sourceTime >= literal.keypoints[i - 1].sourceTime), 'integral is monotonic');
  assert.ok(literal.keypoints[literal.keypoints.length - 1].sourceTime < 1.5, 'literal slow-mo consumes less source than output time');
  assert.equal(literal.rampWindows.length, 1, 'one authored non-1x window');
  assert.ok(literal.rampWindows[0].start <= 0.45 && literal.rampWindows[0].start >= 0.4);
  assert.ok(Math.abs(literal.rampWindows[0].end - 1.3) < 0.04);
  const normalized = buildKeyframeSpeedCurve({ speedKeyframes: keyframes }, { fps: 30, duration: 1.5, normalize: true });
  assert.ok(normalized.normalize && normalized.speedScale > 1);
  assert.ok(Math.abs(normalized.keypoints[normalized.keypoints.length - 1].sourceTime - 1.5) < 0.002, 'normalized curve consumes exactly the clip range');
  assert.ok(Math.abs(speedAt(normalized.keypoints, 0.9) - 0.25 * normalized.speedScale) < 0.01, 'normalization is a uniform scale');
  assert.equal(normalized.rampWindows.length, 1, 'ramp windows follow authored speeds, not the normalization scale');
  assert.throws(() => buildKeyframeSpeedCurve({ speedKeyframes: [{ t: 0, speed: 1 }] }, { fps: 30, duration: 1 }), /at least two/);
  assert.throws(() => buildKeyframeSpeedCurve({ speedKeyframes: [{ t: 0, speed: 0 }, { t: 1, speed: 0 }] }, { fps: 30, duration: 1 }), /zero source motion/);
});

test('writePoolSample blends fractional RIFE positions instead of copying the next frame', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'om-rife-blend-'));
  try {
    const w = 8, h = 8;
    const solid = (v: number) => Buffer.alloc(w * h * 3, v);
    await sharp(solid(0), { raw: { width: w, height: h, channels: 3 } }).png().toFile(path.join(dir, 'a.png'));
    await sharp(solid(200), { raw: { width: w, height: h, channels: 3 } }).png().toFile(path.join(dir, 'b.png'));
    const pool = ['a.png', 'b.png'];
    for (const [position, expected] of [[0.25, 50], [0.75, 150], [0, 0], [1, 200]] as [number, number][]) {
      const dest = path.join(dir, `out-${position}.png`);
      await writePoolSample(dir, pool, position, dest);
      const raw = await sharp(dest).removeAlpha().raw().toBuffer();
      assert.ok(Math.abs(raw[0] - expected) <= 2, `position ${position}: expected ~${expected}, got ${raw[0]}`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('source-time stretch keyframes produce a truly lengthened slow motion', () => {
  const steady = buildStretchSpeedCurve({ speedKeyframes: [{ t: 0, speed: 0.5 }, { t: 2, speed: 0.5 }] }, { fps: 30, duration: 2 });
  assert.equal(steady.mode, 'stretch');
  assert.equal(steady.timebase, 'source');
  assert.ok(Math.abs(steady.outputDuration - 4) < 0.05, 'output duration = source / speed: ' + steady.outputDuration);
  assert.equal(steady.outputFrames, 4 * 30);
  assert.ok(steady.keypoints.every((k: any, i: number) => i === 0 || (k.sourceTime >= steady.keypoints[i - 1].sourceTime && k.sourceTime <= 2 + 1e-9)));
  assert.ok(steady.keypoints[steady.keypoints.length - 1].sourceTime < 2 && steady.keypoints[steady.keypoints.length - 1].sourceTime > 1.96, 'last output frame stays just inside the source end');
  assert.ok(steady.keypoints[steady.keypoints.length - 1].sourceTime > steady.keypoints[steady.keypoints.length - 2].sourceTime, 'no duplicated final frame');
  assert.ok(Math.abs(steady.keypoints[30].sourceTime - 0.5) < 0.02, 'after one output second at 0.5x we are 0.5 s into the source');
  const ramp = buildStretchSpeedCurve({ speedKeyframes: [{ t: 0, speed: 1 }, { t: 0.3, speed: 1 }, { t: 0.5, speed: 0.25 }, { t: 1.1, speed: 0.25 }, { t: 1.3, speed: 1 }, { t: 1.5, speed: 1 }] }, { fps: 30, duration: 1.5 });
  assert.ok(ramp.outputDuration > 3, 'slow middle extends the output: ' + ramp.outputDuration);
  const slow = ramp.keypoints.filter((k: any) => k.t >= 0.8 && k.t <= 2.8);
  const perFrame = slow.map((k: any, i: number) => i ? k.sourceTime - slow[i - 1].sourceTime : null).filter((v: any) => v !== null);
  assert.ok(perFrame.every((d: number) => d > 0 && d < 0.02), 'slow section advances monotonically by < 0.6 source frames per output frame');
  assert.ok(ramp.keypoints[ramp.keypoints.length - 1].sourceTime > 1.46 && ramp.keypoints[ramp.keypoints.length - 1].sourceTime < 1.5, 'final frame stays inside the source, avoiding an end duplicate');
  const frozen = buildStretchSpeedCurve({ speedKeyframes: [{ t: 0, speed: 0 }, { t: 1, speed: 0 }] }, { fps: 30, duration: 1 });
  assert.ok(frozen.outputFrames > 500, 'zero speed clamps to the 20x slow-stretch floor instead of dividing by zero');
  assert.throws(() => buildStretchSpeedCurve({ speedKeyframes: [{ t: 0, speed: 1 }] }, { duration: 1 }), /at least two/);
});

test('applyShutterBlend mixes each frame toward its unmodified previous neighbour', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'om-rife-shutter-'));
  try {
    const w = 8, h = 8;
    for (let i = 0; i < 3; i++) {
      await sharp(Buffer.alloc(w * h * 3, i * 100), { raw: { width: w, height: h, channels: 3 } }).png().toFile(path.join(dir, `frame-${String(i + 1).padStart(4, '0')}.png`));
    }
    const n = await applyShutterBlend(dir, 3, 0.5);
    assert.equal(n, 2);
    const read = async i => (await sharp(path.join(dir, `frame-${String(i + 1).padStart(4, '0')}.png`)).removeAlpha().raw().toBuffer())[0];
    assert.ok(Math.abs(await read(0) - 0) <= 1, 'first frame stays untouched');
    assert.ok(Math.abs(await read(1) - 50) <= 2, 'frame 2 = 100*0.5 + 0*0.5');
    assert.ok(Math.abs(await read(2) - 150) <= 2, 'frame 3 = 200*0.5 + 100*0.5 (previous was still original)');
    assert.equal(await applyShutterBlend(dir, 3, 0), 0, 'zero amount is a no-op');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('flow shutter samples span the open shutter and pool averaging equals the tap mean', async () => {
  assert.deepEqual(flowShutterSamples({ sourceFrame: 10, speed: 1, flowBlur: 0 }), [10]);
  assert.deepEqual(flowShutterSamples({ sourceFrame: 10, speed: 1, flowBlur: 0.5, taps: 1 }), [10]);
  const three = flowShutterSamples({ sourceFrame: 10, speed: 1.6, flowBlur: 0.5, taps: 3 });
  assert.equal(three.length, 3);
  assert.ok(Math.abs(three[0] - 9.6) < 1e-9 && three[1] === 10 && Math.abs(three[2] - 10.4) < 1e-9, 'half-open 180 degree window in source frames');
  const five = flowShutterSamples({ sourceFrame: 10, speed: 1, flowBlur: 1, taps: 5 });
  assert.deepEqual(five, [9.5, 9.75, 10, 10.25, 10.5]);
  const slow = flowShutterSamples({ sourceFrame: 10, speed: 0.25, flowBlur: 0.5, taps: 3 });
  assert.ok((slow[2] - slow[0]) > 0 && (slow[2] - slow[0]) < (three[2] - three[0]) / 4, 'slow motion smears proportionally less than real-time motion');
  const dir = mkdtempSync(path.join(tmpdir(), 'om-rife-flowblur-'));
  try {
    const w = 8, h = 8;
    for (let i = 0; i < 3; i++) {
      await sharp(Buffer.alloc(w * h * 3, i * 100), { raw: { width: w, height: h, channels: 3 } }).png().toFile(path.join(dir, `p${i}.png`));
    }
    const pool = ['p0.png', 'p1.png', 'p2.png'];
    const out = path.join(dir, 'avg.png');
    const avg = await writePoolAverage(dir, pool, [0, 1, 2], out);
    assert.equal(avg.taps, 3);
    const raw = await sharp(out).removeAlpha().raw().toBuffer();
    assert.ok(Math.abs(raw[0] - 100) <= 2, 'mean of 0,100,200 is 100: got ' + raw[0]);
    await writePoolAverage(dir, pool, [0.5, 1.5], out);
    const raw2 = await sharp(out).removeAlpha().raw().toBuffer();
    assert.ok(Math.abs(raw2[0] - 100) <= 2, 'mean of 50 and 150 is 100: got ' + raw2[0]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
