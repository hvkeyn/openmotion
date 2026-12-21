#!/usr/bin/env node
/** RIFE optical-flow retiming for OpenMotion Pro.
 * Pipeline: source frames -> anime frame dedup (grey MAE) -> RIFE v4 interpolation (rife-ncnn-vulkan)
 * -> beat-driven speed curve (whip 2.2x before hardImpact, slow-mo after the peak, back to 1x by the
 * next beat) -> integral sampling of the interpolated pool -> retimed PNG sequence + MP4.
 * CLI: node rife-velocity.mjs <video> --out <dir> --audio-timeline audio-timeline.json
 *      [--fps 30] [--slowmo-factor 0.3] [--dedup-threshold 0.012] [--factor 4]
 *      [--rife <rife-ncnn-vulkan exe>] [--model <rife-v4.6 dir>] */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EASES, bezierEasing, clamp01 } from './pro-math.mjs';

export const RIFE_PLAN_SCHEMA = 'openmotion.rife-plan.v1';

/** Piecewise-linear speed at time t (keypoints [{t,speed}]). */
export function speedAt(keypoints, t) {
  const points = [...keypoints].sort((a, b) => a.t - b.t);
  if (!points.length) return 1;
  if (t <= points[0].t) return points[0].speed;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (t <= b.t) { const u = (t - a.t) / Math.max(1e-9, b.t - a.t); return a.speed + (b.speed - a.speed) * u; }
  }
  return points[points.length - 1].speed;
}

/** Legacy source-time keypoints planner (kept for API compatibility). */
export function buildRifePlan({ sourceFps = 30, duration, keypoints, fps = 120 }) {
  let acc = 0; const outputTimeAt = s => { acc = 0; const steps = 400, dt = s / steps; for (let i = 0; i < steps; i++) acc += dt / Math.max(0.01, speedAt(keypoints, (i + 0.5) * dt)); return acc; };
  const totalOut = Math.round(outputTimeAt(duration) * fps), schedule = [];
  for (let out = 0; out <= totalOut; out++) {
    const wanted = out / fps; let lo = 0, hi = duration;
    for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (outputTimeAt(mid) < wanted) lo = mid; else hi = mid; }
    const sourceTime = (lo + hi) / 2, frame = sourceTime * sourceFps;
    schedule.push({ out, sourceTime: Number(sourceTime.toFixed(4)), sourceFrame: Number(frame.toFixed(3)), interpolated: Math.abs(frame - Math.round(frame)) > 0.02 });
  }
  return { schema: RIFE_PLAN_SCHEMA, sourceFps, fps, duration, keypoints, totalOutFrames: totalOut, interpolatedFrames: schedule.filter(x => x.interpolated).length, schedule };
}

/** Anime frame dedup: consecutive unique phases, MAE of grey frames (0..1), threshold default 0.012. */
export function dedupeGrayFrames(frames, threshold = 0.012) {
  const n = frames.length, unique = [], duplicateFlags = new Array(n).fill(false), diffs = new Array(n).fill(0);
  if (!n) return { unique, duplicateFlags, diffs, duplicates: 0 };
  unique.push(0); let ref = frames[0];
  for (let i = 1; i < n; i++) {
    let sum = 0; const a = frames[i]; const len = Math.min(a.length, ref.length);
    for (let j = 0; j < len; j++) sum += Math.abs(a[j] - ref[j]);
    const mae = sum / Math.max(1, len) / 255; diffs[i] = Number(mae.toFixed(5));
    if (mae < threshold) duplicateFlags[i] = true; else { unique.push(i); ref = a; }
  }
  return { unique, duplicateFlags, diffs, duplicates: duplicateFlags.filter(Boolean).length };
}

/** Beat-driven speed curve from openmotion.audio-timeline.v1.
 * Output-time keypoints with integral `sourceTime` (source seconds elapsed at each output frame). */
export function buildBeatSpeedCurve(audioTimeline, { fps = 30, slowmoFactor = 0.3, whipFactor = 2.2, leadFrames = 4 } = {}) {
  const timeline = Array.isArray(audioTimeline) ? audioTimeline : (audioTimeline?.timeline ?? []);
  const peaks = [...new Set(timeline.filter(e => e.preset === 'hardImpact' && Number.isFinite(e.peak)).map(e => Number(e.peak)))].sort((a, b) => a - b);
  const duration = Math.max(0.5, ...timeline.map(e => Number(e.end) || 0), ...peaks.map(p => p + 0.5));
  const slow = Math.min(1, Math.max(0.05, slowmoFactor)), whip = Math.max(1, whipFactor), lead = Math.max(1, leadFrames) / fps;
  const ease = EASES.softInOut; // bezierEasing(...) is pre-built in pro-math EASES
  const drop = 1.5 / fps, hold = 0.16, n = Math.ceil(duration * fps) + 1, raw = [];
  for (let k = 0; k < n; k++) {
    const t = k / fps; let speed = 1;
    for (let i = 0; i < peaks.length; i++) {
      const p = peaks[i], next = peaks[i + 1] ?? p + 0.6;
      if (t > p - lead && t <= p) { speed = 1 + (whip - 1) * ease(clamp01((t - (p - lead)) / lead)); break; }
      const slowEnd = p + drop + hold;
      if (t > p && t <= p + drop) { speed = whip + (slow - whip) * ((t - p) / drop); break; }
      if (t > p + drop && t <= slowEnd) { speed = slow; break; }
      const recEnd = Math.min(next - lead, slowEnd + 0.35);
      if (t > slowEnd && t < recEnd) { speed = slow + (1 - slow) * ease(clamp01((t - slowEnd) / Math.max(1e-6, recEnd - slowEnd))); break; }
    }
    raw.push({ t: Number(t.toFixed(4)), speed: Number(speed.toFixed(4)) });
  }
  let sourceTime = 0; const keypoints = [];
  for (let i = 0; i < raw.length; i++) {
    if (i > 0) sourceTime += ((raw[i - 1].speed + raw[i].speed) / 2) / fps;
    keypoints.push({ ...raw[i], sourceTime: Number(sourceTime.toFixed(4)) });
  }
  return { fps, slowmoFactor: slow, whipFactor: whip, leadFrames, peaks: peaks.map(p => Number(p.toFixed(3))), duration: Number(duration.toFixed(3)), keypoints };
}

/** Deterministic cache key for a retime run (no timestamps). */
export function rifeCacheSignature(input) {
  return createHash('sha1').update(JSON.stringify(input)).digest('hex').slice(0, 16);
}

/** Pick an interpolated pool frame for a fractional source-frame position.
 * uniqueIndices: original frame numbers kept after dedup; poolCount = (unique-1)*factor+1. */
export function poolIndexForSourceFrame(sourceFrame, uniqueIndices, poolCount) {
  if (!uniqueIndices?.length) return 0;
  if (sourceFrame <= uniqueIndices[0]) return 0;
  const last = uniqueIndices[uniqueIndices.length - 1];
  if (sourceFrame >= last) return poolCount - 1;
  let j = 0; while (j < uniqueIndices.length - 2 && uniqueIndices[j + 1] < sourceFrame) j++;
  const a = uniqueIndices[j], b = uniqueIndices[j + 1], f = (sourceFrame - a) / Math.max(1e-9, b - a);
  const pos = (j + f) / (uniqueIndices.length - 1);
  return Math.max(0, Math.min(poolCount - 1, Math.round(pos * (poolCount - 1))));
}

const run = (cmd, args, opts = {}) => { const r = spawnSync(cmd, args, { encoding: opts.buffer ? 'buffer' : 'utf8', maxBuffer: 512 * 1024 * 1024, windowsHide: true, ...opts.spawn || {} }); if (r.status !== 0) throw new Error(path.basename(cmd) + ' exited ' + r.status + ': ' + String(r.stderr?.toString?.() ?? r.stderr).slice(0, 300)); return r.stdout; };

export function defaultRifePaths() {
  const home = process.env.RIFE_HOME || 'H:\\PROJECTS\\_tools\\rife-ncnn-vulkan\\rife-ncnn-vulkan-20221029-windows';
  const exe = process.env.RIFE_BIN || path.join(home, 'rife-ncnn-vulkan.exe');
  const model = process.env.RIFE_MODEL || path.join(home, 'rife-v4.6');
  return { exe, model };
}

/** Full RIFE retime: dedupe -> v4.6 Vulkan interpolation -> beat curve -> integral sampling -> frames + mp4. */
export function retimeWithRife({ video, audioTimeline, outDir, fps = 30, slowmoFactor = 0.3, dedupThreshold = 0.012, factor = 4,
  rifeExe = defaultRifePaths().exe, model = defaultRifePaths().model, ffmpeg = process.env.HYPERFRAMES_FFMPEG_PATH || 'ffmpeg' }) {
  mkdirSync(outDir, { recursive: true });
  const srcDir = path.join(outDir, 'src'), uniqueDir = path.join(outDir, 'unique'), poolDir = path.join(outDir, 'pool'), frameDir = path.join(outDir, 'frames');
  for (const dir of [srcDir, uniqueDir, poolDir, frameDir]) { rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true }); }
  run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', video, '-vf', `fps=${fps}`, path.join(srcDir, 'src-%05d.png')]);
  const srcFiles = readdirSync(srcDir).filter(f => f.endsWith('.png')).sort();
  const gray = run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', video, '-vf', `fps=${fps},scale=64:36,format=gray`, '-f', 'rawvideo', '-'], { buffer: true });
  const sizes = 64 * 36, grayFrames = [];
  for (let i = 0; i + sizes <= gray.length; i += sizes) grayFrames.push(gray.subarray(i, i + sizes));
  const frameCount = srcFiles.length;
  if (grayFrames.length < frameCount) for (let i = grayFrames.length; i < frameCount; i++) grayFrames.push(grayFrames[i - 1] ?? Buffer.alloc(sizes));
  const dedup = dedupeGrayFrames(grayFrames.slice(0, frameCount), dedupThreshold);
  for (let u = 0; u < dedup.unique.length; u++) copyFileSync(path.join(srcDir, srcFiles[dedup.unique[u]]), path.join(uniqueDir, `u-${String(u + 1).padStart(5, '0')}.png`));
  const nU = dedup.unique.length, poolCount = nU > 1 ? (nU - 1) * factor + 1 : 1;
  if (nU > 1) run(rifeExe, ['-i', uniqueDir, '-o', poolDir, '-n', String(poolCount), '-m', model, '-g', '0', '-j', '1:2:2', '-f', '%08d.png']);
  else copyFileSync(path.join(uniqueDir, 'u-00001.png'), path.join(poolDir, '00000001.png'));
  const pool = readdirSync(poolDir).filter(f => /\.(png|jpg)$/i.test(f)).sort();
  const curve = buildBeatSpeedCurve(audioTimeline, { fps, slowmoFactor });
  const schedule = [];
  for (let k = 0; k < frameCount; k++) {
    const point = curve.keypoints[Math.min(k, curve.keypoints.length - 1)];
    const sourceFrame = Math.min(frameCount - 1, point.sourceTime * fps);
    const poolIdx = nU > 1 ? poolIndexForSourceFrame(sourceFrame, dedup.unique, pool.length) : 0;
    copyFileSync(path.join(poolDir, pool[Math.max(0, Math.min(pool.length - 1, poolIdx))]), path.join(frameDir, `frame-${String(k + 1).padStart(4, '0')}.png`));
    schedule.push({ out: k, t: Number((k / fps).toFixed(3)), speed: point.speed, sourceTime: point.sourceTime, sourceFrame: Number(sourceFrame.toFixed(3)), poolFrame: poolIdx });
  }
  const retimedVideo = path.join(outDir, 'retimed.mp4');
  run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-framerate', String(fps), '-i', path.join(frameDir, 'frame-%04d.png'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-an', retimedVideo]);
  const plan = { schema: RIFE_PLAN_SCHEMA, fps, slowmoFactor, whipFactor: curve.whipFactor, dedupThreshold, factor,
    sourceFrames: frameCount, uniqueFrames: nU, duplicateFrames: dedup.duplicates, poolCount: pool.length, peaks: curve.peaks, schedule, curve: curve.keypoints };
  writeFileSync(path.join(outDir, 'rife-plan.json'), JSON.stringify(plan, null, 1));
  writeFileSync(path.join(outDir, 'rife-timeline.json'), JSON.stringify(curve, null, 1));
  return { plan, retimedVideo, framesDir: frameDir, frameCount, uniqueFrames: nU, duplicateFrames: dedup.duplicates, poolCount: pool.length, curve };
}

async function main() {
  const args = process.argv.slice(2), value = n => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
  const video = args[0];
  if (!video || args.includes('--help') || !value('--out')) { console.log('Usage: node rife-velocity.mjs <video> --out <dir> --audio-timeline <audio-timeline.json> [--fps 30] [--slowmo-factor 0.3] [--dedup-threshold 0.012] [--factor 4] [--rife exe] [--model dir]'); return; }
  const timelinePath = value('--audio-timeline');
  const timeline = timelinePath ? JSON.parse(readFileSync(timelinePath, 'utf8')) : [];
  const result = retimeWithRife({ video: path.resolve(video), audioTimeline: timeline, outDir: path.resolve(value('--out')), fps: Number(value('--fps') || 30),
    slowmoFactor: Number(value('--slowmo-factor') || 0.3), dedupThreshold: Number(value('--dedup-threshold') || 0.012), factor: Number(value('--factor') || 4),
    ...(value('--rife') ? { rifeExe: value('--rife') } : {}), ...(value('--model') ? { model: value('--model') } : {}) });
  console.log(`RIFE: ${result.frameCount} frames, unique ${result.uniqueFrames}, duplicates ${result.duplicateFrames}, pool ${result.poolCount} -> ${result.retimedVideo}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch(error => { console.error('RIFE_VELOCITY_ERROR: ' + error.message); process.exitCode = 1; });
}
