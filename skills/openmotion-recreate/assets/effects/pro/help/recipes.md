# Recipes for AI agents

## Hero cutout on a new background (single clip)

1. Probe: `openmotion_pro_probe_media({source:"...mp4"})`; require source height ≥ 1080 or accept auto-upscale.
2. Cut a clean 1.5–2 s window: `openmotion-pro.mjs --video src --start 30.4 --duration 1.5 ...`.
3. Matte: `openmotion_pro_matte({video, outDir, start, duration, fps:30, width:1280, model:'auto'})`; check `backend=rembg:birefnet-general-lite`, alphaMean ~.28–.30. If low, choose another window.
4. Prepare a background (PNG or a clean-plate video) and an RGBA particle layer; write a timeline.json:
   `timeline:[{preset:'smoothFlow',start:0,end:.4,peak:.2,intensity:.55},{preset:'parallax25D',start:.4,end:.85,peak:.6,intensity:.6},{preset:'hardImpact',start:.85,end:1.15,peak:.95,intensity:.9},{preset:'dreamyAnime',start:1.15,end:1.5,peak:1.35,intensity:.8}]`,
   sections + onsets for HUD, optional `overrides`.
5. Render: `openmotion_pro_render_clip({video, out, timeline, hud, customBg, midTexture, matting:'auto', velocity:'auto', width:1280, fps:30, maxHeal:3})`.
6. For the deterministic clean result use `preflight:false, maxHeal:1` and rely on default rim .12; or keep preflight for auto-heal.
7. Inspect: `openmotion_pro_inspect_run({workDir})` — require `qa-report-final.json` summary.pass == frames, heal.accepted true.

## Use the ORIGINAL scene behind the cutout

Generate clean plates at `work/matting/bg/frame-%04d.jpg`; concat them to a 30 fps H.264 video (`bgplate-720.mp4`) and pass it as `customBg`. Video customBg is now a per-frame sequence (`CUSTOM_BG_SEQ`/`MASK_ONLY` fixed) and respects fg/bg parallax. Keep the clip on a clean source window; check QA.

## Patch workflow

`openmotion_pro_patch_segment({planPath, from, to, preset:'cyberpunkChromatic', rimIntensity:.65})` — inspect returned `renderedClipIds` (must be only the range clips) and `cachedClipIds`; returns `elapsedMs` and new video path.

## When QA warns

- `HARSH_CUTOUT`: check whether rim was explicitly raised (.25–.45). Use `.12`; current healer caps wrap at 1.25×. Check mask via `openmotion_pro_matte`.
- `FLAT_CONTRAST`: dark ending — shorten before the dark segment or choose brighter preset/override.
- `BLOOM_OVEREXPOSURE`: lower `bloomIntensity`, raise threshold; check mask doesn't leak.
- Matting invisible/destroyed: inspect `fallbackReasons` and per-frame alpha coverage. isnet-anime collapse triggers fallback automatically; birefnet-general-lite is the quality fallback (slow).
- Preflight was slow/unstable: use `preflight:false` and `maxHeal:1` for one deterministic high render; otherwise ensure GPU Chrome flags `--use-gl=angle --use-angle=d3d11` and `PRODUCER_BROWSER_GPU_MODE=hardware`.

## Add a new lesson

Call `openmotion_pro_help({action:'add_note', title:'...', tags:['troubleshooting'], body:'...'})` — it persists a `note-*.md` in the help folder and becomes an MCP resource. Or edit `help/*.md` directly in the repository.
