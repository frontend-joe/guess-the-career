import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// A namesake who plays in the right league is not the man you meant.
//
// Shout "Moore" at a board of Australian Premier League players and Darren
// Moore answers for it — Jamaican, never an answer to that board, fitted to
// it purely by having played in the same league. The guess is then ACCOUNTED
// FOR by somebody nobody meant: no lookup runs, the Moore the room was
// reaching for is never learned, and the chip stays red for good.
//
// knownForRound already refuses a candidate who does not fit the round. The
// gap is what "fit" is judged by: a hint is often a whole league, and a
// league is shared by hundreds of people who are not each other.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'namesake-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const rooms = await import('./gameRooms.ts')

function player(name: string, nationality: string, apps: number): number {
  const id = (sqlite
    .prepare(
      `INSERT INTO footballers (name, surname, wikipedia_url, nationality)
       VALUES (?, ?, ?, ?) RETURNING id`,
    )
    .get(
      name, name.split(' ').at(-1),
      `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}_ns`, nationality,
    ) as { id: number }).id
  sqlite
    .prepare(
      `INSERT INTO career_statistics
         (footballer_id, club, division, league, season, league_apps, league_goals,
          total_apps, total_goals)
       VALUES (?, 'Testville', 'Premier League', 'Premier League', '2005-06', ?, 0, ?, 0)`,
    )
    .run(id, apps, apps)
  return id
}

// The board: Australians, by Premier League appearances.
for (const [i, name] of [
  'Mark Schwarzer', 'Lucas Neill', 'Harry Kewell', 'Brett Emerton', 'Mark Viduka',
  'Tim Cahill', 'Mark Bosnich', 'Stan Lazaridis', 'Mile Jedinak', 'Robbie Slater',
].entries()) player(name, 'Australia', 500 - i * 40)

// The namesake. Jamaican, so never an answer to this board — and a Premier
// League career, so he satisfies the only hint the round has to offer.
player('Darren Moore', 'Jamaica', 300)

const roundId = (sqlite
  .prepare(
    `INSERT INTO tenable_rounds (category, type, params, metric, title, answer_count)
     VALUES ('football', 'nationality', ?, 'apps', 'Australian Premier League players (most appearances)', 10)
     RETURNING id`,
  )
  .get(JSON.stringify({ league: 'Premier League', nationality: 'Australia' })) as { id: number }).id

let n = 0
function round() {
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get(`namesake-${++n}@example.com`) as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const host = rooms.participantsOf(room.id)[0]
  const inst = rooms.freezeRound(room.id, roundId)
  rooms.startRound(room.id, inst.id)
  return { host, inst }
}

test('the board is the Australians, and the namesake is not on it', () => {
  const { inst } = round()
  const names = sqlite
    .prepare('SELECT name FROM game_round_answers WHERE instance_id = ? AND on_board = 1 ORDER BY rank')
    .all(inst.id) as { name: string }[]
  assert.equal(names.length, 10)
  assert.ok(!names.some((r) => r.name === 'Darren Moore'))
})

test('a name a stranger answers for is still looked up', () => {
  const { host, inst } = round()
  const r = rooms.submitGuess(inst.id, host, 'ns1', 'Moore')

  assert.equal(r.verdict, 'miss')
  // The stranger is still named, which is the useful half of the answer:
  // the spelling was fine and somebody of that name is real.
  assert.equal(r.known, 'Darren Moore')
  // And the lookup runs anyway, which is the half that was missing. Without
  // it nobody ever goes to find the Craig Moore the room actually meant.
  assert.equal(r.checking, true)

  const queued = sqlite
    .prepare("SELECT status FROM game_guess_reviews WHERE instance_id = ? AND raw_norm = ?")
    .get(inst.id, 'moore') as { status: string } | undefined
  assert.ok(queued, 'the name is queued for review')
})

test('a name the round does answer for is not looked up', () => {
  // Darren Moore is a real answer to a round he belongs to, so there is
  // nothing to go and find. Only the board refusing him is news.
  const { host, inst } = round()
  const r = rooms.submitGuess(inst.id, host, 'ns2', 'Schwarzer')
  assert.equal(r.verdict, 'hit')
  assert.equal(r.checking, false)
})
