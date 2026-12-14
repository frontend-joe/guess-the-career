import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Which club the clue names, on a board that has already named a league.
//
// Jean Beausejour, second on a Chilean Premier League round, came with the
// clue "Universidad de Chile" — the club he turned out for most, and a club
// that has never played a Premier League match. The room needed Birmingham
// or Wigan. A clue pointing at the wrong continent is worse than no clue.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'clueleague-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()

const { cluesForFootballers, leagueNamedBy } = await import('./tenable.ts')

function player(name: string): number {
  return (sqlite
    .prepare(
      `INSERT INTO footballers (name, surname, wikipedia_url, nationality, position)
       VALUES (?, ?, ?, 'Chile', 'Left wing-back') RETURNING id`,
    )
    .get(name, name.split(' ').pop(), `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}`) as {
    id: number
  }).id
}

let order = 0
function stat(id: number, club: string, league: string, apps: number): void {
  sqlite
    .prepare(
      `INSERT INTO career_statistics
         (footballer_id, sort_order, club, season, division, league, league_apps, league_goals, total_apps, total_goals)
       VALUES (?, ?, ?, '2012–13', ?, ?, ?, 0, ?, 0)`,
    )
    .run(id, order++, club, league, league, apps, apps)
}

function stint(id: number, club: string, apps: number): void {
  sqlite
    .prepare(
      `INSERT INTO career_stints (footballer_id, sort_order, years, club, apps, goals, stint_type)
       VALUES (?, ?, '2002–2021', ?, ?, 0, 'senior')`,
    )
    .run(id, order++, club, apps)
}

// Most of his career at home, a shorter stretch in England, and more of that
// stretch at one English club than the other.
const beausejour = player('Test Beausejour')
stint(beausejour, 'Universidad de Chile', 200)
stint(beausejour, 'Birmingham City', 60)
stint(beausejour, 'Wigan Athletic', 40)
stat(beausejour, 'Universidad de Chile', 'Primera División', 200)
stat(beausejour, 'Birmingham City', 'Premier League', 25)
stat(beausejour, 'Wigan Athletic', 'Premier League', 60)

// Never played in England at all. On a Premier League board he would carry a
// clue that is true and useless, so he carries none.
const homebody = player('Test Homebody')
stint(homebody, 'Colo-Colo', 300)
stat(homebody, 'Colo-Colo', 'Primera División', 300)

// No career-statistics table at all, which is true of roughly a quarter of
// players — Luis Suárez among them. The board ranks these men from their
// infobox spells, and the clue has to read the same way or it goes quiet on
// exactly the players a room most needs help with. club_seasons is what says
// which league a spell was played in.
const noTable = player('Test No Table')
stint(noTable, 'Universidad de Chile', 150)
stint(noTable, 'Newcastle United', 70)
for (const [club, year, league] of [
  ['Newcastle United', 2000, 'Premier League'],
  ['Newcastle United', 2001, 'Premier League'],
  ['Universidad de Chile', 2000, 'Primera División'],
] as [string, number, string][]) {
  sqlite
    .prepare(`INSERT INTO club_seasons (club, season_year, season, division_raw, league) VALUES (?, ?, ?, ?, ?)`)
    .run(club, year, `${year}–${String(year + 1).slice(2)}`, league, league)
}
sqlite
  .prepare(`UPDATE career_stints SET years = '2000–2002' WHERE footballer_id = ? AND club = ?`)
  .run(noTable, 'Newcastle United')

test('a league board names the club they played for in that league', () => {
  const clue = cluesForFootballers([beausejour], 'Premier League').get(beausejour)
  assert.equal(clue?.club, 'Wigan Athletic')
})

test('a board with no league in the question still names the club of the career', () => {
  const clue = cluesForFootballers([beausejour]).get(beausejour)
  assert.equal(clue?.club, 'Universidad de Chile')
})

test('no club at all beats a club that never played in the league', () => {
  const clue = cluesForFootballers([homebody], 'Premier League').get(homebody)
  assert.equal(clue?.club, null)
  // Everything else about him is still a clue.
  assert.equal(clue?.position, 'Left wing-back')
})

test('only the rounds whose question names a league ask for one', () => {
  assert.equal(leagueNamedBy('nationality', { nationality: 'Chile', league: 'Premier League' }), 'Premier League')
  assert.equal(leagueNamedBy('club-league', { club: 'Barcelona', league: 'Serie A' }), 'Serie A')
  // A club round names no league, so the career club is the right clue.
  assert.equal(leagueNamedBy('club', { club: 'Everton' }), null)
})

test('a man with no career table is still placed by his infobox', () => {
  const clue = cluesForFootballers([noTable], 'Premier League').get(noTable)
  assert.equal(clue?.club, 'Newcastle United')
})
