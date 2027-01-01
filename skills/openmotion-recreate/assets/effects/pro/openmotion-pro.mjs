#!/usr/bin/env node
/** openmotion-pro.mjs РІР‚вЂќ one-command end-to-end ProCompositor pipeline.
 * audio analysis -> layer matting (optional) -> preset timeline -> WebGL2 render -> pro-QA -> self-heal -> audio mux.
 * CLI: node openmotion-pro.mjs --video <clip.mp4> [--audio <track>] --out <result.mp4> [--fps 30] [--width 1280]
 *        [--matting auto|none] [--max-heal 3] [--work-dir <dir>] [--model isnet-anime] [--upscale auto|off]
 *        [--timeline <montage-plan.json>] [--velocity-timeline <audio-timeline.json>] [--check-deps] [--dry-run] */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeAudio, analyzeAudio, buildAudioTimeline } from './pro-audio.mjs';
import { mixSfx, readSfxCues } from './pro-sfx.mjs';
import { auditFrames, selectPreflightTimes, analyzeVideoCadence, CADENCE_SCHEMA } from './pro-qa.mjs';
import { healPresetOverrides, renderWithSelfHealing } from './pro-healer.mjs';
import { preflightAudit } from './pro-preflight.mjs';
import { resolveTimelineAt, applyStyleToTimeline, PRO_STYLES, PRO_PRESETS, applyDofGate, DOF_MASK_ALPHA_MAX, DOF_MASK_BOUNDARY_MIN, EFFECT_FRAME_PRESETS } from './pro-presets.mjs';
import { retimeWithRife, rifeCacheSignature, defaultRifePaths, DEFAULT_DEDUP_THRESHOLD, DEFAULT_MAX_FLOW_MAE, RIFE_RAMP_PACING, SLOWMO_BYPASS_RELAX, SLOWMO_BYPASS_MAX_SPEED } from './rife-velocity.mjs';
import { upscaleVideo, upscaleCacheSignature, defaultUpscalerPaths, UPSCALE_MODEL, UPSCALE_SCALE } from './pro-upscale.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../../../..');
export const PRO_RUN_SCHEMA = 'openmotion.pro-run.v1';
const sha = value => createHash('sha1').update(String(value)).digest('hex').slice(0, 16);
const fileSig = file => (file && existsSync(file) ? `${path.resolve(file)}:${statSync(file).size}:${Math.floor(statSync(file).mtimeMs)}` : 'none');

/** HyperFrames refuses to render when its TEMP drive has < 1 GB free. Pick a safe TEMP:
 * keep the system temp when it has >= minFreeGB, otherwise use <workDir>/tmp for TEMP and TMP. */
export function resolveRenderTempDir(workDir, { minFreeGB = 5, tmpdirPath = tmpdir(), availableGB } = {}) {
  let freeGB = availableGB;
  if (freeGB === undefined) {
    try { const info = statfsSync(tmpdirPath); freeGB = (info.bavail * info.bsize) / 1024 ** 3; }
    catch { freeGB = Infinity; }
  }
  if (freeGB >= minFreeGB) return { tempDir: tmpdirPath, redirected: false, availableGB: Number(freeGB.toFixed(2)) };
  const tempDir = path.join(workDir, 'tmp');
  mkdirSync(tempDir, { recursive: true });
  return { tempDir, redirected: true, availableGB: Number(freeGB.toFixed(2)) };
}

/** Parse a trail shift "x,y" (uv units, -0.2..0.2). Returns [x,y] or null on invalid input. */
export function parseTrailShift(value) {
  if (value === null || value === undefined || value === '') return [0, 0];
  const parts = Array.isArray(value) ? value.map(Number) : String(value).split(/[,\s]+/).filter(Boolean).map(Number);
  if (parts.length !== 2 || parts.some(v => !Number.isFinite(v)) || parts.some(v => Math.abs(v) > 0.2)) return null;
  return [parts[0], parts[1]];
}

export function parseProArgs(argv) {
  const out = { video: null, audio: null, out: null, fps: 30, width: 1280, matting: 'auto', maxHeal: 3, workDir: null,
    model: null, python: null, rife: null, rifeModel: null, rifeTta: false, style: 'default', velocity: 'off', upscale: null, slowmoFactor: 0.3, motionBlur: 0, flowBlur: 0, flowTaps: 3, maxFlowMae: DEFAULT_MAX_FLOW_MAE, start: null, duration: null, preset: null, timeline: null, velocityTimeline: null, customBg: null, midTexture: null, rim: null, sfx: null, trail: 0, trailShift: null, trailGain: 0.65, sfxStems: false, cadence: true, checkDeps: false, dryRun: false, json: false, noCache: false, noDedupe: false, noLetterbox: false, losslessFrames: false, outCrf: 18, preflight: true };
  const map = { '--video': 'video', '--audio': 'audio', '--out': 'out', '--work-dir': 'workDir', '--model': 'model', '--python': 'python', '--rife': 'rife' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--check-deps') out.checkDeps = true;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--json') out.json = true;
    else if (a === '--no-preflight') out.preflight = false;
    else if (a === '--smooth-cadence') out.smoothCadence = true;
    else if (a === '--no-smooth-cadence') out.smoothCadence = false;
    else if (a === '--no-cache') out.noCache = true;
    else if (a === '--no-dedupe') out.noDedupe = true;
    else if (a === '--no-letterbox') out.noLetterbox = true;
    else if (a === '--lossless-frames') out.losslessFrames = true;
    else if (a === '--out-crf') out.outCrf = Number(argv[++i]);
    else if (a === '--fps') out.fps = Number(argv[++i]);
    else if (a === '--width') out.width = Number(argv[++i]);
    else if (a === '--max-heal') out.maxHeal = Number(argv[++i]);
    else if (a === '--matting') out.matting = argv[++i];
    else if (a === '--style') out.style = argv[++i];
    else if (a === '--velocity') out.velocity = argv[++i];
    else if (a === '--upscale') out.upscale = argv[++i];
    else if (a === '--slowmo-factor') out.slowmoFactor = Number(argv[++i]);
    else if (a === '--max-flow-mae') out.maxFlowMae = Number(argv[++i]);
    else if (a === '--start') out.start = Number(argv[++i]);
    else if (a === '--duration') out.duration = Number(argv[++i]);
    else if (a === '--preset') out.preset = argv[++i];
    else if (a === '--timeline') out.timeline = argv[++i];
    else if (a === '--velocity-timeline') out.velocityTimeline = argv[++i];
    else if (a === '--custom-bg') out.customBg = argv[++i];
    else if (a === '--mid-texture') out.midTexture = argv[++i];
    else if (a === '--rim') out.rim = Number(argv[++i]);
    else if (a === '--hud') out.hud = argv[++i];
    else if (a === '--material-grade') out.materialGrade = argv[++i];
    else if (a === '--sfx') out.sfx = argv[++i];
    else if (a === '--sfx-stems') out.sfxStems = true;
    else if (a === '--no-cadence') out.cadence = false;
    else if (a === '--trail') out.trail = Number(argv[++i]);
    else if (a === '--trail-shift') out.trailShift = argv[++i];
    else if (a === '--trail-gain') out.trailGain = Number(argv[++i]);
    else if (a === '--motion-blur') out.motionBlur = Number(argv[++i]);
    else if (a === '--flow-blur') out.flowBlur = Number(argv[++i]);
    else if (a === '--flow-taps') out.flowTaps = Number(argv[++i]);
    else if (a === '--rife-model') out.rifeModel = argv[++i];
    else if (a === '--rife-tta') out.rifeTta = true;
    else if (map[a]) out[map[a]] = argv[++i];
    else if (a.startsWith('--')) throw new Error('Unknown flag: ' + a);
  }
  if (!['auto', 'none'].includes(out.matting)) throw new Error('--matting must be auto or none');
  if (!PRO_STYLES.includes(out.style)) throw new Error('--style must be one of ' + PRO_STYLES.join('|'));
  if (!['auto', 'off'].includes(out.velocity)) throw new Error('--velocity must be auto or off');
  if (out.upscale !== null && !['auto', 'off'].includes(out.upscale)) throw new Error('--upscale must be auto or off');
  if (!(out.slowmoFactor > 0.05 && out.slowmoFactor <= 1)) throw new Error('--slowmo-factor must be in (0.05, 1]');
  if (!(out.maxFlowMae > 0 && out.maxFlowMae <= 1)) throw new Error('--max-flow-mae must be in (0, 1]');
  if (out.start !== null && (!Number.isFinite(out.start) || out.start < 0)) throw new Error('--start must be >= 0');
  if (out.duration !== null && (!Number.isFinite(out.duration) || out.duration <= 0)) throw new Error('--duration must be > 0');
  if (out.preset !== null && !Object.prototype.hasOwnProperty.call(PRO_PRESETS, out.preset)) throw new Error('--preset must be one of ' + Object.keys(PRO_PRESETS).join('|'));
  if (out.rim !== null && (!Number.isFinite(out.rim) || out.rim < 0)) throw new Error('--rim must be >= 0');
  if (!(Number.isFinite(out.trail) && out.trail >= 0 && out.trail <= 0.95)) throw new Error('--trail must be in 0..0.95');
  if (out.trailShift !== null && parseTrailShift(out.trailShift) === null) throw new Error('--trail-shift must be "x,y" with values in -0.2..0.2');
  if (!(Number.isFinite(out.trailGain) && out.trailGain >= 0 && out.trailGain <= 1)) throw new Error('--trail-gain must be in 0..1');
  if (!(Number.isFinite(out.flowBlur) && out.flowBlur >= 0 && out.flowBlur <= 1)) throw new Error('--flow-blur must be in 0..1');
  if (!(Number.isInteger(out.flowTaps) && out.flowTaps >= 2 && out.flowTaps <= 9)) throw new Error('--flow-taps must be an integer 2..9');
  if (!Number.isFinite(out.fps) || out.fps <= 0) throw new Error('--fps must be a positive number');
  if (!Number.isFinite(out.width) || out.width < 64) throw new Error('--width must be >= 64');
    if (!Number.isInteger(out.maxHeal) || out.maxHeal < 1 || out.maxHeal > 10) throw new Error('--max-heal must be an integer 1..10');
    if (!Number.isFinite(out.outCrf) || out.outCrf < 1 || out.outCrf > 51) throw new Error('--out-crf must be in 1..51');
  return out;
}

/** Stage 18: auto SR for authored "sharp" styles, sub-1080p sources or compressed sources.
 * bitrate heuristic: under 0.09 bit per pixel per frame (~2.5 Mbps for 720p30). */
export function shouldAutoUpscale({ style = 'default', sourceWidth = 0, sourceHeight = 0, bitrate = 0, fps = 30 } = {}) {
  if (['remaster', 'epic', 'action'].includes(style)) return true;
  if (sourceWidth > 0 && sourceHeight > 0 && Math.min(sourceWidth, sourceHeight) < 1024) return true;
  if (bitrate > 0 && sourceWidth > 0 && sourceHeight > 0 && fps > 0 && bitrate / (sourceWidth * sourceHeight * fps) < 0.09) return true;
  return false;
}

export function buildRunConfig(args) {
  if (!args.video || !args.out) throw new Error('--video and --out are required');
  const out = path.resolve(args.out), video = path.resolve(args.video), audio = args.audio ? path.resolve(args.audio) : null;
  const workDir = args.workDir ? path.resolve(args.workDir) : path.join(path.dirname(out), path.basename(out).replace(/\.mp4$/i, '') + '.work');
  return { schema: PRO_RUN_SCHEMA, video, audio, out, workDir, fps: args.fps ?? 30, width: args.width ?? 1280,
    matting: args.matting ?? 'auto', maxHeal: args.maxHeal ?? 3, model: args.model || 'auto', style: args.style || 'default',
    velocity: args.velocity || 'off', upscale: args.style === 'remaster' ? 'auto' : (args.upscale ?? 'off'), upscaleAuto: args.upscale == null, slowmoFactor: args.slowmoFactor ?? 0.3, motionBlur: Math.max(0, Math.min(0.8, Number(args.motionBlur) || 0)), flowBlur: Math.max(0, Math.min(1, Number(args.flowBlur) || 0)), flowTaps: Math.max(2, Math.min(9, Math.round(Number(args.flowTaps) || 3))), maxFlowMae: args.maxFlowMae ?? DEFAULT_MAX_FLOW_MAE,
    start: args.start ?? null, duration: args.duration ?? null, preset: args.preset ?? null,
    timeline: args.timeline ? path.resolve(args.timeline) : null, velocityTimeline: args.velocityTimeline ? path.resolve(args.velocityTimeline) : null,
    customBg: args.customBg ? path.resolve(args.customBg) : null, midTexture: args.midTexture ? path.resolve(args.midTexture) : null, rim: args.rim ?? null, hud: args.hud ? path.resolve(args.hud) : null,
    materialGrade: args.materialGrade ? path.resolve(args.materialGrade) : null, sfx: args.sfx ? path.resolve(args.sfx) : null,
    trail: Math.max(0, Math.min(0.95, Number(args.trail) || 0)), trailShift: parseTrailShift(args.trailShift) ?? [0, 0],
    trailGain: Math.max(0, Math.min(1, args.trailGain ?? 0.65)),
    rifeModel: args.rifeModel || null, rifeTta: Boolean(args.rifeTta),
    sfxStems: Boolean(args.sfxStems), cadence: args.cadence !== false,
    dryRun: Boolean(args.dryRun), noCache: Boolean(args.noCache), noDedupe: Boolean(args.noDedupe), noLetterbox: Boolean(args.noLetterbox), smoothCadence: args.smoothCadence !== false,
    losslessFrames: Boolean(args.losslessFrames), outCrf: args.outCrf ?? 18, preflight: args.preflight !== false };
}

/** Mask confidence is global for the clip. DOF is only allowed when the
 *  manifest proves both restrained coverage and crisp alpha boundaries. */
export function getMaskConfidence(layers) {
  const alphaMean = Number(layers?.alphaMean), boundaryConfidence = Number(layers?.boundaryConfidence);
  const measured = Boolean(layers) && Number.isFinite(alphaMean) && Number.isFinite(boundaryConfidence);
  return {
    alphaMean: measured ? alphaMean : null,
    boundaryConfidence: measured ? boundaryConfidence : null,
    clear: measured && alphaMean < DOF_MASK_ALPHA_MAX && boundaryConfidence >= DOF_MASK_BOUNDARY_MIN,
  };
}

/** FFmpeg gets a whitespace-free alias in the output directory; the caller
 *  atomically renames it to the exact requested --out afterwards. */
export function finalMuxTarget(out) {
  const absolute = path.resolve(out);
  const alias = /[\s"&()^!,;=]/.test(absolute)
    ? path.join(path.dirname(absolute), `.openmotion-mux-${sha(absolute).slice(0, 12)}.mp4`) : null;
  return { out: absolute, muxOut: alias || absolute, alias };
}

/** Content-addressed matting cache key. A retime changes bytes (and frame
 *  geometry), not reliably mtime/size, so stale alpha must never be reused. */
export function mattingCacheSignature(videoFile, { fps, width, matting = 'auto', model = 'auto' } = {}) {
  const contentHash = createHash('sha256').update(readFileSync(videoFile)).digest('hex');
  return sha([contentHash, fps, width, matting, model].join('|'));
}

/** Deterministic fallback timeline when the clip has no audio: 1.5 s slots cycling the four presets. */
export function buildDefaultTimeline(duration, { step = 1.5 } = {}) {
  const cycle = ['smoothFlow', 'hardImpact', 'neonAnime', 'parallax25D', 'vhsRetro', 'cyberpunkChromatic', 'softRomantic'];
  const timeline = []; let i = 0;
  for (let t = 0; t < duration - 0.01; t += step, i++) {
    const end = Math.min(duration, t + step), preset = cycle[i % cycle.length];
    timeline.push({ preset, start: Number(t.toFixed(3)), end: Number(end.toFixed(3)), peak: Number((preset === 'hardImpact' ? t + step * 0.45 : t).toFixed(3)),
      intensity: preset === 'hardImpact' ? 0.7 : 0.6, triggerBand: 'none' });
  }
  return { schema: 'openmotion.audio-timeline.v1', default: true, duration, bpm: 0, beats: [], onsets: { low: [], mid: [], high: [] }, sections: [], timeline };
}

/** Fill holes left after trimming an audio timeline to the video duration. */
function fillTimelineGaps(entries, duration) {
  const sorted = [...entries].sort((a, b) => a.start - b.start), out = [];
  let cursor = 0;
  const fill = (from, to) => { const slot = to - from; if (slot < 0.25) return;
    out.push({ preset: 'parallax25D', start: Number(from.toFixed(3)), end: Number(to.toFixed(3)), peak: Number(from.toFixed(3)), intensity: 0.5, triggerBand: 'none' }); };
  for (const entry of sorted) { if (entry.start > cursor + 0.25) fill(cursor, entry.start); out.push(entry); cursor = Math.max(cursor, entry.end); }
  if (cursor < duration - 0.25) fill(cursor, duration);
  return out;
}

function findPython(explicit) {
  for (const candidate of [explicit, process.env.OPENMOTION_PYTHON, 'python', 'python3'].filter(Boolean)) {
    if (spawnSync(candidate, ['-c', 'import cv2, numpy'], { encoding: 'utf8', windowsHide: true }).status === 0) return candidate;
  }
  throw new Error('No Python with numpy+opencv found. Install: python -m pip install "opencv-python-headless>=4.8" numpy, or pass --python / set OPENMOTION_PYTHON.');
}

export function checkDeps({ python, ffmpeg, ffprobe, rife } = {}) {
  const checks = [];
  const ff = ffmpeg || process.env.HYPERFRAMES_FFMPEG_PATH || 'ffmpeg';
  const r = spawnSync(ff, ['-version'], { encoding: 'utf8', windowsHide: true });
  checks.push({ name: 'ffmpeg', ok: r.status === 0, detail: r.status === 0 ? (r.stdout || '').split('\n')[0].trim().slice(0, 90) : 'not found on PATH',
    install: 'winget install Gyan.FFmpeg  |  choco install ffmpeg  |  sudo apt install ffmpeg  |  brew install ffmpeg' });
  const fp = ffprobe || process.env.HYPERFRAMES_FFPROBE_PATH || (ff !== 'ffmpeg' ? path.join(path.dirname(ff), path.basename(ff).replace(/ffmpeg/i, 'ffprobe')) : 'ffprobe');
  const pr = spawnSync(fp, ['-version'], { encoding: 'utf8', windowsHide: true });
  checks.push({ name: 'ffprobe', ok: pr.status === 0, detail: pr.status === 0 ? 'available' : fp + ' not found', install: 'ships with ffmpeg' });
  let py = null, pyDetail = 'not found';
  for (const candidate of [python, process.env.OPENMOTION_PYTHON, 'python', 'python3'].filter(Boolean)) {
    const t = spawnSync(candidate, ['--version'], { encoding: 'utf8', windowsHide: true });
    if (t.status === 0) { py = candidate; pyDetail = (t.stdout || t.stderr || '').trim(); break; }
  }
  checks.push({ name: 'python', ok: Boolean(py), detail: pyDetail, install: 'https://www.python.org/downloads/ (3.10+)  |  winget install Python.Python.3.12' });
  let cv2ok = false, cv2detail = 'python missing';
  if (py) { const t = spawnSync(py, ['-c', 'import cv2, numpy; print("cv2 " + cv2.__version__ + ", numpy " + numpy.__version__)'], { encoding: 'utf8', windowsHide: true });
    cv2ok = t.status === 0; cv2detail = cv2ok ? (t.stdout || '').trim() : ((t.stderr || '').split('\n')[0] || 'import failed'); }
  checks.push({ name: 'cv2', ok: cv2ok, detail: cv2detail, install: 'python -m pip install "opencv-python-headless>=4.8" numpy' });
  let rembgok = false, rembgdetail = 'python missing';
  if (py) { const t = spawnSync(py, ['-c', 'import importlib.util as u; print(bool(u.find_spec("rembg")))'], { encoding: 'utf8', windowsHide: true });
    rembgok = (t.stdout || '').trim() === 'True'; rembgdetail = rembgok ? 'rembg installed (first run downloads isnet-anime.onnx)' : 'not installed'; }
  checks.push({ name: 'rembg (isnet-anime)', ok: rembgok, detail: rembgdetail,
    install: 'python -m pip install "rembg[cpu]" onnxruntime pillow   РІвЂ вЂ™   then use --model isnet-anime (first call downloads ~176 MB into ~/.u2net)' });
  const rifeDefaults = defaultRifePaths();
  const rifeBin = rife || process.env.RIFE_BIN || rifeDefaults.exe;
  const rifeModel = process.env.RIFE_MODEL || rifeDefaults.model;
  let rifeok = false, rifeDetail = 'not found (optional: only for optical-flow slow motion)';
  if (rifeBin && existsSync(rifeBin)) { rifeok = true; rifeDetail = 'rife-ncnn-vulkan (Vulkan GPU) + model ' + path.basename(rifeModel); }
  else { const rt = spawnSync(rifeBin || 'rife-ncnn-vulkan', ['-h'], { encoding: 'utf8', windowsHide: true, timeout: 8000 });
    rifeok = rt.status === 0 || /rife/i.test((rt.stdout || '') + (rt.stderr || '')); if (rifeok) rifeDetail = 'rife-ncnn-vulkan on PATH'; }
  checks.push({ name: 'rife-ncnn-vulkan', ok: rifeok, detail: rifeDetail,
    install: 'download https://github.com/nihui/rife-ncnn-vulkan/releases (Windows zip), unzip and set RIFE_BIN=<path to rife-ncnn-vulkan.exe> / RIFE_MODEL=<model dir>; the v4.6 model is used for custom interpolation counts' });
  const srPaths = defaultUpscalerPaths();
  let srok = existsSync(srPaths.exe) && existsSync(path.join(srPaths.modelsDir, `${srPaths.model}-x2.param`));
  let srDetail = srok ? 'realesrgan-ncnn-vulkan (Vulkan GPU) + model ' + srPaths.model + ' x2' : 'not found (optional: only for --upscale auto / remaster)';
  if (!srok) {
    const st = spawnSync(srPaths.exe || 'realesrgan-ncnn-vulkan', ['-h'], { encoding: 'utf8', windowsHide: true, timeout: 8000 });
    srok = /realesrgan/i.test((st.stdout || '') + (st.stderr || ''));
    if (srok) srDetail = 'realesrgan-ncnn-vulkan on PATH';
  }
  checks.push({ name: 'realesrgan-ncnn-vulkan', ok: srok, detail: srDetail,
    install: 'download https://github.com/xinntao/Real-ESRGAN/releases (realesrgan-ncnn-vulkan-20220424-windows.zip), unzip to H:\\PROJECTS\\_tools\\realesrgan-ncnn-vulkan; models/realesr-animevideov3-x2.* ships in the archive. Override with REALESRGAN_HOME / REALESRGAN_BIN / REALESRGAN_MODEL_DIR' });
  const core = checks.filter(c => ['ffmpeg', 'python', 'cv2'].includes(c.name)).every(c => c.ok);
  return { ready: core, checks };
}

const HUD_SOURCE = [
  'function drawHud(t) {',
  '  if (!HUD || !HUD.enabled) return;',
  '  const c = hctx; c.clearRect(0, 0, W, H); const k = W / 1280;',
  "  const accent = HUD.theme === 'cyber' ? '#7DF9FF' : HUD.theme === 'minimal' ? '#E8E8E8' : '#FF4D00';",
  '  c.save(); c.strokeStyle = \'#F4F6F8\'; c.fillStyle = \'#F4F6F8\'; c.shadowColor = \'rgba(0,0,0,0.65)\'; c.shadowBlur = 3 * k; c.shadowOffsetY = 1 * k; c.lineWidth = Math.max(1, 1.3 * k);',
  '  const m = 48 * k, l = 38 * k;',
  '  for (const [x, y, dx, dy] of [[m, m, 1, 1], [W - m, m, -1, 1], [m, H - m, 1, -1], [W - m, H - m, -1, -1]]) { c.beginPath(); c.moveTo(x + dx * l, y); c.lineTo(x, y); c.lineTo(x, y + dy * l); c.stroke(); }',
  '  if (HUD.showCrosshair !== false) { c.strokeStyle = accent; const cx = W / 2, cy = H / 2; c.beginPath(); c.arc(cx, cy, 13 * k, 0, Math.PI * 2); c.stroke(); c.beginPath(); c.moveTo(cx - 22 * k, cy); c.lineTo(cx + 22 * k, cy); c.moveTo(cx, cy - 22 * k); c.lineTo(cx, cy + 22 * k); c.stroke(); }',
  '  const ff = Math.floor(t * FPS + 1e-6), sInt = Math.floor(ff / FPS), mm = String(Math.floor(sInt / 60)).padStart(2, \'0\'), ss = String(sInt % 60).padStart(2, \'0\'), cs = String(ff % FPS).padStart(2, \'0\');',
  "  c.font = '700 ' + Math.round(15 * k) + 'px monospace'; c.textAlign = 'left'; c.fillText('REC // ' + mm + ':' + ss + '.' + cs, m + 12 * k, m + 20 * k);",
  "  c.textAlign = 'right'; c.fillText('OM // SEQUENCE ' + String(ff + 1).padStart(4, '0'), W - m - 12 * k, m + 20 * k); c.textAlign = 'left';",
  "  c.globalAlpha = 0.7; c.font = '600 ' + Math.round(11 * k) + 'px monospace'; c.fillText('UHD 1280x720 / 30 FPS / ' + (HUD.theme || 'endfield').toUpperCase(), m + 12 * k, H - m - 12 * k);",
  '  const onsets = (AUDIO && AUDIO.onsets) || {}; let bx = W - m - 96 * k; const by = H - m - 16 * k;',
  '  for (const band of [\'low\', \'mid\', \'high\']) { const arr = (onsets[band] || []).filter(o => o.t <= t && t - o.t < 0.25); const last = arr[arr.length - 1]; const live = last ? Math.exp(-(t - last.t) * 14) : 0; c.globalAlpha = 0.9; c.fillStyle = accent; c.fillRect(bx, by - (10 + 46 * live) * k, 7 * k, (10 + 46 * live) * k); bx += 13 * k; }',
  '  const secs = (AUDIO && AUDIO.sections) || []; let ann = null; for (const sec of secs) if ((sec.type === \'drop\' || sec.type === \'buildup\') && t >= sec.start && t < sec.start + 1.4) { ann = sec; break; }',
  '  if (ann) { const q = Math.min(1, (t - ann.start) / 0.42), e = EASES.expoOut(q); const fade = ann.type === \'drop\' ? Math.max(0, 1 - (t - ann.start - 0.95) / 0.45) : Math.max(0, 1 - (t - ann.start - 0.85) / 0.5); c.globalAlpha = Math.min(1, q * 3) * Math.min(1, fade); const big = ann.type === \'drop\'; const px = m + 16 * k + (1 - e) * 90 * k; c.font = (big ? \'900 \' : \'700 \') + Math.round((big ? 38 : 24) * k) + \'px sans-serif\'; c.fillText(String(HUD.title || \'OPENMOTION\').toUpperCase(), px, big ? H * 0.19 : H * 0.14); c.globalAlpha *= 0.85; c.font = \'600 \' + Math.round(14 * k) + \'px monospace\'; c.fillText(String(HUD.subtitle || \'\'), px, (big ? H * 0.19 : H * 0.14) + 22 * k); c.globalAlpha = 1; }',
  '  c.restore();',
  '}',
];

export function buildSceneHtml({ timeline, overrides, fps, frames, width, height, duration, hasMatting, customBg = null, midTexture = null, rimIntensity = null, maskConfidence = null, noLetterbox = false, flowFrames = [], frameExt = 'jpg', hasDepth = false, customBgSeq = false, midSeq = false, hud = null, audioData = null, preflightFrameIndices = null, materialGrade = null, materialMask = null, materialMaskSeq = false, trail = null }) {
  const L = [];
  // Strong beats are read from the pre-style entry metadata (applyStyleToTimeline
  // keeps originalPreset/peak/intensity). Weak 0.39вЂ“0.47 hits stay completely still.
  const beatMap = new Map();
  for (const e of timeline ?? []) {
    const original = e.originalPreset ?? e.preset, peak = Number(e.peak), intensity = Number(e.intensity ?? 0);
    if (original !== 'hardImpact' || !Number.isFinite(peak) || intensity < 0.75) continue;
    const old = beatMap.get(peak);
    if (!old || intensity > old.intensity) beatMap.set(peak, { t: peak, intensity });
  }
  const strongBeats = [...beatMap.values()].sort((a, b) => a.t - b.t);
  L.push('<!doctype html>', '<html lang="en"><head><meta charset="UTF-8"><title>OpenMotion Pro scene</title>',
    '<style>html,body{margin:0;width:' + width + 'px;height:' + height + 'px;overflow:hidden;background:#000}#stage{position:absolute;inset:0;width:' + width + 'px;height:' + height + 'px}canvas{width:' + width + 'px;height:' + height + 'px;display:block}</style>',
    '</head><body>', '<div id="stage" data-composition-id="main" data-start="0" data-duration="' + duration + '" data-width="' + width + '" data-height="' + height + '" data-fps="' + fps + '">',
    '  <canvas id="gl" width="' + width + '" height="' + height + '"></canvas>', '</div>',
    '<script src="pro/gsap.min.js"></script>', '<script type="module">',
    "import { ProCompositor } from './pro/pro-compositor.mjs';",
    "import { clamp01, EASES } from './pro/pro-math.mjs';",
    "import { PRO_PRESETS, resolveTimelineAt, applyDofGate } from './pro/pro-presets.mjs';",
    'const TIMELINE = ' + JSON.stringify(timeline) + ';',
    'const OVERRIDES = ' + JSON.stringify(overrides || {}) + ';',
    'const HAS_MATTING = ' + (hasMatting ? 'true' : 'false') + ';',
    'const MASK_CONFIDENCE = ' + JSON.stringify(maskConfidence) + ';',
    'const NO_LETTERBOX = ' + (noLetterbox ? 'true' : 'false') + ';',
    'const STRONG_BEATS = ' + JSON.stringify(strongBeats) + ';',
    'const FLOW_FRAMES = ' + JSON.stringify(flowFrames ?? []) + ';',
    'const FLOW = new Map(FLOW_FRAMES.map(x => [x.frame, x]));',
    'const FRAME_EXT = ' + JSON.stringify(frameExt) + ';',
    'const FPS = ' + fps + ', N = ' + frames + ', W = ' + width + ', H = ' + height + ';',
    'const CUSTOM_BG = ' + JSON.stringify(customBg) + ';',
    'const CUSTOM_BG_SEQ = ' + (customBgSeq ? 'true' : 'false') + ';',
    'const MASK_ONLY = HAS_MATTING && !CUSTOM_BG && !CUSTOM_BG_SEQ;',
    'const MID_TEX = ' + JSON.stringify(midTexture) + ';',
    'const RIM_INTENSITY = ' + JSON.stringify(rimIntensity) + ';',
    'const HAS_DEPTH = ' + (hasDepth ? 'true' : 'false') + ';',
    'const MID_SEQ = ' + (midSeq ? 'true' : 'false') + ';',
    'const HUD = ' + JSON.stringify(hud || { enabled: false }) + ';',
    'const AUDIO = ' + JSON.stringify(audioData || {}) + ';',
    'const TRAIL = ' + JSON.stringify(trail || null) + ';',
    'const MATERIAL_GRADE = ' + JSON.stringify(materialGrade || null) + ';',
    'const MATERIAL_MASK = ' + JSON.stringify(materialMask) + ';',
    'const MATERIAL_MASK_SEQ = ' + (materialMaskSeq ? 'true' : 'false') + ';',
    'const ALPHA_CRISP = ' + JSON.stringify(Number(materialGrade?.alphaCrisp ?? 0)) + ';',
    'const PREFLIGHT = ' + (preflightFrameIndices ? 'true' : 'false') + ';',
    'const PRELOAD_INDICES = ' + JSON.stringify(preflightFrameIndices ?? null) + ';',
    "const canvas = document.getElementById('gl');",
    'const load = src => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });',
    "const pad = i => String(i).padStart(4, '0');",
    'const FRAME_INDICES = PREFLIGHT ? PRELOAD_INDICES : Array.from({ length: N }, (_, i) => i);',
    'const PICK = Array.from({ length: N }, (_, i) => FRAME_INDICES.indexOf(i));',
    'const fgs = HAS_MATTING ? await Promise.all(FRAME_INDICES.map(i => load(\'fg/frame-\' + pad(i + 1) + \'.png\'))) : null;',
    'const bgs = HAS_MATTING && CUSTOM_BG ? await Promise.all(FRAME_INDICES.map(i => load(\'bg/frame-\' + pad(i + 1) + \'.jpg\'))) : null;',
    'const srcs = (!HAS_MATTING || !CUSTOM_BG) ? await Promise.all(FRAME_INDICES.map(i => load(\'frames/frame-\' + pad(i + 1) + \'.\' + FRAME_EXT))) : null;',
    'const customBgImg = CUSTOM_BG ? await load(CUSTOM_BG) : null;',
    'const customBgSeq = CUSTOM_BG_SEQ ? await Promise.all(FRAME_INDICES.map(i => load(\'customBgFrames/frame-\' + pad(i + 1) + \'.png\'))) : null;',
    'const materialMaskImg = MATERIAL_MASK ? await load(MATERIAL_MASK) : null;',
    'const materialMaskSeq = MATERIAL_MASK_SEQ ? await Promise.all(FRAME_INDICES.map(i => load(\'materialMaskFrames/frame-\' + pad(i + 1) + \'.png\'))) : null;',
    'const midImg = MID_TEX ? await load(MID_TEX) : null;',
    'const midSeq = MID_SEQ ? await Promise.all(FRAME_INDICES.map(i => load(\'midFrames/frame-\' + pad(i + 1) + \'.png\'))) : null;',
    'const depths = HAS_DEPTH ? await Promise.all(FRAME_INDICES.map(i => load(\'depth/frame-\' + pad(i + 1) + \'.png\'))) : null;',
    'const bg0 = customBgSeq ? customBgSeq[0] : customBgImg;',
    'const hudCanvas = document.createElement(\'canvas\'); hudCanvas.width = W; hudCanvas.height = H; const hctx = hudCanvas.getContext(\'2d\');',
    ...HUD_SOURCE,
    'const comp = new ProCompositor(canvas);',
    'if (materialMaskImg) comp.setMaterialMask(materialMaskImg);',
    'if (midImg) comp.setMidGround(midImg);',
    'if (HAS_MATTING) { const b = (CUSTOM_BG || CUSTOM_BG_SEQ) ? (bg0 ?? bgs[0]) : srcs[0]; comp.setTexture(0, b); comp.setTexture(1, b); comp.setForeground(fgs[0]); } else { comp.setTexture(0, bg0 ?? srcs[0]); comp.setTexture(1, bg0 ?? srcs[0]); }',
    'function renderAt(t) {',
    // HyperFrames passes frame times with limited (ms) precision: e.g. 4/30 arrives
    // as 0.133, where floor(t*30+1e-6) = 3 instead of 4. That repeated every third
    // frame and made smooth ramps/slow-mo visibly judder. Pick the nearest frame.
    '  const i = Math.min(N - 1, Math.max(0, Math.round(t * FPS)));',
    '  const fi = PICK[i] >= 0 ? PICK[i] : 0;',
    '  const flow = (!HAS_MATTING && !CUSTOM_BG) ? FLOW.get(i) : null;',
    '  const bgFrame = customBgSeq ? customBgSeq[fi % customBgSeq.length] : customBgImg;',
    '  if (midSeq) comp.setMidGround(midSeq[fi % midSeq.length]);',
    '  if (depths) comp.setDepth(depths[fi]);',
    '  if (materialMaskSeq) comp.setMaterialMask(materialMaskSeq[fi % materialMaskSeq.length]);',
    '  if (HAS_MATTING) { const b = (CUSTOM_BG || CUSTOM_BG_SEQ) ? (bgFrame ?? bgs[fi]) : srcs[fi]; comp.setTexture(0, b); comp.setTexture(1, b); comp.setForeground(fgs[fi]); } else if (flow) { comp.setTexture(0, srcs[flow.a]); comp.setTexture(1, srcs[flow.b]); } else { comp.setTexture(0, bgFrame ?? srcs[fi]); comp.setTexture(1, bgFrame ?? srcs[fi]); }',
    '  const seg = resolveTimelineAt(TIMELINE, t, { preset: (TIMELINE[TIMELINE.length - 1]?.preset ?? \'parallax25D\'), start: 0, end: 1e9, peak: 0, intensity: 0.5, triggerBand: \'none\' });',
    '  const preset = PRO_PRESETS[seg.preset] ? seg.preset : \'parallax25D\';',
    '  const p = clamp01((t - seg.start) / Math.max(0.05, seg.end - seg.start));',
    '  const presetOptions = PRO_PRESETS[preset].evaluate(p, { width: W, height: H, time: t, intensity: seg.intensity ?? 1, strongBeats: STRONG_BEATS }, OVERRIDES[preset] ?? {});',
    '  // Never force DOF for --matting auto: only presets that explicitly request it may use it,',
    '  // and only while the matte is trusted (alphaMean < 0.55 and crisp boundaries).',
    '  const o = applyDofGate(preset, presetOptions, { hasMatting: HAS_MATTING, ...(MASK_CONFIDENCE ?? {}) });',
    '  const k = seg.intensity ?? 1;',
    '  if (preset === \'hardImpact\') { o.shakeX *= k; o.shakeY *= k; o.rotate *= k; o.chroma *= k; o.distort *= k; }',
    '  if (NO_LETTERBOX) o.letterboxRatio = 0;',
    '  // Native background: never separate the matte from its original frame. The mask is',
    '  // control data only for rim/wrap/selective sharpen; all pixels move by camera together.',
    '  if (MASK_ONLY) { o.bgParallaxScale = 1; o.fgScale = 1; o.fgOffset = [0, 0]; }',
    '  if (flow) { o.zoom = (o.zoom ?? 1) * flow.zoomScale; o.shakeX = (o.shakeX ?? 0) + flow.swipeX; o.shakeY = (o.shakeY ?? 0) + flow.swipeY; o.radialBlur = flow.radialBlur; }',
    '  if (RIM_INTENSITY !== null) o.rimIntensity = RIM_INTENSITY; else if (HAS_MATTING) o.rimIntensity = Math.min(o.rimIntensity ?? 0.12, 0.12);',
    '  if (MATERIAL_GRADE) { const mg = MATERIAL_GRADE; o.materialAmount = mg.enabled === false ? 0 : (mg.amount ?? 1); o.materialHueCenter = mg.hueCenter ?? 0.08; o.materialHueWidth = mg.hueWidth ?? 0.05; o.materialSatMin = mg.satMin ?? 0.10; o.materialValMin = mg.valMin ?? 0.12; o.materialValMax = mg.valMax ?? 0.95; o.materialTargetHue = mg.targetHue ?? 0.42; o.materialTargetSat = mg.targetSat ?? 0.7; o.materialValueMul = mg.valueMul ?? 1.0; o.materialValueLift = mg.valueLift ?? 0.0; o.materialFlowHue = mg.flowHue ?? 0.04; o.materialFlowFreq = mg.flowFreq ?? 2.0; o.materialFlowSkew = mg.flowSkew ?? 0.5; o.materialFlowSpeed = mg.flowSpeed ?? 0.22; o.materialGlow = mg.glow ?? 0.3; o.materialStream = mg.stream ?? 0.0; o.materialMaskInvert = Boolean(mg.maskInvert); o.materialLiquid = mg.mode === "liquid"; o.materialRootStart = mg.rootStart ?? 0.12; o.materialRootEnd = mg.rootEnd ?? 0.42; }',
    '  if (ALPHA_CRISP > 0) o.alphaCrisp = ALPHA_CRISP;',
    '  if (depths) { if (o.depthStrength === undefined) o.depthStrength = 0.06; if (o.parallaxOffset === undefined) o.parallaxOffset = [-0.02, 0]; }',
    '  if (HUD && HUD.enabled) { drawHud(t); comp.setHudOverlay(hudCanvas); }',
    '  comp.render({ time: t, ...o, mix: HAS_MATTING ? 0 : (flow ? flow.mix : 1), maskOnly: MASK_ONLY, trail: Number(TRAIL && TRAIL.amount) || 0, trailShift: (TRAIL && TRAIL.shift) || [0, 0], trailGain: TRAIL && TRAIL.gain !== undefined ? Number(TRAIL.gain) : 0.65, frameStep: 1 / FPS });',
    '}',
    'window.__proRenderAt = renderAt;',
    'window.__timelines = window.__timelines || {};',
    'const tl = gsap.timeline({ paused: true });',
    'const state = { t: 0 };',
    'tl.to(state, { t: ' + duration + ', duration: ' + duration + ", ease: 'none', onUpdate: () => renderAt(state.t) }, 0);",
    "window.__timelines['main'] = tl;",
    'renderAt(0); tl.seek(0);', '</script></body></html>');
  return L.join('\n');
}

async function qaVideo({ workDir, video, timeline, fps, frames, hasMatting, width, height, python, ffmpeg, frameExt = 'jpg', flowFrames = [], cadence = true }) {
  const qaDir = path.join(workDir, 'qa');
  rmSync(qaDir, { recursive: true, force: true }); mkdirSync(qaDir, { recursive: true });
  const duration = frames / fps;
  const count = Math.max(8, Math.min(16, Math.round(duration * 3)));
  // Flow windows intentionally blend/zoom/swipe neighboring shots; their
  // measured sharpness loss vs a single source frame is expected. Mark the
  // whole intentional window, not only its three radial-blur frames.
  const intentionalBlurFrames = new Set((flowFrames ?? []).map(f => f.frame));
  const effectExempt = [];
  const framesQa = [], maskPairs = [], refPairs = [];
  for (let i = 0; i < count; i++) {
    const t = Number((((i + 0.5) * duration) / count).toFixed(3)), file = `t${i}.rgba`;
    const r = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(t), '-i', video, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', path.join(qaDir, file)], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error('QA frame extract failed: ' + String(r.stderr).slice(0, 200));
    const seg = resolveTimelineAt(timeline, t), index = Math.min(frames - 1, Math.floor(t * fps));
    // invertImpact/monoImpact are intentional single-frame flashes: colour/sharpness
    // QA of that frame would grade the effect itself, so sample the surrounding look.
    if (EFFECT_FRAME_PRESETS.includes(seg.preset)) { effectExempt.push({ t, preset: seg.preset }); continue; }
    const entry = { file, t, preset: seg.preset, referenceFile: `ref${i}.rgba` };
    if (intentionalBlurFrames.has(index)) entry.sharpnessExempt = true;
    if (seg.preset === 'hardImpact' && Number.isFinite(seg.peak) && Math.abs(t - seg.peak) <= 0.08) entry.peak = true;
    if (hasMatting) { entry.mask = `mask${i}.rgba`; maskPairs.push([index + 1, path.join(workDir, 'matting', 'fg', `frame-${String(index + 1).padStart(4, '0')}.png`), path.join(qaDir, entry.mask)]); }
    const refSource = hasMatting
      ? path.join(workDir, 'matting', 'frames', `frame-${String(index + 1).padStart(4, '0')}.png`)
      : path.join(workDir, 'site', 'frames', `frame-${String(index + 1).padStart(4, '0')}.${frameExt}`);
    refPairs.push([refSource, path.join(qaDir, entry.referenceFile)]);
    framesQa.push(entry);
  }
  if (maskPairs.length || refPairs.length) {
    const code = "import sys, json, cv2\nd = json.loads(sys.argv[1])\nfor idx, src, dst in d.get('masks', []):\n    img = cv2.imread(src, cv2.IMREAD_UNCHANGED)\n    a = img[:, :, 3] if img.ndim == 3 and img.shape[2] == 4 else None\n    if a is None: raise SystemExit('fg png has no alpha: ' + src)\n    open(dst, 'wb').write(a.tobytes())\nfor src, dst in d.get('refs', []):\n    img = cv2.imread(src, cv2.IMREAD_COLOR)\n    if img is None: raise SystemExit('reference frame missing: ' + src)\n    open(dst, 'wb').write(cv2.cvtColor(img, cv2.COLOR_BGR2RGBA).tobytes())\n";
    const m = spawnSync(python, ['-c', code, JSON.stringify({ masks: maskPairs, refs: refPairs })], { encoding: 'utf8' });
    if (m.status !== 0) throw new Error('QA alpha mask extraction failed: ' + String(m.stderr).slice(0, 200));
  }
  writeFileSync(path.join(qaDir, 'index.json'), JSON.stringify({ width, height, frames: framesQa }));
  const report = await auditFrames(qaDir, []);
  if (effectExempt.length) report.effectExempt = effectExempt;
  if (cadence !== false) {
    try { report.cadence = analyzeVideoCadence(video, { ffmpeg, fps }); }
    catch (error) { report.cadence = { schema: CADENCE_SCHEMA, status: 'ERROR', error: String(error?.message ?? error) }; }
  }
  writeFileSync(path.join(qaDir, 'qa-report.json'), JSON.stringify(report, null, 1));
  return report;
}

export async function runPipeline(config) {
  const timingStart = Date.now(), timings = { stages: {} };
  for (const f of [config.video, config.audio].filter(Boolean)) if (!existsSync(f)) throw new Error('Input not found: ' + f);
  let { video } = config;
  const { out, workDir, fps, width, matting, maxHeal } = config;
  const ffmpeg = process.env.HYPERFRAMES_FFMPEG_PATH || 'ffmpeg';
  const ffprobe = process.env.HYPERFRAMES_FFPROBE_PATH || 'ffprobe';
  const python = findPython(config.python);
  const siteDir = path.join(workDir, 'site'), metaDir = path.join(siteDir, 'pro');
  mkdirSync(metaDir, { recursive: true });
  const renderTemp = resolveRenderTempDir(workDir);
  if (config.start !== null && config.start !== undefined || config.duration !== null && config.duration !== undefined) {
    const sliceDir = path.join(workDir, 'input'); mkdirSync(sliceDir, { recursive: true });
    const slicePath = path.join(sliceDir, 'slice-' + String(config.start ?? 0) + '-' + String(config.duration ?? 'end') + '.mp4');
    if (!existsSync(slicePath)) {
      const sliceArgs = ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(config.start ?? 0)];
      if (config.duration) sliceArgs.push('-t', String(config.duration));
      sliceArgs.push('-i', video, '-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', slicePath);
      const sr = spawnSync(ffmpeg, sliceArgs, { encoding: 'utf8' }); if (sr.status !== 0) throw new Error('clip slice failed: ' + String(sr.stderr).slice(0, 200));
    }
    video = slicePath;
  }
  for (const file of ['pro-math.mjs', 'pro-color.mjs', 'pro-compositor.mjs', 'pro-presets.mjs', 'pro-effects.mjs', 'pro-audio.mjs', 'pro-qa.mjs', 'pro-healer.mjs', 'pro-flow.mjs']) copyFileSync(path.join(HERE, file), path.join(metaDir, file));
  copyFileSync(path.join(REPO, 'node_modules/gsap/dist/gsap.min.js'), path.join(metaDir, 'gsap.min.js'));
  const cli = process.env.HYPERFRAMES_CLI || path.join(REPO, 'node_modules/hyperframes/bin/hyperframes.mjs');
  const probe = JSON.parse(spawnSync(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,bit_rate:format=duration,bit_rate', '-of', 'json', video], { encoding: 'utf8' }).stdout || '{}');
  const probeStream = probe.streams?.[0] ?? {};
  const sourceWidth = Number(probeStream.width || 0), sourceHeight = Number(probeStream.height || 0);
  const sourceBitrate = Number(probeStream.bit_rate || probe.format?.bit_rate || 0);
  const hasAudioInVideo = spawnSync(ffprobe, ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', video], { encoding: 'utf8' }).stdout.trim().length > 0;
  const audioSource = config.audio || (hasAudioInVideo ? video : null);
  const cacheFile = path.join(workDir, 'cache.json');
  let cache = existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, 'utf8')) : {};
  if (config.noCache || !cache || cache.cacheVersion !== 2) cache = { cacheVersion: 2 }; // schema v2: legacy records without mattingSig are invalidated automatically
  cache.cacheVersion = 2;
  // Stage 21: optional AI anime super-resolution on the unique source frames,
  // before RIFE sampling and before matting. A lossless 4:4:4 intermediate
  // keeps restored line art intact until the final delivery encode.
  let upscaleInfo = null, videoForUpscale = video, upscaleMs = 0;
  const upscaleWanted = config.upscale === 'auto' || (config.upscaleAuto === true && shouldAutoUpscale({ style: config.style || 'default', sourceWidth, sourceHeight, bitrate: sourceBitrate, fps }));
  const upscaleDecision = { wanted: upscaleWanted, auto: Boolean(config.upscaleAuto), requested: config.upscale || 'off', style: config.style || 'default', sourceWidth, sourceHeight, sourceBitrate, heuristic: shouldAutoUpscale({ style: config.style || 'default', sourceWidth, sourceHeight, bitrate: sourceBitrate, fps }) };
  if (!upscaleWanted && config.upscaleAuto) upscaleDecision.reason = (sourceWidth > 0 && Math.min(sourceWidth, sourceHeight) >= 1024 && ['remaster', 'epic', 'action'].indexOf(config.style || 'default') < 0) ? 'source >= 1080p and bitrate above low-bitrate heuristic' : 'auto disabled';
  if (upscaleWanted) {
    const upscaleClock = Date.now();
    const upscaleDir = path.join(workDir, 'upscale'), upscaleManifest = path.join(upscaleDir, 'upscale-manifest.json');
    const upscaleVideoPath = path.join(upscaleDir, 'upscaled.mp4');
    const upscaleSig = upscaleCacheSignature({ video: fileSig(video), fps, width,
      scale: UPSCALE_SCALE, model: UPSCALE_MODEL, dedupe: !config.noDedupe, dedupThreshold: DEFAULT_DEDUP_THRESHOLD });
    if (cache.upscaleSig === upscaleSig && existsSync(upscaleVideoPath) && existsSync(upscaleManifest)) upscaleInfo = JSON.parse(readFileSync(upscaleManifest, 'utf8'));
    else {
      rmSync(upscaleDir, { recursive: true, force: true });
      upscaleInfo = await upscaleVideo({ video, outDir: upscaleDir, fps, width, scale: UPSCALE_SCALE, model: UPSCALE_MODEL,
        dedupe: !config.noDedupe, dedupThreshold: DEFAULT_DEDUP_THRESHOLD, ffmpeg, log: msg => console.log(msg) });
      cache.upscaleSig = upscaleSig; writeFileSync(cacheFile, JSON.stringify(cache, null, 1));
    }
    videoForUpscale = upscaleVideoPath;
    upscaleMs = Date.now() - upscaleClock; timings.upscaleMs = upscaleMs;
  }
  timings.upscaleMs = upscaleMs;
  // An authored montage timeline is a fidelity-critical master too: keep the
  // RIFE intermediate lossless, like the Real-ESRGAN path.
  const losslessIntermediate = Boolean(upscaleInfo) || Boolean(config.timeline);
  let videoForLayers = videoForUpscale, velocityInfo = null, rifeStarted = 0;
  if ((config.velocity || 'off') === 'auto') {
    rifeStarted = Date.now();
    const tlFileEarly = path.join(workDir, 'audio-timeline.json');
    let vt;
    if (config.velocityTimeline) vt = JSON.parse(readFileSync(config.velocityTimeline, 'utf8'));
    else if (audioSource) {
      if (cache.velocityTimelineSig === fileSig(audioSource) && existsSync(tlFileEarly)) vt = JSON.parse(readFileSync(tlFileEarly, 'utf8'));
      else { vt = buildAudioTimeline(analyzeAudio(decodeAudio(audioSource, ffmpeg), 44100)); vt.audioSource = audioSource; vt.default = false; writeFileSync(tlFileEarly, JSON.stringify(vt, null, 1)); cache.velocityTimelineSig = fileSig(audioSource); }
    } else vt = buildDefaultTimeline(Number(probe?.format?.duration || 3));
    const rifePaths = defaultRifePaths();
    const rifeModelPath = config.rifeModel ? (path.isAbsolute(config.rifeModel) ? config.rifeModel : path.join(path.dirname(rifePaths.exe), config.rifeModel)) : rifePaths.model;
    const rifeSig = rifeCacheSignature({ video: fileSig(videoForUpscale), fps, width, slowmoFactor: config.slowmoFactor ?? 0.3, dedup: DEFAULT_DEDUP_THRESHOLD,
      rifeModel: rifeModelPath, rifeTta: Boolean(config.rifeTta), timebase: vt.timebase === 'source' ? 'source' : 'output',
      flowBlur: config.flowBlur ?? 0, flowTaps: config.flowTaps ?? 3,
      retimeImpl: 2, // v2: fixed rife-ncnn-vulkan pool mapping (M=N*factor) + source-time stretch
      slowmoBypassRelax: SLOWMO_BYPASS_RELAX, slowmoBypassMaxSpeed: SLOWMO_BYPASS_MAX_SPEED, motionBlur: config.motionBlur ?? 0,
      speedKeyframes: vt.speedKeyframes ?? null, normalizeSpeed: vt.normalizeSpeed !== false,
      dedupe: !config.noDedupe, minRampGap: 1.2, ...RIFE_RAMP_PACING, maxFlowMae: config.maxFlowMae ?? DEFAULT_MAX_FLOW_MAE, factor: 4, intermediateLossless: losslessIntermediate,
      preserveOutsideRamps: Boolean(vt.preserveOutsideRamps), smoothCadence: Boolean(config.smoothCadence),
      peaks: (vt.timeline || []).map(e => e.preset + ':' + e.peak).join(',') });
    const rifeDir = path.join(workDir, 'retime'), rifePlan = path.join(rifeDir, 'rife-plan.json');
    if (cache.rifeSig === rifeSig && existsSync(path.join(rifeDir, 'retimed.mp4')) && existsSync(rifePlan)) velocityInfo = JSON.parse(readFileSync(rifePlan, 'utf8'));
    else {
      const r = await retimeWithRife({ video: videoForUpscale, audioTimeline: vt, outDir: rifeDir, fps, slowmoFactor: config.slowmoFactor ?? 0.3,
    dedupThreshold: DEFAULT_DEDUP_THRESHOLD, dedupe: !config.noDedupe, factor: 4, maxFlowMae: config.maxFlowMae ?? DEFAULT_MAX_FLOW_MAE, motionBlur: config.motionBlur ?? 0, flowBlur: config.flowBlur ?? 0, flowTaps: config.flowTaps ?? 3, intermediateLossless: losslessIntermediate,
        preserveOutsideRamps: Boolean(vt.preserveOutsideRamps), smoothCadence: Boolean(config.smoothCadence), tta: Boolean(config.rifeTta),
        ...(config.rifeModel ? { model: rifeModelPath, rifeExe: rifePaths.exe } : {}), ffmpeg });
      velocityInfo = r.plan; cache.rifeSig = rifeSig; writeFileSync(cacheFile, JSON.stringify(cache, null, 1));
      console.log(`RIFE retime: ${r.frameCount} output frames (source ${r.sourceFrameCount}), unique ${r.uniqueFrames}, duplicates ${r.duplicateFrames}, pool ${r.poolCount}, model ${r.plan.model}, timebase ${r.plan.timebase}`);
    }
    videoForLayers = path.join(rifeDir, 'retimed.mp4');
  }
  timings.rifeMs = rifeStarted ? Date.now() - rifeStarted : 0;
  // Matting cache depends ONLY on source pixels/geometry вЂ” NOT on preset/style/customBg/midTexture/rim.
  const mattingSig = mattingCacheSignature(videoForLayers, { fps, width, matting, model: config.model || 'auto' });
  const frameExt = config.losslessFrames ? 'png' : 'jpg';
  const baseSig = sha([fileSig(videoForLayers), fps, width, matting, config.model || 'auto', config.velocity || 'off', config.style || 'default', fileSig(config.customBg || ''), fileSig(config.midTexture || ''), config.rim ?? '', config.preset ?? '', frameExt].join('|'));

  let layers = null, maskConfidence = null, W, H, frames;
  if (matting === 'auto') {
    const matDir = path.join(workDir, 'matting'), manifestPath = path.join(matDir, 'layers-manifest.json');
    const mattingClock = Date.now(), mattingWasCached = cache.mattingSig === mattingSig && existsSync(manifestPath);
    if (cache.mattingSig !== mattingSig || !existsSync(manifestPath)) {
      rmSync(matDir, { recursive: true, force: true });
      const m = spawnSync(process.execPath, [path.join(HERE, 'pro-matting.mjs'), videoForLayers, '--out', matDir, '--model', config.model || 'auto', '--fps', String(fps), '--width', String(width), '--py', python], { stdio: 'inherit' });
      if (m.status !== 0) throw new Error('pro-matting failed');
      cache.mattingSig = mattingSig;
    }
    timings.mattingMs = Date.now() - mattingClock; timings.mattingCached = mattingWasCached;
    layers = JSON.parse(readFileSync(manifestPath, 'utf8'));
    timings.mattingMsPerFrame = layers.msPerFrame ?? null; timings.depthMsPerFrame = layers.depthMsPerFrame ?? null; timings.depthModel = layers.depthModel ?? null;
    maskConfidence = getMaskConfidence(layers);
    W = layers.input.width; H = layers.input.height; frames = layers.frames.length;
    for (const sub of ['fg', 'bg']) cpSync(path.join(matDir, sub), path.join(siteDir, sub), { recursive: true });
    if (layers.depthModel) cpSync(path.join(matDir, 'depth'), path.join(siteDir, 'depth'), { recursive: true });
    // Native-background mode needs the untouched original frame for every
    // matted shot: the isnet alpha is a control mask only, never a replacement.
    const nativeFramesDir = path.join(siteDir, 'frames');
    if (cache.nativeFramesSig !== mattingSig || !existsSync(path.join(nativeFramesDir, `frame-0001.${frameExt}`))) {
      rmSync(nativeFramesDir, { recursive: true, force: true }); mkdirSync(nativeFramesDir, { recursive: true });
      const rf = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', videoForLayers, '-vf', `fps=${fps},scale=${width}:-2`, path.join(nativeFramesDir, `frame-%04d.${frameExt}`)], { encoding: 'utf8' });
      if (rf.status !== 0) throw new Error('native frame extract failed: ' + String(rf.stderr).slice(0, 200));
      cache.nativeFramesSig = mattingSig;
    }
  } else {
    const framesDir = path.join(siteDir, 'frames');
    if (cache.framesSig !== baseSig || !existsSync(path.join(framesDir, `frame-0001.${frameExt}`))) {
      rmSync(framesDir, { recursive: true, force: true }); mkdirSync(framesDir, { recursive: true });
      const r = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', videoForLayers, '-vf', `fps=${fps},scale=${width}:-2`, path.join(framesDir, `frame-%04d.${frameExt}`)], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error('ffmpeg frame extract failed: ' + String(r.stderr).slice(0, 200));
      cache.framesSig = baseSig;
    }
    frames = readdirSync(framesDir).filter(f => /\.(jpg|png)$/i.test(f)).length;
    const dim = spawnSync(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x', path.join(framesDir, `frame-0001.${frameExt}`)], { encoding: 'utf8' }).stdout.trim().split('x').map(Number);
    W = dim[0]; H = dim[1];
  }
  const duration = Number((frames / fps).toFixed(3));
  const audioSig = sha([fileSig(audioSource || 'none'), fps, width, frames].join('|')).slice(0, 16);
  const tlFile = path.join(workDir, 'audio-timeline.json');
  let timelineData;
  if (config.timeline) timelineData = JSON.parse(readFileSync(config.timeline, 'utf8'));
  else if (cache.audioSig === audioSig && existsSync(tlFile)) timelineData = JSON.parse(readFileSync(tlFile, 'utf8'));
  else {
    if (audioSource) { const samples = decodeAudio(audioSource, ffmpeg); const analysis = analyzeAudio(samples, 44100); timelineData = buildAudioTimeline(analysis); timelineData.audioSource = audioSource; timelineData.default = false; }
    else timelineData = buildDefaultTimeline(duration);
    writeFileSync(tlFile, JSON.stringify(timelineData, null, 1)); cache.audioSig = audioSig;
  }
  writeFileSync(cacheFile, JSON.stringify(cache, null, 1));
  const trimmed = (timelineData.timeline ?? []).filter(e => e.start < duration - 0.01).map(e => ({ ...e, end: Math.min(e.end, duration) })).filter(e => e.end - e.start > 0.02);
  let timeline = fillTimelineGaps(trimmed, duration);
  if ((config.style || 'default') !== 'default') timeline = applyStyleToTimeline(timeline, config.style);
  if (config.preset) timeline = timeline.map(e => ({ ...e, preset: config.preset }));
  writeFileSync(path.join(workDir, 'audio-timeline-trimmed.json'), JSON.stringify(timeline, null, 1));

  const prepareAsset = (src, base) => { if (!src) return { single: null, seq: false }; if (!existsSync(src)) throw new Error('asset not found: ' + src);
    const ext = path.extname(src).toLowerCase();
    if (['.mp4', '.webm', '.mov', '.mkv'].includes(ext)) {
      const seqName = base + 'Frames', seqDir = path.join(siteDir, seqName); rmSync(seqDir, { recursive: true, force: true }); mkdirSync(seqDir, { recursive: true });
      const ar = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-stream_loop', '-1', '-i', src, '-vf', 'fps=' + fps + ',scale=' + W + ':' + H, '-frames:v', String(frames), path.join(seqDir, 'frame-%04d.png')], { encoding: 'utf8' });
      if (ar.status !== 0) throw new Error('asset video decode failed: ' + src + ' ' + String(ar.stderr).slice(0, 160));
      const made = readdirSync(seqDir).filter(f => f.endsWith('.png')).length;
      if (!made) throw new Error('asset video decode produced no frames: ' + src);
      return { single: null, seq: true };
    }
    let file = src; if (!['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) { file = path.join(workDir, 'input', base + '.jpg'); if (!existsSync(file)) { const ar = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', src, '-frames:v', '1', '-q:v', '2', file], { encoding: 'utf8' }); if (ar.status !== 0) throw new Error('asset decode failed: ' + src); } }
    const dest = path.join(metaDir, base + (['.png', '.jpg', '.jpeg', '.webp'].includes(ext) ? ext : '.jpg')); copyFileSync(file, dest); return { single: 'pro/' + path.basename(dest), seq: false };
  };
  const customAsset = prepareAsset(config.customBg, 'customBg'), midAsset = prepareAsset(config.midTexture, 'midTexture');
  const customBgRel = customAsset.single, midRel = midAsset.single;
  const materialGradeCfg = config.materialGrade ? JSON.parse(readFileSync(config.materialGrade, 'utf8')) : (timelineData.materialGrade ?? null);
  let materialMaskAsset = { single: null, seq: false };
  if (materialGradeCfg?.mask) { const maskBase = config.materialGrade || config.timeline || workDir; const maskPath = path.isAbsolute(materialGradeCfg.mask) ? materialGradeCfg.mask : path.resolve(path.dirname(maskBase), materialGradeCfg.mask); materialMaskAsset = prepareAsset(maskPath, 'materialMask'); }
  const hudConfig = config.hud ? JSON.parse(readFileSync(config.hud, 'utf8')) : (timelineData.hud ?? null);
  const audioData = { onsets: timelineData.onsets ?? {}, beats: timelineData.beats ?? [], sections: timelineData.sections ?? [] };
  const hasDepth = Boolean(layers && layers.depthModel && layers.frames?.[0]?.depth);
  const history = [];
  const authoredOverrides = config.timeline && timelineData.overrides && typeof timelineData.overrides === 'object' ? timelineData.overrides : {};
  const pfTimes = config.preflight !== false ? selectPreflightTimes(timeline, duration, { max: 12 }) : [];
  const pfIndices = [...new Set(pfTimes.map(t => Math.min(frames - 1, Math.round(t * fps))))].sort((a, b) => a - b);
  const trailConfig = config.trail > 0 ? { amount: config.trail, shift: config.trailShift, gain: config.trailGain } : null;
  let healOverrides = authoredOverrides, preflight = null, preflightMs = 0;
  if (config.preflight !== false) {
    try {
      for (let attempt = 1; attempt <= 2; attempt++) {
        writeFileSync(path.join(siteDir, 'preflight.html'), buildSceneHtml({ timeline, overrides: healOverrides, fps, frames, width: 640, height: 360, duration, hasMatting: matting === 'auto', customBg: customBgRel, midTexture: midRel, rimIntensity: config.rim ?? null, maskConfidence, noLetterbox: Boolean(config.noLetterbox), materialGrade: materialGradeCfg, materialMask: materialMaskAsset.single, materialMaskSeq: materialMaskAsset.seq, flowFrames: [], frameExt, hasDepth, customBgSeq: customAsset.seq, midSeq: midAsset.seq, hud: hudConfig, audioData, trail: trailConfig, preflightFrameIndices: pfIndices }));
        const pfClock = Date.now();
        const pfReport = await preflightAudit({ siteDir, workDir, timeline, fps, frames, hasMatting: matting === 'auto', fgDir: matting === 'auto' ? path.join(workDir, 'matting', 'fg') : null, python });
        preflightMs += Date.now() - pfClock;
        const pfPass = Object.values(pfReport.presets ?? {}).every(bucket => bucket.status === 'PASS');
        preflight = { attempts: attempt, accepted: pfPass, overrides: healOverrides, report: pfReport };
        if (pfPass) break;
        const pfPatch = healPresetOverrides(pfReport, healOverrides, { iteration: attempt + 1 });
        if (!pfPatch.healed) break;
        healOverrides = pfPatch.overridesByPreset;
      }
    } catch (error) { preflight = { accepted: false, attempts: preflight?.attempts ?? 0, error: String(error?.message ?? error) }; }
  }
  timings.preflightMs = preflightMs;
  let highRenderMs = 0, qaMs = 0, highRenderCalls = 0;
  const result = await renderWithSelfHealing({ maxIterations: preflight?.accepted ? 1 : maxHeal, initialOverrides: healOverrides, onIteration: entry => {
      history.push(entry); writeFileSync(path.join(workDir, 'heal-history.json'), JSON.stringify(history, null, 1)); },
    render: (overrides, iteration) => {
      const renderClock = Date.now();
      writeFileSync(path.join(siteDir, 'index.html'), buildSceneHtml({ timeline, overrides, fps, frames, width: W, height: H, duration, hasMatting: matting === 'auto', customBg: customBgRel, midTexture: midRel, rimIntensity: config.rim ?? null, maskConfidence, noLetterbox: Boolean(config.noLetterbox), materialGrade: materialGradeCfg, materialMask: materialMaskAsset.single, materialMaskSeq: materialMaskAsset.seq, flowFrames: timelineData.flowFrames?.frames ?? [], frameExt, hasDepth, customBgSeq: customAsset.seq, midSeq: midAsset.seq, hud: hudConfig, audioData, trail: trailConfig }));
      writeFileSync(path.join(siteDir, 'meta.json'), JSON.stringify({ id: 'openmotion-pro', title: 'OpenMotion Pro' }));
      writeFileSync(path.join(siteDir, 'hyperframes.json'), JSON.stringify({ fps, width: W, height: H }, null, 2));
      const renderDir = path.join(workDir, 'renders'); mkdirSync(renderDir, { recursive: true });
      const videoOut = path.join(renderDir, `iter-${iteration}.mp4`);
      const r = spawnSync(process.execPath, [cli, 'render', siteDir, '--output', videoOut, '--fps', String(fps), '--quality', 'high'],
        { stdio: 'inherit', env: { ...process.env, TEMP: renderTemp.tempDir, TMP: renderTemp.tempDir, PRODUCER_BROWSER_GPU_MODE: 'hardware' } });
      if (r.status !== 0) throw new Error('HyperFrames render failed in iteration ' + iteration);
      highRenderMs += Date.now() - renderClock; highRenderCalls++;
      return videoOut;
    },
    audit: (videoOut, iteration) => { const qaClock = Date.now(); const report = qaVideo({ workDir, video: videoOut, timeline, fps, frames, hasMatting: matting === 'auto', width: W, height: H, python, ffmpeg, frameExt, flowFrames: timelineData.flowFrames?.frames ?? [], cadence: config.cadence !== false }); qaMs += Date.now() - qaClock; return report; },
  });
  const finalVideo = result.video;
  mkdirSync(path.dirname(out), { recursive: true });
  // Optional SFX cue layer: mix sound effects over the analysed base audio (or
  // over silence when the clip has no audio) and mux the mixed track below.
  // Timing analysis above still uses the untouched audioSource, so SFX never
  // alter preset selection or RIFE ramps.
  let deliveryAudio = audioSource, sfxInfo = null;
  if (config.sfx) {
    const parsed = readSfxCues(config.sfx, { duration: frames / fps });
    if (parsed.errors.length) throw new Error('SFX cues: ' + parsed.errors.join('; '));
    if (!parsed.cues.length) throw new Error('SFX cues: no cues found in ' + config.sfx);
    const sfxOut = path.join(workDir, 'sfx-mix.wav');
    sfxInfo = { cuesPath: config.sfx, cueCount: parsed.cues.length, out: sfxOut,
      ...mixSfx({ baseAudio: audioSource, cues: parsed.cues, out: sfxOut, duration: frames / fps, ffmpeg,
        loudnessTarget: parsed.loudnessTarget,
        stems: Boolean(config.sfxStems), stemDir: path.join(workDir, 'sfx-stems') }) };
    deliveryAudio = sfxOut;
  }
  // Final delivery encode: libx264 CRF 18 / preset medium / yuv420p; audio is muxed in the same FFmpeg pass.
  // Some Windows launch paths re-split a filename containing spaces before FFmpeg sees it. Write
  // to a whitespace-free alias in the same directory, then atomically rename to the exact --out:
  // works for spaces, Cyrillic and punctuation without relying on shell quoting.
  const muxTarget = finalMuxTarget(out), muxAlias = muxTarget.alias, muxOut = muxTarget.muxOut;
  const encodeArgs = ['-hide_banner', '-loglevel', 'error', '-y', '-i', finalVideo];
  // apad + -shortest: a shorter audio bed (e.g. a stretched video with its original
  // audio) is padded with silence instead of truncating the picture to the audio length.
  if (deliveryAudio) encodeArgs.push('-i', deliveryAudio, '-map', '0:v:0', '-map', '1:a:0', '-af', 'apad', '-c:a', 'aac', '-shortest');
  encodeArgs.push('-c:v', 'libx264', '-crf', String(config.outCrf ?? 18), '-preset', 'medium', '-pix_fmt', 'yuv420p', muxOut);
  const enc = spawnSync(ffmpeg, encodeArgs, { encoding: 'utf8', windowsHide: true });
  if (enc.status !== 0) { if (muxAlias) rmSync(muxAlias, { force: true }); throw new Error('final encode/mux failed: ' + String(enc.stderr).slice(0, 200)); }
  if (muxAlias) { rmSync(out, { force: true }); renameSync(muxAlias, out); }
  copyFileSync(path.join(workDir, 'qa', 'qa-report.json'), path.join(workDir, 'qa-report-final.json'));
  writeFileSync(path.join(workDir, 'heal-history.json'), JSON.stringify(history, null, 1));
  const presetCounts = timeline.reduce((m, e) => ((m[e.preset] = (m[e.preset] ?? 0) + 1), m), {});
  timings.highRenderMs = highRenderMs; timings.highRenderCalls = highRenderCalls; timings.qaMs = qaMs; timings.preflightMs = preflightMs; timings.totalMs = Date.now() - timingStart;
  const cadenceSummary = result.report?.cadence ? {
    schema: result.report.cadence.schema ?? null, status: result.report.cadence.status ?? null,
    frames: result.report.cadence.frames ?? null, pairs: result.report.cadence.pairs ?? null,
    repeatedPairs: result.report.cadence.repeatedPairs ?? null, repeatShare: result.report.cadence.repeatShare ?? null,
    stutterPairs: result.report.cadence.stutterPairs ?? null, medianMaePermille: result.report.cadence.medianMaePermille ?? null,
    jerkPermille: result.report.cadence.jerkPermille ?? null, trimmedJerkPermille: result.report.cadence.trimmedJerkPermille ?? null,
    warnings: result.report.cadence.warnings ?? [], error: result.report.cadence.error ?? null,
  } : null;
  const manifest = { schema: PRO_RUN_SCHEMA, createdAt: new Date().toISOString(),
    input: { video, audio: audioSource, audioSource: audioSource ? (config.audio ? 'file' : 'video-track') : 'none' },
    sfx: sfxInfo ? { cuesPath: sfxInfo.cuesPath, cueCount: sfxInfo.cueCount, mixPath: 'sfx-mix.wav', baseAudio: audioSource || null,
      loudnessTarget: sfxInfo.loudnessTarget ?? null,
      stems: sfxInfo.stems ? { dir: 'sfx-stems', sfx: 'sfx-stems/sfx-only.wav', base: sfxInfo.stems.base ? 'sfx-stems/base-ducked.wav' : null } : null } : null,
    config: { fps, width: W, height: H, matting, maxHeal, frames, duration, style: config.style || 'default', model: config.model || 'auto', preset: config.preset ?? null, start: config.start ?? null, clipDuration: config.duration ?? null, customBg: config.customBg ?? null, midTexture: config.midTexture ?? null, rimIntensity: config.rim ?? null, hud: hudConfig?.enabled ? hudConfig : null, depthModel: layers?.depthModel ?? null, noDedupe: Boolean(config.noDedupe), noLetterbox: Boolean(config.noLetterbox), upscale: config.upscale || 'off', maxFlowMae: config.maxFlowMae ?? DEFAULT_MAX_FLOW_MAE, losslessFrames: Boolean(config.losslessFrames), outCrf: config.outCrf ?? 18, trail: config.trail ?? 0, trailShift: config.trailShift ?? [0, 0], trailGain: config.trailGain ?? 0.65, sfxStems: Boolean(config.sfxStems), cadence: config.cadence !== false, rifeModel: config.rifeModel || null, rifeTta: Boolean(config.rifeTta), flowBlur: config.flowBlur ?? 0, flowTaps: config.flowTaps ?? 3 },
    timeline: { path: 'audio-timeline.json', trimmedPath: 'audio-timeline-trimmed.json', default: Boolean(timelineData.default), entries: timeline.length, presetCounts,
      flowTransitionFrames: timelineData.flowFrames?.frames?.length ?? 0,
      authored: config.timeline ?? null, velocityTimeline: config.velocityTimeline ?? null },
    cacheVersion: 2,
    timings,
    matting: layers ? { manifest: 'matting/layers-manifest.json', backend: layers.backend, alphaMean: layers.alphaMean, boundaryConfidence: layers.boundaryConfidence ?? null, dofEligible: maskConfidence?.clear ?? false, depthModel: layers.depthModel ?? null, depthProvider: layers.depthProvider ?? null } : null,
    qa: { reportPath: 'qa/qa-report.json', finalReportPath: 'qa-report-final.json', summary: result.report?.summary ?? null,
      presets: Object.fromEntries(Object.entries(result.report?.presets ?? {}).map(([k, v]) => [k, { status: v.status, codes: v.codes }])),
      cadence: cadenceSummary },
    heal: { accepted: result.accepted, iterations: result.iterations, overrides: result.overrides, historyPath: 'heal-history.json' },
    preflight: preflight ? { accepted: preflight.accepted ?? false, attempts: preflight.attempts ?? 0, error: preflight.error ?? null, report: preflight.attempts ? 'preflight/qa-report.json' : null } : null,
  velocity: velocityInfo ? { planPath: 'retime/rife-plan.json', curveMode: velocityInfo.curveMode ?? 'hardImpact', timebase: velocityInfo.timebase ?? 'output', model: velocityInfo.model ?? null, tta: velocityInfo.tta ?? false, outputFrames: velocityInfo.outputFrames ?? null, outputDuration: velocityInfo.outputDuration ?? null, motionBlur: velocityInfo.motionBlur ?? 0, shutterBlendedFrames: velocityInfo.shutterBlendedFrames ?? 0, flowBlur: velocityInfo.flowBlur ?? 0, flowTaps: velocityInfo.flowTaps ?? 3, flowBlurredFrames: velocityInfo.flowBlurredFrames ?? 0, sourceFrames: velocityInfo.sourceFrames, uniqueFrames: velocityInfo.uniqueFrames,
      duplicateFrames: velocityInfo.duplicateFrames, poolCount: velocityInfo.poolCount, factor: velocityInfo.factor, slowmoFactor: velocityInfo.slowmoFactor,
      dedupe: velocityInfo.dedupe ?? true, dedupThreshold: velocityInfo.dedupThreshold ?? DEFAULT_DEDUP_THRESHOLD, minRampGap: velocityInfo.minRampGap ?? 1.2 } : null,
    upscale: upscaleInfo ? { path: 'upscale/upscale-manifest.json', ...upscaleInfo } : null,
    upscaleDecision,
    renderTemp, output: out };
  writeFileSync(path.join(path.dirname(out), 'manifest.json'), JSON.stringify(manifest, null, 1));
  writeFileSync(path.join(workDir, 'manifest.json'), JSON.stringify(manifest, null, 1));
  return { manifest, result };
}

async function main() {
  const argv = process.argv.slice(2);
  if (!argv.length) { console.error('Usage: node openmotion-pro.mjs --video <clip.mp4> [--audio <track.mp3>] [--sfx <cues.json>] --out <result.mp4> [--fps 30] [--width 1280] [--matting auto|none] [--upscale auto|off] [--velocity auto|off] [--motion-blur 0..0.8] [--trail 0..0.95] [--trail-shift x,y] [--sfx-stems] [--no-cadence] [--max-heal 3] [--work-dir dir] [--check-deps] [--dry-run]'); process.exitCode = 1; return; }
  const args = parseProArgs(argv);
  if (args.checkDeps) {
    const deps = checkDeps({ python: args.python, rife: args.rife });
    if (args.json) console.log(JSON.stringify(deps, null, 2));
    else for (const c of deps.checks) console.log(`${c.ok ? 'OK     ' : 'MISSING'} ${c.name}: ${c.detail}${c.ok ? '' : '  -> ' + c.install}`);
    process.exitCode = deps.ready ? 0 : 1; return;
  }
  const config = buildRunConfig(args);
  if (args.dryRun) { console.log(JSON.stringify({ ...config, steps: ['audio-analysis', 'ai-upscale', 'layer-separation', 'preset-timeline', 'webgl-render', 'qa-audit', 'self-heal', 'audio-mux', 'manifest'] }, null, 2)); return; }
  const res = await runPipeline(config);
  console.log('PRO RUN ' + (res.result.accepted ? 'ACCEPTED' : 'NOT ACCEPTED') + ': ' + res.manifest.qa.summary.pass + '/' + res.manifest.qa.summary.frames + ' QA frames PASS, ' + res.result.iterations + ' iterations -> ' + res.manifest.output);
  console.log('PRO TIMINGS ' + JSON.stringify(res.manifest.timings));
  const cad = res.manifest.qa?.cadence;
  if (cad) console.log('PRO CADENCE ' + cad.status + ': ' + cad.repeatedPairs + '/' + cad.pairs + ' repeated pairs (' + ((Number(cad.repeatShare) || 0) * 100).toFixed(1) + '%), jerk ' + cad.jerkPermille + '‰' + (cad.warnings?.length ? ' [' + cad.warnings.map(w => w.code).join(',') + ']' : ''));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch(error => { console.error('OPENMOTION_PRO_ERROR: ' + error.message); process.exitCode = 1; });
}
