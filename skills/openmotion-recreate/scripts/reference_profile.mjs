#!/usr/bin/env node
/** One compact reference profile from the pinned `hyperframes measure` commands.
 * Usage: node reference_profile.mjs <video> [--out profile.json] [--work <dir>] [--cli <hyperframes.mjs>] [--no-look]
 * The profile is a draft of what the reference does: verify cut candidates, flashes and beats
 * against its frames; this is an overview, not a semantic judgement. */
import { spawn } from 'node:child_process';
import { access, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REFERENCE_PROFILE_SCHEMA = 'openmotion.reference-profile.v1';

export function buildReferenceProfile({ probe, cuts, events, outline, look }) {
  const list = Array.isArray(events?.events) ? events.events : [];
  const byType = type => list.filter(event => event.type === type).map(event => event.t).filter(Number.isFinite);
  const counts = { ...(events?.counts ?? {}), ...(outline?.counts ?? {}) };
  return {
    schema: REFERENCE_PROFILE_SCHEMA,
    source: {
      video: probe.video, width: probe.width, height: probe.height, fps: probe.fps, duration: probe.duration,
      frames: probe.frames, audio: Boolean(probe.audio), vfr: Boolean(probe.vfr),
    },
    shots: (cuts?.shots ?? outline?.shots ?? []).map(shot => ({ start: shot.start, end: shot.end, ...(shot.seconds === undefined ? {} : { seconds: shot.seconds }) })),
    cuts: (cuts?.cuts ?? []).map(cut => ({ t: cut.t, frame: cut.frame, change: cut.change })),
    notCuts: cuts?.not_cuts ?? [],
    events: {
      counts,
      flashes: byType('flash'), appears: byType('appear'), disappears: byType('disappear'),
      changes: byType('change'),
      /** The mapped outline names a flash inside a window (the plain event pass may not). */
      flashWindows: (outline?.windows ?? []).flatMap(window => (Array.isArray(window.what) ? window.what : [])
        .filter(text => typeof text === 'string' && /^flash\b/.test(text))
        .map(text => ({ start: window.start, end: window.end, text }))),
    },
    sound: outline?.sound ?? 'not-measured',
    windows: outline?.windows ?? [],
    look: look ?? null,
    notes: [
      'Cut candidates come from frame differencing; verify flashes, whips and fast moves against adjacent frames before authoring.',
      'Sound and beats exist only when the file has an audio track. A Coub muted mp4 has none: analyse the soundtrack separately.',
      'Motion curves are not aggregated here: measure one element at a time with `hyperframes measure curve`, or compare two clips with `measure energy`.',
    ],
  };
}

function parseArgs(argv) {
  const options = { video: undefined, out: undefined, work: undefined, cli: undefined, look: true };
  for (let index = 0; index < argv.length; index++) {
    const value = argv[index];
    if (value === '--out') options.out = argv[++index];
    else if (value === '--work') options.work = argv[++index];
    else if (value === '--cli') options.cli = argv[++index];
    else if (value === '--no-look') options.look = false;
    else if (value === '--help' || value === '-h') options.help = true;
    else if (!value.startsWith('--') && !options.video) options.video = value;
    else throw new Error(`Unknown argument: ${value}`);
  }
  return options;
}

async function exists(file) { try { await access(file); return true; } catch { return false; } }

async function findCli(explicit) {
  const candidates = [];
  if (explicit) candidates.push(explicit);
  if (process.env.OPENMOTION_HYPERFRAMES_CLI) candidates.push(process.env.OPENMOTION_HYPERFRAMES_CLI);
  for (const start of [process.cwd(), path.dirname(fileURLToPath(import.meta.url))]) {
    let directory = start;
    for (;;) {
      candidates.push(path.join(directory, 'node_modules/hyperframes/bin/hyperframes.mjs'));
      const parent = path.dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
  }
  for (const candidate of candidates) if (candidate && await exists(candidate)) return candidate;
  throw new Error('Cannot find hyperframes CLI. Pass --cli <path> or set OPENMOTION_HYPERFRAMES_CLI (see the reference-video runtime paths).');
}

function measure(cli, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'measure', ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', code => {
      let result;
      try { result = JSON.parse(stdout); } catch {}
      if (!result) { reject(new Error(`measure ${args[0]} exited ${code}: ${stderr.slice(0, 400)}`)); return; }
      if (result.ok === false) { reject(new Error(`measure ${args[0]}: ${result.error || 'failed'}${result.fix ? ' — ' + result.fix : ''}`)); return; }
      if (code !== 0) { reject(new Error(`measure ${args[0]} exited ${code}`)); return; }
      resolve(result);
    });
  });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help || !options.video) {
    console.log('Usage: node reference_profile.mjs <video> [--out profile.json] [--work <dir>] [--cli <hyperframes.mjs>] [--no-look]');
    process.exitCode = options.help ? 0 : 1;
    return;
  }
  const cli = await findCli(options.cli);
  const video = path.resolve(options.video);
  const work = path.resolve(options.work ?? path.join(os.tmpdir(), 'openmotion-reference-profile', path.basename(video, path.extname(video))));
  await mkdir(work, { recursive: true });
  const probe = await measure(cli, ['probe', video]);
  const cuts = await measure(cli, ['cuts', video]);
  const events = await measure(cli, ['events', video]);
  const outline = await measure(cli, ['events', video, '--map', '--out', work]);
  let look = null;
  if (options.look) {
    try { look = await measure(cli, ['look', video]); } catch (error) { look = { skipped: error.message }; }
  }
  const profile = buildReferenceProfile({ probe, cuts, events, outline, look });
  if (!options.out) { console.log(JSON.stringify(profile, null, 1)); return; }
  const file = path.resolve(options.out);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(profile, null, 1));
  console.log(`Wrote ${file}`);
  console.log(`source: ${profile.source.width}x${profile.source.height} @ ${profile.source.fps} fps, ${profile.source.duration}s, audio=${profile.source.audio}`);
  console.log(`shots: ${profile.shots.length}, cut candidates: ${profile.cuts.length}, flashes: ${profile.events.flashes.length}, sound: ${typeof profile.sound === 'string' ? profile.sound : JSON.stringify(profile.sound).slice(0, 120)}`);
  console.log(`evidence pictures: ${work}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error('REFERENCE_PROFILE_ERROR: ' + (error?.message ?? error)); process.exitCode = 1; });
}
