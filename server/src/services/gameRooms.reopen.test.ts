import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Undoing an ending.
//
// Ending a game destroys nothing, so the undo is only a matter of putting
// the statuses back — and of putting back the RIGHT ones. A round that was
// being played comes back live, a round that was only lined up comes back
// pending, and a round abandoned long before this ending stays abandoned.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'reopen-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()

const rooms = await import('./gameRooms.ts')

const roundId = (sqlite
  .prepare("INSERT INTO tenable_rounds (type, params, metric, title) VALUES ('x', '{}', 'goals', 'T') RETURNING id")
  .get() as { id: number }).id

function room(email: string) {
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get(email) as { id: number }
  return rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
}

function instance(roomId: number, seq: number, status: string, startedAtMs: number | null): number {
  return Number(
    sqlite
      .prepare(
        `INSERT INTO game_round_instances
           (room_id, round_id, seq, type, params_json, metric, title, ordered, target, status, started_at_ms)
         VALUES (?, ?, ?, 'x', '{}', 'goals', ?, 1, 10, ?, ?)`,
      )
      .run(roomId, roundId, seq, `Round ${seq}`, status, startedAtMs).lastInsertRowid,
  )
}

const statusOf = (id: number) =>
  (sqlite.prepare('SELECT status FROM game_round_instances WHERE id = ?').get(id) as { status: string }).status

const roomRow = (id: number) =>
  sqlite.prepare('SELECT status, ended_at FROM game_rooms WHERE id = ?').get(id) as
    { status: string; ended_at: string | null }

test('a game ended mid-round comes back with that round still live', () => {
  const r = room('reopen-1@example.com')
  const done = instance(r.id, 1, 'complete', 1000)
  const playing = instance(r.id, 2, 'live', 2000)
  const queued = instance(r.id, 3, 'pending', null)

  rooms.endRoom(r.id)
  assert.equal(roomRow(r.id).status, 'ended')
  assert.equal(statusOf(playing), 'abandoned')
  assert.equal(statusOf(queued), 'abandoned')

  const { rounds } = rooms.reopenRoom(r.id)

  assert.equal(roomRow(r.id).status, 'live')
  assert.equal(roomRow(r.id).ended_at, null)
  assert.equal(statusOf(playing), 'live', 'the round being played comes back live')
  assert.equal(statusOf(queued), 'pending', 'the round never started comes back pending')
  assert.equal(statusOf(done), 'complete', 'a finished round was never touched')
  assert.equal(rounds, 2, 'the rounds that had started')
})

test('a game ended between rounds comes back with nothing live', () => {
  const r = room('reopen-2@example.com')
  const done = instance(r.id, 1, 'complete', 1000)
  const queued = instance(r.id, 2, 'pending', null)

  rooms.endRoom(r.id)
  rooms.reopenRoom(r.id)

  assert.equal(statusOf(done), 'complete')
  assert.equal(statusOf(queued), 'pending')
  const live = (sqlite
    .prepare("SELECT COUNT(*) AS n FROM game_round_instances WHERE room_id = ? AND status = 'live'")
    .get(r.id) as { n: number }).n
  assert.equal(live, 0, 'there was no round being played, so none comes back')
})

test('a round abandoned by an earlier ending stays abandoned', () => {
  const r = room('reopen-3@example.com')
  // Ended once mid-round, reopened, and that round given up on rather than
  // resumed; then a later round played and the game ended again.
  const first = instance(r.id, 1, 'live', 1000)
  rooms.endRoom(r.id)
  rooms.reopenRoom(r.id)
  assert.equal(statusOf(first), 'live')
  sqlite.prepare("UPDATE game_round_instances SET status = 'abandoned' WHERE id = ?").run(first)

  const second = instance(r.id, 2, 'live', 5000)
  rooms.endRoom(r.id)
  rooms.reopenRoom(r.id)

  assert.equal(statusOf(second), 'live', 'the round that was being played')
  assert.equal(statusOf(first), 'abandoned', 'the older one is not this undo to make')
})

test('a game that never started a round comes back to the lobby', () => {
  const r = room('reopen-4@example.com')
  instance(r.id, 1, 'pending', null)

  rooms.endRoom(r.id)
  const { rounds } = rooms.reopenRoom(r.id)

  assert.equal(roomRow(r.id).status, 'lobby')
  assert.equal(rounds, 0)
})

test('an ended game is listed with what it takes to recognise it', () => {
  const r = room('reopen-5@example.com')
  instance(r.id, 1, 'complete', 1000)
  instance(r.id, 2, 'pending', null)
  rooms.endRoom(r.id)

  const mine = rooms.endedRooms().find((e) => e.code === r.code)
  assert.ok(mine, 'the ended game is listed')
  assert.equal(mine.name, 'Test')
  assert.equal(mine.rounds, 1, 'rounds that were played, not rounds lined up')
  assert.ok(mine.ended_at)

  rooms.reopenRoom(r.id)
  assert.equal(rooms.endedRooms().find((e) => e.code === r.code), undefined, 'and gone once reopened')
})

test('joining works again once a game is reopened', () => {
  const r = room('reopen-6@example.com')
  rooms.endRoom(r.id)
  assert.throws(() => rooms.joinRoom(r.code, 'Alan', { platform: 'ios' }), /finished/)

  rooms.reopenRoom(r.id)
  const { participant } = rooms.joinRoom(r.code, 'Alan', { platform: 'ios' })
  assert.equal(participant.display_name, 'Alan')
})
