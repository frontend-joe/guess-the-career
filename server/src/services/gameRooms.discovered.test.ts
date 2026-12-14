import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The name the database did not have.
//
// A board freezes ten names out of what is already known. Now and then
// somebody shouts a stranger, the lookup goes and finds out who he is, and he
// turns out to belong — Neco Williams, second on the Welsh Nottingham Forest
// round, who did not exist here until he was named. That is the best thing
// that happens in a round, and the review screen read it as an answer like
// any other, because the only place it was ever said was the live feed.
//
// It has to survive a reshuffle, and a round can have several: every rewrite
// deletes the board and writes the pool back out, so a discovery made two
// corrections ago has to be carried across like found_at_ms is.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'discovered-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()

const rooms = await import('./gameRooms.ts')
const { norm } = await import('./nameMatch.ts')

const GOALS = [100, 90, 80, 70, 60, 50, 40, 30, 20, 10]

function striker(name: string, goals: number): number {
  const id = (sqlite
    .prepare(
      `INSERT INTO footballers (name, surname, wikipedia_url, nationality)
       VALUES (?, ?, ?, 'Wales') RETURNING id`,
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

GOALS.forEach((g, i) => striker(`Tenth Man ${i + 1}`, g))

const roundId = (sqlite
  .prepare(
    `INSERT INTO tenable_rounds (category, type, params, metric, title, answer_count)
     VALUES ('football', 'club', ?, 'goals', 'Testville players (most goals)', 10) RETURNING id`,
  )
  .get(JSON.stringify({ club: 'Testville' })) as { id: number }).id

function openRoom(email: string) {
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get(email) as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const inst = rooms.freezeRound(room.id, roundId)
  rooms.startRound(room.id, inst.id)
  return { room, host: rooms.participantsOf(room.id)[0], inst }
}

const answersOf = (instanceId: number) =>
  sqlite
    .prepare('SELECT name, discovered FROM game_round_answers WHERE instance_id = ? ORDER BY rank')
    .all(instanceId) as { name: string; discovered: number }[]

test('a man the lookup had to go and find is marked, and nobody else is', () => {
  const { inst } = openRoom('discovered-1@example.com')
  const stranger = striker('Neco Test', 55)
  rooms.reshuffleForPlayer(inst.id, stranger, norm('Neco Test'), true)

  const rows = answersOf(inst.id)
  assert.deepEqual(
    rows.filter((r) => r.discovered === 1).map((r) => r.name),
    ['Neco Test'],
  )
})

test('a correction from data we already had is not a discovery', () => {
  const { inst } = openRoom('discovered-2@example.com')
  const known = striker('Known Test', 55)
  // The default: the board was wrong, not ignorant. Housekeeping.
  rooms.reshuffleForPlayer(inst.id, known, norm('Known Test'))

  assert.equal(answersOf(inst.id).filter((r) => r.discovered === 1).length, 0)
})

test('a second correction does not forget the first discovery', () => {
  const { inst } = openRoom('discovered-3@example.com')
  const first = striker('First Test', 55)
  rooms.reshuffleForPlayer(inst.id, first, norm('First Test'), true)
  // A whole second rewrite of the board, which deletes every row and writes
  // the pool back out. The earlier discovery has to come through it.
  const second = striker('Second Test', 45)
  rooms.reshuffleForPlayer(inst.id, second, norm('Second Test'), true)

  assert.deepEqual(
    answersOf(inst.id).filter((r) => r.discovered === 1).map((r) => r.name).sort(),
    ['First Test', 'Second Test'],
  )
})

test('a discovery ranked below the board is still a discovery', () => {
  const { inst } = openRoom('discovered-4@example.com')
  // Below the tenth, so the board does not move for him — he is a near miss.
  // He is still a name the room gave the database.
  const tooLate = striker('Below Test', 5)
  const outcome = rooms.reshuffleForPlayer(inst.id, tooLate, norm('Below Test'), true)
  assert.equal(outcome.belongs, false)
  assert.equal(outcome.inRound, true)

  assert.deepEqual(
    answersOf(inst.id).filter((r) => r.discovered === 1).map((r) => r.name),
    ['Below Test'],
  )
})

test('the review screen says which names the room gave the database', () => {
  const { room, host, inst } = openRoom('discovered-5@example.com')
  const stranger = striker('Review Test', 55)
  rooms.submitGuess(inst.id, host, 'g1', 'Tenth Man 1')
  rooms.reshuffleForPlayer(inst.id, stranger, norm('Review Test'), true)
  // The review only shows rounds that are over.
  rooms.giveUp(inst.id, host)

  const round = rooms.roomHistory(room.id).find((r) => r.instanceId === inst.id)
  assert.ok(round)
  const discovered = round.answers.filter((a) => a.discovered).map((a) => a.name)
  assert.deepEqual(discovered, ['Review Test'])
})
