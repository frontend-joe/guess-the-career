import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Rounds played before the tail shift was fixed have near misses pointing at
// the row below the man who was named. The raw text is the one thing those
// rows did not lose, so the repair matches it against the pool again and
// believes the answer rather than the number.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'repairranks-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()

const rooms = await import('./gameRooms.ts')

const user = (sqlite
  .prepare("INSERT INTO users (email, password_hash, display_name) VALUES ('r@example.com','x','Host') RETURNING id")
  .get() as { id: number }).id
const room = rooms.createRoom({ id: user, displayName: 'Host' }, 'Test')
const host = rooms.participantsOf(room.id)[0]

// A finished round, written by hand in the broken state: the answers sit at
// the ranks they ended at, and the guesses still carry the ranks they were
// given before anybody was inserted above them.
const roundId = (sqlite.prepare(
  `INSERT INTO tenable_rounds (category, type, params, metric, title, answer_count)
   VALUES ('football', 'club', '{"club":"Testville"}', 'goals', 'Testville players (most goals)', 10)
   RETURNING id`,
).get() as { id: number }).id

const inst = (sqlite.prepare(
  `INSERT INTO game_round_instances
     (room_id, seq, round_id, type, params_json, metric, title, target, ordered, status, started_at_ms)
   VALUES (?, 1, ?, 'club', '{}', 'goals', 'Testville players (most goals)', 10, 1, 'complete', 0)
   RETURNING id`,
).get(room.id, roundId) as { id: number }).id

const answer = sqlite.prepare(
  `INSERT INTO game_round_answers (instance_id, rank, on_board, name, name_norm, surname_norm, value)
   VALUES (?, ?, 0, ?, ?, ?, 1)`,
)
answer.run(inst, 11, 'Djed Spence', 'djed spence', 'spence')
answer.run(inst, 12, 'Manor Solomon', 'manor solomon', 'solomon')
answer.run(inst, 13, 'Pontus Jansson', 'pontus jansson', 'jansson')

const guess = sqlite.prepare(
  `INSERT INTO game_guesses (instance_id, participant_id, client_guess_id, raw, raw_norm, verdict, matched_rank, t_ms)
   VALUES (?, ?, ?, ?, ?, 'near', ?, 1)`,
)
// Said "Jansson", recorded at 11 — two insertions ago that was his row.
guess.run(inst, host.id, 'g1', 'Jansson', 'jansson', 11)
// Said "Manor Solomon", recorded at 11 as well. Both numbers are stale and
// neither names the man at 11.
guess.run(inst, host.id, 'g2', 'Manor Solomon', 'manor solomon', 11)
// A name nobody in the pool answers to: the man was pushed out altogether.
guess.run(inst, host.id, 'g3', 'Gone Away', 'gone away', 12)

const rankOf = (raw: string) =>
  (sqlite
    .prepare('SELECT matched_rank FROM game_guesses WHERE instance_id = ? AND raw = ?')
    .get(inst, raw) as { matched_rank: number | null }).matched_rank

test('a stale near miss is pointed back at the man who was named', () => {
  const fixed = rooms.repairNearMissRanks()
  assert.equal(fixed, 2)
  assert.equal(rankOf('Jansson'), 13)
  assert.equal(rankOf('Manor Solomon'), 12)
})

test('a guess naming nobody still in the pool keeps what it had', () => {
  assert.equal(rankOf('Gone Away'), 12)
})

test('the review screen now credits the right names', () => {
  const round = rooms.roomHistory(room.id).find((r) => r.instanceId === inst)!
  assert.deepEqual(
    round.answers.filter((a) => a.nearedBy != null).map((a) => a.name),
    ['Manor Solomon', 'Pontus Jansson'],
  )
})

// It runs on every boot, so the second run must be a no-op rather than
// shuffling anything a second time.
test('running it again changes nothing', () => {
  assert.equal(rooms.repairNearMissRanks(), 0)
  assert.equal(rankOf('Jansson'), 13)
})

// A live round is mid-play and its numbers are the ones the room is looking
// at. Nothing historical is being repaired there.
test('a round still being played is left alone', () => {
  sqlite.prepare("UPDATE game_round_instances SET status = 'live' WHERE id = ?").run(inst)
  sqlite.prepare("UPDATE game_guesses SET matched_rank = 11 WHERE instance_id = ? AND raw = 'Jansson'").run(inst)
  assert.equal(rooms.repairNearMissRanks(), 0)
  assert.equal(rankOf('Jansson'), 11)
})
