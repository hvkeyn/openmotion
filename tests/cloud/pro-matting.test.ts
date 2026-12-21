import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { LAYERS_SCHEMA, validateLayersManifest } from '../../skills/openmotion-recreate/assets/effects/pro/pro-matting.mjs';

const workerPath = fileURLToPath(new URL('../../skills/openmotion-recreate/assets/effects/pro/matting_worker.py', import.meta.url));

test('layers manifest contract validates frame paths and schema', () => {
  const manifest = {
    schema: LAYERS_SCHEMA, input: { width: 960, height: 540 }, backend: 'grabcut', settings: { model: 'auto' },
    layers: { source: 'frames', foreground: 'fg', background: 'bg' },
    frames: [{ index: 1, t: 0, source: 'frames/frame-0001.png', fg: 'fg/frame-0001.png', bg: 'bg/frame-0001.jpg' }],
  };
  assert.deepEqual(validateLayersManifest(manifest), []);
  assert.ok(validateLayersManifest({ ...manifest, schema: 'wrong' }).some(e => e.includes('schema')));
  assert.ok(validateLayersManifest({ ...manifest, frames: [] }).some(e => e.includes('frames')));
  assert.ok(validateLayersManifest({ ...manifest, frames: [{ ...manifest.frames[0], fg: 'fg/x.jpg' }] }).some(e => e.includes('fg')));
  assert.ok(validateLayersManifest({ ...manifest, frames: [{ ...manifest.frames[0], bg: 'bg/x.png' }] }).some(e => e.includes('bg')));
  assert.ok(validateLayersManifest({ ...manifest, backend: '' }).some(e => e.includes('backend')));
});

const python = [process.env.OPENMOTION_PYTHON, 'python', 'python3'].filter(Boolean) as string[];
const withCv = python.find(candidate => spawnSync(candidate, ['-c', 'import cv2, numpy'], { encoding: 'utf8' }).status === 0);

test('matting worker self-test: alpha is non-empty, clean plate has no hole, temporal smoothing is stable', { skip: !withCv }, () => {
  const result = spawnSync(withCv!, [workerPath, '--self-test'], { encoding: 'utf8', maxBuffer: 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout.trim().split('\n').pop()!);
  assert.equal(report.ok, true, result.stdout);
  assert.ok(report.alphaMean > 0.02, 'alpha mask non-empty');
  assert.ok(report.cleanPlateHoleShare < 0.2, 'clean plate should not keep the character colour inside the dilated mask');
  assert.ok(report.jitterSmoothed <= report.jitterRaw + 1e-6, 'temporal smoothing must not increase jitter');
});
