import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// A clue is given a fact at a time.
//
// Taking one used to hand over everything the snapshot knew about the answer
// at once — nationality, position, club, age — which on a hard board is the
// difference between a nudge and the name. Now the first fact comes with the
// clue and the host gives the rest away one at a time, so the room can be
// told the nationality and left to sweat on the club.
//
// Which fact comes free is decided on the SERVER, because every screen in
// the room and the recording all have to agree about what was given away and
// when. See CLUE_FIELDS.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'cluefield-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()

const rooms = await import('./gameRooms.ts')

const GOALS = [100, 90, 80, 70, 60, 50, 40, 30, 20, 10]

function striker(name: string, goals: number): number {
  const id = (sqlite
    .prepare(
      `INSERT INTO footballers (name, surname, wikipedia_url, nationality, position, born)
       VALUES (?, ?, ?, 'France', 'Striker', '1985-04-02') RETURNING id`,
    )
    .get(name, name.split(' ').at(-1), `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}`) as { id: number }).id
  sqlite
    .prepare(
      `INSERT INTO career_statistics
         (footballer_id, club, division, league, season, league_apps, league_goals)
       VALUES (?, 'Cluefieldia', 'Premier League', 'Premier League', '2020-21', 30, ?)`,
    )
    .run(id, goals)
  return id
}

const NAMES = [
  'Laurent Robert', 'Charles Nzogbia', 'Moussa Sissoko', 'Yoan Gouffran',
  'Allan Saint-Maximin', 'Olivier Bernard', 'Yohan Cabaye', 'Hatem Ben Arfa',
  'David Ginola', 'Didier Domi',
]
NAMES.forEach((n, i) => striker(n, GOALS[i]))

const roundId = (sqlite
  .prepare(
    `INSERT INTO tenable_rounds (category, type, params, metric, title, answer_count)
     VALUES ('football', 'club', ?, 'goals', 'Cluefieldia players (most goals)', 10) RETURNING id`,
  )
  .get(JSON.stringify({ club: 'Cluefieldia' })) as { id: number }).id

let seq = 0
function liveRound() {
  seq += 1
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get(`cluefield-host${seq}@example.com`) as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const host = rooms.participantsOf(room.id)[0]
  const inst = rooms.freezeRound(room.id, roundId)
  rooms.startRound(room.id, inst.id)
  return { room, host, inst }
}

const hintsOf = (code: string) =>
  rooms.roomState(rooms.roomByCode(code)!).round!.board.hints

const hintAt = (code: string, rank: number) =>
  hintsOf(code).find((h) => h.rank === rank)

test('the clue arrives with one fact and offers the rest', () => {
  const { room, host, inst } = liveRound()
  const taken = rooms.takeHint(inst.id, host, 9)

  // One fact, and it is the first in the canonical order the question has
  // not already given away.
  assert.deepEqual(Object.keys(taken.clue ?? {}), ['nationality'])
  assert.equal(taken.clue?.nationality, 'France')
  // Everything else is named but not said.
  assert.ok(taken.hidden.length > 0)
  assert.ok(taken.hidden.includes('position'))
  assert.ok(!taken.hidden.includes('nationality'))

  const live = hintAt(room.code, 9)!
  assert.deepEqual(Object.keys(live.clue ?? {}), ['nationality'])
  assert.deepEqual(live.hidden, taken.hidden)
})

// A key is not an answer. The whole room is sent what is left to ask for, so
// that a clue nobody can tell is there is not a clue nobody thinks to want.
test('what is hidden is named, never said', () => {
  const { room, host, inst } = liveRound()
  rooms.takeHint(inst.id, host, 8)
  const live = hintAt(room.code, 8)!
  for (const key of live.hidden) {
    assert.equal(live.clue?.[key], undefined, `${key} should not be in the clue yet`)
  }
})

test('a fact given away lands on the clue and leaves the offer', () => {
  const { room, host, inst } = liveRound()
  rooms.takeHint(inst.id, host, 7)
  const before = hintAt(room.code, 7)!
  const key = before.hidden[0]

  const result = rooms.revealClueField(inst.id, host, 7, key)
  assert.equal(result.replayed, false)
  const after = hintAt(room.code, 7)!
  assert.ok(key in (after.clue ?? {}), 'the fact is on the clue')
  assert.ok(!after.hidden.includes(key), 'and no longer on offer')
  // Only that one. Spending a clue must not spend the board.
  assert.equal(after.hidden.length, before.hidden.length - 1)
})

test('asking twice is not a second fact and does not move the version', () => {
  const { room, host, inst } = liveRound()
  rooms.takeHint(inst.id, host, 6)
  const key = hintAt(room.code, 6)!.hidden[0]
  const first = rooms.revealClueField(inst.id, host, 6, key)
  const again = rooms.revealClueField(inst.id, host, 6, key)

  assert.equal(again.replayed, true)
  assert.equal(again.stateVersion, first.stateVersion)
  assert.equal(
    (sqlite
      .prepare("SELECT COUNT(*) AS n FROM game_events WHERE instance_id = ? AND type = 'clue_field'")
      .get(inst.id) as { n: number }).n,
    1,
  )
})

test('only the host gives a fact away', () => {
  const { room, host, inst } = liveRound()
  rooms.takeHint(inst.id, host, 5)
  const key = hintAt(room.code, 5)!.hidden[0]
  const { participant: guest } = rooms.joinRoom(room.code, 'Mate')

  assert.throws(() => rooms.revealClueField(inst.id, guest, 5, key), /Only the host/)
  assert.ok(!(key in (hintAt(room.code, 5)!.clue ?? {})))
})

test('a slot with no clue on it has nothing to add to', () => {
  const { host, inst } = liveRound()
  assert.throws(() => rooms.revealClueField(inst.id, host, 4, 'club'), /No clue on that slot yet/)
})

// The key is checked against what the clue actually has. A phone asking for
// a fact must not be able to decide there is one.
test('a fact this answer does not have cannot be asked for', () => {
  const { host, inst } = liveRound()
  rooms.takeHint(inst.id, host, 3)
  assert.throws(() => rooms.revealClueField(inst.id, host, 3, 'fee'), /Nothing like that/)
  assert.throws(() => rooms.revealClueField(inst.id, host, 3, 'shoeSize'), /Nothing like that/)
  // Nor one the question already gave away. "Cluefieldia players" has said
  // what the club is, so it was never on offer and cannot be bought.
  assert.throws(() => rooms.revealClueField(inst.id, host, 3, 'club'), /Nothing like that/)
})

// The value comes off the frozen answer, so it is the same fact the board
// would have shown an hour ago.
test('the fact is read from the snapshot, not from the caller', () => {
  const { room, host, inst } = liveRound()
  rooms.takeHint(inst.id, host, 2)
  rooms.revealClueField(inst.id, host, 2, 'position')
  assert.equal(hintAt(room.code, 2)!.clue?.position, 'Striker')
})
