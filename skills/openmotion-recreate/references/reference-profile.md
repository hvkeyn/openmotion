# Reference profile

`reference_profile.mjs` runs the pinned `hyperframes measure` commands over one reference and merges
their output into one compact JSON draft. Use it at the start of a short, music-led edit (Coub / AMV
style) to see what the reference does before writing source; it replaces a stack of separate probes,
not the frame-by-frame reading.

## Run it

```text
node <skill directory>/scripts/reference_profile.mjs <reference.mp4> --out <work>/reference-profile.json
```

Options: `--work <dir>` for the evidence pictures (`measure events --map` strips), `--cli <path>` or
`OPENMOTION_HYPERFRAMES_CLI` when the CLI is not discoverable, `--no-look` to skip the brightness /
colour sample. `ffmpeg` and `ffprobe` must be on `PATH` or reachable through the runtime paths
described in [reference-video.md](../../openmotion-production/references/reference-video.md#locate-the-pinned-cli-and-media-tools).

The script prints a one-screen summary and writes the JSON. Without `--out` it prints the JSON.

## Fields (`openmotion.reference-profile.v1`)

| Field | Meaning |
| --- | --- |
| `source` | `video`, `width`, `height`, `fps`, `duration`, `frames`, `audio`, `vfr` from `measure probe` |
| `shots` | Shot intervals `{start, end, seconds}` from `measure cuts` |
| `cuts` | Cut candidates `{t, frame, change}`; `notCuts` lists flashes, whips and fast moves that were excluded |
| `events` | Counts per type; `flashes`, `appears`, `disappears`, `changes` are times in seconds; `flashWindows` names a flash the mapped outline saw inside a window (`{start, end, text}` like `flash r0c1 2f`) even when the plain event pass does not |
| `sound` | `none` for a silent file, otherwise the sound section of `measure events --map` (beats / onsets) |
| `windows` | The 4×4-grid windows worth looking at, with onset frames |
| `look` | Whole-file brightness, contrast, saturation, black-and-white share and warmth from `measure look` |
| `notes` | What the profile is and is not |

## What it does not tell you

- Cut candidates come from frame differencing. Verify flashes, whips, speed lines and fast camera
  moves against adjacent frames before authoring; a fast move is not a cut.
- A Coub muted `mp4` has no audio: `sound` is `none`. Analyse the soundtrack separately and pass the
  beat grid by hand (or from `measure events --map` on a muxed copy).
- No per-element motion: use `measure curve` for one element, `measure energy` to compare a rebuild
  with the reference, and `measure frames` for the strip around an event.
- It measures what is measurable, not the intent. Decide the story, the subject and what to
  preserve yourself.

## One command: reference combine

`node <skill directory>/scripts/reference_combine.mjs <reference.mp4> --out <dir> [--render] [--diff]`
runs the chain: reference profile → per-frame luma peaks → preset suggestions → `edit-plan.json`
(atoms: kind, time, params, confidence, why) → `project/index.html` (an editable stills-and-effects
HyperFrames skeleton using `amv-effects.js`) → optional `remake.mp4` and `hyperframes diff`
(`diff.json`). Also writes `luma.json`, `suggestions.json`, `combine-summary.txt`, `evidence/`.
It needs ffmpeg/ffprobe on PATH or in the runtime variables, and GSAP in `node_modules`.
The skeleton is for timing and effect placement; its stills are not source footage.

## From profile to effects

Run `node <skill directory>/scripts/suggest_presets.mjs <reference-profile.json> --out <suggestions.json>`
for a first-pass candidate list: style summary (temperature, exposure, saturation), candidate
presets with times, starting parameters, a reason and a confidence. The rules are conservative and
read only the profile numbers — confirm every item on the frames; an empty suggestion is not proof
that no effect is there. Read the profile, confirm the shots and beats, then pick effect atoms from the
[effect preset catalogue](effect-presets.md). A typical mapping: `cuts[].t` → punch zoom / flash /
RGB split times; `sound.beats` → shake impulses and speed-ramp ends; `look` → the base grade; the
`windows` strips → the frames to inspect for the actual effect look.
