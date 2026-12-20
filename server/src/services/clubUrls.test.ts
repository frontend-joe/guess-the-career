import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Why a club's article URL has to survive a rebuild.
//
// rebuildClubs derives the URL from MIN(club_wikipedia_url) across a club's
// stints, and MIN is lexicographic — "Liverpool_F.C" sorts before
// "Liverpool_F.C.". Where any player's article has linked the club under a
// redirect, the truncated spelling wins. It still opens the club's page, so
// nothing looks wrong; it builds a season title that 404s, which is how
// Liverpool, Spurs, West Ham and Leeds ended up with no squad numbers.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'club-urls-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const { rebuildClubs } = await import('./clubs.ts')

function stint(footballerId: number, club: string, url: string, order = 0): void {
  sqlite
    .prepare(
      `INSERT INTO career_stints
         (footballer_id, sort_order, years, club, club_wikipedia_url, stint_type)
       VALUES (?, ?, '2020–2024', ?, ?, 'senior')`,
    )
    .run(footballerId, order, club, url)
}

function footballer(name: string): number {
  return (sqlite
    .prepare(
      `INSERT INTO footballers (name, wikipedia_url) VALUES (?, ?) RETURNING id`,
    )
    .get(name, `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}`) as { id: number }).id
}

function urlOf(club: string): string | null {
  return (sqlite
    .prepare(`SELECT wikipedia_url AS u FROM clubs WHERE name = ?`)
    .get(club) as { u: string | null } | undefined)?.u ?? null
}

const TRUNCATED = 'https://en.wikipedia.org/wiki/Liverpool_F.C'
const CANONICAL = 'https://en.wikipedia.org/wiki/Liverpool_F.C.'

test('the trigger takes the first spelling it sees and never looks again', () => {
  // Two players, two spellings of the same club, and the one that happened to
  // be scraped first decides the club forever: the trigger only fills a URL
  // that is null. Here the truncated one lands first.
  stint(footballer('Player One'), 'Liverpool', TRUNCATED)
  stint(footballer('Player Two'), 'Liverpool', CANONICAL)
  assert.equal(urlOf('Liverpool'), TRUNCATED)
})

test('and the rebuild picks it too, by sorting strings', () => {
  // MIN is lexicographic, so the shorter spelling wins outright whatever
  // order the stints went in. Cleared first, because a URL already on the
  // club now outlives the rebuild — which is the next test.
  sqlite.prepare(`UPDATE clubs SET wikipedia_url = NULL`).run()
  rebuildClubs()
  assert.equal(urlOf('Liverpool'), TRUNCATED)
})

test('a URL already on the club outlives the rebuild', () => {
  // What the club-urls backfill resolves against Wikipedia must not be
  // undone by the next rebuild, or the fix lasts until something calls it.
  sqlite.prepare(`UPDATE clubs SET wikipedia_url = ? WHERE name = ?`).run(CANONICAL, 'Liverpool')
  rebuildClubs()
  assert.equal(urlOf('Liverpool'), CANONICAL)

  // And again, because the failure mode here is a slow one: the first
  // rebuild after a fix is the one nobody watches.
  rebuildClubs()
  assert.equal(urlOf('Liverpool'), CANONICAL)
})

test('a club nobody has resolved yet still gets one', () => {
  // Preserving what we hold must not stop a new club from being given the
  // URL its stints know about.
  stint(footballer('Player Three'), 'Everton', 'https://en.wikipedia.org/wiki/Everton_F.C.')
  rebuildClubs()
  assert.equal(urlOf('Everton'), 'https://en.wikipedia.org/wiki/Everton_F.C.')
})
