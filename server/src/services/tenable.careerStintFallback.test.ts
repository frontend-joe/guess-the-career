import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// A career round and a league round must agree about who had a career.
//
// Reported from a live game of "Footballers named Johnson": a guess at Seth
// Johnson came back red. Not a near miss — no rank at all, because he was in
// none of that round's pool. His Wikipedia article has no season-by-season
// table, so he has no career_statistics rows, and the league rounds have
// always read his infobox stints instead. He was seventh on "Premier League
// players named Johnson" with 114 appearances at the same moment. Four of the
// fifteen Johnsons in the database were in that state, Andy and one of the two
// Michaels among them.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'careerstint-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()

const { getType } = await import('./tenable.ts')

// Liverpool, in the Premier League for every year of the spell below, so the
// infobox stint can be resolved to a league we build rounds from.
for (let yr = 2006; yr <= 2012; yr++) {
  sqlite
    .prepare(
      `INSERT INTO club_seasons (club, season, season_year, division_raw, league)
       VALUES ('Liverpool', ?, ?, 'Premier League', 'Premier League')`,
    )
    .run(`${yr}-${String((yr + 1) % 100).padStart(2, '0')}`, yr)
}

function player(name: string, first: string, surname: string): number {
  return (sqlite
    .prepare(
      `INSERT INTO footballers (name, first_name, surname, wikipedia_url, nationality)
       VALUES (?, ?, ?, ?, 'England') RETURNING id`,
    )
    .get(name, first, surname, `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}`) as { id: number }).id
}

/** A player whose article HAS the season table. */
function tabled(name: string, first: string, surname: string, apps: number): number {
  const id = player(name, first, surname)
  sqlite
    .prepare(
      `INSERT INTO career_statistics
         (footballer_id, club, division, league, season, league_apps, league_goals)
       VALUES (?, 'Liverpool', 'Premier League', 'Premier League', '2010-11', ?, 0)`,
    )
    .run(id, apps)
  return id
}

/** A player with nothing but an infobox: the Seth Johnson shape. */
function infoboxOnly(name: string, first: string, surname: string, apps: number): number {
  const id = player(name, first, surname)
  sqlite
    .prepare(
      `INSERT INTO career_stints (footballer_id, club, years, apps, goals, stint_type, sort_order)
       VALUES (?, 'Liverpool', '2006–2012', ?, 0, 'senior', 0)`,
    )
    .run(id, apps)
  return id
}

const SURNAME = 'Stintson'
const TABLED = ['Alice', 'Bob', 'Carol', 'Dave', 'Erin', 'Frank', 'Grace', 'Heidi', 'Ivan']
TABLED.forEach((f, i) => tabled(`${f} ${SURNAME}`, f, SURNAME, 300 - i * 10))
infoboxOnly(`Seth ${SURNAME}`, 'Seth', SURNAME, 275)

const career = getType('surname')!
const league = getType('first-name')!

test('the infobox-only player is on the career board, not merely missing from it', () => {
  const board = career.answers({ surname: SURNAME }, 'apps', 10).map((a) => a.name)
  assert.ok(board.includes(`Seth ${SURNAME}`), `Seth is absent: ${board.join(', ')}`)
})

test('he lands where his appearances put him, not at the bottom', () => {
  const board = career.answers({ surname: SURNAME }, 'apps', 10)
  // 275 sits between Carol's 280 and Dave's 270.
  assert.equal(board[3].name, `Seth ${SURNAME}`)
  assert.equal(board[3].value, 275)
})

test('the career round and the league round hold the same people', () => {
  const careerNames = new Set(career.answers({ surname: SURNAME }, 'apps', 20).map((a) => a.name))
  const leagueNames = league
    .answers({ league: 'Premier League', firstName: SURNAME }, 'apps', 20)
    .map((a) => a.name)
  const missing = leagueNames.filter((n) => !careerNames.has(n))
  assert.deepEqual(missing, [], 'a career is a career on both boards')
})

test('he is a candidate too, so the round can be published with him in it', () => {
  const found = career
    .candidates('apps')
    .find((c) => c.params.surname === SURNAME)
  assert.ok(found, 'no candidate for the surname at all')
  assert.equal(found.answer_count, 10, 'ten of them, the infobox one included')
})
