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
      // Stage 17: sharpen/clarity/flare sample the FINAL bg+fg composite.
      const readPixels = () => {
        const t = document.createElement('canvas'); t.width = W; t.height = H; const g = t.getContext('2d')!;
        g.drawImage(canvas, 0, 0); return (x: number, y: number) => Array.from(g.getImageData(x, y, 1, 1).data);
      };
      const greyBg = document.createElement('canvas'); greyBg.width = W; greyBg.height = H; const gb = greyBg.getContext('2d')!;
      gb.fillStyle = 'rgb(80,80,80)'; gb.fillRect(0, 0, W, H);
      const pattern = document.createElement('canvas'); pattern.width = W; pattern.height = H; const pg = pattern.getContext('2d')!;
      pg.clearRect(0, 0, W, H); pg.fillStyle = 'rgb(170,170,170)'; pg.fillRect(48, 28, 32, 44);
      pg.fillStyle = 'rgb(32,32,32)'; pg.fillRect(80, 28, 32, 44);
      const comp2 = new ProCompositor(canvas); comp2.setTexture(0, greyBg); comp2.setTexture(1, greyBg); comp2.setForeground(pattern);
      comp2.render({ ...base }); let rd = readPixels(); const patternPlain = { left: rd(79, 50), right: rd(80, 50), flat: rd(60, 40) };
      comp2.render({ ...base, sharpenStrength: 1.2, clarity: 1.0 }); rd = readPixels(); const patternSharp = { left: rd(79, 50), right: rd(80, 50) };
      comp2.render({ ...base, texture: 1.0 }); rd = readPixels(); const patternTexture = { left: rd(79, 50), right: rd(80, 50) };
      comp2.render({ ...base, colorLutPreset: 'tealOrange' }); rd = readPixels(); const patternLut = { flat: rd(60, 40) };
      // A white FG box on black BG: halation / anamorphic streak must see the cut-out.
      const black = document.createElement('canvas'); black.width = W; black.height = H; const bk = black.getContext('2d')!;
      bk.fillStyle = 'rgb(0,0,0)'; bk.fillRect(0, 0, W, H);
      const spot = document.createElement('canvas'); spot.width = W; spot.height = H; const sg = spot.getContext('2d')!;
      sg.clearRect(0, 0, W, H); sg.fillStyle = 'rgb(255,255,255)'; sg.fillRect(60, 35, 20, 20);
      const comp3 = new ProCompositor(canvas); comp3.setTexture(0, black); comp3.setTexture(1, black); comp3.setForeground(spot);
      const maxOutside = () => { const px = readPixels(); let m = 0; for (let y = 40; y < 50; y++) for (let x = 80; x < 130; x++) m = Math.max(m, px(x, y)[0]); return m; };
      comp3.render({ ...base }); const flareBase = maxOutside();
      comp3.render({ ...base, halation: 0.8 }); const flareHalation = maxOutside();
      comp3.render({ ...base, anamorphicStreak: 1.0 }); const flareStreak = maxOutside();
      // Stage 18: full-size passes and hard 4 px blur budget (zoom blur + camera-delta motion blur).
      comp.render({ ...base, zoomBlurStrength: 0.9 }); const zoomCap = comp.lastFrame;
      comp.render({ ...base, motionBlur: true, cameraDelta: { zoom: 0.35, rotate: 4, shakeX: 0.05, shakeY: 0.05 } }); const motionCap = comp.lastFrame;
      comp2.render({ ...base, motionBlur: true, cameraDelta: { zoom: 0.2, rotate: 2, shakeX: 0.02, shakeY: 0.02 } });
      rd = readPixels(); const motionFg = rd(60, 40);
      // Stage 19: native-background mode uses the frame as-is + matte as a control mask only.
      comp3.render({ ...base, maskOnly: true }); const maskOnlyLast = comp3.lastFrame.maskOnly; rd = readPixels(); const maskOnlyInterior = rd(70, 45);
      // Stage 20: uncertain semi-alpha (0.40) must not emit a grey wrap/rim haze in native mode.
      const hazeMask = document.createElement('canvas'); hazeMask.width = W; hazeMask.height = H; const hz = hazeMask.getContext('2d')!;
      hz.clearRect(0, 0, W, H); hz.fillStyle = 'rgba(255,255,255,0.4)'; hz.fillRect(60, 35, 20, 20);
      const comp4 = new ProCompositor(canvas); comp4.setTexture(0, greyBg); comp4.setTexture(1, greyBg); comp4.setForeground(hazeMask);
      comp4.render({ ...base, maskOnly: true }); rd = readPixels(); const maskOnlyHazePlain = rd(70, 45);
      comp4.render({ ...base, maskOnly: true, wrapIntensity: 1, rimIntensity: 1, wrapSize: 0.024 }); rd = readPixels(); const maskOnlyHazeGuarded = rd(70, 45);
      // Stage 17 Quadra: deband renders, depth map + HUD overlay are active; HUD covers FG at alpha=1.
      const comp5 = new ProCompositor(canvas); comp5.setTexture(0, bg); comp5.setTexture(1, bg); comp5.setForeground(fg);
      comp5.render({ ...base, debandStrength: 0.45 }); const debandLast = comp5.lastFrame;
      const depthMap = document.createElement('canvas'); depthMap.width = W; depthMap.height = H; const dg = depthMap.getContext('2d')!;
      const grad = dg.createLinearGradient(0, 0, W, 0); grad.addColorStop(0, 'rgb(0,0,0)'); grad.addColorStop(1, 'rgb(255,255,255)'); dg.fillStyle = grad; dg.fillRect(0, 0, W, H);
      comp5.setDepth(depthMap); comp5.render({ ...base, depthStrength: 0.25, parallaxOffset: [0.1, 0] }); const depthLast = comp5.lastFrame;
      const hud = document.createElement('canvas'); hud.width = W; hud.height = H; const hg = hud.getContext('2d')!;
      hg.clearRect(0, 0, W, H); hg.fillStyle = 'rgb(0,255,0)'; hg.fillRect(0, 0, 30, 30);
      comp5.setHudOverlay(hud); comp5.render({ ...base }); rd = readPixels(); const hudTopLeft = rd(10, 10); const hudCenter = rd(80, 50); const hudLast = comp5.lastFrame;
      // Stage 35: negative impact frame + temporal echo/trail (screen blend of the previous composed frame).
      const comp6 = new ProCompositor(canvas); comp6.setTexture(0, bg); comp6.setTexture(1, bg);
      comp6.render({ ...base, invert: 1 }); rd = readPixels(); const invertTopLeft = rd(10, 10);
      comp6.render({ ...base }); rd = readPixels(); const afterInvertTopLeft = rd(10, 10);
      const comp7 = new ProCompositor(canvas); comp7.setTexture(0, bg); comp7.setTexture(1, bg);
      comp7.render({ ...base, time: 0, trail: 0.6, trailGain: 1, frameStep: 1 / 30 }); rd = readPixels(); const trailFirst = rd(10, 10);
      comp7.setTexture(0, black); comp7.setTexture(1, black);
      comp7.render({ ...base, time: 1 / 30, trail: 0.6, trailGain: 1, frameStep: 1 / 30 }); rd = readPixels(); const trailSecond = rd(10, 10); const trailSecondFrame = comp7.lastFrame.trail;
      comp7.render({ ...base, time: 5, trail: 0.6, trailGain: 1, frameStep: 1 / 30 }); rd = readPixels(); const trailJump = rd(10, 10);
      // An invert impact frame must not poison the trail history with inverted colours.
      const comp8 = new ProCompositor(canvas); comp8.setTexture(0, bg); comp8.setTexture(1, bg);
      comp8.render({ ...base, time: 0, invert: 1, trail: 0.6, trailGain: 1, frameStep: 1 / 30 }); rd = readPixels(); const invertWithTrail = rd(10, 10);
      comp8.setTexture(0, black); comp8.setTexture(1, black);
      comp8.render({ ...base, time: 1 / 30, trail: 0.6, trailGain: 1, frameStep: 1 / 30 }); rd = readPixels(); const trailAfterInvert = rd(10, 10);
      // Stage 36: monoImpact thresholds the displayed frame, while the trail history keeps normal colours.
      const comp9 = new ProCompositor(canvas); comp9.setTexture(0, bg); comp9.setTexture(1, bg);
      comp9.render({ ...base, time: 0, monoImpact: 1, monoThreshold: 0.5, trail: 0.6, trailGain: 1, frameStep: 1 / 30 }); rd = readPixels();
      const monoTL = rd(10, 10), monoTR = rd(W - 10, 10), monoBL = rd(10, H - 10), monoBR = rd(W - 10, H - 10);
      comp9.setTexture(0, black); comp9.setTexture(1, black);
      comp9.render({ ...base, time: 1 / 30, trail: 0.6, trailGain: 1, frameStep: 1 / 30 }); rd = readPixels(); const trailAfterMono = rd(10, 10);
      // Stage 39: Colorista-style grading controls on a neutral grey field.
      const grey = document.createElement('canvas'); grey.width = W; grey.height = H; const gr = grey.getContext('2d')!;
      gr.fillStyle = 'rgb(128,128,128)'; gr.fillRect(0, 0, W, H);
      const comp10 = new ProCompositor(canvas); comp10.setTexture(0, grey); comp10.setTexture(1, grey);
      comp10.render({ ...base }); rd = readPixels(); const greyPlain = rd(80, 50);
      comp10.render({ ...base, temperature: 1 }); rd = readPixels(); const greyWarm = rd(80, 50);
      comp10.render({ ...base, temperature: -1 }); rd = readPixels(); const greyCool = rd(80, 50);
      comp10.render({ ...base, gain: [1.25, 1.0, 0.75] }); rd = readPixels(); const greyGain = rd(80, 50);
      comp10.render({ ...base, lift: [0.1, 0, 0] }); rd = readPixels(); const greyLift = rd(80, 50);
      comp10.render({ ...base, colorLutPreset: 'filmWarm' }); rd = readPixels(); const greyWarmLut = rd(80, 50);
      comp10.render({ ...base, vibrance: 1 }); rd = readPixels(); const greyVibrance = rd(80, 50);
      comp10.render({ ...base, exposureEv: 1 }); rd = readPixels(); const greyExposure = rd(80, 50);
      // Stage 40: Lightroom/Adobe Develop stack on dark/middle/light zones and colour bands.
      const zonesCanvas = document.createElement('canvas'); zonesCanvas.width = W; zonesCanvas.height = H; const zctx = zonesCanvas.getContext('2d')!;
      zctx.fillStyle = 'rgb(35,35,35)'; zctx.fillRect(0, 0, 54, H);
      zctx.fillStyle = 'rgb(128,128,128)'; zctx.fillRect(54, 0, 54, H);
      zctx.fillStyle = 'rgb(224,224,224)'; zctx.fillRect(108, 0, 52, H);
      const comp11 = new ProCompositor(canvas); comp11.setTexture(0, zonesCanvas); comp11.setTexture(1, zonesCanvas);
      const zoneSample = () => { const r = readPixels(); return { dark: r(20, 50), mid: r(80, 50), light: r(140, 50) }; };
      comp11.render({ ...base }); const zonesPlain = zoneSample();
      comp11.render({ ...base, whites: 1 }); const zonesWhites = zoneSample();
      comp11.render({ ...base, blacks: 1 }); const zonesBlacks = zoneSample();
      comp11.render({ ...base, blacks: -1 }); const zonesBlacksNeg = zoneSample();
      comp11.render({ ...base, dehaze: 1 }); const zonesDehaze = zoneSample();
      comp11.render({ ...base, toneCurve: [[0, 0], [0.25, 0.16], [0.75, 0.86], [1, 1]] }); const zonesCurve = zoneSample();
      comp11.render({ ...base, toneCurveR: [[0, 0], [1, 0.6]] }); const zonesCurveRed = zoneSample();
      comp11.render({ ...base, toneCurveRegions: [0, 0, 0, 1] }); const zonesRegions = zoneSample();
      comp11.render({ ...base, colorGradeShadow: [220, 1, 0] }); const zonesShadow = zoneSample();
      comp11.render({ ...base, colorGradeHighlight: [35, 1, 0] }); const zonesHighlight = zoneSample();
      comp11.render({ ...base, colorGradeMidtone: [120, 1, 0] }); const zonesMid = zoneSample();
      comp11.render({ ...base, toneCurve: [[0, 0], [0.25, 0.16], [0.75, 0.86], [1, 1]], hslSaturation: [0, 0, 0, -0.5, 0, 0, 0, 0], colorGradeShadow: [220, 1, 0] });
      const lightroomMeta = comp11.lastFrame.grading;
      const colorsCanvas = document.createElement('canvas'); colorsCanvas.width = W; colorsCanvas.height = H; const cctx = colorsCanvas.getContext('2d')!;
      cctx.fillStyle = 'rgb(200,45,45)'; cctx.fillRect(0, 0, W, 33);
      cctx.fillStyle = 'rgb(45,180,65)'; cctx.fillRect(0, 33, W, 33);
      cctx.fillStyle = 'rgb(55,85,200)'; cctx.fillRect(0, 66, W, 34);
      const comp12 = new ProCompositor(canvas); comp12.setTexture(0, colorsCanvas); comp12.setTexture(1, colorsCanvas);
      const colorSample = () => { const r = readPixels(); return { red: r(80, 15), green: r(80, 50), blue: r(80, 84) }; };
      comp12.render({ ...base }); const colorsPlain = colorSample();
      comp12.render({ ...base, hslSaturation: [0, 0, 0, -1, 0, 0, 0, 0] }); const colorsHslSat = colorSample();
      comp12.render({ ...base, hslHue: [0, 0, 0, 1, 0, 0, 0, 0] }); const colorsHslHue = colorSample();
      comp12.render({ ...base, hslLuminance: [0, 0, 0, 1, 0, 0, 0, 0] }); const colorsHslLum = colorSample();
      return { plain, wrapped, withMid, patternPlain, patternSharp, patternTexture, patternLut, flareBase, flareHalation, flareStreak, zoomCap, motionCap, motionFg,
        maskOnlyLast, maskOnlyInterior, maskOnlyHazePlain, maskOnlyHazeGuarded, debandLast, depthLast, hudLast, hudTopLeft, hudCenter,
        invertTopLeft, afterInvertTopLeft, trailFirst, trailSecond, trailSecondFrame, trailJump, invertWithTrail, trailAfterInvert,
        monoTL, monoTR, monoBL, monoBR, trailAfterMono,
        greyPlain, greyWarm, greyCool, greyGain, greyLift, greyWarmLut, greyVibrance, greyExposure,
        zonesPlain, zonesWhites, zonesBlacks, zonesBlacksNeg, zonesDehaze, zonesCurve, zonesCurveRed, zonesRegions,
        zonesShadow, zonesHighlight, zonesMid, lightroomMeta, colorsPlain, colorsHslSat, colorsHslHue, colorsHslLum };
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
    // 5) Stage 17: sharpen/clarity must act on FG too (old uScene-only code could not see this edge).
    const plainContrast = Math.abs(result.patternPlain.left[0] - result.patternPlain.right[0]);
    const sharpContrast = Math.abs(result.patternSharp.left[0] - result.patternSharp.right[0]);
    const textureContrast = Math.abs(result.patternTexture.left[0] - result.patternTexture.right[0]);
    assert.ok(sharpContrast > plainContrast + 8, 'sharpen/clarity should increase FG-internal edge contrast: ' + plainContrast + ' -> ' + sharpContrast);
    assert.ok(textureContrast > plainContrast + 5, 'Stage 40 texture adds fine local contrast: ' + plainContrast + ' -> ' + textureContrast);
    // 6) LUT affects the cut-out character (fg), not just uScene.
    assert.ok(Math.abs(result.patternLut.flat[0] - result.patternPlain.flat[0]) > 1, 'color LUT must grade FG too: ' + result.patternPlain.flat + ' -> ' + result.patternLut.flat);
    // 7) Halation and anamorphic streak must pick up light from FG and spill it outside its silhouette.
    assert.equal(result.flareBase, 0, 'black BG + white FG must have no external glow without halation/streak');
    assert.ok(result.flareHalation > 2, 'halation should read the FG and paint glow around it: ' + result.flareHalation);
    assert.ok(result.flareStreak > 2, 'anamorphic streak should read the FG: ' + result.flareStreak);
    // 8) Stage 18: all passes stay at native canvas size; blur kernels get a hard 4 px budget.
    assert.deepEqual(result.zoomCap.scene, { width: 160, height: 100 });
    assert.deepEqual(result.zoomCap.final, { width: 160, height: 100 });
    assert.deepEqual(result.zoomCap.canvas, { width: 160, height: 100 });
    assert.equal(result.zoomCap.zoomBlur.requested, 0.9);
    assert.ok(result.zoomCap.zoomBlur.applied > 0 && result.zoomCap.zoomBlur.applied < result.zoomCap.zoomBlur.requested, 'zoom blur strength must be clamped: ' + JSON.stringify(result.zoomCap.zoomBlur));
    assert.ok(result.zoomCap.zoomBlur.appliedRadiusPx <= 4.0001, 'zoom blur radius budget: ' + result.zoomCap.zoomBlur.appliedRadiusPx);
    assert.ok(result.motionCap.motionBlur.requestedShiftPx > 4, 'huge camera delta would previously blur far beyond 4 px');
    assert.ok(result.motionCap.motionBlur.appliedShiftPx <= 4.0001, 'motion blur radius budget: ' + result.motionCap.motionBlur.appliedShiftPx);
    assert.deepEqual(result.motionCap.scene, { width: 160, height: 100 });
    assert.deepEqual(result.motionCap.final, { width: 160, height: 100 });
    // The cut-out FG interior must not be smeared by the background motion blur.
    assert.ok(result.motionFg[0] > 150 && Math.abs(result.motionFg[0] - result.motionFg[1]) < 5, 'FG interior stays sharp during camera motion: ' + result.motionFg);
    // 9) Stage 19 native mode: never substitute a test FG color; matte only gates local effects.
    assert.equal(result.maskOnlyLast, true);
    assert.ok(result.maskOnlyInterior[0] < 20, 'maskOnly must keep original background inside the mask, not replace it with the FG texture: ' + result.maskOnlyInterior);
    assert.ok(near(result.maskOnlyHazePlain, result.maskOnlyHazeGuarded, 2), 'uncertain semi-alpha must not emit grey rim/wrap in native mode: ' + result.maskOnlyHazePlain + ' vs ' + result.maskOnlyHazeGuarded);
    // 10) Stage 17 Quadra: deband enabled, depth and HUD textures active; HUD sits above FG.
    assert.equal(result.debandLast.debandStrength, 0.45);
    assert.equal(result.debandLast.depth, false);
    assert.equal(result.depthLast.depth, true);
    assert.equal(result.hudLast.hud, true);
    assert.ok(result.hudTopLeft[1] > 190 && result.hudTopLeft[0] < 90, 'HUD alpha=1 must cover the top-left background: ' + result.hudTopLeft);
    assert.ok(isYellow(result.hudCenter), 'HUD transparent centre must leave the yellow FG untouched: ' + result.hudCenter);
    // 11) Stage 35: negative impact frame + temporal echo/trail with deterministic history reset.
    assert.ok(result.invertTopLeft[0] < 70 && result.invertTopLeft[1] > 190 && result.invertTopLeft[2] > 190, 'invert:1 turns red into cyan: ' + result.invertTopLeft);
    assert.ok(isRed(result.afterInvertTopLeft), 'invert returns to the normal grade when off: ' + result.afterInvertTopLeft);
    assert.ok(isRed(result.trailFirst), 'first trail frame is unaffected (fresh history): ' + result.trailFirst);
    assert.equal(result.trailSecondFrame.applied, 0.6);
    assert.ok(result.trailSecond[0] > 100, 'echo keeps the previous red frame over black at 0.6: ' + result.trailSecond);
    assert.ok(result.trailJump[0] < 20, 'a time jump resets the trail history: ' + result.trailJump);
    assert.ok(result.invertWithTrail[0] < 70 && result.invertWithTrail[1] > 190 && result.invertWithTrail[2] > 190, 'an invert frame still displays inverted: ' + result.invertWithTrail);
    assert.ok(result.trailAfterInvert[0] > 100 && result.trailAfterInvert[1] < 70, 'trail history stores the normal frame, not the inverted one: ' + result.trailAfterInvert);
    // 12) Stage 36: monoImpact threshold at 0.5 -> red/green/blue become black, white stays white; trail history stays normal.
    const dark = (p: number[]) => p[0] < 25 && p[1] < 25 && p[2] < 25;
    assert.ok(dark(result.monoTL) && dark(result.monoBL), 'dark-luma quadrants become black: ' + result.monoTL + ' ' + result.monoBL);
    assert.ok(result.monoTR[0] > 200 && result.monoTR[1] > 200 && result.monoTR[2] > 200, 'green luma becomes white: ' + result.monoTR);
    assert.ok(result.monoBR[0] > 200 && result.monoBR[1] > 200 && result.monoBR[2] > 200, 'white stays white: ' + result.monoBR);
    assert.ok(result.trailAfterMono[0] > 100 && result.trailAfterMono[1] < 70, 'trail after monoImpact keeps the normal red frame: ' + result.trailAfterMono);
    // 13) Stage 39: white balance, RGB gain, lift, vibrance and the filmWarm LUT.
    assert.ok(result.greyPlain[0] >= 118 && result.greyPlain[0] <= 138, 'neutral grey input stays neutral: ' + result.greyPlain);
    assert.ok(result.greyWarm[0] > result.greyWarm[2] + 8, 'temperature +1 warms the frame: ' + result.greyWarm);
    assert.ok(result.greyCool[2] > result.greyCool[0] + 8, 'temperature -1 cools the frame: ' + result.greyCool);
    assert.ok(result.greyGain[0] > result.greyPlain[0] + 5 && result.greyGain[2] < result.greyPlain[2] - 10, 'RGB gain scales channels: ' + result.greyGain + ' vs ' + result.greyPlain);
    assert.ok(result.greyLift[0] > result.greyPlain[0] + 3, 'lift adds to the shadow range: ' + result.greyLift);
    assert.ok(result.greyWarmLut[0] > result.greyWarmLut[2] + 5, 'filmWarm LUT warms neutral grey: ' + result.greyWarmLut);
    assert.ok(Math.abs(result.greyVibrance[0] - result.greyPlain[0]) <= 2, 'vibrance keeps neutral grey neutral: ' + result.greyVibrance);
    // 14) Stage 40: Lightroom/Adobe Develop controls.
    assert.ok(result.greyExposure[0] > result.greyPlain[0] + 20, 'exposureEv +1 brightens the frame: ' + result.greyPlain + ' -> ' + result.greyExposure);
    assert.ok(result.zonesWhites.light[0] > result.zonesPlain.light[0] + 5 && Math.abs(result.zonesWhites.dark[0] - result.zonesPlain.dark[0]) <= 2,
      'whites move only the bright zone: ' + JSON.stringify(result.zonesWhites) + ' vs ' + JSON.stringify(result.zonesPlain));
    assert.ok(result.zonesBlacks.dark[0] > result.zonesPlain.dark[0] + 4 && Math.abs(result.zonesBlacks.mid[0] - result.zonesPlain.mid[0]) <= 2,
      'positive blacks lift deep tones without moving middle grey: ' + JSON.stringify(result.zonesBlacks));
    assert.ok(result.zonesBlacksNeg.dark[0] < result.zonesPlain.dark[0] - 4, 'negative blacks deepen the frame: ' + JSON.stringify(result.zonesBlacksNeg));
    assert.ok(result.zonesDehaze.dark[0] < result.zonesPlain.dark[0] - 8 && result.zonesDehaze.light[0] >= result.zonesPlain.light[0] - 2,
      'positive dehaze expands contrast from the dark end: ' + JSON.stringify(result.zonesDehaze));
    assert.ok(result.zonesCurve.dark[0] < result.zonesPlain.dark[0] - 5 && result.zonesCurve.light[0] > result.zonesPlain.light[0] + 10,
      'point tone curve applies a display-space S curve: ' + JSON.stringify(result.zonesCurve));
    assert.ok(result.zonesCurveRed.mid[0] < result.zonesCurveRed.mid[1] - 20, 'red channel curve affects only R: ' + result.zonesCurveRed.mid);
    assert.ok(result.zonesRegions.light[0] > result.zonesPlain.light[0] + 10 && Math.abs(result.zonesRegions.dark[0] - result.zonesPlain.dark[0]) <= 3,
      'highlights region lifts the bright end only: ' + JSON.stringify(result.zonesRegions));
    assert.ok(result.zonesShadow.dark[2] > result.zonesShadow.dark[0] + 15 && result.zonesShadow.light[2] === result.zonesShadow.light[0],
      'shadow colour wheel tints dark tones cool without touching highs: ' + JSON.stringify(result.zonesShadow));
    assert.ok(result.zonesHighlight.light[0] > result.zonesHighlight.light[2] + 15, 'highlight colour wheel warms light tones: ' + JSON.stringify(result.zonesHighlight));
    assert.ok(result.zonesMid.mid[1] > result.zonesMid.mid[0] + 15 && result.zonesMid.mid[1] > result.zonesMid.mid[2] + 15,
      'midtone colour wheel tints middle grey: ' + JSON.stringify(result.zonesMid));
    const greenPlain = result.colorsPlain.green;
    assert.ok(Math.abs(result.colorsHslSat.green[0] - result.colorsHslSat.green[1]) <= 3 && Math.abs(result.colorsHslSat.green[1] - result.colorsHslSat.green[2]) <= 3,
      'HSL mixer desaturates the green band: ' + greenPlain + ' -> ' + result.colorsHslSat.green);
    assert.ok(near(rgb(result.colorsHslSat.red), rgb(result.colorsPlain.red), 2) && near(rgb(result.colorsHslSat.blue), rgb(result.colorsPlain.blue), 2),
      'HSL mixer leaves other colour bands alone');
    assert.ok(result.colorsHslHue.green[2] > greenPlain[2] + 20, 'HSL hue rotates green towards aqua: ' + greenPlain + ' -> ' + result.colorsHslHue.green);
    assert.ok(result.colorsHslLum.green[1] > greenPlain[1] + 20, 'HSL luminance brightens the green band: ' + greenPlain + ' -> ' + result.colorsHslLum.green);
    assert.equal(result.lightroomMeta.displayActive, true);
    assert.equal(result.lightroomMeta.toneCurve, true);
    assert.equal(result.lightroomMeta.hsl, true);
    assert.equal(result.lightroomMeta.colorGrade, true);
  } finally {
    if (browser) await browser.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
