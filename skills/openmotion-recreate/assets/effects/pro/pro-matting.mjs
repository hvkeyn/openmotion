#!/usr/bin/env node
/** pro-matting.mjs: raw anime art / clip -> foreground RGBA + clean background plate + layers manifest.
 * Node prepares frames with FFmpeg, calls matting_worker.py (BiRefNet -> rembg isnet-anime -> GrabCut
 * fallback) and writes openmotion.layers.v1. CLI:
 *   node pro-matting.mjs <inputVideoOrImage> --out <layersDir> [--model isnet-anime] [--fps 15]
 *        [--start <s>] [--duration <s>] [--width 960] [--py <python>] [--cli <ffmpeg>]
 * Requires FFmpeg (HYPERFRAMES_FFMPEG_PATH or PATH) and Python with numpy+OpenCV (self-test ensures it). */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, copyFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LAYERS_SCHEMA = 'openmotion.layers.v1';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKER = path.join(HERE, 'matting_worker.py');
const IMAGE = /\.(png|jpe?g|webp)$/i;

/** Structural validation used by tests and downstream tools. */
export function validateLayersManifest(manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object') return ['manifest is not an object'];
  if (manifest.schema !== LAYERS_SCHEMA) errors.push('schema must be ' + LAYERS_SCHEMA);
  if (!manifest.input || !Number.isFinite(manifest.input.width) || !Number.isFinite(manifest.input.height)) errors.push('input.width/height required');
  if (!Array.isArray(manifest.frames) || !manifest.frames.length) errors.push('frames must be a non-empty array');
  else for (const [i, frame] of manifest.frames.entries()) {
    for (const key of ['source', 'fg', 'bg']) if (typeof frame[key] !== 'string' || !frame[key]) errors.push(`frames[${i}].${key} missing`);
    if (frame.fg && path.extname(frame.fg).toLowerCase() !== '.png') errors.push(`frames[${i}].fg must be png (RGBA)`);
    if (frame.bg && !/\.jpe?g$/i.test(frame.bg)) errors.push(`frames[${i}].bg must be jpg`);
    if (frame.t !== undefined && !(frame.t >= 0)) errors.push(`frames[${i}].t invalid`);
  }
  if (typeof manifest.backend !== 'string' || !manifest.backend) errors.push('backend required');
  if (!manifest.settings || !manifest.settings.model) errors.push('settings.model required');
  return errors;
}

function findPython(explicit) {
  const candidates = [explicit, process.env.OPENMOTION_PYTHON, 'python', 'python3'].filter(Boolean);
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ['-c', 'import numpy, cv2'], { encoding: 'utf8', windowsHide: true });
    if (probe.status === 0) return candidate;
  }
  throw new Error('No Python with numpy+opencv found. Install opencv-python-headless or pass --py <python>.');
}

function runFfmpeg(ffmpeg, args) {
  const result = spawnSync(ffmpeg, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  if (result.status !== 0) throw new Error('ffmpeg failed: ' + String(result.stderr).slice(0, 300));
}

function main() {
  const args = process.argv.slice(2), input = args[0];
  const value = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const out = value('--out');
  if (!input || !out) { console.error('Usage: node pro-matting.mjs <inputVideoOrImage> --out <layersDir> [--model isnet-anime] [--fps 15] [--start s] [--duration s] [--width 960] [--py python] [--cli ffmpeg]'); process.exitCode = 1; return; }
  const fps = Number(value('--fps') || 15), width = Number(value('--width') || 960);
  const isImage = IMAGE.test(input), model = value('--model') || 'auto';
  const outDir = path.resolve(out), framesDir = path.join(outDir, 'frames');
  mkdirSync(framesDir, { recursive: true });
  const ffmpeg = value('--cli') || process.env.HYPERFRAMES_FFMPEG_PATH || 'ffmpeg';
  let sourceKind = 'image', start = 0, duration = 0;
  if (isImage) copyFileSync(input, path.join(framesDir, 'frame-0001.png'));
  else {
    sourceKind = 'video'; start = Number(value('--start') || 0); duration = Number(value('--duration') || 0);
    const patterns = path.join(framesDir, 'frame-%04d.png');
    const ffArgs = ['-hide_banner', '-loglevel', 'error', '-y'];
    if (start) ffArgs.push('-ss', String(start));
    ffArgs.push('-i', input);
    if (duration) ffArgs.push('-t', String(duration));
    ffArgs.push('-vf', `fps=${fps},scale=${width}:-2`, patterns);
    runFfmpeg(ffmpeg, ffArgs);
  }
  const files = readdirSync(framesDir).filter(name => /\.(png|jpe?g|webp)$/i.test(name)).sort();
  const python = findPython(value('--py'));
  const worker = spawnSync(python, [WORKER, '--frames', framesDir, '--out', outDir, '--model', model, '--dilate', String(value('--dilate') || 10), '--temporal', '1', '--depth', String(value('--depth') ?? '1'), ...(value('--depth-model') ? ['--depth-model', value('--depth-model')] : [])], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  let result;
  try { result = JSON.parse(worker.stdout.trim().split('\n').filter(Boolean).pop()); }
  catch { throw new Error('matting worker failed: ' + (worker.stderr || worker.stdout || '').slice(0, 400)); }
  if (!result.ok) throw new Error('matting worker failed: ' + result.error);
  const size = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', input, '-vf', 'scale=1:1', '-frames:v', '1', '-f', 'null', '-'], { encoding: 'utf8', windowsHide: true });
  // read real frame size from the first produced frame with python (cheap) via worker metadata if present; fallback: parse PNG header
  const png = readFileSync(path.join(outDir, result.frames[0].fg));
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
  const manifest = {
    schema: LAYERS_SCHEMA, input: { path: path.resolve(input), kind: sourceKind, width: w, height: h, fps: isImage ? 0 : fps, frames: files.length, start, duration },
    settings: { model, dilatePx: Number(value('--dilate') || 10), temporal: true }, backend: result.backend,
    provider: result.provider ?? null, msPerFrame: result.msPerFrame ?? null,
    fallbackReasons: result.fallbackReasons ?? [], alphaMean: result.alphaMean, boundaryConfidence: result.boundaryConfidence ?? null,
    cleanPlateUnchangedShare: result.cleanPlateUnchangedShare,
    layers: { source: 'frames', foreground: 'fg', background: 'bg', depth: result.depthModel ? 'depth' : null },
    depthModel: result.depthModel ?? null, depthProvider: result.depthProvider ?? null, depthMsPerFrame: result.depthMsPerFrame ?? null, depthReason: result.depthReason ?? null,
    frames: result.frames.map((frame, i) => ({ index: i + 1, t: isImage ? 0 : Number((start + i / fps).toFixed(3)), source: 'frames/' + frame.source, fg: frame.fg, bg: frame.bg, depth: frame.depth ?? null })),
  };
  const errors = validateLayersManifest(manifest);
  if (errors.length) throw new Error('layers manifest invalid: ' + errors.join('; '));
  writeFileSync(path.join(outDir, 'layers-manifest.json'), JSON.stringify(manifest, null, 1));
  console.log(`layers: ${manifest.frames.length} frames ${w}x${h}; backend=${manifest.backend}; alphaMean=${manifest.alphaMean}; boundary=${manifest.boundaryConfidence}; cleanPlate=${manifest.cleanPlateUnchangedShare}`);
  console.log('manifest: ' + path.join(outDir, 'layers-manifest.json'));
  if (manifest.fallbackReasons.length) console.log('fallback: ' + manifest.fallbackReasons.join(' | '));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  try { main(); } catch (error) { console.error('PRO_MATTING_ERROR: ' + error.message); process.exitCode = 1; }
}
