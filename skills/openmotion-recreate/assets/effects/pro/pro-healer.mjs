/** pro-healer.mjs — self-healing render loop for pro-presets driven by a pro-qa report.
 * healPresetOverrides(qaReport, currentOverrides) -> openmotion.heal-patch.v1
 * renderWithSelfHealing({ render, audit, maxIterations=3 }) -> bounded render/audit/heal loop. */
export const HEAL_PATCH_SCHEMA = 'openmotion.heal-patch.v1';
const round = v => Math.round(v * 10000) / 10000;
const clamp = (lo, hi, v) => Math.min(hi, Math.max(lo, v));

export function healPresetOverrides(qaReport, currentOverrides = {}, { iteration = 1 } = {}) {
  const overridesByPreset = structuredClone(currentOverrides ?? {});
  const appliedRules = [];
  for (const [preset, bucket] of Object.entries(qaReport?.presets ?? {})) {
    const codes = bucket?.codes ?? [];
    if (!codes.length) continue;
    const o = overridesByPreset[preset] ?? (overridesByPreset[preset] = {});
    for (const code of codes) {
      if (code === 'BLOOM_OVEREXPOSURE') {
        const excess = Math.max(0, (bucket.clipShareMax ?? 0) / 0.05 - 1);
        const factor = round(clamp(0.45, 0.8, 0.78 - 0.08 * excess));
        o.bloomIntensityMul = round((o.bloomIntensityMul ?? 1) * factor);
        o.bloomThresholdAdd = round((o.bloomThresholdAdd ?? 0) + 0.08);
        // A small exposure trim pulls already-clipped source highlights back under 0.98 (the clip share is partly source, not only bloom).
        const trim = round(clamp(0.75, 0.97, 1 - 0.1 * excess));
        o.exposureMul = round((o.exposureMul ?? 1) * trim);
        appliedRules.push({ preset, code, changes: { bloomIntensityMul: factor, bloomThresholdAdd: 0.08, exposureMul: trim }, why: `clipShareMax ${bucket.clipShareMax} (excess ${excess.toFixed(2)})` });
      } else if (code === 'BORDER_ARTIFACT') {
        o.shakeScale = round(Math.max(0.25, (o.shakeScale ?? 1) * 0.75));
        o.zoomBulgeScale = round(Math.max(0.3, (o.zoomBulgeScale ?? 1) * 0.8));
        o.barrelScale = round(Math.max(0.2, (o.barrelScale ?? 1) * 0.75));
        appliedRules.push({ preset, code, changes: { shakeScale: 0.75, zoomBulgeScale: 0.8, barrelScale: 0.75 }, why: 'frame border is dark or repeating under shake/zoom/distortion' });
      } else if (code === 'HARSH_CUTOUT') {
        o.wrapIntensityMul = round(Math.min(1.25, (o.wrapIntensityMul ?? 1) * 1.25));
        o.wrapSizeAdd = round(Math.min(0.012, (o.wrapSizeAdd ?? 0) + 0.006));
        appliedRules.push({ preset, code, changes: { wrapIntensityMul: 1.25, wrapSizeAdd: 0.006 }, why: 'edge contrast over the alpha boundary' });
      } else if (code === 'SHARPNESS_DROP') {
        // Sharpness loss in the final composite: kill camera/layer DOF first,
        // then add a conservative adaptive sharpen pass (compositor applies it
        // to bg+fg after the Stage-17 final-composite move).
        o.dofBlurRadius = 0;
        o.dofAperture = 0;
        o.sharpenAdd = round(Math.min(1.2, (o.sharpenAdd ?? 0) + 0.2));
        appliedRules.push({ preset, code, changes: { dofBlurRadius: 0, dofAperture: 0, sharpenAdd: 0.2 }, why: 'Laplacian variance dropped more than 35% vs the source frame' });
      } else if (code === 'FLAT_CONTRAST') {
        o.contrastMul = round(Math.min(2, (o.contrastMul ?? 1) * 1.15));
        o.saturationMul = round((o.saturationMul ?? 1) * 1.05);
        appliedRules.push({ preset, code, changes: { contrastMul: 1.15, saturationMul: 1.05 }, why: 'p10–p90 dynamic range is low' });
      } else if (code === 'DARK_FRAME') {
        o.exposureMul = round(Math.min(1.6, (o.exposureMul ?? 1) * 1.12));
        o.contrastMul = round((o.contrastMul ?? 1) * 1.05);
        appliedRules.push({ preset, code, changes: { exposureMul: 1.12, contrastMul: 1.05 }, why: 'p90 luma is very dark' });
      } else if (code === 'WASHED_OUT') {
        o.exposureMul = round(Math.max(0.6, (o.exposureMul ?? 1) * 0.9));
        o.contrastMul = round((o.contrastMul ?? 1) * 1.08);
        appliedRules.push({ preset, code, changes: { exposureMul: 0.9, contrastMul: 1.08 }, why: 'p10 luma is white' });
      }
    }
  }
  for (const o of Object.values(overridesByPreset)) {
    if (o.exposureMul !== undefined) o.exposureMul = round(clamp(0.6, 1.6, o.exposureMul));
    if (o.contrastMul !== undefined) o.contrastMul = round(clamp(0.5, 2, o.contrastMul));
  }
  // `healed` = this patch changes something (a non-empty heal). A PASS report yields healed:false.
  return { schema: HEAL_PATCH_SCHEMA, iteration, healed: appliedRules.length > 0, overridesByPreset, appliedRules };
}

/** Bounded self-healing loop. render(overrides, iteration) -> video path/handle; audit(video, iteration) -> qa report. */
export async function renderWithSelfHealing({ render, audit, maxIterations = 3, initialOverrides = {}, onIteration }) {
  let overrides = structuredClone(initialOverrides ?? {});
  const history = [];
  let video, report;
  for (let iteration = 0; iteration < maxIterations; iteration++) {
    video = await render(overrides, iteration);
    report = await audit(video, iteration);
    const allPass = Object.values(report?.presets ?? {}).every(bucket => bucket.status === 'PASS');
    const entry = { iteration, accepted: allPass, summary: report?.summary ?? null,
      presets: Object.fromEntries(Object.entries(report?.presets ?? {}).map(([name, bucket]) => [name, bucket.status])),
      overrides: structuredClone(overrides) };
    if (allPass) {
      history.push(entry); if (onIteration) await onIteration(entry);
      return { accepted: true, iterations: iteration + 1, overrides, history, video, report };
    }
    const patch = healPresetOverrides(report, overrides, { iteration: iteration + 1 });
    entry.patch = patch;
    history.push(entry);
    if (onIteration) await onIteration(entry);
    if (!patch.healed) break;
    overrides = patch.overridesByPreset;
  }
  return { accepted: false, iterations: history.length, overrides, history, video, report };
}
