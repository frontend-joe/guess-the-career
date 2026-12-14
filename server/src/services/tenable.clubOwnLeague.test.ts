import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// "Foggia players (most Serie A goals)" is not a cross-career question. Foggia
// played in Serie A; the round is the plain club round wearing a hat, and it
// only ever existed because the evidence that Foggia had been there lives
// mostly in career tables the database does not hold.
//
// So the test is about what counts as evidence, from both of the places that
// know: one player's career row, and the club's own season-by-season history.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'ownleague-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()

const { candidatesForType } = await import('./tenable.ts')

function player(name: string): number {
  return (sqlite
    .prepare(
      `INSERT INTO footballers (name, surname, wikipedia_url, nationality, position)
       VALUES (?, ?, ?, 'Italy', 'Forward') RETURNING id`,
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

function season(club: string, year: number, league: string): void {
  sqlite
    .prepare(
      `INSERT INTO club_seasons (club, season, season_year, division_raw, league)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(club, `${year}–${String(year + 1).slice(2)}`, year, league, league)
}

// Three clubs, each with twelve men who went on to score in England, so each
// one has a Premier League board to offer if nothing stops it.
for (const club of ['Testville', 'Seasonville', 'Awayville']) {
  for (let i = 0; i < 12; i++) {
    const id = player(`${club} Man ${String(i).padStart(2, '0')}`)
    stat(id, club, 'Serie A', 50, 20)
    stat(id, 'Everton', 'Premier League', 60, 30 - i)
  }
}

// ONE man's career table says Testville were in the Premier League. That is
// the whole of the evidence, and it used to be two short of being believed.
const signori = (sqlite
  .prepare(`SELECT id FROM footballers WHERE name = 'Testville Man 00'`)
  .get() as { id: number }).id
stat(signori, 'Testville', 'Premier League', 10, 1)

// Nobody's career table mentions Seasonville in England at all. The club's own
// history does, which is a source that owes nothing to which players we hold —
// and it is how Barnsley, Swindon, Luton and Huddersfield were reached.
season('Seasonville', 1997, 'Premier League')

const offered = (club: string) =>
  candidatesForType('club-league')
    .filter((c) => c.params.club === club)
    .map((c) => c.params.league)

test('one career row is enough to say a club played in a league', () => {
  assert.ok(!offered('Testville').includes('Premier League'))
})

test("a club's own season history is enough on its own", () => {
  assert.ok(!offered('Seasonville').includes('Premier League'))
})

// The control, and the point of the round: a club with no connection to the
// league is still asked about it. Without this the fix could have been "offer
// nothing" and every test above would still pass.
test('a club that really never played there is still asked', () => {
  assert.ok(offered('Awayville').includes('Premier League'))
})

// Serie A is where all three clubs actually played, and no amount of the above
// should start offering it.
test('no club is asked about the league it played in', () => {
  for (const club of ['Testville', 'Seasonville', 'Awayville']) {
    assert.ok(!offered(club).includes('Serie A'), club)
  }
})
