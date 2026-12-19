import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Clues on a board that has no ranks.
//
// A ranked board's clue is simple: row N is answer N, so the row the host
// pressed is the player the clue is about. An unordered board — "name any ten
// of this squad" — has neither half of that. Its rows fill from the top in
// the order people are named, and its answers are a frozen pool that can be
// seventy-nine deep, so the Nth row is not the Nth answer and never was.
//
// Treating them as one number gave the whole board a single clue: every press
// resolved to the same player, found his clue already taken, and returned
// nothing. Nine of the ten buttons did literally nothing.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'unordered-clue-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const rooms = await import('./gameRooms.ts')

function gunner(name: string, nationality: string, apps: number): void {
  const id = (sqlite
    .prepare(
      `INSERT INTO footballers (name, surname, wikipedia_url, nationality)
       VALUES (?, ?, ?, ?) RETURNING id`,
    )
    .get(
      name, name.split(' ').at(-1),
      `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}_n`, nationality,
    ) as { id: number }).id
  sqlite
    .prepare(
      `INSERT INTO career_statistics
         (footballer_id, club, division, league, season, league_apps, league_goals,
          total_apps, total_goals)
       VALUES (?, 'Arsenal', 'Premier League', 'Premier League', '2010-11', ?, 0, ?, 0)`,
    )
    .run(id, apps, apps)
}

// Three Englishmen, so the rule has something to bite on, and enough other
// countries that the board is a real one.
gunner('Tony Adams', 'England', 500)
gunner('Bukayo Saka', 'England', 200)
gunner('Ashley Cole', 'England', 190)
gunner('Dennis Bergkamp', 'Netherlands', 420)
gunner('Patrick Vieira', 'France', 400)
// A second Cole, from somewhere else: a surname sweep must take him AND
// stop at one Englishman.
gunner('Carlo Cole', 'Italy', 150)
for (const [i, nation] of [
  'Spain', 'Germany', 'Brazil', 'Sweden', 'Denmark', 'Nigeria', 'Cameroon',
  'Chile', 'Ireland', 'Switzerland', 'Belgium', 'Japan', 'Greece', 'Iceland',
  'Australia', 'Ghana', 'Norway', 'Portugal', 'Wales', 'Scotland', 'Croatia',
  'Serbia', 'Ukraine', 'Egypt',
].entries()) {
  gunner(`Player ${nation}`, nation, 140 - i)
}

const roundId = (sqlite
  .prepare(
    `INSERT INTO tenable_rounds (category, type, params, metric, title, answer_count)
     VALUES ('football', 'club-nationalities', ?, 'apps', 'Arsenal players (10 different nationalities)', 30)
     RETURNING id`,
  )
  .get(JSON.stringify({ club: 'Arsenal' })) as { id: number }).id

let n = 0
function round() {
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get(`unordered-clue-${++n}@example.com`) as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const host = rooms.participantsOf(room.id)[0]
  const inst = rooms.freezeRound(room.id, roundId)
  rooms.startRound(room.id, inst.id)
  return { host, inst, room }
}

/** The clues on the board right now, as every screen in the room sees them. */
function hints(instanceId: number): { rank: number; clue: string | null }[] {
  const room = sqlite
    .prepare('SELECT * FROM game_rooms WHERE id = (SELECT room_id FROM game_round_instances WHERE id = ?)')
    .get(instanceId) as Parameters<typeof rooms.roomState>[0]
  const state = rooms.roomState(room)
  return (state.round?.board.hints ?? []).map((h) => ({
    rank: h.rank,
    clue: h.clue ? String(Object.values(h.clue)[0]) : null,
  }))
}

test('every row gives a clue of its own, not the same one ten times', () => {
  const { host, inst } = round()

  const first = rooms.takeHint(inst.id, host, 7)
  const second = rooms.takeHint(inst.id, host, 3)
  const third = rooms.takeHint(inst.id, host, 9)

  // Three presses, three clues — and three different players behind them.
  assert.equal(new Set([first.rank, second.rank, third.rank]).size, 3)
  assert.deepEqual(
    [first, second, third].map((h) => h.replayed),
    [false, false, false],
  )
  const said = [first, second, third].map((h) => Object.values(h.clue ?? {})[0])
  assert.equal(new Set(said).size, 3, `three clues said ${JSON.stringify(said)}`)
})

test('the clues fill from the bottom, where the finds will not reach them', () => {
  const { host, inst } = round()

  // Finds take rows 1, 2, 3… so a clue put anywhere near the top is painted
  // over by the next correct answer. Clues start at the last row instead.
  assert.equal(rooms.takeHint(inst.id, host, 1).rank, 10)
  assert.equal(rooms.takeHint(inst.id, host, 1).rank, 9)
  assert.equal(rooms.takeHint(inst.id, host, 1).rank, 8)
})

test('a clue stays put when the board fills underneath it', () => {
  const { host, inst } = round()
  rooms.takeHint(inst.id, host, 4)

  rooms.submitGuess(inst.id, host, 'g1', 'Tony Adams')
  rooms.submitGuess(inst.id, host, 'g2', 'Dennis Bergkamp')

  // Two rows taken at the top; the clue is still on the last row, still
  // readable, which is the whole point of putting it there.
  assert.deepEqual(hints(inst.id).map((h) => h.rank), [10])
})

test('a country the board has spent is not worth a clue', () => {
  const { host, inst } = round()

  // Tony Adams takes England, so the two Englishmen left in the pool are not
  // answers any more — a clue reading "England" would be handing the room a
  // name it is about to be told is wrong.
  rooms.submitGuess(inst.id, host, 'g1', 'Tony Adams')
  const clue = rooms.takeHint(inst.id, host, 6)
  assert.notEqual(Object.values(clue.clue ?? {})[0], 'England')
})

test('a ranked board still clues the row it was asked about', () => {
  // The other half of the change: nothing moves on a board where the row IS
  // the answer. Ranked rounds have always worked and must go on working.
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES ('ranked@example.com', 'x', 'Host') RETURNING id")
    .get() as { id: number }
  const ranked = (sqlite
    .prepare(
      `INSERT INTO tenable_rounds (category, type, params, metric, title, answer_count)
       VALUES ('football', 'club', ?, 'apps', 'Arsenal players (most appearances)', 30)
       RETURNING id`,
    )
    .get(JSON.stringify({ club: 'Arsenal' })) as { id: number }).id
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Ranked')
  const host = rooms.participantsOf(room.id)[0]
  const inst = rooms.freezeRound(room.id, ranked)
  rooms.startRound(room.id, inst.id)

  assert.equal(rooms.takeHint(inst.id, host, 4).rank, 4)
  assert.equal(rooms.takeHint(inst.id, host, 9).rank, 9)
  // And asking twice is still a replay rather than a second clue.
  assert.equal(rooms.takeHint(inst.id, host, 4).replayed, true)
})

test('revealing more of a clue describes the man it was about', () => {
  const { host, inst } = round()
  const clue = rooms.takeHint(inst.id, host, 4)
  // Whoever the board chose. Row 10, pool rank 1: the two numbers are
  // different, which is the whole point.
  assert.equal(clue.rank, 10)
  assert.equal(Object.values(clue.clue ?? {})[0], 'England')

  // Tony Adams is the only Englishman the clue can be about, so his initials
  // are the test of whether the reveal followed the player or the row.
  const letters = rooms.takeInitials(inst.id, host, clue.rank)
  assert.equal(letters.initials, 'TA')
})

test('a clue still reveals after the player it describes is named', () => {
  const { host, inst } = round()
  const clue = rooms.takeHint(inst.id, host, 4)

  // Somebody says him. The clue's row is still blank — finds fill from the
  // top — so the host is still looking at a card with Reveal buttons on it,
  // and they have to do something.
  rooms.submitGuess(inst.id, host, 'g1', 'Tony Adams')
  assert.equal(rooms.takeInitials(inst.id, host, clue.rank).initials, 'TA')
})

test('a revealed fact comes off the right player, not the right row', () => {
  // Only Tony Adams has a position on file, and he is pool rank 1 while his
  // clue sits on row 10. Reading by the row finds the player ranked tenth,
  // whose position is null — and a null reveal is a Reveal button that
  // changes nothing, which is exactly what it looked like on the phone.
  sqlite.prepare("UPDATE footballers SET position = 'Centre-back' WHERE name = 'Tony Adams'").run()
  const { host, inst } = round()

  const clue = rooms.takeHint(inst.id, host, 2)
  assert.ok(clue.hidden.includes('position'), `hidden was ${JSON.stringify(clue.hidden)}`)

  const more = rooms.revealClueField(inst.id, host, clue.rank, 'position')
  assert.equal(more.clue?.position, 'Centre-back')
})
