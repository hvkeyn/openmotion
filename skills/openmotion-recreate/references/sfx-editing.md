# SFX editing and sound-design playbook

This is the decision guide for sound in an OpenMotion Pro edit. It collects the rules and recipes that
worked across the AMV/SFX, Twixtor-retime, impact-frame and Stable Audio 3 projects. Use it before
choosing a sound source, writing a cue sheet, or changing a mix.

Canonical tool detail lives next to the Pro engine:

- `assets/effects/pro/help/amv-sfx.md` — RIFE retiming, cue schema, auto planner, stems.
- `assets/effects/pro/help/sfx-ai.md` — local AI backend, prompts, licence.
- `assets/effects/pro/help/color-systems.md` — looks that pair with impact frames.
- `assets/effects/pro/help/amv-style.md` — the visual rhythm these sounds support.
- `assets/effects/pro/help/tools.md` and `overview.md` — local MCP tools and the Pro pipeline overview.

The short version: **keep the reference soundtrack by default; layer SFX to make the edit speak;
choose the smallest source that gets the sound you need; leave headroom; listen to the result.**

## 1. Choose the mode first

| Goal | Preferred start | Also consider | Avoid |
|---|---|---|---|
| Music video / AMV cut rhythm | Auto AMV planner, `palette:"bank"` or `"mixed"` | Hand-edited cue sheet | Filling every cut with a big impact |
| Stylised, tonal or tuned sound | Procedural synth (`@synth:<recipe>`) | Sampled bank layered underneath | AI when you need a precise tonic/sub pitch |
| Realistic foley, glass, metal, custom impact | Stable Audio 3 Small-SFX, then trim/audition | CC0 bank for the transient/body | Calling generated audio CC0 or bundling it in the bank |
| Exact existing recording | User-supplied or licensed file in `file` | Trim/pitch/fade in the cue | Unknown-provenance downloads |
| Reference has dialogue/music | Keep the reference soundtrack, retime it to the new cut | Duck the base under SFX | Replacing the original audio without a request |
| Reference is silent | Silent film unless the user asks for sound | Ask once if sound is clearly expected | Inventing a full soundtrack unasked |
| Slow-motion / speed ramp | True stretch RIFE (`timebase:"source"`) plus designed SFX | Auto AMV cues on the retimed cut | Stretching audio by resampling and calling it slow-mo |

### 1.1 Source selection in one sentence

- **CC0 bank** — fastest and most predictable; natural metal/glass/bell/whoosh palette; use for cuts,
  accents and mixed AMV planning.
- **Procedural synth** — original, deterministic, parameterised; best for tonal/sub/braam/riser/glitch
  designs and clean accents with no sample provenance.
- **Stable Audio 3 Small-SFX** — local, realistic one-shots from text; best for foley, recognisable
  glass/leather/sword material and custom impacts. Requires the user-installed backend and licence;
  audition every clip.
- **External recording** — use when you need an exact real-world source. Check the licence and keep
  provenance.

Do not promise AI sound before `openmotion_pro_generate_sfx({action:"status"})` reports
`available:true`. If it is unavailable, use bank/synth or ask for the backend instead of silently
installing or downloading model weights.

### 1.2 Event-to-sound quick chooser

| Event | First try | Alternatives |
|---|---|---|
| Plain cut | `@whoosh-fast` | `@synth:whoosh-air`, AI `fast-whoosh` |
| Heavy cut / combo hit | `@impact` + `@whoosh-heavy` | `@synth:impact-sub` for sub weight |
| Beat accent | `@snap`, `@swish` | `@synth:snap`, `@synth:punch` |
| Buildup into a drop | `@cymbal-rise` | `@synth:riser`, `@synth:reverse-whoosh` |
| Sub drop / phone speaker impact | `@synth:sub-drop` | `@synth:impact-sub`, tune `key` |
| Trailer braam | `@synth:braam` | Tune `key` to the track |
| High shimmer | `@bell`, `@glass` | `@synth:bell`, `@synth:sparkle`, AI `magic-sparkle` |
| Sword | `@blade` (short), `@synth:slash`, `@synth:sword-draw` | AI `sword-swing` for a realistic swing |
| Real glass break | AI `glass-shatter` | `@glass` is a shimmer, not a shatter — layer it as tail |
| Footsteps, leather, concrete | AI `boot-stomp` or a custom prompt | External foley |
| Magic / fantasy | `@synth:sparkle` + `@bell` | AI `magic-sparkle` |
| Photo/UI click | `@shutter` | Short `@synth:snap` |
| Glitch / digital | `@glitch`, `@synth:glitch` | Cut a short slice with `trimStart`/`duration` |

### 1.3 Reference pattern: AMV SFX edit ("Raya" study)

The Raya reference analysis (see `assets/effects/pro/help/amv-style.md`) shows the
classic AMV SFX grammar that the planner and palette are built around:

- slowed music stays the lead; sub-heavy booms/impacts land on the biggest hits, rising air/suck leads
  into accents, shimmer and short snaps mark off-beats, and the music audibly ducks under the big SFX;
- picture pairs the sound with a cold cyan/teal grade, warm ember skin, punch-in cuts, a single white
  flash and a black-and-white threshold impact frame on the drop, plus a short intentional on-twos hold;
- map it with the `amvSfx` look, `monoImpact`/`flashImpact` accents, the `mixed` palette, `--trail` and
  `--sfx-stems`. The reference's exact sample pack is not published; do not copy its copyrighted
  footage or audio into deliverables.

## 2. Inventory

### 2.1 Bundled CC0 bank — 15 sounds

Keys are used directly as `"file":"@key"`. Metadata below comes from `sfx/manifest.json`;
`syncAt` is the fraction of the file where the main transient/peak lands.

| key | category | dur (s) | syncAt | energy | best use |
|---|---|---:|---:|---:|---|
| `@whoosh-heavy` | whoosh | 0.456 | 0.24 | 4 | big cut, heavy transition |
| `@whoosh-fast` | whoosh | 0.410 | 0.12 | 3 | plain cut, fast swipe |
| `@whoosh-soft` | whoosh | 0.830 | 0.31 | 2 | dreamy ramp, soft transition |
| `@swish` | whoosh | 0.320 | 0.22 | 2 | light off-beat texture |
| `@cymbal-rise` | riser | 1.900 | 0.96 | 4 | buildup/drop boundary |
| `@glass` | shimmer | 1.038 | 0.00 | 2 | elegant reveal, shimmer tail (not a shatter) |
| `@bell` | shimmer | 0.650 | 0.00 | 2 | high onset / bell accent |
| `@glitch` | glitch | 0.557 | 0.57 | 3 | tech edit / hard glitch transition |
| `@impact` | impact | 0.168 | 0.00 | 5 | short metal cut hit |
| `@punch` | impact | 0.210 | 0.43 | 4 | dry body hit / combo |
| `@thud` | impact | 0.540 | 0.00 | 4 | low landing without metal edge |
| `@snap` | percussion | 0.164 | 0.00 | 3 | off-beat accent / sync point |
| `@blade` | fx | 0.024 | 0.00 | 3 | tiny slash accent |
| `@shutter` | fx | 0.192 | 0.00 | 2 | camera/UI click |
| `@drop` | fx | 0.071 | 0.00 | 2 | reversed/falling motion accent |

`@glass` is **shimmer**, not a glass-shatter recording. For a realistic break use Stable Audio
`glass-shatter` (or a licensed external sample) and add `@glass` only as a high tail.

### 2.2 Procedural synth — 16 recipes

Use `"file":"@synth:<recipe>"`; optional query parameters are
`?duration=0.8&seed=3&key=44&peak=0.8`. Synth output is mono 48 kHz and regenerated on demand.

| recipe | category | dur (s) | syncAt | tonal key | character / use |
|---|---|---:|---:|---|---|
| `whoosh-air` | whoosh | 0.50 | 0.56 | — | air-only transition |
| `whoosh-heavy` | whoosh | 0.75 | 0.52 | — | low whoosh with sine weight |
| `slash` | fx | 0.32 | 0.22 | — | fast bright blade slash |
| `sword-draw` | fx | 0.65 | 0.34 | — | metallic ring + air sweep |
| `metal-clash` | impact | 0.90 | 0.02 | — | inharmonic metal clang |
| `impact-sub` | impact | 1.10 | 0.015 | 46 Hz | transient + body + sub; tune key |
| `punch` | impact | 0.32 | 0.005 | 68 Hz | dry short body hit |
| `sub-drop` | bass | 1.50 | 0.06 | 38 Hz | gliding sub with harmonics |
| `riser` | riser | 1.30 | 0.98 | — | rising tone/noise into cut |
| `reverse-whoosh` | whoosh | 0.55 | 0.96 | — | swell/suck into cut |
| `braam` | brass | 2.00 | 0.04 | 43.65 Hz | detuned saw brass trailer hit |
| `black-flash-boom` | impact | 1.60 | 0.26 | 46 Hz | reversed swell into sub boom |
| `glitch` | glitch | 0.30 | 0.05 | — | stepped sample-hold bursts |
| `sparkle` | shimmer | 1.00 | 0.20 | — | high pentatonic pings |
| `bell` | shimmer | 0.90 | 0.01 | 660 Hz | FM bell; tune key |
| `snap` | percussion | 0.16 | 0.01 | — | click + body snap |

`key` only affects tonal recipes (`impact-sub`, `punch`, `sub-drop`, `braam`, `black-flash-boom`, `bell`).
Tune it to the track's bass/key or leave the default. `duration` 0.005–12 s in the synth API; `peak` 0.05–0.99
(default 0.89). Synth output is deterministic for a given recipe, duration, seed, key and peak.

### 2.3 Stable Audio 3 Small-SFX — six exercised prompts

These are starting points, not fixed assets. The measured values are what the corresponding prompt
produced with `duration:3`, `trim:true`, default peak 0.89 on the local TFLite Small-SFX backend.
Seeds and trim change the result; re-measure `syncAt` for the file you actually use.

| example | category | final dur (s) | syncAt | seed | prompt core |
|---|---|---:|---:|---:|---|
| `sword-swing` | fx | 1.223 | 0.102 | 11 | heavy broadsword swing, bright metallic whoosh, short airy tail, close, dry, one-shot |
| `impact-boom` | impact | 2.241 | 0.033 | 12 | powerful cinematic low-frequency impact, tight transient, short sub tail |
| `glass-shatter` | fx | 1.523 | 0.016 | 13 | glass window shattering, sharp high shards, quick natural decay, close |
| `fast-whoosh` | whoosh | 1.192 | 0.398 | 14 | fast hard whoosh left-to-right, soft airy tail, beat transition |
| `magic-sparkle` | shimmer | 1.462 | 0.188 | 15 | bright magic sparkle shimmer, crystalline twinkles, clean tail |
| `boot-stomp` | percussion | 0.865 | 0.087 | 16 | heavy leather boot on wet concrete, close, dry, single hit |

Always include "single one-shot" and "no music" (and usually "no speech/no vocals"). The model is
not a loop generator; an ambience can be generated, but looping/trimming is your job.

### 2.4 External assets

Use local files for real recordings, custom recordings, or library assets you are licensed to use.
Paths in the cue JSON can be absolute or relative to the cue JSON. Prefer a dedicated `audio/` or
`sfx/` folder beside your project; keep filename, source URL and licence in the project notes.
Never assume a downloaded sound is CC0. Do not put AI-generated clips into the bundled CC0
`sfx/manifest.json` without separate licence review.

### 2.5 Further CC0 libraries and references (not bundled)

When the 15-key bank and 16 synth recipes are not enough, these sources informed the AMV/SFX work.
Verify the licence at the time of use; none of these are automatically shipped with OpenMotion:

| source | what it offers | note |
|---|---|---|
| [Wyzowl SFX Kit](https://github.com/wyzowl/sfx-kit) | 320 synthesized CC0 sounds, 48 kHz/24-bit, per-sound `sync.at`, `use_for`, `fits_seconds` | good for designed motion-graphics SFX and metadata-driven selection |
| [pixel2motion sounds](https://github.com/nolangz/pixel2motion/tree/main/assets/sounds/sfx) and [Kenney Impact Sounds](https://kenney.nl/assets/impact-sounds) | natural whoosh/glass/bell/metal/impact samples | already represented in the bundled 15-key CC0 bank; see `sfx/CREDITS.md` |
| [sat0oshi/free-sound-effects](https://github.com/sat0oshi/free-sound-effects) | ~500 CC0 effects | check categories before downloading; audit samples you actually ship |
| [editin-labs/free-sound-effects-for-video](https://github.com/editin-labs/free-sound-effects-for-video) | ~57 CC0 video-editing effects | good for UI/foley/whoosh variety |
| [amv-mashup workflow](https://github.com/LitgameMT/amv-mashup/blob/main/SKILL.md) | beat/drop planning, `sub_boom`/`sword_draw`/`metal_clash`/`black_flash_boom`, flash/BW impact vocabulary, auto BGM ducking | technique reference; not a media licence |
| [Motion-design SFX techniques](https://github.com/Leonxlnx/earshot/blob/main/docs/motion-sfx-techniques.md) | hit/whoosh/riser/sub-drop/braam anatomy, timing and mix targets | technique reference |
| [Designed SFX anatomy](https://github.com/AgentsORG/design-engineering/blob/main/skills/design-engineering/references/sound/designed-sfx-anatomy.md) | sync points, band ownership, category targets | technique reference |
| [motion-graphics SFX synth script](https://github.com/ericmjl/skills/blob/main/skills/motion-graphics-video/scripts/sfx_synth.py) | minimal whoosh/impact/riser/sparkle/tick synthesis | technique reference; our synth is a separate implementation |

## 3. Cue sheet anatomy

Minimal cue file:

```json
{
  "schema": "openmotion.sfx-cues.v1",
  "duration": 12,
  "loudnessTarget": -14,
  "cues": [
    { "t": 0.875, "file": "@whoosh-heavy", "gainDb": -8, "fadeOutMs": 120, "pan": -0.1 },
    { "t": 1.0, "file": "@impact", "gainDb": -6, "duckDb": -4, "duration": 0.2 },
    { "t": 1.04, "file": "@synth:impact-sub?key=46", "gainDb": -10 },
    { "t": 3.0, "file": "glass.wav", "gainDb": -3, "pan": 0.2, "trimStart": 0.05 }
  ]
}
```

`keyHz` is not a cue field; tune a synth sound through the `@synth` query string instead, e.g.
`"file":"@synth:impact-sub?key=50&seed=2"`.

| field | range / default | meaning and gotchas |
|---|---|---|
| `t` | >=0; must be < top-level `duration` | cue start on the output timeline, seconds. Cues are sorted by `t`; a cue at/after the end is rejected. |
| `file` | required | local path (relative to cue JSON), `@bank-key`, or `@synth:<recipe>?…`. AI-generated files are ordinary local paths. |
| `gainDb` | -60..24, default 0 | layer gain before the mix. This is additive; do not set every layer near 0 dB. |
| `pan` | -1..1, default 0 | stereo position; keep sub impacts centred; spread whooshes/sparkles. |
| `trimStart` | >=0, default 0 | start offset into the source, seconds. Changes what part of the file you hear. |
| `duration` | >0, default full file | clip length after trim (seconds). Also defines the duck window when `duckDb` is set. A long source with no duration plays to its end (clipped by mix duration). |
| `fadeInMs` | 0..10000, default 0 | fade-in; 2-10 ms removes clicks, 20-80 ms softens whooshes, avoid fading off a sharp transient. |
| `fadeOutMs` | 0..10000, default 0 | fade-out; works without knowing the source length. 80-150 ms for whooshes, 10-40 ms for one-shots. |
| `pitch` | -24..24 semitones, default 0 | resampling-ratio pitch; **also changes duration and the sync point**. Use for tuning or subtle character, not for precise time-stretch. |
| `duckDb` | -48..0, default 0 | negative dB attenuates the **base track only** while the cue window (`duration`, or 0.25 s) plays. SFX are not ducked. |
| `duckAttackMs` | 0.5..2000, default 20 | base duck attack ramp; slower = gentler. |
| `duckReleaseMs` | 0.5..5000, default 90 | base duck release; longer for long tails. |
| `name` | optional | label in metadata; useful for remembering the layer's job. |
| top-level `duration` | seconds | output timeline length for the mix; set it explicitly. |
| top-level `loudnessTarget` | -31..-8 LUFS | optional one-pass `loudnorm` on the final mix; omit for raw stems/no normalisation. |

Rules that prevent surprises:

- A missing file, unknown `@key`, invalid `@synth` recipe or `t` outside duration causes validation
  errors; run the mix to catch them before rendering.
- The mixer resamples every cue to 48 kHz stereo, trims/pans/pitches/gains/fades/delays, and sums
  without `amix` normalisation; a soft limiter (0.95) catches overs.
- `--loudnessTarget` / `loudnessTarget` is optional. For stems it is deliberately not applied; the
  stems let you re-balance later.
- The `@synth` query supports `duration`, `seed`, `key` and `peak`; there is no per-cue reverb/echo
  processor. Pre-process an external file if you need EQ, compression or reverb, or design the tail
  into the synth/AI source.

### 3.1 `syncAt` and aligning a hit

`syncAt` is the fraction of the **whole measured file** where the main RMS peak/transient lands:

| source | where `syncAt` comes from | what it applies to |
|---|---|---|
| CC0 bank | `sfx/manifest.json`, measured | full original bank file |
| synth | recipe table | full generated synth file |
| AI | sidecar `<file>.wav.json`, measured on the final trimmed WAV | that exact generated file |

To place a sound's peak at output time `T`, set:

```
t = T - syncAt * file_duration_in_cue
```

Example: `@whoosh-heavy` (0.456 s, syncAt 0.24) → its peak lands 0.109 s after cue start. For a cut at
1.000 s, set `t = 0.891` (the auto planner does this for its own palette).

Caveats:

- If you use `trimStart`, `duration` or `pitch`, the original `syncAt` no longer describes the cue
  window. For a hero alignment, audition it or make a trimmed copy and measure its peak; do not blindly
  subtract the old fraction.
- Auto-planner cues follow this alignment; hand-authored cues must do it yourself for each layer.
- The AI tool's `syncAt` is computed on the final trimmed file, so it is ready to use as-is.
- `syncAt` is a waveform peak, not a semantic label: a long reverb can raise RMS later than the audible
  transient. Trust your ears for reversed swells and sustained ambience.

## 4. Auto-AMV mode

`openmotion_pro_plan_amv_sfx` (CLI: `node assets/effects/pro/pro-amv.mjs cues|plan`) builds a deterministic
cue sheet from cuts, beats, low onsets, high onsets and sections. It is a starting point, not a final mix.

Inputs: `duration`, `cuts[]`, optional `audioTimeline` (beats/sections/onsets), optional `video` (FFmpeg
scene detection; merged with `cuts`), `sceneThreshold` (default 0.28), `intensity` 0..1 (default 0.6),
`palette` (`bank|synth|mixed`, default `bank`), `loudnessTarget` (default -14; `none`/null disables),
`includeTimeline`, `basePreset`, `accentPreset` / `accentPresets`, `accentWindow`, `out`.

What it places:

| Event | Palette role | Bank | Synth | Mixed |
|---|---|---|---|---|
| strong-low/beat cut | cut impact + heavy whoosh | `@impact` + `@whoosh-heavy` | `@synth:impact-sub` + `@synth:whoosh-heavy` | `@impact` + `@synth:whoosh-heavy` |
| plain cut | fast whoosh | `@whoosh-fast` | `@synth:whoosh-air` | `@whoosh-fast` |
| strong low accent off-cut | low impact | `@impact` | `@synth:punch` | `@synth:punch` |
| buildup/drop start | riser | `@cymbal-rise` | `@synth:riser` | `@cymbal-rise` |
| strongest high onsets | bell | `@bell` | `@synth:bell` | `@bell` |
| every 4th beat | subtle swish | `@swish` | `@synth:snap` | `@synth:snap` |

Behaviour:

- Cut impact is placed with `syncAt` so its transient lands on the cut; the heavy whoosh starts early;
  riser uses the last ~0.58 s of the riser into the section start; gains move by 4 dB per full unit of
  `intensity` (0.6 → 1.0 raises a -6 dB hit by 1.6 dB), and higher intensity shortens the low-accent spacing.
- Strong cuts get `duckDb:-4`; off-cut low impacts `-3`; SFX still keep their own gain.
- It avoids duplicate `t|file` cues, spaces low events by `clamp(0.7 - 0.3*intensity, 0.32, 0.8)` s,
  limits bells to about one per 1.2 s and beats/swishes to four.
- Output stats include `cuts`, `lowEvents`, `beats`, `cueCount`, `byFile`; review them.

Recommended starting points:

| edit mood | palette | intensity | notes |
|---|---|---:|---|
| restrained, dialogue-safe | `synth` or `mixed` | 0.35–0.50 | fewer low accents, lower gains, leave the base music breathing |
| standard AMV | `bank` | 0.60–0.72 | balanced cut impact + whoosh; default is a sane first pass |
| hard-hitting | `mixed` or `synth` | 0.80–1.00 | more low events, tighter spacing; check clashes before delivery |

Review checklist after running the planner:

1. Open the cue JSON; inspect `reason`/`name` and `byFile`. Remove or quiet every effect that repeats
   without a visual reason.
2. Listen on the actual mix, not the individual files. Two `-6` dB whooshes plus an impact may be
   louder than a `-14 LUFS` master suggests.
3. Replace generic hits with AI/foley or a synth tuning only where the picture needs it.
4. Keep a backup of the auto sheet; hand-edit copies rather than overwriting the generated file.
5. Add/keep `loudnessTarget`, then verify integrated loudness and true peak after muxing.

### 4.1 Visual accents with sound

`suggestAmvAccents()` (also exposed by `includeTimeline` on the planner) builds a non-overlapping
timeline: base preset (`smoothFlow` by default) in chunks of at most 0.9 s, plus an accent per cut.
`accentPreset` defaults to `flashImpact`; `accentPresets` cycles a list, e.g.
`["flashImpact","monoImpact","invertImpact"]`.

- `flashImpact` may lead the cut by 20 ms: pair it with a short cut impact/whoosh.
- `monoImpact` and `invertImpact` start exactly on the cut: pair the threshold/negative frame with a
  transient that is equally hard (impact, braam, reverse-whoosh into drop).
- Frames whose active preset is `monoImpact`/`invertImpact` are excluded from look-QA by design
  (`effectExempt`); do not use that as a way to hide normal frames.
- Accent window clamps to 0.04–0.6 s. Use `accentWindow:0.08–0.12` for flashes; shorter accents
  reduce the chance of covering the next cut.

## 5. Hand-authored cue sheets and layer recipes

### 5.1 Gain and timing starting points

These are starting points relative to one another, before `loudnessTarget` and the base music:

| layer | typical gain | timing | notes |
|---|---:|---|---|
| hero impact / metal hit | -2..-6 dB | transient on the cut | one hero impact per moment; `@impact` is very short |
| sub weight | -6..-10 dB | within 5 ms of the main transient | keep centred; avoid two sub sources at the same moment |
| whoosh | -6..-10 dB | lead the cut by 50–120 ms depending on `syncAt` | pan slightly toward the motion |
| riser / reverse whoosh | -8..-12 dB | end at the cut/drop | trim the last 0.4–0.8 s for tight transitions |
| tail/shimmer | -12..-18 dB | after the transient | `@glass`, `@bell`, synth sparkle, AI magic-sparkle |
| texture (swish/snap) | -14..-20 dB | off-beats | keep out of every beat or it becomes a click track |
| foley / AI detail | -4..-10 dB | at the action | often 1–2 cues total, not a wall of effects |

### 5.2 Composites that work

- **Anime cut (beat + strong low):** `@impact` or `@synth:impact-sub` on the cut; `@whoosh-heavy`
  leading in; optional `@synth:sub-drop` only if the track lacks sub. Avoid adding another >1 s boom.
- **Sword swing / slash:** `@blade` or `@synth:slash` + AI `sword-swing` for air and metal texture;
  add `@thud` or `@synth:impact-sub` at contact (not the swing). Keep the whoosh layer early, the
  contact transient exact.
- **Riser into drop:** `@cymbal-rise` or `@synth:riser` ending at the boundary; `@synth:impact-sub` or
  AI `impact-boom` at the boundary; a short `@synth:reverse-whoosh` can add suck before the downbeat.
- **Glass break:** AI `glass-shatter` on the hit; `@glass` at low gain for a high shimmer tail; `@thud`
  for body if the break needs weight. Do not call `@glass` a break by itself.
- **Fast whoosh transition:** `@whoosh-fast` or AI `fast-whoosh`; add `@whoosh-soft` only for a longer
  travel. Pan from -0.3 to +0.3 across the travel if the edit supports it.
- **Beat texture:** `@snap` or `@synth:snap` on accents, `@swish` every 4th beat, `@punch` for a dry
  body; keep gains low and avoid every beat.
- **Magic / reveal:** `@synth:sparkle` + `@bell` or AI `magic-sparkle`; `@glass` for airy tail. Use
  fewer events than you think; sparkle becomes noise quickly.
- **Impact frame sequence:** `flashImpact` + `@impact` + maybe `@whoosh-fast`; `monoImpact` + `@impact`/
  `@synth:braam`; `invertImpact` + `@synth:reverse-whoosh` or `@glitch`. Keep one visual accent and one
  dominant audio transient per cut.
- **Foley scene:** AI `boot-stomp` (or custom prompt) on footsteps; do not put a whoosh on every step.
  Use an external ambience layer if needed; the bundled bank has no roomtone/ambience.

### 5.3 Layering rules

1. **One event = one dominant transient.** Add body, air, tail or sub, but do not stack three hero
   impacts at the same timestamp.
2. **Separate by time and frequency.** If two sources have the same low thud, use one or high-pass the
   other in pre-processing; do not rely on gain alone.
3. **Use different roles, not duplicates.** A realistic AI hit + synth sub + sampled metal tick is
   richer than three near-identical whooshes.
4. **Keep the base intelligible.** Duck the base only under big hits (`duckDb:-3..-6`, attack 10–30 ms,
   release 80–250 ms), not under every swish.
5. **Pitch with purpose.** `pitch` is resampling: it changes duration; for a tuned sub/braam use synth
   `key`; for a slightly different whoosh use ±1–3 semitones and re-check the sync point.
6. **Fade edges.** 2–8 ms in/out prevents clicks; long tails can use 80–200 ms. Avoid a long fade-in on
   an impact's first transient.
7. **Leave headroom.** The mixer sums without `amix` normalisation. A limiter at 0.95 and optional
   loudnorm are safety nets, not a licence to stack full-scale layers.
8. **Vary the family.** Repeats should draw from several variants/seeds and small pitch/level changes,
   while staying in one timbre family. Do not play the identical file at the identical gain on every
   cut; do not switch from realistic foley to arcade synth unless the edit's language supports it.

### 5.4 Sound anatomy cheat sheet

Use this when designing a synth recipe, writing an AI prompt, or judging which layer is missing:

| sound | recipe |
|---|---|
| impact hit | a fast click of noise above roughly 1–2 kHz (2–10 ms); a pitched body gliding from about 100–180 Hz down toward 45–70 Hz; a low 30–60 Hz weight descending over 200–400 ms; and a dark reverb tail on the body only (keep low end dry) |
| whoosh | swept filtered noise (pink rather than white for a gentler tone), with optional low body, a tonal pitch element and a soft landing; roughly a quarter to half a second on rapid cuts, about 0.8 s as the usual length, up to 1.2 s for a weighty rise |
| riser | opening filter over noise, a rising tone and speeding modulation; shape with exponentials and place its endpoint on the edit point |
| sub drop | a sine sweeping 64 down to 38 Hz; add even/third harmonic content so phones reproduce it |
| braam | layered saw oscillators detuned around the base note, a low-pass that opens, and a low sub underneath |

Aim for the audible onset/peak to coincide with the edit. A whoosh may peak up to roughly 150 ms on
either side of that point; flashes and threshold frames are single-frame events; a riser should
finish just before (0–20 ms). Leading the picture sounds better than arriving two frames late. Treat
these as design targets, then inspect the waveform because a long source tail can move the RMS peak.

### 5.5 Hand-authored JSON example

```json
{
  "schema": "openmotion.sfx-cues.v1",
  "duration": 4.0,
  "loudnessTarget": -14,
  "cues": [
    { "t": 0.70, "file": "@whoosh-heavy", "gainDb": -8, "fadeInMs": 10, "fadeOutMs": 120, "pan": -0.15, "name": "lead-in" },
    { "t": 0.86, "file": "@impact", "gainDb": -5, "duckDb": -4, "duration": 0.2, "name": "cut-hit" },
    { "t": 0.86, "file": "@synth:impact-sub?key=50&seed=2", "gainDb": -9, "duckDb": -3, "duration": 0.35, "name": "sub-weight" },
    { "t": 1.76, "file": "@cymbal-rise", "gainDb": -10, "trimStart": 1.32, "duration": 0.58, "fadeInMs": 30, "fadeOutMs": 100, "name": "riser" }
  ]
}
```

This example assumes the cut is at 0.86 s and the impact's `syncAt` is 0; if you move a cue, recompute
the start from its `syncAt`. Use each AI file's `<file>.wav.json` sidecar to get `syncAt`.

## 6. Realistic AI SFX mode (Stable Audio 3 Small-SFX)

### 6.1 Check and setup

- Call `openmotion_pro_generate_sfx({action:"status"})` first. `available:true` and `modelsReady:true`
  means the backend and weights are installed. No weights are bundled.
- First-time install is documented in `assets/effects/pro/help/sfx-ai.md`: official
  `stable-audio-3` repository → `optimized/tflite` → `install.bat --download sm-sfx` (Windows) or
  `./install.sh --download sm-sfx`; set `OPENMOTION_SA3_HOME` to the checkout.
- The TFLite CPU path runs on Windows x64, Linux and macOS. It is CPU-only; the RTX GPU is not used by
  this route. The `sm-sfx` bundle is roughly 1.2 GB in the Hugging Face cache.
- If status is unavailable, do not fabricate paths or outputs. Use the CC0 bank/synth, or tell the user
  what to install and ask whether you should wait.

### 6.2 Actions

| action | call | result |
|---|---|---|
| `examples` | `{action:"examples"}` | six prompt templates, suggested seeds/durations, setup, licence |
| `status` | `{action:"status"}` | backend paths, `modelsReady`, licence; no model load |
| `generate` | `{action:"generate", prompt, out | outDir, ...}` | one WAV or seed variants; 48 kHz stereo with sidecar |
| `pack` | `{action:"pack", outDir, exampleNames?, variants?, duration?}` | generated pack from examples + `sa3-pack.json` |

Common parameters: `prompt` (required for generate), `duration` 0.75–120 s (default 4 s requested),
`seed` 0–2147483647 (default 1), `steps` 1–50 (default 8), `cfg` 0.1–10 (default 1), `negativePrompt`,
`threads` 1–128, `timeoutMs`, `variants` 1–8 (requires `outDir`), `trim` (default true), `peak`
0.1–0.99 (default 0.89), `force`.

Output: 48 kHz stereo 16-bit PCM WAV; default trim removes leading/trailing silence at -45 dB with
fades; peak normalisation; `<file>.wav.json` records prompt, negative prompt, seed, duration, source
duration, format, peak, RMS, `syncAt`, backend/repo and licence. Existing outputs are cached unless
`force:true`. Names are deterministic from prompt signature/seed.

### 6.3 Prompting

Use one concise English sentence (or two) covering:

1. **Material/action** — "heavy broadsword swing", "glass window shattering", "leather boot on wet concrete".
2. **Perspective** — "close microphone", "distant", "outdoor".
3. **Tail/room** — "dry", "short airy tail", "quick natural decay", "open hall reverb".
4. **Format constraint** — "single one-shot, no music, no speech, no vocals".
5. Optional mood/reference — "cinematic anime sound effect", "foley".

Good tested prompts are in `examples` and `assets/effects/pro/help/sfx-ai.md`. If the
prompt is ignored:

- try `cfg:2–3` with `negativePrompt:"music, speech, vocals, looping rhythm, distortion"` (slower: cond+uncond);
- generate `variants:2–4`; seeds are your friend;
- change the material/room words rather than adding more adjectives;
- avoid asking for exact sync or timing; trim and sync by `syncAt` afterwards.

### 6.4 Duration, steps, cfg and selection

- Post-trained checkpoints are distilled for **8 steps**; going above 8 generally does not help.
- `cfg` >1 improves prompt adherence at the cost of extra passes; start at 1 for speed, try 2–3 and a
  negative prompt if the wrong material appears.
- For SFX, request 2–5 s, then trim. Our 3 s examples produced 0.86–2.24 s of actual sound; 0.75 s is
  the minimum accepted. Very short requests can be incoherent; use 2–5 s and trim rather than 0.8 s
  when the sound needs a real tail.
- `trim:false` keeps the full requested length and still normalises/fades; useful for ambience and for
  measuring exact duration. The model may leave silence; trim is default for a reason.
- Performance on the tested Windows CPU path: first 2 s generation ~16.5 s including model load; after
  warmup, 3 s clips ~5.3–5.7 s (8 steps, 8 threads; ~0.54× realtime). Longer duration/cfg take longer.
  TFLite is CPU-only; do not promise GPU speed from this integration.

### 6.5 Using AI clips in a mix

1. Generate into the project's `sfx-ai/` folder with `out`/`outDir`; keep the sidecar.
2. Read `duration`, `syncAt`, `peak` from the result/sidecar.
3. Add the file path to the cue sheet; align with `t = T - syncAt*duration` for hero hits.
4. For the demo of this workflow, six AI SFX are mixed in `H:\PROJECTS\_research\sfx-ai\demo\` and the
   same files render through `openmotion-pro --sfx` (QA 8/8 on the 1.5 s hq2 test).

Licence: Small-SFX weights are under the **Stability AI Community License**, not CC0. Code is MIT;
weights are not bundled. Commercial use requires Stability registration and is limited to under USD 1M
revenue unless an enterprise licence is obtained. Outputs are yours subject to the licence; if you
distribute a pack, include the required notice ("This Stability AI Model is licensed under the Stability
AI Community License, Copyright © Stability AI Ltd. All Rights Reserved. Powered by Stability AI") and
do not add generated clips to the CC0 bank without a separate review. The tool's status/metadata and
the demo pack's `NOTICE.txt` carry this notice.

Limits of this integration: **Small-SFX only**. Medium is not wired (heavier, CUDA/FlashAttention or
slower TFLite CPU); Large is API-only. Human listening is still required; peak/RMS/syncAt are only
technical checks. Model output is stochastic even with a fixed seed across versions/backends.

## 7. Retiming, impact frames and other modes

- **Keep soundtrack continuity.** When cutting picture, keep the reference/source music and retime it to
  the new cut; place SFX on the new cut times, not the old ones. The original timeline audio is the
  default base for `--sfx`, not a replacement.
- **True slow motion:** use the RIFE `timebase:"source"` velocity timeline and layer designers such as
  `reverse-whoosh`/`riser` leading into the slow-mo or impact landing. `--motion-blur` is a temporal
  frame blend; `--flow-blur`/`--flow-taps` are RSMB-style pool integration. They do not generate or
  resample audio themselves. Do not call a speed ramp a Twixtor stretch unless the source-time stretch
  is actually used.
- **Impact frames:** `flashImpact` (flash, may lead by 20 ms), `invertImpact` (negative flash on the
  cut), `monoImpact` (black/white threshold). Pair each with a matching transient; do not stack all
  three on one cut. QA records effect frames as exempt; still review them visually.
- **Echo/trail** (`trail`, `trail-gain`, `trail-shift`) is a visual history effect, not an audio echo.
  Do not promise audio reverberation from it; add/reverb an audio asset externally or in the source.
- **QA knobs:** `sfxStems`/`--sfx-stems` for stems; `cadence` for temporal frame audit (not audio);
  `inspect_run` returns `qa`, `qaCadence`, `sfx`. SFX do not change look QA, but a failed mix/mux does
  block delivery.

## 8. Mix, master and stems

- **Base + SFX:** `openmotion-pro --sfx cues.json` keeps the base audio for analysis/RIFE and mixes the
  cues over it. If the input has no audio and there is no `--audio`, cues mix over silence.
- **Loudness:** `loudnessTarget` runs up to -31..-8 LUFS with true peak -1.5 dB protection (auto planner
  defaults to -14). Use -14 for typical online delivery, -16/-18 if the platform/other material demands
  headroom; do not blindly push a quiet cinematic mix to -8. If no target is set, no loudnorm runs.
- **Limiter:** the cue mixer has a soft limiter at 0.95 before optional loudnorm. It is safety, not a
  substitute for sensible layer gains.
- **Ducking:** only the base is attenuated by `duckDb` cues; the SFX layer stays at its own gain. This is
  useful under a music bed; for a dialogue-led clip use low-cue counts and gentle depths (-2..-4 dB).
- **Stems:** `--sfx-stems` / `sfxStems:true` (Pro) or `--stem-dir` (mixer CLI) writes `sfx-stems/sfx-only.wav`
  and `sfx-stems/base-ducked.wav`; stems are not loudnormed. Use them to rebalance or to hand off a mix.
- **Clipping check:** if the platform re-encodes audio, leave at least 1 dB true-peak headroom; check
  `ffmpeg -i mix.wav -filter_complex ebur128=peak=true -f null -` or `manifest.sfx`/stems. Use 48 kHz stereo
  WAV for generated assets; the mixer handles the standard conversion.
- **Phone / mono check:** a sub drop alone can vanish on a phone speaker. Prefer `@synth:sub-drop` or
  `impact-sub` (harmonics) over a pure sine, and test the mix folded to mono.

## 9. Sourcing, licensing and adding assets

### 9.1 Existing sources

- **CC0 bank (15):** provenance is in `assets/effects/pro/sfx/CREDITS.md`; manifest is the catalogue.
  CC0 does not mean every future downloaded sound is CC0; only these entries are cleared.
- **Synth (16):** original procedural synthesis; no third-party samples; still governed by the project's
  own licence and any obligations attached to the repository.
- **Stable Audio 3 outputs:** generated by a model whose weights are under the Stability AI Community
  License; see §6.5. Keep sidecars and notices; do not reclassify as CC0.
- **External:** verify the actual licence on the file/source, prefer CC0 or explicit commercial rights,
  keep attribution/provenance, and avoid copyrighted music/voice clips. This playbook is not legal advice.

### 9.2 Adding a new bank sound

1. Put the file in `assets/effects/pro/sfx/` with a clear filename and provenance/licence in `sfx/CREDITS.md`.
2. Add an entry to `sfx/manifest.json` with `file`, `category`, `duration`, `syncAt`, `bpmRange`, `energy`,
   `tags` and `description`; measure `syncAt` from the waveform, not by guess.
3. Add the key to `SFX_LIBRARY` in `pro-sfx.mjs` (or follow the existing key naming) so cue resolution finds it.
4. Check `findSfxLibrary`/`listSfxLibrary` and a real cue mix; run the `pro-sfx` tests. Do not overwrite
   an existing key silently; version or add a new key.

## 10. QA and troubleshooting

### 10.1 Pre-delivery checklist

- [ ] The base soundtrack/reference audio is preserved unless the user asked to replace it.
- [ ] Every cue's `file` resolves; no unknown `@key`/recipe; JSON validation passes.
- [ ] Hero transients land on their cuts (use `syncAt`; re-check after trim/pitch).
- [ ] No duplicate low impacts or whooshes in the same 100–200 ms unless intentionally layered.
- [ ] Integrated loudness is in the requested range; true peak is below -1 dBFS.
- [ ] Listen on headphones and a phone/mono; check dialogue/music clarity under SFX.
- [ ] Stems were requested when a remix is likely; `manifest.sfx`/`sfx-stems` exist.
- [ ] AI files have sidecars, `syncAt` was measured, licence notice kept, and they are not in the CC0 bank.
- [ ] A render with the cues was inspected, not just the standalone mix.

### 10.2 Symptom → cause → fix

| symptom | likely cause | fix |
|---|---|---|
| No SFX at all | wrong cue path, `t` >= duration, `gainDb:-60`, all cues trimmed to silence, base-only mix | validate with `readSfxCues`; check `t`/`duration`; verify cue file paths relative to JSON; inspect `manifest.sfx` and stems |
| Mix is clipped/distorted | too many -0..-6 dB layers; loudness target too hot | lower layer gains 3–6 dB, remove duplicate lows, use `-14` or no target, check true peak |
| Transient sounds late/early | `syncAt` ignored, or trim/pitch changed the window | align with `T - syncAt * duration`; for trimmed/pitched files, audition or re-measure peak; use AI sidecar `syncAt` |
| Muddy low end | stacked impacts/sub drops, no high-pass on secondary lows | one sub source; one impact; high-pass/trim external layers; keep sub centred; lower `whoosh-heavy` |
| Every beat sounds the same | planner uses repetitive swish/punch; too many generated cues | edit/trim the planner sheet, raise spacing, replace every 4th swish with a rest, vary variants |
| AI backend unavailable | `OPENMOTION_SA3_HOME` unset or venv/script missing | run `openmotion_pro_generate_sfx({action:"status"})`; install official TFLite and set the env var; use bank/synth meanwhile |
| AI generation slow/fails | first run downloading weights; cfg>1; timeout; missing FFmpeg | first run can take ~16 s; keep cfg 1 for speed; increase timeout; set `HYPERFRAMES_FFMPEG_PATH`; inspect returned stderr tail |
| AI clip is short/empty after trim | model put the event early or generated near-silence | raise `duration` (4–5 s), try a variant/seed, disable trim for full length, change prompt, cfg 2–3 |
| AI output is not the requested material | prompt too vague or cfg too low | specify material, action, perspective, tail; add no music/no speech; try cfg 2–3 + negative prompt; audition variants |
| Licence concern | assumed all audio is CC0 | check source: bank CC0, synth original, AI Community License, external per-file; keep NOTICE and sidecars |
| Generated pack too large | many variants/wavs | keep 2–4 variants, trim, delete rejects, store only sidecar for kept files |

### 10.3 Quick commands

```powershell
# auto cue sheet from a clip (audio timeline optional)
node assets/effects/pro/pro-amv.mjs cues --video clip.mp4 --audio-timeline audio.json `
  --intensity 0.7 --palette mixed --out sfx-cues.json

# mix only / stems, optionally master
node assets/effects/pro/pro-sfx.mjs --cues sfx-cues.json --out mix.wav `
  --duration 30 --loudness -14 --stem-dir stems

# synth a recipe or pack
node assets/effects/pro/pro-sfx-synth.mjs --recipe impact-sub --out hit.wav --key 46
node assets/effects/pro/pro-sfx-synth.mjs --pack sfx-synth

# realistic AI SFX (backend configured)
node assets/effects/pro/pro-sfx-ai.mjs --status
node assets/effects/pro/pro-sfx-ai.mjs --prompt "A heavy leather boot on wet concrete, close, dry, single one-shot, no music" `
  --out sfx-ai/boot.wav --duration 3 --seed 16
node assets/effects/pro/pro-sfx-ai.mjs --pack-examples sfx-ai/pack --variants 1 --duration 3
```

MCP equivalents: `openmotion_pro_plan_amv_sfx`, `openmotion_pro_synth_sfx`,
`openmotion_pro_generate_sfx`, `openmotion_pro_render_clip` (with `sfx`, `sfxStems`),
`openmotion_pro_inspect_run`; read help through `openmotion_pro_help` or the
`openmotion://pro/help/<slug>` resources.

## 11. Tool map

| layer | file | purpose |
|---|---|---|
| Cue mixing / stems | `assets/effects/pro/pro-sfx.mjs` | parse/validate cues, mix base + SFX, loudnorm, ducking, stems |
| Procedural synthesis | `assets/effects/pro/pro-sfx-synth.mjs` | 16 original recipes, WAV/pack output, `@synth:` resolver |
| AI SFX | `assets/effects/pro/pro-sfx-ai.mjs` | Stable Audio 3 Small-SFX TFLite bridge, trim/normalise, metadata, pack |
| Auto AMV cues / accents | `assets/effects/pro/pro-amv.mjs` | cue planner from cuts/beats/onsets/sections, visual accent timeline |
| Render integration | `assets/effects/pro/openmotion-pro.mjs` | `--sfx`, `--sfx-stems`, mux with video, manifest |
| Local MCP | `assets/effects/pro/pro-mcp.mjs` | 13 tools, `openmotion_pro_*`; version 1.8.0 |
| Help | `assets/effects/pro/help/` | canonical schemas, examples, current trade-offs |
