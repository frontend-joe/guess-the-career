import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Deriving a board is seconds of SQL — 13.8 of them for a club round on
// production — and better-sqlite3 is synchronous, so every one of those
// seconds is the whole server stopped. reshuffleForPlayer ran a derivation on
// every miss that named a player we already knew, which on a club board is
// most of them, so a room shouting Arsenal names at an Arsenal question froze
// solid between guesses.
//
// Cached per round, keyed on a fingerprint of the data rather than on a
// caller remembering to clear it: a board quietly stale is a far worse bug
// than a board slow to arrive.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'boardcache-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()

const rooms = await import('./gameRooms.ts')
const { norm } = await import('./nameMatch.ts')

function striker(name: string, goals: number): number {
  const id = (sqlite
    .prepare(
      `INSERT INTO footballers (name, surname, wikipedia_url, nationality)
       VALUES (?, ?, ?, 'England') RETURNING id`,
    )
    .get(name, name.split(' ').at(-1), `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}`) as {
    id: number
  }).id
  sqlite
    .prepare(
      `INSERT INTO career_statistics
         (footballer_id, club, division, league, season, league_apps, league_goals)
       VALUES (?, 'Cacheton', 'Premier League', 'Premier League', '2020-21', 30, ?)`,
    )
    .run(id, goals)
  return id
}

for (let i = 0; i < 10; i++) striker(`Board Man ${i + 1}`, 100 - i * 10)

const roundId = (sqlite
  .prepare(
    `INSERT INTO tenable_rounds (category, type, params, metric, title, answer_count)
     VALUES ('football', 'club', ?, 'goals', 'Cacheton players (most goals)', 10) RETURNING id`,
  )
  .get(JSON.stringify({ club: 'Cacheton' })) as { id: number }).id

function liveRound(email: string) {
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get(email) as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const inst = rooms.freezeRound(room.id, roundId)
  rooms.startRound(room.id, inst.id)
  return { room, inst }
}

test('a player the data has never held is still turned down, over and over', () => {
  const { inst } = liveRound('cache-1@example.com')
  // A real player at another club: not an answer, and the answer must not
  // drift just because it came from a cache the second time.
  const elsewhere = (sqlite
    .prepare(
      `INSERT INTO footballers (name, surname, wikipedia_url, nationality)
       VALUES ('Other Club Man', 'Man', 'https://en.wikipedia.org/wiki/Other_Club_Man', 'England')
       RETURNING id`,
    )
    .get() as { id: number }).id

  for (let i = 0; i < 3; i++) {
    const out = rooms.reshuffleForPlayer(inst.id, elsewhere, norm('Other Club Man'))
    assert.equal(out.belongs, false, `attempt ${i + 1}`)
    assert.equal(out.inRound, false, `attempt ${i + 1}`)
  }
})

test('a player learned after the board was cached still gets on it', () => {
  // The whole reason the cache is keyed on the data and not on a flag. The
  // round below has already derived its board — the freeze primes the cache —
  // and the game then learns somebody who belongs at the top of it. A cache
  // that needed telling would call this man wrong, which is the bug the
  // caching was never allowed to introduce.
  const { room, inst } = liveRound('cache-2@example.com')
  const host = rooms.participantsOf(room.id)[0]
  assert.equal(rooms.submitGuess(inst.id, host, 'g1', 'Board Man 1').verdict, 'hit')

  const latecomer = striker('Learned Later', 95)
  const out = rooms.reshuffleForPlayer(inst.id, latecomer, norm('Learned Later'), true)
  assert.equal(out.belongs, true)
  assert.equal(out.placed?.rank, 2)
})

test('and one whose statistics change underneath the round', () => {
  // Not a new row: an existing player's career statistics rewritten, which is
  // what a lookup does to somebody already in the database. The fingerprint
  // counts those rows too, so the board is derived again.
  const { inst } = liveRound('cache-3@example.com')
  const quiet = (sqlite
    .prepare(
      `INSERT INTO footballers (name, surname, wikipedia_url, nationality)
       VALUES ('Quiet Man', 'Man', 'https://en.wikipedia.org/wiki/Quiet_Man', 'England')
       RETURNING id`,
    )
    .get() as { id: number }).id
  assert.equal(rooms.reshuffleForPlayer(inst.id, quiet, norm('Quiet Man')).inRound, false)

  sqlite
    .prepare(
      `INSERT INTO career_statistics
         (footballer_id, club, division, league, season, league_apps, league_goals)
       VALUES (?, 'Cacheton', 'Premier League', 'Premier League', '2020-21', 30, 85)`,
    )
    .run(quiet)

  const out = rooms.reshuffleForPlayer(inst.id, quiet, norm('Quiet Man'))
  assert.equal(out.belongs, true)
})
