import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// A club's own countrymen in one position.
//
// The mirror of club-foreign-position, and the tests are the mirror too: that
// it is BOTH filters, that "own country" is the CLUB's country rather than a
// fixed one, and that the question says so in its title.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'clubhomepos-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()

const { answersForRound, getType, candidatesForType, impliedCluesFor, ROUND_SIZE } =
  await import('./tenable.ts')

/** One player at one club. "First Division" for the reason the foreign test gives. */
function player(name: string, nationality: string, position: string, club: string, apps: number) {
  const id = (sqlite
    .prepare(
      `INSERT INTO footballers (name, surname, wikipedia_url, nationality, position)
       VALUES (?, ?, ?, ?, ?) RETURNING id`,
    )
    .get(
      name, name.split(' ').pop(),
      `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}`,
      nationality, position,
    ) as { id: number }).id
  sqlite
    .prepare(
      `INSERT INTO career_statistics
         (footballer_id, sort_order, club, season, division, league, league_apps, league_goals)
       VALUES (?, 0, ?, '1996-97', 'First Division', 'First Division', ?, 0)`,
    )
    .run(id, club, apps)
}

for (let i = 0; i < ROUND_SIZE * 2; i++) {
  player(`Home Striker ${i}`, 'England', 'Striker', 'Arsenal', 100 - i)
}
// The three kinds of near-miss the cross has to reject.
player('Foreign Striker', 'Brazil', 'Striker', 'Arsenal', 400)
player('Home Keeper', 'England', 'Goalkeeper', 'Arsenal', 400)
player('Home Striker Elsewhere', 'England', 'Striker', 'Sunderland', 400)

const GUNNERS = { club: 'Arsenal', position: 'striker', nationality: 'England' }

test("the board is the club's own countrymen in that position, and only those", () => {
  const names = answersForRound('club-home-position', GUNNERS, 'apps', 200).map((a) => a.name)

  assert.ok(names.includes('Home Striker 0'))
  // The best goalscorer on the fixture, and from the wrong country.
  assert.ok(!names.includes('Foreign Striker'))
  assert.ok(!names.includes('Home Keeper'))
  assert.ok(!names.includes('Home Striker Elsewhere'))
  assert.equal(names.length, ROUND_SIZE * 2)
})

test('the pool carries no badge, like every other position round', () => {
  for (const a of answersForRound('club-home-position', GUNNERS, 'apps', 200)) {
    assert.equal(a.value, 0, `${a.name} carries no number`)
    assert.ok(!a.unit, `${a.name} carries no unit`)
  }
})

test('the pool is still ordered by who actually played', () => {
  const names = answersForRound('club-home-position', GUNNERS, 'apps', 200).map((a) => a.name)
  assert.deepEqual(names.slice(0, 3), ['Home Striker 0', 'Home Striker 1', 'Home Striker 2'])
})

test('it is offered only when the pool is twice the board', () => {
  assert.equal(getType('club-home-position')?.minAnswers, ROUND_SIZE * 2)
  for (const c of candidatesForType('club-home-position')) {
    assert.ok(c.answer_count >= ROUND_SIZE * 2, `${c.title} has only ${c.answer_count}`)
  }
})

test('the title names the country the way the room says it', () => {
  const [board] = candidatesForType('club-home-position')
  assert.equal(board.title, 'Arsenal English strikers')
  // Carried in the params, because it is the question and not a filter. A
  // round frozen today is still asking about Englishmen tomorrow.
  assert.equal(board.params.nationality, 'England')
})

test('the country is the CLUB\'s, not a fixed one', () => {
  // The same cross at an Italian club asks about Italians, and the fixture
  // above is all English — so a Juventus board must not inherit it.
  for (let i = 0; i < ROUND_SIZE * 2; i++) {
    player(`Italiano ${i}`, 'Italy', 'Striker', 'Juventus', 100 - i)
  }
  sqlite
    .prepare(
      `UPDATE career_statistics SET division = 'Serie A', league = 'Serie A'
       WHERE club = 'Juventus'`,
    )
    .run()
  const juve = candidatesForType('club-home-position').find((c) => c.title.startsWith('Juventus'))
  assert.ok(juve, 'Juventus is offered')
  assert.equal(juve.title, 'Juventus Italian strikers')
})

test('the round gives away both halves of its question', () => {
  // "Arsenal English strikers" has said the position AND the nationality, so
  // the clue card must spend a clue on neither. This is the one place it
  // differs from the foreign board, where the nationality is the best clue
  // on the sheet.
  assert.deepEqual(impliedCluesFor('club-home-position').sort(), ['nationality', 'position'])
  assert.deepEqual(impliedCluesFor('club-foreign-position').sort(), ['position'])
})
