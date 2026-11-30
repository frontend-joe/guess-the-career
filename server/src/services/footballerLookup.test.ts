import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Looking a player up from inside a game: half a name, a press, a list.
//
// What it must get right is the ORDER. A room searching "ba" wants Ibrahim
// Ba, not the eleven other men whose names happen to contain those letters,
// and a chooser that buries the obvious answer at number nine is slower than
// the browser it replaced.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'lookup-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const { footballersRouter } = await import('../routes/footballers.ts')

function player(name: string, club?: string, years?: string) {
  const { id } = sqlite
    .prepare(
      `INSERT INTO footballers (name, wikipedia_url, nationality, position)
       VALUES (?, ?, 'England', 'Striker') RETURNING id`,
    )
    .get(name, `https://en.wikipedia.org/wiki/${encodeURIComponent(name)}`) as { id: number }
  if (club) {
    sqlite
      .prepare(
        `INSERT INTO career_stints (footballer_id, sort_order, years, club, apps, stint_type)
         VALUES (?, 0, ?, ?, 100, 'senior')`,
      )
      .run(id, years ?? '1998–2006', club)
  }
  return id
}

const lookup = async (q: string) => {
  const res = await footballersRouter.request(`/lookup?q=${encodeURIComponent(q)}`)
  return (await res.json()) as { id: number; name: string; club: string | null; years: string | null }[]
}

player('Ibrahim Ba', 'Milan', '1992–2007')
player('Bastian Schweinsteiger', 'Bayern Munich')
player('Emmanuel Adebayor', 'Arsenal')
player('Sammy Ameobi', 'Bolton Wanderers')

test('the surname beats the prefix, which beats the letters turning up somewhere', async () => {
  const hits = await lookup('ba')
  // All three contain "ba" and a plain prefix rule opens with Bastian, whose
  // name simply begins with those letters. The man the room meant is the one
  // whose whole surname is the word.
  assert.deepEqual(hits.map((h) => h.name), [
    'Ibrahim Ba',             // surname, exactly
    'Bastian Schweinsteiger', // a word starts with it
    'Emmanuel Adebayor',      // "AdeBAyor" — in there, and that is all
  ])
})

test('a hit carries the club and the span, which is what tells two men apart', async () => {
  const [ba] = await lookup('Ibrahim')
  assert.equal(ba.club, 'Milan')
  assert.equal(ba.years, '1992–2007')
})

test('one character searches nothing', async () => {
  // Four hundred names, and nobody is looking anybody up with it. Answered
  // empty rather than refused: an empty box is not an error.
  assert.deepEqual(await lookup('a'), [])
  assert.deepEqual(await lookup(''), [])
  assert.deepEqual(await lookup('  '), [])
})

test('a name nobody has is an empty list, not a failure', async () => {
  const res = await footballersRouter.request('/lookup?q=Zzzzzz')
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), [])
})

test('it matches inside a surname, which is the point of typing half of one', async () => {
  const hits = await lookup('ameo')
  assert.equal(hits.length, 1)
  assert.equal(hits[0].name, 'Sammy Ameobi')
  assert.equal(hits[0].club, 'Bolton Wanderers')
})
