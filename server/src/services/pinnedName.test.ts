import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Whether a rescrape is allowed to rewrite a name somebody set by hand.
//
// `name` was the one field applyScrapeResult wrote straight from the article
// title, so a rename lasted until the next rescrape of that player — and the
// bulk rescrape walks the whole table. Nothing reported it: the name quietly
// went back to Wikipedia's, and the next person to shout the name the game
// had been fixed to accept got a red chip for it.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'pin-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const { applyScrapeResult, applyNameSplit } = await import('./footballers.ts')
const scraper = await import('./scraper.ts')

type ScrapeResult = Awaited<ReturnType<typeof scraper.scrapeWikipedia>>

function scrape(name: string): ScrapeResult {
  return {
    name,
    wikipedia_url: `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}`,
    full_name: null, birthplace: null, nationality: 'Spain',
    position: 'Striker', all_positions: null, prose_position: null,
    style_of_play: null, born: '1977-06-27', died: null, height_cm: 180,
    photo_url: null,
    honors_champions_league: 3, honors_fa_cup: 0, honors_league_cup: 0,
    honors_club_world_cup: 0, honors_world_cup: 0, honors_euros: 0,
    honors_copa_america: 0, honors_ballon_dor: 0, honors_world_player: 0,
    honors_premier_league: 0, honors_bundesliga: 0, honors_la_liga: 0, honors_serie_a: 0,
    stints: [], league_stats: [], page_kind: 'player',
  } satisfies ScrapeResult
}

let n = 0
function insert(name: string, pinned: number): number {
  return (sqlite
    .prepare(
      `INSERT INTO footballers (name, wikipedia_url, nationality, name_pinned)
       VALUES (?, ?, 'Spain', ?) RETURNING id`,
    )
    .get(name, `https://en.wikipedia.org/wiki/pin_${++n}`, pinned) as { id: number }).id
}

const row = (id: number) =>
  sqlite.prepare('SELECT name, first_name, surname FROM footballers WHERE id = ?').get(id) as
    { name: string; first_name: string | null; surname: string | null }

test('a pinned name survives the rescrape that would have replaced it', async () => {
  const id = insert('Raúl', 1)
  await applyScrapeResult(id, scrape('Raúl González Blanco'), null)
  assert.equal(row(id).name, 'Raúl')
})

test('the pin does not rewrite who he is, only what we call him', async () => {
  // The case this is really about: a player known by less of his name than
  // he has. Splitting the PINNED name would give Alisson a surname of
  // "Alisson" — off the B board, and a shout of "Becker" no longer scores,
  // because a guess is matched against the name and the surname and nothing
  // else. His surname is not ours to shorten.
  const id = insert('Alisson', 1)
  await applyScrapeResult(id, scrape('Alisson Becker'), null)
  assert.equal(row(id).name, 'Alisson')
  assert.equal(row(id).surname, 'Becker')
  assert.equal(row(id).first_name, 'Alisson')
})

test('an unpinned name is still whatever the article says', async () => {
  const id = insert('Raul Gonzalez', 0)
  await applyScrapeResult(id, scrape('Raúl González Blanco'), null)
  assert.equal(row(id).name, 'Raúl González Blanco')
})

test('the pin is about the name and nothing else on the page', async () => {
  // A player whose name is settled still gets this year's honours and this
  // year's position. The pin is not a do-not-touch sign on the row.
  const id = insert('Raúl', 1)
  const fresh = { ...scrape('Raúl González Blanco'), position: 'Second striker' }
  await applyScrapeResult(id, fresh, null)
  const after = sqlite
    .prepare('SELECT position, honors_champions_league FROM footballers WHERE id = ?')
    .get(id) as { position: string; honors_champions_league: number }
  assert.equal(after.position, 'Second striker')
  assert.equal(after.honors_champions_league, 3)
})

// The hole the four renames fell through. applyScrapeResult passes the
// article's name and is trusted with it; every other caller holds the stored
// display name, which a pin has deliberately shortened.

test('a recompute from the display name leaves a pinned row alone', async () => {
  const id = insert('Alisson', 1)
  sqlite.prepare("UPDATE footballers SET first_name = 'Alisson', surname = 'Becker' WHERE id = ?").run(id)
  await applyNameSplit(id, 'Alisson', 'Brazil')
  assert.equal(row(id).surname, 'Becker')
})

test('an unpinned row is recomputed from its name as it always was', async () => {
  const id = insert('Sergio Ramos', 0)
  await applyNameSplit(id, 'Sergio Ramos', 'Spain')
  assert.deepEqual(
    { first_name: row(id).first_name, surname: row(id).surname },
    { first_name: 'Sergio', surname: 'Ramos' },
  )
})

test('a pinned row with no surname at all is still repaired', async () => {
  // Blankness is not a decision about anybody — the same exemption the
  // confirmed flag carries. A pinned mononym has nowhere else to get one.
  const id = insert('Ronaldinho', 1)
  await applyNameSplit(id, 'Ronaldinho', 'Brazil')
  assert.equal(row(id).surname, 'Ronaldinho')
})
