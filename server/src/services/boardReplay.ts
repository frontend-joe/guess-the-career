import { flagFor } from './flags.ts'
// The board at a point in time, folded from the event log.
//
// THE RULE: the board at time T is a pure fold over all events with
// t_ms <= T, ordered by (t_ms, seq). No clock reads, no queries, no
// randomness, no I/O. Given the same events this must return the same board
// forever.
//
// That matters because two very different things call it. The live game
// renders the current board from it, and the podcast renderer replays the same
// log afterwards to draw the board track of the video. If those could diverge,
// the recording would show something the players never saw — and nobody would
// notice for days, by which point the rounds cannot be re-recorded.
//
// Keep this file free of imports that touch the database or the clock.

export interface ReplayEvent {
  seq: number
  t_ms: number
  type: string
  actor_participant_id: number | null
  payload: string
}

export interface RevealedAnswer {
  rank: number
  name: string
  value: number
  unit: string | null
  /// What the badge should read when the number cannot speak for itself —
  /// "6,650", "17.1m". Null on football rounds, where it always could.
  display: string | null
  /// The badge's flag, when the badge is a country. Derived here rather than
  /// in each app so three clients cannot draw the same board three ways —
  /// and null for every badge that is not a country, which is when the
  /// client shows the text instead. See services/flags.ts.
  flag: string | null
  nationality: string | null
  photoUrl: string | null
  /// Which footballer this row is, so a client can open their career card.
  /// Null on rows from before this was logged, and on the answers that have
  /// no footballer record at all — a transfer row can name somebody the
  /// footballers table has never heard of.
  footballerId: number | null
  tMs: number
  byParticipantId: number | null
  /// Revealed by giving up rather than guessed. Every client draws these
  /// differently, and scoring ignores them.
  missed: boolean
  /// Counted by the host rather than found on the list — a borderline answer
  /// on a round that is judgement rather than fact. It is as correct as any
  /// other row; it simply was not written down in advance, and whoever watches
  /// the recording back should be able to tell.
  allowed: boolean
}

export interface ReplayGuess {
  raw: string
  verdict: string
  matchedRank: number | null
  /// The stat the matched answer carries, for a near miss that wants to say
  /// "12th (4 goals)". Null on a miss, and on any guess logged before the
  /// server started recording it — an old round replays without the number
  /// rather than with a wrong one.
  value: number | null
  unit: string | null
  /// How the board badge reads that number, when the number is not a stat.
  /// A shirt round's value is a season year, so the chip said "13th (1997
  /// goals)"; the badge beside him said 97-99 and this is how the chip comes
  /// to say it too. Null on every round where the number speaks for itself,
  /// and on any guess logged before the server recorded it.
  display: string | null
  tMs: number
  byParticipantId: number | null
  /**
   * The server has gone to Wikipedia about this name and has not come back.
   *
   * A miss is three answers wearing one word, and this separates the one that
   * is not an answer yet: the database has never heard of them, so somebody
   * is finding out. Red says "no player called that" the instant it lands,
   * and a few seconds later the same name can turn out to be eleventh — which
   * is the sequence that reads as a bug even though both states were honest
   * when they were drawn.
   *
   * False once the lookup ends, however it ends, and false for every guess on
   * a round that has finished: nothing is still being checked for a board
   * nobody is playing.
   */
  checking: boolean
  /**
   * Turned down, but not because anybody knows he is wrong: he fits the round
   * in every way we can see, and the seasons that would settle whether he
   * played in its league are missing from our records. Red would be a claim
   * the data cannot back. Only ever true on a miss.
   */
  unconfirmed: boolean
  /**
   * What he actually measures, on a round that asks only that: 5'7" for a man
   * shouted at "5'6" and under". Still a miss, drawn orange with this on a tap.
   */
  actual: string | null
}

// A clue taken on a slot that is still blank. It lives in the log like
// everything else, because the video has to show the clue appearing at the
// moment it was asked for — not as something the board always had.
export interface TakenHint {
  rank: number
  clue: Record<string, string | number | null> | null
  /**
   * The answer's initials, once the host has spent a second clue on them.
   *
   * Separate from `clue` rather than another field inside it, because it is
   * not frozen with the round: every other field was decided when the answers
   * were snapshotted, and this one is decided mid-round by somebody choosing
   * to give it away. Null until they do.
   */
  initials: string | null
  /**
   * Facts this answer has that the room has not been given yet, in the order
   * to offer them.
   *
   * The clue arrives with its first fact and the rest are asked for one at a
   * time, so a client needs to know what is left to ask FOR without being
   * told what it says. A key is not an answer: "there is a position clue
   * here" gives nothing away, which is what makes it safe to send to every
   * phone in the room rather than only the host's.
   */
  hidden: string[]
  /// Who the clue is about, so a board rewritten underneath it can send it
  /// down after them. Null on an authored answer, which has no footballer,
  /// and on a clue taken before the event carried one.
  footballerId: number | null
  /**
   * Their player has since been named, so the clue has nothing left to point
   * at and no board should draw it on a row. It stays in the fold because it
   * still happened: the recording replays it, and the host may still have its
   * card open with Reveal buttons on it.
   */
  spent?: boolean
  tMs: number
}

/**
 * A player the database had never heard of, found by somebody shouting their
 * name at a board that did not have them.
 *
 * The rarest thing that happens in a round, and until now the game drew it
 * exactly like any other correct answer. It lives in the fold rather than in
 * a broadcast so that whoever watches the recording back sees the moment too,
 * at the time it actually happened.
 *
 * Only the latest one is kept. Two discoveries in a round is already a good
 * night, and a client that wants to know whether it has celebrated this one
 * can tell by `tMs`.
 */
export interface Discovery {
  name: string
  rank: number
  tMs: number
  byParticipantId: number | null
}

/**
 * One guess that filled two or more slots at once.
 *
 * A surname the board holds several of — "Hughes" on Northern Irish Premier
 * League appearances is Aaron at 1st and Michael at 9th — and sweepAnswers
 * has always awarded every one of them, because nobody shouting "Hughes" at
 * that board means one particular Hughes. What the game never did was say so:
 * two rows go green in the same instant, the feed shows a single chip, and
 * the best guess anybody makes all round is indistinguishable from the luck
 * of two people answering at the same moment.
 *
 * Derived from the flag on the guess event rather than by looking for reveals
 * that share a timestamp, for the reason `discovery` is: only the code that
 * did the sweeping knows it swept.
 */
export interface Sweep {
  /** What was typed — the surname itself, which is the point of the thing. */
  raw: string
  /** Everyone it took, in board order. Always two or more. */
  names: string[]
  ranks: number[]
  tMs: number
  byParticipantId: number | null
}

export interface BoardState {
  title: string
  target: number
  ordered: boolean
  /**
   * Which game this round belongs to. Clients need it for the things that are
   * true of one category and not another — whether a blank slot has a clue
   * behind it, and whether a name nobody recognises is "no player called that"
   * or simply not on the list.
   */
  category: string
  metric: string
  impliedClues: string[]
  revealed: RevealedAnswer[]
  hints: TakenHint[]
  guesses: ReplayGuess[]
  ended: { reason: string; tMs: number } | null
  /// The most recent name this round taught the database, or null if it
  /// taught it nothing.
  discovery: Discovery | null
  /// The most recent guess that filled more than one slot, or null if every
  /// answer this round was found one at a time.
  sweep: Sweep | null
}

function parse(payload: string): Record<string, unknown> {
  try {
    const v = JSON.parse(payload)
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback)
const num = (v: unknown, fallback = 0): number => (typeof v === 'number' ? v : fallback)
const nullableStr = (v: unknown): string | null => (typeof v === 'string' ? v : null)
const nullableNum = (v: unknown): number | null => (typeof v === 'number' ? v : null)

/**
 * An answer has just been accepted that the round had already turned down, so
 * the guesses that said it are not misses any more.
 *
 * Without this the feed keeps them red for the rest of the game — sitting in
 * the same frame as the answer they supplied, telling whoever watches it back
 * that the player got it wrong. They did not; the list did.
 *
 * It matches on the exact raw strings the server put in the event rather than
 * normalising anything here, which keeps the fold a fold: there is one place
 * that decides which guesses were vindicated, so the live board and the
 * recording cannot reach different answers.
 */
function vindicate(state: BoardState, p: Record<string, unknown>): void {
  const raws = (Array.isArray(p.vindicated) ? p.vindicated : []).filter(
    (v): v is string => typeof v === 'string',
  )
  if (raws.length === 0) return
  const vindicated = new Set(raws)
  const rank = nullableNum(p.matchedRank) ?? nullableNum(p.rank)
  state.guesses = state.guesses.map((g) =>
    vindicated.has(g.raw) ? { ...g, verdict: 'hit', matchedRank: rank, checking: false, unconfirmed: false } : g,
  )
}

/**
 * Flip the spinner on or off for every chip wearing this exact text.
 *
 * Matched on the raw rather than on anything normalised, for the reason
 * vindicate() is: the server put the string in the event and the server put
 * the same string on the guess, so there is one place that decides and the
 * recording cannot disagree with the live board.
 */
function markChecking(state: BoardState, p: Record<string, unknown>, on: boolean): void {
  const raw = typeof p.raw === 'string' ? p.raw : null
  if (raw == null) return
  state.guesses = state.guesses.map((g) =>
    // Only a miss waits on a lookup. A guess that has since been corrected to
    // a hit or a near is not still being checked, and must not be dragged
    // back under the spinner by an event that arrives after its correction.
    g.raw === raw && g.verdict === 'miss' ? { ...g, checking: on } : g,
  )
}

/** Put a wrong answer's own figure on his chip. See ReplayGuess.actual. */
function markMeasured(state: BoardState, p: Record<string, unknown>): void {
  const raw = typeof p.raw === 'string' ? p.raw : null
  const actual = nullableStr(p.actual)
  if (raw == null || actual == null) return
  state.guesses = state.guesses.map((g) =>
    g.raw === raw && g.verdict === 'miss' ? { ...g, actual } : g,
  )
}

/** Mark a miss as one we cannot actually stand behind. See ReplayGuess.unconfirmed. */
function markUnconfirmed(state: BoardState, p: Record<string, unknown>): void {
  const raw = typeof p.raw === 'string' ? p.raw : null
  if (raw == null) return
  state.guesses = state.guesses.map((g) =>
    g.raw === raw && g.verdict === 'miss' ? { ...g, unconfirmed: true } : g,
  )
}

/**
 * A guess the round turned down has turned out to be a near miss.
 *
 * The twin of vindicate(), one verdict down. The board does not move — he is
 * below it — but the feed has been calling him a miss, which says nobody of
 * that name plays football rather than "you were close". Samuel Iling-Junior,
 * thirteenth on "Serie A, surnames starting I", red because the database
 * learned him from that very guess.
 *
 * Matched on the exact raws the server put in the event, for the same reason
 * vindicate() is: one place decides, so the live board and the recording
 * cannot reach different answers.
 */
/**
 * Carry the guesses already in the feed down with the players they named.
 *
 * Each chip reads its rank back — "12th (4 goals)" — and opens the card of
 * whoever is in that slot, so without this a near miss is read out against the
 * player who took its place.
 *
 * One lookup per guess off the map the server sent, never pair by pair:
 * applying 11→12 and then 12→13 in turn would carry the same guess down twice.
 *
 * Both events that move ranks send the same `reranked` shape and both come
 * through here: a board rewrite, and a near miss inserted into the tail.
 */
function applyRerank(state: BoardState, p: Record<string, unknown>): void {
  if (!Array.isArray(p.reranked)) return
  const moved = new Map<number, number | null>()
  for (const pair of p.reranked) {
    if (!Array.isArray(pair) || typeof pair[0] !== 'number') continue
    moved.set(pair[0], typeof pair[1] === 'number' ? pair[1] : null)
  }
  if (!moved.size) return
  state.guesses = state.guesses.map((g) =>
    g.matchedRank != null && moved.has(g.matchedRank)
      ? { ...g, matchedRank: moved.get(g.matchedRank) ?? null }
      : g,
  )
}

function nearMiss(state: BoardState, p: Record<string, unknown>): void {
  const raws = (Array.isArray(p.neared) ? p.neared : []).filter(
    (v): v is string => typeof v === 'string',
  )
  if (raws.length === 0) return
  const neared = new Set(raws)
  const rank = nullableNum(p.rank)
  const value = nullableNum(p.value)
  const unit = nullableStr(p.unit)
  const display = nullableStr(p.display)
  state.guesses = state.guesses.map((g) =>
    // A guess already scored higher than this keeps what it had: a hit is not
    // demoted by a fact about somebody else's chip.
    neared.has(g.raw) && g.verdict === 'miss'
      ? { ...g, verdict: 'near', matchedRank: rank, value, unit, display, checking: false, unconfirmed: false }
      : g,
  )
}

// `seed` carries the frozen round metadata from game_round_instances. Without
// it a round that has been frozen but not started folds to an empty title,
// because the only event carrying the title is round_start. Seeding cannot
// make the live and replayed boards disagree: round_start copies those same
// columns, so for a started round the fold overwrites the seed with equal
// values.
export function reduceEvents(
  events: ReplayEvent[],
  untilMs = Number.POSITIVE_INFINITY,
  seed: Partial<BoardState> = {},
): BoardState {
  const state: BoardState = {
    title: '',
    target: 10,
    ordered: true,
    category: 'football',
    metric: '',
    impliedClues: [],
    revealed: [],
    hints: [],
    guesses: [],
    ended: null,
    discovery: null,
    sweep: null,
    ...seed,
  }

  const ordered = [...events]
    .filter((e) => e.t_ms <= untilMs)
    .sort((a, b) => a.t_ms - b.t_ms || a.seq - b.seq)

  for (const e of ordered) {
    const p = parse(e.payload)
    switch (e.type) {
      case 'round_start':
        state.title = str(p.title)
        state.target = num(p.target, 10)
        state.ordered = p.ordered !== false
        state.category = str(p.category, 'football')
        state.metric = str(p.metric)
        state.impliedClues = Array.isArray(p.impliedClues) ? p.impliedClues.filter((x): x is string => typeof x === 'string') : []
        break
      case 'reveal':
        state.revealed.push({
          rank: num(p.rank),
          name: str(p.name),
          value: num(p.value),
          unit: nullableStr(p.unit),
          display: nullableStr(p.display),
          flag: null,
          nationality: nullableStr(p.nationality),
          photoUrl: nullableStr(p.photoUrl),
          footballerId: nullableNum(p.footballerId),
          tMs: e.t_ms,
          byParticipantId: e.actor_participant_id,
          missed: false,
          allowed: p.allowed === true,
        })
        vindicate(state, p)
        break
      // The board changed shape mid-round because a player the database had
      // never heard of turned out to belong on it. The event carries the
      // whole revealed set at its NEW ranks rather than a diff, so the fold
      // stays a fold: replaying it reproduces the board exactly, and the
      // recording cannot drift from what the players saw.
      case 'board_reshuffle': {
        const revealed = Array.isArray(p.revealed) ? p.revealed : []
        state.revealed = []
        for (const raw of revealed) {
          if (!raw || typeof raw !== 'object') continue
          const a = raw as Record<string, unknown>
          state.revealed.push({
            rank: num(a.rank),
            name: str(a.name),
            value: num(a.value),
            unit: nullableStr(a.unit),
            display: nullableStr(a.display),
            flag: null,
            nationality: nullableStr(a.nationality),
            photoUrl: nullableStr(a.photoUrl),
            footballerId: nullableNum(a.footballerId),
            tMs: e.t_ms,
            byParticipantId: nullableNum(a.byParticipantId),
            missed: false,
            allowed: false,
          })
        }
        // Clues follow their players down the board, so the reshuffle carries
        // the whole corrected set rather than leaving each hint sitting on
        // the slot it was taken on, describing whoever moved into it.
        if (Array.isArray(p.hints)) {
          state.hints = []
          for (const raw of p.hints) {
            if (!raw || typeof raw !== 'object') continue
            const h = raw as Record<string, unknown>
            state.hints.push({
              rank: num(h.rank),
              clue: h.clue && typeof h.clue === 'object'
                ? (h.clue as Record<string, string | number | null>)
                : null,
              initials: nullableStr(h.initials),
              // What is still to be asked for travels with the clue. Without
              // it a reshuffle would quietly take the rest of a clue off the
              // table, and the host's Reveal buttons would vanish mid-round.
              hidden: Array.isArray(h.hidden)
                ? h.hidden.filter((k): k is string => typeof k === 'string')
                : [],
              footballerId: nullableNum(h.footballerId),
              tMs: e.t_ms,
            })
          }
        }
        applyRerank(state, p)
        vindicate(state, p)
        // A name the database did not have before this round. The flag is on
        // the event rather than inferred here, because only the lookup that
        // created the row knows it was created.
        if (p.discovered === true) {
          state.discovery = {
            name: str(p.name),
            rank: nullableNum(p.matchedRank) ?? num(p.rank),
            tMs: e.t_ms,
            byParticipantId: e.actor_participant_id,
          }
        }
        break
      }
      // Giving up arrives as ONE event carrying every remaining answer, so
      // the board fills in at a stroke — which is what giving up looks like —
      // rather than as a run of reveals indistinguishable from fast guessing.
      case 'give_up': {
        const answers = Array.isArray(p.answers) ? p.answers : []
        for (const raw of answers) {
          if (!raw || typeof raw !== 'object') continue
          const a = raw as Record<string, unknown>
          state.revealed.push({
            rank: num(a.rank),
            name: str(a.name),
            value: num(a.value),
            unit: nullableStr(a.unit),
            display: nullableStr(a.display),
            flag: null,
            nationality: nullableStr(a.nationality),
            photoUrl: nullableStr(a.photoUrl),
            footballerId: nullableNum(a.footballerId),
            tMs: e.t_ms,
            byParticipantId: null,
            missed: true,
            allowed: false,
          })
        }
        break
      }
      case 'hint': {
        const clue = p.clue && typeof p.clue === 'object'
          ? (p.clue as Record<string, string | number | null>)
          : null
        // `keys` is everything this answer could tell the room, written on
        // the event so the fold never has to go back to the frozen answer —
        // the replay has no database behind it. A log from before clues
        // could be drip-fed has no keys, and its clue arrived whole, so
        // there is nothing left hidden.
        const keys = Array.isArray(p.keys)
          ? p.keys.filter((k): k is string => typeof k === 'string')
          : []
        state.hints.push({
          rank: num(p.rank),
          clue,
          initials: null,
          hidden: keys.filter((k) => !(clue && k in clue)),
          footballerId: nullableNum(p.footballerId),
          tMs: e.t_ms,
        })
        break
      }
      // One more fact on a clue already up. Same shape as `initials`, and for
      // the same reason: what the host gave away and WHEN is the thing the
      // recording has to be able to replay, so each one is its own event
      // rather than a rewrite of the first.
      case 'clue_field': {
        const hint = state.hints.find((h) => h.rank === num(p.rank))
        const key = str(p.key)
        if (hint && key) {
          hint.clue = { ...(hint.clue ?? {}), [key]: p.value as string | number | null }
          hint.hidden = hint.hidden.filter((k) => k !== key)
        }
        break
      }
      // The initials are a second helping on a clue that is already up, so
      // they land on the hint rather than beside it. A slot with no hint
      // cannot be reached from the app — the sheet only opens once a clue is
      // taken — and an event for one is dropped rather than inventing a hint
      // with an empty clue to hang it off.
      case 'initials': {
        const hint = state.hints.find((h) => h.rank === num(p.rank))
        if (hint) hint.initials = nullableStr(p.initials)
        break
      }
      case 'near_miss':
        // Before nearMiss, which points the vindicated guesses at the new
        // row. Shifting afterwards would carry them straight off it.
        applyRerank(state, p)
        nearMiss(state, p)
        // A name the database had never heard of, who turned out to be below
        // the board rather than on it. He is still a name this room taught the
        // game, which is what the banner is for — it says NEW PLAYER
        // DISCOVERED, not NEW ANSWER — and the rank says the rest. Set here
        // and not inside nearMiss, which returns early when no chip needs
        // correcting: a player can be discovered by a guess that was never
        // scored a miss, and the discovery is true either way.
        if (p.discovered === true) {
          state.discovery = {
            name: str(p.name),
            rank: num(p.rank),
            tMs: e.t_ms,
            byParticipantId: e.actor_participant_id,
          }
        }
        break
      case 'lookup':
        markChecking(state, p, true)
        break
      case 'lookup_done':
        markChecking(state, p, false)
        break
      case 'guess_unconfirmed':
        markUnconfirmed(state, p)
        break
      case 'guess_measured':
        markMeasured(state, p)
        break
      case 'guess': {
        state.guesses.push({
          raw: str(p.raw),
          verdict: str(p.verdict),
          matchedRank: nullableNum(p.matchedRank),
          value: nullableNum(p.value),
          unit: typeof p.unit === 'string' && p.unit !== '' ? p.unit : null,
          display: nullableStr(p.display),
          tMs: e.t_ms,
          byParticipantId: e.actor_participant_id,
          // Set by the lookup event that follows, never by the guess itself:
          // whether anybody went looking is decided after the answer has
          // already gone back. See markChecking.
          checking: false,
          unconfirmed: false,
          // Somebody already said him, and he has not changed height since.
          actual: str(p.verdict) === 'miss'
            ? state.guesses.find((g) => g.raw === str(p.raw) && g.actual)?.actual ?? null
            : null,
        })
        // Two or more in one word. Absent on every ordinary guess, and on
        // every guess logged before the server recorded it — an old round
        // replays without the celebration rather than with a wrong one.
        const took = Array.isArray(p.swept) ? p.swept : []
        if (took.length > 1) {
          const rows = took
            .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
            .map((r) => ({ rank: num(r.rank), name: str(r.name) }))
          state.sweep = {
            raw: str(p.raw),
            names: rows.map((r) => r.name),
            ranks: rows.map((r) => r.rank),
            tMs: e.t_ms,
            byParticipantId: e.actor_participant_id,
          }
        }
        break
      }
      case 'round_end':
        state.ended = { reason: str(p.reason, 'complete'), tMs: e.t_ms }
        // Nothing is still being checked for a board nobody is playing. This
        // is also the backstop for a lookup the server never finished — a
        // restart mid-scrape writes no lookup_done, and a chip that spun for
        // the rest of the recording would be worse than the red one.
        state.guesses = state.guesses.map((g) => (g.checking ? { ...g, checking: false } : g))
        break
      default:
        // participant_join/leave, recording_*, sync_marker and anything added
        // later are not board-visible. Ignoring them is correct, not a gap.
        break
    }
  }

  // An ordered board is a ranking, so rank IS the slot: third place belongs in
  // the third row and nowhere else.
  //
  // An unordered one is not ranked by anything. Its ranks are only positions in
  // a pool that is longer than the board — the twenty-sixth country beginning
  // with S — so sorting by them makes the board fill in an order nobody can
  // see the logic of: name Emmental and then Gouda, and Gouda appears ABOVE it
  // and pushes it down a row. The names should fill from the top in the order
  // they were found, so a new answer lands in the next empty slot and nothing
  // already on the board ever moves.
  //
  // Rank still breaks ties, which is what orders the answers that arrive
  // together when somebody gives up.
  state.revealed.sort(
    state.ordered
      ? (a, b) => a.rank - b.rank
      : (a, b) => a.tMs - b.tMs || a.rank - b.rank,
  )
  state.hints.sort((a, b) => a.rank - b.rank)

  // A clue outlives its usefulness the moment its player is named, and until
  // now it outlived it on screen too: six answers up, and a clue still on the
  // board pointing at the man in row six. The host reads it as a clue still to
  // be spent and the room reads it as a seventh player to find.
  //
  // Marked rather than dropped, and that distinction is the whole of it. The
  // clue still happened: the recording has to replay it, and the host may
  // still be holding the open card it came on, with Reveal buttons that have
  // to go on working -- see takeInitials, which finds it by row. What changes
  // is only whether a board draws a clue on that row.
  //
  // The event carries WHO it was about, so this is a question the fold can
  // answer. A clue with no footballer behind it -- an authored round, a log
  // from before the id was written -- is never spent, because nothing here
  // knows enough to say so.
  const named = new Set(
    state.revealed.map((a) => a.footballerId).filter((id): id is number => id != null),
  )
  for (const h of state.hints) {
    h.spent = h.footballerId != null && named.has(h.footballerId)
  }

  // One pass at the end rather than a call at each of the three places a
  // reveal is built. The flag is a reading of the display string and nothing
  // more, so it cannot disagree with the badge beside it.
  for (const answer of state.revealed) answer.flag = flagFor(answer.display)
  return state
}
