# The Pro pipeline (how to drive it)

1. `openmotion_pro_analyze_media({videos:[...], audio})` — scene detection + motion score + beat/section audio timeline + recommended `openmotion.montage-plan.v1`.
2. Review/adjust the plan JSON. Clip fields: `id, source, sourceStart, sourceEnd, timelineStart, timelineEnd, preset, intensity, speed{mode,slowmoFactor}, background{mode:'source'|'custom', asset}, effects{rimIntensity, midTexture, grain}`; plan-level `hud{enabled,theme,title,subtitle,showBeatMeter,showCrosshair}`.
3. `openmotion_pro_build_prototype({planPath, outDir, width:1280, matting:'auto', audio, maxHeal:3})` — renders every clip (defaultRenderClip → openmotion-pro), caches segments by `segmentSignature` (cacheVersion 2) then FFmpeg concat + AAC mux.
4. `openmotion_pro_patch_segment({planPath, from, to, preset, rimIntensity, effects, background})` — re-renders only `changedClipIds`, reuses other cached segments, returns video + elapsedMs.
5. `openmotion_pro_inspect_run({workDir})` — read manifest, QA summary, preflight/heal state.

For a single-clip hero shot use CLI `openmotion-pro.mjs` directly (via MCP `openmotion_pro_render_clip` or terminal): `--video --out --timeline <audio-timeline.json> --velocity-timeline <same> --hud <hud.json> --matting auto --velocity auto --custom-bg <plate.png|mp4> --mid-texture <RGBA.png>`. See `recipes.md`.

## Quality rules learned on real footage

- COUB/YouTube-compressed footage: use `--upscale auto` (realesr-animevideov3 x2 → Lanczos to delivery width). Do NOT set generic sharpening stronger than ~0.6; avoid halation/anamorphic overload.
- Find a clean source window first (watch for baked UI scanlines/logos/trail subtitles). Baked overlays break both model matting and QA. Example: official Endfield release trailer 30.4–31.9 s is clean; 29.65–30.2 s contains UI panels and yellow scanner bands.
- `isnet-anime` can collapse on stylised trailer frames (mean alpha → 0.02). The auto matting fallback detects this (low_share > .15 or median < .02) and reruns the whole clip with birefnet-general-lite (best silhouette, slow ~2–9 s/frame) then isnet-general-use (fast but loses neck/shoulders on anime side profiles), u2net, u2net_human_seg.
- After matting always check per-frame alpha coverage, not just average. Use `openmotion_pro_matte` + `openmotion_pro_inspect_run`.
- Strong white halos on cutout are usually `wrapIntensityMul` from old healer bug (fixed cap 1.25×) or explicit rim .25–.45. Default cutout rim is .12. Prefer `--rim 0.12 --no-preflight --max-heal 1` when the healer over-reacts.
- Hard, jagged silhouette edges on semi-transparent pixels are a colour-contamination problem — `decontaminate_edge` handles it now; if you still see old-background colour on edges, verify you are on current `matting_worker.py`.
- Depth: white=far/black=near; DOF radius scales with |depth−focus|; parallax uses (1−depth). Fallback scalar DOF when no model.
- `parallax25D`: zoom 1→1.12 (expoOut), bgParallaxScale .93, fgScale 1.08, fgOffset [0,.012], rim .25 (cutout scene now capped .12 by default); use it for foreground/background separation.
- HUD: `hud: {enabled:true,theme:'endfield',title:'...',subtitle:'...'}` or `--hud hud.json`; title plates appear on drop/buildup sections. HUD is final display-space overlay (not subject to zoom, deband, grade).
- RIFE: `--velocity auto` with hardImpact peaks (intensity ≥.75) creates 2.2× whip → 0.3× slowmo ramps; caches in `retime/`. For authored Twixtor-style ramps add `speedKeyframes:[{t,speed}...]` to the `--velocity-timeline` JSON (PCHIP-interpolated, speeds 0=freeze..8, normalized to consume the clip range by default; `normalizeSpeed:false` keeps literal speeds).

## Selective material recolouring (emerald hair flow)

`--material-grade <json>` adds a display-space HSV key (`hueCenter/hueWidth/satMin/valMin/valMax`) and optional image/video `mask` (white = recolour, `maskInvert`), then blends the material to `targetHue` (0.42 emerald) / `targetSat` / `valueMul` with an animated flowing wave (`flowHue`, `flowFreq`, `flowSkew`, `flowSpeed`, `glow`). Foreground alpha confines the effect to the cutout when matting is active; HUD is applied afterwards and stays untouched. Example config and a heuristic hair mask live beside the research artifacts `quadra-hq/material-grade-hair.json` + `hairmask-720.mp4`; demo output `quadra-emerald-v2.mp4`.

Use a proper grayscale hair/object mask (SAM2, video matte, hand-painted) for production; the included mask selects the brightest bangs/side locks only (HSV+alpha heuristic).

## Twixtor-style smooth cadence

`--velocity auto` defaults to RIFE `smoothCadence` (Twixtor-like): duplicate-frame gaps are interpolated continuously instead of holding until the next unique frame. Fractional pool positions are truly alpha-blended (sharp's composite opacity was ignored on opaque PNGs before Stage 33 — fixed). Slow-mo samples (speed < 0.9) relax the large-motion guard 1.8× (default .042 → .0756) so fast action stays interpolated; real cuts still bypass. For a fluid 60 fps slow-mo use `--fps 60 --velocity auto` (slowmoFactor .3) on a 25 fps or 30 fps source.

## Liquid hair mode (new)

In `materialGrade` config set `mode:"liquid"` for a volume-preserving emerald gradient:
deep teal shadow → saturated emerald → luminous jade highlights, with a bright band that travels top→bottom
(crown → tips) over the clip (`flowFreq`, `flowSkew`, `flowSpeed`, `glow`). Requires a hair/object mask
(a good guided HSV mask: hue .035–.12, sat>.06, alpha>.6, then guided filter). `--material-grade config.json`.
