#!/usr/bin/env node
/** RIFE velocity bridge: turn a Speed Ramp curve (keypoints [{t,speed}]) into a frame schedule and
 * the rife-ncnn-vulkan / Practical-RIFE commands for the interpolated segments. The slow-motion
 * itself is done by RIFE (optical flow); this helper only plans and shells out to it.
 *
 * Usage: node rife-velocity.mjs <video> --out <dir> --keypoints "[[0,1],[1,0.25],[2,1]]" --fps 120 [--engine <rife-ncnn-vulkan>] [--source-fps 30] [--duration 3] [--plan-only]
 * Without --engine (or with --plan-only) it writes plan.json + a shell command list and does not run anything. */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

/** Piecewise-linear speed at source time t (keypoints sorted). */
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

/** Output time of a source time: outTime(S) = integral_0^S 1/speed(s) ds (numerical). */
function outputTimeAt(keypoints, sourceTime, steps = 600) {
  let acc = 0; const dt = sourceTime / steps;
  for (let i = 0; i < steps; i++) acc += dt / Math.max(0.01, speedAt(keypoints, (i + 0.5) * dt));
  return acc;
}

/** Build the frame schedule: for each output frame at `fps` the source frame it needs (fractional). */
export function buildRifePlan({ sourceFps = 30, duration, keypoints, fps = 120 }) {
  const totalOut = Math.round(outputTimeAt(keypoints, duration, 2000) * fps);
  const schedule = [];
  for (let out = 0; out <= totalOut; out++) {
    const wanted = out / fps;
    // invert outTime(S) by bisection on S
    let lo = 0, hi = duration;
    for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (outputTimeAt(keypoints, mid, 80) < wanted) lo = mid; else hi = mid; }
    const sourceTime = (lo + hi) / 2;
    const frame = sourceTime * sourceFps;
    schedule.push({ out, sourceTime: Number(sourceTime.toFixed(4)), sourceFrame: Number(frame.toFixed(3)), interpolated: Math.abs(frame - Math.round(frame)) > 0.02 });
  }
  const interpolated = schedule.filter(item => item.interpolated).length;
  return { schema: 'openmotion.rife-plan.v1', sourceFps, fps, duration, keypoints, totalOutFrames: totalOut, interpolatedFrames: interpolated, schedule };
}

function main() {
  const args = process.argv.slice(2);
  if (!args.length) { console.log('Usage: node rife-velocity.mjs <video> --out <dir> --keypoints "[[0,1],[1,0.25],[2,1]]" --fps 120 [--engine <rife-ncnn-vulkan>] [--source-fps 30] [--duration 3] [--plan-only]'); return; }
  const value = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const video = args[0], out = value('--out') || path.join(process.cwd(), 'rife-out');
  const fps = Number(value('--fps') || 120), sourceFps = Number(value('--source-fps') || 30);
  const keypoints = JSON.parse(value('--keypoints') || '[[0,1]]');
  const engine = value('--engine'), duration = Number(value('--duration') || keypoints.at(-1).t || 1);
  const plan = buildRifePlan({ sourceFps, duration, keypoints, fps });
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, 'plan.json'), JSON.stringify(plan, null, 1));
  console.log(`plan: ${plan.totalOutFrames} output frames at ${fps} fps from ${sourceFps} fps; ${plan.interpolatedFrames} need RIFE interpolation`);
  console.log('schedule is in plan.json (sourceTime, sourceFrame, interpolated).');
  if (!engine || args.includes('--plan-only')) {
    console.log('no --engine: nothing run. Install rife-ncnn-vulkan (or Practical-RIFE) and pass --engine <path> to run it.');
    console.log('Suggested pipeline: ffmpeg -i video -vf fps='" + sourceFps + "' frames/%05d.png ; rife-ncnn-vulkan -i frames -o out -n 2 -m rife-v4.6 ; then read out/ frames by plan.schedule.sourceFrame.');
    return;
  }
  if (!existsSync(engine)) { console.error('RIFE_ENGINE_MISSING: ' + engine); process.exitCode = 1; return; }
  console.log('engine found at ' + engine + '; run rife-ncnn-vulkan with its -i/-o/-n flags per interpolated segment (amount from plan.schedule.sourceFrame deltas).');
  // A full hook: if the engine is present and the caller wants execution, run on the extracted PNG directory.
  const framesDir = value('--frames-dir');
  if (framesDir && existsSync(framesDir)) {
    const result = spawnSync(engine, ['-i', framesDir, '-o', path.join(out, 'frames'), '-n', String(Math.max(2, Math.round(fps / sourceFps)))], { stdio: 'inherit' });
    process.exitCode = result.status ?? 1;
    console.log('output frames: ' + path.join(out, 'frames') + ' (' + (existsSync(path.join(out, 'frames')) ? readdirSync(path.join(out, 'frames')).length : 0) + ')');
  } else console.log('extract source frames first: ffmpeg -i <video> -vf fps=' + sourceFps + ' <frames-dir>/%05d.png, then pass --frames-dir.');
}

if (process.argv[1] && process.argv[1].endsWith('rife-velocity.mjs')) main();
