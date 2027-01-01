import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// An honour, by the country the man played for.
//
// The mirror of club-honour, with one deliberate difference: the
// international medals club-honour throws away are the ones this type is for.
// "German players who have won the Champions League" and "German players who
// have won the World Cup" are both proper questions about a country, where
// only the first is a proper question about a club.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'nat-honour-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()

const { candidatesForType, answersForRound, impliedCluesFor } = await import('./tenable.ts')

let order = 0
function player(
  name: string,
  nationality: string,
  apps: number,
  honours: Record<string, number> = {},
  withTable = true,
): void {
  const cols = Object.keys(honours)
  const id = (sqlite
    .prepare(
      `INSERT INTO footballers
         (name, first_name, surname, wikipedia_url, nationality, position
          ${cols.map((c) => `, ${c}`).join('')})
       VALUES (?, ?, ?, ?, ?, 'Midfielder'
          ${cols.map(() => ', ?').join('')}) RETURNING id`,
    )
    .get(
      name,
      name.split(' ')[0],
      name.split(' ').pop(),
      `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}`,
      nationality,
      ...cols.map((c) => honours[c]),
    ) as { id: number }).id
  if (!withTable) return
  sqlite
    .prepare(
      `INSERT INTO career_statistics
         (footballer_id, sort_order, club, season, division, league,
          league_apps, league_goals, total_apps, total_goals)
       VALUES (?, ?, 'Someclub', '2015–16', 'Premier League', 'Premier League', ?, 0, ?, 0)`,
    )
    .run(id, order++, apps, apps)
}

// Sixteen German European Cup winners, which clears the bar with the margin
// the bar exists for, and nine Welsh ones, which does not.
for (let i = 0; i < 16; i++) {
  player(`Ear ${String(i).padStart(2, '0')}`, 'Germany', 300 - i, { honors_champions_league: 1 })
}
for (let i = 0; i < 9; i++) {
  player(`Thin ${String(i).padStart(2, '0')}`, 'Wales', 300 - i, { honors_champions_league: 1 })
}
// Sixteen Germans who won the World Cup instead, and sixteen who won nothing.
for (let i = 0; i < 16; i++) {
  player(`Cap ${String(i).padStart(2, '0')}`, 'Germany', 200 - i, { honors_world_cup: 1 })
}
for (let i = 0; i < 16; i++) {
  player(`Nobody ${String(i).padStart(2, '0')}`, 'Germany', 150 - i)
}

const cands = () => candidatesForType('nationality-honour')

test('a country with enough winners of a trophy gets the round', () => {
  const titles = cands().map((c) => c.title).sort()
  assert.deepEqual(titles, [
    'German players who have won the Champions League',
    'German players who have won the World Cup',
  ])
})

test('the title uses the demonym, not the country noun', () => {
  // "Germany players" is not something anybody says out loud.
  assert.ok(cands().every((c) => c.title.startsWith('German players')))
})

test('a pool with no margin in it does not get a round', () => {
  // Nine is not "any ten" at all. See HONOUR_MIN.
  assert.ok(!cands().some((c) => c.title.startsWith('Welsh')))
})

test('an international medal IS a board here', () => {
  // The one thing club-honour refuses. A country's trophy says nothing about
  // the club a man is filed under, and everything about his country.
  const wc = cands().find((c) => c.title.includes('World Cup'))
  assert.ok(wc)
  assert.deepEqual(wc.params, { nationality: 'Germany', honour: 'world-cup' })
})

test('the board is the whole pool, with no badge on it', () => {
  const rows = answersForRound(
    'nationality-honour', { nationality: 'Germany', honour: 'champions-league' }, 'apps',
  )
  assert.equal(rows.length, 16)
  assert.ok(rows.every((r) => r.name.startsWith('Ear')))
  // Nothing is ranked, so nothing is numbered: a win count would read as a
  // score, and for all but a handful of men it would read "1".
  assert.ok(rows.every((r) => r.value === 0 && !r.unit))
  // Appearances still order the pool, so a capped snapshot keeps the players
  // who actually played.
  assert.equal(rows[0].name, 'Ear 00')
})

test('a pool of men who won something else is a different board', () => {
  const rows = answersForRound(
    'nationality-honour', { nationality: 'Germany', honour: 'world-cup' }, 'apps',
  )
  assert.equal(rows.length, 16)
  assert.ok(rows.every((r) => r.name.startsWith('Cap')))
})

test('a player with no career table is still an answer', () => {
  // A quarter of players have no career-statistics table at all. Ordering by
  // appearances must not be the same thing as qualifying by them.
  player('Tableless Man', 'Germany', 0, { honors_champions_league: 1 }, false)
  const rows = answersForRound(
    'nationality-honour', { nationality: 'Germany', honour: 'champions-league' }, 'apps',
  )
  assert.ok(rows.some((r) => r.name === 'Tableless Man'))
  // Last, because nothing is known about how much he played -- but present.
  assert.equal(rows.at(-1)?.name, 'Tableless Man')
})

test('the nationality clue is not spent restating the question', () => {
  assert.ok(impliedCluesFor('nationality-honour').includes('nationality'))
})
