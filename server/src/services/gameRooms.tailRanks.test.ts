import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// A near miss inserted into the tail pushes everybody below it down a rank,
// and a guess records WHICH ANSWER it was by the slot that answer was in.
// Leave those numbers alone and every near miss below the insertion is
// credited to the player who took its place — a tail with six late arrivals
// in it reads six names out of step.
//
// The board rewrite next door has carried guesses with their players since it
// was written. This path shifts ranks the same way and was simply missed.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'tailranks-test-')), 'db.sqlite')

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

// Ten on the board and three below it, spaced so a new man drops cleanly in.
for (let i = 0; i < 10; i++) striker(`Tenth Man ${i + 1}`, 100 - i * 10)
striker('Eleventh Man', 8)
striker('Twelfth Man', 6)
striker('Thirteenth Man', 4)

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

const rankOf = (instanceId: number, raw: string) =>
  (sqlite
    .prepare('SELECT matched_rank FROM game_guesses WHERE instance_id = ? AND raw = ? ORDER BY id DESC LIMIT 1')
    .get(instanceId, raw) as { matched_rank: number | null } | undefined)?.matched_rank ?? null

const nameAt = (instanceId: number, rank: number) =>
  (sqlite
    .prepare('SELECT name FROM game_round_answers WHERE instance_id = ? AND rank = ?')
    .get(instanceId, rank) as { name: string } | undefined)?.name ?? null

test('a near miss below a late arrival still points at the man who was named', () => {
  const { host, inst } = openRoom('tailranks-1@example.com')

  // Thirteenth is the last of the frozen pool. Saying his name is a near
  // miss, and it is recorded against his rank.
  assert.equal(rooms.submitGuess(inst.id, host, 'g1', 'Thirteenth Man').verdict, 'near')
  const before = rankOf(inst.id, 'Thirteenth Man')
  assert.equal(nameAt(inst.id, before!), 'Thirteenth Man')

  // A man the database did not have, better than him but nowhere near the
  // board. He goes in above, and everybody below moves down one.
  const late = striker('Tail Arrival', 7)
  const outcome = rooms.reshuffleForPlayer(inst.id, late, norm('Tail Arrival'), true)
  assert.equal(outcome.belongs, false)
  assert.equal(outcome.inRound, true)

  const after = rankOf(inst.id, 'Thirteenth Man')
  assert.equal(after, before! + 1, 'the guess moved down with him')
  assert.equal(nameAt(inst.id, after!), 'Thirteenth Man', 'and still names the man who was guessed')
})

test('the guess that brought him in points at his own row, not past it', () => {
  const { host, inst } = openRoom('tailranks-2@example.com')
  rooms.submitGuess(inst.id, host, 'g1', 'Tail Newcomer')

  const late = striker('Tail Newcomer', 7)
  rooms.reshuffleForPlayer(inst.id, late, norm('Tail Newcomer'), true)

  const rank = rankOf(inst.id, 'Tail Newcomer')
  assert.equal(nameAt(inst.id, rank!), 'Tail Newcomer')
})

// Two in a row, because one shift is the easy case: the second must move the
// first one's guess again rather than leave it where the first put it.
test('two late arrivals move an older near miss twice', () => {
  const { host, inst } = openRoom('tailranks-3@example.com')
  assert.equal(rooms.submitGuess(inst.id, host, 'g1', 'Thirteenth Man').verdict, 'near')
  const before = rankOf(inst.id, 'Thirteenth Man')!

  rooms.reshuffleForPlayer(inst.id, striker('Tail One', 7), norm('Tail One'), true)
  rooms.reshuffleForPlayer(inst.id, striker('Tail Two', 5), norm('Tail Two'), true)

  const after = rankOf(inst.id, 'Thirteenth Man')
  assert.equal(after, before + 2)
  assert.equal(nameAt(inst.id, after!), 'Thirteenth Man')
})

// What the review screen actually reads. It matches a near miss to a row by
// rank, so the rank being right IS the name being right.
test('the review screen credits the near miss to the right name', () => {
  const { room, host, inst } = openRoom('tailranks-4@example.com')
  assert.equal(rooms.submitGuess(inst.id, host, 'g1', 'Thirteenth Man').verdict, 'near')
  rooms.reshuffleForPlayer(inst.id, striker('Tail Three', 7), norm('Tail Three'), true)
  rooms.giveUp(inst.id, host)

  const round = rooms.roomHistory(room.id).find((r) => r.instanceId === inst.id)!
  const credited = round.answers.filter((a) => a.nearedBy != null).map((a) => a.name)
  assert.deepEqual(credited, ['Thirteenth Man'])
})
