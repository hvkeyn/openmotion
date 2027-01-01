# MCP tools — OpenMotion Pro (local stdio)

| tool | purpose |
|---|---|
| `openmotion_pro_analyze_media` | videos[] + optional audio → scene cuts/motion score/audio timeline/recommended montage plan |
| `openmotion_pro_build_prototype` | render every clip of a montage plan → concat → prototype.mp4 (cached segments) |
| `openmotion_pro_patch_segment` | patch a time range in the plan → re-render only changed clips → spliced video + elapsedMs |
| `openmotion_pro_render_clip` | render one clip directly through openmotion-pro (flags: video, out, audio, sfx, sfxStems, start, duration, width, style incl. `amvSfx`/`filmPrint`/`filmCool`/`noir`/`pastelDream`, preset incl. `monoImpact`/`invertImpact`/`amvSfx`/`neutral`/film looks, matting, velocity, velocityTimeline (`timebase:"source"` = true stretch slow-mo), rifeModel, rifeTta, motionBlur, flowBlur, flowTaps, trail, trailShift, trailGain, cadence, upscale, customBg, midTexture, rim, hud, timeline, preflight, maxHeal, smoothCadence; timeline `overrides` accepts the color fields described in the `color-systems` topic) |
| `openmotion_pro_generate_sfx` | generate realistic one-shot SFX locally with the official Stable Audio 3 Small-SFX TFLite runtime (`action` examples/status/generate/pack). Requires user-installed `OPENMOTION_SA3_HOME` backend + weights (Stability AI Community License; not bundled). Outputs 48 kHz stereo WAV with `syncAt`, trim/normalise, seed variants and caching; use the returned file paths in `render_clip.sfx` cue JSON. See the `sfx-ai` topic |
| `openmotion_pro_plan_amv_sfx` | plan a cue sheet from cuts + audio timeline (beat cuts -> impact+whoosh, risers, bells, swishes); `video` auto-detects cuts; `palette` bank/synth/mixed; cue starts aligned by `syncAt`; optional visual accent timeline (`flashImpact`/`monoImpact`/`invertImpact`, `accentPresets` cycling); masters to -14 LUFS; writes cue JSON |
| `openmotion_pro_synth_sfx` | procedurally synthesize original SFX (16 recipes: whooshes, impacts, sub-drop, riser, braam, sword/metal, glitch, sparkle, bell, snap): action list / generate one WAV / pack all with sync metadata; usable as `@synth:<recipe>` in cue sheets |
| `openmotion_pro_matte` | run pro-matting (learned alpha/clean plate/depth) on a clip; returns manifest summary |
| `openmotion_pro_upscale` | Real-ESRGAN realesr-animevideov3 x2 + Lanczos into outDir |
| `openmotion_pro_probe_media` | ffprobe summary: duration, width, height, fps, bitrate, codec, size |
| `openmotion_pro_inspect_run` | read a work dir's manifest + QA final report (incl. `qaCadence` temporal cadence) + SFX/stems + heal/preflight state |
| `openmotion_pro_list_presets` | all presets/styles with title, description, duration |
| `openmotion_pro_help` | list/read/search topics; `action:"add_note"` saves an expandable Markdown help note |

Resources: `openmotion://pro/help/<slug>` (also listed by `resources/list`). Read them with `resources/read` or `openmotion_pro_help`.

Conventions:
- Paths may be absolute; URLs are downloaded/cached by `resolveMediaInput`.
- Every long-running result includes `elapsedMs` or is a manifest with timings.
- Calls are synchronous inside the MCP request (stdio single-thread); expect minutes for matting/renders.
- If an argument is missing, the error text names the field.
- `openmotion_pro_help` examples: `{action:"list"}`, `{action:"read",topic:"pipeline"}`, `{action:"search",query:"halo"}`.
