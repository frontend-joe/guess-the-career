import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Who was on a club's books as a boy.
//
// The infobox keeps a youth career of its own, and it answers a question the
// senior tables cannot: not who played for Arsenal, but who was AT Arsenal
// before anybody had heard of them. Half the pool never played a senior
// minute there, which is the half this round is proudest of.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'clubyouth-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()

const { answersForRound, candidatesForType } = await import('./tenable.ts')

function player(name: string): number {
  return (sqlite
    .prepare(
      `INSERT INTO footballers (name, surname, wikipedia_url, nationality, position)
       VALUES (?, ?, ?, 'England', 'Midfielder') RETURNING id`,
    )
    .get(name, name.split(' ').pop(), `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}`) as {
    id: number
  }).id
}

// A Premier League line is what puts a club in the allow-list every club
// round is drawn from, so each club needs at least one.
function stat(id: number, club: string, apps: number): void {
  sqlite
    .prepare(
      `INSERT INTO career_statistics
         (footballer_id, sort_order, club, season, division, league, league_apps, league_goals, total_apps, total_goals)
       VALUES (?, 0, ?, '2015–16', 'Premier League', 'Premier League', ?, 0, ?, 0)`,
    )
    .run(id, club, apps, apps)
}

function stint(id: number, club: string, type: string, url: string | null = null): void {
  sqlite
    .prepare(
      `INSERT INTO career_stints (footballer_id, sort_order, years, club, club_wikipedia_url, apps, goals, stint_type)
       VALUES (?, 0, '2010–2015', ?, ?, NULL, NULL, ?)`,
    )
    .run(id, club, url, type)
}

sqlite
  .prepare(`INSERT INTO clubs (name, wikipedia_url) VALUES (?, ?)`)
  .run('Arsenal', 'https://en.wikipedia.org/wiki/Arsenal_F.C.')

// Both clubs need senior players to exist as clubs at all.
for (const club of ['Arsenal', 'Chelsea']) {
  const anchor = player(`Test ${club} Anchor`)
  stat(anchor, club, 300)
}

// Came through and played. A graduate is an academy player — the one place
// this differs from the youth-ONLY rule next door.
const graduate = player('Test Graduate')
stat(graduate, 'Arsenal', 200)
stint(graduate, 'Arsenal', 'youth')
stint(graduate, 'Arsenal', 'senior')

// Let go at fifteen and made his career elsewhere. No Arsenal statistics of
// any kind, and the best answer on the board.
const letGo = player('Test Let Go')
stat(letGo, 'Chelsea', 40)
stint(letGo, 'Arsenal', 'youth')
stint(letGo, 'Chelsea', 'senior')

// On both clubs' books as a boy — Chelsea's, and not Arsenal's alone.
const both = player('Test Both Academies')
stint(both, 'Arsenal', 'youth')
stint(both, 'Chelsea', 'youth')

// A youth row that writes the club as the academy's own article. The text is
// a name `clubs` has never heard of; the link is Arsenal's.
const linked = player('Test Linked')
stint(linked, 'Arsenal Academy', 'youth', 'https://en.wikipedia.org/wiki/Arsenal_F.C.')

// Signed as a senior and nothing else. Not an academy player.
const senior = player('Test Senior Signing')
stat(senior, 'Arsenal', 90)
stint(senior, 'Arsenal', 'senior')

const names = (club = 'Arsenal') =>
  answersForRound('club-youth', { club }, 'apps', 500).map((a) => a.name)

test('the boy who never played there is an academy player', () => {
  assert.ok(names().includes('Test Let Go'))
})

test('so is the graduate who did', () => {
  assert.ok(names().includes('Test Graduate'))
})

test('a senior signing is not', () => {
  assert.ok(!names().includes('Test Senior Signing'))
  assert.ok(!names().includes('Test Arsenal Anchor'))
})

test('a youth row is read through its link when the text is the academy', () => {
  // "Arsenal Academy" is a name nothing else in the database uses, and the
  // reserve filter would drop it outright. The link settles it.
  assert.ok(names().includes('Test Linked'))
})

test('the other club keeps its own boys', () => {
  const chelsea = names('Chelsea')
  assert.ok(chelsea.includes('Test Both Academies'))
  assert.ok(!chelsea.includes('Test Graduate'))
})

test('a thin academy is not offered as a round', () => {
  // Four boys is not a board.
  assert.deepEqual(candidatesForType('club-youth'), [])
})

test('ten is the bar, because nobody can name ten of these anyway', () => {
  // The one place the "twice the board" rule comes out backwards. A pool of
  // ten Arsenal goalkeepers is every answer there is and no question at all;
  // a pool of ten from an academy is ten more than a room will reach.
  for (let i = 0; i < 9; i++) stint(player(`Test Nine ${i}`), 'Testford', 'youth')
  assert.ok(!candidatesForType('club-youth').some((c) => c.params.club === 'Testford'))

  stint(player('Test Nine Plus One'), 'Testford', 'youth')
  const offered = candidatesForType('club-youth').find((c) => c.params.club === 'Testford')
  assert.ok(offered, 'the tenth boy makes it a round')
  assert.equal(offered.answer_count, 10)
})

test('a deep enough academy is', () => {
  for (let i = 0; i < 20; i++) {
    const id = player(`Test Apprentice ${i}`)
    stint(id, 'Arsenal', 'youth')
  }
  const arsenal = candidatesForType('club-youth').find((c) => c.params.club === 'Arsenal')
  assert.ok(arsenal, 'Arsenal is offered')
  assert.equal(arsenal.title, 'Arsenal youth players')
  assert.equal(arsenal.answer_count, 24)
})

// An academy is not a lesser league club. It is a different kind of thing:
// INF Clairefontaine never entered a league in its life and it produced
// Henry and Anelka, so the allow-list every other club round is drawn from
// would throw away the best academy board there is.
test('a club that never played a league game can still have an academy round', () => {
  for (let i = 0; i < 20; i++) {
    const id = player(`Test Cadet ${i}`)
    // Both spellings the infoboxes use. The alias map folds them, and without
    // that the pool is two halves of ten and neither is a round.
    stint(id, i % 2 ? 'INF Clairefontaine' : 'Clairefontaine', 'youth')
  }
  const names = answersForRound('club-youth', { club: 'Clairefontaine' }, 'apps', 500).map((a) => a.name)
  assert.equal(names.length, 20)

  const offered = candidatesForType('club-youth').find((c) => c.params.club === 'Clairefontaine')
  assert.ok(offered, 'Clairefontaine is offered')
  assert.equal(offered.title, 'Clairefontaine youth players')
})

test('a village side one boy passed through is still not a round', () => {
  // The depth bar is what keeps the rubbish out now that the allow-list is
  // gone. Infoboxes name hundreds of these once each.
  const id = player('Test Villager')
  stint(id, 'Stone Dominoes', 'youth')
  assert.equal(answersForRound('club-youth', { club: 'Stone Dominoes' }, 'apps', 500).length, 1)
  assert.ok(!candidatesForType('club-youth').some((c) => c.params.club === 'Stone Dominoes'))
})
