import { sqlite } from '../db/client.ts'
import { norm, surnameOf } from './nameMatch.ts'
import { WIKI_USER_AGENT } from './scraper.ts'

// The shadow roster: who exists, pulled from Wikidata, never what they did.
//
// Wikidata files about 394,000 people as association football players, of whom
// roughly 222,000 have an English Wikipedia article — the only ones that can
// ever join to a `footballers` row, since `wikipedia_url` is the key the rest
// of the system already turns on.
//
// The query service will not hand over 222,000 rows at once; it times out
// long before. It will hand over one birth year at a time without complaint
// (1987 returned 5,555 rows in eighteen seconds), so the import is a series of
// year slices plus one pass for the players Wikidata has no birth date for.

const SPARQL = 'https://query.wikidata.org/sparql'

// Occupation: association football player. Sex: male / female.
const Q_FOOTBALLER = 'Q937857'
const Q_MALE = 'Q6581097'
const Q_FEMALE = 'Q6581072'

// Wikidata holds nineteenth-century players, and a birth year in the future is
// somebody's typo rather than a prospect. Both ends are deliberately generous:
// a year with nobody in it costs one cheap empty response.
export const FIRST_BIRTH_YEAR = 1850

export interface RosterRow {
  qid: string
  name: string
  wikipedia_url: string | null
  sex: string | null
  born: string | null
  nationality: string | null
}

export function sliceQuery(year: number | null, quarter?: number): string {
  // The year filter is on the date itself rather than on a precomputed range,
  // because Wikidata stores dates at varying precision and YEAR() is what
  // agrees with all of them.
  // A quarter narrows the slice to three birth months, which is how a year
  // too big to come back in one piece is asked for in four smaller pieces.
  const months = quarter === undefined
    ? ''
    : ` FILTER(MONTH(?dob) > ${(quarter - 1) * 3} && MONTH(?dob) <= ${quarter * 3})`
  const yearClause =
    year === null
      ? `FILTER NOT EXISTS { ?p wdt:P569 ?anyDob }`
      : `?p wdt:P569 ?dob . FILTER(YEAR(?dob) = ${year})${months}`
  // The name comes from the label SERVICE, not from `rdfs:label` with a
  // lang() filter, and the difference is not cosmetic.
  //
  // A strict `FILTER(lang(?name) = "en")` silently dropped anyone whose label
  // is filed as en-gb rather than en, which turns out to be a great many
  // British and Italian players: Harry Maguire, Francesco Totti and Federico
  // Valverde were all absent from a roster that held 219,699 people, and all
  // three have `P106 = association football player` and an English article.
  // The coverage check against the players we already hold is what found it.
  //
  // mul is Wikidata's language-independent label, which is where a name
  // spelled the same everywhere increasingly lives.
  // p:/ps: rather than wdt:, which is not pedantry.
  //
  // `wdt:` is the truthy predicate: where one statement on a property carries
  // preferred rank, it is the only one `wdt:` returns. A player who went on to
  // manage usually has "association football coach" ranked above "association
  // football player", and `wdt:P106 wd:Q937857` then does not match them at
  // all. Lothar Matthäus, John Barnes, Dan Petrescu and Michele Pazienza were
  // every one of them absent from a roster of 221,529 people for exactly this
  // reason, while holding the player occupation on their item the whole time.
  //
  // The statement form matches the value at any rank, which is what we mean:
  // did they ever play. It costs about one person in a thousand extra.
  return `
SELECT ?p ?pLabel ?article ?sex ?dob ?citizenLabel WHERE {
  ?p p:P106/ps:P106 wd:${Q_FOOTBALLER} .
  ${yearClause}
  ?article schema:about ?p ; schema:isPartOf <https://en.wikipedia.org/> .
  OPTIONAL { ?p wdt:P21 ?sex }
  OPTIONAL { ?p wdt:P27 ?citizen }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,en-gb,mul". }
}`
}

/**
 * The name the English article is filed under, which is a second name for the
 * same person and often a better one than Wikidata's label.
 *
 * The two disagree for 8.5% of the roster. Usually it is an alternate form
 * somebody really would shout -- the label says "James Lang" where the article
 * says "Jimmy Lang" -- and occasionally the label is simply wrong: Anthony
 * Martial's item is labelled "Felipe Hernández del Ángel" and has been for
 * long enough that a roster built on labels alone does not hold him at all.
 *
 * The disambiguating parenthesis is dropped, because "(footballer, born 1993)"
 * is Wikipedia's bookkeeping and nobody's name.
 */
export function titleNameFromUrl(url: string | null): string {
  if (!url) return ''
  const slug = url.split('/wiki/').pop() ?? ''
  let t: string
  try {
    t = decodeURIComponent(slug)
  } catch {
    t = slug
  }
  return t.replace(/_/g, ' ').replace(/\s*\([^)]*\)\s*$/, '').trim()
}

/**
 * How long a failed attempt waits, multiplied by the attempt number.
 *
 * Held in an object rather than a constant so the tests can turn it down.
 * Three real backoffs is half a minute, and the tests that prove the retry
 * ladder works would otherwise spend that on every run of the suite.
 */
/**
 * A hyphen held open, on both sides of every roster comparison.
 *
 * `normalizeName` keeps hyphens, so "Aaron Wan-Bissaka" has the surname
 * "wan-bissaka" and a guess of "Wan Bissaka" has the surname "bissaka": no
 * prefilter hit, no matcher hit, and the gate answers "nobody plays under that
 * name" about a Manchester United right-back. It was the single false refusal
 * in a replay of 171 real resolved guesses.
 *
 * Flattening both the stored name and the guess makes all four spellings --
 * hyphen or space, either side -- agree. It is deliberately local to the
 * roster: the board's own matcher is shared with some thirty client copies
 * and is not something to change from here.
 */
export function flattenName(s: string): string {
  return s.replace(/[-\u2010-\u2015]/g, ' ')
}

export const RETRY_BACKOFF = { ms: 5000 }

export const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms))

/**
 * One slice of the roster. `year` of null asks for the players with no
 * recorded birth date, which is the residue the year loop cannot reach.
 *
 * Retries the way wikiSearch does, because a slice that quietly returns
 * nothing is indistinguishable from a year nobody was born in, and the
 * difference matters: one is a gap in the roster and the gate turns real
 * footballers away for it.
 */
export async function fetchRosterSlice(
  year: number | null,
  attempt = 0,
  quarter?: number,
): Promise<RosterRow[]> {
  const label = `${year ?? 'no-dob'}${quarter ? ` Q${quarter}` : ''}`
  const url = `${SPARQL}?query=${encodeURIComponent(sliceQuery(year, quarter))}`
  let res: Response
  try {
    res = await fetch(url, {
      headers: {
        'User-Agent': WIKI_USER_AGENT,
        Accept: 'application/sparql-results+json',
        // Uncompressed on purpose. The service answers a four-megabyte slice
        // gzipped and chunked, and when that stream is disturbed the gunzip
        // yields a PARTIAL body while the response still resolves -- which is
        // why the corruption always landed mid-document rather than at the end
        // of it. Plain bytes cannot half-decode.
        'Accept-Encoding': 'identity',
      },
      signal: AbortSignal.timeout(180_000),
    })
  } catch {
    if (attempt < 3) {
      await sleep(RETRY_BACKOFF.ms * (attempt + 1))
      return fetchRosterSlice(year, attempt + 1, quarter)
    }
    throw new Error(`roster slice ${label} could not be fetched`)
  }
  if ((res.status === 429 || res.status === 503 || res.status >= 500) && attempt < 3) {
    await sleep(RETRY_BACKOFF.ms * (attempt + 1))
    return fetchRosterSlice(year, attempt + 1, quarter)
  }
  if (!res.ok) throw new Error(`roster slice ${label} answered ${res.status}`)

  // A truncated body is a 200. The query service hands back a cut-off answer
  // on the heaviest years under load -- the first full run lost twelve slices
  // that way, all of them peak birth years, every one reporting a JSON parse
  // error partway through a name. The response never failed, so none of the
  // retries above ever saw it. A slice this size is worth asking for again.
  const body = await res.text()
  try {
    return parseRosterSlice(body)
  } catch (e) {
    if (attempt < 3) {
      await sleep(RETRY_BACKOFF.ms * (attempt + 1))
      return fetchRosterSlice(year, attempt + 1, quarter)
    }
    // Asking the same question again has stopped working, so ask a smaller
    // one: a year that will not come back whole comes back in quarters, each
    // a quarter of the bytes. Five slices of a full run died here with every
    // retry spent, and all five were years heavy enough to be worth splitting.
    if (year !== null && quarter === undefined) {
      const out: RosterRow[] = []
      for (const qtr of [1, 2, 3, 4]) {
        out.push(...(await fetchRosterSlice(year, 0, qtr)))
        await sleep(RETRY_BACKOFF.ms / 4)
      }
      return out
    }
    throw new Error(`roster slice ${label} came back unreadable: ${(e as Error).message}`)
  }
}

/** Separated from the fetch so the parse can be tested without a network. */
export function parseRosterSlice(body: string): RosterRow[] {
  const data = JSON.parse(body) as {
    results?: { bindings?: Record<string, { value: string }>[] }
  }
  const out: RosterRow[] = []
  for (const b of data.results?.bindings ?? []) {
    const qid = b.p?.value?.split('/').pop()
    const name = b.pLabel?.value ?? b.name?.value
    const article = b.article?.value ?? null
    // The label service answers with the Q-id itself when it can find no
    // label in any language asked for. "Q12345" is not a name and must never
    // become one a guess could match.
    if (name && /^Q\d+$/.test(name)) continue
    // No article is no row. Wikidata knows thousands of players English
    // Wikipedia has never written about, and without an article there is
    // nothing for the scrape to read and nothing to join a footballer to.
    if (!qid || !name || !article) continue
    const sexQ = b.sex?.value?.split('/').pop()
    out.push({
      qid,
      name,
      wikipedia_url: article,
      sex: sexQ === Q_MALE ? 'male' : sexQ === Q_FEMALE ? 'female' : null,
      born: b.dob?.value?.slice(0, 10) ?? null,
      nationality: b.citizenLabel?.value ?? null,
    })
  }
  return out
}

/**
 * Write a slice. Upsert on qid, so a re-run refreshes in place rather than
 * doubling the table, and one person's row survives them changing clubs,
 * nationality or anything else between runs.
 *
 * `wikipedia_url` is UNIQUE and two Wikidata items occasionally point at one
 * article (a merge nobody has finished). The second one is dropped rather than
 * allowed to fail the batch: either item answers the only question the gate
 * asks of it.
 */
export function saveRosterRows(rows: RosterRow[]): { written: number; skipped: number } {
  const stmt = sqlite.prepare(
    `INSERT INTO football_roster
       (qid, name, name_norm, surname_norm, title_norm, title_surname_norm,
        wikipedia_url, sex, born, nationality, refreshed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(qid) DO UPDATE SET
       name = excluded.name,
       name_norm = excluded.name_norm,
       surname_norm = excluded.surname_norm,
       title_norm = excluded.title_norm,
       title_surname_norm = excluded.title_surname_norm,
       wikipedia_url = excluded.wikipedia_url,
       sex = excluded.sex,
       born = excluded.born,
       nationality = excluded.nationality,
       refreshed_at = excluded.refreshed_at`,
  )
  let written = 0
  let skipped = 0
  const tx = sqlite.transaction((batch: RosterRow[]) => {
    for (const r of batch) {
      const normalized = norm(flattenName(r.name))
      // Empty when the title and the label agree, so the second index only
      // carries the rows that add something.
      const titled = norm(flattenName(titleNameFromUrl(r.wikipedia_url)))
      const title = titled === normalized ? '' : titled
      try {
        stmt.run(
          r.qid, r.name, normalized, surnameOf(normalized),
          title, title ? surnameOf(title) : '',
          r.wikipedia_url, r.sex, r.born, r.nationality,
        )
        written++
      } catch {
        skipped++
      }
    }
  })
  tx(rows)
  return { written, skipped }
}

/** Every slice the import walks, in order. */
export function rosterSlices(now = new Date()): (number | null)[] {
  const years: (number | null)[] = []
  for (let y = FIRST_BIRTH_YEAR; y <= now.getFullYear(); y++) years.push(y)
  years.push(null)
  return years
}

export function rosterCount(): number {
  return (sqlite.prepare('SELECT COUNT(*) AS n FROM football_roster').get() as { n: number }).n
}

/**
 * The refresh date the roster should have been rebuilt since.
 *
 * Twice a year, just after each transfer window shuts: 1 September for the
 * summer and 1 February for January. A window closing is the moment the
 * set of people somebody might shout at a board actually changes, so it is
 * the moment the roster is wrong in a way a player would notice -- a deadline
 * signing is exactly the name that gets guessed the following week.
 *
 * Once a year would have left a January arrival carrying a wrong red chip
 * until the next summer. Two checks cut that to weeks.
 */
export function lastRefreshDue(now = new Date()): string {
  const y = now.getUTCFullYear()
  const m = now.getUTCMonth()
  // September has passed this year; otherwise February has; otherwise we are
  // in January and the last window to close was last September.
  if (m >= 8) return `${y}-09-01`
  if (m >= 1) return `${y}-02-01`
  return `${y - 1}-09-01`
}

/**
 * Is the roster older than the window-close it should have been rebuilt since?
 *
 * Asked of the OLDEST row, not the newest. A run that died halfway leaves
 * recent rows beside stale ones, and the newest would call that fresh; the
 * oldest calls it what it is, so an interrupted refresh is retried rather
 * than counted as done. An empty roster is not stale — it has never been
 * imported at all, which is a different thing and the gate already abstains
 * on it.
 */
export function rosterIsStale(now = new Date()): boolean {
  const row = sqlite
    .prepare('SELECT MIN(refreshed_at) AS oldest FROM football_roster')
    .get() as { oldest: string | null }
  if (!row.oldest) return false
  return row.oldest < lastRefreshDue(now)
}
