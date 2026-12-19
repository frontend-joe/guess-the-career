import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// A round whose question is a name can be answered with its own question.
//
// "Footballers named Johnson" is a board of ten Johnsons, so the sweep — which
// is right when "Cole" takes the Coles out of a board of C surnames — handed
// over nine slots at once for the word printed above them. Here the word
// distinguishes nobody, so it is a miss.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'ownname-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()

const rooms = await import('./gameRooms.ts')

const APPS = [300, 290, 280, 270, 260, 250, 240, 230, 220, 210]
const FIRSTS = [
  'Bradley', 'Andrew', 'Glen', 'Daniel', 'Roger',
  'Damien', 'Brennan', 'Michael', 'Simon', 'Oliver',
]

FIRSTS.forEach((first, i) => {
  const name = `${first} Johnson`
  const id = (sqlite
    .prepare(
      `INSERT INTO footballers (name, first_name, surname, wikipedia_url, nationality)
       VALUES (?, ?, 'Johnson', ?, 'England') RETURNING id`,
    )
    .get(name, first, `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}`) as { id: number }).id
  sqlite
    .prepare(
      `INSERT INTO career_statistics
         (footballer_id, club, division, league, season, league_apps, league_goals)
       VALUES (?, 'Johnsonville', 'Premier League', 'Premier League', '2020-21', ?, 0)`,
    )
    .run(id, APPS[i])
})

function roundOf(type: string, params: Record<string, string>, title: string): number {
  return (sqlite
    .prepare(
      `INSERT INTO tenable_rounds (category, type, params, metric, title, answer_count)
       VALUES ('football', ?, ?, 'apps', ?, 10) RETURNING id`,
    )
    .get(type, JSON.stringify(params), title) as { id: number }).id
}

const careerRound = roundOf('surname', { surname: 'Johnson' },
  'Footballers named Johnson (most career appearances)')
const leagueRound = roundOf('first-name', { league: 'Premier League', firstName: 'Johnson' },
  'Premier League players named Johnson (most appearances)')
const clubRound = roundOf('club', { club: 'Johnsonville' },
  'Johnsonville players (most appearances)')

let seq = 0
function liveRound(roundId: number) {
  seq += 1
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get(`ownname-host${seq}@example.com`) as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const host = rooms.participantsOf(room.id)[0]
  const inst = rooms.freezeRound(room.id, roundId)
  rooms.startRound(room.id, inst.id)
  return { room, host, inst }
}

test('the round’s own name takes nothing, not even one slot', () => {
  const { host, inst } = liveRound(careerRound)
  const r = rooms.submitGuess(inst.id, host, 'g1', 'Johnson')
  assert.equal(r.verdict, 'miss')
  assert.equal(r.swept.length, 0, 'a word nobody can be told apart by wins no slots')
  assert.equal(r.rank, null)
})

test('naming a man on that board still works', () => {
  const { host, inst } = liveRound(careerRound)
  const r = rooms.submitGuess(inst.id, host, 'g1', 'Bradley Johnson')
  assert.equal(r.verdict, 'hit')
  assert.equal(r.swept.length, 1, 'the first name tells him from the other nine')
})

test('case and accents do not get round it', () => {
  const { host, inst } = liveRound(careerRound)
  assert.equal(rooms.submitGuess(inst.id, host, 'g1', '  jOhNsOn ').verdict, 'miss')
})

test('the league-bound name round is guarded on its own param', () => {
  const { host, inst } = liveRound(leagueRound)
  assert.equal(rooms.submitGuess(inst.id, host, 'g1', 'Johnson').verdict, 'miss')
})

test('every other round still lets a surname sweep', () => {
  const { host, inst } = liveRound(clubRound)
  const r = rooms.submitGuess(inst.id, host, 'g1', 'Johnson')
  assert.equal(r.verdict, 'hit')
  assert.ok(r.swept.length > 1, 'a board of Johnsonville is not a board about the word Johnson')
})

test('the first name alone names the man — the surname is the question', () => {
  const { host, inst } = liveRound(careerRound)
  const r = rooms.submitGuess(inst.id, host, 'g1', 'Bradley')
  assert.equal(r.verdict, 'hit')
  assert.equal(r.name, 'Bradley Johnson')
  assert.equal(r.swept.length, 1, 'one Bradley on the board, one slot')
})

test('the full name still works, and is not a second answer', () => {
  const { host, inst } = liveRound(careerRound)
  assert.equal(rooms.submitGuess(inst.id, host, 'g1', 'Glen').verdict, 'hit')
  assert.equal(rooms.submitGuess(inst.id, host, 'g2', 'Glen Johnson').verdict, 'duplicate')
})

test('on the league round the half that is left is the one that names him', () => {
  const { host, inst } = liveRound(leagueRound)
  const r = rooms.submitGuess(inst.id, host, 'g1', 'Damien')
  assert.equal(r.verdict, 'hit')
  assert.equal(r.name, 'Damien Johnson')
})

test('a first name wins no slots on a round that is not about a name', () => {
  const { host, inst } = liveRound(clubRound)
  assert.equal(rooms.submitGuess(inst.id, host, 'g1', 'Bradley').verdict, 'miss')
})
