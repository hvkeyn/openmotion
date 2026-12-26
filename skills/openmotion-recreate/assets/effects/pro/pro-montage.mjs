#!/usr/bin/env node
/** pro-montage.mjs вЂ” multi-clip montage planner: scene cuts (FFmpeg scene filter) + motion ranking,
 * beat/section-aware slotting, declarative openmotion.montage-plan.v1 and point edits (patchSegment). */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveTimelineAt } from './pro-presets.mjs';

export const MONTAGE_SCHEMA = 'openmotion.montage-plan.v1';
export const PRESET_ENERGY = { hardImpact: 'fast', neonAnime: 'fast', cyberpunkChromatic: 'fast', parallax25D: 'calm', smoothFlow: 'calm', softRomantic: 'calm', vhsRetro: 'mid' };

/** Split [0,duration] at scene cut times into shots (min length guard). */
export function buildScenes(duration, cuts, minLen = 0.35) {
  const points = [...new Set(cuts.filter(t => t > minLen && t < duration - minLen))].sort((a, b) => a - b);
  const scenes = []; let start = 0;
  for (const cut of points) { if (cut - start >= minLen) { scenes.push({ start: Number(start.toFixed(3)), end: Number(cut.toFixed(3)) }); start = cut; } }
  if (duration - start > 0.05) scenes.push({ start: Number(start.toFixed(3)), end: Number(duration.toFixed(3)) });
  return scenes;
}

/** Parse FFmpeg scene-change timestamps from the `scene` filter stderr (`pts_time:...`). */
export function parseSceneTimes(stderr) {
  const times = new Set();
  for (const match of String(stderr).matchAll(/pts_time:([0-9.]+)/g)) times.add(Number(Number(match[1]).toFixed(3)));
  return [...times].sort((a, b) => a - b);
}

/** Run FFmpeg scene detection for one video. Returns [{start,end}]. */
export function detectScenes(video, { ffmpeg = process.env.HYPERFRAMES_FFMPEG_PATH || 'ffmpeg', threshold = 0.28, duration } = {}) {
  const ffprobe = process.env.HYPERFRAMES_FFPROBE_PATH || 'ffprobe';
  const durationSec = duration ?? Number(spawnSync(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', video], { encoding: 'utf8' }).stdout.trim() || 0);
  const probe = spawnSync(ffmpeg, ['-hide_banner', '-i', video, '-vf', `select='gt(scene,${threshold})',showinfo`, '-an', '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const cuts = parseSceneTimes(probe.stderr);
  return { duration: Number(Number(durationSec).toFixed(3)), cuts, scenes: buildScenes(Number(durationSec), cuts) };
}

/** Motion score from small grayscale frames: mean normalized frame difference over the range. */
export function motionScore(grayFrames, width, height, fps, start, end) {
  const size = width * height, from = Math.max(0, Math.floor(start * fps)), to = Math.min(grayFrames.length, Math.ceil(end * fps));
  let sum = 0, n = 0;
  for (let i = Math.max(1, from + 1); i < to; i++) {
    const a = grayFrames[i], b = grayFrames[i - 1]; if (!a || !b) continue;
    let d = 0; for (let j = 0; j < size; j++) d += Math.abs(a[j] - b[j]);
    sum += d / size / 255; n++;
  }
  return n ? Number((sum / n).toFixed(5)) : 0;
}

/** Build a beat/section-driven montage plan from an audio timeline and ranked shot candidates.
 * shots: [{ source, start, end, score?, mid?, customBg? }] sorted by score descending internally. */
export function buildMontagePlan(audioTimeline, shots = [], options = {}) {
  const entries = Array.isArray(audioTimeline) ? audioTimeline : (audioTimeline?.timeline ?? []);
  const duration = Number(options.duration ?? audioTimeline?.duration ?? Math.max(...entries.map(e => e.end || 0), 0));
  const fps = options.fps ?? 30;
  const pool = shots.length ? shots : [{ source: options.source ?? 'input.mp4', start: 0, end: duration, score: 0.5 }];
  // resolution change points (0.05 s scan): highest-priority active timeline entry wins.
  const slotEdges = new Set([0, duration]);
  for (let t = 0; t < duration; t += 0.05) { if (resolveTimelineAt(entries, t)?.preset !== resolveTimelineAt(entries, t + 0.05)?.preset) slotEdges.add(Number(Math.min(duration, t + 0.05).toFixed(2))); }
  for (const e of entries) { if (e.start >= 0 && e.start < duration) slotEdges.add(Number(e.start.toFixed(2))); if (e.end > 0 && e.end < duration) slotEdges.add(Number(e.end.toFixed(2))); }
  const edges = [...slotEdges].sort((a, b) => a - b);
  const slots = [];
  for (let i = 0; i < edges.length - 1; i++) { const a = edges[i], b = edges[i + 1]; if (b - a > 0.04) slots.push({ start: a, end: b, entry: resolveTimelineAt(entries, (a + b) / 2) }); }
  // merge tiny same-preset neighbours, then split drop/fast slots into action cuts of <= 1.5 s
  const merged = []; for (const s of slots) { const last = merged[merged.length - 1]; if (last && last.entry.preset === s.entry.preset && s.start - last.end < 0.03) last.end = s.end; else merged.push({ ...s }); }
  const chunks = [];
  for (const s of merged) {
    const fast = PRESET_ENERGY[s.entry.preset] === 'fast';
    const maxLen = fast ? 1.2 : 3.0, len = s.end - s.start;
    const n = Math.max(1, Math.ceil(len / maxLen));
    for (let k = 0; k < n; k++) { const a = s.start + (len * k) / n, b = s.start + (len * (k + 1)) / n; chunks.push({ start: Number(a.toFixed(3)), end: Number(b.toFixed(3)), preset: s.entry.preset, intensity: s.entry.intensity ?? 1, triggerBand: s.entry.triggerBand ?? 'none' }); }
  }
  const ranked = [...pool].sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const calm = [...ranked].reverse();
  const used = new Map(); const clips = [];
  let customBgAssigned = false;
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i], fast = PRESET_ENERGY[c.preset] === 'fast';
    const order = fast ? ranked : calm; const shot = order[i % order.length];
    const usedCount = used.get(shot.source) ?? 0; used.set(shot.source, usedCount + 1);
    const shotDuration = Math.max(0.1, shot.end - shot.start);
    const want = c.end - c.start;
    let srcStart = shot.start + (usedCount * 0.37) % Math.max(0.1, shotDuration * 0.5);
    if (srcStart + want > shot.end) srcStart = Math.max(shot.start, shot.end - want);
    const clip = { id: 'clip-' + String(i + 1).padStart(3, '0'), source: shot.source, sourceStart: Number(srcStart.toFixed(3)), sourceEnd: Number(Math.min(shot.end, srcStart + want).toFixed(3)),
      timelineStart: c.start, timelineEnd: c.end, preset: c.preset, intensity: c.intensity, triggerBand: c.triggerBand,
      speed: { mode: fast ? 'auto' : 'off', slowmoFactor: options.slowmoFactor ?? 0.3 },
      background: shot.customBg && !customBgAssigned ? { mode: 'custom', asset: shot.customBg } : { mode: 'source' },
      effects: { rimIntensity: fast ? 0.35 : 0.25, midTexture: shot.mid ?? null, grain: c.preset === 'vhsRetro' ? 0.085 : 0.008 } };
    if (clip.background.mode === 'custom') customBgAssigned = true;
    clips.push(clip);
  }
  const presetCounts = clips.reduce((m, c) => ((m[c.preset] = (m[c.preset] ?? 0) + 1), m), {});
  const hud = { enabled: false, theme: 'endfield', title: '', subtitle: '', showBeatMeter: true, showCrosshair: true, ...(options.hud ?? {}) };
  return { schema: MONTAGE_SCHEMA, fps, duration, resolution: options.resolution ?? null, audioTimeline: options.audioTimelineRef ?? null,
    clips, timeline: clips.map(c => ({ preset: c.preset, start: c.timelineStart, end: c.timelineEnd, peak: c.timelineStart, intensity: c.intensity, triggerBand: c.triggerBand })),
    presetCounts, hud, notes: ['declarative plan: each clip owns source range, preset, speed, background and shader effects'] };
}

/** Patch timeline [from,to) in place (returns a new plan) and report only the affected clips for a segment-only re-render. */
export function patchSegment(plan, patch) {
  const from = Number(patch.from ?? patch.start ?? 0), to = Number(patch.to ?? patch.end ?? plan.duration);
  const next = structuredClone(plan), changed = [];
  for (const clip of next.clips ?? []) {
    const overlap = clip.timelineStart < to && clip.timelineEnd > from; if (!overlap) continue;
    if (patch.preset) clip.preset = patch.preset;
    if (patch.background !== undefined) clip.background = typeof patch.background === 'string' ? { mode: 'custom', asset: patch.background } : { ...(clip.background ?? {}), ...patch.background };
    if (patch.rimIntensity !== undefined) clip.effects = { ...(clip.effects ?? {}), rimIntensity: patch.rimIntensity };
    if (patch.effects) clip.effects = { ...(clip.effects ?? {}), ...patch.effects };
    if (patch.speed) clip.speed = { ...(clip.speed ?? {}), ...patch.speed };
    if (patch.intensity !== undefined) clip.intensity = patch.intensity;
    if (patch.effects?.hud) next.hud = { ...(next.hud ?? {}), ...patch.effects.hud };
    changed.push(clip.id);
  }
  if (patch.hud) next.hud = { ...(next.hud ?? {}), ...patch.hud };
  next.revision = (plan.revision ?? 1) + 1;
  next.timeline = next.clips.map(c => ({ preset: c.preset, start: c.timelineStart, end: c.timelineEnd, peak: c.timelineStart, intensity: c.intensity, triggerBand: c.triggerBand }));
  const changedRange = changed.length ? { start: Math.min(...next.clips.filter(c => changed.includes(c.id)).map(c => c.timelineStart)), end: Math.max(...next.clips.filter(c => changed.includes(c.id)).map(c => c.timelineEnd)) } : null;
  return { plan: next, changedClipIds: changed, changedRange, rerender: changed.length ? 'segment-only' : 'none' };
}

/** Write a montage plan from the CLI: node pro-montage.mjs --audio-timeline <json> --shots <json> --out <plan.json>. */
async function main() {
  const args = process.argv.slice(2), value = n => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
  const timelinePath = value('--audio-timeline'), shotsPath = value('--shots'), out = value('--out');
  if (!timelinePath || !out) { console.log('Usage: node pro-montage.mjs --audio-timeline <audio-timeline.json> [--shots <shots.json>] --out <montage-plan.json> [--fps 30]'); return; }
  const timeline = JSON.parse(readFileSync(timelinePath, 'utf8'));
  const shots = shotsPath && existsSync(shotsPath) ? JSON.parse(readFileSync(shotsPath, 'utf8')) : [];
  const plan = buildMontagePlan(timeline, shots, { fps: Number(value('--fps') || 30), slowmoFactor: Number(value('--slowmo-factor') || 0.3), audioTimelineRef: timelinePath });
  writeFileSync(out, JSON.stringify(plan, null, 1));
  console.log(`montage plan: ${plan.clips.length} clips, presets ${JSON.stringify(plan.presetCounts)} -> ${out}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) main();

// --- Stage 14.5: real motion scoring, URL media cache, multiclip executor helpers ---
import { createHash } from 'node:crypto';
import { mkdirSync as __mkdir, readdirSync as __readdir } from 'node:fs';

/** Decode small grey frames for motion scoring (FFmpeg rawvideo). */
export function graySamples(video, { ffmpeg = process.env.HYPERFRAMES_FFMPEG_PATH || 'ffmpeg', fps = 30, width = 32, height = 18 } = {}) {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', video, '-vf', `fps=${fps},scale=${width}:${height},format=gray`, '-f', 'rawvideo', '-'], { encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) return [];
  const size = width * height, frames = [];
  for (let i = 0; i + size <= r.stdout.length; i += size) frames.push(new Uint8Array(r.stdout.subarray(i, i + size)));
  return frames;
}

/** Scene detection + per-scene motion score (mean grey frame diff, 32x18 samples). */
export function analyzeVideoScenes(video, options = {}) {
  const fps = options.fps ?? 30;
  const detection = detectScenes(video, options);
  const gray = graySamples(video, { ...options, fps });
  const scenes = detection.scenes.map(s => ({ ...s, score: motionScore(gray, 32, 18, fps, s.start, s.end) }));
  return { ...detection, scenes };
}

/** Resolve a local path or http(s) URL. Downloads are cached under <workDir>/downloads (yt-dlp, then fetch). */
export async function resolveMediaInput(item, workDir, options = {}) {
  if (!/^https?:\/\//i.test(item)) return item;
  const dir = path.join(workDir, 'downloads'); __mkdir(dir, { recursive: true });
  const hash = createHash('sha1').update(item).digest('hex').slice(0, 12);
  const existing = __readdir(dir).find(name => name.startsWith(hash + '.')); if (existing) return path.join(dir, existing);
  if (options.ytdlp !== false) {
    const yt = spawnSync('yt-dlp', ['--no-playlist', '-o', path.join(dir, hash + '.%(ext)s'), '--print', 'after_move:filepath', item], { encoding: 'utf8', windowsHide: true });
    if (yt.status === 0) { const line = (yt.stdout || '').trim().split('\n').pop(); if (line && existsSync(line)) return line; }
  }
  const res = await fetch(item); if (!res.ok) throw new Error('download failed: ' + res.status);
  const target = path.join(dir, hash + (path.extname(new URL(item).pathname) || '.mp4')); writeFileSync(target, Buffer.from(await res.arrayBuffer())); return target;
}

/** Deterministic cache key for a rendered segment (clip fields that affect pixels). */
export function segmentSignature(clip, extra = {}) {
  return createHash('sha1').update(JSON.stringify({ source: clip.source, a: clip.sourceStart, b: clip.sourceEnd, preset: clip.preset, speed: clip.speed,
    background: clip.background, effects: clip.effects, intensity: clip.intensity, w: extra.width, fps: extra.fps, matting: extra.matting, style: extra.style,
    cacheVersion: 2, hud: extra.hud ?? null })).digest('hex').slice(0, 12);
}
export function segmentFile(workDir, clip, signature) { return path.join(workDir, 'segments', `clip-${clip.id}-${signature}.mp4`); }

/** FFmpeg args to concat uniform segments and mux the shared audio track. */
export function buildConcatArgs(segmentFiles, listFile, outFile, audio, { fps = 30, width = 1280, height = 720 } = {}) {
  writeFileSync(listFile, segmentFiles.map(f => `file '${f.replace(/'/g, "'\\''")}'`).join('\n'));
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile];
  if (audio) args.push('-i', audio, '-map', '0:v:0', '-map', '1:a:0', '-c:a', 'aac', '-shortest');
  args.push('-vf', `fps=${fps},scale=${width}:${height}:flags=lanczos,setsar=1`, '-c:v', 'libx264', '-crf', '18', '-preset', 'medium', '-pix_fmt', 'yuv420p', outFile);
  return args;
}

/** Render every clip via the injected renderClip callback, caching by segmentSignature. Then concat + mux. */
export async function renderMontagePlan(plan, { workDir, width = 1280, height = 720, fps = plan.fps ?? 30, matting = 'auto', style = 'default', audio = null, renderClip = defaultRenderClip, concat, maxHeal = 3, ffmpeg = process.env.HYPERFRAMES_FFMPEG_PATH || 'ffmpeg', force = false } = {}) {
  const segments = path.join(workDir, 'segments'); __mkdir(segments, { recursive: true });
  const files = []; const rendered = [], cached = [];
  for (const clip of plan.clips) {
    const sig = segmentSignature(clip, { width, fps, matting, style, hud: plan.hud ?? null }); const file = segmentFile(workDir, clip, sig);
    if (!force && existsSync(file)) cached.push(clip.id); else { await renderClip(clip, { file, sig, workDir, width, height, fps, matting, style, maxHeal, hud: plan.hud ?? null }); rendered.push(clip.id); }
    files.push(file);
  }
  const outFile = path.join(workDir, 'prototype.mp4'), listFile = path.join(workDir, 'concat-list.txt');
  if (typeof concat === 'function') await concat(files, outFile, audio); else { const a = spawnSync(ffmpeg, buildConcatArgs(files, listFile, outFile, audio, { fps, width, height }), { encoding: 'utf8' }); if (a.status !== 0) throw new Error('concat failed: ' + String(a.stderr).slice(0, 300)); }
  return { schema: 'openmotion.montage-render.v1', cacheVersion: 2, video: outFile, segments: files, renderedClipIds: rendered, cachedClipIds: cached };
}

/** Re-render only patched clips, reuse the rest from cache, then concat + mux. */
export async function splicePatchedSegment(plan, patch, options) {
  const started = Date.now(); const result = patchSegment(plan, patch);
  if (!result.changedClipIds.length) return { plan: result.plan, changedClipIds: [], video: options?.existingVideo ?? null, elapsedMs: Date.now() - started };
  const render = await renderMontagePlan(result.plan, { ...options, workDir: options.workDir, forceSegments: undefined });
  const allIds = new Set(result.plan.clips.map(c => c.id));
  return { plan: result.plan, changedClipIds: result.changedClipIds, renderedClipIds: render.renderedClipIds, cachedClipIds: render.cachedClipIds, video: render.video, elapsedMs: Date.now() - started };
}

/** Default GPU executor: one openmotion-pro run per clip with its own range/preset/speed/background/mid/rim. */
export async function defaultRenderClip(clip, opts = {}) {
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), 'openmotion-pro.mjs');
  const args = [cli, '--video', clip.source, '--out', opts.file, '--fps', String(opts.fps ?? 30), '--width', String(opts.width ?? 1280),
    '--matting', opts.matting ?? 'auto', '--style', opts.style ?? 'default', '--max-heal', String(opts.maxHeal ?? 3),
    '--work-dir', path.join(opts.workDir, 'clip-work', clip.id)];
  if (clip.sourceStart !== undefined && clip.sourceStart !== null) args.push('--start', String(clip.sourceStart));
  if (clip.sourceEnd !== undefined && clip.sourceEnd !== null) args.push('--duration', String(clip.sourceEnd - clip.sourceStart));
  if (clip.preset) args.push('--preset', clip.preset);
  if (clip.speed?.mode === 'auto') args.push('--velocity', 'auto', '--slowmo-factor', String(clip.speed.slowmoFactor ?? 0.3)); else args.push('--velocity', 'off');
  if (clip.effects?.rimIntensity !== undefined && clip.effects?.rimIntensity !== null) args.push('--rim', String(clip.effects.rimIntensity));
  if (clip.background?.mode === 'custom' && clip.background.asset) args.push('--custom-bg', clip.background.asset);
  if (clip.effects?.midTexture) args.push('--mid-texture', clip.effects.midTexture);
  if (opts.hud?.enabled) { const hudFile = path.join(opts.workDir, 'clip-work', clip.id, 'hud.json'); __mkdir(path.dirname(hudFile), { recursive: true }); writeFileSync(hudFile, JSON.stringify(opts.hud, null, 1)); args.push('--hud', hudFile); }
  const r = spawnSync(process.execPath, args, { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('defaultRenderClip failed for ' + clip.id + ' (exit ' + r.status + ')');
  return opts.file;
}
