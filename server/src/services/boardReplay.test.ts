import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reduceEvents, type ReplayEvent } from './boardReplay.ts'

// reduceEvents draws both the live board and the board track of the recorded
// video. A bug here corrupts recordings that cannot be re-recorded, and it
// would not be noticed for days — hence tests on a file with no other.

const ev = (seq: number, t_ms: number, type: string, payload: unknown, actor: number | null = null): ReplayEvent => ({
  seq, t_ms, type, actor_participant_id: actor, payload: JSON.stringify(payload),
})

const LOG: ReplayEvent[] = [
  ev(1, 0, 'round_start', { title: 'Z surnames', target: 10, ordered: true, metric: 'apps', impliedClues: ['surname'] }),
  ev(2, 1000, 'guess', { raw: 'Zanetti', verdict: 'hit', matchedRank: 1 }, 7),
  ev(3, 1000, 'reveal', { rank: 1, name: 'Javier Zanetti', value: 615, unit: null }, 7),
  ev(4, 2500, 'guess', { raw: 'Nobody', verdict: 'miss', matchedRank: null }, 7),
  ev(5, 4000, 'guess', { raw: 'Zola', verdict: 'hit', matchedRank: 6 }, 7),
  ev(6, 4000, 'reveal', { rank: 6, name: 'Gianfranco Zola', value: 229, unit: null }, 7),
  ev(7, 9000, 'round_end', { reason: 'complete' }),
]

test('folds the log into a board', () => {
  const s = reduceEvents(LOG)
  assert.equal(s.title, 'Z surnames')
  assert.equal(s.target, 10)
  assert.deepEqual(s.impliedClues, ['surname'])
  assert.deepEqual(s.revealed.map((r) => r.rank), [1, 6])
  assert.equal(s.guesses.length, 3)
  assert.deepEqual(s.ended, { reason: 'complete', tMs: 9000 })
})

test('untilMs gives the board as it stood at that moment', () => {
  assert.equal(reduceEvents(LOG, 500).revealed.length, 0)
  assert.equal(reduceEvents(LOG, 1000).revealed.length, 1)
  assert.equal(reduceEvents(LOG, 3999).revealed.length, 1)
  assert.equal(reduceEvents(LOG, 4000).revealed.length, 2)
  assert.equal(reduceEvents(LOG, 8999).ended, null)
})

test('a clue appears when it was taken, not from the start', () => {
  const log = [
    LOG[0],
    ev(2, 3000, 'hint', { rank: 4, clue: { nationality: 'Italy', position: 'Defender' } }, 7),
  ]
  assert.deepEqual(reduceEvents(log, 2999).hints, [])
  const [hint] = reduceEvents(log).hints
  assert.equal(hint.rank, 4)
  assert.equal(hint.tMs, 3000)
  assert.deepEqual(hint.clue, { nationality: 'Italy', position: 'Defender' })
})

test('a hint with no clue recorded does not break the fold', () => {
  const out = reduceEvents([LOG[0], ev(2, 100, 'hint', { rank: 3, clue: null })])
  assert.deepEqual(out.hints, [
    { rank: 3, clue: null, initials: null, hidden: [], footballerId: null, spent: false, tMs: 100 },
  ])
})

// The initials are a second helping on a clue that is already up, so they
// land on the hint rather than beside it.
test('the initials attach to the clue already on that slot', () => {
  const out = reduceEvents([
    LOG[0],
    ev(2, 100, 'hint', { rank: 3, clue: { club: 'Newcastle United' } }),
    ev(3, 200, 'initials', { rank: 3, initials: 'DG' }),
  ])
  assert.deepEqual(out.hints.map((h) => [h.rank, h.initials]), [[3, 'DG']])
})

// Nothing in the app can send one — the sheet only opens once a clue is
// taken — so a stray event is dropped rather than inventing a hint with an
// empty clue to hang it off.
test('initials on a slot with no clue are dropped, not invented into one', () => {
  const out = reduceEvents([LOG[0], ev(2, 100, 'initials', { rank: 3, initials: 'DG' })])
  assert.deepEqual(out.hints, [])
})

test('revealed rows come back in rank order, not reveal order', () => {
  const out = reduceEvents([
    LOG[0],
    ev(2, 1000, 'reveal', { rank: 9, name: 'Ninth' }),
    ev(3, 2000, 'reveal', { rank: 2, name: 'Second' }),
  ])
  assert.deepEqual(out.revealed.map((r) => r.rank), [2, 9])
})

// The counterpart for a board that is not a ranking. Its ranks are positions
// in a pool longer than the board, so ordering by them means a later answer can
// appear ABOVE an earlier one and push it down a row — which is what a player
// sees as the board rearranging itself for no reason.
test('an unordered board fills in the order answers were found', () => {
  const start = ev(1, 0, 'round_start', { title: 'Cheeses', target: 10, ordered: false, metric: '' })
  const out = reduceEvents([
    start,
    ev(2, 1000, 'reveal', { rank: 14, name: 'Emmental' }),
    ev(3, 2000, 'reveal', { rank: 8, name: 'Gouda' }),
    ev(4, 3000, 'reveal', { rank: 6, name: 'Parmesan' }),
  ])
  assert.deepEqual(out.revealed.map((r) => r.name), ['Emmental', 'Gouda', 'Parmesan'])
})

// Giving up reveals everything left at one instant, so the tie-break is what
// orders them — otherwise the rows that fill at the end arrive arbitrarily.
test('answers revealed together fall back to rank order', () => {
  const start = ev(1, 0, 'round_start', { title: 'Cheeses', target: 10, ordered: false, metric: '' })
  const out = reduceEvents([
    start,
    ev(2, 1000, 'reveal', { rank: 14, name: 'Emmental' }),
    ev(3, 5000, 'give_up', { answers: [{ rank: 9, name: 'Edam' }, { rank: 2, name: 'Brie' }] }),
  ])
  assert.deepEqual(out.revealed.map((r) => r.name), ['Emmental', 'Brie', 'Edam'])
})

test('a round carries the category it belongs to', () => {
  const start = ev(1, 0, 'round_start', { title: 'Cheeses', target: 10, ordered: false, category: 'general' })
  assert.equal(reduceEvents([start]).category, 'general')
  // Rounds logged before the category existed are football's, which is what
  // every round was when they were recorded.
  assert.equal(reduceEvents([LOG[0]]).category, 'football')
})

test('input order does not matter — (t_ms, seq) is the total order', () => {
  const shuffled = [LOG[4], LOG[0], LOG[6], LOG[2], LOG[5], LOG[1], LOG[3]]
  assert.deepEqual(reduceEvents(shuffled), reduceEvents(LOG))
})

test('is pure: the same input twice gives the same board', () => {
  assert.deepEqual(reduceEvents(LOG), reduceEvents(LOG))
})

test('unknown event types and bad payloads are survivable', () => {
  const out = reduceEvents([
    LOG[0],
    ev(2, 10, 'recording_start', { slot: 1 }),
    { seq: 3, t_ms: 20, type: 'reveal', actor_participant_id: null, payload: 'not json' },
    LOG[2],
  ])
  // The malformed reveal degrades to rank 0 rather than throwing; the real
  // reveal still lands. Losing a frame beats losing the whole recording.
  assert.equal(out.revealed.length, 2)
  assert.equal(out.title, 'Z surnames')
})

test('a frozen round with no round_start still knows its title', () => {
  // A round is frozen during the lobby and started later, so between those two
  // moments the log is empty and the title can only come from the seed. The
  // apps draw the board in that window.
  const out = reduceEvents([], Number.POSITIVE_INFINITY, { title: 'Z surnames', target: 10 })
  assert.equal(out.title, 'Z surnames')
  assert.equal(out.target, 10)
})

test('round_start wins over the seed rather than being ignored', () => {
  const out = reduceEvents(LOG, Number.POSITIVE_INFINITY, { title: 'stale', target: 3 })
  assert.equal(out.title, 'Z surnames')
  assert.equal(out.target, 10)
})

test('giving up reveals the rest, marked as missed', () => {
  const out = reduceEvents([
    LOG[0],
    ev(2, 1000, 'reveal', { rank: 3, name: 'Got This One' }),
    ev(3, 5000, 'give_up', {
      answers: [
        { rank: 1, name: 'Never Got This', value: 9, unit: 'goals' },
        { rank: 2, name: 'Nor This', value: 8, unit: 'goals' },
      ],
    }),
    ev(4, 5000, 'round_end', { reason: 'gave_up' }),
  ])
  // Rank order, not reveal order, and the one that was guessed is not
  // retroactively marked as missed.
  assert.deepEqual(out.revealed.map((r) => [r.rank, r.missed]), [[1, true], [2, true], [3, false]])
  assert.equal(out.ended?.reason, 'gave_up')
})

test('a give_up with a malformed answer list does not lose the round', () => {
  const out = reduceEvents([
    LOG[0],
    ev(2, 1000, 'give_up', { answers: [null, 'nonsense', { rank: 4, name: 'Real' }] }),
  ])
  assert.deepEqual(out.revealed.map((r) => r.name), ['Real'])
})

test('a reshuffle restates the whole revealed set at its new ranks', () => {
  const out = reduceEvents([
    LOG[0],
    ev(2, 1000, 'reveal', { rank: 3, name: 'Found Early', value: 20 }),
    // A player the database had never heard of turns out to be 2nd, so
    // everyone below shifts and the one already found moves to 4.
    ev(3, 5000, 'board_reshuffle', {
      revealed: [
        { rank: 2, name: 'John Egan', value: 263, byParticipantId: 7 },
        { rank: 4, name: 'Found Early', value: 20, byParticipantId: null },
      ],
    }),
  ])
  assert.deepEqual(out.revealed.map((r) => [r.rank, r.name]), [[2, 'John Egan'], [4, 'Found Early']])
  // The stale rank-3 entry is gone, not kept alongside the new one.
  assert.equal(out.revealed.length, 2)
  assert.equal(out.revealed[0].byParticipantId, 7)
})

test('a reveal carries the footballer id, and an older event folds to null', () => {
  const out = reduceEvents([
    LOG[0],
    ev(2, 1000, 'reveal', { rank: 1, name: 'Andre Gray', value: 113, footballerId: 4821 }, 7),
    // Logged before the board carried ids. The row still folds — it is simply
    // not tappable — because an append-only log cannot be backfilled.
    ev(3, 2000, 'reveal', { rank: 2, name: 'Troy Deeney', value: 103 }, 7),
  ])
  assert.deepEqual(out.revealed.map((r) => r.footballerId), [4821, null])
})

test('a near miss carries its stat, and an older guess folds to null', () => {
  const out = reduceEvents([
    LOG[0],
    ev(2, 1000, 'guess', { raw: 'Signori', verdict: 'near', matchedRank: 12, value: 4, unit: null }, 7),
    ev(3, 2000, 'guess', { raw: 'Nesta', verdict: 'near', matchedRank: 18, value: 37_500_000, unit: 'fee' }, 7),
    // Logged before the stat was recorded. The chip still folds — it simply
    // has no number to show — because an append-only log cannot be backfilled.
    ev(4, 3000, 'guess', { raw: 'Boksic', verdict: 'near', matchedRank: 20 }, 7),
  ])
  assert.deepEqual(
    out.guesses.map((g) => [g.matchedRank, g.value, g.unit]),
    [[12, 4, null], [18, 37_500_000, 'fee'], [20, null, null]],
  )
})

// A miss is three answers wearing one word, and the chip drew all three red.
// The one this separates is "not an answer YET": the database has never heard
// of them, somebody has gone to find out, and a few seconds later the same
// name can turn out to be eleventh. Both states were honest when they were
// drawn, and the sequence still reads as a bug.
const CHECKING: ReplayEvent[] = [
  ev(1, 0, 'round_start', { title: 'Australians', target: 10, ordered: true, metric: 'apps' }),
  ev(2, 1000, 'guess', { raw: 'Craig Moore', verdict: 'miss', matchedRank: null }, 7),
  ev(3, 1010, 'lookup', { raw: 'Craig Moore' }),
]

test('a guess waiting on a lookup is marked as checking', () => {
  const s = reduceEvents(CHECKING)
  assert.equal(s.guesses[0].checking, true)
  // Still a miss underneath. The spinner says the verdict is not settled, not
  // that it is something else.
  assert.equal(s.guesses[0].verdict, 'miss')
})

test('an ordinary miss nobody looked up is not checking', () => {
  assert.equal(reduceEvents(LOG).guesses[1].checking, false)
})

test('the lookup ending takes the spinner off', () => {
  const s = reduceEvents([...CHECKING, ev(4, 9000, 'lookup_done', { raw: 'Craig Moore' })])
  assert.equal(s.guesses[0].checking, false)
  assert.equal(s.guesses[0].verdict, 'miss')
})

test('a lookup that found somebody leaves a near miss, not a spinner', () => {
  const s = reduceEvents([
    ...CHECKING,
    ev(4, 9000, 'near_miss', { name: 'Craig Moore', rank: 13, value: 31, neared: ['Craig Moore'] }),
    ev(5, 9001, 'lookup_done', { raw: 'Craig Moore' }),
  ])
  assert.equal(s.guesses[0].verdict, 'near')
  assert.equal(s.guesses[0].matchedRank, 13)
  assert.equal(s.guesses[0].checking, false)
})

test('a correction that arrives before the lookup ends is not dragged back under the spinner', () => {
  // lookup_done only ever takes a spinner OFF something still reading `miss`,
  // so the order the two events land in cannot matter.
  const s = reduceEvents([
    ...CHECKING,
    ev(4, 9000, 'near_miss', { name: 'Craig Moore', rank: 13, neared: ['Craig Moore'] }),
    ev(5, 9500, 'lookup', { raw: 'Craig Moore' }),
  ])
  assert.equal(s.guesses[0].verdict, 'near')
  assert.equal(s.guesses[0].checking, false)
})

test('the round ending stops everything waiting', () => {
  // The backstop for a lookup the server never finished: a restart mid-scrape
  // writes no lookup_done, and a chip spinning for the rest of the recording
  // is worse than the red one it replaced.
  const s = reduceEvents([...CHECKING, ev(4, 20000, 'round_end', { reason: 'gave_up' })])
  assert.equal(s.guesses[0].checking, false)
})

// A board of nationalities puts the country in the badge, and the badge is
// too narrow for "Bosnia and Herzegovina". The fold reads the flag off the
// display string so every client draws the same one.
test('a country badge carries its flag, and nothing else does', () => {
  const s = reduceEvents([
    ev(1, 0, 'round_start', { title: 'AC Milan nationalities', target: 10, ordered: false }),
    ev(2, 1000, 'reveal', { rank: 1, name: 'Andriy Shevchenko', value: 0, display: 'Ukraine' }, 7),
    ev(3, 2000, 'reveal', { rank: 2, name: 'Marek Jankulovski', value: 0, display: 'Czech Republic' }, 7),
    // Gone, but the apps carry its flag as a picture — see services/flags.ts.
    ev(4, 3000, 'reveal', { rank: 3, name: 'Dejan Savićević', value: 0, display: 'Yugoslavia' }, 7),
    // Gone, with no flag anywhere, so the name is what the board shows.
    ev(6, 5000, 'reveal', { rank: 5, name: 'Oleg Blokhin', value: 0, display: 'Soviet Union' }, 7),
    // A fee is not a country.
    ev(5, 4000, 'reveal', { rank: 4, name: 'Rui Costa', value: 42000000, unit: 'fee' }, 7),
  ])
  const flags = new Map(s.revealed.map((r) => [r.name, r.flag]))
  assert.ok(flags.get('Andriy Shevchenko'))
  assert.ok(flags.get('Marek Jankulovski'))
  assert.equal(flags.get('Dejan Savićević'), 'asset:yugoslavia')
  assert.equal(flags.get('Oleg Blokhin'), null)
  assert.equal(flags.get('Rui Costa'), null)
  // The display is untouched: the flag is an addition, not a replacement, so
  // a client with no flag to draw still has the word.
  assert.equal(s.revealed.find((r) => r.rank === 2)?.display, 'Czech Republic')
})

// A clue is no longer one act: its first fact comes with it and the rest are
// asked for one at a time, each its own event so the recording can show it
// arriving at the moment the host gave it away.
test('a clue fills in one fact at a time', () => {
  const log = [
    LOG[0],
    ev(2, 100, 'hint', {
      rank: 3,
      clue: { nationality: 'Brazil' },
      keys: ['nationality', 'position', 'club'],
      footballerId: 88,
    }),
    ev(3, 200, 'clue_field', { rank: 3, key: 'club', value: 'AC Milan' }),
  ]
  // Mid-flight: one fact given, two still on offer.
  const half = reduceEvents(log, 150)
  assert.deepEqual(half.hints[0].clue, { nationality: 'Brazil' })
  assert.deepEqual(half.hints[0].hidden, ['position', 'club'])

  const whole = reduceEvents(log)
  assert.deepEqual(whole.hints[0].clue, { nationality: 'Brazil', club: 'AC Milan' })
  // Only what is left, and still in the order it should be offered in.
  assert.deepEqual(whole.hints[0].hidden, ['position'])
  assert.equal(whole.hints[0].footballerId, 88)
})

// A log written before clues could be drip-fed carries no keys, and its clue
// arrived whole. Nothing is hidden on it, so an old recording replays with
// every fact up, exactly as the room saw it.
test('a clue from before this arrived whole', () => {
  const out = reduceEvents([
    LOG[0],
    ev(2, 100, 'hint', { rank: 3, clue: { nationality: 'Brazil', club: 'AC Milan' } }),
  ])
  assert.deepEqual(out.hints[0].hidden, [])
  assert.deepEqual(out.hints[0].clue, { nationality: 'Brazil', club: 'AC Milan' })
})

// Same rule the initials follow: an event for a slot with no clue on it is
// dropped rather than inventing a hint to hang it off.
test('a fact for a slot with no clue is dropped', () => {
  const out = reduceEvents([LOG[0], ev(2, 100, 'clue_field', { rank: 3, key: 'club', value: 'Milan' })])
  assert.deepEqual(out.hints, [])
})

test('a near miss on a shirt round carries the badge, not the metric', () => {
  // The chip composes its own text from value + unit, and on a shirt round
  // the value is a season year: pairing it with the round's metric read
  // "13th (1997 goals)" one row under a badge that said 97-99. The badge
  // travels with the rank now, so the two cannot disagree.
  const s = reduceEvents([
    ev(1, 0, 'round_start', { title: "Arsenal's last 10 number 9s", target: 10, ordered: true, metric: 'goals' }),
    ev(2, 1000, 'guess', { raw: 'Anelka', verdict: 'miss', matchedRank: null }, 7),
    ev(3, 2000, 'near_miss', {
      name: 'Nicolas Anelka', rank: 13, value: 1997, unit: null,
      display: '97–99', neared: ['Anelka'],
    }),
  ])
  assert.equal(s.guesses[0].verdict, 'near')
  assert.equal(s.guesses[0].display, '97–99')
})

test('an ordinary round still has no badge to read', () => {
  // Nothing composed where nothing was sent: a goals round's number IS the
  // stat, and inventing a display string for it would be the same bug the
  // other way round.
  const s = reduceEvents([
    ...LOG.slice(0, 2),
    ev(3, 2000, 'near_miss', { name: 'Craig Moore', rank: 13, value: 31, neared: ['Nobody'] }),
  ])
  assert.equal(s.guesses.find((g) => g.raw === 'Zanetti')?.display, null)
})

// An unordered board — "name any ten Stoke players who won the Champions
// League" — fills from both ends: answers from the top as they are found,
// clues from the bottom as they are taken. What happens where they meet is
// what these two cover, and a live game found both of them.
const UNORDERED: ReplayEvent[] = [
  ev(1, 0, 'round_start', { title: 'Stoke City players who have won the Champions League', target: 10, ordered: false, metric: 'apps', impliedClues: [] }),
  // Two clues, taken bottom-up: row 10 first, then row 9.
  ev(2, 1000, 'hint', { rank: 10, clue: { nationality: 'England' }, keys: ['nationality', 'position'], footballerId: 501 }, 7),
  ev(3, 2000, 'hint', { rank: 9, clue: { nationality: 'Spain' }, keys: ['nationality'], footballerId: 502 }, 7),
  // Then the room names the man the first clue was about.
  ev(4, 3000, 'guess', { raw: 'Shilton', verdict: 'hit', matchedRank: 4 }, 7),
  ev(5, 3000, 'reveal', { rank: 4, name: 'Peter Shilton', value: 1, unit: null, footballerId: 501 }, 7),
]

test('a clue whose player has been named is spent', () => {
  // It was still sitting there pointing at a man already in row one: the host
  // reads it as a clue still to spend, the room reads it as another player to
  // find. Marked rather than dropped, because the clue still happened -- the
  // recording replays it and the host may still have its card open.
  const before = reduceEvents(UNORDERED, 2999)
  assert.deepEqual(before.hints.map((h) => [h.footballerId, h.spent]), [[502, false], [501, false]])

  const after = reduceEvents(UNORDERED)
  assert.deepEqual(after.hints.map((h) => [h.footballerId, h.spent]), [[502, false], [501, true]])
})

test('a clue nobody can attribute is never spent', () => {
  // An authored round has no footballer behind an answer, and a log from
  // before the id was written carries none either. Guessing cannot spend a
  // clue the fold cannot tie to anybody.
  const anon: ReplayEvent[] = [
    ev(1, 0, 'round_start', { title: 'Anything', target: 10, ordered: false, metric: '', impliedClues: [] }),
    ev(2, 1000, 'hint', { rank: 10, clue: { nationality: 'England' }, keys: [] }, 7),
    ev(3, 2000, 'reveal', { rank: 4, name: 'Peter Shilton', value: 1, unit: null, footballerId: 501 }, 7),
  ]
  assert.deepEqual(reduceEvents(anon).hints.map((h) => h.spent), [false])
})

test('a clue keeps its row when the board fills underneath it', () => {
  // Clues are put on the bottom row precisely so the finds never reach them,
  // so nothing here moves -- spending one changes what is drawn, never where.
  const ordered: ReplayEvent[] = [
    ev(1, 0, 'round_start', { title: 'Z surnames', target: 10, ordered: true, metric: 'apps', impliedClues: [] }),
    ev(2, 1000, 'hint', { rank: 8, clue: { nationality: 'Italy' }, keys: ['nationality'], footballerId: 601 }, 7),
    ev(3, 2000, 'reveal', { rank: 1, name: 'Javier Zanetti', value: 615, unit: null, footballerId: 602 }, 7),
  ]
  assert.deepEqual(reduceEvents(ordered).hints.map((h) => h.rank), [8])
})
