#!/usr/bin/env node
/** pro-sfx.mjs — layer SFX cue files over an optional base audio track.
 *
 * Cue JSON (paths are resolved relative to the cue JSON):
 *   {
 *     "schema": "openmotion.sfx-cues.v1",
 *     "duration": 1.0,
 *     "loudnessTarget": -14,            // optional integrated LUFS (loudnorm, TP -1.5)
 *     "cues": [
 *       { "t": 0.533, "file": "@whoosh-fast", "gainDb": -5, "pan": 0, "fadeOutMs": 120, "duckDb": -6 },
 *       { "t": 0.733, "file": "impact.ogg", "gainDb": -3, "trimStart": 0, "duration": 0.4, "pitch": -2 }
 *     ]
 *   }
 * `file` either points to a local audio file (relative to the cue JSON) or uses a
 * bundled CC0 library key: @whoosh-fast, @whoosh-heavy, @swish, @cymbal-rise,
 * @glass, @bell, @glitch, @impact (see sfx/CREDITS.md).
 * Extra cue controls: fadeInMs/fadeOutMs (final 10-2000 ms of the cue),
 * pitch (semitones -24..24; resampling changes duration), duckDb (negative: lower
 * the base track by that many dB while `duration` (or 0.25 s) plays).
 * Every cue is resampled to 48 kHz stereo, trimmed/panned/pitched, gain-adjusted,
 * faded and delayed; base and cues are summed without amix normalisation and a
 * soft limiter (limit .95, level disabled) catches overs.
 *
 * CLI:
 *   node pro-sfx.mjs --cues cues.json [--base base.wav] --out mixed.wav
 *        [--duration seconds] [--loudness LUFS] [--ffmpeg ffmpeg]
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SFX_CUE_SCHEMA = 'openmotion.sfx-cues.v1';
const DEFAULT_SAMPLE_RATE = 48000;
const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Bundled public-domain bank. Keys are used as `file: "@key"` in cue JSON. */
export const SFX_LIBRARY_DIR = path.join(HERE, 'sfx');
export const SFX_LIBRARY = Object.freeze({
  '@whoosh-heavy': 'whoosh-heavy.wav',
  '@whoosh-fast': 'whoosh-fast.wav',
  '@swish': 'swish.wav',
  '@cymbal-rise': 'cymbal-rise.wav',
  '@glass': 'glass.wav',
  '@bell': 'bell.wav',
  '@glitch': 'glitch.wav',
  '@impact': 'impact_metal_heavy_000.ogg',
});

export function listSfxLibrary() {
  return Object.entries(SFX_LIBRARY).map(([key, file]) => ({ key, file, available: existsSync(path.join(SFX_LIBRARY_DIR, file)) }));
}

/** Resolve a cue file reference: `@library-key` or a local path (relative to baseDir). */
export function resolveSfxFile(file, baseDir = process.cwd()) {
  if (typeof file !== 'string' || !file) return null;
  if (file.startsWith('@')) {
    const mapped = SFX_LIBRARY[file];
    if (!mapped) return null;
    return path.join(SFX_LIBRARY_DIR, mapped);
  }
  return path.resolve(baseDir, file);
}

/** Read + validate cues. Returns `{ cues, errors, duration, schema, loudnessTarget }`; never throws on bad cue rows. */
export function readSfxCues(cuePath, { duration = null } = {}) {
  const raw = JSON.parse(readFileSync(cuePath, 'utf8').replace(/^\uFEFF/, ''));
  const list = Array.isArray(raw) ? raw : (raw.cues ?? []);
  const base = path.dirname(path.resolve(cuePath));
  const total = Number(duration ?? raw.duration ?? 0);
  const cues = [];
  const errors = [];
  if (!Array.isArray(list)) errors.push('cues must be an array');
  for (let i = 0; i < (Array.isArray(list) ? list.length : 0); i++) {
    const c = list[i] ?? {};
    const t = Number(c.t);
    if (!Number.isFinite(t) || t < 0) { errors.push(`cue ${i}: t must be a finite number >= 0`); continue; }
    if (total > 0 && t >= total) { errors.push(`cue ${i}: t=${t} is outside duration ${total}`); continue; }
    if (typeof c.file !== 'string' || !c.file) { errors.push(`cue ${i}: file is required`); continue; }
    const file = resolveSfxFile(c.file, base);
    if (!file) { errors.push(`cue ${i}: unknown SFX library key ${c.file} (available: ${Object.keys(SFX_LIBRARY).join(', ')})`); continue; }
    if (!existsSync(file)) { errors.push(`cue ${i}: file not found: ${file}`); continue; }
    const clamp = (v, lo, hi, dflt) => Number.isFinite(Number(v)) ? Math.max(lo, Math.min(hi, Number(v))) : dflt;
    const gainDb = clamp(c.gainDb, -60, 24, 0);
    const pan = clamp(c.pan, -1, 1, 0);
    const trimStart = clamp(c.trimStart, 0, 86400, 0);
    const clipDuration = c.duration == null ? null : clamp(c.duration, 0.001, 86400, 0.001);
    const fadeInMs = clamp(c.fadeInMs, 0, 10000, 0);
    const fadeOutMs = clamp(c.fadeOutMs, 0, 10000, 0);
    const pitch = clamp(c.pitch, -24, 24, 0);
    const duckDb = clamp(c.duckDb, -48, 0, 0);
    cues.push({ index: i, t, file, gainDb, pan, trimStart, clipDuration, fadeInMs, fadeOutMs, pitch, duckDb, name: String(c.name || path.basename(file)) });
  }
  cues.sort((a, b) => a.t - b.t || a.index - b.index);
  const lt = raw && !Array.isArray(raw) ? Number(raw.loudnessTarget) : NaN;
  return { schema: Array.isArray(raw) ? SFX_CUE_SCHEMA : (raw.schema || SFX_CUE_SCHEMA), cues, errors, duration: total,
    loudnessTarget: Number.isFinite(lt) ? Math.max(-31, Math.min(-8, lt)) : null };
}

/** Build the FFmpeg argument vector for one SFX mix. Pure function (no spawn). */
export function buildSfxFfmpegArgs({ baseAudio = null, cues = [], out, duration = 0, sampleRate = DEFAULT_SAMPLE_RATE, loudnessTarget = null }) {
  if (!out) throw new Error('sfx: out path is required');
  if (!cues.length) throw new Error('sfx: at least one cue is required');
  const dur = Number(duration);
  if (!Number.isFinite(dur) || dur <= 0) throw new Error('sfx: duration must be > 0');
  const args = ['-hide_banner', '-loglevel', 'error', '-y'];
  let inputIndex = 0;
  if (baseAudio) { args.push('-i', baseAudio); inputIndex = 1; }
  for (const c of cues) args.push('-i', c.file);
  const fmt = `aformat=sample_rates=${sampleRate}:channel_layouts=stereo`;
  const filters = [];
  const labels = [];
  if (baseAudio) {
    // Base-track ducking: a `volume=enable=between(t,t0,t1)` stage per cue that
    // asks for duckDb. It attenuates only the base, never the SFX themselves.
    const ducks = cues.filter(c => Number(c.duckDb) < 0).map(c => {
      const t0 = Number(c.t) || 0;
      const len = c.clipDuration != null ? Number(c.clipDuration) : 0.25;
      const lin = Math.pow(10, Number(c.duckDb) / 20).toFixed(4);
      return `,volume=enable='between(t,${t0.toFixed(3)},${Math.min(dur, t0 + len).toFixed(3)})':volume=${lin}`;
    }).join('');
    filters.push(`[0:a]${fmt},atrim=0:${dur},asetpts=PTS-STARTPTS${ducks}[base]`);
    labels.push('[base]');
  }
  cues.forEach((c, j) => {
    const start = Number(c.trimStart) || 0;
    const clip = c.clipDuration == null ? null : Number(c.clipDuration);
    const trim = clip != null
      ? `,atrim=start=${start}:duration=${clip},asetpts=PTS-STARTPTS`
      : (start > 0 ? `,atrim=start=${start},asetpts=PTS-STARTPTS` : '');
    const pitch = Number(c.pitch) || 0;
    const pitchFilter = pitch !== 0
      ? `,asetrate=${Math.round(sampleRate * Math.pow(2, pitch / 12))},aresample=${sampleRate}`
      : '';
    const pan = Number(c.pan) || 0;
    const panFilter = pan !== 0
      ? `,pan=stereo|c0=${(pan > 0 ? 1 - pan : 1).toFixed(4)}*c0|c1=${(pan < 0 ? 1 + pan : 1).toFixed(4)}*c1`
      : '';
    const fadeIn = Number(c.fadeInMs) > 0 ? `,afade=t=in:st=0:d=${(Number(c.fadeInMs) / 1000).toFixed(3)}` : '';
    const fadeOut = Number(c.fadeOutMs) > 0
      ? `,areverse,afade=t=in:st=0:d=${(Number(c.fadeOutMs) / 1000).toFixed(3)},areverse` : '';
    const delayMs = Math.max(0, Math.round((Number(c.t) || 0) * 1000));
    const label = `[s${j}]`;
    filters.push(`[${inputIndex + j}:a]${fmt}${trim}${pitchFilter}${panFilter},volume=${(Number(c.gainDb) || 0).toFixed(2)}dB${fadeIn}${fadeOut},adelay=${delayMs}:all=1${label}`);
    labels.push(label);
  });
  const loud = Number.isFinite(Number(loudnessTarget)) ? `,loudnorm=I=${Number(loudnessTarget)}:TP=-1.5:LRA=11,aresample=${sampleRate}` : '';
  filters.push(`${labels.join('')}amix=inputs=${labels.length}:normalize=0:duration=longest:dropout_transition=0,alimiter=limit=0.95:level=false${loud},atrim=0:${dur},asetpts=PTS-STARTPTS[mix]`);
  args.push('-filter_complex', filters.join(';'), '-map', '[mix]', '-c:a', 'pcm_s16le', '-ar', String(sampleRate), '-ac', '2', '-t', String(dur), out);
  return args;
}

/** Mix cues (and optional base audio) into `out` using FFmpeg. */
export function mixSfx({ baseAudio = null, cues = [], out, duration = 0, ffmpeg = process.env.HYPERFRAMES_FFMPEG_PATH || 'ffmpeg', sampleRate = DEFAULT_SAMPLE_RATE, loudnessTarget = null }) {
  const args = buildSfxFfmpegArgs({ baseAudio, cues, out, duration, sampleRate, loudnessTarget });
  const r = spawnSync(ffmpeg, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) throw new Error('sfx mix failed: ' + String(r.stderr || r.error || '').slice(0, 300));
  return { out, cueCount: cues.length, duration: Number(duration), base: baseAudio || null, loudnessTarget: Number.isFinite(Number(loudnessTarget)) ? Number(loudnessTarget) : null };
}

async function main() {
  const a = process.argv.slice(2), value = n => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : undefined; };
  if (!a.length || a.includes('--help')) {
    console.log('Usage: node pro-sfx.mjs --cues <cues.json> --out <mixed.wav> [--base <audio>] [--duration seconds] [--loudness LUFS] [--ffmpeg path]');
    console.log('Cue file may use bundled CC0 keys: ' + Object.keys(SFX_LIBRARY).join(', '));
    return;
  }
  const cuesPath = value('--cues'), out = value('--out');
  if (!cuesPath || !out) throw new Error('--cues and --out are required');
  const parsed = readSfxCues(path.resolve(cuesPath), { duration: value('--duration') ? Number(value('--duration')) : null });
  if (parsed.errors.length) throw new Error('sfx cues: ' + parsed.errors.join('; '));
  if (!parsed.cues.length) throw new Error('sfx cues: no cues found in ' + cuesPath);
  const loudness = value('--loudness') ? Number(value('--loudness')) : parsed.loudnessTarget;
  const result = mixSfx({ baseAudio: value('--base') ? path.resolve(value('--base')) : null, cues: parsed.cues, out: path.resolve(out),
    duration: Number(value('--duration') || parsed.duration), loudnessTarget: loudness,
    ffmpeg: value('--ffmpeg') || process.env.HYPERFRAMES_FFMPEG_PATH || 'ffmpeg' });
  console.log(JSON.stringify({ schema: SFX_CUE_SCHEMA, ...result }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch(error => { console.error('PRO_SFX_ERROR: ' + error.message); process.exitCode = 1; });
}
