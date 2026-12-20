import { sqlite } from "../db/client.ts";
import { scrapeSquadNumbers, seasonLabel } from "./scraper.ts";

/**
 * One club-season's shirt numbers, stored and linked to the players we hold.
 *
 * Returns how many squad entries were found. Zero means the season has no
 * readable article, which is common for older seasons and for small clubs, and
 * is not an error — but it IS a hole, and `coveredRun` below treats it as one.
 */
export async function refreshSquadNumbers(
  club: string,
  wikiUrl: string,
  year: number,
): Promise<number> {
  let rows;
  try {
    rows = await scrapeSquadNumbers(wikiUrl, year);
  } catch (e) {
    recordCheck(club, year, 0, e instanceof Error ? e.message : "scrape failed");
    throw e;
  }

  const season = seasonLabel(year);
  const sourceUrl = `https://en.wikipedia.org/wiki/${
    encodeURIComponent(
      `${season} ${decodeURIComponent(wikiUrl.split("/wiki/")[1] ?? "")} season`
        .replace(/ /g, "_"),
    )
  }`;

  const replace = sqlite.transaction(() => {
    sqlite
      .prepare(`DELETE FROM squad_numbers WHERE club = ? AND season_year = ?`)
      .run(club, year);
    const insert = sqlite.prepare(
      `INSERT OR IGNORE INTO squad_numbers
         (club, season, season_year, number, player_name, player_url,
          player_url_alt, source_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const r of rows) {
      insert.run(
        club,
        season,
        year,
        r.number,
        r.player_name,
        r.player_url,
        r.player_url_alt,
        sourceUrl,
      );
    }
  });
  replace();
  recordCheck(club, year, rows.length, null);

  return rows.length;
}

function recordCheck(
  club: string,
  year: number,
  playersFound: number,
  error: string | null,
): void {
  sqlite
    .prepare(
      `INSERT INTO squad_number_checks (club, season_year, checked_at, players_found, error)
       VALUES (?, ?, datetime('now'), ?, ?)
       ON CONFLICT(club, season_year) DO UPDATE SET
         checked_at    = excluded.checked_at,
         players_found = excluded.players_found,
         error         = excluded.error`,
    )
    .run(club, year, playersFound, error);
}

export interface CoveredRun {
  /** Earliest season of the unbroken run. */
  from: number;
  /** Latest season we have read for this club. */
  to: number;
}

/**
 * The unbroken run of seasons we have actually read for a club.
 *
 * Walks back from the most recent season that gave us a squad and stops at the
 * first year we either never fetched, failed on, or found nothing for. Only
 * inside this window can we say "these are the last ten, in this order" and
 * mean it; outside it we know we are missing seasons and therefore missing
 * players, and the honest thing is not to offer the round.
 */
export function coveredRun(club: string): CoveredRun | null {
  const years = sqlite
    .prepare(
      `SELECT season_year AS y FROM squad_number_checks
       WHERE club = ? AND players_found > 0 AND error IS NULL
       ORDER BY season_year DESC`,
    )
    .all(club) as { y: number }[];
  if (years.length === 0) return null;

  const to = years[0]!.y;
  let from = to;
  const have = new Set(years.map((r) => r.y));
  while (have.has(from - 1)) from -= 1;
  return { from, to };
}
