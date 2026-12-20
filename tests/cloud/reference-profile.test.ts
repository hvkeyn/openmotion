import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { REFERENCE_PROFILE_SCHEMA, buildReferenceProfile } from '../../skills/openmotion-recreate/scripts/reference_profile.mjs';

test('a reference profile merges probe, cuts, events and the outline into one draft', () => {
  const profile = buildReferenceProfile({
    probe: { video: '/ref.mp4', width: 1280, height: 720, fps: 25, duration: 9.6, frames: 240, audio: false, vfr: false },
    cuts: { shots: [{ start: 0, end: 0.6, seconds: 0.6 }, { start: 0.6, end: 9.6, seconds: 9 }],
      cuts: [{ t: 0.6, frame: 15, change: 30.6 }], not_cuts: [{ t: 1.2, why: 'flash' }] },
    events: { counts: { cut: 1, flash: 2, change: 5 },
      events: [{ type: 'flash', t: 0.4 }, { type: 'flash', t: 1.2 }, { type: 'cut', t: 0.6 }, { type: 'change', t: 0.72 }] },
    outline: { counts: { cut: 1, flash: 2, change: 5, appear: 0 }, sound: { beats: [0.5, 1], bpm: 120 },
      shots: [], windows: [{ start: 0, end: 1.2, what: ['cut'], onset_frames: [15] }] },
    look: { luma: 38.2, saturation: 0.27 },
  });
  assert.equal(profile.schema, REFERENCE_PROFILE_SCHEMA);
  assert.equal(profile.source.audio, false);
  assert.equal(profile.source.fps, 25);
  assert.deepEqual(profile.cuts, [{ t: 0.6, frame: 15, change: 30.6 }]);
  assert.deepEqual(profile.notCuts, [{ t: 1.2, why: 'flash' }]);
  assert.deepEqual(profile.events.flashes, [0.4, 1.2]);
  assert.deepEqual(profile.events.changes, [0.72]);
  assert.equal(profile.events.counts.appear, 0);
  assert.equal(profile.sound.bpm, 120);
  assert.equal(profile.windows.length, 1);
  assert.equal(profile.look.luma, 38.2);
  assert.equal(profile.notes.length >= 3, true);
});

test('the AMV core effect preset catalogue is valid and bounded', async () => {
  const catalog = JSON.parse(await readFile(new URL('../../skills/openmotion-recreate/assets/effects/amv-core.json', import.meta.url), 'utf8'));
  assert.equal(catalog.schema, 'openmotion.effect-presets.v1');
  assert.equal(catalog.name, 'amv-core');
  assert.ok(catalog.presets.length >= 20);
  const ids = new Set<string>();
  const categories = ['transform', 'timing', 'color', 'distortion', 'light', 'transition', 'graphics', 'texture'];
  const engines = ['gsap', 'css', 'webgl', 'lottie'];
  for (const preset of catalog.presets) {
    assert.match(preset.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.ok(!ids.has(preset.id), `duplicate preset id: ${preset.id}`);
    ids.add(preset.id);
    for (const key of ['title', 'summary', 'recipe', 'verify', 'timing'])
      assert.ok(typeof preset[key] === 'string' && preset[key].trim(), `${preset.id}: ${key}`);
    assert.ok(categories.includes(preset.category), `${preset.id}: category`);
    assert.ok(engines.includes(preset.engine), `${preset.id}: engine`);
    assert.equal(preset.tier, 'B');
    assert.ok(Array.isArray(preset.targets) && preset.targets.length > 0, `${preset.id}: targets`);
    assert.ok(preset.params && Object.keys(preset.params).length > 0, `${preset.id}: params`);
    for (const [name, param] of Object.entries<any>(preset.params)) {
      assert.notEqual(param.default, undefined, `${preset.id}.${name}: default`);
      if (param.type === 'number' || param.type === 'integer') {
        assert.equal(typeof param.default, 'number', `${preset.id}.${name}: default type`);
        if (param.min !== undefined) assert.ok(param.default >= param.min, `${preset.id}.${name}: default min`);
        if (param.max !== undefined) assert.ok(param.default <= param.max, `${preset.id}.${name}: default max`);
        if (param.type === 'integer') assert.ok(Number.isInteger(param.default), `${preset.id}.${name}: integer`);
      }
      if (param.type === 'enum') assert.ok(param.values.includes(param.default), `${preset.id}.${name}: default enum`);
      if (param.type === 'boolean') assert.equal(typeof param.default, 'boolean', `${preset.id}.${name}: boolean`);
    }
  }
});

test('the amv-core effect runtime parses and exposes its helpers', async () => {
  const source = await readFile(new URL('../../skills/openmotion-recreate/assets/effects/amv-effects.js', import.meta.url), 'utf8');
  new vm.Script(source, { filename: 'amv-effects.js' });
  for (const name of ['flash', 'punchZoom', 'cameraShake', 'zoomBlur', 'huePulse', 'lightLeak', 'vignette', 'letterbox', 'freeze']) {
    assert.match(source, new RegExp(`\\b${name}\\(`), name);
  }
});
