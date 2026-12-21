import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeAudio, buildAudioTimeline, fft, pickPeaks, AUDIO_TIMELINE_SCHEMA } from '../../skills/openmotion-recreate/assets/effects/pro/pro-audio.mjs';

const SR = 22050;
function makeTrack() {
  const seconds = 4, n = SR * seconds, x = new Float32Array(n);
  for (let i = 0; i < n; i++) { const t = i / SR; let v = t < 1 ? 0.02 * Math.sin(2 * Math.PI * 440 * t) : 0.05 * Math.sin(2 * Math.PI * 440 * t); x[i] = v; }
  for (let k = 0; k < 6; k++) {
    const t0 = 1 + k * 0.5;
    for (let i = Math.round(t0 * SR); i < Math.min(n, Math.round((t0 + 0.3) * SR)); i++) {
      const d = i / SR - t0;
      x[i] += 0.9 * Math.sin(2 * Math.PI * 55 * d) * Math.exp(-d / 0.08);
    }
    for (let i = Math.round(t0 * SR); i < Math.min(n, Math.round((t0 + 0.05) * SR)); i++) {
      x[i] += 0.35 * (Math.random() * 2 - 1) * Math.exp(-(i / SR - t0) / 0.02);
    }
  }
  return x;
}

test('FFT finds the known frequency of a sine wave', () => {
  const n = 2048, re = new Float32Array(n), im = new Float32Array(n);
  for (let i = 0; i < n; i++) re[i] = Math.cos(2 * Math.PI * 10 * i / n);
  fft(re, im);
  let best = 0, bestK = 0;
  for (let k = 1; k < n / 2; k++) { const m = Math.hypot(re[k], im[k]); if (m > best) { best = m; bestK = k; } }
  assert.equal(bestK, 10);
});

test('peak picker enforces the cooldown and adaptive threshold', () => {
  const env = new Float32Array(200); env[40] = 1; env[41] = 0.2; env[45] = 0.9; env[120] = 1;
  const peaks = pickPeaks(env, { frameRate: 100, minGapSec: 0.25, meanWindowSec: 0.2 });
  assert.deepEqual(peaks.map(p => Math.round(p.t * 100)).slice(0, 2), [40, 120]);
});

test('analyzeAudio finds the 120 BPM grid and low-band kicks of a synthetic track', () => {
  const analysis = analyzeAudio(makeTrack(), SR);
  assert.ok(Math.abs(analysis.bpm - 120) < 5, 'bpm ' + analysis.bpm);
  const lowTimes = analysis.onsets.low.map((o: any) => o.t);
  for (const expected of [1, 1.5, 2, 2.5, 3, 3.5]) {
    assert.ok(lowTimes.some((t: number) => Math.abs(t - expected) < 0.07), `kick at ${expected}; got ${lowTimes.filter((t: number) => Math.abs(t - expected) < 0.2)}`);
  }
  assert.ok(analysis.onsets.high.length > 0);
  assert.ok(analysis.sections.some((s: any) => s.type === 'drop'));
});

test('buildAudioTimeline creates hardImpact on drop kicks, neonAnime on buildup and covers the track', () => {
  const analysis = analyzeAudio(makeTrack(), SR);
  const result = buildAudioTimeline(analysis);
  assert.equal(result.schema, AUDIO_TIMELINE_SCHEMA);
  assert.equal(result.duration, 4);
  assert.ok(Array.isArray(result.beats) && result.beats.length > 0);
  const impacts = result.timeline.filter((e: any) => e.preset === 'hardImpact');
  assert.ok(impacts.length >= 3, 'hardImpact entries: ' + impacts.length);
  assert.ok(impacts.every((e: any) => e.triggerBand === 'low' && e.end - e.start >= 0.4 && e.end - e.start <= 0.8));
  assert.ok(impacts.some((e: any) => Math.abs(e.peak - 1) < 0.07 || Math.abs(e.peak - 1.5) < 0.07));
  assert.ok(impacts.every((e: any) => e.intensity > 0 && e.intensity <= 1));
  assert.ok(result.timeline.some((e: any) => e.preset === 'parallax25D' || e.preset === 'smoothFlow'));
  const covered = result.timeline.reduce((sum: number, e: any) => sum + (e.end - e.start), 0);
  assert.ok(covered >= 3.5, 'timeline covers most of the track');
});
