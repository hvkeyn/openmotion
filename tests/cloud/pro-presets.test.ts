import test from 'node:test';
import assert from 'node:assert/strict';
import { PRO_PRESETS, applyPresetOverrides, applyStyleToTimeline, PRO_STYLES } from '../../skills/openmotion-recreate/assets/effects/pro/pro-presets.mjs';
import { parseProArgs, buildRunConfig, buildDefaultTimeline } from '../../skills/openmotion-recreate/assets/effects/pro/openmotion-pro.mjs';

const all = Object.keys(PRO_PRESETS);

test('library exposes the four classic and three themed presets with complete option sets', () => {
  for (const name of ['hardImpact', 'smoothFlow', 'neonAnime', 'parallax25D', 'vhsRetro', 'cyberpunkChromatic', 'softRomantic']) {
    assert.ok(all.includes(name), 'missing preset ' + name);
    for (const p of [0, 0.35, 0.8, 1]) {
      const o: any = (PRO_PRESETS as any)[name].evaluate(p, { width: 960, height: 540 });
      for (const key of ['zoom', 'chroma', 'distort', 'bloomThreshold', 'bloomKnee', 'bloomRadius', 'bloomIntensity', 'contrast', 'saturation', 'vignette', 'grain', 'wrapIntensity', 'wrapSize', 'wrapTint']) {
        assert.ok(o[key] !== undefined, name + ' @' + p + ' missing ' + key);
      }
      assert.ok(o.bloomThreshold >= 0 && o.bloomThreshold <= 1);
      assert.ok(Array.isArray(o.wrapTint) && o.wrapTint.length === 3);
    }
  }
});

test('vhsRetro enables scanlines, YIQ chroma bleed, jitter, warm vignette and heavy grain', () => {
  const o: any = PRO_PRESETS.vhsRetro.evaluate(0.4, { width: 960, height: 540 });
  assert.ok(o.scanlineStrength > 0.1 && o.scanlineCount >= 200);
  assert.ok(o.chromaBleed > 0 && o.retroJitter > 0 && o.vignetteWarmth > 0.5);
  assert.ok(o.grain >= 0.05);
});

test('cyberpunkChromatic reaches chroma 0.018 on its peak with low threshold and neon wrap', () => {
  const peak: any = PRO_PRESETS.cyberpunkChromatic.evaluate(0.4, { width: 960, height: 540 });
  assert.ok(Math.abs(peak.chroma - 0.018) < 1e-9);
  assert.equal(peak.bloomThreshold, 0.4);
  assert.ok(peak.bloomIntensity > 0.5 && peak.saturation > 1.2);
  const low: any = PRO_PRESETS.cyberpunkChromatic.evaluate(0, { width: 960, height: 540 });
  assert.ok(low.chroma < 0.001, 'chroma pulses back down outside the peak');
  assert.ok(peak.wrapTint[0] > peak.wrapTint[1], 'magenta wrap tint');
});

test('softRomantic is shake-free with wide bokeh DOF, lifted blacks, peachy wrap and wide bloom', () => {
  const o: any = PRO_PRESETS.softRomantic.evaluate(0.5, { width: 960, height: 540 });
  assert.equal(o.shakeX, 0); assert.equal(o.shakeY, 0); assert.equal(o.rotate, 0);
  assert.ok(o.dofBlurRadius >= 16 && o.dofAperture > 0);
  assert.ok(o.blackLift > 0 && o.bloomRadius > 1.5 && o.contrast < 0.25);
  assert.ok(o.wrapTint[0] > o.wrapTint[2], 'golden-peach tint');
  const a: any = PRO_PRESETS.softRomantic.evaluate(0.1, { width: 960, height: 540 });
  const b: any = PRO_PRESETS.softRomantic.evaluate(0.9, { width: 960, height: 540 });
  assert.ok(b.zoom > a.zoom, 'expoOut push-in');
});

test('overrides work for the new presets via applyPresetOverrides and the third evaluate() argument', () => {
  const base: any = PRO_PRESETS.vhsRetro.evaluate(0.4, { width: 960, height: 540 });
  const viaArg: any = PRO_PRESETS.vhsRetro.evaluate(0.4, { width: 960, height: 540 }, { bloomIntensityMul: 0.5, wrapIntensityMul: 1.25, shift: 1 });
  assert.ok(Math.abs(viaArg.bloomIntensity - base.bloomIntensity * 0.5) < 1e-9);
  assert.ok(Math.abs(viaArg.wrapIntensity - base.wrapIntensity * 1.25) < 1e-9);
  assert.equal(base.scanlineStrength, applyPresetOverrides(base, {}).scanlineStrength, 'no override -> unchanged');
  const soft: any = PRO_PRESETS.softRomantic.evaluate(0.5, { width: 960, height: 540 }, { contrastMul: 1.5, exposureMul: 0.9 });
  assert.ok(soft.contrast > 0.25 && soft.exposure < 1);
});

test('style flag maps timeline entries to the themed preset and is validated', () => {
  const tl = buildDefaultTimeline(10.5);
  const names = new Set(tl.timeline.map((e: any) => e.preset));
  for (const n of ['vhsRetro', 'cyberpunkChromatic', 'softRomantic']) assert.ok(names.has(n), 'default cycle includes ' + n);
  for (const style of PRO_STYLES) {
    const args = parseProArgs(['--video', 'v.mp4', '--out', 'o.mp4', '--style', style]);
    assert.equal(buildRunConfig(args).style, style);
  }
  const mapped = applyStyleToTimeline(tl.timeline, 'romantic');
  assert.ok(mapped.every((e: any) => e.preset === 'softRomantic' && e.originalPreset));
  assert.deepEqual(applyStyleToTimeline(tl.timeline, 'default').map((e: any) => e.preset), tl.timeline.map((e: any) => e.preset));
  assert.throws(() => parseProArgs(['--video', 'v.mp4', '--out', 'o.mp4', '--style', 'nope']));
});


test('expanded library: 22 presets, new shader filters and no over-bright bloom presets', () => {
  assert.equal(Object.keys(PRO_PRESETS).length, 22);
  for (const name of ['bassDropShake','whipZoomIn','whipZoomOut','spinTransition','flashImpact','digitalGlitch','darkPhonk','crtDatamosh','epicTrailer','godRaysGlow','dramaticSlowMo','anamorphicFlare','goldenSunset','dreamyAnime','animeRemaster']) assert.ok((PRO_PRESETS as any)[name], name);
  const fields = ['sharpenStrength','clarity','halation','anamorphicStreak','glitchAmount','rgbSplitDir','zoomBlurStrength','spinBlurAngle','letterboxRatio','colorLutPreset'];
  for (const name of Object.keys(PRO_PRESETS)) {
    const o: any = (PRO_PRESETS as any)[name].evaluate(0.4, { width: 1280, height: 720 });
    for (const f of fields) assert.ok(o[f] !== undefined, name + ' missing ' + f);
    assert.ok(o.bloomIntensity <= 0.8, name + ' bloomIntensity too high: ' + o.bloomIntensity);
    assert.ok(o.exposure === undefined || o.exposure <= 3.5, name + ' exposure spike too high');
    assert.ok(o.grain <= 0.02 || name === 'vhsRetro' || name === 'crtDatamosh');
  }
  assert.ok((PRO_PRESETS.epicTrailer.evaluate(0.4, { width: 1280, height: 720 }) as any).letterboxRatio === 2.39);
  assert.ok((PRO_PRESETS.darkPhonk.evaluate(0.4, { width: 1280, height: 720 }) as any).colorLutPreset === 'bleachBypass');
  assert.ok(PRO_STYLES.includes('epic' as any) && PRO_STYLES.includes('action' as any) && PRO_STYLES.includes('glitch' as any) && PRO_STYLES.includes('remaster' as any));
});
