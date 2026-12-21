import { useEffect, useState, type ChangeEvent } from "react";

export type ProRenderStyle = "default" | "cyberpunk" | "vhs" | "romantic";
export type ProRenderMatting = "auto" | "none";

export interface ProRenderConfig {
  enabled: boolean;
  style: ProRenderStyle;
  matting: ProRenderMatting;
  maxHeal: number;
}

const SETTINGS_KEY = "openmotion.pro.settings.v1";
const REPORT_KEY = "openmotion.pro.lastReport.v1";
const DEFAULT_CONFIG: ProRenderConfig = { enabled: false, style: "default", matting: "auto", maxHeal: 3 };

function readConfig(): ProRenderConfig {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(SETTINGS_KEY) ?? "null") as Partial<ProRenderConfig> | null;
    if (!parsed) return DEFAULT_CONFIG;
    return {
      enabled: Boolean(parsed.enabled),
      style: ["default", "cyberpunk", "vhs", "romantic"].includes(String(parsed.style)) ? (parsed.style as ProRenderStyle) : "default",
      matting: parsed.matting === "none" ? "none" : "auto",
      maxHeal: Math.max(1, Math.min(5, Number(parsed.maxHeal) || 3)),
    };
  } catch {
    return DEFAULT_CONFIG;
  }
}

function readReport(): any {
  try { return JSON.parse(window.localStorage.getItem(REPORT_KEY) ?? "null"); } catch { return null; }
}

function pct(passed: number, total: number): string { return total > 0 ? `${Math.round((passed / total) * 100)}%` : "—"; }

/** Compact QA + self-healing summary from an openmotion.pro-run.v1 manifest. */
export function ProRunSummary({ manifest }: { manifest: any }) {
  if (!manifest) return null;
  if (manifest.error) return <p className="text-step-12 text-text-3">{String(manifest.error)}</p>;
  const summary = manifest.qa?.summary ?? {};
  const heal = manifest.heal ?? {};
  const presets = Object.entries(manifest.qa?.presets ?? {}) as [string, { status: string; codes?: string[] }][];
  return (
    <div data-testid="pro-run-summary" className="mt-2 rounded-lg border border-border bg-surface p-2 text-step-12 text-text-2">
      <div className="flex items-center justify-between font-medium text-text-1">
        <span>QA {summary.pass ?? 0}/{summary.frames ?? 0} PASS ({pct(summary.pass ?? 0, summary.frames ?? 0)})</span>
        <span>{heal.accepted ? "Self-healing accepted" : "Self-healing not accepted"}</span>
      </div>
      <div className="mt-1">Heal iterations: {heal.iterations ?? 0} · matting: {manifest.matting?.backend ?? "none"}{manifest.matting?.provider ? ` · ${manifest.matting.provider}` : ""}{manifest.matting?.msPerFrame ? ` · ${manifest.matting.msPerFrame} ms/frame` : ""}</div>
      {presets.length > 0 && <div className="mt-1">{presets.map(([name, info]) => `${name}: ${info.status}${info.codes?.length ? ` (${info.codes.join(", ")})` : ""}`).join(" · ")}</div>}
      {heal.overrides && Object.keys(heal.overrides).length > 0 && <div className="mt-1 text-text-3">overrides: {JSON.stringify(heal.overrides)}</div>}
    </div>
  );
}

/** Pro-mode render controls and last-run QA/Self-Healing summary (settings persisted locally). */
export function ProRenderPanel() {
  const [config, setConfig] = useState<ProRenderConfig>(readConfig);
  const [manifest, setManifest] = useState<any>(readReport);
  useEffect(() => { try { window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(config)); } catch { /* storage unavailable */ } }, [config]);

  const importManifest = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (parsed?.schema !== "openmotion.pro-run.v1") throw new Error("Expected an openmotion.pro-run.v1 manifest");
        setManifest(parsed);
        try { window.localStorage.setItem(REPORT_KEY, JSON.stringify(parsed)); } catch { /* storage unavailable */ }
      } catch (error) { setManifest({ error: error instanceof Error ? error.message : "Invalid manifest" }); }
    };
    reader.readAsText(file);
  };

  return (
    <section data-testid="pro-render-panel" className="mb-2 rounded-lg border border-border bg-surface p-2 text-step-12 text-text-2">
      <div className="mb-1 flex items-center justify-between">
        <span className="font-semibold text-text-1">Pro mode</span>
        <label className="flex items-center gap-1">
          <input type="checkbox" checked={config.enabled} onChange={event => setConfig({ ...config, enabled: event.target.checked })} />
          Enabled
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1">Style
          <select aria-label="Pro style" className="rounded-md border border-border bg-surface px-1.5 py-0.5 text-text-1"
            value={config.style} onChange={event => setConfig({ ...config, style: event.target.value as ProRenderStyle })}>
            <option value="default">default</option>
            <option value="cyberpunk">cyberpunk</option>
            <option value="vhs">vhs</option>
            <option value="romantic">romantic</option>
          </select>
        </label>
        <label className="flex items-center gap-1">Matting
          <select aria-label="Pro matting" className="rounded-md border border-border bg-surface px-1.5 py-0.5 text-text-1"
            value={config.matting} onChange={event => setConfig({ ...config, matting: event.target.value as ProRenderMatting })}>
            <option value="auto">auto</option>
            <option value="none">none</option>
          </select>
        </label>
        <label className="flex items-center gap-1">Max heal
          <input aria-label="Pro max heal" type="number" min={1} max={5} className="w-14 rounded-md border border-border bg-surface px-1.5 py-0.5 text-text-1"
            value={config.maxHeal} onChange={event => setConfig({ ...config, maxHeal: Math.max(1, Math.min(5, Number(event.target.value) || 1)) })} />
        </label>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <label className="cursor-pointer rounded-md border border-border px-2 py-0.5 text-text-1">
          Load QA manifest
          <input data-testid="pro-manifest-input" type="file" accept="application/json,.json" className="hidden" onChange={importManifest} />
        </label>
        <span className="text-text-3">openmotion.pro-run.v1</span>
      </div>
      <ProRunSummary manifest={manifest} />
    </section>
  );
}
