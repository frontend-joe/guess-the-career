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

// ── The banner, and the ping ────────────────────────────────────────────────
//
// Two different questions, and they used to have the same answer by accident.
//
// The BANNER is about the database: somebody named a footballer nobody had
// ever recorded, and the gold card says so. That is true whether he went
// second or thirteenth — he exists either way, and the room made him exist.
// It only ever fired for a discovery that made the board, because the flag
// travelled on the reshuffle event and the near-miss event did not carry it.
//
// The PING is about whether to interrupt somebody. A near miss is a fact
// about a name; a name ON the board is the thing anybody watching came for.
// Only that one is worth lighting up the phones of people who are not looking.

const discoveryOf = (room: Parameters<typeof rooms.roomState>[0]) =>
  rooms.roomState(room).round?.board.discovery ?? null

test('a discovery below the board still lights the banner', () => {
  const { room, inst } = openRoom('discovered-6@example.com')
  const tooLate = striker('Banner Test', 5)
  rooms.reshuffleForPlayer(inst.id, tooLate, norm('Banner Test'), true)

  const found = discoveryOf(room)
  assert.ok(found, 'a near miss nobody had recorded is still a discovery')
  assert.equal(found.name, 'Banner Test')
  // Eleventh: below the ten, which is what made him a near miss. The client
  // reads the rank against the target to say "just short of the board".
  assert.ok(found.rank > 10)
})

test('a near miss we already knew about lights nothing', () => {
  const { room, inst } = openRoom('discovered-7@example.com')
  const known = striker('Quiet Test', 5)
  rooms.reshuffleForPlayer(inst.id, known, norm('Quiet Test'))
  assert.equal(discoveryOf(room), null)
})

test('only a discovery that made the board pings the room', async () => {
  const pinged: { name: string; rank: number; ordered: boolean }[] = []
  rooms.onPlayerDiscovered((_roomId, name, rank, ordered) => {
    pinged.push({ name, rank, ordered })
  })

  const { inst } = openRoom('discovered-8@example.com')
  // Below the board: the banner fires, four lock screens do not.
  rooms.reshuffleForPlayer(inst.id, striker('Tail Test', 5), norm('Tail Test'), true)
  assert.equal(pinged.length, 0)

  // On the board: worth interrupting somebody for.
  rooms.reshuffleForPlayer(inst.id, striker('Board Test', 55), norm('Board Test'), true)
  assert.equal(pinged.length, 1)
  assert.equal(pinged[0].name, 'Board Test')
  assert.equal(pinged[0].ordered, true)
  // A placing, not a row id — the ping reads it back as an ordinal, and only
  // a ranked board has one to read. Where exactly he landed depends on who
  // else the earlier tests invented, and is not what this is about.
  assert.ok(pinged[0].rank >= 1 && pinged[0].rank <= 10)

  // And a correction from data the game already had is housekeeping, however
  // high up the board it lands.
  rooms.reshuffleForPlayer(inst.id, striker('Housekeeping Test', 95), norm('Housekeeping Test'))
  assert.equal(pinged.length, 1)

  rooms.onPlayerDiscovered(() => {})
})

// ── The round that ended with nobody's request in flight ────────────────────
//
// The guess route announces its own completions: the guess that filled the
// board said so, in the reply. The one case it could never cover is this one —
// a name the database had never heard of is queued for Wikipedia and comes back
// SECONDS AFTER the reply has gone, and when that arrival is the tenth answer
// the round ended with no request to answer. Everybody watching saw the board
// fill; every phone that was face down heard nothing.

test('a late arrival that fills the last slot says the round is over', () => {
  const completions: (number | null)[] = []
  rooms.onRoundCompleted((_roomId, byParticipantId) => { completions.push(byParticipantId) })

  const { host, inst } = openRoom('discovered-9@example.com')
  // Nine of the frozen ten, read off the board itself rather than assumed:
  // every test above invents another striker, so which names this round froze
  // depends on who came before it.
  const board = sqlite
    .prepare('SELECT name FROM game_round_answers WHERE instance_id = ? AND on_board = 1 ORDER BY rank')
    .all(inst.id) as { name: string }[]
  board.slice(0, 9).forEach((a, i) => rooms.submitGuess(inst.id, host, `g${i}`, a.name))
  assert.equal(completions.length, 0, 'nine answers is not a finished round')

  // And the tenth slot is settled by the lookup rather than by a guess: a
  // stranger with more goals than anybody takes first place, which pushes the
  // one name still missing off the bottom. Nothing on the board is unfound any
  // more, so the round is over — and the request that caused it answered
  // seconds ago.
  const late = striker('Late Test', 500)
  rooms.reshuffleForPlayer(inst.id, late, norm('Late Test'), true)

  assert.equal(completions.length, 1)
  assert.equal(
    (sqlite.prepare('SELECT status FROM game_round_instances WHERE id = ?').get(inst.id) as { status: string }).status,
    'complete',
  )

  rooms.onRoundCompleted(() => {})
})

test('a late arrival that leaves slots open says nothing', () => {
  const completions: number[] = []
  rooms.onRoundCompleted(() => { completions.push(1) })

  const { inst } = openRoom('discovered-10@example.com')
  rooms.reshuffleForPlayer(inst.id, striker('Early Test', 72), norm('Early Test'), true)
  assert.equal(completions.length, 0)

  rooms.onRoundCompleted(() => {})
})
