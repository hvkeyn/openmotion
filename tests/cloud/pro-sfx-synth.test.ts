import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { listSynthRecipes, synthSfxSamples, generateSfx, generateSfxPack, resolveSynthKey, wavBuffer, SFX_SYNTH_RECIPES, SFX_SYNTH_SAMPLE_RATE } from '../../skills/openmotion-recreate/assets/effects/pro/pro-sfx-synth.mjs';

function rms(samples: Float32Array, t0: number, t1: number) {
  const sr = SFX_SYNTH_SAMPLE_RATE; let sum = 0, n = 0;
  for (let i = Math.floor(t0 * sr); i < Math.min(samples.length, Math.floor(t1 * sr)); i++) { sum += samples[i] * samples[i]; n++; }
  return Math.sqrt(sum / Math.max(1, n));
}
function peak(samples: Float32Array) { let p = 0; for (let i = 0; i < samples.length; i++) p = Math.max(p, Math.abs(samples[i])); return p; }
function zeroCrossRate(samples: Float32Array, t0: number, t1: number) {
  const sr = SFX_SYNTH_SAMPLE_RATE; let n = 0, c = 0;
  for (let i = Math.floor(t0 * sr) + 1; i < Math.min(samples.length, Math.floor(t1 * sr)); i++) { n++; if ((samples[i] >= 0) !== (samples[i - 1] >= 0)) c++; }
  return c / Math.max(1, n);
}

test('synth recipe catalogue carries category, sync point and tempo metadata', () => {
  const recipes = listSynthRecipes();
  assert.ok(recipes.length >= 16);
  for (const r of recipes) {
    assert.ok(r.key.startsWith('@synth:'));
    assert.ok(r.category && r.description && r.tags.length > 0);
    assert.ok(r.duration > 0.01 && r.syncAt >= 0 && r.syncAt <= 1 && r.energy >= 1 && r.bpmRange.length === 2);
  }
  for (const name of ['whoosh-air', 'impact-sub', 'riser', 'sub-drop', 'braam', 'sword-draw', 'metal-clash', 'black-flash-boom', 'snap', 'sparkle', 'bell', 'glitch', 'slash', 'punch', 'whoosh-heavy', 'reverse-whoosh']) {
    assert.ok((SFX_SYNTH_RECIPES as any)[name], 'missing recipe ' + name);
  }
  assert.ok(SFX_SYNTH_RECIPES['impact-sub'].syncAt < 0.05, 'impact transient is at the start');
  assert.ok(SFX_SYNTH_RECIPES['riser'].syncAt > 0.9, 'riser peaks at the end');
});

test('synth waveforms are deterministic, normalized and follow the designed envelope', () => {
  const a = synthSfxSamples({ recipe: 'impact-sub', seed: 5 });
  const b = synthSfxSamples({ recipe: 'impact-sub', seed: 5 });
  const c = synthSfxSamples({ recipe: 'impact-sub', seed: 6 });
  assert.equal(a.samples.length, Math.round(1.1 * 48000));
  assert.deepEqual(Array.from(a.samples.slice(0, 1500)), Array.from(b.samples.slice(0, 1500)), 'same seed = same sound');
  assert.notDeepEqual(Array.from(a.samples.slice(0, 1500)), Array.from(c.samples.slice(0, 1500)), 'seed changes the noise');
  assert.ok(Math.abs(peak(a.samples) - 0.89) < 0.02, 'normalized near -1 dBFS: ' + peak(a.samples));
  assert.ok(rms(a.samples, 0, 0.05) > rms(a.samples, 0.8, 1.05) * 8, 'impact transient is much louder than its tail');
  const riser = synthSfxSamples({ recipe: 'riser' });
  assert.ok(rms(riser.samples, 0.85, 1.15) > rms(riser.samples, 0, 0.15) * 5, 'riser energy rises into its end');
  const drop = synthSfxSamples({ recipe: 'sub-drop' });
  assert.ok(zeroCrossRate(drop.samples, 0.3, 0.7) < 0.01, 'sub-drop is low frequency');
  assert.ok(rms(drop.samples, 0.05, 0.3) > 0.03, 'sub-drop body is audible');
  const whoosh = synthSfxSamples({ recipe: 'whoosh-air' });
  assert.ok(rms(whoosh.samples, 0.15, 0.35) > rms(whoosh.samples, 0, 0.05), 'whoosh swells toward its peak');
  const heavier = synthSfxSamples({ recipe: 'impact-sub', key: 50 });
  assert.equal(heavier.keyHz, 50, '--key tunes the sub');
  assert.throws(() => synthSfxSamples({ recipe: 'nope' }), /unknown synth recipe/);
  assert.throws(() => synthSfxSamples({ recipe: 'riser', duration: 0 }), /duration/);
  const wav = wavBuffer(a.samples);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt16LE(22), 1, 'mono PCM');
  assert.equal(wav.readUInt32LE(24), 48000);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.length, 44 + a.samples.length * 2);
});

test('generateSfx writes valid WAV files and generateSfxPack writes sync metadata', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'om-synth-'));
  try {
    const out = path.join(dir, 'nested', 'impact.wav');
    const meta: any = generateSfx({ recipe: 'impact-sub', out, seed: 2, key: 50 });
    assert.equal(meta.file, path.resolve(out));
    assert.equal(meta.keyHz, 50);
    assert.ok(meta.duration > 1 && meta.duration < 1.2);
    assert.equal(meta.schema, 'openmotion.sfx-synth-file.v1');
    assert.ok(existsSync(out));
    const buf = readFileSync(out);
    assert.equal(buf.toString('ascii', 0, 4), 'RIFF');
    assert.equal(buf.readUInt32LE(24), 48000);
    assert.equal(buf.readUInt16LE(22), 1);
    assert.equal(buf.length, 44 + Math.round(meta.duration * 48000) * 2);
    const pack = generateSfxPack(path.join(dir, 'pack'), { recipes: ['whoosh-air', 'impact-sub'], seed: 4 });
    assert.equal(pack.count, 2);
    assert.ok(existsSync(pack.manifestPath));
    const manifest = JSON.parse(readFileSync(pack.manifestPath, 'utf8'));
    assert.equal(manifest.schema, 'openmotion.sfx-synth-pack.v1');
    assert.equal(manifest.recipes.length, 2);
    assert.ok(manifest.keys['@synth:impact-sub'].syncAt < 0.05);
    assert.ok(manifest.keys['@synth:whoosh-air'].duration === 0.5);
    const cached = resolveSynthKey('@synth:snap?seed=3');
    assert.ok(cached && existsSync(cached));
    assert.equal(resolveSynthKey('@synth:nope'), null);
    assert.equal(resolveSynthKey('@whoosh-fast'), null);
    assert.throws(() => generateSfx({ recipe: 'nope', out }), /unknown synth recipe/);
    assert.throws(() => generateSfxPack(path.join(dir, 'pack2'), { recipes: ['nope'] }), /unknown synth recipe/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
