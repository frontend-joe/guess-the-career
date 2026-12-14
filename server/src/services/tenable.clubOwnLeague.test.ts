import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// "Foggia players (most Serie A goals)" is not a question about where careers
// went. Foggia are a Serie A club and it is the plain club round wearing a
// hat. It only ever existed because the evidence that Foggia had been there
// lives mostly in career tables the database does not hold.
//
// The opposite mistake is worse and reachable from the same place: ONE row
// has Cristiano Lucarelli in the "Premier League" at Shakhtar Donetsk,
// meaning Ukraine's, and believing it would delete a board that is Willian,
// Kanchelskis and Fernandinho. So this is about telling a club's division
// from a mislabelled row, on identical evidence of one career table apiece.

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

// The club side of the join reads the infobox as well as the career table,
// which is the whole reason this bug exists: a club can have a full board of
// men and almost no career rows naming it.
function stint(id: number, club: string): void {
  sqlite
    .prepare(
      `INSERT INTO career_stints (footballer_id, sort_order, years, club, stint_type, apps, goals)
       VALUES (?, ?, '2012–2015', ?, 'senior', 60, 20)`,
    )
    .run(id, order++, club)
}

// Three clubs, each with twelve men on its books who went on to score in
// England, so each has a Premier League board to offer if nothing stops it.
for (const club of ['Foggiaville', 'Shakhtarville', 'Awayville']) {
  for (let i = 0; i < 12; i++) {
    const id = player(`${club} Man ${String(i).padStart(2, '0')}`)
    stint(id, club)
    stat(id, 'Everton', 'Premier League', 60, 30 - i)
  }
}

const man = (name: string) =>
  (sqlite.prepare(`SELECT id FROM footballers WHERE name = ?`).get(name) as { id: number }).id

// What the database knows about each club from a career table, which is the
// only thing the question "was this their league?" can be asked of.
//
// Foggiaville is the quarter of players with no table: two rows in all.
// Shakhtarville is well covered, twenty-four.
for (let i = 0; i < 2; i++) stat(man(`Foggiaville Man ${String(i).padStart(2, '0')}`), 'Foggiaville', 'Serie A', 40, 10)
for (let i = 0; i < 12; i++) {
  stat(man(`Shakhtarville Man ${String(i).padStart(2, '0')}`), 'Shakhtarville', 'Serie A', 40, 10)
  stat(man(`Shakhtarville Man ${String(i).padStart(2, '0')}`), 'Shakhtarville', 'Serie A', 40, 10)
  stat(man(`Awayville Man ${String(i).padStart(2, '0')}`), 'Awayville', 'Serie A', 40, 10)
  stat(man(`Awayville Man ${String(i).padStart(2, '0')}`), 'Awayville', 'Serie A', 40, 10)
}

// ONE man's career table says Foggiaville were in the Premier League, and it
// is a third of everything the database holds about them.
stat(man('Foggiaville Man 00'), 'Foggiaville', 'Premier League', 10, 1)

// The identical row — one man, one season — against a club we know
// twenty-four other things about.
stat(man('Shakhtarville Man 00'), 'Shakhtarville', 'Premier League', 10, 1)

const offered = (club: string) =>
  candidatesForType('club-league')
    .filter((c) => c.params.club === club)
    .map((c) => c.params.league)

test('a league that is a sixth of what we know about a club is the club\'s own', () => {
  assert.ok(!offered('Foggiaville').includes('Premier League'))
})

test('the same single row, against a club we know well, stays noise', () => {
  assert.ok(offered('Shakhtarville').includes('Premier League'))
})

// The control, and the point of the round: a club with no connection to the
// league is asked about it. Without this the fix could have been "offer
// nothing" and the first test above would still pass.
test('a club that really never played there is still asked', () => {
  assert.ok(offered('Awayville').includes('Premier League'))
})

// The original test, which the share is added to rather than replacing:
// three men saying so is still enough on its own, at any share. Two steps,
// because a test that only ever asserts a round is absent passes just as well
// when the round could never have existed.
test('three players saying so is still enough, whatever the share', () => {
  // A La Liga board for Awayville to have: every one of their men played in
  // Spain, for somebody else.
  for (let i = 0; i < 12; i++) {
    stat(man(`Awayville Man ${String(i).padStart(2, '0')}`), 'Villarreal', 'La Liga', 30, 12 - i)
  }
  assert.ok(offered('Awayville').includes('La Liga'))

  // Two of them did it at Awayville. Two rows in twenty-six is under the
  // share, and two men are under the count, so the round stands.
  for (let i = 0; i < 2; i++) {
    stat(man(`Awayville Man ${String(i).padStart(2, '0')}`), 'Awayville', 'La Liga', 10, 1)
  }
  assert.ok(offered('Awayville').includes('La Liga'))

  // The third man settles it, still nowhere near the share.
  stat(man('Awayville Man 02'), 'Awayville', 'La Liga', 10, 1)
  assert.ok(!offered('Awayville').includes('La Liga'))
})
