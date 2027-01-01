import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRO_RUN_SCHEMA, parseProArgs, buildRunConfig, buildDefaultTimeline, resolveRenderTempDir, getMaskConfidence, buildSceneHtml, finalMuxTarget, mattingCacheSignature, parseTrailShift } from '../../skills/openmotion-recreate/assets/effects/pro/openmotion-pro.mjs';
import { PRO_PRESETS, applyPresetOverrides, applyDofGate, DOF_PRESET_NAMES, EFFECT_FRAME_PRESETS } from '../../skills/openmotion-recreate/assets/effects/pro/pro-presets.mjs';
import { normalizeProMode, DEFAULT_PRO_MODE, summarizeProRunManifest } from '../../shared/pro-mode.ts';
import { buildEditPlan } from '../../skills/openmotion-recreate/scripts/reference_combine.mjs';

const cli = fileURLToPath(new URL('../../skills/openmotion-recreate/assets/effects/pro/openmotion-pro.mjs', import.meta.url));

test('argument parser + run config: flags, defaults, paths and work-dir', () => {
  const args = parseProArgs(['--video', 'clip.mp4', '--audio', 'track.mp3', '--out', 'result/out.mp4', '--fps', '24', '--width', '1280',
    '--matting', 'none', '--max-heal', '2', '--work-dir', 'work']);
  const config = buildRunConfig(args);
  assert.equal(config.schema, PRO_RUN_SCHEMA);
  assert.equal(config.fps, 24);
  assert.equal(config.width, 1280);
  assert.equal(config.matting, 'none');
  assert.equal(config.maxHeal, 2);
  assert.ok(path.isAbsolute(config.video) && path.isAbsolute(config.audio) && path.isAbsolute(config.out));
  assert.equal(path.resolve(config.workDir), path.resolve('work'));

  const defaults = buildRunConfig(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4']));
  assert.equal(defaults.fps, 30);
  assert.equal(defaults.width, 1280);
  assert.equal(defaults.matting, 'auto');
  assert.equal(defaults.maxHeal, 3);
  assert.equal(defaults.upscale, 'off');
  assert.equal(defaults.maxFlowMae, 0.042);
  assert.equal(defaults.losslessFrames, false);
  assert.equal(defaults.outCrf, 18);
  const quality = buildRunConfig(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--lossless-frames', '--out-crf', '12']));
  assert.equal(quality.losslessFrames, true);
  assert.equal(quality.outCrf, 12);
  assert.throws(() => parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--out-crf', '0']));
  assert.equal(buildRunConfig(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--max-flow-mae', '0.05'])).maxFlowMae, 0.05);
  assert.throws(() => parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--max-flow-mae', '0']));
  const authored = buildRunConfig(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--timeline', 'amv-plan.json', '--velocity-timeline', 'velocity.json']));
  assert.equal(authored.timeline, path.resolve('amv-plan.json'));
  assert.equal(authored.velocityTimeline, path.resolve('velocity.json'));
  assert.ok(defaults.workDir.endsWith('b.work'));
  assert.equal(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--upscale', 'auto']).upscale, 'auto');
  assert.equal(buildRunConfig(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--style', 'remaster'])).upscale, 'auto', 'remaster style enables the AI upscale stage');
  assert.throws(() => parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--upscale', 'magic']));
  assert.equal(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--no-dedupe']).noDedupe, true);
  assert.equal(buildRunConfig(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--no-dedupe'])).noDedupe, true);
  assert.equal(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--no-letterbox']).noLetterbox, true);
  assert.equal(buildRunConfig(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--no-letterbox'])).noLetterbox, true);
  assert.throws(() => parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--matting', 'magic']));
  assert.throws(() => buildRunConfig(parseProArgs(['--video', 'a.mp4'])));
});

test('--dry-run builds the whole step plan without touching inputs', () => {
  const r = spawnSync(process.execPath, [cli, '--video', 'does-not-exist.mp4', '--out', 'out.mp4', '--dry-run', '--matting', 'auto'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const plan = JSON.parse(r.stdout);
  assert.equal(plan.schema, PRO_RUN_SCHEMA);
  assert.equal(plan.video.endsWith('does-not-exist.mp4'), true);
  for (const step of ['audio-analysis', 'layer-separation', 'preset-timeline', 'webgl-render', 'qa-audit', 'self-heal', 'audio-mux', 'manifest']) {
    assert.ok(plan.steps.includes(step), 'missing step ' + step);
  }
  assert.ok(plan.steps.includes('ai-upscale'));
  assert.ok(plan.workDir.length > 0);
});

test('default timeline (no audio) covers the clip and cycles balanced presets', () => {
  const tl = buildDefaultTimeline(6.2);
  assert.equal(tl.schema, 'openmotion.audio-timeline.v1');
  assert.equal(tl.default, true);
  assert.equal(tl.timeline[0].start, 0);
  assert.ok(tl.timeline[tl.timeline.length - 1].end >= 6.19);
  for (let i = 1; i < tl.timeline.length; i++) assert.ok(Math.abs(tl.timeline[i].start - tl.timeline[i - 1].end) < 1e-6, 'contiguous timeline');
  const presets = new Set(tl.timeline.map((e: any) => e.preset));
  assert.ok(presets.has('smoothFlow') && presets.has('hardImpact') && presets.has('neonAnime') && presets.has('parallax25D'));
  for (const e of tl.timeline) assert.ok(e.end - e.start <= 1.5 && e.end > e.start && e.intensity > 0 && e.triggerBand === 'none');
});

test('--check-deps reports every component with install commands', () => {
  const r = spawnSync(process.execPath, [cli, '--check-deps', '--json'], { encoding: 'utf8', timeout: 120000 });
  const deps = JSON.parse(r.stdout);
  assert.equal(typeof deps.ready, 'boolean');
  const names = deps.checks.map((c: any) => c.name);
  for (const name of ['ffmpeg', 'ffprobe', 'python', 'cv2', 'rembg (isnet-anime)', 'rife-ncnn-vulkan', 'realesrgan-ncnn-vulkan']) assert.ok(names.includes(name), 'missing dependency check ' + name);
  for (const check of deps.checks) {
    assert.equal(typeof check.ok, 'boolean');
    assert.ok(typeof check.install === 'string' && check.install.length > 0, 'install hint for ' + check.name);
  }
  assert.equal(deps.ready, deps.checks.filter((c: any) => ['ffmpeg', 'python', 'cv2'].includes(c.name)).every((c: any) => c.ok));
});

test('pro-mode config is normalized, attached to the edit-plan manifest and summarized for the main project manifest', () => {
  assert.deepEqual(normalizeProMode(undefined), DEFAULT_PRO_MODE);
  const config = normalizeProMode({ enabled: true, style: 'cyberpunk', matting: 'none', maxHeal: 99 });
  assert.deepEqual(config, { enabled: true, style: 'cyberpunk', matting: 'none', maxHeal: 5, velocity: 'off' });
  assert.equal(normalizeProMode({ enabled: true, style: 'bogus', matting: 'x', maxHeal: 'oops' }).style, 'default');
  assert.equal(normalizeProMode({ enabled: true, style: 'bogus' }).maxHeal, 3);
  const plan: any = buildEditPlan({ source: { video: '/x.mp4' } }, { style: {}, suggestions: [] }, config);
  assert.deepEqual(plan.pro, config);
  assert.equal(plan.schema, 'openmotion.edit-plan.v1');
  const manifest = { schema: 'openmotion.pro-run.v1', matting: { backend: 'rembg:isnet-anime', provider: 'CUDAExecutionProvider', msPerFrame: 191.3 },
    qa: { summary: { frames: 9, pass: 9, warn: 0 }, presets: { cyberpunkChromatic: { status: 'PASS', codes: [] } } },
    heal: { accepted: true, iterations: 3, overrides: { cyberpunkChromatic: { shakeScale: 0.5625 } } },
    timeline: { entries: 7, presetCounts: { cyberpunkChromatic: 7 } }, output: '/out.mp4' };
  const attached = summarizeProRunManifest(manifest) as any;
  assert.equal(attached.schema, 'openmotion.pro-run.v1');
  assert.equal(attached.matting.provider, 'CUDAExecutionProvider');
  assert.equal(attached.qa.summary.pass, 9);
  assert.equal(attached.heal.iterations, 3);
  assert.equal(attached.heal.overrides.cyberpunkChromatic.shakeScale, 0.5625);
  assert.equal(attached.timeline.entries, 7);
});

test('resolveRenderTempDir redirects TEMP into the work dir only when the system drive has less than 5 GB', () => {
  const workDir = mkdtempSync(path.join(tmpdir(), 'om-pro-temp-'));
  try {
    const plenty = resolveRenderTempDir(workDir, { minFreeGB: 5, tmpdirPath: tmpdir(), availableGB: 20 });
    assert.equal(plenty.redirected, false);
    assert.equal(plenty.tempDir, tmpdir());
    const tight = resolveRenderTempDir(workDir, { minFreeGB: 5, tmpdirPath: tmpdir(), availableGB: 1.2 });
    assert.equal(tight.redirected, true);
    assert.equal(tight.tempDir, path.join(workDir, 'tmp'));
    assert.ok(existsSync(tight.tempDir), 'work-dir tmp folder is created');
  } finally { rmSync(workDir, { recursive: true, force: true }); }
});

test('Stage 17 DOF gate: never forced; only explicit DOF presets with a trusted matte opt in', () => {
  assert.deepEqual([...DOF_PRESET_NAMES].sort(), ['dreamyAnime', 'goldenSunset', 'parallax25D', 'softRomantic']);
  const trusted = { hasMatting: true, alphaMean: 0.2, boundaryConfidence: 0.25 };
  for (const preset of ['parallax25D', 'softRomantic', 'goldenSunset', 'dreamyAnime']) {
    const raw: any = (PRO_PRESETS as any)[preset].evaluate(0.5, { width: 1920, height: 1080 });
    assert.ok(raw.dofBlurRadius > 0 && raw.dofAperture > 0, preset + ' explicitly defines DOF');
    const allowed: any = applyDofGate(preset, raw, trusted);
    assert.ok(allowed.dofBlurRadius > 0 && allowed.dofAperture > 0, preset + ' keeps its explicit DOF with trusted matte');
    assert.equal(applyDofGate(preset, raw, { ...trusted, alphaMean: 0.55 }).dofBlurRadius, 0, 'alphaMean must be strictly < 0.55');
    assert.equal(applyDofGate(preset, raw, { ...trusted, boundaryConfidence: 0.05 }).dofBlurRadius, 0, 'soft boundary disables DOF');
    assert.equal(applyDofGate(preset, raw, { ...trusted, hasMatting: false }).dofBlurRadius, 0, 'no matting -> no DOF');
  }
  for (const preset of ['animeRemaster', 'hardImpact', 'epicTrailer', 'smoothFlow', 'neonAnime']) {
    const raw: any = (PRO_PRESETS as any)[preset].evaluate(0.5, { width: 1920, height: 1080 });
    const gated: any = applyDofGate(preset, { ...raw, dofBlurRadius: 10, dofAperture: 10 }, trusted);
    assert.equal(gated.dofBlurRadius, 0, preset + ' must never receive DOF');
    assert.equal(gated.dofAperture, 0);
  }
  assert.equal(getMaskConfidence({ alphaMean: 0.12, boundaryConfidence: 0.2 }).clear, true);
  assert.equal(getMaskConfidence({ alphaMean: 0.12 }).clear, false, 'missing boundary confidence fails closed');
  const html = buildSceneHtml({ timeline: buildDefaultTimeline(2).timeline, overrides: {}, fps: 30, frames: 60, width: 1280, height: 720,
    duration: 2, hasMatting: true, maskConfidence: getMaskConfidence({ alphaMean: 0.12, boundaryConfidence: 0.05 }) });
  assert.ok(html.includes('applyDofGate'));
  assert.ok(!html.includes('Math.max(o.dofBlurRadius ?? 0, 10)'), 'forced DOF fallback is removed');
  assert.ok(html.includes('"boundaryConfidence":0.05'));
});

test('Stage 17 output paths with spaces/Unicode use a whitespace-free alias in the same directory', () => {
  const plain = finalMuxTarget('H:/renders/out.mp4');
  assert.equal(plain.alias, null);
  assert.equal(plain.muxOut, path.resolve('H:/renders/out.mp4'));
  const fancy = finalMuxTarget('H:/renders/Godfall Protocol вЂ” С„РёРЅР°Р» (V18).mp4');
  assert.ok(fancy.alias !== null);
  assert.equal(path.dirname(fancy.muxOut), path.dirname(fancy.out));
  assert.ok(!/[\s"&()^!,;=]/.test(path.basename(fancy.muxOut)));
  assert.ok(fancy.muxOut.endsWith('.mp4'));
});

test('Stage 18 native 1920x1080 scene: canvas/stage attributes, full-res CSS, strong-beat metadata, --no-letterbox', () => {
  const strong = [
    { preset: 'cleanAnimeEdit', originalPreset: 'hardImpact', start: 6, end: 6.6, peak: 6.118, intensity: 0.88 },
    { preset: 'cleanAnimeEdit', originalPreset: 'hardImpact', start: 0.5, end: 1.1, peak: 0.8, intensity: 0.45 },
  ];
  const html = buildSceneHtml({ timeline: strong, overrides: {}, fps: 24, frames: 240, width: 1920, height: 1080, duration: 10, hasMatting: true,
    maskConfidence: getMaskConfidence({ alphaMean: 0.12, boundaryConfidence: 0.05 }), noLetterbox: true });
  assert.match(html, /<canvas id="gl" width="1920" height="1080"><\/canvas>/);
  assert.match(html, /html,body\{margin:0;width:1920px;height:1080px;overflow:hidden;background:#000\}#stage\{position:absolute;inset:0;width:1920px;height:1080px\}canvas\{width:1920px;height:1080px;display:block\}/);
  assert.match(html, /data-width="1920" data-height="1080"/);
  assert.ok(!/transform:\s*scale|scale\(0\./.test(html), 'no CSS downscale of the native canvas');
  assert.match(html, /const NO_LETTERBOX = true;/);
  assert.match(html, /if \(NO_LETTERBOX\) o\.letterboxRatio = 0;/);
  assert.match(html, /const STRONG_BEATS = \[\{"t":6\.118,"intensity":0\.88\}\];/, 'only >=0.75 beats reach cleanAnimeEdit');
  assert.match(html, /time: t, intensity: seg\.intensity \?\? 1, strongBeats: STRONG_BEATS/);
});

test('Stage 18 matting cache is content-addressed: same path/size/mtime, changed retimed.mp4 bytes => changed sig', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'om-pro-matting-hash-'));
  try {
    const file = path.join(dir, 'retimed.mp4');
    writeFileSync(file, Buffer.from('frame-A:0000000000000001'));
    const beforeStat = statSync(file);
    const before = mattingCacheSignature(file, { fps: 24, width: 1920, matting: 'auto', model: 'isnet-anime' });
    writeFileSync(file, Buffer.from('frame-B:0000000000000002'));
    utimesSync(file, beforeStat.atime, beforeStat.mtime);
    const after = mattingCacheSignature(file, { fps: 24, width: 1920, matting: 'auto', model: 'isnet-anime' });
    assert.notEqual(before, after, 'content hash, not path/size/mtime, must invalidate cached alpha after retime');
    assert.equal(after, mattingCacheSignature(file, { fps: 24, width: 1920, matting: 'auto', model: 'isnet-anime' }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Stage 19 native-background mode loads original frames (not inpaint), uses matte only as control mask and disables layer drift; customBg keeps real cutout+parallax', () => {
  const base = { timeline: buildDefaultTimeline(2).timeline, overrides: {}, fps: 24, frames: 48, width: 1920, height: 1080, duration: 2, hasMatting: true,
    maskConfidence: getMaskConfidence({ alphaMean: 0.12, boundaryConfidence: 0.25 }) };
  const native = buildSceneHtml(base);
  assert.ok(native.includes('const MASK_ONLY = HAS_MATTING && !CUSTOM_BG && !CUSTOM_BG_SEQ;'));
  assert.ok(native.includes('const bgs = HAS_MATTING && CUSTOM_BG ?'), 'native mode must not load inpaint clean plates');
  assert.ok(native.includes("const srcs = (!HAS_MATTING || !CUSTOM_BG) ? await Promise.all(FRAME_INDICES.map(i => load('frames/frame-' + pad(i + 1) + '.' + FRAME_EXT))) : null;"));
  assert.ok(native.includes("const FRAME_EXT = \"jpg\";"));
  assert.ok(native.includes('if (HAS_MATTING) { const b = (CUSTOM_BG || CUSTOM_BG_SEQ) ? (bg0 ?? bgs[0]) : srcs[0];'));
  assert.ok(native.includes('const b = (CUSTOM_BG || CUSTOM_BG_SEQ) ? (bgFrame ?? bgs[fi]) : srcs[fi];'), 'original frame is the bg input when customBg is absent');
  assert.ok(native.includes('if (MASK_ONLY) { o.bgParallaxScale = 1; o.fgScale = 1; o.fgOffset = [0, 0]; }'));
  assert.ok(native.includes('maskOnly: MASK_ONLY'));
  const withCustom = buildSceneHtml({ ...base, customBg: 'pro/customBg.jpg' });
  assert.ok(withCustom.includes('const CUSTOM_BG = "pro/customBg.jpg";'));
  assert.ok(withCustom.includes('const bgs = HAS_MATTING && CUSTOM_BG ?'), 'custom background keeps the real cutout plate path');
  assert.ok(withCustom.includes('const bg0 = customBgSeq ? customBgSeq[0] : customBgImg;'));
  assert.ok(withCustom.includes('maskOnly: MASK_ONLY'));
});

test('Stage 17 scene HTML: sequence customBg/mid, depth and HUD generator are wired', () => {
  const base = { timeline: buildDefaultTimeline(2).timeline, overrides: {}, fps: 30, frames: 60, width: 640, height: 360, duration: 2, hasMatting: true,
    maskConfidence: getMaskConfidence({ alphaMean: 0.12, boundaryConfidence: 0.25 }) };
  const html = buildSceneHtml({ ...base, hasDepth: true, customBgSeq: true, midSeq: true,
    hud: { enabled: true, theme: 'endfield', title: 'ENDFIELD', subtitle: 'PROTOCOL', showBeatMeter: true, showCrosshair: true },
    audioData: { onsets: { low: [{ t: 0.5, strength: 0.8 }] }, beats: [0.5], sections: [{ type: 'drop', start: 0.6, end: 1.5 }] } });
  assert.ok(html.includes('const HAS_DEPTH = true;'));
  assert.ok(html.includes('const CUSTOM_BG_SEQ = true;'));
  assert.ok(html.includes('const MID_SEQ = true;'));
  assert.ok(html.includes('const HUD = '));
  assert.ok(html.includes('function drawHud(t) {'));
  assert.ok(html.includes('EASES.expoOut'));
  assert.ok(html.includes('comp.setMidGround(midSeq[fi % midSeq.length]);'));
  assert.ok(html.includes('comp.setDepth(depths[fi]);'));
  assert.ok(html.includes('comp.setHudOverlay(hudCanvas);'));
  assert.ok(html.includes("load('depth/frame-'"));
  assert.ok(html.includes("load('midFrames/frame-'"));
  assert.ok(html.includes('window.__proRenderAt = renderAt;'));
  assert.ok(html.includes('REC // '));
  assert.ok(html.includes('showCrosshair') || html.includes('HUD.showCrosshair'));
  assert.equal(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4']).preflight, true);
  assert.equal(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--no-preflight']).preflight, false);
  assert.equal(buildRunConfig(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4'])).preflight, true);
  const c = buildRunConfig(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--hud', 'hud.json']));
  assert.equal(c.hud, path.resolve('hud.json'));
});


import { shouldAutoUpscale } from '../../skills/openmotion-recreate/assets/effects/pro/openmotion-pro.mjs';
test('Stage 18 auto-upscale heuristic: epic/action/remaster, sub-1080p and low bitrate', () => {
  assert.equal(shouldAutoUpscale({ style: 'remaster', sourceWidth: 1920, sourceHeight: 1080, bitrate: 8e6 }), true);
  assert.equal(shouldAutoUpscale({ style: 'epic', sourceWidth: 1920, sourceHeight: 1080, bitrate: 8e6 }), true);
  assert.equal(shouldAutoUpscale({ style: 'action', sourceWidth: 1920, sourceHeight: 1080, bitrate: 8e6 }), true);
  assert.equal(shouldAutoUpscale({ style: 'default', sourceWidth: 1280, sourceHeight: 720, bitrate: 6e6 }), true);
  assert.equal(shouldAutoUpscale({ style: 'default', sourceWidth: 1920, sourceHeight: 1080, bitrate: 8e6 }), false);
  assert.equal(shouldAutoUpscale({ style: 'default', sourceWidth: 1920, sourceHeight: 1080, bitrate: 1.2e6 }), true, 'low bpp triggers auto');
  assert.equal(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4']).upscale, null);
  const c = buildRunConfig(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4']));
  assert.equal(c.upscaleAuto, true);
  assert.equal(c.upscale, 'off');
  assert.equal(buildRunConfig(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--upscale', 'off'])).upscaleAuto, false);
  assert.equal(buildRunConfig(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--style', 'epic'])).upscaleAuto, true);
});

test('material grade CLI + scene wiring for selective animated recolour', () => {
  const args = parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--material-grade', 'hair.json']);
  assert.equal(args.materialGrade, 'hair.json');
  assert.equal(buildRunConfig(args).materialGrade, path.resolve('hair.json'));
  const html = buildSceneHtml({ timeline: [], overrides: {}, fps: 30, frames: 2, width: 64, height: 64, duration: 0.066, hasMatting: false,
    materialGrade: { amount: 0.94, targetHue: 0.42, valueLift: 0.24, stream: 0.8, flowHue: 0.055, flowSpeed: 0.3 }, materialMask: 'pro/hair.png', materialMaskSeq: false });
  assert.ok(html.includes('const MATERIAL_GRADE ='));
  assert.ok(html.includes('const MATERIAL_MASK = "pro/hair.png"'));
  assert.ok(html.includes('comp.setMaterialMask(materialMaskImg)'));
  assert.ok(html.includes('o.materialTargetHue = mg.targetHue'));
  assert.ok(html.includes('o.materialValueLift = mg.valueLift'));
  assert.ok(html.includes('o.materialStream = mg.stream'));
  assert.ok(html.includes('o.materialFlowSpeed = mg.flowSpeed'));
});

test('sfx cue layer CLI wiring', () => {
  const args = parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--sfx', 'cues.json']);
  assert.equal(args.sfx, 'cues.json');
  assert.equal(buildRunConfig(args).sfx, path.resolve('cues.json'));
  assert.equal(buildRunConfig(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4'])).sfx, null);
});

test('RIFE model and TTA flags are parsed for retime quality experiments', () => {
  const args = parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--rife-model', 'rife-v4.6', '--rife-tta']);
  const cfg = buildRunConfig(args);
  assert.equal(cfg.rifeModel, 'rife-v4.6');
  assert.equal(cfg.rifeTta, true);
  const dflt = buildRunConfig(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4']));
  assert.equal(dflt.rifeModel, null);
  assert.equal(dflt.rifeTta, false);
});

test('RSMB-style flow shutter flags are parsed, clamped and rejected when invalid', () => {
  const cfg = buildRunConfig(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--flow-blur', '0.5', '--flow-taps', '5']));
  assert.equal(cfg.flowBlur, 0.5);
  assert.equal(cfg.flowTaps, 5);
  const dflt = buildRunConfig(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4']));
  assert.equal(dflt.flowBlur, 0);
  assert.equal(dflt.flowTaps, 3);
  assert.throws(() => parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--flow-blur', '1.5']));
  assert.throws(() => parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--flow-taps', '1']));
});

test('film look presets carry the new grading fields', () => {
  const film: any = (PRO_PRESETS as any).filmPrint.evaluate(0.3, { time: 0.4 });
  assert.equal(film.colorLutPreset, 'filmWarm');
  assert.equal(film.temperature, 0.2);
  assert.ok(film.halation > 0.3 && film.grain > 0.01, 'film halation and grain');
  assert.ok(film.lift && film.gamma && film.gain && film.splitShadow, 'grading controls present');
  const noir: any = (PRO_PRESETS as any).noirFilm.evaluate(0.3, { time: 0.4 });
  assert.equal(noir.saturation, 0);
  assert.ok(noir.contrast >= 0.5 && noir.grain <= 0.02);
  const pastel: any = (PRO_PRESETS as any).pastelDream.evaluate(0.3, {});
  assert.ok(pastel.blackLift > 0.015 && pastel.contrast < 0.3 && pastel.bloomIntensity > 0.3);
  const neutral: any = (PRO_PRESETS as any).neutral.evaluate(0.3, {});
  assert.equal(neutral.bloomIntensity, 0); assert.equal(neutral.contrast, 0); assert.equal(neutral.grain, 0);
  assert.equal(neutral.zoom, 1); assert.equal(neutral.saturation, 1);
});

test('grading fields can be tuned through timeline overrides', () => {
  const base: any = (PRO_PRESETS as any).smoothFlow.evaluate(0.4, {});
  const tuned: any = applyPresetOverrides(base, { temperature: 0.35, tint: -0.1, vibrance: 0.4, lift: [0.02, 0, -0.01], gamma: [1.1, 1, 0.95], gain: [1.05, 1, 0.9], highlights: 0.2, shadows: -0.1, hue: 12, splitShadow: [0, 0.01, 0.03], splitHighlight: [0.04, 0.02, 0], colorLutPreset: 'filmWarm' });
  assert.equal(tuned.temperature, 0.35);
  assert.equal(tuned.tint, -0.1);
  assert.equal(tuned.vibrance, 0.4);
  assert.deepEqual(tuned.lift, [0.02, 0, -0.01]);
  assert.deepEqual(tuned.gamma, [1.1, 1, 0.95]);
  assert.deepEqual(tuned.gain, [1.05, 1, 0.9]);
  assert.equal(tuned.hue, 12);
  assert.deepEqual(tuned.splitShadow, [0, 0.01, 0.03]);
  assert.equal(tuned.colorLutPreset, 'filmWarm');
  assert.equal(base.temperature, undefined, 'override does not mutate the preset defaults');
});

test('Lightroom/Adobe grading fields pass through timeline overrides and invalid ones are ignored', () => {
  const base: any = (PRO_PRESETS as any).smoothFlow.evaluate(0.4, {});
  const tuned: any = applyPresetOverrides(base, {
    exposureEv: 0.5, whites: 0.2, blacks: -0.1, dehaze: 0.25, texture: 0.3,
    toneCurve: [[0, 0], [0.25, 0.2], [0.75, 0.8], [1, 1]],
    toneCurveR: [[0, 0], [1, 0.9]],
    toneCurveRegions: [0.1, 0, 0, 0.2],
    hslHue: [0.1, 0, 0, 0, 0, 0, 0, 0], hslSaturation: [0, 0, 0, -0.5, 0, 0, 0, 0],
    hslLuminance: [0, 0, 0.2, 0, 0, 0, 0, 0],
    colorGradeShadow: [220, 0.5, 0], colorGradeMidtone: [120, 0.2, 0.1], colorGradeHighlight: [35, 0.4, -0.05],
    colorGradeBlending: 0.6, colorGradeBalance: 0.2,
  });
  assert.equal(tuned.exposureEv, 0.5); assert.equal(tuned.whites, 0.2); assert.equal(tuned.blacks, -0.1);
  assert.equal(tuned.dehaze, 0.25); assert.equal(tuned.texture, 0.3);
  assert.deepEqual(tuned.toneCurve, [[0, 0], [0.25, 0.2], [0.75, 0.8], [1, 1]]);
  assert.deepEqual(tuned.toneCurveR, [[0, 0], [1, 0.9]]);
  assert.deepEqual(tuned.toneCurveRegions, [0.1, 0, 0, 0.2]);
  assert.deepEqual(tuned.hslHue, [0.1, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(tuned.hslSaturation, [0, 0, 0, -0.5, 0, 0, 0, 0]);
  assert.deepEqual(tuned.colorGradeShadow, [220, 0.5, 0]);
  assert.deepEqual(tuned.colorGradeMidtone, [120, 0.2, 0.1]);
  assert.deepEqual(tuned.colorGradeHighlight, [35, 0.4, -0.05]);
  assert.equal(tuned.colorGradeBlending, 0.6); assert.equal(tuned.colorGradeBalance, 0.2);
  assert.equal(base.toneCurve, undefined, 'override does not mutate the preset defaults');
  const bad: any = applyPresetOverrides(base, {
    toneCurve: [[0, 0], [0, 0.5]], toneCurveR: 'oops', toneCurveRegions: [1, 2],
    hslHue: [1, 2], colorGradeShadow: [1, 2, 'x'], exposureEv: 'nope',
  });
  for (const k of ['toneCurve', 'toneCurveR', 'toneCurveRegions', 'hslHue', 'colorGradeShadow', 'exposureEv']) {
    assert.equal(bad[k], undefined, k + ' invalid override is ignored');
  }
});

test('echo/trail and SFX stem flags are parsed, clamped and wired into the scene', () => {
  const args = parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--trail', '0.35', '--trail-shift', '0.01,-0.02', '--trail-gain', '0.4', '--sfx-stems', '--no-cadence']);
  const cfg = buildRunConfig(args);
  assert.equal(cfg.trail, 0.35);
  assert.deepEqual(cfg.trailShift, [0.01, -0.02]);
  assert.equal(cfg.trailGain, 0.4);
  assert.equal(cfg.sfxStems, true);
  assert.equal(cfg.cadence, false);
  assert.equal(parseTrailShift('0.2,0.2').length, 2);
  assert.equal(parseTrailShift('0.5,0'), null);
  assert.equal(parseTrailShift('y'), null);
  assert.throws(() => parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--trail', '1.5']));
  assert.throws(() => parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--trail-shift', '9,0']));
  assert.throws(() => parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--trail-gain', '1.5']));
  const big = buildRunConfig(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4']));
  assert.equal(big.trail, 0);
  assert.equal(big.trailGain, 0.65, 'trail gain defaults to a subtle 0.65');
  assert.equal(big.cadence, true, 'cadence audit is on by default');
  const html = buildSceneHtml({ timeline: [], overrides: {}, fps: 30, frames: 30, width: 64, height: 64, duration: 1, hasMatting: false,
    trail: { amount: 0.4, shift: [0.01, 0], gain: 0.5 } });
  assert.ok(html.includes('const TRAIL = {"amount":0.4,"shift":[0.01,0],"gain":0.5};'));
  assert.ok(html.includes('trail: Number(TRAIL && TRAIL.amount) || 0'));
  assert.ok(html.includes('trailGain: TRAIL && TRAIL.gain'));
  assert.ok(html.includes('frameStep: 1 / FPS'));
});

test('invertImpact preset emits a decaying invert amount that overrides can tune', () => {
  const start: any = (PRO_PRESETS as any).invertImpact.evaluate(0, { intensity: 1 });
  const later: any = (PRO_PRESETS as any).invertImpact.evaluate(0.25, { intensity: 1 });
  assert.ok(start.invert > 0.9, 'impact frame starts fully inverted: ' + start.invert);
  assert.ok(later.invert < 0.1, 'inversion decays over the next frames: ' + later.invert);
  const low: any = (PRO_PRESETS as any).invertImpact.evaluate(0, { intensity: 0.2 });
  assert.ok(low.invert < start.invert, 'intensity scales the flash');
  const tuned: any = (PRO_PRESETS as any).invertImpact.evaluate(0, { intensity: 1 }, { invertMul: 0.5 });
  assert.ok(tuned.invert <= 0.5 + 1e-9, 'invertMul override caps the flash');
  const plain: any = (PRO_PRESETS as any).smoothFlow.evaluate(0.5, {});
  assert.equal(plain.invert ?? 0, 0, 'other presets stay un-inverted');
});

test('monoImpact gives a thresholded black-and-white impact frame and effect presets are listed for QA exemption', () => {
  const start: any = (PRO_PRESETS as any).monoImpact.evaluate(0, { intensity: 1 });
  const later: any = (PRO_PRESETS as any).monoImpact.evaluate(0.3, { intensity: 1 });
  assert.ok(start.monoImpact > 0.7, 'impact frame starts strongly thresholded: ' + start.monoImpact);
  assert.equal(start.monoThreshold, 0.48);
  assert.ok(later.monoImpact < 0.05, 'threshold effect decays in ~2 frames: ' + later.monoImpact);
  const tuned: any = (PRO_PRESETS as any).monoImpact.evaluate(0, { intensity: 1 }, { monoThresholdAdd: 0.1, monoImpactMul: 0.5 });
  assert.ok(tuned.monoThreshold >= 0.579 && tuned.monoImpact <= 0.5, 'monoImpact overrides tune threshold and strength');
  assert.ok(EFFECT_FRAME_PRESETS.includes('invertImpact') && EFFECT_FRAME_PRESETS.includes('monoImpact'));
  const amv: any = (PRO_PRESETS as any).amvSfx.evaluate(0.3, { width: 1280, height: 720 });
  assert.equal(amv.colorLutPreset, 'coldSteel');
  assert.ok(amv.chroma > 0 && amv.bloomIntensity > 0.2 && amv.contrast >= 0.3 && amv.halation > 0.2, 'amvSfx carries the teal SFX-edit look');
});

test('scene frame selection rounds millisecond-precision HyperFrames times', () => {
  const html = buildSceneHtml({ timeline: [], overrides: {}, fps: 30, frames: 54, width: 64, height: 64, duration: 1.8, hasMatting: false });
  const renderLine = html.split('\n').find(line => line.includes('const i = Math.min(N - 1'));
  assert.ok(renderLine, 'renderAt frame index line exists');
  assert.ok(renderLine.includes('Math.round(t * FPS)'), 'nearest frame, not floor: ' + renderLine);
});

test('motion blur CLI flag is parsed and clamped', () => {
  const args = parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--motion-blur', '0.3']);
  assert.equal(args.motionBlur, 0.3);
  assert.equal(buildRunConfig(args).motionBlur, 0.3);
  assert.equal(buildRunConfig(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--motion-blur', '5'])).motionBlur, 0.8);
  assert.equal(buildRunConfig(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4'])).motionBlur, 0);
});

test('smoothCadence interpolates continuously across a multi-frame duplicate gap', async () => {
  const { poolIndexForSourceFrame } = await import('../../skills/openmotion-recreate/assets/effects/pro/rife-velocity.mjs');
  const sparse = [0, 2, 4]; const poolCount = 9;
  assert.equal(poolIndexForSourceFrame(1, sparse, poolCount), 0, 'default still holds duplicate gap');
  const a = poolIndexForSourceFrame(1, sparse, poolCount, true);
  const b = poolIndexForSourceFrame(1.5, sparse, poolCount, true);
  const c = poolIndexForSourceFrame(1.99, sparse, poolCount, true);
  assert.ok(a > 0 && a < b && b < c && c < poolIndexForSourceFrame(2, sparse, poolCount, true), 'smoothCadence position advances monotonically');
  const args = parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--smooth-cadence']);
  assert.equal(args.smoothCadence, true);
  assert.equal(buildRunConfig(args).smoothCadence, true);
  assert.equal(buildRunConfig(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4'])).smoothCadence, true, 'smooth cadence is the default (Twixtor-style)');
  assert.equal(buildRunConfig(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--no-smooth-cadence'])).smoothCadence, false);
});
