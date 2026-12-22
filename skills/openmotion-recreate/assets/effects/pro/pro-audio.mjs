#!/usr/bin/env node
/** pro-audio.mjs: audio analysis + preset timeline builder for the ProCompositor presets.
 * decode via FFmpeg -> mono 44100 Hz float32; pure-JS STFT (2048/hop 512, Hann), three band fluxes,
 * adaptive peak picking, BPM by autocorrelation, RMS sections (breakdown/buildup/drop).
 * analyzeAudio(samples, sampleRate) -> analysis; buildAudioTimeline(analysis) -> openmotion.audio-timeline.v1.
 * CLI: node pro-audio.mjs <audioFile> [--out audio-timeline.json] */
import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';

export const AUDIO_TIMELINE_SCHEMA = 'openmotion.audio-timeline.v1';
export const BANDS = { low: [20, 150], mid: [150, 2500], high: [2500, 16000] };

export function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let j = 0; j < len / 2; j++) {
        const ur = re[i + j], ui = im[i + j];
        const vr = re[i + j + len / 2] * cr - im[i + j + len / 2] * ci;
        const vi = re[i + j + len / 2] * ci + im[i + j + len / 2] * cr;
        re[i + j] = ur + vr; im[i + j] = ui + vi;
        re[i + j + len / 2] = ur - vr; im[i + j + len / 2] = ui - vi;
        const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
}

/** Half-wave rectified spectral flux per band. */
export function spectralFlux(samples, sampleRate = 44100, { fftSize = 2048, hopSize = 512 } = {}) {
  const bins = fftSize >> 1;
  const frames = Math.max(0, Math.floor((samples.length - fftSize) / hopSize) + 1);
  const window = Float32Array.from({ length: fftSize }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (fftSize - 1)));
  const ranges = Object.fromEntries(Object.entries(BANDS).map(([name, [lo, hi]]) => [name,
    [Math.max(1, Math.round(lo * fftSize / sampleRate)), Math.min(bins - 1, Math.round(hi * fftSize / sampleRate))]]));
  const env = { low: new Float32Array(frames), mid: new Float32Array(frames), high: new Float32Array(frames) };
  let previous = new Float32Array(bins);
  const re = new Float32Array(fftSize), im = new Float32Array(fftSize), mag = new Float32Array(bins);
  for (let f = 0; f < frames; f++) {
    const start = f * hopSize;
    for (let i = 0; i < fftSize; i++) { re[i] = samples[start + i] * window[i]; im[i] = 0; }
    fft(re, im);
    for (let k = 0; k < bins; k++) mag[k] = Math.hypot(re[k], im[k]) * 2 / fftSize;
    for (const [name, [k0, k1]] of Object.entries(ranges)) {
      let flux = 0; for (let k = k0; k <= k1; k++) { const d = mag[k] - previous[k]; if (d > 0) flux += d; }
      env[name][f] = flux;
    }
    previous = Float32Array.from(mag);
  }
  return { envelopes: env, frameRate: sampleRate / hopSize, hopSec: hopSize / sampleRate, fftSize, sampleRate, frames,
    duration: samples.length / sampleRate, timeOffset: (fftSize / 2) / sampleRate };
}

function normalise(values) { let max = 0; for (const v of values) if (v > max) max = v; return max > 0 ? Array.from(values, v => v / max) : Array.from(values, () => 0); }

/** Adaptive-threshold local maxima with a minimum gap. Returns [{t, strength}] with strength 0..1. */
export function pickPeaks(env, { frameRate, timeOffset = 0, minGapSec = 0.25, thresholdScale = 1.5, meanWindowSec = 0.4 } = {}) {
  const n = env.length, norm = normalise(env);
  const w = Math.max(1, Math.round(meanWindowSec * frameRate));
  const prefix = new Float64Array(n + 1); for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + norm[i];
  const peaks = []; let last = -Infinity;
  for (let i = 1; i < n - 1; i++) {
    if (norm[i] < norm[i - 1] || norm[i] <= norm[i + 1]) continue;
    const a = Math.max(0, i - w), b = Math.min(n, i + w + 1);
    const mean = (prefix[b] - prefix[a]) / (b - a);
    const t = i / frameRate + timeOffset;
    if (norm[i] > mean * thresholdScale && t - last >= minGapSec) { peaks.push({ t: Number(t.toFixed(3)), strength: Number(norm[i].toFixed(3)) }); last = t; }
  }
  return peaks;
}

export function estimateBpm(env, frameRate, { minBpm = 60, maxBpm = 200 } = {}) {
  const n = env.length; if (n < 8) return null;
  let mean = 0; for (const v of env) mean += v; mean /= n;
  const minLag = Math.max(1, Math.floor(frameRate * 60 / maxBpm)), maxLag = Math.min(n - 2, Math.ceil(frameRate * 60 / minBpm));
  let best = -Infinity, bestLag = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0; for (let i = 0; i + lag < n; i++) sum += (env[i] - mean) * (env[i + lag] - mean);
    const score = sum / (n - lag);
    if (score > best) { best = score; bestLag = lag; }
  }
  let bpm = 60 * frameRate / bestLag;
  while (bpm < 70) bpm *= 2; while (bpm > 180) bpm /= 2;
  return Number(bpm.toFixed(2));
}

export function rmsEnvelope(samples, sampleRate, { windowSec = 1.5, hopSec = 0.25 } = {}) {
  const win = Math.max(1, Math.round(windowSec * sampleRate)), hop = Math.max(1, Math.round(hopSec * sampleRate));
  const out = [];
  for (let start = 0; start < samples.length; start += hop) {
    const end = Math.min(samples.length, start + win); let sum = 0;
    for (let i = start; i < end; i++) sum += samples[i] * samples[i];
    out.push({ t: Number(((start + end) / 2 / sampleRate).toFixed(3)), rms: Math.sqrt(sum / Math.max(1, end - start)), start: start / sampleRate, end: end / sampleRate });
  }
  return out;
}

/** RMS macro shape -> [{type,start,end}] covering the whole track. */
export function classifySections(rms, duration) {
  const max = Math.max(...rms.map(r => r.rms), 1e-9);
  const labels = rms.map((r, i) => {
    const v = r.rms / max, slope = i + 1 < rms.length ? (rms[i + 1].rms - r.rms) / max : 0;
    if (v < 0.35) return 'breakdown';
    if (v >= 0.75) return 'drop';
    return slope > 0.015 ? 'buildup' : 'steady';
  });
  const sections = [];
  for (let i = 0; i < rms.length; i++) {
    const type = labels[i];
    if (sections.length && sections[sections.length - 1].type === type) continue;
    const start = i === 0 ? 0 : (rms[i - 1].t + rms[i].t) / 2;
    sections.push({ type, start: Number(start.toFixed(3)), end: duration });
    if (sections.length > 1) sections[sections.length - 2].end = Number(start.toFixed(3));
  }
  return sections.filter(section => section.end - section.start > 0.05);
}

export function analyzeAudio(samples, sampleRate = 44100, options = {}) {
  const stft = spectralFlux(samples, sampleRate, options);
  const common = { frameRate: stft.frameRate, timeOffset: stft.timeOffset, minGapSec: 0.25 };
  const onsets = {
    low: pickPeaks(stft.envelopes.low, common),
    mid: pickPeaks(stft.envelopes.mid, common),
    high: pickPeaks(stft.envelopes.high, common),
  };
  const combined = Float32Array.from({ length: stft.frames }, (_, i) =>
    stft.envelopes.low[i] + stft.envelopes.mid[i] + stft.envelopes.high[i]);
  const bpm = estimateBpm(combined, stft.frameRate) ?? 120;
  const period = 60 / bpm;
  const allPeaks = [...onsets.low, ...onsets.mid, ...onsets.high];
  // Anchor the beat grid on the strongest low-band hit, not an arbitrary quiet-onset frame.
  const strongest = (onsets.low.length ? onsets.low : allPeaks).reduce((best, p) => (p.strength > best.strength ? p : best), { t: 0, strength: -1 });
  const anchor = ((strongest.t % period) + period) % period;
  const beats = [];
  for (let t = anchor; t <= stft.duration + 1e-6; t += period) {
    const nearest = allPeaks.reduce((best, p) => (Math.abs(p.t - t) < Math.abs(best - t) ? p.t : best), t);
    beats.push(Number((Math.abs(nearest - t) <= 0.08 ? nearest : t).toFixed(3)));
  }
  const rms = rmsEnvelope(samples, sampleRate);
  const sections = classifySections(rms, stft.duration);
  return { duration: Number(stft.duration.toFixed(3)), sampleRate, bpm, beats, onsets, sections,
    rms: rms.map(r => ({ t: r.t, rms: Number(r.rms.toFixed(4)) })) };
}

/** Segment + onset strengths -> timeline entries the demo runner and pro-qa understand. */
export function buildAudioTimeline(analysis) {
  const { duration, onsets, sections } = analysis;
  const maxLow = Math.max(...onsets.low.map(o => o.strength), 1e-9);
  const timeline = [];
  const add = entry => timeline.push(entry);
  // Alternate the classic presets with the themed library (softRomantic / cyberpunkChromatic / vhsRetro).
  const alt = { breakdown: 0, buildup: 0, steady: 0 };
  const cycles = { breakdown: ['smoothFlow', 'softRomantic', 'dreamyAnime', 'goldenSunset'], buildup: ['neonAnime', 'cyberpunkChromatic', 'digitalGlitch', 'epicTrailer'], steady: ['parallax25D', 'vhsRetro', 'dramaticSlowMo', 'animeRemaster'] };
  const pick = (kind) => { const c = cycles[kind]; return c[alt[kind]++ % c.length]; };
  for (const section of sections) {
    if (section.type === 'breakdown') {
      add({ preset: pick('breakdown'), start: section.start, end: section.end, peak: Number((section.start + (section.end - section.start) * 0.5).toFixed(3)), intensity: 0.6, triggerBand: 'low' });
    } else if (section.type === 'buildup') {
      const pulses = onsets.high.filter(o => o.t >= section.start && o.t < section.end).map(o => o.t);
      add({ preset: pick('buildup'), start: section.start, end: section.end, peak: section.start, intensity: 0.8, triggerBand: 'high', pulses });
    } else if (section.type === 'drop') {
      for (const onset of onsets.low) {
        if (onset.t < section.start || onset.t >= section.end || onset.strength < 0.35) continue;
        add({ preset: 'hardImpact', start: Number(Math.max(section.start, onset.t - 0.05).toFixed(3)),
          end: Number(Math.min(duration, Math.max(onset.t + 0.4, Math.min(section.end, onset.t + 0.55))).toFixed(3)),
          peak: onset.t, intensity: Number((onset.strength / maxLow).toFixed(2)), triggerBand: 'low' });
      }
    } else {
      add({ preset: pick('steady'), start: section.start, end: section.end, peak: section.start, intensity: 0.3, triggerBand: 'none' });
    }
  }
  // fill gaps with a soft parallax layer
  const sorted = [...timeline].sort((a, b) => a.start - b.start);
  let cursor = 0;
  const filled = [...sorted];
  for (const entry of sorted) { if (entry.start - cursor > 0.2) filled.push({ preset: 'parallax25D', start: Number(cursor.toFixed(3)), end: entry.start, peak: Number(cursor.toFixed(3)), intensity: 0.3, triggerBand: 'none' }); cursor = Math.max(cursor, entry.end); }
  if (duration - cursor > 0.2) filled.push({ preset: 'parallax25D', start: Number(cursor.toFixed(3)), end: duration, peak: Number(cursor.toFixed(3)), intensity: 0.3, triggerBand: 'none' });
  filled.sort((a, b) => a.start - b.start || a.end - b.end);
  return { schema: AUDIO_TIMELINE_SCHEMA, duration, sampleRate: analysis.sampleRate, bpm: analysis.bpm, beats: analysis.beats,
    onsets: analysis.onsets, sections: analysis.sections, timeline: filled };
}

export function decodeAudio(file, ffmpeg = process.env.HYPERFRAMES_FFMPEG_PATH || 'ffmpeg') {
  const result = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '44100', '-f', 'f32le', '-'],
    { maxBuffer: 1024 * 1024 * 512, encoding: 'buffer' });
  if (result.status !== 0 || !result.stdout?.length) throw new Error('FFmpeg could not decode audio: ' + String(result.stderr).slice(0, 300));
  return new Float32Array(result.stdout.buffer.slice(result.stdout.byteOffset, result.stdout.byteOffset + result.stdout.byteLength));
}

export async function runProAudio(file, out) {
  const samples = decodeAudio(file);
  const analysis = analyzeAudio(samples, 44100);
  const timeline = buildAudioTimeline(analysis);
  if (out) await writeFile(out, JSON.stringify(timeline, null, 1));
  return timeline;
}

if (process.argv[1] && /pro-audio\.mjs$/.test(process.argv[1])) {
  const args = process.argv.slice(2), file = args[0];
  if (!file) { console.error('Usage: node pro-audio.mjs <audioFile> [--out audio-timeline.json]'); process.exitCode = 1; }
  else {
    const outIdx = args.indexOf('--out');
    runProAudio(file, outIdx >= 0 ? args[outIdx + 1] : undefined).then(result => {
      if (outIdx < 0) console.log(JSON.stringify(result));
      else console.log(`audio timeline: bpm ${result.bpm}; sections ${result.sections.map(s => s.type + ' ' + s.start + '-' + s.end).join(', ')}; timeline entries ${result.timeline.length}`);
    }).catch(error => { console.error('PRO_AUDIO_ERROR: ' + error.message); process.exitCode = 1; });
  }
}
