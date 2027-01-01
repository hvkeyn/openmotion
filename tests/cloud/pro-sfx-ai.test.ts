import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  buildStableAudioArgs, sfxAiFileName, sfxAiSlug, resolveStableAudio, stableAudioStatus,
  wavMetricsFromBuffer, generateSfxAi, generateSfxAiBatch, generateSfxAiExamplePack, SFX_AI_EXAMPLES, SFX_AI_MIN_DURATION, SFX_AI_MAX_DURATION,
} from '../../skills/openmotion-recreate/assets/effects/pro/pro-sfx-ai.mjs';
import { wavBuffer } from '../../skills/openmotion-recreate/assets/effects/pro/pro-sfx-synth.mjs';

test('Stage 41 Stable Audio 3 args: TFLite flags, CFG/negative prompt and validation', () => {
  const out = 'C:/tmp/test.wav';
  const a = buildStableAudioArgs({ prompt: '  sword swing  ', duration: 3, seed: 7, steps: 8, cfg: 1, out });
  assert.deepEqual(a.slice(0, 6), ['--prompt', 'sword swing', '--dit', 'sm-sfx', '--decoder', 'same-s']);
  assert.ok(a.includes('--seconds') && a.includes('3'));
  assert.ok(a.includes('--out') && a[a.indexOf('--out') + 1] === path.resolve(out));
  assert.ok(!a.includes('--cfg'), 'cfg=1 without a negative prompt does not add CFG');
  const guided = buildStableAudioArgs({ prompt: 'boom', duration: 2, seed: 3, steps: 12, cfg: 2.5, negativePrompt: 'music, vocals', threads: 4, out });
  assert.equal(guided[guided.indexOf('--steps') + 1], '12');
  assert.equal(guided[guided.indexOf('--cfg') + 1], '2.5');
  assert.equal(guided[guided.indexOf('--negative-prompt') + 1], 'music, vocals');
  assert.equal(guided[guided.indexOf('--threads') + 1], '4');
  assert.throws(() => buildStableAudioArgs({ prompt: '', out }), /prompt/);
  assert.throws(() => buildStableAudioArgs({ prompt: 'x', duration: SFX_AI_MIN_DURATION - 0.1, out }), /duration/);
  assert.throws(() => buildStableAudioArgs({ prompt: 'x', duration: SFX_AI_MAX_DURATION + 1, out }), /duration/);
  assert.throws(() => buildStableAudioArgs({ prompt: 'x', steps: 0, out }), /steps/);
  assert.throws(() => buildStableAudioArgs({ prompt: 'x', seed: -1, out }), /seed/);
  assert.throws(() => buildStableAudioArgs({ prompt: 'x', cfg: 50, out }), /cfg/);
});

test('Stage 41 Stable Audio 3 file naming and backend discovery', () => {
  assert.equal(sfxAiSlug('A heavy broadsword swing!'), 'a-heavy-broadsword-swing');
  assert.equal(sfxAiSlug('!!!'), 'sfx');
  const n = sfxAiFileName({ prompt: 'boom', duration: 3, seed: 7, steps: 8, cfg: 1 });
  assert.equal(n, sfxAiFileName({ prompt: 'boom', duration: 3, seed: 7, steps: 8, cfg: 1 }));
  assert.notEqual(n, sfxAiFileName({ prompt: 'boom', duration: 3, seed: 8, steps: 8, cfg: 1 }));
  assert.notEqual(n, sfxAiFileName({ prompt: 'boom', duration: 3, seed: 7, steps: 8, cfg: 2 }));
  assert.match(n, /^boom-[a-f0-9]{8}-s7\.wav$/);
  const dir = mkdtempSync(path.join(tmpdir(), 'om-sa3-'));
  try {
    const tfl = path.join(dir, 'optimized', 'tflite');
    mkdirSync(path.join(tfl, 'scripts'), { recursive: true });
    writeFileSync(path.join(tfl, 'scripts', 'sa3_tflite.py'), '# test');
    mkdirSync(path.join(tfl, '.venv', 'Scripts'), { recursive: true });
    mkdirSync(path.join(tfl, '.venv', 'bin'), { recursive: true });
    writeFileSync(path.join(tfl, '.venv', 'Scripts', 'python.exe'), 'x');
    writeFileSync(path.join(tfl, '.venv', 'bin', 'python'), 'x');
    const env = { OPENMOTION_SA3_HOME: dir };
    const win = resolveStableAudio({ env, platform: 'win32' });
    assert.equal(win.backend, 'sa3-tflite');
    assert.match(win.command, /Scripts[\\/]python\.exe$/);
    assert.deepEqual(win.prefixArgs, [path.join(tfl, 'scripts', 'sa3_tflite.py')]);
    assert.equal(win.modelsReady, false, 'model files were not created in this fixture');
    const linux = resolveStableAudio({ env, platform: 'linux' });
    assert.match(linux.command, /bin[\\/]python$/);
    assert.throws(() => resolveStableAudio({ env: {}, platform: 'linux' }), /not configured/);
    const status = stableAudioStatus({ env: {}, platform: 'linux' });
    assert.equal(status.available, false);
    assert.equal(status.attribution, 'Powered by Stability AI');
    assert.equal(status.license.weights, 'Stability AI Community License');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Stage 41 Stable Audio 3 example templates and pack validation', () => {
  assert.equal(SFX_AI_EXAMPLES.length, 6);
  assert.equal(new Set(SFX_AI_EXAMPLES.map(e => e.name)).size, 6, 'example names are unique');
  for (const ex of SFX_AI_EXAMPLES) {
    assert.ok(ex.prompt.includes('no music') || ex.prompt.includes('no speech'), ex.name + ' prompt excludes music/speech');
    assert.ok(ex.suggested.duration >= SFX_AI_MIN_DURATION && ex.suggested.duration <= SFX_AI_MAX_DURATION);
  }
  assert.throws(() => generateSfxAiExamplePack({ outDir: 'ignored', exampleNames: ['does-not-exist'] }), /unknown AI SFX example/);
});

test('Stage 41 Stable Audio 3 WAV metrics and cache behaviour', () => {
  const samples = new Float32Array(48000);
  samples[12000] = 0.5;
  const wav = wavBuffer(samples, { sampleRate: 48000 });
  const m = wavMetricsFromBuffer(wav);
  assert.equal(m.sampleRate, 48000); assert.equal(m.channels, 1); assert.equal(m.frames, 48000); assert.equal(m.duration, 1);
  assert.equal(m.peak, 0.5);
  assert.ok(m.syncAt > 0.2 && m.syncAt < 0.35, 'syncAt tracks the 50 ms RMS peak: ' + m.syncAt);
  assert.throws(() => wavMetricsFromBuffer(Buffer.from('not a wav')), /RIFF|WAV/);
  const dir = mkdtempSync(path.join(tmpdir(), 'om-sa3-cache-'));
  try {
    const file = path.join(dir, 'cached.wav');
    writeFileSync(file, wav);
    writeFileSync(file + '.json', JSON.stringify({ schema: 'openmotion.sfx-ai.v1', file, prompt: 'cached', duration: 1 }));
    const hit = generateSfxAi({ prompt: 'cached', out: file, env: {}, platform: 'linux' });
    assert.equal(hit.cached, true);
    assert.equal(hit.prompt, 'cached');
    assert.throws(() => generateSfxAi({ prompt: 'missing', out: path.join(dir, 'new.wav'), env: {}, platform: 'linux' }), /not configured/);
    assert.throws(() => generateSfxAiBatch({ prompt: 'x', outDir: dir, variants: 2, env: {}, platform: 'linux' }), /not configured/);
    assert.throws(() => generateSfxAiBatch({ prompt: 'x', variants: 2, env: {}, platform: 'linux' }), /outDir/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
