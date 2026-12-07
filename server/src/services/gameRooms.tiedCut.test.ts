import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Level with the bottom of the board is on it.
//
// A ranked board's tenth place is a NUMBER. Where a dozen players are level
// on two goals, which of them the freeze put tenth was decided by
// `ORDER BY value DESC, f.name ASC` — alphabetical order, in a game nobody is
// playing alphabetically. So the slots at the cut go to whoever names them,
// and there are still only as many as the board froze.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'tied-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const rooms = await import('./gameRooms.ts')

function gunner(name: string, goals: number): void {
  const id = (sqlite
    .prepare(
      `INSERT INTO footballers (name, surname, wikipedia_url, nationality)
       VALUES (?, ?, ?, 'England') RETURNING id`,
    )
    .get(
      name, name.split(' ').at(-1),
      `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}_t`,
    ) as { id: number }).id
  sqlite
    .prepare(
      `INSERT INTO career_statistics
         (footballer_id, club, division, league, season, league_apps, league_goals,
          total_apps, total_goals)
       VALUES (?, 'Arsenal', 'Premier League', 'Premier League', '2010-11', 30, ?, 30, ?)`,
    )
    .run(id, goals, goals)
}

// Eight on their own, then five level on two, then two below them. The board
// cuts through the middle of the five: ranks 9 and 10 are theirs, 11 to 13
// are the same number and off it.
for (const [i, name] of [
  'Star One', 'Star Two', 'Star Three', 'Star Four',
  'Star Five', 'Star Six', 'Star Seven', 'Star Eight',
].entries()) gunner(name, 100 - i * 10)
for (const name of ['Aaron Alpha', 'Brian Bravo', 'Colin Charlie', 'Derek Delta', 'Eddie Echo']) {
  gunner(name, 2)
}
for (const name of ['Frank Foxtrot', 'Gary Golf']) gunner(name, 1)

const roundId = (sqlite
  .prepare(
    `INSERT INTO tenable_rounds (category, type, params, metric, title, answer_count)
     VALUES ('football', 'club', ?, 'goals', 'Arsenal players (most goals)', 15)
     RETURNING id`,
  )
  .get(JSON.stringify({ club: 'Arsenal' })) as { id: number }).id

let n = 0
function round() {
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get(`tied-${++n}@example.com`) as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const host = rooms.participantsOf(room.id)[0]
  const inst = rooms.freezeRound(room.id, roundId)
  rooms.startRound(room.id, inst.id)
  return { host, inst }
}

function row(instanceId: number, name: string) {
  return sqlite
    .prepare('SELECT rank, on_board, found_at_ms FROM game_round_answers WHERE instance_id = ? AND name = ?')
    .get(instanceId, name) as { rank: number; on_board: number; found_at_ms: number | null }
}

test('the board freezes the tie where the alphabet left it', () => {
  const { inst } = round()
  assert.equal(row(inst.id, 'Aaron Alpha').rank, 9)
  assert.equal(row(inst.id, 'Brian Bravo').rank, 10)
  assert.equal(row(inst.id, 'Colin Charlie').on_board, 0)
})

test('a guess level with the last slot takes it', () => {
  const { host, inst } = round()
  const r = rooms.submitGuess(inst.id, host, 'g1', 'Charlie')
  assert.equal(r.verdict, 'hit')
  assert.equal(r.rank, 10)
  assert.equal(r.name, 'Colin Charlie')
})

test('the man the alphabet put tenth moves to the tail', () => {
  const { host, inst } = round()
  rooms.submitGuess(inst.id, host, 'g1', 'Charlie')
  const up = row(inst.id, 'Colin Charlie')
  assert.equal(up.rank, 10)
  assert.equal(up.on_board, 1)
  const down = row(inst.id, 'Brian Bravo')
  assert.equal(down.rank, 11)
  assert.equal(down.on_board, 0)
  assert.equal(down.found_at_ms, null)
})

// Being pushed off by one of the names you are level with is not a demotion
// to anything: the board still has two slots at two goals, and he is still
// level with them. Which two of the five end up on it is the room's to
// decide, and the count never changes.
test('a man pushed off by the tie is still level with what is left of it', () => {
  const { host, inst } = round()
  rooms.submitGuess(inst.id, host, 'g1', 'Charlie')
  const r = rooms.submitGuess(inst.id, host, 'g2', 'Bravo')
  assert.equal(r.verdict, 'hit')
  assert.equal(r.rank, 9)
  assert.equal(row(inst.id, 'Aaron Alpha').on_board, 0)
})

test('the tie has only the slots the board froze', () => {
  const { host, inst } = round()
  // Two slots at two goals, so two of the three below the line get in.
  assert.equal(rooms.submitGuess(inst.id, host, 'g1', 'Charlie').rank, 10)
  assert.equal(rooms.submitGuess(inst.id, host, 'g2', 'Delta').rank, 9)
  const third = rooms.submitGuess(inst.id, host, 'g3', 'Echo')
  assert.equal(third.verdict, 'near')
})

test('below the tie is still wrong', () => {
  const { host, inst } = round()
  const r = rooms.submitGuess(inst.id, host, 'g1', 'Foxtrot')
  assert.equal(r.verdict, 'near')
})

test('a slot the room has spent a clue on is left where it is', () => {
  const { host, inst } = round()
  rooms.takeHint(inst.id, host, 10)
  const r = rooms.submitGuess(inst.id, host, 'g1', 'Charlie')
  assert.equal(r.rank, 9)
  const clued = row(inst.id, 'Brian Bravo')
  assert.equal(clued.rank, 10)
  assert.equal(clued.on_board, 1)
  assert.equal(row(inst.id, 'Aaron Alpha').on_board, 0)
})

test('a ranking somebody else made is left alone', () => {
  const ballonId = (sqlite
    .prepare("INSERT INTO ballon_dors (year, wikipedia_url) VALUES (1999, 'https://en.wikipedia.org/wiki/1999_Ballon_d_Or') RETURNING id")
    .get() as { id: number }).id
  for (const [i, name] of [
    'Rivaldo Ferreira', 'David Beckham', 'Andriy Shevchenko', 'Gabriel Batistuta',
    'Luis Figo', 'Raul Gonzalez', 'Dennis Bergkamp', 'Roy Keane',
  ].entries()) {
    sqlite
      .prepare("INSERT INTO ballon_dor_players (ballon_dor_id, rank, name, club, points) VALUES (?, ?, ?, 'A Club', ?)")
      .run(ballonId, i + 1, name, 100 - i * 10)
  }
  // Ninth, tenth and eleventh all polled the same. The jury still ranked
  // them, so eleventh stays eleventh.
  for (const [i, name] of ['Ninth Man', 'Tenth Man', 'Eleventh Man'].entries()) {
    sqlite
      .prepare("INSERT INTO ballon_dor_players (ballon_dor_id, rank, name, club, points) VALUES (?, ?, ?, 'A Club', 14)")
      .run(ballonId, i + 9, name)
  }
  const rid = (sqlite
    .prepare(
      `INSERT INTO tenable_rounds (category, type, params, metric, title, answer_count)
       VALUES ('football', 'ballon-dor', ?, 'goals', 'The 1999 Ballon d''Or final ranking', 11)
       RETURNING id`,
    )
    .get(JSON.stringify({ ballonDorId: String(ballonId), year: '1999' })) as { id: number }).id

  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES ('bd@example.com', 'x', 'Host') RETURNING id")
    .get() as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const host = rooms.participantsOf(room.id)[0]
  const inst = rooms.freezeRound(room.id, rid)
  rooms.startRound(room.id, inst.id)

  const r = rooms.submitGuess(inst.id, host, 'g1', 'Eleventh Man')
  assert.equal(r.verdict, 'near')
  assert.equal(r.rank, 11)
})
