import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Foreign players in one position at a club.
//
// Two filters that each make a board on their own, crossed. The cross is what
// has to be tested: that it really is BOTH — the club's own countrymen are out
// AND the wrong position is out — and that "foreign" is measured against the
// club's country rather than against any fixed nationality.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'clubforeignpos-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()

const { answersForRound, getType, candidatesForType, clueForBoard, impliedCluesFor, ROUND_SIZE } =
  await import('./tenable.ts')

/**
 * One player at one club.
 *
 * The division is "First Division" rather than "Premier League" on purpose:
 * England does not own the name Premier League, so CLUB_COUNTRY ignores it
 * and a fixture built on it would place no club in any country at all.
 */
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

// Enough to clear the pool floor twice over, so the threshold test below is
// about the rule rather than about the size of the fixture.
for (let i = 0; i < ROUND_SIZE * 2; i++) {
  player(`Foreign Striker ${i}`, 'Brazil', 'Striker', 'Middlesbrough', 100 - i)
}
// The three kinds of near-miss the cross has to reject.
player('Home Striker', 'England', 'Striker', 'Middlesbrough', 400)
player('Foreign Keeper', 'Brazil', 'Goalkeeper', 'Middlesbrough', 400)
player('Foreign Striker Elsewhere', 'Brazil', 'Striker', 'Sunderland', 400)

const BORO = { club: 'Middlesbrough', position: 'striker' }

test('the board is the club\'s foreign players in that position, and only those', () => {
  const names = answersForRound('club-foreign-position', BORO, 'apps', 200).map((a) => a.name)

  assert.ok(names.includes('Foreign Striker 0'))
  // An Englishman at an English club is not foreign, however many games he
  // played — and he played more than any of them.
  assert.ok(!names.includes('Home Striker'))
  // Foreign, at the club, wrong job.
  assert.ok(!names.includes('Foreign Keeper'))
  // Foreign, right job, wrong club.
  assert.ok(!names.includes('Foreign Striker Elsewhere'))
  assert.equal(names.length, ROUND_SIZE * 2)
})

test('the pool carries no badge, like every other position round', () => {
  // The question is whether he was one of them. An appearance count beside
  // the name reads as a placing on a board that has none. See NO_BADGE.
  for (const a of answersForRound('club-foreign-position', BORO, 'apps', 200)) {
    assert.equal(a.value, 0, `${a.name} carries no number`)
    assert.ok(!a.unit, `${a.name} carries no unit`)
  }
})

test('the pool is still ordered by who actually played', () => {
  // Only the first two hundred answers are frozen into a round, so the order
  // decides who survives the cut even though no number is drawn. The whole
  // pool comes back regardless of the limit — a "name any ten" board is the
  // pool, exactly as club-position returns it.
  const names = answersForRound('club-foreign-position', BORO, 'apps', 200).map((a) => a.name)
  assert.deepEqual(names.slice(0, 3), ['Foreign Striker 0', 'Foreign Striker 1', 'Foreign Striker 2'])
})

test('it is offered only when the pool is twice the board', () => {
  // "Name any ten of these twelve" is a question about which two you are
  // allowed to forget, not about what you know. A cross this narrow goes
  // under the floor easily, which is the point of checking.
  assert.equal(getType('club-foreign-position')?.minAnswers, ROUND_SIZE * 2)
  for (const c of candidatesForType('club-foreign-position')) {
    assert.ok(c.answer_count >= ROUND_SIZE * 2, `${c.title} has only ${c.answer_count}`)
  }
})

test('the title reads the way the room says it', () => {
  const [board] = candidatesForType('club-foreign-position')
  assert.equal(board.title, 'Middlesbrough foreign strikers')
})

test('the round gives away the position, and the club only where it is true', () => {
  // "Middlesbrough foreign strikers" has already said what the position is,
  // and the clue card must not spend one restating the question. It has NOT
  // said where they are from — only where they are not — so the nationality
  // clue is the one still worth buying, and it is the whole reason this round
  // plays differently from "Brazilians at Middlesbrough".
  //
  // The club is not suppressed for the whole board, because the club clue
  // names the club a player turned out for MOST, which on this round is often
  // somewhere else entirely. It is dropped per answer instead, and only for
  // the players it would restate the question for.
  assert.deepEqual(impliedCluesFor('club-foreign-position').sort(), ['position'])

  const params = { club: 'Middlesbrough', position: 'Striker' }
  const own = clueForBoard('club-foreign-position', params, {
    club: 'Middlesbrough',
    clubWikiUrl: 'https://en.wikipedia.org/wiki/Middlesbrough_F.C.',
  })
  assert.equal(own.club, null)
  assert.equal(own.clubWikiUrl, null)

  const elsewhere = clueForBoard('club-foreign-position', params, {
    club: 'Juventus',
    clubWikiUrl: 'https://en.wikipedia.org/wiki/Juventus_FC',
  })
  assert.equal(elsewhere.club, 'Juventus')
  assert.equal(elsewhere.clubWikiUrl, 'https://en.wikipedia.org/wiki/Juventus_FC')

  // A round that never named a club keeps every club clue it has.
  const nationality = clueForBoard('nationality', { country: 'Brazil' }, {
    club: 'Middlesbrough',
    clubWikiUrl: null,
  })
  assert.equal(nationality.club, 'Middlesbrough')
})
