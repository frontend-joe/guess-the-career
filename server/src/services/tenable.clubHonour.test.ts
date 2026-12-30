import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// An honour, at the club where the man happened to play.
//
// The honours scrape keeps the competition and the number of wins and throws
// away the club subheading the list sits under, so a European Cup on a record
// says he won one and not who with. The title is what makes that fine:
// "Arsenal Champions League winners" would claim something Arsenal have never
// done, and "Arsenal players who have won the Champions League" is true of
// all eighteen of them.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'honour-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()

const { candidatesForType, answersForRound } = await import('./tenable.ts')

let order = 0
function player(
  name: string,
  club: string,
  apps: number,
  honours: Record<string, number> = {},
): void {
  const cols = Object.keys(honours)
  const id = (sqlite
    .prepare(
      `INSERT INTO footballers
         (name, first_name, surname, wikipedia_url, nationality, position
          ${cols.map((c) => `, ${c}`).join('')})
       VALUES (?, ?, ?, ?, 'France', 'Midfielder'
          ${cols.map(() => ', ?').join('')}) RETURNING id`,
    )
    .get(
      name,
      name.split(' ')[0],
      name.split(' ').pop(),
      `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}`,
      ...cols.map((c) => honours[c]),
    ) as { id: number }).id
  sqlite
    .prepare(
      `INSERT INTO career_statistics
         (footballer_id, sort_order, club, season, division, league,
          league_apps, league_goals, total_apps, total_goals)
       VALUES (?, ?, ?, '2015–16', 'Premier League', 'Premier League', ?, 0, ?, 0)`,
    )
    .run(id, order++, club, apps, apps)
}

// Sixteen league champions at one club, which clears the bar with the margin
// the bar exists for, and nine at another, which does not.
for (let i = 0; i < 16; i++) {
  player(`Winner ${String(i).padStart(2, '0')}`, 'Deepside', 300 - i, { honors_premier_league: 1 })
}
for (let i = 0; i < 9; i++) {
  player(`Thin ${String(i).padStart(2, '0')}`, 'Shallowfield', 300 - i, { honors_premier_league: 1 })
}
// Men at the same club who won something else, or nothing at all.
for (let i = 0; i < 16; i++) {
  player(`Uncapped ${String(i).padStart(2, '0')}`, 'Deepside', 200 - i)
}
// And sixteen European Champions League winners, who must not make a board.
for (let i = 0; i < 16; i++) {
  player(`Big Ears ${String(i).padStart(2, '0')}`, 'Deepside', 150 - i, {
    honors_champions_league: 1,
  })
}

const cands = () => candidatesForType('club-honour')

test('a club with enough winners of a trophy gets the round', () => {
  const titles = cands().map((c) => c.title).sort()
  assert.deepEqual(titles, [
    'Deepside players who have won the Champions League',
    'Deepside players who have won the Premier League',
  ])
})

test('a pool with no margin in it does not', () => {
  // Nine is not "any ten" at all, and even ten would be every single one with
  // nothing a room is allowed to forget. See HONOUR_MIN.
  assert.ok(!cands().some((c) => JSON.stringify(c.params).includes('Shallowfield')))
})

test('a trophy the club itself never won is still a board', () => {
  // Sixteen European Cups at Deepside, none of them necessarily won there,
  // and the title says only what we can back: these men have one.
  const cl = cands().find((c) => c.title.includes('Champions League'))
  assert.ok(cl)
  assert.equal(cl.title, 'Deepside players who have won the Champions League')
  // Never "Deepside Champions League winners", which would claim the club's.
  assert.ok(!cands().some((c) => /^Deepside .* winners$/.test(c.title)))
})

test('the board is the whole pool, with no badge on it', () => {
  const rows = answersForRound('club-honour', { club: 'Deepside', honour: 'premier-league' }, 'apps')
  assert.equal(rows.length, 16)
  assert.ok(rows.every((r) => r.name.startsWith('Winner')))
  // Nothing is ranked, so nothing is numbered: a count next to a correct
  // answer reads as a score it never earned.
  assert.ok(rows.every((r) => r.value === 0 && !r.unit))
  // Appearances still order the pool, so a capped snapshot keeps the players
  // who actually played.
  assert.equal(rows[0].name, 'Winner 00')
})

test('a pool of men who won something else is a different board', () => {
  const rows = answersForRound(
    'club-honour', { club: 'Deepside', honour: 'champions-league' }, 'apps',
  )
  assert.equal(rows.length, 16)
  assert.ok(rows.every((r) => r.name.startsWith('Big Ears')))
})

test('an international medal is not a board, whatever the club', () => {
  // Sixteen men at Deepside hold a World Cup, and the scrape still counts it,
  // but a country's trophy says nothing about the club they are filed under,
  // so it makes no round. See CLUB_HONOURS.
  for (let i = 0; i < 16; i++) {
    player(`Capped ${String(i).padStart(2, '0')}`, 'Deepside', 100 - i, { honors_world_cup: 1 })
  }
  assert.ok(!cands().some((c) => /World Cup/.test(c.title)))
  assert.deepEqual(answersForRound('club-honour', { club: 'Deepside', honour: 'world-cup' }, 'apps'), [])
})
