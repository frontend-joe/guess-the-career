import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Which answer a guess refers to, when more than one of them fits.
//
// The board that forced this: "Serie A players with 4-letter surnames (most
// appearances)" holds Cristiano Doni at 8th, and ALSO a Roma goalkeeper whose
// entire name is "Doni", 23rd with 149 appearances — deep enough to be off
// the board but shallow enough to be in the frozen fifty. Typing "Doni" at an
// empty 8th slot came back as a near miss on the keeper.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'pick-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const rooms = await import('./gameRooms.ts')
const { reduceEvents } = await import('./boardReplay.ts')

function player(name: string, apps: number): void {
  const id = (sqlite
    .prepare(
      `INSERT INTO footballers (name, surname, wikipedia_url, nationality)
       VALUES (?, ?, ?, 'Italy') RETURNING id`,
    )
    .get(name, name.split(' ').at(-1), `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}`) as { id: number }).id
  sqlite
    .prepare(
      `INSERT INTO career_statistics
         (footballer_id, club, division, league, season, league_apps, league_goals)
       VALUES (?, 'Doniville', 'Serie A', 'Serie A', '2010-11', ?, 0)`,
    )
    .run(id, apps)
}

// Eight ahead of him, so Cristiano Doni is 9th and on the board…
for (let i = 1; i <= 8; i++) player(`Filler ${i}`, 500 - i)
player('Cristiano Doni', 278)
player('Filler 9', 270)
// …and five more between, so the keeper is 15th: off the board, inside the
// frozen fifty. Exactly the shape of the real round.
for (let i = 10; i <= 13; i++) player(`Filler ${i}`, 200 + i)
player('Doni', 149)

const roundId = (sqlite
  .prepare(
    `INSERT INTO tenable_rounds (category, type, params, metric, title, answer_count)
     VALUES ('football', 'club', ?, 'apps', 'Doniville players (most appearances)', 10) RETURNING id`,
  )
  .get(JSON.stringify({ club: 'Doniville' })) as { id: number }).id

let hostNo = 0
function liveRound() {
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get(`pick-${++hostNo}@example.com`) as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const host = rooms.participantsOf(room.id)[0]
  const inst = rooms.freezeRound(room.id, roundId)
  rooms.startRound(room.id, inst.id)
  return { room, host, inst }
}

test('a bare surname fills the open slot, not the exact match that is off the board', () => {
  const { host, inst } = liveRound()
  const result = rooms.submitGuess(inst.id, host, 'g1', 'Doni')

  assert.equal(result.verdict, 'hit')
  assert.equal(result.name, 'Cristiano Doni')
  assert.equal(result.rank, 9)
})

test('once the slot is filled the exact match is the near miss it always was', () => {
  const { host, inst } = liveRound()
  rooms.submitGuess(inst.id, host, 'g1', 'Cristiano Doni')

  // Nothing open fits any more, so the keeper is the honest reading — and
  // "15th, 149 apps" is a useful thing to be told.
  const again = rooms.submitGuess(inst.id, host, 'g2', 'Doni')
  assert.equal(again.verdict, 'near')
  assert.equal(again.name, 'Doni')
  assert.equal(again.rank, 15)
})

test('an exact full name still beats a surname that fits somebody else', () => {
  // The rule this replaced was put there for Javier and Cristiano Zanetti,
  // both on the board. Naming one in full must not credit the other.
  const { host, inst } = liveRound()
  const result = rooms.submitGuess(inst.id, host, 'g1', 'Cristiano Doni')
  assert.equal(result.verdict, 'hit')
  assert.equal(result.name, 'Cristiano Doni')
})

// ── A forename the whole board shares ───────────────────────────────────────
//
// Reported from a real game: "La Liga players named Fernando" was solved by
// typing Fernando six times. The word fit every row, and picking the first
// row still unfound handed them over one at a time.

function clubPlayer(name: string, apps: number): void {
  const id = (sqlite
    .prepare(
      `INSERT INTO footballers (name, surname, wikipedia_url, nationality)
       VALUES (?, ?, ?, 'Spain') RETURNING id`,
    )
    .get(name, name.split(' ').at(-1), `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}_es`) as { id: number }).id
  sqlite
    .prepare(
      `INSERT INTO career_statistics
         (footballer_id, club, division, league, season, league_apps, league_goals)
       VALUES (?, 'Fernandoville', 'La Liga', 'La Liga', '2010-11', ?, 0)`,
    )
    .run(id, apps)
}

for (const [i, surname] of ['Hierro', 'Morientes', 'Caceres', 'Llorente', 'Torres', 'Redondo'].entries()) {
  clubPlayer(`Fernando ${surname}`, 500 - i)
}
for (let i = 1; i <= 4; i++) clubPlayer(`Padding ${i}`, 300 - i)

const sharedRoundId = (sqlite
  .prepare(
    `INSERT INTO tenable_rounds (category, type, params, metric, title, answer_count)
     VALUES ('football', 'club', ?, 'apps', 'Fernandoville players (most appearances)', 10) RETURNING id`,
  )
  .get(JSON.stringify({ club: 'Fernandoville' })) as { id: number }).id

function sharedRound() {
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get(`shared-${++hostNo}@example.com`) as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const host = rooms.participantsOf(room.id)[0]
  const inst = rooms.freezeRound(room.id, sharedRoundId)
  rooms.startRound(room.id, inst.id)
  return { host, inst }
}

test('a shared forename is not a guess at anybody, however often it is typed', () => {
  const { host, inst } = sharedRound()
  // A football miss queues a Wikipedia lookup, and this test is about to make
  // six of them. Marking the name settled first keeps the suite off the
  // network — learnUnknownName skips anything already reviewed.
  sqlite
    .prepare(
      "INSERT INTO game_guess_reviews (instance_id, raw, raw_norm, status) VALUES (?, 'Fernando', 'fernando', 'rejected')",
    )
    .run(inst.id)
  for (let i = 0; i < 6; i++) {
    const result = rooms.submitGuess(inst.id, host, `g${i}`, 'Fernando')
    assert.equal(result.verdict, 'miss')
    assert.equal(result.rank, null)
  }
})

test('the surname still scores, which is the whole point of the rule', () => {
  const { host, inst } = sharedRound()
  const result = rooms.submitGuess(inst.id, host, 'g1', 'Torres')
  assert.equal(result.verdict, 'hit')
  assert.equal(result.name, 'Fernando Torres')
})

// ── A first name that contradicts the board ─────────────────────────────────
//
// Reported from a real game: "Marcus Thuram" guessed at a Parma board holding
// Lilian came back as already found. That is the worst answer available — it
// tells you the man you named is up there when he is not.

clubPlayer('Lilian Thuram', 400)
// Known to the database, but he never played for this club, so he is not
// among the frozen answers at all.
sqlite
  .prepare(
    `INSERT INTO footballers (name, surname, wikipedia_url, nationality)
     VALUES ('Marcus Thuram', 'Thuram', 'https://en.wikipedia.org/wiki/Marcus_Thuram', 'France')`,
  )
  .run()

test('naming a different player with the same surname is wrong, not a duplicate', () => {
  const { host, inst } = sharedRound()
  // Marcus never played here, so he is now looked up as well as named back.
  // Marking him settled keeps the suite off the network.
  sqlite
    .prepare(
      "INSERT INTO game_guess_reviews (instance_id, raw, raw_norm, status) VALUES (?, 'Marcus Thuram', 'marcus thuram', 'rejected')",
    )
    .run(inst.id)

  assert.equal(rooms.submitGuess(inst.id, host, 'g1', 'Thuram').verdict, 'hit')

  const marcus = rooms.submitGuess(inst.id, host, 'g2', 'Marcus Thuram')
  assert.equal(marcus.verdict, 'miss')
  assert.equal(marcus.rank, null)
  // And because the database does know him, the room can say so rather than
  // leaving the guesser wondering whether they spelled it wrong.
  assert.equal(marcus.known, 'Marcus Thuram')
})

// ── A real name one letter from a found one ─────────────────────────────────
//
// Reported from a real game: a Barcelona board with Pedro already up, and
// "Pedri" came back as already found. They are two different footballers
// whose names differ by a single character, and the board was telling the
// guesser that the man they named was on it.

clubPlayer('Pedro', 450)

test('a spelling cannot claim an answer somebody has already found', () => {
  const { host, inst } = sharedRound()
  // Pedri is unknown to this database, exactly as he was to the real one, so
  // the miss would otherwise queue a Wikipedia lookup. See the Fernando test.
  sqlite
    .prepare(
      "INSERT INTO game_guess_reviews (instance_id, raw, raw_norm, status) VALUES (?, 'Pedri', 'pedri', 'rejected')",
    )
    .run(inst.id)

  assert.equal(rooms.submitGuess(inst.id, host, 'g1', 'Pedro').verdict, 'hit')

  const pedri = rooms.submitGuess(inst.id, host, 'g2', 'Pedri')
  assert.equal(pedri.verdict, 'miss')
  assert.equal(pedri.rank, null)
})

test('an exact name is still told it is already up there', () => {
  const { host, inst } = sharedRound()
  assert.equal(rooms.submitGuess(inst.id, host, 'g1', 'Pedro').verdict, 'hit')
  // Only spellings lost the duplicate path. Typing the name itself a second
  // time deserves the answer it always gave.
  assert.equal(rooms.submitGuess(inst.id, host, 'g2', 'Pedro').verdict, 'duplicate')
})

// ── The same surname, twice ─────────────────────────────────────────────────
//
// Reported from a real game: a QPR board where Damiano shouted "Remy", put
// Loïc Rémy up, and the next person to shout "Remy" was told in red that
// they were wrong. Surnames are how the game is actually played, and the
// duplicate verdict was reachable almost only by people typing the whole
// name — `exact` compares against the full name_norm, and "remy" is not
// "loic remy".

test('a surname already up there is a duplicate, not a miss', () => {
  const { host, inst } = sharedRound()
  assert.equal(rooms.submitGuess(inst.id, host, 'g1', 'Torres').verdict, 'hit')

  const again = rooms.submitGuess(inst.id, host, 'g2', 'Torres')
  assert.equal(again.verdict, 'duplicate')
  assert.equal(again.rank, 5)
})

test('an accent is no more of an obstacle the second time than the first', () => {
  // The reported case exactly: the board spells him Rémy and nobody types
  // the accent. Normalisation handles it on the way up, and has to go on
  // handling it once he is there.
  // High enough to be ON the board: a player below the cut is a near miss
  // the second time as well as the first, which is a different rule.
  clubPlayer('Loïc Rémy', 490)
  const { host, inst } = sharedRound()
  assert.equal(rooms.submitGuess(inst.id, host, 'g1', 'Remy').verdict, 'hit')
  assert.equal(rooms.submitGuess(inst.id, host, 'g2', 'Remy').verdict, 'duplicate')
})

test('a near miss still outranks a duplicate when both fit', () => {
  // Order matters: the keeper is 15th and UNFOUND, so "Doni" after Cristiano
  // is taken must still report the near miss rather than the player it can
  // now also call a duplicate. Being told "15th, 149 apps" is worth more
  // than being told something you already knew.
  const { host, inst } = liveRound()
  assert.equal(rooms.submitGuess(inst.id, host, 'g1', 'Cristiano Doni').verdict, 'hit')
  const again = rooms.submitGuess(inst.id, host, 'g2', 'Doni')
  assert.equal(again.verdict, 'near')
  assert.equal(again.rank, 15)
})

test('a typo is still forgiven while the slot is open', () => {
  const { host, inst } = sharedRound()
  sqlite
    .prepare(
      "INSERT INTO game_guess_reviews (instance_id, raw, raw_norm, status) VALUES (?, 'Pedrq', 'pedrq', 'rejected')",
    )
    .run(inst.id)
  // The latitude is not removed, only stopped from claiming a taken slot.
  // "Pedrq" is nobody, so it is still read as a misspelling of Pedro.
  const result = rooms.submitGuess(inst.id, host, 'g1', 'Pedrq')
  assert.equal(result.verdict, 'hit')
  assert.equal(result.name, 'Pedro')
})

test('once the database knows him, his name is never a typo of another', () => {
  // The second half of the fix, and the reason the miss above matters: an
  // unmatched guess is queued for a Wikipedia lookup, so a swallowed "Pedri"
  // could never teach us he exists. Here he has been learned.
  sqlite
    .prepare(
      `INSERT INTO footballers (name, surname, wikipedia_url, nationality)
       VALUES ('Pedri', 'Pedri', 'https://en.wikipedia.org/wiki/Pedri', 'Spain')`,
    )
    .run()
  const { host, inst } = sharedRound()
  // He never played here either, so he is looked up as well as named back.
  // Marking him settled keeps the suite off the network.
  sqlite
    .prepare(
      "INSERT INTO game_guess_reviews (instance_id, raw, raw_norm, status) VALUES (?, 'Pedri', 'pedri', 'rejected')",
    )
    .run(inst.id)
  // Pedro is UNFOUND this time, so the found-answer rule cannot be what saves
  // it. Being a real name of his own is.
  const result = rooms.submitGuess(inst.id, host, 'g1', 'Pedri')
  assert.equal(result.verdict, 'miss')
  assert.equal(result.known, 'Pedri')
})

// ── Several of them share a surname ─────────────────────────────────────────
//
// Reported from a real game: "Premier League players, surnames starting C"
// held Andy Cole, Ashley Cole and Joe Cole, and "Cole" filled one of them per
// guess. Typing the same word three times is not playing the game.

function coleville(name: string, apps: number): void {
  const id = (sqlite
    .prepare(
      `INSERT INTO footballers (name, surname, wikipedia_url, nationality)
       VALUES (?, ?, ?, 'England') RETURNING id`,
    )
    .get(name, name.split(' ').at(-1), `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}_c`) as { id: number }).id
  sqlite
    .prepare(
      `INSERT INTO career_statistics
         (footballer_id, club, division, league, season, league_apps, league_goals)
       VALUES (?, 'Coleville', 'Premier League', 'Premier League', '2010-11', ?, 0)`,
    )
    .run(id, apps)
}

coleville('Jamie Carragher', 508)
coleville('Andy Cole', 414)
coleville('Ashley Cole', 385)
coleville('Joe Cole', 378)
// Off the board, so a sweep cannot reach past the ten that are on it.
for (let i = 1; i <= 8; i++) coleville(`Clearance ${i}`, 300 - i)
// Deep enough to be frozen but not on the board, and a Cole — the sweep must
// leave him where he is.
coleville('Carlton Cole', 120)

const coleRoundId = (sqlite
  .prepare(
    `INSERT INTO tenable_rounds (category, type, params, metric, title, answer_count)
     VALUES ('football', 'club', ?, 'apps', 'Coleville players (most appearances)', 10) RETURNING id`,
  )
  .get(JSON.stringify({ club: 'Coleville' })) as { id: number }).id

function coleRound() {
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get(`cole-${++hostNo}@example.com`) as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const host = rooms.participantsOf(room.id)[0]
  const inst = rooms.freezeRound(room.id, coleRoundId)
  rooms.startRound(room.id, inst.id)
  return { host, inst }
}

function foldedBoard(instanceId: number) {
  const events = sqlite
    .prepare('SELECT seq, t_ms, type, actor_participant_id, payload FROM game_events WHERE instance_id = ? ORDER BY t_ms, seq')
    .all(instanceId) as Parameters<typeof reduceEvents>[0]
  return reduceEvents(events)
}

function foundNames(instanceId: number): string[] {
  return (sqlite
    .prepare('SELECT name FROM game_round_answers WHERE instance_id = ? AND found_at_ms IS NOT NULL ORDER BY rank')
    .all(instanceId) as { name: string }[]).map((r) => r.name)
}

test('one surname fills every open slot it names', () => {
  const { host, inst } = coleRound()
  const result = rooms.submitGuess(inst.id, host, 'g1', 'Cole')
  assert.equal(result.verdict, 'hit')
  // The answer reported back is the highest of them, as it always was.
  assert.equal(result.name, 'Andy Cole')
  assert.deepEqual(foundNames(inst.id), ['Andy Cole', 'Ashley Cole', 'Joe Cole'])
})

// ── Saying so ───────────────────────────────────────────────────────────────
//
// The sweep worked and was invisible: three rows turned green in one instant
// and nothing on any screen joined them up. These pin the report of it — the
// guess result the route pushes from, and the board fold every client and
// the recording read.

test('a sweep reports everyone it took', () => {
  const { host, inst } = coleRound()
  const result = rooms.submitGuess(inst.id, host, 'g1', 'Cole')
  assert.deepEqual(result.swept, ['Andy Cole', 'Ashley Cole', 'Joe Cole'])
})

test('an ordinary hit is not a sweep', () => {
  // One name, so the room hears nothing. The guard the push ping reads is
  // length > 1, and a single answer must never trip it.
  const { host, inst } = coleRound()
  const result = rooms.submitGuess(inst.id, host, 'g1', 'Jamie Carragher')
  assert.deepEqual(result.swept, ['Jamie Carragher'])
})

test('a miss sweeps nobody', () => {
  const { host, inst } = coleRound()
  assert.deepEqual(rooms.submitGuess(inst.id, host, 'g1', 'Nobody At All').swept, [])
})

test('the board fold carries the sweep, with the word that did it', () => {
  const { host, inst } = coleRound()
  rooms.submitGuess(inst.id, host, 'g1', 'Cole')
  const sweep = foldedBoard(inst.id).sweep
  assert.ok(sweep)
  assert.equal(sweep.raw, 'Cole')
  assert.deepEqual(sweep.names, ['Andy Cole', 'Ashley Cole', 'Joe Cole'])
  assert.deepEqual(sweep.ranks, [2, 3, 4])
  assert.equal(sweep.byParticipantId, host.id)
})

test('a board nobody swept has no sweep on it', () => {
  const { host, inst } = coleRound()
  rooms.submitGuess(inst.id, host, 'g1', 'Jamie Carragher')
  assert.equal(foldedBoard(inst.id).sweep, null)
})

test('a sweep does not reach a Cole who is off the board', () => {
  const { host, inst } = coleRound()
  rooms.submitGuess(inst.id, host, 'g1', 'Cole')
  const carlton = (sqlite
    .prepare("SELECT found_at_ms FROM game_round_answers WHERE instance_id = ? AND name = 'Carlton Cole'")
    .get(inst.id) as { found_at_ms: number | null })
  assert.equal(carlton.found_at_ms, null)
})

test('a first name still names one player', () => {
  const { host, inst } = coleRound()
  const result = rooms.submitGuess(inst.id, host, 'g1', 'Joe Cole')
  assert.equal(result.verdict, 'hit')
  // Andy and Ashley contradict the first name, so they are nobody's to claim.
  assert.deepEqual(foundNames(inst.id), ['Joe Cole'])
})

test('a misspelling claims one slot, never a crowd', () => {
  const { host, inst } = coleRound()
  // One edit from Cole, and forgiving that across three different players is
  // a far larger favour than the typo rule intends.
  const result = rooms.submitGuess(inst.id, host, 'g1', 'Colr')
  assert.equal(result.verdict, 'hit')
  assert.deepEqual(foundNames(inst.id), ['Andy Cole'])
})

// ── A namesake who was never the one meant ──────────────────────────────────
//
// Reported from a real game: "Ederson" at a Brazilian Premier League board
// came back as nobody, and the Manchester City goalkeeper — top of that board
// by a distance — was never looked up. The only Éderson the database held was
// the Atalanta midfielder born in 1999, normalising away the accent made him
// the only Ederson too, and a whole-name match used to be taken as an
// identification and left unquestioned.
//
// So a known name that fits nothing about the round is a name we have not yet
// heard, however completely it was typed. We still say it back, because the
// man is real and the spelling was fine.

function elsewherePlayer(name: string): void {
  const id = (sqlite
    .prepare(
      `INSERT INTO footballers (name, surname, wikipedia_url, nationality)
       VALUES (?, ?, ?, 'Brazil') RETURNING id`,
    )
    .get(name, name.split(' ').at(-1), `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}_br`) as { id: number }).id
  sqlite
    .prepare(
      `INSERT INTO career_statistics
         (footballer_id, club, division, league, season, league_apps, league_goals)
       VALUES (?, 'Atalanta', 'Serie A', 'Serie A', '2018-19', 90, 0)`,
    )
    .run(id)
}

elsewherePlayer('Éderson')
elsewherePlayer('Ousmane Sarr')

test('a whole name nobody here answers to is said back, and still looked up', () => {
  const { host, inst } = sharedRound()
  const result = rooms.submitGuess(inst.id, host, 'g1', 'Ederson')

  assert.equal(result.verdict, 'miss')
  // Named back: he exists, the spelling was fine, and that is worth saying.
  assert.equal(result.known, 'Éderson')
  // And looked up anyway, because this one never played here and the one who
  // did has yet to be found.
  assert.equal(result.checking, true)
})

test('a bare surname is said back too, rather than denying the name exists', () => {
  const { host, inst } = sharedRound()
  // Settled already, so the suite stays off the network — and so that the
  // lookup cannot be what rescues the message. This is the case the toast
  // used to answer with "No player called Sarr".
  sqlite
    .prepare(
      "INSERT INTO game_guess_reviews (instance_id, raw, raw_norm, status) VALUES (?, 'Sarr', 'sarr', 'rejected')",
    )
    .run(inst.id)
  const result = rooms.submitGuess(inst.id, host, 'g1', 'Sarr')

  assert.equal(result.verdict, 'miss')
  // He may not be the Sarr who was meant, but saying so beats claiming
  // nobody of that name has ever existed.
  assert.equal(result.known, 'Ousmane Sarr')
})

// ── A sweep bigger than the board has left ──────────────────────────────────
//
// Reported from a real game of "English strikers". An unordered round freezes
// its WHOLE pool on the board — a hundred and thirty-six names, of which the
// game draws ten — so when "Cole" landed on the last slot and took Andy and
// Carlton together, the round ended eleven found out of ten and Carlton was
// in no slot anybody could see. The board showed one Cole and the banner
// celebrated two.

const unorderedColesId = (sqlite
  .prepare(
    `INSERT INTO tenable_rounds (category, type, params, metric, title, answer_count)
     VALUES ('football', 'nationality-position', ?, 'apps', 'English strikers', 10) RETURNING id`,
  )
  .get(JSON.stringify({ nationality: 'England', position: 'striker' })) as { id: number }).id

function unorderedColeRound() {
  sqlite
    .prepare("UPDATE footballers SET position = 'Striker' WHERE wikipedia_url LIKE '%_c'")
    .run()
  const user = sqlite
    .prepare("INSERT INTO users (email, password_hash, display_name) VALUES (?, 'x', 'Host') RETURNING id")
    .get(`unordered-cole-${++hostNo}@example.com`) as { id: number }
  const room = rooms.createRoom({ id: user.id, displayName: 'Host' }, 'Test')
  const host = rooms.participantsOf(room.id)[0]
  const inst = rooms.freezeRound(room.id, unorderedColesId)
  rooms.startRound(room.id, inst.id)
  return { host, inst }
}

/** Nine answers that are not Coles, so the next guess is for the last slot. */
function fillNine(inst: { id: number }, host: { id: number }) {
  const names = ['Jamie Carragher', ...Array.from({ length: 8 }, (_, i) => `Clearance ${i + 1}`)]
  names.forEach((n, i) => rooms.submitGuess(inst.id, host as never, `fill${i}`, n))
}

test('a sweep takes no more than the board has left', () => {
  const { host, inst } = unorderedColeRound()
  assert.ok(!inst.ordered)
  fillNine(inst, host)
  const result = rooms.submitGuess(inst.id, host, 'g1', 'Cole')
  assert.equal(result.verdict, 'hit')
  assert.deepEqual(result.swept, [result.name])
  assert.equal(foundNames(inst.id).length, 10)
})

test('a sweep that fits is still a sweep', () => {
  // The feature is not being withdrawn — with room on the board every Cole
  // in the pool goes up, and every one of them is drawn.
  const { host, inst } = unorderedColeRound()
  const result = rooms.submitGuess(inst.id, host, 'g1', 'Cole')
  assert.deepEqual(result.swept.sort(), ['Andy Cole', 'Ashley Cole', 'Carlton Cole', 'Joe Cole'])
  assert.equal(foundNames(inst.id).length, 4)
})

test('the last slot is not celebrated as a sweep', () => {
  const { host, inst } = unorderedColeRound()
  fillNine(inst, host)
  rooms.submitGuess(inst.id, host, 'g1', 'Cole')
  assert.equal(foldedBoard(inst.id).sweep, null)
})
