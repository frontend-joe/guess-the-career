import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Ten Arsenal players, no two from the same country.
//
// The first board in the game whose rule depends on what is already up
// there. Every other round can decide a guess from the guess alone; this one
// cannot — Bukayo Saka is a correct answer right until somebody says Tony
// Adams, and after that England is spent and he is not.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'nations-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const rooms = await import('./gameRooms.ts')

function gunner(name: string, nationality: string, apps: number): void {
  const id = (sqlite
    .prepare(
      `INSERT INTO footballers (name, surname, wikipedia_url, nationality)
       VALUES (?, ?, ?, ?) RETURNING id`,
    )
    .get(
      name, name.split(' ').at(-1),
      `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}_n`, nationality,
    ) as { id: number }).id
  sqlite
    .prepare(
      `INSERT INTO career_statistics
         (footballer_id, club, division, league, season, league_apps, league_goals,
          total_apps, total_goals)
       VALUES (?, 'Arsenal', 'Premier League', 'Premier League', '2010-11', ?, 0, ?, 0)`,
    )
    .run(id, apps, apps)
}

// Three Englishmen, so the rule has something to bite on, and enough other
// countries that the board is a real one.
gunner('Tony Adams', 'England', 500)
gunner('Bukayo Saka', 'England', 200)
gunner('Ashley Cole', 'England', 190)
gunner('Dennis Bergkamp', 'Netherlands', 420)
gunner('Patrick Vieira', 'France', 400)
// A second Cole, from somewhere else: a surname sweep must take him AND
// stop at one Englishman.
gunner('Carlo Cole', 'Italy', 150)
for (const [i, nation] of [
  'Spain', 'Germany', 'Brazil', 'Sweden', 'Denmark', 'Nigeria', 'Cameroon',
  'Chile', 'Ireland', 'Switzerland', 'Belgium', 'Japan', 'Greece', 'Iceland',
  'Australia', 'Ghana', 'Norway', 'Portugal', 'Wales', 'Scotland', 'Croatia',
  'Serbia', 'Ukraine', 'Egypt',
].entries()) {
  gunner(`Player ${nation}`, nation, 140 - i)
}

gunner('Predrag Mijatović', 'Serbia and Montenegro', 90)

const roundId = (sqlite
  .prepare(
    `INSERT INTO tenable_rounds (category, type, params, metric, title, answer_count)
     VALUES ('football', 'club-nationalities', ?, 'apps', 'Arsenal players (10 different nationalities)', 30)
     RETURNING id`,
  )
  .get(JSON.stringify({ club: 'Arsenal' })) as { id: number }).id

let n = 0
function round() {
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get(`nations-${++n}@example.com`) as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const host = rooms.participantsOf(room.id)[0]
  const inst = rooms.freezeRound(room.id, roundId)
  rooms.startRound(room.id, inst.id)
  return { host, inst, room }
}

function foundNames(instanceId: number): string[] {
  return (sqlite
    .prepare('SELECT name FROM game_round_answers WHERE instance_id = ? AND found_at_ms IS NOT NULL ORDER BY found_at_ms, rank')
    .all(instanceId) as { name: string }[]).map((r) => r.name)
}

test('the first player of a country takes it', () => {
  const { host, inst } = round()
  const r = rooms.submitGuess(inst.id, host, 'g1', 'Tony Adams')
  assert.equal(r.verdict, 'hit')
  assert.equal(r.name, 'Tony Adams')
})

test('a second player of a spent country is refused, by the country', () => {
  const { host, inst } = round()
  rooms.submitGuess(inst.id, host, 'g1', 'Tony Adams')
  const r = rooms.submitGuess(inst.id, host, 'g2', 'Bukayo Saka')
  assert.equal(r.verdict, 'duplicate')
  // The COUNTRY, not the player: Saka is nowhere near the board and saying
  // he is "already up there" would be a plain lie. This is what makes the
  // toast read "England · already up there" with no change to either app.
  assert.equal(r.name, 'England')
  assert.deepEqual(foundNames(inst.id), ['Tony Adams'])
})

test('a different country still scores', () => {
  const { host, inst } = round()
  rooms.submitGuess(inst.id, host, 'g1', 'Tony Adams')
  const r = rooms.submitGuess(inst.id, host, 'g2', 'Dennis Bergkamp')
  assert.equal(r.verdict, 'hit')
  assert.deepEqual(foundNames(inst.id), ['Tony Adams', 'Dennis Bergkamp'])
})

test('naming the same man twice is still a duplicate of the man', () => {
  // The rule above must not swallow the ordinary case: say Adams twice and
  // you are being told about Adams, not about England.
  const { host, inst } = round()
  rooms.submitGuess(inst.id, host, 'g1', 'Tony Adams')
  const r = rooms.submitGuess(inst.id, host, 'g2', 'Tony Adams')
  assert.equal(r.verdict, 'duplicate')
  assert.equal(r.name, 'Tony Adams')
})

test('a surname sweep takes one per country, not two', () => {
  // "Cole" names Ashley (England) and Carlo (Italy). Both are open, so both
  // score — and if there were two English Coles the board would take one.
  const { host, inst } = round()
  const r = rooms.submitGuess(inst.id, host, 'g1', 'Cole')
  assert.equal(r.verdict, 'hit')
  assert.deepEqual(r.swept.sort(), ['Ashley Cole', 'Carlo Cole'])
})

test('a sweep cannot take a country a single guess would be refused', () => {
  const { host, inst } = round()
  rooms.submitGuess(inst.id, host, 'g1', 'Tony Adams')
  const r = rooms.submitGuess(inst.id, host, 'g2', 'Cole')
  // England is spent, so Ashley is not available to the sweep either.
  assert.deepEqual(r.swept, ['Carlo Cole'])
  assert.deepEqual(foundNames(inst.id), ['Tony Adams', 'Carlo Cole'])
})

test('the board badges the country, so the spent list is the board', () => {
  const { host, inst } = round()
  rooms.submitGuess(inst.id, host, 'g1', 'Tony Adams')
  const row = sqlite
    .prepare("SELECT display, value FROM game_round_answers WHERE instance_id = ? AND name = 'Tony Adams'")
    .get(inst.id) as { display: string | null; value: number }
  assert.equal(row.display, 'England')
  // And no number: this round never asked about appearances.
  assert.equal(row.value, 0)
})

test('ten different countries finishes it', () => {
  const { host, inst } = round()
  const ten = [
    'Tony Adams', 'Dennis Bergkamp', 'Patrick Vieira', 'Player Spain',
    'Player Germany', 'Player Brazil', 'Player Sweden', 'Player Denmark',
    'Player Nigeria', 'Player Cameroon',
  ]
  let last
  for (const [i, name] of ten.entries()) last = rooms.submitGuess(inst.id, host, `g${i}`, name)
  assert.equal(last?.complete, true)
  assert.equal(foundNames(inst.id).length, 10)
})

test('the reveal lists countries, not every man who could have named one', () => {
  // The pool is every Arsenal player on file, three of them English. A
  // reveal that lists all three is answering a question the round never
  // asked — "who did I miss?" on this board means a COUNTRY.
  const { host, inst, room } = round()
  rooms.submitGuess(inst.id, host, 'g1', 'Tony Adams')
  // A review is only of a round that is over.
  rooms.endRoom(room.id)
  const [past] = rooms.roomHistory(room.id)
  assert.equal(past.instanceId, inst.id)
  // Said out loud to the apps, which group the review by whether the country
  // was named and order it by the country's name. Nothing else on this
  // screen can tell them a rank means nothing here.
  assert.equal(past.perNation, true)

  const names = past.answers.map((a) => a.name)
  // England is up there, so no Englishman is a missed answer — not even the
  // two the board never saw.
  assert.ok(names.includes('Tony Adams'))
  assert.ok(!names.includes('Bukayo Saka'))
  assert.ok(!names.includes('Ashley Cole'))

  // And one man per country everywhere else.
  const nations = past.answers.map((a) => a.nationality)
  assert.equal(new Set(nations).size, nations.length)
  // Every country still going begging is offered, rather than the cap
  // spending its forty rows on Englishmen.
  assert.ok(names.includes('Dennis Bergkamp'))
  assert.ok(names.includes('Player Egypt'))
  assert.equal(past.more, 0)
})

// A player the game learns while the round is live comes in by another door.
//
// Reported from a real board: Freddie Woodman was scraped into a Liverpool
// round that already had Trent Alexander-Arnold on it, and went straight up
// as a second Englishman. The rule above is read off the frozen answers, and
// he was not among them — he did not exist yet.

test('a late arrival cannot take a country the board has spent', () => {
  const { host, inst } = round()
  rooms.submitGuess(inst.id, host, 'g1', 'Tony Adams')
  // Learned after the freeze, exactly as a scrape leaves him.
  gunner('Freddie Woodman', 'England', 120)
  const r = rooms.submitGuess(inst.id, host, 'g2', 'Freddie Woodman')
  assert.equal(r.verdict, 'duplicate')
  // The country, for the same reason the frozen board says the country.
  assert.equal(r.name, 'England')
  assert.deepEqual(foundNames(inst.id), ['Tony Adams'])
})

test('a late arrival with a country going begging still goes up', () => {
  // The guard must only bite on the spent country. A player learned
  // mid-round is still the best thing that happens in a round.
  const { host, inst } = round()
  rooms.submitGuess(inst.id, host, 'g1', 'Tony Adams')
  gunner('Paolo Guerrero', 'Peru', 118)
  const r = rooms.submitGuess(inst.id, host, 'g2', 'Paolo Guerrero')
  assert.equal(r.verdict, 'hit')
  assert.deepEqual(foundNames(inst.id), ['Tony Adams', 'Paolo Guerrero'])
})

test('Serbia and Montenegro spends Serbia, whose flag it shows', () => {
  const { host, inst } = round()
  assert.equal(rooms.submitGuess(inst.id, host, 'g1', 'Mijatovic').verdict, 'hit')
  const r = rooms.submitGuess(inst.id, host, 'g2', 'Player Serbia')
  assert.equal(r.verdict, 'duplicate')
  assert.equal(r.name, 'Serbia')
})
