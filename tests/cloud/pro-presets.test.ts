import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PRO_PRESETS, applyPresetOverrides, applyStyleToTimeline, PRO_STYLES, cleanBeatEnergy, CLEAN_STRONG_BEAT_MIN, PRESET_PRIORITY, resolveTimelineAt } from '../../skills/openmotion-recreate/assets/effects/pro/pro-presets.mjs';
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
  assert.equal(o.blackLift, 0, 'Stage 24: no lifted blacks outside vhsRetro');
  assert.ok(o.bloomRadius > 1.5 && o.contrast < 0.25);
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
  const grainy: any = PRO_PRESETS.parallax25D.evaluate(0.5, { width: 960, height: 540 });
  const clean: any = PRO_PRESETS.parallax25D.evaluate(0.5, { width: 960, height: 540 }, { grainAdd: 0 });
  assert.ok(grainy.grain > 0, 'parallax look normally carries a little grain');
  assert.equal(clean.grain, 0, 'grainAdd 0 removes synthetic grain from a finished master');
  assert.equal(applyPresetOverrides({ grain: 0.02 }, { grainMul: 0 }).grain, 0);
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


test('expanded library: 31 presets, new shader filters and no over-bright bloom presets', () => {
  assert.equal(Object.keys(PRO_PRESETS).length, 31);
  for (const name of ['bassDropShake','whipZoomIn','whipZoomOut','spinTransition','flashImpact','invertImpact','monoImpact','amvSfx','neutral','filmPrint','filmCool','noirFilm','pastelDream','digitalGlitch','darkPhonk','crtDatamosh','epicTrailer','godRaysGlow','dramaticSlowMo','anamorphicFlare','goldenSunset','dreamyAnime','animeRemaster','cleanAnimeEdit']) assert.ok((PRO_PRESETS as any)[name], name);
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
  assert.ok(PRO_STYLES.includes('cleanAnimeEdit' as any));
  assert.ok(PRO_STYLES.includes('amvSfx' as any), 'AMV SFX style (teal-cyan edit look) is selectable');
  for (const s of ['filmPrint', 'filmCool', 'noir', 'pastelDream']) assert.ok(PRO_STYLES.includes(s as any), 'style ' + s);
});

test('cleanAnimeEdit: native palette, gentle grade, rim/wrap/bloom, and snap zoom + micro-shake only on strong beats', () => {
  const beats = [{ t: 1.254, intensity: 0.45 }, { t: 6.118, intensity: 0.88 }, { t: 6.734, intensity: 0.94 }];
  const atBeat: any = (PRO_PRESETS.cleanAnimeEdit as any).evaluate(0.1, { width: 1920, height: 1080, time: 6.125, strongBeats: beats });
  assert.equal(atBeat.colorLutPreset, 'none');
  assert.equal(atBeat.halation, 0); assert.equal(atBeat.anamorphicStreak, 0);
  assert.equal(atBeat.letterboxRatio, 0); assert.equal(atBeat.zoomBlurStrength, 0);
  assert.equal(atBeat.contrast, 0.30, 'Stage 25: moderate cinematic S-curve without crushed shadows');
  assert.equal(atBeat.blackLift, 0);
  assert.equal(atBeat.saturation, 1.15);
  assert.equal(atBeat.exposure, 0.98);
  assert.equal(atBeat.grain, 0.0, 'cleanAnimeEdit must add zero synthetic film grain');
  assert.equal(atBeat.bloomThreshold, 0.85); assert.equal(atBeat.bloomIntensity, 0.12);
  assert.ok(atBeat.wrapIntensity > 0.2 && atBeat.wrapSize > 0);
  assert.equal(atBeat.rimIntensity, 0.28);
  assert.equal(atBeat.sharpenStrength, 0.16, 'Stage 25: one controlled sharpen after lossless source re-extract');
  assert.equal(atBeat.clarity, 0.16, 'Stage 25: one controlled clarity after lossless source re-extract');
  assert.ok(atBeat.zoom > 1.01 && atBeat.zoom <= 1.028 + 1e-9, 'subtle snap zoom on strong beat: ' + atBeat.zoom);
  const px = Math.hypot(atBeat.shakeX * 1920, atBeat.shakeY * 1080);
  assert.ok(px >= 4 && px <= 6.0001, '4–6 px micro-shake at 1080p: ' + px);
  const weak: any = (PRO_PRESETS.cleanAnimeEdit as any).evaluate(0.1, { width: 1920, height: 1080, time: 1.26, strongBeats: beats });
  assert.equal(weak.zoom, 1); assert.equal(weak.shakeX, 0); assert.equal(weak.shakeY, 0);
  const calm: any = (PRO_PRESETS.cleanAnimeEdit as any).evaluate(0.1, { width: 1920, height: 1080, time: 3.2, strongBeats: beats });
  assert.equal(calm.zoom, 1); assert.equal(calm.shakeX, 0); assert.equal(calm.shakeY, 0);
  assert.equal(cleanBeatEnergy(6.118, [{ t: 6.118, intensity: 0.45 }]), 0, 'weak drops never gate effects');
  assert.ok(cleanBeatEnergy(6.118, beats) > 0.9);
  assert.equal(CLEAN_STRONG_BEAT_MIN, 0.75);
  const styleMap = applyStyleToTimeline([{ preset: 'hardImpact', start: 0, end: 2, peak: 1, intensity: 0.9 }], 'cleanAnimeEdit');
  assert.equal(styleMap[0].preset, 'cleanAnimeEdit');
  assert.equal(styleMap[0].originalPreset, 'hardImpact');
});

test('Stage 24: all blackLift is zero except vhsRetro; digitalGlitch is now a restrained scanline/micro-slice effect', () => {
  for (const name of Object.keys(PRO_PRESETS)) {
    const o: any = (PRO_PRESETS as any)[name].evaluate(0.4, { width: 1920, height: 1080 });
    assert.equal(typeof o.blackLift, 'number', name + ' must expose blackLift');
    if (['vhsRetro', 'filmCool', 'pastelDream'].includes(name)) assert.ok(o.blackLift > 0, name + ' keeps its intentional film-emulation lift');
    else assert.equal(o.blackLift, 0, name + ' blackLift must be zero');
  }
  const glitch: any = PRO_PRESETS.digitalGlitch.evaluate(0.5, { width: 1920, height: 1080 });
  assert.ok(glitch.glitchAmount > 0.8 && glitch.glitchAmount <= 0.9);
  assert.ok(glitch.scanlineStrength >= 0.15 && glitch.scanlineStrength <= 0.2);
  assert.equal(glitch.scanlineCount, 360);
  assert.equal(glitch.bloomThreshold, 0.85);
  const src = readFileSync(new URL('../../skills/openmotion-recreate/assets/effects/pro/pro-compositor.mjs', import.meta.url), 'utf8');
  assert.ok(!src.includes('floor(uv.y * 28.0)'), '28-block mosaic is gone');
  assert.ok(src.includes('floor(uv.y * 360.0)') && src.includes('gate * gdir * amt * 0.010'), '3-px sparse micro-slices capped at .010');
  assert.ok(src.includes('uRadialBlur') && src.includes('uGlitchAmount * 0.0045'), 'flow radial blur + soft RGB split are present');
});

test('Stage 23: .90 highlight-only glow at .14–.18 intensity, .25 parallax rim and flashImpact overlay priority', () => {
  const flare: any = PRO_PRESETS.anamorphicFlare.evaluate(0.4, { width: 1920, height: 1080 });
  const rays: any = PRO_PRESETS.godRaysGlow.evaluate(0.4, { width: 1920, height: 1080 });
  const parallax: any = PRO_PRESETS.parallax25D.evaluate(0.4, { width: 1920, height: 1080 });
  assert.equal(flare.bloomThreshold, 0.90);
  assert.equal(rays.bloomThreshold, 0.90);
  assert.ok(flare.bloomIntensity >= 0.14 && flare.bloomIntensity <= 0.18, 'soft highlight-only glow: ' + flare.bloomIntensity);
  assert.ok(rays.bloomIntensity >= 0.14 && rays.bloomIntensity <= 0.18, 'soft highlight-only glow: ' + rays.bloomIntensity);
  assert.ok(flare.anamorphicStreak >= 0.4, 'narrowened flare still keeps a readable anamorphic streak');
  assert.equal(parallax.rimIntensity, 0.25);
  assert.ok(PRO_PRESETS.parallax25D.evaluate(0.25, { width: 1920, height: 1080 }).zoom > PRO_PRESETS.parallax25D.evaluate(0.0, { width: 1920, height: 1080 }).zoom, 'expoOut push');
  assert.ok(PRESET_PRIORITY.flashImpact > PRESET_PRIORITY.hardImpact);
  const tl = [
    { preset: 'cleanAnimeEdit', start: 0, end: 2, peak: 0, intensity: 1 },
    { preset: 'hardImpact', start: 0.5, end: 1, peak: 0.5, intensity: 0.4 },
    { preset: 'flashImpact', start: 0.6, end: 0.725, peak: 0.6, intensity: 1 },
  ];
  assert.equal(resolveTimelineAt(tl, 0.55).preset, 'hardImpact');
  assert.equal(resolveTimelineAt(tl, 0.65).preset, 'flashImpact', '3-frame flash overlays the snap');
  assert.equal(resolveTimelineAt(tl, 0.8).preset, 'hardImpact');
  assert.equal(resolveTimelineAt(tl, 1.2).preset, 'cleanAnimeEdit');
  assert.equal(applyPresetOverrides({ zoomBlurStrength: 0.9 }, { zoomBlurStrength: 0 }).zoomBlurStrength, 0,
    'Stage 23: zero zoomBlur while keeping the snap-zoom preset for fast action');
});
