import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// An honour, by the continent or region the man is from.
//
// One step out from nationality-honour, and the step is the whole point:
// Oceania's Premier League winners are a board, and neither Australia's nor
// New Zealand's are, because on their own neither country has enough names to
// forget five of. Europe is still silent here, as it is on every continent
// round -- see Continent.asksRounds.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'cont-honour-test-')), 'db.sqlite')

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

// Eight Australians and eight New Zealanders with a title each: sixteen
// Oceanians, and not a country among them that clears the bar alone.
for (let i = 0; i < 8; i++) {
  player(`Roo ${String(i).padStart(2, '0')}`, 'Australia', 300 - i, { honors_premier_league: 1 })
}
for (let i = 0; i < 8; i++) {
  player(`Kiwi ${String(i).padStart(2, '0')}`, 'New Zealand', 200 - i, { honors_premier_league: 1 })
}
// Twenty English winners of the same thing, to prove Europe stays quiet.
for (let i = 0; i < 20; i++) {
  player(`Rose ${String(i).padStart(2, '0')}`, 'England', 400 - i, { honors_premier_league: 1 })
}
// Sixteen Oceanians who won nothing, so the honour filter has work to do.
for (let i = 0; i < 16; i++) {
  player(`Idle ${String(i).padStart(2, '0')}`, 'Australia', 150 - i)
}

const cands = () => candidatesForType('continent-honour')

test('a continent clears the bar no one country in it clears', () => {
  const titles = cands().map((c) => c.title).sort()
  assert.deepEqual(titles, ['Oceanian players who have won the Premier League'])
  // And the country round, on the same rows, offers no Oceanian board at all
  // -- eight and eight is a continent's pool and neither country's.
  const nations = candidatesForType('nationality-honour').map((c) => c.params.nationality)
  assert.ok(!nations.includes('Australia') && !nations.includes('New Zealand'))
})

test('the round is asked about the group, not a country', () => {
  assert.deepEqual(cands()[0].params, { continent: 'oceania', honour: 'premier-league' })
})

test('Europe gets no board however many winners it has', () => {
  // Being European is the default state of a footballer. See asksRounds.
  assert.ok(!cands().some((c) => c.title.startsWith('European')))
})

test('the board is the whole pool, with no badge on it', () => {
  const rows = answersForRound(
    'continent-honour', { continent: 'oceania', honour: 'premier-league' }, 'apps',
  )
  assert.equal(rows.length, 16)
  assert.ok(rows.every((r) => r.name.startsWith('Roo') || r.name.startsWith('Kiwi')))
  assert.ok(rows.every((r) => r.value === 0 && !r.unit))
  // Appearances still order the pool, so a capped snapshot keeps the players
  // who actually played.
  assert.equal(rows[0].name, 'Roo 00')
})

test('a region is asked the same question as a continent', () => {
  // Regions overlap Europe, which is why they live apart from it: Scandinavia
  // asks a round where the continent it sits in never does.
  for (let i = 0; i < 8; i++) {
    player(`Dane ${String(i).padStart(2, '0')}`, 'Denmark', 300 - i, { honors_champions_league: 1 })
  }
  for (let i = 0; i < 8; i++) {
    player(`Swede ${String(i).padStart(2, '0')}`, 'Sweden', 200 - i, { honors_champions_league: 1 })
  }
  const titles = cands().map((c) => c.title)
  assert.ok(titles.includes('Scandinavian players who have won the Champions League'))
  // And the Nordics, which are the same sixteen men plus room for more.
  assert.ok(titles.includes('Nordic players who have won the Champions League'))
})

test('a player with no career table is still an answer', () => {
  player('Tableless Man', 'Australia', 0, { honors_premier_league: 1 }, false)
  const rows = answersForRound(
    'continent-honour', { continent: 'oceania', honour: 'premier-league' }, 'apps',
  )
  assert.ok(rows.some((r) => r.name === 'Tableless Man'))
  assert.equal(rows.at(-1)?.name, 'Tableless Man')
})

test('the nationality clue is still worth spending', () => {
  // "Oceanian players" says the region and not the country, so which one is
  // still the best clue on the sheet -- unlike the nationality round, where
  // it would restate the question.
  assert.ok(!impliedCluesFor('continent-honour').includes('nationality'))
})
