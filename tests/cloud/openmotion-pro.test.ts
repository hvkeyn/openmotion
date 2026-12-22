import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRO_RUN_SCHEMA, parseProArgs, buildRunConfig, buildDefaultTimeline, resolveRenderTempDir, getMaskConfidence, buildSceneHtml, finalMuxTarget } from '../../skills/openmotion-recreate/assets/effects/pro/openmotion-pro.mjs';
import { PRO_PRESETS, applyDofGate, DOF_PRESET_NAMES } from '../../skills/openmotion-recreate/assets/effects/pro/pro-presets.mjs';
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
  assert.ok(defaults.workDir.endsWith('b.work'));
  assert.equal(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--no-dedupe']).noDedupe, true);
  assert.equal(buildRunConfig(parseProArgs(['--video', 'a.mp4', '--out', 'b.mp4', '--no-dedupe'])).noDedupe, true);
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
  for (const name of ['ffmpeg', 'ffprobe', 'python', 'cv2', 'rembg (isnet-anime)', 'rife-ncnn-vulkan']) assert.ok(names.includes(name), 'missing dependency check ' + name);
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
  const fancy = finalMuxTarget('H:/renders/Godfall Protocol — финал (V18).mp4');
  assert.ok(fancy.alias !== null);
  assert.equal(path.dirname(fancy.muxOut), path.dirname(fancy.out));
  assert.ok(!/[\s"&()^!,;=]/.test(path.basename(fancy.muxOut)));
  assert.ok(fancy.muxOut.endsWith('.mp4'));
});
