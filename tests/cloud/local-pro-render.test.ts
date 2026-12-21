import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isLocalRequest, isLoopbackAddress, buildLocalProRenderArgs, LocalProRenderBridge, LocalProBridgeError, createLocalProRenderBridge } from '../../src/routes/local-pro-render.ts';
import { normalizeProMode } from '../../shared/pro-mode.ts';

class FakeChild extends EventEmitter {
  pid = 4242;
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  killed = false;
  kill() { this.killed = true; return true; }
}

test('localhost protection: only loopback socket + loopback Host header pass', () => {
  assert.equal(isLoopbackAddress('127.0.0.1'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackAddress('10.0.0.5'), false);
  assert.equal(isLoopbackAddress(undefined), false);
  assert.equal(isLocalRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'localhost:5173' } }), true);
  assert.equal(isLocalRequest({ socket: { remoteAddress: '::1' }, headers: { host: '[::1]:5173' } }), true);
  assert.equal(isLocalRequest({ socket: { remoteAddress: '10.0.0.5' }, headers: { host: 'localhost:5173' } }), false);
  assert.equal(isLocalRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'evil.example:5173' } }), false);

  const { handle } = createLocalProRenderBridge({ spawnProcess: (() => { throw new Error('must not spawn'); }) as any });
  let status = 0, body = '';
  const res: any = { writeHead: (code: number) => { status = code; }, end: (value?: string) => { body = String(value ?? ''); } };
  handle({ socket: { remoteAddress: '203.0.113.7' }, headers: { host: 'evil.example' }, url: '/api/local/pro-render', method: 'POST' } as any, res);
  assert.equal(status, 403);
  assert.match(body, /LOCAL_ONLY/);
});

test('spawn argument parsing for reference_combine.mjs --render --pro forwards pro and optional audio', () => {
  const pro = normalizeProMode({ enabled: true, style: 'vhs', matting: 'none', maxHeal: 2 });
  const args = buildLocalProRenderArgs({ repoRoot: '/repo', videoPath: '/clips/a.mp4', audioPath: '/audio/a.wav', outDir: '/out/job1', pro });
  assert.equal(args[0], path.join('/repo', 'skills/openmotion-recreate/scripts/reference_combine.mjs'));
  assert.equal(args[1], '/clips/a.mp4');
  assert.ok(args.includes('--render') && args.includes('--pro'));
  assert.equal(args[args.indexOf('--out') + 1], '/out/job1');
  assert.equal(args[args.indexOf('--style') + 1], 'vhs');
  assert.equal(args[args.indexOf('--matting') + 1], 'none');
  assert.equal(args[args.indexOf('--max-heal') + 1], '2');
  assert.equal(args[args.indexOf('--audio') + 1], '/audio/a.wav');
  const withoutAudio = buildLocalProRenderArgs({ repoRoot: '/repo', videoPath: '/clips/a.mp4', outDir: '/out/job2', pro });
  assert.ok(!withoutAudio.includes('--audio'));
});

test('a running GPU job takes the lock: a second start gets 409 BUSY and cancel releases it', () => {
  const workDir = mkdtempSync(path.join(tmpdir(), 'om-local-pro-'));
  try {
    const videoPath = path.join(workDir, 'clip.mp4'); writeFileSync(videoPath, 'x');
    const spawns: any[] = [];
    const fakeSpawn = (command: string, args: string[], options: any) => { spawns.push({ command, args, options }); return new FakeChild() as any; };
    const bridge = new LocalProRenderBridge({ repoRoot: path.resolve('.'), spawnProcess: fakeSpawn, now: () => 1, killProcess: () => {} });
    const { jobId } = bridge.startJob({ videoPath, outDir: path.join(workDir, 'out'), pro: { enabled: true, style: 'cyberpunk', matting: 'auto', maxHeal: 3 } });
    assert.equal(bridge.activeJobId, jobId);
    assert.equal(spawns.length, 1);
    assert.equal(spawns[0].args[spawns[0].args.indexOf('--style') + 1], 'cyberpunk');
    assert.throws(() => bridge.startJob({ videoPath, pro: {} }), (error: any) => error instanceof LocalProBridgeError && error.status === 409 && error.code === 'BUSY');
    assert.equal(spawns.length, 1, 'no second process while locked');
    assert.equal(bridge.cancelJob(jobId).state, 'cancelled');
    assert.equal(bridge.activeJobId, null);
    const second = bridge.startJob({ videoPath, outDir: path.join(workDir, 'out2'), pro: { enabled: true } });
    assert.ok(second.jobId && second.jobId !== jobId);
    assert.equal(spawns.length, 2, 'lock released after cancel');
    assert.throws(() => bridge.startJob({ videoPath: path.join(workDir, 'missing.mp4'), pro: {} }), (error: any) => error.status === 400 && error.code === 'VIDEO_NOT_FOUND');
  } finally { rmSync(workDir, { recursive: true, force: true }); }
});

