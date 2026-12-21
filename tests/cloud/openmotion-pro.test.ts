import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRO_RUN_SCHEMA, parseProArgs, buildRunConfig, buildDefaultTimeline } from '../../skills/openmotion-recreate/assets/effects/pro/openmotion-pro.mjs';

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
