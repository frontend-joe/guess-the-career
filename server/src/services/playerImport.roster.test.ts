import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The gate: what the roster decides before anything is fetched.
//
// Every assertion here counts fetches, because the saving IS the feature. A
// wild guess used to cost four Wikipedia searches; a women's international
// used to cost a search, a scrape, an import, a category call and a delete.
// Both now cost nothing, and a test that only checked the return value would
// pass just as happily with all of that still happening.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'gate-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const { resolveOrCreateFootballer } = await import('./playerImport.ts')
const { forgetRosterSize, rosterVerdict } = await import('./rosterLookup.ts')
const { norm, surnameOf } = await import('./nameMatch.ts')

let fetches: string[] = []
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: unknown) => {
  fetches.push(String(input))
  // Nothing in this file wants a real article. A search that answers nothing
  // is enough to prove the search HAPPENED, which is all we assert.
  return new Response(JSON.stringify({ query: { search: [] } }), {
    status: 200, headers: { 'content-type': 'application/json' },
  })
}) as typeof realFetch

let q = 0
function roster(name: string, sex: string | null): void {
  const n = norm(name)
  sqlite
    .prepare(
      `INSERT INTO football_roster (qid, name, name_norm, surname_norm, wikipedia_url, sex)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      `Q${++q}`, name, n, surnameOf(n),
      `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}`, sex,
    )
  forgetRosterSize()
}

test('an empty roster has no opinion, and the search runs as it always did', async () => {
  // This is the guard that lets every pre-existing test stand untouched: on a
  // database where the import has never run, the gate abstains.
  assert.equal(rosterVerdict('Anybody At All').kind, 'no_roster')
  fetches = []
  await resolveOrCreateFootballer('Anybody At All', '')
  assert.ok(fetches.length > 0, 'the search should still have been attempted')
})

test('a name nobody plays under costs nothing at all', async () => {
  roster('Gareth Bale', 'male')
  fetches = []
  const res = await resolveOrCreateFootballer('Asdfgh Qwerty', '')
  // The verdict comes back with it, so drainLearnQueue can name the reason
  // without asking the roster the same question a second time.
  assert.deepEqual(res, { id: null, created: false, verdict: 'nobody' })
  // The point of the whole exercise.
  assert.deepEqual(fetches, [])
})

test('a name only women play under costs nothing either', async () => {
  // The old path searched, scraped, imported her, fetched her categories,
  // deleted the row and blacklisted the article. The roster holds the one
  // fact all of that was for.
  roster('Lucy Bronze', 'female')
  fetches = []
  const res = await resolveOrCreateFootballer('Lucy Bronze', '')
  assert.deepEqual(res, { id: null, created: false, verdict: 'not_male' })
  assert.deepEqual(fetches, [])
  assert.equal(rosterVerdict('Lucy Bronze').kind, 'not_male')
})

test('a man among the namesakes is still worth reading', async () => {
  // One of each under one surname: the woman does not veto him.
  roster('Alex Greenwood', 'female')
  roster('Alex Pritchard', 'male')
  const v = rosterVerdict('Alex Pritchard')
  assert.equal(v.kind, 'known')
})

test('a sex Wikidata never recorded is not evidence against anybody', async () => {
  // A long tail of older players have no P21. A missing field decides
  // nothing: the article is still read and isMensFootballer still rules.
  roster('Obscure Edwardian', null)
  const v = rosterVerdict('Obscure Edwardian')
  assert.equal(v.kind, 'known')
})

test('few namesakes means the article is known, so no search is needed', async () => {
  roster('Unique Fellow', 'male')
  fetches = []
  await resolveOrCreateFootballer('Unique Fellow', '')
  // It went straight to the article. No api.php?action=query&list=search.
  assert.ok(!fetches.some((u) => u.includes('list=search')), `searched: ${fetches.join(', ')}`)
  assert.ok(fetches.some((u) => u.includes('/wiki/Unique_Fellow')), `fetched: ${fetches.join(', ')}`)
})

test('too many namesakes hands the ordering back to the hinted search', async () => {
  // The roster knows who they all are and nothing about where they played,
  // and a bare surname on a club board is an ORDERING problem. Past FEW the
  // search path — which can ask "<surname> <club> footballer" — takes over.
  // See hintedFirst, and the Zanka case it was written for.
  const firsts = ['Mathias', 'Anders', 'Lars', 'Nicolai', 'Henrik', 'Soren', 'Jesper', 'Morten', 'Kasper']
  for (const f of firsts) roster(`${f} Jorgensen`, 'male')
  const v = rosterVerdict('Jorgensen')
  assert.equal(v.kind, 'many')
  fetches = []
  await resolveOrCreateFootballer('Jorgensen', 'Huddersfield Town')
  assert.ok(fetches.some((u) => u.includes('list=search')), 'the search should have run')
  assert.ok(
    fetches.some((u) => u.includes('Huddersfield')),
    'and it should have asked the round its own question',
  )
})

test('a typo is forgiven exactly as far as the board forgives it', async () => {
  roster('Zlatan Ibrahimovic', 'male')
  // One transposition. The board would accept this on a chip, so the gate
  // must not be stricter than the thing it stands in front of.
  assert.equal(rosterVerdict('Zlatan Ibrahimovci').kind, 'known')
  // And a name that is simply somebody else is still nobody.
  assert.equal(rosterVerdict('Zlatan Qqqqqqqqqq').kind, 'nobody')
  // The documented hole: a typo in the FIRST letter of the surname falls out
  // of the prefix scan, and the guess is answered 'nobody' without a search.
  // It fails the way a misspelling failed before the roster existed.
  assert.equal(rosterVerdict('Zlatan Nbrahimovic').kind, 'nobody')
})
