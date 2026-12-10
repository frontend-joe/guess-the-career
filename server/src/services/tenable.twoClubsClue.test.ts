import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Which of the two clubs he played more for is a clue, not a restatement.
//
// A round that names ONE club gets no club clue for its own players, and
// rightly: "Arsenal" on an Arsenal board is the question read back. A round
// that names TWO is a different question. Everybody on "Leeds United and
// Newcastle United players" turned out for both, so the one they turned out
// for MOST is the half of the question still to be chosen between — and on a
// board of men who all share the same two clubs it is the best clue there is.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'twoclubsclue-test-')), 'db.sqlite')

const { runMigrations } = await import('../db/client.ts')
runMigrations()

const { clueForBoard } = await import('./tenable.ts')

const LEEDS = 'https://en.wikipedia.org/wiki/Leeds_United_F.C.'

test('a two-club round says which of the two he played most for', () => {
  const params = { clubA: 'Leeds United', clubB: 'Newcastle United' }

  const leeds = clueForBoard('two-clubs', params, { club: 'Leeds United', clubWikiUrl: LEEDS })
  assert.equal(leeds.club, 'Leeds United')
  assert.equal(leeds.clubWikiUrl, LEEDS)

  const newcastle = clueForBoard('two-clubs', params, { club: 'Newcastle United', clubWikiUrl: null })
  assert.equal(newcastle.club, 'Newcastle United')

  // A third club was never suppressed and still is not: James Milner's most
  // appearances are Liverpool's, and that is as good a clue as ever.
  const third = clueForBoard('two-clubs', params, { club: 'Liverpool', clubWikiUrl: null })
  assert.equal(third.club, 'Liverpool')

  // Spelled another way, it is still one of the two named clubs — and still
  // kept, because this round names two.
  const alias = clueForBoard('two-clubs', { clubA: 'Leeds Utd', clubB: 'Newcastle United' }, {
    club: 'Leeds United',
    clubWikiUrl: LEEDS,
  })
  assert.equal(alias.club, 'Leeds United')
})

test('a one-club round still does not restate its own club', () => {
  const own = clueForBoard('club', { club: 'Leeds United' }, { club: 'Leeds United', clubWikiUrl: LEEDS })
  assert.equal(own.club, null)
  assert.equal(own.clubWikiUrl, null)

  const elsewhere = clueForBoard('club', { club: 'Leeds United' }, { club: 'Liverpool', clubWikiUrl: null })
  assert.equal(elsewhere.club, 'Liverpool')
})
