import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Every honour the scrape reads has to reach the row.
//
// The four league titles were added to the scrape and to the table but not to
// applyScrapeResult, which is the writer every path but the honours backfill
// goes through: a repair run, a rescrape-all, and the per-game imports all
// read a championship off the article and then dropped it on the floor. The
// columns were not wrong, they were simply never written, which is the kind
// of gap no error reports.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'honour-write-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const { applyScrapeResult } = await import('./footballers.ts')
const scraper = await import('./scraper.ts')

type ScrapeResult = Awaited<ReturnType<typeof scraper.scrapeWikipedia>>

// Every honour column, each with a DIFFERENT count, so a field wired to the
// wrong column fails just as loudly as one not wired at all.
const HONOURS = {
  honors_champions_league: 1, honors_fa_cup: 2, honors_league_cup: 3,
  honors_club_world_cup: 4, honors_world_cup: 5, honors_euros: 6,
  honors_copa_america: 7, honors_ballon_dor: 8, honors_world_player: 9,
  honors_premier_league: 10, honors_bundesliga: 11, honors_la_liga: 12,
  honors_serie_a: 13,
}

function scrape(): ScrapeResult {
  return {
    name: 'Honour Holder',
    wikipedia_url: 'https://en.wikipedia.org/wiki/Honour_Holder',
    full_name: null, birthplace: null, nationality: 'England',
    position: 'Midfielder', all_positions: null, prose_position: null,
    style_of_play: null, born: '1980-01-01', died: null, height_cm: 180,
    photo_url: null,
    ...HONOURS,
    stints: [], league_stats: [], page_kind: 'player',
  } satisfies ScrapeResult
}

test('applyScrapeResult writes every honour the scrape read', async () => {
  const id = (sqlite
    .prepare(
      `INSERT INTO footballers (name, wikipedia_url, nationality)
       VALUES ('Honour Holder', 'https://en.wikipedia.org/wiki/Honour_Holder', 'England')
       RETURNING id`,
    )
    .get() as { id: number }).id

  await applyScrapeResult(id, scrape(), null)

  const cols = Object.keys(HONOURS)
  const row = sqlite
    .prepare(`SELECT ${cols.join(', ')} FROM footballers WHERE id = ?`)
    .get(id) as Record<string, number>
  assert.deepEqual(row, HONOURS)
})

test('a rescrape that finds fewer wins writes the smaller number', async () => {
  // Zeroes included, the way the honours backfill writes them: a trophy taken
  // off an article has to come off the row, or a correction upstream never
  // reaches the board.
  const id = (sqlite
    .prepare(
      `INSERT INTO footballers (name, wikipedia_url, nationality, honors_premier_league)
       VALUES ('Former Champion', 'https://en.wikipedia.org/wiki/Former_Champion', 'England', 6)
       RETURNING id`,
    )
    .get() as { id: number }).id

  await applyScrapeResult(id, { ...scrape(), ...HONOURS, honors_premier_league: 0 }, null)

  const row = sqlite
    .prepare('SELECT honors_premier_league FROM footballers WHERE id = ?')
    .get(id) as { honors_premier_league: number }
  assert.equal(row.honors_premier_league, 0)
})
