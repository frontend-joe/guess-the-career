# Brag Plan: Football Tenable (iOS)

## What is this app?
A live multiplayer party game for iPhone: up to four friends on a video call race to name the ten players behind a hidden board — *"Leeds United and Newcastle United players (most appearances)"* — and the rungs flip green as they shout.

## The angle
Not "a football quiz app" — **a room**. The web game is solitaire; this one is four faces, one video call, and everybody shouting over each other at a board that fills in real time. The brag leans on three true, specific things:
1. **The board** — ten stacked rungs, violet until named, green with an appearance count when somebody gets there. It is the whole identity in one image.
2. **The room** — *"Everyone sees and hears each other."* The app's own line. Hosting needs an account; joining needs a code and a name. Your mates are in within seconds.
3. **The gold moment** — **NEW PLAYER DISCOVERED**. Name somebody nobody has ever named and the game stops to say so. A quiz that knows when it has been taught something is a quiz worth beating.

Matchday-graphics gloss over pub-shout energy. It should look like a Sky Sports promo for a game you'd actually play on a Friday night.

## Hook (first 2-3 seconds)
Near-black. Ten **empty violet rungs** cascade into the stack bottom-to-top in under a second and the question band lands beneath them: *"Leeds United and Newcastle United players (most appearances)"*. Overline, small caps, above the stack: **NAME TEN.** No logo yet — the board IS the logo, and ten blank rungs with a hard question under them is a dare.

## Key moments (the middle)
- **The room arrives.** Four player cards slide along the bottom — initials discs, first names only, one ringed green as it speaks. Caption, the app's own words: *"Everyone sees and hears each other."*
- **The board fills.** Guess chips fly up from the input: a green hit lands and rung 1 flips **GARY SPEED · 597**; a second takes rung 2, **DAVID BATTY · 487**. One amber near-miss wobbles and does not stick. This is the product doing its thing and it is the centrepiece.
- **The gold banner.** **NEW PLAYER DISCOVERED** drops over the board with *"Nobody had ever recorded them."* — the one emotional peak, and the one chime that gets to be clean.
- **The breadth.** `3,850 ROUNDS · 22 WAYS TO ASK` over a fast cascade of real round titles from the live server.

## Outro / punchline
Wordmark **FOOTBALL TENABLE** with TENABLE lit green, kicker beneath: *"Ten names. Four mates. One phone."* Logo hit on a strong beat.

## User flow worth showing
entry → key action → result, recreated faithfully:
1. **Entry:** host opens a room, three friends join with a code and a name; the four cards appear and the call is live.
2. **Key action:** a round is up, somebody shouts, a guess chip fires at the board.
3. **Result:** the rung flips green with the player's name and their appearance count — and once, gloriously, the gold discovery banner.

## Tone
- Preset: app-store
- Creative direction: matchday-graphics app promo with pub-shout energy — the board fills as the room shouts
- Interpretation: clean, confident, dark-and-green; energy comes from chips flying and rungs flipping on the beat, never from yanking a line away before it can be read. Every rung label holds long enough to actually read a name.

## Format: landscape — 1920x1080
## Duration: 23s (as built — the reading floors in `hyperframes check` bought each line its hold)

## Visual identity (from the project)
- Background: `#0A0C10` (BoardStyle.background), question band `#191C23`
- Accent (named rung): `#4ADE80` → `#16A34A` vertical gradient (green-400 → green-600)
- Unnamed rung: `#8B5CF6` → `#6D28D9` (violet-500 → violet-700)
- Discovery gold: `#FAC738` on ink `#1F1705`; sweep cyan `#59DBF2`
- Text: `#FFFFFF`, secondary white @ 45–70%
- Display font: Russo One (the one bundled face — the board and nothing else)
- Body font: system (San Francisco), rendered here as a clean grotesque
- Strongest visual element: the ten-rung stack on near-black, violet flipping to green with a number badge

## Share copy (draft)
Football Tenable is on iPhone: four mates, one video call, ten names behind a board — and a gold banner when you name somebody nobody has ever named. ⚽

## Audio direction
- Role: upbeat rhythmic bed, clean and confident (matchday-promo), with the one chime that matters kept clean
- Music: `happy-beats-business-moves-vol-9-by-ende-dot-app.mp3` (114.84 BPM)
- Music treatment: start at 0, quick fade-in, steady confident level, duck ~2–3 dB under the discovery sting, fade out over the last ~0.8s
- Music cue guidance: preset cue file read. As built the locks are **1.07s** (rung cascade + headline), **6.34s** (the speaking ring swells), **13.70s** (the gold drops) and **20.02s** (logo hit). The first green flip moved to the beat at **8.44s** when the scenes lengthened to clear their reading floors. Beat grid ~0.526s apart from 1.07s; snap sequential TEXT to every other beat (~1.05s) and hold the full set after; accents (chips, glows) may use the full grid. Target a beat near **20.02s** for the final logo hit.
- Audio-reactive treatment: subtle — bass/RMS makes the green rung glow and the board's presence breathe; no waveform bars.
- SFX posture: moderate, motion-matched, premium restraint — soft tick per rung as the empty stack cascades, a light whoosh per guess chip, one satisfying chime per green flip, one gold sting for the discovery, one clean logo hit at the end.
- Audio-coupled moments: the rung cascade (ticks on the grid), chip → flip (whoosh then chime), the discovery banner (sting), the title cascade (light whooshes), the wordmark (logo hit).
- Restraint rule: no stadium-crowd cliché, no whistle, no SFX on every frame. The discovery sting is the peak and must not be crowded by a chime in the same beat.

## Privacy note
Every player name on screen is invented (`JOE`, `SAM`, `PRIYA`, `DANNY`). No real account names, emails, room codes or push tokens appear anywhere in this video. Round titles and footballer names are public football data from the live rounds list.

## Storyboard

### Scene 1 — Name ten — 4.0s
Near-black `#0A0C10`. Overline **NAME TEN** in small caps settles top-centre. Ten empty violet rungs cascade in bottom-to-top (~90ms apart) landing on the first beat, each a wide capsule with its rank number in Russo One. The question band slides up beneath: *"Leeds United and Newcastle United players (most appearances)"*. Hold the question ~1.4s — it is a sentence and must be read.
Sequential/interaction: yes — 10 rungs arrive one by one over ~0.9s, fast enough to read as a cascade, then the whole stack holds
Audio intent: arrival, a dare being set down
Audio-coupled idea: soft tick per rung on the beat grid; a short riser resolving as the question band lands
Music: upbeat bed fades in
Transition mood: smooth → Scene 2

### Scene 2 — The room — 3.2s
The board eases up and back a touch. Four player cards slide in along the bottom one at a time: initials discs (`J`, `S`, `P`, `D`) over first names JOE · SAM · PRIYA · DANNY; the third takes a green speaking ring and pulses. Caption lands above them: *"Everyone sees and hears each other."*
Sequential/interaction: yes — 4 cards arrive on every other beat (~1.05s apart is too slow for four, so: two pairs, ~0.53s apart within a pair), then the caption holds ~1.2s
Audio intent: people turning up; warmth under the gloss
Audio-coupled idea: light card-place per tile, one soft pop as the speaking ring lights
Music: steady bed
Transition mood: slide → Scene 3

### Scene 3 — The board fills — 6.2s
The centrepiece. The guess bar sits under the board. A green chip **SAM · Gary Speed** fires up from it and rung 1 flips green: **GARY SPEED** with a `597` badge, glow blooming on the strong cue at ~6.34s. A second chip **YOU · Batty** → rung 2 flips **DAVID BATTY · 487**. An amber chip **YOU · Shearer** wobbles and fades — a near miss that does not stick. Each flipped name holds ≥0.9s.
Sequential/interaction: yes — three chip→board events, spaced ~1.6s so each name is readable; the amber one is deliberately the quick one
Audio intent: anticipation then payoff, twice, with one miss for texture
Audio-coupled idea: whoosh per chip, clean chime per green flip, a dull non-event tick for the amber miss
Music: steady bed, ducks a touch under each chime
Transition mood: clean → Scene 4

### Scene 4 — New player discovered — 3.2s
The gold banner drops over the board: **NEW PLAYER DISCOVERED**, and beneath it, smaller: *"Nobody had ever recorded them."* The board dims behind it; a gold rim-light sweeps once. Rung 7 flips green behind the banner as it lifts away.
Sequential/interaction: none — one drop, one hold, one lift
Audio intent: the peak. Rare, earned, slightly ceremonial
Audio-coupled idea: one gold sting on the drop; music ducks ~2–3 dB under it and comes back as the banner lifts
Music: bed ducks, then returns full
Transition mood: smooth wipe → Scene 5

### Scene 5 — Breadth — 3.4s
Heading slams: **3,850 ROUNDS · 22 WAYS TO ASK**. Beneath, four real round titles cascade in as thin glass rows: *Celtic's record signings* · *Biggest Serie A transfers, 1999/00* · *Osasuna's foreign players* · *Fulham and Manchester United players*. They arrive fast and the full set holds ~0.9s so the shape of the list reads even if every word does not.
Sequential/interaction: yes — 4 rows on the beat grid (~0.53s), full set held at the end
Audio intent: momentum, "there is a lot of this"
Audio-coupled idea: light whoosh per row
Music: fullest section of the bed
Transition mood: smooth wipe → Scene 6

### Scene 6 — Wordmark — 3.0s
Black. **FOOTBALL TENABLE** slams centre in Russo One, TENABLE green with a glow. Kicker beneath: *"Ten names. Four mates. One phone."* A small line under it: **On iPhone.**
Sequential/interaction: none — one slam, then the kicker
Audio intent: confident full stop
Audio-coupled idea: one clean logo hit on the beat near 20.02s
Music: bed fades out over the last ~0.8s
Transition mood: end

**Music mood for this video:** upbeat
**Audio summary:** A confident 114.84 BPM bed carries a rung cascade into two satisfying green flips, ducks for one gold discovery sting that is the emotional peak, drives through a title cascade, and fades under a single clean logo hit.


## Built deviations from this plan
- **23s, not 20.5s.** `hyperframes check` enforces a reading floor of ~0.5s + 0.3s a word. Three subs and the closing lines were under it, so the scenes were lengthened rather than the copy rushed. Still inside the 15–25s law.
- **Two green flips, not three.** Chips have to clear their own reading floor, so three chips fit in scene 3 where four did not: one hit, one near miss, one hit.
- **Magnified callouts.** Text inside the phone is below the 28px type floor, so it is marked as device texture and every load-bearing line is repeated at readable size in the copy column. Nothing a viewer must read is left at phone scale.
- **Player cards moved out of the phone** into the copy column for scene 2, at a size that can actually be read; a small faces strip stays on the device for fidelity.
