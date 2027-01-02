import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// A wrong answer on a height round says how tall he is: Kinkladze is 5'7" on
// "5'6" and under". And a height we never saved is fetched rather than held
// against him, which is how Verratti, 165cm, came to be refused.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'measured-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const { reduceEvents } = await import('./boardReplay.ts')
const rooms = await import('./gameRooms.ts')

function player(name: string, height: number | null) {
  const [first, last] = name.split(' ')
  sqlite
    .prepare(
      `INSERT INTO footballers (name, first_name, surname, wikipedia_url, nationality, height_cm, birthplace)
       VALUES (?, ?, ?, ?, 'Italy', ?, ?)`,
    )
    .run(name, first, last, `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}`, height, height && 'Town')
}
for (let i = 0; i < 12; i++) player(`Short Wolf${'abcdefghijkl'[i]}`, 160)
player('Georgi Kinkladze', 170)
player('David Silva', 173)
player('Thiago Silva', 183)
player('Marco Verratti', null)
player('Tall Unsaved', null)

const roundOf = (listId: string) => (sqlite
  .prepare(
    `INSERT INTO tenable_rounds (category, type, params, metric, title, answer_count)
     VALUES ('football', 'random-list', ?, 'goals', 'T', 12)
     ON CONFLICT DO UPDATE SET title = 'T' RETURNING id`,
  )
  .get(JSON.stringify({ listId })) as { id: number }).id

const page = (name: string, height: string) => `<html><body><h1 id="firstHeading">${name}</h1>
  <table class="infobox vcard"><tbody>
  <tr><th class="infobox-label">Full name</th><td class="infobox-data">${name}</td></tr>
  <tr><th class="infobox-label">Height</th><td class="infobox-data">${height}</td></tr>
  <tr><th class="infobox-label">Position</th><td class="infobox-data">Midfielder</td></tr>
  </tbody></table></body></html>`
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: string | URL | Request) => {
  const url = String(input)
  if (url.includes('/wiki/Marco_Verratti')) return new Response(page('Marco Verratti', '1.65 m'))
  if (url.includes('/wiki/Tall_Unsaved')) return new Response(page('Tall Unsaved', '1.90 m'))
  return new Response(JSON.stringify({ query: { search: [] } }))
}) as typeof globalThis.fetch
test.after(() => { globalThis.fetch = realFetch })

let seq = 0
function play(listId: string) {
  seq += 1
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get(`m${seq}@example.com`) as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const host = rooms.participantsOf(room.id)[0]
  const inst = rooms.freezeRound(room.id, roundOf(listId))
  rooms.startRound(room.id, inst.id)
  const chip = (raw: string) => reduceEvents(
    sqlite.prepare('SELECT seq, t_ms, type, actor_participant_id, payload FROM game_events WHERE instance_id = ? ORDER BY seq')
      .all(inst.id) as never,
  ).guesses.filter((g) => g.raw === raw).at(-1)!
  const settled = async (raw: string) => {
    for (let i = 0; i < 100 && chip(raw).checking; i++) await new Promise((r) => setTimeout(r, 50))
    return chip(raw)
  }
  let n = 0
  return { inst, settled, say: (raw: string) => rooms.submitGuess(inst.id, host, `g${++n}`, raw) }
}

test('a wrong answer carries his height, and is still wrong', async () => {
  const { say, settled } = play('under-5ft7')
  assert.equal(say('Kinkladze').verdict, 'miss')
  const chip = await settled('Kinkladze')
  assert.equal(chip.verdict, 'miss')
  assert.equal(chip.actual, `5'7"`)
})

test('a name two players share says whose height it is', async () => {
  const { say, settled } = play('under-5ft7')
  say('Silva')
  assert.match((await settled('Silva')).actual ?? '', /^(David|Thiago) Silva, [56]'\d"$/)
})

test('a height we never saved is read before he is judged', async () => {
  const { inst, say, settled } = play('under-5ft7')
  // As it stood in the round this was reported from: asked once, refused.
  sqlite
    .prepare("INSERT INTO game_guess_reviews (instance_id, raw, raw_norm, status) VALUES (?, 'Verratti', 'verratti', 'resolved')")
    .run(inst.id)
  say('Verratti')
  assert.equal((await settled('Verratti')).verdict, 'hit')
  say('Unsaved')
  const tall = await settled('Unsaved')
  assert.equal(tall.verdict, 'miss')
  assert.equal(tall.actual, `6'3"`)
})

test('a round that is not about height says nothing', async () => {
  const { say, settled } = play('animal-names')
  say('Kinkladze')
  assert.equal((await settled('Kinkladze')).actual, null)
})
