import { sqlite } from '../db/client.ts'
import { matchesName, norm, surnameOf } from './nameMatch.ts'
import { flattenName } from './rosterImport.ts'

// Reading the shadow roster, which is the whole point of holding it: deciding
// what a guess is before anything is fetched.
//
// What the roster knows is who exists. What it does NOT know is who played
// where — Wikidata's club statements are the current club only, and the hint
// a round carries is a club. That shapes everything below: the roster is
// decisive when it says "nobody" or "nobody eligible", and it is decisive when
// a name belongs to only a handful of people, because then the article is
// simply known. It is NOT decisive for a bare surname shared by two hundred
// players, because there the ordering is the whole problem and the hinted
// Wikipedia search is the only thing that can do it. See FEW.

export interface RosterMatch {
  qid: string
  name: string
  wikipedia_url: string
  sex: string | null
  /** The guess was their whole name, not just their surname. */
  whole: boolean
  /**
   * Their surname is spelled exactly as it was typed.
   *
   * False means they were reached only by the matcher forgiving a
   * difference -- they are who the guess MIGHT have meant, not someone who
   * goes by it. See rosterVerdict, where a crowd of those means the opposite
   * of a crowd of real namesakes.
   */
  exact: boolean
}

// How many namesakes still count as "the article is known".
//
// Above this the roster is a list, not an answer. "Jorgensen" on a
// Huddersfield board is eleven Danes and the one that matters is the one the
// search for "Jorgensen Huddersfield Town" returns first — a fact the roster
// does not hold. Handing eleven unranked articles to a five-candidate budget
// is the exact bug hintedFirst was written to fix, so past this many we let
// the search path do what it is good at.
export const FEW = 5

// The shortlist the name query may return before we stop caring. A surname
// like "silva" is shared by hundreds; we only ever need to know whether the
// count is none, some-but-not-male, few, or many.
const SHORTLIST = 200

/**
 * Everyone on the roster who could be called this.
 *
 * Matched the same way the board matches: an exact name_norm, or a surname,
 * then `matchesName` over the shortlist so a typo is forgiven exactly as far
 * as it is forgiven on a chip. Nothing here fetches.
 */
export function rosterMatches(raw: string): RosterMatch[] {
  // Flattened, because the roster stores its names flattened. See flattenName.
  const flat = flattenName(raw)
  const g = norm(flat)
  if (!g) return []
  const surname = surnameOf(g)
  if (!surname) return []

  // Two queries, exact surname first, and the order is the whole correctness
  // of this function.
  //
  // The prefilter has to be WIDER than the matcher, or the matcher never gets
  // to forgive anything: `matchesName` accepts a transposition, so
  // "Ibrahimovci" is a name the board would take, and an exact prefilter hands
  // it no row to take it from. A guess that reaches this function and finds
  // nothing is answered "nobody plays under that name" with no search at all,
  // so a prefilter narrower than the matcher does not merely miss a row, it
  // turns a real footballer away.
  //
  // But a wide prefilter cannot be the FIRST query, which is the mistake that
  // cost us a coverage run: "everyone whose surname starts with L and is
  // within two characters of six" is thousands of rows, and the first 200 of
  // them by insertion order are an arbitrary 200 that did not include Aaron
  // Lennon. 8,460 of our own 8,913 players came back "nobody".
  //
  // So: the exact surname, which the index answers and which is right for all
  // but a typo, and only when that finds nobody at all do we widen to the
  // same-first-letter, similar-length scan and let the matcher decide. The
  // widened scan is uncapped because it only ever runs for a surname the
  // roster has never seen, and truncating it is what broke the first version.
  //
  // Either name counts. The roster holds Wikidata's label and the title of
  // the article, which disagree for 8.5% of people -- "James Lang" against
  // "Jimmy Lang" -- and a guess that matches either has named the right man.
  // title_norm is empty where the two agree, so the second half of each
  // clause only ever matches a row that adds something.
  const EXACT = `SELECT qid, name, wikipedia_url, sex, name_norm, surname_norm,
              title_norm, title_surname_norm
       FROM football_roster
       WHERE wikipedia_url IS NOT NULL
         AND (surname_norm = ? OR title_surname_norm = ?)
       ORDER BY (name_norm = ? OR title_norm = ?) DESC
       LIMIT ${SHORTLIST}`
  // Ordered by the whole name too, so that when a common surname overflows the
  // shortlist the person actually typed is still inside it.
  const WIDE = `SELECT qid, name, wikipedia_url, sex, name_norm, surname_norm,
              title_norm, title_surname_norm
       FROM football_roster
       WHERE wikipedia_url IS NOT NULL
         AND ((surname_norm GLOB ? AND length(surname_norm) BETWEEN ? AND ?)
           OR (title_surname_norm GLOB ? AND length(title_surname_norm) BETWEEN ? AND ?))
       ORDER BY (name_norm = ? OR title_norm = ?) DESC`

  type Row = {
    qid: string; name: string; wikipedia_url: string
    sex: string | null; name_norm: string; surname_norm: string
    title_norm: string; title_surname_norm: string
  }
  let rows = sqlite.prepare(EXACT).all(surname, surname, g, g) as Row[]
  const exact = rows.length > 0
  if (rows.length === 0) {
    // One hole remains and it is deliberate: a typo in the FIRST letter of the
    // surname falls through to "nobody". It is narrow — the first letter is
    // the one people get right — and it fails the way the system already
    // failed before the roster existed: a red chip on a misspelling.
    rows = sqlite
      .prepare(WIDE)
      .all(
        `${surname.slice(0, 1)}*`,
        Math.max(1, surname.length - 2),
        surname.length + 2,
        `${surname.slice(0, 1)}*`,
        Math.max(1, surname.length - 2),
        surname.length + 2,
        g,
        g,
      ) as Row[]
  }

  const out: RosterMatch[] = []
  for (const r of rows) {
    // The roster stores a surname of its own, so the matcher is given the same
    // two fields it gets for a board answer.
    const byLabel = matchesName(flat, flattenName(r.name), r.surname_norm)
    const byTitle =
      r.title_norm !== '' && matchesName(flat, r.title_norm, r.title_surname_norm)
    if (!byLabel && !byTitle) continue
    out.push({
      qid: r.qid,
      name: r.name,
      wikipedia_url: r.wikipedia_url,
      sex: r.sex,
      whole: r.name_norm === g || r.title_norm === g,
      exact,
    })
  }

  // A person named exactly what was typed comes first, the way
  // exactTitleFirst puts their article first further down.
  out.sort((a, b) => Number(b.whole) - Number(a.whole))
  return out
}

export type RosterVerdict =
  /** The roster is empty or has never been imported: it gets no say. */
  | { kind: 'no_roster' }
  /** Nobody of that name plays football. No fetch is warranted. */
  | { kind: 'nobody' }
  /** People of that name exist; none of them a man. No fetch is warranted. */
  | { kind: 'not_male'; names: string[] }
  /** Few enough that the articles are known. Skip the search. */
  | { kind: 'known'; urls: string[] }
  /** Too many namesakes to order without the hint. Let the search run. */
  | { kind: 'many'; n: number }

/**
 * What the roster has to say about a guess, before any network call.
 *
 * `no_roster` is the honest answer on a database where the import has not run,
 * and it is what keeps every existing test passing untouched: with no rows,
 * the gate abstains and the search path behaves exactly as it did.
 */
export function rosterVerdict(raw: string): RosterVerdict {
  if (rosterSize() === 0) return { kind: 'no_roster' }

  const all = rosterMatches(raw)
  if (all.length === 0) return { kind: 'nobody' }

  // Unstated sex is treated as eligible. Wikidata leaves P21 off a long tail
  // of older players, and a missing field is not evidence about anybody — the
  // article still gets read and isMensFootballer still has the last word.
  const eligible = all.filter((m) => m.sex !== 'female')
  if (eligible.length === 0) return { kind: 'not_male', names: all.map((m) => m.name) }

  if (eligible.length <= FEW) return { kind: 'known', urls: eligible.map((m) => m.wikipedia_url) }

  // A crowd of near-misses is not a crowd of namesakes.
  //
  // "Balls" reached forty-seven people and is the name of none of them:
  // Baills, Balas, Bališ, every one of them pulled in by the matcher
  // forgiving a letter, because a five-letter word has a great many real
  // surnames within a letter of it. Read as 'many' that came back "common
  // surname, let the hinted search rank it" -- and the guess span the
  // spinner it was supposed to have stopped spinning.
  //
  // The tell is that the exact-surname query found nobody at all. A genuine
  // misspelling has a handful of neighbours and is answered 'known' above; it
  // is nonsense that has dozens, because nonsense sits in the middle of the
  // space of real names rather than next to one point in it. So past FEW with
  // nothing spelled as typed, nobody plays under that name.
  // Except a name somebody stopped typing. "Dalo" is nobody's surname and
  // reaches a crowd the same way "Balls" does, but it is the FRONT of Diogo
  // Dalot's -- which is how people type a name they half-remember, and the
  // search does resolve it. A truncation is cheap to tell from a collision,
  // so it keeps its search.
  const typed = surnameOf(norm(flattenName(raw)))
  const truncation =
    typed.length >= 3
    && eligible.some((m) => surnameOf(norm(flattenName(m.name))).startsWith(typed))
  if (!eligible.some((m) => m.exact) && !truncation) return { kind: 'nobody' }

  return { kind: 'many', n: eligible.length }
}

let sizeCache: { n: number; at: number } | null = null

/**
 * How many people the roster holds.
 *
 * Cached for a minute. This is asked on every unknown guess and the answer
 * only changes when an import runs, which is a job somebody starts on purpose
 * — but a COUNT over 200,000 rows inside a guess is exactly the kind of
 * synchronous query that freezes a room, so it is not asked every time.
 */
export function rosterSize(): number {
  const now = Date.now()
  if (sizeCache && now - sizeCache.at < 60_000) return sizeCache.n
  const n = (sqlite.prepare('SELECT COUNT(*) AS n FROM football_roster').get() as { n: number }).n
  sizeCache = { n, at: now }
  return n
}

/** For tests, which build a roster row by row and then ask about it. */
export function forgetRosterSize(): void {
  sizeCache = null
}

/** Is this article a man on the roster? Null when the roster has never heard of it. */
export function rosterSexForArticle(url: string): string | null | undefined {
  const row = sqlite
    .prepare('SELECT sex FROM football_roster WHERE wikipedia_url = ? LIMIT 1')
    .get(url) as { sex: string | null } | undefined
  return row === undefined ? undefined : row.sex
}
