import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The join between a write and a held request. Tested against the real
// writes rather than by calling wakeRoom directly: the whole risk is a write
// that moves the board and tells nobody, and only the real path can show
// that it does.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'wake-test-')), 'db.sqlite')
const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const rooms = await import('./gameRooms.ts')
const { waitForRoomChange, waitersFor } = await import('./roomWaiters.ts')
const { noteTyping, clearTyping } = await import('./typingPresence.ts')

const roundId = (sqlite.prepare(
  `INSERT INTO tenable_rounds (category, type, params, metric, title, answer_count)
   VALUES ('football','club','{"club":"Stoke City"}','apps','Stoke players',10) RETURNING id`)
  .get() as { id: number }).id
const user = sqlite.prepare(
  "INSERT INTO users (email, password_hash, display_name) VALUES ('w@x.com','x','Host') RETURNING id")
  .get() as { id: number }
const roomId = (sqlite.prepare(
  `INSERT INTO game_rooms (code, host_user_id, status, livekit_room, video_enabled)
   VALUES ('WAKEME', ?, 'live', 'wake', 0) RETURNING id`).get(user.id) as { id: number }).id
const host = sqlite.prepare(
  `INSERT INTO game_participants (room_id, display_name, role, slot) VALUES (?, 'Host', 'host', 0) RETURNING *`)
  .get(roomId) as { id: number; room_id: number; role: string }
const instId = (sqlite.prepare(
  `INSERT INTO game_round_instances (room_id, round_id, seq, status, type, params_json, metric, title, ordered, target, started_at_ms)
   VALUES (?, ?, 1, 'live', 'club', '{"club":"Stoke City"}', 'apps', 'Stoke players', 1, 10, 0) RETURNING id`)
  .get(roomId, roundId) as { id: number }).id
sqlite.prepare(
  `INSERT INTO game_round_answers (instance_id, rank, name, name_norm, surname_norm, value, on_board)
   VALUES (?, 1, 'Peter Crouch', 'peter crouch', 'crouch', 100, 1)`).run(instId)

const versionNow = (): number =>
  (sqlite.prepare('SELECT state_version FROM game_rooms WHERE id = ?').get(roomId) as
    { state_version: number }).state_version

/** Did the held request come back, or is it still hanging? */
async function settled(held: Promise<void>): Promise<boolean> {
  return await Promise.race([held.then(() => true), new Promise<boolean>((r) => {
    setTimeout(() => r(false), 50)
  })])
}

test('a guess releases the room', async () => {
  const before = versionNow()
  const held = waitForRoomChange(roomId)
  assert.equal(waitersFor(roomId), 1)

  rooms.submitGuess(instId, host as never, 'g-wake-1', 'Peter Crouch')

  assert.equal(await settled(held), true, 'the room changed and nobody was told')
  assert.ok(versionNow() > before, 'the guess moved the version')
})

test('somebody starting to type releases the room', async () => {
  // Without a data channel the typing dot rides this too, and it does NOT
  // move state_version -- so it needs its own wake or the dots only appear
  // when something else happens to change.
  const held = waitForRoomChange(roomId)
  noteTyping(roomId, host.id)
  assert.equal(await settled(held), true)
})

test('saying the same thing twice does not release anybody', async () => {
  // A client repeats "still typing" on every request. Waking on each would
  // turn a held request straight back into a busy poll.
  noteTyping(roomId, host.id)
  const held = waitForRoomChange(roomId)
  noteTyping(roomId, host.id)
  assert.equal(await settled(held), false, 'a repeat is not a change')
  clearTyping(roomId, host.id)
  await held
})
