# Hyperframes Composition Brief: Football Tenable (vertical)

## Objective
A vertical re-cut of the Football Tenable launch brag.

## Output
- Composition directory: `brag-output-2026-12-18-140918/composition/`
- Rendered video: `brag-output-2026-12-18-140918/brag.mp4`
- Format: vertical — 1080x1920
- Duration: 23s

## Source Material
- Project root: /Users/joeharrison/source/guess-the-career
- Read: `ios/Sources/Views` (board, player strip, discovery banner), the live
  rounds endpoint for real round titles and counts
- Product name: Football Tenable
- Strongest claim: "Everyone sees and hears each other."
- Key UI to recreate: the ten-rung board — violet until named, green with an
  appearance badge once named
- Verbatim copy:
  - "Leeds United and Newcastle United players (most appearances)"
  - "Everyone sees and hears each other."
  - "NEW PLAYER DISCOVERED"
  - "Nobody had ever recorded them."
  - "4,478 ROUNDS" / "25 WAYS TO ASK"

## Creative Direction
- Tone preset: app-store
- Creative direction: matchday-graphics app promo with pub-shout energy
- Angle, hook, outro: see `brag-plan.md`
- The vertical-specific rule: **no device mockup and no copy column.** The frame
  is already phone-shaped, so the app fills it and every readable line is read
  off the UI itself at full size. Nothing is magnified and nothing is said
  twice.
- Avoid: generic SaaS language, abstract filler, redesigning the app's look

## Visual Identity
- Background `#0A0C10`, band `#191C23`
- Named rung `#4ADE80` → `#16A34A`; unnamed `#8B5CF6` → `#6D28D9`; gold `#FAC738`
- Display: Russo One (`assets/fonts/russo-400.woff2`); body: system

## Storyboard
`brag-plan.md` is the contract. Six scenes: Name ten (4.0) · The room (3.2) ·
The board fills (6.2) · New player discovered (3.2) · Breadth (3.4) ·
Wordmark (3.0).

## Audio
Carried over unchanged from the landscape cut — same track, same cue sheet,
same beat locks, because the edit's timing did not move.
- Music: `assets/music/happy-beats-business-moves-vol-9-by-ende-dot-app.mp3`
- Treatment: fade in 0.5s, duck ~3dB under the discovery sting (13.5–16.2s),
  fade out over the last 0.9s
- Cue source: the bundled preset beside the track. Locks at 1.07 / 6.34 / 8.44 /
  11.60 / 13.70 / 15.81 / 20.02
- Audio-reactive: subtle — background blooms breathe with the bed
- SFX: tick, tile, whoosh, correct, discovery, hit (already in `assets/sfx/`)

## Hyperframes Instructions
- Single paused GSAP timeline registered as `window.__timelines["brag"]`
- `hyperframes check` is the gate; render locally to `../brag.mp4`
- Keep everything local; no publish step
