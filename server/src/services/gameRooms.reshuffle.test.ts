import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// When a player the database had never heard of is scraped mid-round, two
// separate questions get asked about them, and for a while they were one:
//
//   1. Do they belong on this round's board?  — decides whether the scrape is
//      KEPT, because Tenable only learns people who were on the board of the
//      round that asked.
//   2. Can the live board be rewritten to include them? — decides whether the
//      guess SCORES, and may be no for reasons that say nothing about the
//      player.
//
// Answering 2 and treating it as 1 deletes real footballers out of the
// database and blacklists their names. İlkay Gündoğan went that way: sixth on
// Germany's Premier League goals, with the board's sixth slot empty, but
// adding him pushed the already-found tenth off the bottom — so the board
// refused, correctly, and he was deleted for it.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'reshuffle-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()

const rooms = await import('./gameRooms.ts')
const { norm } = await import('./nameMatch.ts')

// Spaced out so a new arrival can be dropped cleanly between two of them.
const GOALS = [100, 90, 80, 70, 60, 50, 40, 30, 20, 10]

function striker(name: string, goals: number): number {
  const id = (sqlite
    .prepare(
      `INSERT INTO footballers (name, surname, wikipedia_url, nationality)
       VALUES (?, ?, ?, 'England') RETURNING id`,
    )
    .get(name, name.split(' ').at(-1), `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}`) as { id: number }).id
  sqlite
    .prepare(
      `INSERT INTO career_statistics
         (footballer_id, club, division, league, season, league_apps, league_goals)
       VALUES (?, 'Testville', 'Premier League', 'Premier League', '2020-21', 30, ?)`,
    )
    .run(id, goals)
  return id
}

const ids = GOALS.map((g, i) => striker(`Tenth Man ${i + 1}`, g))

const roundId = (sqlite
  .prepare(
    `INSERT INTO tenable_rounds (category, type, params, metric, title, answer_count)
     VALUES ('football', 'club', ?, 'goals', 'Testville players (most goals)', 10) RETURNING id`,
  )
  .get(JSON.stringify({ club: 'Testville' })) as { id: number }).id

test('a correction goes on the board even though it pushes a find off the bottom', () => {
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get('reshuffle-host@example.com') as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const host = rooms.participantsOf(room.id)[0]
  const inst = rooms.freezeRound(room.id, roundId)
  rooms.startRound(room.id, inst.id)

  // Nine of the ten found, the sixth slot left open — the shape of the board
  // in the screenshot this came from.
  ids.forEach((_, i) => {
    if (i === 5) return
    assert.equal(rooms.submitGuess(inst.id, host, `g${i}`, `Tenth Man ${i + 1}`).verdict, 'hit')
  })

  // The database catches up: a real player, better than the sixth-placed one,
  // who was missing when the round was frozen. He is sixth now, which pushes
  // the tenth — already found, already on screen — off the bottom.
  const latecomer = striker('Late Arrival', 55)

  const outcome = rooms.reshuffleForPlayer(inst.id, latecomer, norm('Late Arrival'))

  assert.equal(outcome.belongs, true)
  assert.equal(outcome.placed?.rank, 6)

  const board = rooms.roomState(rooms.roomByCode(room.code)!).round!.board
  assert.deepEqual(
    board.revealed.map((r) => r.name),
    // Sixth is filled, everybody below has shifted down one, and the old
    // tenth is off the bottom. This is a collaborative board, not a
    // scoreboard: being right beats protecting a tenth place.
    ['Tenth Man 1', 'Tenth Man 2', 'Tenth Man 3', 'Tenth Man 4', 'Tenth Man 5',
     'Late Arrival', 'Tenth Man 7', 'Tenth Man 8', 'Tenth Man 9'],
  )

  // Nothing is taken off the people who were right. The pushed-off player's
  // guess is still a hit in the feed and in the recording.
  assert.equal(board.guesses.find((g) => g.raw === 'Tenth Man 10')!.verdict, 'hit')

  // And the slot that opened at the bottom is one more for the room to fill,
  // so the round is not over.
  assert.equal(board.ended, null)
})

test('a player below the board is still an answer to the round', () => {
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get('reshuffle-host-2@example.com') as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const inst = rooms.freezeRound(room.id, roundId)
  rooms.startRound(room.id, inst.id)

  // One goal: real, qualifies for the round, nowhere near the top ten. The
  // board does not move for him and he scores nothing — but he IS an answer
  // to the question that was asked, which is what decides whether the scrape
  // that found him is kept.
  //
  // Judging that by `belongs` alone is how the game kept losing Neven
  // Subotić: 232 Bundesliga appearances against a board that cut at 235, so
  // eleventh, so deleted, so red, every single time he was shouted.
  const nobody = striker('Barely There', 1)
  const outcome = rooms.reshuffleForPlayer(inst.id, nobody, norm('Barely There'))

  assert.equal(outcome.belongs, false, 'nothing on the board moves for him')
  assert.equal(outcome.placed, null)
  assert.equal(outcome.inRound, true, 'but he is an answer, so the scrape is worth keeping')
})

// Somebody outside the frozen fifty is not an answer to anything, and that is
// the only case the discard rule is actually for.
test('a player the round never derived at all is nobody', () => {
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get('reshuffle-host-nobody@example.com') as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const inst = rooms.freezeRound(room.id, roundId)
  rooms.startRound(room.id, inst.id)

  // A striker at a different club entirely: no row ties him to Testville.
  const elsewhere = (sqlite
    .prepare(
      `INSERT INTO footballers (name, surname, wikipedia_url, nationality)
       VALUES ('Other Club', 'Club', 'https://en.wikipedia.org/wiki/Other_Club', 'England') RETURNING id`,
    )
    .get() as { id: number }).id

  const outcome = rooms.reshuffleForPlayer(inst.id, elsewhere, norm('Other Club'))
  assert.equal(outcome.belongs, false)
  assert.equal(outcome.inRound, false)
})

// Everyone who was right goes green, not only whoever's spelling happened to
// fire the correction. "Dejan stefanovic" and "Stefanovic" are two raws with
// two raw_norms, and correcting the one that fired left the other in red
// beside it — in the feed and in the recording, for good.
test('a correction vindicates every spelling of the name, not just its own', () => {
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get('reshuffle-host-vindicate@example.com') as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const host = rooms.participantsOf(room.id)[0]
  const inst = rooms.freezeRound(room.id, roundId)
  rooms.startRound(room.id, inst.id)

  // Said in full and said by surname, before the database has heard of him.
  assert.equal(rooms.submitGuess(inst.id, host, 'v1', 'Vindicated Hero').verdict, 'miss')
  assert.equal(rooms.submitGuess(inst.id, host, 'v2', 'Hero').verdict, 'miss')

  const late = striker('Vindicated Hero', 55)
  // Earlier tests leave other 55-goal strikers in this database, so which slot
  // he lands in is incidental. That he lands at all is the precondition.
  assert.ok(rooms.reshuffleForPlayer(inst.id, late, norm('Vindicated Hero')).placed)

  const guesses = rooms.roomState(rooms.roomByCode(room.code)!).round!.board.guesses
  assert.equal(guesses.find((g) => g.raw === 'Vindicated Hero')!.verdict, 'hit')
  assert.equal(guesses.find((g) => g.raw === 'Hero')!.verdict, 'hit', 'the surname was right too')
})

// A clue is about a player, not about a row of the pyramid. Importing Pablo
// Armero pushed the Colombia Serie A board down a slot below him, and the
// clues already taken stayed on the slots they were taken on — so the clue on
// 9 described the man who had just moved to 10, and taking the clue on 10
// produced the same man a second time.
test('clues follow their player when the board is rewritten under them', () => {
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get('reshuffle-host-3@example.com') as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const host = rooms.participantsOf(room.id)[0]
  const inst = rooms.freezeRound(room.id, roundId)
  rooms.startRound(room.id, inst.id)

  // The ninth man, clued while he is still the ninth man.
  const ninth = rooms.takeHint(inst.id, host, 9)
  assert.equal(ninth.replayed, false)

  // A latecomer lands above him, so he is the tenth man now.
  rooms.reshuffleForPlayer(inst.id, striker('Late Comer', 55), norm('Late Comer'))

  const hints = rooms.roomState(rooms.roomByCode(room.code)!).round!.board.hints
  assert.equal(hints.length, 1)
  assert.equal(hints[0].rank, 10, 'his clue moved down with him')
  assert.deepEqual(hints[0].clue, ninth.clue)

  // The ninth slot belongs to somebody else now, and nobody has paid for a
  // clue on him — so asking is a new clue, not a replay of the old one.
  // (These fixtures all carry the same bare clue, so it is the replayed flag
  // and the ranks below, not the clue's contents, that say which man it is.)
  assert.equal(rooms.takeHint(inst.id, host, 9).replayed, false)

  const after = rooms.roomState(rooms.roomByCode(room.code)!).round!.board.hints
  assert.deepEqual(after.map((h) => h.rank), [9, 10])
})

// Whoever gets pushed off the bottom takes their clue with them, rather than
// leaving it on a slot that is now somebody else's.
test('a clue on a player pushed off the board goes with them', () => {
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get('reshuffle-host-4@example.com') as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const host = rooms.participantsOf(room.id)[0]
  const inst = rooms.freezeRound(room.id, roundId)
  rooms.startRound(room.id, inst.id)

  rooms.takeHint(inst.id, host, 10)
  rooms.reshuffleForPlayer(inst.id, striker('Queue Jumper', 55), norm('Queue Jumper'))

  assert.deepEqual(rooms.roomState(rooms.roomByCode(room.code)!).round!.board.hints, [])
})

// The rarest thing that happens in a round used to look exactly like any
// other correct answer: somebody names a player nobody had ever recorded, the
// game quietly learns them, and the board just fills in.
test('a name the database had never heard of is marked as a discovery', () => {
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get('reshuffle-host-trophy@example.com') as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const host = rooms.participantsOf(room.id)[0]
  const inst = rooms.freezeRound(room.id, roundId)
  rooms.startRound(room.id, inst.id)

  assert.equal(rooms.submitGuess(inst.id, host, 'd1', 'Brand New Face').verdict, 'miss')
  assert.equal(
    rooms.roomState(rooms.roomByCode(room.code)!).round!.board.discovery,
    null,
    'nothing found yet',
  )

  const found = striker('Brand New Face', 55)
  rooms.reshuffleForPlayer(inst.id, found, norm('Brand New Face'), true)

  const discovery = rooms.roomState(rooms.roomByCode(room.code)!).round!.board.discovery
  assert.equal(discovery?.name, 'Brand New Face')
  assert.equal(discovery?.byParticipantId, host.id, 'whoever said it gets the trophy')
})

// A board corrected from data the game already held is housekeeping, and
// drawing a trophy for it would make the real thing worth nothing.
test('a correction from data we already had is not a discovery', () => {
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get('reshuffle-host-nottrophy@example.com') as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const inst = rooms.freezeRound(room.id, roundId)
  rooms.startRound(room.id, inst.id)

  const known = striker('Already Known', 55)
  rooms.reshuffleForPlayer(inst.id, known, norm('Already Known'))

  assert.equal(rooms.roomState(rooms.roomByCode(room.code)!).round!.board.discovery, null)
})

// A near miss the round learned after it froze.
//
// Samuel Iling-Junior: 66 Serie A appearances, thirteenth on "Serie A
// players, surnames starting I", and the chip came back RED — because his row
// was created by that very guess, two minutes after the board froze, so the
// frozen fifty had never heard of him. Red says nobody of that name plays
// football. Orange says you were close, and he was.
test('a player learned mid-round turns the chip orange, not red', () => {
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get('reshuffle-host-near@example.com') as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const host = rooms.participantsOf(room.id)[0]
  const inst = rooms.freezeRound(room.id, roundId)
  rooms.startRound(room.id, inst.id)

  // Shouted before the database knows him: a miss, because at this instant he
  // genuinely is not an answer to anything.
  const first = rooms.submitGuess(inst.id, host, 'n1', 'Samuel Iling-Junior')
  assert.equal(first.verdict, 'miss')

  // The lookup lands. He has fewer goals than the tenth man, so the board
  // must not move for him.
  const learned = striker('Samuel Iling-Junior', 5)
  const outcome = rooms.reshuffleForPlayer(inst.id, learned, norm('Samuel Iling-Junior'), true)
  assert.equal(outcome.belongs, false)
  assert.equal(outcome.placed, null)
  // Below the board, wherever the shared fixture's other arrivals have left
  // him — the rank is the tail's to decide, and the point is that he has one.
  const rank = outcome.neared!.rank
  assert.ok(rank > 10, `expected a tail rank, got ${rank}`)

  const board = rooms.roomState(rooms.roomByCode(room.code)!).round!.board
  // The feed goes back and corrects itself, in the same frame as the answer
  // the player supplied.
  const chip = board.guesses.find((g) => g.raw === 'Samuel Iling-Junior')!
  assert.equal(chip.verdict, 'near')
  assert.equal(chip.matchedRank, rank)
  // And the ten slots have not moved an inch for a man who did not make them.
  assert.deepEqual(
    board.revealed.map((r) => r.name),
    [],
  )
})

test('the frozen board is untouched above a late near miss', () => {
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get('reshuffle-host-near-2@example.com') as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const host = rooms.participantsOf(room.id)[0]
  const inst = rooms.freezeRound(room.id, roundId)
  rooms.startRound(room.id, inst.id)

  assert.equal(rooms.submitGuess(inst.id, host, 'b1', 'Tenth Man 1').verdict, 'hit')
  const learned = striker('Late Nobody', 3)
  rooms.reshuffleForPlayer(inst.id, learned, norm('Late Nobody'), true)

  const ranks = sqlite
    .prepare('SELECT rank, name FROM game_round_answers WHERE instance_id = ? AND on_board = 1 ORDER BY rank')
    .all(inst.id) as { rank: number; name: string }[]
  assert.equal(ranks.length, 10)
  assert.deepEqual(ranks[0], { rank: 1, name: 'Tenth Man 1' })
  assert.deepEqual(ranks[9].rank, 10)

  // Named afterwards, he is a near miss outright — no lookup, no correction,
  // just the tail answering as the tail does.
  const again = rooms.submitGuess(inst.id, host, 'b2', 'Late Nobody')
  assert.equal(again.verdict, 'near')
})

// ── Telling the room somebody lost their row ────────────────────────────────
//
// The board is ten rows, so an arrival always displaces the tenth. When the
// room had already FOUND that tenth, a green row they earned turns back into
// an empty slot — the one correction in the game that takes something away
// rather than adding to it, and until now it happened in silence.
//
// Each of these builds its OWN club and round. The tests above share one,
// and every latecomer they add stays in it, so a board asserted on by rank
// drifts as the file grows.

let bumpSeq = 0
function bumpBoard() {
  bumpSeq += 1
  const club = `Bumpville${bumpSeq}`
  const players = GOALS.map((g, i) => {
    const name = `${club} Man ${i + 1}`
    const id = (sqlite
      .prepare(
        `INSERT INTO footballers (name, surname, wikipedia_url, nationality)
         VALUES (?, ?, ?, 'England') RETURNING id`,
      )
      .get(name, name.split(' ').at(-1), `https://en.wikipedia.org/wiki/${club}_${i}`) as { id: number }).id
    sqlite
      .prepare(
        `INSERT INTO career_statistics
           (footballer_id, club, division, league, season, league_apps, league_goals)
         VALUES (?, ?, 'Premier League', 'Premier League', '2020-21', 30, ?)`,
      )
      .run(id, club, g)
    return name
  })
  const round = (sqlite
    .prepare(
      `INSERT INTO tenable_rounds (category, type, params, metric, title, answer_count)
       VALUES ('football', 'club', ?, 'goals', ?, 10) RETURNING id`,
    )
    .get(JSON.stringify({ club }), `${club} players (most goals)`) as { id: number }).id
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get(`bump${bumpSeq}@example.com`) as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const host = rooms.participantsOf(room.id)[0]
  const inst = rooms.freezeRound(room.id, round)
  rooms.startRound(room.id, inst.id)

  /** A player of this club who was missing when the round was frozen. */
  const latecomer = (name: string, goals: number) => {
    const id = (sqlite
      .prepare(
        `INSERT INTO footballers (name, surname, wikipedia_url, nationality)
         VALUES (?, ?, ?, 'England') RETURNING id`,
      )
      .get(name, name.split(' ').at(-1), `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}`) as { id: number }).id
    sqlite
      .prepare(
        `INSERT INTO career_statistics
           (footballer_id, club, division, league, season, league_apps, league_goals)
         VALUES (?, ?, 'Premier League', 'Premier League', '2020-21', 30, ?)`,
      )
      .run(id, club, goals)
    return id
  }
  return { host, inst, players, latecomer }
}

/** Catches what the service would have pushed, and puts the hook back. */
function listening(body: (heard: { bumped: string[]; arrival: string; by: number | null }[]) => void) {
  const heard: { bumped: string[]; arrival: string; by: number | null }[] = []
  rooms.onPlayerBumped((_roomId, bumped, arrival, by) => heard.push({ bumped, arrival, by }))
  try {
    body(heard)
  } finally {
    rooms.onPlayerBumped(() => {})
  }
}

test('the room is told who lost their row, and who took it', () => {
  const { host, inst, players, latecomer } = bumpBoard()
  // Nine of the ten, with the sixth left open so the round stays live — and
  // the TENTH found, because that is the row about to disappear.
  players.forEach((name, i) => {
    if (i === 5) return
    assert.equal(rooms.submitGuess(inst.id, host, `b${i}`, name).verdict, 'hit')
  })

  // Shouted BEFORE the database had him, which is how this always happens:
  // the name goes down as a miss, the scrape catches up, and the board is
  // rewritten behind it. It is also what makes the shouter the actor.
  assert.equal(rooms.submitGuess(inst.id, host, 'b-late', 'Bumper One').verdict, 'miss')

  listening((heard) => {
    const id = latecomer('Bumper One', 55)
    const outcome = rooms.reshuffleForPlayer(inst.id, id, norm('Bumper One'))

    assert.equal(outcome.placed?.rank, 6)
    assert.deepEqual(outcome.bumped, [players[9]])
    assert.equal(heard.length, 1)
    assert.deepEqual(heard[0].bumped, [players[9]])
    // The arrival is the explanation, so it travels with the name.
    assert.equal(heard[0].arrival, 'Bumper One')
    // And whoever said it, so their own phone can be left out of the fan-out.
    assert.equal(heard[0].by, host.id)
  })
})

// Nothing visible happened: an unfound tenth was a blank slot before and is a
// blank slot after. Announcing it would hand the room a frozen answer it
// never earned, for an event nobody could see.
test('an unfound name leaving the board is not announced', () => {
  const { host, inst, players, latecomer } = bumpBoard()
  // Everybody but the tenth, so the row that goes is one nobody ever saw.
  players.forEach((name, i) => {
    if (i === 9) return
    assert.equal(rooms.submitGuess(inst.id, host, `c${i}`, name).verdict, 'hit')
  })

  listening((heard) => {
    const id = latecomer('Bumper Two', 55)
    const outcome = rooms.reshuffleForPlayer(inst.id, id, norm('Bumper Two'))

    assert.equal(outcome.placed?.rank, 6)
    assert.deepEqual(outcome.bumped, [])
    assert.equal(heard.length, 0)
  })
})

// An arrival who does not make the board costs nobody their row. There is no
// empty slot for him to fill either: the ten rows are the top ten, so an
// unfound tenth is still occupying rank ten, and a worse player is eleventh.
test('an arrival below the board bumps nobody', () => {
  const { host, inst, players, latecomer } = bumpBoard()
  players.forEach((name, i) => {
    if (i === 5) return
    assert.equal(rooms.submitGuess(inst.id, host, `d${i}`, name).verdict, 'hit')
  })

  listening((heard) => {
    const id = latecomer('Bumper Three', 5)
    const outcome = rooms.reshuffleForPlayer(inst.id, id, norm('Bumper Three'))

    assert.equal(outcome.belongs, false)
    assert.equal(outcome.inRound, true)
    assert.equal(heard.length, 0)
  })
})

// A guess is about a player too, and for the same reason. Importing one name
// pushes everyone below him down a slot, and a guess records WHICH ANSWER it
// was by the rank that answer was in — so every near miss already made ended
// up describing the man who moved into its place. The history screen reads
// those ranks back to say who nearly had what, and credited them to the
// wrong names on camera.
test('a near miss follows its own player when the board is rewritten under it', () => {
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get('reshuffle-host-near-rank@example.com') as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const host = rooms.participantsOf(room.id)[0]

  // Frozen with a man in the pool and nowhere near the board.
  striker('Just Outside', 5)
  const inst = rooms.freezeRound(room.id, roundId)
  rooms.startRound(room.id, inst.id)

  const near = rooms.submitGuess(inst.id, host, 'n1', 'Just Outside')
  assert.equal(near.verdict, 'near')
  const saidAt = near.rank
  assert.ok(saidAt != null)

  // A latecomer good enough to land near the top, so everyone below him —
  // the whole board and the whole tail — moves down one.
  rooms.reshuffleForPlayer(inst.id, striker('Barged In', 95), norm('Barged In'))

  const nowAt = (sqlite
    .prepare('SELECT rank FROM game_round_answers WHERE instance_id = ? AND name = ?')
    .get(inst.id, 'Just Outside') as { rank: number }).rank
  assert.equal(nowAt, saidAt + 1, 'he has indeed been pushed down a slot')

  // The stored rank, which is what the history screen reads to say who
  // nearly had what.
  const stored = (sqlite
    .prepare('SELECT matched_rank AS rank FROM game_guesses WHERE instance_id = ? AND client_guess_id = ?')
    .get(inst.id, 'n1') as { rank: number }).rank
  assert.equal(stored, nowAt)

  // And the fold, which is what the live feed and the recording draw from.
  // The two have to agree: the chip reads its rank back as "12th (4 goals)"
  // and opens the card of whoever is in that slot.
  const guesses = rooms.roomState(rooms.roomByCode(room.code)!).round!.board.guesses
  assert.equal(guesses.find((g) => g.raw === 'Just Outside')!.matchedRank, nowAt)
})
