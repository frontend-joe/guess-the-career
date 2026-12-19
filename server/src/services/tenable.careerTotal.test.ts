import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// What a career is on the one board that names no league and no club.
//
// "Footballers named Thomas (most career appearances)" counted only the six
// divisions the rest of the game is built from, which made Thomas Vermaelen a
// 153-appearance footballer with six years at Ajax struck out. It now takes
// whichever of the two sources says more — the season-by-season table where it
// exists, the infobox where it does not.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'career-total-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const tenable = await import('./tenable.ts')

function player(name: string, first: string, surname: string): number {
  return (sqlite
    .prepare(
      `INSERT INTO footballers (name, first_name, surname, wikipedia_url, nationality)
       VALUES (?, ?, ?, ?, 'Belgium') RETURNING id`,
    )
    .get(name, first, surname, `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}`) as {
    id: number
  }).id
}

function season(
  id: number, club: string, league: string, apps: number, total: number,
): void {
  sqlite
    .prepare(
      `INSERT INTO career_statistics
         (footballer_id, club, division, league, season, league_apps, league_goals,
          total_apps, total_goals)
       VALUES (?, ?, ?, ?, '2010-11', ?, 0, ?, 0)`,
    )
    .run(id, club, league, league, apps, total)
}

function stint(id: number, order: number, club: string, apps: number, type = 'senior'): void {
  sqlite
    .prepare(
      `INSERT INTO career_stints (footballer_id, sort_order, years, club, apps, goals, stint_type)
       VALUES (?, ?, '2010-2014', ?, ?, 0, ?)`,
    )
    .run(id, order, club, apps, type)
}

// A career that straddles the allow-list: England and Spain count, the
// Netherlands and Japan did not.
const vermaelen = player('Thomas Vermaelen', 'Thomas', 'Vermaelen')
season(vermaelen, 'Ajax', 'Eredivisie', 97, 133)
season(vermaelen, 'Arsenal', 'Premier League', 110, 150)
season(vermaelen, 'Barcelona', 'La Liga', 34, 53)
season(vermaelen, 'Vissel Kobe', 'J1 League', 45, 58)

// No season-by-season table at all — the infobox is everything he has.
const partey = player('Thomas Partey', 'Thomas', 'Partey')
stint(partey, 0, 'Atlético Madrid', 188)
stint(partey, 1, 'Arsenal', 100)
stint(partey, 2, 'Ghana', 50, 'international')

// Enough namesakes to clear the minimum for a round of ten.
for (let i = 0; i < 9; i++) {
  const id = player(`Thomas Filler${i}`, 'Thomas', `Filler${i}`)
  season(id, 'Arsenal', 'Premier League', 10 + i, 10 + i)
}

function board(): { name: string; value: number }[] {
  return tenable
    .answersForRound('surname', { surname: 'Thomas' }, 'apps', 50)
    .map((a) => ({ name: a.name, value: a.value as number }))
}

test('a career nobody scoped counts every competition the table knows', () => {
  const row = board().find((r) => r.name === 'Thomas Vermaelen')
  // 133 + 150 + 53 + 58, not the 150 + 53 the allow-list used to leave him.
  assert.equal(row?.value, 394)
})

test('a player with no season table is counted from his infobox, not at nought', () => {
  const row = board().find((r) => r.name === 'Thomas Partey')
  assert.equal(row?.value, 288)
})

test('international caps are not a club career', () => {
  // 188 + 100 only. The 50 for Ghana is a different stint_type.
  assert.ok((board().find((r) => r.name === 'Thomas Partey')?.value ?? 0) < 300)
})

test('the name is offered as a round at all', () => {
  const found = tenable
    .candidatesForType('surname')
    .some((c) => c.params.surname === 'Thomas')
  assert.ok(found)
})
