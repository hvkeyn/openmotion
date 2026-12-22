import test from 'node:test';
import assert from 'node:assert/strict';
import { HEAL_PATCH_SCHEMA, healPresetOverrides, renderWithSelfHealing } from '../../skills/openmotion-recreate/assets/effects/pro/pro-healer.mjs';
import { PRO_PRESETS, applyPresetOverrides } from '../../skills/openmotion-recreate/assets/effects/pro/pro-presets.mjs';

const report = (codes: string[], extra: any = {}) => ({ presets: { hardImpact: { status: 'WARN', codes, clipShareMax: 0.14, ...extra } } });
const heal = (codes: string[], extra: any = {}) => healPresetOverrides(report(codes, extra), {});

test('BLOOM_OVEREXPOSURE lowers bloomIntensity and raises bloomThreshold by severity', () => {
  const patch = heal(['BLOOM_OVEREXPOSURE']);
  assert.equal(patch.schema, HEAL_PATCH_SCHEMA);
  assert.equal(patch.healed, true);
  assert.equal(patch.appliedRules[0].code, 'BLOOM_OVEREXPOSURE');
  const o = patch.overridesByPreset.hardImpact;
  assert.ok(o.bloomIntensityMul < 1 && o.bloomThresholdAdd > 0);
  const milder = healPresetOverrides(report(['BLOOM_OVEREXPOSURE'], { clipShareMax: 0.06 }), {});
  assert.ok(milder.overridesByPreset.hardImpact.bloomIntensityMul > o.bloomIntensityMul, 'less excess -> less aggressive cut');
});

test('BORDER_ARTIFACT, HARSH_CUTOUT and grade codes map to their override fields', () => {
  const border = heal(['BORDER_ARTIFACT']).overridesByPreset.hardImpact;
  assert.ok(border.shakeScale < 1 && border.zoomBulgeScale < 1 && border.barrelScale < 1);
  const cutout = heal(['HARSH_CUTOUT']).overridesByPreset.hardImpact;
  assert.ok(cutout.wrapIntensityMul > 1 && cutout.wrapSizeAdd > 0);
  assert.ok(heal(['FLAT_CONTRAST']).overridesByPreset.hardImpact.contrastMul > 1);
  assert.ok(heal(['DARK_FRAME']).overridesByPreset.hardImpact.exposureMul > 1);
  assert.ok(heal(['WASHED_OUT']).overridesByPreset.hardImpact.exposureMul < 1);
});

test('SHARPNESS_DROP: heal zeros DOF and raises sharpenStrength via sharpenAdd', () => {
  const patch = heal(['SHARPNESS_DROP']);
  const o = patch.overridesByPreset.hardImpact;
  assert.ok(patch.appliedRules.some((r: any) => r.code === 'SHARPNESS_DROP'));
  assert.equal(o.dofBlurRadius, 0);
  assert.equal(o.dofAperture, 0);
  assert.ok(o.sharpenAdd > 0);
  const soft = applyPresetOverrides(PRO_PRESETS.parallax25D.evaluate(0.5, { width: 960, height: 540 }) as any, { dofBlurRadius: 0, sharpenAdd: o.sharpenAdd }) as any;
  assert.equal(soft.dofBlurRadius, 0);
  assert.equal(soft.dofAperture, 12, 'DOF aperture stays until the compositor DOF gate zeroes it');
  assert.ok(soft.sharpenStrength > 0);
  // Applying without dof override keeps parallax DOF untouched.
  const intact = applyPresetOverrides(PRO_PRESETS.parallax25D.evaluate(0.5, { width: 960, height: 540 }) as any, { sharpenAdd: 0.2 }) as any;
  assert.ok(intact.dofBlurRadius > 0);
});

test('a PASS report is idempotent (no rules, no override changes) and guards clamp extremes', () => {
  const pass = healPresetOverrides({ presets: { hardImpact: { status: 'PASS', codes: [] } } }, { hardImpact: { shakeScale: 0.9 } });
  assert.equal(pass.healed, false);
  assert.equal(pass.appliedRules.length, 0);
  assert.deepEqual(pass.overridesByPreset, { hardImpact: { shakeScale: 0.9 } });
  let o: any = {};
  for (let i = 0; i < 20; i++) o = healPresetOverrides(report(['BORDER_ARTIFACT']), o).overridesByPreset.hardImpact;
  assert.ok(o.shakeScale >= 0.25 && o.zoomBulgeScale >= 0.3 && o.barrelScale >= 0.2);
  assert.ok(healPresetOverrides(report(['HARSH_CUTOUT']), {}).overridesByPreset.hardImpact.wrapSizeAdd === 0.006);
});

test('preset overrides scale evaluate() output without mutating defaults', () => {
  const base = PRO_PRESETS.hardImpact.evaluate(0.45, { width: 960, height: 540 }) as any;
  const changed = applyPresetOverrides(base, { bloomIntensityMul: 0.5, shakeScale: 0.5, zoomBulgeScale: 0.5, wrapIntensityMul: 1.25 }) as any;
  assert.ok(Math.abs(changed.bloomIntensity - base.bloomIntensity * 0.5) < 1e-9);
  assert.ok(Math.abs(changed.shakeX - base.shakeX * 0.5) < 1e-9);
  assert.ok(Math.abs((changed.zoom - 1) - (base.zoom - 1) * 0.5) < 1e-9);
  assert.ok(Math.abs(changed.wrapIntensity - base.wrapIntensity * 1.25) < 1e-9);
  assert.equal(base.bloomIntensity, PRO_PRESETS.hardImpact.evaluate(0.45, { width: 960, height: 540 }).bloomIntensity, 'no override -> unchanged defaults');
  assert.equal((PRO_PRESETS.neonAnime.evaluate(0.2) as any).exposure, undefined, 'no exposure unless overridden');
});

test('renderWithSelfHealing stops after a PASS, passes healed overrides, and never exceeds maxIterations', async () => {
  const seen: any[] = [];
  const reports = [{ presets: { hardImpact: { status: 'WARN', codes: ['BLOOM_OVEREXPOSURE'], clipShareMax: 0.2 } } },
    { presets: { hardImpact: { status: 'PASS', codes: [] } } }];
  let auditCalls = 0;
  const result = await renderWithSelfHealing({
    render: async (overrides: any, iteration: number) => { seen.push(overrides); return `video-${iteration}`; },
    audit: async () => reports[Math.min(auditCalls++, reports.length - 1)],
    maxIterations: 3,
  });
  assert.equal(result.accepted, true);
  assert.equal(result.iterations, 2);
  assert.equal(seen.length, 2);
  assert.ok(seen[1].hardImpact.bloomIntensityMul < 1);
  assert.ok(result.history[0].patch.appliedRules.length > 0);

  let calls = 0;
  const stuck = await renderWithSelfHealing({
    render: async () => 'v', audit: async () => { calls++; return reports[0]; }, maxIterations: 3,
  });
  assert.equal(stuck.accepted, false);
  assert.equal(calls, 3);
  assert.equal(stuck.history.length, 3);
});
