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
 * bundled CC0 library key: @whoosh-heavy, @whoosh-fast, @whoosh-soft, @swish,
 * @cymbal-rise, @glass, @bell, @glitch, @impact, @punch, @thud, @snap, @blade,
 * @shutter, @drop (see sfx/CREDITS.md and sfx/manifest.json).
 * Extra cue controls: fadeInMs/fadeOutMs (final 10-2000 ms of the cue),
 * pitch (semitones -24..24; resampling changes duration), duckDb (negative: lower
 * the base track by that many dB while `duration` (or 0.25 s) plays),
 * duckAttackMs/duckReleaseMs (smooth ducking envelope, defaults 20/90 ms).
 * Every cue is resampled to 48 kHz stereo, trimmed/panned/pitched, gain-adjusted,
 * faded and delayed; base and cues are summed without amix normalisation and a
 * soft limiter (limit .95, level disabled) catches overs.
 *
 * Stems: `mixSfx({ stems: true })` or `--stem-dir dir` also writes `sfx-only.wav`
 * (cues only) and `base-ducked.wav` (base with the ducking envelope, no loudnorm)
 * so the mix can be re-balanced without re-cueing.
 *
 * CLI:
 *   node pro-sfx.mjs --cues cues.json [--base base.wav] --out mixed.wav
 *        [--duration seconds] [--loudness LUFS] [--stem-dir dir] [--ffmpeg ffmpeg]
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveSynthKey, listSynthRecipes } from './pro-sfx-synth.mjs';

export const SFX_CUE_SCHEMA = 'openmotion.sfx-cues.v1';
export const SFX_LIBRARY_MANIFEST_SCHEMA = 'openmotion.sfx-library-manifest.v1';
const DEFAULT_SAMPLE_RATE = 48000;
const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Bundled public-domain bank. Keys are used as `file: "@key"` in cue JSON. */
export const SFX_LIBRARY_DIR = path.join(HERE, 'sfx');
export const SFX_LIBRARY = Object.freeze({
  '@whoosh-heavy': 'whoosh-heavy.wav',
  '@whoosh-fast': 'whoosh-fast.wav',
  '@whoosh-soft': 'whoosh-soft.wav',
  '@swish': 'swish.wav',
  '@cymbal-rise': 'cymbal-rise.wav',
  '@glass': 'glass.wav',
  '@bell': 'bell.wav',
  '@glitch': 'glitch.wav',
  '@impact': 'impact_metal_heavy_000.ogg',
  '@punch': 'punch.wav',
  '@thud': 'thud.wav',
  '@snap': 'snap.wav',
  '@blade': 'blade.wav',
  '@shutter': 'shutter.wav',
  '@drop': 'drop.wav',
});

/** Metadata shipped next to the bank (category, duration, bpmRange, energy, tags). */
export function readSfxManifest() {
  const file = path.join(SFX_LIBRARY_DIR, 'manifest.json');
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return parsed?.keys && typeof parsed.keys === 'object' ? parsed.keys : {};
  } catch { return {}; }
}

/** All bundled entries with metadata + availability. includeSynth also lists
 *  procedural recipes referenced as `@synth:<recipe>` (generated on demand). */
export function listSfxLibrary({ includeSynth = false } = {}) {
  const meta = readSfxManifest();
  const bank = Object.entries(SFX_LIBRARY).map(([key, file]) => {
    const m = meta[key] ?? {};
    return { key, file, category: 'misc', description: '', tags: [], energy: null, duration: null, bpmRange: null,
      ...m, key, file, available: existsSync(path.join(SFX_LIBRARY_DIR, file)) };
  });
  return includeSynth ? [...bank, ...listSynthRecipes()] : bank;
}

/** Filter the bank by category / music tempo / max length / tag / free-text query.
 *  bpm matches when the music tempo lies inside the sound's bpmRange (null range = any). */
export function findSfxLibrary({ category = null, bpm = null, maxDuration = null, tag = null, query = null, includeSynth = false } = {}) {
  const cats = category == null ? null : (Array.isArray(category) ? category : [category]);
  const q = query ? String(query).toLowerCase() : null;
  const tempo = Number.isFinite(Number(bpm)) && bpm != null ? Number(bpm) : null;
  return listSfxLibrary({ includeSynth }).filter(item => {
    if (cats && !cats.includes(item.category)) return false;
    if (tempo !== null && Array.isArray(item.bpmRange) && item.bpmRange.length === 2) {
      if (tempo < Number(item.bpmRange[0]) || tempo > Number(item.bpmRange[1])) return false;
    }
    if (maxDuration != null && Number(item.duration) > Number(maxDuration)) return false;
    if (tag && !(Array.isArray(item.tags) && item.tags.includes(tag))) return false;
    if (q && !(`${item.key} ${item.description} ${(item.tags ?? []).join(' ')}`.toLowerCase().includes(q))) return false;
    return true;
  }).sort((a, b) => String(a.category).localeCompare(String(b.category)) || String(a.key).localeCompare(String(b.key)));
}

/** Resolve a cue file reference: `@library-key` or a local path (relative to baseDir). */
export function resolveSfxFile(file, baseDir = process.cwd()) {
  if (typeof file !== 'string' || !file) return null;
  if (file.startsWith('@synth:')) return resolveSynthKey(file);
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
    if (!file) { errors.push(`cue ${i}: unknown SFX library key ${c.file} (available bank keys: ${Object.keys(SFX_LIBRARY).join(', ')}; synth: @synth:<recipe>)`); continue; }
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
    const duckAttackMs = clamp(c.duckAttackMs, 0.5, 2000, 20);
    const duckReleaseMs = clamp(c.duckReleaseMs, 0.5, 5000, 90);
    cues.push({ index: i, t, file, gainDb, pan, trimStart, clipDuration, fadeInMs, fadeOutMs, pitch, duckDb,
      duckAttackMs, duckReleaseMs, name: String(c.name || path.basename(file)) });
  }
  cues.sort((a, b) => a.t - b.t || a.index - b.index);
  const lt = raw && !Array.isArray(raw) ? Number(raw.loudnessTarget) : NaN;
  return { schema: Array.isArray(raw) ? SFX_CUE_SCHEMA : (raw.schema || SFX_CUE_SCHEMA), cues, errors, duration: total,
    loudnessTarget: Number.isFinite(lt) ? Math.max(-31, Math.min(-8, lt)) : null };
}

/** One smooth ducking envelope: attack ramp -> hold until the cue window ends ->
 *  release ramp. Returns a `volume=...:eval=frame` filter string for the base track. */
function duckEnvelopeFilter(cue, duration) {
  const t0 = Number(cue.t) || 0;
  const len = cue.clipDuration != null ? Number(cue.clipDuration) : 0.25;
  const t1 = Math.min(duration, t0 + len + 0.0005);
  const depth = Math.pow(10, Number(cue.duckDb) / 20) - 1; // negative: attenuation below 1
  const attack = Math.max(0.0005, (Number(cue.duckAttackMs) || 20) / 1000);
  const release = Math.max(0.0005, (Number(cue.duckReleaseMs) || 90) / 1000);
  const inRamp = `clip((t-${t0.toFixed(3)})/${attack.toFixed(3)},0,1)`;
  const outRamp = `clip((${(t1 + release).toFixed(3)}-t)/${release.toFixed(3)},0,1)`;
  const expr = `1+(${depth.toFixed(5)})*min(${inRamp},${outRamp})`;
  return `volume='${expr}':eval=frame`;
}

/** Build the FFmpeg argument vector for an SFX mix or a stem. Pure function (no spawn).
 *  parts: 'mix' (base + cues, limiter + optional loudnorm), 'sfx' (cues only stem),
 *  'base' (base only with ducking envelope, no loudnorm). */
export function buildSfxFfmpegArgs({ baseAudio = null, cues = [], out, duration = 0, sampleRate = DEFAULT_SAMPLE_RATE,
  loudnessTarget = null, parts = 'mix' }) {
  if (!out) throw new Error('sfx: out path is required');
  if (!['mix', 'sfx', 'base'].includes(parts)) throw new Error('sfx: parts must be mix, sfx or base');
  const dur = Number(duration);
  if (!Number.isFinite(dur) || dur <= 0) throw new Error('sfx: duration must be > 0');
  const wantBase = parts !== 'sfx' && Boolean(baseAudio);
  const wantCues = parts !== 'base';
  if (parts === 'mix' && !cues.length) throw new Error('sfx: at least one cue is required');
  if (parts === 'sfx' && !cues.length) throw new Error('sfx: at least one cue is required');
  if (parts === 'base' && !baseAudio) throw new Error('sfx: baseAudio is required for the base stem');
  const args = ['-hide_banner', '-loglevel', 'error', '-y'];
  if (wantBase) args.push('-i', baseAudio);
  const inputIndex = wantBase ? 1 : 0;
  if (wantCues) for (const c of cues) args.push('-i', c.file);
  const fmt = `aformat=sample_rates=${sampleRate}:channel_layouts=stereo`;
  const filters = [];
  const labels = [];
  if (wantBase) {
    // Smooth ducking envelopes on the base only (never on the SFX). One chained
    // volume filter per ducking cue: attack ramp -> hold -> release ramp.
    const ducks = cues.filter(c => Number(c.duckDb) < 0).map(c => ',' + duckEnvelopeFilter(c, dur)).join('');
    filters.push(`[0:a]${fmt},atrim=0:${dur},asetpts=PTS-STARTPTS${ducks}[base]`);
    labels.push('[base]');
  }
  if (wantCues) cues.forEach((c, j) => {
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
  let outputLabel;
  if (parts === 'base') {
    outputLabel = 'base';
  } else if (parts === 'sfx') {
    // SFX-only stem: un-normalised sum + limiter, no loudnorm (remix-friendly).
    filters.push(`${labels.join('')}amix=inputs=${labels.length}:normalize=0:duration=longest:dropout_transition=0,alimiter=limit=0.95:level=false,atrim=0:${dur},asetpts=PTS-STARTPTS[stem]`);
    outputLabel = 'stem';
  } else {
    const hasLoudness = loudnessTarget !== null && loudnessTarget !== undefined && loudnessTarget !== '' && Number.isFinite(Number(loudnessTarget));
    const loud = hasLoudness ? `,loudnorm=I=${Number(loudnessTarget)}:TP=-1.5:LRA=11,aresample=${sampleRate}` : '';
    filters.push(`${labels.join('')}amix=inputs=${labels.length}:normalize=0:duration=longest:dropout_transition=0,alimiter=limit=0.95:level=false${loud},atrim=0:${dur},asetpts=PTS-STARTPTS[mix]`);
    outputLabel = 'mix';
  }
  args.push('-filter_complex', filters.join(';'), '-map', `[${outputLabel}]`, '-c:a', 'pcm_s16le', '-ar', String(sampleRate), '-ac', '2', '-t', String(dur), out);
  return args;
}

function runFfmpegArgs(ffmpeg, args, label) {
  const r = spawnSync(ffmpeg, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${label} failed: ` + String(r.stderr || r.error || '').slice(0, 300));
}

/** Mix cues (and optional base audio) into `out` using FFmpeg.
 *  `stems: true` (or `stemDir`) also writes the sfx-only and base-ducked stems. */
export function mixSfx({ baseAudio = null, cues = [], out, duration = 0, ffmpeg = process.env.HYPERFRAMES_FFMPEG_PATH || 'ffmpeg',
  sampleRate = DEFAULT_SAMPLE_RATE, loudnessTarget = null, stems = false, stemDir = null }) {
  runFfmpegArgs(ffmpeg, buildSfxFfmpegArgs({ baseAudio, cues, out, duration, sampleRate, loudnessTarget }), 'sfx mix');
  const hasLoudness = loudnessTarget !== null && loudnessTarget !== undefined && loudnessTarget !== '' && Number.isFinite(Number(loudnessTarget));
  const result = { out, cueCount: cues.length, duration: Number(duration), base: baseAudio || null,
    loudnessTarget: hasLoudness ? Number(loudnessTarget) : null };
  if (stems || stemDir) {
    const dir = path.resolve(stemDir || path.join(path.dirname(path.resolve(out)), path.basename(out, path.extname(out)) + '-stems'));
    mkdirSync(dir, { recursive: true });
    const sfxOnly = path.join(dir, 'sfx-only.wav');
    runFfmpegArgs(ffmpeg, buildSfxFfmpegArgs({ cues, out: sfxOnly, duration, sampleRate, parts: 'sfx' }), 'sfx stem');
    let baseDucked = null;
    if (baseAudio) {
      baseDucked = path.join(dir, 'base-ducked.wav');
      runFfmpegArgs(ffmpeg, buildSfxFfmpegArgs({ baseAudio, cues, out: baseDucked, duration, sampleRate, parts: 'base' }), 'base stem');
    }
    result.stems = { dir, sfx: sfxOnly, base: baseDucked };
  }
  return result;
}

async function main() {
  const a = process.argv.slice(2), value = n => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : undefined; };
  if (!a.length || a.includes('--help')) {
    console.log('Usage: node pro-sfx.mjs --cues <cues.json> --out <mixed.wav> [--base <audio>] [--duration seconds] [--loudness LUFS] [--stem-dir dir] [--ffmpeg path]');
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
    stemDir: value('--stem-dir') ? path.resolve(value('--stem-dir')) : null,
    ffmpeg: value('--ffmpeg') || process.env.HYPERFRAMES_FFMPEG_PATH || 'ffmpeg' });
  console.log(JSON.stringify({ schema: SFX_CUE_SCHEMA, ...result }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch(error => { console.error('PRO_SFX_ERROR: ' + error.message); process.exitCode = 1; });
}
