# Reference effect reproduction: landscape and approach

Research note, 2026-12-20. Scope: what external systems exist for analysing and reproducing short
music-led edits (the Coub channel `__quadra__` is the worked example), and what OpenMotion needs so
its agents can rebuild that class of edit as an editable native project.

## The reference case

`https://coub.com/__quadra__` has 467 coubs (13,105 followers, 73.7M views; fetched 2026-12-20). The
edits are anime/gaming clips cut to music, mostly 10–20 second loops. One sampled entry,
`https://coub.com/view/4b4den` ("Ten seconds"), is 9.6 s, 1280×720, 25 fps; ffmpeg scene detection
finds candidate cuts at 0.6, 4.8, 6.0, 6.6 and 8.4 s. The visible craft is the usual AMV/after-edit
vocabulary: speed ramps (Twixtor), motion blur (RSMB), glows (Deep Glow, Sapphire), camera shake,
flashes, colour grades and beat-aligned cuts ([anime-edit tooling overview](https://utccuip.com/how-do-you-make-anime-edits-what-pro-creators-actually-do-e95)).
These are editing-tool effects, not a single generative model's output.

## Landscape (fetched 2026-12-20)

### Agent-facing video environments

| System | What it contributes | Read |
| --- | --- | --- |
| [Soloom](https://www.npmjs.com/package/@soloom/soloom) | Open-source CLI/browser editor for coding agents: media facts, timeline primitives, execution records, reference video → timing/speech/visual/composition evidence | Closest peer to OpenMotion's edit loop; reference evidence is a first-class output |
| [Hypit](https://www.npmjs.com/package/@hypit/hypit) | Agent workflow language; a reference video is cloned into footage, captions, B-roll and effects anchored to words; can compile without generation models | "Reference → workflow" is the product shape we want for effects |
| [QCut](https://github.com/Quriosity-agent/qcut) | Multitrack timeline plus Claude Code / Codex plugins and a structured CLI | Shows the plugin surface for agents |
| [Crayotter](https://browse-export.arxiv.org/abs/2606.07636) | Multi-agent long-form editing with coverage-aware material prep, artifact-grounded research and tool-grounded timeline execution; everything traceable | Architecture reference for inspectable intermediate artifacts |
| [vidx](https://pypi.org/project/vidx/) | Local analysis: shots, keyframes, motion and colour per shot, OCR, transcript, beats, text-searchable visuals; ~600-token overview; edit via script/timeline; 480p preview; automatic QA | Model for compact analysis summaries the agent actually reads |
| [editast](https://pypi.org/project/editast/) | "Video reverse engineer": shot boundaries, transitions, camera motion, speed ramps, freeze frames, colour grade and flashes, OCR captions, BPM/beat grid/downbeats/drops/sections/edit patterns → timestamped description | Direct source for a reference-profile format to compare against |
| [AutoClip "AI Style Cloner"](https://autoclip.tv/en/) | Extracts typography, palette, motion and 3D depth from a reference into a reusable template pack | Style-cloning as a template, with a live preview on the user's footage |
| [mcp-video](https://pypi.org/project/mcp-video/1.2.0/), [kinocut](https://pypi.org/project/kinocut/1.12.0/) | Utility MCP servers (FFmpeg operations; large tool catalogues) | Less relevant once native authoring tools exist |

### Video editing models (video-to-video / instruction editing)

| Model | Capability | Limits for our use |
| --- | --- | --- |
| [Runway Aleph 2](https://replicate.com/runwayml/aleph-2/examples) | In-context editing: relight, add/remove objects, restyle, reframe while motion persists; up to 30 s, multi-shot, keyframe references ($0.336/s) | Semantic edits, not deterministic keyframe timing; paid |
| [Seedance 2.0/2.5](https://docs.byteplus.com/en/docs/modelark/seedance-2-0-prompt-guide) | Omni-reference generation, video editing and extension; local replace/remove/attribute changes | Editing semantics; timing accuracy is still prompt-driven |
| [Kling VIDEO O1](https://kling.ai/quickstart/klingai-video-o1-user-guide) | Unified model: reference-to-video, start/end frames, add/remove, restyle, multi-shot | Vendor API; same timing caveat |
| [Wan 2.1 VACE](https://www.alibabacloud.com/blog/alibaba-introduces-open-source-model-for-video-creation-and-editing_602226) | Open-source all-in-one video creation and editing (1.3B/14B) | Self-host cost; quality below frontier closed models |
| [JoyAI-Video-Edit](https://huggingface.co/jdopensource/JoyAI-Video-Edit) | Real-time causal instruction editing (~30 fps at 720×1248), reference-guided | Research model, need own GPUs |
| [EasyV2V](https://cvpr.thecvf.com/virtual/2026/poster/37017), [Omni-Video 2](https://www.semanticscholar.org/reader/80c96822058ccf41ee7103757d9981e9985d79ac) | 2026 instruction-editing research | Not production-ready |
| [Rerender-A-Video](https://github.com/williamyang1991/Rerender_A_Video), CoDeF, AnyV2V | Temporally consistent stylisation / video repaint | Style pass, not edit timing |

Benchmarks such as [OpenVE-Bench/InsEdit-Bench](https://export.arxiv.org/pdf/2608.14740) cover local
add/remove/change, background, global style, subtitle, creative and camera edits. None of them
measure "same cut at beat 3 at 0.25 s, same shake amplitude"; that has to be a deterministic
reconstruction, not a model prompt.

### Signal-analysis pieces

- [beat_this](https://pypi.org/project/beat-this/1.0/) — beat tracking without DBN post-processing
  (ISMIR 2024); gives the beat grid the edit is cut to.
- [PySceneDetect](https://github.com/Breakthrough/PySceneDetect) / TransNetV2 — shot boundaries.
- [CoTracker3](https://github.com/facebookresearch/co-tracker) — point trajectories for checking
  motion; RAFT optical flow; [RIFE](https://github.com/hzwer/Practical-RIFE) / FILM — interpolation
  for speed ramps.
- [gl-transitions](https://github.com/gl-transitions/gl-transitions) — open GLSL transition
  collection (shaders can become native WebGL effects).
- After Effects → code: [Bodymovin/Lottie](https://www.remotion.dev/docs/after-effects) exports a
  composition to JSON; Rive is a runtime alternative.

## What OpenMotion already has

- `skills/openmotion-recreate` (reference video → the user's own editable film) with measurement
  helpers `measure_frame.mjs`, `measure_motion.py`, `register_motion.py` and a `reconstruction.md`
  for difficult visual mechanisms.
- `skills/openmotion-video-to-template` (reference → reusable template).
- Native HyperFrames timelines: HTML/GSAP/CSS/WebGL compositions with `data-start` / `data-duration`
  and clip timing; media gateway for generation; MCP tools for editing, versions and export.

Missing: a compact reference "edit profile" (cuts, beats, motion curves, flashes), a reusable
parameterised effect/preset library, and a match loop that measures the rebuilt effect against the
reference.

## Proposed pipeline

1. **Reference profile** — one analysis artifact per reference: duration/fps/size; cut times; beat
   grid, downbeats, drops; per-shot global motion (scale, rotation, translation per frame);
   flashes/fades; speed-ramp segments; colour statistics; OCR text boxes; audio events. Store as
   JSON beside the working notes. Tools: ffmpeg scene detection, beat_this, optical flow,
   frame-brightness series, OCR.
2. **Edit grammar** — a versioned list of atoms: `{start, end, target, layer, kind, params, easing,
   blend, seed}`. Kinds map to the AMV vocabulary: punch-in zoom, shake, whip pan, flash, RGB
   split/chromatic aberration, glitch/datamosh, VHS/scanline, grain, glow/bloom, light leak,
   speed ramp, freeze/strobe, zoom-blur transitions, particles/speed lines, Lottie text.
3. **Effect preset library** — native, editable implementations per atom (CSS filters + GSAP
   timelines; WebGL shaders from gl-transitions; Lottie JSON). Each preset declares parameters,
   target kinds, timing, renderer and license/provenance. Presets are stored once and reused across
   projects, like templates.
4. **Match loop** — render a 480p preview at the same times, compare against the reference: cut and
   beat timing difference, motion-vector correlation, brightness/flash timing, colour histogram,
   SSIM/LPIPS. Adjust a few parameters at a time and report the residual; never claim exact match
   when the metric is close only at low resolution.
5. **Generative fallback** — only where code cannot express the change: object removal/replacement,
   relighting, restyling, hard rotoscoping. Use Runway Aleph 2 / Seedance / Kling O1 / Wan VACE
   through the model gateway, on a frozen clip, then composite native effects on top. Model output
   is non-deterministic and paid; keep the source clip and the prompt in the version record.

## Reality check

"Any complexity" is not reachable in one step. Set three fidelity tiers:

- **A — structure and timing**: cuts, holds, beat alignment, speed ramps, transforms. Deterministic
  and measurable; achievable now.
- **B — procedural look**: shakes, flashes, chromatic aberration, glitch, VHS, grain, glow, shader
  transitions. Approximable by presets with parameters.
- **C — semantic edits**: replace a character, remove an object, relight, restyle. Generative
  models only; no pixel-exact guarantee.

Rights: the Coub footage belongs to its authors and the anime studios. Analysis for study is one
thing; republishing or reusing the clips needs permission. Prefer user-owned footage or generated
plates for the output, and keep the reference only as analysis input.

## Suggested order of work

1. `reference-profile` analysis script + JSON schema in `openmotion-recreate` (ffprobe, cuts,
   brightness series, beat grid optional).
2. Effect preset format + first 15–25 presets for the AMV/Coub vocabulary; expose them via a
   `openmotion_list_effects` / `openmotion_get_effect` pair and the Studio gallery.
3. Match loop with metrics on the sampled coub and a handful of other references.
4. Optional: import Lottie from After Effects and gl-transitions shaders as preset sources.
5. Video-edit model adapters only after the deterministic core works.
