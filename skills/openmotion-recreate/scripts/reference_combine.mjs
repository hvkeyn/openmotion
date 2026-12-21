#!/usr/bin/env node
/** Reference combine: one command from a reference video to an editable HyperFrames skeleton.
 * Usage: node reference_combine.mjs <video> --out <dir> [--render] [--diff] [--pro] [--style default|cyberpunk|vhs|romantic] [--matting auto|none] [--max-heal 3] [--audio track] [--velocity auto|off]
 * Steps: reference profile -> per-frame luma peaks -> preset suggestions -> edit plan ->
 * stills-and-effects project (index.html) -> optional render and hyperframes diff.
 * The project is a timing/effect skeleton for the user's own footage, not a content rebuild. */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { suggestPresets } from './suggest_presets.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const profileScript = path.join(here, 'reference_profile.mjs');
const effectsScript = path.join(here, '../assets/effects/amv-effects.js');
const catalogPath = path.join(here, '../assets/effects/amv-core.json');

function parseArgs(argv) {
  const options = { video: undefined, out: undefined, render: false, diff: false, pro: false, style: 'default', matting: 'auto', maxHeal: 3, velocity: 'off' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') options.out = argv[++i];
    else if (argv[i] === '--render') options.render = true;
    else if (argv[i] === '--diff') options.diff = true;
    else if (argv[i] === '--pro') options.pro = true;
    else if (argv[i] === '--style') options.style = argv[++i];
    else if (argv[i] === '--matting') options.matting = argv[++i];
    else if (argv[i] === '--max-heal') options.maxHeal = Number(argv[++i]);
    else if (argv[i] === '--audio') options.audio = argv[++i];
    else if (argv[i] === '--velocity') options.velocity = argv[++i];
    else if (argv[i] === '--help' || argv[i] === '-h') options.help = true;
    else if (!argv[i].startsWith('--') && !options.video) options.video = argv[i];
    else throw new Error('Unknown argument: ' + argv[i]);
  }
  return options;
}

function run(command, args, { buffer = false } = {}) {
  const result = spawnSync(command, args, { maxBuffer: 256 * 1024 * 1024, encoding: buffer ? 'buffer' : 'utf8', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${path.basename(command)} exited ${result.status}: ${String(result.stderr ?? '').slice(0, 500)}`);
  return result.stdout;
}

function findCli() {
  if (process.env.OPENMOTION_HYPERFRAMES_CLI) return process.env.OPENMOTION_HYPERFRAMES_CLI;
  for (const start of [process.cwd(), here]) {
    let directory = start;
    for (;;) {
      const candidate = path.join(directory, 'node_modules/hyperframes/bin/hyperframes.mjs');
      if (existsSync(candidate)) return candidate;
      const parent = path.dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
  }
  return null;
}

/** Per-frame mean luma and the peaks above mean + 2.5 sd. */
export function lumaPeaks(gray, width, height, fps) {
  const size = width * height, count = Math.floor(gray.length / size);
  const means = [];
  for (let i = 0; i < count; i++) { let sum = 0; for (let j = 0; j < size; j++) sum += gray[i * size + j]; means.push(sum / size); }
  if (!count) return { fps, frames: 0, mean: 0, sd: 0, peaks: [] };
  const mean = means.reduce((a, b) => a + b, 0) / count;
  const sd = Math.sqrt(means.reduce((a, b) => a + (b - mean) * (b - mean), 0) / count);
  const peaks = [];
  for (let i = 0; i < count; i++) if (means[i] > mean + 2.5 * sd) peaks.push({ t: Number((i / fps).toFixed(3)), luma: Number(means[i].toFixed(1)) });
  return { fps, frames: count, mean: Number(mean.toFixed(1)), sd: Number(sd.toFixed(1)), peaks };
}

export function buildEditPlan(profile, suggestions, pro = { enabled: false, style: 'default', matting: 'auto', maxHeal: 3 }) {
  const atoms = [];
  for (const suggestion of suggestions.suggestions) {
    for (const at of suggestion.at ?? []) atoms.push({ kind: suggestion.preset, at, params: suggestion.params, confidence: suggestion.confidence, why: suggestion.why });
  }
  return { schema: 'openmotion.edit-plan.v1', source: profile.source?.video, style: suggestions.style, pro, atoms };
}

function html(profile, plan, fps) {
  const shots = profile.shots ?? [];
  const tags = shots.map((shot, index) => `      <img id="shot-${index}" class="shot clip" src="assets/shot-${String(index).padStart(2, '0')}.jpg" data-start="${shot.start}" data-duration="${Number((shot.end - shot.start).toFixed(3))}" data-track-index="0" alt="">`).join('\n');
  const lines = [];
  shots.forEach((shot, index) => {
    if (shot.end - shot.start >= 0.2) lines.push(`    AMV.punchZoom(tl, '#shot-${index}', { at: ${shot.start}, scale: 1.09, attack: 0.08, release: ${Math.max(0.16, (shot.end - shot.start) * 0.5).toFixed(2)} });`);
  });
  const flashes = [...new Set(plan.atoms.filter(atom => atom.kind === 'flash').map(atom => atom.at))];
  for (const at of flashes) lines.push(`    AMV.flash(tl, stage, { at: ${at}, color: '#ffffff', opacity: 0.55, hold: 0.04, decay: 0.14 });`);
  const shakes = [...new Set(plan.atoms.filter(atom => atom.kind === 'camera-shake').map(atom => atom.at))].slice(0, 4);
  shakes.forEach((at, i) => lines.push(`    AMV.cameraShake(tl, stage, { at: ${at}, amplitudePx: 8, rotationDeg: 0.5, frequencyHz: 15, decay: 0.22, seed: ${i + 1} });`));
  if (plan.atoms.some(atom => atom.kind === 'vignette')) lines.push(`    AMV.vignette(stage, { strength: 0.25, radiusPct: 75 });`);
  for (const atom of plan.atoms.filter(item => item.kind === 'light-leak' && Number.isFinite(item.at)).slice(0, 2)) lines.push(`    AMV.lightLeak(tl, stage, { at: ${atom.at}, color: '#59d8ff', opacity: 0.3, sweep: 0.5 });`);
  return `<!doctype html>
<html lang="en"><head><meta charset="UTF-8"><title>OpenMotion reference skeleton</title>
<script src="assets/gsap.min.js"></script>
<script src="assets/amv-effects.js"></script>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body { width: 100%; height: 100%; overflow: hidden; background: #000; }
  #stage { position: absolute; inset: 0; overflow: hidden; width: 100%; height: 100%; }
  .shot { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; transform-origin: 50% 50%; }
</style></head><body>
  <div id="stage" data-composition-id="main" data-start="0" data-duration="${profile.source.duration}" data-width="${profile.source.width}" data-height="${profile.source.height}" data-fps="${fps}">
${tags}
  </div>
  <script>
    window.__timelines = window.__timelines || {};
    const tl = gsap.timeline({ paused: true });
    const stage = document.getElementById('stage');
${lines.join('\n')}
    window.__timelines["main"] = tl;
    tl.seek(0);
  </script>
</body></html>
`;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help || !options.video || !options.out) {
    console.log('Usage: node reference_combine.mjs <video> --out <dir> [--render] [--diff] [--pro] [--style default|cyberpunk|vhs|romantic] [--matting auto|none] [--max-heal 3] [--audio track] [--velocity auto|off]');
    process.exitCode = options.help ? 0 : 1; return;
  }
  const out = path.resolve(options.out);
  const project = path.join(out, 'project');
  const assets = path.join(project, 'assets');
  mkdirSync(assets, { recursive: true });
  const video = path.resolve(options.video);
  const profilePath = path.join(out, 'reference-profile.json');
  run(process.execPath, [profileScript, video, '--out', profilePath, '--work', path.join(out, 'evidence')]);
  const profile = JSON.parse(readFileSync(profilePath, 'utf8'));
  const fps = Number(profile.source.fps) || 30;
  const ffmpeg = process.env.HYPERFRAMES_FFMPEG_PATH || 'ffmpeg';
  let luma = { peaks: [] };
  try {
    const gray = run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', video, '-vf', `fps=${fps},scale=32:18,format=gray`, '-f', 'rawvideo', '-'], { buffer: true });
    luma = lumaPeaks(gray, 32, 18, fps);
    writeFileSync(path.join(out, 'luma.json'), JSON.stringify(luma, null, 1));
  } catch (error) { console.error('luma analysis skipped: ' + error.message); }
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  const suggestions = suggestPresets(profile, catalog);
  writeFileSync(path.join(out, 'suggestions.json'), JSON.stringify(suggestions, null, 1));
  const pro = { enabled: Boolean(options.pro), style: options.style || 'default', matting: options.matting || 'auto', maxHeal: Number(options.maxHeal || 3), velocity: options.velocity === 'auto' ? 'auto' : 'off' };
  const plan = buildEditPlan(profile, suggestions, pro);
  writeFileSync(path.join(out, 'edit-plan.json'), JSON.stringify(plan, null, 1));

  const shots = profile.shots ?? [];
  const titlePrefix = path.basename(video, path.extname(video)).replace(/[^a-z0-9_-]+/gi, '-').slice(0, 40);
  shots.forEach((shot, index) => {
    const target = path.join(assets, `shot-${String(index).padStart(2, '0')}.jpg`);
    if (existsSync(target)) return;
    const mid = (shot.start + shot.end) / 2;
    run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(mid), '-i', video, '-frames:v', '1', '-vf', 'scale=1280:-2', '-q:v', '2', target]);
  });
  copyFileSync(path.join(here, '../../../node_modules/gsap/dist/gsap.min.js'), path.join(assets, 'gsap.min.js'));
  copyFileSync(effectsScript, path.join(assets, 'amv-effects.js'));
  writeFileSync(path.join(project, 'index.html'), html(profile, plan, fps));
  writeFileSync(path.join(project, 'meta.json'), JSON.stringify({ id: titlePrefix, title: titlePrefix, kind: 'reference-skeleton', pro }, null, 2));
  writeFileSync(path.join(project, 'hyperframes.json'), JSON.stringify({ fps, width: profile.source.width, height: profile.source.height }, null, 2));

  const summary = [
    `Reference combine: ${video} -> ${out}`,
    `source ${profile.source.width}x${profile.source.height} @ ${fps} fps, ${profile.source.duration}s; shots ${shots.length}; cuts ${(profile.cuts ?? []).length}`,
    `luma peaks: ${luma.peaks.map(peak => peak.t).join(', ') || 'none'}`,
    `suggested presets: ${suggestions.suggestions.map(item => item.preset).join(', ') || 'none'}`,
    `editable skeleton: ${path.join(project, 'index.html')}`,
    ...(options.render ? ['rendering...'] : []),
  ];
  console.log(summary.join('\n'));

  if (options.render) {
    const cli = findCli();
    if (!cli) throw new Error('hyperframes CLI not found: set OPENMOTION_HYPERFRAMES_CLI');
    const rendered = path.join(out, 'remake.mp4');
    run(process.execPath, [cli, 'render', project, '--output', rendered, '--fps', String(fps), '--quality', 'draft']);
    console.log('rendered: ' + rendered);
    if (pro.enabled) {
      const proCli = path.join(here, '../assets/effects/pro/openmotion-pro.mjs');
      const proDir = path.join(out, 'pro');
      mkdirSync(proDir, { recursive: true });
      const proResult = spawnSync(process.execPath, [proCli, '--video', video, '--out', path.join(proDir, 'result.mp4'), '--fps', String(fps),
        '--width', String(profile.source.width), '--matting', pro.matting, '--style', pro.style, '--max-heal', String(pro.maxHeal),
        '--velocity', pro.velocity,
        ...(options.audio ? ['--audio', path.resolve(options.audio)] : []),
        '--work-dir', path.join(proDir, 'work')], { stdio: 'inherit', windowsHide: true });
      if (proResult.status !== 0) throw new Error('openmotion-pro render failed (exit ' + proResult.status + ')');
      const proManifestPath = path.join(proDir, 'manifest.json');
      if (existsSync(proManifestPath)) {
        // Attach the openmotion.pro-run.v1 manifest (matting.provider, qa.summary, heal.*, timeline) to the main edit plan.
        plan.proRun = JSON.parse(readFileSync(proManifestPath, 'utf8'));
        writeFileSync(path.join(out, 'edit-plan.json'), JSON.stringify(plan, null, 1));
      }
      console.log('pro render: ' + path.join(proDir, 'result.mp4'));
    }
    if (options.diff) {
      // A below-threshold diff is a normal result (exit 1), not a tool failure: read its JSON.
      const result = spawnSync(process.execPath, [cli, 'diff', video, rendered, '--json', '--out', path.join(out, 'diff')], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
      const diff = result.stdout;
      if (!diff.trim().startsWith('{')) throw new Error('hyperframes diff produced no JSON: ' + String(result.stderr).slice(0, 300));
      writeFileSync(path.join(out, 'diff.json'), diff);
      const parsed = JSON.parse(diff);
      console.log(`diff: mean SSIM ${parsed.ssim.mean}, p05 ${parsed.ssim.p05}, pass=${parsed.pass}`);
    }
  }
  const report = [ ...summary, '', 'This is a timing/effect skeleton: the stills stand in for source footage. Confirm every candidate on the frames and use your own media for the final project.' ].join('\n');
  writeFileSync(path.join(out, 'combine-summary.txt'), report);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error('REFERENCE_COMBINE_ERROR: ' + (error?.message ?? error)); process.exitCode = 1; });
}



