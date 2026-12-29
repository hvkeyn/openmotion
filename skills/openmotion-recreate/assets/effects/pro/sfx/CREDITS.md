# OpenMotion Pro bundled SFX bank (CC0 1.0, public domain)

All files are CC0; attribution is optional but recorded here.

| Key | File | Category | Source / original credit |
|---|---|---|---|
| `@whoosh-heavy` | whoosh-heavy.wav | whoosh | dave.des — https://freesound.org/people/dave.des/sounds/127197/ (via pixel2motion CC0 library) |
| `@whoosh-fast` | whoosh-fast.wav | whoosh | qubodup — https://freesound.org/people/qubodup/sounds/60007/ (via pixel2motion CC0 library) |
| `@swish` | swish.wav | whoosh | qubodup — https://freesound.org/people/qubodup/sounds/60009/ (via pixel2motion CC0 library) |
| `@cymbal-rise` | cymbal-rise.wav | riser | loganzsound — https://freesound.org/people/loganzsound/sounds/774635/ (via pixel2motion) |
| `@glass` | glass.wav | shimmer | Signature Sounds CC0 pack (via pixel2motion) |
| `@bell` | bell.wav | shimmer | Kenney Impact Sounds (CC0) via pixel2motion |
| `@glitch` | glitch.wav | glitch | OwlishMedia (via pixel2motion) |
| `@impact` | impact_metal_heavy_000.ogg | impact | Kenney Impact Sounds (CC0) https://kenney.nl/assets/impact-sounds via https://github.com/Boyquotes/kenney-impact-sounds-for-godot |
| `@whoosh-soft` | whoosh-soft.wav | whoosh | Sclolex — https://freesound.org/people/Sclolex/sounds/179779/ (via pixel2motion) |
| `@punch` | punch.wav | impact | newagesoup — https://freesound.org/people/newagesoup/sounds/348242/ (via pixel2motion) |
| `@thud` | thud.wav | impact | Kenney Impact Sounds (CC0) via pixel2motion |
| `@snap` | snap.wav | percussion | OwlishMedia (via pixel2motion) |
| `@blade` | blade.wav | fx | Kenney (via pixel2motion) |
| `@shutter` | shutter.wav | fx | roachpowder — https://freesound.org/people/roachpowder/sounds/170229/ (via pixel2motion) |
| `@drop` | drop.wav | fx | quatricise — https://freesound.org/people/quatricise/sounds/789793/ (via pixel2motion) |

Library sources:
- pixel2motion audio library (CC0): https://github.com/nolangz/pixel2motion/tree/main/assets/sounds/sfx · credits: https://github.com/nolangz/pixel2motion/blob/main/assets/sounds/CREDITS.md
- Kenney Impact Sounds (CC0): https://kenney.nl/assets/impact-sounds

Use `file: "@whoosh-fast"` (etc.) in SFX cue JSON to reference this bank. Paths are resolved by `pro-sfx.mjs`; no network access is needed.

`manifest.json` stores per-key category, duration, energy, tags and recommended
music tempo range (bpmRange); `listSfxLibrary()` / `findSfxLibrary({ category, bpm,
maxDuration, tag, query })` expose it for agents and presets.
