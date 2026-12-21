import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Scott Parker was in the lookup twice: once as Scott_Parker and once as
// Scott_Parker_(footballer), which is a redirect to the first. The merge has
// to be certain about which row survives, because the older one is the one
// that has been pinned, photographed and pointed at.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'merge-dupes-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const { duplicateNameGroups, mergeFootballer, articleTitle, retargetFootballer } =
  await import('./mergeDuplicates.ts')

function player(name: string, url: string, extra: Record<string, unknown> = {}): number {
  const cols = ['name', 'wikipedia_url', ...Object.keys(extra)]
  return (sqlite
    .prepare(
      `INSERT INTO footballers (${cols.join(', ')})
       VALUES (${cols.map(() => '?').join(', ')}) RETURNING id`,
    )
    .get(name, url, ...Object.values(extra)) as { id: number }).id
}

function stint(id: number, club: string): void {
  sqlite
    .prepare(
      `INSERT INTO career_stints (footballer_id, sort_order, years, club, stint_type)
       VALUES (?, 0, '1997-2017', ?, 'senior')`,
    )
    .run(id, club)
}

test('the older row survives and the newcomer disappears', () => {
  const keeper = player('Scott Parker', 'https://en.wikipedia.org/wiki/Scott_Parker')
  const dup = player(
    'Scott Parker',
    'https://en.wikipedia.org/wiki/Scott_Parker_(footballer)',
  )
  mergeFootballer(keeper, dup)

  const rows = sqlite
    .prepare(`SELECT id FROM footballers WHERE name = 'Scott Parker'`)
    .all() as { id: number }[]
  assert.deepEqual(rows.map((r) => r.id), [keeper])
})

test('a reference to the duplicate becomes a reference to the keeper', () => {
  // A table with no REFERENCES clause at all, which is how
  // game_round_answers holds its footballer_id: a frozen board still has to
  // follow the man it was about.
  sqlite.exec(`CREATE TABLE loose_board (id INTEGER PRIMARY KEY, footballer_id INTEGER)`)
  const keeper = player('Alberto Moreno', 'https://en.wikipedia.org/wiki/Alberto_Moreno')
  const dup = player(
    'Alberto Moreno',
    'https://en.wikipedia.org/wiki/Alberto_Moreno_(footballer)',
  )
  sqlite.prepare(`INSERT INTO loose_board (footballer_id) VALUES (?)`).run(dup)

  mergeFootballer(keeper, dup)
  const got = sqlite.prepare(`SELECT footballer_id FROM loose_board`).all() as {
    footballer_id: number
  }[]
  assert.deepEqual(got.map((r) => r.footballer_id), [keeper])
  sqlite.exec(`DROP TABLE loose_board`)
})

test('the keeper does not end up with two careers', () => {
  const keeper = player('Cicinho', 'https://en.wikipedia.org/wiki/Cicinho')
  const dup = player('Cicinho', 'https://en.wikipedia.org/wiki/Cicinho_(footballer)')
  stint(keeper, 'Real Madrid')
  stint(dup, 'Real Madrid')

  mergeFootballer(keeper, dup)
  const clubs = sqlite
    .prepare(`SELECT club FROM career_stints WHERE footballer_id = ?`)
    .all(keeper) as { club: string }[]
  assert.deepEqual(clubs.map((c) => c.club), ['Real Madrid'])
})

test('a career the keeper never had is not thrown away', () => {
  const keeper = player('Anthony Gardner', 'https://en.wikipedia.org/wiki/Anthony_Gardner')
  const dup = player(
    'Anthony Gardner',
    'https://en.wikipedia.org/wiki/Anthony_Gardner_(footballer)',
  )
  stint(dup, 'Tottenham Hotspur')

  mergeFootballer(keeper, dup)
  const clubs = sqlite
    .prepare(`SELECT club FROM career_stints WHERE footballer_id = ?`)
    .all(keeper) as { club: string }[]
  assert.deepEqual(clubs.map((c) => c.club), ['Tottenham Hotspur'])
})

test('an empty field is filled from the duplicate, a filled one is not', () => {
  const keeper = player('Billy Gilmour', 'https://en.wikipedia.org/wiki/Billy_Gilmour', {
    nationality: 'Scotland',
  })
  const dup = player(
    'Billy Gilmour',
    'https://en.wikipedia.org/wiki/Billy_Gilmour_(footballer)',
    { nationality: 'England', photo_url: 'https://example.invalid/billy.jpg' },
  )

  mergeFootballer(keeper, dup)
  const row = sqlite
    .prepare(`SELECT nationality, photo_url FROM footballers WHERE id = ?`)
    .get(keeper) as { nationality: string; photo_url: string }
  // The curated row's own answer stands.
  assert.equal(row.nationality, 'Scotland')
  // And a photo it never had is still a photo.
  assert.equal(row.photo_url, 'https://example.invalid/billy.jpg')
})

test('two men really called Alan Smith are still two men', () => {
  // The name is the net, not the verdict. These point at different articles
  // and nothing here merges them — the backfill groups by resolved article,
  // and these resolve apart.
  player('Alan Smith', 'https://en.wikipedia.org/wiki/Alan_Smith_(footballer,_born_1962)')
  player('Alan Smith', 'https://en.wikipedia.org/wiki/Alan_Smith_(footballer,_born_1980)')
  const group = duplicateNameGroups().find((g) => g[0]!.name === 'Alan Smith')
  assert.equal(group?.length, 2)
  assert.notEqual(
    articleTitle(group![0]!.wikipedia_url),
    articleTitle(group![1]!.wikipedia_url),
  )
})

test('a comma is a comma however the URL spelled it', () => {
  // Half the table writes (footballer,_born_1981) and half writes
  // (footballer%2C_born_1981). Same article, same man, two rows.
  assert.equal(
    articleTitle('https://en.wikipedia.org/wiki/Antonio_López_(footballer,_born_1981)'),
    articleTitle('https://en.wikipedia.org/wiki/Antonio_L%C3%B3pez_(footballer%2C_born_1981)'),
  )
})

test('a man with no namesake is not a group', () => {
  player('Gareth Southgate', 'https://en.wikipedia.org/wiki/Gareth_Southgate')
  assert.equal(
    duplicateNameGroups().some((g) => g[0]!.name === 'Gareth Southgate'),
    false,
  )
})

test('a link to a renamed article is brought up to date', () => {
  // Julio_Baptista has redirected to Júlio Baptista for years. Nothing about
  // the row was wrong, but the squad crawl stores the canonical title, so his
  // slot on the Arsenal 9s board had no career behind it.
  const id = player('Júlio Baptista', 'https://en.wikipedia.org/wiki/Julio_Baptista')
  const out = retargetFootballer(
    id,
    'https://en.wikipedia.org/wiki/J%C3%BAlio_Baptista',
    'https://en.wikipedia.org/wiki/Júlio_Baptista',
  )
  assert.equal(out, 'moved')
  const row = sqlite
    .prepare(`SELECT wikipedia_url FROM footballers WHERE id = ?`)
    .get(id) as { wikipedia_url: string }
  assert.equal(row.wikipedia_url, 'https://en.wikipedia.org/wiki/J%C3%BAlio_Baptista')
})

test('a link that redirects onto somebody we already have is a merge', () => {
  // Moving it would hit the unique constraint, and the right answer was never
  // to move it: two rows naming one article are one man.
  const keeper = player('Eduardo', 'https://en.wikipedia.org/wiki/Eduardo_(footballer,_born_1983)')
  const stale = player('Eduardo da Silva', 'https://en.wikipedia.org/wiki/Eduardo_da_Silva')
  stint(stale, 'Arsenal')

  const out = retargetFootballer(
    stale,
    'https://en.wikipedia.org/wiki/Eduardo_(footballer,_born_1983)',
    null,
  )
  assert.equal(out, 'merged')
  // The newcomer goes; the lower id is the curated one.
  const left = sqlite
    .prepare(`SELECT id FROM footballers WHERE id IN (?, ?)`)
    .all(keeper, stale) as { id: number }[]
  assert.deepEqual(left.map((r) => r.id), [keeper])
  // And his Arsenal years came with him.
  const clubs = sqlite
    .prepare(`SELECT club FROM career_stints WHERE footballer_id = ?`)
    .all(keeper) as { club: string }[]
  assert.deepEqual(clubs.map((c) => c.club), ['Arsenal'])
})

test('a link that already points at the article is left alone', () => {
  const id = player('Davor Šuker', 'https://en.wikipedia.org/wiki/Davor_%C5%A0uker')
  assert.equal(
    retargetFootballer(id, 'https://en.wikipedia.org/wiki/Davor_%C5%A0uker', null),
    'kept',
  )
})
