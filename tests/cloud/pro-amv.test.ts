import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAmvSfxCues, suggestAmvAccents, cueStartForSync, AMV_PLAN_SCHEMA } from '../../skills/openmotion-recreate/assets/effects/pro/pro-amv.mjs';

const timeline = {
  schema: 'openmotion.audio-timeline.v1', duration: 4,
  beats: [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5],
  onsets: { low: [{ t: 0.6, strength: 0.9 }, { t: 3.7, strength: 0.8 }, { t: 1.3, strength: 0.3 }], mid: [], high: [{ t: 0.85, strength: 0.9 }, { t: 2.1, strength: 0.35 }] },
  sections: [{ type: 'steady', start: 0, end: 2.5 }, { type: 'drop', start: 3.2, end: 4 }],
  timeline: [{ preset: 'smoothFlow', start: 0, end: 2.5 }, { preset: 'hardImpact', start: 2.05, end: 2.55, peak: 2.2, intensity: 0.95 }],
};

test('AMV auto SFX cue sheet follows cuts, low onsets, sections and high onsets', () => {
  const a = buildAmvSfxCues({ duration: 4, cuts: [0.6, 1.5], audioTimeline: timeline, intensity: 0.6 });
  assert.equal(a.schema, 'openmotion.sfx-cues.v1');
  assert.equal(a.generator, 'pro-amv/2');
  assert.equal(a.palette, 'bank');
  assert.equal(a.duration, 4);
  assert.equal(a.loudnessTarget, -14, 'auto cue sheets master to -14 LUFS by default');
  assert.equal(buildAmvSfxCues({ duration: 1, loudnessTarget: null }).loudnessTarget, undefined, 'loudness target can be disabled');
  assert.ok(a.cues.every(c => c.t >= 0 && c.t < 4 && c.file.startsWith('@') && Number.isFinite(c.gainDb)), 'cues stay in range and use the bundled bank');
  const at = (file, t, tol = 0.011) => a.cues.find(c => c.file === file && Math.abs(c.t - t) <= tol);
  assert.ok(at('@impact', 0.6), 'cut on beat/low gets a metal impact');
  assert.ok(at('@whoosh-heavy', 0.491), 'heavy whoosh is placed so its sync point lands on the cut');
  assert.ok(at('@impact', 1.5), 'second beat cut gets an impact');
  assert.ok(at('@whoosh-heavy', 1.391));
  assert.ok(at('@impact', 3.7), 'strong low onset away from cuts gets a soft impact');
  assert.ok(!a.cues.some(c => c.file === '@impact' && Math.abs(c.t - 1.3) < 0.02), 'weak onset is ignored');
  assert.ok(at('@impact', 2.2), 'hardImpact peak is also a low event');
  assert.ok(at('@cymbal-rise', 2.62), 'drop section start gets a riser ending at the boundary');
  assert.equal(a.cues.find(c => c.file === '@cymbal-rise').clipDuration, 0.58);
  assert.equal(a.cues.find(c => c.file === '@cymbal-rise').trimStart, 1.32, 'the riser uses its tail so the peak is inside the clip');
  assert.ok(at('@bell', 0.85), 'strong high onset gets a bell shimmer');
  assert.ok(!a.cues.some(c => c.file === '@bell' && Math.abs(c.t - 2.1) < 0.02), 'weak high onset is ignored');
  assert.ok(a.cues.every(c => c.duckDb === undefined || (Number.isFinite(c.duckDb) && c.duckDb <= 0)));
  const sorted = [...a.cues].sort((x, y) => x.t - y.t || String(x.name).localeCompare(String(y.name)));
  assert.deepEqual(a.cues, sorted, 'cues are time-sorted');
  assert.equal(new Set(a.cues.map(c => `${c.t}|${c.file}`)).size, a.cues.length, 'no duplicate cue at the same time');
  const b = buildAmvSfxCues({ duration: 4, cuts: [0.6, 1.5], audioTimeline: timeline, intensity: 0.6 });
  assert.deepEqual(a, b, 'planner is deterministic');
  const louder = buildAmvSfxCues({ duration: 4, cuts: [0.6], audioTimeline: timeline, intensity: 1 });
  const quietCutImpact = a.cues.find(c => c.file === '@impact' && c.t === 0.6).gainDb;
  const loudCutImpact = louder.cues.find(c => c.file === '@impact' && c.t === 0.6).gainDb;
  assert.ok(loudCutImpact > quietCutImpact, 'higher intensity raises impact gain');
});

test('AMV accent timeline is continuous, non-overlapping and puts flashImpact after cuts', () => {
  const s = suggestAmvAccents({ duration: 2, cuts: [0.5, 1.2], accentWindow: 0.12 });
  assert.equal(s.schema, 'openmotion.amv-accents.v1');
  assert.ok(s.timeline.length >= 4);
  assert.equal(s.timeline[0].start, 0);
  assert.equal(s.timeline[s.timeline.length - 1].end, 2);
  for (let i = 1; i < s.timeline.length; i++) assert.ok(s.timeline[i].start >= s.timeline[i - 1].end - 1e-9, 'segments do not overlap');
  const accents = s.timeline.filter(e => e.preset === 'flashImpact');
  assert.equal(accents.length, 2);
  assert.ok(accents[0].start <= 0.5 && accents[0].end >= 0.5);
  assert.ok(accents[1].start <= 1.2 && accents[1].end >= 1.2);
  assert.ok(s.timeline.filter(e => e.preset === 'smoothFlow').length >= 3, 'base preset fills the gaps');
  assert.ok(s.timeline.every(e => e.start < e.end && e.peak >= e.start && e.peak <= e.end));
  const plain = suggestAmvAccents({ duration: 2, cuts: [] });
  assert.ok(plain.timeline.every(e => e.preset === 'smoothFlow'));
  assert.equal(plain.timeline[plain.timeline.length - 1].end, 2);
});

test('AMV planner rejects invalid duration and tolerates missing audio timeline', () => {
  assert.throws(() => buildAmvSfxCues({ duration: 0 }), /duration/);
  assert.throws(() => suggestAmvAccents({ duration: -1 }), /duration/);
  const s = buildAmvSfxCues({ duration: 1, cuts: [0.5] });
  assert.ok(s.cues.some(c => c.file === '@whoosh-fast' && c.t === 0.451), 'plain cut whoosh starts so its 12% sync point lands on the cut');
});

test('AMV sound palettes: synth-only and mixed use procedural @synth keys', () => {
  assert.equal(cueStartForSync('@whoosh-heavy', 1.0), 0.891);
  assert.equal(cueStartForSync('@impact', 1.0), 1);
  assert.equal(cueStartForSync('@synth:whoosh-air', 1.0), 0.72);
  const synth = buildAmvSfxCues({ duration: 1, cuts: [0.5], palette: 'synth' });
  assert.equal(synth.palette, 'synth');
  assert.ok(synth.cues.some(c => c.file === '@synth:whoosh-air' && Math.abs(c.t - 0.22) < 0.011));
  const beat = { duration: 1, beats: [0.5], onsets: { low: [{ t: 0.5, strength: 0.9 }], mid: [], high: [] }, sections: [] };
  const mixed = buildAmvSfxCues({ duration: 1, cuts: [0.5], palette: 'mixed', audioTimeline: beat });
  assert.ok(mixed.cues.some(c => c.file === '@impact' && c.t === 0.5), 'mixed keeps the sampled metal impact');
  assert.ok(mixed.cues.some(c => c.file === '@synth:whoosh-heavy'), 'mixed uses a synthesized heavy whoosh');
  const synthBeat = buildAmvSfxCues({ duration: 1, cuts: [0.5], palette: 'synth', audioTimeline: beat });
  assert.ok(synthBeat.cues.some(c => c.file === '@synth:impact-sub'), 'synth palette swaps in the procedural sub impact');
  assert.throws(() => buildAmvSfxCues({ duration: 1, palette: 'nope' }), /palette/);
});

test('accentPresets cycles flash and mono impact frames and starts them on the cut', () => {
  const s = suggestAmvAccents({ duration: 2, cuts: [0.5, 1.2, 1.7], accentPresets: ['flashImpact', 'monoImpact'], accentWindow: 0.12 });
  assert.deepEqual(s.accentPresets, ['flashImpact', 'monoImpact']);
  const flash = s.timeline.filter(e => e.preset === 'flashImpact');
  const mono = s.timeline.filter(e => e.preset === 'monoImpact');
  assert.equal(flash.length, 2);
  assert.equal(mono.length, 1);
  assert.equal(mono[0].start, 1.2, 'monoImpact starts exactly on its cut');
  assert.equal(flash[0].start, 0.48, 'flashImpact still leads the cut by 20 ms');
  for (let i = 1; i < s.timeline.length; i++) assert.ok(s.timeline[i].start >= s.timeline[i - 1].end - 1e-9, 'segments do not overlap');
});

test('AMV accent timeline supports the invertImpact impact-frame preset', () => {
  const s = suggestAmvAccents({ duration: 1, cuts: [0.5], accentPreset: 'invertImpact', accentWindow: 0.12 });
  assert.ok(s.timeline.some(e => e.preset === 'invertImpact'));
  assert.equal(s.accentPreset, 'invertImpact');
});
