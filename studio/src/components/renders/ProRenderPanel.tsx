import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { Button } from "open-design-ui/button";

export type ProRenderStyle = "default" | "cyberpunk" | "vhs" | "romantic" | "epic" | "action" | "glitch" | "remaster";
export type ProRenderMatting = "auto" | "none";
export type ProRenderVelocity = "auto" | "off";

export interface ProRenderConfig {
  enabled: boolean;
  style: ProRenderStyle;
  matting: ProRenderMatting;
  maxHeal: number;
  velocity: ProRenderVelocity;
}

const SETTINGS_KEY = "openmotion.pro.settings.v1";
const REPORT_KEY = "openmotion.pro.lastReport.v1";
const DEFAULT_CONFIG: ProRenderConfig = { enabled: false, style: "default", matting: "auto", maxHeal: 3, velocity: "off" };
const LOCAL_PRO_API = "/api/local/pro-render";

function readConfig(): ProRenderConfig {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(SETTINGS_KEY) ?? "null") as Partial<ProRenderConfig> | null;
    if (!parsed) return DEFAULT_CONFIG;
    return {
      enabled: Boolean(parsed.enabled),
      style: ["default", "cyberpunk", "vhs", "romantic", "epic", "action", "glitch", "remaster"].includes(String(parsed.style)) ? (parsed.style as ProRenderStyle) : "default",
      matting: parsed.matting === "none" ? "none" : "auto",
      maxHeal: Math.max(1, Math.min(5, Number(parsed.maxHeal) || 3)),
      velocity: parsed.velocity === "auto" ? "auto" : "off",
    };
  } catch {
    return DEFAULT_CONFIG;
  }
}

function readReport(): any {
  try { return JSON.parse(window.localStorage.getItem(REPORT_KEY) ?? "null"); } catch { return null; }
}

function pct(passed: number, total: number): string { return total > 0 ? `${Math.round((passed / total) * 100)}%` : "—"; }

/** Map a reference_combine / openmotion-pro output line to a compact stage label for the live status. */
export function proStageForLog(line: string): string | null {
  if (/layers:|layers manifest|matting worker|isnet-anime|rembg|grabcut|birefnet|alphaMean/i.test(line)) return "Matting (CUDA)";
  if (/audio timeline|audio analysis|pro-audio|bpm/i.test(line)) return "Audio Sync";
  if (/QA iter|qa:/.test(line)) return "QA Audit";
  if (/PRO RUN|heal result|heal result accepted/i.test(line)) return "Self-healing";
  if (/iter-\d+|rendering site|Render complete|rendered in/i.test(line)) return "Render";
  return null;
}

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

function isLocalStudio(): boolean {
  if (typeof window === "undefined") return false;
  const host = window.location.hostname;
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

/** Pro-mode render controls, local GPU bridge launcher and last-run QA/Self-Healing summary. */
export function ProRenderPanel() {
  const [config, setConfig] = useState<ProRenderConfig>(readConfig);
  const [manifest, setManifest] = useState<any>(readReport);
  const [videoPath, setVideoPath] = useState("");
  const [audioPath, setAudioPath] = useState("");
  const [jobId, setJobId] = useState<string | null>(null);
  const [localState, setLocalState] = useState<"idle" | "starting" | "running" | "cancelling" | "done" | "error">("idle");
  const [stage, setStage] = useState("");
  const [lastLog, setLastLog] = useState("");
  const [localError, setLocalError] = useState("");
  const eventSourceRef = useRef<EventSource | null>(null);

  useEffect(() => { try { window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(config)); } catch { /* storage unavailable */ } }, [config]);
  useEffect(() => () => { eventSourceRef.current?.close(); }, []);

  const acceptManifest = (parsed: any) => {
    setManifest(parsed);
    try { window.localStorage.setItem(REPORT_KEY, JSON.stringify(parsed)); } catch { /* storage unavailable */ }
  };

  const importManifest = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (parsed?.schema !== "openmotion.pro-run.v1") throw new Error("Expected an openmotion.pro-run.v1 manifest");
        acceptManifest(parsed);
      } catch (error) { setManifest({ error: error instanceof Error ? error.message : "Invalid manifest" }); }
    };
    reader.readAsText(file);
  };

  const startLocal = async () => {
    setLocalError(""); setStage(""); setLastLog(""); setLocalState("starting"); setJobId(null);
    try {
      const response = await fetch(LOCAL_PRO_API, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoPath, audioPath: audioPath.trim() ? audioPath : undefined, pro: config }) });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) { setLocalState("error"); setLocalError(String(payload.message ?? payload.error ?? `HTTP ${response.status}`)); return; }
      const id = String(payload.jobId ?? ""); setJobId(id); setLocalState("running"); setStage("Starting local GPU render…");
      const source = new EventSource(`${LOCAL_PRO_API}/${encodeURIComponent(id)}/stream`);
      eventSourceRef.current = source;
      source.addEventListener("log", (event) => {
        try { const data = JSON.parse((event as MessageEvent).data); const line = String(data.line ?? ""); setLastLog(line);
          const next = proStageForLog(line); if (next) setStage(next);
        } catch { /* non-JSON log line */ }
      });
      source.addEventListener("done", (event) => {
        try { const data = JSON.parse((event as MessageEvent).data); if (data.manifest) acceptManifest(data.manifest); setStage("Done"); setLocalState("done"); }
        catch { setLocalState("error"); setLocalError("Malformed done event"); }
        source.close(); eventSourceRef.current = null;
      });
      source.addEventListener("error", (event) => {
        const message = (event as MessageEvent).data ? (() => { try { return String(JSON.parse((event as MessageEvent).data).message ?? "Local pro render failed"); } catch { return "Local pro render failed"; } })() : "";
        if (message) { setLocalState("error"); setLocalError(message); setStage(""); source.close(); eventSourceRef.current = null; }
      });
    } catch (error) { setLocalState("error"); setLocalError(error instanceof Error ? error.message : "Local pro render request failed"); }
  };

  const cancelLocal = async () => {
    if (!jobId) return;
    setLocalState("cancelling");
    try { await fetch(`${LOCAL_PRO_API}/${encodeURIComponent(jobId)}/cancel`, { method: "POST" }); }
    catch { setLocalError("Cancel request failed"); }
  };

  const localHost = isLocalStudio();
  const busy = localState === "starting" || localState === "running" || localState === "cancelling";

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
            <option value="epic">epic</option>
            <option value="action">action</option>
            <option value="glitch">glitch</option>
            <option value="remaster">remaster</option>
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
        <label className="flex items-center gap-1">Velocity
          <select aria-label="Pro velocity" className="rounded-md border border-border bg-surface px-1.5 py-0.5 text-text-1"
            value={config.velocity} onChange={event => setConfig({ ...config, velocity: event.target.value as ProRenderVelocity })}>
            <option value="off">off</option>
            <option value="auto">auto (RIFE)</option>
          </select>
        </label>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <label className="cursor-pointer rounded-md border border-border px-2 py-0.5 text-text-1">
          Load QA manifest
          <input data-testid="pro-manifest-input" type="file" accept="application/json,.json" className="hidden" onChange={importManifest} />
        </label>
        <span className="text-text-3">openmotion.pro-run.v1</span>
      </div>
      {localHost && (
        <div className="mt-2 rounded-md border border-border p-2">
          <div className="mb-1 font-medium text-text-1">Local GPU render</div>
          <div className="flex flex-col gap-1">
            <input aria-label="Source video path" data-testid="pro-local-video" placeholder="Absolute path to source video (mp4)" disabled={busy}
              className="w-full rounded-md border border-border bg-surface px-1.5 py-0.5 text-text-1" value={videoPath} onChange={event => setVideoPath(event.target.value)} />
            <input aria-label="Optional audio path" placeholder="Optional audio track path" disabled={busy}
              className="w-full rounded-md border border-border bg-surface px-1.5 py-0.5 text-text-1" value={audioPath} onChange={event => setAudioPath(event.target.value)} />
          </div>
          <div className="mt-1 flex items-center gap-2">
            <Button size="sm" variant="primary" data-testid="pro-local-start" disabled={busy || !videoPath.trim()} onClick={() => void startLocal()}>Render Locally (GPU)</Button>
            {busy && <Button size="sm" variant="plain" data-testid="pro-local-cancel" disabled={!jobId} onClick={() => void cancelLocal()}>Cancel</Button>}
          </div>
          {localState !== "idle" && (
            <div data-testid="pro-local-status" className="mt-1 text-text-2">
              {localState === "running" && "● "}{localState === "done" ? "Done · " : localState === "error" ? "Error · " : localState === "cancelling" ? "Cancelling… " : ""}{stage || localState}
              {localState === "running" && lastLog && <div className="truncate text-step-11 text-text-3" title={lastLog}>{lastLog}</div>}
              {localError && <div className="text-red-600">{localError}</div>}
            </div>
          )}
        </div>
      )}
      <ProRunSummary manifest={manifest} />
    </section>
  );
}
