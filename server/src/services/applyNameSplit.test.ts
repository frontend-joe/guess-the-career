import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Whether a rescrape is allowed to rewrite a confirmed name split.
//
// The board that forced this: "La Liga players, surnames starting R (most
// appearances)". Raúl has 550 of them and was not on it, because his row was
// confirmed with first_name and surname both empty — and a surname round
// reads the first letter of the surname, so an empty one matches no letter at
// all. The confirmed flag then made it permanent: a full rescrape saw
// `confirmed` and left the blank exactly where it found it.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'split-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const { applyNameSplit } = await import('./footballers.ts')

function insert(name: string, opts: {
  confirmed?: number
  first?: string | null
  surname?: string | null
} = {}): number {
  return (sqlite
    .prepare(
      `INSERT INTO footballers (name, wikipedia_url, nationality, first_name, surname, name_confirmed)
       VALUES (?, ?, 'Spain', ?, ?, ?) RETURNING id`,
    )
    .get(
      name,
      `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}_${Math.random()}`,
      opts.first ?? null,
      opts.surname ?? null,
      opts.confirmed ?? 0,
    ) as { id: number }).id
}

const splitOf = (id: number) =>
  sqlite.prepare('SELECT first_name, surname FROM footballers WHERE id = ?').get(id) as {
    first_name: string | null
    surname: string | null
  }

test('a confirmed split is left alone, which is the point of confirming one', async () => {
  // Deliberately NOT what splitName would produce: the whole value of the
  // flag is that somebody looked and the scrape does not get a second
  // opinion.
  const id = insert('Alessandro Del Piero', { confirmed: 1, first: 'Alessandro', surname: 'Del Piero' })
  await applyNameSplit(id, 'Alessandro Del Piero', 'Italy')
  assert.deepEqual(splitOf(id), { first_name: 'Alessandro', surname: 'Del Piero' })
})

test('a confirmed split with no surname in it is repaired anyway', async () => {
  // Raúl's row. Confirmed, and empty, and therefore a decision about nobody.
  const id = insert('Raúl', { confirmed: 1, first: null, surname: null })
  await applyNameSplit(id, 'Raúl', 'Spain')
  // The mononym rule: the whole name is the surname, which is what puts him
  // back under R.
  assert.deepEqual(splitOf(id), { first_name: null, surname: 'Raúl' })
})

test('a confirmed surname of only spaces counts as no surname', async () => {
  const id = insert('Ronaldinho', { confirmed: 1, first: null, surname: '   ' })
  await applyNameSplit(id, 'Ronaldinho', 'Brazil')
  assert.equal(splitOf(id).surname, 'Ronaldinho')
})

test('an unconfirmed split is recomputed as it always was', async () => {
  const id = insert('Sergio Ramos')
  await applyNameSplit(id, 'Sergio Ramos', 'Spain')
  assert.deepEqual(splitOf(id), { first_name: 'Sergio', surname: 'Ramos' })
})

test('a repaired row keeps a first name where the name has one', async () => {
  // Blankness is what is not preserved — not the confirmation's other
  // content, and not the ordinary rules.
  const id = insert('José Antonio Reyes', { confirmed: 1, first: null, surname: null })
  await applyNameSplit(id, 'José Antonio Reyes', 'Spain')
  assert.equal(splitOf(id).surname, 'Reyes')
})
