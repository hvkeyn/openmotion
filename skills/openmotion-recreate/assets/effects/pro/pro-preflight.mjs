/** pro-preflight.mjs вЂ” Fast Pre-Flight Audit (Stage 17).
 * Renders ~12 beat-peak / preset-boundary frames in headless Chrome at 640x360 via
 * the same generated scene HTML + ProCompositor, WITHOUT HyperFrames/MP4 encoding.
 * pro-healer consumes the returned QA report to pick overrides before one final high render. */
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { auditFrames, selectPreflightTimes } from './pro-qa.mjs';
import { resolveTimelineAt, EFFECT_FRAME_PRESETS } from './pro-presets.mjs';

export function findPreflightChrome() {
  return [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find(p => existsSync(p)) ?? null;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml' };

function serveDir(siteDir) {
  const server = createServer((req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      const target = path.resolve(siteDir, rel);
      if (!target.startsWith(path.resolve(siteDir) + path.sep) && target !== path.resolve(siteDir)) { res.writeHead(403); res.end(); return; }
      if (!existsSync(target)) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': MIME[path.extname(target).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(readFileSync(target));
    } catch { res.writeHead(500); res.end(); }
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/**
 * @param {{siteDir:string,workDir:string,timeline:any[],fps:number,frames:number,hasMatting?:boolean,fgDir?:string|null,python?:string,width?:number,height?:number,maxFrames?:number,htmlFile?:string,chromePath?:string,timeoutMs?:number}} options
 */
export async function preflightAudit(options) {
  const { siteDir, workDir, timeline, fps, frames, hasMatting = false, fgDir = null, python = 'python', width = 640, height = 360,
    maxFrames = 12, htmlFile = 'preflight.html', timeoutMs = 180000 } = options;
  const chrome = options.chromePath || findPreflightChrome();
  if (!chrome) throw new Error('preflight unavailable: Chrome/Edge not found');
  const duration = frames / fps;
  const times = selectPreflightTimes(timeline, duration, { max: maxFrames })
    .filter(t => !EFFECT_FRAME_PRESETS.includes(resolveTimelineAt(timeline, t)?.preset));
  const outDir = path.join(workDir, 'preflight');
  rmSync(outDir, { recursive: true, force: true }); mkdirSync(outDir, { recursive: true });
  const server = await serveDir(siteDir); const port = server.address().port;
  let browser;
  try {
    browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox', '--ignore-gpu-blocklist', '--enable-webgl', '--use-gl=angle', '--use-angle=d3d11', '--enable-gpu-rasterization'] });
    const page = await browser.newPage();
    page.on('pageerror', () => {});
    await page.goto(`http://127.0.0.1:${port}/${htmlFile}`, { waitUntil: 'load', timeout: timeoutMs });
    await page.waitForFunction('typeof window.__proRenderAt === "function"', { timeout: timeoutMs });
    const gpuRenderer = await page.evaluate(() => { const c = document.createElement('canvas'); const g = c.getContext('webgl2'); if (!g) return null; const e = g.getExtension('WEBGL_debug_renderer_info'); return e ? String(g.getParameter(e.UNMASKED_RENDERER_WEBGL)) : String(g.getParameter(g.RENDERER)); });
    const dims = await page.evaluate(() => { const c = document.getElementById('gl'); return { width: c.width, height: c.height }; });
    for (let i = 0; i < times.length; i++) {
      const dataUrl = await page.evaluate((t) => { window.__proRenderAt(t); const c = document.getElementById('gl'); return c.toDataURL('image/png'); }, times[i]);
      writeFileSync(path.join(outDir, `p${i}.png`), Buffer.from(String(dataUrl).split(',')[1], 'base64'));
    }
    await browser.close(); browser = null;
    const indexFrames = times.map((t, i) => {
      const seg = resolveTimelineAt(timeline, t) ?? {};
      const peak = seg.preset === 'hardImpact' && Number.isFinite(seg.peak) && Math.abs(t - seg.peak) <= 0.09;
      const entry = { file: `t${i}.rgba`, t, preset: seg.preset ?? null, peak };
      if (hasMatting && fgDir) entry.mask = `mask${i}.rgba`;
      return entry;
    });
    const payload = { frames: [], masks: [], width: dims.width || width, height: dims.height || height };
    times.forEach((t, i) => payload.frames.push([path.join(outDir, `p${i}.png`), path.join(outDir, `t${i}.rgba`)]));
    if (hasMatting && fgDir) {
      times.forEach((t, i) => {
        const index = Math.min(frames - 1, Math.floor(t * fps));
        payload.masks.push([path.join(fgDir, `frame-${String(index + 1).padStart(4, '0')}.png`), path.join(outDir, `mask${i}.rgba`)]);
      });
    }
    const code = "import sys, json, cv2\n" +
      "d = json.loads(sys.argv[1]); W, H = d['width'], d['height']\n" +
      "for src, dst in d['frames']:\n    img = cv2.imread(src, cv2.IMREAD_COLOR)\n    if img is None: raise SystemExit('preflight png missing: ' + src)\n    open(dst, 'wb').write(cv2.cvtColor(img, cv2.COLOR_BGR2RGBA).tobytes())\n" +
      "for src, dst in d['masks']:\n    img = cv2.imread(src, cv2.IMREAD_UNCHANGED)\n    if img is None or img.ndim != 3 or img.shape[2] != 4: raise SystemExit('preflight alpha missing: ' + src)\n    a = cv2.resize(img[:, :, 3], (W, H), interpolation=cv2.INTER_AREA)\n    open(dst, 'wb').write(a.tobytes())\n";
    if (python) {
      const r = spawnSync(python, ['-c', code, JSON.stringify(payload)], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error('preflight frame conversion failed: ' + String(r.stderr).slice(0, 200));
    }
    writeFileSync(path.join(outDir, 'index.json'), JSON.stringify({ width: dims.width || width, height: dims.height || height, frames: indexFrames }));
    const report = await auditFrames(outDir, []);
    report.preflight = { times, frames: indexFrames.length, width: dims.width || width, height: dims.height || height, renderer: gpuRenderer };
    writeFileSync(path.join(outDir, 'qa-report.json'), JSON.stringify(report, null, 1));
    return report;
  } finally {
    if (browser) { try { await browser.close(); } catch {} }
    await new Promise(resolve => server.close(resolve));
  }
}

