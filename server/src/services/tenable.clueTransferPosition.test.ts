import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Which position a TRANSFER board's clue names.
//
// The scraped transfer tables write Transfermarkt's shorthand, so Kurt Zouma
// came up on a record-signings card as "DF" while his article says
// "Centre-back" and every career board in the game says the same. The clue now
// takes the player's own position wherever the row is matched to one.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'clueposition-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()

const { moveCluesFor } = await import('./tenable.ts')

function player(name: string, position: string, custom: string | null = null): number {
  return (sqlite
    .prepare(
      `INSERT INTO footballers (name, surname, wikipedia_url, nationality, position, custom_position)
       VALUES (?, ?, ?, 'France', ?, ?) RETURNING id`,
    )
    .get(
      name,
      name.split(' ').pop(),
      `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}`,
      position,
      custom,
    ) as { id: number }).id
}

const zouma = player('Test Zouma', 'Centre-back')
const custom = player('Test Custom', 'Defender', 'Left-back')

const club = (sqlite
  .prepare(
    `INSERT INTO record_signings_clubs (club, source_url) VALUES ('Test United', 'https://tm/test')
     RETURNING id`,
  )
  .get() as { id: number }).id

let order = 0
function signing(name: string, scraped: string | null, footballerId: number | null): void {
  sqlite
    .prepare(
      `INSERT INTO record_signings_players
         (club_id, footballer_id, player_name, nationality, position, from_club, fee_value, season_label, sort_order)
       VALUES (?, ?, ?, 'France', ?, 'Chelsea', 35000000, '2021/2022', ?)`,
    )
    .run(club, footballerId, name, scraped, order++)
}

signing('Test Zouma', 'DF', zouma)
signing('Test Custom', 'DF', custom)
signing('Test Nobody', 'MF', null)
signing('Test Blank', null, null)

const clues = moveCluesFor('record-signings', { clubId: String(club) })!

test('a matched row takes the position off the player article', () => {
  assert.equal(clues.get('test zouma')?.position, 'Centre-back')
})

test('a human correction still wins, as it does on career boards', () => {
  assert.equal(clues.get('test custom')?.position, 'Left-back')
})

test('an unmatched row spells the shorthand out rather than showing it', () => {
  assert.equal(clues.get('test nobody')?.position, 'Midfielder')
})

test('a row with no position at all still has none', () => {
  assert.equal(clues.get('test blank')?.position, null)
})

test('the rest of the move is untouched', () => {
  const c = clues.get('test zouma')!
  assert.equal(c.fromClub, 'Chelsea')
  assert.equal(c.years, '2021/2022')
})
