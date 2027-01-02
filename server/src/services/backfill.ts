import { and, eq, isNotNull, notInArray, sql } from "drizzle-orm";
import { db, sqlite } from "../db/client.ts";
import { footballers, career_statistics, career_stints } from "../db/schema.ts";
import {
  scrapeWikipedia,
  resolveWikiUrl,
  resolveWikiUrls,
  wikiUrlSpellings,
} from "./scraper.ts";
import { replaceCareerStatistics, fetchSportsDbPhoto, applyScrapeResult, silentFields } from "./footballers.ts";
import { refreshClubSeasons } from "./clubSeasons.ts";
import { refreshSquadNumbers } from "./squadNumbers.ts";
import { importFootballerByUrl } from "./footballers.ts";
import {
  duplicateNameGroups,
  mergeFootballer,
  articleTitle,
  retargetFootballer,
} from "./mergeDuplicates.ts";
import { rebuildClubs } from "./clubs.ts";
import { setAppMeta } from "./appMeta.ts";
import { fetchRosterSlice, saveRosterRows, rosterSlices, rosterCount } from "./rosterImport.ts";

// Server-side background backfill jobs.
//
// These run on the server (Railway) independently of the HTTP request that
// starts them, so they survive the Netlify proxy (which buffers/times out SSE),
// browser tab closes, and long runtimes. The client starts a job with a short
// POST and polls a short GET for progress.

export type BackfillType =
  | "photos" | "career-stats" | "repair" | "club-seasons" | "positions" | "youth"
  | "international" | "honours" | "details" | "roster"
  | "squad-numbers" | "squad-players" | "club-urls" | "duplicate-players" | "player-urls";

// A `position` this long is never a real position — it's the whole nested
// infobox splatted in by the pre-fix descendant-scoped row parser. Real
// multi-position lists top out around 60 chars ("Left-back, centre-back,
// defensive midfielder, left midfielder"); the blobs were 400-1100.
const BROKEN_POSITION_SQL = sql`length(${footballers.position}) > 100`;

export interface BackfillStatus {
  type: BackfillType | null;
  running: boolean;
  total: number;
  done: number;
  updated: number; // photos filled / players that got stats
  failed: number;
  startedAt: string | null;
  finishedAt: string | null;
  currentName: string | null;
  error: string | null;
  /** The most recent failures, newest last, so "what failed?" has an answer. */
  failures: { name: string; message: string }[];
}

let job: BackfillStatus = {
  type: null,
  running: false,
  total: 0,
  done: 0,
  updated: 0,
  failed: 0,
  startedAt: null,
  finishedAt: null,
  currentName: null,
  error: null,
  failures: [],
};

let cancelRequested = false;

// Keep only the tail: this is a debugging aid polled by the admin, not a log,
// and a run that fails wholesale shouldn't grow the status payload unbounded.
const MAX_FAILURES_KEPT = 20;

function recordFailure(name: string, e: unknown): void {
  job.failed += 1;
  job.failures.push({
    name,
    message: e instanceof Error ? e.message : String(e),
  });
  if (job.failures.length > MAX_FAILURES_KEPT) job.failures.shift();
}

export function getBackfillStatus(): BackfillStatus {
  return { ...job };
}

export function stopBackfill(): boolean {
  if (!job.running) return false;
  cancelRequested = true;
  return true;
}

// Targets for each job type. `onlyMissing` lets a re-run resume where it left
// off after a restart (skip players already done).
async function selectTargets(
  type: BackfillType,
  onlyMissing: boolean,
): Promise<{ id: number; name: string; url: string }[]> {
  if (type === "photos") {
    const where = onlyMissing
      ? and(
          isNotNull(footballers.wikipedia_url),
          sql`(${footballers.photo_url} IS NULL OR ${footballers.photo_url} = '')`,
        )
      : isNotNull(footballers.wikipedia_url);
    return db
      .select({ id: footballers.id, name: footballers.name, url: footballers.wikipedia_url })
      .from(footballers)
      .where(where)
      .orderBy(footballers.id) as Promise<{ id: number; name: string; url: string }[]>;
  }

  if (type === "positions") {
    // Only the players no position board can currently reach. Their infobox
    // said "Midfielder" or "Defender" and stopped there, so they are on no
    // board at all and anything the article's prose says is an improvement
    // on nothing. A resume skips the ones already read — an article that
    // yielded nothing keeps its NULL, so it is tried again, which is right:
    // articles get edited.
    const where = onlyMissing
      ? sql`${footballers.wikipedia_url} IS NOT NULL
            AND ${footballers.prose_position} IS NULL
            AND position_buckets(custom_position, position, prose_position) = ''`
      : sql`${footballers.wikipedia_url} IS NOT NULL
            AND position_buckets(custom_position, position, prose_position) = ''`;
    return db
      .select({ id: footballers.id, name: footballers.name, url: footballers.wikipedia_url })
      .from(footballers)
      .where(where)
      .orderBy(footballers.id) as Promise<{ id: number; name: string; url: string }[]>;
  }

  if (type === "youth") {
    // Players whose record holds no youth career at all.
    //
    // Two ways to be one. Most were scraped before the youth section was
    // stored; the rest were learned mid-game, where the import dropped youth
    // on purpose until the academy rounds made it an answer. Either way the
    // article has a "Youth career" the database does not.
    //
    // A player whose article genuinely has no youth section is read again on
    // every run, because nothing distinguishes "never looked" from "looked
    // and there was nothing". That is the same bargain the positions job
    // makes, and for the same reason: articles get edited.
    const where = onlyMissing
      ? sql`${footballers.wikipedia_url} IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM career_stints st
              WHERE st.footballer_id = ${footballers.id} AND st.stint_type = 'youth')`
      : isNotNull(footballers.wikipedia_url);
    return db
      .select({ id: footballers.id, name: footballers.name, url: footballers.wikipedia_url })
      .from(footballers)
      .where(where)
      .orderBy(footballers.id) as Promise<{ id: number; name: string; url: string }[]>;
  }

  if (type === "international") {
    // Players whose record holds no international career at all.
    //
    // The same silence the youth job fills, left by the same two gaps. A
    // player learned mid-game kept only his senior spells until November, so
    // Thomas Lam's card showed ten club rows and no mention of twenty-eight
    // caps for Finland — and once the youth backfill had run over him, he had
    // the one section and not the other.
    //
    // A genuinely uncapped player is read again on every run, because nothing
    // tells "never looked" from "looked and there was nothing". That is the
    // bargain the youth and positions jobs make, and for the same reason:
    // articles get edited, and a player wins his first cap.
    const where = onlyMissing
      ? sql`${footballers.wikipedia_url} IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM career_stints st
              WHERE st.footballer_id = ${footballers.id}
                AND st.stint_type = 'international')`
      : isNotNull(footballers.wikipedia_url);
    return db
      .select({ id: footballers.id, name: footballers.name, url: footballers.wikipedia_url })
      .from(footballers)
      .where(where)
      .orderBy(footballers.id) as Promise<{ id: number; name: string; url: string }[]>;
  }

  if (type === "honours") {
    // Every player with an article, by default — unlike youth and
    // international, this job is not filling a silence. The scrape dropped
    // any trophy whose line also named a runner-up, and Wikipedia writes them
    // that way constantly, so a player with honours on record can be missing
    // half of them and look perfectly fine. Nwankwo Kanu looked fine with
    // none at all.
    //
    // `onlyMissing` therefore means the narrow run: a player holding no
    // honour of any kind, which is the shape the bug left behind most often.
    const where = onlyMissing
      ? sql`${footballers.wikipedia_url} IS NOT NULL
            AND ${footballers.honors_champions_league} = 0
            AND ${footballers.honors_fa_cup} = 0
            AND ${footballers.honors_league_cup} = 0
            AND ${footballers.honors_club_world_cup} = 0
            AND ${footballers.honors_world_cup} = 0
            AND ${footballers.honors_euros} = 0
            AND ${footballers.honors_copa_america} = 0
            AND ${footballers.honors_ballon_dor} = 0
            AND ${footballers.honors_world_player} = 0
            AND ${footballers.honors_premier_league} = 0
            AND ${footballers.honors_bundesliga} = 0
            AND ${footballers.honors_la_liga} = 0
            AND ${footballers.honors_serie_a} = 0`
      : isNotNull(footballers.wikipedia_url);
    return db
      .select({ id: footballers.id, name: footballers.name, url: footballers.wikipedia_url })
      .from(footballers)
      .where(where)
      .orderBy(footballers.id) as Promise<{ id: number; name: string; url: string }[]>;
  }

  if (type === "details") {
    // Players saved without their silentFields. One with a height, a
    // birthplace or a full name came in by a door that kept them.
    return db
      .select({ id: footballers.id, name: footballers.name, url: footballers.wikipedia_url })
      .from(footballers)
      .where(
        onlyMissing
          ? sql`${footballers.wikipedia_url} IS NOT NULL
                AND ${footballers.height_cm} IS NULL
                AND ${footballers.birthplace} IS NULL
                AND ${footballers.full_name} IS NULL`
          : isNotNull(footballers.wikipedia_url),
      )
      .orderBy(footballers.id) as Promise<{ id: number; name: string; url: string }[]>;
  }

  if (type === "repair") {
    // A full rescrape, of one player or of all of them. `onlyMissing` is the
    // narrow run it was written for: players whose fields were mangled by the
    // nested-infobox bug. `all=true` is every player with an article, which
    // is what GET /rescrape-all does — except that one does it inside the
    // request, so it dies with the connection, and a job of several thousand
    // articles is exactly the kind that outlives one.
    return db
      .select({ id: footballers.id, name: footballers.name, url: footballers.wikipedia_url })
      .from(footballers)
      .where(
        onlyMissing
          ? and(isNotNull(footballers.wikipedia_url), BROKEN_POSITION_SQL)
          : isNotNull(footballers.wikipedia_url),
      )
      .orderBy(footballers.id) as Promise<{ id: number; name: string; url: string }[]>;
  }

  // career-stats
  if (onlyMissing) {
    const withStats = db
      .select({ id: career_statistics.footballer_id })
      .from(career_statistics);
    return db
      .select({ id: footballers.id, name: footballers.name, url: footballers.wikipedia_url })
      .from(footballers)
      .where(and(isNotNull(footballers.wikipedia_url), notInArray(footballers.id, withStats)))
      .orderBy(footballers.id) as Promise<{ id: number; name: string; url: string }[]>;
  }
  return db
    .select({ id: footballers.id, name: footballers.name, url: footballers.wikipedia_url })
    .from(footballers)
    .where(isNotNull(footballers.wikipedia_url))
    .orderBy(footballers.id) as Promise<{ id: number; name: string; url: string }[]>;
}

// How long a "this club has no seasons article" result is trusted before we
// look again. Articles do get written, so the answer shouldn't be permanent —
// but it changes on the scale of years, not days.
const NO_ARTICLE_TTL_DAYS = 90;

// Clubs worth a seasons scrape: the ones Tenable actually builds rounds for.
// Plain SQL rather than a Drizzle NOT IN subquery — that form returned zero
// targets against the production database.
//
// A resume skips two groups: clubs whose seasons we already hold, and clubs we
// recently checked and found no article for. Without the second group every
// rerun refetches ~1,200 pageless clubs. A check that recorded an error is NOT
// skipped, so a transient failure is always retried.
function selectClubSeasonTargets(onlyMissing: boolean): { name: string; url: string }[] {
  return sqlite
    .prepare(
      `SELECT c.name AS name, c.wikipedia_url AS url
       FROM clubs c
       WHERE c.wikipedia_url IS NOT NULL
         AND c.name IN (
           SELECT DISTINCT REPLACE(club, ' (loan)', '') FROM career_statistics
         )
         ${
           onlyMissing
             ? `AND c.name NOT IN (SELECT DISTINCT club FROM club_seasons)
                AND c.name NOT IN (
                  SELECT club FROM club_season_checks
                  WHERE seasons_found = 0 AND error IS NULL
                    AND checked_at > datetime('now', '-${NO_ARTICLE_TTL_DAYS} days')
                )`
             : ``
         }
       ORDER BY c.name`,
    )
    .all() as { name: string; url: string }[];
}

/**
 * Where a squad-number crawl starts, and why it stops there.
 *
 * 1993–94 is the first season English clubs wore permanent squad numbers;
 * before it the number was the position and the same eleven shirts went out
 * every week, so there is no "who wore the 9" to ask about. The continental
 * leagues followed within a few years. Nothing earlier is worth a fetch.
 */
const SQUAD_FIRST_YEAR = 1993;

/**
 * How many clubs the crawl covers.
 *
 * Unlike every other job here the unit of work is a club AND a season, so the
 * page count is the product of the two: this is sixty clubs times thirty-odd
 * seasons, which is already a couple of thousand fetches. Ranked by how often
 * a club turns up in the career statistics we hold, so the sixty are the ones
 * players have actually heard of — a board headed "Braintree Town number 9s"
 * would be nobody's round even if the data were perfect.
 */
const SQUAD_CLUB_LIMIT = 60;

/** The season currently under way: 2026–27 counts as 2026 from July. */
function currentSeasonYear(): number {
  const now = new Date();
  return now.getUTCMonth() >= 6 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
}

function selectSquadNumberTargets(
  onlyMissing: boolean,
): { name: string; url: string; year: number }[] {
  const clubs = sqlite
    .prepare(
      `SELECT c.name AS name, c.wikipedia_url AS url, COUNT(*) AS n
       FROM clubs c
       JOIN career_statistics cs
         ON REPLACE(cs.club, ' (loan)', '') = c.name
       WHERE c.wikipedia_url IS NOT NULL
       GROUP BY c.id
       ORDER BY n DESC
       LIMIT ${SQUAD_CLUB_LIMIT}`,
    )
    .all() as { name: string; url: string; n: number }[];

  const done = new Set<string>();
  if (onlyMissing) {
    // Only a check that found something is worth skipping. A season recorded
    // as empty is retried, because an empty season is a hole in the run and a
    // hole is what stops the round being offered at all — it has far more
    // riding on it than a club with no seasons article does.
    for (
      const r of sqlite
        .prepare(
          `SELECT club, season_year FROM squad_number_checks
           WHERE players_found > 0 AND error IS NULL`,
        )
        .all() as { club: string; season_year: number }[]
    ) done.add(`${r.club}:${r.season_year}`);
  }

  const out: { name: string; url: string; year: number }[] = [];
  const last = currentSeasonYear();
  for (const club of clubs) {
    // Newest first: the run that matters is the one ending at today, so a
    // cancelled job still leaves a usable window rather than a stranded
    // stretch of the nineties.
    for (let y = last; y >= SQUAD_FIRST_YEAR; y--) {
      if (done.has(`${club.name}:${y}`)) continue;
      out.push({ name: club.name, url: club.url, year: y });
    }
  }
  return out;
}

/**
 * Squad players we have a Wikipedia article for and no footballer row.
 *
 * A shirt round names whoever wore the shirt, whether or not we hold him, so
 * that a man we have never scraped still occupies his rank rather than
 * promoting everyone below him. He plays perfectly well like that — the name
 * is what gets guessed, and Wesley went green on the first Villa board — but
 * his clue card has nothing on it and says so: "No career on file for this
 * one." The article is right there in the squad row; this fetches it.
 *
 * There is no resume flag: the job's targets ARE the ones still missing, so
 * it narrows by itself every time it runs and a rerun picks up only what
 * failed or what a later crawl added.
 *
 * Every missing player at those clubs, not only the ten currently on a
 * board. Working out who is on a board means reproducing the round's own
 * ranking here, and a second copy of that logic would drift from the first;
 * and a board is a moving target anyway, since next season's squad pushes a
 * new man onto it. Scoping by club bounds the job without that risk.
 */
/**
 * The clubs whose squads are worth importing players for.
 *
 * Every squad player we do not hold is 9,700 names, which would triple the
 * footballers table with reserves and one-appearance fillers from sixty
 * clubs — and the table is not the shirt rounds' private property. Every
 * other round type derives from it, so thousands of obscure players would
 * start qualifying surname, nationality and position boards that are better
 * off without them.
 *
 * So: the ten biggest English clubs and the elite of Europe, where the squad
 * list is made of players a room has actually heard of. Named rather than
 * ranked by a query, because "elite" is a judgement and a judgement should be
 * written down where it can be argued with.
 */
const SQUAD_PLAYER_CLUBS = [
  // England
  "Arsenal", "Aston Villa", "Chelsea", "Everton", "Liverpool",
  "Manchester City", "Manchester United", "Newcastle United",
  "Nottingham Forest", "Tottenham Hotspur",
  // Europe
  "AC Milan", "Ajax", "Atletico Madrid", "Barcelona", "Bayern Munich",
  "Benfica", "Dortmund", "Inter Milan", "Juventus", "Lyon",
  "Paris Saint-Germain", "Porto", "Real Madrid", "Roma", "Sevilla",
];

function selectSquadPlayerTargets(): { name: string; url: string }[] {
  return sqlite
    .prepare(
      `SELECT MIN(sn.player_name) AS name, sn.player_url AS url
       FROM squad_numbers sn
       WHERE sn.player_url IS NOT NULL
         AND sn.club IN (${SQUAD_PLAYER_CLUBS.map(() => "?").join(", ")})
         AND NOT EXISTS (
           SELECT 1 FROM footballers f
           WHERE f.wikipedia_url = sn.player_url
              OR f.wikipedia_url = sn.player_url_alt
         )
       GROUP BY sn.player_url
       ORDER BY COUNT(*) DESC`,
    )
    .all(...SQUAD_PLAYER_CLUBS) as { name: string; url: string }[];
}

/**
 * Point every club at the article its URL actually leads to.
 *
 * Several of the biggest clubs in the database are stored under a title that
 * only works because Wikipedia forgives it: "Liverpool_F.C" with no closing
 * dot, "West_Ham_United" with no suffix, "Real_Madrid" and
 * "Paris_Saint-Germain" without theirs. Each one opens the club's own article
 * through a redirect, so nothing has ever looked broken — but anything that
 * BUILDS a title from one, rather than fetching it, gets a 404. That is how
 * four of the biggest clubs in the game ended up with no squad numbers while
 * the crawl reported every season fetched without incident.
 *
 * The squad crawl now resolves per club at run time, which fixed the symptom.
 * This fixes the record, so the next thing to build a URL from a club does not
 * have to rediscover it.
 *
 * Only redirects are followed, so a club always ends up at the same article it
 * already pointed to, spelled the way Wikipedia spells it. A title that has
 * stopped existing is left exactly as it is: that is a different problem and
 * not one to guess at.
 */
function selectClubUrlTargets(onlyMissing: boolean): { name: string; url: string }[] {
  return sqlite
    .prepare(
      `SELECT name, wikipedia_url AS url
       FROM clubs
       WHERE wikipedia_url IS NOT NULL
         ${onlyMissing ? `AND name IN (SELECT DISTINCT REPLACE(club, ' (loan)', '') FROM career_statistics)` : ``}
       ORDER BY name`,
    )
    .all() as { name: string; url: string }[];
}

// Every player we hold a link for, newest first: the recent imports are the
// ones most likely to have been filed under whatever title a squad page used.
function selectPlayerUrlTargets(): { id: number; name: string; url: string }[] {
  return sqlite
    .prepare(
      `SELECT id, name, wikipedia_url AS url
       FROM footballers
       WHERE wikipedia_url IS NOT NULL AND wikipedia_url != ''
       ORDER BY id DESC`,
    )
    .all() as { id: number; name: string; url: string }[];
}

// Start a backfill. Returns false if one is already running.
export function startBackfill(type: BackfillType, onlyMissing = true): boolean {
  if (job.running) return false;
  cancelRequested = false;
  job = {
    type,
    running: true,
    total: 0,
    done: 0,
    updated: 0,
    failed: 0,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    currentName: null,
    error: null,
    failures: [],
  };

  // Fire-and-forget: runs independently of the request.
  void (async () => {
    try {
      // Clubs, not players — different targets and a different unit of work,
      // so it runs its own loop rather than threading a second shape through
      // the player one.
      // Not players at all: the roster is pulled from Wikidata a birth year at
      // a time, so the unit of work is a slice of a few thousand people rather
      // than one person. See rosterImport.
      if (type === "roster") {
        const slices = rosterSlices();
        job.total = slices.length;
        for (const year of slices) {
          if (cancelRequested) break;
          job.currentName = year === null ? "players with no birth date" : String(year);
          try {
            const rows = await fetchRosterSlice(year);
            const { written } = saveRosterRows(rows);
            job.updated += written;
          } catch (e) {
            // A slice that fails is a hole in the roster, and a hole makes the
            // gate turn real footballers away. Recorded by name so the year can
            // be run again rather than the whole import.
            recordFailure(year === null ? "no-dob" : String(year), e);
          }
          job.done += 1;
          // The query service is somebody else's, and a year is a big ask.
          await new Promise<void>((r) => setTimeout(r, 1500));
        }
        console.log(`[roster] ${rosterCount()} people on the roster`);
        return;
      }

      if (type === "club-seasons") {
        const clubs = await selectClubSeasonTargets(onlyMissing);
        job.total = clubs.length;
        for (const club of clubs) {
          if (cancelRequested) break;
          job.currentName = club.name;
          try {
            const n = await refreshClubSeasons(club.name, club.url);
            if (n > 0) job.updated += 1;
          } catch (e) {
            recordFailure(club.name, e);
          }
          job.done += 1;
          await new Promise<void>((r) => setTimeout(r, 600));
        }
        return;
      }

      if (type === "squad-numbers") {
        const seasons = selectSquadNumberTargets(onlyMissing);
        job.total = seasons.length;
        // One redirect lookup per club, not per season: the title a season
        // page is addressed by is the club's canonical one, and the URL we
        // hold is not reliably that. See resolveWikiUrl.
        const resolved = new Map<string, string>();
        for (const s of seasons) {
          if (cancelRequested) break;
          job.currentName = `${s.name} ${s.year}`;
          try {
            let url = resolved.get(s.name);
            if (url === undefined) {
              url = await resolveWikiUrl(s.url);
              resolved.set(s.name, url);
            }
            const n = await refreshSquadNumbers(s.name, url, s.year);
            if (n > 0) job.updated += 1;
          } catch (e) {
            recordFailure(`${s.name} ${s.year}`, e);
          }
          job.done += 1;
          await new Promise<void>((r) => setTimeout(r, 600));
        }
        return;
      }

      if (type === "club-urls") {
        const all = selectClubUrlTargets(onlyMissing);
        job.total = all.length;
        for (let i = 0; i < all.length; i += 50) {
          if (cancelRequested) break;
          const chunk = all.slice(i, i + 50);
          job.currentName = chunk[0]?.name ?? null;
          try {
            const moved = await resolveWikiUrls(chunk.map((c) => c.url));
            const update = sqlite.prepare(
              `UPDATE clubs SET wikipedia_url = ? WHERE name = ? AND wikipedia_url = ?`,
            );
            for (const c of chunk) {
              const to = moved.get(c.url);
              if (!to || to === c.url) continue;
              update.run(to, c.name, c.url);
              job.updated += 1;
            }
          } catch (e) {
            recordFailure(chunk[0]?.name ?? "batch", e);
          }
          job.done += chunk.length;
        }
        return;
      }

      // Name clashes, resolved through Wikipedia's redirect table and merged
      // where two rows turn out to be one man. See mergeDuplicates.ts.
      if (type === "duplicate-players") {
        const groups = duplicateNameGroups();
        job.total = groups.length;
        // Batched across groups, because 1,100 titles at one lookup each is
        // 1,100 requests and at fifty a time it is twenty-two.
        for (let i = 0; i < groups.length; i += 25) {
          if (cancelRequested) break;
          const chunk = groups.slice(i, i + 25);
          job.currentName = chunk[0]?.[0]?.name ?? null;
          try {
            const rows = chunk.flat();
            const moved = await resolveWikiUrls(rows.map((r) => r.wikipedia_url));
            for (const group of chunk) {
              const byArticle = new Map<string, typeof group>();
              for (const r of group) {
                const url = moved.get(r.wikipedia_url) ?? r.wikipedia_url;
                const key = articleTitle(url);
                byArticle.set(key, [...(byArticle.get(key) ?? []), r]);
              }
              for (const same of byArticle.values()) {
                if (same.length < 2) continue;
                // Lowest id keeps; it is the row that has been curated.
                const [keeper, ...dups] = [...same].sort((a, b) => a.id - b.id);
                for (const d of dups) mergeFootballer(keeper.id, d.id);
                job.updated += dups.length;
              }
            }
          } catch (e) {
            recordFailure(chunk[0]?.[0]?.name ?? "batch", e);
          }
          job.done += chunk.length;
        }
        return;
      }

      // The other half of the redirect problem: a row we have had for years
      // holding a title Wikipedia has since renamed. See retargetFootballer.
      if (type === "player-urls") {
        const all = selectPlayerUrlTargets();
        job.total = all.length;
        for (let i = 0; i < all.length; i += 50) {
          if (cancelRequested) break;
          const chunk = all.slice(i, i + 50);
          job.currentName = chunk[0]?.name ?? null;
          try {
            const moved = await resolveWikiUrls(chunk.map((p) => p.url));
            for (const p of chunk) {
              const to = moved.get(p.url);
              if (!to || to === p.url) continue;
              const sp = wikiUrlSpellings(to);
              if (retargetFootballer(p.id, sp.url, sp.alt) !== "kept") {
                job.updated += 1;
              }
            }
          } catch (e) {
            recordFailure(chunk[0]?.name ?? "batch", e);
          }
          job.done += chunk.length;
        }
        return;
      }

      if (type === "squad-players") {
        const missing = selectSquadPlayerTargets();
        job.total = missing.length;
        for (const m of missing) {
          if (cancelRequested) break;
          job.currentName = m.name;
          try {
            if (await importFootballerByUrl(m.url)) job.updated += 1;
          } catch (e) {
            recordFailure(m.name, e);
          }
          job.done += 1;
          await new Promise<void>((r) => setTimeout(r, 600));
        }
        return;
      }

      const targets = await selectTargets(type, onlyMissing);
      job.total = targets.length;
      for (const player of targets) {
        if (cancelRequested) break;
        job.currentName = player.name;
        try {
          const result = await scrapeWikipedia(player.url);
          if (type === "repair") {
            // Full refresh: fields (incl. position), stints and career stats.
            // Keep any photo we already have rather than risking a null.
            const [existing] = await db
              .select({ photo_url: footballers.photo_url })
              .from(footballers)
              .where(eq(footballers.id, player.id))
              .limit(1);
            await applyScrapeResult(player.id, result, existing?.photo_url ?? null);
            job.updated += 1;
          } else if (type === "youth") {
            // The youth rows and nothing else. A full re-import would answer
            // a question nobody asked — this job exists to fill a silence,
            // not to rewrite a player who is otherwise fine.
            //
            // The old youth rows go first. They are normally none, because
            // the default target list is players who have none — but ?all=true
            // hands this job every player with an article, and on that run the
            // insert sat straight on top of a youth career that was already
            // there. Marco Branca ended up signing for Grosseto twice. Writing
            // the scrape over whatever is there makes the job safe to re-run,
            // which is what anyone passing ?all=true thinks they are doing.
            const youth = result.stints.filter((st) => st.stint_type === "youth");
            if (youth.length > 0) {
              await db
                .delete(career_stints)
                .where(
                  and(
                    eq(career_stints.footballer_id, player.id),
                    eq(career_stints.stint_type, "youth"),
                  ),
                );
              await db.insert(career_stints).values(
                youth.map((st, i) => ({ ...st, sort_order: i, footballer_id: player.id })),
              );
              job.updated += 1;
            }
          } else if (type === "international") {
            // The international rows and nothing else, written over whatever
            // is there — the same delete-then-insert the youth branch uses, so
            // that ?all=true re-runs cleanly instead of capping a man twice.
            const caps = result.stints.filter((st) => st.stint_type === "international");
            if (caps.length > 0) {
              await db
                .delete(career_stints)
                .where(
                  and(
                    eq(career_stints.footballer_id, player.id),
                    eq(career_stints.stint_type, "international"),
                  ),
                );
              await db.insert(career_stints).values(
                caps.map((st, i) => ({ ...st, sort_order: i, footballer_id: player.id })),
              );
              job.updated += 1;
            }
          } else if (type === "honours") {
            // The nine trophy columns and nothing else. Written every time,
            // zeroes included: this job is correcting counts that were too
            // LOW, and a run that only ever added would leave a wrong number
            // standing wherever the fix made one smaller.
            await db
              .update(footballers)
              .set({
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
                updated_at: sql`(datetime('now'))`,
              })
              .where(eq(footballers.id, player.id));
            job.updated += 1;
          } else if (type === "details") {
            await db
              .update(footballers)
              .set({ ...silentFields(result), updated_at: sql`(datetime('now'))` })
              .where(eq(footballers.id, player.id));
            job.updated += 1;
          } else if (type === "positions") {
            // The one field, and only when the article gave one. Everything
            // else on the row is left exactly as it was: this job exists to
            // fill a silence, not to re-import a player.
            if (result.prose_position) {
              await db
                .update(footballers)
                .set({ prose_position: result.prose_position, updated_at: sql`(datetime('now'))` })
                .where(eq(footballers.id, player.id));
              job.updated += 1;
            }
          } else if (type === "photos") {
            const photo = result.photo_url ?? (await fetchSportsDbPhoto(result.name));
            if (photo) {
              await db
                .update(footballers)
                .set({ photo_url: photo, updated_at: sql`(datetime('now'))` })
                .where(eq(footballers.id, player.id));
              job.updated += 1;
            }
          } else {
            const rows = result.league_stats ?? [];
            await replaceCareerStatistics(player.id, rows);
            if (rows.length > 0) job.updated += 1;
          }
        } catch (e) {
          recordFailure(player.name, e);
        }
        job.done += 1;
        await new Promise<void>((r) => setTimeout(r, 600));
      }
      // What a completed full rescrape owes the rest of the database, and
      // the same two things GET /rescrape-all does on its way out. Only on a
      // full one, and only when it was not stopped: the clubs table is built
      // from the canonicalised stints, so rebuilding it halfway through would
      // rebuild it from half a rescrape.
      if (type === "repair" && !onlyMissing && !cancelRequested) {
        rebuildClubs();
        setAppMeta("last_rescrape", new Date().toISOString().slice(0, 10));
      }
    } catch (e) {
      job.error = e instanceof Error ? e.message : "Backfill failed";
    } finally {
      job.running = false;
      job.currentName = null;
      job.finishedAt = new Date().toISOString();
      cancelRequested = false;
    }
  })();

  return true;
}
