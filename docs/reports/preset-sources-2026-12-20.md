# Preset and style sources for OpenMotion (checked 2026-12-20)

Where reusable effect material can come from, what its licence allows, and how it maps onto the
`amv-core` presets. Licence summaries are what the source page says today; re-check a file's own
LICENSE before importing it, and record provenance with the preset.

## Open-licensed shader and effect libraries

| Source | What it is | Licence | Fit |
| --- | --- | --- | --- |
| [gl-transitions](https://github.com/gl-transitions/gl-transitions) | Open collection of GLSL transitions (zoom, wipe, blur, displacement) | MIT | Import selected transitions as WebGL transition presets; adapt to the HyperFrames deterministic timeline |
| [Paper Design Shaders](https://github.com/paper-design/shaders) (`@paper-design/shaders`) | ~29 production WebGL2 fragment shaders with presets (mesh gradients, grain, warp, halftone, light looks) | Apache-2.0 | Light/background looks: `light-leak`, `glow-bloom`, grain and gradient variants |
| [Pixerate/flair](https://github.com/Pixerate/flair) (`@pixerate/flair`) | WebGL2 shader effects, animated vector effects and a large ready-made effects catalogue (824 effects, 549 shaders reported) | MIT | A wide catalogue to filter: glitch, distortion, transitions, text treatments; keep a curated subset |
| [shotglass](https://crates.io/crates/shotglass) | Rust crate composing GLSL shots, transitions and GPU sound on a timeline | MIT OR Apache-2.0 | Shader timing ideas; not a direct web dependency |
| [Shadertoy](https://www.shadertoy.com/) | Community GLSL shaders | Per-shader: many CC BY-NC-SA, others different | Look for licence-clear shaders only; non-commercial share-alike does not fit commercial presets |
| [Rive Community](https://community.rive.app/) | Free .riv animations (state-machine runtime) | CC BY 4.0 on free files (attribution required) | Text/logo motions; licence must travel with the preset |
| [LottieFiles](https://lottiefiles.com/) | Lottie JSON animations from After Effects/Bodymovin | Varies per animation (CC, royalty-free, creator terms); Premium has its own plan; commercial use of the LottieFiles service needs a paid plan | Only licence-clear individual JSON files; check the asset page before bundling |

## Agent-facing preset packs and style systems

- [OnurByte/EditsMaker](https://github.com/OnurByte/EditsMaker) — Rust CLI + MCP server for viral edits; has a preset
  catalogue (`edits preset list`, `edits preset show spin-slide-shake`, `edits preset save`) and a
  `packs/shake-slide/SKILL.md` with named anime/fan presets (`shake-only-square`,
  `shake-zoom-rush`, `shake-slide-9x16`, `soft-shake-720`, ...). Useful as a naming/logic
  reference and a list of what a consumer expects; check the repository licence before copying.
- [AutoClip "AI Style Cloner"](https://autoclip.tv/en/) — extracts typography, palette, motion and
  3D depth from a clip into a template pack. Shows the "style pack" shape; the app is not an
  open preset library.
- [editast](https://pypi.org/project/editast/) and [vidx](https://pypi.org/project/vidx/) — analysis
  formats (our `reference-profile.v1` is modelled on them), not effect libraries.

## Free-reference / paid — do not copy

- After Effects plug-ins that define the anime-edit look — Twixtor (speed ramps), ReelSmart Motion
  Blur, Sapphire, Deep Glow — are commercial; names only as target behaviour, not redistributable
  presets. Speckyboy's [free AE preset list](https://speckyboy.com/free-presets-after-effects/) is a
  mixed-licence directory: read each author's terms.
- [Flexile](https://flexile.io/transitions) (free during beta) and Molob-style editing packs
  (paid) are proprietary; treat them the same way.
- CapCut has no public editing API; its built-in effects and templates are not a source to copy
  ([CapCut API status](https://www.wireflow.ai/blog/capcut-api)).
- Paid AI "effects" menus (Runway Aleph, Pika Pikaffects, Kling effects) are model calls, not
  preset data: use them through the model gateway only for Tier-C semantic edits.

## How to adopt a source

1. Pick a licence-compatible source (MIT/Apache-2.0 preferred; CC BY needs attribution; CC BY-NC
   or paywalled packs are not imported).
2. Keep a preset record: source URL, author, licence, the original file name and what changed.
3. Port the fragment shader/effect into a deterministic time-driven parameterisation (no wall
   clock, no unseeded randomness) behind the `amv-core` preset parameter names.
4. Add a preview poster and the `verify` check; check the licence text is copied into the
   distribution if it requires notice (MIT/Apache).
5. If the source is only inspiration, write a native recipe instead — do not copy the asset.

## Priorities

- **gl-transitions**: ~10 transitions for `whip-pan`, `zoom-blur-transition`, `mask-wipe`.
- **Paper shaders / flair**: pick 15–20 for light, grain, glitch and texture presets.
- **EditsMaker shake-slide logic**: name and structure the shake families already in `amv-core`.
- **Lottie/Rive**: one text-motion source with a clean licence, then `kinetic-text-slam` variants.
