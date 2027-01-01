import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Reading the roster: the two ways it got this wrong, each held down by a
// test, because both failed silently. A roster that answers "nobody" for a
// real footballer does not throw -- it turns him away with a red chip and no
// search, and the only thing that ever noticed was a coverage run.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'roster-read-')), 'db.sqlite')
const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const { rosterMatches, rosterVerdict, forgetRosterSize } = await import('./rosterLookup.ts')
const { titleNameFromUrl, flattenName } = await import('./rosterImport.ts')
const { norm, surnameOf } = await import('./nameMatch.ts')

let q = 0
function roster(label: string, slug = label.replace(/ /g, '_')): void {
  // Written exactly as saveRosterRows writes it, flattening included -- a
  // helper that normalises differently from the importer tests nothing.
  const n = norm(flattenName(label))
  const url = `https://en.wikipedia.org/wiki/${slug}`
  const t = norm(flattenName(titleNameFromUrl(url)))
  const title = t === n ? '' : t
  sqlite
    .prepare(
      `INSERT INTO football_roster
         (qid, name, name_norm, surname_norm, title_norm, title_surname_norm,
          wikipedia_url, sex)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'male')`,
    )
    .run(`Q${++q}`, label, n, surnameOf(n), title, title ? surnameOf(title) : '', url)
  forgetRosterSize()
}

test('a common surname does not bury the man who was actually named', () => {
  // The bug this exists for: the first query was a wide "same first letter,
  // similar length" scan with LIMIT 200, so for a surname like Lennon the
  // shortlist was an arbitrary two hundred L-names that did not contain him.
  // 8,460 of our own 8,913 players came back "nobody" and the gate would have
  // turned every one of them away without a search.
  for (let i = 0; i < 400; i++) roster(`Filler Le${'n'.repeat(3 + (i % 4))}o${i}`)
  roster('Aaron Lennon')

  const hits = rosterMatches('Aaron Lennon')
  assert.ok(hits.length >= 1, 'Aaron Lennon should be found among four hundred namesakes')
  assert.equal(hits[0].name, 'Aaron Lennon', 'and he should be first, being the whole name typed')
  assert.equal(rosterVerdict('Aaron Lennon').kind, 'known')
})

test('the article title counts as a name, even when the label is wrong', () => {
  // Wikidata's label for Anthony Martial's item reads "Felipe Hernández del
  // Ángel" -- vandalism nobody has reverted -- while the item's English
  // sitelink is correct. A roster that indexed only the label did not hold
  // him under any name anybody would ever shout.
  roster('Felipe Hernández del Ángel', 'Anthony_Martial')

  const v = rosterVerdict('Anthony Martial')
  assert.equal(v.kind, 'known')
  assert.deepEqual(
    v.kind === 'known' ? v.urls : [],
    ['https://en.wikipedia.org/wiki/Anthony_Martial'],
  )
})

test('the two names are both live, and the bookkeeping in the title is not', () => {
  // "(footballer, born 1993)" is Wikipedia's disambiguation, not his name.
  roster('James Lang', 'Jimmy_Lang_(footballer,_born_1851)')
  // Both names a person might actually say.
  assert.equal(rosterVerdict('Jimmy Lang').kind, 'known')
  assert.equal(rosterVerdict('James Lang').kind, 'known')
  // And the parenthesis never became part of either, which is what would
  // happen if the slug were stored as-is: the surname would be "1851)".
  assert.equal(titleNameFromUrl('https://en.wikipedia.org/wiki/Jimmy_Lang_(footballer,_born_1851)'), 'Jimmy Lang')
})

test('a name nobody on the roster goes by is still nobody', () => {
  // The gate has to keep saying no, or it saves nothing.
  assert.equal(rosterVerdict('Barnaby Thistlewhistle').kind, 'nobody')
})

test('a hyphen is not a wall, whichever side writes it', () => {
  // The one real player a replay of 171 resolved guesses would have refused:
  // somebody typed "Wan Bissaka" without the hyphen, normalizeName keeps
  // hyphens, and so the surname "bissaka" matched nothing against a stored
  // "wan-bissaka". A red chip for a Manchester United right-back.
  roster('Aaron Wan-Bissaka')
  roster('Trent Alexander-Arnold')
  for (const guess of ['Wan Bissaka', 'Wan-Bissaka', 'Aaron Wan Bissaka', 'wan bissaka']) {
    assert.equal(rosterVerdict(guess).kind, 'known', `${guess} should find him`)
  }
  assert.equal(rosterVerdict('Alexander Arnold').kind, 'known')
  assert.equal(rosterVerdict('Alexander-Arnold').kind, 'known')
})

test('a crowd of near-misses is not a crowd of namesakes', () => {
  // The bug a live game found: "Balls" is nobody's surname, but a five-letter
  // word sits within a letter of a great many real ones, so the matcher
  // forgave its way to dozens of people -- and dozens read as "a common
  // surname, let the hinted search rank it". The guess span the spinner the
  // roster was built to stop.
  for (const n of ['Baills', 'Balas', 'Balis', 'Ballas', 'Bails', 'Balla', 'Ballis', 'Balus']) {
    roster(`Pascal ${n}`)
  }
  assert.equal(rosterVerdict('Balls').kind, 'nobody')

  // One person really spelled that way answers it outright: the exact query
  // short-circuits the crowd, and a known article needs no search at all.
  roster('Ada Balls')
  assert.equal(rosterVerdict('Balls').kind, 'known')

  // And a surname that really is common stays the search's job, because
  // ordering namesakes is the one thing the roster cannot do -- the refusal
  // above must not generalise to "lots of people" but only to "lots of
  // people, none of them named this".
  for (const f of ['Bo', 'Cy', 'Di', 'Ed', 'Jo', 'Mo']) roster(`${f} Balls`)
  assert.equal(rosterVerdict('Balls').kind, 'many')
})

test('a name somebody stopped typing keeps its search', () => {
  // "Dalo" is nobody's surname and reaches a crowd exactly as "Balls" does.
  // The difference is that it is the FRONT of a real one, which is how people
  // type a name they half-remember, and the search does resolve it.
  for (const n of ['Dalot', 'Dalov', 'Daloz', 'Dalop', 'Dalok', 'Dalom', 'Dalor']) {
    roster(`Diogo ${n}`)
  }
  assert.notEqual(rosterVerdict('Dalo').kind, 'nobody')
})
