import { sqlite } from "../db/client.ts";
import { scrapeClubSeasons, type ClubCountry } from "./scraper.ts";

// Divisions named only in England. A club that ever appears under one of these
// is English, which is the only thing we need the country for: "Premier League"
// was also Scotland's top flight from 1998 to 2013, so that name alone can't
// say which country a season belongs to. Every other league we care about
// ("Serie A", "La Liga", "Bundesliga", "Ligue 1") is unique to its country.
const ENGLISH_ONLY_DIVISIONS = [
  "Premier League",
  "Championship",
  "Second Division",
  "Third Division",
  "Fourth Division",
  "League One",
  "League Two",
];

export function isEnglishClub(club: string): boolean {
  const row = sqlite
    .prepare(
      `SELECT 1 FROM career_statistics
       WHERE REPLACE(club, ' (loan)', '') = ?
         AND division IN (${ENGLISH_ONLY_DIVISIONS.map(() => "?").join(", ")})
       LIMIT 1`,
    )
    .get(club, ...ENGLISH_ONLY_DIVISIONS);
  if (row === undefined) return false;

  // Scotland has a Championship, a League One and a League Two of its own, and
  // one row that forgot to say "Scottish" would vouch for the club. So the
  // rows are weighed: a club mostly seen in Scotland or France is not English,
  // and its "L1" is not League One.
  const { english, foreign } = sqlite
    .prepare(
      `SELECT COALESCE(SUM(COALESCE(league, division) IN
                ('Premier League', 'EFL Championship', 'League One', 'League Two')), 0) AS english,
              COALESCE(SUM(COALESCE(league, division) LIKE 'Scottish%'
                OR COALESCE(league, division) LIKE 'Ligue %'), 0) AS "foreign"
       FROM career_statistics WHERE REPLACE(club, ' (loan)', '') = ?`,
    )
    .get(club) as { english: number; foreign: number };
  return english >= foreign;
}

// The same trick for Germany, whose seasons pages abbreviate the division to
// "BL" or to a bare tier number — unreadable without knowing the country.
//
// Austria also calls its top flight the Bundesliga, so "Bundesliga" alone does
// not prove a club is German. It is still in this list, and deliberately: the
// only thing the German flag unlocks is the ABBREVIATIONS, and Austrian pages
// spell their competition out, where it is matched by the shared canon exactly
// as it is today. An Austrian club reaching this list therefore changes
// nothing about how its seasons are read. The narrower names are what carry
// the weight; "Bundesliga" is here so that a German club whose players'
// tables never happen to mention the lower divisions is still recognised.
const GERMAN_DIVISIONS = [
  "Bundesliga",
  "2. Bundesliga",
  "3. Liga",
  "Regionalliga",
  "Oberliga",
];

export function isGermanClub(club: string): boolean {
  const row = sqlite
    .prepare(
      `SELECT 1 FROM career_statistics
       WHERE REPLACE(club, ' (loan)', '') = ?
         AND COALESCE(league, division) IN (${GERMAN_DIVISIONS.map(() => "?").join(", ")})
       LIMIT 1`,
    )
    .get(club, ...GERMAN_DIVISIONS);
  return row !== undefined;
}

/**
 * Where a club plays, as far as the division names in our own data can say.
 *
 * England wins a tie because its abbreviations are the ones with a genuine
 * collision behind them; a club that somehow answers to both is far likelier
 * to be an English club with a German loanee's row attached than the reverse.
 */
export function clubCountry(club: string): ClubCountry {
  if (isEnglishClub(club)) return "england";
  if (isGermanClub(club)) return "germany";
  return null;
}

/**
 * Scrape one club's season-by-season division history and replace what we hold
 * for it. Returns the number of seasons stored — 0 means the club has no
 * "List of <club> seasons" article, which is common and not an error.
 */
function recordCheck(club: string, seasonsFound: number, error: string | null): void {
  sqlite
    .prepare(
      `INSERT INTO club_season_checks (club, checked_at, seasons_found, error)
       VALUES (?, datetime('now'), ?, ?)
       ON CONFLICT(club) DO UPDATE SET
         checked_at    = excluded.checked_at,
         seasons_found = excluded.seasons_found,
         error         = excluded.error`,
    )
    .run(club, seasonsFound, error);
}

export async function refreshClubSeasons(
  club: string,
  wikiUrl: string,
): Promise<number> {
  let rows;
  try {
    rows = await scrapeClubSeasons(wikiUrl, clubCountry(club));
  } catch (e) {
    // Record the failure and rethrow: the caller counts it, and storing the
    // error (rather than a zero count) keeps the club eligible for a retry.
    recordCheck(club, 0, e instanceof Error ? e.message : "scrape failed");
    throw e;
  }

  if (rows.length === 0) {
    recordCheck(club, 0, null);
    return 0;
  }

  const sourceUrl = `https://en.wikipedia.org/wiki/List_of_${
    decodeURIComponent(wikiUrl.split("/wiki/")[1] ?? "")
  }_seasons`;

  const replace = sqlite.transaction(() => {
    sqlite.prepare(`DELETE FROM club_seasons WHERE club = ?`).run(club);
    const insert = sqlite.prepare(
      `INSERT OR IGNORE INTO club_seasons
         (club, season, season_year, division_raw, league, source_url)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const r of rows) {
      insert.run(club, r.season, r.season_year, r.division_raw, r.league, sourceUrl);
    }
  });
  replace();
  recordCheck(club, rows.length, null);

  return rows.length;
}
