#!/usr/bin/env node
/** Stable Audio 3 local SFX generation for OpenMotion Pro.
 *
 * Uses the official Stability AI TFLite runtime (optimized/tflite) so short sound
 * effects can be generated on CPU on Windows, Linux and macOS. The model weights are
 * NOT bundled: the user installs the official backend and weights separately under the
 * Stability AI Community License. This module only launches that backend, trims/normalises
 * the resulting WAV to 48 kHz stereo with FFmpeg and records reproducible metadata.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SFX_AI_SCHEMA = 'openmotion.sfx-ai.v1';
export const SFX_AI_PACK_SCHEMA = 'openmotion.sfx-ai-pack.v1';
export const SFX_AI_STATUS_SCHEMA = 'openmotion.sfx-ai-status.v1';
export const SFX_AI_PROVIDER = 'stable-audio-3';
export const SFX_AI_MODEL = 'small-sfx';
export const SFX_AI_TFLITE_DIT = 'sm-sfx';
export const SFX_AI_WEIGHTS_REPO = 'stabilityai/stable-audio-3-optimized';
export const SFX_AI_SAMPLE_RATE = 48000;
export const SFX_AI_DEFAULT_DURATION = 4;
export const SFX_AI_MIN_DURATION = 0.75;
export const SFX_AI_MAX_DURATION = 120;
export const SFX_AI_DEFAULT_STEPS = 8;
export const SFX_AI_DEFAULT_PEAK = 0.89;
export const SFX_AI_CACHE_DIR = path.join(os.tmpdir(), 'openmotion-sfx-ai');

export const SFX_AI_LICENSE = Object.freeze({
  weights: 'Stability AI Community License',
  url: 'https://stability.ai/license',
  attribution: 'Powered by Stability AI',
  note: 'Model weights are not distributed with OpenMotion. Commercial use requires registration with Stability AI; the free community licence is limited to organisations under USD 1M annual revenue. See the licence for full terms.',
});

export const SFX_AI_SETUP = Object.freeze({
  repo: 'https://github.com/Stability-AI/stable-audio-3',
  steps: [
    'git clone https://github.com/Stability-AI/stable-audio-3.git',
    'Windows: cd stable-audio-3\\optimized\\tflite && install.bat --download sm-sfx',
    'Linux/macOS: cd stable-audio-3/optimized/tflite && ./install.sh --download sm-sfx',
    'Set OPENMOTION_SA3_HOME to the stable-audio-3 checkout (the optimized/tflite TFLite backend), then call openmotion_pro_generate_sfx.',
  ],
  env: { OPENMOTION_SA3_HOME: 'path to the stable-audio-3 checkout', OPENMOTION_SA3_CLI: 'optional direct path to sa3_tflite.py or a wrapper', OPENMOTION_SA3_PYTHON: 'optional Python interpreter override' },
  modelFiles: ['models/tflite/sa3-sm-sfx/dit_w8a8.tflite', 'models/tflite/t5gemma/encoder_fp16.tflite', 'models/tflite/same-s/dec_w8a8.tflite'],
  firstRun: 'The official TFLite runtime downloads missing weight files from Hugging Face on first use.',
});

/** Prompt templates that have been exercised with the local Small-SFX TFLite backend. */
export const SFX_AI_EXAMPLES = Object.freeze([
  { name: 'sword-swing', category: 'fx', prompt: 'A heavy broadsword swing with a bright metallic whoosh and a short airy tail, close perspective, dry, single one-shot, cinematic sound effect, no music', suggested: { duration: 3, seed: 11, steps: 8, cfg: 1.0 } },
  { name: 'impact-boom', category: 'impact', prompt: 'A powerful cinematic low-frequency impact boom with a tight transient and a short sub bass tail, designed for an anime cut, single one-shot, no music', suggested: { duration: 3, seed: 12, steps: 8, cfg: 1.0 } },
  { name: 'glass-shatter', category: 'fx', prompt: 'A glass window shattering with sharp high-frequency shards and a quick natural decay, close microphone, single one-shot, no music', suggested: { duration: 3, seed: 13, steps: 8, cfg: 1.0 } },
  { name: 'fast-whoosh', category: 'whoosh', prompt: 'A fast hard whoosh passing left to right with a soft airy tail, designed for a beat transition, single one-shot, no music', suggested: { duration: 3, seed: 14, steps: 8, cfg: 1.0 } },
  { name: 'magic-sparkle', category: 'shimmer', prompt: 'A bright magic sparkle shimmer with crystalline twinkles, short clean tail, single one-shot, no music', suggested: { duration: 3, seed: 15, steps: 8, cfg: 1.0 } },
  { name: 'boot-stomp', category: 'percussion', prompt: 'A heavy leather boot stomping on wet concrete, close, dry, single hit, cinematic foley, no music', suggested: { duration: 3, seed: 16, steps: 8, cfg: 1.0 } },
]);

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number.isFinite(Number(v)) ? Number(v) : lo));
const round3 = v => Number(Number(v).toFixed(3));
const stripAnsi = s => String(s ?? '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '');

function setupHint() {
  return ' Install the official Stable Audio 3 TFLite runtime and set OPENMOTION_SA3_HOME (or OPENMOTION_SA3_CLI). See ' + SFX_AI_SETUP.repo + ' and the sfx-ai help topic.';
}

/** Locate the official TFLite backend from environment configuration. Never downloads weights itself. */
export function resolveStableAudio({ env = process.env, platform = process.platform } = {}) {
  if (env.OPENMOTION_SA3_CLI) {
    const cli = path.resolve(env.OPENMOTION_SA3_CLI);
    if (!existsSync(cli)) throw new Error('Stable Audio 3 CLI does not exist: ' + cli + '.' + setupHint());
    if (/\.py$/i.test(cli)) {
      const python = env.OPENMOTION_SA3_PYTHON || 'python';
      return { backend: 'sa3-tflite', command: python, prefixArgs: [cli], shell: false, script: cli, python, home: null, modelsReady: null };
    }
    return { backend: 'sa3-tflite', command: cli, prefixArgs: [], shell: /\.(bat|cmd)$/i.test(cli), script: null, python: null, home: null, modelsReady: null };
  }
  const home = env.OPENMOTION_SA3_HOME || env.STABLE_AUDIO_HOME;
  if (!home) throw new Error('Stable Audio 3 backend is not configured.' + setupHint());
  const root = path.resolve(home);
  const tfl = path.join(root, 'optimized', 'tflite');
  const win = platform === 'win32';
  const python = env.OPENMOTION_SA3_PYTHON || path.join(tfl, '.venv', win ? 'Scripts' : 'bin', win ? 'python.exe' : 'python');
  const script = path.join(tfl, 'scripts', 'sa3_tflite.py');
  if (!existsSync(script)) throw new Error('Stable Audio 3 TFLite script not found: ' + script + '.' + setupHint());
  if (!existsSync(python)) throw new Error('Stable Audio 3 Python environment not found at ' + python + '. Run install.bat/install.sh in optimized/tflite first.' + setupHint());
  const modelFiles = {
    transformer: path.join(tfl, 'models', 'tflite', 'sa3-sm-sfx', 'dit_w8a8.tflite'),
    textEncoder: path.join(tfl, 'models', 'tflite', 't5gemma', 'encoder_fp16.tflite'),
    decoder: path.join(tfl, 'models', 'tflite', 'same-s', 'dec_w8a8.tflite'),
  };
  return { backend: 'sa3-tflite', command: python, prefixArgs: [script], shell: false, script, python, home: root, modelFiles, modelsReady: Object.values(modelFiles).every(p => existsSync(p)) };
}

/** Backend availability and licence summary; does not download or load the model. */
export function stableAudioStatus({ env = process.env, platform = process.platform } = {}) {
  try {
    const r = resolveStableAudio({ env, platform });
    return { schema: SFX_AI_STATUS_SCHEMA, provider: SFX_AI_PROVIDER, model: SFX_AI_MODEL, available: true, backend: r.backend,
      home: r.home, python: r.python, script: r.script, modelsReady: r.modelsReady, weightsRepo: SFX_AI_WEIGHTS_REPO,
      setup: SFX_AI_SETUP, license: SFX_AI_LICENSE, attribution: SFX_AI_LICENSE.attribution };
  } catch (error) {
    return { schema: SFX_AI_STATUS_SCHEMA, provider: SFX_AI_PROVIDER, model: SFX_AI_MODEL, available: false, error: String(error?.message || error),
      setup: SFX_AI_SETUP, license: SFX_AI_LICENSE, attribution: SFX_AI_LICENSE.attribution };
  }
}

/** Validate and build the official TFLite CLI argument vector. */
export function buildStableAudioArgs({ prompt, duration = SFX_AI_DEFAULT_DURATION, seed = 1, steps = SFX_AI_DEFAULT_STEPS, cfg = 1,
  negativePrompt = '', threads = 8, out } = {}) {
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('prompt is required');
  if (!out) throw new Error('out path is required for Stable Audio 3 generation');
  const dur = Number(duration), st = Math.round(Number(steps)), sd = Math.round(Number(seed)), th = Math.round(Number(threads)), cf = Number(cfg);
  if (!(Number.isFinite(dur) && dur >= SFX_AI_MIN_DURATION && dur <= SFX_AI_MAX_DURATION)) throw new Error(`duration must be in ${SFX_AI_MIN_DURATION}..${SFX_AI_MAX_DURATION} s`);
  if (!(Number.isInteger(st) && st >= 1 && st <= 50)) throw new Error('steps must be an integer 1..50');
  if (!(Number.isInteger(sd) && sd >= 0 && sd <= 2147483647)) throw new Error('seed must be an integer 0..2147483647');
  if (!(Number.isInteger(th) && th >= 1 && th <= 128)) throw new Error('threads must be an integer 1..128');
  if (!(Number.isFinite(cf) && cf >= 0.1 && cf <= 10)) throw new Error('cfg must be in 0.1..10');
  const args = ['--prompt', prompt.trim(), '--dit', SFX_AI_TFLITE_DIT, '--decoder', 'same-s', '--seconds', String(dur), '--steps', String(st), '--seed', String(sd), '--threads', String(th), '--out', path.resolve(out)];
  if (cf !== 1 || (typeof negativePrompt === 'string' && negativePrompt.trim())) args.push('--cfg', String(cf));
  if (typeof negativePrompt === 'string' && negativePrompt.trim()) args.push('--negative-prompt', negativePrompt.trim());
  return args;
}

/** Deterministic, filesystem-safe file name for a generated clip. */
export function sfxAiSlug(prompt) {
  const s = String(prompt || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/g, '');
  return s || 'sfx';
}

export function sfxAiFileName({ prompt, duration = SFX_AI_DEFAULT_DURATION, seed = 1, steps = SFX_AI_DEFAULT_STEPS, cfg = 1, negativePrompt = '' } = {}) {
  const sig = JSON.stringify([String(prompt || ''), Number(duration), Math.round(Number(seed)), Math.round(Number(steps)), Number(cfg), String(negativePrompt || '')]);
  const hash = createHash('sha1').update(sig).digest('hex').slice(0, 8);
  return `${sfxAiSlug(prompt)}-${hash}-s${Math.round(Number(seed))}.wav`;
}

/** Parse a 16-bit PCM WAV (mono or stereo) from a Buffer. */
export function wavMetricsFromBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('not a RIFF/WAVE file');
  let offset = 12, fmt = null, dataStart = -1, dataSize = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4), size = buf.readUInt32LE(offset + 4), start = offset + 8;
    if (id === 'fmt ') fmt = { format: buf.readUInt16LE(start), channels: buf.readUInt16LE(start + 2), sampleRate: buf.readUInt32LE(start + 4), bits: buf.readUInt16LE(start + 14) };
    if (id === 'data') { dataStart = start; dataSize = Math.min(size, buf.length - start); break; }
    offset = start + size + (size & 1);
  }
  if (!fmt || dataStart < 0) throw new Error('WAV has no fmt/data chunk');
  if (fmt.format !== 1 || fmt.bits !== 16 || !fmt.channels || !fmt.sampleRate) throw new Error('WAV must be 16-bit PCM');
  const bytesPerFrame = fmt.channels * 2, frames = Math.floor(dataSize / bytesPerFrame), total = frames * fmt.channels;
  if (!frames) throw new Error('WAV has no audio frames');
  let peak = 0, sumSq = 0;
  for (let i = 0; i < total; i++) {
    const s = buf.readInt16LE(dataStart + i * 2) / 32768;
    const a = Math.abs(s); if (a > peak) peak = a; sumSq += s * s;
  }
  const winFrames = Math.max(1, Math.round(fmt.sampleRate * 0.05));
  let maxRms = -1, maxStart = 0;
  for (let start = 0; start < frames; start += winFrames) {
    const end = Math.min(frames, start + winFrames); let sum = 0, n = 0;
    for (let i = start; i < end; i++) for (let ch = 0; ch < fmt.channels; ch++) { const s = buf.readInt16LE(dataStart + (i * fmt.channels + ch) * 2) / 32768; sum += s * s; n++; }
    const r = Math.sqrt(sum / Math.max(1, n));
    if (r > maxRms) { maxRms = r; maxStart = start; }
  }
  const duration = frames / fmt.sampleRate;
  const center = maxStart + Math.min(winFrames, frames - maxStart) / 2;
  return { sampleRate: fmt.sampleRate, channels: fmt.channels, frames, duration: round3(duration), peak: round3(peak), rms: round3(Math.sqrt(sumSq / total)), syncAt: round3(clamp((center / fmt.sampleRate) / duration, 0, 1)) };
}

export function analyzeWavFile(file) {
  return wavMetricsFromBuffer(readFileSync(file));
}

function runProcess(command, args, { timeoutMs = 600000, label = 'command', shell = false } = {}) {
  const r = spawnSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs, windowsHide: true, shell });
  if (r.error) throw new Error(label + ' failed to start: ' + r.error.message);
  if (r.status !== 0) throw new Error(label + ' failed (' + r.status + '): ' + stripAnsi(String(r.stderr || r.stdout || '')).slice(-1800));
  return r;
}

function runFfmpeg(ffmpeg, args, label) {
  return runProcess(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { timeoutMs: 120000, label });
}

function trimFilter(trim) {
  const f = [];
  if (trim) {
    f.push('silenceremove=start_periods=1:start_silence=0.01:start_threshold=-45dB');
    f.push('areverse', 'silenceremove=start_periods=1:start_silence=0.02:start_threshold=-45dB', 'areverse');
  }
  f.push('afade=t=in:st=0:d=0.004', 'areverse', 'afade=t=in:st=0:d=0.02', 'areverse');
  return f.join(',');
}

/** Generate one realistic SFX with Stable Audio 3 Small-SFX through the official TFLite runtime. */
export function generateSfxAi({ prompt, out, duration = SFX_AI_DEFAULT_DURATION, seed = 1, steps = SFX_AI_DEFAULT_STEPS, cfg = 1, negativePrompt = '',
  threads = 8, timeoutMs = 600000, force = false, trim = true, peak = SFX_AI_DEFAULT_PEAK, ffmpeg = process.env.HYPERFRAMES_FFMPEG_PATH || 'ffmpeg', env = process.env, platform = process.platform } = {}) {
  if (!out) throw new Error('out path is required');
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('prompt is required');
  if (!(Number.isFinite(Number(peak)) && Number(peak) >= 0.1 && Number(peak) <= 0.99)) throw new Error('peak must be in 0.1..0.99');
  if (!(Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) >= 30000 && Number(timeoutMs) <= 3600000)) throw new Error('timeoutMs must be in 30000..3600000');
  const file = path.resolve(out), dir = path.dirname(file); mkdirSync(dir, { recursive: true });
  const sidecar = file + '.json';
  if (!force && existsSync(file)) {
    if (existsSync(sidecar)) { try { return { ...JSON.parse(readFileSync(sidecar, 'utf8')), cached: true }; } catch { /* fall through */ } }
    const metrics = analyzeWavFile(file);
    return { schema: SFX_AI_SCHEMA, provider: SFX_AI_PROVIDER, model: SFX_AI_MODEL, file, prompt: prompt.trim(), duration: metrics.duration, sampleRate: metrics.sampleRate, channels: metrics.channels, peak: metrics.peak, rms: metrics.rms, syncAt: metrics.syncAt, seed: Number(seed), cached: true, license: SFX_AI_LICENSE };
  }
  const resolved = resolveStableAudio({ env, platform });
  const raw = path.join(dir, `.sa3-raw-${process.pid}-${Date.now()}.wav`);
  const trimmed = path.join(dir, `.sa3-trim-${process.pid}-${Date.now()}.wav`);
  const started = Date.now();
  try {
    const args = [...resolved.prefixArgs, ...buildStableAudioArgs({ prompt, duration, seed, steps, cfg, negativePrompt, threads, out: raw })];
    const r = runProcess(resolved.command, args, { timeoutMs, label: 'Stable Audio 3', shell: resolved.shell });
    if (!existsSync(raw)) throw new Error('Stable Audio 3 did not write the expected WAV: ' + String(r.stderr || r.stdout || '').slice(-1200));
    const rawMetrics = analyzeWavFile(raw);
    runFfmpeg(ffmpeg, ['-i', raw, '-af', trimFilter(trim), '-ar', String(SFX_AI_SAMPLE_RATE), '-ac', '2', '-c:a', 'pcm_s16le', trimmed], 'FFmpeg SFX trim');
    const trimmedMetrics = analyzeWavFile(trimmed);
    if (!trimmedMetrics.frames) throw new Error('trim removed all audio; disable trim or use a longer/less quiet clip');
    const gain = clamp(Number(peak) / Math.max(trimmedMetrics.peak, 1e-6), 0.02, 20);
    runFfmpeg(ffmpeg, ['-i', trimmed, '-af', 'volume=' + gain.toFixed(6), '-ar', String(SFX_AI_SAMPLE_RATE), '-ac', '2', '-c:a', 'pcm_s16le', file], 'FFmpeg SFX normalise');
    const finalMetrics = analyzeWavFile(file);
    const meta = {
      schema: SFX_AI_SCHEMA, provider: SFX_AI_PROVIDER, model: SFX_AI_MODEL, backend: resolved.backend, weightsRepo: SFX_AI_WEIGHTS_REPO,
      file, prompt: prompt.trim(), negativePrompt: negativePrompt || null, requestedDuration: Number(duration), sourceDuration: rawMetrics.duration,
      duration: finalMetrics.duration, sampleRate: finalMetrics.sampleRate, channels: finalMetrics.channels, peak: finalMetrics.peak, rms: finalMetrics.rms,
      syncAt: finalMetrics.syncAt, seed: Math.round(Number(seed)), steps: Math.round(Number(steps)), cfg: Number(cfg), threads: Math.round(Number(threads)),
      trim: Boolean(trim), targetPeak: Number(peak), cached: false, elapsedMs: Date.now() - started, license: SFX_AI_LICENSE,
    };
    writeFileSync(sidecar, JSON.stringify(meta, null, 1));
    return meta;
  } finally {
    rmSync(raw, { force: true }); rmSync(trimmed, { force: true });
  }
}

/** Generate one file or a batch of seed variants. Batch output goes to outDir (with sa3-pack.json). */
export function generateSfxAiBatch({ prompt, out = null, outDir = null, variants = 1, duration = SFX_AI_DEFAULT_DURATION, seed = 1, steps = SFX_AI_DEFAULT_STEPS, cfg = 1,
  negativePrompt = '', threads = 8, timeoutMs = 600000, force = false, trim = true, peak = SFX_AI_DEFAULT_PEAK, ffmpeg, env = process.env, platform = process.platform } = {}) {
  if (!prompt || !String(prompt).trim()) throw new Error('prompt is required');
  const n = Math.round(Number(variants));
  if (!(Number.isInteger(n) && n >= 1 && n <= 8)) throw new Error('variants must be an integer 1..8');
  if (n > 1 && !outDir) throw new Error('outDir is required when variants > 1');
  if (n > 1 && out) throw new Error('use outDir, not out, when variants > 1');
  if (!out && !outDir) throw new Error('out or outDir is required');
  const base = { prompt, duration, steps, cfg, negativePrompt, threads, timeoutMs, force, trim, peak, ...(ffmpeg ? { ffmpeg } : {}), env, platform };
  if (n === 1) {
    const file = out ? path.resolve(out) : path.join(path.resolve(outDir), sfxAiFileName({ prompt, duration, seed, steps, cfg, negativePrompt }));
    return generateSfxAi({ ...base, seed, out: file });
  }
  const dir = path.resolve(outDir); mkdirSync(dir, { recursive: true });
  const files = [];
  for (let i = 0; i < n; i++) {
    const variantSeed = Math.round(Number(seed)) + i;
    const file = path.join(dir, sfxAiFileName({ prompt, duration, seed: variantSeed, steps, cfg, negativePrompt }));
    files.push(generateSfxAi({ ...base, seed: variantSeed, out: file }));
  }
  const pack = { schema: SFX_AI_PACK_SCHEMA, provider: SFX_AI_PROVIDER, model: SFX_AI_MODEL, dir, prompt: String(prompt).trim(), negativePrompt: negativePrompt || null,
    requestedDuration: Number(duration), steps: Math.round(Number(steps)), cfg: Number(cfg), variants: n, seed: Math.round(Number(seed)), files, license: SFX_AI_LICENSE };
  writeFileSync(path.join(dir, 'sa3-pack.json'), JSON.stringify(pack, null, 1));
  return pack;
}

/** Generate a ready pack from the exercised prompt templates (or a subset). */
export function generateSfxAiExamplePack({ outDir, exampleNames = null, variants = 1, duration = null, force = false, steps = null, cfg = null,
  negativePrompt = '', threads = 8, timeoutMs = 600000, trim = true, peak = SFX_AI_DEFAULT_PEAK, ffmpeg = undefined, env = process.env, platform = process.platform } = {}) {
  if (!outDir) throw new Error('outDir is required for an AI SFX pack');
  const n = Math.round(Number(variants));
  if (!(Number.isInteger(n) && n >= 1 && n <= 8)) throw new Error('variants must be an integer 1..8');
  const names = Array.isArray(exampleNames) && exampleNames.length ? exampleNames : SFX_AI_EXAMPLES.map(e => e.name);
  const chosen = names.map(name => {
    const ex = SFX_AI_EXAMPLES.find(e => e.name === name);
    if (!ex) throw new Error('unknown AI SFX example "' + name + '" (available: ' + SFX_AI_EXAMPLES.map(e => e.name).join(', ') + ')');
    return ex;
  });
  const dir = path.resolve(outDir); mkdirSync(dir, { recursive: true });
  const files = [];
  for (const ex of chosen) {
    for (let i = 0; i < n; i++) {
      const seed = ex.suggested.seed + i;
      const dur = duration !== null && duration !== undefined ? Number(duration) : ex.suggested.duration;
      const st = steps !== null && steps !== undefined ? Math.round(Number(steps)) : ex.suggested.steps;
      const cf = cfg !== null && cfg !== undefined ? Number(cfg) : ex.suggested.cfg;
      const file = path.join(dir, sfxAiFileName({ prompt: ex.prompt, duration: dur, seed, steps: st, cfg: cf, negativePrompt }));
      files.push(generateSfxAi({ ...(ffmpeg ? { ffmpeg } : {}), env, platform, prompt: ex.prompt, out: file, seed, duration: dur, steps: st, cfg: cf,
        negativePrompt, threads, timeoutMs, force, trim, peak }));
    }
  }
  const pack = { schema: SFX_AI_PACK_SCHEMA, provider: SFX_AI_PROVIDER, model: SFX_AI_MODEL, dir, count: files.length, examples: chosen.map(e => e.name),
    variants: n, seed: null, files, license: SFX_AI_LICENSE };
  writeFileSync(path.join(dir, 'sa3-pack.json'), JSON.stringify(pack, null, 1));
  return pack;
}

function main() {
  const a = process.argv.slice(2), value = n => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : undefined; };
  if (!a.length || a.includes('--help')) {
    console.log('Usage: node pro-sfx-ai.mjs --status');
    console.log('       node pro-sfx-ai.mjs --examples');
    console.log('       node pro-sfx-ai.mjs --prompt "..." --out file.wav [--duration 4] [--seed 1] [--steps 8] [--cfg 1] [--negative-prompt "..."] [--threads 8] [--no-trim] [--peak 0.89] [--force]');
    console.log('       node pro-sfx-ai.mjs --prompt "..." --out-dir dir [--variants 4] [--duration 4] [--seed 1] ...');
    console.log('       node pro-sfx-ai.mjs --pack-examples dir [--example-names sword-swing,impact-boom] [--variants 1] [--duration 3] [--force]');
    console.log('Backend: official Stable Audio 3 Small-SFX TFLite (custom code to install and weights under the Stability AI Community License).');
    console.log('Set OPENMOTION_SA3_HOME to the stable-audio-3 checkout. No model weights are bundled.');
    return;
  }
  if (a.includes('--status')) { console.log(JSON.stringify(stableAudioStatus(), null, 1)); return; }
  if (a.includes('--examples')) { console.log(JSON.stringify({ schema: SFX_AI_SCHEMA, provider: SFX_AI_PROVIDER, model: SFX_AI_MODEL, setup: SFX_AI_SETUP, license: SFX_AI_LICENSE, examples: SFX_AI_EXAMPLES }, null, 1)); return; }
  if (value('--pack-examples')) {
    const r = generateSfxAiExamplePack({ outDir: value('--pack-examples'), exampleNames: value('--example-names') ? value('--example-names').split(',').map(s => s.trim()).filter(Boolean) : null,
      variants: value('--variants') ? Number(value('--variants')) : 1, duration: value('--duration') ? Number(value('--duration')) : null,
      force: a.includes('--force'), steps: value('--steps') ? Number(value('--steps')) : null, cfg: value('--cfg') ? Number(value('--cfg')) : null,
      threads: value('--threads') ? Number(value('--threads')) : 8, timeoutMs: value('--timeout-ms') ? Number(value('--timeout-ms')) : 600000,
      trim: !a.includes('--no-trim'), peak: value('--peak') ? Number(value('--peak')) : SFX_AI_DEFAULT_PEAK });
    console.log(JSON.stringify(r, null, 1)); return;
  }
  if (!value('--prompt')) throw new Error('--prompt is required');
  const r = generateSfxAiBatch({ prompt: value('--prompt'), out: value('--out') || null, outDir: value('--out-dir') || null, variants: value('--variants') ? Number(value('--variants')) : 1,
    duration: value('--duration') ? Number(value('--duration')) : SFX_AI_DEFAULT_DURATION, seed: value('--seed') ? Number(value('--seed')) : 1,
    steps: value('--steps') ? Number(value('--steps')) : SFX_AI_DEFAULT_STEPS, cfg: value('--cfg') ? Number(value('--cfg')) : 1,
    negativePrompt: value('--negative-prompt') || '', threads: value('--threads') ? Number(value('--threads')) : 8,
    timeoutMs: value('--timeout-ms') ? Number(value('--timeout-ms')) : 600000, force: a.includes('--force'), trim: !a.includes('--no-trim'),
    peak: value('--peak') ? Number(value('--peak')) : SFX_AI_DEFAULT_PEAK });
  console.log(JSON.stringify(r, null, 1));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  try { main(); } catch (error) { console.error('PRO_SFX_AI_ERROR: ' + String(error?.message || error)); process.exitCode = 1; }
}
