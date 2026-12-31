#!/usr/bin/env node
/** RIFE optical-flow retiming for OpenMotion Pro.
 * Pipeline: source frames -> anime frame dedup (grey MAE) -> RIFE v4 interpolation (rife-ncnn-vulkan)
 * -> beat-driven speed curve (whip 2.2x before hardImpact, slow-mo after the peak, back to 1x by the
 * next beat) -> integral sampling of the interpolated pool -> retimed PNG sequence + MP4.
 * CLI: node rife-velocity.mjs <video> --out <dir> --audio-timeline audio-timeline.json
 *      [--fps 30] [--slowmo-factor 0.3] [--dedup-threshold 0.012] [--factor 4]
 *      [--rife <rife-ncnn-vulkan exe>] [--model <rife-v4.6 dir>] [--preserve-outside-ramps] */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { clamp01 } from './pro-math.mjs';

export const RIFE_PLAN_SCHEMA = 'openmotion.rife-plan.v1';
export const DEFAULT_DEDUP_THRESHOLD = 0.003;
export const DEFAULT_MAX_FLOW_MAE = 0.042;
/** Slow motion is the point of the ramp: allow ordinary fast action to interpolate there.
 *  A pair above the relaxed threshold is still a cut and keeps the nearest-frame bypass. */
export const SLOWMO_BYPASS_RELAX = 1.8;
export const SLOWMO_BYPASS_MAX_SPEED = 0.9;

/** Normalised mean absolute error between two grey frames (0..1). */
export function normalizedFrameMae(a, b) {
  const len = Math.min(a.length, b.length);
  if (!len) return 0;
  let sum = 0; for (let i = 0; i < len; i++) sum += Math.abs(a[i] - b[i]);
  return sum / len / 255;
}

/** Per-ending-frame MAE: result[i] compares original frame[i-1] with frame[i]. */
export function framePairMae(frames) {
  const out = new Array(frames.length).fill(0);
  for (let i = 1; i < frames.length; i++) out[i] = normalizedFrameMae(frames[i - 1], frames[i]);
  return out;
}

/** Large-Motion Bypass: if the original interval containing this fractional
 *  source time is a hard motion jump (> maxFlowMae), do not ask RIFE for an
 *  in-between morph. Return the nearest whole source frame instead. */
export function largeMotionBypass(sourceFrame, pairMae, maxFlowMae = DEFAULT_MAX_FLOW_MAE) {
  const lo = Math.floor(sourceFrame), hi = Math.ceil(sourceFrame);
  if (hi > lo && (pairMae[hi] ?? 0) > maxFlowMae) {
    return { bypass: true, nearest: Math.round(sourceFrame), pairIndex: hi, mae: pairMae[hi] };
  }
  return { bypass: false, nearest: null, pairIndex: null, mae: 0 };
}

/** Pair-MAE threshold for one output sample. Slow-mo frames (speed below
 *  SLOWMO_BYPASS_MAX_SPEED) get a relaxed threshold so Twixtor-style slow motion
 *  stays interpolated through fast action; real cuts still bypass. */
export function largeMotionThresholdForSpeed(speed, maxFlowMae = DEFAULT_MAX_FLOW_MAE) {
  return Number(speed) < SLOWMO_BYPASS_MAX_SPEED ? maxFlowMae * SLOWMO_BYPASS_RELAX : maxFlowMae;
}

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

/** Anime frame dedup: consecutive unique phases, MAE of grey frames (0..1).
 *  Conservative by default (0.003): dust/glow/effect phases at 1080p are real
 *  motion and must not be collapsed into duplicated frames. */
export function dedupeGrayFrames(frames, threshold = DEFAULT_DEDUP_THRESHOLD) {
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
 * Output-time keypoints with integral `sourceTime` (source seconds elapsed at each output frame).
 * Only the strongest isolated drops get a ramp: candidates are prioritised by intensity and at most
 * one every `minRampGap` seconds is kept. Every stage uses a quintic smootherstep and at least
 * eight frames per transition (10-frame ramp-in, 8-frame drop/recovery) so speed and its first
 * derivative meet at zero slope. The baseline stays exactly 1.0×; only the ramp windows are
 * gain-normalised to consume the full source duration. */
export const DEFAULT_MIN_RAMP_GAP = 1.2;
export const RIFE_RAMP_PACING = Object.freeze({ leadFrames: 10, dropFrames: 8, holdFrames: 2, recoveryFrames: 8 });
export function buildBeatSpeedCurve(audioTimeline, { fps = 30, slowmoFactor = 0.3, whipFactor = 2.2,
  leadFrames = RIFE_RAMP_PACING.leadFrames, dropFrames = RIFE_RAMP_PACING.dropFrames, holdFrames = RIFE_RAMP_PACING.holdFrames,
  recoveryFrames = RIFE_RAMP_PACING.recoveryFrames, minRampGap = DEFAULT_MIN_RAMP_GAP, duration = null } = {}) {
  const timeline = Array.isArray(audioTimeline) ? audioTimeline : (audioTimeline?.timeline ?? []);
  const peakInfo = new Map();
  for (const e of timeline) {
    if (e.preset !== 'hardImpact' || !Number.isFinite(Number(e.peak))) continue;
    const peak = Number(e.peak), key = peak.toFixed(4);
    const intensity = Number.isFinite(Number(e.intensity)) ? Number(e.intensity) : 0.5;
    const previous = peakInfo.get(key);
    if (!previous || intensity > previous.intensity) peakInfo.set(key, { peak, intensity });
  }
  const timelineDuration = Math.max(0.5, ...timeline.map(e => Number(e.end) || 0), ...[...peakInfo.values()].map(p => p.peak + 0.5));
  // Calling with a short clip + a full-track audio timeline must only schedule
  // ramps inside that clip and must consume exactly that clip's source range.
  const effectiveDuration = Number.isFinite(Number(duration)) && Number(duration) > 0 ? Number(duration) : timelineDuration;
  const slow = Math.min(1, Math.max(0.05, slowmoFactor)), whip = Math.max(1, whipFactor);
  const lead = Math.max(8, Number(leadFrames) || 8) / fps, drop = Math.max(8, Number(dropFrames) || 8) / fps;
  const hold = Math.max(1, Number(holdFrames) || RIFE_RAMP_PACING.holdFrames) / fps, recovery = Math.max(8, Number(recoveryFrames) || 8) / fps;
  // Never let two S-curve windows overlap even at low fps: spacing is at least
  // the whole 28-frame transition (1.167 s at 24 fps, fits inside 1.2 s cooldown).
  const gap = Math.max(0, Number.isFinite(Number(minRampGap)) ? Number(minRampGap) : DEFAULT_MIN_RAMP_GAP, lead + drop + hold + recovery);
  // Only peaks whose entire S-window fits in the clip; otherwise the video would
  // end mid-ramp and never make the promised return to 1.0×.
  const candidatePeaks = [...peakInfo.values()].filter(p => p.peak >= lead - 1e-6 && p.peak + drop + hold + recovery <= effectiveDuration + 1e-6).sort((a, b) => a.peak - b.peak);
  const chosen = [];
  for (const c of [...candidatePeaks].sort((a, b) => b.intensity - a.intensity || a.peak - b.peak)) {
    if (chosen.every(s => Math.abs(s.peak - c.peak) >= gap - 1e-9)) chosen.push(c);
  }
  chosen.sort((a, b) => a.peak - b.peak);
  const peaks = chosen.map(s => Number(s.peak.toFixed(3)));
  const skippedPeaks = candidatePeaks.filter(c => !chosen.includes(c)).map(s => Number(s.peak.toFixed(3)));
  const smooth = u => { u = clamp01(u); return u * u * u * (u * (u * 6 - 15) + 10); };
  // 10-frame S-ramp-in → 8-frame S-drop → short slow hold → 8-frame S-recovery.
  const n = Math.ceil(effectiveDuration * fps) + 1, raw = [];
  for (let k = 0; k < n; k++) {
    const t = k / fps; let speed = 1;
    for (let i = 0; i < peaks.length; i++) {
      const p = peaks[i], next = peaks[i + 1] ?? Infinity, slowEnd = p + drop + hold;
      if (t > p - lead && t <= p) { speed = 1 + (whip - 1) * smooth((t - (p - lead)) / lead); break; }
      if (t > p && t <= p + drop) { speed = whip + (slow - whip) * smooth((t - p) / drop); break; }
      if (t > p + drop && t <= slowEnd) { speed = slow; break; }
      const recEnd = Math.min(next - lead, slowEnd + recovery);
      if (recEnd > slowEnd && t > slowEnd && t < recEnd) { speed = slow + (1 - slow) * smooth((t - slowEnd) / (recEnd - slowEnd)); break; }
    }
    raw.push({ t: Number(t.toFixed(4)), speed: Number(speed.toFixed(4)) });
  }
  let fixedSourceTime = 0, variableSourceTime = 0;
  for (let i = 1; i < raw.length; i++) {
    const pa = raw[i - 1].speed, pb = raw[i].speed;
    const fa = Math.abs(pa - 1) <= 1e-6 ? 1 : 0, fb = Math.abs(pb - 1) <= 1e-6 ? 1 : 0;
    fixedSourceTime += ((fa + fb) / 2) / fps;
    variableSourceTime += (((pa - fa) + (pb - fb)) / 2) / fps;
  }
  // Fewer ramps (cooldown) changed the whips-vs-holds balance and could truncate
  // the tail. Normalise only the transition windows (solve A + gain*B = duration)
  // so the free-running baseline remains exactly 1.0× and non-ramp frames stay
  // on exact source cadence.
  const gain = variableSourceTime > 1e-9 ? Math.max(0.05, (effectiveDuration - fixedSourceTime) / variableSourceTime) : 1;
  if (Math.abs(gain - 1) > 1e-4) for (const p of raw) if (Math.abs(p.speed - 1) > 1e-6) p.speed = Number((p.speed * gain).toFixed(4));
  let sourceTime = 0; const keypoints = [];
  for (let i = 0; i < raw.length; i++) {
    if (i > 0) sourceTime += ((raw[i - 1].speed + raw[i].speed) / 2) / fps;
    keypoints.push({ ...raw[i], sourceTime: Number(sourceTime.toFixed(4)) });
  }
  const rampWindows = peaks.map((peak, i) => {
    const next = peaks[i + 1] ?? Infinity, slowEnd = peak + drop + hold;
    return { start: Number((peak - lead).toFixed(4)), end: Number(Math.min(next - lead, slowEnd + recovery).toFixed(4)) };
  });
  return { fps, slowmoFactor: slow, whipFactor: whip, leadFrames: Math.round(lead * fps), minRampGap: gap, baselineSpeed: 1, rampWindows,
    rampFrames: { lead: Math.round(lead * fps), drop: Math.round(drop * fps), hold: Math.round(hold * fps), recovery: Math.round(recovery * fps) },
    peaks, candidatePeaks: candidatePeaks.map(p => Number(p.peak.toFixed(3))), skippedPeaks, duration: Number(effectiveDuration.toFixed(3)), keypoints };
}

/** Monotone cubic (Fritsch-Carlson PCHIP) interpolation of authored speed keyframes.
 *  C1-continuous, never overshoots between knots — a Twixtor-style speed ramp with
 *  no ringing even when a 1x section meets a long 0.25x hold. */
export function pchipInterpolate(points, x) {
  const n = points.length;
  if (!n) return NaN;
  if (n === 1) return points[0].speed;
  if (x <= points[0].t) return points[0].speed;
  if (x >= points[n - 1].t) return points[n - 1].speed;
  const xs = points.map(p => p.t), ys = points.map(p => p.speed);
  const h = [], delta = [];
  for (let i = 0; i < n - 1; i++) { h.push(xs[i + 1] - xs[i]); delta.push((ys[i + 1] - ys[i]) / Math.max(1e-12, h[i])); }
  const m = new Array(n);
  m[0] = delta[0]; m[n - 1] = delta[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (delta[i - 1] * delta[i] <= 0) m[i] = 0;
    else { const w1 = 2 * h[i] + h[i - 1], w2 = h[i] + 2 * h[i - 1]; m[i] = (w1 + w2) / (w1 / delta[i - 1] + w2 / delta[i]); }
  }
  let i = 0; while (i < n - 2 && x >= xs[i + 1]) i++;
  const s = (x - xs[i]) / Math.max(1e-12, h[i]), s2 = s * s, s3 = s2 * s;
  return (2 * s3 - 3 * s2 + 1) * ys[i] + (s3 - 2 * s2 + s) * h[i] * m[i] + (-2 * s3 + 3 * s2) * ys[i + 1] + (s3 - s2) * h[i] * m[i + 1];
}

/** Build a speed curve from explicit `speedKeyframes: [{t, speed}]`.
 *  Literal Twixtor-style retiming: speed 1 = normal, 0.25 = quarter-speed,
 *  0 = freeze, values up to 8 are accepted. Speeds are normalized (default)
 *  so the clip consumes exactly its own source range; set
 *  `normalizeSpeed:false` to honour literal speeds and clamp at the source ends.
 *  A curve without hardImpact peaks is used directly by retimeWithRife. */
export function buildKeyframeSpeedCurve(audioTimeline, { fps = 30, duration = null, normalize = null } = {}) {
  const raw = Array.isArray(audioTimeline?.speedKeyframes) ? audioTimeline.speedKeyframes : [];
  const effectiveDuration = Number.isFinite(Number(duration)) && Number(duration) > 0
    ? Number(duration)
    : Math.max(0.1, ...(Array.isArray(audioTimeline?.timeline) ? audioTimeline.timeline.map(e => Number(e.end) || 0) : []), Number(audioTimeline?.duration) || 0);
  if (raw.length < 2) throw new Error('speedKeyframes needs at least two {t, speed} points');
  const cleaned = raw.map((k, i) => {
    const t = Number(k?.t), speed = Number(k?.speed);
    if (!Number.isFinite(t) || !Number.isFinite(speed)) throw new Error(`speedKeyframes[${i}]: t and speed must be finite numbers`);
    return { t: Math.max(0, Math.min(effectiveDuration, t)), speed: Math.max(0, Math.min(8, speed)) };
  }).sort((a, b) => a.t - b.t || a.speed - b.speed);
  // Later keyframe wins at identical t.
  const dedup = []; for (const k of cleaned) { const prev = dedup[dedup.length - 1]; if (prev && Math.abs(prev.t - k.t) < 1e-9) dedup[dedup.length - 1] = { ...k }; else dedup.push({ ...k }); }
  if (dedup.length < 2) throw new Error('speedKeyframes needs at least two distinct times');
  const lastT = dedup[dedup.length - 1].t;
  const keyframes = [{ t: 0, speed: dedup[0].speed }, ...dedup.filter(k => k.t > 0 && k.t < effectiveDuration)];
  if (lastT < effectiveDuration - 1e-9) keyframes.push({ t: effectiveDuration, speed: dedup[dedup.length - 1].speed });
  else keyframes.push({ t: effectiveDuration, speed: dedup[dedup.length - 1].speed });
  const tEnd = Math.max(effectiveDuration, lastT);
  const shouldNormalize = normalize == null ? Boolean(audioTimeline?.normalizeSpeed !== false) : Boolean(normalize);
  const n = Math.ceil(effectiveDuration * fps) + 1, rawSpeeds = [];
  for (let k = 0; k < n; k++) rawSpeeds.push(Math.max(0, Math.min(8, pchipInterpolate(keyframes, k / fps))));
  const authoredSpeeds = [...rawSpeeds];
  let consumption = 0; for (let k = 1; k < n; k++) consumption += ((rawSpeeds[k - 1] + rawSpeeds[k]) / 2) / fps;
  if (shouldNormalize) {
    if (consumption <= 1e-9) throw new Error('speedKeyframes integrate to zero source motion (all speeds are 0)');
    const scale = effectiveDuration / consumption;
    for (let k = 0; k < n; k++) rawSpeeds[k] *= scale;
  }
  const speedScale = shouldNormalize ? effectiveDuration / consumption : 1;
  let sourceTime = 0; const keypoints = [];
  for (let k = 0; k < n; k++) {
    if (k > 0) sourceTime += ((rawSpeeds[k - 1] + rawSpeeds[k]) / 2) / fps;
    keypoints.push({ t: Number((k / fps).toFixed(4)), speed: Number(rawSpeeds[k].toFixed(4)), sourceTime: Number(sourceTime.toFixed(4)) });
  }
  const rampWindows = []; let winStart = null;
  for (let k = 0; k < n; k++) {
    const moving = Math.abs(authoredSpeeds[k] - 1) > 1e-6;
    if (moving && winStart == null) winStart = k / fps;
    if (!moving && winStart != null) { rampWindows.push({ start: Number(winStart.toFixed(4)), end: Number((k / fps).toFixed(4)) }); winStart = null; }
  }
  if (winStart != null) rampWindows.push({ start: Number(winStart.toFixed(4)), end: Number((effectiveDuration).toFixed(4)) });
  return { fps, mode: 'keyframes', baselineSpeed: 1, slowmoFactor: Math.min(...rawSpeeds), whipFactor: Math.max(...rawSpeeds), minRampGap: 0,
    rampFrames: { lead: 0, drop: 0, hold: 0, recovery: 0 }, rampWindows, peaks: [], candidatePeaks: [], skippedPeaks: [],
    duration: Number(effectiveDuration.toFixed(3)), normalize: shouldNormalize, speedScale: Number(speedScale.toFixed(5)),
    keyframes, rawKeyframes: raw, speedKeyframes: dedup, keypoints };
}

export const STRETCH_MIN_SPEED = 0.05;

/** Literal Twixtor-style time stretch: `speedKeyframes` are SOURCE-time playback
 *  rates (source seconds per output second: 1 = normal, 0.25 = quarter speed).
 *  Output duration = ∫₀^duration dσ / speed(σ), so the slow part makes the clip
 *  longer and the whole source range is consumed (no normalisation). Use this for
 *  "slow this clip to 25%" Twixtor clips; the output-time mode stays the default
 *  for duration-preserving AMV ramps. Speeds clamp to [0.05, 8] (0 = 20× slow).
 *  Returns output-time keypoints with `sourceTime`, plus outputFrames for the
 *  retimer, mirroring buildKeyframeSpeedCurve's shape. */
export function buildStretchSpeedCurve(audioTimeline, { fps = 30, duration = null } = {}) {
  const raw = Array.isArray(audioTimeline?.speedKeyframes) ? audioTimeline.speedKeyframes : [];
  if (raw.length < 2) throw new Error('speedKeyframes needs at least two {t, speed} points');
  const effectiveDuration = Number.isFinite(Number(duration)) && Number(duration) > 0
    ? Number(duration)
    : Math.max(0.1, ...(Array.isArray(audioTimeline?.timeline) ? audioTimeline.timeline.map(e => Number(e.end) || 0) : []), Number(audioTimeline?.duration) || 0);
  const cleaned = raw.map((k, i) => {
    const t = Number(k?.t), speed = Number(k?.speed);
    if (!Number.isFinite(t) || !Number.isFinite(speed)) throw new Error(`speedKeyframes[${i}]: t and speed must be finite numbers`);
    return { t: Math.max(0, Math.min(effectiveDuration, t)), speed: Math.max(STRETCH_MIN_SPEED, Math.min(8, speed)) };
  }).sort((a, b) => a.t - b.t || a.speed - b.speed);
  const dedup = [];
  for (const k of cleaned) { const prev = dedup[dedup.length - 1]; if (prev && Math.abs(prev.t - k.t) < 1e-9) dedup[dedup.length - 1] = { ...k }; else dedup.push({ ...k }); }
  if (dedup.length < 2) throw new Error('speedKeyframes needs at least two distinct times');
  const keyframes = [{ t: 0, speed: dedup[0].speed }, ...dedup.filter(k => k.t > 0 && k.t < effectiveDuration)];
  keyframes.push({ t: effectiveDuration, speed: dedup[dedup.length - 1].speed });
  const speedOf = s => Math.max(STRETCH_MIN_SPEED, Math.min(8, pchipInterpolate(keyframes, Math.max(0, Math.min(effectiveDuration, s)))));
  // F(s) = ∫₀^s dσ / speed(σ) on a fine grid (midpoint rule); invert F per output frame.
  const gridN = Math.max(4096, Math.ceil(effectiveDuration * fps * 32));
  const sGrid = new Float64Array(gridN + 1), outGrid = new Float64Array(gridN + 1);
  for (let i = 0; i <= gridN; i++) {
    const s = effectiveDuration * i / gridN; sGrid[i] = s;
    outGrid[i] = i === 0 ? 0 : outGrid[i - 1] + (s - sGrid[i - 1]) * 0.5 * (1 / speedOf(sGrid[i - 1]) + 1 / speedOf(s));
  }
  const outputDuration = outGrid[gridN];
  if (outputDuration * fps > 20000) throw new Error('stretch speed curve would produce more than 20000 frames; use a larger minimum speed');
  // Sample output frames at t = k/fps strictly inside the stretch. The old
  // ceil(...)+1 endpoint frame landed exactly on sourceTime=duration, which
  // clamped to the last source frame and duplicated it for one frame at the end.
  const outputFrames = Math.max(2, Math.round(outputDuration * fps));
  const sourceTimeAt = targetOut => {
    if (targetOut <= 0) return 0;
    if (targetOut >= outputDuration) return effectiveDuration;
    let lo = 0, hi = gridN;
    while (lo + 1 < hi) { const mid = (lo + hi) >> 1; if (outGrid[mid] <= targetOut) lo = mid; else hi = mid; }
    const span = outGrid[hi] - outGrid[lo];
    const u = span > 1e-12 ? (targetOut - outGrid[lo]) / span : 0;
    return sGrid[lo] + (sGrid[hi] - sGrid[lo]) * u;
  };
  const keypoints = [], speeds = [];
  for (let k = 0; k < outputFrames; k++) {
    const t = k / fps, s = Math.min(effectiveDuration, sourceTimeAt(t));
    const speed = speedOf(s); speeds.push(speed);
    keypoints.push({ t: Number(t.toFixed(4)), speed: Number(speed.toFixed(4)), sourceTime: Number(s.toFixed(4)) });
  }
  // Authored ramp windows are in source time; store them in output time (preserveOutsideRamps).
  const rampWindows = []; let winStart = null;
  for (let k = 0; k <= gridN; k++) {
    const moving = Math.abs(pchipInterpolate(keyframes, sGrid[k]) - 1) > 1e-6;
    if (moving && winStart == null) winStart = k;
    if (!moving && winStart != null) { rampWindows.push({ start: Number(outGrid[winStart].toFixed(4)), end: Number(outGrid[k].toFixed(4)) }); winStart = null; }
  }
  if (winStart != null) rampWindows.push({ start: Number(outGrid[winStart].toFixed(4)), end: Number(outputDuration.toFixed(4)) });
  return { fps, mode: 'stretch', timebase: 'source', baselineSpeed: 1, slowmoFactor: Math.min(...speeds), whipFactor: Math.max(...speeds), minRampGap: 0,
    rampFrames: { lead: 0, drop: 0, hold: 0, recovery: 0 }, rampWindows, peaks: [], candidatePeaks: [], skippedPeaks: [],
    duration: Number(effectiveDuration.toFixed(3)), outputDuration: Number((outputFrames / fps).toFixed(3)), outputFrames,
    normalize: false, speedScale: 1, keyframes, rawKeyframes: raw, speedKeyframes: dedup, keypoints };
}

/** Deterministic cache key for a retime run (no timestamps). */
export function rifeCacheSignature(input) {
  return createHash('sha1').update(JSON.stringify(input)).digest('hex').slice(0, 16);
}

/** Fractional position in the interpolated pool for a source-frame position.
 * uniqueIndices: original frame numbers kept after dedup.
 *
 * The ncnn tool maps its M outputs over N input frames as `source = i * N / M`
 * (see rife-ncnn-vulkan main.cpp: `scale = count / numframe; fx = i * scale`),
 * NOT `i * (N - 1) / (M - 1)`. We therefore request `poolCount = N * factor`, so
 * `source = i / factor` and the unique frame j sits exactly at pool index j * factor.
 * The old `(N-1)*factor+1` request left every sample late by up to ~0.3 unique
 * frames and duplicated the final frame — the slow-motion drift/stutter seen in
 * the first Twixtor examples.
 *
 * factor = poolCount / uniqueIndices.length (equals `factor` for a full pool).
 * A deduped gap of several original frames: with smoothCadence=false it is held
 * at the previous unique frame (conservative); with smoothCadence=true it blends
 * across the gap. The caller blends floor/ceil with the fractional part; never
 * round, otherwise 1080p cadence collapses to 0,0,0,1,1,1. */
export function poolIndexForSourceFrame(sourceFrame, uniqueIndices, poolCount, smoothCadence = false) {
  if (!uniqueIndices?.length) return 0;
  if (sourceFrame <= uniqueIndices[0]) return 0;
  const factor = poolCount / uniqueIndices.length;
  const last = uniqueIndices[uniqueIndices.length - 1];
  if (sourceFrame >= last) return Math.max(0, Math.min(poolCount - 1, (uniqueIndices.length - 1) * factor));
  let j = 0; while (j < uniqueIndices.length - 2 && uniqueIndices[j + 1] <= sourceFrame) j++;
  const a = uniqueIndices[j], b = uniqueIndices[j + 1], f = (sourceFrame - a) / Math.max(1e-9, b - a);
  // smoothCadence: Twixtor/fps-conversion mode — blend across a multi-frame duplicate gap.
  // Default keeps the conservative hold used when duplicated source frames are intentional.
  const pos = (!smoothCadence && b - a > 1) ? j * factor : (j + f) * factor;
  return Math.max(0, Math.min(poolCount - 1, pos));
}

/** Integer pool neighbours and sub-frame blend weight for one output sample. */
export function poolBlendForSourceFrame(sourceFrame, uniqueIndices, poolCount) {
  const position = poolIndexForSourceFrame(sourceFrame, uniqueIndices, poolCount);
  const a = Math.floor(position), b = Math.min(poolCount - 1, a + 1);
  return { position, a, b, mix: position - a };
}

const run = (cmd, args, opts = {}) => { const r = spawnSync(cmd, args, { encoding: opts.buffer ? 'buffer' : 'utf8', maxBuffer: 512 * 1024 * 1024, windowsHide: true, ...opts.spawn || {} }); if (r.status !== 0) throw new Error(path.basename(cmd) + ' exited ' + r.status + ': ' + String(r.stderr?.toString?.() ?? r.stderr).slice(0, 300)); return r.stdout; };

export function defaultRifePaths() {
  const home = process.env.RIFE_HOME || 'H:\\PROJECTS\\_tools\\rife-ncnn-vulkan\\rife-ncnn-vulkan-20221029-windows';
  const exe = process.env.RIFE_BIN || path.join(home, 'rife-ncnn-vulkan.exe');
  const preferred425 = path.join(home, 'rife-v4.25');
  const model = process.env.RIFE_MODEL || (existsSync(preferred425) ? preferred425 : path.join(home, 'rife-v4.6'));
  return { exe, model };
}

/** Blend the two pool frames around a fractional position. A hard floor/round
 *  here creates repeated frames and a visible cadence stutter at 1080p. */
export async function writePoolSample(poolDir, pool, position, dest) {
  const a = Math.max(0, Math.min(pool.length - 1, Math.floor(position)));
  const b = Math.min(pool.length - 1, a + 1), mix = Math.max(0, Math.min(1, position - a));
  if (mix <= 0.0005 || a === b) { copyFileSync(path.join(poolDir, pool[a]), dest); return { a, b: a, mix: 0 }; }
  // sharp's composite `opacity` is not applied to opaque PNG inputs in this version
  // (it silently returned the overlay frame, which stepped every retime ramps into
  // duplicates). Carry the blend weight in the overlay alpha channel instead:
  // over(base, alpha=mix) = base*(1-mix) + overlay*mix.
  const overlay = await sharp(path.join(poolDir, pool[b])).removeAlpha().ensureAlpha(mix).png().toBuffer();
  await sharp(path.join(poolDir, pool[a])).composite([{ input: overlay, blend: 'over' }]).png().toFile(dest);
  return { a, b, mix };
}

/** Source-frame positions across an open shutter for optical-flow motion blur
 *  (RSMB-style): the sampling window is `flowBlur` of the output frame interval
 *  (0.5 = 180° shutter). `speed` is source frames per output frame, so a faster
 *  section gets a wider smear and a slow-motion hold almost none — physically the
 *  same way a real shutter integrates motion. Returns `taps` evenly spaced positions. */
export function flowShutterSamples({ sourceFrame, speed, flowBlur = 0, taps = 3 } = {}) {
  const blur = Math.max(0, Math.min(1, Number(flowBlur) || 0));
  const n = Math.max(1, Math.min(9, Math.round(Number(taps) || 3)));
  if (blur <= 0.0001 || n < 2) return [Number(sourceFrame)];
  const half = 0.5 * blur * Math.max(0, Number(speed) || 0);
  if (half <= 1e-6) return [Number(sourceFrame)];
  const out = [];
  for (let i = 0; i < n; i++) out.push(Number(sourceFrame) + half * (2 * i / (n - 1) - 1));
  return out;
}

/** Shutter-integrated optical-flow motion blur (RSMB-like): average the RIFE pool
 *  samples at several fractional positions. Sequential alpha blending keeps the
 *  running mean — after adding tap k (1-based) with alpha 1/k, result = mean(taps). */
export async function writePoolAverage(poolDir, pool, positions, dest) {
  if (!positions?.length) throw new Error('writePoolAverage: positions required');
  if (positions.length === 1) return { taps: 1, ...(await writePoolSample(poolDir, pool, positions[0], dest)) };
  await writePoolSample(poolDir, pool, positions[0], dest);
  let last = { a: 0, b: 0, mix: 0 };
  for (let j = 1; j < positions.length; j++) {
    const tap = path.join(path.dirname(dest), `.flow-tap-${process.pid}-${j}.png`);
    last = await writePoolSample(poolDir, pool, positions[j], tap);
    const overlay = await sharp(tap).removeAlpha().ensureAlpha(1 / (j + 1)).png().toBuffer();
    const cur = await sharp(dest).removeAlpha().ensureAlpha(1).png().toBuffer();
    const avg = tap + '.avg.png';
    await sharp(cur).composite([{ input: overlay, blend: 'over' }]).png().toFile(avg);
    renameSync(avg, dest); rmSync(tap, { force: true });
  }
  return { taps: positions.length, last };
}

/** Shutter-style motion blur: blend each output frame toward the previous output
 *  frame (weight `amount`, 0..0.8). Iterating backwards keeps the source neighbour
 *  untouched until it has been used. This is a temporal camera-shutter mix on top
 *  of the optical-flow frames, giving Twixtor-like motion smear without re-running
 *  RIFE. Returns the number of blended frames. */
export async function applyShutterBlend(frameDir, frameCount, amount) {
  const k = Math.max(0, Math.min(0.8, Number(amount) || 0));
  if (k <= 0.001) return 0;
  let blended = 0;
  for (let i = frameCount - 1; i >= 1; i--) {
    const dest = path.join(frameDir, `frame-${String(i + 1).padStart(4, '0')}.png`);
    const prev = path.join(frameDir, `frame-${String(i).padStart(4, '0')}.png`);
    const overlay = await sharp(prev).removeAlpha().ensureAlpha(k).png().toBuffer();
    const tmp = path.join(frameDir, `.shutter-${i}.png`);
    await sharp(dest).composite([{ input: overlay, blend: 'over' }]).png().toFile(tmp);
    renameSync(tmp, dest);
    blended++;
  }
  return blended;
}

/** Full RIFE retime: dedupe -> v4.6 Vulkan interpolation -> beat curve -> integral sampling -> frames + mp4. */
export async function retimeWithRife({ video, audioTimeline, outDir, fps = 30, slowmoFactor = 0.3, dedupThreshold = DEFAULT_DEDUP_THRESHOLD, dedupe = true, factor = 4, maxFlowMae = DEFAULT_MAX_FLOW_MAE, intermediateLossless = false, preserveOutsideRamps = false, smoothCadence = false, motionBlur = 0, tta = false, flowBlur = 0, flowTaps = 3,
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
  const pairMae = framePairMae(grayFrames.slice(0, frameCount));
  const dedup = dedupe
    ? dedupeGrayFrames(grayFrames.slice(0, frameCount), dedupThreshold)
    : { unique: Array.from({ length: frameCount }, (_, i) => i), duplicateFlags: new Array(frameCount).fill(false), diffs: new Array(frameCount).fill(0), duplicates: 0 };
  for (let u = 0; u < dedup.unique.length; u++) copyFileSync(path.join(srcDir, srcFiles[dedup.unique[u]]), path.join(uniqueDir, `u-${String(u + 1).padStart(5, '0')}.png`));
  const nU = dedup.unique.length;
  // rife-ncnn-vulkan maps M outputs over N unique inputs as source = i*N/M.
  // Request M = N*factor so source = i/factor and every unique frame lands on an
  // exact integer pool index (the old (N-1)*factor+1 misaligned the samples).
  const poolCount = nU > 1 ? nU * factor : 1;
  if (nU > 1) run(rifeExe, ['-i', uniqueDir, '-o', poolDir, '-n', String(poolCount), '-m', model, '-g', '0', '-j', '1:2:2', '-f', '%08d.png', ...(tta ? ['-x', '-z'] : [])]);
  else copyFileSync(path.join(uniqueDir, 'u-00001.png'), path.join(poolDir, '00000001.png'));
  const pool = readdirSync(poolDir).filter(f => /\.(png|jpg)$/i.test(f)).sort();
  if (pool.length !== poolCount) throw new Error(`RIFE produced ${pool.length} pool frames, expected ${poolCount} (N=${nU} unique, factor ${factor})`);
  const keyframed = Array.isArray(audioTimeline?.speedKeyframes) && audioTimeline.speedKeyframes.length >= 2;
  const sourceTimebase = keyframed && audioTimeline?.timebase === 'source';
  const curve = keyframed
    ? (sourceTimebase ? buildStretchSpeedCurve(audioTimeline, { fps, duration: frameCount / fps })
      : buildKeyframeSpeedCurve(audioTimeline, { fps, duration: frameCount / fps, normalize: audioTimeline?.normalizeSpeed !== false }))
    : buildBeatSpeedCurve(audioTimeline, { fps, slowmoFactor, duration: frameCount / fps });
  // Stretch mode (source-time keyframes) produces a longer output; all other modes
  // keep the input frame count so duration stays unchanged.
  const outFrames = Number(curve.outputFrames) > 0 ? Number(curve.outputFrames) : frameCount;
  const keepOnlyRamps = Boolean(preserveOutsideRamps) && Array.isArray(curve.rampWindows) && curve.rampWindows.length > 0;
  const schedule = [];
  for (let k = 0; k < outFrames; k++) {
    const point = curve.keypoints[Math.min(k, curve.keypoints.length - 1)];
    const sourceFrame = Math.min(frameCount - 1, point.sourceTime * fps);
    const poolPos = nU > 1 ? poolIndexForSourceFrame(sourceFrame, dedup.unique, pool.length, smoothCadence) : 0;
    const dest = path.join(frameDir, `frame-${String(k + 1).padStart(4, '0')}.png`);
    // Stage 23: selective RIFE. Outside authored smooth-camera ramp windows
    // use the untouched source frame instead of a pool sample (even at 1.0x).
    // This keeps fast sword/beast/witch poses pixel-sharp with no flow ghost.
    if (keepOnlyRamps && !curve.rampWindows.some(w => point.t > w.start + 1e-9 && point.t < w.end - 1e-9)) {
      const original = Math.max(0, Math.min(frameCount - 1, Math.round(sourceFrame)));
      copyFileSync(path.join(srcDir, srcFiles[original]), dest);
      schedule.push({ out: k, t: Number(point.t.toFixed(3)), speed: point.speed, sourceTime: point.sourceTime, sourceFrame: original,
        requestedSourceFrame: Number(sourceFrame.toFixed(3)), poolFrame: Number(poolPos.toFixed(4)), poolFrameA: null, poolFrameB: null, poolMix: 0,
        sampleKind: 'original-outside-ramp' });
      continue;
    }
    const bypassThreshold = largeMotionThresholdForSpeed(point.speed, maxFlowMae);
    const bypass = largeMotionBypass(sourceFrame, pairMae, bypassThreshold);
    if (bypass.bypass) {
      const nearest = Math.max(0, Math.min(frameCount - 1, bypass.nearest));
      copyFileSync(path.join(srcDir, srcFiles[nearest]), dest);
      schedule.push({ out: k, t: Number((k / fps).toFixed(3)), speed: point.speed, sourceTime: point.sourceTime, sourceFrame: nearest,
        requestedSourceFrame: Number(sourceFrame.toFixed(3)), poolFrame: Number(poolPos.toFixed(4)), poolFrameA: null, poolFrameB: null, poolMix: 0,
        sampleKind: 'large-motion-bypass', bypassPair: bypass.pairIndex, bypassMae: Number(bypass.mae.toFixed(4)), bypassThreshold: Number(bypassThreshold.toFixed(4)) });
      continue;
    }
    // RSMB-style optical-flow motion blur: average several RIFE pool samples across
    // the open shutter. Bypassed frames above keep crisp source cuts.
    if (Number(flowBlur) > 0.0001 && Number(flowTaps) >= 2 && nU > 1) {
      const shutterSamples = flowShutterSamples({ sourceFrame, speed: point.speed, flowBlur: Number(flowBlur), taps: Number(flowTaps) });
      if (shutterSamples.length > 1) {
        const poolSamples = shutterSamples.map(sf => poolIndexForSourceFrame(sf, dedup.unique, pool.length, smoothCadence));
        const avg = await writePoolAverage(poolDir, pool, poolSamples, dest);
        schedule.push({ out: k, t: Number((k / fps).toFixed(3)), speed: point.speed, sourceTime: point.sourceTime, sourceFrame: Number(sourceFrame.toFixed(3)),
          poolFrame: Number(poolPos.toFixed(4)), poolFrameA: null, poolFrameB: null, poolMix: 0, sampleKind: 'pool-flow-blur', flowTaps: avg.taps,
          flowPositions: poolSamples.map(p => Number(p.toFixed(3))) });
        continue;
      }
    }
    // Default path: single continuous RIFE path for every output frame. The
    // smooth S-curve is the only thing changing source timing. Stage 23's
    // preserveOutsideRamps opt-in uses original frames outside these ramps.
    const blend = await writePoolSample(poolDir, pool, poolPos, dest);
    schedule.push({ out: k, t: Number((k / fps).toFixed(3)), speed: point.speed, sourceTime: point.sourceTime, sourceFrame: Number(sourceFrame.toFixed(3)),
      poolFrame: Number(poolPos.toFixed(4)), poolFrameA: blend.a, poolFrameB: blend.b, poolMix: Number(blend.mix.toFixed(4)), sampleKind: blend.mix > 0 ? 'pool-blend' : 'pool-exact' });
  }
  const shutterBlendedFrames = await applyShutterBlend(frameDir, outFrames, motionBlur);
  const retimedVideo = path.join(outDir, 'retimed.mp4');
  // Normal runs keep the compact CRF18 intermediate for compatibility. A
  // restored AI-upscale source uses lossless 4:4:4 so fine line art is not
  // compressed again before ProCompositor and the final delivery encode.
  run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-framerate', String(fps), '-i', path.join(frameDir, 'frame-%04d.png'),
    '-c:v', 'libx264', '-preset', 'veryfast', ...(intermediateLossless ? ['-crf', '0', '-pix_fmt', 'yuv444p'] : ['-pix_fmt', 'yuv420p', '-crf', '18']), '-an', retimedVideo]);
  const plan = { schema: RIFE_PLAN_SCHEMA, fps, curveMode: keyframed ? curve.mode : 'hardImpact', timebase: sourceTimebase ? 'source' : 'output',
    speedKeyframes: keyframed ? curve.keyframes : null, normalizeSpeed: keyframed ? curve.normalize : null, speedScale: keyframed ? curve.speedScale : null,
    slowmoFactor, whipFactor: curve.whipFactor, baselineSpeed: curve.baselineSpeed, rampFrames: curve.rampFrames, rampWindows: curve.rampWindows,
    preserveOutsideRamps: keepOnlyRamps, dedupThreshold, dedupe, maxFlowMae, motionBlur: Number(motionBlur) || 0, shutterBlendedFrames,
    tta: Boolean(tta), model: path.basename(model), poolRequested: poolCount,
    slowmoBypassRelax: SLOWMO_BYPASS_RELAX, slowmoBypassMaxSpeed: SLOWMO_BYPASS_MAX_SPEED, intermediateLossless, smoothCadence,
    flowBlur: Math.max(0, Math.min(1, Number(flowBlur) || 0)), flowTaps: Math.max(1, Math.min(9, Math.round(Number(flowTaps) || 3))),
    flowBlurredFrames: schedule.filter(s => s.sampleKind === 'pool-flow-blur').length,
    originalOutsideRampFrames: schedule.filter(s => s.sampleKind === 'original-outside-ramp').length, largeMotionBypassFrames: schedule.filter(s => s.sampleKind === 'large-motion-bypass').length,
    minRampGap: curve.minRampGap, factor,
    sourceFrames: frameCount, outputFrames: outFrames, outputDuration: Number((outFrames / fps).toFixed(3)),
    uniqueFrames: nU, duplicateFrames: dedup.duplicates, poolCount: pool.length, peaks: curve.peaks, schedule, curve: curve.keypoints };
  writeFileSync(path.join(outDir, 'rife-plan.json'), JSON.stringify(plan, null, 1));
  writeFileSync(path.join(outDir, 'rife-timeline.json'), JSON.stringify(curve, null, 1));
  return { plan, retimedVideo, framesDir: frameDir, frameCount: outFrames, sourceFrameCount: frameCount, uniqueFrames: nU, duplicateFrames: dedup.duplicates, poolCount: pool.length, curve };
}

async function main() {
  const args = process.argv.slice(2), value = n => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
  const video = args[0];
  if (!video || args.includes('--help') || !value('--out')) { console.log('Usage: node rife-velocity.mjs <video> --out <dir> --audio-timeline <audio-timeline.json> [--fps 30] [--slowmo-factor 0.3] [--dedup-threshold 0.003] [--no-dedupe] [--max-flow-mae 0.075] [--factor 4] [--motion-blur 0..0.8] [--flow-blur 0..1] [--flow-taps 3] [--tta] [--rife exe] [--model dir]'); console.log('Velocity timeline with "timebase":"source" and speedKeyframes in source time lengthens the output (literal slow motion); default output timebase keeps the duration.'); console.log('--flow-blur integrates the RIFE pool across an open shutter (RSMB-style optical-flow motion blur).'); return; }
  const timelinePath = value('--audio-timeline');
  const timeline = timelinePath ? JSON.parse(readFileSync(timelinePath, 'utf8')) : [];
  const result = await retimeWithRife({ video: path.resolve(video), audioTimeline: timeline, outDir: path.resolve(value('--out')), fps: Number(value('--fps') || 30),
    slowmoFactor: Number(value('--slowmo-factor') || 0.3), dedupThreshold: Number(value('--dedup-threshold') || DEFAULT_DEDUP_THRESHOLD), dedupe: !args.includes('--no-dedupe'), factor: Number(value('--factor') || 4), maxFlowMae: Number(value('--max-flow-mae') || DEFAULT_MAX_FLOW_MAE), motionBlur: Number(value('--motion-blur') || 0), flowBlur: Number(value('--flow-blur') || 0), flowTaps: Number(value('--flow-taps') || 3), preserveOutsideRamps: args.includes('--preserve-outside-ramps'), smoothCadence: args.includes('--smooth-cadence'), tta: args.includes('--tta'),
    ...(value('--rife') ? { rifeExe: value('--rife') } : {}), ...(value('--model') ? { model: value('--model') } : {}) });
  console.log(`RIFE: ${result.frameCount} frames, unique ${result.uniqueFrames}, duplicates ${result.duplicateFrames}, pool ${result.poolCount} -> ${result.retimedVideo}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch(error => { console.error('RIFE_VELOCITY_ERROR: ' + error.message); process.exitCode = 1; });
}
