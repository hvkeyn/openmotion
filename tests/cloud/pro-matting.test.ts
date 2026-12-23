import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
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

test('Stage 19 alpha calibration: wider 0.08–0.85 range, 1 px erosion and 0.8 px Gaussian feather', { skip: !withCv }, () => {
  const code = "import sys,json,numpy as np; sys.path.insert(0,sys.argv[1]); import matting_worker as w; a=np.zeros((32,32),dtype=np.float32); a[:,16:]=1.0; r=w.calibrate_alpha(a); print(json.dumps({'edge':r[16,14:20].tolist(),'center':float(r[16,24]),'peak':float(r.max())}))";
  const r = spawnSync(withCv!, ['-c', code, path.dirname(workerPath)], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim());
  assert.ok(out.center > 0.999 && out.peak <= 1.0, 'interior becomes opaque: ' + JSON.stringify(out));
  assert.ok(out.edge[0] < 0.001 && out.edge[1] < 0.05, '1 px erosion trims the old fringe: ' + out.edge);
  assert.ok(out.edge[2] > 0.1 && out.edge[2] < 0.5, 'soft S-edge at the boundary: ' + out.edge[2]);
  assert.ok(out.edge[3] > 0.5 && out.edge[3] < 0.95, 'Gaussian feather is antialiased: ' + out.edge[3]);
  assert.ok(out.edge[4] > 0.9, 'interior edge restores to opaque: ' + out.edge[4]);
});
