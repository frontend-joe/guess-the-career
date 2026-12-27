import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// What a club is called now, given what a round called it when it was picked.
//
// Rounds store the name, and the name is only the spelling the career tables
// used that day. "Birmingham" tipped to "Birmingham City" and eighty-four
// selected rounds quietly stopped deriving anybody — the host could load one
// and never start it.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'canonclub-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()

const { canonicalClubName } = await import('./tenable.ts')

const BLUES = 'https://en.wikipedia.org/wiki/Birmingham_City_F.C.'

function club(name: string, url: string | null): void {
  sqlite.prepare(`INSERT INTO clubs (name, wikipedia_url) VALUES (?, ?)`).run(name, url)
}

let order = 0
function player(name: string, club: string, apps: number): void {
  const id = (sqlite
    .prepare(
      `INSERT INTO footballers (name, surname, wikipedia_url, nationality, position)
       VALUES (?, ?, ?, 'England', 'Midfielder') RETURNING id`,
    )
    .get(name, name.split(' ').pop(), `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}`) as {
    id: number
  }).id
  sqlite
    .prepare(
      `INSERT INTO career_statistics
         (footballer_id, sort_order, club, season, division, league, league_apps, league_goals, total_apps, total_goals)
       VALUES (?, ?, ?, '2012–13', 'Premier League', 'Premier League', ?, 0, ?, 0)`,
    )
    .run(id, order++, club, apps, apps)
}

// Both spellings point at the one article, and the modern one carries more
// players — which is exactly how CLUB_BY_URL picks a winner.
club('Birmingham City', BLUES)
club('Birmingham', BLUES)
player('Test Zigic', 'Birmingham City', 100)
player('Test Hleb', 'Birmingham City', 30)
player('Test Bradford', 'Birmingham', 40)

test('the old name answers with the new one', () => {
  assert.equal(canonicalClubName('Birmingham'), 'Birmingham City')
})

test('the current name is left exactly as it is', () => {
  assert.equal(canonicalClubName('Birmingham City'), 'Birmingham City')
})

test('a club nobody has heard of keeps its name rather than becoming null', () => {
  // The right answer for a club that was deleted: hand back what you were
  // given, so the caller finds nothing rather than crashing on undefined.
  assert.equal(canonicalClubName('Hartlepool United'), 'Hartlepool United')
})
