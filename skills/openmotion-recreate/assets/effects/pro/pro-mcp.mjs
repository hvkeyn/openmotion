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
import { listHelp, readHelp, searchHelp, addHelpNote, HELP_SCHEMA } from './pro-help.mjs';
import { PRO_PRESETS, PRO_STYLES } from './pro-presets.mjs';
import { upscaleVideo, UPSCALE_MODEL } from './pro-upscale.mjs';
import { buildAmvSfxCues, suggestAmvAccents, detectAmvCuts } from './pro-amv.mjs';
import { generateSfx, generateSfxPack, listSynthRecipes } from './pro-sfx-synth.mjs';
import { generateSfxAiBatch, generateSfxAiExamplePack, stableAudioStatus, SFX_AI_EXAMPLES, SFX_AI_SETUP, SFX_AI_LICENSE, SFX_AI_PROVIDER, SFX_AI_MODEL } from './pro-sfx-ai.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PRO_MCP_VERSION = '1.8.0';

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

  { name: 'openmotion_pro_help', title: 'OpenMotion Pro · Help',
    description: 'Extensible help for the Pro MCP: list/read/search Markdown topics, or add a persistent lesson note (action=add_note). Also exposed as MCP resources openmotion://pro/help/<slug>.',
    inputSchema: { type: 'object', properties: { action: { enum: ['list', 'read', 'search', 'add_note'] }, topic: { type: 'string' }, query: { type: 'string' }, limit: { type: 'number' },
      title: { type: 'string' }, body: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } } } } },
  { name: 'openmotion_pro_list_presets', title: 'OpenMotion Pro · List Presets',
    description: 'List all OpenMotion Pro presets and styles with descriptions (beat, glitch, epic, flow, enhancement and clean edits).',
    inputSchema: { type: 'object', properties: {} } },
  { name: 'openmotion_pro_probe_media', title: 'OpenMotion Pro · Probe Media',
    description: 'Probe a local video/audio file or URL with ffprobe: duration, width/height, fps, bitrate, codecs, size.',
    inputSchema: { type: 'object', properties: { source: { type: 'string' }, workDir: { type: 'string' } }, required: ['source'] } },
  { name: 'openmotion_pro_matte', title: 'OpenMotion Pro · Matte Layers',
    description: 'Run pro-matting (isnet-anime auto + coverage fallback, birefnet-general-lite quality fallback, depth map, clean background plate) on a video range. Returns the layers manifest.',
    inputSchema: { type: 'object', properties: { video: { type: 'string' }, outDir: { type: 'string' }, start: { type: 'number' }, duration: { type: 'number' }, fps: { type: 'number' }, width: { type: 'number' }, model: { type: 'string' }, depth: { type: 'boolean' }, dilate: { type: 'number' } }, required: ['video', 'outDir'] } },
  { name: 'openmotion_pro_upscale', title: 'OpenMotion Pro · Anime Upscale',
    description: 'Real-ESRGAN realesr-animevideov3 x2 → Lanczos to width, lossless 4:4:4 intermediate (before matting/RIFE).',
    inputSchema: { type: 'object', properties: { video: { type: 'string' }, outDir: { type: 'string' }, fps: { type: 'number' }, width: { type: 'number' }, scale: { type: 'number' }, model: { type: 'string' }, dedupe: { type: 'boolean' } }, required: ['video', 'outDir'] } },
  { name: 'openmotion_pro_inspect_run', title: 'OpenMotion Pro · Inspect Run',
    description: 'Read a Pro work directory: manifest, QA final report summary, preflight/heal state, timings, matting/velocity/upscale info.',
    inputSchema: { type: 'object', properties: { workDir: { type: 'string' } }, required: ['workDir'] } },
  { name: 'openmotion_pro_render_clip', title: 'OpenMotion Pro · Render Clip',
    description: 'Render one clip through the full openmotion-pro pipeline (matting, depth, RIFE keyframed ramps, motion blur, presets incl. invertImpact/monoImpact/amvSfx, Lightroom/Adobe-style grading via timeline overrides (exposure/whites/blacks/dehaze/texture, RGB tone curves, 8-band HSL mixer, 3-way color grading), customBg, midTexture, rim, HUD, echo/trail, SFX cues incl. bundled CC0 bank with ducking envelope + stems, preflight/self-heal, QA incl. temporal cadence). Returns QA summary + timings.',
    inputSchema: { type: 'object', properties: { video: { type: 'string' }, out: { type: 'string' }, audio: { type: 'string' }, sfx: { type: ['object', 'string'], description: 'SFX cue JSON ({ cues: [{ t, file, gainDb?, pan?, trimStart?, duration?, fadeInMs?, fadeOutMs?, pitch?, duckDb?, duckAttackMs?, duckReleaseMs? }] }) or a local path; file may use @whoosh-fast/@impact/@bell/... from the bundled CC0 bank.' }, start: { type: 'number' }, duration: { type: 'number' }, fps: { type: 'number' }, width: { type: 'number' }, style: { type: 'string' }, preset: { type: 'string' }, matting: { enum: ['auto', 'none'] }, velocity: { enum: ['auto', 'off'] }, upscale: { enum: ['auto', 'off'] }, slowmoFactor: { type: 'number' }, motionBlur: { type: 'number', minimum: 0, maximum: 0.8 }, trail: { type: 'number', minimum: 0, maximum: 0.95, description: 'Temporal echo/trail strength (screen blend of the previous composed frame with decay).' }, trailShift: { type: ['array', 'string'], description: 'Echo uv shift [x,y] or "x,y" (-0.2..0.2) for a directional trail.' }, trailGain: { type: 'number', minimum: 0, maximum: 1, description: 'Brightness of the echoed previous frame before the screen blend (default 0.65; lower = subtler trail).' }, sfxStems: { type: 'boolean', description: 'Also write sfx-only and base-ducked stems under workDir/sfx-stems.' }, cadence: { type: 'boolean', description: 'Temporal cadence audit in QA (default true); false skips it.' }, maxHeal: { type: 'number' }, rim: { type: 'number' }, materialGrade: { type: 'string' }, customBg: { type: 'string' }, midTexture: { type: 'string' }, hud: { type: ['object', 'string'] }, timeline: { type: ['object', 'string'], description: 'Audio timeline. Optional overrides:{preset:{...}} tunes grading per preset (Legacy: temperature/tint/lift/gamma/gain/highlights/shadows/vibrance/hue/splitShadow/splitHighlight/colorLutPreset; Stage 40: exposureEv, whites, blacks, dehaze, texture, toneCurve/toneCurveR/G/B, toneCurveRegions, hslHue/hslSaturation/hslLuminance, colorGradeShadow/Midtone/Highlight, colorGradeBlending/Balance). See color-systems help.' }, velocityTimeline: { type: ['object', 'string'], description: 'speedKeyframes in output time (duration-preserving) or add timebase:"source" for literal Twixtor stretch slow motion (output gets longer).' }, rifeModel: { type: 'string', description: 'RIFE model directory name beside the binary (rife-v4.25 default; rife-v4.6, rife-anime ...).' }, rifeTta: { type: 'boolean', description: 'Spatial+temporal test-time augmentation (-x -z) for older models; not recommended with v4.25.' }, flowBlur: { type: 'number', minimum: 0, maximum: 1, description: 'Optical-flow motion blur (RSMB-style): integrates the RIFE pool across an open shutter (0.5 = 180 degrees). Needs velocity auto.' }, flowTaps: { type: 'number', minimum: 2, maximum: 9, description: 'Number of RIFE pool samples averaged for flowBlur (default 3).' }, preflight: { type: 'boolean' }, smoothCadence: { type: 'boolean' }, workDir: { type: 'string' }, model: { type: 'string' }, noDedupe: { type: 'boolean' }, noLetterbox: { type: 'boolean' }, losslessFrames: { type: 'boolean' } }, required: ['video', 'out'] } },
  { name: 'openmotion_pro_synth_sfx', title: 'OpenMotion Pro - Synthesize SFX', description: 'Procedurally synthesize original SFX with no external samples: whoosh-air/whoosh-heavy, slash, sword-draw, metal-clash, impact-sub, punch, sub-drop, riser, reverse-whoosh, braam, black-flash-boom, glitch, sparkle, bell, snap. list returns recipes with category, duration, syncAt (fraction where the transient/peak lands), bpmRange and tags. generate writes one WAV (tune duration/seed/key/peak); pack writes all or selected recipes plus a manifest with sync points. Use generated sounds directly in cue sheets as file "@synth:<recipe>" (generated and cached on demand).', inputSchema: { type: 'object', properties: { action: { enum: ['list', 'generate', 'pack'] }, recipe: { type: 'string' }, recipes: { type: 'array', items: { type: 'string' } }, out: { type: 'string' }, outDir: { type: 'string' }, duration: { type: 'number' }, seed: { type: 'number' }, key: { type: 'number', description: 'Tonal foundation in Hz for impact-sub/punch/sub-drop/braam/bell.' }, peak: { type: 'number' } }, required: ['action'] } },
  { name: 'openmotion_pro_generate_sfx', title: 'OpenMotion Pro - Generate Realistic SFX (Stable Audio 3)',
    description: 'Generate realistic sound effects locally with the official Stable Audio 3 Small-SFX TFLite runtime (433M, up to 120 s, CPU on Windows/Linux/macOS). Requires a user-installed stable-audio-3 optimized/tflite backend (OPENMOTION_SA3_HOME); model weights are not bundled and remain under the Stability AI Community License. Actions: examples (prompt templates + setup), status (availability + licence), generate (prompt -> trimmed/normalised 48 kHz stereo WAV with syncAt; variants 1-8, deterministic names and caching), pack (all or selected prompt templates into outDir). Use returned file paths in SFX cue JSON for render_clip.sfx.',
    inputSchema: { type: 'object', properties: { action: { enum: ['examples', 'status', 'generate', 'pack'] }, prompt: { type: 'string', description: 'English prompt describing material, action, perspective and tail; avoid music/vocals.' }, negativePrompt: { type: 'string', description: 'Optional negative prompt; only used when cfg != 1.' }, duration: { type: 'number', minimum: 0.75, maximum: 120, description: 'Requested clip length in seconds (default 4); trim removes surrounding silence afterwards.' }, seed: { type: 'integer', minimum: 0, maximum: 2147483647 }, steps: { type: 'integer', minimum: 1, maximum: 50, description: 'Sampling steps (default 8).' }, cfg: { type: 'number', minimum: 0.1, maximum: 10, description: 'Classifier-free guidance (default 1 = off; 2-3 improves prompt adherence at extra cost).' }, variants: { type: 'integer', minimum: 1, maximum: 8, description: 'Number of consecutive seeds; requires outDir when >1.' }, threads: { type: 'integer', minimum: 1, maximum: 128 }, timeoutMs: { type: 'integer', minimum: 30000, maximum: 3600000 }, out: { type: 'string', description: 'Output WAV path for a single clip.' }, outDir: { type: 'string', description: 'Directory for deterministic file names / seed variants / example packs.' }, exampleNames: { type: 'array', items: { type: 'string' }, description: 'For action=pack: subset of the six example names.' }, force: { type: 'boolean' }, trim: { type: 'boolean', description: 'Trim leading/trailing silence and fade edges (default true).' }, peak: { type: 'number', minimum: 0.1, maximum: 0.99, description: 'Target peak after normalisation (default 0.89).' } }, required: ['action'] } },
  { name: 'openmotion_pro_plan_amv_sfx', title: 'OpenMotion Pro - Auto AMV SFX', description: 'Plan an AMV sound-design cue sheet from cuts and an audio timeline: beat/low-driven cuts get metal impact + heavy whoosh, plain cuts a fast whoosh, strong low onsets soft impacts, buildup/drop starts a riser, high onsets a bell, every 4th beat a swish. Pass video to auto-detect cuts with FFmpeg scene detection (merged with cuts). Uses bundled CC0 SFX keys (palette=bank, default), procedural synth recipes (palette=synth) or a mix (palette=mixed) and plugs into render_clip.sfx; cue starts are aligned to the sync point of each sound. The cue sheet masters to -14 LUFS by default. Optionally returns a visual accent timeline (base preset + flashImpact or invertImpact after cuts).', inputSchema: { type: 'object', properties: { duration: { type: 'number' }, cuts: { type: 'array', items: { type: 'number' } }, video: { type: 'string', description: 'Video to auto-detect cuts from (FFmpeg scene filter).' }, sceneThreshold: { type: 'number' }, audioTimeline: { type: ['object', 'string'] }, intensity: { type: 'number' }, loudnessTarget: { type: ['number', 'null'], minimum: -31, maximum: -8, description: 'Integrated LUFS target (default -14; null disables loudnorm).' }, palette: { enum: ['bank', 'synth', 'mixed'], description: 'bank = sampled CC0 bank (default); synth = procedural @synth recipes; mixed = sampled impacts + synth whooshes/punch/snap.' }, includeTimeline: { type: 'boolean' }, basePreset: { type: 'string' }, accentPreset: { type: 'string', description: 'flashImpact (default), monoImpact (black-white threshold frame) or invertImpact (negative frame).' }, accentPresets: { type: 'array', items: { type: 'string' }, description: 'Cycle several accent presets across cuts, e.g. ["flashImpact","monoImpact"].' }, accentWindow: { type: 'number' }, out: { type: 'string' } } } },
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
  }
  if (name === 'openmotion_pro_help') {
    const action = args.action || (args.topic ? 'read' : args.query ? 'search' : 'list');
    if (action === 'list') return { schema: HELP_SCHEMA, topics: listHelp() };
    if (action === 'read') { const r = readHelp(args.topic); if (!r) throw new Error('help topic not found: ' + args.topic + ' (try action=list)'); return r; }
    if (action === 'search') return { schema: HELP_SCHEMA, query: args.query || '', results: searchHelp(args.query, args.limit ?? 5) };
    if (action === 'add_note') { const r = addHelpNote({ title: args.title, body: args.body, tags: args.tags || [] }); return { schema: HELP_SCHEMA, added: true, topic: r }; }
    throw new Error('unknown help action: ' + action);
  }
  if (name === 'openmotion_pro_list_presets') {
    return { schema: 'openmotion.pro-presets.v1', styles: PRO_STYLES, count: Object.keys(PRO_PRESETS).length,
      presets: Object.entries(PRO_PRESETS).map(([name, p]) => ({ name, title: p.title, description: p.description, duration: p.duration })) };
  }
  if (name === 'openmotion_pro_probe_media') {
    if (!args.source) throw new Error('source is required');
    const src = await resolveMediaInput(args.source, args.workDir || path.join(os.tmpdir(), 'openmotion-pro-probe'));
    if (!existsSync(src)) throw new Error('media not found: ' + src);
    const probe = spawnSync(process.env.HYPERFRAMES_FFPROBE_PATH || 'ffprobe', ['-v', 'error', '-show_entries', 'format=duration,size,bit_rate:stream=index,codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,bit_rate', '-of', 'json', src], { encoding: 'utf8' });
    if (probe.status !== 0) throw new Error('ffprobe failed: ' + String(probe.stderr).slice(0, 300));
    const data = JSON.parse(probe.stdout || '{}'); const streams = data.streams || [];
    const v = streams.find(x => x.codec_type === 'video') || {}; const a = streams.find(x => x.codec_type === 'audio') || null;
    const rate = String(v.avg_frame_rate || v.r_frame_rate || '0/1').split('/').map(Number); const fps = rate.length === 2 && rate[1] ? rate[0] / rate[1] : Number(v.r_frame_rate) || 0;
    return { schema: 'openmotion.pro-probe.v1', source: args.source, path: src, duration: Number(data.format?.duration || 0), width: Number(v.width || 0), height: Number(v.height || 0), fps: Number(fps.toFixed(3)),
      bitrate: Number(v.bit_rate || data.format?.bit_rate || 0), size: Number(data.format?.size || 0), videoCodec: v.codec_name || null, audioCodec: a?.codec_name || null, audio: Boolean(a), streams };
  }
  if (name === 'openmotion_pro_matte') {
    if (!args.video || !args.outDir) throw new Error('video and outDir are required');
    const outDir = path.resolve(args.outDir); mkdirSync(outDir, { recursive: true });
    const a = [path.join(HERE, 'pro-matting.mjs'), args.video, '--out', outDir, '--model', args.model || 'auto', '--fps', String(args.fps ?? 30), '--width', String(args.width ?? 1280)];
    if (args.start !== undefined && args.start !== null) a.push('--start', String(args.start));
    if (args.duration !== undefined && args.duration !== null) a.push('--duration', String(args.duration));
    if (args.depth === false) a.push('--depth', '0');
    if (args.dilate !== undefined && args.dilate !== null) a.push('--dilate', String(args.dilate));
    const r = spawnSync(process.execPath, a, { encoding: 'utf8', stdio: 'pipe', maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) throw new Error('pro-matting failed: ' + String(r.stderr || r.stdout || '').slice(-1800));
    const manifestPath = path.join(outDir, 'layers-manifest.json'); const m = JSON.parse(readFileSync(manifestPath, 'utf8'));
    return { schema: 'openmotion.pro-matte.v1', manifestPath, backend: m.backend, provider: m.provider ?? null, msPerFrame: m.msPerFrame ?? null, depthModel: m.depthModel ?? null,
      depthProvider: m.depthProvider ?? null, depthMsPerFrame: m.depthMsPerFrame ?? null, alphaMean: m.alphaMean, boundaryConfidence: m.boundaryConfidence ?? null,
      cleanPlateUnchangedShare: m.cleanPlateUnchangedShare, fallbackReasons: m.fallbackReasons ?? [], frames: m.frames.length, manifest: m };
  }
  if (name === 'openmotion_pro_upscale') {
    if (!args.video || !args.outDir) throw new Error('video and outDir are required');
    const outDir = path.resolve(args.outDir);
    const manifest = await upscaleVideo({ video: args.video, outDir, fps: args.fps ?? 30, width: args.width ?? 1280, scale: args.scale ?? 2, model: args.model ?? UPSCALE_MODEL, dedupe: args.dedupe !== false });
    return { schema: 'openmotion.pro-upscale-result.v1', ...manifest, manifestPath: path.join(outDir, 'upscale-manifest.json') };
  }
  if (name === 'openmotion_pro_inspect_run') {
    if (!args.workDir) throw new Error('workDir is required');
    const workDir = path.resolve(args.workDir); const rj = f => existsSync(path.join(workDir, f)) ? JSON.parse(readFileSync(path.join(workDir, f), 'utf8')) : null;
    const manifest = rj('manifest.json'); const final = rj('qa-report-final.json') || rj('qa/qa-report.json');
    if (!manifest && !final) throw new Error('no manifest.json or qa report in ' + workDir);
    return { schema: 'openmotion.pro-inspect-run.v1', workDir, manifestPath: path.join(workDir, 'manifest.json'), output: manifest?.output ?? null,
      qaSummary: final?.summary ?? manifest?.qa?.summary ?? null, qaPresets: final?.presets ?? null, qaIssues: (final?.frames || []).flatMap(f => (f.issues || []).map(i => ({ t: f.t, preset: f.preset, ...i }))),
      accepted: manifest?.heal?.accepted ?? null, heal: manifest?.heal ?? null, preflight: manifest?.preflight ?? null, timings: manifest?.timings ?? null,
      qaCadence: final?.cadence ?? manifest?.qa?.cadence ?? null, sfx: manifest?.sfx ?? null,
      matting: manifest?.matting ?? null, velocity: manifest?.velocity ?? null, upscale: manifest?.upscale ?? null, config: manifest?.config ?? null };
  }
  if (name === 'openmotion_pro_plan_amv_sfx') {
    const audioTimeline = typeof args.audioTimeline === 'string'
      ? JSON.parse(readFileSync(path.resolve(args.audioTimeline), 'utf8'))
      : (args.audioTimeline ?? null);
    let cuts = Array.isArray(args.cuts) ? args.cuts : (typeof args.cuts === 'string' ? args.cuts.split(',').map(Number) : []);
    let detection = null;
    if (args.video) {
      const video = path.resolve(String(args.video));
      if (!existsSync(video)) throw new Error('video not found: ' + video);
      detection = detectAmvCuts({ video, threshold: args.sceneThreshold ?? 0.28 });
      cuts = [...new Set([...cuts, ...detection.cuts])].sort((a, b) => a - b);
    }
    const duration = Number(args.duration ?? audioTimeline?.duration ?? detection?.duration);
    if (!(duration > 0)) throw new Error('duration, audioTimeline.duration or video is required');
    const intensity = Number.isFinite(Number(args.intensity)) ? Number(args.intensity) : 0.6;
    const loudnessOption = args.loudnessTarget === undefined ? {} : { loudnessTarget: args.loudnessTarget === null ? null : Number(args.loudnessTarget) };
    const palette = args.palette || 'bank';
    const cues = buildAmvSfxCues({ duration, cuts, audioTimeline, intensity, ...loudnessOption, palette });
    const accents = args.includeTimeline
      ? suggestAmvAccents({ duration, cuts, intensity, basePreset: args.basePreset || 'smoothFlow', accentPreset: args.accentPreset || 'flashImpact',
        ...(Array.isArray(args.accentPresets) ? { accentPresets: args.accentPresets } : {}), ...(args.accentWindow != null ? { accentWindow: args.accentWindow } : {}) })
      : null;
    if (args.out) { const outFile = path.resolve(args.out); mkdirSync(path.dirname(outFile), { recursive: true }); writeFileSync(outFile, JSON.stringify(cues, null, 1)); }
    return { schema: 'openmotion.pro-amv-sfx.v1', detectedCuts: detection?.cuts ?? null, cuts, duration: Number(duration.toFixed(3)), cues,
      timeline: accents?.timeline ?? null, timelineSchema: accents?.schema ?? null, stats: cues.stats };
  }
  if (name === 'openmotion_pro_render_clip') {
    if (!args.video || !args.out) throw new Error('video and out are required');
    const out = path.resolve(args.out); mkdirSync(path.dirname(out), { recursive: true });
    const a = [path.join(HERE, 'openmotion-pro.mjs'), '--video', args.video, '--out', out];
    for (const [key, flag] of [['audio', '--audio'], ['start', '--start'], ['duration', '--duration'], ['fps', '--fps'], ['width', '--width'], ['style', '--style'], ['preset', '--preset'], ['matting', '--matting'], ['velocity', '--velocity'], ['motionBlur', '--motion-blur'],
      ['trail', '--trail'], ['trailShift', '--trail-shift'], ['trailGain', '--trail-gain'], ['rifeModel', '--rife-model'], ['flowBlur', '--flow-blur'], ['flowTaps', '--flow-taps'],
      ['slowmoFactor', '--slowmo-factor'], ['maxHeal', '--max-heal'], ['rim', '--rim'], ['materialGrade', '--material-grade'], ['customBg', '--custom-bg'], ['midTexture', '--mid-texture'], ['model', '--model'], ['workDir', '--work-dir']]) if (args[key] !== undefined && args[key] !== null) a.push(flag, Array.isArray(args[key]) ? args[key].join(',') : String(args[key]));
    if (args.upscale !== undefined && args.upscale !== null) a.push('--upscale', args.upscale === true ? 'auto' : args.upscale === false ? 'off' : String(args.upscale));
    if (args.noDedupe) a.push('--no-dedupe'); if (args.noLetterbox) a.push('--no-letterbox'); if (args.smoothCadence === true) a.push('--smooth-cadence'); else if (args.smoothCadence === false) a.push('--no-smooth-cadence'); if (args.losslessFrames) a.push('--lossless-frames'); if (args.preflight === false) a.push('--no-preflight');
    if (args.sfxStems === true) a.push('--sfx-stems'); if (args.cadence === false) a.push('--no-cadence'); if (args.rifeTta === true) a.push('--rife-tta');
    const aux = (v, flag, base) => { if (v === undefined || v === null) return; if (typeof v === 'string') { a.push(flag, v); return; } const f = path.join(path.dirname(out), base + '.json'); writeFileSync(f, JSON.stringify(v, null, 1)); a.push(flag, f); };
    aux(args.hud, '--hud', 'openmotion-hud'); aux(args.timeline, '--timeline', 'openmotion-timeline'); aux(args.velocityTimeline, '--velocity-timeline', 'openmotion-velocity-timeline'); aux(args.sfx, '--sfx', 'openmotion-sfx-cues');
    const r = spawnSync(process.execPath, a, { encoding: 'utf8', stdio: 'pipe', maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) throw new Error('openmotion-pro failed (' + r.status + '): ' + String(r.stderr || r.stdout || '').slice(-1800));
    const workDir = args.workDir ? path.resolve(args.workDir) : path.join(path.dirname(out), path.basename(out).replace(/\.mp4$/i, '') + '.work');
    const manifestPath = path.join(workDir, 'manifest.json'); const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : null;
    return { schema: 'openmotion.pro-render-clip.v1', out, workDir, manifestPath, accepted: manifest?.heal?.accepted ?? null, qa: manifest?.qa ?? null, timings: manifest?.timings ?? null,
      preflight: manifest?.preflight ?? null, logsTail: String(r.stdout || '').slice(-1600) };
  }
  if (name === 'openmotion_pro_synth_sfx') {
    const action = args.action || 'list';
    if (action === 'list') return { schema: 'openmotion.pro-synth-sfx.v1', recipes: listSynthRecipes() };
    if (action === 'generate') {
      if (!args.recipe || !args.out) throw new Error('recipe and out are required');
      return { schema: 'openmotion.pro-synth-sfx.v1', ...generateSfx({ recipe: args.recipe, out: path.resolve(args.out),
        duration: args.duration ?? null, seed: args.seed ?? 1, key: args.key ?? null, peak: args.peak ?? 0.89 }) };
    }
    if (action === 'pack') {
      if (!args.outDir) throw new Error('outDir is required for action=pack');
      return { schema: 'openmotion.pro-synth-sfx.v1', ...generateSfxPack(args.outDir, { recipes: args.recipes ?? null, seed: args.seed ?? 1 }) };
    }
    throw new Error('openmotion_pro_synth_sfx: action must be list, generate or pack');
  }
  if (name === 'openmotion_pro_generate_sfx') {
    const action = args.action || 'examples';
    const base = { schema: 'openmotion.pro-generate-sfx.v1', provider: SFX_AI_PROVIDER, model: SFX_AI_MODEL, setup: SFX_AI_SETUP, license: SFX_AI_LICENSE };
    if (action === 'examples') return { ...base, examples: SFX_AI_EXAMPLES };
    if (action === 'status') return stableAudioStatus();
    if (action === 'generate') {
      if (!args.prompt) throw new Error('prompt is required for action=generate');
      return generateSfxAiBatch({ prompt: args.prompt, out: args.out ?? null, outDir: args.outDir ?? null, variants: args.variants ?? 1,
        duration: args.duration ?? 4, seed: args.seed ?? 1, steps: args.steps ?? 8, cfg: args.cfg ?? 1,
        negativePrompt: args.negativePrompt ?? '', threads: args.threads ?? 8, timeoutMs: args.timeoutMs ?? 600000,
        force: args.force === true, trim: args.trim !== false, peak: args.peak ?? 0.89 });
    }
    if (action === 'pack') {
      if (!args.outDir) throw new Error('outDir is required for action=pack');
      return generateSfxAiExamplePack({ outDir: args.outDir, exampleNames: args.exampleNames ?? null, variants: args.variants ?? 1,
        duration: args.duration ?? null, force: args.force === true, steps: args.steps ?? null, cfg: args.cfg ?? null, negativePrompt: args.negativePrompt ?? '',
        threads: args.threads ?? 8, timeoutMs: args.timeoutMs ?? 600000, trim: args.trim !== false, peak: args.peak ?? 0.89 });
    }
    throw new Error('openmotion_pro_generate_sfx: action must be examples, status, generate or pack');
  }
  throw new Error('Unknown tool: ' + name);
}

export async function serveStdio() {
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
        if (method === 'initialize') response = { protocolVersion: '2024-11-05', capabilities: { tools: { listChanged: false }, resources: { listChanged: false } }, serverInfo: { name: 'openmotion-pro', version: PRO_MCP_VERSION } };
        else if (method === 'tools/list') response = { tools: PRO_MCP_TOOLS };
        else if (method === 'tools/call') { const output = await callProTool(params.name, params.arguments ?? {}); response = { content: [{ type: 'text', text: JSON.stringify(output) }], isError: false }; }
        else if (method === 'resources/list') response = { resources: listHelp().map(t => ({ uri: 'openmotion://pro/help/' + t.slug, name: t.slug, title: t.title, description: t.excerpt, mimeType: 'text/markdown' })) };
        else if (method === 'resources/read') { const uri = String(params.uri || ''); const slug = decodeURIComponent(uri.split('/').pop() || ''); const r = readHelp(slug); if (!r) throw new Error('help resource not found: ' + uri); response = { contents: [{ uri: 'openmotion://pro/help/' + r.slug, mimeType: 'text/markdown', text: r.text }] }; }
        else if (method === 'ping') response = {};
        else { if (id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } }) + '\n'); continue; }
      } catch (error) { response = { content: [{ type: 'text', text: String(error?.message ?? error) }], isError: true }; }
      if (id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: response }) + '\n');
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) serveStdio().catch(error => { console.error('PRO_MCP_ERROR: ' + error.message); process.exitCode = 1; });
