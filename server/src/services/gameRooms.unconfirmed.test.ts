import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// "Wrong" and "we cannot tell" are different answers.
//
// Ferrie Bodde played 33 League One games for Swansea and was told he was not
// on a board of Dutch League One players, because Swansea's season was filed
// under a name no round knows. Migration 0147 reads that name and 0148 enters
// his seasons. This covers the next one: a player who fits, whose club's
// history has a hole where the answer would be.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'unconfirmed-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const { answersForRound, leagueUnknownFor } = await import('./tenable.ts')
const { replaceCareerStatistics } = await import('./footballers.ts')
const { reduceEvents } = await import('./boardReplay.ts')

const DUTCH = { nationality: 'Netherlands', league: 'League One' }

function player(name: string, nationality: string, club: string, years: string, apps: number | null): number {
  const { id } = sqlite
    .prepare(
      `INSERT INTO footballers (name, first_name, surname, wikipedia_url, nationality, position)
       VALUES (?, ?, ?, ?, ?, 'Midfielder') RETURNING id`,
    )
    .get(name, name.split(' ')[0], name.split(' ').pop(), `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}`, nationality) as { id: number }
  sqlite
    .prepare(`INSERT INTO career_stints (footballer_id, sort_order, years, club, apps, goals) VALUES (?, 0, ?, ?, ?, 0)`)
    .run(id, years, club, apps)
  return id
}
function season(club: string, year: number, league: string): void {
  sqlite
    .prepare(`INSERT INTO club_seasons (club, season, season_year, division_raw, league) VALUES (?, ?, ?, ?, ?)`)
    .run(club, String(year), year, league, league)
}

// 2009 is the hole.
season('Holeton', 2008, 'League One')
season('Holeton', 2010, 'League One')
season('Holeton', 2011, 'EFL Championship')
season('Abroad', 2009, 'Eredivisie')

test('Bodde is on the board with the 33 he played', () => {
  const row = answersForRound('nationality', DUTCH, 'apps').find((a) => a.name === 'Ferrie Bodde')
  assert.equal(row?.value, 33)
})

test('a scrape that finds no table leaves hand-entered seasons alone', async () => {
  const { id } = sqlite.prepare("SELECT id FROM footballers WHERE name = 'Ferrie Bodde'").get() as { id: number }
  await replaceCareerStatistics(id, [])
  const { n } = sqlite.prepare('SELECT COUNT(*) AS n FROM career_statistics WHERE footballer_id = ?').get(id) as { n: number }
  assert.equal(n, 3)
})

test('a spell in the missing season cannot be ruled out', () => {
  const id = player('Jan Gap', 'Netherlands', 'Holeton', '2009–2010', 20)
  assert.equal(leagueUnknownFor('nationality', DUTCH, 'apps', id), true)
  // Still only for the round he otherwise fits, and one that asks a league.
  assert.equal(leagueUnknownFor('nationality', { ...DUTCH, nationality: 'Spain' }, 'apps', id), false)
  assert.equal(leagueUnknownFor('continent-league', { continent: 'africa', league: 'League One' }, 'apps', id), false)
  assert.equal(leagueUnknownFor('club', { club: 'Holeton' }, 'apps', id), false)
  // No goals in the spell, so a goals board loses nothing.
  assert.equal(leagueUnknownFor('nationality', DUTCH, 'goals', id), false)
})

test('a spell we can place somewhere else is a real no', () => {
  const placed = player('Piet Placed', 'Netherlands', 'Holeton', '2011–2012', 20)
  assert.equal(leagueUnknownFor('nationality', DUTCH, 'apps', placed), false)
  const never = player('Kees Never', 'Netherlands', 'Abroad', '2005–2012', 90)
  assert.equal(leagueUnknownFor('nationality', DUTCH, 'apps', never), false)
  const unused = player('Wim Bench', 'Netherlands', 'Holeton', '2009–2010', 0)
  assert.equal(leagueUnknownFor('nationality', DUTCH, 'apps', unused), false)
})

test('the chip says so, and a later correction clears it', () => {
  const ev = (seq: number, type: string, payload: object) => ({
    seq, t_ms: seq, type, actor_participant_id: 1, payload: JSON.stringify(payload),
  })
  const log = [ev(1, 'guess', { raw: 'Gap', verdict: 'miss' }), ev(2, 'guess_unconfirmed', { raw: 'Gap' })]
  assert.equal(reduceEvents(log).guesses[0].unconfirmed, true)
  assert.equal(reduceEvents(log).guesses[0].verdict, 'miss')
  const fixed = [...log, ev(3, 'near_miss', { name: 'Jan Gap', rank: 12, value: 3, neared: ['Gap'] })]
  assert.equal(reduceEvents(fixed).guesses[0].unconfirmed, false)
})

test('guessing him goes grey, not red, and files him for filling in', async () => {
  const rooms = await import('./gameRooms.ts')
  const realFetch = globalThis.fetch
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ query: { search: [] } }), { status: 200 })) as typeof globalThis.fetch
  try {
    for (let i = 0; i < 10; i++) player(`Board Man${'abcdefghij'[i]}`, 'Netherlands', 'Holeton', '2008–2009', 50 + i)
    const roundId = (sqlite
      .prepare(
        `INSERT INTO tenable_rounds (category, type, params, metric, title, answer_count)
         VALUES ('football', 'nationality', ?, 'apps', 'Dutch League One players', 10) RETURNING id`,
      )
      .get(JSON.stringify(DUTCH)) as { id: number }).id
    const user = sqlite
      .prepare("INSERT INTO users (email, password_hash, display_name) VALUES ('u@example.com', 'x', 'Host') RETURNING id")
      .get() as { id: number }
    const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
    const host = rooms.participantsOf(room.id)[0]
    const inst = rooms.freezeRound(room.id, roundId)
    rooms.startRound(room.id, inst.id)

    const chips = () => reduceEvents(
      sqlite.prepare('SELECT seq, t_ms, type, actor_participant_id, payload FROM game_events WHERE instance_id = ? ORDER BY seq')
        .all(inst.id) as never,
    ).guesses

    // The first shout goes to Wikipedia, which has nothing to add.
    assert.equal(rooms.submitGuess(inst.id, host, 'u1', 'Jan Gap').verdict, 'miss')
    for (let i = 0; i < 80 && !chips()[0].unconfirmed; i++) await new Promise((r) => setTimeout(r, 100))
    assert.equal(chips()[0].unconfirmed, true)

    // The second is answered on the spot.
    const again = rooms.submitGuess(inst.id, host, 'u2', 'Jan Gap')
    assert.equal(again.unconfirmed, true)
    assert.equal(again.known, 'Jan Gap')
    assert.equal(again.stateVersion, rooms.roomByCode(room.code)?.state_version)

    const filed = sqlite
      .prepare("SELECT status, reason FROM game_guess_reviews WHERE instance_id = ? AND raw_norm = 'jan gap'")
      .get(inst.id)
    assert.deepEqual(filed, { status: 'resolved', reason: 'league_unknown' })

    // And a man we can place elsewhere is still plainly wrong.
    rooms.submitGuess(inst.id, host, 'u3', 'Piet Placed')
    await new Promise((r) => setTimeout(r, 2500))
    assert.equal(chips().at(-1)?.raw, 'Piet Placed')
    assert.equal(chips().at(-1)?.unconfirmed, false)
  } finally {
    globalThis.fetch = realFetch
  }
})
