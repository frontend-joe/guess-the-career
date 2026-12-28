import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// League One is a league the rounds ask ABOUT, and not one that qualifies a
// club for a round of its own.
//
// "League One players named Danny" is a question a room can play. "Most
// appearances for Accrington Stanley" is a board of strangers: a club that has
// never been above the third tier is here only through whichever of its men
// happened to be scraped for some other reason. So the league joins the league
// rounds and leaves the club list — and the club NAMES, which are counted off
// that same list — exactly where they were.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'leagueone-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()

const { candidatesForType } = await import('./tenable.ts')

let order = 0
function player(name: string, club: string, league: string, apps: number): void {
  const id = (sqlite
    .prepare(
      `INSERT INTO footballers (name, first_name, surname, wikipedia_url, nationality, position)
       VALUES (?, 'Danny', ?, ?, 'England', 'Striker') RETURNING id`,
    )
    .get(name, name.split(' ').pop(), `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}`) as {
    id: number
  }).id
  sqlite
    .prepare(
      `INSERT INTO career_statistics
         (footballer_id, sort_order, club, season, division, league, league_apps, league_goals, total_apps, total_goals)
       VALUES (?, ?, ?, '2015–16', ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, order++, club, league, league, apps, apps, apps, apps)
}

// Twelve men at a third-tier club, and twelve at a Championship one, so each
// side has enough for a board if anything will give it one.
for (let i = 0; i < 12; i++) {
  player(`Danny Third ${String(i).padStart(2, '0')}`, 'Thirdtown', 'League One', 300 - i)
  player(`Danny Second ${String(i).padStart(2, '0')}`, 'Secondtown', 'EFL Championship', 200 - i)
}

const titles = (type: string) =>
  candidatesForType(type).map((c) => c.title)
const params = (type: string) =>
  candidatesForType(type).map((c) => JSON.stringify(c.params))

test('a league board can be about League One', () => {
  assert.ok(titles('league').some((t) => t.startsWith('League One players')))
})

test('and so can the rounds hung off a league', () => {
  assert.ok(titles('first-name').some((t) => t.startsWith('League One players named Danny')))
  assert.ok(titles('nationality').some((t) => t.includes('League One')))
})

test('a club with only League One behind it still gets no club round', () => {
  assert.ok(!params('club').some((p) => p.includes('Thirdtown')))
  assert.ok(params('club').some((p) => p.includes('Secondtown')))
})

test("and League One is a club's own league, not somewhere else it played", () => {
  // Thirdtown has no club round at all, so the pair that would have to be
  // checked is Secondtown's: a Championship club asked about the Championship
  // is the club round wearing a hat, and so is a League One club asked about
  // League One.
  assert.ok(!params('club-league').some((p) => p.includes('Thirdtown')))
})
