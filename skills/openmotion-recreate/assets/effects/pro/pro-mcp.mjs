#!/usr/bin/env node
/** pro-mcp.mjs РІР‚вЂќ local stdio MCP server exposing the OpenMotion Pro engine to an AI agent:
 *   openmotion_pro_analyze_media  РІвЂ вЂ™ scene cuts + audio timeline + recommended montage plan
 *   openmotion_pro_build_prototype РІвЂ вЂ™ run openmotion-pro from a montage plan
 *   openmotion_pro_patch_segment  РІвЂ вЂ™ declaratively patch a timeline range, report changed clips only
 * Run: node pro-mcp.mjs   (newline-delimited JSON-RPC 2.0 over stdio). */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeAudio, buildAudioTimeline, decodeAudio } from './pro-audio.mjs';
import { buildMontagePlan, detectScenes, patchSegment, analyzeVideoScenes, resolveMediaInput, renderMontagePlan, splicePatchedSegment, MONTAGE_SCHEMA } from './pro-montage.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PRO_MCP_VERSION = '1.0.0';

export const PRO_MCP_TOOLS = [
  { name: 'openmotion_pro_analyze_media', title: 'OpenMotion Pro Р’В· Analyze Media',
    description: 'Download/analyze one or more videos and optional audio. Returns scene cuts, motion-ranked shots, the beat/section audio timeline and a recommended openmotion.montage-plan.v1 JSON.',
    inputSchema: { type: 'object', properties: { videos: { type: 'array', items: { type: 'string' }, description: 'Local paths or http(s) URLs of video clips.' },
      audio: { type: 'string', description: 'Optional local audio path or URL.' }, fps: { type: 'number' }, threshold: { type: 'number' }, audioTimeline: { type: 'object', description: 'Optional pre-computed openmotion.audio-timeline.v1 to reuse.' } }, required: ['videos'] } },
  { name: 'openmotion_pro_build_prototype', title: 'OpenMotion Pro Р’В· Build Prototype',
    description: 'Build an AMV prototype from a montage plan with openmotion-pro (matting, RIFE speed ramps, custom backgrounds, mid-ground layers, QA self-healing). Returns paths + the pro manifest.',
    inputSchema: { type: 'object', properties: { planPath: { type: 'string' }, plan: { type: 'object' }, outDir: { type: 'string' }, width: { type: 'number' }, fps: { type: 'number' }, matting: { enum: ['auto', 'none'] }, style: { enum: ['default', 'cyberpunk', 'vhs', 'romantic'] }, velocity: { enum: ['auto', 'off'] }, maxHeal: { type: 'number' }, audio: { type: 'string' }, render: { type: 'boolean', description: 'false = only write the plan and return the resolved command' } }, required: ['outDir'] } },
  { name: 'openmotion_pro_patch_segment', title: 'OpenMotion Pro Р’В· Patch Segment',
    description: 'Edit a time range of an existing montage plan (preset, custom background, rim light, effects, speed) and get the minimal set of clips to re-render (segment-only splice).',
    inputSchema: { type: 'object', properties: { planPath: { type: 'string' }, outPath: { type: 'string' }, from: { type: 'number' }, to: { type: 'number' }, preset: { type: 'string' },
      background: { type: 'string', description: 'New custom background asset path for the segment.' }, rimIntensity: { type: 'number' },
      effects: { type: 'object', additionalProperties: true }, speed: { type: 'object', additionalProperties: true }, intensity: { type: 'number' } }, required: ['planPath', 'from', 'to'] } },
];

function loadPlan(args) {
  if (args.plan && typeof args.plan === 'object') return args.plan;
  if (args.planPath && existsSync(args.planPath)) return JSON.parse(readFileSync(args.planPath, 'utf8'));
  throw new Error('planPath or plan object is required');
}

async function download(url, dir) {
  const res = await fetch(url); if (!res.ok) throw new Error('download failed: ' + res.status + ' ' + url);
  const filename = 'media-' + createHash('sha1').update(url).digest('hex').slice(0, 10) + (path.extname(new URL(url).pathname) || '.mp4');
  const target = path.join(dir, filename); writeFileSync(target, Buffer.from(await res.arrayBuffer())); return target;
}

export async function callProTool(name, args = {}) {
  if (name === 'openmotion_pro_analyze_media') {
    const videos = Array.isArray(args.videos) ? args.videos : []; if (!videos.length) throw new Error('videos[] is required');
    const workDir = args.workDir || path.join(os.tmpdir(), 'openmotion-pro-analyze'); mkdirSync(workDir, { recursive: true });
    const ffmpeg = process.env.HYPERFRAMES_FFMPEG_PATH || 'ffmpeg';
    const shots = [], reports = [];
    for (const item of videos) {
      const src = await resolveMediaInput(item, workDir);
      if (!existsSync(src)) throw new Error('video not found: ' + src);
      const detection = analyzeVideoScenes(src, { ffmpeg, threshold: args.threshold ?? 0.28, fps: args.fps ?? 30 });
      reports.push({ source: src, duration: detection.duration, cuts: detection.cuts, scenes: detection.scenes.length });
      for (const scene of detection.scenes) shots.push({ source: src, start: scene.start, end: scene.end, score: scene.score });
    }
    let timeline = args.audioTimeline;
    if (!timeline && args.audio) {
      const audio = await resolveMediaInput(args.audio, workDir);
      timeline = buildAudioTimeline(analyzeAudio(decodeAudio(audio, ffmpeg), 44100));
    }
    if (!timeline) timeline = buildAudioTimeline({ duration: Math.max(...shots.map(s => s.end), 1), onsets: { low: [], mid: [], high: [] }, sections: [{ type: 'steady', start: 0, end: Math.max(...shots.map(s => s.end), 1) }], bpm: 120, beats: [] });
    const plan = buildMontagePlan(timeline, shots, { fps: args.fps ?? 30 });
    return { schema: 'openmotion.pro-analyze-media.v1', videos: reports, audioTimeline: timeline, plan };
  }
  if (name === 'openmotion_pro_build_prototype') {
    const plan = loadPlan(args); if (plan.schema !== MONTAGE_SCHEMA) throw new Error('expected ' + MONTAGE_SCHEMA);
    const outDir = path.resolve(args.outDir); mkdirSync(outDir, { recursive: true });
    const planPath = path.join(outDir, 'montage-plan.json'); writeFileSync(planPath, JSON.stringify(plan, null, 1));
    const workDir = path.join(outDir, 'work');
    if (args.render === false) return { schema: 'openmotion.pro-build-prototype.v1', planPath, rendered: false };
    const started = Date.now();
    const result = await renderMontagePlan(plan, { workDir, width: args.width ?? 1280, fps: args.fps ?? plan.fps ?? 30, matting: args.matting ?? 'auto', style: args.style ?? 'default', audio: args.audio ?? null, maxHeal: args.maxHeal ?? 3 });
    return { schema: 'openmotion.pro-build-prototype.v1', planPath, video: result.video, renderedClipIds: result.renderedClipIds, cachedClipIds: result.cachedClipIds, elapsedMs: Date.now() - started, segments: result.segments };
  }
  if (name === 'openmotion_pro_patch_segment') {
    if (!args.planPath) throw new Error('planPath is required');
    const plan = JSON.parse(readFileSync(args.planPath, 'utf8'));
    const patch = { from: args.from, to: args.to, ...(args.preset ? { preset: args.preset } : {}), ...(args.background !== undefined ? { background: args.background } : {}),
      ...(args.rimIntensity !== undefined ? { rimIntensity: args.rimIntensity } : {}), ...(args.effects ? { effects: args.effects } : {}), ...(args.speed ? { speed: args.speed } : {}), ...(args.intensity !== undefined ? { intensity: args.intensity } : {}) };
    const outPath = args.outPath || args.planPath;
    const workDir = args.workDir || path.join(path.dirname(outPath), 'work');
    if (args.render === false) { const r = patchSegment(plan, patch); writeFileSync(outPath, JSON.stringify(r.plan, null, 1)); return { schema: 'openmotion.pro-patch-segment.v1', planPath: outPath, revision: r.plan.revision, changedClipIds: r.changedClipIds, changedRange: r.changedRange, rerender: r.rerender }; }
    const result = await splicePatchedSegment(plan, patch, { workDir, width: args.width ?? 1280, fps: args.fps ?? plan.fps ?? 30, matting: args.matting ?? 'auto', style: args.style ?? 'default', audio: args.audio ?? null, maxHeal: args.maxHeal ?? 3 });
    writeFileSync(outPath, JSON.stringify(result.plan, null, 1));
    return { schema: 'openmotion.pro-patch-segment.v1', planPath: outPath, revision: result.plan.revision, changedClipIds: result.changedClipIds, video: result.video, elapsedMs: result.elapsedMs, renderedClipIds: result.renderedClipIds ?? [], cachedClipIds: result.cachedClipIds ?? [], rerender: 'segment-only' };
  }  throw new Error('Unknown tool: ' + name);
}

async function serveStdio() {
  let buffer = '';
  for await (const chunk of process.stdin) {
    buffer += chunk.toString(); let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim(); buffer = buffer.slice(index + 1); if (!line) continue;
      let message; try { message = JSON.parse(line); } catch { continue; }
      const { id, method, params } = message;
      if (method === 'notifications/initialized') continue;
      let response;
      try {
        if (method === 'initialize') response = { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'openmotion-pro', version: PRO_MCP_VERSION } };
        else if (method === 'tools/list') response = { tools: PRO_MCP_TOOLS };
        else if (method === 'tools/call') { const output = await callProTool(params.name, params.arguments ?? {}); response = { content: [{ type: 'text', text: JSON.stringify(output) }], isError: false }; }
        else if (method === 'ping') response = {};
        else { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } }) + '\n'); continue; }
      } catch (error) { response = { content: [{ type: 'text', text: String(error?.message ?? error) }], isError: true }; }
      if (id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: response }) + '\n');
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) serveStdio().catch(error => { console.error('PRO_MCP_ERROR: ' + error.message); process.exitCode = 1; });


