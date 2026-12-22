import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const proDir = path.resolve(here, '../../skills/openmotion-recreate/assets/effects/pro');
const chromePath = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].filter(Boolean).find(p => existsSync(p as string)) as string | undefined;

const near = (a: number[], b: number[], tolerance = 16) => a.every((v, i) => Math.abs(v - b[i]) <= tolerance);
const rgb = (p: number[]) => p.slice(0, 3);
const isRed = (p: number[]) => p[0] > 190 && p[1] < 70 && p[2] < 70;
const isGreen = (p: number[]) => p[1] > 190 && p[0] < 70 && p[2] < 70;
const isBlue = (p: number[]) => p[2] > 190 && p[0] < 70 && p[1] < 70;
const isWhite = (p: number[]) => p[0] > 200 && p[1] > 200 && p[2] > 200;
const isYellow = (p: number[]) => p[0] > 190 && p[1] > 190 && p[2] < 90;

test('ProCompositor: WebGL top-left orientation, opaque sharp FG, Light Wrap confined to the inner edge band', { skip: !chromePath, timeout: 120000 }, async () => {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><html><body></body></html>'); return; }
    const name = path.basename(url.pathname);
    if (name.endsWith('.mjs') && existsSync(path.join(proDir, name))) {
      res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(readFileSync(path.join(proDir, name))); return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as any).port;
  let browser: any;
  try {
    browser = await puppeteer.launch({ executablePath: chromePath, headless: true,
      args: ['--no-sandbox', '--ignore-gpu-blocklist', '--enable-webgl', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
    const page = await browser.newPage();
    page.on('pageerror', (e: Error) => console.error('pageerror', e.message));
    await page.goto(`http://127.0.0.1:${port}/`);
    const result = await page.evaluate(async () => {
      const moduleUrl: string = '/pro-compositor.mjs';
      const { ProCompositor } = await import(moduleUrl);
      const W = 160, H = 100;
      const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H; document.body.appendChild(canvas);
      const comp = new ProCompositor(canvas);
      const bg = document.createElement('canvas'); bg.width = W; bg.height = H; const b = bg.getContext('2d')!;
      b.fillStyle = 'rgb(255,0,0)'; b.fillRect(0, 0, W / 2, H / 2);          // top-left (canvas coords)
      b.fillStyle = 'rgb(0,255,0)'; b.fillRect(W / 2, 0, W / 2, H / 2);      // top-right
      b.fillStyle = 'rgb(0,0,255)'; b.fillRect(0, H / 2, W / 2, H / 2);      // bottom-left
      b.fillStyle = 'rgb(255,255,255)'; b.fillRect(W / 2, H / 2, W / 2, H / 2); // bottom-right
      const fg = document.createElement('canvas'); fg.width = W; fg.height = H; const f = fg.getContext('2d')!;
      f.clearRect(0, 0, W, H); f.fillStyle = 'rgb(255,255,0)'; f.fillRect(60, 32, 40, 36); // opaque yellow box, transparent elsewhere
      comp.setTexture(0, bg); comp.setTexture(1, bg); comp.setForeground(fg);
      const base: any = { time: 0, mix: 0, zoom: 1, rotate: 0, shakeX: 0, shakeY: 0, chroma: 0, distort: 0,
        bloomIntensity: 0, bloomThreshold: 0.99, bloomKnee: 0.1, bloomRadius: 1, contrast: 0, saturation: 1,
        vignette: 0, grain: 0, exposure: 1, motionBlur: false, wrapIntensity: 0, wrapTint: [1, 1, 1], wrapMode: 'screen',
        dofBlurRadius: 0, dofAperture: 0 };
      const sample = () => {
        const t = document.createElement('canvas'); t.width = W; t.height = H; const g = t.getContext('2d')!;
        g.drawImage(canvas, 0, 0); const px = (x: number, y: number) => Array.from(g.getImageData(x, y, 1, 1).data);
        return { topLeft: px(10, 10), topRight: px(W - 10, 10), bottomLeft: px(10, H - 10), bottomRight: px(W - 10, H - 10),
          center: px(80, 50), outside: px(30, 50), leftInside: px(62, 50) };
      };
      comp.render({ ...base }); const plain = sample();
      comp.render({ ...base, wrapIntensity: 1 }); const wrapped = sample();
      // Mid-ground layer: magenta block behind the foreground, in front of the background.
      const midCanvas = document.createElement('canvas'); midCanvas.width = W; midCanvas.height = H; const mc = midCanvas.getContext('2d')!;
      mc.fillStyle = 'rgb(255,0,255)'; mc.fillRect(10, 10, 20, 20); // top-left background area
      mc.fillStyle = 'rgb(0,255,255)'; mc.fillRect(72, 44, 16, 12); // overlaps the yellow FG box
      comp.setMidGround(midCanvas);
      comp.render({ ...base }); const withMid = sample();
      return { plain, wrapped, withMid };
    });

    // 1) Orientation: the DOM top-left quadrant of the source must stay top-left after the WebGL pass.
    assert.ok(isRed(result.plain.topLeft), 'top-left should be red: ' + result.plain.topLeft);
    assert.ok(isGreen(result.plain.topRight), 'top-right should be green: ' + result.plain.topRight);
    assert.ok(isBlue(result.plain.bottomLeft), 'bottom-left should be blue: ' + result.plain.bottomLeft);
    assert.ok(isWhite(result.plain.bottomRight), 'bottom-right should be white: ' + result.plain.bottomRight);
    // 2) FG alpha: the opaque yellow box replaces the background, outside stays background (no halo).
    assert.ok(isYellow(result.plain.center), 'FG centre should be opaque yellow: ' + result.plain.center);
    assert.ok(isBlue(result.plain.outside), 'outside the FG must remain background: ' + result.plain.outside);
    // 3) Light Wrap after the fix: the interior stays sharp (no wash), nothing spills outside.
    assert.ok(near(rgb(result.wrapped.center), rgb(result.plain.center), 12), 'FG centre must not be washed by wrap: ' + result.wrapped.center + ' vs ' + result.plain.center);
    assert.ok(near(rgb(result.wrapped.outside), rgb(result.plain.outside), 12), 'wrap must not spill outside the silhouette: ' + result.wrapped.outside + ' vs ' + result.plain.outside);
    // 4) Mid-ground layer sits in front of the background but behind the foreground.
    assert.ok(result.withMid.topLeft[0] > 190 && result.withMid.topLeft[2] > 190 && result.withMid.topLeft[1] < 90, 'mid-ground magenta must cover background: ' + result.withMid.topLeft);
    assert.ok(isYellow(result.withMid.center), 'foreground must stay above mid-ground: ' + result.withMid.center);
  } finally {
    if (browser) await browser.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
