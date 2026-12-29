import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readSfxCues, buildSfxFfmpegArgs, resolveSfxFile, listSfxLibrary, SFX_CUE_SCHEMA, SFX_LIBRARY } from '../../skills/openmotion-recreate/assets/effects/pro/pro-sfx.mjs';

test('sfx cues: resolves files relative to cue json, clamps gain/pan and reports bad rows', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'om-sfx-'));
  try {
    writeFileSync(path.join(dir, 'whoosh.wav'), 'x');
    writeFileSync(path.join(dir, 'hit.wav'), 'x');
    writeFileSync(path.join(dir, 'cues.json'), '\uFEFF' + JSON.stringify({
      schema: SFX_CUE_SCHEMA, duration: 1,
      cues: [
        { t: 0.733, file: 'hit.wav', gainDb: 42, pan: 9, name: 'emerald-hit' },
        { t: 0.533, file: 'whoosh.wav', gainDb: -5, pan: -1, trimStart: 0.1, duration: 0.25 },
        { t: 2, file: 'hit.wav' },
        { t: 0.1, file: 'missing.wav' },
        { t: -1, file: 'hit.wav' },
      ],
    }));
    const parsed = readSfxCues(path.join(dir, 'cues.json'), { duration: 1 });
    assert.equal(parsed.schema, SFX_CUE_SCHEMA);
    assert.equal(parsed.cues.length, 2, 'out-of-range and missing cues are dropped');
    assert.equal(parsed.errors.length, 3);
    assert.equal(parsed.cues[0].file, path.join(dir, 'whoosh.wav'), 'first cue is sorted by time, path resolved');
    assert.equal(parsed.cues[0].gainDb, -5);
    assert.equal(parsed.cues[0].pan, -1);
    assert.equal(parsed.cues[0].trimStart, 0.1);
    assert.equal(parsed.cues[0].clipDuration, 0.25);
    assert.equal(parsed.cues[1].name, 'emerald-hit');
    assert.equal(parsed.cues[1].gainDb, 24, 'gain clamped to +24 dB');
    assert.equal(parsed.cues[1].pan, 1, 'pan clamped to +1');
    assert.equal(parsed.cues[1].clipDuration, null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('sfx cue json: bare array is accepted and default duration comes from the cue file', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'om-sfx-'));
  try {
    writeFileSync(path.join(dir, 'a.wav'), 'x');
    writeFileSync(path.join(dir, 'cues.json'), JSON.stringify([{ t: 0.2, file: 'a.wav' }]));
    const parsed = readSfxCues(path.join(dir, 'cues.json'));
    assert.equal(parsed.cues.length, 1);
    assert.equal(parsed.errors.length, 0);
    // duration is unknown here: every non-negative cue is still selectable
    writeFileSync(path.join(dir, 'cues2.json'), JSON.stringify({ duration: 0.1, cues: [{ t: 0.2, file: 'a.wav' }] }));
    const outside = readSfxCues(path.join(dir, 'cues2.json'));
    assert.equal(outside.cues.length, 0);
    assert.match(outside.errors[0], /outside duration/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('sfx ffmpeg graph: delays, trims, pan, gain and un-normalised sum over base audio', () => {
  const cues = [
    { t: 0.533, file: 'whoosh.wav', gainDb: -5, pan: -1, trimStart: 0.1, clipDuration: 0.25 },
    { t: 0.733, file: 'hit.wav', gainDb: 0, pan: 0, trimStart: 0, clipDuration: null },
  ];
  const args = buildSfxFfmpegArgs({ baseAudio: 'base.wav', cues, out: 'mix.wav', duration: 1 });
  assert.deepEqual(args.slice(0, 7), ['-hide_banner', '-loglevel', 'error', '-y', '-i', 'base.wav', '-i']);
  assert.equal(args.filter(a => a === '-i').length, 3, 'base + two cue inputs');
  const fc = args[args.indexOf('-filter_complex') + 1];
  assert.ok(fc.includes('[0:a]aformat=sample_rates=48000:channel_layouts=stereo,atrim=0:1'));
  assert.ok(fc.includes('[1:a]aformat=sample_rates=48000:channel_layouts=stereo,atrim=start=0.1:duration=0.25,asetpts=PTS-STARTPTS'));
  assert.ok(fc.includes('pan=stereo|c0=1.0000*c0|c1=0.0000*c1'), 'pan -1 sends the cue left');
  assert.ok(fc.includes('volume=-5.00dB,adelay=533:all=1[s0]'));
  assert.ok(fc.includes('[2:a]') && fc.includes('volume=0.00dB,adelay=733:all=1[s1]'));
  assert.ok(fc.includes('amix=inputs=3:normalize=0:duration=longest'), 'base + two cues summed without gain averaging');
  assert.ok(fc.includes('alimiter=limit=0.95:level=false'));
  assert.ok(fc.includes('atrim=0:1,asetpts=PTS-STARTPTS[mix]'));
  assert.ok(args.includes('pcm_s16le'));
  // no base audio: cues start at input 0 and the amix has two inputs
  const noBase = buildSfxFfmpegArgs({ cues, out: 'mix.wav', duration: 1 });
  assert.ok(!noBase.includes('base.wav'));
  const fc2 = noBase[noBase.indexOf('-filter_complex') + 1];
  assert.ok(fc2.includes('[0:a]') && fc2.includes('[1:a]'));
  assert.ok(!fc2.includes('[base]'));
  assert.ok(fc2.includes('amix=inputs=2'));
  assert.throws(() => buildSfxFfmpegArgs({ cues: [], out: 'x', duration: 1 }), /at least one cue/);
});

test('bundled SFX library resolves @keys and lists CC0 entries', () => {
  const lib = listSfxLibrary();
  assert.ok(lib.length >= 8, 'bundled bank has at least 8 entries');
  assert.ok(lib.every(x => x.available), 'all bundled SFX files exist: ' + lib.filter(x => !x.available).map(x => x.key).join(','));
  assert.ok(Object.keys(SFX_LIBRARY).includes('@whoosh-fast'));
  const fast = resolveSfxFile('@whoosh-fast', process.cwd());
  assert.ok(fast && fast.endsWith('whoosh-fast.wav'));
  assert.equal(resolveSfxFile('@nope', process.cwd()), null);
  assert.equal(resolveSfxFile('rel.wav', 'C:/tmp'), path.resolve('C:/tmp', 'rel.wav'));
});

test('sfx cue controls: fades, pitch, duckDb and loudnorm are reflected in the graph', () => {
  const cues = [
    { t: 0.5, file: '@bell', gainDb: -6, fadeInMs: 20, fadeOutMs: 120, pitch: -12, duckDb: -6, clipDuration: 0.4 },
    { t: 0.9, file: '@impact', gainDb: -2, trimStart: 0, clipDuration: null, pitch: 0, duckDb: 0 },
  ];
  const args = buildSfxFfmpegArgs({ baseAudio: 'base.wav', cues, out: 'mix.wav', duration: 1.5, loudnessTarget: -14 });
  const fc = args[args.indexOf('-filter_complex') + 1];
  assert.ok(fc.includes("volume=enable='between(t,0.500,0.900)':volume=0.5012"), 'base ducking window uses cue duration/duckDb: ' + fc);
  assert.ok(fc.includes('afade=t=in:st=0:d=0.020'));
  assert.ok(fc.includes('areverse,afade=t=in:st=0:d=0.120,areverse'), 'fade-out applied without knowing source duration');
  assert.ok(fc.includes('asetrate=24000,aresample=48000'), '-12 semitones halves pitch/rate');
  assert.ok(fc.includes('loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000'));
});

test('readSfxCues resolves @keys from a cue file and clamps new controls', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'om-sfx-lib-'));
  try {
    writeFileSync(path.join(dir, 'cues.json'), JSON.stringify({
      duration: 1,
      loudnessTarget: -14,
      cues: [
        { t: 0.2, file: '@whoosh-fast', gainDb: 9, pitch: 99, fadeInMs: 99999, fadeOutMs: -5, duckDb: -99, clipDuration: null },
        { t: 0.4, file: '@nope' },
      ],
    }));
    const parsed = readSfxCues(path.join(dir, 'cues.json'));
    assert.equal(parsed.cues.length, 1);
    assert.equal(parsed.errors.length, 1);
    assert.match(parsed.errors[0], /unknown SFX library key/);
    assert.equal(parsed.loudnessTarget, -14);
    const c = parsed.cues[0];
    assert.ok(c.file.endsWith('whoosh-fast.wav'));
    assert.equal(c.pitch, 24, 'pitch clamp');
    assert.equal(c.fadeInMs, 10000, 'fade clamp');
    assert.equal(c.fadeOutMs, 0);
    assert.equal(c.duckDb, -48);
    assert.equal(c.clipDuration, null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
