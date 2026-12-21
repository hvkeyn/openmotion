/** Local-only bridge for the Studio ProRenderPanel: starts reference_combine.mjs --render --pro on the
 * local GPU, streams its progress over SSE and cancels the subprocess. Mounted by the Studio Vite dev
 * middleware (never part of a production deployment). Loopback socket address is mandatory. */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeProMode } from '../../shared/pro-mode.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const LOCAL_PRO_ROUTE = '/api/local/pro-render';
export const DEFAULT_REPO_ROOT = path.resolve(HERE, '../..');

export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  const value = address.toLowerCase();
  return value === '127.0.0.1' || value === '::1' || value === '::ffff:127.0.0.1';
}

/** True only for a direct loopback connection whose Host header is also a loopback name. */
export function isLocalRequest(req: { socket?: { remoteAddress?: string }; remoteAddress?: string; headers?: Record<string, string | string[] | undefined> }): boolean {
  const address = req.socket?.remoteAddress ?? req.remoteAddress;
  if (!isLoopbackAddress(address)) return false;
  const rawHost = req.headers?.host;
  const host = Array.isArray(rawHost) ? rawHost[0] : rawHost;
  if (!host) return true;
  const hostname = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1).toLowerCase() : host.split(':')[0].toLowerCase();
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
}

/** Arguments for spawning reference_combine.mjs (pure, testable). `--audio` is forwarded when provided. */
export function buildLocalProRenderArgs(input: { repoRoot: string; videoPath: string; audioPath?: string | null; outDir: string; pro: ReturnType<typeof normalizeProMode> }): string[] {
  const cli = path.join(input.repoRoot, 'skills/openmotion-recreate/scripts/reference_combine.mjs');
  const args = [cli, input.videoPath, '--out', input.outDir, '--render', '--pro', '--style', input.pro.style, '--matting', input.pro.matting, '--max-heal', String(input.pro.maxHeal), '--velocity', input.pro.velocity ?? 'off'];
  if (input.audioPath) args.push('--audio', input.audioPath);
  return args;
}

export class LocalProBridgeError extends Error {
  status: number; code: string;
  constructor(status: number, code: string, message = code) { super(message); this.status = status; this.code = code; }
}

export interface LocalProJob {
  id: string; state: 'running' | 'done' | 'error' | 'cancelled'; logs: string[]; createdAt: number;
  videoPath: string; audioPath: string | null; outDir: string; child?: ChildProcess;
  result?: { manifest: any; videoPath: string; editPlanPath: string }; error?: string;
}

export interface LocalProBridgeOptions {
  repoRoot?: string; nodePath?: string;
  spawnProcess?: (command: string, args: string[], options: Record<string, unknown>) => ChildProcess;
  killProcess?: (child: ChildProcess) => void;
  now?: () => number;
  defaultOutRoot?: string;
}

type Client = ServerResponse;
const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, JSON_HEADERS); res.end(JSON.stringify(payload));
}

async function readJsonBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new LocalProBridgeError(400, 'INVALID_JSON', 'Request body must be JSON'); }
}

export function defaultTerminateChild(child: ChildProcess, platform: NodeJS.Platform = process.platform): void {
  if (!child.pid) { try { child.kill(); } catch { /* already gone */ } return; }
  if (platform === 'win32') {
    try { spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch { /* fall through */ }
    try { child.kill(); } catch { /* exited */ }
  } else {
    try { child.kill('SIGTERM'); } catch { /* exited */ }
  }
}

export class LocalProRenderBridge {
  private readonly jobs = new Map<string, LocalProJob>();
  private readonly clients = new Map<string, Set<Client>>();
  private activeId: string | null = null;
  private readonly repoRoot: string;
  private readonly nodePath: string;
  private readonly spawnProcess: NonNullable<LocalProBridgeOptions['spawnProcess']>;
  private readonly killProcess: (child: ChildProcess) => void;
  private readonly now: () => number;
  private readonly defaultOutRoot: string;

  constructor(options: LocalProBridgeOptions = {}) {
    this.repoRoot = options.repoRoot ?? DEFAULT_REPO_ROOT;
    this.nodePath = options.nodePath ?? process.execPath;
    this.spawnProcess = options.spawnProcess ?? (spawn as unknown as NonNullable<LocalProBridgeOptions['spawnProcess']>);
    this.killProcess = options.killProcess ?? ((child) => defaultTerminateChild(child));
    this.now = options.now ?? Date.now;
    this.defaultOutRoot = options.defaultOutRoot ?? path.join(os.tmpdir(), 'openmotion-pro-bridge');
  }

  get activeJobId(): string | null { return this.activeId; }

  /** Validate inputs and spawn reference_combine. Throws LocalProBridgeError (400/409). */
  startJob(input: { videoPath?: unknown; audioPath?: unknown; outDir?: unknown; pro?: unknown }): { jobId: string } {
    const videoPath = typeof input.videoPath === 'string' ? input.videoPath.trim() : '';
    if (!videoPath) throw new LocalProBridgeError(400, 'VIDEO_REQUIRED', 'videoPath is required');
    const resolvedVideo = path.resolve(videoPath);
    if (!existsSync(resolvedVideo) || !statSync(resolvedVideo).isFile()) throw new LocalProBridgeError(400, 'VIDEO_NOT_FOUND', 'videoPath does not exist');
    let audioPath: string | null = null;
    if (typeof input.audioPath === 'string' && input.audioPath.trim()) {
      audioPath = path.resolve(input.audioPath.trim());
      if (!existsSync(audioPath) || !statSync(audioPath).isFile()) throw new LocalProBridgeError(400, 'AUDIO_NOT_FOUND', 'audioPath does not exist');
    }
    if (this.activeId) throw new LocalProBridgeError(409, 'BUSY', 'Another local pro render is already running');
    const pro = normalizeProMode(input.pro);
    const jobId = randomUUID();
    const outDir = typeof input.outDir === 'string' && input.outDir.trim() ? path.resolve(input.outDir.trim()) : path.join(this.defaultOutRoot, jobId);
    mkdirSync(outDir, { recursive: true });
    const args = buildLocalProRenderArgs({ repoRoot: this.repoRoot, videoPath: resolvedVideo, audioPath, outDir, pro });
    const job: LocalProJob = { id: jobId, state: 'running', logs: [], createdAt: this.now(), videoPath: resolvedVideo, audioPath, outDir };
    this.jobs.set(jobId, job); this.clients.set(jobId, new Set()); this.activeId = jobId;
    let child: ChildProcess;
    try {
      child = this.spawnProcess(this.nodePath, args, { cwd: this.repoRoot, env: { ...process.env }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      this.finish(jobId, 'error', (error as Error).message);
      throw new LocalProBridgeError(500, 'SPAWN_FAILED', (error as Error).message);
    }
    job.child = child;
    const wire = (stream: NodeJS.ReadableStream | null | undefined) => {
      if (!stream) return; let buffer = '';
      stream.on('data', (chunk: Buffer | string) => {
        buffer += chunk.toString(); let index: number;
        while ((index = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, index).replace(/\r$/, ''); buffer = buffer.slice(index + 1);
          this.pushLog(jobId, line);
        }
      });
      stream.on('end', () => { if (buffer.trim()) { this.pushLog(jobId, buffer.trim()); buffer = ''; } });
    };
    wire(child.stdout as unknown as NodeJS.ReadableStream | null); wire(child.stderr as unknown as NodeJS.ReadableStream | null);
    child.on('error', (error: Error) => this.finish(jobId, 'error', error.message));
    child.on('close', (code: number | null) => {
      const current = this.jobs.get(jobId); if (!current || current.state !== 'running') return;
      if (code === 0) {
        try {
          const editPlanPath = path.join(outDir, 'edit-plan.json');
          const manifestPath = path.join(outDir, 'pro', 'manifest.json');
          let manifest: any = null;
          if (existsSync(editPlanPath)) manifest = JSON.parse(readFileSync(editPlanPath, 'utf8'))?.proRun ?? null;
          if (!manifest && existsSync(manifestPath)) manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
          if (manifest) {
            const result = { manifest, videoPath: path.join(outDir, 'pro', 'result.mp4'), editPlanPath };
            current.result = result; this.finish(jobId, 'done');
          } else this.finish(jobId, 'error', 'Render finished without an openmotion.pro-run.v1 manifest');
        } catch (error) { this.finish(jobId, 'error', (error as Error).message); }
      } else this.finish(jobId, 'error', `reference_combine.mjs exited with code ${code}`);
    });
    return { jobId };
  }

  private pushLog(jobId: string, line: string): void {
    const job = this.jobs.get(jobId); if (!job) return;
    job.logs.push(line); if (job.logs.length > 4000) job.logs.splice(0, job.logs.length - 4000);
    this.broadcast(jobId, 'log', { line });
  }

  private broadcast(jobId: string, event: 'log' | 'done' | 'error', payload: unknown): void {
    const clients = this.clients.get(jobId); if (!clients) return;
    const chunk = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of clients) { try { res.write(chunk); } catch { clients.delete(res); } }
  }

  private finish(jobId: string, state: 'done' | 'error' | 'cancelled', error?: string): void {
    const job = this.jobs.get(jobId); if (!job) return;
    job.state = state; if (error) job.error = error;
    if (this.activeId === jobId) this.activeId = null;
    if (state === 'done' && job.result) this.broadcast(jobId, 'done', { manifest: job.result.manifest, videoPath: job.result.videoPath, editPlanPath: job.result.editPlanPath });
    else this.broadcast(jobId, 'error', { message: error ?? (state === 'cancelled' ? 'Cancelled' : 'Local pro render failed'), code: state === 'cancelled' ? 'CANCELLED' : 'RENDER_FAILED' });
    const clients = this.clients.get(jobId);
    if (clients) { for (const res of clients) { try { res.end(); } catch { /* disconnected */ } } clients.clear(); }
  }

  cancelJob(jobId: string): { ok: boolean; state: string } {
    const job = this.jobs.get(jobId);
    if (!job) throw new LocalProBridgeError(404, 'JOB_NOT_FOUND');
    if (job.state !== 'running') return { ok: false, state: job.state };
    job.state = 'cancelled'; if (this.activeId === jobId) this.activeId = null;
    if (job.child) this.killProcess(job.child);
    this.broadcast(jobId, 'error', { message: 'Cancelled by the user', code: 'CANCELLED' });
    const clients = this.clients.get(jobId); if (clients) { for (const res of clients) { try { res.end(); } catch { /* disconnected */ } } clients.clear(); }
    return { ok: true, state: 'cancelled' };
  }

  private stream(jobId: string, req: IncomingMessage, res: ServerResponse): void {
    const job = this.jobs.get(jobId);
    if (!job) { sendJson(res, 404, { error: 'JOB_NOT_FOUND' }); return; }
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(': connected\n\n');
    for (const line of job.logs) res.write(`event: log\ndata: ${JSON.stringify({ line })}\n\n`);
    if (job.state === 'done' && job.result) { res.write(`event: done\ndata: ${JSON.stringify({ manifest: job.result.manifest, videoPath: job.result.videoPath, editPlanPath: job.result.editPlanPath })}\n\n`); res.end(); return; }
    if (job.state !== 'running') { res.write(`event: error\ndata: ${JSON.stringify({ message: job.error ?? 'Local pro render ended', code: job.state === 'cancelled' ? 'CANCELLED' : 'RENDER_FAILED' })}\n\n`); res.end(); return; }
    this.clients.get(jobId)?.add(res);
    req.on('close', () => { this.clients.get(jobId)?.delete(res); });
  }

  handle = (req: IncomingMessage, res: ServerResponse): void => {
    if (!isLocalRequest(req)) { sendJson(res, 403, { error: 'LOCAL_ONLY' }); return; }
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '') || '/';
    if (pathname === LOCAL_PRO_ROUTE && req.method === 'POST') {
      readJsonBody(req).then(body => { try { const result = this.startJob(body ?? {}); sendJson(res, 202, result); }
        catch (error) { const e = error as LocalProBridgeError; sendJson(res, e.status ?? 500, { error: e.code ?? 'INTERNAL', message: e.message }); } })
        .catch(error => sendJson(res, (error as LocalProBridgeError).status ?? 400, { error: (error as LocalProBridgeError).code ?? 'BAD_REQUEST', message: (error as Error).message }));
      return;
    }
    if (pathname === LOCAL_PRO_ROUTE && req.method === 'GET') {
      sendJson(res, 200, { activeJobId: this.activeId, jobs: [...this.jobs.values()].map(job => ({ id: job.id, state: job.state, videoPath: job.videoPath, outDir: job.outDir, createdAt: job.createdAt })) });
      return;
    }
    const prefix = LOCAL_PRO_ROUTE + '/';
    if (pathname.startsWith(prefix)) {
      const rest = pathname.slice(prefix.length).split('/');
      const jobId = decodeURIComponent(rest[0] ?? ''), action = rest[1];
      if (action === 'stream' && req.method === 'GET') { this.stream(jobId, req, res); return; }
      if (action === 'cancel' && req.method === 'POST') {
        try { sendJson(res, 200, this.cancelJob(jobId)); }
        catch (error) { const e = error as LocalProBridgeError; sendJson(res, e.status ?? 500, { error: e.code ?? 'INTERNAL' }); }
        return;
      }
    }
    sendJson(res, 404, { error: 'NOT_FOUND' });
  };
}

export function createLocalProRenderBridge(options: LocalProBridgeOptions = {}): { handle: (req: IncomingMessage, res: ServerResponse) => void; bridge: LocalProRenderBridge } {
  const bridge = new LocalProRenderBridge(options);
  return { handle: bridge.handle, bridge };
}


