# Hyperframes Composition Brief: Football Tenable (iOS)

## Objective
Create a short launch-style brag video for the Football Tenable iPhone app.

## Output
- Composition directory: `brag-output-2026-12-11-111304/composition/`
- Rendered video: `brag-output-2026-12-11-111304/brag.mp4`
- Format: landscape — 1920x1080
- Duration: 23s

## Source Material
- Project root: `/Users/joeharrison/source/guess-the-career`
- Primary files read: `ios/README.md`, `ios/project.yml`, `ios/Sources/Views/{BoardView,LobbyView,DiscoveryBanner,SweepBanner,Fonts,Glass}.swift`, the live `/api/tenable/rounds` index
- Product name: Football Tenable
- Tagline / strongest claim: *"Everyone sees and hears each other."* — and the gold banner, **NEW PLAYER DISCOVERED**
- Key UI to recreate: the ten-rung board — violet until named, green with the player's name and appearance count once it is
- Copy that must appear verbatim:
  - "Leeds United and Newcastle United players (most appearances)"
  - "Everyone sees and hears each other."
  - "NEW PLAYER DISCOVERED"
  - "Nobody had ever recorded them."

## Creative Direction
- Tone preset: app-store
- Creative direction: matchday-graphics app promo with pub-shout energy
- Interpretation: clean, dark-and-green, confident. Energy comes from chips flying and rungs flipping on the beat — never from pulling a line away before it can be read.
- Angle: not a football quiz app, *a room*. Four faces, one video call, and a board that fills as people shout.
- Hook: ten empty violet rungs cascading into the stack with **NAME TEN.** beside them.
- Outro / punchline: **FOOTBALL TENABLE** — "Ten names. Four mates. One phone." / ON IPHONE
- Avoid: generic SaaS language, abstract filler, stadium-crowd cliché, any real account name or room code

## Visual Identity
- Background: `#0a0c10` · question band `#191c23`
- Named rung: `#4ade80` → `#16a34a` · unnamed rung: `#8b5cf6` → `#6d28d9` · discovery gold `#fac738`
- Text: `#ffffff`, secondary white 52–68%
- Display font: Russo One (bundled, the app's one custom face) — board, numbers, wordmark only
- Body font: system (San Francisco), as in the app
- Visual references: the ten-rung tapering stack, the dark question band, initials discs with a green speaking ring, the gold discovery banner

## Layout law
The phone shows the real app and is **device texture** (`data-layout-ignore`). Every moment the viewer must actually read is magnified into the left copy column at ≥28px: the round title, the green name callouts, the gold banner, the numbers. Nothing load-bearing is left at phone scale.

## Storyboard
`brag-plan.md` is the creative contract. Scene summary (final timings):
1. Name ten — 0–4.0s — ten rungs cascade in; NAME TEN.; the real round title
2. The room — 4.0–7.2s — four player cards arrive; "Everyone sees and hears each other."
3. The board fills — 7.2–13.4s — chip → rung flips green → magnified callout, twice, with one near miss between
4. New player discovered — 13.4–16.6s — the gold banner, then the rung it was hiding turns green
5. Breadth — 16.6–20.0s — 3,850 ROUNDS / 22 WAYS TO ASK over three real round titles
6. Wordmark — 20.0–23.0s — FOOTBALL TENABLE / Ten names. Four mates. One phone. / ON IPHONE

## Audio
- Audio role: upbeat rhythmic bed with motion-matched accents
- Audio arc: fade in → ticks under the rung cascade → cards → whoosh/chime per guess → duck for the gold sting → drive through the title cascade → one logo hit → fade out
- Music: `happy-beats-business-moves-vol-9-by-ende-dot-app.mp3` (114.84 BPM)
- Music treatment: volume automation lane on the `<audio>` element — in over 0.5s, 0.85 steady, ducked to 0.5 across 13.72–15.8 for the discovery sting, out over the last 0.9s
- Music cue guidance: bundled preset read. Beat grid 1.07 + n×0.526. Locks used: 1.07 (cascade + headline), 6.34 (speaking-ring swell), 13.70 (gold drop), 20.02 (logo hit).
- Audio-reactive treatment: subtle — the two background blooms breathe on a slow sine, standing in for the bed's pulse. No waveform bars.
- Audio-coupled moments: rung cascade (ticks) · card arrivals (tile) · guess chip (whoosh) → rung flip (correct chime) · near miss (dull tick) · discovery (bong sting) · title rows (tile) · wordmark (hit)
- SFX selection guidance: chosen after the animation existed, matched to motion, nothing on every frame
- Exact SFX: `tick.ogg`, `tile.ogg`, `whoosh.ogg` (rollover2), `correct.ogg`, `discovery.ogg` (bong_001), `hit.ogg`
- Audio files: copied into `composition/assets/music/` and `composition/assets/sfx/`

## Hyperframes Instructions
Single-file composition, one paused GSAP timeline at `window.__timelines["brag"]`, six `.clip` sections, 31 timed audio elements. `npx hyperframes check` is the gate: layout 0, motion 0, contrast 20/20 WCAG AA, craft 0, audio 0.
