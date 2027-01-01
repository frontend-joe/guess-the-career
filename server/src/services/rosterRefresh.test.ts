import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// When the roster counts as out of date. Both halves of this failed silently
// in the obvious implementation: a due date computed off the wrong side of a
// window leaves the roster a season behind, and asking the NEWEST row how
// fresh the roster is calls a half-finished import done.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'roster-fresh-')), 'db.sqlite')
const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const { lastRefreshDue, rosterIsStale } = await import('./rosterImport.ts')

const at = (iso: string) => new Date(`${iso}T12:00:00Z`)

let q = 0
function row(refreshedAt: string): void {
  q += 1
  sqlite
    .prepare(
      `INSERT INTO football_roster
         (qid, name, name_norm, surname_norm, wikipedia_url, sex, refreshed_at)
       VALUES (?, 'A Player', 'a player', 'player', ?, 'male', ?)`,
    )
    .run(`Q${q}`, `https://en.wikipedia.org/wiki/P${q}`, refreshedAt)
}

test('the due date is the last window to close, not the nearest one', () => {
  // Mid-season, after January: February is behind us and is what we owe.
  assert.equal(lastRefreshDue(at('2027-03-15')), '2027-02-01')
  // Pre-season, before the summer window shuts: still February's.
  assert.equal(lastRefreshDue(at('2027-07-31')), '2027-02-01')
  // The day the summer window closes, September becomes the debt.
  assert.equal(lastRefreshDue(at('2027-09-01')), '2027-09-01')
  assert.equal(lastRefreshDue(at('2027-12-20')), '2027-09-01')
  // January is the trap: the last window to CLOSE was last September, and
  // reaching for this year's would call a correct roster stale every January.
  assert.equal(lastRefreshDue(at('2027-01-10')), '2026-09-01')
})

test('an empty roster is not stale, it is absent', () => {
  // Nothing imported is a different state from something out of date, and the
  // gate already abstains on it. Calling it stale would start a 179-slice
  // Wikidata walk on every fresh database, including every test run.
  assert.equal(rosterIsStale(at('2027-03-15')), false)
})

test('a roster imported since the last window close is fresh', () => {
  row('2027-02-03')
  assert.equal(rosterIsStale(at('2027-03-15')), false)
})

test('a half-finished import is stale, however recent its newest row', () => {
  // The run that died: rows from last year beside rows from this morning.
  // Asking the newest row would call this done and leave the hole for a
  // season, so the question is asked of the oldest.
  row('2027-03-14')
  row('2026-09-02')
  assert.equal(rosterIsStale(at('2027-03-15')), true)
})
