import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { analyzeFrame, auditFrames } from '../../skills/openmotion-recreate/assets/effects/pro/pro-qa.mjs';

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
