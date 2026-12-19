import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The order a shortlist is tried in, and why the club decides it.
//
// A bare surname is the normal thing to shout at a board, and it is the one
// kind of guess Wikipedia's search is worst at: every namesake in the world
// matches it equally. The round knows which club it is about, and until this
// that fact was used to filter candidates after scraping them and never to
// put the right one within reach of the five-candidate budget.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'hint-order-test-')), 'db.sqlite')

const { runMigrations } = await import('../db/client.ts')
runMigrations()

const { hintedFirst, exactTitleFirst } = await import('./playerImport.ts')

// The real shortlist for "Jorgensen" on a Huddersfield Town board, in the
// order the searches returned it. Zanka is seventh of eleven; the budget is
// five.
const JORGENSENS = [
  'Jorgensen',
  'Thomas Jørgensen',
  'Kasper Jørgensen (footballer)',
  'Mathias Jørgensen (footballer, born 2000)',
  'Martin Jørgensen',
  'Filip Jörgensen',
  'Mathias Jørgensen',
  'Christine Jorgensen',
  'Ted Jorgensen',
  'Carl Jorgensen',
]

test('the man the club’s own search found comes before the namesakes', () => {
  const titles = [...JORGENSENS]
  // What "Jorgensen Huddersfield Town" actually answers.
  hintedFirst(titles, new Set(['Mathias Jørgensen']))

  assert.equal(titles[0], 'Mathias Jørgensen')
  assert.ok(titles.slice(0, 5).includes('Mathias Jørgensen'))
})

test('a title spelled exactly as typed still outranks the club', () => {
  const titles = [...JORGENSENS]
  hintedFirst(titles, new Set(['Mathias Jørgensen']))
  exactTitleFirst(titles, 'Jorgensen')

  assert.equal(titles[0], 'Jorgensen')
  // And the club's answer is right behind it, not seventh.
  assert.equal(titles[1], 'Mathias Jørgensen')
})

test('everything else keeps the order the searches gave it', () => {
  const titles = [...JORGENSENS]
  hintedFirst(titles, new Set(['Mathias Jørgensen']))

  assert.deepEqual(
    titles.slice(1),
    JORGENSENS.filter((t) => t !== 'Mathias Jørgensen'),
  )
})

test('no hint reorders nothing', () => {
  const titles = [...JORGENSENS]
  hintedFirst(titles, new Set())
  assert.deepEqual(titles, JORGENSENS)
})
