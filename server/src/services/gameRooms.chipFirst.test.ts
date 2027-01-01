import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The chip has to be on every screen in the room BEFORE the lookup starts.
//
// It always was, in the order the code reads: the event is appended and the
// room bumped, and only then is the resolver called. What that missed is
// that better-sqlite3 is synchronous and the resolver's first act is a query
// over 221,000 roster rows -- so the lookup ran to its first await inside the
// same tick, and the socket carrying the chip could not flush until it was
// done. A room guessing quickly watched a name sit there with nothing beside
// it while somebody else's lookup finished.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'chip-first-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const { learnUnknownName } = await import('./gameRooms.ts')

const realFetch = globalThis.fetch
let fetched = 0
globalThis.fetch = (async () => {
  fetched += 1
  return new Response(JSON.stringify({ query: { search: [] } }), {
    status: 200, headers: { 'content-type': 'application/json' },
  })
}) as typeof globalThis.fetch
test.after(() => { globalThis.fetch = realFetch })

const roundId = (sqlite
  .prepare(
    `INSERT INTO tenable_rounds (category, type, params, metric, title, answer_count)
     VALUES ('football', 'club', '{"club":"Nowhere"}', 'apps', 'Nowhere players', 10) RETURNING id`,
  )
  .get() as { id: number }).id
const user = sqlite
  .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
  .get('chip-host@example.com') as { id: number }
const roomId = (sqlite
  .prepare(
    `INSERT INTO game_rooms (code, host_user_id, status, livekit_room)
     VALUES ('CCCCCC', ?, 'lobby', 'chip-test') RETURNING id`,
  )
  .get(user.id) as { id: number }).id

let seq = 0
function instance(): number {
  return (sqlite
    .prepare(
      `INSERT INTO game_round_instances
         (room_id, round_id, seq, status, type, params_json, metric, title, ordered, target, started_at_ms)
       VALUES (?, ?, ?, 'live', 'club', '{"club":"Nowhere"}', 'apps', 'Nowhere players', 1, 10, 0)
       RETURNING id`,
    )
    .get(roomId, roundId, ++seq) as { id: number }).id
}
function park(instanceId: number, raw: string): void {
  sqlite
    .prepare('INSERT INTO game_guess_reviews (instance_id, raw, raw_norm) VALUES (?, ?, ?)')
    .run(instanceId, raw, raw.toLowerCase())
}
const lookupEvents = (instanceId: number): string[] =>
  (sqlite
    .prepare("SELECT payload FROM game_events WHERE instance_id = ? AND type = 'lookup' ORDER BY seq")
    .all(instanceId) as { payload: string }[])
    .map((e) => String(JSON.parse(e.payload).raw))

test('the chip is written and nothing is fetched before the caller returns', () => {
  const round = instance()
  park(round, 'Somebody Unknown')

  assert.equal(learnUnknownName('Somebody Unknown', round), true)
  // The chip: on the board the instant the call returns.
  assert.deepEqual(lookupEvents(round), ['Somebody Unknown'])
  // And the lookup has not started. Not "has not finished" -- has not begun,
  // because it is queued for the next tick rather than run in this one.
  assert.equal(fetched, 0)
})

test('names stacked up in one tick all get their chip', () => {
  // The room's complaint, as a test: three guesses in quick succession, and
  // every one of them on the board before any lookup runs.
  const round = instance()
  for (const n of ['Aaaa Bbbb', 'Cccc Dddd', 'Eeee Ffff']) {
    park(round, n)
    assert.equal(learnUnknownName(n, round), true, n)
  }
  assert.deepEqual(lookupEvents(round), ['Aaaa Bbbb', 'Cccc Dddd', 'Eeee Ffff'])
  assert.equal(fetched, 0, 'no lookup may run while the room is still typing')
})

test('names stacked up are looked up together, not one after another', async () => {
  // Five quick guesses used to be five Wikipedia lookups end to end, so the
  // fourth and fifth chips span for as long as everything before them took.
  // The queue still paces itself -- it is three conversations, not a burst --
  // but it is no longer a single file.
  let inFlight = 0
  let peak = 0
  globalThis.fetch = (async () => {
    inFlight += 1
    peak = Math.max(peak, inFlight)
    await new Promise((r) => setTimeout(r, 60))
    inFlight -= 1
    return new Response(JSON.stringify({ query: { search: [] } }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
  }) as typeof globalThis.fetch

  const round = instance()
  for (const n of ['Gggg Hhhh', 'Iiii Jjjj', 'Kkkk Llll', 'Mmmm Nnnn', 'Oooo Pppp']) {
    park(round, n)
    learnUnknownName(n, round)
  }

  // Long enough for the workers to start and overlap, well short of the time
  // five sequential lookups would need.
  await new Promise((r) => setTimeout(r, 400))
  assert.ok(peak > 1, `lookups ran one at a time (peak ${peak})`)
  assert.ok(peak <= 3, `too many at once (peak ${peak}) -- the pacing is the point`)
})
