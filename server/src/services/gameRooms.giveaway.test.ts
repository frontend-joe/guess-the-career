import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// "Players with a colour in their name" was won with three words: Green took
// four slots, White four and Black two. The colour is the question, so the
// rest of the name is what names a player.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'giveaway-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const rooms = await import('./gameRooms.ts')

const PLAYERS = [
  'Robert Green', 'Julian Green', 'Serginho Greene', 'Ben White', 'Joe White', 'Kingsley Black',
  'Tommy Black', 'Andre Gray', 'Gary Brown', 'Michael Brown', 'Michael Gray', 'Phil Whitehead',
  'Clayton Blackmore', 'Brown Ideye', 'Wes Brown',
]
PLAYERS.forEach((name, i) => {
  const [first, last] = name.split(' ')
  const { id } = sqlite
    .prepare(
      `INSERT INTO footballers (name, first_name, surname, wikipedia_url, nationality)
       VALUES (?, ?, ?, ?, 'England') RETURNING id`,
    )
    .get(name, first, last, `https://en.wikipedia.org/wiki/G${i}`) as { id: number }
  sqlite
    .prepare(
      `INSERT INTO career_statistics
         (footballer_id, club, division, league, season, league_apps, league_goals)
       VALUES (?, 'Town', 'Premier League', 'Premier League', '2020-21', ?, 0)`,
    )
    .run(id, 300 - i)
})
const roundId = (sqlite
  .prepare(
    `INSERT INTO tenable_rounds (category, type, params, metric, title, answer_count)
     VALUES ('football', 'random-list', '{"listId":"colour-names"}', 'goals', 'Colours', 15) RETURNING id`,
  )
  .get() as { id: number }).id

let seq = 0
function guesser() {
  seq += 1
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get(`giveaway${seq}@example.com`) as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const host = rooms.participantsOf(room.id)[0]
  const inst = rooms.freezeRound(room.id, roundId)
  rooms.startRound(room.id, inst.id)
  let n = 0
  return (raw: string) => rooms.submitGuess(inst.id, host, `g${++n}`, raw)
}

test('a colour on its own takes nothing, on the board or not', () => {
  const guess = guesser()
  for (const c of ['Green', ' WHITE ', 'Black', 'Gray', 'Grey', 'Silver', 'Blck']) {
    const r = guess(c)
    assert.equal(r.verdict, 'miss', c)
    assert.equal(r.checking, false, `${c} is not a player to look up`)
  }
})

test('the first name is the answer, and so is the whole name', () => {
  const guess = guesser()
  assert.deepEqual(guess('Kingsley').swept, ['Kingsley Black'])
  assert.deepEqual(guess('Ben White').swept, ['Ben White'])
  assert.deepEqual(guess('Phil').swept, ['Phil Whitehead'])
  assert.equal(guess('Kingsley Black').verdict, 'duplicate')
})

test('a first name one slip from a colour is a first name', () => {
  assert.deepEqual(guesser()('Gary').swept, ['Gary Brown'])
})

test('two players sharing a first name both go up', () => {
  assert.deepEqual(guesser()('Michael').swept.sort(), ['Michael Brown', 'Michael Gray'])
})

test('a surname that says more than the colour still counts', () => {
  const guess = guesser()
  assert.deepEqual(guess('Blackmore').swept, ['Clayton Blackmore'])
  assert.deepEqual(guess('Greene').swept, ['Serginho Greene'])
  assert.deepEqual(guess('Ideye').swept, ['Brown Ideye'])
})
