import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// A club's men, measured in somebody else's league.
//
// "Barcelona players with the most Premier League goals" is not a Barcelona
// question and not a Premier League question. It is a question about where
// careers went, and the only way to be wrong about it is to answer with the
// league the club actually plays in.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'clubleague-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()

const { answersForRound, candidatesForType } = await import('./tenable.ts')

function player(name: string): number {
  return (sqlite
    .prepare(
      `INSERT INTO footballers (name, surname, wikipedia_url, nationality, position)
       VALUES (?, ?, ?, 'Spain', 'Forward') RETURNING id`,
    )
    .get(name, name.split(' ').pop(), `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}`) as {
    id: number
  }).id
}

let order = 0
function stat(id: number, club: string, league: string, apps: number, goals: number): void {
  sqlite
    .prepare(
      `INSERT INTO career_statistics
         (footballer_id, sort_order, club, season, division, league, league_apps, league_goals, total_apps, total_goals)
       VALUES (?, ?, ?, '2015–16', ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, order++, club, league, league, apps, goals, apps, goals)
}

// Twelve men who played for Barcelona in La Liga and then scored in England,
// each one goal apart so the ranking is unambiguous. Twelve because a round
// is only offered once the pool is ten deep, and two spare prove the cut.
for (let i = 0; i < 12; i++) {
  const id = player(`Test Crosser ${String(i).padStart(2, '0')}`)
  stat(id, 'Barcelona', 'La Liga', 50, 20)
  stat(id, 'Everton', 'Premier League', 60, 30 - i)
}

// Barcelona and nowhere else. Belongs on the club board, has no business on
// this one — his goals were all scored in the league the question excludes.
const homebody = player('Test Homebody')
stat(homebody, 'Barcelona', 'La Liga', 300, 200)

// Everton and nowhere else. The league is right and the club is wrong, which
// is the other half of the join.
const stayedPut = player('Test Stayed Put')
stat(stayedPut, 'Everton', 'Premier League', 300, 200)

const board = answersForRound('club-league', { club: 'Barcelona', league: 'Premier League' }, 'goals', 10)

test('a club round scored in a league the club never played in', () => {
  assert.equal(board.length, 10)
  assert.equal(board[0].name, 'Test Crosser 00')
  assert.equal(board[0].value, 30)
  assert.equal(board[9].value, 21)
})

test('the goals counted are the ones scored in that league, not for that club', () => {
  const names = board.map((a) => a.name)
  // 200 goals for Barcelona, none of them in England.
  assert.ok(!names.includes('Test Homebody'))
})

test('a man who never played for the club is not on the club\'s board', () => {
  assert.ok(!board.map((a) => a.name).includes('Test Stayed Put'))
})

test("a club is never asked about its own league", () => {
  const offered = candidatesForType('club-league')
    .filter((c) => c.params.club === 'Barcelona')
    .map((c) => c.params.league)
  assert.ok(offered.includes('Premier League'))
  assert.ok(!offered.includes('La Liga'))
})
