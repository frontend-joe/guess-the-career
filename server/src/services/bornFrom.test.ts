import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'

process.env.AUTH_SECRET = 'test-only'
process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'born-test-')), 'db.sqlite')
const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const rooms = await import('./gameRooms.ts')
const t = await import('./tenable.ts')
const { nextDue, countRound } = await import('./roundBirthYears.ts')
const { tenableRouter } = await import('../routes/tenable.ts')
const app = new Hono().route('/t', tenableRouter)

const host = (sqlite
  .prepare(`INSERT INTO users (email, password_hash, is_admin, display_name) VALUES ('h@x.test', '', 0, 'Host') RETURNING id`)
  .get() as { id: number }).id
const words = ['Alpha', 'Bravo', 'Carlo', 'Delta', 'Eddie', 'Foxes', 'Golfo', 'Hotel', 'India', 'Julio', 'Kilos', 'Limas', 'Mikes', 'Novem', 'Oscar']
function player(name: string, born: string | null, apps: number, nationality = 'England'): number {
  const { id } = sqlite
    .prepare(`INSERT INTO footballers (name, surname, wikipedia_url, nationality, born) VALUES (?, ?, ?, ?, ?) RETURNING id`)
    .get(name, name.split(' ').at(-1), `https://x.test/${name}_${born}_${apps}`, nationality, born) as { id: number }
  sqlite
    .prepare(`INSERT INTO career_statistics (footballer_id, club, division, league, season, league_apps, league_goals, total_apps, total_goals)
              VALUES (?, 'Arsenal', 'Premier League', 'Premier League', '2010-11', ?, 0, ?, 0)`)
    .run(id, apps, apps)
  return id
}
// Fifteen older players with the most appearances, so the plain top ten has
// nobody young in it, then eleven from 1990 on. All the young are from three
// countries.
words.forEach((w, i) => player(`Olde ${w}quist`, `19${60 + i}-05-05`, 500 - i))
words.slice(0, 11).forEach((w, i) => player(`Yung ${w}sson`, `199${i % 10}-01-01`, 100 - i, ['England', 'France', 'Spain'][i % 3]))
// Two men of one name, and the older has played more.
player('Michael Twin', '1970-01-01', 300)
const younger = player('Michael Twin', '1995-01-01', 50)
const undated = player('Mystery Undated', null, 90)

const round = (type: string, metric = 'apps') => (sqlite
  .prepare(`INSERT INTO tenable_rounds (type, params, metric, title, answer_count) VALUES (?, '{"club":"Arsenal"}', ?, ?, 30) RETURNING id`)
  .get(type, metric, type) as { id: number }).id
const club = round('club')
const nations = round('club-nationalities')
const room = (bornFrom: number | null) => rooms.createRoom({ id: host, displayName: 'Host' }, undefined, false, { bornFrom })
const films = (sqlite.prepare(`SELECT id FROM tenable_rounds WHERE title = 'Name 10 James Bond films'`).get() as { id: number }).id

test('the board is the top ten of those young enough, and says so', () => {
  const r = room(1990)
  const inst = rooms.freezeRound(r.id, club)
  rooms.startRound(r.id, inst.id)
  assert.match(inst.title, /born 1990 onwards$/)
  const answers = sqlite.prepare('SELECT name, footballer_id AS id, rank FROM game_round_answers WHERE instance_id = ? ORDER BY rank').all(inst.id) as { name: string; id: number; rank: number }[]
  assert.equal(answers.length, 12)
  assert.equal(answers[0].name, 'Yung Alphasson')
  assert.ok(answers.some((a) => a.id === younger), 'an older namesake does not take the younger down with him')
  assert.ok(!answers.some((a) => a.id === undated))
  assert.equal(rooms.roomState(rooms.roomByCode(r.code)!).bornFrom, 1990)

  const me = rooms.participantsOf(r.id)[0]
  assert.equal(rooms.submitGuess(inst.id, me, 'a', 'Yung Alphasson').verdict, 'hit')
  // Known, and top of the plain board, but the room asked for somebody else.
  const old = rooms.submitGuess(inst.id, me, 'b', 'Olde Alphaquist')
  assert.equal(old.verdict, 'miss')
  assert.equal(rooms.reshuffleForPlayer(inst.id, undated, 'mystery undated').inRound, false)
})

test('a game with no year is exactly as it was', () => {
  const inst = rooms.freezeRound(room(null).id, club)
  assert.doesNotMatch(inst.title, /born/)
  assert.equal(inst.params_json, '{"club":"Arsenal"}')
  const first = sqlite.prepare('SELECT name FROM game_round_answers WHERE instance_id = ? AND rank = 1').get(inst.id) as { name: string }
  assert.equal(first.name, 'Olde Alphaquist')
})

test('a round the year cannot fill is refused with the reason', () => {
  assert.throws(() => rooms.freezeRound(room(1999).id, club), /only has 1 answers? born 1999 onwards/)
  // Twelve players, but three countries.
  assert.throws(() => rooms.freezeRound(room(1990).id, nations), /only has 3 answers/)
})

test('an authored round has no players to be too old', () => {
  const inst = rooms.freezeRound(room(2000).id, films)
  assert.doesNotMatch(inst.title, /born/)
})

test('the picker leaves out what the year cannot fill, and regrades the rest', async () => {
  const list = async (q: string) => (await (await app.request(`/t/rounds?category=football${q}`)).json()) as { roundId: number; answerCount: number; difficulty: string }[]
  // Not counted yet, so still offered.
  assert.equal((await list('&bornFrom=1999')).length, 2)
  for (let due = nextDue(); due; due = nextDue()) countRound(due)
  assert.deepEqual((await list('')).map((r) => r.answerCount), [30, 30])
  const young = await list('&bornFrom=1990')
  assert.deepEqual(young.map((r) => r.roundId), [club])
  assert.equal(young[0].answerCount, 11, 'one of the two namesakes is counted')
  assert.equal(young[0].difficulty, 'hard')
  assert.equal((await list('&bornFrom=1999')).length, 0)
  const types = (await (await app.request('/t/rounds/types?bornFrom=1999')).json()) as { slug: string }[]
  assert.deepEqual(types.map((x) => x.slug), ['general'])

  // Asking something else means counting again.
  sqlite.prepare(`UPDATE tenable_rounds SET params = '{"club":"Chelsea"}' WHERE id = ?`).run(club)
  assert.equal(nextDue()!.id, club)
  assert.equal(t.countBornFrom('{"1989":4,"1990":2,"2001":1}', 1990), 3)
})
