import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { analyzeFrame, auditFrames, laplacianVariance } from '../../skills/openmotion-recreate/assets/effects/pro/pro-qa.mjs';
import { analyzeCadenceGrayFrames, DEFAULT_CADENCE_THRESHOLDS } from '../../skills/openmotion-recreate/assets/effects/pro/pro-qa.mjs';

test('flatContrastExemptPresets exempts the stylised pastel look but not ordinary presets', () => {
  const grey = frame(() => [128, 128, 128]);
  const pastel = analyzeFrame(grey, { width: W, height: H, preset: 'pastelDream' });
  assert.ok(!pastel.issues.some((i: any) => i.code === 'FLAT_CONTRAST'), 'pastelDream is exempt from FLAT_CONTRAST');
  const plain = analyzeFrame(grey, { width: W, height: H, preset: 'smoothFlow' });
  assert.ok(plain.issues.some((i: any) => i.code === 'FLAT_CONTRAST'), 'ordinary presets are still checked');
});

const W = 64, H = 48;
function frame(paint: (x: number, y: number) => [number, number, number]) {
  const rgba = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const [r, g, b] = paint(x, y); const i = (y * W + x) * 4;
    rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = 255;
  }
  return rgba;
}
const codes = (res: any) => res.issues.map((issue: any) => issue.code);

test('a normal graded frame passes all QA metrics', () => {
  const rgba = frame((x, y) => { const v = 60 + Math.floor(140 * x / W) + (y % 3); return [v, Math.floor(v * 0.85), Math.floor(v * 0.7)]; });
  const res = analyzeFrame(rgba, { width: W, height: H });
  assert.equal(res.status, 'PASS', JSON.stringify(res.issues));
  assert.ok(res.metrics.clipShare < 0.01);
  assert.ok(res.metrics.dynamicRange > 0.25);
});

test('overexposed frames raise BLOOM_OVEREXPOSURE, but a peak frame gets the higher allowance', () => {
  const white = frame(() => [255, 255, 255]);
  const normal = analyzeFrame(white, { width: W, height: H });
  assert.ok(codes(normal).includes('BLOOM_OVEREXPOSURE'));
  assert.match(normal.issues.find((i: any) => i.code === 'BLOOM_OVEREXPOSURE').recommendation, /bloomIntensity|bloomThreshold/);
  const peak = analyzeFrame(white, { width: W, height: H, peak: true, thresholds: { impactClipShare: 1 } });
  assert.ok(!codes(peak).includes('BLOOM_OVEREXPOSURE'));
});

test('a hard alpha cutout without wrap raises HARSH_CUTOUT', () => {
  const rgba = frame((x, y) => { const inside = x >= 16 && x <= 48 && y >= 8 && y <= 40; return inside ? [250, 250, 250] : [6, 6, 6]; });
  const mask = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = Math.min(1, Math.max(0, (x - 14) / 4)), dx2 = Math.min(1, Math.max(0, (50 - x) / 4));
    const dy = Math.min(1, Math.max(0, (y - 6) / 4)), dy2 = Math.min(1, Math.max(0, (42 - y) / 4));
    mask[y * W + x] = Math.round(255 * Math.min(dx, dx2, dy, dy2));
  }
  const res = analyzeFrame(rgba, { width: W, height: H, mask });
  assert.ok(codes(res).includes('HARSH_CUTOUT'), JSON.stringify(res.issues));
  assert.ok(res.metrics.edge.meanContrast > 0.5);
});

test('a black border frame raises BORDER_ARTIFACT and a flat frame raises FLAT_CONTRAST', () => {
  const bordered = frame((x, y) => x < 2 || y < 2 || x >= W - 2 || y >= H - 2 ? [0, 0, 0] : [90 + (x % 60), 80, 70]);
  assert.ok(codes(analyzeFrame(bordered, { width: W, height: H })).includes('BORDER_ARTIFACT'));
  const flat = frame(() => [128, 128, 128]);
  assert.ok(codes(analyzeFrame(flat, { width: W, height: H })).includes('FLAT_CONTRAST'));
});

test('auditFrames reads raw RGBA frames + mask and groups status per preset', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'motion-qa-'));
  try {
    const normal = frame((x, y) => { const v = 60 + Math.floor(140 * x / W); return [v, Math.floor(v * 0.85), Math.floor(v * 0.7)]; });
    await writeFile(path.join(dir, 'frame-0.rgba'), normal);
    await writeFile(path.join(dir, 'index.json'), JSON.stringify({ width: W, height: H, frames: [{ file: 'frame-0.rgba', t: 1 }] }));
    await writeFile(path.join(dir, 'timeline.json'), JSON.stringify([{ preset: 'smoothFlow', start: 0, end: 2 }]));
    const report = await auditFrames(dir, [{ preset: 'smoothFlow', start: 0, end: 2 }]);
    assert.equal(report.schema, 'openmotion.qa-report.v1');
    assert.equal(report.presets.smoothFlow.status, 'PASS');
    assert.equal(report.summary.frames, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('SHARPNESS_DROP: Laplacian variance vs source, with DOF/blur presets exempt', () => {
  const source = frame((x, y) => { const v = ((x >> 1) + (y >> 1)) & 1 ? 230 : 30; return [v, v, v]; });
  const blurred = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let sum = 0, count = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const xx = Math.max(0, Math.min(W - 1, x + dx)), yy = Math.max(0, Math.min(H - 1, y + dy));
      sum += source[(yy * W + xx) * 4]; count++;
    }
    const i = (y * W + x) * 4, v = Math.round(sum / count); blurred[i] = v; blurred[i + 1] = v; blurred[i + 2] = v; blurred[i + 3] = 255;
  }
  assert.ok(laplacianVariance(source, { width: W, height: H }) > laplacianVariance(blurred, { width: W, height: H }) * 3);
  const dropped = analyzeFrame(blurred, { width: W, height: H, preset: 'hardImpact', referenceRgba: source });
  assert.ok(codes(dropped).includes('SHARPNESS_DROP'), JSON.stringify(dropped.issues));
  assert.ok(dropped.metrics.sharpnessRatio < 0.65, 'sharpness ratio should reflect >35% loss: ' + dropped.metrics.sharpnessRatio);
  // Intentional DOF presets are exempt from the warning.
  for (const preset of ['parallax25D', 'softRomantic', 'goldenSunset', 'dreamyAnime']) {
    const soft = analyzeFrame(blurred, { width: W, height: H, preset, referenceRgba: source });
    assert.ok(!codes(soft).includes('SHARPNESS_DROP'), preset + ' should be DOF-exempt');
  }
  // Intentional zoom/spin blur presets are exempt too.
  for (const preset of ['bassDropShake', 'whipZoomIn', 'whipZoomOut', 'spinTransition']) {
    const soft = analyzeFrame(blurred, { width: W, height: H, preset, referenceRgba: source });
    assert.ok(!codes(soft).includes('SHARPNESS_DROP'), preset + ' should be zoom/spin-blur-exempt');
  }
  // A crisp post-effect frame keeps the source variance and does not warn.
  const solved = analyzeFrame(source, { width: W, height: H, preset: 'hardImpact', referenceRgba: source });
  assert.ok(!codes(solved).includes('SHARPNESS_DROP'));
  assert.ok(Math.abs(solved.metrics.sharpnessRatio - 1) < 0.01);
  // Stage 24: a builder-marked intentional flow-blur frame is exempt, but an
  // unmarked blurred frame still warns.
  const flowFrame = analyzeFrame(blurred, { width: W, height: H, preset: 'cleanAnimeEdit', referenceRgba: source, sharpnessExempt: true });
  assert.ok(!codes(flowFrame).includes('SHARPNESS_DROP'), 'intentional 3-frame radial blur is exempt');
});

test('auditFrames loads per-frame referenceFile and reports sharpness ratio', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'motion-qa-ref-'));
  try {
    const source = frame((x, y) => { const v = ((x >> 1) + (y >> 1)) & 1 ? 230 : 30; return [v, v, v]; });
    const blurred = frame((x, y) => { const v = (((x >> 2) + (y >> 2)) & 1) ? 170 : 80; return [v, v, v]; });
    await writeFile(path.join(dir, 'frame-0.rgba'), blurred);
    await writeFile(path.join(dir, 'ref-0.rgba'), source);
    await writeFile(path.join(dir, 'index.json'), JSON.stringify({ width: W, height: H, frames: [{ file: 'frame-0.rgba', referenceFile: 'ref-0.rgba', t: 1 }] }));
    const report = await auditFrames(dir, [{ preset: 'hardImpact', start: 0, end: 2 }]);
    assert.ok(report.frames[0].issues.some((i: any) => i.code === 'SHARPNESS_DROP'));
    assert.ok(report.presets.hardImpact.sharpnessRatioMin < 0.65);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

import { selectPreflightTimes } from '../../skills/openmotion-recreate/assets/effects/pro/pro-qa.mjs';
test('Stage 17 Fast Pre-Flight selects up to 12 unique beat peaks and preset boundaries', () => {
  const tl = [
    { preset: 'smoothFlow', start: 0, end: 2, intensity: 0.5 },
    { preset: 'hardImpact', start: 2, end: 2.6, peak: 2.25, intensity: 0.9 },
    { preset: 'hardImpact', start: 2.6, end: 3.2, peak: 2.8, intensity: 0.9 },
    { preset: 'cyberpunkChromatic', start: 3.2, end: 4.5, intensity: 0.7 },
  ];
  const times = selectPreflightTimes(tl, 4.5, { max: 12 });
  assert.ok(times.length >= 4 && times.length <= 12);
  assert.ok(times.some((t: number) => Math.abs(t - 2.25) < 0.01), 'peak included');
  assert.ok(times.some((t: number) => Math.abs(t - 3.2) < 0.05), 'preset boundary included');
  assert.equal(new Set(times).size, times.length);
  assert.ok(times.every((t: number) => t >= 0 && t < 4.5));
});

const tinyFrames = (values: number[]) => values.map(v => new Uint8Array(64 * 36).fill(v));

test('cadence QA: smooth motion passes, hold/skip pairs warn, static clips do not', () => {
  const smooth = analyzeCadenceGrayFrames(tinyFrames([0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22]));
  assert.equal(smooth.frames, 12);
  assert.equal(smooth.pairs, 11);
  assert.equal(smooth.repeatedPairs, 0);
  assert.equal(smooth.status, 'PASS');
  assert.ok(smooth.medianMaePermille > 7, 'motion measured in permille: ' + smooth.medianMaePermille);
  const held = analyzeCadenceGrayFrames(tinyFrames([0, 1, 2, 3, 3, 5, 6, 6, 8, 9, 9, 11]));
  assert.ok(held.repeatedPairs >= 3, 'three hold pairs: ' + JSON.stringify(held));
  assert.ok(held.repeatShare >= DEFAULT_CADENCE_THRESHOLDS.minRepeatShare);
  assert.equal(held.status, 'WARN');
  assert.ok(held.warnings.some((w: any) => w.code === 'CADENCE_REPEATED_FRAMES'));
  const still = analyzeCadenceGrayFrames(tinyFrames(Array(12).fill(100)));
  assert.equal(still.repeatedPairs, still.pairs);
  assert.equal(still.status, 'PASS', 'an intentionally static clip is not flagged');
  assert.equal(still.warnings.length, 0);
  const tooShort = analyzeCadenceGrayFrames(tinyFrames([0, 50, 50, 100]));
  assert.equal(tooShort.status, 'PASS', 'clips shorter than minPairs are not judged');
});
