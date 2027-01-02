import { eq } from 'drizzle-orm'
import { db, sqlite, normalizeName } from '../db/client.ts'
import { footballers, career_stints } from '../db/schema.ts'
import { scrapeWikipedia, normalizeClubAlias, type ScrapeResult, WIKI_HEADERS } from './scraper.ts'
import { rosterVerdict, type RosterVerdict } from './rosterLookup.ts'
import { clubWikiUrl } from './clubs.ts'
import { replaceCareerStatistics, applyNameSplit, silentFields } from './footballers.ts'
import { hasClub } from './football.ts'

// Shared player/club import helpers used by the Transfermarkt-scraping games
// (Transfer History has its own in-file copies; Record Signings uses these).
// Given only a scraped name (+ club hint), resolve to an existing footballer or
// search Wikipedia, scrape, and create one. Also translate long Transfermarkt club
// names to the short DB names.

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function stripDiacritics(s: string): string {
  return normalizeName(s)
}

// Edit distance with transpositions — tolerates transliteration differences.
export function damerau(a: string, b: string): number {
  if (a === b) return 0
  const m = a.length, n = b.length
  const dp = Array.from({ length: m + 1 }, (_, i) =>
    Array.from({ length: n + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  )
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + cost)
    }
  }
  return dp[m][n]
}

// ── Club-name matching (long Transfermarkt name → short DB name) ────────────

interface ClubRow { name: string; wikipedia_url: string | null }
export type ClubMatch = ClubRow & { matched: boolean }
export type ClubMatcher = (raw: string) => ClubMatch

const GENERIC_CLUB_WORDS = new Set([
  'united', 'city', 'real', 'racing', 'sporting', 'atletico', 'deportivo', 'dynamo',
  'dinamo', 'inter', 'olympique', 'athletic', 'rovers', 'county', 'town', 'wanderers',
  'albion', 'rangers', 'nacional', 'sport', 'sports', 'union', 'junior', 'juniors',
  'club', 'clube', 'sociedade', 'esportiva', 'esporte', 'calcio', 'futebol', 'futbol',
])

function significantTokens(s: string): string[] {
  return stripDiacritics(s)
    .replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3)
}

function isReserveTeam(raw: string): boolean {
  return /\s(B|C|II|III|IV)$/.test(raw) ||
    /\bU-?\d{1,2}\b/.test(raw) ||
    /\b(reserves?|youth|amateur|academy|castilla)\b/i.test(raw)
}

export function buildClubMatcher(): ClubMatcher {
  const clubs = sqlite.prepare(`SELECT name, wikipedia_url FROM clubs`).all() as ClubRow[]
  const tokenized = clubs.map((c) => ({ c, tokens: significantTokens(c.name) }))

  return (raw: string): ClubMatch => {
    const fallback: ClubMatch = { name: raw, wikipedia_url: clubWikiUrl(raw), matched: false }

    const alias = normalizeClubAlias(raw)
    const exact = clubs.find(
      (c) => c.name.toLowerCase() === raw.toLowerCase() || c.name.toLowerCase() === alias.toLowerCase(),
    )
    if (exact) return { ...exact, matched: true }

    if (isReserveTeam(raw)) return fallback

    const rawTokens = significantTokens(raw)
    if (rawTokens.length === 0) return fallback

    const tokenPos = (dt: string): number | null => {
      let pos: number | null = null
      rawTokens.forEach((rt, i) => {
        if ((rt === dt || (dt.length >= 5 && damerau(rt, dt) <= 1)) && (pos === null || i < pos)) pos = i
      })
      return pos
    }

    let best: { c: ClubRow; count: number; pos: number } | null = null
    for (const { c, tokens } of tokenized) {
      if (tokens.length === 0) continue
      if (tokens.length === 1 && GENERIC_CLUB_WORDS.has(tokens[0])) continue
      let minPos = Infinity
      let allPresent = true
      for (const dt of tokens) {
        const p = tokenPos(dt)
        if (p === null) { allPresent = false; break }
        if (p < minPos) minPos = p
      }
      if (!allPresent) continue
      const better =
        !best ||
        tokens.length > best.count ||
        (tokens.length === best.count && minPos < best.pos) ||
        (tokens.length === best.count && minPos === best.pos &&
          (c.wikipedia_url ? 1 : 0) > (best.c.wikipedia_url ? 1 : 0)) ||
        (tokens.length === best.count && minPos === best.pos &&
          (c.wikipedia_url ? 1 : 0) === (best.c.wikipedia_url ? 1 : 0) && c.name.length < best.c.name.length)
      if (better) best = { c, count: tokens.length, pos: minPos }
    }

    return best ? { ...best.c, matched: true } : fallback
  }
}

// ── Footballer resolve-or-create ────────────────────────────────────────────

async function wikiSearch(query: string, attempt = 0): Promise<string[]> {
  const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
    query,
  )}&format=json&srlimit=5`
  let res: Response
  try {
    res = await fetch(url, { headers: WIKI_HEADERS, signal: AbortSignal.timeout(15000) })
  } catch {
    if (attempt < 3) { await sleep(600 * (attempt + 1)); return wikiSearch(query, attempt + 1) }
    return []
  }
  if ((res.status === 429 || res.status === 503) && attempt < 3) {
    await sleep(600 * (attempt + 1))
    return wikiSearch(query, attempt + 1)
  }
  if (!res.ok) return []
  const data = (await res.json()) as { query?: { search?: { title: string }[] } }
  return (data.query?.search ?? []).map((s) => s.title)
}

export function titleMatchesName(title: string, nameParts: string[]): boolean {
  if (nameParts.length === 0) return false
  const titleTokens = stripDiacritics(title).split(/\s+/).filter(Boolean)
  const has = (p: string) =>
    titleTokens.some((t) => t === p || t.includes(p) || (p.length >= 5 && damerau(t, p) <= 1))
  const surname = nameParts[nameParts.length - 1]
  if (!titleTokens.some((t) => t.includes(surname) || (surname.length >= 5 && damerau(t, surname) <= 1)))
    return false

  // Every given name USED to have to appear in the title, which is a rule
  // about article titles pretending to be a rule about names. Wikipedia files
  // Idrissa Gana Gueye under "Idrissa Gueye", so the name everybody actually
  // calls him by was the one thing that could not find him: "gana" is in no
  // title, so the article was thrown away and an Everton round could not be
  // told who he was.
  //
  // One given name matching is enough. With a single given name that is the
  // same rule as before — "John Smith" still cannot reach "Alan Smith",
  // because the only part there is has to match. It loosens solely where the
  // guess carries a middle name the title leaves out, which is the case that
  // was wrong.
  const given = nameParts.slice(0, -1)
  return given.length === 0 || given.some(has)
}

export function dbFootballerByName(name: string): number | null {
  const row = sqlite
    .prepare(`SELECT id FROM footballers WHERE normalize(name) = normalize(?) LIMIT 1`)
    .get(name) as { id: number } | undefined
  return row?.id ?? null
}


// A Wikipedia title can match a player's name without being a person at all.
// Guessing "Puskas" surfaced "Puskás Akadémia FC" and "Ferenc Puskás Stadium";
// both scraped without throwing — every field just came back null — so both
// were inserted as footballers, and because the caller returns on the first
// candidate that doesn't throw, the real Ferenc Puskás was never reached.
//
// Reject non-people here, at the one chokepoint every creation path goes
// through. Throwing (rather than returning null) is deliberate: the caller
// already treats a throw as "try the next candidate".
function assertIsFootballer(scraped: ScrapeResult, wikiUrl: string): void {
  // Positively identified as something else. This is checked first and can't
  // be overridden: a club's page listing its academy graduates, or a ground's
  // listing tenant clubs, must never be importable as a person no matter what
  // else the parser managed to pull off it.
  if (scraped.page_kind !== 'player' && scraped.page_kind !== 'unknown') {
    throw new Error(`Not a footballer page (${scraped.page_kind}): ${wikiUrl}`)
  }
  if (scraped.stints.some((s) => s.stint_type === 'senior')) return
  // No career table is common enough on its own; pair two biographical facts a
  // club or ground never has.
  if (scraped.born && scraped.position) return
  throw new Error(`Not a footballer page: ${wikiUrl}`)
}

export async function insertScrapedFootballer(wikiUrl: string): Promise<number | null> {
  const [existing] = await db
    .select({ id: footballers.id })
    .from(footballers)
    .where(eq(footballers.wikipedia_url, wikiUrl))
    .limit(1)
  if (existing) return existing.id

  const scraped = await scrapeWikipedia(wikiUrl)
  assertIsFootballer(scraped, wikiUrl)

  const [byScrapedUrl] = await db
    .select({ id: footballers.id })
    .from(footballers)
    .where(eq(footballers.wikipedia_url, scraped.wikipedia_url))
    .limit(1)
  if (byScrapedUrl) return byScrapedUrl.id

  const [created] = await db
    .insert(footballers)
    .values({
      name: scraped.name,
      wikipedia_url: scraped.wikipedia_url,
      nationality: scraped.nationality,
      position: scraped.position,
      all_positions: scraped.all_positions ?? null,
      prose_position: scraped.prose_position ?? null,
      born: scraped.born,
      died: scraped.died ?? null,
      photo_url: scraped.photo_url ?? null,
      ...silentFields(scraped),
    })
    .returning()

  // Senior spells AND international caps, in the order the infobox printed
  // them, which is the shape applyScrapeResult writes for every player added
  // from the admin. This kept seniors only, so a player the game learned
  // mid-round got a card with no International career section at all — André
  // Onana, 53 caps for Cameroon, showed four club rows and nothing else —
  // while a player added by hand showed his.
  //
  // Youth too, now that it is an answer rather than only a correction.
  //
  // It was dropped here deliberately, and the reason was sound while it
  // lasted: a youth stint is the only thing PLAYER_CLUB's youth-only
  // exclusion reads, so storing one could take a player off a club board
  // they were on — a change to the game rather than to the card.
  //
  // The academy rounds turned that trade round. Dropping youth now means a
  // player the game learns mid-round can never be an answer to "Manchester
  // United youth players", however plainly his infobox says he was one:
  // Adnan Januzaj was scraped into the database during a game and came back
  // wrong on a United academy board for the rest of his existence. And the
  // exclusion firing is not a cost at all — it is the rule working, and the
  // rule every player added by hand has always obeyed. Two import paths
  // disagreeing about what a youth row means was the real bug.
  //
  // Caps still cannot reach a board: a stint's club has to be in
  // ALLOWED_CLUBS to count, and no country is.
  if (scraped.stints.length > 0) {
    await db.insert(career_stints).values(
      scraped.stints.map((s, i) => ({
        footballer_id: created.id,
        sort_order: i,
        years: s.years,
        club: s.club,
        club_wikipedia_url: s.club_wikipedia_url ?? null,
        apps: s.apps ?? null,
        goals: s.goals ?? null,
        stint_type: s.stint_type,
      })),
    )
  }

  await replaceCareerStatistics(created.id, scraped.league_stats ?? [])
  await applyNameSplit(created.id, scraped.name, scraped.nationality)
  return created.id
}


// Whether a row we already hold actually looks like a person. The scrape-time
// guard can't help here: insertScrapedFootballer returns an existing row by
// URL before it scrapes anything, so junk created before that guard existed
// (or by any other path) would still be handed back as a valid answer.
function rowLooksLikeFootballer(id: number): boolean {
  const row = sqlite
    .prepare(
      `SELECT (SELECT COUNT(*) FROM career_stints
                WHERE footballer_id = f.id AND stint_type = 'senior') AS seniors,
              f.born AS born, f.position AS position
         FROM footballers f WHERE f.id = ?`,
    )
    .get(id) as { seniors: number; born: string | null; position: string | null } | undefined
  if (!row) return false
  return row.seniors > 0 || !!(row.born && row.position)
}

// Has the career we just scraped ever heard of the round that asked?
//
// Wikipedia's search ranks by its own lights, not by who the guesser meant:
// "Idrissa gueye footballer" puts a Senegalese teenager above the Everton
// midfielder of the same name. Both are real footballers with real articles,
// so the first candidate always won and an Everton round got a player who had
// never been near Everton. The hint is the one fact that tells them apart.
//
// A club round hints a club and a league round hints a competition, so ask
// both sides of the career: the stints name clubs, the season rows name clubs
// and the competitions they were played in.
export function careerMatchesHint(id: number, hint: string): boolean {
  if (!hint) return false
  const rows = sqlite
    .prepare(
      `SELECT club, NULL AS league, NULL AS division FROM career_stints WHERE footballer_id = ?
       UNION ALL
       SELECT club, league, division FROM career_statistics WHERE footballer_id = ?`,
    )
    .all(id, id) as { club: string | null; league: string | null; division: string | null }[]

  const clubs = rows.map((r) => r.club).filter((c): c is string => !!c)
  if (hasClub(clubs, hint)) return true

  const want = normalizeName(hint)
  return rows.some(
    (r) =>
      (r.league != null && normalizeName(r.league) === want) ||
      (r.division != null && normalizeName(r.division) === want),
  )
}

/** The article URL a Wikipedia search result title stands for. */
export function wikiUrlFor(title: string): string {
  return `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`
}

/**
 * The inverse of wikiUrlFor, for the URLs the roster hands back.
 *
 * The shortlist below is kept in titles rather than URLs, because every
 * helper that orders it — hintedFirst, exactTitleFirst, titleMatchesName —
 * reads a title. Converting here keeps the roster from changing the shape of
 * any of them.
 */
export function titleFromUrl(url: string): string | null {
  const slug = url.split('/wiki/')[1]
  if (!slug) return null
  try {
    return decodeURIComponent(slug.split('#')[0]).replace(/_/g, ' ').trim() || null
  } catch {
    return slug.replace(/_/g, ' ').trim() || null
  }
}

// ── Articles that are not men's footballers ─────────────────────────────────
//
// The permanent half of what a lookup learns, and the only half that deserves
// to be permanent. `isMensFootballer` reads an article's categories and says
// actor, or women's international, or neither — a fact about THAT article,
// true tomorrow as well. It used to be filed against the name somebody
// shouted, which is shared by many players and is therefore evidence about
// none of them. See migration 0123.

/** Remember that this article is not a man who played association football. */
export function rejectArticle(url: string, reason: string, raw?: string): void {
  sqlite
    .prepare(
      `INSERT INTO wikipedia_rejections (url, reason, raw) VALUES (?, ?, ?)
       ON CONFLICT (url) DO NOTHING`,
    )
    .run(url, reason, raw ?? null)
}

/** Have we already established that this article is not one of ours? */
export function articleRejected(url: string): boolean {
  return (
    sqlite.prepare('SELECT 1 FROM wikipedia_rejections WHERE url = ? LIMIT 1').get(url) != null
  )
}

/**
 * Put an article titled exactly what was typed at the head of the shortlist.
 *
 * Sorts in place, and reorders only: a title that was not going to be
 * considered on its own merits is not considered now. Where no title is the
 * typed name — the ordinary case — the order is unchanged, because the sort
 * is stable and every candidate scores the same.
 */
/**
 * What to ask Wikipedia, in the order it is asked.
 *
 * The first three carry the whole typed name. The fourth is the surname and
 * the club, and it is there for a first name spelled wrong: Wikipedia's search
 * wants the words it was given, so "Callum chambers" returns Callum Chambers —
 * an Australian rules footballer with that exact name — and never reaches
 * Calum Chambers, who came through Southampton with one L. The misspelling is
 * one edit, and titleMatchesName forgives it gladly; there was simply nothing
 * in any result set to forgive.
 *
 * A surname is far likelier to be typed right than a first name, and the round
 * already knows the club. "chambers Southampton footballer" answers Calum
 * first.
 *
 * Last of the four, so it only ever adds to a shortlist the full-name queries
 * have already had their pick of — and only when there is a hint to narrow
 * with and a surname distinct from the whole name.
 */
export function searchQueriesFor(name: string, clubHint: string): string[] {
  const parts = stripDiacritics(name).split(/\s+/).filter((p) => p.length > 2)
  const surname = parts.at(-1)
  const queries = [`${name} footballer`, `${name} ${clubHint}`, name]
  if (clubHint && surname && parts.length > 1) queries.push(`${surname} ${clubHint} footballer`)
  return queries
}

/**
 * Put the articles the round's own question found at the front.
 *
 * The hint was already doing half a job. It is asked of Wikipedia — one of
 * the searches is literally "<name> <club>" — and it is asked again after a
 * candidate has been scraped, where careerMatchesHint decides whether the
 * career it came back with has ever heard of the round. What nothing did
 * with it was ORDER the shortlist, and the shortlist is cut to five.
 *
 * So a bare surname spent the whole budget on namesakes. "Jorgensen" shouted
 * at a Huddersfield board built an eleven-long list in which Mathias
 * Jørgensen — Zanka, 62 Huddersfield appearances, and the first thing
 * Wikipedia returns for "Jorgensen Huddersfield Town" — sat seventh, behind
 * four Danes who had never been near the club. Five were tried, four were
 * scraped and deleted again, the fifth was kept as a fallback and then thrown
 * away for not being in the round, and the guess came back red having cost
 * four scrapes and learned nothing.
 *
 * Which is the one fact that was free the whole time: the search that named
 * the club found him first. Ranking by it costs no fetch and no scrape — the
 * titles are already in hand — and it only reorders, exactly as
 * exactTitleFirst does. Applied BEFORE that one, so a title spelled exactly
 * as typed still outranks everything: the sort is stable, and the two
 * together read "the article called what they said, then the articles the
 * round asked for, then the rest".
 */
export function hintedFirst(titles: string[], viaHint: Set<string>): string[] {
  return titles.sort((a, b) => Number(viaHint.has(b)) - Number(viaHint.has(a)))
}

export function exactTitleFirst(titles: string[], name: string): string[] {
  const typed = stripDiacritics(name)
  const exact = (t: string) => Number(stripDiacritics(t) === typed)
  return titles.sort((a, b) => exact(b) - exact(a))
}

export async function resolveOrCreateFootballer(
  name: string,
  clubHint: string,
): Promise<{ id: number | null; created: boolean; verdict?: RosterVerdict['kind'] }> {
  // A name we already hold used to end this outright. But a name identifies a
  // player far less firmly than that assumed, and the row we hold may simply
  // be a different person who shares it — the Éderson in the database is the
  // Atalanta midfielder, which made the Manchester City goalkeeper
  // unreachable by name, and a Valencia B goalkeeper called Raúl Jiménez hid
  // the Wolves striker the same way.
  //
  // So a held row still has to fit the hint. One that does not leaves the
  // search to run, and the namesake becomes the FALLBACK below rather than
  // the answer: a candidate that matches the hint beats it, and nothing else
  // can, so a search that turns up no better reading returns exactly what it
  // would have returned before. Scraped-but-wrong candidates are deleted on
  // the way, as they always were.
  const existing = dbFootballerByName(name)
  if (existing != null && (!clubHint || careerMatchesHint(existing, clubHint))) {
    return { id: existing, created: false }
  }

  const nameParts = stripDiacritics(name).split(/\s+/).filter((p) => p.length > 2)

  const titles: string[] = []
  // Which of them the round's own question found. See hintedFirst.
  const viaHint = new Set<string>()

  // What the roster says, before a single fetch. See rosterLookup.
  //
  // This is the whole reason the roster exists: the question a search was
  // being asked — "is this a footballer, and which one?" — is a matter of
  // public record, and we now hold the record. Three of the five answers end
  // the call here with no network at all, and the other two leave the path
  // below exactly as it was.
  const verdict = rosterVerdict(name)
  if (verdict.kind === 'nobody' || verdict.kind === 'not_male') {
    // Nobody of that name plays, or nobody of that name is eligible. Either
    // way there is nothing worth reading, and the old code's way of finding
    // that out was four searches and up to five scrapes — then, for the
    // second case, importing somebody and deleting them again.
    return { id: existing, created: false, verdict: verdict.kind }
  }
  if (verdict.kind === 'known') {
    // Few enough namesakes that the articles simply ARE the shortlist. No
    // search is needed to find a title we already hold the URL of.
    for (const url of verdict.urls) {
      if (articleRejected(url)) continue
      const title = titleFromUrl(url)
      if (title && !titles.includes(title)) titles.push(title)
    }
  }

  // The search still runs for 'many' and for 'no_roster', and as a backstop
  // whenever the roster's own candidates came to nothing — a name Wikidata
  // has not caught up with must still resolve, or the gate would quietly
  // start turning real footballers away. See the coverage check in the plan.
  if (titles.length === 0) {
    for (const q of searchQueriesFor(name, clubHint)) {
      const asked = clubHint !== '' && q.includes(clubHint)
      for (const title of await wikiSearch(q)) {
        // Dropped BEFORE the five-candidate budget below is spent, not inside
        // it: an article we have already judged is not a man who played
        // association football must not cost the real player his place in the
        // shortlist. "Carrasco" reaches Yannick fifth, behind a singer.
        if (articleRejected(wikiUrlFor(title))) continue
        if (!titleMatchesName(title, nameParts)) continue
        if (asked) viaHint.add(title)
        if (!titles.includes(title)) titles.push(title)
      }
      await sleep(120)
    }
  }

  // The club the round is about decides the order before anything is scraped.
  hintedFirst(titles, viaHint)

  // An article titled exactly what somebody typed goes to the front.
  //
  // The budget below is five, and it is spent in search order: the
  // `"<name> footballer"` query is asked first, so its five hits can fill the
  // shortlist on their own and the bare-name search — the one whose top hit
  // is usually the article itself — never gets a candidate looked at.
  //
  // Normally that costs nothing, because the name filter is doing the work.
  // It stops working when every token of the guess is the same ordinary given
  // name. "Andre andre" is André André, a Porto academy boy, and Wikipedia's
  // first search answered André the Giant, Peter Andre, André Schürrle, André
  // Onana and Andre Johnson — all five of which "match" a name made of two
  // Andres, all five of which were tried, and none of which was him. The
  // round resolved to Schürrle, who has never been near Porto, and a correct
  // answer came back red.
  //
  // So exactness is asked FIRST, which is all this does. It reorders the
  // shortlist, never adds to it: a title that was not going to be considered
  // on its own merits is not considered now. Where no title is the typed name
  // — the ordinary case — the order is exactly what it was, because the sort
  // is stable and every candidate scores the same.
  exactTitleFirst(titles, name)

  // The first candidate that scrapes cleanly is not necessarily the one that
  // was meant — see careerMatchesHint above. So a candidate whose career
  // contains the hint wins outright; one that merely scraped is only ever a
  // fallback, kept because the bulk importers would rather have a near miss
  // than nothing. Every other candidate scraped on the way is deleted again,
  // or looking for the right Gueye would leave the wrong one behind.
  //
  // Rows above this mark did not exist before this call, which is the only
  // safe licence to delete one: a candidate reached through a redirect can be
  // somebody the database already held.
  const highWater = (
    sqlite.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM footballers').get() as { m: number }
  ).m
  const mine = (id: number) => id > highWater
  let fallback: number | null = existing

  for (const title of titles.slice(0, 5)) {
    const wikiUrl = wikiUrlFor(title)

    // Somebody already here citing this exact article is this player, however
    // little the typed text looked like their name. The check above only sees
    // what was TYPED: "Raul" matched nothing, so a second Raúl González was
    // scraped in beside the first and the board showed him twice.
    const sameArticle = sqlite
      .prepare('SELECT id FROM footballers WHERE wikipedia_url = ? LIMIT 1')
      .get(wikiUrl) as { id: number } | undefined

    let id: number | null = sameArticle?.id ?? null
    if (id == null) {
      try {
        const scraped = await insertScrapedFootballer(wikiUrl)
        // Skip a candidate that resolved to something that isn't a person, so a
        // stale "Ferenc Puskás Stadium" row can't stand in for the player.
        if (scraped && rowLooksLikeFootballer(scraped)) id = scraped
      } catch {
        // try the next candidate
      }
      await sleep(250)
    }
    if (id == null) continue

    if (!clubHint || careerMatchesHint(id, clubHint)) {
      if (fallback != null && fallback !== id && mine(fallback)) {
        sqlite.prepare('DELETE FROM footballers WHERE id = ?').run(fallback)
      }
      return { id, created: mine(id) }
    }

    if (fallback == null) fallback = id
    else if (id !== fallback && mine(id)) {
      sqlite.prepare('DELETE FROM footballers WHERE id = ?').run(id)
    }
  }

  return fallback != null ? { id: fallback, created: mine(fallback) } : { id: null, created: false }
}
