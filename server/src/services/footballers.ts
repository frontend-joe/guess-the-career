import { eq, sql } from "drizzle-orm";
import { db, sqlite } from "../db/client.ts";
import { footballers, career_stints, career_statistics } from "../db/schema.ts";
import type { ScrapeResult, LeagueStatRow } from "./scraper.ts";
import { splitName } from "./nameSplit.ts";
import { WIKI_USER_AGENT } from "./scraper.ts"

// Recompute first_name/surname for one player from their display name.
//
// A split an admin has confirmed is a decision, and a scrape does not get to
// overrule it. With one exception, which is the whole of the rule below: a
// confirmed split holding NO SURNAME is not a decision about anybody.
//
// Raúl sat like that. Confirmed, first_name null, surname null, 550 La Liga
// appearances — and invisible to every surname round in the game, because
// SURNAME_INITIAL reads UPPER(SUBSTR(normalize(f.surname), 1, 1)) and that is
// NULL, which equals no letter. "La Liga players, surnames starting R" was
// missing the man who should have been first on it, and his own board could
// not see him. Guessing him came back red.
//
// The confirmed flag then made it permanent: a full rescrape returned here,
// saw `confirmed`, and left the empty split exactly as it found it. Nothing
// in the system could have repaired him, and nothing would have reported him
// either, because an empty surname is not an error anywhere — it is simply a
// player who never matches a letter.
//
// So blankness is not something to preserve. Everything else a confirmation
// says is still honoured: splitName is only consulted where there is nothing
// to honour.
export async function applyNameSplit(
  id: number,
  name: string,
  nationality: string | null,
  /**
   * Whether `name` is the ARTICLE's name rather than the row's display name.
   *
   * It matters only on a pinned row, where the two deliberately differ. A pin
   * says the board calls him Alisson; the article still says Alisson Becker,
   * and only the article knows his surname. So a caller holding the article
   * is allowed to split, and a caller holding the display name is not —
   * splitting "Alisson" gives him the surname "Alisson", which moves him off
   * the B board and stops the game scoring a shout of "Becker".
   *
   * False by default, because every caller that does not say otherwise is
   * passing the stored name.
   */
  fromArticle = false,
): Promise<void> {
  const [row] = await db
    .select({
      confirmed: footballers.name_confirmed,
      pinned: footballers.name_pinned,
      surname: footballers.surname,
    })
    .from(footballers)
    .where(eq(footballers.id, id))
    .limit(1);
  const hasSurname = (row?.surname ?? "").trim() !== "";
  if (row?.confirmed && hasSurname) return;
  // A shortened display name is not evidence about anybody's surname. Same
  // shape of guard as the confirmed one above, and for the same reason an
  // empty surname is exempt: blankness is not a decision.
  if (!fromArticle && row?.pinned && hasSurname) return;

  const s = splitName(name, nationality);
  await db
    .update(footballers)
    .set({
      first_name: s.first_name,
      surname: s.surname,
      name_ambiguous: s.ambiguous ? 1 : 0,
      name_split_reason: s.reason,
    })
    .where(eq(footballers.id, id));
}

// Replace a player's per-league career statistics (from the Wikipedia "Career
// statistics" table). Shared by insertScrapedFootballer, rescrape, and backfill.
export async function replaceCareerStatistics(
  footballerId: number,
  rows: LeagueStatRow[],
): Promise<void> {
  // A page with no table has nothing to replace the rows WITH. Deleting anyway
  // would throw away seasons entered by hand for exactly the players whose
  // article has none. See migration 0148.
  if (rows.length === 0) return;
  await db.delete(career_statistics).where(eq(career_statistics.footballer_id, footballerId));
  if (rows.length > 0) {
    // "Primera División" is the top flight in Argentina, Chile, Peru, Colombia
    // and more as well as (historically) Spain, so the name alone can't decide
    // the league. Resolve it by club: treat it as La Liga only if that club
    // appears with a La Liga division elsewhere in the table.
    for (const r of rows) {
      if (r.division && /^primera divisi[oó]n$/i.test(r.division.trim())) {
        const bare = r.club.replace(/ \(loan\)$/, "");
        const spanish = sqlite
          .prepare(
            `SELECT 1 FROM career_statistics
             WHERE REPLACE(club, ' (loan)', '') = ?
               AND LOWER(REPLACE(division, ' ', '')) = 'laliga' LIMIT 1`,
          )
          .get(bare);
        r.league = spanish ? "La Liga" : r.division;
      }
    }

    // "First Division" is two different English competitions plus several
    // foreign ones. Belgium (Anderlecht, Standard Liège, Mechelen, Charleroi),
    // Scotland (Motherwell), Cyprus and Ireland all had a First Division, so
    // resolve the country by club first — a club is English only if it also
    // appears under a division no other country uses. Then split by season:
    // until 1991–92 the First Division was England's top flight, and from
    // 1992–93 (once the Premier League broke away) until 2003–04 it was the
    // second tier, i.e. the Championship under its old name.
    for (const r of rows) {
      if (!r.division || !/^(the )?first division$/i.test(r.division.trim())) continue;
      const year = Number(r.season?.slice(0, 4));
      if (!Number.isInteger(year)) continue;
      const bare = r.club.replace(/ \(loan\)$/, "");
      const english = sqlite
        .prepare(
          `SELECT 1 FROM career_statistics
           WHERE REPLACE(club, ' (loan)', '') = ?
             AND division IN ('Premier League', 'Championship', 'Second Division',
                              'Third Division', 'Fourth Division', 'League One',
                              'League Two') LIMIT 1`,
        )
        .get(bare);
      if (!english) continue;
      if (year <= 1991) r.league = "First Division";
      else if (year <= 2003) r.league = "EFL Championship";
    }
  }
  if (rows.length > 0) {
    await db.insert(career_statistics).values(
      rows.map((r) => ({
        footballer_id: footballerId,
        sort_order: r.sort_order,
        club: r.club,
        club_wikipedia_url: r.club_wikipedia_url,
        season: r.season,
        division: r.division,
        league: r.league,
        league_apps: r.league_apps,
        league_goals: r.league_goals,
        total_apps: r.total_apps,
        total_goals: r.total_goals,
      })),
    );
  }
}

// Best-effort player thumbnail from TheSportsDB (used as a last-resort fallback
// when Wikipedia has no photo and none is already stored).
export async function fetchSportsDbPhoto(name: string): Promise<string | null> {
  try {
    const res = await fetch(
      `https://www.thesportsdb.com/api/v1/json/3/searchplayers.php?p=${encodeURIComponent(name)}`,
      { headers: { "User-Agent": WIKI_USER_AGENT } },
    );
    const data = (await res.json()) as { player?: { strThumb?: string }[] };
    return data?.player?.[0]?.strThumb ?? null;
  } catch {
    return null;
  }
}

/**
 * The parts of an article that leave no trace when they are forgotten.
 *
 * A player the game learned mid-round was saved without any of these, and
 * nothing looked broken: a missing height reads as "not 6'6\"", and no
 * trophies reads as having won none. Vanja Milinković-Savić, 202cm, was told
 * he was not on a board of players 197cm and over, then thrown away for it.
 *
 * Every path that writes a scraped player takes them from here.
 */
export function silentFields(result: ScrapeResult) {
  return {
    full_name: result.full_name ?? null,
    birthplace: result.birthplace ?? null,
    style_of_play: result.style_of_play ?? null,
    height_cm: result.height_cm,
    honors_champions_league: result.honors_champions_league,
    honors_fa_cup: result.honors_fa_cup,
    honors_league_cup: result.honors_league_cup,
    honors_club_world_cup: result.honors_club_world_cup,
    honors_world_cup: result.honors_world_cup,
    honors_euros: result.honors_euros,
    honors_copa_america: result.honors_copa_america,
    honors_ballon_dor: result.honors_ballon_dor,
    honors_world_player: result.honors_world_player,
    honors_premier_league: result.honors_premier_league,
    honors_bundesliga: result.honors_bundesliga,
    honors_la_liga: result.honors_la_liga,
    honors_serie_a: result.honors_serie_a,
  };
}

/** Whether he was saved by the door that dropped his silentFields. */
export function missingSilentFields(id: number): boolean {
  return sqlite
    .prepare(
      `SELECT 1 FROM footballers WHERE id = ? AND wikipedia_url IS NOT NULL
         AND height_cm IS NULL AND birthplace IS NULL AND full_name IS NULL`,
    )
    .get(id) != null;
}

/** Read them off his article now. Nothing else about him is touched. */
export async function fillSilentFields(id: number): Promise<void> {
  const row = sqlite.prepare("SELECT wikipedia_url AS url FROM footballers WHERE id = ?").get(id) as
    { url: string | null } | undefined;
  if (!row?.url) return;
  const { scrapeWikipedia } = await import("./scraper.ts");
  const result = await scrapeWikipedia(row.url);
  await db
    .update(footballers)
    .set({ ...silentFields(result), updated_at: sql`(datetime('now'))` })
    .where(eq(footballers.id, id));
}

// Single canonical write path for a scrape result: update every footballer field
// (including honors) and replace the player's career stints. Used by the
// single-player rescrape, the bulk "rescrape all" stream, and the standalone
// rescrape script so they can never diverge. Stint club names are already
// alias-normalized by scrapeWikipedia(), so replacing stints here canonicalizes
// them (e.g. "Borussia Dortmund" → "Dortmund").
export async function applyScrapeResult(
  id: number,
  result: ScrapeResult,
  existingPhotoUrl: string | null,
): Promise<void> {
  const photoUrl =
    existingPhotoUrl ?? result.photo_url ?? (await fetchSportsDbPhoto(result.name));

  // A name set by hand outlives the article it came from. See migration 0127:
  // Wikipedia titles people the way an index has to, and a room shouts the
  // name it knows — so the one field a correction is most likely to be about
  // was also the one field every rescrape quietly put back.
  //
  // Everything else on the page is still taken: the pin is about what to call
  // him, not about whether his appearances are up to date.
  const [held] = await db
    .select({ pinned: footballers.name_pinned, name: footballers.name })
    .from(footballers)
    .where(eq(footballers.id, id))
    .limit(1);
  const name = held?.pinned ? held.name : result.name;

  await db
    .update(footballers)
    .set({
      name,
      nationality: result.nationality,
      position: result.position,
      all_positions: result.all_positions ?? null,
      prose_position: result.prose_position ?? null,
      born: result.born,
      died: result.died ?? null,
      photo_url: photoUrl,
      ...silentFields(result),
      updated_at: sql`(datetime('now'))`,
    })
    .where(eq(footballers.id, id));

  await db.delete(career_stints).where(eq(career_stints.footballer_id, id));
  if (result.stints.length > 0) {
    await db.insert(career_stints).values(
      result.stints.map((s, i) => ({ ...s, sort_order: i, footballer_id: id })),
    );
  }

  await replaceCareerStatistics(id, result.league_stats ?? []);
  // From the ARTICLE's name, even when the display name is pinned, and this
  // is the whole of the care the pin needs.
  //
  // A pinned name is nearly always a player known by less of his name than he
  // has: Alisson Becker, Benjani Mwaruwari, Geremi Njitap. Splitting the
  // pinned name would hand each of them a surname of "Alisson", "Benjani",
  // "Geremi" — which moves them onto the wrong letter board and, far worse,
  // stops the game accepting "Becker" at all, because a guess is matched
  // against the name and the surname and nothing else.
  //
  // His surname is not up to us. What we call him is.
  await applyNameSplit(id, result.name, result.nationality, true);
}

/**
 * Create a footballer from their Wikipedia article, if we do not have them.
 *
 * Returns the id either way, or null if the article could not be read. Both
 * spellings of the URL are checked before scraping — see wikiUrlSpellings —
 * because "Jhon_Durán" and "Jhon_Dur%C3%A1n" are the same man, and importing
 * him twice is worse than not importing him at all.
 *
 * The new player gets their career statistics and senior stints immediately
 * rather than waiting on a backfill, so they are usable by every round the
 * moment they exist.
 */
export async function importFootballerByUrl(url: string): Promise<number | null> {
  const { scrapeWikipedia, wikiUrlSpellings, resolveWikiUrl } = await import(
    "./scraper.ts"
  );
  // Through Wikipedia's redirect table FIRST, because a squad page links a
  // player by whatever title that season filed him under and the scrape below
  // echoes back the URL it was handed rather than the article it landed on.
  // Scott_Parker_(footballer) is Scott_Parker, and asking after the scrape is
  // asking a question whose answer is always the one we already had.
  const canonical = await resolveWikiUrl(url);
  const spellings = wikiUrlSpellings(canonical);
  const forms = [spellings.url, spellings.alt].filter((u): u is string => !!u);

  const existing = sqlite
    .prepare(
      `SELECT id FROM footballers
       WHERE wikipedia_url IN (${forms.map(() => "?").join(", ")}) LIMIT 1`,
    )
    .get(...forms) as { id: number } | undefined;
  if (existing) return existing.id;

  const scraped = await scrapeWikipedia(canonical);

  // Belt and braces: the scrape reports a URL of its own, and if it ever
  // starts reporting the article rather than the request this still catches
  // a man we already have.
  const [byScraped] = await db
    .select({ id: footballers.id })
    .from(footballers)
    .where(eq(footballers.wikipedia_url, scraped.wikipedia_url))
    .limit(1);
  if (byScraped) return byScraped.id;

  const [created] = await db
    .insert(footballers)
    .values({
      name: scraped.name,
      wikipedia_url: scraped.wikipedia_url,
      nationality: scraped.nationality,
      position: scraped.position,
      all_positions: scraped.all_positions ?? null,
      born: scraped.born,
      photo_url: scraped.photo_url ?? null,
    })
    .returning();

  await replaceCareerStatistics(created.id, scraped.league_stats ?? []);
  await applyNameSplit(created.id, scraped.name, scraped.nationality);

  const senior = scraped.stints.filter((s) => s.stint_type === "senior");
  if (senior.length > 0) {
    await db.insert(career_stints).values(
      senior.map((s, i) => ({
        footballer_id: created.id,
        sort_order: i,
        years: s.years,
        club: s.club,
        club_wikipedia_url: s.club_wikipedia_url ?? null,
        apps: s.apps ?? null,
        goals: s.goals ?? null,
        stint_type: "senior" as const,
      })),
    );
  }

  return created.id;
}

// ── Major honours, for the player card ──────────────────────────────────────

/**
 * The honours worth printing on a card, in the order they are printed.
 *
 * Prestige order, not count order: a man with one World Cup and four League
 * Cups should read "World Cup 1" first, because that is the one anybody
 * mentions him for. Count order would bury it under the fours.
 *
 * Defined here rather than in each client so the three cards — iOS, Android
 * and the web modal — cannot drift into three different orders or three
 * different spellings of the same trophy.
 *
 * Every name is the trophy alone, with no article and no count folded into
 * it, because the card prints the number in its own column. "Champions
 * League" and "3", not "3 Champions Leagues" — which also sidesteps
 * pluralising "Copa América".
 */
const MAJOR_HONOURS: { col: string; one: string; many: string }[] = [
  { col: 'honors_world_cup', one: 'World Cup', many: 'World Cups' },
  { col: 'honors_euros', one: 'European Championship', many: 'European Championships' },
  { col: 'honors_copa_america', one: 'Copa América', many: 'Copa Américas' },
  { col: 'honors_champions_league', one: 'Champions League', many: 'Champions Leagues' },
  { col: 'honors_club_world_cup', one: 'Club World Cup', many: 'Club World Cups' },
  // A league is won as a title, not as a league: "3 Premier League titles" is
  // how it is said out loud, where "3 Premier Leagues" is not.
  { col: 'honors_premier_league', one: 'Premier League title', many: 'Premier League titles' },
  { col: 'honors_la_liga', one: 'La Liga title', many: 'La Liga titles' },
  { col: 'honors_serie_a', one: 'Serie A title', many: 'Serie A titles' },
  { col: 'honors_bundesliga', one: 'Bundesliga title', many: 'Bundesliga titles' },
  { col: 'honors_fa_cup', one: 'FA Cup', many: 'FA Cups' },
  { col: 'honors_league_cup', one: 'League Cup', many: 'League Cups' },
  // The plural pluralises the ball, not the gold.
  { col: "honors_ballon_dor", one: "Ballon d'Or", many: "Ballons d'Or" },
  { col: 'honors_world_player', one: 'World Player of the Year', many: 'World Player of the Year awards' },
]

export interface CardHonour { name: string; count: number }

/**
 * The honours a card should show. A zero is not an honour, so it is absent
 * rather than printed as a nought — the section itself disappears for a man
 * who has won none of them, the same way the youth career does for a player
 * whose page has no youth rows.
 *
 * The name already agrees with the count, because the card prints the two as
 * one phrase -- "3 Champions Leagues" -- and a client that had to pluralise
 * would have to know that a Ballon d'Or takes its s in the middle.
 */
export function majorHonours(row: Record<string, unknown>): CardHonour[] {
  const out: CardHonour[] = []
  for (const h of MAJOR_HONOURS) {
    const n = Number(row[h.col] ?? 0)
    if (n > 0) out.push({ name: n === 1 ? h.one : h.many, count: n })
  }
  return out
}
