import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// `unresolved` was one word covering four different endings — the search
// found nobody, the resolver fell over, the article was judged not to be a
// man who played association football, or the round that asked declined the
// player — and `pending` covered a fifth, which is that no lookup ever ran.
//
// That cost two correct answers in one evening. Charly Musonda, Chelsea from
// sixteen, shouted at a Chelsea youth board; Neco Williams, a hundred and
// thirty-seven Nottingham Forest appearances, shouted at a Welsh Forest
// board. Both resolve perfectly on replay, both came back red, and the only
// record either left behind was the word `unresolved` — which fits every one
// of those stories equally well and so tells you nothing.
//
// A row now says which door it went out of. See migration 0135.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'reason-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()

const { learnUnknownName } = await import('./gameRooms.ts')

const realFetch = globalThis.fetch
test.after(() => {
  globalThis.fetch = realFetch
})

const roundId = (sqlite
  .prepare(
    `INSERT INTO tenable_rounds (category, type, params, metric, title, answer_count)
     VALUES ('football', 'club', '{"club":"Nowhere"}', 'apps', 'Nowhere players', 10) RETURNING id`,
  )
  .get() as { id: number }).id

const user = sqlite
  .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
  .get('reason-host@example.com') as { id: number }

const roomId = (sqlite
  .prepare(
    `INSERT INTO game_rooms (code, host_user_id, status, livekit_room)
     VALUES ('BBBBBB', ?, 'lobby', 'reason-test') RETURNING id`,
  )
  .get(user.id) as { id: number }).id

let seq = 0
function instance(club: string): number {
  return (sqlite
    .prepare(
      `INSERT INTO game_round_instances
         (room_id, round_id, seq, status, type, params_json, metric, title, ordered, target)
       VALUES (?, ?, ?, 'live', 'club', ?, 'apps', ?, 1, 10)
       RETURNING id`,
    )
    .get(roomId, roundId, ++seq, JSON.stringify({ club }), `${club} players`) as { id: number }).id
}

/** A guess parked for review, exactly as submitGuess parks one. */
function park(instanceId: number, raw: string): void {
  sqlite
    .prepare('INSERT INTO game_guess_reviews (instance_id, raw, raw_norm) VALUES (?, ?, ?)')
    .run(instanceId, raw, raw.toLowerCase())
}

function reasonOf(instanceId: number, raw: string): string | null {
  return (sqlite
    .prepare('SELECT reason FROM game_guess_reviews WHERE instance_id = ? AND raw_norm = ?')
    .get(instanceId, raw.toLowerCase()) as { reason: string | null }).reason
}

test('a lookup that never ran says so instead of waiting for ever', () => {
  // Three characters never reach the network, and the row used to sit at
  // `pending` for the rest of its life claiming a lookup was in progress.
  // "Eze" and "Haa" are still sitting in production like that.
  const round = instance('Nowhere')
  park(round, 'Eze')
  assert.equal(learnUnknownName('Eze', round), false)
  assert.equal(reasonOf(round, 'Eze'), 'name_too_short')
})

test('shouting a name twice at one board does not overwrite what the first try learned', () => {
  // A round gets one look. The second shout is refused — and there is no
  // second row to annotate, because the first one is still there with the
  // real answer on it. Writing `asked_this_round` over `not_a_mens_footballer`
  // would replace the finding with a note about the bookkeeping.
  const round = instance('Nowhere')
  sqlite
    .prepare(
      `INSERT INTO game_guess_reviews (instance_id, raw, raw_norm, status, reason)
       VALUES (?, 'a definite actor', 'a definite actor', 'unresolved', 'not_a_mens_footballer')`,
    )
    .run(round)

  assert.equal(learnUnknownName('a definite actor', round), false, 'asked already')
  assert.equal(reasonOf(round, 'a definite actor'), 'not_a_mens_footballer')
})

test('a question asked somewhere else inside the hour says that too', () => {
  const asked = instance('Nowhere')
  sqlite
    .prepare(
      `INSERT INTO game_guess_reviews (instance_id, raw, raw_norm, status)
       VALUES (?, 'someone we could not check', 'someone we could not check', 'unresolved')`,
    )
    .run(asked)

  // Same club, so the same question: same name, same hint, same search.
  const again = instance('Nowhere')
  park(again, 'someone we could not check')
  assert.equal(learnUnknownName('someone we could not check', again), false)
  assert.equal(reasonOf(again, 'someone we could not check'), 'asked_recently')
})

test('a search that names nobody is told apart from a search that fell over', async () => {
  // Wikipedia answering politely with an empty result set. Nothing is wrong
  // with the network; there is simply no such person.
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ query: { search: [] } }), { status: 200 })) as typeof globalThis.fetch

  const round = instance('Nowhere')
  park(round, 'Nobody At All')
  assert.equal(learnUnknownName('Nobody At All', round), true)
  await new Promise((resolve) => setTimeout(resolve, 1500))

  const row = sqlite
    .prepare('SELECT status, reason FROM game_guess_reviews WHERE instance_id = ? AND raw_norm = ?')
    .get(round, 'nobody at all') as { status: string; reason: string | null }
  assert.equal(row.status, 'unresolved')
  assert.equal(row.reason, 'no_match', 'the search answered, and the answer was nobody')
})

test('a name no footballer has ever gone by says so', async () => {
  // `no_match` used to cover this and "the search found nobody usable", which
  // want different fixes: one is a name that was never a footballer's, the
  // other is a real player the search could not reach.
  const { forgetRosterSize } = await import('./rosterLookup.ts')
  const { norm, surnameOf } = await import('./nameMatch.ts')
  const n = norm('Harry Kane')
  sqlite
    .prepare(
      `INSERT INTO football_roster (qid, name, name_norm, surname_norm, wikipedia_url, sex)
       VALUES ('Q100', 'Harry Kane', ?, ?, 'https://en.wikipedia.org/wiki/Harry_Kane', 'male')`,
    )
    .run(n, surnameOf(n))
  forgetRosterSize()

  const { rosterVerdict } = await import('./rosterLookup.ts')
  assert.equal(rosterVerdict('Qwertyuiop Asdfghjkl').kind, 'nobody')
  // And the man himself is still somebody worth reading about.
  assert.equal(rosterVerdict('Harry Kane').kind, 'known')
})
