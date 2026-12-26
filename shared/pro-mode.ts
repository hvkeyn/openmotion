/** OpenMotion Pro mode: optional render profile carried by scene/export manifests. */
export const PRO_MODES_SCHEMA = 'openmotion.pro-mode.v1';
export const PRO_MODE_STYLES = ['default', 'cyberpunk', 'vhs', 'romantic', 'epic', 'action', 'glitch', 'remaster'] as const;
export const PRO_STYLE_VALUES = ['default', 'cyberpunk', 'vhs', 'romantic', 'epic', 'action', 'glitch', 'remaster'] as const;
export const PRO_MODE_MATTING = ['auto', 'none'] as const;

export type ProModeStyle = (typeof PRO_MODE_STYLES)[number];
export type ProModeMatting = (typeof PRO_MODE_MATTING)[number];
export const PRO_MODE_VELOCITY = ['auto', 'off'] as const;
export type ProModeVelocity = (typeof PRO_MODE_VELOCITY)[number];

export interface ProMode {
  enabled: boolean;
  style: ProModeStyle;
  matting: ProModeMatting;
  maxHeal: number;
  velocity: ProModeVelocity;
}

export const DEFAULT_PRO_MODE: ProMode = { enabled: false, style: 'default', matting: 'auto', maxHeal: 3, velocity: 'off' };

/** Accepts partial / untrusted JSON and returns a safe ProMode (clamps maxHeal to 1..5). */
export function normalizeProMode(value: unknown): ProMode {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const enabled = input.enabled === true || input.enabled === 'true' || input.enabled === 1;
  const style = PRO_MODE_STYLES.includes(input.style as ProModeStyle) ? (input.style as ProModeStyle) : DEFAULT_PRO_MODE.style;
  const matting = PRO_MODE_MATTING.includes(input.matting as ProModeMatting) ? (input.matting as ProModeMatting) : DEFAULT_PRO_MODE.matting;
  const raw = Number(input.maxHeal ?? input.max_heal);
  const maxHeal = Number.isFinite(raw) ? Math.max(1, Math.min(5, Math.round(raw))) : DEFAULT_PRO_MODE.maxHeal;
  const velocity = input.velocity === 'auto' ? 'auto' : 'off';
  return { enabled, style, matting, maxHeal, velocity };
}

/** Summary attached to the main project manifest after a successful openmotion-pro run. */
export interface ProRunAttachment {
  schema: 'openmotion.pro-run.v1';
  matting: { backend?: string; provider?: string | null; msPerFrame?: number | null; alphaMean?: number } | null;
  qa: { summary: { frames: number; pass: number; warn: number } | null; presets: Record<string, { status: string; codes: string[] }> };
  heal: { accepted: boolean; iterations: number; overrides: Record<string, Record<string, number>> };
  timeline: { path?: string; default?: boolean; entries?: number; presetCounts?: Record<string, number> };
  [key: string]: unknown;
}

export function summarizeProRunManifest(manifest: any): ProRunAttachment {
  return {
    schema: 'openmotion.pro-run.v1',
    matting: manifest?.matting ?? null,
    qa: { summary: manifest?.qa?.summary ?? null, presets: manifest?.qa?.presets ?? {} },
    heal: { accepted: Boolean(manifest?.heal?.accepted), iterations: Number(manifest?.heal?.iterations ?? 0), overrides: manifest?.heal?.overrides ?? {} },
    timeline: manifest?.timeline ?? {},
  };
}
