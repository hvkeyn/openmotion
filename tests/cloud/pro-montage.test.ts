import test from 'node:test';
import assert from 'node:assert/strict';
import { buildScenes, parseSceneTimes, motionScore, buildMontagePlan, patchSegment, renderMontagePlan, buildConcatArgs, segmentSignature, MONTAGE_SCHEMA } from '../../skills/openmotion-recreate/assets/effects/pro/pro-montage.mjs';
import { PRO_MCP_TOOLS, callProTool } from '../../skills/openmotion-recreate/assets/effects/pro/pro-mcp.mjs';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const timeline = [
  { preset: 'smoothFlow', start: 0, end: 2, peak: 1, intensity: 0.6 },
  { preset: 'hardImpact', start: 2, end: 3, peak: 2.5, intensity: 0.9 },
  { preset: 'hardImpact', start: 3, end: 4, peak: 3.5, intensity: 0.8 },
];
const shots = [
  { source: 'calm.mp4', start: 0, end: 8, score: 0.2, customBg: 'neon-city.jpg', mid: 'particles.png' },
  { source: 'action.mp4', start: 0, end: 8, score: 0.9 },
];

test('scene builder and FFmpeg scene-time parser', () => {
  assert.deepEqual(buildScenes(10, [2, 5, 5.1]), [{ start: 0, end: 2 }, { start: 2, end: 5 }, { start: 5, end: 10 }]);
  const times = parseSceneTimes('frame=1 pts=1 pts_time:1.234\nframe=2 pts_time:4.5\n');
  assert.deepEqual(times, [1.234, 4.5]);
});

test('motion score ranks fast action above calm shots', () => {
  const w = 4, h = 4;
  const calm = Array.from({ length: 8 }, () => new Uint8Array(16).fill(100));
  const fast = Array.from({ length: 8 }, (_, i) => new Uint8Array(16).fill(i % 2 ? 0 : 255));
  assert.equal(motionScore(calm, w, h, 30, 0, 8 / 30), 0);
  assert.ok(motionScore(fast, w, h, 30, 0, 8 / 30) > 0.9);
});

test('montage plan is beat/section aware, declarative, and uses custom background + mid texture', () => {
  const plan = buildMontagePlan({ timeline, duration: 4 }, shots, { fps: 30 });
  assert.equal(plan.schema, MONTAGE_SCHEMA);
  assert.ok(plan.clips.length >= 3, 'split into action chunks');
  assert.equal(plan.clips[0].preset, 'smoothFlow');
  const fast = plan.clips.filter((c: any) => c.preset === 'hardImpact');
  assert.ok(fast.length >= 2 && fast.every((c: any) => c.timelineEnd - c.timelineStart <= 1.5 + 1e-6));
  for (const clip of plan.clips) {
    for (const key of ['id', 'source', 'sourceStart', 'sourceEnd', 'timelineStart', 'timelineEnd', 'preset', 'speed', 'background', 'effects']) assert.ok(clip[key] !== undefined, 'clip field ' + key);
  }
  assert.ok(plan.clips.some((c: any) => c.background.mode === 'custom' && c.background.asset === 'neon-city.jpg'));
  assert.ok(plan.clips.some((c: any) => c.effects.midTexture === 'particles.png'));
  assert.ok(plan.clips.some((c: any) => c.effects.rimIntensity > 0));
  let cursor = 0; for (const c of plan.clips) { assert.ok(Math.abs(c.timelineStart - cursor) < 0.051, 'contiguous'); cursor = c.timelineEnd; }
  assert.ok(Math.abs(cursor - 4) < 0.05);
});

test('patchSegment changes only overlapping clips and reports a segment-only re-render', () => {
  const plan = buildMontagePlan({ timeline, duration: 4 }, shots, { fps: 30 });
  const before = JSON.stringify(plan);
  const result = patchSegment(plan, { from: 2.3, to: 3.2, preset: 'cyberpunkChromatic', background: 'neon-city.jpg', rimIntensity: 0.8 });
  assert.equal(result.rerender, 'segment-only');
  assert.ok(result.changedClipIds.length > 0);
  const changed = result.plan.clips.filter((c: any) => result.changedClipIds.includes(c.id));
  assert.ok(changed.every((c: any) => c.timelineStart < 3.2 && c.timelineEnd > 2.3));
  assert.ok(changed.every((c: any) => c.preset === 'cyberpunkChromatic' && c.effects.rimIntensity === 0.8 && c.background.mode === 'custom'));
  const untouched = result.plan.clips.filter((c: any) => !result.changedClipIds.includes(c.id));
  assert.ok(untouched.every((c: any) => c.preset !== 'cyberpunkChromatic'));
  assert.equal(JSON.stringify(plan), before, 'input plan is not mutated');
  assert.equal(result.plan.revision, 2);
  assert.equal(patchSegment(plan, { from: 8, to: 9 }).rerender, 'none');
});

test('MCP tool catalogue exposes the three pro tools and patch tool edits a plan file', async () => {
  const names = PRO_MCP_TOOLS.map((t: any) => t.name);
  for (const n of ['openmotion_pro_analyze_media', 'openmotion_pro_build_prototype', 'openmotion_pro_patch_segment', 'openmotion_pro_help', 'openmotion_pro_list_presets', 'openmotion_pro_probe_media', 'openmotion_pro_matte', 'openmotion_pro_upscale', 'openmotion_pro_inspect_run', 'openmotion_pro_render_clip', 'openmotion_pro_plan_amv_sfx', 'openmotion_pro_synth_sfx']) assert.ok(names.includes(n), 'missing tool ' + n);
  for (const tool of PRO_MCP_TOOLS) assert.equal(tool.inputSchema.type, 'object');
  const renderTool: any = PRO_MCP_TOOLS.find((t: any) => t.name === 'openmotion_pro_render_clip');
  for (const key of ['trail', 'trailShift', 'sfxStems', 'cadence']) assert.ok(renderTool.inputSchema.properties[key], 'render_clip schema exposes ' + key);
  const amvTool: any = PRO_MCP_TOOLS.find((t: any) => t.name === 'openmotion_pro_plan_amv_sfx');
  assert.ok(amvTool.inputSchema.properties.video && amvTool.inputSchema.properties.sceneThreshold, 'AMV planner can auto-detect cuts from a video');
  assert.ok(amvTool.inputSchema.properties.palette && amvTool.inputSchema.properties.accentPresets, 'AMV planner exposes palettes and accent cycling');
  const amv = await callProTool('openmotion_pro_plan_amv_sfx', { duration: 1, cuts: [0.5], includeTimeline: true, accentPreset: 'invertImpact',
    audioTimeline: { duration: 1, beats: [0.5], onsets: { low: [{ t: 0.5, strength: 0.9 }], mid: [], high: [] }, sections: [] } });
  assert.equal(amv.schema, 'openmotion.pro-amv-sfx.v1');
  assert.equal(amv.detectedCuts, null);
  assert.ok(amv.cues.cues.some((c: any) => c.file === '@impact' && c.t === 0.5));
  assert.ok(amv.timeline.some((e: any) => e.preset === 'invertImpact'), 'accent preset is passed through to the accent timeline');
  const synthList = await callProTool('openmotion_pro_synth_sfx', { action: 'list' });
  assert.equal(synthList.schema, 'openmotion.pro-synth-sfx.v1');
  assert.ok(synthList.recipes.length >= 16);
  assert.ok(synthList.recipes.every((r: any) => r.key.startsWith('@synth:') && r.syncAt >= 0 && r.syncAt <= 1 && r.category));
  const synthDir = mkdtempSync(path.join(tmpdir(), 'om-synth-tool-'));
  try {
    const made = await callProTool('openmotion_pro_synth_sfx', { action: 'pack', outDir: synthDir, recipes: ['impact-sub', 'riser'], seed: 3 });
    assert.equal(made.count, 2);
    assert.ok(made.files.every((f: any) => existsSync(f.file)));
    assert.ok(existsSync(path.join(synthDir, 'manifest.json')));
  } finally { rmSync(synthDir, { recursive: true, force: true }); }
  const synthPlan = await callProTool('openmotion_pro_plan_amv_sfx', { duration: 1, cuts: [0.5], palette: 'synth' });
  assert.ok(synthPlan.cues.cues.some((c: any) => c.file === '@synth:whoosh-air'));
  const dir = mkdtempSync(path.join(tmpdir(), 'om-montage-'));
  try {
    const planPath = path.join(dir, 'montage-plan.json');
    writeFileSync(planPath, JSON.stringify(buildMontagePlan({ timeline, duration: 4 }, shots, { fps: 30 }), null, 1));
    const out = await callProTool('openmotion_pro_patch_segment', { planPath, from: 2.3, to: 3.2, preset: 'hardImpact', background: 'city.png', rimIntensity: 0.9, effects: { grain: 0.01 }, render: false });
    assert.equal(out.rerender, 'segment-only');
    assert.ok(out.changedClipIds.length > 0);
    const saved = JSON.parse(readFileSync(planPath, 'utf8'));
    assert.equal(saved.revision, 2);
    assert.ok(saved.clips.filter((c: any) => out.changedClipIds.includes(c.id)).every((c: any) => c.background.asset === 'city.png' && c.effects.rimIntensity === 0.9));
    await assert.rejects(() => callProTool('unknown_tool', {}));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('stdio MCP server answers initialize + tools/list', () => {
  const cli = fileURLToPath(new URL('../../skills/openmotion-recreate/assets/effects/pro/pro-mcp.mjs', import.meta.url));
  const input = [JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }), JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })].join('\n') + '\n';
  const r = spawnSync(process.execPath, [cli], { input, encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split('\n').map(l => JSON.parse(l));
  assert.equal(lines[0].result.serverInfo.name, 'openmotion-pro');
  assert.ok(lines[1].result.tools.some((t: any) => t.name === 'openmotion_pro_patch_segment'));
});

test('renderMontagePlan caches rendered segments by signature and reuses them on the next call', async () => {
  const plan = buildMontagePlan({ timeline, duration: 4 }, shots, { fps: 30 });
  const dir = mkdtempSync(path.join(tmpdir(), 'om-montage-exec-'));
  try {
    let calls = 0, concats = 0;
    const renderClip = async (_clip: any, ctx: any) => { calls++; mkdirSync(path.dirname(ctx.file), { recursive: true }); writeFileSync(ctx.file, 'fake-segment'); };
    const concat = async (files: string[], out: string) => { concats++; assert.equal(files.length, plan.clips.length); writeFileSync(out, 'joined'); };
    const first = await renderMontagePlan(plan, { workDir: dir, renderClip, concat });
    assert.equal(first.renderedClipIds.length, plan.clips.length); assert.equal(first.cachedClipIds.length, 0); assert.equal(concats, 1);
    calls = 0;
    const second = await renderMontagePlan(plan, { workDir: dir, renderClip, concat });
    assert.equal(second.renderedClipIds.length, 0); assert.equal(calls, 0); assert.deepEqual(second.cachedClipIds, plan.clips.map((c: any) => c.id));
    assert.equal(segmentSignature(plan.clips[0], { fps: 30 }), segmentSignature(plan.clips[0], { fps: 30 }));
    assert.notEqual(segmentSignature(plan.clips[0]), segmentSignature({ ...plan.clips[0], preset: 'cyberpunkChromatic' }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('buildConcatArgs builds an FFmpeg concat + multichannel audio mux command', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'om-concat-'));
  try {
    const args = buildConcatArgs(['seg1.mp4', 'seg2.mp4'], path.join(dir, 'list.txt'), path.join(dir, 'out.mp4'), 'audio.wav', { fps: 30, width: 1280, height: 720 });
    assert.ok(args.includes('concat') && args.includes('list.txt') || args.some((a: string) => a.endsWith('list.txt')));
    assert.ok(args.includes('audio.wav') && args.includes('aac') && args.includes('libx264'));
    assert.ok(args.includes('fps=30,scale=1280:720:flags=lanczos,setsar=1'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});



import { proMcpTools, cloudPhase1Tools } from '../../shared/phase1-tools.ts';
import { createToolRegistry } from '../../shared/mcp-registry.ts';

test('main MCP tools/list registry exposes the three pro tools', () => {
  const names = proMcpTools.map((t: any) => t.name);
  assert.deepEqual(names.sort(), ['openmotion_pro_analyze_media', 'openmotion_pro_build_prototype', 'openmotion_pro_patch_segment']);
  const registry = createToolRegistry(cloudPhase1Tools(), 'phase1', []);
  const listed = registry.tools.map((t: any) => t.name);
  for (const name of names) assert.ok(listed.includes(name), 'registry tools/list must include ' + name);
  for (const tool of proMcpTools as any[]) assert.equal(tool.inputSchema.type, 'object');
});

import { McpToolDispatcher } from '../../src/mcp/tool-dispatcher.ts';

test('main MCP dispatcher tools/call openmotion_pro_patch_segment edits the plan through the registered route', async () => {
  const dispatcher = new McpToolDispatcher({ APP_PUBLIC_ORIGIN: '' } as any, {} as any);
  const ctx: any = { auth: { workspaceId: 'local', userId: 'local', appUserId: 'local', role: 'owner',
    scopes: ['projects:read', 'projects:write', 'mcp:tools', 'workspace:admin'], authMode: 'dev', authMethod: 'dev_bypass' }, callerSurface: 'external_mcp' };
  const dir = mkdtempSync(path.join(tmpdir(), 'om-dispatch-'));
  try {
    const planPath = path.join(dir, 'plan.json');
    writeFileSync(planPath, JSON.stringify(buildMontagePlan({ timeline, duration: 4 }, shots, { fps: 30 }), null, 1));
    const res: any = await dispatcher.dispatch('openmotion_pro_patch_segment', { planPath, from: 2.3, to: 3.2, preset: 'cyberpunkChromatic', rimIntensity: 0.65, render: false }, ctx);
    assert.ok(!res.isError, JSON.stringify(res).slice(0, 300));
    let parsed: any = JSON.parse(res.content[0].text);
    if (parsed?.content?.[0]?.text) parsed = JSON.parse(parsed.content[0].text);
    assert.equal(parsed.rerender, 'segment-only');
    assert.ok(parsed.changedClipIds.length > 0);
    const saved = JSON.parse(readFileSync(planPath, 'utf8'));
    assert.equal(saved.revision, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Stage 17 montage hud schema + cacheVersion 2 affect segment signatures', () => {
  const plan = buildMontagePlan({ timeline, duration: 4 }, shots, { fps: 30, hud: { enabled: true, theme: 'cyber', title: 'ENDFIELD', subtitle: 'TEST', showBeatMeter: true, showCrosshair: false } });
  assert.equal(plan.hud.enabled, true);
  assert.equal(plan.hud.theme, 'cyber');
  assert.equal(plan.hud.title, 'ENDFIELD');
  assert.equal(plan.hud.showCrosshair, false);
  const off = buildMontagePlan({ timeline, duration: 4 }, shots, { fps: 30 });
  assert.equal(off.hud.enabled, false);
  const a = segmentSignature(plan.clips[0], { width: 1280, fps: 30, matting: 'auto', style: 'default', hud: plan.hud });
  const b = segmentSignature(plan.clips[0], { width: 1280, fps: 30, matting: 'auto', style: 'default', hud: { ...plan.hud, title: 'OTHER' } });
  assert.notEqual(a, b, 'hud is part of the segment cache signature');
  const patched = patchSegment(plan, { from: 0, to: 1, hud: { title: 'CHANGED' } });
  assert.equal(patched.plan.hud.title, 'CHANGED');
  assert.ok(patched.changedClipIds.length > 0);
});

test('unified Pro MCP: help topics, extensible notes, presets and resources', async () => {
  const before = process.env.OPENMOTION_PRO_HELP_DIR;
  const dir = mkdtempSync(path.join(tmpdir(), 'om-help-'));
  try {
    const list = await callProTool('openmotion_pro_help', { action: 'list' });
    assert.ok(list.topics.length >= 4);
    const overview = await callProTool('openmotion_pro_help', { action: 'read', topic: 'overview' });
    assert.ok(overview.text.includes('OpenMotion Pro MCP'));
    const search = await callProTool('openmotion_pro_help', { action: 'search', query: 'halo' });
    assert.ok(search.results.length > 0);
    process.env.OPENMOTION_PRO_HELP_DIR = dir;
    const added = await callProTool('openmotion_pro_help', { action: 'add_note', title: 'Useful lesson', body: 'Trim before dreamyAnime on dark shots.', tags: ['qa'] });
    assert.ok(added.topic.slug.startsWith('note-'));
    const after = await callProTool('openmotion_pro_help', { action: 'list' });
    assert.ok(after.topics.some((t: any) => t.slug === added.topic.slug));
    const presets = await callProTool('openmotion_pro_list_presets', {});
    const { PRO_PRESETS } = await import('../../skills/openmotion-recreate/assets/effects/pro/pro-presets.mjs');
    assert.equal(presets.count, Object.keys(PRO_PRESETS).length);
    assert.ok(presets.presets.some((p: any) => p.name === 'parallax25D'));
  } finally {
    if (before === undefined) delete process.env.OPENMOTION_PRO_HELP_DIR; else process.env.OPENMOTION_PRO_HELP_DIR = before;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('unified openmotion-mcp entrypoint exposes resources and print-config', () => {
  const cli = fileURLToPath(new URL('../../skills/openmotion-recreate/assets/effects/pro/openmotion-mcp.mjs', import.meta.url));
  const config = spawnSync(process.execPath, [cli, '--print-config'], { encoding: 'utf8' });
  assert.equal(config.status, 0);
  const cfg = JSON.parse(config.stdout);
  assert.equal(cfg.mcpServers['openmotion-pro'].command, 'node');
  const input = [JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }), JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'resources/list' })].join('\n') + '\n';
  const r = spawnSync(process.execPath, [cli], { input, encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split('\n').map(l => JSON.parse(l));
  assert.ok(lines[0].result.capabilities.resources);
  assert.ok(lines[0].result.capabilities.tools);
  assert.ok(lines[1].result.resources.some((x: any) => x.uri === 'openmotion://pro/help/overview'));
  const readIn = [JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: 'openmotion://pro/help/overview' } })].join('\n') + '\n';
  const rr = spawnSync(process.execPath, [cli], { input: readIn, encoding: 'utf8', timeout: 20000 });
  const rl = JSON.parse(rr.stdout.trim().split('\n')[0]);
  assert.ok(rl.result.contents[0].text.includes('OpenMotion Pro MCP'));
});
