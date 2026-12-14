import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// A guess whose every token is the same ordinary given name defeats the name
// filter, because every token matches everything. "Andre andre" is André
// André, who was on Porto's books as a boy — and the shortlist the resolver
// actually built for him, five deep and spent before the bare-name search was
// ever asked, is the first case below.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'exact-title-test-')), 'db.sqlite')

const { runMigrations } = await import('../db/client.ts')
runMigrations()

const { exactTitleFirst, titleMatchesName, stripDiacritics, searchQueriesFor } =
  await import('./playerImport.ts')
const parts_ = (name: string) => stripDiacritics(name).split(/\s+/).filter((p) => p.length > 2)

// The real shortlist, in the order the three searches produced it.
const ANDRE = [
  'André the Giant',
  'Peter Andre',
  'André Schürrle',
  'André Onana',
  'Andre Johnson',
  'André Silva (footballer, born 1995)',
  'André Villas-Boas',
  'André André',
]

test('every one of the wrong five really does pass the name filter', () => {
  // Otherwise the fix below would be aimed at a bug that is not there.
  for (const title of ANDRE.slice(0, 5)) {
    assert.equal(titleMatchesName(title, parts_('Andre andre')), true, title)
  }
})

test('the exact article is reached inside the five the resolver tries', () => {
  const ordered = exactTitleFirst([...ANDRE], 'Andre andre')
  assert.equal(ordered[0], 'André André')
  assert.ok(ordered.slice(0, 5).includes('André André'))
})

test('diacritics and case do not stop a title being the typed name', () => {
  assert.equal(exactTitleFirst(['Peter Andre', 'André André'], 'andre andre')[0], 'André André')
  assert.equal(exactTitleFirst(['Jorge Mendes', 'Mesut Özil'], 'Mesut Ozil')[0], 'Mesut Özil')
})

// The ordinary case, and the one that would be a regression: nothing is the
// typed name, so the search ranking is the only opinion there is and it must
// survive untouched.
test('no exact title leaves the search order exactly as it was', () => {
  const titles = ['Idrissa Gueye (footballer, born 1989)', 'Idrissa Gueye (footballer, born 2006)']
  assert.deepEqual(exactTitleFirst([...titles], 'Idrissa Gana Gueye'), titles)
})

// Reordering, never adding. A title the filter threw out is not in this list
// to begin with, and being an exact match cannot put it back.
test('an exact title still only ever moves within the shortlist', () => {
  const titles = ['André Schürrle', 'André Onana']
  assert.deepEqual(exactTitleFirst([...titles], 'Andre andre'), titles)
})

// A first name spelled wrong, where the misspelling is itself somebody's
// real article. "Callum Chambers" is an Australian rules footballer; the man
// who came through Southampton is Calum, one L. Every query built from the
// whole typed name returns the Australian and stops, so the shortlist never
// held a title for the typo rule to forgive.
test('the surname and the club are asked for as well as the whole name', () => {
  assert.deepEqual(
    searchQueriesFor('Callum chambers', 'Southampton').at(-1),
    'chambers Southampton footballer',
  )
  // No hint, nothing to narrow with, so the fourth query is not asked.
  assert.equal(searchQueriesFor('Callum chambers', '').length, 3)
  // A single name IS the surname, so the fourth would repeat the third.
  assert.equal(searchQueriesFor('Ronaldinho', 'Barcelona').length, 3)
  // The whole name still goes first: the fourth is an addition, not a
  // replacement, and a correctly spelled guess must not lose its best query.
  assert.equal(searchQueriesFor('Calum Chambers', 'Southampton')[0], 'Calum Chambers footballer')
})

// The typo rule was never the problem: it forgives this gladly once the
// article is in front of it.
test('one letter in a first name does not disqualify the article', () => {
  assert.equal(titleMatchesName('Calum Chambers', parts_('Callum chambers')), true)
  assert.equal(titleMatchesName('Callum Chambers', parts_('Callum chambers')), true)
  // And a different man with the same surname is still kept out.
  assert.equal(titleMatchesName('Luke Chambers', parts_('Callum chambers')), false)
})
